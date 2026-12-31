import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import cp from "node:child_process";
import assert from "node:assert/strict";

const PIPE = process.env.REEF_MCP_PIPE || "\\\\.\\pipe\\reef_mcp";
const REPO_ROOT = path.resolve(import.meta.dirname, "..");

let totalCostUsd = 0;

function callPipe(toolName, args, onNotification, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(PIPE);
    let buf = "";
    let settled = false;
    const reqId = Math.floor(Math.random() * 1000000) + 100;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        sock.destroy();
        reject(new Error(`Timeout waiting for ${toolName}`));
      }
    }, timeoutMs);

    sock.on("connect", () => {
      sock.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { clientInfo: { name: "reef-e2e-suite", workspace: REPO_ROOT } },
        }) + "\n"
      );
      sock.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: reqId,
          method: "tools/call",
          params: { name: toolName, arguments: args || {} },
        }) + "\n"
      );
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
        if (msg.method === "notifications/reef/event" && onNotification) {
          onNotification(msg.params);
          continue;
        }
        if (msg.id === reqId && !settled) {
          settled = true;
          clearTimeout(timer);
          sock.end();
          if (msg.error) reject(new Error(`${toolName} MCP error: ${msg.error.message || JSON.stringify(msg.error)}`));
          else resolve(msg.result?.structuredContent ?? msg.result);
        }
      }
    });

    sock.on("error", (err) => {
      if (!settled) { settled = true; clearTimeout(timer); reject(err); }
    });
    sock.on("close", () => {
      if (!settled) { settled = true; clearTimeout(timer); reject(new Error(`Pipe closed early on ${toolName}`)); }
    });
  });
}

function makeVisionPngBase64(text) {
  const outPng = path.join(os.tmpdir(), `reef_vision_test_${Date.now()}.png`);
  const ps = `
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 420, 120
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::FromArgb(9, 10, 13))
$font = New-Object System.Drawing.Font("Consolas", 34, [System.Drawing.FontStyle]::Bold)
$brush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(147, 197, 253))
$g.DrawString("${text}", $font, $brush, 28, 30)
$bmp.Save("${outPng.replace(/\\/g, "\\\\")}", [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
`;
  cp.execFileSync("powershell", ["-NoProfile", "-Command", ps], { stdio: "pipe" });
  const b64 = fs.readFileSync(outPng).toString("base64");
  try { fs.unlinkSync(outPng); } catch {}
  return b64;
}

function recordUsage(label, res) {
  const u = res?.usage;
  if (u && typeof u.estimated_cost_usd === "number") {
    totalCostUsd += u.estimated_cost_usd;
    console.log(
      `  [usage] ${label}: model=${res.model} turns=${res.turns} in=${u.input_tokens} cached=${u.cached_input_tokens} out=${u.output_tokens} cache=${res.cache_hit_pct}% cost=$${u.estimated_cost_usd.toFixed(6)}`
    );
  }
}

