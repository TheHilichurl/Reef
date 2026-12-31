use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex;

pub const DEFAULT_MCP_CALL_TIMEOUT_SEC: u64 = 120;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct McpServerConfig {
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default, alias = "serverUrl", alias = "httpUrl")]
    pub url: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub timeout_sec: Option<u64>,
    #[serde(default)]
    pub disabled: bool,
}

impl McpServerConfig {
    pub fn has_http_url(&self) -> bool {
        self.url
            .as_deref()
            .map(|u| {
                let t = u.trim();
                t.starts_with("http://") || t.starts_with("https://")
            })
            .unwrap_or(false)
    }

    pub fn is_valid_transport(&self) -> bool {
        self.has_http_url() || !self.command.trim().is_empty()
    }

    pub fn transport_kind(&self) -> &'static str {
        if self.has_http_url() {
            "http"
        } else {
            "stdio"
        }
    }

    pub fn effective_timeout_sec(&self) -> u64 {
        self.timeout_sec
            .unwrap_or(DEFAULT_MCP_CALL_TIMEOUT_SEC)
            .clamp(5, 600)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct McpConfigFile {
    #[serde(default, alias = "mcpServers", alias = "mcp_servers")]
    pub mcp_servers: BTreeMap<String, McpServerConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpToolSpec {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DiskMcpServerCache {
    pub server: String,
    pub transport: String,
    #[serde(default)]
    pub instructions: Option<String>,
    pub updated_at: String,
    #[serde(default)]
    pub tools: Vec<McpToolSpec>,
}

#[derive(Debug, Clone)]
pub struct McpPresetSpec {
    pub id: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    pub command: &'static str,
    pub args: &'static [&'static str],
    pub env_key: Option<&'static str>,
    pub env_hint: &'static str,
}

pub fn recommended_mcp_presets() -> Vec<McpPresetSpec> {
    vec![
        McpPresetSpec {
            id: "playwright",
            title: "Playwright Browser QA",
            description: "Inspect live web apps (DOM, console errors, network requests, screenshots).",
            command: "npx",
            args: &["-y", "@playwright/mcp@latest"],
            env_key: None,
            env_hint: "",
        },
        McpPresetSpec {
            id: "github",
            title: "GitHub PR & Issues",
            description: "Create PRs, inspect diffs, manage issues & repo reviews remotely.",
            command: "npx",
            args: &["-y", "@modelcontextprotocol/server-github"],
            env_key: Some("GITHUB_PERSONAL_ACCESS_TOKEN"),
            env_hint: "ghp_... (GitHub PAT)",
        },
        McpPresetSpec {
            id: "memory",
            title: "Persistent Memory Graph",
            description: "Structured knowledge graph & persistent state across sessions.",
            command: "npx",
            args: &["-y", "@modelcontextprotocol/server-memory"],
            env_key: None,
            env_hint: "",
        },
        McpPresetSpec {
            id: "fetch",
            title: "Markdown Web Fetch",
            description: "Clean web documentation & API schema fetcher.",
            command: "npx",
            args: &["-y", "@modelcontextprotocol/server-fetch"],
            env_key: None,
            env_hint: "",
        },
    ]
}

/// Expands `${ENV_VAR}` placeholders using process environment variables.
pub fn expand_env_vars(raw: &str) -> String {
    if !raw.contains("${") {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    let bytes = raw.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'$' && i + 1 < bytes.len() && bytes[i + 1] == b'{' {
            if let Some(rel_end) = raw[i + 2..].find('}') {
                let var_name = &raw[i + 2..i + 2 + rel_end];
                if !var_name.is_empty()
                    && var_name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_')
                {
                    if let Ok(val) = std::env::var(var_name) {
                        out.push_str(&val);
                    }
                    i = i + 2 + rel_end + 1;
                    continue;
                }
            }
        }
        let ch = raw[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

pub fn sanitize_server_id(name: &str) -> String {
    let clean: String = name
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect();
    if clean.is_empty() {
        "server".to_string()
    } else {
        clean
    }
}

fn mcp_cache_file_path(workspace_root: &Path, server_name: &str) -> PathBuf {
    workspace_root
        .join("agent-workspace")
        .join("mcp_cache")
        .join(format!("{}.json", sanitize_server_id(server_name)))
}

pub fn read_disk_mcp_cache(workspace_root: &Path, server_name: &str) -> Option<DiskMcpServerCache> {
    let p = mcp_cache_file_path(workspace_root, server_name);
    let raw = std::fs::read_to_string(&p).ok()?;
    serde_json::from_str::<DiskMcpServerCache>(&raw).ok()
}

pub fn write_disk_mcp_cache(workspace_root: &Path, cache: &DiskMcpServerCache) {
    let _ = crate::job_store::JobPackager::ensure_hidden_agent_workspace(workspace_root);
    let p = mcp_cache_file_path(workspace_root, &cache.server);
    crate::telemetry::save_json_atomic(&p, cache);
}

pub fn cached_tool_counts_map(workspace_root: &Path) -> BTreeMap<String, usize> {
    let mut out = BTreeMap::new();
    for name in load_configured_servers(workspace_root).keys() {
        if let Some(c) = read_disk_mcp_cache(workspace_root, name) {
            out.insert(name.clone(), c.tools.len());
        }
    }
    out
}

pub fn cached_tools_map(workspace_root: &Path) -> BTreeMap<String, Vec<String>> {
    let mut out = BTreeMap::new();
    for name in load_configured_servers(workspace_root).keys() {
        if let Some(c) = read_disk_mcp_cache(workspace_root, name) {
            out.insert(
                name.clone(),
                c.tools.into_iter().map(|t| t.name).collect(),
            );
        }
    }
    out
}

/// Returns every MCP server defined across global `config/mcp_servers.json`,
/// user home `%USERPROFILE%/.reef/mcp_servers.json`, and workspace `.mcp.json`/`.reefmcp.json`,
/// including disabled entries from global config, annotated with its origin source.
pub fn load_all_mcp_servers_with_source(
    workspace_root: &Path,
) -> BTreeMap<String, (McpServerConfig, &'static str)> {
    let mut merged: BTreeMap<String, (McpServerConfig, &'static str)> = BTreeMap::new();
    let global_path = default_global_mcp_config_path();
    let mut candidates: Vec<(PathBuf, &'static str)> = vec![(global_path, "global")];
    if let Ok(profile) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        candidates.push((
            PathBuf::from(profile).join(".reef").join("mcp_servers.json"),
            "home",
        ));
    }
    candidates.push((workspace_root.join(".mcp.json"), "workspace"));
    candidates.push((workspace_root.join(".reefmcp.json"), "workspace"));

    for (p, src) in candidates {
        if !p.is_file() {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&p) else {
            continue;
        };
        if let Ok(parsed) = serde_json::from_str::<McpConfigFile>(&raw) {
            for (name, cfg) in parsed.mcp_servers {
                let clean = name.trim().to_string();
                if clean.is_empty() || !cfg.is_valid_transport() {
                    continue;
                }
                merged.insert(clean, (cfg, src));
            }
        }
    }
    merged
}

/// Reads the raw JSON of global `config/mcp_servers.json` (auto-creating a clean template if missing).
pub fn read_global_mcp_config_raw() -> (PathBuf, String) {
    let path = ensure_default_mcp_config_file();
    let raw = std::fs::read_to_string(&path).unwrap_or_else(|_| "{\n  \"mcpServers\": {}\n}\n".to_string());
    (path, raw)
}

/// Validates and replaces global `config/mcp_servers.json` directly from a user-edited JSON string.
/// Accepts either `{ "mcpServers": { ... } }` or bare `{ "<id>": { ... } }`.
pub fn save_global_mcp_config_json(raw_json: &str) -> Result<(Vec<String>, PathBuf), String> {
    let trimmed = raw_json.trim();
    if trimmed.is_empty() {
        return Err("MCP JSON config cannot be empty".into());
    }
    let val: Value = serde_json::from_str(trimmed)
        .map_err(|e| format!("Invalid JSON syntax: {e}"))?;
    let Some(root_obj) = val.as_object() else {
        return Err("MCP config must be a JSON object (e.g. {\"mcpServers\": {...}})".into());
    };
    let servers_val = if let Some(s) = root_obj.get("mcpServers").or_else(|| root_obj.get("mcp_servers")) {
        s.clone()
    } else {
        val.clone()
    };
    let servers_map: BTreeMap<String, McpServerConfig> = serde_json::from_value(servers_val)
        .map_err(|e| format!("Invalid mcpServers entry format: {e}"))?;

    let mut clean_map: BTreeMap<String, McpServerConfig> = BTreeMap::new();
    let mut saved_ids = Vec::new();
    for (name, cfg) in servers_map {
        let clean = name.trim().to_string();
        if clean.is_empty() || is_self_referential_server_name(&clean) {
            continue;
        }
        if !cfg.is_valid_transport() {
            return Err(format!(
                "Server '{clean}' needs either a non-empty 'command' (stdio) or an http(s) 'url'"
            ));
        }
        saved_ids.push(clean.clone());
        clean_map.insert(clean, cfg);
    }

    let dest = ensure_default_mcp_config_file();
    let out = serde_json::json!({ "mcpServers": clean_map });
    let pretty = serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?;
    std::fs::write(&dest, format!("{pretty}\n"))
        .map_err(|e| format!("failed to write {}: {e}", dest.display()))?;
    Ok((saved_ids, dest))
}

/// Builds an ultra-compact `<mcp_servers>` Layer-1 index (< 150 tokens) purely from
/// configured servers and disk caches (`agent-workspace/mcp_cache/<server>.json`) in < 1 ms
/// without spawning any external process.
pub fn build_compact_mcp_index(workspace_root: &Path) -> Option<String> {
    let servers = load_configured_servers(workspace_root);
    if servers.is_empty() {
        return None;
    }
    let mut lines = Vec::new();
    lines.push(
        "Configured external MCP entries (metadata only — verify live status via `mcp_health` / `mcp_list`, then `mcp_search_tools` -> `mcp_describe_tool` -> `mcp_call`):".to_string(),
    );
    for (name, cfg) in servers.iter().take(12) {
        let kind = cfg.transport_kind();
        if let Some(cache) = read_disk_mcp_cache(workspace_root, name) {
            let sample: Vec<&str> = cache
                .tools
                .iter()
                .take(8)
                .map(|t| t.name.as_str())
                .collect();
            let sample_str = if sample.is_empty() {
                String::new()
            } else {
                format!(", e.g. {}", sample.join(", "))
            };
            lines.push(format!(
                "- {name} [{kind}] ({} tools cached{sample_str})",
                cache.tools.len()
            ));
        } else {
            lines.push(format!(
                "- {name} [{kind}] (call `mcp_search_tools` or `mcp_list` to discover tools)"
            ));
        }
    }
    Some(format!("<mcp_servers>\n{}\n</mcp_servers>", lines.join("\n")))
}

pub fn read_global_mcp_config_map() -> BTreeMap<String, McpServerConfig> {
    let path = default_global_mcp_config_path();
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return BTreeMap::new();
    };
    serde_json::from_str::<McpConfigFile>(&raw)
        .map(|f| f.mcp_servers)
        .unwrap_or_default()
}

pub fn toggle_global_mcp_preset(
    preset_id: &str,
    enable: bool,
    env_val_opt: Option<&str>,
) -> Result<PathBuf, String> {
    let Some(spec) = recommended_mcp_presets()
        .into_iter()
        .find(|p| p.id == preset_id)
    else {
        return Err(format!("Unknown MCP preset '{preset_id}'"));
    };
    let path = ensure_default_mcp_config_file();
    let mut map = read_global_mcp_config_map();
    if enable {
        let mut env = BTreeMap::new();
        if let Some(k) = spec.env_key {
            let clean_val = env_val_opt.unwrap_or("").trim();
            if !clean_val.is_empty() {
                env.insert(k.to_string(), clean_val.to_string());
            } else if let Some(existing) = map.get(spec.id).and_then(|c| c.env.get(k)) {
                env.insert(k.to_string(), existing.clone());
            }
        }
        map.insert(
            spec.id.to_string(),
            McpServerConfig {
                command: spec.command.to_string(),
                args: spec.args.iter().map(|s| (*s).to_string()).collect(),
                url: None,
                headers: BTreeMap::new(),
                env,
                cwd: None,
                timeout_sec: None,
                disabled: false,
            },
        );
    } else if let Some(existing) = map.get_mut(spec.id) {
        existing.disabled = true;
    }
    let out = serde_json::json!({ "mcpServers": map });
    let pretty = serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?;
    std::fs::write(&path, pretty)
        .map_err(|e| format!("failed to write {}: {e}", path.display()))?;
    Ok(path)
}

pub fn upsert_global_mcp_server(id: &str, cfg: McpServerConfig) -> Result<PathBuf, String> {
    let clean_id = id.trim();
    if clean_id.is_empty() {
        return Err("MCP server id must not be empty".into());
    }
    if !cfg.is_valid_transport() {
        return Err("MCP server requires either a non-empty `command` (stdio) or `url` (http/https)".into());
    }
    let path = ensure_default_mcp_config_file();
    let mut map = read_global_mcp_config_map();
    map.insert(clean_id.to_string(), cfg);
    let out = serde_json::json!({ "mcpServers": map });
    let pretty = serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?;
    std::fs::write(&path, pretty)
        .map_err(|e| format!("failed to write {}: {e}", path.display()))?;
    Ok(path)
}

pub fn remove_global_mcp_server(id: &str) -> Result<bool, String> {
    let path = ensure_default_mcp_config_file();
    let mut map = read_global_mcp_config_map();
    let removed = map.remove(id.trim()).is_some();
    if removed {
        let out = serde_json::json!({ "mcpServers": map });
        let pretty = serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?;
        std::fs::write(&path, pretty)
            .map_err(|e| format!("failed to write {}: {e}", path.display()))?;
    }
    Ok(removed)
}

fn is_self_referential_server_name(name: &str) -> bool {
    let low = name.trim().to_ascii_lowercase();
    matches!(low.as_str(), "reef" | "reef-mcp" | "reef-ide")
}

/// Imports standard MCP server entries (`{ "mcpServers": { ... } }` or bare `{ "<id>": { ... } }`)
/// from a user-selected JSON file path or raw JSON string into Reef's standalone MCP Hub,
/// skipping self-referential entries and invalid transport specs.
pub fn import_mcp_servers_from_json(
    path: Option<&Path>,
    raw_json: Option<&str>,
) -> Result<(Vec<String>, PathBuf), String> {
    let raw = if let Some(txt) = raw_json.map(str::trim).filter(|s| !s.is_empty()) {
        txt.to_string()
    } else if let Some(p) = path {
        std::fs::read_to_string(p)
            .map_err(|e| format!("failed to read MCP JSON file '{}': {e}", p.display()))?
    } else {
        return Err("Provide either `path` or `raw_json` containing MCP server definitions".to_string());
    };

    let servers_map: BTreeMap<String, McpServerConfig> =
        if let Ok(parsed) = serde_json::from_str::<McpConfigFile>(&raw) {
            if !parsed.mcp_servers.is_empty() {
                parsed.mcp_servers
            } else {
                serde_json::from_str::<BTreeMap<String, McpServerConfig>>(&raw)
                    .map_err(|e| format!("invalid MCP JSON format: {e}"))?
            }
        } else {
            serde_json::from_str::<BTreeMap<String, McpServerConfig>>(&raw)
                .map_err(|e| format!("invalid MCP JSON format (expected {{\"mcpServers\": {{...}}}}): {e}"))?
        };

    let mut imported = Vec::new();
    let dest = ensure_default_mcp_config_file();
    let mut map = read_global_mcp_config_map();

    for (name, cfg) in servers_map {
        let clean = name.trim().to_string();
        if clean.is_empty() || is_self_referential_server_name(&clean) {
            continue;
        }
        if !cfg.is_valid_transport() {
            continue;
        }
        map.insert(clean.clone(), cfg);
        if !imported.contains(&clean) {
            imported.push(clean);
        }
    }

    let out = serde_json::json!({ "mcpServers": map });
    let pretty = serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?;
    std::fs::write(&dest, pretty)
        .map_err(|e| format!("failed to write {}: {e}", dest.display()))?;
    Ok((imported, dest))
}

pub fn default_global_mcp_config_path() -> PathBuf {
    if let Ok(ws) = std::env::var("REEF_WORKSPACE") {
        let p = PathBuf::from(ws.trim()).join("config").join("mcp_servers.json");
        if p.parent().map(|d| d.is_dir()).unwrap_or(false) {
            return p;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        for ancestor in exe.ancestors().skip(1).take(4) {
            let candidate = ancestor.join("config").join("mcp_servers.json");
            if candidate.exists() || ancestor.join("config").join("providers.toml").exists() {
                return candidate;
            }
        }
        if let Some(dir) = exe.parent() {
            let candidate = dir.join("config").join("mcp_servers.json");
            if dir.join("config").is_dir() {
                return candidate;
            }
        }
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        return PathBuf::from(appdata).join("Reef").join("mcp_servers.json");
    }
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        return PathBuf::from(home).join(".reef").join("mcp_servers.json");
    }
    PathBuf::from("config").join("mcp_servers.json")
}

pub fn ensure_default_mcp_config_file() -> PathBuf {
    let path = default_global_mcp_config_path();
    if !path.exists() {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let template = "{\n  \"mcpServers\": {}\n}\n";
        let _ = std::fs::write(&path, template);
    }
    path
}

/// Discovers & merges configured external stdio + HTTP/SSE MCP servers from:
/// 1. Global: `<reef_workspace>\config\mcp_servers.json` (or `%APPDATA%\Reef\mcp_servers.json`)
/// 2. User home: `%USERPROFILE%\.reef\mcp_servers.json`
/// 3. Workspace: `<workspace>\.mcp.json` and `<workspace>\.reefmcp.json`
pub fn load_configured_servers(workspace_root: &Path) -> BTreeMap<String, McpServerConfig> {
    let mut merged = BTreeMap::new();
    let mut candidates = vec![default_global_mcp_config_path()];
    if let Ok(profile) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        candidates.push(PathBuf::from(profile).join(".reef").join("mcp_servers.json"));
    }
    candidates.push(workspace_root.join(".mcp.json"));
    candidates.push(workspace_root.join(".reefmcp.json"));

    for p in candidates {
        if !p.is_file() {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&p) else {
            continue;
        };
        if let Ok(parsed) = serde_json::from_str::<McpConfigFile>(&raw) {
            for (name, cfg) in parsed.mcp_servers {
                let clean = name.trim().to_string();
                if clean.is_empty() || !cfg.is_valid_transport() {
                    continue;
                }
                if cfg.disabled {
                    merged.remove(&clean);
                } else {
                    merged.insert(clean, cfg);
                }
            }
        }
    }
    merged
}

pub fn list_configured_server_names(workspace_root: &Path) -> Vec<String> {
    load_configured_servers(workspace_root)
        .into_keys()
        .collect()
}

fn shared_mcp_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .pool_idle_timeout(std::time::Duration::from_secs(90))
            .build()
            .expect("failed to build MCP HTTP client")
    })
}

struct StdioMcpProcess {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    stderr_tail: Arc<Mutex<String>>,
    next_id: u64,
}

impl StdioMcpProcess {
    async fn spawn(
        server_name: &str,
        cfg: &McpServerConfig,
        workspace_root: &Path,
    ) -> Result<Self, String> {
        let cmd_expanded = expand_env_vars(cfg.command.trim());
        let cmd_trim = cmd_expanded.trim();
        let expanded_args: Vec<String> = cfg.args.iter().map(|a| expand_env_vars(a)).collect();

        #[cfg(windows)]
        let mut command = {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let lower = cmd_trim.to_ascii_lowercase();
            let needs_cmd_wrapper = !lower.ends_with(".exe")
                && !cmd_trim.contains('\\')
                && !cmd_trim.contains('/')
                && matches!(
                    lower.as_str(),
                    "npx" | "npm" | "pnpm" | "yarn" | "uvx" | "bunx"
                );
            let mut c = if needs_cmd_wrapper {
                let mut w = Command::new("cmd.exe");
                w.arg("/C").arg(cmd_trim);
                w
            } else {
                Command::new(cmd_trim)
            };
            c.args(&expanded_args);
            c.creation_flags(CREATE_NO_WINDOW);
            c
        };
        #[cfg(not(windows))]
        let mut command = {
            let mut c = Command::new(cmd_trim);
            c.args(&expanded_args);
            c
        };

        let work_dir = cfg
            .cwd
            .as_deref()
            .map(expand_env_vars)
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .unwrap_or_else(|| workspace_root.to_path_buf());
        command
            .current_dir(&work_dir)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        for (k, v) in &cfg.env {
            command.env(k, expand_env_vars(v));
        }

        let mut child = command.spawn().map_err(|e| {
            format!("failed to spawn MCP server '{server_name}' ({cmd_trim}): {e}")
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| format!("MCP server '{server_name}' missing stdin"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| format!("MCP server '{server_name}' missing stdout"))?;
        let stderr_tail = Arc::new(Mutex::new(String::new()));
        if let Some(stderr) = child.stderr.take() {
            let tail_ref = Arc::clone(&stderr_tail);
            tokio::spawn(async move {
                let mut reader = BufReader::new(stderr);
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line).await {
                    if n == 0 {
                        break;
                    }
                    let mut g = tail_ref.lock().await;
                    g.push_str(&line);
                    if g.len() > 2048 {
                        let trim_to = g.len() - 1536;
                        let mut cut = trim_to;
                        while cut < g.len() && !g.is_char_boundary(cut) {
                            cut += 1;
                        }
                        g.drain(..cut);
                    }
                    line.clear();
                }
            });
        }

        Ok(Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            stderr_tail,
            next_id: 1,
        })
    }

    async fn send_notification(&mut self, method: &str, params: Option<Value>) -> Result<(), String> {
        let notif = match params {
            Some(p) => json!({ "jsonrpc": "2.0", "method": method, "params": p }),
            None => json!({ "jsonrpc": "2.0", "method": method }),
        };
        let mut line = serde_json::to_string(&notif).map_err(|e| e.to_string())?;
        line.push('\n');
        self.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("write error: {e}"))?;
        let _ = self.stdin.flush().await;
        Ok(())
    }

    async fn rpc_call(
        &mut self,
        method: &str,
        params: Value,
        timeout_sec: u64,
    ) -> Result<Value, String> {
        let req_id = self.next_id;
        self.next_id = self.next_id.saturating_add(1);

        let payload = json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": method,
            "params": params
        });
        let mut raw = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
        raw.push('\n');
        self.stdin
            .write_all(raw.as_bytes())
            .await
            .map_err(|e| format!("write error: {e}"))?;
        self.stdin
            .flush()
            .await
            .map_err(|e| format!("flush error: {e}"))?;

        let read_fut = async {
            let mut line = String::new();
            loop {
                line.clear();
                let n = self
                    .stdout
                    .read_line(&mut line)
                    .await
                    .map_err(|e| format!("read error: {e}"))?;
                if n == 0 {
                    tokio::time::sleep(std::time::Duration::from_millis(60)).await;
                    let err_tail = self.stderr_tail.lock().await.trim().to_string();
                    if err_tail.is_empty() {
                        return Err("MCP server closed stdout unexpectedly".to_string());
                    }
                    let short: String = err_tail.chars().take(360).collect();
                    return Err(format!(
                        "MCP server closed stdout unexpectedly — stderr: {short}"
                    ));
                }
                let trimmed = line.trim();
                if trimmed.is_empty() || !trimmed.starts_with('{') {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                let Some(id_val) = val.get("id") else {
                    continue;
                };
                let matches = id_val.as_u64() == Some(req_id)
                    || id_val.as_str().and_then(|s| s.parse::<u64>().ok()) == Some(req_id);
                if !matches {
                    continue;
                }
                if let Some(err) = val.get("error") {
                    let msg = err
                        .get("message")
                        .and_then(|v| v.as_str())
                        .unwrap_or("MCP error");
                    return Err(format!("{msg} ({err})"));
                }
                return Ok(val.get("result").cloned().unwrap_or(Value::Null));
            }
        };

        tokio::time::timeout(std::time::Duration::from_secs(timeout_sec), read_fut)
            .await
            .map_err(|_| format!("MCP call '{method}' timed out after {timeout_sec}s"))?
    }

    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    async fn terminate(&mut self) {
        #[cfg(windows)]
        if let Some(pid) = self.child.id() {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
        let _ = self.child.kill().await;
        let _ = self.child.wait().await;
    }
}

