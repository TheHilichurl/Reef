//! Reef Background Scheduler supporting one-shot timers, file watchers, and standard 5-field
//! cron expressions persisted to `agent-workspace/schedules.json`.

use chrono::{DateTime, Datelike, Timelike, Utc};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScheduledTask {
    pub id: String,
    pub name: String,
    pub prompt: String,
    #[serde(default)]
    pub cron: Option<String>,
    #[serde(default)]
    pub run_at: Option<DateTime<Utc>>,
    /// Optional relative or absolute path watched for modification triggers (File Watcher schedule).
    #[serde(default)]
    pub watch_path: Option<String>,
    #[serde(default)]
    pub last_mtime_unix: Option<i64>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub max_iterations: Option<u32>,
    #[serde(default)]
    pub run_count: u32,
    #[serde(default)]
    pub last_run_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct ScheduleStore {
    tasks: Vec<ScheduledTask>,
}

/// Evaluates a standard 5-field cron expression (`min hour dom month dow`) against `dt` (UTC).
/// Supports `*`, `*/step`, `N`, `A-B`, and comma-separated lists.
pub fn cron_matches(expr: &str, dt: DateTime<Utc>) -> Result<bool, String> {
    let fields: Vec<&str> = expr.split_whitespace().collect();
    if fields.len() != 5 {
        return Err(format!(
            "cron expression must have exactly 5 fields, got {}",
            fields.len()
        ));
    }
    let vals = [
        dt.minute(),
        dt.hour(),
        dt.day(),
        dt.month(),
        dt.weekday().num_days_from_sunday(),
    ];
    for (field, &val) in fields.iter().zip(vals.iter()) {
        if !cron_field_matches(field, val)? {
            return Ok(false);
        }
    }
    Ok(true)
}

fn cron_field_matches(field: &str, val: u32) -> Result<bool, String> {
    for part in field.split(',') {
        let p = part.trim();
        if p == "*" {
            return Ok(true);
        }
        if let Some(step_str) = p.strip_prefix("*/") {
            let step: u32 = step_str
                .parse()
                .map_err(|_| format!("invalid cron step '{p}'"))?;
            if step == 0 {
                return Err("cron step cannot be 0".into());
            }
            if val.is_multiple_of(step) {
                return Ok(true);
            }
            continue;
        }
        if let Some((a, b)) = p.split_once('-') {
            let start: u32 = a.parse().map_err(|_| format!("invalid cron range '{p}'"))?;
            let end: u32 = b.parse().map_err(|_| format!("invalid cron range '{p}'"))?;
            if val >= start && val <= end {
                return Ok(true);
            }
            continue;
        }
        let exact: u32 = p
            .parse()
            .map_err(|_| format!("invalid cron value '{p}'"))?;
        if val == exact {
            return Ok(true);
        }
    }
    Ok(false)
}

pub struct SchedulerRegistry {
    path: PathBuf,
}

impl SchedulerRegistry {
    pub fn for_workspace(workspace_root: &Path) -> Self {
        Self {
            path: workspace_root
                .join("agent-workspace")
                .join("schedules.json"),
        }
    }

    pub fn list(&self) -> Vec<ScheduledTask> {
        std::fs::read_to_string(&self.path)
            .ok()
            .and_then(|s| serde_json::from_str::<ScheduleStore>(&s).ok())
            .map(|st| st.tasks)
            .unwrap_or_default()
    }

    pub fn add_cron(
        &self,
        name: impl Into<String>,
        cron_expr: impl Into<String>,
        prompt: impl Into<String>,
        max_iterations: Option<u32>,
    ) -> Result<ScheduledTask, String> {
        let expr = cron_expr.into();
        let _ = cron_matches(&expr, Utc::now())?;
        let task = ScheduledTask {
            id: format!("sched_{}", ulid::Ulid::new()),
            name: name.into(),
            prompt: prompt.into(),
            cron: Some(expr),
            run_at: None,
            watch_path: None,
            last_mtime_unix: None,
            enabled: true,
            max_iterations,
            run_count: 0,
            last_run_at: None,
            created_at: Utc::now(),
        };
        let mut tasks = self.list();
        tasks.push(task.clone());
        self.save(&tasks)?;
        Ok(task)
    }

    pub fn add_once(
        &self,
        name: impl Into<String>,
        delay_secs: i64,
        prompt: impl Into<String>,
    ) -> Result<ScheduledTask, String> {
        let now = Utc::now();
        let task = ScheduledTask {
            id: format!("sched_{}", ulid::Ulid::new()),
            name: name.into(),
            prompt: prompt.into(),
            cron: None,
            run_at: Some(now + chrono::Duration::seconds(delay_secs.max(1))),
            watch_path: None,
            last_mtime_unix: None,
            enabled: true,
            max_iterations: Some(1),
            run_count: 0,
            last_run_at: None,
            created_at: now,
        };
        let mut tasks = self.list();
        tasks.push(task.clone());
        self.save(&tasks)?;
        Ok(task)
    }

    pub fn add_file_watch(
        &self,
        name: impl Into<String>,
        watch_path: impl Into<String>,
        prompt: impl Into<String>,
        max_iterations: Option<u32>,
    ) -> Result<ScheduledTask, String> {
        let wp = watch_path.into();
        let initial_mtime = path_mtime_unix(Path::new(&wp));
        let task = ScheduledTask {
            id: format!("sched_{}", ulid::Ulid::new()),
            name: name.into(),
            prompt: prompt.into(),
            cron: None,
            run_at: None,
            watch_path: Some(wp),
            last_mtime_unix: initial_mtime,
            enabled: true,
            max_iterations,
            run_count: 0,
            last_run_at: None,
            created_at: Utc::now(),
        };
        let mut tasks = self.list();
        tasks.push(task.clone());
        self.save(&tasks)?;
        Ok(task)
    }

    pub fn remove(&self, id: &str) -> Result<bool, String> {
        let mut tasks = self.list();
        let before = tasks.len();
        tasks.retain(|t| t.id != id);
        let removed = tasks.len() != before;
        if removed {
            self.save(&tasks)?;
        }
        Ok(removed)
    }

    pub fn poll_due(&self, now: DateTime<Utc>) -> Result<Vec<ScheduledTask>, String> {
        let mut tasks = self.list();
        let mut due = Vec::new();
        let mut dirty = false;

        for t in &mut tasks {
            if !t.enabled {
                continue;
            }
            if let Some(max_i) = t.max_iterations {
                if t.run_count >= max_i {
                    t.enabled = false;
                    dirty = true;
                    continue;
                }
            }
            let is_due = if let Some(wp) = &t.watch_path {
                let p = Path::new(wp);
                let resolved = if p.is_absolute() {
                    p.to_path_buf()
                } else {
                    self.path
                        .parent()
                        .and_then(|d| d.parent())
                        .map(|ws| ws.join(p))
                        .unwrap_or_else(|| p.to_path_buf())
                };
                if let Some(cur_mtime) = path_mtime_unix(&resolved) {
                    if t.last_mtime_unix != Some(cur_mtime) {
                        t.last_mtime_unix = Some(cur_mtime);
                        dirty = true;
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            } else if let Some(run_at) = t.run_at {
                now >= run_at && t.run_count == 0
            } else if let Some(expr) = &t.cron {
                let already_this_minute = t
                    .last_run_at
                    .map(|prev| {
                        prev.year() == now.year()
                            && prev.ordinal() == now.ordinal()
                            && prev.hour() == now.hour()
                            && prev.minute() == now.minute()
                    })
                    .unwrap_or(false);
                !already_this_minute && cron_matches(expr, now).unwrap_or(false)
            } else {
                false
            };

            if is_due {
                t.run_count += 1;
                t.last_run_at = Some(now);
                if let Some(max_i) = t.max_iterations {
                    if t.run_count >= max_i {
                        t.enabled = false;
                    }
                }
                due.push(t.clone());
                dirty = true;
            }
        }

        if dirty {
            self.save(&tasks)?;
        }
        Ok(due)
    }

    fn save(&self, tasks: &[ScheduledTask]) -> Result<(), String> {
        if let Some(p) = self.path.parent() {
            std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        let data = serde_json::to_vec_pretty(&ScheduleStore {
            tasks: tasks.to_vec(),
        })
        .map_err(|e| e.to_string())?;
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, data).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &self.path).map_err(|e| e.to_string())?;
        Ok(())
    }
}

fn path_mtime_unix(path: &Path) -> Option<i64> {
    let md = std::fs::metadata(path).ok()?;
    let modified = md.modified().ok()?;
    let dur = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(dur.as_millis() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn cron_matcher_and_registry_poll_due_work() {
        let dt = Utc.with_ymd_and_hms(2026, 12, 29, 8, 15, 0).unwrap();
        assert!(cron_matches("*/15 8 * * *", dt).unwrap());
        assert!(!cron_matches("*/10 8 * * *", dt).unwrap());
        assert!(cron_matches("15 8-10 * * *", dt).unwrap());

        let tmp = tempfile::tempdir().unwrap();
        let reg = SchedulerRegistry::for_workspace(tmp.path());
        let job = reg
            .add_cron("morning-audit", "*/15 8 * * *", "Check health", Some(2))
            .unwrap();
        assert_eq!(reg.list().len(), 1);
        let due1 = reg.poll_due(dt).unwrap();
        assert_eq!(due1.len(), 1);
        assert_eq!(due1[0].id, job.id);
        // Same minute does not fire twice
        assert!(reg.poll_due(dt).unwrap().is_empty());
    }
}
