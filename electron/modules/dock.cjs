const fs = require('node:fs');
const path = require('node:path');

const COLLAPSED_W = 14;
const COLLAPSED_H = 100;
const EXPANDED_W = 318;
const DROP_H = 372;
const MIN_H = 180;
const MAX_H = 560;
const MAX_SHELF_ITEMS = 30;

function createDockManager({
  app,
  BrowserWindow,
  ipcMain,
  nativeImage,
  nativeTheme,
  screen,
  shell,
  electronDir,
  dataDir,
  appUrl,
  getServerHandle,
  windowManager,
  dimmerManager,
  clipboardSync,
  launcher,
  pasteToFileManager,
  pinImageManager,
  showMainWindow,
  openMainWithFiles,
  showSimpleNotification,
  isQuitting,
  onStatusChanged,
}) {
  const { normalizeDockSettings: mergeDockConfig, DEFAULT_DOCK_SETTINGS: DEFAULT_DOCK } = getServerHandle();
  const { createZipFromPaths } = require('./mini-zip.cjs');
  const shelfStorePath = dataDir ? path.join(dataDir, 'shelf.json') : null;
  let shelfItems = [];
  let lastExternalWindow = null;

  function loadShelf() {
    if (!shelfStorePath || !fs.existsSync(shelfStorePath)) {
      shelfItems = [];
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(shelfStorePath, 'utf8'));
      if (Array.isArray(parsed)) {
        shelfItems = parsed
          .filter((it) => it && typeof it.path === 'string' && fs.existsSync(it.path))
          .slice(0, MAX_SHELF_ITEMS);
      }
    } catch {
      shelfItems = [];
    }
  }

  function saveShelf() {
    if (!shelfStorePath) return;
    try {
      fs.mkdirSync(path.dirname(shelfStorePath), { recursive: true });
      fs.writeFileSync(shelfStorePath, JSON.stringify(shelfItems, null, 2), 'utf8');
    } catch {
      // ignore
    }
  }

  function addShelfPaths(paths) {
    const valid = Array.isArray(paths)
      ? paths.filter((p) => typeof p === 'string' && p && fs.existsSync(p))
      : [];
    let added = 0;
    const existing = new Set(shelfItems.map((it) => it.path));
    for (const p of valid) {
      if (existing.has(p)) continue;
      if (shelfItems.length >= MAX_SHELF_ITEMS) break;
      let isDir = false;
      let size = 0;
      try {
        const st = fs.statSync(p);
        isDir = st.isDirectory();
        size = isDir ? 0 : st.size;
      } catch {
        continue;
      }
      shelfItems.unshift({
        id: `sh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        path: p,
        name: path.basename(p) || p,
        isDir,
        size,
        addedAt: Date.now(),
      });
      existing.add(p);
      added += 1;
    }
    if (added > 0) saveShelf();
    return added;
  }

  function captureForegroundWindow() {
    try {
      const fg = windowManager?.getForegroundWindowInfo?.();
      if (fg && !fg.isSelf && !fg.isDesktop && fg.hwnd) {
        lastExternalWindow = {
          hwnd: fg.hwnd,
          title: fg.title || '当前窗口',
          isTopmost: Boolean(fg.isTopmost),
          isClickThrough: Boolean(fg.isClickThrough),
          opacity: Number(fg.opacity) || 100,
        };
      }
    } catch {
      // ignore
    }
  }

  loadShelf();

  let dockWindow = null;
  let ready = false;
  let config = mergeDockConfig(DEFAULT_DOCK);
  let mode = 'collapsed'; // 'collapsed' | 'panel' | 'drop'
  let panelHeight = 320;
  let pinned = false;
  let hiddenByFullscreen = false;
  let isDraggingPos = false;
  let isDraggingOut = false;
  let dragStartCursorY = 0;
  let dragStartRatio = 0.42;
  let dragDisplay = null;
  let lastNewClipAt = 0;
  let currentDragKind = 'other';

  let leaveTimer = null;
  let outsideSince = 0;
  let collapseAnimTimer = null;
  let fullscreenTimer = null;
  let dragOutResetTimer = null;
  let started = false;

  function getActiveDisplay() {
    if (isDraggingPos && dragDisplay) return dragDisplay;
    try {
      return screen.getPrimaryDisplay();
    } catch {
      return { workArea: { x: 0, y: 0, width: 1280, height: 720 } };
    }
  }

  function getCurrentSize() {
    if (mode === 'panel') return { width: EXPANDED_W, height: Math.min(MAX_H, Math.max(MIN_H, panelHeight)) };
    if (mode === 'drop') return { width: EXPANDED_W, height: DROP_H };
    return { width: COLLAPSED_W, height: COLLAPSED_H };
  }

  function computeBounds(display, targetSize) {
    const { workArea } = display;
    const width = Math.min(targetSize.width, workArea.width);
    const height = Math.min(targetSize.height, workArea.height - 16);
    const x =
      config.edge === 'left'
        ? workArea.x
        : Math.round(workArea.x + workArea.width - width);
    const centerY = workArea.y + workArea.height * config.yRatio;
    const rawY = Math.round(centerY - height / 2);
    const minY = workArea.y + 8;
    const maxY = workArea.y + workArea.height - height - 8;
    const y = Math.min(maxY, Math.max(minY, rawY));
    return { x, y, width, height };
  }

  function applyBounds() {
    if (!dockWindow || dockWindow.isDestroyed()) return;
    const display = getActiveDisplay();
    const bounds = computeBounds(display, getCurrentSize());
    try {
      dockWindow.setBounds(bounds, false);
    } catch {
      // ignore transient display change errors
    }
  }

  function buildStatePayload() {
    captureForegroundWindow();
    const serverHandle = getServerHandle();
    const snap = serverHandle?.getDockSnapshot?.() || {
      clips: [],
      waterToday: 0,
      waterGoal: 8,
      pendingMeds: [],
    };
    return {
      appUrl,
      theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
      config,
      pinned,
      keepAwake: Boolean(launcher?.isKeepAwake?.()),
      hasNewClip: lastNewClipAt > 0 && Date.now() - lastNewClipAt < 60_000,
      clips: snap.clips || [],
      shelfItems,
      activeWindow: lastExternalWindow,
      desktopPeek: windowManager?.getDesktopPeekState?.() || { active: false, count: 0 },
      clickThroughWindows: windowManager?.getClickThroughWindows?.() || [],
      dimmer: dimmerManager?.getState?.() || { enabled: false, level: 35 },
      waterToday: snap.waterToday || 0,
      waterGoal: snap.waterGoal || 8,
      pendingMeds: snap.pendingMeds || [],
    };
  }

  function pushState() {
    if (!dockWindow || dockWindow.isDestroyed() || !ready) return;
    try {
      dockWindow.webContents.send('dock:state', buildStatePayload());
    } catch {
      // ignore
    }
  }

  function pushMode() {
    if (!dockWindow || dockWindow.isDestroyed() || !ready) return;
    try {
      dockWindow.webContents.send('dock:mode', {
        mode,
        edge: config.edge,
        pinned,
        dragKind: currentDragKind,
      });
    } catch {
      // ignore
    }
  }

  function stopLeaveWatcher() {
    if (leaveTimer) {
      clearInterval(leaveTimer);
      leaveTimer = null;
    }
    outsideSince = 0;
  }

  function startLeaveWatcher() {
    stopLeaveWatcher();
    leaveTimer = setInterval(() => {
      if (!dockWindow || dockWindow.isDestroyed() || mode === 'collapsed') {
        stopLeaveWatcher();
        return;
      }
      if (pinned || isDraggingPos || isDraggingOut) {
        outsideSince = 0;
        return;
      }
      const cursor = screen.getCursorScreenPoint();
      const b = dockWindow.getBounds();
      const margin = 16;
      const inside =
        cursor.x >= b.x - margin &&
        cursor.x <= b.x + b.width + margin &&
        cursor.y >= b.y - margin &&
        cursor.y <= b.y + b.height + margin;
      if (inside) {
        outsideSince = 0;
        return;
      }
      if (!outsideSince) {
        outsideSince = Date.now();
      } else if (Date.now() - outsideSince >= 260) {
        collapse(false);
      }
    }, 160);
  }

  function ensureWindow() {
    if (dockWindow && !dockWindow.isDestroyed()) return dockWindow;
    ready = false;
    dockWindow = new BrowserWindow({
      width: COLLAPSED_W,
      height: COLLAPSED_H,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: path.join(electronDir, 'dock-preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        spellcheck: false,
      },
    });
    dockWindow.setAlwaysOnTop(true, 'screen-saver');
    dockWindow.loadFile(path.join(electronDir, 'dock.html'));
    dockWindow.webContents.once('did-finish-load', () => {
      ready = true;
      pushState();
      pushMode();
    });
    dockWindow.on('closed', () => {
      dockWindow = null;
      ready = false;
      stopLeaveWatcher();
    });
    return dockWindow;
  }

  function showSafely() {
    if (!config.enabled || hiddenByFullscreen || isQuitting()) return;
    const win = ensureWindow();
    applyBounds();
    if (!win.isVisible()) {
      win.showInactive();
    }
    win.setAlwaysOnTop(true, 'screen-saver');
  }

  function expand(opts = {}) {
    if (!config.enabled || hiddenByFullscreen) return false;
    if (collapseAnimTimer) {
      clearTimeout(collapseAnimTimer);
      collapseAnimTimer = null;
    }
    const nextMode = opts.mode === 'drop' ? 'drop' : 'panel';
    if (nextMode === 'drop') {
      currentDragKind = opts.dragKind || 'other';
    }
    mode = nextMode;
    const win = ensureWindow();
    applyBounds();
    if (!win.isVisible()) win.showInactive();
    pushState();
    pushMode();
    startLeaveWatcher();
    return true;
  }

  function collapse(force = false) {
    if (pinned && !force) return false;
    if (mode === 'collapsed') return true;
    stopLeaveWatcher();
    if (collapseAnimTimer) {
      clearTimeout(collapseAnimTimer);
      collapseAnimTimer = null;
    }
    mode = 'collapsed';
    pushMode();

    const shrink = () => {
      collapseAnimTimer = null;
      if (mode !== 'collapsed') return;
      applyBounds();
    };
    if (force) {
      shrink();
    } else {
      collapseAnimTimer = setTimeout(shrink, 130);
    }
    return true;
  }

  function stopFullscreenWatcher() {
    if (fullscreenTimer) {
      clearInterval(fullscreenTimer);
      fullscreenTimer = null;
    }
  }

  function startFullscreenWatcher() {
    stopFullscreenWatcher();
    fullscreenTimer = setInterval(() => {
      if (!started || isQuitting() || !config.enabled || !config.hideInFullscreen) {
        if (hiddenByFullscreen) {
          hiddenByFullscreen = false;
          showSafely();
        }
        return;
      }
      if (isDraggingPos || isDraggingOut) return;
      const fsActive = Boolean(windowManager?.isFullscreenAppActive?.());
      if (fsActive && !hiddenByFullscreen) {
        hiddenByFullscreen = true;
        collapse(true);
        if (dockWindow && !dockWindow.isDestroyed() && dockWindow.isVisible()) {
          dockWindow.hide();
        }
      } else if (!fsActive && hiddenByFullscreen) {
        hiddenByFullscreen = false;
        showSafely();
      }
    }, 1500);
  }

  function applySettings(settings) {
    const prevEdge = config.edge;
    const prevEnabled = config.enabled;
    config = mergeDockConfig(settings?.dock, config);
    if (!config.enabled) {
      collapse(true);
      stopFullscreenWatcher();
      if (dockWindow && !dockWindow.isDestroyed() && dockWindow.isVisible()) {
        dockWindow.hide();
      }
    } else if (started) {
      hiddenByFullscreen = false;
      startFullscreenWatcher();
      showSafely();
    }
    if (prevEdge !== config.edge || prevEnabled !== config.enabled) {
      applyBounds();
      pushMode();
      onStatusChanged?.();
    }
    pushState();
  }

  function refresh(meta = {}) {
    if (meta && meta.newClipAt) {
      lastNewClipAt = Number(meta.newClipAt) || Date.now();
      setTimeout(() => {
        if (lastNewClipAt && Date.now() - lastNewClipAt >= 59_000) {
          pushState();
        }
      }, 61_000);
    }
    pushState();
  }

  function toggleEnabled() {
    const serverHandle = getServerHandle();
    const nextEnabled = !config.enabled;
    if (serverHandle?.updateSettings) {
      serverHandle.updateSettings({ dock: { ...config, enabled: nextEnabled } });
    } else {
      applySettings({ dock: { ...config, enabled: nextEnabled } });
    }
    return config.enabled;
  }

  async function resolveDragIcon(filePath) {
    try {
      const icon = await app.getFileIcon(filePath, { size: 'normal' });
      if (icon && !icon.isEmpty()) return icon;
    } catch {
      // ignore
    }
    return nativeImage.createEmpty();
  }

  const handleThemeUpdated = () => pushState();
  const handleDisplayMetricsChanged = () => applyBounds();

  function start() {
    if (started) return;
    started = true;
    const serverHandle = getServerHandle();
    config = mergeDockConfig(serverHandle?.getSettings?.()?.dock, DEFAULT_DOCK);
    nativeTheme.on('updated', handleThemeUpdated);
    screen.on('display-metrics-changed', handleDisplayMetricsChanged);
    if (config.enabled) {
      showSafely();
      startFullscreenWatcher();
    }
  }

  function stop() {
    started = false;
    stopLeaveWatcher();
    stopFullscreenWatcher();
    if (collapseAnimTimer) {
      clearTimeout(collapseAnimTimer);
      collapseAnimTimer = null;
    }
    if (dragOutResetTimer) {
      clearTimeout(dragOutResetTimer);
      dragOutResetTimer = null;
    }
    nativeTheme.removeListener('updated', handleThemeUpdated);
    screen.removeListener('display-metrics-changed', handleDisplayMetricsChanged);
  }

  function destroy() {
    stop();
    if (dockWindow && !dockWindow.isDestroyed()) {
      dockWindow.destroy();
      dockWindow = null;
    }
  }

  function registerIpc() {
    ipcMain.handle('dock:get-state', () => buildStatePayload());
    ipcMain.handle('dock:expand', (_e, opts) => expand(opts || {}));
    ipcMain.handle('dock:collapse', (_e, opts) => collapse(Boolean(opts?.force)));
    ipcMain.on('dock:set-height', (_e, h) => {
      const nextH = Math.min(MAX_H, Math.max(MIN_H, Math.round(Number(h) || 320)));
      if (Math.abs(nextH - panelHeight) < 3) return;
      panelHeight = nextH;
      if (mode === 'panel') applyBounds();
    });
    ipcMain.on('dock:set-pinned', (_e, p) => {
      pinned = Boolean(p);
      pushMode();
      pushState();
    });
    ipcMain.handle('dock:update-config', (_e, patch) => {
      const serverHandle = getServerHandle();
      const merged = mergeDockConfig(
        {
          ...config,
          ...(patch || {}),
          widgets: { ...config.widgets, ...(patch?.widgets || {}) },
        },
        config
      );
      if (serverHandle?.updateSettings) {
        serverHandle.updateSettings({ dock: merged });
      } else {
        applySettings({ dock: merged });
      }
      return config;
    });
    ipcMain.handle('dock:copy-clip', (_e, id) => {
      const serverHandle = getServerHandle();
      if (!serverHandle || !id) return { ok: false };
      const clip = serverHandle.getClips().find((c) => c.id === id);
      if (!clip) return { ok: false };
      if (clip.kind === 'text') {
        clipboardSync.writeText(clip.text);
      } else if (clip.kind === 'image' && clip.storedName) {
        const imgPath = path.join(serverHandle.getUploadsDir(), path.basename(clip.storedName));
        clipboardSync.writeImageFromPath(imgPath);
      } else if (clip.kind === 'file' && clip.storedName) {
        const filePath = path.join(serverHandle.getUploadsDir(), path.basename(clip.storedName));
        if (fs.existsSync(filePath)) {
          const copied = clipboardSync.writeFileFromPath?.(filePath, clip.fileName, serverHandle.getUploadsDir());
          if (!copied) shell.showItemInFolder(filePath);
        }
      }
      return { ok: true, kind: clip.kind };
    });
    ipcMain.on('dock:start-clip-drag', async (event, clipId) => {
      const serverHandle = getServerHandle();
      if (!serverHandle || !clipId) return;
      const clip = serverHandle.getClips().find((c) => c.id === clipId);
      if (!clip || !clip.storedName) return;
      const filePath = path.join(serverHandle.getUploadsDir(), path.basename(clip.storedName));
      if (!fs.existsSync(filePath)) return;
      isDraggingOut = true;
      if (dragOutResetTimer) clearTimeout(dragOutResetTimer);
      dragOutResetTimer = setTimeout(() => {
        isDraggingOut = false;
      }, 1500);

      let icon = null;
      if (clip.kind === 'image') {
        const img = nativeImage.createFromPath(filePath);
        if (!img.isEmpty()) icon = img.resize({ width: 64 });
      }
      if (!icon) icon = await resolveDragIcon(filePath);
      try {
        event.sender.startDrag({ file: filePath, icon });
      } catch (err) {
        console.warn('[dock] startDrag clip failed:', err?.message || err);
        isDraggingOut = false;
      }
    });
    ipcMain.handle('dock:log-water', () => {
      const serverHandle = getServerHandle();
      if (!serverHandle) return { ok: false };
      const res = serverHandle.logWaterQuick(1);
      pushState();
      return { ok: true, ...res };
    });
    ipcMain.handle('dock:checkin-reminder', (_e, payload) => {
      const serverHandle = getServerHandle();
      if (!serverHandle || !payload?.reminderId || !payload?.slotKey) return { ok: false };
      const updated = serverHandle.checkinReminderSlot(payload.reminderId, payload.slotKey);
      pushState();
      return { ok: Boolean(updated) };
    });
    ipcMain.handle('dock:open-launcher', (_e, tab) => {
      collapse(true);
      launcher?.open(tab === 'clipboard' ? 'clipboard' : tab === 'files' ? 'files' : 'launch');
      return true;
    });
    ipcMain.handle('dock:open-main', (_e, moduleId) => {
      collapse(true);
      showMainWindow();
      const target = String(moduleId || 'reminders');
      const winList = BrowserWindow.getAllWindows();
      const mainWin = winList.find(
        (w) => w !== dockWindow && !w.isDestroyed() && String(w.webContents.getURL()).startsWith(appUrl)
      );
      if (mainWin) {
        const sendNav = () => mainWin.webContents.send('desktop:navigate-module', target);
        if (!mainWin.webContents.isLoading()) sendNav();
        else mainWin.webContents.once('did-finish-load', sendNav);
      }
      return true;
    });
    ipcMain.handle('dock:toggle-keep-awake', () => {
      const keepAwake = Boolean(launcher?.toggleKeepAwake?.());
      pushState();
      return { keepAwake };
    });
    ipcMain.handle('dock:drop-files', async (_e, payload) => {
      const paths = Array.isArray(payload?.paths)
        ? payload.paths.filter((p) => typeof p === 'string' && p && fs.existsSync(p))
        : [];
      const target = String(payload?.target || 'clipboard');
      if (paths.length === 0) return { ok: false, count: 0 };

      if (target === 'shelf') {
        addShelfPaths(paths);
        mode = 'panel';
        applyBounds();
        pushMode();
        pushState();
        startLeaveWatcher();
        return { ok: true, count: paths.length, routed: 'shelf' };
      }

      if (target === 'compress' || target === 'media') {
        openMainWithFiles?.(target, paths);
        setTimeout(() => collapse(true), 220);
        return { ok: true, count: paths.length, routed: target };
      }

      const serverHandle = getServerHandle();
      if (!serverHandle) return { ok: false, count: 0 };
      let count = 0;
      for (const p of paths) {
        const clip = await serverHandle.saveLocalFileClip(p, { source: 'pc-dock' });
        if (clip) count += 1;
      }
      if (count > 0) pushState();
      return { ok: count > 0, count, routed: 'clipboard' };
    });
    ipcMain.handle('dock:shelf-add', (_e, paths) => {
      const added = addShelfPaths(paths);
      pushState();
      return { ok: true, added, total: shelfItems.length };
    });
    ipcMain.handle('dock:shelf-remove', (_e, id) => {
      shelfItems = shelfItems.filter((it) => it.id !== id);
      saveShelf();
      pushState();
      return { ok: true };
    });
    ipcMain.handle('dock:shelf-clear', () => {
      shelfItems = [];
      saveShelf();
      pushState();
      return { ok: true };
    });
    ipcMain.on('dock:shelf-drag-one', async (event, id) => {
      const item = shelfItems.find((it) => it.id === id);
      if (!item || !fs.existsSync(item.path)) return;
      isDraggingOut = true;
      if (dragOutResetTimer) clearTimeout(dragOutResetTimer);
      dragOutResetTimer = setTimeout(() => { isDraggingOut = false; }, 1500);
      const icon = await resolveDragIcon(item.path);
      try {
        event.sender.startDrag({ file: item.path, icon });
      } catch {
        isDraggingOut = false;
      }
    });
    ipcMain.on('dock:shelf-drag-all', async (event) => {
      const validPaths = shelfItems.map((it) => it.path).filter((p) => fs.existsSync(p));
      if (validPaths.length === 0) return;
      isDraggingOut = true;
      if (dragOutResetTimer) clearTimeout(dragOutResetTimer);
      dragOutResetTimer = setTimeout(() => { isDraggingOut = false; }, 1500);
      const icon = await resolveDragIcon(validPaths[0]);
      try {
        event.sender.startDrag({ file: validPaths[0], files: validPaths, icon });
      } catch {
        isDraggingOut = false;
      }
    });
    ipcMain.handle('dock:shelf-zip', async () => {
      const validPaths = shelfItems.map((it) => it.path).filter((p) => fs.existsSync(p));
      if (validPaths.length === 0) return { ok: false, error: '暂存架是空的' };
      try {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
        const outPath = path.join(app.getPath('desktop'), `暂存打包_${stamp}.zip`);
        const res = await createZipFromPaths(validPaths, outPath);
        showSimpleNotification?.('暂存文件已打包', `${path.basename(outPath)}（${res.fileCount} 个文件）`, () =>
          shell.showItemInFolder(outPath)
        );
        return { ok: true, zipPath: outPath, fileName: path.basename(outPath), fileCount: res.fileCount };
      } catch (err) {
        return { ok: false, error: err?.message || '打包失败' };
      }
    });
    ipcMain.handle('dock:shelf-send-phone', async () => {
      const serverHandle = getServerHandle();
      if (!serverHandle) return { ok: false, count: 0 };
      let count = 0;
      for (const item of shelfItems) {
        if (!item.isDir && fs.existsSync(item.path)) {
          const clip = await serverHandle.saveLocalFileClip(item.path, { source: 'pc-shelf' });
          if (clip) count += 1;
        }
      }
      if (count > 0) pushState();
      return { ok: count > 0, count };
    });
    ipcMain.handle('dock:window-topmost', () => {
      captureForegroundWindow();
      const targetHwnd = lastExternalWindow?.hwnd;
      if (!targetHwnd) return { ok: false, error: '没有可控制的窗口' };
      const res = windowManager?.toggleTopmost?.(targetHwnd) || { ok: false };
      if (res.ok && lastExternalWindow) {
        lastExternalWindow = { ...lastExternalWindow, isTopmost: res.topmost };
        pushState();
      }
      return res;
    });
    ipcMain.handle('dock:window-opacity', () => {
      captureForegroundWindow();
      const targetHwnd = lastExternalWindow?.hwnd;
      if (!targetHwnd) return { ok: false, error: '没有可控制的窗口' };
      const cur = Number(lastExternalWindow.opacity) || 100;
      const nextOpacity = cur >= 95 ? 78 : cur >= 70 ? 55 : 100;
      const res = windowManager?.setWindowOpacity?.(targetHwnd, nextOpacity) || { ok: false };
      if (res.ok && lastExternalWindow) {
        lastExternalWindow = { ...lastExternalWindow, opacity: res.opacity };
        pushState();
      }
      return res;
    });
    ipcMain.handle('dock:window-rescue', () => {
      const res = windowManager?.rescueAllOffscreenWindows?.() || { ok: false, count: 0 };
      showSimpleNotification?.(
        res.count > 0 ? `已拉回 ${res.count} 个窗口` : '没有跑出屏幕的窗口',
        res.count > 0 ? (res.rescuedTitles || []).slice(0, 3).join('、') : '所有窗口都在可见范围内'
      );
      return res;
    });
    ipcMain.handle('dock:window-click-through', () => {
      captureForegroundWindow();
      const targetHwnd = lastExternalWindow?.hwnd;
      if (!targetHwnd) return { ok: false, error: '没有可控制的窗口' };
      const res = windowManager?.toggleClickThrough?.(targetHwnd) || { ok: false };
      if (res.ok && lastExternalWindow) {
        lastExternalWindow = { ...lastExternalWindow, isClickThrough: Boolean(res.clickThrough) };
      }
      pushState();
      onStatusChanged?.();
      return res;
    });
    ipcMain.handle('dock:window-restore-click-through', (_e, hwnd) => {
      const res = hwnd
        ? windowManager?.disableClickThrough?.(String(hwnd))
        : windowManager?.restoreAllClickThrough?.();
      pushState();
      onStatusChanged?.();
      return res || { ok: false };
    });
    ipcMain.handle('dock:desktop-peek', () => {
      const res = windowManager?.toggleDesktopPeek?.() || { ok: false };
      if (res.action === 'empty') {
        showSimpleNotification?.('没有可收起的窗口', '桌面已经是空的了');
      }
      pushState();
      onStatusChanged?.();
      return res;
    });
    ipcMain.handle('dock:dimmer-toggle', () => {
      const state = dimmerManager?.toggle?.() || { enabled: false, level: 35 };
      pushState();
      onStatusChanged?.();
      return state;
    });
    ipcMain.handle('dock:dimmer-level', (_e, level) => {
      const state = dimmerManager?.setLevel?.(level) || { enabled: false, level: 35 };
      pushState();
      return state;
    });
    ipcMain.handle('dock:paste-to-file', async () => {
      if (!pasteToFileManager) return { ok: false };
      collapse(true);
      return pasteToFileManager.pasteNow({ target: 'desktop' });
    });
    ipcMain.handle('dock:pin-image', (_e, clipId) => {
      if (!pinImageManager) return { ok: false };
      return pinImageManager.pinFromClipboardOrClip(clipId || '');
    });
    ipcMain.handle('dock:drop-text', (_e, text) => {
      const serverHandle = getServerHandle();
      if (!serverHandle) return { ok: false };
      const res = serverHandle.saveTextClip(String(text || ''), { source: 'pc-dock' });
      if (res?.clip) pushState();
      return { ok: Boolean(res?.clip) };
    });
    ipcMain.on('dock:drag-start', () => {
      isDraggingPos = true;
      const cursor = screen.getCursorScreenPoint();
      dragDisplay = screen.getDisplayNearestPoint(cursor);
      dragStartCursorY = cursor.y;
      dragStartRatio = config.yRatio;
    });
    ipcMain.on('dock:drag-move', () => {
      if (!isDraggingPos) return;
      const cursor = screen.getCursorScreenPoint();
      const display = dragDisplay || screen.getDisplayNearestPoint(cursor);
      const { workArea } = display;
      const deltaY = cursor.y - dragStartCursorY;
      const nextRatio = Math.min(
        0.88,
        Math.max(0.08, Number((dragStartRatio + deltaY / Math.max(200, workArea.height)).toFixed(4)))
      );
      const midX = workArea.x + workArea.width / 2;
      const nextEdge = cursor.x < midX ? 'left' : 'right';
      config = { ...config, edge: nextEdge, yRatio: nextRatio };
      applyBounds();
      pushMode();
    });
    ipcMain.on('dock:drag-end', () => {
      if (!isDraggingPos) return;
      isDraggingPos = false;
      dragDisplay = null;
      const serverHandle = getServerHandle();
      if (serverHandle?.updateSettings) {
        serverHandle.updateSettings({ dock: { ...config } });
      }
      onStatusChanged?.();
    });
  }

  return {
    start,
    stop,
    destroy,
    refresh,
    applySettings,
    registerIpc,
    toggleEnabled,
    isEnabled: () => Boolean(config.enabled),
  };
}

module.exports = { createDockManager };
