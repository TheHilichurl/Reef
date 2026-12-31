const vscode = require("vscode");
const net = require("net");
const http = require("http");
const os = require("os");
const path = require("path");
const fs = require("fs");
const cp = require("child_process");
const crypto = require("crypto");
const formatter = require("./formatter.js");
const brand = require("./brand.js");
const iconEngine = require("./icon_engine.js");
const settingsPanel = require("./settings_panel.js");
const fimProvider = require("./fim_provider.js");
const inlineReview = require("./inline_review.js");
const { ReefyWsBridge } = require("./reefy_ws_bridge.js");

const DEFAULT_PIPE = "\\\\.\\pipe\\reef_mcp";
const TELEMETRY_POLL_MS = 25000;
let activePipeOverride = "";

// Lightweight 200-event sanitized UX diagnostics ring buffer (zero prompts, code, or API keys)
const UX_DIAG_MAX = 200;
const uxDiagRing = [];
function recordUxDiag(source, kind, meta = {}) {
  try {
    const safeMeta = {};
    if (meta && typeof meta === "object") {
      for (const [k, v] of Object.entries(meta)) {
        if (typeof v === "number" || typeof v === "boolean") safeMeta[k] = v;
        else if (typeof v === "string") safeMeta[k] = v.slice(0, 120);
      }
    }
    uxDiagRing.push({
      ts: new Date().toISOString(),
      src: String(source || "ext").slice(0, 16),
      kind: String(kind || "event").slice(0, 48),
      meta: safeMeta,
    });
    if (uxDiagRing.length > UX_DIAG_MAX) {
      uxDiagRing.splice(0, uxDiagRing.length - UX_DIAG_MAX);
    }
  } catch {}
}

function getConfig() {
  return vscode.workspace.getConfiguration("reef");
}

function normalizePathForCompare(p) {
  return String(p || "")
    .trim()
    .replace(/^\\\\\?\\/, "")
    .replace(/[\\/]+/g, "\\")
    .replace(/\\+$/, "")
    .toLowerCase();
}

function scopedPipeForRoot(cfgRoot) {
  const norm = normalizePathForCompare(cfgRoot);
  const hash = crypto.createHash("sha256").update(norm).digest("hex").slice(0, 8);
  return `${DEFAULT_PIPE}_${hash}`;
}

function getPipePath() {
  if (activePipeOverride) return activePipeOverride;
  return String(process.env.REEF_PIPE_NAME || "").trim() || getConfig().get("pipeName") || DEFAULT_PIPE;
}

function isEmptyWorkspaceWindow() {
  const folders = vscode.workspace.workspaceFolders;
  return !(folders && folders.length > 0);
}

function getNeutralScratchWorkspace() {
  const base =
    String(process.env.APPDATA || "").trim() ||
    path.join(os.homedir(), ".reef");
  const scratchDir = path.join(base, "Reef", "scratch");
  try {
    fs.mkdirSync(scratchDir, { recursive: true });
  } catch {}
  return scratchDir;
}

function getWorkspaceRoot() {
  const folders = vscode.workspace.workspaceFolders;
  if (folders && folders.length > 0) return folders[0].uri.fsPath;
  return getNeutralScratchWorkspace();
}

function detectPortableInstallRoot() {
  const envWs = String(process.env.REEF_WORKSPACE || "").trim();
  if (envWs && fs.existsSync(path.join(envWs, "config"))) return envWs;
  const relCandidates = [
    path.resolve(__dirname, "..", ".."),
    path.resolve(__dirname, "..", "..", "..", "..", ".."),
    path.resolve(path.dirname(process.execPath), ".."),
  ];
  for (const dir of relCandidates) {
    if (
      dir &&
      (fs.existsSync(path.join(dir, "bin", "reef.exe")) ||
        fs.existsSync(path.join(dir, "target", "release", "reef.exe")) ||
        fs.existsSync(path.join(dir, "config", "providers.toml")) ||
        fs.existsSync(path.join(dir, "config", "system.default.toml")))
    ) {
      return dir;
    }
  }
  return "";
}

function resolveDaemonExe() {
  const cfgExe = String(getConfig().get("daemonExe") || "").trim();
  if (cfgExe && fs.existsSync(cfgExe)) return cfgExe;
  const cfgRoot = String(getConfig().get("configRoot") || "").trim();
  const ws = getWorkspaceRoot();
  const installRoot = detectPortableInstallRoot();
  const candidates = [
    cfgRoot && path.join(cfgRoot, "bin", "reef.exe"),
    cfgRoot && path.join(cfgRoot, "target", "release", "reef.exe"),
    cfgRoot && path.join(cfgRoot, "target", "debug", "reef.exe"),
    ws && path.join(ws, "bin", "reef.exe"),
    ws && path.join(ws, "target", "release", "reef.exe"),
    ws && path.join(ws, "target", "debug", "reef.exe"),
    installRoot && path.join(installRoot, "bin", "reef.exe"),
    installRoot && path.join(installRoot, "target", "release", "reef.exe"),
    installRoot && path.join(installRoot, "target", "debug", "reef.exe"),
    installRoot && path.join(installRoot, "reef.exe"),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function resolveConfigRoot() {
  const cfgRoot = String(getConfig().get("configRoot") || "").trim();
  if (cfgRoot && fs.existsSync(path.join(cfgRoot, "config"))) return cfgRoot;
  const ws = getWorkspaceRoot();
  if (ws && fs.existsSync(path.join(ws, "config", "providers.toml"))) return ws;
  const installRoot = detectPortableInstallRoot();
  if (installRoot) return installRoot;
  return ws || process.cwd();
}

function isPathInsideRoot(candidatePath, allowedRoot) {
  try {
    const resolvedCand = fs.existsSync(candidatePath)
      ? fs.realpathSync(candidatePath)
      : path.resolve(candidatePath);
    const resolvedRoot = fs.existsSync(allowedRoot)
      ? fs.realpathSync(allowedRoot)
      : path.resolve(allowedRoot);
    const rel = path.relative(resolvedRoot, resolvedCand);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function callMcpPipe(toolName, args, onNotification, timeoutMs, pipeOverride, abortCtrl) {
  const isLongTask =
    toolName === "agent_run" ||
    toolName === "spawn_agents" ||
    toolName === "recipe_run" ||
    toolName === "compact_session";
  const effectiveIdleMs =
    typeof timeoutMs === "number" && timeoutMs > 0
      ? timeoutMs
      : isLongTask
      ? 900000
      : 120000;
  const targetPipe =
    typeof pipeOverride === "string" && pipeOverride.trim()
      ? pipeOverride.trim()
      : getPipePath();

  const attemptOnce = () =>
    new Promise((resolve, reject) => {
      if (abortCtrl && abortCtrl.aborted) {
        const err = new Error("Cancelled by user");
        err._cancelled = true;
        reject(err);
        return;
      }
      const sock = net.createConnection(targetPipe);
      let buf = "";
      let settled = false;
      let connected = false;
      const reqId = Math.floor(Math.random() * 1000000) + 10;
      let timer = null;

      if (abortCtrl && typeof abortCtrl === "object") {
        abortCtrl._abortSocket = () => {
          if (!settled) {
            settled = true;
            if (timer) clearTimeout(timer);
            try { sock.destroy(); } catch {}
            const err = new Error("Cancelled by user");
            err._cancelled = true;
            reject(err);
          }
        };
      }

      const startedAt = Date.now();
      const armIdleTimer = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            sock.destroy();
            recordUxDiag("ext", "rpc_timeout", { tool: toolName, ms: Date.now() - startedAt });
            reject(new Error(`Timeout waiting for ${toolName}`));
          }
        }, effectiveIdleMs);
      };
      armIdleTimer();

      sock.on("connect", () => {
        connected = true;
        armIdleTimer();
        const ws = (args && typeof args.workspace === "string" && args.workspace) || getWorkspaceRoot();
        sock.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { clientInfo: { name: "reef-ide", workspace: ws } },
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
        // Slide idle watchdog forward on every live heartbeat/stream/retry packet from the daemon
        armIdleTimer();
        buf += chunk.toString("utf8");
        let nl;
        while ((nl = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.method === "notifications/reef/event" && typeof onNotification === "function") {
            onNotification(msg.params);
            continue;
          }
          if (msg.id === reqId && !settled) {
            settled = true;
            if (timer) clearTimeout(timer);
            const elapsedMs = Date.now() - startedAt;
            if (elapsedMs > 2000 && toolName !== "agent_run" && toolName !== "stt_mic_stop") {
              recordUxDiag("ext", "slow_rpc", { tool: toolName, ms: elapsedMs });
            }
            sock.end();
            if (msg.error) {
              reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            } else {
              const structured =
                msg.result && msg.result.structuredContent !== undefined
                  ? msg.result.structuredContent
                  : msg.result;
              resolve(structured);
            }
          }
        }
      });

      sock.on("error", (err) => {
        if (!settled) {
          settled = true;
          if (timer) clearTimeout(timer);
          err._beforeConnect = !connected;
          reject(err);
        }
      });

      sock.on("close", () => {
        if (!settled) {
          settled = true;
          if (timer) clearTimeout(timer);
          const err = new Error(`Daemon pipe closed before responding to ${toolName}`);
          err._beforeConnect = !connected;
          reject(err);
        }
      });
    });

  return (async () => {
    const maxPipeAttempts = 3;
    for (let i = 0; i < maxPipeAttempts; i++) {
      try {
        return await attemptOnce();
      } catch (err) {
        if ((err && err._cancelled) || (abortCtrl && abortCtrl.aborted)) {
          throw err;
        }
        const retryablePipe =
          err &&
          (err._beforeConnect ||
            err.code === "ENOENT" ||
            err.code === "EPIPE" ||
            err.code === "ECONNREFUSED" ||
            err.code === "EBUSY");
        if (!retryablePipe || i + 1 >= maxPipeAttempts) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, 350 * (i + 1)));
      }
    }
  })();
}

async function ensureDaemonRunning() {
  const cfgRoot = resolveConfigRoot();
  const explicitPipe = Boolean(String(process.env.REEF_PIPE_NAME || "").trim() || String(getConfig().get("pipeName") || "").trim());
  try {
    const caps = await callMcpPipe("list_capabilities", {}, null, 2500);
    // Isolate per-installation daemons: if the default global pipe is held by a daemon from a
    // DIFFERENT install directory (e.g. dev repo vs installed app), switch to our own scoped pipe
    // so themes, settings, and API keys NEVER leak across installs.
    if (
      !explicitPipe &&
      !activePipeOverride &&
      caps &&
      caps.config_root &&
      cfgRoot &&
      normalizePathForCompare(caps.config_root) !== normalizePathForCompare(cfgRoot)
    ) {
      activePipeOverride = scopedPipeForRoot(cfgRoot);
      try {
        const scopedCaps = await callMcpPipe("list_capabilities", {}, null, 1800);
        return { online: true, caps: scopedCaps };
      } catch {
        // Fall through to spawn our own install's daemon on activePipeOverride
      }
    } else {
      return { online: true, caps };
    }
  } catch {
    // Spawn background daemon automatically
  }
  const exe = resolveDaemonExe();
  if (!exe) return { online: false, caps: null };

  const child = cp.spawn(exe, ["daemon", "--pipe", getPipePath()], {
    cwd: cfgRoot,
    env: { ...process.env, REEF_WORKSPACE: cfgRoot },
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 300));
    try {
      const caps = await callMcpPipe("list_capabilities", {}, null, 2500);
      return { online: true, caps };
    } catch {
      // still booting
    }
  }
  return { online: false, caps: null };
}

function readSystemConfigSync(cfgRoot) {
  const out = {};
  try {
    const cfgDir = path.join(String(cfgRoot || resolveConfigRoot()), "config");
    const fp = fs.existsSync(path.join(cfgDir, "system.toml"))
      ? path.join(cfgDir, "system.toml")
      : path.join(cfgDir, "system.default.toml");
    if (!fs.existsSync(fp)) return out;
    const raw = fs.readFileSync(fp, "utf8");
    const lines = raw.split(/\r?\n/);
    let section = "";
    let i = 0;
    while (i < lines.length) {
      const line = lines[i].trim();
      i++;
      if (!line || line.startsWith("#")) continue;
      if (line.startsWith("[") && line.endsWith("]")) {
        section = line.slice(1, -1).trim();
        if (section && !out[section]) out[section] = {};
        continue;
      }
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let valStr = line.slice(eq + 1).trim();
      if (valStr.startsWith("[") && !valStr.includes("]")) {
        while (i < lines.length) {
          const next = lines[i].trim();
          i++;
          valStr += " " + next;
          if (next.includes("]")) break;
        }
      }
      let parsed;
      if (valStr.startsWith("[") && valStr.endsWith("]")) {
        const inner = valStr.slice(1, -1).trim();
        parsed = inner
          ? inner
              .split(",")
              .map((s) => s.trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1"))
              .filter(Boolean)
          : [];
      } else if (valStr === "true") {
        parsed = true;
      } else if (valStr === "false") {
        parsed = false;
      } else if (/^-?\d+(?:\.\d+)?$/.test(valStr)) {
        parsed = Number(valStr);
      } else {
        parsed = valStr.replace(/\s+#.*$/, "").trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
      }
      if (section) {
        if (!out[section] || typeof out[section] !== "object") out[section] = {};
        out[section][key] = parsed;
      } else {
        out[key] = parsed;
      }
    }
  } catch {}
  return out;
}

function buildWorkbenchHtml(webview, extensionUri, initialBootstrap = null) {
  const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "styles.css"));
  const brandUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "brand.js"));
  const iconsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "model_icons.js"));
  const fmtUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "formatter.js"));
  const reefyMapUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "reefy", "reefy_asset_map.js")
  );
  const reefyEngineUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "reefy", "ReefCompanionEngine.js")
  );
  const reefyAssetsUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "reefy", "assets")
  );
  const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "webview.js"));
  const csp = `default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource}; img-src ${webview.cspSource} data:; frame-src data: blob:; child-src data: blob:;`;
  const boot = initialBootstrap && typeof initialBootstrap === "object" ? initialBootstrap : {};
  const initTheme = brand.resolveTheme(
    boot.themeId || (boot.caps && boot.caps.ui_theme) || "obsidian",
    boot.customAccent !== undefined ? boot.customAccent : (boot.caps && boot.caps.ui_accent) || "",
    boot.customBg !== undefined ? boot.customBg : (boot.caps && boot.caps.ui_bg) || "",
    boot.uiStyle || (boot.caps && boot.caps.ui_style) || "standard"
  );
  const bootStyleBlock = `<style id="reef-boot-vars">:root{color-scheme:${initTheme.kind === "light" ? "light" : "dark"};--bg:${initTheme.bg};--panel:${initTheme.panel};--card:${initTheme.card};--subcard:${initTheme.subcard};--input:${initTheme.input};--border:${initTheme.border};--border-hi:${initTheme.borderHi};--accent:${initTheme.accent};--accent-hover:${initTheme.accentHover};--accent-fg:${initTheme.accentFg || "#ffffff"};--sky:${initTheme.sky};--sky-bright:${initTheme.skyBright};--text:${initTheme.text};--text-bright:${initTheme.textBright};--muted:${initTheme.muted};--code-bg:${initTheme.codeBg};--code-hd:${initTheme.codeHd};--user-bubble:${initTheme.userBubble};--user-border:${initTheme.userBorder};}</style>`;
  const safeBootJson = JSON.stringify({
    themeId: initTheme.id,
    customAccent: initTheme.customAccent || "",
    customBg: initTheme.customBg || "",
    uiStyle: initTheme.uiStyle || "standard",
    mascotConfig: boot.mascotConfig || null,
    nativeOverlayActive: !!boot.nativeOverlayActive,
    caps: boot.caps || null,
  }).replace(/</g, "\\u003c");

  return `<!DOCTYPE html>
<html lang="en" data-ui-style="${initTheme.uiStyle}" data-theme-kind="${initTheme.kind}">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${cssUri}" />
  ${bootStyleBlock}
  <title>${brand.BRAND.name}</title>
</head>
<body data-reefy-assets="${reefyAssetsUri}">
  <div class="app">
    <!-- Full-Pane Drag-and-Drop Overlay -->
    <div class="drop-overlay" id="dropOverlay" aria-hidden="true">
      <div class="drop-overlay-card">
        <svg class="ic" style="width:26px;height:26px;color:var(--sky-bright)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
        <div class="drop-overlay-title">Drop files or images to attach</div>
        <div class="drop-overlay-sub">Code, SQL, PDF, Office, Audio, Video, Archives &amp; Screenshots</div>
      </div>
    </div>

    <!-- Clean Single-Row Top Header (History Drawer | New Chat | Settings Tab) -->
    <div class="topbar">
      <button class="session-trigger" id="btnHistory" data-tip="Conversation History" data-tip-pos="bottom">
        <svg class="ic sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 4.2h11M2.5 8h11M2.5 11.8h7.5" stroke-linecap="round"/></svg>
        <span class="dot" id="connDot"></span>
        <span class="session-title-text" id="sessionTitle">New conversation</span>
      </button>
      <div class="top-actions">
        <button class="icon-btn" id="btnNewChat" data-tip="New Conversation" data-tip-pos="bottom">
          <svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 3.2v9.6M3.2 8h9.6" stroke-linecap="round"/></svg>
        </button>
        <button class="icon-btn" id="btnSettings" data-tip="${brand.BRAND.name} Settings" data-tip-pos="bottom">
          <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        </button>
      </div>
    </div>

    <!-- Full-Height Slide-Over Conversations Drawer -->
    <div class="drawer-backdrop" id="historyBackdrop"></div>
    <aside class="history-drawer" id="historyDrawer" aria-hidden="true"></aside>

    <details class="steps-card" id="planBox">
      <summary class="steps-head">
        <span id="planTitle">Steps</span>
        <span class="steps-count" id="planCount">0/0</span>
      </summary>
      <div class="steps-list" id="planList"></div>
    </details>

    <div id="wsContextBanner" class="ws-context-banner" style="display:none"></div>
    <div id="schedBannerHost"></div>
    <div class="pane active" id="pane-chat"></div>
    <button type="button" class="scroll-bottom-btn" id="scrollBottomBtn" data-tip="Jump to latest" aria-label="Jump to latest">
      <svg class="ic sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M8 3.5v9M4.2 8.8L8 12.6l3.8-3.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>

    <!-- Sticky Files Changed Review Bar -->
    <div class="review-bar" id="reviewBar">
      <div class="review-bar-row">
        <div class="review-stats" id="reviewToggle" data-tip="Click to expand modified files">
          <strong id="reviewCount">0 files changed</strong>
          <span class="stat-add" id="reviewAdd">+0</span>
          <span class="stat-del" id="reviewDel">-0</span>
        </div>
        <div style="display:flex;gap:4px;align-items:center">
          <button class="btn sm" id="btnReviewDiff" data-tip="Open files in Interactive Review">Review</button>
          <button class="icon-btn ok sm" id="btnReviewKeepAll" data-tip="Keep All Changes">
            <svg class="ic sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3.5 8.5l3 3 6-6.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <button class="icon-btn danger sm" id="btnReviewUndo" data-tip="Discard All Changes">
            <svg class="ic sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4.5 6.5H10a3 3 0 1 1 0 6H6M4.5 6.5L7 4M4.5 6.5L7 9" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
        </div>
      </div>
      <div class="review-drawer" id="reviewDrawer"></div>
    </div>

    <!-- Bottom Composer with Unified Model+Quota & Local Permissions Popovers -->
    <div class="composer-wrap">
      <div class="popup-menu" id="slashMenu"></div>
      <div class="popup-menu" id="mentionMenu"></div>
      <div class="model-pop-wrap" id="modelPopover"></div>
      <div class="perm-pop-wrap" id="permPopover"></div>

      <div class="active-ctx-bar" id="activeCtxBar"></div>
      <div class="queue-bar" id="queueBar"></div>
      <div class="reef-companion-perch-slot" id="reefCompanionPerchSlot" data-companion-slot="perch" data-companion-mounted="false" aria-hidden="true"></div>

      <div class="composer-box" id="composerBox">
        <div class="attach-chips" id="attachChips"></div>
        <textarea id="promptInput" placeholder="Ask anything, @ to mention, / for commands"></textarea>
        <div class="composer-toolbar">
          <div class="toolbar-left">
            <button class="icon-btn sm" id="btnAttach" data-tip="Attach file or image">
              <svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 3.2v9.6M3.2 8h9.6" stroke-linecap="round"/></svg>
            </button>
            <button class="model-pill" id="btnModelPicker" data-tip="Select Model, Effort &amp; Quota">
              <span class="mp-icon" id="mpIcon"></span>
              <span class="mp-name" id="mpName">Select model</span>
              <span class="mp-effort" id="mpEffort"></span>
              <svg class="ic xs" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4.5 6.5 L8 10 L11.5 6.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
          </div>
          <div class="toolbar-right">
            <button class="perm-pill" id="btnPermPicker" data-tip="Local Permissions &amp; Workflow">
              <span class="perm-ic" id="permIcon"></span>
              <span id="permLabel">Turbo</span>
              <span class="perm-mode-badge" id="permModeBadge" style="display:none"></span>
            </button>
            <button class="ctx-ring-btn" id="btnCompact" data-tip="Context usage — click to compact (/compact)">
              <svg class="ctx-ring" viewBox="0 0 24 24">
                <circle class="ctx-ring-track" cx="12" cy="12" r="9"/>
                <circle class="ctx-ring-fill" id="ctxRingFill" cx="12" cy="12" r="9" stroke-dasharray="56.55" stroke-dashoffset="56.55"/>
              </svg>
              <span class="sr-only" id="ctxLabel">0%</span>
            </button>
            <button class="mic-btn" id="btnMic" data-tip="Voice input (Offline Rust Speech-to-Text)">
              <svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="5.5" y="2.2" width="5" height="7.6" rx="2.5"/><path d="M3.3 7.6a4.7 4.7 0 0 0 9.4 0M8 12.3v2M5.8 14.3h4.4" stroke-linecap="round"/></svg>
            </button>
            <button class="send-btn" id="btnSend" data-tip="Send (Enter)">
              <svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M8 12.5V3.5M4.2 7.2L8 3.4l3.8 3.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
            <button class="stop-btn" id="btnStop" style="display:none" data-tip="Stop generation">
              <svg class="ic" viewBox="0 0 16 16" fill="currentColor"><rect x="4" y="4" width="8" height="8" rx="1.6"/></svg>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Reserved Cross-Pane Mascot Roaming Overlay Layer (hidden until companion mounts) -->
    <div class="reef-companion-overlay-slot" id="reefCompanionOverlaySlot" data-companion-slot="overlay" data-companion-mounted="false" aria-hidden="true"></div>
  </div>

  <!-- Full-Resolution Image Lightbox Modal -->
  <div class="lightbox-backdrop" id="lightboxModal">
    <div class="lightbox-inner">
      <div class="lightbox-head">
        <span id="lightboxTitle">Image Preview</span>
        <button class="icon-btn sm" id="btnCloseLightbox" data-tip="Close (Esc)" data-tip-pos="bottom">
          <svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 4l8 8M12 4l-8 8" stroke-linecap="round"/></svg>
        </button>
      </div>
      <img id="lightboxImg" src="" alt="Preview" />
    </div>
  </div>

  <!-- Viewport-Clamped Floating Hover Tooltips & Rich Context Length Card -->
  <div class="floating-tip" id="floatingTip" role="tooltip"></div>
  <div class="ctx-hover-card" id="ctxHoverCard" role="tooltip"></div>
  <script id="reef-bootstrap" type="application/json">${safeBootJson}</script>

  <script src="${brandUri}"></script>
  <script src="${iconsUri}"></script>
  <script src="${fmtUri}"></script>
  <script src="${reefyMapUri}"></script>
  <script src="${reefyEngineUri}"></script>
  <script src="${jsUri}"></script>
</body>
</html>`;
}

