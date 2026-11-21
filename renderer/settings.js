(() => {
  "use strict";

  const pet = window.pet;
  const $ = (id) => document.getElementById(id);
  let cfg = {};
  let status = { connected: false, variant: 1, audioCaps: {} };
  let settingsDrag = null;
  let toastTimer = null;

  const clampScale = (value) =>
    Math.max(0.4, Math.min(0.6, Number(value) || 0.6));

  function showToast(text, duration = 1800) {
    const toast = $("settings-toast");
    toast.textContent = text;
    toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.add("hidden"), duration);
  }

  function setSliderOutput(id, value) {
    const output = $(id);
    if (output) output.value = String(value);
  }

  function updateCaps() {
    const caps = status.audioCaps || {};
    const tts = $("cfg-use-tts");
    const svc = $("cfg-use-svc");
    tts.disabled = !caps.tts;
    svc.disabled = !caps.svc;
    tts.checked = caps.tts ? cfg.useTts !== false : false;
    svc.checked = caps.svc ? cfg.useSvc === true : false;
    $("tts-state").textContent = caps.tts
      ? `已检测${caps.ttsName ? ` · ${caps.ttsName}` : ""}`
      : caps.ttsHint || (status.connected ? "未检测" : "等待连接");
    $("svc-state").textContent = caps.svc
      ? `已检测${caps.svcName ? ` · ${caps.svcName}` : ""}`
      : status.connected
        ? "未检测"
        : "等待连接";
    $("tts-state").classList.toggle("available", !!caps.tts);
    $("svc-state").classList.toggle("available", !!caps.svc);
  }

  function applyStatus(next) {
    if (!next) return;
    status = { ...status, ...next };
    $("status-text").textContent = status.connected ? "已连接" : "已断开";
    $("dot").className = status.connected ? "online" : "offline";
    $("variant-label").textContent = `形态 ${Number(status.variant) || 1}`;
    $("cfg-connect-state").textContent = status.connected
      ? "已连接"
      : "已断开";
    updateCaps();
  }

  function estimatePetHeight(scale) {
    const target = 560 * scale;
    const baseHeight = Math.max(240, target + 24);
    const chatHeight = Math.max(160, Math.min(420, Math.round(target * 0.78)));
    const bubbleHeight = Math.max(
      120,
      Math.min(280, Math.round(target * 0.5)),
    );
    const messageHeight = Math.max(chatHeight, bubbleHeight);
    const windowHeight = Math.min(1100, baseHeight + messageHeight);
    const availableHeight = windowHeight - 24 - messageHeight;
    return Math.max(120, Math.round(availableHeight * 0.86));
  }

  function updateSizePreview() {
    const scale = clampScale($("cfg-pet-scale").value);
    const height = estimatePetHeight(scale);
    $("pet-size-preview").style.height = `${height}px`;
    $("pet-size-preview-label").textContent = `保存后约 ${height}px 高`;
  }

  function fillForm() {
    $("cfg-connect").checked = cfg.autoConnect !== false;
    $("cfg-url").value = cfg.serverUrl || "";
    $("cfg-token").value = cfg.token || "";
    $("cfg-client").value = cfg.clientId || "seele-pc";
    $("cfg-user").value = cfg.userName || "主人";
    $("cfg-screen-feed").checked = cfg.screenFeed === true;
    $("cfg-screen-interval").value = String(
      Math.max(1, Math.min(60, Math.round((Number(cfg.screenFeedInterval) || 300) / 60))),
    );
    $("cfg-proactive-record").checked = cfg.proactiveRecord === true;
    $("cfg-record-interval").value = String(
      Math.max(1, Math.min(60, Math.round((Number(cfg.recordIntervalSec) || 300) / 60))),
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
    $("cfg-asr-autostart").checked = cfg.asrAutoStart === true;
    $("cfg-asr-script").value = cfg.asrServerScript || "";
    $("cfg-asr-python").value = cfg.asrPython || "";
    $("cfg-asr-model").value = cfg.asrModelDir || "";
    $("cfg-asr-ffmpeg").value = cfg.asrFfmpeg || "";
    $("cfg-asr-port").value = String(cfg.asrPort || 9898);
    $("cfg-asr-threads").value = String(cfg.asrThreads || 12);
    $("cfg-click-through").checked = cfg.clickThrough === true;
    $("cfg-gaze-follow").checked = cfg.gazeFollow !== false;
    $("cfg-birthday").value = cfg.birthday || "";
    $("cfg-animation-speed").value = String(cfg.animationSpeed ?? 0.5);
    setSliderOutput("cfg-animation-value", cfg.animationSpeed ?? 0.5);
    $("cfg-gaze-strength").value = String(cfg.gazeStrength ?? 1.2);
    setSliderOutput("cfg-gaze-value", cfg.gazeStrength ?? 1.2);
    $("cfg-pet-scale").value = String(clampScale(cfg.petScale ?? 0.6));
    setSliderOutput("cfg-pet-scale-value", clampScale(cfg.petScale ?? 0.6));
    updateSizePreview();
    $("cfg-idle-min").value = String(cfg.randomActionMinSec ?? 40);
    $("cfg-idle-max").value = String(cfg.randomActionMaxSec ?? 80);
    $("cfg-volume").value = String(cfg.volume ?? 0.9);
    updateCaps();
  }

  async function save() {
    const nextScale = clampScale($("cfg-pet-scale").value);
    const idleMin = Math.max(5, Number($("cfg-idle-min").value) || 40);
    const idleMax = Math.max(idleMin, Number($("cfg-idle-max").value) || 80);
    const caps = status.audioCaps || {};
    const patch = {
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
      asrAutoStart: $("cfg-asr-autostart").checked,
      asrServerScript: $("cfg-asr-script").value.trim(),
      asrPython: $("cfg-asr-python").value.trim(),
      asrModelDir: $("cfg-asr-model").value.trim(),
      asrFfmpeg: $("cfg-asr-ffmpeg").value.trim(),
      asrPort: Math.max(1, Math.min(65535, Number($("cfg-asr-port").value) || 9898)),
      asrThreads: Math.max(1, Math.min(64, Number($("cfg-asr-threads").value) || 12)),
      weatherVoiceBoost: Math.max(
        1,
        Math.min(5, Number(cfg.weatherVoiceBoost) || 2),
      ),
      clickThrough: $("cfg-click-through").checked,
      gazeFollow: $("cfg-gaze-follow").checked,
      birthday: $("cfg-birthday").value.trim(),
      animationSpeed: Number($("cfg-animation-speed").value) || 0.5,
      gazeStrength: Number($("cfg-gaze-strength").value) || 1.2,
      petScale: nextScale,
      randomActionMinSec: idleMin,
      randomActionMaxSec: idleMax,
      volume: Number($("cfg-volume").value) || 0.9,
      useTts: caps.tts ? $("cfg-use-tts").checked : cfg.useTts !== false,
      useSvc: caps.svc ? $("cfg-use-svc").checked : cfg.useSvc === true,
    };
    $("cfg-save").disabled = true;
    try {
      cfg = await pet.saveConfig(patch);
      fillForm();
      showToast("设置已保存并应用");
    } catch (error) {
      showToast(`保存失败：${error.message || error}`, 3200);
    } finally {
      $("cfg-save").disabled = false;
    }
  }

  function bind() {
    $("cfg-save").addEventListener("click", save);
    $("cfg-close").addEventListener("click", () => pet.closeSettings());
    $("cfg-quit").addEventListener("click", () => pet.quit());

    $("cfg-animation-speed").addEventListener("input", () => {
      setSliderOutput("cfg-animation-value", $("cfg-animation-speed").value);
    });
    $("cfg-gaze-strength").addEventListener("input", () => {
      setSliderOutput("cfg-gaze-value", $("cfg-gaze-strength").value);
    });
    $("cfg-pet-scale").addEventListener("input", () => {
      setSliderOutput("cfg-pet-scale-value", $("cfg-pet-scale").value);
      // 只更新设置窗口内的预览图，不改变真实桌宠；保存时才提交尺寸。
      updateSizePreview();
    });

    const handle = $("settings-drag");
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      settingsDrag = { x: event.screenX, y: event.screenY };
      handle.setPointerCapture?.(event.pointerId);
    });
    document.addEventListener("pointermove", (event) => {
      if (!settingsDrag) return;
      const dx = event.screenX - settingsDrag.x;
      const dy = event.screenY - settingsDrag.y;
      if (Math.abs(dx) + Math.abs(dy) < 1) return;
      pet.moveWindow(dx, dy);
      settingsDrag = { x: event.screenX, y: event.screenY };
    });
    document.addEventListener("pointerup", () => {
      settingsDrag = null;
    });
    document.addEventListener("pointercancel", () => {
      settingsDrag = null;
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        pet.closeSettings();
      }
    });
    pet.onStatus(applyStatus);
  }

  (async () => {
    bind();
    try {
      cfg = await pet.getConfig();
      status = await pet.getStatus();
      fillForm();
      applyStatus(status);
    } catch (error) {
      showToast(`读取设置失败：${error.message || error}`, 4000);
    }
  })();
})();

