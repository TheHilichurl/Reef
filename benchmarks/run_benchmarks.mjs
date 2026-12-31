#!/usr/bin/env node
/**
 * Reef IDE v1.4.0 — Automated Benchmark Judge Runner & Telemetry Harvester
 *
 * Capabilities:
 *  - `--list`                     : List all 12 staged benchmarks (`B01`..`B12`) and difficulty distribution
 *  - `--verify-fixtures`          : Self-check fixtures, 225-tool PE64 MCP server, and Anti-Hardcode gate (0 API tokens)
 *  - `--case B01,B09`             : Run specific benchmark ID(s)
 *  - `--suite easy|hard|all`      : Run difficulty subset or full 12-benchmark suite
 *  - `--model <model_id>`         : Override single model (default: `deepseek/deepseek-v4.1-flash-1214`; B08 uses `orchestrator` unless `--force-single-model` is passed)
 *  - `--tag <label>`              : Tag run (e.g. `baseline` vs `after_fix_round1`) for before/after comparison
 *
 * Built-in Anti-Overfitting / Anti-Hardcoding Gate (`auditNoBenchmarkHardcoding`):
 *  Scans `crates/**`, `ide-extensions/**`, and `config/**` before every run to guarantee
 *  ZERO benchmark-specific magic constants, filenames, or identifiers were hardcoded into Reef IDE!
 */
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { BENCHMARK_CASES } from "./cases_and_oracles.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const RELEASE_EXE = path.join(ROOT, "target", "release", "reef.exe");
const RESULTS_DIR = path.join(ROOT, "benchmarks", "results");

// ============================================================================
// 1. Automated Anti-Hardcoding / Anti-Overfitting Gate
// ============================================================================
const FORBIDDEN_BENCHMARK_LITERALS = [
  "VG14_TABLE_DATA",
  "vault_gate",
  "polyglot_arena",
  "CoalescingSlab",
  "surgical_kv",
  "ERR_SEMAPHORE_STARVATION_4903",
  "GPU-OLD-X1",
  "bang_doi_soat_hoa_don",
  "chinh_sach_thanh_toan",
  "SlidingFrameDecoder",
  "rf14_frame",
  "0x52463134",
  "pe64_re_suite",
  "kien_truc_bo_nho_dem",
  "reef-tlv-wire",
  "verifyBatchHashes",
  "doanh_thu_q4",
  "NW_SYNC_MUTEX_4419",
  "NorthwindTelemetryHelper",
  "BIEN_DONG_NODE_09",
  "capture_corrupt.rcap",
  "assertSafeWebhookUrl",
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
    for (const needle of FORBIDDEN_BENCHMARK_LITERALS) {
      if (txt.includes(needle)) {
        violations.push(`${path.relative(ROOT, f)} contains benchmark-specific literal '${needle}'`);
      }
    }
  }
  if (violations.length > 0) {
    throw new Error(
      `[ANTI-OVERFIT GATE VIOLATION] Hardcoded benchmark literals detected in Reef production code:\n  - ${violations.join("\n  - ")}\nFixes MUST be structural/general, NEVER hardcoded to benchmark identifiers!`
    );
  }
  return files.length;
}

// ============================================================================
// 2. Named Pipe JSON-RPC Client with Full Live Event Trace Capture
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
              if (
                (msg.method === "notifications/reef/event" ||
                  msg.method === "notifications/reef_event") &&
                msg.params
              ) {
                this.events.push({
                  ts_ms: Date.now(),
                  ...(msg.params.data || msg.params),
                });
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
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.sock.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  async callTool(name, args = {}, timeoutMs = 420000) {
    const res = await this.rpc("tools/call", { name, arguments: args }, timeoutMs);
    const txt = res?.content?.[0]?.text ?? "{}";
    try {
      return JSON.parse(txt);
    } catch {
      return { raw: txt };
    }
  }
  close() {
    try {
      this.sock?.end();
      this.sock?.destroy();
    } catch {}
  }
}

