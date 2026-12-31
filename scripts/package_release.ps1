<#
.SYNOPSIS
    Packages a clean, standalone Windows x64 distribution of Reef IDE (ZIP and/or 1-click Setup .exe).
.DESCRIPTION
    Assembles a sanitized staging directory (Reef.exe zero-flash GUI launcher, bin\reef.exe daemon,
    ide-runtime\Reef.exe with stamped Reef PE icon + FileDescription="Reef", synced reef-workbench &
    reef-theme-pack, native OCR\ReefOCR.exe + models + DLLs, offline STT\models\whisper-small,
    clean default configs, recipes, and canonical rounded-square Reef assets).
    Zero personal settings, zero secrets, zero workspace paths.
#>
param(
    [string]$Version = "1.5.6",
    [switch]$SkipBuild,
    [switch]$SkipZip,
    [switch]$BuildInstaller
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot
try {
    # Ensure canonical rounded-square Obsidian Blue app icon is generated cleanly (without touching host Desktop)
    $canonIconNode = @'
const fs = require('fs');
const path = require('path');
const root = process.argv[2] || process.cwd();
const brand = require(path.join(root, 'ide-extensions', 'reef-workbench', 'brand.js'));
const iconEngine = require(path.join(root, 'ide-extensions', 'reef-workbench', 'icon_engine.js'));
const theme = brand.resolveTheme('obsidian', '');
const ico = iconEngine.buildIcoBuffer(theme, [16, 32, 48, 64, 256]);
const png256 = iconEngine.encodePng(256, 256, iconEngine.rasterizeReefCoralRgba(theme, 256));
const png150 = iconEngine.encodePng(150, 150, iconEngine.rasterizeReefCoralRgba(theme, 150));
const png70 = iconEngine.encodePng(70, 70, iconEngine.rasterizeReefCoralRgba(theme, 70));
const svg = brand.buildAppIconSvg(theme, 256);
fs.writeFileSync(path.join(root, 'assets', 'reef-icon.ico'), ico);
fs.writeFileSync(path.join(root, 'assets', 'reef-icon.png'), png256);
fs.writeFileSync(path.join(root, 'assets', 'reef-icon.svg'), svg);
const win32Dir = path.join(root, 'ide-runtime', 'resources', 'app', 'resources', 'win32');
if (fs.existsSync(win32Dir)) {
  fs.writeFileSync(path.join(win32Dir, 'code.ico'), ico);
  fs.writeFileSync(path.join(win32Dir, 'code_150x150.png'), png150);
  fs.writeFileSync(path.join(win32Dir, 'code_70x70.png'), png70);
}
console.log('CANON_ICON_OK=' + ico.length);
'@
    $canonIconNode | node - $RepoRoot
    if ($LASTEXITCODE -ne 0) { throw "Failed to generate canonical rounded-square Reef icon" }

    if (-not $SkipBuild) {
        Write-Output "[1/5] Building release reef.exe & reef-ide.exe..."
        $relExe = Join-Path $RepoRoot "target\release\reef.exe"
        $oldExe = Join-Path $RepoRoot "target\release\reef.old.exe"
        if (Test-Path $oldExe) { Remove-Item -Force $oldExe -ErrorAction SilentlyContinue }
        if (Test-Path $relExe) {
            try { Move-Item -Force $relExe $oldExe -ErrorAction Stop } catch {}
        }
        $prevRustFlags = $env:RUSTFLAGS
        $remapFlags = "--remap-path-prefix=$env:USERPROFILE=/build --remap-path-prefix=$RepoRoot=/src"
        $env:RUSTFLAGS = if ($prevRustFlags) { "$prevRustFlags $remapFlags" } else { $remapFlags }
        try {
            cargo build --release -p desktop-app
            if ($LASTEXITCODE -ne 0) { throw "cargo build --release failed" }
        } finally {
            $env:RUSTFLAGS = $prevRustFlags
        }
        if (Test-Path $oldExe) { Remove-Item -Force $oldExe -ErrorAction SilentlyContinue }
    }

    $reefExe = Join-Path $RepoRoot "target\release\reef.exe"
    $reefGuiExe = Join-Path $RepoRoot "target\release\reef-ide.exe"
    if (-not (Test-Path $reefExe)) { throw "Missing $reefExe" }
    if (-not (Test-Path $reefGuiExe)) { throw "Missing $reefGuiExe" }

    # Ensure rcedit-x64.exe is present so both ide-runtime\Reef.exe and Reef.exe carry Reef icon + metadata
    $rcedit = Join-Path $RepoRoot "scripts\tools\rcedit-x64.exe"
    if (-not (Test-Path $rcedit)) {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $rcedit) | Out-Null
        curl.exe -L --fail --retry 3 --silent --show-error -o $rcedit "https://github.com/electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe"
        if ($LASTEXITCODE -ne 0) { throw "Failed to fetch rcedit-x64.exe" }
    }

    Write-Output "[2/5] Syncing built-in extensions & Reefy workbench overlay into ide-runtime..."
    $extRoot = Join-Path $RepoRoot "ide-runtime\resources\app\extensions"
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue `
        (Join-Path $extRoot "reef-workbench"),
        (Join-Path $extRoot "reef-theme-pack")
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "ide-extensions\reef-workbench") (Join-Path $extRoot "reef-workbench")
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "ide-extensions\reef-theme-pack") (Join-Path $extRoot "reef-theme-pack")
    $wbReefyDst = Join-Path $RepoRoot "ide-runtime\resources\app\out\vs\code\electron-browser\workbench\reefy"
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $wbReefyDst
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "ide-extensions\reef-workbench\reefy") $wbReefyDst

    Write-Output "[3/5] Assembling sanitized standalone staging directory..."
    $distRoot = Join-Path $RepoRoot "dist"
    $stage = Join-Path $distRoot "Reef-stage"
    $zipPath = Join-Path $distRoot "Reef-$Version-win64.zip"
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $stage
    if (-not $SkipZip) { Remove-Item -Force -ErrorAction SilentlyContinue $zipPath }
    New-Item -ItemType Directory -Force -Path `
        (Join-Path $stage "bin"),
        (Join-Path $stage "config"),
        (Join-Path $stage "OCR"),
        (Join-Path $stage "recipes"),
        (Join-Path $stage "assets"),
        (Join-Path $stage "ide-extensions") | Out-Null

    $iconIco = Join-Path $RepoRoot "assets\reef-icon.ico"
    $iconPng = Join-Path $RepoRoot "assets\reef-icon.png"

    Copy-Item -Force $reefGuiExe (Join-Path $stage "Reef.exe")
    Copy-Item -Force $reefExe (Join-Path $stage "bin\reef.exe")
    # Stamp GUI launcher Reef.exe metadata so Task Manager / Properties match Reef IDE cleanly
    & $rcedit (Join-Path $stage "Reef.exe") `
        --set-icon $iconIco `
        --set-version-string FileDescription "Reef IDE" `
        --set-version-string ProductName "Reef IDE" `
        --set-version-string CompanyName "Reef" `
        --set-version-string InternalName "Reef" `
        --set-version-string OriginalFilename "Reef.exe" `
        --set-file-version "$Version.0" `
        --set-product-version "$Version.0"
    if ($LASTEXITCODE -ne 0) { throw "rcedit failed on staged Reef.exe" }

    Copy-Item -Force (Join-Path $RepoRoot "Launch-Reef.cmd") (Join-Path $stage "Launch-Reef.cmd")
    Copy-Item -Force (Join-Path $RepoRoot "README.md") (Join-Path $stage "README.md")
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "assets\*") (Join-Path $stage "assets\")
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "recipes\*") (Join-Path $stage "recipes\")
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "ide-extensions\reef-workbench") (Join-Path $stage "ide-extensions\reef-workbench")
    Copy-Item -Recurse -Force (Join-Path $RepoRoot "ide-extensions\reef-theme-pack") (Join-Path $stage "ide-extensions\reef-theme-pack")

    # Always ship clean neutral default configs (NEVER personal local configs, tokens, or paths)
    Copy-Item -Force (Join-Path $RepoRoot "config\system.default.toml") (Join-Path $stage "config\system.toml")
    Copy-Item -Force (Join-Path $RepoRoot "config\system.default.toml") (Join-Path $stage "config\system.default.toml")
    Copy-Item -Force (Join-Path $RepoRoot "config\providers.default.toml") (Join-Path $stage "config\providers.toml")
    Copy-Item -Force (Join-Path $RepoRoot "config\providers.default.toml") (Join-Path $stage "config\providers.default.toml")
    Copy-Item -Force (Join-Path $RepoRoot "config\mcp_servers.default.json") (Join-Path $stage "config\mcp_servers.json")
    Copy-Item -Force (Join-Path $RepoRoot "config\mcp_servers.default.json") (Join-Path $stage "config\mcp_servers.default.json")

    # Copy native ReefOCR.exe + runtime models & DLLs (skip C++ source & build artifacts)
    foreach ($ocrItem in @("ReefOCR.exe", "models", "THIRD_PARTY_NOTICES.txt")) {
        $src = Join-Path $RepoRoot "OCR\$ocrItem"
        if (Test-Path $src) { Copy-Item -Recurse -Force $src (Join-Path $stage "OCR\$ocrItem") }
    }
    Get-ChildItem -File (Join-Path $RepoRoot "OCR") -Filter "*.dll" -ErrorAction SilentlyContinue | ForEach-Object {
        Copy-Item -Force $_.FullName (Join-Path $stage "OCR\$($_.Name)")
    }

    # Copy offline Rust ReefSTT 2.0 Whisper-Small KV-Cache ONNX models if installed
    $sttSrc = Join-Path $RepoRoot "STT\models\whisper-small"
    if (Test-Path $sttSrc) {
        New-Item -ItemType Directory -Force -Path (Join-Path $stage "STT\models") | Out-Null
        Copy-Item -Recurse -Force $sttSrc (Join-Path $stage "STT\models\whisper-small")
    }

    # Copy ide-runtime excluding personal data/ directory entirely (fresh user-data/ & extensions/ created below)
    $rtStage = Join-Path $stage "ide-runtime"
    $robocopyArgs = @(
        (Join-Path $RepoRoot "ide-runtime"),
        $rtStage,
        "/E", "/R:1", "/W:1", "/NFL", "/NDL", "/NJH", "/NJS", "/NC", "/NS",
        "/XD", "data",
        "/XF", "Singleton*", "*.lock", "lockfile", "LOCK"
    )
    & robocopy @robocopyArgs | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy ide-runtime failed with exit code $LASTEXITCODE" }

    # Rename Electron host VSCodium.exe -> Reef.exe and stamp PE icon + Task Manager FileDescription="Reef"!
    $stagedVscExe = Join-Path $rtStage "VSCodium.exe"
    $stagedHostExe = Join-Path $rtStage "Reef.exe"
    if (Test-Path $stagedVscExe) {
        if (Test-Path $stagedHostExe) { Remove-Item -Force $stagedHostExe }
        Move-Item -Force $stagedVscExe $stagedHostExe
    }
    if (-not (Test-Path $stagedHostExe)) { throw "Missing Electron host exe in $rtStage" }
    & $rcedit $stagedHostExe `
        --set-icon $iconIco `
        --set-version-string FileDescription "Reef" `
        --set-version-string ProductName "Reef" `
        --set-version-string CompanyName "Reef" `
        --set-version-string InternalName "Reef" `
        --set-version-string OriginalFilename "Reef.exe" `
        --set-file-version "$Version.0" `
        --set-product-version "$Version.0"
    if ($LASTEXITCODE -ne 0) { throw "rcedit failed on staged ide-runtime\Reef.exe" }

    # Rebrand VisualElementsManifest.xml & product.json win32 AppUserModelId/ShellName cleanly
    $stagedOldXml = Join-Path $rtStage "VSCodium.VisualElementsManifest.xml"
    if (Test-Path $stagedOldXml) { Remove-Item -Force $stagedOldXml }
    @"
