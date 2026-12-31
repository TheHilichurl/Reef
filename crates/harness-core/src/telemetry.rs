use crate::models::TokenUsage;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::path::Path;

pub const MAX_PERF_TRACES: usize = 100;
pub const MAX_TOOL_LATENCIES: usize = 150;
pub const MAX_EXT_CONSOLE_PER_SLOT: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolLatencySample {
    pub tool_name: String,
    pub duration_ms: u64,
    pub ok: bool,
    pub ts: DateTime<Utc>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct JobPerfTrace {
    pub job_id: String,
    pub slot_id: Option<String>,
    pub provider: Option<String>,
    pub created_at: Option<DateTime<Utc>>,
    pub queue_wait_ms: Option<u64>,
    pub native_dispatch_ms: Option<u64>,
    pub worker_ttft_ms: Option<u64>,
    pub worker_total_ms: Option<u64>,
    pub crud_apply_ms: Option<u64>,
    pub verify_cmd_ms: Option<u64>,
    pub ocr_infer_ms: Option<u64>,
}

#[derive(Debug, Clone, Default)]
pub struct PerfTracker {
    traces: VecDeque<JobPerfTrace>,
    tool_latencies: VecDeque<ToolLatencySample>,
}

impl PerfTracker {
    pub fn record_tool_latency(&mut self, tool_name: &str, duration_ms: u64, ok: bool) {
        self.tool_latencies.push_back(ToolLatencySample {
            tool_name: tool_name.to_string(),
            duration_ms,
            ok,
            ts: Utc::now(),
        });
        while self.tool_latencies.len() > MAX_TOOL_LATENCIES {
            self.tool_latencies.pop_front();
        }
    }

    pub fn record(&mut self, trace: JobPerfTrace) {
        if let Some(existing) = self.traces.iter_mut().find(|t| t.job_id == trace.job_id) {
            if trace.slot_id.is_some() {
                existing.slot_id = trace.slot_id;
            }
            if trace.provider.is_some() {
                existing.provider = trace.provider;
            }
            if trace.queue_wait_ms.is_some() {
                existing.queue_wait_ms = trace.queue_wait_ms;
            }
            if trace.native_dispatch_ms.is_some() {
                existing.native_dispatch_ms = trace.native_dispatch_ms;
            }
            if trace.worker_ttft_ms.is_some() {
                existing.worker_ttft_ms = trace.worker_ttft_ms;
            }
            if trace.worker_total_ms.is_some() {
                existing.worker_total_ms = trace.worker_total_ms;
            }
            if trace.crud_apply_ms.is_some() {
                existing.crud_apply_ms = trace.crud_apply_ms;
            }
            if trace.verify_cmd_ms.is_some() {
                existing.verify_cmd_ms = trace.verify_cmd_ms;
            }
            if trace.ocr_infer_ms.is_some() {
                existing.ocr_infer_ms = trace.ocr_infer_ms;
            }
            return;
        }
        self.traces.push_back(trace);
        while self.traces.len() > MAX_PERF_TRACES {
            self.traces.pop_front();
        }
    }

    pub fn summary(&self, job_id: Option<&str>, last_n: usize) -> serde_json::Value {
        if let Some(jid) = job_id.map(str::trim).filter(|s| !s.is_empty()) {
            let found = self.traces.iter().find(|t| t.job_id == jid);
            return serde_json::json!({
                "job_id": jid,
                "trace": found,
            });
        }
        let n = last_n.clamp(1, MAX_PERF_TRACES);
        let slice: Vec<&JobPerfTrace> = self.traces.iter().rev().take(n).collect();
        let pct = |vals: &mut Vec<u64>, p: f64| -> Option<u64> {
            if vals.is_empty() {
                return None;
            }
            vals.sort_unstable();
            let idx = ((vals.len() as f64 - 1.0) * p).round() as usize;
            vals.get(idx.min(vals.len() - 1)).copied()
        };
        let mut q: Vec<u64> = slice.iter().filter_map(|t| t.queue_wait_ms).collect();
        let mut ttft: Vec<u64> = slice.iter().filter_map(|t| t.worker_ttft_ms).collect();
        let mut tot: Vec<u64> = slice.iter().filter_map(|t| t.worker_total_ms).collect();
        let mut crud: Vec<u64> = slice.iter().filter_map(|t| t.crud_apply_ms).collect();
        let mut ver: Vec<u64> = slice.iter().filter_map(|t| t.verify_cmd_ms).collect();
        let mut ocr: Vec<u64> = slice.iter().filter_map(|t| t.ocr_infer_ms).collect();
        let recent_tools: Vec<&ToolLatencySample> =
            self.tool_latencies.iter().rev().take(40).collect();
        let mut per_tool_buckets: BTreeMap<String, Vec<u64>> = BTreeMap::new();
        for s in &self.tool_latencies {
            per_tool_buckets
                .entry(s.tool_name.clone())
                .or_default()
                .push(s.duration_ms);
        }
        let per_tool_stats: BTreeMap<String, serde_json::Value> = per_tool_buckets
            .into_iter()
            .map(|(k, mut v)| {
                let count = v.len();
                let p50 = pct(&mut v, 0.5);
                let p95 = pct(&mut v, 0.95);
                (k, serde_json::json!({ "count": count, "p50_ms": p50, "p95_ms": p95 }))
            })
            .collect();
        serde_json::json!({
            "count": slice.len(),
            "max_ring_size": MAX_PERF_TRACES,
            "stats": {
                "queue_wait_ms": { "p50": pct(&mut q, 0.5), "p95": pct(&mut q, 0.95) },
                "worker_ttft_ms": { "p50": pct(&mut ttft, 0.5), "p95": pct(&mut ttft, 0.95) },
                "worker_total_ms": { "p50": pct(&mut tot, 0.5), "p95": pct(&mut tot, 0.95) },
                "crud_apply_ms": { "p50": pct(&mut crud, 0.5), "p95": pct(&mut crud, 0.95) },
                "verify_cmd_ms": { "p50": pct(&mut ver, 0.5), "p95": pct(&mut ver, 0.95) },
                "ocr_infer_ms": { "p50": pct(&mut ocr, 0.5), "p95": pct(&mut ocr, 0.95) },
            },
            "per_tool_ms": per_tool_stats,
            "recent_tools": recent_tools,
            "recent": slice,
        })
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProviderUsageEntry {
    pub slot_id: String,
    pub provider_id: String,
    pub day_utc: String,
    pub requests_today: u32,
    pub est_input_tokens_today: u64,
    #[serde(default)]
    pub cached_input_tokens_today: u64,
    #[serde(default)]
    pub cache_write_tokens_today: u64,
    pub est_output_tokens_today: u64,
    #[serde(default)]
    pub reasoning_tokens_today: u64,
    #[serde(default)]
    pub gross_cost_usd_today: f64,
    #[serde(default)]
    pub free_quota_remaining_tokens: Option<u64>,
    #[serde(default)]
    pub net_paid_cost_usd_today: f64,
    #[serde(default)]
    pub request_timestamps_unix: Vec<i64>,
    pub last_request_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub fim_requests_today: u32,
    #[serde(default)]
    pub fim_input_tokens_today: u64,
    #[serde(default)]
    pub fim_output_tokens_today: u64,
    #[serde(default)]
    pub fim_warned_milestone: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FimUsageStatus {
    pub day_utc: String,
    pub fim_requests_today: u32,
    pub fim_input_tokens_today: u64,
    pub fim_output_tokens_today: u64,
    pub fim_tokens_today: u64,
    pub warning_threshold: u64,
    pub warning_active: bool,
    pub warning_triggered: bool,
    pub warned_milestone: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UsageLedger {
    pub entries: BTreeMap<String, ProviderUsageEntry>,
}

impl UsageLedger {
    pub fn load(path: &Path) -> Self {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(bytes) = serde_json::to_vec_pretty(self) {
            let tmp = path.with_extension("json.tmp");
            if std::fs::write(&tmp, bytes).is_ok() {
                let _ = std::fs::rename(tmp, path);
            }
        }
    }

    pub fn record_request(
        &mut self,
        slot_id: &str,
        provider_id: &str,
        est_input_tokens: u64,
        est_output_tokens: u64,
        now: DateTime<Utc>,
    ) -> (u32, u32, u64, u64) {
        let day = now.format("%Y-%m-%d").to_string();
        let pid = provider_id.trim().to_ascii_lowercase();
        let key = format!("{slot_id}::{pid}");
        let entry = self
            .entries
            .entry(key)
            .or_insert_with(|| ProviderUsageEntry {
                slot_id: slot_id.to_string(),
                provider_id: pid.clone(),
                day_utc: day.clone(),
                ..Default::default()
            });
        if entry.day_utc != day {
            entry.day_utc = day;
            entry.requests_today = 0;
            entry.est_input_tokens_today = 0;
            entry.cached_input_tokens_today = 0;
            entry.cache_write_tokens_today = 0;
            entry.est_output_tokens_today = 0;
            entry.reasoning_tokens_today = 0;
            entry.gross_cost_usd_today = 0.0;
            entry.net_paid_cost_usd_today = 0.0;
            entry.fim_requests_today = 0;
            entry.fim_input_tokens_today = 0;
            entry.fim_output_tokens_today = 0;
            entry.fim_warned_milestone = 0;
        }
        let now_unix = now.timestamp();
        let one_hour_ago = now_unix - 3600;
        entry
            .request_timestamps_unix
            .retain(|ts| *ts >= one_hour_ago);
        entry.request_timestamps_unix.push(now_unix);
        entry.requests_today = entry.requests_today.saturating_add(1);
        entry.est_input_tokens_today = entry.est_input_tokens_today.saturating_add(est_input_tokens);
        entry.est_output_tokens_today = entry
            .est_output_tokens_today
            .saturating_add(est_output_tokens);
        entry.last_request_at = Some(now);
        (
            entry.request_timestamps_unix.len() as u32,
            entry.requests_today,
            entry.est_input_tokens_today,
            entry.est_output_tokens_today,
        )
    }

    /// I-13 / I-14: Records full turn token & cost breakdown while excluding tokens covered by
    /// Daily Free Quota from `net_paid_cost_usd_today`.
    pub fn record_detailed_usage(
        &mut self,
        slot_id: &str,
        provider_id: &str,
        usage: &TokenUsage,
        now: DateTime<Utc>,
    ) {
        let day = now.format("%Y-%m-%d").to_string();
        let pid = provider_id.trim().to_ascii_lowercase();
        let key = format!("{slot_id}::{pid}");
        // Carry over known free_quota_remaining_tokens from any sibling entry of the same provider
        let provider_free_quota = self
            .entries
            .values()
            .find(|e| e.provider_id == pid && e.free_quota_remaining_tokens.is_some())
            .and_then(|e| e.free_quota_remaining_tokens);
        let entry = self
            .entries
            .entry(key)
            .or_insert_with(|| ProviderUsageEntry {
                slot_id: slot_id.to_string(),
                provider_id: pid.clone(),
                day_utc: day.clone(),
                free_quota_remaining_tokens: provider_free_quota,
                ..Default::default()
            });
        if entry.day_utc != day {
            entry.day_utc = day;
            entry.requests_today = 0;
            entry.est_input_tokens_today = 0;
            entry.cached_input_tokens_today = 0;
            entry.cache_write_tokens_today = 0;
            entry.est_output_tokens_today = 0;
            entry.reasoning_tokens_today = 0;
            entry.gross_cost_usd_today = 0.0;
            entry.net_paid_cost_usd_today = 0.0;
            entry.fim_requests_today = 0;
            entry.fim_input_tokens_today = 0;
            entry.fim_output_tokens_today = 0;
            entry.fim_warned_milestone = 0;
        }
        if entry.free_quota_remaining_tokens.is_none() && provider_free_quota.is_some() {
            entry.free_quota_remaining_tokens = provider_free_quota;
        }
        let now_unix = now.timestamp();
        let one_hour_ago = now_unix - 3600;
        entry
            .request_timestamps_unix
            .retain(|ts| *ts >= one_hour_ago);
        entry.request_timestamps_unix.push(now_unix);
        entry.requests_today = entry.requests_today.saturating_add(1);
        entry.est_input_tokens_today = entry
            .est_input_tokens_today
            .saturating_add(usage.input_tokens);
        entry.cached_input_tokens_today = entry
            .cached_input_tokens_today
            .saturating_add(usage.cached_input_tokens);
        entry.cache_write_tokens_today = entry
            .cache_write_tokens_today
            .saturating_add(usage.cache_creation_input_tokens);
        entry.est_output_tokens_today = entry
            .est_output_tokens_today
            .saturating_add(usage.output_tokens);
        entry.reasoning_tokens_today = entry
            .reasoning_tokens_today
            .saturating_add(usage.reasoning_tokens);
        entry.gross_cost_usd_today += usage.estimated_cost_usd.max(0.0);

        let turn_total_tok = usage.input_tokens.saturating_add(usage.output_tokens);
        let paid_cost = match entry.free_quota_remaining_tokens {
            Some(rem) if rem > 0 => {
                if turn_total_tok <= rem {
                    entry.free_quota_remaining_tokens = Some(rem - turn_total_tok);
                    0.0
                } else {
                    let overflow_ratio =
                        (turn_total_tok - rem) as f64 / turn_total_tok.max(1) as f64;
                    entry.free_quota_remaining_tokens = Some(0);
                    usage.estimated_cost_usd.max(0.0) * overflow_ratio
                }
            }
            _ => usage.estimated_cost_usd.max(0.0),
        };
        entry.net_paid_cost_usd_today += paid_cost;
        entry.last_request_at = Some(now);
    }

    pub fn update_free_quota(
        &mut self,
        provider_id: &str,
        remaining_tokens: u64,
        now: DateTime<Utc>,
    ) {
        let pid = provider_id.trim().to_ascii_lowercase();
        let day = now.format("%Y-%m-%d").to_string();
        let mut updated_any = false;
        for entry in self.entries.values_mut() {
            if entry.provider_id == pid {
                entry.free_quota_remaining_tokens = Some(remaining_tokens);
                updated_any = true;
            }
        }
        if !updated_any {
            let key = format!("api::{pid}");
            self.entries.insert(
                key,
                ProviderUsageEntry {
                    slot_id: "api".into(),
                    provider_id: pid,
                    day_utc: day,
                    free_quota_remaining_tokens: Some(remaining_tokens),
                    ..Default::default()
                },
            );
        }
    }

    pub fn fim_status_today(&self, now: DateTime<Utc>, warn_threshold: u64) -> FimUsageStatus {
        let day = now.format("%Y-%m-%d").to_string();
        let threshold = warn_threshold.max(10_000);
        let mut reqs = 0u32;
        let mut inp = 0u64;
        let mut outp = 0u64;
        let mut max_milestone = 0u64;
        for e in self.entries.values() {
            if e.day_utc == day {
                reqs = reqs.saturating_add(e.fim_requests_today);
                inp = inp.saturating_add(e.fim_input_tokens_today);
                outp = outp.saturating_add(e.fim_output_tokens_today);
                max_milestone = max_milestone.max(e.fim_warned_milestone);
            }
        }
        let total = inp.saturating_add(outp);
        FimUsageStatus {
            day_utc: day,
            fim_requests_today: reqs,
            fim_input_tokens_today: inp,
            fim_output_tokens_today: outp,
            fim_tokens_today: total,
            warning_threshold: threshold,
            warning_active: total >= threshold,
            warning_triggered: false,
            warned_milestone: max_milestone,
        }
    }

    /// Records Inline Code Suggestion (FIM) usage without ANY hard block/cap.
    /// Emits `warning_triggered = true` once each time cumulative daily FIM usage crosses
    /// `warn_threshold` (default 200,000 tokens/day) and subsequent multiples (`400K`, `600K`, ...).
    pub fn record_fim_usage(
        &mut self,
        provider_id: &str,
        usage: &TokenUsage,
        now: DateTime<Utc>,
        warn_threshold: u64,
    ) -> FimUsageStatus {
        self.record_detailed_usage("fim", provider_id, usage, now);
        let day = now.format("%Y-%m-%d").to_string();
        let pid = provider_id.trim().to_ascii_lowercase();
        let key = format!("fim::{pid}");
        if let Some(entry) = self.entries.get_mut(&key) {
            entry.fim_requests_today = entry.fim_requests_today.saturating_add(1);
            entry.fim_input_tokens_today = entry
                .fim_input_tokens_today
                .saturating_add(usage.input_tokens);
            entry.fim_output_tokens_today = entry
                .fim_output_tokens_today
                .saturating_add(usage.output_tokens);
        }

        let mut status = self.fim_status_today(now, warn_threshold);
        let threshold = status.warning_threshold;
        if status.fim_tokens_today >= threshold {
            let cur_milestone = (status.fim_tokens_today / threshold) * threshold;
            if cur_milestone > status.warned_milestone {
                status.warning_triggered = true;
                status.warned_milestone = cur_milestone;
                for e in self.entries.values_mut() {
                    if e.day_utc == day {
                        e.fim_warned_milestone = e.fim_warned_milestone.max(cur_milestone);
                    }
                }
            }
        }
        status
    }

    pub fn total_net_paid_cost_today(&self, now: DateTime<Utc>) -> f64 {
        let day = now.format("%Y-%m-%d").to_string();
        self.entries
            .values()
            .filter(|e| e.day_utc == day)
            .map(|e| e.net_paid_cost_usd_today)
            .sum()
    }

    pub fn summary_json(&self, now: DateTime<Utc>) -> serde_json::Value {
        let day = now.format("%Y-%m-%d").to_string();
        let mut total_reqs = 0u32;
        let mut total_in = 0u64;
        let mut total_cached = 0u64;
        let mut total_cache_write = 0u64;
        let mut total_out = 0u64;
        let mut total_reasoning = 0u64;
        let mut gross_usd = 0.0f64;
        let mut net_paid_usd = 0.0f64;
        let mut free_quota_rem: Option<u64> = None;
        let mut today_entries = Vec::new();

        for e in self.entries.values() {
            if e.day_utc == day {
                total_reqs = total_reqs.saturating_add(e.requests_today);
                total_in = total_in.saturating_add(e.est_input_tokens_today);
                total_cached = total_cached.saturating_add(e.cached_input_tokens_today);
                total_cache_write = total_cache_write.saturating_add(e.cache_write_tokens_today);
                total_out = total_out.saturating_add(e.est_output_tokens_today);
                total_reasoning = total_reasoning.saturating_add(e.reasoning_tokens_today);
                gross_usd += e.gross_cost_usd_today;
                net_paid_usd += e.net_paid_cost_usd_today;
                if let Some(rem) = e.free_quota_remaining_tokens {
                    free_quota_rem = Some(free_quota_rem.map(|cur| cur.min(rem)).unwrap_or(rem));
                }
                today_entries.push(e);
            }
        }
        let cache_hit_pct = if total_in > 0 {
            ((total_cached as f64 / total_in as f64) * 1000.0).round() / 10.0
        } else {
            0.0
        };
        serde_json::json!({
            "day_utc": day,
            "requests_today": total_reqs,
            "input_tokens_today": total_in,
            "cached_input_tokens_today": total_cached,
            "cache_write_tokens_today": total_cache_write,
            "output_tokens_today": total_out,
            "reasoning_tokens_today": total_reasoning,
            "cache_hit_pct": cache_hit_pct,
            "gross_cost_usd_today": (gross_usd * 100_000.0).round() / 100_000.0,
            "net_paid_cost_usd_today": (net_paid_usd * 100_000.0).round() / 100_000.0,
            "free_quota_remaining_tokens": free_quota_rem,
            "entries": today_entries,
        })
    }

    pub fn stats_for(&self, slot_id: &str, provider_id: &str, now: DateTime<Utc>) -> (u32, u32, u64, u64) {
        let day = now.format("%Y-%m-%d").to_string();
        let pid = provider_id.trim().to_ascii_lowercase();
        let key = format!("{slot_id}::{pid}");
        let Some(entry) = self.entries.get(&key) else {
            return (0, 0, 0, 0);
        };
        let one_hour_ago = now.timestamp() - 3600;
        let last_1h = entry
            .request_timestamps_unix
            .iter()
            .filter(|ts| **ts >= one_hour_ago)
            .count() as u32;
        if entry.day_utc != day {
            (last_1h, 0, 0, 0)
        } else {
            (
                last_1h,
                entry.requests_today,
                entry.est_input_tokens_today,
                entry.est_output_tokens_today,
            )
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtConsoleEntry {
    pub ts: DateTime<Utc>,
    pub level: String,
    pub source: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ExtSlotTelemetry {
    pub console: VecDeque<ExtConsoleEntry>,
    pub current_domain: Option<String>,
    pub last_ping_ms: Option<u64>,
    pub last_dom_probe: Option<serde_json::Value>,
    pub updated_at: Option<DateTime<Utc>>,
}

impl ExtSlotTelemetry {
    pub fn push_console(&mut self, level: &str, source: &str, message: &str) {
        let clipped: String = message.chars().take(480).collect();
        self.console.push_back(ExtConsoleEntry {
            ts: Utc::now(),
            level: level.to_ascii_lowercase(),
            source: source.to_string(),
            message: clipped,
        });
        while self.console.len() > MAX_EXT_CONSOLE_PER_SLOT {
            self.console.pop_front();
        }
        self.updated_at = Some(Utc::now());
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LastVerifyRecord {
    pub cmd: String,
    pub exit_code: i32,
    pub ok: bool,
    pub duration_ms: u64,
    pub ts: DateTime<Utc>,
    pub workspace_root: String,
    pub output_excerpt: String,
}

pub fn sanitize_session_key(session_key: &str) -> String {
    session_key
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

pub fn save_json_atomic<T: Serialize>(path: &Path, value: &T) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(bytes) = serde_json::to_vec_pretty(value) {
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, bytes).is_ok() {
            let _ = std::fs::rename(tmp, path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usage_ledger_tracks_hourly_and_daily_rollover() {
        let mut ledger = UsageLedger::default();
        let now = Utc::now();
        let (h1, d1, ti1, to1) = ledger.record_request("slot_1", "deepseek", 400, 120, now);
        assert_eq!((h1, d1, ti1, to1), (1, 1, 400, 120));
        let (h2, d2, ti2, to2) = ledger.record_request("slot_1", "deepseek", 250, 80, now);
        assert_eq!((h2, d2, ti2, to2), (2, 2, 650, 200));
        let (lh, ld, lti, lto) = ledger.stats_for("slot_1", "deepseek", now);
        assert_eq!((lh, ld, lti, lto), (2, 2, 650, 200));
        let later = now + chrono::Duration::hours(2);
        let (ah, _ad, _, _) = ledger.stats_for("slot_1", "deepseek", later);
        assert_eq!(ah, 0);
    }

    #[test]
    fn perf_tracker_ring_caps_and_computes_percentiles() {
        let mut tracker = PerfTracker::default();
        for i in 0..120u64 {
            tracker.record(JobPerfTrace {
                job_id: format!("job_{i}"),
                worker_total_ms: Some((i + 1) * 10),
                ..Default::default()
            });
        }
        let s = tracker.summary(None, 50);
        assert_eq!(s["count"], 50);
        assert!(s["stats"]["worker_total_ms"]["p50"].as_u64().unwrap() > 0);
        assert!(s["stats"]["worker_total_ms"]["p95"].as_u64().unwrap() >= s["stats"]["worker_total_ms"]["p50"].as_u64().unwrap());
    }

    #[test]
    fn usage_ledger_deducts_daily_free_quota_from_net_paid_cost() {
        let mut ledger = UsageLedger::default();
        let now = Utc::now();
        ledger.update_free_quota("meoai", 10_000, now);
        // 1. 6,000 tokens fully covered by free quota -> net_paid = 0.0, remaining = 4,000
        ledger.record_detailed_usage(
            "sess_1",
            "meoai",
            &TokenUsage {
                input_tokens: 5_000,
                cached_input_tokens: 4_000,
                cache_creation_input_tokens: 500,
                output_tokens: 1_000,
                reasoning_tokens: 200,
                estimated_cost_usd: 0.02,
            },
            now,
        );
        assert_eq!(ledger.total_net_paid_cost_today(now), 0.0);
        // 2. Next 8,000 tokens overflow by 4,000 (50%) -> net_paid = 0.02
        ledger.record_detailed_usage(
            "sess_1",
            "meoai",
            &TokenUsage {
                input_tokens: 7_000,
                cached_input_tokens: 6_000,
                cache_creation_input_tokens: 0,
                output_tokens: 1_000,
                reasoning_tokens: 0,
                estimated_cost_usd: 0.04,
            },
            now,
        );
        assert!((ledger.total_net_paid_cost_today(now) - 0.02).abs() < 1e-6);
        let sum = ledger.summary_json(now);
        assert_eq!(sum["requests_today"], 2);
        assert_eq!(sum["free_quota_remaining_tokens"], 0);
        assert!(sum["gross_cost_usd_today"].as_f64().unwrap() >= 0.059);
    }

    #[test]
    fn fim_usage_warns_at_200k_without_blocking_and_resets_next_day() {
        let mut ledger = UsageLedger::default();
        let day1 = Utc::now();
        let threshold = 200_000u64;

        // 199,500 tokens -> below 200K, NO warning
        let s1 = ledger.record_fim_usage(
            "meoai",
            &TokenUsage { input_tokens: 199_000, output_tokens: 500, ..Default::default() },
            day1,
            threshold,
        );
        assert_eq!(s1.fim_tokens_today, 199_500);
        assert!(!s1.warning_active);
        assert!(!s1.warning_triggered);

        // +800 tokens -> 200,300 >= 200K -> warning_triggered == true!
        let s2 = ledger.record_fim_usage(
            "meoai",
            &TokenUsage { input_tokens: 700, output_tokens: 100, ..Default::default() },
            day1,
            threshold,
        );
        assert_eq!(s2.fim_tokens_today, 200_300);
        assert!(s2.warning_active);
        assert!(s2.warning_triggered, "Must fire warning on crossing 200K tokens");
        assert_eq!(s2.warned_milestone, 200_000);

        // +4,700 tokens -> 205,000: NEVER hard-blocked, and does NOT spam warning on every keystroke!
        let s3 = ledger.record_fim_usage(
            "meoai",
            &TokenUsage { input_tokens: 4_500, output_tokens: 200, ..Default::default() },
            day1,
            threshold,
        );
        assert_eq!(s3.fim_tokens_today, 205_000);
        assert!(s3.warning_active);
        assert!(!s3.warning_triggered, "Must not re-spam warning between 200K and 400K");

        // +200,000 tokens -> 405,000 -> crosses 400K milestone -> warns once again!
        let s4 = ledger.record_fim_usage(
            "meoai",
            &TokenUsage { input_tokens: 199_000, output_tokens: 1_000, ..Default::default() },
            day1,
            threshold,
        );
        assert_eq!(s4.fim_tokens_today, 405_000);
        assert!(s4.warning_triggered, "Must warn cleanly on crossing 400K milestone");
        assert_eq!(s4.warned_milestone, 400_000);

        // Next UTC day -> resets cleanly to 0
        let day2 = day1 + chrono::Duration::days(1);
        let s5 = ledger.fim_status_today(day2, threshold);
        assert_eq!(s5.fim_tokens_today, 0);
        assert!(!s5.warning_active);
    }
}
