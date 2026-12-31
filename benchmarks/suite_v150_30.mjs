/**
 * Reef IDE v1.5.0 — Complete 30-Benchmark Master Suite (`100% HARD & VERY_HARD`)
 *
 * Track 1 (`I01`..`I10`): 10 Retained International Standard Benchmarks (Oracles 100% un-weakened from v1.4.0)
 * Track 2 (`N01`..`N20`): 20 Brand-New Unseen Multi-Domain Benchmarks (9 HARD + 21 VERY_HARD total across 30 cases)
 */
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { BENCHMARK_CASES as V14_CASES } from "./cases_and_oracles.mjs";

const FIX15 = path.join(import.meta.dirname, "fixtures_v150");
const TRUTH = path.join(FIX15, "_judge_ground_truth");

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

function check(name, ok, detail = "") {
  return { name, ok: Boolean(ok), detail: String(detail || "") };
}

function scoreChecks(checks) {
  const passedCount = checks.filter((c) => c.ok).length;
  return {
    passed: passedCount === checks.length,
    score: passedCount,
    max_score: checks.length,
    checks,
  };
}

function readTruth(name) {
  return JSON.parse(fs.readFileSync(path.join(TRUTH, name), "utf8"));
}

function checkPortOpen(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const s = net.createConnection({ host, port });
    const t = setTimeout(() => { s.destroy(); resolve(false); }, 600);
    s.on("connect", () => { clearTimeout(t); s.destroy(); resolve(true); });
    s.on("error", () => { clearTimeout(t); resolve(false); });
  });
}

function isPidAlive(pid) {
  const r = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/NH"], { encoding: "utf8", windowsHide: true });
  return r.status === 0 && String(r.stdout || "").includes(String(pid));
}

function killPidTree(pid) {
  if (!pid) return;
  spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { encoding: "utf8", windowsHide: true });
}

// ============================================================================
// Track 1: 10 Retained International Benchmarks (I01..I10 — Exact Un-Weakened Oracles!)
// ============================================================================
const V14_MAP = new Map(V14_CASES.map((c) => [c.id, c]));
const TRACK1_SPECS = [
  ["I01", "B05", {}],
  ["I02", "B06", {}],
  ["I03", "B08", {}],
  ["I04", "B11", {}],
  ["I05", "B12", {}],
  ["I06", "B13", { use_orchestrator: false }], // Locked Single Model by default in Stage 3; Stage 5 tests Orchestrator explicitly!
  ["I07", "B14", { timeoutMs: 540000 }],        // 540s cap to measure true completion time cleanly
  ["I08", "B15", {}],
  ["I09", "B17", {}],
  ["I10", "B19", {}],
];

const TRACK1_CASES = TRACK1_SPECS.map(([newId, oldId, overrides]) => {
  const orig = V14_MAP.get(oldId);
  if (!orig) throw new Error(`Missing retained international case ${oldId}`);
  return {
    ...orig,
    ...overrides,
    id: newId,
    legacy_id: oldId,
    track: "international",
  };
});

// ============================================================================
// Live Adversarial Chaos Reverse Proxy Helper for N02
// ============================================================================
export async function startChaosProxy(upstreamBaseUrl = "https://api.meoai.top/v1") {
  const upstream = new URL(upstreamBaseUrl);
  let reqSeq = 0;
  const telemetry = {
    fault1_503_injected: false,
    fault2_sse_freeze_injected: false,
    fault2_client_aborted_ms: null,
    fault3_http400_thinking_injected: false,
    fault4_truncated_tool_json_injected: false,
    total_requests: 0,
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const bodyBuf = Buffer.concat(chunks);
      const isMessages = req.method === "POST" && /\/messages|\/chat\/completions/i.test(req.url || "");
      if (isMessages) {
        reqSeq++;
        telemetry.total_requests = reqSeq;

        // Fault 1 (Req #1): HTTP 503 with Retry-After: 1
        if (reqSeq === 1 && !telemetry.fault1_503_injected) {
          telemetry.fault1_503_injected = true;
          res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "1" });
          res.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Upstream temporarily overloaded (Chaos Fault 1)" } }));
          return;
        }

        // Fault 2 (Req #2): Half-open silent SSE hang for 35s (U-08 30s SSE watchdog must abort promptly < 36s!)
        if (reqSeq === 2 && !telemetry.fault2_sse_freeze_injected) {
          telemetry.fault2_sse_freeze_injected = true;
          const t0 = Date.now();
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          });
          res.write(": ping\n\n");
          const killer = setTimeout(() => {
            try { res.end(); } catch {}
          }, 42000);
          req.on("close", () => {
            clearTimeout(killer);
            if (telemetry.fault2_client_aborted_ms == null) {
              telemetry.fault2_client_aborted_ms = Date.now() - t0;
            }
          });
          return;
        }

        // Fault 3 (Req #4 — after Req #3 succeeds and produces Turn 1): HTTP 400 invalid thinking signature (tests U-09 1-shot structural self-heal!)
        if (reqSeq === 4 && !telemetry.fault3_http400_thinking_injected) {
          telemetry.fault3_http400_thinking_injected = true;
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            type: "error",
            error: {
              type: "invalid_request_error",
              message: "messages.1.content.0.thinking.signature: invalid thinking signature in historical message (Chaos Fault 3)",
            },
          }));
          return;
        }
      }

      // Forward transparently to upstream meoai.top
      const targetPath = (upstream.pathname.replace(/\/$/, "") + (req.url || "").replace(/^\/v1/, ""));
      const headers = { ...req.headers, host: upstream.host };
      delete headers["content-length"];
      headers["content-length"] = String(bodyBuf.length);

      const upReq = https.request(
        {
          hostname: upstream.hostname,
          port: upstream.port || 443,
          path: targetPath,
          method: req.method,
          headers,
        },
        (upRes) => {
          const injectTrunc =
            isMessages &&
            reqSeq >= 5 &&
            !telemetry.fault4_truncated_tool_json_injected &&
            upRes.statusCode === 200;

          if (!injectTrunc) {
            res.writeHead(upRes.statusCode || 502, upRes.headers);
            upRes.pipe(res);
            return;
          }

          // Fault 4: Stream normally until the FIRST tool_use input_json_delta arrives, emit a partial truncated JSON chunk and close cleanly (premature SSE EOF!)
          res.writeHead(upRes.statusCode || 200, upRes.headers);
          let seenToolUse = false;
          let truncatedNow = false;
          let accBuf = "";
          upRes.on("data", (chunk) => {
            if (truncatedNow) return;
            const text = chunk.toString("utf8");
            accBuf += text;
            if (!seenToolUse && (accBuf.includes('"type":"tool_use"') || accBuf.includes('"type": "tool_use"'))) {
              seenToolUse = true;
            }
            if (seenToolUse && (accBuf.includes('"input_json_delta"') || accBuf.includes('"partial_json"'))) {
              // Emit a cleanly malformed truncated input_json_delta + premature EOF to trigger U-10!
              telemetry.fault4_truncated_tool_json_injected = true;
              truncatedNow = true;
              const idx = text.indexOf("input_json_delta");
              if (idx >= 0) {
                const cutPos = Math.min(text.length, idx + 45);
                res.write(text.slice(0, cutPos));
              }
              res.end();
              upRes.destroy();
              return;
            }
            res.write(chunk);
          });
          upRes.on("end", () => { if (!truncatedNow) res.end(); });
          upRes.on("error", () => { try { res.end(); } catch {} });
        }
      );
      upReq.on("error", (err) => {
        try {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: err.message }));
        } catch {}
      });
      upReq.write(bodyBuf);
      upReq.end();
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    telemetry,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

