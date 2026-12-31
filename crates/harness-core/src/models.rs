use crate::config::WorkerWriteMode;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApplyMode {
    Auto,
    Staged,
}

impl From<WorkerWriteMode> for ApplyMode {
    fn from(m: WorkerWriteMode) -> Self {
        match m {
            WorkerWriteMode::AutonomousCrud => ApplyMode::Auto,
            WorkerWriteMode::Staged => ApplyMode::Staged,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct TargetFiles {
    pub read_only: Vec<String>,
    pub write_intent: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum JobStatus {
    Queued,
    LockWait,
    Packaging,
    Dispatched,
    Running,
    Completed,
    Retrying,
    DeadLetter,
    Cancelled,
}

impl JobStatus {
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::DeadLetter | Self::Cancelled)
    }

    pub fn is_failed_terminal(self) -> bool {
        matches!(self, Self::DeadLetter | Self::Cancelled)
    }

    pub fn can_transition_to(self, next: Self) -> bool {
        if self == next {
            return true;
        }
        use JobStatus::*;
        match (self, next) {
            (_, Cancelled) if !self.is_terminal() => true,
            (Queued, LockWait | Packaging | Dispatched | Running) => true,
            (LockWait, Queued | Packaging | Dispatched) => true,
            (Packaging, Dispatched | Running | Retrying) => true,
            (Dispatched, Running | Completed | Retrying) => true,
            (Running, Completed | Retrying) => true,
            (Retrying, Queued | DeadLetter) => true,
            _ => false,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TokenUsage {
    pub input_tokens: u64,
    pub cached_input_tokens: u64,
    #[serde(default)]
    pub cache_creation_input_tokens: u64,
    pub output_tokens: u64,
    pub reasoning_tokens: u64,
    pub estimated_cost_usd: f64,
}

impl TokenUsage {
    pub fn accumulate(&mut self, other: &TokenUsage) {
        self.input_tokens = self.input_tokens.saturating_add(other.input_tokens);
        self.cached_input_tokens = self
            .cached_input_tokens
            .saturating_add(other.cached_input_tokens);
        self.cache_creation_input_tokens = self
            .cache_creation_input_tokens
            .saturating_add(other.cache_creation_input_tokens);
        self.output_tokens = self.output_tokens.saturating_add(other.output_tokens);
        self.reasoning_tokens = self.reasoning_tokens.saturating_add(other.reasoning_tokens);
        self.estimated_cost_usd += other.estimated_cost_usd;
    }

    pub fn total_tokens(&self) -> u64 {
        self.input_tokens
            .saturating_add(self.output_tokens)
            .saturating_add(self.reasoning_tokens)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Envelope {
    pub job_id: String,
    pub batch_id: String,
    pub role_required: String,
    pub assigned_endpoint_id: Option<String>,
    pub status: JobStatus,
    pub target_files: TargetFiles,
    pub input_ref: String,
    pub output_ref: String,
    pub summary_ref: String,
    pub attempt: u32,
    pub max_retries: u32,
    pub checksum_sha256: Option<String>,
    pub error_code: Option<String>,
    #[serde(default)]
    pub error_detail: Option<String>,
    #[serde(default)]
    pub applied_files: Vec<String>,
    #[serde(default)]
    pub backup_id: Option<String>,
    #[serde(default)]
    pub backup_ids: Vec<String>,
    #[serde(default)]
    pub verify_status: Option<String>,
    #[serde(default)]
    pub tool_turns: u32,
    #[serde(default)]
    pub summary_preview: Option<String>,
    #[serde(default)]
    pub executed_provider: Option<String>,
    #[serde(default)]
    pub executed_model: Option<String>,
    #[serde(default)]
    pub usage: TokenUsage,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionContextStats {
    pub session_key: String,
    pub turns: u32,
    pub prompt_tokens: u64,
    pub soft_budget_tokens: u64,
    pub context_percent: f32,
    pub compacted_count: u32,
    #[serde(default)]
    pub auto_compacted: bool,
    #[serde(default)]
    pub usage: TokenUsage,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DispatchTaskInput {
    pub role: String,
    pub instruction: String,
    #[serde(default)]
    pub read_files: Vec<String>,
    #[serde(default)]
    pub write_files: Vec<String>,
    #[serde(default)]
    pub priority: Option<i32>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DispatchTaskSpec {
    #[serde(flatten)]
    pub base: DispatchTaskInput,
    #[serde(default)]
    pub apply_mode: Option<ApplyMode>,
    #[serde(default)]
    pub verify_cmd: Option<String>,
    #[serde(default)]
    pub auto_release_lock: Option<bool>,
    #[serde(default)]
    pub session_key: Option<String>,
    #[serde(default)]
    pub is_orchestrator: bool,
    #[serde(default, alias = "model")]
    pub model_override: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub spawn_depth: u8,
    #[serde(default)]
    pub role_badge: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AwaitMode {
    All,
    Any,
    FirstError,
}

#[derive(Debug, Clone, Serialize)]
pub struct AwaitResponse {
    pub completed: Vec<Envelope>,
    pub pending: Vec<String>,
    pub failed: Vec<Envelope>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReadSummaryResponse {
    pub job_id: String,
    pub status: JobStatus,
    pub summary: String,
    pub checksum_sha256: Option<String>,
    pub artifact_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}
