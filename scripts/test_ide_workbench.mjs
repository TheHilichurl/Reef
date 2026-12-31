import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "..");
const EXT_DIR = path.join(ROOT, "ide-extensions", "reef-workbench");
const THEME_DIR = path.join(ROOT, "ide-extensions", "reef-theme-pack");

// 1. Verify Obsidian + Reef Daylight theme JSON & ZERO IDE color bleed invariants
const themeJson = JSON.parse(
  fs.readFileSync(path.join(THEME_DIR, "themes", "reef-obsidian-dark.json"), "utf8")
);
assert.equal(themeJson.colors["editor.background"], "#090a0d");
assert.equal(themeJson.colors["sideBar.background"], "#0e1015");
assert.equal(themeJson.colors["sideBarSectionHeader.foreground"], "#cbd5e1", "Dark sidebar section headers (OUTLINE/TIMELINE/workspace) MUST be crisp neutral slate, zero color bleed");
assert.equal(themeJson.colors["button.background"], "#2563eb");

const dayJson = JSON.parse(
  fs.readFileSync(path.join(THEME_DIR, "themes", "reef-daylight-paper.json"), "utf8")
);
assert.equal(dayJson.name, "Reef Daylight Paper");
assert.equal(dayJson.type, "light");
assert.equal(dayJson.colors["editor.background"], "#f8fafc");
assert.equal(dayJson.colors["sideBarSectionHeader.foreground"], "#334155", "Light sidebar headers MUST be neutral slate");

// 2. Verify Brand, Zero-Color-Bleed Customizations, WCAG Contrast & Dual-Icon Engine
const brand = require(path.join(EXT_DIR, "brand.js"));
const modelIcons = require(path.join(EXT_DIR, "model_icons.js"));
const iconEngine = require(path.join(EXT_DIR, "icon_engine.js"));
assert.equal(brand.BRAND.name, "Reef");
assert.equal(brand.BRAND.version, "1.5.6", "Brand version must be 1.5.6");
// Verify Custom Background (WCAG auto Dark/Light surface ladder) & Pixel 2D Style
const customDarkBg = brand.resolveTheme("obsidian", "#ff3b7f", "#0b1220", "standard");
assert.equal(customDarkBg.bg, "#0b1220");
assert.equal(customDarkBg.kind, "dark");
assert.equal(customDarkBg.uiStyle, "standard");
assert.equal(brand.buildVscodeColorCustomizations(customDarkBg)["sideBarSectionHeader.foreground"], "#cbd5e1", "Custom dark bg must keep neutral zero-bleed sidebar headers");
const customLightPixel = brand.resolveTheme("obsidian", "", "#f6f1e7", "pixel");
assert.equal(customLightPixel.bg, "#f6f1e7");
assert.equal(customLightPixel.kind, "light", "Warm ivory custom background must auto-flip to light WCAG scale");
assert.equal(customLightPixel.vscodeTheme, "Reef Daylight Paper");
assert.equal(customLightPixel.uiStyle, "pixel");
assert.ok(brand.buildAppIconSvg(customLightPixel, 52).includes('rx="0"'), "Pixel 2D style app emblem must use sharp rx='0' square pixel badge");

// Verify Reefy SDK v6.5 assets & dual-mode engine
const reefySdk = require(path.join(EXT_DIR, "reefy", "ReefCompanionEngine.js"));
assert.equal(reefySdk.ASSET_KEYS.length, 102, "Reefy SDK v6.5 must expose all 102 layered PNG keys");
assert.equal(reefySdk.ALL_STATES.length, 35, "Reefy SDK v6.5 must expose all 35 states (incl. scripting/testing/debugging/analyzing)");
for (const s of ["scripting", "testing", "debugging", "analyzing"]) {
  assert.ok(reefySdk.ALL_STATES.includes(s), `Missing Reefy work state: ${s}`);
}
assert.equal(reefySdk.SKINS_CATALOG.length, 7);
assert.equal(reefySdk.HAIR_CATALOG.length, 4);
assert.equal(reefySdk.COSMETICS_CATALOG.length, 8);
const reefyAssetDir = path.join(EXT_DIR, "reefy", "assets");
for (const k of reefySdk.ASSET_KEYS) {
  assert.ok(fs.existsSync(path.join(reefyAssetDir, `${k}.png`)), `Missing Reefy PNG asset: ${k}.png`);
}
const dummyCanvas = { width: 0, height: 0, getContext: () => null, addEventListener() {}, removeEventListener() {} };
const dummyEngine = new reefySdk.ReefCompanionEngine(dummyCanvas, { skin: "hoodie", hairStyle: "twin_tails", scale: 1 });
dummyEngine.setFacing(-1);
dummyEngine.setWalking(true);
assert.equal(dummyEngine.state.facing, -1);
assert.equal(dummyEngine.state.walking, true);
assert.equal(dummyCanvas.width, 88);
dummyEngine.setScale(2);
assert.equal(dummyCanvas.width, 176);
dummyEngine.destroy();
// T-01: Strictly ZERO FIM keybindings in package.json (Settings-only toggle!)
const pkgJson = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "package.json"), "utf8"));
const badFimKeys = (pkgJson.contributes.keybindings || []).filter((kb) =>
  /fim|inlineComplete|inlineEdit|alt\+\\|ctrl\+i/i.test(`${kb.command} ${kb.key}`)
);
assert.equal(badFimKeys.length, 0, `Forbidden FIM keybinding found: ${JSON.stringify(badFimKeys)}`);
assert.ok(brand.THEME_LIST.length >= 6, "Must ship >= 6 curated themes");
assert.equal(brand.resolveTheme("obsidian", "#cbd5e1").accentFg, "#090a0d", "Light silver accent MUST use dark #090a0d button text");
assert.equal(brand.resolveTheme("obsidian", "#51deff").accentFg, "#090a0d", "Bright cyan accent MUST use dark #090a0d button text");
assert.equal(brand.resolveTheme("obsidian", "#2563eb").accentFg, "#ffffff", "Deep blue accent MUST use white button text");
assert.ok(modelIcons.SUPPORTED_BRANDS.length >= 16, "Must ship >= 16 official AI provider SVGs");
assert.ok(modelIcons.renderModelIcon("deepseek/deepseek-v4.1-flash-1214").includes("#4D6BFE"), "DeepSeek must use official DeepSeek whale SVG");
assert.ok(modelIcons.renderModelIcon("z-ai/glm-5.3-flash").includes("M12.105 2L9.927"), "Z.AI GLM-5 must use official Z.AI SVG");
assert.ok(modelIcons.renderModelIcon("claude-3.7-sonnet").includes("#D97757"), "Claude must use official Anthropic Claude SVG");
assert.equal(modelIcons.resolveProviderKey("gpt-5"), "openai");
assert.equal(modelIcons.resolveProviderKey("gemini-2.5-pro"), "gemini");
assert.equal(modelIcons.resolveProviderKey("qwen3-coder"), "qwen");
assert.equal(modelIcons.resolveProviderKey("grok-3"), "grok");
const emTheme = brand.resolveTheme("emerald", "");
assert.equal(emTheme.accent, "#10b981");
assert.equal(emTheme.bg, "#090a0d", "Dark themes MUST keep neutral obsidian bg (no green/purple cast)");
const emCustom = brand.buildVscodeColorCustomizations(emTheme);
assert.equal(emCustom["sideBarSectionHeader.foreground"], "#cbd5e1", "IDE OUTLINE/TIMELINE/workspace title MUST NOT inherit neon RGB accent");
assert.equal(emCustom["sideBarTitle.foreground"], "#e2e8f0");
assert.equal(emCustom["activityBar.activeBorder"], "#10b981");

const customTheme = brand.resolveTheme("obsidian", "#ff5500");
assert.equal(customTheme.accent, "#ff5500");
const icoBuf = iconEngine.buildIcoBuffer(emTheme, [16, 32]);
assert.equal(icoBuf.readUInt16LE(0), 0);
assert.equal(icoBuf.readUInt16LE(2), 1);
assert.equal(icoBuf.readUInt16LE(4), 2);
const svgLogo = brand.buildAppIconSvg(emTheme, 52);
assert.ok(
  svgLogo.includes("<svg ") && svgLogo.includes("#10b981") && svgLogo.includes("M19.582 8.546"),
  "App icon SVG must use exact coral path"
);
const icoCustom = iconEngine.buildIcoBuffer(customTheme, [16, 32]);
assert.ok(!icoBuf.equals(icoCustom), "Different RGB accents must produce distinct coral .ico pixels");

// 3. Test formatter.js: CRITICAL __in_ regression + XSS hardening + Tables + JSON + Code + Diff
const formatter = require(path.join(EXT_DIR, "formatter.js"));
const multiInlineMd = `
1. \`crates/harness-core/src/crud/mod.rs\` = 16.310 dòng — tách thành (\`fs_ops\`, \`pc_ops\`, \`doc_extract\`, \`ocr_bridge\`, \`git_ops\`, \`bg_proc\`, \`web_fetch\`).
2. Độ phủ test lệch: \`agent-engine/src/lib.rs\` 1.484 dòng chỉ có 1 test; \`mcp-server/src/lib.rs\` 2.089 dòng; \`desktop-app\` 0 test.
3. Nhìn chung: muốn tách \`crud/mod.rs\` hoặc viết test cho \`agent_loop\` không?
`;
const multiHtml = formatter.renderRichMarkdown(multiInlineMd);
assert.ok(!multiHtml.includes("__in_"), "MUST NEVER leak __in_ placeholder tokens!");
assert.ok(!multiHtml.includes("\u0002") && !multiHtml.includes("\uE000") && !multiHtml.includes("\uE001"));
assert.ok(multiHtml.includes("<code>crates/harness-core/src/crud/mod.rs</code>"));
assert.ok(multiHtml.includes("<code>fs_ops</code>") && multiHtml.includes("<code>agent_loop</code>"));

const xssHtml = formatter.renderRichMarkdown(`<script>alert('xss')</script>\n[bad](javascript:alert(1))\n[safe](https://meoai.top/docs)\n<img src=x onerror="alert(2)">`);
assert.ok(!xssHtml.includes("<script>") && !xssHtml.includes("javascript:") && !xssHtml.includes("<img "));
assert.ok(xssHtml.includes('href="https://meoai.top/docs"'));

const tableHtml = formatter.renderRichMarkdown(`| Crate | LOC |\n|---|---:|\n| \`harness-core\` | 22,500 |`);
assert.ok(tableHtml.includes('<table class="md-table">') && tableHtml.includes("22,500"));

const rawJsonHtml = formatter.renderRichMarkdown('{"status":"ok","cache_hit":98.0,"enabled":true}');
assert.ok(rawJsonHtml.includes('class="code-card"') && rawJsonHtml.includes('class="tok-bool"'));

const rustHtml = formatter.renderRichMarkdown("```rust\npub fn add(a: i32, b: i32) -> i32 { // sum\n  a + b\n}\n```");
assert.ok(rustHtml.includes("copy-code-btn") && rustHtml.includes("tok-kw") && rustHtml.includes("tok-cmt"));

const diffHtml = formatter.renderRichMarkdown("```diff\n-old\n+new\n```");
assert.ok(diffHtml.includes("tok-diff-del") && diffHtml.includes("tok-diff-add"));

