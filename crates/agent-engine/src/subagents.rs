//! Parallel Sub-Agent Spawner, 2-Way Persistent Agent Hub, and Multi-Stage Workflow DAG Runner.
//! Supports:
//! - `Inherit` (disjoint FileLockManager write_files) & `Worktree` (isolated `git worktree` branch)
//! - Dynamic `define_subagent` blueprints
//! - Stateful 2-way `send_agent_message` conversations preserving each sub-agent's history & KV cache
//! - Declarative `run_workflow` parallel/pipeline DAG execution with `{{stage.task}}` interpolation

use llm_client::ChatMessage;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use tokio::sync::Mutex;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceIsolation {
    #[default]
    Inherit,
    Worktree,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubAgentTaskSpec {
    pub name: String,
    #[serde(default)]
    pub role: Option<String>,
    pub task: String,
    #[serde(default)]
    pub read_files: Vec<String>,
    #[serde(default)]
    pub write_files: Vec<String>,
    #[serde(default)]
    pub verify_cmd: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub isolation: WorkspaceIsolation,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubAgentReceipt {
    pub name: String,
    #[serde(default)]
    pub agent_id: String,
    pub ok: bool,
    pub workspace_path: String,
    pub applied_files: Vec<String>,
    pub backup_id: Option<String>,
    pub turns: u32,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentBlueprint {
    pub name: String,
    pub role: String,
    pub description: String,
    pub system_prompt: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
}

#[derive(Debug, Clone)]
pub struct LiveAgentSession {
    pub agent_id: String,
    pub name: String,
    pub role: String,
    pub workspace_root: PathBuf,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub messages: Vec<ChatMessage>,
    pub turn_count: u32,
    pub last_summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowTaskNode {
    pub id: String,
    #[serde(default)]
    pub role: Option<String>,
    pub prompt: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub read_files: Vec<String>,
    #[serde(default)]
    pub write_files: Vec<String>,
    #[serde(default)]
    pub isolation: WorkspaceIsolation,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowStageSpec {
    pub name: String,
    #[serde(default)]
    pub parallel: bool,
    pub tasks: Vec<WorkflowTaskNode>,
}

/// Thread-safe registry for dynamically defined sub-agent blueprints and live 2-way agent sessions.
#[derive(Default)]
pub struct LiveAgentHub {
    blueprints: Mutex<HashMap<String, AgentBlueprint>>,
    sessions: Mutex<HashMap<String, LiveAgentSession>>,
}

impl LiveAgentHub {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn define_blueprint(&self, bp: AgentBlueprint) {
        self.blueprints
            .lock()
            .await
            .insert(bp.name.to_ascii_lowercase(), bp);
    }

    pub async fn get_blueprint(&self, name: &str) -> Option<AgentBlueprint> {
        self.blueprints
            .lock()
            .await
            .get(&name.to_ascii_lowercase())
            .cloned()
    }

    pub async fn upsert_session(&self, sess: LiveAgentSession) {
        self.sessions
            .lock()
            .await
            .insert(sess.agent_id.clone(), sess);
    }

    pub async fn get_session(&self, agent_id_or_name: &str) -> Option<LiveAgentSession> {
        let map = self.sessions.lock().await;
        if let Some(s) = map.get(agent_id_or_name) {
            return Some(s.clone());
        }
        let low = agent_id_or_name.to_ascii_lowercase();
        map.values()
            .find(|s| s.name.to_ascii_lowercase() == low)
            .cloned()
    }

    pub async fn list_summary(&self) -> serde_json::Value {
        let bps: Vec<serde_json::Value> = self
            .blueprints
            .lock()
            .await
            .values()
            .map(|b| {
                serde_json::json!({
                    "name": b.name,
                    "role": b.role,
                    "description": b.description,
                    "model": b.model,
                    "effort": b.effort,
                })
            })
            .collect();
        let sess: Vec<serde_json::Value> = self
            .sessions
            .lock()
            .await
            .values()
            .map(|s| {
                serde_json::json!({
                    "agent_id": s.agent_id,
                    "name": s.name,
                    "role": s.role,
                    "turns": s.turn_count,
                    "messages": s.messages.len(),
                    "last_summary": s.last_summary.chars().take(200).collect::<String>(),
                })
            })
            .collect();
        serde_json::json!({
            "blueprints": bps,
            "live_agents": sess,
        })
    }
}

/// Interpolates `{{task_id}}` placeholders inside a workflow stage prompt using prior stage results.
pub fn interpolate_workflow_prompt(template: &str, outputs: &HashMap<String, String>) -> String {
    let mut out = template.to_string();
    for (k, v) in outputs {
        let needle = format!("{{{{{k}}}}}");
        if out.contains(&needle) {
            out = out.replace(&needle, v);
        }
    }
    out
}

/// Creates a detached temporary git worktree under `agent-workspace/worktrees/<slug>`.
pub fn create_isolated_worktree(workspace_root: &Path, name: &str) -> Result<PathBuf, String> {
    let slug: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .take(32)
        .collect();
    let wt_dir = workspace_root
        .join("agent-workspace")
        .join("worktrees")
        .join(format!("{slug}_{}", ulid::Ulid::new()));
    if let Some(p) = wt_dir.parent() {
        std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    let out = Command::new("git")
        .current_dir(workspace_root)
        .stdin(std::process::Stdio::null())
        .args(["worktree", "add", "--detach"])
        .arg(&wt_dir)
        .arg("HEAD")
        .output()
        .map_err(|e| format!("failed to launch git worktree: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "git worktree add failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(wt_dir)
}

/// Removes an isolated git worktree cleanly when finished.
pub fn remove_isolated_worktree(workspace_root: &Path, wt_dir: &Path) {
    let _ = Command::new("git")
        .current_dir(workspace_root)
        .stdin(std::process::Stdio::null())
        .args(["worktree", "remove", "--force"])
        .arg(wt_dir)
        .output();
}
