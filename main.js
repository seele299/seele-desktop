const fs = require("fs");
const http = require("http");
const path = require("path");
const zlib = require("zlib");
const { spawn } = require("child_process");
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  nativeImage,
  screen,
  session,
  shell,
} = require("electron");

const ROOT = __dirname;
const PACKAGED_LAYOUT =
  path.basename(ROOT) === "app" &&
  path.basename(path.dirname(ROOT)) === "resources";
const DATA_ROOT = path.resolve(
  PACKAGED_LAYOUT ? path.join(ROOT, "..", "..", "appdata") : path.join(ROOT, "appdata"),
);
const LEGACY_CONFIG_PATH = path.join(ROOT, "config.json");
const CONFIG_PATH = path.join(DATA_ROOT, "config.json");
const DEFAULT_CONFIG_PATH = path.join(ROOT, "config.default.json");
const TRAY_LOG = path.join(DATA_ROOT, "tray.log");
const LOG_DIR = path.join(DATA_ROOT, "logs");
const RUNTIME_LOG = path.join(LOG_DIR, "runtime.log");
const RUNTIME_LOG_MAX_BYTES = 2 * 1024 * 1024;

try {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  if (!fs.existsSync(CONFIG_PATH) && fs.existsSync(LEGACY_CONFIG_PATH)) {
    fs.copyFileSync(LEGACY_CONFIG_PATH, CONFIG_PATH);
  }
} catch {
  /* startup can still continue with defaults */
}

function copyMissingTree(source, target) {
  if (!fs.existsSync(source)) return;
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      copyMissingTree(from, to);
    } else if (!fs.existsSync(to)) {
      fs.copyFileSync(from, to);
    }
  }
}

function migrateLegacyData() {
  const legacyScreenshots = path.join(ROOT, "screenshots");
  const dataScreenshots = path.join(DATA_ROOT, "screenshots");
  copyMissingTree(legacyScreenshots, dataScreenshots);
  for (const name of ["tray.log", "tray-icon.png"]) {
    const source = path.join(ROOT, name);
    const target = path.join(DATA_ROOT, name);
    if (fs.existsSync(source) && !fs.existsSync(target)) {
      fs.copyFileSync(source, target);
    }
  }
}

try {
  migrateLegacyData();
} catch {
  /* old data migration is best effort */
}

try {
  app.setPath("userData", path.join(DATA_ROOT, "electron"));
} catch {
  /* ignore if Electron has already initialized */
}

function redactLog(value) {
  let text = String(value ?? "");
  try {
    if (config?.token) text = text.split(String(config.token)).join("[REDACTED_TOKEN]");
  } catch {
    /* config may not be initialized yet */
  }
  return text
    .replace(/\bsk-[A-Za-z0-9._-]{8,}\b/g, "[REDACTED_KEY]")
    .replace(/\bseele-desktop-local-token-[A-Za-z0-9._-]+\b/g, "[REDACTED_TOKEN]")
    .slice(0, 5000);
}

function rotateRuntimeLog() {
  try {
    const stat = fs.statSync(RUNTIME_LOG);
    if (stat.size <= RUNTIME_LOG_MAX_BYTES) return;
    const previous = `${RUNTIME_LOG}.1`;
    try {
      fs.rmSync(previous, { force: true });
    } catch {
      /* ignore */
    }
    fs.renameSync(RUNTIME_LOG, previous);
  } catch {
    /* no log yet */
  }
}

function runtimeLog(level, ...args) {
  try {
    rotateRuntimeLog();
    const message = args.map((item) => redactLog(item)).join(" ");
    fs.appendFileSync(
      RUNTIME_LOG,
      `${new Date().toISOString()} [${process.pid}] [${level}] ${message}\n`,
      "utf8",
    );
  } catch {
    /* logging must never break the app */
  }
}

const nativeConsole = {
  log: console.log.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
};
console.log = (...args) => {
  runtimeLog("info", ...args);
  nativeConsole.log(...args);
};
console.warn = (...args) => {
  runtimeLog("warn", ...args);
  nativeConsole.warn(...args);
};
console.error = (...args) => {
  runtimeLog("error", ...args);
  nativeConsole.error(...args);
};

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.setName("希儿桌宠");
app.setAppUserModelId("Seele.DesktopPet");

function readJson(file, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function loadConfig() {
  return { ...readJson(DEFAULT_CONFIG_PATH), ...readJson(CONFIG_PATH) };
}

let config = loadConfig();
console.log(
  `[main] startup version=${app.getVersion()} root=${ROOT} data=${DATA_ROOT}`,
);
let win = null;
let settingsWin = null;
let petStatus = { connected: false, variant: 1, audioCaps: {} };
let lastLoggedConnection = null;
let asrProcess = null;
let tray = null;
let quitting = false;
let staticServer = null;
let staticPort = 0;
let screenFeedTimer = null;
let screenFeedBusy = false;
let screenCompanionAvailable = false;
let globalMouseTimer = null;
let windowPositionTimer = null;
let walkTimer = null;
let walkDirection = 0;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".atlas": "text/plain; charset=utf-8",
  ".skel": "application/octet-stream",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ico": "image/x-icon",
};

