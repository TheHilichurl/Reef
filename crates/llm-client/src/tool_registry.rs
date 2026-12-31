use crate::{ToolCall, ToolDefinition};
use harness_core::crud::{CrudOp, PatchHunk, WorkerContextRequest};
use serde_json::{json, Value};

#[derive(Debug, Clone)]
pub enum NativeToolAction {
    ContextRequest(WorkerContextRequest),
    BatchContextRequests(Vec<WorkerContextRequest>),
    BatchActions(Vec<NativeToolAction>),
    Crud(CrudOp),
    V4aPatch { patch: String },
    DescribeToolGroup { group: String },
    GenerateImage {
        prompt: String,
        size: Option<String>,
        output_name: Option<String>,
    },
    ReadMedia {
        path: String,
    },
    TranscribeAudio {
        path: String,
        language: Option<String>,
    },
    ReadDeepMedia {
        path: String,
        start_page: Option<usize>,
        end_page: Option<usize>,
        fps: Option<f64>,
        start_ms: Option<u64>,
        end_ms: Option<u64>,
        max_frames: Option<usize>,
    },
    BrowserAction {
        action: String,
        args: Value,
    },
    RenderWidget {
        title: String,
        html: String,
        height_px: u32,
    },
    DefineSubagent {
        name: String,
        role: Option<String>,
        description: String,
        system_prompt: String,
        model: Option<String>,
        effort: Option<String>,
    },
    SendAgentMessage {
        agent_id: String,
        message: String,
    },
    ListAgents,
    RunWorkflow {
        name: String,
        stages: Value,
    },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum AgentMode {
    #[default]
    Act,
    Plan,
    PcOps,
    Debug,
    Research,
}

/// Returns the ultra-slim, byte-stable Core Toolset (17 tools) optimized for low cold-start
/// input tokens AND >92-98% KV Prompt Cache hit rate across multi-turn coding, multimodal & PC ops.
pub fn core_tool_definitions() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            name: "read_file".into(),
            description: "Read files (code/Office/PDF[visual]/Video[frames]/Audio/ZIP/SQLite/bin). Use `paths` (<=6) to batch.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "paths": { "type": "array", "items": { "type": "string" } },
                    "start_line": { "type": "integer", "minimum": 1 },
                    "end_line": { "type": "integer", "minimum": 1 },
                    "ranges": { "type": "string" },
                    "symbol": { "type": "string" },
                    "tail_lines": { "type": "integer", "minimum": 1 },
                    "visual": { "type": "boolean" },
                    "start_page": { "type": "integer", "minimum": 1 },
                    "end_page": { "type": "integer", "minimum": 1 },
                    "fps": { "type": "number" },
                    "start_ms": { "type": "integer", "minimum": 0 },
                    "end_ms": { "type": "integer", "minimum": 0 }
                }
            }),
        },
        ToolDefinition {
            name: "list_dir".into(),
            description: "List directory entries.".into(),
            input_schema: json!({
                "type": "object",
                "properties": { "path": { "type": "string", "default": "." } },
                "required": ["path"]
            }),
        },
        ToolDefinition {
            name: "grep_search".into(),
            description: "Search text across workspace (grouped by file; skips lock/minified files). Use `queries` (<=6) to batch or `glob` (e.g. '*.rs').".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "queries": { "type": "array", "items": { "type": "string" } },
                    "path": { "type": "string" },
                    "glob": { "type": "string" },
                    "case_sensitive": { "type": "boolean", "default": false },
                    "context_lines": { "type": "integer", "minimum": 0 }
                }
            }),
        },
        ToolDefinition {
            name: "find_files".into(),
            description: "Find files by glob pattern.".into(),
            input_schema: json!({
                "type": "object",
                "properties": { "glob": { "type": "string" } },
                "required": ["glob"]
            }),
        },
        ToolDefinition {
            name: "apply_patch".into(),
            description: "Atomic V4A multi-file patch (`*** Begin Patch ... *** End Patch`).".into(),
            input_schema: json!({
                "type": "object",
                "properties": { "patch": { "type": "string" } },
                "required": ["patch"]
            }),
        },
        ToolDefinition {
            name: "file_write".into(),
            description: "Create or overwrite a file. Author new docs/Markdown/prose in the user's prompt language unless requested otherwise.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "op": { "type": "string", "enum": ["create", "update"], "default": "update" },
                    "content": { "type": "string" }
                },
                "required": ["path", "content"]
            }),
        },
        ToolDefinition {
            name: "run_cmd".into(),
            description: "Run shell command (PowerShell/cmd).".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "cmd": { "type": "string" },
                    "cwd": { "type": "string" },
                    "timeout_sec": { "type": "integer", "minimum": 1 },
                    "shell": { "type": "string" }
                },
                "required": ["cmd"]
            }),
        },
        ToolDefinition {
            name: "run_script".into(),
            description: "Run multi-line python/node/powershell/cmd script.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "lang": { "type": "string", "enum": ["python", "node", "powershell", "cmd"] },
                    "code": { "type": "string" },
                    "timeout_sec": { "type": "integer", "minimum": 1 }
                },
                "required": ["lang", "code"]
            }),
        },
        ToolDefinition {
            name: "read_screen".into(),
            description: "Capture Windows window/screen (`mode='image'`, fuzzy-matches `window` like 'Discord' directly in 1 call & displays inline to user) or ReefOCR (`mode='ocr'`, 0 image tokens).".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "mode": { "type": "string", "enum": ["ocr", "both", "image"], "default": "ocr" },
                    "window": { "type": "string" },
                    "region": { "type": "string" },
                    "find": { "type": "string" },
                    "lang": { "type": "string", "default": "vie+eng" },
                    "format": { "type": "string", "enum": ["plain", "blocks"], "default": "blocks" },
                    "scale_pct": { "type": "integer", "minimum": 25, "maximum": 100 },
                    "image": { "type": "string" }
                }
            }),
        },
        ToolDefinition {
            name: "gui_action".into(),
            description: "Windows mouse/keyboard action.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["click", "double_click", "right_click", "move", "focus", "scroll", "type", "hotkey"] },
                    "window": { "type": "string" },
                    "x": { "type": "integer" },
                    "y": { "type": "integer" },
                    "text": { "type": "string" },
                    "keys": { "type": "string" },
                    "delta": { "type": "integer" }
                },
                "required": ["action"]
            }),
        },
        ToolDefinition {
            name: "git_status".into(),
            description: "Git status.".into(),
            input_schema: json!({ "type": "object", "properties": {} }),
        },
        ToolDefinition {
            name: "git_diff".into(),
            description: "Git diff.".into(),
            input_schema: json!({
                "type": "object",
                "properties": { "path": { "type": "string" } }
            }),
        },
        ToolDefinition {
            name: "update_plan".into(),
            description: "Update step checklist (`[done]|[in_progress]|[pending]`).".into(),
            input_schema: json!({
                "type": "object",
                "properties": { "steps_raw": { "type": "string" } },
                "required": ["steps_raw"]
            }),
        },
        ToolDefinition {
            name: "write_artifact".into(),
            description: "Write Markdown/Mermaid artifact in the user's prompt language unless requested otherwise.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "title": { "type": "string" },
                    "content": { "type": "string" },
                    "request_approval": { "type": "boolean", "default": false }
                },
                "required": ["name", "title", "content"]
            }),
        },
        ToolDefinition {
            name: "ask_user".into(),
            description: "Ask user a multiple-choice question.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "question": { "type": "string" },
                    "options": { "type": "array", "items": { "type": "string" } },
                    "multi_select": { "type": "boolean", "default": false }
                },
                "required": ["question"]
            }),
        },
        ToolDefinition {
            name: "describe_tool_group".into(),
            description: "Schemas for: browser,ui,pc_gui,bg_proc,debug,mcp,web,data,git,lsp,test,fs,sub_agent,workflow,memory,all.".into(),
            input_schema: json!({
                "type": "object",
                "properties": { "group": { "type": "string" } },
                "required": ["group"]
            }),
        },
        ToolDefinition {
            name: "call_extended_tool".into(),
            description: "Direct extended tools (no describe_tool_group needed): code_search(query,path?,kind?,limit?), symbol_search(query,path?,limit?), file_outline(path), mcp_health(server?), mcp_list(server?), mcp_search_tools(query,server?,limit?), mcp_describe_tool(server,tool), mcp_call(server,tool,arguments), mcp_call_batch(calls:[{server,tool,arguments}]), mcp_list_resources(server?), mcp_read_resource(server,uri), query_data(path,mode:'sql|json_path|json_search|csv_stats|csv_filter|log_filter',query?,expr?,limit?), process_list(filter?), process_inspect(pid), port_list/net_connections(port?,pid?,state?,proto?), system_info(), browser_open/snapshot/click/type/scroll/eval/console/screenshot/close, render_widget(title,html,height_px?), transcribe_audio(path,language?), ui_tree(window?), desktop_windows(), window_control(action,window?), open_app(target), clipboard_get/set, run_tests, get_diagnostics, lsp_definition/references, web_search/fetch, http_request, bg_start/logs/stop, save_memory, list_skills, read_skill, spawn_worker, define_subagent, send_agent_message, list_agents, run_workflow.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "tool": { "type": "string" },
                    "args": { "type": "object" }
                },
                "required": ["tool"]
            }),
        },
    ]
}

