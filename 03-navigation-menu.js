// 5. Navigasi Berbasis Tombol Back Fisik HP (Capacitor Native App + Fallback History API) & Native App Bar Sync
let isNativeBackListenerBound = false;
let isHandlingBackAction = false;
let photoLensBodyObserver = null;

function shouldUseBrowserHistory() {
  return !(typeof isCapacitorNativeApp === "function" && isCapacitorNativeApp());
}

function syncPhotoLensBodyClass() {
  if (!document.body) return;
  const isOpen = Boolean(photoLensOverlay && photoLensOverlay.classList.contains("open"));
  document.body.classList.toggle("photo-lens-active", isOpen);
}

function initPhotoLensBodyObserver() {
  if (photoLensBodyObserver || !photoLensOverlay || typeof window.MutationObserver !== "function") {
    return;
  }
  photoLensBodyObserver = new window.MutationObserver(() => {
    syncPhotoLensBodyClass();
  });
  photoLensBodyObserver.observe(photoLensOverlay, {
    attributes: true,
    attributeFilter: ["class"]
  });
  syncPhotoLensBodyClass();
}

function syncScannerFullscreenUiState(routeName) {
  if (!document.body) return;
  const route = String(routeName || currentRoute || "menu");
  const isMenuRoute = route === "menu";
  const isScannerRoute =
    route === "1d-to-qr" ||
    route.startsWith("1d-to-qr:") ||
    route === "text-to-qr" ||
    route.startsWith("text-to-qr:") ||
    route === "scan-to-excel-scan" ||
    route.startsWith("scan-to-excel-scan:");

  document.body.classList.toggle("home-menu-active", isMenuRoute);
  document.body.classList.toggle("scanner-fullscreen-active", isScannerRoute);
  document.body.classList.toggle(
    "excel-text-photo-active",
    Boolean(activeAppFeature === "scan-to-excel" && isExcelTextPhotoMode)
  );
  syncPhotoLensBodyClass();
}

function collapseAllScannerDrawers() {
  const drawers = document.querySelectorAll(".scanner-drawer.expanded");
  drawers.forEach((drawer) => {
    drawer.classList.remove("expanded");
    const toggleBtn = drawer.querySelector(".drawer-toggle-btn");
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-expanded", "false");
    }
  });
}

function toggleScannerDrawer(panelId) {
  const drawer = panelId ? document.getElementById(panelId) : null;
  if (!drawer) return;
  if (typeof triggerHapticFeedback === "function") {
    triggerHapticFeedback("light");
  }
  const willExpand = !drawer.classList.contains("expanded");
  drawer.classList.toggle("expanded", willExpand);
  const toggleBtn = drawer.querySelector(".drawer-toggle-btn");
  if (toggleBtn) {
    toggleBtn.setAttribute("aria-expanded", willExpand ? "true" : "false");
  }
}

function syncHeaderBackButton(routeName) {
  if (headerBackBtn) {
    const showBack = routeName !== "menu";
    headerBackBtn.style.display = showBack ? "inline-flex" : "none";
  }
  syncScannerFullscreenUiState(routeName);
}

function pushAppHistoryState(routeName) {
  currentRoute = routeName;
  syncHeaderBackButton(routeName);
  if (!shouldUseBrowserHistory() || isHandlingPopState) return;
  try {
    window.history.pushState({ appRoute: routeName }, "");
  } catch (err) {}
}

function replaceAppHistoryState(routeName) {
  currentRoute = routeName;
  syncHeaderBackButton(routeName);
  if (!shouldUseBrowserHistory()) return;
  try {
    window.history.replaceState({ appRoute: routeName }, "");
  } catch (err) {}
}

if (shouldUseBrowserHistory()) {
  try {
    window.history.replaceState({ appRoute: "menu" }, "");
  } catch (err) {}
}
initPhotoLensBodyObserver();
syncHeaderBackButton("menu");

