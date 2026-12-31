use crate::crud::{
    is_dangerous_shell_command, is_sensitive_or_reserved_path, mask_registered_runtime_secrets,
    resolve_target_path,
};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex, Notify};

struct DapPendingMap {
    map: HashMap<u64, oneshot::Sender<Value>>,
}

struct DapEventState {
    initialized: bool,
    stopped_reason: Option<String>,
    stopped_thread_id: Option<i64>,
    terminated: bool,
    output_lines: VecDeque<String>,
}

struct LiveDapSession {
    adapter_name: String,
    program: String,
    stdin: Arc<Mutex<ChildStdin>>,
    pending: Arc<Mutex<DapPendingMap>>,
    events: Arc<Mutex<DapEventState>>,
    notify: Arc<Notify>,
    seq: Arc<AtomicU64>,
    configured: bool,
    pending_launch: Option<oneshot::Receiver<Value>>,
    stop_on_entry: bool,
    child: Child,
    _reader_task: tokio::task::JoinHandle<()>,
}

impl LiveDapSession {
    /// Writes a DAP request frame and returns its `(seq, response_rx)` without blocking.
    /// Required by the official Debug Adapter Protocol spec for `launch`/`attach` where
    /// real adapters (`debugpy`, `codelldb`, `js-debug`) emit the `initialized` event first
    /// and defer the `launch` response until after the client sends `configurationDone`!
    async fn dispatch_request(
        &self,
        command: &str,
        arguments: Value,
    ) -> Result<(u64, oneshot::Receiver<Value>), String> {
        let req_seq = self.seq.fetch_add(1, Ordering::SeqCst);
        let payload = json!({
            "seq": req_seq,
            "type": "request",
            "command": command,
            "arguments": arguments,
        });
        let body = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
        let frame = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);

        let (tx, rx) = oneshot::channel();
        {
            let mut pend = self.pending.lock().await;
            pend.map.insert(req_seq, tx);
        }

        {
            let mut w = self.stdin.lock().await;
            if let Err(e) = w.write_all(frame.as_bytes()).await {
                self.pending.lock().await.map.remove(&req_seq);
                return Err(format!("DAP write '{command}' failed: {e}"));
            }
            let _ = w.flush().await;
        }
        Ok((req_seq, rx))
    }

    async fn send_request(&self, command: &str, arguments: Value, timeout_sec: u64) -> Result<Value, String> {
        let (req_seq, rx) = self.dispatch_request(command, arguments).await?;

        let resp = match tokio::time::timeout(std::time::Duration::from_secs(timeout_sec.clamp(2, 45)), rx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => return Err(format!("DAP channel closed during '{command}'")),
            Err(_) => {
                self.pending.lock().await.map.remove(&req_seq);
                return Err(format!("DAP '{command}' timed out after {timeout_sec}s"));
            }
        };

        if resp.get("success").and_then(|v| v.as_bool()) == Some(false) {
            let msg = resp
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown DAP error");
            return Err(format!("DAP '{command}' rejected: {msg}"));
        }
        Ok(resp.get("body").cloned().unwrap_or(Value::Null))
    }

    async fn kill(&mut self) {
        self._reader_task.abort();
        let _ = self.child.kill().await;
    }
}

pub struct DapSessionManager {
    sessions: Mutex<HashMap<String, LiveDapSession>>,
}

impl Default for DapSessionManager {
    fn default() -> Self {
        Self::new()
    }
}

pub fn global_dap_manager() -> &'static DapSessionManager {
    static MANAGER: OnceLock<DapSessionManager> = OnceLock::new();
    MANAGER.get_or_init(DapSessionManager::new)
}

fn sanitize_session_id(raw: &str) -> String {
    let clean: String = raw
        .trim()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    if clean.is_empty() {
        "default".to_string()
    } else {
        clean
    }
}

