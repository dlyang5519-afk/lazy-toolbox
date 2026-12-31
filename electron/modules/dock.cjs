const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { dragIcon } = require('./drag-icon.cjs');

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

  // A disconnected share is still a valid shelf entry. Probe paths only on use.
  let unreadable = false;
  const loaded = (async () => {
    if (!shelfStorePath) return;
    try {
      const parsed = JSON.parse(await fs.readFile(shelfStorePath, 'utf8'));
      if (!Array.isArray(parsed)) throw Error('shelf.json');
      shelfItems = parsed.filter(it => typeof it?.path === 'string' && path.isAbsolute(it.path))
        .slice(0, MAX_SHELF_ITEMS);
    } catch (err) {
      unreadable = err.code !== 'ENOENT';
    }
  })();
  let shelfQueue = loaded;

  function mutateShelf(edit) {
    shelfQueue = shelfQueue.then(async () => {
      if (unreadable) return { ok: false, added: 0 };
      const next = await edit(shelfItems);
      const added = Math.max(0, next.length - shelfItems.length);
      if (next !== shelfItems) {
        if (shelfStorePath) {
          const tmp = shelfStorePath + '.' + randomUUID() + '.tmp';
          await fs.mkdir(dataDir, { recursive: true });
          try {
            await fs.writeFile(tmp, JSON.stringify(next), { flag: 'wx', flush: true });
            await fs.rename(tmp, shelfStorePath);
          } catch (err) {
            if (err.code !== 'EEXIST') await fs.unlink(tmp).catch(() => {});
            throw err;
          }
        }
        shelfItems = next;
        pushState();
      }
      return { ok: true, added, total: shelfItems.length };
    }).catch(() => ({ ok: false, added: 0, total: shelfItems.length }));
    return shelfQueue;
  }

  function absolutePaths(paths) {
    return Array.isArray(paths) ? paths.filter(p => typeof p === 'string' && path.isAbsolute(p)) : [];
  }

  function addShelfPaths(paths) {
    return mutateShelf(async current => {
      const next = [...current], existing = new Set(current.map(it => it.path));
      for (const p of absolutePaths(paths)) {
        if (next.length >= MAX_SHELF_ITEMS) break;
        if (existing.has(p)) continue;
        const st = await fs.stat(p).catch(() => null);
        if (!st || (!st.isFile() && !st.isDirectory())) continue;
        next.unshift({
          id: 'sh_' + randomUUID(), path: p, name: path.basename(p) || p,
          isDir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, addedAt: Date.now(),
        });
        existing.add(p);
      }
      return next.length === current.length ? current : next;
    });
  }

  async function existingPaths(paths) {
    const list = await Promise.all(paths.map(p => fs.access(p).then(() => p, () => null)));
    return list.filter(Boolean);
  }

  async function sendFiles(paths, source) {
    const server = getServerHandle();
    let count = 0;
    for (const p of paths) {
      try {
        if (await server.saveLocalFileClip(p, { source })) count++;
      } catch { /* A locked item must not suppress later files. */ }
    }
    if (count) pushState();
    return { ok: count > 0, count };
  }

  function captureForegroundWindow() {
    try {
      const fg = windowManager?.getForegroundWindowInfo?.();
      if (fg && !fg.isSelf && !fg.isDesktop && fg.hwnd) {
        lastExternalWindow = {
          hwnd: fg.controlId || fg.hwnd,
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

  let dockWindow = null;
  let ready = false;
  let config = mergeDockConfig(DEFAULT_DOCK);
  let mode = 'collapsed'; // 'collapsed' | 'panel' | 'drop'
  let panelHeight = 320;
  let pinned = false;
  let hiddenByFullscreen = false;
  let isDraggingPos = false;
  let dragStartCursorY = 0;
  let dragStartRatio = 0.42;
  let dragDisplay = null;
  let lastNewClipAt = 0;
  let currentDragKind = 'other';

  let leaveTimer = null;
  let outsideSince = 0;
  let collapseAnimTimer = null;
  let fullscreenTimer = null;
  let dragOutResetTimer = null, routeTimer;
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

  async function buildStatePayload() {
    captureForegroundWindow();
    const serverHandle = getServerHandle();
    await loaded;
    const snap = await serverHandle?.getDockSnapshot?.() || {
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

  let pendingState = false, dirty = false, clipTimer;
  async function pushState() {
    if (!started || !ready || !config.enabled || hiddenByFullscreen || isQuitting()) return;
    if (pendingState) { dirty = true; return; }
    pendingState = true;
    try {
      do {
        dirty = false;
        const win = dockWindow;
        const payload = await buildStatePayload();
        if (started && ready && !hiddenByFullscreen && win === dockWindow && !win.isDestroyed()) {
          win.webContents.send('dock:state', payload);
        }
      } while (dirty && started && ready && config.enabled && !hiddenByFullscreen);
    } catch { /* window or local service closed */ }
    finally { pendingState = false; }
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
    if (pinned || !started || mode === 'collapsed') return;
    leaveTimer = setInterval(() => {
      if (!dockWindow || dockWindow.isDestroyed() || mode === 'collapsed') {
        stopLeaveWatcher();
        return;
      }
      if (pinned || isDraggingPos || dragOutResetTimer) {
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
    const win = dockWindow = new BrowserWindow({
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
    win.loadFile(path.join(electronDir, 'dock.html')).catch(() => {
      if (!win.isDestroyed()) win.destroy();
    });
    win.webContents.once('did-finish-load', () => {
      if (win !== dockWindow || !started || win.isDestroyed()) return;
      ready = true;
      pushState();
      pushMode();
    });
    win.on('closed', () => {
      if (win !== dockWindow) return;
      endDrag();
      isDraggingPos = false;
      dragDisplay = null;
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
    if (!started || !config.enabled || hiddenByFullscreen) return false;
    clearTimeout(routeTimer);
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
    const watch = started && config.enabled && config.hideInFullscreen;
    function check() {
      if (isQuitting() || isDraggingPos || dragOutResetTimer) return;
      const next = !!(watch && windowManager?.isFullscreenAppActive?.());
      if (next === hiddenByFullscreen) return;
      hiddenByFullscreen = next;
      if (next) {
        collapse(true);
        dockWindow?.hide();
      } else if (started && config.enabled) {
        showSafely();
        pushState();
      }
    }
    check();
    if (watch) fullscreenTimer = setInterval(check, 1500);
  }

  function applySettings(settings) {
    const prev = config;
    config = mergeDockConfig(settings?.dock, config);
    if (!started || isQuitting()) return;
    if (isDraggingPos) {
      config.edge = prev.edge;
      config.yRatio = prev.yRatio;
    }
    const enabledChanged = prev.enabled !== config.enabled;
    if (!config.enabled) {
      collapse(true);
      stopFullscreenWatcher();
      endDrag();
      clearTimeout(clipTimer);
      hiddenByFullscreen = isDraggingPos = false;
      dragDisplay = null;
      if (dockWindow && !dockWindow.isDestroyed()) dockWindow.destroy();
    } else {
      if (enabledChanged || prev.hideInFullscreen !== config.hideInFullscreen) startFullscreenWatcher();
      if (enabledChanged || !dockWindow) showSafely();
      if (prev.edge !== config.edge || prev.yRatio !== config.yRatio) applyBounds();
      if (prev.edge !== config.edge) pushMode();
      pushState();
    }
    if (enabledChanged) onStatusChanged?.();
  }

  function refresh(meta = {}) {
    if (!started || isQuitting()) return;
    if (meta && meta.newClipAt) {
      lastNewClipAt = Number(meta.newClipAt) || Date.now();
      clearTimeout(clipTimer);
      if (config.enabled) clipTimer = setTimeout(pushState, 61_000);
    }
    pushState();
  }

  let updates = Promise.resolve();
  function updateConfig(patch) {
    updates = updates.then(async () => {
      const dock = patch ?? { enabled: !config.enabled };
      const server = getServerHandle();
      if (server?.updateSettings) await server.updateSettings({ dock });
      else applySettings({ dock });
      return config;
    }).catch(() => {
      onStatusChanged?.();
      return config;
    });
    return updates;
  }

  async function toggleEnabled() {
    if (!started || isQuitting()) return config.enabled;
    return (await updateConfig()).enabled;
  }

  function endDrag() {
    clearTimeout(dragOutResetTimer);
    dragOutResetTimer = null;
  }

  async function dragOut({ sender }, read) {
    endDrag();
    const ticket = dragOutResetTimer = setTimeout(endDrag, 1500);
    try {
      const { paths, image } = await read();
      const files = await existingPaths(paths);
      if (files.length && ticket === dragOutResetTimer) {
        const icon = await dragIcon(app, nativeImage, files[0], image) || nativeImage.createEmpty();
        if (ticket !== dragOutResetTimer || sender !== dockWindow?.webContents || isQuitting()) return;
        sender.startDrag({ file: files[0], files, icon });
        return;
      }
    } catch { /* Gesture cancelled or file removed. */ }
    if (ticket === dragOutResetTimer) endDrag();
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
      startFullscreenWatcher();
      showSafely();
    }
  }

  function stop() {
    started = false;
    clearTimeout(clipTimer);
    stopLeaveWatcher();
    stopFullscreenWatcher();
    if (collapseAnimTimer) {
      clearTimeout(collapseAnimTimer);
      collapseAnimTimer = null;
    }
    endDrag();
    clearTimeout(routeTimer);
    isDraggingPos = false;
    dragDisplay = null;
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

  const running = new Set();
  function drain() {
    stop();
    return Promise.allSettled([updates, shelfQueue, ...running]);
  }

  function registerIpc() {
    const trusted = e => started && !isQuitting() && !!dockWindow && e.sender === dockWindow.webContents;
    const on = (channel, fn) => ipcMain.on(channel, (e, ...args) => trusted(e) && fn(e, ...args));
    function handle(channel, fn) {
      ipcMain.handle(channel, async (e, ...args) => {
        if (!trusted(e)) return { ok: false };
        const task = fn(e, ...args);
        if (!task?.then) return task;
        running.add(task);
        try { return await task; }
        finally { running.delete(task); }
      });
    }

    handle('dock:get-state', () => buildStatePayload());
    handle('dock:expand', (_e, opts) => expand(opts || {}));
    handle('dock:collapse', (_e, opts) => collapse(Boolean(opts?.force)));
    on('dock:set-height', (_e, h) => {
      const nextH = Math.min(MAX_H, Math.max(MIN_H, Math.round(Number(h) || 320)));
      if (Math.abs(nextH - panelHeight) < 3) return;
      panelHeight = nextH;
      if (mode === 'panel') applyBounds();
    });
    on('dock:set-pinned', (_e, p) => {
      pinned = Boolean(p);
      if (mode !== 'collapsed') startLeaveWatcher();
      pushMode();
      pushState();
    });
    handle('dock:update-config', (_e, patch) => updateConfig(patch || {}));
    handle('dock:copy-clip', async (_e, id) => {
      const clip = id && await getServerHandle()?.getClip(id);
      return { ok: await clipboardSync.copyClip(clip, false, shell), kind: clip?.kind };
    });
    on('dock:start-clip-drag', (event, id) => dragOut(event, async () => {
      const server = getServerHandle();
      const clip = id && await server.getClip(id);
      const paths = clip?.storedName ? [path.join(server.getUploadsDir(), path.basename(clip.storedName))] : [];
      return { paths, image: clip?.kind === 'image' };
    }));
    handle('dock:log-water', async () => {
      const serverHandle = getServerHandle();
      if (!serverHandle) return { ok: false };
      const res = await serverHandle.logWaterQuick(1);
      pushState();
      return { ok: true, ...res };
    });
    handle('dock:checkin-reminder', async (_e, payload) => {
      const serverHandle = getServerHandle();
      if (!serverHandle || !payload?.reminderId || !payload?.slotKey) return { ok: false };
      const updated = await serverHandle.checkinReminderSlot(payload.reminderId, payload.slotKey);
      pushState();
      return { ok: Boolean(updated) };
    });
    handle('dock:open-launcher', (_e, tab) => {
      collapse(true);
      launcher?.open(tab === 'clipboard' ? 'clipboard' : tab === 'files' ? 'files' : 'launch');
      return true;
    });
    handle('dock:open-main', (_e, moduleId) => {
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
    handle('dock:toggle-keep-awake', () => {
      const keepAwake = Boolean(launcher?.toggleKeepAwake?.());
      pushState();
      return { keepAwake };
    });
    handle('dock:drop-files', async (_e, payload) => {
      const paths = absolutePaths(payload?.paths);
      const target = String(payload?.target || 'clipboard');
      if (!paths.length) return { ok: false, count: 0 };
      if (target === 'shelf') {
        const { added } = await addShelfPaths(paths);
        if (added && mode === 'drop') expand({ mode: 'panel' });
        return { ok: added > 0, count: added, routed: 'shelf' };
      }
      if (target === 'compress' || target === 'media') {
        const count = await openMainWithFiles?.(target, paths) || 0;
        if (count && started && mode === 'drop') {
          clearTimeout(routeTimer);
          routeTimer = setTimeout(() => collapse(true), 220);
        }
        return { ok: count > 0, count, routed: target };
      }
      return { ...await sendFiles(paths, 'pc-dock'), routed: 'clipboard' };
    });
    handle('dock:shelf-add', (_e, paths) => addShelfPaths(paths));
    handle('dock:shelf-remove', (_e, id) => mutateShelf(items => items.filter(it => it.id !== id)));
    handle('dock:shelf-clear', () => mutateShelf(() => []));
    function dragShelf(event, id) {
      return dragOut(event, async () => {
        await shelfQueue;
        return { paths: shelfItems.filter(it => id === undefined || it.id === id).map(it => it.path) };
      });
    }
    on('dock:shelf-drag-one', (event, id) => id && dragShelf(event, id));
    on('dock:shelf-drag-all', event => dragShelf(event));
    handle('dock:shelf-zip', async () => {
      await shelfQueue;
      const validPaths = await existingPaths(shelfItems.map(it => it.path));
      if (validPaths.length === 0) return { ok: false, error: '暂存架是空的' };
      try {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
        let outPath, res;
        for (let i = 1; ; i++) {
          const suffix = i > 1 ? '_' + i : '';
          outPath = path.join(app.getPath('desktop'), `暂存打包_${stamp}${suffix}.zip`);
          try {
            res = await createZipFromPaths(validPaths, outPath);
            break;
          } catch (err) {
            if (err.code !== 'EEXIST' || err.path !== outPath) throw err;
          }
        }
        showSimpleNotification?.('暂存文件已打包', `${path.basename(outPath)}（${res.fileCount} 个文件）`, () =>
          shell.showItemInFolder(outPath)
        );
        return { ok: true, zipPath: outPath, fileName: path.basename(outPath), fileCount: res.fileCount };
      } catch (err) {
        return { ok: false, error: err?.message || '打包失败' };
      }
    });
    handle('dock:shelf-send-phone', async () => {
      await shelfQueue;
      return sendFiles(shelfItems.filter(it => !it.isDir).map(it => it.path), 'pc-shelf');
    });
    handle('dock:window-topmost', () => {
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
    handle('dock:window-opacity', () => {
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
    handle('dock:window-rescue', () => {
      const res = windowManager?.rescueAllOffscreenWindows?.() || { ok: false, count: 0 };
      showSimpleNotification?.(
        res.count > 0 ? `已拉回 ${res.count} 个窗口` : '没有跑出屏幕的窗口',
        res.count > 0 ? (res.rescuedTitles || []).slice(0, 3).join('、') : '所有窗口都在可见范围内'
      );
      return res;
    });
    handle('dock:window-click-through', async () => {
      captureForegroundWindow();
      const targetHwnd = lastExternalWindow?.hwnd;
      if (!targetHwnd) return { ok: false, error: '没有可控制的窗口' };
      const res = await windowManager?.toggleClickThrough?.(targetHwnd) || { ok: false };
      if (res.ok && lastExternalWindow?.hwnd === targetHwnd) {
        lastExternalWindow = { ...lastExternalWindow, isClickThrough: Boolean(res.clickThrough) };
      }
      pushState();
      onStatusChanged?.();
      return res;
    });
    handle('dock:window-restore-click-through', (_e, hwnd) => {
      const res = hwnd
        ? windowManager?.disableClickThrough?.(String(hwnd))
        : windowManager?.restoreAllClickThrough?.();
      pushState();
      onStatusChanged?.();
      return res || { ok: false };
    });
    handle('dock:desktop-peek', () => {
      const res = windowManager?.toggleDesktopPeek?.() || { ok: false };
      if (res.action === 'empty') {
        showSimpleNotification?.('没有可收起的窗口', '桌面已经是空的了');
      }
      pushState();
      onStatusChanged?.();
      return res;
    });
    handle('dock:dimmer-toggle', () => {
      const state = dimmerManager?.toggle?.() || { enabled: false, level: 35 };
      pushState();
      onStatusChanged?.();
      return state;
    });
    handle('dock:dimmer-level', (_e, level) => {
      const state = dimmerManager?.setLevel?.(level) || { enabled: false, level: 35 };
      pushState();
      return state;
    });
    handle('dock:paste-to-file', async () => {
      if (!pasteToFileManager) return { ok: false };
      collapse(true);
      return pasteToFileManager.pasteNow({ target: 'desktop' });
    });
    handle('dock:pin-image', (_e, clipId) => {
      if (!pinImageManager) return { ok: false };
      return pinImageManager.pinFromClipboardOrClip(clipId || '');
    });
    handle('dock:drop-text', async (_e, text) => {
      const serverHandle = getServerHandle();
      if (!serverHandle) return { ok: false };
      const res = await serverHandle.saveTextClip(String(text || ''), { source: 'pc-dock' });
      if (res?.clip) pushState();
      return { ok: Boolean(res?.clip) };
    });
    on('dock:drag-start', () => {
      isDraggingPos = true;
      const cursor = screen.getCursorScreenPoint();
      dragDisplay = screen.getDisplayNearestPoint(cursor);
      dragStartCursorY = cursor.y;
      dragStartRatio = config.yRatio;
    });
    on('dock:drag-move', () => {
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
      const movedEdge = config.edge !== nextEdge;
      if (!movedEdge && config.yRatio === nextRatio) return;
      config = { ...config, edge: nextEdge, yRatio: nextRatio };
      applyBounds();
      if (movedEdge) pushMode();
    });
    on('dock:drag-end', () => {
      if (!isDraggingPos) return;
      isDraggingPos = false;
      dragDisplay = null;
      updateConfig({ edge: config.edge, yRatio: config.yRatio });
      onStatusChanged?.();
    });
  }

  return {
    start,
    stop,
    drain,
    destroy,
    refresh,
    applySettings,
    registerIpc,
    toggleEnabled,
    isEnabled: () => Boolean(config.enabled),
  };
}

module.exports = { createDockManager };
