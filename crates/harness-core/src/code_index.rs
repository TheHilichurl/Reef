use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::UNIX_EPOCH;

const INDEX_VERSION: u32 = 1;
const MAX_FILE_BYTES: u64 = 1_024 * 1_024;
const MAX_LINE_BYTES: usize = 16_000;
const MAX_INDEXED_FILES: usize = 8_000;

const SKIP_DIRS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "target",
    "node_modules",
    "ide-runtime",
    "dist",
    "build",
    "out",
    "agent-workspace",
    ".reef",
    ".next",
    ".nuxt",
    "__pycache__",
    ".venv",
    "venv",
    "STT",
    "OCR",
    "backups",
];

const SOURCE_EXTS: &[&str] = &[
    "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "c", "cc", "cpp", "cxx", "h",
    "hpp", "cs", "java", "kt", "swift", "lua", "luau", "sql", "toml", "yaml", "yml", "ps1",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SymbolSpan {
    pub name: String,
    pub kind: String,
    pub signature: String,
    pub start_line: usize,
    pub end_line: usize,
    #[serde(default)]
    pub calls: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexedFile {
    pub rel_path: String,
    pub mtime_ms: u64,
    pub size_bytes: u64,
    #[serde(default)]
    pub imports: Vec<String>,
    #[serde(default)]
    pub symbols: Vec<SymbolSpan>,
    #[serde(default)]
    pub token_tf: BTreeMap<String, u16>,
    #[serde(default)]
    pub token_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceCodeIndex {
    pub version: u32,
    pub files: BTreeMap<String, IndexedFile>,
}

impl Default for WorkspaceCodeIndex {
    fn default() -> Self {
        Self {
            version: INDEX_VERSION,
            files: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct CodeSearchHit {
    pub rel_path: String,
    pub symbol_name: String,
    pub kind: String,
    pub signature: String,
    pub start_line: usize,
    pub end_line: usize,
    pub score: f64,
    pub callers: Vec<String>,
}

fn memory_index_cache() -> &'static RwLock<HashMap<PathBuf, Arc<WorkspaceCodeIndex>>> {
    static CACHE: OnceLock<RwLock<HashMap<PathBuf, Arc<WorkspaceCodeIndex>>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

fn index_disk_path(canon_ws: &Path) -> PathBuf {
    canon_ws.join(".reef").join("index").join("code_index_v1.json")
}

fn is_source_ext(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    let low = ext.to_ascii_lowercase();
    SOURCE_EXTS.contains(&low.as_str())
}

fn file_mtime_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn collect_workspace_source_files(canon_ws: &Path) -> Vec<(String, PathBuf, u64, u64)> {
    let mut out = Vec::new();
    let mut stack = vec![canon_ws.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if out.len() >= MAX_INDEXED_FILES {
            break;
        }
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let path = entry.path();
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                let name = entry.file_name().to_string_lossy().to_string();
                if SKIP_DIRS.iter().any(|s| s.eq_ignore_ascii_case(&name)) {
                    continue;
                }
                stack.push(path);
            } else if ft.is_file() && is_source_ext(&path) {
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                let size = meta.len();
                if size == 0 || size > MAX_FILE_BYTES {
                    continue;
                }
                let Ok(rel) = path.strip_prefix(canon_ws) else {
                    continue;
                };
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                if rel_str.ends_with(".min.js")
                    || rel_str.ends_with(".min.css")
                    || rel_str.ends_with("_asset_map.js")
                {
                    continue;
                }
                out.push((rel_str, path, file_mtime_ms(&meta), size));
                if out.len() >= MAX_INDEXED_FILES {
                    break;
                }
            }
        }
    }
    out
}

/// Splits `CamelCase`, `snake_case`, `kebab-case`, and prose into lowercase lexical tokens.
pub fn split_code_tokens(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = raw.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        if c.is_ascii_alphanumeric() {
            let prev = if i > 0 { Some(chars[i - 1]) } else { None };
            let next = chars.get(i + 1).copied();
            let camel_split = c.is_ascii_uppercase()
                && prev
                    .map(|p| p.is_ascii_lowercase() || p.is_ascii_digit())
                    .unwrap_or(false);
            let acronym_split = c.is_ascii_uppercase()
                && prev.map(|p| p.is_ascii_uppercase()).unwrap_or(false)
                && next.map(|n| n.is_ascii_lowercase()).unwrap_or(false);
            if (camel_split || acronym_split) && !cur.is_empty() {
                let low = cur.to_ascii_lowercase();
                if low.len() >= 2 {
                    out.push(low);
                }
                cur.clear();
            }
            cur.push(c);
        } else if !cur.is_empty() {
            let low = cur.to_ascii_lowercase();
            if low.len() >= 2 {
                out.push(low);
            }
            cur.clear();
        }
    }
    if !cur.is_empty() {
        let low = cur.to_ascii_lowercase();
        if low.len() >= 2 {
            out.push(low);
        }
    }
    out
}

fn is_stop_ident(s: &str) -> bool {
    matches!(
        s,
        "if" | "else"
            | "for"
            | "while"
            | "loop"
            | "match"
            | "return"
            | "let"
            | "var"
            | "const"
            | "mut"
            | "pub"
            | "fn"
            | "func"
            | "function"
            | "def"
            | "class"
            | "struct"
            | "enum"
            | "trait"
            | "impl"
            | "type"
            | "interface"
            | "import"
            | "from"
            | "use"
            | "as"
            | "in"
            | "of"
            | "true"
            | "false"
            | "null"
            | "none"
            | "some"
            | "ok"
            | "err"
            | "self"
            | "this"
            | "new"
            | "async"
            | "await"
            | "try"
            | "catch"
            | "throw"
            | "switch"
            | "case"
            | "break"
            | "continue"
            | "format"
            | "println"
            | "vec"
            | "string"
            | "str"
            | "usize"
            | "u32"
            | "u64"
            | "i32"
            | "i64"
            | "bool"
            | "len"
            | "push"
            | "get"
            | "set"
            | "clone"
            | "unwrap"
            | "into"
            | "from_str"
            | "to_string"
            | "iter"
            | "map"
            | "collect"
            | "filter"
            | "is_empty"
    )
}

fn extract_ident_after(s: &str) -> Option<String> {
    let trimmed = s.trim_start();
    let end = trimmed
        .find(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .unwrap_or(trimmed.len());
    if end == 0 {
        return None;
    }
    let ident = &trimmed[..end];
    if ident.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(true) {
        return None;
    }
    Some(ident.to_string())
}

fn detect_symbol_decl(ext: &str, trimmed: &str) -> Option<(String, String)> {
    if trimmed.is_empty()
        || trimmed.starts_with("//")
        || trimmed.starts_with('#')
        || trimmed.starts_with("/*")
        || trimmed.starts_with('*')
        || trimmed.starts_with("--")
    {
        return None;
    }

    match ext {
        "rs" => {
            let mut s = trimmed;
            for prefix in [
                "pub(crate) ",
                "pub(super) ",
                "pub(in ",
                "pub ",
                "default ",
                "unsafe ",
                "const ",
                "async ",
                "extern \"C\" ",
            ] {
                if prefix == "pub(in " {
                    if let Some(rest) = s.strip_prefix("pub(in ") {
                        if let Some(close) = rest.find(')') {
                            s = rest[close + 1..].trim_start();
                        }
                    }
                } else if let Some(rest) = s.strip_prefix(prefix) {
                    s = rest.trim_start();
                }
            }
            for (kw, kind) in [
                ("fn ", "fn"),
                ("struct ", "struct"),
                ("enum ", "enum"),
                ("trait ", "trait"),
                ("type ", "type"),
                ("mod ", "mod"),
                ("static ", "const"),
                ("macro_rules! ", "macro"),
            ] {
                if let Some(rest) = s.strip_prefix(kw) {
                    if let Some(name) = extract_ident_after(rest) {
                        return Some((kind.to_string(), name));
                    }
                }
            }
            if let Some(rest) = s.strip_prefix("impl") {
                if rest.starts_with(' ') || rest.starts_with('<') {
                    // Find type name: `impl<T> Foo` or `impl Trait for Foo`
                    let body = rest.split('{').next().unwrap_or(rest).trim();
                    let target = body
                        .rsplit(" for ")
                        .next()
                        .unwrap_or(body)
                        .split('<')
                        .next()
                        .unwrap_or("")
                        .trim();
                    let clean = target
                        .rsplit("::")
                        .next()
                        .unwrap_or(target)
                        .trim();
                    if let Some(name) = extract_ident_after(clean) {
                        return Some(("impl".to_string(), name));
                    }
                }
            }
            if let Some(rest) = trimmed
                .strip_prefix("pub const ")
                .or_else(|| trimmed.strip_prefix("const "))
            {
                if let Some(name) = extract_ident_after(rest) {
                    return Some(("const".to_string(), name));
                }
            }
            None
        }
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" => {
            let mut s = trimmed;
            for prefix in ["export default ", "export ", "declare ", "async "] {
                if let Some(rest) = s.strip_prefix(prefix) {
                    s = rest.trim_start();
                }
            }
            for (kw, kind) in [
                ("function* ", "fn"),
                ("function ", "fn"),
                ("class ", "class"),
                ("interface ", "interface"),
                ("type ", "type"),
                ("enum ", "enum"),
            ] {
                if let Some(rest) = s.strip_prefix(kw) {
                    if let Some(name) = extract_ident_after(rest) {
                        return Some((kind.to_string(), name));
                    }
                }
            }
            // const foo = (...) => { or const foo = function(
            if let Some(rest) = s
                .strip_prefix("const ")
                .or_else(|| s.strip_prefix("let "))
                .or_else(|| s.strip_prefix("var "))
            {
                if let Some(name) = extract_ident_after(rest) {
                    if rest.contains("=>") || rest.contains("function(") || rest.contains("function (") {
                        return Some(("fn".to_string(), name));
                    }
                    if name.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
                        && name.len() >= 3
                    {
                        return Some(("const".to_string(), name));
                    }
                }
            }
            // Class method `methodName(args) {`
            if let Some(paren) = s.find('(') {
                let before = s[..paren].trim();
                let clean = before.strip_prefix("static ").unwrap_or(before).trim();
                if !clean.is_empty()
                    && !clean.contains(' ')
                    && !clean.contains('.')
                    && !clean.contains('=')
                    && s.ends_with('{')
                    && !is_stop_ident(&clean.to_ascii_lowercase())
                {
                    if let Some(name) = extract_ident_after(clean) {
                        return Some(("method".to_string(), name));
                    }
                }
            }
            None
        }
        "py" => {
            let s = trimmed.strip_prefix("async ").unwrap_or(trimmed);
            if let Some(rest) = s.strip_prefix("def ") {
                if let Some(name) = extract_ident_after(rest) {
                    return Some(("fn".to_string(), name));
                }
            }
            if let Some(rest) = s.strip_prefix("class ") {
                if let Some(name) = extract_ident_after(rest) {
                    return Some(("class".to_string(), name));
                }
            }
            None
        }
        "go" => {
            if let Some(rest) = trimmed.strip_prefix("func ") {
                let after_recv = if rest.starts_with('(') {
                    rest.find(')').map(|i| rest[i + 1..].trim_start()).unwrap_or(rest)
                } else {
                    rest
                };
                if let Some(name) = extract_ident_after(after_recv) {
                    return Some(("fn".to_string(), name));
                }
            }
            if let Some(rest) = trimmed.strip_prefix("type ") {
                if let Some(name) = extract_ident_after(rest) {
                    let kind = if rest.contains(" struct") {
                        "struct"
                    } else if rest.contains(" interface") {
                        "interface"
                    } else {
                        "type"
                    };
                    return Some((kind.to_string(), name));
                }
            }
            None
        }
        "sql" => {
            let up = trimmed.to_ascii_uppercase();
            for (kw, kind) in [
                ("CREATE TABLE ", "table"),
                ("CREATE OR REPLACE TABLE ", "table"),
                ("CREATE VIEW ", "view"),
                ("CREATE PROCEDURE ", "proc"),
                ("CREATE PROC ", "proc"),
                ("CREATE FUNCTION ", "fn"),
                ("CREATE TRIGGER ", "trigger"),
            ] {
                if up.starts_with(kw) {
                    let rest = trimmed[kw.len()..].trim();
                    let rest = if rest.to_ascii_uppercase().starts_with("IF NOT EXISTS ") {
                        &rest[14..]
                    } else {
                        rest
                    };
                    let clean = rest
                        .trim_start_matches(['[', '"', '`'])
                        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '.')
                        .next()
                        .unwrap_or("");
                    if !clean.is_empty() {
                        return Some((kind.to_string(), clean.to_string()));
                    }
                }
            }
            None
        }
        "ps1" => {
            let low = trimmed.to_ascii_lowercase();
            if low.starts_with("function ") {
                let rest = trimmed[9..].trim();
                let name = rest
                    .split(|c: char| c.is_whitespace() || c == '(' || c == '{')
                    .next()
                    .unwrap_or("");
                if !name.is_empty() {
                    return Some(("fn".to_string(), name.to_string()));
                }
            }
            None
        }
        _ => {
            // Generic C/C++/C#/Java/Kotlin/Swift/Lua declarations
            for (kw, kind) in [
                ("class ", "class"),
                ("struct ", "struct"),
                ("interface ", "interface"),
                ("enum ", "enum"),
                ("function ", "fn"),
                ("local function ", "fn"),
                ("func ", "fn"),
                ("fun ", "fn"),
            ] {
                if let Some(rest) = trimmed.strip_prefix(kw) {
                    if let Some(name) = extract_ident_after(rest) {
                        return Some((kind.to_string(), name));
                    }
                }
            }
            None
        }
    }
}

fn detect_import_line(ext: &str, trimmed: &str) -> Option<String> {
    match ext {
        "rs" => {
            if let Some(rest) = trimmed.strip_prefix("use ") {
                return Some(rest.trim_end_matches(';').trim().chars().take(100).collect());
            }
            None
        }
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" => {
            if trimmed.starts_with("import ") || trimmed.contains("require(") {
                return Some(trimmed.chars().take(100).collect());
            }
            None
        }
        "py" => {
            if trimmed.starts_with("import ") || trimmed.starts_with("from ") {
                return Some(trimmed.chars().take(100).collect());
            }
            None
        }
        "c" | "cc" | "cpp" | "cxx" | "h" | "hpp" => {
            if trimmed.starts_with("#include ") {
                return Some(trimmed.chars().take(100).collect());
            }
            None
        }
        _ => None,
    }
}

fn extract_call_idents(line: &str, self_name: &str, out: &mut HashSet<String>) {
    let bytes = line.as_bytes();
    let n = bytes.len();
    let mut i = 0usize;
    while i < n {
        if bytes[i] == b'(' && i > 0 {
            let mut end = i;
            while end > 0 && bytes[end - 1].is_ascii_whitespace() {
                end -= 1;
            }
            let mut start = end;
            while start > 0
                && (bytes[start - 1].is_ascii_alphanumeric() || bytes[start - 1] == b'_')
            {
                start -= 1;
            }
            if end > start {
                let ident = &line[start..end];
                if ident.len() >= 3
                    && ident != self_name
                    && !ident.as_bytes()[0].is_ascii_digit()
                    && !is_stop_ident(&ident.to_ascii_lowercase())
                {
                    out.insert(ident.to_string());
                }
            }
        }
        i += 1;
    }
}

fn compute_span_end(lines: &[&str], start_idx: usize, ext: &str) -> usize {
    let total = lines.len();
    if start_idx >= total {
        return start_idx + 1;
    }
    if ext == "py" {
        let base_indent = lines[start_idx]
            .bytes()
            .take_while(|&b| b == b' ' || b == b'\t')
            .count();
        let mut last_non_empty = start_idx;
        for (j, ln) in lines.iter().enumerate().skip(start_idx + 1).take(300) {
            let t = ln.trim();
            if t.is_empty() || t.starts_with('#') {
                continue;
            }
            let ind = ln.bytes().take_while(|&b| b == b' ' || b == b'\t').count();
            if ind <= base_indent {
                return last_non_empty + 1;
            }
            last_non_empty = j;
        }
        return last_non_empty + 1;
    }

    // Brace-delimited languages
    let mut depth: i32 = 0;
    let mut saw_open = false;
    for (j, ln) in lines.iter().enumerate().skip(start_idx).take(400) {
        let mut in_str: Option<u8> = None;
        let bytes = ln.as_bytes();
        let mut k = 0usize;
        while k < bytes.len() {
            let b = bytes[k];
            if let Some(q) = in_str {
                if b == b'\\' {
                    k += 2;
                    continue;
                }
                if b == q {
                    in_str = None;
                }
            } else {
                if b == b'/' && k + 1 < bytes.len() && bytes[k + 1] == b'/' {
                    break;
                }
                if b == b'"' || b == b'\'' || b == b'`' {
                    in_str = Some(b);
                } else if b == b'{' {
                    depth += 1;
                    saw_open = true;
                } else if b == b'}' {
                    depth -= 1;
                    if saw_open && depth <= 0 {
                        return j + 1;
                    }
                } else if !saw_open && b == b';' && j > start_idx {
                    return j + 1;
                }
            }
            k += 1;
        }
        if !saw_open && ln.trim_end().ends_with(';') {
            return j + 1;
        }
    }
    (start_idx + 1).min(total)
}

fn index_single_file(rel_path: String, abs_path: &Path, mtime_ms: u64, size_bytes: u64) -> Option<IndexedFile> {
    let raw_bytes = std::fs::read(abs_path).ok()?;
    let empty_sentinel = || IndexedFile {
        rel_path: rel_path.clone(),
        mtime_ms,
        size_bytes,
        imports: Vec::new(),
        symbols: Vec::new(),
        token_tf: BTreeMap::new(),
        token_count: 0,
    };
    if raw_bytes.is_empty() || raw_bytes.iter().take(512).any(|&b| b == 0) {
        // Store a lightweight sentinel so warm `cached.files.len() == live_files.len()`
        // stays O(1) without re-cloning/re-reading unchanged skipped files on every query!
        return Some(empty_sentinel());
    }
    let text = String::from_utf8_lossy(&raw_bytes);
    let lines: Vec<&str> = text.lines().collect();
    // Skip minified bundles where a single line exceeds 16 KB (record sentinel for O(1) warm hit)
    if lines.iter().any(|l| l.len() > MAX_LINE_BYTES) {
        return Some(empty_sentinel());
    }

    let ext = abs_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let mut imports = Vec::new();
    let mut symbols = Vec::new();
    let mut token_tf: BTreeMap<String, u16> = BTreeMap::new();
    let mut token_count: u32 = 0;

    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if imports.len() < 40 {
            if let Some(imp) = detect_import_line(&ext, trimmed) {
                imports.push(imp);
            }
        }
        if symbols.len() < 300 {
            if let Some((kind, name)) = detect_symbol_decl(&ext, trimmed) {
                let start_line = idx + 1;
                let end_line = compute_span_end(&lines, idx, &ext);
                let mut call_set: HashSet<String> = HashSet::new();
                for body_ln in lines
                    .iter()
                    .take(end_line.min(lines.len()))
                    .skip(idx)
                    .take(250)
                {
                    extract_call_idents(body_ln, &name, &mut call_set);
                }
                let mut calls: Vec<String> = call_set.into_iter().take(48).collect();
                calls.sort();
                symbols.push(SymbolSpan {
                    name,
                    kind,
                    signature: trimmed.chars().take(110).collect(),
                    start_line,
                    end_line,
                    calls,
                });
            }
        }
        for tok in split_code_tokens(trimmed) {
            if !is_stop_ident(&tok) {
                token_count = token_count.saturating_add(1);
                let e = token_tf.entry(tok).or_insert(0);
                *e = e.saturating_add(1);
            }
        }
    }

    Some(IndexedFile {
        rel_path,
        mtime_ms,
        size_bytes,
        imports,
        symbols,
        token_tf,
        token_count,
    })
}

