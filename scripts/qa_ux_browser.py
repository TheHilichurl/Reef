#!/usr/bin/env python3
"""
Reef IDE Permanent Real-Browser UX Regression Matrix (Zero API Cost)
Renders the actual buildWorkbenchHtml() and buildSettingsPanelHtml() in real headless
Edge/Chrome Chromium via Playwright and verifies all P1/P2/P3 UX invariants, scroll stability,
multi-theme WCAG contrast, responsive 320px/780px layout, and Settings auto-save.
"""
import http.server
import json
import os
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parent
EXT_DIR = REPO_ROOT / "ide-extensions" / "reef-workbench"
TMP_HTML_DIR = Path(tempfile.mkdtemp(prefix="reef-qa-browser-"))

GEN_JS = r"""
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const EXT_DIR = process.argv[2];
const OUT_DIR = process.argv[3];
fs.mkdirSync(OUT_DIR, { recursive: true });
const Module = require("node:module");
const origLoad = Module._load;
Module._load = function (request) {
  if (request === "vscode") {
    return {
      Uri: { joinPath: (...parts) => path.join(...parts.map(String)), file: String },
      workspace: { getConfiguration: () => ({ get: () => "" }), workspaceFolders: [] },
      window: {
        onDidChangeActiveTextEditor: () => ({ dispose() {} }),
        onDidChangeTextEditorSelection: () => ({ dispose() {} }),
        createTextEditorDecorationType: () => ({ dispose() {} }),
        showErrorMessage: () => {},
        showInformationMessage: () => {},
        showWarningMessage: () => Promise.resolve(),
      },
      commands: { registerCommand: () => ({ dispose() {} }), executeCommand: () => Promise.resolve() },
      languages: {
        registerCodeLensProvider: () => ({ dispose() {} }),
        registerInlineCompletionItemProvider: () => ({ dispose() {} }),
      },
      EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} dispose() {} },
      OverviewRulerLane: { Left: 1 },
      TextEditorRevealType: { InCenter: 2 },
      ViewColumn: { One: 1, Beside: 2 },
      ConfigurationTarget: { Global: 1 },
    };
  }
  return origLoad.apply(this, arguments);
};
const ext = require(path.join(EXT_DIR, "extension.js"));
Module._load = origLoad;

const webviewMock = {
  cspSource: "http://127.0.0.1:*",
  asWebviewUri: (p) => "/ext/" + path.relative(EXT_DIR, String(p)).replace(/\\/g, "/"),
};
const boot = {
  online: true,
  themeId: "obsidian",
  customAccent: "",
  customBg: "",
  uiStyle: "standard",
  nativeOverlayActive: false,
  mascotConfig: { mascot_enabled: true, mascot_scale: 115, mascot_lang: "vi" },
  caps: {
    app_version: "1.5.5",
    ui_theme: "obsidian",
    ui_accent: "",
    ui_bg: "",
    ui_style: "standard",
    prompt_delivery_mode: "queue",
    active_model: "z-ai/glm-5.3-flash",
    active_effort: "medium",
  },
};
const vscodeShim = `<script>
window.__postedMessages = [];
window.acquireVsCodeApi = function() {
  return {
    postMessage: function(m) { window.__postedMessages.push(m); },
    getState: function() { return {}; },
    setState: function() {}
  };
};
</script>`;
for (const [name, raw] of [
  ["workbench.html", ext.buildWorkbenchHtml(webviewMock, EXT_DIR, boot)],
  ["settings.html", ext.buildSettingsPanelHtml(webviewMock, EXT_DIR, "general", boot)],
]) {
  const html = raw
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i, "")
    .replace("</head>", vscodeShim + "</head>");
  fs.writeFileSync(path.join(OUT_DIR, name), html, "utf8");
}
"""

gen_script_path = TMP_HTML_DIR / "gen.mjs"
gen_script_path.write_text(GEN_JS, encoding="utf-8")
subprocess.run(["node", str(gen_script_path), str(EXT_DIR), str(TMP_HTML_DIR)], check=True)


class AuditHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def do_GET(self):
        if self.path.split("?", 1)[0] == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return
        super().do_GET()

    def translate_path(self, path_str):
        clean = path_str.split("?", 1)[0]
        if clean.startswith("/ext/"):
            return str(EXT_DIR / clean[len("/ext/"):])
        return str(TMP_HTML_DIR / clean.lstrip("/"))


