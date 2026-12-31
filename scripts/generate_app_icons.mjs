import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "..");
const iconEngine = require(path.join(ROOT, "ide-extensions", "reef-workbench", "icon_engine.js"));

const themeId = process.argv[2] || "obsidian";
const customAccent = process.argv[3] || "";
const res = iconEngine.syncAllAppIcons({
  repoRoot: ROOT,
  extensionDir: path.join(ROOT, "ide-extensions", "reef-workbench"),
  themeId,
  customAccent,
  updateLiveWindow: true,
  syncDesktopShortcut: true,
  wait: true,
});
console.log(JSON.stringify({ ok: true, theme: res.theme.id, accent: res.theme.accent, icoBytes: res.icoBytes, versionedIco: res.versionedIcoPath, desktopLnk: res.desktopLnkPath, written: res.written.length }, null, 2));
