/**
 * Reefy — Reef IDE Kemonomimi Companion Engine v6.5 (True Layered Paper-Doll Rig)
 * Dual-mode UMD + global script (works in Webview <script>, Node require(), and ESM wrapper).
 * 80x80 flat-cel pixel art, 30 FPS cap, strict integer zoom, 5-channel zero-bleed cel recoloring,
 * facing flip (-1 | 1), smooth walking hop rhythm, and drag-safe interactive gestures.
 */
(function (root) {
  const ASSET_KEYS = [
    "base_body",
    "face_annoyed",
    "face_blink",
    "face_confused",
    "face_dead",
    "face_happy",
    "face_neutral",
    "face_proud",
    "face_proud_smug",
    "face_shocked",
    "face_shy",
    "face_sleep",
    "face_smug",
    "face_starry",
    "hair_accent_high_ponytail",
    "hair_accent_long_wave",
    "hair_accent_short_bob",
    "hair_accent_twin_tails",
    "hair_back_high_ponytail",
    "hair_back_long_wave",
    "hair_back_short_bob",
    "hair_back_twin_tails",
    "hair_front_high_ponytail",
    "hair_front_long_wave",
    "hair_front_short_bob",
    "hair_front_twin_tails",
    "hand_both_up",
    "hand_cheeks_shock",
    "hand_chin_think",
    "hand_down_left",
    "hand_down_right",
    "hand_thumbs_up",
    "hand_wave_wait",
    "horns_coral",
    "outfit_arm_l_accent_cafe",
    "outfit_arm_l_accent_cardigan",
    "outfit_arm_l_accent_haori",
    "outfit_arm_l_accent_hoodie",
    "outfit_arm_l_accent_pajama",
    "outfit_arm_l_accent_sailor",
    "outfit_arm_l_accent_techwear",
    "outfit_arm_l_cafe",
    "outfit_arm_l_cardigan",
    "outfit_arm_l_haori",
    "outfit_arm_l_hoodie",
    "outfit_arm_l_pajama",
    "outfit_arm_l_sailor",
    "outfit_arm_l_techwear",
    "outfit_arm_r_accent_cafe",
    "outfit_arm_r_accent_cardigan",
    "outfit_arm_r_accent_haori",
    "outfit_arm_r_accent_hoodie",
    "outfit_arm_r_accent_pajama",
    "outfit_arm_r_accent_sailor",
    "outfit_arm_r_accent_techwear",
    "outfit_arm_r_cafe",
    "outfit_arm_r_cardigan",
    "outfit_arm_r_haori",
    "outfit_arm_r_hoodie",
    "outfit_arm_r_pajama",
    "outfit_arm_r_sailor",
    "outfit_arm_r_techwear",
    "outfit_torso_accent_cafe",
    "outfit_torso_accent_cardigan",
    "outfit_torso_accent_haori",
    "outfit_torso_accent_hoodie",
    "outfit_torso_accent_pajama",
    "outfit_torso_accent_sailor",
    "outfit_torso_accent_techwear",
    "outfit_torso_cafe",
    "outfit_torso_cardigan",
    "outfit_torso_haori",
    "outfit_torso_hoodie",
    "outfit_torso_pajama",
    "outfit_torso_sailor",
    "outfit_torso_techwear",
    "prop_anvil",
    "prop_bed_bg",
    "prop_bed_fg",
    "prop_bed_trim",
    "prop_book",
    "prop_coding_fg",
    "prop_dead_accent",
    "prop_dead_body",
    "prop_dead_skin",
    "prop_hammer",
    "prop_magnifier",
    "prop_radar_visor",
    "prop_rocket",
    "prop_taiyaki",
    "prop_taiyaki_eat1",
    "prop_taiyaki_eat2",
    "prop_tea_table",
    "prop_teacup_hand",
    "prop_zabuton",
    "sleeve_both_up",
    "sleeve_cheeks_shock",
    "sleeve_chin_think",
    "sleeve_thumbs_up",
    "sleeve_wave_wait",
    "tail_accent_3f",
    "tail_body_3f",
  ];

  const SKIN_SLEEVE_DEFAULT = {
    techwear: "#313A50",
    hoodie: "#39425A",
    haori: "#3D415E",
    cafe: "#939196",
    sailor: "#39425E",
    pajama: "#759097",
    cardigan: "#D4B09A",
  };

  const SKINS_CATALOG = [
    { id: "techwear", label: "Reef Onyx" },
    { id: "hoodie", label: "Dev Hoodie" },
    { id: "haori", label: "Cyber Haori" },
    { id: "cafe", label: "Tech Cafe" },
    { id: "sailor", label: "Cyber Sailor" },
    { id: "pajama", label: "Shark Pajama" },
    { id: "cardigan", label: "Cozy Cardigan" },
  ];

  const HAIR_CATALOG = [
    { id: "long_wave", label: "Long Wave" },
    { id: "short_bob", label: "Short Bob" },
    { id: "twin_tails", label: "Twin-Tails" },
    { id: "high_ponytail", label: "High Ponytail" },
  ];

  const COSMETICS_CATALOG = [
    { id: "glasses", label: "Dev Glasses" },
    { id: "shades", label: "Pixel Shades" },
    { id: "halo", label: "Cyber Halo" },
    { id: "bow", label: "Accent Bow" },
    { id: "scarf", label: "Reef Scarf" },
    { id: "headphones", label: "Studio Cans" },
    { id: "beret", label: "Artist Beret" },
    { id: "star_clip", label: "Holo Star" },
  ];

  const ALL_STATES = [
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
  ];

  const IDLE_CYCLE_ORDER = [
    { state: "idle_stand", duration: 9 },
    { state: "idle_tea", duration: 10 },
    { state: "idle_stand", duration: 6 },
    { state: "idle_read", duration: 10 },
    { state: "interact_snack", duration: 6 },
    { state: "idle_stand", duration: 6 },
    { state: "expr_starry", duration: 4 },
    { state: "idle_music", duration: 10 },
    { state: "idle_stretch", duration: 5 },
    { state: "idle_stand", duration: 7 },
    { state: "expr_smug", duration: 3.5 },
    { state: "idle_sleep", duration: 12 },
    { state: "idle_stretch", duration: 4.5 },
  ];

  function hexToRgb(hex) {
    const clean = String(hex || "#FF3B7F").replace("#", "").trim();
    const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean.padEnd(6, "0");
    const n = parseInt(full, 16);
    if (!Number.isFinite(n)) return [255, 59, 127];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function resolveHairKey(h) {
    if (!h || h === "default") return "long_wave";
    if (["long_wave", "short_bob", "twin_tails", "high_ponytail"].includes(h)) return h;
    return "long_wave";
  }

  function nowMs() {
    return typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  }

  function resolveDisplayPx(raw) {
    const n = Number(raw);
    if (n === 2) return 202;
    if (!Number.isFinite(n) || n <= 1) return 102;
    return Math.max(64, Math.min(240, Math.round(n)));
  }

  class ReefCompanionEngine {
    constructor(canvas, options = {}) {
      if (!canvas) throw new Error("ReefCompanionEngine requires a valid <canvas> element.");
      this.canvas = canvas;
      this.ctx = canvas.getContext ? canvas.getContext("2d") : null;
      if (this.ctx) this.ctx.imageSmoothingEnabled = false;

      this.assetsBaseUrl = String(options.assetsBaseUrl || "./assets").replace(/\/+$/, "");
      this.assetMap =
        options.assetMap ||
        (typeof globalThis !== "undefined" && globalThis.REEFY_ASSET_MAP) ||
        null;
      this.targetFps = options.fps || 30;
      this.frameStepMs = 1000 / this.targetFps;
      this.displaySize = resolveDisplayPx(options.scale);
      this.scale = this.displaySize >= 136 ? 2 : 1;

      const pc = options.partColors || {};
      this.state = {
        mode: ALL_STATES.includes(options.initialState) ? options.initialState : "idle_stand",
        skin: SKIN_SLEEVE_DEFAULT[options.skin] ? options.skin : "techwear",
        hairStyle: resolveHairKey(options.hairStyle || "long_wave"),
        accentHex: options.accentHex || "#FF3B7F",
        syncHairWithTheme: options.syncHairWithTheme !== false,
        partColors: {
          hair: pc.hair || null,
          outfit: pc.outfit || null,
          horns: pc.horns || null,
          tail: pc.tail || null,
          cosmetic: pc.cosmetic || null,
        },
        cosmetics: new Set(Array.isArray(options.cosmetics) ? options.cosmetics : []),
        autoIdle: options.autoIdle !== false,
        inAutoIdleCycle: true,
        offline: false,
        facing: options.facing === -1 ? -1 : 1,
        walking: false,
        hovered: false,
        idleElapsedSec: 0,
        idleStepIdx: 0,
        idleJitterSec: 0,
        particles: [],
        dizzyUntil: 0,
        pokeCount: 0,
        lastPokeTime: 0,
        lastTapTime: 0,
      };

      this.callbacks = {
        onStateChange: options.onStateChange || null,
        onIdleTransition: options.onIdleTransition || null,
        onRevive: options.onRevive || null,
        onPoke: options.onPoke || options.onTap || null,
        onPokeAnnoyed: options.onPokeAnnoyed || null,
        onHoverStart: options.onHoverStart || null,
      };

      this.rigImages = {};
      this.tintCache = new Map();
      this.rigReady = false;
      this._rafId = null;
      this._lastTs = 0;
      this._destroyed = false;
      this._downPos = null;
      this._movedDuringPress = false;

      if (typeof document !== "undefined" && typeof document.createElement === "function") {
        this._rigCanvas = document.createElement("canvas");
        this._rigCanvas.width = 80;
        this._rigCanvas.height = 80;
        this._rigCtx = this._rigCanvas.getContext ? this._rigCanvas.getContext("2d") : null;
        if (this._rigCtx) this._rigCtx.imageSmoothingEnabled = false;
      } else {
        this._rigCanvas = null;
        this._rigCtx = null;
      }

      this._applyCanvasSize();
      this._bindInteractions();
    }

    async init() {
      if (this.rigReady) return this;
      if (typeof Image === "undefined") {
        this.rigReady = true;
        return this;
      }
      const keys = this.assetMap ? Object.keys(this.assetMap) : ASSET_KEYS;
      await Promise.all(
        keys.map(
          (k) =>
            new Promise((resolve) => {
              const img = new Image();
              const src = this.assetMap ? this.assetMap[k] : `${this.assetsBaseUrl}/${k}.png`;
              if (/^https?:\/\//i.test(String(src || ""))) {
                img.crossOrigin = "anonymous";
              }
              img.onload = () => {
                this.rigImages[k] = img;
                resolve();
              };
              img.onerror = () => resolve();
              img.src = src;
            })
        )
      );
      this.rigReady = true;
      this.start();
      return this;
    }

    start() {
      if (this._rafId || this._destroyed || typeof requestAnimationFrame !== "function") return;
      const loop = (now) => {
        if (this._destroyed) return;
        this._rafId = requestAnimationFrame(loop);
        if (now - this._lastTs < this.frameStepMs) return;
        const dt = Math.min(0.08, (now - this._lastTs) / 1000 || 0.033);
        this._lastTs = now;
        this._tick(dt, now);
      };
      this._rafId = requestAnimationFrame(loop);
    }

    stop() {
      if (this._rafId && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this._rafId);
      }
      this._rafId = null;
    }

    destroy() {
      this._destroyed = true;
      this.stop();
      this._unbindInteractions();
      this.tintCache.clear();
    }

    /* ===================== Public IDE Control API ===================== */

    getDisplaySize() {
      return this.displaySize || (this.scale === 2 ? 202 : 102);
    }

    setState(mode, fromAutoIdle = false) {
      if (this.state.offline && mode !== "dead") return;
      const clean = ALL_STATES.includes(mode) ? mode : "idle_stand";
      this.state.mode = clean;
      this.state.idleElapsedSec = 0;
      this.state.inAutoIdleCycle = fromAutoIdle || clean.startsWith("idle_");
      if (this.callbacks.onStateChange) this.callbacks.onStateChange(clean);
    }

    setSkin(skin) {
      if (SKIN_SLEEVE_DEFAULT[skin]) this.state.skin = skin;
    }

    setHairStyle(hairStyle) {
      this.state.hairStyle = resolveHairKey(hairStyle);
    }

    setThemeAccent(hex, syncHairWithTheme = this.state.syncHairWithTheme) {
      if (hex) this.state.accentHex = hex;
      this.state.syncHairWithTheme = Boolean(syncHairWithTheme);
    }

    setPartColor(part, hexOrNull) {
      if (part in this.state.partColors) {
        this.state.partColors[part] = hexOrNull || null;
      }
    }

    setCosmetic(id, enabled) {
      if (enabled) this.state.cosmetics.add(id);
      else this.state.cosmetics.delete(id);
    }

    setCosmeticsList(list) {
      this.state.cosmetics = new Set(Array.isArray(list) ? list : []);
    }

    setScale(scale) {
      this.displaySize = resolveDisplayPx(scale);
      this.scale = this.displaySize >= 136 ? 2 : 1;
      this._applyCanvasSize();
    }

    setAutoIdle(enabled) {
      this.state.autoIdle = Boolean(enabled);
    }

    setFacing(dir) {
      this.state.facing = dir < 0 ? -1 : 1;
    }

    setWalking(isWalking) {
      this.state.walking = Boolean(isWalking);
    }

    setMascotConfig(cfg) {
      if (!cfg || typeof cfg !== "object") return;
      if (cfg.skin) this.setSkin(cfg.skin);
      if (cfg.hairStyle || cfg.hair) this.setHairStyle(cfg.hairStyle || cfg.hair);
      if (cfg.accentHex !== undefined || cfg.syncHairWithTheme !== undefined) {
        this.setThemeAccent(
          cfg.accentHex || this.state.accentHex,
          cfg.syncHairWithTheme !== undefined ? cfg.syncHairWithTheme : this.state.syncHairWithTheme
        );
      }
      if (cfg.partColors && typeof cfg.partColors === "object") {
        for (const k of ["hair", "outfit", "horns", "tail", "cosmetic"]) {
          if (k in cfg.partColors) this.setPartColor(k, cfg.partColors[k]);
        }
      }
      if (Array.isArray(cfg.cosmetics)) this.setCosmeticsList(cfg.cosmetics);
      if (cfg.scale !== undefined) this.setScale(cfg.scale);
      if (cfg.autoIdle !== undefined) this.setAutoIdle(cfg.autoIdle);
    }

    setOffline(isOffline) {
      this.state.offline = Boolean(isOffline);
      if (this.state.offline) {
        this.state.mode = "dead";
      } else if (this.state.mode === "dead") {
        this.state.mode = "expr_happy";
        setTimeout(() => {
          if (!this.state.offline && this.state.mode === "expr_happy") this.setState("idle_stand");
        }, 1800);
      }
      if (this.callbacks.onStateChange) this.callbacks.onStateChange(this.state.mode);
    }

    /* ===================== Internal Interactions (Drag-Safe!) ===================== */

    _applyCanvasSize() {
      const size = this.scale === 2 ? 176 : 88;
      const displaySize = this.getDisplaySize();
      if (this.canvas.width !== size || this.canvas.height !== size) {
        this.canvas.width = size;
        this.canvas.height = size;
        if (this.ctx) this.ctx.imageSmoothingEnabled = false;
      }
      if (this.canvas.style) {
        this.canvas.style.width = displaySize + "px";
        this.canvas.style.height = displaySize + "px";
      }
    }

    _bindInteractions() {
      if (!this.canvas || typeof this.canvas.addEventListener !== "function") return;
      this._onPointerEnter = () => {
        this.state.hovered = true;
        if (!this.state.offline && this.state.mode !== "dead" && this.callbacks.onHoverStart) {
          this.callbacks.onHoverStart();
        }
      };
      this._onPointerLeave = (ev) => {
        this.state.hovered = false;
        this._onPointerUp(ev, true);
      };
      this._onPointerDown = (ev) => {
        if (ev && ev.button !== 0) return;
        const now = nowMs();
        this._downPos = ev ? { x: ev.clientX || 0, y: ev.clientY || 0 } : { x: 0, y: 0 };
        this._movedDuringPress = false;
        if (this.state.offline || this.state.mode === "dead") {
          if (now - this.state.lastTapTime < 420) {
            this.setOffline(false);
            if (this.callbacks.onRevive) this.callbacks.onRevive();
          }
          this.state.lastTapTime = now;
        }
      };
      this._onPointerMove = (ev) => {
        if (!this._downPos || !ev) return;
        const dx = Math.abs((ev.clientX || 0) - this._downPos.x);
        const dy = Math.abs((ev.clientY || 0) - this._downPos.y);
        if (dx > 6 || dy > 6) {
          this._movedDuringPress = true;
        }
      };
      this._onPointerUp = (ev, fromLeave = false) => {
        const hadDown = !!this._downPos;
        const wasDrag = this._movedDuringPress;
        this._downPos = null;
        this._movedDuringPress = false;
        if (!hadDown || fromLeave || wasDrag || (ev && ev.button !== 0)) return;
        if (this.state.offline || this.state.mode === "dead") return;
        const now = nowMs();
        if (now - this.state.lastPokeTime < 1400) this.state.pokeCount++;
        else this.state.pokeCount = 1;
        this.state.lastPokeTime = now;
        if (this.state.pokeCount >= 5) {
          this.state.pokeCount = 0;
          this.state.dizzyUntil = now + 2600;
          this.setState("expr_annoyed");
          if (this.callbacks.onPokeAnnoyed) this.callbacks.onPokeAnnoyed();
          return;
        }
        if (this.callbacks.onPoke) this.callbacks.onPoke(this.state.pokeCount);
      };
      this.canvas.addEventListener("pointerenter", this._onPointerEnter);
      this.canvas.addEventListener("pointerdown", this._onPointerDown);
      this.canvas.addEventListener("pointermove", this._onPointerMove);
      this.canvas.addEventListener("pointerup", this._onPointerUp);
      this.canvas.addEventListener("pointerleave", this._onPointerLeave);
    }

    _unbindInteractions() {
      if (!this.canvas || typeof this.canvas.removeEventListener !== "function") return;
      if (this._onPointerEnter) this.canvas.removeEventListener("pointerenter", this._onPointerEnter);
      if (this._onPointerDown) this.canvas.removeEventListener("pointerdown", this._onPointerDown);
      if (this._onPointerMove) this.canvas.removeEventListener("pointermove", this._onPointerMove);
      if (this._onPointerUp) this.canvas.removeEventListener("pointerup", this._onPointerUp);
      if (this._onPointerLeave) this.canvas.removeEventListener("pointerleave", this._onPointerLeave);
    }

    /* ===================== Zero-Bleed Cel Recoloring ===================== */

    _getTintedLayer(layerKey, hexColor) {
      const srcImg = this.rigImages[layerKey];
      if (!srcImg) return null;
      if (!hexColor) return srcImg;
      const cacheKey = `${layerKey}|${String(hexColor).toUpperCase()}`;
      if (this.tintCache.has(cacheKey)) return this.tintCache.get(cacheKey);
      if (typeof document === "undefined" || typeof document.createElement !== "function") return srcImg;

      const w = srcImg.width;
      const h = srcImg.height;
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const cx = c.getContext("2d", { willReadFrequently: true });
      cx.imageSmoothingEnabled = false;
      cx.drawImage(srcImg, 0, 0);
      let imgData;
      try {
        imgData = cx.getImageData(0, 0, w, h);
      } catch {
        this.tintCache.set(cacheKey, srcImg);
        return srcImg;
      }
      const d = imgData.data;
      const [tr, tg, tb] = hexToRgb(hexColor);

      const lums = [];
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] > 128) {
          const lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
          if (lum >= 0.15) lums.push(lum);
        }
      }
      if (lums.length === 0) {
        this.tintCache.set(cacheKey, srcImg);
        return srcImg;
      }
      lums.sort((a, b) => a - b);
      const lMin = lums[Math.floor(lums.length * 0.05)];
      const lMax = lums[Math.min(lums.length - 1, Math.floor(lums.length * 0.95))];
      const span = Math.max(0.12, lMax - lMin);

      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] <= 128) continue;
        const lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
        if (lum < 0.15) continue;
        const norm = Math.max(0, Math.min(1, (lum - lMin) / span));
        const shade = 0.48 + norm * 0.62;
        const hiLift = Math.max(0, norm - 0.78) * 140;
        d[i] = Math.max(0, Math.min(255, Math.round(tr * shade + hiLift)));
        d[i + 1] = Math.max(0, Math.min(255, Math.round(tg * shade + hiLift)));
        d[i + 2] = Math.max(0, Math.min(255, Math.round(tb * shade + hiLift)));
      }
      cx.putImageData(imgData, 0, 0);
      if (this.tintCache.size > 300) this.tintCache.clear();
      this.tintCache.set(cacheKey, c);
      return c;
    }

    _getActivePartColors() {
      const pc = this.state.partColors;
      const themeHex = this.state.accentHex || "#FF3B7F";
      const isDefault = String(themeHex).toUpperCase() === "#FF3B7F";
      return {
        hairHex: pc.hair || (this.state.syncHairWithTheme && !isDefault ? themeHex : null),
        outfitHex: pc.outfit || null,
        hornsHex: pc.horns || (!isDefault ? themeHex : null),
        tailHex: pc.tail || null,
        accentHex: pc.horns || (!isDefault ? themeHex : null),
        cosmeticHex: pc.cosmetic || themeHex,
      };
    }

    /* ===================== Pose, Props, Cosmetics & Rig Compositor ===================== */

    _getPose(mode, t, now) {
      const blinkPhase = now % 4100;
      const blinkCycle = blinkPhase > 3920 || (blinkPhase > 3620 && blinkPhase < 3730 && (Math.floor(now / 4100) % 3 === 0));
      let expr = blinkCycle ? "blink" : "neutral";
      let bodyY = 0;
      let headX = 0;
      let headY = 0;
      let hairSway = 0;
      let hairLagY = 0;
      let handOverlay = null;
      let tailFrame = Math.floor(t * (this.state.hovered ? 4.8 : 2.4)) % 3;

      if (this.state.walking && !this.state.offline && mode !== "dead" && mode !== "idle_sleep") {
        bodyY = -Math.round(Math.abs(Math.sin(t * 14)) * 2.5);
        headY = bodyY;
        hairSway = Math.round(Math.sin(t * 14));
        hairLagY = bodyY < -1 ? 1 : 0;
        tailFrame = Math.floor(t * 6.5) % 3;
        return { expr: blinkCycle ? "blink" : "happy", bodyY, headX, headY, hairSway, hairLagY, handOverlay: null, tailFrame };
      }

      switch (mode) {
        case "idle_stand": {
          bodyY = Math.round(Math.sin(t * 2.6) * 0.6);
          headY = bodyY;
          const glancePhase = now % 7800;
          if (glancePhase > 5200 && glancePhase < 6600) {
            headX = Math.floor(now / 7800) % 2 === 0 ? 1 : -1;
          }
          if (this.state.hovered && !blinkCycle) {
            expr = "happy";
          }
          break;
        }
        case "idle_tea":
          expr = (now % 5200) > 4600 ? "happy" : "blink";
          bodyY = 4;
          headY = 4 + Math.round(Math.sin(t * 2.2) * 0.8);
          tailFrame = Math.floor(t * 1.6) % 3;
          break;
        case "idle_sleep":
          expr = "sleep";
          tailFrame = Math.floor(t * 1.1) % 3;
          break;
        case "idle_stretch":
          expr = "happy";
          bodyY = -Math.round(Math.abs(Math.sin(t * 3.4)) * 3);
          headY = bodyY;
          hairLagY = Math.min(1, -bodyY > 1 ? 1 : 0);
          handOverlay = "hand_both_up";
          tailFrame = Math.floor(t * 5.5) % 3;
          break;
        case "idle_read":
          headY = 1;
          tailFrame = Math.floor(t * 1.6) % 3;
          break;
        case "idle_music":
          expr = "happy";
          headX = Math.round(Math.sin(t * 4.5));
          headY = Math.round(Math.abs(Math.sin(t * 4.5)));
          hairSway = -headX;
          tailFrame = Math.floor(t * 4.5) % 3;
          break;
        case "coding_1":
          bodyY = Math.round(Math.sin(t * 12) * 0.6);
          headY = bodyY;
          tailFrame = Math.floor(t * 3.8) % 3;
          break;
        case "coding_2":
          expr = "proud";
          bodyY = Math.round(Math.sin(t * 18) * 0.9);
          headY = bodyY;
          hairLagY = -bodyY;
          tailFrame = Math.floor(t * 6.0) % 3;
          break;
        case "scripting":
          expr = Math.floor(t * 1.5) % 2 === 0 ? "neutral" : "smug";
          bodyY = Math.round(Math.sin(t * 15) * 0.8);
          headY = bodyY;
          tailFrame = Math.floor(t * 5.2) % 3;
          break;
        case "testing":
          expr = Math.floor(t * 1.4) % 2 === 0 ? "proud" : "starry";
          bodyY = -Math.round(Math.abs(Math.sin(t * 5.0)) * 1.4);
          headY = bodyY;
          handOverlay = "hand_thumbs_up";
          tailFrame = Math.floor(t * 5.5) % 3;
          break;
        case "debugging":
          expr = "confused";
          headX = Math.round(Math.sin(t * 3.8));
          headY = Math.round(Math.sin(t * 2.2) * 0.5);
          tailFrame = Math.floor(t * 2.4) % 3;
          break;
        case "analyzing":
          expr = Math.floor(t * 1.2) % 3 === 0 ? "starry" : "neutral";
          headX = Math.round(Math.sin(t * 2.0) * 0.7);
          headY = 1;
          tailFrame = Math.floor(t * 2.6) % 3;
          break;
        case "thinking_1":
          expr = "confused";
          headX = Math.round(Math.sin(t * 1.8) * 0.8);
          handOverlay = "hand_chin_think";
          tailFrame = Math.floor(t * 1.3) % 3;
          break;
        case "thinking_2":
          expr = Math.floor(t * 1.1) % 3 === 0 ? "starry" : "confused";
          headX = Math.round(Math.sin(t * 2.4));
          bodyY = -Math.round(Math.abs(Math.sin(t * 2.4)) * 0.8);
          headY = bodyY;
          handOverlay = "hand_chin_think";
          tailFrame = Math.floor(t * 3.0) % 3;
          break;
        case "review_1":
        case "review_2":
          headX = mode === "review_1" ? -1 : 1;
          break;
        case "search_1":
          expr = "confused";
          headX = Math.round(Math.sin(t * 3.0));
          break;
        case "search_2":
          expr = "starry";
          headX = 1;
          tailFrame = Math.floor(t * 4.5) % 3;
          break;
        case "building":
          expr = "proud";
          bodyY = -Math.round(Math.abs(Math.sin(t * 7.5)) * 1.5);
          headY = bodyY;
          tailFrame = Math.floor(t * 5.0) % 3;
          break;
        case "deploying":
          expr = "starry";
          bodyY = -Math.round(Math.abs(Math.sin(t * 5.5)) * 2.5);
          headY = bodyY;
          handOverlay = "hand_both_up";
          tailFrame = Math.floor(t * 6.5) % 3;
          break;
        case "waiting":
          bodyY = -Math.round(Math.abs(Math.sin(t * 4.0)) * 1.5);
          headY = bodyY;
          handOverlay = "hand_wave_wait";
          break;
        case "error":
          expr = "shocked";
          headX = Math.round(Math.sin(t * 22));
          handOverlay = "hand_cheeks_shock";
          tailFrame = 0;
          break;
        case "dead":
          expr = "dead";
          bodyY = 5;
          headY = 6;
          tailFrame = 0;
          break;
        case "interact_headpat":
          expr = "shy";
          headY = 1 + Math.round(Math.sin(t * 8.5) * 0.7);
          tailFrame = Math.floor(t * 7.5) % 3;
          break;
        case "interact_snack":
          expr = Math.floor(t * 4.5) % 2 === 0 ? "happy" : "neutral";
          headY = Math.round(Math.sin(t * 8) * 0.6);
          tailFrame = Math.floor(t * 5.5) % 3;
          break;
        case "interact_highfive":
          expr = "happy";
          bodyY = -Math.round(Math.abs(Math.sin(t * 6.5)) * 3.5);
          headY = bodyY;
          hairLagY = 1;
          handOverlay = "hand_both_up";
          tailFrame = Math.floor(t * 7.5) % 3;
          break;
        case "expr_happy":
          expr = "happy";
          bodyY = -Math.round(Math.abs(Math.sin(t * 5.5)) * 3);
          headY = bodyY;
          handOverlay = "hand_both_up";
          tailFrame = Math.floor(t * 6.5) % 3;
          break;
        case "expr_smug":
          expr = "smug";
          break;
        case "expr_shocked":
          expr = "shocked";
          headX = Math.round(Math.sin(t * 20));
          handOverlay = "hand_cheeks_shock";
          tailFrame = 0;
          break;
        case "expr_confused":
          expr = "confused";
          handOverlay = "hand_chin_think";
          break;
        case "expr_shy":
          expr = "shy";
          tailFrame = Math.floor(t * 4.8) % 3;
          break;
        case "expr_proud":
          expr = "proud";
          bodyY = -Math.round(Math.abs(Math.sin(t * 3.4)));
          headY = bodyY;
          handOverlay = "hand_thumbs_up";
          tailFrame = Math.floor(t * 4.5) % 3;
          break;
        case "expr_proud_smug":
          expr = "proud_smug";
          bodyY = -Math.round(Math.abs(Math.sin(t * 3.4)));
          headY = bodyY;
          handOverlay = "hand_thumbs_up";
          tailFrame = Math.floor(t * 4.5) % 3;
          break;
        case "expr_annoyed":
          expr = "annoyed";
          tailFrame = 0;
          break;
        case "expr_starry":
          expr = "starry";
          bodyY = -Math.round(Math.abs(Math.sin(t * 4.0)));
          headY = bodyY;
          tailFrame = Math.floor(t * 5.5) % 3;
          break;
      }
      return { expr, bodyY, headX, headY, hairSway, hairLagY, handOverlay, tailFrame };
    }

    _drawBgProp(ctx, mode, t, accent) {
      if (this.state.walking) return;
      const r = (x, y, w, h, c) => {
        ctx.fillStyle = c;
        ctx.fillRect(Math.round(x), Math.round(y), w, h);
      };
      if (mode === "coding_1" || mode === "coding_2" || mode === "scripting") {
        r(4, 24, 18, 22, "#161A26");
        r(5, 25, 16, 20, mode === "scripting" ? "#0D1714" : "#151B2B");
        r(5, 25, 16, 3, mode === "scripting" ? "#162A22" : "#232C42");
        r(7, 26, 2, 1, "#EF4444");
        r(10, 26, 2, 1, "#F59E0B");
        r(13, 26, 2, 1, "#10B981");
        const scroll = Math.floor(t * (mode === "coding_2" ? 7 : mode === "scripting" ? 6 : 3.5)) % 3;
        if (mode === "scripting") {
          // Animated green CLI terminal prompt >_ + streaming stdout bars
          r(7, 30, 2, 1, "#22C55E");
          r(10, 30, 8, 1, "#86EFAC");
          r(7, 33 + scroll, 11, 1, "#38BDF8");
          r(7, 37, 9, 1, "#4ADE80");
          if (Math.floor(t * 6) % 2 === 0) r(7, 41, 3, 2, "#22C55E");
          // Secondary right-side mini output badge
          r(58, 25, 17, 16, "#161A26");
          r(59, 26, 15, 14, "#0F172A");
          r(61, 29, 9, 1, accent);
          r(61, 32, 11, 1, "#34D399");
          r(61, 35, 7, 1, "#FBBF24");
        } else {
          r(7, 30 + scroll, 9, 1, accent);
          r(7, 33, 11, 1, "#60A5FA");
          r(7, 36, 7, 1, "#34D399");
          r(7, 39, 10, 1, "#94A3B8");
          if (Math.floor(t * 5) % 2 === 0) r(18, 39, 2, 1, accent);
        }
      } else if (mode === "testing") {
        // Holographic live test-suite checklist ticking green checkmarks
        r(55, 20, 21, 26, "#161A26");
        r(56, 21, 19, 24, "#131C2B");
        r(56, 21, 19, 3, "#1E293B");
        const passedRows = 1 + (Math.floor(t * 2.2) % 4);
        for (let row = 0; row < 4; row++) {
          const ry = 26 + row * 5;
          const ok = row < passedRows;
          r(58, ry, 3, 3, ok ? "#22C55E" : "#334155");
          if (ok) r(59, ry + 1, 1, 1, "#FFFFFF");
          r(63, ry + 1, ok ? 10 : 7, 1, ok ? "#86EFAC" : "#64748B");
        }
      } else if (mode === "debugging") {
        // Red/amber bug inspector panel with animated scan line
        r(55, 22, 20, 22, "#161A26");
        r(56, 23, 18, 20, "#1E141B");
        // Tiny pixel bug glyph inside panel
        const pulse = Math.floor(t * 5) % 2 === 0;
        r(63, 28, 4, 5, pulse ? "#F43F5E" : "#FB7185");
        r(61, 29, 2, 1, "#FCA5A5");
        r(67, 29, 2, 1, "#FCA5A5");
        r(61, 32, 2, 1, "#FCA5A5");
        r(67, 32, 2, 1, "#FCA5A5");
        r(57, 25 + Math.floor((t * 12) % 16), 16, 1, "rgba(244,63,94,0.55)");
        r(58, 38, 14, 1, "#FBBF24");
      } else if (mode === "analyzing") {
        // Floating holographic bar chart & metrics waveform
        r(55, 21, 21, 23, "#161A26");
        r(56, 22, 19, 21, "#121A2B");
        const h1 = 4 + Math.floor((Math.sin(t * 4.0) + 1) * 4);
        const h2 = 5 + Math.floor((Math.cos(t * 3.5) + 1) * 5);
        const h3 = 4 + Math.floor((Math.sin(t * 5.2 + 1) + 1) * 4.5);
        const h4 = 6 + Math.floor((Math.cos(t * 2.8 + 2) + 1) * 4);
        r(58, 41 - h1, 3, h1, "#38BDF8");
        r(62, 41 - h2, 3, h2, accent);
        r(66, 41 - h3, 3, h3, "#34D399");
        r(70, 41 - h4, 3, h4, "#A78BFA");
      } else if (mode === "thinking_2") {
        // Glowing pixel lightbulb + animated idea rays above Reefy
        const bob = Math.round(Math.sin(t * 4.0));
        const glow = Math.floor(t * 4.5) % 2 === 0;
        const bx = 59;
        const by = 12 + bob;
        r(bx + 1, by, 6, 6, glow ? "#FDE047" : "#FACC15");
        r(bx + 2, by + 1, 2, 2, "#FEF9C3");
        r(bx + 2, by + 6, 4, 2, "#94A3B8");
        if (glow) {
          r(bx + 3, by - 3, 2, 2, "#FEF08A");
          r(bx - 2, by + 2, 2, 1, "#FEF08A");
          r(bx + 8, by + 2, 2, 1, "#FEF08A");
        }
      } else if (mode === "review_1" || mode === "review_2") {
        const sx = mode === "review_1" ? 4 : 56;
        r(sx, 24, 19, 22, "#161A26");
        r(sx + 1, 25, 17, 20, "#192033");
        r(sx + 3, 28, 12, 2, "rgba(34,197,94,0.35)");
        r(sx + 3, 28, 9, 1, "#4ADE80");
        r(sx + 3, 32, 11, 2, "rgba(239,68,68,0.35)");
        r(sx + 3, 32, 7, 1, "#F87171");
        r(sx + 3, 36, 13, 1, "#60A5FA");
        r(sx + 3, 39, 8, 1, "#94A3B8");
        r(sx + 2, 27 + Math.floor((t * 10) % 15), 15, 1, "rgba(96,165,250,0.45)");
      } else if (mode === "idle_tea") {
        if (this.rigImages["prop_zabuton"]) ctx.drawImage(this.rigImages["prop_zabuton"], 0, 0);
      } else if (mode === "search_2") {
        const p = Math.floor(t * 5) % 3;
        const cyan = "#38BDF8";
        r(51 - p, 16 - p, 4, 1, cyan);
        r(51 - p, 16 - p, 1, 4, cyan);
        r(67 + p, 16 - p, 4, 1, cyan);
        r(70 + p, 16 - p, 1, 4, cyan);
        r(51 - p, 33 + p, 4, 1, cyan);
        r(51 - p, 30 + p, 1, 4, cyan);
        r(67 + p, 33 + p, 4, 1, cyan);
        r(70 + p, 30 + p, 1, 4, cyan);
        r(53, 18 + Math.floor((t * 14) % 14), 16, 1, "rgba(56,189,248,0.45)");
      } else if (mode === "deploying") {
        const lift = Math.floor((t * 26) % 34);
        if (this.rigImages["prop_rocket"]) ctx.drawImage(this.rigImages["prop_rocket"], 0, 14 - lift);
        const fy = 54 - lift;
        const flen = 3 + (Math.floor(t * 14) % 4);
        r(60, fy, 4, flen, "#F59E0B");
        r(61, fy, 2, flen + 1, "#FEF08A");
        r(6, 14, 12, 12, "#161A26");
        r(7, 15, 10, 10, "#10B981");
        r(9, 20, 2, 2, "#FFFFFF");
        r(11, 21, 2, 2, "#FFFFFF");
        r(12, 19, 2, 2, "#FFFFFF");
        r(14, 17, 2, 2, "#FFFFFF");
      }
    }

    _drawFgProp(ctx, mode, t, accent, bodyY, sleeveTintHex) {
      if (this.state.walking) return;
      const r = (x, y, w, h, c) => {
        ctx.fillStyle = c;
        ctx.fillRect(Math.round(x), Math.round(y), w, h);
      };
      if (mode === "idle_tea") {
        if (this.rigImages["prop_tea_table"]) ctx.drawImage(this.rigImages["prop_tea_table"], 0, 2);
        if (this.rigImages["prop_teacup_hand"]) {
          ctx.drawImage(this.rigImages["prop_teacup_hand"], 0, Math.round(Math.sin(t * 2.4) * 1.5));
        }
      } else if (mode === "idle_read" || mode === "analyzing") {
        const bob = Math.round(Math.sin(t * 2.4) * 0.5);
        if (this.rigImages["prop_book"]) ctx.drawImage(this.rigImages["prop_book"], 0, bob);
        r(32, 53 + bob, 2, 9, accent);
      } else if (mode === "coding_1" || mode === "coding_2" || mode === "scripting") {
        if (this.rigImages["prop_coding_fg"]) ctx.drawImage(this.rigImages["prop_coding_fg"], 0, 0);
        r(22 + (Math.floor(t * (mode === "coding_2" ? 18 : mode === "scripting" ? 14 : 9)) % 20), 60, 3, 2, mode === "scripting" ? "#22C55E" : accent);
        const tap = Math.floor(t * (mode === "coding_2" ? 16 : mode === "scripting" ? 12 : 8)) % 2;
        r(24, 56 + tap, 4, 3, "#161A26");
        r(25, 57 + tap, 2, 1, "#FAE0C8");
        r(38, 57 - tap, 4, 3, "#161A26");
        r(39, 58 - tap, 2, 1, "#FAE0C8");
      } else if (mode === "interact_snack") {
        const munch = Math.round(Math.sin(t * 9));
        const bite = Math.floor(t * 2.4) % 2 === 1;
        const tk = bite ? this.rigImages["prop_taiyaki_eat2"] : this.rigImages["prop_taiyaki_eat1"];
        if (tk) ctx.drawImage(tk, 0, munch);
        if (bite) {
          const cOff = Math.floor((t * 12) % 4);
          r(22 - cOff, 44 + cOff, 2, 2, "#F59E0B");
          r(42 + cOff, 43 + cOff, 2, 2, "#FDE68A");
        }
      } else if (mode === "search_1" || mode === "debugging") {
        if (this.rigImages["prop_magnifier"]) {
          ctx.drawImage(this.rigImages["prop_magnifier"], Math.round(Math.sin(t * (mode === "debugging" ? 4.2 : 3.2)) * 3), bodyY);
        }
      } else if (mode === "search_2") {
        const pulse = Math.round(Math.sin(t * 5.0));
        if (this.rigImages["prop_radar_visor"]) ctx.drawImage(this.rigImages["prop_radar_visor"], 0, pulse);
        if (Math.floor(t * 5) % 2 === 0) r(60, 24 + pulse, 2, 2, accent);
      } else if (mode === "building") {
        if (this.rigImages["prop_anvil"]) ctx.drawImage(this.rigImages["prop_anvil"], 0, 0);
        const strike = Math.floor(t * 6.5) % 2 === 0;
        const slv = this._getTintedLayer("sleeve_thumbs_up", sleeveTintHex);
        if (slv) ctx.drawImage(slv, 0, bodyY + (strike ? 2 : 0));
        if (this.rigImages["prop_hammer"]) ctx.drawImage(this.rigImages["prop_hammer"], 0, strike ? 5 : -2);
        if (strike) {
          r(11, 51, 2, 2, "#FEF08A");
          r(19, 50, 2, 2, "#FACC15");
          r(15, 48, 2, 2, "#FB923C");
        }
        r(20, 75, 26, 4, "#161A26");
        r(21, 76, 24, 2, "#1E2536");
        r(21, 76, 4 + Math.floor((t * 16) % 21), 2, accent);
      } else if (mode === "error" && Math.floor(t * 7) % 2 === 0) {
        r(7, 15, 12, 12, "#161A26");
        r(8, 16, 10, 10, "#EF4444");
        r(12, 18, 2, 4, "#FFFFFF");
        r(12, 23, 2, 2, "#FFFFFF");
      }
    }

    _drawCosmetics(ctx, headX, headY, neckY, now, cosmeticHex) {
      if (!this.state.cosmetics.size && this.state.mode !== "idle_music") return;
      const acc = cosmeticHex || this.state.accentHex;
      const dark = "#161A26";
      const cx = 33 + headX;
      const headTopY = 13 + headY;
      const eyeY = 34 + headY;
      const r = (x, y, w, h, c) => {
        ctx.fillStyle = c;
        ctx.fillRect(Math.round(x), Math.round(y), w, h);
      };

      if (this.state.cosmetics.has("halo")) {
        const hx = cx - 7;
        const hy = Math.max(1, headTopY - 6 + Math.round(Math.sin(now / 380)));
        r(hx + 2, hy, 10, 1, dark);
        r(hx + 1, hy + 1, 12, 2, acc);
        r(hx + 3, hy + 1, 8, 1, "#FFFFFF");
        r(hx + 2, hy + 3, 10, 1, dark);
      }
      if (this.state.cosmetics.has("bow")) {
        const bx = cx - 3;
        const by = Math.max(2, headTopY + 1);
        r(bx - 3, by, 3, 4, dark);
        r(bx + 6, by, 3, 4, dark);
        r(bx - 2, by + 1, 3, 2, acc);
        r(bx + 5, by + 1, 3, 2, acc);
        r(bx + 1, by + 1, 4, 2, dark);
        r(bx + 2, by + 1, 2, 2, "#FFFFFF");
      }
      if (this.state.cosmetics.has("glasses")) {
        const lx = cx - 10;
        const rx = cx + 2;
        const gy = eyeY - 4;
        r(lx - 1, gy + 3, 1, 1, dark);
        r(lx, gy, 9, 1, dark);
        r(lx, gy + 8, 9, 1, dark);
        r(lx, gy, 1, 9, dark);
        r(lx + 8, gy, 1, 9, dark);
        r(lx + 1, gy + 1, 7, 7, "rgba(180,230,255,0.18)");
        r(lx + 2, gy + 1, 2, 1, "rgba(255,255,255,0.85)");
        r(lx + 9, gy + 3, 3, 1, dark);
        r(rx, gy, 9, 1, dark);
        r(rx, gy + 8, 9, 1, dark);
        r(rx, gy, 1, 9, dark);
        r(rx + 8, gy, 1, 9, dark);
        r(rx + 9, gy + 3, 1, 1, dark);
        r(rx + 1, gy + 1, 7, 7, "rgba(180,230,255,0.18)");
        r(rx + 2, gy + 1, 2, 1, "rgba(255,255,255,0.85)");
      }
      if (this.state.cosmetics.has("scarf")) {
        const sx = cx - 7;
        const sy = neckY;
        r(sx, sy, 15, 5, dark);
        r(sx + 1, sy + 1, 13, 3, acc);
        r(sx + 3, sy + 2, 9, 1, "rgba(255,255,255,0.45)");
        r(sx + 10, sy + 4, 4, 6, dark);
        r(sx + 11, sy + 5, 2, 4, acc);
      }
      if (this.state.cosmetics.has("shades")) {
        const lx = cx - 10;
        const rx = cx + 2;
        const gy = eyeY - 3;
        r(lx, gy, 21, 1, dark);
        r(lx, gy + 1, 9, 6, dark);
        r(lx + 1, gy + 1, 7, 5, "#1E293B");
        r(lx + 2, gy + 2, 2, 1, "#FFFFFF");
        r(lx + 3, gy + 4, 3, 1, acc);
        r(lx + 9, gy + 1, 3, 2, dark);
        r(rx, gy + 1, 9, 6, dark);
        r(rx + 1, gy + 1, 7, 5, "#1E293B");
        r(rx + 2, gy + 2, 2, 1, "#FFFFFF");
        r(rx + 3, gy + 4, 3, 1, acc);
      }
      if (this.state.cosmetics.has("headphones") || this.state.mode === "idle_music") {
        const topY = Math.max(2, headTopY);
        const earY = eyeY - 2;
        r(cx - 10, topY, 21, 2, dark);
        r(cx - 9, topY, 19, 1, acc);
        r(cx - 12, topY + 2, 2, earY - topY, dark);
        r(cx + 11, topY + 2, 2, earY - topY, dark);
        r(cx - 13, earY, 4, 7, dark);
        r(cx - 12, earY + 1, 2, 5, acc);
        r(cx + 10, earY, 4, 7, dark);
        r(cx + 11, earY + 1, 2, 5, acc);
      }
      if (this.state.cosmetics.has("beret")) {
        const bx = cx - 8;
        const by = Math.max(1, headTopY - 1);
        r(bx + 7, by - 1, 2, 2, dark);
        r(bx + 2, by, 13, 2, dark);
        r(bx, by + 1, 17, 4, dark);
        r(bx + 1, by + 1, 15, 3, acc);
        r(bx + 3, by + 1, 8, 1, "rgba(255,255,255,0.4)");
        r(bx + 1, by + 4, 14, 1, dark);
      }
      if (this.state.cosmetics.has("star_clip")) {
        const sx = cx + 6;
        const sy = Math.max(3, headTopY + 8);
        r(sx + 1, sy - 1, 3, 7, dark);
        r(sx - 1, sy + 1, 7, 3, dark);
        r(sx + 2, sy, 1, 5, "#FDE047");
        r(sx, sy + 2, 5, 1, "#FDE047");
        r(sx + 2, sy + 2, 1, 1, "#FFFFFF");
      }
    }

    _drawCharacterCore(ctx, skin, hair, cols, pose, now, mode) {
      const isKneel = !this.state.walking && mode === "idle_tea";
      const lowerH = isKneel ? 18 : 35;
      const outfitH = isKneel ? 63 : 80;
      const isHoodie = skin === "hoodie";
      const holdingBoth = !this.state.walking && (mode === "idle_tea" || mode === "interact_snack" || mode === "idle_read");
      const raiseLeftArm =
        holdingBoth ||
        (!this.state.walking && mode === "building") ||
        pose.handOverlay === "hand_thumbs_up" ||
        pose.handOverlay === "hand_wave_wait" ||
        pose.handOverlay === "hand_chin_think" ||
        pose.handOverlay === "hand_both_up" ||
        pose.handOverlay === "hand_cheeks_shock";
      const raiseRightArm =
        holdingBoth || pose.handOverlay === "hand_both_up" || pose.handOverlay === "hand_cheeks_shock";
      const sleeveTintHex = cols.outfitHex || SKIN_SLEEVE_DEFAULT[skin] || null;

      const hb = this._getTintedLayer("hair_back_" + hair, cols.hairHex);
      if (hb) ctx.drawImage(hb, pose.headX + pose.hairSway, pose.headY + pose.hairLagY);

      const tb = this._getTintedLayer("tail_body_3f", cols.tailHex);
      const ta = this._getTintedLayer("tail_accent_3f", cols.accentHex);
      if (tb) ctx.drawImage(tb, pose.tailFrame * 80, 0, 80, 80, 0, pose.bodyY, 80, 80);
      if (ta) ctx.drawImage(ta, pose.tailFrame * 80, 0, 80, 80, 0, pose.bodyY, 80, 80);

      if (this.rigImages["base_body"]) {
        ctx.drawImage(this.rigImages["base_body"], 0, 45, 80, lowerH, 0, 45 + pose.bodyY, 80, lowerH);
        ctx.drawImage(this.rigImages["base_body"], 0, 0, 80, 46, pose.headX, pose.headY, 80, 46);
      }

      const otb = this._getTintedLayer("outfit_torso_" + skin, cols.outfitHex);
      const ota = this._getTintedLayer("outfit_torso_accent_" + skin, cols.accentHex);
      if (otb) ctx.drawImage(otb, 0, 0, 80, outfitH, 0, pose.bodyY, 80, outfitH);
      if (ota) ctx.drawImage(ota, 0, 0, 80, outfitH, 0, pose.bodyY, 80, outfitH);
      if (!raiseLeftArm) {
        const alb = this._getTintedLayer("outfit_arm_l_" + skin, cols.outfitHex);
        const ala = this._getTintedLayer("outfit_arm_l_accent_" + skin, cols.accentHex);
        if (alb) ctx.drawImage(alb, 0, 0, 80, outfitH, 0, pose.bodyY, 80, outfitH);
        if (ala) ctx.drawImage(ala, 0, 0, 80, outfitH, 0, pose.bodyY, 80, outfitH);
      }
      if (!raiseRightArm) {
        const arb = this._getTintedLayer("outfit_arm_r_" + skin, cols.outfitHex);
        const ara = this._getTintedLayer("outfit_arm_r_accent_" + skin, cols.accentHex);
        if (arb) ctx.drawImage(arb, 0, 0, 80, outfitH, 0, pose.bodyY, 80, outfitH);
        if (ara) ctx.drawImage(ara, 0, 0, 80, outfitH, 0, pose.bodyY, 80, outfitH);
      }

      const fImg = this.rigImages["face_" + pose.expr] || this.rigImages["face_neutral"];
      if (fImg) ctx.drawImage(fImg, pose.headX, pose.headY);

      const hf = this._getTintedLayer("hair_front_" + hair, cols.hairHex);
      const ha = this._getTintedLayer("hair_accent_" + hair, cols.accentHex);
      if (hf) ctx.drawImage(hf, pose.headX, pose.headY);
      if (ha) ctx.drawImage(ha, pose.headX, pose.headY);

      const hn = this._getTintedLayer("horns_coral", cols.hornsHex);
      if (hn) ctx.drawImage(hn, pose.headX, pose.headY);

      if (!isHoodie && !raiseLeftArm && this.rigImages["hand_down_left"]) {
        ctx.drawImage(this.rigImages["hand_down_left"], 0, pose.bodyY);
      }
      if (!isHoodie && !raiseRightArm && this.rigImages["hand_down_right"]) {
        ctx.drawImage(this.rigImages["hand_down_right"], 0, pose.bodyY);
      }
      if (pose.handOverlay) {
        const slvImg = this._getTintedLayer(pose.handOverlay.replace("hand_", "sleeve_"), sleeveTintHex);
        const handDx =
          pose.handOverlay === "hand_wave_wait"
            ? Math.round(Math.sin(now / 160))
            : pose.handOverlay === "hand_cheeks_shock"
            ? Math.round(pose.headX * 0.5)
            : 0;
        if (slvImg) ctx.drawImage(slvImg, 0, pose.bodyY);
        if (this.rigImages[pose.handOverlay]) ctx.drawImage(this.rigImages[pose.handOverlay], handDx, pose.bodyY);
      }

      this._drawCosmetics(ctx, pose.headX, pose.headY, 45 + pose.bodyY, now, cols.cosmeticHex);
    }

    _renderRigTo80(ctx, mode, t, now) {
      ctx.clearRect(0, 0, 80, 80);
      ctx.imageSmoothingEnabled = false;
      if (!this.rigReady) return;

      const skin = this.state.skin || "techwear";
      const hair = resolveHairKey(this.state.hairStyle);
      const cols = this._getActivePartColors();
      const pose = this._getPose(mode, t, now);
      const accent = cols.accentHex || this.state.accentHex;
      const sleeveTintHex = cols.outfitHex || SKIN_SLEEVE_DEFAULT[skin] || null;

      if (!this.state.walking && mode === "idle_sleep") {
        const breath = Math.round(Math.sin(t * 2.0) * 0.5);
        if (this.rigImages["prop_bed_bg"]) ctx.drawImage(this.rigImages["prop_bed_bg"], 0, 0);
        const hbSleep = this._getTintedLayer("hair_back_" + hair, cols.hairHex);
        if (hbSleep) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(12, 0, 45, 70);
          ctx.clip();
          ctx.drawImage(hbSleep, 1, breath);
          ctx.restore();
        }
        const drawHead = (img, maxH) => {
          if (img) ctx.drawImage(img, 0, 0, 80, maxH, 1, breath, 80, maxH);
        };
        drawHead(this.rigImages["base_body"], 45);
        drawHead(this.rigImages["face_sleep"], 45);
        drawHead(this._getTintedLayer("hair_front_" + hair, cols.hairHex), 47);
        drawHead(this._getTintedLayer("hair_accent_" + hair, cols.accentHex), 47);
        drawHead(this._getTintedLayer("horns_coral", cols.hornsHex), 45);
        const tb = this._getTintedLayer("tail_body_3f", cols.tailHex);
        const ta = this._getTintedLayer("tail_accent_3f", cols.accentHex);
        if (tb) ctx.drawImage(tb, pose.tailFrame * 80, 0, 80, 80, 8, 3 + breath, 80, 80);
        if (ta) ctx.drawImage(ta, pose.tailFrame * 80, 0, 80, 80, 8, 3 + breath, 80, 80);
        if (this.rigImages["prop_bed_fg"]) ctx.drawImage(this.rigImages["prop_bed_fg"], 0, breath);
        const trim = this._getTintedLayer("prop_bed_trim", cols.accentHex);
        if (trim) ctx.drawImage(trim, 0, breath);
        return;
      }

      if (mode === "dead") {
        const twitch = Math.floor(t * 2.5) % 4 === 0 ? 1 : 0;
        const hbDead = this._getTintedLayer("hair_back_" + hair, cols.hairHex);
        if (hbDead) ctx.drawImage(hbDead, 0, 0, 80, 50, -9, 20, 80, 50);
        const tbDead = this._getTintedLayer("tail_body_3f", cols.tailHex);
        const taDead = this._getTintedLayer("tail_accent_3f", cols.accentHex);
        if (tbDead) ctx.drawImage(tbDead, 0, 0, 80, 80, 15, -2 + twitch, 80, 80);
        if (taDead) ctx.drawImage(taDead, 0, 0, 80, 80, 15, -2 + twitch, 80, 80);
        if (this.rigImages["prop_dead_skin"]) ctx.drawImage(this.rigImages["prop_dead_skin"], 0, 0);
        const dBody = this._getTintedLayer("prop_dead_body", sleeveTintHex);
        const dAcc = this._getTintedLayer("prop_dead_accent", cols.accentHex);
        if (dBody) ctx.drawImage(dBody, 0, 0);
        if (dAcc) ctx.drawImage(dAcc, 0, 0);
        const drawDeadHead = (img, maxH) => {
          if (img) ctx.drawImage(img, 0, 0, 80, maxH, -9, 20, 80, maxH);
        };
        drawDeadHead(this.rigImages["base_body"], 45);
        drawDeadHead(this.rigImages["face_dead"], 45);
        drawDeadHead(this._getTintedLayer("hair_front_" + hair, cols.hairHex), 46);
        drawDeadHead(this._getTintedLayer("hair_accent_" + hair, cols.accentHex), 46);
        drawDeadHead(this._getTintedLayer("horns_coral", cols.hornsHex), 45);
        const r = (x, y, w, h, c) => {
          ctx.fillStyle = c;
          ctx.fillRect(Math.round(x), Math.round(y), w, h);
        };
        for (let i = 0; i < 3; i++) {
          const ang = t * 4.2 + (i * Math.PI * 2) / 3;
          const sx = Math.round(24 + Math.cos(ang) * 13);
          const sy = Math.round(31 + Math.sin(ang) * 3.0);
          const col = i === 0 ? "#FACC15" : i === 1 ? "#FEF08A" : "#38BDF8";
          r(sx - 1, sy, 3, 1, col);
          r(sx, sy - 1, 1, 3, col);
        }
        if (Math.floor(t * 3.5) % 2 === 0) {
          r(54, 24, 13, 12, "#161A26");
          r(55, 25, 11, 10, "#1E2536");
          r(57, 27, 7, 1, "#EF4444");
          r(58, 29, 5, 1, "#EF4444");
          r(60, 31, 1, 1, "#EF4444");
          r(62, 30, 1, 1, "#F87171");
          r(64, 30, 1, 1, "#F87171");
          r(63, 31, 1, 1, "#F87171");
          r(62, 32, 1, 1, "#F87171");
          r(64, 32, 1, 1, "#F87171");
        }
        return;
      }

      this._drawBgProp(ctx, mode, t, accent);
      this._drawCharacterCore(ctx, skin, hair, cols, pose, now, mode);
      this._drawFgProp(ctx, mode, t, accent, pose.bodyY, sleeveTintHex);
    }

    _spawnParticle(type, x, y, vx, vy, life) {
      if (this.state.particles.length >= 16) this.state.particles.shift();
      this.state.particles.push({ type, x, y, vx, vy, life, age: 0, phase: Math.random() * 6.28 });
    }

    _tick(dt, now) {
      if (!this.ctx || !this._rigCtx) return;
      if (this.state.autoIdle && !this.state.offline && !this.state.walking && this.state.inAutoIdleCycle) {
        this.state.idleElapsedSec += dt;
        const spec = IDLE_CYCLE_ORDER[this.state.idleStepIdx] || IDLE_CYCLE_ORDER[0];
        if (this.state.idleElapsedSec >= spec.duration + (this.state.idleJitterSec || 0)) {
          this.state.idleElapsedSec = 0;
          this.state.idleStepIdx = (this.state.idleStepIdx + 1) % IDLE_CYCLE_ORDER.length;
          this.state.idleJitterSec = Math.random() * 2.6 - 0.8;
          const nextIdleState = IDLE_CYCLE_ORDER[this.state.idleStepIdx].state;
          this.setState(nextIdleState, true);
          if (this.callbacks.onIdleTransition) this.callbacks.onIdleTransition(nextIdleState);
        }
      }

      const sz = this.canvas.width;
      const t = now / 1000;
      const mode = this.state.mode;

      if (this.state.walking && Math.random() < dt * 4.5) {
        this._spawnParticle("dust", sz * 0.5, sz - 6, -this.state.facing * (12 + Math.random() * 14), -8 - Math.random() * 6, 0.45);
      } else if (mode === "idle_tea" && Math.random() < dt * 1.4) {
        this._spawnParticle("steam", sz * 0.42, sz * 0.56, 1, -11, 1.0);
      } else if (mode === "idle_sleep" && Math.random() < dt * 1.1) {
        this._spawnParticle("zzz", sz * 0.62, sz * 0.34, 8, -13, 1.6);
      } else if (mode === "idle_music" && Math.random() < dt * 1.4) {
        this._spawnParticle("note", sz * (0.24 + Math.random() * 0.52), sz * 0.22, (Math.random() - 0.5) * 8, -14, 1.2);
      } else if (mode === "dead" && Math.random() < dt * 1.0) {
        this._spawnParticle("soul", sz * 0.32, sz * 0.45, 0, -16, 1.8);
      } else if ((mode === "interact_headpat" || mode === "expr_shy") && Math.random() < dt * 2.6) {
        this._spawnParticle("heart", sz * (0.25 + Math.random() * 0.5), sz * 0.2, (Math.random() - 0.5) * 10, -18, 1.0);
      } else if ((mode === "expr_starry" || mode === "expr_proud" || mode === "expr_proud_smug" || mode === "interact_highfive" || mode === "deploying") && Math.random() < dt * 2.2) {
        this._spawnParticle("sparkle", sz * (0.18 + Math.random() * 0.64), sz * (0.16 + Math.random() * 0.35), (Math.random() - 0.5) * 12, -16, 0.85);
      } else if (mode === "error" && Math.random() < dt * 1.3) {
        this._spawnParticle("sweat", sz * 0.72, sz * 0.22, 2, 16, 0.85);
      }

      this.ctx.clearRect(0, 0, sz, sz);
      const spriteSize = this.scale === 2 ? 160 : 80;
      const drawX = Math.floor((sz - spriteSize) / 2);
      const drawY = sz - spriteSize - 2;
      this._renderRigTo80(this._rigCtx, mode, t, now);
      this.ctx.imageSmoothingEnabled = false;
      if (this.state.facing < 0) {
        this.ctx.save();
        this.ctx.translate(drawX + spriteSize, drawY);
        this.ctx.scale(-1, 1);
        this.ctx.drawImage(this._rigCanvas, 0, 0, 80, 80, 0, 0, spriteSize, spriteSize);
        this.ctx.restore();
      } else {
        this.ctx.drawImage(this._rigCanvas, 0, 0, 80, 80, drawX, drawY, spriteSize, spriteSize);
      }

      for (let i = this.state.particles.length - 1; i >= 0; i--) {
        const p = this.state.particles[i];
        p.age += dt;
        if (p.age >= p.life) {
          this.state.particles.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.type === "soul" || p.type === "steam" || p.type === "note") {
          p.x += Math.sin(p.age * 4 + p.phase) * 10 * dt;
        }
        const a = Math.max(0, 1 - p.age / p.life);
        this._drawParticle(p.type, p.x, p.y, a);
      }
    }

    _drawParticle(type, x, y, alpha) {
      const ctx = this.ctx;
      const rx = Math.round(x);
      const ry = Math.round(y);
      ctx.save();
      ctx.globalAlpha = alpha;
      if (type === "dust") {
        ctx.globalAlpha = alpha * 0.65;
        ctx.fillStyle = "#94A3B8";
        ctx.fillRect(rx, ry, 3, 2);
      } else if (type === "heart") {
        ctx.fillStyle = this.state.accentHex;
        const pat = ["01010", "11111", "11111", "01110", "00100"];
        for (let r = 0; r < pat.length; r++) {
          for (let c = 0; c < 5; c++) {
            if (pat[r][c] === "1") ctx.fillRect(rx + c * 2, ry + r * 2, 2, 2);
          }
        }
      } else if (type === "note") {
        ctx.fillStyle = this.state.accentHex;
        ctx.fillRect(rx + 4, ry, 2, 8);
        ctx.fillRect(rx + 6, ry, 4, 2);
        ctx.fillRect(rx, ry + 6, 6, 4);
      } else if (type === "steam") {
        ctx.globalAlpha = alpha * 0.65;
        ctx.fillStyle = "#CBD5E1";
        ctx.fillRect(rx, ry, 2, 4);
        ctx.fillRect(rx + 2, ry - 4, 2, 4);
      } else if (type === "zzz") {
        ctx.globalAlpha = alpha * 0.85;
        ctx.fillStyle = "#94A3B8";
        ctx.fillRect(rx, ry, 6, 2);
        ctx.fillRect(rx + 2, ry + 2, 2, 2);
        ctx.fillRect(rx, ry + 4, 6, 2);
      } else if (type === "sparkle") {
        ctx.fillStyle = "#FDE047";
        ctx.fillRect(rx + 2, ry, 2, 6);
        ctx.fillRect(rx, ry + 2, 6, 2);
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(rx + 2, ry + 2, 2, 2);
      } else if (type === "sweat") {
        ctx.fillStyle = "#38BDF8";
        ctx.fillRect(rx + 2, ry, 2, 2);
        ctx.fillRect(rx, ry + 2, 6, 4);
        ctx.fillRect(rx + 2, ry + 6, 2, 2);
      } else if (type === "soul") {
        ctx.globalAlpha = alpha * 0.88;
        ctx.fillStyle = "#E2E8F0";
        ctx.fillRect(rx + 2, ry, 6, 2);
        ctx.fillRect(rx, ry + 2, 10, 6);
        ctx.fillRect(rx + 2, ry + 8, 6, 2);
        ctx.fillRect(rx + 4, ry + 10, 2, 2);
        ctx.fillStyle = "#0F172A";
        ctx.fillRect(rx + 2, ry + 4, 2, 2);
        ctx.fillRect(rx + 6, ry + 4, 2, 2);
      }
      ctx.restore();
    }
  }

  const sdk = {
    ReefCompanionEngine,
    resolveDisplayPx,
    ASSET_KEYS,
    SKIN_SLEEVE_DEFAULT,
    SKINS_CATALOG,
    HAIR_CATALOG,
    COSMETICS_CATALOG,
    ALL_STATES,
    IDLE_CYCLE_ORDER,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = sdk;
  } else {
    root.ReefCompanionSDK = sdk;
    root.ReefCompanionEngine = ReefCompanionEngine;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