function startStaticServer() {
  return new Promise((resolve, reject) => {
    staticServer = http.createServer((request, response) => {
      try {
        const requestPath = decodeURIComponent((request.url || "/").split("?")[0]);
        const relative = requestPath === "/" ? "/renderer/index.html" : requestPath;
        const filePath = path.normalize(path.join(ROOT, relative));
        if (filePath !== ROOT && !filePath.startsWith(`${ROOT}${path.sep}`)) {
          response.writeHead(403);
          response.end("forbidden");
          return;
        }
        fs.readFile(filePath, (error, data) => {
          if (error) {
            response.writeHead(404);
            response.end("not found");
            return;
          }
          const mime = MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
          response.writeHead(200, {
            "Content-Type": mime,
            "Cache-Control": "no-store",
          });
          response.end(data);
        });
      } catch (error) {
        response.writeHead(500);
        response.end("server error");
      }
    });
    staticServer.on("error", reject);
    staticServer.listen(0, "127.0.0.1", () => {
      staticPort = staticServer.address().port;
      console.log(`[static] http://127.0.0.1:${staticPort}`);
      resolve();
    });
  });
}

function writeConfig() {
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), "utf8");
  } catch (error) {
    console.error("save config failed:", error);
  }
}

function saveConfig(patch) {
  const next = { ...(patch || {}) };
  // 渲染进程里的 window.x/y 可能是旧值；保存设置时以主进程当前窗口位置为准。
  if (next.window && win && !win.isDestroyed()) {
    const [x, y] = win.getPosition();
    next.window = { ...next.window, x, y };
  }
  config = { ...config, ...next };
  writeConfig();
  applyClickThrough();
  refreshTrayMenu();
  startScreenFeed();
  return config;
}

function applyClickThrough() {
  if (!win || win.isDestroyed()) return;
  if (config.clickThrough) {
    // 不转发鼠标事件：穿透开启后，悬停、点击、拖动全部不触发。
    win.setIgnoreMouseEvents(true);
  } else {
    win.setIgnoreMouseEvents(false);
  }
  sendCommand(`click-through:${config.clickThrough ? "true" : "false"}`);
}

function toggleClickThrough() {
  saveConfig({ clickThrough: !config.clickThrough });
}

function screenshotsDir() {
  const name = String(config?.screenshotsDir || "screenshots");
  return path.isAbsolute(name) ? name : path.join(DATA_ROOT, name);
}