// 4. Load extension.js with vscode mock and verify clean Reef Workbench + Dedicated Settings Tab HTML!
const Module = require("node:module");
const origLoad = Module._load;
let createdPanels = 0;
let errorToasts = [];
Module._load = function (request, parent, isMain) {
  if (request === "vscode") {
    return {
      Uri: { joinPath: (...parts) => parts.join("/"), file: (p) => p },
      workspace: { getConfiguration: () => ({ get: () => "" }), workspaceFolders: [], asRelativePath: (u) => String(u) },
      window: {
        activeTextEditor: null,
        visibleTextEditors: [],
        onDidChangeActiveTextEditor: () => ({ dispose() {} }),
        onDidChangeTextEditorSelection: () => ({ dispose() {} }),
        createTextEditorDecorationType: () => ({ dispose() {} }),
        showErrorMessage: (m) => errorToasts.push(m),
        showInformationMessage: () => {},
        showWarningMessage: () => Promise.resolve(),
        createWebviewPanel: () => {
          createdPanels += 1;
          let disposed = false;
          let disposeCb = null;
          const panel = {
            webview: {
              cspSource: "vscode-webview://reef",
              asWebviewUri: (u) => String(u),
              html: "",
              postMessage: () => {
                if (disposed) throw new Error("Webview is disposed");
                return Promise.resolve(true);
              },
              onDidReceiveMessage: () => ({ dispose() {} }),
            },
            reveal: () => {
              if (disposed) throw new Error("Webview is disposed");
            },
            onDidDispose: (cb) => { disposeCb = cb; },
            _simulateClose: () => {
              disposed = true;
              if (disposeCb) disposeCb();
            },
            _simulateSuddenDisposeWithoutEvent: () => {
              disposed = true;
            },
          };
          return panel;
        },
      },
      commands: { registerCommand: () => ({ dispose() {} }), executeCommand: () => Promise.resolve() },
      languages: {
        registerCodeLensProvider: () => ({ dispose() {} }),
        registerInlineCompletionItemProvider: () => ({ dispose() {} }),
      },
      EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} dispose() {} },
      CodeLens: class { constructor(range, command) { this.range = range; this.command = command; } },
      WorkspaceEdit: class { replace() {} },
      InlineCompletionItem: class { constructor(insertText, range) { this.insertText = insertText; this.range = range; } },
      OverviewRulerLane: { Left: 1 },
      TextEditorRevealType: { InCenter: 2 },
      env: { clipboard: { writeText: async () => {} } },
      ViewColumn: { One: 1, Beside: 2 },
      ConfigurationTarget: { Global: 1 },
      Range: class { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } },
    };
  }
  return origLoad.apply(this, arguments);
};
const ext = require(path.join(EXT_DIR, "extension.js"));
Module._load = origLoad;

const mockWebview = { cspSource: "vscode-webview://reef", asWebviewUri: (u) => String(u) };
const html = ext.buildWorkbenchHtml(mockWebview, "ext://reef");
assert.ok(html.includes("brand.js") && html.includes("formatter.js") && html.includes("webview.js"));
assert.ok(!html.includes('id="walletBadge"') && !html.includes('id="cacheBadge"'), "Topbar balance & cache pills MUST be hidden from chat topbar");
assert.ok(!html.includes('id="settingsModal"'), "Settings MUST NOT be a cramped popup over chat");
assert.ok(html.includes('id="historyDrawer"') && html.includes('id="historyBackdrop"'), "Must use slide-over history drawer");
assert.ok(html.includes('id="btnSettings"') && html.includes('id="btnModelPicker"') && html.includes('id="btnPermPicker"'));
assert.ok(html.includes('id="floatingTip"') && html.includes('id="ctxHoverCard"'), "Must include viewport-clamped floating tooltip & Context Length hover card");
assert.ok(html.includes("data-tip="), "Must include rich hover tooltips");

// Verify Dedicated Full-Tab Reef Settings Panel (ViewColumn.One) + inline <script> syntax compile check!
const settingsHtml = ext.buildSettingsPanelHtml(mockWebview, "ext://reef", "keys");
assert.ok(settingsHtml.includes("nav-rail") && settingsHtml.includes('data-sec="permissions"') && settingsHtml.includes('data-sec="keys"'));
assert.ok(!settingsHtml.includes('data-sec="usage"') && !settingsHtml.includes('id="sec-usage"'), "Usage tab MUST be removed from Settings");
assert.ok(!settingsHtml.includes("setCompactCap") && !settingsHtml.includes("setNoCacheCap") && !settingsHtml.includes("Exchange Rate"), "Compaction Cap & Exchange Rate inputs MUST be removed");
assert.ok(settingsHtml.includes('id="btnImportMcpJson"') && settingsHtml.includes('id="btnNewSkill"') && settingsHtml.includes('id="setSttLang"'), "Settings must include standalone Import MCP JSON, Skills Manager, and STT Language selector");
assert.ok(settingsHtml.includes('id="btnStyleStandard"') && settingsHtml.includes('id="btnStylePixel"'), "Appearance must include Standard & Pixel 2D style toggles");
assert.ok(settingsHtml.includes('id="customBgInput"') && settingsHtml.includes('id="bgPresets"'), "Appearance must include Custom Background Color picker & presets");
assert.ok(settingsHtml.includes('data-sec="reefy"') && settingsHtml.includes('id="sec-reefy"') && settingsHtml.includes('id="setMascotEnabled"') && settingsHtml.includes('id="reefyPreviewCanvas"'), "Settings must include dedicated Reefy mascot tab with master switch & live preview");
assert.ok(/id="setMascotEnabled"\s+checked/.test(settingsHtml), "Reefy mascot switch MUST default to checked (ON)");
assert.ok(settingsHtml.includes("Daily Free:"), "API Keys settings panel MUST display Daily Free quota telemetry");
const settingsScripts = [...settingsHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
assert.ok(settingsScripts.length >= 1, "Settings HTML must include inline script");
for (const m of settingsScripts) {
  new Function(m[1]); // Throws immediately on any syntax/escape error inside template literal!
}
const idxKeyInput = settingsHtml.indexOf('id="keyInputCard"');
const idxKeysList = settingsHtml.indexOf('id="connectedKeysList"');
assert.ok(idxKeyInput > 0 && idxKeysList > idxKeyInput, "API Keys section MUST place input form on TOP and Connected Keys list on BOTTOM");

const artHtml = ext.buildArtifactPreviewHtml(
  "Architecture Plan",
  "agent-workspace/artifacts/plan.md",
  "# Plan\n\n> [!IMPORTANT] Must keep cache warm\n\nSee [main.rs](file:///workspace/crates/desktop-app/src/main.rs#L42)\n\n```mermaid\ngraph LR\n  A[Client] --> B[Daemon]\n```\n",
  true,
  emTheme
);
assert.ok(artHtml.includes("Content-Security-Policy") && artHtml.includes("Proceed / Approve") && artHtml.includes("<svg "));

// 5. Execute webview.js against the EXACT DOM IDs parsed from real buildWorkbenchHtml(...)!
class FakeClassList {
  constructor(init = []) { this.set = new Set(init); }
  add(...xs) { xs.forEach((x) => this.set.add(x)); }
  remove(...xs) { xs.forEach((x) => this.set.delete(x)); }
  toggle(x, force) {
    if (force === undefined) {
      if (this.set.has(x)) this.set.delete(x); else this.set.add(x);
    } else if (force) this.set.add(x); else this.set.delete(x);
  }
  contains(x) { return this.set.has(x); }
}

class FakeEl {
  constructor(id, attrs = {}) {
    this.id = id;
    this.value = attrs.value || "";
    this.checked = !!attrs.checked;
    this.disabled = false;
    this.textContent = "";
    this._innerHTML = "";
    this.src = "";
    this.style = { setProperty() {} };
    this.attrs = {};
    this.dataset = { ...(attrs.dataset || {}) };
    this.classList = new FakeClassList(attrs.classes || []);
    this.className = "";
    this.title = "";
    this.scrollTop = 0;
    this.scrollHeight = 100;
    this.clientHeight = 100;
    this.listeners = new Map();
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) { this._innerHTML = String(v); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] !== undefined ? this.attrs[k] : null; }
  contains() { return false; }
  addEventListener(ev, fn) {
    if (!this.listeners.has(ev)) this.listeners.set(ev, []);
    this.listeners.get(ev).push(fn);
  }
  click() { (this.listeners.get("click") || []).forEach((fn) => fn({ preventDefault() {}, stopPropagation() {} })); }
  trigger(ev, e = {}) { (this.listeners.get(ev) || []).forEach((fn) => fn(e)); }
  focus() {}
  querySelectorAll() { return []; }
}

const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
const elements = new Map();
for (const id of htmlIds) elements.set(id, new FakeEl(id));

const posted = [];
const winListeners = new Map();
const docListeners = new Map();
const cssProps = {};
const rootStyle = { colorScheme: "", setProperty: (k, v) => { cssProps[k] = v; } };

const rootAttrs = {};
const sandbox = {
  acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(m) }),
  document: {
    documentElement: {
      style: rootStyle,
      setAttribute: (k, v) => { rootAttrs[k] = String(v); },
      getAttribute: (k) => (rootAttrs[k] !== undefined ? rootAttrs[k] : null),
    },
    getElementById: (id) => elements.get(id) || null,
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    querySelectorAll: () => [],
  },
  window: {
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
  },
  setTimeout: (fn) => { fn(); return 1; },
  clearTimeout: () => {},
  setInterval: () => 1,
  clearInterval: () => {},
  console, Date, Math, Number, String, Array, Object, JSON, Set, Map, Buffer, encodeURIComponent, decodeURIComponent,
};
sandbox.globalThis = sandbox;
sandbox.window.ReefFormatter = formatter;
sandbox.window.ReefBrand = brand;
sandbox.window.ReefModelIcons = modelIcons;
sandbox.window.ReefBrand = brand;

vm.runInNewContext(fs.readFileSync(path.join(EXT_DIR, "webview.js"), "utf8"), sandbox, { filename: "webview.js" });
const dispatch = (data) => (winListeners.get("message") || []).forEach((fn) => fn({ data }));

assert.equal(posted[0]?.type, "ready");
const emptyHtml = elements.get("pane-chat").innerHTML;
assert.ok(
  emptyHtml.includes("empty-state-reefy") &&
    emptyHtml.includes("reefCompanionStageSlot") &&
    emptyHtml.includes(">Reefy<") &&
    !emptyHtml.includes("empty-logo"),
  "Empty chat with Reefy enabled must replace Coral logo + Reef with Reefy welcome stage + Reefy label"
);
assert.ok(
  posted.some((m) => m.type === "chatEmptyState" && m.isEmpty === true),
  "Empty chat render must report chatEmptyState(isEmpty=true) to host for Reefy welcome alignment"
);

// Toggling mascot_enabled=false cleanly restores Coral SVG logo + Reef fallback
dispatch({ type: "mascotConfigUpdated", mascotConfig: { mascot_enabled: false }, nativeOverlayActive: true });
const emptyOffHtml = elements.get("pane-chat").innerHTML;
assert.ok(emptyOffHtml.includes("empty-logo") && emptyOffHtml.includes("<svg ") && emptyOffHtml.includes(">Reef<"));
// Re-enable mascot
dispatch({ type: "mascotConfigUpdated", mascotConfig: { mascot_enabled: true }, nativeOverlayActive: false });
assert.ok(elements.get("pane-chat").innerHTML.includes(">Reefy<"));

dispatch({
  type: "status",
  online: true,
  caps: {
    app_version: "5.2.0",
    ui_theme: "obsidian",
    ui_accent: "",
    worker_write_mode: "autonomous_crud",
    safe_cmd_gate: false,
    cache_mode: "native_prefix_cache",
    compaction_ceiling: 500000,
    orchestrator_provider: "meoai",
    orchestrator_model: "deepseek/deepseek-v4.1-flash-1214",
    orchestrator_effort: "high",
    worker_model: "z-ai/glm-5.3-flash",
    worker_effort: "low",
    stt_language: "auto",
    mcp_tools_count: 51,
    core_tools_count: 17,
    ocr_available: true,
    ocr_engine: "ReefOCR 1.0.0",
    endpoints: [
      {
        id: "meoai",
        enabled: true,
        key_configured: true,
        masked_key: "meo_live_0cd....c55e",
        discovered_models: [
          {
            id: "deepseek/deepseek-v4.1-flash-1214",
            name: "DeepSeek-V4.1-Flash-1214",
            family: "deepseek",
            context_window: 1000000,
            pricing: { input_per_1m_usd: 0.0037, output_per_1m_usd: 0.013 },
            capabilities: { vision: true, reasoning: true, tools: true },
          },
          {
            id: "z-ai/glm-5.3-flash",
            name: "GLM-5.3-Flash",
            family: "glm",
            context_window: 200000,
            pricing: { input_per_1m_usd: 0.002, output_per_1m_usd: 0.008 },
            capabilities: { vision: false, reasoning: true, tools: true },
          },
        ],
      },
    ],
  },
});

