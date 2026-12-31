pub mod anthropic;
pub mod gemini;
pub mod openai;

use crate::{LlmError, LlmProvider};
use chrono::{DateTime, Duration, Utc};
use harness_core::config::{ApiProviderEndpoint, ApiWireProtocol, DiscoveredModelInfo};
use harness_core::models::TokenUsage;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration as StdDuration, Instant};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// U-08 Two-Phase Adaptive Transport Liveness Watchdog defaults:
/// Phase A (initial response headers): 45s default (overridable via `REEF_HEADER_TIMEOUT_SECS`).
/// Phase B (max silence between consecutive SSE TCP chunks): 30s default (overridable via `REEF_SSE_IDLE_TIMEOUT_SECS`).
pub fn header_timeout_duration() -> StdDuration {
    let secs = std::env::var("REEF_HEADER_TIMEOUT_SECS")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|v| v.clamp(2, 180))
        .unwrap_or(45);
    StdDuration::from_secs(secs)
}

pub fn sse_idle_timeout_duration() -> StdDuration {
    let secs = std::env::var("REEF_SSE_IDLE_TIMEOUT_SECS")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|v| v.clamp(2, 120))
        .unwrap_or(30);
    StdDuration::from_secs(secs)
}

/// I-16: Unified cost estimator across all wire protocols with model-family fallback pricing
/// and explicit Anthropic `cache_creation_input_tokens` (1.25x write) & `cache_read` (0.1x) rates.
pub fn estimate_token_cost(
    endpoint: &ApiProviderEndpoint,
    model: &str,
    usage: &TokenUsage,
) -> f64 {
    let family = DiscoveredModelInfo::infer_family(model, &endpoint.display_name);
    let (fb_in, fb_out) = match family.as_str() {
        "deepseek" => (0.27, 1.10),
        "glm" => (0.14, 0.55),
        "claude" => (3.00, 15.00),
        "openai" => (2.00, 8.00),
        "gemini" => (1.25, 10.00),
        _ => (0.50, 2.00),
    };
    let info = endpoint.model_info(model);
    let in_rate = info
        .and_then(|i| i.pricing.input_per_1m_usd)
        .filter(|&r| r > 0.0)
        .unwrap_or(fb_in);
    let out_rate = info
        .and_then(|i| i.pricing.output_per_1m_usd)
        .filter(|&r| r > 0.0)
        .unwrap_or(fb_out);
    let cache_read_rate = info
        .and_then(|i| i.pricing.cache_read_per_1m_usd)
        .filter(|&r| r >= 0.0)
        .unwrap_or(in_rate * 0.1);
    let cache_write_rate = in_rate * 1.25;

    let cache_read = usage.cached_input_tokens;
    let cache_write = usage.cache_creation_input_tokens;
    let uncached_in = usage
        .input_tokens
        .saturating_sub(cache_read)
        .saturating_sub(cache_write);
    (uncached_in as f64 * in_rate
        + cache_read as f64 * cache_read_rate
        + cache_write as f64 * cache_write_rate
        + usage.output_tokens as f64 * out_rate)
        / 1_000_000.0
}

#[derive(Debug, Clone, Default)]
pub struct EndpointHealth {
    pub consecutive_failures: u32,
    pub cooldown_until: Option<DateTime<Utc>>,
    pub total_requests: u64,
    pub total_failures: u64,
}

#[derive(Debug, Default)]
struct RateWindow {
    recent_req_ts: VecDeque<Instant>,
    recent_tok_ts: VecDeque<(Instant, u64)>,
}

pub struct EndpointEntry {
    pub config: ApiProviderEndpoint,
    pub provider: Arc<dyn LlmProvider>,
    pub semaphore: Arc<Semaphore>,
}

pub struct Lease {
    pub endpoint_id: String,
    pub config: ApiProviderEndpoint,
    pub provider: Arc<dyn LlmProvider>,
    _permit: OwnedSemaphorePermit,
}

pub struct KeyPool {
    entries: Vec<EndpointEntry>,
    health: Mutex<HashMap<String, EndpointHealth>>,
    rate_windows: Mutex<HashMap<String, RateWindow>>,
}

impl KeyPool {
    pub fn from_endpoints(endpoints: Vec<ApiProviderEndpoint>) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(StdDuration::from_secs(25))
            .tcp_keepalive(StdDuration::from_secs(30))
            .pool_idle_timeout(StdDuration::from_secs(90))
            .build()
            .expect("failed to build reqwest client");

