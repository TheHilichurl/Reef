use crate::providers::anthropic::AnthropicProvider;
use crate::providers::openai::OpenAiCompatProvider;
use crate::{ChatMessage, LlmError, LlmProvider, LlmRequest, ToolDefinition};
use harness_core::config::{
    ApiProviderEndpoint, ApiWireProtocol, AuthScheme, CacheMode, DiscoveredModelInfo,
    ModelCapabilities, ModelPricing,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Instant;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Serialize)]
pub struct GatewayPreset {
    pub id: &'static str,
    pub display_name: &'static str,
    pub base_url: &'static str,
    pub preferred_protocol: ApiWireProtocol,
    pub auth_scheme: AuthScheme,
    pub api_key_env: &'static str,
    pub default_context_window: u64,
}

pub fn builtin_gateway_presets() -> Vec<GatewayPreset> {
    vec![
        GatewayPreset {
            id: "meoai",
            display_name: "MeoAI (meoai.top)",
            base_url: "https://api.meoai.top/v1",
            // Empirically verified: Anthropic /v1/messages unlocks 95-99.5% prompt caching
            // on BOTH DeepSeek AND GLM models on meoai.top!
            preferred_protocol: ApiWireProtocol::AnthropicMessages,
            auth_scheme: AuthScheme::XApiKey,
            api_key_env: "MEOAI_API_KEY",
            default_context_window: 1_000_000,
        },
        GatewayPreset {
            id: "meoai-openai",
            display_name: "MeoAI (OpenAI Wire)",
            base_url: "https://api.meoai.top/v1",
            preferred_protocol: ApiWireProtocol::OpenAiCompat,
            auth_scheme: AuthScheme::Bearer,
            api_key_env: "MEOAI_API_KEY",
            default_context_window: 1_000_000,
        },
        GatewayPreset {
            id: "deepseek",
            display_name: "DeepSeek Official API",
            base_url: "https://api.deepseek.com/v1",
            preferred_protocol: ApiWireProtocol::OpenAiCompat,
            auth_scheme: AuthScheme::Bearer,
            api_key_env: "DEEPSEEK_API_KEY",
            default_context_window: 131_072,
        },
        GatewayPreset {
            id: "glm",
            display_name: "Zhipu GLM (Z.AI) API",
            base_url: "https://api.z.ai/api/paas/v4",
            preferred_protocol: ApiWireProtocol::OpenAiCompat,
            auth_scheme: AuthScheme::Bearer,
            api_key_env: "ZAI_API_KEY",
            default_context_window: 200_000,
        },
        GatewayPreset {
            id: "openai",
            display_name: "OpenAI API",
            base_url: "https://api.openai.com/v1",
            preferred_protocol: ApiWireProtocol::OpenAiCompat,
            auth_scheme: AuthScheme::Bearer,
            api_key_env: "OPENAI_API_KEY",
            default_context_window: 1_000_000,
        },
        GatewayPreset {
            id: "anthropic",
            display_name: "Anthropic Claude API",
            base_url: "https://api.anthropic.com/v1",
            preferred_protocol: ApiWireProtocol::AnthropicMessages,
            auth_scheme: AuthScheme::XApiKey,
            api_key_env: "ANTHROPIC_API_KEY",
            default_context_window: 200_000,
        },
        GatewayPreset {
            id: "gemini",
            display_name: "Google Gemini API",
            base_url: "https://generativelanguage.googleapis.com/v1beta",
            preferred_protocol: ApiWireProtocol::GeminiGenerate,
            auth_scheme: AuthScheme::QueryParam,
            api_key_env: "GEMINI_API_KEY",
            default_context_window: 1_000_000,
        },
        GatewayPreset {
            id: "ollama",
            display_name: "Local Ollama / LM Studio",
            base_url: "http://127.0.0.1:11434/v1",
            preferred_protocol: ApiWireProtocol::OpenAiCompat,
            auth_scheme: AuthScheme::Bearer,
            api_key_env: "LOCAL_LLM_API_KEY",
            default_context_window: 131_072,
        },
    ]
}

