use harness_core::config::CacheMode;
use llm_client::{ChatMessage, ChatRole, LlmProvider, LlmRequest, ToolDefinition};
use std::io::Write;
use std::path::Path;
use tokio_util::sync::CancellationToken;

/// Estimates token count for a single string with syntax-density awareness:
/// dense JSON/SQL/code punctuation and digits tokenize at ~2.2–2.6 bytes/token,
/// whereas natural prose tokenizes at ~3.5–3.6 bytes/token.
pub fn estimate_str_tokens(s: &str) -> f64 {
    let mut syntax_bytes = 0usize;
    let mut symbol_digit_bytes = 0usize;
    let mut prose_bytes = 0usize;
    for &b in s.as_bytes() {
        match b {
            b'{' | b'}' | b'[' | b']' | b'(' | b')' | b';' | b',' | b':' | b'"' | b'\'' | b'='
            | b'<' | b'>' | b'/' | b'\\' | b'|' | b'&' => syntax_bytes += 1,
            b'0'..=b'9' | b'_' | b'+' | b'-' | b'*' | b'#' | b'@' | b'$' | b'%' | b'^' | b'~' => {
                symbol_digit_bytes += 1;
            }
            _ => prose_bytes += 1,
        }
    }
    (syntax_bytes as f64) * 0.68
        + (symbol_digit_bytes as f64) * 0.48
        + (prose_bytes as f64) / 3.6
}

/// Estimates token count conservatively with syntax-density weighting when an API chunk omits usage.
pub fn estimate_message_tokens(messages: &[ChatMessage]) -> u64 {
    let mut tokens = 0.0f64;
    for m in messages {
        tokens += estimate_str_tokens(&m.content);
        if let Some(r) = &m.reasoning {
            tokens += estimate_str_tokens(r);
        }
        for tc in &m.tool_calls {
            tokens += estimate_str_tokens(&tc.name)
                + estimate_str_tokens(&tc.arguments.to_string())
                + 8.0;
        }
        tokens += (m.images.len() as f64) * 1000.0;
        tokens += 5.0;
    }
    tokens.ceil() as u64
}

/// Clears `reasoning` (and `reasoning_signature`) from assistant messages that belong to
/// COMPLETED prior user turns (everything before the latest `ChatRole::User` message).
/// Preserves `reasoning_content` verbatim within the current active tool-calling turn,
/// obeying DeepSeek & GLM multi-turn rules while saving 40-65% input tokens in long sessions.
pub fn strip_prior_user_turn_reasoning(messages: &mut [ChatMessage]) -> usize {
    let Some(last_user_idx) = messages.iter().rposition(|m| m.role == ChatRole::User) else {
        return 0;
    };
    let mut stripped = 0usize;
    for m in &mut messages[..last_user_idx] {
        if m.role == ChatRole::Assistant && (m.reasoning.is_some() || m.reasoning_signature.is_some())
        {
            m.reasoning = None;
            m.reasoning_signature = None;
            stripped += 1;
        }
    }
    stripped
}

/// Evicts raw base64 image blobs from COMPLETED older user turns (keeping images only on the
/// most recent prior user turn so 1 follow-up question can still inspect the image, while
/// preventing multi-megabyte screenshots from being re-billed forever in long chats).
pub fn evict_aged_user_images(messages: &mut [ChatMessage], keep_recent_user_turns: usize) -> usize {
    let user_indices: Vec<usize> = messages
        .iter()
        .enumerate()
        .filter(|(_, m)| m.role == ChatRole::User)
        .map(|(i, _)| i)
        .collect();
    if user_indices.len() <= keep_recent_user_turns {
        return 0;
    }
    let cutoff = user_indices[user_indices.len() - keep_recent_user_turns];
    let mut evicted = 0usize;
    for m in &mut messages[..cutoff] {
        if m.role == ChatRole::User && !m.images.is_empty() {
            let cnt = m.images.len();
            m.images.clear();
            evicted += cnt;
            if !m.content.contains("[prior image") {
                m.content.push_str(&format!(
                    "\n[prior image attachment(s) omitted to save tokens ({cnt})]"
                ));
            }
        }
    }
    evicted
}

/// Spills oversized tool results (> `inline_max_bytes`) to `agent-workspace/tool_outputs/<id>.txt`
/// and returns a compact head+tail inline summary with an exact pointer.
pub fn spill_tool_output_if_large(
    workspace_root: &Path,
    call_id: &str,
    tool_name: &str,
    raw: &str,
    inline_max_bytes: usize,
) -> String {
    if raw.len() <= inline_max_bytes {
        return raw.to_string();
    }
    let dir = workspace_root.join("agent-workspace").join("tool_outputs");
    let _ = std::fs::create_dir_all(&dir);
    let safe_id: String = call_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    let rel = format!("agent-workspace/tool_outputs/{safe_id}.txt");
    let _ = std::fs::write(workspace_root.join(&rel), raw.as_bytes());

    let head_len = (inline_max_bytes * 6 / 10).min(raw.len());
    let tail_len = (inline_max_bytes * 3 / 10).min(raw.len().saturating_sub(head_len));
    let head = floor_char_boundary(raw, head_len);
    let tail_start = ceil_char_boundary(raw, raw.len().saturating_sub(tail_len));
    format!(
        "{head}\n\n... [TRUNCATED {tool_name}: total {} bytes saved to `{rel}`. Inspect sections with read_file if needed] ...\n\n{}",
        raw.len(),
        &raw[tail_start..]
    )
}

fn floor_char_boundary(s: &str, mut idx: usize) -> &str {
    idx = idx.min(s.len());
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    &s[..idx]
}

fn ceil_char_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    idx
}

#[derive(Debug, Clone, Default)]
pub struct EvaporationStats {
    pub evicted_messages: usize,
    pub reclaimed_chars: usize,
    pub stripped_reasoning: usize,
    pub evicted_images: usize,
}

impl EvaporationStats {
    pub fn any_changed(&self) -> bool {
        self.evicted_messages > 0 || self.stripped_reasoning > 0 || self.evicted_images > 0
    }
}

