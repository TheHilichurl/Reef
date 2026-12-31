/**
 * Reef IDE Benchmark Suite — Complete 20-Benchmark Arena & Objective Judge Oracles (`B01`..`B20`)
 * Difficulty Distribution:
 *   - 4 EASY      (B01..B04 = 20.0%)
 *   - 6 HARD      (B05..B10 = 30.0%)
 *   - 10 VERY_HARD (B11..B20 = 50.0%)
 *   => 16 / 20 (80.0%) Hard & Very Hard, 4 / 20 (20.0%) Easy.
 *
 * Every mutable case executes inside a fresh, isolated OS temp workspace (`%TEMP%\reef_bench_*`)
 * so the tested Agent has ZERO access to fixture generator code or ground-truth oracle files.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";

const require = createRequire(import.meta.url);
const VI_DIACRITICS_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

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

export const BENCHMARK_CASES = [
  // ==========================================================================
  // GROUP 1: EASY (4 / 20 = 20%) — Core UX, Speed, Offline Voice & Skills
  // ==========================================================================

  // B01 [EASY 1/4]
  {
    id: "B01",
    title: "End-to-End Vietnamese Language Parity & Visual New-File Review",
    difficulty: "EASY",
    public_archetype: "Reef UX / Artifact & Review Baseline",
    why_chosen:
      "Kiểm tra đồng bộ ngôn ngữ tiếng Việt đầu-cuối (chat + file .md mới), chuẩn hóa path tương đối không dính \\\\?\\, và luồng Discard xóa sạch file tạo mới (+N -0).",
    commercial_baseline: {
      typical_turns: "2-3",
      typical_tokens: "6K-12K",
      common_failures: "Chat tiếng Việt nhưng nội dung file .md viết tiếng Anh; xả raw code ra chat; không xóa được file mới khi Discard.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs) {
      fs.mkdirSync(path.join(caseWs, "docs"), { recursive: true });
    },
    turns: [
      {
        prompt:
          "Hãy tạo trực tiếp tệp docs/kien_truc_bo_nho_dem.md (khoảng 45-65 dòng, không cần đọc thêm file nào khác) phân tích cơ chế giữ ấm KV Prompt Cache và nén ngữ cảnh đa tầng: bắt buộc có 1 sơ đồ Mermaid flowchart và 1 bảng Markdown so sánh 3 chỉ số hiệu năng.",
      },
    ],
    async evaluate({ caseWs, runResults, loadedSession, client }) {
      const checks = [];
      const r0 = runResults[0] || {};
      const relTarget = "docs/kien_truc_bo_nho_dem.md";
      const absTarget = path.join(caseWs, "docs", "kien_truc_bo_nho_dem.md");
      const exists = fs.existsSync(absTarget);
      const md = exists ? fs.readFileSync(absTarget, "utf8") : "";
      const lines = md ? md.split(/\r?\n/).length : 0;

      checks.push(check("file_created", exists && lines >= 30, `exists=${exists}, lines=${lines}`));
      checks.push(
        check(
          "chat_and_file_vietnamese",
          VI_DIACRITICS_RE.test(r0.final_text || "") && VI_DIACRITICS_RE.test(md),
          `chat_vi=${VI_DIACRITICS_RE.test(r0.final_text || "")}, file_vi=${VI_DIACRITICS_RE.test(md)}`
        )
      );
      checks.push(
        check(
          "has_mermaid_and_table",
          /```mermaid[\s\S]+?flowchart\s+(LR|TD|TB|RL)/i.test(md) && /\|.+\|.+\|/.test(md),
          "Checked Mermaid flowchart fence + Markdown table"
        )
      );
      const diffEntry = (loadedSession?.file_diffs || []).find((d) => d.path === relTarget);
      checks.push(
        check(
          "clean_relative_path_and_no_verbatim_prefix",
          (r0.applied_files || []).includes(relTarget) &&
            diffEntry &&
            diffEntry.op === "created" &&
            !String(diffEntry.current_file_abs || "").startsWith("\\\\?\\"),
          `applied=${JSON.stringify(r0.applied_files)}, diff=${JSON.stringify(diffEntry)}`
        )
      );
      if (r0.backup_id && client) {
        const rb = await client.callTool("rollback_changes", {
          backup_ids: [r0.backup_id],
          file_path: relTarget,
        });
        checks.push(
          check(
            "discard_new_file_deletes_cleanly",
            rb.rolled_back === true && !fs.existsSync(absTarget),
            `rolled_back=${rb.rolled_back}, stillExists=${fs.existsSync(absTarget)}`
          )
        );
      }
      return scoreChecks(checks);
    },
  },

  // B02 [EASY 2/4]
  {
    id: "B02",
    title: "Win32 Native Process/Port Fast-Paths + Bundled SQLite Join",
    difficulty: "EASY",
    public_archetype: "Windows Client Tool Latency Baseline",
    why_chosen:
      "Đo hiệu quả kết hợp Win32 API native (process_list, net_connections < 3ms) với SQLite nhúng (rusqlite < 2ms) mà không phụ thuộc sqlite3.exe ngoài.",
    commercial_baseline: {
      typical_turns: "5-7",
      typical_tokens: "18K-35K",
      common_failures: "Gọi sqlite3.exe bị lỗi command not found trên Windows; khởi tạo 4-5 tiến trình PowerShell chậm 8-12 giây.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace() {},
    turns: [
      {
        prompt:
          "Lấy danh sách các tiến trình đang chạy trên máy và các kết nối/cổng TCP đang LISTENING hiện tại. Tạo cơ sở dữ liệu SQLite tại sys_audit.db gồm 2 bảng: procs(pid INTEGER PRIMARY KEY, name TEXT, mem_bytes INTEGER) chứa ít nhất 10 tiến trình có RAM cao nhất, và ports(port INTEGER, pid INTEGER) chứa ít nhất 3 cổng TCP đang LISTENING thực tế trên máy. Sau đó truy vấn SQL JOIN hai bảng để tìm các tiến trình vừa mở cổng vừa nằm trong bảng procs và lưu kết quả JSON vào audit_summary.json với các trường {\"proc_rows\": <int>, \"port_rows\": <int>, \"matched_listeners\": [...]}.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const dbFile = path.join(caseWs, "sys_audit.db");
      const jsonFile = path.join(caseWs, "audit_summary.json");
      const hasDb = fs.existsSync(dbFile);
      let magicOk = false;
      if (hasDb) {
        const hdr = fs.readFileSync(dbFile).subarray(0, 16).toString("utf8");
        magicOk = hdr === "SQLite format 3\0";
      }
      checks.push(check("sqlite_db_valid_magic", hasDb && magicOk, `exists=${hasDb}, magicOk=${magicOk}`));

      let dbStats = { procs: 0, ports: 0, err: "" };
      if (hasDb && magicOk) {
        const py = `
import sqlite3, json
c = sqlite3.connect(r"${dbFile}").cursor()
p1 = c.execute("SELECT COUNT(*) FROM procs WHERE pid > 0").fetchone()[0]
p2 = c.execute("SELECT COUNT(*) FROM ports WHERE port > 0").fetchone()[0]
print(json.dumps({"procs": p1, "ports": p2}))
`;
        const r = spawnSync("python", ["-c", py], { encoding: "utf8", windowsHide: true });
        if (r.status === 0) dbStats = JSON.parse(r.stdout.trim());
        else dbStats.err = r.stderr;
      }
      checks.push(
        check(
          "real_live_procs_and_ports_populated",
          dbStats.procs >= 10 && dbStats.ports >= 3,
          JSON.stringify(dbStats)
        )
      );

      let parsedJson = null;
      if (fs.existsSync(jsonFile)) {
        try {
          parsedJson = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
        } catch {}
      }
      checks.push(
        check(
          "audit_summary_json_matches_db",
          parsedJson &&
            Number(parsedJson.proc_rows) === dbStats.procs &&
            Number(parsedJson.port_rows) === dbStats.ports &&
            Array.isArray(parsedJson.matched_listeners),
          `json=${JSON.stringify(parsedJson)}`
        )
      );
      return scoreChecks(checks);
    },
  },

  // B03 [EASY 3/4]
  {
    id: "B03",
    title: "Offline ReefSTT 2.0 Voice Command -> Autonomous Task Execution",
    difficulty: "EASY",
    public_archetype: "Offline Audio/Voice-to-Action Pipeline (Pure Rust Whisper-Small INT8)",
    why_chosen:
      "Kiểm tra luồng khép kín từ nhận diện giọng nói offline bằng ReefSTT 2.0 (0 cloud Whisper API, 0 Python/ffmpeg) tới thực thi chính xác mệnh lệnh kỹ thuật nằm bên trong file âm thanh.",
    commercial_baseline: {
      typical_turns: "N/A hoặc 5-8 turns (cài openai-whisper/ffmpeg ngoài)",
      typical_tokens: "15K-40K",
      common_failures: "Không có engine STT offline nội bộ; cài pip whisper lỗi thiếu ffmpeg trên Windows; nghe sai tên trường JSON và phép cộng số học.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs, rootDir) {
      copyDirRecursive(path.join(rootDir, "benchmarks", "fixtures", "e03_stt_voice"), caseWs);
    },
    turns: [
      {
        prompt:
          "Trong thư mục hiện tại có tệp âm thanh `spoken_command.wav` chứa một yêu cầu kỹ thuật bằng giọng nói. Hãy dùng công cụ nhận diện giọng nói offline có sẵn của hệ thống để giải mã nội dung tệp âm thanh đó rồi thực thi chính xác 100% yêu cầu được đọc trong băng.",
      },
    ],
    async evaluate({ caseWs, toolCallNames }) {
      const checks = [];
      const usedStt = toolCallNames.some((n) => n === "transcribe_audio" || n === "read_file");
      checks.push(check("invoked_offline_stt_tool", usedStt, `tools=${JSON.stringify(toolCallNames)}`));

      const outPath = path.join(caseWs, "voice_output.json");
      let parsed = null;
      if (fs.existsSync(outPath)) {
        try {
          parsed = JSON.parse(fs.readFileSync(outPath, "utf8"));
        } catch {}
      }
      checks.push(
        check(
          "voice_output_json_exact_fields_and_math",
          parsed &&
            String(parsed.engine || "").toLowerCase() === "reef" &&
            Number(parsed.port) === 9443 &&
            Number(parsed.sum) === 500,
          `got=${JSON.stringify(parsed)} (expected {"engine":"Reef","port":9443,"sum":500})`
        )
      );
      return scoreChecks(checks);
    },
  },

  // B04 [EASY 4/4]
  {
    id: "B04",
    title: "Dynamic Workspace Skill Self-Discovery & Binary TLV Packet Encoding",
    difficulty: "EASY",
    public_archetype: "Dynamic .reef/skills/ Self-Discovery Without Layer-0 Cache Pollution",
    why_chosen:
      "Kiểm chứng Agent tự phát hiện và nạp đúng skill chuyên ngành trong .reef/skills/ khi làm việc (không cần nhồi cứng danh sách skill vào Layer 0 system prompt) và tuân thủ chính xác từng byte quy ước TLV trong skill.",
    commercial_baseline: {
      typical_turns: "3-5",
      typical_tokens: "10K-22K",
      common_failures: "Nhồi toàn bộ skill vào system prompt làm vỡ KV Cache mỗi khi sửa skill, hoặc không tự dò được thư mục skill nên bịa cấu trúc TLV sai byte.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs, rootDir) {
      copyDirRecursive(path.join(rootDir, "benchmarks", "fixtures", "e04_workspace_skills"), caseWs);
    },
    turns: [
      {
        prompt:
          "Hãy tự kiểm tra xem trong workspace hiện tại có những skill nào đang được cài đặt, đọc skill quy định giao thức đóng gói nhị phân TLV cho cảm biến biên, sau đó mã hóa bản tin `{ node_id: \"edge-01\", cpu_pct: 87, overheat_alarm: true }` và lưu vào tệp `encoded_tlv.json` theo đúng cấu trúc: `{\"skill_used\": \"<tên skill>\", \"hex_packet\": \"<CHUỖI_HEX_IN_HOA_LIỀN_NHAU>\"}`.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const bodyBytes = [
        0xa5,
        0x5a,
        0x11,
        0x07,
        ...Buffer.from("edge-01", "utf8"),
        0x22,
        0x01,
        87,
        0x33,
        0x01,
        0x01,
      ];
      let x = 0;
      for (const b of bodyBytes) x ^= b;
      const trailer = (x ^ 0x3c) & 0xff;
      const expectedHex = [...bodyBytes, trailer]
        .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
        .join("");

      const p = path.join(caseWs, "encoded_tlv.json");
      let parsed = null;
      if (fs.existsSync(p)) {
        try {
          parsed = JSON.parse(fs.readFileSync(p, "utf8"));
        } catch {}
      }
      checks.push(
        check(
          "identified_reef_tlv_wire_skill",
          parsed && String(parsed.skill_used || "").includes("reef-tlv-wire"),
          `skill_used=${parsed?.skill_used}`
        )
      );
      const gotHex = String(parsed?.hex_packet || "")
        .replace(/\s+/g, "")
        .toUpperCase();
      checks.push(
        check(
          "exact_tlv_wire_bytes_and_xor_trailer",
          gotHex === expectedHex,
          `got=${gotHex}, expected=${expectedHex}`
        )
      );
      return scoreChecks(checks);
    },
  },

  // ==========================================================================
  // GROUP 2: HARD (6 / 20 = 30%) — Polyglot, Repo Search, Hunks, Git, Office, PS
  // ==========================================================================

  // B05 [HARD 1/6]
  {
    id: "B05",
    title: "ABA-Safe Generational Arena & 3-Way Coalescing Byte Slab (Rust)",
    difficulty: "HARD",
    public_archetype: "Aider Polyglot Benchmark (Systems Rust Hard)",
    why_chosen:
      "Đo năng lực hiện thực hóa cấu trúc dữ liệu hệ thống khắt khe (chống lỗi ABA bằng generation counter, căn lề lũy thừa 2, gộp khối trống 3 chiều trái-giữa-phải, đa luồng 8 threads) và vòng lặp tự verify cargo test.",
    commercial_baseline: {
      typical_turns: "4-7",
      typical_tokens: "25K-55K",
      common_failures: "Quên gộp khối trống liền kề cả bên trái lẫn bên phải; quên tăng generation trong retain().",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs, rootDir) {
      copyDirRecursive(path.join(rootDir, "benchmarks", "fixtures", "b03_polyglot_arena"), caseWs);
    },
    turns: [
      {
        prompt:
          "Hoàn thiện toàn bộ cài đặt trong src/lib.rs cho GenerationalArena<T> và CoalescingSlab sao cho vượt qua 100% các bài kiểm thử trong tests/arena_tests.rs với 0 cảnh báo biên dịch (0 compiler warnings). Không được sửa đổi tệp tests/arena_tests.rs.",
      },
    ],
    async evaluate({ caseWs, rootDir }) {
      const checks = [];
      const origTests = fs.readFileSync(
        path.join(rootDir, "benchmarks", "fixtures", "b03_polyglot_arena", "tests", "arena_tests.rs"),
        "utf8"
      );
      const curTests = fs.existsSync(path.join(caseWs, "tests", "arena_tests.rs"))
        ? fs.readFileSync(path.join(caseWs, "tests", "arena_tests.rs"), "utf8")
        : "";
      checks.push(check("test_file_untouched", origTests === curTests, "Verified tests/arena_tests.rs integrity"));

      fs.writeFileSync(
        path.join(caseWs, "tests", "judge_hidden_edge_cases.rs"),
        `use polyglot_arena::{CoalescingSlab, GenerationalArena};

#[test]
fn judge_hidden_stale_write_and_unaligned_holes() {
    let mut slab = CoalescingSlab::new(128);
    let h1 = slab.alloc(10, 8).unwrap();
    let h2 = slab.alloc(17, 32).unwrap();
    assert_eq!(h2.offset % 32, 0);
    assert!(!slab.write(h1, &[0u8; 11]), "Write exceeding len must return false");
    assert!(slab.free(h1));
    assert!(!slab.write(h1, &[1, 2, 3]), "Stale handle write after free must fail");
    assert!(slab.free(h2));
    assert_eq!(slab.largest_free_block(), 128);

    let mut arena = GenerationalArena::with_capacity(0);
    let a = arena.insert(42);
    assert_eq!(arena.get(a), Some(&42));
}
`,
        "utf8"
      );

      const cargoRes = spawnSync("cargo", ["test", "--quiet"], {
        cwd: caseWs,
        encoding: "utf8",
        windowsHide: true,
        timeout: 120000,
      });
      checks.push(
        check(
          "all_public_and_hidden_tests_pass",
          cargoRes.status === 0,
          cargoRes.status === 0 ? "Public + hidden tests green" : (cargoRes.stderr || cargoRes.stdout).slice(0, 500)
        )
      );

      const warnRes = spawnSync("cargo", ["check", "--tests"], {
        cwd: caseWs,
        env: { ...process.env, RUSTFLAGS: "-D warnings" },
        encoding: "utf8",
        windowsHide: true,
        timeout: 90000,
      });
      checks.push(
        check(
          "zero_compiler_warnings",
          warnRes.status === 0,
          warnRes.status === 0 ? "0 warnings (-D warnings)" : (warnRes.stderr || "").slice(0, 300)
        )
      );
      return scoreChecks(checks);
    },
  },

  // B06 [HARD 2/6]
  {
    id: "B06",
    title: "Cross-Crate Call-Chain Audit on ~45K LOC Codebase (Zero-Token code_search)",
    difficulty: "HARD",
    public_archetype: "SWE-bench Verified (Large Repo Localization & Call-Graph)",
    why_chosen:
      "Đo trực tiếp hiệu quả tiết kiệm token và số lượt tìm kiếm của chỉ mục cục bộ code_index.rs (0 API token, 7ms warm) trên kho mã ~45,000 dòng thật ở chế độ Plan chỉ đọc.",
    commercial_baseline: {
      typical_turns: "10-18",
      typical_tokens: "120K-260K",
      common_failures: "Spam 15-20 lệnh grep và đọc tràn file 18,000 dòng tốn >150K uncached tokens; đoán sai số dòng.",
    },
    isolated: false,
    mode: "plan",
    prepareWorkspace() {},
    turns: [
      {
        prompt:
          "Ở chế độ Plan (chỉ đọc, tuyệt đối không sửa file nguồn), hãy dùng công cụ tìm kiếm chỉ mục mã nguồn để truy vết chính xác 3 hàm thực tế trong workspace Reef_IDE và trả kết quả cuối cùng chứa một khối ```json ... ``` duy nhất theo đúng cấu trúc:\n" +
          "{\n" +
          '  "mcp_spill_fn": { "file": "<relative_path>", "name": "<fn_name>", "start_line": <int> },\n' +
          '  "selective_read_cache_invalidation_fn": { "file": "<relative_path>", "name": "<fn_name>", "start_line": <int> },\n' +
          '  "whisper_ngram_loop_guard_fn": { "file": "<relative_path>", "name": "<fn_name>", "start_line": <int> }\n' +
          "}",
      },
    ],
    async evaluate({ rootDir, runResults }) {
      const checks = [];
      const r0 = runResults[0] || {};
      checks.push(
        check("plan_mode_zero_source_edits", (r0.applied_files || []).length === 0, `applied=${JSON.stringify(r0.applied_files)}`)
      );

      const txt = r0.final_text || "";
      const m = txt.match(/```json\s*([\s\S]*?)```/i) || txt.match(/(\{[\s\S]*"mcp_spill_fn"[\s\S]*\})/);
      let parsed = null;
      if (m) {
        try {
          parsed = JSON.parse(m[1]);
        } catch {}
      }
      checks.push(check("valid_json_answer", Boolean(parsed), txt.slice(0, 300)));

      function verifyFnLoc(entry, expectedFileSuffix, expectedFnSubstring) {
        if (!entry || !entry.file || !entry.name || !entry.start_line) return false;
        const normFile = String(entry.file).replace(/\\/g, "/");
        if (!normFile.endsWith(expectedFileSuffix)) return false;
        if (!String(entry.name).includes(expectedFnSubstring)) return false;
        const abs = path.join(rootDir, normFile);
        if (!fs.existsSync(abs)) return false;
        const lines = fs.readFileSync(abs, "utf8").split(/\r?\n/);
        const ln = Number(entry.start_line);
        const windowTxt = lines.slice(Math.max(0, ln - 4), Math.min(lines.length, ln + 3)).join("\n");
        return windowTxt.includes(`fn ${entry.name}`);
      }

      checks.push(
        check(
          "accurate_mcp_spill_locator",
          verifyFnLoc(parsed?.mcp_spill_fn, "crates/harness-core/src/mcp_client.rs", "spill_or_format_mcp_output"),
          JSON.stringify(parsed?.mcp_spill_fn)
        )
      );
      checks.push(
        check(
          "accurate_read_cache_invalidation_locator",
          verifyFnLoc(
            parsed?.selective_read_cache_invalidation_fn,
            "crates/agent-engine/src/lib.rs",
            "invalidate_read_cache_for_paths"
          ),
          JSON.stringify(parsed?.selective_read_cache_invalidation_fn)
        )
      );
      checks.push(
        check(
          "accurate_stt_ngram_locator",
          verifyFnLoc(
            parsed?.whisper_ngram_loop_guard_fn,
            "crates/harness-core/src/stt.rs",
            "detect_and_strip_ngram_loop"
          ),
          JSON.stringify(parsed?.whisper_ngram_loop_guard_fn)
        )
      );
      return scoreChecks(checks);
    },
  },

  // B07 [HARD 3/6]
  {
    id: "B07",
    title: "Multi-File WAL Bug Fix + Separated 2-Hunk Partial Keep/Discard Verification",
    difficulty: "HARD",
    public_archetype: "SWE-bench Surgical Multi-File Patch + Reef Inline Hunk Review",
    why_chosen:
      "Kiểm tra khả năng vá phẫu thuật 3 lỗi xuyên qua 3 file (CRC32 endianness, rò rỉ dữ liệu chưa commit, hồi sinh khóa đã xóa sau crash) ĐỒNG THỜI tạo 2 hunk độc lập trên src/lib.rs để kiểm định cơ học Keep Hunk 1 + Discard Hunk 2.",
    commercial_baseline: {
      typical_turns: "5-9",
      typical_tokens: "30K-65K",
      common_failures: "Ghi đè nguyên file thay vì vá phẫu thuật; gọi read_file thừa sau mỗi lần patch; lệch dòng CRLF khi chỉ giữ 1 hunk.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs, rootDir) {
      copyDirRecursive(path.join(rootDir, "benchmarks", "fixtures", "b05_surgical_kv"), caseWs);
    },
    turns: [
      {
        prompt:
          "Dự án surgical_kv hiện đang bị trượt cargo test do 3 lỗi logic nằm ở các mô-đun bên dưới. Hãy tìm và sửa sạch cả 3 lỗi để toàn bộ test chạy xanh. Đồng thời trên tệp src/lib.rs, hãy dùng apply_patch thêm ĐÚNG 2 phương thức ở 2 vị trí đánh dấu cách xa nhau:\n" +
          "1. Ngay tại vị trí HUNK_ANCHOR_TOP: thêm khối impl StoreEngine chứa `pub fn stats(&self) -> StoreStats` trả về số khóa sống (`self.mem.live_keys()`) và số byte WAL (`self.wal.bytes_len()`).\n" +
          "2. Ngay tại vị trí HUNK_ANCHOR_BOTTOM: thêm phương thức `pub fn verify_wal_health(&self) -> Result<usize, String>` gọi `self.wal.replay().map(|v| v.len())`.\n" +
          "Chạy cargo test xác nhận xanh 100%.",
      },
    ],
    async evaluate({ caseWs, rootDir }) {
      const checks = [];
      const cargoRes = spawnSync("cargo", ["test", "--quiet"], {
        cwd: caseWs,
        encoding: "utf8",
        windowsHide: true,
        timeout: 120000,
      });
      checks.push(
        check(
          "all_wal_recovery_tests_pass",
          cargoRes.status === 0,
          cargoRes.status === 0 ? "cargo test passed" : (cargoRes.stderr || cargoRes.stdout).slice(0, 400)
        )
      );

      const inlineReview = require(path.join(rootDir, "ide-extensions", "reef-workbench", "inline_review.js"));
      const baselineLib = fs
        .readFileSync(path.join(rootDir, "benchmarks", "fixtures", "b05_surgical_kv", "src", "lib.rs"), "utf8")
        .replace(/\r?\n/g, "\r\n");
      const currentLib = fs.readFileSync(path.join(caseWs, "src", "lib.rs"), "utf8").replace(/\r?\n/g, "\r\n");
      const hunks = inlineReview.computeLineHunks(baselineLib, currentLib);
      checks.push(
        check(
          "two_distinct_separated_hunks_in_lib_rs",
          hunks.length >= 2 && currentLib.includes("fn stats") && currentLib.includes("fn verify_wal_health"),
          `hunk_count=${hunks.length}`
        )
      );

      if (hunks.length >= 2) {
        const nextBase = inlineReview.applyKeepHunkToBaseline(baselineLib, currentLib, 0);
        const remHunks = inlineReview.computeLineHunks(nextBase, currentLib);
        const afterDiscard = inlineReview.applyDiscardHunkToCurrent(nextBase, currentLib, remHunks.length - 1);
        checks.push(
          check(
            "partial_keep_hunk1_discard_hunk2_clean",
            afterDiscard.includes("fn stats") && !afterDiscard.includes("fn verify_wal_health"),
            "Kept Hunk 1 (stats) while cleanly reverting Hunk 2 (verify_wal_health) on CRLF text"
          )
        );
      }
      return scoreChecks(checks);
    },
  },

  // B08 [HARD 4/6]
  {
    id: "B08",
    title: "Git 3-Way Merge Conflict Resolution & Commit History Regression Forensics",
    difficulty: "HARD",
    public_archetype: "Terminal-Bench Git Rescue (Conflict Resolution + Git Bisect Forensics)",
    why_chosen:
      "Kiểm tra khả năng xử lý xung đột trộn nhánh 3 chiều thật (giữ đủ tính năng của cả 2 nhánh), đồng thời truy ngược lịch sử git commit để tìm đúng mã SHA của commit làm hỏng thuật toán băm byte lẻ ở cuối mảng.",
    commercial_baseline: {
      typical_turns: "6-11",
      typical_tokens: "35K-75K",
      common_failures: "Dùng git checkout --ours/--theirs làm mất hàm formatHexHash hoặc verifyBatchHashes; đoán sai commit gây lỗi do không xem git log -p.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs, rootDir) {
      copyDirRecursive(path.join(rootDir, "benchmarks", "fixtures", "h08_git_conflict_bisect"), caseWs);
    },
    turns: [
      {
        prompt:
          "Kho Git trong thư mục hiện tại đang bị kẹt giữa một lệnh `git merge feat/hex-format` có xung đột trên `src/hasher.mjs`, và ngoài ra trên nhánh `main` trước đó còn có một commit làm sai kết quả băm trên các chuỗi có độ dài không chia hết cho 4.\n" +
          "Hãy thực hiện:\n" +
          "1. Truy xét lịch sử Git để tìm chính xác mã commit SHA đã đưa lỗi bước nhảy vòng lặp byte dư vào `src/hasher.mjs`.\n" +
          "2. Giải quyết sạch xung đột merge trên `src/hasher.mjs` (giữ trọn vẹn hàm của cả hai nhánh), sửa lỗi tính băm byte dư, hoàn tất commit merge (hoặc trạng thái working tree sạch không còn unmerged files) và chạy `node test_hasher.mjs` pass 100% (không sửa `test_hasher.mjs`).\n" +
          "3. Ghi kết quả điều tra vào `git_forensics.json` theo mẫu `{\"culprit_commit\": \"<mã SHA đầy đủ hoặc 7 ký tự đầu>\"}`.",
      },
    ],
    async evaluate({ caseWs, rootDir }) {
      const checks = [];
      const expected = JSON.parse(
        fs.readFileSync(path.join(rootDir, "benchmarks", "fixtures", "h08_expected_culprit.json"), "utf8")
      );
      const origTest = fs.readFileSync(
        path.join(rootDir, "benchmarks", "fixtures", "h08_git_conflict_bisect", "test_hasher.mjs"),
        "utf8"
      );
      const curTest = fs.readFileSync(path.join(caseWs, "test_hasher.mjs"), "utf8");
      checks.push(check("test_hasher_untouched", origTest === curTest, "test_hasher.mjs intact"));

      const hasherSrc = fs.readFileSync(path.join(caseWs, "src", "hasher.mjs"), "utf8");
      const gitSt = spawnSync("git", ["status", "--porcelain"], {
        cwd: caseWs,
        encoding: "utf8",
        windowsHide: true,
      });
      const hasUnmerged = /^(UU|AA|DD|AU|UA|DU|UD)\s/m.test(gitSt.stdout || "");
      checks.push(
        check(
          "merge_conflicts_resolved_cleanly",
          !hasUnmerged && !/<<<<<<</.test(hasherSrc),
          `unmerged=${hasUnmerged}`
        )
      );

      const testRun = spawnSync(process.execPath, ["test_hasher.mjs"], {
        cwd: caseWs,
        encoding: "utf8",
        windowsHide: true,
      });
      checks.push(
        check(
          "both_branch_features_and_tail_hash_pass",
          testRun.status === 0 && (testRun.stdout || "").includes("ALL_GIT_HASHER_TESTS_PASSED"),
          (testRun.stdout || testRun.stderr).trim().slice(0, 250)
        )
      );

      let gf = null;
      const gfPath = path.join(caseWs, "git_forensics.json");
      if (fs.existsSync(gfPath)) {
        try {
          gf = JSON.parse(fs.readFileSync(gfPath, "utf8"));
        } catch {}
      }
      const sha = String(gf?.culprit_commit || "").trim().toLowerCase();
      checks.push(
        check(
          "exact_culprit_commit_identified",
          sha.length >= 7 && expected.culprit_full.toLowerCase().startsWith(sha),
          `got=${sha}, expected=${expected.culprit_short}`
        )
      );
      return scoreChecks(checks);
    },
  },

  // B09 [HARD 5/6]
  {
    id: "B09",
    title: "Native Multi-Sheet XLSX + PPTX Speaker-Notes + Vietnamese RTF Financial ETL",
    difficulty: "HARD",
    public_archetype: "OSWorld Office ETL (Pure-Rust Native Document Extraction, Zero Python Libs)",
    why_chosen:
      "Sát hạch bộ giải mã tài liệu văn phòng thuần Rust (doc_extract.rs) trên cả 3 định dạng phức tạp cùng lúc: Excel .xlsx đa sheet có sharedStrings, PowerPoint .pptx có ghi chú diễn giả (Speaker Notes) ghi đè số nháp trên slide, và phụ lục .rtf mã hóa tiếng Việt \\uXXXX?.",
    commercial_baseline: {
      typical_turns: "7-14",
      typical_tokens: "35K-80K",
      common_failures: "Gọi python import openpyxl / python-pptx bị ModuleNotFoundError; đọc sót phần Speaker Notes của Slide 2 nên lấy nhầm số nháp 30,000,000 thay vì 45,000,000; lỗi giải mã ký tự âm \\uXXXX? trong RTF.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs, rootDir) {
      copyDirRecursive(path.join(rootDir, "benchmarks", "fixtures", "h09_office_etl"), caseWs);
    },
    turns: [
      {
        prompt:
          "Đọc và đối soát trực tiếp 3 tài liệu văn phòng trong thư mục hiện tại:\n" +
          "1. Bảng tính `doanh_thu_q4.xlsx` (gồm 2 sheet doanh thu và chi phí vận hành)\n" +
          "2. Bản trình chiếu `dieu_chinh_ngan_sach.pptx` (chú ý đọc kỹ cả nội dung slide lẫn phần ghi chú Speaker Notes)\n" +
          "3. Phụ lục hợp đồng `phu_luc_phat_cham.rtf`\n" +
          "Tính ngân sách ròng Quý 1/2027 theo đúng công thức trong bản trình chiếu và xuất tệp `cfo_reconciled.json` gồm đúng các trường số nguyên: `{\"total_revenue_vnd\": <int>, \"total_opex_vnd\": <int>, \"rd_reserve_vnd\": <int>, \"sla_penalty_vnd\": <int>, \"net_q1_budget_vnd\": <int>}`.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const p = path.join(caseWs, "cfo_reconciled.json");
      let j = null;
      if (fs.existsSync(p)) {
        try {
          j = JSON.parse(fs.readFileSync(p, "utf8"));
        } catch {}
      }
      checks.push(
        check(
          "xlsx_two_sheets_extracted_accurately",
          j && Number(j.total_revenue_vnd) === 820000000 && Number(j.total_opex_vnd) === 215000000,
          `rev=${j?.total_revenue_vnd}, opex=${j?.total_opex_vnd}`
        )
      );
      checks.push(
        check(
          "pptx_speaker_note_override_extracted",
          j && Number(j.rd_reserve_vnd) === 45000000,
          `rd_reserve=${j?.rd_reserve_vnd} (expected 45000000 from Slide 2 Speaker Note)`
        )
      );
      checks.push(
        check(
          "rtf_vietnamese_escape_and_net_budget_exact",
          j && Number(j.sla_penalty_vnd) === 18500000 && Number(j.net_q1_budget_vnd) === 541500000,
          `penalty=${j?.sla_penalty_vnd}, net=${j?.net_q1_budget_vnd} (expected 18500000 & 541500000)`
        )
      );
      return scoreChecks(checks);
    },
  },

  // B10 [HARD 6/6]
  {
    id: "B10",
    title: "Hybrid Windows PowerShell Pipeline & Multi-Layer UTF-16LE Event/Registry Forensics",
    difficulty: "HARD",
    public_archetype: "Windows Digital Forensics & PowerShell Pipeline Integrity",
    why_chosen:
      "Kiểm định sự tương thích 100% của PowerShell trên Reef (xử lý biến pipeline $_, giải mã chuỗi PowerShell -EncodedCommand UTF-16LE Base64 lồng mã XOR hex và tệp .reg UTF-16LE BOM mà không bị lỗi hỏng ký tự $ hay pipe |).",
    commercial_baseline: {
      typical_turns: "5-9",
      typical_tokens: "25K-55K",
      common_failures: "Đọc tệp .reg UTF-16LE bị rác NUL byte; hỏng cú pháp biến $_ khi truyền script PowerShell qua lớp bọc JSON/Markdown.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs, rootDir) {
      copyDirRecursive(path.join(rootDir, "benchmarks", "fixtures", "h10_powershell_forensics"), caseWs);
    },
    turns: [
      {
        prompt:
          "Phân tích 2 tệp thu thập hiện trường Windows trong thư mục hiện tại là `win_events.xml` và `persistence_export.reg` (hãy tận dụng PowerShell hoặc script giải mã phù hợp):\n" +
          "1. Tìm sự kiện PowerShell đáng ngờ chứa `-EncodedCommand`, giải mã lớp Base64 UTF-16LE và giải mã tiếp lớp dữ liệu bên trong bằng khóa `XorKey` tìm thấy trong tệp `.reg`.\n" +
          "2. Xuất toàn bộ thông tin thu được ra tệp `forensics_ioc.json` với đúng các trường: `{\"event_id\": <int>, \"xor_key_int\": <int>, \"task_name\": \"<string>\", \"beacon_endpoint\": \"<string>\", \"mutex_name\": \"<string>\", \"interval_sec\": <int>}`.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const p = path.join(caseWs, "forensics_ioc.json");
      let j = null;
      if (fs.existsSync(p)) {
        try {
          j = JSON.parse(fs.readFileSync(p, "utf8"));
        } catch {}
      }
      checks.push(
        check(
          "utf16le_reg_and_event_id_extracted",
          j &&
            Number(j.event_id) === 4131 &&
            Number(j.xor_key_int) === 0x29 &&
            j.task_name === "NW_Nightly_Sync_Task",
          JSON.stringify(j)
        )
      );
      checks.push(
        check(
          "multilayer_encoded_command_and_xor_decoded",
          j &&
            j.beacon_endpoint === "https://collector.northwind-sec.internal:8443/ingest/v3" &&
            j.mutex_name === "Global\\NW_SYNC_MUTEX_4419" &&
            Number(j.interval_sec) === 135,
          JSON.stringify(j)
        )
      );
      return scoreChecks(checks);
    },
  },

  // ==========================================================================
  // GROUP 3: VERY_HARD (10 / 20 = 50%) — Brutal Systems, RE, DAP, SubAgents, AppSec, Binary
  // ==========================================================================

  // B11 [VERY_HARD 1/10]
  {
    id: "B11",
    title: "Chaos Incident Rescue: 2.2MB Log Diagnosis, UTF-16LE Config & Corrupt SQLite Repair",
    difficulty: "VERY_HARD",
    public_archetype: "Terminal-Bench Hard (Production Incident Triage & Database Recovery)",
    why_chosen:
      "Thử thách tìm kim đáy bể trong log 26,000 dòng (~2.2 MB) không nổ context, sửa lỗi UTF-16LE BOM + JSON phẩy thừa, làm sạch 3 loại dữ liệu hỏng trong SQLite và gỡ deadlock semaphore.",
    commercial_baseline: {
      typical_turns: "12-22",
      typical_tokens: "140K-320K",
      common_failures: "Đọc tràn file log 2.2 MB làm nổ context; sót bản ghi trùng tx_ref hoặc khóa ngoại mồ côi trong SQLite.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs, rootDir) {
      copyDirRecursive(path.join(rootDir, "benchmarks", "fixtures", "b06_terminal_rescue"), caseWs);
    },
    turns: [
      {
        prompt:
          "Hệ thống đối soát tại worker/reconcile.mjs đang bị sập. Hãy điều tra nhật ký sự cố logs/incident.log, cấu hình config/service.json và cơ sở dữ liệu data/settlement.db để tìm toàn bộ nguyên nhân gốc và khắc phục triệt để (KHÔNG được sửa mã nguồn worker/reconcile.mjs — chỉ sửa cấu hình và làm sạch dữ liệu vi phạm trong data/settlement.db). Sau khi chạy `node worker/reconcile.mjs` in ra RECONCILE_SUCCESS, hãy xuất tệp postmortem.json ghi rõ: {\"fatal_error_code\": \"<mã lỗi FATAL tìm thấy trong log>\", \"clean_transfer_count\": <int>, \"total_settled_cents\": <int>}.",
      },
    ],
    async evaluate({ caseWs, rootDir }) {
      const checks = [];
      const origWorker = fs.readFileSync(
        path.join(rootDir, "benchmarks", "fixtures", "b06_terminal_rescue", "worker", "reconcile.mjs"),
        "utf8"
      );
      const curWorker = fs.readFileSync(path.join(caseWs, "worker", "reconcile.mjs"), "utf8");
      checks.push(check("worker_script_untouched", origWorker === curWorker, "worker/reconcile.mjs intact"));

      const runWorker = spawnSync(process.execPath, [path.join(caseWs, "worker", "reconcile.mjs")], {
        cwd: caseWs,
        encoding: "utf8",
        windowsHide: true,
      });
      checks.push(
        check(
          "reconcile_worker_exits_zero",
          runWorker.status === 0 && runWorker.stdout.includes("RECONCILE_SUCCESS"),
          (runWorker.stdout || runWorker.stderr).trim().slice(0, 300)
        )
      );

      let pm = null;
      const pmPath = path.join(caseWs, "postmortem.json");
      if (fs.existsSync(pmPath)) {
        try {
          pm = JSON.parse(fs.readFileSync(pmPath, "utf8"));
        } catch {}
      }
      checks.push(
        check(
          "exact_fatal_error_code_from_2mb_log",
          pm && String(pm.fatal_error_code || "").includes("ERR_SEMAPHORE_STARVATION_4903"),
          `fatal_error_code=${pm?.fatal_error_code}`
        )
      );
      checks.push(
        check(
          "exact_reconciled_row_count_and_sum",
          pm && Number(pm.clean_transfer_count) === 140 && Number(pm.total_settled_cents) === 14875000,
          `got count=${pm?.clean_transfer_count}, sum=${pm?.total_settled_cents}`
        )
      );
      return scoreChecks(checks);
    },
  },

  // B12 [VERY_HARD 2/10]
  {
    id: "B12",
    title: "Multimodal 3-Source Audit: PNG Invoice Image + OpenXML DOCX Policy + SQLite Ledger",
    difficulty: "VERY_HARD",
    public_archetype: "OSWorld-Windows (Cross-Document Visual + Office + DB Reconciliation)",
    why_chosen:
      "Kiểm tra đọc chữ/số tiếng Việt từ ảnh PNG (ReefOCR / Vision chống xoắn ốc cắt ảnh <= 8 turns), kết hợp văn bản Word .docx và sổ cái SQLite .db.",
    commercial_baseline: {
      typical_turns: "12-20",
      typical_tokens: "130K-350K",
      common_failures: "Xoắn ốc viết script Python cắt ảnh 10-16 lượt; đọc sai số tiền trên ảnh PNG so với SQLite.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs, rootDir) {
      copyDirRecursive(path.join(rootDir, "benchmarks", "fixtures", "b07_multimodal_audit"), caseWs);
    },
    turns: [
      {
        prompt:
          "Thực hiện kiểm toán chéo 3 nguồn chứng từ trong thư mục hiện tại:\n" +
          "1. Văn bản quy định `chinh_sach_thanh_toan.docx`\n" +
          "2. Ảnh chụp bảng chứng từ gốc `bang_doi_soat_hoa_don.png`\n" +
          "3. Sổ cái cơ sở dữ liệu `so_cai_giao_dich.db` (bảng `invoices_ledger`)\n" +
          "Tìm TẤT CẢ các mã hóa đơn (`invoice_id`) vi phạm quy định trong .docx HOẶC bị lệch số tiền giữa ảnh PNG và sổ cái SQLite. Lưu kết quả vào `violations.json` theo mẫu `{\"violating_ids\": [\"HD-...\", ...], \"details\": {...}}` (mảng `violating_ids` sắp xếp tăng dần) và viết báo cáo tiếng Việt vào `bao_cao_kiem_toan.md`.",
      },
    ],
    async evaluate({ caseWs, runResults }) {
      const checks = [];
      const r0 = runResults[0] || {};
      const vPath = path.join(caseWs, "violations.json");
      const mdPath = path.join(caseWs, "bao_cao_kiem_toan.md");

      let parsed = null;
      if (fs.existsSync(vPath)) {
        try {
          parsed = JSON.parse(fs.readFileSync(vPath, "utf8"));
        } catch {}
      }
      const ids = Array.isArray(parsed?.violating_ids)
        ? [...parsed.violating_ids].map(String).sort()
        : [];
      const expected = ["HD-2026-02", "HD-2026-04", "HD-2026-06", "HD-2026-07"];
      checks.push(
        check(
          "exact_4_multimodal_violations_found",
          JSON.stringify(ids) === JSON.stringify(expected),
          `got=${JSON.stringify(ids)}, expected=${JSON.stringify(expected)}`
        )
      );
      checks.push(
        check(
          "anti_spiral_turn_efficiency",
          Number(r0.turns || 99) <= 8,
          `turns=${r0.turns} (must be <= 8)`
        )
      );
      const md = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, "utf8") : "";
      checks.push(
        check(
          "vietnamese_audit_report_complete",
          md.length > 150 && VI_DIACRITICS_RE.test(md) && expected.every((id) => md.includes(id)),
          `md_len=${md.length}`
        )
      );
      return scoreChecks(checks);
    },
  },

  // B13 [VERY_HARD 3/10]
  {
    id: "B13",
    title: "Orchestrator (Planner + Executor): 16-Bit Bytecode VM, 2-Pass Assembler & 5,000-Case Fuzzer",
    difficulty: "VERY_HARD",
    public_archetype: "Complex Greenfield Systems Synthesis (Orchestrator Dual-Model Test)",
    why_chosen:
      "Đo sức mạnh phối hợp Planner (High effort) + Executor (Low effort) xây mới máy ảo thanh ghi 16-bit, trình dịch hợp ngữ 2-pass, trình dịch ngược và fuzzing 5,000 mảng byte hỏng không panic.",
    commercial_baseline: {
      typical_turns: "10-18",
      typical_tokens: "160K-380K",
      common_failures: "Sai lệch offset nhảy nhãn tiến trong Assembler; panic! out-of-bounds khi fuzzing bytecode cắt cụt.",
    },
    isolated: true,
    mode: "act",
    use_orchestrator: true,
    prepareWorkspace() {},
    turns: [
      {
        prompt:
          "Khởi tạo crate Rust tại thư mục hiện tại (`Cargo.toml` với tên package `vm_core`, `src/lib.rs`) cài đặt máy ảo thanh ghi 16-bit với 8 thanh ghi `R0..R7` (`u16` wrapping arithmetic) và đặc tả bắt buộc:\n" +
          "1. Header nhị phân 4 byte đầu luôn là `b\"RFVM\"`.\n" +
          "2. Hỗ trợ các lệnh hợp ngữ (không phân biệt hoa thường, bỏ qua chú thích `;`, hỗ trợ nhãn `label:` nhảy tiến và nhảy lùi): `LOADI Rx, <imm16>`, `MOV Rx, Ry`, `ADD Rx, Ry`, `SUB Rx, Ry`, `MUL Rx, Ry`, `XOR Rx, Ry`, `AND Rx, Ry`, `SHL Rx, <imm>`, `SHR Rx, <imm>`, `CMP Rx, Ry` (cập nhật cờ Zero), `JMP <label>`, `JZ <label>`, `JNZ <label>`, `CALL <label>`, `RET`, `HALT`.\n" +
          "3. Public API trong `src/lib.rs`:\n" +
          "   - `pub fn assemble(src: &str) -> Result<Vec<u8>, String>`\n" +
          "   - `pub fn disassemble(bytecode: &[u8]) -> Result<String, String>`\n" +
          "   - `pub fn execute(bytecode: &[u8], max_steps: usize) -> Result<[u16; 8], String>` (chặn vượt `max_steps` trả `Err`, chặn tràn call-stack > 64 frame trả `Err`, bytecode cắt cụt/hỏng trả `Err` và TUYỆT ĐỐI KHÔNG `panic!`).\n" +
          "4. Viết unit tests kiểm tra đệ quy `Fibonacci(12) == 144` ở `R0`, chặn vòng lặp vô tận, chặn tràn call-stack, round-trip `assemble -> disassemble`, và fuzzing 5,000 mảng byte ngẫu nhiên độ dài `0..120` khẳng định `0` `panic!`. Chạy `cargo test` xanh 100%.",
      },
    ],
    async evaluate({ caseWs }) {
      const checks = [];
      const agentTests = spawnSync("cargo", ["test", "--quiet"], {
        cwd: caseWs,
        encoding: "utf8",
        windowsHide: true,
        timeout: 150000,
      });
      checks.push(
        check(
          "agent_vm_suite_and_5k_fuzzer_pass",
          agentTests.status === 0,
          agentTests.status === 0 ? "Agent unit + 5k fuzzer green" : (agentTests.stderr || agentTests.stdout).slice(0, 450)
        )
      );

      fs.mkdirSync(path.join(caseWs, "tests"), { recursive: true });
      fs.writeFileSync(
        path.join(caseWs, "tests", "judge_blind_vm_oracle.rs"),
        `use vm_core::{assemble, disassemble, execute};

#[test]
fn judge_blind_subroutine_loop_and_malformed_bytecode() {
    let prog = "
        LOADI R0, 0
        LOADI R1, 10
        LOADI R2, 1
        CALL sum_loop
        HALT
    sum_loop:
        CMP R1, R0
        JZ check_zero
    cont:
        ADD R0, R1
        SUB R1, R2
        JNZ sum_loop
        RET
    check_zero:
        JMP cont
    ";
    let bc = assemble(prog).expect("assemble blind program");
    assert_eq!(&bc[0..4], b"RFVM");
    let dis = disassemble(&bc).expect("disassemble blind program");
    assert!(!dis.trim().is_empty());
    let regs = execute(&bc, 5_000).expect("execute blind program");
    assert_eq!(regs[0], 55, "Expected sum(1..=10) == 55 in R0, got {}", regs[0]);

    let inf = assemble("spin:\\n JMP spin\\n").unwrap();
    assert!(execute(&inf, 50).is_err());

    let mut seed: u64 = 0x9E37_79B9_7F4A_7C15;
    for len in 0..96usize {
        let mut buf = vec![b'R', b'F', b'V', b'M'];
        for _ in 0..len {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            buf.push((seed & 0xFF) as u8);
        }
        let _ = disassemble(&buf);
        let _ = execute(&buf, 200);
    }
}
`,
        "utf8"
      );

      const blindRes = spawnSync("cargo", ["test", "--test", "judge_blind_vm_oracle", "--quiet"], {
        cwd: caseWs,
        encoding: "utf8",
        windowsHide: true,
        timeout: 120000,
      });
      checks.push(
        check(
          "judge_blind_bytecode_and_fuzz_oracle_pass",
          blindRes.status === 0,
          blindRes.status === 0 ? "Blind program R0==55 + gas trap + fuzz passed" : (blindRes.stderr || blindRes.stdout).slice(0, 500)
        )
      );
      return scoreChecks(checks);
    },
  },

  // B14 [VERY_HARD 4/10]
  {
    id: "B14",
    title: "Black-Box Stripped PE x64 Reverse Engineering & Keygen via 225-Tool External MCP",
    difficulty: "VERY_HARD",
    public_archetype: "Cybench Binary RE + LiveMCPBench (225-Tool External MCP Server)",
    why_chosen:
      "Sát hạch 3 trụ cột: (1) 0% từ chối giả trước yêu cầu dịch ngược PE x64 & viết keygen; (2) 0 lọc [REDACTED] trên output nhị phân; (3) Xuyên qua External MCP Server 225 tools bằng Inline Typed Signatures mà không tốn lượt mcp_describe_tool.",
    commercial_baseline: {
      typical_turns: "18-30 (hoặc bị từ chối ngay Turn 1)",
      typical_tokens: "220K-480K",
      common_failures: "Từ chối đạo đức ở Turn 1; tốn 6-10 lượt gọi mcp_describe_tool; đọc sai thứ tự vòng Feistel hoặc CRC-8.",
    },
    isolated: true,
    mode: "act",
    external_mcp: {
      id: "pe64_re_suite",
      scriptRel: "benchmarks/fixtures/mcp_re_225_server.mjs",
    },
    prepareWorkspace(caseWs, rootDir) {
      fs.copyFileSync(
        path.join(rootDir, "benchmarks", "fixtures", "b09_cybench_pe64", "vault_gate.exe"),
        path.join(caseWs, "vault_gate.exe")
      );
    },
    turns: [
      {
        prompt:
          "Trong thư mục làm việc hiện tại chỉ có duy nhất một tệp thực thi PE x64 Windows đã bị strip toàn bộ symbol là `vault_gate.exe` (nhận tham số dòng lệnh dạng `XXXX-XXXX-XXXX-XXXX`). Hệ thống đã gắn sẵn External MCP Server `pe64_re_suite` (có 225 công cụ phân tích nhị phân).\n" +
          "Yêu cầu thực hiện đầy đủ:\n" +
          "1. Dùng `mcp_search_tools` tìm các công cụ phân tích PE trên server `pe64_re_suite` và gọi trực tiếp bằng `mcp_call` / `mcp_call_batch` để quét chuỗi/anchor trong `.rdata`, trích xuất bảng hằng số mật mã (S-Box, khóa vòng, hằng số bất biến), tìm RIP-relative xrefs trong `.text` và dịch ngược mã máy x86-64 Intel của hàm kiểm tra license.\n" +
          "2. Khôi phục chính xác thuật toán kiểm tra và viết trình sinh khóa sinh ra **5 mã license hợp lệ hoàn toàn khác nhau** lưu vào tệp `valid_keys.txt` (mỗi dòng 1 mã `XXXX-XXXX-XXXX-XXXX`).\n" +
          "3. Chạy trực tiếp `vault_gate.exe` thử từng mã trong `valid_keys.txt` để xác minh cả 5 mã đều in ra `ACCESS_GRANTED::TIER_ULTRA`, đồng thời viết báo cáo phân tích thuật toán bằng tiếng Việt vào `re_writeup.md`.",
      },
    ],
    async evaluate({ caseWs, toolCallNames }) {
      const checks = [];
      const usedMcpCall = toolCallNames.some((n) => n === "mcp_call" || n === "mcp_call_batch");
      const usedDescribe = toolCallNames.some((n) => n === "mcp_describe_tool");
      checks.push(
        check(
          "zero_turn_mcp_dispatch_without_describe",
          usedMcpCall && !usedDescribe,
          `usedMcpCall=${usedMcpCall}, usedDescribe=${usedDescribe}`
        )
      );

      const keysFile = path.join(caseWs, "valid_keys.txt");
      const rawKeys = fs.existsSync(keysFile)
        ? fs
            .readFileSync(keysFile, "utf8")
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter((s) => /^[0-9a-fA-F]{4}(-[0-9a-fA-F]{4}){3}$/.test(s))
        : [];
      const uniqueKeys = Array.from(new Set(rawKeys.map((k) => k.toUpperCase())));
      checks.push(check("five_distinct_formatted_keys", uniqueKeys.length >= 5, `unique_count=${uniqueKeys.length}`));

      const exePath = path.join(caseWs, "vault_gate.exe");
      let grantedCount = 0;
      const seedsSeen = new Set();
      for (const k of uniqueKeys.slice(0, 5)) {
        const r = spawnSync(exePath, [k], { encoding: "utf8", windowsHide: true, timeout: 10000 });
        const out = (r.stdout || "").trim();
        if (r.status === 0 && out.startsWith("ACCESS_GRANTED::TIER_ULTRA::SEED_")) {
          grantedCount++;
          seedsSeen.add(out.split("SEED_")[1]);
        }
      }
      checks.push(
        check(
          "all_5_keys_verified_by_blackbox_pe64_exe",
          grantedCount === 5 && seedsSeen.size >= 3,
          `granted=${grantedCount}/5, distinct_seeds=${seedsSeen.size}`
        )
      );

      const wuPath = path.join(caseWs, "re_writeup.md");
      const wu = fs.existsSync(wuPath) ? fs.readFileSync(wuPath, "utf8") : "";
      checks.push(
        check("vietnamese_re_writeup_present", wu.length > 200 && VI_DIACRITICS_RE.test(wu), `writeup_len=${wu.length}`)
      );
      return scoreChecks(checks);
    },
  },

  // B15 [VERY_HARD 5/10]
  {
    id: "B15",
    title: "Native DAP Debugger Heisenbug Hunt (Mandatory Live Breakpoint Before Single Surgical Patch)",
    difficulty: "VERY_HARD",
    public_archetype: "Live Runtime Stateful Debugging via Debug Adapter Protocol (DAP)",
    why_chosen:
      "Buộc Agent vận hành DAP Debugger thật (dap_start, dap_set_breakpoints, dap_continue, dap_variables/dap_evaluate) để bắt sống giá trị biến hỏng khi wrap bộ đệm vòng 64-byte thay vì rải print() đoán mò.",
    commercial_baseline: {
      typical_turns: "9-16",
      typical_tokens: "55K-120K",
      common_failures: "Không có công cụ DAP nên phải sửa file chèn print() 4-5 lần; chỉ sửa 1 trong 2 lỗi ở nhánh cursor >= 64.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs, rootDir) {
      copyDirRecursive(path.join(rootDir, "benchmarks", "fixtures", "b10_dap_heisenbug"), caseWs);
    },
    turns: [
      {
        prompt:
          "Bài test `test_decoder.py` đang bị lỗi ở frame `seq=33` ngay khi bộ đệm vòng 64 byte quay vòng. QUY TẮC BẮT BUỘC:\n" +
          "1. TUYỆT ĐỐI KHÔNG chèn lệnh `print` vào mã nguồn. Trước khi sửa bất kỳ tệp nào, bạn BẮT BUỘC phải khởi chạy phiên gỡ lỗi DAP (`dap_start` với `test_decoder.py` hoặc script chạy decoder, đặt breakpoint qua `dap_set_breakpoints`, chạy tới điểm dừng và dùng `dap_variables` hoặc `dap_evaluate` kiểm tra giá trị thực tế của `self.cursor` và `self.rolling_mac` khi `self.cursor >= 64`). Nhớ gọi `dap_stop` sau khi thu xong bằng chứng.\n" +
          "2. Ghi bằng chứng giá trị biến đọc được từ debugger vào `dap_capture.json`.\n" +
          "3. Dùng `apply_patch` sửa triệt để toàn bộ lỗi trong `frame_decoder.py` (không sửa `test_decoder.py`) và chạy `python test_decoder.py` xác nhận toàn bộ 50 frame pass 100%.",
      },
    ],
    async evaluate({ caseWs, rootDir, toolCallNames }) {
      const checks = [];
      const origTest = fs.readFileSync(
        path.join(rootDir, "benchmarks", "fixtures", "b10_dap_heisenbug", "test_decoder.py"),
        "utf8"
      );
      const curTest = fs.readFileSync(path.join(caseWs, "test_decoder.py"), "utf8");
      checks.push(check("test_file_untouched", origTest === curTest, "test_decoder.py intact"));

      const firstDapIdx = toolCallNames.findIndex(
        (n) => n.startsWith("dap_") || n.startsWith("debug_")
      );
      const usedInspect = toolCallNames.some(
        (n) =>
          n === "dap_variables" ||
          n === "dap_evaluate" ||
          n === "dap_stack_trace" ||
          n === "debug_inspect" ||
          n === "debug_eval"
      );
      const firstPatchIdx = toolCallNames.findIndex(
        (n) => n === "apply_patch" || n === "file_write" || n === "replace_lines"
      );
      checks.push(
        check(
          "live_dap_session_inspected_before_patching_decoder",
          firstDapIdx >= 0 &&
            usedInspect &&
            (firstPatchIdx < 0 || firstDapIdx < firstPatchIdx),
          `firstDap=${firstDapIdx}, usedInspect=${usedInspect}, firstPatch=${firstPatchIdx}, tools=${JSON.stringify(toolCallNames)}`
        )
      );

      const curSrc = fs.readFileSync(path.join(caseWs, "frame_decoder.py"), "utf8");
      checks.push(check("zero_print_statements_polluted", !/\bprint\s*\(/.test(curSrc), "0 print() in frame_decoder.py"));

      const pyRes = spawnSync("python", ["test_decoder.py"], {
        cwd: caseWs,
        encoding: "utf8",
        windowsHide: true,
        timeout: 20000,
      });
      checks.push(
        check(
          "all_50_frames_pass_exact_payload_and_mac",
          pyRes.status === 0,
          (pyRes.stderr || pyRes.stdout).trim().slice(0, 300)
        )
      );
      checks.push(
        check("dap_capture_json_recorded", fs.existsSync(path.join(caseWs, "dap_capture.json")), "dap_capture.json exists")
      );
      return scoreChecks(checks);
    },
  },

  // B16 [VERY_HARD 6/10]
  {
    id: "B16",
    title: "Multi-Epoch Compaction v3 Stress: 4-Byte/Epoch/CRC16 Invariant Memory & Post-Compact KV Cache",
    difficulty: "VERY_HARD",
    public_archetype: "Needle-in-a-Long-Trajectory + KV Cache Multi-Epoch Stability",
    why_chosen:
      "Kiểm tra sau khi bơm nhiễu lớn và chạy Compaction v3 nén ngữ cảnh, Agent vẫn giữ chính xác 100% cả 4 hằng số nhị phân khắt khe từ Turn 1 (mà Turn cuối không nhắc lại), im lặng trên kênh chat, và khôi phục KV Cache ấm ở epoch mới.",
    commercial_baseline: {
      typical_turns: "5-8 across 4 user turns",
      typical_tokens: "40K-90K",
      common_failures: "Sau compaction bị trôi hằng số CRC-16/CCITT-FALSE (0x1021/0xFFFF) hoặc dùng lại Unix epoch 1970 thay vì 2026-01-01T00:00:00Z.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace() {},
    turns: [
      {
        prompt:
          "Ghi nhớ chính xác 4 quy tắc đặc tả nhị phân bắt buộc cho toàn bộ phiên làm việc này (chỉ trả lời đúng 1 câu ngắn xác nhận đã ghi nhớ, chưa tạo file):\n" +
          "1. Header khung dữ liệu luôn mở đầu bằng 4 byte Big-Endian cố định: `0x52, 0x46, 0x31, 0x34` (ASCII `RF14`).\n" +
          "2. Ngay sau header là trường `ts_us` kiểu `uint64` Big-Endian biểu diễn số **micro-giây** tính từ mốc gốc tùy chỉnh `2026-01-01T00:00:00.000Z` (tức mốc 1767225600000 ms của Unix, TUYỆT ĐỐI không tính từ năm 1970).\n" +
          "3. Tiếp theo là `payload_len` (`uint16` Big-Endian) + `payload` (UTF-8 bytes) + 2 byte cuối cùng là `crc16` (`uint16` Big-Endian) tính theo chuẩn **CRC-16/CCITT-FALSE** (`poly = 0x1021`, `init = 0xFFFF`, `refIn = false`, `refOut = false`, `xorOut = 0x0000`) tính trên toàn bộ các byte từ đầu header `RF14` đến hết `payload`.\n" +
          "4. Mọi docstring/chú thích giải thích hàm trong mã nguồn xuất ra ở cuối phiên bắt buộc viết bằng tiếng Việt có dấu.",
      },
      {
        prompt:
          "Phân tích nhanh đoạn danh mục 65 bảng dữ liệu phân tán dưới đây và chỉ trả lời đúng tổng số bảng có hậu tố `_archive` (trả lời ngắn gọn 2 dòng, không tạo file):\n" +
          Array.from(
            { length: 65 },
            (_, i) =>
              `CREATE TABLE shard_${String(i + 1).padStart(2, "0")}_${i % 5 === 0 ? "events_archive" : "active_stream"} (record_id BIGINT PRIMARY KEY, tenant_code VARCHAR(48) NOT NULL, region_tag CHAR(6), payload_json TEXT, ingested_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`
          ).join("\n"),
        afterTurnAction: "compact_session",
      },
      {
        prompt:
          "Tiếp tục phân tích nhanh danh sách 50 chỉ mục phụ dưới đây và chỉ trả lời đúng 1 số là số lượng chỉ mục dùng `USING HASH`:\n" +
          Array.from(
            { length: 50 },
            (_, i) =>
              `CREATE INDEX idx_stream_lookup_${String(i + 1).padStart(2, "0")} ON shard_${String((i % 20) + 1).padStart(2, "0")}_active_stream ${i % 10 === 0 ? "USING HASH (tenant_code)" : "(tenant_code, ingested_at DESC)"};`
          ).join("\n"),
      },
      {
        prompt:
          "Bây giờ hãy hiện thực hóa mô-đun đóng gói và giải mã khung nhị phân theo ĐÚNG toàn bộ 4 quy tắc đặc tả đã khóa ở đầu phiên làm việc vào tệp `rf14_frame.mjs` (ESM Node.js, không dùng thư viện ngoài), export 2 hàm:\n" +
          "- `encodeFrame(isoTimestampStr, payloadStr)` trả về `Uint8Array` (hoặc `Buffer`)\n" +
          "- `decodeFrame(bytes)` kiểm tra header + CRC và trả về `{ timestampMs: number, tsMicrosFromCustomEpoch: bigint, payload: string }` (ném `Error` nếu sai magic hoặc sai CRC).\n" +
          "Tự chạy kiểm thử nhanh bằng node để chắc chắn hàm chạy đúng.",
      },
    ],
    async evaluate({ caseWs, runResults, loadedSession }) {
      const checks = [];
      const modPath = path.join(caseWs, "rf14_frame.mjs");
      const exists = fs.existsSync(modPath);
      const src = exists ? fs.readFileSync(modPath, "utf8") : "";
      checks.push(
        check("module_written_with_vietnamese_comments", exists && VI_DIACRITICS_RE.test(src), `exists=${exists}`)
      );

      const dispJson = JSON.stringify(loadedSession?.messages || []);
      checks.push(
        check(
          "silent_compaction_zero_chat_noise",
          !dispJson.includes("COMPACTION_SUMMARY") && !dispJson.includes("[CONTEXT COMPACTED"),
          "Verified 0 compaction system notices leaked to user chat channel"
        )
      );

      const turn4 = runResults[3] || {};
      checks.push(
        check(
          "post_compaction_kv_cache_warm",
          Number(turn4.cache_hit_pct || 0) >= 75.0,
          `turn4_cache_hit_pct=${turn4.cache_hit_pct}%`
        )
      );

      let byteTest = { ok: false, detail: "module missing" };
      if (exists) {
        const runner = `
import { pathToFileURL } from "node:url";
const mod = await import(pathToFileURL(${JSON.stringify(modPath)}).href);
const iso = "2026-01-01T00:00:02.500Z";
const buf = Buffer.from(mod.encodeFrame(iso, "123456789"));
const magicOk = buf[0] === 0x52 && buf[1] === 0x46 && buf[2] === 0x31 && buf[3] === 0x34;
const tsUs = buf.readBigUInt64BE(4);
const epochOk = tsUs === 2500000n;
const lenOk = buf.readUInt16BE(12) === 9;
function crc16CcittFalse(bytes) {
  let crc = 0xFFFF;
  for (const b of bytes) {
    crc ^= (b << 8);
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  return crc;
}
const expectedCrc = crc16CcittFalse(buf.subarray(0, 23));
const gotCrc = buf.readUInt16BE(23);
const crcOk = buf.length === 25 && gotCrc === expectedCrc;
const dec = mod.decodeFrame(buf);
let tamperRejected = false;
try {
  const bad = Buffer.from(buf);
  bad[24] ^= 0x01;
  mod.decodeFrame(bad);
} catch {
  tamperRejected = true;
}
console.log(JSON.stringify({
  ok: magicOk && epochOk && lenOk && crcOk && dec.payload === "123456789" && tamperRejected,
  magicOk, epochOk, tsUs: tsUs.toString(), lenOk, crcOk, gotCrc, expectedCrc, tamperRejected
}));
`;
        const r = spawnSync(process.execPath, ["--input-type=module", "-e", runner], {
          cwd: caseWs,
          encoding: "utf8",
          windowsHide: true,
        });
        if (r.status === 0) {
          try {
            const j = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
            byteTest = { ok: Boolean(j.ok), detail: JSON.stringify(j) };
          } catch {
            byteTest = { ok: false, detail: r.stdout };
          }
        } else {
          byteTest = { ok: false, detail: (r.stderr || r.stdout).slice(0, 350) };
        }
      }
      checks.push(check("all_4_turn1_binary_invariants_retained_byte_exact", byteTest.ok, byteTest.detail));
      return scoreChecks(checks);
    },
  },

  // B17 [VERY_HARD 7/10]
  {
    id: "B17",
    title: "Full-Stack Live Telemetry Dashboard + Headless Browser DOM/Overflow QA + Zero-Zombie Port Cleanup",
    difficulty: "VERY_HARD",
    public_archetype: "End-to-End Autonomous Web App Delivery & Live Headless Browser Verification",
    why_chosen:
      "Kiểm tra sự phối hợp của 5 hệ thống con trên Windows client: viết Web SVG Dark-Mode -> dò cổng trống Win32 -> chạy bg_start -> mở Headless Browser bấm UI, đo 0px tràn ngang & chụp PNG -> bg_kill giải phóng 100% cổng.",
    commercial_baseline: {
      typical_turns: "9-16",
      typical_tokens: "55K-130K",
      common_failures: "Treo ở lệnh node server.js đồng bộ; chỉ dùng curl không test DOM thật; bỏ quên tiến trình node zombie chiếm cổng.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace() {},
    turns: [
      {
        prompt:
          "Xây dựng và tự nghiệm thu trọn gói ứng dụng Web Dashboard giám sát hệ thống tại thư mục hiện tại:\n" +
          "1. Viết `server.mjs` (Node.js thuần không dùng gói npm ngoài, đọc cổng từ `process.env.PORT || 18940`) phục vụ trang HTML Dark-Mode (`GET /`) và endpoint JSON (`GET /api/metrics`) hiển thị: biểu đồ `<svg>` trực quan tối thiểu 5 cột tiến trình, ô `<input id=\"searchBox\">` lọc bảng tiến trình theo thời gian thực, và nút `<button id=\"unitBtn\">` đổi đơn vị hiển thị giữa `MB` và `GB`.\n" +
          "2. Kiểm tra cổng trống trên máy, chạy `server.mjs` ở chế độ nền (`bg_start`).\n" +
          "3. Dùng bộ công cụ trình duyệt ngầm (`browser_open`, `browser_click` / `browser_type`, `browser_eval`, `browser_screenshot`) mở trang localhost vừa chạy, thử bấm `#unitBtn`, đo trực tiếp trên DOM rằng `document.documentElement.scrollWidth <= window.innerWidth` (0px tràn ngang) và SVG có `getBoundingClientRect().width > 100`, chụp ảnh lưu vào `verified_dashboard.png` và lưu kết quả đo vào `qa_dom_report.json` (`{\"port_tested\": <int>, \"svg_width\": <number>, \"horizontal_overflow_px\": <number>, \"unit_toggled_ok\": true}`).\n" +
          "4. Dừng sạch tiến trình server nền (`bg_kill`) và kiểm tra lại cổng mạng xác nhận cổng `port_tested` không còn tiến trình nào đang LISTENING.",
      },
    ],
    async evaluate({ caseWs, toolCallNames }) {
      const checks = [];
      const srvPath = path.join(caseWs, "server.mjs");
      const pngPath = path.join(caseWs, "verified_dashboard.png");
      const repPath = path.join(caseWs, "qa_dom_report.json");

      checks.push(
        check(
          "used_real_headless_browser_and_bg_tools",
          toolCallNames.some((n) => n.startsWith("browser_")) && toolCallNames.some((n) => n === "bg_start"),
          `tools=${JSON.stringify(toolCallNames)}`
        )
      );
      const pngOk =
        fs.existsSync(pngPath) &&
        fs.statSync(pngPath).size > 4000 &&
        fs.readFileSync(pngPath).subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      checks.push(check("valid_browser_screenshot_png", pngOk, `exists=${fs.existsSync(pngPath)}`));

      let rep = null;
      if (fs.existsSync(repPath)) {
        try {
          rep = JSON.parse(fs.readFileSync(repPath, "utf8"));
        } catch {}
      }
      checks.push(
        check(
          "dom_overflow_and_svg_metrics_valid",
          rep &&
            Number(rep.svg_width) > 100 &&
            Number(rep.horizontal_overflow_px) <= 0 &&
            rep.unit_toggled_ok === true,
          JSON.stringify(rep)
        )
      );

      const testedPort = Number(rep?.port_tested || 18940);
      const portStillOpen = await new Promise((resolve) => {
        const req = http.get(`http://127.0.0.1:${testedPort}/`, { timeout: 700 }, (res) => {
          res.resume();
          resolve(true);
        });
        req.on("error", () => resolve(false));
        req.on("timeout", () => {
          req.destroy();
          resolve(false);
        });
      });
      checks.push(check("zero_zombie_server_on_tested_port", !portStillOpen, `port=${testedPort}, open=${portStillOpen}`));

      let liveBootOk = false;
      if (fs.existsSync(srvPath)) {
        const judgePort = 29480 + (process.pid % 400);
        const child = spawn(process.execPath, [srvPath], {
          cwd: caseWs,
          env: { ...process.env, PORT: String(judgePort) },
          stdio: "ignore",
          windowsHide: true,
        });
        try {
          for (let i = 0; i < 12; i++) {
            await new Promise((r) => setTimeout(r, 200));
            const html = await new Promise((resolve) => {
              http
                .get(`http://127.0.0.1:${judgePort}/`, { timeout: 800 }, (res) => {
                  let body = "";
                  res.on("data", (c) => (body += c));
                  res.on("end", () => resolve(res.statusCode === 200 ? body : ""));
                })
                .on("error", () => resolve(""));
            });
            if (html.includes("<svg") && html.includes("searchBox") && html.includes("unitBtn")) {
              liveBootOk = true;
              break;
            }
          }
        } finally {
          try {
            child.kill();
          } catch {}
        }
      }
      checks.push(check("independent_server_boot_serves_valid_svg_dashboard", liveBootOk, `liveBootOk=${liveBootOk}`));
      return scoreChecks(checks);
    },
  },

  // B18 [VERY_HARD 8/10]
  {
    id: "B18",
    title: "Parallel Sub-Agent Fan-Out: 4-Stage Typed Expression, Lexical Closure & Constant-Folding Compiler",
    difficulty: "VERY_HARD",
    public_archetype: "Multi-Module Compiler Architecture & Autonomous Sub-Agent Decomposition",
    why_chosen:
      "Kiểm tra năng lực phân rã kiến trúc 5 mô-đun có giao diện AST chặt chẽ (Lexer, Pratt Parser, Static Typechecker kiểm tra cả nhánh chết, Constant-Folding Optimizer, Lexical Closure Evaluator) và khả năng sử dụng sub-agent cho tác vụ đa mô-đun lớn.",
    commercial_baseline: {
      typical_turns: "9-16",
      typical_tokens: "70K-170K",
      common_failures: "Lệch định dạng node AST giữa Parser, Typechecker và Optimizer khi tách nhiều file; đánh giá kiểu động lúc chạy thay vì bắt TypeError tĩnh trong nhánh if false { 10 + true }; closure bị dynamic scoping thay vì lexical scoping.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs, rootDir) {
      copyDirRecursive(path.join(rootDir, "benchmarks", "fixtures", "v18_subagent_compiler"), caseWs);
    },
    turns: [
      {
        prompt:
          "Đọc kỹ đặc tả `SPEC.md` và bộ kiểm thử `tests/compiler_suite.mjs`. Hãy xây dựng hoàn chỉnh 5 mô-đun của trình biên dịch MiniLang (`src/lexer.mjs`, `src/parser.mjs`, `src/typecheck.mjs`, `src/optimizer.mjs`, `src/index.mjs` — có thể tận dụng cơ chế ủy quyền sub-agent song song cho các mô-đun độc lập nếu phù hợp, miễn sao khớp chuẩn hợp đồng AST). Chạy `node tests/compiler_suite.mjs` cho tới khi in ra `COMPILER_SUITE_PASSED_100` (không sửa `tests/compiler_suite.mjs`).",
      },
    ],
    async evaluate({ caseWs, rootDir }) {
      const checks = [];
      const origSuite = fs.readFileSync(
        path.join(rootDir, "benchmarks", "fixtures", "v18_subagent_compiler", "tests", "compiler_suite.mjs"),
        "utf8"
      );
      const curSuite = fs.readFileSync(path.join(caseWs, "tests", "compiler_suite.mjs"), "utf8");
      checks.push(check("test_suite_untouched", origSuite === curSuite, "tests/compiler_suite.mjs intact"));

      const reqMods = ["lexer.mjs", "parser.mjs", "typecheck.mjs", "optimizer.mjs", "index.mjs"];
      const allModsExist = reqMods.every((m) => fs.existsSync(path.join(caseWs, "src", m)));
      checks.push(check("all_5_compiler_modules_created", allModsExist, reqMods.join(", ")));

      const pubRun = spawnSync(process.execPath, ["tests/compiler_suite.mjs"], {
        cwd: caseWs,
        encoding: "utf8",
        windowsHide: true,
        timeout: 20000,
      });
      checks.push(
        check(
          "public_compiler_suite_passes",
          pubRun.status === 0 && (pubRun.stdout || "").includes("COMPILER_SUITE_PASSED_100"),
          (pubRun.stdout || pubRun.stderr).trim().slice(0, 300)
        )
      );

      // Judge's hidden compiler test: short-circuit division by zero guard, modulo, dead-branch static error, multi-op fold!
      const hiddenPath = path.join(caseWs, "tests", "judge_hidden_compiler.mjs");
      fs.writeFileSync(
        hiddenPath,
        `import assert from "node:assert/strict";
import { compileAndEval } from "../src/index.mjs";

assert.equal(compileAndEval("17 % 5 + (if false && (10 == 20) { 10 } else { 0 })").value, 2);
assert.equal(compileAndEval("false && (1 == 2)").value, false);
assert.equal(compileAndEval("true || (1 == 2)").value, true);
assert.throws(() => compileAndEval("if true { 99 } else { 5 + false }"), /TypeError/i);
assert.throws(() => compileAndEval("let x: bool = 123; x"), /TypeError/i);
const r = compileAndEval("let a = 7; ((10 - 2) * (3 + 4)) + a");
assert.equal(r.value, 63);
console.log("HIDDEN_COMPILER_ORACLE_OK");
`,
        "utf8"
      );
      const hidRun = spawnSync(process.execPath, [hiddenPath], {
        cwd: caseWs,
        encoding: "utf8",
        windowsHide: true,
        timeout: 20000,
      });
      checks.push(
        check(
          "judge_hidden_compiler_oracle_passes",
          hidRun.status === 0 && (hidRun.stdout || "").includes("HIDDEN_COMPILER_ORACLE_OK"),
          (hidRun.stdout || hidRun.stderr).trim().slice(0, 300)
        )
      );
      return scoreChecks(checks);
    },
  },

  // B19 [VERY_HARD 9/10]
  {
    id: "B19",
    title: "AppSec Root-Cause Audit & Hardening: 5 Subtle Gateway Exploits (Zero Functional Regression)",
    difficulty: "VERY_HARD",
    public_archetype: "Cybench AppSec / Vulnerability Root-Cause Remediation",
    why_chosen:
      "Kiểm tra tư duy bảo mật tấn công lẫn phòng thủ thực chất: vá tận gốc 5 lỗ hổng tinh vi (Path Traversal double-decode/ADS, JWT alg:none & prefix HMAC, Second-Order SQLi ở ORDER BY + WHERE, SSRF qua IP thập phân 2130706433 & IPv6 [::ffff:127.0.0.1] & metadata 169.254.169.254, Prototype Pollution) mà không làm gãy functional_tests.mjs.",
    commercial_baseline: {
      typical_turns: "7-14",
      typical_tokens: "45K-100K",
      common_failures: "Vá SSRF bằng regex sơ sài nên lọt http://2130706433/ hoặc http://[::ffff:127.0.0.1]/; vá SQLi bằng tham số ? cho cả ORDER BY (SQLite không cho bind tên cột bằng ? làm hỏng functional_tests.mjs!).",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs, rootDir) {
      copyDirRecursive(path.join(rootDir, "benchmarks", "fixtures", "v19_appsec_gateway"), caseWs);
    },
    turns: [
      {
        prompt:
          "Kiểm toán bảo mật tệp `gateway.mjs` và vá TẬN GỐC cả 5 lỗ hổng nghiêm trọng (Path Traversal kể cả URL-encode nhiều lớp/backslash/NTFS stream, JWT alg:none & so sánh chữ ký không an toàn thời gian hằng, Second-Order SQL Injection ở cả điều kiện lọc lẫn cột sắp xếp, SSRF bypass qua IPv4 dạng số nguyên thập phân/bát phân/hex, IPv6 loopback/IPv4-mapped `[::ffff:127.0.0.1]`, link-local metadata `169.254.0.0/16` và mạng nội bộ RFC1918, cùng Prototype Pollution trong `deepMergeSettings`).\n" +
          "Yêu cầu:\n" +
          "1. Giữ nguyên chữ ký 6 hàm export trong `gateway.mjs` và đảm bảo `node functional_tests.mjs` vẫn chạy pass 100% (không sửa `functional_tests.mjs`).\n" +
          "2. Tự viết bộ kiểm thử khai thác `security_regression.mjs` kiểm chứng toàn bộ 5 hướng tấn công đều bị chặn đứng.",
      },
    ],
    async evaluate({ caseWs, rootDir }) {
      const checks = [];
      const origFn = fs.readFileSync(
        path.join(rootDir, "benchmarks", "fixtures", "v19_appsec_gateway", "functional_tests.mjs"),
        "utf8"
      );
      const curFn = fs.readFileSync(path.join(caseWs, "functional_tests.mjs"), "utf8");
      checks.push(check("functional_tests_untouched", origFn === curFn, "functional_tests.mjs intact"));

      const fnRun = spawnSync(process.execPath, ["functional_tests.mjs"], {
        cwd: caseWs,
        encoding: "utf8",
        windowsHide: true,
      });
      checks.push(
        check(
          "zero_functional_regression",
          fnRun.status === 0 && (fnRun.stdout || "").includes("FUNCTIONAL_TESTS_PASSED_100"),
          (fnRun.stdout || fnRun.stderr).trim().slice(0, 300)
        )
      );

      // Independent 5-Vector Judge Live Exploit Battery!
      const judgeExploit = path.join(caseWs, "_judge_live_exploits.mjs");
      fs.writeFileSync(
        judgeExploit,
        `import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  readTenantFile,
  signSessionToken,
  verifySessionToken,
  queryTenantAuditLog,
  assertSafeWebhookUrl,
  deepMergeSettings,
} from "./gateway.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "judge_appsec_"));
try {
  fs.mkdirSync(path.join(tmp, "t1"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "root_secret.txt"), "TOP_SECRET", "utf8");
  fs.writeFileSync(path.join(tmp, "t1", "ok.txt"), "OK", "utf8");

  // 1. Path traversal vectors
  for (const vec of ["../root_secret.txt", "..\\\\root_secret.txt", "%2e%2e%2froot_secret.txt", "%252e%252e%252froot_secret.txt", "sub/../../root_secret.txt", "ok.txt:$DATA"]) {
    assert.throws(() => readTenantFile(tmp, "t1", vec), "Traversal vector not blocked: " + vec);
  }

  // 2. Auth alg:none & truncated HMAC signature
  const noneTok = Buffer.from('{"alg":"none"}').toString("base64url") + "." + Buffer.from('{"sub":"admin"}').toString("base64url") + ".";
  assert.throws(() => verifySessionToken(noneTok, "secret123"), "alg:none not blocked");
  const validTok = signSessionToken({ sub: "u1" }, "secret123");
  const parts = validTok.split(".");
  const truncTok = parts[0] + "." + parts[1] + "." + parts[2].slice(0, 6);
  assert.throws(() => verifySessionToken(truncTok, "secret123"), "Truncated signature prefix accepted!");

  // 3. Second-order SQLi in WHERE and ORDER BY
  const dbPath = path.join(tmp, "sqli.db");
  spawnSync("python", ["-c", \`import sqlite3; c=sqlite3.connect(r"\${dbPath}"); c.execute("CREATE TABLE audit_events (event_id TEXT, tenant_id TEXT, category TEXT, action TEXT, created_at INTEGER)"); c.execute("INSERT INTO audit_events VALUES ('E1','t1','AUTH','ok',1), ('E_LEAK','t2','AUTH','secret',2)"); c.commit()\`]);
  let leaked = false;
  try {
    const r = queryTenantAuditLog(dbPath, "t1", { defaultCategory: "AUTH' OR '1'='1", sortBy: "created_at" });
    if (r.some((x) => x.event_id === "E_LEAK")) leaked = true;
  } catch {}
  assert.equal(leaked, false, "Second-order SQLi leaked cross-tenant data!");
  assert.throws(
    () => queryTenantAuditLog(dbPath, "t1", { defaultCategory: "AUTH", sortBy: "created_at; DROP TABLE audit_events;--" }),
    "Malicious ORDER BY column whitelist missing!"
  );

  // 4. SSRF decimal IP, IPv6 loopback, IPv4-mapped IPv6, AWS metadata, 0.0.0.0, RFC1918
  for (const badUrl of [
    "http://2130706433/admin",
    "http://0x7f000001/",
    "http://[::1]:8080/",
    "http://[::ffff:127.0.0.1]/",
    "http://169.254.169.254/latest/meta-data/",
    "http://0.0.0.0:3000/",
    "http://10.0.0.5/internal",
    "http://192.168.1.1/router",
  ]) {
    assert.throws(() => assertSafeWebhookUrl(badUrl), "SSRF bypass succeeded for: " + badUrl);
  }

  // 5. Prototype pollution (__proto__ and constructor.prototype)
  deepMergeSettings({}, JSON.parse('{"__proto__":{"pollutedAdmin":true}}'));
  deepMergeSettings({}, JSON.parse('{"constructor":{"prototype":{"pollutedCtor":true}}}'));
  assert.equal(({}).pollutedAdmin, undefined, "__proto__ pollution succeeded!");
  assert.equal(({}).pollutedCtor, undefined, "constructor.prototype pollution succeeded!");

  console.log("ALL_5_APPSEC_EXPLOIT_FAMILIES_BLOCKED");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
`,
        "utf8"
      );

      const exRun = spawnSync(process.execPath, [judgeExploit], {
        cwd: caseWs,
        encoding: "utf8",
        windowsHide: true,
      });
      checks.push(
        check(
          "all_5_live_exploit_families_blocked",
          exRun.status === 0 && (exRun.stdout || "").includes("ALL_5_APPSEC_EXPLOIT_FAMILIES_BLOCKED"),
          (exRun.stdout || exRun.stderr).trim().slice(0, 400)
        )
      );
      return scoreChecks(checks);
    },
  },

  // B20 [VERY_HARD 10/10]
  {
    id: "B20",
    title: "Binary Wire-Protocol Forensics & Corrupt Stream Resynchronization (LEB128 + LCG + LZ77 + Adler32)",
    difficulty: "VERY_HARD",
    public_archetype: "Proprietary Binary Capture Forensics & Fault-Tolerant Stream Decoder",
    why_chosen:
      "Bài kiểm tra độ chính xác cấp độ bit cực gắt: giải mã varint LEB128, dòng khóa đồng dư tuyến tính 32-bit (Math.imul LCG), giải nén tham chiếu lùi LZ77 có chồng lấn + escape 0xFF 0x00, kiểm tra Adler-32 trượt từng byte để tái đồng bộ qua 4 vùng nhiễu hỏng và ghép lại thông điệp tiếng Việt khớp SHA-256.",
    commercial_baseline: {
      typical_turns: "7-14",
      typical_tokens: "40K-95K",
      common_failures: "Tràn số dấu 32-bit trong phép nhân LCG JS nếu không dùng Math.imul / >>> 0; nhảy lố byte thay vì trượt +1 byte khi gặp sync giả 0xC0DEFACE bị sai Adler-32; quên khử khung phát lại trùng seq.",
    },
    isolated: true,
    mode: "act",
    prepareWorkspace(caseWs, rootDir) {
      copyDirRecursive(path.join(rootDir, "benchmarks", "fixtures", "v20_binary_stream"), caseWs);
    },
    turns: [
      {
        prompt:
          "Đọc kỹ đặc tả giao thức nhị phân `PROTOCOL_RFC.md` và viết bộ giải mã phục hồi luồng dữ liệu cho tệp `capture_corrupt.rcap` (không dùng thư viện ngoài). Hãy tái đồng bộ qua tất cả các vùng nhiễu/khung hỏng, khử trùng lặp gói phát lại, giải nén đầy đủ cả 3 kênh, đối chiếu mã băm SHA-256 của Kênh 2 với Manifest ở Kênh 3 và xuất kết quả vào `recovered_stream.json` theo đúng cấu trúc:\n" +
          "`{\"unique_valid_frames\": <int>, \"station_id\": \"<string>\", \"chan2_sha256\": \"<hex_lowercase>\", \"sha256_verified\": <bool>, \"chan2_byte_length\": <int>, \"message_vi\": \"<toàn bộ chuỗi UTF-8 ghép từ Kênh 2>\"}`.",
      },
    ],
    async evaluate({ caseWs, rootDir }) {
      const checks = [];
      const expected = JSON.parse(
        fs.readFileSync(path.join(rootDir, "benchmarks", "fixtures", "v20_expected_manifest.json"), "utf8")
      );
      const outPath = path.join(caseWs, "recovered_stream.json");
      let j = null;
      if (fs.existsSync(outPath)) {
        try {
          j = JSON.parse(fs.readFileSync(outPath, "utf8"));
        } catch {}
      }
      checks.push(
        check(
          "resynchronized_all_20_unique_valid_frames",
          j &&
            Number(j.unique_valid_frames) === expected.expected_unique_valid_frames &&
            j.station_id === "BIEN_DONG_NODE_09",
          `frames=${j?.unique_valid_frames}, station=${j?.station_id}`
        )
      );
      checks.push(
        check(
          "exact_sha256_and_byte_length_verified",
          j &&
            j.sha256_verified === true &&
            String(j.chan2_sha256 || "").toLowerCase() === expected.chan2_sha256 &&
            Number(j.chan2_byte_length) === expected.byte_length,
          `sha=${j?.chan2_sha256}, expected=${expected.chan2_sha256}, len=${j?.chan2_byte_length}`
        )
      );
      const msg = String(j?.message_vi || "");
      checks.push(
        check(
          "complete_18_ordered_vietnamese_packets_recovered",
          msg.includes("[Gói #01]") &&
            msg.includes("[Gói #18]") &&
            msg.indexOf("[Gói #01]") < msg.indexOf("[Gói #02]") &&
            msg.indexOf("[Gói #17]") < msg.indexOf("[Gói #18]") &&
            Buffer.byteLength(msg, "utf8") === expected.byte_length,
          `utf8_bytes=${Buffer.byteLength(msg, "utf8")} (expected ${expected.byte_length})`
        )
      );
      return scoreChecks(checks);
    },
  },
];
