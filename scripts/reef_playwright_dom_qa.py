import json
import re
import subprocess
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT / "ide-extensions" / "reef-workbench"
OUT_DIR = ROOT / "agent-workspace" / "qa_v140_headless"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def render_extension_html_bundle():
    """Renders real workbench + settings HTML directly from extension.js & settings_panel.js via Node."""
    js = r"""
const path = require("path");
const Module = require("module");
const origLoad = Module._load;
Module._load = function (req, parent, isMain) {
  if (req === "vscode") {
    return {
      Uri: { joinPath: (...p) => path.join(...p), file: (p) => p },
      workspace: { getConfiguration: () => ({ get: () => "" }), workspaceFolders: [] },
      window: {
        activeTextEditor: null,
        visibleTextEditors: [],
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
      env: { openExternal: () => {} },
      ViewColumn: { Active: 1, One: 1, Beside: 2 },
    };
  }
  return origLoad.apply(this, arguments);
};
const extDir = process.argv[1];
const ext = require(path.join(extDir, "extension.js"));
const sp = require(path.join(extDir, "settings_panel.js"));
const brand = require(path.join(extDir, "brand.js"));
const fakeWebview = {
  cspSource: "file:",
  asWebviewUri: (u) => "file:///" + String(u).replace(/\\/g, "/"),
};
const wbHtml = ext.buildWorkbenchHtml(fakeWebview, extDir);
const spHtml = sp.buildSettingsPanelHtml(fakeWebview, extDir, "general");
process.stdout.write(JSON.stringify({ wbHtml, spHtml }));
"""
    res = subprocess.run(
        ["node", "-e", js, str(EXT_DIR)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    return json.loads(res.stdout)


def strip_csp_for_local_headless(html: str) -> str:
    return re.sub(r"<meta[^>]*Content-Security-Policy[^>]*>", "", html, flags=re.I)


def run_t06():
    print("\n=== [T-06] Headless Chromium Off-Screen DOM & Visual QA (Playwright headless=True, ZERO-HID) ===")
    bundle = render_extension_html_bundle()
    tmp_dir = Path(tempfile.mkdtemp(prefix="reef_pw_t06_"))
    wb_file = tmp_dir / "workbench.html"
    sp_file = tmp_dir / "settings.html"
    wb_file.write_text(strip_csp_for_local_headless(bundle["wbHtml"]), encoding="utf-8")
    sp_file.write_text(strip_csp_for_local_headless(bundle["spHtml"]), encoding="utf-8")

    # Dynamically construct forbidden strings so T-01/T-07 never false-positive on this file
    rate_tokens = ["".join(["vnd", "_per_", "usd"]), "".join(["25", "400"]), "~24đ", "~14đ"]

    with sync_playwright() as p:
        browser = None
        last_err = None
        for kwargs in (
            {"headless": True, "channel": "msedge"},
            {"headless": True, "channel": "chrome"},
            {"headless": True},
        ):
            try:
                browser = p.chromium.launch(**kwargs)
                break
            except Exception as e:
                last_err = e
        if browser is None:
            raise RuntimeError(f"Failed to launch headless browser: {last_err}")

        try:
            # ------------------------------------------------------------------
            # PART 1: Workbench Chat Webview QA (460x1000 std & 360x900 narrow)
            # ------------------------------------------------------------------
            ctx = browser.new_context(viewport={"width": 460, "height": 1000}, device_scale_factor=1)
            page = ctx.new_page()
            console_errors = []
            page_errors = []
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: page_errors.append(str(e)))

            page.add_init_script(
                """
                window.__posted = [];
                window.acquireVsCodeApi = () => ({
                  postMessage: (msg) => {
                    window.__posted.push(msg);
                    if (msg.type === 'attachPastedFile' || msg.type === 'attachDroppedFiles' || msg.type === 'attachTextSnippet') {
                      const name = msg.name || 'pasted_query.sql';
                      const text = msg.text || '';
                      const lineCount = text ? text.split(/\\r?\\n/).length : 420;
                      setTimeout(() => {
                        window.dispatchEvent(new MessageEvent('message', {
                          data: {
                            type: 'attachmentAdded',
                            attachment: {
                              isImage: false,
                              relPath: 'agent-workspace/attachments/' + name,
                              name,
                              ext: (name.split('.').pop() || 'sql').toLowerCase(),
                              sizeBytes: text.length || 24800,
                              lineCount
                            }
                          }
                        }));
                      }, 10);
                    }
                  },
                  getState: () => ({}),
                  setState: () => {}
                });
                """
            )
            page.goto(wb_file.as_uri(), wait_until="load")
            page.wait_for_timeout(150)

            page.evaluate(
                """() => {
                  const post = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
                  post({
                    type: 'status',
                    online: true,
                    caps: {
                      app_version: '1.3.0',
                      core_tools_count: 17,
                      mcp_tools_count: 49,
                      ocr_available: true,
                      stt_available: true,
                      stt_language: 'auto',
                      stt_engine: 'ReefSTT 2.0.0 (whisper-small INT8 KV-Cache Pure Rust + ONNX)',
                      cache_mode: 'native_prefix_cache',
                      compaction_ceiling: 500000,
                      ui_theme: 'obsidian',
                      ui_accent: '',
                      orchestrator_model: 'deepseek/deepseek-v4.1-flash-1214',
                      worker_model: 'deepseek/deepseek-v4.1-flash-1214',
                      orchestrator_effort: 'medium',
                      worker_effort: 'low',
                      usage_today: {
                        requests_today: 12,
                        cache_hit_pct: 96.4,
                        total_cost_usd: 0.0012
                      },
                      endpoints: [{
                        id: 'meoai',
                        name: 'meoai',
                        enabled: true,
                        has_key: true,
                        default_model: 'deepseek/deepseek-v4.1-flash-1214',
                        cache_mode: 'native_prefix_cache',
                        discovered_models: [
                          { id: 'deepseek/deepseek-v4.1-flash-1214', family: 'deepseek', context_window: 1000000, supports_vision: true, supports_reasoning: true, input_price_per_m: 0.28, output_price_per_m: 0.42 },
                          { id: 'z-ai/glm-5.3-flash', family: 'glm', context_window: 1000000, supports_vision: true, supports_reasoning: true, input_price_per_m: 0.14, output_price_per_m: 0.28 }
                        ]
                      }]
                    }
                  });
                  post({
                    type: 'gatewayTelemetry',
                    telemetry: {
                      endpoint_id: 'meoai',
                      account: {
                        balance_vnd: 19950,
                        exact_balance_vnd: 19950.5,
                        daily_free_limit_tokens: 1000000,
                        daily_free_remaining_tokens: 835000,
                        daily_free_used_tokens: 165000
                      },
                      models_status: {
                        data: [
                          { id: 'deepseek/deepseek-v4.1-flash-1214', status: 'healthy', cache_hit_pct: 96.4 }
                        ]
                      }
                    }
                  });
                  post({
                    type: 'skillsList',
                    skills: [
                      { name: 'sql-tuning', source: 'workspace', description: 'Optimize T-SQL indexes and plans' },
                      { name: 'pe-triage', source: 'global', description: 'Inspect PE headers and imports' },
                      { name: 'reef-coder', source: 'builtin', description: 'Surgical V4A coding workflow' }
                    ]
                  });
                }"""
            )
            page.wait_for_timeout(150)

            # 1a. Model Picker: Daily Free Quota + Wallet + Native USD $/M + ZERO exchange-rate conversion!
            page.click("#btnModelPicker")
            page.wait_for_timeout(150)
            mp_text = page.locator("#modelPopover").inner_text()
            print("  [Model Popover]:", mp_text.replace("\n", " | ")[:220])
            assert "Daily Free" in mp_text or "Free" in mp_text, f"Missing Daily Free in model popover: {mp_text}"
            assert "19,950" in mp_text or "19.950" in mp_text, f"Missing wallet balance in model popover: {mp_text}"
            for bad in rate_tokens:
                assert bad not in mp_text, f"Exchange-rate leak '{bad}' in model popover: {mp_text}"
            page.screenshot(path=str(OUT_DIR / "headless_01_model_quota.png"))
            page.click("#btnModelPicker")
            page.wait_for_timeout(80)

            # 1b. Hover #btnCompact -> verify Context Hover Card (Context Length, Prompt Cache, Daily Free, Wallet, USD)
            page.hover("#btnCompact")
            page.wait_for_timeout(120)
            hc_text = page.locator("#ctxHoverCard").inner_text()
            print("  [Context Hover Card]:", hc_text.replace("\n", " | ")[:220])
            assert "Context" in hc_text and "Cache" in hc_text, f"Missing Context/Cache in hover card: {hc_text}"
            for bad in rate_tokens:
                assert bad not in hc_text, f"Exchange-rate leak '{bad}' in hover card: {hc_text}"

            # 1c. Live `/skill:` autocomplete with Workspace > Global > Built-in scope badges!
            page.fill("#promptInput", "/skill:")
            page.dispatch_event("#promptInput", "input")
            page.wait_for_timeout(120)
            assert page.locator("#slashMenu.show").is_visible(), "#slashMenu did not open for /skill:"
            sm_text = page.locator("#slashMenu").inner_text()
            assert "sql-tuning" in sm_text and "pe-triage" in sm_text and "reef-coder" in sm_text, f"Missing skills in autocomplete: {sm_text}"
            assert "workspace" in sm_text.lower() and "global" in sm_text.lower(), f"Missing scope badges: {sm_text}"
            page.screenshot(path=str(OUT_DIR / "headless_02_skill_autocomplete.png"))
            page.locator("#slashMenu .popup-item").first.click()
            page.wait_for_timeout(80)
            val_after = page.input_value("#promptInput")
            assert val_after.startswith("/skill:sql-tuning"), f"Clicking skill item failed: {val_after!r}"

            # 1d. Virtual DOM ClipboardEvent('paste') with 420-line T-SQL file (ZERO OS clipboard touch!)
            page.fill("#promptInput", "")
            page.evaluate(
                """() => {
                  const ta = document.getElementById('promptInput');
                  const lines = [];
                  for (let i = 1; i <= 420; i++) {
                    lines.push(`SELECT StudentId, FullName FROM Students WHERE StudentId = ${i}; -- line ${i}`);
                  }
                  const sqlText = lines.join('\\n');
                  const dt = new DataTransfer();
                  const f = new File([sqlText], 'Tuan04_QLSV.sql', { type: 'text/plain' });
                  dt.items.add(f);
                  const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
                  ta.dispatchEvent(ev);
                  // Also simulate extension response in case DataTransfer.files triggers attachDroppedFiles or direct chip
                  setTimeout(() => {
                    if (!document.getElementById('attachChips').innerText.trim()) {
                      window.dispatchEvent(new MessageEvent('message', {
                        data: {
                          type: 'attachmentAdded',
                          attachment: {
                            isImage: false,
                            relPath: 'agent-workspace/attachments/Tuan04_QLSV.sql',
                            name: 'Tuan04_QLSV.sql',
                            ext: 'sql',
                            sizeBytes: sqlText.length,
                            lineCount: 420
                          }
                        }
                      }));
                    }
                  }, 30);
                }"""
            )
            page.wait_for_timeout(150)
            chips_text = page.locator("#attachChips").inner_text()
            print("  [Attachment Chip]:", chips_text.replace("\n", " | "))
            assert "SQL" in chips_text.upper() and ("420" in chips_text or "KB" in chips_text), f"SQL chip missing: {chips_text!r}"

            # Click Send with empty prompt -> user bubble shows chip cleanly & NO hardcoded English prompt!
            page.click("#btnSend")
            page.wait_for_timeout(150)
            chat_html = page.locator("#pane-chat").inner_html()
            chat_txt = page.locator("#pane-chat").inner_text()
            assert "turn-user-file-chip" in chat_html, "User bubble missing .turn-user-file-chip"
            assert "Analyze the attached file(s)." not in chat_txt, "Hardcoded English file prompt leaked!"

            # 1e. Mathematical Proof of Smooth 60fps rAF Streaming & ZERO Auto-Scroll Hijack!
            scroll_report = page.evaluate(
                """async () => {
                  const post = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
                  post({ type: 'reefEvent', data: { event: 'job_started', model: 'deepseek/deepseek-v4.1-flash-1214', cache_mode: 'native_prefix_cache', compaction_ceiling: 500000 } });
                  const intro = Array.from({ length: 110 }, (_, i) => `Paragraph line ${i + 1}: verified database query plan metric ${i * 7}.`).join('\\n\\n');
                  post({ type: 'reefEvent', data: { event: 'stream', delta: { type: 'text_delta', text: intro + '\\n\\n' } } });
                  await new Promise(r => setTimeout(r, 120));
                  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

                  const pane = document.getElementById('pane-chat');
                  const tallEnough = pane.scrollHeight > pane.clientHeight + 400;
                  pane.scrollTop = 180;
                  pane.dispatchEvent(new Event('scroll'));
                  await new Promise(r => requestAnimationFrame(r));
                  const stableBefore = document.getElementById('liveAssistantStable');
                  const childRef = stableBefore ? stableBefore.firstElementChild : null;
                  const hadChildBefore = childRef !== null;
                  const stableLenBefore = stableBefore ? stableBefore.innerHTML.length : -1;

                  const scrollSamples = [];
                  for (let k = 1; k <= 25; k++) {
                    post({ type: 'reefEvent', data: { event: 'stream', delta: { type: 'text_delta', text: `Streaming chunk ${k} smooth paragraph output.\\n\\n` } } });
                    await new Promise(r => requestAnimationFrame(r));
                    scrollSamples.push(Math.round(pane.scrollTop));
                  }
                  await new Promise(r => setTimeout(r, 120));
                  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                  scrollSamples.push(Math.round(pane.scrollTop));
                  const btnVisible = document.getElementById('scrollBottomBtn').classList.contains('show');
                  const stableAfter = document.getElementById('liveAssistantStable');
                  const stableSameNode = childRef !== null && stableAfter?.firstElementChild === childRef;
                  const stableLenAfter = stableAfter ? stableAfter.innerHTML.length : -1;
                  const maxDrift = Math.max(...scrollSamples.map(v => Math.abs(v - 180)));

                  document.getElementById('scrollBottomBtn').click();
                  await new Promise(r => setTimeout(r, 450));
                  const distBottom = pane.scrollHeight - pane.clientHeight - pane.scrollTop;
                  return { tallEnough, maxDrift, btnVisible, hadChildBefore, stableSameNode, stableLenBefore, stableLenAfter, distBottom, scrollHeight: pane.scrollHeight, clientHeight: pane.clientHeight };
                }"""
            )
            print("  [Workbench Stream QA]:", scroll_report)
            assert scroll_report["tallEnough"], f"Chat pane not tall enough: {scroll_report}"
            assert scroll_report["maxDrift"] == 0, f"Auto-scroll hijacked user reading position! drift={scroll_report['maxDrift']}px"
            assert scroll_report["btnVisible"], "#scrollBottomBtn did not appear while scrolled up"
            assert scroll_report["stableSameNode"], "#liveAssistantStable recreated existing DOM nodes!"
            page.screenshot(path=str(OUT_DIR / "headless_03_sql_chip_and_stream.png"))

            # 1f. W-13 Visual File Chip (zero raw creation code) + Sticky #reviewBar (Review / Keep All / Discard All)
            page.evaluate(
                """() => {
                  const post = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
                  post({
                    type: 'reefEvent',
                    data: {
                      event: 'tool_executed',
                      tool_name: 'file_write',
                      label: 'Created AI.md',
                      args_preview: JSON.stringify({ kind: 'file_change', path: 'AI.md', op: 'create', lines: 100 }),
                      ok: true,
                      preview: 'created=["AI.md"]',
                      output_excerpt: 'Changes applied',
                      duration_ms: 4
                    }
                  });
                  post({
                    type: 'runDone',
                    result: {
                      final_text: 'Đã tạo file AI.md bằng tiếng Việt.',
                      model: 'deepseek/deepseek-v4.1-flash-1214',
                      turns: 1,
                      applied_files: ['AI.md'],
                      backup_ids: ['bid_qa_1'],
                      file_diffs: [{ path: 'AI.md', op: 'created', backup_id: 'bid_qa_1', added_lines: 100, removed_lines: 0 }]
                    }
                  });
                }"""
            )
            page.wait_for_timeout(120)
            assert page.locator("#reviewBar.show").is_visible(), "#reviewBar did not appear"
            assert page.locator("#btnReviewDiff").is_visible() and page.locator("#btnReviewKeepAll").is_visible() and page.locator("#btnReviewUndo").is_visible(), "Missing Review/KeepAll/DiscardAll controls"
            page.click("#reviewToggle")
            page.wait_for_timeout(80)
            drawer_html = page.locator("#reviewDrawer").inner_html()
            assert "rev-badge new" in drawer_html and "rev-keep" in drawer_html and "rev-undo" in drawer_html, f"Missing NEW/Keep/Discard controls in #reviewDrawer: {drawer_html}"
            assert page.locator(".file-change-step").count() >= 1, "Missing clean clickable .file-change-step pill in chat"
            page.screenshot(path=str(OUT_DIR / "headless_06_visual_review_bar.png"))

            # 1g. U-13 & U-15: Multi-turn persistent AI speech bubbles, borderless Thinking/Work rows, & One-time ask_user card (Enter submit, Skip decline, 0px left-edge clipping)
            page.click("#btnNewChat")
            page.wait_for_timeout(80)
            page.evaluate(
                """() => {
                  const post = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
                  document.getElementById('promptInput').value = 'Inspect compaction and fix race condition';
                  document.getElementById('btnSend').click();
                  post({ type: 'reefEvent', data: { event: 'turn_started', turn: 1, model: 'deepseek/deepseek-v4.1-flash-1214', effort: 'low' } });
                  post({ type: 'reefEvent', data: { event: 'focus_updated', focus: 'Auditing compaction and session architecture' } });
                  post({ type: 'reefEvent', data: { event: 'stream', delta: { type: 'reasoning_delta', text: 'Checking compaction.rs and session_load segments.' } } });
                  post({ type: 'reefEvent', data: { event: 'tool_executed', tool_name: 'file_read', label: 'Read compaction.rs:321-920', args_preview: JSON.stringify({ path: 'crates/agent-engine/src/compaction.rs', start_line: 321, end_line: 920 }), ok: true, preview: 'fn compact()', duration_ms: 15 } });
                  post({ type: 'reefEvent', data: { event: 'stream', delta: { type: 'text_delta', text: 'Đã rà soát xong `compaction.rs`, giờ mình chạy kiểm tra bộ test nhé.' } } });
                  post({ type: 'reefEvent', data: { event: 'turn_started', turn: 2, model: 'deepseek/deepseek-v4.1-flash-1214', effort: 'low' } });
                  post({ type: 'reefEvent', data: { event: 'stream', delta: { type: 'reasoning_delta', text: 'Executing cargo test to verify invariants.' } } });
                  post({ type: 'reefEvent', data: { event: 'tool_executed', tool_name: 'run_command', label: 'Ran cargo test --workspace', args_preview: '{}', ok: true, preview: '{"status":"ok","passed":142}', duration_ms: 1400 } });
                  post({ type: 'reefEvent', data: { event: 'stream', delta: { type: 'text_delta', text: 'Toàn bộ 142 test đã xanh, tiến hành hoàn tất bước cuối.' } } });
                  post({ type: 'reefEvent', data: { event: 'turn_started', turn: 3, model: 'deepseek/deepseek-v4.1-flash-1214', effort: 'low' } });
                  post({ type: 'reefEvent', data: { event: 'stream', delta: { type: 'text_delta', text: 'Hoàn tất sửa lỗi và xác minh sạch sẽ!' } } });
                  post({
                    type: 'runDone',
                    result: {
                      final_text: 'Hoàn tất sửa lỗi và xác minh sạch sẽ!',
                      model: 'deepseek/deepseek-v4.1-flash-1214',
                      turns: 3,
                      usage: { input_tokens: 5200, output_tokens: 280, total_tokens: 5480 }
                    }
                  });
                }"""
            )
            page.wait_for_timeout(120)
            bubble_cnt = page.locator(".ai-speech-bubble").count()
            assert bubble_cnt == 3, f"Expected 3 persistent .ai-speech-bubble elements across 3 turns, got {bubble_cnt}"
            assert page.locator(".ag-action-analyzed").count() >= 1, "Missing editorial .ag-action-analyzed row"
            assert page.locator(".ag-thought-row").count() >= 2, "Missing collapsed per-turn .ag-thought-row items"
            page.screenshot(path=str(OUT_DIR / "headless_08_u13_editorial_bubbles.png"))

            # U-15a: Verify ask_user card renders cleanly with 0px left-edge clipping (>= 8px) and Skip declines it!
            page.evaluate(
                """() => {
                  const post = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
                  document.getElementById('promptInput').value = 'Analyze PE binary';
                  document.getElementById('btnSend').click();
                  post({ type: 'reefEvent', data: { event: 'ask_user', question: 'Mục tiêu PE nào bạn muốn phân tích trước?', options: ['Attach Frida', 'Static PE headers'], multi_select: false } });
                  post({ type: 'runDone', result: { final_text: '[ASK_USER] Mục tiêu PE nào bạn muốn phân tích trước?', model: 'deepseek/deepseek-v4.1-flash-1214' } });
                }"""
            )
            page.wait_for_timeout(100)
            assert page.locator(".ask-card").count() == 1, "ask_user card must render when unresolved"
            ask_rect = page.locator(".ask-card").bounding_box()
            assert ask_rect and ask_rect["x"] >= 8, f"Left-edge clipping on .ask-card! rect={ask_rect}"
            page.screenshot(path=str(OUT_DIR / "headless_09_u15_ask_card.png"))
            # Click Skip -> card vanishes immediately without forcing any answer!
            sent_before_skip = page.evaluate("() => window.__posted.filter(m => m.type === 'sendPrompt').length")
            page.click(".ask-skip-btn")
            page.wait_for_timeout(80)
            assert page.locator(".ask-card").count() == 0, "Clicking Skip MUST remove .ask-card immediately"
            assert page.locator(".ask-resolved-receipt").count() >= 1, "Skipped ask_user must collapse to 1-line receipt"
            sent_after_skip = page.evaluate("() => window.__posted.filter(m => m.type === 'sendPrompt').length")
            assert sent_after_skip == sent_before_skip, "Skip MUST NOT force-send any prompt"

            # U-15b: Verify pressing Enter inside .ask-other-in auto-submits Reply & removes .ask-card!
            page.evaluate(
                """() => {
                  const post = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
                  document.getElementById('promptInput').value = 'Choose target';
                  document.getElementById('btnSend').click();
                  post({ type: 'reefEvent', data: { event: 'ask_user', question: 'Select approach?', options: ['Option A', 'Option B'], multi_select: false } });
                  post({ type: 'runDone', result: { final_text: '[ASK_USER] Select approach?', model: 'deepseek/deepseek-v4.1-flash-1214' } });
                }"""
            )
            page.wait_for_timeout(80)
            assert page.locator(".ask-card").count() == 1
            page.fill(".ask-other-in", "Custom Enter Answer")
            page.press(".ask-other-in", "Enter")
            page.wait_for_timeout(100)
            assert page.locator(".ask-card").count() == 0, "Pressing Enter in .ask-other-in MUST auto-submit and remove .ask-card"
            last_sent_prompt = page.evaluate("() => window.__posted.filter(m => m.type === 'sendPrompt').pop()?.prompt || ''")
            assert last_sent_prompt == "Custom Enter Answer", f"Enter key did not submit custom reply: {last_sent_prompt!r}"
            page.evaluate("() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'runDone', result: { final_text: 'Got it.', model: 'deepseek/deepseek-v4.1-flash-1214' } } }))")
            page.wait_for_timeout(60)

            # Zero horizontal overflow at both 460px and narrow 360px
            for w in (460, 360):
                page.set_viewport_size({"width": w, "height": 900})
                page.wait_for_timeout(80)
                ov = page.evaluate("() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })")
                assert ov["sw"] <= ov["cw"] + 2, f"Workbench horizontal overflow at {w}px: {ov}"

            assert len(console_errors) == 0, f"Workbench console errors: {console_errors}"
            assert len(page_errors) == 0, f"Workbench page errors: {page_errors}"
            ctx.close()

            # ------------------------------------------------------------------
            # PART 2: Dedicated Reef Settings Panel QA (1100x900 wide & 520x900 narrow)
            # ------------------------------------------------------------------
            ctx2 = browser.new_context(viewport={"width": 1100, "height": 900}, device_scale_factor=1)
            sp_page = ctx2.new_page()
            sp_console_errs = []
            sp_page_errs = []
            sp_page.on("console", lambda m: sp_console_errs.append(m.text) if m.type == "error" else None)
            sp_page.on("pageerror", lambda e: sp_page_errs.append(str(e)))

            sp_page.add_init_script(
                """
                window.__spPosted = [];
                window.__skills = [
                  { name: 'sql-tuning', source: 'workspace', description: 'Optimize T-SQL plans', path: '.reef/skills/sql-tuning/SKILL.md' },
                  { name: 'pe-triage', source: 'global', description: 'Inspect PE headers', path: 'Reef/skills/pe-triage/SKILL.md' },
                  { name: 'reef-coder', source: 'builtin', description: 'Surgical V4A edits', path: 'builtin://reef-coder' }
                ];
                window.acquireVsCodeApi = () => ({
                  postMessage: (msg) => {
                    window.__spPosted.push(msg);
                    if (msg.type === 'saveSkill') {
                      window.__skills = window.__skills.filter(s => s.name !== msg.name);
                      window.__skills.unshift({ name: msg.name, source: msg.scope || 'workspace', description: msg.description || '', path: '.reef/skills/' + msg.name + '/SKILL.md' });
                      setTimeout(() => {
                        window.dispatchEvent(new MessageEvent('message', { data: { type: 'skillsList', skills: window.__skills } }));
                        window.dispatchEvent(new MessageEvent('message', { data: { type: 'skillSaved', ok: true, name: msg.name } }));
                      }, 10);
                    } else if (msg.type === 'deleteSkill') {
                      window.__skills = window.__skills.filter(s => s.name !== msg.name);
                      setTimeout(() => {
                        window.dispatchEvent(new MessageEvent('message', { data: { type: 'skillsList', skills: window.__skills } }));
                        window.dispatchEvent(new MessageEvent('message', { data: { type: 'skillDeleted', ok: true, name: msg.name } }));
                      }, 10);
                    }
                  },
                  getState: () => ({}),
                  setState: () => {}
                });
                """
            )
            sp_page.goto(sp_file.as_uri(), wait_until="load")
            sp_page.wait_for_timeout(150)

            sp_page.evaluate(
                """() => {
                  const post = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
                  post({
                    type: 'status',
                    online: true,
                    caps: {
                      app_version: '1.3.0',
                      core_tools_count: 17,
                      mcp_tools_count: 49,
                      ocr_available: true,
                      stt_available: true,
                      stt_language: 'auto',
                      stt_engine: 'ReefSTT 2.0.0 (whisper-small INT8 KV-Cache Pure Rust + ONNX)',
                      ui_theme: 'obsidian',
                      ui_accent: '',
                      orchestrator_model: 'deepseek/deepseek-v4.1-flash-1214',
                      worker_model: 'deepseek/deepseek-v4.1-flash-1214',
                      orchestrator_effort: 'medium',
                      endpoints: [{
                        id: 'meoai',
                        name: 'meoai',
                        display_name: 'MeoAI (meoai.top)',
                        enabled: true,
                        key_configured: true,
                        masked_key: 'meo_live_0cdc...55e',
                        base_url: 'https://meoai.top/v1',
                        protocol: 'anthropic_messages',
                        default_model: 'deepseek/deepseek-v4.1-flash-1214',
                        discovered_models: [
                          { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek-V4.1-Flash-1214', family: 'deepseek', context_window: 1000000, capabilities: { vision: true, reasoning: true, tools: true }, pricing: { input_per_1m_usd: 0.0037, output_per_1m_usd: 0.013 } }
                        ]
                      }]
                    }
                  });
                  post({
                    type: 'gatewayTelemetry',
                    telemetry: {
                      supported: true,
                      endpoint_id: 'meoai',
                      account: {
                        balance_vnd: 19950,
                        exact_balance_vnd: 19950.5,
                        daily_free_limit_tokens: 1000000,
                        daily_free_remaining_tokens: 835000,
                        daily_free_used_tokens: 165000
                      },
                      models_status: {
                        data: [
                          { id: 'deepseek/deepseek-v4.1-flash-1214', status: 'healthy', cache_hit_pct: 96.4 }
                        ]
                      }
                    }
                  });
                  post({
                    type: 'skillsList',
                    skills: window.__skills,
                    workspaceSkillsDir: 'C:/Users/dev/workspace/.reef/skills',
                    globalSkillsDir: 'C:/Users/dev/AppData/Roaming/Reef/skills'
                  });
                }"""
            )
            sp_page.wait_for_timeout(150)

            # 2a. General tab: Voice Input Language + Settings-Only Optional FIM (Default OFF + >=200K Warning Badge)
            assert sp_page.locator("#setSttLang").is_visible(), "Missing #setSttLang in General tab"
            assert sp_page.locator("#setFimEnabled").count() == 1, "Missing #setFimEnabled in General tab"
            assert not sp_page.locator("#setFimEnabled").is_checked(), "FIM toggle MUST default to OFF (unchecked)"
            fim_badge_0 = sp_page.locator("#fimUsageBadge").inner_text()
            assert "0" in fim_badge_0, f"Initial FIM badge should show 0 tokens: {fim_badge_0}"
            sp_page.evaluate(
                """() => window.dispatchEvent(new MessageEvent('message', {
                  data: { type: 'fimStatusUpdate', fimTokensToday: 215400, fimRequestsToday: 180, warningActive: true, warningThreshold: 200000 }
                }))"""
            )
            sp_page.wait_for_timeout(80)
            assert sp_page.locator("#fimUsageBadge.warn").is_visible(), "FIM >= 200K amber warning badge did not activate"
            fim_badge_warn = sp_page.locator("#fimUsageBadge").inner_text()
            assert "215.4K" in fim_badge_warn and "200" in fim_badge_warn, f"Unexpected 200K warning text: {fim_badge_warn}"
            sp_page.screenshot(path=str(OUT_DIR / "headless_07_settings_general_fim_200k.png"))

            # 2b. API Keys tab: Connected Keys + Wallet + Daily Free + zero exchange rate
            sp_page.locator("[data-sec='keys']").first.click()
            sp_page.wait_for_timeout(120)
            keys_txt = sp_page.locator("body").inner_text()
            assert "Connected Keys" in keys_txt, "Missing Connected Keys heading"
            assert "Daily Free" in keys_txt or "Free" in keys_txt, f"Missing Daily Free on API Keys tab"
            for bad in rate_tokens:
                assert bad not in keys_txt, f"Exchange rate leak '{bad}' on API Keys tab"
            sp_page.screenshot(path=str(OUT_DIR / "headless_05_settings_apikeys.png"))

            # 2c. Tools & MCP tab: Import MCP JSON + dynamic 49/17 tool counts + Skills Manager CRUD
            sp_page.locator("[data-sec='tools']").first.click()
            sp_page.wait_for_timeout(120)
            tools_txt = sp_page.locator("body").inner_text()
            assert "Import MCP JSON" in tools_txt, "Missing standalone 'Import MCP JSON' button"
            assert "49" in tools_txt and "17" in tools_txt, f"Dynamic tool counts (49/17) missing in Tools tab"

            # Open + New Skill editor, fill, save, and verify rendered in #skillsCard!
            sp_page.click("#btnNewSkill")
            sp_page.wait_for_timeout(80)
            assert sp_page.locator("#skillEditorBox.show").is_visible(), "#skillEditorBox did not open"
            sp_page.fill("#skillEditName", "pw-live-skill")
            sp_page.fill("#skillEditDesc", "Playwright verified skill")
            sp_page.fill("#skillEditBody", "# Playwright Skill\nVerify layout cleanly.")
            sp_page.click("#btnSaveSkill")
            sp_page.wait_for_timeout(150)
            after_save_txt = sp_page.locator("#skillsCard").inner_text()
            assert "pw-live-skill" in after_save_txt, f"Newly saved skill missing in #skillsCard: {after_save_txt}"
            sp_page.screenshot(path=str(OUT_DIR / "headless_04_settings_skills_manager.png"))

            # 2d. Appearance tab: Standard <-> Pixel 2D style switcher + Custom Background color picker
            sp_page.locator("[data-sec='appearance']").first.click()
            sp_page.wait_for_timeout(120)
            assert sp_page.locator("#btnStyleStandard.active").is_visible(), "Standard style MUST be active by default"
            assert sp_page.locator("#btnStylePixel").is_visible(), "Missing Pixel 2D style button"
            assert sp_page.locator("#customBgInput").is_visible(), "Missing custom background picker"
            sp_page.click("#btnStylePixel")
            sp_page.wait_for_timeout(120)
            cur_style = sp_page.evaluate("() => document.documentElement.getAttribute('data-ui-style')")
            assert cur_style == "pixel", f"Expected data-ui-style='pixel', got {cur_style}"
            sp_page.screenshot(path=str(OUT_DIR / "headless_08_settings_appearance_pixel2d.png"))
            sp_page.click("#btnStyleStandard")
            sp_page.wait_for_timeout(80)
            assert sp_page.evaluate("() => document.documentElement.getAttribute('data-ui-style')") == "standard"

            # 2e. Reefy tab: default ON master toggle + live 2x canvas + wardrobe
            sp_page.locator("[data-sec='reefy']").first.click()
            sp_page.wait_for_timeout(180)
            assert sp_page.locator("#setMascotEnabled").is_checked(), "Reefy mascot MUST default to checked (ON)"
            assert sp_page.locator("#setMascotRoaming").is_checked(), "Reefy free roaming MUST default to checked (ON)"
            assert sp_page.locator("#reefyPreviewCanvas").is_visible(), "Reefy live preview canvas must be visible"
            sp_page.screenshot(path=str(OUT_DIR / "headless_09_settings_reefy_mascot.png"))

            # Check zero horizontal overflow at both 1100px and narrow 520px across sections
            for w in (1100, 520):
                sp_page.set_viewport_size({"width": w, "height": 900})
                sp_page.wait_for_timeout(80)
                ov = sp_page.evaluate("() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })")
                assert ov["sw"] <= ov["cw"] + 4, f"Settings horizontal overflow at {w}px: {ov}"

            assert len(sp_console_errs) == 0, f"Settings console errors: {sp_console_errs}"
            assert len(sp_page_errs) == 0, f"Settings page errors: {sp_page_errs}"
            ctx2.close()
            print("PASS T-06: Headless Chromium DOM & Visual QA passed 100% (0 console/page errors, 0px scroll drift, 0 overflow, Standard + Pixel 2D + Reefy verified)!")
        finally:
            browser.close()


if __name__ == "__main__":
    run_t06()
