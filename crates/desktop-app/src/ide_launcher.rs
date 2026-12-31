use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub const IDE_BRAND_NAME: &str = "Reef";

fn base64_unpadded(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        }
    }
    out
}

pub struct IdeLaunchReport {
    pub host_binary: PathBuf,
    pub user_data_dir: PathBuf,
    pub extensions_dir: PathBuf,
    pub target_workspace: PathBuf,
    pub pid: u32,
}

/// Detects the IDE host binary.
/// Priority 1: Self-contained portable Reef runtime inside `<repo>/ide-runtime/`
///             (100% independent of any system VS Code installation, freely copyable/cloneable!).
/// Priority 2: Explicit `REEF_IDE_HOST_EXE` env override.
/// Priority 3: Fallback to system VSCodium / VS Code if `ide-runtime/` has not been installed yet.
pub fn detect_vscode_host_binary(repo_root: &Path) -> (Option<PathBuf>, bool) {
    let local_runtime = repo_root.join("ide-runtime");
    for name in ["Reef.exe", "VSCodium.exe", "Code.exe"] {
        let p = local_runtime.join(name);
        if p.is_file() {
            return (Some(p), true);
        }
    }
    if let Ok(explicit) = std::env::var("REEF_IDE_HOST_EXE") {
        let p = PathBuf::from(explicit.trim());
        if p.is_file() {
            return (Some(p), false);
        }
    }
    let mut candidates = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let l = PathBuf::from(local);
        candidates.push(l.join(r"Programs\VSCodium\VSCodium.exe"));
        candidates.push(l.join(r"Programs\Microsoft VS Code\Code.exe"));
    }
    candidates.push(PathBuf::from(r"C:\Program Files\VSCodium\VSCodium.exe"));
    candidates.push(PathBuf::from(r"C:\Program Files\Microsoft VS Code\Code.exe"));
    (candidates.into_iter().find(|p| p.is_file()), false)
}

pub fn default_ide_profile_root(repo_root: &Path, use_portable_runtime: bool) -> PathBuf {
    if use_portable_runtime {
        return repo_root.join("ide-runtime").join("data");
    }
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Reef")
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let dst_path = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&entry.path(), &dst_path)?;
        } else {
            std::fs::copy(entry.path(), dst_path)?;
        }
    }
    Ok(())
}

