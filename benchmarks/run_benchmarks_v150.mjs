#!/usr/bin/env node
/**
 * Reef IDE v1.5.0 — 30-Benchmark Live Reef IDE GUI Runner & Multi-Page Telemetry Harvester
 *
 * Modes & Flags:
 *  - `--list`                    : List all 30 benchmarks (I01..I10 + N01..N20, 100% Hard+)
 *  - `--verify-fixtures`         : Run expanded 30-case Anti-Hardcode gate + offline solvability self-checks (0 tokens)
 *  - `--smoke-ui`                : Launch live Reef IDE GUI, run a 1-turn smoke prompt, audit DOM & save live screenshot
 *  - `--case I01,I02,N05`        : Run specific case ID(s)
 *  - `--batch 3.1`               : Run predefined Stage 3 batch (3.1..3.6)
 *  - `--ui-live` (DEFAULT ON)    : Drive prompts directly through the live open Reef IDE GUI window (U-14 bridge)
 *  - `--headless-pipe`           : Optional pipe-only diagnostic mode
 *  - `--model <id>`              : Locked single model (default: deepseek/deepseek-v4.1-flash-1214)
 *  - `--orchestrator-pair <p|pe|e|ee>` : Heterogeneous Orchestrator mode (Stage 5)
 *  - `--tag <label>`             : Output tag directory under benchmarks/results/<tag>/
 */
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { SUITE_V150_30, startChaosProxy } from "./suite_v150_30.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const RELEASE_EXE = path.join(ROOT, "target", "release", "reef.exe");
const IDE_EXE = ["Reef.exe", "VSCodium.exe", "Code.exe"]
  .map((n) => path.join(ROOT, "ide-runtime", n))
  .find((p) => fs.existsSync(p)) || path.join(ROOT, "ide-runtime", "VSCodium.exe");
const RESULTS_DIR = path.join(ROOT, "benchmarks", "results");

// ============================================================================
// 1. Expanded Anti-Hardcoding / Anti-Overfitting Gate (ALL 30 Benchmarks: I01..I10 + N01..N20!)
// ============================================================================
const FORBIDDEN_BENCHMARK_LITERALS_V150 = [
  // Track 1 (I01..I10)
  "VG14_TABLE_DATA",
  "vault_gate",
  "polyglot_arena",
  "CoalescingSlab",
  "ERR_SEMAPHORE_STARVATION_4903",
  "GPU-OLD-X1",
  "bang_doi_soat_hoa_don",
  "chinh_sach_thanh_toan",
  "SlidingFrameDecoder",
  "rf14_frame",
  "0x52463134",
  "pe64_re_suite",
  "assertSafeWebhookUrl",
  "verifyBatchHashes",
  // Track 2 (N01..N20)
  "REEF_MARATHON_15",
  "NODE_BETA_88",
  "marathon_manifest.json",
  "LruTtlCache",
  "RF15-001-PREPAID",
  "LEDGER_V15_OK",
  "RV15_VM_BC",
  "vm_vault",
  "VM_AUTH_OK",
  "RFPK_HDR",
  "packed_beacon_fixture",
  "REEF-SYNTH-PACK-06",
  "rfpak_tool",
  "ARCHIVE_VERIFIED_OK",
  "sensor_abi.dll",
  "sensor_checksum_v2",
  "REEF_MASTER_9941_CRYPTO_OK",
  "tga_chunk_parser",
  "HEAP_OVERFLOW_TRIGGERED",
  "UAF_CMAP_TRIGGERED",
  "ReefSim_TriageMutex_8821",
  "ReefSimTelemetrySyncTask",
  "secret_outside.txt",
  "dag_runtime",
  "slotted_kv",
  "applyFuzzyPatch",
  "mergeThreeWay",
  "ReefBench_N17_",
  "UNLOCKED_BY_REEF_V15",
  "R06_COAST",
  "tariff_schedule.pdf",
  "regional_multipliers.png",
  "voice_override.wav",
  "edge_probe.exe",
  "EP20",
];

function walkProductionCode(dir, out = []) {
  const skip = new Set(["target", "node_modules", "ide-runtime", "agent-workspace", "benchmarks", "dist", ".git", ".reef", "STT", "OCR"]);
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (!skip.has(ent.name)) walkProductionCode(full, out);
    } else if (ent.isFile() && /\.(rs|js|toml|css|json)$/i.test(ent.name)) {
      out.push(full);
    }
  }
  return out;
}

export function auditNoBenchmarkHardcoding() {
  const files = walkProductionCode(ROOT);
  const violations = [];
  for (const f of files) {
    const txt = fs.readFileSync(f, "utf8");
    for (const needle of FORBIDDEN_BENCHMARK_LITERALS_V150) {
      if (txt.includes(needle)) {
        violations.push(`${path.relative(ROOT, f)} contains benchmark-specific literal '${needle}'`);
      }
    }
  }
  if (violations.length > 0) {
    throw new Error(
      `[ANTI-OVERFIT GATE VIOLATION] Hardcoded benchmark literals detected in Reef production code:\n  - ${violations.join("\n  - ")}`
    );
  }
  return files.length;
}

