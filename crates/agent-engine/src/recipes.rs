//! Parameterized YAML/JSON Recipes adapted from `block/goose` (Apache-2.0)
//! for repeatable Coding, PC Automation, Document Processing, and System Ops workflows.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum RecipeError {
    #[error("recipe I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("recipe YAML parse error: {0}")]
    Yaml(#[from] serde_yaml::Error),
    #[error("recipe JSON parse error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("missing required recipe parameter: {0}")]
    MissingParam(String),
    #[error("invalid recipe: {0}")]
    Invalid(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecipeParam {
    pub key: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub default: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecipeSpec {
    #[serde(default = "default_version")]
    pub version: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub max_turns: Option<u32>,
    #[serde(default)]
    pub read_files: Vec<String>,
    #[serde(default)]
    pub write_files: Vec<String>,
    #[serde(default)]
    pub verify_cmd: Option<String>,
    #[serde(default)]
    pub instructions: Option<String>,
    pub prompt: String,
    #[serde(default)]
    pub parameters: Vec<RecipeParam>,
}

fn default_version() -> String {
    "1.0.0".to_string()
}

impl RecipeSpec {
    pub fn load(path: impl AsRef<Path>) -> Result<Self, RecipeError> {
        let p = path.as_ref();
        let raw = std::fs::read_to_string(p)?;
        let ext = p
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let spec: RecipeSpec = if ext == "json" {
            serde_json::from_str(&raw)?
        } else {
            serde_yaml::from_str(&raw)?
        };
        if spec.title.trim().is_empty() || spec.prompt.trim().is_empty() {
            return Err(RecipeError::Invalid(
                "recipe requires non-empty title and prompt".into(),
            ));
        }
        Ok(spec)
    }

    pub fn render_prompt(&self, values: &BTreeMap<String, String>) -> Result<String, RecipeError> {
        let mut resolved = BTreeMap::new();
        for p in &self.parameters {
            if let Some(v) = values.get(&p.key) {
                resolved.insert(p.key.clone(), v.clone());
            } else if let Some(def) = &p.default {
                resolved.insert(p.key.clone(), def.clone());
            } else if p.required {
                return Err(RecipeError::MissingParam(p.key.clone()));
            }
        }
        for (k, v) in values {
            resolved.entry(k.clone()).or_insert_with(|| v.clone());
        }

        let mut out = self.prompt.clone();
        for (k, v) in &resolved {
            out = out.replace(&format!("{{{{{k}}}}}"), v);
        }
        Ok(out)
    }
}

pub fn discover_recipes(workspace_root: &Path) -> Vec<(PathBuf, RecipeSpec)> {
    let mut found = Vec::new();
    for rel in ["recipes", "agent-workspace/recipes"] {
        let dir = workspace_root.join(rel);
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            let ext = p
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if matches!(ext.as_str(), "yaml" | "yml" | "json") {
                if let Ok(spec) = RecipeSpec::load(&p) {
                    found.push((p, spec));
                }
            }
        }
    }
    found.sort_by(|a, b| a.1.title.cmp(&b.1.title));
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_and_interpolates_yaml_recipe() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("audit.yaml");
        std::fs::write(
            &p,
            r#"
title: Daily PC & Repo Audit
description: Checks ports, disk, and git status
mode: pc_ops
parameters:
  - key: target_dir
    required: true
  - key: report_name
    default: daily_report.md
prompt: "Inspect {{target_dir}} and write {{report_name}}"
"#,
        )
        .unwrap();

        let spec = RecipeSpec::load(&p).unwrap();
        let mut vals = BTreeMap::new();
        vals.insert("target_dir".into(), "src/".into());
        let rendered = spec.render_prompt(&vals).unwrap();
        assert_eq!(rendered, "Inspect src/ and write daily_report.md");
    }
}