type LegacyPendingMap = Arc<Mutex<HashMap<u64, tokio::sync::oneshot::Sender<Result<Value, String>>>>>;

struct HttpMcpSession {
    url: String,
    headers: BTreeMap<String, String>,
    session_id: Option<String>,
    next_id: u64,
    legacy_post_url: Option<String>,
    legacy_pending: LegacyPendingMap,
    legacy_sse_task: Option<tokio::task::JoinHandle<()>>,
}

impl HttpMcpSession {
    fn new(cfg: &McpServerConfig) -> Result<Self, String> {
        let raw_url = cfg
            .url
            .as_deref()
            .ok_or_else(|| "missing MCP HTTP url".to_string())?;
        let url = expand_env_vars(raw_url.trim());
        let mut headers = BTreeMap::new();
        for (k, v) in &cfg.headers {
            headers.insert(k.clone(), expand_env_vars(v));
        }
        Ok(Self {
            url,
            headers,
            session_id: None,
            next_id: 1,
            legacy_post_url: None,
            legacy_pending: Arc::new(Mutex::new(HashMap::new())),
            legacy_sse_task: None,
        })
    }

    fn resolve_endpoint_url(base_url: &str, raw_ep: &str) -> String {
        let ep = raw_ep.trim();
        if ep.starts_with("http://") || ep.starts_with("https://") {
            return ep.to_string();
        }
        if let Some(scheme_end) = base_url.find("://") {
            let after_scheme = &base_url[scheme_end + 3..];
            let host_end = after_scheme
                .find('/')
                .map(|i| scheme_end + 3 + i)
                .unwrap_or(base_url.len());
            let origin = &base_url[..host_end];
            if ep.starts_with('/') {
                return format!("{origin}{ep}");
            }
            let dir_base = match base_url[host_end..].rfind('/') {
                Some(idx) => &base_url[..host_end + idx + 1],
                None => origin,
            };
            let sep = if dir_base.ends_with('/') { "" } else { "/" };
            return format!("{dir_base}{sep}{ep}");
        }
        ep.to_string()
    }

    fn looks_like_legacy_sse_url(url: &str) -> bool {
        let path_part = url.split('?').next().unwrap_or(url).trim_end_matches('/');
        path_part.to_ascii_lowercase().ends_with("/sse")
    }

    fn shutdown_legacy_sse(&mut self) {
        if let Some(h) = self.legacy_sse_task.take() {
            h.abort();
        }
        self.legacy_post_url = None;
    }