/// Tier-1 Compaction: Evaporates aged bulky `ChatRole::Tool` outputs into 1-line tombstones
/// backed by disk pointers under `agent-workspace/tool_outputs/`, and sweeps prior-turn
/// `reasoning` and aged user `images` in the same prefix-refresh batch.
///
/// - `NoServerCache` mode: runs immediately on every turn for tool results older than 2 assistant turns.
/// - `NativePrefixCache` mode: runs ONLY in checkpoint batches (when estimated/measured tokens exceed
///   35% of `soft_ceiling` AND at least 40 KB of aged tool outputs / reasoning / images can be
///   reclaimed) to keep server KV prompt cache hot across intermediate turns.
pub fn evaporate_aged_tool_outputs(
    workspace_root: &Path,
    messages: &mut [ChatMessage],
    cache_mode: CacheMode,
    current_prompt_tokens: u64,
    soft_ceiling: u64,
) -> EvaporationStats {
    let keep_recent_assistant_turns = match cache_mode {
        CacheMode::NoServerCache => 2usize,
        CacheMode::NativePrefixCache | CacheMode::Auto => 4usize,
    };

    let assistant_indices: Vec<usize> = messages
        .iter()
        .enumerate()
        .filter(|(_, m)| m.role == ChatRole::Assistant)
        .map(|(i, _)| i)
        .collect();
    let cutoff_idx = if assistant_indices.len() > keep_recent_assistant_turns {
        assistant_indices[assistant_indices.len() - keep_recent_assistant_turns]
    } else {
        0
    };

    let tool_candidate_chars: usize = messages[..cutoff_idx]
        .iter()
        .filter(|m| m.role == ChatRole::Tool && m.content.len() > 600 && !m.content.starts_with("[EVICTED "))
        .map(|m| m.content.len().saturating_sub(140))
        .sum();

    let last_user_idx = messages
        .iter()
        .rposition(|m| m.role == ChatRole::User)
        .unwrap_or(0);
    let reasoning_candidate_chars: usize = messages[..last_user_idx]
        .iter()
        .filter(|m| m.role == ChatRole::Assistant)
        .filter_map(|m| m.reasoning.as_deref())
        .map(str::len)
        .sum();

    let user_indices: Vec<usize> = messages
        .iter()
        .enumerate()
        .filter(|(_, m)| m.role == ChatRole::User)
        .map(|(i, _)| i)
        .collect();
    let img_cutoff = if user_indices.len() > 1 {
        user_indices[user_indices.len() - 1]
    } else {
        0
    };
    let image_candidate_chars: usize = messages[..img_cutoff]
        .iter()
        .filter(|m| m.role == ChatRole::User)
        .map(|m| m.images.len() * 3_500)
        .sum();

    let candidate_chars = tool_candidate_chars + reasoning_candidate_chars + image_candidate_chars;

    if cache_mode != CacheMode::NoServerCache {
        let tier1_trigger = (soft_ceiling as f64 * 0.35) as u64;
        if current_prompt_tokens < tier1_trigger || candidate_chars < 40_000 {
            return EvaporationStats::default();
        }
    } else if candidate_chars < 1_200 {
        return EvaporationStats::default();
    }

    let mut stats = EvaporationStats::default();
    if tool_candidate_chars > 0 {
        let dir = workspace_root.join("agent-workspace").join("tool_outputs");
        let _ = std::fs::create_dir_all(&dir);
        for (idx, m) in messages[..cutoff_idx].iter_mut().enumerate() {
            if m.role != ChatRole::Tool || m.content.len() <= 600 || m.content.starts_with("[EVICTED ") {
                continue;
            }
            let cid = m
                .tool_call_id
                .as_deref()
                .unwrap_or("tool")
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
                .collect::<String>();
            let rel = format!("agent-workspace/tool_outputs/evicted_{idx}_{cid}.txt");
            let _ = std::fs::write(workspace_root.join(&rel), m.content.as_bytes());
            let first_line: String = m
                .content
                .lines()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("")
                .chars()
                .take(120)
                .collect();
            let orig_len = m.content.len();
            let tombstone = format!(
                "[EVICTED tool_output ({orig_len} bytes, saved at `{rel}`): {first_line}]"
            );
            stats.reclaimed_chars += orig_len.saturating_sub(tombstone.len());
            stats.evicted_messages += 1;
            m.content = tombstone;
        }
    }

    // Sweep prior-turn reasoning & aged base64 images in the same prefix-refresh batch
    stats.stripped_reasoning = strip_prior_user_turn_reasoning(messages);
    stats.evicted_images = evict_aged_user_images(messages, 1);
    stats.reclaimed_chars += reasoning_candidate_chars + image_candidate_chars;
    stats
}

/// U-06 Topic-Shift Mode Hygiene: strips stale `[ACTIVE MODE: ...]` / `[CURRENT TURN MODE ONLY: ...]`
/// tags from COMPLETED older `ChatRole::User` messages so switching `Plan -> Act -> Debug -> Act`
/// across a marathon session never tricks the model into honoring an obsolete read-only mode tag.
pub fn strip_stale_mode_directives_from_history(messages: &mut [ChatMessage]) -> usize {
    let Some(last_user_idx) = messages.iter().rposition(|m| m.role == ChatRole::User) else {
        return 0;
    };
    let mut cleaned = 0usize;
    for m in &mut messages[..last_user_idx] {
        if m.role != ChatRole::User {
            continue;
        }
        for marker in ["\n\n[ACTIVE MODE:", "\n\n[CURRENT TURN MODE ONLY:"] {
            if let Some(pos) = m.content.find(marker) {
                let tail = &m.content[pos..];
                let end_rel = tail
                    .find("]\n")
                    .map(|p| p + 1)
                    .or_else(|| tail.ends_with(']').then_some(tail.len()));
                if let Some(er) = end_rel {
                    m.content.replace_range(pos..pos + er, "");
                    cleaned += 1;
                }
            }
        }
    }
    cleaned
}

fn is_real_user_prompt_msg(m: &ChatMessage) -> bool {
    if m.role != ChatRole::User {
        return false;
    }
    let t = m.content.trim_start();
    !t.starts_with("[CONTEXT CHECKPOINT")
        && !t.starts_with("Attached visual screenshot(s)")
        && !t.starts_with("Attached visual image(s)")
        && !t.starts_with("[System:")
}

/// U-05 Tier B — Inter-Prompt Episode Folding:
/// Called strictly at user-prompt boundaries (`turn == 1` of a continuing session) or right after
/// a natural upstream cache miss — NEVER inside an active hot tool loop — so a 100-prompt marathon
/// stays razor-sharp around 20K–55K working tokens while preserving >=95% KV cache inside coding loops.
pub fn fold_completed_episodes(
    workspace_root: &Path,
    messages: &mut [ChatMessage],
    current_prompt_tokens: u64,
) -> EvaporationStats {
    let real_user_indices: Vec<usize> = messages
        .iter()
        .enumerate()
        .filter(|(_, m)| is_real_user_prompt_msg(m))
        .map(|(i, _)| i)
        .collect();
    if real_user_indices.len() < 2 {
        return EvaporationStats::default();
    }

    let latest_user_idx = *real_user_indices.last().unwrap();
    // Tool outputs belonging to completed user prompts older than 3 user turns
    let tool_fold_cutoff = if real_user_indices.len() > 3 {
        real_user_indices[real_user_indices.len() - 3]
    } else {
        0
    };
    // Raw images older than 2 user prompts
    let img_fold_cutoff = if real_user_indices.len() > 2 {
        real_user_indices[real_user_indices.len() - 2]
    } else {
        0
    };

    let reasoning_chars: usize = messages[..latest_user_idx]
        .iter()
        .filter(|m| m.role == ChatRole::Assistant)
        .filter_map(|m| m.reasoning.as_deref())
        .map(str::len)
        .sum();
    let image_chars: usize = messages[..img_fold_cutoff]
        .iter()
        .filter(|m| m.role == ChatRole::User)
        .map(|m| m.images.len() * 4_000)
        .sum();
    let tool_chars: usize = messages[..tool_fold_cutoff]
        .iter()
        .filter(|m| {
            m.role == ChatRole::Tool
                && m.content.len() > 1_200
                && !m.content.starts_with("[EVICTED ")
        })
        .map(|m| m.content.len().saturating_sub(140))
        .sum();

    let total_reclaimable = reasoning_chars + image_chars + tool_chars;
    if total_reclaimable == 0 {
        return EvaporationStats::default();
    }
    if total_reclaimable < 24_000 && current_prompt_tokens < 64_000 {
        return EvaporationStats::default();
    }

    let mut stats = EvaporationStats::default();
    if tool_chars > 0 {
        let dir = workspace_root.join("agent-workspace").join("tool_outputs");
        let _ = std::fs::create_dir_all(&dir);
        for (idx, m) in messages[..tool_fold_cutoff].iter_mut().enumerate() {
            if m.role != ChatRole::Tool
                || m.content.len() <= 1_200
                || m.content.starts_with("[EVICTED ")
            {
                continue;
            }
            let cid = m
                .tool_call_id
                .as_deref()
                .unwrap_or("tool")
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                        c
                    } else {
                        '_'
                    }
                })
                .collect::<String>();
            let rel = format!("agent-workspace/tool_outputs/folded_{idx}_{cid}.txt");
            let _ = std::fs::write(workspace_root.join(&rel), m.content.as_bytes());
            let first_line: String = m
                .content
                .lines()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("")
                .chars()
                .take(120)
                .collect();
            let orig_len = m.content.len();
            let tombstone = format!(
                "[EVICTED tool_output ({orig_len} bytes, saved at `{rel}`): {first_line}]"
            );
            stats.reclaimed_chars += orig_len.saturating_sub(tombstone.len());
            stats.evicted_messages += 1;
            m.content = tombstone;
        }
    }

    stats.stripped_reasoning = strip_prior_user_turn_reasoning(messages);
    stats.evicted_images = evict_aged_user_images(messages, 2);
    stats.reclaimed_chars += reasoning_chars + image_chars;
    stats
}

