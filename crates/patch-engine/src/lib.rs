//! V4A structured multi-file patch engine adapted from OpenAI `codex-rs/apply-patch` (Apache-2.0)
//! and bridged into `harness-core::crud::apply_crud_ops` for atomic scoped backups, rollback,
//! and instant post-write syntax verification.
//!
//! Grammar:
//! ```text
//! *** Begin Patch
//! *** Add File: path/to/new.rs
//! +line 1
//! *** Update File: path/to/existing.rs
//! *** Move to: path/to/renamed.rs   (optional)
//! @@ optional context anchor
//!  context line
//! -removed line
//! +added line
//! *** End of File                   (optional)
//! *** Delete File: path/to/old.rs
//! *** End Patch
//! ```

use harness_core::crud::{self, CrudApplyReport, CrudOp};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use thiserror::Error;

const BEGIN_PATCH_MARKER: &str = "*** Begin Patch";
const END_PATCH_MARKER: &str = "*** End Patch";
const ADD_FILE_MARKER: &str = "*** Add File: ";
const DELETE_FILE_MARKER: &str = "*** Delete File: ";
const UPDATE_FILE_MARKER: &str = "*** Update File: ";
const MOVE_TO_MARKER: &str = "*** Move to: ";
const EOF_MARKER: &str = "*** End of File";
const CHANGE_CONTEXT_MARKER: &str = "@@ ";
const EMPTY_CHANGE_CONTEXT_MARKER: &str = "@@";

