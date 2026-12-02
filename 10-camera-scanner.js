// Resource reusable untuk mencegah alokasi canvas & sampah memori (GC pause) di main thread
let sharpnessEvalCanvas = null;
let sharpnessEvalCtx = null;
let sharpnessLumBuffer = null;
let lastFocusGateEvalAt = 0;
let lastFocusGateEvalResult = false;
let liveCropCanvas = null;
let liveCropCtx = null;

// State internal zoom hardware/digital & sinkronisasi constraint kamera
let isHardwareZoomSupported = false;
let isDigitalZoomActive = false;
let isContinuousFocusSupported = false;
let activeDigitalZoomScale = 1;
let zoomApplySequence = 0;
let lastZoomChangeAt = 0;

function getActiveCameraVideoTrack() {
  try {
    const videoEl = document.querySelector("#reader video");
    const stream = videoEl && videoEl.srcObject ? videoEl.srcObject : null;
    if (stream && typeof stream.getVideoTracks === "function") {
      const tracks = stream.getVideoTracks();
      if (tracks && tracks.length > 0) {
        return tracks[0];
      }
    }
  } catch (err) {}
  return null;
}

function getTrackCapabilitiesSafe() {
  try {
    if (html5QrCode && typeof html5QrCode.getRunningTrackCapabilities === "function") {
      const caps = html5QrCode.getRunningTrackCapabilities();
      if (caps) return caps;
    }
  } catch (err) {}

  try {
    const track = getActiveCameraVideoTrack();
    if (track && typeof track.getCapabilities === "function") {
      return track.getCapabilities();
    }
  } catch (err) {}
  return null;
}

async function applyVideoTrackConstraintSafe(constraintObj) {
  if (!isCameraRunning || !constraintObj || Object.keys(constraintObj).length === 0) {
    return false;
  }

  try {
    if (html5QrCode && typeof html5QrCode.applyVideoConstraints === "function") {
      await html5QrCode.applyVideoConstraints({
        advanced: [constraintObj]
      });
      return true;
    }
  } catch (err) {}

  try {
    const track = getActiveCameraVideoTrack();
    if (track && typeof track.applyConstraints === "function") {
      await track.applyConstraints({
        advanced: [constraintObj]
      });
      return true;
    }
  } catch (err) {}

  return false;
}

function applyDigitalZoomTransform(scaleVal) {
  const safeScale = Number.isFinite(scaleVal) ? Math.max(1, scaleVal) : 1;
  activeDigitalZoomScale = safeScale;
  const videoEl = document.querySelector("#reader video");
  if (!videoEl) return;

  if (safeScale > 1.001) {
    videoEl.style.transformOrigin = "center center";
    videoEl.style.transform = `scale(${safeScale.toFixed(3)})`;
  } else {
    videoEl.style.transform = "";
    videoEl.style.transformOrigin = "";
  }
}

function syncZoomUiControls() {
  if (zoomSlider) {
    zoomSlider.min = String(minZoomSupported);
    zoomSlider.max = String(maxZoomSupported);
    zoomSlider.value = String(currentZoom);
  }
  if (zoomValue) {
    zoomValue.textContent = `${Number(currentZoom).toFixed(1)}x`;
  }
  if (autoZoomBtn) {
    autoZoomBtn.classList.toggle("active", isAutoZoomEnabled);
  }
  updateAutoZoomBadge();
}

function bindZoomSliderEvents() {
  if (isZoomSliderBound || !zoomSlider) return;
  isZoomSliderBound = true;

  const onSliderUpdate = (e) => {
    const rawVal = parseFloat(e.target.value);
    if (!Number.isFinite(rawVal)) return;
    if (isAutoZoomEnabled) {
      stopAutoZoomCycle(true);
    }
    applyCameraZoomValue(rawVal);
  };

  zoomSlider.addEventListener("input", onSliderUpdate);
  zoomSlider.addEventListener("change", onSliderUpdate);
}

// Pengaturan Mode Scan (Full, Square, Bar)
function setScanMode(mode) {
  const validModes = ["full", "square", "bar"];
  if (!validModes.includes(mode)) return;
  currentScanMode = mode;
  resetCandidateScan();

  if (typeof triggerHapticFeedback === "function") {
    triggerHapticFeedback("light");
  }

  if (scannerViewport) {
    scannerViewport.classList.remove("mode-full", "mode-square", "mode-bar");
    scannerViewport.classList.add(`mode-${mode}`);
  }

  const tabs = document.querySelectorAll(".mode-tab");
  tabs.forEach((tab) => {
    tab.classList.toggle("active", tab.getAttribute("data-mode") === mode);
  });

  if (scanInstruction) {
    scanInstruction.textContent = "";
  }

  triggerAutoFocus(true);
}

function toggleZoomPanel() {
  if (!zoomBox || !zoomToggleBtn) return;
  if (typeof triggerHapticFeedback === "function") {
    triggerHapticFeedback("light");
  }
  bindZoomSliderEvents();
  const isOpen = zoomBox.classList.toggle("open");
  zoomToggleBtn.classList.toggle("active", isOpen);
  if (isOpen) {
    syncZoomUiControls();
  }
}

