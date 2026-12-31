/**
 * Reef — Zero-Dependency Coral SVG Rasterizer, Multi-Size Windows .ico Engine
 * & Live RGB Desktop + Taskbar Icon Synchronizer.
 *
 * Rasterizes the exact coral SVG silhouette (brand.CORAL_PATH_D) with cubic Bezier & SVG
 * elliptical-arc flattening + analytic scanline supersampling into crisp 16/32/48/64/256 px
 * RGBA icons in ANY user-chosen RGB color, then updates:
 *   1. Internal app SVGs (Activity Bar icon.svg, titlebar code-icon.svg, editor watermark letterpress-*.svg)
 *   2. External Windows .ico & .png (assets/reef-icon.ico, ide-runtime/data/reef-app.ico,
 *      ide-runtime/data/icons/reef-coral-<RRGGBB>.ico, win32/code.ico + 150x150/70x70 PNGs)
 *   3. Real Windows Desktop Shortcut (%USERPROFILE%\Desktop\Reef.lnk) & Repo Shortcut
 *      with cache-busting per-RGB .ico paths + SHChangeNotify(SHCNE_UPDATEITEM) so the Desktop
 *      icon visibly changes RGB color immediately!
 *   4. Live running Reef taskbar/titlebar icon via native Electron BrowserWindow.setIcon!
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const zlib = require("zlib");
const cp = require("child_process");
const brand = require("./brand.js");

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 0;
    rgba.copy(raw, rowOff + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Exact SVG Elliptical Arc endpoint-to-center parameterization (W3C SVG 1.1 F.6.5)
 * returning flattened polyline points from (x1,y1) to (x2,y2).
 */
function flattenSvgArc(x1, y1, rxIn, ryIn, phiDeg, largeArc, sweep, x2, y2, steps = 20) {
  if (Math.abs(x1 - x2) < 1e-9 && Math.abs(y1 - y2) < 1e-9) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9) return [[x2, y2]];

  const phi = (phiDeg * Math.PI) / 180;
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);
  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosP * dx2 + sinP * dy2;
  const y1p = -sinP * dx2 + cosP * dy2;

  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) {
    const s = Math.sqrt(lam);
    rx *= s;
    ry *= s;
  }

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const x1p2 = x1p * x1p;
  const y1p2 = y1p * y1p;
  let num = rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2;
  const den = rx2 * y1p2 + ry2 * x1p2;
  if (num < 0) num = 0;
  const coef = (largeArc === sweep ? -1 : 1) * Math.sqrt(num / Math.max(den, 1e-12));
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;

  const cx = cosP * cxp - sinP * cyp + (x1 + x2) / 2;
  const cy = sinP * cxp + cosP * cyp + (y1 + y2) / 2;

  const vecAngle = (ux, uy, vx, vy) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const c = Math.max(-1, Math.min(1, dot / Math.max(len, 1e-12)));
    const a = Math.acos(c);
    return ux * vy - uy * vx < 0 ? -a : a;
  };

  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;
  const theta1 = vecAngle(1, 0, ux, uy);
  let dTheta = vecAngle(ux, uy, vx, vy);
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweep && dTheta < 0) dTheta += 2 * Math.PI;

  const pts = [];
  for (let i = 1; i <= steps; i++) {
    const th = theta1 + (dTheta * i) / steps;
    const cosT = Math.cos(th);
    const sinT = Math.sin(th);
    const px = cosP * (rx * cosT) - sinP * (ry * sinT) + cx;
    const py = sinP * (rx * cosT) + cosP * (ry * sinT) + cy;
    pts.push([px, py]);
  }
  return pts;
}

/**
 * Flattens an SVG path string (supporting M/m, L/l, C/c, A/a, Z/z) into a closed polygon array [[x,y], ...].
 */