async function openFileAtLine(ws, rawPath, lineNum) {
  let clean = String(rawPath || "").trim();
  if (clean.startsWith("file:///")) clean = decodeURIComponent(clean.slice(8));
  else if (clean.startsWith("file://")) clean = decodeURIComponent(clean.slice(7));
  const full = path.isAbsolute(clean) ? clean : path.join(ws, clean);
  if (!isPathInsideRoot(full, ws) && !isPathInsideRoot(full, resolveConfigRoot())) {
    vscode.window.showWarningMessage(`Blocked opening file outside workspace: ${clean}`);
    return;
  }
  if (!fs.existsSync(full)) return;
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(full));
  // Always open code files in ViewColumn.One (Center Editor Pane) so Right Agent Sidebar is NEVER covered!
  const opts = { viewColumn: vscode.ViewColumn.One, preview: true };
  if (lineNum && Number(lineNum) > 0) {
    const ln = Math.max(0, Number(lineNum) - 1);
    opts.selection = new vscode.Range(ln, 0, ln, 0);
  }
  await vscode.window.showTextDocument(doc, opts);
}

function decodeFileUriToFsPath(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      let p = decodeURIComponent(u.pathname || "");
      if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
      if (u.host && u.host !== "localhost") p = `//${u.host}${p}`;
      s = p.replace(/\//g, path.sep);
    } catch {
      s = s.replace(/^file:\/\/\//i, "").replace(/^file:\/\//i, "");
      try { s = decodeURIComponent(s); } catch {}
      s = s.replace(/\//g, path.sep);
    }
  }
  return s;
}

function sanitizeAttachmentFileName(rawName) {
  const base = path.basename(String(rawName || "attachment.txt")).trim() || "attachment.txt";
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").trim();
  return cleaned.slice(0, 140) || "attachment.txt";
}

function estimateTextLineCount(buf) {
  if (!buf || !buf.length || buf.length > 2 * 1024 * 1024) return 0;
  const probeLen = Math.min(buf.length, 512);
  for (let i = 0; i < probeLen; i++) {
    if (buf[i] === 0) return 0;
  }
  let lines = 1;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 10) lines++;
  }
  return lines;
}

function saveBytesIntoWorkspaceAttachments(ws, rawName, buf) {
  const dir = path.join(ws, "agent-workspace", "attachments");
  fs.mkdirSync(dir, { recursive: true });
  const safeName = sanitizeAttachmentFileName(rawName);
  const ext = path.extname(safeName);
  const stem = ext ? safeName.slice(0, -ext.length) : safeName;
  let dest = path.join(dir, safeName);
  if (fs.existsSync(dest)) {
    try {
      const existing = fs.readFileSync(dest);
      if (!existing.equals(buf)) {
        dest = path.join(dir, `${stem}_${Date.now().toString(36)}${ext}`);
      }
    } catch {
      dest = path.join(dir, `${stem}_${Date.now().toString(36)}${ext}`);
    }
  }
  fs.writeFileSync(dest, buf);
  const rel = path.relative(ws, dest).replace(/\\/g, "/");
  return {
    name: path.basename(rawName) || safeName,
    isImage: false,
    relPath: rel,
    ext: ext.replace(/^\./, "").toLowerCase(),
    sizeBytes: buf.length,
    lineCount: estimateTextLineCount(buf),
  };
}

function buildAttachmentFromFsPath(ws, rawPath) {
  const fp = decodeFileUriToFsPath(rawPath);
  if (!fp || !fs.existsSync(fp)) return null;
  let st;
  try { st = fs.statSync(fp); } catch { return null; }
  if (!st.isFile()) return null;
  if (st.size > 25 * 1024 * 1024) return null;
  const ext = path.extname(fp).toLowerCase();
  const isImg = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"].includes(ext);
  if (isImg) {
    const b64 = fs.readFileSync(fp).toString("base64");
    const mime = ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : `image/${ext.slice(1)}`;
    return { name: path.basename(fp), isImage: true, mediaType: mime, base64: b64, sizeBytes: st.size };
  }
  if (isPathInsideRoot(fp, ws)) {
    const rel = path.relative(ws, fp).replace(/\\/g, "/");
    let lineCount = 0;
    try {
      if (st.size <= 2 * 1024 * 1024) lineCount = estimateTextLineCount(fs.readFileSync(fp));
    } catch {}
    return {
      name: path.basename(fp),
      isImage: false,
      relPath: rel,
      ext: ext.replace(/^\./, ""),
      sizeBytes: st.size,
      lineCount,
    };
  }
  const buf = fs.readFileSync(fp);
  return saveBytesIntoWorkspaceAttachments(ws, path.basename(fp), buf);
}

class ReefWorkbenchHost {
  constructor(context) {
    this.context = context;
    this.views = new Set();
    this.primaryChatWebview = null;
    this.webviewReady = false;
    this.settingsPanel = null;
    this.telemetryTimer = null;
    this._uiDriverServer = null;
    this._driverPending = new Map();
    this._driverRuns = new Map();
    this._activeRuns = new Map();
    this._latestDriverRun = null;
    this._autoResumedWebviews = new WeakSet();
    const diskCfg = readSystemConfigSync(resolveConfigRoot());
    const storedCaps =
      context && context.globalState && typeof context.globalState.get === "function"
        ? context.globalState.get("reef.cachedCaps")
        : null;
    this.cachedCaps =
      storedCaps && typeof storedCaps === "object"
        ? { ...storedCaps, ...diskCfg }
        : Object.keys(diskCfg).length
        ? { ...diskCfg }
        : null;
    this.uiBg = String(diskCfg.ui_bg || (this.cachedCaps && this.cachedCaps.ui_bg) || "");
    this.uiStyle =
      String(diskCfg.ui_style || (this.cachedCaps && this.cachedCaps.ui_style) || "standard").toLowerCase() === "pixel"
        ? "pixel"
        : "standard";
    this.currentTheme = brand.resolveTheme(
      diskCfg.ui_theme || (this.cachedCaps && this.cachedCaps.ui_theme) || "obsidian",
      diskCfg.ui_accent !== undefined ? diskCfg.ui_accent : (this.cachedCaps && this.cachedCaps.ui_accent) || "",
      this.uiBg,
      this.uiStyle
    );
    this.syncWorkbenchColorsIfDrifted(this.currentTheme).catch(() => {});
    const initPartColors =
      diskCfg.mascot_part_colors && typeof diskCfg.mascot_part_colors === "object"
        ? diskCfg.mascot_part_colors
        : (this.cachedCaps && this.cachedCaps.mascot_part_colors) || {};
    this.mascotConfig = {
      mascot_enabled: diskCfg.mascot_enabled !== undefined ? diskCfg.mascot_enabled !== false : true,
      mascot_roaming: diskCfg.mascot_roaming !== undefined ? diskCfg.mascot_roaming !== false : true,
      mascot_speech_bubbles:
        diskCfg.mascot_speech_bubbles !== undefined ? diskCfg.mascot_speech_bubbles !== false : true,
      mascot_skin: String(diskCfg.mascot_skin || "techwear"),
      mascot_hair: String(diskCfg.mascot_hair || "long_wave"),
      mascot_cosmetics: Array.isArray(diskCfg.mascot_cosmetics) ? diskCfg.mascot_cosmetics : [],
      mascot_scale: Number(diskCfg.mascot_scale) || 1,
      mascot_lang: String(diskCfg.mascot_lang || "auto"),
      mascot_sync_theme: diskCfg.mascot_sync_theme !== undefined ? diskCfg.mascot_sync_theme !== false : true,
      mascot_part_colors: initPartColors,
    };
    this._reefyBusy = false;
    this._reefyOffline = false;
    this._telemetryFailStreak = 0;
    this.notifyOnComplete = diskCfg.notify_on_complete !== undefined ? diskCfg.notify_on_complete !== false : true;
    this.notifySound = diskCfg.notify_sound !== undefined ? diskCfg.notify_sound !== false : true;
    this._reefyCelebrateTimer = null;
    this._reefyReadDeco = null;
    this._reefyReadDecoTimer = null;
    this._chatEmpty = true;
    this._welcomeAnchor = null;
    this._webviewObstructions = [];
    this._llmMascotHoldUntil = 0;
    this._lastWorkBubbleAt = 0;
    this._lastCoalescedToolAt = 0;
    this._coalescedBatchCount = 0;
    this._coalescedBatchNames = [];
    this._activePromptText = "";
    this._activePromptLang = "vi";
    this._lastReadFile = "";
    this._lastEditedFiles = [];
    this._reasoningSnippetBuf = "";
    this._lastReasoningBubbleAt = 0;
    this._reasoningBubbleCount = 0;
    this._reviewToggle = false;
    this._lastReefyWorkState = "";
    this._sameWorkStateStreak = 0;
    this._lastReefyZoneMoveAt = 0;
    this._workTurnCount = 0;
    this._hadRecentError = false;
    this.companionState = {
      mounted: false,
      state: "idle_stand",
      zone: "welcome",
      placement: "stage",
      focus: "",
      themeId: this.currentTheme.id || "obsidian",
      accentHex: this.currentTheme.accent,
      accentKeyHex: "#FF3B7F",
      hairSyncsWithIdeTheme: true,
      activeFile: "",
      lineStart: 1,
      lineEnd: 1,
      anchor: null,
      updatedAt: Date.now(),
    };
    this._companionListeners = new Set();
    const initialEmptyWin = isEmptyWorkspaceWindow();
    const initialWsPath = initialEmptyWin ? "" : getWorkspaceRoot();
    this.reefyBridge = new ReefyWsBridge({
      bridgeFilePath: path.join(resolveConfigRoot(), "ide-runtime", "data", "reefy-bridge.json"),
      workspacePath: initialWsPath,
      workspaceName: initialWsPath ? path.basename(initialWsPath) : "",
      getInitialSnapshot: () => this._buildReefySnapshot(),
      onClientCountChange: (cnt) => {
        this.postAll({
          type: "reefyOverlayState",
          nativeOverlayActive: cnt > 0,
          mascotConfig: this.mascotConfig,
        });
      },
      onMessage: (m) => this._handleReefyStageMessage(m),
    });
    this.fimController = new fimProvider.ReefFimController({
      callDaemon: (tool, args) => callMcpPipe(tool, args, null, 15000),
      onUsageUpdate: (res) => {
        this.postAll({
          type: "fimStatusUpdate",
          fimTokensToday: Number(res.fim_tokens_today || 0),
          fimRequestsToday: Number(res.fim_requests_today || 0),
          warningActive: !!res.warning_active,
          warningThreshold: Number(res.warning_threshold || 200000),
        });
      },
      onWarn200k: (res) => {
        const tokK = (Number(res.fim_tokens_today || 0) / 1000).toFixed(1);
        const threshK = Math.round(Number(res.warning_threshold || 200000) / 1000);
        vscode.window
          .showWarningMessage(
            `${brand.BRAND.name}: Inline Code Suggestions has used ${tokK}K tokens today (>= ${threshK}K). You can turn it off anytime in Reef Settings.`,
            "Open Reef Settings",
            "Dismiss"
          )
          .then((choice) => {
            if (choice === "Open Reef Settings") {
              this.openSettingsPanel("general");
            }
          });
      },
    });
    this.reviewController = new inlineReview.ReefInlineReviewController({
      vscode,
      getWorkspaceRoot,
      callDaemon: (tool, args) => callMcpPipe(tool, args, null, 20000),
      onReviewUpdated: (diffs) => {
        this.postAll({ type: "reviewStateUpdated", diffs });
      },
    });
  }

  safePost(webview, payload) {
    if (!webview || !this.views.has(webview)) return;
    try {
      const res = webview.postMessage(payload);
      if (res && typeof res.then === "function") {
        res.then(undefined, () => {
          this.views.delete(webview);
        });
      }
    } catch {
      this.views.delete(webview);
    }
  }

  startReefyBridge() {
    if (!this.reefyBridge) return Promise.resolve(0);
    return this.reefyBridge.start();
  }

  _resolveReefyLang() {
    const pref = String((this.mascotConfig && this.mascotConfig.mascot_lang) || "auto").toLowerCase();
    if (pref === "vi" || pref === "en") return pref;
    return this._activePromptLang === "en" ? "en" : "vi";
  }

  _buildUiBootstrap() {
    const mergedCaps = {
      ...(this.cachedCaps || {}),
      ui_theme: (this.currentTheme && this.currentTheme.id) || "obsidian",
      ui_accent: (this.currentTheme && this.currentTheme.customAccent) || "",
      ui_bg: this.uiBg || "",
      ui_style: this.uiStyle || "standard",
      notify_on_complete: this.notifyOnComplete !== false,
      notify_sound: this.notifySound !== false,
      ...this.mascotConfig,
    };
    return {
      online: !this._reefyOffline && !!this.cachedCaps,
      themeId: (this.currentTheme && this.currentTheme.id) || "obsidian",
      customAccent: (this.currentTheme && this.currentTheme.customAccent) || "",
      customBg: this.uiBg || "",
      uiStyle: this.uiStyle || "standard",
      mascotConfig: { ...this.mascotConfig },
      nativeOverlayActive: !!(this.reefyBridge && this.reefyBridge.connectedCount > 0),
      caps: mergedCaps,
    };
  }

  _persistCachedCaps() {
    if (
      this.cachedCaps &&
      this.context &&
      this.context.globalState &&
      typeof this.context.globalState.update === "function"
    ) {
      Promise.resolve(this.context.globalState.update("reef.cachedCaps", this.cachedCaps)).catch(() => {});
    }
  }

  _buildReefySnapshot(extra = {}) {
    return {
      uiStyle: this.uiStyle || "standard",
      themeKind: (this.currentTheme && this.currentTheme.kind) || "dark",
      accentHex: (this.currentTheme && this.currentTheme.accent) || "#2563eb",
      config: { ...this.mascotConfig },
      effectiveLang: this._resolveReefyLang(),
      state: this.companionState.state || "idle_stand",
      zone: this.companionState.zone || (this._chatEmpty ? "welcome" : "chat"),
      chatEmpty: !!this._chatEmpty,
      welcomeAnchor: this._welcomeAnchor,
      obstructions: this._webviewObstructions,
      busy: !!this._reefyBusy,
      offline: !!this._reefyOffline,
      ...extra,
    };
  }

  _pushReefyUpdate(extra = {}) {
    if (this.reefyBridge && this.reefyBridge.connectedCount > 0) {
      this.reefyBridge.broadcast({ type: "stateUpdate", ...this._buildReefySnapshot(extra) });
    }
  }