/// Applies idempotent Reef chrome patches to the portable runtime:
/// 1. Hides the redundant Auxiliary Bar top header strip ("REEF" [Maximize] [X])
///    so the Agent Chat starts flush at the top of the right-hand pane.
/// 2. Styles the top-left corner Coral icon & empty editor Coral watermark with CSS mask +
///    `var(--vscode-activityBar-activeBorder)` so BOTH change RGB live in 0ms, plus native
///    `body.reef-style-pixel` 2D Pixel IDE CSS rules across Explorer, Editor Tabs & Status Bar.
/// 3. Syncs Reefy SDK v6.5 assets & `reefy-stage.mjs` into `workbench/reefy/`, injects the
///    module script tag into `workbench.html`, and updates SHA-256 checksums in `product.json`
///    for BOTH `workbench.desktop.main.css` and `workbench.html` (0 corrupt-install warnings!).
/// 4. Installs `reef-icon-hook.mjs` into Electron's main entry (`out/main.js`) so
///    `BrowserWindow.setIcon(...)` updates the live Windows Taskbar + Alt+Tab icon on RGB change
///    AND pushes `reefy-bridge.json` WebSocket coordinates to every open Reef window!
pub fn patch_portable_runtime_chrome(repo_root: &Path) {
    let rt_app = repo_root.join("ide-runtime").join("resources").join("app");
    if !rt_app.is_dir() {
        return;
    }

    // 1. Patch workbench.desktop.main.css idempotently (BEFORE updating product.json checksum!)
    let css_path = rt_app
        .join("out")
        .join("vs")
        .join("workbench")
        .join("workbench.desktop.main.css");
    let mut patched_css_hash: Option<String> = None;
    if let Ok(css_raw) = std::fs::read_to_string(&css_path) {
        const START: &str = "/* REEF_NATIVE_CHROME_START */";
        const END: &str = "/* REEF_NATIVE_CHROME_END */";
        let coral_svg_enc = "data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2040%2040%27%3E%3Cpath%20fill%3D%27black%27%20d%3D%27M19.582%208.546a1.467%201.467%200%200%200-.441%202.032c2.426%203.757%202.999%206.591%202.751%209.075-1.004%204.756-3.187%205.72-5.095%205.72-1.862%200-1.363-3.065.036-3.962.836-.522%201.907-.861%202.728-.861.814%200%201.474-.658%201.474-1.469%200-.812-.66-1.47-1.474-1.47-.959%200-1.901.202-2.779.545.179-.847.245-1.762.013-2.735-.352-1.478-1.366-2.889-3.127-4.257a1.478%201.478%200%200%200-2.069.256c-.5.64-.384%201.564.258%202.062%201.435%201.115%201.909%201.94%202.071%202.618.162.679.031%201.408-.294%202.409-.416%201.348-.899%202.553-1.11%203.707-.105.568-.114%201.187-.14%201.681-1.034-1.007-1.438-2.337-1.438-4.279a1.473%201.473%200%200%200-2.947%200c0%202.653.776%205.178%202.856%206.862%201.882%201.794%206.67%201.131%206.67%204.01%200%20.813%201.189%201.208%202.003%201.208.835%200%201.885-.558%201.885-1.208%200-3.267%203.443-5.252%209.111-5.244a1.47%201.47%200%201%200%20.004-2.94c-.388-.001-.765.013-1.138.035.634-1.49.915-3.131.857-4.903a1.472%201.472%200%200%200-1.522-1.421%201.471%201.471%200%200%200-1.425%201.518c.077%202.32-.01%204.392-1.739%205.484-.491.311-1.063.58-1.605.58.421-1.144.739-2.352.869-3.654.083-.831.092-1.818-.003-2.585-.147-1.188-.325-2.535.126-3.55.405-.874%201.313-1.24%202.646-1.24a1.472%201.472%200%201%200%200-2.941c-1.981%200-3.482%201.042-4.333%202.301a24.87%2024.87%200%200%200-1.642-2.943%201.471%201.471%200%200%200-1.501-.651%201.462%201.462%200%200%200-.536.21z%27%2F%3E%3C%2Fsvg%3E";
        let reef_block = format!(
            "\n{START}\n\
.monaco-workbench .part.auxiliarybar > .title,\n\
.monaco-workbench .part.auxiliarybar.pane-composite-part > .composite.title,\n\
.monaco-workbench .part.auxiliarybar .pane-header {{ display:none!important; }}\n\
.monaco-workbench .part.auxiliarybar {{ display:flex!important; flex-direction:column!important; height:100%!important; background:var(--vscode-sideBar-background, #0e1015)!important; }}\n\
.monaco-workbench .part.auxiliarybar > .content {{ flex:1 1 auto!important; height:100%!important; }}\n\
.monaco-workbench .part.auxiliarybar > .content .split-view-view.visible {{ top:0!important; height:100%!important; }}\n\
.monaco-workbench .part.auxiliarybar > .content .split-view-view.visible > .pane,\n\
.monaco-workbench .part.auxiliarybar > .content .split-view-view.visible > .pane > .pane-body {{ height:100%!important; }}\n\
.monaco-workbench .part.titlebar > .titlebar-container > .titlebar-left > .window-appicon:not(.codicon) {{ background-image:none!important; display:flex!important; align-items:center!important; justify-content:center!important; }}\n\
.monaco-workbench .part.titlebar > .titlebar-container > .titlebar-left > .window-appicon:not(.codicon)::before {{ content:\"\"!important; position:absolute!important; width:22px!important; height:22px!important; border-radius:6px!important; background:color-mix(in srgb, var(--vscode-activityBar-activeBorder, #2563eb) 16%, var(--vscode-titleBar-activeBackground, #0e1015))!important; border:1px solid color-mix(in srgb, var(--vscode-activityBar-activeBorder, #2563eb) 55%, transparent)!important; box-sizing:border-box!important; }}\n\
.monaco-workbench .part.titlebar > .titlebar-container > .titlebar-left > .window-appicon:not(.codicon)::after {{ content:\"\"!important; position:relative!important; width:16px!important; height:16px!important; background-color:var(--vscode-activityBar-activeBorder, #2563eb)!important; -webkit-mask-image:url(\"{coral_svg_enc}\")!important; -webkit-mask-size:contain!important; -webkit-mask-repeat:no-repeat!important; -webkit-mask-position:center!important; mask-image:url(\"{coral_svg_enc}\")!important; mask-size:contain!important; mask-repeat:no-repeat!important; mask-position:center!important; }}\n\
.monaco-workbench .part.editor > .content .editor-group-container .editor-group-watermark .letterpress {{ background-image:none!important; background-color:color-mix(in srgb, var(--vscode-activityBar-activeBorder, #2563eb) 22%, transparent)!important; -webkit-mask-image:url(\"{coral_svg_enc}\")!important; -webkit-mask-size:contain!important; -webkit-mask-repeat:no-repeat!important; -webkit-mask-position:center!important; mask-image:url(\"{coral_svg_enc}\")!important; mask-size:contain!important; mask-repeat:no-repeat!important; mask-position:center!important; }}\n\
body.reef-style-pixel .monaco-workbench,\n\
body.reef-style-pixel .monaco-workbench .part.sidebar,\n\
body.reef-style-pixel .monaco-workbench .part.activitybar,\n\
body.reef-style-pixel .monaco-workbench .part.titlebar,\n\
body.reef-style-pixel .monaco-workbench .part.statusbar,\n\
body.reef-style-pixel .monaco-workbench .part.panel,\n\
body.reef-style-pixel .monaco-workbench .tabs-container .tab,\n\
body.reef-style-pixel .monaco-workbench .monaco-button,\n\
body.reef-style-pixel .monaco-workbench .monaco-inputbox,\n\
body.reef-style-pixel .monaco-workbench .quick-input-widget,\n\
body.reef-style-pixel .monaco-workbench .monaco-menu,\n\
body.reef-style-pixel .monaco-workbench .monaco-list-row {{ border-radius:0!important; }}\n\
body.reef-style-pixel .monaco-workbench .part.titlebar > .titlebar-container > .titlebar-left > .window-appicon:not(.codicon)::before {{ border-radius:0!important; border-width:2px!important; box-shadow:2px 2px 0 rgba(0,0,0,0.55)!important; }}\n\
body.reef-style-pixel .monaco-workbench .part.sidebar {{ border-right:2px solid var(--vscode-sideBar-border, #363e4f)!important; }}\n\
body.reef-style-pixel .monaco-workbench .part.auxiliarybar {{ border-left:2px solid var(--vscode-sideBar-border, #363e4f)!important; }}\n\
body.reef-style-pixel .monaco-workbench .part.panel {{ border-top:2px solid var(--vscode-panel-border, #363e4f)!important; }}\n\
body.reef-style-pixel .monaco-workbench .part.statusbar {{ border-top:2px solid var(--vscode-statusBar-border, #363e4f)!important; font-family:\"Cascadia Code\",\"Consolas\",monospace!important; letter-spacing:0.03em!important; }}\n\
body.reef-style-pixel .monaco-workbench .part.titlebar {{ border-bottom:2px solid var(--vscode-titleBar-border, #363e4f)!important; font-family:\"Cascadia Code\",\"Consolas\",monospace!important; }}\n\
body.reef-style-pixel .monaco-workbench .tabs-container .tab {{ border-right:2px solid var(--vscode-tab-border, #232833)!important; font-family:\"Cascadia Code\",\"Consolas\",monospace!important; }}\n\
body.reef-style-pixel .monaco-workbench .tabs-container .tab.active {{ box-shadow:inset 0 2px 0 var(--vscode-activityBar-activeBorder, #2563eb)!important; }}\n\
body.reef-style-pixel .monaco-workbench .monaco-button {{ border:2px solid var(--vscode-contrastBorder, rgba(255,255,255,0.22))!important; box-shadow:2px 2px 0 rgba(0,0,0,0.55)!important; font-family:\"Cascadia Code\",\"Consolas\",monospace!important; }}\n\
body.reef-style-pixel .monaco-workbench .quick-input-widget,\n\
body.reef-style-pixel .monaco-workbench .context-view .monaco-menu {{ border:2px solid var(--vscode-activityBar-activeBorder, #2563eb)!important; box-shadow:4px 4px 0 rgba(0,0,0,0.65)!important; }}\n\
body.reef-style-pixel .monaco-workbench .part.editor > .content .editor-group-container.empty {{ background-image:radial-gradient(color-mix(in srgb, var(--vscode-editor-foreground, #ffffff) 5%, transparent) 1px, transparent 1px)!important; background-size:8px 8px!important; }}\n\
{END}\n"
        );
        let stripped = if let (Some(s), Some(e)) = (css_raw.find(START), css_raw.find(END)) {
            format!("{}{}", css_raw[..s].trim_end(), &css_raw[e + END.len()..])
        } else {
            css_raw
        };
        let patched = format!("{stripped}{reef_block}");
        if std::fs::write(&css_path, patched.as_bytes()).is_ok() {
            let digest = Sha256::digest(patched.as_bytes());
            patched_css_hash = Some(base64_unpadded(&digest));
        }
    }

    // 1b. Sync Reefy native workbench overlay files & inject module tag into workbench.html (idempotent!)
    let wb_dir = rt_app
        .join("out")
        .join("vs")
        .join("code")
        .join("electron-browser")
        .join("workbench");
    let reefy_src = repo_root
        .join("ide-extensions")
        .join("reef-workbench")
        .join("reefy");
    if reefy_src.is_dir() && wb_dir.is_dir() {
        let _ = copy_dir_recursive(&reefy_src, &wb_dir.join("reefy"));
    }
    let wb_html_path = wb_dir.join("workbench.html");
    let mut patched_html_hash: Option<String> = None;
    if let Ok(html_raw) = std::fs::read_to_string(&wb_html_path) {
        const H_START: &str = "<!-- REEF_REEFY_START -->";
        const H_END: &str = "<!-- REEF_REEFY_END -->";
        let tag = format!("{H_START}\n\t<script src=\"./reefy/reefy-stage.mjs\" type=\"module\"></script>\n\t{H_END}");
        let cleaned = if let (Some(s), Some(e)) = (html_raw.find(H_START), html_raw.find(H_END)) {
            format!("{}{}", html_raw[..s].trim_end(), &html_raw[e + H_END.len()..])
        } else {
            html_raw
        };
        let updated_html = if let Some(idx) = cleaned.rfind("</html>") {
            format!("{}\n\t{}\n</html>", cleaned[..idx].trim_end(), tag)
        } else {
            format!("{cleaned}\n{tag}\n")
        };
        if std::fs::write(&wb_html_path, updated_html.as_bytes()).is_ok() {
            let digest = Sha256::digest(updated_html.as_bytes());
            patched_html_hash = Some(base64_unpadded(&digest));
        }
    }

    // 2. Rebrand product.json cleanly to Reef AND keep CSS + HTML checksums in sync (ZERO "corrupt installation" banner!)
    let prod_path = rt_app.join("product.json");
    if let Ok(raw) = std::fs::read_to_string(&prod_path) {
        if let Ok(mut val) = serde_json::from_str::<Value>(&raw) {
            if let Some(obj) = val.as_object_mut() {
                let mut changed = false;
                let desired_fields = [
                    ("nameShort", "Reef"),
                    ("nameLong", "Reef"),
                    ("applicationName", "reef"),
                    ("dataFolderName", ".reef"),
                    ("urlProtocol", "reef"),
                    ("win32DirName", "Reef"),
                    ("win32NameVersion", "Reef"),
                    ("win32AppUserModelId", "Reef.IDE"),
                    ("win32MutexName", "reef"),
                    ("win32RegValueName", "Reef"),
                    ("win32ShellNameShort", "Reef"),
                ];
                for (k, v) in desired_fields {
                    if obj.get(k).and_then(Value::as_str) != Some(v) {
                        obj.insert(k.into(), json!(v));
                        changed = true;
                    }
                }
                if let Some(ck) = obj.get_mut("checksums").and_then(Value::as_object_mut) {
                    if let Some(hash) = patched_css_hash.as_deref() {
                        const CSS_KEY: &str = "vs/workbench/workbench.desktop.main.css";
                        if ck.get(CSS_KEY).and_then(Value::as_str) != Some(hash) {
                            ck.insert(CSS_KEY.into(), json!(hash));
                            changed = true;
                        }
                    }
                    if let Some(hash) = patched_html_hash.as_deref() {
                        const HTML_KEY: &str = "vs/code/electron-browser/workbench/workbench.html";
                        if ck.get(HTML_KEY).and_then(Value::as_str) != Some(hash) {
                            ck.insert(HTML_KEY.into(), json!(hash));
                            changed = true;
                        }
                    }
                }
                if changed {
                    if let Ok(pretty) = serde_json::to_string_pretty(&val) {
                        let _ = std::fs::write(&prod_path, pretty);
                    }
                }
            }
        }
    }

    // 3. Install native Electron Taskbar RGB Icon + Reefy Bridge Hook (out/reef-icon-hook.mjs imported by out/main.js)
    let out_dir = rt_app.join("out");
    let hook_path = out_dir.join("reef-icon-hook.mjs");
    let hook_js = r#"// Reef Native Electron Live RGB Taskbar Icon + Reefy Workbench Bridge + OS Desktop Notification Hook
import { app, BrowserWindow, nativeImage, Notification } from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rtRoot = path.resolve(__dirname, "..", "..", "..");
const dataDir = path.join(rtRoot, "data");
const signalPath = path.join(dataDir, "reef-icon-signal.json");
const notifySignalPath = path.join(dataDir, "reef-notify-signal.json");
const reefyBridgePath = path.join(dataDir, "reefy-bridge.json");
const reefyBridgesPath = path.join(dataDir, "reefy-bridges.json");
const fallbackIco = path.join(dataDir, "reef-app.ico");
const fallbackPng = path.join(dataDir, "reef-app.png");
const win32CodeIco = path.resolve(__dirname, "..", "resources", "win32", "code.ico");
const appAssetIco = path.resolve(rtRoot, "..", "assets", "reef-icon.ico");
const appAssetPng = path.resolve(rtRoot, "..", "assets", "reef-icon.png");

const REEF_AUMID = "Reef.IDE";
try {
  if (process.platform === "win32" && typeof app.setAppUserModelId === "function") {
    app.setAppUserModelId(REEF_AUMID);
  }
} catch {}

// Ensure HKCU AppUserModelId is registered so Windows 10/11 Action Center always displays native Reef toasts
function ensureWindowsAumidRegistered() {
  if (process.platform !== "win32") return;
  try {
    const key = `HKCU\\Software\\Classes\\AppUserModelId\\${REEF_AUMID}`;
    const iconUri = [fallbackPng, appAssetPng, fallbackIco, appAssetIco].find((p) => p && fs.existsSync(p)) || "";
    execFile("reg.exe", ["add", key, "/v", "DisplayName", "/t", "REG_SZ", "/d", "Reef", "/f"], { windowsHide: true }, () => {});
    if (iconUri) {
      execFile("reg.exe", ["add", key, "/v", "IconUri", "/t", "REG_SZ", "/d", iconUri, "/f"], { windowsHide: true }, () => {});
    }
  } catch {}
}
ensureWindowsAumidRegistered();

function resolveIconCandidates() {
  const out = [];
  try {
    if (fs.existsSync(signalPath)) {
      const sig = JSON.parse(fs.readFileSync(signalPath, "utf8"));
      if (sig && sig.icoPath && fs.existsSync(sig.icoPath)) out.push(sig.icoPath);
      if (sig && sig.pngPath && fs.existsSync(sig.pngPath)) out.push(sig.pngPath);
    }
  } catch {}
  for (const p of [fallbackIco, fallbackPng, win32CodeIco, appAssetIco, appAssetPng]) {
    if (p && fs.existsSync(p) && !out.includes(p)) out.push(p);
  }
  return out;
}

function applyIconToWin(win) {
  if (!win || win.isDestroyed()) return;
  const cands = resolveIconCandidates();
  for (const p of cands) {
    try {
      const img = nativeImage.createFromPath(p);
      if (img && !img.isEmpty()) {
        win.setIcon(img);
        return;
      }
      if (p.toLowerCase().endsWith(".ico")) {
        win.setIcon(p);
        return;
      }
    } catch {}
  }
}

const winBridgeAssigned = new WeakMap();

function isPidAlive(pid) {
  const n = Number(pid || 0);
  if (!n || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return !!(e && e.code === "EPERM");
  }
}

function readReefyBridgeEntries() {
  const out = [];
  const now = Date.now();
  try {
    if (fs.existsSync(reefyBridgesPath)) {
      const parsed = JSON.parse(fs.readFileSync(reefyBridgesPath, "utf8"));
      const map = parsed && parsed.entries && typeof parsed.entries === "object" ? parsed.entries : {};
      for (const k of Object.keys(map)) {
        const entry = map[k];
        if (!entry || !(Number(entry.port) > 0) || !entry.token) continue;
        if (entry.ts && now - Number(entry.ts) > 12 * 3600 * 1000) continue;
        if (entry.pid && !isPidAlive(entry.pid)) continue;
        out.push(entry);
      }
    }
  } catch {}
  if (out.length) return out;
  try {
    if (fs.existsSync(reefyBridgePath)) {
      const obj = JSON.parse(fs.readFileSync(reefyBridgePath, "utf8"));
      if (obj && Number(obj.port) > 0 && obj.token) out.push(obj);
    }
  } catch {}
  return out;
}

function selectReefyBridgeForWin(win) {
  const entries = readReefyBridgeEntries();
  if (!entries.length) return null;
  if (entries.length === 1) return entries[0];
  let title = "";
  try {
    title = String(win.getTitle() || "").toLowerCase();
  } catch {}
  // Prefer the longest matching workspaceName present in this BrowserWindow's title
  let best = null;
  let bestLen = -1;
  for (const e of entries) {
    const wn = String(e.workspaceName || "").trim().toLowerCase();
    if (wn && title && title.includes(wn) && wn.length > bestLen) {
      best = e;
      bestLen = wn.length;
    }
  }
  if (best) return best;
  // If this window already has a still-live assigned bridge, NEVER hijack it with another window's bridge!
  const prevKey = winBridgeAssigned.get(win);
  if (prevKey) {
    const stillLive = entries.find((e) => `${Number(e.port)}:${String(e.token)}` === prevKey);
    if (stillLive) return stillLive;
  }
  // Empty-window entry match if available
  const emptyEntry = entries.find((e) => !String(e.workspaceName || "").trim());
  if (emptyEntry) return emptyEntry;
  return entries.sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))[0];
}