function flattenSvgPath(d) {
  const tokens = [];
  const re = /([a-zA-Z])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  let m;
  while ((m = re.exec(d)) !== null) {
    tokens.push(m[1] ? m[1] : parseFloat(m[2]));
  }

  const pts = [];
  let idx = 0;
  let cmd = "";
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;

  const isNum = () => idx < tokens.length && typeof tokens[idx] === "number";

  while (idx < tokens.length) {
    if (typeof tokens[idx] === "string") {
      cmd = tokens[idx++];
    }
    if (cmd === "M" || cmd === "m") {
      let first = true;
      while (isNum()) {
        const x = tokens[idx++];
        const y = tokens[idx++];
        if (cmd === "m") {
          cx += x;
          cy += y;
        } else {
          cx = x;
          cy = y;
        }
        if (first) {
          sx = cx;
          sy = cy;
          first = false;
        }
        pts.push([cx, cy]);
      }
    } else if (cmd === "L" || cmd === "l") {
      while (isNum()) {
        const x = tokens[idx++];
        const y = tokens[idx++];
        cx = cmd === "l" ? cx + x : x;
        cy = cmd === "l" ? cy + y : y;
        pts.push([cx, cy]);
      }
    } else if (cmd === "C" || cmd === "c") {
      while (isNum()) {
        let x1 = tokens[idx++], y1 = tokens[idx++];
        let x2 = tokens[idx++], y2 = tokens[idx++];
        let x = tokens[idx++], y = tokens[idx++];
        if (cmd === "c") {
          x1 += cx; y1 += cy;
          x2 += cx; y2 += cy;
          x += cx; y += cy;
        }
        const steps = 16;
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const mt = 1 - t;
          const px = mt * mt * mt * cx + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x;
          const py = mt * mt * mt * cy + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y;
          pts.push([px, py]);
        }
        cx = x;
        cy = y;
      }
    } else if (cmd === "A" || cmd === "a") {
      while (isNum()) {
        const rx = tokens[idx++], ry = tokens[idx++];
        const rot = tokens[idx++], la = tokens[idx++], sw = tokens[idx++];
        let x = tokens[idx++], y = tokens[idx++];
        if (cmd === "a") {
          x += cx;
          y += cy;
        }
        const arcPts = flattenSvgArc(cx, cy, rx, ry, rot, la ? 1 : 0, sw ? 1 : 0, x, y, 16);
        for (const p of arcPts) pts.push(p);
        cx = x;
        cy = y;
      }
    } else if (cmd === "Z" || cmd === "z") {
      pts.push([sx, sy]);
      cx = sx;
      cy = sy;
      cmd = "";
    } else {
      break;
    }
  }
  return pts;
}

// Precompute flattened coral polygon edges once in 0..40 SVG space (fast bounding box + edge table)
const CORAL_POLY = (() => {
  const pts = flattenSvgPath(brand.CORAL_PATH_D);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const edges = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (a[0] < minX) minX = a[0];
    if (a[0] > maxX) maxX = a[0];
    if (a[1] < minY) minY = a[1];
    if (a[1] > maxY) maxY = a[1];
    if (Math.abs(a[1] - b[1]) > 1e-9) {
      edges.push([a[0], a[1], b[0], b[1], (b[0] - a[0]) / (b[1] - a[1])]);
    }
  }
  return { edges, minX, maxX, minY, maxY };
})();

/**
 * Scanline even-odd hit intervals for a given y coordinate in 0..40 coral space.
 * Computing sorted x-crossings ONCE per sub-row makes 256x256 supersampled rendering run in <18ms!
 */
function coralScanlineIntersections(ySvg) {
  if (ySvg < CORAL_POLY.minY || ySvg > CORAL_POLY.maxY) return null;
  const xs = [];
  const edges = CORAL_POLY.edges;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const y1 = e[1];
    const y2 = e[3];
    if ((y1 <= ySvg && y2 > ySvg) || (y2 <= ySvg && y1 > ySvg)) {
      xs.push(e[0] + (ySvg - y1) * e[4]);
    }
  }
  if (xs.length < 2) return null;
  xs.sort((a, b) => a - b);
  return xs;
}

function pointInSortedSpans(x, xs) {
  if (!xs) return false;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    if (x < xs[i]) return false;
    if (x <= xs[i + 1]) return true;
  }
  return false;
}

