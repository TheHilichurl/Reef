use crate::vault::CredentialVault;
use crate::{
    BoxFuture, ChatRole, LlmError, LlmProvider, LlmRequest, LlmResponse, StreamDelta, ToolCall,
};
use futures_util::StreamExt;
use harness_core::config::ApiProviderEndpoint;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub struct GeminiApiProvider {
    config: ApiProviderEndpoint,
    http: reqwest::Client,
    vault: CredentialVault,
}

impl GeminiApiProvider {
    pub fn new(config: ApiProviderEndpoint, http: reqwest::Client) -> Self {
        Self {
            config,
            http,
            vault: CredentialVault::default_location(),
        }
    }

    pub fn build_payload(&self, req: &LlmRequest) -> Value {
        let mut system_parts: Vec<Value> = Vec::new();
        let mut contents: Vec<Value> = Vec::new();

        for m in &req.messages {
            match m.role {
                ChatRole::System => system_parts.push(json!({ "text": m.content })),
                ChatRole::User => {
                    let mut parts: Vec<Value> = Vec::new();
                    for img in &m.images {
                        parts.push(json!({
                            "inlineData": {
                                "mimeType": img.media_type,
                                "data": img.base64_data,
                            }
                        }));
                    }
                    if !m.content.is_empty() {
                        parts.push(json!({ "text": m.content }));
                    }
                    contents.push(json!({ "role": "user", "parts": parts }));
                }
                ChatRole::Tool => contents.push(json!({
                    "role": "user",
                    "parts": [{
                        "functionResponse": {
                            "name": m.tool_call_id.as_deref().unwrap_or("tool"),
                            "response": { "output": m.content }
                        }
                    }]
                })),
                ChatRole::Assistant => {
                    let mut parts = Vec::new();
                    if !m.content.is_empty() {
                        parts.push(json!({ "text": m.content }));
                    }
                    for tc in &m.tool_calls {
                        parts.push(json!({
                            "functionCall": {
                                "name": tc.name,
                                "args": tc.arguments
                            }
                        }));
                    }
                    contents.push(json!({ "role": "model", "parts": parts }));
                }
            }
        }

        let mut body = json!({ "contents": contents });
        if !system_parts.is_empty() {
            body["systemInstruction"] = json!({ "parts": system_parts });
        }
        if !req.tools.is_empty() {
            let decls: Vec<Value> = req
                .tools
                .iter()
                .map(|t| {
                    json!({
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.input_schema,
                    })
                })
                .collect();
            body["tools"] = json!([{ "functionDeclarations": decls }]);
        }
        let mut gen_cfg = json!({});
        if let Some(max_tokens) = req.max_tokens {
            gen_cfg["maxOutputTokens"] = json!(max_tokens);
        }
        if let Some(temp) = req.temperature {
            gen_cfg["temperature"] = json!(temp);
        }
        if let Some(effort) = req.reasoning_effort.as_deref() {
            let budget = match effort.trim().to_ascii_lowercase().as_str() {
                "off" | "none" | "disabled" => Some(0u32),
                "low" | "minimal" => Some(2048u32),
                "medium" | "med" => Some(8192u32),
                "high" => Some(16384u32),
                "max" | "xhigh" | "maximum" => Some(32768u32),
                _ => None,
            };
            if let Some(b) = budget {
                gen_cfg["thinkingConfig"] = json!({ "thinkingBudget": b });
            }
        }
        if !gen_cfg.as_object().map(|m| m.is_empty()).unwrap_or(true) {
            body["generationConfig"] = gen_cfg;
        }
        body
    }
}