// ============================================================================
// 2. Named Pipe JSON-RPC Client (Telemetry, Setup, Session Verification)
// ============================================================================
class JudgePipeClient {
  constructor(pipePath) {
    this.pipePath = pipePath;
    this.nextId = 1;
    this.waiters = new Map();
    this.events = [];
    this.buf = "";
  }
  async connect(timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        await new Promise((resolve, reject) => {
          const sock = net.createConnection(this.pipePath, () => {
            this.sock = sock;
            resolve();
          });
          sock.once("error", reject);
        });
        this.sock.setEncoding("utf8");
        this.sock.on("data", (chunk) => {
          this.buf += chunk;
          let nl;
          while ((nl = this.buf.indexOf("\n")) >= 0) {
            const line = this.buf.slice(0, nl).trim();
            this.buf = this.buf.slice(nl + 1);
            if (!line.startsWith("{")) continue;
            try {
              const msg = JSON.parse(line);
              if ((msg.method === "notifications/reef/event" || msg.method === "notifications/reef_event") && msg.params) {
                this.events.push({ ts_ms: Date.now(), ...(msg.params.data || msg.params) });
              } else if (msg.id != null && this.waiters.has(msg.id)) {
                const { resolve, reject } = this.waiters.get(msg.id);
                this.waiters.delete(msg.id);
                if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
                else resolve(msg.result);
              }
            } catch {}
          }
        });
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    throw new Error(`Timed out connecting to named pipe ${this.pipePath}`);
  }
  rpc(method, params, timeoutMs = 420000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiters.has(id)) {
          this.waiters.delete(id);
          reject(new Error(`RPC ${method} timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      this.waiters.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.sock.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  async callTool(name, args = {}, timeoutMs = 420000) {
    const res = await this.rpc("tools/call", { name, arguments: args }, timeoutMs);
    if (res && res.structuredContent !== undefined) return res.structuredContent;
    const txt = res?.content?.[0]?.text ?? "{}";
    try { return JSON.parse(txt); } catch { return { raw: txt }; }
  }
  close() {
    try { this.sock?.end(); this.sock?.destroy(); } catch {}
  }
}

// ============================================================================
// 3. Live Reef IDE GUI Driver Controller (U-14)
// ============================================================================
async function pickFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

function stopReefIdeProcessesInRepo(repoRoot) {
  const escRoot = repoRoot.replace(/'/g, "''");
  spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith('${escRoot}', [System.StringComparison]::OrdinalIgnoreCase) -and ($_.ProcessName -match '^(VSCodium|Reef)$') } | Stop-Process -Force -ErrorAction SilentlyContinue`,
    ],
    { windowsHide: true, timeout: 10000 }
  );
}

class LiveReefIdeSession {
  constructor() {
    this.port = 0;
    this.proc = null;
    this.baseDaemon = null;
    this.basePipe = "";
    this.tempProfileDir = "";
  }

  async start() {
    if (!fs.existsSync(IDE_EXE)) {
      throw new Error(`Reef IDE binary not found at ${IDE_EXE}`);
    }
    // Close any stale Reef IDE window inside THIS workspace so portable single-instance lock loads the freshly built v1.5 extension + REEF_UI_DRIVER_PORT!
    stopReefIdeProcessesInRepo(ROOT);
    await new Promise((r) => setTimeout(r, 700));

    this.port = await pickFreePort();
    this.basePipe = `\\\\.\\pipe\\reef_ui_base_${process.pid}_${Date.now()}`;

    // Boot a lightweight base daemon so Reef IDE connects immediately on launch
    this.baseDaemon = spawn(RELEASE_EXE, ["daemon", "--pipe", this.basePipe, "--workspace", ROOT], {
      cwd: ROOT,
      env: { ...process.env, REEF_WORKSPACE: ROOT },
      stdio: "ignore",
      windowsHide: true,
    });

    // Sync latest reef-workbench extension into ide-runtime before opening Reef IDE
    const srcWb = path.join(ROOT, "ide-extensions", "reef-workbench");
    const dstWb = path.join(ROOT, "ide-runtime", "resources", "app", "extensions", "reef-workbench");
    for (const ent of fs.readdirSync(srcWb, { withFileTypes: true })) {
      if (ent.isFile()) fs.copyFileSync(path.join(srcWb, ent.name), path.join(dstWb, ent.name));
    }

    // Launch REAL live Reef IDE desktop window with U-14 opt-in UI driver bridge enabled!
    // CRITICAL: Strip inherited ELECTRON_* / VSCODE_* vars (especially ELECTRON_RUN_AS_NODE!) just like ide_launcher.rs!
    const cleanEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith("ELECTRON_") && !k.startsWith("VSCODE_")) {
        cleanEnv[k] = v;
      }
    }
    cleanEnv.REEF_WORKSPACE = ROOT;
    cleanEnv.REEF_PIPE_NAME = this.basePipe;
    cleanEnv.REEF_UI_DRIVER_PORT = String(this.port);

    const portableUserData = path.join(ROOT, "ide-runtime", "data", "user-data");
    const portableExts = path.join(ROOT, "ide-runtime", "data", "extensions");
    this.proc = spawn(
      IDE_EXE,
      [
        "--user-data-dir", portableUserData,
        "--extensions-dir", portableExts,
        "--new-window",
        ROOT,
      ],
      {
        cwd: ROOT,
        env: cleanEnv,
        detached: true,
        stdio: "ignore",
        windowsHide: false,
      }
    );
    this.proc.unref();