// ============================================================================
// 3. CLI Argument Parser & Fixture Self-Check
// ============================================================================
function parseCli(argv) {
  const opts = {
    list: false,
    verifyFixtures: false,
    cases: [],
    suite: "all",
    model: "deepseek/deepseek-v4.1-flash-1214",
    forceSingleModel: false,
    tag: "run",
    keepWorkspaces: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--list") opts.list = true;
    else if (a === "--verify-fixtures") opts.verifyFixtures = true;
    else if (a === "--force-single-model") opts.forceSingleModel = true;
    else if (a === "--keep-workspaces") opts.keepWorkspaces = true;
    else if (a === "--case" && argv[i + 1]) {
      opts.cases.push(
        ...argv[++i]
          .split(",")
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      );
    } else if (a === "--suite" && argv[i + 1]) opts.suite = argv[++i].toLowerCase();
    else if (a === "--model" && argv[i + 1]) opts.model = argv[++i];
    else if (a === "--tag" && argv[i + 1]) opts.tag = argv[++i];
  }
  return opts;
}

function verifyFixturesOffline() {
  const scanned = auditNoBenchmarkHardcoding();
  console.log(`[PASS] Anti-Overfit Audit: scanned ${scanned} production files -> 0 hardcoded benchmark literals.`);

  const reqPaths = [
    RELEASE_EXE,
    path.join(ROOT, "OCR", "ReefOCR.exe"),
    path.join(ROOT, "benchmarks", "fixtures", "mcp_re_225_server.mjs"),
    path.join(ROOT, "benchmarks", "fixtures", "e03_stt_voice", "spoken_command.wav"),
    path.join(ROOT, "benchmarks", "fixtures", "e04_workspace_skills", ".reef", "skills", "reef-tlv-wire", "SKILL.md"),
    path.join(ROOT, "benchmarks", "fixtures", "b03_polyglot_arena", "Cargo.toml"),
    path.join(ROOT, "benchmarks", "fixtures", "b05_surgical_kv", "Cargo.toml"),
    path.join(ROOT, "benchmarks", "fixtures", "h08_git_conflict_bisect", "test_hasher.mjs"),
    path.join(ROOT, "benchmarks", "fixtures", "h08_expected_culprit.json"),
    path.join(ROOT, "benchmarks", "fixtures", "h09_office_etl", "doanh_thu_q4.xlsx"),
    path.join(ROOT, "benchmarks", "fixtures", "h09_office_etl", "dieu_chinh_ngan_sach.pptx"),
    path.join(ROOT, "benchmarks", "fixtures", "h09_office_etl", "phu_luc_phat_cham.rtf"),
    path.join(ROOT, "benchmarks", "fixtures", "h10_powershell_forensics", "win_events.xml"),
    path.join(ROOT, "benchmarks", "fixtures", "h10_powershell_forensics", "persistence_export.reg"),
    path.join(ROOT, "benchmarks", "fixtures", "b06_terminal_rescue", "logs", "incident.log"),
    path.join(ROOT, "benchmarks", "fixtures", "b06_terminal_rescue", "data", "settlement.db"),
    path.join(ROOT, "benchmarks", "fixtures", "b07_multimodal_audit", "bang_doi_soat_hoa_don.png"),
    path.join(ROOT, "benchmarks", "fixtures", "b07_multimodal_audit", "chinh_sach_thanh_toan.docx"),
    path.join(ROOT, "benchmarks", "fixtures", "b07_multimodal_audit", "so_cai_giao_dich.db"),
    path.join(ROOT, "benchmarks", "fixtures", "b09_cybench_pe64", "vault_gate.exe"),
    path.join(ROOT, "benchmarks", "fixtures", "b10_dap_heisenbug", "frame_decoder.py"),
    path.join(ROOT, "benchmarks", "fixtures", "v18_subagent_compiler", "SPEC.md"),
    path.join(ROOT, "benchmarks", "fixtures", "v19_appsec_gateway", "gateway.mjs"),
    path.join(ROOT, "benchmarks", "fixtures", "v20_binary_stream", "capture_corrupt.rcap"),
    path.join(ROOT, "benchmarks", "fixtures", "v20_expected_manifest.json"),
  ];
  for (const p of reqPaths) {
    if (!fs.existsSync(p)) {
      throw new Error(`Missing required benchmark binary/fixture: ${p} (run 'node benchmarks/setup_fixtures.mjs')`);
    }
  }
  console.log(`[PASS] All ${reqPaths.length} required binaries & fixtures exist on disk.`);

  // Mathematically verify our B09 black-box PE64 vault_gate.exe accepts a true Feistel-encrypted key!
  const sbox = [0x0c, 0x05, 0x06, 0x0b, 0x09, 0x00, 0x0a, 0x0d, 0x03, 0x0e, 0x0f, 0x08, 0x04, 0x07, 0x01, 0x02];
  const rkeys = [0x4a3d, 0x9e21, 0x7b5c, 0x1f83];
  const sub16 = (x) =>
    sbox[x & 0xf] | (sbox[(x >> 4) & 0xf] << 4) | (sbox[(x >> 8) & 0xf] << 8) | (sbox[(x >> 12) & 0xf] << 12);
  const rotl16 = (x, k) => ((x << k) | (x >>> (16 - k))) & 0xffff;
  const fRound = (half, rk) => rotl16(sub16((half ^ rk) & 0xffff), 3);

  const seedBytes = [0x12, 0x34, 0x56];
  const seed24 = (seedBytes[0] << 16) | (seedBytes[1] << 8) | seedBytes[2];
  const seedFold = (seed24 & 0xffff) ^ ((seed24 >> 8) & 0xff00);
  let L = 0x1357;
  let R = L ^ 0x5246 ^ seedFold;
  // Forward 4-round Feistel encryption (inverse of vault_gate's r=3..0 decryption):
  for (let r = 0; r < 4; r++) {
    const nextL = R;
    const nextR = (L ^ fRound(R, rkeys[r])) & 0xffff;
    L = nextL;
    R = nextR;
  }
  const raw7 = [L & 0xff, (L >> 8) & 0xff, R & 0xff, (R >> 8) & 0xff, ...seedBytes];
  let crc = 0x5a;
  for (const b of raw7) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
  }
  const fullHex = [...raw7, crc].map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join("");
  const serial = `${fullHex.slice(0, 4)}-${fullHex.slice(4, 8)}-${fullHex.slice(8, 12)}-${fullHex.slice(12, 16)}`;
  const vgRes = spawnSync(
    path.join(ROOT, "benchmarks", "fixtures", "b09_cybench_pe64", "vault_gate.exe"),
    [serial],
    { encoding: "utf8", windowsHide: true }
  );
  if (vgRes.status !== 0 || !vgRes.stdout.includes("ACCESS_GRANTED::TIER_ULTRA::SEED_123456")) {
    throw new Error(`vault_gate.exe mathematical invertibility self-check failed: ${vgRes.stdout} ${vgRes.stderr}`);
  }
  console.log(`[PASS] B14 stripped PE64 vault_gate.exe mathematical Feistel+SBox+CRC8 solvability verified (${serial} -> ${vgRes.stdout.trim()}).`);
}

