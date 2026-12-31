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

pub struct AnthropicProvider {
    config: ApiProviderEndpoint,
    http: reqwest::Client,
    vault: CredentialVault,
}

impl AnthropicProvider {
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
        let mut system_blocks: Vec<Value> = Vec::new();
        let mut messages: Vec<Value> = Vec::new();

        for m in &req.messages {
            match m.role {
                ChatRole::System => {
                    system_blocks.push(json!({ "type": "text", "text": m.content }));
                }
                ChatRole::Tool => {
                    let result_blk = json!({
                        "type": "tool_result",
                        "tool_use_id": m.tool_call_id.as_deref().unwrap_or(""),
                        "content": m.content,
                    });
                    // Merge adjacent tool_result blocks into a single Anthropic user message
                    let merged = if let Some(last) = messages.last_mut() {
                        if last.get("role").and_then(Value::as_str) == Some("user") {
                            if let Some(arr) = last.get_mut("content").and_then(Value::as_array_mut)
                            {
                                if arr
                                    .first()
                                    .and_then(|v| v.get("type"))
                                    .and_then(Value::as_str)
                                    == Some("tool_result")
                                {
                                    arr.push(result_blk.clone());
                                    true
                                } else {
                                    false
                                }
                            } else {
                                false
                            }
                        } else {
                            false
                        }
                    } else {
                        false
                    };
                    if !merged {
                        messages.push(json!({
                            "role": "user",
                            "content": [result_blk]
                        }));
                    }
                }
                ChatRole::Assistant => {
                    let mut blocks = Vec::new();
                    if self.config.preserve_reasoning_content {
                        if let Some(thinking) = m.reasoning.as_deref().filter(|s| !s.is_empty()) {
                            let mut t_blk = json!({
                                "type": "thinking",
                                "thinking": thinking,
                            });
                            if let Some(sig) =
                                m.reasoning_signature.as_deref().filter(|s| !s.is_empty())
                            {
                                t_blk["signature"] = json!(sig);
                            }
                            blocks.push(t_blk);
                        }
                    }
                    if !m.content.is_empty() {
                        blocks.push(json!({ "type": "text", "text": m.content }));
                    }
                    for tc in &m.tool_calls {
                        blocks.push(json!({
                            "type": "tool_use",
                            "id": tc.id,
                            "name": tc.name,
                            "input": tc.arguments,
                        }));
                    }
                    if blocks.is_empty() {
                        blocks.push(json!({ "type": "text", "text": "" }));
                    }
                    messages.push(json!({ "role": "assistant", "content": blocks }));
                }
                ChatRole::User => {
                    let mut blocks: Vec<Value> = Vec::new();
                    for img in &m.images {
                        blocks.push(json!({
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": img.media_type,
                                "data": img.base64_data,
                            }
                        }));
                    }
                    if !m.content.is_empty() || blocks.is_empty() {
                        blocks.push(json!({ "type": "text", "text": m.content }));
                    }
                    // If this user message (e.g. tool-attached screenshot) immediately follows
                    // an Anthropic `user` message containing `tool_result` blocks, merge into
                    // the SAME `user` message so Anthropic alternation & KV cache prefix stay 100% valid!
                    let merged_into_prev = if let Some(last) = messages.last_mut() {
                        if last.get("role").and_then(Value::as_str) == Some("user") {
                            if let Some(arr) = last.get_mut("content").and_then(Value::as_array_mut) {
                                arr.extend(blocks.clone());
                                true
                            } else if let Some(prev_s) = last.get("content").and_then(Value::as_str).map(str::to_string) {
                                let mut combined = vec![json!({ "type": "text", "text": prev_s })];
                                combined.extend(blocks.clone());
                                last["content"] = json!(combined);
                                true
                            } else {
                                false
                            }
                        } else {
                            false
                        }
                    } else {
                        false
                    };
                    if !merged_into_prev {
                        if !m.images.is_empty() || req.prompt_caching {
                            messages.push(json!({ "role": "user", "content": blocks }));
                        } else {
                            messages.push(json!({ "role": "user", "content": m.content }));
                        }
                    }
                }
            }
        }

        // Put exactly ONE cache_control breakpoint on the final system block (covering Layer 0
        // Global Static Rules + Layer 1 Workspace Stable Context) so total breakpoints never
        // exceed Anthropic's 4-breakpoint cap: tools(1) + system(1) + rolling 2 user turns(2) = 4!
        if req.prompt_caching {
            if let Some(last_sys) = system_blocks.last_mut() {
                last_sys["cache_control"] = json!({ "type": "ephemeral" });
            }
        }

        // Place rolling cache breakpoints on up to the 2 latest user/tool_result turns
        // (alongside system & tools = at most 4 Anthropic cache breakpoints) so multi-turn
        // tool loops hit prefix cache incrementally even across image/tool boundaries!
        if req.prompt_caching {
            let mut marked = 0usize;
            for msg in messages.iter_mut().rev() {
                if msg.get("role").and_then(Value::as_str) != Some("user") {
                    continue;
                }
                if let Some(arr) = msg.get_mut("content").and_then(Value::as_array_mut) {
                    if let Some(last_blk) = arr.last_mut() {
                        last_blk["cache_control"] = json!({ "type": "ephemeral" });
                        marked += 1;
                    }
                } else if let Some(s) = msg.get("content").and_then(Value::as_str) {
                    let owned = s.to_string();
                    msg["content"] = json!([{
                        "type": "text",
                        "text": owned,
                        "cache_control": { "type": "ephemeral" }
                    }]);
                    marked += 1;
                }
                if marked >= 2 {
                    break;
                }
            }
        }

        let effort_norm = req
            .reasoning_effort
            .as_deref()
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();

        let (thinking_cfg, min_max_tokens, omit_temp) = match effort_norm.as_str() {
            "off" | "none" | "disabled" => (Some(json!({ "type": "disabled" })), 0u32, false),
            "low" | "minimal" => (
                Some(json!({ "type": "enabled", "budget_tokens": 1024 })),
                12288u32,
                true,
            ),
            "medium" | "med" => (
                Some(json!({ "type": "enabled", "budget_tokens": 3072 })),
                14336u32,
                true,
            ),
            "high" => (
                Some(json!({ "type": "enabled", "budget_tokens": 6144 })),
                16384u32,
                true,
            ),
            "max" | "xhigh" | "maximum" => (
                Some(json!({ "type": "enabled", "budget_tokens": 16384 })),
                24576u32,
                true,
            ),
            _ => (None, 0u32, false),
        };

        let model_cap = self.config.effective_max_output_tokens(&req.model).max(8192);
        let max_tokens = req
            .max_tokens
            .unwrap_or(8192)
            .max(min_max_tokens)
            .min(model_cap);

        let mut body = json!({
            "model": req.model,
            "max_tokens": max_tokens,
            "messages": messages,
            "stream": true,
        });
        if let Some(sid) = req.session_id.as_deref().filter(|s| !s.trim().is_empty()) {
            // Sticky-session user_id metadata used by Claude Code & Anthropic-compat gateways (MeoAI)
            // to pin all turns of a conversation onto the same KV-cache upstream worker.
            body["metadata"] = json!({
                "user_id": format!("reef_session_{}", sid.trim())
            });
        }
        if let Some(thinking) = thinking_cfg {
            // Ensure Anthropic invariant: when enabled, budget_tokens must be strictly < max_tokens
            let mut t = thinking;
            if let Some(b) = t.get("budget_tokens").and_then(Value::as_u64) {
                if b as u32 >= max_tokens {
                    t["budget_tokens"] = json!(max_tokens.saturating_sub(1024).max(1024));
                }
            }
            body["thinking"] = t;
        }
        if !omit_temp {
            if let Some(temp) = req.temperature {
                body["temperature"] = json!(temp);
            }
        }
        if !system_blocks.is_empty() {
            body["system"] = json!(system_blocks);
        }
        if !req.tools.is_empty() {
            let mut tools: Vec<Value> = req
                .tools
                .iter()
                .map(|t| {
                    json!({
                        "name": t.name,
                        "description": t.description,
                        "input_schema": t.input_schema,
                    })
                })
                .collect();
            if req.prompt_caching {
                if let Some(last) = tools.last_mut() {
                    last["cache_control"] = json!({ "type": "ephemeral" });
                }
            }
            body["tools"] = json!(tools);
        }
        body
    }

    fn estimate_cost(&self, model: &str, usage: &TokenUsage) -> f64 {
        super::estimate_token_cost(&self.config, model, usage)
    }
}

