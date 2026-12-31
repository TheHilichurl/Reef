#![recursion_limit = "512"]

use agent_engine::compaction::{
    compact_messages_tier2_ex, estimate_message_tokens, CompactionOptions,
};
use agent_engine::recipes::{discover_recipes, RecipeSpec};
use agent_engine::scheduler::SchedulerRegistry;
use agent_engine::subagents::{SubAgentTaskSpec, WorkspaceIsolation};
use agent_engine::{default_reef_system_prompt, AgentEngine, AgentRunRequest};
use harness_core::config::{
    ApiProviderEndpoint, ApiWireProtocol, AuthScheme, CacheMode, ConfigManager,
};
use harness_core::crud;
use harness_core::mcp_client;
use harness_core::models::{ApplyMode, TokenUsage};
use llm_client::discovery::{
    auto_assign_roles, builtin_gateway_presets, discover_models, find_preset, probe_model_cache,
};
use llm_client::providers::KeyPool;
use llm_client::tool_registry::AgentMode;
use llm_client::vault::CredentialVault;
use llm_client::{ChatMessage, ImageAttachment};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{mpsc, Mutex, RwLock};
use tokio_util::sync::CancellationToken;

pub const DEFAULT_REEF_MCP_PIPE_NAME: &str = r"\\.\pipe\reef_mcp";

#[derive(Debug, Clone, Default)]
pub struct LiveSessionState {
    pub messages: Vec<ChatMessage>,
    pub total_usage: TokenUsage,
    pub last_prompt_tokens: u64,
    pub compactions: u32,
    pub applied_files: Vec<String>,
    pub backup_ids: Vec<String>,
    pub plan_steps: Vec<(String, String)>,
    /// I-06 Cross-turn interval read deduplication cache (`IV:<rel>` + mtime/SHA-256).
    pub seen_reads: HashMap<String, (u32, String)>,
    /// Cumulative tool turns executed across user prompts in this session.
    pub cumulative_turns: u32,
    /// Frozen Layer-1 workspace block cached at Turn 1 to guarantee 100% byte-stable KV prefixes.
    pub frozen_workspace_block: Option<String>,
    /// I-07 Pending command paused by `safe_cmd_gate` waiting for user Allow/Cancel choice.
    pub pending_safe_cmd: Option<String>,
    /// I-07 Commands explicitly approved by user in this session.
    pub approved_commands: HashSet<String>,
}

pub struct McpServerContext {
    pub config: Arc<ConfigManager>,
    pub default_workspace: PathBuf,
    pub engine: RwLock<Arc<AgentEngine>>,
    pub vault: CredentialVault,
    pub sessions: Mutex<HashMap<String, LiveSessionState>>,
    pub run_seq: AtomicU64,
    pub active_cancels: Mutex<HashMap<String, (u64, CancellationToken)>>,
    /// Early-cancel tombstones: if `cancel_job` arrives milliseconds before `agent_run` inserts
    /// its CancellationToken, `agent_run` consumes this tombstone and aborts immediately.
    pub pending_cancels: Mutex<HashMap<String, std::time::Instant>>,
    /// Per-session live steering queues for mid-turn prompt injection without forgetting current work.
    pub active_steers: Mutex<HashMap<String, Arc<std::sync::Mutex<std::collections::VecDeque<agent_engine::SteerMessage>>>>>,
    pub global_events: tokio::sync::broadcast::Sender<agent_engine::AgentEvent>,
}

impl McpServerContext {
    pub fn new(
        config: Arc<ConfigManager>,
        default_workspace: PathBuf,
        engine: Arc<AgentEngine>,
    ) -> Arc<Self> {
        let (global_events, _) = tokio::sync::broadcast::channel(256);
        let vault = CredentialVault::default_location();
        // I-12: Pre-register all DPAPI Vault secrets into `redact_secrets` immediately at boot
        let _ = vault.list_masked();
        // I-13: Attach persistent UsageLedger on disk inside `agent-workspace/telemetry/usage_ledger.json`
        let ledger_path = default_workspace
            .join("agent-workspace")
            .join("telemetry")
            .join("usage_ledger.json");
        engine.set_ledger_path(ledger_path);
        // W-02: Non-blocking background schema pre-warm for configured external MCP servers
        if tokio::runtime::Handle::try_current().is_ok() {
            harness_core::mcp_client::McpClientHub::prewarm_enabled_servers(
                default_workspace.clone(),
            );
        }
        Arc::new(Self {
            config,
            default_workspace,
            engine: RwLock::new(engine),
            vault,
            sessions: Mutex::new(HashMap::new()),
            run_seq: AtomicU64::new(1),
            active_cancels: Mutex::new(HashMap::new()),
            pending_cancels: Mutex::new(HashMap::new()),
            active_steers: Mutex::new(HashMap::new()),
            global_events,
        })
    }

    pub async fn rebuild_engine_pool(&self) {
        let runtime = self.config.get();
        let new_pool = Arc::new(KeyPool::from_endpoints(runtime.providers.endpoints));
        let cur = self.engine.read().await.clone();
        let rebuilt = Arc::new(AgentEngine::with_telemetry(
            Arc::clone(&self.config),
            Arc::clone(&cur.locks),
            Arc::clone(&cur.packager),
            new_pool,
            Arc::clone(&cur.usage_ledger),
            Arc::clone(&cur.perf_tracker),
            cur.current_ledger_path(),
        ));
        *self.engine.write().await = rebuilt;
    }

    pub async fn current_engine(&self) -> Arc<AgentEngine> {
        self.engine.read().await.clone()
    }
}

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    #[allow(dead_code)]
    jsonrpc: Option<String>,
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Debug, Serialize)]
struct JsonRpcResponse {
    jsonrpc: &'static str,
    id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<JsonRpcError>,
}

#[derive(Debug, Serialize)]
struct JsonRpcError {
    code: i64,
    message: String,
}

#[derive(Debug, Deserialize)]
struct CallToolParams {
    name: String,
    #[serde(default)]
    arguments: Value,
}

fn tool_catalog() -> Value {
    json!({
        "tools": [
            {
                "name": "list_capabilities",
                "description": "Report live Reef capacity, configured gateways, discovered models, cache modes, role routing, and workspace status.",
                "inputSchema": { "type": "object", "properties": {} }
            },
            {
                "name": "tool_health",
                "description": "Check local toolchain readiness (git, node, cargo, python, ReefOCR 1.0.0).",
                "inputSchema": { "type": "object", "properties": { "workspace": { "type": "string" } } }
            },
            {
                "name": "scan_workspace",
                "description": "Quickly list workspace directory structure.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "max_depth": { "type": "integer", "default": 4 },
                        "max_entries": { "type": "integer", "default": 400 }
                    }
                }
            },
            {
                "name": "workspace_snapshot",
                "description": "Compact snapshot of git status, background processes, and backups.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "sections": { "type": "string", "default": "git,bg,backups" }
                    }
                }
            },
            {
                "name": "auth_add_key",
                "description": "Save an API key encrypted in Windows DPAPI vault, auto-discover models via GET /v1/models, and auto-assign Lead/Worker/Compaction/Vision roles.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "preset": { "type": "string", "default": "meoai" },
                        "endpoint_id": { "type": "string" },
                        "base_url": { "type": "string" },
                        "protocol": { "type": "string", "enum": ["anthropic_messages", "open_ai_compat", "gemini_generate"] },
                        "api_key": { "type": "string" }
                    },
                    "required": ["api_key"]
                }
            },
            {
                "name": "auth_list_keys",
                "description": "List masked API keys stored in DPAPI vault and built-in gateway presets.",
                "inputSchema": { "type": "object", "properties": {} }
            },
            {
                "name": "auth_remove_key",
                "description": "Remove a stored key from the DPAPI vault.",
                "inputSchema": {
                    "type": "object",
                    "properties": { "key_id": { "type": "string" } },
                    "required": ["key_id"]
                }
            },
            {
                "name": "discover_models",
                "description": "Refresh available models from configured API gateways.",
                "inputSchema": {
                    "type": "object",
                    "properties": { "endpoint_id": { "type": "string" } }
                }
            },
            {
                "name": "probe_cache",
                "description": "Empirically measure whether a gateway/model provides server-side prompt caching and auto-configure NativePrefixCache vs NoServerCache.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "endpoint_id": { "type": "string" },
                        "model_id": { "type": "string" }
                    }
                }
            },
            {
                "name": "set_runtime_config",
                "description": "Update active Lead/Worker/Compaction/Vision models, compaction ceiling (<=512K), Lead/Worker toggle, shell gate, or daily budget.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "orchestrator_provider": { "type": "string" },
                        "orchestrator_model": { "type": "string" },
                        "orchestrator_effort": { "type": "string", "enum": ["default", "off", "low", "medium", "high", "max"] },
                        "worker_provider": { "type": "string" },
                        "worker_model": { "type": "string" },
                        "worker_effort": { "type": "string", "enum": ["default", "off", "low", "medium", "high", "max"] },
                        "compaction_model": { "type": "string" },
                        "vision_model": { "type": "string" },
                        "model_efforts": { "type": "object", "description": "Map of model_id -> effort tier (default|off|low|medium|high|max)" },
                        "lead_worker_enabled": { "type": "boolean" },
                        "context_compact_tokens": { "type": "integer" },
                        "no_cache_compact_tokens": { "type": "integer" },
                        "allow_worker_shell": { "type": "boolean" },
                        "safe_cmd_gate": { "type": "boolean" },
                        "daily_budget_usd": { "type": "number" },
                        "stt_language": { "type": "string", "enum": ["auto", "vi", "en"] },
                        "notify_on_complete": { "type": "boolean" },
                        "notify_sound": { "type": "boolean" },
                        "image_model": { "type": "string" },
                        "max_subagent_turns": { "type": "integer" },
                        "max_schedule_turns": { "type": "integer" },
                        "ui_theme": { "type": "string" },
                        "ui_accent": { "type": "string" },
                        "worker_write_mode": { "type": "string", "enum": ["autonomous_crud", "staged"] }
                    }
                }
            },
            {
                "name": "agent_run",
                "description": "Execute an interactive multi-turn agent request (Coding, PC Control, ReefOCR, DAP, MCP, Docs) with live streaming notifications, V4A patching, and 2-tier <=512K compaction.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "prompt": { "type": "string" },
                        "workspace": { "type": "string" },
                        "session_id": { "type": "string" },
                        "mode": { "type": "string", "enum": ["act", "plan", "pc_ops", "debug", "research"], "default": "act" },
                        "provider": { "type": "string" },
                        "model": { "type": "string" },
                        "effort": { "type": "string", "enum": ["default", "off", "low", "medium", "high", "max"] },
                        "max_turns": { "type": "integer" },
                        "read_files": { "type": "array", "items": { "type": "string" } },
                        "write_files": { "type": "array", "items": { "type": "string" } },
                        "active_file": { "type": "string" },
                        "active_selection": { "type": "string" },
                        "images": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "media_type": { "type": "string" },
                                    "base64_data": { "type": "string" }
                                },
                                "required": ["media_type", "base64_data"]
                            }
                        }
                    },
                    "required": ["prompt"]
                }
            },
            {
                "name": "spawn_agents",
                "description": "Spawn one or more parallel autonomous API sub-agents with Inherit or git worktree isolation.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "agents": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "name": { "type": "string" },
                                    "role": { "type": "string" },
                                    "task": { "type": "string" },
                                    "read_files": { "type": "array", "items": { "type": "string" } },
                                    "write_files": { "type": "array", "items": { "type": "string" } },
                                    "verify_cmd": { "type": "string" },
                                    "provider": { "type": "string" },
                                    "model": { "type": "string" },
                                    "effort": { "type": "string", "enum": ["default", "off", "low", "medium", "high", "max"] },
                                    "isolation": { "type": "string", "enum": ["inherit", "worktree"] }
                                },
                                "required": ["task"]
                            }
                        }
                    },
                    "required": ["agents"]
                }
            },
            {
                "name": "compact_session",
                "description": "Trigger manual Tier-2 Semantic Checkpoint Compaction on a session.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": { "type": "string" },
                        "workspace": { "type": "string" }
                    },
                    "required": ["session_id"]
                }
            },
            {
                "name": "reset_session",
                "description": "Clear live session history.",
                "inputSchema": {
                    "type": "object",
                    "properties": { "session_id": { "type": "string" } },
                    "required": ["session_id"]
                }
            },
            {
                "name": "cancel_job",
                "description": "Cancel an in-flight agent run immediately via CancellationToken.",
                "inputSchema": {
                    "type": "object",
                    "properties": { "session_id": { "type": "string" } },
                    "required": ["session_id"]
                }
            },
            {
                "name": "steer_run",
                "description": "Inject a live follow-up user prompt into an actively running session without aborting or forgetting its ongoing task.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": { "type": "string" },
                        "prompt": { "type": "string" },
                        "queue_item_id": { "type": "string" },
                        "read_files": { "type": "array", "items": { "type": "string" } },
                        "images": { "type": "array", "items": { "type": "object" } }
                    },
                    "required": ["session_id", "prompt"]
                }
            },
            {
                "name": "rollback_changes",
                "description": "Restore original files from one or more backup IDs.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "backup_id": { "type": "string" },
                        "backup_ids": { "type": "array", "items": { "type": "string" } },
                        "file_path": { "type": "string" }
                    }
                }
            },
            {
                "name": "inspect_diffs",
                "description": "Inspect line diffs for backup IDs.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "backup_ids": { "type": "array", "items": { "type": "string" } }
                    },
                    "required": ["backup_ids"]
                }
            },
            {
                "name": "recipe_list",
                "description": "List available YAML/JSON automation recipes.",
                "inputSchema": { "type": "object", "properties": { "workspace": { "type": "string" } } }
            },
            {
                "name": "recipe_run",
                "description": "Execute a parameterized YAML/JSON recipe.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "path": { "type": "string" },
                        "params": { "type": "object" }
                    },
                    "required": ["path"]
                }
            },
            {
                "name": "schedule_list",
                "description": "List scheduled cron and one-shot background tasks.",
                "inputSchema": { "type": "object", "properties": { "workspace": { "type": "string" } } }
            },
            {
                "name": "schedule_add",
                "description": "Add a recurring 5-field cron or one-shot delayed background task.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "name": { "type": "string" },
                        "cron": { "type": "string" },
                        "delay_secs": { "type": "integer" },
                        "watch_path": { "type": "string", "description": "Optional file/folder path watched for modification triggers" },
                        "prompt": { "type": "string" },
                        "max_iterations": { "type": "integer" }
                    },
                    "required": ["name", "prompt"]
                }
            },
            {
                "name": "schedule_remove",
                "description": "Delete a scheduled task by ID.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "id": { "type": "string" }
                    },
                    "required": ["id"]
                }
            },
            {
                "name": "artifacts_list",
                "description": "List Markdown/Mermaid artifacts written under agent-workspace/artifacts/.",
                "inputSchema": { "type": "object", "properties": { "workspace": { "type": "string" } } }
            },
            {
                "name": "mcp_hub_list",
                "description": "List configured external MCP servers and built-in presets (Playwright, GitHub, Memory, Fetch).",
                "inputSchema": { "type": "object", "properties": {} }
            },
            {
                "name": "mcp_hub_toggle",
                "description": "Enable or disable an external MCP preset.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "preset_id": { "type": "string" },
                        "enable": { "type": "boolean" },
                        "env_value": { "type": "string" }
                    },
                    "required": ["preset_id", "enable"]
                }
            },
            {
                "name": "mcp_hub_upsert",
                "description": "Add or update a custom external stdio or Streamable HTTP/SSE MCP server.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string" },
                        "command": { "type": "string" },
                        "args": { "type": "array", "items": { "type": "string" } },
                        "url": { "type": "string" },
                        "headers": { "type": "object" },
                        "env": { "type": "object" },
                        "cwd": { "type": "string" },
                        "timeout_sec": { "type": "integer" }
                    },
                    "required": ["id"]
                }
            },
            {
                "name": "mcp_hub_remove",
                "description": "Remove a configured external MCP server by id.",
                "inputSchema": {
                    "type": "object",
                    "properties": { "id": { "type": "string" } },
                    "required": ["id"]
                }
            },
            {
                "name": "mcp_hub_import_json",
                "description": "Import standard MCP server definitions ({ \"mcpServers\": { ... } }) from a user-selected JSON file path or raw JSON payload into Reef.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string" },
                        "raw_json": { "type": "string" }
                    }
                }
            },
            {
                "name": "mcp_hub_health",
                "description": "Run live health check on configured external MCP server(s), returning alive status, latency_ms, tool_count, transport, and error.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "server": { "type": "string" }
                    }
                }
            },
            {
                "name": "recipe_save",
                "description": "Create or update a YAML automation recipe under recipes/<slug>.yaml.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "title": { "type": "string" },
                        "description": { "type": "string" },
                        "mode": { "type": "string" },
                        "prompt": { "type": "string" }
                    },
                    "required": ["title", "prompt"]
                }
            },
            {
                "name": "skills_list",
                "description": "List all workspace (.reef/skills, .agents/skills), standalone global (%APPDATA%/Reef/skills or ~/.reef/skills), and built-in skills available for /skill:<name>.",
                "inputSchema": { "type": "object", "properties": { "workspace": { "type": "string" } } }
            },
            {
                "name": "skill_read",
                "description": "Read full metadata and Markdown content of a workspace, global, or built-in skill by name.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "name": { "type": "string" }
                    },
                    "required": ["name"]
                }
            },
            {
                "name": "skill_save",
                "description": "Create or update a reusable SKILL.md package in workspace (.reef/skills) or global (%APPDATA%/Reef/skills) scope.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "name": { "type": "string" },
                        "description": { "type": "string" },
                        "scope": { "type": "string", "enum": ["workspace", "global"], "default": "workspace" },
                        "content": { "type": "string" }
                    },
                    "required": ["name", "content"]
                }
            },
            {
                "name": "skill_delete",
                "description": "Delete a custom workspace or global skill by name (built-in skills cannot be deleted).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "name": { "type": "string" },
                        "scope": { "type": "string", "enum": ["workspace", "global"] }
                    },
                    "required": ["name"]
                }
            },
            {
                "name": "bg_list",
                "description": "List active background terminal processes (PID, command, uptime).",
                "inputSchema": { "type": "object", "properties": {} }
            },
            {
                "name": "bg_logs",
                "description": "Read recent stdout/stderr lines from an active background process.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "id": { "type": "string" },
                        "tail": { "type": "integer", "default": 80 }
                    },
                    "required": ["id"]
                }
            },
            {
                "name": "bg_input",
                "description": "Send stdin text to an interactive background process.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "id": { "type": "string" },
                        "text": { "type": "string" },
                        "enter": { "type": "boolean", "default": true }
                    },
                    "required": ["id", "text"]
                }
            },
            {
                "name": "bg_stop",
                "description": "Terminate an active background process by ID.",
                "inputSchema": {
                    "type": "object",
                    "properties": { "id": { "type": "string" } },
                    "required": ["id"]
                }
            },
            {
                "name": "sessions_list",
                "description": "List persisted conversation sessions globally across all workspaces (or scoped to current workspace) plus last active session for the workspace.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "scope": { "type": "string", "enum": ["all", "workspace"] }
                    }
                }
            },
            {
                "name": "session_load",
                "description": "Load a persisted conversation session into live memory and return its display messages.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "session_id": { "type": "string" }
                    },
                    "required": ["session_id"]
                }
            },
            {
                "name": "session_delete",
                "description": "Delete a persisted conversation session from disk and live memory.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "session_id": { "type": "string" }
                    },
                    "required": ["session_id"]
                }
            },
            {
                "name": "session_rename",
                "description": "Set a custom title for a persisted conversation session.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "session_id": { "type": "string" },
                        "title": { "type": "string" }
                    },
                    "required": ["session_id", "title"]
                }
            },
            {
                "name": "session_pin",
                "description": "Pin or unpin a persisted conversation session at the top of History.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "session_id": { "type": "string" },
                        "pinned": { "type": "boolean" }
                    },
                    "required": ["session_id", "pinned"]
                }
            },
            {
                "name": "session_rewind",
                "description": "Rewind a conversation session to immediately before the 0-indexed user_turn_index for Edit & Resend.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "session_id": { "type": "string" },
                        "user_turn_index": { "type": "integer" }
                    },
                    "required": ["session_id", "user_turn_index"]
                }
            },
            {
                "name": "workspace_files",
                "description": "Fast flat list of workspace relative file paths for @ file mention autocomplete.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "query": { "type": "string" },
                        "limit": { "type": "integer", "default": 200 }
                    }
                }
            },
            {
                "name": "gateway_telemetry",
                "description": "Query live gateway balance, daily free tokens, 15-min model health/TTFT/cache status (/v1/models/status), and recent request logs (/v1/request-logs) when supported by the active gateway.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "endpoint_id": { "type": "string" },
                        "logs_limit": { "type": "integer", "default": 10 }
                    }
                }
            },
            {
                "name": "stt_transcribe_file",
                "description": "Transcribe any audio/video file (WAV/MP3/M4A/AAC/FLAC/OGG/MP4/MKV/WEBM) offline in 100% native Rust (ReefSTT 2.0 Whisper-Small KV-Cache ONNX AVX2).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "path": { "type": "string" },
                        "language": { "type": "string", "description": "auto | vi | en" }
                    },
                    "required": ["path"]
                }
            },
            {
                "name": "stt_mic_start",
                "description": "Start native Windows microphone recording (16kHz mono PCM) for offline voice-to-text.",
                "inputSchema": { "type": "object", "properties": {} }
            },
            {
                "name": "stt_mic_stop",
                "description": "Stop active microphone recording and transcribe speech offline in pure Rust via ReefSTT.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "language": { "type": "string", "description": "auto | vi | en" }
                    }
                }
            },
            {
                "name": "get_custom_rules",
                "description": "Read user-defined Custom Agent Rules from config/rules.md injected into System Prompt Layer 1.",
                "inputSchema": {
                    "type": "object",
                    "properties": { "workspace": { "type": "string" } }
                }
            },
            {
                "name": "set_custom_rules",
                "description": "Save user-defined Custom Agent Rules to config/rules.md and refresh Layer-1 workspace blocks.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "content": { "type": "string" }
                    },
                    "required": ["content"]
                }
            },
            {
                "name": "perf_trace",
                "description": "Return p50/p95 latency percentiles for TTFT, total turn, CRUD apply, OCR inference, and per-tool execution times.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "job_id": { "type": "string" },
                        "last_n": { "type": "integer", "default": 30 }
                    }
                }
            },
            {
                "name": "usage_summary",
                "description": "Return daily UsageLedger token breakdown (input, cache_read, cache_write, output, reasoning, gross vs net paid USD, and Daily Free Quota).",
                "inputSchema": { "type": "object", "properties": {} }
            },
            {
                "name": "clipboard_files",
                "description": "Read local file paths currently copied on the Windows Explorer clipboard (CF_HDROP) in < 1 ms.",
                "inputSchema": { "type": "object", "properties": {} }
            },
            {
                "name": "review_accept_change",
                "description": "Accept ('Keep') a specific hunk baseline or an entire modified/created file during Interactive Visual Review.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "file_path": { "type": "string" },
                        "backup_id": { "type": "string" },
                        "backup_ids": { "type": "array", "items": { "type": "string" } },
                        "baseline_content": { "type": "string" }
                    },
                    "required": ["file_path"]
                }
            },
            {
                "name": "inline_complete",
                "description": "Settings-only optional Fill-in-the-Middle (FIM) inline Ghost-Text code completion (0 tokens when fim_enabled=false; non-blocking >=200K/day token warning).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string" },
                        "language": { "type": "string" },
                        "prefix": { "type": "string" },
                        "suffix": { "type": "string" }
                    },
                    "required": ["prefix"]
                }
            },
            {
                "name": "get_fim_status",
                "description": "Return current Settings-only Inline Code Suggestions configuration and today's FIM token usage & warning state.",
                "inputSchema": { "type": "object", "properties": {} }
            },
            {
                "name": "set_fim_config",
                "description": "Update Settings-only Inline Code Suggestions toggle, model preference, and daily warning threshold.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "enabled": { "type": "boolean" },
                        "model": { "type": "string" },
                        "warn_threshold_tokens": { "type": "integer" }
                    }
                }
            }
        ]
    })
}