dispatch({
  type: "gatewayTelemetry",
  refreshedAt: Date.now(),
  telemetry: {
    supported: true,
    endpoint_id: "meoai",
    account: { balance_vnd: 19964, daily_free_remaining_tokens: 500000, daily_free_limit_tokens: 1000000 },
    models_status: { models: [{ id: "deepseek/deepseek-v4.1-flash-1214", status: "operational", cache_hit_rate: 98 }] },
    request_logs: { data: [{ model: "deepseek/deepseek-v4.1-flash-1214", input_tokens: 3900, cache_read_tokens: 3822, output_tokens: 238, status_code: 200 }] },
  },
});
assert.equal(elements.get("mpName").textContent, "DeepSeek-V4.1-Flash-1214");

// 6. Verify Model Picker shows Orchestrator + Complete Daily Free Quota (both remaining > 0 AND 0 / 1.00M with Paid Wallet!)
elements.get("btnModelPicker").click();
assert.ok(posted.some((m) => m.type === "refreshTelemetry"), "Opening Model Picker MUST refresh live telemetry");
const mpopHtml = elements.get("modelPopover").innerHTML;
assert.ok(elements.get("modelPopover").classList.contains("show"));
assert.ok(mpopHtml.includes("Orchestrator") && mpopHtml.includes("Planner + Executor"));
assert.ok(mpopHtml.includes(">Auto<") && mpopHtml.includes(">Med<") && mpopHtml.includes(">Max<") && !mpopHtml.includes("Mặc định"), "Effort labels MUST be unified English (Auto/Off/Low/Med/High/Max)");
assert.ok(mpopHtml.includes("mpop-quota-card") && mpopHtml.includes("19,964 đ"), "Model Picker MUST contain Quota & Balance card");
assert.ok(mpopHtml.includes("Daily Free") && mpopHtml.includes("500.0K") && mpopHtml.includes("1.00M") && mpopHtml.includes("(50%)") && mpopHtml.includes("Free Active"), "Model Picker MUST display Daily Free tokens & percentage");
assert.ok(!mpopHtml.includes("View Usage"), "Usage tab link MUST be removed");

// Critical regression: when daily_free_remaining_tokens === 0 AND balance_vnd > 0, MUST STILL display Daily Free 0 / 1.00M (0%) with width:0% (NEVER hide behind 'Paid wallet active' with fake 100% bar!)
dispatch({
  type: "gatewayTelemetry",
  refreshedAt: Date.now(),
  telemetry: {
    supported: true,
    endpoint_id: "meoai",
    account: { balance_vnd: 19937, daily_free_remaining_tokens: 0, daily_free_limit_tokens: 1000000 },
    models_status: { models: [{ id: "deepseek/deepseek-v4.1-flash-1214", status: "operational", cache_hit_rate: 98 }] },
  },
});
const mpopZeroFreeHtml = elements.get("modelPopover").innerHTML;
assert.ok(mpopZeroFreeHtml.includes("Daily Free") && mpopZeroFreeHtml.includes(">0<") && mpopZeroFreeHtml.includes("1.00M") && mpopZeroFreeHtml.includes("(0%)"), "MUST still display Daily Free 0 / 1.00M (0%) when daily free is exhausted");
assert.ok(mpopZeroFreeHtml.includes("Paid Wallet") && mpopZeroFreeHtml.includes("19,937 đ"), "MUST show Paid Wallet pill and balance alongside exhausted Daily Free");
assert.ok(mpopZeroFreeHtml.includes("width:0%"), "Progress bar MUST reflect actual 0% daily free (NEVER fake 100%)");
assert.ok(elements.get("btnModelPicker").attrs["data-tip"].includes("Free 0/1.00M (0%)"), "Model Picker tooltip MUST include Daily Free quota");

// 7. Verify Clicking Gear Button opens dedicated full-tab Reef Settings (NOT popup)
elements.get("btnSettings").click();
assert.ok(posted.some((m) => m.type === "openSettings" && m.section === "general"), "Gear MUST open dedicated Reef Settings editor tab");

// 8. Verify Slide-Over History Drawer (single-line rows + relative timestamps + Settings footer)
elements.get("btnHistory").click();
assert.ok(elements.get("historyDrawer").classList.contains("show"));
dispatch({
  type: "sessionsList",
  sessions: [
    { session_id: "s1", title: "Refactor workspace for API", model: "deepseek/deepseek-v4.1-flash-1214", message_count: 4, total_cost_usd: 0.0001, updated_at: new Date(Date.now() - 600000).toISOString() },
    { session_id: "s2", title: "Analyze binary file", model: "z-ai/glm-5.3-flash", message_count: 2, total_cost_usd: 0.00005, updated_at: new Date(Date.now() - 86400000 * 3).toISOString() },
  ],
});
const drawerHtml = elements.get("historyDrawer").innerHTML;
assert.ok(drawerHtml.includes("New Conversation") && drawerHtml.includes("hd-row-title") && drawerHtml.includes("10m") && drawerHtml.includes("3d"));
assert.ok(drawerHtml.includes("btnDrawerSettings"), "History Drawer MUST pin Settings in footer");

// 9. Verify selectOrchestrator sync from dedicated Settings tab -> sends Orchestrator prompt cleanly
dispatch({
  type: "selectOrchestrator",
  plannerModel: "deepseek/deepseek-v4.1-flash-1214",
  plannerEffort: "high",
  executorModel: "z-ai/glm-5.3-flash",
  executorEffort: "low",
});
assert.equal(elements.get("mpName").textContent, "Orchestrator");

elements.get("promptInput").value = "Audit crate structure";
elements.get("btnSend").click();
const sentOrch = posted.find((m) => m.type === "sendPrompt");
assert.equal(sentOrch.model, "reef/orchestrator");

// 10. Verify Luxury Shimmer Thinking UI (NO "0ms", NO "(146 chars)" debug box!) + Zero-Flicker In-Place Patching + Clean ask_user Card
const stylesCss = fs.readFileSync(path.join(EXT_DIR, "styles.css"), "utf8");
const actBodyBlock = (stylesCss.match(/\.activity-body\s*\{[\s\S]*?\}/) || [""])[0];
assert.ok(!actBodyBlock.includes("fadeSlideIn"), ".activity-body MUST NOT replay fadeSlideIn animation during streaming");

dispatch({ type: "reefEvent", data: { event: "stream", delta: { type: "reasoning_delta", text: "Checking crate layout carefully." } } });
const liveChatHtml = elements.get("pane-chat").innerHTML;
assert.ok(liveChatHtml.includes("thought-shimmer") && liveChatHtml.includes("thought-prose live") && liveChatHtml.includes('id="liveAssistantTurn"'));
assert.ok(!liveChatHtml.includes("Thought process ("), "MUST NOT show raw debug char count");

// Simulate mounted live DOM nodes and prove subsequent streaming deltas, media_attached, widget_rendered & agent_message NEVER rebuild pane-chat.innerHTML (0 flicker!) AND NEVER auto-scroll pane.scrollTop down!
for (const liveId of ["liveAssistantTurn", "liveCommittedSegments", "liveActivityGroup", "liveActivityBody", "liveFocusText", "liveFocusDur", "liveThoughtWrap", "liveThinkLabel", "liveThoughtProse", "liveToolSteps", "liveSpeechBubble", "liveAssistantBody", "liveAssistantStable", "liveAssistantTail", "liveMediaGallery", "liveWidgetsHost"]) {
  elements.set(liveId, new FakeEl(liveId));
}
elements.get("pane-chat").scrollHeight = 1400;
elements.get("pane-chat").clientHeight = 500;
elements.get("pane-chat").scrollTop = 120; // User is reading near the top!
const htmlSnapshotBeforeDeltas = elements.get("pane-chat").innerHTML;
dispatch({ type: "reefEvent", data: { event: "stream", delta: { type: "reasoning_delta", text: " Inspecting dependencies next." } } });
dispatch({ type: "reefEvent", data: { event: "focus_updated", focus: "Reading Cargo.toml" } });
dispatch({ type: "reefEvent", data: { event: "stream", delta: { type: "text_delta", text: "First completed paragraph with enough detail to stay pinned in the stable prefix container so it never reflows or flickers while later paragraphs stream in smoothly.\n\nDone checking." } } });
dispatch({ type: "reefEvent", data: { event: "media_attached", caption: "Discord Capture", path: "agent-workspace/screenshots/d.png", media_type: "image/png", base64_data: "iVBORw0KGgo=" } });
dispatch({ type: "reefEvent", data: { event: "widget_rendered", widget_id: "wid_1", title: "Live Metric Chart", html: "<svg><rect width='40' height='20'/></svg>", height_px: 260 } });
dispatch({ type: "reefEvent", data: { event: "agent_message", from: "orchestrator", to: "researcher", message: "Audit complete" } });
assert.equal(elements.get("pane-chat").innerHTML, htmlSnapshotBeforeDeltas, "Streaming deltas/media/widgets MUST patch in-place without rebuilding pane-chat.innerHTML");
assert.equal(elements.get("pane-chat").scrollTop, 120, "Streaming new text MUST NEVER drag pane-chat scrollTop down!");
assert.ok(elements.get("scrollBottomBtn").classList.contains("show"), "Jump-to-latest button MUST appear when scrolled above bottom");
assert.ok(elements.get("liveThoughtProse").textContent.includes("Inspecting dependencies next."), "In-place #liveThoughtProse must receive streamed reasoning");
assert.ok(elements.get("liveFocusText").textContent.includes("Agent orchestrator -> researcher"), "In-place #liveFocusText must update on agent_message");
assert.ok(elements.get("liveAssistantStable").innerHTML.includes("First completed paragraph"), "Completed paragraph MUST stay in #liveAssistantStable");
assert.ok(elements.get("liveAssistantTail").innerHTML.includes("Done checking."), "Active tail MUST render in #liveAssistantTail");
assert.ok(elements.get("liveMediaGallery").innerHTML.includes("Discord Capture") && elements.get("liveMediaGallery").innerHTML.includes("data:image/png;base64,"), "Inline #liveMediaGallery must render attached screenshot");
assert.ok(elements.get("liveWidgetsHost").innerHTML.includes("Live Metric Chart") && elements.get("liveWidgetsHost").innerHTML.includes('sandbox="allow-scripts"'), "Inline #liveWidgetsHost must render sandboxed Generative UI iframe");
for (const liveId of ["liveAssistantTurn", "liveCommittedSegments", "liveActivityGroup", "liveActivityBody", "liveFocusText", "liveFocusDur", "liveThoughtWrap", "liveThinkLabel", "liveThoughtProse", "liveToolSteps", "liveSpeechBubble", "liveAssistantBody", "liveAssistantStable", "liveAssistantTail", "liveMediaGallery", "liveWidgetsHost"]) {
  elements.delete(liveId);
}

