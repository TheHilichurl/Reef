pub mod discovery;
pub mod providers;
pub mod tool_registry;
pub mod vault;

use harness_core::models::TokenUsage;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::future::Future;
use std::pin::Pin;
use thiserror::Error;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Error)]
pub enum LlmError {
    #[error("missing API key for endpoint '{endpoint_id}' (vault/env: {env_var})")]
    MissingApiKey {
        endpoint_id: String,
        env_var: String,
    },
    #[error("HTTP transport error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("API returned HTTP {status}: {body}")]
    ApiStatus {
        status: u16,
        body: String,
        retry_after_secs: Option<u64>,
    },
    #[error("invalid response payload: {0}")]
    Parse(String),
    #[error("stream stalled or network timed out waiting for model: {0}")]
    StreamStalled(String),
    #[error("model returned empty response without content or tool calls: {0}")]
    EmptyResponse(String),
    #[error("request cancelled")]
    Cancelled,
    #[error("no healthy endpoint available for provider '{0}'")]
    NoHealthyEndpoint(String),
}

impl LlmError {
    pub fn is_retryable(&self) -> bool {
        if self.is_quota_exhausted() {
            return false;
        }
        match self {
            Self::Http(_) | Self::StreamStalled(_) | Self::EmptyResponse(_) => true,
            Self::ApiStatus { status, body, .. } => {
                if matches!(
                    *status,
                    408 | 409 | 425 | 429 | 500 | 502 | 503 | 504 | 520 | 521 | 522 | 523 | 524 | 529
                ) {
                    return true;
                }
                // SB-04: Aggregator/proxy gateways sometimes map transient backend high-load or
                // pool unavailability onto 4xx status codes (e.g., HTTP 404/400/422 with
                // "temporarily unavailable due to high load. Please retry shortly."). Classify
                // these strictly by explicit transient semantics while never retrying auth/quota.
                if matches!(*status, 400 | 404 | 422) {
                    let lower = body.to_ascii_lowercase();
                    return lower.contains("temporarily unavailable")
                        || lower.contains("high load")
                        || lower.contains("overloaded")
                        || lower.contains("please retry")
                        || lower.contains("retry shortly")
                        || lower.contains("try again later")
                        || lower.contains("service unavailable")
                        || lower.contains("upstream unavailable")
                        || lower.contains("upstream timeout")
                        || lower.contains("upstream error")
                        || lower.contains("capacity exceeded")
                        || lower.contains("server is busy")
                        || lower.contains("too many requests")
                        || lower.contains("rate limit");
                }
                false
            }
            _ => false,
        }
    }

    pub fn retry_after_secs(&self) -> Option<u64> {
        match self {
            Self::ApiStatus {
                retry_after_secs, ..
            } => *retry_after_secs,
            _ => None,
        }
    }