httpd = socketserver.TCPServer(("127.0.0.1", 0), AuditHandler)
port = httpd.server_address[1]
threading.Thread(target=httpd.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{port}"

MOCK_CAPS = {
    "app_version": "1.5.5",
    "ui_theme": "obsidian",
    "ui_accent": "",
    "ui_bg": "",
    "ui_style": "standard",
    "worker_write_mode": "autonomous_crud",
    "safe_cmd_gate": False,
    "cache_mode": "native_prefix_cache",
    "compaction_ceiling": 512000,
    "prompt_delivery_mode": "queue",
    "active_model": "z-ai/glm-5.3-flash",
    "active_effort": "medium",
    "orchestrator_provider": "meoai",
    "orchestrator_model": "deepseek/deepseek-v4.1-flash-1214",
    "orchestrator_effort": "high",
    "worker_model": "z-ai/glm-5.3-flash",
    "worker_effort": "low",
    "notify_on_complete": True,
    "notify_sound": True,
    "fim_enabled": False,
    "fim_tokens_today": 0,
    "fim_warn_threshold_tokens": 200000,
    "stt_language": "auto",
    "daily_budget_usd": 5.0,
    "mascot_enabled": True,
    "mascot_scale": 115,
    "mascot_lang": "vi",
    "endpoints": [
        {
            "id": "meoai",
            "enabled": True,
            "key_configured": True,
            "masked_key": "mock_key_xxxx....yyyy",
            "discovered_models": [
                {
                    "id": "deepseek/deepseek-v4.1-flash-1214",
                    "name": "DeepSeek-V4.1-Flash-1214",
                    "family": "deepseek",
                    "context_window": 1000000,
                    "pricing": {"input_per_1m_usd": 0.0037, "output_per_1m_usd": 0.013},
                    "capabilities": {"vision": True, "reasoning": True, "tools": True},
                },
                {
                    "id": "z-ai/glm-5.3-flash",
                    "name": "GLM-5.3-Flash",
                    "family": "glm",
                    "context_window": 200000,
                    "pricing": {"input_per_1m_usd": 0.0021, "output_per_1m_usd": 0.008},
                    "capabilities": {"vision": False, "reasoning": True, "tools": True},
                },
                {
                    "id": "anthropic/claude-sonnet-4-long-identifier-preview",
                    "name": "Claude Sonnet 4 Very Long Model Name Preview",
                    "family": "anthropic",
                    "context_window": 200000,
                    "pricing": {"input_per_1m_usd": 3.0, "output_per_1m_usd": 15.0},
                    "capabilities": {"vision": True, "reasoning": True, "tools": True},
                },
            ],
        }
    ],
}

CONTRAST_JS = r"""
(selectors) => {
  function parseRgb(str) {
    if (!str) return null;
    const m = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  }
  function blend(fg, bg) {
    const a = fg[3];
    return [fg[0]*a + bg[0]*(1-a), fg[1]*a + bg[1]*(1-a), fg[2]*a + bg[2]*(1-a), 1];
  }
  function effectiveBg(el) {
    const stack = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const c = parseRgb(getComputedStyle(cur).backgroundColor);
      if (c && c[3] > 0) stack.push(c);
      cur = cur.parentElement;
    }
    let acc = [14, 16, 21, 1];
    const bodyC = parseRgb(getComputedStyle(document.body).backgroundColor);
    if (bodyC && bodyC[3] >= 0.99) acc = bodyC;
    for (let i = stack.length - 1; i >= 0; i--) acc = blend(stack[i], acc);
    return acc;
  }
  function lum(c) {
    const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  }
  function ratio(a, b) { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); }
  const out = [];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.2) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const fg = parseRgb(st.color);
    const bg = effectiveBg(el);
    if (!fg) continue;
    const cr = Math.round(ratio(blend(fg, bg), bg) * 100) / 100;
    out.push({ sel, cr, fg: st.color, bg: `rgb(${Math.round(bg[0])},${Math.round(bg[1])},${Math.round(bg[2])})` });
  }
  return out;
}
"""

results = {}
failures = []


def record(name, passed, detail):
    results[name] = {"passed": bool(passed), "detail": detail}
    if not passed:
        failures.append({"check": name, "detail": detail})


try:
    with sync_playwright() as p:
        browser = None
        for ch in ("msedge", "chrome", None):
            try:
                browser = p.chromium.launch(headless=True, **({"channel": ch} if ch else {}))
                break
            except Exception:
                continue
        if browser is None:
            raise RuntimeError("No Chromium/Edge/Chrome browser available for Playwright QA")
        try:
            # =================================================================
            # PART 1: WORKBENCH REAL-BROWSER MATRIX
            # =================================================================
            page = browser.new_page(viewport={"width": 340, "height": 780})
            console_errs, page_errs = [], []
            page.on("console", lambda m: console_errs.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: page_errs.append(str(e)))
            page.goto(f"{BASE}/workbench.html", wait_until="networkidle")
            page.evaluate(
                "(caps) => window.postMessage({ type: 'status', online: true, caps, workspacePath: 'C:/Projects/CurrentRepo', workspaceName: 'CurrentRepo', isEmptyWindow: false }, '*')",
                MOCK_CAPS,
            )
            page.wait_for_timeout(120)

            # WB_01: Sticky active model & effort restore
            mp_name = page.locator("#mpName").inner_text().strip()
            mp_eff = page.locator("#mpEffort").inner_text().strip()
            record("WB_01_sticky_model_restore", mp_name == "GLM-5.3-Flash" and mp_eff in ("Med", "Medium"), {"mpName": mp_name, "mpEffort": mp_eff})

            # WB_02: Narrow 320px layout bounds
            page.set_viewport_size({"width": 320, "height": 760})
            page.wait_for_timeout(80)
            ov = page.evaluate("""() => {
                const bad = [];
                for (const id of ['btnModelPicker', 'btnPermPicker', 'btnCompact', 'btnMic', 'btnSend']) {
                    const el = document.getElementById(id);
                    if (!el) continue;
                    const r = el.getBoundingClientRect();
                    if (r.right > window.innerWidth + 1 || r.left < -1) bad.push({ id, left: r.left, right: r.right, vw: window.innerWidth });
                }
                return { docOv: document.documentElement.scrollWidth > document.documentElement.clientWidth, bad };
            }""")
            record("WB_02_narrow_320px_composer_fit", (not ov["docOv"]) and len(ov["bad"]) == 0, ov)

            # WB_03: Model & Permission popovers within 320px
            page.locator("#btnModelPicker").click()
            page.wait_for_timeout(80)
            mp_bounds = page.evaluate("""() => {
                const r = document.getElementById('modelPopover').getBoundingClientRect();
                return { vis: document.getElementById('modelPopover').classList.contains('show'), clipX: r.left < -1 || r.right > window.innerWidth + 1, clipY: r.top < -1 || r.bottom > window.innerHeight + 1 };
            }""")
            page.locator("#btnModelPicker").click()
            page.locator("#btnPermPicker").click()
            page.wait_for_timeout(80)
            pp_bounds = page.evaluate("""() => {
                const r = document.getElementById('permPopover').getBoundingClientRect();
                return { vis: document.getElementById('permPopover').classList.contains('show'), clipX: r.left < -1 || r.right > window.innerWidth + 1, clipY: r.top < -1 || r.bottom > window.innerHeight + 1 };
            }""")
            page.locator("#btnPermPicker").click()
            record("WB_03_popovers_320px_bounds", mp_bounds["vis"] and not mp_bounds["clipX"] and pp_bounds["vis"] and not pp_bounds["clipX"], {"mp": mp_bounds, "pp": pp_bounds})

            # WB_04: Global History Drawer & workspace filter
            page.locator("#btnHistory").click()
            page.evaluate("""() => window.postMessage({
                type: 'sessionsList',
                workspaceName: 'CurrentRepo',
                sessions: [
                    { session_id: 's_1', title: 'Current repo work', workspace_name: 'CurrentRepo', is_current_workspace: true, pinned: true, model: 'z-ai/glm-5.3-flash', updated_at: new Date().toISOString() },
                    { session_id: 's_2', title: 'Other repo work', workspace_name: 'OtherRepo', is_current_workspace: false, pinned: false, model: 'deepseek/deepseek-v4.1-flash-1214', updated_at: new Date(Date.now() - 3600000).toISOString() }
                ]
            }, '*')""")
            page.wait_for_timeout(80)
            page.locator(".hd-scope-tab[data-scope='workspace']").click()
            ws_cnt = page.locator("#historyDrawer .hd-row").count()
            page.locator(".hd-scope-tab[data-scope='all']").click()
            all_cnt = page.locator("#historyDrawer .hd-row").count()
            page.locator("#btnCloseDrawer").click()
            record("WB_04_history_drawer_global_filter", ws_cnt == 1 and all_cnt == 2, {"ws_cnt": ws_cnt, "all_cnt": all_cnt})

            # WB_05 (P1-1): New Chat & History Switch while AI is busy -> cancels active run, hides Stop, blocks stale stream!
            p1_1 = page.evaluate("""async () => {
                const tick = (ms = 40) => new Promise(r => setTimeout(r, ms));
                window.__postedMessages.length = 0;
                document.getElementById('btnNewChat').click();
                document.getElementById('promptInput').value = 'Busy session A';
                document.getElementById('btnSend').click();
                const sentA = window.__postedMessages.find(m => m.type === 'sendPrompt');
                const oldSid = sentA ? sentA.sessionId : '';
                window.__postedMessages.length = 0;
                document.getElementById('btnNewChat').click();
                const cancelOnNew = window.__postedMessages.some(m => m.type === 'cancelJob' && m.sessionId === oldSid);
                const stopVisibleOnNew = getComputedStyle(document.getElementById('btnStop')).display !== 'none';
                window.postMessage({ type: 'reefEvent', sessionId: oldSid, data: { event: 'stream', delta: { type: 'text_delta', text: 'STALE_STREAM_LEAK' } } }, '*');
                window.postMessage({ type: 'runDone', sessionId: oldSid, result: { final_text: 'STALE_DONE_LEAK' } }, '*');
                await tick(60);
                const leakedNew = document.getElementById('pane-chat').innerText.includes('STALE_');

                // Now test loading a session while busy
                document.getElementById('promptInput').value = 'Busy session B';
                document.getElementById('btnSend').click();
                const sentB = window.__postedMessages.filter(m => m.type === 'sendPrompt').pop();
                const oldSidB = sentB ? sentB.sessionId : '';
                window.__postedMessages.length = 0;
                window.postMessage({ type: 'sessionLoaded', session: { session_id: 's_loaded', title: 'Loaded', messages: [{ role: 'user', text: 'Old hi' }, { role: 'assistant', text: 'Old reply' }] } }, '*');
                await tick(60);
                const cancelOnLoad = window.__postedMessages.some(m => m.type === 'cancelJob' && m.sessionId === oldSidB);
                const stopVisibleOnLoad = getComputedStyle(document.getElementById('btnStop')).display !== 'none';
                return { cancelOnNew, stopVisibleOnNew, leakedNew, cancelOnLoad, stopVisibleOnLoad };
            }""")
            record(
                "WB_05_p1_1_new_chat_and_switch_while_busy",
                p1_1["cancelOnNew"] and (not p1_1["stopVisibleOnNew"]) and (not p1_1["leakedNew"]) and p1_1["cancelOnLoad"] and (not p1_1["stopVisibleOnLoad"]),
                p1_1,
            )

            # WB_06 (P2-1): 40-turn Blink scroll stability across streaming, steering_applied, auto-dequeue, and hide/show!
            page.set_viewport_size({"width": 380, "height": 760})
            scroll_res = page.evaluate("""() => new Promise((resolve) => {
                const msgs = [];
                for (let i = 1; i <= 40; i++) {
                    msgs.push({ role: 'user', text: 'Turn #' + i + ': Inspect module_' + i + '.rs' });
                    msgs.push({
                        role: 'assistant',
                        text: 'Completed turn #' + i + '.\\n\\n```rust\\nfn f_' + i + '() -> usize { ' + i + ' }\\n```',
                        segments: [{ kind: 'speech', text: 'Completed turn #' + i + '.\\n\\n```rust\\nfn f_' + i + '() -> usize { ' + i + ' }\\n```', isFinal: true }]
                    });
                }
                window.postMessage({ type: 'sessionLoaded', session: { session_id: 'sess_scroll_40', title: '40-Turn Stress', messages: msgs } }, '*');
                setTimeout(() => {
                    const p = document.getElementById('pane-chat');
                    document.getElementById('promptInput').value = 'Live streaming turn';
                    document.getElementById('btnSend').click();
                    setTimeout(() => {
                        p.scrollTop = 1800;
                        const locked = p.scrollTop;
                        let maxDrift = 0;
                        let jumpsToZero = 0;
                        const sample = () => {
                            const st = p.scrollTop;
                            maxDrift = Math.max(maxDrift, Math.abs(st - locked));
                            if (st < 20 && locked > 200) jumpsToZero++;
                        };
                        for (let k = 0; k < 20; k++) {
                            window.postMessage({ type: 'reefEvent', data: { event: 'stream', delta: { type: 'text_delta', text: 'Streaming paragraph ' + k + ' while user reads older history.\\n\\n' } } }, '*');
                        }
                        setTimeout(() => {
                            sample();
                            // Queue a prompt + trigger steering_applied while scrolled up -> MUST NOT yank scroll!
                            document.getElementById('promptInput').value = 'Queued follow-up while scrolled up';
                            document.getElementById('btnSend').click();
                            window.postMessage({ type: 'reefEvent', data: { event: 'steering_applied', queue_item_id: 'q_none', prompt: 'Mid-turn steer while scrolled up' } }, '*');
                            setTimeout(() => {
                                sample();
                                const unreadAfterSteer = document.getElementById('scrollBottomBtn').classList.contains('has-unread');
                                // Complete run -> auto-dequeue fires sendPrompt(nextQ, { preserveScrollIfReading: true }) -> MUST NOT yank scroll!
                                window.postMessage({ type: 'runDone', result: { final_text: 'Finished turn 1' } }, '*');
                                setTimeout(() => {
                                    sample();
                                    const unreadAfterDequeue = document.getElementById('scrollBottomBtn').classList.contains('has-unread');
                                    // Cleanly end auto-dequeued run
                                    window.postMessage({ type: 'runDone', result: { final_text: 'Finished auto-dequeued turn' } }, '*');
                                    setTimeout(() => {
                                        sample();
                                        resolve({ locked: Math.round(locked), maxDrift: Math.round(maxDrift), jumpsToZero, unreadAfterSteer, unreadAfterDequeue, paneOvX: p.scrollWidth > p.clientWidth + 2 });
                                    }, 140);
                                }, 200);
                            }, 60);
                        }, 160);
                    }, 90);
                }, 120);
            })""")
            record(
                "WB_06_p2_1_scroll_stability_stream_steer_dequeue",
                scroll_res["jumpsToZero"] == 0 and scroll_res["maxDrift"] <= 15 and scroll_res["unreadAfterSteer"] and scroll_res["unreadAfterDequeue"] and (not scroll_res["paneOvX"]),
                scroll_res,
            )

            # WB_07 (P2-2, P2-3, P3-1): Retry rewinds without duplicating, delete active resets, cross-workspace banner works!
            p2_p3 = page.evaluate("""async () => {
                const tick = (ms = 50) => new Promise(r => setTimeout(r, ms));
                window.__postedMessages.length = 0;
                window.postMessage({
                    type: 'sessionLoaded',
                    session: {
                        session_id: 'sess_cross_42',
                        title: 'Other Repo Session',
                        workspace_path: 'C:/Projects/OtherRepo',
                        workspace_name: 'OtherRepo',
                        messages: [
                            { role: 'user', text: 'First prompt' },
                            { role: 'assistant', text: 'First answer' },
                            { role: 'user', text: 'Second prompt to retry' },
                            { role: 'assistant', text: 'Bad second answer' }
                        ]
                    }
                }, '*');
                await tick(60);
                const banner = document.getElementById('wsContextBanner');
                const bannerShown = banner && getComputedStyle(banner).display !== 'none' && banner.innerText.includes('OtherRepo');
                const openBtn = banner ? banner.querySelector('.ws-open-folder-btn') : null;
                if (openBtn) openBtn.click();
                const openPosted = window.__postedMessages.some(m => m.type === 'openWorkspaceFolder' && m.path === 'C:/Projects/OtherRepo');

                // Click Retry on second assistant turn
                window.__postedMessages.length = 0;
                const retryBtns = document.querySelectorAll('.retry-msg-btn');
                const lastRetry = retryBtns[retryBtns.length - 1];
                if (lastRetry) lastRetry.click();
                const rewindMsg = window.__postedMessages.find(m => m.type === 'rewindSession');
                // Simulate extension echoing sessionRewound
                if (rewindMsg) {
                    window.postMessage({ type: 'sessionRewound', sessionId: rewindMsg.sessionId, resendPrompt: rewindMsg.resendPrompt, resendPayload: rewindMsg.resendPayload }, '*');
                    await tick(60);
                }
                const userCountAfterRetry = document.querySelectorAll('.turn-user').length;
                window.postMessage({ type: 'runDone', result: { final_text: 'Fresh retried answer' } }, '*');
                await tick(60);

                // Delete active session -> resets to fresh empty chat and hides cross-workspace banner
                window.postMessage({ type: 'sessionDeleted', sessionId: 'sess_cross_42' }, '*');
                await tick(60);
                const emptyAfterDelete = document.querySelectorAll('.turn-user').length === 0 && getComputedStyle(banner).display === 'none';

                // /bugreport slash command copies UX diagnostics without starting an LLM run
                window.__postedMessages.length = 0;
                document.getElementById('promptInput').value = '/bugreport';
                document.getElementById('btnSend').click();
                const bugReportPosted = window.__postedMessages.some(m => m.type === 'copyUxDiagnostics') && !window.__postedMessages.some(m => m.type === 'sendPrompt');

                return {
                    bannerShown,
                    openPosted,
                    rewindTurnIdx: rewindMsg ? rewindMsg.userTurnIndex : -1,
                    userCountAfterRetry,
                    emptyAfterDelete,
                    bugReportPosted
                };
            }""")
            record(
                "WB_07_p2_2_retry_p2_3_delete_p3_1_banner_bugreport",
                p2_p3["bannerShown"] and p2_p3["openPosted"] and p2_p3["rewindTurnIdx"] == 1 and p2_p3["userCountAfterRetry"] == 2 and p2_p3["emptyAfterDelete"] and p2_p3["bugReportPosted"],
                p2_p3,
            )

            # WB_08: Inline <ask_user> XML stream suppression + interactive Skip
            ask_ux = page.evaluate("""async () => {
                const tick = (ms = 50) => new Promise(r => setTimeout(r, ms));
                document.getElementById('btnNewChat').click();
                document.getElementById('promptInput').value = 'Plan upgrade';
                document.getElementById('btnSend').click();
                window.postMessage({ type: 'reefEvent', data: { event: 'stream', delta: { type: 'text_delta', text: 'Need decision:\\n\\n<ask_user>\\n<question>Pick target?</question>\\n<options>\\n<option>a.rs' } } }, '*');
                await tick(60);
                const leakedStream = document.getElementById('pane-chat').innerText.includes('<ask_user');
                window.postMessage({ type: 'runDone', result: { final_text: 'Need decision:\\n\\n<ask_user>\\n<question>Pick target?</question>\\n<options>\\n<option>a.rs</option>\\n<option>b.rs</option>\\n</options>\\n</ask_user>' } }, '*');
                await tick(60);
                const cards = document.querySelectorAll('.ask-card').length;
                const skip = document.querySelector('.ask-skip-btn');
                if (skip) skip.click();
                return { leakedStream, cards, cardsAfterSkip: document.querySelectorAll('.ask-card').length, receipts: document.querySelectorAll('.ask-resolved-receipt').length };
            }""")
            record("WB_08_ask_user_xml_and_skip", (not ask_ux["leakedStream"]) and ask_ux["cards"] == 1 and ask_ux["cardsAfterSkip"] == 0 and ask_ux["receipts"] == 1, ask_ux)

            # WB_09: WCAG contrast across 5 themes + Pixel 2D (wait 220ms for 160ms CSS transitions to settle)
            cr_fails = []
            for cname, tid, acc, bg, style in [
                ("obsidian_std", "obsidian", "", "", "standard"),
                ("crimson_custom", "crimson", "", "#0b1220", "standard"),
                ("daylight_light", "daylight", "", "", "standard"),
                ("custom_ivory_pixel", "obsidian", "#ff3b7f", "#f6f1e7", "pixel"),
                ("emerald_pixel", "emerald", "", "", "pixel"),
            ]:
                page.evaluate("([tid, acc, bg, style]) => window.postMessage({ type: 'themeApplied', themeId: tid, customAccent: acc, customBg: bg, uiStyle: style }, '*')", [tid, acc, bg, style])
                page.wait_for_timeout(240)
                for item in page.evaluate(CONTRAST_JS, [".turn-user .md-body", ".ai-speech-bubble .md-body", "#btnSend", "#mpName", "#permLabel"]):
                    if item["cr"] < 3.0:
                        cr_fails.append({"theme": cname, **item})
            record("WB_09_wcag_contrast_5_themes_and_pixel", len(cr_fails) == 0, {"failures": cr_fails})

            # WB_11 (v1.5.6): Compact scrollable work group (<=190px even with 20 steps!) + Prompt auto-resize capped at 35% of chat height
            compact_and_prompt = page.evaluate("""async () => {
                const tick = (ms = 50) => new Promise(r => setTimeout(r, ms));
                const manyItems = [];
                for (let k = 1; k <= 12; k++) {
                    manyItems.push({ kind: 'thought', text: 'Inspecting step ' + k + '\\n' + 'Long analysis line '.repeat(25), durationMs: 7000 });
                    manyItems.push({ kind: 'tool', name: 'run_script', label: 'Ran python script', ok: true, durationMs: 120 });
                }
                window.postMessage({
                    type: 'sessionLoaded',
                    session: {
                        session_id: 'sess_compact_think',
                        title: 'Long Work Group',
                        messages: [
                            { role: 'user', text: 'Run deep audit' },
                            {
                                role: 'assistant',
                                text: 'Audit finished.',
                                segments: [
                                    { kind: 'work_group', focus: 'Ran python script', durationMs: 153000, items: manyItems },
                                    { kind: 'speech', text: 'Audit finished.', isFinal: true }
                                ]
                            }
                        ]
                    }
                }, '*');
                await tick(70);
                const wg = document.querySelector('.ag-work-group');
                if (wg) wg.open = true;
                await tick(40);
                const wb = document.querySelector('.ag-work-body');
                const wbH = wb ? Math.round(wb.getBoundingClientRect().height) : 0;
                const wbScrollable = wb ? (wb.scrollHeight > wb.clientHeight + 20) : false;

                // Test prompt input auto-resize capped at 35% of .app height
                const appEl = document.querySelector('.app');
                const appH = appEl ? appEl.clientHeight : window.innerHeight;
                const expectedCap = Math.floor(appH * 0.35);
                const inp = document.getElementById('promptInput');
                inp.value = Array.from({ length: 35 }, (_, i) => 'Prompt line #' + (i + 1)).join('\\n');
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                await tick(30);
                const inpH = Math.round(inp.getBoundingClientRect().height);
                const inpScrollable = inp.scrollHeight > inp.clientHeight + 10;
                return { wbH, wbScrollable, appH, expectedCap, inpH, inpScrollable };
            }""")
            record(
                "WB_11_v156_compact_scrollable_thinking_and_35pct_prompt",
                compact_and_prompt["wbH"] > 0
                and compact_and_prompt["wbH"] <= 190
                and compact_and_prompt["wbScrollable"]
                and compact_and_prompt["inpH"] >= compact_and_prompt["expectedCap"] - 8
                and compact_and_prompt["inpH"] <= compact_and_prompt["expectedCap"] + 8
                and compact_and_prompt["inpScrollable"],
                compact_and_prompt,
            )

            record("WB_10_zero_workbench_console_errors", len(console_errs) == 0 and len(page_errs) == 0, {"console": console_errs, "page": page_errs})
            page.close()

            # =================================================================
            # PART 2: SETTINGS PANEL REAL-BROWSER MATRIX (P3-2 + OS Notify + Diag)
            # =================================================================
            sp = browser.new_page(viewport={"width": 780, "height": 760})
            sp_errs, sp_perrs = [], []
            sp.on("console", lambda m: sp_errs.append(m.text) if m.type == "error" else None)
            sp.on("pageerror", lambda e: sp_perrs.append(str(e)))
            sp.goto(f"{BASE}/settings.html", wait_until="networkidle")
            sp.evaluate("(caps) => window.postMessage({ type: 'status', online: true, caps }, '*')", MOCK_CAPS)
            sp.wait_for_timeout(120)

            tab_issues = []
            for sec in ("general", "appearance", "reefy", "models", "keys", "permissions", "tools"):
                sp.locator(f".nav-item[data-sec='{sec}']").click()
                sp.wait_for_timeout(60)
                rep = sp.evaluate("""(sec) => {
                    const pane = document.getElementById('sec-' + sec);
                    return { sec, vis: pane ? pane.classList.contains('active') : false, ovX: pane ? pane.scrollWidth > pane.clientWidth + 4 : false, docOv: document.documentElement.scrollWidth > document.documentElement.clientWidth + 4 };
                }""", sec)
                if (not rep["vis"]) or rep["ovX"] or rep["docOv"]:
                    tab_issues.append(rep)
            record("SP_01_all_7_tabs_layout_780px", len(tab_issues) == 0, {"issues": tab_issues})

            # SP_02 (P3-2): Unified auto-save in General + Test Desktop Notification + Copy UX Diagnostics
            sp.locator(".nav-item[data-sec='general']").click()
            sp.wait_for_timeout(60)
            autosave = sp.evaluate("""() => {
                window.__postedMessages.length = 0;
                const b = document.getElementById('setBudget');
                b.value = '12.5';
                b.dispatchEvent(new Event('change', { bubbles: true }));
                const sh = document.getElementById('setAllowShell');
                sh.checked = false;
                sh.dispatchEvent(new Event('change', { bubbles: true }));
                const sl = document.getElementById('setSttLang');
                sl.value = 'vi';
                sl.dispatchEvent(new Event('change', { bubbles: true }));
                document.getElementById('btnTestDesktopNotify').click();
                document.getElementById('btnCopyUxDiag').click();
                const msgs = window.__postedMessages.slice();
                return {
                    savedBudget: msgs.some(m => m.type === 'saveSettings' && m.silent === true && m.settings && m.settings.daily_budget_usd === 12.5),
                    savedShell: msgs.some(m => m.type === 'saveSettings' && m.silent === true && m.settings && m.settings.allow_worker_shell === false),
                    savedStt: msgs.some(m => m.type === 'saveSettings' && m.silent === true && m.settings && m.settings.stt_language === 'vi'),
                    testedDesktopNotify: msgs.some(m => m.type === 'testDesktopNotification'),
                    copiedDiag: msgs.some(m => m.type === 'copyUxDiagnostics'),
                };
            }""")
            record(
                "SP_02_p3_2_general_autosave_notify_and_diag",
                all(autosave.values()),
                autosave,
            )

            # SP_03: Daylight contrast in Settings (wait 240ms for 160ms CSS transitions to settle)
            sp.evaluate("() => window.postMessage({ type: 'themeApplied', themeId: 'daylight', customAccent: '', customBg: '', uiStyle: 'standard' }, '*')")
            sp.wait_for_timeout(240)
            sp_low = [x for x in sp.evaluate(CONTRAST_JS, [".sec-title", ".sec-sub", ".nav-item.active", ".btn.primary", "#setPromptDeliveryMode"]) if x["cr"] < 3.0]
            record("SP_03_daylight_contrast_settings", len(sp_low) == 0, {"low": sp_low})

            # SP_05 (v1.5.6): External MCP Hub live connected status, discovered tools drawer, Add Server Form, & Inline JSON Config Editor
            sp.locator(".nav-item[data-sec='tools']").click()
            sp.wait_for_timeout(60)
            mcp_ui = sp.evaluate("""async () => {
                const tick = (ms = 40) => new Promise(r => setTimeout(r, ms));
                window.postMessage({
                    type: 'mcpHubList',
                    presets: [{ id: 'memory', title: 'Persistent Memory', description: 'Graph memory', enabled: false }],
                    configured: {
                        'demo-stdio': { command: 'npx', args: ['-y', '@demo/mcp'], env: { DEMO_TOKEN: 'secret' }, disabled: false },
                        'demo-http': { url: 'http://127.0.0.1:9999/mcp', headers: {}, env: {}, disabled: false }
                    },
                    sources: { 'demo-stdio': 'global', 'demo-http': 'workspace' },
                    connected: { 'demo-stdio': { alive: true, transport: 'stdio', tool_count: 3, tools: ['search_docs', 'get_item', 'run_check'] } },
                    cachedToolCounts: { 'demo-stdio': 3 },
                    cachedTools: { 'demo-stdio': ['search_docs', 'get_item', 'run_check'] },
                    configPath: 'C:/Reef/config/mcp_servers.json',
                    rawJson: JSON.stringify({ mcpServers: { 'demo-stdio': { command: 'npx', args: ['-y', '@demo/mcp'] } } }, null, 2)
                }, '*');
                await tick(60);
                const badgeText = document.getElementById('mcpSummaryBadge')?.innerText || '';
                const cardText = document.getElementById('mcpHubCard')?.innerText || '';
                const showsConnected = badgeText.includes('1 connected') && badgeText.includes('2 configured') && cardText.includes('Connected') && cardText.includes('3 discovered tools');

                // Test structured Add Server Form -> Save & Connect
                window.__postedMessages.length = 0;
                document.getElementById('btnToggleMcpForm').click();
                const formOpen = document.getElementById('mcpFormBox').classList.contains('show');
                document.getElementById('mcpNewId').value = 'custom-api';
                document.getElementById('mcpNewTransport').value = 'http';
                document.getElementById('mcpNewTransport').dispatchEvent(new Event('change'));
                document.getElementById('mcpNewCmd').value = 'https://mcp.example.com/sse';
                document.getElementById('mcpNewArgs').value = 'Authorization=Bearer tok123';
                document.getElementById('btnAddCustomMcp').click();
                const formPosted = window.__postedMessages.some(m => m.type === 'addCustomMcp' && m.id === 'custom-api' && m.url === 'https://mcp.example.com/sse' && m.autoTest === true);

                // Test Inline JSON Config Editor (zero file dialog needed!)
                window.__postedMessages.length = 0;
                document.getElementById('btnToggleMcpJson').click();
                const jsonOpen = document.getElementById('mcpJsonBox').classList.contains('show');
                document.getElementById('mcpJsonEditor').value = JSON.stringify({ mcpServers: { 'pasted-srv': { command: 'uvx', args: ['mcp-server-git'] } } }, null, 2);
                document.getElementById('btnSaveMcpJson').click();
                const jsonPosted = window.__postedMessages.some(m => m.type === 'importMcpJson' && m.replace === true && String(m.rawJson || '').includes('pasted-srv'));
                return { badgeText, showsConnected, formOpen, formPosted, jsonOpen, jsonPosted };
            }""")
            record("SP_05_v156_mcp_hub_connected_form_and_inline_json", mcp_ui["showsConnected"] and mcp_ui["formOpen"] and mcp_ui["formPosted"] and mcp_ui["jsonOpen"] and mcp_ui["jsonPosted"], mcp_ui)

            record("SP_04_zero_settings_console_errors", len(sp_errs) == 0 and len(sp_perrs) == 0, {"console": sp_errs, "page": sp_perrs})
            sp.close()
        finally:
            browser.close()
finally:
    httpd.shutdown()
    shutil.rmtree(TMP_HTML_DIR, ignore_errors=True)

summary = {"passed": len(failures) == 0, "total": len(results), "failed_count": len(failures), "failures": failures, "results": results}
print(json.dumps(summary, indent=2, ensure_ascii=False))
sys.exit(0 if len(failures) == 0 else 1)