fn resolve_ws(ctx: &McpServerContext, args: &Value, session_ws: Option<&PathBuf>) -> PathBuf {
    args.get("workspace")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| session_ws.cloned())
        .unwrap_or_else(|| ctx.default_workspace.clone())
}

pub async fn dispatch_tool(
    ctx: &Arc<McpServerContext>,
    name: &str,
    args: Value,
    session_ws: Option<&PathBuf>,
    notify_tx: Option<mpsc::UnboundedSender<String>>,
) -> Result<Value, (i64, String)> {
    dispatch_tool_with_cancel(ctx, name, args, session_ws, notify_tx, None).await
}

pub async fn dispatch_tool_with_cancel(
    ctx: &Arc<McpServerContext>,
    name: &str,
    args: Value,
    session_ws: Option<&PathBuf>,
    notify_tx: Option<mpsc::UnboundedSender<String>>,
    conn_cancel: Option<CancellationToken>,
) -> Result<Value, (i64, String)> {
    let ws = resolve_ws(ctx, &args, session_ws);
    match name {
        "list_capabilities" => {
            let runtime = ctx.config.get();
            let ws_health = ws.clone();
            let health = tokio::task::spawn_blocking(move || crud::tool_health(&ws_health))
                .await
                .unwrap_or_else(|_| json!({}));
            let endpoints: Vec<Value> = runtime
                .providers
                .endpoints
                .iter()
                .map(|e| {
                    let resolved = ctx.vault.resolve_endpoint_key(e);
                    json!({
                        "id": e.id,
                        "display_name": e.display_name,
                        "protocol": e.protocol,
                        "base_url": e.base_url,
                        "enabled": e.enabled,
                        "key_configured": resolved.is_some(),
                        "masked_key": resolved.map(|s| s.masked()),
                        "default_model": e.default_model,
                        "cache_mode": e.cache_mode,
                        "context_window": e.context_window,
                        "max_concurrency": e.max_concurrency,
                        "discovered_models": e.discovered_models,
                    })
                })
                .collect();
            let active_ep = runtime
                .providers
                .endpoints
                .iter()
                .find(|e| e.id.eq_ignore_ascii_case(&runtime.system.orchestrator_provider))
                .or_else(|| runtime.providers.endpoints.iter().find(|e| e.enabled));
            let active_ctx_win = active_ep
                .map(|e| e.effective_context_window(&runtime.system.orchestrator_model))
                .unwrap_or(1_000_000);
            let active_cache_mode = active_ep
                .map(|e| e.effective_cache_mode(&runtime.system.orchestrator_model))
                .unwrap_or(CacheMode::Auto);
            let ceiling = runtime
                .system
                .effective_compaction_ceiling(active_ctx_win, active_cache_mode);
            let total_ready = endpoints
                .iter()
                .filter(|e| {
                    e["enabled"].as_bool().unwrap_or(false)
                        && e["key_configured"].as_bool().unwrap_or(false)
                })
                .count();
            Ok(json!({
                "app_version": harness_core::APP_VERSION,
                "app_active": true,
                "config_root": ctx.default_workspace.display().to_string(),
                "transport_mode": "api_native",
                "master_switch": runtime.system.master_switch,
                "auto_mcp_delegation": runtime.system.auto_mcp_delegation,
                "total_slots": total_ready,
                "idle": total_ready,
                "busy": ctx.active_cancels.lock().await.len(),
                "worker_write_mode": runtime.system.worker_write_mode,
                "allow_worker_shell": runtime.system.allow_worker_shell,
                "safe_cmd_gate": runtime.system.safe_cmd_gate,
                "lead_worker_enabled": runtime.system.lead_worker_enabled,
                "orchestrator_provider": runtime.system.orchestrator_provider,
                "orchestrator_model": runtime.system.orchestrator_model,
                "orchestrator_effort": runtime.system.orchestrator_effort,
                "worker_provider": runtime.system.worker_provider,
                "worker_model": runtime.system.worker_model,
                "worker_effort": runtime.system.worker_effort,
                "compaction_model": runtime.system.compaction_model,
                "vision_model": runtime.system.vision_model,
                "emergency_fallback_model": runtime.system.emergency_fallback_model,
                "cache_mode": active_cache_mode,
                "compaction_ceiling": ceiling,
                "context_compact_tokens": runtime.system.context_compact_tokens,
                "no_cache_compact_tokens": runtime.system.no_cache_compact_tokens,
                "daily_budget_usd": runtime.system.daily_budget_usd,
                "stt_language": runtime.system.stt_language,
                "prompt_delivery_mode": runtime.system.prompt_delivery_mode,
                "active_model": runtime.system.active_model,
                "active_effort": runtime.system.active_effort,
                "notify_on_complete": runtime.system.notify_on_complete,
                "notify_sound": runtime.system.notify_sound,
                "image_model": runtime.system.image_model,
                "max_subagent_turns": runtime.system.max_subagent_turns,
                "max_schedule_turns": runtime.system.max_schedule_turns,
                "unlimited_tool_turns": runtime.system.unlimited_tool_turns,
                "max_worker_tool_turns": runtime.system.max_worker_tool_turns,
                "ui_theme": runtime.system.ui_theme,
                "ui_accent": runtime.system.ui_accent,
                "ui_bg": runtime.system.ui_bg,
                "ui_style": runtime.system.ui_style,
                "mascot_enabled": runtime.system.mascot_enabled,
                "mascot_roaming": runtime.system.mascot_roaming,
                "mascot_speech_bubbles": runtime.system.mascot_speech_bubbles,
                "mascot_skin": runtime.system.mascot_skin,
                "mascot_hair": runtime.system.mascot_hair,
                "mascot_cosmetics": runtime.system.mascot_cosmetics,
                "mascot_scale": runtime.system.mascot_scale,
                "mascot_lang": runtime.system.mascot_lang,
                "mascot_sync_theme": runtime.system.mascot_sync_theme,
                "mascot_part_colors": runtime.system.mascot_part_colors,
                "fim_enabled": runtime.system.fim_enabled,
                "fim_model": runtime.system.fim_model,
                "fim_warn_threshold_tokens": runtime.system.fim_warn_threshold_tokens,
                "fim_status": ctx
                    .current_engine()
                    .await
                    .usage_ledger
                    .lock()
                    .map(|l| {
                        l.fim_status_today(
                            chrono::Utc::now(),
                            runtime.system.fim_warn_threshold_tokens,
                        )
                    })
                    .ok(),
                "mcp_tools_count": tool_catalog()["tools"].as_array().map(|a| a.len()).unwrap_or(0),
                "core_tools_count": llm_client::tool_registry::core_tool_definitions().len(),
                "ocr_available": health["ocr_available"],
                "ocr_engine": health["ocr_engine"],
                "stt_available": health["stt_available"],
                "stt_engine": health["stt_engine"],
                "bg_processes": crud::list_active_bg_processes(),
                "recipes_count": discover_recipes(&ws).len(),
                "schedules_count": SchedulerRegistry::for_workspace(&ws).list().len(),
                "skills_count": crud::list_reef_skills_catalog(Some(&ws)).skills.len(),
                "artifacts_count": std::fs::read_dir(ws.join("agent-workspace").join("artifacts")).map(|rd| rd.flatten().filter(|e| e.path().is_file()).count()).unwrap_or(0),
                "endpoints": endpoints,
                "presets": builtin_gateway_presets(),
            }))
        }
        "tool_health" => Ok(crud::tool_health(&ws)),
        "scan_workspace" => {
            let max_depth = args
                .get("max_depth")
                .and_then(Value::as_u64)
                .unwrap_or(4) as usize;
            let max_entries = args
                .get("max_entries")
                .and_then(Value::as_u64)
                .unwrap_or(400) as usize;
            Ok(crud::scan_workspace(&ws, max_depth, max_entries))
        }
        "workspace_snapshot" => {
            let sections = args
                .get("sections")
                .and_then(Value::as_str)
                .unwrap_or("git,bg,backups");
            Ok(crud::workspace_snapshot(&ws, sections))
        }
        "auth_list_keys" => {
            let keys: Vec<Value> = ctx
                .vault
                .list_masked()
                .map_err(|e| (-32000, e.to_string()))?
                .into_iter()
                .map(|(id, masked)| json!({ "key_id": id, "masked": masked }))
                .collect();
            Ok(json!({
                "vault_path": ctx.vault.path(),
                "keys": keys,
                "presets": builtin_gateway_presets(),
            }))
        }
        "auth_remove_key" => {
            let key_id = args
                .get("key_id")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing key_id".into()))?;
            let removed = ctx
                .vault
                .delete(key_id)
                .map_err(|e| (-32000, e.to_string()))?;
            ctx.rebuild_engine_pool().await;
            Ok(json!({ "key_id": key_id, "removed": removed }))
        }
        "auth_add_key" => {
            let api_key = args
                .get("api_key")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or((-32602, "api_key must not be empty".into()))?;
            let preset_name = args
                .get("preset")
                .and_then(Value::as_str)
                .unwrap_or("meoai");
            let preset = find_preset(preset_name);
            let ep_id = args
                .get("endpoint_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| preset.as_ref().map(|p| p.id.to_string()))
                .unwrap_or_else(|| preset_name.to_ascii_lowercase());
            let base_url = args
                .get("base_url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| preset.as_ref().map(|p| p.base_url.to_string()))
                .ok_or((-32602, "base_url required for custom gateway".into()))?;
            let protocol = match args.get("protocol").and_then(Value::as_str) {
                Some("open_ai_compat") | Some("openai") => ApiWireProtocol::OpenAiCompat,
                Some("anthropic_messages") | Some("anthropic") => {
                    ApiWireProtocol::AnthropicMessages
                }
                Some("gemini_generate") | Some("gemini") => ApiWireProtocol::GeminiGenerate,
                _ => preset
                    .as_ref()
                    .map(|p| p.preferred_protocol)
                    .unwrap_or(ApiWireProtocol::OpenAiCompat),
            };
            let auth_scheme = match protocol {
                ApiWireProtocol::AnthropicMessages => AuthScheme::XApiKey,
                ApiWireProtocol::GeminiGenerate => AuthScheme::QueryParam,
                ApiWireProtocol::OpenAiCompat => AuthScheme::Bearer,
            };

            let masked = ctx
                .vault
                .set(&ep_id, api_key)
                .map_err(|e| (-32000, e.to_string()))?;

            let discovered = match discover_models(&base_url, api_key, auth_scheme).await {
                Ok(v) => v,
                Err(_) => discover_models(&base_url, api_key, AuthScheme::Bearer)
                    .await
                    .unwrap_or_default(),
            };
            let roles = auto_assign_roles(&discovered);

            let mut runtime = ctx.config.get();
            let model_ids: Vec<String> = discovered.iter().map(|m| m.id.clone()).collect();
            let default_model = roles
                .as_ref()
                .map(|r| r.lead_model.clone())
                .or_else(|| model_ids.first().cloned())
                .unwrap_or_else(|| "deepseek/deepseek-v4.1-flash-1214".into());
            let max_ctx = discovered
                .iter()
                .map(|m| m.context_window)
                .max()
                .unwrap_or(1_000_000);
            let max_out = discovered
                .iter()
                .map(|m| m.max_output_tokens)
                .max()
                .unwrap_or(16_384);

            if let Some(existing) = runtime
                .providers
                .endpoints
                .iter_mut()
                .find(|e| e.id.eq_ignore_ascii_case(&ep_id))
            {
                existing.base_url = base_url.clone();
                existing.protocol = protocol;
                existing.auth_scheme = auth_scheme;
                existing.vault_key_id = Some(ep_id.clone());
                existing.api_key = None;
                existing.enabled = true;
                existing.default_model = default_model.clone();
                existing.models = model_ids;
                existing.discovered_models = discovered.clone();
                existing.context_window = max_ctx;
                existing.max_output_tokens = max_out;
            } else {
                runtime.providers.endpoints.push(ApiProviderEndpoint {
                    id: ep_id.clone(),
                    display_name: preset
                        .as_ref()
                        .map(|p| p.display_name.to_string())
                        .unwrap_or_else(|| ep_id.clone()),
                    protocol,
                    auth_scheme,
                    base_url: base_url.clone(),
                    vault_key_id: Some(ep_id.clone()),
                    api_key_env: preset
                        .as_ref()
                        .map(|p| p.api_key_env.to_string())
                        .unwrap_or_else(|| format!("{}_API_KEY", ep_id.to_ascii_uppercase())),
                    api_key: None,
                    default_model,
                    models: model_ids,
                    discovered_models: discovered.clone(),
                    max_concurrency: 6,
                    priority: 100,
                    enabled: true,
                    prompt_caching: true,
                    cache_mode: CacheMode::Auto,
                    preserve_reasoning_content: true,
                    glm_clear_thinking: None,
                    context_window: max_ctx,
                    max_output_tokens: max_out,
                    ..Default::default()
                });
            }
            if let Some(r) = &roles {
                runtime.system.orchestrator_provider = ep_id.clone();
                runtime.system.orchestrator_model = r.lead_model.clone();
                runtime.system.worker_provider = ep_id.clone();
                runtime.system.worker_model = r.worker_model.clone();
                runtime.system.compaction_provider = ep_id.clone();
                runtime.system.compaction_model = r.compaction_model.clone();
                runtime.system.vision_provider = ep_id.clone();
                runtime.system.vision_model = r.vision_model.clone();
            }
            ctx.config
                .update_and_save(runtime)
                .map_err(|e| (-32000, e.to_string()))?;
            ctx.rebuild_engine_pool().await;

            Ok(json!({
                "ok": true,
                "endpoint_id": ep_id,
                "masked_key": masked,
                "protocol": protocol,
                "discovered_count": discovered.len(),
                "models": discovered,
                "auto_roles": roles,
            }))
        }
        "discover_models" => {
            let filter = args.get("endpoint_id").and_then(Value::as_str);
            let mut runtime = ctx.config.get();
            let mut out = Vec::new();
            for ep in &mut runtime.providers.endpoints {
                if let Some(want) = filter {
                    if !ep.id.eq_ignore_ascii_case(want) {
                        continue;
                    }
                } else if !ep.enabled {
                    continue;
                }
                if let Some(k) = ctx.vault.resolve_endpoint_key(ep) {
                    if let Ok(models) = discover_models(&ep.base_url, k.expose(), ep.auth_scheme).await
                    {
                        ep.models = models.iter().map(|m| m.id.clone()).collect();
                        ep.discovered_models = models.clone();
                        out.push(json!({ "endpoint_id": ep.id, "models": models }));
                    }
                }
            }
            let _ = ctx.config.update_and_save(runtime);
            ctx.rebuild_engine_pool().await;
            Ok(json!({ "endpoints": out }))
        }
        "probe_cache" => {
            let ep_filter = args.get("endpoint_id").and_then(Value::as_str);
            let model_filter = args.get("model_id").and_then(Value::as_str);
            let mut runtime = ctx.config.get();
            let mut reports = Vec::new();
            for ep in &mut runtime.providers.endpoints {
                if let Some(want) = ep_filter {
                    if !ep.id.eq_ignore_ascii_case(want) {
                        continue;
                    }
                } else if !ep.enabled {
                    continue;
                }
                let mid = model_filter
                    .map(str::to_string)
                    .unwrap_or_else(|| ep.default_model.clone());
                let rep = probe_model_cache(ep, &mid)
                    .await
                    .map_err(|e| (-32000, e.to_string()))?;
                if let Some(dm) = ep
                    .discovered_models
                    .iter_mut()
                    .find(|m| m.id.eq_ignore_ascii_case(&mid))
                {
                    dm.measured_cache_mode = rep.detected_cache_mode;
                }
                ep.cache_mode = rep.detected_cache_mode;
                reports.push(rep);
            }
            let _ = ctx.config.update_and_save(runtime);
            ctx.rebuild_engine_pool().await;
            Ok(json!({ "reports": reports }))
        }
        "set_runtime_config" => {
            let mut runtime = ctx.config.get();
            if let Some(v) = args.get("orchestrator_provider").and_then(Value::as_str) {
                runtime.system.orchestrator_provider = v.to_string();
            }
            if let Some(v) = args.get("orchestrator_model").and_then(Value::as_str) {
                runtime.system.orchestrator_model = v.to_string();
            }
            if let Some(v) = args.get("orchestrator_effort").and_then(Value::as_str) {
                runtime.system.orchestrator_effort = harness_core::config::EffortLevel::parse_str(v).as_str().to_string();
            }
            if let Some(v) = args.get("worker_provider").and_then(Value::as_str) {
                runtime.system.worker_provider = v.to_string();
            }
            if let Some(v) = args.get("worker_model").and_then(Value::as_str) {
                runtime.system.worker_model = v.to_string();
            }
            if let Some(v) = args.get("worker_effort").and_then(Value::as_str) {
                runtime.system.worker_effort = harness_core::config::EffortLevel::parse_str(v).as_str().to_string();
            }
            if let Some(v) = args.get("compaction_model").and_then(Value::as_str) {
                runtime.system.compaction_model = v.to_string();
            }
            if let Some(v) = args.get("vision_model").and_then(Value::as_str) {
                runtime.system.vision_model = v.to_string();
            }
            if let Some(v) = args.get("emergency_fallback_model").and_then(Value::as_str) {
                runtime.system.emergency_fallback_model = v.trim().to_string();
            }
            if let Some(eff_map) = args.get("model_efforts").and_then(Value::as_object) {
                for ep in &mut runtime.providers.endpoints {
                    for dm in &mut ep.discovered_models {
                        if let Some(ev) = eff_map.get(&dm.id).and_then(Value::as_str) {
                            let lvl = harness_core::config::EffortLevel::parse_str(ev);
                            dm.effort_override = if lvl.is_default() {
                                None
                            } else {
                                Some(lvl.as_str().to_string())
                            };
                        }
                    }
                }
            }
            if let Some(v) = args.get("lead_worker_enabled").and_then(Value::as_bool) {
                runtime.system.lead_worker_enabled = v;
            }
            if let Some(v) = args.get("context_compact_tokens").and_then(Value::as_u64) {
                runtime.system.context_compact_tokens = v.clamp(24_000, 512_000);
            }
            if let Some(v) = args.get("no_cache_compact_tokens").and_then(Value::as_u64) {
                runtime.system.no_cache_compact_tokens = v.clamp(16_384, 512_000);
            }
            if let Some(v) = args.get("allow_worker_shell").and_then(Value::as_bool) {
                runtime.system.allow_worker_shell = v;
            }
            if let Some(v) = args.get("safe_cmd_gate").and_then(Value::as_bool) {
                runtime.system.safe_cmd_gate = v;
            }
            if let Some(v) = args.get("daily_budget_usd").and_then(Value::as_f64) {
                runtime.system.daily_budget_usd = v.max(0.0);
            }
            if let Some(v) = args.get("stt_language").and_then(Value::as_str) {
                let clean = v.trim().to_ascii_lowercase();
                if matches!(clean.as_str(), "auto" | "vi" | "en") {
                    runtime.system.stt_language = clean;
                }
            }
            if let Some(v) = args.get("prompt_delivery_mode").and_then(Value::as_str) {
                let clean = v.trim().to_ascii_lowercase();
                if matches!(clean.as_str(), "queue" | "direct") {
                    runtime.system.prompt_delivery_mode = clean;
                }
            }
            if let Some(v) = args.get("active_model").and_then(Value::as_str) {
                runtime.system.active_model = v.trim().to_string();
            }
            if let Some(v) = args.get("active_effort").and_then(Value::as_str) {
                let clean = v.trim().to_ascii_lowercase();
                if clean.is_empty()
                    || matches!(
                        clean.as_str(),
                        "default" | "off" | "low" | "medium" | "high" | "max"
                    )
                {
                    runtime.system.active_effort = clean;
                }
            }
            if let Some(v) = args.get("notify_on_complete").and_then(Value::as_bool) {
                runtime.system.notify_on_complete = v;
            }
            if let Some(v) = args.get("notify_sound").and_then(Value::as_bool) {
                runtime.system.notify_sound = v;
            }
            if let Some(v) = args.get("image_model").and_then(Value::as_str) {
                runtime.system.image_model = v.trim().to_string();
            }
            if let Some(v) = args.get("max_subagent_turns").and_then(Value::as_u64) {
                runtime.system.max_subagent_turns = (v as u32).clamp(4, 128);
            }
            if let Some(v) = args.get("max_schedule_turns").and_then(Value::as_u64) {
                runtime.system.max_schedule_turns = (v as u32).clamp(4, 128);
            }
            if let Some(v) = args.get("unlimited_tool_turns").and_then(Value::as_bool) {
                runtime.system.unlimited_tool_turns = v;
            }
            if let Some(v) = args.get("max_worker_tool_turns").and_then(Value::as_u64) {
                runtime.system.max_worker_tool_turns = v as u32;
                runtime.system.unlimited_tool_turns = v == 0;
            }
            if let Some(v) = args.get("ui_theme").and_then(Value::as_str) {
                let clean = v.trim().to_ascii_lowercase();
                if matches!(clean.as_str(), "obsidian" | "emerald" | "amethyst" | "crimson" | "amber" | "daylight") {
                    runtime.system.ui_theme = clean;
                }
            }
            if let Some(v) = args.get("ui_accent").and_then(Value::as_str) {
                let clean = v.trim();
                if clean.is_empty()
                    || (clean.len() == 7
                        && clean.starts_with('#')
                        && clean[1..].chars().all(|c| c.is_ascii_hexdigit()))
                {
                    runtime.system.ui_accent = clean.to_string();
                }
            }
            if let Some(v) = args.get("ui_bg").and_then(Value::as_str) {
                let clean = v.trim();
                if clean.is_empty()
                    || (clean.len() == 7
                        && clean.starts_with('#')
                        && clean[1..].chars().all(|c| c.is_ascii_hexdigit()))
                {
                    runtime.system.ui_bg = clean.to_string();
                }
            }
            if let Some(v) = args.get("ui_style").and_then(Value::as_str) {
                let clean = v.trim().to_ascii_lowercase();
                if matches!(clean.as_str(), "standard" | "pixel") {
                    runtime.system.ui_style = clean;
                }
            }
            if let Some(v) = args.get("mascot_enabled").and_then(Value::as_bool) {
                runtime.system.mascot_enabled = v;
            }
            if let Some(v) = args.get("mascot_roaming").and_then(Value::as_bool) {
                runtime.system.mascot_roaming = v;
            }
            if let Some(v) = args.get("mascot_speech_bubbles").and_then(Value::as_bool) {
                runtime.system.mascot_speech_bubbles = v;
            }
            if let Some(v) = args.get("mascot_skin").and_then(Value::as_str) {
                let clean = v.trim().to_ascii_lowercase();
                if matches!(
                    clean.as_str(),
                    "techwear" | "hoodie" | "haori" | "cafe" | "sailor" | "pajama" | "cardigan"
                ) {
                    runtime.system.mascot_skin = clean;
                }
            }
            if let Some(v) = args.get("mascot_hair").and_then(Value::as_str) {
                let clean = v.trim().to_ascii_lowercase();
                if matches!(
                    clean.as_str(),
                    "long_wave" | "short_bob" | "twin_tails" | "high_ponytail"
                ) {
                    runtime.system.mascot_hair = clean;
                }
            }
            if let Some(arr) = args.get("mascot_cosmetics").and_then(Value::as_array) {
                let allowed = [
                    "glasses",
                    "shades",
                    "halo",
                    "bow",
                    "scarf",
                    "headphones",
                    "beret",
                    "star_clip",
                ];
                let mut next = Vec::new();
                for item in arr {
                    if let Some(s) = item.as_str() {
                        let clean = s.trim().to_ascii_lowercase();
                        if allowed.contains(&clean.as_str()) && !next.contains(&clean) {
                            next.push(clean);
                        }
                    }
                }
                runtime.system.mascot_cosmetics = next;
            }
            if let Some(v) = args.get("mascot_scale").and_then(Value::as_u64) {
                runtime.system.mascot_scale = if v == 1 || v == 2 {
                    v as u8
                } else {
                    v.clamp(64, 240) as u8
                };
            }
            if let Some(s) = args.get("mascot_lang").and_then(Value::as_str) {
                let norm = s.trim().to_ascii_lowercase();
                if matches!(norm.as_str(), "auto" | "vi" | "en") {
                    runtime.system.mascot_lang = norm;
                }
            }
            if let Some(v) = args.get("mascot_sync_theme").and_then(Value::as_bool) {
                runtime.system.mascot_sync_theme = v;
            }
            if let Some(obj) = args.get("mascot_part_colors").and_then(Value::as_object) {
                let allowed_parts = ["hair", "outfit", "horns", "tail", "cosmetic"];
                for (k, val) in obj {
                    let key = k.trim().to_ascii_lowercase();
                    if !allowed_parts.contains(&key.as_str()) {
                        continue;
                    }
                    if val.is_null() {
                        runtime.system.mascot_part_colors.remove(&key);
                    } else if let Some(s) = val.as_str() {
                        let clean = s.trim();
                        if clean.is_empty() {
                            runtime.system.mascot_part_colors.remove(&key);
                        } else if clean.len() == 7
                            && clean.starts_with('#')
                            && clean[1..].chars().all(|c| c.is_ascii_hexdigit())
                        {
                            runtime.system.mascot_part_colors.insert(key, clean.to_string());
                        }
                    }
                }
            }
            if let Some(v) = args.get("worker_write_mode").and_then(Value::as_str) {
                runtime.system.worker_write_mode = match v {
                    "staged" => harness_core::config::WorkerWriteMode::Staged,
                    _ => harness_core::config::WorkerWriteMode::AutonomousCrud,
                };
            }
            if let Some(v) = args.get("fim_enabled").and_then(Value::as_bool) {
                runtime.system.fim_enabled = v;
            }
            if let Some(v) = args.get("fim_model").and_then(Value::as_str) {
                runtime.system.fim_model = v.trim().to_string();
            }
            if let Some(v) = args.get("fim_warn_threshold_tokens").and_then(Value::as_u64) {
                runtime.system.fim_warn_threshold_tokens = v.clamp(10_000, 10_000_000);
            }
            ctx.config
                .update_and_save(runtime.clone())
                .map_err(|e| (-32000, e.to_string()))?;
            ctx.rebuild_engine_pool().await;
            Ok(json!({ "ok": true, "system": runtime.system }))
        }
        "agent_run" => {
            let prompt = args
                .get("prompt")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing prompt".into()))?
                .to_string();
            let session_id = args
                .get("session_id")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("sess_{}", ulid::Ulid::new()));
            let mode = match args.get("mode").and_then(Value::as_str).unwrap_or("act") {
                "plan" => AgentMode::Plan,
                "pc_ops" | "pc" => AgentMode::PcOps,
                "debug" => AgentMode::Debug,
                "research" => AgentMode::Research,
                _ => AgentMode::Act,
            };
            let images: Vec<ImageAttachment> = args
                .get("images")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();

            let (
                prior_messages,
                prior_seen_reads,
                prior_turn_offset,
                prior_frozen_ws,
                prior_approved_cmds,
                prior_plan_steps,
            ) = {
                let mut guard = ctx.sessions.lock().await;
                if let Some(st) = guard.get_mut(&session_id) {
                    // I-07: If previous turn paused on `safe_cmd_gate` and user chose Allow, unlock that command
                    // (both exact string and normalized primary segment before `;` in case LLM tweaks exit-code echo).
                    if let Some(pending_cmd) = st.pending_safe_cmd.take() {
                        let p_low = prompt.trim().to_ascii_lowercase();
                        let approved = p_low.contains("allow")
                            || p_low.starts_with("1.")
                            || p_low == "1"
                            || p_low == "yes"
                            || p_low.contains("cho phép")
                            || p_low.contains("đồng ý");
                        if approved {
                            let primary = pending_cmd
                                .split(';')
                                .next()
                                .unwrap_or(&pending_cmd)
                                .trim()
                                .to_ascii_lowercase();
                            st.approved_commands.insert(pending_cmd);
                            if !primary.is_empty() {
                                st.approved_commands.insert(primary);
                            }
                        }
                    }
                    (
                        st.messages.clone(),
                        st.seen_reads.clone(),
                        st.cumulative_turns,
                        st.frozen_workspace_block.clone(),
                        st.approved_commands.clone(),
                        st.plan_steps.clone(),
                    )
                } else {
                    Default::default()
                }
            };

            let engine = ctx.current_engine().await;
            let cancel = conn_cancel
                .as_ref()
                .map(|c| c.child_token())
                .unwrap_or_else(CancellationToken::new);
            // Consume any early-cancel tombstone issued milliseconds before agent_run registered
            {
                let mut pend = ctx.pending_cancels.lock().await;
                if let Some(ts) = pend.remove(&session_id) {
                    if ts.elapsed() < std::time::Duration::from_secs(6) {
                        cancel.cancel();
                    }
                }
                pend.retain(|_, t| t.elapsed() < std::time::Duration::from_secs(10));
            }
            let my_run_seq = ctx.run_seq.fetch_add(1, Ordering::SeqCst);
            let steer_queue = Arc::new(std::sync::Mutex::new(
                std::collections::VecDeque::<agent_engine::SteerMessage>::new(),
            ));
            {
                let mut ac = ctx.active_cancels.lock().await;
                if let Some((_prev_seq, prev_tok)) =
                    ac.insert(session_id.clone(), (my_run_seq, cancel.clone()))
                {
                    // Ensure any previous winding-down run on the same session aborts immediately.
                    prev_tok.cancel();
                }
            }
            ctx.active_steers
                .lock()
                .await
                .insert(session_id.clone(), Arc::clone(&steer_queue));

            let root_job_id = format!("job_{}", ulid::Ulid::new());
            let forwarder = if let Some(tx) = notify_tx {
                let mut rx = engine.subscribe();
                let sid = session_id.clone();
                let expected_job_id = root_job_id.clone();
                Some(tokio::spawn(async move {
                    while let Ok(ev) = rx.recv().await {
                        let ev_job_id = match &ev {
                            agent_engine::AgentEvent::JobStarted { job_id, .. }
                            | agent_engine::AgentEvent::FocusUpdated { job_id, .. }
                            | agent_engine::AgentEvent::TurnStarted { job_id, .. }
                            | agent_engine::AgentEvent::Stream { job_id, .. }
                            | agent_engine::AgentEvent::ToolExecuted { job_id, .. }
                            | agent_engine::AgentEvent::PlanUpdated { job_id, .. }
                            | agent_engine::AgentEvent::ArtifactWritten { job_id, .. }
                            | agent_engine::AgentEvent::AskUser { job_id, .. }
                            | agent_engine::AgentEvent::Compacted { job_id, .. }
                            | agent_engine::AgentEvent::SubAgentCompleted { job_id, .. }
                            | agent_engine::AgentEvent::MediaAttached { job_id, .. }
                            | agent_engine::AgentEvent::WidgetRendered { job_id, .. }
                            | agent_engine::AgentEvent::AgentMessage { job_id, .. }
                            | agent_engine::AgentEvent::MascotAction { job_id, .. }
                            | agent_engine::AgentEvent::SteeringApplied { job_id, .. }
                            | agent_engine::AgentEvent::JobCompleted { job_id, .. }
                            | agent_engine::AgentEvent::JobFailed { job_id, .. } => Some(job_id.as_str()),
                            agent_engine::AgentEvent::ScheduleTriggered { .. } => None,
                        };
                        if let Some(cur_id) = ev_job_id {
                            if cur_id != expected_job_id.as_str() {
                                // Strictly filter to this run's pre-assigned root_job_id from event #0:
                                // prevents concurrent multi-window cross-talk AND child sub-agent leakage.
                                continue;
                            }
                        }
                        let is_terminal = matches!(
                            ev,
                            agent_engine::AgentEvent::JobCompleted { .. }
                                | agent_engine::AgentEvent::JobFailed { .. }
                        );
                        let notif = json!({
                            "jsonrpc": "2.0",
                            "method": "notifications/reef/event",
                            "params": {
                                "session_id": sid,
                                "data": ev,
                            }
                        });
                        if let Ok(line) = serde_json::to_string(&notif) {
                            let _ = tx.send(line);
                        }
                        if is_terminal {
                            break;
                        }
                    }
                }))
            } else {
                None
            };

            let mut req = AgentRunRequest::simple(ws.clone(), prompt);
            req.job_id_override = Some(root_job_id);
            req.session_id = Some(session_id.clone());
            req.prior_messages = prior_messages;
            req.seen_reads = prior_seen_reads;
            req.turn_offset = prior_turn_offset;
            req.frozen_workspace_block = prior_frozen_ws;
            req.approved_commands = prior_approved_cmds;
            req.prior_plan_steps = prior_plan_steps;
            req.agent_mode = mode;
            req.apply_mode = ApplyMode::from(ctx.config.get().system.worker_write_mode);
            req.provider_hint = args
                .get("provider")
                .and_then(Value::as_str)
                .map(str::to_string);
            req.model_override = args
                .get("model")
                .and_then(Value::as_str)
                .map(str::to_string);
            req.reasoning_effort = args
                .get("effort")
                .or_else(|| args.get("reasoning_effort"))
                .and_then(Value::as_str)
                .map(str::to_string);
            req.planner_model = args
                .get("planner_model")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string);
            req.planner_effort = args
                .get("planner_effort")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string);
            req.executor_model = args
                .get("executor_model")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string);
            req.executor_effort = args
                .get("executor_effort")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string);
            req.max_turns = args
                .get("max_turns")
                .and_then(Value::as_u64)
                .map(|n| n as u32);
            req.read_files = args
                .get("read_files")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            if let Some(wf) = args.get("write_files").and_then(Value::as_array) {
                let parsed: Vec<String> = wf
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect();
                if !parsed.is_empty() {
                    req.write_files = parsed;
                }
            }
            req.images = images;
            req.active_file = args
                .get("active_file")
                .and_then(Value::as_str)
                .map(str::to_string);
            req.active_selection = args
                .get("active_selection")
                .and_then(Value::as_str)
                .map(str::to_string);

            // U-04 Transactional Per-Turn Checkpoint: even if the user hits Stop/Cancel or a
            // fatal upstream outage fires mid-task, persist ALL completed tool turns, file diffs,
            // backup_ids, and sanitized history cleanly so follow-up "continue" never loses work!
            let live_cp = Arc::new(std::sync::Mutex::new(
                agent_engine::LiveTurnCheckpoint::default(),
            ));
            req.live_checkpoint = Some(Arc::clone(&live_cp));
            req.steer_queue = Some(Arc::clone(&steer_queue));

            let res = engine.run(req, cancel).await;
            let is_superseded = {
                let mut ac = ctx.active_cancels.lock().await;
                match ac.get(&session_id) {
                    Some((cur_seq, _)) if *cur_seq == my_run_seq => {
                        ac.remove(&session_id);
                        false
                    }
                    Some(_) => true,
                    None => false,
                }
            };
            {
                let mut st_map = ctx.active_steers.lock().await;
                if let Some(cur) = st_map.get(&session_id) {
                    if Arc::ptr_eq(cur, &steer_queue) {
                        st_map.remove(&session_id);
                    }
                }
            }
            if let Some(h) = forwarder {
                let _ = tokio::time::timeout(std::time::Duration::from_millis(80), h).await;
            }

            let run_res = match res {
                Ok(r) => r,
                Err(err) => {
                    let snap = live_cp.lock().map(|g| g.clone()).unwrap_or_default();
                    let is_cancel = matches!(
                        err,
                        agent_engine::EngineError::Llm(llm_client::LlmError::Cancelled)
                    );
                    if !is_superseded && !snap.messages.is_empty() {
                        let should_persist = {
                            let mut guard = ctx.sessions.lock().await;
                            let st = guard.entry(session_id.clone()).or_default();
                            apply_interrupted_checkpoint_to_session(
                                st,
                                &snap,
                                is_cancel,
                                &err.to_string(),
                            )
                        };
                        if should_persist {
                            let (title_seed, pm, pu, pf, pb, pt) = {
                                let guard = ctx.sessions.lock().await;
                                if let Some(st) = guard.get(&session_id) {
                                    let title_seed = st
                                        .messages
                                        .iter()
                                        .find(|m| {
                                            matches!(m.role, llm_client::ChatRole::User)
                                                && !m.content.trim().is_empty()
                                        })
                                        .map(|m| sanitize_session_title(&m.content, &session_id))
                                        .unwrap_or_else(|| session_id.clone());
                                    (
                                        title_seed,
                                        st.messages.clone(),
                                        st.total_usage.clone(),
                                        st.applied_files.clone(),
                                        st.backup_ids.clone(),
                                        st.last_prompt_tokens,
                                    )
                                } else {
                                    (
                                        session_id.clone(),
                                        Vec::new(),
                                        TokenUsage::default(),
                                        Vec::new(),
                                        Vec::new(),
                                        0,
                                    )
                                }
                            };
                            if !pm.is_empty() {
                                persist_session_to_disk(
                                    &ws,
                                    &session_id,
                                    &title_seed,
                                    snap.executed_model.as_deref().unwrap_or(""),
                                    &pm,
                                    &pu,
                                    pt,
                                    &pf,
                                    &pb,
                                );
                            }
                        }
                    }
                    return Err((-32000, err.to_string()));
                }
            };

            let file_diffs = if !run_res.envelope.backup_ids.is_empty() {
                crud::inspect_backup_diffs(&ws, &run_res.envelope.backup_ids)
            } else {
                Vec::new()
            };

            // Update live session state & persist to agent-workspace/sessions/<session_id>/
            let title_seed = run_res
                .messages
                .iter()
                .find(|m| matches!(m.role, llm_client::ChatRole::User) && !m.content.trim().is_empty())
                .map(|m| sanitize_session_title(&m.content, &session_id))
                .unwrap_or_else(|| session_id.clone());
            let (persisted_msgs, persisted_usage, persisted_files, persisted_backups, persisted_prompt_tok) = {
                let mut guard = ctx.sessions.lock().await;
                let st = guard.entry(session_id.clone()).or_default();
                st.messages = run_res.messages.clone();
                st.total_usage.accumulate(&run_res.envelope.usage);
                st.last_prompt_tokens = run_res.last_prompt_tokens;
                st.compactions += run_res.compactions_performed;
                st.seen_reads = run_res.seen_reads.clone();
                if !run_res.plan_steps.is_empty() {
                    st.plan_steps = run_res.plan_steps.clone();
                }
                st.cumulative_turns = st
                    .cumulative_turns
                    .saturating_add(run_res.envelope.tool_turns.max(1));
                if run_res.frozen_workspace_block.is_some() {
                    st.frozen_workspace_block = run_res.frozen_workspace_block.clone();
                }
                st.pending_safe_cmd = run_res.pending_safe_cmd.clone();
                for f in &run_res.envelope.applied_files {
                    if !st.applied_files.contains(f) {
                        st.applied_files.push(f.clone());
                    }
                }
                for b in &run_res.envelope.backup_ids {
                    if !st.backup_ids.contains(b) {
                        st.backup_ids.push(b.clone());
                    }
                }
                (
                    st.messages.clone(),
                    st.total_usage.clone(),
                    st.applied_files.clone(),
                    st.backup_ids.clone(),
                    st.last_prompt_tokens,
                )
            };
            persist_session_to_disk(
                &ws,
                &session_id,
                &title_seed,
                run_res.envelope.executed_model.as_deref().unwrap_or(""),
                &persisted_msgs,
                &persisted_usage,
                persisted_prompt_tok,
                &persisted_files,
                &persisted_backups,
            );

            let cache_hit_pct = if run_res.envelope.usage.input_tokens > 0 {
                (run_res.envelope.usage.cached_input_tokens as f64
                    / run_res.envelope.usage.input_tokens as f64)
                    * 100.0
            } else {
                0.0
            };

            Ok(json!({
                "session_id": session_id,
                "job_id": run_res.envelope.job_id,
                "status": run_res.envelope.status,
                "model": run_res.envelope.executed_model,
                "provider": run_res.envelope.executed_provider,
                "turns": run_res.envelope.tool_turns,
                "cache_mode": run_res.cache_mode,
                "cache_hit_pct": (cache_hit_pct * 10.0).round() / 10.0,
                "last_prompt_tokens": run_res.last_prompt_tokens,
                "compaction_ceiling": run_res.compaction_ceiling,
                "compactions_performed": run_res.compactions_performed,
                "applied_files": run_res.envelope.applied_files,
                "backup_id": run_res.envelope.backup_id,
                "backup_ids": run_res.envelope.backup_ids,
                "file_diffs": file_diffs,
                "usage": run_res.envelope.usage,
                "final_text": run_res.final_text,
            }))
        }
        "spawn_agents" => {
            let raw_agents = args
                .get("agents")
                .and_then(Value::as_array)
                .ok_or((-32602, "missing agents array".into()))?;
            let mut specs = Vec::with_capacity(raw_agents.len());
            for (idx, item) in raw_agents.iter().enumerate() {
                let task = item
                    .get("task")
                    .and_then(Value::as_str)
                    .ok_or((-32602, "each agent requires 'task'".into()))?
                    .to_string();
                let isolation = match item.get("isolation").and_then(Value::as_str) {
                    Some("worktree") => WorkspaceIsolation::Worktree,
                    _ => WorkspaceIsolation::Inherit,
                };
                specs.push(SubAgentTaskSpec {
                    name: item
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("worker_{}", idx + 1)),
                    role: item.get("role").and_then(Value::as_str).map(str::to_string),
                    task,
                    read_files: item
                        .get("read_files")
                        .and_then(Value::as_array)
                        .map(|a| {
                            a.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default(),
                    write_files: item
                        .get("write_files")
                        .and_then(Value::as_array)
                        .map(|a| {
                            a.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default(),
                    verify_cmd: item
                        .get("verify_cmd")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    provider: item
                        .get("provider")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    model: item.get("model").and_then(Value::as_str).map(str::to_string),
                    effort: item.get("effort").and_then(Value::as_str).map(str::to_string),
                    isolation,
                });
            }
            let engine = ctx.current_engine().await;
            let sub_cancel = conn_cancel
                .as_ref()
                .map(|c| c.child_token())
                .unwrap_or_else(CancellationToken::new);
            let receipts = engine
                .spawn_sub_agents(&ws, specs, sub_cancel)
                .await;
            Ok(json!({
                "spawned_count": receipts.len(),
                "receipts": receipts,
            }))
        }
        "compact_session" => {
            let session_id = args
                .get("session_id")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing session_id".into()))?;
            let (mut msgs, plan, files, backups, seen_files) = {
                let guard = ctx.sessions.lock().await;
                let Some(st) = guard.get(session_id) else {
                    return Ok(json!({ "compacted": false, "reason": "session not found" }));
                };
                (
                    st.messages.clone(),
                    st.plan_steps.clone(),
                    st.applied_files.clone(),
                    st.backup_ids.clone(),
                    st.seen_reads.keys().cloned().collect::<Vec<String>>(),
                )
            };
            if msgs.is_empty() {
                msgs.push(ChatMessage::system(default_reef_system_prompt()));
            }
            let engine = ctx.current_engine().await;
            let runtime = ctx.config.get();
            let sys = runtime.system.clone();
            let lease_opt = engine
                .pool
                .acquire(Some(&sys.compaction_provider))
                .await
                .ok();
            let comp_model = sys.compaction_model.clone();
            let (cache_mode, ctx_win) = lease_opt
                .as_ref()
                .map(|l| {
                    (
                        l.config.effective_cache_mode(&comp_model),
                        l.config.effective_context_window(&comp_model),
                    )
                })
                .unwrap_or((CacheMode::NoServerCache, 200_000));
            let core_tools = llm_client::tool_registry::core_tool_definitions();
            let opts = CompactionOptions {
                cache_mode,
                model_context_window: ctx_win,
                tools: &core_tools,
                seen_reads_files: &seen_files,
            };
            let out = if let Some(lease) = &lease_opt {
                compact_messages_tier2_ex(
                    &ws,
                    session_id,
                    &mut msgs,
                    &plan,
                    &files,
                    &backups,
                    Some((lease.provider.as_ref(), comp_model.as_str())),
                    opts,
                    CancellationToken::new(),
                )
                .await
            } else {
                compact_messages_tier2_ex(
                    &ws,
                    session_id,
                    &mut msgs,
                    &plan,
                    &files,
                    &backups,
                    None,
                    opts,
                    CancellationToken::new(),
                )
                .await
            };
            if out.compacted {
                let mut guard = ctx.sessions.lock().await;
                if let Some(st) = guard.get_mut(session_id) {
                    st.messages = msgs;
                    st.last_prompt_tokens = estimate_message_tokens(&st.messages);
                    st.compactions += 1;
                    st.seen_reads.clear();
                }
            }
            Ok(json!({
                "compacted": out.compacted,
                "tokens_before": out.tokens_before,
                "tokens_after": out.tokens_after,
                "used_cache_fork": out.used_cache_fork,
                "epoch": out.epoch,
                "summary_preview": out.summary_preview,
            }))
        }
        "reset_session" => {
            let sid = args
                .get("session_id")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing session_id".into()))?;
            let existed = ctx.sessions.lock().await.remove(sid).is_some();
            Ok(json!({ "session_id": sid, "reset": existed }))
        }
        "cancel_job" => {
            let sid = args
                .get("session_id")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing session_id".into()))?;
            let cancelled = if let Some((_, tok)) = ctx.active_cancels.lock().await.get(sid) {
                tok.cancel();
                true
            } else {
                // Record early-cancel tombstone in case agent_run is still initializing
                ctx.pending_cancels
                    .lock()
                    .await
                    .insert(sid.to_string(), std::time::Instant::now());
                false
            };
            Ok(json!({ "session_id": sid, "cancelled": cancelled }))
        }
        "steer_run" => {
            let sid = args
                .get("session_id")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing session_id".into()))?;
            let prompt = args
                .get("prompt")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or((-32602, "missing prompt".into()))?
                .to_string();
            let queue_item_id = args
                .get("queue_item_id")
                .and_then(Value::as_str)
                .map(str::to_string);
            let read_files: Vec<String> = args
                .get("read_files")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let images: Vec<ImageAttachment> = args
                .get("images")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();
            let injected = if let Some(q_arc) = ctx.active_steers.lock().await.get(sid).cloned() {
                if let Ok(mut q) = q_arc.lock() {
                    q.push_back(agent_engine::SteerMessage {
                        id: queue_item_id.clone(),
                        prompt,
                        read_files,
                        images,
                    });
                    true
                } else {
                    false
                }
            } else {
                false
            };
            Ok(json!({
                "ok": true,
                "session_id": sid,
                "queue_item_id": queue_item_id,
                "injected": injected,
            }))
        }
        "rollback_changes" => {
            let file_path = args.get("file_path").and_then(Value::as_str);
            let mut bids: Vec<String> = args
                .get("backup_ids")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            if bids.is_empty() {
                if let Some(single) = args.get("backup_id").and_then(Value::as_str) {
                    bids.push(single.to_string());
                }
            }
            if bids.is_empty() {
                return Err((-32602, "backup_id or backup_ids required".into()));
            }
            let restored = if let Some(fp) = file_path {
                crud::rollback_single_file_across_backups(&ws, &bids, fp)
                    .map(|p| vec![p])
                    .map_err(|e| (-32000, e))?
            } else {
                crud::rollback_backup_chain(&ws, &bids).map_err(|e| (-32000, e))?
            };
            Ok(json!({ "rolled_back": true, "restored_files": restored }))
        }
        "review_accept_change" => {
            let file_path = args
                .get("file_path")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing file_path".into()))?;
            let mut bids: Vec<String> = args
                .get("backup_ids")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            if bids.is_empty() {
                if let Some(single) = args.get("backup_id").and_then(Value::as_str) {
                    bids.push(single.to_string());
                }
            }
            let baseline = args.get("baseline_content").and_then(Value::as_str);
            let updated = crud::update_review_baseline(&ws, &bids, file_path, baseline)
                .map_err(|e| (-32000, e))?;
            let remaining = crud::inspect_backup_diffs(&ws, &bids);
            Ok(json!({
                "ok": true,
                "updated": updated,
                "remaining_diffs": remaining,
            }))
        }
        "inspect_diffs" => {
            let bids: Vec<String> = args
                .get("backup_ids")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let diffs = crud::inspect_backup_diffs(&ws, &bids);
            Ok(json!({ "diffs": diffs }))
        }
        "recipe_list" => {
            let list: Vec<Value> = discover_recipes(&ws)
                .into_iter()
                .map(|(p, r)| {
                    json!({
                        "path": p,
                        "title": r.title,
                        "description": r.description,
                        "mode": r.mode,
                        "parameters": r.parameters,
                    })
                })
                .collect();
            Ok(json!({ "recipes": list }))
        }
        "recipe_save" => {
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or((-32602, "missing recipe title".into()))?;
            let prompt = args
                .get("prompt")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or((-32602, "missing recipe prompt".into()))?;
            let description = args
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let mode = args
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("act")
                .trim();
            let slug: String = title
                .to_ascii_lowercase()
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                .collect::<String>()
                .split('-')
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("-");
            let safe_slug = if slug.is_empty() { "custom-recipe".to_string() } else { slug };
            let dir = ws.join("recipes");
            std::fs::create_dir_all(&dir).map_err(|e| (-32000, format!("mkdir recipes failed: {e}")))?;
            let fp = dir.join(format!("{safe_slug}.yaml"));
            let indented_prompt = prompt
                .lines()
                .map(|l| format!("  {l}"))
                .collect::<Vec<_>>()
                .join("\n");
            let yaml = format!(
                "title: {}\ndescription: {}\nmode: {}\nprompt: |\n{}\n",
                serde_json::to_string(title).unwrap_or_else(|_| format!("\"{safe_slug}\"")),
                serde_json::to_string(description).unwrap_or_else(|_| "\"\"".to_string()),
                serde_json::to_string(mode).unwrap_or_else(|_| "\"act\"".to_string()),
                indented_prompt
            );
            std::fs::write(&fp, yaml).map_err(|e| (-32000, format!("write recipe failed: {e}")))?;
            Ok(json!({ "ok": true, "path": fp.display().to_string(), "slug": safe_slug }))
        }
        "recipe_run" => {
            let path = args
                .get("path")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing recipe path".into()))?;
            let resolved_recipe = validate_recipe_path(&ws, &ctx.default_workspace, path)
                .map_err(|e| (-32602, e))?;
            let spec = RecipeSpec::load(&resolved_recipe).map_err(|e| (-32000, e.to_string()))?;
            let mut params = BTreeMap::new();
            if let Some(obj) = args.get("params").and_then(Value::as_object) {
                for (k, v) in obj {
                    let s = v
                        .as_str()
                        .map(str::to_string)
                        .unwrap_or_else(|| v.to_string());
                    params.insert(k.clone(), s);
                }
            }
            let prompt = spec
                .render_prompt(&params)
                .map_err(|e| (-32000, e.to_string()))?;
            let run_args = json!({
                "prompt": prompt,
                "workspace": ws,
                "mode": spec.mode.unwrap_or_else(|| "act".into()),
                "model": spec.model,
                "max_turns": spec.max_turns,
            });
            Box::pin(dispatch_tool_with_cancel(
                ctx,
                "agent_run",
                run_args,
                session_ws,
                notify_tx,
                conn_cancel,
            ))
            .await
        }
        "schedule_list" => {
            let tasks = SchedulerRegistry::for_workspace(&ws).list();
            Ok(json!({ "schedules": tasks }))
        }
        "schedule_add" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing name".into()))?;
            let prompt = args
                .get("prompt")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing prompt".into()))?;
            let reg = SchedulerRegistry::for_workspace(&ws);
            let task = if let Some(wp) = args.get("watch_path").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                let max_i = args.get("max_iterations").and_then(Value::as_u64).map(|n| n as u32);
                reg.add_file_watch(name, wp, prompt, max_i)
                    .map_err(|e| (-32602, e))?
            } else if let Some(cron) = args.get("cron").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                let max_i = args
                    .get("max_iterations")
                    .and_then(Value::as_u64)
                    .map(|n| n as u32);
                reg.add_cron(name, cron, prompt, max_i)
                    .map_err(|e| (-32602, e))?
            } else {
                let delay = args
                    .get("delay_secs")
                    .and_then(Value::as_i64)
                    .unwrap_or(60);
                reg.add_once(name, delay, prompt).map_err(|e| (-32602, e))?
            };
            Ok(json!({ "schedule": task }))
        }
        "schedule_remove" => {
            let id = args
                .get("id")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing id".into()))?;
            let removed = SchedulerRegistry::for_workspace(&ws)
                .remove(id)
                .map_err(|e| (-32000, e))?;
            Ok(json!({ "id": id, "removed": removed }))
        }
        "artifacts_list" => {
            let dir = ws.join("agent-workspace").join("artifacts");
            let mut items = Vec::new();
            if let Ok(rd) = std::fs::read_dir(&dir) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if p.is_file() {
                        let name = p
                            .file_name()
                            .map(|s| s.to_string_lossy().to_string())
                            .unwrap_or_default();
                        let bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
                        items.push(json!({
                            "name": name,
                            "path": p,
                            "bytes": bytes,
                        }));
                    }
                }
            }
            Ok(json!({ "artifacts": items }))
        }
        "mcp_hub_list" => {
            let all_with_src = mcp_client::load_all_mcp_servers_with_source(&ws);
            let mut configured = BTreeMap::new();
            let mut sources = BTreeMap::new();
            for (k, (cfg, src)) in all_with_src {
                configured.insert(k.clone(), cfg);
                sources.insert(k, src);
            }
            let connected = mcp_client::global_mcp_hub()
                .connected_servers_snapshot(&ws)
                .await;
            let cached_counts = mcp_client::cached_tool_counts_map(&ws);
            let cached_tools = mcp_client::cached_tools_map(&ws);
            let (cfg_path, raw_json) = mcp_client::read_global_mcp_config_raw();
            let presets: Vec<Value> = mcp_client::recommended_mcp_presets()
                .into_iter()
                .map(|p| {
                    let enabled = configured
                        .get(p.id)
                        .map(|c| !c.disabled)
                        .unwrap_or(false);
                    json!({
                        "id": p.id,
                        "title": p.title,
                        "description": p.description,
                        "enabled": enabled,
                        "env_key": p.env_key,
                        "env_hint": p.env_hint,
                    })
                })
                .collect();
            Ok(json!({
                "presets": presets,
                "configured": configured,
                "sources": sources,
                "connected": connected,
                "cached_tool_counts": cached_counts,
                "cached_tools": cached_tools,
                "config_path": cfg_path,
                "raw_json": raw_json,
            }))
        }
        "mcp_hub_toggle" => {
            let preset_id = args
                .get("preset_id")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing preset_id".into()))?;
            let enable = args
                .get("enable")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let env_val = args.get("env_value").and_then(Value::as_str);
            let path = mcp_client::toggle_global_mcp_preset(preset_id, enable, env_val)
                .map_err(|e| (-32000, e))?;
            Ok(json!({ "ok": true, "preset_id": preset_id, "enabled": enable, "config_path": path }))
        }
        "mcp_hub_upsert" => {
            let id = args.get("id").and_then(Value::as_str).ok_or((-32602, "missing id".into()))?;
            let command = args.get("command").and_then(Value::as_str).unwrap_or("").trim().to_string();
            let url = args
                .get("url")
                .or_else(|| args.get("serverUrl"))
                .or_else(|| args.get("httpUrl"))
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if command.is_empty() && url.is_none() {
                return Err((-32602, "missing 'command' (stdio) or 'url' (http/sse)".into()));
            }
            let a_vec: Vec<String> = args
                .get("args")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(Value::as_str).map(str::to_string).collect())
                .unwrap_or_default();
            let mut headers_map = BTreeMap::new();
            if let Some(obj) = args.get("headers").and_then(Value::as_object) {
                for (k, v) in obj {
                    if let Some(s) = v.as_str() {
                        headers_map.insert(k.clone(), s.to_string());
                    }
                }
            }
            let mut env_map = BTreeMap::new();
            if let Some(obj) = args.get("env").and_then(Value::as_object) {
                for (k, v) in obj {
                    if let Some(s) = v.as_str() {
                        env_map.insert(k.clone(), s.to_string());
                    }
                }
            }
            let cwd = args.get("cwd").and_then(Value::as_str).map(str::to_string);
            let timeout_sec = args.get("timeout_sec").and_then(Value::as_u64);
            let disabled = args.get("disabled").and_then(Value::as_bool).unwrap_or(false);
            let path = mcp_client::upsert_global_mcp_server(
                id,
                mcp_client::McpServerConfig {
                    command,
                    args: a_vec,
                    url,
                    headers: headers_map,
                    env: env_map,
                    cwd,
                    timeout_sec,
                    disabled,
                },
            )
            .map_err(|e| (-32000, e))?;
            mcp_client::global_mcp_hub().invalidate_session(&ws, id).await;
            Ok(json!({ "ok": true, "id": id, "config_path": path }))
        }
        "mcp_hub_remove" => {
            let id = args.get("id").and_then(Value::as_str).ok_or((-32602, "missing id".into()))?;
            let removed = mcp_client::remove_global_mcp_server(id).map_err(|e| (-32000, e))?;
            mcp_client::global_mcp_hub().invalidate_session(&ws, id).await;
            Ok(json!({ "ok": true, "id": id, "removed": removed }))
        }
        "mcp_hub_import_json" => {
            let path_opt = args
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(PathBuf::from);
            let raw_opt = args.get("raw_json").and_then(Value::as_str);
            let replace_mode = args.get("replace").and_then(Value::as_bool).unwrap_or(false);
            let (imported, path) = if replace_mode {
                let raw = raw_opt.ok_or((-32602, "missing raw_json for replace mode".into()))?;
                mcp_client::save_global_mcp_config_json(raw).map_err(|e| (-32000, e))?
            } else {
                mcp_client::import_mcp_servers_from_json(path_opt.as_deref(), raw_opt)
                    .map_err(|e| (-32000, e))?
            };
            let _ = mcp_client::global_mcp_hub().shutdown_all().await;
            Ok(json!({ "ok": true, "imported": imported, "config_path": path }))
        }
        "mcp_hub_health" => {
            let server_opt = args
                .get("server")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let results = mcp_client::global_mcp_hub()
                .health_report_structured(&ws, server_opt)
                .await;
            let connected = mcp_client::global_mcp_hub()
                .connected_servers_snapshot(&ws)
                .await;
            let cached_counts = mcp_client::cached_tool_counts_map(&ws);
            let cached_tools = mcp_client::cached_tools_map(&ws);
            Ok(json!({
                "ok": true,
                "results": results,
                "connected": connected,
                "cached_tool_counts": cached_counts,
                "cached_tools": cached_tools,
            }))
        }
        "skills_list" => {
            let report = crud::list_reef_skills_catalog(Some(&ws));
            let items: Vec<Value> = report
                .skills
                .into_iter()
                .map(|s| {
                    json!({
                        "name": s.name,
                        "description": s.description,
                        "source": s.source,
                        "source_label": s.source_label,
                        "path": s.path,
                    })
                })
                .collect();
            Ok(json!({
                "skills": items,
                "skills_dir": report.skills_dir,
                "workspace_skills_dir": report.workspace_skills_dir,
                "global_skills_dir": report.global_skills_dir,
                "counts": {
                    "workspace": report.workspace_count,
                    "global": report.global_count,
                    "builtin": report.builtin_count,
                },
            }))
        }
        "skill_read" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing name".into()))?;
            let det = crud::read_reef_skill_detail(&ws, name).map_err(|e| (-32000, e))?;
            Ok(json!({
                "name": det.name,
                "description": det.description,
                "source": det.source,
                "path": det.path,
                "content": det.content,
            }))
        }
        "skill_save" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing name".into()))?;
            let description = args
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("");
            let scope = args
                .get("scope")
                .and_then(Value::as_str)
                .unwrap_or("workspace");
            let content = args
                .get("content")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing content".into()))?;
            let (slug, saved_path) =
                crud::save_reef_skill(&ws, name, description, scope, content)
                    .map_err(|e| (-32000, e))?;
            let report = crud::list_reef_skills_catalog(Some(&ws));
            let items: Vec<Value> = report
                .skills
                .into_iter()
                .map(|s| {
                    json!({
                        "name": s.name,
                        "description": s.description,
                        "source": s.source,
                        "source_label": s.source_label,
                        "path": s.path,
                    })
                })
                .collect();
            Ok(json!({
                "ok": true,
                "name": slug,
                "scope": scope,
                "path": saved_path.display().to_string(),
                "skills": items,
                "workspace_skills_dir": report.workspace_skills_dir,
                "global_skills_dir": report.global_skills_dir,
                "counts": {
                    "workspace": report.workspace_count,
                    "global": report.global_count,
                    "builtin": report.builtin_count,
                },
            }))
        }
        "skill_delete" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing name".into()))?;
            let scope = args.get("scope").and_then(Value::as_str);
            let removed_path =
                crud::delete_reef_skill(&ws, name, scope).map_err(|e| (-32000, e))?;
            let report = crud::list_reef_skills_catalog(Some(&ws));
            let items: Vec<Value> = report
                .skills
                .into_iter()
                .map(|s| {
                    json!({
                        "name": s.name,
                        "description": s.description,
                        "source": s.source,
                        "source_label": s.source_label,
                        "path": s.path,
                    })
                })
                .collect();
            Ok(json!({
                "ok": true,
                "deleted": name,
                "removed_path": removed_path.display().to_string(),
                "skills": items,
                "workspace_skills_dir": report.workspace_skills_dir,
                "global_skills_dir": report.global_skills_dir,
                "counts": {
                    "workspace": report.workspace_count,
                    "global": report.global_count,
                    "builtin": report.builtin_count,
                },
            }))
        }
        "bg_list" => Ok(json!({ "processes": crud::list_active_bg_processes() })),
        "bg_logs" => {
            let id = args.get("id").and_then(Value::as_str).ok_or((-32602, "missing id".into()))?;
            let tail = args.get("tail").and_then(Value::as_u64).unwrap_or(80) as usize;
            let req = crud::WorkerContextRequest::BgLogs { id: id.to_string(), tail };
            let out = crud::fulfill_worker_requests_async(&ws, &[req], true, 64 * 1024).await;
            Ok(json!({ "id": id, "logs": out.text }))
        }
        "bg_input" => {
            let id = args.get("id").and_then(Value::as_str).ok_or((-32602, "missing id".into()))?;
            let text = args.get("text").and_then(Value::as_str).ok_or((-32602, "missing text".into()))?;
            let enter = args.get("enter").and_then(Value::as_bool).unwrap_or(true);
            let req = crud::WorkerContextRequest::BgInput { id: id.to_string(), text: text.to_string(), enter };
            let out = crud::fulfill_worker_requests_async(&ws, &[req], true, 16 * 1024).await;
            Ok(json!({ "ok": true, "id": id, "result": out.text }))
        }
        "bg_stop" => {
            let id = args.get("id").and_then(Value::as_str).ok_or((-32602, "missing id".into()))?;
            let stopped = crud::stop_bg_process_by_id(id);
            Ok(json!({ "id": id, "stopped": stopped }))
        }
        "sessions_list" => {
            let scope = args
                .get("scope")
                .and_then(Value::as_str)
                .unwrap_or("all")
                .trim()
                .to_ascii_lowercase();
            let global_root = global_sessions_root();
            let res = list_persisted_sessions_with_global(&ws, global_root.as_deref(), &scope);
            Ok(json!({
                "sessions": res.sessions,
                "last_workspace_session_id": res.last_workspace_session_id,
                "workspace_name": workspace_display_name(&ws),
                "global_sessions_dir": global_root.as_ref().map(|p| p.display().to_string()),
            }))
        }
        "session_load" => {
            let sid = args
                .get("session_id")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing session_id".into()))?;
            let global_root = global_sessions_root();
            let loaded = load_persisted_session_with_global(&ws, global_root.as_deref(), sid)
                .map_err(|e| (-32000, e))?;
            {
                let mut guard = ctx.sessions.lock().await;
                let st = guard.entry(sid.to_string()).or_default();
                st.messages = loaded.messages.clone();
                st.applied_files = loaded.applied_files.clone();
                st.backup_ids = loaded.backup_ids.clone();
                st.last_prompt_tokens = loaded.last_prompt_tokens;
            }
            if let Some(ref gr) = global_root {
                let loaded_ws = loaded.workspace_path.as_deref().unwrap_or("");
                if loaded_ws.is_empty()
                    || normalize_workspace_key(Path::new(loaded_ws)) == normalize_workspace_key(&ws)
                {
                    record_workspace_last_session_in(gr, &ws, sid);
                }
            }
            let display_msgs = build_session_display_messages(&loaded.messages);
            let diff_ws = loaded
                .workspace_path
                .as_deref()
                .map(PathBuf::from)
                .filter(|p| p.is_dir())
                .unwrap_or_else(|| ws.clone());
            let file_diffs = if !loaded.backup_ids.is_empty() {
                crud::inspect_backup_diffs(&diff_ws, &loaded.backup_ids)
            } else {
                Vec::new()
            };
            Ok(json!({
                "session_id": sid,
                "title": sanitize_session_title(&loaded.title, sid),
                "model": loaded.model,
                "workspace_path": loaded.workspace_path,
                "workspace_name": loaded.workspace_name,
                "last_prompt_tokens": loaded.last_prompt_tokens,
                "applied_files": loaded.applied_files,
                "backup_ids": loaded.backup_ids,
                "file_diffs": file_diffs,
                "messages": display_msgs,
            }))
        }
        "session_delete" => {
            let sid = args
                .get("session_id")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing session_id".into()))?;
            let global_root = global_sessions_root();
            ctx.sessions.lock().await.remove(sid);
            let removed = delete_persisted_session_with_global(&ws, global_root.as_deref(), sid)
                .map_err(|e| (-32602, e))?;
            Ok(json!({ "session_id": sid, "deleted": removed }))
        }
        "session_rename" => {
            let sid = args
                .get("session_id")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing session_id".into()))?;
            let raw_title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or((-32602, "missing title".into()))?;
            let clean_title: String = raw_title.chars().take(80).collect();
            let global_root = global_sessions_root();
            mutate_persisted_session_dirs(&ws, global_root.as_deref(), sid, |dir| {
                let mp = dir.join("meta.json");
                let hp = dir.join("history.json");
                if let Ok(raw_h) = std::fs::read_to_string(&hp) {
                    if let Ok(mut loaded) = serde_json::from_str::<PersistedSessionFile>(&raw_h) {
                        loaded.title = clean_title.clone();
                        loaded.custom_title = Some(clean_title.clone());
                        if let Ok(bytes) = serde_json::to_vec(&loaded) {
                            let _ = std::fs::write(&hp, bytes);
                        }
                    }
                }
                if let Ok(raw) = std::fs::read_to_string(&mp) {
                    if let Ok(mut mv) = serde_json::from_str::<Value>(&raw) {
                        if let Some(obj) = mv.as_object_mut() {
                            obj.insert("title".into(), Value::String(clean_title.clone()));
                            obj.insert("custom_title".into(), Value::String(clean_title.clone()));
                        }
                        let _ = std::fs::write(&mp, serde_json::to_string_pretty(&mv).unwrap_or_default());
                    }
                }
            })
            .map_err(|e| (-32602, e))?;
            Ok(json!({ "ok": true, "session_id": sid, "title": clean_title }))
        }
        "session_pin" => {
            let sid = args
                .get("session_id")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing session_id".into()))?;
            let pinned = args.get("pinned").and_then(Value::as_bool).unwrap_or(true);
            let global_root = global_sessions_root();
            mutate_persisted_session_dirs(&ws, global_root.as_deref(), sid, |dir| {
                let mp = dir.join("meta.json");
                let hp = dir.join("history.json");
                if let Ok(raw_h) = std::fs::read_to_string(&hp) {
                    if let Ok(mut loaded) = serde_json::from_str::<PersistedSessionFile>(&raw_h) {
                        loaded.pinned = pinned;
                        if let Ok(bytes) = serde_json::to_vec(&loaded) {
                            let _ = std::fs::write(&hp, bytes);
                        }
                    }
                }
                if let Ok(raw) = std::fs::read_to_string(&mp) {
                    if let Ok(mut mv) = serde_json::from_str::<Value>(&raw) {
                        if let Some(obj) = mv.as_object_mut() {
                            obj.insert("pinned".into(), Value::Bool(pinned));
                        }
                        let _ = std::fs::write(&mp, serde_json::to_string_pretty(&mv).unwrap_or_default());
                    }
                }
            })
            .map_err(|e| (-32602, e))?;
            Ok(json!({ "ok": true, "session_id": sid, "pinned": pinned }))
        }
        "session_rewind" => {
            let sid = args
                .get("session_id")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing session_id".into()))?;
            let user_turn_index = args
                .get("user_turn_index")
                .and_then(Value::as_u64)
                .ok_or((-32602, "missing user_turn_index".into()))? as usize;
            let global_root = global_sessions_root();
            let mut msgs: Vec<ChatMessage> = {
                let guard = ctx.sessions.lock().await;
                guard.get(sid).map(|s| s.messages.clone()).unwrap_or_default()
            };
            let loaded_opt = load_persisted_session_with_global(&ws, global_root.as_deref(), sid).ok();
            if msgs.is_empty() {
                if let Some(ref l) = loaded_opt {
                    msgs = l.messages.clone();
                }
            }
            let cut_idx = find_raw_message_index_for_visible_user_turn(&msgs, user_turn_index);
            if let Some(idx) = cut_idx {
                msgs.truncate(idx);
            }
            let remaining_user_turns = count_visible_user_turns(&msgs);
            {
                let mut guard = ctx.sessions.lock().await;
                let st = guard.entry(sid.to_string()).or_default();
                st.messages = msgs.clone();
            }
            let now_ts = chrono::Utc::now().to_rfc3339();
            let _ = mutate_persisted_session_dirs(&ws, global_root.as_deref(), sid, |dir| {
                let hp = dir.join("history.json");
                let bak = dir.join("history.rewind.bak.json");
                if hp.exists() {
                    let _ = std::fs::copy(&hp, &bak);
                }
                if let Ok(raw_h) = std::fs::read_to_string(&hp) {
                    if let Ok(mut loaded) = serde_json::from_str::<PersistedSessionFile>(&raw_h) {
                        loaded.messages = msgs.clone();
                        loaded.message_count = remaining_user_turns;
                        loaded.updated_at = now_ts.clone();
                        if let Ok(bytes) = serde_json::to_vec(&loaded) {
                            let _ = std::fs::write(&hp, bytes);
                        }
                    }
                }
                let mp = dir.join("meta.json");
                if let Ok(raw) = std::fs::read_to_string(&mp) {
                    if let Ok(mut mv) = serde_json::from_str::<Value>(&raw) {
                        if let Some(obj) = mv.as_object_mut() {
                            obj.insert("message_count".into(), json!(remaining_user_turns));
                            obj.insert("updated_at".into(), Value::String(now_ts.clone()));
                        }
                        let _ = std::fs::write(&mp, serde_json::to_string_pretty(&mv).unwrap_or_default());
                    }
                }
            });
            let display_msgs = build_session_display_messages(&msgs);
            Ok(json!({
                "ok": true,
                "session_id": sid,
                "user_turn_index": user_turn_index,
                "remaining_user_turns": remaining_user_turns,
                "messages": display_msgs,
            }))
        }
        "workspace_files" => {
            let kind = args
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("files")
                .trim()
                .to_ascii_lowercase();
            let q = args
                .get("query")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(200).min(800) as usize;
            let ws_c = ws.clone();
            if kind == "folders" {
                let folders = tokio::task::spawn_blocking(move || collect_workspace_folders(&ws_c, &q, limit))
                    .await
                    .unwrap_or_default();
                return Ok(json!({ "folders": folders, "files": folders }));
            }
            if kind == "symbols" {
                let q_raw = args.get("query").and_then(Value::as_str).unwrap_or("").trim().to_string();
                let syms = tokio::task::spawn_blocking(move || {
                    let (hits, _) = harness_core::code_index::query_code_index(
                        &ws_c,
                        if q_raw.is_empty() { "fn" } else { &q_raw },
                        None,
                        None,
                        false,
                        limit.min(30),
                    );
                    hits.into_iter()
                        .map(|h| {
                            json!({
                                "name": h.symbol_name,
                                "kind": h.kind,
                                "path": h.rel_path,
                                "line": h.start_line,
                                "end_line": h.end_line,
                                "signature": h.signature,
                            })
                        })
                        .collect::<Vec<_>>()
                })
                .await
                .unwrap_or_default();
                return Ok(json!({ "symbols": syms }));
            }
            let files = tokio::task::spawn_blocking(move || collect_workspace_files(&ws_c, &q, limit))
                .await
                .unwrap_or_default();
            Ok(json!({ "files": files }))
        }
        "gateway_telemetry" => {
            let ep_filter = args.get("endpoint_id").and_then(Value::as_str);
            let logs_limit = args.get("logs_limit").and_then(Value::as_u64).unwrap_or(10).min(50);
            let max_pages = args
                .get("max_pages")
                .and_then(Value::as_u64)
                .unwrap_or(1)
                .clamp(1, 6);
            let runtime = ctx.config.get();
            let ep = runtime
                .providers
                .endpoints
                .iter()
                .find(|e| {
                    if let Some(want) = ep_filter {
                        e.id.eq_ignore_ascii_case(want)
                    } else {
                        e.id.eq_ignore_ascii_case(&runtime.system.orchestrator_provider) || e.enabled
                    }
                })
                .cloned();
            let Some(ep) = ep else {
                return Ok(json!({ "supported": false, "reason": "no enabled endpoint" }));
            };
            let Some(key) = ctx.vault.resolve_endpoint_key(&ep) else {
                return Ok(json!({ "supported": false, "reason": "no configured key" }));
            };
            let base = ep.base_url.trim_end_matches('/');
            let http = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(12))
                .build()
                .map_err(|e| (-32000, e.to_string()))?;

            let status_url = format!("{base}/models/status?window=15");
            let logs_url = format!("{base}/request-logs?limit={logs_limit}");
            let (st_res, lg_res) = tokio::join!(
                http.get(&status_url).bearer_auth(key.expose()).send(),
                http.get(&logs_url).bearer_auth(key.expose()).send(),
            );
            let status_json = match st_res {
                Ok(r) if r.status().is_success() => r.json::<Value>().await.ok(),
                _ => None,
            };
            let mut logs_json = match lg_res {
                Ok(r) if r.status().is_success() => r.json::<Value>().await.ok(),
                _ => None,
            };
            // U-07 Multi-Page Cursor Pagination: follow `next_cursor` up to `max_pages` so long
            // 30-50 turn sessions record 100% complete request-level token & VND cost telemetry!
            if max_pages > 1 {
                if let Some(ref mut root_logs) = logs_json {
                    let mut all_rows: Vec<Value> = root_logs
                        .get("data")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    let mut next_cursor: Option<String> = root_logs
                        .get("next_cursor")
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .map(str::to_string);
                    let mut has_more = root_logs
                        .get("has_more")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    for _page in 2..=max_pages {
                        if !has_more {
                            break;
                        }
                        let Some(ref cur) = next_cursor else {
                            break;
                        };
                        let encoded_cur: String = cur
                            .bytes()
                            .map(|b| match b {
                                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                                    (b as char).to_string()
                                }
                                _ => format!("%{:02X}", b),
                            })
                            .collect();
                        let page_url =
                            format!("{base}/request-logs?limit={logs_limit}&cursor={encoded_cur}");
                        let Ok(resp_p) = http.get(&page_url).bearer_auth(key.expose()).send().await else {
                            break;
                        };
                        if !resp_p.status().is_success() {
                            break;
                        }
                        let Ok(page_val) = resp_p.json::<Value>().await else {
                            break;
                        };
                        if let Some(arr) = page_val.get("data").and_then(Value::as_array) {
                            if arr.is_empty() {
                                break;
                            }
                            all_rows.extend(arr.iter().cloned());
                        }
                        has_more = page_val
                            .get("has_more")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        next_cursor = page_val
                            .get("next_cursor")
                            .and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .map(str::to_string);
                    }
                    if let Some(obj) = root_logs.as_object_mut() {
                        let sum_in: u64 = all_rows.iter().filter_map(|r| r.get("input_tokens").and_then(Value::as_u64)).sum();
                        let sum_out: u64 = all_rows.iter().filter_map(|r| r.get("output_tokens").and_then(Value::as_u64)).sum();
                        let sum_cr: u64 = all_rows.iter().filter_map(|r| r.get("cache_read_tokens").and_then(Value::as_u64)).sum();
                        let sum_cost_exact: f64 = all_rows.iter().filter_map(|r| r.get("cost_exact_vnd").and_then(Value::as_f64)).sum();
                        obj.insert("data".into(), Value::Array(all_rows.clone()));
                        obj.insert("has_more".into(), Value::Bool(has_more));
                        obj.insert(
                            "next_cursor".into(),
                            next_cursor.map(Value::String).unwrap_or(Value::Null),
                        );
                        obj.insert(
                            "page_summary".into(),
                            json!({
                                "returned": all_rows.len(),
                                "input_tokens": sum_in,
                                "output_tokens": sum_out,
                                "cache_read_tokens": sum_cr,
                                "cost_exact_vnd": (sum_cost_exact * 1_000_000.0).round() / 1_000_000.0,
                            }),
                        );
                    }
                }
            }
            if status_json.is_none() && logs_json.is_none() {
                return Ok(json!({ "supported": false, "endpoint_id": ep.id }));
            }
            let account = status_json
                .as_ref()
                .and_then(|v| v.get("account"))
                .or_else(|| logs_json.as_ref().and_then(|v| v.get("account")))
                .cloned();
            // I-14: Sync Daily Free Quota remaining tokens into persistent UsageLedger
            if let Some(acc) = &account {
                let free_rem = acc
                    .get("daily_free_remaining_tokens")
                    .or_else(|| acc.get("free_tokens_remaining"))
                    .or_else(|| acc.get("free_quota_remaining"))
                    .or_else(|| acc.get("daily_free_remaining"))
                    .or_else(|| acc.pointer("/free_quota/remaining"))
                    .and_then(Value::as_u64)
                    .or_else(|| {
                        let limit = acc.get("daily_free_limit_tokens").or_else(|| acc.get("daily_free_tokens")).or_else(|| acc.get("free_quota_limit")).and_then(Value::as_u64)?;
                        let used = acc.get("daily_free_used_tokens").or_else(|| acc.get("daily_free_used")).or_else(|| acc.get("free_quota_used")).and_then(Value::as_u64)?;
                        Some(limit.saturating_sub(used))
                    });
                if let Some(rem) = free_rem {
                    let eng = ctx.current_engine().await;
                    if let Ok(mut ledger) = eng.usage_ledger.lock() {
                        ledger.update_free_quota(&ep.id, rem, chrono::Utc::now());
                        if let Some(lp) = eng.current_ledger_path() {
                            ledger.save(&lp);
                        }
                    };
                }
            }
            Ok(json!({
                "supported": true,
                "endpoint_id": ep.id,
                "account": account,
                "models_status": status_json,
                "request_logs": logs_json,
            }))
        }
        "stt_transcribe_file" => {
            let raw_path = args
                .get("path")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing path".into()))?;
            let target = if Path::new(raw_path).is_absolute() {
                PathBuf::from(raw_path)
            } else {
                ws.join(raw_path)
            };
            let lang = args
                .get("language")
                .and_then(Value::as_str)
                .map(str::to_string);
            let ws_c = ws.clone();
            let tr = tokio::task::spawn_blocking(move || {
                harness_core::stt::transcribe_audio_file(Some(&ws_c), &target, lang.as_deref())
            })
            .await
            .map_err(|e| (-32000, format!("STT join error: {e}")))?
            .map_err(|e| (-32000, e))?;
            Ok(serde_json::to_value(tr).unwrap_or_else(|_| json!({})))
        }
        "stt_mic_start" => {
            #[cfg(windows)]
            {
                harness_core::stt::start_mic_recording().map_err(|e| (-32000, e))?;
                // R-10: Pre-warm Whisper-Small ONNX engine in background while the user speaks
                // so stopping the microphone incurs 0 ms cold-load delay!
                let ws_warm = ws.clone();
                tokio::task::spawn_blocking(move || {
                    let _ = harness_core::stt::prewarm_stt_engine(Some(&ws_warm));
                });
                Ok(json!({ "recording": true }))
            }
            #[cfg(not(windows))]
            {
                Err((-32000, "Microphone recording requires Windows".into()))
            }
        }
        "stt_mic_stop" => {
            #[cfg(windows)]
            {
                let lang = args
                    .get("language")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let ws_c = ws.clone();
                let tr = tokio::task::spawn_blocking(move || {
                    harness_core::stt::stop_mic_recording_and_transcribe(Some(&ws_c), lang.as_deref())
                })
                .await
                .map_err(|e| (-32000, format!("STT mic join error: {e}")))?
                .map_err(|e| (-32000, e))?;
                Ok(serde_json::to_value(tr).unwrap_or_else(|_| json!({})))
            }
            #[cfg(not(windows))]
            {
                Err((-32000, "Microphone recording requires Windows".into()))
            }
        }
        "get_custom_rules" => {
            let rules_path = ctx
                .config
                .config_dir()
                .map(|d| d.join("rules.md"))
                .unwrap_or_else(|| ws.join("config").join("rules.md"));
            let fallback_path = ws.join("config").join("rules.md");
            let content = std::fs::read_to_string(&rules_path)
                .or_else(|_| std::fs::read_to_string(&fallback_path))
                .unwrap_or_default();
            Ok(json!({
                "path": rules_path.to_string_lossy(),
                "content": content,
            }))
        }
        "set_custom_rules" => {
            let content = args
                .get("content")
                .and_then(Value::as_str)
                .ok_or((-32602, "missing content".into()))?;
            let rules_path = ctx
                .config
                .config_dir()
                .map(|d| d.join("rules.md"))
                .unwrap_or_else(|| ws.join("config").join("rules.md"));
            if let Some(parent) = rules_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            std::fs::write(&rules_path, content).map_err(|e| (-32000, e.to_string()))?;
            // Also keep workspace config/rules.md in sync when running inside a portable workspace
            let ws_rules = ws.join("config").join("rules.md");
            if ws_rules != rules_path && ws.join("config").is_dir() {
                let _ = std::fs::write(&ws_rules, content);
            }
            // Refresh Layer-1 frozen workspace blocks on live sessions so new rules take effect
            {
                let mut guard = ctx.sessions.lock().await;
                for st in guard.values_mut() {
                    st.frozen_workspace_block = None;
                }
            }
            Ok(json!({
                "ok": true,
                "path": rules_path.to_string_lossy(),
                "bytes": content.len(),
            }))
        }
        "perf_trace" => {
            let job_id = args.get("job_id").and_then(Value::as_str);
            let last_n = args
                .get("last_n")
                .and_then(Value::as_u64)
                .unwrap_or(30) as usize;
            let eng = ctx.current_engine().await;
            let summary = eng
                .perf_tracker
                .lock()
                .map(|pt| pt.summary(job_id, last_n))
                .unwrap_or_else(|_| json!({}));
            Ok(summary)
        }
        "usage_summary" => {
            let eng = ctx.current_engine().await;
            let summary = eng
                .usage_ledger
                .lock()
                .map(|l| l.summary_json(chrono::Utc::now()))
                .unwrap_or_else(|_| json!({}));
            Ok(summary)
        }
        "clipboard_files" => {
            let files = tokio::task::spawn_blocking(harness_core::win32_gui::native_clipboard_files)
                .await
                .map_err(|e| (-32000, format!("clipboard_files join error: {e}")))?
                .unwrap_or_default();
            Ok(json!({ "files": files }))
        }
        "get_fim_status" => {
            let runtime = ctx.config.get();
            let eng = ctx.current_engine().await;
            let status = eng
                .usage_ledger
                .lock()
                .map(|l| {
                    l.fim_status_today(
                        chrono::Utc::now(),
                        runtime.system.fim_warn_threshold_tokens,
                    )
                })
                .unwrap_or_else(|_| harness_core::telemetry::FimUsageStatus {
                    day_utc: chrono::Utc::now().format("%Y-%m-%d").to_string(),
                    fim_requests_today: 0,
                    fim_input_tokens_today: 0,
                    fim_output_tokens_today: 0,
                    fim_tokens_today: 0,
                    warning_threshold: runtime.system.fim_warn_threshold_tokens,
                    warning_active: false,
                    warning_triggered: false,
                    warned_milestone: 0,
                });
            Ok(json!({
                "enabled": runtime.system.fim_enabled,
                "model": runtime.system.fim_model,
                "warn_threshold_tokens": runtime.system.fim_warn_threshold_tokens,
                "status": status,
            }))
        }
        "set_fim_config" => {
            let mut runtime = ctx.config.get();
            if let Some(v) = args.get("enabled").and_then(Value::as_bool) {
                runtime.system.fim_enabled = v;
            }
            if let Some(v) = args.get("model").and_then(Value::as_str) {
                runtime.system.fim_model = v.trim().to_string();
            }
            if let Some(v) = args.get("warn_threshold_tokens").and_then(Value::as_u64) {
                runtime.system.fim_warn_threshold_tokens = v.clamp(10_000, 10_000_000);
            }
            ctx.config
                .update_and_save(runtime.clone())
                .map_err(|e| (-32000, e.to_string()))?;
            let eng = ctx.current_engine().await;
            let status = eng
                .usage_ledger
                .lock()
                .map(|l| {
                    l.fim_status_today(
                        chrono::Utc::now(),
                        runtime.system.fim_warn_threshold_tokens,
                    )
                })
                .ok();
            Ok(json!({
                "ok": true,
                "enabled": runtime.system.fim_enabled,
                "model": runtime.system.fim_model,
                "warn_threshold_tokens": runtime.system.fim_warn_threshold_tokens,
                "status": status,
            }))
        }
        "inline_complete" => {
            let runtime = ctx.config.get();
            // W-11 Hard Gate: when Settings toggle is OFF (default), 0 ms return & 0 tokens burned.
            if !runtime.system.fim_enabled {
                return Ok(json!({
                    "ok": true,
                    "enabled": false,
                    "completion": "",
                    "fim_tokens_today": 0,
                    "warning_triggered": false,
                    "warning_threshold": runtime.system.fim_warn_threshold_tokens,
                }));
            }
            let prefix_raw = args.get("prefix").and_then(Value::as_str).unwrap_or("");
            let suffix_raw = args.get("suffix").and_then(Value::as_str).unwrap_or("");
            if prefix_raw.trim().is_empty() {
                return Ok(json!({
                    "ok": true,
                    "enabled": true,
                    "completion": "",
                    "warning_triggered": false,
                }));
            }
            let file_path = args.get("path").and_then(Value::as_str).unwrap_or("file");
            let language = args.get("language").and_then(Value::as_str).unwrap_or("text");

            // Keep prefix/suffix lean & prefix-cache-friendly (<= 120 prefix lines, <= 40 suffix lines)
            let prefix_lines: Vec<&str> = prefix_raw.lines().collect();
            let prefix_tail = if prefix_lines.len() > 120 {
                prefix_lines[prefix_lines.len() - 120..].join("\n")
            } else {
                prefix_raw.to_string()
            };
            let suffix_lines: Vec<&str> = suffix_raw.lines().collect();
            let suffix_head = if suffix_lines.len() > 40 {
                suffix_lines[..40].join("\n")
            } else {
                suffix_raw.to_string()
            };

            let eng = ctx.current_engine().await;
            let lease = match eng
                .pool
                .acquire(Some(&runtime.system.worker_provider))
                .await
            {
                Ok(l) => l,
                Err(_) => match eng.pool.acquire(None).await {
                    Ok(l) => l,
                    Err(e) => {
                        return Ok(json!({
                            "ok": false,
                            "enabled": true,
                            "completion": "",
                            "error": format!("No active API key for FIM: {e}"),
                        }));
                    }
                },
            };

            let model_id = select_fast_fim_model(&runtime.system.fim_model, &lease.config);
            let sys_prompt = "You are a silent Fill-in-the-Middle (FIM) code completion engine. Output ONLY the exact raw code to insert at <CURSOR> so the code compiles and reads idiomatically. NEVER wrap in markdown fences, NEVER repeat text already before <CURSOR>, and NEVER add explanations. If nothing useful should be inserted, output an empty string.";
            let user_prompt = format!(
                "File: {file_path} ({language})\n<PREFIX>\n{prefix_tail}\n</PREFIX>\n<SUFFIX>\n{suffix_head}\n</SUFFIX>\nInsert exact code at <CURSOR>:"
            );
            let mut sys_msg = llm_client::ChatMessage::system(sys_prompt);
            sys_msg.cache_breakpoint = true;
            let req = llm_client::LlmRequest {
                model: model_id.clone(),
                messages: vec![sys_msg, llm_client::ChatMessage::user(user_prompt)],
                tools: Vec::new(),
                max_tokens: Some(128),
                temperature: Some(0.1),
                reasoning_effort: Some("off".into()),
                prompt_caching: true,
                session_id: Some(format!("fim::{file_path}")),
            };

            let cancel = CancellationToken::new();
            let resp = match tokio::time::timeout(
                std::time::Duration::from_secs(12),
                lease.provider.complete(&req, None, cancel),
            )
            .await
            {
                Ok(Ok(r)) => r,
                Ok(Err(e)) => {
                    return Ok(json!({
                        "ok": false,
                        "enabled": true,
                        "completion": "",
                        "error": e.to_string(),
                    }));
                }
                Err(_) => {
                    return Ok(json!({
                        "ok": false,
                        "enabled": true,
                        "completion": "",
                        "error": "FIM completion timed out",
                    }));
                }
            };

            let completion = clean_fim_completion(&resp.content, &prefix_tail, &suffix_head);
            let fim_status = {
                let mut ledger = eng.usage_ledger.lock().unwrap_or_else(|e| e.into_inner());
                let st = ledger.record_fim_usage(
                    &lease.config.id,
                    &resp.usage,
                    chrono::Utc::now(),
                    runtime.system.fim_warn_threshold_tokens,
                );
                if let Some(lp) = eng.current_ledger_path() {
                    ledger.save(&lp);
                }
                st
            };

            Ok(json!({
                "ok": true,
                "enabled": true,
                "model": model_id,
                "completion": completion,
                "fim_tokens_today": fim_status.fim_tokens_today,
                "fim_requests_today": fim_status.fim_requests_today,
                "warning_active": fim_status.warning_active,
                "warning_triggered": fim_status.warning_triggered,
                "warning_threshold": fim_status.warning_threshold,
            }))
        }
        other => Err((-32601, format!("Unknown MCP tool '{other}'"))),
    }
}