    async fn ensure_legacy_sse_connected(&mut self) -> Result<String, String> {
        if let Some(ep) = &self.legacy_post_url {
            if self
                .legacy_sse_task
                .as_ref()
                .map(|h| !h.is_finished())
                .unwrap_or(false)
            {
                return Ok(ep.clone());
            }
            self.shutdown_legacy_sse();
        }

        let mut req = shared_mcp_http_client()
            .get(&self.url)
            .header("Accept", "text/event-stream")
            .header("Cache-Control", "no-cache");
        for (k, v) in &self.headers {
            req = req.header(k, v);
        }
        let mut resp = tokio::time::timeout(std::time::Duration::from_secs(12), req.send())
            .await
            .map_err(|_| format!("MCP Legacy SSE connect timed out ({})", self.url))?
            .map_err(|e| format!("MCP Legacy SSE connect failed ({}): {e}", self.url))?;
        if !resp.status().is_success() {
            let st = resp.status();
            let txt = resp.text().await.unwrap_or_default();
            let short: String = txt.chars().take(240).collect();
            return Err(format!("MCP Legacy SSE HTTP {st}: {short}"));
        }

        let mut buf = String::new();
        let mut cur_event = String::new();
        let mut cur_data: Vec<String> = Vec::new();
        let mut resolved_ep: Option<String> = None;

        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
        while resolved_ep.is_none() {
            let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
            if rem.is_zero() {
                return Err("MCP Legacy SSE timed out waiting for 'endpoint' event".to_string());
            }
            let chunk_opt = tokio::time::timeout(rem, resp.chunk())
                .await
                .map_err(|_| "MCP Legacy SSE timed out waiting for 'endpoint' event".to_string())?
                .map_err(|e| format!("MCP Legacy SSE stream read error: {e}"))?;
            let Some(chunk) = chunk_opt else {
                return Err("MCP Legacy SSE stream closed before sending endpoint".to_string());
            };
            buf.push_str(&String::from_utf8_lossy(&chunk));
            while let Some(nl) = buf.find('\n') {
                let line = buf[..nl].trim_end_matches('\r').to_string();
                buf.drain(..=nl);
                if line.is_empty() {
                    if !cur_data.is_empty() {
                        let joined = cur_data.join("\n").trim().to_string();
                        cur_data.clear();
                        if cur_event.eq_ignore_ascii_case("endpoint")
                            || (cur_event.is_empty()
                                && (joined.starts_with('/')
                                    || joined.starts_with("http://")
                                    || joined.starts_with("https://")))
                        {
                            resolved_ep = Some(Self::resolve_endpoint_url(&self.url, &joined));
                            break;
                        }
                    }
                    cur_event.clear();
                } else if let Some(ev) = line.strip_prefix("event:") {
                    cur_event = ev.trim().to_string();
                } else if let Some(d) = line.strip_prefix("data:") {
                    cur_data.push(d.trim_start().to_string());
                }
            }
        }

        let post_url = resolved_ep.ok_or_else(|| "MCP Legacy SSE missing endpoint".to_string())?;
        let pending_ref = Arc::clone(&self.legacy_pending);
        let reader_handle = tokio::spawn(async move {
            let mut cur_data_bg: Vec<String> = Vec::new();
            let dispatch_frame = |lines: &mut Vec<String>, pending: &LegacyPendingMap| {
                if lines.is_empty() {
                    return None;
                }
                let joined = lines.join("\n");
                lines.clear();
                let trimmed = joined.trim();
                if trimmed.is_empty() || trimmed == "[DONE]" {
                    return None;
                }
                let val = serde_json::from_str::<Value>(trimmed).ok()?;
                let id_num = val
                    .get("id")
                    .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok())))?;
                let res = if let Some(err) = val.get("error") {
                    let msg = err
                        .get("message")
                        .and_then(|v| v.as_str())
                        .unwrap_or("MCP Legacy SSE error");
                    Err(format!("{msg} ({err})"))
                } else {
                    Ok(val.get("result").cloned().unwrap_or(Value::Null))
                };
                Some((id_num, res, Arc::clone(pending)))
            };

            loop {
                while let Some(nl) = buf.find('\n') {
                    let line = buf[..nl].trim_end_matches('\r').to_string();
                    buf.drain(..=nl);
                    if line.is_empty() {
                        if let Some((id_num, res, pend)) = dispatch_frame(&mut cur_data_bg, &pending_ref) {
                            let tx_opt = pend.lock().await.remove(&id_num);
                            if let Some(tx) = tx_opt {
                                let _ = tx.send(res);
                            }
                        }
                    } else if let Some(d) = line.strip_prefix("data:") {
                        cur_data_bg.push(d.trim_start().to_string());
                    }
                }
                match resp.chunk().await {
                    Ok(Some(chunk)) => buf.push_str(&String::from_utf8_lossy(&chunk)),
                    _ => break,
                }
            }
            // Fail any awaiting RPCs if the SSE stream closed unexpectedly
            let mut g = pending_ref.lock().await;
            for (_, tx) in g.drain() {
                let _ = tx.send(Err("MCP Legacy SSE stream closed unexpectedly".to_string()));
            }
        });

        self.legacy_post_url = Some(post_url.clone());
        self.legacy_sse_task = Some(reader_handle);
        Ok(post_url)
    }

    async fn rpc_call_legacy_sse(
        &mut self,
        req_id: u64,
        payload: &Value,
        timeout_sec: u64,
    ) -> Result<Value, String> {
        let post_url = self.ensure_legacy_sse_connected().await?;
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.legacy_pending.lock().await.insert(req_id, tx);

        let mut req = shared_mcp_http_client()
            .post(&post_url)
            .timeout(std::time::Duration::from_secs(timeout_sec))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream");
        for (k, v) in &self.headers {
            req = req.header(k, v);
        }

        let resp = match req.json(payload).send().await {
            Ok(r) => r,
            Err(e) => {
                self.legacy_pending.lock().await.remove(&req_id);
                return Err(format!("MCP Legacy SSE POST failed ({post_url}): {e}"));
            }
        };
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            self.legacy_pending.lock().await.remove(&req_id);
            let short: String = body.chars().take(280).collect();
            return Err(format!("MCP Legacy SSE POST HTTP {status}: {short}"));
        }
        // Some servers return the JSON-RPC result synchronously in HTTP 200 body
        let trimmed = body.trim();
        if trimmed.starts_with('{') {
            if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                if val.get("result").is_some() || val.get("error").is_some() {
                    self.legacy_pending.lock().await.remove(&req_id);
                    if let Some(err) = val.get("error") {
                        let msg = err
                            .get("message")
                            .and_then(|v| v.as_str())
                            .unwrap_or("MCP Legacy SSE error");
                        return Err(format!("{msg} ({err})"));
                    }
                    return Ok(val.get("result").cloned().unwrap_or(Value::Null));
                }
            }
        }
        // Otherwise await asynchronous response delivered on the open GET /sse stream
        match tokio::time::timeout(std::time::Duration::from_secs(timeout_sec), rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("MCP Legacy SSE response channel closed".to_string()),
            Err(_) => {
                self.legacy_pending.lock().await.remove(&req_id);
                Err(format!("MCP Legacy SSE call timed out after {timeout_sec}s"))
            }
        }
    }

    fn parse_sse_jsonrpc(body: &str, req_id: u64) -> Result<Value, String> {
        let mut data_lines: Vec<&str> = Vec::new();
        let mut fallback: Option<Value> = None;

        let flush_event =
            |lines: &mut Vec<&str>, fallback: &mut Option<Value>| -> Option<Result<Value, String>> {
                if lines.is_empty() {
                    return None;
                }
                let joined = lines.join("\n");
                lines.clear();
                let trimmed = joined.trim();
                if trimmed.is_empty() || trimmed == "[DONE]" {
                    return None;
                }
                let val: Value = serde_json::from_str(trimmed).ok()?;
                let id_matches = val
                    .get("id")
                    .map(|id_v| {
                        id_v.as_u64() == Some(req_id)
                            || id_v.as_str().and_then(|s| s.parse::<u64>().ok()) == Some(req_id)
                    })
                    .unwrap_or(false);
                if id_matches {
                    if let Some(err) = val.get("error") {
                        let msg = err
                            .get("message")
                            .and_then(|v| v.as_str())
                            .unwrap_or("MCP HTTP SSE error");
                        return Some(Err(format!("{msg} ({err})")));
                    }
                    return Some(Ok(val.get("result").cloned().unwrap_or(Value::Null)));
                }
                if val.get("result").is_some() || val.get("error").is_some() {
                    *fallback = Some(val);
                }
                None
            };

        for raw_line in body.lines() {
            let line = raw_line.trim_end_matches('\r');
            if line.is_empty() {
                if let Some(res) = flush_event(&mut data_lines, &mut fallback) {
                    return res;
                }
                continue;
            }
            if let Some(rest) = line.strip_prefix("data:") {
                data_lines.push(rest.trim_start());
            }
        }
        if let Some(res) = flush_event(&mut data_lines, &mut fallback) {
            return res;
        }
        if let Some(val) = fallback {
            if let Some(err) = val.get("error") {
                let msg = err
                    .get("message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("MCP HTTP SSE error");
                return Err(format!("{msg} ({err})"));
            }
            return Ok(val.get("result").cloned().unwrap_or(Value::Null));
        }
        Err("MCP Streamable HTTP SSE returned no JSON-RPC response frame".to_string())
    }

    async fn send_notification(&mut self, method: &str, params: Option<Value>) -> Result<(), String> {
        let notif = match params {
            Some(p) => json!({ "jsonrpc": "2.0", "method": method, "params": p }),
            None => json!({ "jsonrpc": "2.0", "method": method }),
        };
        let target_url = self.legacy_post_url.as_deref().unwrap_or(&self.url);
        let mut req = shared_mcp_http_client()
            .post(target_url)
            .timeout(std::time::Duration::from_secs(10))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream");
        if let Some(sid) = &self.session_id {
            req = req.header("Mcp-Session-Id", sid);
        }
        for (k, v) in &self.headers {
            req = req.header(k, v);
        }
        let _ = req.json(&notif).send().await;
        Ok(())
    }

    async fn rpc_call(
        &mut self,
        method: &str,
        params: Value,
        timeout_sec: u64,
    ) -> Result<Value, String> {
        let req_id = self.next_id;
        self.next_id = self.next_id.saturating_add(1);
        let payload = json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": method,
            "params": params
        });

        // Use Legacy HTTP+SSE transport directly when active or URL targets an `/sse` endpoint
        if self.legacy_post_url.is_some() || Self::looks_like_legacy_sse_url(&self.url) {
            return self.rpc_call_legacy_sse(req_id, &payload, timeout_sec).await;
        }

        let mut req = shared_mcp_http_client()
            .post(&self.url)
            .timeout(std::time::Duration::from_secs(timeout_sec))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream");
        if let Some(sid) = &self.session_id {
            req = req.header("Mcp-Session-Id", sid);
        }
        for (k, v) in &self.headers {
            req = req.header(k, v);
        }

        let resp = req
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("MCP HTTP request failed ({}): {e}", self.url))?;

        if let Some(sid) = resp
            .headers()
            .get("mcp-session-id")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            self.session_id = Some(sid.to_string());
        }

        let status = resp.status();
        // Automatic Legacy HTTP+SSE fallback when Streamable HTTP POST gets 404/405
        if status.as_u16() == 405 || (status.as_u16() == 404 && self.session_id.is_none()) {
            if let Ok(val) = self.rpc_call_legacy_sse(req_id, &payload, timeout_sec).await {
                return Ok(val);
            }
        }
        let content_type = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        let body = resp
            .text()
            .await
            .map_err(|e| format!("MCP HTTP read error: {e}"))?;

        if !status.is_success() {
            let short: String = body.chars().take(320).collect();
            return Err(format!("MCP HTTP {status}: {short}"));
        }

        if content_type.contains("text/event-stream")
            || body.trim_start().starts_with("event:")
            || body.trim_start().starts_with("data:")
        {
            return Self::parse_sse_jsonrpc(&body, req_id);
        }

        let val: Value = serde_json::from_str(&body)
            .map_err(|e| format!("MCP HTTP invalid JSON response: {e}"))?;
        if let Some(err) = val.get("error") {
            let msg = err
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("MCP HTTP error");
            return Err(format!("{msg} ({err})"));
        }
        Ok(val.get("result").cloned().unwrap_or(Value::Null))
    }
}

enum LiveMcpTransport {
    Stdio(StdioMcpProcess),
    Http(HttpMcpSession),
}

struct LiveMcpSession {
    transport: LiveMcpTransport,
    cached_tools: Vec<McpToolSpec>,
    server_instructions: Option<String>,
    config_sig: String,
    transport_kind: &'static str,
}

impl LiveMcpSession {
    async fn connect_and_handshake(
        server_name: &str,
        cfg: &McpServerConfig,
        workspace_root: &Path,
    ) -> Result<Self, String> {
        let work_dir = cfg
            .cwd
            .as_deref()
            .map(expand_env_vars)
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .unwrap_or_else(|| workspace_root.to_path_buf());
        let sig = format!(
            "{}|{}",
            work_dir.to_string_lossy(),
            serde_json::to_string(cfg).unwrap_or_default()
        );
        let transport_kind = cfg.transport_kind();
        let transport = if cfg.has_http_url() {
            LiveMcpTransport::Http(HttpMcpSession::new(cfg)?)
        } else {
            LiveMcpTransport::Stdio(
                StdioMcpProcess::spawn(server_name, cfg, workspace_root).await?,
            )
        };

        let mut sess = Self {
            transport,
            cached_tools: Vec::new(),
            server_instructions: None,
            config_sig: sig,
            transport_kind,
        };

        // 1. JSON-RPC 2.0 MCP initialize handshake
        let init_res = sess
            .rpc_call(
                "initialize",
                json!({
                    "protocolVersion": "2024-11-05",
                    "capabilities": {},
                    "clientInfo": {
                        "name": "reef",
                        "version": crate::APP_VERSION
                    }
                }),
                25,
            )
            .await
            .map_err(|e| format!("MCP '{server_name}' initialize failed: {e}"))?;

        sess.server_instructions = init_res
            .get("instructions")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        // 2. Send notifications/initialized
        let _ = sess
            .send_notification("notifications/initialized", None)
            .await;

        // 3. Fetch & cache ALL tools/list (supporting nextCursor pagination)
        let mut cursor: Option<String> = None;
        for _page in 0..20 {
            let params = match &cursor {
                Some(c) => json!({ "cursor": c }),
                None => json!({}),
            };
            let Ok(res) = sess.rpc_call("tools/list", params, 20).await else {
                break;
            };
            if let Some(arr) = res.get("tools").and_then(|v| v.as_array()) {
                for t in arr {
                    let Some(name) = t.get("name").and_then(|v| v.as_str()) else {
                        continue;
                    };
                    let description = t
                        .get("description")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let input_schema = t
                        .get("inputSchema")
                        .cloned()
                        .unwrap_or_else(|| json!({"type": "object"}));
                    sess.cached_tools.push(McpToolSpec {
                        name: name.to_string(),
                        description,
                        input_schema,
                    });
                }
            }
            cursor = res
                .get("nextCursor")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            if cursor.is_none() {
                break;
            }
        }

        // Persist disk schema cache so Layer-1 `<mcp_servers>` and `mcp_search_tools` are < 1 ms
        write_disk_mcp_cache(
            workspace_root,
            &DiskMcpServerCache {
                server: server_name.to_string(),
                transport: transport_kind.to_string(),
                instructions: sess.server_instructions.clone(),
                updated_at: chrono::Utc::now().to_rfc3339(),
                tools: sess.cached_tools.clone(),
            },
        );

        Ok(sess)
    }

