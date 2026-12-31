/**
 * Reef v1.4.0 — Interactive Visual File & Hunk Review Engine
 *
 * Opens modified and newly created files directly in the Center Editor (ViewColumn.One),
 * highlights changed hunks inline with subtle emerald/coral decorations, and places
 * clickable CodeLens actions (`Keep Change` / `Discard Change` / `Next` / `Side-by-Side Diff`)
 * directly above every changed hunk (or `Keep New File` / `Discard File` at line 1 for new files).
 *
 * Pure diff & hunk manipulation functions are exported separately for deterministic unit & fuzz testing.
 */
const fs = require("fs");
const path = require("path");

function detectEol(text) {
  const s = String(text || "");
  const crlf = (s.match(/\r\n/g) || []).length;
  const lf = (s.match(/(?<!\r)\n/g) || []).length;
  return crlf > lf ? "\r\n" : "\n";
}

function splitLinesPreservingMeta(text) {
  const s = String(text || "");
  if (s.length === 0) {
    return { lines: [], eol: "\n", trailingNewline: false };
  }
  const eol = detectEol(s);
  const normalized = s.replace(/\r\n/g, "\n");
  const trailingNewline = normalized.endsWith("\n");
  const body = trailingNewline ? normalized.slice(0, -1) : normalized;
  const lines = body.length === 0 && !trailingNewline ? [] : body.split("\n");
  return { lines, eol, trailingNewline };
}

function joinLinesWithMeta(lines, eol, trailingNewline) {
  if (!lines || lines.length === 0) return "";
  return lines.join(eol) + (trailingNewline ? eol : "");
}

/**
 * Computes minimal line-level edit operations (`equal` | `del` | `ins`) between `oldLines` and `newLines`.
 * Uses exact prefix/suffix trimming + LCS DP (with bounded fallback for gigantic files > 4000 changed lines).
 */