fn save_index_atomic(disk_path: &Path, index: &WorkspaceCodeIndex) {
    if let Some(parent) = disk_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let Ok(bytes) = serde_json::to_vec(index) else {
        return;
    };
    let nonce = format!(
        "{}_{}",
        std::process::id(),
        ulid::Ulid::new()
    );
    let tmp = disk_path.with_extension(format!("json.{nonce}.tmp"));
    if std::fs::write(&tmp, &bytes).is_ok() {
        if std::fs::rename(&tmp, disk_path).is_err() {
            // Windows rename can briefly fail if another thread is replacing; fallback cleanly
            let _ = std::fs::copy(&tmp, disk_path);
            let _ = std::fs::remove_file(&tmp);
        }
    }
}

/// Ensures the incremental local index for `workspace_root` is completely up to date
/// (only reparsing files whose `(mtime_ms, size_bytes)` changed) at `0` API token cost.
/// Warm unchanged queries return the shared `Arc<WorkspaceCodeIndex>` with zero deep cloning.
pub fn refresh_workspace_index(workspace_root: &Path) -> Arc<WorkspaceCodeIndex> {
    let canon_ws =
        std::fs::canonicalize(workspace_root).unwrap_or_else(|_| workspace_root.to_path_buf());
    let disk_path = index_disk_path(&canon_ws);

    // 1. Load from hot RAM cache or persistent `.reef/index/code_index_v1.json`
    let existing_arc: Option<Arc<WorkspaceCodeIndex>> = memory_index_cache()
        .read()
        .ok()
        .and_then(|g| g.get(&canon_ws).cloned());

    // 2. Collect live filesystem metadata `(mtime_ms, size_bytes)`
    let live_files = collect_workspace_source_files(&canon_ws);

    // Fast path: if RAM cache is present AND every live file matches `(mtime_ms, size_bytes)`
    // with the same file count, return the Arc directly with ZERO BTreeMap cloning!
    if let Some(ref cached) = existing_arc {
        if cached.files.len() == live_files.len()
            && live_files.iter().all(|(rel, _, mtime_ms, size_bytes)| {
                cached
                    .files
                    .get(rel)
                    .map(|f| f.mtime_ms == *mtime_ms && f.size_bytes == *size_bytes)
                    .unwrap_or(false)
            })
        {
            if !disk_path.is_file() {
                save_index_atomic(&disk_path, cached);
            }
            return Arc::clone(cached);
        }
    }

    let mut index: WorkspaceCodeIndex = if let Some(c) = existing_arc {
        (*c).clone()
    } else if let Ok(raw) = std::fs::read(&disk_path) {
        serde_json::from_slice::<WorkspaceCodeIndex>(&raw)
            .ok()
            .filter(|idx| idx.version == INDEX_VERSION)
            .unwrap_or_default()
    } else {
        WorkspaceCodeIndex::default()
    };

    let mut live_set: HashSet<String> = HashSet::with_capacity(live_files.len());
    let mut dirty = false;

    for (rel, abs, mtime_ms, size_bytes) in live_files {
        live_set.insert(rel.clone());
        let unchanged = index
            .files
            .get(&rel)
            .map(|f| f.mtime_ms == mtime_ms && f.size_bytes == size_bytes)
            .unwrap_or(false);
        if unchanged {
            continue;
        }
        dirty = true;
        if let Some(parsed) = index_single_file(rel.clone(), &abs, mtime_ms, size_bytes) {
            index.files.insert(rel, parsed);
        } else {
            index.files.remove(&rel);
        }
    }

    let before_len = index.files.len();
    index.files.retain(|k, _| live_set.contains(k));
    if index.files.len() != before_len {
        dirty = true;
    }

    // 3. Persist atomically on changes and warm RAM cache
    if dirty || !disk_path.is_file() {
        save_index_atomic(&disk_path, &index);
    }
    let shared = Arc::new(index);
    if let Ok(mut guard) = memory_index_cache().write() {
        guard.insert(canon_ws, Arc::clone(&shared));
    }
    shared
}