  async _handleReefyStageMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "openReefySettings") {
      this.openSettingsPanel("reefy");
    } else if (msg.type === "updateMascotConfig" && msg.patch) {
      await this.updateMascotConfig(msg.patch);
    } else if (msg.type === "reviveDaemon") {
      await this.refreshStatus();
      const telOk = await this.broadcastTelemetry(10);
      const isVi = this._resolveReefyLang() === "vi";
      if (!this._reefyOffline && telOk !== false) {
        this._pushReefyUpdate({
          offline: false,
          state: "expr_happy",
          bubble: isVi ? "Kết nối lại được rồi nè!" : "Back online!",
          bubbleMs: 2600,
        });
        this._reefyCelebrateTimer = setTimeout(() => {
          if (!this._reefyBusy && !this._reefyOffline) {
            this.updateCompanionState({ state: "idle_stand" });
            this._pushReefyUpdate({ state: "idle_stand" });
          }
        }, 2600);
      } else {
        this._reefyOffline = true;
        const stillDead = isVi ? "Vẫn chưa kết nối được mạng/model..." : "Still cannot reach network/model...";
        this.updateCompanionState({ state: "dead", focus: stillDead });
        this._pushReefyUpdate({ offline: true, state: "dead", bubble: stillDead, bubbleMs: 3600 });
      }
    }
  }

  _detectPromptLang(text) {
    const s = String(text || "");
    if (/[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(s)) return "vi";
    if (/\b(hãy|đọc|mở|sửa|tìm|chạy|kiểm tra|xem|giải thích|tạo|viết|không|được|nhé|nha|đi)\b/i.test(s)) return "vi";
    return "en";
  }

  _buildContextualStarter(promptText) {
    const p = String(promptText || "").trim();
    const isVi = this._resolveReefyLang() === "vi";
    const fileMatch = p.match(/([a-zA-Z0-9_\-./\\]+\.(?:md|rs|js|mjs|ts|tsx|py|json|toml|css|html|sql|txt|yaml|yml|ps1))/i);
    if (fileMatch) {
      const fn = path.basename(fileMatch[1]);
      return {
        bubble: isVi ? `Để tìm và xem ${fn} bên Explorer nhé...` : `Looking for ${fn} in Explorer...`,
        state: "search_1",
        zone: "explorer",
        targetFile: fn,
      };
    }
    if (/\b(readme|docs?|tài liệu)\b/i.test(p)) {
      return {
        bubble: isVi ? "Để qua Explorer tìm và mở file README nhé..." : "Heading to Explorer for README...",
        state: "search_1",
        zone: "explorer",
        targetFile: "README.md",
      };
    }
    if (/\b(tìm|search|grep|locate|kiểm tra|audit|review|explorer|thư mục|folder|file nào|tệp nào)\b/i.test(p)) {
      return {
        bubble: isVi ? "Đang qua Explorer rà soát workspace..." : "Scanning workspace in Explorer...",
        state: "search_1",
        zone: "explorer",
        targetFile: "",
      };
    }
    if (/\b(sửa|fix|bug|lỗi|debug|crash|patch)\b/i.test(p)) {
      return {
        bubble: isVi ? "Để soi nguyên nhân lỗi này đã..." : "Investigating the root cause...",
        state: "thinking_1",
        zone: "editor",
        targetFile: "",
      };
    }
    if (/\b(build|test|compile|chạy|run|deploy|đóng gói)\b/i.test(p)) {
      return {
        bubble: isVi ? "Chuẩn bị kiểm tra và chạy lệnh..." : "Preparing to run checks...",
        state: "building",
        zone: "panel",
        targetFile: "",
      };
    }
    if (/\b(tạo|viết|thêm|add|create|implement|design)\b/i.test(p)) {
      return {
        bubble: isVi ? "Đang suy nghĩ phương án triển khai..." : "Planning the implementation...",
        state: "thinking_1",
        zone: "editor",
        targetFile: "",
      };
    }
    return {
      bubble: isVi ? "Đang suy nghĩ câu hỏi của bạn..." : "Thinking through your question...",
      state: "thinking_1",
      zone: "chat",
      targetFile: "",
    };
  }

  _buildContextualStarterBubble(promptText) {
    return this._buildContextualStarter(promptText).bubble;
  }

  _buildContextualDoneBubble(result) {
    const isVi = this._resolveReefyLang() === "vi";
    const applied = result && Array.isArray(result.applied_files) ? result.applied_files : [];
    if (applied.length > 0) {
      const first = path.basename(String(applied[0]));
      if (applied.length === 1) {
        return isVi ? `Sửa xong ${first} rồi nhé!` : `Updated ${first}!`;
      }
      return isVi ? `Cập nhật xong ${applied.length} tệp rồi!` : `Updated ${applied.length} files!`;
    }
    if (this._lastReadFile) {
      const fn = path.basename(this._lastReadFile);
      return isVi ? `Đọc xong ${fn} rồi, tóm tắt ở khung chat nhé!` : `Finished reading ${fn} — summary in chat!`;
    }
    const rawFinal = String((result && result.final_text) || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#>*`_~\[\]]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (rawFinal.length >= 12) {
      const firstSent = rawFinal.split(/(?<=[.!?])\s+/)[0] || rawFinal;
      if (firstSent.length <= 72) return firstSent;
      return firstSent.slice(0, 70) + "…";
    }
    return isVi ? "Trả lời xong rồi, xem bên chat nhé!" : "All set — answer is in chat!";
  }

  _isConnectivityError(errText) {
    return /network|dns|connect|econnrefused|enotfound|econnreset|ehostunreach|enetunreach|timed?\s*out|unreachable|offline|bad gateway|service unavailable|gateway timeout|\b502\b|\b503\b|\b504\b|error sending request|tls|ssl|socket|failed to fetch|no enabled endpoints|no api key|unauthorized|\b401\b|\b403\b|cannot reach/i.test(
      String(errText || "")
    );
  }

  _extractToolTargetMeta(toolName, label, argsPreview, previewText) {
    let filePath = "";
    let lineStart = 0;
    let lineEnd = 0;
    if (argsPreview) {
      try {
        const parsed = JSON.parse(argsPreview);
        if (parsed && typeof parsed === "object") {
          filePath = String(
            parsed.path ||
              parsed.file ||
              parsed.file_path ||
              (Array.isArray(parsed.paths) && parsed.paths[0]) ||
              ""
          ).trim();
          lineStart = Number(parsed.start_line || parsed.line_start || parsed.line || 0) || 0;
          lineEnd = Number(parsed.end_line || parsed.line_end || lineStart || 0) || 0;
        }
      } catch {}
    }
    if (!filePath && label) {
      const m = String(label).match(
        /(?:Read|Analyzed|Edited|Wrote|Patched|Inspect(?:ed)?|Opened)\s+([^\s:#()]+)(?:(?::|#L?)(\d+)(?:-(\d+))?)?/i
      );
      if (m) {
        filePath = m[1];
        if (!lineStart && m[2]) lineStart = Number(m[2]) || 0;
        if (!lineEnd && m[3]) lineEnd = Number(m[3]) || lineStart;
      }
    }
    if (!filePath && previewText && ["find_files", "list_dir", "grep_search", "code_search"].includes(toolName)) {
      const lines = String(previewText).split(/\r?\n/);
      for (const ln of lines) {
        const m = ln.match(/([a-zA-Z0-9_\-./\\]+\.[a-zA-Z0-9]{1,8})(?::(\d+))?/);
        if (m && !m[1].startsWith("http")) {
          filePath = m[1];
          if (!lineStart && m[2]) lineStart = Number(m[2]) || 0;
          break;
        }
      }
    }
    filePath = filePath.replace(/^["'`]+|["'`,;]+$/g, "");
    return {
      path: filePath,
      basename: filePath ? path.basename(filePath) : "",
      lineStart,
      lineEnd,
    };
  }

  async _focusFileRangeForReefy(rawPath, lineStart, lineEnd, mode = "read") {
    try {
      if (!rawPath || !vscode.workspace || !vscode.window) return;
      const ws = getWorkspaceRoot();
      const full = path.isAbsolute(rawPath) ? rawPath : path.join(ws, rawPath);
      if (!isPathInsideRoot(full, ws) || !fs.existsSync(full)) return;
      const rel = path.relative(ws, full).replace(/\\/g, "/");
      if (/^(\.reef|agent-workspace|\.git|node_modules|target)\//i.test(rel)) return;
      const st = fs.statSync(full);
      if (!st.isFile() || st.size > 1_500_000) return;
      const ext = path.extname(full).toLowerCase();
      if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".exe", ".dll", ".zip", ".pdf", ".mp4", ".mp3", ".wav", ".onnx", ".bin"].includes(ext)) {
        return;
      }
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(full));
      const ed = await vscode.window.showTextDocument(doc, {
        viewColumn: vscode.ViewColumn.One,
        preview: true,
        preserveFocus: true,
      });
      if (!ed) return;
      const totalLines = Math.max(1, doc.lineCount || 1);
      const sLine = Math.max(0, Math.min(totalLines - 1, (Number(lineStart) || 1) - 1));
      const eLine = Math.max(sLine, Math.min(totalLines - 1, (Number(lineEnd) || sLine + 12) - 1));
      const range = new vscode.Range(sLine, 0, eLine, 0);
      if (typeof ed.revealRange === "function") {
        ed.revealRange(range, vscode.TextEditorRevealType ? vscode.TextEditorRevealType.InCenterIfOutsideViewport : 2);
      }
      if (typeof vscode.window.createTextEditorDecorationType === "function" && typeof ed.setDecorations === "function") {
        if (this._reefyReadDeco) {
          try { this._reefyReadDeco.dispose(); } catch {}
          this._reefyReadDeco = null;
        }
        if (this._reefyReadDecoTimer) {
          clearTimeout(this._reefyReadDecoTimer);
          this._reefyReadDecoTimer = null;
        }
        const bgCol = mode === "edit" ? "rgba(34, 197, 94, 0.14)" : "rgba(56, 189, 248, 0.13)";
        const borderCol = mode === "edit" ? "rgba(34, 197, 94, 0.65)" : "rgba(56, 189, 248, 0.65)";
        this._reefyReadDeco = vscode.window.createTextEditorDecorationType({
          isWholeLine: true,
          backgroundColor: bgCol,
          borderWidth: "0 0 0 2px",
          borderStyle: "solid",
          borderColor: borderCol,
        });
        const spanEnd = Math.min(eLine, sLine + 35);
        ed.setDecorations(this._reefyReadDeco, [new vscode.Range(sLine, 0, spanEnd, 0)]);
        this._reefyReadDecoTimer = setTimeout(() => {
          if (this._reefyReadDeco) {
            try { this._reefyReadDeco.dispose(); } catch {}
            this._reefyReadDeco = null;
          }
        }, 3800);
      }
    } catch {}
  }

  async updateMascotConfig(patch) {
    if (!patch || typeof patch !== "object") return this.mascotConfig;
    const allowed = [
      "mascot_enabled",
      "mascot_roaming",
      "mascot_speech_bubbles",
      "mascot_skin",
      "mascot_hair",
      "mascot_cosmetics",
      "mascot_scale",
      "mascot_lang",
      "mascot_sync_theme",
      "mascot_part_colors",
    ];
    const cleanPatch = {};
    for (const k of allowed) {
      if (k in patch && patch[k] !== undefined) cleanPatch[k] = patch[k];
    }
    this.mascotConfig = { ...this.mascotConfig, ...cleanPatch };
    if (this.cachedCaps) {
      this.cachedCaps = { ...this.cachedCaps, ...this.mascotConfig };
      this._persistCachedCaps();
    }
    this._pushReefyUpdate();
    this.postAll({
      type: "mascotConfigUpdated",
      mascotConfig: this.mascotConfig,
      nativeOverlayActive: !!(this.reefyBridge && this.reefyBridge.connectedCount > 0),
    });
    try {
      await callMcpPipe("set_runtime_config", cleanPatch);
    } catch {}
    return this.mascotConfig;
  }

  _pickVariedWorkState(baseState, pool) {
    const list = Array.isArray(pool) && pool.length ? pool : [baseState];
    if (baseState === this._lastReefyWorkState) {
      this._sameWorkStateStreak = (this._sameWorkStateStreak || 0) + 1;
      // Rotate smoothly through sibling work animations so Reefy never loops the same pose endlessly!
      const idx = this._sameWorkStateStreak % list.length;
      const chosen = list[idx] || baseState;
      this._lastReefyWorkState = chosen;
      return chosen;
    }
    this._sameWorkStateStreak = 0;
    this._lastReefyWorkState = baseState;
    return baseState;
  }

  _throttleBusyZone(desiredZone, now, forceShift = false) {
    const cur = this.companionState.zone || "chat";
    if (forceShift || !cur || cur === "welcome" || desiredZone === cur) {
      if (desiredZone !== cur) this._lastReefyZoneMoveAt = now;
      return desiredZone;
    }
    // Keep Reefy stationed in her current work pane for >= 3.5s so work props & animations actually play instead of walking back & forth!
    if (now - (this._lastReefyZoneMoveAt || 0) < 3500) {
      return cur;
    }
    this._lastReefyZoneMoveAt = now;
    return desiredZone;
  }

  _relayHarnessEventToReefy(ev) {
    if (!ev || typeof ev !== "object") return;
    if (this._reefyCelebrateTimer) {
      clearTimeout(this._reefyCelebrateTimer);
      this._reefyCelebrateTimer = null;
    }
    if (this._reefyReadDecoTimer) {
      clearTimeout(this._reefyReadDecoTimer);
      this._reefyReadDecoTimer = null;
    }
    if (this._reefyReadDeco) {
      try { this._reefyReadDeco.dispose(); } catch {}
      this._reefyReadDeco = null;
    }
    const now = Date.now();
    const llmHoldActive = now < this._llmMascotHoldUntil;
    const kind = String(ev.event || "");

    if (kind === "mascot_action") {
      this._llmMascotHoldUntil = now + 4500;
      const nextState = ev.state || this.companionState.state || "thinking_1";
      const nextZone = ev.zone || (this._chatEmpty ? "chat" : this.companionState.zone || "chat");
      const bubbleText = String(ev.bubble || "").trim();
      this.updateCompanionState({
        state: nextState,
        zone: nextZone,
        focus: bubbleText || this.companionState.focus,
      });
      if (this.reefyBridge && this.reefyBridge.connectedCount > 0) {
        this.reefyBridge.broadcast({
          type: "mascotAction",
          state: ev.state || undefined,
          zone: ev.zone || undefined,
          bubble: bubbleText || undefined,
          bubbleMs: 4600,
        });
      }
      return;
    }

    if (kind === "job_started") {
      this._reefyBusy = true;
      this._reefyOffline = false;
      this._chatEmpty = false;
      this._lastReadFile = "";
      this._lastEditedFiles = [];
      this._reasoningSnippetBuf = "";
      this._lastReasoningBubbleAt = 0;
      this._reasoningBubbleCount = 0;
      const starter = this._buildContextualStarter(this._activePromptText);
      const targetZone =
        starter.zone === "chat"
          ? this.companionState.zone === "welcome"
            ? "chat"
            : this.companionState.zone || "chat"
          : starter.zone;
      this.updateCompanionState({ state: starter.state, zone: targetZone, focus: starter.bubble });
      this._pushReefyUpdate({
        offline: false,
        chatEmpty: false,
        state: starter.state,
        zone: targetZone,
        workZone: targetZone !== "chat",
        targetFile: starter.targetFile || undefined,
        bubble: starter.bubble,
        bubbleMs: 3400,
      });
      return;
    }
    if (kind === "turn_started") {
      this._reefyBusy = true;
      this._reasoningSnippetBuf = "";
      this._workTurnCount = Number(ev.turn || 1);
      if (!llmHoldActive) {
        let st = "thinking_1";
        if (this._workTurnCount > 1 && this._workTurnCount % 8 === 0) {
          st = "idle_stretch";
        } else if (this._workTurnCount >= 4 && this._workTurnCount % 3 === 0) {
          st = "analyzing";
        } else if (this._workTurnCount >= 2) {
          st = this._workTurnCount % 2 === 0 ? "thinking_2" : "thinking_1";
        }
        this.updateCompanionState({ state: st });
        this._pushReefyUpdate({ state: st });
      }
      return;
    }
    if (kind === "stream" && ev.delta && ev.delta.type === "tool_call_start") {
      const tn = String(ev.delta.name || "").toLowerCase();
      if (!tn) return;
      const isVi = this._resolveReefyLang() === "vi";
      let nextState = "thinking_1";
      let desiredZone = "chat";
      let startBubble = isVi ? `Đang chạy ${tn}...` : `Running ${tn}...`;
      if (["read_file", "file_read"].includes(tn)) {
        nextState = this._pickVariedWorkState("analyzing", ["analyzing", "idle_read", "review_1", "search_1"]);
        desiredZone = "editor";
        startBubble = isVi ? "Đang mở tệp phân tích..." : "Opening file to analyze...";
      } else if (["list_dir", "grep_search", "find_files", "code_search", "symbol_search"].includes(tn)) {
        nextState = this._pickVariedWorkState("search_1", ["search_1", "search_2", "analyzing"]);
        desiredZone = "explorer";
        startBubble = isVi ? "Đang tìm trong mã nguồn..." : "Searching workspace...";
      } else if (["file_write", "apply_patch", "file_edit", "replace_lines"].includes(tn)) {
        nextState = this._pickVariedWorkState("coding_1", ["coding_1", "coding_2", "review_2"]);
        desiredZone = "editor";
        startBubble = isVi ? "Đang viết & chỉnh sửa code..." : "Writing & patching code...";
      } else if (["read_screen", "ui_tree", "desktop_windows", "window_control", "gui_action"].includes(tn)) {
        nextState = this._pickVariedWorkState("review_1", ["review_1", "review_2", "search_2"]);
        desiredZone = "editor";
        startBubble = isVi ? `Đang kiểm tra ${tn}...` : `Inspecting ${tn}...`;
      } else if (tn === "web_search" || tn === "web_fetch" || tn === "mcp_search_tools" || tn.startsWith("browser_")) {
        nextState = this._pickVariedWorkState("search_2", ["search_2", "analyzing", "search_1"]);
        desiredZone = "explorer";
        startBubble = isVi ? `Đang quét qua ${tn}...` : `Scanning via ${tn}...`;
      } else if (["git_diff", "git_status", "get_diagnostics"].includes(tn) || tn.startsWith("lsp_")) {
        nextState = this._pickVariedWorkState("review_1", ["review_1", "review_2", "debugging"]);
        desiredZone = "editor";
        startBubble = isVi ? "Đang rà soát thay đổi..." : "Reviewing changes...";
      } else if (tn.startsWith("debug_")) {
        nextState = this._pickVariedWorkState("debugging", ["debugging", "analyzing", "thinking_2"]);
        desiredZone = "panel";
        startBubble = isVi ? `Đang gỡ lỗi (${tn})...` : `Debugging (${tn})...`;
      } else if (tn === "run_script") {
        nextState = this._pickVariedWorkState("scripting", ["scripting", "analyzing", "debugging", "coding_2", "testing"]);
        desiredZone = "panel";
        startBubble = isVi ? "Đang chạy script kiểm tra..." : "Running script...";
      } else if (["run_cmd", "run_command", "bg_start", "mcp_call", "mcp_call_batch", "spawn_worker", "run_workflow"].includes(tn)) {
        nextState = this._pickVariedWorkState("scripting", ["scripting", "building", "testing", "debugging", "idle_music"]);
        desiredZone = "panel";
        startBubble = isVi ? `Đang thực thi ${tn}...` : `Running ${tn}...`;
      } else if (["process_list", "process_inspect", "system_info", "port_list", "net_connections", "query_data"].includes(tn)) {
        nextState = this._pickVariedWorkState("analyzing", ["analyzing", "search_2", "debugging"]);
        desiredZone = "panel";
        startBubble = isVi ? `Đang kiểm tra ${tn}...` : `Inspecting ${tn}...`;
      } else if (tn === "ask_user") {
        nextState = "waiting";
        desiredZone = "chat";
        startBubble = isVi ? "Reefy muốn hỏi nhanh một chút..." : "Quick question for you...";
      }
      const nextZone = this._throttleBusyZone(desiredZone, now, tn === "ask_user");
      const skipDwell = now - (this._lastWorkBubbleAt || 0) < 900;
      this.updateCompanionState({ state: nextState, zone: nextZone, focus: startBubble });
      if (!skipDwell) this._lastWorkBubbleAt = now;
      this._pushReefyUpdate(
        llmHoldActive || skipDwell
          ? { state: nextState, zone: nextZone, workZone: nextZone !== "chat" }
          : { state: nextState, zone: nextZone, workZone: nextZone !== "chat", bubble: startBubble, bubbleMs: 3200 }
      );
      return;
    }
    if (kind === "stream" && ev.delta && ev.delta.type === "reasoning_delta") {
      const chunk = String(ev.delta.text || "");
      if (!chunk) return;
      this._reasoningSnippetBuf = (this._reasoningSnippetBuf + chunk).slice(-360);
      const minGapMs = this._reasoningBubbleCount === 0 ? 700 : 3600;
      if (!llmHoldActive && now - this._lastReasoningBubbleAt >= minGapMs) {
        const cleaned = this._reasoningSnippetBuf
          .replace(/```[\s\S]*?```/g, " ")
          .replace(/[`*_#>\[\]]+/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const parts = cleaned.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.length >= 14);
        const pick = parts.length ? parts[parts.length - 1] : cleaned;
        if (pick.length >= 14) {
          this._lastReasoningBubbleAt = now;
          this._reasoningBubbleCount = (this._reasoningBubbleCount || 0) + 1;
          this._reasoningSnippetBuf = "";
          const lang = this._resolveReefyLang();
          let thinkState = "thinking_1";
          if (/\b(aha|eureka|found it|root cause|discovered|spotted|bullseye|bingo)\b|phát hiện|tìm thấy|nguyên nhân|hóa ra|ra là/i.test(pick)) {
            thinkState = "expr_starry";
          } else if (/\b(bug|error|broken|crash|mismatch|conflict|fail|wrong|leak)\b|lỗi|sai|hỏng|lệch|xung đột/i.test(pick)) {
            thinkState = "expr_confused";
          } else if (/\b(fix|patch|refactor|optimize|implement|rewrite)\b|sửa|vá|tối ưu|viết lại/i.test(pick)) {
            thinkState = "thinking_2";
          }
          // Reasoning Language Guard: never leak raw English internal reasoning onto a Vietnamese bubble!
          const pickHasVi = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(pick);
          let snippet = pick.length > 82 ? pick.slice(0, 81) + "…" : pick;
          if (lang === "vi" && !pickHasVi) {
            snippet =
              thinkState === "expr_starry"
                ? "À! Tìm thấy điểm mấu chốt rồi..."
                : thinkState === "expr_confused"
                ? "Khoan, đang kiểm tra lại một chi tiết..."
                : thinkState === "thinking_2"
                ? "Đang lên phương án chỉnh sửa..."
                : "Đang phân tích kỹ hướng xử lý...";
          } else if (lang === "en" && pickHasVi) {
            snippet =
              thinkState === "expr_starry"
                ? "Aha! Spotted the key detail..."
                : thinkState === "expr_confused"
                ? "Hmm, double-checking a snag..."
                : thinkState === "thinking_2"
                ? "Planning the cleanest fix..."
                : "Analyzing the best approach...";
          }
          this.updateCompanionState({ state: thinkState, focus: snippet });
          this._pushReefyUpdate({ state: thinkState, bubble: snippet, bubbleMs: 3600 });
        }
      }
      return;
    }
    if (kind === "focus_updated") {
      const f = String(ev.focus || "").trim();
      if (!f) return;
      let nextState = "thinking_1";
      let nextZone = this.companionState.zone || "chat";
      if (/deploy|package|release|zip|publish/i.test(f)) {
        nextState = "deploying";
        nextZone = "statusbar";
      } else if (/build|test|cargo|npm|compile|run/i.test(f)) {
        nextState = "building";
        nextZone = "panel";
      } else if (/edit|patch|write|implement|fix/i.test(f)) {
        nextState = "coding_1";
        nextZone = "editor";
      } else if (/browser|web|search|inspect|mcp|scan/i.test(f)) {
        nextState = "search_2";
        nextZone = "explorer";
      } else if (/review|diff|audit|verify/i.test(f)) {
        nextState = "review_1";
        nextZone = "editor";
      } else if (/waiting|retry|failover/i.test(f)) {
        nextState = "waiting";
        nextZone = "chat";
      }
      this.updateCompanionState({ state: nextState, zone: nextZone, focus: f });
      this._pushReefyUpdate(llmHoldActive ? {} : { bubble: f, bubbleMs: 3200 });
      return;
    }
    if (kind === "ask_user") {
      const q = String(ev.question || "").trim();
      const qBubble = q ? (q.length > 78 ? q.slice(0, 77) + "…" : q) : "Reefy đang đợi bạn chọn nè~";
      this.updateCompanionState({ state: "waiting", zone: "chat", focus: qBubble });
      this._pushReefyUpdate({ forceZone: true, bubble: qBubble, bubbleMs: 4500 });
      return;
    }
    if (kind === "artifact_written") {
      const msg = `Đã soạn xong ${ev.title || "tài liệu"}!`;
      this.updateCompanionState({ state: "review_2", zone: "editor", focus: msg });
      this._pushReefyUpdate(llmHoldActive ? {} : { bubble: msg, bubbleMs: 3200 });
      return;
    }
    if (kind === "tool_executed") {
      const t = String(ev.tool_name || "").toLowerCase();
      const lbl = String(ev.label || t).trim();
      const argsText = String(ev.args_preview || "");
      const outText = `${String(ev.preview || "")} ${String(ev.output_excerpt || "")}`.slice(0, 900);
      const combined = `${t} ${lbl} ${argsText}`;
      const targetMeta = this._extractToolTargetMeta(t, lbl, argsText, outText);
      const isVi = this._resolveReefyLang() === "vi";
      const hasBugOrErrSignal =
        /\b(error\[e\d+|fatal|panic|panicked|exception|traceback|assertion failed|syntaxerror|typeerror|referenceerror|unresolved|conflict|failed:\s*[1-9]|exit\s*code[:=]\s*[1-9])\b/i.test(
          outText
        );
      const hasCleanPassSignal =
        /\b(test result:\s*ok|0 failed|all .* passed|finished `|passed 100%|0 errors|nothing to commit|working tree clean)\b/i.test(
          outText
        );
      const hasEmptyResultSignal =
        /\b(0 matches|no matches|0 results|not found|no such file|0 hits|empty)\b/i.test(outText);
      const hasRichFindSignal =
        !hasEmptyResultSignal &&
        /\b(match|matches|found|hit|hits|line\s+\d+|L\d+|symbol|caller)\b/i.test(outText);

      if (ev.ok === false) {
        this._hadRecentError = true;
        const isPatchErr = ["apply_patch", "file_edit", "replace_lines"].includes(t);
        const errMsg = isPatchErr
          ? isVi
            ? `Patch lệch dòng ở ${targetMeta.basename || lbl} — đang căn lại!`
            : `Patch mismatch in ${targetMeta.basename || lbl} — realigning!`
          : isVi
          ? `Lỗi: ${lbl}`
          : `Error: ${lbl}`;
        this._lastWorkBubbleAt = now;
        this.updateCompanionState({ state: isPatchErr ? "expr_shocked" : "error", focus: errMsg });
        this._pushReefyUpdate({ state: isPatchErr ? "expr_shocked" : "error", bubble: errMsg, bubbleMs: 3800 });
        return;
      }

      // Parallel Batch Bubble Coalescer (prevents rapid 20ms flicker when reading/searching 2+ files in 1 turn)
      const isBatchableRead = ["read_file", "file_read", "grep_search", "find_files", "code_search"].includes(t);
      if (isBatchableRead && now - (this._lastCoalescedToolAt || 0) < 350) {
        this._coalescedBatchCount = (this._coalescedBatchCount || 1) + 1;
        if (targetMeta.basename && !this._coalescedBatchNames.includes(targetMeta.basename)) {
          this._coalescedBatchNames.push(targetMeta.basename);
        }
      } else {
        this._coalescedBatchCount = 1;
        this._coalescedBatchNames = targetMeta.basename ? [targetMeta.basename] : [];
      }
      this._lastCoalescedToolAt = now;

      let nextState = "thinking_1";
      let nextZone = "chat";
      let bubbleText = lbl;
      let isHighPriorityFinding = false;

      if (["file_write", "apply_patch", "file_edit", "replace_lines"].includes(t)) {
        nextZone = "editor";
        const fn = targetMeta.basename || lbl;
        if (targetMeta.path) {
          this._lastEditedFiles.push(targetMeta.path);
          this._focusFileRangeForReefy(targetMeta.path, targetMeta.lineStart, targetMeta.lineEnd, "edit").catch(() => {});
        }
        if (t === "file_write") {
          nextState = this._pickVariedWorkState("expr_proud", ["expr_proud", "coding_2", "expr_smug"]);
          bubbleText = isVi ? `Đã viết ${fn}` : `Wrote ${fn}`;
        } else {
          const baseCodeSt = Number(ev.duration_ms || 0) > 0 && Number(ev.duration_ms) < 350 ? "coding_2" : "coding_1";
          nextState = this._pickVariedWorkState(baseCodeSt, ["coding_1", "coding_2", "review_2", "expr_smug"]);
          bubbleText = isVi ? `Đang sửa ${fn}` : `Edited ${fn}`;
        }
      } else if (["read_file", "file_read"].includes(t)) {
        nextZone = "editor";
        const readMatch = lbl.match(/^(?:Read|Analyzed|Inspect(?:ed)?|Opened)\s+(.+)$/i);
        const targetName = targetMeta.basename || (readMatch ? readMatch[1].trim() : lbl);
        const lineTag =
          targetMeta.lineStart > 0
            ? targetMeta.lineEnd > targetMeta.lineStart
              ? ` (L${targetMeta.lineStart}-${targetMeta.lineEnd})`
              : ` (L${targetMeta.lineStart})`
            : "";
        if (targetMeta.path) {
          this._lastReadFile = targetMeta.path;
          this._focusFileRangeForReefy(targetMeta.path, targetMeta.lineStart, targetMeta.lineEnd, "read").catch(() => {});
        }
        if (hasBugOrErrSignal) {
          isHighPriorityFinding = true;
          nextState = "debugging";
          bubbleText = isVi ? `Phát hiện lỗi trong ${targetName}${lineTag}!` : `Spotted issue in ${targetName}${lineTag}!`;
        } else if (this._coalescedBatchCount >= 2 && this._coalescedBatchNames.length >= 2) {
          nextState = this._pickVariedWorkState("analyzing", ["analyzing", "review_1", "idle_read"]);
          const previewNames = this._coalescedBatchNames.slice(0, 2).join(", ");
          bubbleText = isVi
            ? `Đang đọc ${this._coalescedBatchCount} tệp (${previewNames}...)`
            : `Reading ${this._coalescedBatchCount} files (${previewNames}...)`;
        } else if (/\.(md|txt|pdf|docx|rtf|toml|json|yaml)\b/i.test(`${combined} ${targetName}`)) {
          nextState = this._pickVariedWorkState("idle_read", ["idle_read", "analyzing", "thinking_2"]);
          bubbleText = isVi ? `Đang đọc ${targetName}${lineTag}` : `Reading ${targetName}${lineTag}`;
        } else {
          nextState = this._pickVariedWorkState("analyzing", ["analyzing", "idle_read", "review_1", "search_1"]);
          bubbleText = isVi ? `Phân tích ${targetName}${lineTag}` : `Analyzed ${targetName}${lineTag}`;
        }
      } else if (["list_dir", "grep_search", "find_files", "code_search", "symbol_search"].includes(t)) {
        nextZone = "explorer";
        if (hasEmptyResultSignal) {
          nextState = "expr_confused";
          bubbleText = isVi ? `Chưa thấy kết quả (${targetMeta.basename || t})` : `No matches found (${targetMeta.basename || t})`;
        } else if (targetMeta.basename) {
          isHighPriorityFinding = true;
          nextState = "expr_starry";
          bubbleText = isVi ? `Thấy ${targetMeta.basename} rồi!` : `Found ${targetMeta.basename}!`;
        } else if (hasRichFindSignal) {
          isHighPriorityFinding = true;
          nextState = "expr_starry";
          bubbleText = isVi ? `Tìm thấy kết quả rồi!` : `Found matching results!`;
        } else {
          nextState = "search_1";
          bubbleText = isVi ? `Tìm trong workspace...` : `Searched workspace`;
        }
      } else if (t === "web_search" || t === "web_fetch" || t === "mcp_search_tools" || t.startsWith("browser_")) {
        nextZone = "explorer";
        nextState = hasRichFindSignal ? "expr_starry" : hasEmptyResultSignal ? "expr_confused" : "search_2";
        bubbleText = isVi ? `Quét dữ liệu (${lbl})` : `Scanned (${lbl})`;
      } else if (
        ["git_diff", "git_status", "get_diagnostics", "read_screen", "ui_tree", "desktop_windows", "window_control", "gui_action"].includes(t) ||
        t.startsWith("lsp_")
      ) {
        nextZone = "editor";
        if (hasBugOrErrSignal) {
          isHighPriorityFinding = true;
          nextState = "expr_confused";
          bubbleText = isVi ? `Phát hiện cảnh báo (${lbl})` : `Spotted warning (${lbl})`;
        } else if (hasCleanPassSignal) {
          isHighPriorityFinding = true;
          nextState = "expr_proud_smug";
          bubbleText = isVi ? `Sạch lỗi! (${lbl})` : `Clean — no issues!`;
        } else {
          this._reviewToggle = !this._reviewToggle;
          nextState = this._reviewToggle ? "review_1" : "review_2";
          bubbleText = isVi ? `Kiểm tra: ${lbl}` : `Checked: ${lbl}`;
        }
      } else if (/deploy|publish|git\s+push|release|package|compress-archive|\.zip|dist/i.test(combined)) {
        isHighPriorityFinding = true;
        nextState = "deploying";
        nextZone = "statusbar";
        bubbleText = isVi ? `Đóng gói / deploy: ${lbl}` : `Deploying: ${lbl}`;
      } else if (/\b(cp|copy|copy-item|xcopy|robocopy|mv|move-item)\b/i.test(combined)) {
        nextState = "coding_2";
        nextZone = "explorer";
        bubbleText = isVi ? `Sắp xếp / copy tệp...` : `Copying / organizing files...`;
      } else if (
        [
          "run_cmd",
          "run_command",
          "run_script",
          "bg_start",
          "mcp_call",
          "mcp_call_batch",
          "mcp_list",
          "mcp_health",
          "spawn_worker",
          "run_workflow",
          "process_list",
          "process_inspect",
          "system_info",
          "port_list",
          "net_connections",
          "query_data",
          "list_skills",
          "read_skill",
          "save_memory",
          "update_plan",
          "render_widget",
        ].includes(t) ||
        t.startsWith("debug_")
      ) {
        nextZone = "panel";
        if (hasBugOrErrSignal) {
          this._hadRecentError = true;
          isHighPriorityFinding = true;
          nextState = this._pickVariedWorkState("debugging", ["debugging", "expr_shocked", "error"]);
          bubbleText = isVi ? `Phát hiện lỗi khi chạy: ${lbl}` : `Spotted error in: ${lbl}`;
        } else if (hasCleanPassSignal) {
          isHighPriorityFinding = true;
          nextState = this._hadRecentError ? "interact_highfive" : this._pickVariedWorkState("testing", ["testing", "expr_proud", "expr_proud_smug"]);
          this._hadRecentError = false;
          bubbleText = isVi ? `Pass xanh! (${lbl})` : `Checks passed! (${lbl})`;
        } else if (/\b(test|pytest|jest|vitest|cargo\s+test|npm\s+test|qa_)\b/i.test(combined)) {
          nextState = this._pickVariedWorkState("testing", ["testing", "analyzing", "review_1"]);
          bubbleText = isVi ? `Chạy kiểm thử: ${lbl}` : `Running tests: ${lbl}`;
        } else if (t.startsWith("debug_") || /\b(debug|gdb|lldb|frida|objdump|strings|disasm|trace|inspect|dump)\b/i.test(combined)) {
          nextState = this._pickVariedWorkState("debugging", ["debugging", "analyzing", "search_2", "thinking_2"]);
          bubbleText = isVi ? `Soi & gỡ lỗi: ${lbl}` : `Debugging: ${lbl}`;
        } else if (t === "run_script" || /\b(python|node|powershell|pwsh|script)\b/i.test(combined)) {
          nextState = this._pickVariedWorkState("scripting", ["scripting", "analyzing", "debugging", "coding_2", "thinking_2", "idle_music"]);
          bubbleText = isVi ? `Đang chạy script: ${lbl}` : `Running script: ${lbl}`;
        } else if (["process_list", "process_inspect", "system_info", "port_list", "net_connections", "query_data", "list_skills", "read_skill"].includes(t)) {
          nextState = this._pickVariedWorkState("analyzing", ["analyzing", "search_2", "idle_read"]);
          bubbleText = isVi ? `Phân tích: ${lbl}` : `Inspecting: ${lbl}`;
        } else {
          nextState = this._pickVariedWorkState("building", ["building", "scripting", "testing", "coding_2"]);
          bubbleText = isVi ? `Đang chạy: ${lbl}` : `Running: ${lbl}`;
        }
      } else {
        bubbleText = isVi ? `Thực thi: ${lbl}` : `Ran: ${lbl}`;
      }

      const throttledZone = this._throttleBusyZone(nextZone, now, isHighPriorityFinding || nextState === "deploying");
      const withinMinDwell = !isHighPriorityFinding && now - (this._lastWorkBubbleAt || 0) < 950 && this._coalescedBatchCount < 2;
      if (!withinMinDwell) this._lastWorkBubbleAt = now;
      this.updateCompanionState({ state: nextState, zone: throttledZone, focus: bubbleText });
      this._pushReefyUpdate({
        state: nextState,
        zone: throttledZone,
        targetFile: targetMeta.basename || undefined,
        targetLine: targetMeta.lineStart || undefined,
        ...(llmHoldActive || withinMinDwell ? {} : { bubble: bubbleText, bubbleMs: 3600 }),
      });
    }
  }

  onDidChangeCompanionState(listener) {
    if (typeof listener !== "function") return { dispose() {} };
    this._companionListeners.add(listener);
    return { dispose: () => this._companionListeners.delete(listener) };
  }

  updateCompanionState(patch, broadcast = false) {
    if (!patch || typeof patch !== "object") return this.companionState;
    this.companionState = {
      ...this.companionState,
      ...patch,
      updatedAt: Date.now(),
    };
    for (const fn of this._companionListeners) {
      try { fn(this.companionState); } catch {}
    }
    if (broadcast) {
      this.postAll({
        type: "companionZoneChanged",
        zone: this.companionState.zone,
        placement: this.companionState.placement,
        anchor: this.companionState.anchor || null,
        state: this.companionState.state,
      });
    }
    return this.companionState;
  }

  async roamCompanion(zone, anchor = null, opts = {}) {
    const cleanZone = ["chat", "editor", "explorer"].includes(String(zone || "").toLowerCase())
      ? String(zone).toLowerCase()
      : "chat";
    let resolvedAnchor = anchor;
    if (cleanZone === "editor" && !resolvedAnchor) {
      const ed = vscode.window && vscode.window.activeTextEditor;
      if (ed && ed.document) {
        const ws = getWorkspaceRoot();
        const fp = ed.document.fileName || "";
        const rel = fp && isPathInsideRoot(fp, ws) ? path.relative(ws, fp).replace(/\\/g, "/") : path.basename(fp);
        resolvedAnchor = {
          file: rel,
          lineStart: ed.selection ? ed.selection.start.line + 1 : 1,
          lineEnd: ed.selection ? ed.selection.end.line + 1 : 1,
        };
      }
    }
    this.updateCompanionState({ zone: cleanZone, anchor: resolvedAnchor || null }, true);
    if (opts && opts.revealPane) {
      try {
        if (cleanZone === "explorer") {
          await vscode.commands.executeCommand("workbench.view.explorer");
        } else if (cleanZone === "editor") {
          await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
        } else {
          await vscode.commands.executeCommand("reef.workbenchView.focus");
        }
      } catch {}
    }
    return this.companionState;
  }

  openSettingsPanel(section = "general") {
    if (this.settingsPanel) {
      try {
        const w = this.settingsPanel.webview;
        if (w && this.views.has(w)) {
          this.settingsPanel.reveal(vscode.ViewColumn.One);
          this.safePost(w, { type: "navigateSection", section });
          this.refreshStatus(w).catch(() => {});
          return this.settingsPanel;
        }
      } catch {
        // Panel was already disposed before onDidDispose ran — fall through to recreate cleanly
      }
      this.settingsPanel = null;
    }
    const panel = vscode.window.createWebviewPanel(
      "reef.settingsPanel",
      `${brand.BRAND.name} Settings`,
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [this.context.extensionUri],
      }
    );
    if (vscode.Uri && typeof vscode.Uri.joinPath === "function" && this.context.extensionUri) {
      panel.iconPath = {
        light: vscode.Uri.joinPath(this.context.extensionUri, "media", "settings-gear-light.svg"),
        dark: vscode.Uri.joinPath(this.context.extensionUri, "media", "settings-gear-dark.svg"),
      };
    }
    const panelWebview = panel.webview;
    this.settingsPanel = panel;
    this.views.add(panelWebview);
    panelWebview.html = settingsPanel.buildSettingsPanelHtml(
      panelWebview,
      this.context.extensionUri,
      section,
      this._buildUiBootstrap()
    );
    const msgDisp = panelWebview.onDidReceiveMessage(async (msg) => {
      if (!this.views.has(panelWebview)) return;
      await this.handleMessage(panelWebview, msg);
    });
    panel.onDidDispose(() => {
      this.views.delete(panelWebview);
      if (this.settingsPanel === panel) this.settingsPanel = null;
      try {
        if (msgDisp && typeof msgDisp.dispose === "function") msgDisp.dispose();
      } catch {}
    });
    return panel;
  }

  attachWebview(webview) {
    webview.options = {
      enableScripts: true,
      localResourceRoots: [this.context.extensionUri],
    };
    webview.html = buildWorkbenchHtml(webview, this.context.extensionUri, this._buildUiBootstrap());
    this.views.add(webview);
    this.primaryChatWebview = webview;
    webview.onDidReceiveMessage(async (msg) => {
      if (!this.views.has(webview)) return;
      await this.handleMessage(webview, msg);
    });
    this.ensureTelemetryPoller();
  }

  _sendDriverAction(action, payload, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const w = this.primaryChatWebview;
      if (!w || !this.views.has(w)) {
        return reject(new Error("Primary Reef chat webview is not mounted yet"));
      }
      const requestId = `drv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const timer = setTimeout(() => {
        this._driverPending.delete(requestId);
        reject(new Error(`Timeout waiting for webview driverAction '${action}'`));
      }, timeoutMs);
      this._driverPending.set(requestId, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.safePost(w, { type: "driverAction", requestId, action, payload: payload || {} });
    });
  }

  _captureLiveWindowScreenshot(outPath) {
    return new Promise((resolve) => {
      const absOut = path.resolve(String(outPath || path.join(resolveConfigRoot(), "agent-workspace", "reef_ui_live.png")));
      try { fs.mkdirSync(path.dirname(absOut), { recursive: true }); } catch {}
      const psScript = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public struct RRect { public int Left; public int Top; public int Right; public int Bottom; }
public static class WinCap {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RRect rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
[void][WinCap]::SetProcessDPIAware()
$p = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -match 'Reef' -and $_.ProcessName -match '^(Reef|VSCodium|Code)$' } | Sort-Object StartTime -Descending | Select-Object -First 1
if (-not $p) { Write-Output "NO_WINDOW"; exit 2 }
$h = $p.MainWindowHandle
if ([WinCap]::IsIconic($h)) { [void][WinCap]::ShowWindow($h, 9); Start-Sleep -Milliseconds 150 }
$r = New-Object RRect
[void][WinCap]::GetWindowRect($h, [ref]$r)
$w = [Math]::Max(1, $r.Right - $r.Left)
$ht = [Math]::Max(1, $r.Bottom - $r.Top)
$bmp = New-Object System.Drawing.Bitmap($w, $ht)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
$ok = [WinCap]::PrintWindow($h, $hdc, 2)
$g.ReleaseHdc($hdc)
if (-not $ok) {
  $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size)
}
$g.Dispose()
$bmp.Save("${absOut.replace(/\\/g, "\\\\")}", [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output ("OK:" + $w + "x" + $ht)
`;
      cp.execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", psScript],
        { windowsHide: true, timeout: 15000 },
        (err, stdout, stderr) => {
          if (err || !fs.existsSync(absOut)) {
            resolve({ ok: false, path: absOut, error: String((err && err.message) || stderr || stdout || "capture failed") });
          } else {
            resolve({ ok: true, path: absOut, info: String(stdout || "").trim() });
          }
        }
      );
    });
  }

  startUiDriverBridgeIfEnabled() {
    const rawPort = String(process.env.REEF_UI_DRIVER_PORT || "").trim();
    if (!rawPort) return;
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return;
    if (this._uiDriverServer) return;

    const readJsonBody = (req) =>
      new Promise((resolve) => {
        let data = "";
        req.on("data", (c) => { data += c.toString("utf8"); });
        req.on("end", () => {
          if (!data.trim()) return resolve({});
          try { resolve(JSON.parse(data)); } catch { resolve({}); }
        });
        req.on("error", () => resolve({}));
      });

    const sendJson = (res, code, obj) => {
      try {
        const body = JSON.stringify(obj);
        res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
        res.end(body);
      } catch {}
    };

    const server = http.createServer(async (req, res) => {
      try {
        const u = new URL(req.url || "/", `http://127.0.0.1:${port}`);
        const pathname = u.pathname;
        if (req.method === "GET" && pathname === "/ui/health") {
          return sendJson(res, 200, {
            ok: true,
            webviewReady: !!this.webviewReady && !!this.primaryChatWebview && this.views.has(this.primaryChatWebview),
            activeRun: this._latestDriverRun ? { runId: this._latestDriverRun.runId, done: this._latestDriverRun.done, eventCount: this._latestDriverRun.events.length } : null,
            pipePath: getPipePath(),
            pid: process.pid,
          });
        }
        if (req.method === "POST" && pathname === "/ui/new-chat") {
          const body = await readJsonBody(req);
          const out = await this._sendDriverAction("newChat", body, 15000);
          return sendJson(res, 200, out);
        }
        if (req.method === "POST" && pathname === "/ui/send-prompt") {
          const body = await readJsonBody(req);
          const runId = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
          const runState = {
            runId,
            sessionId: body.sessionId || "",
            startedAt: Date.now(),
            done: false,
            ok: false,
            result: null,
            error: null,
            events: [],
            waiters: [],
          };
          this._driverRuns.set(runId, runState);
          this._latestDriverRun = runState;

          const trig = await this._sendDriverAction("sendPrompt", body, 15000);
          if (trig && trig.sessionId) runState.sessionId = trig.sessionId;
          if (body.asyncMode) {
            return sendJson(res, 200, { ok: true, started: true, runId, sessionId: runState.sessionId });
          }

          const waitTimeout = Math.max(10000, Number(body.timeoutMs || 480000));
          const finished = await new Promise((resolve) => {
            if (runState.done) return resolve(runState);
            const t = setTimeout(() => {
              resolve({
                ...runState,
                done: true,
                ok: false,
                error: `UI driver timeout after ${waitTimeout}ms`,
                events: Array.isArray(runState.events) ? runState.events.slice() : [],
              });
            }, waitTimeout);
            runState.waiters.push((st) => {
              clearTimeout(t);
              resolve(st);
            });
          });
          let domAudit = null;
          try {
            const da = await this._sendDriverAction("domAudit", {}, 8000);
            domAudit = da && da.audit ? da.audit : null;
          } catch {}
          return sendJson(res, 200, {
            ok: !!finished.ok,
            runId,
            sessionId: finished.sessionId,
            elapsedMs: Date.now() - runState.startedAt,
            result: finished.result,
            error: finished.error,
            events: finished.events,
            domAudit,
          });
        }
        if (req.method === "GET" && pathname === "/ui/run-status") {
          const rid = u.searchParams.get("runId") || (this._latestDriverRun && this._latestDriverRun.runId);
          const st = rid ? this._driverRuns.get(rid) : null;
          if (!st) return sendJson(res, 404, { ok: false, error: "runId not found" });
          return sendJson(res, 200, {
            ok: true,
            runId: st.runId,
            sessionId: st.sessionId,
            done: st.done,
            succeeded: st.ok,
            eventCount: st.events.length,
            events: st.events,
            error: st.error,
            result: st.done ? st.result : null,
          });
        }
        if (req.method === "GET" && pathname === "/ui/wait-run") {
          const rid = u.searchParams.get("runId") || (this._latestDriverRun && this._latestDriverRun.runId);
          const st = rid ? this._driverRuns.get(rid) : null;
          if (!st) return sendJson(res, 404, { ok: false, error: "runId not found" });
          const waitMs = Math.max(5000, Number(u.searchParams.get("timeoutMs") || 180000));
          const finished = await new Promise((resolve) => {
            if (st.done) return resolve(st);
            const t = setTimeout(
              () =>
                resolve({
                  ...st,
                  done: true,
                  ok: false,
                  error: "wait-run timeout",
                  events: Array.isArray(st.events) ? st.events.slice() : [],
                }),
              waitMs
            );
            st.waiters.push((s) => { clearTimeout(t); resolve(s); });
          });
          let domAudit = null;
          try {
            const da = await this._sendDriverAction("domAudit", {}, 8000);
            domAudit = da && da.audit ? da.audit : null;
          } catch {}
          return sendJson(res, 200, {
            ok: !!finished.ok,
            runId: st.runId,
            sessionId: finished.sessionId,
            elapsedMs: Date.now() - st.startedAt,
            result: finished.result,
            error: finished.error,
            events: finished.events,
            domAudit,
          });
        }
        if (req.method === "POST" && pathname === "/ui/stop") {
          const out = await this._sendDriverAction("stopRun", {}, 10000).catch((e) => ({ ok: false, error: String(e.message || e) }));
          if (this._latestDriverRun && this._latestDriverRun.sessionId) {
            callMcpPipe("cancel_job", { session_id: this._latestDriverRun.sessionId }, null, 5000, this._latestDriverRun.pipeName || undefined).catch(() => {});
          }
          return sendJson(res, 200, out);
        }
        if (req.method === "GET" && pathname === "/ui/dom-audit") {
          const out = await this._sendDriverAction("domAudit", {}, 10000);
          return sendJson(res, 200, out);
        }
        if (req.method === "GET" && pathname === "/ui/companion-state") {
          return sendJson(res, 200, {
            ok: true,
            companion: this.companionState,
            mascotConfig: this.mascotConfig,
            uiStyle: this.uiStyle,
            uiBg: this.uiBg,
            reefyStageConnected: !!(this.reefyBridge && this.reefyBridge.connectedCount > 0),
            reefyWsPort: this.reefyBridge ? this.reefyBridge.port : 0,
          });
        }
        if (req.method === "POST" && pathname === "/ui/apply-theme") {
          const body = await readJsonBody(req);
          await this.applyThemeAndIcons(
            body.themeId || this.currentTheme.id || "obsidian",
            body.customAccent !== undefined ? body.customAccent : this.currentTheme.customAccent || "",
            body.customBg !== undefined ? body.customBg : this.uiBg,
            body.uiStyle !== undefined ? body.uiStyle : this.uiStyle
          );
          return sendJson(res, 200, {
            ok: true,
            theme: this.currentTheme.id,
            bg: this.currentTheme.bg,
            uiStyle: this.uiStyle,
          });
        }
        if (req.method === "POST" && pathname === "/ui/mascot-config") {
          const body = await readJsonBody(req);
          const cfg = await this.updateMascotConfig(body.patch || body || {});
          return sendJson(res, 200, { ok: true, mascotConfig: cfg });
        }
        if (req.method === "POST" && pathname === "/ui/reefy-roam") {
          const body = await readJsonBody(req);
          const zone = String(body.zone || "chat");
          const stateName = String(body.state || "idle_stand");
          this.updateCompanionState({ zone, state: stateName });
          if (this.reefyBridge && this.reefyBridge.connectedCount > 0) {
            this.reefyBridge.broadcast({
              type: "roam",
              zone,
              state: stateName,
              force: true,
              bubble: body.bubble || "",
              bubbleMs: Number(body.bubbleMs || 3800),
            });
          }
          return sendJson(res, 200, { ok: true, zone, state: stateName });
        }
        if (req.method === "POST" && pathname === "/ui/mascot-action") {
          const body = await readJsonBody(req);
          if (body.offline !== undefined) {
            this._reefyOffline = !!body.offline;
            this.updateCompanionState({ state: this._reefyOffline ? "dead" : body.state || "expr_happy" });
            this._pushReefyUpdate({
              offline: this._reefyOffline,
              state: this._reefyOffline ? "dead" : body.state || "expr_happy",
              bubble: body.bubble || (this._reefyOffline ? "Ối... mất kết nối mạng/model rồi!" : "Kết nối lại được rồi!"),
              bubbleMs: Number(body.bubbleMs || 5000),
            });
            return sendJson(res, 200, { ok: true, offline: this._reefyOffline, companion: this.companionState });
          }
          this._relayHarnessEventToReefy({
            event: "mascot_action",
            state: body.state || undefined,
            zone: body.zone || undefined,
            bubble: body.bubble || undefined,
          });
          return sendJson(res, 200, { ok: true, companion: this.companionState });
        }
        if (req.method === "POST" && pathname === "/ui/open-settings") {
          const body = await readJsonBody(req);
          this.openSettingsPanel(body.section || "reefy");
          return sendJson(res, 200, { ok: true, section: body.section || "reefy" });
        }
        if (req.method === "POST" && pathname === "/ui/screenshot") {
          const body = await readJsonBody(req);
          const cap = await this._captureLiveWindowScreenshot(body.outPath);
          return sendJson(res, cap.ok ? 200 : 500, cap);
        }
        return sendJson(res, 404, { ok: false, error: `Unknown UI driver route: ${req.method} ${pathname}` });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: String((err && err.message) || err) });
      }
    });

    server.on("error", () => {});
    server.listen(port, "127.0.0.1", () => {});
    this._uiDriverServer = server;
  }

  ensureEventStreamListener() {
    if (this._eventSock || this._eventDisposed) return;
    let sock;
    try {
      sock = net.createConnection(getPipePath());
    } catch {
      return;
    }
    this._eventSock = sock;
    let buf = "";
    sock.on("connect", () => {
      try {
        sock.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { clientInfo: { name: "reef-ide-events", workspace: getWorkspaceRoot() } },
          }) + "\n"
        );
      } catch {}
    });
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.method === "notifications/reef/event" && msg.params && msg.params.data) {
            const ev = msg.params.data;
            if (ev.event === "schedule_triggered") {
              this.postAll({ type: "reefEvent", data: ev });
              try {
                if (this.notifyOnComplete !== false) {
                  this._sendOsDesktopNotification({
                    title: `${brand.BRAND.name} · Scheduled Task`,
                    body: String(ev.name || ev.schedule_id || "Scheduled task triggered"),
                    kind: "done",
                    silent: this.notifySound === false,
                  });
                }
              } catch {}
            }
          }
        } catch {}
      }
    });
    const cleanup = () => {
      if (this._eventSock === sock) this._eventSock = null;
      if (!this._eventDisposed && this.views.size > 0) {
        setTimeout(() => this.ensureEventStreamListener(), 5000);
      }
    };
    sock.on("error", cleanup);
    sock.on("close", cleanup);
  }

  ensureTelemetryPoller() {
    if (this.telemetryTimer) return;
    this.telemetryTimer = setInterval(async () => {
      if (this.views.size === 0) return;
      if (vscode.window && vscode.window.state && vscode.window.state.focused === false) return;
      await this.broadcastTelemetry(10);
    }, TELEMETRY_POLL_MS);
  }

  dispose() {
    if (this._uiDriverServer) {
      try { this._uiDriverServer.close(); } catch {}
      this._uiDriverServer = null;
    }
    if (this.reefyBridge) {
      this.reefyBridge.dispose();
    }
    if (this._reefyCelebrateTimer) {
      clearTimeout(this._reefyCelebrateTimer);
      this._reefyCelebrateTimer = null;
    }
    if (this._reefyReadDecoTimer) {
      clearTimeout(this._reefyReadDecoTimer);
      this._reefyReadDecoTimer = null;
    }
    if (this._reefyReadDeco) {
      try { this._reefyReadDeco.dispose(); } catch {}
      this._reefyReadDeco = null;
    }
    if (this.telemetryTimer) {
      clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
    if (this.reviewController) {
      this.reviewController.dispose();
    }
    this.views.clear();
    this.primaryChatWebview = null;
    this.webviewReady = false;
    this.settingsPanel = null;
  }

  postAll(payload) {
    for (const w of Array.from(this.views)) {
      this.safePost(w, payload);
    }
  }

  async broadcastTelemetry(logsLimit = 10, targetWebview = null) {
    const isVi = this._resolveReefyLang() === "vi";
    try {
      if (targetWebview && !this.views.has(targetWebview)) return true;
      const tel = await callMcpPipe("gateway_telemetry", { logs_limit: logsLimit }, null, 12000);
      const telErr = tel && (tel.error || (tel.supported && !tel.account && tel.fetch_error));
      if (telErr && this._isConnectivityError(telErr)) {
        // Only treat repeated hard network/gateway loss (>=3 consecutive polls) as offline — never collapse on a single telemetry blip!
        const isHardNet = /enotfound|ehostunreach|enetunreach|econnrefused|error sending request|dns|offline|unreachable/i.test(String(telErr));
        if (isHardNet) {
          this._telemetryFailStreak = (this._telemetryFailStreak || 0) + 1;
        }
        if (isHardNet && this._telemetryFailStreak >= 3 && !this._reefyOffline) {
          this._reefyOffline = true;
          const msg = isVi
            ? "Ối... mất kết nối mạng / gateway rồi!"
            : "Oops... lost network/gateway connection!";
          this.updateCompanionState({ state: "dead", focus: msg });
          this._pushReefyUpdate({ offline: true, state: "dead", bubble: msg, bubbleMs: 4800 });
          this.postAll({ type: "reefyConnectivity", offline: true, reason: String(telErr) });
        }
        return false;
      }
      this._telemetryFailStreak = 0;
      if (this._reefyOffline && tel && (tel.account || tel.supported === false || !tel.error)) {
        this._reefyOffline = false;
        const okMsg = isVi ? "Có kết nối lại rồi nè!" : "Back online!";
        this.updateCompanionState({ state: "expr_happy", focus: okMsg });
        this._pushReefyUpdate({ offline: false, state: "expr_happy", bubble: okMsg, bubbleMs: 2600 });
        this.postAll({ type: "reefyConnectivity", offline: false });
      }
      const payload = { type: "gatewayTelemetry", telemetry: tel, refreshedAt: Date.now() };
      if (targetWebview) this.safePost(targetWebview, payload);
      else this.postAll(payload);
      return true;
    } catch (err) {
      const em = String((err && err.message) || err || "");
      const isHardPipe = /ENOENT|EPIPE|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH/i.test(em);
      if (isHardPipe) {
        this._telemetryFailStreak = (this._telemetryFailStreak || 0) + 1;
        if (this._telemetryFailStreak >= 3 && !this._reefyOffline) {
          this._reefyOffline = true;
          const msg = isVi
            ? "Mất kết nối rồi... (nháy đúp để thử lại)"
            : "Connection lost... (double-click to retry)";
          this.updateCompanionState({ state: "dead", focus: msg });
          this._pushReefyUpdate({ offline: true, state: "dead", bubble: msg, bubbleMs: 4800 });
          this.postAll({ type: "reefyConnectivity", offline: true });
        }
      }
      return false;
    }
  }

  _playNativeWindowsNotifySound(kind = "done") {
    if (process.platform !== "win32") return;
    try {
      const soundName = kind === "ask" ? "Exclamation" : "Asterisk";
      cp.spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-WindowStyle",
          "Hidden",
          "-Command",
          `[System.Media.SystemSounds]::${soundName}.Play(); Start-Sleep -Milliseconds 350`,
        ],
        { windowsHide: true, stdio: "ignore", detached: true }
      ).unref();
    } catch {}
  }

  _sendFallbackWindowsToast(title, body, silent = false) {
    if (process.platform !== "win32") return;
    try {
      const b64Title = Buffer.from(String(title || "Reef"), "utf8").toString("base64");
      const b64Body = Buffer.from(String(body || ""), "utf8").toString("base64");
      const audioTag = silent ? `<audio silent="true"/>` : "";
      const ps = [
        `$t=[System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64Title}'))`,
        `$b=[System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64Body}'))`,
        `$escT=[System.Security.SecurityElement]::Escape($t)`,
        `$escB=[System.Security.SecurityElement]::Escape($b)`,
        `[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null`,
        `[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null`,
        `$xml = New-Object Windows.Data.Xml.Dom.XmlDocument`,
        `$xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$escT</text><text>$escB</text></binding></visual>${audioTag}</toast>")`,
        `$toast = New-Object Windows.UI.Notifications.ToastNotification $xml`,
        `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Reef.IDE').Show($toast)`,
      ].join("; ");
      cp.spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
        { windowsHide: true, stdio: "ignore", detached: true }
      ).unref();
    } catch {}
  }

  _sendOsDesktopNotification({ title, body, kind = "done", silent = false }) {
    const wsName = isEmptyWorkspaceWindow() ? "" : path.basename(getWorkspaceRoot());
    const cfgRoot = resolveConfigRoot();
    const hookFile = path.join(cfgRoot, "ide-runtime", "resources", "app", "out", "reef-icon-hook.mjs");
    const dataDir = path.join(cfgRoot, "ide-runtime", "data");
    const notifySignal = path.join(dataDir, "reef-notify-signal.json");
    const payload = {
      id: `ntf_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      title: String(title || brand.BRAND.name).slice(0, 120),
      body: String(body || "").slice(0, 240),
      kind: String(kind || "done"),
      silent: !!silent,
      workspaceName: wsName,
      ts: Date.now(),
    };
    const hookInstalled = fs.existsSync(hookFile) || (this.reefyBridge && this.reefyBridge.connectedCount > 0);
    if (hookInstalled) {
      try {
        fs.mkdirSync(dataDir, { recursive: true });
        const tmp = `${notifySignal}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(payload), "utf8");
        try {
          fs.renameSync(tmp, notifySignal);
        } catch {
          fs.writeFileSync(notifySignal, JSON.stringify(payload), "utf8");
          try { fs.unlinkSync(tmp); } catch {}
        }
        return true;
      } catch {}
    }
    this._sendFallbackWindowsToast(payload.title, payload.body, payload.silent);
    return true;
  }

  _notifyTaskComplete(kind = "done", detail = "") {
    if (process.env.REEF_UI_DRIVER_PORT) return;
    const wantNotify = this.notifyOnComplete !== false;
    const wantSound = this.notifySound !== false;
    if (!wantNotify && !wantSound) return;

    const isVi = this._resolveReefyLang() === "vi";
    const wsName = isEmptyWorkspaceWindow() ? "" : path.basename(getWorkspaceRoot());

    if (wantNotify) {
      // Genuine OS Desktop Notification (Windows Action Center toast — NEVER spam in-IDE toast bar!)
      const title =
        kind === "ask"
          ? isVi
            ? `${brand.BRAND.name} · Cần bạn xác nhận`
            : `${brand.BRAND.name} · Input needed`
          : wsName
          ? `${brand.BRAND.name} · ${wsName}`
          : brand.BRAND.name;
      const body =
        kind === "ask"
          ? detail
            ? String(detail)
            : isVi
            ? "Agent đang chờ câu trả lời của bạn để tiếp tục."
            : "Agent is waiting for your reply to continue."
          : detail
          ? String(detail)
          : isVi
          ? "Đã hoàn thành công việc."
          : "Task completed.";
      this._sendOsDesktopNotification({
        title,
        body,
        kind,
        silent: !wantSound,
      });
      return;
    }

    // If desktop banner is disabled but completion sound is still enabled, play chime only
    if (wantSound) {
      const focused = !(vscode.window && vscode.window.state && vscode.window.state.focused === false);
      if (focused && this.primaryChatWebview && this.views.has(this.primaryChatWebview)) {
        this.safePost(this.primaryChatWebview, { type: "playNotifySound", kind });
      } else {
        this._playNativeWindowsNotifySound(kind);
      }
    }
  }

  async refreshStatus(targetWebview) {
    if (targetWebview && !this.views.has(targetWebview)) return;
    const st = await ensureDaemonRunning();
    this._reefyOffline = !st.online;
    if (st.caps) {
      this._telemetryFailStreak = 0;
      this.notifyOnComplete = st.caps.notify_on_complete !== false;
      this.notifySound = st.caps.notify_sound !== false;
      this.uiBg = String(st.caps.ui_bg || "");
      this.uiStyle = st.caps.ui_style === "pixel" ? "pixel" : "standard";
      if (st.caps.ui_theme) {
        this.currentTheme = brand.resolveTheme(
          st.caps.ui_theme,
          st.caps.ui_accent || "",
          this.uiBg,
          this.uiStyle
        );
        // Ensure IDE shell colors (workbench.colorTheme + colorCustomizations) stay 100% locked
        // in sync with Chat webview colors on startup & upgrade — zero color split between panes!
        this.syncWorkbenchColorsIfDrifted(this.currentTheme).catch(() => {});
      }
      this.mascotConfig = {
        mascot_enabled: st.caps.mascot_enabled !== false,
        mascot_roaming: st.caps.mascot_roaming !== false,
        mascot_speech_bubbles: st.caps.mascot_speech_bubbles !== false,
        mascot_skin: st.caps.mascot_skin || "techwear",
        mascot_hair: st.caps.mascot_hair || "long_wave",
        mascot_cosmetics: Array.isArray(st.caps.mascot_cosmetics) ? st.caps.mascot_cosmetics : [],
        mascot_scale: Number(st.caps.mascot_scale) || 1,
        mascot_lang: st.caps.mascot_lang || "auto",
        mascot_sync_theme: st.caps.mascot_sync_theme !== false,
        mascot_part_colors:
          st.caps.mascot_part_colors && typeof st.caps.mascot_part_colors === "object"
            ? st.caps.mascot_part_colors
            : {},
      };
      this.cachedCaps = { ...st.caps };
      this._persistCachedCaps();
    }
    if (st.caps && this.fimController) {
      this.fimController.setConfig({
        enabled: !!st.caps.fim_enabled,
        model: st.caps.fim_model || "",
        warnThreshold: Number(st.caps.fim_warn_threshold_tokens || 200000),
      });
    }
    this._pushReefyUpdate({ offline: this._reefyOffline });
    const emptyWin = isEmptyWorkspaceWindow();
    const currentWsPath = emptyWin ? "" : getWorkspaceRoot();
    const payload = {
      type: "status",
      online: st.online,
      caps: st.caps,
      workspacePath: currentWsPath,
      workspaceName: currentWsPath ? path.basename(currentWsPath) : "",
      isEmptyWindow: emptyWin,
      nativeOverlayActive: !!(this.reefyBridge && this.reefyBridge.connectedCount > 0),
    };
    if (targetWebview) this.safePost(targetWebview, payload);
    else this.postAll(payload);
  }

  async syncWorkbenchColorsIfDrifted(resolved) {
    if (!resolved || this._syncingWbColors) return;
    this._syncingWbColors = true;
    try {
      const wbCfg = vscode.workspace.getConfiguration("workbench");
      if (!wbCfg || typeof wbCfg.get !== "function" || typeof wbCfg.update !== "function") return;
      const curTheme = String(wbCfg.get("colorTheme") || "");
      const curCustom = wbCfg.get("colorCustomizations") || {};
      const expected = brand.buildVscodeColorCustomizations(resolved);
      const drifted =
        curTheme !== resolved.vscodeTheme ||
        curCustom["editor.background"] !== expected["editor.background"] ||
        curCustom["sideBar.background"] !== expected["sideBar.background"] ||
        curCustom["activityBar.activeBorder"] !== expected["activityBar.activeBorder"];
      if (drifted) {
        await Promise.all([
          wbCfg.update("colorTheme", resolved.vscodeTheme, vscode.ConfigurationTarget.Global),
          wbCfg.update("colorCustomizations", expected, vscode.ConfigurationTarget.Global),
        ]);
      }
      if (this.reefyBridge && this.reefyBridge.connectedCount > 0) {
        this.reefyBridge.broadcast({
          type: "themeUpdate",
          uiStyle: resolved.uiStyle || "standard",
          themeKind: resolved.kind,
          accentHex: resolved.accent,
          config: { ...this.mascotConfig },
        });
      }
    } catch {} finally {
      this._syncingWbColors = false;
    }
  }

  async applyThemeAndIcons(themeId, customAccent, customBg, uiStyle) {
    const nextBg = customBg !== undefined ? String(customBg || "") : this.uiBg || "";
    const nextStyle =
      uiStyle !== undefined
        ? String(uiStyle).toLowerCase() === "pixel"
          ? "pixel"
          : "standard"
        : this.uiStyle || "standard";
    this.uiBg = nextBg;
    this.uiStyle = nextStyle;
    const resolved = brand.resolveTheme(themeId, customAccent, nextBg, nextStyle);
    this.currentTheme = resolved;
    if (this.cachedCaps) {
      this.cachedCaps = {
        ...this.cachedCaps,
        ui_theme: resolved.id,
        ui_accent: resolved.customAccent || "",
        ui_bg: resolved.customBg || "",
        ui_style: resolved.uiStyle || "standard",
      };
      this._persistCachedCaps();
    }

    // 1. Regenerate BOTH internal (icon.svg, titlebar code-icon.svg) AND external (.ico, shortcut, live WM_SETICON taskbar icon) immediately (~75ms)!
    const repoRoot = resolveConfigRoot();
    const extDir = this.context && this.context.extensionUri ? this.context.extensionUri.fsPath : "";
    const iconRes = iconEngine.syncAllAppIcons({
      repoRoot,
      extensionDir: extDir,
      themeId: resolved.id,
      customAccent: resolved.customAccent || "",
      updateLiveWindow: true,
    });

    // 2. Broadcast live theme + custom bg + pixel style update to all open webviews & native workbench stage immediately!
    this.updateCompanionState({
      themeId: resolved.id,
      accentHex: resolved.accent,
    });
    if (this.reefyBridge && this.reefyBridge.connectedCount > 0) {
      this.reefyBridge.broadcast({
        type: "themeUpdate",
        uiStyle: resolved.uiStyle,
        themeKind: resolved.kind,
        accentHex: resolved.accent,
        config: { ...this.mascotConfig },
      });
    }
    this.postAll({
      type: "themeApplied",
      themeId: resolved.id,
      customAccent: resolved.customAccent || "",
      customBg: resolved.customBg || "",
      uiStyle: resolved.uiStyle || "standard",
      writtenIcons: (iconRes.written || []).length,
    });

    // 3. Update VS Code / VSCodium workbench theme & colorCustomizations live!
    try {
      const wbCfg = vscode.workspace.getConfiguration("workbench");
      await Promise.all([
        wbCfg.update("colorTheme", resolved.vscodeTheme, vscode.ConfigurationTarget.Global),
        wbCfg.update(
          "colorCustomizations",
          brand.buildVscodeColorCustomizations(resolved),
          vscode.ConfigurationTarget.Global
        ),
      ]);
    } catch {}

    // 4. Persist theme/bg/style choice to config/system.toml via daemon MCP & finish Desktop shortcut + Taskbar icon sync
    try {
      await Promise.all([
        callMcpPipe("set_runtime_config", {
          ui_theme: resolved.id,
          ui_accent: resolved.customAccent || "",
          ui_bg: resolved.customBg || "",
          ui_style: resolved.uiStyle || "standard",
        }).catch(() => {}),
        iconRes.desktopSyncPromise || Promise.resolve(),
      ]);
    } catch {}
  }

  async handleMessage(webview, msg) {
    const ws = getWorkspaceRoot();
    try {
      switch (msg.type) {
        case "ready":
          if (webview === this.primaryChatWebview) this.webviewReady = true;
          await this.refreshStatus(webview);
          await this.broadcastTelemetry(10, webview);
          // Load global cross-workspace chat history & auto-resume this workspace's most recent conversation!
          if (
            webview === this.primaryChatWebview &&
            !process.env.REEF_UI_DRIVER_PORT &&
            !this._autoResumedWebviews.has(webview)
          ) {
            this._autoResumedWebviews.add(webview);
            callMcpPipe("sessions_list", { workspace: ws, scope: "all" })
              .then(async (listRes) => {
                this.safePost(webview, {
                  type: "sessionsList",
                  sessions: (listRes && listRes.sessions) || [],
                  workspaceName: (listRes && listRes.workspace_name) || "",
                });
                const lastSid = listRes && listRes.last_workspace_session_id;
                if (lastSid) {
                  try {
                    const loaded = await callMcpPipe("session_load", {
                      workspace: ws,
                      session_id: lastSid,
                    });
                    if (loaded && Array.isArray(loaded.messages) && loaded.messages.length > 0) {
                      this.safePost(webview, {
                        type: "sessionLoaded",
                        session: loaded,
                        autoResumed: true,
                      });
                    }
                  } catch {}
                }
              })
              .catch(() => {});
          }
          callMcpPipe("skills_list", { workspace: ws })
            .then((skRes) => {
              this.safePost(webview, {
                type: "skillsList",
                skills: skRes.skills || [],
                workspaceSkillsDir: skRes.workspace_skills_dir || "",
                globalSkillsDir: skRes.global_skills_dir || skRes.skills_dir || "",
                counts: skRes.counts || {},
              });
            })
            .catch(() => {});
          this.ensureEventStreamListener();
          break;
        case "driverResult": {
          const pending = msg.requestId && this._driverPending.get(msg.requestId);
          if (pending) {
            this._driverPending.delete(msg.requestId);
            pending.resolve(msg);
          }
          break;
        }
        case "refreshTelemetry":
          await this.broadcastTelemetry(12, webview);
          break;
        case "refreshModels":
          await callMcpPipe("discover_models", {});
          await this.refreshStatus();
          await this.broadcastTelemetry(10);
          break;
        case "applyTheme":
          await this.applyThemeAndIcons(
            msg.themeId || "obsidian",
            msg.customAccent !== undefined ? msg.customAccent : "",
            msg.customBg !== undefined ? msg.customBg : "",
            msg.uiStyle !== undefined ? msg.uiStyle : "standard"
          );
          break;
        case "updateMascotConfig":
          await this.updateMascotConfig(msg.patch || msg.config || {});
          break;
        case "chatEmptyState": {
          this._chatEmpty = !!msg.isEmpty;
          if (msg.anchor && typeof msg.anchor === "object") {
            this._welcomeAnchor = msg.anchor;
          }
          if (this._chatEmpty && !this._reefyBusy) {
            this.updateCompanionState({ zone: "welcome" });
          }
          if (this.reefyBridge && this.reefyBridge.connectedCount > 0) {
            this.reefyBridge.broadcast({
              type: "chatStage",
              isEmpty: this._chatEmpty,
              anchor: this._welcomeAnchor,
            });
          }
          break;
        }
        case "uiObstructions": {
          this._webviewObstructions = Array.isArray(msg.rects) ? msg.rects : [];
          if (this.reefyBridge && this.reefyBridge.connectedCount > 0) {
            this.reefyBridge.broadcast({
              type: "obstructions",
              rects: this._webviewObstructions,
            });
          }
          break;
        }
        case "copyText":
          await vscode.env.clipboard.writeText(String(msg.text || ""));
          break;
        case "micStart": {
          try {
            await callMcpPipe("stt_mic_start", {}, null, 6000);
            this.safePost(webview, { type: "micState", recording: true });
          } catch (err) {
            this.safePost(webview, { type: "micError", error: String(err.message || err) });
          }
          break;
        }
        case "micStop": {
          try {
            const res = await callMcpPipe(
              "stt_mic_stop",
              { workspace: ws, language: msg.language || "auto" },
              null,
              60000
            );
            this.safePost(webview, {
              type: "micResult",
              text: res.text || "",
              language: res.language || "auto",
              elapsedMs: res.elapsed_ms || 0,
            });
          } catch (err) {
            this.safePost(webview, { type: "micError", error: String(err.message || err) });
          }
          break;
        }
        case "queryWorkspaceFiles": {
          const kind = String(msg.kind || "files").toLowerCase();
          const res = await callMcpPipe("workspace_files", {
            workspace: ws,
            kind,
            query: msg.query || "",
            limit: kind === "symbols" ? 25 : 40,
          });
          this.safePost(webview, {
            type: "workspaceFilesResult",
            kind,
            files: res.files || [],
            folders: res.folders || [],
            symbols: res.symbols || [],
          });
          break;
        }
        case "resolveSpecialMention": {
          const kind = String(msg.kind || "").toLowerCase();
          let ctxName = "";
          let ctxBody = "";
          if (kind === "git") {
            ctxName = "ctx_git_diff.txt";
            try {
              const stOut = cp.execFileSync("git", ["status", "--short"], { cwd: ws, encoding: "utf8", timeout: 4000, windowsHide: true });
              const diffStat = cp.execFileSync("git", ["diff", "--stat"], { cwd: ws, encoding: "utf8", timeout: 4000, windowsHide: true });
              const diffFull = cp.execFileSync("git", ["diff"], { cwd: ws, encoding: "utf8", timeout: 4000, windowsHide: true }).slice(0, 12000);
              ctxBody = `# Git Context\n\n## git status --short\n${stOut || "(clean)"}\n\n## git diff --stat\n${diffStat || "(no unstaged diff)"}\n\n## git diff (truncated <= 12KB)\n${diffFull}\n`;
            } catch (e) {
              ctxBody = `# Git Context\n(Unable to read git status: ${String((e && e.message) || e)})\n`;
            }
          } else if (kind === "problems") {
            ctxName = "ctx_problems.txt";
            const lines = ["# Workspace Diagnostics & Problems\n"];
            if (vscode.languages && typeof vscode.languages.getDiagnostics === "function") {
              const allDiags = vscode.languages.getDiagnostics() || [];
              for (const [uri, diags] of allDiags) {
                if (!diags || !diags.length) continue;
                const fp = uri && uri.fsPath ? uri.fsPath : String(uri || "");
                const rel = fp && isPathInsideRoot(fp, ws) ? path.relative(ws, fp).replace(/\\/g, "/") : fp;
                for (const d of diags.slice(0, 40)) {
                  const sev = d.severity === 0 ? "ERROR" : d.severity === 1 ? "WARN" : "INFO";
                  const ln = d.range && d.range.start ? d.range.start.line + 1 : 1;
                  lines.push(`- [${sev}] ${rel}:${ln} — ${d.message || ""}`);
                }
              }
            }
            if (lines.length === 1) lines.push("(0 active editor diagnostics)");
            ctxBody = lines.join("\n") + "\n";
          } else if (kind === "folder" && msg.target) {
            const relDir = String(msg.target).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
            const slug = relDir.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40) || "root";
            ctxName = `ctx_folder_${slug}.txt`;
            const res = await callMcpPipe("workspace_files", { workspace: ws, kind: "files", query: relDir + "/", limit: 150 });
            const list = (res.files || []).filter((f) => f === relDir || f.startsWith(relDir + "/"));
            ctxBody = `# Folder Tree: ${relDir}/\n(${list.length} file(s))\n\n` + list.map((f) => `- ${f}`).join("\n") + "\n";
          }
          if (ctxName && ctxBody) {
            const att = saveBytesIntoWorkspaceAttachments(ws, ctxName, Buffer.from(ctxBody, "utf8"));
            if (att) {
              this.safePost(webview, { type: "attachmentAdded", attachment: att });
            }
          }
          break;
        }
        case "listSessions": {
          const res = await callMcpPipe("sessions_list", { workspace: ws, scope: "all" });
          this.safePost(webview, {
            type: "sessionsList",
            sessions: res.sessions || [],
            workspaceName: res.workspace_name || "",
          });
          break;
        }
        case "loadSession": {
          // Cancel any in-flight run on another session before loading the selected conversation
          for (const [activeSid, handle] of Array.from(this._activeRuns.entries())) {
            if (activeSid && activeSid !== String(msg.sessionId || "")) {
              recordUxDiag("ext", "cancel_on_session_switch", { from: activeSid.slice(0, 16) });
              try { handle.abort(); } catch {}
              callMcpPipe("cancel_job", { session_id: activeSid }, null, 2500, handle.pipeName).catch(() => {});
            }
          }
          const res = await callMcpPipe("session_load", {
            workspace: ws,
            session_id: msg.sessionId,
          });
          this.safePost(webview, { type: "sessionLoaded", session: res });
          break;
        }
        case "deleteSession": {
          const delSid = String(msg.sessionId || "").trim();
          const activeHandle = delSid ? this._activeRuns.get(delSid) : null;
          if (activeHandle) {
            try { activeHandle.abort(); } catch {}
            callMcpPipe("cancel_job", { session_id: delSid }, null, 2500, activeHandle.pipeName).catch(() => {});
          }
          await callMcpPipe("session_delete", { workspace: ws, session_id: delSid });
          this.safePost(webview, { type: "sessionDeleted", sessionId: delSid });
          const res = await callMcpPipe("sessions_list", { workspace: ws, scope: "all" });
          this.safePost(webview, {
            type: "sessionsList",
            sessions: res.sessions || [],
            workspaceName: res.workspace_name || "",
          });
          break;
        }
        case "openWorkspaceFolder": {
          const targetDir = String(msg.path || "").trim();
          if (!targetDir || !fs.existsSync(targetDir)) {
            vscode.window.showWarningMessage(
              `${brand.BRAND.name}: Folder not found (${targetDir || "empty path"}). It may have been moved or deleted.`
            );
            break;
          }
          try {
            await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(targetDir), false);
          } catch (e) {
            vscode.window.showErrorMessage(`${brand.BRAND.name}: Unable to open folder: ${e.message || e}`);
          }
          break;
        }
        case "renameSession": {
          await callMcpPipe("session_rename", {
            workspace: ws,
            session_id: msg.sessionId,
            title: msg.title,
          });
          const res = await callMcpPipe("sessions_list", { workspace: ws, scope: "all" });
          this.safePost(webview, {
            type: "sessionsList",
            sessions: res.sessions || [],
            workspaceName: res.workspace_name || "",
          });
          break;
        }
        case "pinSession": {
          await callMcpPipe("session_pin", {
            workspace: ws,
            session_id: msg.sessionId,
            pinned: !!msg.pinned,
          });
          const res = await callMcpPipe("sessions_list", { workspace: ws, scope: "all" });
          this.safePost(webview, {
            type: "sessionsList",
            sessions: res.sessions || [],
            workspaceName: res.workspace_name || "",
          });
          break;
        }
        case "rewindSession": {
          if (Array.isArray(msg.revertBackupIds) && msg.revertBackupIds.length) {
            try {
              await callMcpPipe("rollback_changes", { workspace: ws, backup_ids: msg.revertBackupIds });
            } catch {}
          }
          await callMcpPipe("session_rewind", {
            workspace: ws,
            session_id: msg.sessionId,
            user_turn_index: Number(msg.userTurnIndex || 0),
          });
          this.safePost(webview, {
            type: "sessionRewound",
            sessionId: msg.sessionId,
            resendPrompt: msg.resendPrompt || "",
            resendPayload: msg.resendPayload || null,
          });
          break;
        }
        case "exportSessionMarkdown": {
          const res = await callMcpPipe("session_load", {
            workspace: ws,
            session_id: msg.sessionId,
          });
          const title = String(res.title || msg.sessionId || "conversation");
          const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "reef-chat";
          const mdLines = [`# ${title}`, "", `- Session ID: \`${msg.sessionId}\``, `- Model: \`${res.model || ""}\``, ""];
          for (const m of res.messages || []) {
            if (m.role === "user") {
              mdLines.push("## User", "", String(m.text || "").trim(), "");
            } else {
              const spoken =
                Array.isArray(m.segments) && m.segments.length
                  ? m.segments.filter((s) => s && s.kind === "speech" && s.text).map((s) => s.text).join("\n\n")
                  : String(m.text || "");
              mdLines.push("## Assistant", "", spoken.trim(), "");
            }
          }
          if (vscode.window && typeof vscode.window.showSaveDialog === "function") {
            const dest = await vscode.window.showSaveDialog({
              defaultUri: vscode.Uri.file(path.join(ws, `${slug}.md`)),
              filters: { Markdown: ["md"] },
              saveLabel: "Export Conversation",
            });
            if (dest && dest.fsPath) {
              fs.writeFileSync(dest.fsPath, mdLines.join("\n"), "utf8");
              vscode.window.showInformationMessage(`Exported conversation to ${path.basename(dest.fsPath)}`);
            }
          }
          break;
        }
        case "openSettings":
          this.openSettingsPanel(msg.section || "general");
          break;
        case "removeApiKey": {
          if (msg.keyId) {
            await callMcpPipe("auth_remove_key", { key_id: msg.keyId });
            await this.refreshStatus();
            await this.broadcastTelemetry(10);
          }
          break;
        }
        case "selectOrchestratorInChat": {
          await callMcpPipe("set_runtime_config", {
            active_model: "reef/orchestrator",
            active_effort: msg.plannerEffort || "high",
            orchestrator_model: msg.plannerModel || undefined,
            orchestrator_effort: msg.plannerEffort || "high",
            worker_model: msg.executorModel || undefined,
            worker_effort: msg.executorEffort || "low",
          });
          if (this.cachedCaps) {
            this.cachedCaps = {
              ...this.cachedCaps,
              active_model: "reef/orchestrator",
              active_effort: msg.plannerEffort || "high",
            };
            this._persistCachedCaps();
          }
          this.postAll({
            type: "selectOrchestrator",
            plannerModel: msg.plannerModel || "",
            plannerEffort: msg.plannerEffort || "high",
            executorModel: msg.executorModel || "",
            executorEffort: msg.executorEffort || "low",
          });
          await this.refreshStatus();
          break;
        }
        case "saveApiKey": {
          try {
            const res = await callMcpPipe("auth_add_key", {
              preset: msg.preset,
              base_url: msg.baseUrl || undefined,
              api_key: msg.apiKey,
            });
            this.safePost(webview, { type: "keySaved", ...res });
            await this.refreshStatus();
            await this.broadcastTelemetry(10);
          } catch (e) {
            this.safePost(webview, { type: "keySaved", ok: false, error: e.message });
          }
          break;
        }
        case "probeCache": {
          const res = await callMcpPipe("probe_cache", {
            model_id: msg.modelId || undefined,
          });
          this.safePost(webview, { type: "cacheProbed", reports: res.reports || [] });
          await this.refreshStatus();
          await this.broadcastTelemetry(10);
          break;
        }
        case "setActiveModel": {
          if (msg.modelId) {
            const eff = String(msg.effort || "default").toLowerCase();
            const payload = {
              active_model: String(msg.modelId),
              active_effort: eff,
            };
            if (msg.modelId !== "reef/orchestrator" && eff) {
              payload.model_efforts = { [msg.modelId]: eff };
            }
            if (this.cachedCaps) {
              this.cachedCaps = {
                ...this.cachedCaps,
                active_model: payload.active_model,
                active_effort: payload.active_effort,
              };
              this._persistCachedCaps();
            }
            await callMcpPipe("set_runtime_config", payload);
            await this.refreshStatus();
          }
          break;
        }
        case "setModelEffort": {
          // Changing another model's default effort in Settings -> Models MUST NOT overwrite active_model!
          if (msg.modelId) {
            const modelId = String(msg.modelId).trim();
            const eff = String(msg.effort || "default").toLowerCase();
            const payload = {
              model_efforts: { [modelId]: eff },
            };
            const curActive = String((this.cachedCaps && this.cachedCaps.active_model) || "").trim();
            if (curActive && curActive === modelId) {
              payload.active_effort = eff;
              if (this.cachedCaps) {
                this.cachedCaps = { ...this.cachedCaps, active_effort: eff };
                this._persistCachedCaps();
              }
            }
            await callMcpPipe("set_runtime_config", payload);
            await this.refreshStatus();
          }
          break;
        }
        case "setPermissionMode": {
          const pm = String(msg.permission || "turbo").toLowerCase();
          const settings =
            pm === "review"
              ? { worker_write_mode: "staged", safe_cmd_gate: true, allow_worker_shell: true }
              : pm === "auto"
              ? { worker_write_mode: "autonomous_crud", safe_cmd_gate: true, allow_worker_shell: true }
              : { worker_write_mode: "autonomous_crud", safe_cmd_gate: false, allow_worker_shell: true };
          await callMcpPipe("set_runtime_config", settings);
          await this.refreshStatus();
          break;
        }
        case "testDesktopNotification": {
          const isVi = this._resolveReefyLang() === "vi";
          this._sendOsDesktopNotification({
            title: brand.BRAND.name,
            body: isVi
              ? "Thông báo máy tính đã sẵn sàng — Reef sẽ báo ở đây khi làm xong việc."
              : "Desktop notifications ready — Reef will alert you here when tasks finish.",
            kind: "done",
            silent: this.notifySound === false,
          });
          break;
        }
        case "testNotifySound": {
          if (!msg.fallbackOnly) {
            if (this.primaryChatWebview && this.views.has(this.primaryChatWebview)) {
              this.safePost(this.primaryChatWebview, { type: "playNotifySound", kind: "done" });
            } else {
              this._playNativeWindowsNotifySound("done");
            }
          }
          break;
        }
        case "saveSettings": {
          const sObj = msg.settings || {};
          if (typeof sObj.notify_on_complete === "boolean") this.notifyOnComplete = sObj.notify_on_complete;
          if (typeof sObj.notify_sound === "boolean") this.notifySound = sObj.notify_sound;
          if (this.cachedCaps) {
            this.cachedCaps = { ...this.cachedCaps, ...sObj };
            this._persistCachedCaps();
          }
          await callMcpPipe("set_runtime_config", sObj);
          await this.refreshStatus();
          if (!msg.silent) {
            vscode.window.showInformationMessage(`${brand.BRAND.name} settings saved.`);
          }
          break;
        }
        case "setFimConfig": {
          const res = await callMcpPipe("set_fim_config", {
            enabled: msg.enabled !== undefined ? !!msg.enabled : undefined,
            model: typeof msg.model === "string" ? msg.model : undefined,
            warn_threshold_tokens:
              typeof msg.warnThreshold === "number" ? msg.warnThreshold : undefined,
          });
          if (this.fimController && res) {
            this.fimController.setConfig({
              enabled: !!res.enabled,
              model: res.model || "",
              warnThreshold: Number(res.warn_threshold_tokens || 200000),
            });
          }
          await this.refreshStatus();
          break;
        }
        case "loadCustomRules": {
          try {
            const res = await callMcpPipe("get_custom_rules", { workspace: ws });
            this.safePost(webview, { type: "customRulesLoaded", content: res.content || "" });
          } catch {
            this.safePost(webview, { type: "customRulesLoaded", content: "" });
          }
          break;
        }
        case "saveCustomRules": {
          await callMcpPipe("set_custom_rules", {
            workspace: ws,
            content: String(msg.content || ""),
          });
          this.safePost(webview, { type: "customRulesLoaded", content: String(msg.content || "") });
          break;
        }
        case "sendPrompt": {
          this._activePromptText = String(msg.prompt || "");
          this._activePromptLang = this._detectPromptLang(this._activePromptText);
          const driverActive = !!process.env.REEF_UI_DRIVER_PORT;
          const effectiveWs =
            driverActive && typeof msg._driverWorkspace === "string" && msg._driverWorkspace.trim()
              ? msg._driverWorkspace.trim()
              : ws;
          const effectivePipe =
            driverActive && typeof msg._driverPipeName === "string" && msg._driverPipeName.trim()
              ? msg._driverPipeName.trim()
              : undefined;
          const driverRun =
            driverActive && this._latestDriverRun && !this._latestDriverRun.done
              ? this._latestDriverRun
              : null;
          if (driverRun) {
            if (msg.sessionId) driverRun.sessionId = msg.sessionId;
            if (effectivePipe) driverRun.pipeName = effectivePipe;
          }
          const extraArgs =
            driverActive && msg._driverExtra && typeof msg._driverExtra === "object"
              ? msg._driverExtra
              : {};
          const runAbortCtrl = {
            aborted: false,
            _abortSocket: null,
            forceStopTimer: null,
            pipeName: effectivePipe,
            abort() {
              this.aborted = true;
              if (this.forceStopTimer) {
                clearTimeout(this.forceStopTimer);
                this.forceStopTimer = null;
              }
              if (typeof this._abortSocket === "function") {
                try { this._abortSocket(); } catch {}
              }
            },
          };
          if (msg.sessionId) {
            this._activeRuns.set(msg.sessionId, runAbortCtrl);
          }
          try {
            const result = await callMcpPipe(
              "agent_run",
              {
                ...extraArgs,
                prompt: msg.prompt,
                workspace: effectiveWs,
                session_id: msg.sessionId,
                mode: msg.mode || "act",
                model: msg.model || undefined,
                effort: msg.effort && msg.effort !== "default" ? msg.effort : undefined,
                planner_model: msg.plannerModel || undefined,
                planner_effort: msg.plannerEffort && msg.plannerEffort !== "default" ? msg.plannerEffort : undefined,
                executor_model: msg.executorModel || undefined,
                executor_effort: msg.executorEffort && msg.executorEffort !== "default" ? msg.executorEffort : undefined,
                read_files: msg.readFiles || [],
                images: msg.images || [],
                active_file: msg.activeFile || undefined,
                active_selection: msg.activeSelection || undefined,
              },
              (notif) => {
                if (notif && notif.data) {
                  if (driverRun) {
                    const ev = notif.data;
                    if (ev.event !== "stream") {
                      driverRun.events.push({ ts: Date.now(), ...ev });
                    } else if (ev.delta && (ev.delta.type === "usage" || ev.delta.type === "retry_reset")) {
                      driverRun.events.push({ ts: Date.now(), event: ev.event, delta: ev.delta });
                    } else if (driverRun.events.length === 0 || !driverRun._sawFirstStream) {
                      driverRun._sawFirstStream = true;
                      driverRun.events.push({ ts: Date.now(), event: "first_stream_delta", deltaType: ev.delta && ev.delta.type });
                    }
                  }
                  this._relayHarnessEventToReefy(notif.data);
                  this.safePost(webview, {
                    type: "reefEvent",
                    sessionId: msg.sessionId || "",
                    data: notif.data,
                  });
                }
              },
              undefined,
              effectivePipe,
              runAbortCtrl
            );
            if (msg.sessionId && this._activeRuns.get(msg.sessionId) === runAbortCtrl) {
              if (runAbortCtrl.forceStopTimer) clearTimeout(runAbortCtrl.forceStopTimer);
              this._activeRuns.delete(msg.sessionId);
            }
            this._reefyBusy = false;
            this._reefyOffline = false;
            const hasApplied = result && Array.isArray(result.applied_files) && result.applied_files.length > 0;
            const keepLlmBubble = Date.now() < this._llmMascotHoldUntil;
            const recentWorkBubble = Date.now() - (this._lastWorkBubbleAt || 0) < 1600;
            const doneState = hasApplied
              ? result.applied_files.length > 1
                ? "expr_proud_smug"
                : "expr_proud"
              : "expr_happy";
            const doneBubble = this._buildContextualDoneBubble(result);
            this.updateCompanionState({
              state: keepLlmBubble ? this.companionState.state : doneState,
              zone: "chat",
            });
            this._pushReefyUpdate(
              keepLlmBubble || recentWorkBubble
                ? { busy: false, offline: false }
                : { busy: false, offline: false, state: doneState, zone: "chat", bubble: doneBubble, bubbleMs: 3600 }
            );
            this._reefyCelebrateTimer = setTimeout(() => {
              if (!this._reefyBusy && !this._reefyOffline) {
                if (!keepLlmBubble && recentWorkBubble) {
                  this._pushReefyUpdate({ state: doneState, zone: "chat", bubble: doneBubble, bubbleMs: 3200 });
                  this._reefyCelebrateTimer = setTimeout(() => {
                    if (!this._reefyBusy && !this._reefyOffline) {
                      this.updateCompanionState({ state: "idle_stand" });
                      this._pushReefyUpdate({ state: "idle_stand" });
                    }
                  }, 3200);
                  return;
                }
                this.updateCompanionState({ state: "idle_stand" });
                this._pushReefyUpdate({ state: "idle_stand" });
              }
            }, recentWorkBubble ? 1400 : 3800);
            this.safePost(webview, { type: "runDone", sessionId: msg.sessionId || "", result });
            const isAskTurn = !!(
              result &&
              typeof result.final_text === "string" &&
              result.final_text.trim().startsWith("[ASK_USER]")
            );
            let askDetail = "";
            if (isAskTurn && result && typeof result.final_text === "string") {
              askDetail = result.final_text
                .replace(/^\[ASK_USER\]\s*/i, "")
                .split(/\r?\n/)[0]
                .trim()
                .slice(0, 140);
            }
            this._notifyTaskComplete(isAskTurn ? "ask" : "done", isAskTurn ? askDetail : doneBubble);
            if (driverRun && !driverRun.done) {
              driverRun.done = true;
              driverRun.ok = true;
              driverRun.result = result;
              for (const w of driverRun.waiters.splice(0)) w(driverRun);
            }
            if (result && Array.isArray(result.backup_ids) && result.backup_ids.length) {
              this.reviewController.loadFromBackupIds(result.backup_ids).catch(() => {});
            }
            // Real-time post-turn balance, free quota & cache hit refresh
            setTimeout(() => {
              this.broadcastTelemetry(10);
            }, 600);
          } catch (e) {
            if (msg.sessionId && this._activeRuns.get(msg.sessionId) === runAbortCtrl) {
              if (runAbortCtrl.forceStopTimer) clearTimeout(runAbortCtrl.forceStopTimer);
              this._activeRuns.delete(msg.sessionId);
            }
            this._reefyBusy = false;
            const errMsg = String((e && e.message) || e || "");
            const isCancel = /cancel/i.test(errMsg);
            const isConnErr = !isCancel && this._isConnectivityError(errMsg);
            const isVi = this._resolveReefyLang() === "vi";
            if (isConnErr) {
              this._reefyOffline = true;
              const deadMsg = isVi
                ? "Ối... mất kết nối mạng / model rồi! (nháy đúp để thử lại)"
                : "Lost connection to network/model... (double-click to reconnect)";
              this.updateCompanionState({ state: "dead", zone: "chat", focus: deadMsg });
              this._pushReefyUpdate({
                busy: false,
                offline: true,
                state: "dead",
                bubble: deadMsg,
                bubbleMs: 6500,
              });
              this.postAll({ type: "reefyConnectivity", offline: true, reason: errMsg });
            } else {
              this.updateCompanionState({ state: isCancel ? "idle_stand" : "error", zone: "chat" });
              this._pushReefyUpdate({
                busy: false,
                state: isCancel ? "idle_stand" : "error",
                bubble: isCancel ? (isVi ? "Đã dừng tác vụ." : "Stopped.") : (isVi ? "Gặp lỗi khi chạy tác vụ!" : "Hit a snag!"),
                bubbleMs: 3200,
              });
              if (!isCancel) {
                this._reefyCelebrateTimer = setTimeout(() => {
                  if (!this._reefyBusy && !this._reefyOffline) {
                    this.updateCompanionState({ state: "idle_stand" });
                    this._pushReefyUpdate({ state: "idle_stand" });
                  }
                }, 3400);
              }
            }
            this.safePost(webview, { type: "runError", sessionId: msg.sessionId || "", error: e.message });
            if (driverRun && !driverRun.done) {
              driverRun.done = true;
              driverRun.ok = false;
              driverRun.error = String((e && e.message) || e);
              for (const w of driverRun.waiters.splice(0)) w(driverRun);
            }
          }
          break;
        }
        case "cancelJob": {
          const sid = String(msg.sessionId || "").trim();
          const activeHandle = sid ? this._activeRuns.get(sid) : null;
          const cancelPipe =
            (activeHandle && activeHandle.pipeName) ||
            (process.env.REEF_UI_DRIVER_PORT && this._latestDriverRun && this._latestDriverRun.pipeName
              ? this._latestDriverRun.pipeName
              : undefined);
          // 1. Arm hard 1.5s failsafe watchdog so UI NEVER remains stuck if daemon or tool stalls
          if (activeHandle && !activeHandle.forceStopTimer) {
            activeHandle.forceStopTimer = setTimeout(() => {
              if (this._activeRuns.get(sid) === activeHandle) {
                recordUxDiag("ext", "force_stop_watchdog", { sessionId: sid.slice(0, 16) });
                activeHandle.abort();
              }
            }, 1500);
          }
          // 2. If user clicked Stop a second time while already stopping, abort the pipe immediately
          if (msg.force && activeHandle) {
            activeHandle.abort();
          }
          try {
            const res = await callMcpPipe("cancel_job", { session_id: sid }, null, 4000, cancelPipe);
            if (!res || !res.cancelled) {
              // Early race or detached run — if still active after 400ms, force-abort socket to trigger conn_cancel
              if (activeHandle && !activeHandle.aborted) {
                setTimeout(() => {
                  if (this._activeRuns.get(sid) === activeHandle) activeHandle.abort();
                }, 400);
              } else if (!activeHandle) {
                // No active run tracked in extension — release webview UI cleanly
                this.safePost(webview, { type: "runError", sessionId: sid, error: "Cancelled by user" });
              }
            }
          } catch {
            if (activeHandle) {
              activeHandle.abort();
            } else {
              this.safePost(webview, { type: "runError", sessionId: sid, error: "Cancelled by user" });
            }
          }
          break;
        }
        case "steerPrompt": {
          const sid = String(msg.sessionId || "").trim();
          const activeHandle = sid ? this._activeRuns.get(sid) : null;
          const steerPipe =
            (activeHandle && activeHandle.pipeName) ||
            (process.env.REEF_UI_DRIVER_PORT && this._latestDriverRun && this._latestDriverRun.pipeName
              ? this._latestDriverRun.pipeName
              : undefined);
          try {
            const res = await callMcpPipe(
              "steer_run",
              {
                session_id: sid,
                prompt: String(msg.prompt || ""),
                queue_item_id: msg.queueItemId || undefined,
                read_files: Array.isArray(msg.readFiles) ? msg.readFiles : [],
                images: Array.isArray(msg.images) ? msg.images : [],
              },
              null,
              8000,
              steerPipe
            );
            this.safePost(webview, {
              type: "steerAccepted",
              queueItemId: msg.queueItemId || null,
              prompt: String(msg.prompt || ""),
              injected: !!(res && res.injected),
            });
          } catch {
            this.safePost(webview, {
              type: "steerAccepted",
              queueItemId: msg.queueItemId || null,
              prompt: String(msg.prompt || ""),
              injected: false,
            });
          }
          break;
        }
        case "compactSession": {
          const result = await callMcpPipe("compact_session", {
            session_id: msg.sessionId,
            workspace: ws,
          });
          this.safePost(webview, { type: "compactedManual", result });
          setTimeout(() => this.broadcastTelemetry(10), 600);
          break;
        }
        case "resetSession": {
          const rSid = String(msg.sessionId || "").trim();
          const activeHandle = rSid ? this._activeRuns.get(rSid) : null;
          if (activeHandle) {
            try { activeHandle.abort(); } catch {}
            callMcpPipe("cancel_job", { session_id: rSid }, null, 2500, activeHandle.pipeName).catch(() => {});
          }
          await callMcpPipe("reset_session", { session_id: rSid });
          break;
        }
        case "uxDiagEvent": {
          recordUxDiag("webview", msg.kind || "event", msg.meta || {});
          break;
        }
        case "copyUxDiagnostics": {
          const webEvents = Array.isArray(msg.events) ? msg.events.slice(-100) : [];
          let pkgVer = "1.5.5";
          try {
            pkgVer = require("./package.json").version || pkgVer;
          } catch {}
          const report = {
            app: brand.BRAND.name,
            version: pkgVer,
            generatedAt: new Date().toISOString(),
            platform: process.platform,
            arch: process.arch,
            emptyWindow: isEmptyWorkspaceWindow(),
            theme: this.currentTheme ? this.currentTheme.id : "obsidian",
            uiStyle: this.uiStyle || "standard",
            activeModel: (this.cachedCaps && this.cachedCaps.active_model) || "",
            activeEffort: (this.cachedCaps && this.cachedCaps.active_effort) || "default",
            reefyConnected: !!(this.reefyBridge && this.reefyBridge.connectedCount > 0),
            note: "Sanitized UX telemetry only (zero prompts, code, or API keys).",
            extensionEvents: uxDiagRing.slice(-100),
            webviewEvents: webEvents,
          };
          await vscode.env.clipboard.writeText(JSON.stringify(report, null, 2));
          if (!msg.silent) {
            vscode.window.showInformationMessage(
              `${brand.BRAND.name}: Copied sanitized UX diagnostics (${report.extensionEvents.length + report.webviewEvents.length} events) to clipboard.`
            );
          }
          this.safePost(webview, {
            type: "uxDiagnosticsCopied",
            count: report.extensionEvents.length + report.webviewEvents.length,
          });
          break;
        }
        case "rollback": {
          if (msg.filePath) {
            if (Array.isArray(msg.backupIds) && msg.backupIds.length) {
              await this.reviewController.loadFromBackupIds(msg.backupIds);
            }
            await this.reviewController.discardFile(msg.filePath);
            vscode.window.showInformationMessage(
              `${brand.BRAND.short} discarded changes in ${msg.filePath}.`
            );
          } else {
            const ids = Array.isArray(msg.backupIds) && msg.backupIds.length
              ? msg.backupIds
              : msg.backupId
              ? [msg.backupId]
              : [];
            await this.reviewController.discardAll(ids);
            vscode.window.showInformationMessage(
              `${brand.BRAND.short} discarded all pending changes.`
            );
          }
          break;
        }
        case "keepFile": {
          if (Array.isArray(msg.backupIds) && msg.backupIds.length) {
            await this.reviewController.loadFromBackupIds(msg.backupIds);
          }
          if (msg.filePath) {
            await this.reviewController.keepFile(msg.filePath);
          }
          break;
        }
        case "keepAll": {
          await this.reviewController.keepAll(msg.backupIds || []);
          break;
        }
        case "openDiff": {
          await this.reviewController.openReview({
            backupIds: msg.backupIds || [],
            filePath: msg.filePath || undefined,
          });
          break;
        }
        case "openFile":
          await openFileAtLine(ws, msg.path, msg.line);
          break;
        case "refreshArtifacts": {
          const res = await callMcpPipe("artifacts_list", { workspace: ws });
          this.safePost(webview, { type: "artifactsList", artifacts: res.artifacts || [] });
          break;
        }
        case "openArtifact": {
          const full = path.isAbsolute(msg.path) ? msg.path : path.join(ws, msg.path);
          if (!isPathInsideRoot(full, ws) && !isPathInsideRoot(full, resolveConfigRoot())) {
            vscode.window.showWarningMessage(`Blocked opening artifact outside workspace: ${msg.path}`);
            break;
          }
          if (!fs.existsSync(full)) break;
          const rawMd = fs.readFileSync(full, "utf8");
          const title = msg.title || path.basename(full);
          const reqApproval = !!msg.requestApproval;
          const artPanel = vscode.window.createWebviewPanel(
            "reef.artifactPreview",
            `Artifact: ${title}`,
            vscode.ViewColumn.One,
            { enableScripts: true }
          );
          artPanel.webview.html = buildArtifactPreviewHtml(title, full, rawMd, reqApproval, this.currentTheme);
          artPanel.webview.onDidReceiveMessage(async (am) => {
            if (am.type === "openRaw") {
              const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(full));
              await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preview: false });
            } else if (am.type === "openLink") {
              await openFileAtLine(ws, am.path, am.line);
            } else if (am.type === "copyText") {
              await vscode.env.clipboard.writeText(String(am.text || ""));
            } else if (am.type === "approve") {
              this.safePost(webview, {
                type: "prefillPrompt",
                prompt: `Approved artifact '${title}'. Proceed with implementation now.`,
                autoSend: true,
              });
              artPanel.dispose();
            } else if (am.type === "requestChanges") {
              this.safePost(webview, {
                type: "prefillPrompt",
                prompt: `Regarding artifact '${title}': please revise `,
              });
            }
          });
          break;
        }
        case "spawnSubagent": {
          const list = Array.isArray(msg.agents)
            ? msg.agents
            : [
                {
                  name: msg.name,
                  task: msg.task,
                  model: msg.model || undefined,
                  effort: msg.effort && msg.effort !== "default" ? msg.effort : undefined,
                  isolation: msg.isolation || "inherit",
                },
              ];
          const res = await callMcpPipe("spawn_agents", {
            workspace: ws,
            agents: list,
          });
          this.safePost(webview, { type: "subagentsResult", receipts: res.receipts || [] });
          setTimeout(() => this.broadcastTelemetry(10), 600);
          break;
        }
        case "refreshRecipes": {
          const res = await callMcpPipe("recipe_list", { workspace: ws });
          this.safePost(webview, { type: "recipesList", recipes: res.recipes || [] });
          break;
        }
        case "runRecipe": {
          try {
            const result = await callMcpPipe(
              "recipe_run",
              { workspace: ws, path: msg.path, params: msg.params || {} },
              (notif) => {
                if (notif && notif.data) {
                  this.safePost(webview, {
                    type: "reefEvent",
                    sessionId: msg.sessionId || "",
                    data: notif.data,
                  });
                }
              }
            );
            this.safePost(webview, { type: "runDone", sessionId: msg.sessionId || "", result });
            const isAskTurn = !!(
              result &&
              typeof result.final_text === "string" &&
              result.final_text.trim().startsWith("[ASK_USER]")
            );
            this._notifyTaskComplete(isAskTurn ? "ask" : "done", "");
            setTimeout(() => this.broadcastTelemetry(10), 600);
          } catch (e) {
            this.safePost(webview, { type: "runError", sessionId: msg.sessionId || "", error: e.message });
          }
          break;
        }
        case "saveRecipe": {
          await callMcpPipe("recipe_save", {
            workspace: ws,
            title: msg.title,
            description: msg.description || "",
            mode: msg.mode || "act",
            prompt: msg.prompt,
          });
          const recRes = await callMcpPipe("recipe_list", { workspace: ws });
          this.safePost(webview, { type: "recipesList", recipes: recRes.recipes || [] });
          break;
        }
        case "refreshSchedules": {
          const [schedRes, bgRes] = await Promise.all([
            callMcpPipe("schedule_list", { workspace: ws }),
            callMcpPipe("bg_list", {}),
          ]);
          this.safePost(webview, {
            type: "schedulesList",
            schedules: schedRes.schedules || [],
            bgProcesses: bgRes.processes || [],
          });
          break;
        }
        case "addSchedule": {
          await callMcpPipe("schedule_add", {
            workspace: ws,
            name: msg.name,
            cron: msg.cron || undefined,
            watch_path: msg.watchPath || undefined,
            delay_secs: msg.delaySecs || undefined,
            prompt: msg.prompt,
          });
          const [schedRes, bgRes] = await Promise.all([
            callMcpPipe("schedule_list", { workspace: ws }),
            callMcpPipe("bg_list", {}),
          ]);
          this.safePost(webview, {
            type: "schedulesList",
            schedules: schedRes.schedules || [],
            bgProcesses: bgRes.processes || [],
          });
          break;
        }
        case "removeSchedule": {
          await callMcpPipe("schedule_remove", { workspace: ws, id: msg.id });
          const [schedRes, bgRes] = await Promise.all([
            callMcpPipe("schedule_list", { workspace: ws }),
            callMcpPipe("bg_list", {}),
          ]);
          this.safePost(webview, {
            type: "schedulesList",
            schedules: schedRes.schedules || [],
            bgProcesses: bgRes.processes || [],
          });
          break;
        }
        case "viewBgLogs": {
          const res = await callMcpPipe("bg_logs", { workspace: ws, id: msg.id, tail: 80 });
          this.safePost(webview, { type: "bgLogsResult", id: msg.id, logs: res.logs || "" });
          break;
        }
        case "sendBgInput": {
          await callMcpPipe("bg_input", { workspace: ws, id: msg.id, text: msg.text, enter: true });
          const res = await callMcpPipe("bg_logs", { workspace: ws, id: msg.id, tail: 80 });
          this.safePost(webview, { type: "bgLogsResult", id: msg.id, logs: res.logs || "" });
          break;
        }
        case "stopBg": {
          await callMcpPipe("bg_stop", { id: msg.id });
          const [schedRes, bgRes] = await Promise.all([
            callMcpPipe("schedule_list", { workspace: ws }),
            callMcpPipe("bg_list", {}),
          ]);
          this.safePost(webview, {
            type: "schedulesList",
            schedules: schedRes.schedules || [],
            bgProcesses: bgRes.processes || [],
          });
          break;
        }
        case "refreshMcpHub": {
          const [hubRes, skRes] = await Promise.all([
            callMcpPipe("mcp_hub_list", { workspace: ws }),
            callMcpPipe("skills_list", { workspace: ws }),
          ]);
          this.safePost(webview, {
            type: "mcpHubList",
            presets: hubRes.presets || [],
            configured: hubRes.configured || {},
            sources: hubRes.sources || {},
            connected: hubRes.connected || {},
            cachedToolCounts: hubRes.cached_tool_counts || {},
            cachedTools: hubRes.cached_tools || {},
            configPath: hubRes.config_path || "",
            rawJson: hubRes.raw_json || "",
            skills: skRes.skills || [],
            workspaceSkillsDir: skRes.workspace_skills_dir || "",
            globalSkillsDir: skRes.global_skills_dir || skRes.skills_dir || "",
            skillCounts: skRes.counts || {},
          });
          this.postAll({
            type: "skillsList",
            skills: skRes.skills || [],
            workspaceSkillsDir: skRes.workspace_skills_dir || "",
            globalSkillsDir: skRes.global_skills_dir || skRes.skills_dir || "",
            counts: skRes.counts || {},
          });
          break;
        }
        case "refreshSkills": {
          const skRes = await callMcpPipe("skills_list", { workspace: ws });
          this.postAll({
            type: "skillsList",
            skills: skRes.skills || [],
            workspaceSkillsDir: skRes.workspace_skills_dir || "",
            globalSkillsDir: skRes.global_skills_dir || skRes.skills_dir || "",
            counts: skRes.counts || {},
          });
          break;
        }
        case "readSkill": {
          const det = await callMcpPipe("skill_read", { workspace: ws, name: msg.name });
          this.safePost(webview, { type: "skillDetail", skill: det });
          break;
        }
        case "saveSkill": {
          const res = await callMcpPipe("skill_save", {
            workspace: ws,
            name: msg.name,
            description: msg.description || "",
            scope: msg.scope || "workspace",
            content: msg.content || "",
          });
          this.postAll({
            type: "skillsList",
            skills: res.skills || [],
            workspaceSkillsDir: res.workspace_skills_dir || "",
            globalSkillsDir: res.global_skills_dir || "",
            counts: res.counts || {},
          });
          this.safePost(webview, { type: "skillSaved", ok: true, name: res.name, path: res.path });
          break;
        }
        case "deleteSkill": {
          const res = await callMcpPipe("skill_delete", {
            workspace: ws,
            name: msg.name,
            scope: msg.scope || undefined,
          });
          this.postAll({
            type: "skillsList",
            skills: res.skills || [],
            workspaceSkillsDir: res.workspace_skills_dir || "",
            globalSkillsDir: res.global_skills_dir || "",
            counts: res.counts || {},
          });
          this.safePost(webview, { type: "skillDeleted", ok: true, name: msg.name });
          break;
        }
        case "importSkillFile": {
          const scope = msg.scope === "global" ? "global" : "workspace";
          const picked = await vscode.window.showOpenDialog({
            canSelectMany: true,
            openLabel: `Import Skill (.md) to ${scope}`,
            filters: { Markdown: ["md", "markdown"] },
          });
          if (!picked || !picked.length) break;
          let lastRes = null;
          const importedNames = [];
          for (const uri of picked) {
            const raw = fs.readFileSync(uri.fsPath, "utf8");
            const base = path.basename(uri.fsPath, path.extname(uri.fsPath));
            const fallbackName =
              base.toLowerCase() === "skill"
                ? path.basename(path.dirname(uri.fsPath))
                : base;
            const fmNameMatch = raw.match(/^---\s*[\r\n]+[\s\S]*?^name:\s*["']?([^\r\n"']+)["']?/m);
            const fmDescMatch = raw.match(/^---\s*[\r\n]+[\s\S]*?^description:\s*["']?([^\r\n"']+)["']?/m);
            const skName = (fmNameMatch && fmNameMatch[1] ? fmNameMatch[1].trim() : fallbackName) || "custom-skill";
            const skDesc = (fmDescMatch && fmDescMatch[1] ? fmDescMatch[1].trim() : `Imported skill ${skName}`);
            lastRes = await callMcpPipe("skill_save", {
              workspace: ws,
              name: skName,
              description: skDesc,
              scope,
              content: raw,
            });
            importedNames.push(lastRes.name || skName);
          }
          if (lastRes) {
            this.postAll({
              type: "skillsList",
              skills: lastRes.skills || [],
              workspaceSkillsDir: lastRes.workspace_skills_dir || "",
              globalSkillsDir: lastRes.global_skills_dir || "",
              counts: lastRes.counts || {},
            });
            this.safePost(webview, {
              type: "skillSaved",
              ok: true,
              name: importedNames.join(", "),
              path: lastRes.path || "",
            });
          }
          break;
        }
        case "openSkillsFolder": {
          const skRes = await callMcpPipe("skills_list", { workspace: ws });
          const dir =
            msg.scope === "workspace"
              ? skRes.workspace_skills_dir || path.join(ws, ".reef", "skills")
              : skRes.global_skills_dir || skRes.skills_dir || "";
          if (dir) {
            try { fs.mkdirSync(dir, { recursive: true }); } catch {}
            if (vscode.env && typeof vscode.env.openExternal === "function") {
              vscode.env.openExternal(vscode.Uri.file(dir));
            }
          }
          break;
        }
        case "runSkillInChat": {
          const skName = String(msg.name || "").trim();
          if (!skName) break;
          this.postAll({ type: "prefillPrompt", prompt: `/skill:${skName} `, autoSend: false });
          if (vscode.commands && typeof vscode.commands.executeCommand === "function") {
            vscode.commands.executeCommand("reef.workbenchView.focus").catch(() => {});
          }
          break;
        }
        case "toggleMcpPreset": {
          await callMcpPipe("mcp_hub_toggle", {
            preset_id: msg.presetId,
            enable: msg.enable,
            env_value: msg.envVal || undefined,
          });
          const hubRes = await callMcpPipe("mcp_hub_list", { workspace: ws });
          this.safePost(webview, {
            type: "mcpHubList",
            presets: hubRes.presets || [],
            configured: hubRes.configured || {},
            sources: hubRes.sources || {},
            connected: hubRes.connected || {},
            cachedToolCounts: hubRes.cached_tool_counts || {},
            cachedTools: hubRes.cached_tools || {},
            configPath: hubRes.config_path || "",
            rawJson: hubRes.raw_json || "",
          });
          if (msg.enable) {
            callMcpPipe("mcp_hub_health", { workspace: ws, server: msg.presetId }, null, 30000)
              .then((hRes) => {
                this.safePost(webview, {
                  type: "mcpHealthResult",
                  results: hRes.results || [],
                  connected: hRes.connected || {},
                  cachedToolCounts: hRes.cached_tool_counts || {},
                  cachedTools: hRes.cached_tools || {},
                });
              })
              .catch(() => {});
          }
          break;
        }
        case "testMcpServer": {
          const hRes = await callMcpPipe(
            "mcp_hub_health",
            { workspace: ws, server: msg.server || undefined },
            null,
            30000
          );
          this.safePost(webview, {
            type: "mcpHealthResult",
            results: hRes.results || [],
            connected: hRes.connected || {},
            cachedToolCounts: hRes.cached_tool_counts || {},
            cachedTools: hRes.cached_tools || {},
          });
          break;
        }
        case "addCustomMcp": {
          try {
            await callMcpPipe("mcp_hub_upsert", {
              id: msg.id,
              command: msg.command || undefined,
              args: msg.args || [],
              url: msg.url || undefined,
              headers: msg.headers || undefined,
              env: msg.env && Object.keys(msg.env).length ? msg.env : undefined,
              cwd: msg.cwd || undefined,
              disabled: !!msg.disabled,
            });
            const hubRes = await callMcpPipe("mcp_hub_list", { workspace: ws });
            this.safePost(webview, {
              type: "mcpHubList",
              presets: hubRes.presets || [],
              configured: hubRes.configured || {},
              sources: hubRes.sources || {},
              connected: hubRes.connected || {},
              cachedToolCounts: hubRes.cached_tool_counts || {},
              cachedTools: hubRes.cached_tools || {},
              configPath: hubRes.config_path || "",
              rawJson: hubRes.raw_json || "",
            });
            this.safePost(webview, { type: "mcpConfigSaved", ok: true, id: msg.id });
            if (!msg.disabled && msg.autoTest !== false) {
              callMcpPipe("mcp_hub_health", { workspace: ws, server: msg.id }, null, 30000)
                .then((hRes) => {
                  this.safePost(webview, {
                    type: "mcpHealthResult",
                    results: hRes.results || [],
                    connected: hRes.connected || {},
                    cachedToolCounts: hRes.cached_tool_counts || {},
                    cachedTools: hRes.cached_tools || {},
                  });
                })
                .catch(() => {});
            }
          } catch (e) {
            this.safePost(webview, { type: "mcpConfigSaved", ok: false, error: String(e.message || e) });
          }
          break;
        }
        case "removeCustomMcp": {
          await callMcpPipe("mcp_hub_remove", { id: msg.id });
          const hubRes = await callMcpPipe("mcp_hub_list", { workspace: ws });
          this.safePost(webview, {
            type: "mcpHubList",
            presets: hubRes.presets || [],
            configured: hubRes.configured || {},
            sources: hubRes.sources || {},
            connected: hubRes.connected || {},
            cachedToolCounts: hubRes.cached_tool_counts || {},
            cachedTools: hubRes.cached_tools || {},
            configPath: hubRes.config_path || "",
            rawJson: hubRes.raw_json || "",
          });
          break;
        }
        case "importMcpJson": {
          let importArgs = {};
          if (msg.rawJson && String(msg.rawJson).trim()) {
            importArgs = { raw_json: String(msg.rawJson).trim(), replace: !!msg.replace };
          } else if (msg.path && String(msg.path).trim()) {
            importArgs = { path: String(msg.path).trim() };
          } else {
            const picked = await vscode.window.showOpenDialog({
              canSelectMany: false,
              openLabel: "Import MCP JSON",
              filters: { JSON: ["json"] },
            });
            if (!picked || !picked.length) break;
            importArgs = { path: picked[0].fsPath };
          }
          try {
            const imp = await callMcpPipe("mcp_hub_import_json", importArgs);
            const hubRes = await callMcpPipe("mcp_hub_list", { workspace: ws });
            this.safePost(webview, {
              type: "mcpHubList",
              presets: hubRes.presets || [],
              configured: hubRes.configured || {},
              sources: hubRes.sources || {},
              connected: hubRes.connected || {},
              cachedToolCounts: hubRes.cached_tool_counts || {},
              cachedTools: hubRes.cached_tools || {},
              configPath: hubRes.config_path || "",
              rawJson: hubRes.raw_json || "",
            });
            const list = (imp.imported || []).join(", ") || "0 servers";
            this.safePost(webview, {
              type: "mcpConfigSaved",
              ok: true,
              imported: imp.imported || [],
              message: `Saved MCP config (${list})`,
            });
            if ((imp.imported || []).length > 0) {
              callMcpPipe("mcp_hub_health", { workspace: ws }, null, 30000)
                .then((hRes) => {
                  this.safePost(webview, {
                    type: "mcpHealthResult",
                    results: hRes.results || [],
                    connected: hRes.connected || {},
                    cachedToolCounts: hRes.cached_tool_counts || {},
                    cachedTools: hRes.cached_tools || {},
                  });
                })
                .catch(() => {});
            }
          } catch (e) {
            this.safePost(webview, {
              type: "mcpConfigSaved",
              ok: false,
              error: String(e.message || e),
            });
          }
          break;
        }
        case "pickAttachment": {
          const picked = await vscode.window.showOpenDialog({
            canSelectMany: true,
            openLabel: `Attach to ${brand.BRAND.short}`,
          });
          if (picked && picked.length) {
            for (const uri of picked.slice(0, 8)) {
              const att = buildAttachmentFromFsPath(ws, uri.fsPath);
              if (att) this.safePost(webview, { type: "attachmentAdded", attachment: att });
            }
          }
          break;
        }
        case "saveDroppedFile": {
          const rawB64 = String(msg.base64 || "");
          if (!rawB64) break;
          const buf = Buffer.from(rawB64, "base64");
          if (buf.length > 25 * 1024 * 1024) {
            vscode.window.showWarningMessage(`File '${msg.name || "attachment"}' exceeds 25 MB drop limit.`);
            break;
          }
          const att = saveBytesIntoWorkspaceAttachments(ws, msg.name || "attachment.txt", buf);
          this.safePost(webview, { type: "attachmentAdded", attachment: att });
          break;
        }
        case "attachUris": {
          const uris = Array.isArray(msg.uris) ? msg.uris : [];
          for (const u of uris.slice(0, 8)) {
            const att = buildAttachmentFromFsPath(ws, u);
            if (att) this.safePost(webview, { type: "attachmentAdded", attachment: att });
          }
          break;
        }
        case "attachPathsIfExist": {
          const paths = Array.isArray(msg.paths) ? msg.paths : [];
          const resolved = [];
          for (const p of paths.slice(0, 8)) {
            const att = buildAttachmentFromFsPath(ws, p);
            if (att) resolved.push(att);
          }
          if (resolved.length > 0 && resolved.length === Math.min(paths.length, 8)) {
            for (const att of resolved) {
              this.safePost(webview, { type: "attachmentAdded", attachment: att });
            }
          } else if (msg.rawText) {
            this.safePost(webview, { type: "insertPastedText", text: String(msg.rawText) });
          }
          break;
        }
        case "readOsClipboardFiles": {
          try {
            const res = await callMcpPipe("clipboard_files", {}, null, 3000);
            const files = Array.isArray(res && res.files) ? res.files : [];
            for (const fp of files.slice(0, 8)) {
              const att = buildAttachmentFromFsPath(ws, fp);
              if (att) this.safePost(webview, { type: "attachmentAdded", attachment: att });
            }
          } catch {}
          break;
        }
        case "companionSync": {
          if (msg.companion && typeof msg.companion === "object") {
            this.updateCompanionState({
              mounted: !!msg.companion.mounted,
              state: String(msg.companion.state || this.companionState.state),
              zone: String(msg.companion.zone || this.companionState.zone),
              placement: String(msg.companion.placement || this.companionState.placement),
              focus: String(msg.companion.focus || ""),
              themeId: String(msg.companion.themeId || this.companionState.themeId),
              accentHex: String(msg.companion.accentHex || this.companionState.accentHex),
            });
          }
          break;
        }
        case "companionRoam": {
          await this.roamCompanion(msg.zone || "chat", msg.anchor || null, {
            revealPane: !!msg.revealPane,
          });
          break;
        }
      }
    } catch (err) {
      const em = String((err && err.message) || err || "");
      if (/webview is disposed/i.test(em)) return;
      vscode.window.showErrorMessage(`${brand.BRAND.short} Error: ${em}`);
    }
  }
}