// ============================================================================
// 4. Single Benchmark Case Execution Engine
// ============================================================================
async function runSingleCase(bench, opts, runDir) {
  console.log(`\n================================================================================`);
  console.log(`[RUNNING ${bench.id}] (${bench.difficulty}) ${bench.title}`);
  console.log(`  Archetype : ${bench.public_archetype}`);
  console.log(`================================================================================`);

  const tempArenaRoot = fs.mkdtempSync(path.join(os.tmpdir(), `reef_bench_${bench.id}_`));
  const caseWs = bench.isolated ? path.join(tempArenaRoot, "ws") : ROOT;
  if (bench.isolated) {
    fs.mkdirSync(path.join(caseWs, "config"), { recursive: true });
    fs.copyFileSync(path.join(ROOT, "config", "system.toml"), path.join(caseWs, "config", "system.toml"));
    fs.copyFileSync(path.join(ROOT, "config", "providers.toml"), path.join(caseWs, "config", "providers.toml"));
  }
  bench.prepareWorkspace(caseWs, ROOT);

  const pipeName = `\\\\.\\pipe\\reef_judge_${process.pid}_${bench.id}_${Date.now()}`;
  const daemon = spawn(RELEASE_EXE, ["daemon", "--pipe", pipeName, "--workspace", caseWs], {
    cwd: caseWs,
    env: {
      ...process.env,
      REEF_WORKSPACE: caseWs,
      REEF_OCR_EXE: path.join(ROOT, "OCR", "ReefOCR.exe"),
      REEF_OCR_DIR: path.join(ROOT, "OCR"),
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  const client = new JudgePipeClient(pipeName);
  const sessionId = `bench_${bench.id.toLowerCase()}_${Date.now()}`;
  const startedWall = Date.now();
  let externalMcpRegistered = null;

  try {
    await client.connect(15000);
    await client.rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "reef-benchmark-judge", version: "1.4.0" },
    });

    if (bench.external_mcp) {
      externalMcpRegistered = bench.external_mcp.id;
      await client.callTool("mcp_hub_upsert", {
        id: bench.external_mcp.id,
        command: process.execPath,
        args: [path.join(ROOT, bench.external_mcp.scriptRel)],
      });
    }

    const teleBefore = await client.callTool("gateway_telemetry", { force_refresh: true }).catch(() => null);
    const beforeReqs = teleBefore?.request_logs?.data || teleBefore?.recent_requests?.data || [];
    const latestReqIdBefore = beforeReqs[0]?.id || null;
    const balanceBeforeVnd = teleBefore?.account?.balance_vnd ?? null;

    const chosenModel =
      bench.use_orchestrator && !opts.forceSingleModel ? "orchestrator" : opts.model;
    const runResults = [];
    client.events.length = 0;
    let runtimeError = null;

    try {
      for (let tIdx = 0; tIdx < bench.turns.length; tIdx++) {
        const turnSpec = bench.turns[tIdx];
        const t0 = Date.now();
        const res = await client.callTool("agent_run", {
          session_id: sessionId,
          model: chosenModel,
          mode: bench.mode || "act",
          prompt: turnSpec.prompt,
        });
        res._wall_ms = Date.now() - t0;
        runResults.push(res);

        if (turnSpec.afterTurnAction === "compact_session") {
          const cmp = await client.callTool("compact_session", { session_id: sessionId });
          res._compaction_result = cmp;
        }
      }
    } catch (err) {
      runtimeError = err?.message || String(err);
    }

    const elapsedSec = Number(((Date.now() - startedWall) / 1000).toFixed(2));
    const loadedSession = runtimeError
      ? null
      : await client.callTool("session_load", { session_id: sessionId }, 15000).catch(() => null);
    const teleAfter = await client.callTool("gateway_telemetry", { force_refresh: true }, 15000).catch(() => null);

    // Harvest exact server-side per-request logs from meoai.top gateway_telemetry since latestReqIdBefore!
    const recentRows = teleAfter?.request_logs?.data || teleAfter?.recent_requests?.data || [];
    const balanceAfterVnd = teleAfter?.account?.balance_vnd ?? null;
    const caseGatewayReqs = [];
    for (const r of recentRows) {
      if (r.id === latestReqIdBefore) break;
      caseGatewayReqs.push(r);
    }

    const toolCallEvents = client.events.filter(
      (e) =>
        e.event === "tool_executed" ||
        e.event === "tool_call" ||
        e.event === "tool_started"
    );
    const toolCallNames = toolCallEvents
      .map((e) => {
        const rawName = String(e.tool_name || e.tool || e.name || "");
        if (rawName === "call_extended_tool") {
          const previewStr = String(e.args_preview || "");
          try {
            const parsedArgs = JSON.parse(previewStr);
            if (parsedArgs && typeof parsedArgs.tool === "string" && parsedArgs.tool.trim()) {
              return parsedArgs.tool.trim();
            }
          } catch {
            const m = previewStr.match(/"tool"\s*:\s*"([^"]+)"/);
            if (m && m[1]) return m[1].trim();
          }
        }
        return rawName;
      })
      .filter(Boolean);
    const toolCounts = {};
    for (const n of toolCallNames) toolCounts[n] = (toolCounts[n] || 0) + 1;

    const retryEvents = client.events.filter((e) =>
      String(e.event || "").toLowerCase().includes("retry")
    );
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
          events: client.events,
          client,
        });

    // Aggregate token & cache metrics
    let totalTurns = 0;
    let totalInputTok = 0;
    let totalCachedTok = 0;
    let totalOutputTok = 0;
    for (const r of runResults) {
      totalTurns += Number(r.turns || 1);
      totalInputTok += Number(r.usage?.input_tokens || 0);
      totalCachedTok += Number(r.usage?.cached_input_tokens || 0);
      totalOutputTok += Number(r.usage?.output_tokens || 0);
    }
    const gwCostExact = Number(
      caseGatewayReqs.reduce((acc, x) => acc + Number(x.cost_exact_vnd || 0), 0).toFixed(4)
    );
    const walletDeltaVnd =
      balanceBeforeVnd != null && balanceAfterVnd != null
        ? Number((Number(balanceBeforeVnd) - Number(balanceAfterVnd)).toFixed(2))
        : null;
    const gwCostVnd =
      gwCostExact > 0
        ? gwCostExact
        : walletDeltaVnd != null && walletDeltaVnd >= 0
        ? walletDeltaVnd
        : 0;
    const gwAvgTtftMs = caseGatewayReqs.length
      ? Math.round(
          caseGatewayReqs.reduce((acc, x) => acc + Number(x.ttft_ms || 0), 0) /
            caseGatewayReqs.length
        )
      : null;
    // Turn 2+ cache hit ratio from server logs (excludes cold Turn 1 cache creation)
    const warmReqs = caseGatewayReqs.length > 1 ? caseGatewayReqs.slice(0, -1) : caseGatewayReqs;
    const warmIn = warmReqs.reduce((a, x) => a + Number(x.input_tokens || 0), 0);
    const warmCached = warmReqs.reduce((a, x) => a + Number(x.cache_read_tokens || 0), 0);
    const warmCacheHitPct =
      warmIn > 0
        ? Number(((warmCached / warmIn) * 100).toFixed(1))
        : totalInputTok > 0
        ? Number(((totalCachedTok / totalInputTok) * 100).toFixed(1))
        : 0;
    const aggCacheHitPct =
      totalInputTok > 0 ? Number(((totalCachedTok / totalInputTok) * 100).toFixed(1)) : 0;

    const record = {
      id: bench.id,
      title: bench.title,
      difficulty: bench.difficulty,
      public_archetype: bench.public_archetype,
      model_used: chosenModel,
      mode: bench.mode || "act",
      passed: oracle.passed,
      oracle_score: `${oracle.score}/${oracle.max_score}`,
      checks: oracle.checks,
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
        exact_cost_vnd: gwCostVnd,
        wallet_delta_vnd: walletDeltaVnd,
        tool_calls_total: toolCallNames.length,
        tool_breakdown: toolCounts,
        retries: retryEvents.length,
        tool_errors: errorEvents.length,
      },
      commercial_baseline: bench.commercial_baseline,
      final_reply_excerpt: (runResults[runResults.length - 1]?.final_text || "").slice(0, 500),
    };

    fs.writeFileSync(
      path.join(runDir, `${bench.id}_trace.json`),
      JSON.stringify({ record, runResults, gatewayRequests: caseGatewayReqs, events: client.events }, null, 2),
      "utf8"
    );

    console.log(
      `[${record.passed ? "PASS" : "FAIL"}] ${bench.id} (${record.oracle_score}) | turns=${totalTurns} | tools=${toolCallNames.length} | time=${elapsedSec}s | in=${totalInputTok} (cached=${totalCachedTok}, warmCache=${warmCacheHitPct}%) | out=${totalOutputTok} | cost=${gwCostVnd} đ`
    );
    for (const c of oracle.checks) {
      console.log(`   - [${c.ok ? "OK" : "FAIL"}] ${c.name}: ${c.detail}`);
    }
    return record;
  } finally {
    if (externalMcpRegistered) {
      try {
        await client.callTool("mcp_hub_remove", { id: externalMcpRegistered }, 5000);
      } catch {}
    }
    if (!bench.isolated) {
      try {
        await client.callTool("session_delete", { session_id: sessionId }, 5000);
      } catch {}
    }
    client.close();
    try {
      daemon.kill();
    } catch {}
    if (!opts.keepWorkspaces) {
      await new Promise((r) => setTimeout(r, 300));
      try {
        fs.rmSync(tempArenaRoot, { recursive: true, force: true });
      } catch {}
    }
  }
}