function pushReefyBridgeToWin(win, force = false) {
  if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return;
  const info = selectReefyBridgeForWin(win);
  if (!info) return;
  const port = Number(info.port);
  const tokStr = String(info.token);
  const key = `${port}:${tokStr}`;
  if (!force && winBridgeAssigned.get(win) === key) return;
  winBridgeAssigned.set(win, key);
  const tok = JSON.stringify(tokStr);
  win.webContents
    .executeJavaScript(`window.__reefyConnect && window.__reefyConnect(${port}, ${tok});`, true)
    .catch(() => {});
}

function applyAllIcons() {
  try {
    for (const win of BrowserWindow.getAllWindows()) applyIconToWin(win);
  } catch {}
}

function pushBridgeAll() {
  try {
    for (const win of BrowserWindow.getAllWindows()) pushReefyBridgeToWin(win, false);
  } catch {}
}

app.on("browser-window-created", (_ev, win) => {
  applyIconToWin(win);
  win.once("ready-to-show", () => {
    applyIconToWin(win);
    pushReefyBridgeToWin(win, true);
  });
  win.webContents.on("did-finish-load", () => {
    setTimeout(() => pushReefyBridgeToWin(win, true), 400);
    setTimeout(() => pushReefyBridgeToWin(win, true), 1800);
  });
  win.on("page-title-updated", () => {
    setTimeout(() => pushReefyBridgeToWin(win, false), 150);
  });
  setTimeout(() => applyIconToWin(win), 600);
  setTimeout(() => applyIconToWin(win), 1800);
});