fn find_vscode_extension_file(prefix: &str, rel_subpath: &str) -> Option<PathBuf> {
    let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).ok()?;
    let ext_root = PathBuf::from(home).join(".vscode").join("extensions");
    let rd = std::fs::read_dir(&ext_root).ok()?;
    let mut matches: Vec<PathBuf> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_dir()
                && p.file_name()
                    .and_then(|s| s.to_str())
                    .map(|n| n.to_ascii_lowercase().starts_with(&prefix.to_ascii_lowercase()))
                    .unwrap_or(false)
        })
        .collect();
    matches.sort();
    matches.reverse();
    for dir in matches {
        let cand = dir.join(rel_subpath);
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

fn command_in_path(bin: &str) -> bool {
    let path_var = std::env::var_os("PATH").unwrap_or_default();
    for dir in std::env::split_paths(&path_var) {
        if dir.join(bin).is_file() || dir.join(format!("{bin}.exe")).is_file() || dir.join(format!("{bin}.cmd")).is_file() {
            return true;
        }
    }
    false
}

fn resolve_dap_adapter(
    adapter_raw: &str,
    adapter_cmd_opt: Option<&str>,
) -> Result<(String, Vec<String>, String), String> {
    if let Some(custom) = adapter_cmd_opt.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(reason) = is_dangerous_shell_command(custom) {
            return Err(format!("adapter_cmd blocked: {reason}"));
        }
        let mut parts = custom.split_whitespace();
        let cmd = parts.next().ok_or_else(|| "empty adapter_cmd".to_string())?.to_string();
        let args: Vec<String> = parts.map(str::to_string).collect();
        let aid = adapter_raw.trim().to_ascii_lowercase();
        return Ok((cmd, args, if aid.is_empty() { "custom".into() } else { aid }));
    }

    let low = adapter_raw.trim().to_ascii_lowercase();
    match low.as_str() {
        "python" | "py" | "debugpy" => {
            let py = if command_in_path("python") {
                "python"
            } else if command_in_path("py") {
                "py"
            } else {
                return Err("Python runtime not found on PATH for debugpy".to_string());
            };
            Ok((
                py.to_string(),
                vec!["-m".into(), "debugpy.adapter".into()],
                "debugpy".into(),
            ))
        }
        "rust" | "lldb" | "codelldb" | "cpp" | "c++" => {
            if let Some(exe) = find_vscode_extension_file("vadimcn.vscode-lldb", r"adapter\codelldb.exe") {
                return Ok((exe.to_string_lossy().to_string(), vec![], "lldb".into()));
            }
            if command_in_path("codelldb") {
                return Ok(("codelldb".into(), vec![], "lldb".into()));
            }
            if command_in_path("lldb-dap") {
                return Ok(("lldb-dap".into(), vec![], "lldb-dap".into()));
            }
            if command_in_path("gdb") {
                return Ok(("gdb".into(), vec!["-i=dap".into()], "gdb".into()));
            }
            Err("No Rust/C++ DAP adapter found (install CodeLLDB extension in VS Code, `lldb-dap`, or `gdb`, or pass `adapter_cmd=\"...\"`)".to_string())
        }
        "node" | "js" | "ts" | "typescript" | "javascript" | "pwa-node" => {
            if command_in_path("js-debug-adapter") {
                return Ok(("js-debug-adapter".into(), vec![], "pwa-node".into()));
            }
            if let Some(js) = find_vscode_extension_file("ms-vscode.js-debug", r"src\dapDebugServer.js") {
                return Ok((
                    "node".into(),
                    vec![js.to_string_lossy().to_string()],
                    "pwa-node".into(),
                ));
            }
            Err("No Node/TS stdio DAP adapter found (pass `adapter_cmd=\"node path/to/dap.js\"` or install `js-debug-adapter`)".to_string())
        }
        other => Err(format!(
            "Unsupported DAP adapter '{other}'. Use `python`, `node`, `rust`, or provide `adapter_cmd=\"...\"`."
        )),
    }
}

async fn read_dap_frame(reader: &mut BufReader<tokio::process::ChildStdout>) -> Option<Value> {
    let mut content_length: Option<usize> = None;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).await.ok()?;
        if n == 0 {
            return None;
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse::<usize>().ok();
            }
        }
    }
    let len = content_length?;
    if len == 0 || len > 8 * 1024 * 1024 {
        return None;
    }
    let mut buf = vec![0u8; len];
    reader.read_exact(&mut buf).await.ok()?;
    serde_json::from_slice(&buf).ok()
}