function cleanupScreenshots(dir) {
  try {
    const files = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith("screenshot_") && name.endsWith(".jpg"))
      .map((name) => ({ name, time: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.time - a.time);
    const now = Date.now();
    for (const file of files) {
      if (files.indexOf(file) >= 8 || now - file.time > 360000) {
        try {
          fs.unlinkSync(path.join(dir, file.name));
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
}

function startScreenFeed() {
  if (screenFeedTimer) {
    clearInterval(screenFeedTimer);
    screenFeedTimer = null;
  }
  if (!config.screenFeed) return;
  // 只有 AstrBot 已安装屏幕伙伴时才写共享截图；否则由渲染进程内置主动识屏。
  if (!screenCompanionAvailable) return;
  const interval = Math.max(1, Number(config.screenFeedInterval) || 5) * 1000;

  const tick = async () => {
    if (screenFeedBusy) return;
    screenFeedBusy = true;
    try {
      const shot = await captureScreen();
      const encoded = String(shot.dataUrl || "").split(",")[1];
      if (!encoded) return;
      const dir = screenshotsDir();
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `screenshot_${Date.now()}.jpg`);
      fs.writeFileSync(file, Buffer.from(encoded, "base64"));
      cleanupScreenshots(dir);
    } catch (error) {
      console.warn("screen feed failed:", error.message || error);
    } finally {
      screenFeedBusy = false;
    }
  };

  tick();
  screenFeedTimer = setInterval(tick, interval);
}

function sendCommand(command) {
  if (win && !win.isDestroyed()) {
    win.webContents.send("pet:command", command);
  }
}

function startGlobalMouseTracking() {
  if (globalMouseTimer) return;
  globalMouseTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    if (config.gazeFollow === false) return;
    try {
      const point = screen.getCursorScreenPoint();
      const [wx, wy] = win.getPosition();
      const [ww, wh] = win.getSize();
      const inside =
        point.x >= wx &&
        point.x <= wx + ww &&
        point.y >= wy &&
        point.y <= wy + wh;
      win.webContents.send("pet:global-mouse", {
        x: point.x - wx,
        y: point.y - wy,
        inside,
      });
    } catch {
      /* ignore transient screen errors */
    }
  }, 33);
}

function stopGlobalMouseTracking() {
  if (globalMouseTimer) {
    clearInterval(globalMouseTimer);
    globalMouseTimer = null;
  }
}

function windowSize() {
  const w = Number(config?.window?.width) || 410;
  const h = Number(config?.window?.height) || 550;
  return {
    width: Math.max(280, Math.min(1000, w)),
    height: Math.max(280, Math.min(1100, h)),
  };
}

function savedWindowPosition(width, height) {
  const x = config?.window?.x;
  const y = config?.window?.y;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    return null;
  }

  let bestArea = 0;
  let bestWorkArea = null;
  for (const display of screen.getAllDisplays()) {
    const area = display.workArea;
    const left = Math.max(x, area.x);
    const top = Math.max(y, area.y);
    const right = Math.min(x + width, area.x + area.width);
    const bottom = Math.min(y + height, area.y + area.height);
    const visibleArea = Math.max(0, right - left) * Math.max(0, bottom - top);
    if (visibleArea > bestArea) {
      bestArea = visibleArea;
      bestWorkArea = area;
    }
  }

  // 显示器被拔掉/分辨率变化后，旧坐标可能完全在屏幕外，此时回退到右下角。
  const minVisible = Math.min(width * height * 0.2, 200 * 200);
  if (!bestWorkArea || bestArea < minVisible) return null;

  return {
    x: Math.round(
      Math.min(
        Math.max(x, bestWorkArea.x),
        Math.max(bestWorkArea.x, bestWorkArea.x + bestWorkArea.width - width),
      ),
    ),
    y: Math.round(
      Math.min(
        Math.max(y, bestWorkArea.y),
        Math.max(bestWorkArea.y, bestWorkArea.y + bestWorkArea.height - height),
      ),
    ),
  };
}

function flushWindowPosition() {
  if (windowPositionTimer) {
    clearTimeout(windowPositionTimer);
    windowPositionTimer = null;
  }
  if (!win || win.isDestroyed()) return;
  const [x, y] = win.getPosition();
  const current = config?.window || {};
  if (current.x === x && current.y === y) return;
  config = { ...config, window: { ...current, x, y } };
  writeConfig();
}

function scheduleWindowPositionSave() {
  if (windowPositionTimer) clearTimeout(windowPositionTimer);
  windowPositionTimer = setTimeout(() => {
    windowPositionTimer = null;
    flushWindowPosition();
  }, 200);
}

function placeWindow(sizeOverride) {
  if (!win) return;
  const { width, height } = sizeOverride || windowSize();

  const saved = savedWindowPosition(width, height);
  if (saved) {
    win.setPosition(saved.x, saved.y, false);
    return;
  }

  const display = screen.getPrimaryDisplay();
  const area = display.workArea;
  const margin = Number(config?.window?.margin) || 24;
  win.setPosition(
    Math.round(area.x + area.width - width - margin),
    Math.round(area.y + area.height - height - margin),
    false,
  );
}

function stopWalkWindow() {
  if (walkTimer) {
    clearInterval(walkTimer);
    walkTimer = null;
    console.log("[walk] stopped");
  }
  walkDirection = 0;
}

function startWalkWindow(direction) {
  stopWalkWindow();
  const dir = Number(direction) > 0 ? 1 : Number(direction) < 0 ? -1 : 0;
  if (!dir) return;
  walkDirection = dir;
  if (!win || win.isDestroyed()) return;
  console.log("[walk] start", walkDirection > 0 ? "right" : "left");
  let last = Date.now();
  walkTimer = setInterval(() => {
    if (!win || win.isDestroyed()) {
      stopWalkWindow();
      return;
    }
    if (!win.isVisible()) {
      stopWalkWindow();
      return;
    }
    const now = Date.now();
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    const [x, y] = win.getPosition();
    const [width, height] = win.getSize();
    const display = screen.getDisplayMatching({ x, y, width, height });
    const area = display.workArea;
    const maxX = area.x + area.width - width;
    const speed = 70 * Math.max(0.5, Math.min(1.5, Number(config.petScale) || 1));
    const nextX = Math.max(
      area.x,
      Math.min(maxX, x + walkDirection * speed * dt),
    );
    win.setPosition(Math.round(nextX), y, false);
    if (nextX <= area.x || nextX >= maxX) {
      stopWalkWindow();
    }
  }, 16);
}

function ensureWindowVisible() {
  if (!win || win.isDestroyed()) return;
  if (!win.isVisible()) {
    win.showInactive();
    win.setAlwaysOnTop(true, "screen-saver");
    applyClickThrough();
  }
}

function trayMenuTemplate() {
  return [
    {
      label: "打开聊天",
      click: () => {
        ensureWindowVisible();
        sendCommand("open-chat");
      },
    },
    {
      label: "看看屏幕",
      click: () => {
        ensureWindowVisible();
        sendCommand("look-screen");
      },
    },
    {
      label: "换个形态",
      click: () => {
        ensureWindowVisible();
        sendCommand("next-variant");
      },
    },
    { type: "separator" },
    {
      label: "鼠标穿透（开启后完全不响应鼠标）",
      type: "checkbox",
      checked: !!config.clickThrough,
      click: (item) => saveConfig({ clickThrough: !!item.checked }),
    },
    { label: "设置", click: () => {
      ensureWindowVisible();
      openSettingsWindow();
    } },
    { label: "显示 / 隐藏", click: toggleWindow },
    { type: "separator" },
    { label: "退出", click: () => app.quit() },
  ];
}

function refreshTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate()));
}

function trayLog(...args) {
  try {
    fs.appendFileSync(
      TRAY_LOG,
      `[${new Date().toISOString()}] ${args.join(" ")}\n`,
      "utf8",
    );
  } catch {
    /* ignore */
  }
}

