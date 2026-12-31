/**
 * Reef v1.4.0 — Settings-Only Optional Inline Code Suggestions (FIM Ghost-Text)
 *
 * Strict Invariants:
 * 1. Default OFF (`enabled === false`): zero timers, zero IPC calls, zero tokens.
 * 2. Toggled ONLY inside `Reef Settings -> General` (NO hotkeys, NO status bar toggle).
 * 3. Smart typing filter: skips Backspace/Delete, cursor moves, blank lines, sensitive/minified files.
 * 4. 64-entry RAM LRU cache with 0-token Prefix Continuation when user types along the ghost text.
 * 5. No hard cap blocking completions — non-blocking warning callback when daily FIM usage >= 200K tokens.
 */
const path = require("path");

const SKIP_BASENAMES = new Set([
  ".env",
  "cargo.lock",
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
]);

const SKIP_EXTS = new Set([".lock", ".log", ".map", ".bin", ".exe", ".dll", ".png", ".jpg", ".pdf"]);

function isSkippedDocumentPath(filePath) {
  const clean = String(filePath || "").trim();
  if (!clean) return false;
  const base = path.basename(clean).toLowerCase();
  if (SKIP_BASENAMES.has(base) || base.startsWith(".env.")) return true;
  if (base.endsWith(".min.js") || base.endsWith(".min.css")) return true;
  const ext = path.extname(base).toLowerCase();
  return SKIP_EXTS.has(ext);
}

/**
 * Smart trigger filter deciding whether an automatic inline completion request is worth sending.
 */
function shouldTriggerSmartFim({
  enabled,
  scheme,
  filePath,
  linePrefix,
  lineSuffix,
  prevLineText,
  recentlyInsertedText,
}) {
  if (!enabled) return false;
  if (scheme && scheme !== "file" && scheme !== "untitled") return false;
  if (isSkippedDocumentPath(filePath)) return false;
  if (recentlyInsertedText === false) return false;

  const lp = String(linePrefix || "");
  const ls = String(lineSuffix || "");
  if (lp.length + ls.length > 500) return false;

  // Skip when cursor is in the middle of an alphanumeric word on the right
  if (ls.length > 0 && /^[A-Za-z0-9_]/.test(ls)) return false;

  // Skip empty/whitespace-only line unless the previous line has real code context
  const trimmedLp = lp.trim();
  const trimmedPrev = String(prevLineText || "").trim();
  if (trimmedLp.length < 2 && trimmedPrev.length < 4) return false;

  return true;
}

class FimLruCache {
  constructor(maxEntries = 64) {
    this.maxEntries = Math.max(8, maxEntries);
    this.map = new Map();
  }

  _key(docId, tail) {
    return `${docId}\0${tail}`;
  }

  set(docId, prefixTail, completion) {
    if (!completion) return;
    const key = this._key(docId, prefixTail);
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { docId, prefixTail, completion, ts: Date.now() });
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  /**
   * Checks exact cache hit OR 0-token Prefix Continuation:
   * If user typed forward along a previously suggested ghost-text, returns the remaining suffix
   * instantaneously in 0ms with 0 API requests!
   */
  lookup(docId, currentPrefixTail) {
    const exactKey = this._key(docId, currentPrefixTail);
    if (this.map.has(exactKey)) {
      const entry = this.map.get(exactKey);
      this.map.delete(exactKey);
      this.map.set(exactKey, entry);
      return { hit: true, type: "exact", completion: entry.completion };
    }
    // Scan recent entries for the same document for prefix continuation
    const entries = Array.from(this.map.values()).reverse();
    for (const entry of entries) {
      if (entry.docId !== docId) continue;
      if (
        currentPrefixTail.length > entry.prefixTail.length &&
        currentPrefixTail.startsWith(entry.prefixTail)
      ) {
        const typedDelta = currentPrefixTail.slice(entry.prefixTail.length);
        if (typedDelta.length > 0 && entry.completion.startsWith(typedDelta)) {
          const remainder = entry.completion.slice(typedDelta.length);
          if (remainder.length > 0) {
            return { hit: true, type: "continuation", completion: remainder };
          }
        }
      }
    }
    return { hit: false, type: "miss", completion: "" };
  }