/// Runs a single newline-delimited JSON-RPC 2.0 MCP stream (stdio or Windows Named Pipe)
/// with live asynchronous event notifications (`notifications/reef/event`).
pub async fn run_mcp_jsonrpc_loop<R, W>(
    ctx: Arc<McpServerContext>,
    mut reader: R,
    mut writer: W,
) -> std::io::Result<()>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
    let writer_task = tokio::spawn(async move {
        while let Some(line) = out_rx.recv().await {
            if writer.write_all(line.as_bytes()).await.is_err() {
                break;
            }
            if writer.write_all(b"\n").await.is_err() {
                break;
            }
            if writer.flush().await.is_err() {
                break;
            }
        }
    });

    // Forward global daemon events (live Cron/File-Watch Scheduler triggers, etc.) to connected UI clients
    let mut global_rx = ctx.global_events.subscribe();
    let global_out = out_tx.clone();
    let global_fwd = tokio::spawn(async move {
        while let Ok(ev) = global_rx.recv().await {
            let notif = json!({
                "jsonrpc": "2.0",
                "method": "notifications/reef/event",
                "params": { "data": ev },
            });
            if let Ok(s) = serde_json::to_string(&notif) {
                if global_out.send(s).is_err() {
                    break;
                }
            }
        }
    });

    let mut session_ws: Option<PathBuf> = None;
    let conn_cancel = CancellationToken::new();
    let mut line = String::new();
    loop {
        line.clear();
        let n = reader.read_line(&mut line).await?;
        if n == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: JsonRpcRequest = match serde_json::from_str(trimmed) {
            Ok(r) => r,
            Err(err) => {
                let resp = JsonRpcResponse {
                    jsonrpc: "2.0",
                    id: Value::Null,
                    result: None,
                    error: Some(JsonRpcError {
                        code: -32700,
                        message: format!("Parse error: {err}"),
                    }),
                };
                if let Ok(s) = serde_json::to_string(&resp) {
                    let _ = out_tx.send(s);
                }
                continue;
            }
        };

        let id = match req.id.clone() {
            Some(v) => v,
            None => continue, // notification without id
        };

        match req.method.as_str() {
            "initialize" => {
                if let Some(ws_str) = req
                    .params
                    .pointer("/clientInfo/workspace")
                    .or_else(|| req.params.get("workspace"))
                    .and_then(Value::as_str)
                {
                    let p = PathBuf::from(ws_str);
                    if p.is_dir() {
                        session_ws = Some(p);
                    }
                }
                let resp = JsonRpcResponse {
                    jsonrpc: "2.0",
                    id,
                    result: Some(json!({
                        "protocolVersion": "2024-11-05",
                        "serverInfo": {
                            "name": "reef",
                            "version": harness_core::APP_VERSION,
                        },
                        "capabilities": { "tools": {} }
                    })),
                    error: None,
                };
                if let Ok(s) = serde_json::to_string(&resp) {
                    let _ = out_tx.send(s);
                }
            }
            "tools/list" => {
                let resp = JsonRpcResponse {
                    jsonrpc: "2.0",
                    id,
                    result: Some(tool_catalog()),
                    error: None,
                };
                if let Ok(s) = serde_json::to_string(&resp) {
                    let _ = out_tx.send(s);
                }
            }
            "tools/call" => {
                let params: CallToolParams = match serde_json::from_value(req.params) {
                    Ok(p) => p,
                    Err(err) => {
                        let resp = JsonRpcResponse {
                            jsonrpc: "2.0",
                            id,
                            result: None,
                            error: Some(JsonRpcError {
                                code: -32602,
                                message: format!("Invalid tools/call params: {err}"),
                            }),
                        };
                        if let Ok(s) = serde_json::to_string(&resp) {
                            let _ = out_tx.send(s);
                        }
                        continue;
                    }
                };
                // Spawn concurrently so `cancel_job`, `steer_run`, or `list_capabilities` can arrive mid-run!
                let ctx_c = Arc::clone(&ctx);
                let out_c = out_tx.clone();
                let ws_c = session_ws.clone();
                let conn_c = conn_cancel.clone();
                tokio::spawn(async move {
                    let res = dispatch_tool_with_cancel(
                        &ctx_c,
                        &params.name,
                        params.arguments,
                        ws_c.as_ref(),
                        Some(out_c.clone()),
                        Some(conn_c),
                    )
                    .await;
                    let resp = match res {
                        Ok(val) => JsonRpcResponse {
                            jsonrpc: "2.0",
                            id,
                            result: Some(json!({
                                "content": [{
                                    "type": "text",
                                    "text": serde_json::to_string(&val).unwrap_or_default()
                                }],
                                "structuredContent": val,
                            })),
                            error: None,
                        },
                        Err((code, message)) => JsonRpcResponse {
                            jsonrpc: "2.0",
                            id,
                            result: None,
                            error: Some(JsonRpcError { code, message }),
                        },
                    };
                    if let Ok(s) = serde_json::to_string(&resp) {
                        let _ = out_c.send(s);
                    }
                });
            }
            other => {
                let resp = JsonRpcResponse {
                    jsonrpc: "2.0",
                    id,
                    result: None,
                    error: Some(JsonRpcError {
                        code: -32601,
                        message: format!("Method not found: {other}"),
                    }),
                };
                if let Ok(s) = serde_json::to_string(&resp) {
                    let _ = out_tx.send(s);
                }
            }
        }
    }

    // Cancel every in-flight agent/subagent run belonging to this disconnected pipe immediately
    conn_cancel.cancel();
    global_fwd.abort();
    drop(out_tx);
    let _ = writer_task.await;
    Ok(())
}