    async fn send_notification(&mut self, method: &str, params: Option<Value>) -> Result<(), String> {
        match &mut self.transport {
            LiveMcpTransport::Stdio(p) => p.send_notification(method, params).await,
            LiveMcpTransport::Http(h) => h.send_notification(method, params).await,
        }
    }

    async fn rpc_call(
        &mut self,
        method: &str,
        params: Value,
        timeout_sec: u64,
    ) -> Result<Value, String> {
        match &mut self.transport {
            LiveMcpTransport::Stdio(p) => p.rpc_call(method, params, timeout_sec).await,
            LiveMcpTransport::Http(h) => h.rpc_call(method, params, timeout_sec).await,
        }
    }

    fn is_alive(&mut self) -> bool {
        match &mut self.transport {
            LiveMcpTransport::Stdio(p) => p.is_alive(),
            LiveMcpTransport::Http(_) => true,
        }
    }

    async fn terminate(&mut self) {
        match &mut self.transport {
            LiveMcpTransport::Stdio(p) => p.terminate().await,
            LiveMcpTransport::Http(h) => h.shutdown_legacy_sse(),
        }
    }
}

pub struct McpClientHub {
    sessions: Mutex<HashMap<String, Arc<Mutex<LiveMcpSession>>>>,
}

impl McpClientHub {
    fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    fn session_key(workspace_root: &Path, server_name: &str) -> String {
        let canon = std::fs::canonicalize(workspace_root)
            .unwrap_or_else(|_| workspace_root.to_path_buf());
        format!("{}::{}", canon.to_string_lossy(), server_name)
    }

    async fn get_or_spawn(
        &self,
        server_name: &str,
        cfg: &McpServerConfig,
        workspace_root: &Path,
    ) -> Result<Arc<Mutex<LiveMcpSession>>, String> {
        let work_dir = cfg
            .cwd
            .as_deref()
            .map(expand_env_vars)
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .unwrap_or_else(|| workspace_root.to_path_buf());
        let sig = format!(
            "{}|{}",
            work_dir.to_string_lossy(),
            serde_json::to_string(cfg).unwrap_or_default()
        );
        let key = Self::session_key(workspace_root, server_name);
        let existing = {
            let guard = self.sessions.lock().await;
            guard.get(&key).cloned()
        };
        if let Some(sess_arc) = existing {
            let mut proc = sess_arc.lock().await;
            if proc.config_sig == sig && proc.is_alive() {
                drop(proc);
                return Ok(sess_arc);
            }
            proc.terminate().await;
        }
        let fresh = LiveMcpSession::connect_and_handshake(server_name, cfg, workspace_root).await?;
        let arc = Arc::new(Mutex::new(fresh));
        let mut guard = self.sessions.lock().await;
        guard.insert(key, Arc::clone(&arc));
        Ok(arc)
    }

    pub async fn invalidate_session(&self, workspace_root: &Path, server_name: &str) {
        let key = Self::session_key(workspace_root, server_name);
        let removed = {
            let mut guard = self.sessions.lock().await;
            guard.remove(&key)
        };
        if let Some(sess) = removed {
            let mut proc = sess.lock().await;
            proc.terminate().await;
        }
    }

    async fn get_tools_for_server(
        &self,
        workspace_root: &Path,
        server_name: &str,
        cfg: &McpServerConfig,
    ) -> Result<Vec<McpToolSpec>, String> {
        // 1. Check live session first
        let key = Self::session_key(workspace_root, server_name);
        let existing = {
            let guard = self.sessions.lock().await;
            guard.get(&key).cloned()
        };
        if let Some(sess_arc) = existing {
            let proc = sess_arc.lock().await;
            if !proc.cached_tools.is_empty() {
                return Ok(proc.cached_tools.clone());
            }
        }
        // 2. Check disk cache (< 1 ms, no cold spawn!)
        if let Some(disk) = read_disk_mcp_cache(workspace_root, server_name) {
            if !disk.tools.is_empty() {
                return Ok(disk.tools);
            }
        }
        // 3. Cold-connect and populate cache
        let sess = self.get_or_spawn(server_name, cfg, workspace_root).await?;
        let proc = sess.lock().await;
        Ok(proc.cached_tools.clone())
    }

    pub async fn list_tools_formatted(
        &self,
        workspace_root: &Path,
        server_filter: Option<&str>,
    ) -> String {
        let servers = load_configured_servers(workspace_root);
        if servers.is_empty() {
            let cfg_path = ensure_default_mcp_config_file();
            return format!(
                "\n--- MCP_LIST: 0 external MCP servers configured (add servers to '{}' or '<workspace>/.reefmcp.json') ---\n",
                cfg_path.display()
            );
        }

        let filtered: Vec<(String, McpServerConfig)> = servers
            .into_iter()
            .filter(|(name, _)| match server_filter {
                Some(f) if !f.trim().is_empty() => name.eq_ignore_ascii_case(f.trim()),
                _ => true,
            })
            .collect();

        let mut futs = Vec::with_capacity(filtered.len());
        for (name, cfg) in filtered {
            let ws = workspace_root.to_path_buf();
            futs.push(async move {
                let mut block = String::new();
                match self.get_or_spawn(&name, &cfg, &ws).await {
                    Ok(sess) => {
                        let proc = sess.lock().await;
                        let total = proc.cached_tools.len();
                        block.push_str(&format!(
                            "[server: {name}] ({total} tool(s), transport={})\n",
                            proc.transport_kind
                        ));
                        let compact_mode = total > 60;
                        if compact_mode {
                            block.push_str(
                                "  (Large catalog — showing all tool names; call `mcp_search_tools(query, server)` or `mcp_describe_tool(server, tool)` for full inputSchema)\n",
                            );
                        }
                        for t in &proc.cached_tools {
                            let params = format_param_signature(&t.input_schema);
                            if compact_mode {
                                block.push_str(&format!("  - {}({params})\n", t.name));
                            } else {
                                let desc: String = t.description.chars().take(120).collect();
                                block.push_str(&format!("  - {}({params}) : {desc}\n", t.name));
                            }
                        }
                    }
                    Err(e) => {
                        block.push_str(&format!("[server: {name}] ERROR: {e}\n"));
                    }
                }
                block
            });
        }

        let mut out = String::from("\n--- MCP_LIST ---\n");
        let blocks = futures_util_join_all(futs).await;
        for b in blocks {
            out.push_str(&b);
        }
        out
    }