    pub fn is_quota_exhausted(&self) -> bool {
        match self {
            Self::ApiStatus { status, body, .. } => {
                if *status == 402 {
                    return true;
                }
                let lower = body.to_ascii_lowercase();
                lower.contains("insufficient_quota")
                    || lower.contains("insufficient_balance")
                    || lower.contains("balance exhausted")
                    || lower.contains("quota exceeded")
                    || lower.contains("credit balance is too low")
            }
            _ => false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChatRole {
    System,
    User,
    Assistant,
    Tool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageAttachment {
    pub media_type: String,
    pub base64_data: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: ChatRole,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<String>,
    /// Preserved thinking signature required by Anthropic `/v1/messages` multi-turn thinking blocks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_signature: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<ToolCall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<ImageAttachment>,
    #[serde(default)]
    pub cache_breakpoint: bool,
}

impl ChatMessage {
    pub fn system(content: impl Into<String>) -> Self {
        Self {
            role: ChatRole::System,
            content: content.into(),
            reasoning: None,
            reasoning_signature: None,
            tool_calls: Vec::new(),
            tool_call_id: None,
            images: Vec::new(),
            cache_breakpoint: true,
        }
    }

    pub fn user(content: impl Into<String>) -> Self {
        Self {
            role: ChatRole::User,
            content: content.into(),
            reasoning: None,
            reasoning_signature: None,
            tool_calls: Vec::new(),
            tool_call_id: None,
            images: Vec::new(),
            cache_breakpoint: false,
        }
    }

    pub fn assistant(content: impl Into<String>) -> Self {
        Self {
            role: ChatRole::Assistant,
            content: content.into(),
            reasoning: None,
            reasoning_signature: None,
            tool_calls: Vec::new(),
            tool_call_id: None,
            images: Vec::new(),
            cache_breakpoint: false,
        }
    }

    pub fn user_with_images(content: impl Into<String>, images: Vec<ImageAttachment>) -> Self {
        Self {
            role: ChatRole::User,
            content: content.into(),
            reasoning: None,
            reasoning_signature: None,
            tool_calls: Vec::new(),
            tool_call_id: None,
            images,
            cache_breakpoint: false,
        }
    }

    pub fn tool_result(tool_call_id: impl Into<String>, content: impl Into<String>) -> Self {
        Self {
            role: ChatRole::Tool,
            content: content.into(),
            reasoning: None,
            reasoning_signature: None,
            tool_calls: Vec::new(),
            tool_call_id: Some(tool_call_id.into()),
            images: Vec::new(),
            cache_breakpoint: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolDefinition {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Debug, Clone)]
pub struct LlmRequest {
    pub model: String,
    pub messages: Vec<ChatMessage>,
    pub tools: Vec<ToolDefinition>,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f32>,
    pub reasoning_effort: Option<String>,
    pub prompt_caching: bool,
    /// Stable conversation/session identifier for gateway sticky-session prompt cache routing.
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StreamDelta {
    ReasoningDelta { text: String },
    TextDelta { text: String },
    ToolCallStart { id: String, name: String },
    ToolCallArgsDelta { id: String, delta: String },
    /// Signals that a mid-stream network drop occurred and the engine is retrying cleanly from token 0.
    RetryReset { attempt: u32, max_attempts: u32 },
    Usage(TokenUsage),
    Done { finish_reason: String },
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LlmResponse {
    pub content: String,
    pub reasoning: Option<String>,
    pub reasoning_signature: Option<String>,
    pub tool_calls: Vec<ToolCall>,
    pub finish_reason: String,
    pub usage: TokenUsage,
}

pub trait LlmProvider: Send + Sync {
    fn endpoint_id(&self) -> &str;

    fn complete<'a>(
        &'a self,
        request: &'a LlmRequest,
        stream_tx: Option<mpsc::UnboundedSender<StreamDelta>>,
        cancel: CancellationToken,
    ) -> BoxFuture<'a, Result<LlmResponse, LlmError>>;
}

/// Mathematically checks whether a raw streamed tool-argument JSON payload was structurally
/// cut off mid-stream (unclosed JSON string literal or unbalanced `{}` / `[]` delimiters),
/// regardless of whether the upstream proxy reported `max_tokens` or a misleading `stop`.
pub fn is_truncated_tool_json(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    if serde_json::from_str::<Value>(trimmed).is_ok() {
        return false;
    }
    let mut in_str = false;
    let mut escape = false;
    let mut depth_brace: i32 = 0;
    let mut depth_bracket: i32 = 0;
    let mut saw_delim = false;
    for ch in trimmed.chars() {
        if in_str {
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_str = false;
            }
            continue;
        }
        match ch {
            '"' => in_str = true,
            '{' => {
                depth_brace += 1;
                saw_delim = true;
            }
            '}' => depth_brace -= 1,
            '[' => {
                depth_bracket += 1;
                saw_delim = true;
            }
            ']' => depth_bracket -= 1,
            _ => {}
        }
    }
    in_str || (saw_delim && (depth_brace > 0 || depth_bracket > 0))
}

/// Repairs minor JSON syntax issues emitted by reasoning models in streamed tool arguments
/// (markdown code fences, trailing commas, or a missing closing brace).
pub fn repair_tool_json(raw: &str) -> Value {
    parse_tool_json_checked(raw).0
}

/// Parses & repairs streamed tool JSON arguments and returns `(value, was_structurally_truncated)`.
/// When a stream cut off mid-JSON and cannot be safely repaired into a valid JSON object,
/// sets `_truncated_json: true` so the agent loop emits a deterministic continuation diagnostic
/// instead of burning turns on misleading missing-argument errors.
pub fn parse_tool_json_checked(raw: &str) -> (Value, bool) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return (json!({}), false);
    }
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        return (v, false);
    }

    let mut candidate = trimmed.to_string();
    if candidate.starts_with("```") {
        if let Some(first_nl) = candidate.find('\n') {
            candidate = candidate[first_nl + 1..].to_string();
        }
        if let Some(end_fence) = candidate.rfind("```") {
            candidate.truncate(end_fence);
        }
        candidate = candidate.trim().to_string();
        if let Ok(v) = serde_json::from_str::<Value>(&candidate) {
            return (v, false);
        }
    }

    // Extract outermost JSON object slice if surrounded by extra text
    if let (Some(start), Some(end)) = (candidate.find('{'), candidate.rfind('}')) {
        if end > start {
            let slice = &candidate[start..=end];
            if let Ok(v) = serde_json::from_str::<Value>(slice) {
                return (v, false);
            }
            // Strip simple trailing commas before '}' or ']'
            let no_trailing = slice
                .replace(",}", "}")
                .replace(", }", "}")
                .replace(",]", "]")
                .replace(", ]", "]");
            if let Ok(v) = serde_json::from_str::<Value>(&no_trailing) {
                return (v, false);
            }
        }
    }

    // Try appending missing closing braces ONLY when not cut off inside a string literal
    if candidate.starts_with('{') {
        let open_braces = candidate.matches('{').count();
        let close_braces = candidate.matches('}').count();
        if open_braces > close_braces && open_braces - close_braces <= 3 {
            let mut patched = candidate.clone();
            for _ in 0..(open_braces - close_braces) {
                patched.push('}');
            }
            if let Ok(v) = serde_json::from_str::<Value>(&patched) {
                return (v, false);
            }
        }
    }

    let truncated = is_truncated_tool_json(trimmed);
    if truncated {
        let tail: String = trimmed
            .chars()
            .rev()
            .take(160)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        (
            json!({
                "_truncated_json": true,
                "_truncated_bytes": trimmed.len(),
                "_raw_tail": tail,
            }),
            true,
        )
    } else {
        (json!({ "_raw": trimmed }), false)
    }
}

/// U-09 Universal Conversation Structural Invariant Sanitizer:
/// Enforces mathematical wire-protocol invariants across Anthropic, OpenAI, and Gemini:
/// 1. Strips NUL (`\0`) bytes from message contents.
/// 2. Enforces strict `Assistant(tool_calls)` <-> `Tool(tool_call_id)` bijection:
///    - Every `tool_use` ID emitted by an Assistant turn is immediately followed by a matching
///      `ChatRole::Tool` result in exact order (synthesizing `[Tool execution interrupted]` for
///      any missing IDs, e.g. after Stop/Cancel or a mid-turn crash).
///    - Drops any orphaned/duplicate `ChatRole::Tool` message whose ID does not belong to the
///      immediately preceding `Assistant(tool_calls)` turn.
/// 3. Guarantees no empty User/Assistant message without content, tool calls, or images.
/// Returns the total number of structural repairs performed.
pub fn enforce_message_history_invariants(messages: &mut Vec<ChatMessage>) -> usize {
    use std::collections::{HashMap, HashSet};

    let mut repairs = 0usize;
    let mut clean: Vec<ChatMessage> = Vec::with_capacity(messages.len() + 2);
    let mut i = 0usize;

    while i < messages.len() {
        let mut msg = messages[i].clone();
        if msg.content.contains('\0') {
            msg.content = msg.content.replace('\0', "");
            repairs += 1;
        }
        if let Some(ref mut r) = msg.reasoning {
            if r.contains('\0') {
                *r = r.replace('\0', "");
                repairs += 1;
            }
        }

        match msg.role {
            ChatRole::System => {
                clean.push(msg);
                i += 1;
            }
            ChatRole::User => {
                if msg.content.is_empty() && msg.images.is_empty() {
                    msg.content = ".".to_string();
                    repairs += 1;
                }
                clean.push(msg);
                i += 1;
            }
            ChatRole::Tool => {
                // Orphaned tool result without a preceding Assistant(tool_calls) turn -> drop cleanly
                repairs += 1;
                i += 1;
            }
            ChatRole::Assistant => {
                if msg.tool_calls.is_empty() {
                    if msg.content.is_empty()
                        && msg.reasoning.as_deref().unwrap_or("").is_empty()
                    {
                        msg.content = "[No textual output]".to_string();
                        repairs += 1;
                    }
                    clean.push(msg);
                    i += 1;
                } else {
                    // Collect all immediately contiguous Tool messages following this Assistant turn
                    let mut j = i + 1;
                    let mut by_id: HashMap<String, ChatMessage> = HashMap::new();
                    let mut expected_ids: Vec<String> = Vec::with_capacity(msg.tool_calls.len());
                    let mut seen_tc: HashSet<String> = HashSet::new();
                    for tc in &msg.tool_calls {
                        if seen_tc.insert(tc.id.clone()) {
                            expected_ids.push(tc.id.clone());
                        }
                    }
                    while j < messages.len() && messages[j].role == ChatRole::Tool {
                        let mut tm = messages[j].clone();
                        if tm.content.contains('\0') {
                            tm.content = tm.content.replace('\0', "");
                            repairs += 1;
                        }
                        if let Some(cid) = tm.tool_call_id.clone() {
                            if seen_tc.contains(&cid) && !by_id.contains_key(&cid) {
                                by_id.insert(cid, tm);
                            } else {
                                // Duplicate or mismatched tool_call_id
                                repairs += 1;
                            }
                        } else {
                            repairs += 1;
                        }
                        j += 1;
                    }

                    clean.push(msg);
                    for cid in expected_ids {
                        if let Some(tm) = by_id.remove(&cid) {
                            clean.push(tm);
                        } else {
                            clean.push(ChatMessage::tool_result(
                                cid,
                                "[Tool execution interrupted before completion]",
                            ));
                            repairs += 1;
                        }
                    }
                    i = j;
                }
            }
        }
    }

    if repairs > 0 {
        *messages = clean;
    }
    repairs
}

/// U-09 Protocol Self-Heal Helper: strips optional historical `reasoning` and opaque
/// `reasoning_signature` blocks across messages (preserving 100% of text, tool_calls, and
/// tool_results) for a 1-shot transparent recovery when an upstream load balancer switches
/// nodes and rejects cross-node thinking signatures with HTTP 400/422.
pub fn strip_historical_thinking_for_protocol_heal(messages: &mut [ChatMessage]) -> usize {
    let mut cleared = 0usize;
    for m in messages.iter_mut() {
        if m.role == ChatRole::Assistant && (m.reasoning.is_some() || m.reasoning_signature.is_some()) {
            m.reasoning = None;
            m.reasoning_signature = None;
            cleared += 1;
        }
    }
    cleared
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repairs_fenced_and_trailing_comma_tool_json() {
        let v1 = repair_tool_json("```json\n{\"path\": \"src/lib.rs\"}\n```");
        assert_eq!(v1["path"], "src/lib.rs");

        let v2 = repair_tool_json("{\"path\": \"a.rs\",}");
        assert_eq!(v2["path"], "a.rs");

        let v3 = repair_tool_json("{\"path\": \"b.rs\"");
        assert_eq!(v3["path"], "b.rs");
    }

    #[test]
    fn u10_detects_proxy_truncated_tool_json_mid_string_and_mid_object() {
        let (v_ok, trunc_ok) = parse_tool_json_checked(r#"{"path":"a.rs","content":"hello"}"#);
        assert!(!trunc_ok);
        assert_eq!(v_ok["path"], "a.rs");

        let cut_mid_str = r#"{"path":"src/big.rs","content":"fn main() {\n    println!(\"hello world"#;
        assert!(is_truncated_tool_json(cut_mid_str));
        let (v_cut, trunc_cut) = parse_tool_json_checked(cut_mid_str);
        assert!(trunc_cut);
        assert_eq!(v_cut["_truncated_json"], true);
        assert!(v_cut["_truncated_bytes"].as_u64().unwrap() > 40);

        let cut_nested = r#"{"calls":[{"server":"re","tool":"disasm","args":{"rva":"0x1000"#;
        assert!(is_truncated_tool_json(cut_nested));
        let (v_n, trunc_n) = parse_tool_json_checked(cut_nested);
        assert!(trunc_n);
        assert_eq!(v_n["_truncated_json"], true);
    }

    #[test]
    fn u09_enforces_tool_bijection_drops_orphans_and_strips_thinking_signatures() {
        let mut msgs = vec![
            ChatMessage::system("sys"),
            ChatMessage::tool_result("stray_orphan", "should be dropped"),
            ChatMessage::user("fix bug\0now"),
            ChatMessage {
                role: ChatRole::Assistant,
                content: String::new(),
                reasoning: Some("opaque thought".into()),
                reasoning_signature: Some("sig_node_a_999".into()),
                tool_calls: vec![
                    ToolCall { id: "tc_1".into(), name: "read_file".into(), arguments: json!({"path":"a.rs"}) },
                    ToolCall { id: "tc_2".into(), name: "read_file".into(), arguments: json!({"path":"b.rs"}) },
                ],
                tool_call_id: None,
                images: Vec::new(),
                cache_breakpoint: false,
            },
            ChatMessage::tool_result("tc_1", "content A"),
            ChatMessage::tool_result("wrong_id", "orphan inside batch"),
            // tc_2 missing because user clicked Stop!
            ChatMessage::user("continue"),
        ];

        let repairs = enforce_message_history_invariants(&mut msgs);
        assert!(repairs >= 3, "Expected >=3 structural repairs, got {repairs}");
        // Resulting sequence: System, User("fix bugnow"), Assistant(tc_1, tc_2), Tool(tc_1), Tool(tc_2 synth), User("continue")
        assert_eq!(msgs.len(), 6);
        assert_eq!(msgs[1].content, "fix bugnow");
        assert_eq!(msgs[3].role, ChatRole::Tool);
        assert_eq!(msgs[3].tool_call_id.as_deref(), Some("tc_1"));
        assert_eq!(msgs[4].role, ChatRole::Tool);
        assert_eq!(msgs[4].tool_call_id.as_deref(), Some("tc_2"));
        assert!(msgs[4].content.contains("interrupted"));

        // Running sanitizer a second time must be 100% idempotent (0 repairs)
        assert_eq!(enforce_message_history_invariants(&mut msgs), 0);

        // Protocol self-heal strips thinking + signature while keeping tool_calls intact
        let cleared = strip_historical_thinking_for_protocol_heal(&mut msgs);
        assert_eq!(cleared, 1);
        assert!(msgs[2].reasoning.is_none());
        assert!(msgs[2].reasoning_signature.is_none());
        assert_eq!(msgs[2].tool_calls.len(), 2);
    }

    #[test]
    fn sb04_classifies_misrouted_4xx_transient_overload_as_retryable_without_retrying_permanent_errors() {
        let overload_404 = LlmError::ApiStatus {
            status: 404,
            body: r#"{"error":{"message":"Model is temporarily unavailable due to high load. Please retry shortly.","code":"model_not_found"}}"#.into(),
            retry_after_secs: None,
        };
        assert!(overload_404.is_retryable());

        let upstream_400 = LlmError::ApiStatus {
            status: 400,
            body: r#"{"error":{"message":"Upstream error: server is busy, try again later"}}"#.into(),
            retry_after_secs: None,
        };
        assert!(upstream_400.is_retryable());

        let true_missing_404 = LlmError::ApiStatus {
            status: 404,
            body: r#"{"error":{"message":"The model 'nonexistent-xyz' does not exist","code":"model_not_found"}}"#.into(),
            retry_after_secs: None,
        };
        assert!(!true_missing_404.is_retryable());

        let auth_401 = LlmError::ApiStatus {
            status: 401,
            body: r#"{"error":{"message":"Invalid API key, please retry with valid credentials"}}"#.into(),
            retry_after_secs: None,
        };
        assert!(!auth_401.is_retryable());

        let quota_429 = LlmError::ApiStatus {
            status: 429,
            body: r#"{"error":{"message":"Insufficient balance / quota exceeded"}}"#.into(),
            retry_after_secs: None,
        };
        assert!(quota_429.is_quota_exhausted());
        assert!(!quota_429.is_retryable());
    }
}