function handleAppBackAction(fromNativeBack = false) {
  if (isHandlingBackAction) return;
  isHandlingBackAction = true;

  try {
    if (excelPreviewModal && excelPreviewModal.classList.contains("open")) {
      closeExcelTaskPreview(true);
      return;
    }
    if (fullscreenQrModal && fullscreenQrModal.classList.contains("open")) {
      resetScan(true);
      return;
    }
    if (scanResultSheet && scanResultSheet.classList.contains("open")) {
      dismissScanSheet(true);
      return;
    }
    if (photoLensOverlay && photoLensOverlay.classList.contains("open")) {
      closePhotoLensPanel(true);
      return;
    }
    if (activeAppFeature === "scan-to-excel" && isExcelTextPhotoMode) {
      exitExcelTextPhotoMode(true);
      return;
    }

    if (currentRoute === "scan-to-excel-scan" || (activeAppFeature === "scan-to-excel" && activeExcelTaskId)) {
      openExcelTaskHubView(true);
      return;
    }
    if (currentRoute === "scan-to-excel-new") {
      openExcelTaskHubView(true);
      return;
    }
    if (
      currentRoute === "scan-to-excel-hub" ||
      currentRoute === "1d-to-qr" ||
      currentRoute === "text-to-qr" ||
      activeAppFeature !== "menu"
    ) {
      backToMainMenu(true);
      return;
    }

    if (fromNativeBack && !shouldUseBrowserHistory()) {
      const appPlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
      if (appPlugin && typeof appPlugin.exitApp === "function") {
        try {
          appPlugin.exitApp();
        } catch (err) {}
      }
    }
  } finally {
    isHandlingBackAction = false;
  }
}

function initNativeAndroidBackButton() {
  if (isNativeBackListenerBound || shouldUseBrowserHistory()) return;
  const appPlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  if (!appPlugin || typeof appPlugin.addListener !== "function") return;

  isNativeBackListenerBound = true;
  appPlugin.addListener("backButton", () => {
    if (typeof triggerHapticFeedback === "function") {
      triggerHapticFeedback("light");
    }
    handleAppBackAction(true);
  });
}

initNativeAndroidBackButton();
document.addEventListener("DOMContentLoaded", () => {
  initNativeAndroidBackButton();
  initPhotoLensBodyObserver();
});

window.addEventListener("popstate", () => {
  if (!shouldUseBrowserHistory()) return;
  if (ignorePopStateCount > 0) {
    ignorePopStateCount -= 1;
    return;
  }
  if (ignoreNextSheetPopState) {
    ignoreNextSheetPopState = false;
    return;
  }

  isHandlingPopState = true;
  try {
    handleAppBackAction(false);
  } finally {
    isHandlingPopState = false;
  }
});

function navigateBackOneStep() {
  if (typeof triggerHapticFeedback === "function") {
    triggerHapticFeedback("light");
  }

  if (!shouldUseBrowserHistory()) {
    handleAppBackAction(false);
    return;
  }

  if (excelPreviewModal && excelPreviewModal.classList.contains("open")) {
    closeExcelTaskPreview(false);
    return;
  }
  if (fullscreenQrModal && fullscreenQrModal.classList.contains("open")) {
    resetScan(false);
    return;
  }
  if (scanResultSheet && scanResultSheet.classList.contains("open")) {
    dismissScanSheet(false);
    return;
  }
  if (photoLensOverlay && photoLensOverlay.classList.contains("open")) {
    closePhotoLensPanel(false);
    return;
  }
  if (activeAppFeature === "scan-to-excel" && isExcelTextPhotoMode) {
    exitExcelTextPhotoMode(false);
    return;
  }
  if (currentRoute === "scan-to-excel-scan" || currentRoute === "scan-to-excel-new") {
    openExcelTaskHubView(true);
    replaceAppHistoryState("scan-to-excel-hub");
    return;
  }
  if (window.history.length > 1 && currentRoute !== "menu") {
    window.history.back();
  } else {
    backToMainMenu(true);
  }
}

function hideAllMainSections() {
  if (homeMenuView) homeMenuView.style.display = "none";
  if (excelTaskHubView) excelTaskHubView.style.display = "none";
  if (excelNewTaskView) excelNewTaskView.style.display = "none";
  if (scannerCard) {
    scannerCard.style.display = "none";
    scannerCard.classList.remove("excel-mode", "notes-mode");
  }
  if (qrScanNotesPanel) qrScanNotesPanel.style.display = "none";
  if (excelSessionPanel) excelSessionPanel.style.display = "none";
  collapseAllScannerDrawers();
}

function resetTransientScannerUI() {
  isExcelTextPhotoMode = false;
  excelPhotoHistoryDepth = 0;
  collapseAllScannerDrawers();
  if (typeof resetCameraZoomState === "function") {
    resetCameraZoomState(true);
  }
  closeExcelPreviewModalOnly();
  closeFullscreenQrModal();
  closeScanSheetOnly();
  isSheetHistoryPushed = false;
  ocrRunToken += 1;
  clearPhotoLensState();
  if (photoLensOverlay) photoLensOverlay.classList.remove("open");
  syncPhotoLensBodyClass();
  if (photoShutterBtn) photoShutterBtn.classList.remove("active");
  if (zoomBox) zoomBox.classList.remove("open");
  if (zoomToggleBtn) zoomToggleBtn.classList.remove("active");
  if (manualPanel) manualPanel.classList.remove("open");
  if (keyboardToggleBtn) keyboardToggleBtn.classList.remove("active");
  isScanLocked = false;
  lastScanned = "";
  pendingScanData = null;
  isPendingScanDuplicate = false;
  resetCandidateScan();
}