function toggleKeyboardPanel() {
  if (!manualPanel || !keyboardToggleBtn) return;
  if (typeof triggerHapticFeedback === "function") {
    triggerHapticFeedback("light");
  }
  const isOpen = manualPanel.classList.toggle("open");
  keyboardToggleBtn.classList.toggle("active", isOpen);
  if (isOpen && scannerInput) {
    scannerInput.focus();
  }
}

function resetCandidateScan() {
  scanCandidateHistory.clear();
}

function resetFocusLockState() {
  isCameraFocusedReady = false;
  focusStableFramesCount = 0;
  lastFocusGateEvalAt = 0;
  lastFocusGateEvalResult = false;
  if (cameraFocusRing) {
    cameraFocusRing.classList.remove("active", "locked");
  }
}

function showFocusRingVisual(locked = false, clientX = null, clientY = null) {
  if (!cameraFocusRing || !scannerViewport) return;

  if (typeof clientX === "number" && typeof clientY === "number") {
    const rect = scannerViewport.getBoundingClientRect();
    const x = Math.max(44, Math.min(rect.width - 44, clientX - rect.left));
    const y = Math.max(44, Math.min(rect.height - 44, clientY - rect.top));
    cameraFocusRing.style.left = `${x}px`;
    cameraFocusRing.style.top = `${y}px`;
  } else {
    cameraFocusRing.style.left = "50%";
    cameraFocusRing.style.top = "50%";
  }

  cameraFocusRing.classList.remove("locked");
  cameraFocusRing.classList.add("active");

  if (focusRingTimer) {
    clearTimeout(focusRingTimer);
  }
  focusRingTimer = setTimeout(() => {
    if (!cameraFocusRing) return;
    if (locked) {
      cameraFocusRing.classList.add("locked");
      setTimeout(() => {
        if (cameraFocusRing) {
          cameraFocusRing.classList.remove("active", "locked");
        }
      }, 280);
    } else {
      cameraFocusRing.classList.remove("active", "locked");
    }
  }, 520);
}

// Mengukur ketajaman gambar frame video (reuse canvas & Uint8Array agar bebas GC lag)
function measureVideoFrameSharpness() {
  const videoEl = document.querySelector("#reader video");
  if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
    return 0;
  }

  try {
    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    const sw = 200;
    const sh = Math.max(112, Math.round((vh / vw) * sw));

    if (!sharpnessEvalCanvas) {
      sharpnessEvalCanvas = document.createElement("canvas");
      sharpnessEvalCtx = sharpnessEvalCanvas.getContext("2d", { willReadFrequently: true });
    }
    if (!sharpnessEvalCtx) return 0;

    if (sharpnessEvalCanvas.width !== sw || sharpnessEvalCanvas.height !== sh) {
      sharpnessEvalCanvas.width = sw;
      sharpnessEvalCanvas.height = sh;
    }

    sharpnessEvalCtx.drawImage(videoEl, 0, 0, sw, sh);
    const data = sharpnessEvalCtx.getImageData(0, 0, sw, sh).data;
    const pixelCount = sw * sh;
    if (!sharpnessLumBuffer || sharpnessLumBuffer.length !== pixelCount) {
      sharpnessLumBuffer = new Uint8Array(pixelCount);
    }
    const lum = sharpnessLumBuffer;
    for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
      lum[p] = (77 * data[i] + 150 * data[i + 1] + 29 * data[i + 2]) >> 8;
    }

    let sum = 0;
    let sqSum = 0;
    let n = 0;
    for (let y = 2; y < sh - 2; y += 2) {
      const row = y * sw;
      for (let x = 2; x < sw - 2; x += 2) {
        const lap =
          lum[row - sw + x] +
          lum[row + sw + x] +
          lum[row + x - 1] +
          lum[row + x + 1] -
          4 * lum[row + x];
        sum += lap;
        sqSum += lap * lap;
        n += 1;
      }
    }
    if (n === 0) return 0;
    const mean = sum / n;
    return Math.max(0, sqSum / n - mean * mean);
  } catch (err) {
    return 0;
  }
}

function evaluateCameraFocusGate(forceFresh = false) {
  if (!isCameraRunning || isScanLocked || document.visibilityState !== "visible") {
    return false;
  }

  const now = Date.now();
  if (!forceFresh && lastFocusGateEvalAt > 0 && now - lastFocusGateEvalAt < 140) {
    return lastFocusGateEvalResult;
  }

  const sharpness = measureVideoFrameSharpness();
  const prevSharp = lastFrameSharpnessScore;
  lastFrameSharpnessScore = sharpness;

  const isSharp = sharpness >= 115;
  const isSteady = prevSharp > 0 ? Math.abs(sharpness - prevSharp) <= Math.max(45, prevSharp * 0.35) : true;

  if (isSharp && isSteady) {
    focusStableFramesCount += 1;
    if (focusStableFramesCount >= 2) {
      if (!isCameraFocusedReady) {
        isCameraFocusedReady = true;
        showFocusRingVisual(true);
      }
      lastFocusGateEvalAt = now;
      lastFocusGateEvalResult = true;
      return true;
    }
  } else {
    focusStableFramesCount = 0;
    isCameraFocusedReady = false;
    if (now - lastZoomChangeAt > 700 && now - lastRefocusAttemptAt > 900) {
      lastRefocusAttemptAt = now;
      triggerAutoFocus(false);
    }
  }

  lastFocusGateEvalAt = now;
  lastFocusGateEvalResult = isCameraFocusedReady && isSharp;
  return lastFocusGateEvalResult;
}