let activeHost = null;

async function dockAgentInRightSecondarySidebar() {
  try {
    // Move our dedicated Reef Agent view into VSCodium's native Right Secondary Side Bar (Auxiliary Bar)
    // so Explorer stays on the Left, Code Editor stays in the Center, and Reef AI stays permanently on the Right!
    await vscode.commands.executeCommand("vscode.moveViews", {
      viewIds: ["reef.workbenchView"],
      destinationId: "workbench.panel.chat",
    });
  } catch {}
  try {
    await vscode.commands.executeCommand("reef.workbenchView.focus");
  } catch {}
  try {
    // Keep Explorer visible on the Left Primary Side Bar so 3 panes are immediately ready!
    await vscode.commands.executeCommand("workbench.view.explorer");
  } catch {}
}

function activate(context) {
  const host = new ReefWorkbenchHost(context);
  activeHost = host;
  host.startUiDriverBridgeIfEnabled();
  host.startReefyBridge().catch(() => {});
  let editorTabPanel = null;

  const provider = {
    resolveWebviewView(webviewView) {
      host.attachWebview(webviewView.webview);
      webviewView.onDidDispose(() => host.views.delete(webviewView.webview));
    },
  };

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("reef.workbenchView", provider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  const focusRightSidebar = async () => {
    await dockAgentInRightSecondarySidebar();
    try {
      await vscode.commands.executeCommand("reef.workbenchView.focus");
    } catch {}
  };

  const openEditorTab = () => {
    if (editorTabPanel) {
      editorTabPanel.reveal(vscode.ViewColumn.Beside);
      return editorTabPanel;
    }
    editorTabPanel = vscode.window.createWebviewPanel(
      "reef.rightPanel",
      brand.BRAND.short,
      vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    host.attachWebview(editorTabPanel.webview);
    editorTabPanel.onDidDispose(() => {
      host.views.delete(editorTabPanel.webview);
      editorTabPanel = null;
    });
    return editorTabPanel;
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("reef.openRightPanel", focusRightSidebar),
    vscode.commands.registerCommand("reef.openInEditorTab", openEditorTab),
    vscode.commands.registerCommand("reef.openApiKeySetup", async () => {
      host.openSettingsPanel("keys");
    }),
    vscode.commands.registerCommand("reef.openThemePicker", async () => {
      host.openSettingsPanel("appearance");
    }),
    vscode.commands.registerCommand("reef.openReefySettings", async () => {
      host.openSettingsPanel("reefy");
    }),
    vscode.commands.registerCommand("reef.newChat", async () => {
      await focusRightSidebar();
      setTimeout(() => host.postAll({ type: "newChat" }), 200);
    }),
    vscode.commands.registerCommand("reef.askSelection", async () => {
      const ed = vscode.window.activeTextEditor;
      const sel = ed ? ed.document.getText(ed.selection) : "";
      await focusRightSidebar();
      if (sel) {
        const rel = path.relative(getWorkspaceRoot(), ed.document.fileName).replace(/\\/g, "/");
        setTimeout(
          () =>
            host.postAll({
              type: "prefillPrompt",
              prompt: `Inspect and explain/fix this selection from ${rel}:\n\`\`\`\n${sel}\n\`\`\``,
            }),
          250
        );
      }
    }),
    vscode.commands.registerCommand("reef.addSelection", async () => {
      const ed = vscode.window.activeTextEditor;
      await focusRightSidebar();
      if (ed && ed.document && ed.document.uri && ed.document.uri.scheme === "file") {
        const ws = getWorkspaceRoot();
        const fp = ed.document.fileName;
        const rel = isPathInsideRoot(fp, ws) ? path.relative(ws, fp).replace(/\\/g, "/") : fp;
        const selText = ed.document.getText(ed.selection);
        setTimeout(() => {
          host.postAll({
            type: "attachmentAdded",
            attachment: {
              name: path.basename(fp),
              isImage: false,
              relPath: rel,
              ext: path.extname(fp).replace(/^\./, "").toLowerCase(),
            },
          });
          if (selText) {
            host.postAll({
              type: "activeEditorContext",
              file: rel,
              lineStart: ed.selection.start.line + 1,
              lineEnd: ed.selection.end.line + 1,
              selection: selText.slice(0, 1200),
            });
          }
        }, 200);
      }
    }),
    vscode.commands.registerCommand("reef.fixProblems", async () => {
      await focusRightSidebar();
      setTimeout(
        () =>
          host.postAll({
            type: "prefillPrompt",
            prompt: "Inspect workspace diagnostics and fix all compiler/linter errors cleanly.",
          }),
        250
      );
    }),
    vscode.commands.registerCommand("reef.companion.roamToChat", async () =>
      host.roamCompanion("chat", null, { revealPane: false })
    ),
    vscode.commands.registerCommand("reef.companion.roamToExplorer", async () =>
      host.roamCompanion("explorer", null, { revealPane: false })
    ),
    vscode.commands.registerCommand("reef.companion.roamToEditor", async () =>
      host.roamCompanion("editor", null, { revealPane: false })
    )
  );

  // Track active code editor & selection live (1-click context pill)
  const pushActiveEditor = () => {
    const ed = vscode.window && vscode.window.activeTextEditor;
    if (!ed || !ed.document || !ed.document.uri || ed.document.uri.scheme !== "file") {
      host.updateCompanionState({ activeFile: "", lineStart: 1, lineEnd: 1 });
      host.postAll({ type: "activeEditorContext", file: "" });
      return;
    }
    const ws = getWorkspaceRoot();
    const fp = ed.document.fileName;
    const rel = isPathInsideRoot(fp, ws) ? path.relative(ws, fp).replace(/\\/g, "/") : path.basename(fp);
    const hasSel = ed.selection && !ed.selection.isEmpty;
    const sel = hasSel ? ed.document.getText(ed.selection).slice(0, 1200) : "";
    const lineStart = ed.selection ? ed.selection.start.line + 1 : 1;
    const lineEnd = ed.selection ? ed.selection.end.line + 1 : 1;
    host.updateCompanionState({ activeFile: rel, lineStart, lineEnd });
    host.postAll({
      type: "activeEditorContext",
      file: rel,
      lineStart,
      lineEnd,
      selection: sel,
    });
  };
  if (vscode.window && typeof vscode.window.onDidChangeActiveTextEditor === "function") {
    context.subscriptions.push(
      vscode.window.onDidChangeActiveTextEditor((ed) => {
        pushActiveEditor();
        if (ed) host.reviewController.decorateEditor(ed);
      }),
      vscode.window.onDidChangeTextEditorSelection(() => pushActiveEditor())
    );
  }

  // W-13: Register Interactive Visual Hunk Review CodeLens & live edit refresh
  if (vscode.languages && typeof vscode.languages.registerCodeLensProvider === "function") {
    context.subscriptions.push(
      vscode.languages.registerCodeLensProvider({ scheme: "file" }, host.reviewController),
      vscode.commands.registerCommand("reef.reviewKeepHunk", (absKey, idx) =>
        host.reviewController.keepHunk(absKey, idx)
      ),
      vscode.commands.registerCommand("reef.reviewDiscardHunk", (absKey, idx) =>
        host.reviewController.discardHunk(absKey, idx)
      ),
      vscode.commands.registerCommand("reef.reviewKeepFile", (absKey) =>
        host.reviewController.keepFile(absKey)
      ),
      vscode.commands.registerCommand("reef.reviewDiscardFile", (absKey) =>
        host.reviewController.discardFile(absKey)
      ),
      vscode.commands.registerCommand("reef.reviewSideBySideDiff", (absKey) =>
        host.reviewController.openSideBySideDiff(absKey)
      ),
      vscode.commands.registerCommand("reef.reviewJumpLine", async (uri, lineNum) => {
        try {
          const doc = await vscode.workspace.openTextDocument(uri);
          const ed = await vscode.window.showTextDocument(doc, {
            viewColumn: vscode.ViewColumn.One,
            preview: false,
          });
          const ln = Math.max(0, Math.min(Number(lineNum || 0), Math.max(0, doc.lineCount - 1)));
          const r = new vscode.Range(ln, 0, ln, 0);
          ed.selection = new vscode.Selection(ln, 0, ln, 0);
          ed.revealRange(r, vscode.TextEditorRevealType ? vscode.TextEditorRevealType.InCenter : 2);
        } catch {}
      })
    );
  }

  // W-12: Register Settings-Only Optional Inline Ghost-Text Provider (0 hotkeys, default OFF)
  if (vscode.workspace && typeof vscode.workspace.onDidChangeTextDocument === "function") {
    context.subscriptions.push(
      vscode.workspace.onDidChangeTextDocument((ev) => {
        if (!ev || !ev.document) return;
        if (host.fimController && host.fimController.enabled) {
          host.fimController.noteDocumentChange(ev.document.uri.toString(), ev.contentChanges);
        }
        const activeEd = vscode.window && vscode.window.activeTextEditor;
        if (activeEd && activeEd.document === ev.document) {
          host.reviewController.decorateEditor(activeEd);
          host.reviewController._onDidChangeCodeLenses.fire();
        }
      })
    );
  }
  if (vscode.languages && typeof vscode.languages.registerInlineCompletionItemProvider === "function") {
    context.subscriptions.push(
      vscode.languages.registerInlineCompletionItemProvider(
        { pattern: "**" },
        {
          async provideInlineCompletionItems(document, position, _context, token) {
            if (!host.fimController || !host.fimController.enabled) return [];
            const startLine = Math.max(0, position.line - 120);
            const endLine = Math.min(Math.max(0, document.lineCount - 1), position.line + 40);
            const prefix = document.getText(new vscode.Range(startLine, 0, position.line, position.character));
            const suffix = document.getText(
              new vscode.Range(
                position.line,
                position.character,
                endLine,
                document.lineAt(endLine).text.length
              )
            );
            const curLine = document.lineAt(position.line).text;
            const linePrefix = curLine.slice(0, position.character);
            const lineSuffix = curLine.slice(position.character);
            const prevLineText = position.line > 0 ? document.lineAt(position.line - 1).text : "";
            const completion = await host.fimController.requestCompletion({
              docId: document.uri.toString(),
              scheme: document.uri.scheme,
              filePath: document.fileName,
              languageId: document.languageId,
              prefix,
              suffix,
              linePrefix,
              lineSuffix,
              prevLineText,
              token,
            });
            if (!completion) return [];
            return [new vscode.InlineCompletionItem(completion, new vscode.Range(position, position))];
          },
        }
      )
    );
  }

  // Auto-dock Reef AI cleanly into the Right Secondary Side Bar (separate from Explorer & Code Editor)
  const titleCfg = vscode.workspace.getConfiguration("window").get("title") || "";
  if (String(titleCfg).includes("Reef") || process.env.REEF_UI_DRIVER_PORT) {
    setTimeout(() => {
      dockAgentInRightSecondarySidebar();
      pushActiveEditor();
      // Sync live window taskbar icon & IDE colors to match saved theme (NEVER overwrite Desktop shortcuts on boot!)
      ensureDaemonRunning().then((st) => {
        const tid = (st.caps && st.caps.ui_theme) || "obsidian";
        const acc = (st.caps && st.caps.ui_accent) || "";
        const bg = (st.caps && st.caps.ui_bg) || "";
        const style = (st.caps && st.caps.ui_style) || "standard";
        if (activeHost && st.caps) {
          activeHost.syncWorkbenchColorsIfDrifted(brand.resolveTheme(tid, acc, bg, style)).catch(() => {});
        }
        iconEngine.syncAllAppIcons({
          repoRoot: resolveConfigRoot(),
          extensionDir: context.extensionUri ? context.extensionUri.fsPath : "",
          themeId: tid,
          customAccent: acc,
          updateLiveWindow: true,
          syncDesktopShortcut: false,
        });
      }).catch(() => {});
    }, process.env.REEF_UI_DRIVER_PORT ? 350 : 900);
  }
}

function deactivate() {
  if (activeHost) {
    activeHost.dispose();
    activeHost = null;
  }
}

function buildArtifactPreviewHtml(title, fullPath, rawMd, requestApproval, themeObj) {
  const t = themeObj || brand.THEMES.obsidian;
  const nonce = crypto.randomBytes(12).toString("base64");
  const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src data:;`;
  const body = formatter.renderRichMarkdown(rawMd);
  const approvalHtml = requestApproval
    ? `<div class="approval-bar">
        <span>Approval Requested — review before execution proceeds</span>
        <div class="btns">
          <button class="btn primary" id="btnApprove">Proceed / Approve</button>
          <button class="btn" id="btnChanges">Request Changes</button>
          <button class="btn" id="btnRaw">Source</button>
        </div>
      </div>`
    : `<div class="approval-bar neutral">
        <span>${formatter.escHtml(fullPath)}</span>
        <button class="btn" id="btnRaw">Open Source</button>
      </div>`;
  return `<!DOCTYPE html>
<html lang="en" data-ui-style="${t.uiStyle || "standard"}" data-theme-kind="${t.kind || "dark"}">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<title>${formatter.escHtml(title)}</title>
<style>
  :root {
    --bg:${t.bg}; --panel:${t.panel}; --card:${t.card}; --subcard:${t.subcard};
    --border:${t.border}; --border-hi:${t.borderHi}; --accent:${t.accent};
    --sky:${t.sky}; --sky-bright:${t.skyBright}; --text:${t.text}; --text-bright:${t.textBright}; --muted:${t.muted};
  }
  html[data-ui-style="pixel"] .doc,
  html[data-ui-style="pixel"] .btn,
  html[data-ui-style="pixel"] .code-card,
  html[data-ui-style="pixel"] .md-table-wrap,
  html[data-ui-style="pixel"] .mermaid-box,
  html[data-ui-style="pixel"] .alert-box { border-radius:0!important; border-width:2px!important; box-shadow:3px 3px 0 rgba(0,0,0,0.52); }
  body { background:var(--bg); color:var(--text); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif; margin:0; padding:0; line-height:1.6; }
  .approval-bar { position:sticky; top:0; z-index:10; display:flex; align-items:center; justify-content:space-between; gap:10px; padding:10px 18px; background:var(--card); border-bottom:1px solid var(--accent); font-size:12.5px; color:var(--sky); }
  .approval-bar.neutral { background:var(--panel); border-bottom-color:var(--border); color:var(--muted); }
  .btns { display:flex; gap:8px; }
  .btn { background:var(--subcard); border:1px solid var(--border); color:var(--text-bright); padding:5px 11px; border-radius:6px; cursor:pointer; font-size:12px; font-weight:600; }
  .btn:hover { border-color:var(--border-hi); }
  .btn.primary { background:var(--accent); border-color:var(--accent); color:${t.accentFg || "#ffffff"}; }
  .doc { max-width:920px; margin:20px auto; padding:24px 28px; background:var(--panel); border:1px solid var(--border); border-radius:10px; }
  h1,h2,h3,h4 { color:var(--text-bright); margin:14px 0 8px; }
  .md-p { margin:0 0 10px; }
  .md-list { margin:4px 0 10px; padding-left:20px; }
  .md-table-wrap { overflow-x:auto; margin:10px 0; border:1px solid var(--border); border-radius:8px; }
  .md-table { width:100%; border-collapse:collapse; font-size:12.5px; }
  .md-table th { background:var(--card); color:var(--text-bright); padding:8px 11px; border-bottom:1px solid var(--border-hi); }
  .md-table td { padding:7px 11px; border-bottom:1px solid var(--border); }
  .code-card { margin:10px 0; border:1px solid var(--border); border-radius:8px; background:${t.codeBg}; overflow:hidden; }
  .code-hd { display:flex; justify-content:space-between; align-items:center; padding:5px 10px; background:${t.codeHd}; border-bottom:1px solid var(--border); font-size:11px; color:var(--muted); }
  .code-lang { font-family:"Cascadia Code",Consolas,monospace; font-weight:600; color:var(--sky); }
  .code-btn { background:transparent; border:1px solid transparent; color:var(--muted); padding:1px 6px; border-radius:4px; font-size:10.5px; cursor:pointer; }
  .code-btn:hover { background:var(--subcard); color:var(--text-bright); }
  .code-card pre { margin:0; padding:11px 13px; overflow-x:auto; font-family:"Cascadia Code",Consolas,monospace; font-size:12px; }
  code { background:var(--subcard); padding:1px 5px; border-radius:4px; font-family:"Cascadia Code",Consolas,monospace; font-size:12px; }
  .code-card pre code { background:transparent; padding:0; }
  .tok-kw { color:#60a5fa; font-weight:600; } .tok-type { color:#38bdf8; } .tok-key { color:#93c5fd; }
  .tok-str { color:#4ade80; } .tok-num { color:#fbbf24; } .tok-bool { color:#c084fc; font-weight:600; }
  .tok-cmt { color:#64748b; font-style:italic; } .tok-attr { color:#c4b5fd; }
  .tok-diff-add { display:block; background:rgba(34,197,94,0.14); color:#86efac; }
  .tok-diff-del { display:block; background:rgba(239,68,68,0.14); color:#fca5a5; }
  .mermaid-box { border:1px solid var(--accent); border-radius:8px; background:var(--bg); margin:12px 0; overflow:hidden; padding-bottom:6px; }
  .mermaid-hd { display:flex; justify-content:space-between; align-items:center; background:var(--card); color:var(--sky); font-size:11px; font-weight:700; padding:5px 12px; }
  .alert-box { margin:8px 0; padding:8px 12px; border-radius:6px; border-left:3px solid var(--sky-bright); background:var(--card); }
  .alert-box.tip { border-left-color:#22c55e; }
  .alert-box.important { border-left-color:#a78bfa; }
  .alert-box.warning { border-left-color:#f59e0b; }
  .alert-box.caution { border-left-color:#ef4444; }
  .alert-title { font-weight:700; font-size:11px; text-transform:uppercase; margin-bottom:2px; }
  .math-inline { font-family:"Cambria Math",Georgia,serif; font-style:italic; color:var(--sky); }
  .math-block { font-family:"Cambria Math",Georgia,serif; background:var(--bg); border:1px solid var(--border); border-radius:6px; padding:10px; margin:8px 0; text-align:center; color:var(--text-bright); font-size:14px; }
  .file-chip { display:inline-flex; align-items:center; gap:5px; padding:1px 6px; border-radius:5px; background:var(--card); border:1px solid var(--border-hi); color:var(--sky); font-family:"Cascadia Code",Consolas,monospace; font-size:11.5px; cursor:pointer; }
  hr { border:none; border-top:1px solid var(--border); margin:14px 0; }
</style>
</head>
<body>
  ${approvalHtml}
  <div class="doc">${body}</div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const a = document.getElementById("btnApprove");
    if (a) a.addEventListener("click", () => vscode.postMessage({ type: "approve" }));
    const c = document.getElementById("btnChanges");
    if (c) c.addEventListener("click", () => vscode.postMessage({ type: "requestChanges" }));
    const r = document.getElementById("btnRaw");
    if (r) r.addEventListener("click", () => vscode.postMessage({ type: "openRaw" }));
    document.querySelectorAll(".file-link").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        vscode.postMessage({ type: "openLink", path: el.dataset.href, line: el.dataset.line });
      });
    });
    document.querySelectorAll(".copy-code-btn").forEach((b) => {
      b.addEventListener("click", () => {
        vscode.postMessage({ type: "copyText", text: decodeURIComponent(b.dataset.raw || "") });
        b.textContent = "Copied!";
        setTimeout(() => { b.textContent = "Copy"; }, 1200);
      });
    });
  </script>
</body>
</html>`;
}

module.exports = {
  activate,
  deactivate,
  ReefWorkbenchHost,
  readSystemConfigSync,
  getWorkspaceRoot,
  getNeutralScratchWorkspace,
  isEmptyWorkspaceWindow,
  buildWorkbenchHtml,
  buildSettingsPanelHtml: settingsPanel.buildSettingsPanelHtml,
  buildArtifactPreviewHtml,
  renderArtifactMarkdown: formatter.renderRichMarkdown,
  renderMermaidSvg: formatter.renderMermaidSvg,
  formatter,
  brand,
  iconEngine,
  fimProvider,
  inlineReview,
};