impl DapSessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub async fn start_session(
        &self,
        workspace_root: &Path,
        session_id: &str,
        adapter: &str,
        adapter_cmd: Option<&str>,
        program: &str,
        args: &[String],
        cwd: Option<&str>,
        port: Option<u16>,
        stop_on_entry: bool,
    ) -> String {
        let sid = sanitize_session_id(session_id);
        let prog_trim = program.trim();
        let prog_low = prog_trim.to_ascii_lowercase();
        if prog_low.contains("reef.exe") || prog_low.contains("code.exe") || prog_low.contains("vscodium") {
            return format!("\n--- DEBUG_START '{sid}' BLOCKED: debugging protected IDE/broker process is forbidden ---\n");
        }
        if is_sensitive_or_reserved_path(prog_trim) {
            return format!("\n--- DEBUG_START '{sid}' BLOCKED: sensitive program path ---\n");
        }

        let canon_ws = std::fs::canonicalize(workspace_root).unwrap_or_else(|_| workspace_root.to_path_buf());
        let work_dir = match cwd.map(str::trim).filter(|s| !s.is_empty()) {
            Some(c) => match resolve_target_path(&canon_ws, c, true) {
                Ok((_, abs)) => abs,
                Err(e) => return format!("\n--- DEBUG_START '{sid}' ERROR: {e} ---\n"),
            },
            None => workspace_root.to_path_buf(),
        };

        let (bin, bin_args, adapter_id) = match resolve_dap_adapter(adapter, adapter_cmd) {
            Ok(v) => v,
            Err(e) => return format!("\n--- DEBUG_START '{sid}' UNAVAILABLE ---\n{e}\n"),
        };

        // Close previous session with same ID cleanly before spawning a new one
        if let Some(mut prev) = self.sessions.lock().await.remove(&sid) {
            prev.kill().await;
        }

        let mut cmd = Command::new(&bin);
        cmd.args(&bin_args)
            .current_dir(&work_dir)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => return format!("\n--- DEBUG_START '{sid}' SPAWN ERROR (`{bin}`): {e} ---\n"),
        };
        let Some(stdin) = child.stdin.take() else {
            let _ = child.kill().await;
            return format!("\n--- DEBUG_START '{sid}' ERROR: missing adapter stdin ---\n");
        };
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill().await;
            return format!("\n--- DEBUG_START '{sid}' ERROR: missing adapter stdout ---\n");
        };

        let stdin_arc = Arc::new(Mutex::new(stdin));
        let pending = Arc::new(Mutex::new(DapPendingMap { map: HashMap::new() }));
        let events = Arc::new(Mutex::new(DapEventState {
            initialized: false,
            stopped_reason: None,
            stopped_thread_id: None,
            terminated: false,
            output_lines: VecDeque::new(),
        }));
        let notify = Arc::new(Notify::new());
        let seq = Arc::new(AtomicU64::new(1));

        let pend_r = Arc::clone(&pending);
        let ev_r = Arc::clone(&events);
        let not_r = Arc::clone(&notify);
        let stdin_r = Arc::clone(&stdin_arc);
        let seq_r = Arc::clone(&seq);

        let reader_task = tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            while let Some(msg) = read_dap_frame(&mut reader).await {
                let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
                match msg_type {
                    "response" => {
                        if let Some(rseq) = msg.get("request_seq").and_then(|v| v.as_u64()) {
                            if let Some(tx) = pend_r.lock().await.map.remove(&rseq) {
                                let _ = tx.send(msg);
                            }
                        }
                    }
                    "event" => {
                        let ev_name = msg.get("event").and_then(|v| v.as_str()).unwrap_or("");
                        let body = msg.get("body");
                        let mut st = ev_r.lock().await;
                        match ev_name {
                            "initialized" => {
                                st.initialized = true;
                                not_r.notify_waiters();
                            }
                            "stopped" => {
                                st.stopped_reason = body
                                    .and_then(|b| b.get("reason"))
                                    .and_then(|v| v.as_str())
                                    .map(str::to_string);
                                st.stopped_thread_id = body
                                    .and_then(|b| b.get("threadId"))
                                    .and_then(|v| v.as_i64());
                                not_r.notify_waiters();
                            }
                            "output" => {
                                if let Some(txt) = body.and_then(|b| b.get("output")).and_then(|v| v.as_str()) {
                                    for ln in mask_registered_runtime_secrets(txt).lines() {
                                        if st.output_lines.len() >= 80 {
                                            st.output_lines.pop_front();
                                        }
                                        st.output_lines.push_back(ln.chars().take(240).collect());
                                    }
                                }
                            }
                            "terminated" | "exited" => {
                                st.terminated = true;
                                not_r.notify_waiters();
                            }
                            _ => {}
                        }
                    }
                    "request" => {
                        // Reply cleanly to reverse adapter requests so adapters never stall
                        let rseq = msg.get("seq").and_then(|v| v.as_u64()).unwrap_or(0);
                        let cmd_name = msg.get("command").and_then(|v| v.as_str()).unwrap_or("");
                        let ack = json!({
                            "seq": seq_r.fetch_add(1, Ordering::SeqCst),
                            "type": "response",
                            "request_seq": rseq,
                            "success": false,
                            "command": cmd_name,
                            "message": "Not supported in headless Reef DAP",
                        });
                        if let Ok(b) = serde_json::to_string(&ack) {
                            let f = format!("Content-Length: {}\r\n\r\n{}", b.len(), b);
                            let mut w = stdin_r.lock().await;
                            let _ = w.write_all(f.as_bytes()).await;
                            let _ = w.flush().await;
                        }
                    }
                    _ => {}
                }
            }
            ev_r.lock().await.terminated = true;
            not_r.notify_waiters();
        });

        let mut sess = LiveDapSession {
            adapter_name: adapter_id.clone(),
            program: prog_trim.to_string(),
            stdin: stdin_arc,
            pending,
            events,
            notify,
            seq,
            configured: false,
            pending_launch: None,
            stop_on_entry,
            child,
            _reader_task: reader_task,
        };

        if let Err(e) = sess
            .send_request(
                "initialize",
                json!({
                    "clientID": "reef",
                    "clientName": "Reef",
                    "adapterID": adapter_id,
                    "pathFormat": "path",
                    "linesStartAt1": true,
                    "columnsStartAt1": true,
                    "supportsVariableType": true,
                }),
                12,
            )
            .await
        {
            let mut s = sess;
            s.kill().await;
            return format!("\n--- DEBUG_START '{sid}' INIT ERROR ---\n{e}\n");
        }

        let clean_work_dir = crate::ocr::strip_win_extended_prefix(&work_dir);
        let resolved_prog = if prog_trim.is_empty() {
            String::new()
        } else {
            let p = Path::new(prog_trim);
            let joined = if p.is_absolute() {
                p.to_path_buf()
            } else {
                workspace_root.join(p)
            };
            crate::ocr::strip_win_extended_prefix(&joined)
        };

        let (launch_cmd, launch_args) = if let Some(p) = port {
            (
                "attach",
                json!({
                    "port": p,
                    "host": "127.0.0.1",
                    "cwd": clean_work_dir,
                }),
            )
        } else {
            (
                "launch",
                json!({
                    "program": resolved_prog,
                    "args": args,
                    "cwd": clean_work_dir,
                    "stopOnEntry": stop_on_entry,
                    "noDebug": false,
                    "console": "internalConsole",
                    "justMyCode": false,
                }),
            )
        };

        // Per official Microsoft DAP spec (debugpy, codelldb, js-debug, delve, gdb -i=dap):
        // Dispatch `launch`/`attach` asynchronously and wait for EITHER:
        //  (a) the `initialized` event (real DAP adapters defer `launch` response until after `configurationDone`), OR
        //  (b) an immediate `launch` response (simple/mock adapters).
        let (launch_seq, mut launch_rx) = match sess.dispatch_request(launch_cmd, launch_args).await {
            Ok(pair) => pair,
            Err(e) => {
                sess.kill().await;
                return format!("\n--- DEBUG_START '{sid}' LAUNCH ERROR ---\n{e}\n");
            }
        };

        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(15);
        let mut launch_done = false;
        loop {
            if sess.events.lock().await.initialized {
                break;
            }
            let now = tokio::time::Instant::now();
            if now >= deadline {
                sess.pending.lock().await.map.remove(&launch_seq);
                sess.kill().await;
                return format!("\n--- DEBUG_START '{sid}' LAUNCH ERROR ---\nDAP '{launch_cmd}' timed out waiting for initialized/response after 15s\n");
            }
            let remaining = deadline - now;
            let notified = sess.notify.notified();
            tokio::select! {
                res = &mut launch_rx => {
                    match res {
                        Ok(resp) => {
                            if resp.get("success").and_then(|v| v.as_bool()) == Some(false) {
                                let msg = resp.get("message").and_then(|v| v.as_str()).unwrap_or("launch rejected");
                                sess.kill().await;
                                return format!("\n--- DEBUG_START '{sid}' LAUNCH ERROR ---\nDAP '{launch_cmd}' rejected: {msg}\n");
                            }
                            launch_done = true;
                            break;
                        }
                        Err(_) => {
                            sess.kill().await;
                            return format!("\n--- DEBUG_START '{sid}' LAUNCH ERROR ---\nDAP channel closed during '{launch_cmd}'\n");
                        }
                    }
                }
                _ = notified => {
                    if sess.events.lock().await.terminated {
                        sess.kill().await;
                        return format!("\n--- DEBUG_START '{sid}' LAUNCH ERROR ---\nDAP adapter terminated before initialized\n");
                    }
                }
                _ = tokio::time::sleep(remaining) => {}
            }
        }
        if !launch_done {
            sess.pending_launch = Some(launch_rx);
        }

        self.sessions.lock().await.insert(sid.clone(), sess);
        format!(
            "\n--- DEBUG_START '{sid}' READY (adapter={}, program=`{}`, stop_on_entry={}) ---\nSet breakpoints with debug_breakpoint (or dap_set_breakpoints), then run debug_step(action=\"continue\") to hit the breakpoint.\n",
            adapter_id,
            prog_trim,
            stop_on_entry
        )
    }

    pub async fn set_breakpoints(
        &self,
        workspace_root: &Path,
        session_id: &str,
        path_raw: &str,
        lines: &[usize],
        condition: Option<&str>,
    ) -> String {
        let sid = sanitize_session_id(session_id);
        let canon_ws = std::fs::canonicalize(workspace_root).unwrap_or_else(|_| workspace_root.to_path_buf());
        let (rel, abs) = match resolve_target_path(&canon_ws, path_raw, false) {
            Ok(pair) => pair,
            Err(e) => return format!("\n--- DEBUG_BREAKPOINT '{sid}' ERROR: {e} ---\n"),
        };
        let bp_specs: Vec<Value> = lines
            .iter()
            .take(30)
            .map(|&ln| {
                let mut obj = json!({ "line": ln.max(1) });
                if let Some(c) = condition.map(str::trim).filter(|s| !s.is_empty()) {
                    obj["condition"] = Value::String(c.to_string());
                }
                obj
            })
            .collect();

        let guard = self.sessions.lock().await;
        let Some(sess) = guard.get(&sid) else {
            return format!("\n--- DEBUG_BREAKPOINT '{sid}' ERROR: no active debug session ---\n");
        };
        let clean_abs = crate::ocr::strip_win_extended_prefix(&abs);
        match sess
            .send_request(
                "setBreakpoints",
                json!({
                    "source": { "name": rel, "path": clean_abs },
                    "breakpoints": bp_specs,
                    "sourceModified": false,
                }),
                10,
            )
            .await
        {
            Ok(body) => {
                let bps = body
                    .get("breakpoints")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let desc: Vec<String> = bps
                    .iter()
                    .map(|b| {
                        let ln = b.get("line").and_then(|v| v.as_u64()).unwrap_or(0);
                        let ver = b.get("verified").and_then(|v| v.as_bool()).unwrap_or(true);
                        format!("L{ln}({})", if ver { "verified" } else { "pending" })
                    })
                    .collect();
                format!(
                    "\n--- DEBUG_BREAKPOINT '{sid}' '{rel}': [{}] ---\n",
                    desc.join(", ")
                )
            }
            Err(e) => format!("\n--- DEBUG_BREAKPOINT '{sid}' ERROR: {e} ---\n"),
        }
    }

    pub async fn step(&self, session_id: &str, action: &str, thread_id: Option<i64>) -> String {
        let sid = sanitize_session_id(session_id);
        let act = action.trim().to_ascii_lowercase();
        let (tid, notify_arc, events_arc) = {
            let mut guard = self.sessions.lock().await;
            let Some(sess) = guard.get_mut(&sid) else {
                return format!("\n--- DEBUG_STEP '{sid}' ERROR: no active debug session ---\n");
            };
            if act == "threads" {
                return match sess.send_request("threads", json!({}), 8).await {
                    Ok(body) => format!("\n--- DEBUG_THREADS '{sid}' ---\n{}\n", mask_registered_runtime_secrets(&body.to_string())),
                    Err(e) => format!("\n--- DEBUG_THREADS '{sid}' ERROR: {e} ---\n"),
                };
            }
            let mut started_via_config_done = false;
            if !sess.configured {
                let _ = sess.send_request("configurationDone", json!({}), 10).await;
                sess.configured = true;
                if let Some(launch_rx) = sess.pending_launch.take() {
                    // Drain deferred `launch` response now that `configurationDone` was sent!
                    if let Ok(Ok(resp)) =
                        tokio::time::timeout(std::time::Duration::from_secs(10), launch_rx).await
                    {
                        if resp.get("success").and_then(|v| v.as_bool()) == Some(false) {
                            let msg = resp
                                .get("message")
                                .and_then(|v| v.as_str())
                                .unwrap_or("launch failed after configurationDone");
                            return format!("\n--- DEBUG_STEP '{sid}' ERROR: {msg} ---\n");
                        }
                    }
                    // For real DAP adapters (debugpy/codelldb) with deferred launch:
                    // `configurationDone` itself begins execution immediately up to the first breakpoint
                    // (or entry stop when stopOnEntry=true), so a redundant `continue` before the target
                    // even stops would be rejected if stopOnEntry=false!
                    if act == "continue" || act == "c" {
                        started_via_config_done = !sess.stop_on_entry;
                    }
                }
            }
            let tid_resolved = match thread_id {
                Some(t) => t,
                None => sess
                    .events
                    .lock()
                    .await
                    .stopped_thread_id
                    .unwrap_or(1),
            };
            let cmd = match act.as_str() {
                "continue" | "c" => "continue",
                "over" | "next" | "n" => "next",
                "into" | "step_in" | "stepin" => "stepIn",
                "out" | "step_out" | "stepout" => "stepOut",
                "pause" => "pause",
                other => return format!("\n--- DEBUG_STEP '{sid}' ERROR: unsupported action '{other}' (use continue|over|into|out|pause|threads) ---\n"),
            };
            if !started_via_config_done {
                {
                    let mut ev = sess.events.lock().await;
                    ev.stopped_reason = None;
                }
                if let Err(e) = sess.send_request(cmd, json!({ "threadId": tid_resolved }), 10).await {
                    return format!("\n--- DEBUG_STEP '{sid}' ERROR: {e} ---\n");
                }
            }
            (tid_resolved, Arc::clone(&sess.notify), Arc::clone(&sess.events))
        };

        // Wait up to 8s for next stopped/terminated event without holding session lock
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(8);
        loop {
            let stop_snapshot = {
                let ev = events_arc.lock().await;
                if ev.stopped_reason.is_some() || ev.terminated {
                    let logs: String = ev.output_lines.iter().cloned().collect::<Vec<_>>().join("\n");
                    Some((ev.stopped_reason.clone(), ev.terminated, ev.stopped_thread_id, logs))
                } else {
                    None
                }
            };
            if let Some((stopped_reason, terminated, stopped_tid, logs)) = stop_snapshot {
                let mut out = format!(
                    "\n--- DEBUG_STEP '{sid}' `{act}` (thread={tid}, stopped={:?}, terminated={}) ---\n{}\n",
                    stopped_reason,
                    terminated,
                    if logs.is_empty() { "(no console output)" } else { &logs }
                );
                // U-12 Auto-Inspect-On-Stop: automatically append compact top-3 stack frames +
                // top-frame local variables right inside `debug_step` so the LLM never wastes an
                // extra `debug_inspect` turn after every breakpoint or step!
                if stopped_reason.is_some() && !terminated {
                    let auto_snap = self.inspect_compact(&sid, 3, 25, stopped_tid.or(Some(tid))).await;
                    if !auto_snap.is_empty() {
                        out.push_str(&auto_snap);
                    }
                }
                return out;
            }
            let now = tokio::time::Instant::now();
            if now >= deadline {
                return format!("\n--- DEBUG_STEP '{sid}' `{act}` running (no breakpoint hit within 8s; use <debug_inspect /> or <debug_step action=\"pause\" />) ---\n");
            }
            let _ = tokio::time::timeout(deadline - now, notify_arc.notified()).await;
        }
    }

    async fn inspect_compact(
        &self,
        sid: &str,
        max_frames: usize,
        max_vars: usize,
        thread_id: Option<i64>,
    ) -> String {
        let guard = self.sessions.lock().await;
        let Some(sess) = guard.get(sid) else {
            return String::new();
        };
        let tid = match thread_id {
            Some(t) => t,
            None => sess.events.lock().await.stopped_thread_id.unwrap_or(1),
        };
        let Ok(st_body) = sess
            .send_request("stackTrace", json!({ "threadId": tid, "levels": max_frames }), 5)
            .await
        else {
            return String::new();
        };
        let frames = st_body
            .get("stackFrames")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let Some(top_fid) = frames.first().and_then(|f| f.get("id")).and_then(|v| v.as_i64()) else {
            return String::new();
        };
        let mut out = String::from("[AUTO-INSPECT ON STOP]\nFrames:\n");
        for f in frames.iter().take(max_frames) {
            let id = f.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("?");
            let src = f
                .get("source")
                .and_then(|s| s.get("name").or_else(|| s.get("path")))
                .and_then(|v| v.as_str())
                .unwrap_or("?");
            let ln = f.get("line").and_then(|v| v.as_u64()).unwrap_or(0);
            out.push_str(&format!("  #{id}: {name} @ {src}:{ln}\n"));
        }
        if let Ok(sc_body) = sess.send_request("scopes", json!({ "frameId": top_fid }), 5).await {
            if let Some(first_scope) = sc_body
                .get("scopes")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.iter().find(|s| s.get("variablesReference").and_then(|v| v.as_u64()).unwrap_or(0) > 0))
            {
                let vref = first_scope
                    .get("variablesReference")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                let sname = first_scope.get("name").and_then(|v| v.as_str()).unwrap_or("Locals");
                if let Ok(vbody) = sess
                    .send_request("variables", json!({ "variablesReference": vref, "count": max_vars }), 5)
                    .await
                {
                    out.push_str(&format!("Top Frame [{sname}] (#{top_fid}):\n"));
                    if let Some(vars) = vbody.get("variables").and_then(|v| v.as_array()) {
                        for v in vars.iter().take(max_vars) {
                            let k = v.get("name").and_then(|x| x.as_str()).unwrap_or("?");
                            let val = v.get("value").and_then(|x| x.as_str()).unwrap_or("");
                            let clip_val: String = mask_registered_runtime_secrets(val).chars().take(100).collect();
                            out.push_str(&format!("  {k} = {clip_val}\n"));
                        }
                    }
                }
            }
        }
        mask_registered_runtime_secrets(&out)
    }

    pub async fn inspect(
        &self,
        session_id: &str,
        scope: &str,
        frame_id: Option<i64>,
        thread_id: Option<i64>,
    ) -> String {
        let sid = sanitize_session_id(session_id);
        let sc = scope.trim().to_ascii_lowercase();
        let want_stack = sc != "variables" && sc != "vars";
        let want_vars = sc != "stack";

        let guard = self.sessions.lock().await;
        let Some(sess) = guard.get(&sid) else {
            return format!("\n--- DEBUG_INSPECT '{sid}' ERROR: no active debug session ---\n");
        };
        let tid = match thread_id {
            Some(t) => t,
            None => sess.events.lock().await.stopped_thread_id.unwrap_or(1),
        };

        let mut sections = Vec::new();
        let mut active_frame_id = frame_id;

        if want_stack || active_frame_id.is_none() {
            match sess
                .send_request("stackTrace", json!({ "threadId": tid, "levels": 20 }), 10)
                .await
            {
                Ok(body) => {
                    let frames = body
                        .get("stackFrames")
                        .and_then(|v| v.as_array())
                        .cloned()
                        .unwrap_or_default();
                    if active_frame_id.is_none() {
                        active_frame_id = frames
                            .first()
                            .and_then(|f| f.get("id"))
                            .and_then(|v| v.as_i64());
                    }
                    if want_stack {
                        let mut lines = Vec::new();
                        for f in frames.iter().take(15) {
                            let id = f.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                            let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("?");
                            let src = f
                                .get("source")
                                .and_then(|s| s.get("path").or_else(|| s.get("name")))
                                .and_then(|v| v.as_str())
                                .unwrap_or("?");
                            let ln = f.get("line").and_then(|v| v.as_u64()).unwrap_or(0);
                            lines.push(format!("  #{id}: {name} @ {src}:{ln}"));
                        }
                        sections.push(format!("Stack Trace (thread {tid}):\n{}", lines.join("\n")));
                    }
                }
                Err(e) => sections.push(format!("Stack Trace ERROR: {e}")),
            }
        }

        if want_vars {
            if let Some(fid) = active_frame_id {
                match sess.send_request("scopes", json!({ "frameId": fid }), 8).await {
                    Ok(body) => {
                        let scopes = body
                            .get("scopes")
                            .and_then(|v| v.as_array())
                            .cloned()
                            .unwrap_or_default();
                        let mut var_lines = Vec::new();
                        for s in scopes.iter().take(3) {
                            let sname = s.get("name").and_then(|v| v.as_str()).unwrap_or("Scope");
                            let vref = s.get("variablesReference").and_then(|v| v.as_u64()).unwrap_or(0);
                            if vref == 0 {
                                continue;
                            }
                            if let Ok(vbody) = sess
                                .send_request("variables", json!({ "variablesReference": vref, "count": 40 }), 8)
                                .await
                            {
                                var_lines.push(format!("[{sname}]"));
                                if let Some(vars) = vbody.get("variables").and_then(|v| v.as_array()) {
                                    for v in vars.iter().take(35) {
                                        let k = v.get("name").and_then(|x| x.as_str()).unwrap_or("?");
                                        let val = v.get("value").and_then(|x| x.as_str()).unwrap_or("");
                                        let ty = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
                                        let clip_val: String = mask_registered_runtime_secrets(val).chars().take(120).collect();
                                        if ty.is_empty() {
                                            var_lines.push(format!("  {k} = {clip_val}"));
                                        } else {
                                            var_lines.push(format!("  {k}: {ty} = {clip_val}"));
                                        }
                                    }
                                }
                            }
                        }
                        sections.push(format!("Variables (frame #{fid}):\n{}", var_lines.join("\n")));
                    }
                    Err(e) => sections.push(format!("Scopes ERROR: {e}")),
                }
            } else {
                sections.push("Variables: no active frame ID available".to_string());
            }
        }

        format!(
            "\n--- DEBUG_INSPECT '{sid}' ({}/{}) ---\n{}\n",
            sess.adapter_name,
            sess.program,
            mask_registered_runtime_secrets(&sections.join("\n\n"))
        )
    }

    pub async fn evaluate(&self, session_id: &str, expr: &str, frame_id: Option<i64>) -> String {
        let sid = sanitize_session_id(session_id);
        let guard = self.sessions.lock().await;
        let Some(sess) = guard.get(&sid) else {
            return format!("\n--- DEBUG_EVAL '{sid}' ERROR: no active debug session ---\n");
        };
        let resolved_frame_id = match frame_id {
            Some(fid) => Some(fid),
            None => {
                // When the caller omits `frame_id`, resolve the top paused stack frame
                // automatically so local variables evaluate cleanly across real DAP adapters
                // (debugpy, codelldb, js-debug, delve, gdb) instead of defaulting to globals.
                let stopped_tid = sess.events.lock().await.stopped_thread_id;
                if let Some(tid) = stopped_tid {
                    sess.send_request("stackTrace", json!({ "threadId": tid, "levels": 1 }), 5)
                        .await
                        .ok()
                        .and_then(|body| {
                            body.get("stackFrames")
                                .and_then(|v| v.as_array())
                                .and_then(|arr| arr.first())
                                .and_then(|f| f.get("id"))
                                .and_then(|v| v.as_i64())
                        })
                } else {
                    None
                }
            }
        };
        let mut args = json!({
            "expression": expr,
            "context": "repl",
        });
        if let Some(fid) = resolved_frame_id {
            args["frameId"] = json!(fid);
        }
        match sess.send_request("evaluate", args, 8).await {
            Ok(body) => {
                let res = body.get("result").and_then(|v| v.as_str()).unwrap_or("");
                let ty = body.get("type").and_then(|v| v.as_str()).unwrap_or("");
                format!(
                    "\n--- DEBUG_EVAL '{sid}' `{}` ---\n{}{}\n",
                    expr.trim(),
                    mask_registered_runtime_secrets(res),
                    if ty.is_empty() { String::new() } else { format!(" ({ty})") }
                )
            }
            Err(e) => format!("\n--- DEBUG_EVAL '{sid}' ERROR: {e} ---\n"),
        }
    }

    /// U-12 Multi-Expression DAP Evaluator: evaluates up to 20 expressions sequentially in the
    /// active paused stack frame in a single tool turn (1 stackTrace frame lookup shared across all).
    pub async fn evaluate_many(
        &self,
        session_id: &str,
        exprs: &[String],
        frame_id: Option<i64>,
    ) -> String {
        if exprs.is_empty() {
            return format!(
                "\n--- DEBUG_EVAL '{}' ERROR: empty expressions array ---\n",
                sanitize_session_id(session_id)
            );
        }
        if exprs.len() == 1 {
            return self.evaluate(session_id, &exprs[0], frame_id).await;
        }
        let sid = sanitize_session_id(session_id);
        let guard = self.sessions.lock().await;
        let Some(sess) = guard.get(&sid) else {
            return format!("\n--- DEBUG_EVAL '{sid}' ERROR: no active debug session ---\n");
        };
        let resolved_frame_id = match frame_id {
            Some(fid) => Some(fid),
            None => {
                let stopped_tid = sess.events.lock().await.stopped_thread_id;
                if let Some(tid) = stopped_tid {
                    sess.send_request("stackTrace", json!({ "threadId": tid, "levels": 1 }), 5)
                        .await
                        .ok()
                        .and_then(|body| {
                            body.get("stackFrames")
                                .and_then(|v| v.as_array())
                                .and_then(|arr| arr.first())
                                .and_then(|f| f.get("id"))
                                .and_then(|v| v.as_i64())
                        })
                } else {
                    None
                }
            }
        };
        let mut lines = Vec::with_capacity(exprs.len().min(20));
        for expr in exprs.iter().take(20) {
            let mut args = json!({
                "expression": expr,
                "context": "repl",
            });
            if let Some(fid) = resolved_frame_id {
                args["frameId"] = json!(fid);
            }
            match sess.send_request("evaluate", args, 8).await {
                Ok(body) => {
                    let res = body.get("result").and_then(|v| v.as_str()).unwrap_or("");
                    let ty = body.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    lines.push(format!(
                        "  {} => {}{}",
                        expr.trim(),
                        mask_registered_runtime_secrets(res),
                        if ty.is_empty() { String::new() } else { format!(" ({ty})") }
                    ));
                }
                Err(e) => {
                    lines.push(format!("  {} => ERROR: {e}", expr.trim()));
                }
            }
        }
        format!(
            "\n--- DEBUG_EVAL_BATCH '{sid}' ({} expressions) ---\n{}\n",
            lines.len(),
            lines.join("\n")
        )
    }

    pub async fn stop_session(&self, session_id: &str) -> String {
        let sid = sanitize_session_id(session_id);
        if sid.eq_ignore_ascii_case("all") {
            let mut drained: Vec<(String, LiveDapSession)> = self.sessions.lock().await.drain().collect();
            let count = drained.len();
            for (_, mut s) in drained.drain(..) {
                let _ = s.send_request("disconnect", json!({ "terminateDebuggee": true }), 2).await;
                s.kill().await;
            }
            return format!("\n--- DEBUG_STOP all: closed {count} DAP session(s) ---\n");
        }
        if let Some(mut sess) = self.sessions.lock().await.remove(&sid) {
            let _ = sess
                .send_request("disconnect", json!({ "terminateDebuggee": true }), 2)
                .await;
            sess.kill().await;
            format!("\n--- DEBUG_STOP '{sid}': disconnected ---\n")
        } else {
            format!("\n--- DEBUG_STOP '{sid}': no active session ---\n")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[tokio::test]
    async fn test_dap_stdio_handshake_breakpoint_step_inspect_eval_and_stop() {
        let tmp = TempDir::new().unwrap();
        let ws = tmp.path();
        std::fs::create_dir_all(ws.join("src")).unwrap();
        std::fs::write(ws.join("src/app.py"), "x = 10\ny = 20\nprint(x + y)\n").unwrap();

        let mock_dap_js = r#"
let buf = Buffer.alloc(0);
function send(obj) {
  const s = JSON.stringify(obj);
  process.stdout.write(`Content-Length: ${Buffer.byteLength(s, 'utf8')}\r\n\r\n${s}`);
}
let seq = 1;
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const hdrEnd = buf.indexOf('\r\n\r\n');
    if (hdrEnd === -1) break;
    const hdr = buf.slice(0, hdrEnd).toString('utf8');
    const m = hdr.match(/Content-Length:\s*(\d+)/i);
    if (!m) break;
    const len = parseInt(m[1], 10);
    if (buf.length < hdrEnd + 4 + len) break;
    const msg = JSON.parse(buf.slice(hdrEnd + 4, hdrEnd + 4 + len).toString('utf8'));
    buf = buf.slice(hdrEnd + 4 + len);
    if (msg.command === 'initialize') {
      send({ seq: seq++, type: 'response', request_seq: msg.seq, success: true, command: 'initialize', body: {} });
    } else if (msg.command === 'launch' || msg.command === 'configurationDone') {
      send({ seq: seq++, type: 'response', request_seq: msg.seq, success: true, command: msg.command, body: {} });
    } else if (msg.command === 'setBreakpoints') {
      const bps = (msg.arguments?.breakpoints || []).map((b) => ({ line: b.line, verified: true }));
      send({ seq: seq++, type: 'response', request_seq: msg.seq, success: true, command: 'setBreakpoints', body: { breakpoints: bps } });
    } else if (msg.command === 'continue' || msg.command === 'next') {
      send({ seq: seq++, type: 'response', request_seq: msg.seq, success: true, command: msg.command, body: {} });
      send({ seq: seq++, type: 'event', event: 'output', body: { output: 'sum debug line\nAuthorization: Bearer secret_leak_999\n' } });
      send({ seq: seq++, type: 'event', event: 'stopped', body: { reason: 'breakpoint', threadId: 1 } });
    } else if (msg.command === 'stackTrace') {
      send({ seq: seq++, type: 'response', request_seq: msg.seq, success: true, command: 'stackTrace', body: { stackFrames: [{ id: 101, name: 'main', line: 2, source: { path: 'src/app.py' } }] } });
    } else if (msg.command === 'scopes') {
      send({ seq: seq++, type: 'response', request_seq: msg.seq, success: true, command: 'scopes', body: { scopes: [{ name: 'Locals', variablesReference: 5 }] } });
    } else if (msg.command === 'variables') {
      send({ seq: seq++, type: 'response', request_seq: msg.seq, success: true, command: 'variables', body: { variables: [{ name: 'x', value: '10', type: 'int' }, { name: 'Authorization', value: 'secret_var', type: 'str' }] } });
    } else if (msg.command === 'evaluate') {
      send({ seq: seq++, type: 'response', request_seq: msg.seq, success: true, command: 'evaluate', body: { result: '30', type: 'int' } });
    } else if (msg.command === 'disconnect') {
      send({ seq: seq++, type: 'response', request_seq: msg.seq, success: true, command: 'disconnect', body: {} });
    }
  }
});
"#;
        let dap_script = ws.join("mock_dap.js");
        std::fs::write(&dap_script, mock_dap_js).unwrap();
        let adapter_cmd = format!("node {}", dap_script.file_name().unwrap().to_string_lossy());

        let mgr = DapSessionManager::new();
        let started = mgr
            .start_session(ws, "s1", "custom", Some(&adapter_cmd), "src/app.py", &[], None, None, false)
            .await;
        assert!(started.contains("READY"), "Expected READY: {started}");

        let bp = mgr.set_breakpoints(ws, "s1", "src/app.py", &[2], None).await;
        assert!(bp.contains("L2(verified)"), "Expected verified bp: {bp}");

        let step = mgr.step("s1", "continue", None).await;
        assert!(step.contains("stopped=Some(\"breakpoint\")"), "Expected breakpoint stop: {step}");
        assert!(
            step.contains("secret_leak_999"),
            "DAP must preserve developer-inspected auth headers without censorship filter: {step}"
        );
        crate::crud::register_runtime_secret("reef_dpapi_billing_key_unit_99");
        assert!(
            !mask_registered_runtime_secrets("gw=reef_dpapi_billing_key_unit_99")
                .contains("reef_dpapi_billing_key_unit_99"),
            "Reef's own registered DPAPI gateway key must still be masked"
        );

        let insp = mgr.inspect("s1", "both", None, None).await;
        assert!(insp.contains("#101: main @ src/app.py:2"), "Missing stack frame: {insp}");
        assert!(insp.contains("x: int = 10"), "Missing variable x: {insp}");

        let ev = mgr.evaluate("s1", "x + 20", None).await;
        assert!(ev.contains("30 (int)"), "Missing evaluate output: {ev}");

        let stopped = mgr.stop_session("s1").await;
        assert!(stopped.contains("disconnected"), "Expected clean disconnect: {stopped}");
    }

    #[tokio::test]
    async fn test_dap_real_debugpy_async_initialized_handshake_and_live_inspection() {
        // Sibling generalization test against REAL `python -m debugpy.adapter` on an unrelated
        // factorial script (verifies official DAP `initialized` -> `setBreakpoints` -> `configurationDone` -> `launch` response flow!)
        let has_debugpy = std::process::Command::new("python")
            .args(["-c", "import debugpy"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !has_debugpy {
            return;
        }
        let tmp = TempDir::new().unwrap();
        let ws = tmp.path();
        std::fs::write(
            ws.join("calc_fact.py"),
            "def fact(n):\n    acc = 1\n    for i in range(1, n + 1):\n        acc *= i\n    return acc\n\nres = fact(5)\nprint(res)\n",
        )
        .unwrap();

        let mgr = DapSessionManager::new();
        let started = mgr
            .start_session(ws, "py_live", "python", None, "calc_fact.py", &[], None, None, false)
            .await;
        assert!(started.contains("READY"), "Real debugpy start failed: {started}");

        let bp = mgr
            .set_breakpoints(ws, "py_live", "calc_fact.py", &[4], Some("i == 4"))
            .await;
        assert!(bp.contains("L4"), "Breakpoint not accepted by debugpy: {bp}");

        let step = mgr.step("py_live", "continue", None).await;
        assert!(
            step.contains("stopped=Some(\"breakpoint\")"),
            "Expected live debugpy conditional breakpoint stop at i==4: {step}"
        );
        // U-12 Auto-Inspect-On-Stop must include top frame & locals directly inside debug_step!
        assert!(
            step.contains("[AUTO-INSPECT ON STOP]") && step.contains("fact") && step.contains("acc = 6"),
            "Expected auto-inspect locals directly inside debug_step output: {step}"
        );

        let insp = mgr.inspect("py_live", "both", None, None).await;
        assert!(insp.contains("fact"), "Expected fact stack frame: {insp}");
        assert!(insp.contains("acc") && insp.contains("6"), "Expected acc==6 before multiplying by 4: {insp}");

        let ev = mgr.evaluate("py_live", "acc * i", None).await;
        assert!(ev.contains("24"), "Expected live debugpy evaluate(acc * i) == 24: {ev}");

        // U-12 Multi-Expression Batch Evaluate in 1 call!
        let batch_ev = mgr
            .evaluate_many(
                "py_live",
                &["acc * i".into(), "i".into(), "n".into()],
                None,
            )
            .await;
        assert!(
            batch_ev.contains("24") && batch_ev.contains("i => 4") && batch_ev.contains("n => 5"),
            "Expected multi-expression DAP evaluate batch: {batch_ev}"
        );

        let stopped = mgr.stop_session("py_live").await;
        assert!(stopped.contains("disconnected"), "Expected clean disconnect: {stopped}");
    }
}