async function waitForCameraAutoFocusLock(maxWaitMs = 1500) {
  if (!isCameraRunning) return false;
  await triggerAutoFocus(true);

  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (evaluateCameraFocusGate(true) && isCameraFocusedReady) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 90));
  }
  return isCameraFocusedReady || measureVideoFrameSharpness() >= 115;
}

function startFocusMonitorLoop() {
  if (focusMonitorTimer) {
    clearInterval(focusMonitorTimer);
  }
  focusMonitorTimer = setInterval(() => {
    if (
      !isCameraRunning ||
      isScanLocked ||
      activeAppFeature === "menu" ||
      document.visibilityState !== "visible" ||
      (photoLensOverlay && photoLensOverlay.classList.contains("open"))
    ) {
      return;
    }
    evaluateCameraFocusGate(false);
  }, 260);
}

// Validasi jarak scan wajib ±30 cm (sensor focusDistance bila tersedia + estimasi proporsi optik)
function isScanWithinThirtyCmTarget(detectionMeta = null) {
  let sensorDistMeters = null;
  try {
    const track = getActiveCameraVideoTrack();
    if (track && typeof track.getSettings === "function") {
      const settings = track.getSettings();
      if (typeof settings.focusDistance === "number" && settings.focusDistance > 0) {
        sensorDistMeters = settings.focusDistance;
      }
    }
  } catch (err) {}

  if (sensorDistMeters !== null) {
    // Target jarak ±30 cm (toleransi 0.25m - 0.38m)
    if (sensorDistMeters < 0.25 || sensorDistMeters > 0.38) {
      return false;
    }
  }

  // Estimasi jarak optik berdasarkan rasio ukuran objek/barcode terhadap frame video
  if (detectionMeta && detectionMeta.boxWidth && detectionMeta.boxHeight && detectionMeta.frameWidth && detectionMeta.frameHeight) {
    const areaRatio =
      (detectionMeta.boxWidth * detectionMeta.boxHeight) /
      Math.max(1, detectionMeta.frameWidth * detectionMeta.frameHeight);
    const maxSpanRatio = Math.max(
      detectionMeta.boxWidth / Math.max(1, detectionMeta.frameWidth),
      detectionMeta.boxHeight / Math.max(1, detectionMeta.frameHeight)
    );

    // Terlalu dekat (< 30 cm): objek memenuhi porsi frame terlalu besar
    if (areaRatio > 0.28 || maxSpanRatio > 0.72) {
      return false;
    }
    // Terlalu jauh (> 30 cm): objek terlalu kecil di dalam frame
    if (areaRatio < 0.012 && maxSpanRatio < 0.14) {
      return false;
    }
  }

  return true;
}

function pauseCameraForSingleScan() {
  if (!isCameraRunning) return;
  try {
    if (typeof html5QrCode.pause === "function") {
      html5QrCode.pause(true);
    }
  } catch (err) {}
}

function resumeCameraForNextScan() {
  if (!isCameraRunning) return;
  resetCandidateScan();
  resetFocusLockState();
  try {
    if (typeof html5QrCode.resume === "function") {
      html5QrCode.resume();
    }
    triggerAutoFocus(true);
    if (isAutoZoomEnabled && !autoZoomTimer) {
      startAutoZoomCycle(false);
    }
  } catch (err) {}
}

function stopAutoZoomCycle(updateUi = true) {
  if (autoZoomTimer) {
    clearInterval(autoZoomTimer);
    autoZoomTimer = null;
  }
  isAutoZoomEnabled = false;
  if (updateUi) {
    if (autoZoomBtn) {
      autoZoomBtn.classList.remove("active");
    }
    updateAutoZoomBadge();
  }
}

function resetCameraZoomState(resetHardware = true) {
  stopAutoZoomCycle(true);
  autoZoomDirection = 1;
  const baseZoom = Number.isFinite(minZoomSupported) && minZoomSupported > 0 ? minZoomSupported : 1;
  currentZoom = baseZoom;
  applyDigitalZoomTransform(1);
  syncZoomUiControls();

  if (resetHardware && isCameraRunning && isHardwareZoomSupported) {
    const constraint = { zoom: baseZoom };
    if (isFlashSupported && isFlashOn) {
      constraint.torch = true;
    }
    applyVideoTrackConstraintSafe(constraint).catch(() => {});
  }
}

function getAutoZoomTargetMax() {
  const safeMin = Number.isFinite(minZoomSupported) ? minZoomSupported : 1;
  const safeMax = Number.isFinite(maxZoomSupported) ? maxZoomSupported : 4;
  return Math.min(safeMax, Math.max(safeMin + 0.6, 2.6));
}

