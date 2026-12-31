/**
 * Reefy Native Full-IDE Free-Roaming Workbench Stage (`workbench.html` ES Module)
 * - 100% Pure DOM API (createElement + textContent + <canvas>, ZERO innerHTML -> passes Trusted Types!)
 * - Authentic 2D Pixel Speech Bubble (stepped pixel corners, stepped pixel tail, dynamic viewport clamping)
 * - Full Bilingual `{ vi, en }` speech bank + M2 menu synchronized with `mascot_lang` (`auto` | `vi` | `en`)
 * - 2D Obstacle-Aware Detour Pathfinding & Ghost-Through around Chat Popovers (#modelPopover, #permPopover,
 *   #historyDrawer, #slashMenu, #mentionMenu, #lightboxModal, #ctxHoverCard) & VSCodium Menus/Tooltips
 * - Explorer file-row & Editor line-number tracking + Offline `dead` collapse & online/double-click revive
 */
import { ReefCompanionEngine } from "./ReefCompanionEngine.mjs";

(function initReefyWorkbenchStage() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__reefyStageMounted) return;
  window.__reefyStageMounted = true;

  const STYLE_ID = "reefy-workbench-stage-style";
  const STAGE_ID = "reefyWorkbenchStage";

  const cssText = [
    "#reefyWorkbenchStage{position:fixed;inset:0;pointer-events:none;z-index:2400;overflow:hidden;user-select:none;--px-bg:#141926;--px-fg:#f1f5f9;--px-border:#4f5f82;--px-hi:rgba(255,255,255,0.14);--px-shadow:#07090e;--px-drop:rgba(0,0,0,0.68);}",
    "#reefyWorkbenchStage.reefy-light{--px-bg:#f8fafc;--px-fg:#0f172a;--px-border:#334155;--px-hi:rgba(255,255,255,0.9);--px-shadow:#1e293b;--px-drop:rgba(15,23,42,0.22);}",
    "#reefyWorkbenchStage.reefy-hidden{display:none!important;}",
    ".reefy-actor{position:fixed;left:0;top:0;pointer-events:auto;cursor:grab;touch-action:none;will-change:transform,opacity;transition:opacity 0.2s ease;display:flex;flex-direction:column;align-items:center;}",
    ".reefy-actor.reefy-dragging{cursor:grabbing;transition:none;}",
    ".reefy-actor.reefy-faded{opacity:0.35;pointer-events:none;}",
    ".reefy-actor.reefy-ghost{opacity:0.14;pointer-events:none;}",
    ".reefy-actor canvas{display:block;image-rendering:pixelated;image-rendering:crisp-edges;filter:drop-shadow(0 5px 12px rgba(0,0,0,0.48));}",
    "body.reef-style-pixel .reefy-actor canvas{filter:drop-shadow(3px 3px 0 rgba(0,0,0,0.64));}",

    /* Authentic 2D Stepped Pixel Speech Bubble */
    ".reefy-bubble{position:absolute;bottom:calc(100% + 12px);left:50%;transform:translateX(-50%) translateY(4px);max-width:276px;min-width:92px;width:max-content;padding:7px 13px;border-radius:0;background:var(--px-bg);color:var(--px-fg);font-family:'Cascadia Code','Consolas','Segoe UI',sans-serif;font-size:13.5px;font-weight:600;line-height:1.42;letter-spacing:0.01em;text-align:center;white-space:normal;word-break:break-word;border:none;box-shadow:0 -2px 0 0 var(--px-border),0 2px 0 0 var(--px-border),-2px 0 0 0 var(--px-border),2px 0 0 0 var(--px-border),0 -4px 0 -2px var(--px-shadow),0 4px 0 -2px var(--px-shadow),-4px 0 0 -2px var(--px-shadow),4px 0 0 -2px var(--px-shadow),inset 0 2px 0 0 var(--px-hi),inset 2px 0 0 0 var(--px-hi),inset 0 -2px 0 0 rgba(0,0,0,0.28),4px 4px 0 0 var(--px-drop);opacity:0;pointer-events:none;transition:opacity 0.14s steps(3,end),transform 0.14s steps(3,end);}",
    ".reefy-bubble::before{content:'';position:absolute;top:100%;left:50%;transform:translateX(-50%);width:10px;height:4px;background:var(--px-bg);box-shadow:-2px 0 0 0 var(--px-border),2px 0 0 0 var(--px-border),0 2px 0 0 var(--px-bg);}",
    ".reefy-bubble::after{content:'';position:absolute;top:calc(100% + 4px);left:50%;transform:translateX(-50%);width:4px;height:4px;background:var(--px-bg);box-shadow:-2px 0 0 0 var(--px-border),2px 0 0 0 var(--px-border),0 2px 0 0 var(--px-border),2px 2px 0 0 var(--px-drop);}",
    ".reefy-bubble.align-left::before{left:24px;transform:none;}",
    ".reefy-bubble.align-left::after{left:27px;transform:none;}",
    ".reefy-bubble.align-right::before{left:auto;right:24px;transform:none;}",
    ".reefy-bubble.align-right::after{left:auto;right:27px;transform:none;}",
    ".reefy-bubble.show{opacity:1;transform:translateX(-50%) translateY(0);}",
    ".reefy-bubble.show.align-left,.reefy-bubble.show.align-right{transform:translateX(0) translateY(0);}",
    "body.reef-style-pixel .reefy-bubble{--px-border:var(--reefy-accent,#ff3b7f);font-size:13px;}",

    /* Full-viewport click-outside catcher active ONLY while M2 menu is open */
    ".reefy-menu-backdrop{position:fixed;inset:0;z-index:2440;display:none;pointer-events:none;background:transparent;}",
    ".reefy-menu-backdrop.show{display:block;pointer-events:auto;}",

    ".reefy-menu{position:fixed;z-index:2450;min-width:194px;padding:5px;border-radius:10px;background:#13161d;border:1px solid #363e4f;box-shadow:0 14px 32px rgba(0,0,0,0.68);display:none;flex-direction:column;gap:2px;pointer-events:auto;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;}",
    ".reefy-menu.show{display:flex;}",
    "body.reef-style-pixel .reefy-menu{border-radius:0;border:2px solid var(--reefy-accent,#ff3b7f);box-shadow:4px 4px 0 rgba(0,0,0,0.74);font-family:'Cascadia Code','Consolas',monospace;}",
    ".reefy-menu-btn{display:flex;align-items:center;justify-content:space-between;width:100%;padding:6px 10px;border:none;border-radius:6px;background:transparent;color:#e6edf3;font-size:12.5px;text-align:left;cursor:pointer;}",
    ".reefy-menu-btn:hover{background:#232936;color:#ffffff;}",
    "body.reef-style-pixel .reefy-menu-btn{border-radius:0;font-family:inherit;font-size:12px;}",
    ".reefy-menu-sep{height:1px;background:#232936;margin:3px 4px;}",
    "body.reef-style-pixel .reefy-menu-sep{height:2px;background:#363e4f;}",
  ].join("\n");

  const styleEl = document.createElement("style");
  styleEl.id = STYLE_ID;
  styleEl.textContent = cssText;
  (document.head || document.documentElement).appendChild(styleEl);

  const stage = document.createElement("div");
  stage.id = STAGE_ID;
  stage.className = "reefy-hidden";

  const actor = document.createElement("div");
  actor.className = "reefy-actor";
  actor.setAttribute("aria-label", "Reefy Companion");

  const bubble = document.createElement("div");
  bubble.className = "reefy-bubble";
  actor.appendChild(bubble);

  const canvas = document.createElement("canvas");
  actor.appendChild(canvas);
  stage.appendChild(actor);

  const menuBackdrop = document.createElement("div");
  menuBackdrop.className = "reefy-menu-backdrop";
  stage.appendChild(menuBackdrop);

  const menu = document.createElement("div");
  menu.className = "reefy-menu";
  stage.appendChild(menu);

  function mountStageIntoBody() {
    if (document.body && !document.getElementById(STAGE_ID)) {
      document.body.appendChild(stage);
    }
  }
  if (document.body) mountStageIntoBody();
  else window.addEventListener("DOMContentLoaded", mountStageIntoBody);

  const REEFY_I18N = {
    vi: {
      welcome: [
        "Reefy sẵn sàng rồi! Hôm nay mình làm gì nào?",
        "Chat mới tinh! Giao việc cho Reefy đi~",
        "Reefy trực chiến đây, cứ hỏi thoải mái nhé!",
      ],
      poke: [
        "Ơi? Chọc Reefy có việc gì thế~",
        "Nhột nha! Cần Reefy soi file hay build không?",
        "Hửm? Gọi Reefy à~",
        "Á, chọc nhẹ thôi chứ!",
      ],
      pokeBusy: "Đang tập trung xử lý việc cho bạn nè!",
      pokeAnnoyed: [
        "Ấy ấy! Chọc nữa là Reefy dỗi đó!",
        "Chọc hoài à, chóng mặt quá! Tập trung code đi nào!",
        "Thôi chọc đi mà! Reefy quay mòng mòng luôn rồi!",
      ],
      feed: [
        "Măm taiyaki ngon quá~! Nạp đầy năng lượng!",
        "Taiyaki nóng hổi luôn, cảm ơn nhé~",
        "Ngon xỉu! Giờ code nhanh x2 luôn!",
      ],
      headpat: [
        "Hehe~ thích quá đi~",
        "Xoa đầu tiếp là Reefy làm việc sung lắm đó~",
        "Ehehe, cảm ơn nhé!",
      ],
      hover: [
        "Chuột phải để cho ăn hoặc xoa đầu Reefy nha~",
        "Đang ngó gì thế~?",
        "Sẵn sàng hỗ trợ!",
      ],
      revive: "Đang kết nối lại...",
      offline: "Ối... rớt mạng rồi! (nháy đúp khi có mạng lại)",
      online: "Có mạng lại rồi nè!",
      roamOn: "Tự do dạo quanh IDE: BẬT",
      roamOff: "Reefy ở cạnh khung chat nhé~",
      menu: {
        feed: "Cho ăn Taiyaki",
        headpat: "Xoa đầu",
        returnWelcome: "Về màn hình chào",
        returnChat: "Về khung Chat",
        pauseRoam: "Tạm dừng dạo quanh",
        enableRoam: "Bật dạo quanh IDE",
        customize: "Tùy chỉnh Reefy...",
        hide: "Ẩn Reefy (bật lại trong Settings)",
      },
      idle: {
        idle_tea: ["Làm ngụm trà nóng đã~", "Trà thơm ghê, nghỉ tay chút nhé~"],
        idle_read: ["Đọc chút tài liệu cho mở mang~", "Ngó qua spec trước khi code~"],
        interact_snack: ["Măm nhẹ miếng taiyaki đỡ đói~", "Nạp chút bánh cá lấy sức~"],
        idle_music: ["Bật lo-fi chill chill~", "Nhạc lên là ý tưởng tuôn trào~"],
        idle_stretch: ["Vươn vai giãn gân cốt nào~", "Ưỡn người cái cho đỡ mỏi!"],
        idle_sleep: ["Ngủ gật xíu... có việc cứ gọi nhé~", "Zzz... nạp pin nhẹ~"],
        expr_starry: ["Á! Tự nhiên nảy ra ý tưởng hay lắm!", "Sáng rực luôn!"],
        expr_smug: ["Cứ để Reefy lo, chuyện nhỏ~", "Code sạch bong, tự tin ghê~"],
      },
    },
    en: {
      welcome: [
        "Reefy is ready! What are we building today?",
        "Fresh chat! Hand me a task anytime~",
        "Reefy on standby, ask away!",
      ],
      poke: [
        "Hey? Need me to check a file or run a build?",
        "Tickles! What's up?",
        "Hmm? Calling Reefy~?",
        "Easy with the pokes!",
      ],
      pokeBusy: "Focused on your task right now!",
      pokeAnnoyed: [
        "Hey! Keep poking and I'll pout!",
        "Stop poking, I'm getting dizzy! Back to coding!",
        "Whoa, too many pokes!",
      ],
      feed: [
        "Yum! Warm taiyaki, energy refilled!",
        "Delicious taiyaki, thank you~",
        "Best snack ever! Ready to code 2x faster!",
      ],
      headpat: [
        "Hehe~ that feels nice~",
        "More headpats = 2x productivity boost~",
        "Ehehe, thanks!",
      ],
      hover: [
        "Right-click to feed or headpat me~",
        "Peeking at something~?",
        "Ready to help!",
      ],
      revive: "Reconnecting...",
      offline: "Oof... lost connection! (double-click to retry)",
      online: "Back online!",
      roamOn: "Free roaming: ON",
      roamOff: "Staying near Chat~",
      menu: {
        feed: "Feed Taiyaki",
        headpat: "Headpat",
        returnWelcome: "Return to Welcome Stage",
        returnChat: "Return to Chat",
        pauseRoam: "Pause Free Roaming",
        enableRoam: "Enable Free Roaming",
        customize: "Customize Reefy...",
        hide: "Hide Reefy (Settings to re-enable)",
      },
      idle: {
        idle_tea: ["Sipping some warm tea~", "Nice tea break~"],
        idle_read: ["Reading up on docs~", "Skimming the spec~"],
        interact_snack: ["Quick taiyaki snack break~", "Refueling with taiyaki~"],
        idle_music: ["Lo-fi beats on~", "Vibing to lo-fi~"],
        idle_stretch: ["Big stretch~!", "Loosening up!"],
        idle_sleep: ["Quick power nap... call anytime~", "Zzz... recharging~"],
        expr_starry: ["Ooh! Just got a great idea!", "Sparkling bright!"],
        expr_smug: ["Leave it to Reefy, piece of cake~", "Clean code, feeling proud~"],
      },
    },
  };

  function pickLine(arr) {
    if (!Array.isArray(arr) || !arr.length) return "";
    return arr[Math.floor(Math.random() * arr.length)];
  }

  const cfg = {
    enabled: true,
    roaming: true,
    speechBubbles: true,
    skin: "techwear",
    hairStyle: "long_wave",
    cosmetics: [],
    scale: 1,
    lang: "auto",
    syncHairWithTheme: true,
    accentHex: "#2563eb",
    partColors: {},
    uiStyle: "standard",
    themeKind: "dark",
  };

  let effectiveLang = "vi";
  let ws = null;
  let wsPort = 0;
  let wsToken = "";
  let reconnectTimer = null;
  let bubbleTimer = null;
  let tempReactionTimer = null;
  let busy = false;
  let offline = false;
  let chatEmpty = true;
  let welcomeAnchor = null;
  let webviewObstructions = [];
  let evadingZoneRestore = null;
  let currentZone = "welcome";
  let manualPinUntil = 0;
  let lastHoverBubbleAt = 0;
  let lastIdleBubbleAt = 0;
  let lastWanderAt = Date.now();
  let nextWanderDelayMs = 26000;

  function activeLang() {
    if (cfg.lang === "vi" || cfg.lang === "en") return cfg.lang;
    return effectiveLang === "en" ? "en" : "vi";
  }

  function L() {
    return REEFY_I18N[activeLang()] || REEFY_I18N.vi;
  }

  const loc = {
    x: 0,
    y: 0,
    initialized: false,
    waypoints: [],
    speedPxPerSec: 440,
    hopPhase: 0,
    hopHeight: 0,
    dragging: false,
    dragOffsetX: 0,
    dragOffsetY: 0,
    lastFrameTs: 0,
    rafId: null,
  };

  function sendWs(obj) {
    try {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(obj));
      }
    } catch {}
  }

  function resolveMascotPx(raw) {
    const n = Number(raw);
    if (n === 2) return 202;
    if (!Number.isFinite(n) || n <= 1) return 102;
    return Math.max(64, Math.min(240, Math.round(n)));
  }

  function actorSize() {
    return resolveMascotPx(cfg.scale);
  }

  function repositionBubbleToViewport() {
    if (!bubble.classList.contains("show")) return;
    const vw = window.innerWidth || 1280;
    const sz = actorSize();
    const bw = Math.min(276, Math.max(110, bubble.offsetWidth || 200));
    const center = loc.x + sz / 2;
    bubble.classList.remove("align-left", "align-right");
    if (center - bw / 2 < 10) {
      bubble.style.left = Math.max(-loc.x + 10, 0) + "px";
      bubble.style.right = "auto";
      bubble.classList.add("align-left");
    } else if (center + bw / 2 > vw - 10) {
      const overhang = loc.x + sz - (vw - 10);
      bubble.style.left = "auto";
      bubble.style.right = Math.max(0, Math.round(overhang)) + "px";
      bubble.classList.add("align-right");
    } else {
      bubble.style.left = "50%";
      bubble.style.right = "auto";
    }
  }

  function showBubble(text, ms = 3600) {
    if (!cfg.enabled || !cfg.speechBubbles) {
      bubble.classList.remove("show");
      return;
    }
    const clean = String(text || "").trim();
    if (!clean) {
      bubble.classList.remove("show");
      return;
    }
    bubble.textContent = clean.length > 110 ? clean.slice(0, 109) + "…" : clean;
    bubble.classList.add("show");
    repositionBubbleToViewport();
    if (bubbleTimer) clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => bubble.classList.remove("show"), ms);
  }

  function playTemporaryReaction(stateName, line, ms = 2600) {
    if (offline) return;
    if (tempReactionTimer) clearTimeout(tempReactionTimer);
    engine.setState(stateName);
    if (line) showBubble(line, ms);
    tempReactionTimer = setTimeout(() => {
      tempReactionTimer = null;
      if (!busy && !offline) {
        engine.setState("idle_stand", true);
      }
    }, ms);
  }

  const assetsBaseUrl = new URL("./assets", import.meta.url).href;
  const engine = new ReefCompanionEngine(canvas, {
    assetsBaseUrl,
    scale: 1,
    skin: cfg.skin,
    hairStyle: cfg.hairStyle,
    accentHex: cfg.accentHex,
    syncHairWithTheme: cfg.syncHairWithTheme,
    cosmetics: cfg.cosmetics,
    autoIdle: true,
    onPoke: (pokeCount) => {
      if (busy) {
        showBubble(L().pokeBusy, 2200);
        return;
      }
      const moods = ["expr_shocked", "expr_shy", "expr_confused", "expr_smug"];
      const mood = moods[(Math.max(1, Number(pokeCount || 1)) - 1) % moods.length];
      playTemporaryReaction(mood, pickLine(L().poke), 2200);
      sendWs({ type: "gesture", gesture: "poke", count: pokeCount || 1 });
    },
    onHoverStart: () => {
      if (busy || offline || loc.dragging) return;
      const now = Date.now();
      if (now - lastHoverBubbleAt > 18000 && !bubble.classList.contains("show")) {
        lastHoverBubbleAt = now;
        showBubble(pickLine(L().hover), 2100);
      }
    },
    onPokeAnnoyed: () => {
      playTemporaryReaction("expr_annoyed", pickLine(L().pokeAnnoyed), 2800);
      sendWs({ type: "gesture", gesture: "poke_annoyed" });
    },
    onRevive: () => {
      showBubble(L().revive, 2800);
      sendWs({ type: "reviveDaemon" });
    },
    onIdleTransition: (nextState) => {
      if (busy || offline || loc.dragging) return;
      const now = Date.now();
      const pool = L().idle[nextState];
      if (pool && now - lastIdleBubbleAt > 15000 && Math.random() < 0.65) {
        lastIdleBubbleAt = now;
        showBubble(pickLine(pool), 2800);
      }
    },
  });

  function queryRect(sel) {
    const el = document.querySelector(sel);
    if (!el || typeof el.getBoundingClientRect !== "function") return null;
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 20) return null;
    return r;
  }

  function getStatusBarTop() {
    const sb = queryRect(".monaco-workbench .part.statusbar");
    return sb ? sb.top : (window.innerHeight || 800) - 22;
  }

  function clampPoint(x, y) {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const sz = actorSize();
    const floorY = Math.min(vh - sz - 2, getStatusBarTop() - sz + 4);
    return {
      x: Math.max(6, Math.min(Math.round(x), Math.max(6, vw - sz - 6))),
      y: Math.max(36, Math.min(Math.round(y), Math.max(36, floorY))),
    };
  }

  // ===================== 2D Obstacle-Aware Detour Pathfinding =====================

  const WORKBENCH_OBSTACLE_SELECTORS = [
    ".monaco-workbench .quick-input-widget",
    ".monaco-workbench .context-view .monaco-menu-container",
    ".monaco-workbench .suggest-widget.visible",
    ".monaco-workbench .monaco-hover:not(.hidden)",
    ".monaco-workbench .parameter-hints-widget.visible",
    ".monaco-workbench .monaco-dialog-box",
    ".monaco-workbench .notifications-toasts.visible",
  ];

  function collectActiveObstacles() {
    const obs = [];
    const pad = 8;
    const wv =
      queryRect(".monaco-workbench .part.auxiliarybar .webview") ||
      queryRect(".monaco-workbench .part.auxiliarybar iframe") ||
      queryRect(".monaco-workbench .part.auxiliarybar");
    if (wv && Array.isArray(webviewObstructions)) {
      for (const r of webviewObstructions) {
        const left = wv.left + wv.width * Number(r.x1 || 0);
        const top = wv.top + wv.height * Number(r.y1 || 0);
        const right = wv.left + wv.width * Number(r.x2 || 0);
        const bottom = wv.top + wv.height * Number(r.y2 || 0);
        if (right - left > 12 && bottom - top > 12) {
          obs.push({
            id: r.id || "wv_popup",
            kind: r.kind || "popover",
            left: left - pad,
            top: top - pad,
            right: right + pad,
            bottom: bottom + pad,
          });
        }
      }
    }
    for (const sel of WORKBENCH_OBSTACLE_SELECTORS) {
      const nodes = document.querySelectorAll(sel);
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        const st = window.getComputedStyle ? window.getComputedStyle(el) : null;
        if (st && (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) < 0.05)) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 16 && r.height > 16) {
          obs.push({
            id: sel,
            kind: sel.includes("dialog") ? "modal" : "popover",
            left: r.left - pad,
            top: r.top - pad,
            right: r.right + pad,
            bottom: r.bottom + pad,
          });
        }
      }
    }
    return obs;
  }

  function actorOverlapsRect(ax, ay, sz, r) {
    // Inner torso hit-box (12% inset so edges feel natural rather than overly twitchy)
    const inset = Math.round(sz * 0.12);
    return ax + sz - inset > r.left && ax + inset < r.right && ay + sz - inset > r.top && ay + inset < r.bottom;
  }

  function pointInsideAnyObstacle(ax, ay, sz, obstacles) {
    for (let i = 0; i < obstacles.length; i++) {
      if (actorOverlapsRect(ax, ay, sz, obstacles[i])) return obstacles[i];
    }
    return null;
  }

  // Liang-Barsky segment vs expanded AABB intersection test
  function segmentIntersectsExpandedObs(x1, y1, x2, y2, sz, r) {
    const minX = r.left - sz * 0.88;
    const maxX = r.right - sz * 0.12;
    const minY = r.top - sz * 0.88;
    const maxY = r.bottom - sz * 0.12;
    const dx = x2 - x1;
    const dy = y2 - y1;
    let t0 = 0;
    let t1 = 1;
    const p = [-dx, dx, -dy, dy];
    const q = [x1 - minX, maxX - x1, y1 - minY, maxY - y1];
    for (let i = 0; i < 4; i++) {
      if (Math.abs(p[i]) < 1e-6) {
        if (q[i] < 0) return false;
      } else {
        const t = q[i] / p[i];
        if (p[i] < 0) {
          if (t > t1) return false;
          if (t > t0) t0 = t;
        } else {
          if (t < t0) return false;
          if (t < t1) t1 = t;
        }
      }
    }
    return t0 <= t1;
  }

  function findEscapeSpotForObstacle(ax, ay, sz, obs, allObstacles) {
    const vw = window.innerWidth || 1280;
    const floorY = getStatusBarTop() - sz + 4;
    const aux = queryRect(".monaco-workbench .part.auxiliarybar");
    const candidates = [];
    // 1. Perch cleanly RIGHT ON TOP of the popup (keeps model rows & bottom composer 100% clear)
    const topY = obs.top - sz - 2;
    if (topY >= 40) {
      const prefX = Math.max(obs.left + 8, Math.min(ax, obs.right - sz - 8));
      candidates.push({ pt: clampPoint(prefX, topY), bonus: -160 });
      candidates.push({ pt: clampPoint(obs.left + (obs.right - obs.left) / 2 - sz / 2, topY), bonus: -155 });
    }
    // 2. Step cleanly to the LEFT outside the popup (into open Editor margin)
    const leftX = obs.left - sz - 10;
    if (leftX >= 10) {
      candidates.push({ pt: clampPoint(leftX, Math.min(floorY, Math.max(40, ay))), bonus: -90 });
      candidates.push({ pt: clampPoint(leftX, Math.min(floorY, Math.max(40, obs.bottom - sz))), bonus: -85 });
    }
    // 3. Step cleanly to the RIGHT outside the popup
    const rightX = obs.right + 10;
    if (rightX <= vw - sz - 10) {
      candidates.push({ pt: clampPoint(rightX, Math.min(floorY, Math.max(40, ay))), bonus: -60 });
    }
    // 4. Below the popup ONLY if outside the Chat composer zone (bottom ~145px of auxiliarybar)
    const botY = obs.bottom + 8;
    const hitsChatComposer = !!(aux && ax + sz * 0.5 >= aux.left - 12 && botY + sz > aux.bottom - 145);
    if (botY <= floorY && !hitsChatComposer) {
      candidates.push({ pt: clampPoint(ax, botY), bonus: 0 });
    }

    let best = null;
    let bestScore = Infinity;
    for (const entry of candidates) {
      const c = entry.pt;
      if (pointInsideAnyObstacle(c.x, c.y, sz, allObstacles)) continue;
      const dist = Math.hypot(c.x - ax, c.y - ay);
      const score = dist + entry.bonus;
      if (score < bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  }

  function routeAroundObstacles(sx, sy, dx, dy, sz, obstacles) {
    if (!obstacles || !obstacles.length) {
      return [{ x: dx, y: dy, hop: Math.abs(dy - sy) > 18 }];
    }
    const blockers = obstacles.filter((o) => segmentIntersectsExpandedObs(sx, sy, dx, dy, sz, o));
    if (!blockers.length) {
      return [{ x: dx, y: dy, hop: Math.abs(dy - sy) > 18 }];
    }
    const ob = blockers[0];
    const vw = window.innerWidth || 1280;
    const floorY = getStatusBarTop() - sz + 4;
    const margin = 10;
    const paths = [];

    // Candidate 1: Detour OVER the top of obstacle
    const overY = ob.top - sz - margin;
    if (overY >= 38) {
      const p1 = clampPoint(sx, overY);
      const p2 = clampPoint(dx, overY);
      paths.push([
        { x: p1.x, y: p1.y, hop: true },
        { x: p2.x, y: p2.y, hop: false },
        { x: dx, y: dy, hop: Math.abs(dy - overY) > 18 },
      ]);
    }
    // Candidate 2: Detour AROUND the LEFT edge of obstacle
    const leftX = ob.left - sz - margin;
    if (leftX >= 8) {
      const p1 = clampPoint(leftX, sy);
      const p2 = clampPoint(leftX, dy);
      paths.push([
        { x: p1.x, y: p1.y, hop: false },
        { x: p2.x, y: p2.y, hop: Math.abs(dy - sy) > 18 },
        { x: dx, y: dy, hop: false },
      ]);
    }
    // Candidate 3: Detour AROUND the RIGHT edge of obstacle
    const rightX = ob.right + margin;
    if (rightX <= vw - sz - 8) {
      const p1 = clampPoint(rightX, sy);
      const p2 = clampPoint(rightX, dy);
      paths.push([
        { x: p1.x, y: p1.y, hop: false },
        { x: p2.x, y: p2.y, hop: Math.abs(dy - sy) > 18 },
        { x: dx, y: dy, hop: false },
      ]);
    }
    // Candidate 4: Detour UNDER the bottom of obstacle
    const underY = ob.bottom + margin;
    if (underY <= floorY) {
      const p1 = clampPoint(sx, underY);
      const p2 = clampPoint(dx, underY);
      paths.push([
        { x: p1.x, y: p1.y, hop: true },
        { x: p2.x, y: p2.y, hop: false },
        { x: dx, y: dy, hop: Math.abs(dy - underY) > 18 },
      ]);
    }

    let bestPath = null;
    let bestLen = Infinity;
    for (const cand of paths) {
      let clear = true;
      let px = sx;
      let py = sy;
      let total = 0;
      for (const wp of cand) {
        if (segmentIntersectsExpandedObs(px, py, wp.x, wp.y, sz, ob)) {
          clear = false;
          break;
        }
        total += Math.hypot(wp.x - px, wp.y - py);
        px = wp.x;
        py = wp.y;
      }
      if (clear && total < bestLen) {
        bestLen = total;
        bestPath = cand;
      }
    }
    if (bestPath) {
      // Remove redundant near-zero segments
      const cleaned = [];
      let lx = sx;
      let ly = sy;
      for (const wp of bestPath) {
        if (Math.hypot(wp.x - lx, wp.y - ly) > 8) {
          cleaned.push(wp);
          lx = wp.x;
          ly = wp.y;
        }
      }
      if (cleaned.length) return cleaned;
    }
    return [{ x: dx, y: dy, hop: Math.abs(dy - sy) > 18 }];
  }

  function evadeObstaclesNow() {
    if (!cfg.enabled || loc.dragging || !loc.initialized) return;
    const sz = actorSize();
    const obstacles = collectActiveObstacles();
    if (!obstacles.length) {
      actor.classList.remove("reefy-ghost");
      if (evadingZoneRestore && !busy && !loc.waypoints.length) {
        const restoreZ = evadingZoneRestore;
        evadingZoneRestore = null;
        moveToZone(restoreZ, { force: true });
      }
      return;
    }

    // Check if current destination (or resting position) hits any active obstacle
    const activeTarget = loc.waypoints.length ? loc.waypoints[loc.waypoints.length - 1] : { x: loc.x, y: loc.y };
    const hitNow = pointInsideAnyObstacle(loc.x, loc.y, sz, obstacles);
    const hitDest = pointInsideAnyObstacle(activeTarget.x, activeTarget.y, sz, obstacles);

    if (hitDest) {
      const escape = findEscapeSpotForObstacle(loc.x, loc.y, sz, hitDest, obstacles);
      if (escape && hitDest.kind !== "modal") {
        if (!evadingZoneRestore) evadingZoneRestore = currentZone;
        loc.waypoints = routeAroundObstacles(loc.x, loc.y, escape.x, escape.y, sz, obstacles.filter((o) => o !== hitDest));
      } else {
        // Fullscreen / modal overlay with no clear escape -> ghost transparent click-through
        actor.classList.add("reefy-ghost");
        return;
      }
    } else if (loc.waypoints.length > 0) {
      // Mid-walk and a popup just opened in our path -> dynamically reroute around it!
      const dest = loc.waypoints[loc.waypoints.length - 1];
      const nextWp = loc.waypoints[0];
      if (obstacles.some((o) => segmentIntersectsExpandedObs(loc.x, loc.y, nextWp.x, nextWp.y, sz, o))) {
        loc.waypoints = routeAroundObstacles(loc.x, loc.y, dest.x, dest.y, sz, obstacles);
      }
    }

    // While physically overlapping an obstacle (e.g. mid-escape hop), stay transparent & click-through!
    actor.classList.toggle("reefy-ghost", !!hitNow);
  }

  // ===================== Zone Anchors & Explorer/Editor Target Tracking =====================

  function computeWelcomeAnchor() {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const sz = actorSize();
    const wv =
      queryRect(".monaco-workbench .part.auxiliarybar .webview") ||
      queryRect(".monaco-workbench .part.auxiliarybar iframe") ||
      queryRect(".monaco-workbench .part.auxiliarybar");
    if (wv) {
      if (
        welcomeAnchor &&
        Number.isFinite(welcomeAnchor.cxRatio) &&
        Number.isFinite(welcomeAnchor.cyRatio)
      ) {
        const ax = wv.left + wv.width * welcomeAnchor.cxRatio - sz / 2;
        const ay = wv.top + wv.height * welcomeAnchor.cyRatio - sz / 2;
        return clampPoint(ax, ay);
      }
      const usableH = Math.max(160, wv.height - 155);
      return clampPoint(wv.left + wv.width * 0.5 - sz / 2, wv.top + 44 + usableH * 0.45 - sz / 2);
    }
    return clampPoint(vw - sz - 120, vh * 0.42 - sz / 2);
  }

  function findExplorerFileRowRect(targetFile) {
    if (!targetFile) return null;
    const want = String(targetFile).trim().toLowerCase();
    if (!want) return null;
    const rows = document.querySelectorAll(".monaco-workbench .part.sidebar .monaco-list-row");
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const aria = String(row.getAttribute("aria-label") || "").toLowerCase();
      const txt = String(row.textContent || "").trim().toLowerCase();
      if (aria.startsWith(want) || txt === want || txt.startsWith(want + " ") || aria.includes("/" + want) || aria.includes("\\" + want)) {
        const r = row.getBoundingClientRect();
        if (r.width > 12 && r.height > 8 && r.top >= 28 && r.bottom <= (window.innerHeight || 900) - 20) {
          return r;
        }
      }
    }
    return null;
  }

  function findEditorLineRect(targetLine) {
    const ed = queryRect(".monaco-workbench .part.editor");
    if (!ed) return null;
    const lnNum = Number(targetLine || 0);
    if (lnNum > 0) {
      const nums = document.querySelectorAll(".monaco-workbench .part.editor .monaco-editor .line-numbers");
      let best = null;
      let bestDiff = Infinity;
      for (let i = 0; i < nums.length; i++) {
        const el = nums[i];
        const v = Number(String(el.textContent || "").trim());
        if (!Number.isFinite(v)) continue;
        const diff = Math.abs(v - lnNum);
        if (diff < bestDiff) {
          const r = el.getBoundingClientRect();
          if (r.height > 6 && r.top >= ed.top && r.bottom <= ed.bottom) {
            bestDiff = diff;
            best = r;
            if (diff === 0) break;
          }
        }
      }
      if (best) return best;
    }
    return null;
  }

  function computeZoneAnchor(zone, sidePref = "right", target = null) {
    const vw = window.innerWidth || 1280;
    const sz = actorSize();
    const floorY = getStatusBarTop() - sz + 4;
    const aux = queryRect(".monaco-workbench .part.auxiliarybar");
    const side = queryRect(".monaco-workbench .part.sidebar");
    const ed = queryRect(".monaco-workbench .part.editor");
    const panel = queryRect(".monaco-workbench .part.panel");

    if (zone === "welcome") {
      return computeWelcomeAnchor();
    }
    if (zone === "explorer") {
      if (side && side.width >= 30) {
        const rowRect = target && target.file ? findExplorerFileRowRect(target.file) : null;
        if (rowRect) {
          const px = Math.min(side.right - sz * 0.4, rowRect.right - sz * 0.65);
          const py = rowRect.top + rowRect.height / 2 - sz * 0.68;
          return clampPoint(px, py);
        }
        const px = sidePref === "left" ? side.left + 8 : side.right - sz - 10;
        const midY = side.top + Math.min(200, Math.max(44, side.height * 0.3));
        return clampPoint(px, Math.min(floorY, midY));
      }
      // Fallback if Explorer sidebar is collapsed -> walk to left Activity Bar edge
      return clampPoint(56, Math.min(floorY, Math.max(60, (window.innerHeight || 800) * 0.3)));
    }
    if (zone === "editor" && ed) {
      const lineRect = target && target.line ? findEditorLineRect(target.line) : null;
      const px = sidePref === "left" ? ed.left + 16 : ed.right - sz - 26;
      if (lineRect) {
        const py = lineRect.top + lineRect.height / 2 - sz * 0.65;
        return clampPoint(px, Math.min(floorY, py));
      }
      const py = panel ? Math.min(ed.bottom - sz - 2, panel.top - sz + 4) : Math.min(floorY, ed.bottom - sz - 4);
      return clampPoint(px, py);
    }
    if (zone === "panel") {
      if (panel) {
        return clampPoint(panel.right - sz - 26, panel.top - sz + 6);
      }
      if (ed) {
        return clampPoint(ed.left + ed.width * 0.5 - sz / 2, floorY);
      }
    }
    if (zone === "statusbar") {
      const midX = ed ? ed.left + ed.width * 0.5 - sz / 2 : vw * 0.45;
      return clampPoint(midX, floorY);
    }
    if (aux) {
      return clampPoint(aux.right - sz - 16, aux.bottom - sz - 138);
    }
    return clampPoint(vw - sz - 24, floorY - 120);
  }

  function moveToZone(zone, opts = {}) {
    const force = !!opts.force;
    const workZone = !!opts.workZone;
    const snap = !!opts.snap;
    const effectiveZone = !cfg.roaming && !force && zone !== "welcome" ? (chatEmpty && !busy ? "welcome" : "chat") : zone;
    currentZone = effectiveZone;
    if (!force && !workZone && Date.now() < manualPinUntil) return;
    const sz = actorSize();
    const obstacles = collectActiveObstacles();
    let dest = computeZoneAnchor(effectiveZone, opts.sidePref || "right", opts.target || null);
    const destHit = pointInsideAnyObstacle(dest.x, dest.y, sz, obstacles);
    if (destHit && destHit.kind !== "modal") {
      const safe = findEscapeSpotForObstacle(dest.x, dest.y, sz, destHit, obstacles);
      if (safe) dest = safe;
    }
    if (!loc.initialized || snap) {
      loc.x = dest.x;
      loc.y = dest.y;
      loc.waypoints = [];
      loc.initialized = true;
      engine.setFacing(effectiveZone === "welcome" ? 1 : loc.x > (window.innerWidth || 1280) * 0.65 ? -1 : 1);
      applyActorTransform();
      return;
    }
    const dist = Math.hypot(dest.x - loc.x, dest.y - loc.y);
    if (dist < 10) return;

    // Obstacle-Aware Detour Routing!
    const routed = routeAroundObstacles(loc.x, loc.y, dest.x, dest.y, sz, obstacles);
    if (routed.length > 1 || opts.target || Math.abs(dest.x - loc.x) <= 220) {
      loc.waypoints = routed;
      return;
    }
    const floorY = getStatusBarTop() - sz + 4;
    if (Math.abs(dest.x - loc.x) > 220 && (loc.y < floorY - 24 || dest.y < floorY - 24)) {
      const wps = [];
      if (loc.y < floorY - 24) wps.push({ x: loc.x, y: floorY, hop: true });
      wps.push({ x: dest.x, y: floorY, hop: false });
      if (dest.y < floorY - 24) wps.push({ x: dest.x, y: dest.y, hop: true });
      loc.waypoints = wps;
    } else {
      loc.waypoints = routed;
    }
  }

  function applyActorTransform() {
    const rx = Math.round(loc.x);
    const ry = Math.round(loc.y - loc.hopHeight);
    actor.style.transform = `translate3d(${rx}px, ${ry}px, 0)`;
    repositionBubbleToViewport();
  }

  function tickLocomotion(now) {
    if (!cfg.enabled) {
      loc.rafId = null;
      return;
    }
    loc.rafId = requestAnimationFrame(tickLocomotion);
    const dt = Math.min(0.05, (now - (loc.lastFrameTs || now)) / 1000);
    loc.lastFrameTs = now;

    if (!loc.dragging && loc.waypoints.length > 0) {
      const wp = loc.waypoints[0];
      const dx = wp.x - loc.x;
      const dy = wp.y - loc.y;
      const dist = Math.hypot(dx, dy);
      if (Math.abs(dx) > 2) engine.setFacing(dx < 0 ? -1 : 1);
      engine.setWalking(true);

      const step = loc.speedPxPerSec * dt;
      if (dist <= step + 1) {
        loc.x = wp.x;
        loc.y = wp.y;
        loc.hopHeight = 0;
        loc.hopPhase = 0;
        loc.waypoints.shift();
        if (loc.waypoints.length === 0) {
          engine.setWalking(false);
          if (currentZone === "welcome") {
            engine.setFacing(1);
          } else {
            const vw = window.innerWidth || 1280;
            engine.setFacing(loc.x > vw * 0.65 ? -1 : 1);
          }
          // Re-check ghost state once arrived outside obstacle
          const obs = collectActiveObstacles();
          actor.classList.toggle("reefy-ghost", !!pointInsideAnyObstacle(loc.x, loc.y, actorSize(), obs));
        }
      } else {
        loc.x += (dx / dist) * step;
        loc.y += (dy / dist) * step;
        if (wp.hop) {
          loc.hopPhase = Math.min(1, loc.hopPhase + dt * 3.2);
          loc.hopHeight = Math.sin(loc.hopPhase * Math.PI) * 16;
        } else {
          loc.hopHeight = Math.abs(Math.sin(now / 75)) * 2.5;
        }
      }
      applyActorTransform();
    } else if (!loc.dragging) {
      engine.setWalking(false);
      if (
        cfg.roaming &&
        !chatEmpty &&
        !busy &&
        !offline &&
        Date.now() > manualPinUntil &&
        Date.now() - lastWanderAt >= nextWanderDelayMs
      ) {
        lastWanderAt = Date.now();
        nextWanderDelayMs = 24000 + Math.floor(Math.random() * 16000);
        const candidates = ["chat", "editor", "explorer", "statusbar"].filter((z) => z !== currentZone);
        const nextZone = candidates[Math.floor(Math.random() * candidates.length)] || "chat";
        moveToZone(nextZone, { sidePref: Math.random() < 0.5 ? "right" : "left" });
      }
    }
  }

  // Periodic Smart Auto-Dodge (active obstacles + Monaco typing cursor)
  setInterval(() => {
    if (!cfg.enabled || loc.dragging || !loc.initialized) return;
    evadeObstaclesNow();

    const sz = actorSize();
    const cx = loc.x + sz / 2;
    const cy = loc.y + sz / 2;
    const cursorEl = document.querySelector(".monaco-editor.focused .cursor");
    if (cursorEl && typeof cursorEl.getBoundingClientRect === "function") {
      const cr = cursorEl.getBoundingClientRect();
      if (cr.width > 0 && cr.height > 0) {
        const dist = Math.hypot(cr.left - cx, cr.top - cy);
        if (dist < 100) {
          if (cfg.roaming && Date.now() > manualPinUntil && currentZone === "editor") {
            const ed = queryRect(".monaco-workbench .part.editor");
            if (ed) {
              const goLeft = cr.left > ed.left + ed.width * 0.5;
              moveToZone("editor", { sidePref: goLeft ? "left" : "right" });
            }
          }
          actor.classList.add("reefy-faded");
          return;
        }
      }
    }
    actor.classList.remove("reefy-faded");
  }, 280);

  // Silent Drag & Drop Pinning
  let dragStartPos = null;
  actor.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    hideMenu();
    dragStartPos = { x: ev.clientX, y: ev.clientY, origX: loc.x, origY: loc.y };
    loc.dragOffsetX = ev.clientX - loc.x;
    loc.dragOffsetY = ev.clientY - loc.y;
  });
  window.addEventListener("pointermove", (ev) => {
    if (!dragStartPos) return;
    const moved = Math.hypot(ev.clientX - dragStartPos.x, ev.clientY - dragStartPos.y);
    if (!loc.dragging && moved > 6) {
      loc.dragging = true;
      loc.waypoints = [];
      engine.setWalking(false);
      actor.classList.add("reefy-dragging");
    }
    if (loc.dragging) {
      const clamped = clampPoint(ev.clientX - loc.dragOffsetX, ev.clientY - loc.dragOffsetY);
      loc.x = clamped.x;
      loc.y = clamped.y;
      loc.hopHeight = 0;
      applyActorTransform();
    }
  });
  window.addEventListener("pointerup", () => {
    if (!dragStartPos) return;
    const wasDragging = loc.dragging;
    dragStartPos = null;
    loc.dragging = false;
    actor.classList.remove("reefy-dragging");
    if (wasDragging) {
      manualPinUntil = Date.now() + 60000;
      lastWanderAt = Date.now();
    }
  });

  // Streamlined Bilingual M2 Right-Click Menu (ONLY Feed & Headpat + navigation/settings)
  function hideMenu() {
    menu.classList.remove("show");
    menuBackdrop.classList.remove("show");
  }
  function buildMenuItem(label, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "reefy-menu-btn";
    b.textContent = label;
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      hideMenu();
      onClick();
    });
    return b;
  }
  function addMenuSep() {
    const sep = document.createElement("div");
    sep.className = "reefy-menu-sep";
    menu.appendChild(sep);
  }
  menuBackdrop.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    hideMenu();
  });
  menuBackdrop.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    hideMenu();
  });
  actor.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const ml = L().menu;
    while (menu.firstChild) menu.removeChild(menu.firstChild);
    menu.appendChild(
      buildMenuItem(ml.feed, () => {
        playTemporaryReaction("interact_snack", pickLine(L().feed), 3200);
        sendWs({ type: "gesture", gesture: "feed" });
      })
    );
    menu.appendChild(
      buildMenuItem(ml.headpat, () => {
        playTemporaryReaction("interact_headpat", pickLine(L().headpat), 2800);
        sendWs({ type: "gesture", gesture: "headpat" });
      })
    );
    addMenuSep();
    menu.appendChild(
      buildMenuItem(chatEmpty ? ml.returnWelcome : ml.returnChat, () => {
        manualPinUntil = 0;
        moveToZone(chatEmpty ? "welcome" : "chat", { force: true });
      })
    );
    menu.appendChild(
      buildMenuItem(cfg.roaming ? ml.pauseRoam : ml.enableRoam, () => {
        const next = !cfg.roaming;
        cfg.roaming = next;
        sendWs({ type: "updateMascotConfig", patch: { mascot_roaming: next } });
        showBubble(next ? L().roamOn : L().roamOff, 2400);
      })
    );
    addMenuSep();
    menu.appendChild(
      buildMenuItem(ml.customize, () => {
        sendWs({ type: "openReefySettings" });
      })
    );
    menu.appendChild(
      buildMenuItem(ml.hide, () => {
        applyEnabled(false);
        sendWs({ type: "updateMascotConfig", patch: { mascot_enabled: false } });
      })
    );

    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const mx = Math.max(8, Math.min(ev.clientX, vw - 210));
    const my = Math.max(8, Math.min(ev.clientY - 90, vh - 235));
    menu.style.left = mx + "px";
    menu.style.top = my + "px";
    menuBackdrop.classList.add("show");
    menu.classList.add("show");
  });
  window.addEventListener(
    "pointerdown",
    (ev) => {
      if (menu.classList.contains("show") && !menu.contains(ev.target)) hideMenu();
    },
    true
  );
  window.addEventListener(
    "keydown",
    (ev) => {
      if (ev.key === "Escape" && menu.classList.contains("show")) hideMenu();
    },
    true
  );
  window.addEventListener("blur", hideMenu);
  document.addEventListener("visibilitychange", hideMenu);

  function applyUiStyle(uiStyle, themeKind, accentHex) {
    cfg.uiStyle = uiStyle === "pixel" ? "pixel" : "standard";
    if (themeKind) cfg.themeKind = themeKind;
    if (accentHex) cfg.accentHex = accentHex;
    if (document.body) {
      document.body.classList.toggle("reef-style-pixel", cfg.uiStyle === "pixel");
      document.body.dataset.reefUiStyle = cfg.uiStyle;
    }
    stage.classList.toggle("reefy-light", cfg.themeKind === "light");
    stage.style.setProperty("--reefy-accent", cfg.accentHex || "#2563eb");
  }

  function applyEnabled(enabled) {
    cfg.enabled = Boolean(enabled);
    stage.classList.toggle("reefy-hidden", !cfg.enabled);
    if (cfg.enabled) {
      mountStageIntoBody();
      engine.init().then(() => {
        if (!cfg.enabled) return;
        engine.start();
        if (!loc.initialized) {
          moveToZone(chatEmpty && !busy ? "welcome" : currentZone || "chat", { force: true, snap: true });
        }
        if (!loc.rafId) {
          loc.lastFrameTs = performance.now();
          loc.rafId = requestAnimationFrame(tickLocomotion);
        }
      });
    } else {
      hideMenu();
      bubble.classList.remove("show");
      engine.stop();
      if (loc.rafId) {
        cancelAnimationFrame(loc.rafId);
        loc.rafId = null;
      }
    }
  }

  function applyChatStage(msg) {
    const prevEmpty = chatEmpty;
    chatEmpty = !!msg.isEmpty;
    if (
      msg.anchor &&
      Number.isFinite(Number(msg.anchor.cxRatio)) &&
      Number.isFinite(Number(msg.anchor.cyRatio))
    ) {
      welcomeAnchor = {
        cxRatio: Number(msg.anchor.cxRatio),
        cyRatio: Number(msg.anchor.cyRatio),
      };
    }
    if (!cfg.enabled) return;
    if (chatEmpty && !busy) {
      manualPinUntil = 0;
      const snapNow = !loc.initialized || currentZone === "welcome";
      moveToZone("welcome", { force: true, snap: snapNow });
      if (!prevEmpty && !offline) {
        playTemporaryReaction("expr_happy", pickLine(L().welcome), 2800);
      }
    } else if (!chatEmpty && currentZone === "welcome") {
      manualPinUntil = 0;
      moveToZone("chat", { force: true });
    }
  }

  function applySnapshot(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.uiStyle !== undefined || msg.themeKind !== undefined || msg.accentHex !== undefined) {
      applyUiStyle(msg.uiStyle || cfg.uiStyle, msg.themeKind || cfg.themeKind, msg.accentHex || cfg.accentHex);
    }
    if (msg.effectiveLang === "vi" || msg.effectiveLang === "en") {
      effectiveLang = msg.effectiveLang;
    }
    if (Array.isArray(msg.obstructions)) {
      webviewObstructions = msg.obstructions;
      evadeObstaclesNow();
    }
    if (msg.chatEmpty !== undefined) {
      chatEmpty = Boolean(msg.chatEmpty);
    }
    if (msg.welcomeAnchor && typeof msg.welcomeAnchor === "object") {
      welcomeAnchor = msg.welcomeAnchor;
    }
    if (msg.config && typeof msg.config === "object") {
      const c = msg.config;
      if (c.mascot_roaming !== undefined) cfg.roaming = Boolean(c.mascot_roaming);
      if (c.mascot_speech_bubbles !== undefined) cfg.speechBubbles = Boolean(c.mascot_speech_bubbles);
      if (c.mascot_skin) cfg.skin = c.mascot_skin;
      if (c.mascot_hair) cfg.hairStyle = c.mascot_hair;
      if (c.mascot_lang) cfg.lang = c.mascot_lang;
      if (Array.isArray(c.mascot_cosmetics)) cfg.cosmetics = c.mascot_cosmetics;
      const prevScale = cfg.scale;
      if (c.mascot_scale !== undefined) cfg.scale = resolveMascotPx(c.mascot_scale);
      if (c.mascot_sync_theme !== undefined) cfg.syncHairWithTheme = Boolean(c.mascot_sync_theme);
      if (c.mascot_part_colors && typeof c.mascot_part_colors === "object") cfg.partColors = c.mascot_part_colors;
      engine.setMascotConfig({
        skin: cfg.skin,
        hairStyle: cfg.hairStyle,
        accentHex: cfg.accentHex,
        syncHairWithTheme: cfg.syncHairWithTheme,
        partColors: cfg.partColors,
        cosmetics: cfg.cosmetics,
        scale: cfg.scale,
      });
      if (c.mascot_enabled !== undefined) applyEnabled(c.mascot_enabled);
      if (prevScale !== cfg.scale && loc.initialized) {
        moveToZone(currentZone, { force: true, snap: true });
      }
    }
    if (msg.busy !== undefined) busy = Boolean(msg.busy);
    if (msg.offline !== undefined) {
      offline = Boolean(msg.offline);
      engine.setOffline(offline);
    }
    if (msg.state && !offline) {
      if (tempReactionTimer) {
        clearTimeout(tempReactionTimer);
        tempReactionTimer = null;
      }
      engine.setState(msg.state);
    }
    if (msg.zone && cfg.enabled) {
      const targetZone = msg.zone === "chat" && chatEmpty && !busy ? "welcome" : msg.zone;
      const target =
        msg.targetFile || msg.targetLine
          ? { file: msg.targetFile || "", line: Number(msg.targetLine || 0) }
          : null;
      moveToZone(targetZone, { force: !!msg.forceZone, workZone: !!msg.workZone || !!target, target });
    }
    if (msg.bubble) showBubble(msg.bubble, msg.bubbleMs || 3600);
  }

  // Native OS/Browser offline/online detection -> immediately collapse Reefy into `dead`
  window.addEventListener("offline", () => {
    offline = true;
    engine.setOffline(true);
    showBubble(L().offline, 6000);
  });
  window.addEventListener("online", () => {
    if (!offline) return;
    offline = false;
    engine.setOffline(false);
    showBubble(L().online, 2800);
  });

  function connectWs(port, token) {
    const p = Number(port);
    const t = String(token || "");
    if (!p || !t) return;
    if (ws && wsPort === p && wsToken === t && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    wsPort = p;
    wsToken = t;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    try {
      if (ws) ws.close();
    } catch {}
    try {
      ws = new WebSocket(`ws://127.0.0.1:${p}/?token=${encodeURIComponent(t)}`);
    } catch {
      return;
    }
    ws.addEventListener("open", () => {
      sendWs({ type: "stageReady", viewport: { w: window.innerWidth, h: window.innerHeight } });
    });
    ws.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data || "{}"));
        if (msg.type === "snapshot" || msg.type === "stateUpdate" || msg.type === "themeUpdate") {
          applySnapshot(msg);
        } else if (msg.type === "chatStage") {
          applyChatStage(msg);
        } else if (msg.type === "obstructions") {
          webviewObstructions = Array.isArray(msg.rects) ? msg.rects : [];
          evadeObstaclesNow();
        } else if (msg.type === "mascotAction") {
          if (tempReactionTimer) {
            clearTimeout(tempReactionTimer);
            tempReactionTimer = null;
          }
          if (msg.state && !offline) engine.setState(msg.state);
          if (msg.zone && cfg.enabled) {
            manualPinUntil = 0;
            moveToZone(msg.zone, { force: true });
          }
          if (msg.bubble) showBubble(msg.bubble, Number(msg.bubbleMs || 4600));
        } else if (msg.type === "roam") {
          if (msg.state && !offline) engine.setState(msg.state);
          if (msg.zone && cfg.enabled) moveToZone(msg.zone, { force: !!msg.force });
          if (msg.bubble) showBubble(msg.bubble, msg.bubbleMs || 3600);
        }
      } catch {}
    });
    ws.addEventListener("close", () => {
      ws = null;
      if (wsPort && wsToken) {
        reconnectTimer = setTimeout(() => connectWs(wsPort, wsToken), 2500);
      }
    });
  }

  window.addEventListener("resize", () => {
    if (!cfg.enabled || !loc.initialized) return;
    if (currentZone === "welcome" && chatEmpty && !busy) {
      moveToZone("welcome", { force: true, snap: true });
      return;
    }
    const clamped = clampPoint(loc.x, loc.y);
    loc.x = clamped.x;
    loc.y = clamped.y;
    applyActorTransform();
  });

  window.__reefyConnect = connectWs;
  window.__reefyApplySnapshot = applySnapshot;
  window.__reefySetObstructions = (rects) => {
    webviewObstructions = Array.isArray(rects) ? rects : [];
    evadeObstaclesNow();
  };
  window.__reefyPlanRoute = (dx, dy) =>
    routeAroundObstacles(loc.x, loc.y, dx, dy, actorSize(), collectActiveObstacles());
  window.__reefyDebug = () => ({
    enabled: cfg.enabled,
    uiStyle: cfg.uiStyle,
    lang: activeLang(),
    zone: currentZone,
    chatEmpty,
    actorSize: actorSize(),
    menuOpen: menu.classList.contains("show"),
    ghost: actor.classList.contains("reefy-ghost"),
    waypoints: loc.waypoints.length,
    obstacles: collectActiveObstacles().length,
    state: engine.state.mode,
    skin: engine.state.skin,
    x: Math.round(loc.x),
    y: Math.round(loc.y),
    connected: !!(ws && ws.readyState === WebSocket.OPEN),
  });
})();
