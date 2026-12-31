#!/usr/bin/env node
/**
 * Reef IDE 1-Command Permanent UX Quality Matrix Runner (Zero API Cost)
 * Runs:
 *   1. Rust workspace unit tests (skip with --skip-rust)
 *   2. Node VM workbench & extension unit tests (test_ide_workbench.mjs)
 *   3. Real Edge/Chrome Playwright UX Matrix (qa_ux_browser.py)
 *   4. Live compiled reef.exe + Mock SSE E2E Matrix (qa_ux_daemon_e2e.mjs)
 */
import cp from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const SCRIPTS_DIR = path.dirname(__filename);
const REPO = path.resolve(SCRIPTS_DIR, "..");
const skipRust = process.argv.includes("--skip-rust");

function runStage(name, cmd, args) {
  const t0 = Date.now();
  process.stdout.write(`\n=== [${name}] ${cmd} ${args.join(" ")} ===\n`);
  const res = cp.spawnSync(cmd, args, {
    cwd: REPO,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ms = Date.now() - t0;
  const ok = res.status === 0;
  if (!ok) {
    if (res.stdout) process.stdout.write(res.stdout.slice(-3000) + "\n");
    if (res.stderr) process.stderr.write(res.stderr.slice(-3000) + "\n");
  } else {
    // Print concise check summary when JSON output is returned
    const trimmed = (res.stdout || "").trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const j = JSON.parse(trimmed);
        process.stdout.write(`PASS (${j.total - j.failed_count}/${j.total} checks) in ${(ms / 1000).toFixed(1)}s\n`);
      } catch {
        process.stdout.write(`PASS in ${(ms / 1000).toFixed(1)}s\n`);
      }
    } else {
      const lastLine = trimmed.split(/\r?\n/).filter(Boolean).pop() || "OK";
      process.stdout.write(`PASS in ${(ms / 1000).toFixed(1)}s — ${lastLine}\n`);
    }
  }
  return { name, ok, ms };
}

const stages = [];
if (!skipRust) {
  stages.push(runStage("1/4 Rust Workspace Tests", "cargo", ["test", "--workspace", "--", "--test-threads=2"]));
}
stages.push(runStage("2/4 JS Workbench Unit Tests", "node", [path.join("scripts", "test_ide_workbench.mjs")]));
stages.push(runStage("3/4 Real-Browser Playwright UX Matrix", "python", [path.join("scripts", "qa_ux_browser.py")]));
stages.push(runStage("4/4 Live Daemon E2E UX Matrix", "node", [path.join("scripts", "qa_ux_daemon_e2e.mjs")]));

console.log("\n================= REEF UX MATRIX SUMMARY =================");
for (const s of stages) {
  console.log(`${s.ok ? "[PASS]" : "[FAIL]"} ${s.name.padEnd(40)} ${(s.ms / 1000).toFixed(1)}s`);
}
const allOk = stages.every((s) => s.ok);
console.log(`OVERALL: ${allOk ? "ALL STAGES PASSED (100%)" : "FAILED"}`);
process.exit(allOk ? 0 : 1);