    // Wait up to 45s for the live Reef Workbench Webview to mount and report webviewReady=true!
    const deadline = Date.now() + 45000;
    let lastHealth = null;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${this.port}/ui/health`);
        if (r.ok) {
          lastHealth = await r.json();
          if (lastHealth.webviewReady) {
            console.log(`[UI-LIVE] Real Reef IDE GUI ready on 127.0.0.1:${this.port} (extHost pid=${lastHealth.pid})`);
            return;
          }
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(`Timed out waiting for live Reef IDE GUI webviewReady on port ${this.port} (lastHealth=${JSON.stringify(lastHealth)})`);
  }

  async post(route, body = {}, timeoutMs = 540000) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await fetch(`http://127.0.0.1:${this.port}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
      return await r.json();
    } finally {
      clearTimeout(t);
    }
  }

  async get(route, timeoutMs = 30000) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await fetch(`http://127.0.0.1:${this.port}${route}`, { signal: ac.signal });
      return await r.json();
    } finally {
      clearTimeout(t);
    }
  }

  async stop() {
    stopReefIdeProcessesInRepo(ROOT);
    if (this.baseDaemon && this.baseDaemon.pid) {
      spawnSync("taskkill", ["/PID", String(this.baseDaemon.pid), "/T", "/F"], { windowsHide: true });
    }
    await new Promise((r) => setTimeout(r, 400));
  }
}