let lastSigKey = "";
let lastBridgeKey = "";
let lastNotifyId = "";
try {
  if (fs.existsSync(notifySignalPath)) {
    const oldSig = JSON.parse(fs.readFileSync(notifySignalPath, "utf8"));
    if (oldSig && oldSig.id) lastNotifyId = String(oldSig.id);
  }
} catch {}

function findTargetWindowForNotify(workspaceName) {
  const wins = BrowserWindow.getAllWindows().filter((w) => w && !w.isDestroyed());
  if (!wins.length) return null;
  const wn = String(workspaceName || "").trim().toLowerCase();
  if (wn) {
    const matched = wins.find((w) => {
      try {
        return String(w.getTitle() || "").toLowerCase().includes(wn);
      } catch {
        return false;
      }
    });
    if (matched) return matched;
  }
  return wins[0];
}

function showNativeDesktopNotification(sig) {
  if (!sig || !sig.id) return;
  const sid = String(sig.id);
  if (sid === lastNotifyId) return;
  lastNotifyId = sid;
  // Ignore stale signals left over from a previous run (>15s old)
  if (sig.ts && Date.now() - Number(sig.ts) > 15000) return;
  const title = String(sig.title || "Reef").slice(0, 120);
  const body = String(sig.body || "").slice(0, 240);
  try {
    if (Notification && typeof Notification.isSupported === "function" && Notification.isSupported()) {
      let iconObj = undefined;
      for (const p of resolveIconCandidates()) {
        if (p.toLowerCase().endsWith(".png")) {
          try {
            const img = nativeImage.createFromPath(p);
            if (img && !img.isEmpty()) {
              iconObj = img;
              break;
            }
          } catch {}
        }
      }
      const n = new Notification({
        title,
        body,
        icon: iconObj,
        silent: !!sig.silent,
      });
      n.on("click", () => {
        const win = findTargetWindowForNotify(sig.workspaceName);
        if (win && !win.isDestroyed()) {
          if (win.isMinimized()) win.restore();
          win.show();
          win.focus();
        }
      });
      n.show();
    }
  } catch {}
  try {
    const targetWin = findTargetWindowForNotify(sig.workspaceName);
    if (targetWin && !targetWin.isDestroyed() && !targetWin.isFocused()) {
      targetWin.flashFrame(true);
    }
  } catch {}
}

