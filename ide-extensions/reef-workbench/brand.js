/**
 * Reef — Centralized Brand, Curated Theme Palette & Vector Icon System
 * Change BRAND.name / BRAND.short here to rename the IDE UI in one place.
 */
(function (root) {
  const BRAND = {
    name: "Reef",
    short: "Reef",
    tagline: "Local-First AI IDE",
    version: "1.5.5",
  };

  // Exact organic coral silhouette path (viewBox 0 0 40 40)
  const CORAL_PATH_D =
    "M19.582 8.546a1.467 1.467 0 0 0-.441 2.032c2.426 3.757 2.999 6.591 2.751 9.075-1.004 4.756-3.187 5.72-5.095 5.72-1.862 0-1.363-3.065.036-3.962.836-.522 1.907-.861 2.728-.861.814 0 1.474-.658 1.474-1.469 0-.812-.66-1.47-1.474-1.47-.959 0-1.901.202-2.779.545.179-.847.245-1.762.013-2.735-.352-1.478-1.366-2.889-3.127-4.257a1.478 1.478 0 0 0-2.069.256c-.5.64-.384 1.564.258 2.062 1.435 1.115 1.909 1.94 2.071 2.618.162.679.031 1.408-.294 2.409-.416 1.348-.899 2.553-1.11 3.707-.105.568-.114 1.187-.14 1.681-1.034-1.007-1.438-2.337-1.438-4.279a1.473 1.473 0 0 0-2.947 0c0 2.653.776 5.178 2.856 6.862 1.882 1.794 6.67 1.131 6.67 4.01 0 .813 1.189 1.208 2.003 1.208.835 0 1.885-.558 1.885-1.208 0-3.267 3.443-5.252 9.111-5.244a1.47 1.47 0 1 0 .004-2.94c-.388-.001-.765.013-1.138.035.634-1.49.915-3.131.857-4.903a1.472 1.472 0 0 0-1.522-1.421 1.471 1.471 0 0 0-1.425 1.518c.077 2.32-.01 4.392-1.739 5.484-.491.311-1.063.58-1.605.58.421-1.144.739-2.352.869-3.654.083-.831.092-1.818-.003-2.585-.147-1.188-.325-2.535.126-3.55.405-.874 1.313-1.24 2.646-1.24a1.472 1.472 0 1 0 0-2.941c-1.981 0-3.482 1.042-4.333 2.301a24.87 24.87 0 0 0-1.642-2.943 1.471 1.471 0 0 0-1.501-.651 1.462 1.462 0 0 0-.536.21z";

  // Shared crisp neutral dark obsidian surfaces so custom RGB accents NEVER cause IDE color bleed
  const DARK_NEUTRAL = {
    kind: "dark",
    vscodeTheme: "Reef Obsidian Dark",
    bg: "#090a0d",
    panel: "#0e1015",
    card: "#13161d",
    subcard: "#191d26",
    input: "#0c0e13",
    border: "#232833",
    borderHi: "#363e4f",
    text: "#e4e7ee",
    textBright: "#f8fafc",
    muted: "#8b93a3",
    codeBg: "#0c0e13",
    codeHd: "#141720",
    userBubble: "#161a24",
    userBorder: "#283042",
    ok: "#22c55e",
    warn: "#f59e0b",
    danger: "#ef4444",
    iconBg1: "#0d0f15",
  };

  const THEMES = {
    obsidian: {
      ...DARK_NEUTRAL,
      id: "obsidian",
      name: "Obsidian Blue",
      accent: "#2563eb",
      accentHover: "#1d4ed8",
      sky: "#93c5fd",
      skyBright: "#60a5fa",
      iconBg2: "#162036",
      iconRing: "#60a5fa",
      iconCore: "#ffffff",
    },
    emerald: {
      ...DARK_NEUTRAL,
      id: "emerald",
      name: "Emerald Void",
      accent: "#10b981",
      accentHover: "#059669",
      sky: "#6ee7b7",
      skyBright: "#34d399",
      iconBg2: "#102820",
      iconRing: "#34d399",
      iconCore: "#ecfdf5",
    },
    amethyst: {
      ...DARK_NEUTRAL,
      id: "amethyst",
      name: "Amethyst Dusk",
      accent: "#8b5cf6",
      accentHover: "#7c3aed",
      sky: "#c4b5fd",
      skyBright: "#a78bfa",
      iconBg2: "#201738",
      iconRing: "#a78bfa",
      iconCore: "#f5f3ff",
    },
    crimson: {
      ...DARK_NEUTRAL,
      id: "crimson",
      name: "Crimson Carbon",
      accent: "#e11d48",
      accentHover: "#be123c",
      sky: "#fda4af",
      skyBright: "#fb7185",
      danger: "#f43f5e",
      iconBg2: "#2d141d",
      iconRing: "#fb7185",
      iconCore: "#fff1f2",
    },
    amber: {
      ...DARK_NEUTRAL,
      id: "amber",
      name: "Amber Forge",
      accent: "#d97706",
      accentHover: "#b45309",
      sky: "#fcd34d",
      skyBright: "#fbbf24",
      iconBg2: "#2c210e",
      iconRing: "#fbbf24",
      iconCore: "#fffbeb",
    },
    daylight: {
      id: "daylight",
      name: "Daylight Paper",
      kind: "light",
      vscodeTheme: "Reef Daylight Paper",
      bg: "#f8fafc",
      panel: "#f1f5f9",
      card: "#ffffff",
      subcard: "#e2e8f0",
      input: "#ffffff",
      border: "#cbd5e1",
      borderHi: "#94a3b8",
      accent: "#2563eb",
      accentHover: "#1d4ed8",
      sky: "#1d4ed8",
      skyBright: "#2563eb",
      text: "#1e293b",
      textBright: "#0f172a",
      muted: "#64748b",
      codeBg: "#f1f5f9",
      codeHd: "#e2e8f0",
      userBubble: "#f1f5f9",
      userBorder: "#cbd5e1",
      ok: "#16a34a",
      warn: "#d97706",
      danger: "#dc2626",
      iconBg1: "#ffffff",
      iconBg2: "#e2e8f0",
      iconRing: "#2563eb",
      iconCore: "#0f172a",
    },
  };

  function clampByte(n) {
    return Math.max(0, Math.min(255, Math.round(n)));
  }

  function hexToRgb(hex) {
    const clean = String(hex || "").trim().replace(/^#/, "");
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }

  function rgbToHex(r, g, b) {
    return (
      "#" +
      [clampByte(r), clampByte(g), clampByte(b)]
        .map((v) => v.toString(16).padStart(2, "0"))
        .join("")
    );
  }

  function mixHex(hexA, hexB, t) {
    const a = hexToRgb(hexA);
    const b = hexToRgb(hexB);
    if (!a || !b) return hexA;
    return rgbToHex(
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t
    );
  }

  /**
   * Exact W3C WCAG 2.1 relative luminance [0.0 .. 1.0].
   */
  function relativeLuminance(hex) {
    const rgb = hexToRgb(hex);
    if (!rgb) return 0;
    const lin = rgb.map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  }

  const BG_QUICK_SWATCHES = [
    { name: "Obsidian Default", hex: "#090a0d", kind: "dark" },
    { name: "OLED Pitch", hex: "#000000", kind: "dark" },
    { name: "Midnight Navy", hex: "#0b1220", kind: "dark" },
    { name: "Deep Slate", hex: "#11161f", kind: "dark" },
    { name: "Cyber Pine", hex: "#0a1412", kind: "dark" },
    { name: "Warm Charcoal", hex: "#151311", kind: "dark" },
    { name: "Daylight Paper", hex: "#f8fafc", kind: "light" },
    { name: "Warm Ivory", hex: "#f6f1e7", kind: "light" },
    { name: "Mint Mist", hex: "#eef5f2", kind: "light" },
    { name: "Cool Lavender", hex: "#f3f2fa", kind: "light" },
  ];

  /**
   * Exact W3C WCAG 2.1 relative luminance contrast foreground for any RGB accent color.
   * Ensures buttons, send arrows, and badges remain 100% crisp even on Arctic Silver, White, Cyan, Lime, or Gold!
   */
  function contrastForeground(hex) {
    return relativeLuminance(hex) > 0.36 ? "#090a0d" : "#ffffff";
  }

  function resolveTheme(themeId, customAccent, customBg, uiStyle) {
    const base = THEMES[themeId] || THEMES.obsidian;
    const t = { ...base };
    t.uiStyle = String(uiStyle || "").trim().toLowerCase() === "pixel" ? "pixel" : "standard";

    // Optional custom background color (#RRGGBB) with automatic WCAG-AA Dark/Light surface ladder
    const bgRgb = hexToRgb(customBg);
    if (bgRgb) {
      const bgHex = rgbToHex(bgRgb[0], bgRgb[1], bgRgb[2]);
      const lum = relativeLuminance(bgHex);
      const isLightBg = lum > 0.42;
      t.customBg = bgHex;
      t.bg = bgHex;
      t.kind = isLightBg ? "light" : "dark";
      t.vscodeTheme = isLightBg ? "Reef Daylight Paper" : "Reef Obsidian Dark";
      if (isLightBg) {
        t.panel = mixHex(bgHex, "#0f172a", 0.045);
        t.card = mixHex(bgHex, "#ffffff", 0.65);
        t.subcard = mixHex(bgHex, "#0f172a", 0.09);
        t.input = mixHex(bgHex, "#ffffff", 0.76);
        t.border = mixHex(bgHex, "#0f172a", 0.18);
        t.borderHi = mixHex(bgHex, "#0f172a", 0.34);
        t.codeBg = mixHex(bgHex, "#0f172a", 0.05);
        t.codeHd = mixHex(bgHex, "#0f172a", 0.10);
        t.userBubble = mixHex(bgHex, "#0f172a", 0.055);
        t.userBorder = mixHex(bgHex, "#0f172a", 0.18);
        t.text = "#1e293b";
        t.textBright = "#0f172a";
        t.muted = "#526074";
        t.iconBg1 = "#ffffff";
        t.iconCore = "#0f172a";
        t.ok = "#16a34a";
        t.warn = "#d97706";
        t.danger = "#dc2626";
      } else {
        const isPureBlack = bgRgb[0] + bgRgb[1] + bgRgb[2] <= 12;
        t.panel = mixHex(bgHex, "#ffffff", isPureBlack ? 0.055 : 0.045);
        t.card = mixHex(bgHex, "#ffffff", isPureBlack ? 0.09 : 0.08);
        t.subcard = mixHex(bgHex, "#ffffff", isPureBlack ? 0.135 : 0.125);
        t.input = isPureBlack ? mixHex(bgHex, "#ffffff", 0.03) : mixHex(bgHex, "#000000", 0.14);
        t.border = mixHex(bgHex, "#ffffff", 0.16);
        t.borderHi = mixHex(bgHex, "#ffffff", 0.27);
        t.codeBg = isPureBlack ? "#050608" : mixHex(bgHex, "#000000", 0.18);
        t.codeHd = mixHex(bgHex, "#ffffff", 0.065);
        t.userBubble = mixHex(bgHex, "#ffffff", 0.09);
        t.userBorder = mixHex(bgHex, "#ffffff", 0.20);
        t.text = "#e4e7ee";
        t.textBright = "#f8fafc";
        t.muted = "#94a0b5";
        t.iconBg1 = mixHex(bgHex, "#000000", 0.10);
        t.iconCore = "#ffffff";
        t.ok = "#22c55e";
        t.warn = "#f59e0b";
        t.danger = "#ef4444";
      }
    }

    const accRgb = hexToRgb(customAccent);
    if (accRgb) {
      const hex = rgbToHex(accRgb[0], accRgb[1], accRgb[2]);
      t.accent = hex;
      t.accentHover = mixHex(hex, "#000000", 0.16);
      t.customAccent = hex;
    }
    t.skyBright = t.kind === "light" ? t.accent : mixHex(t.accent, "#ffffff", 0.22);
    t.sky = t.kind === "light" ? mixHex(t.accent, "#000000", 0.15) : mixHex(t.accent, "#ffffff", 0.42);
    t.iconRing = t.skyBright;
    t.iconBg2 = t.kind === "light" ? mixHex("#ffffff", t.accent, 0.12) : mixHex(t.bg, t.accent, 0.22);
    t.accentFg = contrastForeground(t.accent);
    return t;
  }

  /**
   * Builds VSCodium workbench.colorCustomizations matching the resolved theme.
   * Keeps ALL IDE chrome text & surfaces strictly neutral (zero color bleed onto OUTLINE/TIMELINE/workspace title)
   * while letting ONLY active indicators, buttons, badges, and Coral icons carry the RGB accent.
   */
  function buildVscodeColorCustomizations(theme) {
    const isLight = theme.kind === "light";
    const neutralHeaderFg = isLight ? "#334155" : "#cbd5e1";
    const neutralTitleFg = isLight ? "#0f172a" : "#e2e8f0";
    return {
      "focusBorder": isLight ? "#94a3b8" : "#475569",
      "editor.background": theme.bg,
      "editor.foreground": theme.text,
      "editorGutter.background": theme.bg,
      "sideBar.background": theme.panel,
      "sideBar.foreground": theme.text,
      "sideBar.border": theme.border,
      "sideBarTitle.foreground": neutralTitleFg,
      "sideBarSectionHeader.background": theme.panel,
      "sideBarSectionHeader.foreground": neutralHeaderFg,
      "sideBarSectionHeader.border": theme.border,
      "activityBar.background": theme.panel,
      "activityBar.foreground": neutralTitleFg,
      "activityBar.inactiveForeground": theme.muted,
      "activityBar.border": theme.border,
      "activityBar.activeBorder": theme.accent,
      "activityBarBadge.background": theme.accent,
      "activityBarBadge.foreground": theme.accentFg || "#ffffff",
      "titleBar.activeBackground": theme.panel,
      "titleBar.activeForeground": neutralTitleFg,
      "titleBar.inactiveBackground": theme.bg,
      "titleBar.inactiveForeground": theme.muted,
      "titleBar.border": theme.border,
      "editorGroupHeader.tabsBackground": theme.panel,
      "editorGroupHeader.tabsBorder": theme.border,
      "editorGroup.border": theme.border,
      "tab.activeBackground": theme.bg,
      "tab.activeForeground": neutralTitleFg,
      "tab.activeBorderTop": theme.accent,
      "tab.inactiveBackground": theme.panel,
      "tab.inactiveForeground": theme.muted,
      "tab.border": theme.border,
      "panel.background": theme.panel,
      "panel.border": theme.border,
      "panelTitle.activeBorder": theme.accent,
      "panelTitle.activeForeground": neutralTitleFg,
      "statusBar.background": theme.panel,
      "statusBar.foreground": theme.muted,
      "statusBar.border": theme.border,
      "statusBar.noFolderBackground": theme.panel,
      "statusBarItem.prominentBackground": theme.accent,
      "statusBarItem.prominentForeground": theme.accentFg || "#ffffff",
      "button.background": theme.accent,
      "button.foreground": theme.accentFg || "#ffffff",
      "button.hoverBackground": theme.accentHover,
      "badge.background": theme.accent,
      "badge.foreground": theme.accentFg || "#ffffff",
      "progressBar.background": theme.accent,
      "input.background": theme.input,
      "input.foreground": neutralTitleFg,
      "input.border": theme.border,
      "dropdown.background": theme.card,
      "dropdown.foreground": neutralTitleFg,
      "dropdown.border": theme.border,
      "list.activeSelectionBackground": isLight ? "#0f172a14" : "#ffffff14",
      "list.activeSelectionForeground": neutralTitleFg,
      "list.inactiveSelectionBackground": isLight ? "#0f172a0d" : "#ffffff0d",
      "list.hoverBackground": isLight ? "#e2e8f099" : "#ffffff0a",
      "list.highlightForeground": neutralTitleFg,
      "terminal.background": theme.bg,
      "terminal.foreground": theme.text,
    };
  }

  /**
   * Builds crisp Coral App Emblem SVG (squircle surface + hairline rim + exact coral silhouette in RGB accent).
   * Adapts dynamically to any theme preset or custom RGB color.
   */
  function buildAppIconSvg(theme, size = 56) {
    const t = theme || THEMES.obsidian;
    const isPixel = t.uiStyle === "pixel";
    const idSuffix =
      (t.id || "obs") +
      "_" +
      (isPixel ? "px_" : "") +
      size +
      "_" +
      String(t.accent || "").replace(/[^a-zA-Z0-9]/g, "");
    const rim = t.kind === "light" ? mixHex(t.borderHi, t.accent, 0.35) : mixHex(t.borderHi, t.accent, 0.45);
    const rx = isPixel ? 0 : 15;
    const sw = isPixel ? 2.4 : 1.6;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64" fill="none">
  <defs>
    <linearGradient id="cbg_${idSuffix}" x1="4" y1="4" x2="60" y2="60" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${t.iconBg2}"/>
      <stop offset="100%" stop-color="${t.iconBg1}"/>
    </linearGradient>
    <linearGradient id="ccor_${idSuffix}" x1="12" y1="10" x2="52" y2="54" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${t.iconRing}"/>
      <stop offset="100%" stop-color="${t.accent}"/>
    </linearGradient>
  </defs>
  <rect x="3" y="3" width="58" height="58" rx="${rx}" fill="url(#cbg_${idSuffix})" stroke="${rim}" stroke-width="${sw}"/>
  <g transform="translate(3.2 3.2) scale(1.44)">
    <path d="${CORAL_PATH_D}" fill="url(#ccor_${idSuffix})"/>
  </g>
</svg>`;
  }

  /**
   * Builds crisp 24x24 Activity Bar SVG coral icon tinted with the active RGB accent.
   */
  function buildActivityIconSvg(theme) {
    const t = theme || THEMES.obsidian;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" fill="none">
  <path d="${CORAL_PATH_D}" fill="${t.iconRing}"/>
</svg>`;
  }

  /**
   * Subtle coral watermark SVG for empty editor area (letterpress-dark/light.svg), tinted softly by active RGB theme.
   */
  function buildWatermarkSvg(isLight, theme) {
    const fill = theme && theme.accent ? theme.accent : (isLight ? "#0f172a" : "#b2b2b2");
    const opacity = isLight ? "0.14" : "0.16";
    return `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220" viewBox="0 0 40 40" fill="none">
  <path d="${CORAL_PATH_D}" fill="${fill}" fill-opacity="${opacity}"/>
</svg>`;
  }

  const api = {
    BRAND,
    CORAL_PATH_D,
    THEMES,
    THEME_LIST: Object.values(THEMES),
    BG_QUICK_SWATCHES,
    hexToRgb,
    rgbToHex,
    mixHex,
    relativeLuminance,
    contrastForeground,
    resolveTheme,
    buildVscodeColorCustomizations,
    buildAppIconSvg,
    buildActivityIconSvg,
    buildWatermarkSvg,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.ReefBrand = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