/// Lean mode-scoped toolset used automatically when `CacheMode::NoServerCache` is active
/// (minimizes per-turn input token overhead when server-side prompt caching is unavailable).
pub fn lean_tool_definitions(mode: AgentMode) -> Vec<ToolDefinition> {
    let all = core_tool_definitions();
    let keep: &[&str] = match mode {
        AgentMode::Plan => &[
            "read_file",
            "list_dir",
            "grep_search",
            "find_files",
            "git_status",
            "git_diff",
            "update_plan",
            "write_artifact",
            "ask_user",
            "call_extended_tool",
        ],
        AgentMode::PcOps => &[
            "read_screen",
            "gui_action",
            "run_cmd",
            "run_script",
            "read_file",
            "update_plan",
            "ask_user",
            "describe_tool_group",
            "call_extended_tool",
        ],
        AgentMode::Debug => &[
            "read_file",
            "grep_search",
            "apply_patch",
            "run_cmd",
            "git_diff",
            "update_plan",
            "describe_tool_group",
            "call_extended_tool",
        ],
        AgentMode::Research => &[
            "read_file",
            "list_dir",
            "grep_search",
            "find_files",
            "update_plan",
            "write_artifact",
            "ask_user",
            "describe_tool_group",
            "call_extended_tool",
        ],
        AgentMode::Act => &[
            "read_file",
            "list_dir",
            "grep_search",
            "apply_patch",
            "file_write",
            "run_cmd",
            "run_script",
            "read_screen",
            "gui_action",
            "update_plan",
            "describe_tool_group",
            "call_extended_tool",
        ],
    };
    all.into_iter()
        .filter(|t| keep.contains(&t.name.as_str()))
        .collect()
}

pub fn describe_extended_group(group: &str) -> String {
    let g = group.trim().to_ascii_lowercase();
    let mut out = format!("Extended tool group '{g}' (invoke via call_extended_tool({{\"tool\": ..., \"args\": {{...}}}})):\n");
    let show = |name: &str| g == "all" || g.contains(name);
    if show("pc") || show("gui") || show("ocr") || show("win") {
        out.push_str("- desktop_windows: {}\n");
        out.push_str("- ui_tree: { window?: string, max_nodes?: int }\n");
        out.push_str("- gui_wait_for: { window: string, timeout_sec?: int }\n");
        out.push_str("- open_app: { target: string, args?: string }\n");
        out.push_str("- window_control: { action: 'list|focus|minimize|maximize|restore|close|move', window?: string, pid?: int, x?: int, y?: int, w?: int, h?: int }\n");
        out.push_str("- clipboard_get: {}\n");
        out.push_str("- clipboard_set: { text: string }\n");
        out.push_str("- system_info: {}\n");
        out.push_str("- process_list: { filter?: string }\n");
        out.push_str("- process_inspect: { pid: int }\n");
        out.push_str("- process_kill: { pid?: int, name?: string, force?: bool, tree?: bool }\n");
        out.push_str("- port_list / net_connections: { port?: int, pid?: int, state?: string, proto?: 'tcp|udp' }\n");
    }
    if show("bg") || show("proc") {
        out.push_str("- bg_start: { id: string, cmd: string, cwd?: string }\n");
        out.push_str("- bg_status: { id?: string }\n");
        out.push_str("- bg_logs: { id: string, tail?: int }\n");
        out.push_str("- bg_wait: { id: string, port?: int, regex?: string, timeout_sec?: int }\n");
        out.push_str("- bg_input: { id: string, text: string, enter?: bool }\n");
        out.push_str("- bg_signal: { id: string, signal: string }\n");
        out.push_str("- bg_stop: { id: string }\n");
    }
    if show("browser") || show("web") || show("http") || show("media") {
        out.push_str("- browser_batch: { steps: [{ action: 'open|click|type|press|wait|scroll|eval|snapshot|console|screenshot|close', url?, selector?, ref?, text?, key?, script?, ms?, path?, full_page? }], stop_on_error?: bool } (PREFERRED for multi-step web QA: executes an entire open->type->click->eval->screenshot->close flow in ONE single tool turn!)\n");
        out.push_str("- browser_open: { url: string, wait_until?: 'domcontentloaded|load|networkidle', viewport_w?: int, viewport_h?: int, headless?: bool }\n");
        out.push_str("- browser_snapshot: { max_elements?: int, include_text?: bool } (returns numbered interactive handles [e1], [e2]...)\n");
        out.push_str("- browser_click: { ref?: 'e1', selector?: string, text?: string }\n");
        out.push_str("- browser_type: { ref?: 'e1', selector?: string, text: string, press_enter?: bool, clear?: bool }\n");
        out.push_str("- browser_scroll: { direction?: 'down|up|top|bottom', amount?: int }\n");
        out.push_str("- browser_eval: { script: string }\n");
        out.push_str("- browser_console: { clear?: bool, limit?: int }\n");
        out.push_str("- browser_screenshot: { full_page?: bool, selector?: string } (attaches image inline in chat + Vision)\n");
        out.push_str("- browser_close: {}\n");
        out.push_str("- web_search: { query: string }\n");
        out.push_str("- web_fetch: { url: string }\n");
        out.push_str("- http_request: { method?: string, url: string, headers?: string, body?: string }\n");
        out.push_str("- generate_image: { prompt: string, size?: '1024x1024', output_name?: string }\n");
        out.push_str("- read_media: { path: string } (attaches local image file directly into multimodal vision context)\n");
        out.push_str("- transcribe_audio: { path: string, language?: 'auto|vi|en' } (100% offline Rust Whisper STT for WAV/MP3/M4A/AAC/FLAC/OGG/MP4/MKV/WEBM)\n");
        out.push_str("- read_media_deep: { path: string, start_page?: int, end_page?: int, fps?: number, start_ms?: int, end_ms?: int, max_frames?: int } (renders PDF pages / extracts video frames + audio transcript)\n");
    }
    if show("ui") || show("widget") || show("gen") {
        out.push_str("- render_widget: { title: string, html: string, height_px?: int } (renders interactive sandboxed HTML/SVG/JS widget inline inside the chat bubble using Reef theme variables)\n");
    }
    if show("data") {
        out.push_str("- query_data: { path: string, mode: 'sql|json_path|json_search|csv_stats|csv_filter|log_filter', expr?: string, query?: string, limit?: int } (SQLite SQL runs natively via bundled rusqlite, 0 Python)\n");
    }
    if show("mcp") {
        out.push_str("- mcp_list: { server?: string } (lists ALL tools across configured stdio & HTTP/SSE servers)\n");
        out.push_str("- mcp_search_tools: { query: string, server?: string, limit?: int } (instant <2ms BM25 search returning inline typed signatures for direct mcp_call)\n");
        out.push_str("- mcp_describe_tool: { server: string, tool: string } (returns full JSON inputSchema for deeply nested schemas)\n");
        out.push_str("- mcp_call: { server: string, tool: string, arguments?: object } (accepts native JSON object `arguments` or `args`, or string `args_json`)\n");
        out.push_str("- mcp_call_batch: { calls: [{ server: string, tool: string, arguments?: object }] } (executes up to 8 external MCP calls concurrently in 1 turn)\n");
        out.push_str("- mcp_list_resources: { server?: string }\n");
        out.push_str("- mcp_read_resource: { server: string, uri: string }\n");
        out.push_str("- mcp_list_prompts: { server?: string }\n");
        out.push_str("- mcp_get_prompt: { server: string, name: string, arguments?: object }\n");
        out.push_str("- mcp_health: { server?: string }\n");
        out.push_str("- mcp_reconnect: { server?: string }\n");
    }
    if show("debug") || show("dap") {
        out.push_str("- debug_start: { session_id?: string, adapter: 'python|node|rust', program: string, args?: string[], cwd?: string, port?: int, stop_on_entry?: bool }\n");
        out.push_str("- debug_breakpoint: { session_id?: string, path: string, lines: int[], condition?: string }\n");
        out.push_str("- debug_step: { session_id?: string, action: 'continue|over|into|out|pause', thread_id?: int } (auto-returns top-3 stack frames + top-frame locals on every stop!)\n");
        out.push_str("- debug_inspect: { session_id?: string, scope?: 'stack|variables|both', frame_id?: int, thread_id?: int }\n");
        out.push_str("- debug_eval: { session_id?: string, expr?: string, expressions?: string[], frame_id?: int } (pass `expressions: [...]` to evaluate up to 20 expressions in 1 single turn!)\n");
        out.push_str("- debug_stop: { session_id?: string }\n");
    }
    if show("git") {
        out.push_str("- git_log: { count?: int, path?: string }\n");
        out.push_str("- git_blame: { path: string, start_line?: int, end_line?: int }\n");
        out.push_str("- git_branches: {}\n");
        out.push_str("- git_search_commits: { query: string, pickaxe?: bool, count?: int }\n");
        out.push_str("- git_checkout_paths: { paths: string[] }\n");
    }
    if show("lsp") || show("ide") || show("test") || show("lint") {
        out.push_str("- run_tests: { filter?: string, target?: string, timeout_sec?: int }\n");
        out.push_str("- lint_format: { path?: string, fix?: bool }\n");
        out.push_str("- syntax_check: { path: string }\n");
        out.push_str("- audit_file: { path: string, query?: string, expect_zero?: bool }\n");
        out.push_str("- get_diagnostics: {}\n");
        out.push_str("- open_editors: {}\n");
        out.push_str("- code_search: { query: string, path?: string, kind?: string, include_callers?: bool, limit?: int } (0-token local incremental Symbol+BM25+Caller index)\n");
        out.push_str("- symbol_search: { query: string, path?: string, limit?: int }\n");
        out.push_str("- lsp_definition: { path: string, line: int, col: int }\n");
        out.push_str("- lsp_references: { path: string, line: int, col: int }\n");
    }
    if show("fs") || show("crud") || show("memory") || show("skill") {
        out.push_str("- replace_lines: { path: string, start_line: int, end_line: int, anchor_start?: string, content: string }\n");
        out.push_str("- batch_replace: { path: string, subs: [string, string][] }\n");
        out.push_str("- file_delete: { path: string }\n");
        out.push_str("- file_rename: { from: string, to: string }\n");
        out.push_str("- assert_mtime: { path: string, expected_mtime_ms: int }\n");
        out.push_str("- rollback_last: {}\n");
        out.push_str("- file_outline: { path: string }\n");
        out.push_str("- file_info: { path: string }\n");
        out.push_str("- mkdir: { path: string }\n");
        out.push_str("- copy_file: { from: string, to: string }\n");
        out.push_str("- list_skills: {} (dynamically scan and list live local, user, and built-in skills)\n");
        out.push_str("- read_skill: { name: string, ref_file?: string }\n");
        out.push_str("- create_skill: { name: string, description: string, scope?: 'workspace|global', content: string }\n");
        out.push_str("- save_memory: { note: string }\n");
        out.push_str("- read_playbooks: { category?: string }\n");
        out.push_str("- save_playbook: { category: string, title: string, lesson: string }\n");
        out.push_str("- list_conversations: { query?: string, limit?: int }\n");
        out.push_str("- read_conversation: { id: string, max_turns?: int }\n");
    }
    if show("sub") || show("agent") || show("workflow") {
        out.push_str("- spawn_worker: { name: string, role?: string, read_files?: string[], write_files?: string[], verify_cmd?: string, model?: string, provider?: string, effort?: string, task: string } (returns agent_id for 2-way follow-ups)\n");
        out.push_str("- define_subagent: { name: string, role?: string, description: string, system_prompt: string, model?: string, effort?: string }\n");
        out.push_str("- send_agent_message: { agent_id: string, message: string } (2-way message into an active sub-agent preserving its full conversation history & KV cache)\n");
        out.push_str("- list_agents: {}\n");
        out.push_str("- run_workflow: { name: string, stages: [{ name, parallel?: bool, tasks: [{ id, prompt, role?, model?, effort?, isolation?: 'inherit|worktree' }] }] } (supports {{task_id}} output interpolation)\n");
        out.push_str("- pool_status: { refresh?: bool }\n");
    }
    out
}