        let mut entries = Vec::new();
        for cfg in endpoints {
            if !cfg.enabled {
                continue;
            }
            let provider: Arc<dyn LlmProvider> = match cfg.protocol {
                ApiWireProtocol::OpenAiCompat => {
                    Arc::new(openai::OpenAiCompatProvider::new(cfg.clone(), http.clone()))
                }
                ApiWireProtocol::AnthropicMessages => {
                    Arc::new(anthropic::AnthropicProvider::new(cfg.clone(), http.clone()))
                }
                ApiWireProtocol::GeminiGenerate => {
                    Arc::new(gemini::GeminiApiProvider::new(cfg.clone(), http.clone()))
                }
            };
            let semaphore = Arc::new(Semaphore::new(cfg.max_concurrency.max(1)));
            entries.push(EndpointEntry {
                config: cfg,
                provider,
                semaphore,
            });
        }
        entries.sort_by_key(|a| std::cmp::Reverse(a.config.priority));
        Self {
            entries,
            health: Mutex::new(HashMap::new()),
            rate_windows: Mutex::new(HashMap::new()),
        }
    }

    pub fn from_custom_providers(items: Vec<(ApiProviderEndpoint, Arc<dyn LlmProvider>)>) -> Self {
        let mut entries: Vec<EndpointEntry> = items
            .into_iter()
            .filter(|(cfg, _)| cfg.enabled)
            .map(|(cfg, provider)| {
                let semaphore = Arc::new(Semaphore::new(cfg.max_concurrency.max(1)));
                EndpointEntry {
                    config: cfg,
                    provider,
                    semaphore,
                }
            })
            .collect();
        entries.sort_by_key(|a| std::cmp::Reverse(a.config.priority));
        Self {
            entries,
            health: Mutex::new(HashMap::new()),
            rate_windows: Mutex::new(HashMap::new()),
        }
    }

    pub fn endpoint_count(&self) -> usize {
        self.entries.len()
    }

    /// Acquires a concurrency permit for the highest-priority healthy endpoint matching `provider_hint`.
    pub async fn acquire(&self, provider_hint: Option<&str>) -> Result<Lease, LlmError> {
        self.acquire_excluding(provider_hint, &[]).await
    }

    /// I-15: Acquires a concurrency permit excluding specific failed endpoint IDs, enforcing
    /// smooth 60-second sliding-window `rpm_limit` / `tpm_limit` pacing before releasing the Lease.
    pub async fn acquire_excluding(
        &self,
        provider_hint: Option<&str>,
        exclude_ids: &[String],
    ) -> Result<Lease, LlmError> {
        let now = Utc::now();
        let want = provider_hint.map(|s| s.trim().to_ascii_lowercase());
        let selected_idx = {
            let hmap = self.health.lock().expect("health lock poisoned");
            self.entries
                .iter()
                .enumerate()
                .filter(|(_, e)| {
                    !exclude_ids
                        .iter()
                        .any(|ex| ex.eq_ignore_ascii_case(&e.config.id))
                })
                .filter(|(_, e)| match want.as_deref() {
                    Some(w) if !w.is_empty() => {
                        e.config.id.eq_ignore_ascii_case(w)
                            || e.config.display_name.to_ascii_lowercase().contains(w)
                    }
                    _ => true,
                })
                .filter(|(_, e)| {
                    hmap.get(&e.config.id)
                        .and_then(|h| h.cooldown_until)
                        .map(|ts| ts <= now)
                        .unwrap_or(true)
                })
                .map(|(idx, _)| idx)
                .next()
        };

        let Some(idx) = selected_idx else {
            return Err(LlmError::NoHealthyEndpoint(
                provider_hint.unwrap_or("any").to_string(),
            ));
        };
        let entry = &self.entries[idx];
        let permit = entry
            .semaphore
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| LlmError::Cancelled)?;

        self.pace_rate_limits(&entry.config.id, entry.config.rpm_limit, entry.config.tpm_limit)
            .await;

        Ok(Lease {
            endpoint_id: entry.config.id.clone(),
            config: entry.config.clone(),
            provider: Arc::clone(&entry.provider),
            _permit: permit,
        })
    }

    async fn pace_rate_limits(
        &self,
        endpoint_id: &str,
        rpm_limit: Option<u32>,
        tpm_limit: Option<u64>,
    ) {
        let window = StdDuration::from_secs(60);
        loop {
            let wait_dur = {
                let mut rmap = self.rate_windows.lock().expect("rate_windows lock poisoned");
                let rw = rmap.entry(endpoint_id.to_string()).or_default();
                let now = Instant::now();
                while let Some(&front) = rw.recent_req_ts.front() {
                    if now.saturating_duration_since(front) >= window {
                        rw.recent_req_ts.pop_front();
                    } else {
                        break;
                    }
                }
                while let Some(&(front, _)) = rw.recent_tok_ts.front() {
                    if now.saturating_duration_since(front) >= window {
                        rw.recent_tok_ts.pop_front();
                    } else {
                        break;
                    }
                }
                let mut need_sleep: Option<StdDuration> = None;
                if let Some(rpm) = rpm_limit.filter(|&r| r > 0) {
                    if rw.recent_req_ts.len() >= rpm as usize {
                        if let Some(&oldest) = rw.recent_req_ts.front() {
                            let elapsed = now.saturating_duration_since(oldest);
                            if elapsed < window {
                                need_sleep = Some((window - elapsed) + StdDuration::from_millis(25));
                            }
                        }
                    }
                }
                if need_sleep.is_none() {
                    if let Some(tpm) = tpm_limit.filter(|&t| t > 0) {
                        let used_tok: u64 = rw.recent_tok_ts.iter().map(|(_, n)| *n).sum();
                        if used_tok >= tpm {
                            if let Some(&(oldest, _)) = rw.recent_tok_ts.front() {
                                let elapsed = now.saturating_duration_since(oldest);
                                if elapsed < window {
                                    need_sleep =
                                        Some((window - elapsed) + StdDuration::from_millis(25));
                                }
                            }
                        }
                    }
                }
                if need_sleep.is_none() {
                    rw.recent_req_ts.push_back(now);
                }
                need_sleep
            };
            match wait_dur {
                Some(d) => tokio::time::sleep(d.min(StdDuration::from_secs(60))).await,
                None => break,
            }
        }
    }

    /// Records completed token throughput into the 60-second sliding TPM window.
    pub fn record_tokens(&self, endpoint_id: &str, tokens: u64) {
        if tokens == 0 {
            return;
        }
        let mut rmap = self.rate_windows.lock().expect("rate_windows lock poisoned");
        let rw = rmap.entry(endpoint_id.to_string()).or_default();
        rw.recent_tok_ts.push_back((Instant::now(), tokens));
    }

    pub fn record_success(&self, endpoint_id: &str) {
        let mut hmap = self.health.lock().expect("health lock poisoned");
        let h = hmap.entry(endpoint_id.to_string()).or_default();
        h.consecutive_failures = 0;
        h.cooldown_until = None;
        h.total_requests = h.total_requests.saturating_add(1);
    }

    pub fn record_failure(&self, endpoint_id: &str, retry_after_secs: Option<u64>) {
        let mut hmap = self.health.lock().expect("health lock poisoned");
        let h = hmap.entry(endpoint_id.to_string()).or_default();
        h.consecutive_failures = h.consecutive_failures.saturating_add(1);
        h.total_requests = h.total_requests.saturating_add(1);
        h.total_failures = h.total_failures.saturating_add(1);
        let backoff = retry_after_secs.unwrap_or_else(|| (5u64 << h.consecutive_failures.min(4)).min(120));
        h.cooldown_until = Some(Utc::now() + Duration::seconds(backoff as i64));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn pool_fails_over_when_primary_enters_cooldown() {
        let p1 = ApiProviderEndpoint {
            id: "openai-primary".into(),
            priority: 20,
            ..Default::default()
        };

        let p2 = ApiProviderEndpoint {
            id: "openai-backup".into(),
            priority: 10,
            ..Default::default()
        };

        let pool = KeyPool::from_endpoints(vec![p1, p2]);
        let lease1 = pool.acquire(None).await.unwrap();
        assert_eq!(lease1.endpoint_id, "openai-primary");
        drop(lease1);

        pool.record_failure("openai-primary", Some(60));
        let lease2 = pool.acquire(None).await.unwrap();
        assert_eq!(lease2.endpoint_id, "openai-backup");

        // Test acquire_excluding skips specified endpoint even when healthy
        let lease3 = pool
            .acquire_excluding(None, &["openai-backup".into()])
            .await;
        assert!(lease3.is_err());
    }

    #[test]
    fn estimate_cost_uses_family_fallback_and_cache_write_rate() {
        let ep = ApiProviderEndpoint::default();
        let usage = TokenUsage {
            input_tokens: 1_000_000,
            cached_input_tokens: 500_000,
            cache_creation_input_tokens: 200_000,
            output_tokens: 100_000,
            reasoning_tokens: 0,
            estimated_cost_usd: 0.0,
        };
        let cost = estimate_token_cost(&ep, "deepseek/deepseek-v4.1-flash-1214", &usage);
        // uncached=300k*0.27 + read=500k*0.027 + write=200k*0.3375 + out=100k*1.10 = 0.081 + 0.0135 + 0.0675 + 0.11 = 0.272
        assert!((cost - 0.272).abs() < 0.002, "unexpected cost: {cost}");
    }
}