function checkSignals() {
  try {
    if (fs.existsSync(signalPath)) {
      const raw = fs.readFileSync(signalPath, "utf8");
      if (raw && raw !== lastSigKey) {
        lastSigKey = raw;
        applyAllIcons();
      }
    }
  } catch {}
  try {
    if (fs.existsSync(notifySignalPath)) {
      const rawN = fs.readFileSync(notifySignalPath, "utf8");
      if (rawN) {
        const sig = JSON.parse(rawN);
        if (sig && sig.id && String(sig.id) !== lastNotifyId) {
          showNativeDesktopNotification(sig);
        }
      }
    }
  } catch {}
  try {
    const rawMulti = fs.existsSync(reefyBridgesPath) ? fs.readFileSync(reefyBridgesPath, "utf8") : "";
    const rawSingle = fs.existsSync(reefyBridgePath) ? fs.readFileSync(reefyBridgePath, "utf8") : "";
    const combined = `${rawMulti}\n---\n${rawSingle}`;
    if (combined !== lastBridgeKey) {
      lastBridgeKey = combined;
      pushBridgeAll();
    }
  } catch {}
}

try {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.watch(dataDir, (_evt, fname) => {
    const f = String(fname || "");
    if (f.includes("reef-icon-signal") || f.includes("reef-notify-signal") || f.includes("reefy-bridge")) {
      setTimeout(checkSignals, 30);
    }
  });
} catch {}
setInterval(checkSignals, 500).unref();
"#;
    let _ = std::fs::write(&hook_path, hook_js);

    let main_js_path = out_dir.join("main.js");
    if let Ok(main_raw) = std::fs::read_to_string(&main_js_path) {
        const IMPORT_LINE: &str = "await import(\"./reef-icon-hook.mjs\").catch(()=>{});";
        if !main_raw.contains("reef-icon-hook.mjs") {
            let needle = "await import(\"./mainImpl.js\");";
            if main_raw.contains(needle) {
                let updated = main_raw.replacen(needle, &format!("{IMPORT_LINE}{needle}"), 1);
                let _ = std::fs::write(&main_js_path, updated);
            }
        }
    }
}