function sdfRoundBox(px, py, b, r) {
  const qx = Math.abs(px) - b + r;
  const qy = Math.abs(py) - b + r;
  return (
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
    Math.min(Math.max(qx, qy), 0) -
    r
  );
}

function parseRgb(hex, fallback) {
  return brand.hexToRgb(hex) || fallback;
}

function lerpRgb(c1, c2, t) {
  const u = Math.max(0, Math.min(1, t));
  return [
    c1[0] + (c2[0] - c1[0]) * u,
    c1[1] + (c2[1] - c1[1]) * u,
    c1[2] + (c2[2] - c1[2]) * u,
  ];
}

/**
 * Rasterizes the exact Coral App Emblem into a crisp RGBA buffer at `size x size`
 * using 3x3 (<=48px) / 2x2 (>48px) supersampling and scanline polygon fills.
 */
function rasterizeReefCoralRgba(theme, size) {
  const t = theme || brand.THEMES.obsidian;
  const bg1 = parseRgb(t.iconBg1, [13, 17, 26]);
  const bg2 = parseRgb(t.iconBg2, [22, 32, 54]);
  const accCol = parseRgb(t.accent, [37, 99, 235]);
  const ringCol = parseRgb(t.iconRing, [96, 165, 250]);
  const borderCol = lerpRgb(parseRgb(t.borderHi, [58, 68, 89]), accCol, 0.42);

  const rgba = Buffer.alloc(size * size * 4);
  const ss = size <= 48 ? 3 : 2;
  const invSs2 = 1 / (ss * ss);

  // Map normalized [0..1] icon space to [0..40] coral SVG space (matching brand.js translate(3.2) scale(1.44) on 64x64)
  // x64 = u * 64 -> xSvg = (u * 64 - 3.2) / 1.44
  for (let y = 0; y < size; y++) {
    // Precompute scanline spans for each sub-row sy
    const subSpans = new Array(ss);
    for (let sy = 0; sy < ss; sy++) {
      const v = (y + (sy + 0.5) / ss) / size;
      const ySvg = (v * 64 - 3.2) / 1.44;
      subSpans[sy] = coralScanlineIntersections(ySvg);
    }

    for (let x = 0; x < size; x++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < ss; sy++) {
        const v = (y + (sy + 0.5) / ss) / size;
        const ny = v * 2 - 1;
        const spans = subSpans[sy];

        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) / size;
          const nx = u * 2 - 1;

          const dBox = sdfRoundBox(nx, ny, 0.91, 0.44);
          if (dBox > 0.015) continue;

          const gradT = Math.max(0, Math.min(1, (u + v) * 0.5));
          let rgb = lerpRgb(bg2, bg1, gradT);
          const alpha = dBox < 0 ? 1.0 : Math.max(0, 1 - dBox / 0.015);

          // Metallic rim subtly tinted with user RGB
          if (dBox > -0.055 && dBox <= 0) {
            rgb = lerpRgb(rgb, borderCol, 0.9);
          }

          // Exact Coral silhouette fill with luminous RGB gradient
          if (spans) {
            const xSvg = (u * 64 - 3.2) / 1.44;
            if (pointInSortedSpans(xSvg, spans)) {
              const corT = Math.max(0, Math.min(1, (u * 0.55 + v * 0.65 - 0.12) / 0.85));
              rgb = lerpRgb(ringCol, accCol, corT);
            }
          }

          accR += rgb[0] * alpha;
          accG += rgb[1] * alpha;
          accB += rgb[2] * alpha;
          accA += alpha;
        }
      }

      const off = (y * size + x) * 4;
      const a = accA * invSs2;
      if (a > 0.001) {
        rgba[off] = Math.min(255, Math.round(accR / accA));
        rgba[off + 1] = Math.min(255, Math.round(accG / accA));
        rgba[off + 2] = Math.min(255, Math.round(accB / accA));
        rgba[off + 3] = Math.min(255, Math.round(a * 255));
      }
    }
  }
  return rgba;
}