function isTextPhotoCameraActive() {
  return (
    activeAppFeature === "text-to-qr" ||
    (activeAppFeature === "scan-to-excel" && isExcelTextPhotoMode)
  );
}

function openFeatureMenu(feature) {
  const validFeatures = ["1d-to-qr", "scan-to-excel", "text-to-qr"];
  if (!validFeatures.includes(feature)) return;

  if (typeof triggerHapticFeedback === "function") {
    triggerHapticFeedback("light");
  }

  activeAppFeature = feature;
  resetTransientScannerUI();

  if (typeof requestScreenWakeLock === "function") {
    requestScreenWakeLock();
  }

  if (feature === "scan-to-excel") {
    openExcelTaskHubView(false);
    return;
  }

  hideAllMainSections();
  if (scannerCard) {
    scannerCard.style.display = "flex";
  }

  if (feature === "1d-to-qr") {
    if (appHeaderTitle) appHeaderTitle.textContent = "1D to QR";
    if (appHeaderSubtitle) appHeaderSubtitle.textContent = "";
    if (scanTopOverlay) scanTopOverlay.style.display = "";
    if (scanGuide) scanGuide.style.display = "";
    if (zoomToggleBtn) zoomToggleBtn.style.display = "inline-flex";
    if (photoShutterBtn) photoShutterBtn.style.display = "none";
    if (galleryPhotoBtn) galleryPhotoBtn.style.display = "none";
    if (keyboardToggleBtn) keyboardToggleBtn.style.display = "inline-flex";
    if (manualSubmitBtn) manualSubmitBtn.textContent = "Buat QR";
    if (lensCreateQrBtn) lensCreateQrBtn.textContent = "Buat Barkode";
    if (scannerCard) scannerCard.classList.add("notes-mode");
    if (qrScanNotesPanel) qrScanNotesPanel.style.display = "flex";
    renderQrScanNotes();
    setScanMode(currentScanMode || "full");
    pushAppHistoryState("1d-to-qr");
  } else if (feature === "text-to-qr") {
    if (appHeaderTitle) appHeaderTitle.textContent = "Text to QR";
    if (appHeaderSubtitle) appHeaderSubtitle.textContent = "Foto teks/SN lalu pilih blok menjadi QR";
    if (scanTopOverlay) scanTopOverlay.style.display = "none";
    if (scanGuide) scanGuide.style.display = "none";
    if (zoomToggleBtn) zoomToggleBtn.style.display = "none";
    if (zoomBox) zoomBox.classList.remove("open");
    if (photoShutterBtn) photoShutterBtn.style.display = "inline-flex";
    if (galleryPhotoBtn) galleryPhotoBtn.style.display = "inline-flex";
    if (keyboardToggleBtn) keyboardToggleBtn.style.display = "none";
    if (manualPanel) manualPanel.classList.remove("open");
    if (lensCreateQrBtn) lensCreateQrBtn.textContent = "Buat Barkode";
    if (scannerViewport) {
      scannerViewport.classList.remove("mode-square", "mode-bar");
      scannerViewport.classList.add("mode-full");
    }
    pushAppHistoryState("text-to-qr");

    if (
      typeof hasNativeDocumentScanner === "function" &&
      hasNativeDocumentScanner() &&
      typeof launchDirectNativeDocumentScanner === "function"
    ) {
      launchDirectNativeDocumentScanner({ fromRetake: false });
      return;
    }

    if (typeof preloadOcrWorker === "function") {
      preloadOcrWorker();
    }
  }

  ensureCameraStarted();
}

function enterExcelTextPhotoMode() {
  if (activeAppFeature !== "scan-to-excel" || isExcelTextPhotoMode) return;
  isExcelTextPhotoMode = true;
  collapseAllScannerDrawers();
  if (typeof resetCameraZoomState === "function") {
    resetCameraZoomState(true);
  }
  resetCandidateScan();

  if (scanTopOverlay) scanTopOverlay.style.display = "none";
  if (scanGuide) scanGuide.style.display = "none";
  if (zoomToggleBtn) zoomToggleBtn.style.display = "none";
  if (zoomBox) zoomBox.classList.remove("open");
  if (zoomToggleBtn) zoomToggleBtn.classList.remove("active");
  if (keyboardToggleBtn) keyboardToggleBtn.style.display = "none";
  if (manualPanel) manualPanel.classList.remove("open");
  if (keyboardToggleBtn) keyboardToggleBtn.classList.remove("active");
  if (galleryPhotoBtn) galleryPhotoBtn.style.display = "inline-flex";
  if (lensCreateQrBtn) lensCreateQrBtn.textContent = "Salin ke Excel";

  if (scannerViewport) {
    scannerViewport.classList.remove("mode-square", "mode-bar");
    scannerViewport.classList.add("mode-full");
  }

  const task = getActiveExcelTask();
  if (appHeaderSubtitle && task) {
    appHeaderSubtitle.textContent = "Arahkan ke teks lalu tekan tombol foto";
  }

  if (typeof preloadOcrWorker === "function") {
    preloadOcrWorker();
  }

  excelPhotoHistoryDepth = 1;
  pushAppHistoryState("scan-to-excel-scan:text-mode");
  if (typeof triggerAutoFocus === "function") {
    triggerAutoFocus(true);
  }
}