pub fn find_preset(id: &str) -> Option<GatewayPreset> {
    let want = id.trim().to_ascii_lowercase();
    builtin_gateway_presets()
        .into_iter()
        .find(|p| p.id.eq_ignore_ascii_case(&want))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutoRoleAssignment {
    pub lead_model: String,
    pub worker_model: String,
    pub compaction_model: String,
    pub vision_model: String,
}

/// Fetches live models from `GET {base_url}/models` and parses rich context/pricing/capability metadata.
pub async fn discover_models(
    base_url: &str,
    api_key: &str,
    auth_scheme: AuthScheme,
) -> Result<Vec<DiscoveredModelInfo>, LlmError> {
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()?;
    let url = format!("{}/models", base_url.trim_end_matches('/'));

    let mut req = http.get(&url).header("Accept", "application/json");
    match auth_scheme {
        AuthScheme::Bearer => req = req.bearer_auth(api_key),
        AuthScheme::XApiKey => {
            req = req
                .header("x-api-key", api_key)
                .header("anthropic-version", "2023-06-01");
        }
        AuthScheme::QueryParam => {
            req = http
                .get(format!("{url}?key={api_key}"))
                .header("Accept", "application/json");
        }
    }

    let resp = req.send().await?;
    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(LlmError::ApiStatus {
            status: status.as_u16(),
            body,
            retry_after_secs: None,
        });
    }

    let json_val: Value = resp
        .json()
        .await
        .map_err(|e| LlmError::Parse(format!("failed to decode /models JSON: {e}")))?;
    let list = json_val
        .get("data")
        .or_else(|| json_val.get("models"))
        .and_then(Value::as_array)
        .ok_or_else(|| LlmError::Parse("missing 'data' array in /models response".into()))?;

    let mut models = Vec::with_capacity(list.len());
    for item in list {
        let Some(id) = item.get("id").or_else(|| item.get("name")).and_then(Value::as_str) else {
            continue;
        };
        let owned_by = item
            .get("owned_by")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(id)
            .to_string();
        let context_window = item
            .get("context_window")
            .or_else(|| item.get("context_length"))
            .or_else(|| item.get("max_context_tokens"))
            .and_then(Value::as_u64)
            .unwrap_or(200_000);
        let max_output_tokens = item
            .get("max_output_tokens")
            .or_else(|| item.get("max_tokens"))
            .and_then(Value::as_u64)
            .map(|n| n as u32)
            .unwrap_or(16_384);

        let pricing = item
            .get("pricing")
            .map(|p| ModelPricing {
                input_per_1m_usd: p.get("input_per_1m_usd").and_then(Value::as_f64),
                output_per_1m_usd: p.get("output_per_1m_usd").and_then(Value::as_f64),
                cache_read_per_1m_usd: p.get("cache_read_per_1m_usd").and_then(Value::as_f64),
            })
            .unwrap_or_default();

        let capabilities = item
            .get("capabilities")
            .map(|c| ModelCapabilities {
                vision: c.get("vision").and_then(Value::as_bool).unwrap_or(false),
                reasoning: c.get("reasoning").and_then(Value::as_bool).unwrap_or(false),
                tools: c.get("tools").and_then(Value::as_bool).unwrap_or(true),
            })
            .unwrap_or_default();

        let family = DiscoveredModelInfo::infer_family(id, &owned_by);
        models.push(DiscoveredModelInfo {
            id: id.to_string(),
            name,
            owned_by,
            family,
            context_window,
            max_output_tokens,
            pricing,
            capabilities,
            measured_cache_mode: CacheMode::Auto,
            effort_override: None,
        });
    }

    models.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(models)
}

