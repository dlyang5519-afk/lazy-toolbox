const fs = require('node:fs/promises');
const { dragIcon } = require('./drag-icon.cjs');
const path = require('node:path');

function createLauncherManager({
  app,
  BrowserWindow,
  ipcMain,
  nativeImage,
  nativeTheme,
  powerSaveBlocker,
  screen,
  shell,
  electronDir,
  getIconPath,
  getServerHandle,
  appIndexer,
  windowManager,
  dimmerManager,
  recentFilesManager,
  clipboardSync,
  hotkeyManager,
  pasteToFileManager,
  pinImageManager,
  showMainWindow,
  getMainWindow,
  isQuitting,
  onStatusChanged,
}) {
  const LAUNCHER_WIDTH = 700;
  const LAUNCHER_HEIGHT = 540;

  let launcherWindow = null;
  let launcherReady = false;
  let launcherCurrentTab = 'launch';
  let launcherOpenedAt = 0;
  let pendingLauncherPayload = null;
  let keepAwakeId = null;

  let generation = 0;
  const getCurrentHotkeys = () => hotkeyManager?.getStatus() || {
    launcherHotkey: 'Alt+Q', launcherRegistered: false,
    clipboardHotkey: 'Alt+V', clipboardRegistered: false,
  };

  function isKeepAwake() {
    return keepAwakeId !== null && powerSaveBlocker.isStarted(keepAwakeId);
  }

  function toggleKeepAwake() {
    if (isKeepAwake()) {
      powerSaveBlocker.stop(keepAwakeId);
      keepAwakeId = null;
    } else {
      keepAwakeId = powerSaveBlocker.start('prevent-display-sleep');
    }
    onStatusChanged?.();
    return isKeepAwake();
  }

  function positionWindow() {
    if (!launcherWindow || launcherWindow.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const { workArea } = display;
    const x = Math.round(workArea.x + (workArea.width - LAUNCHER_WIDTH) / 2);
    const y = Math.round(workArea.y + Math.max(24, workArea.height * 0.14));
    launcherWindow.setBounds({ x, y, width: LAUNCHER_WIDTH, height: LAUNCHER_HEIGHT });
  }

  function ensureWindow() {
    if (launcherWindow && !launcherWindow.isDestroyed()) return launcherWindow;
    launcherReady = false;
    launcherWindow = new BrowserWindow({
      width: LAUNCHER_WIDTH,
      height: LAUNCHER_HEIGHT,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      hasShadow: false,
      webPreferences: {
        preload: path.join(electronDir, 'launcher-preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        spellcheck: false,
      },
    });
    launcherWindow.setAlwaysOnTop(true, 'screen-saver');
    launcherWindow.loadFile(path.join(electronDir, 'launcher.html'));
    launcherWindow.webContents.once('did-finish-load', () => {
      launcherReady = true;
      if (pendingLauncherPayload) {
        const payload = pendingLauncherPayload;
        pendingLauncherPayload = null;
        launcherWindow.webContents.send('launcher:open', payload);
        if (payload.recentFiles || payload.windows) launcherWindow.webContents.send('launcher:data', {
          windows: payload.windows, recentFiles: payload.recentFiles,
        });
      }
    });
    launcherWindow.on('blur', () => {
      if (Date.now() - launcherOpenedAt < 180) return;
      if (launcherWindow && !launcherWindow.isDestroyed() && launcherWindow.isVisible()) {
        launcherWindow.hide();
      }
    });
    launcherWindow.on('closed', () => {
      launcherWindow = null;
      launcherReady = false;
    });
    return launcherWindow;
  }

  function hide() {
    if (launcherWindow && !launcherWindow.isDestroyed() && launcherWindow.isVisible()) {
      launcherWindow.hide();
    }
  }

  function open(tab = 'launch') {
    if (isQuitting()) return;
    const serverHandle = getServerHandle();
    const win = ensureWindow();
    launcherCurrentTab = ['clipboard', 'files'].includes(tab) ? tab : 'launch';
    const payload = {
      tab: launcherCurrentTab,
      isDark: nativeTheme.shouldUseDarkColors,
      apps: appIndexer ? appIndexer.getCachedApps() : [],
      clips: [],
      hotkeys: getCurrentHotkeys(),
      keepAwake: isKeepAwake(),
      dimmerEnabled: Boolean(dimmerManager?.getState?.().enabled),
      desktopPeek: windowManager?.getDesktopPeekState?.() || { active: false, count: 0 },
    };
    positionWindow();
    launcherOpenedAt = Date.now();
    if (launcherReady) {
      win.webContents.send('launcher:open', payload);
    } else {
      pendingLauncherPayload = payload;
    }
    win.show();
    win.focus();

    const current = ++generation;
    function update(key, task) {
      task.then(value => {
        if (current !== generation || launcherWindow !== win || win.isDestroyed()) return;
        if (!launcherReady) pendingLauncherPayload[key] = value;
        else win.webContents.send('launcher:data', { [key]: value });
      }).catch(() => {});
    }
    if (serverHandle) update('clips', serverHandle.getDesktopClips());
    update('windows', windowManager.listOpenWindows());
    update('recentFiles', recentFilesManager.getRecentFiles(30));
    if (appIndexer?.isStale()) update('apps', appIndexer.getApps(false));
  }

  function toggle(tab = 'launch') {
    const normalized = ['clipboard', 'files'].includes(tab) ? tab : 'launch';
    if (
      launcherWindow &&
      !launcherWindow.isDestroyed() &&
      launcherWindow.isVisible() &&
      launcherCurrentTab === normalized
    ) {
      hide();
      return;
    }
    open(normalized);
  }

  let drag = 0;
  async function startDrag({ sender }, file, clipId) {
    if (isQuitting() || sender !== launcherWindow?.webContents) return;
    const ticket = ++drag;
    const current = generation;
    try {
      let image = false;
      if (clipId) {
        const server = getServerHandle();
        const clip = await server.getClip(clipId);
        if (!clip?.storedName) return;
        file = path.join(server.getUploadsDir(), path.basename(clip.storedName));
        image = clip.kind === 'image';
      }
      if (!file) return;
      await fs.access(file);
      let icon = await dragIcon(app, nativeImage, file, image);
      if (!icon) {
        const fallback = getIconPath();
        if (!fallback) return;
        icon = nativeImage.createFromBuffer(await fs.readFile(fallback));
      }
      if (ticket === drag && current === generation && !isQuitting() &&
          sender === launcherWindow?.webContents && !icon.isEmpty()) sender.startDrag({ file, icon });
    } catch { /* file removed or gesture cancelled */ }
  }

  function registerIpc() {
    ipcMain.on('launcher:hide', () => hide());
    ipcMain.handle('launcher:refresh-apps', async () => (appIndexer ? appIndexer.getApps(true) : []));
    ipcMain.handle('launcher:launch-app', async (_e, appPath) => {
      hide();
      return appIndexer ? appIndexer.launchApp(appPath) : { ok: false };
    });
    ipcMain.handle('launcher:focus-window', (_e, hwnd) => {
      hide();
      return windowManager.focusWindow(hwnd);
    });
    ipcMain.handle('launcher:get-recent-files', async () => recentFilesManager.getRecentFiles(30));
    ipcMain.handle('launcher:open-recent-file', async (_e, payload) => {
      const filePath = payload?.path;
      if (!filePath || !await fs.stat(filePath).catch(() => null)) return { ok: false };
      hide();
      if (payload?.reveal) {
        shell.showItemInFolder(filePath);
        return { ok: true };
      }
      const err = await shell.openPath(filePath);
      return { ok: !err, error: err || undefined };
    });
    ipcMain.on('launcher:start-file-drag', (event, file) => startDrag(event, file));
    ipcMain.on('launcher:start-clip-drag', (event, id) => startDrag(event, null, id));
    ipcMain.handle('launcher:open-module', (_e, moduleId) => {
      hide();
      showMainWindow();
      const mainWindow = getMainWindow();
      const sendNav = () => {
        const mw = getMainWindow();
        if (mw && !mw.isDestroyed()) {
          mw.webContents.send('desktop:navigate-module', String(moduleId || 'reminders'));
        }
      };
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
        sendNav();
      } else if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.once('did-finish-load', sendNav);
      }
      return true;
    });
    ipcMain.handle('launcher:copy-text', (_e, text) => {
      clipboardSync.writeText(text);
      return true;
    });
    ipcMain.handle('launcher:copy-clip', async (_e, payload) => {
      if (!payload?.id) return false;
      const clip = await getServerHandle()?.getClip(payload.id);
      const copied = await clipboardSync.copyClip(clip, payload.clean, shell);
      if (copied) hide();
      return copied;
    });
    ipcMain.handle('launcher:copy-merged-clips', async (_e, payload) => {
      const serverHandle = getServerHandle();
      const ids = Array.isArray(payload?.ids) ? payload.ids : [];
      if (!serverHandle || ids.length === 0) return false;
      const parts = [];
      for (const clip of await serverHandle.getClipsById(ids)) {
        if (clip && clip.kind === 'text' && clip.text) {
          parts.push(payload.clean ? clipboardSync.cleanClipText(clip.text) : clip.text);
        }
      }
      if (parts.length === 0) return false;
      clipboardSync.writeText(parts.join('\n\n'));
      hide();
      return true;
    });
    ipcMain.handle('launcher:pin-clip', async (_e, payload) => {
      const serverHandle = getServerHandle();
      if (!serverHandle || !payload?.id) return [];
      await serverHandle.togglePinClip(payload.id, Boolean(payload.pinned));
      return serverHandle.getDesktopClips();
    });
    ipcMain.handle('launcher:delete-clip', async (_e, id) => {
      const serverHandle = getServerHandle();
      if (!serverHandle || !id) return [];
      await serverHandle.deleteClipById(id);
      return serverHandle.getDesktopClips();
    });
    ipcMain.handle('launcher:create-quick-reminder', async (_e, payload) => {
      const serverHandle = getServerHandle();
      if (!serverHandle || !payload?.title) return { ok: false };
      const rem = await serverHandle.createQuickReminder({
        title: payload.title,
        targetDate: payload.targetDate,
        time: payload.time,
      });
      return { ok: true, reminder: rem };
    });
    ipcMain.handle('launcher:quick-log-water', async () => {
      const serverHandle = getServerHandle();
      if (!serverHandle) return { ok: false };
      const result = await serverHandle.logWaterQuick(1);
      return { ok: true, ...result };
    });
    ipcMain.handle('launcher:toggle-keep-awake', () => {
      return { keepAwake: toggleKeepAwake() };
    });
    ipcMain.handle('launcher:toggle-topmost', (_e, hwnd) => {
      return windowManager.toggleTopmost(hwnd);
    });
    ipcMain.handle('launcher:rescue-window', (_e, hwnd) => {
      hide();
      return windowManager.rescueWindow(hwnd);
    });
    ipcMain.handle('launcher:rescue-all', () => {
      hide();
      return windowManager.rescueAllOffscreenWindows();
    });
    ipcMain.handle('launcher:toggle-desktop-peek', () => {
      hide();
      const res = windowManager.toggleDesktopPeek?.() || { ok: false };
      onStatusChanged?.();
      return res;
    });
    ipcMain.handle('launcher:toggle-dimmer', () => {
      hide();
      const state = dimmerManager?.toggle?.() || { enabled: false, level: 35 };
      onStatusChanged?.();
      return state;
    });
    ipcMain.handle('launcher:pin-clip-image', (_e, clipId) => {
      hide();
      return pinImageManager?.pinFromClipboardOrClip(clipId || '') || { ok: false };
    });
    ipcMain.handle('launcher:paste-to-file', async () => {
      hide();
      return pasteToFileManager?.pasteNow() || { ok: false };
    });
  }

  function destroy() {
    if (isKeepAwake()) {
      powerSaveBlocker.stop(keepAwakeId);
      keepAwakeId = null;
    }
    if (launcherWindow && !launcherWindow.isDestroyed()) {
      launcherWindow.destroy();
      launcherWindow = null;
    }
  }

  return {
    open,
    toggle,
    hide,
    getHotkeyStatus: getCurrentHotkeys,
    isKeepAwake,
    toggleKeepAwake,
    registerIpc,
    destroy,
  };
}

module.exports = { createLauncherManager };