/// Spawns the background 15-second Cron / One-Shot / File-Watcher Scheduler daemon loop.
/// Fires `AgentEvent::ScheduleTriggered` over `global_events` to wake up any connected Reef IDE
/// window and executes due prompts in dedicated persisted sessions.
pub fn spawn_background_scheduler(ctx: Arc<McpServerContext>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(5));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let cfg_ws = ctx.config.get().system.target_workspace;
            let ws = if !cfg_ws.trim().is_empty() && Path::new(&cfg_ws).is_dir() {
                PathBuf::from(cfg_ws)
            } else {
                ctx.default_workspace.clone()
            };
            let due = match SchedulerRegistry::for_workspace(&ws).poll_due(chrono::Utc::now()) {
                Ok(d) => d,
                Err(_) => continue,
            };
            for task in due {
                let sid = format!("sched_{}", task.id);
                let _ = ctx.global_events.send(agent_engine::AgentEvent::ScheduleTriggered {
                    schedule_id: task.id.clone(),
                    name: task.name.clone(),
                    prompt: task.prompt.clone(),
                    session_id: sid.clone(),
                });
                let ctx_run = Arc::clone(&ctx);
                let ws_run = ws.clone();
                let prompt_run = task.prompt.clone();
                let max_sched_turns = ctx.config.get().system.max_schedule_turns.max(4);
                tokio::spawn(async move {
                    let _ = dispatch_tool(
                        &ctx_run,
                        "agent_run",
                        json!({
                            "workspace": ws_run,
                            "session_id": sid,
                            "prompt": prompt_run,
                            "mode": "act",
                            "max_turns": max_sched_turns,
                        }),
                        Some(&ws_run),
                        None,
                    )
                    .await;
                });
            }
        }
    })
}

