/* global PIXI */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const appRoot = $("app");
  const canvas = $("stage");
  const frameAction = $("frame-action");
  const bubble = $("bubble");
  // 气泡垂直位置在 fitSpine 中按角色头顶动态计算，避免消息区留白把气泡与角色拉开。
  const bubbleText = $("bubble-text");
  const replyImage = $("reply-image");
  const logEl = $("log");
  const inputEl = $("input");
  const chatEl = $("chat");
  const settingsEl = $("settings");
  const toastEl = $("toast");
  const statusDot = $("dot");
  const statusText = $("status-text");
  const variantLabel = $("variant-label");
  const fallbackEl = $("fallback");
  const fallbackImage = $("fallback-image");

  const bridge = window.pet || {
    getConfig: async () => ({}),
    saveConfig: async (patch) => patch,
    captureScreen: async () => {
      throw new Error("请通过 Electron 启动桌宠");
    },
    getScreenSource: async () => {
      throw new Error("请通过 Electron 启动桌宠");
    },
    saveScreenRecording: async () => "",
    cleanupProactiveRecordings: async () => {},
    showContextMenu: async () => {},
    openExternal: async () => {},
    setIgnoreMouse: () => {},
    resizeWindow: async () => null,
    moveWindow: () => {},
    moveWindowClamped: () => {},
    startWalk: () => {},
    stopWalk: () => {},
    hideWindow: () => {},
    quit: () => {},
    onGlobalMouse: () => () => {},
    onCommand: () => () => {},
    setScreenCompanion: () => {},
  };

  let cfg = {
    serverUrl: "ws://127.0.0.1:9080/astrbot/seele",
    token: "seele-desktop-local-token-2026",
    clientId: "seele-pc",
    userName: "主人",
    autoConnect: true,
    volume: 0.9,
    bubbleMs: 16000,
    clickThrough: false,
    gazeFollow: true,
    gazeStrength: 1.2,
    animationSpeed: 0.5,
    petScale: 1,
    birthday: "",
    randomActionMinSec: 40,
    randomActionMaxSec: 80,
    ambientVoiceMinSec: 180,
    ambientVoiceMaxSec: 360,
    weatherVoiceBoost: 2,
    window: { width: 420, height: 640 },
    screenPrompt: "（看一下我的屏幕，用希儿的语气简短说说我在做什么。）",
    imagePrompt: "（看看这张图，用希儿的语气说说你看到了什么。）",
    screenFeed: false,
    screenFeedInterval: 300,
    proactiveRecord: false,
    recordIntervalSec: 300,
    recordDurationSec: 5,
    recordWidth: 1280,
    recordHeight: 720,
    recordFps: 30,
    recordVideoBits: 3_000_000,
    recordAudio: false,
    recordAudioSource: "system",
    recordedClipLimit: 5,
    proactiveVideoInbox: "",
  };

  let ws = null;
  let connected = false;
  // 用户开关：关闭后断开连接并停止自动重连，重启后保持关闭。
  let connectionEnabled = true;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let reconnectDelay = 1200;
  let pendingRequest = null;
  let pendingRequestTimer = null;
  const CHAT_RESPONSE_TIMEOUT_MS = 90000;
  let settingsOpen = false;
  let chatOpen = false;
  let chatPanelHeightPx = 0;
  let voiceMode = false;
  let voiceRecorder = null;
  let voiceStream = null;
  let voiceChunks = [];
  let voiceRecording = false;
  let controlsVisible = false;
  let controlsHideTimer = null;
  let mouseIgnored = true;
  let lastPointer = { x: 0, y: 0 };
  let bubbleTimer = null;
  let messageAreaHeightPx = 0;
  let toastTimer = null;
  let drag = null;
  let settingsDrag = null;
  let suppressPetClickUntil = 0;
  let specialActive = false;
  let specialLoop = false;
  let lastScreenData = "";
  let lastScreenAt = 0;
  let screenFollowupUntil = 0;
  let recordingScreen = false;
  let framePlaying = false;
  let activeFrameKey = null;
  let frameAlign = null;
  let precomputedFrameBoxes = {};
  const frameFirstFrameCache = new Map();
  let walkMotion = null;
  let actionSequence = null;
  let boxSwitchTimer = null;
  let returnGuardTimer = null;
  const RETURN_GUARD_MS = 3000;
  let frameFadeTimer = null;
  let frameFadeRaf = null;
  let randomActionTimer = null;
  let lastInteractionAt = Date.now();
  let weather = null;
  let weatherRefreshTimer = null;
  let audioCaps = {
    tts: false,
    svc: false,
    ttsName: "",
    ttsHint: "",
    svcName: "",
    screenCompanion: false,
  };
  let externalScreenCompanion = false;
  let screenWatchTimer = null;
  let screenWatchBusy = false;
  let recordWatchTimer = null;
  let recordWatchBusy = false;

  let app = null;
  let spine = null;
  let spineBounds = { x: 0, y: 0, width: 0, height: 0 };
  let uiScale = 1;
  let spineNativeBounds = null;
  let spineNativeRect = null;
  let petWindowTimer = null;
  let petResizeSeq = 0;
  let variantIndex = 0;
  let loadToken = 0;
  let idleName = null;
  let animNames = [];
  let headBone = null;
  let eyeBones = [];
  let eyeSlots = [];
  let eyeVisuals = [];
  let eyeVisualBases = [];
  let headBase = null;
  let eyeBases = [];
  let spineBase = { x: 0, y: 0 };
  let gaze = { x: 0, y: 0 };
  let gazeTarget = { x: 0, y: 0 };
  // 头部比眼珠慢一点，避免头/发瞬间甩到目标位置。
  let headGaze = { x: 0, y: 0 };
  let gazeSuppressedUntil = 0;

  const audio = new Audio();
  audio.preload = "auto";
  const clickAudio = new Audio();
  clickAudio.preload = "auto";
  let voices = [];

  // 连续抽中降权：每个池只跟踪“上一轮成功播放项 + 连续次数”。
  // 第1次=原权重，第2次=原权重×5%，第3次=0；换其他项成功后旧项清零。
  // 计数在动作成功播放完成且无继续位移时提交（finalizeFrameAction）。
  const DECAY_SECOND = 0.05;
  // 降权计数按形态隔离：每个形态各自维护独立计数，切换形态互不影响。
  const decayState = {
    action: Object.create(null),
    mixed: Object.create(null),
    bound: Object.create(null),
    special: Object.create(null),
  };
  let pendingSelection = null;
  let pendingVoicePoolId = null;

  function decayPool(id, form = variantIndex + 1) {
    const formKey = String(form);
    if (id === "action" || id === "mixed" || id === "special_confused") {
      const map = id === "special_confused" ? decayState.special : decayState[id];
      if (!map[formKey]) map[formKey] = { last: null, count: 0 };
      return map[formKey];
    }
    const key = formKey + ":" + String(id).slice(6);
    if (!decayState.bound[key])
      decayState.bound[key] = { last: null, count: 0 };
    return decayState.bound[key];
  }

  function decayWeight(pool, key, base) {
    if (pool.last === key && pool.count > 0) {
      if (pool.count >= 2) return 0;
      return base * DECAY_SECOND;
    }
    return base;
  }

  function decayCommit(pool, key, resetOnSecond = false) {
    if (!key) return;
    if (pool.last === key) pool.count += 1;
    else {
      pool.last = key;
      pool.count = 1;
    }
    // 单条池专用：连续第2次后清零计数，避免第3次降为0导致唯一语音静音，
    // 也避免计数无限累积（将来加第二条时能立即按正常降权规则运行）。
    if (resetOnSecond && pool.count >= 2) {
      pool.last = null;
      pool.count = 0;
    }
  }

  function commitPendingSelection() {
    if (!pendingSelection) return;
    const sel = pendingSelection;
    pendingSelection = null;
    const form = sel.form || variantIndex + 1;
    decayCommit(decayPool("action", form), sel.actionKey);
    if (sel.voiceKey && sel.voicePoolId) {
      decayCommit(decayPool(sel.voicePoolId, form), sel.voiceKey);
    }
  }

  function clearPendingSelection() {
    pendingSelection = null;
    pendingVoicePoolId = null;
  }

  const VARIANT_COUNT = 4;
  const PET_BASE_HEIGHT = 560;
  // 参考截图黄框/红框，留一点余量，避免卡在极端尺寸导致比例失真。
  const PET_SCALE_MIN = 0.4;
  const PET_SCALE_MAX = 0.6;
  const MODEL_FIT = 0.86;
  // 先只给形态 1 做头/发跟随；效果稳定后再逐个开放其他形态。
  const HEAD_FOLLOW_VARIANTS = new Set([0, 1, 2, 3]);
  const clampPetScale = (value) =>
    Math.max(PET_SCALE_MIN, Math.min(PET_SCALE_MAX, Number(value) || 1));
  const PET_GUTTER = { left: 56, right: 12, top: 12, bottom: 12 };
  // 四形态分别按截图主体中心校准，目标为窗口中心。
  const MODEL_X_OFFSET_BY_VARIANT = { 0: -8, 1: -10, 2: -8, 3: -6 };
  // 帧动画相对对应形态待机画面的水平残差。
  const FRAME_X_OFFSET_BY_VARIANT = { 0: -3, 1: 3, 2: 0, 3: -2 };
  // 以形态 1 的眼动为基准，兼容其他三套模型的实际槽位命名。
  const EYE_SLOT_NAMES = [
    "眼珠",
    "疑惑-认真-微笑-瞳孔",
    "微笑-疑惑-眼珠",
    "开心-眼珠",
    "微笑-疑惑-瞳孔",
    "微笑-高光",
    "微笑-疑惑-高光",
  ];
  // 吃东西/喝东西共用同一个手部到嘴边动作，穿模时看起来都是“吃东西”，一并禁用。
  // 走路/出发也不进入自动情绪动作，只在点击时由帧动画触发。
  const FORBIDDEN_ANIM = /吃|喝|eat|drink|feed|food|走|出发|walk/i;
  // 形态 1~4 各自可用的帧动画；没有的动作用 Spine 自身动作兜底。
  // 形态 1/4 只走路，形态 2/3 只走路朝左；不包含吃东西、喝东西、待机。
  const FRAME_ACTIONS_BY_VARIANT = {
    0: {
      wave: "./assets/frames/01/wave.webm",
      happy: "./assets/frames/01/happy.webm",
      confused: "./assets/frames/01/confused.webm",
      arms_crossed: "./assets/frames/01/arms_crossed.webm",
      clap: "./assets/frames/01/clap.webm",
      walk: "./assets/frames/01/walk.webm",
      walk_left: "./assets/frames/01/walk_left.webm",
      box: "./assets/frames/01/box.webm",
    },
    1: {
      wave: "./assets/frames/02/wave.webm",
      happy: "./assets/frames/02/happy.webm",
      confused: "./assets/frames/02/confused.webm",
      clap: "./assets/frames/02/clap.webm",
      walk_left: "./assets/frames/02/walk_left.webm",
    },
    2: {
      wave: "./assets/frames/03/wave.webm",
      walk_left: "./assets/frames/03/walk_left.webm",
    },
    3: {
      wave: "./assets/frames/04/wave.webm",
      happy: "./assets/frames/04/happy.webm",
      confused: "./assets/frames/04/confused.webm",
      clap: "./assets/frames/04/clap.webm",
      walk: "./assets/frames/04/walk.webm",
    },
  };

  // 裁切后的视频宽高比，用来保证窗口至少能完整容纳最宽的动作帧（例如搬箱子）。
  const FRAME_ASPECT_BY_VARIANT = {
    0: {
      wave: 242 / 320,
      happy: 238 / 330,
      confused: 262 / 332,
      arms_crossed: 224 / 320,
      clap: 220 / 320,
      walk: 214 / 318,
      walk_left: 214 / 318,
      box: 290 / 318,
    },
    1: {
      wave: 220 / 324,
      happy: 224 / 334,
      confused: 258 / 330,
      clap: 206 / 324,
      walk_left: 200 / 324,
    },
    2: {
      wave: 226 / 332,
      walk_left: 214 / 332,
    },
    3: {
      wave: 246 / 326,
      happy: 250 / 328,
      confused: 260 / 330,
      clap: 246 / 318,
      walk: 244 / 316,
    },
  };

  // 裁切后的实际画面几何。所有动作按同一个“源图像素 -> 屏幕像素”比例缩放，
  // 并统一以原图中心 x=169、脚底 y=333 对齐，避免不同动作各自按裁切高度缩放。
  const FRAME_METRICS_BY_VARIANT = {
    0: {
      wave: { x: 35, y: 15, w: 242, h: 320 },
      happy: { x: 32, y: 5, w: 238, h: 330 },
      confused: { x: 41, y: 4, w: 262, h: 332 },
      arms_crossed: { x: 39, y: 15, w: 224, h: 320 },
      clap: { x: 40, y: 15, w: 220, h: 320 },
      walk: { x: 42, y: 17, w: 214, h: 318 },
      walk_left: { x: 60, y: 17, w: 214, h: 318 },
      box: { x: 10, y: 17, w: 290, h: 318 },
    },
    1: {
      wave: { x: 36, y: 9, w: 220, h: 324 },
      happy: { x: 44, y: 2, w: 224, h: 334 },
      confused: { x: 49, y: 7, w: 258, h: 330 },
      clap: { x: 50, y: 9, w: 206, h: 324 },
      walk_left: { x: 55, y: 10, w: 200, h: 324 },
    },
    2: {
      wave: { x: 56, y: 3, w: 226, h: 332 },
      walk_left: { x: 67, y: 4, w: 214, h: 332 },
    },
    3: {
      wave: { x: 26, y: 6, w: 246, h: 326 },
      happy: { x: 21, y: 4, w: 250, h: 328 },
      confused: { x: 22, y: 7, w: 260, h: 330 },
      clap: { x: 26, y: 8, w: 246, h: 318 },
      walk: { x: 25, y: 10, w: 244, h: 316 },
    },
  };

  function frameActionsForVariant(index = variantIndex) {
    return FRAME_ACTIONS_BY_VARIANT[index] || {};
  }

  function randomFrameKey(includeWalk = false) {
    const actions = frameActionsForVariant();
    let keys = Object.keys(actions);
    if (!includeWalk) {
      const filtered = keys.filter(
        (key) => key !== "walk" && key !== "walk_left",
      );
      if (filtered.length) keys = filtered;
    }
    if (!keys.length) return null;
    const pool = decayPool("action");
    const entries = keys.map((key) => ({
      key,
      weight: decayWeight(pool, key, 1),
    }));
    const picked = weightedPickGeneric(entries);
    return picked ? picked.key : null;
  }

  function uid() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function reportPetStatus(extra = {}) {
    if (!bridge.reportStatus) return;
    try {
      bridge.reportStatus({
        connected,
        text: statusText.textContent,
        kind: statusDot.className,
        variant: variantIndex + 1,
        audioCaps,
        ...extra,
      });
    } catch {
      /* ignore */
    }
  }

  function setStatus(text, kind) {
    statusText.textContent = text;
    statusDot.className = kind || "";
    const switchState = $("cfg-connect-state");
    if (switchState) {
      switchState.textContent = connectionEnabled
        ? connected
          ? "已连接"
          : "等待连接"
        : "已断开";
    }
    reportPetStatus();
  }

  function applyExternalConfig(next) {
    if (!next || typeof next !== "object") return;
    const previous = { ...cfg };
    cfg = { ...cfg, ...next };
    cfg.petScale = clampPetScale(cfg.petScale);
    const reconnectNeeded =
      previous.serverUrl !== cfg.serverUrl ||
      previous.token !== cfg.token ||
      previous.clientId !== cfg.clientId ||
      previous.userName !== cfg.userName ||
      previous.autoConnect !== cfg.autoConnect;
    if (spine) {
      spine.state.timeScale = Math.max(
        0.1,
        Math.min(2, Number(cfg.animationSpeed) || 0.5),
      );
    }
    if (!cfg.gazeFollow) {
      gaze = { x: 0, y: 0 };
      gazeTarget = { x: 0, y: 0 };
      headGaze = { x: 0, y: 0 };
    }
    connectionEnabled = cfg.autoConnect !== false;
    if (!connectionEnabled) {
      disconnectConnection();
      setStatus("已断开", "offline");
    } else if (reconnectNeeded) {
      connect();
    }
    const scaleChanged =
      Number(previous.petScale) !== Number(cfg.petScale);
    if (next._preview !== true || scaleChanged) {
      // 预览只在尺寸变化时重算；正式保存则重新应用一次，确保失败后重试。
      applyPetWindowSize(false).catch((error) => {
        console.warn("apply external pet size failed", error);
      });
    }
    sendAudioSettings();
    startScreenWatch();
    startRecordWatch();
    reportPetStatus();
  }

  function setIgnoreMouse(ignore) {
    ignore = !!ignore;
    mouseIgnored = ignore;
    bridge.setIgnoreMouse(ignore);
  }

  function setControlsVisible(visible) {
    visible = !!visible;
    if (visible === controlsVisible) return;
    controlsVisible = visible;
    appRoot.classList.toggle("controls-visible", visible);
  }

  function showControls() {
    clearTimeout(controlsHideTimer);
    controlsHideTimer = null;
    setControlsVisible(true);
  }

  function hideControls() {
    clearTimeout(controlsHideTimer);
    controlsHideTimer = null;
    setControlsVisible(false);
  }

  function scheduleHideControls() {
    if (!controlsVisible || settingsOpen || chatOpen) return;
    if (controlsHideTimer) return;
    controlsHideTimer = setTimeout(() => {
      controlsHideTimer = null;
      setControlsVisible(false);
    }, 900);
  }

  function toast(text, ms = 2200) {
    toastEl.textContent = text;
    toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), ms);
  }

  function hideBubble() {
    clearTimeout(bubbleTimer);
    bubbleTimer = null;
    bubble.classList.add("hidden");
  }

  function showBubble(text, duration = cfg.bubbleMs) {
    if (!text) return;
    // 聊天面板打开时消息已经在聊天记录里，不再额外弹气泡。
    if (chatOpen) {
      hideBubble();
      return;
    }
    bubbleText.textContent = text;
    replyImage.classList.add("hidden");
    bubble.classList.remove("hidden");
    clearTimeout(bubbleTimer);
    if (duration > 0) {
      bubbleTimer = setTimeout(hideBubble, duration);
    }
  }

  function showReplyImage(dataUrl) {
    if (!dataUrl) return;
    if (chatOpen) return;
    replyImage.src = dataUrl;
    replyImage.classList.remove("hidden");
    bubble.classList.remove("hidden");
  }

  function addLog(role, text) {
    if (!text) return;
    const row = document.createElement("div");
    row.className = `msg ${role}`;
    const who = document.createElement("div");
    who.className = "who";
    who.textContent = role === "user" ? "你" : role === "bot" ? "希儿" : "!";
    const body = document.createElement("div");
    body.className = "body";
    body.textContent = text;
    row.append(who, body);
    logEl.appendChild(row);
    while (logEl.childElementCount > 80) logEl.firstElementChild.remove();
    logEl.scrollTop = logEl.scrollHeight;
  }

  function ensureInteractive() {
    if (!cfg.clickThrough) return;
    // 从托盘/快捷键打开面板时，自动关闭穿透，否则窗口收不到鼠标事件。
    cfg.clickThrough = false;
    setIgnoreMouse(false);
    bridge.saveConfig({ clickThrough: false }).catch(() => {});
    toast("已关闭鼠标穿透");
  }

  function updateChatPanelStyle() {
    chatPanelHeightPx = chatOpen ? chatPanelHeightForLayout() : 0;
    chatEl.style.setProperty(
      "--chat-panel-height",
      `${Math.max(140, chatPanelHeightPx - 16)}px`,
    );
  }

  function openChat(focus = true) {
    ensureInteractive();
    markInteraction();
    stopWalkMotion();
    clearTimeout(bubbleTimer);
    bubbleTimer = null;
    bubble.classList.add("hidden");
    chatOpen = true;
    chatEl.classList.remove("hidden");
    setIgnoreMouse(false);
    showControls();
    // 聊天开关只更新面板高度，不调整窗口，也不重新适配模型。
    updateChatPanelStyle();
    if (focus) {
      setTimeout(() => inputEl.focus(), 30);
    }
    logEl.scrollTop = logEl.scrollHeight;
  }

  function closeChat() {
    stopVoiceRecording();
    if (voiceMode) setVoiceMode(false);
    chatOpen = false;
    chatPanelHeightPx = 0;
    chatEl.classList.add("hidden");
    chatEl.style.setProperty("--chat-panel-height", "0px");
    inputEl.blur();
    markInteraction();
    updateHover(lastPointer.x, lastPointer.y);
  }

  function updateAudioCapabilities() {
    const tts = $("cfg-use-tts");
    const svc = $("cfg-use-svc");
    if (!tts || !svc) return;
    tts.disabled = !audioCaps.tts;
    svc.disabled = !audioCaps.svc;
    if (!audioCaps.tts) tts.checked = false;
    else tts.checked = cfg.useTts !== false;
    if (!audioCaps.svc) svc.checked = false;
    else svc.checked = cfg.useSvc === true;
    $("tts-state").textContent = audioCaps.tts
      ? `已检测${audioCaps.ttsName ? ` · ${audioCaps.ttsName}` : ""}`
      : audioCaps.ttsHint || (connected ? "未检测" : "等待连接");
    $("svc-state").textContent = audioCaps.svc
      ? `已检测${audioCaps.svcName ? ` · ${audioCaps.svcName}` : ""}`
      : connected
        ? "未检测"
        : "等待连接";
    $("tts-state").classList.toggle("available", audioCaps.tts);
    $("svc-state").classList.toggle("available", audioCaps.svc);
  }

  function updateScreenCapabilities() {
    externalScreenCompanion = audioCaps.screenCompanion === true;
    try {
      bridge.setScreenCompanion(externalScreenCompanion);
    } catch {
      /* 老版本 preload 没有这个接口时忽略 */
    }
    const note = $("screen-feed-note");
    if (note) {
      note.textContent = externalScreenCompanion
        ? "已检测到 AstrBot astrbot_plugin_screen_companion：主动识屏由 AstrBot 接管，桌宠只负责共享截图。"
        : connected
          ? "未检测到 astrbot_plugin_screen_companion：桌宠会自行定时截屏并交给 AstrBot 识别。"
          : "连接 AstrBot 后生效；未检测到 astrbot_plugin_screen_companion 时由桌宠自行定时识屏。";
    }
    startScreenWatch();
    startRecordWatch();
  }

  function sendAudioSettings() {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: "audio_settings",
        useTts: cfg.useTts !== false,
        useSvc: cfg.useSvc === true,
      }),
    );
  }

  function openSettings() {
    ensureInteractive();
    markInteraction();
    stopWalkMotion();
    settingsOpen = true;
    settingsEl.classList.remove("hidden");
    setIgnoreMouse(false);
    showControls();
    $("cfg-connect").checked = connectionEnabled;
    $("cfg-connect-state").textContent = connectionEnabled
      ? connected
        ? "已连接"
        : "等待连接"
      : "已断开";
    $("cfg-url").value = cfg.serverUrl || "";
    $("cfg-token").value = cfg.token || "";
    $("cfg-client").value = cfg.clientId || "";
    $("cfg-user").value = cfg.userName || "";
    $("cfg-screen-feed").checked = cfg.screenFeed === true;
    $("cfg-screen-interval").value = String(
      Math.max(
        1,
        Math.min(60, Math.round((Number(cfg.screenFeedInterval) || 300) / 60)),
      ),
    );
    $("cfg-proactive-record").checked = cfg.proactiveRecord === true;
    $("cfg-record-interval").value = String(
      Math.max(
        1,
        Math.min(60, Math.round((Number(cfg.recordIntervalSec) || 300) / 60)),
      ),
    );
    $("cfg-record-duration").value = String(
      Math.max(1, Math.min(20, Number(cfg.recordDurationSec) || 10)),
    );
    $("cfg-record-resolution").value =
      Number(cfg.recordWidth) === 1920 ? "1080" :
      Number(cfg.recordWidth) === 1200 ? "680" : "720";
    $("cfg-record-fps").value = [15, 30, 60].includes(Number(cfg.recordFps))
      ? String(cfg.recordFps) : "30";
    $("cfg-record-audio").checked = cfg.recordAudio === true;
    $("cfg-record-limit").value = String(
      Math.max(1, Math.min(100, Number(cfg.recordedClipLimit) || 5)),
    );
    $("cfg-proactive-inbox").value = cfg.proactiveVideoInbox || "";
    $("cfg-click-through").checked = cfg.clickThrough === true;
    $("cfg-gaze-follow").checked = cfg.gazeFollow !== false;
    $("cfg-birthday").value = cfg.birthday || "";
    $("cfg-gaze-strength").value = String(cfg.gazeStrength ?? 1.2);
    $("cfg-gaze-value").value = String(cfg.gazeStrength ?? 1.2);
    $("cfg-animation-speed").value = String(cfg.animationSpeed ?? 0.5);
    $("cfg-animation-value").value = String(cfg.animationSpeed ?? 0.5);
    $("cfg-pet-scale").value = String(clampPetScale(cfg.petScale ?? 1));
    $("cfg-pet-scale-value").value = String(clampPetScale(cfg.petScale ?? 1));
    $("cfg-idle-min").value = String(cfg.randomActionMinSec ?? 40);
    $("cfg-idle-max").value = String(cfg.randomActionMaxSec ?? 80);
    $("cfg-volume").value = String(cfg.volume ?? 0.9);
    $("cfg-use-tts").checked = cfg.useTts !== false;
    $("cfg-use-svc").checked = cfg.useSvc === true;
    updateAudioCapabilities();
  }

  function closeSettings() {
    settingsOpen = false;
    settingsEl.classList.add("hidden");
    markInteraction();
    updateHover(lastPointer.x, lastPointer.y);
  }

  async function saveSettings() {
    const nextPetScale = clampPetScale(Number($("cfg-pet-scale").value) || 1);
    const idleMin = Math.min(
      3600,
      Math.max(5, Number($("cfg-idle-min").value) || 40),
    );
    const idleMax = Math.min(
      3600,
      Math.max(idleMin, Number($("cfg-idle-max").value) || 80),
    );
    const nextWindow = layoutWindowSize(nextPetScale);
    cfg = {
      ...cfg,
      serverUrl: $("cfg-url").value.trim(),
      token: $("cfg-token").value.trim(),
      clientId: $("cfg-client").value.trim() || "seele-pc",
      userName: $("cfg-user").value.trim() || "主人",
      autoConnect: $("cfg-connect").checked,
      screenFeed: $("cfg-screen-feed").checked,
      screenFeedInterval: Math.max(
        60,
        Number($("cfg-screen-interval").value || 5) * 60,
      ),
      proactiveRecord: $("cfg-proactive-record").checked,
      recordIntervalSec: Math.max(
        60,
        Number($("cfg-record-interval").value || 5) * 60,
      ),
      recordDurationSec: Math.max(
        1,
        Math.min(20, Number($("cfg-record-duration").value) || 10),
      ),
      recordWidth:
        $("cfg-record-resolution").value === "1080" ? 1920 :
        $("cfg-record-resolution").value === "680" ? 1200 : 1280,
      recordHeight:
        $("cfg-record-resolution").value === "1080" ? 1080 :
        $("cfg-record-resolution").value === "680" ? 680 : 720,
      recordFps: [15, 30, 60].includes(Number($("cfg-record-fps").value))
        ? Number($("cfg-record-fps").value) : 30,
      recordAudio: $("cfg-record-audio").checked,
      recordedClipLimit: Math.max(
        1,
        Math.min(100, Number($("cfg-record-limit").value) || 5),
      ),
      proactiveVideoInbox: $("cfg-proactive-inbox").value.trim(),
      clickThrough: $("cfg-click-through").checked,
      gazeFollow: $("cfg-gaze-follow").checked,
      birthday: $("cfg-birthday").value.trim(),
      gazeStrength: Number($("cfg-gaze-strength").value) || 1.2,
      animationSpeed: Number($("cfg-animation-speed").value) || 0.5,
      petScale: nextPetScale,
      randomActionMinSec: idleMin,
      randomActionMaxSec: idleMax,
      weatherVoiceBoost: Math.max(
        1,
        Math.min(5, Number(cfg.weatherVoiceBoost) || 2),
      ),
      useTts: audioCaps.tts ? $("cfg-use-tts").checked : cfg.useTts !== false,
      useSvc: audioCaps.svc ? $("cfg-use-svc").checked : cfg.useSvc === true,
      window: {
        ...(cfg.window || {}),
        width: nextWindow.width,
        height: nextWindow.height,
      },
      volume: Number($("cfg-volume").value) || 0.9,
    };
    try {
      await bridge.saveConfig(cfg);
      await applyPetWindowSize(chatOpen);
      sendAudioSettings();
      startScreenWatch();
    startRecordWatch();
    } catch (error) {
      console.warn("save config failed", error);
    }
    if (spine) {
      spine.state.timeScale = Math.max(
        0.1,
        Math.min(2, Number(cfg.animationSpeed) || 0.5),
      );
    }
    if (!cfg.gazeFollow) {
      gaze = { x: 0, y: 0 };
      gazeTarget = { x: 0, y: 0 };
    }
    setTimeout(fitSpine, 60);
    syncMouseMode();
    const wantConnect = $("cfg-connect").checked;
    closeSettings();
    if (wantConnect) {
      connectionEnabled = true;
      toast("连接设置已保存");
      connect();
    } else {
      connectionEnabled = false;
      toast("设置已保存，已停止连接 AstrBot");
      disconnectConnection();
    }
  }

  /* ---------------- Pixi / Spine ---------------- */

  function pickIdle(names) {
    const patterns = [/idle/i, /待机/, /呼吸/, /loop/i, /stand/i, /默认/];
    for (const pattern of patterns) {
      const found = names.find((name) => pattern.test(name));
      if (found) return found;
    }
    return names[0] || null;
  }

  function findAnim(keywords) {
    for (const keyword of keywords) {
      const lower = String(keyword).toLowerCase();
      const found = animNames.find((name) => name.toLowerCase().includes(lower));
      if (found) return found;
    }
    return null;
  }

  function playAnimation(keywords) {
    if (!spine || !animNames.length) return false;
    const name = findAnim(keywords);
    if (!name || FORBIDDEN_ANIM.test(name)) return false;
    try {
      const speed = Math.max(
        0.1,
        Math.min(2, Number(cfg.animationSpeed) || 0.5),
      );
      spine.state.timeScale = speed;
      spine.state.setAnimation(0, name, false);
      if (idleName && name !== idleName) {
        // 让动作完整播完，再由 Spine 自己排队接回待机。
        spine.state.addAnimation(0, idleName, true, 0.25);
      }
      return true;
    } catch (error) {
      console.warn("animation failed", name, error);
      return false;
    }
  }

  async function loadVoices() {
    try {
      const response = await fetch("./assets/voices/manifest.json", {
        cache: "no-store",
      });
      if (!response.ok) return;
      voices = await response.json();
    } catch (error) {
      console.warn("voice manifest load failed", error);
      voices = [];
    }
  }

  function minuteOfDay(date) {
    return date.getHours() * 60 + date.getMinutes();
  }

  function normalizeDateKey(value) {
    const match = String(value || "").match(/(\d{1,2})\D+(\d{1,2})/);
    if (!match) return "";
    return `${String(match[1]).padStart(2, "0")}-${String(match[2]).padStart(2, "0")}`;
  }

  function inTimeRange(now, start, end) {
    const minute = minuteOfDay(now);
    if (start <= end) return minute >= start && minute <= end;
    // 跨午夜，例如 21:00~05:00
    return minute >= start || minute <= end;
  }

  const SPRING_FESTIVAL_DATES = new Set([
    "2025-01-29",
    "2026-02-17",
    "2027-02-06",
    "2028-01-26",
    "2029-02-13",
    "2030-02-03",
    "2031-01-23",
    "2032-02-11",
  ]);

  function dateContext(now = new Date()) {
    const month = now.getMonth() + 1;
    const dateKey = `${String(month).padStart(2, "0")}-${String(
      now.getDate(),
    ).padStart(2, "0")}`;
    return {
      now,
      month,
      dateKey,
      fullKey: `${now.getFullYear()}-${dateKey}`,
      birthday: normalizeDateKey(cfg.birthday),
    };
  }

  function holidayMatches(voice, ctx) {
    if (voice.birthday) {
      return !!ctx.birthday && ctx.birthday === ctx.dateKey;
    }
    if (voice.spring) {
      return SPRING_FESTIVAL_DATES.has(ctx.fullKey);
    }
    return Array.isArray(voice.dates) && voice.dates.includes(ctx.dateKey);
  }

  function weatherMatches(voice) {
    if (!weather || weather.available === false) return false;
    if (!voice.weather || voice.weather === "any") return true;
    if (voice.weather === "hot") {
      return weather.condition === "hot" || Number(weather.temperature) >= 30;
    }
    if (voice.weather === "cold") {
      return weather.condition === "cold" || Number(weather.temperature) <= 5;
    }
    return voice.weather === weather.condition;
  }

  function isVoiceEligible(voice, mode, ctx) {
    if (voice.form !== variantIndex + 1) return false;
    if (voice.category === "action") return false;
    if (voice.category === "click") return mode === "click";
    if (voice.category === "rest") {
      return mode === "idle" && inTimeRange(ctx.now, voice.start, voice.end);
    }
    if (voice.category === "time") {
      return inTimeRange(ctx.now, voice.start, voice.end);
    }
    if (voice.category === "weekday") {
      return ctx.now.getDay() === voice.weekday;
    }
    if (voice.category === "holiday") {
      return holidayMatches(voice, ctx);
    }
    if (voice.category === "season") {
      return Array.isArray(voice.months) && voice.months.includes(ctx.month);
    }
    if (voice.category === "weather") {
      return weatherMatches(voice);
    }
    return voice.category === "always";
  }

  // 按 weight 字段抽条目（返回条目本身）；若全部权重为 0，则强制播放被降权项。
  function weightedPickGeneric(entries) {
    if (!entries.length) return null;
    const total = entries.reduce((sum, entry) => sum + entry.weight, 0);
    if (total <= 0) {
      const forced = entries.find((entry) => entry.weight === 0);
      return forced || entries[Math.floor(Math.random() * entries.length)];
    }
    let value = Math.random() * total;
    for (const entry of entries) {
      value -= entry.weight;
      if (value <= 0) return entry;
    }
    return entries[entries.length - 1];
  }

  function weightedPick(entries) {
    return weightedPickGeneric(entries)?.voice || null;
  }

  function pickVoiceForAction(actionKey, mode) {
    const form = variantIndex + 1;
    // 动作绑定语音优先且独占：抱胸/疑惑时只从对应语音里随机。
    const bound = voices.filter(
      (voice) =>
        voice.form === form &&
        voice.category === "action" &&
        voice.action === actionKey,
    );
    if (bound.length) {
      const pool = decayPool("bound:" + actionKey);
      const picked = weightedPickGeneric(
        bound.map((voice) => ({
          voice,
          key: voice.file,
          weight: decayWeight(pool, voice.file, 1),
        })),
      );
      pendingVoicePoolId = "bound:" + actionKey;
      return picked ? picked.voice : null;
    }

    const ctx = dateContext();
    const pool = voices.filter(
      (voice) =>
        voice.form === form &&
        voice.category !== "action" &&
        isVoiceEligible(voice, mode, ctx),
    );
    if (!pool.length) {
      pendingVoicePoolId = null;
      return null;
    }
    const decay = decayPool("mixed");
    const picked = weightedPickGeneric(
      pool.map((voice) => {
        const base =
          voice.category === "click"
            ? 3
            : voice.category === "rest"
              ? Math.max(0.05, Number(voice.chance) || 0.35)
              : voice.category === "weather"
                ? Math.max(1, Math.min(5, Number(cfg.weatherVoiceBoost) || 2))
                : 1;
        return {
          voice,
          key: voice.file,
          weight: decayWeight(decay, voice.file, base),
        };
      }),
    );
    pendingVoicePoolId = "mixed";
    return picked ? picked.voice : null;
  }

  async function playClickVoice(voice, interrupt = true) {
    if (!voice) return false;
    try {
      clickAudio.pause();
      clickAudio.src = encodeURI(voice.file);
      clickAudio.volume = Math.max(0, Math.min(1, Number(cfg.volume) || 0.9));
      if (interrupt && !audio.paused) audio.pause();
      await clickAudio.play();
      return true;
    } catch (error) {
      console.warn("click voice failed", error);
      return false;
    }
  }

  // 特殊疑惑语音：仅由拖动触发，按连续降权抽取当前形态的一条 special_confused 语音。
  // 不显示气泡，不进入普通语音池；生命周期跟随特殊疑惑动作（停止时一并静音）。
  // 降权按形态隔离：第1次原权重、第2次×5%、第3次为0由其他条顶上；
  // 若该形态只有1条，则在第2次播放提交后清零，保证唯一语音始终可播。
  function pickSpecialConfusedVoice() {
    const pool = voices.filter(
      (voice) =>
        voice.form === variantIndex + 1 &&
        voice.category === "special_confused",
    );
    if (!pool.length) return null;
    const decay = decayPool("special_confused");
    return weightedPickGeneric(
      pool.map((voice) => ({
        voice,
        weight: decayWeight(decay, voice.file, 1),
      })),
    );
  }

  async function playSpecialConfusedVoice() {
    const voice = pickSpecialConfusedVoice();
    if (!voice) return false;
    const played = await playClickVoice(voice, true);
    if (played) {
      // 循环动画无自然完成点：播放成功即提交计数。
      // 单条池开启"第2次后清零"，多条池按正常降权。
      const single = voices.filter(
        (v) =>
          v.form === variantIndex + 1 &&
          v.category === "special_confused",
      ).length === 1;
      decayCommit(decayPool("special_confused"), voice.file, single);
    }
    return played;
  }

  function stopWalkMotion() {
    if (typeof bridge.stopWalk === "function") bridge.stopWalk();
    walkMotion = null;
  }

  function startWalkMotion(actionKey) {
    stopWalkMotion();
    const direction = actionKey === "walk" ? 1 : actionKey === "walk_left" ? -1 : 0;
    if (!direction) return;
    if (typeof bridge.startWalk === "function") bridge.startWalk(direction);
    walkMotion = { direction, startedAt: Date.now() };
  }

  async function loadPrecomputedFrameBoxes() {
    try {
      const response = await fetch("./assets/frames/first-frame-bbox.json", {
        cache: "no-store",
      });
      if (!response.ok) return;
      const data = await response.json();
      if (data && typeof data === "object") precomputedFrameBoxes = data;
    } catch (error) {
      console.warn("precomputed frame boxes failed", error);
    }
  }

  async function measureVideoFirstFrame(src) {
    const key = String(src || "");
    if (!key) return null;
    if (frameFirstFrameCache.has(key)) return frameFirstFrameCache.get(key);
    const result = await new Promise((resolve) => {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          video.pause();
          video.removeAttribute("src");
          video.load();
        } catch {
          /* ignore */
        }
        resolve(value);
      };
      const capture = () => {
        if (settled) return;
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        if (!vw || !vh) return;
        try {
          const canvas = document.createElement("canvas");
          canvas.width = vw;
          canvas.height = vh;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(video, 0, 0, vw, vh);
          const pixels = ctx.getImageData(0, 0, vw, vh).data;
          let minX = vw;
          let minY = vh;
          let maxX = -1;
          let maxY = -1;
          let hasAlpha = false;
          for (let y = 0; y < vh; y += 1) {
            for (let x = 0; x < vw; x += 1) {
              const alpha = pixels[(y * vw + x) * 4 + 3];
              if (alpha < 250) hasAlpha = true;
              if (alpha > 8) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
              }
            }
          }
          if (!hasAlpha || maxX < minX || maxY < minY) {
            finish(null);
            return;
          }
          finish({
            width: vw,
            height: vh,
            bbox: {
              x: minX,
              y: minY,
              w: maxX - minX + 1,
              h: maxY - minY + 1,
            },
          });
        } catch {
          finish(null);
        }
      };
      const timer = setTimeout(() => finish(null), 1200);
      video.addEventListener("loadeddata", () => {
        try {
          video.currentTime = 0;
        } catch {
          /* ignore */
        }
        setTimeout(capture, 30);
      });
      video.addEventListener("seeked", () => setTimeout(capture, 10));
      video.addEventListener("error", () => finish(null));
      video.src = key;
    });
    frameFirstFrameCache.set(key, result);
    return result;
  }

  async function playFrameAction(key = "wave", options = {}) {
    if (!frameAction || framePlaying) return false;
    const src = frameActionsForVariant()[key];
    if (!src) return false;
    const token = loadToken;
    framePlaying = true;
    activeFrameKey = key;
    frameAlign = null;
    try {
      if (frameAction.src !== new URL(src, window.location.href).href) {
        frameAction.src = src;
        frameAction.load();
      }
      // 以视频第一帧真实 alpha 包围盒对齐当前 Spine 位置，避免动作一开始
      // 就向右下缩成一团；优先使用源码预计算的 alpha bbox，缺失时才测量。
      const knownBox =
        precomputedFrameBoxes?.[String(variantIndex + 1)]?.[key] || null;
      frameAlign = knownBox ? null : await measureVideoFirstFrame(src);
      if (token !== loadToken || !framePlaying) return false;
      fitSpine();
      frameAction.currentTime = 0;
      frameAction.loop = options.loop === true;
      frameAction.style.transform = options.mirror
        ? "translateX(-50%) scaleX(-1)"
        : "translateX(-50%)";
      frameAction.classList.remove("hidden");
      if (spine) spine.visible = false;
      await frameAction.play();
      if (token !== loadToken || !framePlaying) {
        // 播放启动期间切换了形态：不要再驱动新窗口走路。
        stopWalkMotion();
        return false;
      }
      if (options.moveKey) {
        startWalkMotion(options.moveKey);
      } else if (!options.noAutoMove) {
        startWalkMotion(key);
      }
      return true;
    } catch (error) {
      console.warn("frame action failed", error);
      if (token !== loadToken) return false;
      stopWalkMotion();
      activeFrameKey = null;
      frameAlign = null;
      frameAction.classList.add("hidden");
      if (spine) spine.visible = true;
      framePlaying = false;
      fitSpine();
      return false;
    }
  }

  function readWindowBounds() {
    try {
      if (typeof bridge.getWindowBounds === "function") {
        return bridge.getWindowBounds();
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  function clearActionTimers() {
    if (boxSwitchTimer) {
      clearTimeout(boxSwitchTimer);
      boxSwitchTimer = null;
    }
    if (returnGuardTimer) {
      clearTimeout(returnGuardTimer);
      returnGuardTimer = null;
    }
    if (frameFadeTimer) {
      clearTimeout(frameFadeTimer);
      frameFadeTimer = null;
    }
    if (frameFadeRaf) {
      cancelAnimationFrame(frameFadeRaf);
      frameFadeRaf = null;
    }
  }

  function startFrameSequence(key) {
    if (framePlaying || actionSequence) return Promise.resolve(false);
    const bounds = readWindowBounds();
    const seq = {
      key,
      startX: bounds ? bounds.x : null,
      startY: bounds ? bounds.y : null,
      phase: "primary",
      reverseKey: null,
    };
    actionSequence = seq;
    const moveKey =
      key === "walk" ? "walk" :
      key === "walk_left" ? "walk_left" :
      key === "box" ? "walk_left" : null;
    return playFrameAction(key, { moveKey, noAutoMove: true }).then((played) => {
      if (!played) {
        clearPendingSelection();
        clearActionTimers();
        actionSequence = null;
        return false;
      }
      if (key === "box") scheduleBoxTurn(seq);
      return true;
    });
  }

  function scheduleBoxTurn(seq) {
    const seconds = Number(frameAction.duration);
    const halfMs = Math.max(
      500,
      (Number.isFinite(seconds) && seconds > 0 ? seconds : 4) * 500,
    );
    boxSwitchTimer = setTimeout(() => {
      boxSwitchTimer = null;
      if (!actionSequence || actionSequence !== seq) return;
      const bounds = readWindowBounds();
      if (!bounds || seq.startX === null) return;
      // 只有前半段真的向左移动了，才需要后半段向右返回。
      if (bounds.x >= seq.startX - 2) return;
      seq.phase = "box-return";
      seq.reverseKey = "walk";
      seq.reverseMove = "walk";
      startWalkMotion("walk");
      // 不再轮询等位移：box 视频播完即 ended，统一在 return 分支精确归位。
      // 挂超时保险，防止 ended 异常缺失时卡在返回段。
      armReturnGuard(seq);
    }, halfMs);
  }

  function finalizeFrameAction() {
    // 位移动作在精确归位后无需长时间定格最后一帧，缩短切回 Spine 的延迟，
    // 避免"最后几帧静止"观感；非位移动作保留原过渡时长。
    const wasDisplacement =
      activeFrameKey != null && isDisplacementFrameKey(activeFrameKey);
    const fadeDelay = wasDisplacement ? 50 : 170;
    // 动作成功播放完成、且不再继续位移：提交本轮的连续降权计数。
    commitPendingSelection();
    stopWalkMotion();
    clearActionTimers();
    specialActive = false;
    specialLoop = false;
    actionSequence = null;
    activeFrameKey = null;
    frameAlign = null;
    frameAction.loop = false;
    frameAction.style.transform = "translateX(-50%)";
    frameAction.style.opacity = "1";
    const computedLeft = parseFloat(getComputedStyle(frameAction).left);
    if (Number.isFinite(computedLeft)) {
      const nudge = FRAME_X_OFFSET_BY_VARIANT[variantIndex] || 0;
      frameAction.style.transition = "left 150ms ease";
      frameAction.style.left = `${computedLeft}px`;
      requestAnimationFrame(() => {
        frameAction.style.left = `${computedLeft + nudge}px`;
      });
    }
    if (frameFadeTimer) clearTimeout(frameFadeTimer);
    if (frameFadeRaf) {
      cancelAnimationFrame(frameFadeRaf);
      frameFadeRaf = null;
    }
    frameFadeTimer = setTimeout(() => {
      frameFadeTimer = null;
      frameAction.classList.add("hidden");
      frameAction.currentTime = 0;
      frameAction.style.left = "";
      frameAction.style.transition = "";
      if (spine) {
        gazeSuppressedUntil = performance.now() + 320;
        gaze = { x: 0, y: 0 };
        gazeTarget = { x: 0, y: 0 };
        headGaze = { x: 0, y: 0 };
        spine.visible = true;
        spine.alpha = 1;
        if (idleName) spine.state.setAnimation(0, idleName, true);
        fitSpine();
      }
    }, fadeDelay);
    framePlaying = false;
  }

  async function finishFrameAction() {
    if (!framePlaying) return;
    const seq = actionSequence;
    stopWalkMotion();

    if (seq && seq.phase === "primary") {
      if (seq.key === "walk" || seq.key === "walk_left") {
        const bounds = readWindowBounds();
        const moved =
          seq.startX !== null &&
          bounds &&
          Math.abs(bounds.x - seq.startX) >= 2;
        if (moved) {
          seq.phase = "return";
          const reverseKey = seq.key === "walk" ? "walk_left" : "walk";
          const hasReverse = Boolean(frameActionsForVariant()[reverseKey]);
          const visualKey = hasReverse
            ? reverseKey
            : (seq.key === "walk" ? "walk" : "walk_left");
          seq.reverseKey = visualKey;
          seq.reverseMove = reverseKey;
          seq.reverseMirror = !hasReverse && visualKey === seq.key;
          clearActionTimers();
          framePlaying = false;
          frameAction.classList.add("hidden");
          frameAction.currentTime = 0;
          const started = await playFrameAction(visualKey, {
            moveKey: reverseKey,
            mirror: seq.reverseMirror,
            noAutoMove: true,
            // 反向帧非循环：视频播完即 ended，由结束判定收尾，不再轮询等位移。
            loop: false,
          });
          if (started) {
            // 反向帧已启动，挂上超时保险；ended 正常到达时会清掉它。
            armReturnGuard(seq);
            return;
          }
        }
      }
      // 搬箱子的后半段由 scheduleBoxTurn 接管；走到这里说明动作结束。
      finalizeFrameAction();
      return;
    }

    if (seq && (seq.phase === "return" || seq.phase === "box-return")) {
      finishReturnAndFinalize(seq);
      return;
    }

    finalizeFrameAction();
  }

  // 位移返回段收尾：一次性把窗口精确归位到动作起点的 x，再结束动作。
  // 正常 ended 与超时保险共用此路径，靠 actionSequence 校验保证只执行一次。
  function finishReturnAndFinalize(seq) {
    if (returnGuardTimer) {
      clearTimeout(returnGuardTimer);
      returnGuardTimer = null;
    }
    // 不依赖坐标轮询，避免"为回到起点而多播几帧静止画面"。
    if (seq.startX !== null) {
      stopWalkMotion();
      const bounds = readWindowBounds();
      if (bounds && Math.abs(bounds.x - seq.startX) > 1) {
        bridge.moveWindow(Math.round(seq.startX - bounds.x), 0);
      }
    }
    finalizeFrameAction();
  }

  // 启动返回段超时保险：反向帧若因异常未触发 ended，到时强制收尾。
  // 3s ≈ 走路帧 2s 的 1.5 倍，不影响正常结束。
  function armReturnGuard(seq) {
    if (returnGuardTimer) clearTimeout(returnGuardTimer);
    returnGuardTimer = setTimeout(() => {
      returnGuardTimer = null;
      // 正常 ended 已 finalize 时 actionSequence 已被清空，此处跳过，避免重复。
      if (actionSequence !== seq) return;
      finishReturnAndFinalize(seq);
    }, RETURN_GUARD_MS);
  }

  function stopAllAudio() {
    for (const player of [audio, clickAudio]) {
      try {
        player.pause();
        player.currentTime = 0;
      } catch {
        /* ignore */
      }
    }
  }

  function cancelFrameAction() {
    if (!frameAction) return;
    clearPendingSelection();
    try {
      frameAction.pause();
    } catch {
      /* ignore */
    }
    frameAction.classList.add("hidden");
    frameAction.loop = false;
    frameAction.style.transform = "translateX(-50%)";
    frameAction.style.opacity = "1";
    if (frameFadeTimer) {
      clearTimeout(frameFadeTimer);
      frameFadeTimer = null;
    }
    if (frameFadeRaf) {
      cancelAnimationFrame(frameFadeRaf);
      frameFadeRaf = null;
    }
    if (spine) spine.alpha = 1;
    try {
      frameAction.currentTime = 0;
    } catch {
      /* ignore */
    }
    activeFrameKey = null;
    framePlaying = false;
    frameAlign = null;
    clearActionTimers();
    actionSequence = null;
    stopWalkMotion();
    stopAllAudio();
    specialActive = false;
    specialLoop = false;
    if (spine) spine.visible = true;
  }

  const SPECIAL_CONFUSED_HOLD_MS = 300;
  const DRAG_SPECIAL_TRIGGER_PX = 3;

  // 形态 3（variantIndex=2）没有 confused 帧，以挥手（wave）帧实现特殊疑惑；
  // 其余形态沿用 confused 帧。
  function specialConfusedFrameKey() {
    return variantIndex === 2 ? "wave" : "confused";
  }

  function canPlaySpecialConfused() {
    return Boolean(frameActionsForVariant()[specialConfusedFrameKey()]);
  }

  function isDisplacementFrameKey(key) {
    return key === "walk" || key === "walk_left" || key === "box";
  }

  function setSpecialLoop(loop) {
    if (!specialActive) return;
    specialLoop = loop === true;
    frameAction.loop = specialLoop;
  }

  function startSpecialConfused(loop) {
    if (!canPlaySpecialConfused()) return false;
    hideBubble();
    if (specialActive) {
      setSpecialLoop(loop);
      return true;
    }
    cancelFrameAction();
    specialActive = true;
    specialLoop = loop === true;
    playFrameAction(specialConfusedFrameKey(), {
      loop: specialLoop,
      noAutoMove: true,
    }).then((played) => {
      if (!played) {
        specialActive = false;
        specialLoop = false;
      }
    });
    return true;
  }

  function restartSpecialConfused(loop) {
    if (!specialActive) return startSpecialConfused(loop);
    hideBubble();
    specialLoop = loop === true;
    frameAction.loop = specialLoop;
    try {
      frameAction.currentTime = 0;
    } catch {
      /* ignore */
    }
    frameAction.play().catch(() => {});
    return true;
  }

  function stopSpecialConfused() {
    if (!specialActive) return;
    cancelFrameAction();
  }

  function armSpecialLongTimer() {
    if (!drag) return;
    if (drag.longTimer) clearTimeout(drag.longTimer);
    drag.longTimer = setTimeout(() => {
      if (!drag) return;
      drag.longTriggered = true;
      if (specialActive) setSpecialLoop(true);
    }, SPECIAL_CONFUSED_HOLD_MS);
  }

  frameAction.addEventListener("ended", finishFrameAction);
  frameAction.addEventListener("error", () => {
    clearPendingSelection();
    finishFrameAction();
  });

  function randomBetween(min, max) {
    const low = Math.max(1, Number(min) || 1);
    const high = Math.max(low, Number(max) || low);
    return (low + Math.random() * (high - low)) * 1000;
  }

  function playFallbackSpineAction() {
    const fallback = playAnimation(["摸头", "开心", "tap", "touch", "害羞"]);
    if (!fallback && animNames.length > 1) {
      const candidates = animNames.filter(
        (name) => name !== idleName && !FORBIDDEN_ANIM.test(name),
      );
      if (candidates.length) {
        playAnimation([
          candidates[Math.floor(Math.random() * candidates.length)],
        ]);
      }
    }
  }

  function triggerActionAndVoice(mode) {
    if (framePlaying || !spine) return false;
    clearPendingSelection();
    const actionKey = randomFrameKey(true);
    if (!actionKey) return false;
    const voice = pickVoiceForAction(actionKey, mode);
    pendingSelection = {
      actionKey,
      voiceKey: voice ? voice.file : null,
      voicePoolId: voice ? pendingVoicePoolId : null,
      form: variantIndex + 1,
    };
    pendingVoicePoolId = null;
    const hideIdleBubble = mode === "idle" && cfg.clickThrough === true;
    if (hideIdleBubble) hideBubble();
    startFrameSequence(actionKey).then((played) => {
      if (!played) {
        clearPendingSelection();
        playFallbackSpineAction();
      }
    });
    if (voice) {
      if (!hideIdleBubble) showBubble(voice.text, 10000);
      playClickVoice(voice, true);
    } else if (mode === "click") {
      showBubble("嗯？我在。", 2400);
    }
    return true;
  }

  function markInteraction() {
    lastInteractionAt = Date.now();
    scheduleIdleAction();
  }

  function scheduleIdleAction() {
    if (randomActionTimer) clearTimeout(randomActionTimer);
    const min = Math.min(
      3600,
      Math.max(5, Number(cfg.randomActionMinSec) || 40),
    );
    const max = Math.min(
      3600,
      Math.max(min, Number(cfg.randomActionMaxSec) || 80),
    );
    randomActionTimer = setTimeout(() => {
      const idleFor = (Date.now() - lastInteractionAt) / 1000;
      if (idleFor < min) {
        scheduleIdleAction();
        return;
      }
      if (
        !framePlaying &&
        !chatOpen &&
        !settingsOpen &&
        spine &&
        clickAudio.paused &&
        audio.paused
      ) {
        triggerActionAndVoice("idle");
        lastInteractionAt = Date.now();
      }
      scheduleIdleAction();
    }, randomBetween(min, max));
  }

  function startVoiceSchedulers() {
    scheduleIdleAction();
  }

  function react(text) {
    const frameRules = [
      [/鼓掌|太厉害了|好棒|恭喜|庆祝/, "clap"],
      [/开心|高兴|好耶|太棒|喜欢|笑|厉害|奖励|可爱/, "happy"],
      [/生气|哼|讨厌|烦|气死|不理你|坏蛋/, "arms_crossed"],
      [/疑惑|诶|欸|什么|居然|竟然|没想到|吓/, "confused"],
      [/搬|箱子|整理/, "box"],
    ];
    for (const [pattern, action] of frameRules) {
      if (pattern.test(text) && !framePlaying && frameActionsForVariant()[action]) {
        startFrameSequence(action);
        return;
      }
    }

    const rules = [
      [/开心|高兴|好耶|太棒|喜欢|笑|恭喜|厉害|奖励|可爱/, ["开心", "高兴", "笑", "happy", "smile", "joy"]],
      [/生气|哼|讨厌|烦|气死|不理你|坏蛋/, ["生气", "怒", "angry", "mad"]],
      [/难过|伤心|哭|对不起|抱歉|舍不得|孤独/, ["难过", "哭", "伤心", "sad", "cry"]],
      [/惊讶|诶|欸|什么|居然|竟然|没想到|吓/, ["惊讶", "惊", "surprised", "shock"]],
      [/害羞|脸红|摸头|抱抱|亲亲|喜欢/, ["害羞", "脸红", "shy", "blush"]],
      [/思考|想想|让我|嗯…|唔/, ["思考", "想", "think"]],
    ];
    for (const [pattern, keywords] of rules) {
      if (pattern.test(text) && playAnimation(keywords)) return;
    }
    if (Math.random() < 0.18 && animNames.length > 1) {
      const candidates = animNames.filter(
        (name) => name !== idleName && !FORBIDDEN_ANIM.test(name),
      );
      if (candidates.length) {
        playAnimation([candidates[Math.floor(Math.random() * candidates.length)]]);
      }
    }
  }

  function fitSpine() {
    if (!spine || !app) return;
    spine.update(0);
    const b = spineNativeRect || spine.getLocalBounds();
    const w = app.screen.width;
    const h = app.screen.height;
    if (!b || b.width <= 0 || b.height <= 0) return;

    // 左侧给工具栏留出空间，模型不会被按钮压住。
    // 聊天面板打开时窗口向上扩展，模型区域下移，两者不重叠。
    const chatTop = chatOpen ? chatPanelHeightPx : messageAreaHeightPx;
    const availWidth = Math.max(1, w - PET_GUTTER.left - PET_GUTTER.right);
    // 模型可用高度按当前 petScale 实时推导，恒等于 PET_BASE_HEIGHT × scale，
    // 不再依赖异步窗口 resize 反推的 h - chatTop（该值在并发 resize 时会错配，
    // 导致模型被放大）。结果与正常态的 h - gutters - chatTop 完全一致。
    const modelBoxHeight = desiredWindowSize().height;
    const availHeight = Math.max(
      1,
      modelBoxHeight - PET_GUTTER.top - PET_GUTTER.bottom,
    );
    const scale = Math.min(
      (availWidth * MODEL_FIT) / b.width,
      (availHeight * MODEL_FIT) / b.height,
    );
    spine.scale.set(scale);
    spine.x =
      PET_GUTTER.left +
      availWidth / 2 -
      (b.x + b.width / 2) * scale +
      (MODEL_X_OFFSET_BY_VARIANT[variantIndex] ?? -5);
    spine.y =
      PET_GUTTER.top + chatTop + availHeight - (b.y + b.height) * scale;
    spine.rotation = 0;
    spineBase = { x: spine.x, y: spine.y };

    spineBounds = {
      x: spine.x + b.x * scale,
      y: spine.y + b.y * scale,
      width: b.width * scale,
      height: b.height * scale,
    };
    uiScale = Math.max(
      0.72,
      Math.min(1, spineBounds.height / 337),
    );
    document.documentElement.style.setProperty(
      "--ui-scale",
      uiScale.toFixed(3),
    );
    // 气泡底边对齐角色头顶：用 bottom 定位，气泡高度随文案变化时底边不动。
    // spineBounds.y 来自当前布局，不受消息区异步状态影响。
    bubble.style.top = "auto";
    bubble.style.bottom = `${Math.max(8, h - spineBounds.y + 12 * uiScale)}px`;
    if (!inputEl.value) applyInputHeight();

    // 帧动画使用统一的源图像素比例，而不是每个动作按自己的裁切高度缩放；
    // 这样挥手、抱胸、搬箱子等动作切换时角色身体大小保持一致。
    const frameMetrics = (FRAME_METRICS_BY_VARIANT[variantIndex] || {})[
      activeFrameKey
    ];
    const modelBottom = h - (spineBounds.y + spineBounds.height);
    const rootBone = spine.skeleton?.getRootBone?.();
    const rootWorldX =
      rootBone && Number.isFinite(rootBone.worldX) ? rootBone.worldX : null;
    // 根骨骼通常就是角色脚底/身体中轴；包围盒中心会被头发、尾巴和道具拉偏。
    const spineAnchorX =
      rootWorldX !== null
        ? spine.x + rootWorldX * spine.scale.x
        : spineBounds.x + spineBounds.width / 2;
    let frameHeight = Math.max(120, spineBounds.height);
    let frameBottom = Math.max(0, modelBottom);
    let frameLeft = spineAnchorX;
    const precomputed =
      precomputedFrameBoxes?.[String(variantIndex + 1)]?.[activeFrameKey] ||
      null;
    const sourceBox = precomputed
      ? {
          width: precomputed.videoW,
          height: precomputed.videoH,
          bbox: {
            x: precomputed.x,
            y: precomputed.y,
            w: precomputed.w,
            h: precomputed.h,
            anchorOffset: Number(precomputed.anchorOffset) || 0,
          },
        }
      : frameAlign && frameAlign.bbox
        ? frameAlign
        : null;
    if (sourceBox && sourceBox.bbox.h > 20 && sourceBox.bbox.w > 20) {
      const bbox = sourceBox.bbox;
      const scale = spineBounds.height / bbox.h;
      frameHeight = sourceBox.height * scale;
      const characterCenter =
        bbox.x + bbox.w / 2 + (Number(bbox.anchorOffset) || 0);
      frameLeft =
        spineAnchorX -
        (characterCenter - sourceBox.width / 2) * scale;
      frameBottom = Math.max(
        0,
        modelBottom - (sourceBox.height - (bbox.y + bbox.h)) * scale,
      );
    } else if (frameMetrics) {
      const sourceScale = (spineBounds.height / 340) * 1.05;
      frameHeight = frameMetrics.h * sourceScale;
      const cropBottom = frameMetrics.y + frameMetrics.h;
      frameBottom = Math.max(0, modelBottom - (cropBottom - 333) * sourceScale);
      // 让原图中心 x=169 对齐模型中心；裁切内容中心相对 169 的偏移要反向补偿。
      // 之前符号写反了，导致开心/抱胸/挥手等源图偏左的动作整体向右偏。
      frameLeft =
        spineAnchorX +
        (frameMetrics.x + frameMetrics.w / 2 - 169) * sourceScale;
    }
    if (
      activeFrameKey &&
      activeFrameKey !== "walk" &&
      activeFrameKey !== "walk_left" &&
      activeFrameKey !== "box"
    ) {
      frameLeft += FRAME_X_OFFSET_BY_VARIANT[variantIndex] || 0;
    }
    frameAction.style.setProperty("--frame-height", `${frameHeight.toFixed(1)}px`);
    frameAction.style.setProperty("--frame-bottom", `${frameBottom.toFixed(1)}px`);
    frameAction.style.setProperty("--frame-left", `${frameLeft.toFixed(1)}px`);
  }

  function desiredWindowSize(scaleOverride = cfg.petScale) {
    const scale = Math.max(
      PET_SCALE_MIN,
      Math.min(PET_SCALE_MAX, Number(scaleOverride) || 1),
    );
    let aspect = 0.63;
    if (spineNativeBounds && spineNativeBounds.height > 0) {
      aspect = spineNativeBounds.width / spineNativeBounds.height;
    } else if (spine) {
      const bounds = spine.getLocalBounds();
      if (bounds && bounds.width > 0 && bounds.height > 0) {
        aspect = bounds.width / bounds.height;
      }
    }
    const targetHeight = PET_BASE_HEIGHT * scale;
    const modelWidth = targetHeight * aspect;

    // 动作帧按模型高度缩放，宽动作（搬箱子、挥手）可能比模型本身宽；
    // 窗口至少要能完整放下当前形态最宽的动作帧，避免边缘被裁掉。
    const frameAspects = FRAME_ASPECT_BY_VARIANT[variantIndex] || {};
    let frameWidth = 0;
    for (const key of Object.keys(frameActionsForVariant())) {
      const frameAspect = Number(frameAspects[key]) || 0;
      frameWidth = Math.max(frameWidth, targetHeight * frameAspect);
    }

    return {
      width: Math.max(
        280,
        Math.min(
          1000,
          Math.round(
            Math.max(modelWidth, frameWidth) + PET_GUTTER.left + PET_GUTTER.right,
          ),
        ),
      ),
      height: Math.max(
        240,
        Math.min(
          1100,
          Math.round(targetHeight + PET_GUTTER.top + PET_GUTTER.bottom),
        ),
      ),
    };
  }

  function chatPanelHeightForLayout(scaleOverride = cfg.petScale) {
    const scale = Math.max(
      PET_SCALE_MIN,
      Math.min(PET_SCALE_MAX, Number(scaleOverride) || 1),
    );
    const targetHeight = PET_BASE_HEIGHT * scale;
    return Math.max(140, Math.min(420, Math.round(targetHeight * 0.6)));
  }

  function bubbleAreaHeightForLayout(scaleOverride = cfg.petScale) {
    const scale = Math.max(
      PET_SCALE_MIN,
      Math.min(PET_SCALE_MAX, Number(scaleOverride) || 1),
    );
    const targetHeight = PET_BASE_HEIGHT * scale;
    return Math.max(120, Math.min(280, Math.round(targetHeight * 0.5)));
  }

  function layoutWindowSize(scaleOverride = cfg.petScale) {
    const base = desiredWindowSize(scaleOverride);
    const chatHeight = chatPanelHeightForLayout(scaleOverride);
    // 消息区始终预留聊天面板的高度：打开/关闭聊天不再改窗口尺寸，
    // 模型大小和位置保持不变，也避免窗口整体偏移。
    const messageHeight = Math.max(
      bubbleAreaHeightForLayout(scaleOverride),
      chatHeight,
    );
    return {
      width: base.width,
      height: Math.min(1100, base.height + messageHeight),
      chatHeight,
      messageHeight,
      // 尺寸变化保持窗口左上角不动，避免缩小/放大时桌宠整体向下漂移。
      anchorBottom: false,
    };
  }

  async function applyPetWindowSize(anchorBottom = chatOpen) {
    if (!spine) return;
    const seq = ++petResizeSeq;
    const base = desiredWindowSize();
    const layout = layoutWindowSize();
    messageAreaHeightPx = layout.messageHeight;
    chatPanelHeightPx = chatOpen ? layout.chatHeight : 0;
    chatEl.style.setProperty(
      "--chat-panel-height",
      `${Math.max(140, chatPanelHeightPx - 16)}px`,
    );
    bubble.style.setProperty(
      "--bubble-max-height",
      `${Math.max(120, messageAreaHeightPx - 16)}px`,
    );
    const anchor = layout.anchorBottom || anchorBottom;
    if (typeof bridge.resizeWindow === "function") {
      try {
        const actual = await bridge.resizeWindow({
          width: layout.width,
          height: layout.height,
          anchorBottom: anchor,
          // 以窗口中心为缩放锚点，模型在桌面上的绝对位置尽量保持不变。
          anchorCenter: true,
        });
        if (seq !== petResizeSeq) return;
        if (actual) {
          cfg.window = {
            ...(cfg.window || {}),
            width: actual.width,
            height: actual.height,
          };
          // 主进程 setSize 完成后，renderer 的 window.innerWidth/Height 可能
          // 还要下一帧才更新；先同步 PIXI renderer，避免模型继续按旧窗口布局。
          if (app && app.renderer) {
            app.renderer.resize(actual.width, actual.height);
          }
          await new Promise((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(resolve));
          });
          if (seq !== petResizeSeq) return;
          const extra = Math.max(0, actual.height - base.height);
          if (chatOpen) {
            chatPanelHeightPx = extra;
          }
          messageAreaHeightPx = extra;
          chatEl.style.setProperty(
            "--chat-panel-height",
            `${Math.max(140, chatPanelHeightPx - 16)}px`,
          );
          bubble.style.setProperty(
            "--bubble-max-height",
            `${Math.max(120, messageAreaHeightPx - 16)}px`,
          );
        }
      } catch (error) {
        console.warn("resize pet window failed", error);
      }
    }
    fitSpine();
    // Windows 透明窗口的 resize 事件有时晚于 IPC 返回，再补一帧布局。
    setTimeout(fitSpine, 60);
  }

  function schedulePetWindowResize() {
    clearTimeout(petWindowTimer);
    petWindowTimer = setTimeout(() => {
      petWindowTimer = null;
      applyPetWindowSize(chatOpen);
    }, 80);
  }

  function clamp01(value) {
    // 留一点边界余量，避免视线正好顶到 ±1 时在最大角度抖动。
    const limit = 0.96;
    const next = Math.max(-limit, Math.min(limit, value));
    return Math.abs(next) < 0.015 ? 0 : next;
  }

  function updateGazeTarget(x, y) {
    if (cfg.gazeFollow === false || performance.now() < gazeSuppressedUntil) {
      gazeTarget = { x: 0, y: 0 };
      return;
    }
    if (!spine || !spineBounds.width || !spineBounds.height) {
      gazeTarget = { x: 0, y: 0 };
      return;
    }
    // 用当前模型包围盒的中心作为视线锚点，模型因左侧按钮留白而右移时也不会偏。
    const w = window.innerWidth;
    const h = window.innerHeight;
    const centerX = spineBounds.width
      ? spineBounds.x + spineBounds.width / 2
      : w * 0.5;
    const centerY = spineBounds.height
      ? spineBounds.y + spineBounds.height * 0.35
      : h * 0.44;
    const halfW = Math.max(120, w * 0.38);
    const halfH = Math.max(160, h * 0.38);
    gazeTarget = {
      x: clamp01((x - centerX) / halfW),
      y: clamp01((y - centerY) / halfH),
    };
  }

  function tickSpine(ticker) {
    if (!spine) return;

    // 先还原上一帧叠加的偏移，否则动画没打关键帧的骨骼会把偏移累加。
    if (headBone && headBase) {
      headBone.x = headBase.x;
      headBone.y = headBase.y;
      headBone.rotation = headBase.rotation;
    }
    for (let i = 0; i < eyeBones.length; i += 1) {
      const base = eyeBases[i];
      if (base) {
        eyeBones[i].x = base.x;
        eyeBones[i].y = base.y;
        eyeBones[i].rotation = base.rotation;
      }
    }

    const delta = Math.min(0.05, (ticker.deltaMS || 16.7) / 1000);
    spine.update(delta);
    // 先刷新一次世界变换，才能把屏幕方向换算成头骨父级的局部方向。
    if (HEAD_FOLLOW_VARIANTS.has(variantIndex)) {
      spine.skeleton.updateWorldTransform();
    }

    if (headBone) {
      headBase = {
        x: headBone.x,
        y: headBone.y,
        rotation: headBone.rotation,
      };
      eyeBases = eyeBones.map((bone) => ({
        x: bone.x,
        y: bone.y,
        rotation: bone.rotation,
      }));

      if (
        cfg.gazeFollow === false ||
        performance.now() < gazeSuppressedUntil
      ) {
        gaze = { x: 0, y: 0 };
        gazeTarget = { x: 0, y: 0 };
        headGaze = { x: 0, y: 0 };
        spine.x = spineBase.x;
        spine.rotation = 0;
      } else {
        const smooth = Math.min(1, delta * 10);
        gaze.x += (gazeTarget.x - gaze.x) * smooth;
        gaze.y += (gazeTarget.y - gaze.y) * smooth;

        // 头部单独做更慢的阻尼跟随；眼珠仍保持原来的快速反应。
        const headSmooth = Math.min(1, delta * 3.6);
        headGaze.x += (gazeTarget.x - headGaze.x) * headSmooth;
        headGaze.y += (gazeTarget.y - headGaze.y) * headSmooth;
        if (Math.abs(gazeTarget.x - headGaze.x) < 0.002) {
          headGaze.x = gazeTarget.x;
        }
        if (Math.abs(gazeTarget.y - headGaze.y) < 0.002) {
          headGaze.y = gazeTarget.y;
        }

        const strength = Math.max(
          0.2,
          Math.min(1.5, Number(cfg.gazeStrength) || 1.2),
        );

        // 头骨带着左右刘海、中刘海、后发和头饰一起动。
        // 先按父骨世界旋转做一次逆变换，保证鼠标往右时头向屏幕右侧偏，
        // 而不是沿脖子骨骼的局部轴斜着跑。
        if (HEAD_FOLLOW_VARIANTS.has(variantIndex)) {
          const parentRotation =
            (Number(headBone.parent.worldRotationX) || 0) * (Math.PI / 180);
          const parentScaleX = Math.abs(
            Number(headBone.parent.worldScaleX) || 1,
          );
          const renderScale = Math.max(
            0.001,
            Math.abs(Number(spine.scale.x) || 1) * parentScaleX,
          );
          // 头骨只旋转，不做水平或垂直位移。
          headBone.x = headBase.x;
          headBone.y = headBase.y;
          const headRotateSign =
            variantIndex === 1 || variantIndex === 2 ? -1 : 1;
          headBone.rotation =
            headBase.rotation -
            headGaze.x * 3 * strength * headRotateSign;

          // spine.update() 在动画阶段已经把贴图位置烘焙到 slot mesh 上；
          // 只更新 skeleton 不会重新写这些 mesh。这里跳过动画 apply，
          // 再走一次 update(0)，让头部和头发真正跟着骨骼偏移。
          const originalApply = spine.state.apply;
          spine.state.apply = () => {};
          try {
            spine.update(0);
          } finally {
            spine.state.apply = originalApply;
          }
        }

        // 直接移动眼珠插槽的渲染精灵；骨骼旋转在该模型的
        // transformMode 下不驱动可见贴图，这是实际能让瞳孔跟随的路径。
        for (let i = 0; i < eyeSlots.length; i += 1) {
          const visual = eyeSlots[i].currentMesh || eyeSlots[i].currentSprite;
          if (!visual) continue;
          // 眨眼/换表情时 currentMesh 可能被替换，基准要跟着重建。
          if (eyeVisuals[i] !== visual) {
            eyeVisuals[i] = visual;
            eyeVisualBases[i] = { x: visual.x, y: visual.y };
          }
          visual.x = eyeVisualBases[i].x + gaze.x * 16 * strength;
          visual.y = eyeVisualBases[i].y + gaze.y * 9 * strength;
        }
      }
      spine.skeleton.updateWorldTransform();
    }
  }

  async function loadVariant(index) {
    if (!app) return;
    // 切换形态时立刻终止正在播放的帧动画，避免旧 WebM 叠在新模型上。
    cancelFrameAction();
    stopWalkMotion();
    activeFrameKey = null;
    const token = ++loadToken;
    variantIndex = ((index % VARIANT_COUNT) + VARIANT_COUNT) % VARIANT_COUNT;
    variantLabel.textContent = `形态 ${variantIndex + 1}`;

    if (spine) {
      app.stage.removeChild(spine);
      try {
        spine.destroy({ children: true });
      } catch {
        /* ignore */
      }
      spine = null;
    }
    spineNativeBounds = null;
    spineNativeRect = null;

    const path = `./assets/spine/SeeleSpine0${variantIndex + 1}.skel`;
    try {
      const resource = await PIXI.Assets.load(path);
      if (token !== loadToken) return;
      if (!resource || !resource.spineData) throw new Error("spineData missing");

      spine = new PIXI.spine.Spine(resource.spineData);
      // 自己驱动 update，才能在动画结果上叠加头部视线偏移。
      spine.autoUpdate = false;
      spine.state.timeScale = Math.max(
        0.1,
        Math.min(2, Number(cfg.animationSpeed) || 0.5),
      );
      app.stage.addChild(spine);

      headBone =
        spine.skeleton.findBone("头") ||
        spine.skeleton.findBone("head") ||
        null;
      eyeBones = [
        "微笑-眼珠",
        "微笑-高光",
        "疑惑-认真-微笑-瞳孔",
        "卖萌-眼睛",
      ]
        .map((name) => spine.skeleton.findBone(name))
        .filter(Boolean);
      eyeSlots = EYE_SLOT_NAMES
        .map((name) => spine.skeleton.findSlot(name))
        .filter(Boolean);
      eyeVisuals = [];
      eyeVisualBases = [];
      headBase = null;
      eyeBases = [];
      gaze = { x: 0, y: 0 };
      gazeTarget = { x: 0, y: 0 };
      headGaze = { x: 0, y: 0 };

      animNames = (resource.spineData.animations || []).map((item) => item.name);
      idleName = pickIdle(animNames);
      if (idleName) {
        spine.state.setAnimation(0, idleName, true);
      }
      spine.update(0);
      spine.skeleton.updateWorldTransform();
      const nativeBounds = spine.getLocalBounds();
      if (nativeBounds && nativeBounds.width > 0 && nativeBounds.height > 0) {
        spineNativeBounds = {
          width: nativeBounds.width,
          height: nativeBounds.height,
        };
        spineNativeRect = {
          x: nativeBounds.x,
          y: nativeBounds.y,
          width: nativeBounds.width,
          height: nativeBounds.height,
        };
      }
      try {
        await applyPetWindowSize(false);
      } catch (layoutError) {
        // 模型已经加载成功，窗口布局异常不应把整只桌宠判成模型加载失败。
        console.warn("layout after spine load failed", layoutError);
        fitSpine();
      }
      fallbackEl.classList.add("hidden");
      setStatus(
        connectionEnabled ? (connected ? "已连接" : "离线") : "已断开",
        connectionEnabled && connected ? "online" : "offline",
      );
    } catch (error) {
      console.error("Spine load failed", path, error);
      fallbackEl.classList.remove("hidden");
      fallbackImage.src = "./assets/icon.png";
      setStatus("模型加载失败", "offline");
    }
  }

  async function initPixi() {
    if (!window.PIXI || !PIXI.Application) {
      throw new Error("PixiJS 未加载");
    }
    app = new PIXI.Application({
      view: canvas,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      resizeTo: window,
    });
    window.addEventListener("resize", () => fitSpine());
    app.ticker.add(tickSpine);
    await loadVariant(0);
  }

  /* ---------------- AstrBot bridge ---------------- */

  function stopConnectionTimers() {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    clearInterval(weatherRefreshTimer);
    weatherRefreshTimer = null;
  }

  function requestWeather() {
    if (!ws || ws.readyState !== WebSocket.OPEN || !connected) return;
    ws.send(
      JSON.stringify({
        type: "weather_request",
        requestId: uid(),
        clientId: cfg.clientId,
      }),
    );
  }

  function startWeatherRefresh() {
    clearInterval(weatherRefreshTimer);
    requestWeather();
    weatherRefreshTimer = setInterval(requestWeather, 30 * 60 * 1000);
  }

  function scheduleReconnect() {
    if (!connectionEnabled) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      if (connectionEnabled) connect();
    }, reconnectDelay);
    reconnectDelay = Math.min(15000, Math.round(reconnectDelay * 1.6));
  }

  function disconnectConnection() {
    stopConnectionTimers();
    weather = null;
    clearPendingRequest();
    if (ws) {
      try {
        ws.onclose = null;
        ws.close();
      } catch {
        /* ignore */
      }
      ws = null;
    }
    connected = false;
    setStatus("已断开", "offline");
  }

  function setConnectionEnabled(enabled, { persist = true, notify = true } = {}) {
    connectionEnabled = !!enabled;
    cfg.autoConnect = connectionEnabled;
    const toggle = $("cfg-connect");
    if (toggle) toggle.checked = connectionEnabled;
    if (connectionEnabled) {
      if (persist) {
        Promise.resolve(bridge.saveConfig({ autoConnect: true })).catch(() => {});
      }
      connect();
      if (notify) toast("正在连接 AstrBot");
    } else {
      disconnectConnection();
      if (persist) {
        Promise.resolve(bridge.saveConfig({ autoConnect: false })).catch(() => {});
      }
      if (notify) toast("已停止连接 AstrBot");
    }
  }

  function connect() {
    if (!connectionEnabled) {
      setStatus("已断开", "offline");
      return;
    }
    stopConnectionTimers();
    if (ws) {
      try {
        ws.onclose = null;
        ws.close();
      } catch {
        /* ignore */
      }
      ws = null;
    }
    connected = false;
    weather = null;
    setStatus("连接中", "");

    try {
      ws = new WebSocket(cfg.serverUrl);
    } catch (error) {
      setStatus("地址无效", "offline");
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      reconnectDelay = 1200;
      ws.send(
        JSON.stringify({
          type: "hello",
          token: cfg.token,
          clientId: cfg.clientId,
          userName: cfg.userName,
          useTts: cfg.useTts !== false,
          useSvc: cfg.useSvc === true,
          version: "1.0.0",
        }),
      );
      heartbeatTimer = setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 25000);
    };

    ws.onmessage = (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      handleMessage(message);
    };

    ws.onerror = () => {
      if (connectionEnabled) setStatus("连接失败", "offline");
    };

    ws.onclose = () => {
      connected = false;
      clearPendingRequest();
      stopScreenWatch();
      stopRecordWatch();
      externalScreenCompanion = false;
      try {
        bridge.setScreenCompanion(false);
      } catch {
        /* ignore */
      }
      weather = null;
      clearInterval(weatherRefreshTimer);
      weatherRefreshTimer = null;
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
      if (!connectionEnabled) {
        setStatus("已断开", "offline");
        return;
      }
      setStatus("离线", "offline");
      scheduleReconnect();
    };
  }

  function handleMessage(message) {
    switch (message.type) {
      case "hello_ack":
        connected = true;
        audioCaps = {
          tts: message.audioCaps?.tts === true,
          svc: message.audioCaps?.svc === true,
          ttsName: message.audioCaps?.ttsName || "",
          ttsHint: message.audioCaps?.ttsHint || "",
          svcName: message.audioCaps?.svcName || "",
          screenCompanion: message.audioCaps?.screenCompanion === true,
        };
        updateAudioCapabilities();
        updateScreenCapabilities();
        setStatus("已连接", "online");
        startWeatherRefresh();
        break;
      case "weather":
        weather = {
          available: message.available === true,
          condition: message.condition || "any",
          temperature:
            message.temperature === null || message.temperature === undefined
              ? null
              : Number(message.temperature),
          text: message.text || "",
          source: message.source || "",
        };
        break;
      case "reply":
        handleReply(message);
        break;
      case "typing":
        setStatus(message.on ? "在想…" : "已连接", "online");
        break;
      case "error":
        setStatus("已连接", "online");
        toast(message.message || "AstrBot 返回错误", 3600);
        addLog("error", message.message || "AstrBot 返回错误");
        break;
      case "pong":
      case "ack":
        break;
      default:
        break;
    }
  }

  function clearPendingRequest() {
    if (pendingRequestTimer) {
      clearTimeout(pendingRequestTimer);
      pendingRequestTimer = null;
    }
    pendingRequest = null;
  }

  function armPendingRequest(requestId) {
    if (pendingRequestTimer) clearTimeout(pendingRequestTimer);
    pendingRequest = requestId;
    pendingRequestTimer = setTimeout(() => {
      if (pendingRequest !== requestId) return;
      pendingRequest = null;
      pendingRequestTimer = null;
      // Clear stale proactive busy flags so a timed-out request cannot leave
      // the screen/record schedulers permanently blocked.
      screenWatchBusy = false;
      recordWatchBusy = false;
      setStatus(connected ? "已连接" : "已断开", connected ? "online" : "offline");
      toast("AstrBot 响应超时，已恢复主动功能", 3600);
    }, CHAT_RESPONSE_TIMEOUT_MS);
  }

  function handleReply(message) {
    connected = true;
    if (message.text) {
      showBubble(message.text);
      addLog("bot", message.text);
      react(message.text);
    }
    if (Array.isArray(message.images) && message.images.length) {
      showReplyImage(message.images[0]);
    }
    if (message.audio && cfg.useTts !== false) {
      playAudio(message.audio);
    }
    if (message.requestId && pendingRequest === message.requestId) {
      clearPendingRequest();
    }
    setStatus("已连接", "online");
  }

  async function playAudio(payload) {
    let src = "";
    if (typeof payload === "string") {
      src = payload;
    } else if (payload && payload.data) {
      src = `data:${payload.mime || "audio/wav"};base64,${payload.data}`;
    } else if (payload && payload.url) {
      src = payload.url;
    }
    if (!src) return;
    try {
      audio.pause();
      audio.src = src;
      audio.volume = Math.max(0, Math.min(1, Number(cfg.volume) || 0.9));
      await audio.play();
      playAnimation(["说话", "开口", "talk", "speak"]);
    } catch (error) {
      console.warn("audio play failed", error);
    }
  }

  function isScreenFollowup(text) {
    return /屏幕|看到|看见|看得到|看看|画面|截图|我在干嘛|我在做什么|这个界面|能不能看|能看到吗/i.test(
      text || "",
    );
  }

  function sendChat({ text = "", image = null, displayText = "" } = {}) {
    if (!ws || ws.readyState !== WebSocket.OPEN || !connected) {
      toast("还没连上 AstrBot");
      return false;
    }
    if (
      !image &&
      lastScreenData &&
      Date.now() < screenFollowupUntil &&
      isScreenFollowup(text)
    ) {
      // AstrBot 的下一轮对话不会自动带上一轮的截图，追问屏幕时补发最近一张。
      image = lastScreenData;
      text = `（这是刚才的屏幕截图，请结合截图直接回答，不要再说需要我单独发图）\n${text}`;
    }
    if (!text && !image) return false;
    const requestId = uid();
    armPendingRequest(requestId);
    ws.send(
      JSON.stringify({
        type: "chat",
        requestId,
        text,
        image,
        clientId: cfg.clientId,
        userName: cfg.userName,
        timestamp: Date.now(),
      }),
    );
    addLog("user", displayText || text || "[图片]");
    setStatus("在想…", "online");
    return true;
  }

  async function lookAtScreen() {
    if (!connected) {
      toast("还没连上 AstrBot");
      return;
    }
    try {
      toast("截屏中…", 1200);
      const shot = await bridge.captureScreen();
      if (shot && shot.dataUrl) {
        lastScreenData = shot.dataUrl;
        lastScreenAt = Date.now();
        screenFollowupUntil = Date.now() + 5 * 60 * 1000;
        sendChat({
          text: cfg.screenPrompt,
          image: shot.dataUrl,
          displayText: "（看了看你的屏幕）",
        });
        toast("已记住当前屏幕，5 分钟内追问屏幕会一起带上", 3200);
      }
    } catch (error) {
      console.error(error);
      toast(`截屏失败：${error.message || error}`, 3600);
    }
  }

  function stopScreenWatch() {
    if (screenWatchTimer) {
      clearInterval(screenWatchTimer);
      screenWatchTimer = null;
    }
  }

  async function proactiveScreenWatch() {
    if (
      screenWatchBusy ||
      recordingScreen ||
      recordWatchBusy ||
      !connected ||
      externalScreenCompanion ||
      cfg.screenFeed === false ||
      pendingRequest
    ) {
      return;
    }
    screenWatchBusy = true;
    try {
      const shot = await bridge.captureScreen();
      if (!shot?.dataUrl) return;
      lastScreenData = shot.dataUrl;
      lastScreenAt = Date.now();
      screenFollowupUntil = Date.now() + 5 * 60 * 1000;
      sendChat({
        text: `（主动看一眼我的屏幕。${cfg.screenPrompt}）`,
        image: shot.dataUrl,
        displayText: "（主动看了一眼屏幕）",
      });
    } catch (error) {
      console.warn("proactive screen watch failed", error);
    } finally {
      screenWatchBusy = false;
    }
  }

  function startScreenWatch() {
    stopScreenWatch();
    if (
      !connected ||
      externalScreenCompanion ||
      cfg.screenFeed === false ||
      typeof bridge.captureScreen !== "function"
    ) {
      return;
    }
    const seconds = Math.max(60, Number(cfg.screenFeedInterval) || 300);
    screenWatchTimer = setInterval(proactiveScreenWatch, seconds * 1000);
  }

  function stopRecordWatch() {
    if (recordWatchTimer) {
      clearTimeout(recordWatchTimer);
      clearInterval(recordWatchTimer);
      recordWatchTimer = null;
    }
  }

  async function proactiveRecordWatch() {
    if (
      !connected ||
      cfg.proactiveRecord !== true ||
      recordingScreen ||
      recordWatchBusy ||
      screenWatchBusy
    ) {
      return;
    }
    await recordScreen({ proactive: true });
  }

  function startRecordWatch() {
    stopRecordWatch();
    if (
      !connected ||
      cfg.proactiveRecord !== true ||
      typeof bridge.getScreenSource !== "function"
    ) {
      return;
    }
    const seconds = Math.max(60, Number(cfg.recordIntervalSec) || 300);
    // Stagger recording seven seconds after the screen timer so two equal
    // intervals do not repeatedly skip recording while screenshot work runs.
    recordWatchTimer = setTimeout(() => {
      if (!connected || cfg.proactiveRecord !== true) return;
      proactiveRecordWatch();
      recordWatchTimer = setInterval(proactiveRecordWatch, seconds * 1000);
    }, 7000);
  }

  function fileToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const value = String(reader.result || "");
        resolve(value.includes(",") ? value.split(",")[1] : value);
      };
      reader.onerror = () => reject(reader.error || new Error("读取录屏失败"));
      reader.readAsDataURL(blob);
    });
  }

  function recordDimensions() {
    const width = Math.max(640, Math.min(1920, Number(cfg.recordWidth) || 1280));
    const height = Math.max(360, Math.min(1080, Number(cfg.recordHeight) || 720));
    return { width, height };
  }

  async function recordScreen(options = {}) {
    const proactive = options.proactive === true;
    if (recordingScreen) return false;
    if (proactive && (recordWatchBusy || screenWatchBusy)) return false;
    recordingScreen = true;
    if (proactive) recordWatchBusy = true;
    const button = $("btn-record");
    if (!proactive) button?.classList.add("recording");
    const durationSec = Math.max(
      1,
      Math.min(20, Number(options.durationSec ?? cfg.recordDurationSec) || 10),
    );
    const { width, height } = recordDimensions();
    const fps = [15, 30, 60].includes(Number(cfg.recordFps))
      ? Number(cfg.recordFps)
      : 30;
    const withAudio = options.audio === true || (options.audio !== false && cfg.recordAudio === true);
    if (!proactive) {
      toast(`开始录制${durationSec}秒屏幕…`, 1800);
    }
    let stream = null;
    try {
      const source = await bridge.getScreenSource();
      const videoConstraints = {
        mandatory: {
          chromeMediaSource: "desktop",
          chromeMediaSourceId: source.id,
          maxWidth: width,
          maxHeight: height,
          maxFrameRate: fps,
        },
      };
      const audioConstraints = withAudio
        ? {
            mandatory: {
              chromeMediaSource: "desktop",
              chromeMediaSourceId: source.id,
            },
          }
        : false;
      stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: videoConstraints,
      });
      const mime =
        [
          "video/webm;codecs=vp9",
          "video/webm;codecs=vp8",
          "video/webm",
        ].find((item) => MediaRecorder.isTypeSupported(item)) || "";
      // 目标视频上限 30MB；音频另算。默认按分辨率/帧率取较低码率，
      // 避免 10 秒片段动辄 10MB，导致视频模型超时。
      const baseVideoBits =
        width >= 1920
          ? fps >= 60
            ? 8_000_000
            : 5_000_000
          : fps >= 60
            ? 5_000_000
            : 3_000_000;
      const targetVideoBits = Math.min(
        12_000_000,
        Math.max(2_000_000, Number(cfg.recordVideoBits) || baseVideoBits),
        Math.max(1_500_000, Math.floor((30 * 1024 * 1024 * 8) / durationSec)),
      );
      const recorder = new MediaRecorder(
        stream,
        mime
          ? { mimeType: mime, videoBitsPerSecond: targetVideoBits }
          : { videoBitsPerSecond: targetVideoBits },
      );
      const chunks = [];
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size) chunks.push(event.data);
      };
      const stopped = new Promise((resolve) => {
        recorder.onstop = resolve;
      });
      recorder.start(250);
      await new Promise((resolve) => setTimeout(resolve, durationSec * 1000));
      recorder.stop();
      await stopped;
      if (!chunks.length) throw new Error("没有录到画面");
      const blob = new Blob(chunks, { type: mime || "video/webm" });
      const encoded = await fileToBase64(blob);
      const file = await bridge.saveScreenRecording(
        encoded,
        proactive,
        proactive ? String(cfg.proactiveVideoInbox || "").trim() : "",
      );
      if (proactive) {
        await bridge.cleanupProactiveRecordings(
          Math.max(1, Math.min(100, Number(cfg.recordedClipLimit) || 5)),
        );
      }
      if (!proactive) {
        toast(`已录制${durationSec}秒屏幕：${String(file).split(/[\\/]/).pop()}`, 3200);
      }
      return file;
    } catch (error) {
      console.error("screen recording failed", error);
      toast(`录屏失败：${error.message || error}`, 3600);
      return false;
    } finally {
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
      }
      recordingScreen = false;
      if (proactive) recordWatchBusy = false;
      if (!proactive) button?.classList.remove("recording");
    }
  }

  function setVoiceMode(enabled) {
    voiceMode = !!enabled;
    $("composer").classList.toggle("voice-mode", voiceMode);
    $("voice-button").classList.toggle("hidden", !voiceMode);
    $("btn-voice-toggle").classList.toggle("active", voiceMode);
    $("btn-voice-toggle").textContent = voiceMode ? "⌨" : "🎙";
    if (!voiceMode) {
      stopVoiceRecording();
      setTimeout(() => inputEl.focus(), 30);
    }
  }

  async function startVoiceRecording() {
    if (voiceRecording) return;
    if (!connected) {
      toast("还没连上 AstrBot");
      return;
    }
    if (!voiceMode) setVoiceMode(true);
    try {
      voiceStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime =
        ["audio/webm;codecs=opus", "audio/webm"].find((item) =>
          MediaRecorder.isTypeSupported(item),
        ) || "";
      voiceRecorder = new MediaRecorder(
        voiceStream,
        mime ? { mimeType: mime } : undefined,
      );
      voiceChunks = [];
      voiceRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size) voiceChunks.push(event.data);
      };
      voiceRecorder.start(200);
      voiceRecording = true;
      $("voice-button").classList.add("recording");
      $("voice-button").textContent = "松开发送…";
      markInteraction();
    } catch (error) {
      console.error("voice record failed", error);
      toast(`麦克风不可用：${error.message || error}`, 3200);
      if (voiceStream) {
        for (const track of voiceStream.getTracks()) track.stop();
        voiceStream = null;
      }
    }
  }

  async function stopVoiceRecording() {
    if (!voiceRecording || !voiceRecorder) return;
    voiceRecording = false;
    $("voice-button").classList.remove("recording");
    $("voice-button").textContent = "按住以语音对话";
    const recorder = voiceRecorder;
    voiceRecorder = null;
    const stopped = new Promise((resolve) => {
      recorder.onstop = resolve;
    });
    recorder.stop();
    await stopped;
    if (voiceStream) {
      for (const track of voiceStream.getTracks()) track.stop();
      voiceStream = null;
    }
    if (!voiceChunks.length) return;
    const blob = new Blob(voiceChunks, { type: recorder.mimeType || "audio/webm" });
    voiceChunks = [];
    try {
      const encoded = await fileToBase64(blob);
      if (!ws || ws.readyState !== WebSocket.OPEN || !connected) {
        toast("还没连上 AstrBot");
        return;
      }
      const requestId = uid();
      armPendingRequest(requestId);
      ws.send(
        JSON.stringify({
          type: "audio_chat",
          requestId,
          data: encoded,
          mime: blob.type || "audio/webm",
          clientId: cfg.clientId,
          userName: cfg.userName,
          timestamp: Date.now(),
        }),
      );
      addLog("user", "（语音）");
      setStatus("在想…", "online");
    } catch (error) {
      console.error("voice send failed", error);
      toast(`语音发送失败：${error.message || error}`, 3200);
    }
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("读取图片失败"));
      reader.readAsDataURL(file);
    });
  }

  async function normalizeImage(file) {
    if (!file || !file.type || !file.type.startsWith("image/")) {
      throw new Error("不是图片文件");
    }
    const dataUrl = await fileToDataUrl(file);
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (!bitmap) return dataUrl;
    const maxSide = 1600;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const board = document.createElement("canvas");
    board.width = width;
    board.height = height;
    const ctx = board.getContext("2d");
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();
    return board.toDataURL("image/jpeg", 0.86);
  }

  async function sendImageFile(file) {
    try {
      const dataUrl = await normalizeImage(file);
      sendChat({
        text: cfg.imagePrompt,
        image: dataUrl,
        displayText: "（发来一张图）",
      });
      toast("图发过去了");
    } catch (error) {
      toast(`图片处理失败：${error.message || error}`, 3200);
    }
  }

  /* ---------------- Mouse / drag / UI ---------------- */

  function insideCharacter(x, y) {
    if (!spineBounds.width || !spineBounds.height) return false;
    // 用角色包围盒内的椭圆做近似命中，比整块窗口矩形更贴近实际轮廓。
    const cx = spineBounds.x + spineBounds.width / 2;
    const cy = spineBounds.y + spineBounds.height / 2;
    const rx = spineBounds.width / 2 + 12;
    const ry = spineBounds.height / 2 + 12;
    const nx = (x - cx) / Math.max(1, rx);
    const ny = (y - cy) / Math.max(1, ry);
    return nx * nx + ny * ny <= 1;
  }

  function isOverUi(x, y) {
    const target = document.elementFromPoint(x, y);
    return !!(
      target &&
      target.closest &&
      target.closest("#hud, #toolbar, #chat, #settings")
    );
  }

  function syncMouseMode() {
    if (cfg.clickThrough) {
      // 穿透模式：不接收悬停、点击、拖动，也不显示任何功能按钮。
      // 但全局鼠标跟踪仍然驱动视线。
      setIgnoreMouse(true);
      hideControls();
      return;
    }
    setIgnoreMouse(false);
  }

  function updateHover(x, y) {
    if (cfg.clickThrough) {
      hideControls();
      return;
    }
    if (isOverUi(x, y) || insideCharacter(x, y)) {
      showControls();
    } else {
      scheduleHideControls();
    }
  }

  function inputBaseHeight() {
    return Math.max(24, Math.round(36 * uiScale));
  }

  function inputMaxHeight() {
    return Math.max(60, Math.round(110 * uiScale));
  }

  function applyInputHeight() {
    inputEl.style.height = `${inputBaseHeight()}px`;
  }

  function bindUi() {
    $("btn-chat").addEventListener("click", () => {
      if (chatOpen) closeChat();
      else openChat();
    });
    $("btn-screen").addEventListener("click", lookAtScreen);
    $("btn-record").addEventListener("click", recordScreen);
    $("btn-variant").addEventListener("click", () => {
      loadVariant(variantIndex + 1);
    });
    $("btn-settings").addEventListener("click", () => {
      if (typeof bridge.openSettings === "function") bridge.openSettings();
      else openSettings();
    });
    const settingsDragHandle = $("settings-drag");
    settingsDragHandle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      stopWalkMotion();
      markInteraction();
      settingsDrag = { x: event.screenX, y: event.screenY };
      settingsDragHandle.setPointerCapture?.(event.pointerId);
    });
    document.addEventListener("pointermove", (event) => {
      if (!settingsDrag) return;
      const dx = event.screenX - settingsDrag.x;
      const dy = event.screenY - settingsDrag.y;
      if (Math.abs(dx) + Math.abs(dy) < 1) return;
      bridge.moveWindow(dx, dy);
      settingsDrag = { x: event.screenX, y: event.screenY };
    });
    document.addEventListener("pointerup", () => {
      settingsDrag = null;
    });
    document.addEventListener("pointercancel", () => {
      settingsDrag = null;
    });
    $("cfg-connect").addEventListener("change", () => {
      setConnectionEnabled($("cfg-connect").checked);
    });
    $("cfg-use-tts").addEventListener("change", () => {
      cfg.useTts = $("cfg-use-tts").checked;
      sendAudioSettings();
    });
    $("cfg-use-svc").addEventListener("change", () => {
      cfg.useSvc = $("cfg-use-svc").checked;
      sendAudioSettings();
    });
    $("btn-hide").addEventListener("click", () => {
      stopWalkMotion();
      setIgnoreMouse(true);
      bridge.hideWindow();
    });

    $("send").addEventListener("click", () => {
      const text = inputEl.value.trim();
      if (!text) return;
      if (sendChat({ text })) {
        inputEl.value = "";
        applyInputHeight();
      }
    });

    $("btn-voice-toggle").addEventListener("click", () => {
      setVoiceMode(!voiceMode);
    });

    const voiceButton = $("voice-button");
    voiceButton.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      startVoiceRecording();
    });
    voiceButton.addEventListener("pointerup", (event) => {
      event.preventDefault();
      stopVoiceRecording();
    });
    voiceButton.addEventListener("pointercancel", () => stopVoiceRecording());
    voiceButton.addEventListener("pointerleave", () => {
      if (voiceRecording) stopVoiceRecording();
    });

    inputEl.addEventListener("input", () => {
      applyInputHeight();
      inputEl.style.height = `${Math.min(inputMaxHeight(), inputEl.scrollHeight)}px`;
    });

    inputEl.addEventListener("dragover", (event) => {
      const items = event.dataTransfer?.items;
      if (!items) return;
      const hasImage = Array.from(items).some((item) =>
        item.type?.startsWith("image/"),
      );
      if (!hasImage) return;
      event.preventDefault();
      inputEl.classList.add("drop-active");
    });
    inputEl.addEventListener("dragleave", () => {
      inputEl.classList.remove("drop-active");
    });
    inputEl.addEventListener("drop", (event) => {
      event.preventDefault();
      inputEl.classList.remove("drop-active");
      const file = event.dataTransfer?.files?.[0];
      if (file && file.type.startsWith("image/")) {
        sendImageFile(file);
      }
    });

    inputEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        $("send").click();
      } else if (event.key === "Escape") {
        closeChat();
      }
    });

    document.addEventListener("keydown", (event) => {
      markInteraction();
      const isTyping =
        event.target &&
        (event.target.tagName === "INPUT" ||
          event.target.tagName === "TEXTAREA");
      if (
        chatOpen &&
        !isTyping &&
        !event.repeat &&
        event.key.toLowerCase() === "t"
      ) {
        event.preventDefault();
        startVoiceRecording();
        return;
      }
      if (event.key === "Escape") {
        if (settingsOpen) closeSettings();
        else if (chatOpen) closeChat();
      }
    });

    document.addEventListener("keyup", (event) => {
      if (voiceRecording && event.key.toLowerCase() === "t") {
        event.preventDefault();
        stopVoiceRecording();
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stopWalkMotion();
    });

    if (typeof bridge.onConfigChanged === "function") {
      bridge.onConfigChanged(applyExternalConfig);
    }

    $("cfg-animation-speed").addEventListener("input", () => {
      $("cfg-animation-value").value = $("cfg-animation-speed").value;
    });
    $("cfg-gaze-strength").addEventListener("input", () => {
      $("cfg-gaze-value").value = $("cfg-gaze-strength").value;
    });
    $("cfg-pet-scale").addEventListener("input", () => {
      $("cfg-pet-scale-value").value = $("cfg-pet-scale").value;
      cfg.petScale = clampPetScale(Number($("cfg-pet-scale").value) || 1);
      stopWalkMotion();
      schedulePetWindowResize();
    });

    $("cfg-save").addEventListener("click", saveSettings);
    $("cfg-close").addEventListener("click", closeSettings);
    $("cfg-quit").addEventListener("click", () => bridge.quit());

    document.addEventListener("mousemove", (event) => {
      lastPointer = { x: event.clientX, y: event.clientY };
      updateGazeTarget(event.clientX, event.clientY);
      updateHover(event.clientX, event.clientY);
    });

    document.addEventListener("mouseleave", () => {
      // 鼠标离开窗口后仍由主进程的全局鼠标追踪继续提供方向。
      // 这里不能把 gazeTarget 归零，否则鼠标刚越过最大视角边界时会
      // 出现“归零 -> 全局坐标又拉回最大值”的来回抖动。
      lastPointer = { x: -1, y: -1 };
      hideControls();
    });

    document.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      if (cfg.clickThrough) return;
      if (!insideCharacter(event.clientX, event.clientY) &&
          !isOverUi(event.clientX, event.clientY)) {
        return;
      }
      bridge.showContextMenu();
    });

    document.addEventListener("pointerdown", (event) => {
      if (!chatOpen) return;
      const target = event.target;
      if (
        target &&
        target.closest &&
        target.closest("#chat, #btn-chat")
      ) {
        return;
      }
      // 点击聊天框周围的空白区域直接收起聊天。
      suppressPetClickUntil = performance.now() + 300;
      closeChat();
    });

    document.addEventListener("pointerdown", (event) => {
      if (cfg.clickThrough) return;
      if (performance.now() < suppressPetClickUntil) return;
      markInteraction();
      if (event.button !== 0) return;
      if (event.target.closest && event.target.closest(".ui")) return;
      if (!insideCharacter(event.clientX, event.clientY)) return;
      stopWalkMotion();
      drag = {
        x: event.screenX,
        y: event.screenY,
        moved: 0,
        startedAt: performance.now(),
        specialStartedHere: false,
        specialWasActive: false,
        dragTriggered: false,
        longTriggered: false,
        longTimer: null,
      };
      if (canPlaySpecialConfused()) {
        if (specialActive) {
          drag.specialWasActive = true;
          if (!specialLoop) armSpecialLongTimer();
        } else if (framePlaying && isDisplacementFrameKey(activeFrameKey)) {
          if (startSpecialConfused(false)) {
            drag.specialStartedHere = true;
            armSpecialLongTimer();
          }
        }
      }
      setIgnoreMouse(false);
      event.preventDefault();
    });

    document.addEventListener("pointermove", (event) => {
      if (!drag) return;
      if (cfg.clickThrough) {
        drag = null;
        return;
      }
      const dx = event.screenX - drag.x;
      const dy = event.screenY - drag.y;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      if (drag.moved > 3) {
        bridge.moveWindow(dx, dy);
        drag.x = event.screenX;
        drag.y = event.screenY;
        if (!drag.dragTriggered && canPlaySpecialConfused()) {
          drag.dragTriggered = true;
          if (drag.longTimer) {
            clearTimeout(drag.longTimer);
            drag.longTimer = null;
          }
          if (specialActive) {
            setSpecialLoop(true);
          } else {
            startSpecialConfused(true);
          }
          playSpecialConfusedVoice();
        }
      }
    });

    document.addEventListener("pointerup", () => {
      if (!drag) return;
      if (cfg.clickThrough) {
        if (drag.longTimer) clearTimeout(drag.longTimer);
        drag = null;
        return;
      }
      const current = drag;
      if (current.longTimer) {
        clearTimeout(current.longTimer);
        current.longTimer = null;
      }
      const click = current.moved <= 3;
      const heldLong =
        performance.now() - current.startedAt >= SPECIAL_CONFUSED_HOLD_MS;
      drag = null;

      if (specialActive) {
        if (current.dragTriggered || heldLong) {
          if (specialLoop) stopSpecialConfused();
        } else if (specialLoop) {
          // 循环只能由长按/拖动维持；单击时应停止，避免连续点击卡在循环。
          stopSpecialConfused();
        } else if (!current.specialStartedHere && !current.specialWasActive) {
          // 特殊疑惑播放中再次点击：保持一次性播放，不能把状态切成循环。
          restartSpecialConfused(false);
        }
        suppressPetClickUntil = performance.now() + 300;
        return;
      }

      if (
        current.specialStartedHere ||
        current.specialWasActive ||
        current.dragTriggered
      ) {
        suppressPetClickUntil = performance.now() + 300;
        return;
      }

      if (click) {
        triggerActionAndVoice("click");
      }
    });

    document.addEventListener("paste", (event) => {
      const items = event.clipboardData && event.clipboardData.items;
      if (!items) return;
      for (const item of items) {
        if (item.type && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            event.preventDefault();
            sendImageFile(file);
          }
          break;
        }
      }
    });

    document.addEventListener("dragover", (event) => event.preventDefault());
    document.addEventListener("drop", (event) => event.preventDefault());

    bridge.onGlobalMouse((data) => {
      if (!data || !Number.isFinite(data.x) || !Number.isFinite(data.y)) {
        return;
      }
      // 穿透模式不接收悬停，但可以继续用全局坐标驱动视线。
      if (!cfg.clickThrough) {
        lastPointer = { x: data.x, y: data.y };
      }
      if (cfg.gazeFollow !== false) {
        updateGazeTarget(data.x, data.y);
      }
    });

    bridge.onCommand((command) => {
      if (command.startsWith("click-through:")) {
        cfg.clickThrough = command.endsWith("true");
        $("cfg-click-through").checked = cfg.clickThrough;
        if (cfg.clickThrough) {
          if (settingsOpen) closeSettings();
          if (chatOpen) closeChat();
          setIgnoreMouse(true);
          hideControls();
        } else {
          setIgnoreMouse(false);
          if (!settingsOpen && !chatOpen) {
            updateHover(lastPointer.x, lastPointer.y);
          }
        }
        return;
      }
      if (command === "open-chat") openChat();
      else if (command === "look-screen") lookAtScreen();
      else if (command === "next-variant") loadVariant(variantIndex + 1);
      else if (command === "open-settings") openSettings();
    });
  }

  async function init() {
    try {
      const loaded = await bridge.getConfig();
      if (loaded && typeof loaded === "object") {
        cfg = { ...cfg, ...loaded };
      }
    } catch (error) {
      console.warn("load config failed", error);
    }

    connectionEnabled = cfg.autoConnect !== false;
    await loadPrecomputedFrameBoxes();
    bindUi();
    loadVoices().then(startVoiceSchedulers);
    syncMouseMode();
    setStatus("模型加载中", "");

    try {
      await initPixi();
    } catch (error) {
      console.error("Pixi init failed", error);
      fallbackEl.classList.remove("hidden");
      fallbackImage.src = "./assets/icon.png";
      setStatus("模型加载失败", "offline");
    }

    if (connectionEnabled) {
      connect();
      setTimeout(() => {
        if (connectionEnabled && !connected) {
          setStatus("等待 AstrBot", "offline");
        }
      }, 4000);
    } else {
      setStatus("已断开", "offline");
    }
  }

  window.addEventListener("DOMContentLoaded", init);
})();