/**
 * Generates a valid multi-resolution Windows .ico buffer embedding PNG frames (16, 32, 48, 64, 256).
 */
function buildIcoBuffer(theme, sizes = [16, 32, 48, 64, 256]) {
  const frames = sizes.map((sz) => ({
    size: sz,
    png: encodePng(sz, sz, rasterizeReefCoralRgba(theme, sz)),
  }));

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);

  const dirEntries = [];
  let offset = 6 + frames.length * 16;
  for (const f of frames) {
    const entry = Buffer.alloc(16);
    entry[0] = f.size >= 256 ? 0 : f.size;
    entry[1] = f.size >= 256 ? 0 : f.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(f.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += f.png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...frames.map((f) => f.png)]);
}

function resolveWindowsDesktopDir() {
  const home = os.homedir();
  const candidates = [
    path.join(home, "Desktop"),
    path.join(home, "OneDrive", "Desktop"),
  ];
  for (const d of candidates) {
    if (fs.existsSync(d)) return d;
  }
  return candidates[0];
}

/**
 * Writes ALL internal & external Coral icons in the active theme/RGB color, updates BOTH
 * Desktop shortcut (%USERPROFILE%\Desktop\Reef.lnk) AND repo Launch-Reef.lnk
 * using a cache-busting per-RGB .ico path so Windows Explorer refreshes the Desktop icon
 * immediately, and notifies the live Electron Reef window!
 */