dispatch({
  type: "reefEvent",
  data: { event: "ask_user", question: "Which crate should I optimize first?", options: ["agent-engine", "llm-client"], multi_select: false },
});
dispatch({
  type: "runDone",
  result: {
    model: "deepseek/deepseek-v4.1-flash-1214",
    turns: 1,
    cache_mode: "native_prefix_cache",
    cache_hit_pct: 98.4,
    last_prompt_tokens: 4200,
    compaction_ceiling: 500000,
    applied_files: ["Cargo.toml"],
    file_diffs: [{ path: "Cargo.toml", added_lines: 2, removed_lines: 1 }],
    backup_id: "bkp_1",
    backup_ids: ["bkp_1"],
    usage: { input_tokens: 4200, output_tokens: 180, total_tokens: 4380, estimated_cost_usd: 0.00005 },
    final_text: "[ASK_USER] Which crate should I optimize first?",
  },
});
const doneChatHtml = elements.get("pane-chat").innerHTML;
assert.ok(!doneChatHtml.includes("Worked 0ms"), "MUST NEVER show Worked 0ms");
assert.ok(!doneChatHtml.includes("Thought process ("), "MUST NOT show raw debug char count when done");
assert.ok(doneChatHtml.includes("thought-prose"), "Finished reasoning must render as clean muted rail prose");
assert.ok(doneChatHtml.includes("ask-opt-row") && doneChatHtml.includes("ask-opt-num") && !doneChatHtml.includes("[ASK_USER]"), "ask_user card must suppress duplicate raw [ASK_USER] fallback text");
assert.ok(elements.get("reviewBar").classList.contains("show") && elements.get("reviewAdd").textContent === "+2");
assert.equal(elements.get("pane-chat").scrollTop, 120, "Finishing a response (runDone) MUST preserve user reading scrollTop!");

// 11. Verify Hovering Context Ring (#btnCompact) shows Context Length + Prompt Cache + Daily Free + Wallet!
elements.get("btnCompact").trigger("mouseenter");
const ctxCardHtml = elements.get("ctxHoverCard").innerHTML;
assert.ok(elements.get("ctxHoverCard").classList.contains("show"), "Hovering context ring MUST open #ctxHoverCard");
assert.ok(ctxCardHtml.includes("Context Length") && ctxCardHtml.includes("4.2K / 500.0K") && ctxCardHtml.includes("98.4% hit"), "Context hover card must display exact token length & prompt cache %");
assert.ok(ctxCardHtml.includes("Daily Free") && ctxCardHtml.includes("0 / 1.00M (0%)") && ctxCardHtml.includes("19,937 đ"), "Context hover card must include Daily Free quota & wallet balance");
elements.get("btnCompact").trigger("mouseleave");
assert.ok(!elements.get("ctxHoverCard").classList.contains("show"));

// 11a. Verify Universal Drag-Drop & Copy-Paste File Attachment (Explorer URI drop, Windows CF_HDROP paste, Copy-as-Path, Large SQL paste, Attachment-only send + User Bubble File Chip!)
assert.ok(html.includes('id="dropOverlay"'), "Chat panel must include full-pane #dropOverlay");
// (a) Drop from VS Code / Explorer via text/uri-list
elements.get("composerBox").trigger("drop", {
  preventDefault() {},
  stopPropagation() {},
  dataTransfer: {
    files: [],
    getData: (k) => (k === "text/uri-list" ? "file:///C:/Users/dev/workspace/Cargo.toml\n" : ""),
  },
});
assert.ok(posted.some((m) => m.type === "attachUris" && m.uris[0].includes("Cargo.toml")), "Dropping URI list must post attachUris");
// (b) Paste Windows Explorer Ctrl+C (empty clipboardData -> CF_HDROP native Rust bridge)
elements.get("promptInput").trigger("paste", {
  preventDefault() {},
  clipboardData: { files: [], items: [], getData: () => "" },
});
assert.ok(posted.some((m) => m.type === "readOsClipboardFiles"), "Pasting Windows Explorer CF_HDROP file must post readOsClipboardFiles");
// (c) Paste Copy-as-Path string
elements.get("promptInput").trigger("paste", {
  preventDefault() {},
  clipboardData: { files: [], items: [], getData: () => '"C:\\Users\\dev\\Downloads\\sample_query.sql"' },
});
assert.ok(posted.some((m) => m.type === "attachPathsIfExist" && m.paths[0].endsWith("sample_query.sql")), "Pasting quoted Windows path must post attachPathsIfExist");
// (d) Paste huge raw T-SQL script (> 6000 chars) -> auto-save & attach as .sql file!
const bigSql = "CREATE DATABASE QLSV;\nGO\nUSE QLSV;\n" + "SELECT * FROM SINHVIEN WHERE MaSV = 'SV01';\n".repeat(180);
elements.get("promptInput").trigger("paste", {
  preventDefault() {},
  clipboardData: { files: [], items: [], getData: () => bigSql },
});
assert.ok(posted.some((m) => m.type === "saveDroppedFile" && m.name.endsWith(".sql") && m.base64.length > 100), "Pasting huge SQL script must auto-save as .sql attachment");
// (e) Simulate attachmentAdded for SQL file -> chip shows SQL + size + lines, and sending with empty textarea works & renders clickable .turn-user-file-chip!
dispatch({
  type: "attachmentAdded",
  attachment: { name: "sample_query.sql", isImage: false, relPath: "agent-workspace/attachments/sample_query.sql", ext: "sql", sizeBytes: 12400, lineCount: 420 },
});
const chipHtml = elements.get("attachChips").innerHTML;
assert.ok(chipHtml.includes("sample_query.sql") && chipHtml.includes("SQL") && chipHtml.includes("12.1 KB") && chipHtml.includes("420L"), "Attachment chip must show name, format tag, size, and line count");
elements.get("promptInput").value = "";
elements.get("btnSend").click();
const sentFileOnly = posted.filter((m) => m.type === "sendPrompt").pop();
assert.ok(sentFileOnly && sentFileOnly.readFiles.includes("agent-workspace/attachments/sample_query.sql"), "Attachment-only send must submit readFiles");
assert.ok(elements.get("pane-chat").innerHTML.includes("turn-user-file-chip") && elements.get("pane-chat").innerHTML.includes("sample_query.sql"), "Sent user bubble must render clickable attached file chip");
// Complete mock run cleanly
dispatch({ type: "runDone", result: { final_text: "Analyzed SQL schema.", model: "deepseek/deepseek-v4.1-flash-1214" } });

// 11b. Verify Offline Rust Voice Input (#btnMic) Start -> Recording -> Stop -> Prompt Insert
assert.ok(html.includes('id="btnMic"'), "Chat composer must include #btnMic voice input button");
elements.get("promptInput").value = "";
elements.get("btnMic").click();
assert.ok(posted.some((m) => m.type === "micStart"), "First #btnMic click must send micStart");
dispatch({ type: "micState", recording: true });
assert.ok(elements.get("btnMic").classList.contains("recording"));
elements.get("btnMic").click();
assert.ok(posted.some((m) => m.type === "micStop"), "Second #btnMic click must send micStop");
dispatch({ type: "micResult", text: "Xin chao Reef", language: "vi", elapsedMs: 320 });
assert.equal(elements.get("promptInput").value, "Xin chao Reef", "micResult must insert offline transcript into promptInput");
assert.ok(!elements.get("btnMic").classList.contains("recording"));

// 12. Verify Reef Settings open -> close -> post-after-dispose -> sudden-dispose -> reopen NEVER throws "Webview is disposed"!
const host = new ext.ReefWorkbenchHost({ extensionUri: "ext://reef" });
const p1 = host.openSettingsPanel("general");
assert.equal(createdPanels, 1);
p1._simulateClose();
assert.equal(host.settingsPanel, null);
// Post to disposed webview must silently no-op (ZERO error toast!)
host.safePost(p1.webview, { type: "status", online: true });
host.postAll({ type: "gatewayTelemetry" });
// Reopen cleanly
const p2 = host.openSettingsPanel("keys");
assert.equal(createdPanels, 2);
// Even if VS Code disposes panel BEFORE onDidDispose fires, reopening must cleanly recover without throwing!
p2._simulateSuddenDisposeWithoutEvent();
const p3 = host.openSettingsPanel("appearance");
assert.equal(createdPanels, 3);
p3._simulateClose();
assert.equal(errorToasts.length, 0, "Closing/reopening Reef Settings MUST NEVER trigger Webview is disposed error toast");

// 13. T-05: Settings-Only Optional FIM Controller (default OFF, smart filter, 64-LRU 0-token prefix continuation, >=200K warning)
const { ReefFimController, shouldTriggerSmartFim } = ext.fimProvider;
let fimDaemonCalls = 0;
let fimWarnedPayload = null;
const fimCtrl = new ReefFimController({
  debounceMs: 0,
  callDaemon: async (_tool, _args) => {
    fimDaemonCalls++;
    return {
      ok: true,
      enabled: true,
      completion: "result = await client.send(req);",
      fim_tokens_today: fimDaemonCalls === 1 ? 1200 : 201400,
      warning_active: fimDaemonCalls > 1,
      warning_triggered: fimDaemonCalls > 1,
      warning_threshold: 200000,
    };
  },
  onWarn200k: (p) => { fimWarnedPayload = p; },
});
assert.equal(fimCtrl.enabled, false, "FIM MUST default to OFF (0 tokens)");
const offRes = await fimCtrl.requestCompletion({
  docId: "file:///a.js", scheme: "file", filePath: "a.js", languageId: "javascript",
  prefix: "const ", suffix: "", linePrefix: "const ", lineSuffix: "", prevLineText: "",
});
assert.equal(offRes, "");
assert.equal(fimDaemonCalls, 0, "Disabled FIM MUST make 0 daemon calls");

// Enable via Settings config -> test Backspace skip, .env skip, forward insert + 0-token prefix continuation
fimCtrl.setConfig({ enabled: true, model: "", warnThreshold: 200000 });
assert.equal(shouldTriggerSmartFim({ enabled: true, scheme: "file", filePath: ".env", linePrefix: "API_KEY=", lineSuffix: "", prevLineText: "", recentlyInsertedText: true }), false);
fimCtrl.noteDocumentChange("file:///a.js", [{ text: "", rangeLength: 1 }]); // Backspace
const bsRes = await fimCtrl.requestCompletion({
  docId: "file:///a.js", scheme: "file", filePath: "a.js", languageId: "javascript",
  prefix: "const ", suffix: "", linePrefix: "const ", lineSuffix: "", prevLineText: "",
});
assert.equal(bsRes, "");
assert.equal(fimDaemonCalls, 0, "Backspace MUST NOT trigger FIM API call");

fimCtrl.noteDocumentChange("file:///a.js", [{ text: " ", rangeLength: 0 }]);
const firstGhost = await fimCtrl.requestCompletion({
  docId: "file:///a.js", scheme: "file", filePath: "a.js", languageId: "javascript",
  prefix: "const ", suffix: "", linePrefix: "const ", lineSuffix: "", prevLineText: "",
});
assert.equal(firstGhost, "result = await client.send(req);");
assert.equal(fimDaemonCalls, 1);

// User types forward along ghost text ("result = ") -> 0-token RAM LRU prefix continuation!
const contGhost = await fimCtrl.requestCompletion({
  docId: "file:///a.js", scheme: "file", filePath: "a.js", languageId: "javascript",
  prefix: "const result = ", suffix: "", linePrefix: "const result = ", lineSuffix: "", prevLineText: "",
});
assert.equal(contGhost, "await client.send(req);");
assert.equal(fimDaemonCalls, 1, "Prefix continuation MUST reuse RAM LRU with 0 API calls!");

