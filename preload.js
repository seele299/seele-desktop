const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pet", {
  getConfig: () => ipcRenderer.invoke("pet:get-config"),
  previewConfig: (patch) => ipcRenderer.invoke("pet:preview-config", patch),
  saveConfig: (patch) => ipcRenderer.invoke("pet:save-config", patch),
  openSettings: () => ipcRenderer.invoke("pet:open-settings-window"),
  closeSettings: () => ipcRenderer.invoke("pet:close-settings-window"),
  getStatus: () => ipcRenderer.invoke("pet:get-status"),
  getWindowBounds: () => ipcRenderer.sendSync("pet:get-window-bounds-sync"),
  reportStatus: (data) => ipcRenderer.send("pet:status", data),
  captureScreen: () => ipcRenderer.invoke("pet:capture-screen"),
  setScreenCompanion: (available) =>
    ipcRenderer.send("pet:set-screen-companion", Boolean(available)),
  getScreenSource: () => ipcRenderer.invoke("pet:get-screen-source"),
  saveScreenRecording: (data, proactive = false, inbox = "") =>
    ipcRenderer.invoke("pet:save-screen-recording", {
      data,
      proactive,
      inbox,
    }),
  cleanupProactiveRecordings: (limit) =>
    ipcRenderer.invoke("pet:cleanup-proactive-recordings", limit),
  resizeWindow: (size) => ipcRenderer.invoke("pet:resize-window", size),
  showContextMenu: () => ipcRenderer.invoke("pet:show-context-menu"),
  openExternal: (url) => ipcRenderer.invoke("pet:open-external", url),
  setIgnoreMouse: (ignore) =>
    ipcRenderer.send("pet:set-ignore-mouse", Boolean(ignore)),
  moveWindow: (dx, dy) =>
    ipcRenderer.send("pet:move-window", { dx: Number(dx) || 0, dy: Number(dy) || 0 }),
  moveWindowClamped: (dx, dy) =>
    ipcRenderer.send("pet:move-window-clamped", {
      dx: Number(dx) || 0,
      dy: Number(dy) || 0,
    }),
  startWalk: (direction) =>
    ipcRenderer.send("pet:start-walk", Number(direction) || 0),
  stopWalk: () => ipcRenderer.send("pet:stop-walk"),
  hideWindow: () => ipcRenderer.send("pet:hide-window"),
  quit: () => ipcRenderer.send("pet:quit"),
  onGlobalMouse: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("pet:global-mouse", listener);
    return () => ipcRenderer.removeListener("pet:global-mouse", listener);
  },
  onCommand: (callback) => {
    const listener = (_event, command) => callback(command);
    ipcRenderer.on("pet:command", listener);
    return () => ipcRenderer.removeListener("pet:command", listener);
  },
  onConfigChanged: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("pet:config-changed", listener);
    return () => ipcRenderer.removeListener("pet:config-changed", listener);
  },
  onStatus: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("pet:status-changed", listener);
    return () => ipcRenderer.removeListener("pet:status-changed", listener);
  },
});