async function runAll() {
  const summary = [];

  // ------------------------------------------------------------------
  // TEST 1: Core Diagnostics, Discovery & MCP Hub over Named Pipe
  // ------------------------------------------------------------------
  console.log("\n=== TEST 1: Health, Capabilities, Scan, Snapshot, Vault, MCP Hub ===");
  const caps = await callPipe("list_capabilities", {});
  assert.equal(caps.app_active, true);
  assert.equal(caps.transport_mode, "api_native");
  assert.ok(caps.ocr_available, "ReefOCR must be available");
  const meo = (caps.endpoints || []).find((e) => e.id === "meoai");
  assert.ok(meo && meo.key_configured, "meoai DPAPI key must be configured");
  assert.ok((meo.discovered_models || []).length >= 6, "Expected >=6 discovered models on meoai");

  const health = await callPipe("tool_health", {});
  assert.equal(health.ocr_available, true);
  const scan = await callPipe("scan_workspace", { max_depth: 2, max_entries: 50 });
  assert.ok(scan.total_files > 10, "scan_workspace should find repo files");
  const snap = await callPipe("workspace_snapshot", { sections: "git,bg" });
  assert.ok(snap && typeof snap === "object");
  const keys = await callPipe("auth_list_keys", {});
  assert.ok((keys.keys || []).some((k) => k.key_id === "meoai" && !k.masked.includes("a3c30")));
  const hub = await callPipe("mcp_hub_list", {});
  assert.ok((hub.presets || []).length >= 4);
  console.log(`  PASS: v${caps.app_version}, ${meo.discovered_models.length} models, ${caps.ocr_engine}, ${hub.presets.length} MCP hub presets`);
  summary.push({ test: "1_core_diagnostics", pass: true });

  // ------------------------------------------------------------------
  // TEST 2: Coding V4A apply_patch + update_plan + Streaming + Diff + Rollback
  // ------------------------------------------------------------------
  console.log("\n=== TEST 2: Coding V4A apply_patch + Plan + Streaming + Diff + Rollback ===");
  const codeDir = fs.mkdtempSync(path.join(os.tmpdir(), "reef_e2e_code_"));
  const origMath = `def add(a, b):\n    return a - b\n\ndef mul(a, b):\n    return a * b\n`;
  fs.writeFileSync(path.join(codeDir, "math_util.py"), origMath, "utf8");
  fs.writeFileSync(
    path.join(codeDir, "test_math.py"),
    `from math_util import add, mul\nassert add(3, 4) == 7, f"got {add(3,4)}"\nassert mul(3, 4) == 12\nprint("ALL_MATH_PASS")\n`,
    "utf8"
  );
  try {
    const events = [];
    const res = await callPipe(
      "agent_run",
      {
        workspace: codeDir,
        session_id: "e2e_coding_1",
        mode: "act",
        max_turns: 6,
        prompt:
          "First call update_plan with 2 steps ('Inspect and patch math_util.py', 'Run test_math.py'). Read math_util.py and test_math.py, fix the bug in math_util.py using apply_patch, run `python test_math.py` using run_cmd, then update_plan marking both steps done.",
      },
      (notif) => {
        if (notif?.data?.event) events.push(notif.data.event);
      }
    );
    recordUsage("Coding V4A", res);
    assert.ok(events.includes("turn_started"), "Must stream turn_started");
    assert.ok(events.includes("tool_executed"), "Must stream tool_executed");
    assert.ok(events.includes("plan_updated"), "Must stream plan_updated");
    assert.ok((res.applied_files || []).includes("math_util.py"), "math_util.py must be in applied_files");
    const verifyOut = cp.execFileSync("python", ["test_math.py"], { cwd: codeDir, encoding: "utf8" });
    assert.ok(verifyOut.includes("ALL_MATH_PASS"), "Patched math_util.py must pass test_math.py");

    const diffs = await callPipe("inspect_diffs", { workspace: codeDir, backup_ids: res.backup_ids });
    assert.ok((diffs.diffs || []).length >= 1, "inspect_diffs must return diff entry");
    assert.ok(diffs.diffs[0].backup_file_abs, "diff entry must include backup_file_abs for native VS Code diff");

    const rb = await callPipe("rollback_changes", { workspace: codeDir, backup_ids: res.backup_ids });
    assert.equal(rb.rolled_back, true);
    const restored = fs.readFileSync(path.join(codeDir, "math_util.py"), "utf8");
    assert.equal(restored, origMath, "Rollback must restore math_util.py byte-for-byte");
    console.log(`  PASS: events=[${[...new Set(events)].join(",")}], diff + byte-exact rollback verified`);
    summary.push({ test: "2_coding_v4a_plan_diff_rollback", pass: true });
  } finally {
    fs.rmSync(codeDir, { recursive: true, force: true });
  }

  // ------------------------------------------------------------------
  // TEST 3: PC Control + ReefOCR + ui_tree + system_info (mode: pc_ops)
  // ------------------------------------------------------------------
  console.log("\n=== TEST 3: PC Control + ReefOCR 1.0.0 + ui_tree + system_info ===");
  const pcTools = [];
  const pcRes = await callPipe(
    "agent_run",
    {
      workspace: REPO_ROOT,
      session_id: "e2e_pc_ops_1",
      mode: "pc_ops",
      model: "z-ai/glm-5.3-flash",
      max_turns: 4,
      prompt:
        "Call desktop_windows (via call_extended_tool), read_screen(mode='ocr'), call_extended_tool('ui_tree', {max_depth: 2}), and call_extended_tool('system_info', {}) in parallel in 1 turn, then reply in 3 short bullet points summarizing OS/RAM, top windows, and OCR snippet.",
    },
    (notif) => {
      if (notif?.data?.event === "tool_executed") {
        pcTools.push(`${notif.data.tool_name}:${notif.data.ok}`);
      }
    }
  );
  recordUsage("PC-Ops + ReefOCR", pcRes);
  assert.ok(pcTools.length >= 2, `Expected >=2 PC tools executed, got ${pcTools.join(",")}`);
  assert.ok((pcRes.final_text || "").length > 20, "PC-Ops summary must be non-empty");
  console.log(`  PASS: tools=[${pcTools.join(", ")}]`);
  summary.push({ test: "3_pc_control_ocr_uitree", pass: true });

  // ------------------------------------------------------------------
  // TEST 4: Multimodal Vision (Base64 PNG Attachment)
  // ------------------------------------------------------------------
  console.log("\n=== TEST 4: Multimodal Vision (Base64 PNG -> GLM-5.3-Flash) ===");
  const b64 = makeVisionPngBase64("REEF-7429");
  const visRes = await callPipe("agent_run", {
    workspace: REPO_ROOT,
    session_id: "e2e_vision_1",
    mode: "plan",
    model: "z-ai/glm-5.3-flash",
    max_turns: 2,
    images: [{ media_type: "image/png", base64_data: b64 }],
    prompt: "Read the exact code text displayed in the attached image and reply with ONLY that exact string.",
  });
  recordUsage("Multimodal Vision", visRes);
  assert.ok(
    (visRes.final_text || "").toUpperCase().includes("REEF-7429"),
    `Expected vision model to read REEF-7429, got: ${visRes.final_text}`
  );
  console.log(`  PASS: Vision read exact string -> "${visRes.final_text.trim()}"`);
  summary.push({ test: "4_multimodal_vision", pass: true });

  // ------------------------------------------------------------------
  // TEST 5: Artifact Creation + Approval Gate + artifacts_list
  // ------------------------------------------------------------------
  console.log("\n=== TEST 5: Artifact Creation + Approval Gate ===");
  const artDir = fs.mkdtempSync(path.join(os.tmpdir(), "reef_e2e_art_"));
  try {
    let sawArtifactEvent = false;
    const artRes = await callPipe(
      "agent_run",
      {
        workspace: artDir,
        session_id: "e2e_artifact_1",
        mode: "plan",
        model: "z-ai/glm-5.3-flash",
        max_turns: 3,
        prompt:
          "Call write_artifact with name='e2e_arch.md', title='E2E Architecture', request_approval=true, and markdown content containing a short mermaid flowchart (`graph LR; A-->B`). Then confirm in 1 sentence.",
      },
      (notif) => {
        if (notif?.data?.event === "artifact_written" && notif.data.request_approval === true) {
          sawArtifactEvent = true;
        }
      }
    );
    recordUsage("Artifact + Approval", artRes);
    const list = await callPipe("artifacts_list", { workspace: artDir });
    const found = (list.artifacts || []).find((a) => a.name === "e2e_arch.md");
    assert.ok(sawArtifactEvent, "Must stream artifact_written event with request_approval=true");
    assert.ok(found && fs.existsSync(found.path), "Artifact file must exist on disk and in artifacts_list");
    console.log(`  PASS: artifact_written streamed & persisted at ${found.path} (${found.bytes} bytes)`);
    summary.push({ test: "5_artifact_approval_gate", pass: true });
  } finally {
    fs.rmSync(artDir, { recursive: true, force: true });
  }

  // ------------------------------------------------------------------
  // TEST 6: Multi-Turn Session + Tier-2 Compaction + Recall
  // ------------------------------------------------------------------
  console.log("\n=== TEST 6: Multi-Turn Tier-2 Compaction + Recall ===");
  const compDir = fs.mkdtempSync(path.join(os.tmpdir(), "reef_e2e_comp_"));
  const compSid = "e2e_compact_session";
  try {
    const t1 = await callPipe("agent_run", {
      workspace: compDir,
      session_id: compSid,
      mode: "plan",
      model: "z-ai/glm-5.3-flash",
      max_turns: 3,
      prompt: "Remember these exact facts for later in our conversation (no tool calls needed): codename is HYPERION-99, service port is 8742, primary author is Alex. Reply OK.",
    });
    recordUsage("Compact Turn 1", t1);
    const t2 = await callPipe("agent_run", {
      workspace: compDir,
      session_id: compSid,
      mode: "plan",
      model: "z-ai/glm-5.3-flash",
      max_turns: 3,
      prompt: "Also note the secondary failover region is ap-southeast-1 and cache strategy is dual-path (no tool calls needed). Reply OK.",
    });
    recordUsage("Compact Turn 2", t2);
    const t3 = await callPipe("agent_run", {
      workspace: compDir,
      session_id: compSid,
      mode: "plan",
      model: "z-ai/glm-5.3-flash",
      max_turns: 3,
      prompt: "Also note max compaction ceiling is 512000 tokens (no tool calls needed). Reply OK.",
    });
    recordUsage("Compact Turn 3", t3);

    const comp = await callPipe("compact_session", { workspace: compDir, session_id: compSid });
    assert.equal(comp.compacted, true, `Expected compacted=true, got ${JSON.stringify(comp)}`);
    const archivePath = path.join(compDir, "agent-workspace", "sessions", compSid, "events.jsonl");
    assert.ok(fs.existsSync(archivePath), "Immutable events.jsonl snapshot must be written before compaction");

    const t4 = await callPipe("agent_run", {
      workspace: compDir,
      session_id: compSid,
      mode: "plan",
      model: "z-ai/glm-5.3-flash",
      max_turns: 3,
      prompt: "What were the exact project codename and service port I told you earlier? Reply concisely.",
    });
    recordUsage("Compact Recall Turn 4", t4);
    assert.ok(t4.final_text.includes("HYPERION-99"), `Expected recall HYPERION-99, got: ${t4.final_text}`);
    assert.ok(t4.final_text.includes("8742"), `Expected recall 8742, got: ${t4.final_text}`);
    await callPipe("reset_session", { session_id: compSid });
    console.log(`  PASS: Tier-2 compacted (${comp.tokens_before} -> ${comp.tokens_after} tok), events.jsonl archived, recalled HYPERION-99 & 8742`);
    summary.push({ test: "6_tier2_compaction_recall", pass: true });
  } finally {
    fs.rmSync(compDir, { recursive: true, force: true });
  }

  // ------------------------------------------------------------------
  // TEST 7: Parallel Sub-Agents (Inherit + Git Worktree Isolation)
  // ------------------------------------------------------------------
  console.log("\n=== TEST 7: Parallel Sub-Agents (Inherit + Git Worktree) ===");
  const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), "reef_e2e_git_"));
  try {
    cp.execFileSync("git", ["init", "-q"], { cwd: gitDir });
    cp.execFileSync("git", ["config", "user.email", "test@reef.local"], { cwd: gitDir });
    cp.execFileSync("git", ["config", "user.name", "ReefTest"], { cwd: gitDir });
    fs.writeFileSync(path.join(gitDir, "alpha.txt"), "TOKEN_ALPHA_31415\n", "utf8");
    fs.writeFileSync(path.join(gitDir, "beta.txt"), "TOKEN_BETA_27182\n", "utf8");
    cp.execFileSync("git", ["add", "."], { cwd: gitDir });
    cp.execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: gitDir });

    const subRes = await callPipe("spawn_agents", {
      workspace: gitDir,
      agents: [
        {
          name: "sub_inherit",
          isolation: "inherit",
          model: "z-ai/glm-5.3-flash",
          read_files: ["alpha.txt"],
          task: "Read alpha.txt and return its exact token string.",
        },
        {
          name: "sub_worktree",
          isolation: "worktree",
          model: "z-ai/glm-5.3-flash",
          read_files: ["beta.txt"],
          write_files: ["wt_note.txt"],
          task: "Read beta.txt, create wt_note.txt containing 'worktree ok', and return the exact token string from beta.txt.",
        },
      ],
    });
    assert.equal(subRes.spawned_count, 2);
    const rInherit = subRes.receipts.find((r) => r.name === "sub_inherit");
    const rWorktree = subRes.receipts.find((r) => r.name === "sub_worktree");
    assert.ok(rInherit?.ok && rInherit.summary.includes("TOKEN_ALPHA_31415"), `sub_inherit failed: ${JSON.stringify(rInherit)}`);
    assert.ok(rWorktree?.ok && rWorktree.summary.includes("TOKEN_BETA_27182"), `sub_worktree failed: ${JSON.stringify(rWorktree)}`);
    // Verify main working copy was NOT polluted by isolated worktree write, and worktree cleaned up
    assert.equal(fs.existsSync(path.join(gitDir, "wt_note.txt")), false, "Isolated worktree write must not leak into main checkout");
    const wtList = cp.execFileSync("git", ["worktree", "list"], { cwd: gitDir, encoding: "utf8" });
    assert.equal(wtList.trim().split(/\r?\n/).length, 1, `Expected 0 stray worktrees, got:\n${wtList}`);
    console.log(`  PASS: Both subagents succeeded in parallel; worktree isolated & auto-pruned cleanly`);
    summary.push({ test: "7_parallel_subagents_inherit_worktree", pass: true });
  } finally {
    fs.rmSync(gitDir, { recursive: true, force: true });
  }

  // ------------------------------------------------------------------
  // TEST 8: YAML Recipe (recipe_list + recipe_run)
  // ------------------------------------------------------------------
  console.log("\n=== TEST 8: YAML Recipe Discovery & Live Execution ===");
  const rList = await callPipe("recipe_list", { workspace: REPO_ROOT });
  const auditRecipe = (rList.recipes || []).find((r) => String(r.path).includes("pc_system_audit"));
  assert.ok(auditRecipe, "pc_system_audit.yaml must be discovered");
  const rRun = await callPipe("recipe_run", {
    workspace: REPO_ROOT,
    path: auditRecipe.path,
  });
  recordUsage("YAML Recipe", rRun);
  assert.ok((rRun.final_text || "").length > 30, "Recipe run must produce summary output");
  console.log(`  PASS: Executed recipe '${auditRecipe.title}' cleanly`);
  summary.push({ test: "8_yaml_recipe_live", pass: true });

  // ------------------------------------------------------------------
  // TEST 9: Persistent Scheduler CRUD (schedule_add / list / remove)
  // ------------------------------------------------------------------
  console.log("\n=== TEST 9: Persistent Cron Scheduler CRUD ===");
  const schedDir = fs.mkdtempSync(path.join(os.tmpdir(), "reef_e2e_sched_"));
  try {
    const added = await callPipe("schedule_add", {
      workspace: schedDir,
      name: "e2e-cron-test",
      cron: "*/30 * * * *",
      prompt: "Check health",
      max_iterations: 3,
    });
    assert.ok(added.schedule?.id);
    const listed = await callPipe("schedule_list", { workspace: schedDir });
    assert.equal((listed.schedules || []).length, 1);
    const rm = await callPipe("schedule_remove", { workspace: schedDir, id: added.schedule.id });
    assert.equal(rm.removed, true);
    const listedAfter = await callPipe("schedule_list", { workspace: schedDir });
    assert.equal((listedAfter.schedules || []).length, 0);
    console.log(`  PASS: Schedule ${added.schedule.id} created, listed, and removed`);
    summary.push({ test: "9_scheduler_crud", pass: true });
  } finally {
    fs.rmSync(schedDir, { recursive: true, force: true });
  }

  console.log("\n========================================================");
  console.log(`ALL ${summary.length}/9 LIVE NAMED-PIPE E2E SUITES PASSED!`);
  console.log(`Total live API cost across entire 9-feature suite: $${totalCostUsd.toFixed(6)}`);
  console.log("========================================================");
}

runAll().catch((err) => {
  console.error("\nE2E SUITE FAILED:", err);
  process.exit(1);
});
