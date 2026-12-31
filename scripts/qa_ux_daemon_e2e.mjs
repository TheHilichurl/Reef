#!/usr/bin/env node
/**
 * Reef IDE Permanent Live-Daemon UX E2E Regression Suite (Zero API Cost)
 * Runs the compiled `reef.exe` daemon in an isolated temp environment against a local Mock
 * OpenAI-Compatible SSE server to verify all 10 end-to-end backend/harness UX guarantees.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import http from "node:http";
import cp from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(__filename), "..");
const REEF_EXE =
  fs.existsSync(path.join(REPO, "target", "release", "reef.exe"))
    ? path.join(REPO, "target", "release", "reef.exe")
    : path.join(REPO, "target", "debug", "reef.exe");

if (!fs.existsSync(REEF_EXE)) {
  console.error("ERROR: reef.exe not found in target/release or target/debug. Build first.");
  process.exit(1);
}

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "reef-qa-daemon-e2e-"));
const CFG_ROOT = path.join(TMP_ROOT, "app");
const GLOBAL_SESS = path.join(TMP_ROOT, "global-sessions");
const WS_VI = path.join(TMP_ROOT, "Dự Án Tiếng Việt (1)");
const WS_EN = path.join(TMP_ROOT, "sample-api");
const PIPE_NAME = `\\\\.\\pipe\\reef_mcp_qa_${Date.now().toString(36)}_${process.pid}`;

fs.mkdirSync(path.join(CFG_ROOT, "config"), { recursive: true });
fs.mkdirSync(GLOBAL_SESS, { recursive: true });
fs.mkdirSync(WS_VI, { recursive: true });
fs.mkdirSync(WS_EN, { recursive: true });
fs.writeFileSync(path.join(WS_VI, "xin_chào.txt"), "Nội dung ban đầu của tệp tiếng Việt.\nDòng số 2.\n", "utf8");
fs.writeFileSync(path.join(WS_EN, "app.js"), "export const v = 1;\n", "utf8");

const recordedRequests = [];
let mockHandler = null;

function sseHeaders(res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
}

function writeSseChunk(res, obj) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

function sendSimpleTextSse(res, text, model = "mock/model-a") {
  sseHeaders(res);
  writeSseChunk(res, {
    id: "chatcmpl_mock",
    object: "chat.completion.chunk",
    model,
    choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
  });
  writeSseChunk(res, {
    id: "chatcmpl_mock",
    object: "chat.completion.chunk",
    model,
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    usage: { prompt_tokens: 420, completion_tokens: 35, total_tokens: 455 },
  });
  res.write("data: [DONE]\n\n");
  res.end();
}

function sendToolCallSse(res, callId, fnName, argsObj, model = "mock/model-a") {
  sseHeaders(res);
  writeSseChunk(res, {
    id: "chatcmpl_tool",
    object: "chat.completion.chunk",
    model,
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: callId,
              type: "function",
              function: { name: fnName, arguments: JSON.stringify(argsObj) },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  });
  writeSseChunk(res, {
    id: "chatcmpl_tool",
    object: "chat.completion.chunk",
    model,
    choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 480, completion_tokens: 40, total_tokens: 520 },
  });
  res.write("data: [DONE]\n\n");
  res.end();
}

const mockServer = http.createServer((req, res) => {
  if (req.url === "/v1/models") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "mock/model-a", object: "model" }, { id: "mock/model-b", object: "model" }] }));
    return;
  }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
    recordedRequests.push({ ts: Date.now(), url: req.url, body });
    if (mockHandler) mockHandler(req, res, body);
    else sendSimpleTextSse(res, "Default mock response.", body.model);
  });
});

await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
const mockPort = mockServer.address().port;

const sysDefault = fs.readFileSync(path.join(REPO, "config", "system.default.toml"), "utf8")
  .replace(/orchestrator_provider\s*=\s*"[^"]*"/, 'orchestrator_provider = "mock"')
  .replace(/orchestrator_model\s*=\s*"[^"]*"/, 'orchestrator_model = "mock/model-a"')
  .replace(/worker_provider\s*=\s*"[^"]*"/, 'worker_provider = "mock"')
  .replace(/worker_model\s*=\s*"[^"]*"/, 'worker_model = "mock/model-b"');
fs.writeFileSync(path.join(CFG_ROOT, "config", "system.toml"), sysDefault, "utf8");
fs.writeFileSync(
  path.join(CFG_ROOT, "config", "providers.toml"),
  `[[endpoints]]
id = "mock"
display_name = "Local Mock"
base_url = "http://127.0.0.1:${mockPort}/v1"
protocol = "open_ai_compat"
auth_scheme = "bearer"
api_key_env = "REEF_QA_MOCK_KEY"
default_model = "mock/model-a"
models = ["mock/model-a", "mock/model-b"]
enabled = true

[[endpoints.discovered_models]]
id = "mock/model-a"
name = "Mock Model A"
family = "deepseek"
context_window = 200000

[[endpoints.discovered_models]]
id = "mock/model-b"
name = "Mock Model B"
family = "glm"
context_window = 200000
`,
  "utf8"
);
fs.writeFileSync(path.join(CFG_ROOT, "config", "mcp_servers.json"), '{"mcpServers":{}}', "utf8");

function spawnDaemon() {
  const proc = cp.spawn(REEF_EXE, ["daemon", "--pipe", PIPE_NAME], {
    cwd: CFG_ROOT,
    env: {
      ...process.env,
      REEF_WORKSPACE: CFG_ROOT,
      REEF_GLOBAL_SESSIONS_DIR: GLOBAL_SESS,
      REEF_QA_MOCK_KEY: "mock_key_local_123",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stderrBuf = "";
  proc.stderr.on("data", (d) => { stderrBuf += d.toString("utf8"); });
  proc._getStderr = () => stderrBuf;
  return proc;
}

function callPipe(toolName, args = {}, onNotify = null, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const sock = net.createConnection(PIPE_NAME);
    const id = Math.floor(Math.random() * 1e9);
    let buf = "";
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        sock.destroy();
        reject(new Error(`Timeout calling ${toolName}`));
      }
    }, timeoutMs);
    sock.on("connect", () => {
      sock.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: toolName, arguments: args } }) + "\n");
    });
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.method === "notifications/reef/event" && onNotify) {
          onNotify(msg.params?.data || msg.params);
          continue;
        }
        if (msg.id === id) {
          settled = true;
          clearTimeout(timer);
          sock.end();
          if (msg.error) return reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          const txt = msg.result?.content?.[0]?.text;
          try { resolve(txt ? JSON.parse(txt) : msg.result); } catch { resolve(txt || msg.result); }
        }
      }
    });
    sock.on("error", (err) => { if (!settled) { settled = true; clearTimeout(timer); reject(err); } });
    sock.on("close", () => { if (!settled) { settled = true; clearTimeout(timer); reject(new Error(`Pipe closed early on ${toolName}`)); } });
  });
}

async function waitDaemonReady() {
  for (let i = 0; i < 40; i++) {
    try { return await callPipe("list_capabilities", {}, null, 1500); } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
  throw new Error("Isolated daemon failed to start. stderr=" + (daemon._getStderr ? daemon._getStderr() : ""));
}

const results = {};
const failures = [];
function record(name, passed, detail) {
  results[name] = { passed: !!passed, detail };
  if (!passed) failures.push({ check: name, detail });
}

let daemon = spawnDaemon();
try {
  await waitDaemonReady();

  // E2E_01: Restart config & active_model persistence
  await callPipe("set_runtime_config", {
    active_model: "mock/model-b",
    active_effort: "medium",
    prompt_delivery_mode: "direct",
    ui_theme: "crimson",
    ui_bg: "#0b1220",
    ui_style: "pixel",
  });
  daemon.kill();
  await new Promise((r) => setTimeout(r, 600));
  daemon = spawnDaemon();
  const capsAfterRestart = await waitDaemonReady();
  record(
    "E2E_01_restart_config_persistence",
    capsAfterRestart.active_model === "mock/model-b" &&
      capsAfterRestart.active_effort === "medium" &&
      capsAfterRestart.prompt_delivery_mode === "direct" &&
      capsAfterRestart.ui_theme === "crimson" &&
      capsAfterRestart.ui_bg === "#0b1220" &&
      capsAfterRestart.ui_style === "pixel" &&
      !!capsAfterRestart.config_root,
    { active_model: capsAfterRestart.active_model, active_effort: capsAfterRestart.active_effort, ui_style: capsAfterRestart.ui_style }
  );

  // E2E_02: Stop during blocking shell command -> fast abort + 0 zombie + 0 cancelled prompt leak
  const shellMarker = `REEF_QA_SLEEP_${Date.now()}`;
  let e2e02Step = 99;
  mockHandler = (req, res, body) => {
    e2e02Step++;
    if (e2e02Step === 1) {
      sendToolCallSse(res, "call_sleep_1", "run_cmd", { command: `Write-Output '${shellMarker}'; Start-Sleep -Seconds 25` }, body.model);
    } else {
      sendSimpleTextSse(res, "Clean next turn response.", body.model);
    }
  };
  const sidStop = "sess_stop_qa";
  await callPipe("agent_run", { workspace: WS_EN, session_id: sidStop, model: "mock/model-a", prompt: "Baseline turn one" });
  e2e02Step = 0;
  recordedRequests.length = 0;
  const runPromise = callPipe("agent_run", { workspace: WS_EN, session_id: sidStop, model: "mock/model-a", prompt: "CANCELLED_SECRET_PROMPT_QA" })
    .then(() => ({ status: "ok" }))
    .catch((e) => ({ status: "err", msg: e.message }));
  await new Promise((r) => setTimeout(r, 900));
  const stopT0 = Date.now();
  await callPipe("cancel_job", { session_id: sidStop });
  const stopOutcome = await runPromise;
  const stopElapsedMs = Date.now() - stopT0;
  await new Promise((r) => setTimeout(r, 300));
  const psCheck = cp.execFileSync(
    "powershell.exe",
    ["-NoProfile", "-Command", `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine -like '*${shellMarker}*' }).Count`],
    { encoding: "utf8" }
  ).trim();
  recordedRequests.length = 0;
  await callPipe("agent_run", { workspace: WS_EN, session_id: sidStop, model: "mock/model-a", prompt: "Fresh follow-up" });
  const leakedCancelled = JSON.stringify(recordedRequests[0]?.body?.messages || []).includes("CANCELLED_SECRET_PROMPT_QA");
  record(
    "E2E_02_stop_shell_abort_zero_zombie_zero_leak",
    stopOutcome.status === "err" && stopElapsedMs < 3500 && psCheck === "0" && !leakedCancelled,
    { stopElapsedMs, zombieCount: Number(psCheck), leakedCancelled }
  );

  // E2E_03: Stop after file write preserves file + injects [CANCELLED BY USER] boundary
  let e2e03Turn = 0;
  mockHandler = (req, res, body) => {
    e2e03Turn++;
    if (e2e03Turn === 1) {
      sendToolCallSse(res, "call_write_1", "file_write", { path: "edited_before_stop.txt", content: "saved work\n" }, body.model);
    } else if (e2e03Turn === 2) {
      sseHeaders(res);
      writeSseChunk(res, { id: "c", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: "Step 2..." }, finish_reason: null }] });
      const t = setTimeout(() => { try { res.end(); } catch {} }, 12000);
      res.on("close", () => clearTimeout(t));
    } else {
      sendSimpleTextSse(res, "New task done.", body.model);
    }
  };
  const sidEdit = "sess_edit_stop_qa";
  const editP = callPipe("agent_run", { workspace: WS_EN, session_id: sidEdit, model: "mock/model-a", prompt: "Edit then continue" })
    .then(() => ({ status: "ok" })).catch((e) => ({ status: "err", msg: e.message }));
  await new Promise((r) => setTimeout(r, 900));
  await callPipe("cancel_job", { session_id: sidEdit });
  await editP;
  recordedRequests.length = 0;
  await callPipe("agent_run", { workspace: WS_EN, session_id: sidEdit, model: "mock/model-a", prompt: "New unrelated task" });
  const fileExists = fs.existsSync(path.join(WS_EN, "edited_before_stop.txt"));
  const hasBoundary = JSON.stringify(recordedRequests[0]?.body?.messages || []).includes("[CANCELLED BY USER]");
  record("E2E_03_stop_after_file_edit_boundary", fileExists && hasBoundary, { fileExists, hasBoundary });

  // E2E_04: Live Mid-Turn Steering (steer_run)
  let e2e04Turn = 0, sawOrig = false, sawSteer = false;
  mockHandler = (req, res, body) => {
    e2e04Turn++;
    const dump = JSON.stringify(body.messages || []);
    if (e2e04Turn === 1) {
      sendToolCallSse(res, "call_steer_wait", "run_cmd", { command: "Start-Sleep -Milliseconds 1200; Write-Output 'OK'" }, body.model);
    } else {
      sawOrig = dump.includes("ORIGINAL_MAIN_TASK");
      sawSteer = dump.includes("ALSO_ADD_UNIT_TEST_STEER");
      sendSimpleTextSse(res, "Completed both original and steered work.", body.model);
    }
  };
  const steerEvents = [];
  const sidSteer = "sess_steer_qa";
  const steerP = callPipe("agent_run", { workspace: WS_EN, session_id: sidSteer, model: "mock/model-a", prompt: "ORIGINAL_MAIN_TASK" }, (ev) => {
    if (ev?.event === "steering_applied") steerEvents.push(ev);
  });
  await new Promise((r) => setTimeout(r, 450));
  const steerAck = await callPipe("steer_run", { session_id: sidSteer, queue_item_id: "q1", prompt: "ALSO_ADD_UNIT_TEST_STEER" });
  await steerP;
  record("E2E_04_live_steering_mid_turn", steerAck.injected === true && sawOrig && sawSteer && steerEvents.length === 1, { steerAck, sawOrig, sawSteer, steerEvents: steerEvents.length });

  // E2E_05: Unicode workspace + global history + per-workspace auto-resume
  mockHandler = (req, res, body) => {
    const dump = JSON.stringify(body.messages || []);
    if (dump.includes("READ_VI_FILE") && !dump.includes("Nội dung ban đầu")) {
      sendToolCallSse(res, "call_read_vi", "read_file", { path: "xin_chào.txt" }, body.model);
    } else {
      sendSimpleTextSse(res, "Đã đọc xong tệp tiếng Việt thành công.", body.model);
    }
  };
  const sidVi = "sess_vi_qa";
  const viRes = await callPipe("agent_run", { workspace: WS_VI, session_id: sidVi, model: "mock/model-a", prompt: "READ_VI_FILE xin_chào.txt" });
  const listFromEn = await callPipe("sessions_list", { workspace: WS_EN, scope: "all" });
  const listFromVi = await callPipe("sessions_list", { workspace: WS_VI, scope: "all" });
  const viFromEn = (listFromEn.sessions || []).find((s) => s.session_id === sidVi);
  const crossLoad = await callPipe("session_load", { workspace: WS_EN, session_id: sidVi });
  record(
    "E2E_05_unicode_workspace_and_global_history",
    viRes.final_text.includes("thành công") && !!viFromEn && viFromEn.is_current_workspace === false && listFromVi.last_workspace_session_id === sidVi && listFromEn.last_workspace_session_id !== sidVi && (crossLoad.messages || []).length >= 2,
    { viLast: listFromVi.last_workspace_session_id, enLast: listFromEn.last_workspace_session_id, crossMsgs: (crossLoad.messages || []).length }
  );

  // E2E_06: Raw <ask_user> XML stripped & emitted
  mockHandler = (req, res, body) => sendSimpleTextSse(res, "Chốt:\n\n<ask_user>\n<question>Chọn file?</question>\n<options>\n<option>a.rs</option>\n<option>b.rs</option>\n</options>\n</ask_user>", body.model);
  const askEvents = [];
  const askRes = await callPipe("agent_run", { workspace: WS_EN, session_id: "sess_xml_qa", model: "mock/model-a", prompt: "Plan" }, (ev) => {
    if (ev?.event === "ask_user") askEvents.push(ev);
  });
  record("E2E_06_raw_xml_ask_user_stripped", askEvents.length === 1 && !String(askRes.final_text || "").includes("<ask_user"), { askCount: askEvents.length });

  // E2E_07: Simultaneous 2-window streaming zero cross-talk
  mockHandler = (req, res, body) => {
    const isW1 = JSON.stringify(body.messages || []).includes("WIN1_PROMPT");
    sseHeaders(res);
    let step = 0;
    const iv = setInterval(() => {
      step++;
      if (step <= 3) {
        writeSseChunk(res, { id: "w", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: (isW1 ? "W1_" : "W2_") + step + " " }, finish_reason: null }] });
      } else {
        clearInterval(iv);
        writeSseChunk(res, { id: "w", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } });
        res.write("data: [DONE]\n\n");
        res.end();
      }
    }, isW1 ? 85 : 70);
    res.on("close", () => clearInterval(iv));
  };
  const w1Ev = [], w2Ev = [];
  const [w1, w2] = await Promise.all([
    callPipe("agent_run", { workspace: WS_EN, session_id: "sess_c1", model: "mock/model-a", prompt: "WIN1_PROMPT" }, (e) => w1Ev.push(e)),
    callPipe("agent_run", { workspace: WS_VI, session_id: "sess_c2", model: "mock/model-b", prompt: "WIN2_PROMPT" }, (e) => w2Ev.push(e)),
  ]);
  const s1 = w1Ev.filter((e) => e?.event === "stream" && e?.delta?.type === "text_delta").map((e) => e.delta.text).join("");
  const s2 = w2Ev.filter((e) => e?.event === "stream" && e?.delta?.type === "text_delta").map((e) => e.delta.text).join("");
  record("E2E_07_concurrent_2_windows_zero_crosstalk", s1.includes("W1_3") && s2.includes("W2_3") && !s1.includes("W2_") && !s2.includes("W1_") && w1.final_text.includes("W1_3") && w2.final_text.includes("W2_3"), { s1, s2 });

  // E2E_08: Transient HTTP 502 recovery
  let failOnce = 0;
  mockHandler = (req, res, body) => {
    failOnce++;
    if (failOnce === 1) { res.writeHead(502, { "Content-Type": "application/json" }); res.end('{"error":"Bad Gateway"}'); return; }
    sendSimpleTextSse(res, "Recovered after 502.", body.model);
  };
  const retryRes = await callPipe("agent_run", { workspace: WS_EN, session_id: "sess_502_qa", model: "mock/model-a", prompt: "Test 502" });
  record("E2E_08_transient_502_recovery", retryRes.final_text.includes("Recovered") && failOnce === 2, { attempts: failOnce });

  // E2E_09 (P1-3a regression): Staggered overlap where Window 1 emits streaming + JobCompleted RIGHT AS Window 2 starts!
  mockHandler = (req, res, body) => {
    const isW1 = JSON.stringify(body.messages || []).includes("STAGGER_W1");
    sseHeaders(res);
    let step = 0;
    const total = isW1 ? 5 : 4;
    const iv = setInterval(() => {
      step++;
      if (step <= total) {
        writeSseChunk(res, { id: "st", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: (isW1 ? "ALPHA_" : "BETA_") + step + " " }, finish_reason: null }] });
      } else {
        clearInterval(iv);
        writeSseChunk(res, { id: "st", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } });
        res.write("data: [DONE]\n\n");
        res.end();
      }
    }, isW1 ? 25 : 45);
    res.on("close", () => clearInterval(iv));
  };
  const st1 = [], st2 = [];
  const pSt1 = callPipe("agent_run", { workspace: WS_EN, session_id: "sess_st1", model: "mock/model-a", prompt: "STAGGER_W1" }, (e) => st1.push(e));
  await new Promise((r) => setTimeout(r, 90)); // Launch Window 2 right as Window 1 is finishing!
  const pSt2 = callPipe("agent_run", { workspace: WS_VI, session_id: "sess_st2", model: "mock/model-b", prompt: "STAGGER_W2" }, (e) => st2.push(e));
  await Promise.all([pSt1, pSt2]);
  const st2Text = st2.filter((e) => e?.event === "stream" && e?.delta?.type === "text_delta").map((e) => e.delta.text).join("");
  const st2CrossTalk = st2Text.includes("ALPHA_");
  const st2Complete = st2Text.includes("BETA_4") && st2.some((e) => e?.event === "job_completed");
  record("E2E_09_p1_3_staggered_overlap_zero_race", !st2CrossTalk && st2Complete, { st2Text, st2CrossTalk, st2Complete });

  // E2E_10 (P1-2 regression): set_runtime_config with model_efforts ONLY preserves active_model across restart!
  await callPipe("set_runtime_config", { active_model: "mock/model-b", active_effort: "high" });
  await callPipe("set_runtime_config", { model_efforts: { "mock/model-a": "low" } });
  daemon.kill();
  await new Promise((r) => setTimeout(r, 500));
  daemon = spawnDaemon();
  const capsP12 = await waitDaemonReady();
  const mA = (capsP12.endpoints || []).flatMap((e) => e.discovered_models || []).find((m) => m.id === "mock/model-a");
  record(
    "E2E_10_p1_2_model_effort_preserves_active_model",
    capsP12.active_model === "mock/model-b" && capsP12.active_effort === "high" && mA?.effort_override === "low",
    { active_model: capsP12.active_model, active_effort: capsP12.active_effort, modelAEffort: mA?.effort_override }
  );

  // E2E_11 (v1.5.6): Unlimited Tool Turns — prove a run executing 66 distinct tool turns (> old 64 cap) completes cleanly!
  let deepTurn = 0;
  mockHandler = (req, res, body) => {
    deepTurn++;
    if (deepTurn <= 66) {
      // Unique distinct file_write calls so identical-loop detector stays idle while exercising >64 real tool turns!
      sendToolCallSse(
        res,
        `call_deep_${deepTurn}`,
        "file_write",
        { path: `deep_steps/step_${deepTurn}.txt`, content: `turn=${deepTurn}\n` },
        body.model
      );
    } else {
      sendSimpleTextSse(res, `UNLIMITED_TURNS_OK_66`, body.model);
    }
  };
  const deepRes = await callPipe(
    "agent_run",
    { workspace: WS_EN, session_id: "sess_unlimited_66", model: "mock/model-a", prompt: "Create 66 numbered step files in deep_steps/." },
    null,
    45000
  );
  record(
    "E2E_11_v156_unlimited_tool_turns_past_64",
    deepTurn === 67 && String(deepRes.final_text || "").includes("UNLIMITED_TURNS_OK_66") && fs.existsSync(path.join(WS_EN, "deep_steps", "step_66.txt")),
    { turnsExecuted: deepTurn, finalText: deepRes.final_text }
  );

  // E2E_12 (v1.5.6): Inline MCP JSON config creation/save + rich mcp_hub_list metadata
  const inlineCfg = JSON.stringify({
    mcpServers: {
      "inline-demo-srv": {
        command: "node",
        args: ["-e", "process.exit(0)"],
        env: { DEMO_MODE: "1" },
      },
    },
  });
  const saveImp = await callPipe("mcp_hub_import_json", { workspace: WS_EN, raw_json: inlineCfg, replace: true });
  const hubAfter = await callPipe("mcp_hub_list", { workspace: WS_EN });
  record(
    "E2E_12_v156_mcp_hub_inline_json_and_status_list",
    saveImp.ok === true &&
      Array.isArray(saveImp.imported) &&
      saveImp.imported.includes("inline-demo-srv") &&
      !!hubAfter.configured?.["inline-demo-srv"] &&
      typeof hubAfter.raw_json === "string" &&
      hubAfter.raw_json.includes("inline-demo-srv") &&
      typeof hubAfter.connected === "object",
    { imported: saveImp.imported, hasConfigured: !!hubAfter.configured?.["inline-demo-srv"], configPath: hubAfter.config_path }
  );
} finally {
  try { daemon.kill(); } catch {}
  try { mockServer.close(); } catch {}
  await new Promise((r) => setTimeout(r, 400));
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch {}
}

const summary = { passed: failures.length === 0, total: Object.keys(results).length, failed_count: failures.length, failures, results };
console.log(JSON.stringify(summary, null, 2));
process.exit(failures.length === 0 ? 0 : 1);