fn find_callers_in_index(
    index: &WorkspaceCodeIndex,
    symbol_name: &str,
    def_file: &str,
    def_start: usize,
) -> Vec<String> {
    let mut callers = Vec::new();
    for (rel, f) in &index.files {
        for sym in &f.symbols {
            if rel == def_file && sym.start_line == def_start {
                continue;
            }
            if sym.calls.iter().any(|c| c == symbol_name) {
                callers.push(format!("{rel}:L{} ({})", sym.start_line, sym.name));
                if callers.len() >= 6 {
                    return callers;
                }
            }
        }
    }
    callers
}

#[inline]
fn contains_ascii_icase(haystack: &str, needle_lower: &str) -> bool {
    let h = haystack.as_bytes();
    let n = needle_lower.as_bytes();
    let nlen = n.len();
    if nlen == 0 {
        return true;
    }
    if h.len() < nlen {
        return false;
    }
    let first = n[0];
    let limit = h.len() - nlen;
    let mut i = 0;
    while i <= limit {
        if h[i].to_ascii_lowercase() == first {
            let mut j = 1;
            while j < nlen && h[i + j].to_ascii_lowercase() == n[j] {
                j += 1;
            }
            if j == nlen {
                return true;
            }
        }
        i += 1;
    }
    false
}