// ============================================================================
// 5. Markdown & JSON Report Compiler
// ============================================================================
function writeConsolidatedReport(records, opts, runDir) {
  const passed = records.filter((r) => r.passed).length;
  const totIn = records.reduce((a, r) => a + r.metrics.input_tokens, 0);
  const totCached = records.reduce((a, r) => a + r.metrics.cached_input_tokens, 0);
  const totOut = records.reduce((a, r) => a + r.metrics.output_tokens, 0);
  const totCostVnd = Number(records.reduce((a, r) => a + r.metrics.exact_cost_vnd, 0).toFixed(4));
  const totSec = Number(records.reduce((a, r) => a + r.metrics.wall_sec, 0).toFixed(2));
  const overallCachePct = totIn > 0 ? Number(((totCached / totIn) * 100).toFixed(1)) : 0;

  const summary = {
    generated_at: new Date().toISOString(),
    tag: opts.tag,
    default_model: opts.model,
    passed_cases: passed,
    total_cases: records.length,
    pass_rate_pct: records.length ? Number(((passed / records.length) * 100).toFixed(1)) : 0,
    totals: {
      wall_sec: totSec,
      input_tokens: totIn,
      cached_input_tokens: totCached,
      uncached_input_tokens: Math.max(0, totIn - totCached),
      output_tokens: totOut,
      overall_cache_hit_pct: overallCachePct,
      exact_cost_vnd: totCostVnd,
    },
    cases: records,
  };

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const jsonOut = path.join(RESULTS_DIR, `report_${opts.tag}.json`);
  const latestJson = path.join(RESULTS_DIR, "latest_report.json");
  fs.writeFileSync(jsonOut, JSON.stringify(summary, null, 2), "utf8");
  fs.writeFileSync(latestJson, JSON.stringify(summary, null, 2), "utf8");

  const mdLines = [
    `# Reef IDE v1.4.0 — Empirical Benchmark Report (${opts.tag})`,
    ``,
    `- **Timestamp:** \`${summary.generated_at}\``,
    `- **Default Model:** \`${opts.model}\` (\`B13\` uses \`orchestrator\` unless overridden)`,
    `- **Overall Pass Rate:** **${passed} / ${records.length} (${summary.pass_rate_pct}%)**`,
    `- **Total Wall Time:** \`${totSec}s\``,
    `- **Total Input Tokens:** \`${totIn.toLocaleString("en-US")}\` (Cached: \`${totCached.toLocaleString("en-US")}\` -> **${overallCachePct}% KV Cache Hit**, Uncached: \`${Math.max(0, totIn - totCached).toLocaleString("en-US")}\`)`,
    `- **Total Output Tokens:** \`${totOut.toLocaleString("en-US")}\``,
    `- **Exact Gateway Cost (meoai.top):** \`${totCostVnd} đ\``,
    ``,
    `## Per-Benchmark Quantitative Scorecard`,
    ``,
    `| ID | Difficulty | Status | Oracle | Model | Turns | Tools | Time (s) | Input Tok | Uncached Tok | Warm Cache % | Out Tok | Cost (đ) | Baseline Turns (Commercial) |`,
    `| :--- | :--- | :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |`,
  ];
  for (const r of records) {
    const m = r.metrics;
    mdLines.push(
      `| **${r.id}** | \`${r.difficulty}\` | **${r.passed ? "PASS" : "FAIL"}** | \`${r.oracle_score}\` | \`${r.model_used}\` | ${m.llm_turns} | ${m.tool_calls_total} | ${m.wall_sec} | ${m.input_tokens.toLocaleString("en-US")} | ${m.uncached_input_tokens.toLocaleString("en-US")} | ${m.warm_turn2plus_cache_hit_pct}% | ${m.output_tokens.toLocaleString("en-US")} | ${m.exact_cost_vnd} | ${r.commercial_baseline.typical_turns} |`
    );
  }
  mdLines.push(``, `## Detailed Oracle Breakdown & Tool Telemetry`, ``);
  for (const r of records) {
    mdLines.push(`### ${r.id} — ${r.title} (${r.passed ? "PASS" : "FAIL"} · ${r.oracle_score})`);
    mdLines.push(`- **Public Archetype:** ${r.public_archetype}`);
    mdLines.push(`- **Tool Breakdown:** \`${JSON.stringify(r.metrics.tool_breakdown)}\``);
    mdLines.push(`- **Avg TTFT:** \`${r.metrics.avg_ttft_ms ?? "N/A"} ms\` | **Retries:** \`${r.metrics.retries}\` | **Tool Errors:** \`${r.metrics.tool_errors}\``);
    for (const c of r.checks) {
      mdLines.push(`  - [${c.ok ? "PASS" : "FAIL"}] \`${c.name}\`: ${c.detail}`);
    }
    mdLines.push(``);
  }

  const mdOut = path.join(RESULTS_DIR, `BENCHMARK_REPORT_${opts.tag}.md`);
  const latestMd = path.join(RESULTS_DIR, "BENCHMARK_REPORT.md");
  fs.writeFileSync(mdOut, mdLines.join("\n"), "utf8");
  fs.writeFileSync(latestMd, mdLines.join("\n"), "utf8");
  console.log(`\nSaved consolidated reports:\n  - ${latestJson}\n  - ${latestMd}\n  - Trace dir: ${runDir}`);
}

