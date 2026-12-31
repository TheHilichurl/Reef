(function () {
  const vscode = acquireVsCodeApi();
  const F = window.ReefFormatter || {
    escHtml: (s) =>
      String(s || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;"),
    renderRichMarkdown: (s) => String(s || ""),
    highlightJson: (s) => String(s || ""),
  };
  const B = window.ReefBrand || {
    BRAND: { name: "Reef", short: "Reef" },
    THEME_LIST: [],
    THEMES: {},
    resolveTheme: () => ({ id: "obsidian", name: "Obsidian Blue", kind: "dark", accent: "#2563eb", skyBright: "#60a5fa", iconBg1: "#0d111a", iconBg2: "#162036", iconRing: "#60a5fa", iconCore: "#ffffff", borderHi: "#3a4459" }),
    buildAppIconSvg: () => "",
  };

  const PERM_MODES = [
    {
      id: "review",
      label: "Request Review",
      desc: "Run commands in sandbox; ask before sensitive operations.",
      icon: `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" stroke-linecap="round"/><circle cx="8" cy="10.2" r="0.8" fill="currentColor"/></svg>`,
    },
    {
      id: "auto",
      label: "Auto",
      desc: "Automatically decide if commands run.",
      icon: `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45"><path d="M8 2.2l5 2.1v3.6c0 3.1-2.1 5.3-5 6.1-2.9-.8-5-3-5-6.1V4.3l5-2.1z" stroke-linejoin="round"/></svg>`,
    },
    {
      id: "turbo",
      label: "Turbo",
      badge: "From settings",
      desc: "Run all commands without restrictions.",
      icon: `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45"><path d="M8 2.2l5 2.1v3.6c0 3.1-2.1 5.3-5 6.1-2.9-.8-5-3-5-6.1V4.3l5-2.1z" stroke-linejoin="round"/><path d="M8 5.6v3.1" stroke-linecap="round"/><circle cx="8" cy="10.8" r="0.7" fill="currentColor"/></svg>`,
    },
  ];

  const WORKFLOW_MODES = [
    { id: "act", label: "Standard", desc: "Full coding & computer actions" },
    { id: "plan", label: "Plan", desc: "Read-only architecture planning" },
    { id: "pc_ops", label: "PC-Ops", desc: "Windows GUI + ReefOCR focus" },
    { id: "debug", label: "Debug", desc: "DAP interactive debugging" },
    { id: "research", label: "Research", desc: "Read-only deep codebase/web audit" },
  ];

  function fileFormatMeta(filename) {
    const ext = String(filename || "").split(".").pop().toLowerCase();
    const map = {
      rs: { col: "#f97316", tag: "RS" },
      js: { col: "#eab308", tag: "JS" },
      mjs: { col: "#eab308", tag: "JS" },
      cjs: { col: "#eab308", tag: "JS" },
      ts: { col: "#3b82f6", tag: "TS" },
      tsx: { col: "#3b82f6", tag: "TSX" },
      jsx: { col: "#38bdf8", tag: "JSX" },
      py: { col: "#14b8a6", tag: "PY" },
      go: { col: "#06b6d4", tag: "GO" },
      json: { col: "#f59e0b", tag: "JSON" },
      toml: { col: "#a855f7", tag: "TOML" },
      yaml: { col: "#ec4899", tag: "YAML" },
      yml: { col: "#ec4899", tag: "YML" },
      md: { col: "#60a5fa", tag: "MD" },
      html: { col: "#f97316", tag: "HTML" },
      css: { col: "#38bdf8", tag: "CSS" },
      ps1: { col: "#3b82f6", tag: "PS1" },
      sh: { col: "#22c55e", tag: "SH" },
      cmd: { col: "#94a3b8", tag: "CMD" },
      pdf: { col: "#ef4444", tag: "PDF" },
      doc: { col: "#2563eb", tag: "DOC" },
      docx: { col: "#2563eb", tag: "DOCX" },
      xls: { col: "#16a34a", tag: "XLS" },
      xlsx: { col: "#16a34a", tag: "XLSX" },
      csv: { col: "#22c55e", tag: "CSV" },
      ppt: { col: "#ea580c", tag: "PPT" },
      pptx: { col: "#ea580c", tag: "PPTX" },
      mp3: { col: "#a855f7", tag: "MP3" },
      wav: { col: "#a855f7", tag: "WAV" },
      m4a: { col: "#a855f7", tag: "M4A" },
      ogg: { col: "#a855f7", tag: "OGG" },
      flac: { col: "#a855f7", tag: "FLAC" },
      mp4: { col: "#ec4899", tag: "MP4" },
      webm: { col: "#ec4899", tag: "WEBM" },
      mkv: { col: "#ec4899", tag: "MKV" },
      zip: { col: "#64748b", tag: "ZIP" },
      vsix: { col: "#64748b", tag: "VSIX" },
      apk: { col: "#22c55e", tag: "APK" },
      sqlite: { col: "#06b6d4", tag: "DB" },
      db: { col: "#06b6d4", tag: "DB" },
      sql: { col: "#06b6d4", tag: "SQL" },
      exe: { col: "#94a3b8", tag: "BIN" },
      dll: { col: "#94a3b8", tag: "DLL" },
    };
    const info = map[ext] || { col: "#94a3b8", tag: (ext || "FILE").slice(0, 4).toUpperCase() };
    const svg = `<svg width="18" height="18" viewBox="0 0 18 18" fill="none">
      <path d="M3.5 2.2h6.8L14.5 6.4v9.4a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z" fill="${info.col}" fill-opacity="0.16" stroke="${info.col}" stroke-width="1.25" stroke-linejoin="round"/>
      <path d="M10.2 2.2v4.3h4.3" stroke="${info.col}" stroke-width="1.2" stroke-linejoin="round"/>
      <path d="M5.5 10.6h7M5.5 13.1h4.6" stroke="${info.col}" stroke-width="1.2" stroke-linecap="round"/>
    </svg>`;
    return { ...info, svg };
  }

  const EFFORT_TIERS = [
    { id: "default", label: "Auto", short: "Auto" },
    { id: "off", label: "Off", short: "Off" },
    { id: "low", label: "Low", short: "Low" },
    { id: "medium", label: "Medium", short: "Med" },
    { id: "high", label: "High", short: "High" },
    { id: "max", label: "Max", short: "Max" },
  ];

  const ICONS = {
    copy: `<svg class="ic sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="5.5" y="5.5" width="7.5" height="8" rx="1.4"/><path d="M3.5 10.5V3.9A1.4 1.4 0 0 1 4.9 2.5h5.6" stroke-linecap="round"/></svg>`,
    check: `<svg class="ic sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3.2 8.4l3.1 3.1 6.5-6.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    retry: `<svg class="ic sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12.5 8a4.5 4.5 0 1 1-1.2-3.1M12.5 2.8v2.6H9.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    diff: `<svg class="ic sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 3.5v4M6 5.5h4M6 11.5h4" stroke-linecap="round"/><rect x="2.5" y="2" width="11" height="12" rx="1.6"/></svg>`,
    undo: `<svg class="ic sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4.5 6.5H10a3 3 0 1 1 0 6H6M4.5 6.5L7 4M4.5 6.5L7 9" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    chevR: `<svg class="ic xs" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 3.5l4.5 4.5L6 12.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    warn: `<svg class="ic xs" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 2.6L14 13H2L8 2.6z" stroke-linejoin="round"/><path d="M8 6.4v2.9" stroke-linecap="round"/><circle cx="8" cy="11.1" r="0.6" fill="currentColor"/></svg>`,
    gauge: `<svg class="ic sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 11.5a5.8 5.8 0 1 1 11 0" stroke-linecap="round"/><path d="M8 10.5l2.7-3.2" stroke-linecap="round"/></svg>`,
    close: `<svg class="ic sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 4l8 8M12 4l-8 8" stroke-linecap="round"/></svg>`,
    plus: `<svg class="ic sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 3.2v9.6M3.2 8h9.6" stroke-linecap="round"/></svg>`,
    search: `<svg class="ic sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.3"/><path d="M10.4 10.4l3 3" stroke-linecap="round"/></svg>`,
    edit: `<svg class="ic xs" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M11.4 2.6l2 2L5.6 12.4 3 13l.6-2.6 7.8-7.8z" stroke-linejoin="round"/></svg>`,
    pin: `<svg class="ic xs" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M5.5 2.5h5l-.6 3.6 2 1.9v1H4.1v-1l2-1.9-.6-3.6zM8 9v4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    download: `<svg class="ic xs" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 2.5v7.5M5.2 7.4L8 10.2l2.8-2.8M3 12.8h10" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    gear: `<svg class="ic sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  };

  const MI = window.ReefModelIcons || null;
  const ORCHESTRATOR_ID = "reef/orchestrator";

  function orchestratorIcon() {
    if (MI && typeof MI.renderOrchestratorIcon === "function") return MI.renderOrchestratorIcon(16);
    return `<svg class="ic model-ic" viewBox="0 0 24 24" fill="none"><path d="M12 2.2L20.8 12 12 21.8 3.2 12 12 2.2z" fill="var(--accent)" fill-opacity="0.22" stroke="var(--sky-bright)" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="12" r="3" fill="var(--sky-bright)"/></svg>`;
  }

  function providerFamilyIcon(model) {
    if (MI && typeof MI.renderModelIcon === "function") return MI.renderModelIcon(model, 16);
    if (model && model.id === ORCHESTRATOR_ID) return orchestratorIcon();
    return `<svg class="ic model-ic" viewBox="0 0 24 24" fill="none"><path d="M12 3l2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3z" fill="var(--sky-bright)"/></svg>`;
  }

  const state = {
    online: false,
    caps: null,
    activeTab: "chat",
    settingsTab: "general",
    mode: "act",
    permissionMode: "turbo",
    permPopoverOpen: false,
    activeModelId: "",
    effort: "default",
    orchPlannerModel: "",
    orchPlannerEffort: "high",
    orchExecutorModel: "",
    orchExecutorEffort: "low",
    modelEfforts: {},
    modelPopoverOpen: false,
    expandedModelId: "",
    themeId: "obsidian",
    customAccent: "",
    customBg: "",
    uiStyle: "standard",
    draftThemeId: "obsidian",
    draftAccent: "",
    nativeOverlayActive: false,
    mascotConfig: {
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
    busy: false,
    stopping: false,
    promptDeliveryMode: "queue",
    lastKnownScrollTop: 0,
    _lastPaneClientHeight: 0,
    sessionId: "sess_" + Date.now().toString(36),
    sessionTitle: "New conversation",
    sessions: [],
    historyOpen: false,
    historySearchOpen: false,
    historyQuery: "",
    historyScope: "all",
    activeEditor: null,
    activeCtxDismissed: false,
    queuedPrompts: [],
    streamRenderTimer: null,
    revealRafId: null,
    lastTailRenderAt: 0,
    liveTickTimer: null,
    messages: [],
    currentAssistant: null,
    planSteps: [],
    filesChanged: [],
    fileDiffMap: {},
    backupIds: [],
    turnCheckpoints: [],
    artifacts: [],
    workspaceArtifacts: [],
    subagents: [],
    recipes: [],
    schedules: [],
    bgProcesses: [],
    activeBgLogId: null,
    activeBgLogs: "",
    mcpPresets: [],
    mcpConfigured: {},
    skills: [],
    attachments: [],
    lastPromptTokens: 0,
    compactionCeiling: 500000,
    cacheMode: "auto",
    cacheHitPct: 0,
    totalCostUsd: 0,
    sttLanguage: "auto",
    gatewayTelemetry: null,
    telemetryRefreshedAt: 0,
    mentionFiles: [],
    mentionFolders: [],
    mentionSymbols: [],
    mentionMode: "all",
    mentionQuery: "",
    mentionActive: false,
    editingUserIdx: -1,
    renamingSessionId: "",
    currentWorkspacePath: "",
    currentWorkspaceName: "",
    isEmptyWindow: false,
    sessionWorkspace: null,
    wsBannerDismissed: false,
    unreadWhileScrolled: false,
    _driverWorkspace: "",
    _driverPipeName: "",
    _driverExtra: null,
    _consoleErrors: [],
    _uxDiag: [],
  };

  function recordWebviewDiag(kind, meta = {}) {
    try {
      const safe = {};
      if (meta && typeof meta === "object") {
        for (const [k, v] of Object.entries(meta)) {
          if (typeof v === "number" || typeof v === "boolean") safe[k] = v;
          else if (typeof v === "string") safe[k] = v.slice(0, 120);
        }
      }
      state._uxDiag.push({ ts: new Date().toISOString(), kind: String(kind || "event").slice(0, 48), meta: safe });
      if (state._uxDiag.length > 200) state._uxDiag.splice(0, state._uxDiag.length - 200);
    } catch {}
  }

  function copyUxDiagnosticsNow() {
    vscode.postMessage({
      type: "copyUxDiagnostics",
      events: state._uxDiag.slice(-100),
    });
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("error", (ev) => {
      try {
        const em = String((ev && ev.message) || ev || "error");
        state._consoleErrors.push(em);
        if (state._consoleErrors.length > 40) state._consoleErrors.shift();
        recordWebviewDiag("window_error", { message: em.slice(0, 120) });
      } catch {}
    });
    window.addEventListener("unhandledrejection", (ev) => {
      try {
        const rm = String((ev && ev.reason && (ev.reason.message || ev.reason)) || "rejection");
        state._consoleErrors.push(rm);
        if (state._consoleErrors.length > 40) state._consoleErrors.shift();
        recordWebviewDiag("unhandled_rejection", { message: rm.slice(0, 120) });
      } catch {}
    });
  }

  const SLASH_COMMANDS = [
    { cmd: "/plan", desc: "Switch to read-only Plan Mode" },
    { cmd: "/research", desc: "Switch to read-only Deep Research Mode" },
    { cmd: "/pc", desc: "Switch to Windows PC-Ops + ReefOCR Mode" },
    { cmd: "/debug", desc: "Switch to DAP Interactive Debug Mode" },
    { cmd: "/effort", desc: "Set thinking effort: /effort default|off|low|medium|high|max" },
    { cmd: "/theme", desc: "Open Theme & App Icon customizer" },
    { cmd: "/compact", desc: "Run Tier-2 Semantic Checkpoint Compaction now" },
    { cmd: "/swarm", desc: "Launch parallel multi-agent swarm: /swarm <goal>" },
    { cmd: "/skill:", desc: "Run a skill: /skill:<name> <task>" },
    { cmd: "/review", desc: "Review uncommitted git diff" },
    { cmd: "/recipe", desc: "Open YAML Automation Recipes tab" },
    { cmd: "/schedule", desc: "Open Cron & File-Watcher Scheduler tab" },
    { cmd: "/undo", desc: "Rollback latest file edits from backup" },
    { cmd: "/bugreport", desc: "Copy sanitized UX diagnostics log to clipboard" },
    { cmd: "/clear", desc: "Start a fresh conversation session" },
  ];

  const $ = (id) => document.getElementById(id);
  const esc = (s) => F.escHtml(s);

  function fmtTokens(n) {
    const v = Number(n || 0);
    if (v >= 1000000) return (v / 1000000).toFixed(2) + "M";
    if (v >= 1000) return (v / 1000).toFixed(1) + "K";
    return String(v);
  }

  function fmtBytes(n) {
    const b = Number(n || 0);
    if (!b || b < 0) return "";
    if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + " MB";
    if (b >= 1024) return (b / 1024).toFixed(1) + " KB";
    return b + " B";
  }

  function getQuotaInfo() {
    const acct = state.gatewayTelemetry && state.gatewayTelemetry.account;
    const balVnd = acct && acct.balance_vnd != null ? Number(acct.balance_vnd) : null;
    const balUsd = acct && acct.balance_usd != null ? Number(acct.balance_usd) : null;
    const exactBalVnd = acct && acct.exact_balance_vnd != null ? Number(acct.exact_balance_vnd) : balVnd;
    const freeLim = acct
      ? Number(acct.daily_free_limit_tokens || acct.daily_free_tokens || acct.free_quota_limit || 0)
      : 0;
    const rawRem = acct
      ? acct.daily_free_remaining_tokens != null
        ? acct.daily_free_remaining_tokens
        : acct.free_tokens_remaining != null
        ? acct.free_tokens_remaining
        : acct.free_quota_remaining != null
        ? acct.free_quota_remaining
        : acct.daily_free_remaining
      : null;
    const freeRem =
      rawRem != null
        ? Math.max(0, Number(rawRem))
        : freeLim > 0 && acct && acct.daily_free_used_tokens != null
        ? Math.max(0, freeLim - Number(acct.daily_free_used_tokens))
        : 0;
    const hasDailyQuota = freeLim > 0;
    const freeUsed = hasDailyQuota ? Math.max(0, freeLim - freeRem) : 0;
    const freePct = hasDailyQuota ? Math.max(0, Math.min(100, Math.round((freeRem / freeLim) * 100))) : 0;
    const balDisplay =
      balVnd !== null
        ? `${balVnd.toLocaleString("en-US")} đ`
        : balUsd !== null
        ? `$${balUsd.toFixed(2)}`
        : state.online
        ? "Connected"
        : "Offline";
    const hasPaidBalance = (balVnd !== null && balVnd > 0) || (balUsd !== null && balUsd > 0);
    let statusLabel = state.online ? "Connected" : "Offline";
    let statusCls = state.online ? "ok" : "empty";
    if (hasDailyQuota && freeRem > 0) {
      statusLabel = "Free Active";
      statusCls = "ok";
    } else if (hasDailyQuota && freeRem === 0 && hasPaidBalance) {
      statusLabel = "Paid Wallet";
      statusCls = "paid";
    } else if (hasDailyQuota && freeRem === 0) {
      statusLabel = "Free Used";
      statusCls = "empty";
    } else if (hasPaidBalance) {
      statusLabel = "Paid Wallet";
      statusCls = "paid";
    }
    const barPct = hasDailyQuota ? freePct : hasPaidBalance ? 100 : 0;
    const barCls = hasDailyQuota ? (freeRem === 0 ? "empty" : freePct <= 20 ? "warn" : "") : "";
    return {
      acct,
      balVnd,
      balUsd,
      exactBalVnd,
      balDisplay,
      freeLim,
      freeRem,
      freeUsed,
      freePct,
      hasDailyQuota,
      statusLabel,
      statusCls,
      barPct,
      barCls,
    };
  }

  function fmtCost(usd) {
    const u = Number(usd || 0);
    if (!Number.isFinite(u) || u <= 0) return "$0.00";
    if (u < 0.0001) return "<$0.0001";
    if (u < 0.01) return `$${u.toFixed(4)}`;
    return `$${u.toFixed(3)}`;
  }

  function fmtDuration(ms) {
    const m = Number(ms || 0);
    if (m < 1000) return `${Math.max(1, Math.round(m))}ms`;
    if (m < 60000) return `${(m / 1000).toFixed(1)}s`;
    return `${Math.floor(m / 60000)}m ${Math.round((m % 60000) / 1000)}s`;
  }

  function fmtCalmSeconds(ms) {
    const m = Math.max(0, Number(ms || 0));
    if (m < 1000) return "1s";
    const totalSec = Math.round(m / 1000);
    if (totalSec < 60) return `${totalSec}s`;
    const mins = Math.floor(totalSec / 60);
    const rem = totalSec % 60;
    return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  }

  function ensureSegments(m) {
    if (!Array.isArray(m.segments)) m.segments = [];
    return m.segments;
  }

  function getActiveWorkGroup(m, createIfMissing) {
    const segs = ensureSegments(m);
    const last = segs.length ? segs[segs.length - 1] : null;
    if (last && last.kind === "work_group") return last;
    if (!createIfMissing) return null;
    const wg = {
      kind: "work_group",
      focus: m.liveFocus || "Working...",
      startedAt: Date.now(),
      durationMs: 0,
      items: [],
    };
    segs.push(wg);
    return wg;
  }

  function closeActiveThought(m) {
    const wg = getActiveWorkGroup(m, false);
    if (!wg || !wg.items.length) return;
    const lastItem = wg.items[wg.items.length - 1];
    if (lastItem && lastItem.kind === "thought" && lastItem.streaming) {
      lastItem.streaming = false;
      lastItem.collapsed = true;
      lastItem.durationMs = Math.max(200, Date.now() - (lastItem.startedAt || Date.now()));
    }
  }

  function closeActiveWorkGroup(m) {
    closeActiveThought(m);
    const wg = getActiveWorkGroup(m, false);
    if (wg && !wg.durationMs && wg.startedAt) {
      wg.durationMs = Math.max(150, Date.now() - wg.startedAt);
    }
  }

  function commitLiveSpeechIfAny(m, isFinal) {
    const raw = String(m.text || "").trim();
    if (!raw) return false;
    if (m.askUser && (raw.startsWith("[ASK_USER]") || raw === String(m.askUser.question || "").trim())) {
      m.text = "";
      m.displayedLen = 0;
      m._renderedBodyText = "";
      m._renderedStablePrefix = "";
      return false;
    }
    closeActiveWorkGroup(m);
    const segs = ensureSegments(m);
    segs.push({ kind: "speech", text: raw, isFinal: !!isFinal });
    m.text = "";
    m.displayedLen = 0;
    m._renderedBodyText = "";
    m._renderedStablePrefix = "";
    return true;
  }

  function appendThoughtDelta(m, deltaText) {
    if (!deltaText) return;
    const wg = getActiveWorkGroup(m, true);
    const lastItem = wg.items.length ? wg.items[wg.items.length - 1] : null;
    if (lastItem && lastItem.kind === "thought" && lastItem.streaming) {
      lastItem.text += deltaText;
    } else {
      wg.items.push({
        kind: "thought",
        text: deltaText,
        startedAt: Date.now(),
        durationMs: 0,
        streaming: true,
        collapsed: false,
      });
    }
    m.reasoning = String(m.reasoning || "") + deltaText;
  }

  function appendToolStep(m, toolObj) {
    // If AI spoke before calling this tool, preserve that spoken bubble above the next work_group!
    if (String(m.text || "").trim()) {
      commitLiveSpeechIfAny(m, false);
    }
    closeActiveThought(m);
    const wg = getActiveWorkGroup(m, true);
    wg.items.push({ kind: "tool", tool: toolObj });
    if (toolObj.label && !wg.explicitFocus) wg.focus = toolObj.label;
    if (!Array.isArray(m.tools)) m.tools = [];
    m.tools.push(toolObj);
  }

  function resolveAllAskCards(dismissed, answerLabel) {
    let changed = false;
    for (const msg of state.messages) {
      if (msg && msg.askUser && !msg.askUser.resolved) {
        msg.askUser.resolved = true;
        msg.askUser.dismissed = !!dismissed;
        if (answerLabel) msg.askUser.answerLabel = answerLabel;
        msg._cachedHtml = "";
        msg._cachedKey = "";
        changed = true;
      }
    }
    if (state.currentAssistant && state.currentAssistant.askUser && !state.currentAssistant.askUser.resolved) {
      state.currentAssistant.askUser.resolved = true;
      state.currentAssistant.askUser.dismissed = !!dismissed;
      if (answerLabel) state.currentAssistant.askUser.answerLabel = answerLabel;
      changed = true;
    }
    return changed;
  }

  function fmtRelativeTime(iso) {
    if (!iso) return "";
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return "now";
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h`;
    const days = Math.floor(hrs / 24);
    if (days < 365) return `${days}d`;
    return `${Math.floor(days / 365)}y`;
  }

  function stopLiveTick() {
    if (state.liveTickTimer) {
      clearInterval(state.liveTickTimer);
      state.liveTickTimer = null;
    }
    if (state.streamRenderTimer) {
      clearTimeout(state.streamRenderTimer);
      state.streamRenderTimer = null;
    }
    if (state.revealRafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(state.revealRafId);
      state.revealRafId = null;
    }
  }

  function getLiveFocusLabel(m) {
    const raw = String(m.liveFocus || "").trim();
    if (!raw || /^Turn\s+\d+/i.test(raw)) return "Working...";
    return raw;
  }

  function getLiveElapsedLabel(m) {
    const liveElapsed = m.startedAt ? Math.max(0, Date.now() - m.startedAt) : 0;
    return liveElapsed >= 800 ? fmtCalmSeconds(liveElapsed) : "";
  }

  function updateLiveTickOnly() {
    const m = state.currentAssistant;
    if (!m || !m.streaming) return;
    const focusEl = $("liveFocusText");
    if (focusEl) {
      const next = getLiveFocusLabel(m);
      if (focusEl.textContent !== next) focusEl.textContent = next;
    }
    const durEl = $("liveFocusDur");
    if (durEl) {
      const nextDur = getLiveElapsedLabel(m);
      if (durEl.textContent !== nextDur) durEl.textContent = nextDur;
    }
    const thinkLbl = $("liveThinkLabel");
    if (thinkLbl && m.thinkingStartedAt && !m.thinkingMs) {
      const nextT = `Thinking for ${fmtCalmSeconds(Date.now() - m.thinkingStartedAt)}`;
      if (thinkLbl.textContent !== nextT) thinkLbl.textContent = nextT;
    }
  }

  function startLiveTick() {
    stopLiveTick();
    if (typeof setInterval === "function") {
      state.liveTickTimer = setInterval(() => {
        if (!state.busy || !state.currentAssistant) {
          stopLiveTick();
          return;
        }
        updateLiveTickOnly();
      }, 250);
    }
  }

  function effortLabel(id) {
    const hit = EFFORT_TIERS.find((t) => t.id === id);
    return hit ? hit.label : "Auto";
  }

  function applyThemeCssVariables(themeId, customAccent, customBg, uiStyle) {
    state.themeId = themeId || "obsidian";
    state.customAccent = customAccent || "";
    if (customBg !== undefined) state.customBg = customBg || "";
    if (uiStyle !== undefined) state.uiStyle = uiStyle === "pixel" ? "pixel" : "standard";
    const t = B.resolveTheme(state.themeId, state.customAccent, state.customBg, state.uiStyle);
    const rootStyle = document.documentElement && document.documentElement.style;
    if (rootStyle && rootStyle.setProperty) {
      rootStyle.setProperty("--bg", t.bg);
      rootStyle.setProperty("--panel", t.panel);
      rootStyle.setProperty("--card", t.card);
      rootStyle.setProperty("--subcard", t.subcard);
      rootStyle.setProperty("--input", t.input);
      rootStyle.setProperty("--border", t.border);
      rootStyle.setProperty("--border-hi", t.borderHi);
      rootStyle.setProperty("--accent", t.accent);
      rootStyle.setProperty("--accent-hover", t.accentHover);
      rootStyle.setProperty("--accent-fg", t.accentFg || "#ffffff");
      rootStyle.setProperty("--sky", t.sky);
      rootStyle.setProperty("--sky-bright", t.skyBright);
      rootStyle.setProperty("--text", t.text);
      rootStyle.setProperty("--text-bright", t.textBright);
      rootStyle.setProperty("--muted", t.muted);
      rootStyle.setProperty("--code-bg", t.codeBg);
      rootStyle.setProperty("--code-hd", t.codeHd);
      rootStyle.setProperty("--user-bubble", t.userBubble);
      rootStyle.setProperty("--user-border", t.userBorder);
      rootStyle.colorScheme = t.kind === "light" ? "light" : "dark";
    }
    if (document.documentElement && document.documentElement.setAttribute) {
      document.documentElement.setAttribute("data-ui-style", t.uiStyle);
      document.documentElement.setAttribute("data-theme-kind", t.kind);
    }
    syncCompanionTheme(state.themeId, t.accent);
    if (!state.messages.length && !state.currentAssistant) {
      renderChat();
    }
  }

  // =========================================================================
  // Reefy Companion Bridge v6.5 + Graceful In-Chat Fallback Renderer
  // When Reef runs inside native ide-runtime (`state.nativeOverlayActive = true`),
  // Reefy roams freely across the entire IDE window and the chat slot stays 0px hidden.
  // When running standalone/headless without native overlay, Reefy renders cleanly
  // in #reefCompanionPerchSlot whenever `mascot_enabled` is true.
  // =========================================================================
  const COMPANION_STATES = Object.freeze([
    "idle_stand",
    "idle_tea",
    "idle_sleep",
    "idle_stretch",
    "idle_read",
    "idle_music",
    "coding_1",
    "coding_2",
    "scripting",
    "testing",
    "debugging",
    "analyzing",
    "thinking_1",
    "thinking_2",
    "review_1",
    "review_2",
    "search_1",
    "search_2",
    "building",
    "deploying",
    "waiting",
    "error",
    "interact_headpat",
    "interact_snack",
    "interact_highfive",
    "expr_happy",
    "expr_smug",
    "expr_shocked",
    "expr_confused",
    "expr_shy",
    "expr_proud",
    "expr_proud_smug",
    "expr_annoyed",
    "expr_starry",
    "dead",
  ]);
  const COMPANION_ZONES = Object.freeze(["welcome", "chat", "editor", "explorer", "panel", "statusbar"]);
  const COMPANION_PLACEMENTS = Object.freeze(["perch", "stage", "inline", "overlay"]);

  const companionStore = {
    mounted: false,
    adapter: null,
    fallbackEngine: null,
    fallbackBubbleEl: null,
    fallbackHostId: "",
    lastPostedEmpty: null,
    state: "idle_stand",
    zone: "welcome",
    placement: "stage",
    focus: "",
    themeId: "obsidian",
    accentHex: "#2563eb",
    accentKeyHex: "#FF3B7F",
    hairSyncsWithIdeTheme: true,
    activeFile: "",
    lineStart: 1,
    lineEnd: 1,
    anchor: null,
    listeners: new Set(),
  };

  function getCompanionSlots() {
    return {
      stage: $("reefCompanionStageSlot"),
      perch: $("reefCompanionPerchSlot"),
      inline: $("reefCompanionInlineSlot"),
      overlay: $("reefCompanionOverlaySlot"),
    };
  }

  function refreshCompanionSlotAttributes() {
    const slots = getCompanionSlots();
    const isChatSpace = companionStore.zone === "chat" || companionStore.zone === "welcome";
    const activePlacement = companionStore.mounted && isChatSpace ? companionStore.placement : "";
    for (const key of COMPANION_PLACEMENTS) {
      const el = slots[key];
      if (!el || !el.setAttribute) continue;
      const isMountedHere = companionStore.mounted && (key === activePlacement || (key === "overlay" && !isChatSpace));
      el.setAttribute("data-companion-mounted", isMountedHere ? "true" : "false");
      el.setAttribute("data-companion-state", companionStore.state);
      el.setAttribute("data-companion-zone", companionStore.zone);
      el.setAttribute("aria-hidden", isMountedHere ? "false" : "true");
    }
  }

  function snapshotCompanionState() {
    return {
      mounted: companionStore.mounted,
      state: companionStore.state,
      zone: companionStore.zone,
      placement: companionStore.placement,
      focus: companionStore.focus,
      themeId: companionStore.themeId,
      accentHex: companionStore.accentHex,
      accentKeyHex: companionStore.accentKeyHex,
      hairSyncsWithIdeTheme: companionStore.hairSyncsWithIdeTheme,
      activeFile: companionStore.activeFile,
      lineStart: companionStore.lineStart,
      lineEnd: companionStore.lineEnd,
      anchor: companionStore.anchor,
      online: !!state.online,
      busy: !!state.busy,
      nativeOverlayActive: !!state.nativeOverlayActive,
      mascotEnabled: state.mascotConfig.mascot_enabled !== false,
    };
  }

  const OBSTRUCTION_SELECTORS = [
    { id: "modelPopover", kind: "popover" },
    { id: "permPopover", kind: "popover" },
    { id: "slashMenu", kind: "popover" },
    { id: "mentionMenu", kind: "popover" },
    { id: "ctxHoverCard", kind: "popover" },
    { id: "historyDrawer", kind: "modal" },
    { id: "lightboxModal", kind: "modal" },
  ];
  let _lastObstructionSig = "";
  let _obstructionRaf = null;

  function reportUiObstructionsNow() {
    _obstructionRaf = null;
    if (typeof window === "undefined") return;
    const vw = Number(window.innerWidth || 0);
    const vh = Number(window.innerHeight || 0);
    if (vw <= 0 || vh <= 0) return;
    const rects = [];
    for (const spec of OBSTRUCTION_SELECTORS) {
      const el = $(spec.id);
      if (!el || !el.classList || !el.classList.contains("show")) continue;
      if (typeof el.getBoundingClientRect !== "function") continue;
      const r = el.getBoundingClientRect();
      if (r.width < 12 || r.height < 12) continue;
      rects.push({
        id: spec.id,
        kind: spec.kind,
        x1: Math.max(0, Math.min(1, r.left / vw)),
        y1: Math.max(0, Math.min(1, r.top / vh)),
        x2: Math.max(0, Math.min(1, r.right / vw)),
        y2: Math.max(0, Math.min(1, r.bottom / vh)),
      });
    }
    const sig = JSON.stringify(rects);
    if (sig === _lastObstructionSig) return;
    _lastObstructionSig = sig;
    vscode.postMessage({ type: "uiObstructions", rects });
  }

  function scheduleObstructionReport() {
    if (_obstructionRaf) return;
    if (typeof requestAnimationFrame === "function") {
      _obstructionRaf = requestAnimationFrame(reportUiObstructionsNow);
    } else {
      reportUiObstructionsNow();
    }
  }

  function installUiObstructionObserver() {
    if (typeof MutationObserver !== "function") return;
    const obs = new MutationObserver(() => scheduleObstructionReport());
    for (const spec of OBSTRUCTION_SELECTORS) {
      const el = $(spec.id);
      if (el) {
        obs.observe(el, { attributes: true, attributeFilter: ["class", "style"] });
      }
    }
  }

  function postChatEmptyStageAnchor(force = false) {
    const isEmpty = !state.messages.length && !state.currentAssistant;
    let anchor = null;
    if (isEmpty && typeof document !== "undefined") {
      const slot = $("reefCompanionStageSlot");
      if (slot && typeof slot.getBoundingClientRect === "function" && typeof window !== "undefined") {
        const vw = Number(window.innerWidth || 0);
        const vh = Number(window.innerHeight || 0);
        const r = slot.getBoundingClientRect();
        if (vw > 0 && vh > 0 && r.width > 0 && r.height > 0) {
          anchor = {
            cxRatio: (r.left + r.width / 2) / vw,
            cyRatio: (r.top + r.height / 2) / vh,
          };
        }
      }
    }
    if (!force && companionStore.lastPostedEmpty === isEmpty && !anchor) return;
    companionStore.lastPostedEmpty = isEmpty;
    vscode.postMessage({ type: "chatEmptyState", isEmpty, anchor });
  }

  function resolveMascotPx(raw) {
    const n = Number(raw);
    if (n === 2) return 202;
    if (!Number.isFinite(n) || n <= 1) return 102;
    return Math.max(64, Math.min(240, Math.round(n)));
  }

  function syncFallbackCompanion() {
    const isEmpty = !state.messages.length && !state.currentAssistant;
    const wantFallback =
      state.mascotConfig.mascot_enabled !== false &&
      !state.nativeOverlayActive &&
      typeof window !== "undefined" &&
      typeof window.ReefCompanionEngine === "function" &&
      typeof document !== "undefined" &&
      typeof document.createElement === "function";
    const stageSlot = $("reefCompanionStageSlot");
    const perchSlot = $("reefCompanionPerchSlot");
    const targetHostId = isEmpty && stageSlot ? "reefCompanionStageSlot" : "reefCompanionPerchSlot";
    const hostEl = targetHostId === "reefCompanionStageSlot" ? stageSlot : perchSlot;
    if (!wantFallback || !hostEl) {
      if (companionStore.fallbackEngine) {
        companionStore.fallbackEngine.destroy();
        companionStore.fallbackEngine = null;
        companionStore.fallbackBubbleEl = null;
        companionStore.fallbackHostId = "";
        if (stageSlot && stageSlot.innerHTML !== undefined) stageSlot.innerHTML = "";
        if (perchSlot && perchSlot.innerHTML !== undefined) perchSlot.innerHTML = "";
        if (!companionStore.adapter) {
          companionStore.mounted = false;
          refreshCompanionSlotAttributes();
        }
      }
      return;
    }
    if (companionStore.fallbackEngine && companionStore.fallbackHostId !== targetHostId) {
      companionStore.fallbackEngine.destroy();
      companionStore.fallbackEngine = null;
      companionStore.fallbackBubbleEl = null;
      if (stageSlot && stageSlot.innerHTML !== undefined) stageSlot.innerHTML = "";
      if (perchSlot && perchSlot.innerHTML !== undefined) perchSlot.innerHTML = "";
    }
    if (!companionStore.fallbackEngine) {
      hostEl.innerHTML = "";
      const cvs = document.createElement("canvas");
      cvs.className = "reef-companion-canvas";
      const bub = document.createElement("div");
      bub.className = "reefy-fallback-bubble";
      bub.textContent = "Reefy sẵn sàng rồi~";
      if (targetHostId === "reefCompanionStageSlot") {
        hostEl.appendChild(bub);
        hostEl.appendChild(cvs);
      } else {
        hostEl.appendChild(cvs);
        hostEl.appendChild(bub);
      }
      const base =
        (document.body && document.body.getAttribute && document.body.getAttribute("data-reefy-assets")) ||
        "./reefy/assets";
      companionStore.fallbackBubbleEl = bub;
      companionStore.fallbackHostId = targetHostId;
      companionStore.fallbackEngine = new window.ReefCompanionEngine(cvs, {
        assetsBaseUrl: base,
        scale: resolveMascotPx(state.mascotConfig.mascot_scale),
        skin: state.mascotConfig.mascot_skin || "techwear",
        hairStyle: state.mascotConfig.mascot_hair || "long_wave",
        accentHex: companionStore.accentHex,
        syncHairWithTheme: state.mascotConfig.mascot_sync_theme !== false,
        partColors: state.mascotConfig.mascot_part_colors || {},
        cosmetics: state.mascotConfig.mascot_cosmetics || [],
        autoIdle: true,
        onPoke: () => {
          companionStore.focus = "Ơi? Chọc Reefy có việc gì thế~";
          syncFallbackCompanion();
        },
        onPokeAnnoyed: () => {
          companionStore.focus = "Ấy ấy! Chọc nữa là Reefy dỗi đó!";
          syncFallbackCompanion();
        },
      });
      companionStore.fallbackEngine.init().catch(() => {});
      companionStore.mounted = true;
      companionStore.placement = targetHostId === "reefCompanionStageSlot" ? "stage" : "perch";
      companionStore.zone = targetHostId === "reefCompanionStageSlot" ? "welcome" : "chat";
      refreshCompanionSlotAttributes();
    } else {
      companionStore.fallbackEngine.setMascotConfig({
        skin: state.mascotConfig.mascot_skin || "techwear",
        hairStyle: state.mascotConfig.mascot_hair || "long_wave",
        accentHex: companionStore.accentHex,
        syncHairWithTheme: state.mascotConfig.mascot_sync_theme !== false,
        partColors: state.mascotConfig.mascot_part_colors || {},
        cosmetics: state.mascotConfig.mascot_cosmetics || [],
        scale: resolveMascotPx(state.mascotConfig.mascot_scale),
      });
    }
    if (companionStore.fallbackEngine) {
      companionStore.fallbackEngine.setOffline(companionStore.state === "dead");
      if (companionStore.state !== "dead") companionStore.fallbackEngine.setState(companionStore.state);
    }
    if (companionStore.fallbackBubbleEl) {
      const showBub = state.mascotConfig.mascot_speech_bubbles !== false && !!companionStore.focus;
      companionStore.fallbackBubbleEl.style.display = showBub ? "block" : "none";
      if (showBub) companionStore.fallbackBubbleEl.textContent = companionStore.focus.slice(0, 110);
    }
  }

  function emitCompanionUpdate(postToHost) {
    refreshCompanionSlotAttributes();
    syncFallbackCompanion();
    const snap = snapshotCompanionState();
    for (const fn of companionStore.listeners) {
      try { fn(snap, getCompanionSlots()); } catch {}
    }
    if (companionStore.adapter && typeof companionStore.adapter.onStateChange === "function") {
      try { companionStore.adapter.onStateChange(snap, getCompanionSlots()); } catch {}
    }
    if (postToHost) {
      vscode.postMessage({ type: "companionSync", companion: snap });
    }
  }

  function setCompanionSemanticState(nextState, focusText, postToHost = false) {
    const clean = COMPANION_STATES.includes(nextState) ? nextState : "idle_stand";
    const cleanFocus = focusText !== undefined ? String(focusText || "") : companionStore.focus;
    if (companionStore.state === clean && companionStore.focus === cleanFocus) return;
    companionStore.state = clean;
    companionStore.focus = cleanFocus;
    emitCompanionUpdate(postToHost);
  }

  function syncCompanionTheme(themeId, accentHex) {
    const nextTheme = String(themeId || "obsidian");
    const nextAccent = String(accentHex || "#2563eb");
    if (companionStore.themeId === nextTheme && companionStore.accentHex === nextAccent) return;
    companionStore.themeId = nextTheme;
    companionStore.accentHex = nextAccent;
    emitCompanionUpdate(false);
  }

  function classifyToolToCompanionState(toolName, label, ok, durationMs) {
    if (ok === false) return "error";
    const t = String(toolName || "").toLowerCase();
    const l = String(label || "").toLowerCase();
    const combo = `${t} ${l}`;
    if (t === "ask_user") return "waiting";
    if (t === "file_write" || t === "apply_patch" || t === "file_edit" || t === "replace_lines") {
      return Number(durationMs || 0) > 0 && Number(durationMs) < 350 ? "coding_2" : "coding_1";
    }
    if (t === "read_file" || t === "file_read") {
      return /\.(md|txt|pdf|docx|toml|json|yaml)\b/i.test(l) ? "idle_read" : "analyzing";
    }
    if (t === "list_dir" || t === "grep_search" || t === "find_files" || t === "code_search" || t === "symbol_search") {
      return "search_1";
    }
    if (t === "web_search" || t === "web_fetch" || t === "mcp_search_tools" || t.startsWith("browser_")) {
      return "search_2";
    }
    if (t === "git_diff" || t === "git_status" || t === "get_diagnostics" || t.startsWith("lsp_")) {
      return "review_1";
    }
    if (t.startsWith("debug_") || /\b(debug|gdb|lldb|frida|trace|dump|disasm|error|crash)\b/i.test(combo)) {
      return "debugging";
    }
    if (/\b(test|pytest|jest|vitest|cargo test|npm test|qa_)\b/i.test(combo)) {
      return "testing";
    }
    if (/package|release|deploy|git\s+push|publish/i.test(combo)) {
      return "deploying";
    }
    if (t === "run_script" || /\b(python|node|powershell|pwsh|script)\b/i.test(combo)) {
      return "scripting";
    }
    if (t === "run_cmd" || t === "run_command" || t === "bg_start" || t === "mcp_call_batch") {
      return "building";
    }
    return "thinking_1";
  }

  const companionBridgeApi = {
    SPEC_VERSION: "6.5.0",
    FRAME_SIZE: 80,
    FPS_CAP: 30,
    ACCENT_KEY_HEX: "#FF3B7F",
    STATES: COMPANION_STATES,
    ZONES: COMPANION_ZONES,
    PLACEMENTS: COMPANION_PLACEMENTS,
    getState: () => snapshotCompanionState(),
    getSlots: () => getCompanionSlots(),
    mount(adapter, opts) {
      companionStore.adapter = adapter || null;
      companionStore.mounted = true;
      if (opts && opts.placement && COMPANION_PLACEMENTS.includes(opts.placement)) {
        companionStore.placement = opts.placement;
      }
      if (opts && opts.zone && COMPANION_ZONES.includes(opts.zone)) {
        companionStore.zone = opts.zone;
      }
      emitCompanionUpdate(true);
      if (adapter && typeof adapter.onMount === "function") {
        adapter.onMount(getCompanionSlots(), snapshotCompanionState());
      }
      return snapshotCompanionState();
    },
    unmount() {
      const prevAdapter = companionStore.adapter;
      companionStore.mounted = false;
      companionStore.adapter = null;
      emitCompanionUpdate(true);
      if (prevAdapter && typeof prevAdapter.onUnmount === "function") {
        prevAdapter.onUnmount(getCompanionSlots());
      }
      return snapshotCompanionState();
    },
    setPlacement(placement) {
      if (COMPANION_PLACEMENTS.includes(placement)) {
        companionStore.placement = placement;
        emitCompanionUpdate(true);
      }
      return snapshotCompanionState();
    },
    setState(nextState, focusText) {
      setCompanionSemanticState(nextState, focusText, true);
      return snapshotCompanionState();
    },
    roamTo(zone, anchor, revealPane = false) {
      const cleanZone = COMPANION_ZONES.includes(zone) ? zone : "chat";
      companionStore.zone = cleanZone;
      companionStore.anchor = anchor || null;
      emitCompanionUpdate(false);
      vscode.postMessage({
        type: "companionRoam",
        zone: cleanZone,
        anchor: anchor || null,
        revealPane: !!revealPane,
      });
      return snapshotCompanionState();
    },
    onStateChange(listener) {
      if (typeof listener !== "function") return () => {};
      companionStore.listeners.add(listener);
      return () => companionStore.listeners.delete(listener);
    },
  };
  if (typeof window !== "undefined") {
    window.ReefCompanionBridge = companionBridgeApi;
  }

  function isNearBottom(pane, threshold = 140) {
    if (!pane) return true;
    const dist = pane.scrollHeight - pane.scrollTop - pane.clientHeight;
    return dist <= threshold;
  }

  function normWsPath(p) {
    return String(p || "")
      .trim()
      .replace(/^\\\\\?\\/, "")
      .replace(/[\\/]+/g, "/")
      .replace(/\/+$/, "")
      .toLowerCase();
  }

  function renderWsContextBanner() {
    const el = $("wsContextBanner");
    if (!el) return;
    const sw = state.sessionWorkspace;
    if (!sw || !sw.path || state.wsBannerDismissed) {
      el.style.display = "none";
      el.innerHTML = "";
      return;
    }
    const curNorm = normWsPath(state.currentWorkspacePath);
    const origNorm = normWsPath(sw.path);
    if (!origNorm || (curNorm && curNorm === origNorm)) {
      el.style.display = "none";
      el.innerHTML = "";
      return;
    }
    const origLabel = sw.name || sw.path.split(/[\\/]/).filter(Boolean).pop() || sw.path;
    const curLabel = state.currentWorkspaceName || (state.isEmptyWindow ? "Empty Window" : "Current Window");
    el.style.display = "flex";
    el.innerHTML = `<span class="ws-ctx-text" title="${esc(sw.path)}">Conversation from <strong>${esc(origLabel)}</strong> · Current: <strong>${esc(curLabel)}</strong></span>
      <div class="ws-ctx-actions">
        <button type="button" class="btn sm ws-open-folder-btn" data-path="${esc(sw.path)}">Open Folder</button>
        <button type="button" class="icon-btn xs ws-banner-dismiss" title="Dismiss" aria-label="Dismiss">&times;</button>
      </div>`;
    if (typeof el.querySelector === "function") {
      const openBtn = el.querySelector(".ws-open-folder-btn");
      if (openBtn) {
        openBtn.addEventListener("click", () => {
          vscode.postMessage({ type: "openWorkspaceFolder", path: sw.path });
        });
      }
      const disBtn = el.querySelector(".ws-banner-dismiss");
      if (disBtn) {
        disBtn.addEventListener("click", () => {
          state.wsBannerDismissed = true;
          renderWsContextBanner();
        });
      }
    }
  }

  function updateScrollBottomBtn() {
    const btn = $("scrollBottomBtn");
    const pane = $("pane-chat");
    if (!btn || !pane) return;
    const dist = pane.scrollHeight - pane.scrollTop - pane.clientHeight;
    if (dist <= 140) state.unreadWhileScrolled = false;
    btn.classList.toggle("show", dist > 140);
    btn.classList.toggle("has-unread", dist > 140 && !!state.unreadWhileScrolled);
  }

  function advanceRevealLen(fullStr, curLen) {
    const target = fullStr.length;
    if (curLen >= target) return target;
    const backlog = target - curLen;
    let step = backlog <= 10 ? 2 : backlog <= 36 ? 4 : backlog <= 120 ? Math.ceil(backlog * 0.22) : Math.ceil(backlog * 0.34);
    let next = Math.min(target, curLen + step);
    // Avoid slicing inside a UTF-16 surrogate pair
    if (next < target) {
      const code = fullStr.charCodeAt(next - 1);
      if (code >= 0xd800 && code <= 0xdbff) next = Math.min(target, next + 1);
    }
    return next;
  }

  function splitStableMarkdownPrefix(mdText) {
    const s = String(mdText || "");
    if (s.length < 180) return { stable: "", tail: s };
    let inFence = false;
    let lastSafeBreak = -1;
    const lines = s.split("\n");
    let offset = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*```/.test(line)) inFence = !inFence;
      offset += line.length + (i < lines.length - 1 ? 1 : 0);
      if (!inFence && line.trim() === "" && i > 0 && i < lines.length - 1) {
        lastSafeBreak = offset;
      }
    }
    if (lastSafeBreak > 0 && lastSafeBreak <= s.length) {
      return { stable: s.slice(0, lastSafeBreak), tail: s.slice(lastSafeBreak) };
    }
    return { stable: "", tail: s };
  }

  function runSmoothRevealFrame() {
    state.revealRafId = null;
    const m = state.currentAssistant;
    if (!m || !m.streaming) return;
    const targetText = String(m.text || "");
    const targetThink = String(m.reasoning || "");
    const prevDisp = Number(m.displayedLen || 0);
    const prevThink = Number(m.reasoningDisplayedLen || 0);
    const nextDisp = advanceRevealLen(targetText, prevDisp);
    const nextThink = advanceRevealLen(targetThink, prevThink);
    m.displayedLen = nextDisp;
    m.reasoningDisplayedLen = nextThink;

    const now = Date.now();
    const textDone = nextDisp >= targetText.length;
    const thinkDone = nextThink >= targetThink.length;
    if (now - state.lastTailRenderAt >= 28 || (textDone && thinkDone)) {
      state.lastTailRenderAt = now;
      patchStreamingAssistant();
    }
    if (!textDone || !thinkDone) {
      state.revealRafId = requestAnimationFrame(runSmoothRevealFrame);
    }
  }

  function scheduleStreamRender() {
    const m = state.currentAssistant;
    if (!m || !m.streaming) return;
    if (typeof requestAnimationFrame !== "function") {
      // Headless / Node vm test environment: immediate deterministic patch
      m.displayedLen = String(m.text || "").length;
      m.reasoningDisplayedLen = String(m.reasoning || "").length;
      if (state.streamRenderTimer) return;
      let ran = false;
      const tid = setTimeout(() => {
        ran = true;
        state.streamRenderTimer = null;
        patchStreamingAssistant();
      }, 32);
      if (!ran) state.streamRenderTimer = tid;
      return;
    }
    if (!state.revealRafId) {
      state.revealRafId = requestAnimationFrame(runSmoothRevealFrame);
    }
  }

  function openLightbox(src, title) {
    const modal = $("lightboxModal");
    if (!modal) return;
    if ($("lightboxImg")) $("lightboxImg").src = src;
    if ($("lightboxTitle")) $("lightboxTitle").textContent = title || "Image Preview";
    modal.classList.add("show");
  }

  function renderPermPill() {
    const btn = $("btnPermPicker");
    if (!btn) return;
    const pm = PERM_MODES.find((p) => p.id === state.permissionMode) || PERM_MODES[2];
    if ($("permIcon")) $("permIcon").innerHTML = pm.icon;
    if ($("permLabel")) $("permLabel").textContent = pm.label;
    btn.classList.toggle("turbo", pm.id === "turbo");
    btn.classList.toggle("review", pm.id === "review");
    btn.classList.toggle("open", state.permPopoverOpen);
    const mb = $("permModeBadge");
    if (mb) {
      if (state.mode && state.mode !== "act") {
        const wm = WORKFLOW_MODES.find((w) => w.id === state.mode);
        mb.textContent = wm ? wm.label : state.mode;
        mb.style.display = "inline-flex";
      } else {
        mb.style.display = "none";
      }
    }
  }

  function renderPermPopover() {
    const pop = $("permPopover");
    if (!pop) return;
    if (!state.permPopoverOpen) {
      pop.classList.remove("show");
      renderPermPill();
      return;
    }
    const rowsHtml = PERM_MODES.map((p) => {
      const active = p.id === state.permissionMode;
      return `<button type="button" class="perm-row ${active ? "active" : ""}" data-perm="${p.id}">
        <span class="perm-row-ic">${p.icon}</span>
        <span class="perm-row-body">
          <span class="perm-row-title">
            <span>${esc(p.label)}</span>
            ${p.badge ? `<span class="perm-tag">${esc(p.badge)}</span>` : ""}
          </span>
          <span class="perm-row-desc">${esc(p.desc)}</span>
        </span>
        <span class="perm-row-chk">${active ? ICONS.check : ""}</span>
      </button>`;
    }).join("");

    const wfHtml = WORKFLOW_MODES.map(
      (w) =>
        `<button type="button" class="wf-pill-btn ${state.mode === w.id ? "active" : ""}" data-wf="${w.id}" title="${esc(w.desc)}">${esc(w.label)}</button>`
    ).join("");

    pop.innerHTML = `
      <div class="perm-pop-hd">Local Permissions</div>
      ${rowsHtml}
      <div class="perm-wf-section">
        <div class="perm-wf-hd">Workflow Mode</div>
        <div class="perm-wf-grid">${wfHtml}</div>
      </div>`;
    pop.classList.add("show");
    renderPermPill();

    pop.querySelectorAll(".perm-row").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        state.permissionMode = b.dataset.perm;
        vscode.postMessage({ type: "setPermissionMode", permission: state.permissionMode });
        state.permPopoverOpen = false;
        renderPermPopover();
      });
    });
    pop.querySelectorAll(".wf-pill-btn").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        setMode(b.dataset.wf);
        renderPermPopover();
      });
    });
  }

  function renderActiveCtxBar() {
    const bar = $("activeCtxBar");
    if (!bar) return;
    const ed = state.activeEditor;
    if (!ed || !ed.file || state.activeCtxDismissed) {
      bar.classList.remove("show");
      return;
    }
    const loc = ed.selection ? ` L${ed.lineStart}-${ed.lineEnd}` : "";
    bar.innerHTML = `
      <span class="active-ctx-pill" title="${esc(ed.file + loc)}">
        <span>Active: ${esc(ed.file)}${esc(loc)}</span>
      </span>
      <button class="attach-file-rm" id="btnDismissActiveCtx" title="Exclude active file from next prompt">×</button>`;
    bar.classList.add("show");
    const dBtn = $("btnDismissActiveCtx");
    if (dBtn) {
      dBtn.addEventListener("click", () => {
        state.activeCtxDismissed = true;
        renderActiveCtxBar();
      });
    }
  }

  function renderQueueBar() {
    const bar = $("queueBar");
    if (!bar) return;
    if (!state.queuedPrompts.length) {
      bar.classList.remove("show");
      bar.innerHTML = "";
      return;
    }
    const modeLabel = state.promptDeliveryMode === "direct" ? "Direct" : "Queue";
    const rowsHtml = state.queuedPrompts
      .map((item, idx) => {
        const txt = typeof item === "string" ? item : item.text || "";
        const id = typeof item === "string" ? "q_" + idx : item.id || "q_" + idx;
        const sending = typeof item === "object" && !!item.sending;
        const extraFiles = typeof item === "object" && Array.isArray(item.files) ? item.files.length : 0;
        const extraImgs = typeof item === "object" && Array.isArray(item.images) ? item.images.length : 0;
        const attBadge = extraFiles + extraImgs > 0 ? ` [+${extraFiles + extraImgs}]` : "";
        return `<div class="queue-item${sending ? " sending" : ""}" data-qid="${esc(id)}">
          <span class="queue-item-text" title="${esc(txt)}">${idx + 1}. ${esc(txt.slice(0, 88))}${esc(attBadge)}</span>
          <span class="queue-item-actions">
            ${state.busy ? `<button type="button" class="queue-send-now" data-qid="${esc(id)}" ${sending ? "disabled" : ""} data-tip="Send into active run without forgetting current task">${sending ? "Sending..." : "Send now"}</button>` : ""}
            <button type="button" class="queue-edit-btn" data-qid="${esc(id)}" data-tip="Edit prompt">Edit</button>
            <button type="button" class="attach-file-rm queue-rm-btn" data-qid="${esc(id)}" title="Remove from queue">×</button>
          </span>
        </div>`;
      })
      .join("");
    bar.innerHTML = `
      <div class="queue-head">
        <span class="queue-head-title">Queued (${state.queuedPrompts.length})</span>
        <span style="display:inline-flex;align-items:center;gap:6px">
          <button type="button" class="queue-mode-chip" id="btnQueueModeSwitch" data-tip="Switch between Queue and Direct mid-turn mode">Mode: ${esc(modeLabel)}</button>
          <button type="button" class="attach-file-rm" id="btnClearQueue" title="Clear all queued messages">×</button>
        </span>
      </div>
      ${rowsHtml}`;
    bar.classList.add("show");
    const modeBtn = $("btnQueueModeSwitch");
    if (modeBtn) {
      modeBtn.addEventListener("click", () => {
        const nextMode = state.promptDeliveryMode === "direct" ? "queue" : "direct";
        state.promptDeliveryMode = nextMode;
        vscode.postMessage({
          type: "saveSettings",
          silent: true,
          settings: { prompt_delivery_mode: nextMode },
        });
        syncBusyButtons();
        renderQueueBar();
      });
    }
    const cBtn = $("btnClearQueue");
    if (cBtn) {
      cBtn.addEventListener("click", () => {
        state.queuedPrompts = [];
        renderQueueBar();
      });
    }
    if (typeof bar.querySelectorAll === "function") {
      bar.querySelectorAll(".queue-send-now").forEach((btn) => {
        btn.addEventListener("click", () => {
          const qid = btn.dataset.qid;
          const found = state.queuedPrompts.find((it) => (typeof it === "object" ? it.id : "") === qid);
          if (found) steerItemNow(found);
        });
      });
      bar.querySelectorAll(".queue-edit-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const qid = btn.dataset.qid;
          const idx = state.queuedPrompts.findIndex((it, i) => (typeof it === "object" ? it.id : "q_" + i) === qid);
          if (idx < 0) return;
          const [removed] = state.queuedPrompts.splice(idx, 1);
          const txt = typeof removed === "string" ? removed : removed.text || "";
          if ($("promptInput")) {
            $("promptInput").value = txt;
            autoResizePrompt();
            if (typeof $("promptInput").focus === "function") $("promptInput").focus();
          }
          renderQueueBar();
        });
      });
      bar.querySelectorAll(".queue-rm-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const qid = btn.dataset.qid;
          state.queuedPrompts = state.queuedPrompts.filter((it, i) => (typeof it === "object" ? it.id : "q_" + i) !== qid);
          renderQueueBar();
        });
      });
    }
  }

  function syncBusyButtons() {
    const sendBtn = $("btnSend");
    const stopBtn = $("btnStop");
    if (sendBtn) {
      sendBtn.style.display = "inline-flex";
      const tip = !state.busy
        ? "Send (Enter)"
        : state.promptDeliveryMode === "direct"
        ? "Send into active run (Enter)"
        : "Add to queue (Enter)";
      if (typeof sendBtn.setAttribute === "function") sendBtn.setAttribute("data-tip", tip);
    }
    if (stopBtn) {
      stopBtn.style.display = state.busy ? "inline-flex" : "none";
      if (stopBtn.classList) stopBtn.classList.toggle("stopping", !!state.stopping);
      if (typeof stopBtn.setAttribute === "function") {
        stopBtn.setAttribute("data-tip", state.stopping ? "Stopping... (click again to force stop)" : "Stop generation");
      }
    }
  }

  function steerItemNow(item) {
    if (!item) return;
    const text = typeof item === "string" ? item : item.text || "";
    if (!text.trim()) return;
    if (!state.busy) {
      state.queuedPrompts = state.queuedPrompts.filter((x) => x !== item);
      renderQueueBar();
      sendPrompt(item);
      return;
    }
    if (typeof item === "object") item.sending = true;
    renderQueueBar();
    vscode.postMessage({
      type: "steerPrompt",
      sessionId: state.sessionId,
      queueItemId: typeof item === "object" ? item.id : null,
      prompt: text,
      readFiles: typeof item === "object" && Array.isArray(item.readFiles) ? item.readFiles : [],
      images: typeof item === "object" && Array.isArray(item.images) ? item.images : [],
    });
  }

  function getAllDiscoveredModels() {
    const caps = state.caps || {};
    const out = [];
    (caps.endpoints || []).forEach((ep) => {
      if (!ep.enabled) return;
      (ep.discovered_models || []).forEach((m) => {
        out.push({ ...m, provider: ep.id, label: m.name || m.id });
      });
    });
    return out;
  }

  function getLiveModelStatusMap() {
    const map = {};
    const ms = state.gatewayTelemetry && state.gatewayTelemetry.models_status;
    const arr = (ms && (ms.models || ms.data)) || [];
    if (Array.isArray(arr)) {
      arr.forEach((row) => {
        const key = row.id || row.model || row.slug;
        if (key) map[String(key).toLowerCase()] = row;
      });
    }
    return map;
  }

  function setActiveModelAndEffort(modelId, effort, persist = false) {
    if (modelId) state.activeModelId = modelId;
    const norm = String(effort || "default").toLowerCase();
    state.effort = EFFORT_TIERS.some((t) => t.id === norm) ? norm : "default";
    if (state.activeModelId) {
      state.modelEfforts[state.activeModelId] = state.effort;
      if (persist) {
        vscode.postMessage({
          type: "setModelEffort",
          modelId: state.activeModelId,
          effort: state.effort,
        });
      }
    }
    renderModelPill();
    if (state.modelPopoverOpen) renderModelPopover();
  }

  function setMode(mode) {
    state.mode = mode;
    renderPermPill();
  }

  function shortModelLabel(id) {
    if (!id) return "";
    const models = getAllDiscoveredModels();
    const hit = models.find((m) => m.id === id);
    return ((hit && hit.name) || id.split("/").pop() || id)
      .replace(/-1017\s*JB|-1214\s*JB|\s+JB$/i, "")
      .trim();
  }

  function openSettingsTab(section) {
    state.modelPopoverOpen = false;
    if ($("modelPopover")) $("modelPopover").classList.remove("show");
    state.permPopoverOpen = false;
    if ($("permPopover")) $("permPopover").classList.remove("show");
    closeHistoryDrawer();
    closeHistoryDrawer();
    vscode.postMessage({ type: "openSettings", section: section || "general" });
  }

  function setTab(tabName) {
    state.activeTab = tabName;
    if (tabName === "chat") return;
    if (tabName === "recipes" || tabName === "tasks" || tabName === "artifacts" || tabName === "tools") {
      openSettingsTab("tools");
    } else if (tabName === "models" || tabName === "orchestrator") {
      openSettingsTab("models");
    }
  }

  function renderModelPill() {
    const models = getAllDiscoveredModels();
    if (state.activeModelId === ORCHESTRATOR_ID) {
      if ($("mpIcon")) $("mpIcon").innerHTML = orchestratorIcon();
      if ($("mpName")) $("mpName").textContent = "Orchestrator";
      if ($("mpEffort")) {
        const pLbl = shortModelLabel(state.orchPlannerModel || (models[0] && models[0].id)).split("-")[0];
        const eLbl = shortModelLabel(state.orchExecutorModel || (models[1] && models[1].id) || state.orchPlannerModel).split("-")[0];
        $("mpEffort").textContent = pLbl && eLbl ? `${pLbl}→${eLbl}` : "Auto";
      }
      return;
    }
    const cur = models.find((m) => m.id === state.activeModelId) || models[0];
    if (cur && !state.activeModelId) {
      state.activeModelId = cur.id;
      state.effort = state.modelEfforts[cur.id] || cur.effort_override || "default";
    }
    if ($("mpIcon")) $("mpIcon").innerHTML = providerFamilyIcon(cur);
    if ($("mpName")) {
      const shortName = cur ? (cur.name || cur.id).replace(/-1017\s*JB|-1214\s*JB|\s+JB$/i, "").trim() : "Add API Key";
      $("mpName").textContent = shortName;
    }
    if ($("mpEffort")) {
      $("mpEffort").textContent = cur ? effortLabel(state.effort) : "";
    }
  }

  function renderModelPopover() {
    const pop = $("modelPopover");
    if (!pop) return;
    if (!state.modelPopoverOpen) {
      pop.classList.remove("show");
      return;
    }
    const models = getAllDiscoveredModels();
    const statusMap = getLiveModelStatusMap();
    const acct = state.gatewayTelemetry && state.gatewayTelemetry.account;

    const pCur = state.orchPlannerModel || (models[0] && models[0].id) || "";
    const eCur = state.orchExecutorModel || (models.find((m) => m.id.includes("glm")) || models[0] || {}).id || pCur;
    const orchActive = state.activeModelId === ORCHESTRATOR_ID;
    const orchExpanded = state.expandedModelId === ORCHESTRATOR_ID || orchActive;
    const optHtml = (sel) =>
      models
        .map((m) => `<option value="${esc(m.id)}" ${m.id === sel ? "selected" : ""}>${esc(m.name || m.id)}</option>`)
        .join("");
    const effOptHtml = (sel) =>
      EFFORT_TIERS.map(
        (t) => `<option value="${t.id}" ${t.id === sel ? "selected" : ""}>${esc(t.label)}</option>`
      ).join("");

    const orchCardHtml = models.length
      ? `<div class="mpop-row-wrap">
          <div class="mpop-row ${orchActive ? "active" : ""} ${orchExpanded ? "expanded" : ""}" data-mid="${ORCHESTRATOR_ID}">
            ${orchestratorIcon()}
            <span class="mpop-title">Orchestrator</span>
            <span class="mpop-orch-badge">Planner + Executor</span>
            <div class="mpop-meta-right">
              ${orchActive ? ICONS.check : ICONS.chevR}
            </div>
          </div>
          <div class="effort-subpanel ${orchExpanded ? "show" : ""}">
            <div class="effort-sub-hd">
              <span>Dual-Model Loop · Auto-Replan on 2 Errors</span>
              <button type="button" class="btn sm" id="btnOrchSettingsLink" style="padding:1px 6px;font-size:10px">Settings</button>
            </div>
            <div class="orch-inline-grid">
              <div>
                <label>Planner</label>
                <select id="popOrchPlanner">${optHtml(pCur)}</select>
              </div>
              <div>
                <label>Planner Effort</label>
                <select id="popOrchPlannerEff">${effOptHtml(state.orchPlannerEffort || "high")}</select>
              </div>
              <div>
                <label>Executor</label>
                <select id="popOrchExecutor">${optHtml(eCur)}</select>
              </div>
              <div>
                <label>Executor Effort</label>
                <select id="popOrchExecutorEff">${effOptHtml(state.orchExecutorEffort || "low")}</select>
              </div>
            </div>
          </div>
        </div>
        <div class="mpop-divider">Single Models · 100% Sticky Cache</div>`
      : "";

    const listHtml = models.length
      ? orchCardHtml +
        models
          .map((m) => {
            const isActive = m.id === state.activeModelId;
            const isExpanded = m.id === (state.expandedModelId || state.activeModelId);
            const curEff = state.modelEfforts[m.id] || m.effort_override || "default";
            const stRow = statusMap[m.id.toLowerCase()];
            const stClass = stRow
              ? stRow.status === "degraded"
                ? "degraded"
                : stRow.status === "down"
                ? "down"
                : ""
              : "";
            const inUsd = m.pricing && m.pricing.input_per_1m_usd;
            const usdPriceLabel =
              inUsd != null && Number(inUsd) > 0
                ? Number(inUsd) < 0.01
                  ? `$${Number(inUsd).toFixed(4)}/M`
                  : Number(inUsd) < 1
                  ? `$${Number(inUsd).toFixed(2)}/M`
                  : `$${Number(inUsd).toFixed(1)}/M`
                : null;
            const ctxLbl =
              m.context_window >= 1000000
                ? `${Math.round(m.context_window / 1000000)}M`
                : `${Math.round(m.context_window / 1000)}K`;
            const liveHit = stRow && stRow.cache_hit_rate != null ? ` • cache ${Math.round(stRow.cache_hit_rate)}%` : "";

            const tiersHtml = EFFORT_TIERS.map(
              (t) =>
                `<button type="button" class="eff-tier-btn ${curEff === t.id ? "active" : ""}" data-mid="${esc(m.id)}" data-eff="${t.id}">${esc(t.short)}</button>`
            ).join("");

            return `<div class="mpop-row-wrap">
              <div class="mpop-row ${isActive ? "active" : ""} ${isExpanded ? "expanded" : ""}" data-mid="${esc(m.id)}">
                ${providerFamilyIcon(m)}
                <span class="health-dot ${stClass}" data-tip="${stRow ? esc(stRow.status || "operational") : "ready"}"></span>
                <div class="mpop-title-col">
                  <span class="mpop-title" title="${esc(m.name || m.id)}">${esc(m.name || m.id)}</span>
                  ${!isExpanded && curEff !== "default" ? `<span class="mpop-eff-sub">Effort: ${esc(effortLabel(curEff))}</span>` : ""}
                </div>
                <div class="mpop-meta-right">
                  ${usdPriceLabel ? `<span class="mpop-price">${usdPriceLabel}</span>` : ""}
                  <span class="badge">${ctxLbl}</span>
                  ${isActive ? ICONS.check : ICONS.chevR}
                </div>
              </div>
              <div class="effort-subpanel ${isExpanded ? "show" : ""}">
                <div class="effort-sub-hd">
                  <span>Thinking effort</span>
                  <span>${esc(m.family || "api")}${liveHit}</span>
                </div>
                <div class="effort-sub-grid">${tiersHtml}</div>
              </div>
            </div>`;
          })
          .join("")
      : `<div style="padding:12px;text-align:center;color:var(--muted);font-size:12px">No models discovered yet. Connect an API key below.</div>`;

    const q = getQuotaInfo();
    const freeRowHtml = q.hasDailyQuota
      ? `<div class="mpop-quota-free-row">
          <span class="mpop-quota-free-lbl">Daily Free</span>
          <span class="mpop-quota-free-val"><strong>${fmtTokens(q.freeRem)}</strong> / ${fmtTokens(q.freeLim)} <span class="mpop-quota-pct">(${q.freePct}%)</span></span>
        </div>`
      : "";
    const subLeft = q.hasDailyQuota
      ? `Used today: ${fmtTokens(q.freeUsed)} · Resets daily`
      : q.balVnd !== null && q.balVnd > 0
      ? "Paid wallet billing"
      : state.online
      ? "Standard API billing"
      : "Connect API key";

    let liveCachePct = state.cacheHitPct || 0;
    if (!liveCachePct) {
      const curRow = state.activeModelId && statusMap[state.activeModelId.toLowerCase()];
      if (curRow && curRow.cache_hit_rate != null) liveCachePct = Math.round(curRow.cache_hit_rate);
      if (!liveCachePct) {
        const anyHit = Object.values(statusMap).find((r) => r && r.cache_hit_rate != null);
        if (anyHit) liveCachePct = Math.round(anyHit.cache_hit_rate);
      }
    }
    const freeTipPart = q.hasDailyQuota
      ? `Daily Free: ${fmtTokens(q.freeRem)}/${fmtTokens(q.freeLim)} (${q.freePct}%) · `
      : "";
    const cacheTip =
      liveCachePct > 0
        ? `${freeTipPart}Prompt cache: ${liveCachePct}% hit (${state.cacheMode})`
        : `${freeTipPart}Prompt cache: ${state.cacheMode}`;
    const cacheTag = liveCachePct > 0 ? `Cache ${liveCachePct}%` : "Native cache";

    pop.innerHTML = `
      <div class="mpop-head">
        <span>Model &amp; Orchestrator</span>
        <button class="icon-btn sm" id="btnRefreshModelsPop" data-tip="Refresh models &amp; balance">${ICONS.retry}</button>
      </div>
      <div class="mpop-list">${listHtml}</div>
      <div class="mpop-foot">
        <div class="mpop-quota-card" data-tip="${esc(cacheTip)}">
          <div class="mpop-quota-top">
            <span class="mpop-quota-gw">
              <span class="live-dot" id="telPulseDot"></span>
              <span>API Quota</span>
              <span class="mpop-quota-pill ${q.statusCls}">${esc(q.statusLabel)}</span>
            </span>
            <span class="price-tag" id="quotaBalanceVal">${esc(q.balDisplay)}</span>
          </div>
          ${freeRowHtml}
          <div class="mpop-quota-bar">
            <div class="mpop-quota-fill ${q.barCls}" style="width:${q.barPct}%"></div>
          </div>
          <div class="mpop-quota-sub">
            <span>${esc(subLeft)}</span>
            <span>${esc(cacheTag)}</span>
          </div>
        </div>
        <div class="mpop-gw-bar">
          <button class="btn sm" id="btnPopModelsSettings" data-tip="Configure Orchestrator &amp; model defaults">Models</button>
          <button class="btn sm" id="btnPopApiKey" data-tip="Manage API keys">API Keys</button>
        </div>
      </div>`;

    pop.classList.add("show");

    const refBtn = $("btnRefreshModelsPop");
    if (refBtn) {
      refBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        vscode.postMessage({ type: "refreshModels" });
      });
    }
    const modBtn = $("btnPopModelsSettings");
    if (modBtn) {
      modBtn.addEventListener("click", () => {
        openSettingsTab("models");
      });
    }
    const keyBtn = $("btnPopApiKey");
    if (keyBtn) {
      keyBtn.addEventListener("click", () => {
        openSettingsTab("keys");
      });
    }
    const orchLink = $("btnOrchSettingsLink");
    if (orchLink) {
      orchLink.addEventListener("click", (e) => {
        e.stopPropagation();
        openSettingsTab("models");
      });
    }
    const syncInlineOrch = () => {
      if ($("popOrchPlanner")) state.orchPlannerModel = $("popOrchPlanner").value;
      if ($("popOrchPlannerEff")) state.orchPlannerEffort = $("popOrchPlannerEff").value;
      if ($("popOrchExecutor")) state.orchExecutorModel = $("popOrchExecutor").value;
      if ($("popOrchExecutorEff")) state.orchExecutorEffort = $("popOrchExecutorEff").value;
      renderModelPill();
      vscode.postMessage({
        type: "saveSettings",
        settings: {
          orchestrator_model: state.orchPlannerModel || undefined,
          orchestrator_effort: state.orchPlannerEffort || "high",
          worker_model: state.orchExecutorModel || undefined,
          worker_effort: state.orchExecutorEffort || "low",
        },
      });
    };
    ["popOrchPlanner", "popOrchPlannerEff", "popOrchExecutor", "popOrchExecutorEff"].forEach((id) => {
      const sel = $(id);
      if (sel) {
        sel.addEventListener("click", (e) => e.stopPropagation());
        sel.addEventListener("change", (e) => {
          e.stopPropagation();
          syncInlineOrch();
        });
      }
    });

    pop.querySelectorAll(".mpop-row").forEach((row) => {
      row.addEventListener("click", (e) => {
        e.stopPropagation();
        const mid = row.dataset.mid;
        if (mid === ORCHESTRATOR_ID) {
          state.activeModelId = ORCHESTRATOR_ID;
          state.expandedModelId = ORCHESTRATOR_ID;
          vscode.postMessage({
            type: "setActiveModel",
            modelId: ORCHESTRATOR_ID,
            effort: state.orchPlannerEffort || "high",
          });
          renderModelPill();
          renderModelPopover();
          return;
        }
        const curEff = state.modelEfforts[mid] || "default";
        state.expandedModelId = mid;
        setActiveModelAndEffort(mid, curEff, true);
      });
    });

    pop.querySelectorAll(".eff-tier-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const mid = btn.dataset.mid;
        const eff = btn.dataset.eff;
        state.expandedModelId = mid;
        setActiveModelAndEffort(mid, eff, true);
        state.modelPopoverOpen = false;
        pop.classList.remove("show");
      });
    });
  }

  function renderReviewBar() {
    const bar = $("reviewBar");
    if (!bar) return;
    if (!state.filesChanged.length) {
      bar.classList.remove("show");
      return;
    }
    bar.classList.add("show");
    let addSum = 0;
    let delSum = 0;
    Object.values(state.fileDiffMap).forEach((d) => {
      addSum += Number(d.added_lines || 0);
      delSum += Number(d.removed_lines || 0);
    });
    $("reviewCount").textContent = `${state.filesChanged.length} file${state.filesChanged.length === 1 ? "" : "s"} changed`;
    $("reviewAdd").textContent = `+${addSum}`;
    $("reviewDel").textContent = `-${delSum}`;
    $("reviewDrawer").innerHTML = state.filesChanged
      .map((f) => {
        const d = state.fileDiffMap[f] || {};
        const op = String(d.op || "modified").toLowerCase();
        const opBadge =
          op === "created"
            ? '<span class="rev-badge new">NEW</span>'
            : op === "deleted"
            ? '<span class="rev-badge del">DEL</span>'
            : '<span class="rev-badge mod">MOD</span>';
        const shortName = f.split("/").pop() || f;
        return `<div class="rev-row">
          <button type="button" class="rev-file-link" data-file="${esc(f)}" title="${esc(f)} — click to review in editor">
            ${opBadge}
            <span class="rev-file-path">${esc(shortName)}</span>
            <span class="stat-add">+${d.added_lines || 0}</span>
            <span class="stat-del">-${d.removed_lines || 0}</span>
          </button>
          <div style="display:flex;gap:3px;flex-shrink:0">
            <button type="button" class="icon-btn ok sm rev-keep" data-file="${esc(f)}" data-tip="Keep file changes">${ICONS.check}</button>
            <button type="button" class="icon-btn danger sm rev-undo" data-file="${esc(f)}" data-tip="Discard file changes">${ICONS.undo}</button>
          </div>
        </div>`;
      })
      .join("");
    $("reviewDrawer").querySelectorAll(".rev-file-link").forEach((b) =>
      b.addEventListener("click", () =>
        vscode.postMessage({ type: "openDiff", backupIds: state.backupIds, filePath: b.dataset.file })
      )
    );
    $("reviewDrawer").querySelectorAll(".rev-keep").forEach((b) =>
      b.addEventListener("click", () =>
        vscode.postMessage({ type: "keepFile", backupIds: state.backupIds, filePath: b.dataset.file })
      )
    );
    $("reviewDrawer").querySelectorAll(".rev-undo").forEach((b) =>
      b.addEventListener("click", () =>
        vscode.postMessage({ type: "rollback", backupIds: state.backupIds, filePath: b.dataset.file })
      )
    );
  }

  function setBadgeCount(id, n) {
    const el = $(id);
    if (!el) return;
    el.textContent = String(n);
    el.classList.toggle("zero", !n || Number(n) <= 0);
  }

  function renderHud() {
    $("connDot").classList.toggle("online", state.online);
    $("connDot").title = state.online ? `${B.BRAND.name} Daemon Online` : "Offline";
    if ($("sessionTitle")) $("sessionTitle").textContent = state.sessionTitle || "New conversation";

    const caps = state.caps || {};
    if (caps.stt_language) state.sttLanguage = caps.stt_language;

    const models = getAllDiscoveredModels();
    models.forEach((m) => {
      if (m.effort_override && !(m.id in state.modelEfforts)) {
        state.modelEfforts[m.id] = m.effort_override;
      } else if (!(m.id in state.modelEfforts)) {
        state.modelEfforts[m.id] = "default";
      }
    });
    if (!state.activeModelId && models.length) {
      state.activeModelId = caps.orchestrator_model || models[0].id;
      state.effort = state.modelEfforts[state.activeModelId] || "default";
    }
    renderModelPill();

    // Compute live prompt cache hit silently for hover tooltips (hidden from topbar clutter)
    let displayHit = state.cacheHitPct;
    if (!displayHit && state.gatewayTelemetry && state.gatewayTelemetry.models_status) {
      const sm = getLiveModelStatusMap();
      const row = state.activeModelId && sm[state.activeModelId.toLowerCase()];
      if (row && row.cache_hit_rate != null) displayHit = Math.round(row.cache_hit_rate);
    }

    // Circular SVG Context Ring Gauge + Rich Hover Tooltip
    const ceiling = Math.max(1, state.compactionCeiling || caps.compaction_ceiling || 500000);
    const pct = Math.min(100, Math.round((state.lastPromptTokens / ceiling) * 100));
    const ring = $("ctxRingFill");
    if (ring && ring.setAttribute) {
      const circ = 56.55;
      ring.setAttribute("stroke-dashoffset", String((circ * (1 - pct / 100)).toFixed(2)));
      ring.classList.toggle("warn", pct >= 65 && pct < 85);
      ring.classList.toggle("danger", pct >= 85);
    }
    const cacheFrag = displayHit > 0 ? ` · Cache ${displayHit}%` : "";
    const ctxSummary = `Context ${fmtTokens(state.lastPromptTokens)}/${fmtTokens(ceiling)} (${pct}%)${cacheFrag} · ${fmtCost(state.totalCostUsd)}`;
    if ($("ctxLabel")) $("ctxLabel").textContent = ctxSummary;
    if ($("btnCompact") && $("btnCompact").setAttribute) {
      $("btnCompact").setAttribute("data-tip-rich", "ctx");
      $("btnCompact").removeAttribute && $("btnCompact").removeAttribute("data-tip");
    }
    if ($("ctxHoverCard") && $("ctxHoverCard").classList.contains("show")) {
      renderCtxHoverCard();
    }

    // Dynamic hover tooltips on Model & Permission triggers
    const q = getQuotaInfo();
    const balTip = q.balVnd !== null ? ` · ${q.balDisplay}` : "";
    const freeTip = q.hasDailyQuota ? ` · Free ${fmtTokens(q.freeRem)}/${fmtTokens(q.freeLim)} (${q.freePct}%)` : "";
    if ($("btnModelPicker") && $("btnModelPicker").setAttribute) {
      const mName = $("mpName") ? $("mpName").textContent : "Model";
      $("btnModelPicker").setAttribute("data-tip", `${mName} (${effortLabel(state.effort)})${balTip}${freeTip}${cacheFrag}`);
    }
    if ($("btnPermPicker") && $("btnPermPicker").setAttribute) {
      const pm = PERM_MODES.find((p) => p.id === state.permissionMode) || PERM_MODES[2];
      $("btnPermPicker").setAttribute("data-tip", `${pm.label}: ${pm.desc}`);
    }

    renderPermPill();
    renderReviewBar();
  }

  function renderPlan() {
    const box = $("planBox");
    if (!box) return;
    if (!state.planSteps.length) {
      box.classList.remove("show");
      return;
    }
    box.classList.add("show");
    const doneCnt = state.planSteps.filter(([, st]) => st === "done").length;
    if ($("planCount")) $("planCount").textContent = `${doneCnt}/${state.planSteps.length} steps`;
    const glyphFor = (st) => (st === "done" ? "✓" : st === "in_progress" ? "◐" : st === "failed" ? "×" : "○");
    $("planList").innerHTML = state.planSteps
      .map(
        ([title, st]) =>
          `<div class="plan-item"><span class="step-glyph ${esc(st)}">${glyphFor(st)}</span><span>${esc(title)}</span></div>`
      )
      .join("");
  }

  function openHistoryDrawer() {
    state.historyOpen = true;
    state.modelPopoverOpen = false;
    if ($("modelPopover")) $("modelPopover").classList.remove("show");
    state.permPopoverOpen = false;
    if ($("permPopover")) $("permPopover").classList.remove("show");
    closeHistoryDrawer();
    if ($("historyBackdrop")) $("historyBackdrop").classList.add("show");
    if ($("historyDrawer")) $("historyDrawer").classList.add("show");
    renderHistoryDrawer();
    vscode.postMessage({ type: "listSessions" });
  }

  function closeHistoryDrawer() {
    state.historyOpen = false;
    if ($("historyBackdrop")) $("historyBackdrop").classList.remove("show");
    if ($("historyDrawer")) $("historyDrawer").classList.remove("show");
  }

  function renderHistoryDrawer() {
    const drawer = $("historyDrawer");
    if (!drawer) return;
    const allSessions = Array.isArray(state.sessions) ? state.sessions : [];
    const wsSessionsCount = allSessions.filter((s) => s && s.is_current_workspace === true).length;
    const scope = state.historyScope === "workspace" ? "workspace" : "all";
    const scoped =
      scope === "workspace"
        ? allSessions.filter((s) => s && s.is_current_workspace === true)
        : allSessions;
    const q = String(state.historyQuery || "").trim().toLowerCase();
    const filtered = q
      ? scoped.filter(
          (s) =>
            String(s.title || "").toLowerCase().includes(q) ||
            String(s.session_id || "").toLowerCase().includes(q) ||
            String(s.workspace_name || "").toLowerCase().includes(q)
        )
      : scoped;

    const listHtml = filtered.length
      ? filtered
          .map((s) => {
            const relTime = fmtRelativeTime(s.updated_at || s.created_at) || "";
            const shortMod = String(s.model || "").split("/").pop() || "model";
            const wsName = String(s.workspace_name || "").trim();
            const wsTag =
              wsName && s.is_current_workspace === false
                ? `<span class="hd-ws-badge" title="${esc(s.workspace_path || wsName)}">${esc(wsName)}</span>`
                : "";
            const metaLine = `${wsName ? wsName + " · " : ""}${shortMod} · ${s.message_count || 0} msg · ${fmtCost(s.total_cost_usd || 0)}`;
            const isRenaming = state.renamingSessionId === s.session_id;
            const pinMark = s.pinned ? `<span class="hd-pin-dot" title="Pinned">${ICONS.pin}</span>` : "";
            if (isRenaming) {
              return `<div class="hd-row active" data-sid="${esc(s.session_id)}">
                <input type="text" class="hd-rename-input" id="hdRenameInput" data-sid="${esc(s.session_id)}" value="${esc(s.title || s.session_id)}" />
              </div>`;
            }
            return `<div class="hd-row ${s.session_id === state.sessionId ? "active" : ""}" data-sid="${esc(s.session_id)}" data-meta="${esc(metaLine)}" title="${esc((s.title || s.session_id) + " — " + metaLine)}">
              <span class="hd-row-title">${pinMark}<span class="hd-row-title-txt">${esc(s.title || s.session_id)}</span>${wsTag}</span>
              <span class="hd-row-time">${esc(relTime)}</span>
              <div class="hd-row-actions">
                <button type="button" class="hd-row-act-btn pin-sess ${s.pinned ? "pinned" : ""}" data-sid="${esc(s.session_id)}" data-pinned="${s.pinned ? "true" : "false"}" title="${s.pinned ? "Unpin" : "Pin to top"}">${ICONS.pin}</button>
                <button type="button" class="hd-row-act-btn rename-sess" data-sid="${esc(s.session_id)}" title="Rename">${ICONS.edit}</button>
                <button type="button" class="hd-row-act-btn export-sess" data-sid="${esc(s.session_id)}" title="Export Markdown">${ICONS.download}</button>
                <button type="button" class="hd-row-act-btn del-sess" data-sid="${esc(s.session_id)}" title="Delete">×</button>
              </div>
            </div>`;
          })
          .join("")
      : `<div style="padding:14px 10px;color:var(--muted);font-size:12.5px">${
          q
            ? "No matching conversations."
            : scope === "workspace"
            ? "No conversations in this workspace yet."
            : "No previous conversations yet."
        }</div>`;

    drawer.innerHTML = `
      <div class="hd-top">
        <button type="button" class="icon-btn sm" id="btnCloseDrawer" data-tip="Close" data-tip-pos="bottom">${ICONS.close}</button>
      </div>
      <button type="button" class="hd-new-btn" id="btnDrawerNewChat">
        ${ICONS.plus}
        <span>New Conversation</span>
      </button>
      <div class="hd-sec-row">
        <span>Conversations</span>
        <button type="button" class="icon-btn sm" id="btnDrawerSearchToggle" data-tip="Filter conversations" data-tip-pos="bottom">${ICONS.search}</button>
      </div>
      <div class="hd-scope-tabs" role="tablist">
        <button type="button" class="hd-scope-tab ${scope === "all" ? "active" : ""}" data-scope="all">All (${allSessions.length})</button>
        <button type="button" class="hd-scope-tab ${scope === "workspace" ? "active" : ""}" data-scope="workspace">This Workspace (${wsSessionsCount})</button>
      </div>
      <div class="hd-search-wrap ${state.historySearchOpen || state.historyQuery ? "show" : ""}" id="hdSearchWrap">
        <input type="text" class="history-search" id="historySearchInput" placeholder="Search title or workspace..." value="${esc(state.historyQuery || "")}" />
      </div>
      <div class="hd-list">${listHtml}</div>
      <div class="hd-hover-meta" id="hdHoverMeta">${filtered.length} conversation${filtered.length === 1 ? "" : "s"}</div>
      <div class="hd-foot">
        <button type="button" class="hd-settings-btn" id="btnDrawerSettings">
          ${ICONS.gear}
          <span>Settings</span>
        </button>
      </div>`;

    drawer.querySelectorAll(".hd-scope-tab").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const nextScope = btn.dataset.scope === "workspace" ? "workspace" : "all";
        if (state.historyScope !== nextScope) {
          state.historyScope = nextScope;
          renderHistoryDrawer();
        }
      });
    });

    if ($("btnCloseDrawer")) $("btnCloseDrawer").addEventListener("click", () => closeHistoryDrawer());
    if ($("btnDrawerNewChat")) {
      $("btnDrawerNewChat").addEventListener("click", () => {
        closeHistoryDrawer();
        startNewChat();
      });
    }
    if ($("btnDrawerSettings")) {
      $("btnDrawerSettings").addEventListener("click", () => {
        openSettingsTab("general");
      });
    }
    if ($("btnDrawerSearchToggle")) {
      $("btnDrawerSearchToggle").addEventListener("click", (e) => {
        e.stopPropagation();
        state.historySearchOpen = !state.historySearchOpen;
        if (!state.historySearchOpen) state.historyQuery = "";
        renderHistoryDrawer();
        if (state.historySearchOpen && $("historySearchInput") && $("historySearchInput").focus) {
          $("historySearchInput").focus();
        }
      });
    }

    const sInp = $("historySearchInput");
    if (sInp) {
      sInp.addEventListener("click", (e) => e.stopPropagation());
      sInp.addEventListener("input", () => {
        state.historyQuery = sInp.value;
        renderHistoryDrawer();
        const again = $("historySearchInput");
        if (again && again.focus) again.focus();
      });
    }

    const metaBar = $("hdHoverMeta");
    drawer.querySelectorAll(".hd-row").forEach((el) => {
      el.addEventListener("mouseenter", () => {
        if (metaBar && el.dataset.meta) metaBar.textContent = el.dataset.meta;
      });
      el.addEventListener("mouseleave", () => {
        if (metaBar) metaBar.textContent = `${state.sessions.length} conversation${state.sessions.length === 1 ? "" : "s"}`;
      });
      el.addEventListener("click", (e) => {
        const tgt = e.target;
        if (tgt && tgt.closest && (tgt.closest(".hd-row-actions") || tgt.closest(".hd-rename-input"))) return;
        const targetSid = el.dataset.sid;
        closeHistoryDrawer();
        if (state.busy || state.currentAssistant) {
          cancelTransientRunUi();
        }
        vscode.postMessage({ type: "loadSession", sessionId: targetSid });
      });
    });
    drawer.querySelectorAll(".pin-sess").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        vscode.postMessage({
          type: "pinSession",
          sessionId: b.dataset.sid,
          pinned: b.dataset.pinned !== "true",
        });
      });
    });
    drawer.querySelectorAll(".rename-sess").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        state.renamingSessionId = b.dataset.sid;
        renderHistoryDrawer();
        const inp = $("hdRenameInput");
        if (inp && inp.focus) {
          inp.focus();
          if (inp.select) inp.select();
        }
      });
    });
    drawer.querySelectorAll(".export-sess").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        vscode.postMessage({ type: "exportSessionMarkdown", sessionId: b.dataset.sid });
      });
    });
    const rInp = $("hdRenameInput");
    if (rInp) {
      const commitRename = () => {
        const nextTitle = rInp.value.trim();
        const sid = rInp.dataset.sid;
        state.renamingSessionId = "";
        if (nextTitle && sid) {
          if (sid === state.sessionId) {
            state.sessionTitle = nextTitle;
            renderHud();
          }
          vscode.postMessage({ type: "renameSession", sessionId: sid, title: nextTitle });
        } else {
          renderHistoryDrawer();
        }
      };
      rInp.addEventListener("click", (e) => e.stopPropagation());
      rInp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); commitRename(); }
        else if (e.key === "Escape") { e.preventDefault(); state.renamingSessionId = ""; renderHistoryDrawer(); }
      });
      rInp.addEventListener("blur", commitRename);
    }
    drawer.querySelectorAll(".del-sess").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const delSid = b.dataset.sid;
        vscode.postMessage({ type: "deleteSession", sessionId: delSid });
        if (delSid && delSid === state.sessionId) {
          startNewChat({ skipResetRpc: true });
        }
      });
    });
  }

  function parseFileReadMeta(t) {
    let parsed = null;
    if (t && t.argsPreview) {
      try {
        parsed = JSON.parse(t.argsPreview);
      } catch {}
    }
    const fp =
      (parsed && (parsed.path || parsed.file || parsed.file_path || parsed.target_file)) ||
      (t && t.path) ||
      "";
    const startLine =
      (parsed && (parsed.start_line || parsed.startLine || parsed.line_start || parsed.offset)) ||
      (t && t.lineStart) ||
      0;
    const endLine =
      (parsed && (parsed.end_line || parsed.endLine || parsed.line_end)) ||
      (t && t.lineEnd) ||
      0;
    if (fp) {
      return { path: String(fp), startLine: Number(startLine) || 0, endLine: Number(endLine) || 0 };
    }
    const lbl = String((t && t.label) || "");
    const m = lbl.match(/(?:Read|Analyzed|Inspect(?:ed)?|Opened)\s+([^\s:#]+)(?:(?::|#L?)(\d+)(?:-(\d+))?)?/i);
    if (m && m[1]) {
      return { path: m[1], startLine: Number(m[2] || 0), endLine: Number(m[3] || 0) };
    }
    return null;
  }

  function formatInlineToolOutput(t) {
    const out = String((t && (t.outputExcerpt || t.preview)) || "").trim();
    const args = String((t && t.argsPreview) || "").trim();
    if (!out && !args) return "";
    const body = out || args;
    const trimmed = body.trim();
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      return `<div class="ag-inline-output">${F.highlightJson(trimmed)}</div>`;
    }
    return `<div class="ag-inline-output">${esc(trimmed)}</div>`;
  }

  function renderSemanticActionRow(t) {
    const name = String((t && t.name) || "tool");
    const lbl = String((t && t.label) || name);
    const ok = t && t.ok !== false;
    const errIc = ok ? "" : `<span class="ag-err-ic" data-tip="Failed">${ICONS.warn}</span>`;
    const isFileMutation =
      name === "file_write" ||
      name === "apply_patch" ||
      name === "file_patch" ||
      name === "replace_lines" ||
      name === "file_edit";
    let fileMeta = null;
    if (isFileMutation && t.argsPreview) {
      try {
        const parsed = JSON.parse(t.argsPreview);
        if (parsed && parsed.kind === "file_change") fileMeta = parsed;
      } catch {}
    }

    // 1. Frameless clickable file edit/create row -> opens Interactive Hunk Review
    if (isFileMutation && ok) {
      const targetPath =
        (fileMeta && (fileMeta.path || (Array.isArray(fileMeta.files) && fileMeta.files[0]))) ||
        lbl.replace(/^(Created|Wrote|Edited|Patched)\s+/i, "").trim();
      const baseName = targetPath.split(/[\\/]/).pop() || targetPath;
      const verb = /^Created\b/i.test(lbl) || (fileMeta && fileMeta.op === "create") ? "Created" : "Edited";
      const fmt = fileFormatMeta(targetPath || "");
      const statTag =
        fileMeta && typeof fileMeta.lines === "number" && fileMeta.lines > 0
          ? `<span class="stat-add">+${fileMeta.lines}</span>`
          : fileMeta && (fileMeta.added || fileMeta.removed)
          ? `<span class="stat-add">+${fileMeta.added || 0}</span> <span class="stat-del">-${fileMeta.removed || 0}</span>`
          : "";
      return `<button type="button" class="file-change-step ag-action-row" data-review-file="${esc(targetPath)}" data-tip="Open ${esc(targetPath)} in Interactive Review">
        <span class="ag-verb">${verb}</span>
        <span class="fc-step-ic ag-file-ic">${fmt.svg}</span>
        <span class="ag-file-name">${esc(baseName)}</span>
        ${statTag}
        <span class="fc-step-action">Review</span>
      </button>`;
    }

    // 2. Frameless file read / analysis row ("Analyzed [svg] compaction.rs #L321-920")
    const isReadTool =
      /^(file_read|read_file|document_read|inspect_file|workspace_outline|symbol_search)$/i.test(name) ||
      /^(Read|Analyzed)\s+\S+\.[a-z0-9]{1,8}/i.test(lbl);
    if (isReadTool && ok) {
      const rm = parseFileReadMeta(t);
      if (rm && rm.path) {
        const baseName = rm.path.split(/[\\/]/).pop() || rm.path;
        const fmt = fileFormatMeta(rm.path);
        const rangeStr =
          rm.startLine > 0 && rm.endLine > rm.startLine
            ? `#L${rm.startLine}-${rm.endLine}`
            : rm.startLine > 0
            ? `#L${rm.startLine}`
            : "";
        return `<button type="button" class="ag-action-row ag-action-analyzed" data-open-file="${esc(rm.path)}" data-open-line="${rm.startLine || ""}" data-tip="Open ${esc(rm.path)}${rangeStr ? " " + rangeStr : ""}">
          <span class="ag-verb">Analyzed</span>
          <span class="ag-file-ic">${fmt.svg}</span>
          <span class="ag-file-name">${esc(baseName)}</span>
          ${rangeStr ? `<span class="ag-line-range">${esc(rangeStr)}</span>` : ""}
        </button>`;
      }
    }

    // 3. Frameless collapsible command / search / MCP / browser / DAP action row ("Ran ... >")
    let verb = "Ran";
    let cleanSummary = lbl;
    const verbMatch = lbl.match(/^(Ran|Searched|Listed|Inspected|Fetched|Queried|Analyzed|Checked|Started|Stopped|Debugged|Verified)\s+(.+)$/i);
    if (verbMatch) {
      verb = verbMatch[1];
      cleanSummary = verbMatch[2];
    } else if (/grep|search|find/i.test(name)) {
      verb = "Searched";
    } else if (/list_dir|workspace_files/i.test(name)) {
      verb = "Listed";
    }
    const detailHtml = formatInlineToolOutput(t);
    return `<details class="ag-action-details">
      <summary class="ag-action-row" data-tip="${esc((ok ? "Succeeded" : "Failed") + (t.durationMs >= 10 ? " in " + fmtDuration(t.durationMs) : ""))}">
        <span class="ag-verb">${esc(verb)}</span>
        <span class="ag-summary-text">${esc(cleanSummary)}</span>
        ${errIc}
        <span class="ag-chev">${ICONS.chevR}</span>
      </summary>
      ${detailHtml}
    </details>`;
  }

  function renderToolStepsHtml(tools) {
    return (tools || []).map(renderSemanticActionRow).join("");
  }

  function renderThoughtRowHtml(item, isLive) {
    const prose = String((item && item.text) || "").trim();
    if (!prose && !isLive) return "";
    const ms = isLive
      ? Math.max(1000, Date.now() - (item.startedAt || Date.now()))
      : Number(item.durationMs || 0);
    if (isLive) {
      const lbl = `Thinking for ${fmtCalmSeconds(ms)}`;
      return `<details class="ag-thought-row" open>
        <summary class="ag-thought-summary"><span class="thought-shimmer">${esc(lbl)}</span><span class="ag-chev">${ICONS.chevR}</span></summary>
        <div class="ag-thought-prose live">${esc(prose)}</div>
      </details>`;
    }
    const lbl = ms >= 150 ? `Thought for ${fmtCalmSeconds(ms)}` : "Thought";
    return `<details class="ag-thought-row">
      <summary class="ag-thought-summary"><span>${esc(lbl)}</span><span class="ag-chev">${ICONS.chevR}</span></summary>
      <div class="ag-thought-prose thought-prose">${esc(prose)}</div>
    </details>`;
  }

  function renderWorkGroupSegmentHtml(seg, openByDefault) {
    const items = Array.isArray(seg.items) ? seg.items : [];
    if (!items.length) return "";
    const toolItems = items.filter((it) => it && it.kind === "tool");
    const thoughtItems = items.filter((it) => it && it.kind === "thought" && String(it.text || "").trim());
    // Single pure-thought group (no tools): render sleek 1-line "Thought for Xs >" directly without redundant wrapper!
    if (toolItems.length === 0 && thoughtItems.length === 1) {
      return renderThoughtRowHtml(thoughtItems[0], false);
    }
    const focusRaw = String(seg.focus || "").trim();
    const title =
      focusRaw && !/^Turn\s+\d+/i.test(focusRaw) && focusRaw !== "Thinking"
        ? focusRaw
        : toolItems.length > 0
        ? `${toolItems.length} step${toolItems.length === 1 ? "" : "s"}`
        : "Thought";
    const durStr = seg.durationMs >= 800 ? fmtCalmSeconds(seg.durationMs) : "";
    const stepStr = items.length >= 2 ? `${items.length} steps` : "";
    const metaParts = [stepStr, durStr].filter(Boolean).join(" · ");
    const bodyHtml = items
      .map((it) => {
        if (!it) return "";
        if (it.kind === "thought") return renderThoughtRowHtml(it, false);
        if (it.kind === "tool" && it.tool) return renderSemanticActionRow(it.tool);
        return "";
      })
      .join("");
    return `<details class="ag-work-group activity-group" ${openByDefault ? "open" : ""}>
      <summary class="ag-focus-header activity-summary">
        <span class="ag-focus-title">${esc(title)}</span>
        <span class="ag-focus-meta">${metaParts ? `<span>${esc(metaParts)}</span>` : ""}<span class="ag-chev thought-chev">${ICONS.chevR}</span></span>
      </summary>
      <div class="ag-work-body activity-body">${bodyHtml}</div>
    </details>`;
  }

  function renderCommittedSegmentsHtml(segments) {
    if (!Array.isArray(segments) || !segments.length) return "";
    return segments
      .map((seg) => {
        if (!seg) return "";
        if (seg.kind === "work_group") {
          return renderWorkGroupSegmentHtml(seg, false);
        }
        if (seg.kind === "speech" && String(seg.text || "").trim()) {
          return `<div class="ai-speech-bubble"><div class="md-body">${F.renderRichMarkdown(seg.text)}</div></div>`;
        }
        if (seg.kind === "steer" && String(seg.text || "").trim()) {
          return `<div class="steer-inline-bubble"><span class="steer-inline-tag">Sent mid-turn</span><div>${esc(seg.text)}</div></div>`;
        }
        return "";
      })
      .join("");
  }

  function renderActivityGroup(m) {
    const tools = m.tools || [];
    const thoughtText = String(m.reasoning || "").trim();
    const hasThink = thoughtText.length > 0;
    if (!tools.length && !hasThink && !m.streaming) return "";

    if (m.streaming) {
      const liveFocusStr = getLiveFocusLabel(m);
      const liveDurStr = getLiveElapsedLabel(m);
      const wg = getActiveWorkGroup(m, false);
      const wgItems = wg && Array.isArray(wg.items) ? wg.items : [];
      const activeThoughtItem =
        wgItems.length && wgItems[wgItems.length - 1].kind === "thought" && wgItems[wgItems.length - 1].streaming
          ? wgItems[wgItems.length - 1]
          : null;
      const priorItems = activeThoughtItem ? wgItems.slice(0, -1) : wgItems;
      const priorHtml = priorItems
        .map((it) =>
          it.kind === "thought"
            ? renderThoughtRowHtml(it, false)
            : it.kind === "tool" && it.tool
            ? renderSemanticActionRow(it.tool)
            : ""
        )
        .join("");
      const activeThinkText = activeThoughtItem ? String(activeThoughtItem.text || "").trim() : (!priorItems.length ? thoughtText : "");
      const hasLiveThink = activeThinkText.length > 0;
      const thinkDur = m.thinkingStartedAt ? Math.max(1000, Date.now() - m.thinkingStartedAt) : 1000;
      const hasBody = priorItems.length > 0 || hasLiveThink;
      const isOpen = m.userToggledOpen !== undefined ? !!m.userToggledOpen : hasBody;
      return `<details class="ag-work-group activity-group" id="liveActivityGroup" ${isOpen ? "open" : ""}>
      <summary class="ag-focus-header activity-summary" data-tip="Working live">
        <span class="ag-focus-title thought-shimmer" id="liveFocusText">${esc(liveFocusStr)}</span>
        <span class="ag-focus-meta"><span id="liveFocusDur">${esc(liveDurStr)}</span><span class="ag-chev thought-chev">${ICONS.chevR}</span></span>
      </summary>
      <div class="ag-work-body activity-body${hasBody ? "" : " live-slot-hidden"}" id="liveActivityBody">
        <div class="live-tool-steps${priorItems.length ? "" : " live-slot-hidden"}" id="liveToolSteps">${priorHtml}</div>
        <details class="ag-thought-row${hasLiveThink ? "" : " live-slot-hidden"}" id="liveThoughtWrap" open>
          <summary class="ag-thought-summary"><span class="thought-shimmer" id="liveThinkLabel">Thinking for ${fmtCalmSeconds(thinkDur)}</span><span class="ag-chev">${ICONS.chevR}</span></summary>
          <div class="ag-thought-prose thought-prose live${hasLiveThink ? "" : " live-slot-hidden"}" id="liveThoughtProse">${esc(activeThinkText)}</div>
        </details>
      </div>
    </details>`;
    }

    // Legacy completed message without segments[]
    const elapsedMs = Number(m.durationMs || 0);
    const thinkMs = m.thinkingMs || elapsedMs;
    const legacyItems = [];
    if (hasThink) legacyItems.push({ kind: "thought", text: thoughtText, durationMs: thinkMs, streaming: false, collapsed: true });
    for (const t of tools) legacyItems.push({ kind: "tool", tool: t });
    return renderWorkGroupSegmentHtml({ kind: "work_group", focus: m.liveFocus || "", durationMs: elapsedMs, items: legacyItems }, false);
  }

  function buildWidgetSrcdoc(rawHtml) {
    const t = B.resolveTheme(state.themeId, state.customAccent);
    const themeStyle = `<style>:root{--bg:${t.bg};--panel:${t.panel};--card:${t.card};--subcard:${t.subcard};--border:${t.border};--border-hi:${t.borderHi};--text:${t.text};--text-bright:${t.textBright};--muted:${t.muted};--accent:${t.accent};--sky:${t.sky};--ok:${t.ok};--warn:${t.warn};--danger:${t.danger};color-scheme:${t.kind};}html,body{margin:0;padding:10px;background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:13px;box-sizing:border-box;}*,*::before,*::after{box-sizing:inherit;}</style>`;
    return `<!DOCTYPE html><html><head><meta charset="utf-8">${themeStyle}</head><body>${rawHtml || ""}</body></html>`;
  }

  function renderMediaGalleryHtml(mediaList) {
    if (!mediaList || !mediaList.length) return "";
    return `<div class="turn-media-gallery">${mediaList
      .map(
        (im) => `<div class="turn-media-card" data-cap="${esc(im.caption || "Preview")}">
          <img src="data:${esc(im.media_type || "image/png")};base64,${im.base64_data}" alt="${esc(im.caption || "Preview")}" />
          <div class="turn-media-cap">${esc(im.caption || im.path || "Captured Image")}</div>
        </div>`
      )
      .join("")}</div>`;
  }

  function renderWidgetsHtml(widgets) {
    if (!widgets || !widgets.length) return "";
    return widgets
      .map(
        (w) => `<div class="widget-card" data-wid="${esc(w.widget_id || "")}">
          <div class="widget-hd">
            <span>${esc(w.title || "Interactive Widget")}</span>
            <button type="button" class="btn sm toggle-widget-btn">Toggle</button>
          </div>
          <iframe class="widget-frame" sandbox="allow-scripts" style="height:${Math.max(120, Math.min(900, Number(w.height_px || 320)))}px" srcdoc="${esc(buildWidgetSrcdoc(w.html))}"></iframe>
        </div>`
      )
      .join("");
  }

  function bindMediaAndWidgetHandlers(root) {
    if (!root || typeof root.querySelectorAll !== "function") return;
    root.querySelectorAll(".turn-media-card").forEach((card) =>
      card.addEventListener("click", () => {
        const img = card.querySelector("img");
        if (img && img.src) openLightbox(img.src, card.dataset.cap || "Preview");
      })
    );
    root.querySelectorAll(".toggle-widget-btn").forEach((b) =>
      b.addEventListener("click", () => {
        const card = b.closest(".widget-card");
        if (card) card.classList.toggle("collapsed");
      })
    );
  }

  function bindMarkdownHandlers(root) {
    if (!root || typeof root.querySelectorAll !== "function") return;
    root.querySelectorAll(".copy-code-btn").forEach((b) =>
      b.addEventListener("click", () => {
        vscode.postMessage({ type: "copyText", text: decodeURIComponent(b.dataset.raw || "") });
        b.textContent = "Copied";
        setTimeout(() => { b.textContent = "Copy"; }, 1100);
      })
    );
    root.querySelectorAll(".wrap-code-btn").forEach((b) =>
      b.addEventListener("click", () => {
        const card = b.closest(".code-card");
        const pre = card && card.querySelector("pre");
        if (pre) pre.classList.toggle("wrap");
      })
    );
    root.querySelectorAll(".file-link").forEach((a) =>
      a.addEventListener("click", (e) => {
        e.preventDefault();
        vscode.postMessage({ type: "openFile", path: a.dataset.href, line: a.dataset.line });
      })
    );
  }

  function bindActionRowHandlers(root) {
    if (!root || typeof root.querySelectorAll !== "function") return;
    root.querySelectorAll(".file-change-step").forEach((b) =>
      b.addEventListener("click", () => {
        vscode.postMessage({
          type: "openDiff",
          backupIds: state.backupIds,
          filePath: b.dataset.reviewFile || undefined,
        });
      })
    );
    root.querySelectorAll(".ag-action-analyzed").forEach((b) =>
      b.addEventListener("click", () => {
        if (b.dataset.openFile) {
          vscode.postMessage({
            type: "openFile",
            path: b.dataset.openFile,
            line: b.dataset.openLine ? Number(b.dataset.openLine) : undefined,
          });
        }
      })
    );
  }

  function patchStreamingAssistant() {
    const m = state.currentAssistant;
    if (!m || !m.streaming) {
      renderChat();
      return;
    }
    const liveTurn = $("liveAssistantTurn");
    const pane = $("pane-chat");
    if (!liveTurn || !pane) {
      renderChat();
      return;
    }

    // NEVER hijack or drag pane.scrollTop down while streaming!
    // 0. Render committed earlier segments (earlier turns' work_groups + persistent AI speech bubbles) only when count grows
    const segs = ensureSegments(m);
    const activeWg = segs.length && segs[segs.length - 1].kind === "work_group" ? segs[segs.length - 1] : null;
    const committedSegs = activeWg ? segs.slice(0, -1) : segs;
    const commHost = $("liveCommittedSegments");
    if (commHost) {
      commHost.classList.toggle("live-slot-hidden", committedSegs.length === 0);
      if (m._renderedCommittedCount !== committedSegs.length) {
        commHost.innerHTML = renderCommittedSegmentsHtml(committedSegs);
        bindMarkdownHandlers(commHost);
        bindActionRowHandlers(commHost);
        m._renderedCommittedCount = committedSegs.length;
      }
    }

    // 1. Update live focus + elapsed timer text in-place (never touches shimmer animations)
    const focusEl = $("liveFocusText");
    if (focusEl) {
      const nextFocus = getLiveFocusLabel(m);
      if (focusEl.textContent !== nextFocus) focusEl.textContent = nextFocus;
    }
    const durEl = $("liveFocusDur");
    if (durEl) {
      const nextDur = getLiveElapsedLabel(m);
      if (durEl.textContent !== nextDur) durEl.textContent = nextDur;
    }

    // 2. Partition active work_group items into completed items (collapsed prior thoughts + action rows) & active streaming thought
    const wgItems = activeWg && Array.isArray(activeWg.items) ? activeWg.items : [];
    const activeThoughtItem =
      wgItems.length && wgItems[wgItems.length - 1].kind === "thought" && wgItems[wgItems.length - 1].streaming
        ? wgItems[wgItems.length - 1]
        : null;
    const priorItems = activeThoughtItem ? wgItems.slice(0, -1) : wgItems;

    // 3. Smoothly reveal active turn reasoning prose in-place
    const activeRawThink = activeThoughtItem ? String(activeThoughtItem.text || "") : "";
    const fullThink = activeRawThink || (priorItems.length === 0 ? String(m.reasoning || "") : "");
    const shownThinkLen =
      typeof requestAnimationFrame === "function" && m.reasoningDisplayedLen !== undefined && activeRawThink === String(m.reasoning || "")
        ? Math.min(fullThink.length, m.reasoningDisplayedLen)
        : fullThink.length;
    const thoughtText = fullThink.slice(0, shownThinkLen).trim();
    const hasThink = thoughtText.length > 0;
    const thoughtWrap = $("liveThoughtWrap");
    if (thoughtWrap) thoughtWrap.classList.toggle("live-slot-hidden", !hasThink);
    const thoughtEl = $("liveThoughtProse");
    if (thoughtEl) {
      thoughtEl.classList.toggle("live-slot-hidden", !hasThink);
      if (hasThink && thoughtEl.textContent !== thoughtText) {
        const thNearBot = thoughtEl.scrollHeight - thoughtEl.scrollTop - thoughtEl.clientHeight <= 40;
        thoughtEl.textContent = thoughtText;
        if (thNearBot && thoughtEl.scrollHeight > thoughtEl.clientHeight) {
          thoughtEl.scrollTop = thoughtEl.scrollHeight;
        }
      }
    }
    const thinkLbl = $("liveThinkLabel");
    if (thinkLbl && hasThink) {
      const tMs = activeThoughtItem && activeThoughtItem.startedAt ? Math.max(1000, Date.now() - activeThoughtItem.startedAt) : 1000;
      const nextTLbl = `Thinking for ${fmtCalmSeconds(tMs)}`;
      if (thinkLbl.textContent !== nextTLbl) thinkLbl.textContent = nextTLbl;
    }

    // 4. Update active work_group's completed steps container ONLY when item signature changes
    const toolsEl = $("liveToolSteps");
    const priorSig = priorItems.length + ":" + (m.tools || []).length;
    const bodyWrap = $("liveActivityBody");
    const bodyWasNearBot = !bodyWrap || (bodyWrap.scrollHeight - bodyWrap.scrollTop - bodyWrap.clientHeight <= 56);
    if (toolsEl) {
      toolsEl.classList.toggle("live-slot-hidden", priorItems.length === 0);
      if (m._renderedToolSig !== priorSig) {
        toolsEl.innerHTML = priorItems
          .map((it) =>
            it.kind === "thought"
              ? renderThoughtRowHtml(it, false)
              : it.kind === "tool" && it.tool
              ? renderSemanticActionRow(it.tool)
              : ""
          )
          .join("");
        bindActionRowHandlers(toolsEl);
        m._renderedToolSig = priorSig;
      }
    }

    // 5. Reveal activity body & auto-open details once content arrives (unless user manually toggled)
    const hasBody = hasThink || priorItems.length > 0;
    if (bodyWrap) {
      bodyWrap.classList.toggle("live-slot-hidden", !hasBody);
      if (hasBody && bodyWasNearBot && bodyWrap.scrollHeight > bodyWrap.clientHeight) {
        bodyWrap.scrollTop = bodyWrap.scrollHeight;
      }
    }
    const groupEl = $("liveActivityGroup");
    if (groupEl) {
      const hideLiveGroup = !hasBody && committedSegs.length > 0 && !activeWg;
      groupEl.classList.toggle("live-slot-hidden", hideLiveGroup);
      if (hasBody && m.userToggledOpen === undefined && !groupEl.open) {
        m._autoToggling = true;
        groupEl.open = true;
        m._autoToggling = false;
      }
    }

    // 6. Smoothly render live spoken text inside its .ai-speech-bubble using stable prefix + active tail
    const fullText = String(m.text || "");
    const shownTextLen =
      typeof requestAnimationFrame === "function" && m.displayedLen !== undefined
        ? Math.min(fullText.length, m.displayedLen)
        : fullText.length;
    let bodyText = stripInlineAskUserXmlForDisplay(fullText.slice(0, shownTextLen), true);
    if (m.askUser && (bodyText.trim().startsWith("[ASK_USER]") || bodyText.trim() === String(m.askUser.question || "").trim())) {
      bodyText = "";
    }
    const bubbleWrap = $("liveSpeechBubble");
    if (bubbleWrap) bubbleWrap.classList.toggle("live-slot-hidden", !bodyText);
    const mdEl = $("liveAssistantBody");
    const stableEl = $("liveAssistantStable");
    const tailEl = $("liveAssistantTail");
    if (mdEl) {
      mdEl.classList.toggle("live-slot-hidden", !bodyText);
      if (m._renderedBodyText !== bodyText) {
        if (stableEl && tailEl) {
          const split = splitStableMarkdownPrefix(bodyText);
          if (m._renderedStablePrefix !== split.stable) {
            if (
              m._renderedStablePrefix &&
              split.stable.startsWith(m._renderedStablePrefix) &&
              typeof document.createElement === "function"
            ) {
              const addedMd = split.stable.slice(m._renderedStablePrefix.length);
              if (addedMd.trim()) {
                const seg = document.createElement("div");
                seg.className = "stream-stable-seg";
                seg.innerHTML = F.renderRichMarkdown(addedMd);
                bindMarkdownHandlers(seg);
                stableEl.appendChild(seg);
              }
            } else {
              stableEl.innerHTML = split.stable ? F.renderRichMarkdown(split.stable) : "";
              bindMarkdownHandlers(stableEl);
            }
            m._renderedStablePrefix = split.stable;
          }
          tailEl.innerHTML = split.tail ? F.renderRichMarkdown(split.tail) : "";
          bindMarkdownHandlers(tailEl);
        } else {
          mdEl.innerHTML = bodyText ? F.renderRichMarkdown(bodyText) : "";
          bindMarkdownHandlers(mdEl);
        }
        m._renderedBodyText = bodyText;
      }
    }

    // 7. Update inline media gallery ONLY when media count changes
    const mediaList = m.media || [];
    const mediaEl = $("liveMediaGallery");
    if (mediaEl) {
      mediaEl.classList.toggle("live-slot-hidden", mediaList.length === 0);
      if (m._renderedMediaCount !== mediaList.length) {
        mediaEl.innerHTML = renderMediaGalleryHtml(mediaList);
        bindMediaAndWidgetHandlers(mediaEl);
        m._renderedMediaCount = mediaList.length;
      }
    }

    // 8. Update inline Generative UI widgets ONLY when widget count changes
    const widgets = m.widgets || [];
    const widgetEl = $("liveWidgetsHost");
    if (widgetEl) {
      widgetEl.classList.toggle("live-slot-hidden", widgets.length === 0);
      if (m._renderedWidgetCount !== widgets.length) {
        widgetEl.innerHTML = renderWidgetsHtml(widgets);
        bindMediaAndWidgetHandlers(widgetEl);
        m._renderedWidgetCount = widgets.length;
      }
    }

    updateScrollBottomBtn();
  }

  function renderAskCardHtml(m, idx) {
    if (!m || !m.askUser) return "";
    if (m.askUser.resolved) {
      const tag = m.askUser.dismissed ? "Skipped" : "Answered";
      const detail = m.askUser.answerLabel ? ` · ${m.askUser.answerLabel}` : "";
      return `<div class="ask-resolved-receipt" data-ask-resolved="${idx}">
        <span class="ask-resolved-tag">${tag}</span>
        <span>${esc(m.askUser.question || "")}${esc(detail)}</span>
      </div>`;
    }
    const opts = m.askUser.options || [];
    if (m.askUser.multi_select) {
      return `<div class="ask-card" data-ask-idx="${idx}">
        <div class="ask-head">
          <div class="ask-question">${esc(m.askUser.question)}</div>
          <button type="button" class="ask-dismiss-x" data-ask-idx="${idx}" title="Skip / Dismiss (Esc)" aria-label="Skip">${ICONS.close}</button>
        </div>
        <div class="ask-check-list">${opts
          .map((opt) => `<label class="ask-check-item"><input type="checkbox" class="ask-chk" value="${esc(opt)}"/> <span>${esc(opt)}</span></label>`)
          .join("")}</div>
        <div class="ask-other-row">
          <input type="text" class="ask-other-in" placeholder="Other... (Enter to submit)" />
          <button type="button" class="btn primary sm ask-submit-multi">Submit</button>
          <button type="button" class="ask-skip-btn" data-ask-idx="${idx}" title="Decline answering">Skip</button>
        </div>
      </div>`;
    }
    return `<div class="ask-card" data-ask-idx="${idx}">
      <div class="ask-head">
        <div class="ask-question">${esc(m.askUser.question)}</div>
        <button type="button" class="ask-dismiss-x" data-ask-idx="${idx}" title="Skip / Dismiss (Esc)" aria-label="Skip">${ICONS.close}</button>
      </div>
      <div class="ask-options">${opts
        .map(
          (opt, oi) =>
            `<button type="button" class="ask-opt-row ask-opt" data-ask-idx="${idx}" data-opt="${esc(opt)}"><span class="ask-opt-num">${oi + 1}</span><span>${esc(opt)}</span></button>`
        )
        .join("")}</div>
      <div class="ask-other-row">
        <input type="text" class="ask-other-in" placeholder="Or type a custom reply... (Enter)" />
        <button type="button" class="btn sm ask-submit-other">Reply</button>
        <button type="button" class="ask-skip-btn" data-ask-idx="${idx}" title="Decline answering">Skip</button>
      </div>
    </div>`;
  }

  function parseInlineAskUserXml(rawText) {
    const s = String(rawText || "");
    const low = s.toLowerCase();
    const start = low.indexOf("<ask_user");
    if (start < 0) return null;
    const chAfter = low.charAt(start + 9);
    if (chAfter && !/[\s>]/.test(chAfter)) return null;
    const openEnd = low.indexOf(">", start + 9);
    if (openEnd < 0) return { incomplete: true, cleaned: s.slice(0, start).trimEnd() };
    const closeIdx = low.indexOf("</ask_user>", openEnd + 1);
    if (closeIdx < 0) return { incomplete: true, cleaned: s.slice(0, start).trimEnd() };
    const openTag = s.slice(start, openEnd + 1);
    const inner = s.slice(openEnd + 1, closeIdx).trim();
    const before = s.slice(0, start).trimEnd();
    const after = s.slice(closeIdx + 11).trimStart();
    const cleaned = [before, after].filter(Boolean).join("\n\n");
    let question = "";
    let options = [];
    let multiSelect = /multi_select\s*=\s*["']true["']/i.test(openTag);
    if (inner.startsWith("{")) {
      try {
        const obj = JSON.parse(inner);
        if (obj && typeof obj.question === "string") question = obj.question.trim();
        if (obj && Array.isArray(obj.options)) options = obj.options.map((x) => String(x || "").trim()).filter(Boolean);
        if (obj && typeof obj.multi_select === "boolean") multiSelect = obj.multi_select;
      } catch {}
    }
    if (!question) {
      const qm = inner.match(/<question[^>]*>([\s\S]*?)<\/question>/i);
      if (qm) question = qm[1].trim();
    }
    if (!options.length) {
      const reOpt = /<option[^>]*>([\s\S]*?)<\/option>/gi;
      let om;
      while ((om = reOpt.exec(inner)) !== null) {
        const val = String(om[1] || "").trim();
        if (val) options.push(val);
      }
    }
    if (/<multi_select[^>]*>\s*true\s*<\/multi_select>/i.test(inner)) multiSelect = true;
    return { incomplete: false, cleaned, question, options, multiSelect };
  }

  function stripInlineAskUserXmlForDisplay(rawText, hideIncomplete) {
    const parsed = parseInlineAskUserXml(rawText);
    if (!parsed) return String(rawText || "");
    if (parsed.incomplete) return hideIncomplete ? parsed.cleaned : String(rawText || "");
    return parsed.cleaned;
  }

  function bindChatTurnHandlers(scopeEl) {
    if (!scopeEl) return;
    bindMarkdownHandlers(scopeEl);
    bindMediaAndWidgetHandlers(scopeEl);
    bindActionRowHandlers(scopeEl);
    const liveGroup = scopeEl.id === "liveActivityGroup" ? scopeEl : (scopeEl.querySelector ? scopeEl.querySelector("#liveActivityGroup") : $("liveActivityGroup"));
    if (liveGroup && state.currentAssistant && !liveGroup._reefToggleBound) {
      liveGroup._reefToggleBound = true;
      liveGroup.addEventListener("toggle", () => {
        if (state.currentAssistant && !state.currentAssistant._autoToggling) {
          state.currentAssistant.userToggledOpen = !!liveGroup.open;
        }
      });
    }
    scopeEl.querySelectorAll(".edit-user-btn").forEach((b) =>
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        if (state.busy) return;
        state.editingUserIdx = Number(b.dataset.idx);
        renderChat();
        const ta = $("userEditTa");
        if (ta && ta.focus) ta.focus();
      })
    );
    scopeEl.querySelectorAll(".user-edit-cancel").forEach((b) =>
      b.addEventListener("click", () => {
        state.editingUserIdx = -1;
        renderChat();
      })
    );
    const submitEditedUserTurn = (idx, uturn) => {
      const ta = $("userEditTa");
      const nextPrompt = ta ? ta.value.trim() : "";
      if (!nextPrompt) return;
      const revChk = scopeEl.querySelector ? scopeEl.querySelector(".user-edit-revert-chk") : null;
      let revertBackupIds = [];
      if (revChk && revChk.checked && revChk.dataset.backups) {
        try { revertBackupIds = JSON.parse(revChk.dataset.backups); } catch {}
      }
      state.editingUserIdx = -1;
      state.messages = state.messages.slice(0, idx);
      renderChat();
      vscode.postMessage({
        type: "rewindSession",
        sessionId: state.sessionId,
        userTurnIndex: uturn,
        revertBackupIds,
        resendPrompt: nextPrompt,
      });
    };
    scopeEl.querySelectorAll(".user-edit-save").forEach((b) =>
      b.addEventListener("click", () => submitEditedUserTurn(Number(b.dataset.idx), Number(b.dataset.uturn)))
    );
    const editTa = scopeEl.querySelector ? scopeEl.querySelector("#userEditTa") : $("userEditTa");
    if (editTa) {
      editTa.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          state.editingUserIdx = -1;
          renderChat();
        } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          const saveBtn = scopeEl.querySelector ? scopeEl.querySelector(".user-edit-save") : null;
          if (saveBtn) submitEditedUserTurn(Number(saveBtn.dataset.idx), Number(saveBtn.dataset.uturn));
        }
      });
    }
    scopeEl.querySelectorAll(".copy-msg-btn").forEach((b) =>
      b.addEventListener("click", () => {
        const msg = state.messages[Number(b.dataset.idx)];
        if (msg) {
          const copyContent =
            msg.text ||
            (Array.isArray(msg.segments)
              ? msg.segments.filter((s) => s && s.kind === "speech" && s.text).map((s) => s.text).join("\n\n")
              : "");
          vscode.postMessage({ type: "copyText", text: copyContent });
          b.innerHTML = ICONS.check;
          setTimeout(() => { b.innerHTML = ICONS.copy; }, 1100);
        }
      })
    );
    scopeEl.querySelectorAll(".retry-msg-btn").forEach((b) =>
      b.addEventListener("click", () => {
        if (state.busy) return;
        const idx = Number(b.dataset.idx);
        for (let j = idx - 1; j >= 0; j--) {
          if (state.messages[j] && state.messages[j].role === "user") {
            const uMsg = state.messages[j];
            let myUserTurnIdx = 0;
            for (let k = 0; k < j; k++) {
              if (state.messages[k] && state.messages[k].role === "user") myUserTurnIdx++;
            }
            const promptText = String(uMsg.promptText || uMsg.text || "");
            const files = Array.isArray(uMsg.files) ? uMsg.files.slice() : [];
            const images = Array.isArray(uMsg.images) ? uMsg.images.slice() : [];
            const resendPayload = {
              text: promptText,
              files,
              images,
              readFiles: files.map((f) => f && f.relPath).filter(Boolean),
            };
            state.messages = state.messages.slice(0, j);
            state.editingUserIdx = -1;
            renderChat();
            vscode.postMessage({
              type: "rewindSession",
              sessionId: state.sessionId,
              userTurnIndex: myUserTurnIdx,
              revertBackupIds: [],
              resendPrompt: promptText,
              resendPayload,
            });
            break;
          }
        }
      })
    );
    const submitSingleOther = (card) => {
      if (!card) return;
      const inp = card.querySelector(".ask-other-in");
      const val = inp ? inp.value.trim() : "";
      if (!val) return;
      resolveAllAskCards(false, val.slice(0, 60));
      sendPrompt(val);
    };
    const submitMultiCard = (card) => {
      if (!card) return;
      const checked = Array.from(card.querySelectorAll(".ask-chk:checked")).map((c) => c.value);
      const inp = card.querySelector(".ask-other-in");
      const other = inp ? inp.value.trim() : "";
      if (other) checked.push(other);
      if (!checked.length) return;
      const joined = checked.join(", ");
      resolveAllAskCards(false, joined.slice(0, 60));
      sendPrompt("Selected options: " + joined);
    };
    const dismissAskCard = () => {
      if (resolveAllAskCards(true, "")) {
        renderChat();
      }
    };
    scopeEl.querySelectorAll(".ask-opt").forEach((b) =>
      b.addEventListener("click", () => {
        const chosen = String(b.dataset.opt || "").trim();
        if (!chosen) return;
        resolveAllAskCards(false, chosen.slice(0, 60));
        sendPrompt(chosen);
      })
    );
    scopeEl.querySelectorAll(".ask-submit-other").forEach((b) =>
      b.addEventListener("click", () => submitSingleOther(b.closest(".ask-card")))
    );
    scopeEl.querySelectorAll(".ask-submit-multi").forEach((b) =>
      b.addEventListener("click", () => submitMultiCard(b.closest(".ask-card")))
    );
    scopeEl.querySelectorAll(".ask-skip-btn, .ask-dismiss-x").forEach((b) =>
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        dismissAskCard();
      })
    );
    scopeEl.querySelectorAll(".ask-other-in").forEach((inp) =>
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          const card = inp.closest(".ask-card");
          if (card && card.querySelector(".ask-submit-multi")) {
            submitMultiCard(card);
          } else {
            submitSingleOther(card);
          }
        } else if (e.key === "Escape") {
          e.preventDefault();
          dismissAskCard();
        }
      })
    );
    scopeEl.querySelectorAll(".open-art").forEach((b) =>
      b.addEventListener("click", () =>
        vscode.postMessage({
          type: "openArtifact",
          path: b.dataset.path,
          title: b.dataset.title,
          requestApproval: b.dataset.approval === "true",
        })
      )
    );
    scopeEl.querySelectorAll(".approve-art").forEach((b) =>
      b.addEventListener("click", () =>
        sendPrompt(`Approved plan '${b.dataset.title}'. Proceed with execution now.`)
      )
    );
    scopeEl.querySelectorAll(".undo-turn").forEach((b) =>
      b.addEventListener("click", () => vscode.postMessage({ type: "rollback", backupId: b.dataset.bid }))
    );
    scopeEl.querySelectorAll(".turn-user-imgs img").forEach((im) =>
      im.addEventListener("click", () => openLightbox(im.src, "Attached Image"))
    );
    scopeEl.querySelectorAll(".turn-user-file-chip").forEach((btn) =>
      btn.addEventListener("click", () => {
        if (btn.dataset.openFile) vscode.postMessage({ type: "openFile", path: btn.dataset.openFile });
      })
    );
    scopeEl.querySelectorAll(".open-diff").forEach((b) =>
      b.addEventListener("click", () => {
        const msg = state.messages[Number(b.dataset.idx)];
        if (msg && msg.backupIds) vscode.postMessage({ type: "openDiff", backupIds: msg.backupIds });
      })
    );
  }

  function renderChat(opts) {
    const pane = $("pane-chat");
    const scrollToBottom = !!(opts && opts.scrollToBottom);
    const prevScrollTop = pane
      ? pane.clientHeight > 0
        ? pane.scrollTop
        : state.lastKnownScrollTop || 0
      : 0;
    if (!state.messages.length && !state.currentAssistant) {
      state.lastKnownScrollTop = 0;
      const theme = B.resolveTheme(state.themeId, state.customAccent, state.customBg, state.uiStyle);
      const mascotOn = state.mascotConfig.mascot_enabled !== false;
      const stagePx = resolveMascotPx(state.mascotConfig.mascot_scale) + 6;
      if (mascotOn) {
        pane.innerHTML = `
          <div class="empty-state empty-state-reefy">
            <div class="reef-companion-stage-slot empty-reefy-home" id="reefCompanionStageSlot" data-companion-slot="stage" data-companion-mounted="false" style="width:${stagePx}px;height:${stagePx}px;" aria-hidden="true"></div>
            <div class="empty-brand">Reefy</div>
          </div>`;
      } else {
        pane.innerHTML = `
          <div class="empty-state">
            <div class="reef-companion-stage-slot" id="reefCompanionStageSlot" data-companion-slot="stage" data-companion-mounted="false" aria-hidden="true"></div>
            <div class="empty-logo">${B.buildAppIconSvg(theme, 52)}</div>
            <div class="empty-brand">${esc(B.BRAND.short)}</div>
          </div>`;
      }
      refreshCompanionSlotAttributes();
      syncFallbackCompanion();
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => postChatEmptyStageAnchor(true));
        if (typeof setTimeout === "function") {
          setTimeout(() => {
            if (!state.messages.length && !state.currentAssistant) postChatEmptyStageAnchor(true);
          }, 260);
        }
      } else {
        postChatEmptyStageAnchor(true);
      }
      updateScrollBottomBtn();
      return;
    }
    if (companionStore.lastPostedEmpty !== false) {
      postChatEmptyStageAnchor(true);
    }
    if (companionStore.fallbackHostId === "reefCompanionStageSlot") {
      syncFallbackCompanion();
    }

    const all = [...state.messages];
    if (state.currentAssistant) all.push(state.currentAssistant);

    let userTurnCounter = 0;
    const htmlParts = new Array(all.length);
    const slotKeys = new Array(all.length);
    const olderCutoff = Math.max(0, all.length - 6);
    for (let idx = 0; idx < all.length; idx++) {
      const m = all[idx];
      const isOlder = idx < olderCutoff && !m.streaming;
      if (m.role === "user") {
        const myUserTurnIdx = userTurnCounter++;
        const isEditing = state.editingUserIdx === idx && !state.busy;
        const cacheKey = `u|${idx}|${myUserTurnIdx}|${isEditing ? 1 : 0}|${state.busy ? 1 : 0}|${isOlder ? 1 : 0}|${(m.text || "").length}|${(m.files || []).length}|${(m.images || []).length}`;
        slotKeys[idx] = cacheKey;
        if (!isEditing && m._cachedKey === cacheKey && m._cachedHtml) {
          htmlParts[idx] = m._cachedHtml;
          continue;
        }
        const imgsHtml = (m.images || []).length
          ? `<div class="turn-user-imgs">${m.images
              .map((im) => `<img src="data:${esc(im.media_type)};base64,${im.base64_data}" alt="attachment"/>`)
              .join("")}</div>`
          : "";
        const filesHtml = (m.files || []).length
          ? `<div class="turn-user-files">${m.files
              .map((f) => {
                const meta = fileFormatMeta(f.name || f.relPath || "");
                const infoParts = [meta.tag];
                if (f.sizeBytes) infoParts.push(fmtBytes(f.sizeBytes));
                if (f.lineCount) infoParts.push(`${f.lineCount}L`);
                return `<button type="button" class="turn-user-file-chip" data-open-file="${esc(f.relPath || f.name)}" title="${esc(f.relPath || f.name)}">
                  <span class="attach-file-ic">${meta.svg}</span>
                  <span class="turn-user-file-name">${esc(f.name)}</span>
                  <span class="turn-user-file-meta">${esc(infoParts.join(" · "))}</span>
                </button>`;
              })
              .join("")}</div>`
          : "";
        if (isEditing) {
          const laterBackups = [];
          for (let j = idx + 1; j < state.messages.length; j++) {
            const lm = state.messages[j];
            if (lm && lm.backupId && !laterBackups.includes(lm.backupId)) laterBackups.push(lm.backupId);
            if (lm && Array.isArray(lm.backupIds)) {
              for (const b of lm.backupIds) {
                if (b && !laterBackups.includes(b)) laterBackups.push(b);
              }
            }
          }
          const revHtml = laterBackups.length
            ? `<label class="user-edit-revert-lbl"><input type="checkbox" class="user-edit-revert-chk" data-backups="${esc(JSON.stringify(laterBackups))}" /><span>Also revert files changed after this turn (${laterBackups.length})</span></label>`
            : `<span style="font-size:11px;color:var(--muted)">Ctrl+Enter to resend · Esc to cancel</span>`;
          htmlParts[idx] = `<div class="turn-user editing-user" data-msg-idx="${idx}" data-uturn="${myUserTurnIdx}">
            ${imgsHtml}${filesHtml}
            <div class="user-edit-box">
              <textarea class="user-edit-ta" id="userEditTa">${esc(m.promptText || m.text || "")}</textarea>
              <div class="user-edit-foot">
                ${revHtml}
                <div style="display:flex;gap:6px">
                  <button type="button" class="btn sm user-edit-cancel">Cancel</button>
                  <button type="button" class="btn primary sm user-edit-save" data-idx="${idx}" data-uturn="${myUserTurnIdx}">Save &amp; Resend</button>
                </div>
              </div>
            </div>
          </div>`;
          continue;
        }
        const textHtml = m.text ? `<div class="md-body">${F.renderRichMarkdown(m.text)}</div>` : "";
        const editBtnHtml = !state.busy
          ? `<div class="turn-user-actions"><button type="button" class="icon-btn sm edit-user-btn" data-idx="${idx}" data-uturn="${myUserTurnIdx}" data-tip="Edit &amp; rewind from this message">${ICONS.edit}</button></div>`
          : "";
        const uCls = isOlder ? "turn-user older-turn" : "turn-user";
        const uHtml = `<div class="${uCls}" data-msg-idx="${idx}" data-uturn="${myUserTurnIdx}">${editBtnHtml}${imgsHtml}${filesHtml}${textHtml}</div>`;
        m._cachedKey = cacheKey;
        m._cachedHtml = uHtml;
        htmlParts[idx] = uHtml;
        continue;
      }

      // Defense-in-depth: normalize any fallback inline <ask_user> XML block into an interactive card
      if (!m.streaming) {
        const xmlAsk = parseInlineAskUserXml(m.text || "");
        if (xmlAsk && !xmlAsk.incomplete && xmlAsk.question) {
          if (!m.askUser) {
            m.askUser = {
              question: xmlAsk.question,
              options: xmlAsk.options || [],
              multi_select: !!xmlAsk.multiSelect,
              resolved: idx < all.length - 1,
              dismissed: false,
              answerLabel: "",
            };
          }
          m.text = xmlAsk.cleaned;
        }
        if (Array.isArray(m.segments)) {
          for (const seg of m.segments) {
            if (seg && seg.kind === "speech" && seg.text && seg.text.toLowerCase().includes("<ask_user")) {
              const sAsk = parseInlineAskUserXml(seg.text);
              if (sAsk && !sAsk.incomplete && sAsk.question) {
                if (!m.askUser) {
                  m.askUser = {
                    question: sAsk.question,
                    options: sAsk.options || [],
                    multi_select: !!sAsk.multiSelect,
                    resolved: idx < all.length - 1,
                    dismissed: false,
                    answerLabel: "",
                  };
                }
                seg.text = sAsk.cleaned;
              }
            }
          }
        }
      }

      if (!m.streaming) {
        const askSig = m.askUser ? `${m.askUser.resolved ? 1 : 0}:${m.askUser.dismissed ? 1 : 0}:${m.askUser.answerLabel || ""}` : "0";
        const aCacheKey = `a|${idx}|${isOlder ? 1 : 0}|${(m.text || "").length}|${(m.segments || []).length}|${(m.tools || []).length}|${askSig}|${m.errorNotice ? 1 : 0}|${(m.artifacts || []).length}|${(m.media || []).length}|${(m.widgets || []).length}`;
        slotKeys[idx] = aCacheKey;
        if (m._cachedKey === aCacheKey && m._cachedHtml) {
          htmlParts[idx] = m._cachedHtml;
          continue;
        }
      } else {
        slotKeys[idx] = `live|${idx}`;
      }

      const askHtml = renderAskCardHtml(m, idx);
      let bodyText = stripInlineAskUserXmlForDisplay(String(m.text || ""), m.streaming);
      if (m.askUser && (bodyText.trim().startsWith("[ASK_USER]") || bodyText.trim() === String(m.askUser.question || "").trim())) {
        bodyText = "";
      }

      const artHtml = (m.artifacts || [])
        .map(
          (a) => `<div class="artifact-card">
            <div><strong>${esc(a.title || a.name)}</strong> <span class="badge">${esc(a.path)}</span></div>
            <div style="margin-top:6px;display:flex;gap:6px">
              <button class="btn primary sm open-art" data-path="${esc(a.path)}" data-title="${esc(a.title || a.name)}" data-approval="${a.request_approval ? "true" : "false"}">Preview</button>
              ${a.request_approval ? `<button class="btn ok sm approve-art" data-title="${esc(a.title)}">Approve</button>` : ""}
            </div>
          </div>`
        )
        .join("");

      const errHtml = m.errorNotice
        ? `<div class="ag-error-notice">${esc(m.errorNotice)}</div>`
        : "";

      const shortMod = (m.model || "").split("/").pop() || "";
      const footerMetaTip = `${shortMod}${m.effort ? " · " + effortLabel(m.effort) : ""}${m.cachePct ? " · Prompt cache " + m.cachePct + "%" : ""}${m.costUsd ? " · " + fmtCost(m.costUsd) : ""}`;
      const footerHtml = !m.streaming
        ? `<div class="turn-footer">
            <div class="turn-actions">
              <button class="icon-btn sm copy-msg-btn" data-idx="${idx}" data-tip="Copy Markdown">${ICONS.copy}</button>
              <button class="icon-btn sm retry-msg-btn" data-idx="${idx}" data-tip="Retry">${ICONS.retry}</button>
              ${(m.appliedFiles || []).length ? `<button class="icon-btn sm open-diff" data-idx="${idx}" data-tip="View Diff (${m.appliedFiles.length})">${ICONS.diff}</button>` : ""}
              ${m.backupId ? `<button class="icon-btn danger sm undo-turn" data-bid="${esc(m.backupId)}" data-tip="Undo Turn">${ICONS.undo}</button>` : ""}
            </div>
            <span data-tip="${esc(footerMetaTip)}">${esc(shortMod)}${m.effort ? ` · ${esc(effortLabel(m.effort))}` : ""} · ${fmtTokens(m.tokens || 0)}${m.costUsd ? ` · ${fmtCost(m.costUsd)}` : ""}</span>
          </div>`
        : "";

      const mediaHtml = renderMediaGalleryHtml(m.media || []);
      const widgetsHtml = renderWidgetsHtml(m.widgets || []);

      if (m.streaming) {
        const segs = ensureSegments(m);
        const activeWg = segs.length && segs[segs.length - 1].kind === "work_group" ? segs[segs.length - 1] : null;
        const committedSegs = activeWg ? segs.slice(0, -1) : segs;
        const committedHtml = renderCommittedSegmentsHtml(committedSegs);
        const actHtml = renderActivityGroup(m);
        const shownLen =
          typeof requestAnimationFrame === "function" && m.displayedLen !== undefined
            ? Math.min(bodyText.length, m.displayedLen)
            : bodyText.length;
        const visBody = bodyText.slice(0, shownLen);
        const split = splitStableMarkdownPrefix(visBody);
        const activeWgItems = activeWg && Array.isArray(activeWg.items) ? activeWg.items : [];
        const hasLiveThoughtTail = activeWgItems.length && activeWgItems[activeWgItems.length - 1].kind === "thought" && activeWgItems[activeWgItems.length - 1].streaming;
        m._renderedCommittedCount = committedSegs.length;
        m._renderedToolSig = (hasLiveThoughtTail ? activeWgItems.length - 1 : activeWgItems.length) + ":" + (m.tools || []).length;
        m._renderedBodyText = visBody;
        m._renderedStablePrefix = split.stable;
        m._renderedMediaCount = (m.media || []).length;
        m._renderedWidgetCount = (m.widgets || []).length;
        htmlParts[idx] = `<div class="turn-assistant streaming-turn" id="liveAssistantTurn">
          <div class="reef-companion-inline-slot" id="reefCompanionInlineSlot" data-companion-slot="inline" data-companion-mounted="false" aria-hidden="true"></div>
          <div class="ag-segments-host${committedSegs.length ? "" : " live-slot-hidden"}" id="liveCommittedSegments">${committedHtml}</div>
          ${actHtml}
          <div class="ai-speech-bubble${visBody ? "" : " live-slot-hidden"}" id="liveSpeechBubble"><div class="md-body${visBody ? "" : " live-slot-hidden"}" id="liveAssistantBody"><div id="liveAssistantStable">${split.stable ? F.renderRichMarkdown(split.stable) : ""}</div><div class="stream-tail-block" id="liveAssistantTail">${split.tail ? F.renderRichMarkdown(split.tail) : ""}</div></div></div>
          <div id="liveMediaGallery" class="${(m.media || []).length ? "" : "live-slot-hidden"}">${mediaHtml}</div>
          <div id="liveWidgetsHost" class="${(m.widgets || []).length ? "" : "live-slot-hidden"}">${widgetsHtml}</div>
          ${askHtml}${artHtml}${errHtml}${footerHtml}
        </div>`;
        continue;
      }

      const hasSegs = Array.isArray(m.segments) && m.segments.length > 0;
      let timelineHtml = "";
      if (hasSegs) {
        timelineHtml = `<div class="ag-segments-host">${renderCommittedSegmentsHtml(m.segments)}</div>`;
      } else {
        const actHtml = renderActivityGroup(m);
        const bubbleHtml = bodyText
          ? `<div class="ai-speech-bubble"><div class="md-body">${F.renderRichMarkdown(bodyText)}</div></div>`
          : "";
        timelineHtml = `${actHtml}${bubbleHtml}`;
      }

      const aCls = isOlder ? "turn-assistant older-turn" : "turn-assistant";
      const aHtml = `<div class="${aCls}">
          ${timelineHtml}
          ${mediaHtml}${widgetsHtml}${askHtml}${artHtml}${errHtml}${footerHtml}
        </div>`;
      const askSigEnd = m.askUser ? `${m.askUser.resolved ? 1 : 0}:${m.askUser.dismissed ? 1 : 0}:${m.askUser.answerLabel || ""}` : "0";
      m._cachedKey = `a|${idx}|${isOlder ? 1 : 0}|${(m.text || "").length}|${(m.segments || []).length}|${(m.tools || []).length}|${askSigEnd}|${m.errorNotice ? 1 : 0}|${(m.artifacts || []).length}|${(m.media || []).length}|${(m.widgets || []).length}`;
      m._cachedHtml = aHtml;
      htmlParts[idx] = aHtml;
    }

    // Incremental DOM reconciliation in real Chromium: NEVER destroy unchanged earlier turns!
    // Prevents Blink content-visibility intrinsic-height collapse & chat jumping back to scrollTop=0.
    const canReconcile =
      typeof document !== "undefined" &&
      typeof document.createElement === "function" &&
      pane &&
      pane.children &&
      typeof pane.appendChild === "function" &&
      typeof pane.removeChild === "function";

    if (canReconcile) {
      const hasNonSlotChild =
        pane.children.length > 0 &&
        (!pane.children[0].classList || !pane.children[0].classList.contains("chat-turn-slot"));
      if (hasNonSlotChild) {
        pane.innerHTML = "";
      }
      for (let idx = 0; idx < all.length; idx++) {
        const key = slotKeys[idx];
        const isLive = !!all[idx].streaming;
        let slotEl = pane.children[idx];
        if (slotEl && slotEl.dataset && slotEl.dataset.slotKey === key && !isLive) {
          continue;
        }
        if (!slotEl) {
          slotEl = document.createElement("div");
          slotEl.className = "chat-turn-slot";
          pane.appendChild(slotEl);
        }
        slotEl.dataset.slotKey = key;
        slotEl.innerHTML = htmlParts[idx];
        bindChatTurnHandlers(slotEl);
      }
      while (pane.children.length > all.length) {
        pane.removeChild(pane.lastElementChild);
      }
    } else {
      pane.innerHTML = htmlParts.join("");
      bindChatTurnHandlers(pane);
    }

    refreshCompanionSlotAttributes();
    if (scrollToBottom) {
      pane.scrollTop = pane.scrollHeight;
      if (pane.clientHeight > 0) state.lastKnownScrollTop = pane.scrollTop;
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (pane.clientHeight > 0) {
            pane.scrollTop = pane.scrollHeight;
            state.lastKnownScrollTop = pane.scrollTop;
            updateScrollBottomBtn();
          }
        });
      }
    } else {
      if (pane.scrollTop !== prevScrollTop) {
        pane.scrollTop = prevScrollTop;
      }
      if (pane.clientHeight > 0 && prevScrollTop > 40 && typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (pane.clientHeight > 0 && pane.scrollTop < 10 && prevScrollTop > 40) {
            pane.scrollTop = prevScrollTop;
          }
          if (pane.clientHeight > 0) state.lastKnownScrollTop = pane.scrollTop;
          updateScrollBottomBtn();
        });
      }
    }
    updateScrollBottomBtn();
  }

  function renderAttachments() {
    const host = $("attachChips");
    if (!host) return;
    host.innerHTML = state.attachments
      .map((a, i) => {
        if (a.isImage && a.base64) {
          const src = `data:${esc(a.mediaType || "image/png")};base64,${a.base64}`;
          return `<div class="attach-img-card" title="${esc(a.name)} (click to zoom)">
            <img class="attach-img-thumb" data-img-idx="${i}" src="${src}" alt="${esc(a.name)}" />
            <button type="button" class="attach-rm-badge" data-rm="${i}" title="Remove">×</button>
          </div>`;
        }
        const meta = fileFormatMeta(a.name || a.relPath || "");
        const details = [meta.tag];
        if (a.sizeBytes) details.push(fmtBytes(a.sizeBytes));
        if (a.lineCount) details.push(`${a.lineCount}L`);
        return `<div class="attach-file-card" data-open-idx="${i}" title="${esc(a.relPath || a.name)} (click to open)">
          <span class="attach-file-ic">${meta.svg}</span>
          <span class="attach-file-meta">
            <span class="attach-file-name">${esc(a.name)}</span>
            <span class="attach-file-ext">${esc(details.join(" · "))}</span>
          </span>
          <button type="button" class="attach-file-rm" data-rm="${i}" title="Remove">×</button>
        </div>`;
      })
      .join("");
    host.querySelectorAll("[data-rm]").forEach((b) =>
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        state.attachments.splice(Number(b.dataset.rm), 1);
        renderAttachments();
      })
    );
    host.querySelectorAll(".attach-file-card").forEach((card) =>
      card.addEventListener("click", () => {
        const a = state.attachments[Number(card.dataset.openIdx)];
        if (a && a.relPath) vscode.postMessage({ type: "openFile", path: a.relPath });
      })
    );
    host.querySelectorAll(".attach-img-thumb").forEach((im) =>
      im.addEventListener("click", () => {
        const a = state.attachments[Number(im.dataset.imgIdx)];
        if (a && a.base64) openLightbox(`data:${a.mediaType || "image/png"};base64,${a.base64}`, a.name);
      })
    );
  }

  const SPECIAL_MENTIONS = [
    { id: "git", cmd: "@git", tag: "ctx", desc: "Attach current git status & diff" },
    { id: "problems", cmd: "@problems", tag: "ctx", desc: "Attach workspace diagnostics & errors" },
    { id: "folder:", cmd: "@folder:", tag: "dir", desc: "Attach a workspace folder tree" },
    { id: "symbol:", cmd: "@symbol:", tag: "sym", desc: "Jump to & attach a function/struct (0-token)" },
  ];

  function renderMentionPopup() {
    const menu = $("mentionMenu");
    if (!menu) return;
    if (!state.mentionActive) {
      menu.classList.remove("show");
      return;
    }
    const mode = state.mentionMode || "all";
    const qLow = String(state.mentionQuery || "").toLowerCase();
    const rows = [];

    if (mode === "folder") {
      (state.mentionFolders || []).slice(0, 14).forEach((dir) => {
        rows.push(
          `<div class="popup-item mention-item" data-kind="folder" data-val="${esc(dir)}"><span class="popup-cmd">@folder:${esc(dir)}</span><span class="mention-special-tag">dir</span><span class="popup-desc">tree</span></div>`
        );
      });
    } else if (mode === "symbol") {
      (state.mentionSymbols || []).slice(0, 14).forEach((sym) => {
        const lbl = `${sym.name} (${sym.path}:${sym.line || 1})`;
        rows.push(
          `<div class="popup-item mention-item" data-kind="symbol" data-val="${esc(sym.path)}" data-sym="${esc(sym.name)}" data-line="${esc(sym.line || 1)}"><span class="popup-cmd">${esc(sym.name)}</span><span class="mention-special-tag">${esc(sym.kind || "sym")}</span><span class="popup-desc">${esc(sym.path)}:${esc(sym.line || 1)}</span></div>`
        );
      });
    } else {
      SPECIAL_MENTIONS.filter((sp) => !qLow || sp.id.startsWith(qLow) || sp.cmd.toLowerCase().includes(qLow)).forEach((sp) => {
        rows.push(
          `<div class="popup-item mention-item" data-kind="special" data-val="${esc(sp.id)}"><span class="popup-cmd">${esc(sp.cmd)}</span><span class="mention-special-tag">${esc(sp.tag)}</span><span class="popup-desc">${esc(sp.desc)}</span></div>`
        );
      });
      (state.mentionFiles || []).slice(0, 12).forEach((f) => {
        rows.push(
          `<div class="popup-item mention-item" data-kind="file" data-val="${esc(f)}"><span class="popup-cmd">@${esc(f)}</span><span class="popup-desc">attach</span></div>`
        );
      });
    }

    if (!rows.length) {
      menu.classList.remove("show");
      return;
    }
    menu.innerHTML = rows.join("");
    menu.querySelectorAll(".mention-item").forEach((it) => {
      it.addEventListener("click", () => {
        const kind = it.dataset.kind;
        const val = it.dataset.val || "";
        const v = $("promptInput").value;
        if (kind === "special") {
          if (val === "folder:" || val === "symbol:") {
            $("promptInput").value = v.replace(/@([^\s@]*)$/, `@${val}`);
            state.mentionMode = val === "folder:" ? "folder" : "symbol";
            state.mentionQuery = "";
            vscode.postMessage({
              type: "queryWorkspaceFiles",
              kind: val === "folder:" ? "folders" : "symbols",
              query: "",
            });
            $("promptInput").focus();
            return;
          }
          $("promptInput").value = v.replace(/@([^\s@]*)$/, `@${val} `);
          vscode.postMessage({ type: "resolveSpecialMention", kind: val });
        } else if (kind === "folder") {
          $("promptInput").value = v.replace(/@([^\s@]*)$/, `@folder:${val} `);
          vscode.postMessage({ type: "resolveSpecialMention", kind: "folder", target: val });
        } else if (kind === "symbol") {
          const symName = it.dataset.sym || "";
          const line = it.dataset.line || "1";
          $("promptInput").value = v.replace(/@([^\s@]*)$/, `@${val}#L${line} (${symName}) `);
          if (val && !state.attachments.some((a) => !a.isImage && a.relPath === val)) {
            state.attachments.push({ name: val.split("/").pop() || val, isImage: false, relPath: val });
            renderAttachments();
          }
        } else {
          $("promptInput").value = v.replace(/@([^\s@]*)$/, `@${val} `);
          if (val && !state.attachments.some((a) => !a.isImage && a.relPath === val)) {
            state.attachments.push({ name: val.split("/").pop() || val, isImage: false, relPath: val });
            renderAttachments();
          }
        }
        state.mentionActive = false;
        state.mentionMode = "all";
        menu.classList.remove("show");
        $("promptInput").focus();
      });
    });
    menu.classList.add("show");
  }

  function openThemeModal() {
    openSettingsTab("appearance");
  }

  function openKeyModal() {
    openSettingsTab("keys");
  }

  function cancelTransientRunUi() {
    const oldSid = state.sessionId;
    if (state.busy || state.currentAssistant) {
      recordWebviewDiag("cancel_transient_run", { sessionId: String(oldSid || "").slice(0, 16) });
      vscode.postMessage({ type: "cancelJob", sessionId: oldSid, force: true });
    }
    state.busy = false;
    state.stopping = false;
    state.currentAssistant = null;
    state.editingUserIdx = -1;
    if (state.streamRenderTimer) {
      clearTimeout(state.streamRenderTimer);
      state.streamRenderTimer = null;
    }
    if (state.revealRafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(state.revealRafId);
      state.revealRafId = null;
    }
    stopLiveTick();
    syncBusyButtons();
    setCompanionSemanticState("idle_stand", "", false);
  }

  function startNewChat(opts) {
    const prevSid = state.sessionId;
    if (state.busy || state.currentAssistant) {
      cancelTransientRunUi();
    }
    if (!(opts && opts.skipResetRpc)) {
      vscode.postMessage({ type: "resetSession", sessionId: prevSid });
    }
    state.sessionId = "sess_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 5);
    state.sessionTitle = "New conversation";
    state.sessionWorkspace = null;
    state.wsBannerDismissed = false;
    state.unreadWhileScrolled = false;
    state.messages = [];
    state.planSteps = [];
    state.filesChanged = [];
    state.fileDiffMap = {};
    state.backupIds = [];
    state.turnCheckpoints = [];
    state.lastPromptTokens = 0;
    state.queuedPrompts = [];
    state.lastKnownScrollTop = 0;
    renderQueueBar();
    renderWsContextBanner();
    setTab("chat");
    renderPlan();
    renderChat();
    renderHud();
  }

  function sendPrompt(rawArg, sendOpts) {
    const isQueuedObj = rawArg && typeof rawArg === "object" && !Array.isArray(rawArg);
    const rawTrim = isQueuedObj
      ? String(rawArg.text || "").trim()
      : (rawArg !== undefined ? String(rawArg) : $("promptInput").value).trim();
    const pendingAtts = !isQueuedObj ? state.attachments : [];
    if (!rawTrim && !pendingAtts.length && !(isQueuedObj && ((rawArg.images && rawArg.images.length) || (rawArg.files && rawArg.files.length)))) return;
    const defaultAttachPrompt =
      "Hãy kiểm tra và phân tích tệp đính kèm (trả lời cùng ngôn ngữ với người dùng / nội dung tệp).";
    const text = rawTrim || defaultAttachPrompt;
    if (state.busy) {
      const qImages = isQueuedObj
        ? rawArg.images || []
        : state.attachments.filter((a) => a.isImage).map((a) => ({ media_type: a.mediaType, base64_data: a.base64 }));
      const qFiles = isQueuedObj
        ? rawArg.files || []
        : state.attachments
            .filter((a) => !a.isImage)
            .map((a) => ({ name: a.name, relPath: a.relPath, ext: a.ext || "", sizeBytes: a.sizeBytes || 0, lineCount: a.lineCount || 0 }));
      const qItem = {
        id: "q_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6),
        text,
        images: qImages,
        files: qFiles,
        readFiles: qFiles.map((f) => f.relPath),
        sending: false,
      };
      $("promptInput").value = "";
      if (!isQueuedObj) {
        state.attachments = [];
        renderAttachments();
      }
      if (state.promptDeliveryMode === "direct") {
        qItem.sending = true;
        state.queuedPrompts.push(qItem);
        renderQueueBar();
        steerItemNow(qItem);
      } else {
        state.queuedPrompts.push(qItem);
        renderQueueBar();
      }
      return;
    }
    $("promptInput").value = "";
    autoResizePrompt();
    $("slashMenu").classList.remove("show");
    if ($("mentionMenu")) $("mentionMenu").classList.remove("show");
    state.mentionActive = false;
    state.modelPopoverOpen = false;
    if ($("modelPopover")) $("modelPopover").classList.remove("show");
    state.permPopoverOpen = false;
    if ($("permPopover")) $("permPopover").classList.remove("show");
    closeHistoryDrawer();

    if (text === "/compact") { vscode.postMessage({ type: "compactSession", sessionId: state.sessionId }); return; }
    if (text === "/bugreport") { copyUxDiagnosticsNow(); return; }
    if (text === "/clear") { startNewChat(); return; }
    if (text === "/theme") { openThemeModal(); return; }
    if (text === "/plan") { setMode("plan"); return; }
    if (text === "/research") { setMode("research"); return; }
    if (text === "/pc") { setMode("pc_ops"); return; }
    if (text === "/debug") { setMode("debug"); return; }
    if (text === "/recipe") { setTab("recipes"); return; }
    if (text === "/schedule") { setTab("tasks"); return; }
    if (text.startsWith("/effort ")) { setActiveModelAndEffort(state.activeModelId, text.slice(8).trim(), true); return; }
    if (text === "/undo") {
      if (state.backupIds.length) {
        vscode.postMessage({ type: "rollback", backupId: state.backupIds[state.backupIds.length - 1] });
      }
      return;
    }
    if (text.startsWith("/swarm ")) {
      const goal = text.slice(7).trim();
      if (goal) {
        setTab("subagents");
        vscode.postMessage({
          type: "spawnSubagent",
          agents: [
            { name: "swarm_architect", task: `Analyze architecture & plan for: ${goal}`, isolation: "inherit", effort: state.effort },
            { name: "swarm_verifier", task: `Audit risks, edge cases & test strategy for: ${goal}`, isolation: "inherit", effort: state.effort },
          ],
        });
      }
      return;
    }

    let actualPrompt = text;
    if (text === "/review") {
      actualPrompt = "Run git_status and git_diff and give a concise severity-grouped code review.";
    } else if (text.startsWith("/skill:")) {
      const rest = text.slice(7).trim();
      const sp = rest.indexOf(" ");
      const skName = sp === -1 ? rest : rest.slice(0, sp);
      const taskBody = sp === -1 ? "Apply this skill to the current workspace." : rest.slice(sp + 1).trim();
      actualPrompt = `First call call_extended_tool('read_skill', {name: '${skName}'}) and follow its exact instructions to complete: ${taskBody}`;
    }

    if (!state.messages.length) {
      const firstFile = state.attachments.find((a) => !a.isImage);
      state.sessionTitle = rawTrim
        ? rawTrim.slice(0, 56)
        : firstFile
        ? firstFile.name.slice(0, 56)
        : text.slice(0, 56);
    }

    const images = isQueuedObj
      ? rawArg.images || []
      : state.attachments.filter((a) => a.isImage).map((a) => ({
          media_type: a.mediaType,
          base64_data: a.base64,
        }));
    const attachedFiles = isQueuedObj
      ? rawArg.files || []
      : state.attachments
          .filter((a) => !a.isImage)
          .map((a) => ({
            name: a.name,
            relPath: a.relPath,
            ext: a.ext || "",
            sizeBytes: a.sizeBytes || 0,
            lineCount: a.lineCount || 0,
          }));
    const readFiles = isQueuedObj && Array.isArray(rawArg.readFiles) ? rawArg.readFiles : attachedFiles.map((a) => a.relPath);
    if (!isQueuedObj) {
      state.attachments = [];
      renderAttachments();
    }

    // U-15: Sending ANY message automatically resolves & dismisses any lingering one-time ask_user card!
    resolveAllAskCards(true, "");

    state.messages.push({
      role: "user",
      text: rawTrim ? actualPrompt : "",
      promptText: actualPrompt,
      mode: state.mode,
      effort: state.effort,
      images,
      files: attachedFiles,
    });
    state.currentAssistant = {
      role: "assistant",
      text: "",
      displayedLen: 0,
      reasoning: "",
      reasoningDisplayedLen: 0,
      segments: [],
      tools: [],
      artifacts: [],
      media: [],
      widgets: [],
      streaming: true,
      startedAt: Date.now(),
      thinkingStartedAt: 0,
      thinkingMs: 0,
      liveFocus: "Thinking",
      model: state.activeModelId || "",
      effort: state.effort,
    };
    state.busy = true;
    state.stopping = false;
    setCompanionSemanticState("thinking_1", "Thinking", false);
    startLiveTick();
    syncBusyButtons();
    const preserveScroll = !!(sendOpts && sendOpts.preserveScrollIfReading);
    const shouldScrollBottom = !preserveScroll || isNearBottom($("pane-chat"));
    if (!shouldScrollBottom) {
      state.unreadWhileScrolled = true;
    }
    renderQueueBar();
    renderHud();
    renderChat({ scrollToBottom: shouldScrollBottom });

    const actEd = !state.activeCtxDismissed && state.activeEditor && state.activeEditor.file ? state.activeEditor : null;
    const isOrch = state.activeModelId === ORCHESTRATOR_ID;
    const driverWs = state._driverWorkspace || "";
    const driverPipe = state._driverPipeName || "";
    const driverExtra = state._driverExtra || null;
    state._driverExtra = null;
    vscode.postMessage({
      type: "sendPrompt",
      sessionId: state.sessionId,
      prompt: actualPrompt,
      mode: state.mode,
      model: state.activeModelId || null,
      effort: isOrch ? null : state.effort,
      plannerModel: isOrch ? state.orchPlannerModel || null : null,
      plannerEffort: isOrch ? state.orchPlannerEffort || "high" : null,
      executorModel: isOrch ? state.orchExecutorModel || null : null,
      executorEffort: isOrch ? state.orchExecutorEffort || "low" : null,
      readFiles,
      images,
      activeFile: actEd ? actEd.file : null,
      activeSelection: actEd && actEd.selection ? actEd.selection : null,
      _driverWorkspace: driverWs || undefined,
      _driverPipeName: driverPipe || undefined,
      _driverExtra: driverExtra || undefined,
    });
  }

  function getLiveCacheHitPct() {
    if (state.cacheHitPct > 0) return state.cacheHitPct;
    if (state.gatewayTelemetry && state.gatewayTelemetry.models_status) {
      const sm = getLiveModelStatusMap();
      const row = state.activeModelId && sm[state.activeModelId.toLowerCase()];
      if (row && row.cache_hit_rate != null) return Math.round(row.cache_hit_rate);
    }
    return 0;
  }

  function renderCtxHoverCard() {
    const card = $("ctxHoverCard");
    if (!card) return;
    const caps = state.caps || {};
    const ceiling = Math.max(1, state.compactionCeiling || caps.compaction_ceiling || 500000);
    const used = Number(state.lastPromptTokens || 0);
    const pct = Math.min(100, Math.round((used / ceiling) * 100));
    const fillCls = pct >= 85 ? "danger" : pct >= 65 ? "warn" : "";
    const hitPct = getLiveCacheHitPct();
    const cacheStr = hitPct > 0 ? `${hitPct}% hit` : state.cacheMode === "native_prefix_cache" ? "Native Prefix" : "Auto";
    const q = getQuotaInfo();
    const freeRow = q.hasDailyQuota
      ? `<div class="chc-row">
          <span>Daily Free</span>
          <strong>${fmtTokens(q.freeRem)} / ${fmtTokens(q.freeLim)} (${q.freePct}%)</strong>
        </div>`
      : "";
    const walletRow =
      q.balVnd !== null
        ? `<div class="chc-row">
            <span>Wallet</span>
            <strong>${esc(q.balDisplay)}</strong>
          </div>`
        : "";

    card.innerHTML = `
      <div class="chc-top">
        <span>Context Length</span>
        <span>${pct}%</span>
      </div>
      <div class="chc-bar"><div class="chc-fill ${fillCls}" style="width:${Math.max(used > 0 ? 3 : 0, pct)}%"></div></div>
      <div class="chc-row">
        <span>Tokens used</span>
        <strong>${fmtTokens(used)} / ${fmtTokens(ceiling)}</strong>
      </div>
      <div class="chc-row">
        <span>Prompt Cache</span>
        <strong>${esc(cacheStr)}</strong>
      </div>
      ${freeRow}${walletRow}
      <div class="chc-row">
        <span>Session Cost</span>
        <strong>${esc(fmtCost(state.totalCostUsd))}</strong>
      </div>
      <div class="chc-foot">Click ring to compact (/compact)</div>`;
  }

  function positionFixedOverlay(el, anchor, preferBottom) {
    if (!el || !anchor || typeof anchor.getBoundingClientRect !== "function") return;
    const r = anchor.getBoundingClientRect();
    const vw = (typeof window !== "undefined" && window.innerWidth) || 400;
    const vh = (typeof window !== "undefined" && window.innerHeight) || 700;
    const ew = el.offsetWidth || 220;
    const eh = el.offsetHeight || 34;
    let left = r.left + r.width / 2 - ew / 2;
    left = Math.max(8, Math.min(left, vw - ew - 8));
    let top = preferBottom ? r.bottom + 8 : r.top - eh - 8;
    if (!preferBottom && top < 8) top = r.bottom + 8;
    if (preferBottom && top + eh > vh - 8) top = Math.max(8, r.top - eh - 8);
    el.style.left = Math.round(left) + "px";
    el.style.top = Math.round(top) + "px";
  }

  let activeTipTarget = null;
  function hideFloatingTip() {
    activeTipTarget = null;
    if ($("floatingTip")) $("floatingTip").classList.remove("show");
  }
  function showFloatingTip(target) {
    const tipEl = $("floatingTip");
    if (!tipEl || !target) return;
    const text = target.getAttribute ? target.getAttribute("data-tip") : "";
    if (!text) return;
    activeTipTarget = target;
    tipEl.textContent = text;
    tipEl.classList.add("show");
    const preferBottom = target.getAttribute("data-tip-pos") === "bottom";
    positionFixedOverlay(tipEl, target, preferBottom);
  }

  if ($("btnCompact")) {
    $("btnCompact").addEventListener("mouseenter", () => {
      if (state.permPopoverOpen || state.modelPopoverOpen || state.historyOpen) return;
      hideFloatingTip();
      renderCtxHoverCard();
      const card = $("ctxHoverCard");
      if (card) {
        card.classList.add("show");
        positionFixedOverlay(card, $("btnCompact"), false);
      }
    });
    $("btnCompact").addEventListener("mouseleave", () => {
      if ($("ctxHoverCard")) $("ctxHoverCard").classList.remove("show");
    });
  }

  if (document.addEventListener) {
    document.addEventListener("mouseover", (e) => {
      const t = e.target && e.target.closest ? e.target.closest("[data-tip]") : null;
      if (t && t !== $("btnCompact")) {
        if (t !== activeTipTarget) showFloatingTip(t);
      } else if (activeTipTarget) {
        hideFloatingTip();
      }
    });
    document.addEventListener("mouseout", (e) => {
      if (!activeTipTarget) return;
      const rel = e.relatedTarget;
      if (!rel || !rel.closest || rel.closest("[data-tip]") !== activeTipTarget) {
        hideFloatingTip();
      }
    });
    document.addEventListener("mousedown", () => {
      hideFloatingTip();
      if ($("ctxHoverCard")) $("ctxHoverCard").classList.remove("show");
    });
  }

  // Wire UI controls
  if ($("btnPermPicker")) {
    $("btnPermPicker").addEventListener("click", (e) => {
      e.stopPropagation();
      state.modelPopoverOpen = false;
      if ($("modelPopover")) $("modelPopover").classList.remove("show");
      state.permPopoverOpen = !state.permPopoverOpen;
      renderPermPopover();
    });
  }
  if ($("btnCloseLightbox")) $("btnCloseLightbox").addEventListener("click", () => $("lightboxModal").classList.remove("show"));
  if ($("lightboxModal")) {
    $("lightboxModal").addEventListener("click", (e) => {
      if (e.target === $("lightboxModal")) $("lightboxModal").classList.remove("show");
    });
  }
  $("btnSend").addEventListener("click", () => sendPrompt());
  $("btnStop").addEventListener("click", () => {
    const force = !!state.stopping;
    state.stopping = true;
    syncBusyButtons();
    if (state.currentAssistant) {
      state.currentAssistant.liveFocus = "Stopping...";
      patchStreamingAssistant();
    }
    vscode.postMessage({ type: "cancelJob", sessionId: state.sessionId, force });
  });
  $("btnCompact").addEventListener("click", () => vscode.postMessage({ type: "compactSession", sessionId: state.sessionId }));
  if ($("btnSettings")) $("btnSettings").addEventListener("click", () => openSettingsTab("general"));
  if ($("btnNewChat")) $("btnNewChat").addEventListener("click", () => startNewChat());

  if ($("btnModelPicker")) {
    $("btnModelPicker").addEventListener("click", (e) => {
      e.stopPropagation();
      state.permPopoverOpen = false;
      if ($("permPopover")) $("permPopover").classList.remove("show");
      state.modelPopoverOpen = !state.modelPopoverOpen;
      if (state.modelPopoverOpen) {
        state.expandedModelId = state.activeModelId;
        vscode.postMessage({ type: "refreshTelemetry" });
      }
      renderModelPopover();
    });
  }
  if ($("scrollBottomBtn")) {
    $("scrollBottomBtn").addEventListener("click", () => {
      const pane = $("pane-chat");
      if (!pane) return;
      state.unreadWhileScrolled = false;
      if (typeof pane.scrollTo === "function") {
        pane.scrollTo({ top: pane.scrollHeight, behavior: "smooth" });
      } else {
        pane.scrollTop = pane.scrollHeight;
      }
      updateScrollBottomBtn();
    });
  }
  if ($("pane-chat") && $("pane-chat").addEventListener) {
    const chatPane = $("pane-chat");
    chatPane.addEventListener("scroll", () => {
      if (chatPane.clientHeight > 0) {
        state.lastKnownScrollTop = chatPane.scrollTop;
      }
      updateScrollBottomBtn();
    });
    if (typeof ResizeObserver === "function") {
      try {
        const ro = new ResizeObserver(() => {
          const h = chatPane.clientHeight || 0;
          if (state._lastPaneClientHeight === 0 && h > 0 && chatPane.scrollTop < 10 && state.lastKnownScrollTop > 40) {
            chatPane.scrollTop = state.lastKnownScrollTop;
          }
          state._lastPaneClientHeight = h;
          updateScrollBottomBtn();
        });
        ro.observe(chatPane);
      } catch {}
    }
  }

  if ($("btnHistory")) {
    $("btnHistory").addEventListener("click", (e) => {
      e.stopPropagation();
      if (state.historyOpen) closeHistoryDrawer();
      else openHistoryDrawer();
    });
  }
  if ($("historyBackdrop")) {
    $("historyBackdrop").addEventListener("click", () => closeHistoryDrawer());
  }

  if (document.addEventListener) {
    document.addEventListener("click", (e) => {
      const mpop = $("modelPopover");
      const mbtn = $("btnModelPicker");
      if (state.modelPopoverOpen && mpop && !mpop.contains(e.target) && (!mbtn || !mbtn.contains(e.target))) {
        state.modelPopoverOpen = false;
        mpop.classList.remove("show");
      }
      const ppop = $("permPopover");
      const pbtn = $("btnPermPicker");
      if (state.permPopoverOpen && ppop && !ppop.contains(e.target) && (!pbtn || !pbtn.contains(e.target))) {
        state.permPopoverOpen = false;
        renderPermPopover();
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        state.modelPopoverOpen = false;
        if ($("modelPopover")) $("modelPopover").classList.remove("show");
        state.permPopoverOpen = false;
        renderPermPopover();
        closeHistoryDrawer();
        if ($("slashMenu")) $("slashMenu").classList.remove("show");
        if ($("mentionMenu")) $("mentionMenu").classList.remove("show");
        if ($("lightboxModal")) $("lightboxModal").classList.remove("show");
      }
    });
  }

  if ($("reviewToggle")) $("reviewToggle").addEventListener("click", () => $("reviewDrawer").classList.toggle("show"));
  if ($("btnReviewDiff")) $("btnReviewDiff").addEventListener("click", () => vscode.postMessage({ type: "openDiff", backupIds: state.backupIds }));
  if ($("btnReviewKeepAll")) $("btnReviewKeepAll").addEventListener("click", () => vscode.postMessage({ type: "keepAll", backupIds: state.backupIds }));
  if ($("btnReviewUndo")) $("btnReviewUndo").addEventListener("click", () => vscode.postMessage({ type: "rollback", backupIds: state.backupIds }));
  $("btnAttach").addEventListener("click", () => vscode.postMessage({ type: "pickAttachment" }));
  if ($("btnMic")) {
    $("btnMic").addEventListener("click", () => {
      if (state.micBusy) return;
      const btn = $("btnMic");
      if (!state.micRecording) {
        state.micBusy = true;
        btn.setAttribute("data-tip", "Starting microphone...");
        vscode.postMessage({ type: "micStart" });
      } else {
        state.micBusy = true;
        btn.classList.remove("recording");
        btn.classList.add("transcribing");
        btn.setAttribute("data-tip", "Transcribing offline in Rust...");
        vscode.postMessage({ type: "micStop", language: state.sttLanguage || "auto" });
      }
    });
  }

  // Client-side screenshot downscaler (max 1280px longest edge) -> cuts vision upload bytes & tokens by 60-75%
  function compressImageDataUrl(dataUrl, fallbackMime, cb) {
    if (typeof Image === "undefined" || typeof document === "undefined" || !document.createElement) {
      const b64 = String(dataUrl || "").split(",")[1] || "";
      cb(fallbackMime || "image/png", b64);
      return;
    }
    const img = new Image();
    img.onload = () => {
      const maxDim = 1280;
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (!w || !h || (w <= maxDim && h <= maxDim && String(dataUrl).length < 280000)) {
        const b64 = String(dataUrl || "").split(",")[1] || "";
        cb(fallbackMime || "image/png", b64);
        return;
      }
      const scale = Math.min(1, maxDim / Math.max(w, h));
      const cw = Math.max(1, Math.round(w * scale));
      const ch = Math.max(1, Math.round(h * scale));
      try {
        const canvas = document.createElement("canvas");
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, cw, ch);
        const outUrl = canvas.toDataURL("image/jpeg", 0.84);
        const outB64 = String(outUrl || "").split(",")[1] || "";
        if (outB64 && outB64.length < String(dataUrl || "").length) {
          cb("image/jpeg", outB64);
          return;
        }
      } catch {}
      const b64 = String(dataUrl || "").split(",")[1] || "";
      cb(fallbackMime || "image/png", b64);
    };
    img.onerror = () => {
      const b64 = String(dataUrl || "").split(",")[1] || "";
      cb(fallbackMime || "image/png", b64);
    };
    img.src = dataUrl;
  }

  function utf8ToBase64(str) {
    if (typeof TextEncoder !== "undefined" && typeof btoa === "function") {
      const bytes = new TextEncoder().encode(str);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      return btoa(bin);
    }
    if (typeof Buffer !== "undefined") return Buffer.from(str, "utf8").toString("base64");
    return "";
  }

  function detectPastedExtension(text) {
    const s = String(text || "").trim();
    if (/^\s*(\/\*|--|\bCREATE\s+(DATABASE|TABLE|VIEW|PROC|PROCEDURE|FUNCTION|TRIGGER|INDEX)\b|\bUSE\s+\w+|\bSELECT\b[\s\S]{1,120}\bFROM\b|\bINSERT\s+INTO\b|\bALTER\s+TABLE\b)/im.test(s)) {
      return "sql";
    }
    if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
      try { JSON.parse(s); return "json"; } catch {}
    }
    if (/^\s*(use\s+std::|pub\s+(fn|struct|enum|mod)\s+|fn\s+main\s*\(|#\[derive\()/m.test(s)) return "rs";
    if (/^\s*(def\s+\w+\(|import\s+\w+|from\s+\w+\s+import\s+|class\s+\w+\s*(\(|:))/m.test(s)) return "py";
    if (/^\s*(<!DOCTYPE\s+html|<html\b|<div\b)/i.test(s)) return "html";
    if (/^\s*<\?xml\b/i.test(s)) return "xml";
    if (/^\s*(interface\s+\w+|type\s+\w+\s*=|import\s+.+\s+from\s+["']|export\s+(default\s+)?(function|const|class))/m.test(s)) return "ts";
    if (/^\s*(const|let|var|function)\s+\w+|module\.exports\s*=/m.test(s)) return "js";
    if (/^\s*#{1,3}\s+\S+/m.test(s) && /\n[-*]\s+/m.test(s)) return "md";
    return "txt";
  }

  function attachBrowserFile(f) {
    if (!f) return;
    const name = f.name || "attachment_" + Date.now().toString(36);
    const mime = String(f.type || "");
    const ext = name.split(".").pop().toLowerCase();
    const isImg = mime.startsWith("image/") || ["png", "jpg", "jpeg", "webp", "gif", "bmp"].includes(ext);
    if (isImg && typeof FileReader !== "undefined") {
      const reader = new FileReader();
      reader.onload = () => {
        compressImageDataUrl(reader.result, mime || "image/png", (outMime, b64) => {
          if (b64) {
            state.attachments.push({ name, isImage: true, mediaType: outMime, base64: b64 });
            renderAttachments();
          }
        });
      };
      reader.readAsDataURL(f);
      return;
    }
    if (f.path && typeof f.path === "string" && f.path.trim()) {
      vscode.postMessage({ type: "attachUris", uris: [f.path.trim()] });
      return;
    }
    if (typeof FileReader !== "undefined") {
      if (f.size && f.size > 25 * 1024 * 1024) return;
      const reader = new FileReader();
      reader.onload = () => {
        const b64 = String(reader.result || "").split(",")[1] || "";
        if (b64) {
          vscode.postMessage({
            type: "saveDroppedFile",
            name,
            mime,
            sizeBytes: f.size || 0,
            base64: b64,
          });
        }
      };
      reader.readAsDataURL(f);
    } else if (name) {
      state.attachments.push({ name, isImage: false, relPath: name });
      renderAttachments();
    }
  }

  function extractDroppedUris(dt) {
    if (!dt || typeof dt.getData !== "function") return [];
    const out = [];
    const pushRaw = (raw) => {
      if (!raw) return;
      String(raw)
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && !s.startsWith("#"))
        .forEach((u) => {
          if (!out.includes(u)) out.push(u);
        });
    };
    pushRaw(dt.getData("application/vnd.code.uri-list"));
    pushRaw(dt.getData("text/uri-list"));
    const resUrls = dt.getData("resourceurls");
    if (resUrls) {
      try {
        const parsed = JSON.parse(resUrls);
        if (Array.isArray(parsed)) parsed.forEach(pushRaw);
      } catch {
        pushRaw(resUrls);
      }
    }
    if (!out.length) {
      const plain = dt.getData("text/plain") || "";
      if (/^(file:\/\/|[a-zA-Z]:[\\/]|\\\\)/m.test(plain.trim())) pushRaw(plain);
    }
    return out;
  }

  function parseCandidateLocalPaths(text) {
    const lines = String(text || "")
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
    if (!lines.length || lines.length > 8) return null;
    const ok = lines.every((l) => /^(file:\/\/\/?|[a-zA-Z]:[\\/]|\\\\[^\\]+\\)/.test(l) && /\.[a-zA-Z0-9]{1,10}$/.test(l));
    return ok ? lines : null;
  }

  // Full-pane Drag & Drop (Windows Explorer + Reef/VS Code Explorer Sidebar)
  let dragDepth = 0;
  const setDropActive = (on) => {
    if ($("composerBox")) $("composerBox").classList.toggle("drop-active", !!on);
    if ($("dropOverlay")) $("dropOverlay").classList.toggle("show", !!on);
  };
  const handleDropEvent = (e) => {
    e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    dragDepth = 0;
    setDropActive(false);
    const dt = e.dataTransfer;
    const files = dt && dt.files ? Array.from(dt.files) : [];
    if (files.length) {
      files.slice(0, 8).forEach(attachBrowserFile);
      return;
    }
    const uris = extractDroppedUris(dt);
    if (uris.length) {
      vscode.postMessage({ type: "attachUris", uris: uris.slice(0, 8) });
    }
  };
  if (document.addEventListener) {
    document.addEventListener("dragenter", (e) => {
      e.preventDefault();
      dragDepth++;
      setDropActive(true);
    });
    document.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      setDropActive(true);
    });
    document.addEventListener("dragleave", (e) => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) setDropActive(false);
    });
    document.addEventListener("drop", handleDropEvent);
  }
  const compBox = $("composerBox");
  if (compBox && compBox.addEventListener) {
    compBox.addEventListener("dragover", (e) => { e.preventDefault(); setDropActive(true); });
    compBox.addEventListener("dragleave", () => setDropActive(false));
    compBox.addEventListener("drop", handleDropEvent);
  }

  // Universal Clipboard Paste (Images, Non-Image Files, Windows Explorer CF_HDROP, Copy-as-Path, Large Script Blocks)
  let lastPasteEventAt = 0;
  function handleClipboardPaste(e) {
    lastPasteEventAt = Date.now();
    const cd = e.clipboardData;
    const rawFiles = cd && cd.files ? Array.from(cd.files) : [];
    const items = cd && cd.items ? Array.from(cd.items) : [];
    const fileList = rawFiles.length
      ? rawFiles
      : items
          .filter((it) => it && (it.kind === "file" || String(it.type || "").startsWith("image/")))
          .map((it) => (typeof it.getAsFile === "function" ? it.getAsFile() : null))
          .filter(Boolean);

    if (fileList.length) {
      if (e.preventDefault) e.preventDefault();
      fileList.slice(0, 8).forEach((f) => {
        if (!f.name && String(f.type || "").startsWith("image/")) {
          const ext = String(f.type).includes("jpeg") ? ".jpg" : ".png";
          try {
            Object.defineProperty(f, "name", { value: "pasted_" + Date.now().toString(36) + ext });
          } catch {}
        }
        attachBrowserFile(f);
      });
      return;
    }

    const plainText = cd && typeof cd.getData === "function" ? String(cd.getData("text/plain") || "") : "";
    // 1. Windows File Explorer Ctrl+C puts CF_HDROP on OS clipboard -> Chromium leaves clipboardData.files & text empty!
    if (!plainText) {
      vscode.postMessage({ type: "readOsClipboardFiles" });
      return;
    }
    // 2. Windows Explorer "Copy as path" (Ctrl+Shift+C) or file:// URI list
    const pathCands = parseCandidateLocalPaths(plainText);
    if (pathCands && pathCands.length) {
      if (e.preventDefault) e.preventDefault();
      vscode.postMessage({ type: "attachPathsIfExist", rawText: plainText, paths: pathCands });
      return;
    }
    // 3. Large pasted code/SQL/log file (> 6,000 chars or > 120 lines) -> auto-save & attach as clean typed file chip!
    const lineCount = plainText.split(/\r?\n/).length;
    if (plainText.length > 6000 || lineCount > 120) {
      if (e.preventDefault) e.preventDefault();
      const ext = detectPastedExtension(plainText);
      const b64 = utf8ToBase64(plainText);
      if (b64) {
        vscode.postMessage({
          type: "saveDroppedFile",
          name: "pasted_" + Date.now().toString(36) + "." + ext,
          mime: "text/plain",
          sizeBytes: plainText.length,
          base64: b64,
        });
      }
    }
  }
  $("promptInput").addEventListener("paste", handleClipboardPaste);
  if (document.addEventListener) {
    document.addEventListener("paste", (e) => {
      if (e.target === $("promptInput")) return;
      const tag = e.target && e.target.tagName ? String(e.target.tagName).toUpperCase() : "";
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      handleClipboardPaste(e);
    });
    // Windows Electron/Chromium suppresses DOM `paste` when OS clipboard holds ONLY CF_HDROP (Explorer file copy).
    // If Ctrl+V keydown fires and no DOM `paste` event arrives within 75ms, query native Rust Win32 CF_HDROP!
    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && String(e.key || "").toLowerCase() === "v") {
        const t = Date.now();
        setTimeout(() => {
          if (lastPasteEventAt < t) {
            vscode.postMessage({ type: "readOsClipboardFiles" });
          }
        }, 75);
      }
    });
  }

  if ($("keyPreset")) {
    $("keyPreset").addEventListener("change", () => {
      if ($("customUrlField")) $("customUrlField").style.display = $("keyPreset").value === "custom" ? "flex" : "none";
    });
  }

  $("promptInput").addEventListener("keydown", (e) => {
    const sMenu = $("slashMenu");
    if ((e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) && sMenu && sMenu.classList.contains("show")) {
      const first = sMenu.querySelector(".slash-item");
      if (first && (e.key === "Tab" || $("promptInput").value.toLowerCase().startsWith("/skill:"))) {
        e.preventDefault();
        first.click();
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendPrompt();
    }
  });
  function renderSlashMenuForValue(v) {
    const sMenu = $("slashMenu");
    if (!sMenu) return false;
    if (!v.startsWith("/") || v.includes(" ")) {
      sMenu.classList.remove("show");
      return false;
    }
    const low = v.toLowerCase();
    state.mentionActive = false;
    if ($("mentionMenu")) $("mentionMenu").classList.remove("show");

    if (low === "/skill" || low.startsWith("/skill:")) {
      const q = low.startsWith("/skill:") ? low.slice(7).trim() : "";
      const scopeRank = (s) => (s === "workspace" ? 0 : s === "global" ? 1 : 2);
      const list = (state.skills || [])
        .slice()
        .sort((a, b) => scopeRank(a.source) - scopeRank(b.source) || String(a.name).localeCompare(String(b.name)))
        .filter((sk) => {
          if (!q) return true;
          return (
            String(sk.name || "").toLowerCase().includes(q) ||
            String(sk.description || "").toLowerCase().includes(q)
          );
        });
      if (list.length) {
        sMenu.innerHTML = list
          .slice(0, 24)
          .map((sk) => {
            const sc = String(sk.source || "builtin").toLowerCase();
            return `<div class="popup-item slash-item" data-cmd="/skill:${esc(sk.name)}" data-complete="true"><span class="popup-cmd">/skill:${esc(sk.name)}</span><span class="popup-scope-badge ${esc(sc)}">${esc(sc)}</span><span class="popup-desc">${esc((sk.description || "").slice(0, 90))}</span></div>`;
          })
          .join("");
        sMenu.querySelectorAll(".slash-item").forEach((it) =>
          it.addEventListener("click", () => {
            $("promptInput").value = it.dataset.cmd + " ";
            sMenu.classList.remove("show");
            $("promptInput").focus();
          })
        );
        sMenu.classList.add("show");
        return true;
      }
    }

    const filtered = SLASH_COMMANDS.filter((c) => c.cmd.startsWith(low));
    if (filtered.length) {
      sMenu.innerHTML = filtered
        .map((c) => `<div class="popup-item slash-item" data-cmd="${c.cmd}"><span class="popup-cmd">${c.cmd}</span><span class="popup-desc">${esc(c.desc)}</span></div>`)
        .join("");
      sMenu.querySelectorAll(".slash-item").forEach((it) =>
        it.addEventListener("click", () => {
          const cmd = it.dataset.cmd;
          $("promptInput").value = cmd + (cmd.endsWith(":") ? "" : " ");
          if (cmd === "/skill:") {
            renderSlashMenuForValue("/skill:");
          } else {
            sMenu.classList.remove("show");
          }
          $("promptInput").focus();
        })
      );
      sMenu.classList.add("show");
      return true;
    }
    sMenu.classList.remove("show");
    return false;
  }

  function autoResizePrompt() {
    const inp = $("promptInput");
    if (!inp || !inp.style) return;
    const appEl = typeof document !== "undefined" && document.querySelector ? document.querySelector(".app") : null;
    const totalH = (appEl && appEl.clientHeight) || (typeof window !== "undefined" && window.innerHeight) || 720;
    const maxPx = Math.max(88, Math.floor(totalH * 0.35));
    inp.style.maxHeight = maxPx + "px";
    inp.style.height = "auto";
    const sh = Number(inp.scrollHeight || 44);
    inp.style.height = Math.max(44, Math.min(sh, maxPx)) + "px";
  }

  $("promptInput").addEventListener("input", () => {
    autoResizePrompt();
    const v = $("promptInput").value;
    if (renderSlashMenuForValue(v)) return;

    const mMatch = v.match(/(?:^|\s)@([^\s@]*)$/);
    if (mMatch) {
      const token = mMatch[1] || "";
      state.mentionActive = true;
      if (token.toLowerCase().startsWith("folder:")) {
        state.mentionMode = "folder";
        state.mentionQuery = token.slice(7);
        vscode.postMessage({ type: "queryWorkspaceFiles", kind: "folders", query: state.mentionQuery });
      } else if (token.toLowerCase().startsWith("symbol:")) {
        state.mentionMode = "symbol";
        state.mentionQuery = token.slice(7);
        vscode.postMessage({ type: "queryWorkspaceFiles", kind: "symbols", query: state.mentionQuery });
      } else {
        state.mentionMode = "all";
        state.mentionQuery = token;
        renderMentionPopup();
        vscode.postMessage({ type: "queryWorkspaceFiles", kind: "files", query: token });
      }
    } else {
      state.mentionActive = false;
      state.mentionMode = "all";
      if ($("mentionMenu")) $("mentionMenu").classList.remove("show");
    }
  });

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", () => {
      autoResizePrompt();
      if (!state.messages.length && !state.currentAssistant) {
        postChatEmptyStageAnchor(true);
      }
      scheduleObstructionReport();
    });
  }

  function playCompletionChime(kind = "done") {
    try {
      const AC = typeof window !== "undefined" && (window.AudioContext || window.webkitAudioContext);
      if (!AC) return;
      const ctx = new AC();
      const now = ctx.currentTime;
      const notes = kind === "ask" ? [880, 1174.66] : [1046.5, 1318.5, 1567.98];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.085);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.085);
        gain.gain.exponentialRampToValueAtTime(0.085, now + idx * 0.085 + 0.018);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.085 + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.085);
        osc.stop(now + idx * 0.085 + 0.3);
      });
      setTimeout(() => {
        try { ctx.close(); } catch {}
      }, 650);
    } catch {}
  }

  // Host messages
  window.addEventListener("message", (ev) => {
    const msg = ev.data || {};
    switch (msg.type) {
      case "status":
        state.online = !!msg.online;
        state.caps = msg.caps || null;
        if (typeof msg.workspacePath === "string") state.currentWorkspacePath = msg.workspacePath;
        if (typeof msg.workspaceName === "string") state.currentWorkspaceName = msg.workspaceName;
        if (msg.isEmptyWindow !== undefined) state.isEmptyWindow = !!msg.isEmptyWindow;
        renderWsContextBanner();
        if (state.caps) {
          state.cacheMode = state.caps.cache_mode || "auto";
          state.compactionCeiling = state.caps.compaction_ceiling || 500000;
          if (state.caps.bg_processes) state.bgProcesses = state.caps.bg_processes;
          if (state.caps.worker_write_mode === "staged") {
            state.permissionMode = "review";
          } else if (state.caps.safe_cmd_gate === true) {
            state.permissionMode = "auto";
          } else {
            state.permissionMode = "turbo";
          }
          if (state.caps.orchestrator_model && !state.orchPlannerModel) {
            state.orchPlannerModel = state.caps.orchestrator_model;
          }
          if (state.caps.worker_model && !state.orchExecutorModel) {
            state.orchExecutorModel = state.caps.worker_model;
          }
          if (state.caps.orchestrator_effort && state.caps.orchestrator_effort !== "default") {
            state.orchPlannerEffort = state.caps.orchestrator_effort;
          }
          if (state.caps.worker_effort) {
            state.orchExecutorEffort = state.caps.worker_effort;
          }
          // Restore per-model effort overrides & last-selected active model across IDE restarts
          const discModels = getAllDiscoveredModels();
          discModels.forEach((dm) => {
            if (dm && dm.id && dm.effort_override && !state.modelEfforts[dm.id]) {
              state.modelEfforts[dm.id] = String(dm.effort_override).toLowerCase();
            }
          });
          if (!state.activeModelId) {
            const savedMid = String(state.caps.active_model || "").trim();
            const hasSaved =
              savedMid === ORCHESTRATOR_ID ||
              (savedMid && discModels.some((m) => m.id === savedMid));
            if (hasSaved) {
              state.activeModelId = savedMid;
              const savedEff = String(
                state.caps.active_effort || state.modelEfforts[savedMid] || "default"
              ).toLowerCase();
              state.effort = EFFORT_TIERS.some((t) => t.id === savedEff) ? savedEff : "default";
              if (savedMid !== ORCHESTRATOR_ID) state.modelEfforts[savedMid] = state.effort;
            } else if (
              state.caps.orchestrator_model &&
              discModels.some((m) => m.id === state.caps.orchestrator_model)
            ) {
              state.activeModelId = state.caps.orchestrator_model;
              const ovEff = String(
                state.modelEfforts[state.activeModelId] || "default"
              ).toLowerCase();
              state.effort = EFFORT_TIERS.some((t) => t.id === ovEff) ? ovEff : "default";
            }
          }
          if (state.caps.ui_theme) {
            applyThemeCssVariables(
              state.caps.ui_theme,
              state.caps.ui_accent || "",
              state.caps.ui_bg || "",
              state.caps.ui_style || "standard"
            );
          }
          if (state.caps.prompt_delivery_mode) {
            state.promptDeliveryMode = state.caps.prompt_delivery_mode === "direct" ? "direct" : "queue";
            syncBusyButtons();
            if (state.queuedPrompts.length) renderQueueBar();
          }
          state.mascotConfig = {
            mascot_enabled: state.caps.mascot_enabled !== false,
            mascot_roaming: state.caps.mascot_roaming !== false,
            mascot_speech_bubbles: state.caps.mascot_speech_bubbles !== false,
            mascot_skin: state.caps.mascot_skin || "techwear",
            mascot_hair: state.caps.mascot_hair || "long_wave",
            mascot_cosmetics: Array.isArray(state.caps.mascot_cosmetics) ? state.caps.mascot_cosmetics : [],
            mascot_scale: Number(state.caps.mascot_scale) || 1,
            mascot_lang: state.caps.mascot_lang || "auto",
            mascot_sync_theme: state.caps.mascot_sync_theme !== false,
            mascot_part_colors:
              state.caps.mascot_part_colors && typeof state.caps.mascot_part_colors === "object"
                ? state.caps.mascot_part_colors
                : {},
          };
        }
        if (msg.nativeOverlayActive !== undefined) {
          state.nativeOverlayActive = !!msg.nativeOverlayActive;
        }
        renderHud();
        if (!state.online) {
          setCompanionSemanticState("dead", "Daemon offline", false);
        } else if (!state.busy && companionStore.state === "dead") {
          setCompanionSemanticState("idle_stand", "", false);
        }
        if (!state.messages.length && !state.currentAssistant) {
          renderChat();
        } else {
          syncFallbackCompanion();
        }
        if (state.modelPopoverOpen) renderModelPopover();
        if (state.permPopoverOpen) renderPermPopover();
        break;
      case "reefyOverlayState":
      case "mascotConfigUpdated":
        if (msg.nativeOverlayActive !== undefined) state.nativeOverlayActive = !!msg.nativeOverlayActive;
        if (msg.mascotConfig) state.mascotConfig = { ...state.mascotConfig, ...msg.mascotConfig };
        if (!state.messages.length && !state.currentAssistant) {
          renderChat();
        } else {
          syncFallbackCompanion();
        }
        break;
      case "playNotifySound":
        playCompletionChime(msg.kind || "done");
        break;
      case "reefyConnectivity":
        if (msg.offline) {
          setCompanionSemanticState("dead", "Mất kết nối mạng / model...", false);
        } else {
          setCompanionSemanticState("expr_happy", "Có kết nối lại rồi nè!", false);
        }
        break;
      case "activeEditorContext":
        state.activeEditor = msg.file ? msg : null;
        state.activeCtxDismissed = false;
        companionStore.activeFile = msg.file ? String(msg.file) : "";
        companionStore.lineStart = Number(msg.lineStart || 1);
        companionStore.lineEnd = Number(msg.lineEnd || 1);
        emitCompanionUpdate(false);
        renderActiveCtxBar();
        break;
      case "themeApplied":
        applyThemeCssVariables(
          msg.themeId || "obsidian",
          msg.customAccent || "",
          msg.customBg !== undefined ? msg.customBg : state.customBg,
          msg.uiStyle !== undefined ? msg.uiStyle : state.uiStyle
        );
        break;
      case "gatewayTelemetry": {
        state.gatewayTelemetry = msg.telemetry || null;
        state.telemetryRefreshedAt = msg.refreshedAt || Date.now();
        const dot = $("telPulseDot");
        if (dot) {
          dot.classList.add("pulse");
          setTimeout(() => dot.classList.remove("pulse"), 350);
        }
        renderHud();
        if (state.modelPopoverOpen) renderModelPopover();
        break;
      }
      case "workspaceFilesResult":
        if (msg.kind === "folders") state.mentionFolders = msg.folders || msg.files || [];
        else if (msg.kind === "symbols") state.mentionSymbols = msg.symbols || [];
        else state.mentionFiles = msg.files || [];
        renderMentionPopup();
        break;
      case "sessionRewound":
        if (
          msg.resendPayload &&
          (msg.resendPayload.text ||
            (msg.resendPayload.files && msg.resendPayload.files.length) ||
            (msg.resendPayload.images && msg.resendPayload.images.length))
        ) {
          sendPrompt(msg.resendPayload);
        } else if (msg.resendPrompt) {
          sendPrompt(msg.resendPrompt);
        } else {
          renderChat();
        }
        break;
      case "sessionDeleted":
        if (msg.sessionId && msg.sessionId === state.sessionId) {
          startNewChat({ skipResetRpc: true });
        }
        break;
      case "sessionsList":
        state.sessions = msg.sessions || [];
        renderHistoryDrawer();
        break;
      case "selectOrchestrator":
        if (msg.plannerModel) state.orchPlannerModel = msg.plannerModel;
        if (msg.plannerEffort) state.orchPlannerEffort = msg.plannerEffort;
        if (msg.executorModel) state.orchExecutorModel = msg.executorModel;
        if (msg.executorEffort) state.orchExecutorEffort = msg.executorEffort;
        state.activeModelId = ORCHESTRATOR_ID;
        renderModelPill();
        if (state.modelPopoverOpen) renderModelPopover();
        break;
      case "sessionLoaded": {
        if (msg.autoResumed && (state.busy || state.currentAssistant || state.messages.length > 0)) {
          break;
        }
        if (state.busy || state.currentAssistant) {
          cancelTransientRunUi();
        } else {
          state.busy = false;
          state.stopping = false;
          state.currentAssistant = null;
          state.editingUserIdx = -1;
          syncBusyButtons();
        }
        state.queuedPrompts = [];
        state.unreadWhileScrolled = false;
        renderQueueBar();
        const s = msg.session || {};
        state.sessionId = s.session_id || state.sessionId;
        state.sessionTitle = s.title || state.sessionId;
        state.sessionWorkspace = s.workspace_path
          ? { path: String(s.workspace_path), name: String(s.workspace_name || "") }
          : null;
        state.wsBannerDismissed = false;
        renderWsContextBanner();
        state.messages = (s.messages || []).map((m) => {
          const rawSegs = Array.isArray(m.segments) ? m.segments : [];
          const normSegs = rawSegs.map((seg) => {
            if (!seg) return null;
            if (seg.kind === "speech") {
              return { kind: "speech", text: String(seg.text || ""), isFinal: !!seg.isFinal };
            }
            if (seg.kind === "work_group") {
              const items = (Array.isArray(seg.items) ? seg.items : []).map((it) => {
                if (it && it.kind === "thought") {
                  return { kind: "thought", text: String(it.text || ""), durationMs: Number(it.durationMs || 0), streaming: false, collapsed: true };
                }
                if (it && it.kind === "tool") {
                  return {
                    kind: "tool",
                    tool: {
                      name: it.name || "tool",
                      label: it.label || it.name || "tool",
                      argsPreview: it.argsPreview || it.args_preview || "",
                      ok: it.ok !== false,
                      preview: it.preview || "",
                      outputExcerpt: it.outputExcerpt || it.output_excerpt || it.preview || "",
                      durationMs: Number(it.durationMs || it.duration_ms || 0),
                    },
                  };
                }
                return null;
              }).filter(Boolean);
              return { kind: "work_group", focus: seg.focus || "", durationMs: Number(seg.durationMs || 0), items };
            }
            return null;
          }).filter(Boolean);
          return {
            role: m.role,
            text: m.text || "",
            reasoning: m.reasoning || "",
            segments: normSegs,
            tools: Array.isArray(m.tools) ? m.tools : [],
            files: Array.isArray(m.files) ? m.files : [],
            artifacts: [],
            streaming: false,
            model: m.model || s.model || "",
          };
        });
        state.filesChanged = s.applied_files || [];
        state.backupIds = s.backup_ids || [];
        state.fileDiffMap = {};
        (s.file_diffs || []).forEach((d) => {
          if (d && d.path) state.fileDiffMap[d.path] = d;
        });
        state.lastPromptTokens = s.last_prompt_tokens || 0;
        setTab("chat");
        renderHud();
        renderChat({ scrollToBottom: true });
        break;
      }
      case "openKeyModal":
        openKeyModal();
        break;
      case "openThemeModal":
        openThemeModal();
        break;
      case "newChat":
        startNewChat();
        break;
      case "keySaved":
        if ($("btnSaveKey")) $("btnSaveKey").disabled = false;
        if ($("keyStatusLine")) {
          $("keyStatusLine").textContent = msg.ok
            ? `Connected ${msg.endpoint_id} (${msg.masked_key}) — ${msg.discovered_count} models ready!`
            : "Error: " + (msg.error || "failed");
        }
        break;
      case "cacheProbed":
        if (msg.reports && msg.reports.length) {
          const r = msg.reports[0];
          state.cacheMode = r.detected_cache_mode;
          state.cacheHitPct = r.cache_hit_ratio;
          if ($("keyStatusLine")) {
            $("keyStatusLine").textContent = `Cache Probe (${r.model_id}): ${r.detected_cache_mode} (${r.cache_hit_ratio}% hit)`;
          }
          renderHud();
        }
        break;
      case "micState": {
        state.micBusy = false;
        state.micRecording = !!msg.recording;
        const btn = $("btnMic");
        if (btn) {
          btn.classList.toggle("recording", state.micRecording);
          btn.classList.remove("transcribing");
          btn.setAttribute("data-tip", state.micRecording ? "Recording... click to stop & transcribe" : "Voice input (Offline Rust Speech-to-Text)");
        }
        break;
      }
      case "micResult": {
        state.micBusy = false;
        state.micRecording = false;
        const btn = $("btnMic");
        if (btn) {
          btn.classList.remove("recording");
          btn.classList.remove("transcribing");
          btn.setAttribute("data-tip", "Voice input (Offline Rust Speech-to-Text)");
        }
        const spoken = String(msg.text || "").trim();
        const inp = $("promptInput");
        if (spoken && inp) {
          const prev = inp.value.trim();
          inp.value = prev ? `${prev} ${spoken}` : spoken;
          if (typeof inp.focus === "function") inp.focus();
          if (typeof autoResizePrompt === "function") autoResizePrompt();
        }
        break;
      }
      case "micError": {
        state.micBusy = false;
        state.micRecording = false;
        const btn = $("btnMic");
        if (btn) {
          btn.classList.remove("recording");
          btn.classList.remove("transcribing");
          btn.setAttribute("data-tip", `Mic error: ${msg.error || "failed"}`);
        }
        break;
      }
      case "reefEvent": {
        const d = msg.data || {};
        if (d.event === "schedule_triggered") {
          const host = $("schedBannerHost") || $("pane-chat");
          if (host && typeof document.createElement === "function") {
            const b = document.createElement("div");
            b.className = "sched-wake-banner";
            b.innerHTML = `<span class="sched-wake-text">Scheduled task triggered: <strong>${esc(d.name || d.schedule_id)}</strong></span><div class="sched-wake-actions"><button type="button" class="btn sm primary sched-open">Open</button><button type="button" class="icon-btn xs sched-dismiss" title="Dismiss">&times;</button></div>`;
            const btn = b.querySelector(".sched-open");
            if (btn) btn.addEventListener("click", () => {
              if (state.busy || state.currentAssistant) cancelTransientRunUi();
              vscode.postMessage({ type: "loadSession", sessionId: d.session_id });
              b.remove();
            });
            const dismiss = b.querySelector(".sched-dismiss");
            if (dismiss) dismiss.addEventListener("click", () => b.remove());
            if (host.prepend) host.prepend(b);
          }
          vscode.postMessage({ type: "listSessions" });
          break;
        }
        if (msg.sessionId && msg.sessionId !== state.sessionId) {
          recordWebviewDiag("stale_session_drop", { type: "reefEvent", ev: String(d.event || "") });
          break;
        }
        if (!state.currentAssistant) break;
        if (d.event === "job_started") {
          if (d.cache_mode) state.cacheMode = d.cache_mode;
          if (d.compaction_ceiling) state.compactionCeiling = d.compaction_ceiling;
          state.currentAssistant.model = d.model || state.currentAssistant.model;
          setCompanionSemanticState("thinking_1", "Starting task", false);
          renderHud();
        } else if (d.event === "mascot_action") {
          const nextSt = d.state || companionStore.state;
          const nextBub = d.bubble !== undefined && d.bubble !== null ? String(d.bubble) : companionStore.focus;
          if (d.zone && COMPANION_ZONES.includes(d.zone)) companionStore.zone = d.zone;
          setCompanionSemanticState(nextSt, nextBub, false);
        } else if (d.event === "focus_updated") {
          const cleanFocus = String(d.focus || "").trim() || "Working...";
          state.currentAssistant.liveFocus = cleanFocus;
          if (/browser batch|search|inspect|mcp batch/i.test(cleanFocus)) {
            setCompanionSemanticState("search_2", cleanFocus, false);
          } else if (/failover|waiting|retry/i.test(cleanFocus)) {
            setCompanionSemanticState("waiting", cleanFocus, false);
          }
          const wg = getActiveWorkGroup(state.currentAssistant, true);
          if (wg) {
            wg.focus = cleanFocus;
            wg.explicitFocus = true;
          }
          patchStreamingAssistant();
        } else if (d.event === "turn_started") {
          state.currentAssistant.model = d.model;
          if (d.effort) state.currentAssistant.effort = d.effort;
          // U-13 CRITICAL FIX: NEVER erase prior turn's spoken AI text! Commit it permanently as a speech bubble!
          if (d.turn > 1) {
            commitLiveSpeechIfAny(state.currentAssistant, false);
            closeActiveThought(state.currentAssistant);
            if ($("liveAssistantStable")) $("liveAssistantStable").innerHTML = "";
            if ($("liveAssistantTail")) $("liveAssistantTail").innerHTML = "";
          }
          // Calm editorial focus label (NEVER raw "Turn 2 · Low" noise!)
          if (d.role_tier === "planner") {
            state.currentAssistant.liveFocus = "Planning";
          } else if (d.role_tier === "executor") {
            state.currentAssistant.liveFocus = "Executing";
          } else if (!state.currentAssistant.liveFocus || state.currentAssistant.liveFocus === "Thinking") {
            state.currentAssistant.liveFocus = "Working...";
          }
          patchStreamingAssistant();
        } else if (d.event === "stream" && d.delta) {
          if (d.delta.type === "text_delta") {
            if (state.currentAssistant.thinkingStartedAt && !state.currentAssistant.thinkingMs) {
              state.currentAssistant.thinkingMs = Math.max(150, Date.now() - state.currentAssistant.thinkingStartedAt);
            }
            closeActiveThought(state.currentAssistant);
            state.currentAssistant.text += d.delta.text || "";
          } else if (d.delta.type === "reasoning_delta") {
            if (!state.currentAssistant.thinkingStartedAt) {
              state.currentAssistant.thinkingStartedAt = Date.now();
            }
            if (!state.currentAssistant.liveFocus || state.currentAssistant.liveFocus === "Thinking") {
              state.currentAssistant.liveFocus = "Thinking";
            }
            setCompanionSemanticState("thinking_1", state.currentAssistant.liveFocus, false);
            appendThoughtDelta(state.currentAssistant, d.delta.text || "");
          } else if (d.delta.type === "retry_reset") {
            // Mid-stream weak-network drop -> wipe ONLY the incomplete in-flight attempt (preserve committed prior turns!)
            state.currentAssistant.text = "";
            state.currentAssistant.displayedLen = 0;
            state.currentAssistant._renderedBodyText = "";
            state.currentAssistant._renderedStablePrefix = "";
            const wg = getActiveWorkGroup(state.currentAssistant, false);
            if (wg && wg.items.length && wg.items[wg.items.length - 1].kind === "thought" && wg.items[wg.items.length - 1].streaming) {
              wg.items.pop();
            }
            if ($("liveAssistantStable")) $("liveAssistantStable").innerHTML = "";
            if ($("liveAssistantTail")) $("liveAssistantTail").innerHTML = "";
          } else if (d.delta.type === "usage") {
            if (d.delta.input_tokens) state.lastPromptTokens = d.delta.input_tokens;
            if (d.delta.input_tokens && d.delta.cached_input_tokens !== undefined) {
              state.cacheHitPct = Math.round((d.delta.cached_input_tokens / Math.max(1, d.delta.input_tokens)) * 100);
            }
            renderHud();
          }
          scheduleStreamRender();
        } else if (d.event === "sub_agent_completed" && d.receipt) {
          state.subagents.unshift(d.receipt);
          renderHud();
        } else if (d.event === "tool_executed") {
          const toolObj = {
            name: d.tool_name,
            label: d.label || d.tool_name,
            argsPreview: d.args_preview || "",
            ok: d.ok,
            preview: d.preview,
            outputExcerpt: d.output_excerpt || d.preview || "",
            durationMs: d.duration_ms || 0,
          };
          appendToolStep(state.currentAssistant, toolObj);
          state.currentAssistant.liveFocus = d.label || `Ran ${d.tool_name}`;
          setCompanionSemanticState(
            classifyToolToCompanionState(d.tool_name, d.label, d.ok, d.duration_ms),
            state.currentAssistant.liveFocus,
            false
          );
          patchStreamingAssistant();
        } else if (d.event === "plan_updated") {
          state.planSteps = d.steps || [];
          renderPlan();
        } else if (d.event === "artifact_written") {
          state.currentAssistant.artifacts.push(d);
          state.artifacts.push(d);
          setCompanionSemanticState("review_1", d.title || "Artifact ready", false);
          renderChat();
          renderHud();
        } else if (d.event === "ask_user") {
          resolveAllAskCards(true, "");
          state.currentAssistant.askUser = {
            question: d.question,
            options: d.options,
            multi_select: !!d.multi_select,
            resolved: false,
            dismissed: false,
            answerLabel: "",
          };
          setCompanionSemanticState("waiting", d.question || "Awaiting user reply", false);
          renderChat();
        } else if (d.event === "media_attached") {
          if (!state.currentAssistant.media) state.currentAssistant.media = [];
          state.currentAssistant.media.push({
            caption: d.caption || "Preview",
            path: d.path || "",
            media_type: d.media_type || "image/png",
            base64_data: d.base64_data || "",
          });
          patchStreamingAssistant();
        } else if (d.event === "widget_rendered") {
          if (!state.currentAssistant.widgets) state.currentAssistant.widgets = [];
          state.currentAssistant.widgets.push({
            widget_id: d.widget_id,
            title: d.title || "Interactive Widget",
            html: d.html || "",
            height_px: d.height_px || 320,
          });
          patchStreamingAssistant();
        } else if (d.event === "agent_message") {
          state.currentAssistant.liveFocus = `Agent ${d.from || "agent"} -> ${d.to || "agent"}`;
          patchStreamingAssistant();
        } else if (d.event === "steering_applied") {
          const qid = d.queue_item_id || "";
          if (qid) {
            state.queuedPrompts = state.queuedPrompts.filter((it) => (typeof it === "object" ? it.id : "") !== qid);
            renderQueueBar();
          }
          if (state.currentAssistant) {
            closeActiveWorkGroup(state.currentAssistant);
            commitLiveSpeechIfAny(state.currentAssistant, false);
            ensureSegments(state.currentAssistant).push({
              kind: "steer",
              text: String(d.prompt || "").trim(),
            });
            state.currentAssistant.liveFocus = "Handling follow-up...";
            const nearBot = isNearBottom($("pane-chat"));
            if (!nearBot) state.unreadWhileScrolled = true;
            renderChat({ scrollToBottom: nearBot });
          }
        } else if (d.event === "compacted") {
          // Update context ring silently without writing compaction notices into the chat channel
          state.lastPromptTokens = d.tokens_after;
          renderHud();
        }
        break;
      }
      case "steerAccepted": {
        const qid = msg.queueItemId || "";
        if (!msg.injected) {
          // Run already finished right as user clicked Send Now — fall back seamlessly to normal send!
          const idx = state.queuedPrompts.findIndex((it) => (typeof it === "object" ? it.id : "") === qid);
          let fallbackItem = null;
          if (idx >= 0) {
            [fallbackItem] = state.queuedPrompts.splice(idx, 1);
            if (typeof fallbackItem === "object") fallbackItem.sending = false;
            renderQueueBar();
          }
          if (!state.busy) {
            const payload = fallbackItem || (msg.prompt ? String(msg.prompt) : "");
            if (payload) setTimeout(() => sendPrompt(payload), 40);
          } else if (fallbackItem) {
            state.queuedPrompts.unshift(fallbackItem);
            renderQueueBar();
          }
        }
        break;
      }
      case "runDone": {
        if (msg.sessionId && msg.sessionId !== state.sessionId) {
          recordWebviewDiag("stale_session_drop", { type: "runDone" });
          break;
        }
        state.busy = false;
        state.stopping = false;
        stopLiveTick();
        syncBusyButtons();
        const r = msg.result || {};
        const cur = state.currentAssistant || { role: "assistant", segments: [], tools: [], artifacts: [] };
        cur.streaming = false;
        cur.durationMs = cur.startedAt ? Math.max(150, Date.now() - cur.startedAt) : 0;
        if (cur.thinkingStartedAt && !cur.thinkingMs) {
          cur.thinkingMs = Math.max(150, Date.now() - cur.thinkingStartedAt);
        }
        closeActiveWorkGroup(cur);
        // U-13: Preserve every prior turn's speech bubble while committing the final speech segment!
        const committedLive = commitLiveSpeechIfAny(cur, true);
        const finalClean = String(r.final_text || "").trim();
        const isAskDup =
          cur.askUser &&
          (finalClean.startsWith("[ASK_USER]") || finalClean === String(cur.askUser.question || "").trim());
        if (finalClean && !isAskDup) {
          const segs = ensureSegments(cur);
          const lastSeg = segs.length ? segs[segs.length - 1] : null;
          if (lastSeg && lastSeg.kind === "speech") {
            if (!committedLive && lastSeg.text !== finalClean) {
              segs.push({ kind: "speech", text: finalClean, isFinal: true });
            } else {
              lastSeg.text = finalClean;
              lastSeg.isFinal = true;
            }
          } else {
            segs.push({ kind: "speech", text: finalClean, isFinal: true });
          }
        }
        const allSpoken = ensureSegments(cur)
          .filter((s) => s && s.kind === "speech" && s.text)
          .map((s) => s.text);
        cur.text = finalClean || allSpoken.join("\n\n");
        cur.model = r.model || cur.model;
        cur.turns = r.turns || 1;
        cur.tokens = (r.usage && r.usage.total_tokens) || (r.usage ? r.usage.input_tokens + r.usage.output_tokens : 0);
        cur.cachePct = r.cache_hit_pct || 0;
        cur.costUsd = (r.usage && r.usage.estimated_cost_usd) || 0;
        cur.appliedFiles = r.applied_files || [];
        cur.backupId = r.backup_id || null;
        cur.backupIds = r.backup_ids || [];
        state.messages.push(cur);
        state.currentAssistant = null;

        if (r.last_prompt_tokens) state.lastPromptTokens = r.last_prompt_tokens;
        if (r.compaction_ceiling) state.compactionCeiling = r.compaction_ceiling;
        if (r.cache_mode) state.cacheMode = r.cache_mode;
        if (r.cache_hit_pct !== undefined) state.cacheHitPct = r.cache_hit_pct;
        if (r.usage && r.usage.estimated_cost_usd) state.totalCostUsd += r.usage.estimated_cost_usd;
        (r.file_diffs || []).forEach((d) => {
          if (d && d.path) state.fileDiffMap[d.path] = d;
        });
        (r.applied_files || []).forEach((f) => {
          if (!state.filesChanged.includes(f)) state.filesChanged.push(f);
        });
        (r.backup_ids || []).forEach((b) => {
          if (!state.backupIds.includes(b)) state.backupIds.push(b);
        });
        if (r.backup_id && (r.applied_files || []).length) {
          state.turnCheckpoints.unshift({
            label: `Turn #${state.turnCheckpoints.length + 1}`,
            backupId: r.backup_id,
            files: r.applied_files || [],
          });
        }
        if (state.streamRenderTimer) {
          clearTimeout(state.streamRenderTimer);
          state.streamRenderTimer = null;
        }
        renderHud();
        renderChat();
        const hasOpenAsk = !!(cur.askUser && !cur.askUser.resolved);
        setCompanionSemanticState(hasOpenAsk ? "waiting" : "idle_stand", "", false);
        if (state.queuedPrompts.length && !hasOpenAsk) {
          const nextQ = state.queuedPrompts.shift();
          renderQueueBar();
          if (nextQ) setTimeout(() => sendPrompt(nextQ, { preserveScrollIfReading: true }), 80);
        }
        break;
      }
      case "runError": {
        if (msg.sessionId && msg.sessionId !== state.sessionId) {
          recordWebviewDiag("stale_session_drop", { type: "runError" });
          break;
        }
        state.busy = false;
        state.stopping = false;
        stopLiveTick();
        syncBusyButtons();
        // Reset any "sending" badge on remaining queued prompts if run stopped before consuming them
        state.queuedPrompts.forEach((it) => { if (typeof it === "object") it.sending = false; });
        renderQueueBar();
        const errText = String(msg.error || "Unknown error");
        setCompanionSemanticState(/cancel/i.test(errText) ? "idle_stand" : "error", errText, false);
        // U-13: Preserve already-streamed work_group & speech bubbles intact when Stop/Error occurs!
        if (state.currentAssistant) {
          const cur = state.currentAssistant;
          cur.streaming = false;
          cur.durationMs = cur.startedAt ? Math.max(150, Date.now() - cur.startedAt) : 0;
          closeActiveWorkGroup(cur);
          commitLiveSpeechIfAny(cur, false);
          cur.errorNotice = /cancel/i.test(errText) ? "Stopped by user." : `Error: ${errText}`;
          state.messages.push(cur);
          state.currentAssistant = null;
        } else {
          state.messages.push({
            role: "assistant",
            text: "",
            segments: [],
            errorNotice: `Error: ${errText}`,
            streaming: false,
            tools: [],
            artifacts: [],
          });
        }
        renderChat();
        break;
      }
      case "driverAction": {
        // U-14: Opt-in Live Reef IDE GUI Automation Bridge (used strictly when REEF_UI_DRIVER_PORT is active)
        const reqId = msg.requestId;
        const act = msg.action;
        const p = msg.payload || {};
        try {
          if (act === "newChat") {
            if (state.busy) {
              vscode.postMessage({ type: "cancelJob", sessionId: state.sessionId });
              state.busy = false;
            }
            state._driverWorkspace = p.workspace || "";
            state._driverPipeName = p.pipeName || "";
            startNewChat();
            if (p.sessionId) state.sessionId = String(p.sessionId);
            if (p.mode) state.mode = String(p.mode);
            if (p.model) state.activeModelId = String(p.model);
            if (p.effort) state.effort = String(p.effort);
            if (p.plannerModel) state.orchPlannerModel = String(p.plannerModel);
            if (p.plannerEffort) state.orchPlannerEffort = String(p.plannerEffort);
            if (p.executorModel) state.orchExecutorModel = String(p.executorModel);
            if (p.executorEffort) state.orchExecutorEffort = String(p.executorEffort);
            renderHud();
            vscode.postMessage({ type: "driverResult", requestId: reqId, ok: true, sessionId: state.sessionId });
          } else if (act === "sendPrompt") {
            if (p.workspace !== undefined) state._driverWorkspace = String(p.workspace || "");
            if (p.pipeName !== undefined) state._driverPipeName = String(p.pipeName || "");
            if (p.sessionId) state.sessionId = String(p.sessionId);
            if (p.mode) state.mode = String(p.mode);
            if (p.model) state.activeModelId = String(p.model);
            if (p.effort) state.effort = String(p.effort);
            if (p.plannerModel) state.orchPlannerModel = String(p.plannerModel);
            if (p.plannerEffort) state.orchPlannerEffort = String(p.plannerEffort);
            if (p.executorModel) state.orchExecutorModel = String(p.executorModel);
            if (p.executorEffort) state.orchExecutorEffort = String(p.executorEffort);
            if (Array.isArray(p.readFiles) && p.readFiles.length) {
              state.attachments = p.readFiles.map((rf) => ({
                name: String(rf).split(/[\\/]/).pop() || String(rf),
                isImage: false,
                relPath: String(rf),
              }));
            }
            state._driverExtra = p.extra || null;
            renderHud();
            const inp = $("promptInput");
            if (inp) inp.value = String(p.prompt || "");
            sendPrompt();
            vscode.postMessage({ type: "driverResult", requestId: reqId, ok: true, sessionId: state.sessionId, busy: state.busy });
          } else if (act === "stopRun") {
            if ($("btnStop")) $("btnStop").click();
            else vscode.postMessage({ type: "cancelJob", sessionId: state.sessionId });
            vscode.postMessage({ type: "driverResult", requestId: reqId, ok: true, sessionId: state.sessionId });
          } else if (act === "domAudit") {
            const docEl = document.documentElement || {};
            const pane = $("pane-chat");
            const sw = Number(docEl.scrollWidth || 0);
            const cw = Number(docEl.clientWidth || 0);
            const paneSw = pane ? Number(pane.scrollWidth || 0) : 0;
            const paneCw = pane ? Number(pane.clientWidth || 0) : 0;
            const speechNodes = document.querySelectorAll ? document.querySelectorAll(".ai-speech-bubble") : [];
            const thoughtNodes = document.querySelectorAll ? document.querySelectorAll(".ag-thought-row") : [];
            const actionNodes = document.querySelectorAll ? document.querySelectorAll(".ag-action-row") : [];
            const askOpenNodes = document.querySelectorAll ? document.querySelectorAll(".ask-card") : [];
            const askResolvedNodes = document.querySelectorAll ? document.querySelectorAll(".ask-resolved-receipt") : [];
            let minLeftEdge = 9999;
            if (pane && pane.querySelectorAll) {
              pane.querySelectorAll(".ai-speech-bubble, .ask-card, .ag-work-group").forEach((el) => {
                if (typeof el.getBoundingClientRect === "function") {
                  const r = el.getBoundingClientRect();
                  if (r.width > 0 && r.left < minLeftEdge) minLeftEdge = Math.round(r.left);
                }
              });
            }
            const lastSpeech = speechNodes.length ? String(speechNodes[speechNodes.length - 1].textContent || "").slice(0, 240) : "";
            vscode.postMessage({
              type: "driverResult",
              requestId: reqId,
              ok: true,
              audit: {
                scrollWidth: sw,
                clientWidth: cw,
                overflowPx: Math.max(0, sw - cw),
                paneOverflowPx: Math.max(0, paneSw - paneCw),
                minLeftEdge: minLeftEdge === 9999 ? null : minLeftEdge,
                speechBubbles: speechNodes.length,
                thoughtRows: thoughtNodes.length,
                actionRows: actionNodes.length,
                askCardsOpen: askOpenNodes.length,
                askCardsResolved: askResolvedNodes.length,
                busy: state.busy,
                sessionId: state.sessionId,
                activeModelId: state.activeModelId,
                mode: state.mode,
                lastPromptTokens: state.lastPromptTokens,
                cacheHitPct: state.cacheHitPct,
                messageCount: state.messages.length,
                consoleErrors: state._consoleErrors.slice(),
                lastSpeechPreview: lastSpeech,
              },
            });
          } else {
            vscode.postMessage({ type: "driverResult", requestId: reqId, ok: false, error: `Unknown driverAction: ${act}` });
          }
        } catch (err) {
          vscode.postMessage({ type: "driverResult", requestId: reqId, ok: false, error: String((err && err.message) || err) });
        }
        break;
      }
      case "compactedManual":
        if (msg.result && msg.result.compacted) {
          // Silently update context usage ring / hover card — never post noisy compaction messages into chat
          state.lastPromptTokens = msg.result.tokens_after;
          renderHud();
        }
        break;
      case "artifactsList":
        state.workspaceArtifacts = msg.artifacts || [];
        renderHud();
        break;
      case "subagentsResult":
        state.subagents = (msg.receipts || []).concat(state.subagents);
        renderHud();
        break;
      case "recipesList":
        state.recipes = msg.recipes || [];
        renderHud();
        break;
      case "schedulesList":
        state.schedules = msg.schedules || [];
        if (msg.bgProcesses) state.bgProcesses = msg.bgProcesses;
        renderHud();
        break;
      case "bgLogsResult":
        state.activeBgLogId = msg.id;
        state.activeBgLogs = msg.logs || "";
        break;
      case "skillsList":
        state.skills = msg.skills || [];
        if ($("promptInput") && $("promptInput").value.toLowerCase().startsWith("/skill")) {
          renderSlashMenuForValue($("promptInput").value);
        }
        renderHud();
        break;
      case "mcpHubList":
        state.mcpPresets = msg.presets || [];
        if (msg.configured) state.mcpConfigured = msg.configured;
        if (msg.skills) state.skills = msg.skills;
        renderHud();
        break;
      case "attachmentAdded": {
        const att = msg.attachment;
        if (att) {
          const dup = !att.isImage && att.relPath && state.attachments.some((x) => !x.isImage && x.relPath === att.relPath);
          if (!dup) {
            state.attachments.push(att);
            renderAttachments();
          }
        }
        break;
      }
      case "insertPastedText": {
        const inp = $("promptInput");
        if (inp && msg.text) {
          const s = typeof inp.selectionStart === "number" ? inp.selectionStart : inp.value.length;
          const e = typeof inp.selectionEnd === "number" ? inp.selectionEnd : inp.value.length;
          inp.value = inp.value.slice(0, s) + msg.text + inp.value.slice(e);
          autoResizePrompt();
          if (typeof inp.focus === "function") inp.focus();
        }
        break;
      }
      case "prefillPrompt":
        $("promptInput").value = msg.prompt || "";
        autoResizePrompt();
        $("promptInput").focus();
        if (msg.autoSend) sendPrompt(msg.prompt || "");
        break;
      case "reviewStateUpdated": {
        const diffs = Array.isArray(msg.diffs) ? msg.diffs : [];
        state.fileDiffMap = {};
        state.filesChanged = [];
        diffs.forEach((d) => {
          if (d && d.path) {
            state.fileDiffMap[d.path] = d;
            if (!state.filesChanged.includes(d.path)) state.filesChanged.push(d.path);
          }
        });
        if (!state.filesChanged.length) {
          state.backupIds = [];
          if ($("reviewDrawer")) $("reviewDrawer").classList.remove("show");
        }
        renderReviewBar();
        break;
      }
      case "companionZoneChanged": {
        if (msg.zone && COMPANION_ZONES.includes(msg.zone)) {
          companionStore.zone = msg.zone;
        }
        if (msg.placement && COMPANION_PLACEMENTS.includes(msg.placement)) {
          companionStore.placement = msg.placement;
        }
        if (msg.anchor !== undefined) {
          companionStore.anchor = msg.anchor;
        }
        if (msg.state && COMPANION_STATES.includes(msg.state)) {
          companionStore.state = msg.state;
        }
        emitCompanionUpdate(false);
        break;
      }
    }
  });

  function applyBootstrapPayload() {
    try {
      const el = $("reef-bootstrap");
      if (!el || !el.textContent) return;
      const boot = JSON.parse(el.textContent);
      if (!boot || typeof boot !== "object") return;
      if (boot.caps && typeof boot.caps === "object") {
        state.caps = boot.caps;
        state.cacheMode = boot.caps.cache_mode || "auto";
        state.compactionCeiling = boot.caps.compaction_ceiling || 500000;
        if (boot.caps.worker_write_mode === "staged") state.permissionMode = "review";
        else if (boot.caps.safe_cmd_gate === true) state.permissionMode = "auto";
        else state.permissionMode = "turbo";
        if (boot.caps.orchestrator_model) state.orchPlannerModel = boot.caps.orchestrator_model;
        if (boot.caps.worker_model) state.orchExecutorModel = boot.caps.worker_model;
        if (boot.caps.orchestrator_effort && boot.caps.orchestrator_effort !== "default") {
          state.orchPlannerEffort = boot.caps.orchestrator_effort;
        }
        if (boot.caps.worker_effort) state.orchExecutorEffort = boot.caps.worker_effort;
        if (boot.caps.active_model && !state.activeModelId) {
          state.activeModelId = String(boot.caps.active_model).trim();
          if (boot.caps.active_effort) {
            const be = String(boot.caps.active_effort).toLowerCase();
            if (EFFORT_TIERS.some((t) => t.id === be)) state.effort = be;
          }
        }
        if (boot.caps.prompt_delivery_mode) {
          state.promptDeliveryMode = boot.caps.prompt_delivery_mode === "direct" ? "direct" : "queue";
        }
      }
      if (boot.mascotConfig && typeof boot.mascotConfig === "object") {
        state.mascotConfig = { ...state.mascotConfig, ...boot.mascotConfig };
      }
      if (boot.nativeOverlayActive !== undefined) {
        state.nativeOverlayActive = !!boot.nativeOverlayActive;
      }
      if (boot.themeId) {
        applyThemeCssVariables(
          boot.themeId,
          boot.customAccent || "",
          boot.customBg || "",
          boot.uiStyle || "standard"
        );
      }
      renderHud();
    } catch {}
  }

  installUiObstructionObserver();
  applyBootstrapPayload();
  vscode.postMessage({ type: "ready" });
  renderChat();
})();