<Application xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
	<VisualElements
		BackgroundColor="#0e1015"
		ShowNameOnSquare150x150Logo="on"
		Square150x150Logo="resources\app\resources\win32\code_150x150.png"
		Square70x70Logo="resources\app\resources\win32\code_70x70.png"
		ForegroundText="light"
		ShortDisplayName="Reef" />
</Application>
"@ | Set-Content -Path (Join-Path $rtStage "Reef.VisualElementsManifest.xml") -Encoding UTF8

    $stagedProd = Join-Path $rtStage "resources\app\product.json"
    if (Test-Path $stagedProd) {
        $prod = Get-Content $stagedProd -Raw -Encoding UTF8 | ConvertFrom-Json
        $prod.nameShort = "Reef"
        $prod.nameLong = "Reef"
        $prod.applicationName = "reef"
        $prod.dataFolderName = ".reef"
        $prod.urlProtocol = "reef"
        $prod.win32DirName = "Reef"
        $prod.win32NameVersion = "Reef"
        $prod.win32AppUserModelId = "Reef.IDE"
        $prod.win32MutexName = "reef"
        $prod.win32RegValueName = "Reef"
        $prod.win32ShellNameShort = "Reef"
        [IO.File]::WriteAllText($stagedProd, ($prod | ConvertTo-Json -Depth 12), [Text.UTF8Encoding]::new($false))
    }

    # Write latest native Electron Taskbar Icon + AppUserModelId + Multi-Window Reefy Bridge + OS Desktop Notification hook
    $hookJs = @'
