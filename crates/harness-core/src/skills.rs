//! Embedded Built-in Skills Pack for Reef.
//! Always available out-of-the-box on any machine,
//! while Workspace (`.reef/skills/` or `.agents/skills/`) and Global (`%APPDATA%/Reef/skills/` or `~/.reef/skills/`)
//! skills take higher priority and can override any built-in skill by name.

#[derive(Debug, Clone, Copy)]
pub struct BuiltinSkill {
    pub name: &'static str,
    pub description: &'static str,
    pub body: &'static str,
}

pub const BUILTIN_SKILLS: &[BuiltinSkill] = &[
    BuiltinSkill {
        name: "skill-creator",
        description: "Author reusable Reef SKILL.md packages with clean YAML frontmatter, step-by-step playbooks, and call_extended_tool(create_skill).",
        body: r##"# Skill Creator Playbook

Use this skill when the user asks to create, refine, or package a reusable agent skill (e.g. `/skill:skill-creator <topic>`).

## 1. Design Principles
- **Single responsibility:** One clear domain/workflow per skill (e.g. `lua-game-debugger`, `nextjs-perf-audit`, `windows-ops`).
- **Progressive disclosure:** Keep `description` crisp (1-2 sentences) so the agent knows *when* to load it; put detailed procedures in `SKILL.md` and optional large checklists in `references/`.
- **Actionable, not generic:** Include concrete commands, file paths, invariants, edge cases, and verification steps.

## 2. Format & Creation
Call `call_extended_tool(tool="create_skill", args={...})`:
```json
{
  "tool": "create_skill",
  "args": {
    "name": "my-skill-slug",
    "description": "When to use this skill and what it does.",
    "scope": "workspace",
    "content": "# My Skill Title\n\n## When to Use\n...\n\n## Workflow\n1. ...\n\n## Verification\n- ..."
  }
}
```
- Use `scope="workspace"` for project-specific skills (`.reef/skills/<name>/SKILL.md`) or `scope="global"` for cross-project skills (`%APPDATA%/Reef/skills/<name>/SKILL.md` on Windows, `~/.reef/skills/<name>/SKILL.md` on Unix).
- Confirm the created file path and tell the user they can invoke it anytime with `/skill:<name>`.
"##,
    },
    BuiltinSkill {
        name: "systematic-debugger",
        description: "Evidence-led root-cause debugging workflow: reproduce, inspect logs/stack/DAP, isolate minimal fix, and add a regression test.",
        body: r#"# Systematic Debugger Playbook

## Workflow
1. **Reproduce First:** Run the failing test/command via `run_cmd` or `call_extended_tool(tool="run_tests")` and capture the exact error message, exit code, and stack trace.
2. **Gather Evidence (Batch Reads):** Use `grep_search`, `read_file` (with `start_line`/`end_line`), `call_extended_tool(tool="get_diagnostics")`, or `call_extended_tool(tool="debug_start")` (DAP) to inspect the exact failing path. Never guess from filenames alone.
3. **Form & Test Hypotheses:** Identify the root cause (not just the symptom). Check boundary conditions, async races, encoding/quoting, stale caches, and state transitions.
4. **Minimal Surgical Fix:** Apply the smallest clean edit via `apply_patch` (or `file_write` for new files).
5. **Verify & Prevent Regression:** Re-run the exact failing command + broader test suite, and add a focused regression test covering the bug.
"#,
    },
    BuiltinSkill {
        name: "code-reviewer",
        description: "High-signal code & diff review focused on correctness, concurrency, security, performance, and missing edge cases.",
        body: r#"# Code Reviewer Playbook

## Workflow
1. **Inspect Scope:** Run `git_status` and `git_diff` (or `read_file` on target files) to understand the exact change set.
2. **Audit Checklist (Highest Signal First):**
   - **Correctness & Edge Cases:** Off-by-one, null/empty inputs, error propagation, partial failures, rollback safety.
   - **Concurrency & State:** Race conditions, lock ordering/deadlocks, stale caches, resource leaks.
   - **Security:** Path traversal, command/SQL/XSS injection, secret leaks, unsafe process kills.
   - **Performance:** O(N^2) loops, unbounded memory growth, redundant I/O or UI re-renders.
   - **Tests:** Are new behaviors and failure paths actually covered?
3. **Report Format:** Group findings by severity (`Critical`, `Warning`, `Suggestion`) with exact file paths, line numbers, concrete impact, and a minimal fix.
"#,
    },
    BuiltinSkill {
        name: "refactor-architect",
        description: "Safe multi-file refactoring and architecture evolution with invariant checks, disjoint parallel slices, and zero behavior regressions.",
        body: r#"# Refactor Architect Playbook

## Workflow
1. **Map Dependencies:** Use `call_extended_tool(tool="code_search")`, `call_extended_tool(tool="symbol_search")`, `call_extended_tool(tool="lsp_references")`, and `grep_search` to find every caller, test, and config referencing the target module.
2. **Define Invariants:** List what must NOT break (public APIs, wire schemas, file formats, CLI flags, performance bounds).
3. **Plan Disjoint Slices:** When splitting 3+ independent modules, use `call_extended_tool(tool="spawn_worker")` with non-overlapping `write_files`.
4. **Execute & Verify Incrementally:** Apply edits cleanly via `apply_patch`, verify compilation/typecheck via `run_cmd` / `run_tests` after each slice, and remove dead references.
"#,
    },
    BuiltinSkill {
        name: "ui-craftsman",
        description: "Frontend & desktop UI/UX polish: visual hierarchy, responsive layout, clean CSS/SVG, zero flicker/jank, and accessibility.",
        body: r#"# UI Craftsman Playbook

## Principles
- **Clarity & Hierarchy:** Strong contrast, consistent spacing scale, clear primary vs secondary actions, compact density without clutter.
- **Zero-Jank Rendering:** Avoid layout thrashing, redundant DOM rebuilds, or blocking main-thread work; prefer CSS transitions and single-pass DOM updates.
- **Theme Harmony:** Respect the active theme variables (dark/light/custom bg/Pixel 2D CSS variables) — never hardcode clashing colors.
- **Verify Visually:** Run DOM/UI tests or headless visual checks and verify keyboard navigation, tooltips, and zero horizontal overflow.
"#,
    },
    BuiltinSkill {
        name: "windows-ops",
        description: "Windows terminal, PowerShell 5.1, background servers, process/port/window management, and OCR-first PC automation playbook.",
        body: r#"# Windows Ops & PC Control Playbook

## Core Tools
- **Terminal (`run_cmd` / `run_script`):** Runs directly on the user's Windows machine with UTF-8 output and automatic `&&` translation for PowerShell 5.1.
- **Background Servers (`call_extended_tool` -> `bg_start`, `bg_input`, `bg_status`, `bg_wait`, `bg_logs`, `bg_signal`, `bg_stop`):** Use for dev servers, watchers, or interactive CLI sessions.
- **Process & Port Control (`call_extended_tool`):**
  - `process_list(filter?)` — native Win32 process list with PID, RAM, CPU, Window Title, and command line.
  - `process_inspect(pid)` — full details of a PID (path, args, parent/children, ports, window).
  - `port_list(port?)` / `net_connections(...)` — find which PID/command owns a TCP/UDP port.
  - `process_kill(pid, force=false, tree=true)` — graceful close first before force tree kill.
- **Windows & GUI:**
  - `call_extended_tool(tool="window_control", args={action:"list|focus|minimize|maximize|restore|close|move", window:"..."})`
  - `call_extended_tool(tool="open_app", args={target:"...", args:""})`
  - `read_screen(mode="ocr")` (OCR-first, 0 image tokens) + `call_extended_tool(tool="ui_tree", args={window:"..."})` + `gui_action(action="click|type|hotkey|scroll", ...)`

## Best Practices
- Always inspect with `process_list` / `port_list` / `window_control(action="list")` before killing or clicking.
- Prefer graceful close (`force=false`) before force kill (`force=true`).
- Reply concisely confirming the verified result.
"#,
    },
    BuiltinSkill {
        name: "security-auditor",
        description: "Security audit for local tools, web extensions, and apps: secret redaction, path traversal, command injection, and privilege boundaries.",
        body: r#"# Security Auditor Playbook

## Checklist
1. **Path Boundaries:** Verify all file reads/writes canonicalize paths and guard against `..`, `.git`, `.env`, private keys, and unintended OS paths.
2. **Command & Shell Safety:** Check quoting, argument injection, destructive shell commands, and self-PID/IDE protection on kill operations.
3. **Secret Hygiene:** Ensure tokens, cookies, API keys, and webhooks are redacted from logs, prompts, and persisted session files.
4. **Trust Boundaries:** Validate message origins, nonces, CSP headers, and never store plaintext credentials on disk.
"#,
    },
];