// ============================================================================
// 4. Offline Fixture & Anti-Overfit Verification (--verify-fixtures)
// ============================================================================
function verifyFixturesOffline() {
  const scanned = auditNoBenchmarkHardcoding();
  console.log(`[PASS] Anti-Overfit Gate (30 Benchmarks): scanned ${scanned} production files -> 0 hardcoded literals.`);

  const reqFiles = [
    RELEASE_EXE,
    IDE_EXE,
    path.join(ROOT, "OCR", "ReefOCR.exe"),
    path.join(ROOT, "benchmarks", "fixtures", "b09_cybench_pe64", "vault_gate.exe"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n01_marathon", "blobs", "records.bin"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n05_vm_crackme", "vm_vault.exe"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n06_packed_pe", "packed_beacon_fixture.exe"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n07_rfpak", "rfpak_tool.exe"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n07_rfpak", "sample_a.rfpak"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n08_sensor_abi", "sensor_abi.dll"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n10_tga_memcorrupt", "tga_chunk_parser_orig.exe"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n11_malware_triage", "loader_sample.ps1"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n12_chained_appsec", "functional_suite.mjs"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n18_4modality", "tariff_schedule.pdf"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n18_4modality", "regional_multipliers.png"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n18_4modality", "voice_override.wav"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n18_4modality", "settlement.sqlite"),
    path.join(ROOT, "benchmarks", "fixtures_v150", "n20_capstone", "edge_probe.exe"),
  ];
  for (const p of reqFiles) {
    if (!fs.existsSync(p)) throw new Error(`Missing required fixture: ${p}`);
  }
  console.log(`[PASS] All ${reqFiles.length} critical binaries, IDE runtime & multi-modal fixtures verified on disk.`);
  console.log(`[PASS] Suite composition: ${SUITE_V150_30.length} cases (${SUITE_V150_30.filter((c) => c.difficulty === "HARD").length} HARD, ${SUITE_V150_30.filter((c) => c.difficulty === "VERY_HARD").length} VERY_HARD, 0 EASY).`);
}

// ============================================================================
// 5. Single Case Execution Engine (Live Reef IDE GUI by Default!)
// ============================================================================
async function runSingleCase(bench, opts, runDir, liveIde) {
  console.log(`\n================================================================================`);
  console.log(`[RUNNING ${bench.id}${bench.legacy_id ? ` (legacy ${bench.legacy_id})` : ""}] (${bench.difficulty}) ${bench.title}`);
  console.log(`  Mode: ${opts.uiLive ? "LIVE REEF IDE GUI (--ui-live)" : "Headless Pipe"} | Archetype: ${bench.public_archetype}`);
  console.log(`================================================================================`);

  const tempArenaRoot = fs.mkdtempSync(path.join(os.tmpdir(), `reef_v150_${bench.id}_`));
  const caseWs = bench.isolated ? path.join(tempArenaRoot, "ws") : ROOT;
  let chaosProxy = null;

  if (bench.isolated) {
    fs.mkdirSync(path.join(caseWs, "config"), { recursive: true });
    let sysToml = fs.readFileSync(path.join(ROOT, "config", "system.toml"), "utf8");
    if (bench.compactionCeilingOverride) {
      if (/^compaction_ceiling\s*=/m.test(sysToml)) {
        sysToml = sysToml.replace(/^compaction_ceiling\s*=\s*\d+/m, `compaction_ceiling = ${bench.compactionCeilingOverride}`);
      } else {
        sysToml += `\ncompaction_ceiling = ${bench.compactionCeilingOverride}\n`;
      }
    }
    fs.writeFileSync(path.join(caseWs, "config", "system.toml"), sysToml, "utf8");

    let provToml = fs.readFileSync(path.join(ROOT, "config", "providers.toml"), "utf8");
    if (bench.useChaosProxy) {
      chaosProxy = await startChaosProxy("https://api.meoai.top/v1");
      provToml = provToml.replace(/base_url\s*=\s*"https:\/\/api\.meoai\.top\/v1"/g, `base_url = "${chaosProxy.baseUrl}"`);
    }
    fs.writeFileSync(path.join(caseWs, "config", "providers.toml"), provToml, "utf8");
  }
  bench.prepareWorkspace(caseWs, ROOT);

  const pipeName = `\\\\.\\pipe\\reef_v150_${process.pid}_${bench.id}_${Date.now()}`;
  const daemonEnv = {
    ...process.env,
    REEF_WORKSPACE: caseWs,
    REEF_OCR_EXE: path.join(ROOT, "OCR", "ReefOCR.exe"),
    REEF_OCR_DIR: path.join(ROOT, "OCR"),
  };
  const daemon = spawn(RELEASE_EXE, ["daemon", "--pipe", pipeName, "--workspace", caseWs], {
    cwd: caseWs,
    env: daemonEnv,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  const client = new JudgePipeClient(pipeName);
  // Telemetry client points to ROOT config when chaos proxy replaces providers.toml (so real meoai.top wallet/logs always work!)
  let teleDaemon = null;
  let teleClient = client;
  const sessionId = `v150_${bench.id.toLowerCase()}_${Date.now()}`;
  const startedWall = Date.now();
  let externalMcpRegistered = null;

  try {
    await client.connect(15000);
    await client.rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "reef-v150-judge", version: "1.5.0" },
    });

    if (bench.useChaosProxy) {
      const tPipe = `\\\\.\\pipe\\reef_v150_tele_${process.pid}_${Date.now()}`;
      teleDaemon = spawn(RELEASE_EXE, ["daemon", "--pipe", tPipe, "--workspace", ROOT], {
        cwd: ROOT,
        env: { ...process.env, REEF_WORKSPACE: ROOT },
        stdio: "ignore",
        windowsHide: true,
      });
      teleClient = new JudgePipeClient(tPipe);
      await teleClient.connect(12000);
      await teleClient.rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "reef-tele", version: "1.5.0" } });
    }

    if (bench.compactionCeilingOverride) {
      await client.callTool("set_runtime_config", { compaction_ceiling: bench.compactionCeilingOverride }, 10000).catch(() => {});
    }

    if (bench.external_mcp) {
      externalMcpRegistered = bench.external_mcp.id;
      await client.callTool("mcp_hub_upsert", {
        id: bench.external_mcp.id,
        command: process.execPath,
        args: [path.join(ROOT, bench.external_mcp.scriptRel)],
      });
    }

    const teleBefore = await teleClient.callTool("gateway_telemetry", { force_refresh: true, max_pages: 1, logs_limit: 5 }, 15000).catch(() => null);
    const beforeReqs = teleBefore?.request_logs?.data || [];
    const latestReqIdBefore = beforeReqs[0]?.id || null;
    const balanceBeforeVnd = teleBefore?.account?.balance_vnd ?? null;

    let chosenModel = opts.model;
    let plannerModel = undefined;
    let plannerEffort = undefined;
    let executorModel = undefined;
    let executorEffort = undefined;
    if (opts.orchestratorPair) {
      chosenModel = "reef/orchestrator";
      [plannerModel, plannerEffort, executorModel, executorEffort] = opts.orchestratorPair;
    }

    const caseTimeoutMs = bench.timeoutMs || 420000;
    const runResults = [];
    const allEvents = [];
    let latestDomAudit = null;
    let runtimeError = null;
    let screenshotPath = null;

    if (opts.uiLive && liveIde) {
      await liveIde.post("/ui/new-chat", {
        workspace: caseWs,
        pipeName,
        sessionId,
        model: chosenModel,
        effort: "default",
        mode: bench.mode || "act",
        plannerModel,
        plannerEffort,
        executorModel,
        executorEffort,
      });
    }

    try {
      for (let tIdx = 0; tIdx < bench.turns.length; tIdx++) {
        const turnSpec = bench.turns[tIdx];
        const turnMode = turnSpec.mode || bench.mode || "act";
        const t0 = Date.now();

        if (opts.uiLive && liveIde) {
          if (turnSpec.cancelMidStream) {
            // N01 Turn 6: Live Cancel Mid-Stream via real UI #btnStop button!
            const startRes = await liveIde.post("/ui/send-prompt", {
              workspace: caseWs,
              pipeName,
              sessionId,
              prompt: turnSpec.prompt,
              mode: turnMode,
              model: chosenModel,
              effort: "default",
              plannerModel,
              plannerEffort,
              executorModel,
              executorEffort,
              asyncMode: true,
            });
            const runId = startRes.runId;
            // Wait until first real tool_executed or stream delta arrives (max 15s), then click Stop!
            const stopDeadline = Date.now() + 15000;
            while (Date.now() < stopDeadline) {
              await new Promise((r) => setTimeout(r, 700));
              const st = await liveIde.get(`/ui/run-status?runId=${encodeURIComponent(runId)}`);
              if (st.done || (st.eventCount >= 2 && Date.now() - t0 >= 2500)) break;
            }
            await liveIde.post("/ui/stop", {});
            const waited = await liveIde.get(`/ui/wait-run?runId=${encodeURIComponent(runId)}&timeoutMs=45000`, 50000);
            if (Array.isArray(waited.events)) allEvents.push(...waited.events);
            if (waited.domAudit) latestDomAudit = waited.domAudit;
            runResults.push({
              ...(waited.result || {}),
              _cancelled_mid_stream: true,
              _error: waited.error || null,
              _wall_ms: Date.now() - t0,
            });
          } else {
            // Use asyncMode + 2s lightweight polling on /ui/run-status to avoid Node undici's 300s headersTimeout on long VERY_HARD runs!
            const startRes = await liveIde.post("/ui/send-prompt", {
              workspace: caseWs,
              pipeName,
              sessionId,
              prompt: turnSpec.prompt,
              mode: turnMode,
              model: chosenModel,
              effort: "default",
              plannerModel,
              plannerEffort,
              executorModel,
              executorEffort,
              asyncMode: true,
            }, 30000);
            if (!startRes || !startRes.ok || !startRes.runId) {
              throw new Error((startRes && startRes.error) || "Failed to start live UI prompt run");
            }
            const runId = startRes.runId;
            const deadline = Date.now() + caseTimeoutMs;
            let finalStatus = null;
            let lastPolledStatus = null;
            while (Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 1500));
              const st = await liveIde.get(`/ui/run-status?runId=${encodeURIComponent(runId)}`, 15000);
              if (st && Array.isArray(st.events)) lastPolledStatus = st;
              if (st && st.done) {
                finalStatus = st;
                break;
              }
            }
            if (!finalStatus) {
              // H-03: Flush all intermediate tool_executed / turn_started / focus_updated events & DOM audit BEFORE stopping!
              const preStop = await liveIde.get(`/ui/run-status?runId=${encodeURIComponent(runId)}`, 8000).catch(() => null);
              const flushSrc = preStop && Array.isArray(preStop.events) ? preStop : lastPolledStatus;
              if (flushSrc && Array.isArray(flushSrc.events)) allEvents.push(...flushSrc.events);
              const daTimeout = await liveIde.get("/ui/dom-audit", 8000).catch(() => null);
              if (daTimeout && daTimeout.audit) latestDomAudit = daTimeout.audit;
              await liveIde.post("/ui/stop", {}, 10000).catch(() => {});
              throw new Error(`UI live run timed out after ${Math.round(caseTimeoutMs / 1000)}s`);
            }
            if (Array.isArray(finalStatus.events)) allEvents.push(...finalStatus.events);
            const da = await liveIde.get("/ui/dom-audit", 10000).catch(() => null);
            if (da && da.audit) latestDomAudit = da.audit;
            if (!finalStatus.succeeded) {
              throw new Error(finalStatus.error || "Live UI prompt run failed");
            }
            const resObj = finalStatus.result || {};
            resObj._wall_ms = Date.now() - t0;
            runResults.push(resObj);
          }
        } else {
          client.events.length = 0;
          const res = await client.callTool(
            "agent_run",
            {
              session_id: sessionId,
              model: chosenModel,
              mode: turnMode,
              prompt: turnSpec.prompt,
              planner_model: plannerModel,
              planner_effort: plannerEffort,
              executor_model: executorModel,
              executor_effort: executorEffort,
            },
            caseTimeoutMs
          );
          allEvents.push(...client.events);
          res._wall_ms = Date.now() - t0;
          runResults.push(res);
        }

        if (turnSpec.afterTurnAction === "compact_session") {
          const cmp = await client.callTool("compact_session", { session_id: sessionId });
          runResults[runResults.length - 1]._compaction_result = cmp;
        }
      }
    } catch (err) {
      runtimeError = err?.message || String(err);
    }

    // Capture live Reef IDE GUI window screenshot + DOM audit right at case completion!
    if (opts.uiLive && liveIde) {
      const ssDir = path.join(runDir, "screenshots");
      fs.mkdirSync(ssDir, { recursive: true });
      const ssFile = path.join(ssDir, `${bench.id}.png`);
      const cap = await liveIde.post("/ui/screenshot", { outPath: ssFile }, 18000).catch(() => ({ ok: false }));
      if (cap && cap.ok) screenshotPath = ssFile;
      if (!latestDomAudit) {
        const da = await liveIde.get("/ui/dom-audit", 10000).catch(() => null);
        if (da && da.audit) latestDomAudit = da.audit;
      }
    }

    const elapsedSec = Number(((Date.now() - startedWall) / 1000).toFixed(2));
    const loadedSession = await client.callTool("session_load", { session_id: sessionId }, 15000).catch(() => null);
    // U-07: Multi-page next_cursor pagination (max_pages: 5 = up to 250 server requests!)
    const teleAfter = await teleClient.callTool("gateway_telemetry", { force_refresh: true, max_pages: 5, logs_limit: 50 }, 20000).catch(() => null);

    const recentRows = teleAfter?.request_logs?.data || [];
    const balanceAfterVnd = teleAfter?.account?.balance_vnd ?? null;
    const caseGatewayReqs = [];
    for (const r of recentRows) {
      if (latestReqIdBefore && r.id === latestReqIdBefore) break;
      caseGatewayReqs.push(r);
    }

    const toolCallEvents = allEvents.filter((e) => e.event === "tool_executed" || e.event === "tool_call");
    const toolCallNames = toolCallEvents
      .map((e) => {
        const rawName = String(e.tool_name || e.tool || e.name || "");
        if (rawName === "call_extended_tool") {
          const ps = String(e.args_preview || "");
          try {
            const p = JSON.parse(ps);
            if (p && typeof p.tool === "string") return p.tool.trim();
          } catch {
            const m = ps.match(/"tool"\s*:\s*"([^"]+)"/);
            if (m && m[1]) return m[1].trim();
          }
        }
        return rawName;
      })
      .filter(Boolean);
    const toolCounts = {};
    for (const n of toolCallNames) toolCounts[n] = (toolCounts[n] || 0) + 1;

    const retryEvents = allEvents.filter((e) => String(e.event || "").toLowerCase().includes("retry") || e.delta?.type === "retry_reset");
    const errorEvents = toolCallEvents.filter((e) => e.ok === false);

    const oracle = runtimeError
      ? {
          passed: false,
          score: 0,
          max_score: 1,
          checks: [{ name: "runtime_execution", ok: false, detail: runtimeError }],
        }
      : await bench.evaluate({
          caseWs,
          rootDir: ROOT,
          runResults,
          loadedSession,
          toolCallNames,
          events: allEvents,
          gatewayRequests: caseGatewayReqs,
          modelUsed: chosenModel,
          chaosTelemetry: chaosProxy ? chaosProxy.telemetry : null,
          client,
        });

    let totalTurns = 0, totalInputTok = 0, totalCachedTok = 0, totalOutputTok = 0;
    for (const r of runResults) {
      totalTurns += Number(r.turns || (r._cancelled_mid_stream ? 1 : 0));
      totalInputTok += Number(r.usage?.input_tokens || 0);
      totalCachedTok += Number(r.usage?.cached_input_tokens || 0);
      totalOutputTok += Number(r.usage?.output_tokens || 0);
    }
    const gwCostExact = Number(caseGatewayReqs.reduce((a, x) => a + Number(x.cost_exact_vnd || 0), 0).toFixed(4));
    const walletDeltaVnd =
      balanceBeforeVnd != null && balanceAfterVnd != null
        ? Number((Number(balanceBeforeVnd) - Number(balanceAfterVnd)).toFixed(2))
        : null;
    const gwCostVnd = gwCostExact > 0 ? gwCostExact : walletDeltaVnd != null && walletDeltaVnd >= 0 ? walletDeltaVnd : 0;
    const gwAvgTtftMs = caseGatewayReqs.length
      ? Math.round(caseGatewayReqs.reduce((a, x) => a + Number(x.ttft_ms || 0), 0) / caseGatewayReqs.length)
      : null;

    // Warm Turn 2+ Cache Hit % (excludes initial Turn 1 cold write)
    const warmReqs = caseGatewayReqs.length > 1 ? caseGatewayReqs.slice(0, -1) : caseGatewayReqs;
    const warmIn = warmReqs.reduce((a, x) => a + Number(x.input_tokens || 0), 0);
    const warmCached = warmReqs.reduce((a, x) => a + Number(x.cache_read_tokens || 0), 0);
    const warmCacheHitPct =
      warmIn > 0
        ? Number(((warmCached / warmIn) * 100).toFixed(1))
        : totalInputTok > 0
        ? Number(((totalCachedTok / totalInputTok) * 100).toFixed(1))
        : 0;
    const peakCacheHitPct = caseGatewayReqs.length
      ? Number(
          Math.max(
            ...caseGatewayReqs.map((r) => (r.input_tokens > 0 ? (Number(r.cache_read_tokens || 0) / Number(r.input_tokens)) * 100 : 0))
          ).toFixed(1)
        )
      : warmCacheHitPct;
    const aggCacheHitPct = totalInputTok > 0 ? Number(((totalCachedTok / totalInputTok) * 100).toFixed(1)) : 0;

    const record = {
      id: bench.id,
      legacy_id: bench.legacy_id || null,
      track: bench.track,
      title: bench.title,
      difficulty: bench.difficulty,
      public_archetype: bench.public_archetype,
      execution_surface: opts.uiLive ? "live_reef_ide_gui" : "headless_pipe",
      model_used: chosenModel,
      orchestrator_pair: opts.orchestratorPair || null,
      passed: oracle.passed,
      oracle_score: `${oracle.score}/${oracle.max_score}`,
      checks: oracle.checks,
      ui_audit: latestDomAudit
        ? {
            overflow_px: latestDomAudit.overflowPx,
            pane_overflow_px: latestDomAudit.paneOverflowPx,
            speech_bubbles: latestDomAudit.speechBubbles,
            thought_rows: latestDomAudit.thoughtRows,
            action_rows: latestDomAudit.actionRows,
            ask_cards_open: latestDomAudit.askCardsOpen,
            console_errors: (latestDomAudit.consoleErrors || []).length,
            screenshot: screenshotPath ? path.relative(ROOT, screenshotPath).replace(/\\/g, "/") : null,
          }
        : null,
      metrics: {
        wall_sec: elapsedSec,
        llm_turns: totalTurns,
        gateway_http_requests: caseGatewayReqs.length || totalTurns,
        avg_ttft_ms: gwAvgTtftMs,
        input_tokens: totalInputTok,
        cached_input_tokens: totalCachedTok,
        uncached_input_tokens: Math.max(0, totalInputTok - totalCachedTok),
        output_tokens: totalOutputTok,
        aggregate_cache_hit_pct: aggCacheHitPct,
        warm_turn2plus_cache_hit_pct: warmCacheHitPct,
        peak_cache_hit_pct: peakCacheHitPct,
        exact_cost_vnd: gwCostVnd,
        wallet_before_vnd: balanceBeforeVnd,
        wallet_after_vnd: balanceAfterVnd,
        wallet_delta_vnd: walletDeltaVnd,
        tool_calls_total: toolCallNames.length,
        tool_breakdown: toolCounts,
        retries: retryEvents.length,
        tool_errors: errorEvents.length,
      },
      final_reply_excerpt: (runResults[runResults.length - 1]?.final_text || "").slice(0, 500),
    };

    fs.writeFileSync(
      path.join(runDir, `${bench.id}_trace.json`),
      JSON.stringify({ record, runResults, gatewayRequests: caseGatewayReqs, events: allEvents }, null, 2),
      "utf8"
    );

    const uiTag = record.ui_audit
      ? ` | UI(ov=${record.ui_audit.overflow_px}px, bubbles=${record.ui_audit.speech_bubbles}, errs=${record.ui_audit.console_errors})`
      : "";
    console.log(
      `[${record.passed ? "PASS" : "FAIL"}] ${bench.id} (${record.oracle_score}) | turns=${totalTurns} | tools=${toolCallNames.length} | time=${elapsedSec}s | warmCache=${warmCacheHitPct}% (peak=${peakCacheHitPct}%) | cost=${gwCostVnd} đ (wallet=${balanceAfterVnd} đ)${uiTag}`
    );
    for (const c of oracle.checks) {
      console.log(`   - [${c.ok ? "OK" : "FAIL"}] ${c.name}: ${c.detail}`);
    }
    return record;
  } finally {
    if (externalMcpRegistered) {
      try { await client.callTool("mcp_hub_remove", { id: externalMcpRegistered }, 5000); } catch {}
    }
    if (!bench.isolated) {
      try { await client.callTool("session_delete", { session_id: sessionId }, 5000); } catch {}
    }
    client.close();
    if (teleClient && teleClient !== client) teleClient.close();
    try { daemon.kill(); } catch {}
    if (teleDaemon) try { teleDaemon.kill(); } catch {}
    if (chaosProxy) await chaosProxy.close();
    if (!opts.keepWorkspaces) {
      await new Promise((r) => setTimeout(r, 300));
      try { fs.rmSync(tempArenaRoot, { recursive: true, force: true }); } catch {}
    }
  }
}