// Second distinct prompt crosses >= 200K -> non-blocking warning fires!
const warnGhost = await fimCtrl.requestCompletion({
  docId: "file:///b.js", scheme: "file", filePath: "b.js", languageId: "javascript",
  prefix: "function parse(", suffix: "", linePrefix: "function parse(", lineSuffix: "", prevLineText: "",
});
assert.equal(warnGhost, ""); // noteDocumentChange wasn't called for b.js yet
fimCtrl.noteDocumentChange("file:///b.js", [{ text: "(", rangeLength: 0 }]);
const warnGhost2 = await fimCtrl.requestCompletion({
  docId: "file:///b.js", scheme: "file", filePath: "b.js", languageId: "javascript",
  prefix: "function parse(", suffix: "", linePrefix: "function parse(", lineSuffix: "", prevLineText: "",
});
assert.ok(warnGhost2.length > 0, "FIM MUST NOT be hard-blocked even above 200K");
assert.ok(fimWarnedPayload && fimWarnedPayload.fim_tokens_today >= 200000, "200K warning callback MUST fire");

// 14. T-06 & B-01: Interactive Visual File & Hunk Review (Partial Keep/Discard + CRLF + Live User Edit Fuzzing)
const { computeLineHunks, applyKeepHunkToBaseline, applyDiscardHunkToCurrent } = ext.inlineReview;
const origLines = Array.from({ length: 40 }, (_, i) => `line_${i + 1}_original`);
const modLines = origLines.slice();
modLines[4] = "line_5_NEW_HUNK_1";
modLines[5] = "line_6_NEW_HUNK_1";
modLines[31] = "line_32_NEW_HUNK_2";
modLines[32] = "line_33_NEW_HUNK_2";
const baseCrlf = origLines.join("\r\n"); // Windows CRLF, no trailing newline
const curCrlf = modLines.join("\r\n");

const hunks = computeLineHunks(baseCrlf, curCrlf);
assert.equal(hunks.length, 2, "Must detect exactly 2 independent hunks");
assert.equal(hunks[0].newStart, 4);
assert.equal(hunks[1].newStart, 31);

// Keep ONLY Hunk 1 -> baseline updates so only Hunk 2 remains!
const baseAfterKeep1 = applyKeepHunkToBaseline(baseCrlf, curCrlf, 0);
const remAfterKeep1 = computeLineHunks(baseAfterKeep1, curCrlf);
assert.equal(remAfterKeep1.length, 1, "After keeping Hunk 1, exactly 1 hunk (Hunk 2) must remain");
assert.equal(remAfterKeep1[0].newStart, 31);

// B-01 Fuzz: User manually inserts 2 Vietnamese lines at line 15 while review is open, then Discards Hunk 2!
const userEditedLines = curCrlf.split("\r\n");
userEditedLines.splice(15, 0, "// Ghi chú tiếng Việt 1", "// Ghi chú tiếng Việt 2");
const curWithUserEdit = userEditedLines.join("\r\n");
const hunksWithUserEdit = computeLineHunks(baseAfterKeep1, curWithUserEdit);
const hunk2Idx = hunksWithUserEdit.findIndex((h) => h.newLines.includes("line_32_NEW_HUNK_2"));
assert.ok(hunk2Idx >= 0, "Must dynamically re-locate Hunk 2 after manual user edits");
const afterDiscard2 = applyDiscardHunkToCurrent(baseAfterKeep1, curWithUserEdit, hunk2Idx);
assert.ok(afterDiscard2.includes("line_5_NEW_HUNK_1"), "Kept Hunk 1 MUST survive discarding Hunk 2");
assert.ok(afterDiscard2.includes("// Ghi chú tiếng Việt 1"), "Manual user edits MUST survive discarding Hunk 2");
assert.ok(afterDiscard2.includes("line_32_original") && !afterDiscard2.includes("line_32_NEW_HUNK_2"), "Hunk 2 MUST revert cleanly to original");
assert.ok(afterDiscard2.includes("\r\n"), "Windows CRLF line endings MUST be preserved");

// 15. W-13: Chat UI renders clean clickable .file-change-step (zero raw code) + #reviewBar Keep All / reviewStateUpdated
assert.ok(html.includes('id="btnReviewKeepAll"'), "#reviewBar must include Keep All button");
assert.ok(settingsHtml.includes('id="setFimEnabled"') && settingsHtml.includes('id="fimUsageBadge"'), "Settings General must include Settings-only FIM toggle & 200K warning badge");
dispatch({
  type: "runDone",
  result: {
    final_text: "Đã tạo file AI.md.",
    model: "deepseek/deepseek-v4.1-flash-1214",
    applied_files: ["AI.md"],
    backup_ids: ["bid_1"],
    file_diffs: [{ path: "AI.md", op: "created", backup_id: "bid_1", added_lines: 100, removed_lines: 0 }],
  },
});
assert.ok(elements.get("reviewBar").classList.contains("show"));
assert.ok(elements.get("reviewDrawer").innerHTML.includes("rev-badge new") && elements.get("reviewDrawer").innerHTML.includes("rev-keep"));
dispatch({ type: "reviewStateUpdated", diffs: [] });
assert.ok(!elements.get("reviewBar").classList.contains("show"), "reviewStateUpdated([]) must clear #reviewBar cleanly");

// 16. U-13: 3-Turn Persistent Interleaved AI Speech Bubbles + Editorial Borderless Work Groups (Live + sessionLoaded!)
elements.get("btnNewChat").click();
elements.get("promptInput").value = "Audit compaction and fix bug";
elements.get("btnSend").click();
// Turn 1: reasoning -> speech bubble 1 -> file_read tool
dispatch({ type: "reefEvent", data: { event: "turn_started", turn: 1, model: "deepseek/deepseek-v4.1-flash-1214", effort: "low" } });
dispatch({ type: "reefEvent", data: { event: "stream", delta: { type: "reasoning_delta", text: "Inspecting compaction.rs first." } } });
dispatch({ type: "reefEvent", data: { event: "stream", delta: { type: "text_delta", text: "I will check compaction.rs first." } } });
dispatch({ type: "reefEvent", data: { event: "tool_executed", tool_name: "file_read", label: "Read compaction.rs:321-920", args_preview: JSON.stringify({ path: "crates/agent-engine/src/compaction.rs", start_line: 321, end_line: 920 }), ok: true, preview: "fn compact()", duration_ms: 14 } });
// Turn 2: NEVER erase Turn 1 speech! -> reasoning -> speech bubble 2 -> run_command tool
dispatch({ type: "reefEvent", data: { event: "turn_started", turn: 2, model: "deepseek/deepseek-v4.1-flash-1214", effort: "low" } });
dispatch({ type: "reefEvent", data: { event: "stream", delta: { type: "reasoning_delta", text: "Running cargo test now." } } });
dispatch({ type: "reefEvent", data: { event: "stream", delta: { type: "text_delta", text: "Found the edge case, verifying with tests now." } } });
dispatch({ type: "reefEvent", data: { event: "tool_executed", tool_name: "run_command", label: "Ran cargo test", args_preview: "{}", ok: true, preview: "test result: ok", duration_ms: 1200 } });
// Turn 3: final speech bubble 3
dispatch({ type: "reefEvent", data: { event: "turn_started", turn: 3, model: "deepseek/deepseek-v4.1-flash-1214", effort: "low" } });
dispatch({ type: "reefEvent", data: { event: "stream", delta: { type: "text_delta", text: "All tests pass and compaction is verified." } } });
dispatch({
  type: "runDone",
  result: {
    model: "deepseek/deepseek-v4.1-flash-1214",
    turns: 3,
    final_text: "All tests pass and compaction is verified.",
    usage: { input_tokens: 4500, output_tokens: 300, total_tokens: 4800 },
  },
});
const multiTurnHtml = elements.get("pane-chat").innerHTML;
const speechBubbleMatches = multiTurnHtml.match(/class="ai-speech-bubble"/g) || [];
assert.equal(speechBubbleMatches.length, 3, `Expected ALL 3 persistent .ai-speech-bubble elements across 3 turns, got ${speechBubbleMatches.length}`);
assert.ok(multiTurnHtml.includes("I will check compaction.rs first."), "Turn 1 spoken bubble MUST survive Turn 2 & runDone!");
assert.ok(multiTurnHtml.includes("Found the edge case, verifying with tests now."), "Turn 2 spoken bubble MUST survive Turn 3 & runDone!");
assert.ok(multiTurnHtml.includes("All tests pass and compaction is verified."), "Turn 3 final spoken bubble MUST render!");
assert.ok(multiTurnHtml.includes("ag-action-analyzed") && multiTurnHtml.includes("compaction.rs") && multiTurnHtml.includes("#L321-920"), "file_read must render editorial Analyzed [svg] compaction.rs #L321-920 row");
assert.ok(!multiTurnHtml.includes("Turn 2 · Low"), "Raw 'Turn 2 · Low' noise MUST NOT appear in focus header");

// Verify sessionLoaded with U-13 backend segments preserves all 3 interleaved speech bubbles identically!
dispatch({
  type: "sessionLoaded",
  session: {
    session_id: "sess_u13_reload",
    title: "U13 Reload Check",
    model: "deepseek/deepseek-v4.1-flash-1214",
    messages: [
      { role: "user", text: "Audit compaction and fix bug" },
      {
        role: "assistant",
        text: "Final reloaded conclusion.",
        segments: [
          { kind: "work_group", items: [{ kind: "thought", text: "T1 think" }, { kind: "tool", name: "file_read", label: "Read lib.rs:10-40", ok: true }] },
          { kind: "speech", text: "Reloaded turn 1 bubble.", isFinal: false },
          { kind: "work_group", items: [{ kind: "tool", name: "run_command", label: "Ran cargo check", ok: true }] },
          { kind: "speech", text: "Reloaded turn 2 bubble.", isFinal: false },
          { kind: "speech", text: "Final reloaded conclusion.", isFinal: true },
        ],
      },
    ],
  },
});
const reloadedHtml = elements.get("pane-chat").innerHTML;
assert.equal((reloadedHtml.match(/class="ai-speech-bubble"/g) || []).length, 3, "sessionLoaded MUST preserve all 3 interleaved .ai-speech-bubble cards");
assert.ok(reloadedHtml.includes("Reloaded turn 1 bubble.") && reloadedHtml.includes("Reloaded turn 2 bubble.") && reloadedHtml.includes("Final reloaded conclusion."));

// Verify runError / Stop preserves already-spoken bubbles & work_groups intact!
elements.get("promptInput").value = "Long streaming task";
elements.get("btnSend").click();
dispatch({ type: "reefEvent", data: { event: "stream", delta: { type: "text_delta", text: "Partial milestone update before user clicked Stop." } } });
dispatch({ type: "runError", error: "Cancelled by user" });
const afterStopHtml = elements.get("pane-chat").innerHTML;
assert.ok(afterStopHtml.includes("Partial milestone update before user clicked Stop."), "Stop/runError MUST preserve already-spoken bubbles!");
assert.ok(afterStopHtml.includes("ag-error-notice") && afterStopHtml.includes("Stopped by user."), "Stop/runError must append clean inline status notice");

// 17. U-15: One-Time Ephemeral ask_user Card (Skip button present, auto-dismissed on sending any new prompt!)
elements.get("promptInput").value = "Start RE task";
elements.get("btnSend").click();
dispatch({
  type: "reefEvent",
  data: { event: "ask_user", question: "Which PE target should I analyze?", options: ["Attach Frida", "Static inspect"], multi_select: false },
});
dispatch({ type: "runDone", result: { final_text: "[ASK_USER] Which PE target should I analyze?", model: "deepseek/deepseek-v4.1-flash-1214" } });
const askOpenHtml = elements.get("pane-chat").innerHTML;
assert.ok(askOpenHtml.includes('class="ask-card"') && askOpenHtml.includes('class="ask-skip-btn"') && askOpenHtml.includes('class="ask-dismiss-x"'), "Unresolved ask_user card must render Skip & X decline controls");
// Sending any prompt via bottom #promptInput MUST immediately resolve & collapse the ask_user card!
elements.get("promptInput").value = "Just inspect static headers instead";
elements.get("btnSend").click();
dispatch({ type: "runDone", result: { final_text: "Done static inspection.", model: "deepseek/deepseek-v4.1-flash-1214" } });
const askClosedHtml = elements.get("pane-chat").innerHTML;
assert.ok(!askClosedHtml.includes('class="ask-card"'), "ask_user interactive card MUST vanish once user sends a follow-up prompt!");
assert.ok(askClosedHtml.includes('class="ask-resolved-receipt"'), "Resolved ask_user card must collapse into compact 1-line receipt");