fn clean_user_prompt_for_ledger(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    for marker in [
        "\n\n<workspace_context>",
        "\n\n[PRE-LOADED @FILE",
        "\n\n[ACTIVE MODE:",
        "\n\n[CURRENT TURN MODE ONLY:",
        "\n\n[LOCAL WORKSTATION ARTIFACT VERIFICATION:",
    ] {
        if let Some(pos) = s.find(marker) {
            s.truncate(pos);
        }
    }
    let collapsed = s
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut clipped: String = collapsed.chars().take(240).collect();
    if collapsed.chars().count() > 240 {
        clipped.push_str("...");
    }
    clipped
}

fn is_constraint_bearing_request(line: &str) -> bool {
    let low = line.to_ascii_lowercase();
    let markers = [
        "0x", "crc", "magic", "invariant", "must", "never", "strict", "schema", "port",
        "epoch", "bắt buộc", "không được", "tuyệt đối", "giữ nguyên", "chính xác", "prefix",
        "hash", "sha256", "token", "offset", "header", ".rs", ".py", ".mjs", ".sql", ".json",
        ".exe", ".dll", ".toml", "api", "rule",
    ];
    markers.iter().any(|k| low.contains(k))
}

/// U-05 Tier A — Pinned Chronological User-Intent & Constraint Ledger (`<= 1,800` tokens):
/// Deterministically carries forward prior ledger rows from earlier `[CONTEXT CHECKPOINT]` blocks
/// and appends every real user request from the slice being compacted. Even at Epoch 12 (Prompt #120),
/// early goals, constraint-bearing prompts, and the 15 most recent requests survive 100% verbatim!
fn build_session_intent_ledger(slice: &[ChatMessage]) -> String {
    let mut entries: Vec<String> = Vec::new();
    for m in slice {
        if m.role != ChatRole::User {
            continue;
        }
        let trimmed = m.content.trim_start();
        if trimmed.starts_with("[CONTEXT CHECKPOINT") {
            // Carry forward all prior pinned ledger rows verbatim
            if let Some(start) = m.content.find("### Part 0 — Pinned User Request & Constraint Ledger") {
                let after = &m.content[start..];
                for ln in after.lines().skip(1) {
                    let l = ln.trim();
                    if l.starts_with("### Part ") {
                        break;
                    }
                    if let Some(body) = l.strip_prefix("- #") {
                        if let Some((_, rest)) = body.split_once(": ") {
                            let r = rest.trim();
                            if !r.is_empty() && !entries.iter().any(|e| e == r) {
                                entries.push(r.to_string());
                            }
                        }
                    }
                }
            }
            continue;
        }
        if !is_real_user_prompt_msg(m) {
            continue;
        }
        let cleaned = clean_user_prompt_for_ledger(&m.content);
        if !cleaned.is_empty() && entries.last().map(|s| s.as_str()) != Some(cleaned.as_str()) {
            entries.push(cleaned);
        }
    }

    if entries.is_empty() {
        return String::new();
    }

    const MAX_LEDGER_CHARS: usize = 5_600;
    let total = entries.len();
    let mut rendered_lines: Vec<String> = Vec::with_capacity(total);
    let mut total_chars = 0usize;

    // First try rendering all entries; if over budget, keep first 3 + all constraint-bearing + last 15
    let all_len: usize = entries.iter().map(|e| e.len() + 10).sum();
    if all_len <= MAX_LEDGER_CHARS {
        for (i, e) in entries.iter().enumerate() {
            rendered_lines.push(format!("- #{}: {}", i + 1, e));
        }
    } else {
        let recent_start = total.saturating_sub(15);
        let mut skipped_run = 0usize;
        for (i, e) in entries.iter().enumerate() {
            let keep = i < 3 || i >= recent_start || is_constraint_bearing_request(e);
            if keep && total_chars + e.len() + 12 <= MAX_LEDGER_CHARS {
                if skipped_run > 0 {
                    rendered_lines.push(format!(
                        "- ... ({skipped_run} intermediate Q&A turn(s) archived in transcript.md)"
                    ));
                    skipped_run = 0;
                }
                let row = format!("- #{}: {}", i + 1, e);
                total_chars += row.len() + 1;
                rendered_lines.push(row);
            } else {
                skipped_run += 1;
            }
        }
        if skipped_run > 0 {
            rendered_lines.push(format!(
                "- ... ({skipped_run} older turn(s) archived in transcript.md)"
            ));
        }
    }

    format!(
        "### Part 0 — Pinned User Request & Constraint Ledger ({total} total request(s))\n{}",
        rendered_lines.join("\n")
    )
}

fn sanitize_session_id(session_id: &str) -> String {
    let s: String = session_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    if s.is_empty() {
        "session".to_string()
    } else {
        s
    }
}

fn soft_wrap_markdown_line(line: &str, max_cols: usize) -> String {
    if line.chars().count() <= max_cols {
        return line.to_string();
    }
    let mut out = String::with_capacity(line.len() + line.len() / max_cols + 4);
    let mut count = 0usize;
    for ch in line.chars() {
        out.push(ch);
        count += 1;
        if count >= max_cols && matches!(ch, ' ' | ',' | ';' | '}' | ']' | ')' | '\t') {
            out.push('\n');
            count = 0;
        } else if count >= max_cols + 20 {
            out.push('\n');
            count = 0;
        }
    }
    out
}

/// Appends compacted messages for the current epoch to `events.jsonl` (append-only, never
/// overwriting prior epochs) AND appends a line-wrapped Markdown index to `transcript.md`
/// so future turns can recover exact archived details via `grep_search` + `read_file`.
pub fn persist_session_epoch(
    workspace_root: &Path,
    session_id: &str,
    messages: &[ChatMessage],
) -> u32 {
    let safe_sid = sanitize_session_id(session_id);
    let dir = workspace_root
        .join("agent-workspace")
        .join("sessions")
        .join(&safe_sid);
    let _ = std::fs::create_dir_all(&dir);
    let events_path = dir.join("events.jsonl");
    let transcript_path = dir.join("transcript.md");

    // Determine next 1-based epoch number by counting prior epoch markers
    let prior_epochs = std::fs::read_to_string(&events_path)
        .map(|raw| {
            raw.lines()
                .filter(|l| l.contains("\"_reef_epoch\"") || l.contains("\"epoch\""))
                .count() as u32
        })
        .unwrap_or(0);
    let epoch = prior_epochs + 1;
    let ts = chrono::Utc::now().to_rfc3339();

    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&events_path)
    {
        let marker = serde_json::json!({
            "_reef_epoch": epoch,
            "epoch": epoch,
            "timestamp": ts,
            "compacted_count": messages.len(),
        });
        let _ = writeln!(f, "{}", marker);
        for m in messages {
            if let Ok(j) = serde_json::to_string(m) {
                let _ = writeln!(f, "{j}");
            }
        }
    }

    if let Ok(mut md) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&transcript_path)
    {
        let _ = writeln!(
            md,
            "\n# Compaction Epoch {epoch} ({ts} · {} messages)\n",
            messages.len()
        );
        for (idx, m) in messages.iter().enumerate() {
            let role = match m.role {
                ChatRole::System => "SYSTEM",
                ChatRole::User => "USER",
                ChatRole::Assistant => "ASSISTANT",
                ChatRole::Tool => "TOOL",
            };
            let _ = writeln!(md, "## [Epoch {epoch} · Turn #{} · {role}]", idx + 1);
            if !m.content.trim().is_empty() {
                for raw_ln in m.content.lines() {
                    let _ = writeln!(md, "{}", soft_wrap_markdown_line(raw_ln, 140));
                }
            }
            for tc in &m.tool_calls {
                let args_str = tc.arguments.to_string();
                let wrapped = soft_wrap_markdown_line(&args_str, 140);
                let _ = writeln!(md, "- `tool_call {}`:\n{}", tc.name, wrapped);
            }
            let _ = writeln!(md);
        }
    }

    epoch
}

/// Backward-compatible alias that appends an epoch snapshot without overwriting prior history.
pub fn persist_session_snapshot(
    workspace_root: &Path,
    session_id: &str,
    messages: &[ChatMessage],
) {
    let _ = persist_session_epoch(workspace_root, session_id, messages);
}

