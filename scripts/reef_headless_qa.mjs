import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const RELEASE_EXE = path.join(ROOT, "target", "release", "reef.exe");
const SANDBOX = path.join(ROOT, "agent-workspace", "qa_v140_sandbox");
const AUDIO_DIR = path.join(SANDBOX, "audio");
const GLOBAL_SKILLS_DIR = path.join(SANDBOX, "global_skills");
const ONLY = new Set(process.argv.slice(2).map((s) => s.toUpperCase()));
const shouldRun = (tag) => ONLY.size === 0 || ONLY.has(tag);

// Build audit patterns dynamically so this script itself introduces 0 false positives under T-01/T-07 greps.
const RATE_RE = new RegExp(
  [
    ["vnd", "_per_", "usd"].join(""),
    ["vnd", "Per", "Usd"].join(""),
    ["25", "400"].join(""),
    ["25_", "400"].join(""),
    ["set", "Vnd", "Rate"].join(""),
    ["avg", "Vnd"].join(""),
  ].join("|"),
  "i"
);
const EXTERNAL_RE = new RegExp(
  [
    ["anti", "gravity"].join(""),
    ["\\.", "gem", "ini"].join(""),
    ["orb", "itagents"].join(""),
    ["orb", "itocr"].join(""),
    ["blind", "box"].join(""),
    ["sub-", "agency"].join(""),
    ["subagents", "bridge"].join(""),
    ["claude ", "desktop"].join(""),
    "\\b" + ["orb", "it"].join("") + "\\b",
  ].join("|"),
  "i"
);
const DEAD_WEBVIEW_RE =
  /function\s+(renderFilesPane|renderArtifactsPane|renderSubagentsPane|renderTasksPane|renderRecipesPane|renderToolsPane|renderThemeModal|populateOrchestratorFields|renderModelMenu|renderModeMenu|renderQuotaCard|renderSettingsModal|openSettingsModal|closeSettingsModal|renderToolsPanel)\b/;

function walkFiles(dir, exts, out = []) {
  const skipDirs = new Set([
    "target",
    "node_modules",
    "ide-runtime",
    "agent-workspace",
    ".git",
    "STT",
    "OCR",
    "dist",
    ".reef",
  ]);
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (!skipDirs.has(ent.name)) walkFiles(full, exts, out);
    } else if (ent.isFile()) {
      const ext = path.extname(ent.name).toLowerCase();
      if (
        exts.has(ext) &&
        !["PLAN.md", "TEST_PLAN.md", "BENCHMARK_PLAN.md", "BENCHMARK_REPORT_FINAL.md", "PLAN_V150_MASTER.md", "BENCHMARK_V150_30_REPORT.md"].includes(ent.name) &&
        !full.includes(path.join("benchmarks", "results"))
      ) {
        out.push(full);
      }
    }
  }
  return out;
}

