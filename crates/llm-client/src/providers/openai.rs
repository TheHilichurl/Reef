use crate::vault::CredentialVault;
use crate::{
    parse_tool_json_checked, BoxFuture, ChatRole, LlmError, LlmProvider, LlmRequest, LlmResponse,
    StreamDelta, ToolCall,
};
use futures_util::StreamExt;
use harness_core::config::{ApiProviderEndpoint, AuthScheme};
use harness_core::models::TokenUsage;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub struct OpenAiCompatProvider {
    config: ApiProviderEndpoint,
    http: reqwest::Client,
    vault: CredentialVault,
}

impl OpenAiCompatProvider {
    pub fn new(config: ApiProviderEndpoint, http: reqwest::Client) -> Self {
        Self {
            config,
            http,
            vault: CredentialVault::default_location(),
        }
    }

    pub fn with_vault(
        config: ApiProviderEndpoint,
        http: reqwest::Client,
        vault: CredentialVault,
    ) -> Self {
        Self {
            config,
            http,
            vault,
        }
    }

    pub fn build_payload(&self, req: &LlmRequest) -> Value {
        let messages: Vec<Value> = req
            .messages
            .iter()
            .map(|m| match m.role {
                ChatRole::Tool => json!({
                    "role": "tool",
                    "tool_call_id": m.tool_call_id.as_deref().unwrap_or(""),
                    "content": m.content,
                }),
                ChatRole::Assistant => {
                    let mut obj = serde_json::Map::new();
                    obj.insert("role".into(), json!("assistant"));
                    if m.tool_calls.is_empty() {
                        obj.insert("content".into(), json!(m.content));
                    } else {
                        obj.insert(
                            "content".into(),
                            if m.content.is_empty() {
                                Value::Null
                            } else {
                                json!(m.content)
                            },
                        );
                        let tcs: Vec<Value> = m
                            .tool_calls
                            .iter()
                            .map(|tc| {
                                json!({
                                    "id": tc.id,
                                    "type": "function",
                                    "function": {
                                        "name": tc.name,
                                        "arguments": tc.arguments.to_string(),
                                    }
                                })
                            })
                            .collect();
                        obj.insert("tool_calls".into(), json!(tcs));
                    }
                    // CRITICAL for DeepSeek & GLM multi-turn thinking + tool calling:
                    // Echo `reasoning_content` verbatim back in assistant turns.
                    if self.config.preserve_reasoning_content {
                        if let Some(rc) = m.reasoning.as_deref().filter(|s| !s.is_empty()) {
                            obj.insert("reasoning_content".into(), json!(rc));
                        }
                    }
                    Value::Object(obj)
                }
                ChatRole::User if !m.images.is_empty() => {
                    let mut parts: Vec<Value> = Vec::with_capacity(m.images.len() + 1);
                    if !m.content.is_empty() {
                        parts.push(json!({ "type": "text", "text": m.content }));
                    }
                    for img in &m.images {
                        parts.push(json!({
                            "type": "image_url",
                            "image_url": {
                                "url": format!("data:{};base64,{}", img.media_type, img.base64_data)
                            }
                        }));
                    }
                    json!({ "role": "user", "content": parts })
                }
                _ => json!({
                    "role": m.role,
                    "content": m.content,
                }),
            })
            .collect();

        let mut body = json!({
            "model": req.model,
            "messages": messages,
            "stream": true,
            "stream_options": { "include_usage": true },
        });
        if let Some(sid) = req.session_id.as_deref().filter(|s| !s.trim().is_empty()) {
            let sticky = format!("reef_session_{}", sid.trim());
            body["user"] = json!(sticky);
            body["prompt_cache_key"] = json!(sticky);
        }
        if let Some(max_tokens) = req.max_tokens {
            body["max_tokens"] = json!(max_tokens);
        }
        if let Some(temp) = req.temperature {
            body["temperature"] = json!(temp);
        }
        let effort_norm = req
            .reasoning_effort
            .as_deref()
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();
        let is_glm_or_ds = {
            let m = req.model.to_ascii_lowercase();
            m.contains("glm") || m.contains("deepseek")
        };
        match effort_norm.as_str() {
            "" | "default" | "auto" => {
                if let Some(clear_thinking) = self.config.glm_clear_thinking {
                    body["thinking"] = json!({
                        "type": "enabled",
                        "clear_thinking": clear_thinking,
                    });
                }
            }
            "off" | "none" | "disabled" => {
                body["reasoning_effort"] = json!("none");
                if is_glm_or_ds {
                    body["thinking"] = json!({ "type": "disabled" });
                }
            }
            "low" | "minimal" => {
                body["reasoning_effort"] = json!("low");
                if let Some(clear_thinking) = self.config.glm_clear_thinking {
                    body["thinking"] = json!({ "type": "enabled", "clear_thinking": clear_thinking });
                }
            }
            "medium" | "med" => {
                body["reasoning_effort"] = json!("medium");
                if let Some(clear_thinking) = self.config.glm_clear_thinking {
                    body["thinking"] = json!({ "type": "enabled", "clear_thinking": clear_thinking });
                }
            }
            "high" => {
                body["reasoning_effort"] = json!("high");
                if let Some(clear_thinking) = self.config.glm_clear_thinking {
                    body["thinking"] = json!({ "type": "enabled", "clear_thinking": clear_thinking });
                }
            }
            "max" | "xhigh" | "maximum" => {
                body["reasoning_effort"] = json!(if is_glm_or_ds { "high" } else { "xhigh" });
                if is_glm_or_ds {
                    body["thinking"] = json!({
                        "type": "enabled",
                        "clear_thinking": self.config.glm_clear_thinking.unwrap_or(false),
                    });
                }
            }
            other => {
                body["reasoning_effort"] = json!(other);
            }
        }
        if !req.tools.is_empty() {
            let tools: Vec<Value> = req
                .tools
                .iter()
                .map(|t| {
                    json!({
                        "type": "function",
                        "function": {
                            "name": t.name,
                            "description": t.description,
                            "parameters": t.input_schema,
                        }
                    })
                })
                .collect();
            body["tools"] = json!(tools);
        }
        body
    }