let trayCrcTable = null;
function trayCrc32(buffer) {
  if (!trayCrcTable) {
    trayCrcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      trayCrcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = trayCrcTable[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function trayPngChunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(trayCrc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function makeFallbackTrayIcon() {
  const size = 32;
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * stride] = 0;
    for (let x = 0; x < size; x += 1) {
      const dx = x - 15.5;
      const dy = y - 15.5;
      const d2 = dx * dx + dy * dy;
      if (d2 > 14 * 14) continue;
      const offset = y * stride + 1 + x * 4;
      if (d2 <= 4 * 4) {
        raw[offset] = 255;
        raw[offset + 1] = 255;
        raw[offset + 2] = 255;
      } else {
        raw[offset] = 154;
        raw[offset + 1] = 124;
        raw[offset + 2] = 255;
      }
      raw[offset + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    signature,
    trayPngChunk("IHDR", ihdr),
    trayPngChunk("IDAT", zlib.deflateSync(raw)),
    trayPngChunk("IEND", Buffer.alloc(0)),
  ]);
  return nativeImage.createFromBuffer(png);
}

function inspectTrayImage(image) {
  const size = image.getSize();
  if (!size.width || !size.height) {
    return { ok: false, reason: "zero size", ratio: 0, opaqueCorners: 0 };
  }
  const bitmap = image.toBitmap();
  if (!bitmap || !bitmap.length) {
    return { ok: false, reason: "no bitmap", ratio: 0, opaqueCorners: 0 };
  }
  const pixels = Math.floor(bitmap.length / 4);
  let visible = 0;
  for (let i = 3; i < bitmap.length; i += 4) {
    if (bitmap[i] > 16) visible += 1;
  }
  const alphaAt = (x, y) => {
    const index = (y * size.width + x) * 4 + 3;
    return index >= 0 && index < bitmap.length ? bitmap[index] : 0;
  };
  const corners = [
    alphaAt(0, 0),
    alphaAt(size.width - 1, 0),
    alphaAt(0, size.height - 1),
    alphaAt(size.width - 1, size.height - 1),
  ];
  const opaqueCorners = corners.filter((alpha) => alpha > 32).length;
  const ratio = pixels ? visible / pixels : 0;
  return {
    ok: ratio > 0.02 && opaqueCorners < 4,
    ratio,
    opaqueCorners,
    corners,
  };
}

function buildTray() {
  if (tray) return;
  trayLog(
    "buildTray start pid=" + process.pid,
    "marker=tray-v3",
    "name=" + app.getName(),
    "session=" + (process.env.SESSIONNAME || ""),
    "user=" + (process.env.USERNAME || ""),
    "domain=" + (process.env.USERDOMAIN || ""),
  );
  const candidates = [
    path.join(ROOT, "renderer", "assets", "seele-tray.ico"),
    path.join(ROOT, "renderer", "assets", "seele.ico"),
    path.join(ROOT, "renderer", "assets", "icon.png"),
  ];
  let image = null;
  for (const iconPath of candidates) {
    if (!fs.existsSync(iconPath)) {
      trayLog("candidate missing", iconPath);
      continue;
    }
    try {
      const loaded = nativeImage.createFromPath(iconPath);
      const size = loaded.getSize();
      if (loaded.isEmpty() || size.width < 16 || size.height < 16) {
        trayLog(
          "candidate invalid",
          iconPath,
          "empty=" + loaded.isEmpty(),
          "size=" + size.width + "x" + size.height,
        );
        continue;
      }
      // 托盘图标必须是方形；1036x583 的封面拼图会被 Windows 缩成看不清的小方块。
      if (Math.abs(size.width - size.height) > 2) {
        trayLog("candidate skipped: not square", iconPath);
        continue;
      }
      const stats = inspectTrayImage(loaded);
      trayLog(
        "candidate",
        iconPath,
        "size=" + size.width + "x" + size.height,
        "alphaRatio=" + stats.ratio.toFixed(3),
        "opaqueCorners=" + stats.opaqueCorners,
        "usable=" + stats.ok,
      );
      // 全透明图标或四角都不透明的整块背景图，在托盘里基本不可见。
      if (!stats.ok) {
        trayLog("candidate skipped: not a transparent square icon", iconPath);
        continue;
      }
      image = loaded.resize({ width: 32, height: 32 });
      trayLog("using", iconPath);
      break;
    } catch (error) {
      trayLog("candidate failed", iconPath, error.stack || String(error));
    }
  }

  if (!image || image.isEmpty()) {
    try {
      image = makeFallbackTrayIcon();
      trayLog("using generated fallback icon", image.isEmpty());
    } catch (error) {
      trayLog("fallback icon failed", error.stack || String(error));
    }
  }
  if (!image || image.isEmpty()) {
    trayLog("tray unavailable: no usable icon");
    return;
  }

  try {
    fs.writeFileSync(path.join(DATA_ROOT, "tray-icon.png"), image.toPNG());
    trayLog("wrote tray-icon.png");
  } catch (error) {
    trayLog("write tray-icon.png failed", error.message || String(error));
  }

  try {
    // 固定 GUID 让 Windows 记住该托盘图标的显示/隐藏状态，
    // 避免每次重启都被当成新图标重新折叠。
    tray = new Tray(image, "7D3E4F5A-1B2C-4D5E-8F90-123456789ABC");
    tray.setToolTip("希儿桌宠 · 左键打开菜单");
    refreshTrayMenu();
    // 左键单击直接弹出菜单，避免图标被折叠到托盘溢出区后找不到入口。
    tray.on("click", () => {
      trayLog("tray clicked");
      tray.popUpContextMenu();
    });
    trayLog("tray created");
    setTimeout(() => {
      if (!tray) return;
      try {
        // 某些 Windows/Electron 组合下首次注册不刷新，重新 setImage 一次。
        tray.setImage(image);
        trayLog("tray bounds", JSON.stringify(tray.getBounds()));
      } catch (error) {
        trayLog("tray refresh failed", error.message || String(error));
      }
    }, 1200);
    setTimeout(() => {
      if (!tray) return;
      try {
        tray.displayBalloon({
          title: "希儿桌宠",
          content: "托盘图标已创建；若看不到，可右键任务栏上的希儿桌宠图标。",
        });
      } catch (error) {
        trayLog("balloon failed", error.message || String(error));
      }
    }, 1500);
  } catch (error) {
    trayLog("Tray create failed", error.stack || String(error));
    tray = null;
  }
}

function showContextMenu() {
  if (!win) return;
  Menu.buildFromTemplate([
    { label: "和希儿说话", click: () => sendCommand("open-chat") },
    { label: "看看我的屏幕", click: () => sendCommand("look-screen") },
    { label: "换一个形态", click: () => sendCommand("next-variant") },
    {
      label: "鼠标穿透（开启后完全不响应鼠标）",
      type: "checkbox",
      checked: !!config.clickThrough,
      click: (item) => saveConfig({ clickThrough: !!item.checked }),
    },
    { type: "separator" },
    { label: "设置", click: () => openSettingsWindow() },
    { label: "隐藏桌宠", click: () => win.hide() },
    { label: "退出", click: () => app.quit() },
  ]).popup({ window: win });
}

function toggleWindow() {
  if (!win) return;
  if (win.isVisible()) {
    win.hide();
  } else {
    win.showInactive();
    win.setAlwaysOnTop(true, "screen-saver");
    // 从托盘重新显示时，恢复当前的穿透/交互状态。
    applyClickThrough();
  }
}

function openSettingsWindow() {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show();
    settingsWin.focus();
    return;
  }
  settingsWin = new BrowserWindow({
    width: 480,
    height: 820,
    minWidth: 380,
    minHeight: 520,
    show: false,
    parent: win && !win.isDestroyed() ? win : undefined,
    modal: false,
    center: true,
    backgroundColor: "#171120",
    autoHideMenuBar: true,
    title: "桌宠设置",
    webPreferences: {
      preload: path.join(ROOT, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  settingsWin.setMenuBarVisibility(false);
  if (staticPort) {
    settingsWin.loadURL(
      `http://127.0.0.1:${staticPort}/renderer/settings.html`,
    );
  } else {
    settingsWin.loadFile(path.join(ROOT, "renderer", "settings.html"));
  }
  settingsWin.once("ready-to-show", () => {
    settingsWin.center();
    settingsWin.show();
    settingsWin.focus();
  });
  settingsWin.on("closed", () => {
    settingsWin = null;
  });
}

function checkAsrHealth(port) {
  return new Promise((resolve) => {
    const request = http.get(
      { host: "127.0.0.1", port, path: "/health", timeout: 1200 },
      (response) => {
        response.resume();
        resolve(response.statusCode === 200);
      },
    );
    request.on("timeout", () => {
      request.destroy();
      resolve(false);
    });
    request.on("error", () => resolve(false));
  });
}

async function startAsrService() {
  if (config.asrAutoStart !== true || asrProcess) return;
  const script = String(config.asrServerScript || "").trim();
  const python = String(config.asrPython || "").trim();
  const modelDir = String(config.asrModelDir || "").trim();
  const port = Math.max(1, Number(config.asrPort) || 9898);
  if (!script || !python || !modelDir) {
    runtimeLog("warn", "ASR auto-start skipped: incomplete config");
    return;
  }
  if (await checkAsrHealth(port)) {
    runtimeLog("info", `ASR already running on ${port}`);
    return;
  }
  const args = [
    script,
    "--model-dir",
    modelDir,
    "--port",
    String(port),
    "--threads",
    String(Math.max(1, Number(config.asrThreads) || 12)),
  ];
  const ffmpeg = String(config.asrFfmpeg || "").trim();
  if (ffmpeg) args.push("--ffmpeg", ffmpeg);
  try {
    const logPath = path.join(LOG_DIR, "asr.log");
    const fd = fs.openSync(logPath, "a");
    asrProcess = spawn(python, args, {
      cwd: path.dirname(script),
      windowsHide: true,
      stdio: ["ignore", fd, fd],
    });
    fs.closeSync(fd);
    asrProcess.unref();
    asrProcess.once("exit", (code) => {
      runtimeLog("info", `ASR process exited code=${code}`);
      asrProcess = null;
    });
    asrProcess.once("error", (error) => {
      runtimeLog("error", `ASR spawn failed: ${error.message || error}`);
      asrProcess = null;
    });
    runtimeLog("info", `ASR started on ${port}`);
  } catch (error) {
    runtimeLog("error", `ASR start failed: ${error.message || error}`);
  }
}

function stopAsrService() {
  if (!asrProcess) return;
  const pid = asrProcess.pid;
  asrProcess = null;
  if (!pid) return;
  try {
    if (process.platform === "win32") {
      // python 可能再拉起子进程，用 taskkill /T 结束整棵树
      spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } else {
      process.kill(pid, "SIGTERM");
    }
    runtimeLog("info", `ASR process stopped pid=${pid}`);
  } catch (error) {
    runtimeLog("warn", `ASR stop failed: ${error.message || error}`);
  }
}

function createWindow() {
  const { width, height } = windowSize();
  win = new BrowserWindow({
    width,
    height,
    show: false,
    transparent: true,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    hasShadow: false,
    focusable: true,
    icon: path.join(ROOT, "renderer", "assets", "seele-tray.ico"),
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(ROOT, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  win.setMenuBarVisibility(false);
  win.setSkipTaskbar(false);
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  if (config.clickThrough) {
    win.setIgnoreMouseEvents(true);
  } else {
    win.setIgnoreMouseEvents(false);
  }
  placeWindow();
  win.on("move", scheduleWindowPositionSave);
  win.on("moved", flushWindowPosition);
  win.on("close", flushWindowPosition);
  win.on("hide", stopWalkWindow);
  if (staticPort) {
    win.loadURL(`http://127.0.0.1:${staticPort}/renderer/index.html`);
  } else {
    win.loadFile(path.join(ROOT, "renderer", "index.html"));
  }

  win.once("ready-to-show", () => {
    win.showInactive();
    win.setSkipTaskbar(false);
    win.setAlwaysOnTop(true, "screen-saver");
  });

  win.on("closed", () => {
    stopWalkWindow();
    win = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });

  win.webContents.on("render-process-gone", (_event, details) => {
    stopWalkWindow();
    console.error("renderer gone:", details);
  });

  win.webContents.on(
    "console-message",
    (_event, level, message, line, sourceId) => {
      const label =
        level >= 3 ? "renderer-error" : level === 2 ? "renderer-warn" : "renderer";
      runtimeLog(label, `${message} (${sourceId}:${line})`);
    },
  );
  win.webContents.on(
    "did-fail-load",
    (_event, code, description, url, isMainFrame) => {
      runtimeLog(
        "error",
        `did-fail-load code=${code} ${description} url=${url} main=${isMainFrame}`,
      );
    },
  );
  win.on("unresponsive", () => {
    runtimeLog("warn", "window unresponsive");
  });
}

async function captureScreen() {
  const display = screen.getPrimaryDisplay();
  const scale = display.scaleFactor || 1;
  const targetWidth = Math.min(1280, Math.round(display.size.width * scale));
  const targetHeight = Math.round(
    (targetWidth * display.size.height) / Math.max(1, display.size.width),
  );

  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: targetWidth, height: targetHeight },
    fetchWindowIcons: false,
  });
  if (!sources.length) throw new Error("没有找到可截取的屏幕");

  const source =
    sources.find((item) => String(item.display_id) === String(display.id)) || sources[0];
  if (!source.thumbnail || source.thumbnail.isEmpty()) {
    throw new Error("截屏失败，系统没有返回画面");
  }

  const jpeg = source.thumbnail.toJPEG(78);
  return {
    dataUrl: `data:image/jpeg;base64,${jpeg.toString("base64")}`,
    width: source.thumbnail.getSize().width,
    height: source.thumbnail.getSize().height,
    name: source.name,
  };
}

function registerShortcuts() {
  const bind = (accelerator, handler) => {
    try {
      if (!globalShortcut.register(accelerator, handler)) {
        console.warn("shortcut busy:", accelerator);
      }
    } catch (error) {
      console.warn("shortcut failed:", accelerator, error);
    }
  };

  bind("CommandOrControl+Shift+S", () => sendCommand("look-screen"));
  bind("CommandOrControl+Shift+H", toggleWindow);
  bind("CommandOrControl+Shift+O", () => sendCommand("open-chat"));
  // 主进程级退出键：即使渲染进程卡死也能退出。
  bind("CommandOrControl+Alt+Q", () => app.quit());
  bind("CommandOrControl+Shift+P", toggleClickThrough);
}

function setupUserTasks() {
  if (process.platform !== "win32") return;
  const appArg = app.isPackaged ? "" : `"${ROOT}"`;
  const baseArgs =
    `--no-sandbox --user-data-dir="${path.join(DATA_ROOT, "electron")}" ` + appArg;
  const iconPath = fs.existsSync(
    path.join(ROOT, "renderer", "assets", "seele-tray.ico"),
  )
    ? path.join(ROOT, "renderer", "assets", "seele-tray.ico")
    : process.execPath;
  try {
    app.setUserTasks([
      {
        program: process.execPath,
        arguments: `${baseArgs} --seele-toggle-click-through`,
        title: "切换鼠标穿透",
        description: "开启/关闭后窗口完全不响应鼠标",
        iconPath,
        iconIndex: 0,
      },
      {
        program: process.execPath,
        arguments: `${baseArgs} --seele-open-settings`,
        title: "打开桌宠设置",
        description: "打开连接和外观设置",
        iconPath,
        iconIndex: 0,
      },
      {
        program: process.execPath,
        arguments: `${baseArgs} --seele-toggle-visible`,
        title: "显示 / 隐藏桌宠",
        description: "切换桌宠窗口可见状态",
        iconPath,
        iconIndex: 0,
      },
    ]);
    trayLog("user tasks set");
  } catch (error) {
    trayLog("user tasks failed", error.stack || String(error));
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, commandLine) => {
    const args = Array.isArray(commandLine) ? commandLine : [];
    if (args.includes("--seele-toggle-click-through")) {
      toggleClickThrough();
      return;
    }
    if (args.includes("--seele-open-settings")) {
      ensureWindowVisible();
      openSettingsWindow();
      return;
    }
    if (args.includes("--seele-toggle-visible")) {
      toggleWindow();
      return;
    }
    if (!win) return;
    win.showInactive();
    win.setAlwaysOnTop(true, "screen-saver");
    applyClickThrough();
    sendCommand("open-chat");
  });

  app.whenReady().then(async () => {
    try {
      session.defaultSession.setPermissionRequestHandler(
        (_webContents, permission, callback) => {
          callback(permission === "media" || permission === "display-capture");
        },
      );
    } catch (error) {
      console.warn("permission handler failed:", error);
    }
    try {
      await startStaticServer();
    } catch (error) {
      console.error("static server failed:", error);
    }
    startAsrService().catch((error) => {
      runtimeLog("error", `ASR auto-start failed: ${error.message || error}`);
    });
    createWindow();
    buildTray();
    setupUserTasks();
    // 如果应用是关闭状态，从任务栏跳转列表启动时也执行对应动作。
    if (process.argv.includes("--seele-toggle-click-through")) {
      setTimeout(toggleClickThrough, 1200);
    } else if (process.argv.includes("--seele-open-settings")) {
      setTimeout(() => openSettingsWindow(), 1500);
    } else if (process.argv.includes("--seele-toggle-visible")) {
      setTimeout(toggleWindow, 1200);
    }
    registerShortcuts();
    startScreenFeed();
    startGlobalMouseTracking();

    ipcMain.handle("pet:get-config", () => config);
    ipcMain.handle("pet:preview-config", (event, patch) => {
      if (!win || win.isDestroyed()) return null;
      const preview = { ...config, ...(patch || {}), _preview: true };
      win.webContents.send("pet:config-changed", preview);
      return preview;
    });
    ipcMain.handle("pet:save-config", (event, patch) => {
      const saved = saveConfig(patch);
      // 独立设置窗口保存后，通知桌宠渲染进程应用新配置。
      // 以“发送方不是桌宠自己”为准，避免 settingsWin 引用失效时漏广播。
      if (win && !win.isDestroyed() && event.sender !== win.webContents) {
        win.webContents.send("pet:config-changed", saved);
      }
      return saved;
    });
    ipcMain.handle("pet:open-settings-window", () => {
      openSettingsWindow();
      return true;
    });
    ipcMain.handle("pet:close-settings-window", () => {
      if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close();
      return true;
    });
    ipcMain.handle("pet:get-status", () => petStatus);
    ipcMain.on("pet:get-window-bounds-sync", (event) => {
      event.returnValue =
        win && !win.isDestroyed() ? win.getBounds() : null;
    });
    ipcMain.on("pet:status", (_event, data) => {
      if (data && typeof data === "object") {
        petStatus = { ...petStatus, ...data };
        if (
          Object.prototype.hasOwnProperty.call(data, "connected") &&
          data.connected !== lastLoggedConnection
        ) {
          lastLoggedConnection = data.connected;
          runtimeLog(
            "info",
            `AstrBot connected=${data.connected === true}`,
          );
        }
        if (settingsWin && !settingsWin.isDestroyed()) {
          settingsWin.webContents.send("pet:status-changed", petStatus);
        }
      }
    });
    ipcMain.handle("pet:capture-screen", () => captureScreen());
    ipcMain.handle("pet:get-screen-source", async () => {
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1, height: 1 },
        fetchWindowIcons: false,
      });
      if (!sources.length) throw new Error("没有找到可录制的屏幕");
      const display = screen.getPrimaryDisplay();
      const source =
        sources.find((item) => String(item.display_id) === String(display.id)) ||
        sources[0];
      return { id: source.id, name: source.name };
    });
    ipcMain.handle("pet:save-screen-recording", (_event, payload) => {
      const encoded = String(payload?.data || "");
      if (!encoded) throw new Error("录屏内容为空");
      const configuredInbox = String(payload?.inbox || "").trim();
      const dir =
        payload?.proactive && configuredInbox
          ? path.resolve(configuredInbox)
          : screenshotsDir();
      fs.mkdirSync(dir, { recursive: true });
      const prefix = payload?.proactive ? "proactive_record" : "screen_record";
      // Write through a temporary file so inbox readers never see a partial clip.
      const finalName = `${prefix}_${Date.now()}.webm`;
      const finalPath = path.join(dir, finalName);
      const tempPath = `${finalPath}.part`;
      fs.writeFileSync(tempPath, Buffer.from(encoded, "base64"));
      fs.renameSync(tempPath, finalPath);
      return finalPath;
    });

    ipcMain.handle("pet:cleanup-proactive-recordings", (_event, limit) => {
      const dir = screenshotsDir();
      let keep = Math.max(1, Math.min(100, Number(limit) || 5));
      try {
        const files = fs
          .readdirSync(dir)
          .filter((name) => /^proactive_record_\d+\.webm$/i.test(name))
          .map((name) => {
            const full = path.join(dir, name);
            const stat = fs.statSync(full);
            return { full, mtime: stat.mtimeMs };
          })
          .sort((a, b) => b.mtime - a.mtime);
        for (const item of files.slice(keep)) {
          try {
            fs.unlinkSync(item.full);
          } catch {
            /* ignore */
          }
        }
      } catch {
        /* ignore */
      }
    });
    ipcMain.handle("pet:resize-window", (_event, size) => {
      if (!win || win.isDestroyed()) return null;
      const oldBounds = win.getBounds();
      const anchorBottom = !!size?.anchorBottom;
      const anchorCenter = !!size?.anchorCenter;
      const display = screen.getDisplayMatching(oldBounds);
      const maxWidth = Math.max(280, display.workArea.width - 16);
      const maxHeight = Math.max(280, display.workArea.height - 16);
      const width = Math.max(
        280,
        Math.min(1000, maxWidth, Number(size?.width) || 410),
      );
      const height = Math.max(
        280,
        Math.min(1100, maxHeight, Number(size?.height) || 550),
      );
      // Windows 上 resizable:false 的窗口在部分 Electron 版本里
      // 会忽略程序化 setSize；临时允许调整，设置完再锁回去。
      const wasResizable = win.isResizable();
      if (!wasResizable) win.setResizable(true);
      win.setSize(width, height, false);
      let actualSize = win.getSize();
      if (actualSize[0] !== width || actualSize[1] !== height) {
        // 个别 Windows/Electron 组合会忽略 setSize，再用 setBounds 兜底。
        win.setBounds({ ...oldBounds, width, height }, false);
        actualSize = win.getSize();
      }
      if (!wasResizable) win.setResizable(false);
      const [actualWidth, actualHeight] = actualSize;
      config = {
        ...config,
        window: { ...(config.window || {}), width: actualWidth, height: actualHeight },
      };
      writeConfig();

      if (anchorCenter) {
        // 以旧窗口中心为锚点，保持桌宠在桌面上的绝对中心不跳。
        const area = screen.getDisplayMatching(oldBounds).workArea;
        const nextX = Math.max(
          area.x,
          Math.min(
            area.x + area.width - actualWidth,
            Math.round(oldBounds.x + (oldBounds.width - actualWidth) / 2),
          ),
        );
        const nextY = Math.max(
          area.y,
          Math.min(
            area.y + area.height - actualHeight,
            Math.round(oldBounds.y + (oldBounds.height - actualHeight) / 2),
          ),
        );
        win.setPosition(nextX, nextY, false);
        config = {
          ...config,
          window: {
            ...(config.window || {}),
            width: actualWidth,
            height: actualHeight,
            x: nextX,
            y: nextY,
          },
        };
        writeConfig();
      } else if (anchorBottom) {
        // 聊天框打开时窗口向上长，底边保持不动，模型不会被消息框盖住。
        const displayAfter = screen.getDisplayMatching({
          x: oldBounds.x,
          y: oldBounds.y + oldBounds.height - actualHeight,
          width: actualWidth,
          height: actualHeight,
        });
        const area = displayAfter.workArea;
        const nextX = Math.max(
          area.x,
          Math.min(area.x + area.width - actualWidth, oldBounds.x),
        );
        const nextY = Math.max(
          area.y,
          Math.min(
            area.y + area.height - actualHeight,
            oldBounds.y + oldBounds.height - actualHeight,
          ),
        );
        win.setPosition(Math.round(nextX), Math.round(nextY), false);
        config = {
          ...config,
          window: { ...(config.window || {}), x: nextX, y: nextY },
        };
        writeConfig();
      } else {
        // 保持当前左上角位置，只做最小可见范围修正；不要再走
        // placeWindow() 的“无有效位置就回退到屏幕角落”逻辑。
        const area = screen.getDisplayMatching(oldBounds).workArea;
        const nextX = Math.max(
          area.x,
          Math.min(area.x + area.width - actualWidth, oldBounds.x),
        );
        const nextY = Math.max(
          area.y,
          Math.min(area.y + area.height - actualHeight, oldBounds.y),
        );
        win.setPosition(Math.round(nextX), Math.round(nextY), false);
        config = {
          ...config,
          window: {
            ...(config.window || {}),
            width: actualWidth,
            height: actualHeight,
            x: nextX,
            y: nextY,
          },
        };
        writeConfig();
      }
      return { width: actualWidth, height: actualHeight };
    });
    ipcMain.handle("pet:show-context-menu", () => showContextMenu());
    ipcMain.handle("pet:open-external", (_event, url) => {
      if (typeof url === "string" && url.startsWith("https://")) {
        return shell.openExternal(url);
      }
      return false;
    });

    ipcMain.on("pet:set-screen-companion", (_event, available) => {
      screenCompanionAvailable = !!available;
      startScreenFeed();
    });

    ipcMain.on("pet:set-ignore-mouse", (_event, ignore) => {
      if (!win || win.isDestroyed()) return;
      if (config.clickThrough) {
        win.setIgnoreMouseEvents(true);
        return;
      }
      win.setIgnoreMouseEvents(!!ignore);
    });

    ipcMain.on("pet:move-window", (_event, delta) => {
      if (!win || win.isDestroyed() || !delta) return;
      const [x, y] = win.getPosition();
      win.setPosition(
        Math.round(x + (Number(delta.dx) || 0)),
        Math.round(y + (Number(delta.dy) || 0)),
        false,
      );
    });

    ipcMain.on("pet:move-window-clamped", (_event, delta) => {
      if (!win || win.isDestroyed() || !delta) return;
      const [x, y] = win.getPosition();
      const [width, height] = win.getSize();
      const display = screen.getDisplayMatching({
        x,
        y,
        width,
        height,
      });
      const area = display.workArea;
      const nextX = Math.max(
        area.x,
        Math.min(area.x + area.width - width, x + (Number(delta.dx) || 0)),
      );
      const nextY = Math.max(
        area.y,
        Math.min(area.y + area.height - height, y + (Number(delta.dy) || 0)),
      );
      win.setPosition(Math.round(nextX), Math.round(nextY), false);
    });

    ipcMain.on("pet:start-walk", (_event, direction) => {
      startWalkWindow(direction);
    });

    ipcMain.on("pet:stop-walk", () => {
      stopWalkWindow();
    });

    ipcMain.on("pet:hide-window", () => {
      if (win && !win.isDestroyed()) win.hide();
    });

    ipcMain.on("pet:quit", () => {
      quitting = true;
      app.quit();
    });
  });

  app.on("before-quit", () => {
    quitting = true;
    stopAsrService();
    stopWalkWindow();
    flushWindowPosition();
    if (screenFeedTimer) {
      clearInterval(screenFeedTimer);
      screenFeedTimer = null;
    }
    stopGlobalMouseTracking();
    globalShortcut.unregisterAll();
    if (staticServer) {
      try {
        staticServer.close();
      } catch {
        /* ignore */
      }
      staticServer = null;
    }
  });

  app.on("window-all-closed", () => {
    app.quit();
  });

  app.on("activate", () => {
    if (!win) createWindow();
    else {
      win.showInactive();
      applyClickThrough();
    }
  });
}