/// Automatically picks optimal Lead, Worker, Compaction & Vision models from discovered inventory.
/// Prefers `-jb` (unthrottled/no-false-refusal) variants by default when offered by the gateway.
pub fn auto_assign_roles(models: &[DiscoveredModelInfo]) -> Option<AutoRoleAssignment> {
    if models.is_empty() {
        return None;
    }
    let pool: Vec<&DiscoveredModelInfo> = models.iter().collect();
    let is_jb = |m: &DiscoveredModelInfo| m.id.to_ascii_lowercase().ends_with("-jb");

    // Lead: prefer newest DeepSeek / Claude / reasoning flagship, preferring `-jb` on tie/same family
    let lead = pool
        .iter()
        .filter(|m| m.family == "deepseek" || m.family == "claude")
        .max_by(|a, b| is_jb(a).cmp(&is_jb(b)).then_with(|| a.id.cmp(&b.id)))
        .or_else(|| pool.iter().max_by(|a, b| is_jb(a).cmp(&is_jb(b)).then_with(|| a.id.cmp(&b.id))))
        .map(|m| m.id.clone())
        .unwrap();

    // Worker / Compaction: prefer cheapest fast model (e.g. GLM Flash JB or DeepSeek Flash JB),
    // breaking price ties in favor of `-jb`!
    let cheapest = pool
        .iter()
        .min_by(|a, b| {
            let pa = a.pricing.input_per_1m_usd.unwrap_or(f64::MAX);
            let pb = b.pricing.input_per_1m_usd.unwrap_or(f64::MAX);
            pa.partial_cmp(&pb)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| is_jb(b).cmp(&is_jb(a)))
                .then_with(|| a.id.cmp(&b.id))
        })
        .map(|m| m.id.clone())
        .unwrap_or_else(|| lead.clone());

    let vision = pool
        .iter()
        .filter(|m| m.capabilities.vision)
        .max_by(|a, b| is_jb(a).cmp(&is_jb(b)).then_with(|| a.id.cmp(&b.id)))
        .map(|m| m.id.clone())
        .unwrap_or_else(|| cheapest.clone());

    Some(AutoRoleAssignment {
        lead_model: lead,
        worker_model: cheapest.clone(),
        compaction_model: cheapest,
        vision_model: vision,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheProbeReport {
    pub endpoint_id: String,
    pub protocol: ApiWireProtocol,
    pub model_id: String,
    pub run1_ms: u64,
    pub run2_ms: u64,
    pub run1_input_tokens: u64,
    pub run1_cached_tokens: u64,
    pub run2_input_tokens: u64,
    pub run2_cached_tokens: u64,
    pub cache_hit_ratio: f64,
    pub tool_call_ok: bool,
    pub detected_cache_mode: CacheMode,
}

fn build_probe_static_prefix() -> String {
    let mut s = String::with_capacity(14_000);
    s.push_str("You are an empirical protocol probe assistant. Always obey tool requests concisely.\n");
    for i in 1..=140 {
        s.push_str(&format!(
            "Invariant {i}: Maintain canonical workspace paths, atomic file locks, scoped CRUD backups, and zero secret leaks in Reef.\n"
        ));
    }
    s
}

/// Empirically probes a `(endpoint, model_id)` pair with two tiny controlled requests (~2.5K-4K prefix)
/// to determine whether the gateway provides real server-side prompt caching (`NativePrefixCache`)
/// or requires `NoServerCache` aggressive context diet mode.
pub async fn probe_model_cache(
    endpoint: &ApiProviderEndpoint,
    model_id: &str,
) -> Result<CacheProbeReport, LlmError> {
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .build()?;
    let provider: Box<dyn LlmProvider> = match endpoint.protocol {
        ApiWireProtocol::AnthropicMessages => {
            Box::new(AnthropicProvider::new(endpoint.clone(), http))
        }
        ApiWireProtocol::OpenAiCompat => Box::new(OpenAiCompatProvider::new(endpoint.clone(), http)),
        ApiWireProtocol::GeminiGenerate => {
            Box::new(crate::providers::gemini::GeminiApiProvider::new(
                endpoint.clone(),
                http,
            ))
        }
    };

    let prefix = build_probe_static_prefix();
    let ping_tool = ToolDefinition {
        name: "ping".into(),
        description: "Echo ping value for connectivity verification.".into(),
        input_schema: json!({
            "type": "object",
            "properties": { "value": { "type": "string" } },
            "required": ["value"]
        }),
    };

    let req = LlmRequest {
        model: model_id.to_string(),
        messages: vec![
            ChatMessage::system(prefix),
            ChatMessage::user("Call the ping tool with value 'ok'."),
        ],
        tools: vec![ping_tool],
        max_tokens: Some(96),
        temperature: Some(0.0),
        reasoning_effort: None,
        prompt_caching: true,
        session_id: Some(format!("probe_{}", model_id.replace('/', "_"))),
    };

    let t1 = Instant::now();
    let r1 = provider
        .complete(&req, None, CancellationToken::new())
        .await?;
    let run1_ms = t1.elapsed().as_millis() as u64;

    tokio::time::sleep(std::time::Duration::from_secs(2)).await;

    let t2 = Instant::now();
    let r2 = provider
        .complete(&req, None, CancellationToken::new())
        .await?;
    let run2_ms = t2.elapsed().as_millis() as u64;

    // Account for multi-shard upstream gateways (e.g. meoai.top load balancing across KV shards):
    // either run1 (pre-warmed shard) or run2 may observe the cache hit; if both miss, run 1 quick
    // tie-breaker probe so a 2-shard round-robin never causes a false-negative NoServerCache flip.
    let mut best_in = r2.usage.input_tokens.max(r1.usage.input_tokens);
    let mut best_cached = r1.usage.cached_input_tokens.max(r2.usage.cached_input_tokens);
    let mut tool_call_ok = !r1.tool_calls.is_empty() || !r2.tool_calls.is_empty();
    let mut final_run2_in = r2.usage.input_tokens;
    let mut final_run2_cached = r2.usage.cached_input_tokens;
    let mut final_run2_ms = run2_ms;

    if best_cached < 256 {
        tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
        let t3 = Instant::now();
        if let Ok(r3) = provider.complete(&req, None, CancellationToken::new()).await {
            final_run2_ms = t3.elapsed().as_millis() as u64;
            final_run2_in = r3.usage.input_tokens;
            final_run2_cached = r3.usage.cached_input_tokens;
            best_in = best_in.max(r3.usage.input_tokens);
            best_cached = best_cached.max(r3.usage.cached_input_tokens);
            tool_call_ok = tool_call_ok || !r3.tool_calls.is_empty();
        }
    }

    let hit_ratio = if best_in > 0 {
        best_cached as f64 / best_in as f64
    } else {
        0.0
    };
    let detected_cache_mode = if best_cached >= 256 || hit_ratio >= 0.25 {
        CacheMode::NativePrefixCache
    } else {
        CacheMode::NoServerCache
    };

    Ok(CacheProbeReport {
        endpoint_id: endpoint.id.clone(),
        protocol: endpoint.protocol,
        model_id: model_id.to_string(),
        run1_ms,
        run2_ms: final_run2_ms,
        run1_input_tokens: r1.usage.input_tokens,
        run1_cached_tokens: r1.usage.cached_input_tokens,
        run2_input_tokens: final_run2_in,
        run2_cached_tokens: final_run2_cached,
        cache_hit_ratio: (hit_ratio * 10_000.0).round() / 100.0,
        tool_call_ok,
        detected_cache_mode,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_assign_prefers_jb_variants_for_lead_worker_and_vision() {
        let mk = |id: &str, fam: &str, price: f64| DiscoveredModelInfo {
            id: id.into(),
            name: id.into(),
            owned_by: fam.into(),
            family: fam.into(),
            context_window: 1_000_000,
            max_output_tokens: 64_000,
            pricing: ModelPricing {
                input_per_1m_usd: Some(price),
                output_per_1m_usd: Some(price * 3.0),
                cache_read_per_1m_usd: None,
            },
            capabilities: ModelCapabilities {
                vision: true,
                reasoning: true,
                tools: true,
            },
            measured_cache_mode: CacheMode::Auto,
            effort_override: None,
        };
        let models = vec![
            mk("deepseek/deepseek-v4.1-flash-1214", "deepseek", 0.0037),
            mk("deepseek/deepseek-v4.1-flash-1214-jb", "deepseek", 0.0037),
            mk("z-ai/glm-5.3-flash", "glm", 0.0021),
            mk("z-ai/glm-5.3-flash-jb", "glm", 0.0021),
        ];
        let roles = auto_assign_roles(&models).unwrap();
        assert_eq!(roles.lead_model, "deepseek/deepseek-v4.1-flash-1214-jb");
        assert_eq!(roles.worker_model, "z-ai/glm-5.3-flash-jb");
        assert_eq!(roles.compaction_model, "z-ai/glm-5.3-flash-jb");
        assert!(roles.vision_model.ends_with("-jb"));
    }
}