// 18. U-14: Webview-side Live UI Driver Bridge (driverAction: newChat, domAudit)
posted.length = 0;
dispatch({ type: "driverAction", requestId: "req_u14_1", action: "domAudit", payload: {} });
const drvAudit = posted.find((m) => m.type === "driverResult" && m.requestId === "req_u14_1");
assert.ok(drvAudit && drvAudit.ok && drvAudit.audit && drvAudit.audit.askCardsOpen === 0, "driverAction domAudit must return live DOM telemetry");

// 19. Reefy Companion Bridge v6.5, Pixel 2D Style Sync & Cross-Pane Roaming
assert.ok(html.includes('id="reefCompanionPerchSlot"') && html.includes('id="reefCompanionOverlaySlot"'), "Workbench HTML must reserve perch & overlay companion mount slots");
assert.ok(html.includes("ReefCompanionEngine.js"), "Workbench HTML must include ReefCompanionEngine.js for standalone fallback");
const cb = sandbox.window.ReefCompanionBridge;
assert.ok(cb && cb.SPEC_VERSION === "6.5.0" && cb.ACCENT_KEY_HEX === "#FF3B7F", "ReefCompanionBridge v6.5.0 must be exposed on window");
assert.equal(cb.getState().mascotEnabled, true, "Reefy mascot must default to enabled (true)");
assert.equal(cb.getState().mounted, false, "In Node VM without real canvas/Image, fallback remains safely unmounted");

// Test theme accent + custom background + Pixel 2D style sync + live Harness lifecycle -> 31-state transitions
const seenCompanionStates = [];
const unsubCompanion = cb.onStateChange((snap) => seenCompanionStates.push(`${snap.zone}:${snap.placement}:${snap.state}:${snap.accentHex}`));
dispatch({ type: "themeApplied", themeId: "crimson", customAccent: "", customBg: "#0b1220", uiStyle: "pixel" });
assert.equal(cb.getState().themeId, "crimson");
assert.equal(cb.getState().accentHex, brand.resolveTheme("crimson", "", "#0b1220", "pixel").accent);
assert.equal(rootAttrs["data-ui-style"], "pixel", "themeApplied(uiStyle='pixel') must activate data-ui-style='pixel' on html");
assert.equal(cssProps["--bg"], "#0b1220", "themeApplied(customBg='#0b1220') must apply custom background hex");
dispatch({ type: "themeApplied", themeId: "obsidian", customAccent: "", customBg: "", uiStyle: "standard" });
assert.equal(rootAttrs["data-ui-style"], "standard", "Switching back to standard must restore data-ui-style='standard'");

cb.mount({ onMount() {}, onStateChange() {}, onUnmount() {} }, { placement: "perch", zone: "chat" });
assert.equal(elements.get("reefCompanionPerchSlot").getAttribute("data-companion-mounted"), "true", "Mounting perch companion must activate #reefCompanionPerchSlot");
elements.get("promptInput").value = "Search and patch module";
elements.get("btnSend").click();
assert.equal(cb.getState().state, "thinking_1");
dispatch({ type: "reefEvent", data: { event: "tool_executed", tool_name: "grep_search", label: "Searched pattern", ok: true, duration_ms: 12 } });
assert.equal(cb.getState().state, "search_1");
dispatch({ type: "reefEvent", data: { event: "tool_executed", tool_name: "apply_patch", label: "Edited lib.rs", ok: true, duration_ms: 420 } });
assert.equal(cb.getState().state, "coding_1");
dispatch({ type: "reefEvent", data: { event: "tool_executed", tool_name: "run_cmd", label: "Ran cargo check", ok: true, duration_ms: 950 } });
assert.equal(cb.getState().state, "building");
dispatch({ type: "reefEvent", data: { event: "mascot_action", state: "deploying", zone: "statusbar", bubble: "Đang đóng gói bản release!" } });
assert.equal(cb.getState().state, "deploying", "mascot_action event must steer Reefy animation directly");
assert.equal(cb.getState().zone, "statusbar", "mascot_action event must steer Reefy pane zone directly");
assert.equal(cb.getState().focus, "Đang đóng gói bản release!", "mascot_action event must steer Reefy speech bubble directly");
dispatch({ type: "runDone", result: { final_text: "Patched and verified.", model: "deepseek/deepseek-v4.1-flash-1214" } });
assert.equal(cb.getState().state, "idle_stand");

// Verify Reefy polish invariants (customizable 64-240px size, +2px pixel bubble, no "Pinned here for 1m~", M1 poke vs M2 feed/headpat, backdrop close)
const stageSrc = fs.readFileSync(path.join(EXT_DIR, "reefy", "reefy-stage.mjs"), "utf8");
assert.ok(!stageSrc.includes("Pinned here for 1m~"), "Drag-drop must NOT display 'Pinned here for 1m~' notification");
assert.ok(stageSrc.includes("font-size:13.5px") && stageSrc.includes("font-size:13px"), "Reefy speech bubble font must be bumped +2px (13.5px standard / 13px pixel)");
assert.ok(stageSrc.includes("resolveMascotPx") && stageSrc.includes("202"), "Reefy stage must support customizable 64-240px size with 102/202 defaults");
assert.ok(stageSrc.includes("reefy-menu-backdrop"), "M2 menu must mount full-viewport click-outside backdrop so clicks over iframes always dismiss menu");
assert.ok(stageSrc.includes("Feed Taiyaki") && stageSrc.includes("Headpat") && stageSrc.includes("Cho ăn Taiyaki") && !stageSrc.includes('"Tea Break"') && !stageSrc.includes('"Power Nap"'), "M2 menu must restrict user actions to bilingual Feed & Headpat only (idle animations run autonomously)");
assert.ok(stageSrc.includes("routeAroundObstacles") && stageSrc.includes("evadeObstaclesNow") && stageSrc.includes("reefy-ghost") && stageSrc.includes("REEFY_I18N"), "reefy-stage.mjs must support 2D obstacle detour pathfinding, ghost-through fallback, and bilingual VI/EN speech bank");
assert.ok(stageSrc.includes("border-radius:0;background:var(--px-bg)"), "Reefy speech bubble must use authentic 2D pixel bubble styling");
const engineSdk = require(path.join(EXT_DIR, "reefy", "ReefCompanionEngine.js"));
assert.equal(engineSdk.resolveDisplayPx(1), 102);
assert.equal(engineSdk.resolveDisplayPx(2), 202);
assert.equal(engineSdk.resolveDisplayPx(148), 148);
assert.equal(engineSdk.resolveDisplayPx(30), 64);
assert.equal(engineSdk.resolveDisplayPx(999), 240);
const engineSrc = fs.readFileSync(path.join(EXT_DIR, "reefy", "ReefCompanionEngine.js"), "utf8");
assert.ok(engineSrc.includes("onPoke") && engineSrc.includes("onPokeAnnoyed") && engineSrc.includes("onHoverStart") && engineSrc.includes("onIdleTransition"), "ReefCompanionEngine must support M1 poke, hover, and autonomous idle transitions");
const extSrc = fs.readFileSync(path.join(EXT_DIR, "extension.js"), "utf8");
assert.ok(extSrc.includes("tool_call_start") && extSrc.includes("Phân tích ") && extSrc.includes("Phát hiện lỗi trong") && extSrc.includes("_resolveReefyLang") && extSrc.includes("uiObstructions"), "extension.js must relay bilingual Analyze/Work/Discovery/Error micro-reactions, reasoning language guard, and UI obstructions");
assert.ok(extSrc.includes("_focusFileRangeForReefy") && extSrc.includes("_isConnectivityError") && extSrc.includes("_buildContextualStarterBubble") && extSrc.includes("_buildContextualDoneBubble"), "extension.js must auto-reveal read/edit file lines, build contextual dialogue, and collapse Reefy on network/model failure");
assert.ok(stageSrc.includes("findExplorerFileRowRect") && stageSrc.includes("findEditorLineRect") && stageSrc.includes("repositionBubbleToViewport") && stageSrc.includes('addEventListener("offline"'), "reefy-stage.mjs must track Explorer file rows, Editor line numbers, dynamic bubble clamping, and offline dead collapse");

// Verify connectivity drop collapses fallback companion to `dead` and recovers cleanly
dispatch({ type: "reefyConnectivity", offline: true, reason: "ECONNREFUSED" });
assert.equal(cb.getState().state, "dead", "Network/model disconnect must collapse Reefy into `dead` state");
dispatch({ type: "reefyConnectivity", offline: false });
assert.equal(cb.getState().state, "expr_happy", "Reconnection must revive Reefy into `expr_happy`");

posted.length = 0;
cb.roamTo("editor", { file: "crates/agent-engine/src/lib.rs", lineStart: 42 });
assert.equal(cb.getState().zone, "editor");
assert.equal(elements.get("reefCompanionPerchSlot").getAttribute("data-companion-mounted"), "false", "When roaming to editor, in-chat perch slot hides cleanly while overlay activates");
assert.equal(elements.get("reefCompanionOverlaySlot").getAttribute("data-companion-mounted"), "true");
assert.ok(posted.some((m) => m.type === "companionRoam" && m.zone === "editor"), "roamTo('editor') must notify Extension Host cross-pane relay");
dispatch({ type: "companionZoneChanged", zone: "explorer", state: "search_1" });
assert.equal(cb.getState().zone, "explorer");
assert.equal(cb.getState().state, "search_1");

cb.unmount();
unsubCompanion();
assert.equal(cb.getState().mounted, false);
assert.equal(elements.get("reefCompanionPerchSlot").getAttribute("data-companion-mounted"), "false");
assert.equal(elements.get("reefCompanionOverlaySlot").getAttribute("data-companion-mounted"), "false");
assert.ok(seenCompanionStates.length >= 6, "Companion state listeners must receive full lifecycle transitions");

// 20. Verify Zero-Dependency Local RFC-6455 ReefyWsBridge Handshake & Bidirectional JSON!
const { ReefyWsBridge } = require(path.join(EXT_DIR, "reefy_ws_bridge.js"));
const wsBridge = new ReefyWsBridge({
  getInitialSnapshot: () => ({ uiStyle: "standard", config: { mascot_enabled: true } }),
});
const wsPort = await wsBridge.start();
assert.ok(wsPort > 0, "ReefyWsBridge must bind an ephemeral 127.0.0.1 port");
if (typeof WebSocket === "function") {
  const gotSnap = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("WS snapshot timeout")), 4000);
    const cli = new WebSocket(`ws://127.0.0.1:${wsPort}/?token=${wsBridge.token}`);
    cli.addEventListener("message", (ev) => {
      clearTimeout(t);
      const parsed = JSON.parse(String(ev.data));
      cli.close();
      resolve(parsed);
    });
    cli.addEventListener("error", (e) => { clearTimeout(t); reject(e); });
  });
  assert.equal(gotSnap.type, "snapshot");
  assert.equal(gotSnap.config.mascot_enabled, true);
}
wsBridge.dispose();