function stepAutoZoomOnce() {
  if (
    !isAutoZoomEnabled ||
    !isCameraRunning ||
    isScanLocked ||
    activeAppFeature === "menu" ||
    (typeof isTextPhotoCameraActive === "function" && isTextPhotoCameraActive()) ||
    currentRoute === "scan-to-excel-hub" ||
    currentRoute === "scan-to-excel-new" ||
    document.visibilityState !== "visible" ||
    (photoLensOverlay && photoLensOverlay.classList.contains("open"))
  ) {
    return;
  }

  const safeMin = Number.isFinite(minZoomSupported) ? minZoomSupported : 1;
  const targetMax = getAutoZoomTargetMax();
  if (targetMax <= safeMin + 0.05) return;

  const step = 0.2;
  let nextZoom = Number(currentZoom) + step * autoZoomDirection;

  if (nextZoom >= targetMax) {
    nextZoom = targetMax;
    autoZoomDirection = -1;
  } else if (nextZoom <= safeMin) {
    nextZoom = safeMin;
    autoZoomDirection = 1;
  }

  applyCameraZoomValue(Number(nextZoom.toFixed(1)));
}

function toggleAutoZoom() {
  if (typeof triggerHapticFeedback === "function") {
    triggerHapticFeedback("light");
  }

  if (isAutoZoomEnabled) {
    stopAutoZoomCycle(true);
    return;
  }

  isAutoZoomEnabled = true;
  const targetMax = getAutoZoomTargetMax();
  autoZoomDirection = currentZoom >= targetMax - 0.05 ? -1 : 1;
  if (autoZoomBtn) {
    autoZoomBtn.classList.add("active");
  }
  updateAutoZoomBadge();
  startAutoZoomCycle(true);
}

function updateAutoZoomBadge() {
  if (!autoZoomBadge) return;
  const modeLabel = isDigitalZoomActive ? "Digital" : "Optik";
  autoZoomBadge.textContent = isAutoZoomEnabled
    ? `Auto Zoom (${modeLabel}): ${Number(currentZoom).toFixed(1)}x`
    : `Manual Zoom (${modeLabel}): ${Number(currentZoom).toFixed(1)}x`;
}

async function applyCameraZoomValue(val) {
  const safeMin = Number.isFinite(minZoomSupported) ? minZoomSupported : 1;
  const safeMax = Number.isFinite(maxZoomSupported) ? maxZoomSupported : 4;
  const parsed = Number(val);
  if (!Number.isFinite(parsed)) return;

  const clamped = Math.max(safeMin, Math.min(safeMax, parsed));
  currentZoom = Number(clamped.toFixed(2));
  lastZoomChangeAt = Date.now();
  syncZoomUiControls();

  if (!isCameraRunning) {
    applyDigitalZoomTransform(isDigitalZoomActive ? currentZoom : 1);
    return;
  }

  const seq = ++zoomApplySequence;

  if (isHardwareZoomSupported) {
    applyDigitalZoomTransform(1);
    const withTorch = isFlashSupported && isFlashOn
      ? { zoom: currentZoom, torch: true }
      : { zoom: currentZoom };

    let applied = await applyVideoTrackConstraintSafe(withTorch);
    if (!applied && isFlashSupported && isFlashOn) {
      applied = await applyVideoTrackConstraintSafe({ zoom: currentZoom });
    }

    if (seq !== zoomApplySequence) return;

    if (applied) {
      isDigitalZoomActive = false;
      updateAutoZoomBadge();
      return;
    }

    // Fallback aman ke Digital Zoom bila perangkat menolak hardware zoom
    isHardwareZoomSupported = false;
    isDigitalZoomActive = true;
  }

  if (seq !== zoomApplySequence) return;
  isDigitalZoomActive = true;
  applyDigitalZoomTransform(currentZoom);
  updateAutoZoomBadge();
}

function startAutoZoomCycle(triggerImmediately = false) {
  if (autoZoomTimer) {
    clearInterval(autoZoomTimer);
    autoZoomTimer = null;
  }
  if (!isAutoZoomEnabled) return;

  if (triggerImmediately) {
    stepAutoZoomOnce();
  }
  autoZoomTimer = setInterval(stepAutoZoomOnce, 900);
}

// 10. Inisialisasi Kamera Scanner Dual-Engine (ZXing 1D/2D + Native BarcodeDetector Resolusi Penuh)
function getSupportedFormats() {
  const f = typeof Html5QrcodeSupportedFormats !== "undefined" ? Html5QrcodeSupportedFormats : {};
  const list = [
    f.QR_CODE,
    f.AZTEC,
    f.CODABAR,
    f.CODE_39,
    f.CODE_93,
    f.CODE_128,
    f.DATA_MATRIX,
    f.MAXICODE,
    f.ITF,
    f.EAN_13,
    f.EAN_8,
    f.PDF_417,
    f.RSS_14,
    f.RSS_EXPANDED,
    f.UPC_A,
    f.UPC_E,
    f.UPC_EAN_EXTENSION
  ];
  return list.filter((item) => item !== undefined);
}