/// Core hybrid search engine: Exact/Prefix Symbol Span + CamelCase/snake_case BM25 + Callers.
pub fn query_code_index(
    workspace_root: &Path,
    query: &str,
    path_filter: Option<&str>,
    kind_filter: Option<&str>,
    include_callers: bool,
    limit: usize,
) -> (Vec<CodeSearchHit>, usize) {
    let index = refresh_workspace_index(workspace_root);
    let total_files = index.files.len();
    let q_trim = query.trim();
    if q_trim.is_empty() || total_files == 0 {
        return (Vec::new(), total_files);
    }
    let q_low = q_trim.to_ascii_lowercase();
    let q_tokens = split_code_tokens(q_trim);
    let p_filt = path_filter
        .map(|s| s.trim().replace('\\', "/").to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    let k_filt = kind_filter
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());

    // Document frequency across indexed files for BM25
    let n_docs = total_files.max(1) as f64;
    let mut df: HashMap<&str, usize> = HashMap::with_capacity(q_tokens.len());
    let mut total_toks = 0u64;
    for f in index.files.values() {
        total_toks += f.token_count as u64;
        for qt in &q_tokens {
            if f.token_tf.contains_key(qt.as_str()) {
                *df.entry(qt.as_str()).or_insert(0) += 1;
            }
        }
    }
    let q_idfs: Vec<f64> = q_tokens
        .iter()
        .map(|qt| {
            let doc_freq = *df.get(qt.as_str()).unwrap_or(&0) as f64;
            ((n_docs - doc_freq + 0.5) / (doc_freq + 0.5) + 1.0)
                .ln()
                .max(0.3)
        })
        .collect();
    let avg_dl = (total_toks as f64 / n_docs).max(1.0);
    let k1 = 1.5f64;
    let b = 0.75f64;

    let mut hits: Vec<CodeSearchHit> = Vec::new();
    for (rel, f) in &index.files {
        let rel_low = rel.to_ascii_lowercase();
        if let Some(ref pf) = p_filt {
            if !rel_low.contains(pf) {
                continue;
            }
        }

        // File-level BM25 lexical score
        let dl = f.token_count.max(1) as f64;
        let norm = 1.0 - b + b * (dl / avg_dl);
        let mut file_bm25 = 0.0f64;
        let mut file_matched_tokens = 0usize;
        for qt in &q_tokens {
            let tf = *f.token_tf.get(qt.as_str()).unwrap_or(&0) as f64;
            if tf > 0.0 {
                file_matched_tokens += 1;
                let doc_freq = *df.get(qt.as_str()).unwrap_or(&0) as f64;
                let idf = ((n_docs - doc_freq + 0.5) / (doc_freq + 0.5) + 1.0)
                    .ln()
                    .max(0.2);
                file_bm25 += idf * ((tf * (k1 + 1.0)) / (tf + k1 * norm));
            }
        }
        let path_tokens = split_code_tokens(&rel_low);
        let path_hits = q_tokens
            .iter()
            .filter(|qt| path_tokens.iter().any(|pt| pt == *qt || pt.contains(qt.as_str())))
            .count();
        let path_bonus = path_hits as f64 * 2.5;

        let mut best_sym_score = 0.0f64;
        for sym in &f.symbols {
            if let Some(ref kf) = k_filt {
                if !sym.kind.eq_ignore_ascii_case(kf) {
                    continue;
                }
            }
            // Zero-allocation prefilter: skip symbols that share zero query tokens
            // across name, signature, or outgoing calls!
            let name_has_q = contains_ascii_icase(&sym.name, &q_low);
            let any_name_tok = name_has_q
                || q_tokens.iter().any(|qt| contains_ascii_icase(&sym.name, qt));
            let any_sig_tok = !any_name_tok
                && q_tokens
                    .iter()
                    .any(|qt| contains_ascii_icase(&sym.signature, qt));
            let any_call_tok = !any_name_tok
                && !any_sig_tok
                && q_tokens.iter().any(|qt| {
                    sym.calls
                        .iter()
                        .any(|c| contains_ascii_icase(c, qt))
                });
            if !any_name_tok && !any_sig_tok && !any_call_tok {
                continue;
            }

            let sym_low = sym.name.to_ascii_lowercase();
            let sym_tokens = split_code_tokens(&sym.name);
            let sig_tokens = split_code_tokens(&sym.signature);
            let mut s = 0.0f64;

            if sym_low == q_low {
                s += 55.0;
            } else if sym_low.starts_with(&q_low) {
                s += 30.0;
            } else if sym_low.contains(&q_low) {
                s += 22.0;
            }

            let mut sym_tok_matched = 0usize;
            for (idx, qt) in q_tokens.iter().enumerate() {
                let idf = q_idfs[idx];
                if sym_tokens.iter().any(|st| st == qt) {
                    s += idf * 7.5;
                    sym_tok_matched += 1;
                } else if sym_tokens.iter().any(|st| st.starts_with(qt) || st.contains(qt)) {
                    s += idf * 3.5;
                    sym_tok_matched += 1;
                } else if sig_tokens.iter().any(|st| st == qt) {
                    s += idf * 2.5;
                    sym_tok_matched += 1;
                } else if sym.calls.iter().any(|c| contains_ascii_icase(c, qt)) {
                    s += idf * 1.2;
                }
            }
            if !q_tokens.is_empty() && sym_tok_matched == q_tokens.len() && q_tokens.len() > 1 {
                s += 12.0;
            }
            if s > 0.0 {
                // Blend symbol score with file-level context BM25 + path relevance
                let total_score = s + file_bm25 * 0.45 + path_bonus;
                if total_score > best_sym_score {
                    best_sym_score = total_score;
                }
                hits.push(CodeSearchHit {
                    rel_path: rel.clone(),
                    symbol_name: sym.name.clone(),
                    kind: sym.kind.clone(),
                    signature: sym.signature.clone(),
                    start_line: sym.start_line,
                    end_line: sym.end_line,
                    score: total_score,
                    callers: Vec::new(),
                });
            }
        }

        // If no specific symbol matched strongly, still surface high-BM25 files (unless kind_filter set)
        if k_filt.is_none() && best_sym_score < 6.0 && file_bm25 > 2.0 && file_matched_tokens > 0 {
            let score = file_bm25 + path_bonus;
            hits.push(CodeSearchHit {
                rel_path: rel.clone(),
                symbol_name: rel.rsplit('/').next().unwrap_or(rel).to_string(),
                kind: "file".to_string(),
                signature: format!(
                    "{} symbol(s), {} import(s)",
                    f.symbols.len(),
                    f.imports.len()
                ),
                start_line: 1,
                end_line: f.symbols.last().map(|s| s.end_line).unwrap_or(1).max(1),
                score,
                callers: Vec::new(),
            });
        }
    }

    hits.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.rel_path.cmp(&b.rel_path))
            .then_with(|| a.start_line.cmp(&b.start_line))
    });
    hits.truncate(limit.clamp(1, 50));

    if include_callers {
        for hit in &mut hits {
            if hit.kind != "file" {
                hit.callers =
                    find_callers_in_index(&index, &hit.symbol_name, &hit.rel_path, hit.start_line);
            }
        }
    }
    (hits, total_files)
}