    pub async fn search_tools_formatted(
        &self,
        workspace_root: &Path,
        query: &str,
        server_filter: Option<&str>,
        limit: usize,
    ) -> String {
        let servers = load_configured_servers(workspace_root);
        if servers.is_empty() {
            return "\n--- MCP_SEARCH_TOOLS: 0 external MCP servers configured ---\n".to_string();
        }
        let tokens = tokenize_identifier_words(query);
        let q_low = query.trim().to_ascii_lowercase();
        let cap = limit.clamp(1, 50);

        let mut catalog: Vec<(String, McpToolSpec)> = Vec::new();
        let mut errors: Vec<String> = Vec::new();

        for (name, cfg) in &servers {
            if let Some(f) = server_filter.filter(|s| !s.trim().is_empty()) {
                if !name.eq_ignore_ascii_case(f.trim()) {
                    continue;
                }
            }
            match self.get_tools_for_server(workspace_root, name, cfg).await {
                Ok(tools) => {
                    for tool in tools {
                        catalog.push((name.clone(), tool));
                    }
                }
                Err(e) => errors.push(format!("[{name}] {e}")),
            }
        }

        // Compute BM25 IDF weights across the active catalog so rare domain tokens rank highest.
        let total_docs = catalog.len().max(1) as f64;
        let mut df: HashMap<String, usize> = HashMap::new();
        let mut doc_terms: Vec<(Vec<String>, Vec<String>, Vec<String>)> =
            Vec::with_capacity(catalog.len());
        let mut total_doc_len = 0usize;

        for (_, tool) in &catalog {
            let name_terms = tokenize_identifier_words(&tool.name);
            let prop_terms: Vec<String> = tool
                .input_schema
                .get("properties")
                .and_then(|v| v.as_object())
                .map(|m| {
                    m.keys()
                        .flat_map(|k| tokenize_identifier_words(k))
                        .collect()
                })
                .unwrap_or_default();
            let desc_terms = tokenize_identifier_words(&tool.description);
            total_doc_len += name_terms.len() + prop_terms.len() + desc_terms.len();

            let mut seen_doc: HashSet<String> = HashSet::new();
            for t in name_terms
                .iter()
                .chain(prop_terms.iter())
                .chain(desc_terms.iter())
            {
                if seen_doc.insert(t.clone()) {
                    *df.entry(t.clone()).or_insert(0) += 1;
                }
            }
            doc_terms.push((name_terms, prop_terms, desc_terms));
        }
        let avg_dl = (total_doc_len as f64 / total_docs).max(1.0);

        let mut scored: Vec<(f64, String, McpToolSpec)> = Vec::new();
        for ((srv, tool), (name_terms, prop_terms, desc_terms)) in
            catalog.into_iter().zip(doc_terms.into_iter())
        {
            let score = score_tool_match_bm25(
                &tool,
                &q_low,
                &tokens,
                &name_terms,
                &prop_terms,
                &desc_terms,
                &df,
                total_docs,
                avg_dl,
            );
            if score > 0.0 || tokens.is_empty() {
                scored.push((score, srv, tool));
            }
        }

        scored.sort_by(|a, b| {
            b.0.partial_cmp(&a.0)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.2.name.cmp(&b.2.name))
        });
        let total_matches = scored.len();
        let mut out = format!(
            "\n--- MCP_SEARCH_TOOLS query=\"{}\" ({} match(es), showing up to {cap}) ---\n",
            query.trim(),
            total_matches
        );
        for (idx, (_, srv, t)) in scored.into_iter().take(cap).enumerate() {
            let sig = if idx < 8 {
                format_inline_typed_signature(&t.input_schema, 0)
            } else {
                format_param_signature(&t.input_schema)
            };
            let desc: String = t.description.chars().take(130).collect();
            out.push_str(&format!("- {srv}.{}({sig}) : {desc}\n", t.name));
        }
        if total_matches > 0 {
            out.push_str(
                "Tip: call directly via `mcp_call(server, tool, arguments={...})` or `mcp_call_batch(calls=[...])`. Only call `mcp_describe_tool` if a nested object is marked `{...}`.\n",
            );
        }
        for e in errors {
            out.push_str(&format!("WARN: {e}\n"));
        }
        out
    }

    pub async fn describe_tool_formatted(
        &self,
        workspace_root: &Path,
        server: &str,
        tool_name: &str,
    ) -> String {
        let servers = load_configured_servers(workspace_root);
        let Some((real_srv, cfg)) = servers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(server.trim()))
        else {
            let avail: Vec<&String> = servers.keys().collect();
            return format!(
                "\n--- MCP_DESCRIBE_TOOL {server}.{tool_name} ERROR: unknown server (available: {:?}) ---\n",
                avail
            );
        };
        let tools = match self.get_tools_for_server(workspace_root, real_srv, cfg).await {
            Ok(t) => t,
            Err(e) => {
                return format!("\n--- MCP_DESCRIBE_TOOL {real_srv}.{tool_name} ERROR: {e} ---\n")
            }
        };
        if let Some(spec) = tools
            .iter()
            .find(|t| t.name.eq_ignore_ascii_case(tool_name.trim()))
        {
            let schema_pretty = serde_json::to_string_pretty(&spec.input_schema)
                .unwrap_or_else(|_| spec.input_schema.to_string());
            return format!(
                "\n--- MCP_DESCRIBE_TOOL {real_srv}.{} ---\nDescription: {}\ninputSchema:\n{}\n",
                spec.name, spec.description, schema_pretty
            );
        }
        format!(
            "\n--- MCP_DESCRIBE_TOOL {real_srv}.{tool_name} NOT FOUND (total {} tool(s); use mcp_search_tools) ---\n",
            tools.len()
        )
    }

    pub async fn call_tool_formatted_with_media(
        &self,
        workspace_root: &Path,
        server: &str,
        tool: &str,
        args_json: &str,
    ) -> (String, Vec<(String, PathBuf)>) {
        let servers = load_configured_servers(workspace_root);
        let Some((real_srv, cfg)) = servers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(server.trim()))
        else {
            let avail: Vec<String> = servers.keys().cloned().collect();
            return (
                format!(
                    "\n--- MCP_CALL {server}.{tool} ERROR: unknown MCP server '{server}' (available: {:?}) ---\n",
                    avail
                ),
                Vec::new(),
            );
        };
        let clean_json = crate::crud::strip_markdown_autolinks(args_json.trim());
        let args_val: Value = if clean_json.is_empty() {
            json!({})
        } else {
            match serde_json::from_str(&clean_json) {
                Ok(v) => v,
                Err(e) => {
                    return (
                        format!(
                            "\n--- MCP_CALL {real_srv}.{tool} ERROR: invalid JSON arguments: {e} ---\n"
                        ),
                        Vec::new(),
                    );
                }
            }
        };

        let timeout_sec = cfg.effective_timeout_sec();
        let mut last_err = String::new();
        for attempt in 0..2 {
            let sess = match self.get_or_spawn(real_srv, cfg, workspace_root).await {
                Ok(s) => s,
                Err(e) => {
                    return (
                        format!("\n--- MCP_CALL {real_srv}.{tool} ERROR: {e} ---\n"),
                        Vec::new(),
                    )
                }
            };

            let (res, cached_schema) = {
                let mut proc = sess.lock().await;
                let schema_opt = proc
                    .cached_tools
                    .iter()
                    .find(|t| t.name.eq_ignore_ascii_case(tool.trim()))
                    .map(|t| t.input_schema.clone());
                let r = proc
                    .rpc_call(
                        "tools/call",
                        json!({ "name": tool, "arguments": args_val }),
                        timeout_sec,
                    )
                    .await;
                (r, schema_opt)
            };

            match res {
                Ok(val) => {
                    let is_tool_err = val
                        .get("isError")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    let (mut text, media) =
                        format_mcp_content_with_media(workspace_root, real_srv, tool, &val);
                    if is_tool_err {
                        if let Some(schema) = cached_schema {
                            let schema_hint = serde_json::to_string(&schema)
                                .unwrap_or_else(|_| schema.to_string());
                            let clipped: String = schema_hint.chars().take(1200).collect();
                            text.push_str(&format!(
                                "\n[AUTO-SCHEMA HINT for {real_srv}.{tool}]:\n{clipped}"
                            ));
                        }
                    }
                    let formatted = spill_or_format_mcp_output(workspace_root, real_srv, tool, &text);
                    return (
                        format!("\n--- MCP_CALL {real_srv}.{tool} ---\n{formatted}\n"),
                        media,
                    );
                }
                Err(e) => {
                    last_err = e.clone();
                    let low = e.to_ascii_lowercase();
                    let is_broken = low.contains("closed stdout")
                        || low.contains("write error")
                        || low.contains("flush error")
                        || low.contains("broken pipe")
                        || low.contains("connection reset")
                        || low.contains("unexpected eof")
                        || low.contains("http 404")
                        || low.contains("http 410")
                        || low.contains("session expired");
                    if attempt == 0 && is_broken {
                        self.invalidate_session(workspace_root, real_srv).await;
                        continue;
                    }
                    let is_param_err = low.contains("-32602")
                        || low.contains("invalid param")
                        || low.contains("missing")
                        || low.contains("required")
                        || low.contains("schema")
                        || low.contains("unknown argument");
                    if is_param_err {
                        if let Some(schema) = cached_schema {
                            let schema_hint = serde_json::to_string(&schema)
                                .unwrap_or_else(|_| schema.to_string());
                            let clipped: String = schema_hint.chars().take(1200).collect();
                            last_err.push_str(&format!(
                                "\n[AUTO-SCHEMA HINT for {real_srv}.{tool}]:\n{clipped}"
                            ));
                        }
                    }
                    break;
                }
            }
        }
        (
            format!("\n--- MCP_CALL {real_srv}.{tool} ERROR: {last_err} ---\n"),
            Vec::new(),
        )
    }

    /// Executes up to 8 external MCP tool calls concurrently in a single agent turn.
    pub async fn call_tools_batch_formatted_with_media(
        &self,
        workspace_root: &Path,
        calls: &[(String, String, String)],
    ) -> (String, Vec<(String, PathBuf)>) {
        if calls.is_empty() {
            return (
                "\n--- MCP_CALL_BATCH: 0 calls provided ---\n".to_string(),
                Vec::new(),
            );
        }
        let capped = &calls[..calls.len().min(8)];
        let mut futs = Vec::with_capacity(capped.len());
        for (srv, tool, args_json) in capped {
            let ws = workspace_root.to_path_buf();
            let s = srv.clone();
            let t = tool.clone();
            let a = args_json.clone();
            futs.push(async move {
                self.call_tool_formatted_with_media(&ws, &s, &t, &a).await
            });
        }
        let results = futures_util_join_all(futs).await;
        let mut out = format!("\n--- MCP_CALL_BATCH ({} call(s)) ---\n", results.len());
        let mut all_media = Vec::new();
        for (txt, media) in results {
            out.push_str(&txt);
            all_media.extend(media);
        }
        (out, all_media)
    }

    /// Non-blocking background schema pre-warm for configured external MCP servers that lack a disk cache.
    pub fn prewarm_enabled_servers(workspace_root: PathBuf) {
        let servers = load_configured_servers(&workspace_root);
        if servers.is_empty() {
            return;
        }
        tokio::spawn(async move {
            let hub = global_mcp_hub();
            for (name, cfg) in servers {
                if cfg.disabled {
                    continue;
                }
                if read_disk_mcp_cache(&workspace_root, &name)
                    .map(|c| !c.tools.is_empty())
                    .unwrap_or(false)
                {
                    continue;
                }
                let _ = tokio::time::timeout(
                    std::time::Duration::from_secs(12),
                    hub.get_or_spawn(&name, &cfg, &workspace_root),
                )
                .await;
            }
        });
    }

    pub async fn call_tool_formatted(
        &self,
        workspace_root: &Path,
        server: &str,
        tool: &str,
        args_json: &str,
    ) -> String {
        self.call_tool_formatted_with_media(workspace_root, server, tool, args_json)
            .await
            .0
    }

    pub async fn list_resources_formatted(
        &self,
        workspace_root: &Path,
        server_filter: Option<&str>,
    ) -> String {
        let servers = load_configured_servers(workspace_root);
        if servers.is_empty() {
            return "\n--- MCP_LIST_RESOURCES: 0 external MCP servers configured ---\n".to_string();
        }
        let mut out = String::from("\n--- MCP_LIST_RESOURCES ---\n");
        for (name, cfg) in &servers {
            if let Some(f) = server_filter.filter(|s| !s.trim().is_empty()) {
                if !name.eq_ignore_ascii_case(f.trim()) {
                    continue;
                }
            }
            match self.get_or_spawn(name, cfg, workspace_root).await {
                Ok(sess) => {
                    let mut proc = sess.lock().await;
                    match proc.rpc_call("resources/list", json!({}), 20).await {
                        Ok(val) => {
                            let arr = val
                                .get("resources")
                                .and_then(|v| v.as_array())
                                .cloned()
                                .unwrap_or_default();
                            out.push_str(&format!("[server: {name}] ({} resource(s))\n", arr.len()));
                            for r in arr.iter().take(60) {
                                let uri = r.get("uri").and_then(|v| v.as_str()).unwrap_or("");
                                let rname = r.get("name").and_then(|v| v.as_str()).unwrap_or("");
                                let desc = r
                                    .get("description")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("");
                                out.push_str(&format!("  - {uri} ({rname}) {desc}\n"));
                            }
                        }
                        Err(e) => out.push_str(&format!("[server: {name}] ERROR: {e}\n")),
                    }
                }
                Err(e) => out.push_str(&format!("[server: {name}] ERROR: {e}\n")),
            }
        }
        out
    }

    pub async fn read_resource_formatted(
        &self,
        workspace_root: &Path,
        server: &str,
        uri: &str,
    ) -> String {
        let servers = load_configured_servers(workspace_root);
        let Some((real_srv, cfg)) = servers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(server.trim()))
        else {
            return format!(
                "\n--- MCP_READ_RESOURCE {server} ERROR: unknown MCP server '{server}' ---\n"
            );
        };
        let clean_uri = crate::crud::strip_markdown_autolinks(uri.trim());
        let mut last_err = String::new();
        for attempt in 0..2 {
            let sess = match self.get_or_spawn(real_srv, cfg, workspace_root).await {
                Ok(s) => s,
                Err(e) => return format!("\n--- MCP_READ_RESOURCE {real_srv} ERROR: {e} ---\n"),
            };
            let res = {
                let mut proc = sess.lock().await;
                proc.rpc_call("resources/read", json!({ "uri": clean_uri }), 30)
                    .await
            };
            match res {
                Ok(val) => {
                    let (text, _) =
                        format_mcp_content_with_media(workspace_root, real_srv, "resource", &val);
                    let compact = crate::crud::compress_cmd_output(&text, 3000, 6000);
                    return format!(
                        "\n--- MCP_READ_RESOURCE {real_srv} '{clean_uri}' ---\n{compact}\n"
                    );
                }
                Err(e) => {
                    last_err = e.clone();
                    let is_broken = e.contains("closed stdout")
                        || e.contains("write error")
                        || e.contains("flush error");
                    if attempt == 0 && is_broken {
                        self.invalidate_session(workspace_root, real_srv).await;
                        continue;
                    }
                    break;
                }
            }
        }
        format!("\n--- MCP_READ_RESOURCE {real_srv} '{clean_uri}' ERROR: {last_err} ---\n")
    }

    pub async fn list_prompts_formatted(
        &self,
        workspace_root: &Path,
        server_filter: Option<&str>,
    ) -> String {
        let servers = load_configured_servers(workspace_root);
        if servers.is_empty() {
            return "\n--- MCP_LIST_PROMPTS: 0 external MCP servers configured ---\n".to_string();
        }
        let mut out = String::from("\n--- MCP_LIST_PROMPTS ---\n");
        for (name, cfg) in &servers {
            if let Some(f) = server_filter.filter(|s| !s.trim().is_empty()) {
                if !name.eq_ignore_ascii_case(f.trim()) {
                    continue;
                }
            }
            match self.get_or_spawn(name, cfg, workspace_root).await {
                Ok(sess) => {
                    let mut proc = sess.lock().await;
                    match proc.rpc_call("prompts/list", json!({}), 20).await {
                        Ok(val) => {
                            let arr = val
                                .get("prompts")
                                .and_then(|v| v.as_array())
                                .cloned()
                                .unwrap_or_default();
                            out.push_str(&format!("[server: {name}] ({} prompt(s))\n", arr.len()));
                            for p in arr.iter().take(60) {
                                let pname = p.get("name").and_then(|v| v.as_str()).unwrap_or("");
                                let desc = p
                                    .get("description")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("");
                                out.push_str(&format!("  - {pname} : {desc}\n"));
                            }
                        }
                        Err(e) => out.push_str(&format!("[server: {name}] ERROR: {e}\n")),
                    }
                }
                Err(e) => out.push_str(&format!("[server: {name}] ERROR: {e}\n")),
            }
        }
        out
    }

    pub async fn get_prompt_formatted(
        &self,
        workspace_root: &Path,
        server: &str,
        prompt_name: &str,
        args_json: &str,
    ) -> String {
        let servers = load_configured_servers(workspace_root);
        let Some((real_srv, cfg)) = servers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(server.trim()))
        else {
            return format!(
                "\n--- MCP_GET_PROMPT {server}.{prompt_name} ERROR: unknown MCP server '{server}' ---\n"
            );
        };
        let clean_json = crate::crud::strip_markdown_autolinks(args_json.trim());
        let args_val: Value = if clean_json.is_empty() {
            json!({})
        } else {
            serde_json::from_str(&clean_json).unwrap_or_else(|_| json!({}))
        };
        let sess = match self.get_or_spawn(real_srv, cfg, workspace_root).await {
            Ok(s) => s,
            Err(e) => {
                return format!("\n--- MCP_GET_PROMPT {real_srv}.{prompt_name} ERROR: {e} ---\n")
            }
        };
        let res = {
            let mut proc = sess.lock().await;
            proc.rpc_call(
                "prompts/get",
                json!({ "name": prompt_name, "arguments": args_val }),
                30,
            )
            .await
        };
        match res {
            Ok(val) => {
                let pretty = serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string());
                let compact = crate::crud::compress_cmd_output(&pretty, 3000, 6000);
                format!("\n--- MCP_GET_PROMPT {real_srv}.{prompt_name} ---\n{compact}\n")
            }
            Err(e) => format!("\n--- MCP_GET_PROMPT {real_srv}.{prompt_name} ERROR: {e} ---\n"),
        }
    }

    /// MCP Health Monitor: reports configured servers, alive/dead status, handshake latency, transport, and cached tool count.
    pub async fn health_report_formatted(
        &self,
        workspace_root: &Path,
        server_filter: Option<&str>,
    ) -> String {
        let servers = load_configured_servers(workspace_root);
        if servers.is_empty() {
            return "\n--- MCP_HEALTH: no external MCP servers configured ---\n".to_string();
        }
        let mut lines = Vec::new();
        for (name, cfg) in &servers {
            if let Some(f) = server_filter {
                let fl = f.trim();
                if !fl.is_empty() && !name.eq_ignore_ascii_case(fl) {
                    continue;
                }
            }
            let t0 = std::time::Instant::now();
            match self.get_or_spawn(name, cfg, workspace_root).await {
                Ok(sess) => {
                    let proc = sess.lock().await;
                    let ms = t0.elapsed().as_millis();
                    let tools = proc.cached_tools.len();
                    let target = if cfg.has_http_url() {
                        format!("url=`{}`", cfg.url.as_deref().unwrap_or(""))
                    } else {
                        format!("cmd=`{}`", cfg.command)
                    };
                    lines.push(format!(
                        "- {name}: ALIVE ({ms}ms, {tools} cached tool(s), transport={}, {target})",
                        proc.transport_kind
                    ));
                }
                Err(e) => {
                    let ms = t0.elapsed().as_millis();
                    lines.push(format!("- {name}: DEAD ({ms}ms) — {e}"));
                }
            }
        }
        if lines.is_empty() {
            return format!(
                "\n--- MCP_HEALTH: server '{}' not found ---\n",
                server_filter.unwrap_or("")
            );
        }
        format!(
            "\n--- MCP_HEALTH ({} server(s)) ---\n{}\n",
            lines.len(),
            lines.join("\n")
        )
    }

    /// Snapshot of all currently LIVE connected MCP server sessions for this workspace (zero spawning).
    pub async fn connected_servers_snapshot(&self, workspace_root: &Path) -> BTreeMap<String, Value> {
        let canon = std::fs::canonicalize(workspace_root)
            .unwrap_or_else(|_| workspace_root.to_path_buf());
        let prefix = format!("{}::", canon.to_string_lossy());
        let pairs: Vec<(String, Arc<Mutex<LiveMcpSession>>)> = {
            let guard = self.sessions.lock().await;
            guard
                .iter()
                .filter_map(|(k, v)| {
                    k.strip_prefix(&prefix)
                        .map(|srv| (srv.to_string(), Arc::clone(v)))
                })
                .collect()
        };
        let mut out = BTreeMap::new();
        for (srv, sess) in pairs {
            let mut proc = sess.lock().await;
            if proc.is_alive() {
                let tools: Vec<String> = proc.cached_tools.iter().map(|t| t.name.clone()).collect();
                out.insert(
                    srv,
                    json!({
                        "alive": true,
                        "transport": proc.transport_kind,
                        "tool_count": tools.len(),
                        "tools": tools,
                    }),
                );
            }
        }
        out
    }

    /// Structured live health check for UI MCP Hub Test buttons (`mcp_hub_health`).
    pub async fn health_report_structured(
        &self,
        workspace_root: &Path,
        server_filter: Option<&str>,
    ) -> Vec<Value> {
        let servers = load_configured_servers(workspace_root);
        let mut out = Vec::new();
        for (name, cfg) in &servers {
            if let Some(f) = server_filter {
                let fl = f.trim();
                if !fl.is_empty() && !name.eq_ignore_ascii_case(fl) {
                    continue;
                }
            }
            let t0 = std::time::Instant::now();
            match self.get_or_spawn(name, cfg, workspace_root).await {
                Ok(sess) => {
                    let proc = sess.lock().await;
                    let tool_names: Vec<String> = proc.cached_tools.iter().map(|t| t.name.clone()).collect();
                    out.push(json!({
                        "server": name,
                        "alive": true,
                        "latency_ms": t0.elapsed().as_millis() as u64,
                        "tool_count": tool_names.len(),
                        "tools": tool_names,
                        "transport": proc.transport_kind,
                        "error": Value::Null,
                    }));
                }
                Err(e) => {
                    out.push(json!({
                        "server": name,
                        "alive": false,
                        "latency_ms": t0.elapsed().as_millis() as u64,
                        "tool_count": 0,
                        "tools": [],
                        "transport": cfg.transport_kind(),
                        "error": e,
                    }));
                }
            }
        }
        out
    }

    pub async fn reconnect_formatted(
        &self,
        workspace_root: &Path,
        server_filter: Option<&str>,
    ) -> String {
        let servers = load_configured_servers(workspace_root);
        if servers.is_empty() {
            return "\n--- MCP_RECONNECT: no external MCP servers configured ---\n".to_string();
        }
        let mut lines = Vec::new();
        for (name, cfg) in &servers {
            if let Some(f) = server_filter {
                let fl = f.trim();
                if !fl.is_empty()
                    && !fl.eq_ignore_ascii_case("all")
                    && !name.eq_ignore_ascii_case(fl)
                {
                    continue;
                }
            }
            self.invalidate_session(workspace_root, name).await;
            let t0 = std::time::Instant::now();
            match self.get_or_spawn(name, cfg, workspace_root).await {
                Ok(sess) => {
                    let proc = sess.lock().await;
                    let ms = t0.elapsed().as_millis();
                    lines.push(format!(
                        "- {name}: RECONNECTED ({ms}ms, {} tool(s), transport={})",
                        proc.cached_tools.len(),
                        proc.transport_kind
                    ));
                }
                Err(e) => {
                    lines.push(format!("- {name}: RECONNECT FAILED — {e}"));
                }
            }
        }
        if lines.is_empty() {
            return format!(
                "\n--- MCP_RECONNECT: server '{}' not found ---\n",
                server_filter.unwrap_or("")
            );
        }
        format!("\n--- MCP_RECONNECT ---\n{}\n", lines.join("\n"))
    }

    pub async fn shutdown_all(&self) -> usize {
        let mut guard = self.sessions.lock().await;
        let drained: Vec<(String, Arc<Mutex<LiveMcpSession>>)> = guard.drain().collect();
        drop(guard);
        let n = drained.len();
        for (_, sess) in drained {
            let mut proc = sess.lock().await;
            proc.terminate().await;
        }
        n
    }
}