/// Syncs `reef-theme-pack` and `reef-workbench` directly into Reef's built-in core extensions
/// (`ide-runtime/resources/app/extensions/` when portable — keeping `EXTENSIONS -> INSTALLED` at 0!),
/// cleans stale user-extension copies, patches native chrome/taskbar icon hooks, and writes
/// branded 3-pane `settings.json` while preserving user theme/RGB preferences!
pub fn provision_isolated_ide_profile(
    repo_root: &Path,
    daemon_exe: &Path,
    use_portable_runtime: bool,
) -> Result<(PathBuf, PathBuf), String> {
    let profile_root = default_ide_profile_root(repo_root, use_portable_runtime);
    let user_data_dir = profile_root.join("user-data");
    let user_cfg_dir = user_data_dir.join("User");
    let extensions_dir = profile_root.join("extensions");
    std::fs::create_dir_all(&user_cfg_dir).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&extensions_dir).map_err(|e| e.to_string())?;

    let builtin_ext_dir = repo_root
        .join("ide-runtime")
        .join("resources")
        .join("app")
        .join("extensions");
    let install_as_builtin = use_portable_runtime && builtin_ext_dir.is_dir();

    let theme_src = repo_root.join("ide-extensions").join("reef-theme-pack");
    let wb_src = repo_root.join("ide-extensions").join("reef-workbench");

    if install_as_builtin {
        // Install Reef's own theme & AI workbench as NATIVE BUILT-IN CORE extensions!
        if theme_src.is_dir() {
            let dst = builtin_ext_dir.join("reef-theme-pack");
            copy_dir_recursive(&theme_src, &dst).map_err(|e| e.to_string())?;
        }
        if wb_src.is_dir() {
            let dst = builtin_ext_dir.join("reef-workbench");
            copy_dir_recursive(&wb_src, &dst).map_err(|e| e.to_string())?;
        }
        // Clean any stale extension copies out of user `data/extensions/` so EXTENSIONS -> INSTALLED stays 0
        if let Ok(rd) = std::fs::read_dir(&extensions_dir) {
            for ent in rd.flatten() {
                let n = ent.file_name().to_string_lossy().to_ascii_lowercase();
                if n.contains("reef-workbench") || n.contains("reef-theme") || n.contains("workbench") {
                    let _ = std::fs::remove_dir_all(ent.path());
                }
            }
        }
        // Patch native chrome CSS + Electron live RGB taskbar icon hook
        patch_portable_runtime_chrome(repo_root);
    } else {
        if theme_src.is_dir() {
            let theme_dst = extensions_dir.join("reef.reef-theme-pack-1.0.0");
            copy_dir_recursive(&theme_src, &theme_dst).map_err(|e| e.to_string())?;
        }
        if wb_src.is_dir() {
            let wb_dst = extensions_dir.join("reef.reef-workbench-1.0.0");
            copy_dir_recursive(&wb_src, &wb_dst).map_err(|e| e.to_string())?;
        }
    }

    // Clear stale VSCodium extensions.json cache whenever we sync bundled extensions
    let ext_cache = extensions_dir.join("extensions.json");
    if ext_cache.is_file() {
        let _ = std::fs::remove_file(&ext_cache);
    }
    let obsolete_cache = extensions_dir.join(".obsolete");
    if obsolete_cache.is_file() {
        let _ = std::fs::remove_file(&obsolete_cache);
    }

    let settings_path = user_cfg_dir.join("settings.json");
    let mut settings: Value = std::fs::read_to_string(&settings_path)
        .ok()
        .and_then(|s| serde_json::from_str(s.trim_start_matches('\u{feff}')).ok())
        .unwrap_or_else(|| json!({}));

    if let Some(obj) = settings.as_object_mut() {
        let cur_theme = obj
            .get("workbench.colorTheme")
            .and_then(Value::as_str)
            .unwrap_or("");
        if cur_theme.is_empty()
            || cur_theme.contains("True Dark Obsidian")
            || cur_theme.ends_with("Daylight Paper")
        {
            if cur_theme.contains("Daylight") {
                obj.insert("workbench.colorTheme".into(), json!("Reef Daylight Paper"));
            } else {
                obj.insert("workbench.colorTheme".into(), json!("Reef Obsidian Dark"));
            }
        }
        // Activate Reef's bundled Symbols file icon pack by default when present
        if !obj.contains_key("workbench.iconTheme") && builtin_ext_dir.join("theme-symbols").is_dir()
        {
            obj.insert("workbench.iconTheme".into(), json!("symbols"));
        }
        if !obj.contains_key("workbench.colorCustomizations") {
            obj.insert(
                "workbench.colorCustomizations".into(),
                json!({
                    "editor.background": "#090a0d",
                    "sideBar.background": "#0e1015",
                    "activityBar.background": "#0e1015",
                    "activityBar.activeBorder": "#2563eb",
                    "panel.background": "#0e1015",
                    "statusBar.background": "#0e1015",
                    "titleBar.activeBackground": "#0e1015"
                }),
            );
        }
        obj.insert("workbench.startupEditor".into(), json!("none"));
        obj.insert(
            "window.title".into(),
            json!(format!(
                "{IDE_BRAND_NAME}${{separator}}${{activeEditorShort}}${{separator}}${{rootName}}"
            )),
        );
        obj.insert("telemetry.telemetryLevel".into(), json!("off"));
        obj.insert("security.workspace.trust.enabled".into(), json!(false));
        obj.insert("workbench.tips.enabled".into(), json!(false));
        obj.insert(
            "workbench.welcomePage.walkthroughs.openOnInstall".into(),
            json!(false),
        );
        // True 3-pane layout: Primary Explorer (Left) | Code Editor (Center) | Dedicated Reef AI Sidebar (Right)
        obj.insert("workbench.sideBar.location".into(), json!("left"));
        obj.insert(
            "workbench.secondarySideBar.defaultVisibility".into(),
            json!("visible"),
        );
        obj.insert("chat.disableAIFeatures".into(), json!(true));
        obj.insert("chat.commandCenter.enabled".into(), json!(false));
        obj.insert("update.mode".into(), json!("none"));
        obj.insert("git.openRepositoryInParentFolders".into(), json!("never"));
        obj.insert("editor.minimap.enabled".into(), json!(false));
        obj.insert(
            "editor.fontFamily".into(),
            json!("'Cascadia Code', 'JetBrains Mono', Consolas, monospace"),
        );
        obj.insert("editor.fontSize".into(), json!(13.5));
        obj.insert("editor.lineHeight".into(), json!(21));
        obj.insert("workbench.editor.showTabs".into(), json!("multiple"));
        obj.insert(
            "terminal.integrated.defaultProfile.windows".into(),
            json!("PowerShell"),
        );
        obj.insert(
            "reef.daemonExe".into(),
            json!(daemon_exe.to_string_lossy().to_string()),
        );
        obj.insert(
            "reef.configRoot".into(),
            json!(repo_root.to_string_lossy().to_string()),
        );
    }

    let pretty = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    std::fs::write(&settings_path, pretty).map_err(|e| e.to_string())?;

    Ok((user_data_dir, extensions_dir))
}