pub fn search_codebase_formatted(
    workspace_root: &Path,
    query: &str,
    path_filter: Option<&str>,
    kind_filter: Option<&str>,
    include_callers: bool,
    limit: usize,
) -> String {
    let t0 = std::time::Instant::now();
    let (hits, total_files) =
        query_code_index(workspace_root, query, path_filter, kind_filter, include_callers, limit);
    let elapsed_ms = t0.elapsed().as_millis();
    if hits.is_empty() {
        return format!(
            "\n--- CODE_SEARCH \"{}\" (0 matches across {total_files} indexed files, {elapsed_ms}ms, 0 API tokens) ---\n",
            query.trim()
        );
    }
    let mut out = format!(
        "\n--- CODE_SEARCH \"{}\" ({} hit(s) across {total_files} indexed files, {elapsed_ms}ms, 0 API tokens) ---\n",
        query.trim(),
        hits.len()
    );
    for (i, h) in hits.iter().enumerate() {
        out.push_str(&format!(
            "{}. {}:L{}-L{} [{}] {} (score={:.1})\n",
            i + 1,
            h.rel_path,
            h.start_line,
            h.end_line,
            h.kind,
            h.signature,
            h.score
        ));
        if include_callers && !h.callers.is_empty() {
            out.push_str(&format!(
                "   Callers ({}): {}\n",
                h.callers.len(),
                h.callers.join(", ")
            ));
        }
    }
    out
}