// 21. Verify Zero-Flash Startup Bootstrap, Zero Brand Leaks Outside API Keys & Effort Sub-Line (No Model Truncation)
const diskSys = ext.readSystemConfigSync(path.join(EXT_DIR, "..", ".."));
assert.equal(typeof diskSys, "object");
const customBoot = {
  online: true,
  themeId: "crimson",
  customAccent: "#ff4d6d",
  customBg: "#0b1220",
  uiStyle: "pixel",
  mascotConfig: { mascot_enabled: true, mascot_hair: "high_ponytail", mascot_scale: 136, mascot_lang: "en" },
  caps: { ui_theme: "crimson", ui_accent: "#ff4d6d", ui_bg: "#0b1220", ui_style: "pixel", daily_budget_usd: 9.5, mascot_hair: "high_ponytail", mascot_scale: 136, mascot_lang: "en" },
};
const bootWbHtml = ext.buildWorkbenchHtml(mockWebview, "ext://reef", customBoot);
assert.ok(bootWbHtml.includes('data-ui-style="pixel"') && bootWbHtml.includes("--bg:#0b1220") && bootWbHtml.includes("--accent:#ff4d6d"), "Workbench HTML must stamp saved theme/bg/style synchronously on frame 0 (zero FOUC)");
assert.ok(bootWbHtml.includes('id="reef-bootstrap"') && bootWbHtml.includes('"mascot_hair":"high_ponytail"'), "Workbench HTML must embed JSON bootstrap payload");

const bootSpHtml = ext.buildSettingsPanelHtml(mockWebview, "ext://reef", "reefy", customBoot);
assert.ok(bootSpHtml.includes('data-ui-style="pixel"') && bootSpHtml.includes("--bg: #0b1220") && bootSpHtml.includes("--accent: #ff4d6d"), "Settings HTML must stamp saved theme/bg/style synchronously on frame 0 (zero FOUC)");
assert.ok(bootSpHtml.includes('id="reef-settings-bootstrap"') && bootSpHtml.includes('"daily_budget_usd":9.5'), "Settings HTML must embed JSON bootstrap payload");

// Ensure third-party provider brand never leaks into Settings footer, Models list, or Model Popover quota card
const spSrc = fs.readFileSync(path.join(EXT_DIR, "settings_panel.js"), "utf8");
const wvSrc = fs.readFileSync(path.join(EXT_DIR, "webview.js"), "utf8");
assert.ok(spSrc.includes('"v" + B.BRAND.version') && !spSrc.includes('"Connected · v"') && !spSrc.includes('caps.orchestrator_provider || "Connected"'), "Settings footer must show only version v1.5.4 (no Connected text or third-party brand)");
assert.ok(extSrc.includes("settings-gear-dark.svg") && extSrc.includes("panel.iconPath"), "Reef Settings editor tab must set gear iconPath");
assert.ok(wvSrc.includes("<span>API Quota</span>") && !wvSrc.includes('caps.orchestrator_provider) || "API Quota"'), "Model Popover quota card must show brand-free API Quota");
assert.ok(wvSrc.includes('class="mpop-title-col"') && wvSrc.includes('class="mpop-eff-sub"'), "Model row must place Effort below title on collapsed rows so model name never truncates");
assert.ok(spSrc.includes('id="setNotifyOnComplete"') && spSrc.includes('id="setNotifySound"') && spSrc.includes('id="btnTestNotifySound"'), "Settings General tab must include completion notification & sound toggles + test sound button");
assert.ok(wvSrc.includes("playCompletionChime") && wvSrc.includes('case "playNotifySound"'), "Webview must synthesize completion chime on playNotifySound");
assert.ok(extSrc.includes("_notifyTaskComplete") && extSrc.includes("_telemetryFailStreak >= 3"), "extension.js must notify with sound on completion and debounce background telemetry failures before collapsing Reefy");

// 22. v1.5.3 Everyday Polish: 50-100 Turn DOM Cache, Edit/Rewind, Pin/Rename/Export, Smart @mentions, MCP Test+ENV & Recipe/Schedule Forms
const cssSrc = fs.readFileSync(path.join(EXT_DIR, "styles.css"), "utf8");
assert.ok(cssSrc.includes("content-visibility: auto") && wvSrc.includes("m._cachedHtml") && wvSrc.includes("m._cachedKey"), "Chat must cache completed message HTML and use content-visibility: auto for 50-100 turn performance");
assert.ok(wvSrc.includes("edit-user-btn") && wvSrc.includes("user-edit-box") && wvSrc.includes('type: "rewindSession"'), "User messages must support inline Edit & Rewind");
assert.ok(wvSrc.includes("pin-sess") && wvSrc.includes("rename-sess") && wvSrc.includes("export-sess"), "History drawer must expose Pin, Rename, and Export Markdown actions");
assert.ok(wvSrc.includes("SPECIAL_MENTIONS") && wvSrc.includes('id: "problems"') && wvSrc.includes('id: "symbol:"') && extSrc.includes('case "resolveSpecialMention"'), "Smart @mention must support @git, @problems, @folder:, and @symbol:");
assert.ok(spSrc.includes('id="btnTestAllMcp"') && spSrc.includes("test-mcp-btn") && spSrc.includes("mcp-preset-env") && spSrc.includes('id="mcpNewEnv"'), "MCP Hub UI must support Test/Health live badges and ENV inputs");
assert.ok(spSrc.includes('id="btnNewRecipe"') && spSrc.includes('id="btnNewSchedule"') && spSrc.includes('id="recipeEditorBox"') && spSrc.includes('id="schedEditorBox"'), "Settings Tools tab must provide inline New Recipe and New Schedule forms");

// 23. v1.5.3 Reliability & Steering: Stop force-abort watchdog, interactive Queue (Send now / Edit / Remove), Direct mode setting, & steering_applied inline bubble
assert.ok(spSrc.includes('id="setPromptDeliveryMode"') && spSrc.includes('prompt_delivery_mode'), "Settings General tab must include Queue/Direct prompt delivery mode selector");
assert.ok(wvSrc.includes("queue-send-now") && wvSrc.includes("queue-edit-btn") && wvSrc.includes("steerItemNow") && wvSrc.includes('d.event === "steering_applied"'), "Webview must support interactive queued prompts with Send now mid-turn steering and inline steer bubble");
assert.ok(extSrc.includes('case "steerPrompt"') && extSrc.includes("forceStopTimer") && extSrc.includes("_activeRuns"), "Extension must wire steerPrompt RPC and guaranteed 1.5s force-abort watchdog on cancelJob");
assert.ok(wvSrc.includes("state.stopping") && wvSrc.includes("syncBusyButtons"), "Stop button must show Stopping... feedback and allow force cancel on second click");

// Behavioral VM test for Queue vs Direct steering & Stop keeping queued items intact
elements.get("btnNewChat").click();
posted.length = 0;
elements.get("promptInput").value = "Long running refactor task";
elements.get("btnSend").click();
assert.ok(posted.some((m) => m.type === "sendPrompt" && m.prompt === "Long running refactor task"));
// While busy in default Queue mode, sending another prompt adds to #queueBar with Send now button
elements.get("promptInput").value = "Also update unit tests";
elements.get("btnSend").click();
assert.ok(elements.get("queueBar").classList.contains("show"), "Sending while busy in Queue mode must populate #queueBar");
assert.ok(elements.get("queueBar").innerHTML.includes("Also update unit tests") && elements.get("queueBar").innerHTML.includes("queue-send-now"), "Queued item must show Send now action");
// Receiving steering_applied renders live mid-turn notice without wiping current work
dispatch({ type: "reefEvent", data: { event: "steering_applied", queue_item_id: "q_test_1", prompt: "Also update unit tests", read_files: [] } });
assert.ok(elements.get("pane-chat").innerHTML.includes("steer-inline-bubble") && elements.get("pane-chat").innerHTML.includes("Sent mid-turn"), "steering_applied must render visible mid-turn steer bubble");
// Clicking Stop transitions to Stopping... and sends cancelJob, then runError clears busy while keeping queue intact
posted.length = 0;
elements.get("btnStop").click();
assert.ok(posted.some((m) => m.type === "cancelJob" && !m.force), "First Stop click must post graceful cancelJob");
elements.get("btnStop").click();
assert.ok(posted.some((m) => m.type === "cancelJob" && m.force === true), "Second Stop click while stopping must escalate to force cancelJob");
dispatch({ type: "runError", error: "Cancelled by user" });
assert.ok(elements.get("queueBar").classList.contains("show") && elements.get("queueBar").innerHTML.includes("Also update unit tests"), "Stopping an active run must keep queued prompts intact for user to send or edit");
// Switch to Direct mode -> sending while busy posts steerPrompt immediately
dispatch({ type: "status", online: true, caps: { prompt_delivery_mode: "direct" } });
posted.length = 0;
elements.get("promptInput").value = "Start second task";
elements.get("btnSend").click();
elements.get("promptInput").value = "Use async channels instead";
elements.get("btnSend").click();
assert.ok(posted.some((m) => m.type === "steerPrompt" && m.prompt === "Use async channels instead"), "Direct mode while busy must immediately post steerPrompt");
dispatch({ type: "runDone", result: { final_text: "Done.", model: "deepseek/deepseek-v4.1-flash-1214" } });

// 24. v1.5.3 Defense-in-depth: raw <ask_user> XML fallback renders as interactive card + scroll stability invariants
assert.ok(cssSrc.includes("overflow-anchor: none"), "Chat pane MUST set overflow-anchor: none to prevent Blink scroll jumps");
assert.ok(wvSrc.includes("chat-turn-slot") && wvSrc.includes("lastKnownScrollTop") && wvSrc.includes("parseInlineAskUserXml"), "Webview must reconcile chat turn slots incrementally and normalize raw <ask_user> XML");
elements.get("btnNewChat").click();
elements.get("promptInput").value = "Plan upgrade";
elements.get("btnSend").click();
dispatch({
  type: "runDone",
  result: {
    final_text: "Cần bạn chốt 1 điểm:\n\n<ask_user>\n<question>Ý bạn là file nào?</question>\n<options>\n<option>src/core.lua</option>\n<option>loader.lua</option>\n</options>\n</ask_user>",
    model: "deepseek/deepseek-v4.1-flash-1214",
  },
});
const xmlNormalizedHtml = elements.get("pane-chat").innerHTML;
assert.ok(xmlNormalizedHtml.includes('class="ask-card"') && xmlNormalizedHtml.includes("src/core.lua"), "Raw <ask_user> XML fallback must render as interactive .ask-card");
assert.ok(!xmlNormalizedHtml.includes("&lt;ask_user&gt;") && !xmlNormalizedHtml.includes("<question>"), "Raw <ask_user> XML tags must NEVER leak into rendered chat text");

// 25. v1.5.4 Startup Theme Sync, Per-Install Pipe Isolation, Single Shortcut Dedup & Global History + Auto-Resume
assert.ok(extSrc.includes("syncWorkbenchColorsIfDrifted") && extSrc.includes("scopedPipeForRoot") && extSrc.includes("caps.config_root"), "extension.js must isolate per-install daemons and reconcile IDE/chat theme drift on boot");
assert.ok(extSrc.includes("syncDesktopShortcut: false"), "Automatic startup icon sync must NEVER overwrite Desktop/Start Menu shortcuts");
assert.ok(extSrc.includes("last_workspace_session_id") && extSrc.includes("autoResumed: true"), "extension.js must auto-resume the workspace's most recent conversation on boot");
const iconEngSrc = fs.readFileSync(path.join(EXT_DIR, "icon_engine.js"), "utf8");
assert.ok(iconEngSrc.includes("legacyDeskLnk") && iconEngSrc.includes("${brand.BRAND.name} IDE.lnk"), "icon_engine.js must standardize on Reef IDE.lnk and remove legacy Reef.lnk duplicates");