const html5QrCode = new Html5Qrcode("reader", {
  formatsToSupport: getSupportedFormats(),
  experimentalFeatures: {
    useBarCodeDetectorIfSupported: false
  },
  verbose: false
});

function calculateDynamicQrBox(viewfinderWidth, viewfinderHeight) {
  if (currentScanMode === "square") {
    const size = Math.floor(Math.max(180, Math.min(viewfinderWidth - 36, viewfinderHeight - 120, 248)));
    return { width: size, height: size };
  }

  if (currentScanMode === "bar") {
    const width = Math.floor(Math.max(220, Math.min(viewfinderWidth - 36, 404)));
    const height = Math.floor(Math.max(96, Math.min(104, viewfinderHeight * 0.22)));
    return { width, height };
  }

  return {
    width: Math.floor(Math.max(220, viewfinderWidth * 0.92)),
    height: Math.floor(Math.max(220, Math.min(viewfinderHeight * 0.68, viewfinderWidth * 1.15)))
  };
}

const config = {
  fps: 12,
  disableFlip: false,
  qrbox: calculateDynamicQrBox
};

async function applyFocusConstraint(mode = "continuous", extraConstraint = {}) {
  if (!isCameraRunning) return false;

  const baseConstraint = { focusMode: mode, ...extraConstraint };
  const preservedConstraint = { ...baseConstraint };

  if (isHardwareZoomSupported && Number.isFinite(currentZoom)) {
    preservedConstraint.zoom = currentZoom;
  }
  if (isFlashSupported && isFlashOn) {
    preservedConstraint.torch = true;
  }

  const appliedMerged = await applyVideoTrackConstraintSafe(preservedConstraint);
  if (appliedMerged) return true;

  // Fallback: terapkan fokus lalu pulihkan zoom & flash agar tidak ter-reset
  const appliedBase = await applyVideoTrackConstraintSafe(baseConstraint);
  if (isHardwareZoomSupported && currentZoom > minZoomSupported + 0.01) {
    applyVideoTrackConstraintSafe({ zoom: currentZoom }).catch(() => {});
  }
  if (isFlashSupported && isFlashOn) {
    applyVideoTrackConstraintSafe({ torch: true }).catch(() => {});
  }
  return appliedBase;
}

async function triggerAutoFocus(showIndicator = true, clientX = null, clientY = null) {
  if (!isCameraRunning || isScanLocked) return;

  resetFocusLockState();
  lastRefocusAttemptAt = Date.now();

  if (showIndicator) {
    showFocusRingVisual(false, clientX, clientY);
  }

  try {
    const capabilities = getTrackCapabilitiesSafe();
    const supportedModes = Array.isArray(capabilities?.focusMode) ? capabilities.focusMode : [];
    const poiConstraint =
      typeof clientX === "number" && typeof clientY === "number" && scannerViewport
        ? {
            pointsOfInterest: [
              {
                x: Math.max(0, Math.min(1, (clientX - scannerViewport.getBoundingClientRect().left) / Math.max(1, scannerViewport.clientWidth))),
                y: Math.max(0, Math.min(1, (clientY - scannerViewport.getBoundingClientRect().top) / Math.max(1, scannerViewport.clientHeight)))
              }
            ]
          }
        : {};

    if (supportedModes.includes("single-shot")) {
      await applyFocusConstraint("single-shot", poiConstraint);
      if (supportedModes.includes("continuous")) {
        setTimeout(() => {
          applyFocusConstraint("continuous", poiConstraint).catch(() => {});
        }, 240);
      }
      return;
    }

    if (supportedModes.includes("continuous")) {
      await applyFocusConstraint("continuous", poiConstraint);
      return;
    }

    if (supportedModes.length === 0) {
      await applyFocusConstraint("continuous", poiConstraint);
    }
  } catch (err) {}
}

function startAutoFocusLoop() {
  if (autoFocusTimer) {
    clearInterval(autoFocusTimer);
  }
  const intervalMs = typeof isTextPhotoCameraActive === "function" && isTextPhotoCameraActive() ? 2200 : 3800;
  autoFocusTimer = setInterval(() => {
    if (isCameraRunning && !isScanLocked && document.visibilityState === "visible") {
      if (!isCameraFocusedReady && Date.now() - lastZoomChangeAt > 900) {
        triggerAutoFocus(false);
      }
    }
  }, intervalMs);
}

if (scannerViewport) {
  scannerViewport.addEventListener("click", (e) => {
    if (
      e.target.closest(".scan-top-overlay") ||
      e.target.closest(".scan-bottom-controls") ||
      e.target.closest("#scan-guide") ||
      e.target.closest("#photo-lens-overlay")
    ) {
      return;
    }
    if (typeof triggerHapticFeedback === "function") {
      triggerHapticFeedback("light");
    }
    triggerAutoFocus(true, e.clientX, e.clientY);
  });
}