/// Splits `CamelCase`, `snake_case`, `kebab-case`, and prose into lowercase searchable tokens.
pub fn tokenize_identifier_words(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = raw.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        if c.is_ascii_alphanumeric() {
            let prev = if i > 0 { Some(chars[i - 1]) } else { None };
            let next = chars.get(i + 1).copied();
            let camel_split = c.is_ascii_uppercase()
                && prev.map(|p| p.is_ascii_lowercase() || p.is_ascii_digit()).unwrap_or(false);
            let acronym_split = c.is_ascii_uppercase()
                && prev.map(|p| p.is_ascii_uppercase()).unwrap_or(false)
                && next.map(|n| n.is_ascii_lowercase()).unwrap_or(false);
            if (camel_split || acronym_split) && !cur.is_empty() {
                out.push(cur.to_ascii_lowercase());
                cur.clear();
            }
            cur.push(c);
        } else if !cur.is_empty() {
            out.push(cur.to_ascii_lowercase());
            cur.clear();
        }
    }
    if !cur.is_empty() {
        out.push(cur.to_ascii_lowercase());
    }
    out
}

/// Formats a compact TypeScript-style inline typed parameter signature from JSON Schema
/// so the LLM can invoke external MCP tools directly without a separate `mcp_describe_tool` turn.
fn format_inline_typed_signature(input_schema: &Value, depth: u8) -> String {
    if depth >= 2 {
        return "{...}".to_string();
    }
    let required_set: HashSet<&str> = input_schema
        .get("required")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    let Some(props) = input_schema.get("properties").and_then(|v| v.as_object()) else {
        return String::new();
    };
    let mut keys: Vec<&String> = props.keys().collect();
    // Show required parameters first for readability & truncation safety.
    keys.sort_by(|a, b| {
        let ra = required_set.contains(a.as_str());
        let rb = required_set.contains(b.as_str());
        rb.cmp(&ra).then_with(|| a.cmp(b))
    });
    let mut parts: Vec<String> = Vec::with_capacity(keys.len().min(12));
    for k in keys.iter().take(12) {
        let schema = &props[*k];
        let opt = if required_set.contains(k.as_str()) {
            ""
        } else {
            "?"
        };
        let ty = format_schema_type_compact(schema, depth + 1);
        parts.push(format!("{k}{opt}: {ty}"));
    }
    if keys.len() > 12 {
        parts.push(format!("... +{} more", keys.len() - 12));
    }
    parts.join(", ")
}

fn format_schema_type_compact(schema: &Value, depth: u8) -> String {
    if let Some(en) = schema.get("enum").and_then(|v| v.as_array()) {
        let vals: Vec<String> = en
            .iter()
            .take(5)
            .map(|v| match v.as_str() {
                Some(s) => format!("'{s}'"),
                None => v.to_string(),
            })
            .collect();
        if !vals.is_empty() {
            let suffix = if en.len() > 5 { "|..." } else { "" };
            return format!("{}{suffix}", vals.join("|"));
        }
    }
    let ty = schema
        .get("type")
        .and_then(|v| v.as_str())
        .or_else(|| {
            schema
                .get("type")
                .and_then(|v| v.as_array())
                .and_then(|a| a.iter().filter_map(|x| x.as_str()).find(|s| *s != "null"))
        })
        .unwrap_or("any");
    match ty {
        "array" => {
            if depth >= 2 {
                "array".to_string()
            } else if let Some(items) = schema.get("items") {
                format!("{}[]", format_schema_type_compact(items, depth + 1))
            } else {
                "any[]".to_string()
            }
        }
        "object" => {
            if depth >= 2 {
                "{...}".to_string()
            } else if let Some(sub) = schema.get("properties").and_then(|v| v.as_object()) {
                if sub.is_empty() {
                    "object".to_string()
                } else {
                    let sub_keys: Vec<&str> = sub.keys().take(4).map(String::as_str).collect();
                    let tail = if sub.len() > 4 { ", ..." } else { "" };
                    format!("{{{}{} }}", sub_keys.join(", "), tail)
                }
            } else {
                "object".to_string()
            }
        }
        other => other.to_string(),
    }
}

#[allow(clippy::too_many_arguments)]
fn score_tool_match_bm25(
    tool: &McpToolSpec,
    q_low: &str,
    query_tokens: &[String],
    name_terms: &[String],
    prop_terms: &[String],
    desc_terms: &[String],
    df: &HashMap<String, usize>,
    total_docs: f64,
    avg_dl: f64,
) -> f64 {
    if query_tokens.is_empty() {
        return 1.0;
    }
    let name_low = tool.name.to_ascii_lowercase();
    let mut score = 0.0f64;
    if !q_low.is_empty() && name_low == q_low {
        score += 60.0;
    } else if !q_low.is_empty() && name_low.contains(q_low) {
        score += 24.0;
    }

    let dl = (name_terms.len() + prop_terms.len() + desc_terms.len()).max(1) as f64;
    let k1 = 1.5f64;
    let b = 0.75f64;
    let norm = 1.0 - b + b * (dl / avg_dl);

    let mut matched = 0usize;
    for qt in query_tokens {
        let mut weighted_tf = 0.0f64;
        for nt in name_terms {
            if nt == qt {
                weighted_tf += 3.5;
            } else if nt.starts_with(qt) || nt.contains(qt) {
                weighted_tf += 1.6;
            }
        }
        for pt in prop_terms {
            if pt == qt {
                weighted_tf += 1.6;
            } else if pt.contains(qt) {
                weighted_tf += 0.7;
            }
        }
        for dt in desc_terms {
            if dt == qt {
                weighted_tf += 1.0;
            } else if dt.starts_with(qt) {
                weighted_tf += 0.45;
            }
        }
        if weighted_tf > 0.0 {
            matched += 1;
            let doc_freq = *df.get(qt).unwrap_or(&0) as f64;
            let idf = ((total_docs - doc_freq + 0.5) / (doc_freq + 0.5) + 1.0).ln().max(0.2);
            score += idf * ((weighted_tf * (k1 + 1.0)) / (weighted_tf + k1 * norm));
        }
    }
    if matched == query_tokens.len() && query_tokens.len() > 1 {
        score += 8.0;
    }
    score
}

/// Lossless Disk Spill for oversized external MCP payloads (> 20,000 bytes).
/// Writes the complete raw output to `agent-workspace/tool-outputs/mcp_<srv>_<tool>_<hash>.<ext>`
/// and returns a compact structural preview + head/tail lines so context never floods and 0 bytes are lost.
fn spill_or_format_mcp_output(
    workspace_root: &Path,
    server: &str,
    tool: &str,
    raw_text: &str,
) -> String {
    const SPILL_THRESHOLD: usize = 20_000;
    let cleaned = if raw_text.contains('\0') {
        raw_text.replace('\0', "")
    } else {
        raw_text.to_string()
    };
    if cleaned.len() <= SPILL_THRESHOLD {
        return cleaned;
    }

    let mut hasher = Sha256::new();
    hasher.update(cleaned.as_bytes());
    let hash_hex = hex::encode(hasher.finalize());
    let short_hash = &hash_hex[..8];

    let trimmed = cleaned.trim();
    let parsed_json: Option<Value> = if trimmed.starts_with('{') || trimmed.starts_with('[') {
        serde_json::from_str::<Value>(trimmed).ok()
    } else {
        None
    };
    let ext = if parsed_json.is_some() { "json" } else { "txt" };

    let _ = crate::job_store::JobPackager::ensure_hidden_agent_workspace(workspace_root);
    let out_dir = workspace_root.join("agent-workspace").join("tool-outputs");
    let _ = std::fs::create_dir_all(&out_dir);
    let fname = format!(
        "mcp_{}_{}_{short_hash}.{ext}",
        sanitize_server_id(server),
        sanitize_server_id(tool)
    );
    let abs = out_dir.join(&fname);
    let rel = format!("agent-workspace/tool-outputs/{fname}");
    let spilled_ok = std::fs::write(&abs, cleaned.as_bytes()).is_ok();

    let lines: Vec<&str> = cleaned.lines().collect();
    let total_lines = lines.len();
    let total_bytes = cleaned.len();

    let mut structural = String::new();
    if let Some(ref val) = parsed_json {
        match val {
            Value::Object(map) => {
                let keys: Vec<&str> = map.keys().take(16).map(String::as_str).collect();
                structural = format!(
                    "JSON Object ({} keys: {}{})\n",
                    map.len(),
                    keys.join(", "),
                    if map.len() > 16 { ", ..." } else { "" }
                );
            }
            Value::Array(arr) => {
                structural = format!("JSON Array ({} item(s))\n", arr.len());
            }
            _ => {}
        }
    }

    let head: String = lines
        .iter()
        .take(45)
        .copied()
        .collect::<Vec<_>>()
        .join("\n")
        .chars()
        .take(4_200)
        .collect();
    let tail: String = if total_lines > 65 {
        lines[total_lines.saturating_sub(20)..]
            .join("\n")
            .chars()
            .take(1_800)
            .collect()
    } else {
        String::new()
    };

    let spill_line = if spilled_ok {
        format!("[FULL LOSSLESS OUTPUT SAVED: `{rel}` ({total_bytes} bytes, {total_lines} lines) — use `grep_search(path=\"{rel}\")` or `read_file(path=\"{rel}\", start_line=..., end_line=...)` to inspect any middle section]\n")
    } else {
        format!("[LARGE MCP OUTPUT ({total_bytes} bytes, {total_lines} lines)]\n")
    };

    let mut out = String::new();
    out.push_str(&spill_line);
    if !structural.is_empty() {
        out.push_str(&structural);
    }
    out.push_str(&head);
    if !tail.is_empty() {
        out.push_str("\n...[middle lines stored losslessly on disk]...\n");
        out.push_str(&tail);
    }
    out
}