// Verify Global History Drawer scope tabs (All vs This Workspace), cross-workspace badge, and safe autoResumed guard
elements.get("btnNewChat").click();
dispatch({
  type: "sessionsList",
  sessions: [
    { session_id: "s_here", title: "Current Repo Work", workspace_name: "Reef_IDE", is_current_workspace: true, updated_at: new Date().toISOString() },
    { session_id: "s_other", title: "Other Project Audit", workspace_name: "OtherApp", is_current_workspace: false, updated_at: new Date().toISOString() },
  ],
});
const hdGlobalHtml = elements.get("historyDrawer").innerHTML;
assert.ok(hdGlobalHtml.includes("All (2)") && hdGlobalHtml.includes("This Workspace (1)"), "History drawer must show All & This Workspace scope counts");
assert.ok(hdGlobalHtml.includes("hd-ws-badge") && hdGlobalHtml.includes("OtherApp"), "Cross-workspace conversation must render workspace badge pill");
// autoResumed loads cleanly when chat is empty
dispatch({
  type: "sessionLoaded",
  autoResumed: true,
  session: { session_id: "s_here", title: "Current Repo Work", messages: [{ role: "user", text: "Resumed prompt" }, { role: "assistant", text: "Resumed answer." }] },
});
assert.ok(elements.get("pane-chat").innerHTML.includes("Resumed answer."), "Auto-resume must populate empty chat on workspace open");
// Late autoResumed must NEVER overwrite an already-populated chat
dispatch({
  type: "sessionLoaded",
  autoResumed: true,
  session: { session_id: "s_other", title: "Stale Late Resume", messages: [{ role: "user", text: "Should not overwrite" }] },
});
assert.ok(!elements.get("pane-chat").innerHTML.includes("Should not overwrite"), "Late autoResumed event must never clobber existing chat messages");

// 26. v1.5.4 Sticky Active Model & Effort Persistence across IDE restarts
assert.ok(extSrc.includes('case "setActiveModel":') && extSrc.includes("active_model: payload.active_model"), "extension.js must persist active_model & active_effort to system.toml");
assert.ok(wvSrc.includes("setActiveModelAndEffort(mid, curEff, true)") && wvSrc.includes("state.caps.active_model"), "webview.js must persist model clicks and restore caps.active_model on startup instead of dropping to models[0]");

// 27. v1.5.5 UX Hardening — All 9 UX Bugs + Native OS Desktop Notification + UX Diagnostics
// P1-1: New Chat while busy cancels active run, clears Stop button, and drops late events from old sessionId
elements.get("btnNewChat").click();
posted.length = 0;
elements.get("promptInput").value = "Long streaming task in session A";
elements.get("btnSend").click();
const sentA = posted.find((m) => m.type === "sendPrompt");
assert.ok(sentA && sentA.sessionId, "sendPrompt must carry sessionId");
const oldSid = sentA.sessionId;
posted.length = 0;
elements.get("btnNewChat").click();
assert.ok(posted.some((m) => m.type === "cancelJob" && m.sessionId === oldSid), "P1-1: New Chat while busy MUST cancel active run");
assert.equal(elements.get("btnStop").style.display, "none", "P1-1: Stop button must hide immediately after New Chat");
// Late delta & runDone tagged with oldSid must be silently dropped and NEVER leak into the new session!
dispatch({ type: "reefEvent", sessionId: oldSid, data: { event: "stream", delta: { type: "text_delta", text: "LEAKED_OLD_TOKEN" } } });
dispatch({ type: "runDone", sessionId: oldSid, result: { final_text: "LEAKED_OLD_FINAL" } });
assert.ok(!elements.get("pane-chat").innerHTML.includes("LEAKED_OLD_"), "P1-1: Late events from old sessionId MUST NOT leak into new chat");

// P1-2: setModelEffort must be cleanly decoupled from setActiveModel
assert.ok(extSrc.includes('case "setModelEffort":') && !extSrc.includes('case "setActiveModel":\n        case "setModelEffort":'), "P1-2: setModelEffort must not fall through into setActiveModel");

// P1-3b: Multi-window ReefyWsBridge coexistence in reefy-bridges.json
const { ReefyWsBridge: MultiWinBridge } = require(path.join(EXT_DIR, "reefy_ws_bridge.js"));
const osMod = require("node:os");
const tmpBridgeDir = fs.mkdtempSync(path.join(osMod.tmpdir(), "reef-bridges-test-"));
const legacyBridgePath = path.join(tmpBridgeDir, "reefy-bridge.json");
const multiBridgesPath = path.join(tmpBridgeDir, "reefy-bridges.json");
const brA = new MultiWinBridge({ bridgeFilePath: legacyBridgePath, workspacePath: "C:\\Work\\ProjAlpha", workspaceName: "ProjAlpha" });
const brB = new MultiWinBridge({ bridgeFilePath: legacyBridgePath, workspacePath: "C:\\Work\\ProjBeta", workspaceName: "ProjBeta" });
const [portA, portB] = await Promise.all([brA.start(), brB.start()]);
assert.ok(portA > 0 && portB > 0 && portA !== portB, "P1-3b: Two windows must bind distinct ephemeral ports");
const reg1 = JSON.parse(fs.readFileSync(multiBridgesPath, "utf8"));
const vals1 = Object.values(reg1.entries || {});
assert.equal(vals1.length, 2, "P1-3b: Both concurrent windows must coexist in reefy-bridges.json");
assert.ok(vals1.some((e) => e.workspaceName === "ProjAlpha" && e.port === portA));
assert.ok(vals1.some((e) => e.workspaceName === "ProjBeta" && e.port === portB));
brA.dispose();
const reg2 = JSON.parse(fs.readFileSync(multiBridgesPath, "utf8"));
const vals2 = Object.values(reg2.entries || {});
assert.equal(vals2.length, 1, "P1-3b: Closing Window A must remove only Window A and leave Window B alive");
assert.equal(vals2[0].workspaceName, "ProjBeta");
brB.dispose();
try { fs.rmSync(tmpBridgeDir, { recursive: true, force: true }); } catch {}

// P2-1: steering_applied while scrolled up must preserve user scrollTop and mark unread badge
elements.get("btnNewChat").click();
elements.get("promptInput").value = "Turn 1";
elements.get("btnSend").click();
dispatch({ type: "runDone", result: { final_text: "Long reply 1" } });
elements.get("promptInput").value = "Turn 2 busy";
elements.get("btnSend").click();
elements.get("pane-chat").scrollHeight = 5000;
elements.get("pane-chat").clientHeight = 600;
elements.get("pane-chat").scrollTop = 900;
dispatch({ type: "reefEvent", data: { event: "steering_applied", queue_item_id: "q_scroll", prompt: "Steer while reading" } });
assert.equal(elements.get("pane-chat").scrollTop, 900, "P2-1: steering_applied MUST NOT yank scrollTop when user is reading above");
assert.ok(elements.get("scrollBottomBtn").classList.contains("has-unread"), "P2-1: scrollBottomBtn must highlight unread state");
dispatch({ type: "runDone", result: { final_text: "Turn 2 done" } });

// P2-2: Retry button posts rewindSession with userTurnIndex & resendPayload (no duplicate user message)
assert.ok(wvSrc.includes('type: "rewindSession"') && wvSrc.includes("resendPayload") && extSrc.includes("resendPayload: msg.resendPayload || null"), "P2-2: Retry must rewind session cleanly with resendPayload");

// P2-3: Deleting currently active session resets chat cleanly
dispatch({ type: "sessionLoaded", session: { session_id: "sess_del_me", title: "To Delete", messages: [{ role: "user", text: "Hi" }, { role: "assistant", text: "Will be deleted" }] } });
assert.ok(elements.get("pane-chat").innerHTML.includes("Will be deleted"));
dispatch({ type: "sessionDeleted", sessionId: "sess_del_me" });
assert.ok(!elements.get("pane-chat").innerHTML.includes("Will be deleted"), "P2-3: Deleting active session must close and reset open chat");

// P2-4: Empty window getWorkspaceRoot() falls back to neutral %APPDATA%\Reef\scratch, NEVER configRoot!
const emptyWsRoot = ext.getWorkspaceRoot();
assert.ok(emptyWsRoot.toLowerCase().endsWith(path.join("reef", "scratch")), `P2-4: Empty window must resolve to neutral Reef/scratch dir, got: ${emptyWsRoot}`);

// P3-1: Cross-workspace banner renders when loaded session workspace differs from current workspace
dispatch({ type: "status", online: true, caps: {}, workspacePath: "C:\\Projects\\CurrentRepo", workspaceName: "CurrentRepo", isEmptyWindow: false });
dispatch({ type: "sessionLoaded", session: { session_id: "sess_cross", title: "Other Repo Chat", workspace_path: "C:\\Projects\\OtherRepo", workspace_name: "OtherRepo", messages: [{ role: "user", text: "Hi" }, { role: "assistant", text: "Hello" }] } });
assert.equal(elements.get("wsContextBanner").style.display, "flex", "P3-1: Cross-workspace session must show #wsContextBanner");
assert.ok(elements.get("wsContextBanner").innerHTML.includes("OtherRepo") && elements.get("wsContextBanner").innerHTML.includes("Open Folder"), "P3-1: Banner must display original workspace and Open Folder action");
assert.ok(extSrc.includes('case "openWorkspaceFolder":'), "P3-1: extension.js must handle openWorkspaceFolder command");

// P3-2 + Diagnostics + Native OS Desktop Notifications
assert.ok(spSrc.includes('$("setBudget").addEventListener("change"') && spSrc.includes('$("setAllowShell").addEventListener("change"') && spSrc.includes('$("setSttLang").addEventListener("change"'), "P3-2: Settings General controls must auto-save on change");
assert.ok(spSrc.includes('id="btnCopyUxDiag"') && wvSrc.includes('"/bugreport"') && extSrc.includes('case "copyUxDiagnostics":'), "UX Diagnostics button and /bugreport command must be wired");
assert.ok(spSrc.includes('id="btnTestDesktopNotify"') && extSrc.includes("_sendOsDesktopNotification") && !extSrc.slice(extSrc.indexOf("_notifyTaskComplete("), extSrc.indexOf("async refreshStatus(")).includes("showInformationMessage"), "Task completion notifications must use native Windows OS desktop toast, NEVER in-IDE showInformationMessage");

// 28. v1.5.6 Unlimited Tool Turns, Upgraded MCP Hub (Connected/Form/Inline JSON), Compact Scrollable Thinking, 35% Prompt & Rich Reefy Animations
assert.ok(
  spSrc.includes('id="mcpFormBox"') &&
    spSrc.includes('id="mcpJsonBox"') &&
    spSrc.includes('id="mcpJsonEditor"') &&
    spSrc.includes('id="mcpSummaryBadge"') &&
    spSrc.includes('id="btnSaveMcpJson"') &&
    spSrc.includes('id="btnMergeMcpJson"'),
  "Settings Tools & MCP tab must provide live connected summary, inline Add/Edit form, and direct JSON config editor"
);
assert.ok(
  cssSrc.includes("max-height: 176px") && cssSrc.includes("max-height: 112px") && cssSrc.includes("max-height: 35vh"),
  "CSS must cap thinking/work groups with compact internal scroll and allow prompt input up to 35% height"
);
assert.ok(
  wvSrc.includes("function autoResizePrompt()") && wvSrc.includes("totalH * 0.35"),
  "webview.js must dynamically resize #promptInput up to 35% of chat height"
);
assert.ok(
  extSrc.includes("_pickVariedWorkState(") && extSrc.includes("_throttleBusyZone(") && extSrc.includes('"scripting"') && extSrc.includes('"debugging"'),
  "extension.js must rotate Reefy work animations cleanly and throttle rapid cross-pane walking"
);

console.log("ALL REEF v1.5.6 WORKBENCH, UX HARDENING, MCP HUB FORM/JSON, COMPACT THINKING, 35% PROMPT & REEFY TESTS PASSED (100%)");