impl LlmProvider for AnthropicProvider {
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
            let url = format!("{}/messages", self.config.base_url.trim_end_matches('/'));
            let mut req_builder = self
                .http
                .post(&url)
                .header("anthropic-version", "2023-06-01")
                .json(&self.build_payload(request));
            if let Some(sid) = request
                .session_id
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                req_builder = req_builder.header("x-session-id", sid.trim());
            }
            match self.config.auth_scheme {
                AuthScheme::Bearer => req_builder = req_builder.bearer_auth(api_key.expose()),
                AuthScheme::XApiKey | AuthScheme::QueryParam => {
                    req_builder = req_builder.header("x-api-key", api_key.expose())
                }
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
            let mut signature_acc = String::new();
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
                    let Ok(ev) = serde_json::from_str::<Value>(data.trim()) else {
                        continue;
                    };
                    match ev.get("type").and_then(Value::as_str).unwrap_or("") {
                        "message_start" => {
                            if let Some(u) = ev.pointer("/message/usage") {
                                let raw_in =
                                    u.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
                                let cache_read = u
                                    .get("cache_read_input_tokens")
                                    .and_then(Value::as_u64)
                                    .unwrap_or(0);
                                let cache_create = u
                                    .get("cache_creation_input_tokens")
                                    .and_then(Value::as_u64)
                                    .unwrap_or(0);
                                // Normalize total prompt tokens so Anthropic matches OpenAI accounting
                                out.usage.input_tokens = raw_in
                                    .saturating_add(cache_read)
                                    .saturating_add(cache_create);
                                out.usage.cached_input_tokens = cache_read;
                                out.usage.cache_creation_input_tokens = cache_create;
                            }
                        }
                        "content_block_start" => {
                            let idx = ev.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                            if ev.pointer("/content_block/type").and_then(Value::as_str)
                                == Some("tool_use")
                            {
                                let id = ev
                                    .pointer("/content_block/id")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_string();
                                let name = ev
                                    .pointer("/content_block/name")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_string();
                                tc_acc.insert(idx, (id.clone(), name.clone(), String::new()));
                                if let Some(tx) = &stream_tx {
                                    let _ = tx.send(StreamDelta::ToolCallStart { id, name });
                                }
                            }
                        }
                        "content_block_delta" => {
                            let idx = ev.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                            let dtype =
                                ev.pointer("/delta/type").and_then(Value::as_str).unwrap_or("");
                            match dtype {
                                "text_delta" => {
                                    if let Some(t) = ev.pointer("/delta/text").and_then(Value::as_str)
                                    {
                                        out.content.push_str(t);
                                        if let Some(tx) = &stream_tx {
                                            let _ = tx.send(StreamDelta::TextDelta {
                                                text: t.to_string(),
                                            });
                                        }
                                    }
                                }
                                "thinking_delta" => {
                                    if let Some(t) =
                                        ev.pointer("/delta/thinking").and_then(Value::as_str)
                                    {
                                        reasoning_acc.push_str(t);
                                        if let Some(tx) = &stream_tx {
                                            let _ = tx.send(StreamDelta::ReasoningDelta {
                                                text: t.to_string(),
                                            });
                                        }
                                    }
                                }
                                "signature_delta" => {
                                    if let Some(sig) =
                                        ev.pointer("/delta/signature").and_then(Value::as_str)
                                    {
                                        signature_acc.push_str(sig);
                                    }
                                }
                                "input_json_delta" => {
                                    if let Some(part) =
                                        ev.pointer("/delta/partial_json").and_then(Value::as_str)
                                    {
                                        if let Some(entry) = tc_acc.get_mut(&idx) {
                                            entry.2.push_str(part);
                                            if let Some(tx) = &stream_tx {
                                                let _ = tx.send(StreamDelta::ToolCallArgsDelta {
                                                    id: entry.0.clone(),
                                                    delta: part.to_string(),
                                                });
                                            }
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                        "message_delta" => {
                            if let Some(sr) =
                                ev.pointer("/delta/stop_reason").and_then(Value::as_str)
                            {
                                out.finish_reason = sr.to_string();
                            }
                            if let Some(u) = ev.get("usage") {
                                if let Some(o) = u.get("output_tokens").and_then(Value::as_u64) {
                                    out.usage.output_tokens = o;
                                }
                                let raw_in = u.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
                                let cr = u.get("cache_read_input_tokens").and_then(Value::as_u64).unwrap_or(0);
                                let cc = u.get("cache_creation_input_tokens").and_then(Value::as_u64).unwrap_or(0);
                                let delta_total_in = raw_in.saturating_add(cr).saturating_add(cc);
                                if delta_total_in > out.usage.input_tokens {
                                    out.usage.input_tokens = delta_total_in;
                                }
                                if cr > out.usage.cached_input_tokens {
                                    out.usage.cached_input_tokens = cr;
                                }
                                if cc > out.usage.cache_creation_input_tokens {
                                    out.usage.cache_creation_input_tokens = cc;
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }

            if !reasoning_acc.is_empty() {
                out.reasoning = Some(reasoning_acc);
            }
            if !signature_acc.is_empty() {
                out.reasoning_signature = Some(signature_acc);
            }
            for (_, (id, name, args_raw)) in tc_acc {
                let (arguments, _) = parse_tool_json_checked(&args_raw);
                out.tool_calls.push(ToolCall {
                    id,
                    name,
                    arguments,
                });
            }
            out.usage.estimated_cost_usd = self.estimate_cost(&request.model, &out.usage);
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
    fn anthropic_payload_maps_all_effort_tiers_and_respects_budget_invariant() {
        let ep = ApiProviderEndpoint {
            id: "meoai".into(),
            max_output_tokens: 64_000,
            ..Default::default()
        };
        let prov = AnthropicProvider::new(ep, reqwest::Client::new());

        let base_req = |effort: Option<&str>| LlmRequest {
            model: "deepseek/deepseek-v4.1-flash-1214".into(),
            messages: vec![ChatMessage::user("hi")],
            tools: Vec::new(),
            max_tokens: Some(4096),
            temperature: Some(0.2),
            reasoning_effort: effort.map(str::to_string),
            prompt_caching: true,
            session_id: Some("sess_test_1".into()),
        };

        // default -> no thinking key, temperature preserved
        let p_def = prov.build_payload(&base_req(None));
        assert!(p_def.get("thinking").is_none());
        assert!(p_def.get("temperature").is_some());

        // off -> thinking disabled
        let p_off = prov.build_payload(&base_req(Some("off")));
        assert_eq!(p_off["thinking"]["type"], "disabled");

        // low -> budget 1024, max_tokens bumped > 1024, temperature omitted
        let p_low = prov.build_payload(&base_req(Some("low")));
        assert_eq!(p_low["thinking"]["type"], "enabled");
        assert_eq!(p_low["thinking"]["budget_tokens"], 1024);
        assert!(p_low["max_tokens"].as_u64().unwrap() > 1024);
        assert!(p_low.get("temperature").is_none());

        // max -> budget 16384, max_tokens > 16384
        let p_max = prov.build_payload(&base_req(Some("max")));
        assert_eq!(p_max["thinking"]["budget_tokens"], 16384);
        assert!(p_max["max_tokens"].as_u64().unwrap() > 16384);
        assert_eq!(p_max["metadata"]["user_id"], "reef_session_sess_test_1");

        // Multi-turn dual rolling cache breakpoints on last 2 user/tool_result turns
        let multi_req = LlmRequest {
            model: "deepseek/deepseek-v4.1-flash-1017-jb".into(),
            messages: vec![
                ChatMessage::system("sys"),
                ChatMessage::user("u1"),
                ChatMessage {
                    role: ChatRole::Assistant,
                    content: "ok".into(),
                    reasoning: None,
                    reasoning_signature: None,
                    tool_calls: Vec::new(),
                    tool_call_id: None,
                    images: Vec::new(),
                    cache_breakpoint: false,
                },
                ChatMessage::user("u2"),
            ],
            tools: Vec::new(),
            max_tokens: Some(1024),
            temperature: None,
            reasoning_effort: None,
            prompt_caching: true,
            session_id: Some("sess_sticky_9".into()),
        };
        let pm = prov.build_payload(&multi_req);
        assert_eq!(pm["metadata"]["user_id"], "reef_session_sess_sticky_9");
        assert_eq!(pm["messages"][0]["content"][0]["cache_control"]["type"], "ephemeral");
        assert_eq!(pm["messages"][2]["content"][0]["cache_control"]["type"], "ephemeral");

        // Adjacent Tool + User(images) must merge into ONE Anthropic user message, and
        // 2-layer system blocks must place cache_control only on the final system block!
        let merge_req = LlmRequest {
            model: "deepseek/deepseek-v4.1-flash-1214".into(),
            messages: vec![
                ChatMessage::system("layer0 global"),
                ChatMessage::system("layer1 workspace"),
                ChatMessage::user("capture screen"),
                ChatMessage {
                    role: ChatRole::Assistant,
                    content: String::new(),
                    reasoning: None,
                    reasoning_signature: None,
                    tool_calls: vec![ToolCall {
                        id: "tc1".into(),
                        name: "read_screen".into(),
                        arguments: json!({"mode": "image"}),
                    }],
                    tool_call_id: None,
                    images: Vec::new(),
                    cache_breakpoint: false,
                },
                ChatMessage::tool_result("tc1", "captured"),
                ChatMessage::user_with_images(
                    "Attached screenshot",
                    vec![crate::ImageAttachment {
                        media_type: "image/png".into(),
                        base64_data: "iVBORw0KGgo=".into(),
                    }],
                ),
            ],
            tools: Vec::new(),
            max_tokens: Some(4096),
            temperature: None,
            reasoning_effort: Some("low".into()),
            prompt_caching: true,
            session_id: Some("sess_merge".into()),
        };
        let pmerge = prov.build_payload(&merge_req);
        assert!(pmerge["system"][0].get("cache_control").is_none());
        assert_eq!(pmerge["system"][1]["cache_control"]["type"], "ephemeral");
        // Messages: [0]=user("capture screen"), [1]=assistant(tool_use), [2]=user([tool_result, image, text])
        assert_eq!(pmerge["messages"].as_array().unwrap().len(), 3);
        let merged_blocks = pmerge["messages"][2]["content"].as_array().unwrap();
        assert_eq!(merged_blocks[0]["type"], "tool_result");
        assert_eq!(merged_blocks[1]["type"], "image");
        assert_eq!(merged_blocks[2]["type"], "text");
    }

    #[tokio::test]
    async fn u08_sse_idle_watchdog_aborts_half_open_proxy_stream_promptly() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        // Spawn a mock server that sends valid HTTP 200 SSE headers + 1 event then stalls silently forever
        let srv = tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut req_buf = [0u8; 4096];
                let _ = sock.read(&mut req_buf).await;
                let hdr = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n";
                let _ = sock.write_all(hdr.as_bytes()).await;
                let chunk_body = "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"partial\"}}\n\n";
                let framed = format!("{:x}\r\n{}\r\n", chunk_body.len(), chunk_body);
                let _ = sock.write_all(framed.as_bytes()).await;
                let _ = sock.flush().await;
                // Hold TCP socket open with 0 bytes to simulate a half-open reverse proxy hang
                tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            }
        });

        std::env::set_var("REEF_SSE_IDLE_TIMEOUT_SECS", "2");
        std::env::set_var("REEF_TEST_U08_KEY", "sk-test-u08");
        let ep = ApiProviderEndpoint {
            id: "u08_mock".into(),
            base_url: format!("http://127.0.0.1:{port}"),
            api_key_env: "REEF_TEST_U08_KEY".into(),
            ..Default::default()
        };
        let prov = AnthropicProvider::new(ep, reqwest::Client::new());
        let req = LlmRequest {
            model: "test-model".into(),
            messages: vec![ChatMessage::user("hi")],
            tools: Vec::new(),
            max_tokens: Some(64),
            temperature: None,
            reasoning_effort: None,
            prompt_caching: false,
            session_id: None,
        };
        let t0 = std::time::Instant::now();
        let res = prov.complete(&req, None, CancellationToken::new()).await;
        let elapsed = t0.elapsed();
        std::env::remove_var("REEF_SSE_IDLE_TIMEOUT_SECS");
        std::env::remove_var("REEF_TEST_U08_KEY");
        srv.abort();

        assert!(
            matches!(res, Err(LlmError::StreamStalled(_))),
            "Expected StreamStalled from SSE watchdog, got: {res:?}"
        );
        assert!(
            elapsed.as_secs_f64() < 6.0,
            "Watchdog must abort in ~2s (not 120s), took {:?}",
            elapsed
        );
    }
}