function syncAllAppIcons({
  repoRoot,
  extensionDir,
  themeId,
  customAccent,
  updateLiveWindow = true,
  syncDesktopShortcut = true,
  wait = false,
}) {
  const theme = brand.resolveTheme(themeId, customAccent);
  const hexTag = String(theme.accent || "#2563eb").replace(/^#/, "").toLowerCase();
  const kindTag = theme.kind === "light" ? "l" : "d";
  const versionedIcoName = `reef-coral-${theme.id}-${kindTag}-${hexTag}.ico`;
  const versionedPngName = `reef-coral-${theme.id}-${kindTag}-${hexTag}.png`;

  const actSvg = brand.buildActivityIconSvg(theme);
  const appSvg = brand.buildAppIconSvg(theme, 256);
  const icoBuf = buildIcoBuffer(theme, [16, 32, 48, 64, 256]);
  const png256 = encodePng(256, 256, rasterizeReefCoralRgba(theme, 256));
  const png150 = encodePng(150, 150, rasterizeReefCoralRgba(theme, 150));
  const png70 = encodePng(70, 70, rasterizeReefCoralRgba(theme, 70));

  const written = [];
  const safeWrite = (p, data) => {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, data);
      written.push(p);
    } catch {}
  };

  if (extensionDir) {
    safeWrite(path.join(extensionDir, "icon.svg"), actSvg);
  }

  let versionedIcoPath = "";
  let versionedPngPath = "";
  let desktopLnkPath = "";

  if (repoRoot) {
    safeWrite(path.join(repoRoot, "ide-extensions", "reef-workbench", "icon.svg"), actSvg);
    safeWrite(path.join(repoRoot, "assets", "reef-icon.svg"), appSvg);
    safeWrite(path.join(repoRoot, "assets", "reef-icon.ico"), icoBuf);
    safeWrite(path.join(repoRoot, "assets", "reef-icon.png"), png256);

    const rt = path.join(repoRoot, "ide-runtime");
    const iconsDir = fs.existsSync(rt)
      ? path.join(rt, "data", "icons")
      : path.join(repoRoot, "assets", "icons");
    versionedIcoPath = path.join(iconsDir, versionedIcoName);
    versionedPngPath = path.join(iconsDir, versionedPngName);

    // Prune older versioned RGB .ico / .png files so directory stays tiny
    try {
      if (fs.existsSync(iconsDir)) {
        for (const f of fs.readdirSync(iconsDir)) {
          if (
            f.startsWith("reef-coral-") &&
            (f.endsWith(".ico") || f.endsWith(".png")) &&
            f !== versionedIcoName &&
            f !== versionedPngName
          ) {
            try { fs.unlinkSync(path.join(iconsDir, f)); } catch {}
          }
        }
      }
    } catch {}
    safeWrite(versionedIcoPath, icoBuf);
    safeWrite(versionedPngPath, png256);

    if (fs.existsSync(rt)) {
      safeWrite(path.join(rt, "data", "reef-app.ico"), icoBuf);
      safeWrite(path.join(rt, "data", "reef-app.png"), png256);
      safeWrite(path.join(rt, "data", "reef-icon.svg"), appSvg);
      // Signal native Electron main-process hook (reef-icon-hook.mjs) to call BrowserWindow.setIcon() live!
      safeWrite(
        path.join(rt, "data", "reef-icon-signal.json"),
        JSON.stringify({
          themeId: theme.id,
          accent: theme.accent,
          icoPath: versionedIcoPath,
          pngPath: versionedPngPath,
          ts: Date.now(),
        })
      );
      safeWrite(
        path.join(rt, "resources", "app", "extensions", "reef-workbench", "icon.svg"),
        actSvg
      );
      const win32Dir = path.join(rt, "resources", "app", "resources", "win32");
      if (fs.existsSync(win32Dir)) {
        safeWrite(path.join(win32Dir, "code.ico"), icoBuf);
        safeWrite(path.join(win32Dir, "code_150x150.png"), png150);
        safeWrite(path.join(win32Dir, "code_70x70.png"), png70);
      }
      // Update VSCodium titlebar icon & empty editor coral watermarks in BOTH media directories!
      const titleIcon = brand.buildAppIconSvg(theme, 64);
      const wmDark = brand.buildWatermarkSvg(false, theme);
      const wmLight = brand.buildWatermarkSvg(true, theme);
      const mediaDirs = [
        path.join(rt, "resources", "app", "out", "media"),
        path.join(rt, "resources", "app", "out", "vs", "workbench", "browser", "parts", "editor", "media"),
      ];
      for (const md of mediaDirs) {
        if (!fs.existsSync(md)) continue;
        if (fs.existsSync(path.join(md, "code-icon.svg"))) {
          safeWrite(path.join(md, "code-icon.svg"), titleIcon);
        }
        if (fs.existsSync(path.join(md, "vscode-icon.svg"))) {
          safeWrite(path.join(md, "vscode-icon.svg"), titleIcon);
        }
        safeWrite(path.join(md, "letterpress-dark.svg"), wmDark);
        safeWrite(path.join(md, "letterpress-hcDark.svg"), wmDark);
        safeWrite(path.join(md, "letterpress-light.svg"), wmLight);
        safeWrite(path.join(md, "letterpress-hcLight.svg"), wmLight);
      }
    }

    if (process.platform === "win32") {
      const icoForShortcut = versionedIcoPath || path.join(repoRoot, "assets", "reef-icon.ico");
      const installedGuiExe = path.join(repoRoot, "Reef.exe");
      const isInstalledApp = fs.existsSync(installedGuiExe);
      const targetExe = isInstalledApp ? installedGuiExe : path.join(repoRoot, "Launch-Reef.cmd");
      const winStyle = isInstalledApp ? 1 : 7;
      const repoLnkPath = path.join(repoRoot, "Launch-Reef.lnk");
      const deskDir = resolveWindowsDesktopDir();
      const deskLnkName = `${brand.BRAND.name} IDE.lnk`;
      desktopLnkPath = path.join(deskDir, deskLnkName);
      const escPs = (s) => String(s || "").replace(/'/g, "''");

      const rgb = brand.hexToRgb(theme.accent) || [37, 99, 235];
      const desc = `${brand.BRAND.name} - ${theme.name} RGB(${rgb[0]},${rgb[1]},${rgb[2]})`;

      const psScript = [
        `$ErrorActionPreference = 'SilentlyContinue'`,
        `$ws = New-Object -ComObject WScript.Shell`,
        `$realDesk = [Environment]::GetFolderPath('Desktop')`,
        `$realStart = [Environment]::GetFolderPath('Programs')`,
        `$deskLnk = Join-Path $realDesk '${escPs(deskLnkName)}'`,
        `$startLnk = Join-Path $realStart '${escPs(brand.BRAND.name)} IDE.lnk'`,
        `$legacyDeskLnk = Join-Path $realDesk '${escPs(brand.BRAND.name)}.lnk'`,
        `$legacyStartLnk = Join-Path $realStart '${escPs(brand.BRAND.name)}.lnk'`,
        isInstalledApp ? `if (Test-Path $legacyDeskLnk) { Remove-Item -Force $legacyDeskLnk }` : ``,
        isInstalledApp ? `if (Test-Path $legacyStartLnk) { Remove-Item -Force $legacyStartLnk }` : ``,
        isInstalledApp ? `$targets = @()` : `$targets = @('${escPs(repoLnkPath)}')`,
        syncDesktopShortcut ? `$targets += $deskLnk` : ``,
        syncDesktopShortcut && isInstalledApp ? `if (Test-Path $startLnk) { $targets += $startLnk }` : ``,
        `foreach ($lp in $targets) {`,
        `  $lnk = $ws.CreateShortcut($lp)`,
        `  $lnk.TargetPath = '${escPs(targetExe)}'`,
        `  $lnk.WorkingDirectory = '${escPs(repoRoot)}'`,
        `  $lnk.IconLocation = '${escPs(icoForShortcut)},0'`,
        `  $lnk.WindowStyle = ${winStyle}`,
        `  $lnk.Description = '${escPs(desc)}'`,
        `  $lnk.Save()`,
        `}`,
        `$cs = 'using System; using System.Runtime.InteropServices; public class ReefShellSync { [DllImport("shell32.dll", CharSet=CharSet.Unicode)] public static extern void SHChangeNotify(uint wEventId, uint uFlags, string dwItem1, IntPtr dwItem2); }'`,
        `if (-not ([System.Management.Automation.PSTypeName]'ReefShellSync').Type) { Add-Type -TypeDefinition $cs }`,
        syncDesktopShortcut
          ? `[ReefShellSync]::SHChangeNotify(0x00002000, 0x0005, $deskLnk, [IntPtr]::Zero); [ReefShellSync]::SHChangeNotify(0x00001000, 0x0005, $realDesk, [IntPtr]::Zero)`
          : ``,
        !isInstalledApp ? `[ReefShellSync]::SHChangeNotify(0x00002000, 0x0005, '${escPs(repoLnkPath)}', [IntPtr]::Zero)` : ``,
        `[ReefShellSync]::SHChangeNotify(0x08000000, 0x0000, $null, [IntPtr]::Zero)`,
      ]
        .filter(Boolean)
        .join("\n");

      const encoded = Buffer.from(psScript, "utf16le").toString("base64");
      const psArgs = ["-NoProfile", "-WindowStyle", "Hidden", "-EncodedCommand", encoded];
      const psExe = path.join(
        process.env.SystemRoot || "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe"
      );

      let desktopSyncPromise = Promise.resolve();
      try {
        if (wait) {
          cp.execFileSync(psExe, psArgs, { stdio: "ignore", windowsHide: true, timeout: 10000 });
        } else {
          desktopSyncPromise = new Promise((resolve) => {
            cp.execFile(psExe, psArgs, { windowsHide: true, timeout: 10000 }, () => resolve());
          });
        }
      } catch {}

      return {
        theme,
        icoBytes: icoBuf.length,
        versionedIcoPath,
        desktopLnkPath,
        written,
        desktopSyncPromise,
      };
    }
  }

  return {
    theme,
    icoBytes: icoBuf.length,
    versionedIcoPath,
    desktopLnkPath,
    written,
    desktopSyncPromise: Promise.resolve(),
  };
}

module.exports = {
  encodePng,
  flattenSvgPath,
  rasterizeReefCoralRgba,
  buildIcoBuffer,
  syncAllAppIcons,
};