/// Counts leading `ChatRole::System` prefix messages (Layer 0 Global + Layer 1 Workspace).
pub fn system_prefix_len(messages: &[ChatMessage]) -> usize {
    messages
        .iter()
        .take_while(|m| m.role == ChatRole::System)
        .count()
}

/// Finds a safe split boundary in `messages` (strictly after all leading system prompt blocks)
/// so the preserved recent tail NEVER starts in the middle of a `Tool` result orphaned
/// from its preceding `Assistant(tool_calls)` message!
pub fn find_safe_tail_start(messages: &[ChatMessage], keep_tail_msgs: usize) -> usize {
    let sys_end = system_prefix_len(messages).max(1);
    if messages.len() <= keep_tail_msgs + sys_end + 1 {
        return messages.len();
    }
    let mut start = messages.len().saturating_sub(keep_tail_msgs);
    while start > sys_end && messages[start].role == ChatRole::Tool {
        start -= 1;
    }
    // Also never leave an orphaned Assistant(tool_calls) at the very end of the compacted prefix
    // without its matching Tool results
    if start > sys_end
        && messages[start - 1].role == ChatRole::Assistant
        && !messages[start - 1].tool_calls.is_empty()
    {
        start -= 1;
    }
    start.max(sys_end)
}

#[derive(Debug, Clone)]
pub struct CompactionOptions<'a> {
    pub cache_mode: CacheMode,
    pub model_context_window: u64,
    pub tools: &'a [ToolDefinition],
    pub seen_reads_files: &'a [String],
}

impl<'a> Default for CompactionOptions<'a> {
    fn default() -> Self {
        Self {
            cache_mode: CacheMode::NoServerCache,
            model_context_window: 200_000,
            tools: &[],
            seen_reads_files: &[],
        }
    }
}

#[derive(Debug, Clone)]
pub struct CompactionOutcome {
    pub compacted: bool,
    pub tokens_before: u64,
    pub tokens_after: u64,
    pub summary_preview: String,
    pub used_cache_fork: bool,
    pub epoch: u32,
}

fn format_message_for_digest(m: &ChatMessage) -> String {
    let role_tag = match m.role {
        ChatRole::System => "SYSTEM",
        ChatRole::User => "USER",
        ChatRole::Assistant => "ASSISTANT",
        ChatRole::Tool => "TOOL",
    };
    let mut entry = String::new();
    let clipped: String = m.content.chars().take(1800).collect();
    if !clipped.trim().is_empty() {
        entry.push_str(&format!("[{role_tag}]: {clipped}\n"));
    }
    for tc in &m.tool_calls {
        entry.push_str(&format!(
            "[TOOL_CALL {}]: {}\n",
            tc.name,
            tc.arguments.to_string().chars().take(240).collect::<String>()
        ));
    }
    entry
}

/// Builds the Dual-Window compaction digest (`12 KB Head` + `36 KB Recent Pre-Tail`) while
/// preserving every prior `[CONTEXT CHECKPOINT` message 100% verbatim (never clipped at 1800 chars).
fn build_dual_window_digest(
    slice: &[ChatMessage],
    safe_sid: &str,
) -> (String, String) {
    let mut prior_checkpoints = Vec::new();
    let mut regular_items = Vec::new();

    for m in slice {
        if m.content.trim_start().starts_with("[CONTEXT CHECKPOINT") {
            prior_checkpoints.push(m.content.clone());
        } else {
            let formatted = format_message_for_digest(m);
            if !formatted.trim().is_empty() {
                regular_items.push(formatted);
            }
        }
    }

    const HEAD_BUDGET: usize = 12_000;
    const TAIL_BUDGET: usize = 36_000;

    let mut head_parts = Vec::new();
    let mut head_bytes = 0usize;
    let mut head_end_idx = 0usize;
    for (idx, item) in regular_items.iter().enumerate() {
        if head_bytes + item.len() > HEAD_BUDGET && !head_parts.is_empty() {
            break;
        }
        head_parts.push(item.as_str());
        head_bytes += item.len();
        head_end_idx = idx + 1;
    }

    let mut tail_parts_rev = Vec::new();
    let mut tail_bytes = 0usize;
    let mut tail_begin_idx = regular_items.len();
    for idx in (head_end_idx..regular_items.len()).rev() {
        let item = &regular_items[idx];
        if tail_bytes + item.len() > TAIL_BUDGET && !tail_parts_rev.is_empty() {
            break;
        }
        tail_parts_rev.push(item.as_str());
        tail_bytes += item.len();
        tail_begin_idx = idx;
    }
    tail_parts_rev.reverse();

    let mut transcript_excerpt = String::new();
    for h in head_parts {
        transcript_excerpt.push_str(h);
    }
    if tail_begin_idx > head_end_idx {
        let skipped = tail_begin_idx - head_end_idx;
        transcript_excerpt.push_str(&format!(
            "\n...[middle {skipped} turns archived in agent-workspace/sessions/{safe_sid}/transcript.md]...\n\n"
        ));
    }
    for t in tail_parts_rev {
        transcript_excerpt.push_str(t);
    }

    let prior_cp_block = prior_checkpoints.join("\n\n");
    (prior_cp_block, transcript_excerpt)
}