// Reef Native Electron Live RGB Taskbar Icon + Reefy Workbench Bridge + OS Desktop Notification Hook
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
  const prevKey = winBridgeAssigned.get(win);
  if (prevKey) {
    const stillLive = entries.find((e) => `${Number(e.port)}:${String(e.token)}` === prevKey);
    if (stillLive) return stillLive;
  }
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
'@
    $stagedHookPath = Join-Path $rtStage "resources\app\out\reef-icon-hook.mjs"
    if (Test-Path (Split-Path -Parent $stagedHookPath)) {
        [IO.File]::WriteAllText($stagedHookPath, $hookJs, [Text.UTF8Encoding]::new($false))
    }

    # Create clean portable data/ skeleton + canonical rounded-square reef-app.ico/png + neutral default settings.json
    New-Item -ItemType Directory -Force -Path (Join-Path $rtStage "data\extensions") | Out-Null
    Copy-Item -Force $iconIco (Join-Path $rtStage "data\reef-app.ico")
    Copy-Item -Force $iconPng (Join-Path $rtStage "data\reef-app.png")
    $stagedSettings = Join-Path $rtStage "data\user-data\User\settings.json"
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $stagedSettings) | Out-Null
    $cleanSettings = [ordered]@{
        "workbench.colorTheme" = "Reef Obsidian Dark"
        "workbench.iconTheme" = "symbols"
        "workbench.startupEditor" = "none"
        "workbench.sideBar.location" = "left"
        "workbench.secondarySideBar.defaultVisibility" = "visible"
        "telemetry.telemetryLevel" = "off"
        "security.workspace.trust.enabled" = $false
        "workbench.tips.enabled" = $false
        "workbench.welcomePage.walkthroughs.openOnInstall" = $false
        "chat.disableAIFeatures" = $true
        "chat.commandCenter.enabled" = $false
        "update.mode" = "none"
        "git.openRepositoryInParentFolders" = "never"
        "editor.minimap.enabled" = $false
        "editor.fontFamily" = "'Cascadia Code', 'JetBrains Mono', Consolas, monospace"
        "editor.fontSize" = 13.5
        "editor.lineHeight" = 21
        "workbench.editor.showTabs" = "multiple"
        "terminal.integrated.defaultProfile.windows" = "PowerShell"
    }
    [IO.File]::WriteAllText($stagedSettings, ($cleanSettings | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))

    if (-not $SkipZip) {
        Write-Output "[4/5] Compressing portable ZIP $zipPath..."
        Add-Type -AssemblyName System.IO.Compression
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::CreateFromDirectory(
            $stage,
            $zipPath,
            [System.IO.Compression.CompressionLevel]::Fastest,
            $true
        )
        $sizeMb = [math]::Round((Get-Item $zipPath).Length / 1MB, 2)
        Write-Output "PACKAGED_ZIP_OK: $zipPath ($sizeMb MB)"
    }

    if ($BuildInstaller) {
        Write-Output "[5/5] Compiling 1-click Inno Setup installer dist\Reef-Setup-$Version-x64.exe..."
        $iscc = @(
            "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
            "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
            "C:\Program Files\Inno Setup 6\ISCC.exe",
            (Get-Command iscc.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue)
        ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
        if (-not $iscc) {
            throw "Inno Setup 6 (ISCC.exe) not found. Install via: winget install --id JRSoftware.InnoSetup -e"
        }
        $iss = Join-Path $RepoRoot "installer\reef_setup.iss"
        & $iscc "/DMyAppVersion=$Version" "/DStageDir=$stage" $iss
        if ($LASTEXITCODE -ne 0) { throw "ISCC.exe failed with exit code $LASTEXITCODE" }
        $exeOut = Join-Path $distRoot "Reef-Setup-$Version-x64.exe"
        $exeMb = [math]::Round((Get-Item $exeOut).Length / 1MB, 2)
        Write-Output "PACKAGED_INSTALLER_OK: $exeOut ($exeMb MB)"
    }

    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $stage
} finally {
    Pop-Location
}