/// Checks whether `dir` looks like a Reef install/checkout root containing `ide-runtime/` or `config/`.
fn looks_like_install_root(dir: &Path) -> bool {
    dir.join("ide-runtime").is_dir()
        || dir.join("config").join("providers.toml").is_file()
        || dir.join("config").join("providers.default.toml").is_file()
        || dir.join("config").join("system.toml").is_file()
        || dir.join("config").join("system.default.toml").is_file()
}

/// Auto-detects the Reef install root by checking `REEF_WORKSPACE`, walking up from `current_exe()`,
/// and finally falling back to `fallback`.
pub fn detect_install_root(fallback: &Path) -> PathBuf {
    if let Ok(ws) = std::env::var("REEF_WORKSPACE") {
        let p = PathBuf::from(ws.trim());
        if !p.as_os_str().is_empty() && looks_like_install_root(&p) {
            return p;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent();
        for _ in 0..5 {
            if let Some(d) = cur {
                if looks_like_install_root(d) {
                    return d.to_path_buf();
                }
                cur = d.parent();
            } else {
                break;
            }
        }
    }
    fallback.to_path_buf()
}

/// Resolves the Reef daemon/CLI executable (`reef.exe`) inside `install_root`.
pub fn resolve_daemon_exe(install_root: &Path) -> PathBuf {
    let candidates = [
        install_root.join("bin").join("reef.exe"),
        install_root.join("target").join("release").join("reef.exe"),
        install_root.join("target").join("debug").join("reef.exe"),
        install_root.join("reef.exe"),
    ];
    for c in candidates {
        if c.is_file() {
            return c;
        }
    }
    std::env::current_exe().unwrap_or_else(|_| install_root.join("bin").join("reef.exe"))
}

/// Launches the isolated Reef window.
/// When `target_workspace` is `Some(path)`, opens that folder/file directly.
/// When `target_workspace` is `None`, lets the IDE restore the last workspace or open an empty window
/// (never exposing the Reef installation directory itself as a coding project).
pub fn launch_reef_ide_with_options(
    repo_root: &Path,
    target_workspace: Option<&Path>,
    daemon_exe_override: Option<&Path>,
) -> Result<IdeLaunchReport, String> {
    let (host_opt, is_portable) = detect_vscode_host_binary(repo_root);
    let host_binary = host_opt.ok_or_else(|| {
        "No standalone Reef runtime found. Reinstall Reef or run `scripts/install_ide_runtime.ps1`."
            .to_string()
    })?;
    let daemon_exe = daemon_exe_override
        .map(Path::to_path_buf)
        .unwrap_or_else(|| resolve_daemon_exe(repo_root));
    let (user_data_dir, extensions_dir) =
        provision_isolated_ide_profile(repo_root, &daemon_exe, is_portable)?;

    let mut cmd = Command::new(&host_binary);
    cmd.env("REEF_WORKSPACE", repo_root)
        .env_remove("ELECTRON_RUN_AS_NODE")
        .env_remove("ELECTRON_NO_ATTACH_CONSOLE");
    for (k, _) in std::env::vars() {
        if k.starts_with("VSCODE_") || k.starts_with("ELECTRON_") {
            cmd.env_remove(&k);
        }
    }
    cmd.arg("--user-data-dir")
        .arg(&user_data_dir)
        .arg("--extensions-dir")
        .arg(&extensions_dir);
    if let Some(ws) = target_workspace {
        cmd.arg("--new-window").arg(ws);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        cmd.creation_flags(DETACHED_PROCESS);
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("failed to launch {}: {e}", host_binary.display()))?;

    Ok(IdeLaunchReport {
        host_binary,
        user_data_dir,
        extensions_dir,
        target_workspace: target_workspace
            .map(Path::to_path_buf)
            .unwrap_or_default(),
        pid: child.id(),
    })
}

/// Launches the isolated Reef window pointing at `target_workspace`.
pub fn launch_reef_ide(
    repo_root: &Path,
    target_workspace: &Path,
) -> Result<IdeLaunchReport, String> {
    launch_reef_ide_with_options(repo_root, Some(target_workspace), None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provisions_3pane_reef_profile_as_builtin_and_preserves_custom_theme() {
        let repo = std::env::temp_dir().join(format!(
            "reef_ide_test_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let _ = std::fs::remove_dir_all(&repo);
        std::fs::create_dir_all(repo.join("ide-extensions/reef-workbench")).unwrap();
        std::fs::write(
            repo.join("ide-extensions/reef-workbench/package.json"),
            r#"{"name":"reef-workbench"}"#,
        )
        .unwrap();
        std::fs::create_dir_all(repo.join("ide-runtime/resources/app/extensions/theme-symbols")).unwrap();

        let daemon = repo.join("reef.exe");
        let (ud, exts) = provision_isolated_ide_profile(&repo, &daemon, true).unwrap();
        assert!(repo
            .join("ide-runtime/resources/app/extensions/reef-workbench/package.json")
            .is_file());
        assert!(!exts
            .join("reef.reef-workbench-1.0.0/package.json")
            .exists());

        let sp = ud.join("User/settings.json");
        let mut s: Value = serde_json::from_str(&std::fs::read_to_string(&sp).unwrap()).unwrap();
        assert_eq!(s["workbench.secondarySideBar.defaultVisibility"], "visible");
        assert_eq!(s["workbench.sideBar.location"], "left");
        assert_eq!(s["workbench.iconTheme"], "symbols");
        assert!(s["window.title"].as_str().unwrap().starts_with("Reef"));

        // Simulate user switching theme to Reef Daylight Paper, then re-provisioning -> must preserve!
        s["workbench.colorTheme"] = json!("Reef Daylight Paper");
        std::fs::write(&sp, serde_json::to_string_pretty(&s).unwrap()).unwrap();
        provision_isolated_ide_profile(&repo, &daemon, true).unwrap();
        let s2: Value = serde_json::from_str(&std::fs::read_to_string(&sp).unwrap()).unwrap();
        assert_eq!(s2["workbench.colorTheme"], "Reef Daylight Paper");
        let _ = std::fs::remove_dir_all(&repo);
    }

    #[test]
    fn patches_workbench_html_pixel_css_and_syncs_product_checksums_idempotently() {
        let repo = std::env::temp_dir().join(format!(
            "reef_chrome_patch_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let _ = std::fs::remove_dir_all(&repo);
        let rt_app = repo.join("ide-runtime/resources/app");
        let wb_dir = rt_app.join("out/vs/code/electron-browser/workbench");
        let css_dir = rt_app.join("out/vs/workbench");
        std::fs::create_dir_all(&wb_dir).unwrap();
        std::fs::create_dir_all(&css_dir).unwrap();
        std::fs::create_dir_all(repo.join("ide-extensions/reef-workbench/reefy/assets")).unwrap();
        std::fs::write(
            repo.join("ide-extensions/reef-workbench/reefy/reefy-stage.mjs"),
            "// reefy stage",
        )
        .unwrap();
        std::fs::write(css_dir.join("workbench.desktop.main.css"), "body{margin:0}\n").unwrap();
        std::fs::write(
            wb_dir.join("workbench.html"),
            "<!DOCTYPE html><html><body></body><script src=\"./workbench.js\" type=\"module\"></script></html>",
        )
        .unwrap();
        std::fs::write(
            rt_app.join("out/main.js"),
            "await import(\"./mainImpl.js\");",
        )
        .unwrap();
        std::fs::write(
            rt_app.join("product.json"),
            r#"{"nameShort":"VSCodium","checksums":{"vs/workbench/workbench.desktop.main.css":"old","vs/code/electron-browser/workbench/workbench.html":"old"}}"#,
        )
        .unwrap();

        // Run twice to guarantee 100% idempotency
        patch_portable_runtime_chrome(&repo);
        patch_portable_runtime_chrome(&repo);

        let html = std::fs::read_to_string(wb_dir.join("workbench.html")).unwrap();
        assert_eq!(html.matches("reefy-stage.mjs").count(), 1);
        assert!(wb_dir.join("reefy/reefy-stage.mjs").is_file());

        let css = std::fs::read_to_string(css_dir.join("workbench.desktop.main.css")).unwrap();
        assert!(css.contains("body.reef-style-pixel"));
        assert_eq!(css.matches("REEF_NATIVE_CHROME_START").count(), 1);

        let prod: Value =
            serde_json::from_str(&std::fs::read_to_string(rt_app.join("product.json")).unwrap())
                .unwrap();
        let expected_html_hash = base64_unpadded(&Sha256::digest(html.as_bytes()));
        let expected_css_hash = base64_unpadded(&Sha256::digest(css.as_bytes()));
        assert_eq!(
            prod["checksums"]["vs/code/electron-browser/workbench/workbench.html"],
            expected_html_hash
        );
        assert_eq!(
            prod["checksums"]["vs/workbench/workbench.desktop.main.css"],
            expected_css_hash
        );
        let hook = std::fs::read_to_string(rt_app.join("out/reef-icon-hook.mjs")).unwrap();
        assert!(hook.contains("reefy-bridge.json") && hook.contains("__reefyConnect"));
        assert!(
            hook.contains("reefy-bridges.json") && hook.contains("winBridgeAssigned"),
            "Hook must support multi-window reefy-bridges.json isolation without hijacking existing windows"
        );
        assert!(
            hook.contains("reef-notify-signal.json")
                && hook.contains("new Notification(")
                && hook.contains("AppUserModelId"),
            "Hook must deliver native Windows OS desktop notifications via Reef.IDE AUMID"
        );

        let _ = std::fs::remove_dir_all(&repo);
    }

    #[test]
    fn resolves_installed_bin_daemon_and_fallback_targets() {
        let root = std::env::temp_dir().join(format!(
            "reef_install_root_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("bin")).unwrap();
        std::fs::create_dir_all(root.join("target/release")).unwrap();
        std::fs::write(root.join("target/release/reef.exe"), b"rel").unwrap();
        assert_eq!(resolve_daemon_exe(&root), root.join("target/release/reef.exe"));

        std::fs::write(root.join("bin/reef.exe"), b"bin").unwrap();
        assert_eq!(resolve_daemon_exe(&root), root.join("bin/reef.exe"));
        let _ = std::fs::remove_dir_all(&root);
    }
}