#[derive(Debug, Error, PartialEq, Eq)]
pub enum PatchError {
    #[error("invalid patch: {0}")]
    InvalidPatch(String),
    #[error("invalid hunk at line {line}: {message}")]
    InvalidHunk { line: usize, message: String },
    #[error("failed to apply patch to '{path}': {message}")]
    ApplyFailed { path: String, message: String },
    #[error("CRUD guard/apply error: {0}")]
    Crud(String),
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct UpdateFileChunk {
    pub change_context: Option<String>,
    pub old_lines: Vec<String>,
    pub new_lines: Vec<String>,
    pub context_line_indices: Vec<(usize, usize)>,
    pub is_end_of_file: bool,
}

impl UpdateFileChunk {
    fn push_context_line(&mut self, line: String) {
        self.context_line_indices
            .push((self.old_lines.len(), self.new_lines.len()));
        self.old_lines.push(line.clone());
        self.new_lines.push(line);
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Hunk {
    AddFile {
        path: PathBuf,
        contents: String,
    },
    DeleteFile {
        path: PathBuf,
    },
    UpdateFile {
        path: PathBuf,
        move_path: Option<PathBuf>,
        chunks: Vec<UpdateFileChunk>,
    },
}

/// Parses a V4A `apply_patch` payload (leniently stripping markdown fences or `<<EOF` heredoc wrappers).
pub fn parse_v4a_patch(raw: &str) -> Result<Vec<Hunk>, PatchError> {
    let mut trimmed = raw.trim();
    if trimmed.starts_with("```") {
        if let Some(nl) = trimmed.find('\n') {
            trimmed = &trimmed[nl + 1..];
        }
        if let Some(end) = trimmed.rfind("```") {
            trimmed = trimmed[..end].trim();
        }
    }
    let lines: Vec<&str> = trimmed
        .lines()
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();
    if lines.is_empty() {
        return Err(PatchError::InvalidPatch("empty patch".into()));
    }
    let slice: &[&str] = if lines.len() >= 4
        && matches!(lines[0].trim(), "<<EOF" | "<<'EOF'" | "<<\"EOF\"")
        && lines.last().is_some_and(|l| l.trim().ends_with("EOF"))
    {
        &lines[1..lines.len() - 1]
    } else {
        &lines
    };

    if slice.first().map(|s| s.trim()) != Some(BEGIN_PATCH_MARKER) {
        return Err(PatchError::InvalidPatch(
            "first line of patch must be '*** Begin Patch'".into(),
        ));
    }
    if slice.last().map(|s| s.trim()) != Some(END_PATCH_MARKER) {
        return Err(PatchError::InvalidPatch(
            "last line of patch must be '*** End Patch'".into(),
        ));
    }

    #[derive(Clone, Copy)]
    enum Mode {
        Start,
        Add,
        Delete,
        Update,
    }

    let mut mode = Mode::Start;
    let mut hunks: Vec<Hunk> = Vec::new();

    for (idx, &line) in slice[1..slice.len() - 1].iter().enumerate() {
        let line_no = idx + 2;
        let t = line.trim();

        if let Some(p) = t.strip_prefix(ADD_FILE_MARKER) {
            validate_last_update(&hunks, mode)?;
            hunks.push(Hunk::AddFile {
                path: PathBuf::from(p.trim()),
                contents: String::new(),
            });
            mode = Mode::Add;
            continue;
        }
        if let Some(p) = t.strip_prefix(DELETE_FILE_MARKER) {
            validate_last_update(&hunks, mode)?;
            hunks.push(Hunk::DeleteFile {
                path: PathBuf::from(p.trim()),
            });
            mode = Mode::Delete;
            continue;
        }
        if let Some(p) = t.strip_prefix(UPDATE_FILE_MARKER) {
            validate_last_update(&hunks, mode)?;
            hunks.push(Hunk::UpdateFile {
                path: PathBuf::from(p.trim()),
                move_path: None,
                chunks: Vec::new(),
            });
            mode = Mode::Update;
            continue;
        }

        match mode {
            Mode::Start => {
                if t.is_empty() {
                    continue;
                }
                return Err(PatchError::InvalidHunk {
                    line: line_no,
                    message: format!("expected hunk header, got '{t}'"),
                });
            }
            Mode::Add => {
                if let Some(rest) = line.strip_prefix('+') {
                    if let Some(Hunk::AddFile { contents, .. }) = hunks.last_mut() {
                        contents.push_str(rest);
                        contents.push('\n');
                    }
                } else if t.is_empty() {
                    if let Some(Hunk::AddFile { contents, .. }) = hunks.last_mut() {
                        contents.push('\n');
                    }
                } else {
                    return Err(PatchError::InvalidHunk {
                        line: line_no,
                        message: format!("Add File lines must start with '+', got '{line}'"),
                    });
                }
            }
            Mode::Delete => {
                if !t.is_empty() {
                    return Err(PatchError::InvalidHunk {
                        line: line_no,
                        message: format!("unexpected line after Delete File: '{line}'"),
                    });
                }
            }
            Mode::Update => {
                let Some(Hunk::UpdateFile {
                    move_path, chunks, ..
                }) = hunks.last_mut()
                else {
                    unreachable!()
                };
                if chunks.is_empty() && move_path.is_none() {
                    if let Some(dest) = t.strip_prefix(MOVE_TO_MARKER) {
                        *move_path = Some(PathBuf::from(dest.trim()));
                        continue;
                    }
                }
                if t == EMPTY_CHANGE_CONTEXT_MARKER {
                    chunks.push(UpdateFileChunk::default());
                    continue;
                }
                if let Some(ctx) = t.strip_prefix(CHANGE_CONTEXT_MARKER) {
                    chunks.push(UpdateFileChunk {
                        change_context: Some(ctx.to_string()),
                        ..Default::default()
                    });
                    continue;
                }
                if t == EOF_MARKER {
                    if let Some(c) = chunks.last_mut() {
                        c.is_end_of_file = true;
                        continue;
                    }
                    return Err(PatchError::InvalidHunk {
                        line: line_no,
                        message: "End of File marker before any chunk".into(),
                    });
                }
                if line.is_empty() {
                    if chunks.is_empty() {
                        chunks.push(UpdateFileChunk::default());
                    }
                    chunks.last_mut().unwrap().push_context_line(String::new());
                    continue;
                }
                if let Some(rest) = line.strip_prefix(' ') {
                    if chunks.is_empty() {
                        chunks.push(UpdateFileChunk::default());
                    }
                    chunks
                        .last_mut()
                        .unwrap()
                        .push_context_line(rest.to_string());
                    continue;
                }
                if let Some(rest) = line.strip_prefix('+') {
                    if chunks.is_empty() {
                        chunks.push(UpdateFileChunk::default());
                    }
                    chunks.last_mut().unwrap().new_lines.push(rest.to_string());
                    continue;
                }
                if let Some(rest) = line.strip_prefix('-') {
                    if chunks.is_empty() {
                        chunks.push(UpdateFileChunk::default());
                    }
                    chunks.last_mut().unwrap().old_lines.push(rest.to_string());
                    continue;
                }
                return Err(PatchError::InvalidHunk {
                    line: line_no,
                    message: format!(
                        "update line must start with ' ', '+', or '-', got '{line}'"
                    ),
                });
            }
        }
    }

    validate_last_update(&hunks, mode)?;
    if hunks.is_empty() {
        return Err(PatchError::InvalidPatch(
            "patch contains no file hunks".into(),
        ));
    }
    Ok(hunks)
}

fn validate_last_update(hunks: &[Hunk], _mode: impl Copy) -> Result<(), PatchError> {
    if let Some(Hunk::UpdateFile { path, chunks, .. }) = hunks.last() {
        if chunks.is_empty() {
            return Err(PatchError::InvalidHunk {
                line: 0,
                message: format!("Update File hunk for '{}' is empty", path.display()),
            });
        }
    }
    Ok(())
}

/// 4-pass fuzzy line sequence matcher adapted from `codex-rs/apply-patch/src/seek_sequence.rs`:
/// exact -> trim_end -> trim -> Unicode punctuation normalized.
pub fn seek_sequence(
    lines: &[String],
    pattern: &[String],
    start: usize,
    eof: bool,
) -> Option<usize> {
    if pattern.is_empty() {
        return Some(start);
    }
    if pattern.len() > lines.len() {
        return None;
    }
    let search_start = if eof && lines.len() >= pattern.len() {
        (lines.len() - pattern.len()).max(start)
    } else {
        start
    };
    let max_i = lines.len().saturating_sub(pattern.len());

    // Pass 1: exact
    for i in search_start..=max_i {
        if lines[i..i + pattern.len()] == *pattern {
            return Some(i);
        }
    }
    // Pass 2: trim_end
    for i in search_start..=max_i {
        if pattern
            .iter()
            .enumerate()
            .all(|(k, p)| lines[i + k].trim_end() == p.trim_end())
        {
            return Some(i);
        }
    }
    // Pass 3: trim both sides
    for i in search_start..=max_i {
        if pattern
            .iter()
            .enumerate()
            .all(|(k, p)| lines[i + k].trim() == p.trim())
        {
            return Some(i);
        }
    }
    // Pass 4: Unicode punctuation normalization
    fn normalize(s: &str) -> String {
        s.trim()
            .chars()
            .map(|c| match c {
                '\u{2010}' | '\u{2011}' | '\u{2012}' | '\u{2013}' | '\u{2014}' | '\u{2015}'
                | '\u{2212}' => '-',
                '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}' => '\'',
                '\u{201C}' | '\u{201D}' | '\u{201E}' | '\u{201F}' => '"',
                '\u{00A0}' | '\u{2002}' | '\u{2003}' | '\u{2004}' | '\u{2005}' | '\u{2006}'
                | '\u{2007}' | '\u{2008}' | '\u{2009}' | '\u{200A}' | '\u{202F}' | '\u{205F}'
                | '\u{3000}' => ' ',
                other => other,
            })
            .collect()
    }
    (search_start..=max_i).find(|&i| {
        pattern
            .iter()
            .enumerate()
            .all(|(k, p)| normalize(&lines[i + k]) == normalize(p))
    })
}

#[derive(Clone, Copy)]
enum LineEnding {
    Lf,
    CrLf,
    Cr,
}

impl LineEnding {
    fn as_str(self) -> &'static str {
        match self {
            Self::Lf => "\n",
            Self::CrLf => "\r\n",
            Self::Cr => "\r",
        }
    }
}

struct SourceLine {
    text: String,
    ending: Option<LineEnding>,
}

struct SourceFile {
    lines: Vec<SourceLine>,
    preferred_ending: LineEnding,
}

impl SourceFile {
    fn parse(contents: &str) -> Self {
        let mut lines = Vec::new();
        let mut preferred_ending = None;
        let mut line_start = 0;
        let mut cursor = 0;

        while cursor < contents.len() {
            let (ending, len) = match contents.as_bytes()[cursor] {
                b'\r' if contents.as_bytes().get(cursor + 1) == Some(&b'\n') => {
                    (LineEnding::CrLf, 2)
                }
                b'\r' => (LineEnding::Cr, 1),
                b'\n' => (LineEnding::Lf, 1),
                _ => {
                    cursor += 1;
                    continue;
                }
            };
            preferred_ending.get_or_insert(ending);
            lines.push(SourceLine {
                text: contents[line_start..cursor].to_string(),
                ending: Some(ending),
            });
            cursor += len;
            line_start = cursor;
        }
        if line_start < contents.len() {
            lines.push(SourceLine {
                text: contents[line_start..].to_string(),
                ending: None,
            });
        }
        Self {
            lines,
            preferred_ending: preferred_ending.unwrap_or(LineEnding::Lf),
        }
    }

