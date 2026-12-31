/**
 * Reef v1.1.0 Live End-to-End Verification Suite for Tracks 4, 2, 3, and 1:
 *   T1 (Track 2): Headless Background Browser Agent (open -> type -> click -> screenshot -> close)
 *   T2 (Track 3): Sandboxed Generative UI (`render_widget`) + 2-Way Sub-Agent (`define_subagent` -> `spawn_worker` -> `send_agent_message`)
 *   T3 (Track 1): Deep PDF Visual Page Renderer (`read_file(visual=true)`) + Inline `media_attached` Event
 *   T4 (Track 4): 2-Layer Byte-Stable System Prompt + Session-Sticky Effort KV Prompt Cache Hit Test
 */
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import cp from "node:child_process";

const PIPE = "\\\\.\\pipe\\reef_mcp";
const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");

function callPipe(toolName, args, onEvent, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(PIPE);
    let buf = "";
    let done = false;
    const reqId = Math.floor(Math.random() * 1e6) + 20;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        sock.destroy();
        reject(new Error(`Timeout on ${toolName}`));
      }
    }, timeoutMs);
    sock.on("connect", () => {
      sock.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "e2e-v110", workspace: REPO_ROOT } } }) + "\n");
      sock.write(JSON.stringify({ jsonrpc: "2.0", id: reqId, method: "tools/call", params: { name: toolName, arguments: args } }) + "\n");
    });
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.method === "notifications/reef/event" && onEvent) {
          onEvent(msg.params?.data || msg.params);
          continue;
        }
        if (msg.id === reqId && !done) {
          done = true;
          clearTimeout(timer);
          sock.end();
          if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else resolve(msg.result?.structuredContent ?? msg.result);
        }
      }
    });
    sock.on("error", (err) => { if (!done) { done = true; clearTimeout(timer); reject(err); } });
  });
}