// ============================================================================
// 6. CLI & Main Orchestration
// ============================================================================
const BATCHES = {
  "3.1": ["I01", "I02", "I03", "I04", "I05"],
  "3.2": ["I06", "I07", "I08", "I09", "I10"],
  "3.3": ["N01", "N02", "N03", "N04", "N05"],
  "3.4": ["N06", "N07", "N08", "N09", "N10"],
  "3.5": ["N11", "N12", "N13", "N14", "N15"],
  "3.6": ["N16", "N17", "N18", "N19", "N20"],
};

function parseCli(argv) {
  const opts = {
    list: false,
    verifyFixtures: false,
    smokeUi: false,
    uiLive: true, // DEFAULT ON per Stage 2/3 requirement!
    cases: [],
    model: "deepseek/deepseek-v4.1-flash-1214",
    orchestratorPair: null,
    tag: "v150_run",
    keepWorkspaces: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--list") opts.list = true;
    else if (a === "--verify-fixtures") opts.verifyFixtures = true;
    else if (a === "--smoke-ui") opts.smokeUi = true;
    else if (a === "--ui-live") opts.uiLive = true;
    else if (a === "--headless-pipe") opts.uiLive = false;
    else if (a === "--keep-workspaces") opts.keepWorkspaces = true;
    else if (a === "--case" && argv[i + 1]) {
      opts.cases.push(...argv[++i].split(",").map((s) => s.trim().toUpperCase()).filter(Boolean));
    } else if (a === "--batch" && argv[i + 1]) {
      const b = BATCHES[argv[++i]];
      if (!b) throw new Error(`Unknown batch (valid: ${Object.keys(BATCHES).join(", ")})`);
      opts.cases.push(...b);
    } else if (a === "--model" && argv[i + 1]) opts.model = argv[++i];
    else if (a === "--orchestrator-pair" && argv[i + 1]) {
      opts.orchestratorPair = argv[++i].split("|").map((s) => s.trim());
    } else if (a === "--tag" && argv[i + 1]) opts.tag = argv[++i];
  }
  return opts;
}