    fn line_texts(&self) -> Vec<String> {
        self.lines.iter().map(|l| l.text.clone()).collect()
    }

    fn apply_replacements(&mut self, replacements: &[(usize, usize, Vec<String>)]) {
        let mut source_lines = std::mem::take(&mut self.lines).into_iter();
        let mut new_lines = Vec::new();
        let mut source_index = 0;
        for (start_idx, old_len, new_segment) in replacements {
            for line in source_lines.by_ref().take(*start_idx - source_index) {
                new_lines.push(line);
            }
            for _ in source_lines.by_ref().take(*old_len) {}
            new_lines.extend(new_segment.iter().map(|text| SourceLine {
                text: text.clone(),
                ending: Some(self.preferred_ending),
            }));
            source_index = start_idx + old_len;
        }
        new_lines.extend(source_lines);
        self.lines = new_lines;
        for line in &mut self.lines {
            line.ending.get_or_insert(self.preferred_ending);
        }
    }

    fn into_contents(self) -> String {
        let mut out = String::new();
        for line in self.lines {
            out.push_str(&line.text);
            if let Some(e) = line.ending {
                out.push_str(e.as_str());
            }
        }
        out
    }
}

fn build_nearest_lines_hint(original_lines: &[String], needle: &str) -> String {
    let target = needle.trim().to_ascii_lowercase();
    if target.is_empty() || original_lines.is_empty() {
        return String::new();
    }
    let target_words: Vec<&str> = target
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|w| w.len() >= 3)
        .collect();
    let mut best_idx = None;
    let mut best_score = 0usize;
    for (i, line) in original_lines.iter().enumerate() {
        let low = line.trim().to_ascii_lowercase();
        if low.is_empty() {
            continue;
        }
        let mut score = 0usize;
        if low.contains(&target) || target.contains(&low) {
            score += 20;
        }
        for w in &target_words {
            if low.contains(*w) {
                score += 3;
            }
        }
        if score > best_score {
            best_score = score;
            best_idx = Some(i);
        }
    }
    let Some(center) = best_idx.filter(|_| best_score >= 3) else {
        return String::new();
    };
    let start = center.saturating_sub(12);
    let end = (center + 13).min(original_lines.len());
    let mut out = format!("\n--- ACTUAL DISK LINES AROUND L{} (use these exact lines to retry apply_patch without extra read_file) ---\n", center + 1);
    for (offset, l) in original_lines[start..end].iter().enumerate() {
        out.push_str(&format!("{}: {}\n", start + offset + 1, l));
    }
    out
}

/// Applies update chunks to `original_contents` in memory, preserving original line endings.
pub fn apply_update_chunks(
    path_label: &str,
    original_contents: &str,
    chunks: &[UpdateFileChunk],
) -> Result<String, PatchError> {
    let mut source = SourceFile::parse(original_contents);
    let original_lines = source.line_texts();
    let mut replacements: Vec<(usize, usize, Vec<String>)> = Vec::new();
    let mut line_index = 0usize;

    for chunk in chunks {
        if let Some(ctx_line) = &chunk.change_context {
            if let Some(idx) = seek_sequence(
                &original_lines,
                std::slice::from_ref(ctx_line),
                line_index,
                false,
            ) {
                line_index = idx + 1;
            } else {
                let hint = build_nearest_lines_hint(&original_lines, ctx_line);
                return Err(PatchError::ApplyFailed {
                    path: path_label.to_string(),
                    message: format!("context anchor not found: '{ctx_line}'{hint}"),
                });
            }
        }

        if chunk.old_lines.is_empty() {
            replacements.push((original_lines.len(), 0, chunk.new_lines.clone()));
            continue;
        }

        let mut pattern: &[String] = &chunk.old_lines;
        let mut new_slice: &[String] = &chunk.new_lines;
        let mut found = seek_sequence(&original_lines, pattern, line_index, chunk.is_end_of_file);
        if found.is_none() && pattern.last().is_some_and(String::is_empty) {
            pattern = &pattern[..pattern.len() - 1];
            if new_slice.last().is_some_and(String::is_empty) {
                new_slice = &new_slice[..new_slice.len() - 1];
            }
            found = seek_sequence(&original_lines, pattern, line_index, chunk.is_end_of_file);
        }

        let Some(start_idx) = found else {
            let first_non_empty = chunk
                .old_lines
                .iter()
                .find(|l| !l.trim().is_empty())
                .map(String::as_str)
                .unwrap_or("");
            let hint = build_nearest_lines_hint(&original_lines, first_non_empty);
            return Err(PatchError::ApplyFailed {
                path: path_label.to_string(),
                message: format!(
                    "expected lines not found:\n{}{hint}",
                    chunk.old_lines.join("\n")
                ),
            });
        };

        let mut old_start = 0;
        let mut new_start = 0;
        for &(old_ctx, new_ctx) in &chunk.context_line_indices {
            if old_ctx >= pattern.len() || new_ctx >= new_slice.len() {
                break;
            }
            if old_start != old_ctx || new_start != new_ctx {
                replacements.push((
                    start_idx + old_start,
                    old_ctx - old_start,
                    new_slice[new_start..new_ctx].to_vec(),
                ));
            }
            old_start = old_ctx + 1;
            new_start = new_ctx + 1;
        }
        if old_start != pattern.len() || new_start != new_slice.len() {
            replacements.push((
                start_idx + old_start,
                pattern.len() - old_start,
                new_slice[new_start..].to_vec(),
            ));
        }
        line_index = start_idx + pattern.len();
    }

    replacements.sort_by_key(|(idx, _, _)| *idx);
    source.apply_replacements(&replacements);
    Ok(source.into_contents())
}

/// Converts a parsed V4A patch into `harness-core` atomic `CrudOp`s and applies them through
/// `crud::apply_crud_ops` (enforcing glob scope guards, `.git`/`.env` guards, and pre-write backups).
pub fn apply_v4a_patch(
    workspace_root: &Path,
    job_id: &str,
    patch_text: &str,
    allowed_patterns: &[String],
    dry_run: bool,
) -> Result<CrudApplyReport, PatchError> {
    let hunks = parse_v4a_patch(patch_text)?;
    let mut ops: Vec<CrudOp> = Vec::with_capacity(hunks.len() + 1);
    let mut virtual_texts: BTreeMap<String, String> = BTreeMap::new();

    for hunk in hunks {
        match hunk {
            Hunk::AddFile { path, contents } => {
                let rel = path.to_string_lossy().replace('\\', "/");
                virtual_texts.insert(rel.clone(), contents.clone());
                ops.push(CrudOp::Write {
                    path: rel,
                    op: "create".into(),
                    content: contents,
                });
            }
            Hunk::DeleteFile { path } => {
                let rel = path.to_string_lossy().replace('\\', "/");
                virtual_texts.remove(&rel);
                ops.push(CrudOp::Delete { path: rel });
            }
            Hunk::UpdateFile {
                path,
                move_path,
                chunks,
            } => {
                let rel = path.to_string_lossy().replace('\\', "/");
                let (key, abs) = crud::resolve_target_path(workspace_root, &rel, false)
                    .map_err(PatchError::Crud)?;
                let original = if let Some(cached) = virtual_texts.get(&key) {
                    cached.clone()
                } else {
                    std::fs::read_to_string(&abs).map_err(|e| PatchError::ApplyFailed {
                        path: key.clone(),
                        message: format!("failed to read source file: {e}"),
                    })?
                };
                let updated = apply_update_chunks(&key, &original, &chunks)?;
                if let Some(dest) = move_path {
                    let dest_rel = dest.to_string_lossy().replace('\\', "/");
                    ops.push(CrudOp::Write {
                        path: rel.clone(),
                        op: "update".into(),
                        content: updated.clone(),
                    });
                    ops.push(CrudOp::Rename {
                        from: rel,
                        to: dest_rel.clone(),
                    });
                    virtual_texts.remove(&key);
                    virtual_texts.insert(dest_rel, updated);
                } else {
                    virtual_texts.insert(key, updated.clone());
                    ops.push(CrudOp::Write {
                        path: rel,
                        op: "update".into(),
                        content: updated,
                    });
                }
            }
        }
    }

    crud::apply_crud_ops(workspace_root, job_id, &ops, allowed_patterns, dry_run)
        .map_err(PatchError::Crud)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_applies_multi_file_v4a_patch_with_backup_and_rollback() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        std::fs::write(
            ws.join("main.rs"),
            "fn alpha() -> i32 {\r\n    1\r\n}\r\n\r\nfn beta() -> i32 {\r\n    2\r\n}\r\n",
        )
        .unwrap();
        std::fs::write(ws.join("obsolete.txt"), "remove me\n").unwrap();

        let patch = r#"*** Begin Patch
*** Update File: main.rs
@@ fn beta() -> i32 {
-    2
+    42
*** Add File: helper.rs
+pub fn greet() -> &'static str {
+    "reef"
+}
*** Delete File: obsolete.txt
*** End Patch"#;

        let report = apply_v4a_patch(ws, "job_v4a_1", patch, &["**".into()], false).unwrap();
        assert_eq!(report.created, vec!["helper.rs"]);
        assert_eq!(report.updated, vec!["main.rs"]);
        assert_eq!(report.deleted, vec!["obsolete.txt"]);
        assert!(!ws.join("obsolete.txt").exists());
        let updated_main = std::fs::read_to_string(ws.join("main.rs")).unwrap();
        assert!(updated_main.contains("42\r\n"));
        assert!(ws.join("helper.rs").is_file());

        // Atomic rollback restores everything cleanly
        crud::rollback_backup(ws, &report.backup_id).unwrap();
        assert!(ws.join("obsolete.txt").is_file());
        assert!(!ws.join("helper.rs").exists());
        assert!(std::fs::read_to_string(ws.join("main.rs"))
            .unwrap()
            .contains("    2\r\n"));
    }