function exitExcelTextPhotoMode(fromBack = false) {
  if (!isExcelTextPhotoMode) return;
  if (!fromBack && shouldUseBrowserHistory() && excelPhotoHistoryDepth > 0 && window.history.length > 1) {
    window.history.back();
    return;
  }

  isExcelTextPhotoMode = false;
  excelPhotoHistoryDepth = 0;

  if (scanTopOverlay) scanTopOverlay.style.display = "";
  if (scanGuide) scanGuide.style.display = "";
  if (zoomToggleBtn) zoomToggleBtn.style.display = "inline-flex";
  if (keyboardToggleBtn) keyboardToggleBtn.style.display = "inline-flex";
  if (galleryPhotoBtn) galleryPhotoBtn.style.display = "none";
  if (lensCreateQrBtn) lensCreateQrBtn.textContent = "Pilih Kode";

  const task = getActiveExcelTask();
  if (appHeaderSubtitle && task) {
    appHeaderSubtitle.textContent = task.sequentialColumns
      ? `Input Kolom berurutan (${task.columns.length} kolom)`
      : `${task.columns.length} kolom Excel`;
  }

  setScanMode(currentScanMode || "full");
  currentRoute = "scan-to-excel-scan";
  syncHeaderBackButton(currentRoute);
  if (!isScanLocked) {
    if (isCameraRunning) {
      resumeCameraForNextScan();
    } else {
      ensureCameraStarted();
    }
  }
}

async function openExcelTaskHubView(fromBack = false) {
  activeAppFeature = "scan-to-excel";
  activeExcelTaskId = null;
  resetTransientScannerUI();
  hideAllMainSections();

  if (typeof releaseScreenWakeLock === "function") {
    releaseScreenWakeLock();
  }

  if (appHeaderTitle) appHeaderTitle.textContent = "Scan to Excel";
  if (appHeaderSubtitle) appHeaderSubtitle.textContent = "Buat task baru atau lanjutkan task berjalan";
  if (excelTaskHubView) excelTaskHubView.style.display = "flex";

  renderExcelRunningTasksList();
  if (!fromBack) {
    pushAppHistoryState("scan-to-excel-hub");
  } else {
    currentRoute = "scan-to-excel-hub";
    syncHeaderBackButton(currentRoute);
  }

  await stopCameraGracefully();
}

function openNewExcelTaskForm() {
  activeAppFeature = "scan-to-excel";
  resetTransientScannerUI();
  hideAllMainSections();

  if (appHeaderTitle) appHeaderTitle.textContent = "New Excel";
  if (appHeaderSubtitle) appHeaderSubtitle.textContent = "Atur jumlah dan nama kolom Excel baru";
  if (excelNewTaskView) excelNewTaskView.style.display = "flex";

  const now = new Date();
  const defaultTitle = `Excel_${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(
    now.getDate()
  ).padStart(2, "0")}_${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;

  if (newExcelTaskNameInput) {
    newExcelTaskNameInput.value = defaultTitle;
  }
  if (newExcelColCountInput) {
    newExcelColCountInput.value = "1";
  }
  renderNewExcelColumnInputs(1);
  pushAppHistoryState("scan-to-excel-new");
}

async function backToMainMenu(fromBack = false) {
  activeAppFeature = "menu";
  activeExcelTaskId = null;
  resetTransientScannerUI();
  hideAllMainSections();

  if (typeof releaseScreenWakeLock === "function") {
    releaseScreenWakeLock();
  }

  if (homeMenuView) {
    homeMenuView.style.display = "flex";
  }
  if (appHeaderTitle) {
    appHeaderTitle.textContent = "Scan Barcode → QR Code";
  }
  if (appHeaderSubtitle) {
    appHeaderSubtitle.textContent = "Pilih fitur pemindaian di bawah";
  }

  if (!fromBack) {
    pushAppHistoryState("menu");
  } else {
    currentRoute = "menu";
    syncHeaderBackButton(currentRoute);
  }

  await stopCameraGracefully();
}