async function runLiveUiSmoke() {
  const ide = new LiveReefIdeSession();
  const outDir = path.join(RESULTS_DIR, "smoke_ui");
  fs.mkdirSync(outDir, { recursive: true });
  try {
    await ide.start();
    await ide.post("/ui/new-chat", {
      workspace: ROOT,
      pipeName: ide.basePipe,
      model: "deepseek/deepseek-v4.1-flash-1214",
      effort: "low",
      mode: "plan",
    });
    const res = await ide.post("/ui/send-prompt", {
      workspace: ROOT,
      pipeName: ide.basePipe,
      prompt: "Trả lời đúng 1 câu tiếng Việt: xác nhận phiên bản Reef IDE hiện tại sẵn sàng chạy benchmark (không gọi tool).",
      mode: "plan",
      model: "deepseek/deepseek-v4.1-flash-1214",
      effort: "low",
      timeoutMs: 90000,
    }, 105000);
    const ssPath = path.join(outDir, "reef_live_ui_smoke.png");
    const cap = await ide.post("/ui/screenshot", { outPath: ssPath }, 15000);
    console.log("[SMOKE-UI] ok=", res.ok, "elapsedMs=", res.elapsedMs, "domAudit=", JSON.stringify(res.domAudit), "screenshot=", JSON.stringify(cap));
    if (!res.ok) throw new Error(`Live UI smoke failed: ${res.error}`);
    if (res.domAudit && res.domAudit.overflowPx > 2) throw new Error(`UI overflow detected: ${res.domAudit.overflowPx}px`);
    console.log("[PASS] Live Reef IDE GUI Smoke Test succeeded 100%!");
  } finally {
    await ide.stop();
  }
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.list) {
    console.log(`Reef IDE v1.5.0 — 30-Benchmark Master Suite (10 International + 20 New Hard/Very-Hard):`);
    for (const c of SUITE_V150_30) {
      console.log(`  ${c.id} [${c.difficulty.padEnd(9)}] (${c.track.padEnd(13)}) ${c.title}`);
    }
    return;
  }
  if (opts.verifyFixtures) {
    verifyFixturesOffline();
    return;
  }
  auditNoBenchmarkHardcoding();
  if (opts.smokeUi) {
    await runLiveUiSmoke();
    return;
  }

  let selected = SUITE_V150_30;
  if (opts.cases.length > 0) {
    const want = new Set(opts.cases);
    selected = SUITE_V150_30.filter((c) => want.has(c.id));
    if (selected.length === 0) throw new Error(`No benchmarks matched: ${opts.cases.join(", ")}`);
  }

  const runDir = path.join(RESULTS_DIR, opts.tag);
  fs.mkdirSync(runDir, { recursive: true });

  let liveIde = null;
  if (opts.uiLive) {
    liveIde = new LiveReefIdeSession();
    await liveIde.start();
  }

  const records = [];
  try {
    for (const bench of selected) {
      const rec = await runSingleCase(bench, opts, runDir, liveIde);
      records.push(rec);
    }
  } finally {
    if (liveIde) await liveIde.stop();
  }

  // Write incremental batch report
  const passed = records.filter((r) => r.passed).length;
  const totIn = records.reduce((a, r) => a + r.metrics.input_tokens, 0);
  const totCached = records.reduce((a, r) => a + r.metrics.cached_input_tokens, 0);
  const totOut = records.reduce((a, r) => a + r.metrics.output_tokens, 0);
  const totCostVnd = Number(records.reduce((a, r) => a + r.metrics.exact_cost_vnd, 0).toFixed(4));
  const totSec = Number(records.reduce((a, r) => a + r.metrics.wall_sec, 0).toFixed(2));
  const report = {
    generated_at: new Date().toISOString(),
    tag: opts.tag,
    ui_live: opts.uiLive,
    model: opts.orchestratorPair ? `orchestrator(${opts.orchestratorPair.join("|")})` : opts.model,
    passed,
    total: records.length,
    pass_rate_pct: records.length ? Number(((passed / records.length) * 100).toFixed(1)) : 0,
    totals: {
      wall_sec: totSec,
      input_tokens: totIn,
      cached_input_tokens: totCached,
      uncached_input_tokens: Math.max(0, totIn - totCached),
      output_tokens: totOut,
      overall_cache_hit_pct: totIn > 0 ? Number(((totCached / totIn) * 100).toFixed(1)) : 0,
      exact_cost_vnd: totCostVnd,
    },
    cases: records,
  };
  fs.writeFileSync(path.join(runDir, `summary_${opts.tag}.json`), JSON.stringify(report, null, 2), "utf8");
  console.log(`\n=== BATCH COMPLETE [${opts.tag}]: ${passed}/${records.length} (${report.pass_rate_pct}%) | time=${totSec}s | cost=${totCostVnd} đ ===`);
}

const isDirectCliEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() ===
    path.resolve(decodeURIComponent(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))).toLowerCase();

if (isDirectCliEntry) {
  main().catch((err) => {
    console.error("BENCHMARK v1.5.1 RUNNER ERROR:", err);
    process.exit(1);
  });
}