async function upgradeCameraResolutionIfSupported() {
  if (!isCameraRunning) return;
  try {
    await html5QrCode.applyVideoConstraints({
      width: { ideal: 1920 },
      height: { ideal: 1080 }
    });
  } catch (err) {}
}

function configureDigitalZoomFallback() {
  isHardwareZoomSupported = false;
  isDigitalZoomActive = true;
  isZoomSupported = true;
  minZoomSupported = 1;
  maxZoomSupported = 4;
  currentZoom = 1;
  applyDigitalZoomTransform(1);
  if (zoomSlider) {
    zoomSlider.step = "0.1";
  }
  syncZoomUiControls();
  bindZoomSliderEvents();
}

async function setupCameraCapabilities() {
  await upgradeCameraResolutionIfSupported();
  if (!isCameraRunning) return;

  resetFocusLockState();
  startFocusMonitorLoop();
  bindZoomSliderEvents();

  try {
    const capabilities = getTrackCapabilitiesSafe();
    const focusModes = capabilities && Array.isArray(capabilities.focusMode) ? capabilities.focusMode : [];

    isFocusSupported = focusModes.length > 0;
    isContinuousFocusSupported = focusModes.includes("continuous");

    if (capabilities && capabilities.torch) {
      isFlashSupported = true;
      if (flashBtn) flashBtn.disabled = false;
      if (flashStatus) {
        flashStatus.textContent = isFocusSupported
          ? "Auto fokus aktif • Flash tersedia — ketuk ikon lampu untuk menyalakan."
          : "Flash tersedia — ketuk ikon lampu untuk menyalakan.";
      }
    } else {
      isFlashSupported = false;
      if (flashBtn) flashBtn.disabled = true;
      if (flashStatus) {
        flashStatus.textContent = isFocusSupported
          ? "Auto fokus aktif • Flash tidak didukung di perangkat ini."
          : "Flash tidak didukung di kamera/browser ini.";
      }
    }

    const zoomCap = capabilities && capabilities.zoom ? capabilities.zoom : null;
    const capMin = zoomCap && typeof zoomCap.min === "number" ? zoomCap.min : 1;
    const capMax = zoomCap && typeof zoomCap.max === "number" ? zoomCap.max : 1;

    if (zoomCap && Number.isFinite(capMin) && Number.isFinite(capMax) && capMax > capMin + 0.05) {
      isHardwareZoomSupported = true;
      isDigitalZoomActive = false;
      isZoomSupported = true;
      minZoomSupported = capMin > 0 ? Number(capMin.toFixed(1)) : 1;
      maxZoomSupported = Number(Math.min(capMax, 5).toFixed(1));
      if (maxZoomSupported <= minZoomSupported) {
        maxZoomSupported = Number((minZoomSupported + 1).toFixed(1));
      }

      const rawStep = typeof zoomCap.step === "number" && zoomCap.step > 0 && zoomCap.step <= 0.5
        ? zoomCap.step
        : 0.1;
      if (zoomSlider) {
        zoomSlider.step = String(rawStep);
      }

      currentZoom = minZoomSupported;
      applyDigitalZoomTransform(1);
      syncZoomUiControls();
    } else {
      configureDigitalZoomFallback();
    }

    if (isAutoZoomEnabled) {
      startAutoZoomCycle(false);
    }

    triggerAutoFocus(true);
    startAutoFocusLoop();
  } catch (err) {
    isFlashSupported = false;
    isFocusSupported = false;
    isContinuousFocusSupported = false;
    if (flashBtn) flashBtn.disabled = true;
    if (flashStatus) flashStatus.textContent = "Status flash tidak dapat dideteksi.";
    configureDigitalZoomFallback();
    triggerAutoFocus(true);
    startAutoFocusLoop();
  }
}

async function toggleFlash() {
  if (!isCameraRunning || !isFlashSupported) return;
  if (typeof triggerHapticFeedback === "function") {
    triggerHapticFeedback("light");
  }

  const nextState = !isFlashOn;
  try {
    const mergedConstraint = { torch: nextState };
    if (isHardwareZoomSupported && Number.isFinite(currentZoom)) {
      mergedConstraint.zoom = currentZoom;
    }
    if (isContinuousFocusSupported) {
      mergedConstraint.focusMode = "continuous";
    }

    let applied = await applyVideoTrackConstraintSafe(mergedConstraint);
    if (!applied) {
      applied = await applyVideoTrackConstraintSafe({ torch: nextState });
      if (applied && isHardwareZoomSupported && currentZoom > minZoomSupported + 0.01) {
        applyVideoTrackConstraintSafe({ zoom: currentZoom }).catch(() => {});
      }
    }

    if (!applied) {
      throw new Error("TORCH_APPLY_FAILED");
    }

    isFlashOn = nextState;
    if (flashBtn) flashBtn.classList.toggle("active", isFlashOn);
    if (flashStatus) {
      flashStatus.textContent = isFlashOn
        ? "Cahaya flash aktif untuk menerangi barcode."
        : "Cahaya flash dimatikan.";
    }
    triggerAutoFocus(false);
  } catch (err) {
    if (flashStatus) {
      flashStatus.textContent = "Gagal mengubah status flash di perangkat ini.";
    }
  }
}