/// Instant 1-line `[Definition Hint]` for `grep_search` when a single identifier is queried
/// and the local index already exists on disk or in RAM (zero cold scan cost).
pub fn find_definition_hint_if_warm(workspace_root: &Path, identifier: &str) -> Option<String> {
    let id = identifier.trim();
    if id.len() < 3
        || id.len() > 80
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return None;
    }
    let canon_ws =
        std::fs::canonicalize(workspace_root).unwrap_or_else(|_| workspace_root.to_path_buf());
    let index: Arc<WorkspaceCodeIndex> = {
        let mem = memory_index_cache()
            .read()
            .ok()
            .and_then(|g| g.get(&canon_ws).cloned());
        if let Some(m) = mem {
            m
        } else {
            let dp = index_disk_path(&canon_ws);
            let raw = std::fs::read(&dp).ok()?;
            Arc::new(serde_json::from_slice::<WorkspaceCodeIndex>(&raw).ok()?)
        }
    };
    let mut matches = Vec::new();
    for (rel, f) in &index.files {
        for sym in &f.symbols {
            if sym.name.eq_ignore_ascii_case(id) {
                matches.push(format!("{rel}:L{}-L{} [{}]", sym.start_line, sym.end_line, sym.kind));
                if matches.len() >= 3 {
                    break;
                }
            }
        }
        if matches.len() >= 3 {
            break;
        }
    }
    if matches.is_empty() {
        None
    } else {
        Some(format!(
            "[Definition Hint for `{id}`]: {}\n",
            matches.join(" | ")
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn incremental_index_finds_symbols_bm25_and_callers() {
        let tmp = TempDir::new().unwrap();
        let ws = tmp.path();
        std::fs::create_dir_all(ws.join("src")).unwrap();
        std::fs::write(
            ws.join("src/stt.rs"),
            "pub fn detect_and_strip_ngram_loop(words: &[&str]) -> usize {\n    words.len()\n}\n",
        )
        .unwrap();
        std::fs::write(
            ws.join("src/pipeline.rs"),
            "use crate::stt::detect_and_strip_ngram_loop;\npub fn run_decoder() -> usize {\n    detect_and_strip_ngram_loop(&[\"a\"])\n}\n",
        )
        .unwrap();

        let (hits, total) = query_code_index(ws, "whisper ngram loop strip", None, None, true, 5);
        assert_eq!(total, 2);
        assert!(!hits.is_empty());
        assert_eq!(hits[0].symbol_name, "detect_and_strip_ngram_loop");
        assert!(
            hits[0].callers.iter().any(|c| c.contains("src/pipeline.rs")),
            "Expected caller in src/pipeline.rs, got {:?}",
            hits[0].callers
        );

        // Incremental single-file addition
        std::fs::write(
            ws.join("src/extra.rs"),
            "pub struct QuantumRelayEngine { pub active: bool }\n",
        )
        .unwrap();
        let (hits2, total2) = query_code_index(ws, "QuantumRelayEngine", None, None, false, 5);
        assert_eq!(total2, 3);
        assert_eq!(hits2[0].symbol_name, "QuantumRelayEngine");
        assert_eq!(hits2[0].rel_path, "src/extra.rs");
    }

    #[test]
    fn fuzz_code_index_edge_cases_and_8_thread_concurrency() {
        let tmp = TempDir::new().unwrap();
        let ws = tmp.path();
        std::fs::create_dir_all(ws.join("dir with spaces")).unwrap();
        // 0-byte file
        std::fs::write(ws.join("empty.rs"), b"").unwrap();
        // Invalid UTF-8 + NUL binary bytes
        std::fs::write(ws.join("corrupt.rs"), &[0xff, 0xfe, 0x00, 0x80, 0x99]).unwrap();
        // Invalid UTF-8 without NUL
        std::fs::write(ws.join("bad_utf8.rs"), &[b'f', b'n', b' ', b'x', 0xff, b'(', b')', b'{', b'}']).unwrap();
        // Giant 1.5 MB minified single-line JS bundle (must be skipped cleanly, 0 OOM/hang)
        let minified = format!("var a='{}';", "x".repeat(1_500_000));
        std::fs::write(ws.join("bundle.js"), minified).unwrap();
        // Circular imports + Vietnamese UTF-8 characters near signature cut
        std::fs::write(
            ws.join("dir with spaces/alpha.ts"),
            "import { beta } from './beta';\nexport function xuLyDuLieuTiengVietCoDauRatDai(thamSo: string) { return beta(thamSo); }\n",
        )
        .unwrap();
        std::fs::write(
            ws.join("dir with spaces/beta.ts"),
            "import { xuLyDuLieuTiengVietCoDauRatDai } from './alpha';\nexport function beta(v: string) { return v; }\n",
        )
        .unwrap();

        let (hits, _) = query_code_index(ws, "xuLyDuLieuTiengVietCoDauRatDai", None, None, false, 5);
        assert!(!hits.is_empty(), "Must find function in path with spaces");
        assert!(find_definition_hint_if_warm(ws, "xuLyDuLieuTiengVietCoDauRatDai").is_some());

        // B-05: 8-thread concurrency torture test (simultaneous reads + writes + atomic index saves)
        let mut handles = Vec::new();
        for tid in 0..8usize {
            let ws_c = ws.to_path_buf();
            handles.push(std::thread::spawn(move || {
                for iter in 0..5 {
                    let fpath = ws_c.join(format!("worker_{tid}_{iter}.rs"));
                    let _ = std::fs::write(
                        &fpath,
                        format!("pub fn concurrent_fn_{tid}_{iter}() -> usize {{ {iter} }}\n"),
                    );
                    let (h, _) = query_code_index(
                        &ws_c,
                        &format!("concurrent_fn_{tid}_{iter}"),
                        None,
                        None,
                        true,
                        5,
                    );
                    assert!(!h.is_empty(), "Thread {tid} iter {iter} must find freshly indexed symbol");
                }
            }));
        }
        for h in handles {
            h.join().expect("Worker thread must never panic under concurrent indexing");
        }
    }

    #[test]
    fn real_reef_ide_workspace_code_search_benchmark_t03() {
        let ws = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .unwrap();
        if !ws.join("crates/harness-core/src/stt.rs").is_file() {
            return;
        }
        // Cold / warm pass 1
        let t0 = std::time::Instant::now();
        let (hits_exact, total_files) =
            query_code_index(ws, "mask_registered_runtime_secrets", None, None, true, 5);
        let cold_ms = t0.elapsed().as_millis();

        assert!(total_files >= 30, "Expected >=30 source files in Reef_IDE, got {total_files}");
        assert!(
            !hits_exact.is_empty() && hits_exact[0].symbol_name == "mask_registered_runtime_secrets",
            "Top-1 must be mask_registered_runtime_secrets, got {:?}",
            hits_exact.first().map(|h| &h.symbol_name)
        );
        assert!(
            !hits_exact[0].callers.is_empty(),
            "Expected caller graph entries for mask_registered_runtime_secrets"
        );

        // Warm pass 2 (BM25 natural concept query)
        let t1 = std::time::Instant::now();
        let (hits_bm25, _) =
            query_code_index(ws, "whisper ngram phrase loop", None, None, true, 5);
        let warm_ms = t1.elapsed().as_millis();
        assert!(
            hits_bm25
                .iter()
                .take(3)
                .any(|h| h.symbol_name == "detect_and_strip_ngram_loop" && h.rel_path.ends_with("stt.rs")),
            "Expected detect_and_strip_ngram_loop in Top-3, got {:?}",
            hits_bm25.iter().take(3).map(|h| (&h.symbol_name, &h.rel_path)).collect::<Vec<_>>()
        );
        println!(
            "T-03 BENCHMARK: files={total_files} cold_ms={cold_ms}ms warm_ms={warm_ms}ms top1={}:L{}-L{} callers={} bm25_top={}",
            hits_exact[0].rel_path,
            hits_exact[0].start_line,
            hits_exact[0].end_line,
            hits_exact[0].callers.len(),
            hits_bm25[0].symbol_name
        );
        // Release warm queries must be blazingly fast (<=15ms); unoptimized debug under full 71-test CPU contention gets 300ms
        let budget_ms = if cfg!(debug_assertions) { 300 } else { 15 };
        assert!(
            warm_ms <= budget_ms,
            "Warm code_search exceeded {budget_ms}ms budget: {warm_ms}ms"
        );
    }
}