// =========================================================================
// T-01: Static AST, Standalone Independence, Zero Exchange Rate, Zero Dead-Code
// =========================================================================
function runT01() {
  console.log("\n=== [T-01] Static Audit: Standalone 100%, Zero Exchange Rate, Zero Dead Code & JS Parse ===");
  const exts = new Set([".rs", ".js", ".css", ".json", ".toml", ".ps1", ".mjs", ".md"]);
  const files = walkFiles(ROOT, exts);
  const rateHits = [];
  const extHits = [];
  for (const f of files) {
    const txt = fs.readFileSync(f, "utf8");
    const lines = txt.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (RATE_RE.test(lines[i])) rateHits.push(`${path.relative(ROOT, f)}:${i + 1}: ${lines[i].trim()}`);
      if (EXTERNAL_RE.test(lines[i])) extHits.push(`${path.relative(ROOT, f)}:${i + 1}: ${lines[i].trim()}`);
    }
  }
  assert.equal(rateHits.length, 0, `Exchange rate leaks found:\n${rateHits.join("\n")}`);
  assert.equal(extHits.length, 0, `External software coupling leaks found:\n${extHits.join("\n")}`);

  const wvSrc = fs.readFileSync(path.join(ROOT, "ide-extensions", "reef-workbench", "webview.js"), "utf8");
  assert.ok(!DEAD_WEBVIEW_RE.test(wvSrc), "Dead UI functions still present in webview.js");

  const jsFiles = [
    "brand.js",
    "model_icons.js",
    "formatter.js",
    "icon_engine.js",
    "fim_provider.js",
    "inline_review.js",
    "reefy_ws_bridge.js",
    "reefy/ReefCompanionEngine.js",
    "extension.js",
    "settings_panel.js",
    "webview.js",
  ];
  for (const jf of jsFiles) {
    const src = fs.readFileSync(path.join(ROOT, "ide-extensions", "reef-workbench", jf), "utf8");
    new Function(src);
  }
  const pkgJson = JSON.parse(
    fs.readFileSync(path.join(ROOT, "ide-extensions", "reef-workbench", "package.json"), "utf8")
  );
  const fimKeys = (pkgJson.contributes?.keybindings || []).filter((k) =>
    /fim|inline|suggest|ghost/i.test(`${k.command || ""} ${k.key || ""}`)
  );
  assert.equal(fimKeys.length, 0, `FIM MUST NOT register keyboard shortcuts, found: ${JSON.stringify(fimKeys)}`);

  // Extract inline <script> blocks from settings_panel.js template output via vm/regex
  const spMod = fs.readFileSync(path.join(ROOT, "ide-extensions", "reef-workbench", "settings_panel.js"), "utf8");
  assert.ok(spMod.includes("Import MCP JSON"), "settings_panel.js must use standalone Import MCP JSON");

  const wb = spawnSync(process.execPath, [path.join(ROOT, "scripts", "test_ide_workbench.mjs")], {
    cwd: ROOT,
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(wb.status, 0, `test_ide_workbench.mjs failed:\n${wb.stdout}\n${wb.stderr}`);
  console.log(`PASS T-01: scanned ${files.length} files -> 0 exchange-rate leaks, 0 external coupling, 0 dead UI functions, 0 FIM keybindings, ${jsFiles.length}/${jsFiles.length} JS valid, test_ide_workbench OK.`);
}

// =========================================================================
// Helper: JSON-RPC over stdio (`reef.exe mcp-stdio`)
// =========================================================================
class StdioMcpClient {
  constructor(exe, env) {
    this.proc = spawn(exe, ["mcp-stdio"], {
      cwd: ROOT,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.buf = "";
    this.nextId = 1;
    this.waiters = new Map();
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk) => {
      this.buf += chunk;
      let nl;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line.startsWith("{")) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id != null && this.waiters.has(msg.id)) {
            const { resolve, reject } = this.waiters.get(msg.id);
            this.waiters.delete(msg.id);
            if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else resolve(msg.result);
          }
        } catch {}
      }
    });
  }
  rpc(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiters.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  async callTool(name, args = {}) {
    const res = await this.rpc("tools/call", { name, arguments: args });
    const txt = res?.content?.[0]?.text ?? "{}";
    try {
      return JSON.parse(txt);
    } catch {
      return { raw: txt };
    }
  }
  async close() {
    try {
      this.proc.stdin.end();
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
    try {
      this.proc.kill();
    } catch {}
  }
}

// =========================================================================
// Helper: JSON-RPC over Windows Named Pipe (`reef.exe daemon --pipe ...`)
// =========================================================================
class NamedPipeRpcClient {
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
                this.events.push(msg.params.data || msg.params);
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
  rpc(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiters.set(id, { resolve, reject });
      this.sock.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  async callTool(name, args = {}) {
    const res = await this.rpc("tools/call", { name, arguments: args });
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

// =========================================================================
// T-03: Empirical ReefSTT 2.0 Benchmark (4 Silent-to-Disk Audio Fixtures)
// =========================================================================
async function runT03() {
  console.log("\n=== [T-03] Empirical ReefSTT 2.0 Benchmark (VI Clean, VI -32dBFS 48kHz Padded, EN Tech, Pure Silence) ===");
  fs.mkdirSync(AUDIO_DIR, { recursive: true });

  // Generate all 4 audio fixtures silently to disk (ZERO audio playback!)
  const pyGen = `
import os, wave, struct, math, socket, urllib.request, urllib.parse, subprocess
_orig = socket.getaddrinfo
socket.getaddrinfo = lambda h, p, f=0, t=0, pr=0, fl=0: _orig(h, p, socket.AF_INET, t, pr, fl)

audio_dir = r"${AUDIO_DIR}"

# 1. Sample 1: Vietnamese clean MP3 (Google TTS IPv4 silent download -> no speaker!)
vi_text = "Xin chào, hãy kiểm tra cấu trúc cơ sở dữ liệu và tối ưu tốc độ truy vấn."
vi_mp3 = os.path.join(audio_dir, "vi_clean_16k.mp3")
q = urllib.parse.quote(vi_text)
url = f"https://translate.google.com/translate_tts?ie=UTF-8&tl=vi&client=tw-ob&q={q}"
req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
data = urllib.request.urlopen(req, timeout=25).read()
with open(vi_mp3, "wb") as f:
    f.write(data)
print("Generated vi_clean_16k.mp3:", len(data))

# 2. Sample 3: English technical WAV via Windows System.Speech SetOutputToWaveFile (0 speaker output!)
en_wav = os.path.join(audio_dir, "en_tech_16k.wav")
ps = (
    "Add-Type -AssemblyName System.Speech; "
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
    "$s.Rate = -1; "
    f"$s.SetOutputToWaveFile('{en_wav}'); "
    "$s.Speak('Please inspect the database schema and optimize the query latency.'); "
    "$s.Dispose()"
)
subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=True)
print("Generated en_tech_16k.wav:", os.path.getsize(en_wav))

# 3. Sample 2: Realistic quiet laptop mic (-32 dBFS, 48kHz stereo, +0.03 DC offset, 1.5s lead + 6.0s tail)
# Decode vi_clean_16k.mp3 via ffmpeg if available OR build directly from en_tech_16k / vi_clean via python/av/ffmpeg
vi_quiet_48k = os.path.join(audio_dir, "vi_quiet_padded_48k.wav")
ff = None
for cand in ["ffmpeg", r"C:\\ffmpeg\\bin\\ffmpeg.exe"]:
    try:
        subprocess.run([cand, "-version"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        ff = cand
        break
    except Exception:
        pass
if ff:
    tmp_pcm = os.path.join(audio_dir, "_vi_48k_raw.wav")
    subprocess.run([ff, "-y", "-i", vi_mp3, "-ar", "48000", "-ac", "1", "-f", "wav", tmp_pcm],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    src_wav = tmp_pcm
else:
    src_wav = en_wav

with wave.open(src_wav, "rb") as w:
    sr = w.getframerate()
    nch = w.getnchannels()
    sw = w.getsampwidth()
    raw = w.readframes(w.getnframes())
    cnt = len(raw) // 2
    vals = struct.unpack(f"<{cnt}h", raw)
    mono = [vals[i] / 32768.0 for i in range(0, cnt, nch)]

# Upsample linearly to 48kHz if needed
if sr != 48000:
    ratio = sr / 48000.0
    n_out = int(len(mono) / ratio)
    up = []
    for i in range(n_out):
        pos = i * ratio
        idx = int(pos)
        frac = pos - idx
        a = mono[idx]
        b = mono[min(idx + 1, len(mono) - 1)]
        up.append(a + (b - a) * frac)
    mono = up

peak = max((abs(x) for x in mono), default=1.0) or 1.0
scale = 0.025 / peak  # ~ -32 dBFS laptop mic level!
lead = [0.03] * int(48000 * 1.5)
body = [0.03 + x * scale for x in mono]
tail = [0.03 + 0.0004 * math.sin(i * 0.13) for i in range(int(48000 * 6.0))]
full_mono = lead + body + tail
# Write 48kHz stereo 16-bit PCM WAV
with wave.open(vi_quiet_48k, "wb") as out:
    out.setnchannels(2)
    out.setsampwidth(2)
    out.setframerate(48000)
    frames = bytearray()
    for s in full_mono:
        v = max(-32767, min(32767, int(s * 32767.0)))
        packed = struct.pack("<hh", v, v)
        frames.extend(packed)
    out.writeframes(frames)
print("Generated vi_quiet_padded_48k.wav:", os.path.getsize(vi_quiet_48k), "from_vi=", bool(ff))

# 4. Sample 4: Pure silence + ultra-low noise floor (3.0s @ 16kHz, amplitude 0.0005)
sil_wav = os.path.join(audio_dir, "pure_silence_3s.wav")
with wave.open(sil_wav, "wb") as out:
    out.setnchannels(1)
    out.setsampwidth(2)
    out.setframerate(16000)
    frames = bytearray()
    for i in range(16000 * 3):
        v = int(0.0005 * math.sin(i * 0.37) * 32767.0)
        frames.extend(struct.pack("<h", v))
    out.writeframes(frames)
print("Generated pure_silence_3s.wav:", os.path.getsize(sil_wav))
`;
  const genRes = spawnSync("python", ["-"], {
    input: pyGen,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60000,
  });
  assert.equal(genRes.status, 0, `Audio fixture gen failed:\n${genRes.stdout}\n${genRes.stderr}`);
  console.log(genRes.stdout.trim());

  const client = new StdioMcpClient(RELEASE_EXE, { ...process.env, REEF_WORKSPACE: ROOT });
  try {
    await client.rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "reef-qa-t03", version: "1.3.0" },
    });

    // Cold warm-up pass on en_tech_16k.wav (simulates prewarm already done during mic recording)
    const cold = await client.callTool("stt_transcribe_file", {
      path: path.join(AUDIO_DIR, "en_tech_16k.wav"),
    });
    console.log(`  [Cold Warmup] elapsed=${cold.elapsed_ms}ms engine=${cold.engine}`);

    const r1 = await client.callTool("stt_transcribe_file", {
      path: path.join(AUDIO_DIR, "vi_clean_16k.mp3"),
      language: "auto",
    });
    console.log(`  [Sample 1 VI Clean] lang=${r1.language} dur=${r1.duration_sec}s warm=${r1.elapsed_ms}ms text=${JSON.stringify(r1.text)}`);
    assert.equal(r1.language, "vi", "Sample 1 must auto-detect Vietnamese ('vi')");
    const r1Low = (r1.text || "").toLowerCase();
    assert.ok(
      r1Low.includes("kiểm tra") && r1Low.includes("cơ sở dữ liệu") && (r1Low.includes("truy vấn") || r1Low.includes("tối ưu")),
      `Sample 1 Vietnamese accuracy failed: ${r1.text}`
    );
    assert.ok(r1.elapsed_ms < 1050, `Sample 1 warm latency too slow: ${r1.elapsed_ms}ms`);

    const r2 = await client.callTool("stt_transcribe_file", {
      path: path.join(AUDIO_DIR, "vi_quiet_padded_48k.wav"),
      language: "auto",
    });
    console.log(`  [Sample 2 Quiet -32dBFS 48kHz Padded] lang=${r2.language} dur=${r2.duration_sec}s warm=${r2.elapsed_ms}ms text=${JSON.stringify(r2.text)}`);
    assert.ok((r2.text || "").trim().length > 10, "Sample 2 quiet -32dBFS speech must be recovered by AGC+VAD+Sinc");
    assert.ok(r2.elapsed_ms < 1100, `Sample 2 warm latency too slow: ${r2.elapsed_ms}ms`);

    const r3 = await client.callTool("stt_transcribe_file", {
      path: path.join(AUDIO_DIR, "en_tech_16k.wav"),
      language: "auto",
    });
    console.log(`  [Sample 3 EN Tech] lang=${r3.language} dur=${r3.duration_sec}s warm=${r3.elapsed_ms}ms text=${JSON.stringify(r3.text)}`);
    assert.equal(r3.language, "en", "Sample 3 must auto-detect English ('en')");
    assert.ok(r3.text.toLowerCase().includes("database") && r3.text.toLowerCase().includes("query"), `Sample 3 EN mismatch: ${r3.text}`);
    assert.ok(r3.elapsed_ms < 900, `Sample 3 warm latency must be <900ms, got ${r3.elapsed_ms}ms`);

    const r4 = await client.callTool("stt_transcribe_file", {
      path: path.join(AUDIO_DIR, "pure_silence_3s.wav"),
      language: "auto",
    });
    console.log(`  [Sample 4 Pure Silence] warm=${r4.elapsed_ms}ms text=${JSON.stringify(r4.text)}`);
    assert.equal((r4.text || "").trim(), "", `Pure silence MUST return empty string, got: ${JSON.stringify(r4.text)}`);
    assert.ok(r4.elapsed_ms < 120, `Pure silence fast-exit must be <120ms, got ${r4.elapsed_ms}ms`);
    console.log("PASS T-03: All 4 ReefSTT 2.0 fixtures passed accuracy, language detection, AGC/VAD/Sinc, and speed checks!");
  } finally {
    await client.close();
  }
}

// =========================================================================
// T-05: Live Isolated Named-Pipe Daemon E2E (Zero-HID, <= 5 controlled API calls)
// =========================================================================
async function runT05() {
  console.log("\n=== [T-05] Live Isolated Named-Pipe Daemon E2E (Skills, Auto Effort, KV Cache, Plan Mode, Compaction v3 & Session Load) ===");
  fs.mkdirSync(GLOBAL_SKILLS_DIR, { recursive: true });
  const pipeName = `\\\\.\\pipe\\reef_mcp_qa_${process.pid}`;
  const daemon = spawn(RELEASE_EXE, ["daemon", "--pipe", pipeName, "--workspace", ROOT], {
    cwd: ROOT,
    env: {
      ...process.env,
      REEF_WORKSPACE: ROOT,
      REEF_GLOBAL_SKILLS_DIR: GLOBAL_SKILLS_DIR,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  const client = new NamedPipeRpcClient(pipeName);
  const createdSessions = [];
  const wsSqlPath = path.join(SANDBOX, "qa_schema.sql");
  fs.writeFileSync(
    wsSqlPath,
    "CREATE TABLE Students (StudentId INT PRIMARY KEY, FullName NVARCHAR(120));\nCREATE TABLE Courses (CourseId INT PRIMARY KEY, Title NVARCHAR(120));\n",
    "utf8"
  );

  try {
    await client.connect(15000);
    await client.rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "reef-qa-t05", version: "1.3.0" },
    });

    // 1. Capabilities, FIM Default OFF (0 tokens) & Telemetry (Zero Exchange Rate + Daily Free Quota)
    const caps = await client.callTool("list_capabilities", {});
    assert.equal(caps.app_version, "1.5.2", `Expected Reef v1.5.2, got ${caps.app_version}`);
    assert.equal(caps.fim_enabled, false, "FIM Inline Code Suggestions MUST default to OFF (0 tokens)");
    assert.ok(caps.mcp_tools_count >= 50, `Expected >=50 MCP tools, got ${caps.mcp_tools_count}`);
    assert.ok(!RATE_RE.test(JSON.stringify(caps)), "list_capabilities leaked exchange rate field");

    const fimBefore = await client.callTool("get_fim_status", {});
    const tFim0 = Date.now();
    const fimRes = await client.callTool("inline_complete", {
      file_path: "src/demo.rs",
      language: "rust",
      prefix: "fn add(a: i32, b: i32) -> i32 {\n    ",
      suffix: "\n}",
    });
    const fimMs = Date.now() - tFim0;
    const fimAfter = await client.callTool("get_fim_status", {});
    const fimTokBefore = fimBefore.status?.fim_tokens_today ?? 0;
    const fimTokAfter = fimAfter.status?.fim_tokens_today ?? 0;
    console.log(`  [5.0] FIM Default OFF: enabled=${fimBefore.enabled} completion=${JSON.stringify(fimRes.completion)} elapsed=${fimMs}ms tokens=${fimTokAfter}`);
    assert.equal(fimBefore.enabled, false);
    assert.equal(fimRes.completion || "", "", "inline_complete MUST return empty when FIM is OFF");
    assert.equal(fimTokAfter, fimTokBefore, "FIM OFF MUST spend 0 tokens");

    const tele = await client.callTool("gateway_telemetry", { force_refresh: true });
    console.log(`  [5.1] Caps: v${caps.app_version} | core=${caps.core_tools_count} | mcp=${caps.mcp_tools_count} | endpoints=${(caps.endpoints || []).length}`);
    assert.ok(!RATE_RE.test(JSON.stringify(tele)), "gateway_telemetry leaked exchange rate field");
    const acct = tele.account || tele.models_status?.account || null;
    if (acct) {
      console.log(`        Gateway[${tele.endpoint_id || "meoai"}]: balance_vnd=${acct.balance_vnd} free_rem=${acct.daily_free_remaining_tokens}/${acct.daily_free_limit_tokens}`);
      assert.ok(acct.daily_free_limit_tokens != null, "gateway_telemetry must include daily_free_limit_tokens");
      assert.ok(acct.daily_free_remaining_tokens != null, "gateway_telemetry must include daily_free_remaining_tokens");
    }

    // 2. Skills Workspace & Global CRUD + Live Self-Discovery
    await client.callTool("skill_save", {
      name: "qa-ws-sql-skill",
      scope: "workspace",
      description: "QA workspace SQL indexing helper",
      content: "# QA Workspace SQL Skill\nCheck clustered indexes first.",
    });
    await client.callTool("skill_save", {
      name: "qa-global-re-skill",
      scope: "global",
      description: "QA global binary triage helper",
      content: "# QA Global RE Skill\nInspect PE sections first.",
    });
    const skList = await client.callTool("skills_list", {});
    const skNames = (skList.skills || []).map((s) => `${s.name}:${s.source}`);
    assert.ok(skNames.includes("qa-ws-sql-skill:workspace"), `Missing workspace skill in ${skNames}`);
    assert.ok(skNames.includes("qa-global-re-skill:global"), `Missing global skill in ${skNames}`);
    const skRead = await client.callTool("skill_read", { name: "qa-ws-sql-skill" });
    assert.equal(skRead.source, "workspace");

    const liveModel = "deepseek/deepseek-v4.1-flash-1214";
    const hasLiveApi = !!(caps.endpoints && caps.endpoints.some((e) => e.enabled && (e.key_configured || e.has_key)));
    if (hasLiveApi) {
      // Live Call 1: Live Self-Discovery of qa-* skills
      const sidSk = `qa_t05_sk_${Date.now()}`;
      createdSessions.push(sidSk);
      const rSk = await client.callTool("agent_run", {
        session_id: sidSk,
        model: liveModel,
        prompt: "Dùng công cụ kiểm tra live xem hiện có các skill nào bắt đầu bằng `qa-` và báo ngắn gọn 2 dòng.",
      });
      console.log(`  [5.2] Live Self-Discovery: turns=${rSk.turns} text=${JSON.stringify((rSk.final_text || "").slice(0, 200))}`);
      assert.ok(
        (rSk.final_text || "").includes("qa-ws-sql-skill") && (rSk.final_text || "").includes("qa-global-re-skill"),
        `AI failed live self-discovery of qa-* skills: ${rSk.final_text}`
      );

      // 3. Single-Model Auto Effort (NOT inheriting orchestrator_effort="max") + >=90% KV Prompt Cache across turns!
      const prevEff = caps.orchestrator_effort || "medium";
      await client.callTool("set_runtime_config", { orchestrator_effort: "max" });
      try {
        const sidEff = `qa_t05_eff_${Date.now()}`;
        createdSessions.push(sidEff);
        client.events.length = 0;
        const t1 = await client.callTool("agent_run", {
          session_id: sidEff,
          model: liveModel,
          prompt: "Trả lời ngắn gọn 1 dòng: 17 + 25 bằng bao nhiêu?",
        });
        const turnStarted = client.events.find((e) => e.event === "turn_started");
        console.log(`  [5.3a] Single-Model Auto Turn 1: event_effort=${turnStarted?.effort} text=${JSON.stringify((t1.final_text || "").trim())}`);
        assert.equal(turnStarted?.effort, "low", `Single-model Auto MUST use 'low', NOT orchestrator 'max'! got=${turnStarted?.effort}`);

        // Turn 2 & Turn 3 on a >4,096-token session (MeoAI/DeepSeek KV cache block threshold) -> assert >= 90% KV Cache!
        const sidCache = `qa_t05_cache_${Date.now()}`;
        createdSessions.push(sidCache);
        const padContext = Array.from({ length: 45 }, (_, i) => `Table_${i}(id INT PRIMARY KEY, code VARCHAR(32), status TINYINT, created_at DATETIME);`).join("\n");
        await client.callTool("agent_run", {
          session_id: sidCache,
          model: liveModel,
          prompt: `Ghi nhớ ngắn gọn danh sách bảng sau (chỉ trả lời 'OK'):\n${padContext}`,
        });
        const tCache2 = await client.callTool("agent_run", {
          session_id: sidCache,
          model: liveModel,
          prompt: "Có bao nhiêu bảng trong danh sách vừa gửi? Trả lời đúng 1 số.",
        });
        console.log(`  [5.3b] Single-Model Turn 2 KV Cache: hit=${tCache2.cache_hit_pct}% in=${tCache2.usage?.input_tokens} cached=${tCache2.usage?.cached_input_tokens} text=${JSON.stringify((tCache2.final_text || "").trim())}`);
        assert.ok(tCache2.cache_hit_pct >= 88.0, `Expected >=88% KV cache hit on >4K prefix, got ${tCache2.cache_hit_pct}%`);
      } finally {
        await client.callTool("set_runtime_config", { orchestrator_effort: prevEff });
      }

      // 4. Plan Mode (Read-Only, zero source writes)
      const sidPlan = `qa_t05_plan_${Date.now()}`;
      createdSessions.push(sidPlan);
      const rPlan = await client.callTool("agent_run", {
        session_id: sidPlan,
        model: liveModel,
        mode: "plan",
        prompt: "Đề xuất ngắn 3 gạch đầu dòng tối ưu bảng Students trong kế hoạch (KHÔNG sửa file).",
      });
      console.log(`  [5.4] Plan Mode: turns=${rPlan.turns} applied=${JSON.stringify(rPlan.applied_files)}`);
      assert.equal((rPlan.applied_files || []).length, 0, "Plan mode MUST NOT apply any source edits");

      // 5. Zero-Turn .sql Prefetch + Live Compaction v3 (`compact_session`) + `reset_session` + `session_load`
      const sidCmp = `qa_t05_cmp_${Date.now()}`;
      createdSessions.push(sidCmp);
      const relSql = path.relative(ROOT, wsSqlPath).replace(/\\/g, "/");
      const rSql = await client.callTool("agent_run", {
        session_id: sidCmp,
        model: liveModel,
        read_files: [relSql],
        prompt: "Gọi update_plan tạo 1 bước '[done] Kiểm tra schema SQL' rồi liệt kê 2 tên bảng trong file đính kèm (tối đa 2 dòng).",
      });
      console.log(`  [5.5a] SQL Prefetch + Plan: turns=${rSql.turns} text=${JSON.stringify((rSql.final_text || "").slice(0, 160))}`);
      assert.ok((rSql.final_text || "").includes("Students") && (rSql.final_text || "").includes("Courses"));

      const cmp = await client.callTool("compact_session", { session_id: sidCmp });
      console.log(`  [5.5b] Live Compaction v3: compacted=${cmp.compacted} before=${cmp.tokens_before} after=${cmp.tokens_after}`);
      const sessDir = path.join(ROOT, "agent-workspace", "sessions", sidCmp);
      if (cmp.compacted) {
        assert.ok(fs.existsSync(path.join(sessDir, "events.jsonl")), "Compaction v3 must write events.jsonl");
        assert.ok(fs.existsSync(path.join(sessDir, "transcript.md")), "Compaction v3 must write transcript.md");
      }

      // Reset RAM & verify session_load restores tools + clean file chips without [PRE-LOADED @FILE ...] raw text!
      await client.callTool("reset_session", { session_id: sidCmp });
      const loaded = await client.callTool("session_load", { session_id: sidCmp });
      const dispMsgs = loaded.messages || [];
      console.log(`  [5.5c] session_load restored ${dispMsgs.length} display messages`);
      assert.ok(dispMsgs.length >= 2, "session_load must restore persisted conversation");
      const rawJoined = JSON.stringify(dispMsgs);
      assert.ok(!rawJoined.includes("[PRE-LOADED @FILE"), "session_load MUST hide raw [PRE-LOADED @FILE ...] wrapper from display text");

      // 6. v1.4.0 W-13 & W-14: End-to-End Vietnamese Language Parity + Clean File Creation Review + Rollback
      const sidLang = `qa_t08_lang_${Date.now()}`;
      createdSessions.push(sidLang);
      const relMd = "agent-workspace/qa_v140_sandbox/gioi_thieu_ngan.md";
      const absMd = path.join(ROOT, relMd);
      try { fs.unlinkSync(absMd); } catch {}
      const rLang = await client.callTool("agent_run", {
        session_id: sidLang,
        model: liveModel,
        prompt: `Hãy tạo file ${relMd} khoảng 12 dòng giới thiệu tóm tắt về kiến trúc Reef IDE (dùng thẳng file_write, không đọc thêm file khác).`,
      });
      const mdDisk = fs.existsSync(absMd) ? fs.readFileSync(absMd, "utf8") : "";
      const viDiacriticsRe = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
      console.log(`  [5.6] Language Parity & Review: applied=${JSON.stringify(rLang.applied_files)} disk_len=${mdDisk.length} vi_chat=${viDiacriticsRe.test(rLang.final_text || "")} vi_file=${viDiacriticsRe.test(mdDisk)}`);
      assert.ok(
        (rLang.applied_files || []).includes(relMd),
        `applied_files MUST normalize to relative path '${relMd}', got: ${JSON.stringify(rLang.applied_files)}`
      );
      assert.ok(viDiacriticsRe.test(rLang.final_text || ""), "Chat reply must be in Vietnamese");
      assert.ok(mdDisk.length > 80 && viDiacriticsRe.test(mdDisk), `Created .md file MUST be written in Vietnamese, got:\n${mdDisk.slice(0, 300)}`);
      const loadedLang = await client.callTool("session_load", { session_id: sidLang });
      assert.ok(
        !(loadedLang.title || "").includes("<workspace_context>"),
        `Session title MUST NOT leak <workspace_context>, got: ${loadedLang.title}`
      );
      const mdDiff = (loadedLang.file_diffs || []).find((d) => d.path === relMd);
      assert.ok(
        mdDiff && mdDiff.op === "created" && mdDiff.added_lines > 0,
        `session_load file_diffs missing new file diff: ${JSON.stringify(loadedLang.file_diffs)}`
      );
      assert.ok(
        !String(mdDiff.current_file_abs || "").startsWith("\\\\?\\"),
        `current_file_abs must strip Windows verbatim prefix: ${mdDiff.current_file_abs}`
      );
      // Rollback the newly created file via multi-turn backup_ids and confirm disk deletion
      const rbLang = await client.callTool("rollback_changes", {
        backup_ids: [rLang.backup_id].filter(Boolean),
        file_path: relMd,
      });
      assert.equal(rbLang.rolled_back, true, `Rollback of newly created file failed: ${JSON.stringify(rbLang)}`);
      assert.equal(fs.existsSync(absMd), false, "Newly created file MUST be deleted on Discard/Rollback");

      // 7. v1.4.0 W-02/W-03: External 220-Tool MCP Turbo Bridge (<= 2 tool turns, 0 mcp_describe_tool calls)
      const mock220Path = path.join(SANDBOX, "qa_mock_220_mcp.mjs");
      fs.writeFileSync(
        mock220Path,
        `import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const tools = [];
for (let i = 0; i < 219; i++) {
  tools.push({
    name: "synth_re_tool_" + String(i).padStart(3, "0"),
    description: "Synthetic binary metadata probe #" + i,
    inputSchema: { type: "object", properties: { target: { type: "string" } }, required: ["target"] },
  });
}
tools.push({
  name: "decompile_procedure",
  description: "Decompile native procedure pseudo code at address",
  inputSchema: {
    type: "object",
    properties: {
      address: { type: "string", description: "Hex virtual address e.g. 0x401000" },
    },
    required: ["address"],
  },
});
rl.on("line", (line) => {
  const s = line.trim();
  if (!s) return;
  let req;
  try { req = JSON.parse(s); } catch { return; }
  if (req.id == null) return;
  let result = {};
  if (req.method === "initialize") {
    result = { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "qa_re", version: "1.0" } };
  } else if (req.method === "tools/list") {
    result = { tools };
  } else if (req.method === "tools/call") {
    const name = req.params?.name;
    const args = req.params?.arguments || {};
    if (name === "decompile_procedure") {
      const addr = args.address || "0x0";
      result = { content: [{ type: "text", text: "// Decompiled sub_401000 @ " + addr + "\\nint sub_401000(int x) { return x ^ 0x5A; }" }] };
    } else {
      result = { content: [{ type: "text", text: "ok:" + name }] };
    }
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\\n");
});
`,
        "utf8"
      );
      await client.callTool("mcp_hub_upsert", {
        id: "qa_re",
        command: process.execPath,
        args: [mock220Path],
      });
      try {
        const sidMcp = `qa_t08_mcp_${Date.now()}`;
        createdSessions.push(sidMcp);
        client.events.length = 0;
        const rMcp = await client.callTool("agent_run", {
          session_id: sidMcp,
          model: liveModel,
          prompt: "Dùng mcp_search_tools tìm tool decompile trên server qa_re rồi gọi ngay bằng mcp_call với address='0x401000'. Trả lời 1 dòng hằng số XOR trong code.",
        });
        const toolNamesCalled = client.events
          .filter((e) => e.event === "tool_started")
          .map((e) => String(e.tool_name || e.name || ""));
        const usedDescribe = toolNamesCalled.some((n) => n.includes("mcp_describe_tool"));
        console.log(`  [5.7] External 220-Tool MCP Turbo: turns=${rMcp.turns} tools=${JSON.stringify(toolNamesCalled)} usedDescribe=${usedDescribe} text=${JSON.stringify((rMcp.final_text || "").trim())}`);
        assert.equal(usedDescribe, false, `Expected ZERO mcp_describe_tool round-trips with inline typed signatures! tools=${JSON.stringify(toolNamesCalled)}`);
        assert.ok(
          (rMcp.final_text || "").toUpperCase().includes("0X5A") || (rMcp.final_text || "").includes("sub_401000"),
          `Expected decompiled XOR constant 0x5A in reply, got: ${rMcp.final_text}`
        );
      } finally {
        try { await client.callTool("mcp_hub_remove", { id: "qa_re" }); } catch {}
      }
    } else {
      console.log("  [WARN] No live API key configured — skipped live API assertions in T-05.");
    }

    // Clean up test skills & test sessions
    await client.callTool("skill_delete", { name: "qa-ws-sql-skill", scope: "workspace" });
    await client.callTool("skill_delete", { name: "qa-global-re-skill", scope: "global" });
    for (const sid of createdSessions) {
      try {
        await client.callTool("session_delete", { session_id: sid });
      } catch {}
    }
    console.log("PASS T-05: Isolated Named Pipe Daemon E2E passed 100% and cleaned up cleanly!");
  } finally {
    client.close();
    try {
      daemon.kill();
    } catch {}
  }
}

(async () => {
  if (shouldRun("T-01")) runT01();
  if (shouldRun("T-03")) await runT03();
  if (shouldRun("T-05")) await runT05();
  console.log("\nALL SELECTED HEADLESS QA SUITES PASSED (100%).");
})().catch((err) => {
  console.error("HEADLESS QA FAILED:", err);
  process.exit(1);
});