#[cfg(windows)]
pub async fn start_mcp_named_pipe_server(
    ctx: Arc<McpServerContext>,
    pipe_name: &str,
) -> std::io::Result<tokio::task::JoinHandle<()>> {
    use tokio::io::BufReader;
    use tokio::net::windows::named_pipe::ServerOptions;

    let _sched_handle = spawn_background_scheduler(Arc::clone(&ctx));
    let pipe_owned = pipe_name.to_string();
    let first_server = ServerOptions::new()
        .first_pipe_instance(true)
        .reject_remote_clients(true)
        .create(&pipe_owned)?;

    let handle = tokio::spawn(async move {
        let mut server = first_server;
        loop {
            if let Err(err) = server.connect().await {
                tracing::warn!(error = %err, "MCP named pipe accept failed");
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                continue;
            }
            let connected = server;
            server = match ServerOptions::new()
                .reject_remote_clients(true)
                .create(&pipe_owned)
            {
                Ok(s) => s,
                Err(err) => {
                    tracing::error!(error = %err, "failed to recreate MCP named pipe instance");
                    break;
                }
            };
            let ctx_c = Arc::clone(&ctx);
            tokio::spawn(async move {
                let (r, w) = tokio::io::split(connected);
                let _ = run_mcp_jsonrpc_loop(ctx_c, BufReader::new(r), w).await;
            });
        }
    });
    Ok(handle)
}