  clear() {
    this.map.clear();
  }
}

class ReefFimController {
  constructor({ callDaemon, onUsageUpdate, onWarn200k, debounceMs = 600 }) {
    this.enabled = false;
    this.model = "";
    this.warnThreshold = 200000;
    this.debounceMs = debounceMs;
    this.callDaemon = callDaemon;
    this.onUsageUpdate = onUsageUpdate;
    this.onWarn200k = onWarn200k;
    this.cache = new FimLruCache(64);
    this.lastInsertAtByDoc = new Map();
    this.seq = 0;
  }

  setConfig({ enabled, model, warnThreshold }) {
    const nextEnabled = !!enabled;
    if (!nextEnabled && this.enabled) {
      this.cache.clear();
    }
    this.enabled = nextEnabled;
    if (typeof model === "string") this.model = model;
    if (typeof warnThreshold === "number" && warnThreshold >= 10000) {
      this.warnThreshold = warnThreshold;
    }
  }

  /**
   * Called from `vscode.workspace.onDidChangeTextDocument`:
   * Marks whether the latest change was a forward text insertion (true) or deletion/backspace (false).
   */
  noteDocumentChange(docUri, contentChanges) {
    if (!this.enabled || !docUri || !Array.isArray(contentChanges) || !contentChanges.length) {
      return;
    }
    const isForwardInsert = contentChanges.some(
      (c) => typeof c.text === "string" && c.text.length > 0 && c.text.length <= 80
    );
    const isPureDelete = contentChanges.every(
      (c) => (!c.text || c.text.length === 0) && c.rangeLength > 0
    );
    if (isPureDelete) {
      this.lastInsertAtByDoc.set(docUri, { inserted: false, ts: Date.now() });
    } else if (isForwardInsert) {
      this.lastInsertAtByDoc.set(docUri, { inserted: true, ts: Date.now() });
    }
  }

  async requestCompletion({
    docId,
    scheme,
    filePath,
    languageId,
    prefix,
    suffix,
    linePrefix,
    lineSuffix,
    prevLineText,
    token,
  }) {
    if (!this.enabled) return "";
    const recent = this.lastInsertAtByDoc.get(docId);
    const recentlyInsertedText = recent ? recent.inserted && Date.now() - recent.ts < 3500 : false;
    if (
      !shouldTriggerSmartFim({
        enabled: this.enabled,
        scheme,
        filePath,
        linePrefix,
        lineSuffix,
        prevLineText,
        recentlyInsertedText,
      })
    ) {
      return "";
    }

    const tailKey = String(prefix || "").slice(-400);
    const cached = this.cache.lookup(docId, tailKey);
    if (cached.hit) {
      return cached.completion;
    }

    const mySeq = ++this.seq;
    // Debounce idle pause; abort immediately if next keystroke cancels token
    if (this.debounceMs > 0) {
      const ok = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(true), this.debounceMs);
        if (token && typeof token.onCancellationRequested === "function") {
          token.onCancellationRequested(() => {
            clearTimeout(timer);
            resolve(false);
          });
        }
      });
      if (!ok || (token && token.isCancellationRequested) || mySeq !== this.seq || !this.enabled) {
        return "";
      }
    }

    try {
      const res = await this.callDaemon("inline_complete", {
        path: filePath,
        language: languageId || "text",
        prefix,
        suffix,
      });
      if (!res || !res.ok || !res.enabled) return "";
      if (typeof this.onUsageUpdate === "function") {
        this.onUsageUpdate(res);
      }
      if (res.warning_triggered && typeof this.onWarn200k === "function") {
        this.onWarn200k(res);
      }
      if ((token && token.isCancellationRequested) || mySeq !== this.seq || !this.enabled) {
        return "";
      }
      const completion = String(res.completion || "");
      if (completion) {
        this.cache.set(docId, tailKey, completion);
      }
      return completion;
    } catch {
      return "";
    }
  }
}

module.exports = {
  isSkippedDocumentPath,
  shouldTriggerSmartFim,
  FimLruCache,
  ReefFimController,
};
