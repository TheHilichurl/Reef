/**
 * Reef — Dedicated Full-Tab Settings Panel (Opens in Center Editor ViewColumn.One)
 * Left Navigation Rail + Spacious Right Content Cards.
 * Zero cramped chat popup, NO Usage tab (quota lives in Model Picker), NO Compaction/Exchange inputs.
 */
const vscode = require("vscode");
const brand = require("./brand.js");

function buildSettingsPanelHtml(webview, extensionUri, initialSection = "general", initialBootstrap = null) {
  const brandUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "brand.js"));
  const iconsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "model_icons.js"));
  const reefyMapUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "reefy", "reefy_asset_map.js")
  );
  const reefyEngineUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "reefy", "ReefCompanionEngine.js")
  );
  const reefyAssetsUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "reefy", "assets")
  );
  const csp = `default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource} 'unsafe-inline'; img-src ${webview.cspSource} data:;`;
  const safeInit = String(initialSection || "general").replace(/[^a-z_-]/gi, "") || "general";
  const boot = initialBootstrap && typeof initialBootstrap === "object" ? initialBootstrap : {};
  const initTheme = brand.resolveTheme(
    boot.themeId || (boot.caps && boot.caps.ui_theme) || "obsidian",
    boot.customAccent !== undefined ? boot.customAccent : (boot.caps && boot.caps.ui_accent) || "",
    boot.customBg !== undefined ? boot.customBg : (boot.caps && boot.caps.ui_bg) || "",
    boot.uiStyle || (boot.caps && boot.caps.ui_style) || "standard"
  );
  const safeBootJson = JSON.stringify({
    online: !!boot.online,
    themeId: initTheme.id,
    customAccent: initTheme.customAccent || "",
    customBg: initTheme.customBg || "",
    uiStyle: initTheme.uiStyle || "standard",
    mascotConfig: boot.mascotConfig || null,
    caps: boot.caps || null,
  }).replace(/</g, "\\u003c");

  return `<!DOCTYPE html>
<html lang="en" data-ui-style="${initTheme.uiStyle}" data-theme-kind="${initTheme.kind}">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${brand.BRAND.name} Settings</title>
  <style>
    :root {
      color-scheme: ${initTheme.kind === "light" ? "light" : "dark"};
      --bg: ${initTheme.bg};
      --panel: ${initTheme.panel};
      --card: ${initTheme.card};
      --subcard: ${initTheme.subcard};
      --input: ${initTheme.input};
      --border: ${initTheme.border};
      --border-hi: ${initTheme.borderHi};
      --accent: ${initTheme.accent};
      --accent-hover: ${initTheme.accentHover};
      --accent-fg: ${initTheme.accentFg || "#ffffff"};
      --sky: ${initTheme.sky};
      --sky-bright: ${initTheme.skyBright};
      --text: ${initTheme.text};
      --text-bright: ${initTheme.textBright};
      --muted: ${initTheme.muted};
      --ok: #22c55e;
      --warn: #f59e0b;
      --danger: #ef4444;
      --ease: cubic-bezier(0.16, 1, 0.3, 1);
      --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
      --font-mono: "Cascadia Code", "JetBrains Mono", Consolas, monospace;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: var(--bg);
      color: var(--text);
      font-family: var(--font-sans);
      font-size: 14px;
      line-height: 1.55;
      overflow: hidden;
    }

    .layout {
      display: flex;
      width: 100%;
      height: 100vh;
    }

    /* Left Navigation Rail — Responsive Proportions */
    .nav-rail {
      width: 192px;
      flex-shrink: 0;
      background: var(--panel);
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      padding: 14px 8px 12px 8px;
      user-select: none;
    }
    @media (max-width: 680px) {
      .nav-rail { width: 158px; padding: 12px 6px; }
    }
    @media (max-width: 560px) {
      .layout { flex-direction: column; }
      .nav-rail {
        width: 100% !important;
        flex-direction: row;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
        overflow-x: visible;
        padding: 8px 10px;
        border-right: none;
        border-bottom: 1px solid var(--border);
      }
      .nav-group, .nav-foot { display: none !important; }
      .nav-item {
        width: auto !important;
        flex: 0 0 auto;
        padding: 6px 10px;
        margin-bottom: 0;
        font-size: 12.5px;
        white-space: nowrap;
      }
      .main-scroll { padding: 14px 14px 40px 14px; }
      .sr-left { min-width: 120px; flex: 1 1 140px; }
      .sr-right { flex-wrap: wrap; }
      .grid-2 { grid-template-columns: 1fr; }
    }
    .nav-group {
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--muted);
      padding: 12px 10px 6px 10px;
    }
    .nav-group:first-child { padding-top: 2px; }
    .nav-item {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      padding: 8px 10px;
      margin-bottom: 2px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--muted);
      font-size: 13.5px;
      font-weight: 500;
      text-align: left;
      cursor: pointer;
      transition: background 0.16s var(--ease), color 0.16s var(--ease), border-color 0.16s var(--ease);
    }
    .nav-item:hover {
      background: color-mix(in srgb, var(--subcard) 85%, transparent);
      color: var(--text-bright);
    }
    .nav-item.active {
      background: var(--subcard);
      color: var(--text-bright);
      border-color: var(--border);
      font-weight: 600;
    }
    .nav-ic {
      width: 16px;
      height: 16px;
      flex-shrink: 0;
      opacity: 0.85;
    }
    .nav-item.active .nav-ic { opacity: 1; color: var(--text-bright); }

    .nav-foot {
      margin-top: auto;
      padding: 12px 10px 4px 10px;
      border-top: 1px solid var(--border);
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .nav-foot-logo { width: 28px; height: 28px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; }
    .nav-foot-meta { min-width: 0; flex: 1; }
    .nav-foot-name { font-size: 13px; font-weight: 600; color: var(--text-bright); line-height: 1.25; }
    .nav-foot-sub { font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    /* Spacious Right Content Area — Fluid Padding so 3-Pane Split Never Crushes Cards */
    .main-scroll {
      flex: 1;
      min-width: 0;
      overflow-y: auto;
      overflow-x: hidden;
      padding: clamp(18px, 3vw, 32px) clamp(16px, 3.2vw, 36px) 52px clamp(16px, 3.2vw, 36px);
      background: var(--bg);
    }
    .content-col {
      max-width: 720px;
      width: 100%;
      margin: 0 auto;
    }
    .sec-pane {
      display: none;
      animation: paneFade 0.22s var(--ease);
    }
    .sec-pane.active { display: block; }
    @keyframes paneFade {
      from { opacity: 0; transform: translateY(6px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .sec-title {
      margin: 0 0 6px 0;
      font-size: 24px;
      font-weight: 700;
      color: var(--text-bright);
      letter-spacing: -0.015em;
    }
    .sec-sub {
      margin: 0 0 24px 0;
      font-size: 13.5px;
      color: var(--muted);
      line-height: 1.5;
    }
    .sub-heading {
      margin: 24px 0 6px 0;
      font-size: 15px;
      font-weight: 600;
      color: var(--text-bright);
    }
    .sub-desc {
      margin: 0 0 12px 0;
      font-size: 13px;
      color: var(--muted);
    }

    /* Bordered Setting Group Cards */
    .setting-card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow: hidden;
      margin-bottom: 18px;
    }
    .setting-card-pad {
      padding: 16px 18px;
    }
    .setting-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px 16px;
      padding: 14px 16px;
      border-bottom: 1px solid var(--border);
      transition: background 0.14s var(--ease);
    }
    .setting-row:last-child { border-bottom: none; }
    .setting-row:hover { background: color-mix(in srgb, var(--subcard) 42%, transparent); }
    .sr-left { min-width: 180px; flex: 1 1 200px; }
    .sr-title { font-size: 14px; font-weight: 600; color: var(--text-bright); line-height: 1.35; }
    .sr-desc { font-size: 12.5px; color: var(--muted); margin-top: 2px; line-height: 1.45; word-wrap: break-word; }
    .sr-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; max-width: 100%; }

    /* Form Controls — Zero Overflow Guarantee */
    button, select, input {
      font-family: inherit;
      font-size: 13.5px;
      color: var(--text);
    }
    select, input[type="text"], input[type="password"], input[type="number"] {
      width: 100%;
      min-width: 0;
      max-width: 100%;
      background: var(--input);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 7px 11px;
      color: var(--text-bright);
      outline: none;
      transition: border-color 0.15s var(--ease), box-shadow 0.15s var(--ease);
    }
    .sr-right select, .sr-right input { width: auto; }
    select:focus, input:focus {
      border-color: var(--accent);
      box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 22%, transparent);
    }
    select option { background: var(--card); color: var(--text-bright); }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      background: var(--subcard);
      border: 1px solid var(--border);
      color: var(--text-bright);
      padding: 7px 14px;
      border-radius: 8px;
      cursor: pointer;
      font-weight: 500;
      font-size: 13px;
      transition: background 0.14s var(--ease), border-color 0.14s var(--ease), transform 0.1s var(--ease);
      white-space: nowrap;
    }
    .btn:hover { background: var(--card); border-color: var(--border-hi); }
    .btn:active { transform: scale(0.98); }
    .btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-fg); font-weight: 600; }
    .btn.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--accent-fg); }
    .btn.danger { background: rgba(239, 68, 68, 0.12); border-color: rgba(239, 68, 68, 0.36); color: #f87171; }
    .btn.danger:hover { background: rgba(239, 68, 68, 0.22); }
    .btn.ok { background: rgba(34, 197, 94, 0.14); border-color: rgba(34, 197, 94, 0.4); color: var(--ok); }
    .btn.sm { padding: 5px 10px; font-size: 12px; border-radius: 7px; }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }

    /* Toggle Switch */
    .switch {
      position: relative;
      display: inline-block;
      width: 40px;
      height: 22px;
      flex-shrink: 0;
    }
    .switch input { opacity: 0; width: 0; height: 0; }
    .slider {
      position: absolute;
      inset: 0;
      background: var(--subcard);
      border: 1px solid var(--border-hi);
      border-radius: 999px;
      cursor: pointer;
      transition: background 0.18s var(--ease), border-color 0.18s var(--ease);
    }
    .slider::before {
      content: "";
      position: absolute;
      width: 16px;
      height: 16px;
      left: 2px;
      top: 2px;
      background: var(--text-bright);
      border-radius: 50%;
      transition: transform 0.2s var(--ease);
    }
    .switch input:checked + .slider {
      background: var(--accent);
      border-color: var(--accent);
    }
    .switch input:checked + .slider::before {
      transform: translateX(18px);
      background: var(--accent-fg);
    }
    .model-ic { width: 18px; height: 18px; display: inline-block; flex-shrink: 0; color: var(--text-bright); }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      border: 1px solid var(--border);
      background: var(--subcard);
      color: var(--muted);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .badge.ok { border-color: rgba(34, 197, 94, 0.4); color: var(--ok); }
    .badge.warn { border-color: rgba(245, 158, 11, 0.48); background: rgba(245, 158, 11, 0.14); color: var(--warn); }
    .badge.accent { border-color: color-mix(in srgb, var(--accent) 45%, var(--border)); color: var(--sky); }

    .field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 13px; min-width: 0; }
    .field label { font-size: 12.5px; font-weight: 600; color: var(--muted); line-height: 1.35; }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }

    /* Appearance Theme Grid & RGB Sliders — Responsive Zero-Clip Layout */
    .theme-preview-row {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 14px 16px;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      margin-bottom: 14px;
    }
    .theme-preview-top {
      display: flex;
      align-items: center;
      gap: 14px;
      min-width: 0;
    }
    .theme-preview-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      padding-top: 10px;
      border-top: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
    }
    .theme-icon-stage { width: 52px; height: 52px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; }
    .theme-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(158px, 1fr));
      gap: 9px;
      margin-bottom: 14px;
    }
    .theme-swatch {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      padding: 10px 11px;
      border-radius: 9px;
      background: var(--panel);
      border: 1.5px solid var(--border);
      cursor: pointer;
      text-align: left;
      overflow: hidden;
      transition: border-color 0.16s var(--ease), background 0.16s var(--ease), transform 0.12s var(--ease);
    }
    .theme-swatch:hover { border-color: var(--border-hi); transform: translateY(-1px); }
    .theme-swatch.active {
      border-color: var(--accent);
      background: color-mix(in srgb, var(--accent) 14%, var(--panel));
    }
    .swatch-dots { display: flex; gap: 4px; flex-shrink: 0; }
    .swatch-dot { width: 12px; height: 12px; border-radius: 50%; border: 1px solid rgba(255,255,255,0.22); }
    .swatch-info { min-width: 0; flex: 1; }
    .swatch-name { font-size: 12.5px; font-weight: 600; color: var(--text-bright); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .swatch-kind { font-size: 11px; color: var(--muted); }

    .rgb-panel {
      display: flex;
      flex-direction: column;
      gap: 9px;
      padding: 13px 15px;
      border-radius: 10px;
      background: var(--panel);
      border: 1px solid var(--border);
    }
    .rgb-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text-bright);
    }
    .rgb-controls {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .rgb-readout {
      font-family: var(--font-mono);
      font-size: 12px;
      color: var(--sky);
      font-variant-numeric: tabular-nums;
      margin-top: 2px;
    }
    .rgb-row { display: flex; align-items: center; gap: 10px; }
    .rgb-ch { width: 16px; font-family: var(--font-mono); font-size: 12px; font-weight: 700; text-align: center; }
    .rgb-ch.r { color: #f87171; }
    .rgb-ch.g { color: #4ade80; }
    .rgb-ch.b { color: #60a5fa; }
    .rgb-range { flex: 1; height: 5px; cursor: pointer; }
    .rgb-range.r { accent-color: #ef4444; }
    .rgb-range.g { accent-color: #22c55e; }
    .rgb-range.b { accent-color: #3b82f6; }
    .rgb-num { width: 58px !important; flex-shrink: 0; padding: 3px 6px !important; font-family: var(--font-mono); font-size: 12px; text-align: right; }
    .rgb-presets { display: flex; gap: 8px; flex-wrap: wrap; padding-top: 4px; }
    .rgb-dot-btn {
      width: 22px;
      height: 22px;
      border-radius: 50%;
      border: 2px solid transparent;
      cursor: pointer;
      padding: 0;
      transition: transform 0.14s var(--ease), border-color 0.14s var(--ease);
    }
    .rgb-dot-btn:hover { transform: scale(1.18); }
    .rgb-dot-btn.active { border-color: var(--text-bright); transform: scale(1.12); }
    input[type="color"] {
      width: 28px;
      height: 26px;
      padding: 0;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: transparent;
      cursor: pointer;
    }

    /* Key List Items — Clean Wrapping Layout */
    .key-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px 14px;
      padding: 13px 16px;
      border-bottom: 1px solid var(--border);
      transition: background 0.14s var(--ease);
    }
    .key-item:last-child { border-bottom: none; }
    .key-item:hover { background: color-mix(in srgb, var(--subcard) 48%, transparent); }
    .key-main { display: flex; align-items: flex-start; gap: 11px; min-width: 210px; flex: 1 1 240px; }
    .key-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); flex-shrink: 0; margin-top: 6px; }
    .key-dot.on { background: var(--ok); box-shadow: 0 0 8px rgba(34, 197, 94, 0.55); }
    .key-head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
    .key-name { color: var(--text-bright); font-weight: 600; white-space: nowrap; }
    .key-mono {
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: var(--muted);
      margin-top: 3px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .key-quota {
      margin-top: 7px;
      padding: 7px 9px;
      border-radius: 8px;
      background: var(--panel);
      border: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .key-quota-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 6px;
      font-size: 11.5px;
      color: var(--text);
      font-variant-numeric: tabular-nums;
    }
    .key-quota-bar {
      width: 100%;
      height: 4px;
      border-radius: 999px;
      background: var(--subcard);
      overflow: hidden;
    }
    .key-quota-fill {
      height: 100%;
      border-radius: 999px;
      background: var(--accent);
      transition: width 0.3s var(--ease);
    }
    .key-quota-fill.warn { background: var(--warn); }
    .key-quota-fill.empty { background: var(--danger); }
    .key-actions { display: flex; gap: 6px; flex-shrink: 0; }
    .skill-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 22px;
      margin-bottom: 8px;
    }
    .skill-filters { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
    .skill-filter-btn {
      padding: 4px 9px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--card);
      color: var(--muted);
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .skill-filter-btn.active {
      border-color: var(--accent);
      background: color-mix(in srgb, var(--accent) 18%, var(--card));
      color: var(--text-bright);
    }
    .skill-actions-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .skill-editor-box {
      display: none;
      padding: 14px 16px;
      border-bottom: 1px solid var(--border);
      background: color-mix(in srgb, var(--subcard) 42%, var(--card));
    }
    .skill-editor-box.show { display: block; }
    .badge.ws { color: var(--ok); border-color: rgba(34, 197, 94, 0.4); background: rgba(34, 197, 94, 0.12); }
    .badge.gl { color: var(--sky-bright); border-color: rgba(56, 189, 248, 0.4); background: rgba(56, 189, 248, 0.12); }
    .skill-dirs-hint {
      font-size: 11px;
      color: var(--muted);
      font-family: var(--font-mono);
      padding: 8px 16px;
      border-bottom: 1px solid var(--border);
      word-break: break-all;
    }
    .status-banner {
      min-height: 18px;
      font-size: 12.5px;
      color: var(--sky);
      margin-top: 8px;
    }

    /* Viewport-Clamped Floating Hover Tooltip */
    .floating-tip {
      position: fixed;
      top: 0;
      left: 0;
      z-index: 9999;
      pointer-events: none;
      padding: 5px 10px;
      border-radius: 7px;
      background: #0d1017;
      border: 1px solid var(--border-hi);
      color: var(--text-bright);
      font-size: 12px;
      font-weight: 500;
      line-height: 1.35;
      max-width: 280px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.7);
      opacity: 0;
      transform: translateY(3px) scale(0.98);
      transition: opacity 0.14s var(--ease), transform 0.14s var(--ease);
    }
    .floating-tip.show {
      opacity: 1;
      transform: translateY(0) scale(1);
    }

    .toast {
      position: fixed;
      right: 22px;
      bottom: 22px;
      padding: 9px 14px;
      border-radius: 9px;
      background: var(--subcard);
      border: 1px solid var(--border-hi);
      color: var(--text-bright);
      font-size: 13px;
      font-weight: 500;
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.55);
      opacity: 0;
      transform: translateY(10px);
      pointer-events: none;
      transition: opacity 0.2s var(--ease), transform 0.2s var(--ease);
      z-index: 100;
    }
    .toast.show { opacity: 1; transform: translateY(0); }

    /* Interface Style Cards (Standard vs Pixel 2D) & Custom Background Picker */
    .style-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin-bottom: 14px; }
    .style-card {
      display: flex; flex-direction: column; gap: 8px; padding: 13px 14px;
      border-radius: 10px; background: var(--panel); border: 1.5px solid var(--border);
      cursor: pointer; text-align: left; transition: border-color 0.16s var(--ease), background 0.16s var(--ease);
    }
    .style-card:hover { border-color: var(--border-hi); }
    .style-card.active { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 13%, var(--panel)); }
    .style-preview {
      height: 44px; display: flex; align-items: center; gap: 8px; padding: 8px 10px;
      background: var(--bg); border: 1px solid var(--border); border-radius: 7px;
    }
    .style-preview.pixel {
      border-radius: 0; border: 2px solid var(--border-hi); box-shadow: 3px 3px 0 rgba(0, 0, 0, 0.55);
      background-image: radial-gradient(color-mix(in srgb, var(--text) 8%, transparent) 1px, transparent 1px);
      background-size: 6px 6px;
    }
    .sp-pill { height: 14px; width: 42px; border-radius: 5px; background: var(--accent); }
    .style-preview.pixel .sp-pill { border-radius: 0; box-shadow: 2px 2px 0 rgba(0, 0, 0, 0.55); }
    .sp-line { height: 8px; flex: 1; border-radius: 4px; background: var(--subcard); }
    .style-preview.pixel .sp-line { border-radius: 0; border: 1px solid var(--border-hi); }
    .style-card-title { font-size: 13.5px; font-weight: 700; color: var(--text-bright); display: flex; align-items: center; justify-content: space-between; }
    .style-card-desc { font-size: 12px; color: var(--muted); line-height: 1.4; }
    .bg-panel { display: flex; flex-direction: column; gap: 9px; padding: 13px 15px; border-radius: 10px; background: var(--panel); border: 1px solid var(--border); margin-bottom: 14px; }

    /* Reefy Mascot Studio Preview & Wardrobe */
    .reefy-stage-card {
      display: flex; align-items: center; flex-wrap: wrap; gap: 18px;
      padding: 16px 18px; background: var(--panel); border: 1px solid var(--border);
      border-radius: 10px; margin-bottom: 14px;
    }
    .reefy-canvas-box {
      width: 214px; height: 214px; flex-shrink: 0; display: flex; align-items: center; justify-content: center;
      background: var(--bg); border: 1px solid var(--border); border-radius: 10px;
      background-image: radial-gradient(color-mix(in srgb, var(--text) 7%, transparent) 1px, transparent 1px);
      background-size: 8px 8px;
    }
    .reefy-canvas-box canvas { display: block; image-rendering: pixelated; image-rendering: crisp-edges; cursor: pointer; }
    .reefy-stage-meta { flex: 1; min-width: 210px; display: flex; flex-direction: column; gap: 10px; }
    .pill-grid { display: flex; flex-wrap: wrap; gap: 7px; }
    .wardrobe-pill {
      padding: 6px 11px; border-radius: 8px; background: var(--panel); border: 1.5px solid var(--border);
      color: var(--text); font-size: 12px; font-weight: 500; cursor: pointer;
      transition: border-color 0.14s var(--ease), background 0.14s var(--ease);
    }
    .wardrobe-pill:hover { border-color: var(--border-hi); color: var(--text-bright); }
    .wardrobe-pill.active { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 16%, var(--panel)); color: var(--text-bright); font-weight: 600; }
    .part-colors-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 9px; margin-top: 8px; }
    .part-color-box {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 7px 10px; border-radius: 8px; background: var(--panel); border: 1px solid var(--border);
      font-size: 12px; color: var(--text);
    }

    /* Pixel 2D Style Overrides inside Settings Panel */
    html[data-ui-style="pixel"] .setting-card,
    html[data-ui-style="pixel"] .theme-preview-row,
    html[data-ui-style="pixel"] .theme-swatch,
    html[data-ui-style="pixel"] .rgb-panel,
    html[data-ui-style="pixel"] .bg-panel,
    html[data-ui-style="pixel"] .style-card,
    html[data-ui-style="pixel"] .reefy-stage-card,
    html[data-ui-style="pixel"] .reefy-canvas-box,
    html[data-ui-style="pixel"] .wardrobe-pill,
    html[data-ui-style="pixel"] .part-color-box,
    html[data-ui-style="pixel"] .btn,
    html[data-ui-style="pixel"] .nav-item,
    html[data-ui-style="pixel"] .badge,
    html[data-ui-style="pixel"] .toast,
    html[data-ui-style="pixel"] .floating-tip,
    html[data-ui-style="pixel"] select,
    html[data-ui-style="pixel"] input[type="text"],
    html[data-ui-style="pixel"] input[type="password"],
    html[data-ui-style="pixel"] input[type="number"],
    html[data-ui-style="pixel"] textarea {
      border-radius: 0 !important;
      border-width: 2px !important;
    }
    html[data-ui-style="pixel"] .setting-card,
    html[data-ui-style="pixel"] .style-card,
    html[data-ui-style="pixel"] .reefy-stage-card,
    html[data-ui-style="pixel"] .btn,
    html[data-ui-style="pixel"] .toast {
      box-shadow: 3px 3px 0 rgba(0, 0, 0, 0.55);
    }
    html[data-ui-style="pixel"][data-theme-kind="light"] .setting-card,
    html[data-ui-style="pixel"][data-theme-kind="light"] .style-card,
    html[data-ui-style="pixel"][data-theme-kind="light"] .reefy-stage-card,
    html[data-ui-style="pixel"][data-theme-kind="light"] .btn {
      box-shadow: 3px 3px 0 rgba(15, 23, 42, 0.16);
    }
    html[data-ui-style="pixel"] .btn:active { transform: translate(2px, 2px); box-shadow: none; }
    html[data-ui-style="pixel"] .slider,
    html[data-ui-style="pixel"] .slider::before,
    html[data-ui-style="pixel"] .rgb-dot-btn,
    html[data-ui-style="pixel"] .swatch-dot { border-radius: 0 !important; }
    html[data-ui-style="pixel"] .sec-title,
    html[data-ui-style="pixel"] .sub-heading,
    html[data-ui-style="pixel"] .nav-item,
    html[data-ui-style="pixel"] .btn,
    html[data-ui-style="pixel"] .wardrobe-pill { font-family: var(--font-mono); letter-spacing: 0.02em; }
  </style>
</head>
<body data-reefy-assets="${reefyAssetsUri}">
  <div class="layout">
    <aside class="nav-rail" id="settingsNav">
      <div class="nav-group">Preferences</div>
      <button type="button" class="nav-item" data-sec="general">
        <svg class="nav-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        <span>General</span>
      </button>
      <button type="button" class="nav-item" data-sec="appearance">
        <svg class="nav-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>
        <span>Appearance</span>
      </button>
      <button type="button" class="nav-item" data-sec="reefy">
        <svg class="nav-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10l2-5 4 3h4l4-3 2 5v5a6 6 0 0 1-6 6h-4a6 6 0 0 1-6-6v-5z"/><circle cx="9.5" cy="13" r="1" fill="currentColor"/><circle cx="14.5" cy="13" r="1" fill="currentColor"/><path d="M10.5 16.5c.9.6 2.1.6 3 0"/></svg>
        <span>Reefy</span>
      </button>

      <div class="nav-group">Agent</div>
      <button type="button" class="nav-item" data-sec="models">
        <svg class="nav-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M5 19l.9 2.1L8 22l-2.1.9L5 25l-.9-2.1L2 22l2.1-.9L5 19z" transform="translate(0 -3)"/></svg>
        <span>Models</span>
      </button>
      <button type="button" class="nav-item" data-sec="keys">
        <svg class="nav-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>
        <span>API Keys</span>
      </button>
      <button type="button" class="nav-item" data-sec="permissions">
        <svg class="nav-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
        <span>Permissions</span>
      </button>
      <button type="button" class="nav-item" data-sec="tools">
        <svg class="nav-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>
        <span>Tools &amp; MCP</span>
      </button>

      <div class="nav-foot">
        <div class="nav-foot-logo" id="navLogo"></div>
        <div class="nav-foot-meta">
          <div class="nav-foot-name">${brand.BRAND.name}</div>
          <div class="nav-foot-sub" id="navFootSub">v${brand.BRAND.version}</div>
        </div>
      </div>
    </aside>

    <main class="main-scroll">
      <div class="content-col">
        <!-- SECTION: GENERAL -->
        <section class="sec-pane" id="sec-general">
          <h1 class="sec-title">General</h1>
          <p class="sec-sub">Core limits, prompt behavior, and workspace defaults.</p>

          <div class="setting-card">
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">When sending while busy</div>
                <div class="sr-desc">Queue follow-up prompts or send them directly into the active run.</div>
              </div>
              <div class="sr-right">
                <select id="setPromptDeliveryMode" style="min-width:175px" data-tip="Choose Queue or Direct mid-turn delivery">
                  <option value="queue">Queue (Default)</option>
                  <option value="direct">Direct (Send mid-turn)</option>
                </select>
              </div>
            </div>
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Daily budget guard (USD)</div>
                <div class="sr-desc">Pause runs if daily paid spend hits this limit (0 = unlimited).</div>
              </div>
              <div class="sr-right">
                <input type="number" id="setBudget" min="0" step="0.5" value="5.0" style="width:96px;text-align:right" />
              </div>
            </div>
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Allow shell &amp; Windows PC control</div>
                <div class="sr-desc">Permit terminal commands, GUI actions, and offline screen OCR.</div>
              </div>
              <div class="sr-right">
                <label class="switch" data-tip="Toggle local shell &amp; PC automation">
                  <input type="checkbox" id="setAllowShell" checked />
                  <span class="slider"></span>
                </label>
              </div>
            </div>
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Voice Input Language</div>
                <div class="sr-desc">Language for offline microphone transcription.</div>
              </div>
              <div class="sr-right">
                <select id="setSttLang" style="min-width:165px">
                  <option value="auto">Auto-detect</option>
                  <option value="vi">Tiếng Việt (vi)</option>
                  <option value="en">English (en)</option>
                </select>
              </div>
            </div>
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Inline Code Suggestions <span class="badge" id="fimUsageBadge">Today FIM: 0 tokens</span></div>
                <div class="sr-desc" id="fimDescText">Ghost-text completion while typing (default off). Warns at 200K tokens/day.</div>
              </div>
              <div class="sr-right" style="gap:10px">
                <select id="setFimModel" style="min-width:155px" data-tip="Model used for inline suggestions">
                  <option value="">Auto (fastest Flash)</option>
                </select>
                <label class="switch" data-tip="Toggle inline code suggestions">
                  <input type="checkbox" id="setFimEnabled" />
                  <span class="slider"></span>
                </label>
              </div>
            </div>
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Desktop Completion Notification</div>
                <div class="sr-desc">Show a native Windows desktop notification when the agent finishes or needs your input.</div>
              </div>
              <div class="sr-right" style="gap:10px">
                <button type="button" class="btn sm" id="btnTestDesktopNotify" data-tip="Send a test Windows desktop notification">Test Notification</button>
                <label class="switch" data-tip="Toggle native desktop notifications">
                  <input type="checkbox" id="setNotifyOnComplete" checked />
                  <span class="slider"></span>
                </label>
              </div>
            </div>
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Completion Sound</div>
                <div class="sr-desc">Play a chime when a task finishes.</div>
              </div>
              <div class="sr-right" style="gap:10px">
                <button type="button" class="btn sm" id="btnTestNotifySound" data-tip="Preview completion sound">Test Sound</button>
                <label class="switch" data-tip="Toggle completion sound">
                  <input type="checkbox" id="setNotifySound" checked />
                  <span class="slider"></span>
                </label>
              </div>
            </div>
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Prompt cache check</div>
                <div class="sr-desc" id="generalCacheDesc">Verify whether your API provider supports prompt caching.</div>
              </div>
              <div class="sr-right">
                <button class="btn sm" id="btnGenProbeCache" data-tip="Check prompt-cache hit rate">Probe Cache</button>
              </div>
            </div>
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">UX Diagnostics</div>
                <div class="sr-desc">Copy sanitized UI event log to clipboard (zero prompts, code, or API keys).</div>
              </div>
              <div class="sr-right">
                <button type="button" class="btn sm" id="btnCopyUxDiag" data-tip="Copy sanitized local UX diagnostics JSON">Copy Diagnostics</button>
              </div>
            </div>
          </div>

          <h2 class="sub-heading" style="margin-top:20px">Custom Agent Rules</h2>
          <p class="sub-desc">Extra instructions loaded from <code>config/rules.md</code> for every chat.</p>
          <div class="setting-card setting-card-pad">
            <div class="field" style="margin-bottom:0">
              <label for="setCustomRules">Agent Instructions (<code>config/rules.md</code>)</label>
              <textarea id="setCustomRules" rows="5" placeholder="Example: Always respond concisely in Vietnamese; run cargo test after Rust edits..." style="width:100%;min-height:108px;resize:vertical;font-family:var(--font-mono);font-size:12px;line-height:1.45"></textarea>
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;margin-top:12px">
            <button class="btn primary" id="btnSaveGeneral">Save Changes</button>
          </div>
        </section>

        <!-- SECTION: APPEARANCE -->
        <section class="sec-pane" id="sec-appearance">
          <h1 class="sec-title">Appearance</h1>
          <p class="sec-sub">Theme style, background color, and accent color.</p>

          <h2 class="sub-heading" style="margin-top:0">Interface Style</h2>
          <div class="style-grid" id="styleGrid">
            <button type="button" class="style-card active" id="btnStyleStandard" data-style="standard">
              <div class="style-preview">
                <span class="sp-pill"></span>
                <span class="sp-line"></span>
              </div>
              <div class="style-card-title"><span>Standard</span><span class="badge ok">Default</span></div>
              <div class="style-card-desc">Modern smooth dark/light layout.</div>
            </button>
            <button type="button" class="style-card" id="btnStylePixel" data-style="pixel">
              <div class="style-preview pixel">
                <span class="sp-pill"></span>
                <span class="sp-line"></span>
              </div>
              <div class="style-card-title"><span>Pixel 2D</span><span class="badge accent">Retro 2D</span></div>
              <div class="style-card-desc">Sharp 2D pixel frames and retro panels.</div>
            </button>
          </div>

          <div class="setting-card setting-card-pad">
            <div class="theme-preview-row">
              <div class="theme-preview-top">
                <div class="theme-icon-stage" id="themeIconPreview"></div>
                <div style="min-width:0;flex:1">
                  <div style="font-weight:700;color:var(--text-bright);font-size:15px" id="themePreviewTitle">${brand.BRAND.name}</div>
                  <div class="rgb-readout" id="rgbReadout">RGB(37, 99, 235) · #2563eb</div>
                </div>
              </div>
              <div class="theme-preview-actions">
                <span style="font-size:12px;color:var(--muted)">Applies theme, style, and app icon.</span>
                <button class="btn primary" id="btnApplyTheme">Apply Theme &amp; Style</button>
              </div>
            </div>

            <div class="theme-grid" id="themeGrid"></div>

            <div class="bg-panel">
              <div class="rgb-head">
                <span>Custom Background Color <span class="badge" id="bgKindBadge">Dark Surface</span></span>
                <div class="rgb-controls">
                  <input type="color" id="customBgInput" value="#090a0d" data-tip="Pick any custom dark or light IDE background color" />
                  <input type="text" id="customBgHex" placeholder="Default" style="width:94px;font-family:var(--font-mono);font-size:12px;padding:4px 7px" />
                  <button class="btn sm" id="btnResetBg" data-tip="Reset background to theme preset">Reset</button>
                </div>
              </div>
              <div class="rgb-presets" id="bgPresets"></div>
            </div>

            <div class="rgb-panel">
              <div class="rgb-head">
                <span>Coral RGB Accent</span>
                <div class="rgb-controls">
                  <input type="color" id="customAccentInput" value="#2563eb" data-tip="Pick custom RGB color" />
                  <input type="text" id="customAccentHex" placeholder="#2563eb" style="width:84px;font-family:var(--font-mono);font-size:12px;padding:4px 7px" />
                  <button class="btn sm" id="btnResetAccent" data-tip="Reset to preset color">Reset</button>
                </div>
              </div>
              <div class="rgb-row">
                <span class="rgb-ch r">R</span>
                <input type="range" id="rgbR" class="rgb-range r" min="0" max="255" value="37" />
                <input type="number" id="rgbRNum" class="rgb-num" min="0" max="255" value="37" />
              </div>
              <div class="rgb-row">
                <span class="rgb-ch g">G</span>
                <input type="range" id="rgbG" class="rgb-range g" min="0" max="255" value="99" />
                <input type="number" id="rgbGNum" class="rgb-num" min="0" max="255" value="99" />
              </div>
              <div class="rgb-row">
                <span class="rgb-ch b">B</span>
                <input type="range" id="rgbB" class="rgb-range b" min="0" max="255" value="235" />
                <input type="number" id="rgbBNum" class="rgb-num" min="0" max="255" value="235" />
              </div>
              <div class="rgb-presets" id="rgbPresets"></div>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-top:12px;font-size:12px;color:var(--muted)">
              <span>Reefy's accent color follows this RGB color.</span>
              <button type="button" class="btn sm" id="btnJumpReefy">Customize Reefy</button>
            </div>
          </div>
        </section>

        <!-- SECTION: REEFY MASCOT COMPANION -->
        <section class="sec-pane" id="sec-reefy">
          <h1 class="sec-title">Reefy Mascot</h1>
          <p class="sec-sub">2D pixel companion that reacts to agent activity across the IDE.</p>

          <div class="setting-card">
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Enable Reefy Mascot</div>
                <div class="sr-desc">Show Reefy in the IDE (turning off stops rendering completely).</div>
              </div>
              <div class="sr-right">
                <label class="switch" data-tip="Toggle Reefy mascot ON or OFF">
                  <input type="checkbox" id="setMascotEnabled" checked />
                  <span class="slider"></span>
                </label>
              </div>
            </div>
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Free Roaming</div>
                <div class="sr-desc">Let Reefy walk across Explorer, Editor, Terminal, and Chat.</div>
              </div>
              <div class="sr-right">
                <label class="switch" data-tip="Allow movement across IDE panes">
                  <input type="checkbox" id="setMascotRoaming" checked />
                  <span class="slider"></span>
                </label>
              </div>
            </div>
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Speech Bubbles</div>
                <div class="sr-desc">Show short status bubbles while the agent works.</div>
              </div>
              <div class="sr-right">
                <label class="switch" data-tip="Toggle Reefy speech bubbles">
                  <input type="checkbox" id="setMascotBubbles" checked />
                  <span class="slider"></span>
                </label>
              </div>
            </div>
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Speech Language</div>
                <div class="sr-desc">Match your chat language or lock to Vietnamese / English.</div>
              </div>
              <div class="sr-right">
                <select id="setMascotLang" style="min-width:170px" data-tip="Choose Reefy dialogue language">
                  <option value="auto">Auto (Follow Chat)</option>
                  <option value="vi">Tiếng Việt</option>
                  <option value="en">English</option>
                </select>
              </div>
            </div>
            <div class="setting-row" style="flex-wrap:wrap;gap:12px">
              <div class="sr-left">
                <div class="sr-title">Mascot Size <span class="badge" id="mascotScaleValue">102px</span></div>
                <div class="sr-desc">Adjust Reefy's display size (64px – 240px).</div>
              </div>
              <div class="sr-right" style="flex-direction:column;align-items:flex-end;gap:7px">
                <div style="display:flex;align-items:center;gap:8px">
                  <input type="range" id="setMascotScale" min="64" max="240" step="4" value="102" style="width:168px;accent-color:var(--accent);cursor:pointer" data-tip="Adjust Reefy mascot size in pixels (64px - 240px)" />
                </div>
                <div class="pill-grid" id="reefySizePresets" style="justify-content:flex-end">
                  <button type="button" class="wardrobe-pill reefy-size-btn" data-px="80">Small</button>
                  <button type="button" class="wardrobe-pill reefy-size-btn" data-px="102">Default</button>
                  <button type="button" class="wardrobe-pill reefy-size-btn" data-px="136">Medium</button>
                  <button type="button" class="wardrobe-pill reefy-size-btn" data-px="176">Large</button>
                  <button type="button" class="wardrobe-pill reefy-size-btn" data-px="216">XL</button>
                </div>
              </div>
            </div>
          </div>

          <h2 class="sub-heading">Preview &amp; Wardrobe</h2>
          <div class="setting-card setting-card-pad">
            <div class="reefy-stage-card">
              <div class="reefy-canvas-box">
                <canvas id="reefyPreviewCanvas" width="176" height="176"></canvas>
              </div>
              <div class="reefy-stage-meta">
                <div>
                  <div style="font-size:14px;font-weight:700;color:var(--text-bright)">Reefy Preview</div>
                  <div style="font-size:12px;color:var(--muted);margin-top:2px" id="reefyPreviewStatus">Left-click to poke, right-click to feed or headpat, drag to move.</div>
                </div>
                <div class="pill-grid" id="reefyDemoStates">
                  <button type="button" class="btn sm reefy-demo-btn" data-rstate="idle_stand">Idle</button>
                  <button type="button" class="btn sm reefy-demo-btn" data-rstate="coding_1">Coding</button>
                  <button type="button" class="btn sm reefy-demo-btn" data-rstate="scripting">Scripting</button>
                  <button type="button" class="btn sm reefy-demo-btn" data-rstate="testing">Testing</button>
                  <button type="button" class="btn sm reefy-demo-btn" data-rstate="debugging">Debugging</button>
                  <button type="button" class="btn sm reefy-demo-btn" data-rstate="analyzing">Analyzing</button>
                  <button type="button" class="btn sm reefy-demo-btn" data-rstate="thinking_2">Idea</button>
                  <button type="button" class="btn sm reefy-demo-btn" data-rstate="search_1">Searching</button>
                  <button type="button" class="btn sm reefy-demo-btn" data-rstate="building">Building</button>
                  <button type="button" class="btn sm reefy-demo-btn" data-rstate="review_1">Review</button>
                  <button type="button" class="btn sm reefy-demo-btn" data-rstate="deploying">Deploy</button>
                  <button type="button" class="btn sm reefy-demo-btn" data-rstate="expr_proud">Proud</button>
                </div>
              </div>
            </div>

            <div class="field">
              <label>Outfit (7 Skins)</label>
              <div class="pill-grid" id="reefySkinGrid"></div>
            </div>
            <div class="field">
              <label>Hairstyle (4 Styles)</label>
              <div class="pill-grid" id="reefyHairGrid"></div>
            </div>
            <div class="field">
              <label>Cosmetics (8 Accessories)</label>
              <div class="pill-grid" id="reefyCosmeticsGrid"></div>
            </div>

            <div class="setting-row" style="padding:10px 0;border-top:1px solid var(--border);margin-top:6px">
              <div class="sr-left">
                <div class="sr-title" style="font-size:13px">Sync Accent with IDE Theme</div>
                <div class="sr-desc">Match Reefy's highlights to your active IDE accent color.</div>
              </div>
              <div class="sr-right">
                <label class="switch">
                  <input type="checkbox" id="setMascotSyncTheme" checked />
                  <span class="slider"></span>
                </label>
              </div>
            </div>

            <div class="field" style="margin-top:10px;margin-bottom:0">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">
                <label style="margin:0">Custom Part Colors</label>
                <button type="button" class="btn sm" id="btnResetReefyColors">Reset Colors</button>
              </div>
              <div class="part-colors-grid">
                <label class="part-color-box"><span>Hair</span><input type="color" class="reefy-part-color" data-part="hair" value="#ff3b7f" /></label>
                <label class="part-color-box"><span>Outfit</span><input type="color" class="reefy-part-color" data-part="outfit" value="#313a50" /></label>
                <label class="part-color-box"><span>Horns</span><input type="color" class="reefy-part-color" data-part="horns" value="#ff3b7f" /></label>
                <label class="part-color-box"><span>Tail</span><input type="color" class="reefy-part-color" data-part="tail" value="#1e293b" /></label>
                <label class="part-color-box"><span>Cosmetic</span><input type="color" class="reefy-part-color" data-part="cosmetic" value="#ff3b7f" /></label>
              </div>
            </div>
          </div>
        </section>

        <!-- SECTION: MODELS & ORCHESTRATOR -->
        <section class="sec-pane" id="sec-models">
          <h1 class="sec-title">Models</h1>
          <p class="sec-sub">Set Orchestrator models and per-model thinking effort.</p>

          <h2 class="sub-heading">Orchestrator Model</h2>
          <p class="sub-desc">Used when <strong>Orchestrator</strong> is selected: Planner designs, Executor runs tools.</p>
          <div class="setting-card setting-card-pad">
            <div class="grid-2">
              <div class="field">
                <label>Planner Model (Reasoning / Architecture)</label>
                <select id="orchPlannerModel"></select>
              </div>
              <div class="field">
                <label>Planner Thinking Effort</label>
                <select id="orchPlannerEffort">
                  <option value="default">Auto (Adaptive)</option>
                  <option value="off">Off</option>
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="max">Max</option>
                </select>
              </div>
              <div class="field">
                <label>Executor Model (Fast Tool &amp; Code Loop)</label>
                <select id="orchExecutorModel"></select>
              </div>
              <div class="field">
                <label>Executor Thinking Effort</label>
                <select id="orchExecutorEffort">
                  <option value="default">Auto (Adaptive)</option>
                  <option value="off">Off</option>
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="max">Max</option>
                </select>
              </div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px">
              <button class="btn" id="btnUseOrchNow" data-tip="Switch active chat model to Orchestrator">Select Orchestrator Now</button>
              <button class="btn primary" id="btnSaveOrch">Save Orchestrator</button>
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;margin-top:22px;margin-bottom:8px">
            <h2 class="sub-heading" style="margin:0">Discovered Models</h2>
            <button class="btn sm" id="btnRefreshModels" data-tip="Re-fetch available models from connected gateways">Refresh Models</button>
          </div>
          <div class="setting-card" id="modelsListCard"></div>
        </section>

        <!-- SECTION: API KEYS (TOP = INPUT FORM, BOTTOM = CONNECTED KEYS LIST) -->
        <section class="sec-pane" id="sec-keys">
          <h1 class="sec-title">API Keys</h1>
          <p class="sec-sub">Keys are stored encrypted locally. Models load automatically.</p>

          <h2 class="sub-heading">Add API Key</h2>
          <div class="setting-card setting-card-pad" id="keyInputCard">
            <div class="field">
              <label>Provider Gateway Preset</label>
              <select id="keyPreset">
                <option value="meoai">MeoAI (meoai.top — Anthropic Wire + Cache)</option>
                <option value="meoai-openai">MeoAI (meoai.top — OpenAI Wire)</option>
                <option value="deepseek">DeepSeek Official API</option>
                <option value="glm">Zhipu GLM (Z.AI) API</option>
                <option value="openai">OpenAI API</option>
                <option value="anthropic">Anthropic Claude API</option>
                <option value="gemini">Google Gemini API</option>
                <option value="ollama">Local Ollama / LM Studio</option>
                <option value="custom">Custom Gateway URL</option>
              </select>
            </div>
            <div class="field" id="customUrlField" style="display:none">
              <label>Custom Base URL</label>
              <input type="text" id="customBaseUrl" placeholder="https://api.example.com/v1" />
            </div>
            <div class="field">
              <label>API Key (Encrypted locally via Windows DPAPI)</label>
              <input type="password" id="keyInput" placeholder="Paste API key (sk-..., provider live key)" autocomplete="off" />
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-top:6px">
              <div class="status-banner" id="keyStatusLine" style="margin:0;flex:1;min-width:140px"></div>
              <div style="display:flex;gap:8px;flex-shrink:0">
                <button class="btn" id="btnProbeCache" data-tip="Measure actual prompt-cache hit rate">Probe Cache</button>
                <button class="btn primary" id="btnSaveKey">Connect &amp; Discover</button>
              </div>
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;margin-top:22px;margin-bottom:8px">
            <h2 class="sub-heading" style="margin:0">Connected Keys</h2>
            <span class="badge" id="keysCountBadge">0 configured</span>
          </div>
          <div class="setting-card" id="connectedKeysList"></div>
        </section>

        <!-- SECTION: PERMISSIONS -->
        <section class="sec-pane" id="sec-permissions">
          <h1 class="sec-title">Permissions</h1>
          <p class="sec-sub">Control tool access and approval prompts.</p>

          <h2 class="sub-heading">Global Permissions</h2>
          <div class="setting-card">
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Permission preset</div>
                <div class="sr-desc">Choose whether edits and commands run automatically or ask first.</div>
              </div>
              <div class="sr-right">
                <select id="permPresetSelect" style="min-width:170px">
                  <option value="review">Request Review</option>
                  <option value="auto">Auto</option>
                  <option value="turbo">Turbo</option>
                </select>
              </div>
            </div>
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Shell &amp; Windows PC tools</div>
                <div class="sr-desc">Allow terminal commands, GUI actions, and screen OCR.</div>
              </div>
              <div class="sr-right">
                <label class="switch" data-tip="Toggle local shell &amp; PC automation">
                  <input type="checkbox" id="permAllowShell" checked />
                  <span class="slider"></span>
                </label>
              </div>
            </div>
            <div class="setting-row">
              <div class="sr-left">
                <div class="sr-title">Clarifying questions</div>
                <div class="sr-desc">Allow the agent to ask quick questions before acting.</div>
              </div>
              <div class="sr-right">
                <span class="badge ok">Enabled</span>
              </div>
            </div>
          </div>
        </section>

        <!-- SECTION: TOOLS & MCP -->
        <section class="sec-pane" id="sec-tools">
          <h1 class="sec-title">Tools &amp; MCP</h1>
          <p class="sec-sub">Manage local tools, MCP servers, skills, recipes, and schedules.</p>

          <h2 class="sub-heading">Local Runtime Engine</h2>
          <div class="setting-card" id="toolsEngineCard"></div>

          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:22px;margin-bottom:8px">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <h2 class="sub-heading" style="margin:0">External MCP Hub</h2>
              <span class="badge" id="mcpSummaryBadge">0 connected · 0 configured</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" class="btn primary sm" id="btnToggleMcpForm" data-tip="Add or edit an MCP server with a simple form">+ Add Server</button>
              <button type="button" class="btn sm" id="btnToggleMcpJson" data-tip="Paste or edit mcp_servers.json directly without creating a file">Edit / Paste JSON</button>
              <button type="button" class="btn sm" id="btnTestAllMcp" data-tip="Connect &amp; probe all configured MCP servers live">Test All</button>
              <button type="button" class="btn sm" id="btnImportMcpJson" data-tip="Import server definitions from an existing JSON file">Import File</button>
            </div>
          </div>
          <div class="setting-card" id="mcpHubWrap">
            <div class="skill-editor-box" id="mcpFormBox">
              <div class="grid-2">
                <div class="field">
                  <label for="mcpNewId">Server Name (ID)</label>
                  <input type="text" id="mcpNewId" placeholder="e.g. filesystem, github, my-mcp" />
                </div>
                <div class="field">
                  <label for="mcpNewTransport">Transport</label>
                  <select id="mcpNewTransport">
                    <option value="stdio">Local Command (stdio)</option>
                    <option value="http">Remote URL (HTTP / Streamable / SSE)</option>
                  </select>
                </div>
              </div>
              <div class="grid-2">
                <div class="field">
                  <label for="mcpNewCmd" id="mcpNewCmdLbl">Command</label>
                  <input type="text" id="mcpNewCmd" placeholder="e.g. npx, uvx, node, python, C:\path\server.exe" />
                </div>
                <div class="field">
                  <label for="mcpNewArgs" id="mcpNewArgsLbl">Arguments (space-separated)</label>
                  <input type="text" id="mcpNewArgs" placeholder="e.g. -y @modelcontextprotocol/server-memory" />
                </div>
              </div>
              <div class="field" style="margin-bottom:10px">
                <label for="mcpNewEnv">Environment Variables (optional, <code>KEY=VALUE</code> per line or comma-separated)</label>
                <textarea id="mcpNewEnv" rows="2" placeholder="API_KEY=your_token&#10;NODE_ENV=production" style="width:100%;min-height:48px;resize:vertical;font-family:var(--font-mono);font-size:12px;line-height:1.4"></textarea>
              </div>
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
                <span id="mcpFormStatus" style="font-size:12px;color:var(--muted)"></span>
                <div style="display:flex;gap:8px">
                  <button type="button" class="btn sm" id="btnCancelMcpForm">Cancel</button>
                  <button type="button" class="btn primary sm" id="btnAddCustomMcp">Save &amp; Connect</button>
                </div>
              </div>
            </div>

            <div class="skill-editor-box" id="mcpJsonBox">
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:8px">
                <span style="font-size:12px;color:var(--muted);font-family:var(--font-mono)" id="mcpConfigPathHint">config/mcp_servers.json</span>
                <div style="display:flex;gap:5px;flex-wrap:wrap">
                  <button type="button" class="btn sm" id="btnMcpTplStdio">+ Stdio Sample</button>
                  <button type="button" class="btn sm" id="btnMcpTplHttp">+ HTTP Sample</button>
                  <button type="button" class="btn sm" id="btnMcpFormatJson">Format</button>
                </div>
              </div>
              <div class="field" style="margin-bottom:8px">
                <label for="mcpJsonEditor">Paste any standard <code>{"mcpServers": {...}}</code> snippet or edit your full config directly</label>
                <textarea id="mcpJsonEditor" rows="9" spellcheck="false" placeholder='{\n  "mcpServers": {\n    "my-server": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-memory"]\n    }\n  }\n}' style="width:100%;min-height:165px;resize:vertical;font-family:var(--font-mono);font-size:12px;line-height:1.45"></textarea>
              </div>
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
                <span id="mcpJsonStatus" style="font-size:12px;color:var(--muted)"></span>
                <div style="display:flex;gap:6px;flex-wrap:wrap">
                  <button type="button" class="btn sm" id="btnCancelMcpJson">Cancel</button>
                  <button type="button" class="btn sm" id="btnMergeMcpJson" data-tip="Add/merge pasted servers while keeping existing ones">Merge Pasted</button>
                  <button type="button" class="btn primary sm" id="btnSaveMcpJson" data-tip="Save exact mcp_servers.json and reconnect">Save Full Config</button>
                </div>
              </div>
            </div>

            <div id="mcpHubCard"></div>
          </div>

          <div class="skill-toolbar">
            <div>
              <h2 class="sub-heading" style="margin:0">Skills (Workspace &amp; Global)</h2>
            </div>
            <div class="skill-actions-bar">
              <button class="btn primary sm" id="btnNewSkill" data-tip="Create a new SKILL.md package">+ New Skill</button>
              <button class="btn sm" id="btnImportSkill" data-tip="Import one or more Markdown (.md) skills">Import Skill (.md)</button>
              <button class="btn sm" id="btnOpenWsSkills" data-tip="Open local workspace .reef/skills folder">Open Workspace Folder</button>
              <button class="btn sm" id="btnOpenGlobalSkills" data-tip="Open standalone Reef global skills folder">Open Global Folder</button>
              <button class="btn sm" id="btnReloadSkills" data-tip="Hot-reload all workspace, global &amp; built-in skills">Reload</button>
            </div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px">
            <div class="skill-filters" id="skillFilters">
              <button type="button" class="skill-filter-btn active" data-scope="all">All</button>
              <button type="button" class="skill-filter-btn" data-scope="workspace">Workspace</button>
              <button type="button" class="skill-filter-btn" data-scope="global">Global</button>
              <button type="button" class="skill-filter-btn" data-scope="builtin">Built-in</button>
            </div>
            <span class="badge" id="skillsSummaryBadge">0 skills</span>
          </div>
          <div class="setting-card" id="skillsCardWrap">
            <div class="skill-editor-box" id="skillEditorBox">
              <div class="grid-2">
                <div class="field">
                  <label for="skillEditName">Skill Name (slug)</label>
                  <input type="text" id="skillEditName" placeholder="e.g. sql-server-tuning" />
                </div>
                <div class="field">
                  <label for="skillEditScope">Scope</label>
                  <select id="skillEditScope">
                    <option value="workspace">Local Workspace (.reef/skills)</option>
                    <option value="global">Global All Projects (%APPDATA%/Reef/skills)</option>
                  </select>
                </div>
              </div>
              <div class="field">
                <label for="skillEditDesc">Description (when should the agent use this skill?)</label>
                <input type="text" id="skillEditDesc" placeholder="Short 1-line description of when Reef should activate this skill" />
              </div>
              <div class="field" style="margin-bottom:10px">
                <label for="skillEditBody">Instructions (Markdown)</label>
                <textarea id="skillEditBody" rows="7" placeholder="# My Skill&#10;&#10;## Workflow&#10;1. ..." style="width:100%;min-height:130px;resize:vertical;font-family:var(--font-mono);font-size:12px;line-height:1.45"></textarea>
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px">
                <button type="button" class="btn sm" id="btnCancelSkillEdit">Cancel</button>
                <button type="button" class="btn primary sm" id="btnSaveSkill">Save Skill</button>
              </div>
            </div>
            <div class="skill-dirs-hint" id="skillDirsHint"></div>
            <div id="skillsCard"></div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:22px;margin-bottom:8px">
            <h2 class="sub-heading" style="margin:0">Automation Recipes &amp; Schedules</h2>
            <div style="display:flex;gap:6px">
              <button type="button" class="btn sm" id="btnNewRecipe" data-tip="Create a reusable YAML recipe">+ New Recipe</button>
              <button type="button" class="btn primary sm" id="btnNewSchedule" data-tip="Add a cron or file-watcher background task">+ New Schedule</button>
            </div>
          </div>
          <div class="setting-card" id="recipesSchedWrap">
            <div class="skill-editor-box" id="recipeEditorBox">
              <div class="grid-2">
                <div class="field">
                  <label for="recEditTitle">Recipe Title</label>
                  <input type="text" id="recEditTitle" placeholder="e.g. Nightly Security Audit" />
                </div>
                <div class="field">
                  <label for="recEditMode">Workflow Mode</label>
                  <select id="recEditMode">
                    <option value="act">Standard (Act)</option>
                    <option value="plan">Plan (Read-Only)</option>
                    <option value="research">Research</option>
                    <option value="pc_ops">PC-Ops</option>
                    <option value="debug">Debug</option>
                  </select>
                </div>
              </div>
              <div class="field">
                <label for="recEditDesc">Description</label>
                <input type="text" id="recEditDesc" placeholder="Short summary of what this recipe automates" />
              </div>
              <div class="field" style="margin-bottom:10px">
                <label for="recEditPrompt">Prompt / Steps</label>
                <textarea id="recEditPrompt" rows="4" placeholder="1. Run cargo test&#10;2. Summarize any regressions..." style="width:100%;min-height:84px;resize:vertical;font-family:var(--font-mono);font-size:12px;line-height:1.45"></textarea>
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px">
                <button type="button" class="btn sm" id="btnCancelRecipe">Cancel</button>
                <button type="button" class="btn primary sm" id="btnSaveRecipe">Save Recipe</button>
              </div>
            </div>
            <div class="skill-editor-box" id="schedEditorBox">
              <div class="grid-2">
                <div class="field">
                  <label for="schedEditName">Schedule Name</label>
                  <input type="text" id="schedEditName" placeholder="e.g. Morning Diff Check" />
                </div>
                <div class="field">
                  <label for="schedEditKind">Trigger Type</label>
                  <select id="schedEditKind">
                    <option value="cron">Cron Expression</option>
                    <option value="watch">File Watcher Path</option>
                  </select>
                </div>
              </div>
              <div class="field">
                <label for="schedEditExpr" id="schedEditExprLbl">Cron Expression (e.g. <code>0 9 * * 1-5</code>)</label>
                <input type="text" id="schedEditExpr" placeholder="0 9 * * 1-5" />
              </div>
              <div class="field" style="margin-bottom:10px">
                <label for="schedEditPrompt">Task Prompt</label>
                <textarea id="schedEditPrompt" rows="3" placeholder="Check git status and summarize pending changes." style="width:100%;min-height:68px;resize:vertical;font-family:var(--font-mono);font-size:12px;line-height:1.45"></textarea>
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px">
                <button type="button" class="btn sm" id="btnCancelSched">Cancel</button>
                <button type="button" class="btn primary sm" id="btnSaveSched">Save Schedule</button>
              </div>
            </div>
            <div id="recipesSchedCard"></div>
          </div>
        </section>
      </div>
    </main>
  </div>

  <div class="toast" id="toast"></div>
  <div class="floating-tip" id="floatingTip" role="tooltip"></div>
  <script id="reef-settings-bootstrap" type="application/json">${safeBootJson}</script>

  <script src="${brandUri}"></script>
  <script src="${iconsUri}"></script>
  <script src="${reefyMapUri}"></script>
  <script src="${reefyEngineUri}"></script>
  <script>
    (function () {
      const vscode = acquireVsCodeApi();
      const B = window.ReefBrand;
      const MI = window.ReefModelIcons || { renderModelIcon: () => "" };
      const $ = (id) => document.getElementById(id);
      const esc = (s) =>
        String(s || "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#39;");

      const EFFORT_TIERS = [
        { id: "default", label: "Auto" },
        { id: "off", label: "Off" },
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
        { id: "max", label: "Max" },
      ];
      const RGB_QUICK_SWATCHES = [
        { name: "Cobalt Blue", hex: "#2563eb" },
        { name: "Coral Neon", hex: "#ff4d6d" },
        { name: "Emerald Mint", hex: "#10b981" },
        { name: "Cyber Cyan", hex: "#51deff" },
        { name: "Electric Violet", hex: "#8b5cf6" },
        { name: "Solar Gold", hex: "#f59e0b" },
        { name: "Crimson Red", hex: "#ef4444" },
        { name: "Lime Pulse", hex: "#84cc16" },
        { name: "Hot Magenta", hex: "#ec4899" },
        { name: "Arctic Silver", hex: "#cbd5e1" },
      ];

      const st = {
        section: "${safeInit}",
        online: false,
        caps: null,
        telemetry: null,
        themeId: "obsidian",
        customAccent: "",
        customBg: "",
        uiStyle: "standard",
        draftThemeId: "obsidian",
        draftAccent: "",
        draftBg: "",
        draftStyle: "standard",
        mascot: {
          mascot_enabled: true,
          mascot_roaming: true,
          mascot_speech_bubbles: true,
          mascot_skin: "techwear",
          mascot_hair: "long_wave",
          mascot_cosmetics: [],
          mascot_scale: 1,
          mascot_lang: "auto",
          mascot_sync_theme: true,
          mascot_part_colors: {},
        },
        mcpPresets: [],
        mcpConfigured: {},
        mcpSources: {},
        mcpConnected: {},
        mcpCachedCounts: {},
        mcpCachedTools: {},
        mcpConfigPath: "",
        mcpRawJson: "",
        mcpHealthMap: {},
        mcpTestingSet: {},
        skills: [],
        skillFilter: "all",
        workspaceSkillsDir: "",
        globalSkillsDir: "",
        recipes: [],
        schedules: [],
      };

      function showToast(msg) {
        const el = $("toast");
        if (!el) return;
        el.textContent = msg;
        el.classList.add("show");
        clearTimeout(el._t);
        el._t = setTimeout(() => el.classList.remove("show"), 2200);
      }

      function applyThemeVars(themeId, accent, customBg, uiStyle) {
        st.themeId = themeId || "obsidian";
        st.customAccent = accent || "";
        st.customBg = customBg || "";
        st.uiStyle = uiStyle === "pixel" ? "pixel" : "standard";
        const t = B.resolveTheme(st.themeId, st.customAccent, st.customBg, st.uiStyle);
        const rs = document.documentElement.style;
        rs.setProperty("--bg", t.bg);
        rs.setProperty("--panel", t.panel);
        rs.setProperty("--card", t.card);
        rs.setProperty("--subcard", t.subcard);
        rs.setProperty("--input", t.input);
        rs.setProperty("--border", t.border);
        rs.setProperty("--border-hi", t.borderHi);
        rs.setProperty("--accent", t.accent);
        rs.setProperty("--accent-hover", t.accentHover);
        rs.setProperty("--accent-fg", t.accentFg || "#ffffff");
        rs.setProperty("--sky", t.sky);
        rs.setProperty("--sky-bright", t.skyBright);
        rs.setProperty("--text", t.text);
        rs.setProperty("--text-bright", t.textBright);
        rs.setProperty("--muted", t.muted);
        rs.colorScheme = t.kind === "light" ? "light" : "dark";
        if (document.documentElement.setAttribute) {
          document.documentElement.setAttribute("data-ui-style", t.uiStyle);
          document.documentElement.setAttribute("data-theme-kind", t.kind);
        }
        if ($("navLogo")) $("navLogo").innerHTML = B.buildAppIconSvg(t, 28);
        if (reefyPreviewEngine) {
          reefyPreviewEngine.setThemeAccent(t.accent, st.mascot.mascot_sync_theme !== false);
        }
      }

      let reefyPreviewEngine = null;
      function ensureReefyPreview() {
        const cvs = $("reefyPreviewCanvas");
        const SDK = window.ReefCompanionSDK;
        if (!cvs || !SDK || !SDK.ReefCompanionEngine) return;
        const t = B.resolveTheme(st.themeId, st.customAccent, st.customBg, st.uiStyle);
        if (!reefyPreviewEngine) {
          const base = (document.body && document.body.getAttribute("data-reefy-assets")) || "./reefy/assets";
          reefyPreviewEngine = new SDK.ReefCompanionEngine(cvs, {
            assetsBaseUrl: base,
            scale: 2,
            skin: st.mascot.mascot_skin || "techwear",
            hairStyle: st.mascot.mascot_hair || "long_wave",
            accentHex: t.accent,
            syncHairWithTheme: st.mascot.mascot_sync_theme !== false,
            partColors: st.mascot.mascot_part_colors || {},
            cosmetics: st.mascot.mascot_cosmetics || [],
            autoIdle: true,
            onStateChange: (mode) => {
              if ($("reefyPreviewStatus")) $("reefyPreviewStatus").textContent = "Preview state: " + mode;
            },
          });
          reefyPreviewEngine.init().catch(() => {});
        } else {
          reefyPreviewEngine.setMascotConfig({
            skin: st.mascot.mascot_skin || "techwear",
            hairStyle: st.mascot.mascot_hair || "long_wave",
            accentHex: t.accent,
            syncHairWithTheme: st.mascot.mascot_sync_theme !== false,
            partColors: st.mascot.mascot_part_colors || {},
            cosmetics: st.mascot.mascot_cosmetics || [],
            scale: 2,
          });
        }
      }

      function resolveMascotPx(raw) {
        const n = Number(raw);
        if (n === 2) return 202;
        if (!Number.isFinite(n) || n <= 1) return 102;
        return Math.max(64, Math.min(240, Math.round(n)));
      }

      function renderReefySection() {
        const m = st.mascot || {};
        const curPx = resolveMascotPx(m.mascot_scale);
        if ($("setMascotEnabled")) $("setMascotEnabled").checked = m.mascot_enabled !== false;
        if ($("setMascotRoaming")) $("setMascotRoaming").checked = m.mascot_roaming !== false;
        if ($("setMascotBubbles")) $("setMascotBubbles").checked = m.mascot_speech_bubbles !== false;
        if ($("setMascotLang")) $("setMascotLang").value = m.mascot_lang || "auto";
        if ($("setMascotScale")) $("setMascotScale").value = String(curPx);
        if ($("mascotScaleValue")) $("mascotScaleValue").textContent = curPx + "px";
        document.querySelectorAll(".reefy-size-btn").forEach((b) => {
          b.classList.toggle("active", Number(b.dataset.px) === curPx);
        });
        if ($("setMascotSyncTheme")) $("setMascotSyncTheme").checked = m.mascot_sync_theme !== false;

        const SDK = window.ReefCompanionSDK || {};
        const skins = SDK.SKINS_CATALOG || [
          { id: "techwear", label: "Reef Onyx" },
          { id: "hoodie", label: "Dev Hoodie" },
          { id: "haori", label: "Cyber Haori" },
          { id: "cafe", label: "Tech Cafe" },
          { id: "sailor", label: "Cyber Sailor" },
          { id: "pajama", label: "Shark Pajama" },
          { id: "cardigan", label: "Cozy Cardigan" },
        ];
        const hairs = SDK.HAIR_CATALOG || [
          { id: "long_wave", label: "Long Wave" },
          { id: "short_bob", label: "Short Bob" },
          { id: "twin_tails", label: "Twin-Tails" },
          { id: "high_ponytail", label: "High Ponytail" },
        ];
        const cosmetics = SDK.COSMETICS_CATALOG || [
          { id: "glasses", label: "Dev Glasses" },
          { id: "shades", label: "Pixel Shades" },
          { id: "halo", label: "Cyber Halo" },
          { id: "bow", label: "Accent Bow" },
          { id: "scarf", label: "Reef Scarf" },
          { id: "headphones", label: "Studio Cans" },
          { id: "beret", label: "Artist Beret" },
          { id: "star_clip", label: "Holo Star" },
        ];

        const curCos = new Set(Array.isArray(m.mascot_cosmetics) ? m.mascot_cosmetics : []);
        if ($("reefySkinGrid")) {
          $("reefySkinGrid").innerHTML = skins
            .map(
              (sk) =>
                '<button type="button" class="wardrobe-pill ' +
                (m.mascot_skin === sk.id ? "active" : "") +
                '" data-skin="' + esc(sk.id) + '">' + esc(sk.label) + "</button>"
            )
            .join("");
          $("reefySkinGrid").querySelectorAll(".wardrobe-pill").forEach((b) =>
            b.addEventListener("click", () => pushMascotPatch({ mascot_skin: b.dataset.skin }))
          );
        }
        if ($("reefyHairGrid")) {
          $("reefyHairGrid").innerHTML = hairs
            .map(
              (h) =>
                '<button type="button" class="wardrobe-pill ' +
                (m.mascot_hair === h.id ? "active" : "") +
                '" data-hair="' + esc(h.id) + '">' + esc(h.label) + "</button>"
            )
            .join("");
          $("reefyHairGrid").querySelectorAll(".wardrobe-pill").forEach((b) =>
            b.addEventListener("click", () => pushMascotPatch({ mascot_hair: b.dataset.hair }))
          );
        }
        if ($("reefyCosmeticsGrid")) {
          $("reefyCosmeticsGrid").innerHTML = cosmetics
            .map(
              (c) =>
                '<button type="button" class="wardrobe-pill ' +
                (curCos.has(c.id) ? "active" : "") +
                '" data-cos="' + esc(c.id) + '">' + esc(c.label) + "</button>"
            )
            .join("");
          $("reefyCosmeticsGrid").querySelectorAll(".wardrobe-pill").forEach((b) =>
            b.addEventListener("click", () => {
              const next = new Set(Array.isArray(st.mascot.mascot_cosmetics) ? st.mascot.mascot_cosmetics : []);
              if (next.has(b.dataset.cos)) next.delete(b.dataset.cos);
              else next.add(b.dataset.cos);
              pushMascotPatch({ mascot_cosmetics: Array.from(next) });
            })
          );
        }
        const pc = m.mascot_part_colors || {};
        document.querySelectorAll(".reefy-part-color").forEach((inp) => {
          const part = inp.dataset.part;
          if (pc[part] && /^#[0-9a-fA-F]{6}$/.test(pc[part])) inp.value = pc[part];
        });
        ensureReefyPreview();
      }

      function pushMascotPatch(patch) {
        st.mascot = { ...st.mascot, ...patch };
        if (patch.mascot_part_colors) {
          st.mascot.mascot_part_colors = { ...(st.mascot.mascot_part_colors || {}), ...patch.mascot_part_colors };
        }
        renderReefySection();
        vscode.postMessage({ type: "updateMascotConfig", patch });
      }

      function setSection(sec) {
        const valid = ["general", "appearance", "reefy", "models", "keys", "permissions", "tools"];
        const mapLegacy = { orchestrator: "models", theme: "appearance", usage: "models", mascot: "reefy" };
        const norm = mapLegacy[sec] || (valid.includes(sec) ? sec : "general");
        st.section = norm;
        document.querySelectorAll(".nav-item").forEach((b) => {
          b.classList.toggle("active", b.dataset.sec === norm);
        });
        document.querySelectorAll(".sec-pane").forEach((p) => {
          p.classList.toggle("active", p.id === "sec-" + norm);
        });
        if (norm === "general") {
          vscode.postMessage({ type: "loadCustomRules" });
        }
        if (norm === "appearance") renderAppearance();
        if (norm === "reefy") renderReefySection();
        if (norm === "models") renderModels();
        if (norm === "keys") renderKeysList();
        if (norm === "tools") {
          vscode.postMessage({ type: "refreshMcpHub" });
          vscode.postMessage({ type: "refreshRecipes" });
          vscode.postMessage({ type: "refreshSchedules" });
          renderTools();
        }
      }

      function allModels() {
        const out = [];
        ((st.caps && st.caps.endpoints) || []).forEach((ep) => {
          if (!ep.enabled) return;
          (ep.discovered_models || []).forEach((m) => out.push({ ...m, provider: ep.id }));
        });
        return out;
      }

      function renderAppearance() {
        const t = B.resolveTheme(st.draftThemeId, st.draftAccent, st.draftBg, st.draftStyle);
        const rgb = (B.hexToRgb && B.hexToRgb(t.accent)) || [37, 99, 235];
        if ($("btnStyleStandard")) $("btnStyleStandard").classList.toggle("active", t.uiStyle !== "pixel");
        if ($("btnStylePixel")) $("btnStylePixel").classList.toggle("active", t.uiStyle === "pixel");
        if ($("themeIconPreview")) $("themeIconPreview").innerHTML = B.buildAppIconSvg(t, 54);
        if ($("themePreviewTitle")) {
          $("themePreviewTitle").textContent =
            B.BRAND.name + " · " + t.name + (t.uiStyle === "pixel" ? " · Pixel 2D" : "");
        }
        if ($("rgbReadout")) {
          $("rgbReadout").textContent =
            "BG " + t.bg + " · Accent RGB(" + rgb[0] + ", " + rgb[1] + ", " + rgb[2] + ") · " + t.accent;
        }
        if ($("customBgInput")) $("customBgInput").value = t.bg;
        if ($("customBgHex")) $("customBgHex").value = st.draftBg || "";
        if ($("bgKindBadge")) {
          $("bgKindBadge").textContent = t.kind === "light" ? "Light Surface" : "Dark Surface";
        }
        const bgp = $("bgPresets");
        if (bgp) {
          const list = B.BG_QUICK_SWATCHES || [];
          bgp.innerHTML = list
            .map(
              (sw) =>
                '<button type="button" class="rgb-dot-btn ' +
                (t.bg.toLowerCase() === sw.hex.toLowerCase() ? "active" : "") +
                '" style="background:' + sw.hex + ';box-shadow:inset 0 0 0 1px rgba(148,163,184,0.45)" data-hex="' + sw.hex + '" data-tip="' + esc(sw.name + " (" + sw.hex + ")") + '"></button>'
            )
            .join("");
          bgp.querySelectorAll(".rgb-dot-btn").forEach((b) => {
            b.addEventListener("click", () => {
              st.draftBg = b.dataset.hex;
              applyThemeVars(st.draftThemeId, st.draftAccent, st.draftBg, st.draftStyle);
              renderAppearance();
            });
          });
        }
        if ($("customAccentInput")) $("customAccentInput").value = t.accent;
        if ($("customAccentHex")) $("customAccentHex").value = t.accent;
        if ($("rgbR")) $("rgbR").value = String(rgb[0]);
        if ($("rgbG")) $("rgbG").value = String(rgb[1]);
        if ($("rgbB")) $("rgbB").value = String(rgb[2]);
        if ($("rgbRNum")) $("rgbRNum").value = String(rgb[0]);
        if ($("rgbGNum")) $("rgbGNum").value = String(rgb[1]);
        if ($("rgbBNum")) $("rgbBNum").value = String(rgb[2]);

        const rp = $("rgbPresets");
        if (rp) {
          rp.innerHTML = RGB_QUICK_SWATCHES.map(
            (sw) =>
              '<button type="button" class="rgb-dot-btn ' +
              (t.accent.toLowerCase() === sw.hex ? "active" : "") +
              '" style="background:' + sw.hex + '" data-hex="' + sw.hex + '" data-tip="' + esc(sw.name + " (" + sw.hex + ")") + '"></button>'
          ).join("");
          rp.querySelectorAll(".rgb-dot-btn").forEach((b) => {
            b.addEventListener("click", () => {
              st.draftAccent = b.dataset.hex;
              renderAppearance();
            });
          });
        }
        const grid = $("themeGrid");
        if (grid) {
          grid.innerHTML = (B.THEME_LIST || [])
            .map(
              (th) =>
                '<button type="button" class="theme-swatch ' + (st.draftThemeId === th.id ? "active" : "") + '" data-tid="' + esc(th.id) + '" data-tip="Switch preset to ' + esc(th.name) + '">' +
                '<div class="swatch-dots"><span class="swatch-dot" style="background:' + th.bg + '"></span><span class="swatch-dot" style="background:' + th.accent + '"></span></div>' +
                '<div class="swatch-info"><div class="swatch-name">' + esc(th.name) + '</div><div class="swatch-kind">' + esc(th.kind) + '</div></div></button>'
            )
            .join("");
          grid.querySelectorAll(".theme-swatch").forEach((b) => {
            b.addEventListener("click", () => {
              st.draftThemeId = b.dataset.tid;
              st.draftAccent = "";
              st.draftBg = "";
              applyThemeVars(st.draftThemeId, st.draftAccent, st.draftBg, st.draftStyle);
              renderAppearance();
            });
          });
        }
      }

      function updateRgb(r, g, b) {
        const cl = (v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0)));
        st.draftAccent = B.rgbToHex(cl(r), cl(g), cl(b));
        renderAppearance();
      }

      function renderModels() {
        const caps = st.caps || {};
        const models = allModels();
        const opts = models.map((m) => '<option value="' + esc(m.id) + '">' + esc(m.name || m.id) + "</option>").join("");
        if ($("orchPlannerModel")) {
          $("orchPlannerModel").innerHTML = opts;
          $("orchPlannerModel").value = caps.orchestrator_model || (models[0] && models[0].id) || "";
        }
        if ($("orchExecutorModel")) {
          $("orchExecutorModel").innerHTML = opts;
          $("orchExecutorModel").value = caps.worker_model || (models.find((m) => m.id.includes("glm")) || models[0] || {}).id || "";
        }
        if ($("orchPlannerEffort")) $("orchPlannerEffort").value = caps.orchestrator_effort || "high";
        if ($("orchExecutorEffort")) $("orchExecutorEffort").value = caps.worker_effort || "low";

        const card = $("modelsListCard");
        if (!card) return;
        if (!models.length) {
          card.innerHTML = '<div class="setting-row"><div class="sr-desc">No models discovered yet. Connect an API key in API Keys.</div></div>';
          return;
        }
        card.innerHTML = models
          .map((m) => {
            const ctx = m.context_window >= 1000000 ? Math.round(m.context_window / 1000000) + "M ctx" : Math.round(m.context_window / 1000) + "K ctx";
            const curEff = m.effort_override || "default";
            const effOpts = EFFORT_TIERS.map((t) => '<option value="' + t.id + '"' + (t.id === curEff ? " selected" : "") + ">" + esc(t.label) + "</option>").join("");
            return (
              '<div class="setting-row">' +
              '<div class="sr-left" style="display:flex;align-items:center;gap:11px">' +
              MI.renderModelIcon(m, 18) +
              '<div style="min-width:0;flex:1"><div class="sr-title">' + esc(m.name || m.id) + '</div>' +
              '<div class="sr-desc">' + ctx + (m.capabilities && m.capabilities.vision ? " · Vision" : "") + (m.capabilities && m.capabilities.reasoning ? " · Reasoning" : "") + "</div></div></div>" +
              '<div class="sr-right"><select class="model-eff-sel" data-mid="' + esc(m.id) + '" data-tip="Default thinking effort for this model">' + effOpts + "</select></div></div>"
            );
          })
          .join("");
        card.querySelectorAll(".model-eff-sel").forEach((sel) => {
          sel.addEventListener("change", () => {
            vscode.postMessage({ type: "setModelEffort", modelId: sel.dataset.mid, effort: sel.value });
            showToast("Updated default effort for " + sel.dataset.mid.split("/").pop());
          });
        });
      }

      function fmtTok(n) {
        const v = Number(n || 0);
        if (v >= 1000000) return (v / 1000000).toFixed(2) + "M";
        if (v >= 1000) return (v / 1000).toFixed(1) + "K";
        return String(v);
      }

      function renderKeysList() {
        const listEl = $("connectedKeysList");
        const cntBadge = $("keysCountBadge");
        if (!listEl) return;
        const eps = ((st.caps && st.caps.endpoints) || []).filter((e) => e.key_configured || e.enabled);
        const activeEps = eps.filter((e) => e.enabled && e.key_configured);
        if (cntBadge) cntBadge.textContent = activeEps.length + " active · " + eps.length + " total";
        if (!eps.length) {
          listEl.innerHTML = '<div class="setting-row"><div class="sr-desc">No API keys configured yet. Paste a key above to connect.</div></div>';
          return;
        }
        const tel = st.telemetry;
        const telAcct = tel && tel.supported && tel.account ? tel.account : null;
        listEl.innerHTML = eps
          .map((ep) => {
            const count = (ep.discovered_models || []).length;
            const on = !!(ep.enabled && ep.key_configured);
            const protoShort = String(ep.protocol || "").replace("_messages", "").replace("_compat", "");
            let quotaHtml = "";
            if (telAcct && tel.endpoint_id && String(tel.endpoint_id).toLowerCase() === String(ep.id).toLowerCase()) {
              const balVnd = telAcct.balance_vnd != null ? Number(telAcct.balance_vnd) : null;
              const balUsd = telAcct.balance_usd != null ? Number(telAcct.balance_usd) : null;
              const freeLim = Number(telAcct.daily_free_limit_tokens || telAcct.daily_free_tokens || telAcct.free_quota_limit || 0);
              const rawRem =
                telAcct.daily_free_remaining_tokens != null
                  ? telAcct.daily_free_remaining_tokens
                  : telAcct.free_tokens_remaining != null
                  ? telAcct.free_tokens_remaining
                  : telAcct.free_quota_remaining;
              const freeRem =
                rawRem != null
                  ? Number(rawRem)
                  : freeLim > 0 && telAcct.daily_free_used_tokens != null
                  ? Math.max(0, freeLim - Number(telAcct.daily_free_used_tokens))
                  : 0;
              const freeUsed = freeLim > 0 ? Math.max(0, freeLim - freeRem) : 0;
              const freePct = freeLim > 0 ? Math.max(0, Math.min(100, Math.round((freeRem / freeLim) * 100))) : 0;
              const fillCls = freeRem === 0 ? "empty" : freePct <= 20 ? "warn" : "";
              const balStr =
                balVnd !== null
                  ? balVnd.toLocaleString("en-US") + " đ"
                  : balUsd !== null
                  ? "$" + balUsd.toFixed(2)
                  : "Connected";
              quotaHtml =
                '<div class="key-quota">' +
                '<div class="key-quota-top">' +
                '<span>Wallet: <strong style="color:var(--ok)">' + esc(balStr) + "</strong></span>" +
                (freeLim > 0
                  ? '<span>Daily Free: <strong>' + fmtTok(freeRem) + "</strong> / " + fmtTok(freeLim) + " (" + freePct + "%) · Used " + fmtTok(freeUsed) + "</span>"
                  : "<span>Standard API billing</span>") +
                "</div>" +
                (freeLim > 0
                  ? '<div class="key-quota-bar"><div class="key-quota-fill ' + fillCls + '" style="width:' + freePct + '%"></div></div>'
                  : "") +
                "</div>";
            }
            return (
              '<div class="key-item">' +
              '<div class="key-main">' +
              '<span class="key-dot ' + (on ? "on" : "") + '" data-tip="' + (on ? "Active encrypted key" : "Standby / disabled") + '"></span>' +
              '<div style="min-width:0;flex:1">' +
              '<div class="key-head">' +
              '<span class="key-name">' + esc(ep.id) + "</span>" +
              '<span class="badge ' + (on ? "ok" : "") + '">' + (on ? count + " models" : "Standby") + "</span>" +
              (protoShort ? '<span class="badge">' + esc(protoShort) + "</span>" : "") +
              "</div>" +
              '<div class="key-mono" title="' + esc((ep.masked_key || "") + " · " + (ep.base_url || "")) + '">' + esc(ep.masked_key || "No key stored") + (ep.base_url ? " · " + esc(ep.base_url) : "") + "</div>" +
              quotaHtml +
              "</div></div>" +
              '<div class="key-actions">' +
              '<button type="button" class="btn sm key-ref-btn" data-tip="Refresh discovered models &amp; quota">Refresh</button>' +
              (ep.key_configured ? '<button type="button" class="btn danger sm key-del-btn" data-id="' + esc(ep.id) + '" data-tip="Remove key from DPAPI vault">Remove</button>' : "") +
              "</div></div>"
            );
          })
          .join("");
        listEl.querySelectorAll(".key-ref-btn").forEach((b) =>
          b.addEventListener("click", () => {
            vscode.postMessage({ type: "refreshModels" });
            showToast("Refreshing models...");
          })
        );
        listEl.querySelectorAll(".key-del-btn").forEach((b) =>
          b.addEventListener("click", () => {
            vscode.postMessage({ type: "removeApiKey", keyId: b.dataset.id });
            showToast("Removed key " + b.dataset.id);
          })
        );
      }

      function renderSkillsList() {
        const card = $("skillsCard");
        if (!card) return;
        const all = st.skills || [];
        const wsCnt = all.filter((s) => s.source === "workspace").length;
        const glCnt = all.filter((s) => s.source === "global").length;
        const biCnt = all.filter((s) => s.source === "builtin").length;
        if ($("skillsSummaryBadge")) {
          $("skillsSummaryBadge").textContent = all.length + " total · " + wsCnt + " workspace · " + glCnt + " global · " + biCnt + " built-in";
        }
        if ($("skillDirsHint")) {
          const parts = [];
          if (st.workspaceSkillsDir) parts.push("Workspace: " + st.workspaceSkillsDir);
          if (st.globalSkillsDir) parts.push("Global: " + st.globalSkillsDir);
          $("skillDirsHint").textContent = parts.join("  |  ") || "Workspace: .reef/skills  |  Global: %APPDATA%/Reef/skills";
        }
        document.querySelectorAll(".skill-filter-btn").forEach((b) =>
          b.classList.toggle("active", b.dataset.scope === st.skillFilter)
        );
        const filtered = st.skillFilter === "all" ? all : all.filter((s) => s.source === st.skillFilter);
        if (!filtered.length) {
          card.innerHTML =
            '<div class="setting-row"><div class="sr-desc">No skills in this scope yet. Click <strong>+ New Skill</strong> or <strong>Import Skill (.md)</strong> to add one.</div></div>';
          return;
        }
        card.innerHTML = filtered
          .map((s) => {
            const sc = s.source || "builtin";
            const badgeCls = sc === "workspace" ? "ws" : sc === "global" ? "gl" : "";
            const badgeLbl = sc === "workspace" ? "Workspace" : sc === "global" ? "Global" : "Built-in";
            const editLbl = sc === "builtin" ? "Customize" : "Edit";
            return (
              '<div class="setting-row">' +
              '<div class="sr-left">' +
              '<div class="sr-title">' + esc(s.name) + ' <span class="badge ' + badgeCls + '">' + badgeLbl + "</span></div>" +
              '<div class="sr-desc">' + esc((s.description || "").slice(0, 160)) + "</div>" +
              "</div>" +
              '<div class="sr-right" style="display:flex;gap:5px;flex-wrap:wrap">' +
              '<button type="button" class="btn sm sk-run-btn" data-name="' + esc(s.name) + '" data-tip="Insert /skill:' + esc(s.name) + ' into chat">Run</button>' +
              '<button type="button" class="btn sm sk-edit-btn" data-name="' + esc(s.name) + '" data-scope="' + esc(sc) + '">' + editLbl + "</button>" +
              (s.path ? '<button type="button" class="btn sm sk-open-btn" data-path="' + esc(s.path) + '">Open</button>' : "") +
              (sc !== "builtin" ? '<button type="button" class="btn danger sm sk-del-btn" data-name="' + esc(s.name) + '" data-scope="' + esc(sc) + '">Delete</button>' : "") +
              "</div></div>"
            );
          })
          .join("");

        card.querySelectorAll(".sk-run-btn").forEach((b) =>
          b.addEventListener("click", () => {
            vscode.postMessage({ type: "runSkillInChat", name: b.dataset.name });
            showToast("Inserted /skill:" + b.dataset.name + " in chat");
          })
        );
        card.querySelectorAll(".sk-edit-btn").forEach((b) =>
          b.addEventListener("click", () => {
            vscode.postMessage({ type: "readSkill", name: b.dataset.name });
          })
        );
        card.querySelectorAll(".sk-open-btn").forEach((b) =>
          b.addEventListener("click", () => {
            vscode.postMessage({ type: "openFile", path: b.dataset.path });
          })
        );
        card.querySelectorAll(".sk-del-btn").forEach((b) =>
          b.addEventListener("click", () => {
            vscode.postMessage({ type: "deleteSkill", name: b.dataset.name, scope: b.dataset.scope });
            showToast("Deleted skill " + b.dataset.name);
          })
        );
      }

      function renderTools() {
        const caps = st.caps || {};
        if ($("toolsEngineCard")) {
          const ocrDetail = caps.ocr_engine || "Offline screen & image text extraction engine.";
          const sttDetail = caps.stt_engine || "Offline Rust Speech-to-Text engine (Whisper-Small KV-Cache).";
          const rpcCount = caps.mcp_tools_count || 48;
          const coreCount = caps.core_tools_count || 17;
          $("toolsEngineCard").innerHTML =
            '<div class="setting-row"><div class="sr-left"><div class="sr-title">Offline OCR Engine</div><div class="sr-desc">' + esc(ocrDetail) + '</div></div><div class="sr-right"><span class="badge ' + (caps.ocr_available ? "ok" : "") + '">' + (caps.ocr_available ? "Ready" : "Unavailable") + "</span></div></div>" +
            '<div class="setting-row"><div class="sr-left"><div class="sr-title">Offline Speech-to-Text</div><div class="sr-desc">' + esc(sttDetail) + '</div></div><div class="sr-right"><span class="badge ' + (caps.stt_available ? "ok" : "") + '">' + (caps.stt_available ? "Ready" : "Unavailable") + "</span></div></div>" +
            '<div class="setting-row"><div class="sr-left"><div class="sr-title">Local MCP Server</div><div class="sr-desc">Expose Reef agent tools over Named Pipe &amp; stdio.</div></div><div class="sr-right"><span class="badge accent">' + rpcCount + " RPC · " + coreCount + " Core Tools · Active</span></div></div>";
        }
        if ($("mcpHubCard")) {
          const configuredMap = st.mcpConfigured || {};
          const sourcesMap = st.mcpSources || {};
          const connectedMap = st.mcpConnected || {};
          const counts = st.mcpCachedCounts || {};
          const cachedToolsMap = st.mcpCachedTools || {};
          const healthMap = st.mcpHealthMap || {};
          const testingMap = st.mcpTestingSet || {};
          const entries = Object.entries(configuredMap);
          let connectedCnt = 0;
          let totalDiscoveredTools = 0;
          for (const [k, cfg] of entries) {
            const live = connectedMap[k];
            const h = healthMap[k];
            const isAlive = !!(live && live.alive) || !!(h && h.alive);
            if (isAlive && !cfg.disabled) connectedCnt++;
            const tc = (live && typeof live.tool_count === "number")
              ? live.tool_count
              : (h && h.alive && typeof h.tool_count === "number")
              ? h.tool_count
              : (typeof counts[k] === "number" ? counts[k] : 0);
            if (!cfg.disabled) totalDiscoveredTools += tc;
          }
          if ($("mcpSummaryBadge")) {
            $("mcpSummaryBadge").className = "badge " + (connectedCnt > 0 ? "ok" : "");
            $("mcpSummaryBadge").textContent =
              connectedCnt + " connected · " + entries.length + " configured" +
              (totalDiscoveredTools > 0 ? " · " + totalDiscoveredTools + " tools" : "");
          }
          if ($("mcpConfigPathHint") && st.mcpConfigPath) {
            $("mcpConfigPathHint").textContent = "Config: " + st.mcpConfigPath;
          }
          const customRows = entries.length
            ? entries
                .map(([k, cfg]) => {
                  const isHttp = !!(cfg.url && /^https?:\\/\\//i.test(String(cfg.url)));
                  const target = isHttp
                    ? cfg.url
                    : (cfg.command || "") + (Array.isArray(cfg.args) && cfg.args.length ? " " + cfg.args.join(" ") : "");
                  const src = sourcesMap[k] || "global";
                  const live = connectedMap[k] || null;
                  const h = healthMap[k] || null;
                  const isTesting = !!testingMap[k];
                  const tCount = live && typeof live.tool_count === "number"
                    ? live.tool_count
                    : h && h.alive && typeof h.tool_count === "number"
                    ? h.tool_count
                    : typeof counts[k] === "number"
                    ? counts[k]
                    : null;
                  const toolsList =
                    (live && Array.isArray(live.tools) && live.tools.length ? live.tools : null) ||
                    (h && Array.isArray(h.tools) && h.tools.length ? h.tools : null) ||
                    (Array.isArray(cachedToolsMap[k]) && cachedToolsMap[k].length ? cachedToolsMap[k] : []);
                  const envKeys = cfg.env && typeof cfg.env === "object" ? Object.keys(cfg.env) : [];
                  let dotColor = "#64748b";
                  let healthBadge = '<span class="badge">' + (cfg.disabled ? "Disabled" : "Not connected yet") + "</span>";
                  let healthErrLine = "";
                  if (cfg.disabled) {
                    dotColor = "#64748b";
                    healthBadge = '<span class="badge">Disabled</span>';
                  } else if (isTesting) {
                    dotColor = "#f59e0b";
                    healthBadge = '<span class="badge warn">Connecting...</span>';
                  } else if ((h && h.alive) || (live && live.alive)) {
                    dotColor = "#22c55e";
                    const latStr = h && typeof h.latency_ms === "number" ? " · " + h.latency_ms + "ms" : "";
                    healthBadge = '<span class="badge ok">Connected' + latStr + (tCount !== null ? " · " + tCount + " tools" : "") + "</span>";
                  } else if (h && h.alive === false) {
                    dotColor = "#ef4444";
                    healthBadge = '<span class="badge" style="border-color:rgba(239,68,68,0.45);color:#f87171">Offline</span>';
                    if (h.error) {
                      healthErrLine = '<div style="font-size:11px;color:#f87171;margin-top:3px;word-break:break-word">' + esc(String(h.error).slice(0, 180)) + "</div>";
                    }
                  } else if (tCount !== null && tCount > 0) {
                    dotColor = "#38bdf8";
                    healthBadge = '<span class="badge accent">Ready · ' + tCount + " cached tools</span>";
                  }
                  const toolsDrawerHtml = toolsList.length
                    ? '<details style="margin-top:5px"><summary style="font-size:11.5px;color:var(--sky);cursor:pointer;user-select:none">View ' +
                      toolsList.length +
                      ' discovered tool' + (toolsList.length === 1 ? "" : "s") +
                      '</summary><div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:5px;max-height:92px;overflow-y:auto">' +
                      toolsList.map((tn) => '<span class="badge" style="font-family:var(--font-mono);font-size:10.5px">' + esc(tn) + "</span>").join("") +
                      "</div></details>"
                    : "";
                  const envHintHtml = envKeys.length
                    ? '<div style="font-size:11px;color:var(--muted);margin-top:2px">ENV: ' + esc(envKeys.join(", ")) + "</div>"
                    : "";
                  return (
                    '<div class="setting-row"><div class="sr-left"><div class="sr-title" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
                    '<span style="width:8px;height:8px;border-radius:999px;background:' + dotColor + ';display:inline-block;flex-shrink:0"></span>' +
                    "<span>" + esc(k) + "</span>" +
                    '<span class="badge">' + (isHttp ? "http/sse" : "stdio") + "</span>" +
                    (src !== "global" ? '<span class="badge accent">' + esc(src) + "</span>" : "") +
                    '</div><div class="sr-desc" style="font-family:var(--font-mono);word-break:break-all">' +
                    esc(target) +
                    "</div>" +
                    envHintHtml +
                    healthErrLine +
                    toolsDrawerHtml +
                    '</div><div class="sr-right" style="display:flex;gap:5px;align-items:center;flex-wrap:wrap">' +
                    healthBadge +
                    '<button type="button" class="btn sm test-mcp-btn" data-id="' + esc(k) + '"' + (isTesting || cfg.disabled ? " disabled" : "") + '>' + (live && live.alive ? "Retest" : "Connect") + "</button>" +
                    '<button type="button" class="btn sm edit-mcp-btn" data-id="' + esc(k) + '">Edit</button>' +
                    '<button type="button" class="btn sm toggle-custom-mcp" data-id="' + esc(k) + '" data-disabled="' + (cfg.disabled ? "true" : "false") + '">' + (cfg.disabled ? "Enable" : "Disable") + "</button>" +
                    '<button type="button" class="btn danger sm del-mcp" data-id="' + esc(k) + '">Remove</button>' +
                    "</div></div>"
                  );
                })
                .join("")
            : '<div class="setting-row"><div class="sr-desc">No external MCP servers configured yet. Click <strong>+ Add Server</strong> to fill in the form, or <strong>Edit / Paste JSON</strong> to paste any MCP JSON config directly (no file needed).</div></div>';
          const presetRows = (st.mcpPresets || [])
            .map((p) => {
              const envInputHtml = p.env_key
                ? '<input type="password" class="mcp-preset-env" data-pid="' + esc(p.id) + '" placeholder="' + esc(p.env_hint || p.env_key) + '" style="width:165px;padding:4px 8px;font-size:12px" autocomplete="off" />'
                : "";
              return (
                '<div class="setting-row"><div class="sr-left"><div class="sr-title">' +
                esc(p.title) +
                '</div><div class="sr-desc">' +
                esc(p.description) +
                '</div></div><div class="sr-right" style="gap:6px;flex-wrap:wrap">' +
                envInputHtml +
                '<button type="button" class="btn sm ' + (p.enabled ? "ok" : "") + ' toggle-mcp" data-id="' + esc(p.id) + '" data-enable="' + (!p.enabled) + '">' + (p.enabled ? "Enabled" : "Enable") + "</button></div></div>"
              );
            })
            .join("");
          $("mcpHubCard").innerHTML =
            '<div class="skill-dirs-hint" style="font-weight:600">Connected &amp; Configured Servers (' + entries.length + ")</div>" +
            customRows +
            '<div class="skill-dirs-hint" style="font-weight:600;border-top:1px solid var(--border)">One-Click Quick Presets</div>' +
            presetRows;
          $("mcpHubCard").querySelectorAll(".toggle-mcp").forEach((b) =>
            b.addEventListener("click", () => {
              const pid = b.dataset.id;
              const envEl = $("mcpHubCard").querySelector('.mcp-preset-env[data-pid="' + pid + '"]');
              const envVal = envEl ? envEl.value.trim() : "";
              if (b.dataset.enable === "true") st.mcpTestingSet[pid] = true;
              renderTools();
              vscode.postMessage({ type: "toggleMcpPreset", presetId: pid, enable: b.dataset.enable === "true", envVal });
              if (envEl) envEl.value = "";
            })
          );
          $("mcpHubCard").querySelectorAll(".test-mcp-btn").forEach((b) =>
            b.addEventListener("click", () => {
              const sid = b.dataset.id;
              st.mcpTestingSet[sid] = true;
              renderTools();
              vscode.postMessage({ type: "testMcpServer", server: sid });
            })
          );
          $("mcpHubCard").querySelectorAll(".edit-mcp-btn").forEach((b) =>
            b.addEventListener("click", () => {
              const sid = b.dataset.id;
              const cfg = (st.mcpConfigured || {})[sid];
              if (!cfg) return;
              const isHttp = !!(cfg.url && /^https?:\\/\\//i.test(String(cfg.url)));
              if ($("mcpJsonBox")) $("mcpJsonBox").classList.remove("show");
              if ($("mcpFormBox")) $("mcpFormBox").classList.add("show");
              if ($("mcpNewId")) $("mcpNewId").value = sid;
              if ($("mcpNewTransport")) {
                $("mcpNewTransport").value = isHttp ? "http" : "stdio";
                $("mcpNewTransport").dispatchEvent(new Event("change"));
              }
              if ($("mcpNewCmd")) $("mcpNewCmd").value = isHttp ? (cfg.url || "") : (cfg.command || "");
              if ($("mcpNewArgs")) {
                $("mcpNewArgs").value = isHttp
                  ? Object.entries(cfg.headers || {}).map(([hk, hv]) => hk + "=" + hv).join(", ")
                  : Array.isArray(cfg.args) ? cfg.args.join(" ") : "";
              }
              if ($("mcpNewEnv")) {
                $("mcpNewEnv").value = Object.entries(cfg.env || {}).map(([ek, ev]) => ek + "=" + ev).join("\\n");
              }
              if ($("mcpFormStatus")) $("mcpFormStatus").textContent = "Editing server '" + sid + "'";
              if ($("mcpNewId")) $("mcpNewId").focus();
            })
          );
          $("mcpHubCard").querySelectorAll(".toggle-custom-mcp").forEach((b) =>
            b.addEventListener("click", () => {
              const sid = b.dataset.id;
              const cfg = (st.mcpConfigured || {})[sid];
              if (!cfg) return;
              const nextDisabled = b.dataset.disabled !== "true";
              vscode.postMessage({
                type: "addCustomMcp",
                id: sid,
                command: cfg.command || undefined,
                args: cfg.args || [],
                url: cfg.url || undefined,
                headers: cfg.headers || undefined,
                env: cfg.env || undefined,
                cwd: cfg.cwd || undefined,
                disabled: nextDisabled,
                autoTest: !nextDisabled,
              });
              showToast((nextDisabled ? "Disabled" : "Enabled") + " MCP server " + sid);
            })
          );
          $("mcpHubCard").querySelectorAll(".del-mcp").forEach((b) =>
            b.addEventListener("click", () => {
              delete st.mcpHealthMap[b.dataset.id];
              delete st.mcpConnected[b.dataset.id];
              vscode.postMessage({ type: "removeCustomMcp", id: b.dataset.id });
              showToast("Removed MCP server " + b.dataset.id);
            })
          );
        }
        renderSkillsList();
        if ($("recipesSchedCard")) {
          const recRows = st.recipes
            .map((r) => '<div class="setting-row"><div class="sr-left"><div class="sr-title">' + esc(r.title) + '</div><div class="sr-desc">' + esc(r.description || r.path) + '</div></div><div class="sr-right"><span class="badge">Recipe</span></div></div>')
            .join("");
          const schRows = st.schedules
            .map((s) => '<div class="setting-row"><div class="sr-left"><div class="sr-title">' + esc(s.name) + '</div><div class="sr-desc">' + esc(s.prompt) + '</div></div><div class="sr-right"><button type="button" class="btn danger sm del-sched" data-id="' + esc(s.id) + '">Remove</button></div></div>')
            .join("");
          $("recipesSchedCard").innerHTML =
            recRows + schRows || '<div class="setting-row"><div class="sr-desc">No YAML recipes or scheduled automations configured.</div></div>';
          $("recipesSchedCard").querySelectorAll(".del-sched").forEach((b) =>
            b.addEventListener("click", () => vscode.postMessage({ type: "removeSchedule", id: b.dataset.id }))
          );
        }
      }

      function renderFimBadge(tokensToday, threshold) {
        const b = $("fimUsageBadge");
        if (!b) return;
        const tok = Math.max(0, Number(tokensToday || 0));
        const lim = Math.max(10000, Number(threshold || 200000));
        const isWarn = tok >= lim;
        b.classList.toggle("warn", isWarn);
        const tokLbl = fmtTok(tok);
        const limLbl = fmtTok(lim);
        b.textContent = isWarn
          ? "Warning: Today FIM " + tokLbl + " (>= " + limLbl + ")"
          : "Today FIM: " + tokLbl + " tokens";
      }

      function syncFromCaps() {
        const caps = st.caps || {};
        if ($("navFootSub")) {
          $("navFootSub").textContent = "v" + B.BRAND.version;
        }
        if ($("setBudget")) $("setBudget").value = String(caps.daily_budget_usd ?? 5.0);
        if ($("setPromptDeliveryMode")) {
          $("setPromptDeliveryMode").value = caps.prompt_delivery_mode === "direct" ? "direct" : "queue";
        }
        if ($("setSttLang") && caps.stt_language) $("setSttLang").value = caps.stt_language;
        if ($("setNotifyOnComplete")) $("setNotifyOnComplete").checked = caps.notify_on_complete !== false;
        if ($("setNotifySound")) $("setNotifySound").checked = caps.notify_sound !== false;
        if ($("setFimEnabled")) $("setFimEnabled").checked = !!caps.fim_enabled;
        if ($("setFimModel")) {
          const allMods = allModels();
          const curVal = caps.fim_model || "";
          $("setFimModel").innerHTML =
            '<option value="">Auto (fastest Flash)</option>' +
            allMods
              .map(
                (m) =>
                  '<option value="' + esc(m.id) + '">' + esc(m.name || m.id) + "</option>"
              )
              .join("");
          $("setFimModel").value = curVal;
        }
        const fimSt = caps.fim_status || {};
        renderFimBadge(
          fimSt.fim_tokens_today || 0,
          caps.fim_warn_threshold_tokens || fimSt.warning_threshold || 200000
        );
        const allowShell = caps.allow_worker_shell !== false;
        if ($("setAllowShell")) $("setAllowShell").checked = allowShell;
        if ($("permAllowShell")) $("permAllowShell").checked = allowShell;
        const permVal =
          caps.worker_write_mode === "staged"
            ? "review"
            : caps.safe_cmd_gate === true
            ? "auto"
            : "turbo";
        if ($("permPresetSelect")) $("permPresetSelect").value = permVal;
        if (caps.ui_theme) {
          st.draftThemeId = caps.ui_theme;
          st.draftAccent = caps.ui_accent || "";
          st.draftBg = caps.ui_bg || "";
          st.draftStyle = caps.ui_style === "pixel" ? "pixel" : "standard";
          applyThemeVars(st.draftThemeId, st.draftAccent, st.draftBg, st.draftStyle);
        }
        st.mascot = {
          mascot_enabled: caps.mascot_enabled !== false,
          mascot_roaming: caps.mascot_roaming !== false,
          mascot_speech_bubbles: caps.mascot_speech_bubbles !== false,
          mascot_skin: caps.mascot_skin || "techwear",
          mascot_hair: caps.mascot_hair || "long_wave",
          mascot_cosmetics: Array.isArray(caps.mascot_cosmetics) ? caps.mascot_cosmetics : [],
          mascot_scale: Number(caps.mascot_scale) || 1,
          mascot_lang: caps.mascot_lang || "auto",
          mascot_sync_theme: caps.mascot_sync_theme !== false,
          mascot_part_colors:
            caps.mascot_part_colors && typeof caps.mascot_part_colors === "object"
              ? caps.mascot_part_colors
              : {},
        };
        if (st.section === "appearance") renderAppearance();
        if (st.section === "reefy") renderReefySection();
        if (st.section === "models") renderModels();
        if (st.section === "keys") renderKeysList();
        if (st.section === "tools") renderTools();
      }

      // Viewport-clamped floating tooltip handler
      let activeTip = null;
      const tipEl = $("floatingTip");
      function hideTip() { activeTip = null; if (tipEl) tipEl.classList.remove("show"); }
      document.addEventListener("mouseover", (e) => {
        const t = e.target && e.target.closest ? e.target.closest("[data-tip]") : null;
        if (!t || !tipEl) { if (activeTip) hideTip(); return; }
        const txt = t.getAttribute("data-tip");
        if (!txt) return;
        activeTip = t;
        tipEl.textContent = txt;
        tipEl.classList.add("show");
        const r = t.getBoundingClientRect();
        const ew = tipEl.offsetWidth || 180;
        const eh = tipEl.offsetHeight || 30;
        const left = Math.max(8, Math.min(r.left + r.width / 2 - ew / 2, window.innerWidth - ew - 8));
        const top = r.top - eh - 8 < 8 ? r.bottom + 8 : r.top - eh - 8;
        tipEl.style.left = Math.round(left) + "px";
        tipEl.style.top = Math.round(top) + "px";
      });
      document.addEventListener("mouseout", (e) => {
        if (!activeTip) return;
        const rel = e.relatedTarget;
        if (!rel || !rel.closest || rel.closest("[data-tip]") !== activeTip) hideTip();
      });
      document.addEventListener("mousedown", hideTip);

      // Wire Navigation
      document.querySelectorAll(".nav-item").forEach((btn) =>
        btn.addEventListener("click", () => setSection(btn.dataset.sec))
      );

      // General
      if ($("setFimEnabled")) {
        $("setFimEnabled").addEventListener("change", () => {
          const on = $("setFimEnabled").checked;
          const model = $("setFimModel") ? $("setFimModel").value : "";
          vscode.postMessage({ type: "setFimConfig", enabled: on, model });
          showToast(on ? "Inline Code Suggestions enabled (warns at >= 200K tokens/day)" : "Inline Code Suggestions disabled (0 tokens)");
        });
      }
      if ($("setFimModel")) {
        $("setFimModel").addEventListener("change", () => {
          const on = $("setFimEnabled") ? $("setFimEnabled").checked : false;
          vscode.postMessage({ type: "setFimConfig", enabled: on, model: $("setFimModel").value });
          showToast("Updated Inline Code Suggestions model");
        });
      }
      function playSettingsPreviewChime() {
        try {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (!AC) return false;
          const ctx = new AC();
          const now = ctx.currentTime;
          const notes = [1046.5, 1318.5, 1567.98];
          notes.forEach((freq, idx) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = "sine";
            osc.frequency.setValueAtTime(freq, now + idx * 0.085);
            gain.gain.setValueAtTime(0.0001, now + idx * 0.085);
            gain.gain.exponentialRampToValueAtTime(0.09, now + idx * 0.085 + 0.018);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.085 + 0.28);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now + idx * 0.085);
            osc.stop(now + idx * 0.085 + 0.3);
          });
          setTimeout(() => { try { ctx.close(); } catch {} }, 650);
          return true;
        } catch {
          return false;
        }
      }

      if ($("setPromptDeliveryMode")) {
        $("setPromptDeliveryMode").addEventListener("change", () => {
          const mode = $("setPromptDeliveryMode").value === "direct" ? "direct" : "queue";
          vscode.postMessage({ type: "saveSettings", silent: true, settings: { prompt_delivery_mode: mode } });
          showToast(mode === "direct" ? "Prompts will send directly into active runs" : "Prompts will queue while agent is busy");
        });
      }
      if ($("setNotifyOnComplete")) {
        $("setNotifyOnComplete").addEventListener("change", () => {
          const on = $("setNotifyOnComplete").checked;
          vscode.postMessage({ type: "saveSettings", silent: true, settings: { notify_on_complete: on } });
          showToast(on ? "Task completion notification enabled" : "Task completion notification disabled");
        });
      }
      if ($("setNotifySound")) {
        $("setNotifySound").addEventListener("change", () => {
          const on = $("setNotifySound").checked;
          vscode.postMessage({ type: "saveSettings", silent: true, settings: { notify_sound: on } });
          showToast(on ? "Completion sound enabled" : "Completion sound muted");
        });
      }
      if ($("btnTestDesktopNotify")) {
        $("btnTestDesktopNotify").addEventListener("click", () => {
          vscode.postMessage({ type: "testDesktopNotification" });
          showToast("Sent Windows desktop notification");
        });
      }
      if ($("btnTestNotifySound")) {
        $("btnTestNotifySound").addEventListener("click", () => {
          const played = playSettingsPreviewChime();
          vscode.postMessage({ type: "testNotifySound", fallbackOnly: played });
          showToast("Played completion sound preview");
        });
      }
      if ($("setBudget")) {
        $("setBudget").addEventListener("change", () => {
          const raw = Number($("setBudget").value);
          const budget = Number.isFinite(raw) && raw >= 0 ? raw : 5.0;
          $("setBudget").value = String(budget);
          vscode.postMessage({ type: "saveSettings", silent: true, settings: { daily_budget_usd: budget } });
          showToast(budget === 0 ? "Daily budget limit disabled (saved)" : "Daily budget saved ($" + budget.toFixed(2) + ")");
        });
      }
      if ($("setAllowShell")) {
        $("setAllowShell").addEventListener("change", () => {
          const on = $("setAllowShell").checked;
          vscode.postMessage({ type: "saveSettings", silent: true, settings: { allow_worker_shell: on } });
          showToast(on ? "Shell & Windows PC control enabled (saved)" : "Shell & Windows PC control disabled (saved)");
        });
      }
      if ($("setSttLang")) {
        $("setSttLang").addEventListener("change", () => {
          const lang = $("setSttLang").value || "auto";
          vscode.postMessage({ type: "saveSettings", silent: true, settings: { stt_language: lang } });
          showToast("Voice input language saved (" + lang + ")");
        });
      }
      if ($("setCustomRules")) {
        let lastSavedRules = null;
        $("setCustomRules").addEventListener("focus", () => {
          if (lastSavedRules === null) lastSavedRules = $("setCustomRules").value || "";
        });
        $("setCustomRules").addEventListener("blur", () => {
          const cur = $("setCustomRules").value || "";
          if (lastSavedRules !== null && cur !== lastSavedRules) {
            lastSavedRules = cur;
            vscode.postMessage({ type: "saveCustomRules", content: cur });
            showToast("Custom agent rules saved");
          }
        });
      }
      if ($("btnCopyUxDiag")) {
        $("btnCopyUxDiag").addEventListener("click", () => {
          vscode.postMessage({ type: "copyUxDiagnostics", silent: true, events: [] });
          showToast("Copied sanitized UX diagnostics to clipboard");
        });
      }
      $("btnSaveGeneral").addEventListener("click", () => {
        vscode.postMessage({
          type: "saveSettings",
          settings: {
            daily_budget_usd: Number($("setBudget").value) || 5.0,
            prompt_delivery_mode: $("setPromptDeliveryMode") ? $("setPromptDeliveryMode").value : "queue",
            allow_worker_shell: $("setAllowShell").checked,
            stt_language: $("setSttLang") ? $("setSttLang").value : "auto",
            notify_on_complete: $("setNotifyOnComplete") ? $("setNotifyOnComplete").checked : true,
            notify_sound: $("setNotifySound") ? $("setNotifySound").checked : true,
            fim_enabled: $("setFimEnabled") ? $("setFimEnabled").checked : false,
            fim_model: $("setFimModel") ? $("setFimModel").value : "",
          },
        });
        if ($("setCustomRules")) {
          vscode.postMessage({
            type: "saveCustomRules",
            content: $("setCustomRules").value || "",
          });
        }
        showToast("General settings & custom rules saved");
      });
      $("btnGenProbeCache").addEventListener("click", () => {
        vscode.postMessage({ type: "probeCache" });
        showToast("Probing prompt cache...");
      });

      // Appearance (Interface Style Standard <-> Pixel 2D + Custom Background + Coral RGB)
      ["btnStyleStandard", "btnStylePixel"].forEach((id) => {
        const el = $(id);
        if (!el) return;
        el.addEventListener("click", () => {
          st.draftStyle = el.dataset.style === "pixel" ? "pixel" : "standard";
          applyThemeVars(st.draftThemeId, st.draftAccent, st.draftBg, st.draftStyle);
          renderAppearance();
          vscode.postMessage({
            type: "applyTheme",
            themeId: st.draftThemeId,
            customAccent: st.draftAccent,
            customBg: st.draftBg,
            uiStyle: st.draftStyle,
          });
          showToast(st.draftStyle === "pixel" ? "Switched IDE to Pixel 2D style" : "Switched IDE to Standard style");
        });
      });
      if ($("customBgInput")) {
        $("customBgInput").addEventListener("input", () => {
          st.draftBg = $("customBgInput").value;
          applyThemeVars(st.draftThemeId, st.draftAccent, st.draftBg, st.draftStyle);
          renderAppearance();
        });
      }
      if ($("customBgHex")) {
        $("customBgHex").addEventListener("change", () => {
          const v = $("customBgHex").value.trim();
          if (!v || /^#[0-9a-fA-F]{6}$/.test(v)) {
            st.draftBg = v;
            applyThemeVars(st.draftThemeId, st.draftAccent, st.draftBg, st.draftStyle);
            renderAppearance();
          }
        });
      }
      if ($("btnResetBg")) {
        $("btnResetBg").addEventListener("click", () => {
          st.draftBg = "";
          applyThemeVars(st.draftThemeId, st.draftAccent, st.draftBg, st.draftStyle);
          renderAppearance();
        });
      }
      if ($("btnJumpReefy")) {
        $("btnJumpReefy").addEventListener("click", () => setSection("reefy"));
      }
      $("customAccentInput").addEventListener("input", () => {
        st.draftAccent = $("customAccentInput").value;
        renderAppearance();
      });
      $("customAccentHex").addEventListener("change", () => {
        const v = $("customAccentHex").value.trim();
        if (/^#[0-9a-fA-F]{6}$/.test(v)) {
          st.draftAccent = v;
          renderAppearance();
        }
      });
      ["rgbR", "rgbG", "rgbB"].forEach((id) =>
        $(id).addEventListener("input", () => updateRgb($("rgbR").value, $("rgbG").value, $("rgbB").value))
      );
      ["rgbRNum", "rgbGNum", "rgbBNum"].forEach((id) =>
        $(id).addEventListener("input", () => updateRgb($("rgbRNum").value, $("rgbGNum").value, $("rgbBNum").value))
      );
      $("btnResetAccent").addEventListener("click", () => {
        st.draftAccent = "";
        renderAppearance();
      });
      $("btnApplyTheme").addEventListener("click", () => {
        applyThemeVars(st.draftThemeId, st.draftAccent, st.draftBg, st.draftStyle);
        vscode.postMessage({
          type: "applyTheme",
          themeId: st.draftThemeId,
          customAccent: st.draftAccent,
          customBg: st.draftBg,
          uiStyle: st.draftStyle,
        });
        showToast("Applied theme, background & style across Reef IDE");
      });

      // Reefy Mascot Controls
      if ($("setMascotEnabled")) {
        $("setMascotEnabled").addEventListener("change", () => {
          const on = $("setMascotEnabled").checked;
          pushMascotPatch({ mascot_enabled: on });
          showToast(on ? "Reefy mascot enabled" : "Reefy mascot hidden (0% CPU/GPU)");
        });
      }
      if ($("setMascotRoaming")) {
        $("setMascotRoaming").addEventListener("change", () => {
          const on = $("setMascotRoaming").checked;
          pushMascotPatch({ mascot_roaming: on });
          showToast(on ? "Reefy free roaming enabled" : "Reefy anchored to Chat");
        });
      }
      if ($("setMascotBubbles")) {
        $("setMascotBubbles").addEventListener("change", () => {
          pushMascotPatch({ mascot_speech_bubbles: $("setMascotBubbles").checked });
        });
      }
      if ($("setMascotLang")) {
        $("setMascotLang").addEventListener("change", () => {
          const lang = $("setMascotLang").value || "auto";
          pushMascotPatch({ mascot_lang: lang });
          showToast(
            lang === "vi"
              ? "Reefy speech language: Tiếng Việt"
              : lang === "en"
              ? "Reefy speech language: English"
              : "Reefy speech language: Auto (Follow Chat)"
          );
        });
      }
      if ($("setMascotScale")) {
        $("setMascotScale").addEventListener("input", () => {
          const px = resolveMascotPx($("setMascotScale").value);
          if ($("mascotScaleValue")) $("mascotScaleValue").textContent = px + "px";
          document.querySelectorAll(".reefy-size-btn").forEach((b) => {
            b.classList.toggle("active", Number(b.dataset.px) === px);
          });
        });
        $("setMascotScale").addEventListener("change", () => {
          const px = resolveMascotPx($("setMascotScale").value);
          pushMascotPatch({ mascot_scale: px });
        });
      }
      document.querySelectorAll(".reefy-size-btn").forEach((b) => {
        b.addEventListener("click", () => {
          const px = resolveMascotPx(b.dataset.px);
          pushMascotPatch({ mascot_scale: px });
        });
      });
      if ($("setMascotSyncTheme")) {
        $("setMascotSyncTheme").addEventListener("change", () => {
          pushMascotPatch({ mascot_sync_theme: $("setMascotSyncTheme").checked });
        });
      }
      document.querySelectorAll(".reefy-demo-btn").forEach((b) =>
        b.addEventListener("click", () => {
          ensureReefyPreview();
          if (reefyPreviewEngine) reefyPreviewEngine.setState(b.dataset.rstate);
        })
      );
      document.querySelectorAll(".reefy-part-color").forEach((inp) =>
        inp.addEventListener("input", () => {
          const part = inp.dataset.part;
          const nextColors = { ...(st.mascot.mascot_part_colors || {}), [part]: inp.value };
          pushMascotPatch({ mascot_part_colors: nextColors });
        })
      );
      if ($("btnResetReefyColors")) {
        $("btnResetReefyColors").addEventListener("click", () => {
          pushMascotPatch({
            mascot_part_colors: { hair: null, outfit: null, horns: null, tail: null, cosmetic: null },
          });
          showToast("Reset Reefy part colors to theme sync");
        });
      }

      // Models & Orchestrator
      $("btnSaveOrch").addEventListener("click", () => {
        vscode.postMessage({
          type: "saveSettings",
          settings: {
            orchestrator_model: $("orchPlannerModel").value || undefined,
            orchestrator_effort: $("orchPlannerEffort").value || "high",
            worker_model: $("orchExecutorModel").value || undefined,
            worker_effort: $("orchExecutorEffort").value || "low",
          },
        });
        showToast("Orchestrator settings saved");
      });
      $("btnUseOrchNow").addEventListener("click", () => {
        vscode.postMessage({
          type: "selectOrchestratorInChat",
          plannerModel: $("orchPlannerModel").value,
          plannerEffort: $("orchPlannerEffort").value,
          executorModel: $("orchExecutorModel").value,
          executorEffort: $("orchExecutorEffort").value,
        });
        showToast("Switched chat to Orchestrator model");
      });
      $("btnRefreshModels").addEventListener("click", () => {
        vscode.postMessage({ type: "refreshModels" });
        showToast("Refreshing models...");
      });

      // API Keys
      $("keyPreset").addEventListener("change", () => {
        $("customUrlField").style.display = $("keyPreset").value === "custom" ? "flex" : "none";
      });
      $("btnSaveKey").addEventListener("click", () => {
        const key = $("keyInput").value.trim();
        if (!key) return;
        $("btnSaveKey").disabled = true;
        $("keyStatusLine").textContent = "Encrypting in DPAPI vault & discovering models...";
        vscode.postMessage({
          type: "saveApiKey",
          preset: $("keyPreset").value,
          baseUrl: $("customBaseUrl").value.trim(),
          apiKey: key,
        });
        $("keyInput").value = "";
      });
      $("btnProbeCache").addEventListener("click", () => {
        $("keyStatusLine").textContent = "Measuring empirical prompt-cache hit rate...";
        vscode.postMessage({ type: "probeCache" });
      });

      // Permissions
      $("permPresetSelect").addEventListener("change", () => {
        vscode.postMessage({ type: "setPermissionMode", permission: $("permPresetSelect").value });
        showToast("Permission preset updated");
      });
      $("permAllowShell").addEventListener("change", () => {
        vscode.postMessage({ type: "saveSettings", settings: { allow_worker_shell: $("permAllowShell").checked } });
        showToast("Shell & PC permissions updated");
      });

      // Tools, MCP Hub Form & Inline JSON Config Editor, Health, Recipes & Schedules
      function parseKeyValuePairs(raw) {
        const out = {};
        if (!raw) return out;
        String(raw)
          .split(/[\\r\\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean)
          .forEach((pair) => {
            const idx = pair.indexOf("=");
            if (idx > 0) {
              const k = pair.slice(0, idx).trim();
              const v = pair.slice(idx + 1).trim();
              if (k) out[k] = v;
            }
          });
        return out;
      }

      if ($("mcpNewTransport")) {
        $("mcpNewTransport").addEventListener("change", () => {
          const isHttp = $("mcpNewTransport").value === "http";
          if ($("mcpNewCmdLbl")) $("mcpNewCmdLbl").textContent = isHttp ? "Server URL" : "Command";
          if ($("mcpNewCmd")) {
            $("mcpNewCmd").placeholder = isHttp
              ? "https://mcp.example.com/mcp or http://127.0.0.1:8080/sse"
              : "e.g. npx, uvx, node, python, C:\\\\path\\\\server.exe";
          }
          if ($("mcpNewArgsLbl")) $("mcpNewArgsLbl").textContent = isHttp ? "HTTP Headers (KEY=VALUE, optional)" : "Arguments (space-separated)";
          if ($("mcpNewArgs")) {
            $("mcpNewArgs").placeholder = isHttp
              ? "Authorization=Bearer your_token"
              : "e.g. -y @modelcontextprotocol/server-memory";
          }
        });
      }
      if ($("btnToggleMcpForm")) {
        $("btnToggleMcpForm").addEventListener("click", () => {
          if ($("mcpJsonBox")) $("mcpJsonBox").classList.remove("show");
          if ($("mcpFormBox")) {
            const opening = !$("mcpFormBox").classList.contains("show");
            $("mcpFormBox").classList.toggle("show");
            if (opening) {
              if ($("mcpFormStatus")) $("mcpFormStatus").textContent = "";
              if ($("mcpNewId")) $("mcpNewId").focus();
            }
          }
        });
      }
      if ($("btnCancelMcpForm")) {
        $("btnCancelMcpForm").addEventListener("click", () => {
          if ($("mcpFormBox")) $("mcpFormBox").classList.remove("show");
        });
      }
      if ($("btnAddCustomMcp")) {
        $("btnAddCustomMcp").addEventListener("click", () => {
          const id = $("mcpNewId") ? $("mcpNewId").value.trim() : "";
          const tr = $("mcpNewTransport") ? $("mcpNewTransport").value : "stdio";
          const target = $("mcpNewCmd") ? $("mcpNewCmd").value.trim() : "";
          const extra = $("mcpNewArgs") ? $("mcpNewArgs").value.trim() : "";
          const envRaw = $("mcpNewEnv") ? $("mcpNewEnv").value.trim() : "";
          if (!id || !target) {
            if ($("mcpFormStatus")) $("mcpFormStatus").textContent = "Server Name and Command/URL are required.";
            showToast("Server Name and Command/URL are required");
            return;
          }
          const env = parseKeyValuePairs(envRaw);
          st.mcpTestingSet[id] = true;
          if (tr === "http" || /^https?:\\/\\//i.test(target)) {
            const headers = parseKeyValuePairs(extra);
            vscode.postMessage({ type: "addCustomMcp", id, url: target, headers, env, autoTest: true });
          } else {
            const args = extra ? extra.split(/\\s+/).filter(Boolean) : [];
            vscode.postMessage({ type: "addCustomMcp", id, command: target, args, env, autoTest: true });
          }
          if ($("mcpNewId")) $("mcpNewId").value = "";
          if ($("mcpNewCmd")) $("mcpNewCmd").value = "";
          if ($("mcpNewArgs")) $("mcpNewArgs").value = "";
          if ($("mcpNewEnv")) $("mcpNewEnv").value = "";
          if ($("mcpFormBox")) $("mcpFormBox").classList.remove("show");
          renderTools();
          showToast("Saved MCP server '" + id + "' — connecting...");
        });
      }
      if ($("btnToggleMcpJson")) {
        $("btnToggleMcpJson").addEventListener("click", () => {
          if ($("mcpFormBox")) $("mcpFormBox").classList.remove("show");
          if ($("mcpJsonBox")) {
            const opening = !$("mcpJsonBox").classList.contains("show");
            $("mcpJsonBox").classList.toggle("show");
            if (opening) {
              if ($("mcpJsonEditor")) {
                $("mcpJsonEditor").value = st.mcpRawJson || JSON.stringify({ mcpServers: st.mcpConfigured || {} }, null, 2);
              }
              if ($("mcpJsonStatus")) $("mcpJsonStatus").textContent = "";
              if ($("mcpJsonEditor")) $("mcpJsonEditor").focus();
            }
          }
        });
      }
      if ($("btnCancelMcpJson")) {
        $("btnCancelMcpJson").addEventListener("click", () => {
          if ($("mcpJsonBox")) $("mcpJsonBox").classList.remove("show");
        });
      }
      if ($("btnMcpTplStdio")) {
        $("btnMcpTplStdio").addEventListener("click", () => {
          const ed = $("mcpJsonEditor");
          if (!ed) return;
          let obj = { mcpServers: {} };
          try {
            const cur = JSON.parse(ed.value || "{}");
            obj = cur.mcpServers ? cur : { mcpServers: cur };
          } catch {}
          obj.mcpServers["my-stdio-server"] = {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-filesystem", "C:/path/to/folder"],
            env: {},
          };
          ed.value = JSON.stringify(obj, null, 2);
          if ($("mcpJsonStatus")) $("mcpJsonStatus").textContent = "Inserted stdio server sample.";
        });
      }
      if ($("btnMcpTplHttp")) {
        $("btnMcpTplHttp").addEventListener("click", () => {
          const ed = $("mcpJsonEditor");
          if (!ed) return;
          let obj = { mcpServers: {} };
          try {
            const cur = JSON.parse(ed.value || "{}");
            obj = cur.mcpServers ? cur : { mcpServers: cur };
          } catch {}
          obj.mcpServers["my-http-server"] = {
            url: "https://mcp.example.com/mcp",
            headers: { Authorization: "Bearer YOUR_TOKEN" },
          };
          ed.value = JSON.stringify(obj, null, 2);
          if ($("mcpJsonStatus")) $("mcpJsonStatus").textContent = "Inserted HTTP/SSE server sample.";
        });
      }
      if ($("btnMcpFormatJson")) {
        $("btnMcpFormatJson").addEventListener("click", () => {
          const ed = $("mcpJsonEditor");
          if (!ed) return;
          try {
            ed.value = JSON.stringify(JSON.parse(ed.value || "{}"), null, 2);
            if ($("mcpJsonStatus")) $("mcpJsonStatus").textContent = "JSON formatted cleanly.";
          } catch (err) {
            if ($("mcpJsonStatus")) $("mcpJsonStatus").textContent = "Invalid JSON: " + err.message;
          }
        });
      }
      function submitInlineMcpJson(replaceMode) {
        const ed = $("mcpJsonEditor");
        const raw = ed ? ed.value.trim() : "";
        if (!raw) {
          if ($("mcpJsonStatus")) $("mcpJsonStatus").textContent = "Please paste or enter JSON config first.";
          return;
        }
        try {
          JSON.parse(raw);
        } catch (err) {
          if ($("mcpJsonStatus")) $("mcpJsonStatus").textContent = "Invalid JSON syntax: " + err.message;
          showToast("Invalid MCP JSON syntax");
          return;
        }
        if ($("mcpJsonStatus")) $("mcpJsonStatus").textContent = "Saving & connecting...";
        vscode.postMessage({ type: "importMcpJson", rawJson: raw, replace: !!replaceMode });
      }
      if ($("btnMergeMcpJson")) {
        $("btnMergeMcpJson").addEventListener("click", () => submitInlineMcpJson(false));
      }
      if ($("btnSaveMcpJson")) {
        $("btnSaveMcpJson").addEventListener("click", () => submitInlineMcpJson(true));
      }
      if ($("btnTestAllMcp")) {
        $("btnTestAllMcp").addEventListener("click", () => {
          Object.keys(st.mcpConfigured || {}).forEach((k) => { st.mcpTestingSet[k] = true; });
          renderTools();
          vscode.postMessage({ type: "testMcpServer", server: "" });
          showToast("Connecting & testing all configured MCP servers...");
        });
      }
      if ($("btnImportMcpJson")) {
        $("btnImportMcpJson").addEventListener("click", () => {
          vscode.postMessage({ type: "importMcpJson" });
          showToast("Choose a JSON file with MCP server definitions...");
        });
      }
      if ($("btnNewRecipe")) {
        $("btnNewRecipe").addEventListener("click", () => {
          if ($("schedEditorBox")) $("schedEditorBox").classList.remove("show");
          if ($("recipeEditorBox")) {
            $("recipeEditorBox").classList.toggle("show");
            if ($("recEditTitle")) $("recEditTitle").focus();
          }
        });
      }
      if ($("btnCancelRecipe")) {
        $("btnCancelRecipe").addEventListener("click", () => {
          if ($("recipeEditorBox")) $("recipeEditorBox").classList.remove("show");
        });
      }
      if ($("btnSaveRecipe")) {
        $("btnSaveRecipe").addEventListener("click", () => {
          const title = $("recEditTitle").value.trim();
          const description = $("recEditDesc").value.trim();
          const mode = $("recEditMode") ? $("recEditMode").value : "act";
          const prompt = $("recEditPrompt").value.trim();
          if (!title || !prompt) { showToast("Recipe title and prompt are required"); return; }
          vscode.postMessage({ type: "saveRecipe", title, description, mode, prompt });
          $("recEditTitle").value = "";
          $("recEditDesc").value = "";
          $("recEditPrompt").value = "";
          if ($("recipeEditorBox")) $("recipeEditorBox").classList.remove("show");
          showToast("Saved recipe: " + title);
        });
      }
      if ($("btnNewSchedule")) {
        $("btnNewSchedule").addEventListener("click", () => {
          if ($("recipeEditorBox")) $("recipeEditorBox").classList.remove("show");
          if ($("schedEditorBox")) {
            $("schedEditorBox").classList.toggle("show");
            if ($("schedEditName")) $("schedEditName").focus();
          }
        });
      }
      if ($("schedEditKind")) {
        $("schedEditKind").addEventListener("change", () => {
          const isWatch = $("schedEditKind").value === "watch";
          if ($("schedEditExprLbl")) {
            $("schedEditExprLbl").innerHTML = isWatch
              ? "File Watcher Path (relative to workspace)"
              : "Cron Expression (e.g. <code>0 9 * * 1-5</code>)";
          }
          if ($("schedEditExpr")) $("schedEditExpr").placeholder = isWatch ? "src/config.toml" : "0 9 * * 1-5";
        });
      }
      if ($("btnCancelSched")) {
        $("btnCancelSched").addEventListener("click", () => {
          if ($("schedEditorBox")) $("schedEditorBox").classList.remove("show");
        });
      }
      if ($("btnSaveSched")) {
        $("btnSaveSched").addEventListener("click", () => {
          const name = $("schedEditName").value.trim();
          const kind = $("schedEditKind") ? $("schedEditKind").value : "cron";
          const expr = $("schedEditExpr").value.trim();
          const prompt = $("schedEditPrompt").value.trim();
          if (!name || !expr || !prompt) { showToast("Name, trigger expression, and prompt are required"); return; }
          vscode.postMessage({
            type: "addSchedule",
            name,
            cron: kind === "cron" ? expr : undefined,
            watchPath: kind === "watch" ? expr : undefined,
            prompt,
          });
          $("schedEditName").value = "";
          $("schedEditExpr").value = "";
          $("schedEditPrompt").value = "";
          if ($("schedEditorBox")) $("schedEditorBox").classList.remove("show");
          showToast("Added schedule: " + name);
        });
      }
      if ($("btnNewSkill")) {
        $("btnNewSkill").addEventListener("click", () => {
          $("skillEditName").value = "";
          $("skillEditScope").value = st.skillFilter === "global" ? "global" : "workspace";
          $("skillEditDesc").value = "";
          $("skillEditBody").value = "# New Skill\\n\\n## Workflow\\n1. ";
          $("skillEditorBox").classList.add("show");
          $("skillEditName").focus();
        });
      }
      if ($("btnCancelSkillEdit")) {
        $("btnCancelSkillEdit").addEventListener("click", () => {
          $("skillEditorBox").classList.remove("show");
        });
      }
      if ($("btnSaveSkill")) {
        $("btnSaveSkill").addEventListener("click", () => {
          const name = $("skillEditName").value.trim();
          const scope = $("skillEditScope").value || "workspace";
          const description = $("skillEditDesc").value.trim();
          const content = $("skillEditBody").value.trim();
          if (!name || !content) {
            showToast("Skill name and instructions are required");
            return;
          }
          vscode.postMessage({ type: "saveSkill", name, scope, description, content });
          $("skillEditorBox").classList.remove("show");
          showToast("Saving skill " + name + " (" + scope + ")...");
        });
      }
      if ($("btnImportSkill")) {
        $("btnImportSkill").addEventListener("click", () => {
          const scope = st.skillFilter === "global" ? "global" : "workspace";
          vscode.postMessage({ type: "importSkillFile", scope });
          showToast("Select Markdown (.md) skill file(s) to import...");
        });
      }
      if ($("btnOpenWsSkills")) {
        $("btnOpenWsSkills").addEventListener("click", () => {
          vscode.postMessage({ type: "openSkillsFolder", scope: "workspace" });
        });
      }
      if ($("btnOpenGlobalSkills")) {
        $("btnOpenGlobalSkills").addEventListener("click", () => {
          vscode.postMessage({ type: "openSkillsFolder", scope: "global" });
        });
      }
      if ($("btnReloadSkills")) {
        $("btnReloadSkills").addEventListener("click", () => {
          vscode.postMessage({ type: "refreshSkills" });
          showToast("Reloaded workspace & global skills");
        });
      }
      document.querySelectorAll(".skill-filter-btn").forEach((b) =>
        b.addEventListener("click", () => {
          st.skillFilter = b.dataset.scope || "all";
          renderSkillsList();
        })
      );

      window.addEventListener("message", (ev) => {
        const msg = ev.data || {};
        switch (msg.type) {
          case "navigateSection":
            setSection(msg.section || "general");
            break;
          case "status":
            st.online = !!msg.online;
            st.caps = msg.caps || null;
            syncFromCaps();
            break;
          case "fimStatusUpdate":
            renderFimBadge(msg.fimTokensToday || 0, msg.warningThreshold || 200000);
            break;
          case "gatewayTelemetry":
            st.telemetry = msg.telemetry || null;
            if (st.section === "keys") renderKeysList();
            break;
          case "themeApplied":
            st.draftThemeId = msg.themeId || "obsidian";
            st.draftAccent = msg.customAccent || "";
            st.draftBg = msg.customBg || "";
            st.draftStyle = msg.uiStyle === "pixel" ? "pixel" : "standard";
            applyThemeVars(st.draftThemeId, st.draftAccent, st.draftBg, st.draftStyle);
            if (st.section === "appearance") renderAppearance();
            break;
          case "mascotConfigUpdated":
            if (msg.mascotConfig) {
              st.mascot = { ...st.mascot, ...msg.mascotConfig };
              if (st.section === "reefy") renderReefySection();
            }
            break;
          case "keySaved":
            $("btnSaveKey").disabled = false;
            $("keyStatusLine").textContent = msg.ok
              ? "Connected " + msg.endpoint_id + " (" + msg.masked_key + ") — " + msg.discovered_count + " models ready!"
              : "Error: " + (msg.error || "failed");
            if (msg.ok) showToast("API key connected (" + msg.discovered_count + " models)");
            break;
          case "cacheProbed":
            if (msg.reports && msg.reports.length) {
              const r = msg.reports[0];
              const line = "Prompt cache (" + r.model_id + "): " + r.detected_cache_mode + " (" + r.cache_hit_ratio + "% hit)";
              if ($("keyStatusLine")) $("keyStatusLine").textContent = line;
              if ($("generalCacheDesc")) $("generalCacheDesc").textContent = line;
              showToast("Cache hit: " + r.cache_hit_ratio + "%");
            }
            break;
          case "customRulesLoaded":
            if ($("setCustomRules")) $("setCustomRules").value = msg.content || "";
            break;
          case "mcpHealthResult": {
            const list = Array.isArray(msg.results) ? msg.results : [];
            if (msg.connected) st.mcpConnected = msg.connected;
            if (msg.cachedToolCounts) st.mcpCachedCounts = msg.cachedToolCounts;
            if (msg.cachedTools) st.mcpCachedTools = msg.cachedTools;
            for (const r of list) {
              if (r && r.server) {
                st.mcpHealthMap[r.server] = r;
                delete st.mcpTestingSet[r.server];
              }
            }
            if (!list.length) st.mcpTestingSet = {};
            renderTools();
            break;
          }
          case "mcpConfigSaved": {
            if (msg.ok) {
              if ($("mcpJsonStatus")) $("mcpJsonStatus").textContent = msg.message || "Saved MCP config.";
              if ($("mcpJsonBox")) $("mcpJsonBox").classList.remove("show");
              showToast(msg.message || ("Saved MCP server " + (msg.id || "")));
            } else {
              const errTxt = "Error: " + (msg.error || "failed");
              if ($("mcpJsonStatus")) $("mcpJsonStatus").textContent = errTxt;
              if ($("mcpFormStatus")) $("mcpFormStatus").textContent = errTxt;
              showToast(errTxt);
            }
            break;
          }
          case "mcpHubList":
            st.mcpPresets = msg.presets || [];
            if (msg.configured) st.mcpConfigured = msg.configured;
            if (msg.sources) st.mcpSources = msg.sources;
            if (msg.connected) st.mcpConnected = msg.connected;
            if (msg.cachedToolCounts) st.mcpCachedCounts = msg.cachedToolCounts;
            if (msg.cachedTools) st.mcpCachedTools = msg.cachedTools;
            if (msg.configPath !== undefined) st.mcpConfigPath = msg.configPath;
            if (msg.rawJson !== undefined) {
              st.mcpRawJson = msg.rawJson;
              if ($("mcpJsonEditor") && !$("mcpJsonBox").classList.contains("show")) {
                $("mcpJsonEditor").value = msg.rawJson;
              }
            }
            if (msg.skills) st.skills = msg.skills;
            if (msg.workspaceSkillsDir) st.workspaceSkillsDir = msg.workspaceSkillsDir;
            if (msg.globalSkillsDir) st.globalSkillsDir = msg.globalSkillsDir;
            renderTools();
            break;
          case "skillsList":
            st.skills = msg.skills || [];
            if (msg.workspaceSkillsDir) st.workspaceSkillsDir = msg.workspaceSkillsDir;
            if (msg.globalSkillsDir) st.globalSkillsDir = msg.globalSkillsDir;
            renderSkillsList();
            break;
          case "skillDetail": {
            const sk = msg.skill || {};
            if ($("skillEditName")) $("skillEditName").value = sk.name || "";
            if ($("skillEditScope")) $("skillEditScope").value = sk.source === "global" ? "global" : "workspace";
            if ($("skillEditDesc")) $("skillEditDesc").value = sk.description || "";
            if ($("skillEditBody")) $("skillEditBody").value = sk.content || "";
            if ($("skillEditorBox")) $("skillEditorBox").classList.add("show");
            break;
          }
          case "skillSaved":
            if (msg.ok) showToast("Saved skill: " + (msg.name || ""));
            break;
          case "skillDeleted":
            if (msg.ok) showToast("Deleted skill: " + (msg.name || ""));
            break;
          case "recipesList":
            st.recipes = msg.recipes || [];
            renderTools();
            break;
          case "schedulesList":
            st.schedules = msg.schedules || [];
            renderTools();
            break;
        }
      });

      try {
        const bootEl = $("reef-settings-bootstrap");
        const boot = bootEl && bootEl.textContent ? JSON.parse(bootEl.textContent) : null;
        if (boot && typeof boot === "object") {
          st.online = !!boot.online;
          if (boot.caps && typeof boot.caps === "object") st.caps = boot.caps;
          st.draftThemeId = boot.themeId || (st.caps && st.caps.ui_theme) || "obsidian";
          st.draftAccent = boot.customAccent !== undefined ? boot.customAccent : (st.caps && st.caps.ui_accent) || "";
          st.draftBg = boot.customBg !== undefined ? boot.customBg : (st.caps && st.caps.ui_bg) || "";
          st.draftStyle = boot.uiStyle === "pixel" || (st.caps && st.caps.ui_style === "pixel") ? "pixel" : "standard";
          if (boot.mascotConfig && typeof boot.mascotConfig === "object") {
            st.mascot = { ...st.mascot, ...boot.mascotConfig };
          }
          applyThemeVars(st.draftThemeId, st.draftAccent, st.draftBg, st.draftStyle);
          syncFromCaps();
        } else {
          applyThemeVars("obsidian", "", "", "standard");
        }
      } catch {
        applyThemeVars("obsidian", "", "", "standard");
      }
      setSection(st.section);
      vscode.postMessage({ type: "ready" });
    })();
  </script>
</body>
</html>`;
}

module.exports = { buildSettingsPanelHtml };