async function main() {
  const caps = await callPipe("list_capabilities", {});
  assert.equal(caps.app_version, "1.1.0", `Expected Reef 1.1.0, got ${caps.app_version}`);
  console.log(`Connected to Reef v${caps.app_version} (${caps.ocr_engine})`);

  // T1: Track 2 — Background Browser Agent (headless Playwright, zero cursor hijack)
  console.log("\n=== T1 (Track 2): Live Headless Background Browser Agent + Inline Screenshot ===");
  const browserHtml =
    "data:text/html,<html><head><title>ReefV110Demo</title></head><body>" +
    "<input id='code' placeholder='Code' />" +
    "<button id='btn' onclick=\"document.getElementById('res').innerText='BROWSER_VERIFIED_' + document.getElementById('code').value\">Submit</button>" +
    "<div id='res'>waiting</div></body></html>";
  let t1Media = 0;
  const t1 = await callPipe(
    "agent_run",
    {
      workspace: REPO_ROOT,
      session_id: "e2e_v110_browser",
      mode: "act",
      model: "deepseek/deepseek-v4.1-flash-1214",
      effort: "low",
      max_turns: 10,
      prompt:
        `Use call_extended_tool browser_open(url="${browserHtml}"), then browser_type(ref="e1", text="9911"), then browser_click(ref="e2"), then browser_eval(script="document.getElementById('res').innerText"), then browser_screenshot(), then browser_close(). Reply with ONLY the exact text from #res.`,
    },
    (ev) => {
      if (ev?.event === "media_attached") t1Media += 1;
      if (ev?.event === "tool_executed") console.log(`    [T1 tool] ${ev.tool_name} (${ev.label}) ok=${ev.ok}`);
    }
  );
  assert.ok((t1.final_text || "").includes("BROWSER_VERIFIED_9911"), `Expected BROWSER_VERIFIED_9911, got: ${t1.final_text}`);
  assert.ok(t1Media >= 1, `Expected >=1 media_attached event from browser_screenshot, got ${t1Media}`);
  console.log(`  PASS: Headless browser verified (${t1.final_text.trim()}), inline media_attached=${t1Media}, cache=${t1.cache_hit_pct}%`);

  // T2: Track 3 — Generative UI Inline Widget + 2-Way Sub-Agent Dialogue
  console.log("\n=== T2 (Track 3): Generative UI Widget + 2-Way Multi-Agent Messaging ===");
  let t2Widgets = 0;
  let t2AgentMsgs = 0;
  const t2 = await callPipe(
    "agent_run",
    {
      workspace: REPO_ROOT,
      session_id: "e2e_v110_genui_agents",
      mode: "act",
      model: "deepseek/deepseek-v4.1-flash-1214",
      effort: "low",
      max_turns: 10,
      prompt:
        "Explicitly execute all 4 steps in order: (1) call_extended_tool(tool='render_widget', args={title:'Reef Status', html:'<div style=\"padding:8px\">Widget OK</div>', height_px:180}). (2) call_extended_tool(tool='define_subagent', args={name:'auditor', role:'auditor', description:'checks numbers', system_prompt:'Always reply concisely with the exact requested token.'}). (3) call_extended_tool(tool='spawn_worker', args={name:'auditor', model:'z-ai/glm-5.3-flash', effort:'off', task:'Remember secret code CORAL-551 and reply READY.'}). (4) call_extended_tool(tool='send_agent_message', args={agent_id:'auditor', message:'What was the secret code? Reply with only the code.'}). Finally reply with ONLY the code returned by auditor.",
    },
    (ev) => {
      if (ev?.event === "widget_rendered") t2Widgets += 1;
      if (ev?.event === "agent_message") t2AgentMsgs += 1;
      if (ev?.event === "tool_executed") console.log(`    [T2 tool] ${ev.tool_name} (${ev.label}) ok=${ev.ok}`);
    }
  );
  assert.ok(t2Widgets >= 1, `Expected >=1 widget_rendered event, got ${t2Widgets}`);
  assert.ok(t2AgentMsgs >= 2, `Expected >=2 agent_message events (to+from), got ${t2AgentMsgs}`);
  assert.ok((t2.final_text || "").includes("CORAL-551"), `Expected 2-way sub-agent recall CORAL-551, got: ${t2.final_text}`);
  console.log(`  PASS: Generative UI widget_rendered=${t2Widgets}, 2-way agent_message=${t2AgentMsgs}, recalled CORAL-551`);

  // T3: Track 1 — Deep Visual PDF Decoding + Inline media_attached
  console.log("\n=== T3 (Track 1): Visual Scanned PDF Page Decode + Inline Media Event ===");
  const pdfDir = fs.mkdtempSync(path.join(os.tmpdir(), "reef_v110_pdf_"));
  try {
    const pdfPath = path.join(pdfDir, "invoice_scan.pdf");
    cp.execFileSync("python", [
      "-c",
      `import sys, fitz; doc=fitz.open(); p=doc.new_page(width=420,height=180); p.insert_text((32,96),'REEF-PDF-9081',fontsize=34); doc.save(sys.argv[1]); doc.close()`,
      pdfPath,
    ]);
    let t3Media = 0;
    const t3 = await callPipe(
      "agent_run",
      {
        workspace: pdfDir,
        session_id: "e2e_v110_pdf",
        mode: "plan",
        model: "z-ai/glm-5.3-flash",
        effort: "low",
        max_turns: 3,
        prompt: "Call read_file(path='invoice_scan.pdf', visual=true, start_page=1, end_page=1) and reply with ONLY the exact code printed on page 1.",
      },
      (ev) => { if (ev?.event === "media_attached") t3Media += 1; }
    );
    assert.ok((t3.final_text || "").toUpperCase().includes("REEF-PDF-9081"), `Expected REEF-PDF-9081, got: ${t3.final_text}`);
    assert.ok(t3Media >= 1, `Expected >=1 media_attached event from visual PDF render, got ${t3Media}`);
    console.log(`  PASS: Visual PDF decoded (${t3.final_text.trim()}), inline media_attached=${t3Media}`);
  } finally {
    fs.rmSync(pdfDir, { recursive: true, force: true });
  }

  // T4: Track 4 — 2-Layer Stable System Prompt + Session-Sticky Effort KV Cache Hit Benchmark
  console.log("\n=== T4 (Track 4): 2-Layer System Prompt + Sticky Effort Multi-Turn KV Cache Benchmark ===");
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "reef_v110_cache_"));
  try {
    const memDir = path.join(cacheDir, "agent-workspace", "memory");
    fs.mkdirSync(memDir, { recursive: true });
    fs.writeFileSync(path.join(memDir, "MEMORY.md"), "- Preferred deployment region: ap-southeast-1 (Singapore)\n- Favorite mascot: Crimson Coral\n", "utf8");
    const sid = "e2e_v110_cache_bench";
    const r1 = await callPipe("agent_run", {
      workspace: cacheDir,
      session_id: sid,
      mode: "act",
      model: "deepseek/deepseek-v4.1-flash-1214",
      max_turns: 2,
      prompt: "Without calling any tools, what is my preferred deployment region from memory? Reply in 3 words.",
    });
    assert.ok((r1.final_text || "").toLowerCase().includes("ap-southeast-1") || (r1.final_text || "").toLowerCase().includes("singapore"), `Layer 1 MEMORY.md must be recalled on Turn 1 even on non-coding prompt! Got: ${r1.final_text}`);

    const r2 = await callPipe("agent_run", {
      workspace: cacheDir,
      session_id: sid,
      mode: "act",
      model: "deepseek/deepseek-v4.1-flash-1214",
      max_turns: 2,
      prompt: "And what is my favorite mascot from memory? Reply in 2 words without calling tools.",
    });
    assert.ok((r2.final_text || "").toLowerCase().includes("coral"), `Expected Crimson Coral recall, got: ${r2.final_text}`);

    const r3 = await callPipe("agent_run", {
      workspace: cacheDir,
      session_id: sid,
      mode: "act",
      model: "deepseek/deepseek-v4.1-flash-1214",
      max_turns: 2,
      prompt: "Also inspect Cargo.toml mentally (no tools needed) — confirm you still remember both facts in 1 short line.",
    });
    const bestHit = Math.max(r2.cache_hit_pct || 0, r3.cache_hit_pct || 0);
    console.log(`  Turn 1 cache=${r1.cache_hit_pct}% | Turn 2 cache=${r2.cache_hit_pct}% | Turn 3 cache=${r3.cache_hit_pct}% (best=${bestHit}%)`);
    assert.ok(bestHit >= 90, `Expected >=90% KV cache hit on sticky follow-up turns, got ${bestHit}%`);
    console.log(`  PASS: Layer 1 MEMORY.md recalled on non-coding Turn 1 + sticky effort achieved ${bestHit}% KV cache hit!`);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }

  // Cleanup smoke sessions from main repo History Drawer
  for (const sid of ["e2e_v110_browser", "e2e_v110_genui_agents"]) {
    await callPipe("session_delete", { workspace: REPO_ROOT, session_id: sid }).catch(() => {});
  }

  console.log("\n========================================================");
  console.log("ALL 4/4 REEF v1.1.0 LIVE TRACK E2E TESTS PASSED (100%)!");
  console.log("========================================================");
}

main().catch((err) => {
  console.error("\nV1.1.0 E2E FAILED:", err);
  process.exit(1);
});