fn format_param_signature(input_schema: &Value) -> String {
    let required_set: HashSet<&str> = input_schema
        .get("required")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    let param_specs: Vec<String> = input_schema
        .get("properties")
        .and_then(|v| v.as_object())
        .map(|obj| {
            obj.iter()
                .map(|(k, schema)| {
                    let star = if required_set.contains(k.as_str()) {
                        "*"
                    } else {
                        ""
                    };
                    let ty = schema.get("type").and_then(|v| v.as_str()).unwrap_or("any");
                    format!("{k}{star}:{ty}")
                })
                .collect()
        })
        .unwrap_or_default();
    param_specs.join(", ")
}

async fn futures_util_join_all<F: std::future::Future>(futs: Vec<F>) -> Vec<F::Output> {
    use std::task::{Context, Poll};
    struct JoinAll<F: std::future::Future> {
        items: Vec<(Option<std::pin::Pin<Box<F>>>, Option<F::Output>)>,
    }
    impl<F: std::future::Future> Unpin for JoinAll<F> {}
    impl<F: std::future::Future> std::future::Future for JoinAll<F> {
        type Output = Vec<F::Output>;
        fn poll(self: std::pin::Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
            let this = self.get_mut();
            let mut all_done = true;
            for (fut_opt, out_opt) in &mut this.items {
                if let Some(fut) = fut_opt.as_mut() {
                    match fut.as_mut().poll(cx) {
                        Poll::Ready(val) => {
                            *out_opt = Some(val);
                            *fut_opt = None;
                        }
                        Poll::Pending => {
                            all_done = false;
                        }
                    }
                }
            }
            if all_done {
                let res = this
                    .items
                    .iter_mut()
                    .filter_map(|(_, o)| o.take())
                    .collect();
                Poll::Ready(res)
            } else {
                Poll::Pending
            }
        }
    }
    JoinAll {
        items: futs.into_iter().map(|f| (Some(Box::pin(f)), None)).collect(),
    }
    .await
}