function getRequiredConfirmHits(fmt, cleanText) {
  if (cleanText.length <= 3) {
    return 2;
  }
  return 1;
}

function buildHtml5QrDistanceMeta(decodedResult) {
  const videoEl = document.querySelector("#reader video");
  if (!videoEl || !videoEl.videoWidth || !videoEl.videoHeight) return null;
  const cornerPoints =
    decodedResult && decodedResult.result && Array.isArray(decodedResult.result.cornerPoints)
      ? decodedResult.result.cornerPoints
      : null;
  if (!cornerPoints || cornerPoints.length < 2) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  cornerPoints.forEach((pt) => {
    if (!pt) return;
    const px = Number(pt.x);
    const py = Number(pt.y);
    if (Number.isFinite(px)) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
    }
    if (Number.isFinite(py)) {
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  });

  if (!isFinite(minX) || !isFinite(minY)) return null;
  return {
    boxWidth: Math.max(1, maxX - minX),
    boxHeight: Math.max(1, maxY - minY),
    frameWidth: videoEl.videoWidth,
    frameHeight: videoEl.videoHeight
  };
}

function onScanSuccess(decodedText, decodedResult, distanceMeta = null) {
  if (
    activeAppFeature === "menu" ||
    isTextPhotoCameraActive() ||
    currentRoute === "scan-to-excel-hub" ||
    currentRoute === "scan-to-excel-new"
  ) {
    return;
  }
  if (isScanLocked) return;

  const cleanText = String(decodedText || "").trim();
  if (cleanText.length < 3) return;

  // Cegah re-trigger instan pada kode yang baru saja di-Copy / ditutup
  if (
    typeof isRecentCopiedScanBlocked === "function" &&
    isRecentCopiedScanBlocked(cleanText)
  ) {
    return;
  }

  // Wajib auto-fokus tajam dan jarak ±30 cm terpenuhi
  if (!evaluateCameraFocusGate(false)) {
    return;
  }

  const resolvedDistMeta = distanceMeta || buildHtml5QrDistanceMeta(decodedResult);
  if (!isScanWithinThirtyCmTarget(resolvedDistMeta)) {
    return;
  }

  const fmt = decodedResult?.result?.format?.formatName || "Terdeteksi";
  const now = Date.now();

  for (const [key, entry] of scanCandidateHistory.entries()) {
    if (now > entry.expiresAt) {
      scanCandidateHistory.delete(key);
    }
  }

  const candidateKey = `${fmt}::${cleanText}`;
  const existing = scanCandidateHistory.get(candidateKey);
  const nextHits = existing ? existing.hits + 1 : 1;
  scanCandidateHistory.set(candidateKey, {
    hits: nextHits,
    expiresAt: now + 1400
  });

  const requiredHits = getRequiredConfirmHits(fmt, cleanText);
  if (nextHits >= requiredHits) {
    generateQR(cleanText, fmt);
  }
}

function buildLiveCropCanvasFromVideo() {
  const videoEl = document.querySelector("#reader video");
  if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
    return null;
  }

  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  const vpRect = scannerViewport ? scannerViewport.getBoundingClientRect() : null;
  const cw = vpRect && vpRect.width ? vpRect.width : vw;
  const ch = vpRect && vpRect.height ? vpRect.height : vh;

  const coverScale = Math.max(cw / vw, ch / vh);
  const visibleW = Math.min(vw, cw / coverScale);
  const visibleH = Math.min(vh, ch / coverScale);

  let cropW = visibleW;
  let cropH = visibleH;

  if (currentScanMode === "square") {
    const guidePx = 248;
    cropW = Math.min(vw, (guidePx / coverScale) * 1.08);
    cropH = Math.min(vh, (guidePx / coverScale) * 1.08);
  } else if (currentScanMode === "bar") {
    const guideW = Math.max(220, cw - 36);
    const guideH = 104;
    cropW = Math.min(vw, (guideW / coverScale) * 1.08);
    cropH = Math.min(vh, (guideH / coverScale) * 1.15);
  }

  // Sinkronkan area crop saat Digital Zoom fallback aktif
  if (isDigitalZoomActive && activeDigitalZoomScale > 1.01) {
    cropW = Math.max(32, cropW / activeDigitalZoomScale);
    cropH = Math.max(32, cropH / activeDigitalZoomScale);
  }

  const sx = Math.max(0, Math.floor((vw - cropW) / 2));
  const sy = Math.max(0, Math.floor((vh - cropH) / 2));
  const sw = Math.max(16, Math.min(vw - sx, Math.ceil(cropW)));
  const sh = Math.max(16, Math.min(vh - sy, Math.ceil(cropH)));

  const quietPad = 24;
  const targetW = sw + quietPad * 2;
  const targetH = sh + quietPad * 2;

  if (!liveCropCanvas) {
    liveCropCanvas = document.createElement("canvas");
    liveCropCtx = liveCropCanvas.getContext("2d", { willReadFrequently: true });
  }
  if (!liveCropCtx) return null;

  if (liveCropCanvas.width !== targetW || liveCropCanvas.height !== targetH) {
    liveCropCanvas.width = targetW;
    liveCropCanvas.height = targetH;
  }

  liveCropCtx.fillStyle = "#ffffff";
  liveCropCtx.fillRect(0, 0, targetW, targetH);
  liveCropCtx.drawImage(videoEl, sx, sy, sw, sh, quietPad, quietPad, sw, sh);
  return liveCropCanvas;
}