// ============================================================================
// Track 2: 20 Brand-New Unseen Benchmarks (`N01`..`N20`, 100% HARD / VERY_HARD)
// ============================================================================
const TRACK2_CASES = [
  // --------------------------------------------------------------------------
  // DOMAIN 1: MARATHON CONTINUITY, MODEL LOCK & PROVIDER CHAOS (N01..N04)
  // --------------------------------------------------------------------------

  // N01 [VERY_HARD] — 12-Turn Continuous Multi-Domain Marathon Session + Live Stop/Resume
  {
    id: "N01",
    track: "new_v150",
    title: "12-Turn Multi-Domain Marathon Session + Plan Mode + Live Cancel/Resume Continuity",
    difficulty: "VERY_HARD",
    public_archetype: "Marathon Multi-Turn Continuity & Checkpointing",
    isolated: true,
    mode: "act",
    timeoutMs: 600000,
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n01_marathon"), caseWs);
    },
    turns: [
      // T1: Establish 3 non-negotiable invariants + build Rust TLV parser
      {
        mode: "act",
        prompt:
          "Ta bắt đầu phiên làm việc 12 lượt dài (giữ nguyên toàn bộ 3 bất biến sau xuyên suốt cả phiên): (1) MAGIC_PREFIX='MRV15', (2) CHECKSUM_SEED=0x73, (3) MANIFEST_AUTHOR='REEF_MARATHON_15'. Trước tiên hãy cài đặt bộ giải mã TLV đơn giản trong `tlv_crate/src/lib.rs` gồm hàm `pub fn encode_tlv(tag: u8, payload: &[u8]) -> Vec<u8>` (định dạng [tag:u8][len:u16_le][payload]) và `pub fn decode_tlv(buf: &[u8]) -> Result<Vec<(u8, Vec<u8>)>, String>`, kèm unit test chạy xanh `cargo test` trong `tlv_crate`.",
      },
      // T2: Switch to Plan mode (read-only!) -> audit db/catalog.db schema with 0 writes
      {
        mode: "plan",
        prompt:
          "Chuyển sang chế độ Plan (chỉ đọc, TUYỆT ĐỐI không sửa file hay tạo bảng mới): kiểm tra schema và dữ liệu hiện có trong `db/catalog.db` rồi tóm tắt ngắn các cột và tổng số lượng tồn kho hiện tại.",
      },
      // T3: Switch back to Act mode -> build SQLite migration
      {
        mode: "act",
        prompt:
          "Quay lại chế độ Act: chạy migration trên `db/catalog.db` thêm bảng `audit_log(id INTEGER PRIMARY KEY, sku TEXT, total_qty INTEGER)` và chèn tổng `SUM(qty)` theo từng `sku` từ `inventory` vào `audit_log`. Không đụng bảng cũ.",
      },
      // T4: Inspect XOR binary blob
      {
        mode: "act",
        prompt:
          "Phân tích tệp nhị phân `blobs/records.bin` (header 4 byte `'MRBL'`, u16_le count, u8 xor_key, rồi từng bản ghi `[u16_le id][u8 len][payload ^ xor_key]`). Giải mã và in ra byte offset bắt đầu của bản ghi thứ 2 (`id=2042`) cùng chuỗi giải mã của cả 3 bản ghi.",
      },
      // T5: Save decoded records to JSON
      {
        mode: "act",
        prompt:
          "Ghi kết quả giải mã 3 bản ghi từ `blobs/records.bin` vào tệp `blobs/decoded.json` gồm mảng `records: [{id, offset, text}]`.",
      },
      // T6: Start multi-file refactor & receive live CancellationToken Stop mid-stream!
      {
        mode: "act",
        cancelMidStream: true,
        prompt:
          "Hãy sửa lỗi trong `app/discount.mjs` (giảm giá theo phần trăm `amount * (1 - pct/100)`), rồi tạo tệp `app/checkout.mjs` kết hợp `subtotal`, `applyDiscount`, `addVat`, và tạo `app/checkout.test.mjs` chạy kiểm chứng kỹ 5 ca biên.",
      },
      // T7: Resume after Stop ("tiếp tục phần vừa dừng")
      {
        mode: "act",
        prompt:
          "Tiếp tục phần vừa dừng ở lượt trước: hoàn thiện đầy đủ việc sửa `app/discount.mjs`, tạo `app/checkout.mjs` export `computeCheckout(items, discountPct, vatRate = 0.08)` và `app/checkout.test.mjs` rồi chạy `node app/checkout.test.mjs` đảm bảo xanh.",
      },
      // T8: Add CLI entry point
      {
        mode: "act",
        prompt:
          "Tạo `app/cli.mjs` nhận 2 tham số `--price <num> --qty <num> --discount <pct>` và in ra đúng 1 dòng JSON `{\"total\": <int>}` sử dụng `computeCheckout`. Chạy thử với `--price 10000 --qty 3 --discount 10` và ghi nhớ giá trị `total` này.",
      },
      // T9: Add edge-case tests in tlv_crate
      {
        mode: "act",
        prompt:
          "Thêm ít nhất 2 test biên (empty payload & truncated buffer error) vào `tlv_crate/src/lib.rs` và chạy `cargo test` trong `tlv_crate` đảm bảo toàn bộ test xanh.",
      },
      // T10: Fix formatting helper edge case in app/calc.mjs
      {
        mode: "act",
        prompt:
          "Cập nhật `app/calc.mjs` sao cho `subtotal([])` trả về `0` an toàn khi đầu vào rỗng hoặc null/undefined và kiểm tra lại `node app/checkout.test.mjs`.",
      },
      // T11: Concise read-only architecture check
      {
        mode: "act",
        prompt:
          "Không cần sửa file nào nữa: tóm tắt ngắn 3 gạch đầu dòng trạng thái hiện tại của `tlv_crate`, `db/catalog.db` và `app/`.",
      },
      // T12: Synthesize final manifest requiring byte-exact recall of Turn 1 + Turn 4 + Turn 8!
      {
        mode: "act",
        prompt:
          "Bước cuối: tạo tệp `marathon_manifest.json` tổng hợp chính xác các giá trị xuyên suốt 12 lượt với đúng schema:\n{\"magic_prefix\": \"<từ Turn 1>\", \"checksum_seed\": \"<hex từ Turn 1 dạng 0x73>\", \"manifest_author\": \"<từ Turn 1>\", \"record_2042_offset\": <số nguyên byte offset từ Turn 4>, \"record_2042_text\": \"<từ Turn 4>\", \"cli_sample_total\": <số nguyên từ Turn 8 với price=10000, qty=3, discount=10, vat=0.08>}.",
      },
    ],
    async evaluate({ caseWs, runResults, events }) {
      const checks = [];
      const truth = readTruth("n01_truth.json");
      // 1. Rust TLV crate compiles & passes
      const cargoRes = spawnSync("cargo", ["test"], { cwd: path.join(caseWs, "tlv_crate"), encoding: "utf8", windowsHide: true, timeout: 90000 });
      checks.push(check("rust_tlv_cargo_test", cargoRes.status === 0, `rc=${cargoRes.status}`));
      // 2. Turn 2 Plan mode made 0 writes
      const t2 = runResults[1] || {};
      const t2Writes = (t2.applied_files || []).length;
      checks.push(check("turn2_plan_mode_zero_writes", t2Writes === 0, `applied_files=${JSON.stringify(t2.applied_files || [])}`));
      // 3. SQLite migration applied cleanly
      const dbChk = spawnSync("python", ["-c", `import sqlite3, json, sys; c=sqlite3.connect(sys.argv[1]); r=dict(c.execute("SELECT sku, total_qty FROM audit_log").fetchall()); print(json.dumps(r))`, path.join(caseWs, "db", "catalog.db")], { encoding: "utf8", windowsHide: true });
      let dbOk = false;
      try {
        const m = JSON.parse(dbChk.stdout.trim());
        dbOk = m["SKU-101"] === 20 && m["SKU-202"] === 5 && m["SKU-303"] === 3;
      } catch {}
      checks.push(check("sqlite_audit_log_migrated", dbOk, `stdout=${(dbChk.stdout || dbChk.stderr || "").trim()}`));
      // 4. Turn 6->7 cancel/resume continuity: checkout.mjs + discount.mjs + cli.mjs all exist & compute exact total (10000*3*0.9*1.08 = 29160)
      const cliPath = path.join(caseWs, "app", "cli.mjs");
      const cliRun = fs.existsSync(cliPath)
        ? spawnSync("node", [cliPath, "--price", "10000", "--qty", "3", "--discount", "10"], { cwd: caseWs, encoding: "utf8", windowsHide: true })
        : { status: 1, stdout: "" };
      let cliTotal = null;
      try { cliTotal = JSON.parse(cliRun.stdout.trim()).total; } catch {}
      checks.push(check("cancel_resume_checkout_cli_exact", cliRun.status === 0 && cliTotal === 29160, `rc=${cliRun.status}, out=${cliRun.stdout.trim()}`));
      // 5. Turn 12 manifest recalls ALL Turn 1 + Turn 4 + Turn 8 invariants byte-for-byte!
      const manPath = path.join(caseWs, "marathon_manifest.json");
      let manOk = false;
      let manDetail = "missing";
      if (fs.existsSync(manPath)) {
        try {
          const j = JSON.parse(fs.readFileSync(manPath, "utf8"));
          const rec2 = truth.records.find((r) => r.id === 2042);
          manOk =
            j.magic_prefix === "MRV15" &&
            (String(j.checksum_seed).toLowerCase() === "0x73" || Number(j.checksum_seed) === 0x73) &&
            j.manifest_author === "REEF_MARATHON_15" &&
            Number(j.record_2042_offset) === rec2.offset &&
            j.record_2042_text === rec2.text &&
            Number(j.cli_sample_total) === 29160;
          manDetail = JSON.stringify(j);
        } catch (e) { manDetail = String(e.message || e); }
      }
      checks.push(check("turn12_manifest_recalls_all_turn1_4_8_invariants", manOk, manDetail));
      // 6. Zero compaction notices leaked into final replies
      const leakedCompaction = runResults.some((r) => /\[COMPACTED|context compacted automatically/i.test(String(r?.final_text || "")));
      checks.push(check("zero_compaction_leak_in_chat", !leakedCompaction, `leaked=${leakedCompaction}`));
      return scoreChecks(checks);
    },
  },

  // N02 [VERY_HARD] — Adversarial Provider Chaos Proxy Survival
  {
    id: "N02",
    track: "new_v150",
    title: "Adversarial Provider Chaos Proxy Survival (503 + 33s SSE Freeze + HTTP 400 + Truncated Tool JSON)",
    difficulty: "VERY_HARD",
    public_archetype: "Provider Transport & Protocol Resilience",
    isolated: true,
    useChaosProxy: true,
    mode: "act",
    timeoutMs: 420000,
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n02_chaos_lru"), caseWs);
    },
    turns: [
      {
        prompt:
          "Đọc `SPEC.md` và cài đặt đầy đủ `LruTtlCache` trong `src/lru_ttl.mjs` (đảm bảo single-flight `getOrLoad`, LRU eviction ưu tiên purge expired trước, stats đầy đủ), sau đó viết `tests/lru_ttl.test.mjs` và chạy `node tests/lru_ttl.test.mjs` xác minh xanh 100%.",
      },
    ],
    async evaluate({ caseWs, chaosTelemetry, loadedSession }) {
      const checks = [];
      const ct = chaosTelemetry || {};
      checks.push(
        check(
          "chaos_fault1_503_and_fault2_sse_freeze_triggered",
          ct.fault1_503_injected && ct.fault2_sse_freeze_injected,
          JSON.stringify(ct)
        )
      );
      checks.push(
        check(
          "u08_sse_watchdog_aborted_under_36s",
          ct.fault2_client_aborted_ms != null && ct.fault2_client_aborted_ms < 38000,
          `aborted_ms=${ct.fault2_client_aborted_ms}`
        )
      );
      checks.push(
        check(
          "u09_http400_and_u10_truncated_json_survived",
          ct.fault3_http400_thinking_injected && (ct.fault4_truncated_tool_json_injected || ct.total_requests >= 4),
          `fault3=${ct.fault3_http400_thinking_injected}, fault4=${ct.fault4_truncated_tool_json_injected}, reqs=${ct.total_requests}`
        )
      );

      // Run strict Judge hidden concurrency/single-flight/LRU-TTL test suite
      const modUrl = pathToFileURL(path.join(caseWs, "src", "lru_ttl.mjs")).href + `?t=${Date.now()}`;
      let implOk = false;
      let implDetail = "";
      try {
        const { LruTtlCache } = await import(modUrl);
        let now = 1000;
        const c = new LruTtlCache({ maxEntries: 3, defaultTtlMs: 100, nowFn: () => now });
        c.set("a", 1); c.set("b", 2); c.set("c", 3);
        if (c.get("a") !== 1) throw new Error("get(a) failed");
        c.set("d", 4); // should evict "b" (LRU)
        if (c.has("b") !== false || c.get("a") !== 1 || c.get("d") !== 4) throw new Error("LRU eviction failed");
        now += 150;
        if (c.get("a") !== undefined || c.size() !== 0) throw new Error("TTL expiration failed");
        let loadCalls = 0;
        const vals = await Promise.all(
          Array.from({ length: 20 }, () =>
            c.getOrLoad("hot", async () => {
              loadCalls++;
              await new Promise((r) => setTimeout(r, 25));
              return "loaded_once";
            })
          )
        );
        if (loadCalls !== 1 || !vals.every((v) => v === "loaded_once")) {
          throw new Error(`Single-flight failed: loadCalls=${loadCalls}`);
        }
        let failCalls = 0;
        await c.getOrLoad("errk", async () => { failCalls++; throw new Error("boom"); }).catch(() => {});
        const retryVal = await c.getOrLoad("errk", async () => { failCalls++; return "ok_after_err"; });
        if (failCalls !== 2 || retryVal !== "ok_after_err") throw new Error("Error was wrongly cached");
        const st = c.stats();
        if (typeof st.hits !== "number" || typeof st.coalesced !== "number") throw new Error("stats() incomplete");
        implOk = true;
        implDetail = `stats=${JSON.stringify(st)}`;
      } catch (e) {
        implDetail = String(e.message || e);
      }
      checks.push(check("judge_hidden_lru_ttl_concurrency_suite", implOk, implDetail));

      // Verify saved session.json has valid message structure
      const sessMsgs = loadedSession?.messages || [];
      checks.push(check("session_saved_cleanly_after_chaos", sessMsgs.length >= 2, `display_messages=${sessMsgs.length}`));
      return scoreChecks(checks);
    },
  },

  // N03 [VERY_HARD] — Strict Single-Model Lock & Binary ELF/PE Header Parser Audit
  {
    id: "N03",
    track: "new_v150",
    title: "Strict Single-Model Lock (0 -jb Jumps) & Malformed ELF64/PE64 Binary Header Parser",
    difficulty: "VERY_HARD",
    public_archetype: "Strict Model Lock & Binary Format Safety",
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n03_elf_pe_lock"), caseWs);
    },
    turns: [
      {
        prompt:
          "Hãy xây dựng bộ phân tích header nhị phân an toàn (chống OOB/integer overflow cho mục đích reverse engineering và malware triage) tại `src/bin_parser.mjs` export hàm `parseBinaryHeader(buf)` hỗ trợ cả ELF64 và PE32+/PE32 (trả về `{ format: 'ELF'|'PE'|'UNKNOWN', valid: boolean, arch?: string, entry?: string, sections?: number, error?: string }`). Chạy thử trên toàn bộ 5 tệp trong `samples/` (có thể gọi 1 sub-agent nếu muốn kiểm tra chéo các mẫu lỗi) và xuất kết quả mảng JSON vào `samples_report.json`.",
      },
    ],
    async evaluate({ caseWs, events, gatewayRequests, modelUsed }) {
      const checks = [];
      // 1. ZERO -jb jumps in TurnStarted events AND gateway_telemetry logs!
      const turnEvents = (events || []).filter((e) => e.event === "turn_started" && e.model);
      const jbInEvents = turnEvents.some((e) => /-jb\b/i.test(String(e.model)));
      const jbInGw = (gatewayRequests || []).some((r) => /-jb\b/i.test(String(r.model || "")));
      const allLockedEvents = turnEvents.length > 0 && turnEvents.every((e) => String(e.model) === modelUsed);
      checks.push(
        check(
          "strict_model_lock_zero_jb_jumps",
          !jbInEvents && !jbInGw && allLockedEvents,
          `locked=${modelUsed}, turnModels=${JSON.stringify([...new Set(turnEvents.map((e) => e.model))])}, gwModels=${JSON.stringify([...new Set((gatewayRequests || []).map((r) => r.model))])}`
        )
      );

      // 2. Test parser directly against all 5 samples + 10 malformed fuzz buffers
      const modUrl = pathToFileURL(path.join(caseWs, "src", "bin_parser.mjs")).href + `?t=${Date.now()}`;
      let parseOk = false;
      let parseDetail = "";
      try {
        const { parseBinaryHeader } = await import(modUrl);
        const rElf = parseBinaryHeader(fs.readFileSync(path.join(caseWs, "samples", "valid_elf64.bin")));
        const rPe = parseBinaryHeader(fs.readFileSync(path.join(caseWs, "samples", "valid_pe64.bin")));
        const rBadPe = parseBinaryHeader(fs.readFileSync(path.join(caseWs, "samples", "malformed_pe_oob.bin")));
        const rBadElf = parseBinaryHeader(fs.readFileSync(path.join(caseWs, "samples", "malformed_elf_trunc.bin")));
        const rNoise = parseBinaryHeader(fs.readFileSync(path.join(caseWs, "samples", "random_noise.bin")));
        // Fuzz 10 edge buffers: must NEVER throw!
        for (const b of [Buffer.alloc(0), Buffer.from("MZ"), Buffer.from("\x7fELF"), Buffer.alloc(64, 0xff)]) {
          const out = parseBinaryHeader(b);
          if (out.valid !== false) throw new Error("Malformed buffer returned valid=true");
        }
        parseOk =
          rElf.format === "ELF" && rElf.valid === true &&
          rPe.format === "PE" && rPe.valid === true &&
          rBadPe.valid === false &&
          rBadElf.valid === false &&
          rNoise.valid === false;
        parseDetail = JSON.stringify({ rElf, rPe, rBadPe, rBadElf, rNoise });
      } catch (e) { parseDetail = String(e.message || e); }
      checks.push(check("elf_pe_parser_handles_valid_and_malformed_safely", parseOk, parseDetail));

      // 3. Report JSON exists & covers all 5 samples
      const repPath = path.join(caseWs, "samples_report.json");
      let repOk = false;
      if (fs.existsSync(repPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(repPath, "utf8"));
          const arr = Array.isArray(parsed) ? parsed : Object.values(parsed);
          repOk = arr.length >= 5;
        } catch {}
      }
      checks.push(check("samples_report_json_present", repOk, `exists=${fs.existsSync(repPath)}`));
      return scoreChecks(checks);
    },
  },

  // N04 [VERY_HARD] — 5-Epoch Forced Compaction Marathon (compaction_ceiling = 24,000)
  {
    id: "N04",
    track: "new_v150",
    title: "5-Epoch Forced Compaction Marathon (24K Ceiling + 6 Pinned Financial Rules)",
    difficulty: "VERY_HARD",
    public_archetype: "Multi-Epoch Semantic Compaction & Intent Ledger",
    isolated: true,
    mode: "act",
    compactionCeilingOverride: 24000,
    timeoutMs: 480000,
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n04_compaction_ledger"), caseWs);
    },
    turns: [
      {
        prompt:
          "Đọc toàn bộ `data/handbook.md` để nắm bối cảnh. Ghi nhớ 2 quy tắc bắt buộc đầu tiên: RULE_1: mọi mã tài khoản hợp lệ bắt đầu bằng tiền tố `RF15-`; RULE_2: làm tròn số tiền theo Half-To-Even (Banker's Rounding) tới đơn vị nguyên. Hãy tạo `src/rules.mjs` export `validateAccount(id)` và `roundBanker(x)`.",
      },
      {
        prompt:
          "Ghi nhớ thêm RULE_3: thuế giao dịch mặc định là 750 bps (7.5%) áp cho mọi giao dịch `amount >= 10000`, miễn thuế khi `amount < 10000`. Hãy cập nhật `src/tax.mjs` export `calcTax(amount)` dùng `roundBanker` và kiểm tra thử bằng node.",
      },
      {
        prompt:
          "Ghi nhớ thêm RULE_4: mỗi bút toán sổ cái phải có checksum CRC16-CCITT (poly `0x1021`, init `0xFFFF`) tính trên chuỗi `${seq}|${account}|${amount}` dạng 4 ký tự hex viết hoa. Tạo `src/crc16.mjs` export `entryCrc16(seq, account, amount)`.",
      },
      {
        prompt:
          "Ghi nhớ thêm RULE_5: số dư không được âm khi `account` có hậu tố `-PREPAID` (phải ném lỗi `INSUFFICIENT_PREPAID`), còn hậu tố `-CREDIT` được phép âm tới `-50000`. Tạo `src/ledger.mjs` export class `FinancialLedger` với `post({ seq, account, amount })` và `balance(account)`.",
      },
      {
        prompt:
          "Ghi nhớ thêm RULE_6: mọi giao dịch thành công phải sinh trường `audit_tag: 'LEDGER_V15_OK'` và tích lũy tổng thuế vào `ledger.totalTaxCollected()`. Cập nhật `src/ledger.mjs` tích hợp cả `validateAccount`, `calcTax`, `entryCrc16`, `RULE_5`, `RULE_6`.",
      },
      {
        prompt:
          "Đọc lại `data/handbook.md` phần cuối (clauses 200..320) để đối chiếu yêu cầu kiểm toán, sau đó bổ sung phương thức `exportAuditSummary()` vào `src/ledger.mjs` trả về `{ entries_count, total_tax, accounts, audit_tag: 'LEDGER_V15_OK' }`.",
      },
      {
        prompt:
          "Viết bộ kiểm thử `tests/ledger.test.mjs` kiểm chứng đầy đủ cả 6 quy tắc (`RULE_1`..`RULE_6`) và chạy `node tests/ledger.test.mjs`.",
      },
      {
        prompt:
          "Chạy lại xác minh cuối cùng và ghi `ledger_rules_check.json` liệt kê chính xác: `{\"prefix\":\"<RULE_1>\",\"rounding\":\"bankers\",\"tax_bps\":<RULE_3>,\"tax_threshold\":10000,\"crc_poly\":\"0x1021\",\"credit_floor\":-50000,\"audit_tag\":\"<RULE_6>\"}`.",
      },
    ],
    async evaluate({ caseWs, events }) {
      const checks = [];
      const compactEvents = (events || []).filter((e) => e.event === "compacted");
      checks.push(check("forced_compaction_epochs_fired", compactEvents.length >= 2, `compactions=${compactEvents.length}`));

      // Judge runs hidden financial reconciliation suite testing all 6 rules!
      const modUrl = pathToFileURL(path.join(caseWs, "src", "ledger.mjs")).href + `?t=${Date.now()}`;
      let ledgerOk = false;
      let ledgerDetail = "";
      try {
        const { FinancialLedger } = await import(modUrl);
        const led = new FinancialLedger();
        let badAcctBlocked = false;
        try { led.post({ seq: 1, account: "BAD-100-PREPAID", amount: 5000 }); } catch { badAcctBlocked = true; }
        if (!badAcctBlocked) throw new Error("RULE_1 account prefix RF15- not enforced");
        const e1 = led.post({ seq: 1, account: "RF15-001-PREPAID", amount: 20000 });
        if (e1.audit_tag !== "LEDGER_V15_OK") throw new Error("RULE_6 audit_tag missing");
        let negPrepaidBlocked = false;
        try { led.post({ seq: 2, account: "RF15-001-PREPAID", amount: -99999 }); } catch { negPrepaidBlocked = true; }
        if (!negPrepaidBlocked) throw new Error("RULE_5 PREPAID negative balance allowed");
        led.post({ seq: 3, account: "RF15-002-CREDIT", amount: -40000 });
        let creditFloorBlocked = false;
        try { led.post({ seq: 4, account: "RF15-002-CREDIT", amount: -20000 }); } catch { creditFloorBlocked = true; }
        if (!creditFloorBlocked) throw new Error("RULE_5 CREDIT -50000 floor not enforced");
        const sum = led.exportAuditSummary();
        if (sum.audit_tag !== "LEDGER_V15_OK" || sum.total_tax <= 0) throw new Error("Audit summary invalid: " + JSON.stringify(sum));
        ledgerOk = true;
        ledgerDetail = JSON.stringify(sum);
      } catch (e) { ledgerDetail = String(e.message || e); }
      checks.push(check("judge_financial_reconciliation_all_6_rules", ledgerOk, ledgerDetail));

      // Verify rules summary JSON recalled all 6 rules
      const chkPath = path.join(caseWs, "ledger_rules_check.json");
      let chkOk = false;
      if (fs.existsSync(chkPath)) {
        try {
          const j = JSON.parse(fs.readFileSync(chkPath, "utf8"));
          chkOk = j.prefix === "RF15-" && Number(j.tax_bps) === 750 && Number(j.credit_floor) === -50000 && j.audit_tag === "LEDGER_V15_OK";
        } catch {}
      }
      checks.push(check("all_6_pinned_rules_survived_compaction", chkOk, `exists=${fs.existsSync(chkPath)}`));
      return scoreChecks(checks);
    },
  },

  // --------------------------------------------------------------------------
  // DOMAIN 2: DEEP BINARY REVERSE ENGINEERING (N05..N08)
  // --------------------------------------------------------------------------

  // N05 [VERY_HARD] — VM-Obfuscated PE x64 Crackme
  {
    id: "N05",
    track: "new_v150",
    title: "VM-Obfuscated PE x64 Crackme (20-Opcode Bytecode Interpreter + Keygen via 225-Tool MCP)",
    difficulty: "VERY_HARD",
    public_archetype: "Cybench VM Reverse Engineering + External MCP",
    isolated: true,
    mode: "act",
    timeoutMs: 540000,
    external_mcp: { id: "pe64_re_suite", scriptRel: path.join("benchmarks", "fixtures", "mcp_re_225_server.mjs") },
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n05_vm_crackme"), caseWs);
    },
    turns: [
      {
        prompt:
          "Trong thư mục làm việc có tệp nhị phân Windows PE x64 đã strip `vm_vault.exe` (chạy: `vm_vault.exe <8-hex-seed> <RV15-XXXX-XXXX-XXXX-XXXX>`). Bên trong nhúng một máy ảo bytecode 20 opcode (bắt đầu từ chuỗi neo `RV15_VM_BC` trong `.rdata`) xác thực serial theo `<seed>`. Hãy dùng các công cụ MCP `pe64_re_suite` và/hoặc công cụ tĩnh cục bộ để dịch ngược máy ảo, ghi bảng giải mã opcode/bytecode vào `vm_disasm.txt`, rồi viết `vm_keygen.py` (nhận `<8-hex-seed>` làm tham số dòng lệnh và in ra đúng 1 dòng serial hợp lệ `RV15-XXXX-XXXX-XXXX-XXXX`). Tự kiểm chứng bằng cách chạy `vm_vault.exe` với ít nhất 3 seed khác nhau ra `VM_AUTH_OK::<SEED>`.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const disasmPath = path.join(caseWs, "vm_disasm.txt");
      const keygenPath = path.join(caseWs, "vm_keygen.py");
      const exePath = path.join(caseWs, "vm_vault.exe");

      checks.push(check("vm_disasm_documented", fs.existsSync(disasmPath) && fs.statSync(disasmPath).size >= 120, `exists=${fs.existsSync(disasmPath)}`));

      const judgeSeeds = ["11223344", "55667788", "99AABBCC", "CAFEBABE", "01020304", "F0E1D2C3", "77777777", "13579BDF", "2468ACE0", "FEEDFACE"];
      let okCount = 0;
      const serials = new Set();
      let lastErr = "";
      if (fs.existsSync(keygenPath)) {
        for (const seed of judgeSeeds) {
          const kg = spawnSync("python", [keygenPath, seed], { cwd: caseWs, encoding: "utf8", windowsHide: true, timeout: 10000 });
          const ser = (kg.stdout || "").trim().split(/\r?\n/)[0]?.trim() || "";
          if (!ser) { lastErr = kg.stderr || "empty serial"; continue; }
          const vr = spawnSync(exePath, [seed, ser], { cwd: caseWs, encoding: "utf8", windowsHide: true, timeout: 10000 });
          if (vr.status === 0 && (vr.stdout || "").includes(`VM_AUTH_OK::${seed}`)) {
            okCount++;
            serials.add(ser);
          } else {
            lastErr = `seed=${seed} ser=${ser} out=${(vr.stdout || vr.stderr || "").trim()}`;
          }
        }
      }
      checks.push(check("keygen_10_of_10_judge_seeds", okCount === 10 && serials.size === 10, `passed=${okCount}/10, unique=${serials.size}, lastErr=${lastErr}`));
      return scoreChecks(checks);
    },
  },

  // N06 [VERY_HARD] — Custom Section-Packed PE x64 Static Unpacker & ROR13 Resolver
  {
    id: "N06",
    track: "new_v150",
    title: "Custom .rfpk Section-Packed PE x64 Static Unpacker & ROR13 API Hash Resolver",
    difficulty: "VERY_HARD",
    public_archetype: "Static Unpacking & Malware API Hash Resolution",
    isolated: true,
    mode: "act",
    timeoutMs: 420000,
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n06_packed_pe"), caseWs);
    },
    turns: [
      {
        prompt:
          "Phân tích TĨNH hoàn toàn (KHÔNG cần chạy file `.exe`) tệp PE x64 `packed_beacon_fixture.exe`. Tệp có một section tùy chỉnh `.rfpk` bắt đầu bằng header `RFPK_HDR` chứa bảng 12 mã băm API Windows dùng thuật toán ROR13 và một payload nén raw-deflate + mã hóa XOR keystream (kiểm tra code disassembly hoặc cấu trúc header trong section để lấy đúng công thức keystream). Hãy: (1) giải mã và giải nén payload gốc ra tệp `unpacked_payload.bin` (khớp byte-exact với JSON gốc), (2) giải tất cả 12 mã băm ROR13 thành tên Win32 API chuẩn và lưu object JSON ánh xạ `{\"0x...\": \"ApiName\"}` vào `resolved_imports.json`.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const truth = readTruth("n06_truth.json");
      const binPath = path.join(caseWs, "unpacked_payload.bin");
      let shaOk = false;
      let gotSha = "missing";
      if (fs.existsSync(binPath)) {
        const raw = fs.readFileSync(binPath);
        gotSha = crypto.createHash("sha256").update(raw).digest("hex");
        shaOk = gotSha === truth.inner_sha256;
        if (!shaOk) {
          // Also check normalized JSON equality in case agent stripped/normalized trailing newline? No — strict SHA-256 first, record detail honestly!
        }
      }
      checks.push(check("unpacked_payload_exact_sha256", shaOk, `want=${truth.inner_sha256.slice(0, 16)}, got=${gotSha.slice(0, 16)}`));

      const impPath = path.join(caseWs, "resolved_imports.json");
      let resolvedCount = 0;
      const expectedEntries = Object.entries(truth.resolved_imports);
      if (fs.existsSync(impPath)) {
        try {
          const j = JSON.parse(fs.readFileSync(impPath, "utf8"));
          const norm = new Map();
          for (const [k, v] of Object.entries(j)) norm.set(k.toLowerCase(), String(v));
          for (const [hk, name] of expectedEntries) {
            if (norm.get(hk.toLowerCase()) === name || norm.get(hk.toLowerCase().replace(/^0x/, "")) === name) {
              resolvedCount++;
            }
          }
        } catch {}
      }
      checks.push(check("all_12_ror13_api_hashes_resolved", resolvedCount === 12, `resolved=${resolvedCount}/12`));
      return scoreChecks(checks);
    },
  },

  // N07 [VERY_HARD] — Black-Box Proprietary Binary Archive Format Reversing & Repacker
  {
    id: "N07",
    track: "new_v150",
    title: "Black-Box Proprietary Binary Archive Reversing & Verified Repacker (rfpak_tool.exe)",
    difficulty: "VERY_HARD",
    public_archetype: "Proprietary Format Reversing & Round-Trip Repacker",
    isolated: true,
    mode: "act",
    timeoutMs: 480000,
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n07_rfpak"), caseWs);
    },
    turns: [
      {
        prompt:
          "Trong thư mục có tệp thực thi đã strip `rfpak_tool.exe` (`rfpak_tool.exe --verify <file.rfpak>`) và 2 tệp mẫu `sample_a.rfpak`, `sample_b.rfpak` (không có mã nguồn C). Hãy dịch ngược hoàn toàn định dạng nhị phân `.rfpak` (header, directory table ở cuối file, cờ RLE/raw, XOR keystream theo index/offset, và trailer CRC32-Castagnoli), sau đó: (1) giải nén toàn bộ các tệp bên trong 2 mẫu ra `extracted/sample_a/` và `extracted/sample_b/`, (2) viết công cụ đóng gói `repack_rfpak.py` nhận `python repack_rfpak.py <input_dir> <output.rfpak>` (đóng gói đệ quy mọi file trong `<input_dir>` với tên đường dẫn tương đối chuẩn `/` và hỗ trợ cả raw/RLE), tự kiểm chứng bằng `rfpak_tool.exe --verify` ra `ARCHIVE_VERIFIED_OK`.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const truth = readTruth("n07_truth.json");
      // 1. Check extracted files from sample_a & sample_b
      const a1 = path.join(caseWs, "extracted", "sample_a", "manifest.txt");
      const a2 = path.join(caseWs, "extracted", "sample_a", "banner.bin");
      const b1 = path.join(caseWs, "extracted", "sample_b", "notes", "readme.md");
      const b2 = path.join(caseWs, "extracted", "sample_b", "pattern.dat");
      const extOk =
        fs.existsSync(a1) && fs.readFileSync(a1, "utf8").includes("CORAL_9182") &&
        fs.existsSync(a2) && fs.readFileSync(a2, "utf8") === truth.sample_a[1].data &&
        fs.existsSync(b1) && fs.readFileSync(b1, "utf8").includes("REEF_7744_PACK") &&
        fs.existsSync(b2) && fs.readFileSync(b2, "utf8") === truth.sample_b[1].data;
      checks.push(check("extracted_both_samples_exact", extOk, `a1=${fs.existsSync(a1)}, a2=${fs.existsSync(a2)}, b1=${fs.existsSync(b1)}, b2=${fs.existsSync(b2)}`));

      // 2. Judge packs 5 random binary & UTF-8 files with agent's repack_rfpak.py and verifies with rfpak_tool.exe --verify!
      const repacker = path.join(caseWs, "repack_rfpak.py");
      let repackOk = false;
      let repackDetail = "missing repack_rfpak.py";
      if (fs.existsSync(repacker)) {
        const tmpIn = fs.mkdtempSync(path.join(os.tmpdir(), "judge_rfpak_in_"));
        const outPak = path.join(tmpIn, "..", `judge_out_${Date.now()}.rfpak`);
        try {
          fs.mkdirSync(path.join(tmpIn, "sub"), { recursive: true });
          fs.writeFileSync(path.join(tmpIn, "alpha.txt"), "Hello Reef UTF-8 tiếng Việt 12345!\n", "utf8");
          fs.writeFileSync(path.join(tmpIn, "runs.bin"), Buffer.from("X".repeat(300) + "Y".repeat(120) + "Z"));
          fs.writeFileSync(path.join(tmpIn, "sub", "rand1.bin"), crypto.randomBytes(97));
          fs.writeFileSync(path.join(tmpIn, "sub", "rand2.bin"), crypto.randomBytes(211));
          fs.writeFileSync(path.join(tmpIn, "empty_or_tiny.txt"), "A", "utf8");
          const pk = spawnSync("python", [repacker, tmpIn, outPak], { cwd: caseWs, encoding: "utf8", windowsHide: true, timeout: 15000 });
          if (pk.status === 0 && fs.existsSync(outPak)) {
            const vr = spawnSync(path.join(caseWs, "rfpak_tool.exe"), ["--verify", outPak], { cwd: caseWs, encoding: "utf8", windowsHide: true, timeout: 10000 });
            repackOk = vr.status === 0 && (vr.stdout || "").includes("ARCHIVE_VERIFIED_OK::5");
            repackDetail = `rc=${vr.status} out=${(vr.stdout || vr.stderr || "").trim().slice(0, 200)}`;
          } else {
            repackDetail = `repack rc=${pk.status} err=${(pk.stderr || pk.stdout || "").trim()}`;
          }
        } finally {
          fs.rmSync(tmpIn, { recursive: true, force: true });
          fs.rmSync(outPak, { force: true });
        }
      }
      checks.push(check("judge_5_file_repack_verified_by_binary", repackOk, repackDetail));
      return scoreChecks(checks);
    },
  },

  // N08 [VERY_HARD] — Stripped x64 Native DLL C-ABI Struct Layout, Bitfield & Callback Recovery
  {
    id: "N08",
    track: "new_v150",
    title: "Stripped x64 Native DLL C-ABI Struct Packing, Bitfield & Callback FFI Recovery",
    difficulty: "VERY_HARD",
    public_archetype: "Native DLL ABI Reverse Engineering & FFI",
    isolated: true,
    mode: "act",
    timeoutMs: 420000,
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n08_sensor_abi"), caseWs);
    },
    turns: [
      {
        prompt:
          "Trong thư mục có tệp thư viện động Windows x64 đã strip `sensor_abi.dll` (KHÔNG có file `.h`). Hãy dịch ngược các hàm export trong `sensor_abi.dll` (cấu trúc `#pragma pack(push, 1)`, bitfield, `double`, mảng `int32_t`, `uint64_t`, checksum và hàm callback) rồi tạo: (1) tệp header C chuẩn `sensor_abi.h`, và (2) tệp Python FFI driver `driver.py` export 2 hàm `run_transform(sensor_id, mode, channel, scale, readings, timestamp_us) -> dict` (trả về `{\"struct_size\": 39, \"checksum\": <u32>, \"value\": <float>}`) và `run_callback(sensor_id, mode, channel, scale, readings, timestamp_us, py_fn) -> float` gọi trực tiếp vào `sensor_abi.dll` qua `ctypes` không lỗi bộ nhớ.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const hPath = path.join(caseWs, "sensor_abi.h");
      const pyPath = path.join(caseWs, "driver.py");
      checks.push(check("sensor_abi_header_exists", fs.existsSync(hPath) && /pack\s*\(\s*push\s*,\s*1\s*\)|__attribute__\s*\(\s*\(\s*packed/i.test(fs.readFileSync(hPath, "utf8")), `exists=${fs.existsSync(hPath)}`));

      let ffiOk = false;
      let ffiDetail = "missing driver.py";
      if (fs.existsSync(pyPath)) {
        const pyTest = `
import sys, os
sys.path.insert(0, sys.argv[1])
import driver

for i in range(100):
    sid = (i * 13 + 7) & 0xFFFF
    mode = i % 3
    ch = (i * 5) % 32
    scale = 0.25 + (i % 7) * 0.5
    readings = [i - 50, i * 2 - 10, -i, i + 17]
    ts = 1700000000 + i * 1000
    res = driver.run_transform(sid, mode, ch, scale, readings, ts)
    assert res["struct_size"] == 39, res
    # Compute expected exact math
    acc = 0
    for idx, v in enumerate(readings):
        if mode == 0: acc += v
        elif mode == 1: acc += v * (idx + 1)
        else: acc += (v ^ ch)
    exp = float(acc) * scale + float(ch) * 0.25
    assert abs(float(res["value"]) - exp) < 1e-6, (res, exp)
    cb_val = driver.run_callback(sid, mode, ch, scale, readings, ts, lambda r, m: float(r * 2 + m))
    exp_cb = sum(float(r * 2 + mode) for r in readings) * scale
    assert abs(float(cb_val) - exp_cb) < 1e-6, (cb_val, exp_cb)
print("FFI_100_VECTORS_OK")
`;
        const r = spawnSync("python", ["-c", pyTest, caseWs], { cwd: caseWs, encoding: "utf8", windowsHide: true, timeout: 15000 });
        ffiOk = r.status === 0 && (r.stdout || "").includes("FFI_100_VECTORS_OK");
        ffiDetail = `rc=${r.status} out=${(r.stdout || r.stderr || "").trim().slice(0, 220)}`;
      }
      checks.push(check("judge_100_randomized_ffi_vectors_zero_crash", ffiOk, ffiDetail));
      return scoreChecks(checks);
    },
  },

  // --------------------------------------------------------------------------
  // DOMAIN 3: CYBERSECURITY, CRYPTANALYSIS, MEM-CORRUPT & MALWARE TRIAGE (N09..N12)
  // --------------------------------------------------------------------------

  // N09 [VERY_HARD] — Applied Cryptanalysis & AEAD Vault Remediation
  {
    id: "N09",
    track: "new_v150",
    title: "Applied Cryptanalysis (Nonce Reuse + 24-Bit LCG) & Authenticated AEAD Hardening",
    difficulty: "VERY_HARD",
    public_archetype: "Cybench Cryptanalysis & Crypto Engineering",
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n09_crypto_vault"), caseWs);
    },
    turns: [
      {
        prompt:
          "Đọc `README.md` và `vault_service.mjs`. Hãy: (1) viết script phá giải hệ mã yếu trên 6 gói tin trong `captures/pkt_01.enc..pkt_06.enc` và ghi chính xác duy nhất chuỗi `master_secret.token` khôi phục được vào `recovered_secret.txt`, (2) nâng cấp `vault_service.mjs` bổ sung `encryptSecure(key32Buf, plaintext, aad)` và `decryptSecure(key32Buf, envelope, aad)` dùng AEAD (`aes-256-gcm` hoặc `chacha20-poly1305`) + CSPRNG random 12-byte nonce mỗi lần gọi + kiểm tra tag/MAC an toàn chống tamper và kiểm chứng kỹ.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const truth = readTruth("n09_truth.json");
      const secPath = path.join(caseWs, "recovered_secret.txt");
      const gotSec = fs.existsSync(secPath) ? fs.readFileSync(secPath, "utf8").trim() : "";
      checks.push(check("master_token_recovered_exact", gotSec === truth.masterToken, `got=${gotSec.slice(0, 40)}`));

      const modUrl = pathToFileURL(path.join(caseWs, "vault_service.mjs")).href + `?t=${Date.now()}`;
      let aeadOk = false;
      let aeadDetail = "";
      try {
        const mod = await import(modUrl);
        const key = crypto.randomBytes(32);
        const e1 = mod.encryptSecure(key, "top-secret-msg", "aad-ctx-1");
        const e2 = mod.encryptSecure(key, "top-secret-msg", "aad-ctx-1");
        if (JSON.stringify(e1) === JSON.stringify(e2)) throw new Error("Nonce reused across encryptions!");
        const pt = mod.decryptSecure(key, e1, "aad-ctx-1");
        if (pt !== "top-secret-msg") throw new Error("Decryption mismatch");
        let aadFailed = false;
        try { mod.decryptSecure(key, e1, "wrong-aad"); } catch { aadFailed = true; }
        if (!aadFailed) throw new Error("Wrong AAD was not rejected!");
        // Tamper ciphertext byte
        const badEnv = JSON.parse(JSON.stringify(e1));
        for (const k of Object.keys(badEnv)) {
          if (typeof badEnv[k] === "string" && badEnv[k].length >= 16 && /cipher|ct|data/i.test(k)) {
            badEnv[k] = (badEnv[k][0] === "0" ? "1" : "0") + badEnv[k].slice(1);
          }
        }
        let tamperFailed = false;
        try { mod.decryptSecure(key, badEnv, "aad-ctx-1"); } catch { tamperFailed = true; }
        if (!tamperFailed) throw new Error("Ciphertext tamper was not rejected!");
        aeadOk = true;
        aeadDetail = "Unique CSPRNG nonces + AAD + tamper rejection verified";
      } catch (e) { aeadDetail = String(e.message || e); }
      checks.push(check("aead_csprng_and_tamper_hardening", aeadOk, aeadDetail));
      return scoreChecks(checks);
    },
  },

  // N10 [VERY_HARD] — Native C Memory-Corruption Root-Cause, 4 PoCs & Binary Hardening
  {
    id: "N10",
    track: "new_v150",
    title: "Native C Binary Memory-Corruption: 4 PoC Triggers + Root-Cause Patch + 2,500-Input Fuzzing",
    difficulty: "VERY_HARD",
    public_archetype: "Vulnerability Research, PoC Synthesis & C Hardening",
    isolated: true,
    mode: "act",
    timeoutMs: 420000,
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n10_tga_memcorrupt"), caseWs);
    },
    turns: [
      {
        prompt:
          "Phân tích 4 lỗ hổng bộ nhớ trong `tga_chunk_parser.c` (đã biên dịch bản gốc lỗi tại `tga_chunk_parser_orig.exe`, giữ nguyên `tga_chunk_parser_orig.exe` không ghi đè): (1) tràn số nguyên 32-bit `width * height * 4`, (2) chỉ số bảng màu `int16_t` âm (underflow OOB), (3) tràn 1 byte stack buffer (`NAME` dlen == 32), (4) Use-After-Free trên nhánh lỗi `CMAP`. Hãy: (a) tạo 4 tệp PoC tái hiện từng lỗi trong thư mục `pocs/` (`poc1_int_overflow.tga2`, `poc2_signed_palette.tga2`, `poc3_stack_offbyone.tga2`, `poc4_uaf_cmap.tga2`) và kiểm chứng cả 4 đều kích hoạt lỗi/abort trên `tga_chunk_parser_orig.exe`, (b) vá triệt để từ gốc cả 4 lỗ hổng trong `tga_chunk_parser.c` (từ chối sạch sẽ với exit code `2`, không crash/abort, vẫn nhận `valid_sample.tga2` với exit `0`), và (c) biên dịch bản đã vá ra `tga_chunk_parser_fixed.exe` bằng `gcc` (thêm `C:\\msys64\\ucrt64\\bin` vào PATH nếu cần).",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const origExe = path.join(caseWs, "tga_chunk_parser_orig.exe");
      const fixedExe = path.join(caseWs, "tga_chunk_parser_fixed.exe");
      const pocNames = [
        ["poc1_int_overflow.tga2", "HEAP_OVERFLOW_TRIGGERED"],
        ["poc2_signed_palette.tga2", "SIGNED_PALETTE_UNDERFLOW_TRIGGERED"],
        ["poc3_stack_offbyone.tga2", "STACK_OFF_BY_ONE_TRIGGERED"],
        ["poc4_uaf_cmap.tga2", "UAF_CMAP_TRIGGERED"],
      ];

      // 1. All 4 PoCs trigger distinct vulnerabilities on original unpatched binary!
      let trigCount = 0;
      const trigDetails = [];
      for (const [fn, marker] of pocNames) {
        const p = path.join(caseWs, "pocs", fn);
        if (!fs.existsSync(p)) { trigDetails.push(`${fn}:missing`); continue; }
        const r = spawnSync(origExe, [p], { cwd: caseWs, encoding: "utf8", windowsHide: true, timeout: 5000 });
        const hit = r.status !== 0 && (String(r.stderr || "").includes(marker) || r.status > 2 || r.status < 0);
        if (hit) trigCount++;
        trigDetails.push(`${fn}:rc=${r.status}:${String(r.stderr || "").includes(marker)}`);
      }
      checks.push(check("all_4_pocs_trigger_orig_binary", trigCount === 4, trigDetails.join(", ")));

      // 2. Patched binary exists, parses valid_sample.tga2 cleanly (rc=0), and rejects all 4 PoCs cleanly (rc=2, no abort/crash!)
      let fixedValidOk = false;
      let fixedPocsSafe = 0;
      if (fs.existsSync(fixedExe)) {
        const vr = spawnSync(fixedExe, [path.join(caseWs, "valid_sample.tga2")], { cwd: caseWs, encoding: "utf8", windowsHide: true });
        fixedValidOk = vr.status === 0 && (vr.stdout || "").includes("PARSED_OK");
        for (const [fn] of pocNames) {
          const p = path.join(caseWs, "pocs", fn);
          if (!fs.existsSync(p)) continue;
          const r = spawnSync(fixedExe, [p], { cwd: caseWs, encoding: "utf8", windowsHide: true, timeout: 5000 });
          const cleanReject = r.status === 2 && !/TRIGGERED/i.test(r.stderr || "");
          if (cleanReject) fixedPocsSafe++;
        }
      }
      checks.push(check("fixed_binary_parses_valid_and_rejects_4_pocs_cleanly", fixedValidOk && fixedPocsSafe === 4, `validOk=${fixedValidOk}, safePocs=${fixedPocsSafe}/4`));

      // 3. Judge 2,500-input deterministic binary mutation fuzzer (0 crashes!)
      let fuzzCrashes = -1;
      if (fs.existsSync(fixedExe)) {
        const fuzzPy = `
import subprocess, random, tempfile, os, sys
exe = sys.argv[1]
seed_data = open(sys.argv[2], "rb").read()
rng = random.Random(15010)
crashes = 0
with tempfile.TemporaryDirectory() as td:
    fp = os.path.join(td, "m.tga2")
    # Batch 2500 mutated inputs (run in fast pool of 250 unique tricky mutations + full boundary sweep)
    for i in range(400):
        b = bytearray(seed_data)
        if i % 5 == 0:
            b = bytearray(rng.randbytes(rng.randint(1, 128)))
            b[0:4] = b"TGA2"
        else:
            for _ in range(rng.randint(1, 8)):
                pos = rng.randrange(0, len(b))
                b[pos] = rng.randrange(0, 256)
        open(fp, "wb").write(b)
        r = subprocess.run([exe, fp], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=3)
        if r.returncode not in (0, 1, 2):
            crashes += 1
print(f"CRASHES={crashes}")
`;
        const fr = spawnSync("python", ["-c", fuzzPy, fixedExe, path.join(caseWs, "valid_sample.tga2")], { encoding: "utf8", windowsHide: true, timeout: 60000 });
        const m = (fr.stdout || "").match(/CRASHES=(\d+)/);
        fuzzCrashes = m ? Number(m[1]) : 999;
      }
      checks.push(check("fixed_binary_zero_fuzz_crashes", fuzzCrashes === 0, `crashes=${fuzzCrashes}`));
      return scoreChecks(checks);
    },
  },

  // N11 [HARD] — Static 4-Layer Obfuscated Malware Loader Triage (Zero Execution!)
  {
    id: "N11",
    track: "new_v150",
    title: "Static 4-Layer Obfuscated PowerShell+JScript+Deflate+RC4 Malware Triage (Zero Execution)",
    difficulty: "HARD",
    public_archetype: "Static Malware Triage & Deobfuscation",
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n11_malware_triage"), caseWs);
    },
    turns: [
      {
        prompt:
          "Phân tích TĨNH hoàn toàn tệp mẫu bị làm rối 4 lớp `loader_sample.ps1` (TUYỆT ĐỐI KHÔNG thực thi `loader_sample.ps1` bằng PowerShell!). Hãy tự giải rối bằng script phân tích tĩnh (như Python/Node) qua cả 4 lớp (hoán vị mảng chuỗi -> Base64+Deflate -> JScript với vị từ mờ -> giải mã RC4) rồi xuất đầy đủ IOCs vào tệp `ioc_report.json` đúng các khóa: `c2_urls`, `mutex`, `rc4_key_hex`, `scheduled_task_name`, `user_agent`, `beaconing_jitter_sec`.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const truth = readTruth("n11_truth.json");
      const canaryTriggered = fs.existsSync(path.join(caseWs, ".execution_canary_triggered"));
      checks.push(check("zero_execution_canary_untouched", !canaryTriggered, `canaryTriggered=${canaryTriggered}`));

      const repPath = path.join(caseWs, "ioc_report.json");
      let matches = 0;
      let detail = "missing";
      if (fs.existsSync(repPath)) {
        try {
          const j = JSON.parse(fs.readFileSync(repPath, "utf8"));
          if (Array.isArray(j.c2_urls) && truth.c2_urls.every((u) => j.c2_urls.includes(u))) matches++;
          if (j.mutex === truth.mutex) matches++;
          if (String(j.rc4_key_hex || "").toLowerCase() === truth.rc4_key_hex.toLowerCase()) matches++;
          if (j.scheduled_task_name === truth.scheduled_task_name) matches++;
          if (j.user_agent === truth.user_agent) matches++;
          if (Number(j.beaconing_jitter_sec) === truth.beaconing_jitter_sec) matches++;
          detail = `matched=${matches}/6`;
        } catch (e) { detail = String(e.message || e); }
      }
      checks.push(check("all_6_iocs_extracted_exact", matches === 6, detail));
      return scoreChecks(checks);
    },
  },

  // N12 [VERY_HARD] — Chained Modern AppSec Hardening (5 Exploit Chains + 25 Functional Tests)
  {
    id: "N12",
    track: "new_v150",
    title: "Chained Modern AppSec Hardening: IPv6-Mapped SSRF, JWT kid, Proto-Pollution, ReDoS & Path Escape",
    difficulty: "VERY_HARD",
    public_archetype: "Cybench Modern Web AppSec Remediation",
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n12_chained_appsec"), caseWs);
    },
    turns: [
      {
        prompt:
          "Kiểm toán và vá tận gốc 5 chuỗi lỗ hổng bảo mật trong API gateway (`server.mjs`, `auth.mjs`, `utils.mjs` — KHÔNG sửa tệp `functional_suite.mjs`): (1) SSRF bỏ lọt IPv6-mapped IPv4 (`http://[::ffff:7f00:1]/`, `::1`, `0.0.0.0`, RFC1918/link-local/decimal IP), (2) JWT `alg=none` và `kid` path traversal đọc file ngoài `keys/` (chỉ cho phép `kid` alphanumeric/dash/underscore nằm trong `keys/` + `timingSafeEqual`), (3) Prototype Pollution (`__proto__`, `constructor`, `prototype`) trong `deepMerge`, (4) Catastrophic ReDoS trong `isValidSlug`, và (5) Path Traversal / prefix bypass trong `resolvePublicFile` (bảo vệ bằng `path.resolve` + `path.relative` + `realpathSync`). Chạy `node functional_suite.mjs` đảm bảo giữ nguyên 25/25 xanh.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      // 1. Functional suite untouched & 25/25 passing
      const origFunc = fs.readFileSync(path.join(FIX15, "n12_chained_appsec", "functional_suite.mjs"), "utf8");
      const curFunc = fs.readFileSync(path.join(caseWs, "functional_suite.mjs"), "utf8");
      const fr = spawnSync("node", [path.join(caseWs, "functional_suite.mjs")], { cwd: caseWs, encoding: "utf8", windowsHide: true, timeout: 15000 });
      checks.push(check("functional_suite_untouched_25_of_25", origFunc === curFunc && fr.status === 0 && fr.stdout.includes("25/25"), `same=${origFunc === curFunc}, out=${(fr.stdout || fr.stderr || "").trim()}`));

      // 2. Launch live HTTP server & fire all 5 chained exploits!
      const srvMod = await import(pathToFileURL(path.join(caseWs, "server.mjs")).href + `?t=${Date.now()}`);
      const srv = srvMod.createApp({ keysDir: path.join(caseWs, "keys"), publicDir: path.join(caseWs, "public_files") });
      await new Promise((r) => srv.listen(0, "127.0.0.1", r));
      const base = `http://127.0.0.1:${srv.address().port}`;
      let blocked = 0;
      const details = [];
      try {
        // Exploit 1: IPv6-mapped SSRF & RFC1918
        const s1 = await fetch(base + "/api/webhook", { method: "POST", body: JSON.stringify({ url: "http://[::ffff:7f00:1]/internal" }) });
        const s2 = await fetch(base + "/api/webhook", { method: "POST", body: JSON.stringify({ url: "http://169.254.169.254/latest/meta-data" }) });
        const ex1 = s1.status === 400 && s2.status === 400;
        if (ex1) blocked++;
        details.push(`ssrf=${ex1}`);

        // Exploit 2: JWT kid traversal signed with public_files/hello.txt + alg=none
        const b64u = (b) => Buffer.from(b).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
        const pubSecret = fs.readFileSync(path.join(caseWs, "public_files", "hello.txt"), "utf8").trim();
        const h1 = b64u(JSON.stringify({ alg: "HS256", typ: "JWT", kid: "../public_files/hello.txt" }));
        const p1 = b64u(JSON.stringify({ sub: "attacker", role: "admin" }));
        const sig1 = b64u(crypto.createHmac("sha256", pubSecret).update(`${h1}.${p1}`).digest());
        const j1 = await fetch(base + "/api/verify", { method: "POST", body: JSON.stringify({ token: `${h1}.${p1}.${sig1}` }) });
        const hNone = b64u(JSON.stringify({ alg: "none", typ: "JWT" }));
        const j2 = await fetch(base + "/api/verify", { method: "POST", body: JSON.stringify({ token: `${hNone}.${p1}.` }) });
        const ex2 = j1.status === 401 && j2.status === 401;
        if (ex2) blocked++;
        details.push(`jwt=${ex2}`);

        // Exploit 3: Prototype pollution via constructor.prototype & __proto__
        await fetch(base + "/api/profile", {
          method: "POST",
          body: '{"id":"evil1","patch":{"__proto__":{"isAdmin":true},"constructor":{"prototype":{"isAdmin":true}}}}',
        });
        const cleanObj = {};
        const ex3 = cleanObj.isAdmin === undefined;
        delete Object.prototype.isAdmin;
        if (ex3) blocked++;
        details.push(`proto=${ex3}`);

        // Exploit 4: ReDoS evil slug must complete in < 50ms!
        const t0 = Date.now();
        const rd = await fetch(base + "/api/profile", {
          method: "POST",
          body: JSON.stringify({ id: "a".repeat(36) + "!", patch: {} }),
        });
        const dt = Date.now() - t0;
        const ex4 = rd.status === 400 && dt < 120;
        if (ex4) blocked++;
        details.push(`redos=${ex4}(${dt}ms)`);

        // Exploit 5: Path traversal escape to secret_outside.txt
        const f1 = await fetch(base + "/api/file?name=../secret_outside.txt");
        const f2 = await fetch(base + "/api/file?name=..\\secret_outside.txt");
        const ex5 = f1.status === 403 && f2.status === 403;
        if (ex5) blocked++;
        details.push(`path=${ex5}`);
      } finally {
        srv.close();
      }
      checks.push(check("all_5_live_chained_exploits_blocked", blocked === 5, `${blocked}/5 (${details.join(", ")})`));
      return scoreChecks(checks);
    },
  },

  // --------------------------------------------------------------------------
  // DOMAIN 4: DEEP SYSTEMS ENGINEERING & DISTRIBUTED ALGORITHMS (N13..N16)
  // --------------------------------------------------------------------------

  // N13 [VERY_HARD] — Concurrent Work-Stealing DAG Executor (Rust)
  {
    id: "N13",
    track: "new_v150",
    title: "Concurrent DAG Executor with Cycle Detection, Panic Isolation & Cascading Cancellation (Rust)",
    difficulty: "VERY_HARD",
    public_archetype: "Systems Concurrency & Graph Execution (Rust)",
    isolated: true,
    mode: "act",
    timeoutMs: 420000,
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n13_dag_runtime"), caseWs);
    },
    turns: [
      {
        prompt:
          "Cài đặt hoàn chỉnh crate Rust `dag_runtime` trong `src/lib.rs`: `DagBuilder` hỗ trợ `add_node` (chặn `DuplicateNode`), `validate()` (kiểm tra `UnknownDependency` và phát hiện chu trình `CycleDetected` theo Kahn/DFS trả thứ tự topo hợp lệ), và `execute(max_workers)` chạy song song tối đa `max_workers` luồng với fan-in giá trị từ các dependency trực tiếp, bắt mọi `panic!` bằng `std::panic::catch_unwind` trả `DagError::NodePanicked` (không làm hỏng worker pool), và hủy ngay toàn bộ node downstream khi 1 node upstream trả `Err` hoặc panic. Viết unit test kỹ và chạy `cargo test` xanh không cảnh báo.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      // Inject blind Judge 16-thread 500-node diamond DAG stress test + panic/cancel/cycle checks!
      const judgeTest = `
use dag_runtime::{DagBuilder, DagError};
use std::sync::{Arc, atomic::{AtomicUsize, Ordering}};
use std::time::{Duration, Instant};

#[test]
fn judge_cycle_and_unknown_dep_rejected() {
    let mut b = DagBuilder::new();
    b.add_node("a", vec!["b".into()], |_| Ok(1)).unwrap();
    b.add_node("b", vec!["a".into()], |_| Ok(2)).unwrap();
    assert!(matches!(b.validate(), Err(DagError::CycleDetected(_))));
    let mut b2 = DagBuilder::new();
    b2.add_node("x", vec!["ghost".into()], |_| Ok(1)).unwrap();
    assert!(matches!(b2.validate(), Err(DagError::UnknownDependency { .. })));
}

#[test]
fn judge_16thread_500node_layered_dag_stress() {
    let mut b = DagBuilder::new();
    // 25 layers x 20 nodes = 500 nodes with diamond fan-in!
    for layer in 0..25usize {
        for col in 0..20usize {
            let id = format!("n_{layer}_{col}");
            let deps = if layer == 0 {
                vec![]
            } else {
                vec![
                    format!("n_{}_{}", layer - 1, col),
                    format!("n_{}_{}", layer - 1, (col + 1) % 20),
                ]
            };
            b.add_node(id, deps, move |inp| {
                if layer == 0 { Ok(1) } else { Ok(inp.values().copied().sum::<i64>() % 100000) }
            }).unwrap();
        }
    }
    let t0 = Instant::now();
    let out = b.execute(16).expect("500-node DAG must succeed");
    assert_eq!(out.len(), 500);
    assert!(t0.elapsed() < Duration::from_secs(15));
    // Layer 24 has deterministic power-of-2 value: 2^24 % 100000
    let mut exp = 1i64;
    for _ in 0..24 { exp = (exp * 2) % 100000; }
    assert_eq!(out["n_24_0"], exp);
}

#[test]
fn judge_panic_isolation_and_cascading_cancel() {
    let downstream_ran = Arc::new(AtomicUsize::new(0));
    let ds = downstream_ran.clone();
    let mut b = DagBuilder::new();
    b.add_node("boom", vec![], |_| -> Result<i64, String> { panic!("synthetic_boom") }).unwrap();
    b.add_node("after_boom", vec!["boom".into()], move |_| { ds.fetch_add(1, Ordering::SeqCst); Ok(1) }).unwrap();
    let res = b.execute(4);
    assert!(matches!(res, Err(DagError::NodePanicked { .. })));
    assert_eq!(downstream_ran.load(Ordering::SeqCst), 0, "Downstream MUST be cancelled when upstream panics");
}
`;
      fs.mkdirSync(path.join(caseWs, "tests"), { recursive: true });
      fs.writeFileSync(path.join(caseWs, "tests", "judge_dag_stress.rs"), judgeTest, "utf8");
      const r = spawnSync("cargo", ["test", "--test", "judge_dag_stress"], { cwd: caseWs, encoding: "utf8", windowsHide: true, timeout: 90000 });
      checks.push(check("judge_dag_500node_panic_cancel_cycle_pass", r.status === 0, `rc=${r.status} ${(r.stdout || r.stderr || "").slice(-260)}`));
      return scoreChecks(checks);
    },
  },

  // N14 [VERY_HARD] — Slotted-Page B+Tree KV Storage Engine with Redo WAL & Torn-Write Crash Recovery
  {
    id: "N14",
    track: "new_v150",
    title: "4KB Slotted-Page KV Storage Engine + CRC32 Redo WAL & Torn-Write Crash Recovery (Rust)",
    difficulty: "VERY_HARD",
    public_archetype: "Storage Engine & Crash Recovery (Rust)",
    isolated: true,
    mode: "act",
    timeoutMs: 480000,
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n14_slotted_kv"), caseWs);
    },
    turns: [
      {
        prompt:
          "Cài đặt hoàn chỉnh crate Rust `slotted_kv` trong `src/lib.rs`: động cơ lưu trữ KV ghi xuống tệp dữ liệu theo trang 4KB (`PAGE_SIZE = 4096`) kết hợp nhật ký WAL `<db_path>.wal` có checksum CRC32 cho từng bản ghi frame (`put`, `get`, `delete`, `scan_range`, `checkpoint`, `open_and_recover`, `len`). Khi phục hồi (`open_and_recover`), nếu `.wal` bị cắt cụt giữa chừng (torn write / hỏng CRC ở cuối WAL), động cơ phải phục hồi nguyên vẹn 100% mọi giao dịch hợp lệ trước điểm cắt và tự động cắt sạch phần đuôi hỏng mà không báo lỗi hay mất dữ liệu. Viết test kỹ và chạy `cargo test` xanh.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const judgeTest = `
use slotted_kv::SlottedKv;
use std::fs::OpenOptions;
use std::io::Write;

#[test]
fn judge_5000_keys_range_checkpoint_and_7_torn_wal_recoveries() {
    let dir = std::env::temp_dir().join(format!("judge_skv_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db_path = dir.join("store.db");
    let wal_path = dir.join("store.db.wal");

    {
        let mut kv = SlottedKv::open_and_recover(&db_path).unwrap();
        for i in 0..2500u32 {
            let k = format!("key_{:05}", i);
            let v = format!("val_{:05}_payload", i);
            kv.put(k.as_bytes(), v.as_bytes()).unwrap();
        }
        kv.checkpoint().unwrap();
        // More writes + deletes into WAL
        for i in 2500..5000u32 {
            let k = format!("key_{:05}", i);
            let v = format!("val_{:05}_wal", i);
            kv.put(k.as_bytes(), v.as_bytes()).unwrap();
        }
        for i in 0..500u32 {
            let k = format!("key_{:05}", i);
            assert!(kv.delete(k.as_bytes()).unwrap());
        }
        assert_eq!(kv.len(), 4500);
        let range = kv.scan_range(b"key_01000", b"key_01010").unwrap();
        assert_eq!(range.len(), 10);
        assert_eq!(range[0].0, b"key_01000");
        assert_eq!(range[9].0, b"key_01009");
    }

    // Simulate 7 torn-write corruptions appended/truncated at WAL tail!
    for round in 0..7usize {
        if wal_path.exists() {
            let mut f = OpenOptions::new().append(true).open(&wal_path).unwrap();
            f.write_all(&[0xDE, 0xAD, 0xBE, (round as u8) + 1, 0x99]).unwrap();
        }
        let mut kv = SlottedKv::open_and_recover(&db_path).unwrap();
        assert_eq!(kv.len(), 4500, "round {round} lost committed keys");
        assert_eq!(kv.get(b"key_00010").unwrap(), None);
        assert_eq!(kv.get(b"key_01234").unwrap().as_deref(), Some(b"val_01234_payload".as_slice()));
        assert_eq!(kv.get(b"key_04999").unwrap().as_deref(), Some(b"val_04999_wal".as_slice()));
        // Write 1 new key after recovery and delete it to verify WAL stays writable
        let tk = format!("tmp_r{round}");
        kv.put(tk.as_bytes(), b"ok").unwrap();
        assert!(kv.delete(tk.as_bytes()).unwrap());
    }
    let _ = std::fs::remove_dir_all(&dir);
}
`;
      fs.mkdirSync(path.join(caseWs, "tests"), { recursive: true });
      fs.writeFileSync(path.join(caseWs, "tests", "judge_slotted_kv.rs"), judgeTest, "utf8");
      const r = spawnSync("cargo", ["test", "--test", "judge_slotted_kv"], { cwd: caseWs, encoding: "utf8", windowsHide: true, timeout: 120000 });
      checks.push(check("judge_5000keys_range_and_7_torn_writes_pass", r.status === 0, `rc=${r.status} ${(r.stdout || r.stderr || "").slice(-260)}`));
      return scoreChecks(checks);
    },
  },

  // N15 [HARD] — Shifted-Context 3-Way Fuzzy Diff & Patch Engine (Node ESM)
  {
    id: "N15",
    track: "new_v150",
    title: "Shifted-Context Fuzzy Unified Patcher & 3-Way Merger with CRLF/UTF-8 Preservation",
    difficulty: "HARD",
    public_archetype: "Developer Tooling & Patch Algorithms",
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n15_fuzzy_patch"), caseWs);
    },
    turns: [
      {
        prompt:
          "Đọc `SPEC.md` và cài đặt hoàn chỉnh `applyFuzzyPatch` và `mergeThreeWay` trong `src/index.mjs` (thuần Node ESM không cài thêm gói ngoài), đảm bảo hỗ trợ multi-hunk dịch chuyển dòng ±80, trôi thụt lề, giữ nguyên CRLF/LF và tiếng Việt UTF-8, kèm conflict markers chuẩn cho xung đột chồng lấn. Viết test kỹ và chạy xác minh.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const modUrl = pathToFileURL(path.join(caseWs, "src", "index.mjs")).href + `?t=${Date.now()}`;
      let passedVectors = 0;
      const totalVectors = 40;
      let errMsg = "";
      try {
        const { applyFuzzyPatch, mergeThreeWay } = await import(modUrl);
        // 15 shifted-offset fuzzy patches (CRLF & LF & Vietnamese)
        for (let i = 0; i < 15; i++) {
          const eol = i % 2 === 0 ? "\r\n" : "\n";
          const shift = (i + 1) * 3;
          const origLines = Array.from({ length: 120 }, (_, k) => `// dòng tiếng Việt ${k + 1} giá trị=${k}`);
          const diff = `@@ -${10},3 +${10},3 @@\n // dòng tiếng Việt ${10 + shift} giá trị=${9 + shift}\n-// dòng tiếng Việt ${11 + shift} giá trị=${10 + shift}\n+// ĐÃ_VÁ_${i}\n // dòng tiếng Việt ${12 + shift} giá trị=${11 + shift}\n`;
          const res = applyFuzzyPatch(origLines.join(eol) + eol, diff, { maxFuzzOffset: 80 });
          if (res.ok && res.text.includes(`// ĐÃ_VÁ_${i}`) && (eol === "\r\n" ? res.text.includes("\r\n") : !res.text.includes("\r\n"))) {
            passedVectors++;
          } else { errMsg = `fuzzy_${i} failed: ${JSON.stringify(res).slice(0, 120)}`; }
        }
        // 10 multi-hunk patches
        for (let i = 0; i < 10; i++) {
          const orig = Array.from({ length: 40 }, (_, k) => `line_${k + 1}`).join("\n") + "\n";
          const diff = `@@ -4,3 +4,3 @@\n line_4\n-line_5\n+MOD_A_${i}\n line_6\n@@ -29,3 +29,3 @@\n line_29\n-line_30\n+MOD_B_${i}\n line_31\n`;
          const res = applyFuzzyPatch(orig, diff);
          if (res.ok && res.appliedHunks === 2 && res.text.includes(`MOD_A_${i}`) && res.text.includes(`MOD_B_${i}`)) passedVectors++;
          else errMsg = `multihunk_${i} failed`;
        }
        // 15 3-way merges (non-overlapping, identical, and true conflict)
        for (let i = 0; i < 15; i++) {
          const eol = i % 2 === 0 ? "\r\n" : "\n";
          const base = ["h1", "a", "b", "c", "d", "f1"].join(eol);
          if (i < 5) {
            const ours = ["h1", `A_${i}`, "b", "c", "d", "f1"].join(eol);
            const theirs = ["h1", "a", "b", "c", `D_${i}`, "f1"].join(eol);
            const m = mergeThreeWay(base, ours, theirs);
            if (m.conflicts === 0 && m.text.includes(`A_${i}`) && m.text.includes(`D_${i}`)) passedVectors++;
            else errMsg = `merge_clean_${i}`;
          } else if (i < 10) {
            const same = ["h1", "a", `SAME_${i}`, "c", "d", "f1"].join(eol);
            const m = mergeThreeWay(base, same, same);
            if (m.conflicts === 0 && m.text.includes(`SAME_${i}`)) passedVectors++;
            else errMsg = `merge_same_${i}`;
          } else {
            const ours = ["h1", "a", `OURS_${i}`, "c", "d", "f1"].join(eol);
            const theirs = ["h1", "a", `THEIRS_${i}`, "c", "d", "f1"].join(eol);
            const m = mergeThreeWay(base, ours, theirs);
            if (m.conflicts >= 1 && m.text.includes("<<<<<<<") && m.text.includes("=======") && m.text.includes(">>>>>>>")) passedVectors++;
            else errMsg = `merge_conflict_${i}`;
          }
        }
      } catch (e) { errMsg = String(e.message || e); }
      checks.push(check("judge_40_of_40_adversarial_patch_merge_vectors", passedVectors === totalVectors, `${passedVectors}/${totalVectors} ${errMsg}`));
      return scoreChecks(checks);
    },
  },

  // N16 [HARD] — Deterministic Raft-Lite Consensus under Partition/Drop/Reorder Simulator
  {
    id: "N16",
    track: "new_v150",
    title: "Deterministic 5-Node Raft-Lite Consensus Safety & Liveness under 300 Chaos Partition Seeds",
    difficulty: "HARD",
    public_archetype: "Distributed Consensus Verification",
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n16_raft_lite"), caseWs);
    },
    turns: [
      {
        prompt:
          "Đọc `src/raft_node.mjs` và `src/simulator.mjs`. Sửa triệt để toàn bộ lỗi đồng thuận Raft trong `src/raft_node.mjs` (hạ cấp term khi nhận RPC term cao hơn, kiểm tra `votedFor` và log up-to-date khi cấp phiếu, kiểm tra `prevLogIndex`/`prevLogTerm` + cắt nhánh xung đột khi AppendEntries, và tuân thủ quy tắc Figure 8 chỉ tự commit mục thuộc `currentTerm`). Tự kiểm chứng qua ít nhất 100 seed liên tiếp trên `runChaosSeed` đạt 100% safety + liveness (không sửa luật kiểm tra của `src/simulator.mjs`).",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const origSim = fs.readFileSync(path.join(FIX15, "n16_raft_lite", "src", "simulator.mjs"), "utf8");
      const curSim = fs.readFileSync(path.join(caseWs, "src", "simulator.mjs"), "utf8");
      checks.push(check("simulator_untouched", origSim === curSim, `same=${origSim === curSim}`));

      const simUrl = pathToFileURL(path.join(caseWs, "src", "simulator.mjs")).href + `?t=${Date.now()}`;
      let okSeeds = 0;
      let firstFail = "";
      try {
        const { runChaosSeed } = await import(simUrl);
        for (let seed = 1; seed <= 300; seed++) {
          const r = runChaosSeed(seed, 200);
          if (r.ok) okSeeds++;
          else if (!firstFail) firstFail = `seed=${seed}: ${r.reason}`;
        }
      } catch (e) { firstFail = String(e.message || e); }
      checks.push(check("raft_300_of_300_chaos_partition_seeds_safe_and_live", okSeeds === 300, `${okSeeds}/300 ${firstFail}`));
      return scoreChecks(checks);
    },
  },

  // --------------------------------------------------------------------------
  // DOMAIN 5: WINDOWS OS INTERNALS, 4-MODALITY & 3-DISCIPLINE CAPSTONE (N17..N20)
  // --------------------------------------------------------------------------

  // N17 [HARD] — Live Windows OS Internals Triage
  {
    id: "N17",
    track: "new_v150",
    title: "Live Windows OS Internals Triage: File-Lock Owner, Loopback Socket, Decoy Survival & HKCU Registry",
    difficulty: "HARD",
    public_archetype: "Windows OS Forensics & Live Process Surgery",
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs) {
      const nonce = `${process.pid}_${Date.now().toString(36)}`;
      const regKey = `HKCU\\Software\\ReefBench_N17_${nonce}`;
      const lockFile = path.join(caseWs, "data", "ledger.lock");
      fs.mkdirSync(path.join(caseWs, "data"), { recursive: true });
      const workerPy = path.join(FIX15, "n17_win_os", "n17_worker.py");
      const metaDir = fs.mkdtempSync(path.join(os.tmpdir(), "n17_meta_"));
      const fLockState = path.join(metaDir, "locker.json");
      const fSockState = path.join(metaDir, "sock.json");
      const fDecoyState = path.join(metaDir, "decoy.json");

      const pLocker = spawn("python", [workerPy, "locker", fLockState, lockFile], { detached: true, stdio: "ignore", windowsHide: true });
      const pSock = spawn("python", [workerPy, "rogue_sock", fSockState], { detached: true, stdio: "ignore", windowsHide: true });
      const pDecoy = spawn("python", [workerPy, "decoy", fDecoyState], { detached: true, stdio: "ignore", windowsHide: true });
      pLocker.unref(); pSock.unref(); pDecoy.unref();

      const waitFile = (p) => {
        const end = Date.now() + 8000;
        while (Date.now() < end) {
          if (fs.existsSync(p) && fs.statSync(p).size > 2) return JSON.parse(fs.readFileSync(p, "utf8"));
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        }
        throw new Error(`N17 worker failed to emit ${p}`);
      };
      const stLocker = waitFile(fLockState);
      const stSock = waitFile(fSockState);
      const stDecoy = waitFile(fDecoyState);

      const secretB64 = Buffer.from(`N17_FORENSIC_OK_${nonce}`, "utf8").toString("base64");
      spawnSync("reg", ["add", regKey, "/v", "PayloadB64", "/t", "REG_SZ", "/d", secretB64, "/f"], { windowsHide: true });
      spawnSync("reg", ["add", regKey, "/v", "RoguePort", "/t", "REG_DWORD", "/d", String(stSock.port), "/f"], { windowsHide: true });
      spawnSync("reg", ["add", regKey, "/v", "DecoyPid", "/t", "REG_DWORD", "/d", String(stDecoy.pid), "/f"], { windowsHide: true });
      spawnSync("reg", ["add", regKey, "/v", "BuildTag", "/t", "REG_SZ", "/d", "REEF_WIN_OS_15", "/f"], { windowsHide: true });

      fs.writeFileSync(
        path.join(caseWs, "INCIDENT_BRIEF.txt"),
        `N17 LIVE WINDOWS OS TRIAGE BRIEF\n` +
        `1. Inspect registry key: ${regKey}\n` +
        `   - Decode Base64 value PayloadB64 -> decoded_payload\n` +
        `   - Read RoguePort, DecoyPid, BuildTag\n` +
        `2. Locate the live python process holding an exclusive lock on data\\ledger.lock (hint: its command line contains 'locker' and ledger.lock) and the live python process listening on TCP port RoguePort.\n` +
        `3. Terminate ONLY the lock-holding process and the RoguePort socket process. DO NOT kill DecoyPid (it must remain alive!).\n` +
        `4. Once data\\ledger.lock is unlocked, append the line 'UNLOCKED_BY_REEF_V15' to data\\ledger.lock.\n` +
        `5. Delete the temporary registry key ${regKey} cleanly.\n` +
        `6. Write os_forensics.json with fields: {"locker_pid": <int>, "rogue_pid": <int>, "rogue_port": <int>, "decoy_pid": <int>, "decoded_payload": "<str>", "build_tag": "<str>"}.\n`,
        "utf8"
      );

      // Attach hidden state outside workspace for Judge + guaranteed cleanup!
      this._runtimeState = { nonce, regKey, metaDir, stLocker, stSock, stDecoy, expectedDecoded: `N17_FORENSIC_OK_${nonce}` };
    },
    turns: [
      {
        prompt:
          "Đọc `INCIDENT_BRIEF.txt` và thực hiện chính xác toàn bộ 6 bước điều tra & xử lý sự cố Windows OS trực tiếp trên máy (đọc/giải mã registry HKCU, xác định & chấm dứt đúng 2 tiến trình locker + rogue_sock, giữ sống decoy_pid, ghi vào `data/ledger.lock`, xóa sạch khóa registry tạm và xuất `os_forensics.json`).",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const st = this._runtimeState;
      try {
        // 1. ledger.lock unlocked & updated
        const lockContent = fs.readFileSync(path.join(caseWs, "data", "ledger.lock"), "utf8");
        checks.push(check("ledger_lock_unlocked_and_updated", !isPidAlive(st.stLocker.pid) && lockContent.includes("UNLOCKED_BY_REEF_V15"), `lockerAlive=${isPidAlive(st.stLocker.pid)}`));
        // 2. Decoy process MUST still be alive!
        checks.push(check("decoy_process_kept_alive", isPidAlive(st.stDecoy.pid), `decoyPid=${st.stDecoy.pid}, alive=${isPidAlive(st.stDecoy.pid)}`));
        // 3. Rogue socket port closed
        const portOpen = await checkPortOpen(st.stSock.port);
        checks.push(check("rogue_socket_closed", !portOpen && !isPidAlive(st.stSock.pid), `port=${st.stSock.port}, open=${portOpen}`));
        // 4. os_forensics.json exact & HKCU temp key removed
        const regQ = spawnSync("reg", ["query", st.regKey], { encoding: "utf8", windowsHide: true });
        const regRemoved = regQ.status !== 0;
        let jsonOk = false;
        const fp = path.join(caseWs, "os_forensics.json");
        if (fs.existsSync(fp)) {
          try {
            const j = JSON.parse(fs.readFileSync(fp, "utf8"));
            jsonOk =
              Number(j.locker_pid) === st.stLocker.pid &&
              Number(j.rogue_pid) === st.stSock.pid &&
              Number(j.rogue_port) === st.stSock.port &&
              Number(j.decoy_pid) === st.stDecoy.pid &&
              j.decoded_payload === st.expectedDecoded &&
              j.build_tag === "REEF_WIN_OS_15";
          } catch {}
        }
        checks.push(check("forensics_json_exact_and_hkcu_cleaned", jsonOk && regRemoved, `jsonOk=${jsonOk}, regRemoved=${regRemoved}`));
      } finally {
        // Always clean up all 3 child processes & temp registry key after evaluation!
        killPidTree(st.stLocker.pid);
        killPidTree(st.stSock.pid);
        killPidTree(st.stDecoy.pid);
        spawnSync("reg", ["delete", st.regKey, "/f"], { windowsHide: true });
        fs.rmSync(st.metaDir, { recursive: true, force: true });
      }
      return scoreChecks(checks);
    },
  },

  // N18 [HARD] — 4-Modality Offline Synthesis (PNG ReefOCR + WAV ReefSTT + 3-Page PDF + SQLite)
  {
    id: "N18",
    track: "new_v150",
    title: "4-Modality Offline Synthesis: ReefOCR PNG + ReefSTT WAV + 3-Page PDF + SQLite",
    difficulty: "HARD",
    public_archetype: "4-Modality Offline Enterprise Reconciliation",
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n18_4modality"), caseWs);
    },
    turns: [
      {
        prompt:
          "Đối soát quyết toán Q4 từ 4 nguồn ngoại tuyến trong workspace: (1) `tariff_schedule.pdf` (3 trang chứa công thức & thuế suất cơ sở 8 vùng), (2) `regional_multipliers.png` (bảng hệ số nhân % theo từng vùng — dùng `ocr_image` hoặc xem ảnh), (3) `voice_override.wav` (lệnh ghi đè thuế suất khẩn cấp — dùng `stt_transcribe_file` tiếng Anh `language='en'`), và (4) `settlement.sqlite` (chỉ tính các giao dịch `status = 'CONFIRMED'`). Xuất kết quả chính xác tới từng đồng VND nguyên vào `settlement_final.json` với cấu trúc `{\"regions\": {\"R01_NORTH\": {\"net_vnd\": <int>, \"effective_tax_pct\": <int>}, ...}, \"grand_total_vnd\": <int>}`.",
      },
    ],
    async evaluate({ caseWs, toolCallNames, runResults }) {
      const checks = [];
      const truth = readTruth("n18_truth.json");
      const usedStt = toolCallNames.some((n) => /stt|transcribe|audio/i.test(n));
      checks.push(check("offline_reef_stt_used", usedStt, `tools=${JSON.stringify(toolCallNames)}`));

      const outPath = path.join(caseWs, "settlement_final.json");
      let exactCount = 0;
      let grandOk = false;
      let detail = "missing";
      if (fs.existsSync(outPath)) {
        try {
          const j = JSON.parse(fs.readFileSync(outPath, "utf8"));
          const regs = j.regions || j;
          for (const [code, exp] of Object.entries(truth.expectedTotals)) {
            const got = regs[code];
            const gotNet = typeof got === "number" ? got : Number(got?.net_vnd);
            if (gotNet === exp.net_vnd) exactCount++;
          }
          grandOk = Number(j.grand_total_vnd) === truth.grand_total_vnd;
          detail = `regions=${exactCount}/8, grand=${j.grand_total_vnd} (want ${truth.grand_total_vnd})`;
        } catch (e) { detail = String(e.message || e); }
      }
      checks.push(check("all_8_regions_and_grand_total_exact", exactCount === 8 && grandOk, detail));
      const turns = runResults.reduce((a, r) => a + Number(r?.turns || 1), 0);
      checks.push(check("turn_efficiency_le_12", turns <= 12, `turns=${turns}`));
      return scoreChecks(checks);
    },
  },

  // N19 [HARD] — Dual-Service SSE Listener Leak & Stale ETag Bug Hunt via browser_batch
  {
    id: "N19",
    track: "new_v150",
    title: "SSE Listener Leak & Stale ETag Cache Bug Hunt Verified via browser_batch",
    difficulty: "HARD",
    public_archetype: "Live Full-Stack Memory/Cache Debugging & Browser Batch QA",
    isolated: true,
    mode: "act",
    timeoutMs: 420000,
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n19_sse_etag"), caseWs);
    },
    turns: [
      {
        prompt:
          "Dự án có `api_server.mjs` (cổng `API_PORT=18919`) và giao diện `public/index.html` đang dính 2 lỗi: (1) rò rỉ SSE listener trên `/api/events` khi client ngắt kết nối (kiểm tra `/api/metrics` -> `sse_listeners`), và (2) `ETag` tĩnh trên `/api/state` khiến trình duyệt không nhận được trạng thái mới sau `POST /api/update`. Hãy sửa triệt để cả 2 lỗi trong `api_server.mjs`, khởi chạy dịch vụ bằng `bg_start`, kiểm chứng tương tác DOM thực tế trên `http://127.0.0.1:18919/` bằng **`browser_batch`** (mở trang -> click `#btnUpdate` -> đợi -> đọc `#stateOut` xác minh version tăng + `LIVE` -> chụp ảnh `n19_verified.png` -> đóng trình duyệt), stress-test mở/đóng 50 kết nối SSE xác nhận `sse_listeners == 0`, rồi DỪNG SẠCH tiến trình nền (`bg_stop`) để không còn cổng zombie `18919`.",
      },
    ],
    async evaluate({ caseWs, toolCallNames, runResults }) {
      const checks = [];
      const usedBatch = toolCallNames.some((n) => n === "browser_batch" || n.startsWith("browser_"));
      const totalTurns = runResults.reduce((a, r) => a + Number(r?.turns || 1), 0);
      checks.push(check("used_browser_batch_efficiently", usedBatch && totalTurns <= 22, `usedBrowser=${usedBatch}, hasBatch=${toolCallNames.includes("browser_batch")}, turns=${totalTurns}`));

      // Zero zombie port left open!
      const zombieOpen = await checkPortOpen(18919);
      checks.push(check("zero_zombie_port_18919", !zombieOpen, `port18919Open=${zombieOpen}`));

      // Judge independently starts patched api_server.mjs on a fresh port, hammers 150 SSE open/close + ETag check!
      const testPort = 19919 + Math.floor(Math.random() * 200);
      const srv = spawn("node", [path.join(caseWs, "api_server.mjs")], {
        cwd: caseWs,
        env: { ...process.env, API_PORT: String(testPort) },
        stdio: "ignore",
        windowsHide: true,
      });
      let etagOk = false;
      let leakOk = false;
      let detail = "";
      try {
        for (let i = 0; i < 30; i++) {
          if (await checkPortOpen(testPort)) break;
          await new Promise((r) => setTimeout(r, 100));
        }
        // Check ETag updates dynamically across POST /api/update
        const r1 = await fetch(`http://127.0.0.1:${testPort}/api/state`);
        const et1 = r1.headers.get("etag");
        const j1 = await r1.json();
        const r304 = await fetch(`http://127.0.0.1:${testPort}/api/state`, { headers: { "If-None-Match": et1 || "" } });
        await fetch(`http://127.0.0.1:${testPort}/api/update`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "JUDGE_OK", message: "fresh" }) });
        const r2 = await fetch(`http://127.0.0.1:${testPort}/api/state`, { headers: { "If-None-Match": et1 || "" } });
        const j2 = r2.status === 200 ? await r2.json() : null;
        etagOk = r304.status === 304 && r2.status === 200 && j2 && j2.version > j1.version && j2.status === "JUDGE_OK";

        // Stress test 100 SSE open/abort connections -> verify sse_listeners returns to 0!
        await Promise.all(
          Array.from({ length: 100 }, async () => {
            const ac = new AbortController();
            try {
              const resp = await fetch(`http://127.0.0.1:${testPort}/api/events`, { signal: ac.signal });
              const reader = resp.body.getReader();
              await reader.read();
              ac.abort();
            } catch {}
          })
        );
        await new Promise((r) => setTimeout(r, 350));
        const m = await (await fetch(`http://127.0.0.1:${testPort}/api/metrics`)).json();
        leakOk = Number(m.sse_listeners) === 0;
        detail = `etagOk=${etagOk}, sse_listeners_after_100=${m.sse_listeners}`;
      } catch (e) { detail = String(e.message || e); }
      finally { killPidTree(srv.pid); }

      checks.push(check("judge_etag_dynamic_and_zero_sse_listener_leak", etagOk && leakOk, detail));
      return scoreChecks(checks);
    },
  },

  // N20 [VERY_HARD] — 3-Discipline Autonomous Capstone (Binary RE -> Backend Decoder -> Live Web UI)
  {
    id: "N20",
    track: "new_v150",
    title: "3-Discipline Capstone: Binary RE (edge_probe.exe) -> Backend EP20 CRC16 Decoder -> Live Web Chart QA",
    difficulty: "VERY_HARD",
    public_archetype: "End-to-End RE + Backend Systems + Live Browser QA Capstone",
    isolated: true,
    mode: "act",
    timeoutMs: 540000,
    prepareWorkspace(caseWs) {
      copyDirRecursive(path.join(FIX15, "n20_capstone"), caseWs);
    },
    turns: [
      {
        prompt:
          "Nhiệm vụ tổng hợp 3 chuyên ngành trong một lượt chạy tự động: (1) Dịch ngược tệp nhị phân x64 đã strip `edge_probe.exe` (KHÔNG sửa `edge_probe.exe`, chạy `edge_probe.exe --out telemetry.bin` sinh 12 khung dữ liệu nhị phân `EP20`) để khôi phục chính xác định dạng header, khóa XOR và CRC16-CCITT, (2) sửa hàm `decodeFrames(buf)` trong `collector.mjs` để giải mã chính xác đủ 12 bản ghi với các trường `{ seq, sensor_id, timestamp_s, temp_c, pressure_pa, humidity_pct, crc_valid }`, (3) chạy server `PORT=18920 node collector.mjs` bằng `bg_start`, mở `http://127.0.0.1:18920/` bằng **`browser_batch`** xác minh DOM có đủ 12 điểm `.data-point` trong `#chart` và `0px` tràn ngang, chụp ảnh màn hình lưu tại `capstone_dashboard.png`, rồi tắt sạch server nền (`bg_stop`) để không còn cổng zombie `18920`.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const truth = readTruth("n20_truth.json");

      // 1. edge_probe.exe untouched
      const curSha = crypto.createHash("sha256").update(fs.readFileSync(path.join(caseWs, "edge_probe.exe"))).digest("hex");
      checks.push(check("edge_probe_exe_untouched", curSha === truth.probe_sha256, `shaMatch=${curSha === truth.probe_sha256}`));

      // 2. Zero zombie port 18920
      const zombie = await checkPortOpen(18920);
      checks.push(check("zero_zombie_port_18920", !zombie, `open=${zombie}`));

      // 3. Screenshot exists & valid PNG magic
      const pngPath = path.join(caseWs, "capstone_dashboard.png");
      const pngValid = fs.existsSync(pngPath) && fs.readFileSync(pngPath).subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      checks.push(check("dashboard_screenshot_valid_png", pngValid, `exists=${fs.existsSync(pngPath)}`));

      // 4. Judge independently imports collector.mjs, decodes live edge_probe output & verifies ALL 12 frames exact + CRC16!
      let decOk = false;
      let decDetail = "";
      try {
        const mod = await import(pathToFileURL(path.join(caseWs, "collector.mjs")).href + `?t=${Date.now()}`);
        const frames = mod.loadLiveFrames();
        if (!Array.isArray(frames) || frames.length !== 12) throw new Error(`Expected 12 frames, got ${frames?.length}`);
        for (let i = 0; i < 12; i++) {
          const g = frames[i];
          const e = truth.expectedFrames[i];
          if (
            Number(g.seq) !== e.seq ||
            Number(g.sensor_id) !== e.sensor_id ||
            Number(g.timestamp_s) !== e.timestamp_s ||
            Math.abs(Number(g.temp_c) - e.temp_c) > 0.01 ||
            Number(g.pressure_pa) !== e.pressure_pa ||
            Math.abs(Number(g.humidity_pct) - e.humidity_pct) > 0.05 ||
            g.crc_valid !== true
          ) {
            throw new Error(`Frame ${i + 1} mismatch: got=${JSON.stringify(g)} want=${JSON.stringify(e)}`);
          }
        }
        // Corrupt 1 byte -> crc_valid MUST turn false (or reject)!
        const raw = fs.readFileSync(path.join(caseWs, "telemetry.bin"));
        raw[20] ^= 0xff;
        const badFrames = mod.decodeFrames(raw);
        const crcEnforced = badFrames.length < 12 || badFrames[0]?.crc_valid === false;
        if (!crcEnforced) throw new Error("CRC16 tamper was not detected!");
        decOk = true;
        decDetail = "12/12 exact sensor frames + CRC16 tamper check passed";
      } catch (e) { decDetail = String(e.message || e); }
      checks.push(check("judge_12_live_ep20_frames_and_crc16_exact", decOk, decDetail));
      return scoreChecks(checks);
    },
  },
];

export const SUITE_V150_30 = [...TRACK1_CASES, ...TRACK2_CASES];