pub fn ensure_default_recipes(workspace_root: &Path) {
    let dir = workspace_root.join("recipes");
    if dir.exists() {
        return;
    }
    let _ = std::fs::create_dir_all(&dir);
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersistedSessionFile {
    session_id: String,
    title: String,
    #[serde(default)]
    custom_title: Option<String>,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    workspace_path: Option<String>,
    #[serde(default)]
    workspace_name: Option<String>,
    model: String,
    updated_at: String,
    last_prompt_tokens: u64,
    total_cost_usd: f64,
    message_count: usize,
    applied_files: Vec<String>,
    backup_ids: Vec<String>,
    messages: Vec<llm_client::ChatMessage>,
}

fn validate_recipe_path(
    ws: &Path,
    default_ws: &Path,
    raw_path: &str,
) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("recipe path must not be empty".into());
    }
    let candidate = if Path::new(trimmed).is_absolute() {
        PathBuf::from(trimmed)
    } else {
        ws.join(trimmed)
    };
    let canon = std::fs::canonicalize(&candidate)
        .map_err(|_| format!("recipe file not found: '{raw_path}'"))?;
    let allowed_roots = [
        ws.join("recipes"),
        default_ws.join("recipes"),
    ];
    for root in &allowed_roots {
        if let Ok(croot) = std::fs::canonicalize(root) {
            if canon.starts_with(&croot) && canon.is_file() {
                return Ok(canon);
            }
        }
    }
    Err(format!(
        "recipe path '{raw_path}' is outside allowed recipes/ directory"
    ))
}

fn safe_session_slug(session_id: &str) -> Result<String, String> {
    let trimmed = session_id.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." || trimmed.contains("..") {
        return Err(format!("invalid session_id '{session_id}'"));
    }
    let safe: String = trimmed
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    if safe.is_empty() || safe.chars().all(|c| c == '_') {
        return Err(format!("invalid session_id '{session_id}'"));
    }
    Ok(safe)
}

fn session_dir_path(ws: &Path, session_id: &str) -> Result<PathBuf, String> {
    let safe = safe_session_slug(session_id)?;
    Ok(ws.join("agent-workspace").join("sessions").join(safe))
}

fn global_sessions_root() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("REEF_GLOBAL_SESSIONS_DIR") {
        let t = explicit.trim();
        if !t.is_empty() {
            return Some(PathBuf::from(t));
        }
    }
    #[cfg(test)]
    {
        None
    }
    #[cfg(not(test))]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            let p = PathBuf::from(appdata).join("Reef").join("sessions");
            return Some(p);
        }
        std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(|h| PathBuf::from(h).join(".reef").join("sessions"))
    }
}

fn normalize_workspace_key(ws: &Path) -> String {
    let canon = std::fs::canonicalize(ws).unwrap_or_else(|_| ws.to_path_buf());
    let mut s = canon.to_string_lossy().to_string();
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        s = stripped.to_string();
    }
    s.replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

fn workspace_display_name(ws: &Path) -> String {
    let canon = std::fs::canonicalize(ws).unwrap_or_else(|_| ws.to_path_buf());
    let mut s = canon.to_string_lossy().to_string();
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        s = stripped.to_string();
    }
    Path::new(&s)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| s)
}

fn clean_workspace_display_path(ws: &Path) -> String {
    let canon = std::fs::canonicalize(ws).unwrap_or_else(|_| ws.to_path_buf());
    let s = canon.to_string_lossy().to_string();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

fn record_workspace_last_session_in(global_root: &Path, ws: &Path, session_id: &str) {
    let _ = std::fs::create_dir_all(global_root);
    let idx_path = global_root.join("_workspace_last.json");
    let mut map: serde_json::Map<String, Value> = std::fs::read_to_string(&idx_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let key = normalize_workspace_key(ws);
    if session_id.trim().is_empty() {
        map.remove(&key);
    } else {
        map.insert(
            key,
            json!({
                "session_id": session_id,
                "workspace_path": clean_workspace_display_path(ws),
                "updated_at": chrono::Utc::now().to_rfc3339(),
            }),
        );
    }
    let _ = std::fs::write(
        idx_path,
        serde_json::to_string_pretty(&Value::Object(map)).unwrap_or_default(),
    );
}

fn remove_session_from_workspace_last_in(global_root: &Path, session_id: &str) {
    let idx_path = global_root.join("_workspace_last.json");
    let Ok(raw) = std::fs::read_to_string(&idx_path) else {
        return;
    };
    let Ok(mut map) = serde_json::from_str::<serde_json::Map<String, Value>>(&raw) else {
        return;
    };
    let before = map.len();
    map.retain(|_, v| v.get("session_id").and_then(Value::as_str) != Some(session_id));
    if map.len() != before {
        let _ = std::fs::write(
            idx_path,
            serde_json::to_string_pretty(&Value::Object(map)).unwrap_or_default(),
        );
    }
}

fn read_workspace_last_session_in(global_root: &Path, ws: &Path) -> Option<String> {
    let idx_path = global_root.join("_workspace_last.json");
    let raw = std::fs::read_to_string(&idx_path).ok()?;
    let map: serde_json::Map<String, Value> = serde_json::from_str(&raw).ok()?;
    let key = normalize_workspace_key(ws);
    map.get(&key)
        .and_then(|v| v.get("session_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn select_fast_fim_model(
    configured_model: &str,
    ep: &harness_core::config::ApiProviderEndpoint,
) -> String {
    let trimmed = configured_model.trim();
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }
    // Auto-select the cheapest/fastest Flash/Mini/Lite model on this endpoint for low-cost FIM
    if let Some(m) = ep.discovered_models.iter().find(|m| {
        let low = m.id.to_ascii_lowercase();
        (low.contains("flash") || low.contains("mini") || low.contains("lite") || low.contains("haiku"))
            && !low.contains("jb")
    }) {
        return m.id.clone();
    }
    if let Some(m) = ep.discovered_models.first() {
        return m.id.clone();
    }
    ep.default_model.clone()
}

fn clean_fim_completion(raw: &str, prefix: &str, suffix: &str) -> String {
    let mut s = raw.replace("\r\n", "\n");
    let trimmed = s.trim();
    // Strip markdown fences if the model wrapped the suggestion
    if trimmed.starts_with("```") && trimmed.ends_with("```") {
        if let Some(first_nl) = trimmed.find('\n') {
            let after = &trimmed[first_nl + 1..];
            if let Some(last_fence) = after.rfind("```") {
                s = after[..last_fence].trim_end_matches('\n').to_string();
            }
        }
    }
    // Strip <CURSOR> or <COMPLETION> marker leaks
    s = s
        .replace("<CURSOR>", "")
        .replace("<COMPLETION>", "")
        .replace("</COMPLETION>", "");

    // Remove repeated current-line prefix overlap so Ghost-Text aligns seamlessly at the cursor
    let cur_line_prefix = prefix.rsplit('\n').next().unwrap_or("");
    if !cur_line_prefix.is_empty() && s.starts_with(cur_line_prefix) {
        s = s[cur_line_prefix.len()..].to_string();
    } else if !cur_line_prefix.trim().is_empty() {
        let trimmed_p = cur_line_prefix.trim_start();
        if s.starts_with(trimmed_p) {
            s = s[trimmed_p.len()..].to_string();
        }
    }

    // Trim duplicate suffix overlap if model echoed the beginning of the next line
    let next_line_suffix = suffix.lines().next().unwrap_or("").trim();
    if !next_line_suffix.is_empty() && s.trim_end().ends_with(next_line_suffix) {
        let trimmed_end = s.trim_end();
        if let Some(stripped) = trimmed_end.strip_suffix(next_line_suffix) {
            s = stripped.to_string();
        }
    }

    // Cap single inline suggestion cleanly to <= 8 lines so it stays sleek and non-intrusive
    let lines: Vec<&str> = s.lines().collect();
    if lines.len() > 8 {
        s = lines[..8].join("\n");
    }
    if s.trim().is_empty() {
        String::new()
    } else {
        s
    }
}

fn sanitize_session_title(raw: &str, fallback: &str) -> String {
    let (clean_user, files) = parse_user_display_content_and_files(raw);
    let mut candidate = clean_user.trim().to_string();
    if candidate.is_empty() {
        if let Some(first_file) = files
            .first()
            .and_then(|v| v.get("name"))
            .and_then(Value::as_str)
        {
            candidate = first_file.to_string();
        }
    }
    if let Some(idx) = candidate.find("<workspace_context>") {
        candidate.truncate(idx);
    }
    let first_line = candidate
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with("[ACTIVE MODE:"))
        .unwrap_or("")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let clipped: String = first_line.chars().take(68).collect();
    if clipped.is_empty() {
        fallback.to_string()
    } else {
        clipped
    }
}

/// Applies a partial/interrupted live checkpoint to `LiveSessionState`.
/// Returns `true` if the session messages changed and should be persisted to disk.
///
/// Cancellation policy (v1.5.3):
/// - User-initiated Stop (`is_cancel == true`) with ZERO modified files (`snap.applied_files.is_empty()`):
///   discard the cancelled user prompt and partial exploration completely from `st.messages` so
///   the next user prompt starts cleanly with zero leakage of the aborted request.
/// - User-initiated Stop AFTER files were modified (`!snap.applied_files.is_empty()`):
///   preserve the file-edit audit trail and backups, and append an explicit cancellation boundary
///   instructing the LLM to abandon the cancelled request completely unless asked to resume.
/// - Unintentional interruption (`is_cancel == false`, e.g. network drop):
///   preserve completed steps so the user can seamlessly continue.
fn apply_interrupted_checkpoint_to_session(
    st: &mut LiveSessionState,
    snap: &agent_engine::LiveTurnCheckpoint,
    is_cancel: bool,
    err_msg: &str,
) -> bool {
    st.total_usage.accumulate(&snap.usage);
    if is_cancel && snap.applied_files.is_empty() {
        return false;
    }

    let mut partial_msgs = snap.messages.clone();
    llm_client::enforce_message_history_invariants(&mut partial_msgs);
    let note = if is_cancel {
        "[CANCELLED BY USER] The previous request was stopped by the user after saving the file edits above. Abandon that cancelled request completely: do NOT continue, resume, or ask clarifying questions about it unless the user explicitly asks to resume it."
            .to_string()
    } else {
        format!(
            "[Turn interrupted: {err_msg}. Completed steps and file edits above were saved.]"
        )
    };
    let last_is_assistant_text = partial_msgs
        .last()
        .map(|m| m.role == llm_client::ChatRole::Assistant && m.tool_calls.is_empty())
        .unwrap_or(false);
    if is_cancel {
        // Always record the explicit cancellation boundary on user Stop even if the model had streamed partial text.
        if last_is_assistant_text {
            if let Some(last) = partial_msgs.last_mut() {
                if !last.content.contains("[CANCELLED BY USER]") {
                    if !last.content.trim().is_empty() {
                        last.content.push_str("\n\n");
                    }
                    last.content.push_str(&note);
                }
            }
        } else {
            partial_msgs.push(llm_client::ChatMessage::assistant(note));
        }
    } else if !last_is_assistant_text {
        partial_msgs.push(llm_client::ChatMessage::assistant(note));
    }

    st.messages = partial_msgs;
    st.last_prompt_tokens = snap.last_prompt_tokens;
    st.compactions += snap.compactions_performed;
    if !snap.seen_reads.is_empty() {
        st.seen_reads = snap.seen_reads.clone();
    }
    if !snap.plan_steps.is_empty() {
        st.plan_steps = snap.plan_steps.clone();
    }
    st.cumulative_turns = st.cumulative_turns.saturating_add(snap.tool_turns.max(1));
    if snap.frozen_workspace_block.is_some() {
        st.frozen_workspace_block = snap.frozen_workspace_block.clone();
    }
    for f in &snap.applied_files {
        if !st.applied_files.contains(f) {
            st.applied_files.push(f.clone());
        }
    }
    for b in &snap.backup_ids {
        if !st.backup_ids.contains(b) {
            st.backup_ids.push(b.clone());
        }
    }
    true
}

#[allow(clippy::too_many_arguments)]
fn write_session_dir_payload(
    dir: &Path,
    ws: &Path,
    session_id: &str,
    title: &str,
    model: &str,
    messages: &[llm_client::ChatMessage],
    usage: &harness_core::models::TokenUsage,
    last_prompt_tokens: u64,
    applied_files: &[String],
    backup_ids: &[String],
) {
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let prev_meta = std::fs::read_to_string(dir.join("meta.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let preserved_pinned = prev_meta
        .as_ref()
        .and_then(|v| v.get("pinned"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let preserved_custom_title = prev_meta
        .as_ref()
        .and_then(|v| v.get("custom_title"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let effective_title = preserved_custom_title
        .clone()
        .unwrap_or_else(|| title.to_string());
    let ws_path_str = clean_workspace_display_path(ws);
    let ws_name_str = workspace_display_name(ws);
    let now = chrono::Utc::now().to_rfc3339();
    let msg_cnt = count_visible_user_turns(messages);
    let meta = json!({
        "session_id": session_id,
        "title": effective_title,
        "custom_title": preserved_custom_title,
        "pinned": preserved_pinned,
        "workspace_path": ws_path_str,
        "workspace_name": ws_name_str,
        "model": model,
        "updated_at": now,
        "last_prompt_tokens": last_prompt_tokens,
        "total_cost_usd": usage.estimated_cost_usd,
        "message_count": msg_cnt,
        "applied_files_count": applied_files.len(),
    });
    let _ = std::fs::write(
        dir.join("meta.json"),
        serde_json::to_string_pretty(&meta).unwrap_or_default(),
    );
    let full = PersistedSessionFile {
        session_id: session_id.to_string(),
        title: effective_title,
        custom_title: preserved_custom_title,
        pinned: preserved_pinned,
        workspace_path: Some(ws_path_str),
        workspace_name: Some(ws_name_str),
        model: model.to_string(),
        updated_at: now,
        last_prompt_tokens,
        total_cost_usd: usage.estimated_cost_usd,
        message_count: msg_cnt,
        applied_files: applied_files.to_vec(),
        backup_ids: backup_ids.to_vec(),
        messages: messages.to_vec(),
    };
    if let Ok(bytes) = serde_json::to_vec(&full) {
        let _ = std::fs::write(dir.join("history.json"), bytes);
    }
}

#[allow(clippy::too_many_arguments)]
fn persist_session_to_disk_with_global(
    ws: &Path,
    global_root: Option<&Path>,
    session_id: &str,
    title: &str,
    model: &str,
    messages: &[llm_client::ChatMessage],
    usage: &harness_core::models::TokenUsage,
    last_prompt_tokens: u64,
    applied_files: &[String],
    backup_ids: &[String],
) {
    let Ok(safe) = safe_session_slug(session_id) else {
        return;
    };
    if let Ok(local_dir) = session_dir_path(ws, session_id) {
        write_session_dir_payload(
            &local_dir,
            ws,
            session_id,
            title,
            model,
            messages,
            usage,
            last_prompt_tokens,
            applied_files,
            backup_ids,
        );
    }
    if let Some(gr) = global_root {
        let global_dir = gr.join(&safe);
        write_session_dir_payload(
            &global_dir,
            ws,
            session_id,
            title,
            model,
            messages,
            usage,
            last_prompt_tokens,
            applied_files,
            backup_ids,
        );
        record_workspace_last_session_in(gr, ws, session_id);
    }
}

#[allow(clippy::too_many_arguments)]
fn persist_session_to_disk(
    ws: &Path,
    session_id: &str,
    title: &str,
    model: &str,
    messages: &[llm_client::ChatMessage],
    usage: &harness_core::models::TokenUsage,
    last_prompt_tokens: u64,
    applied_files: &[String],
    backup_ids: &[String],
) {
    let global_root = global_sessions_root();
    persist_session_to_disk_with_global(
        ws,
        global_root.as_deref(),
        session_id,
        title,
        model,
        messages,
        usage,
        last_prompt_tokens,
        applied_files,
        backup_ids,
    );
}

fn is_visible_user_message(m: &llm_client::ChatMessage) -> bool {
    if !matches!(m.role, llm_client::ChatRole::User) {
        return false;
    }
    let t = m.content.trim();
    if t.starts_with("[SEMANTIC COMPACTION CHECKPOINT")
        || t.starts_with("[SESSION COMPACTION CHECKPOINT")
        || t.starts_with("[COMPACTION CHECKPOINT")
    {
        return false;
    }
    true
}

fn count_visible_user_turns(messages: &[llm_client::ChatMessage]) -> usize {
    messages.iter().filter(|m| is_visible_user_message(m)).count()
}

fn find_raw_message_index_for_visible_user_turn(
    messages: &[llm_client::ChatMessage],
    target_turn_idx: usize,
) -> Option<usize> {
    let mut seen = 0usize;
    for (i, m) in messages.iter().enumerate() {
        if is_visible_user_message(m) {
            if seen == target_turn_idx {
                return Some(i);
            }
            seen += 1;
        }
    }
    None
}

struct SessionsListResult {
    sessions: Vec<Value>,
    last_workspace_session_id: Option<String>,
}

fn scan_sessions_root_into(
    root: &Path,
    default_ws: Option<&Path>,
    current_ws_key: &str,
    by_id: &mut HashMap<String, Value>,
) {
    let Ok(rd) = std::fs::read_dir(root) else {
        return;
    };
    for entry in rd.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let mp = entry.path().join("meta.json");
        let Ok(raw) = std::fs::read_to_string(&mp) else {
            continue;
        };
        let Ok(mut v) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(obj) = v.as_object_mut() else {
            continue;
        };
        let sid = obj
            .get("session_id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if sid.is_empty() {
            continue;
        }
        let custom = obj
            .get("custom_title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if let Some(ct) = custom {
            obj.insert("title".into(), Value::String(ct));
        } else if let Some(t) = obj.get("title").and_then(Value::as_str).map(str::to_string) {
            obj.insert("title".into(), Value::String(sanitize_session_title(&t, &sid)));
        }
        if !obj.contains_key("pinned") {
            obj.insert("pinned".into(), Value::Bool(false));
        }
        let ws_path_val = obj
            .get("workspace_path")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| default_ws.map(clean_workspace_display_path))
            .unwrap_or_default();
        let ws_name_val = obj
            .get("workspace_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                if !ws_path_val.is_empty() {
                    Some(workspace_display_name(Path::new(&ws_path_val)))
                } else {
                    default_ws.map(workspace_display_name)
                }
            })
            .unwrap_or_default();
        let is_cur = !ws_path_val.is_empty()
            && normalize_workspace_key(Path::new(&ws_path_val)) == current_ws_key;
        obj.insert("workspace_path".into(), Value::String(ws_path_val));
        obj.insert("workspace_name".into(), Value::String(ws_name_val));
        obj.insert("is_current_workspace".into(), Value::Bool(is_cur));

        let new_ts = obj
            .get("updated_at")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let replace = match by_id.get(&sid) {
            None => true,
            Some(prev) => {
                let prev_ts = prev.get("updated_at").and_then(Value::as_str).unwrap_or("");
                new_ts.as_str() >= prev_ts
            }
        };
        if replace {
            by_id.insert(sid, v);
        }
    }
}

fn list_persisted_sessions_with_global(
    ws: &Path,
    global_root: Option<&Path>,
    scope: &str,
) -> SessionsListResult {
    let cur_key = normalize_workspace_key(ws);
    let mut by_id: HashMap<String, Value> = HashMap::new();
    let local_root = ws.join("agent-workspace").join("sessions");
    scan_sessions_root_into(&local_root, Some(ws), &cur_key, &mut by_id);
    if let Some(gr) = global_root {
        scan_sessions_root_into(gr, None, &cur_key, &mut by_id);
    }

    // Resolve last active session belonging to THIS workspace (pinned preference: _workspace_last.json -> newest session in ws)
    let mut last_ws_sid: Option<String> = global_root
        .and_then(|gr| read_workspace_last_session_in(gr, ws))
        .filter(|sid| by_id.contains_key(sid));
    if last_ws_sid.is_none() {
        last_ws_sid = by_id
            .values()
            .filter(|v| {
                v.get("is_current_workspace")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                    && v.get("message_count").and_then(Value::as_u64).unwrap_or(0) > 0
            })
            .max_by(|a, b| {
                let ta = a.get("updated_at").and_then(Value::as_str).unwrap_or("");
                let tb = b.get("updated_at").and_then(Value::as_str).unwrap_or("");
                ta.cmp(tb)
            })
            .and_then(|v| v.get("session_id").and_then(Value::as_str))
            .map(str::to_string);
    }

    let mut out: Vec<Value> = by_id
        .into_values()
        .filter(|v| {
            if scope == "workspace" {
                v.get("is_current_workspace")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
            } else {
                true
            }
        })
        .collect();

    out.sort_by(|a, b| {
        let pa = a.get("pinned").and_then(Value::as_bool).unwrap_or(false);
        let pb = b.get("pinned").and_then(Value::as_bool).unwrap_or(false);
        pb.cmp(&pa).then_with(|| {
            let ta = a.get("updated_at").and_then(Value::as_str).unwrap_or("");
            let tb = b.get("updated_at").and_then(Value::as_str).unwrap_or("");
            tb.cmp(ta)
        })
    });
    out.truncate(150);
    SessionsListResult {
        sessions: out,
        last_workspace_session_id: last_ws_sid,
    }
}

fn load_persisted_session_with_global(
    ws: &Path,
    global_root: Option<&Path>,
    session_id: &str,
) -> Result<PersistedSessionFile, String> {
    let safe = safe_session_slug(session_id)?;
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(gr) = global_root {
        candidates.push(gr.join(&safe).join("history.json"));
    }
    if let Ok(local_dir) = session_dir_path(ws, session_id) {
        candidates.push(local_dir.join("history.json"));
    }
    let mut last_err = String::from("session not found");
    for hp in candidates {
        if !hp.is_file() {
            continue;
        }
        match std::fs::read_to_string(&hp) {
            Ok(raw) => {
                return serde_json::from_str(&raw)
                    .map_err(|e| format!("corrupt session history: {e}"));
            }
            Err(e) => last_err = format!("failed to load session: {e}"),
        }
    }
    Err(last_err)
}

fn mutate_persisted_session_dirs<F: FnMut(&Path)>(
    ws: &Path,
    global_root: Option<&Path>,
    session_id: &str,
    mut f: F,
) -> Result<(), String> {
    let safe = safe_session_slug(session_id)?;
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(gr) = global_root {
        let gd = gr.join(&safe);
        if gd.is_dir() {
            // If this global session came from another workspace, also keep that workspace copy in sync
            if let Ok(raw) = std::fs::read_to_string(gd.join("meta.json")) {
                if let Ok(mv) = serde_json::from_str::<Value>(&raw) {
                    if let Some(orig_ws) = mv.get("workspace_path").and_then(Value::as_str) {
                        let od = PathBuf::from(orig_ws)
                            .join("agent-workspace")
                            .join("sessions")
                            .join(&safe);
                        if od.is_dir() && !dirs.contains(&od) {
                            dirs.push(od);
                        }
                    }
                }
            }
            dirs.push(gd);
        }
    }
    if let Ok(ld) = session_dir_path(ws, session_id) {
        if ld.is_dir() && !dirs.contains(&ld) {
            dirs.push(ld);
        }
    }
    for d in dirs {
        f(&d);
    }
    Ok(())
}

fn delete_persisted_session_with_global(
    ws: &Path,
    global_root: Option<&Path>,
    session_id: &str,
) -> Result<bool, String> {
    let mut removed = false;
    mutate_persisted_session_dirs(ws, global_root, session_id, |dir| {
        if dir.exists() && std::fs::remove_dir_all(dir).is_ok() {
            removed = true;
        }
    })?;
    if let Some(gr) = global_root {
        remove_session_from_workspace_last_in(gr, session_id);
    }
    Ok(removed)
}

/// R-17 / U-13: Reconstructs full UI display messages from persisted raw LLM history,
/// emitting chronological interleaved `segments` (`work_group` with per-turn thoughts/tools +
/// persistent `speech` bubbles for EVERY assistant turn that spoke) alongside backward-compatible
/// `text`, `reasoning`, and `tools` fields, and extracting `[PRE-LOADED @FILE '...']` chips.
fn build_session_display_messages(messages: &[ChatMessage]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    let mut pending_reasoning: Vec<String> = Vec::new();
    let mut pending_tools: Vec<Value> = Vec::new();
    let mut pending_segments: Vec<Value> = Vec::new();
    // Maps tool_call_id -> (pending_tools_idx, segment_idx, item_idx_in_segment)
    let mut tool_loc_by_id: HashMap<String, (usize, usize, usize)> = HashMap::new();

    let flush_pending_assistant = |out: &mut Vec<Value>,
                                   pending_reasoning: &mut Vec<String>,
                                   pending_tools: &mut Vec<Value>,
                                   pending_segments: &mut Vec<Value>,
                                   tool_loc_by_id: &mut HashMap<String, (usize, usize, usize)>,
                                   final_text: &str| {
        let text = final_text.trim();
        if text.is_empty()
            && pending_tools.is_empty()
            && pending_reasoning.is_empty()
            && pending_segments.is_empty()
        {
            return;
        }
        let reasoning_joined = pending_reasoning.join("\n\n");
        let segs = std::mem::take(pending_segments);
        out.push(json!({
            "role": "assistant",
            "text": text,
            "reasoning": if reasoning_joined.is_empty() { Value::Null } else { Value::String(reasoning_joined) },
            "tools": std::mem::take(pending_tools),
            "segments": segs,
        }));
        pending_reasoning.clear();
        tool_loc_by_id.clear();
    };

    for m in messages {
        match m.role {
            llm_client::ChatRole::System => continue,
            llm_client::ChatRole::User => {
                if !pending_tools.is_empty()
                    || !pending_reasoning.is_empty()
                    || !pending_segments.is_empty()
                {
                    flush_pending_assistant(
                        &mut out,
                        &mut pending_reasoning,
                        &mut pending_tools,
                        &mut pending_segments,
                        &mut tool_loc_by_id,
                        "",
                    );
                }
                let trimmed_u = m.content.trim_start();
                if trimmed_u.starts_with("[CONTEXT CHECKPOINT")
                    || trimmed_u.starts_with("Attached visual screenshot(s) captured by the tool above.")
                    || trimmed_u.starts_with("Attached visual image(s) from the tool above.")
                    || trimmed_u.starts_with("[System: Previous turn hit")
                    || trimmed_u.starts_with("[System: Before concluding, verify")
                {
                    continue;
                }
                let (clean_text, files) = parse_user_display_content_and_files(&m.content);
                if clean_text.is_empty() && files.is_empty() {
                    continue;
                }
                out.push(json!({
                    "role": "user",
                    "text": clean_text,
                    "files": files,
                }));
            }
            llm_client::ChatRole::Assistant => {
                if m.content.trim()
                    == "Context checkpoint loaded. Resuming from the verified ledger and active state."
                    && m.tool_calls.is_empty()
                {
                    continue;
                }
                let r_opt = m
                    .reasoning
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let has_work = r_opt.is_some() || !m.tool_calls.is_empty();
                if has_work {
                    // Reuse trailing work_group segment if the previous segment is also a work_group
                    let need_new_group = pending_segments
                        .last()
                        .and_then(|s| s.get("kind").and_then(Value::as_str))
                        != Some("work_group");
                    if need_new_group {
                        pending_segments.push(json!({
                            "kind": "work_group",
                            "focus": "",
                            "durationMs": 0,
                            "items": [],
                        }));
                    }
                    let seg_idx = pending_segments.len() - 1;
                    if let Some(r) = r_opt {
                        pending_reasoning.push(r.to_string());
                        if let Some(items) = pending_segments[seg_idx]
                            .get_mut("items")
                            .and_then(Value::as_array_mut)
                        {
                            items.push(json!({
                                "kind": "thought",
                                "text": r,
                                "durationMs": 0,
                            }));
                        }
                    }
                    for tc in &m.tool_calls {
                        let args_preview: String = match tc.name.as_str() {
                            "file_write" => {
                                let p = tc.arguments.get("path").and_then(Value::as_str).unwrap_or("");
                                let op = tc.arguments.get("op").and_then(Value::as_str).unwrap_or("update");
                                let line_cnt = tc
                                    .arguments
                                    .get("content")
                                    .and_then(Value::as_str)
                                    .map(|s| s.lines().count())
                                    .unwrap_or(0);
                                json!({ "kind": "file_change", "path": p, "op": op, "lines": line_cnt })
                                    .to_string()
                            }
                            "apply_patch" => {
                                let patch = tc.arguments.get("patch").and_then(Value::as_str).unwrap_or("");
                                let files: Vec<&str> = patch
                                    .lines()
                                    .filter_map(|l| {
                                        l.strip_prefix("*** Update File: ")
                                            .or_else(|| l.strip_prefix("*** Add File: "))
                                            .or_else(|| l.strip_prefix("*** Delete File: "))
                                    })
                                    .take(6)
                                    .collect();
                                let added = patch.lines().filter(|l| l.starts_with('+') && !l.starts_with("+++")).count();
                                let removed = patch.lines().filter(|l| l.starts_with('-') && !l.starts_with("---")).count();
                                json!({ "kind": "file_change", "files": files, "op": "patch", "added": added, "removed": removed })
                                    .to_string()
                            }
                            "file_patch" | "replace_lines" => {
                                let p = tc.arguments.get("path").and_then(Value::as_str).unwrap_or("");
                                json!({ "kind": "file_change", "path": p, "op": tc.name }).to_string()
                            }
                            _ => serde_json::to_string(&tc.arguments)
                                .unwrap_or_default()
                                .chars()
                                .take(300)
                                .collect(),
                        };
                        let label = format_tool_label_for_session(&tc.name, &tc.arguments);
                        let tool_obj = json!({
                            "name": tc.name,
                            "label": label,
                            "argsPreview": args_preview,
                            "ok": true,
                            "outputExcerpt": "",
                        });
                        let flat_idx = pending_tools.len();
                        pending_tools.push(tool_obj.clone());
                        let mut item_idx = 0usize;
                        if let Some(items) = pending_segments[seg_idx]
                            .get_mut("items")
                            .and_then(Value::as_array_mut)
                        {
                            item_idx = items.len();
                            items.push(json!({
                                "kind": "tool",
                                "tool": tool_obj,
                            }));
                        }
                        if pending_segments[seg_idx]
                            .get("focus")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .is_empty()
                        {
                            pending_segments[seg_idx]["focus"] = Value::String(label);
                        }
                        tool_loc_by_id.insert(tc.id.clone(), (flat_idx, seg_idx, item_idx));
                    }
                }
                let spoken = m.content.trim();
                if !spoken.is_empty() {
                    // U-13: Preserve EVERY spoken assistant bubble (including intermediate updates
                    // emitted alongside tool calls!) in exact chronological order!
                    pending_segments.push(json!({
                        "kind": "speech",
                        "text": spoken,
                        "isFinal": m.tool_calls.is_empty(),
                    }));
                }
                if !spoken.is_empty() && m.tool_calls.is_empty() {
                    flush_pending_assistant(
                        &mut out,
                        &mut pending_reasoning,
                        &mut pending_tools,
                        &mut pending_segments,
                        &mut tool_loc_by_id,
                        spoken,
                    );
                }
            }
            llm_client::ChatRole::Tool => {
                if let Some(cid) = m.tool_call_id.as_deref() {
                    if let Some(&(flat_idx, seg_idx, item_idx)) = tool_loc_by_id.get(cid) {
                        let up = m.content.to_ascii_uppercase();
                        let ok = !(up.contains("ERROR:")
                            || up.contains("BLOCKED:")
                            || up.contains("FAILED:"));
                        let excerpt: String = m.content.trim().chars().take(240).collect();
                        if let Some(obj) = pending_tools.get_mut(flat_idx).and_then(Value::as_object_mut) {
                            obj.insert("ok".into(), json!(ok));
                            obj.insert("outputExcerpt".into(), json!(excerpt.clone()));
                        }
                        if let Some(tool_obj) = pending_segments
                            .get_mut(seg_idx)
                            .and_then(|s| s.get_mut("items"))
                            .and_then(Value::as_array_mut)
                            .and_then(|arr| arr.get_mut(item_idx))
                            .and_then(|it| it.get_mut("tool"))
                            .and_then(Value::as_object_mut)
                        {
                            tool_obj.insert("ok".into(), json!(ok));
                            tool_obj.insert("outputExcerpt".into(), json!(excerpt));
                        }
                    }
                }
            }
        }
    }

    if !pending_tools.is_empty() || !pending_reasoning.is_empty() || !pending_segments.is_empty() {
        flush_pending_assistant(
            &mut out,
            &mut pending_reasoning,
            &mut pending_tools,
            &mut pending_segments,
            &mut tool_loc_by_id,
            "",
        );
    }
    out
}

fn format_tool_label_for_session(name: &str, args: &Value) -> String {
    let get_s = |k: &str| args.get(k).and_then(Value::as_str).unwrap_or("").trim();
    match name {
        "read_file" => format!("Read {}", get_s("path")),
        "grep_search" => format!("Searched \"{}\"", get_s("query")),
        "find_files" => format!("Found files {}", get_s("glob")),
        "list_dir" => format!("Listed {}", if get_s("path").is_empty() { "." } else { get_s("path") }),
        "run_cmd" => format!("Ran `{}`", get_s("cmd").chars().take(60).collect::<String>()),
        "file_write" => format!("Wrote {}", get_s("path")),
        "apply_patch" => "Applied patch".to_string(),
        "call_extended_tool" => format!("Ran {}", get_s("tool")),
        other => format!("Ran {other}"),
    }
}

fn parse_user_display_content_and_files(raw: &str) -> (String, Vec<Value>) {
    let mut files = Vec::new();
    // Extract `[PRE-LOADED @FILE '<rel>' (lines 1..N) ...]` headers as file chips
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("[PRE-LOADED @FILE '") {
            if let Some(end_q) = rest.find('\'') {
                let rel = rest[..end_q].trim();
                let name = Path::new(rel)
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| rel.to_string());
                let line_count = rest[end_q..]
                    .find("lines 1..")
                    .and_then(|pos| {
                        let tail = &rest[end_q + pos + 9..];
                        let digits: String = tail.chars().take_while(|c| c.is_ascii_digit()).collect();
                        digits.parse::<usize>().ok()
                    })
                    .unwrap_or(0);
                if !rel.is_empty() {
                    files.push(json!({
                        "name": name,
                        "relPath": rel,
                        "lineCount": line_count,
                    }));
                }
            }
        }
    }

    // Strip internal preloaded/context/mode suffixes from the displayed user bubble
    let mut cut_at = raw.len();
    for marker in [
        "\n\n[PRE-LOADED @FILE '",
        "\n\n<workspace_context>",
        "\n\n[ACTIVE MODE:",
        "\n\n[CURRENT TURN MODE ONLY:",
        "\n\n[ZERO-TURN FILE",
    ] {
        if let Some(idx) = raw.find(marker) {
            if idx < cut_at {
                cut_at = idx;
            }
        }
    }
    let clean = raw[..cut_at].trim().to_string();
    (clean, files)
}

fn collect_workspace_files(ws: &Path, query: &str, limit: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack = vec![ws.to_path_buf()];
    let skip_dirs = [
        ".git",
        "target",
        "node_modules",
        "ide-runtime",
        "agent-workspace",
        ".reef",
        "OCR",
        "dist",
    ];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if p.is_dir() {
                if !skip_dirs.iter().any(|s| name.eq_ignore_ascii_case(s)) {
                    stack.push(p);
                }
            } else if let Ok(rel) = p.strip_prefix(ws) {
                let rel_s = rel.to_string_lossy().replace('\\', "/");
                if query.is_empty() || rel_s.to_ascii_lowercase().contains(query) {
                    out.push(rel_s);
                    if out.len() >= limit {
                        out.sort();
                        return out;
                    }
                }
            }
        }
    }
    out.sort();
    out
}