impl LlmProvider for GeminiApiProvider {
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
                "{}/models/{}:streamGenerateContent?alt=sse&key={}",
                self.config.base_url.trim_end_matches('/'),
                request.model,
                api_key.expose()
            );
            let mut req_builder = self.http.post(&url).json(&self.build_payload(request));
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
            let mut line_buf = String::new();
            let mut call_seq = 0usize;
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
                    let Ok(ev) = serde_json::from_str::<Value>(data.trim()) else {
                        continue;
                    };
                    if let Some(u) = ev.get("usageMetadata") {
                        out.usage.input_tokens =
                            u.get("promptTokenCount").and_then(Value::as_u64).unwrap_or(0);
                        out.usage.cached_input_tokens = u
                            .get("cachedContentTokenCount")
                            .and_then(Value::as_u64)
                            .unwrap_or(0);
                        out.usage.output_tokens = u
                            .get("candidatesTokenCount")
                            .and_then(Value::as_u64)
                            .unwrap_or(0);
                        out.usage.reasoning_tokens = u
                            .get("thoughtsTokenCount")
                            .and_then(Value::as_u64)
                            .unwrap_or(0);
                    }
                    if let Some(cand) = ev.pointer("/candidates/0") {
                        if let Some(fr) = cand.get("finishReason").and_then(Value::as_str) {
                            out.finish_reason = fr.to_string();
                        }
                        if let Some(parts) = cand.pointer("/content/parts").and_then(Value::as_array)
                        {
                            for part in parts {
                                let is_thought =
                                    part.get("thought").and_then(Value::as_bool).unwrap_or(false);
                                if let Some(txt) = part.get("text").and_then(Value::as_str) {
                                    if is_thought {
                                        reasoning_acc.push_str(txt);
                                        if let Some(tx) = &stream_tx {
                                            let _ = tx.send(StreamDelta::ReasoningDelta {
                                                text: txt.to_string(),
                                            });
                                        }
                                    } else {
                                        out.content.push_str(txt);
                                        if let Some(tx) = &stream_tx {
                                            let _ = tx.send(StreamDelta::TextDelta {
                                                text: txt.to_string(),
                                            });
                                        }
                                    }
                                }
                                if let Some(fc) = part.get("functionCall") {
                                    call_seq += 1;
                                    let name = fc
                                        .get("name")
                                        .and_then(Value::as_str)
                                        .unwrap_or("")
                                        .to_string();
                                    let id = format!("gemini_call_{call_seq}");
                                    let arguments =
                                        fc.get("args").cloned().unwrap_or_else(|| json!({}));
                                    if let Some(tx) = &stream_tx {
                                        let _ = tx.send(StreamDelta::ToolCallStart {
                                            id: id.clone(),
                                            name: name.clone(),
                                        });
                                    }
                                    out.tool_calls.push(ToolCall {
                                        id,
                                        name,
                                        arguments,
                                    });
                                }
                            }
                        }
                    }
                }
            }

            if !reasoning_acc.is_empty() {
                out.reasoning = Some(reasoning_acc);
            }
            out.usage.estimated_cost_usd =
                super::estimate_token_cost(&self.config, &request.model, &out.usage);
            if let Some(tx) = &stream_tx {
                let _ = tx.send(StreamDelta::Usage(out.usage.clone()));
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
    fn gemini_payload_maps_effort_tiers_to_thinking_budget() {
        let prov = GeminiApiProvider::new(ApiProviderEndpoint::default(), reqwest::Client::new());
        let mk = |eff: Option<&str>| LlmRequest {
            model: "gemini-2.5-pro".into(),
            messages: vec![ChatMessage::user("hi")],
            tools: Vec::new(),
            max_tokens: Some(4096),
            temperature: None,
            reasoning_effort: eff.map(str::to_string),
            prompt_caching: false,
            session_id: None,
        };
        assert_eq!(
            prov.build_payload(&mk(Some("off")))["generationConfig"]["thinkingConfig"]["thinkingBudget"],
            0
        );
        assert_eq!(
            prov.build_payload(&mk(Some("low")))["generationConfig"]["thinkingConfig"]["thinkingBudget"],
            2048
        );
        assert_eq!(
            prov.build_payload(&mk(Some("max")))["generationConfig"]["thinkingConfig"]["thinkingBudget"],
            32768
        );
    }
}
