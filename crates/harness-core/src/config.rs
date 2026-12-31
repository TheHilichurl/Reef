use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use thiserror::Error;
use tokio::sync::watch;

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("failed to read config file {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("failed to parse TOML config {path}: {source}")]
    Toml {
        path: PathBuf,
        #[source]
        source: Box<toml::de::Error>,
    },
    #[error("failed to serialize TOML config: {0}")]
    Serialize(#[from] toml::ser::Error),
    #[error("invalid configuration: {0}")]
    Validation(String),
    #[error("file watcher error: {0}")]
    Watcher(#[from] notify::Error),
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerWriteMode {
    #[default]
    AutonomousCrud,
    Staged,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApiWireProtocol {
    #[default]
    OpenAiCompat,
    AnthropicMessages,
    GeminiGenerate,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthScheme {
    #[default]
    Bearer,
    XApiKey,
    QueryParam,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CacheMode {
    #[default]
    Auto,
    NativePrefixCache,
    NoServerCache,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolCallingMode {
    #[default]
    Native,
    XmlFallback,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ModelPricing {
    #[serde(default)]
    pub input_per_1m_usd: Option<f64>,
    #[serde(default)]
    pub output_per_1m_usd: Option<f64>,
    #[serde(default)]
    pub cache_read_per_1m_usd: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ModelCapabilities {
    #[serde(default)]
    pub vision: bool,
    #[serde(default)]
    pub reasoning: bool,
    #[serde(default = "default_true")]
    pub tools: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EffortLevel {
    #[default]
    Default,
    Off,
    Low,
    Medium,
    High,
    Max,
}

impl EffortLevel {
    pub fn parse_str(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "" | "default" | "auto" | "mac_dinh" => Self::Default,
            "off" | "none" | "disabled" | "tat" => Self::Off,
            "low" | "minimal" | "thap" => Self::Low,
            "medium" | "med" | "trung_binh" => Self::Medium,
            "high" | "cao" => Self::High,
            "max" | "xhigh" | "maximum" | "toi_da" => Self::Max,
            _ => Self::Default,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Off => "off",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Max => "max",
        }
    }

    pub fn is_default(self) -> bool {
        matches!(self, Self::Default)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredModelInfo {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub owned_by: String,
    #[serde(default)]
    pub family: String,
    #[serde(default = "default_context_window")]
    pub context_window: u64,
    #[serde(default = "default_max_output_tokens")]
    pub max_output_tokens: u32,
    #[serde(default)]
    pub pricing: ModelPricing,
    #[serde(default)]
    pub capabilities: ModelCapabilities,
    #[serde(default)]
    pub measured_cache_mode: CacheMode,
    /// Per-model effort tier override ("default" | "off" | "low" | "medium" | "high" | "max").
    #[serde(default)]
    pub effort_override: Option<String>,
}

impl DiscoveredModelInfo {
    pub fn infer_family(id: &str, owned_by: &str) -> String {
        let s = format!("{} {}", id, owned_by).to_ascii_lowercase();
        if s.contains("deepseek") {
            "deepseek".into()
        } else if s.contains("glm") || s.contains("z-ai") || s.contains("zhipu") {
            "glm".into()
        } else if s.contains("claude") || s.contains("anthropic") {
            "claude".into()
        } else if s.contains("gemini") || s.contains("google") {
            "gemini".into()
        } else if s.contains("gpt") || s.contains("o1") || s.contains("o3") || s.contains("o4") || s.contains("openai") {
            "openai".into()
        } else {
            "other".into()
        }
    }
}

fn default_true() -> bool {
    true
}

fn default_max_concurrency() -> usize {
    4
}

fn default_context_window() -> u64 {
    200_000
}

fn default_max_output_tokens() -> u32 {
    16_384
}

fn default_compaction_ceiling() -> u64 {
    512_000
}

fn default_no_cache_ceiling() -> u64 {
    128_000
}

fn default_compaction_ratio() -> f32 {
    0.50
}

fn default_daily_budget_usd() -> f64 {
    5.0
}

fn default_stt_language() -> String {
    "auto".to_string()
}

fn default_prompt_delivery_mode() -> String {
    "queue".to_string()
}

fn default_max_subagent_turns() -> u32 {
    24
}

fn default_max_schedule_turns() -> u32 {
    16
}

fn default_ui_theme() -> String {
    "obsidian".to_string()
}

fn default_ui_style() -> String {
    "standard".to_string()
}

fn default_mascot_skin() -> String {
    "techwear".to_string()
}

fn default_mascot_hair() -> String {
    "long_wave".to_string()
}

fn default_mascot_scale() -> u8 {
    1
}

fn default_mascot_lang() -> String {
    "auto".to_string()
}

fn default_fim_warn_threshold() -> u64 {
    200_000
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ApiProviderEndpoint {
    pub id: String,
    pub display_name: String,
    pub protocol: ApiWireProtocol,
    pub auth_scheme: AuthScheme,
    pub base_url: String,
    /// Optional Windows DPAPI vault key identifier (preferred; keeps providers.toml secret-free).
    #[serde(default)]
    pub vault_key_id: Option<String>,
    /// Name of the environment variable holding the API key (e.g. `MEOAI_API_KEY`).
    pub api_key_env: String,
    /// Optional inline key override (for local/dev gateways like Ollama only).
    #[serde(default)]
    pub api_key: Option<String>,
    pub default_model: String,
    #[serde(default)]
    pub models: Vec<String>,
    #[serde(default)]
    pub discovered_models: Vec<DiscoveredModelInfo>,
    #[serde(default = "default_max_concurrency")]
    pub max_concurrency: usize,
    #[serde(default)]
    pub rpm_limit: Option<u32>,
    #[serde(default)]
    pub tpm_limit: Option<u64>,
    #[serde(default)]
    pub priority: i32,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub prompt_caching: bool,
    #[serde(default)]
    pub cache_mode: CacheMode,
    #[serde(default = "default_true")]
    pub preserve_reasoning_content: bool,
    #[serde(default)]
    pub glm_clear_thinking: Option<bool>,
    #[serde(default = "default_context_window")]
    pub context_window: u64,
    #[serde(default = "default_max_output_tokens")]
    pub max_output_tokens: u32,
    #[serde(default)]
    pub tool_calling: ToolCallingMode,
    #[serde(default)]
    pub extra_headers: BTreeMap<String, String>,
}

impl Default for ApiProviderEndpoint {
    fn default() -> Self {
        Self {
            id: "openai".to_string(),
            display_name: "OpenAI Compatible".to_string(),
            protocol: ApiWireProtocol::OpenAiCompat,
            auth_scheme: AuthScheme::Bearer,
            base_url: "https://api.openai.com/v1".to_string(),
            vault_key_id: None,
            api_key_env: "OPENAI_API_KEY".to_string(),
            api_key: None,
            default_model: "gpt-4.1".to_string(),
            models: Vec::new(),
            discovered_models: Vec::new(),
            max_concurrency: 4,
            rpm_limit: None,
            tpm_limit: None,
            priority: 10,
            enabled: true,
            prompt_caching: true,
            cache_mode: CacheMode::Auto,
            preserve_reasoning_content: true,
            glm_clear_thinking: None,
            context_window: default_context_window(),
            max_output_tokens: default_max_output_tokens(),
            tool_calling: ToolCallingMode::Native,
            extra_headers: BTreeMap::new(),
        }
    }
}

impl ApiProviderEndpoint {
    /// Resolves key from inline (local-dev) or environment variable.
    /// For Windows DPAPI vault resolution, use `llm_client::vault::CredentialVault::resolve_endpoint_key`.
    pub fn resolve_api_key(&self) -> Option<String> {
        if let Some(inline) = self.api_key.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            return Some(inline.to_string());
        }
        let env_name = self.api_key_env.trim();
        if env_name.is_empty() {
            return None;
        }
        std::env::var(env_name)
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    }

    pub fn model_info(&self, model_id: &str) -> Option<&DiscoveredModelInfo> {
        self.discovered_models
            .iter()
            .find(|m| m.id.eq_ignore_ascii_case(model_id))
    }

    pub fn effective_context_window(&self, model_id: &str) -> u64 {
        self.model_info(model_id)
            .map(|m| m.context_window)
            .filter(|&w| w > 0)
            .unwrap_or(self.context_window)
    }

    pub fn effective_cache_mode(&self, model_id: &str) -> CacheMode {
        if let Some(info) = self.model_info(model_id) {
            if info.measured_cache_mode != CacheMode::Auto {
                return info.measured_cache_mode;
            }
        }
        self.cache_mode
    }

    pub fn effective_max_output_tokens(&self, model_id: &str) -> u32 {
        self.model_info(model_id)
            .map(|m| m.max_output_tokens)
            .filter(|&n| n > 0)
            .unwrap_or(self.max_output_tokens)
    }

    pub fn effective_effort(
        &self,
        model_id: &str,
        role_default: &str,
        request_override: Option<&str>,
    ) -> Option<String> {
        if let Some(req) = request_override.map(str::trim).filter(|s| !s.is_empty()) {
            let lvl = EffortLevel::parse_str(req);
            return if lvl.is_default() {
                None
            } else {
                Some(lvl.as_str().to_string())
            };
        }
        if let Some(info) = self.model_info(model_id) {
            if let Some(ov) = info.effort_override.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let lvl = EffortLevel::parse_str(ov);
                return if lvl.is_default() {
                    None
                } else {
                    Some(lvl.as_str().to_string())
                };
            }
        }
        let lvl = EffortLevel::parse_str(role_default);
        if lvl.is_default() {
            None
        } else {
            Some(lvl.as_str().to_string())
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProvidersConfig {
    #[serde(default)]
    pub endpoints: Vec<ApiProviderEndpoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SystemConfig {
    pub master_switch: bool,
    pub worker_write_mode: WorkerWriteMode,
    pub allow_worker_shell: bool,
    pub auto_verify_edits: bool,
    pub safe_cmd_gate: bool,
    pub auto_mcp_delegation: bool,
    /// When `true` (default), main agent runs have NO artificial tool-turn cap (stops on completion, budget cap, or Stop button).
    #[serde(default = "default_true")]
    pub unlimited_tool_turns: bool,
    /// Optional tool-turn limit when `unlimited_tool_turns = false` (0 = unlimited).
    pub max_worker_tool_turns: u32,
    pub max_concurrent_tasks: usize,
    pub max_verify_retries: u32,
    pub orchestrator_provider: String,
    pub orchestrator_model: String,
    pub orchestrator_effort: String,
    pub worker_provider: String,
    pub worker_model: String,
    pub worker_effort: String,
    #[serde(default)]
    pub compaction_provider: String,
    #[serde(default)]
    pub compaction_model: String,
    #[serde(default)]
    pub vision_provider: String,
    #[serde(default)]
    pub vision_model: String,
    /// H-02: Optional emergency fallback model ID used ONLY when all retry attempts and
    /// backup endpoints are exhausted on a transient upstream outage. Empty string ("")
    /// enforces 100% strict single-model lock.
    #[serde(default)]
    pub emergency_fallback_model: String,
    #[serde(default = "default_true")]
    pub lead_worker_enabled: bool,
    #[serde(default = "default_compaction_ceiling")]
    pub context_compact_tokens: u64,
    #[serde(default = "default_no_cache_ceiling")]
    pub no_cache_compact_tokens: u64,
    #[serde(default = "default_compaction_ratio")]
    pub compaction_context_ratio: f32,
    #[serde(default = "default_daily_budget_usd")]
    pub daily_budget_usd: f64,
    #[serde(default = "default_stt_language")]
    pub stt_language: String,
    /// Behavior when user submits a prompt while agent is busy: `"queue"` (default) or `"direct"` (live steer).
    #[serde(default = "default_prompt_delivery_mode")]
    pub prompt_delivery_mode: String,
    /// Last active model selected in the chat Model Picker (sticky across restarts; supports single model ID or `"reef/orchestrator"`).
    #[serde(default)]
    pub active_model: String,
    /// Last active reasoning effort selected in the chat Model Picker (`"default"`, `"off"`, `"low"`, `"medium"`, `"high"`, `"max"`).
    #[serde(default)]
    pub active_effort: String,
    /// Show notification when an agent task completes or requests input (toggleable in Settings).
    #[serde(default = "default_true")]
    pub notify_on_complete: bool,
    /// Play a subtle chime sound on task completion / input prompt (toggleable in Settings).
    #[serde(default = "default_true")]
    pub notify_sound: bool,
    #[serde(default)]
    pub image_model: String,
    #[serde(default = "default_max_subagent_turns")]
    pub max_subagent_turns: u32,
    #[serde(default = "default_max_schedule_turns")]
    pub max_schedule_turns: u32,
    #[serde(default = "default_ui_theme")]
    pub ui_theme: String,
    #[serde(default)]
    pub ui_accent: String,
    /// Optional custom IDE background color hex (`#RRGGBB`); empty uses preset dark/light surface.
    #[serde(default)]
    pub ui_bg: String,
    /// Interface visual style: `"standard"` (default modern editorial) or `"pixel"` (2D pixel-art IDE).
    #[serde(default = "default_ui_style")]
    pub ui_style: String,
    /// Native Reefy mascot companion enabled by default; toggleable live in Reef Settings.
    #[serde(default = "default_true")]
    pub mascot_enabled: bool,
    /// Allow Reefy to roam freely across Explorer, Code Editor, Terminal, Status Bar, and Chat.
    #[serde(default = "default_true")]
    pub mascot_roaming: bool,
    /// Show concise non-intrusive status speech bubbles above Reefy.
    #[serde(default = "default_true")]
    pub mascot_speech_bubbles: bool,
    #[serde(default = "default_mascot_skin")]
    pub mascot_skin: String,
    #[serde(default = "default_mascot_hair")]
    pub mascot_hair: String,
    #[serde(default)]
    pub mascot_cosmetics: Vec<String>,
    #[serde(default = "default_mascot_scale")]
    pub mascot_scale: u8,
    #[serde(default = "default_mascot_lang")]
    pub mascot_lang: String,
    #[serde(default = "default_true")]
    pub mascot_sync_theme: bool,
    #[serde(default)]
    pub mascot_part_colors: BTreeMap<String, String>,
    /// Settings-only optional Inline Code Suggestions (FIM Ghost-Text): default OFF (0 tokens).
    #[serde(default)]
    pub fim_enabled: bool,
    /// Optional explicit model ID for FIM completions (empty = auto-pick fastest Flash model).
    #[serde(default)]
    pub fim_model: String,
    /// Daily FIM token usage warning threshold (non-blocking warning, default 200,000 tokens/day).
    #[serde(default = "default_fim_warn_threshold")]
    pub fim_warn_threshold_tokens: u64,
    pub request_timeout_sec: u64,
    pub job_timeout_sec: u64,
    pub max_retries: u32,
    pub retry_base_backoff_ms: u64,
    pub job_ttl_hours: u64,
    pub gc_interval_sec: u64,
    pub target_workspace: String,
}

impl Default for SystemConfig {
    fn default() -> Self {
        Self {
            master_switch: true,
            worker_write_mode: WorkerWriteMode::AutonomousCrud,
            allow_worker_shell: true,
            auto_verify_edits: true,
            safe_cmd_gate: false,
            auto_mcp_delegation: true,
            unlimited_tool_turns: true,
            max_worker_tool_turns: 0,
            max_concurrent_tasks: 6,
            max_verify_retries: 2,
            orchestrator_provider: "meoai".to_string(),
            orchestrator_model: "deepseek/deepseek-v4.1-flash-1214".to_string(),
            orchestrator_effort: "high".to_string(),
            worker_provider: "meoai".to_string(),
            worker_model: "z-ai/glm-5.3-flash".to_string(),
            worker_effort: "medium".to_string(),
            compaction_provider: "meoai".to_string(),
            compaction_model: "z-ai/glm-5.3-flash".to_string(),
            vision_provider: "meoai".to_string(),
            vision_model: "z-ai/glm-5.3-flash".to_string(),
            emergency_fallback_model: String::new(),
            lead_worker_enabled: true,
            context_compact_tokens: default_compaction_ceiling(),
            no_cache_compact_tokens: default_no_cache_ceiling(),
            compaction_context_ratio: default_compaction_ratio(),
            daily_budget_usd: default_daily_budget_usd(),
            stt_language: default_stt_language(),
            prompt_delivery_mode: default_prompt_delivery_mode(),
            active_model: String::new(),
            active_effort: String::new(),
            notify_on_complete: true,
            notify_sound: true,
            image_model: String::new(),
            max_subagent_turns: default_max_subagent_turns(),
            max_schedule_turns: default_max_schedule_turns(),
            ui_theme: default_ui_theme(),
            ui_accent: String::new(),
            ui_bg: String::new(),
            ui_style: default_ui_style(),
            mascot_enabled: true,
            mascot_roaming: true,
            mascot_speech_bubbles: true,
            mascot_skin: default_mascot_skin(),
            mascot_hair: default_mascot_hair(),
            mascot_cosmetics: Vec::new(),
            mascot_scale: default_mascot_scale(),
            mascot_lang: default_mascot_lang(),
            mascot_sync_theme: true,
            mascot_part_colors: BTreeMap::new(),
            fim_enabled: false,
            fim_model: String::new(),
            fim_warn_threshold_tokens: default_fim_warn_threshold(),
            request_timeout_sec: 240,
            job_timeout_sec: 1200,
            max_retries: 4,
            retry_base_backoff_ms: 1000,
            job_ttl_hours: 24,
            gc_interval_sec: 300,
            target_workspace: String::new(),
        }
    }
}

impl SystemConfig {
    /// Computes Reef's proactive compaction ceiling for a given model & cache mode:
    /// - `NativePrefixCache`: `min(context_window * ratio, context_compact_tokens)` (max 512K for 1M models).
    /// - `NoServerCache`: `min(context_window * 0.25, no_cache_compact_tokens)` (aggressive diet ~128K).
    pub fn effective_compaction_ceiling(&self, context_window: u64, cache_mode: CacheMode) -> u64 {
        let win = context_window.max(16_384);
        match cache_mode {
            CacheMode::NoServerCache => {
                let ratio_cap = ((win as f64) * 0.25) as u64;
                ratio_cap.min(self.no_cache_compact_tokens.max(24_000)).max(16_384)
            }
            CacheMode::NativePrefixCache | CacheMode::Auto => {
                let ratio = (self.compaction_context_ratio as f64).clamp(0.20, 0.85);
                let ratio_cap = ((win as f64) * ratio) as u64;
                ratio_cap.min(self.context_compact_tokens.max(32_000)).max(24_000)
            }
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RuntimeConfig {
    pub system: SystemConfig,
    pub providers: ProvidersConfig,
}

pub struct ConfigManager {
    system_path: PathBuf,
    providers_path: PathBuf,
    state: Arc<RwLock<RuntimeConfig>>,
    io_lock: std::sync::Mutex<()>,
    tx: watch::Sender<RuntimeConfig>,
    _watcher: RwLock<Option<RecommendedWatcher>>,
}

impl ConfigManager {
    pub fn load(
        system_path: impl AsRef<Path>,
        providers_path: impl AsRef<Path>,
    ) -> Result<Arc<Self>, ConfigError> {
        let system_path = system_path.as_ref().to_path_buf();
        let providers_path = providers_path.as_ref().to_path_buf();
        let cfg = Self::read_and_validate(&system_path, &providers_path)?;
        let (tx, _) = watch::channel(cfg.clone());
        Ok(Arc::new(Self {
            system_path,
            providers_path,
            state: Arc::new(RwLock::new(cfg)),
            io_lock: std::sync::Mutex::new(()),
            tx,
            _watcher: RwLock::new(None),
        }))
    }

    pub fn in_memory(cfg: RuntimeConfig) -> Arc<Self> {
        let (tx, _) = watch::channel(cfg.clone());
        Arc::new(Self {
            system_path: PathBuf::new(),
            providers_path: PathBuf::new(),
            state: Arc::new(RwLock::new(cfg)),
            io_lock: std::sync::Mutex::new(()),
            tx,
            _watcher: RwLock::new(None),
        })
    }

    pub fn get(&self) -> RuntimeConfig {
        self.state.read().expect("config lock poisoned").clone()
    }

    pub fn config_dir(&self) -> Option<PathBuf> {
        self.system_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(Path::to_path_buf)
    }

    pub fn subscribe(&self) -> watch::Receiver<RuntimeConfig> {
        self.tx.subscribe()
    }

    pub fn update_and_save(&self, cfg: RuntimeConfig) -> Result<(), ConfigError> {
        Self::validate(&cfg)?;
        let _io = self.io_lock.lock().expect("config io lock poisoned");
        if !self.system_path.as_os_str().is_empty() {
            if let Some(p) = self.system_path.parent() {
                let _ = std::fs::create_dir_all(p);
            }
            let sys_toml = toml::to_string_pretty(&cfg.system)?;
            let tmp = self.system_path.with_extension("toml.tmp");
            std::fs::write(&tmp, sys_toml).map_err(|source| ConfigError::Io {
                path: tmp.clone(),
                source,
            })?;
            std::fs::rename(&tmp, &self.system_path).map_err(|source| ConfigError::Io {
                path: self.system_path.clone(),
                source,
            })?;
        }
        if !self.providers_path.as_os_str().is_empty() {
            if let Some(p) = self.providers_path.parent() {
                let _ = std::fs::create_dir_all(p);
            }
            let prov_toml = toml::to_string_pretty(&cfg.providers)?;
            let tmp = self.providers_path.with_extension("toml.tmp");
            std::fs::write(&tmp, prov_toml).map_err(|source| ConfigError::Io {
                path: tmp.clone(),
                source,
            })?;
            std::fs::rename(&tmp, &self.providers_path).map_err(|source| ConfigError::Io {
                path: self.providers_path.clone(),
                source,
            })?;
        }
        {
            let mut guard = self.state.write().expect("config lock poisoned");
            *guard = cfg.clone();
        }
        let _ = self.tx.send(cfg);
        Ok(())
    }

    pub fn reload(&self) -> Result<RuntimeConfig, ConfigError> {
        let _io = self.io_lock.lock().expect("config io lock poisoned");
        let cfg = Self::read_and_validate(&self.system_path, &self.providers_path)?;
        {
            let mut guard = self.state.write().expect("config lock poisoned");
            *guard = cfg.clone();
        }
        let _ = self.tx.send(cfg.clone());
        Ok(cfg)
    }

    pub fn start_hot_reload(self: &Arc<Self>) -> Result<(), ConfigError> {
        let mgr = Arc::clone(self);
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if res.is_ok() {
                if let Err(err) = mgr.reload() {
                    tracing::warn!(error = %err, "config hot-reload rejected invalid config");
                }
            }
        })?;
        for p in [&self.system_path, &self.providers_path] {
            if let Some(dir) = p.parent() {
                if dir.exists() {
                    let _ = watcher.watch(dir, RecursiveMode::NonRecursive);
                }
            }
        }
        *self._watcher.write().expect("watcher lock poisoned") = Some(watcher);
        Ok(())
    }

    fn validate(cfg: &RuntimeConfig) -> Result<(), ConfigError> {
        for ep in &cfg.providers.endpoints {
            if ep.id.trim().is_empty() {
                return Err(ConfigError::Validation(
                    "provider endpoint id must not be empty".into(),
                ));
            }
            if ep.base_url.trim().is_empty() {
                return Err(ConfigError::Validation(format!(
                    "endpoint '{}' must set base_url",
                    ep.id
                )));
            }
            if ep.max_concurrency == 0 {
                return Err(ConfigError::Validation(format!(
                    "endpoint '{}' max_concurrency must be >= 1",
                    ep.id
                )));
            }
        }
        Ok(())
    }

    fn read_and_validate(
        system_path: &Path,
        providers_path: &Path,
    ) -> Result<RuntimeConfig, ConfigError> {
        // Auto-seed local config files from tracked *.default.* templates on a fresh checkout/install
        if !system_path.is_file() {
            if let Some(dir) = system_path.parent() {
                let tpl = dir.join("system.default.toml");
                if tpl.is_file() {
                    let _ = std::fs::copy(&tpl, system_path);
                }
            }
        }
        if !providers_path.is_file() {
            if let Some(dir) = providers_path.parent() {
                let tpl = dir.join("providers.default.toml");
                if tpl.is_file() {
                    let _ = std::fs::copy(&tpl, providers_path);
                }
            }
        }
        if let Some(dir) = system_path.parent() {
            let mcp_json = dir.join("mcp_servers.json");
            let mcp_tpl = dir.join("mcp_servers.default.json");
            if !mcp_json.is_file() && mcp_tpl.is_file() {
                let _ = std::fs::copy(&mcp_tpl, &mcp_json);
            }
        }

        let system: SystemConfig = if system_path.is_file() {
            let raw = std::fs::read_to_string(system_path).map_err(|source| ConfigError::Io {
                path: system_path.to_path_buf(),
                source,
            })?;
            toml::from_str(&raw).map_err(|source| ConfigError::Toml {
                path: system_path.to_path_buf(),
                source: Box::new(source),
            })?
        } else {
            SystemConfig::default()
        };

        let providers: ProvidersConfig = if providers_path.is_file() {
            let raw =
                std::fs::read_to_string(providers_path).map_err(|source| ConfigError::Io {
                    path: providers_path.to_path_buf(),
                    source,
                })?;
            toml::from_str(&raw).map_err(|source| ConfigError::Toml {
                path: providers_path.to_path_buf(),
                source: Box::new(source),
            })?
        } else {
            ProvidersConfig::default()
        };

        let cfg = RuntimeConfig { system, providers };
        Self::validate(&cfg)?;
        Ok(cfg)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_valid_api_configs_and_defaults() {
        let tmp = tempfile::tempdir().unwrap();
        let sys = tmp.path().join("system.toml");
        let prov = tmp.path().join("providers.toml");
        std::fs::write(&sys, "master_switch = true\nmax_concurrent_tasks = 8\n").unwrap();
        std::fs::write(
            &prov,
            r#"
[[endpoints]]
id = "meoai"
display_name = "MeoAI Gateway"
protocol = "anthropic_messages"
auth_scheme = "x_api_key"
base_url = "https://api.meoai.top/v1"
vault_key_id = "meoai"
api_key_env = "MEOAI_API_KEY"
default_model = "deepseek/deepseek-v4.1-flash-1214"
max_concurrency = 6
context_window = 1000000
"#,
        )
        .unwrap();

        let mgr = ConfigManager::load(&sys, &prov).unwrap();
        let cfg = mgr.get();
        assert!(cfg.system.master_switch);
        assert_eq!(cfg.system.max_concurrent_tasks, 8);
        assert_eq!(cfg.providers.endpoints.len(), 1);
        assert_eq!(
            cfg.providers.endpoints[0].protocol,
            ApiWireProtocol::AnthropicMessages
        );
        assert_eq!(
            cfg.system
                .effective_compaction_ceiling(1_000_000, CacheMode::NativePrefixCache),
            500_000
        );
        assert_eq!(
            cfg.system
                .effective_compaction_ceiling(1_000_000, CacheMode::NoServerCache),
            128_000
        );
        assert_eq!(
            cfg.system
                .effective_compaction_ceiling(200_000, CacheMode::NativePrefixCache),
            100_000
        );
    }

    #[test]
    fn rejects_zero_concurrency_endpoint() {
        let tmp = tempfile::tempdir().unwrap();
        let sys = tmp.path().join("system.toml");
        let prov = tmp.path().join("providers.toml");
        std::fs::write(&sys, "").unwrap();
        std::fs::write(
            &prov,
            r#"
[[endpoints]]
id = "bad"
display_name = "Bad"
protocol = "open_ai_compat"
base_url = "https://example.com/v1"
api_key_env = "KEY"
default_model = "m"
max_concurrency = 0
"#,
        )
        .unwrap();
        assert!(ConfigManager::load(&sys, &prov).is_err());
    }
}