fn req_str(v: &Value, key: &str) -> Result<String, String> {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| format!("missing string parameter '{key}'"))
}

fn opt_str(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn opt_usize(v: &Value, key: &str) -> Option<usize> {
    v.get(key).and_then(Value::as_u64).map(|n| n as usize)
}

fn opt_i32(v: &Value, key: &str) -> Option<i32> {
    v.get(key).and_then(Value::as_i64).map(|n| n as i32)
}

fn opt_u32(v: &Value, key: &str) -> Option<u32> {
    v.get(key).and_then(Value::as_u64).map(|n| n as u32)
}

fn opt_u16(v: &Value, key: &str) -> Option<u16> {
    v.get(key).and_then(Value::as_u64).map(|n| n as u16)
}

fn opt_bool(v: &Value, key: &str, default: bool) -> bool {
    v.get(key).and_then(Value::as_bool).unwrap_or(default)
}

fn opt_str_vec(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn parse_region(v: &Value) -> Option<(i32, i32, i32, i32)> {
    let raw = v.get("region").and_then(Value::as_str)?;
    let nums: Vec<i32> = raw
        .split(',')
        .filter_map(|p| p.trim().parse::<i32>().ok())
        .collect();
    if nums.len() == 4 {
        Some((nums[0], nums[1], nums[2], nums[3]))
    } else {
        None
    }
}

fn extract_json_args_string(a: &Value) -> String {
    for key in ["arguments", "args", "args_json"] {
        if let Some(val) = a.get(key) {
            match val {
                Value::Object(_) | Value::Array(_) => {
                    if let Ok(s) = serde_json::to_string(val) {
                        return s;
                    }
                }
                Value::String(s) if !s.trim().is_empty() => {
                    return s.clone();
                }
                _ => {}
            }
        }
    }
    "{}".to_string()
}

/// Normalizes common fuzzy parameter aliases so slightly non-standard keys from LLMs
/// (e.g., `file` instead of `path`, `sql` instead of `query`, `server_name` instead of `server`)
/// succeed on Turn 1 without wasting a JSON-schema retry turn.
fn normalize_arg_aliases(raw: &Value) -> Value {
    let Some(map) = raw.as_object() else {
        return raw.clone();
    };
    let mut out = map.clone();
    const ALIAS_RULES: &[(&str, &[&str])] = &[
        ("path", &["file", "file_path", "filepath", "target_path", "filename", "source_path"]),
        ("query", &["sql", "q", "search", "keyword"]),
        ("cmd", &["command", "shell_cmd"]),
        ("server", &["server_name", "mcp_server"]),
        ("tool", &["tool_name", "mcp_tool"]),
        ("arguments", &["params", "parameters", "args_json"]),
        ("col", &["character", "column"]),
        ("script", &["code", "js", "expression", "source"]),
        ("expr", &["expression", "code"]),
        ("lines", &["line_numbers", "breakpoints"]),
        ("program", &["script_path", "target", "entry"]),
    ];
    for (canonical, aliases) in ALIAS_RULES {
        if !out.contains_key(*canonical) {
            for alias in *aliases {
                if let Some(val) = out.get(*alias).cloned() {
                    out.insert((*canonical).to_string(), val);
                    break;
                }
            }
        }
    }
    Value::Object(out)
}

/// Decodes any core, meta, or extended native LLM `ToolCall` into a typed harness action.
pub fn decode_tool_call(call: &ToolCall) -> Result<NativeToolAction, String> {
    if call.name == "describe_tool_group" {
        return Ok(NativeToolAction::DescribeToolGroup {
            group: opt_str(&call.arguments, "group").unwrap_or_else(|| "all".into()),
        });
    }
    if call.name == "call_extended_tool" {
        let mut cur_args = call.arguments.clone();
        let mut inner_name = String::new();
        // Recursively unwrap nested `call_extended_tool` envelopes (up to depth 4) so
        // LLMs double-wrapping meta-tool payloads never waste a turn on "unknown native tool".
        for _depth in 0..4 {
            let next_name = cur_args
                .get("tool")
                .or_else(|| cur_args.get("tool_name"))
                .or_else(|| cur_args.get("name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing string parameter 'tool'".to_string())?
                .to_string();
            let next_args = match cur_args.get("args").or_else(|| cur_args.get("arguments")) {
                Some(Value::Object(m)) => Value::Object(m.clone()),
                Some(Value::String(s)) => {
                    let parsed: Value = serde_json::from_str(s.trim())
                        .map_err(|e| format!("invalid JSON string in 'args': {e}"))?;
                    if !parsed.is_object() {
                        return Err("parameter 'args' JSON must be an object".to_string());
                    }
                    parsed
                }
                Some(Value::Null) | None => {
                    // Flat-arg rescue: collect top-level keys outside tool/args into inner_args
                    let mut flat = serde_json::Map::new();
                    if let Some(obj) = cur_args.as_object() {
                        for (k, v) in obj {
                            if !matches!(k.as_str(), "tool" | "tool_name" | "name" | "args" | "arguments") {
                                flat.insert(k.clone(), v.clone());
                            }
                        }
                    }
                    Value::Object(flat)
                }
                Some(_) => {
                    return Err("parameter 'args' must be a JSON object".to_string());
                }
            };
            inner_name = next_name;
            cur_args = next_args;
            if inner_name != "call_extended_tool" {
                break;
            }
        }
        if inner_name == "call_extended_tool" {
            return Err("excessive nested 'call_extended_tool' wrapping".to_string());
        }
        let normalized = normalize_arg_aliases(&cur_args);
        return decode_named_tool(&inner_name, &normalized);
    }
    let normalized = normalize_arg_aliases(&call.arguments);
    decode_named_tool(&call.name, &normalized)
}

fn decode_named_tool(name: &str, a: &Value) -> Result<NativeToolAction, String> {
    match name {
        "apply_patch" => Ok(NativeToolAction::V4aPatch {
            patch: req_str(a, "patch")?,
        }),
        // Core & FS Read
        "read_file" => {
            let visual = opt_bool(a, "visual", false);
            let start_page = opt_usize(a, "start_page");
            let end_page = opt_usize(a, "end_page");
            let fps = a.get("fps").and_then(Value::as_f64);
            let start_ms = a.get("start_ms").and_then(Value::as_u64);
            let end_ms = a.get("end_ms").and_then(Value::as_u64);
            let max_frames = opt_usize(a, "max_frames");

            let is_deep_media = |p: &str| -> bool {
                let ext = p.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
                let is_pdf_visual =
                    ext == "pdf" && (visual || start_page.is_some() || end_page.is_some());
                let is_video_or_audio = matches!(
                    ext.as_str(),
                    "mp4" | "webm" | "mkv" | "mov" | "avi" | "wav" | "mp3" | "m4a" | "flac" | "ogg"
                );
                is_pdf_visual || is_video_or_audio
            };

            let paths = opt_str_vec(a, "paths");
            if !paths.is_empty() {
                let slice: Vec<String> = paths.into_iter().take(6).collect();
                if slice.iter().any(|p| is_deep_media(p)) {
                    let actions: Vec<NativeToolAction> = slice
                        .into_iter()
                        .map(|p| {
                            if is_deep_media(&p) {
                                NativeToolAction::ReadDeepMedia {
                                    path: p,
                                    start_page,
                                    end_page,
                                    fps,
                                    start_ms,
                                    end_ms,
                                    max_frames,
                                }
                            } else {
                                NativeToolAction::ContextRequest(WorkerContextRequest::ReadFile {
                                    path: p,
                                    start_line: opt_usize(a, "start_line"),
                                    end_line: opt_usize(a, "end_line"),
                                    ranges: opt_str(a, "ranges"),
                                    byte_offset: a.get("byte_offset").and_then(Value::as_u64),
                                    max_bytes: opt_usize(a, "max_bytes"),
                                    tail_lines: opt_usize(a, "tail_lines"),
                                    symbol: opt_str(a, "symbol"),
                                    visual,
                                })
                            }
                        })
                        .collect();
                    return Ok(NativeToolAction::BatchActions(actions));
                }
                let batch = slice
                    .into_iter()
                    .map(|p| WorkerContextRequest::ReadFile {
                        path: p,
                        start_line: opt_usize(a, "start_line"),
                        end_line: opt_usize(a, "end_line"),
                        ranges: opt_str(a, "ranges"),
                        byte_offset: a.get("byte_offset").and_then(Value::as_u64),
                        max_bytes: opt_usize(a, "max_bytes"),
                        tail_lines: opt_usize(a, "tail_lines"),
                        symbol: opt_str(a, "symbol"),
                        visual,
                    })
                    .collect();
                return Ok(NativeToolAction::BatchContextRequests(batch));
            }
            let path = req_str(a, "path")?;
            if is_deep_media(&path) {
                return Ok(NativeToolAction::ReadDeepMedia {
                    path,
                    start_page,
                    end_page,
                    fps,
                    start_ms,
                    end_ms,
                    max_frames,
                });
            }
            Ok(NativeToolAction::ContextRequest(
                WorkerContextRequest::ReadFile {
                    path,
                    start_line: opt_usize(a, "start_line"),
                    end_line: opt_usize(a, "end_line"),
                    ranges: opt_str(a, "ranges"),
                    byte_offset: a.get("byte_offset").and_then(Value::as_u64),
                    max_bytes: opt_usize(a, "max_bytes"),
                    tail_lines: opt_usize(a, "tail_lines"),
                    symbol: opt_str(a, "symbol"),
                    visual,
                },
            ))
        }
        "list_dir" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::ListDir {
                path: opt_str(a, "path").unwrap_or_else(|| ".".to_string()),
            },
        )),
        "grep_search" => {
            let queries = opt_str_vec(a, "queries");
            let glob = opt_str(a, "glob");
            if !queries.is_empty() {
                let path = opt_str(a, "path");
                let cs = opt_bool(a, "case_sensitive", false);
                let ctx = opt_usize(a, "context_lines");
                let batch = queries
                    .into_iter()
                    .take(6)
                    .map(|q| WorkerContextRequest::GrepSearch {
                        query: q,
                        path: path.clone(),
                        glob: glob.clone(),
                        case_sensitive: cs,
                        context_lines: ctx,
                    })
                    .collect();
                return Ok(NativeToolAction::BatchContextRequests(batch));
            }
            Ok(NativeToolAction::ContextRequest(
                WorkerContextRequest::GrepSearch {
                    query: req_str(a, "query")?,
                    path: opt_str(a, "path"),
                    glob,
                    case_sensitive: opt_bool(a, "case_sensitive", false),
                    context_lines: opt_usize(a, "context_lines"),
                },
            ))
        }
        "find_files" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::FindFiles {
                glob: req_str(a, "glob")?,
            },
        )),
        "file_outline" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::FileOutline {
                path: req_str(a, "path")?,
            },
        )),
        "file_info" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::FileInfo {
                path: req_str(a, "path")?,
            },
        )),
        "mkdir" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::Mkdir {
                path: req_str(a, "path")?,
            },
        )),
        "copy_file" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::CopyFile {
                from: req_str(a, "from")?,
                to: req_str(a, "to")?,
            },
        )),
        // Shell, Script & BG
        "run_cmd" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::RunCmd {
                cmd: req_str(a, "cmd")?,
                cwd: opt_str(a, "cwd"),
                timeout_sec: a.get("timeout_sec").and_then(Value::as_u64),
                shell: opt_str(a, "shell"),
            },
        )),
        "run_script" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::RunScript {
                lang: req_str(a, "lang")?,
                code: req_str(a, "code")?,
                timeout_sec: a.get("timeout_sec").and_then(Value::as_u64),
            },
        )),
        "bg_start" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::BgStart {
                id: req_str(a, "id")?,
                cmd: req_str(a, "cmd")?,
                cwd: opt_str(a, "cwd"),
            },
        )),
        "bg_logs" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::BgLogs {
                id: req_str(a, "id")?,
                tail: opt_usize(a, "tail").unwrap_or(50),
            },
        )),
        "bg_stop" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::BgStop {
                id: req_str(a, "id")?,
            },
        )),
        "bg_status" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::BgStatus {
                id: opt_str(a, "id"),
            },
        )),
        "bg_wait" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::BgWait {
                id: req_str(a, "id")?,
                port: opt_u16(a, "port"),
                regex: opt_str(a, "regex"),
                timeout_sec: a.get("timeout_sec").and_then(Value::as_u64).unwrap_or(20),
            },
        )),
        "bg_input" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::BgInput {
                id: req_str(a, "id")?,
                text: req_str(a, "text")?,
                enter: opt_bool(a, "enter", true),
            },
        )),
        "bg_signal" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::BgSignal {
                id: req_str(a, "id")?,
                signal: req_str(a, "signal")?,
            },
        )),
        // PC GUI, OCR & OS Control
        "read_screen" | "screenshot" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::Screenshot {
                window: opt_str(a, "window"),
                region: parse_region(a),
                scale_pct: a.get("scale_pct").and_then(Value::as_u64).map(|n| n as u8),
                mode: opt_str(a, "mode").or_else(|| Some("ocr".into())),
                lang: opt_str(a, "lang"),
                format: opt_str(a, "format"),
                find: opt_str(a, "find"),
                image: opt_str(a, "image"),
            },
        )),
        "desktop_windows" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::DesktopWindows,
        )),
        "ui_tree" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::UiTree {
                window: opt_str(a, "window"),
                max_nodes: opt_usize(a, "max_nodes").unwrap_or(60),
            },
        )),
        "gui_wait_for" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::GuiWaitFor {
                window: req_str(a, "window")?,
                timeout_sec: a.get("timeout_sec").and_then(Value::as_u64).unwrap_or(15),
            },
        )),
        "open_app" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::OpenApp {
                target: req_str(a, "target")?,
                args: opt_str(a, "args"),
            },
        )),
        "gui_action" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::GuiAction {
                action: req_str(a, "action")?,
                x: opt_i32(a, "x"),
                y: opt_i32(a, "y"),
                text: opt_str(a, "text"),
                keys: opt_str(a, "keys"),
                window: opt_str(a, "window"),
                delta: opt_i32(a, "delta"),
            },
        )),
        "window_control" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::WindowControl {
                action: req_str(a, "action")?,
                window: opt_str(a, "window"),
                pid: opt_u32(a, "pid"),
                x: opt_i32(a, "x"),
                y: opt_i32(a, "y"),
                w: opt_i32(a, "w"),
                h: opt_i32(a, "h"),
            },
        )),
        "clipboard_get" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::ClipboardGet,
        )),
        "clipboard_set" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::ClipboardSet {
                text: req_str(a, "text")?,
            },
        )),
        "system_info" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::SystemInfo,
        )),
        "process_list" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::ProcessList {
                filter: opt_str(a, "filter"),
            },
        )),
        "process_inspect" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::ProcessInspect {
                pid: opt_u32(a, "pid").ok_or("missing integer 'pid'")?,
            },
        )),
        "process_kill" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::ProcessKill {
                pid: opt_u32(a, "pid"),
                name: opt_str(a, "name"),
                force: opt_bool(a, "force", false),
                tree: opt_bool(a, "tree", true),
            },
        )),
        "port_list" | "net_connections" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::PortList {
                port: opt_u16(a, "port"),
                pid: opt_u32(a, "pid"),
                state: opt_str(a, "state"),
                proto: opt_str(a, "proto"),
            },
        )),
        // Web & Data
        "web_search" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::WebSearch {
                query: req_str(a, "query")?,
            },
        )),
        "web_fetch" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::WebFetch {
                url: req_str(a, "url")?,
            },
        )),
        "http_request" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::HttpRequest {
                method: opt_str(a, "method").unwrap_or_else(|| "GET".into()),
                url: req_str(a, "url")?,
                headers: opt_str(a, "headers"),
                body: opt_str(a, "body"),
            },
        )),
        "query_data" => {
            let path = req_str(a, "path")?;
            let default_mode = {
                let low = path.to_ascii_lowercase();
                if low.ends_with(".sqlite")
                    || low.ends_with(".sqlite3")
                    || low.ends_with(".db")
                    || low.ends_with(".db3")
                {
                    "sql"
                } else {
                    "json_search"
                }
            };
            Ok(NativeToolAction::ContextRequest(
                WorkerContextRequest::QueryData {
                    path,
                    mode: opt_str(a, "mode").unwrap_or_else(|| default_mode.into()),
                    expr: opt_str(a, "expr"),
                    query: opt_str(a, "query"),
                    limit: opt_usize(a, "limit").unwrap_or(50),
                },
            ))
        }
        // External MCP
        "mcp_list" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::McpList {
                server: opt_str(a, "server"),
            },
        )),
        "mcp_search_tools" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::McpSearchTools {
                query: req_str(a, "query")?,
                server: opt_str(a, "server"),
                limit: opt_usize(a, "limit").unwrap_or(20),
            },
        )),
        "mcp_describe_tool" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::McpDescribeTool {
                server: req_str(a, "server")?,
                tool: req_str(a, "tool")?,
            },
        )),
        "mcp_call" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::McpCall {
                server: req_str(a, "server")?,
                tool: req_str(a, "tool")?,
                args_json: extract_json_args_string(a),
            },
        )),
        "mcp_call_batch" => {
            let raw_calls = a
                .get("calls")
                .and_then(Value::as_array)
                .ok_or_else(|| "missing array parameter 'calls'".to_string())?;
            let mut calls = Vec::with_capacity(raw_calls.len().min(8));
            for item in raw_calls.iter().take(8) {
                let norm = normalize_arg_aliases(item);
                let srv = req_str(&norm, "server")?;
                let tl = req_str(&norm, "tool")?;
                let aj = extract_json_args_string(&norm);
                calls.push((srv, tl, aj));
            }
            Ok(NativeToolAction::ContextRequest(
                WorkerContextRequest::McpCallBatch { calls },
            ))
        }
        "mcp_list_resources" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::McpListResources {
                server: opt_str(a, "server"),
            },
        )),
        "mcp_read_resource" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::McpReadResource {
                server: req_str(a, "server")?,
                uri: req_str(a, "uri")?,
            },
        )),
        "mcp_list_prompts" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::McpListPrompts {
                server: opt_str(a, "server"),
            },
        )),
        "mcp_get_prompt" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::McpGetPrompt {
                server: req_str(a, "server")?,
                name: req_str(a, "name")?,
                args_json: extract_json_args_string(a),
            },
        )),
        "mcp_health" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::McpHealth {
                server: opt_str(a, "server"),
            },
        )),
        "mcp_reconnect" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::McpReconnect {
                server: opt_str(a, "server"),
            },
        )),
        // Git
        "git_status" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::GitStatus,
        )),
        "git_diff" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::GitDiff {
                path: opt_str(a, "path"),
            },
        )),
        "git_log" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::GitLog {
                count: opt_usize(a, "count").unwrap_or(10),
                path: opt_str(a, "path"),
            },
        )),
        "git_blame" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::GitBlame {
                path: req_str(a, "path")?,
                start_line: opt_usize(a, "start_line"),
                end_line: opt_usize(a, "end_line"),
            },
        )),
        "git_branches" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::GitBranches,
        )),
        "git_search_commits" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::GitSearchCommits {
                query: req_str(a, "query")?,
                pickaxe: opt_bool(a, "pickaxe", false),
                count: opt_usize(a, "count").unwrap_or(15),
            },
        )),
        "git_checkout_paths" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::GitCheckoutPaths {
                paths: opt_str_vec(a, "paths"),
            },
        )),
        // Testing, Lint, Syntax, LSP
        "run_tests" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::RunTests {
                filter: opt_str(a, "filter"),
                target: opt_str(a, "target"),
                timeout_sec: a.get("timeout_sec").and_then(Value::as_u64),
            },
        )),
        "lint_format" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::LintFormat {
                path: opt_str(a, "path"),
                fix: opt_bool(a, "fix", false),
            },
        )),
        "syntax_check" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::SyntaxCheck {
                path: req_str(a, "path")?,
            },
        )),
        "audit_file" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::AuditFile {
                path: req_str(a, "path")?,
                query: opt_str(a, "query"),
                expect_zero: opt_bool(a, "expect_zero", false),
            },
        )),
        "get_diagnostics" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::GetDiagnostics,
        )),
        "open_editors" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::OpenEditors,
        )),
        "code_search" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::CodeSearch {
                query: req_str(a, "query")?,
                path: opt_str(a, "path"),
                symbol_kind: opt_str(a, "kind"),
                include_callers: opt_bool(a, "include_callers", true),
                limit: opt_usize(a, "limit").unwrap_or(12),
            },
        )),
        "symbol_search" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::SymbolSearch {
                query: req_str(a, "query")?,
                path: opt_str(a, "path"),
                limit: opt_usize(a, "limit").unwrap_or(40),
            },
        )),
        "lsp_definition" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::LspDefinition {
                path: req_str(a, "path")?,
                line: opt_usize(a, "line").unwrap_or(1),
                col: opt_usize(a, "col").unwrap_or(1),
            },
        )),
        "lsp_references" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::LspReferences {
                path: req_str(a, "path")?,
                line: opt_usize(a, "line").unwrap_or(1),
                col: opt_usize(a, "col").unwrap_or(1),
            },
        )),
        // DAP Debugger (accepts canonical `debug_*` and standard `dap_*` aliases)
        "debug_start" | "dap_start" => {
            let program = req_str(a, "program")?;
            let adapter = opt_str(a, "adapter").unwrap_or_else(|| {
                let low = program.to_ascii_lowercase();
                if low.ends_with(".py") {
                    "python".into()
                } else if low.ends_with(".js") || low.ends_with(".mjs") || low.ends_with(".ts") {
                    "node".into()
                } else {
                    "python".into()
                }
            });
            Ok(NativeToolAction::ContextRequest(
                WorkerContextRequest::DebugStart {
                    session_id: opt_str(a, "session_id").unwrap_or_else(|| "default".into()),
                    adapter,
                    adapter_cmd: opt_str(a, "adapter_cmd"),
                    program,
                    args: opt_str_vec(a, "args"),
                    cwd: opt_str(a, "cwd"),
                    port: opt_u16(a, "port"),
                    stop_on_entry: opt_bool(a, "stop_on_entry", false),
                },
            ))
        }
        "debug_breakpoint" | "dap_set_breakpoints" | "dap_breakpoint" => {
            let mut lines: Vec<usize> = a
                .get("lines")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| {
                            v.as_u64()
                                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
                                .or_else(|| v.get("line").and_then(Value::as_u64))
                        })
                        .map(|n| n as usize)
                        .collect()
                })
                .unwrap_or_default();
            if lines.is_empty() {
                if let Some(single) = opt_usize(a, "line") {
                    lines.push(single);
                }
            }
            Ok(NativeToolAction::ContextRequest(
                WorkerContextRequest::DebugBreakpoint {
                    session_id: opt_str(a, "session_id").unwrap_or_else(|| "default".into()),
                    path: req_str(a, "path")?,
                    lines,
                    condition: opt_str(a, "condition"),
                },
            ))
        }
        "debug_step" | "dap_step" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::DebugStep {
                session_id: opt_str(a, "session_id").unwrap_or_else(|| "default".into()),
                action: opt_str(a, "action").unwrap_or_else(|| "continue".into()),
                thread_id: a.get("thread_id").and_then(Value::as_i64),
            },
        )),
        "dap_continue" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::DebugStep {
                session_id: opt_str(a, "session_id").unwrap_or_else(|| "default".into()),
                action: "continue".into(),
                thread_id: a.get("thread_id").and_then(Value::as_i64),
            },
        )),
        "dap_next" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::DebugStep {
                session_id: opt_str(a, "session_id").unwrap_or_else(|| "default".into()),
                action: "over".into(),
                thread_id: a.get("thread_id").and_then(Value::as_i64),
            },
        )),
        "dap_step_in" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::DebugStep {
                session_id: opt_str(a, "session_id").unwrap_or_else(|| "default".into()),
                action: "into".into(),
                thread_id: a.get("thread_id").and_then(Value::as_i64),
            },
        )),
        "dap_step_out" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::DebugStep {
                session_id: opt_str(a, "session_id").unwrap_or_else(|| "default".into()),
                action: "out".into(),
                thread_id: a.get("thread_id").and_then(Value::as_i64),
            },
        )),
        "debug_inspect" | "dap_variables" | "dap_stack_trace" | "dap_inspect" => {
            let default_scope = match name {
                "dap_variables" => "variables",
                "dap_stack_trace" => "stack",
                _ => "both",
            };
            Ok(NativeToolAction::ContextRequest(
                WorkerContextRequest::DebugInspect {
                    session_id: opt_str(a, "session_id").unwrap_or_else(|| "default".into()),
                    scope: opt_str(a, "scope").unwrap_or_else(|| default_scope.into()),
                    frame_id: a.get("frame_id").and_then(Value::as_i64),
                    thread_id: a.get("thread_id").and_then(Value::as_i64),
                },
            ))
        }
        "debug_eval" | "dap_evaluate" | "dap_eval" => {
            let expressions = opt_str_vec(a, "expressions");
            let expr = if !expressions.is_empty() {
                opt_str(a, "expr").unwrap_or_else(|| expressions[0].clone())
            } else {
                req_str(a, "expr")?
            };
            Ok(NativeToolAction::ContextRequest(
                WorkerContextRequest::DebugEval {
                    session_id: opt_str(a, "session_id").unwrap_or_else(|| "default".into()),
                    expr,
                    expressions,
                    frame_id: a.get("frame_id").and_then(Value::as_i64),
                },
            ))
        }
        "debug_stop" | "dap_stop" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::DebugStop {
                session_id: opt_str(a, "session_id").unwrap_or_else(|| "default".into()),
            },
        )),
        // Plan, UX, Skills, Memory, Sub-Agents
        "update_plan" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::UpdatePlan {
                steps_raw: req_str(a, "steps_raw")?,
            },
        )),
        "ask_user" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::AskUser {
                question: req_str(a, "question")?,
                options: opt_str_vec(a, "options"),
                multi_select: opt_bool(a, "multi_select", false),
            },
        )),
        "generate_image" => Ok(NativeToolAction::GenerateImage {
            prompt: req_str(a, "prompt")?,
            size: opt_str(a, "size"),
            output_name: opt_str(a, "output_name"),
        }),
        "read_media" => Ok(NativeToolAction::ReadMedia {
            path: req_str(a, "path")?,
        }),
        "transcribe_audio" => Ok(NativeToolAction::TranscribeAudio {
            path: req_str(a, "path")?,
            language: opt_str(a, "language"),
        }),
        "read_media_deep" => Ok(NativeToolAction::ReadDeepMedia {
            path: req_str(a, "path")?,
            start_page: opt_usize(a, "start_page"),
            end_page: opt_usize(a, "end_page"),
            fps: a.get("fps").and_then(Value::as_f64),
            start_ms: a.get("start_ms").and_then(Value::as_u64),
            end_ms: a.get("end_ms").and_then(Value::as_u64),
            max_frames: opt_usize(a, "max_frames"),
        }),
        "browser_batch" => Ok(NativeToolAction::BrowserAction { action: "batch".into(), args: a.clone() }),
        "browser_open" => Ok(NativeToolAction::BrowserAction { action: "open".into(), args: a.clone() }),
        "browser_snapshot" => Ok(NativeToolAction::BrowserAction { action: "snapshot".into(), args: a.clone() }),
        "browser_click" => Ok(NativeToolAction::BrowserAction { action: "click".into(), args: a.clone() }),
        "browser_type" => Ok(NativeToolAction::BrowserAction { action: "type".into(), args: a.clone() }),
        "browser_scroll" => Ok(NativeToolAction::BrowserAction { action: "scroll".into(), args: a.clone() }),
        "browser_eval" => Ok(NativeToolAction::BrowserAction { action: "eval".into(), args: a.clone() }),
        "browser_console" => Ok(NativeToolAction::BrowserAction { action: "console".into(), args: a.clone() }),
        "browser_screenshot" => Ok(NativeToolAction::BrowserAction { action: "screenshot".into(), args: a.clone() }),
        "browser_close" => Ok(NativeToolAction::BrowserAction { action: "close".into(), args: a.clone() }),
        "render_widget" => Ok(NativeToolAction::RenderWidget {
            title: opt_str(a, "title").unwrap_or_else(|| "Interactive Widget".into()),
            html: req_str(a, "html")?,
            height_px: opt_u32(a, "height_px").unwrap_or(320).clamp(120, 900),
        }),
        "define_subagent" => Ok(NativeToolAction::DefineSubagent {
            name: req_str(a, "name")?,
            role: opt_str(a, "role"),
            description: opt_str(a, "description").unwrap_or_default(),
            system_prompt: req_str(a, "system_prompt")?,
            model: opt_str(a, "model"),
            effort: opt_str(a, "effort"),
        }),
        "send_agent_message" => Ok(NativeToolAction::SendAgentMessage {
            agent_id: req_str(a, "agent_id")?,
            message: req_str(a, "message")?,
        }),
        "list_agents" => Ok(NativeToolAction::ListAgents),
        "run_workflow" => Ok(NativeToolAction::RunWorkflow {
            name: opt_str(a, "name").unwrap_or_else(|| "workflow".into()),
            stages: a.get("stages").cloned().unwrap_or_else(|| json!([])),
        }),
        "write_artifact" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::WriteArtifact {
                name: req_str(a, "name")?,
                title: req_str(a, "title")?,
                content: req_str(a, "content")?,
                request_approval: opt_bool(a, "request_approval", false),
            },
        )),
        "save_memory" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::SaveMemory {
                note: req_str(a, "note")?,
            },
        )),
        "rollback_last" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::RollbackLast,
        )),
        "list_skills" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::ReadSkill {
                name: "__list__".into(),
                ref_file: None,
            },
        )),
        "read_skill" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::ReadSkill {
                name: req_str(a, "name")?,
                ref_file: opt_str(a, "ref_file"),
            },
        )),
        "create_skill" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::CreateSkill {
                name: req_str(a, "name")?,
                description: req_str(a, "description")?,
                scope: opt_str(a, "scope").unwrap_or_else(|| "workspace".into()),
                content: req_str(a, "content")?,
            },
        )),
        "read_playbooks" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::ReadPlaybooks {
                category: opt_str(a, "category"),
            },
        )),
        "save_playbook" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::SavePlaybook {
                category: opt_str(a, "category").unwrap_or_else(|| "general".into()),
                title: req_str(a, "title")?,
                lesson: req_str(a, "lesson")?,
            },
        )),
        "list_conversations" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::ListConversations {
                query: opt_str(a, "query"),
                limit: opt_usize(a, "limit").unwrap_or(20),
            },
        )),
        "read_conversation" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::ReadConversation {
                id: req_str(a, "id")?,
                max_turns: opt_usize(a, "max_turns").unwrap_or(20),
            },
        )),
        "tool_help" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::ToolHelp {
                group: opt_str(a, "group").unwrap_or_else(|| "all".into()),
            },
        )),
        "pool_status" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::PoolStatus {
                refresh: opt_bool(a, "refresh", false),
            },
        )),
        "spawn_worker" => Ok(NativeToolAction::ContextRequest(
            WorkerContextRequest::SpawnWorker {
                name: req_str(a, "name")?,
                role: opt_str(a, "role"),
                read_files: opt_str_vec(a, "read_files"),
                write_files: opt_str_vec(a, "write_files"),
                verify_cmd: opt_str(a, "verify_cmd"),
                model: opt_str(a, "model"),
                provider: opt_str(a, "provider"),
                effort: opt_str(a, "effort"),
                task: req_str(a, "task")?,
            },
        )),
        // CRUD Operations
        "file_write" => Ok(NativeToolAction::Crud(CrudOp::Write {
            path: req_str(a, "path")?,
            op: opt_str(a, "op").unwrap_or_else(|| "update".to_string()),
            content: req_str(a, "content")?,
        })),
        "file_patch" => {
            let path = req_str(a, "path")?;
            let raw_hunks = a
                .get("hunks")
                .and_then(Value::as_array)
                .ok_or_else(|| "missing array parameter 'hunks'".to_string())?;
            let mut hunks = Vec::with_capacity(raw_hunks.len());
            for h in raw_hunks {
                hunks.push(PatchHunk {
                    search: req_str(h, "search")?,
                    replace: req_str(h, "replace")?,
                });
            }
            Ok(NativeToolAction::Crud(CrudOp::Patch { path, hunks }))
        }
        "replace_lines" => Ok(NativeToolAction::Crud(CrudOp::ReplaceLines {
            path: req_str(a, "path")?,
            start_line: opt_usize(a, "start_line")
                .ok_or_else(|| "missing integer parameter 'start_line'".to_string())?,
            end_line: opt_usize(a, "end_line")
                .ok_or_else(|| "missing integer parameter 'end_line'".to_string())?,
            anchor_start: opt_str(a, "anchor_start"),
            content: req_str(a, "content")?,
        })),
        "batch_replace" => {
            let path = req_str(a, "path")?;
            let raw_subs = a
                .get("subs")
                .and_then(Value::as_array)
                .ok_or_else(|| "missing array parameter 'subs'".to_string())?;
            let mut subs = Vec::with_capacity(raw_subs.len());
            for item in raw_subs {
                let pair = item
                    .as_array()
                    .filter(|p| p.len() == 2)
                    .ok_or_else(|| "each item in 'subs' must be [from, to]".to_string())?;
                subs.push((
                    pair[0].as_str().unwrap_or("").to_string(),
                    pair[1].as_str().unwrap_or("").to_string(),
                ));
            }
            Ok(NativeToolAction::Crud(CrudOp::BatchReplace { path, subs }))
        }
        "file_delete" => Ok(NativeToolAction::Crud(CrudOp::Delete {
            path: req_str(a, "path")?,
        })),
        "file_rename" => Ok(NativeToolAction::Crud(CrudOp::Rename {
            from: req_str(a, "from")?,
            to: req_str(a, "to")?,
        })),
        "assert_mtime" => Ok(NativeToolAction::Crud(CrudOp::AssertMtime {
            path: req_str(a, "path")?,
            expected_mtime_ms: a
                .get("expected_mtime_ms")
                .and_then(Value::as_u64)
                .ok_or("missing integer 'expected_mtime_ms'")?,
        })),
        other => Err(format!("unknown native tool '{other}'")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_core_v4a_and_extended_tools() {
        let defs = core_tool_definitions();
        assert_eq!(defs.len(), 17);
        assert!(lean_tool_definitions(AgentMode::Plan).len() <= 10);

        // Multi-query grep_search & multi-file read_file decode into BatchContextRequests
        let batch_grep = decode_tool_call(&ToolCall {
            id: "c_bg".into(),
            name: "grep_search".into(),
            arguments: json!({ "queries": ["foo", "bar"] }),
        })
        .unwrap();
        assert!(matches!(batch_grep, NativeToolAction::BatchContextRequests(v) if v.len() == 2));

        let batch_read = decode_tool_call(&ToolCall {
            id: "c_br".into(),
            name: "read_file".into(),
            arguments: json!({ "paths": ["Cargo.toml", "README.md"] }),
        })
        .unwrap();
        assert!(matches!(batch_read, NativeToolAction::BatchContextRequests(v) if v.len() == 2));

        let v4a = decode_tool_call(&ToolCall {
            id: "c1".into(),
            name: "apply_patch".into(),
            arguments: json!({ "patch": "*** Begin Patch\n*** End Patch" }),
        })
        .unwrap();
        assert!(matches!(v4a, NativeToolAction::V4aPatch { .. }));

        let ext = decode_tool_call(&ToolCall {
            id: "c2".into(),
            name: "call_extended_tool".into(),
            arguments: json!({
                "tool": "window_control",
                "args": { "action": "list" }
            }),
        })
        .unwrap();
        assert!(matches!(
            ext,
            NativeToolAction::ContextRequest(WorkerContextRequest::WindowControl { .. })
        ));

        let ocr = decode_tool_call(&ToolCall {
            id: "c3".into(),
            name: "read_screen".into(),
            arguments: json!({ "mode": "ocr", "find": "Save" }),
        })
        .unwrap();
        assert!(matches!(
            ocr,
            NativeToolAction::ContextRequest(WorkerContextRequest::Screenshot { .. })
        ));

        // I-01: mcp_call must accept native JSON object `arguments`, `args`, AND string `args_json`
        let mcp_obj = decode_tool_call(&ToolCall {
            id: "c_mcp1".into(),
            name: "call_extended_tool".into(),
            arguments: json!({
                "tool": "mcp_call",
                "args": {
                    "server": "rea",
                    "tool": "inspect_pe_imports",
                    "arguments": { "path": "OCR/ReefOCR.exe", "limit": 50 }
                }
            }),
        })
        .unwrap();
        match mcp_obj {
            NativeToolAction::ContextRequest(WorkerContextRequest::McpCall {
                server,
                tool,
                args_json,
            }) => {
                assert_eq!(server, "rea");
                assert_eq!(tool, "inspect_pe_imports");
                let parsed: Value = serde_json::from_str(&args_json).unwrap();
                assert_eq!(parsed["path"], "OCR/ReefOCR.exe");
                assert_eq!(parsed["limit"], 50);
            }
            other => panic!("unexpected decode: {other:?}"),
        }

        let mcp_search = decode_tool_call(&ToolCall {
            id: "c_mcp2".into(),
            name: "call_extended_tool".into(),
            arguments: json!({
                "tool": "mcp_search_tools",
                "args": { "query": "pe_imports", "server": "rea", "limit": 10 }
            }),
        })
        .unwrap();
        assert!(matches!(
            mcp_search,
            NativeToolAction::ContextRequest(WorkerContextRequest::McpSearchTools { limit: 10, .. })
        ));

        // I-11: mixed read_file(paths=[code, mp4, visual pdf]) decodes into BatchActions preserving ReadDeepMedia
        let mixed_read = decode_tool_call(&ToolCall {
            id: "c_mix".into(),
            name: "read_file".into(),
            arguments: json!({ "paths": ["Cargo.toml", "demo.mp4", "scan.pdf"], "visual": true }),
        })
        .unwrap();
        match mixed_read {
            NativeToolAction::BatchActions(acts) => {
                assert_eq!(acts.len(), 3);
                assert!(matches!(acts[0], NativeToolAction::ContextRequest(WorkerContextRequest::ReadFile { .. })));
                assert!(matches!(acts[1], NativeToolAction::ReadDeepMedia { .. }));
                assert!(matches!(acts[2], NativeToolAction::ReadDeepMedia { .. }));
            }
            other => panic!("expected BatchActions for mixed media read_file, got {other:?}"),
        }
    }

    #[test]
    fn v140_fuzzy_arg_aliasing_flat_args_batch_mcp_and_fuzz_malformed_args() {
        // 1. Flat args on call_extended_tool (missing "args" wrapper) + fuzzy aliases (`file` -> `path`, `sql` -> `query`)
        let flat_sql = decode_tool_call(&ToolCall {
            id: "c_flat_sql".into(),
            name: "call_extended_tool".into(),
            arguments: json!({
                "tool": "query_data",
                "file": "data/app.sqlite",
                "sql": "SELECT COUNT(*) FROM users"
            }),
        })
        .unwrap();
        match flat_sql {
            NativeToolAction::ContextRequest(WorkerContextRequest::QueryData { path, mode, query, .. }) => {
                assert_eq!(path, "data/app.sqlite");
                assert_eq!(mode, "sql");
                assert_eq!(query.as_deref(), Some("SELECT COUNT(*) FROM users"));
            }
            other => panic!("unexpected decode: {other:?}"),
        }

        // 2. code_search & net_connections decoding
        let cs = decode_tool_call(&ToolCall {
            id: "c_cs".into(),
            name: "call_extended_tool".into(),
            arguments: json!({ "tool": "code_search", "q": "whisper loop", "limit": 8 }),
        })
        .unwrap();
        assert!(matches!(
            cs,
            NativeToolAction::ContextRequest(WorkerContextRequest::CodeSearch { limit: 8, .. })
        ));

        let nc = decode_tool_call(&ToolCall {
            id: "c_nc".into(),
            name: "call_extended_tool".into(),
            arguments: json!({ "tool": "net_connections", "args": { "port": 8080, "state": "listen", "proto": "tcp" } }),
        })
        .unwrap();
        assert!(matches!(
            nc,
            NativeToolAction::ContextRequest(WorkerContextRequest::PortList { port: Some(8080), .. })
        ));

        // 3. mcp_call_batch with aliased server_name / tool_name
        let mb = decode_tool_call(&ToolCall {
            id: "c_mb".into(),
            name: "call_extended_tool".into(),
            arguments: json!({
                "tool": "mcp_call_batch",
                "args": {
                    "calls": [
                        { "server_name": "rea", "tool_name": "list_segments", "params": { "binary": "a.exe" } },
                        { "server": "rea", "tool": "list_imports", "arguments": {} }
                    ]
                }
            }),
        })
        .unwrap();
        assert!(matches!(
            mb,
            NativeToolAction::ContextRequest(WorkerContextRequest::McpCallBatch { calls }) if calls.len() == 2
        ));

        // 4. B-01 fuzz malformed args types (array / garbage string -> clean Err, 0 panic)
        assert!(decode_tool_call(&ToolCall {
            id: "c_bad1".into(),
            name: "call_extended_tool".into(),
            arguments: json!({ "tool": "code_search", "args": [1, 2, 3] }),
        }).is_err());
        assert!(decode_tool_call(&ToolCall {
            id: "c_bad2".into(),
            name: "call_extended_tool".into(),
            arguments: json!({ "tool": "code_search", "args": "not valid json" }),
        }).is_err());

        // 5. Stage-3 Sibling Generalization Tests:
        //    (a) Recursive nested call_extended_tool unwrapping (depth 2 & depth 3)
        let nested2 = decode_tool_call(&ToolCall {
            id: "c_nest2".into(),
            name: "call_extended_tool".into(),
            arguments: json!({
                "tool": "call_extended_tool",
                "args": {
                    "tool": "browser_eval",
                    "args": { "code": "document.title" }
                }
            }),
        })
        .unwrap();
        match nested2 {
            NativeToolAction::BrowserAction { action, args } => {
                assert_eq!(action, "eval");
                assert_eq!(args.get("script").and_then(Value::as_str), Some("document.title"));
            }
            other => panic!("expected BrowserAction eval, got {other:?}"),
        }

        //    (b) Universal dap_* aliases + singular line + expression alias
        let dap_bp = decode_tool_call(&ToolCall {
            id: "c_dap_bp".into(),
            name: "call_extended_tool".into(),
            arguments: json!({
                "tool": "dap_set_breakpoints",
                "args": { "file_path": "src/calc.py", "line": 42, "condition": "x > 5" }
            }),
        })
        .unwrap();
        assert!(matches!(
            dap_bp,
            NativeToolAction::ContextRequest(WorkerContextRequest::DebugBreakpoint { ref path, ref lines, .. })
                if path == "src/calc.py" && lines == &[42]
        ));

        let dap_ev = decode_tool_call(&ToolCall {
            id: "c_dap_ev".into(),
            name: "call_extended_tool".into(),
            arguments: json!({
                "tool": "dap_evaluate",
                "args": { "expression": "len(items)" }
            }),
        })
        .unwrap();
        assert!(matches!(
            dap_ev,
            NativeToolAction::ContextRequest(WorkerContextRequest::DebugEval { ref expr, ref expressions, .. })
                if expr == "len(items)" && expressions.is_empty()
        ));

        // U-11 & U-12: browser_batch & multi-expression debug_eval decoding
        let b_batch = decode_tool_call(&ToolCall {
            id: "c_bb".into(),
            name: "browser_batch".into(),
            arguments: json!({
                "steps": [
                    { "action": "open", "url": "http://127.0.0.1:8080" },
                    { "action": "click", "selector": "#go" }
                ]
            }),
        })
        .unwrap();
        assert!(matches!(
            b_batch,
            NativeToolAction::BrowserAction { ref action, .. } if action == "batch"
        ));

        let dap_multi = decode_tool_call(&ToolCall {
            id: "c_dap_m".into(),
            name: "debug_eval".into(),
            arguments: json!({ "expressions": ["x + y", "len(buf)", "state.phase"] }),
        })
        .unwrap();
        assert!(matches!(
            dap_multi,
            NativeToolAction::ContextRequest(WorkerContextRequest::DebugEval { ref expressions, .. })
                if expressions.len() == 3
        ));
    }
}