function diffLineOps(oldLines, newLines) {
  const n = oldLines.length;
  const m = newLines.length;
  let prefix = 0;
  while (prefix < n && prefix < m && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    oldLines[n - 1 - suffix] === newLines[m - 1 - suffix]
  ) {
    suffix++;
  }

  const ops = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: "equal", oldIdx: i, newIdx: i, text: oldLines[i] });
  }

  const aLen = n - prefix - suffix;
  const bLen = m - prefix - suffix;

  if (aLen === 0) {
    for (let j = 0; j < bLen; j++) {
      ops.push({ type: "ins", newIdx: prefix + j, text: newLines[prefix + j] });
    }
  } else if (bLen === 0) {
    for (let i = 0; i < aLen; i++) {
      ops.push({ type: "del", oldIdx: prefix + i, text: oldLines[prefix + i] });
    }
  } else if (aLen * bLen <= 1600000) {
    // Standard exact LCS dynamic programming
    const cols = bLen + 1;
    const dp = new Int32Array((aLen + 1) * cols);
    for (let i = aLen - 1; i >= 0; i--) {
      const rowOff = i * cols;
      const nextRowOff = (i + 1) * cols;
      const aLine = oldLines[prefix + i];
      for (let j = bLen - 1; j >= 0; j--) {
        if (aLine === newLines[prefix + j]) {
          dp[rowOff + j] = dp[nextRowOff + j + 1] + 1;
        } else {
          const down = dp[nextRowOff + j];
          const right = dp[rowOff + j + 1];
          dp[rowOff + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < aLen && j < bLen) {
      if (oldLines[prefix + i] === newLines[prefix + j]) {
        ops.push({ type: "equal", oldIdx: prefix + i, newIdx: prefix + j, text: oldLines[prefix + i] });
        i++;
        j++;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
        ops.push({ type: "del", oldIdx: prefix + i, text: oldLines[prefix + i] });
        i++;
      } else {
        ops.push({ type: "ins", newIdx: prefix + j, text: newLines[prefix + j] });
        j++;
      }
    }
    while (i < aLen) {
      ops.push({ type: "del", oldIdx: prefix + i, text: oldLines[prefix + i] });
      i++;
    }
    while (j < bLen) {
      ops.push({ type: "ins", newIdx: prefix + j, text: newLines[prefix + j] });
      j++;
    }
  } else {
    // Bounded O(N+M) fallback for huge generated files: treat middle slice as a single hunk
    for (let i = 0; i < aLen; i++) {
      ops.push({ type: "del", oldIdx: prefix + i, text: oldLines[prefix + i] });
    }
    for (let j = 0; j < bLen; j++) {
      ops.push({ type: "ins", newIdx: prefix + j, text: newLines[prefix + j] });
    }
  }

  for (let k = 0; k < suffix; k++) {
    ops.push({
      type: "equal",
      oldIdx: n - suffix + k,
      newIdx: m - suffix + k,
      text: oldLines[n - suffix + k],
    });
  }
  return ops;
}

/**
 * Groups contiguous delete/insert runs into independent actionable Hunks (0-based line coordinates).
 */
function computeLineHunks(baselineText, currentText) {
  const oldMeta = splitLinesPreservingMeta(baselineText);
  const newMeta = splitLinesPreservingMeta(currentText);
  const ops = diffLineOps(oldMeta.lines, newMeta.lines);

  const hunks = [];
  let curOld = 0;
  let curNew = 0;
  let i = 0;

  while (i < ops.length) {
    if (ops[i].type === "equal") {
      curOld++;
      curNew++;
      i++;
      continue;
    }
    const oldStart = curOld;
    const newStart = curNew;
    const oldLines = [];
    const newLines = [];
    while (i < ops.length && ops[i].type !== "equal") {
      if (ops[i].type === "del") {
        oldLines.push(ops[i].text);
        curOld++;
      } else if (ops[i].type === "ins") {
        newLines.push(ops[i].text);
        curNew++;
      }
      i++;
    }
    const kind =
      oldLines.length === 0
        ? "added"
        : newLines.length === 0
        ? "deleted"
        : "modified";
    hunks.push({
      id: hunks.length,
      kind,
      oldStart,
      oldCount: oldLines.length,
      newStart,
      newCount: newLines.length,
      oldLines,
      newLines,
    });
  }
  return hunks;
}

/**
 * Accepts ('Keep') ONLY hunk `hunkIndex` by folding its `newLines` into `baselineText`.
 * All other unreviewed hunks remain untouched and highlighted.
 */
function applyKeepHunkToBaseline(baselineText, currentText, hunkIndex) {
  const hunks = computeLineHunks(baselineText, currentText);
  const h = hunks[hunkIndex];
  if (!h) return baselineText;
  const oldMeta = splitLinesPreservingMeta(baselineText);
  const curMeta = splitLinesPreservingMeta(currentText);
  const nextLines = oldMeta.lines.slice();
  nextLines.splice(h.oldStart, h.oldCount, ...h.newLines);
  const eol = oldMeta.lines.length ? oldMeta.eol : curMeta.eol;
  const trailing = oldMeta.lines.length ? oldMeta.trailingNewline : curMeta.trailingNewline;
  return joinLinesWithMeta(nextLines, eol, trailing);
}

/**
 * Rejects ('Discard') ONLY hunk `hunkIndex` by restoring its `oldLines` into `currentText`.
 * Preserves 100% of every other hunk and any manual user edits elsewhere in the file.
 */
function applyDiscardHunkToCurrent(baselineText, currentText, hunkIndex) {
  const hunks = computeLineHunks(baselineText, currentText);
  const h = hunks[hunkIndex];
  if (!h) return currentText;
  const curMeta = splitLinesPreservingMeta(currentText);
  const oldMeta = splitLinesPreservingMeta(baselineText);
  const nextLines = curMeta.lines.slice();
  nextLines.splice(h.newStart, h.newCount, ...h.oldLines);
  const eol = curMeta.lines.length ? curMeta.eol : oldMeta.eol;
  const trailing = curMeta.lines.length ? curMeta.trailingNewline : oldMeta.trailingNewline;
  return joinLinesWithMeta(nextLines, eol, trailing);
}

function stripWinVerbatimPrefix(p) {
  return String(p || "").replace(/^\\\\\?\\/, "");
}

function normalizeFsKey(p) {
  return stripWinVerbatimPrefix(String(p || "").trim())
    .replace(/\\/g, "/")
    .toLowerCase();
}

/**
 * Live VS Code / VSCodium Interactive Review Controller:
 * - Zero DecorationType leaks (reuses one single decoration set for the entire extension lifetime).
 * - Provides inline emerald/coral decorations + CodeLens `Keep Change` / `Discard Change` per hunk.
 */
class ReefInlineReviewController {
  constructor({ vscode, getWorkspaceRoot, callDaemon, onReviewUpdated }) {
    this.vscode = vscode;
    this.getWorkspaceRoot = getWorkspaceRoot;
    this.callDaemon = callDaemon;
    this.onReviewUpdated = onReviewUpdated;
    this.entriesByAbsKey = new Map();
    this.allBackupIds = [];
    this._onDidChangeCodeLenses = new vscode.EventEmitter();
    this.onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;

    // Single reusable DecorationTypes (B-02 zero-leak guarantee)
    this.addedLineDeco = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: "rgba(16, 185, 129, 0.14)",
      borderWidth: "0 0 0 3px",
      borderStyle: "solid",
      borderColor: "#10b981",
      overviewRulerColor: "#10b981",
      overviewRulerLane: vscode.OverviewRulerLane ? vscode.OverviewRulerLane.Left : 1,
    });
    this.deletedMarkerDeco = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      borderWidth: "2px 0 0 0",
      borderStyle: "dashed",
      borderColor: "rgba(239, 68, 68, 0.72)",
      overviewRulerColor: "#ef4444",
      overviewRulerLane: vscode.OverviewRulerLane ? vscode.OverviewRulerLane.Left : 1,
    });
  }

  dispose() {
    this.entriesByAbsKey.clear();
    try { this.addedLineDeco.dispose(); } catch {}
    try { this.deletedMarkerDeco.dispose(); } catch {}
    try { this._onDidChangeCodeLenses.dispose(); } catch {}
  }

  _resolveEntryForUri(uri) {
    if (!uri || !uri.fsPath) return null;
    return this.entriesByAbsKey.get(normalizeFsKey(uri.fsPath)) || null;
  }

  async loadFromBackupIds(backupIds) {
    const ws = this.getWorkspaceRoot();
    const cleanIds = Array.isArray(backupIds) ? backupIds.filter(Boolean) : [];
    if (cleanIds.length) {
      this.allBackupIds = Array.from(new Set([...this.allBackupIds, ...cleanIds]));
    }
    if (!this.allBackupIds.length) {
      return [];
    }
    const res = await this.callDaemon("inspect_diffs", {
      workspace: ws,
      backup_ids: this.allBackupIds,
    });
    const diffs = Array.isArray(res && res.diffs) ? res.diffs : [];
    this.entriesByAbsKey.clear();
    for (const d of diffs) {
      const curAbs = stripWinVerbatimPrefix(
        d.current_file_abs || (path.isAbsolute(d.path) ? d.path : path.join(ws, d.path))
      );
      const bakAbs = d.backup_file_abs ? stripWinVerbatimPrefix(d.backup_file_abs) : null;
      let baselineText = "";
      if (d.op !== "created" && bakAbs && fs.existsSync(bakAbs)) {
        try {
          baselineText = fs.readFileSync(bakAbs, "utf8");
        } catch {}
      }
      const entry = {
        displayPath: d.path,
        absPath: curAbs,
        op: d.op || (bakAbs ? "modified" : "created"),
        backupId: d.backup_id,
        backupFileAbs: bakAbs,
        addedLines: Number(d.added_lines || 0),
        removedLines: Number(d.removed_lines || 0),
        baselineText,
      };
      const keyTarget = entry.op === "deleted" && entry.backupFileAbs ? entry.backupFileAbs : curAbs;
      this.entriesByAbsKey.set(normalizeFsKey(keyTarget), entry);
    }
    this.refreshVisibleEditors();
    return diffs;
  }

  async openReview({ backupIds, filePath }) {
    const diffs = await this.loadFromBackupIds(backupIds);
    const ws = this.getWorkspaceRoot();
    let targets = Array.from(this.entriesByAbsKey.values());
    if (filePath) {
      const normReq = String(filePath).trim().replace(/\\/g, "/").toLowerCase();
      const matched = targets.filter(
        (e) =>
          e.displayPath.replace(/\\/g, "/").toLowerCase() === normReq ||
          normalizeFsKey(e.absPath) === normalizeFsKey(path.isAbsolute(filePath) ? filePath : path.join(ws, filePath))
      );
      if (matched.length) targets = matched;
    }

    if (!targets.length) {
      // Fallback: if caller passed a concrete existing file path, still open the real file directly!
      if (filePath) {
        const direct = path.isAbsolute(filePath) ? filePath : path.join(ws, filePath);
        if (fs.existsSync(direct)) {
          const doc = await this.vscode.workspace.openTextDocument(this.vscode.Uri.file(direct));
          await this.vscode.window.showTextDocument(doc, {
            viewColumn: this.vscode.ViewColumn.One,
            preview: false,
          });
          return { opened: 1, diffs };
        }
      }
      this.vscode.window.showInformationMessage("Reef: No pending file changes to review.");
      return { opened: 0, diffs };
    }

    let opened = 0;
    for (const entry of targets.slice(0, 5)) {
      const openAbs = entry.op === "deleted" && entry.backupFileAbs ? entry.backupFileAbs : entry.absPath;
      if (!openAbs || !fs.existsSync(openAbs)) continue;
      const doc = await this.vscode.workspace.openTextDocument(this.vscode.Uri.file(openAbs));
      const editor = await this.vscode.window.showTextDocument(doc, {
        viewColumn: this.vscode.ViewColumn.One,
        preview: false,
      });
      this.decorateEditor(editor);
      if (entry.op === "modified") {
        const hunks = computeLineHunks(entry.baselineText, doc.getText());
        if (hunks.length > 0) {
          const targetLine = Math.max(0, Math.min(hunks[0].newStart, Math.max(0, doc.lineCount - 1)));
          const range = new this.vscode.Range(targetLine, 0, targetLine, 0);
          editor.revealRange(range, this.vscode.TextEditorRevealType ? this.vscode.TextEditorRevealType.InCenter : 2);
        }
      }
      opened++;
    }
    this._onDidChangeCodeLenses.fire();
    return { opened, diffs };
  }

  refreshVisibleEditors() {
    const editors = (this.vscode.window && this.vscode.window.visibleTextEditors) || [];
    for (const ed of editors) {
      this.decorateEditor(ed);
    }
    this._onDidChangeCodeLenses.fire();
  }

  decorateEditor(editor) {
    if (!editor || !editor.document) return;
    const entry = this._resolveEntryForUri(editor.document.uri);
    if (!entry || entry.op !== "modified") {
      editor.setDecorations(this.addedLineDeco, []);
      editor.setDecorations(this.deletedMarkerDeco, []);
      return;
    }
    const text = editor.document.getText();
    const hunks = computeLineHunks(entry.baselineText, text);
    const addedRanges = [];
    const deletedDecos = [];
    const maxLine = Math.max(0, editor.document.lineCount - 1);

    for (const h of hunks) {
      if (h.newCount > 0) {
        const sLine = Math.min(h.newStart, maxLine);
        const eLine = Math.min(h.newStart + h.newCount - 1, maxLine);
        addedRanges.push(new this.vscode.Range(sLine, 0, eLine, 0));
      } else if (h.oldCount > 0) {
        const anchor = Math.min(h.newStart, maxLine);
        deletedDecos.push({
          range: new this.vscode.Range(anchor, 0, anchor, 0),
          renderOptions: {
            after: {
              contentText: `   (-${h.oldCount} line${h.oldCount === 1 ? "" : "s"} removed)`,
              color: "#f87171",
              fontStyle: "italic",
            },
          },
        });
      }
    }
    editor.setDecorations(this.addedLineDeco, addedRanges);
    editor.setDecorations(this.deletedMarkerDeco, deletedDecos);
  }

  provideCodeLenses(document) {
    const entry = this._resolveEntryForUri(document.uri);
    if (!entry) return [];
    const lenses = [];
    const key = normalizeFsKey(document.uri.fsPath);

    if (entry.op === "created") {
      const top = new this.vscode.Range(0, 0, 0, 0);
      lenses.push(
        new this.vscode.CodeLens(top, {
          title: `$(check) Keep New File (+${entry.addedLines} lines)`,
          tooltip: "Accept and keep this newly created file",
          command: "reef.reviewKeepFile",
          arguments: [key],
        }),
        new this.vscode.CodeLens(top, {
          title: "$(discard) Discard File",
          tooltip: "Remove this newly created file",
          command: "reef.reviewDiscardFile",
          arguments: [key],
        })
      );
      return lenses;
    }

    if (entry.op === "deleted") {
      const top = new this.vscode.Range(0, 0, 0, 0);
      lenses.push(
        new this.vscode.CodeLens(top, {
          title: "$(discard) Restore Deleted File",
          tooltip: "Restore this deleted file from pre-edit backup",
          command: "reef.reviewDiscardFile",
          arguments: [key],
        }),
        new this.vscode.CodeLens(top, {
          title: "$(check) Confirm Deletion",
          tooltip: "Keep file deletion and dismiss review",
          command: "reef.reviewKeepFile",
          arguments: [key],
        })
      );
      return lenses;
    }

    // Modified file: compute live hunks against current Editor text so line positions never drift
    const hunks = computeLineHunks(entry.baselineText, document.getText());
    const maxLine = Math.max(0, document.lineCount - 1);
    for (let idx = 0; idx < hunks.length; idx++) {
      const h = hunks[idx];
      const anchorLine = Math.max(0, Math.min(h.newStart, maxLine));
      const range = new this.vscode.Range(anchorLine, 0, anchorLine, 0);
      const deltaTag =
        h.kind === "added"
          ? `+${h.newCount}`
          : h.kind === "deleted"
          ? `-${h.oldCount}`
          : `+${h.newCount} -${h.oldCount}`;

      lenses.push(
        new this.vscode.CodeLens(range, {
          title: `$(check) Keep Change (${deltaTag})`,
          tooltip: "Accept this specific change and keep it",
          command: "reef.reviewKeepHunk",
          arguments: [key, idx],
        }),
        new this.vscode.CodeLens(range, {
          title: "$(discard) Discard Change",
          tooltip: "Revert only this change back to original lines",
          command: "reef.reviewDiscardHunk",
          arguments: [key, idx],
        })
      );
      if (hunks.length > 1) {
        const nextIdx = (idx + 1) % hunks.length;
        const nextLine = Math.max(0, Math.min(hunks[nextIdx].newStart, maxLine));
        lenses.push(
          new this.vscode.CodeLens(range, {
            title: `$(arrow-down) Next (${idx + 1}/${hunks.length})`,
            tooltip: "Jump to next change in this file",
            command: "reef.reviewJumpLine",
            arguments: [document.uri, nextLine],
          })
        );
      }
      if (entry.backupFileAbs && fs.existsSync(entry.backupFileAbs)) {
        lenses.push(
          new this.vscode.CodeLens(range, {
            title: "$(diff) Side-by-Side Diff",
            tooltip: "Open 2-column VS Code diff comparison",
            command: "reef.reviewSideBySideDiff",
            arguments: [key],
          })
        );
      }
    }
    return lenses;
  }

  async keepHunk(absKey, hunkIndex) {
    const entry = this.entriesByAbsKey.get(absKey);
    if (!entry) return;
    const doc = await this.vscode.workspace.openTextDocument(this.vscode.Uri.file(entry.absPath));
    const currentText = doc.getText();
    const nextBaseline = applyKeepHunkToBaseline(entry.baselineText, currentText, hunkIndex);
    entry.baselineText = nextBaseline;

    const remainingHunks = computeLineHunks(entry.baselineText, currentText);
    const ws = this.getWorkspaceRoot();
    if (remainingHunks.length === 0) {
      await this.keepFile(absKey);
      return;
    }
    const res = await this.callDaemon("review_accept_change", {
      workspace: ws,
      file_path: entry.displayPath,
      backup_ids: this.allBackupIds,
      baseline_content: nextBaseline,
    });
    this.refreshVisibleEditors();
    this._emitReviewState(res && res.remaining_diffs);
  }

  async discardHunk(absKey, hunkIndex) {
    const entry = this.entriesByAbsKey.get(absKey);
    if (!entry) return;
    const uri = this.vscode.Uri.file(entry.absPath);
    const doc = await this.vscode.workspace.openTextDocument(uri);
    const currentText = doc.getText();
    const nextCurrent = applyDiscardHunkToCurrent(entry.baselineText, currentText, hunkIndex);

    const edit = new this.vscode.WorkspaceEdit();
    const lastLine = Math.max(0, doc.lineCount - 1);
    const lastChar = doc.lineCount > 0 ? doc.lineAt(lastLine).text.length : 0;
    edit.replace(uri, new this.vscode.Range(0, 0, lastLine, lastChar), nextCurrent);
    await this.vscode.workspace.applyEdit(edit);
    await doc.save();

    const remainingHunks = computeLineHunks(entry.baselineText, nextCurrent);
    if (remainingHunks.length === 0) {
      await this.keepFile(absKey);
      return;
    }
    this.refreshVisibleEditors();
    const diffs = await this.loadFromBackupIds(this.allBackupIds);
    this._emitReviewState(diffs);
  }

  async keepFile(absKeyOrPath) {
    const entry = this._findEntry(absKeyOrPath);
    const ws = this.getWorkspaceRoot();
    const targetPath = entry ? entry.displayPath : String(absKeyOrPath || "");
    if (!targetPath) return;
    const res = await this.callDaemon("review_accept_change", {
      workspace: ws,
      file_path: targetPath,
      backup_ids: this.allBackupIds,
    });
    if (entry) {
      this.entriesByAbsKey.delete(normalizeFsKey(entry.absPath));
      if (entry.backupFileAbs) this.entriesByAbsKey.delete(normalizeFsKey(entry.backupFileAbs));
    }
    this.refreshVisibleEditors();
    this._emitReviewState(res && res.remaining_diffs);
  }

  async discardFile(absKeyOrPath) {
    const entry = this._findEntry(absKeyOrPath);
    const ws = this.getWorkspaceRoot();
    const targetPath = entry ? entry.displayPath : String(absKeyOrPath || "");
    if (!targetPath) return;
    await this.callDaemon("rollback_changes", {
      workspace: ws,
      backup_ids: this.allBackupIds,
      file_path: targetPath,
    });
    // Also remove from pending manifests so it leaves #reviewBar cleanly
    const res = await this.callDaemon("review_accept_change", {
      workspace: ws,
      file_path: targetPath,
      backup_ids: this.allBackupIds,
    });
    if (entry) {
      this.entriesByAbsKey.delete(normalizeFsKey(entry.absPath));
      if (entry.backupFileAbs) this.entriesByAbsKey.delete(normalizeFsKey(entry.backupFileAbs));
    }
    this.refreshVisibleEditors();
    this._emitReviewState(res && res.remaining_diffs);
  }

  async keepAll(backupIds) {
    const ws = this.getWorkspaceRoot();
    const ids = Array.isArray(backupIds) && backupIds.length ? backupIds : this.allBackupIds;
    const diffs = await this.loadFromBackupIds(ids);
    for (const d of diffs) {
      await this.callDaemon("review_accept_change", {
        workspace: ws,
        file_path: d.path,
        backup_ids: this.allBackupIds,
      });
    }
    this.entriesByAbsKey.clear();
    this.allBackupIds = [];
    this.refreshVisibleEditors();
    this._emitReviewState([]);
  }

  async discardAll(backupIds) {
    const ws = this.getWorkspaceRoot();
    const ids = Array.isArray(backupIds) && backupIds.length ? backupIds : this.allBackupIds;
    if (ids.length) {
      await this.callDaemon("rollback_changes", {
        workspace: ws,
        backup_ids: ids,
      });
    }
    this.entriesByAbsKey.clear();
    this.allBackupIds = [];
    this.refreshVisibleEditors();
    this._emitReviewState([]);
  }

  async openSideBySideDiff(absKey) {
    const entry = this.entriesByAbsKey.get(absKey);
    if (!entry || !entry.backupFileAbs || !fs.existsSync(entry.backupFileAbs)) return;
    await this.vscode.commands.executeCommand(
      "vscode.diff",
      this.vscode.Uri.file(entry.backupFileAbs),
      this.vscode.Uri.file(entry.absPath),
      `Reef Diff: ${entry.displayPath}`,
      { viewColumn: this.vscode.ViewColumn.One }
    );
  }

  _findEntry(absKeyOrPath) {
    if (this.entriesByAbsKey.has(absKeyOrPath)) {
      return this.entriesByAbsKey.get(absKeyOrPath);
    }
    const norm = String(absKeyOrPath || "").trim().replace(/\\/g, "/").toLowerCase();
    for (const e of this.entriesByAbsKey.values()) {
      if (
        e.displayPath.replace(/\\/g, "/").toLowerCase() === norm ||
        normalizeFsKey(e.absPath) === norm
      ) {
        return e;
      }
    }
    return null;
  }

  _emitReviewState(remainingDiffs) {
    if (typeof this.onReviewUpdated === "function") {
      this.onReviewUpdated(Array.isArray(remainingDiffs) ? remainingDiffs : []);
    }
  }
}

module.exports = {
  detectEol,
  splitLinesPreservingMeta,
  joinLinesWithMeta,
  computeLineHunks,
  applyKeepHunkToBaseline,
  applyDiscardHunkToCurrent,
  ReefInlineReviewController,
};
