import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import cp from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";

const execFileAsync = promisify(cp.execFile);

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const EXE = fs.existsSync(path.join(REPO_ROOT, "target", "release", "reef.exe"))
  ? path.join(REPO_ROOT, "target", "release", "reef.exe")
  : path.join(REPO_ROOT, "target", "debug", "reef.exe");

async function testProbeDetectsNoServerCache() {
  console.log("\n=== DUAL-PATH TEST A1: probe-cache Accurately Detects 0%-Cache Gateway ===");
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const sse = [
        `data: ${JSON.stringify({
          choices: [{ delta: { tool_calls: [{ index: 0, id: "tc_1", function: { name: "ping", arguments: '{"value":"ok"}' } }] }, finish_reason: null }],
        })}`,
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: "tool_calls" }],
          usage: { prompt_tokens: 3900, completion_tokens: 18, prompt_tokens_details: { cached_tokens: 0 } },
        })}`,
        "data: [DONE]",
        "",
      ].join("\n\n");
      res.end(sse);
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reef_probe_nocache_"));
  try {
    fs.mkdirSync(path.join(tmp, "config"), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, "config", "system.toml"), path.join(tmp, "config", "system.toml"));
    fs.writeFileSync(
      path.join(tmp, "config", "providers.toml"),
      `[[endpoints]]
id = "local-zero-cache"
display_name = "Zero-Cache Local Gateway"
protocol = "open_ai_compat"
auth_scheme = "bearer"
base_url = "http://127.0.0.1:${port}/v1"
api_key_env = "LOCAL_TEST_KEY"
api_key = "local-dev"
default_model = "mock-model"
models = ["mock-model"]
max_concurrency = 2
priority = 100
enabled = true
prompt_caching = true
cache_mode = "auto"
context_window = 1000000
max_output_tokens = 8192
`,
      "utf8"
    );
    const { stdout: out } = await execFileAsync(
      EXE,
      ["probe-cache", "local-zero-cache", "--model", "mock-model"],
      { cwd: tmp, env: { ...process.env, REEF_WORKSPACE: tmp }, encoding: "utf8", timeout: 30000 }
    );
    const reports = JSON.parse(out);
    assert.equal(reports[0].detected_cache_mode, "no_server_cache");
    assert.equal(reports[0].cache_hit_ratio, 0);
    assert.equal(reports[0].tool_call_ok, true);
    console.log("  PASS: Zero-cache gateway accurately classified as no_server_cache (hit=0%, tool_call_ok=true)");
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testLiveNoServerCacheDietMode() {
  console.log("\n=== DUAL-PATH TEST A2: Live Aggressive Diet Mode Execution (128K Ceiling + Lean Tools) ===");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reef_diet_live_"));
  try {
    fs.mkdirSync(path.join(tmp, "config"), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, "config", "system.toml"), path.join(tmp, "config", "system.toml"));
    fs.writeFileSync(
      path.join(tmp, "config", "providers.toml"),
      `[[endpoints]]
id = "meoai-diet"
display_name = "MeoAI Diet Mode Test"
protocol = "open_ai_compat"
auth_scheme = "bearer"
base_url = "https://api.meoai.top/v1"
vault_key_id = "meoai"
api_key_env = "MEOAI_API_KEY"
default_model = "z-ai/glm-5.3-flash"
models = ["z-ai/glm-5.3-flash"]
max_concurrency = 4
priority = 100
enabled = true
prompt_caching = false
cache_mode = "no_server_cache"
preserve_reasoning_content = true
context_window = 1000000
max_output_tokens = 16384
`,
      "utf8"
    );
    fs.writeFileSync(path.join(tmp, "sample.txt"), "DIET_MODE_VERIFIED_8841\n", "utf8");

    const { stdout: raw } = await execFileAsync(
      EXE,
      [
        "run",
        "--provider",
        "meoai-diet",
        "--model",
        "z-ai/glm-5.3-flash",
        "--max-turns",
        "4",
        "--workspace",
        tmp,
        "Read sample.txt using read_file and return ONLY the exact token string inside.",
      ],
      { cwd: tmp, env: { ...process.env, REEF_WORKSPACE: tmp }, encoding: "utf8", timeout: 90000 }
    );
    const res = JSON.parse(raw);
    assert.equal(res.cache_mode, "no_server_cache", "Engine must run in no_server_cache mode");
    assert.equal(res.compaction_ceiling, 128000, "NoServerCache ceiling must be 128,000");
    assert.ok(String(res.final_text || "").includes("DIET_MODE_VERIFIED_8841"), `Unexpected text: ${res.final_text}`);
    console.log(
      `  PASS: Live Diet Mode completed (cache_mode=${res.cache_mode}, ceiling=${res.compaction_ceiling}, turns=${res.turns}, cost=$${(res.usage?.estimated_cost_usd || 0).toFixed(6)})`
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testStandaloneMcpStdioServer() {
  console.log("\n=== TEST B: Standalone Reef mcp-stdio JSON-RPC 2.0 Server ===");
  const child = cp.spawn(EXE, ["mcp-stdio"], {
    cwd: REPO_ROOT,
    env: { ...process.env, REEF_WORKSPACE: REPO_ROOT },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses = new Map();
  let buf = "";
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined) responses.set(msg.id, msg);
      } catch {}
    }
  });

  const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");
  const waitFor = async (id, ms = 15000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (responses.has(id)) return responses.get(id);
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`Timeout waiting for mcp-stdio response id=${id}`);
  };

  try {
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "reef-cli-test", workspace: REPO_ROOT } } });
    const rInit = await waitFor(1);
    assert.ok(rInit.result?.serverInfo?.name, "initialize must return serverInfo");

    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const rList = await waitFor(2);
    const tools = rList.result?.tools || [];
    assert.ok(tools.length >= 25, `Expected >=25 MCP tools, got ${tools.length}`);

    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_capabilities", arguments: {} } });
    const rCaps = await waitFor(3);
    const caps = rCaps.result?.structuredContent;
    assert.equal(caps.app_active, true);
    assert.equal(caps.transport_mode, "api_native");
    assert.equal(caps.ocr_available, true);

    send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "recipe_list", arguments: {} } });
    const rRec = await waitFor(4);
    assert.ok((rRec.result?.structuredContent?.recipes || []).length >= 2);

    console.log(`  PASS: mcp-stdio Co-Work verified (${tools.length} tools, OCR=${caps.ocr_engine}, cache_mode=${caps.cache_mode})`);
  } finally {
    child.stdin.end();
    child.kill();
  }
}

(async () => {
  await testProbeDetectsNoServerCache();
  await testLiveNoServerCacheDietMode();
  await testStandaloneMcpStdioServer();
  console.log("\nALL DUAL-PATH NO-CACHE & STANDALONE MCP STDIO TESTS PASSED (100%)");
})().catch((err) => {
  console.error("\nFAILED:", err);
  process.exit(1);
});