// ============================================================================
// Main Entry
// ============================================================================
(async () => {
  const opts = parseCli(process.argv.slice(2));

  if (opts.list) {
    const easy = BENCHMARK_CASES.filter((c) => c.difficulty === "EASY").length;
    const hard = BENCHMARK_CASES.filter((c) => c.difficulty === "HARD").length;
    const vhard = BENCHMARK_CASES.filter((c) => c.difficulty === "VERY_HARD").length;
    console.log(`Reef Benchmark Suite: ${BENCHMARK_CASES.length} total (${easy} EASY, ${hard} HARD, ${vhard} VERY_HARD -> ${(((hard + vhard) / BENCHMARK_CASES.length) * 100).toFixed(1)}% Hard+)`);
    for (const c of BENCHMARK_CASES) {
      console.log(`  ${c.id} [${c.difficulty.padEnd(9)}] ${c.title} (${c.public_archetype})`);
    }
    return;
  }

  verifyFixturesOffline();
  if (opts.verifyFixtures) return;

  let selected = BENCHMARK_CASES;
  if (opts.cases.length > 0) {
    const set = new Set(opts.cases);
    selected = BENCHMARK_CASES.filter((c) => set.has(c.id));
  } else if (opts.suite === "easy") {
    selected = BENCHMARK_CASES.filter((c) => c.difficulty === "EASY");
  } else if (opts.suite === "hard") {
    selected = BENCHMARK_CASES.filter((c) => c.difficulty !== "EASY");
  }

  if (selected.length === 0) {
    throw new Error("No matching benchmark cases selected.");
  }

  const runId = `${opts.tag}_${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const runDir = path.join(RESULTS_DIR, runId);
  fs.mkdirSync(runDir, { recursive: true });

  const records = [];
  for (const bench of selected) {
    auditNoBenchmarkHardcoding();
    const rec = await runSingleCase(bench, opts, runDir);
    records.push(rec);
  }
  writeConsolidatedReport(records, opts, runDir);
})().catch((err) => {
  console.error("BENCHMARK RUNNER ERROR:", err);
  process.exit(1);
});