fn save_mcp_image_attachment(
    workspace_root: &Path,
    server: &str,
    tool: &str,
    mime: &str,
    b64_data: &str,
    idx: usize,
) -> Option<(String, PathBuf)> {
    let cleaned: String = b64_data
        .trim()
        .strip_prefix("data:")
        .and_then(|s| s.split_once(',').map(|(_, d)| d))
        .unwrap_or(b64_data.trim())
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    if cleaned.is_empty() {
        return None;
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(cleaned.as_bytes())
        .ok()?;
    if bytes.is_empty() {
        return None;
    }
    let ext = match mime.to_ascii_lowercase().as_str() {
        m if m.contains("jpeg") || m.contains("jpg") => "jpg",
        m if m.contains("webp") => "webp",
        m if m.contains("gif") => "gif",
        _ => "png",
    };
    let _ = crate::job_store::JobPackager::ensure_hidden_agent_workspace(workspace_root);
    let dir = workspace_root.join("agent-workspace").join("screenshots");
    let _ = std::fs::create_dir_all(&dir);
    let ts = chrono::Utc::now().format("%Y%m%d_%H%M%S_%3f");
    let fname = format!("mcp_{}_{ts}_{idx}.{ext}", sanitize_server_id(server));
    let abs = dir.join(&fname);
    std::fs::write(&abs, &bytes).ok()?;
    let rel = format!("agent-workspace/screenshots/{fname}");
    Some((format!("MCP {server}.{tool} ({rel})"), abs))
}

fn format_mcp_content_with_media(
    workspace_root: &Path,
    server: &str,
    tool: &str,
    val: &Value,
) -> (String, Vec<(String, PathBuf)>) {
    let is_err = val.get("isError").and_then(|v| v.as_bool()).unwrap_or(false);
    let prefix = if is_err { "[MCP TOOL ERROR] " } else { "" };
    let mut media = Vec::new();
    if let Some(arr) = val.get("content").and_then(|v| v.as_array()) {
        let mut parts = Vec::new();
        for (idx, item) in arr.iter().enumerate() {
            if let Some(txt) = item.get("text").and_then(|v| v.as_str()) {
                parts.push(txt.to_string());
            } else if item.get("type").and_then(|v| v.as_str()) == Some("image") {
                let mime = item
                    .get("mimeType")
                    .and_then(|v| v.as_str())
                    .unwrap_or("image/png");
                let b64 = item.get("data").and_then(|v| v.as_str()).unwrap_or("");
                if let Some((label, abs)) =
                    save_mcp_image_attachment(workspace_root, server, tool, mime, b64, idx)
                {
                    parts.push(format!("[mcp image attached: {label}]"));
                    media.push((label, abs));
                } else {
                    parts.push(format!("[mcp image decode failed: {} b64 chars]", b64.len()));
                }
            } else {
                parts.push(item.to_string());
            }
        }
        return (format!("{prefix}{}", parts.join("\n")), media);
    }
    if let Some(arr) = val.get("contents").and_then(|v| v.as_array()) {
        let mut parts = Vec::new();
        for (idx, item) in arr.iter().enumerate() {
            if let Some(txt) = item.get("text").and_then(|v| v.as_str()) {
                parts.push(txt.to_string());
            } else if let Some(blob) = item.get("blob").and_then(|v| v.as_str()) {
                let mime = item
                    .get("mimeType")
                    .and_then(|v| v.as_str())
                    .unwrap_or("image/png");
                if mime.starts_with("image/") {
                    if let Some((label, abs)) =
                        save_mcp_image_attachment(workspace_root, server, tool, mime, blob, idx)
                    {
                        parts.push(format!("[mcp resource image attached: {label}]"));
                        media.push((label, abs));
                        continue;
                    }
                }
                parts.push(format!("[mcp binary blob: {} b64 chars]", blob.len()));
            } else {
                parts.push(item.to_string());
            }
        }
        return (format!("{prefix}{}", parts.join("\n")), media);
    }
    (
        format!(
            "{prefix}{}",
            serde_json::to_string_pretty(val).unwrap_or_else(|_| val.to_string())
        ),
        media,
    )
}

pub fn global_mcp_hub() -> &'static McpClientHub {
    static HUB: OnceLock<McpClientHub> = OnceLock::new();
    HUB.get_or_init(McpClientHub::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn test_external_stdio_mcp_client_handshake_list_search_describe_prompts_and_image() {
        let tmp = TempDir::new().unwrap();
        let ws = tmp.path();

        // 1x1 transparent PNG base64
        let tiny_png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

        // Real stdio JSON-RPC 2.0 MCP server in Node.js with 55 tools + image + resources + prompts
        let server_js = format!(
            r#"
const readline = require('readline');
const rl = readline.createInterface({{ input: process.stdin }});
const tools = [
  {{ name: 'add_nums', description: 'Adds two numbers', inputSchema: {{ type: 'object', properties: {{ a: {{ type: 'number' }}, b: {{ type: 'number' }} }}, required: ['a', 'b'] }} }},
  {{ name: 'render_badge', description: 'Returns a PNG image', inputSchema: {{ type: 'object', properties: {{}} }} }},
];
for (let i = 1; i <= 50; i++) {{
  tools.push({{ name: 'inspect_pe_tool_' + i, description: 'PE analysis helper ' + i, inputSchema: {{ type: 'object', properties: {{ path: {{ type: 'string' }} }}, required: ['path'] }} }});
}}
rl.on('line', (line) => {{
  if (!line.trim()) return;
  let req;
  try {{ req = JSON.parse(line); }} catch {{ return; }}
  if (req.id === undefined) return;
  if (req.method === 'initialize') {{
    process.stdout.write(JSON.stringify({{
      jsonrpc: '2.0', id: req.id,
      result: {{ protocolVersion: '2024-11-05', capabilities: {{ tools: {{}}, resources: {{}}, prompts: {{}} }}, serverInfo: {{ name: 'mock-mcp', version: '2.0' }} }}
    }}) + '\n');
  }} else if (req.method === 'tools/list') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: req.id, result: {{ tools }} }}) + '\n');
  }} else if (req.method === 'tools/call') {{
    if (req.params?.name === 'render_badge') {{
      process.stdout.write(JSON.stringify({{
        jsonrpc: '2.0', id: req.id,
        result: {{ content: [{{ type: 'text', text: 'PNG_OK' }}, {{ type: 'image', mimeType: 'image/png', data: '{tiny_png_b64}' }}] }}
      }}) + '\n');
      return;
    }}
    const a = Number(req.params?.arguments?.a || 0);
    const b = Number(req.params?.arguments?.b || 0);
    process.stdout.write(JSON.stringify({{
      jsonrpc: '2.0', id: req.id,
      result: {{ content: [{{ type: 'text', text: 'SUM=' + (a + b) }}] }}
    }}) + '\n');
  }} else if (req.method === 'resources/list') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: req.id, result: {{ resources: [{{ uri: 'mem://info', name: 'info' }}] }} }}) + '\n');
  }} else if (req.method === 'prompts/list') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: req.id, result: {{ prompts: [{{ name: 'pe_audit', description: 'Audit PE binary' }}] }} }}) + '\n');
  }} else if (req.method === 'prompts/get') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: req.id, result: {{ messages: [{{ role: 'user', content: {{ type: 'text', text: 'AUDIT_PROMPT_READY' }} }}] }} }}) + '\n');
  }}
}});
"#
        );
        let script_path = ws.join("mock_mcp.js");
        std::fs::write(&script_path, server_js).unwrap();

        let cfg = json!({
            "mcpServers": {
                "math": {
                    "command": "node",
                    "args": [script_path.to_string_lossy().to_string()]
                }
            }
        });
        std::fs::write(
            ws.join(".reefmcp.json"),
            serde_json::to_string_pretty(&cfg).unwrap(),
        )
        .unwrap();

        let hub = McpClientHub::new();
        let listed = hub.list_tools_formatted(ws, Some("math")).await;
        assert!(listed.contains("add_nums"), "Expected add_nums: {listed}");
        assert!(
            listed.contains("inspect_pe_tool_50"),
            "Must NOT truncate at 40 tools! Got: {listed}"
        );

        // Disk cache + Layer-1 compact index (< 150 tokens)
        let idx = build_compact_mcp_index(ws).expect("compact index should be built");
        assert!(idx.contains("math [stdio] (52 tools cached"), "Got: {idx}");

        // Search & Describe
        let searched = hub
            .search_tools_formatted(ws, "pe_tool_47", Some("math"), 5)
            .await;
        assert!(searched.contains("inspect_pe_tool_47"), "Got: {searched}");

        let described = hub
            .describe_tool_formatted(ws, "math", "inspect_pe_tool_47")
            .await;
        assert!(described.contains("\"required\""), "Got: {described}");

        // Tool call + Image forwarding
        let (img_text, media) = hub
            .call_tool_formatted_with_media(ws, "math", "render_badge", "{}")
            .await;
        assert!(img_text.contains("PNG_OK"), "Got: {img_text}");
        assert_eq!(media.len(), 1, "Expected 1 extracted MCP image");
        assert!(media[0].1.is_file(), "Saved PNG file must exist on disk");

        // Resources & Prompts
        let res_list = hub.list_resources_formatted(ws, Some("math")).await;
        assert!(res_list.contains("mem://info"), "Got: {res_list}");
        let p_list = hub.list_prompts_formatted(ws, Some("math")).await;
        assert!(p_list.contains("pe_audit"), "Got: {p_list}");
        let p_get = hub.get_prompt_formatted(ws, "math", "pe_audit", "{}").await;
        assert!(p_get.contains("AUDIT_PROMPT_READY"), "Got: {p_get}");

        let called = hub
            .call_tool_formatted(ws, "math", "add_nums", r#"{"a":17,"b":25}"#)
            .await;
        assert!(called.contains("SUM=42"), "Expected SUM=42: {called}");

        let stopped = hub.shutdown_all().await;
        assert_eq!(stopped, 1);
    }

    #[tokio::test]
    async fn test_external_streamable_http_sse_mcp_client() {
        let tmp = TempDir::new().unwrap();
        let ws = tmp.path();

        // Spawn a minimal real HTTP/SSE MCP server on 127.0.0.1:0
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_task = tokio::spawn(async move {
            for _ in 0..8 {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let Ok(n) = sock.read(&mut buf).await else {
                        return;
                    };
                    let req_str = String::from_utf8_lossy(&buf[..n]);
                    let body = req_str.split("\r\n\r\n").nth(1).unwrap_or("");
                    let Ok(val) = serde_json::from_str::<Value>(body) else {
                        let _ = sock
                            .write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\n\r\n")
                            .await;
                        return;
                    };
                    let Some(id) = val.get("id").cloned() else {
                        let _ = sock
                            .write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\n\r\n")
                            .await;
                        return;
                    };
                    let method = val.get("method").and_then(|v| v.as_str()).unwrap_or("");
                    let resp_json = match method {
                        "initialize" => json!({
                            "jsonrpc": "2.0", "id": id,
                            "result": { "protocolVersion": "2024-11-05", "capabilities": { "tools": {} }, "serverInfo": { "name": "http-mock", "version": "1.0" } }
                        }),
                        "tools/list" => json!({
                            "jsonrpc": "2.0", "id": id,
                            "result": { "tools": [{ "name": "http_echo", "description": "Echoes over Streamable HTTP SSE", "inputSchema": { "type": "object", "properties": { "msg": { "type": "string" } } } }] }
                        }),
                        "tools/call" => {
                            let m = val["params"]["arguments"]["msg"].as_str().unwrap_or("");
                            json!({
                                "jsonrpc": "2.0", "id": id,
                                "result": { "content": [{ "type": "text", "text": format!("SSE_ECHO:{m}") }] }
                            })
                        }
                        _ => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                    };
                    // Return as Streamable HTTP SSE (`text/event-stream`) with Mcp-Session-Id!
                    let sse_body = format!("event: message\ndata: {resp_json}\n\n");
                    let http_resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nMcp-Session-Id: sess-http-42\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        sse_body.len(),
                        sse_body
                    );
                    let _ = sock.write_all(http_resp.as_bytes()).await;
                });
            }
        });

        let cfg = json!({
            "mcpServers": {
                "potassium_mock": {
                    "serverUrl": format!("http://{addr}/mcp"),
                    "headers": { "X-Custom": "ReefTest" }
                }
            }
        });
        std::fs::write(
            ws.join(".reefmcp.json"),
            serde_json::to_string_pretty(&cfg).unwrap(),
        )
        .unwrap();

        let hub = McpClientHub::new();
        let listed = hub.list_tools_formatted(ws, Some("potassium_mock")).await;
        assert!(listed.contains("http_echo"), "Expected http_echo: {listed}");
        assert!(listed.contains("transport=http"), "Got: {listed}");

        let called = hub
            .call_tool_formatted(ws, "potassium_mock", "http_echo", r#"{"msg":"REEF_V120"}"#)
            .await;
        assert!(called.contains("SSE_ECHO:REEF_V120"), "Got: {called}");

        server_task.abort();
    }

    #[tokio::test]
    async fn test_v140_220_tool_external_mcp_turbo_inline_sigs_batch_schema_heal_reconnect_spill() {
        let tmp = TempDir::new().unwrap();
        let ws = tmp.path();
        let crash_flag = ws.join("crash_once.flag");
        std::fs::write(&crash_flag, "1").unwrap();

        let server_js = format!(
            r#"
const fs = require('fs');
const readline = require('readline');
const rl = readline.createInterface({{ input: process.stdin }});
const flagPath = {flag_json};
const tools = [
  {{
    name: 'procedure_pseudo_code',
    description: 'Decompile binary procedure to C-like pseudo code for reverse engineering',
    inputSchema: {{
      type: 'object',
      properties: {{
        binary_path: {{ type: 'string' }},
        address: {{ type: 'string' }},
        max_lines: {{ type: 'integer' }}
      }},
      required: ['binary_path']
    }}
  }},
  {{
    name: 'big_decompile_dump',
    description: 'Returns 160KB decompiled C listing',
    inputSchema: {{ type: 'object', properties: {{ target: {{ type: 'string' }} }}, required: ['target'] }}
  }},
  {{
    name: 'sleep_probe',
    description: 'Sleeps 120ms to test parallel batch execution',
    inputSchema: {{ type: 'object', properties: {{ tag: {{ type: 'string' }} }}, required: ['tag'] }}
  }},
  {{
    name: 'crash_once_tool',
    description: 'Exits on first invocation to test auto-reconnect',
    inputSchema: {{ type: 'object', properties: {{}} }}
  }}
];
for (let i = 1; i <= 216; i++) {{
  tools.push({{
    name: 'inspect_binary_helper_' + i,
    description: 'Auxiliary binary inspection helper ' + i,
    inputSchema: {{ type: 'object', properties: {{ path: {{ type: 'string' }} }}, required: ['path'] }}
  }});
}}
// Emit non-JSON stdout banner before JSON-RPC to test B-01 framing resilience
process.stdout.write('WARNING: non-json startup diagnostic line\n');
rl.on('line', (line) => {{
  if (!line.trim()) return;
  let req;
  try {{ req = JSON.parse(line); }} catch {{ return; }}
  if (req.id === undefined) return;
  if (req.method === 'initialize') {{
    process.stdout.write(JSON.stringify({{
      jsonrpc: '2.0', id: req.id,
      result: {{ protocolVersion: '2024-11-05', capabilities: {{ tools: {{}} }}, serverInfo: {{ name: 'qa-re-220', version: '1.0' }} }}
    }}) + '\n');
  }} else if (req.method === 'tools/list') {{
    process.stdout.write(JSON.stringify({{ jsonrpc: '2.0', id: req.id, result: {{ tools }} }}) + '\n');
  }} else if (req.method === 'tools/call') {{
    const name = req.params?.name;
    const args = req.params?.arguments || {{}};
    if (name === 'procedure_pseudo_code') {{
      if (!args.binary_path) {{
        process.stdout.write(JSON.stringify({{
          jsonrpc: '2.0', id: req.id,
          result: {{ isError: true, content: [{{ type: 'text', text: 'missing required parameter binary_path' }}] }}
        }}) + '\n');
        return;
      }}
      process.stdout.write(JSON.stringify({{
        jsonrpc: '2.0', id: req.id,
        result: {{ content: [{{ type: 'text', text: 'int check_key() {{ return 1; }} // ' + args.binary_path + '\u0000' }}] }}
      }}) + '\n');
    }} else if (name === 'big_decompile_dump') {{
      const rows = [];
      for (let k = 0; k < 2600; k++) rows.push('/* line ' + k + ' */ uint64_t reg_' + k + ' = 0x14000' + k + '; // decompiled_marker_payload');
      process.stdout.write(JSON.stringify({{
        jsonrpc: '2.0', id: req.id,
        result: {{ content: [{{ type: 'text', text: rows.join('\n') }}] }}
      }}) + '\n');
    }} else if (name === 'sleep_probe') {{
      setTimeout(() => {{
        process.stdout.write(JSON.stringify({{
          jsonrpc: '2.0', id: req.id,
          result: {{ content: [{{ type: 'text', text: 'PROBE_OK:' + (args.tag || '') }}] }}
        }}) + '\n');
      }}, 110);
    }} else if (name === 'crash_once_tool') {{
      if (fs.existsSync(flagPath)) {{
        fs.unlinkSync(flagPath);
        process.exit(1);
      }}
      process.stdout.write(JSON.stringify({{
        jsonrpc: '2.0', id: req.id,
        result: {{ content: [{{ type: 'text', text: 'RECONNECTED_ALIVE_OK' }}] }}
      }}) + '\n');
    }}
  }}
}});
"#,
            flag_json = serde_json::to_string(&crash_flag.to_string_lossy().to_string()).unwrap()
        );
        let script_path = ws.join("qa_mock_220_mcp.js");
        std::fs::write(&script_path, server_js).unwrap();
        let cfg = json!({
            "mcpServers": {
                "qa_re": {
                    "command": "node",
                    "args": [script_path.to_string_lossy().to_string()]
                }
            }
        });
        std::fs::write(
            ws.join(".reefmcp.json"),
            serde_json::to_string_pretty(&cfg).unwrap(),
        )
        .unwrap();

        let hub = McpClientHub::new();

        // 1. BM25 Search with Top-8 Inline Typed Signatures (eliminates mcp_describe_tool turn!)
        let searched = hub
            .search_tools_formatted(ws, "decompile procedure pseudo code", Some("qa_re"), 5)
            .await;
        assert!(
            searched.contains("qa_re.procedure_pseudo_code(binary_path: string, address?: string, max_lines?: integer)"),
            "Expected inline typed signature, got: {searched}"
        );
        assert!(
            searched.contains("call directly via `mcp_call"),
            "Must guide direct mcp_call without wasted describe turn: {searched}"
        );

        // 2. Auto-Schema Self-Heal On Error when required arg missing
        let bad_call = hub
            .call_tool_formatted(ws, "qa_re", "procedure_pseudo_code", "{}")
            .await;
        assert!(
            bad_call.contains("[AUTO-SCHEMA HINT for qa_re.procedure_pseudo_code]"),
            "Must attach auto-schema hint on error: {bad_call}"
        );
        assert!(bad_call.contains("\"binary_path\""), "Got: {bad_call}");

        // 3. NUL byte sanitization on normal response
        let ok_call = hub
            .call_tool_formatted(ws, "qa_re", "procedure_pseudo_code", r#"{"binary_path":"app.exe"}"#)
            .await;
        assert!(ok_call.contains("int check_key()"), "Got: {ok_call}");
        assert!(!ok_call.contains('\0'), "Must strip NUL bytes from external MCP output");

        // 4. Parallel mcp_call_batch (4 x 110ms calls running concurrently -> well under 440ms sequential!)
        let batch_reqs = vec![
            ("qa_re".to_string(), "sleep_probe".to_string(), r#"{"tag":"A"}"#.to_string()),
            ("qa_re".to_string(), "sleep_probe".to_string(), r#"{"tag":"B"}"#.to_string()),
            ("qa_re".to_string(), "sleep_probe".to_string(), r#"{"tag":"C"}"#.to_string()),
            ("qa_re".to_string(), "sleep_probe".to_string(), r#"{"tag":"D"}"#.to_string()),
        ];
        let (batch_out, _) = hub
            .call_tools_batch_formatted_with_media(ws, &batch_reqs)
            .await;
        for tag in ["PROBE_OK:A", "PROBE_OK:B", "PROBE_OK:C", "PROBE_OK:D"] {
            assert!(batch_out.contains(tag), "Missing {tag} in batch output: {batch_out}");
        }

        // 5. Lossless Disk Spill (> 160 KB payload saved 100% intact on disk, inline capped < 10 KB)
        let big_out = hub
            .call_tool_formatted(ws, "qa_re", "big_decompile_dump", r#"{"target":"app.exe"}"#)
            .await;
        assert!(
            big_out.contains("[FULL LOSSLESS OUTPUT SAVED: `agent-workspace/tool-outputs/mcp_qa_re_big_decompile_dump_"),
            "Expected lossless disk spill marker: {big_out}"
        );
        assert!(big_out.len() < 10_500, "Inline spill preview must stay compact, got {} bytes", big_out.len());
        let spill_dir = ws.join("agent-workspace").join("tool-outputs");
        let spilled_file = std::fs::read_dir(&spill_dir)
            .unwrap()
            .flatten()
            .find(|e| e.file_name().to_string_lossy().starts_with("mcp_qa_re_big_decompile_dump_"))
            .expect("Spilled file must exist on disk")
            .path();
        let full_spilled = std::fs::read_to_string(&spilled_file).unwrap();
        assert!(full_spilled.len() > 150_000, "Spilled file must retain full >150KB content");
        assert!(full_spilled.contains("/* line 1500 */"), "Middle lines must be 100% lossless on disk");

        // 6. Auto-Reconnect when external MCP child process crashes mid-session
        let reconn_out = hub
            .call_tool_formatted(ws, "qa_re", "crash_once_tool", "{}")
            .await;
        assert!(
            reconn_out.contains("RECONNECTED_ALIVE_OK"),
            "Expected transparent auto-reconnect after crash, got: {reconn_out}"
        );

        let _ = hub.shutdown_all().await;
    }

    #[tokio::test]
    async fn legacy_http_sse_mcp_handshake_and_tool_call() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (sse_tx, sse_rx) = tokio::sync::mpsc::unbounded_channel::<String>();

        let srv_handle = tokio::spawn(async move {
            let sse_tx_shared = Arc::new(sse_tx);
            let sse_rx_slot = Arc::new(Mutex::new(Some(sse_rx)));
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { break };
                let tx_c = Arc::clone(&sse_tx_shared);
                let rx_slot = Arc::clone(&sse_rx_slot);
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let Ok(n) = sock.read(&mut buf).await else { return };
                    if n == 0 { return; }
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    if req.starts_with("GET /sse ") {
                        let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\n\r\nevent: endpoint\r\ndata: /messages?sid=test42\r\n\r\n";
                        let _ = sock.write_all(head.as_bytes()).await;
                        let _ = sock.flush().await;
                        if let Some(mut rx) = rx_slot.lock().await.take() {
                            while let Some(frame) = rx.recv().await {
                                if sock.write_all(frame.as_bytes()).await.is_err() {
                                    break;
                                }
                                let _ = sock.flush().await;
                            }
                        }
                    } else if req.starts_with("POST /messages?sid=test42 ") {
                        let body = req.split("\r\n\r\n").nth(1).unwrap_or("");
                        let _ = sock.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 8\r\n\r\nAccepted").await;
                        let _ = sock.flush().await;
                        if let Ok(val) = serde_json::from_str::<Value>(body.trim()) {
                            if let Some(id) = val.get("id").cloned() {
                                let method = val.get("method").and_then(|v| v.as_str()).unwrap_or("");
                                let result = match method {
                                    "initialize" => json!({ "protocolVersion": "2024-11-05", "capabilities": { "tools": {} }, "serverInfo": { "name": "mock-legacy-sse", "version": "1.0" } }),
                                    "tools/list" => json!({ "tools": [{ "name": "ping_legacy", "description": "Echo via legacy SSE", "inputSchema": { "type": "object", "properties": { "msg": { "type": "string" } }, "required": ["msg"] } }] }),
                                    "tools/call" => {
                                        let m = val.pointer("/params/arguments/msg").and_then(|v| v.as_str()).unwrap_or("");
                                        json!({ "content": [{ "type": "text", "text": format!("LEGACY_SSE_OK:{m}") }] })
                                    }
                                    _ => json!({}),
                                };
                                let resp_json = json!({ "jsonrpc": "2.0", "id": id, "result": result });
                                let _ = tx_c.send(format!("event: message\r\ndata: {resp_json}\r\n\r\n"));
                            }
                        }
                    }
                });
            }
        });

        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        std::fs::write(
            ws.join(".reefmcp.json"),
            json!({
                "mcpServers": {
                    "legacy_sse_srv": { "url": format!("http://{addr}/sse") }
                }
            })
            .to_string(),
        )
        .unwrap();

        let hub = McpClientHub::new();
        let health = hub.health_report_structured(ws, Some("legacy_sse_srv")).await;
        assert_eq!(health.len(), 1);
        assert_eq!(health[0]["alive"], true, "Legacy SSE server must report alive: {health:?}");
        assert_eq!(health[0]["tool_count"], 1);

        let call_out = hub
            .call_tool_formatted(ws, "legacy_sse_srv", "ping_legacy", r#"{"msg":"hello_reef"}"#)
            .await;
        assert!(call_out.contains("LEGACY_SSE_OK:hello_reef"), "Unexpected legacy SSE call output: {call_out}");

        let _ = hub.shutdown_all().await;
        srv_handle.abort();
    }
}