    #[test]
    fn rejects_sensitive_path_via_harness_core_guard() {
        let tmp = tempfile::tempdir().unwrap();
        // Reef's rollback backups & DPAPI vault stay protected, while normal .env files are editable
        let patch_backup =
            "*** Begin Patch\n*** Add File: agent-workspace/backups/tamper.txt\n+NOPE=1\n*** End Patch";
        let err = apply_v4a_patch(tmp.path(), "j_bad", patch_backup, &["**".into()], false)
            .unwrap_err();
        assert!(matches!(err, PatchError::Crud(_)));

        let patch_vault = "*** Begin Patch\n*** Add File: vault.dpapi\n+NOPE\n*** End Patch";
        let err2 =
            apply_v4a_patch(tmp.path(), "j_bad2", patch_vault, &["**".into()], false).unwrap_err();
        assert!(matches!(err2, PatchError::Crud(_)));

        let patch_env = "*** Begin Patch\n*** Add File: .env\n+APP_ENV=dev\n*** End Patch";
        assert!(apply_v4a_patch(tmp.path(), "j_env_ok", patch_env, &["**".into()], false).is_ok());
    }

    #[test]
    fn returns_nearest_disk_lines_hint_on_mismatch() {
        let original = "fn alpha() -> i32 {\n    let count = 10;\n    count + 1\n}\n";
        let patch = "*** Begin Patch\n*** Update File: demo.rs\n@@ fn alpha() -> i32 {\n-    let count = 999;\n+    let count = 42;\n*** End Patch";
        let hunks = parse_v4a_patch(patch).unwrap();
        let Hunk::UpdateFile { chunks, .. } = &hunks[0] else {
            panic!("expected UpdateFile hunk");
        };
        let err = apply_update_chunks("demo.rs", original, chunks).unwrap_err();
        let msg = err.to_string();
        assert!(
            msg.contains("ACTUAL DISK LINES AROUND L"),
            "missing self-healing line hint: {msg}"
        );
        assert!(
            msg.contains("2:     let count = 10;"),
            "hint must show exact numbered disk line: {msg}"
        );
    }
}