    fn estimate_cost(&self, model: &str, usage: &TokenUsage) -> f64 {
        super::estimate_token_cost(&self.config, model, usage)
    }
}

impl LlmProvider for OpenAiCompatProvider {
    fn endpoint_id(&self) -> &str {
        &self.config.id
    }

    fn complete<'a>(
        &'a self,
        request: &'a LlmRequest,
        stream_tx: Option<mpsc::UnboundedSender<StreamDelta>>,
        cancel: CancellationToken,
    ) -> BoxFuture<'a, Result<LlmResponse, LlmError>> {
        Box::pin(async move {
            let api_key = self
                .vault
                .resolve_endpoint_key(&self.config)
                .ok_or_else(|| LlmError::MissingApiKey {
                    endpoint_id: self.config.id.clone(),
                    env_var: self.config.api_key_env.clone(),
                })?;
            let url = format!(
                "{}/chat/completions",
                self.config.base_url.trim_end_matches('/')
            );
            let mut req_builder = self.http.post(&url).json(&self.build_payload(request));
            if let Some(sid) = request
                .session_id
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                req_builder = req_builder.header("x-session-id", sid.trim());
            }
            match self.config.auth_scheme {
                AuthScheme::Bearer => req_builder = req_builder.bearer_auth(api_key.expose()),
                AuthScheme::XApiKey => {
                    req_builder = req_builder.header("x-api-key", api_key.expose())
                }
                AuthScheme::QueryParam => req_builder = req_builder.bearer_auth(api_key.expose()),
            }
            for (k, v) in &self.config.extra_headers {
                req_builder = req_builder.header(k, v);
            }

            let header_timeout = crate::providers::header_timeout_duration();
            let resp = tokio::select! {
                _ = cancel.cancelled() => return Err(LlmError::Cancelled),
                r = tokio::time::timeout(header_timeout, req_builder.send()) => {
                    match r {
                        Ok(inner) => inner?,
                        Err(_) => return Err(LlmError::StreamStalled(format!(
                            "timed out ({}s) waiting for initial response headers",
                            header_timeout.as_secs()
                        ))),
                    }
                }
            };
            let status = resp.status();
            if !status.is_success() {
                let retry_after_secs = resp
                    .headers()
                    .get("retry-after")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.trim().parse::<u64>().ok());
                let body = tokio::select! {
                    biased;
                    _ = cancel.cancelled() => return Err(LlmError::Cancelled),
                    t = resp.text() => t.unwrap_or_default(),
                };
                return Err(LlmError::ApiStatus {
                    status: status.as_u16(),
                    body,
                    retry_after_secs,
                });
            }

            let mut out = LlmResponse::default();
            let mut reasoning_acc = String::new();
            let mut tc_acc: BTreeMap<usize, (String, String, String)> = BTreeMap::new();
            let mut line_buf = String::new();
            let mut bytes_stream = resp.bytes_stream();

            let idle_timeout = crate::providers::sse_idle_timeout_duration();
            loop {
                let next_chunk = tokio::select! {
                    _ = cancel.cancelled() => return Err(LlmError::Cancelled),
                    c = tokio::time::timeout(idle_timeout, bytes_stream.next()) => {
                        match c {
                            Ok(opt) => opt,
                            Err(_) => return Err(LlmError::StreamStalled(format!(
                                "SSE stream stalled for {}s without packets",
                                idle_timeout.as_secs()
                            ))),
                        }
                    }
                };
                let Some(chunk_res) = next_chunk else {
                    break;
                };
                let chunk = chunk_res?;
                line_buf.push_str(&String::from_utf8_lossy(&chunk));
                while let Some(nl) = line_buf.find('\n') {
                    let line = line_buf[..nl].trim().to_string();
                    line_buf.drain(..=nl);
                    let Some(data) = line.strip_prefix("data:") else {
                        continue;
                    };
                    let data = data.trim();
                    if data.is_empty() || data == "[DONE]" {
                        continue;
                    }
                    let Ok(ev) = serde_json::from_str::<Value>(data) else {
                        continue;
                    };
                    if let Some(u) = ev.get("usage") {
                        let cached_std = u
                            .pointer("/prompt_tokens_details/cached_tokens")
                            .and_then(Value::as_u64)
                            .unwrap_or(0);
                        let cached_ds = u
                            .get("prompt_cache_hit_tokens")
                            .and_then(Value::as_u64)
                            .unwrap_or(0);
                        let reasoning_toks = u
                            .pointer("/completion_tokens_details/reasoning_tokens")
                            .or_else(|| u.get("reasoning_tokens"))
                            .and_then(Value::as_u64)
                            .unwrap_or(0);
                        let mut usage = TokenUsage {
                            input_tokens: u.get("prompt_tokens").and_then(Value::as_u64).unwrap_or(0),
                            cached_input_tokens: cached_std.max(cached_ds),
                            cache_creation_input_tokens: 0,
                            output_tokens: u
                                .get("completion_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0),
                            reasoning_tokens: reasoning_toks,
                            estimated_cost_usd: 0.0,
                        };
                        usage.estimated_cost_usd = self.estimate_cost(&request.model, &usage);
                        out.usage = usage.clone();
                        if let Some(tx) = &stream_tx {
                            let _ = tx.send(StreamDelta::Usage(usage));
                        }
                    }
                    if let Some(choice) = ev.pointer("/choices/0") {
                        if let Some(fr) = choice.get("finish_reason").and_then(Value::as_str) {
                            out.finish_reason = fr.to_string();
                        }
                        if let Some(delta) = choice.get("delta") {
                            if let Some(r) = delta
                                .get("reasoning_content")
                                .or_else(|| delta.get("reasoning"))
                                .and_then(Value::as_str)
                            {
                                reasoning_acc.push_str(r);
                                if let Some(tx) = &stream_tx {
                                    let _ = tx.send(StreamDelta::ReasoningDelta {
                                        text: r.to_string(),
                                    });
                                }
                            }
                            if let Some(txt) = delta.get("content").and_then(Value::as_str) {
                                out.content.push_str(txt);
                                if let Some(tx) = &stream_tx {
                                    let _ = tx.send(StreamDelta::TextDelta {
                                        text: txt.to_string(),
                                    });
                                }
                            }
                            if let Some(tcs) = delta.get("tool_calls").and_then(Value::as_array) {
                                for tc in tcs {
                                    let idx = tc.get("index").and_then(Value::as_u64).unwrap_or(0)
                                        as usize;
                                    let entry = tc_acc.entry(idx).or_default();
                                    if let Some(id) = tc.get("id").and_then(Value::as_str) {
                                        entry.0 = id.to_string();
                                    }
                                    if let Some(name) =
                                        tc.pointer("/function/name").and_then(Value::as_str)
                                    {
                                        entry.1.push_str(name);
                                        if let Some(tx) = &stream_tx {
                                            let _ = tx.send(StreamDelta::ToolCallStart {
                                                id: entry.0.clone(),
                                                name: entry.1.clone(),
                                            });
                                        }
                                    }
                                    if let Some(args) =
                                        tc.pointer("/function/arguments").and_then(Value::as_str)
                                    {
                                        entry.2.push_str(args);
                                        if let Some(tx) = &stream_tx {
                                            let _ = tx.send(StreamDelta::ToolCallArgsDelta {
                                                id: entry.0.clone(),
                                                delta: args.to_string(),
                                            });
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if !reasoning_acc.is_empty() {
                out.reasoning = Some(reasoning_acc);
            }
            for (_, (id, name, args_raw)) in tc_acc {
                let (arguments, _) = parse_tool_json_checked(&args_raw);
                out.tool_calls.push(ToolCall {
                    id,
                    name,
                    arguments,
                });
            }
            if let Some(tx) = &stream_tx {
                let _ = tx.send(StreamDelta::Done {
                    finish_reason: out.finish_reason.clone(),
                });
            }
            Ok(out)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ChatMessage;

    #[test]
    fn openai_payload_preserves_deepseek_and_glm_reasoning_content_and_clear_thinking() {
        let cfg = ApiProviderEndpoint {
            preserve_reasoning_content: true,
            glm_clear_thinking: Some(false),
            ..Default::default()
        };
        let provider = OpenAiCompatProvider::new(cfg, reqwest::Client::new());

        let req = LlmRequest {
            model: "z-ai/glm-5.3-flash".into(),
            messages: vec![
                ChatMessage::system("sys"),
                ChatMessage::user("check"),
                ChatMessage {
                    role: ChatRole::Assistant,
                    content: String::new(),
                    reasoning: Some("I should inspect hello.txt first.".into()),
                    reasoning_signature: None,
                    tool_calls: vec![ToolCall {
                        id: "c1".into(),
                        name: "read_file".into(),
                        arguments: json!({"path": "hello.txt"}),
                    }],
                    tool_call_id: None,
                    images: Vec::new(),
                    cache_breakpoint: false,
                },
                ChatMessage::tool_result("c1", "contents"),
            ],
            tools: Vec::new(),
            max_tokens: Some(128),
            temperature: None,
            reasoning_effort: None,
            prompt_caching: true,
            session_id: Some("sess_openai_1".into()),
        };
        let payload = provider.build_payload(&req);
        assert_eq!(payload["user"], "reef_session_sess_openai_1");
        assert_eq!(payload["prompt_cache_key"], "reef_session_sess_openai_1");
        assert_eq!(
            payload["messages"][2]["reasoning_content"],
            "I should inspect hello.txt first."
        );
        assert_eq!(payload["thinking"]["clear_thinking"], false);
    }
}