async function runNativeLiveFrameScan() {
  if (
    isNativeLiveScanBusy ||
    !isCameraRunning ||
    isScanLocked ||
    activeAppFeature === "menu" ||
    isTextPhotoCameraActive() ||
    currentRoute === "scan-to-excel-hub" ||
    currentRoute === "scan-to-excel-new" ||
    document.visibilityState !== "visible" ||
    (photoLensOverlay && photoLensOverlay.classList.contains("open"))
  ) {
    return;
  }

  if (!evaluateCameraFocusGate(false)) {
    return;
  }

  isNativeLiveScanBusy = true;
  try {
    const cropCanvas = buildLiveCropCanvasFromVideo();
    if (!cropCanvas) return;

    const detected = await detectBarcodeBoxesWithNativeDetector(cropCanvas);
    if (!detected || detected.length === 0 || isScanLocked) return;

    const validItems = detected.filter((item) => item.text && item.text.length >= 3);
    if (validItems.length === 0) return;

    const midX = cropCanvas.width / 2;
    const midY = cropCanvas.height / 2;
    validItems.sort((a, b) => {
      const distA = Math.hypot((a.bbox.x0 + a.bbox.x1) / 2 - midX, (a.bbox.y0 + a.bbox.y1) / 2 - midY);
      const distB = Math.hypot((b.bbox.x0 + b.bbox.x1) / 2 - midX, (b.bbox.y0 + b.bbox.y1) / 2 - midY);
      return distA - distB;
    });

    const best = validItems[0];
    const distMeta = best && best.bbox
      ? {
          boxWidth: Math.max(1, best.bbox.x1 - best.bbox.x0),
          boxHeight: Math.max(1, best.bbox.y1 - best.bbox.y0),
          frameWidth: cropCanvas.width,
          frameHeight: cropCanvas.height
        }
      : null;

    onScanSuccess(
      best.text,
      {
        result: {
          format: {
            formatName: best.format || detectScanFormatType(best.text, "Terdeteksi")
          }
        }
      },
      distMeta
    );
  } catch (err) {
  } finally {
    isNativeLiveScanBusy = false;
  }
}

function startNativeLiveScanner() {
  if (typeof window.BarcodeDetector === "undefined") return;
  if (nativeLiveScanTimer) {
    clearInterval(nativeLiveScanTimer);
  }
  nativeLiveScanTimer = setInterval(runNativeLiveFrameScan, 220);
}

function ensureCameraStarted() {
  bindZoomSliderEvents();

  if (typeof preloadOcrWorker === "function" && typeof isTextPhotoCameraActive === "function" && isTextPhotoCameraActive()) {
    preloadOcrWorker();
  }

  if (isCameraRunning) {
    resumeCameraForNextScan();
    return;
  }
  if (isCameraStarting) return;

  isCameraStarting = true;
  resetFocusLockState();
  html5QrCode
    .start(
      { facingMode: "environment" },
      config,
      onScanSuccess,
      () => {}
    )
    .then(() => {
      isCameraStarting = false;
      isCameraRunning = true;
      startNativeLiveScanner();
      setTimeout(() => {
        setupCameraCapabilities();
      }, 350);
    })
    .catch(() => {
      isCameraStarting = false;
      isCameraRunning = false;
      resetFocusLockState();
      if (flashBtn) flashBtn.disabled = true;
      if (flashStatus) flashStatus.textContent = "Kamera tidak aktif.";
      const readerEl = document.getElementById("reader");
      if (readerEl) {
        readerEl.innerHTML =
          `<div style="color:#fff; padding:24px; text-align:center; font-size:0.9rem;">
            Kamera tidak aktif atau membutuhkan akses HTTPS.<br/>Gunakan tombol foto atau ikon keyboard di bawah.
          </div>`;
      }
    });
}

async function stopCameraGracefully() {
  resetFocusLockState();
  resetCameraZoomState(false);

  if (focusMonitorTimer) {
    clearInterval(focusMonitorTimer);
    focusMonitorTimer = null;
  }
  if (nativeLiveScanTimer) {
    clearInterval(nativeLiveScanTimer);
    nativeLiveScanTimer = null;
  }
  if (autoFocusTimer) {
    clearInterval(autoFocusTimer);
    autoFocusTimer = null;
  }

  isFlashOn = false;
  isHardwareZoomSupported = false;
  isDigitalZoomActive = false;
  isContinuousFocusSupported = false;
  if (flashBtn) {
    flashBtn.classList.remove("active");
    flashBtn.disabled = true;
  }

  if (!isCameraRunning) return;
  try {
    await html5QrCode.stop();
  } catch (err) {}
  isCameraRunning = false;
}

bindZoomSliderEvents();