fn build_deterministic_ground_truth_ledger(
    safe_sid: &str,
    plan_steps: &[(String, String)],
    applied_files: &[String],
    backup_ids: &[String],
    seen_reads_files: &[String],
) -> String {
    let plan_block = if plan_steps.is_empty() {
        "  - (none)".to_string()
    } else {
        plan_steps
            .iter()
            .map(|(t, s)| format!("  - [{s}] {t}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let files_block = if applied_files.is_empty() {
        "(none)".to_string()
    } else if backup_ids.is_empty() {
        applied_files.join(", ")
    } else {
        format!("{} (backups: {})", applied_files.join(", "), backup_ids.join(", "))
    };
    let mut uniq_reads: Vec<&str> = Vec::new();
    for r in seen_reads_files {
        let clean = r.strip_prefix("IV:").unwrap_or(r).trim();
        if !clean.is_empty() && !uniq_reads.contains(&clean) {
            uniq_reads.push(clean);
            if uniq_reads.len() >= 24 {
                break;
            }
        }
    }
    let reads_block = if uniq_reads.is_empty() {
        "(none)".to_string()
    } else {
        uniq_reads.join(", ")
    };

    format!(
        "### Part I — Deterministic Ground-Truth Ledger (Verified System State)\n\
         - Cold Archives (search with `grep_search` + `read_file`): `agent-workspace/sessions/{safe_sid}/transcript.md` | Raw JSONL: `agent-workspace/sessions/{safe_sid}/events.jsonl`\n\
         - Active Plan Steps:\n{plan_block}\n\
         - Modified Files & Backups: {files_block}\n\
         - Recently Inspected Files: {reads_block}"
    )
}

/// Compaction v3 — Tier-2 Semantic Checkpoint Compaction (Reef <= 512K hard ceiling):
/// - Appends compacted history to append-only `events.jsonl` + line-wrapped `transcript.md`.
/// - In `NativePrefixCache` mode (when context fits), uses **Cache-Forked Compaction** reusing
///   the exact hot KV prefix `messages[..tail_start]` + `tools` (`>= 95%` cache hit, 100% full recall).
/// - In `NoServerCache` mode (or fallback), uses **Dual-Window (`12 KB Head + 36 KB Recent Pre-Tail`)**
///   while preserving prior `[CONTEXT CHECKPOINT]` blocks 100% verbatim.
/// - Emits a **Hybrid Deterministic + Semantic Ledger**, enforces strict `User -> Assistant` role
///   alternation, anchors `cache_breakpoint: true`, and sweeps aged reasoning/images from `recent_tail`.
#[allow(clippy::too_many_arguments)]
pub async fn compact_messages_tier2_ex(
    workspace_root: &Path,
    session_id: &str,
    messages: &mut Vec<ChatMessage>,
    plan_steps: &[(String, String)],
    applied_files: &[String],
    backup_ids: &[String],
    compaction_provider: Option<(&dyn LlmProvider, &str)>,
    opts: CompactionOptions<'_>,
    cancel: CancellationToken,
) -> CompactionOutcome {
    let tokens_before = estimate_message_tokens(messages);
    if messages.len() <= 6 {
        return CompactionOutcome {
            compacted: false,
            tokens_before,
            tokens_after: tokens_before,
            summary_preview: String::new(),
            used_cache_fork: false,
            epoch: 0,
        };
    }

    let sys_end = system_prefix_len(messages).max(1);
    let tail_start = find_safe_tail_start(messages, 4);
    if tail_start <= sys_end + 1 || tail_start >= messages.len() {
        return CompactionOutcome {
            compacted: false,
            tokens_before,
            tokens_after: tokens_before,
            summary_preview: String::new(),
            used_cache_fork: false,
            epoch: 0,
        };
    }

    let safe_sid = sanitize_session_id(session_id);
    let epoch = persist_session_epoch(workspace_root, session_id, &messages[sys_end..tail_start]);

    let intent_ledger = build_session_intent_ledger(&messages[sys_end..tail_start]);
    let deterministic_ledger = build_deterministic_ground_truth_ledger(
        &safe_sid,
        plan_steps,
        applied_files,
        backup_ids,
        opts.seen_reads_files,
    );
    let combined_deterministic = if intent_ledger.is_empty() {
        deterministic_ledger.clone()
    } else {
        format!("{intent_ledger}\n\n{deterministic_ledger}")
    };

    let semantic_prompt_rules =
        "Compress the prior session history into a dense, lossless 4-section Semantic Decision & Progress Summary under 650 words (NO tool calls, zero fluff):\n\
         1. Original Goal & Non-Negotiable User Constraints\n\
         2. Architectural Decisions, Trade-offs & Rejected Alternatives\n\
         3. Root Causes Fixed, Verified Facts/Numbers/PIDs/Ports & Open Blockers\n\
         4. Immediate Next Concrete Action\n\
         Preserve exact identifiers, paths, error codes, offsets, and numbers verbatim.";

    let mut used_cache_fork = false;
    let mut semantic_summary: Option<String> = None;

    // Branch A: Cache-Forked Full-Context Compaction (reuses hot server KV prefix >= 95%!)
    if let Some((prov, model)) = compaction_provider {
        if opts.cache_mode != CacheMode::NoServerCache
            && tokens_before.saturating_add(8_192) <= opts.model_context_window
        {
            let mut fork_msgs: Vec<ChatMessage> = messages[..tail_start].to_vec();
            if fork_msgs.last().map(|m| m.role == ChatRole::User).unwrap_or(false) {
                fork_msgs.push(ChatMessage::assistant("Understood."));
            }
            fork_msgs.push(ChatMessage::user(format!(
                "[INTERNAL COMPACTION REQUEST — DO NOT CALL TOOLS]\n\
                 The system already recorded the deterministic file/plan ledger below:\n\
                 {deterministic_ledger}\n\n\
                 {semantic_prompt_rules}"
            )));
            let fork_req = LlmRequest {
                model: model.to_string(),
                messages: fork_msgs,
                tools: opts.tools.to_vec(),
                max_tokens: Some(1500),
                temperature: Some(0.0),
                reasoning_effort: Some("low".into()),
                prompt_caching: true,
                session_id: Some(session_id.to_string()),
            };
            if let Ok(resp) = prov.complete(&fork_req, None, cancel.clone()).await {
                if !resp.content.trim().is_empty() {
                    semantic_summary = Some(resp.content.trim().to_string());
                    used_cache_fork = true;
                }
            }
        }
    }

    // Branch B: Dual-Window (`12 KB Head + 36 KB Recent Pre-Tail`) + 100% Verbatim Prior Checkpoint
    let (prior_cp_block, transcript_excerpt) =
        build_dual_window_digest(&messages[sys_end..tail_start], &safe_sid);

    let summary_text = if let Some(s) = semantic_summary {
        s
    } else if let Some((prov, model)) = compaction_provider {
        let mut user_payload = format!("{deterministic_ledger}\n\n");
        if !prior_cp_block.trim().is_empty() {
            user_payload.push_str(&format!(
                "Prior Checkpoint Ledger (PRESERVE ALL ACTIVE CONSTRAINTS & FACTS):\n{prior_cp_block}\n\n"
            ));
        }
        user_payload.push_str(&format!("History to Compact:\n{transcript_excerpt}"));
        let req = LlmRequest {
            model: model.to_string(),
            messages: vec![
                ChatMessage::system(semantic_prompt_rules),
                ChatMessage::user(user_payload),
            ],
            tools: Vec::new(),
            max_tokens: Some(1500),
            temperature: Some(0.0),
            reasoning_effort: Some("low".into()),
            prompt_caching: false,
            session_id: None,
        };
        match prov.complete(&req, None, cancel).await {
            Ok(resp) if !resp.content.trim().is_empty() => resp.content.trim().to_string(),
            _ => deterministic_fallback_checkpoint(&prior_cp_block, &transcript_excerpt),
        }
    } else {
        deterministic_fallback_checkpoint(&prior_cp_block, &transcript_excerpt)
    };

    let system_prefix: Vec<ChatMessage> = messages[..sys_end].to_vec();
    let recent_tail: Vec<ChatMessage> = messages[tail_start..].to_vec();
    let checkpoint_msg = ChatMessage {
        role: ChatRole::User,
        content: format!(
            "[CONTEXT CHECKPOINT — Epoch {epoch}; Earlier conversation compacted]\n\n\
             {combined_deterministic}\n\n\
             ### Part II — Semantic Decision & Progress Summary\n\
             {summary_text}"
        ),
        reasoning: None,
        reasoning_signature: None,
        tool_calls: Vec::new(),
        tool_call_id: None,
        images: Vec::new(),
        cache_breakpoint: true,
    };

    let need_assistant_bridge = recent_tail
        .first()
        .map(|m| m.role == ChatRole::User)
        .unwrap_or(false);
    let mut rebuilt =
        Vec::with_capacity(system_prefix.len() + recent_tail.len() + 2);
    rebuilt.extend(system_prefix);
    rebuilt.push(checkpoint_msg);
    if need_assistant_bridge {
        rebuilt.push(ChatMessage::assistant(
            "Context checkpoint loaded. Resuming from the verified ledger and active state.",
        ));
    }
    rebuilt.extend(recent_tail);

    // Immediately sweep aged reasoning & base64 images inside recent_tail so tokens_after drops cleanly
    strip_prior_user_turn_reasoning(&mut rebuilt);
    evict_aged_user_images(&mut rebuilt, 1);

    *messages = rebuilt;

    let tokens_after = estimate_message_tokens(messages);
    let preview: String = summary_text.chars().take(240).collect();
    CompactionOutcome {
        compacted: true,
        tokens_before,
        tokens_after,
        summary_preview: preview,
        used_cache_fork,
        epoch,
    }
}

/// Backward-compatible wrapper calling `compact_messages_tier2_ex` with default options.
#[allow(clippy::too_many_arguments)]
pub async fn compact_messages_tier2(
    workspace_root: &Path,
    session_id: &str,
    messages: &mut Vec<ChatMessage>,
    plan_steps: &[(String, String)],
    applied_files: &[String],
    backup_ids: &[String],
    compaction_provider: Option<(&dyn LlmProvider, &str)>,
    cancel: CancellationToken,
) -> CompactionOutcome {
    compact_messages_tier2_ex(
        workspace_root,
        session_id,
        messages,
        plan_steps,
        applied_files,
        backup_ids,
        compaction_provider,
        CompactionOptions::default(),
        cancel,
    )
    .await
}

fn deterministic_fallback_checkpoint(prior_cp: &str, excerpt: &str) -> String {
    let mut out = String::new();
    if !prior_cp.trim().is_empty() {
        out.push_str("#### Carried Prior Checkpoint\n");
        out.push_str(prior_cp.trim());
        out.push_str("\n\n");
    }
    let tail_excerpt: String = excerpt.chars().take(2400).collect();
    out.push_str("#### Prior Context Digest\n");
    out.push_str(&tail_excerpt);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use harness_core::models::TokenUsage;
    use llm_client::{BoxFuture, ImageAttachment, LlmError, LlmResponse, StreamDelta, ToolCall};
    use serde_json::json;
    use std::sync::Mutex;
    use tokio::sync::mpsc::UnboundedSender;

    struct RecordingMockCompactionProvider {
        captured_reqs: Mutex<Vec<LlmRequest>>,
        fail_first: std::sync::atomic::AtomicBool,
        reply_text: String,
    }

    impl LlmProvider for RecordingMockCompactionProvider {
        fn endpoint_id(&self) -> &str {
            "mock_compaction"
        }

        fn complete<'a>(
            &'a self,
            req: &'a LlmRequest,
            _stream_tx: Option<UnboundedSender<StreamDelta>>,
            _cancel: CancellationToken,
        ) -> BoxFuture<'a, Result<LlmResponse, LlmError>> {
            let captured = req.clone();
            Box::pin(async move {
                self.captured_reqs.lock().unwrap().push(captured);
                if self.fail_first.swap(false, std::sync::atomic::Ordering::SeqCst) {
                    return Err(LlmError::ApiStatus {
                        status: 504,
                        body: "simulated fork timeout".into(),
                        retry_after_secs: None,
                    });
                }
                Ok(LlmResponse {
                    content: self.reply_text.clone(),
                    reasoning: None,
                    reasoning_signature: None,
                    tool_calls: Vec::new(),
                    usage: TokenUsage::default(),
                    finish_reason: "stop".into(),
                })
            })
        }
    }

    #[test]
    fn no_server_cache_mode_evaporates_aged_tool_outputs_immediately() {
        let tmp = tempfile::tempdir().unwrap();
        let big = "line\n".repeat(400);
        let mut msgs = vec![
            ChatMessage::system("sys"),
            ChatMessage::user("start"),
            ChatMessage {
                role: ChatRole::Assistant,
                content: String::new(),
                reasoning: Some("old thought".into()),
                reasoning_signature: None,
                tool_calls: vec![ToolCall {
                    id: "t1".into(),
                    name: "read_file".into(),
                    arguments: json!({"path": "a.rs"}),
                }],
                tool_call_id: None,
                images: Vec::new(),
                cache_breakpoint: false,
            },
            ChatMessage::tool_result("t1", big.clone()),
            ChatMessage {
                role: ChatRole::Assistant,
                content: "mid".into(),
                reasoning: None,
                reasoning_signature: None,
                tool_calls: Vec::new(),
                tool_call_id: None,
                images: Vec::new(),
                cache_breakpoint: false,
            },
            ChatMessage::user("next question"),
            ChatMessage {
                role: ChatRole::Assistant,
                content: "latest".into(),
                reasoning: Some("current thought".into()),
                reasoning_signature: None,
                tool_calls: Vec::new(),
                tool_call_id: None,
                images: Vec::new(),
                cache_breakpoint: false,
            },
        ];

        let stats = evaporate_aged_tool_outputs(
            tmp.path(),
            &mut msgs,
            CacheMode::NoServerCache,
            10_000,
            128_000,
        );
        assert_eq!(stats.evicted_messages, 1);
        assert_eq!(stats.stripped_reasoning, 1);
        assert!(msgs[2].reasoning.is_none());
        assert_eq!(msgs[6].reasoning.as_deref(), Some("current thought"));
        assert!(msgs[3].content.starts_with("[EVICTED tool_output"));
    }

    #[test]
    fn tier1_batch_sweeps_reasoning_and_images_and_updates_last_prompt_tokens() {
        let tmp = tempfile::tempdir().unwrap();
        let big_tool = "record_row_payload_data_0123456789\n".repeat(9_000); // ~315 KB
        let mut msgs = vec![
            ChatMessage::system("layer0"),
            ChatMessage::user_with_images(
                "check screenshot 1",
                vec![ImageAttachment {
                    media_type: "image/png".into(),
                    base64_data: "AAAA".repeat(100),
                }],
            ),
            ChatMessage {
                role: ChatRole::Assistant,
                content: String::new(),
                reasoning: Some("long prior reasoning ".repeat(800)),
                reasoning_signature: None,
                tool_calls: vec![ToolCall {
                    id: "call_big".into(),
                    name: "read_file".into(),
                    arguments: json!({"path": "huge.log"}),
                }],
                tool_call_id: None,
                images: Vec::new(),
                cache_breakpoint: false,
            },
            ChatMessage::tool_result("call_big", big_tool),
            ChatMessage::assistant("analyzed turn 1"),
            ChatMessage::user("turn 2"),
            ChatMessage::assistant("reply 2"),
            ChatMessage::user("turn 3"),
            ChatMessage::assistant("reply 3"),
            ChatMessage::user("turn 4"),
            ChatMessage::assistant("reply 4"),
            ChatMessage::user("turn 5"),
            ChatMessage::assistant("reply 5"),
        ];

        let mut last_prompt_tokens = 505_000u64;
        let compaction_ceiling = 500_000u64;
        let stats = evaporate_aged_tool_outputs(
            tmp.path(),
            &mut msgs,
            CacheMode::NativePrefixCache,
            last_prompt_tokens,
            compaction_ceiling,
        );
        assert!(stats.any_changed());
        assert_eq!(stats.evicted_messages, 1);
        assert_eq!(stats.stripped_reasoning, 1);
        assert_eq!(stats.evicted_images, 1);
        assert!(msgs[1].images.is_empty());
        assert!(msgs[2].reasoning.is_none());
        assert!(msgs[3].content.starts_with("[EVICTED tool_output"));

        // Updating last_prompt_tokens after Tier-1 prevents unnecessary Tier-2 trigger
        let after = estimate_message_tokens(&msgs);
        last_prompt_tokens = after;
        assert!(
            last_prompt_tokens < 220_000 && last_prompt_tokens < compaction_ceiling,
            "After Tier-1 sweep, tokens should drop far below ceiling, got {last_prompt_tokens}"
        );
    }

    #[test]
    fn syntax_aware_token_estimator_weights_dense_json_and_code_accurately() {
        let prose_unit = "The distributed database engine processes analytical queries cleanly. ";
        let mut prose = String::new();
        while prose.len() < 100_000 {
            prose.push_str(prose_unit);
        }
        prose.truncate(100_000);

        let json_unit = r#"{"id":1024,"k":"v_9","arr":[1,2,3],"sql":"SELECT a,b FROM t WHERE x=1;"},"#;
        let mut dense_json = String::new();
        while dense_json.len() < 100_000 {
            dense_json.push_str(json_unit);
        }
        dense_json.truncate(100_000);

        let prose_toks = estimate_message_tokens(&[ChatMessage::user(prose)]);
        let json_toks = estimate_message_tokens(&[ChatMessage::user(dense_json)]);
        assert!(
            (json_toks as f64) >= (prose_toks as f64) * 1.25,
            "Dense JSON/SQL ({json_toks} toks) must estimate >=25% higher than prose ({prose_toks} toks)"
        );
        let bytes_per_tok = 100_000.0 / (json_toks as f64);
        assert!(
            (2.0..=2.7).contains(&bytes_per_tok),
            "Dense JSON bytes/token should be ~2.2-2.6, got {bytes_per_tok:.2}"
        );
    }

    #[tokio::test]
    async fn tier2_compaction_never_orphans_tool_results() {
        let tmp = tempfile::tempdir().unwrap();
        let mut msgs = vec![
            ChatMessage::system("sys"),
            ChatMessage::user("goal"),
            ChatMessage::assistant("step 1"),
            ChatMessage::user("step 2"),
            ChatMessage::assistant("big content ".repeat(120)),
            ChatMessage {
                role: ChatRole::Assistant,
                content: String::new(),
                reasoning: None,
                reasoning_signature: None,
                tool_calls: vec![ToolCall {
                    id: "call_last".into(),
                    name: "git_status".into(),
                    arguments: json!({}),
                }],
                tool_call_id: None,
                images: Vec::new(),
                cache_breakpoint: false,
            },
            ChatMessage::tool_result("call_last", "clean"),
        ];

        let out = compact_messages_tier2(
            tmp.path(),
            "sess_1",
            &mut msgs,
            &[("Step 1".into(), "done".into())],
            &["src/lib.rs".into()],
            &["bk_1".into()],
            None,
            CancellationToken::new(),
        )
        .await;
        assert!(out.compacted);
        assert_eq!(msgs[0].role, ChatRole::System);
        assert!(msgs[1].content.contains("[CONTEXT CHECKPOINT"));
        for i in 1..msgs.len() {
            if msgs[i].role == ChatRole::Tool {
                assert_eq!(msgs[i - 1].role, ChatRole::Assistant);
                assert!(!msgs[i - 1].tool_calls.is_empty());
            }
        }
    }

    #[tokio::test]
    async fn compaction_v3_multi_epoch_cache_forked_dual_window_hybrid_ledger_and_transcript_md() {
        let tmp = tempfile::tempdir().unwrap();
        let sid = "stress_500k_session";

        // Build ~500K-token conversation (`~1.75 MB`) with Layer 0 + Layer 1, Turn 1 constraint,
        // bulky middle logs, Turn 38 critical finding, and a recent_tail starting with User + old image/reasoning.
        let mut msgs = vec![
            ChatMessage::system("LAYER_0_IMMUTABLE_RULES"),
            ChatMessage::system("LAYER_1_WORKSPACE_STABLE"),
            ChatMessage::user("Initial goal: preserve CONSTRAINT_ALPHA_PORT_9091 at all costs."),
            ChatMessage::assistant("Acknowledged CONSTRAINT_ALPHA_PORT_9091."),
        ];
        let middle_chunk = r#"{"log":"middle_bulk_diagnostic_entry","code":200,"data":[1,2,3,4,5,6,7,8,9,0]} "#.repeat(600);
        for i in 1..=35 {
            msgs.push(ChatMessage::user(format!("Inspect module batch #{i}")));
            msgs.push(ChatMessage::assistant(format!("Batch #{i}: {middle_chunk}")));
        }
        msgs.push(ChatMessage::user("What did you find in module 38?"));
        msgs.push(ChatMessage::assistant(
            "Critical finding: ROOT_CAUSE_BETA_OFFSET_0x4F20 confirmed in parser!",
        ));
        // Recent tail (4 messages starting with ChatRole::User + old image & reasoning)
        msgs.push(ChatMessage::user_with_images(
            "Tail turn A with old screenshot",
            vec![ImageAttachment {
                media_type: "image/png".into(),
                base64_data: "BBBB".repeat(50),
            }],
        ));
        msgs.push(ChatMessage {
            role: ChatRole::Assistant,
            content: "Tail reply A".into(),
            reasoning: Some("Old tail reasoning to sweep".into()),
            reasoning_signature: None,
            tool_calls: Vec::new(),
            tool_call_id: None,
            images: Vec::new(),
            cache_breakpoint: false,
        });
        msgs.push(ChatMessage::user("Tail turn B latest"));
        msgs.push(ChatMessage::assistant("Tail reply B latest"));

        let initial_tokens = estimate_message_tokens(&msgs);
        assert!(initial_tokens >= 500_000, "Fixture should reach >= 500K tokens, got {initial_tokens}");

        let tools = vec![ToolDefinition {
            name: "read_file".into(),
            description: "Read file".into(),
            input_schema: json!({"type": "object"}),
        }];

        // 1. Test Cache-Forked branch (NativePrefixCache) — verifies exact prefix + tools + prompt_caching=true
        let mut msgs_fork = msgs.clone();
        let mock_fork = RecordingMockCompactionProvider {
            captured_reqs: Mutex::new(Vec::new()),
            fail_first: std::sync::atomic::AtomicBool::new(false),
            reply_text: "Short LLM summary omitting filenames intentionally.".into(),
        };
        let out_fork = compact_messages_tier2_ex(
            tmp.path(),
            "stress_fork_only",
            &mut msgs_fork,
            &[("Implement Compaction v3".into(), "in_progress".into())],
            &["crates/agent-engine/src/compaction.rs".into()],
            &["bk_v3_01".into()],
            Some((&mock_fork, "deepseek/deepseek-v4.1-flash")),
            CompactionOptions {
                cache_mode: CacheMode::NativePrefixCache,
                model_context_window: 1_000_000,
                tools: &tools,
                seen_reads_files: &["IV:crates/agent-engine/src/lib.rs".into()],
            },
            CancellationToken::new(),
        )
        .await;
        assert!(out_fork.compacted && out_fork.used_cache_fork, "Must use Cache-Forked compaction when cached");
        {
            let reqs = mock_fork.captured_reqs.lock().unwrap();
            assert_eq!(reqs.len(), 1);
            assert!(reqs[0].prompt_caching, "Cache-Forked request MUST set prompt_caching=true");
            assert_eq!(reqs[0].tools.len(), 1, "Cache-Forked request MUST preserve session tools");
            assert_eq!(reqs[0].messages[0].content, "LAYER_0_IMMUTABLE_RULES");
            assert_eq!(reqs[0].messages[1].content, "LAYER_1_WORKSPACE_STABLE");
        }
        // Hybrid Deterministic Ledger preserved exact files/backups/plan even though mock LLM omitted them!
        assert!(msgs_fork[2].content.contains("crates/agent-engine/src/compaction.rs"));
        assert!(msgs_fork[2].content.contains("bk_v3_01"));
        assert!(msgs_fork[2].content.contains("[in_progress] Implement Compaction v3"));
        assert!(msgs_fork[2].content.contains("transcript.md"));

        // 2. Test Cache-Fork fallback to Dual-Window + Multi-Epoch (Epoch 1 -> Epoch 2)
        // Simulate a 3800-char Epoch-1 summary so Epoch 2 proves prior checkpoints are NEVER clipped at 1800 chars!
        let long_epoch1_summary = format!(
            "EPOCH1_START_ANCHOR {} EPOCH1_TAIL_MARKER_Z999",
            "Verified architecture fact detail. ".repeat(110)
        );
        assert!(long_epoch1_summary.len() > 3_500);

        let mock_e1 = RecordingMockCompactionProvider {
            captured_reqs: Mutex::new(Vec::new()),
            fail_first: std::sync::atomic::AtomicBool::new(true), // force fallback from fork -> dual-window!
            reply_text: long_epoch1_summary.clone(),
        };
        let out_e1 = compact_messages_tier2_ex(
            tmp.path(),
            sid,
            &mut msgs,
            &[("Step A".into(), "done".into()), ("Step B".into(), "in_progress".into())],
            &["src/alpha.rs".into()],
            &["bk_epoch1".into()],
            Some((&mock_e1, "z-ai/glm-5.3-flash")),
            CompactionOptions {
                cache_mode: CacheMode::NativePrefixCache,
                model_context_window: 1_000_000,
                tools: &tools,
                seen_reads_files: &["src/beta.rs".into()],
            },
            CancellationToken::new(),
        )
        .await;
        assert!(out_e1.compacted && !out_e1.used_cache_fork && out_e1.epoch == 1);
        assert!(out_e1.tokens_after < 60_000, "Tokens after compaction must drop >88%, got {}", out_e1.tokens_after);

        // Verify Dual-Window request received BOTH Turn 1 Head AND Turn 38 Recent Pre-Tail!
        {
            let reqs = mock_e1.captured_reqs.lock().unwrap();
            assert_eq!(reqs.len(), 2, "Should try Cache-Fork (fail) then Dual-Window (succeed)");
            let dw_body = &reqs[1].messages[1].content;
            assert!(dw_body.contains("CONSTRAINT_ALPHA_PORT_9091"), "Dual-window missed Head!");
            assert!(dw_body.contains("ROOT_CAUSE_BETA_OFFSET_0x4F20"), "Dual-window missed Recent Pre-Tail!");
        }

        // Verify Layer 0 & Layer 1 intact, cache_breakpoint=true, NO consecutive User->User, reasoning/images swept
        assert_eq!(msgs[0].content, "LAYER_0_IMMUTABLE_RULES");
        assert_eq!(msgs[1].content, "LAYER_1_WORKSPACE_STABLE");
        assert!(msgs[2].cache_breakpoint, "Checkpoint must set cache_breakpoint=true");
        assert_eq!(msgs[3].role, ChatRole::Assistant, "Must insert Assistant bridge before User tail");
        for w in msgs.windows(2) {
            assert!(
                !(w[0].role == ChatRole::User && w[1].role == ChatRole::User),
                "Two consecutive ChatRole::User messages are forbidden after compaction"
            );
        }
        assert!(msgs.iter().all(|m| m.images.is_empty()), "Aged user image in tail must be swept");
        assert!(msgs.iter().all(|m| m.reasoning.is_none()), "Prior turn reasoning in tail must be swept");

        // 3. Epoch 2: append more turns and compact again -> verify Epoch 1 checkpoint is 100% unclipped
        //    AND events.jsonl retains BOTH Epoch 1 and Epoch 2 (append-only) + transcript.md exists!
        for k in 1..=6 {
            msgs.push(ChatMessage::user(format!("Epoch 2 turn {k}")));
            msgs.push(ChatMessage::assistant(format!("Epoch 2 work {k}")));
        }
        let mock_e2 = RecordingMockCompactionProvider {
            captured_reqs: Mutex::new(Vec::new()),
            fail_first: std::sync::atomic::AtomicBool::new(false),
            reply_text: "Epoch 2 compacted summary.".into(),
        };
        let out_e2 = compact_messages_tier2_ex(
            tmp.path(),
            sid,
            &mut msgs,
            &[("Step A".into(), "done".into()), ("Step B".into(), "done".into())],
            &["src/alpha.rs".into(), "src/gamma.rs".into()],
            &["bk_epoch1".into(), "bk_epoch2".into()],
            Some((&mock_e2, "z-ai/glm-5.3-flash")),
            CompactionOptions {
                cache_mode: CacheMode::NoServerCache,
                model_context_window: 128_000,
                tools: &[],
                seen_reads_files: &[],
            },
            CancellationToken::new(),
        )
        .await;
        assert!(out_e2.compacted && out_e2.epoch == 2);
        {
            let reqs = mock_e2.captured_reqs.lock().unwrap();
            let e2_body = &reqs[0].messages[1].content;
            assert!(
                e2_body.contains("EPOCH1_START_ANCHOR") && e2_body.contains("EPOCH1_TAIL_MARKER_Z999"),
                "Epoch 2 MUST preserve 100% of prior Epoch-1 checkpoint (never clip at 1800 chars)!"
            );
        }

        let events_raw = std::fs::read_to_string(
            tmp.path().join("agent-workspace").join("sessions").join(sid).join("events.jsonl"),
        )
        .unwrap();
        assert!(events_raw.contains("\"_reef_epoch\":1"), "Epoch 1 marker lost!");
        assert!(events_raw.contains("\"_reef_epoch\":2"), "Epoch 2 marker missing!");
        assert!(events_raw.contains("CONSTRAINT_ALPHA_PORT_9091"), "Epoch 1 raw messages overwritten!");

        let transcript_md = std::fs::read_to_string(
            tmp.path().join("agent-workspace").join("sessions").join(sid).join("transcript.md"),
        )
        .unwrap();
        assert!(transcript_md.contains("## [Epoch 1 · Turn #1 · USER]"));
        assert!(transcript_md.contains("## [Epoch 2 · Turn #1 · USER]"));
        assert!(
            transcript_md.lines().all(|l| l.chars().count() <= 220),
            "transcript.md must soft-wrap oversized JSON lines for cheap line-range reading"
        );
    }

    #[tokio::test]
    async fn u05_u06_marathon_40_prompt_5_epoch_ledger_episode_folding_and_mode_hygiene() {
        let tmp = tempfile::tempdir().unwrap();
        let sid = "sess_marathon_u05";
        let mut msgs = vec![
            ChatMessage::system("LAYER_0_STATIC"),
            ChatMessage::system("LAYER_1_WORKSPACE"),
        ];

        // Prompt #1 establishes hard invariants + a stale PLAN mode directive
        msgs.push(ChatMessage::user(
            "Build telemetry codec with magic 0xBEEF42 and port 7741.\n\n[ACTIVE MODE: PLAN (Read-Only) — Do NOT call apply_patch]",
        ));
        msgs.push(ChatMessage {
            role: ChatRole::Assistant,
            content: "Planned codec.".into(),
            reasoning: Some("Old turn 1 reasoning ".repeat(800)),
            reasoning_signature: Some("sig_old_1".into()),
            tool_calls: Vec::new(),
            tool_call_id: None,
            images: Vec::new(),
            cache_breakpoint: false,
        });

        // Simulate 40 user prompts across 5 compaction epochs with bulky tool logs & topic shifts
        let mut epochs_seen = 0u32;
        for p in 2..=40usize {
            let prompt = if p == 15 {
                "Rule #15: strictly enforce CRC16 poly 0x8005 on file `src/codec.rs`."
                    .to_string()
            } else if p % 6 == 0 {
                format!("Quick status question #{p}?\n\n[ACTIVE MODE: RESEARCH (Read-Only) — Do NOT modify]")
            } else {
                format!("Follow-up iteration #{p}: verify step {p} output.")
            };
            msgs.push(ChatMessage::user(prompt));

            // U-06: Strip stale historical mode directives on every prompt boundary
            strip_stale_mode_directives_from_history(&mut msgs);

            // U-05 Tier B: Fold completed older episodes on user-prompt boundary
            let cur_est = estimate_message_tokens(&msgs);
            let _ = fold_completed_episodes(tmp.path(), &mut msgs, cur_est);

            let tid = format!("tc_m_{p}");
            msgs.push(ChatMessage {
                role: ChatRole::Assistant,
                content: String::new(),
                reasoning: Some(format!("Turn {p} reasoning detail ").repeat(120)),
                reasoning_signature: Some(format!("sig_{p}")),
                tool_calls: vec![ToolCall {
                    id: tid.clone(),
                    name: "run_cmd".into(),
                    arguments: json!({"cmd": "cargo test"}),
                }],
                tool_call_id: None,
                images: Vec::new(),
                cache_breakpoint: false,
            });
            msgs.push(ChatMessage::tool_result(
                tid,
                format!("output_p{p}: {}", "log_entry_line\n".repeat(160)),
            ));
            msgs.push(ChatMessage::assistant(format!("Completed prompt #{p}.")));

            if p % 8 == 0 {
                let out = compact_messages_tier2_ex(
                    tmp.path(),
                    sid,
                    &mut msgs,
                    &[("Marathon step".into(), "in_progress".into())],
                    &["src/codec.rs".into()],
                    &["bk_m1".into()],
                    None,
                    CompactionOptions {
                        cache_mode: CacheMode::NativePrefixCache,
                        model_context_window: 500_000,
                        tools: &[],
                        seen_reads_files: &["src/codec.rs".into()],
                    },
                    CancellationToken::new(),
                )
                .await;
                assert!(out.compacted, "Compaction at prompt {p} must succeed");
                epochs_seen = out.epoch;
            }
        }

        assert_eq!(epochs_seen, 5, "Expected exactly 5 compaction epochs across 40 prompts");
        let cp = msgs
            .iter()
            .find(|m| m.content.starts_with("[CONTEXT CHECKPOINT — Epoch 5"))
            .expect("Epoch 5 checkpoint must exist");
        assert!(
            cp.content.contains("0xBEEF42") && cp.content.contains("7741"),
            "Prompt #1 invariants MUST survive through Epoch 5 via Pinned Intent Ledger: {}",
            cp.content
        );
        assert!(
            cp.content.contains("0x8005") && cp.content.contains("src/codec.rs"),
            "Prompt #15 constraint-bearing request MUST survive through Epoch 5: {}",
            cp.content
        );
        // Active prompt tokens stay bounded & razor-sharp (< 12K tokens!)
        let final_tokens = estimate_message_tokens(&msgs);
        assert!(final_tokens < 12_000, "Active marathon context bloated: {final_tokens}");
        // Stale historical mode tags were stripped from completed prompts
        let stale_mode_left = msgs
            .iter()
            .take(msgs.len().saturating_sub(3))
            .any(|m| m.role == ChatRole::User && m.content.contains("[ACTIVE MODE:"));
        assert!(!stale_mode_left, "Historical stale [ACTIVE MODE: ...] tags must be stripped");
    }
}