fn collect_workspace_folders(ws: &Path, query: &str, limit: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack = vec![ws.to_path_buf()];
    let skip_dirs = [
        ".git",
        "target",
        "node_modules",
        "ide-runtime",
        "agent-workspace",
        ".reef",
        "OCR",
        "dist",
    ];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if skip_dirs.iter().any(|s| name.eq_ignore_ascii_case(s)) {
                continue;
            }
            if let Ok(rel) = p.strip_prefix(ws) {
                let rel_s = rel.to_string_lossy().replace('\\', "/");
                if query.is_empty() || rel_s.to_ascii_lowercase().contains(query) {
                    out.push(rel_s);
                    if out.len() >= limit {
                        out.sort();
                        return out;
                    }
                }
            }
            stack.push(p);
        }
    }
    out.sort();
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use harness_core::job_store::JobPackager;
    use harness_core::config::RuntimeConfig;
    use harness_core::lock::FileLockManager;

    #[tokio::test]
    async fn mcp_dispatch_handles_capabilities_recipes_and_schedules() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = ConfigManager::in_memory(RuntimeConfig::default());
        let locks = Arc::new(FileLockManager::in_memory());
        let packager = Arc::new(JobPackager::new(tmp.path()).unwrap());
        let pool = Arc::new(KeyPool::from_endpoints(Vec::new()));
        let engine = Arc::new(AgentEngine::new(Arc::clone(&cfg), locks, packager, pool));
        let ctx = McpServerContext::new(cfg, tmp.path().to_path_buf(), engine);

        let caps = dispatch_tool(&ctx, "list_capabilities", json!({}), None, None)
            .await
            .unwrap();
        assert_eq!(caps["transport_mode"], "api_native");
        assert!(caps["compaction_ceiling"].as_u64().unwrap() <= 512_000);

        let added = dispatch_tool(
            &ctx,
            "schedule_add",
            json!({
                "name": "nightly",
                "cron": "0 2 * * *",
                "prompt": "Audit repo"
            }),
            None,
            None,
        )
        .await
        .unwrap();
        let sid = added["schedule"]["id"].as_str().unwrap().to_string();
        let listed = dispatch_tool(&ctx, "schedule_list", json!({}), None, None)
            .await
            .unwrap();
        assert_eq!(listed["schedules"].as_array().unwrap().len(), 1);
        let rem = dispatch_tool(&ctx, "schedule_remove", json!({ "id": sid }), None, None)
            .await
            .unwrap();
        assert_eq!(rem["removed"], true);
    }

    #[tokio::test]
    async fn mcp_dispatch_enforces_security_guards_and_config_updates() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        std::fs::write(ws.join("alpha.rs"), "fn main() {}\n").unwrap();
        let art_dir = ws.join("agent-workspace").join("artifacts");
        std::fs::create_dir_all(&art_dir).unwrap();
        std::fs::write(art_dir.join("plan.md"), "# Plan\n").unwrap();

        let cfg = ConfigManager::in_memory(RuntimeConfig::default());
        let locks = Arc::new(FileLockManager::in_memory());
        let packager = Arc::new(JobPackager::new(ws).unwrap());
        let pool = Arc::new(KeyPool::from_endpoints(Vec::new()));
        let engine = Arc::new(AgentEngine::new(Arc::clone(&cfg), locks, packager, pool));
        let ctx = McpServerContext::new(cfg, ws.to_path_buf(), engine);

        // 1. Theme, accent, effort & compaction cap clamping
        let upd = dispatch_tool(
            &ctx,
            "set_runtime_config",
            json!({
                "ui_theme": "emerald",
                "ui_accent": "#10b981",
                "orchestrator_effort": "max",
                "context_compact_tokens": 9999999
            }),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(upd["ok"], true);
        assert_eq!(upd["system"]["ui_theme"], "emerald");
        assert_eq!(upd["system"]["ui_accent"], "#10b981");
        assert_eq!(upd["system"]["orchestrator_effort"], "max");
        assert_eq!(upd["system"]["context_compact_tokens"], 512000);

        // 2. Reject empty or traversal session_id on delete (prevents wiping sessions dir!)
        assert!(dispatch_tool(&ctx, "session_delete", json!({ "session_id": "" }), None, None).await.is_err());
        assert!(dispatch_tool(&ctx, "session_delete", json!({ "session_id": ".." }), None, None).await.is_err());
        assert!(dispatch_tool(&ctx, "session_delete", json!({ "session_id": "   " }), None, None).await.is_err());

        // 3. Persist, list, load, and cleanly delete a valid session
        persist_session_to_disk(
            ws,
            "sess_unit_1",
            "Test session",
            "deepseek/test",
            &[
                ChatMessage::user("hi"),
                ChatMessage {
                    role: llm_client::ChatRole::Assistant,
                    content: "hello".into(),
                    reasoning: None,
                    reasoning_signature: None,
                    tool_calls: Vec::new(),
                    tool_call_id: None,
                    images: Vec::new(),
                    cache_breakpoint: false,
                },
            ],
            &TokenUsage::default(),
            420,
            &["alpha.rs".into()],
            &[],
        );
        let listed = dispatch_tool(&ctx, "sessions_list", json!({}), None, None).await.unwrap();
        assert_eq!(listed["sessions"].as_array().unwrap().len(), 1);
        let loaded = dispatch_tool(&ctx, "session_load", json!({ "session_id": "sess_unit_1" }), None, None)
            .await
            .unwrap();
        assert_eq!(loaded["messages"].as_array().unwrap().len(), 2);
        let del = dispatch_tool(&ctx, "session_delete", json!({ "session_id": "sess_unit_1" }), None, None)
            .await
            .unwrap();
        assert_eq!(del["deleted"], true);

        // 4. Reject out-of-recipes path traversal on recipe_run
        assert!(dispatch_tool(&ctx, "recipe_run", json!({ "path": "../outside.yaml" }), None, None).await.is_err());
        assert!(dispatch_tool(&ctx, "recipe_run", json!({ "path": ws.join("alpha.rs").to_string_lossy() }), None, None).await.is_err());

        // 5. Reject traversal backup_id on rollback_changes
        assert!(dispatch_tool(&ctx, "rollback_changes", json!({ "backup_id": "../../evil", "file_path": "alpha.rs" }), None, None).await.is_err());

        // 6. workspace_files, artifacts_list, skills_list, bg_list
        let wf = dispatch_tool(&ctx, "workspace_files", json!({ "query": "alpha" }), None, None).await.unwrap();
        assert_eq!(wf["files"].as_array().unwrap(), &[json!("alpha.rs")]);
        let arts = dispatch_tool(&ctx, "artifacts_list", json!({}), None, None).await.unwrap();
        assert_eq!(arts["artifacts"].as_array().unwrap().len(), 1);
        let bgs = dispatch_tool(&ctx, "bg_list", json!({}), None, None).await.unwrap();
        assert!(bgs["processes"].is_array());
    }

    #[tokio::test]
    async fn session_load_restores_grouped_tools_reasoning_and_clean_file_chips() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        let cfg = ConfigManager::in_memory(RuntimeConfig::default());
        let engine = Arc::new(AgentEngine::new(
            Arc::clone(&cfg),
            Arc::new(FileLockManager::in_memory()),
            Arc::new(JobPackager::new(ws).unwrap()),
            Arc::new(KeyPool::from_endpoints(Vec::new())),
        ));
        let ctx = McpServerContext::new(cfg, ws.to_path_buf(), engine);

        let msgs = vec![
            ChatMessage::user(
                "Inspect schema\n\n[PRE-LOADED @FILE 'db/schema.sql' (lines 1-50)]\nCREATE TABLE t(id INT);\n\n<workspace_context>\nWorkspace map\n</workspace_context>\n\n[ACTIVE MODE: PLAN (Read-Only) — Inspect]",
            ),
            ChatMessage {
                role: llm_client::ChatRole::Assistant,
                content: String::new(),
                reasoning: Some("Checking table definitions".into()),
                reasoning_signature: None,
                tool_calls: vec![llm_client::ToolCall {
                    id: "tc_1".into(),
                    name: "read_file".into(),
                    arguments: json!({ "path": "db/schema.sql" }),
                }],
                tool_call_id: None,
                images: Vec::new(),
                cache_breakpoint: false,
            },
            ChatMessage::tool_result("tc_1", "CREATE TABLE t(id INT);"),
            ChatMessage::assistant("Schema has table `t`."),
        ];
        persist_session_to_disk(ws, "sess_r17", "Schema check", "deepseek/test", &msgs, &TokenUsage::default(), 512, &[], &[]);
        let loaded = dispatch_tool(&ctx, "session_load", json!({ "session_id": "sess_r17" }), None, None)
            .await
            .unwrap();
        let dm = loaded["messages"].as_array().unwrap();
        assert_eq!(dm.len(), 2, "Expected 1 User + 1 grouped Assistant message");
        assert_eq!(dm[0]["text"], "Inspect schema");
        assert_eq!(dm[0]["files"][0]["name"], "schema.sql");
        assert_eq!(dm[0]["files"][0]["relPath"], "db/schema.sql");
        assert_eq!(dm[1]["text"], "Schema has table `t`.");
        assert!(dm[1]["reasoning"].as_str().unwrap().contains("Checking table definitions"));
        assert_eq!(dm[1]["tools"].as_array().unwrap().len(), 1);
        assert_eq!(dm[1]["tools"][0]["name"], "read_file");
    }

    #[tokio::test]
    async fn skills_rpc_crud_saves_reads_lists_and_deletes_workspace_skill() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        let cfg = ConfigManager::in_memory(RuntimeConfig::default());
        let engine = Arc::new(AgentEngine::new(
            Arc::clone(&cfg),
            Arc::new(FileLockManager::in_memory()),
            Arc::new(JobPackager::new(ws).unwrap()),
            Arc::new(KeyPool::from_endpoints(Vec::new())),
        ));
        let ctx = McpServerContext::new(cfg, ws.to_path_buf(), engine);

        let saved = dispatch_tool(
            &ctx,
            "skill_save",
            json!({
                "name": "unit-sql-tuning",
                "scope": "workspace",
                "description": "Tune T-SQL plans",
                "content": "# SQL Tuning\nAlways inspect execution plans."
            }),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(saved["ok"], true);
        let read = dispatch_tool(&ctx, "skill_read", json!({ "name": "unit-sql-tuning" }), None, None)
            .await
            .unwrap();
        assert_eq!(read["source"], "workspace");
        assert!(read["content"].as_str().unwrap().contains("execution plans"));

        let del = dispatch_tool(&ctx, "skill_delete", json!({ "name": "unit-sql-tuning", "scope": "workspace" }), None, None)
            .await
            .unwrap();
        assert_eq!(del["ok"], true);
        assert_eq!(del["deleted"], "unit-sql-tuning");
        // Deleting a built-in skill must be refused
        assert!(dispatch_tool(&ctx, "skill_delete", json!({ "name": "reef-coder" }), None, None).await.is_err());
    }

    #[tokio::test]
    async fn session_load_hides_compaction_checkpoint_and_assistant_bridge_from_chat_channel() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        let cfg = ConfigManager::in_memory(RuntimeConfig::default());
        let engine = Arc::new(AgentEngine::new(
            Arc::clone(&cfg),
            Arc::new(FileLockManager::in_memory()),
            Arc::new(JobPackager::new(ws).unwrap()),
            Arc::new(KeyPool::from_endpoints(Vec::new())),
        ));
        let ctx = McpServerContext::new(cfg, ws.to_path_buf(), engine);

        let msgs = vec![
            ChatMessage::system("OPERATIONAL RULES"),
            ChatMessage::user("[CONTEXT CHECKPOINT — Epoch 1 compacted]\n### Deterministic Ground-Truth Ledger"),
            ChatMessage::assistant("Context checkpoint loaded. Resuming from the verified ledger and active state."),
            ChatMessage::user("Tiếp tục phân tích hàm main"),
            ChatMessage::user("Attached visual image(s) from the tool above. Inspect them directly and answer without writing crop/pixel scripts."),
            ChatMessage::assistant("Hàm main khởi tạo runtime ở offset 0x140001000."),
        ];
        persist_session_to_disk(ws, "sess_silent_cmp", "Silent compact", "deepseek/test", &msgs, &TokenUsage::default(), 640, &[], &[]);
        let loaded = dispatch_tool(&ctx, "session_load", json!({ "session_id": "sess_silent_cmp" }), None, None)
            .await
            .unwrap();
        let dm = loaded["messages"].as_array().unwrap();
        assert_eq!(dm.len(), 2, "Only genuine User + Assistant chat messages may appear in chat channel: {dm:?}");
        assert_eq!(dm[0]["text"], "Tiếp tục phân tích hàm main");
        assert_eq!(dm[1]["text"], "Hàm main khởi tạo runtime ở offset 0x140001000.");
    }

    #[tokio::test]
    async fn u13_session_load_preserves_all_interleaved_speech_bubbles_and_work_groups() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        let cfg = ConfigManager::in_memory(RuntimeConfig::default());
        let engine = Arc::new(AgentEngine::new(
            Arc::clone(&cfg),
            Arc::new(FileLockManager::in_memory()),
            Arc::new(JobPackager::new(ws).unwrap()),
            Arc::new(KeyPool::from_endpoints(Vec::new())),
        ));
        let ctx = McpServerContext::new(cfg, ws.to_path_buf(), engine);

        let msgs = vec![
            ChatMessage::system("RULES"),
            ChatMessage::user("Kiểm tra rồi sửa file app.rs giúp tôi"),
            ChatMessage {
                role: llm_client::ChatRole::Assistant,
                content: "Mình đọc qua app.rs trước nhé.".into(),
                reasoning: Some("Inspecting app.rs lines 1..80".into()),
                reasoning_signature: None,
                tool_calls: vec![llm_client::ToolCall {
                    id: "tc_1".into(),
                    name: "read_file".into(),
                    arguments: json!({"path": "app.rs", "start_line": 1, "end_line": 80}),
                }],
                tool_call_id: None,
                images: Vec::new(),
                cache_breakpoint: false,
            },
            ChatMessage::tool_result("tc_1", "fn main() {}"),
            ChatMessage {
                role: llm_client::ChatRole::Assistant,
                content: "Đã thấy lỗi, giờ mình vá luôn và chạy test.".into(),
                reasoning: Some("Applying patch to app.rs".into()),
                reasoning_signature: None,
                tool_calls: vec![llm_client::ToolCall {
                    id: "tc_2".into(),
                    name: "run_cmd".into(),
                    arguments: json!({"cmd": "cargo test"}),
                }],
                tool_call_id: None,
                images: Vec::new(),
                cache_breakpoint: false,
            },
            ChatMessage::tool_result("tc_2", "test result: ok"),
            ChatMessage::assistant("Xong rồi, tất cả test đều xanh."),
        ];
        persist_session_to_disk(ws, "sess_u13", "Interleaved bubbles", "deepseek/test", &msgs, &TokenUsage::default(), 1024, &[], &[]);
        let loaded = dispatch_tool(&ctx, "session_load", json!({ "session_id": "sess_u13" }), None, None)
            .await
            .unwrap();
        let dm = loaded["messages"].as_array().unwrap();
        assert_eq!(dm.len(), 2);
        let segs = dm[1]["segments"].as_array().expect("segments array must exist");
        let speech_texts: Vec<&str> = segs
            .iter()
            .filter(|s| s["kind"] == "speech")
            .filter_map(|s| s["text"].as_str())
            .collect();
        assert_eq!(
            speech_texts,
            vec![
                "Mình đọc qua app.rs trước nhé.",
                "Đã thấy lỗi, giờ mình vá luôn và chạy test.",
                "Xong rồi, tất cả test đều xanh."
            ],
            "All 3 spoken assistant bubbles must survive session_load in chronological order: {segs:?}"
        );
        let work_groups = segs.iter().filter(|s| s["kind"] == "work_group").count();
        assert_eq!(work_groups, 2, "Expected 2 work_groups interleaved between spoken bubbles");
    }

    #[tokio::test]
    async fn v152_mascot_defaults_on_and_custom_bg_pixel_style_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        let cfg = ConfigManager::in_memory(RuntimeConfig::default());
        let engine = Arc::new(AgentEngine::new(
            Arc::clone(&cfg),
            Arc::new(FileLockManager::in_memory()),
            Arc::new(JobPackager::new(ws).unwrap()),
            Arc::new(KeyPool::from_endpoints(Vec::new())),
        ));
        let ctx = McpServerContext::new(cfg, ws.to_path_buf(), engine);

        let caps0 = dispatch_tool(&ctx, "list_capabilities", json!({}), None, None)
            .await
            .unwrap();
        assert_eq!(caps0["mascot_enabled"], true, "Reefy mascot MUST default to enabled");
        assert_eq!(caps0["mascot_roaming"], true, "Reefy free roaming MUST default to enabled");
        assert_eq!(caps0["ui_style"], "standard", "UI style MUST default to standard");
        assert_eq!(caps0["ui_bg"], "");

        let updated = dispatch_tool(
            &ctx,
            "set_runtime_config",
            json!({
                "ui_bg": "#0b1220",
                "ui_style": "pixel",
                "mascot_enabled": false,
                "mascot_roaming": false,
                "mascot_skin": "hoodie",
                "mascot_hair": "twin_tails",
                "mascot_cosmetics": ["glasses", "halo", "invalid_item"],
                "mascot_scale": 2,
                "mascot_part_colors": { "hair": "#38bdf8", "horns": "#ff3b7f" }
            }),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(updated["ok"], true);

        let caps1 = dispatch_tool(&ctx, "list_capabilities", json!({}), None, None)
            .await
            .unwrap();
        assert_eq!(caps1["ui_bg"], "#0b1220");
        assert_eq!(caps1["ui_style"], "pixel");
        assert_eq!(caps1["mascot_enabled"], false);
        assert_eq!(caps1["mascot_roaming"], false);
        assert_eq!(caps1["mascot_skin"], "hoodie");
        assert_eq!(caps1["mascot_hair"], "twin_tails");
        assert_eq!(caps1["mascot_cosmetics"], json!(["glasses", "halo"]));
        assert_eq!(caps1["mascot_scale"], 2);

        // Custom pixel size slider, mascot_lang & completion notification roundtrip
        dispatch_tool(
            &ctx,
            "set_runtime_config",
            json!({ "mascot_scale": 148, "mascot_lang": "en", "notify_on_complete": false, "notify_sound": false }),
            None,
            None,
        )
        .await
        .unwrap();
        let caps2 = dispatch_tool(&ctx, "list_capabilities", json!({}), None, None)
            .await
            .unwrap();
        assert_eq!(caps2["mascot_scale"], 148);
        assert_eq!(caps2["mascot_lang"], "en");
        assert_eq!(caps2["notify_on_complete"], false);
        assert_eq!(caps2["notify_sound"], false);
        assert_eq!(caps1["mascot_part_colors"]["hair"], "#38bdf8");
    }

    #[tokio::test]
    async fn v153_session_pin_rename_rewind_recipe_save_and_smart_mentions() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        std::fs::create_dir_all(ws.join("src").join("billing")).unwrap();
        std::fs::write(
            ws.join("src").join("billing").join("invoice.rs"),
            "pub fn compute_invoice_total(cents: u64) -> u64 { cents * 2 }\n",
        )
        .unwrap();

        let cfg = ConfigManager::in_memory(RuntimeConfig::default());
        let engine = Arc::new(AgentEngine::new(
            Arc::clone(&cfg),
            Arc::new(FileLockManager::in_memory()),
            Arc::new(JobPackager::new(ws).unwrap()),
            Arc::new(KeyPool::from_endpoints(Vec::new())),
        ));
        let ctx = McpServerContext::new(cfg, ws.to_path_buf(), engine);

        let usage = harness_core::models::TokenUsage::default();
        let msgs = vec![
            ChatMessage::user("Turn 0 prompt"),
            ChatMessage::assistant("Turn 0 reply"),
            ChatMessage::user("Turn 1 prompt"),
            ChatMessage::assistant("Turn 1 reply"),
            ChatMessage::user("Turn 2 prompt"),
            ChatMessage::assistant("Turn 2 reply"),
        ];
        persist_session_to_disk(ws, "sess_a", "Old A", "m1", &msgs, &usage, 100, &[], &[]);
        persist_session_to_disk(ws, "sess_b", "Old B", "m1", &msgs[..2], &usage, 50, &[], &[]);

        // 1. Rename & Pin sess_a -> sess_a must sort FIRST even if updated earlier
        let ren = dispatch_tool(
            &ctx,
            "session_rename",
            json!({ "session_id": "sess_a", "title": "Pinned Architecture Chat" }),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(ren["title"], "Pinned Architecture Chat");
        dispatch_tool(
            &ctx,
            "session_pin",
            json!({ "session_id": "sess_a", "pinned": true }),
            None,
            None,
        )
        .await
        .unwrap();
        let listed = dispatch_tool(&ctx, "sessions_list", json!({}), None, None)
            .await
            .unwrap();
        let arr = listed["sessions"].as_array().unwrap();
        assert_eq!(arr[0]["session_id"], "sess_a");
        assert_eq!(arr[0]["pinned"], true);
        assert_eq!(arr[0]["title"], "Pinned Architecture Chat");

        // 2. Rewind sess_a to user_turn_index=1 -> keeps ONLY Turn 0 (1 user turn + 1 assistant reply)
        let rew = dispatch_tool(
            &ctx,
            "session_rewind",
            json!({ "session_id": "sess_a", "user_turn_index": 1 }),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(rew["ok"], true);
        assert_eq!(rew["remaining_user_turns"], 1);
        assert_eq!(rew["messages"].as_array().unwrap().len(), 2);

        // 3. Recipe save -> discoverable via recipe_list
        let rec_save = dispatch_tool(
            &ctx,
            "recipe_save",
            json!({
                "title": "Nightly Security Audit",
                "description": "Scan auth and SQL modules",
                "mode": "plan",
                "prompt": "Audit auth.rs and summarize findings."
            }),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(rec_save["ok"], true);
        let rec_list = dispatch_tool(&ctx, "recipe_list", json!({}), None, None)
            .await
            .unwrap();
        assert!(
            rec_list["recipes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["title"] == "Nightly Security Audit")
        );

        // 4. Smart @mention backend: folders + 0-token symbols + mcp_hub_health
        let folders = dispatch_tool(
            &ctx,
            "workspace_files",
            json!({ "kind": "folders", "query": "bill" }),
            None,
            None,
        )
        .await
        .unwrap();
        assert!(
            folders["folders"]
                .as_array()
                .unwrap()
                .iter()
                .any(|f| f.as_str() == Some("src/billing"))
        );
        let syms = dispatch_tool(
            &ctx,
            "workspace_files",
            json!({ "kind": "symbols", "query": "compute_invoice_total" }),
            None,
            None,
        )
        .await
        .unwrap();
        assert!(
            syms["symbols"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["name"] == "compute_invoice_total" && s["path"] == "src/billing/invoice.rs")
        );
        let health = dispatch_tool(&ctx, "mcp_hub_health", json!({}), None, None)
            .await
            .unwrap();
        assert_eq!(health["ok"], true);

        // 5. v1.5.3/v1.5.4: prompt_delivery_mode + sticky active_model/active_effort + early-cancel tombstone + steer_run when idle
        let upd = dispatch_tool(
            &ctx,
            "set_runtime_config",
            json!({
                "prompt_delivery_mode": "direct",
                "active_model": "z-ai/glm-5.3-flash",
                "active_effort": "medium"
            }),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(upd["system"]["prompt_delivery_mode"], "direct");
        assert_eq!(upd["system"]["active_model"], "z-ai/glm-5.3-flash");
        assert_eq!(upd["system"]["active_effort"], "medium");
        let caps = dispatch_tool(&ctx, "list_capabilities", json!({}), None, None)
            .await
            .unwrap();
        assert_eq!(caps["prompt_delivery_mode"], "direct");
        assert_eq!(caps["active_model"], "z-ai/glm-5.3-flash");
        assert_eq!(caps["active_effort"], "medium");
        assert!(caps["config_root"].as_str().map(|s| !s.is_empty()).unwrap_or(false));

        let early = dispatch_tool(
            &ctx,
            "cancel_job",
            json!({ "session_id": "sess_early_cancel" }),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(early["cancelled"], false);
        assert!(ctx.pending_cancels.lock().await.contains_key("sess_early_cancel"));

        let steer_idle = dispatch_tool(
            &ctx,
            "steer_run",
            json!({ "session_id": "sess_idle", "prompt": "check tests", "queue_item_id": "q_9" }),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(steer_idle["ok"], true);
        assert_eq!(steer_idle["injected"], false);
    }

    #[test]
    fn v153_cancelled_turn_without_edits_is_discarded_from_session_history() {
        let mut st = LiveSessionState::default();
        st.messages = vec![
            ChatMessage::user("Review architecture"),
            ChatMessage::assistant("Architecture summary ready."),
        ];
        // Case 1: User sends "nâng cấp file 0", agent does read-only grep (0 file edits), then user clicks Stop.
        let mut cp_no_edits = agent_engine::LiveTurnCheckpoint::default();
        cp_no_edits.messages = st.messages.clone();
        cp_no_edits.messages.push(ChatMessage::user("nâng cấp file 0"));
        cp_no_edits.tool_turns = 1;
        cp_no_edits.usage.input_tokens = 1200;
        let persisted = apply_interrupted_checkpoint_to_session(
            &mut st,
            &cp_no_edits,
            true,
            "Cancelled by user",
        );
        assert!(!persisted, "Cancelled turn with zero file edits must NOT overwrite session history");
        assert_eq!(st.messages.len(), 2, "Cancelled prompt must be completely discarded from AI history");
        assert!(
            !st.messages.iter().any(|m| m.content.contains("nâng cấp file 0")),
            "Next prompt must see ZERO trace of the cancelled prompt"
        );
        assert_eq!(st.total_usage.input_tokens, 1200, "Usage telemetry must still accumulate accurately");

        // Case 2: User clicks Stop AFTER files were modified -> keep edits & backup_ids AND append explicit abandon boundary.
        let mut cp_with_edits = agent_engine::LiveTurnCheckpoint::default();
        cp_with_edits.messages = st.messages.clone();
        cp_with_edits.messages.push(ChatMessage::user("Refactor src/core.lua"));
        cp_with_edits.applied_files = vec!["src/core.lua".into()];
        cp_with_edits.backup_ids = vec!["bkp_core_1".into()];
        cp_with_edits.tool_turns = 2;
        let persisted_edits = apply_interrupted_checkpoint_to_session(
            &mut st,
            &cp_with_edits,
            true,
            "Cancelled by user",
        );
        assert!(persisted_edits);
        assert!(st.applied_files.contains(&"src/core.lua".to_string()));
        assert!(st.backup_ids.contains(&"bkp_core_1".to_string()));
        let last_msg = st.messages.last().unwrap();
        assert_eq!(last_msg.role, llm_client::ChatRole::Assistant);
        assert!(
            last_msg.content.contains("[CANCELLED BY USER]")
                && last_msg.content.contains("Abandon that cancelled request"),
            "Mid-edit cancellation must instruct LLM to abandon the cancelled request: {}",
            last_msg.content
        );
    }

    #[test]
    fn v154_global_history_and_per_workspace_auto_resume() {
        let tmp = tempfile::tempdir().unwrap();
        let global_dir = tmp.path().join("global_sessions");
        let ws_alpha = tmp.path().join("project_alpha");
        let ws_beta = tmp.path().join("project_beta");
        std::fs::create_dir_all(&ws_alpha).unwrap();
        std::fs::create_dir_all(&ws_beta).unwrap();

        // Save 1 conversation in project_alpha and 1 conversation in project_beta into shared global store
        persist_session_to_disk_with_global(
            &ws_alpha,
            Some(&global_dir),
            "sess_alpha_1",
            "Refactor Alpha API",
            "deepseek/test",
            &[ChatMessage::user("Refactor Alpha API"), ChatMessage::assistant("Done Alpha.")],
            &TokenUsage::default(),
            800,
            &[],
            &[],
        );
        persist_session_to_disk_with_global(
            &ws_beta,
            Some(&global_dir),
            "sess_beta_1",
            "Fix Beta Parser",
            "deepseek/test",
            &[ChatMessage::user("Fix Beta Parser"), ChatMessage::assistant("Done Beta.")],
            &TokenUsage::default(),
            900,
            &[],
            &[],
        );

        // Switching into project_beta sees BOTH conversations globally AND auto-resumes sess_beta_1!
        let beta_all = list_persisted_sessions_with_global(&ws_beta, Some(&global_dir), "all");
        assert_eq!(beta_all.sessions.len(), 2, "Global history must keep sessions across workspaces");
        assert_eq!(
            beta_all.last_workspace_session_id.as_deref(),
            Some("sess_beta_1"),
            "Opening project_beta must auto-resume project_beta's last session"
        );
        let alpha_entry = beta_all
            .sessions
            .iter()
            .find(|v| v["session_id"] == "sess_alpha_1")
            .expect("Alpha session must be visible from Beta");
        assert_eq!(alpha_entry["is_current_workspace"], false);
        assert_eq!(alpha_entry["workspace_name"], "project_alpha");

        // Workspace-only filter inside project_beta returns only project_beta's session
        let beta_only = list_persisted_sessions_with_global(&ws_beta, Some(&global_dir), "workspace");
        assert_eq!(beta_only.sessions.len(), 1);
        assert_eq!(beta_only.sessions[0]["session_id"], "sess_beta_1");

        // Switching back to project_alpha auto-resumes sess_alpha_1 AND can still load sess_beta_1 cross-workspace!
        let alpha_all = list_persisted_sessions_with_global(&ws_alpha, Some(&global_dir), "all");
        assert_eq!(alpha_all.last_workspace_session_id.as_deref(), Some("sess_alpha_1"));
        let cross_loaded = load_persisted_session_with_global(&ws_alpha, Some(&global_dir), "sess_beta_1")
            .expect("Must load cross-workspace session cleanly from global store");
        assert_eq!(cross_loaded.title, "Fix Beta Parser");

        // Deleting sess_alpha_1 cleans _workspace_last.json and removes it globally
        assert!(delete_persisted_session_with_global(&ws_alpha, Some(&global_dir), "sess_alpha_1").unwrap());
        let alpha_after = list_persisted_sessions_with_global(&ws_alpha, Some(&global_dir), "all");
        assert_eq!(alpha_after.last_workspace_session_id, None);
        assert_eq!(alpha_after.sessions.len(), 1);
    }

    #[tokio::test]
    async fn v155_set_model_effort_only_preserves_active_model() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        let mut rt = RuntimeConfig::default();
        rt.system.active_model = "deepseek/model-a".to_string();
        rt.system.active_effort = "high".to_string();
        let ep: harness_core::config::ApiProviderEndpoint = serde_json::from_value(json!({
            "id": "ep1",
            "display_name": "Test EP",
            "protocol": "open_ai_compat",
            "base_url": "http://127.0.0.1:9/v1",
            "enabled": true,
            "discovered_models": [
                { "id": "deepseek/model-a", "name": "Model A", "context_window": 128000 },
                { "id": "glm/model-b", "name": "Model B", "context_window": 128000 }
            ]
        }))
        .unwrap();
        rt.providers.endpoints.push(ep);

        let cfg = ConfigManager::in_memory(rt);
        let engine = Arc::new(AgentEngine::new(
            Arc::clone(&cfg),
            Arc::new(FileLockManager::in_memory()),
            Arc::new(JobPackager::new(ws).unwrap()),
            Arc::new(KeyPool::from_endpoints(Vec::new())),
        ));
        let ctx = McpServerContext::new(cfg, ws.to_path_buf(), engine);

        // Updating ONLY model_efforts for model-b must NEVER overwrite active_model (model-a) or active_effort (high)!
        let _ = dispatch_tool(
            &ctx,
            "set_runtime_config",
            json!({
                "model_efforts": { "glm/model-b": "low" }
            }),
            None,
            None,
        )
        .await
        .unwrap();

        let after = ctx.config.get();
        assert_eq!(after.system.active_model, "deepseek/model-a");
        assert_eq!(after.system.active_effort, "high");
        let model_b = after
            .providers
            .endpoints
            .iter()
            .flat_map(|e| e.discovered_models.iter())
            .find(|m| m.id == "glm/model-b")
            .unwrap();
        assert_eq!(model_b.effort_override.as_deref(), Some("low"));
    }

    #[test]
    fn v155_job_id_override_sets_deterministic_root_id() {
        let mut req = AgentRunRequest::simple(PathBuf::from("."), "hello");
        assert!(req.job_id_override.is_none());
        req.job_id_override = Some("job_deterministic_win2".to_string());
        assert_eq!(req.job_id_override.as_deref(), Some("job_deterministic_win2"));
    }

    #[tokio::test]
    async fn v156_unlimited_tool_turns_default_and_mcp_hub_inline_json_list() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        // Even if a legacy system.toml omitted `unlimited_tool_turns` and had `max_worker_tool_turns = 64`,
        // deserialization defaults `unlimited_tool_turns` to `true` so upgrades get unlimited turns!
        let legacy_sys: harness_core::config::SystemConfig =
            serde_json::from_value(json!({ "max_worker_tool_turns": 64 })).unwrap();
        assert!(legacy_sys.unlimited_tool_turns);
        assert_eq!(harness_core::config::SystemConfig::default().max_worker_tool_turns, 0);

        // `mcp_hub_list` must expose configured, sources, connected, cached_tools, config_path, and raw_json
        let cfg = ConfigManager::in_memory(RuntimeConfig::default());
        let engine = Arc::new(AgentEngine::new(
            Arc::clone(&cfg),
            Arc::new(FileLockManager::in_memory()),
            Arc::new(JobPackager::new(ws).unwrap()),
            Arc::new(KeyPool::from_endpoints(Vec::new())),
        ));
        let ctx = McpServerContext::new(cfg, ws.to_path_buf(), engine);
        let hub = dispatch_tool(&ctx, "mcp_hub_list", json!({}), None, None)
            .await
            .unwrap();
        assert!(hub.get("connected").and_then(Value::as_object).is_some());
        assert!(hub.get("sources").and_then(Value::as_object).is_some());
        assert!(hub.get("cached_tools").and_then(Value::as_object).is_some());
        assert!(hub.get("raw_json").and_then(Value::as_str).is_some());
        let caps = dispatch_tool(&ctx, "list_capabilities", json!({}), None, None)
            .await
            .unwrap();
        assert_eq!(caps["unlimited_tool_turns"], true);
        assert_eq!(caps["max_worker_tool_turns"], 0);
    }
}
