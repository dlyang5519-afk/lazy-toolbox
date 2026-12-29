const fs = require('node:fs');
const path = require('node:path');

function createLauncherManager({
  app,
  BrowserWindow,
  globalShortcut,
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

  let hotkeyStatus = {
    launcherHotkey: 'Alt+Q',
    launcherRegistered: false,
    clipboardHotkey: 'Alt+V',
    clipboardRegistered: false,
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
      clips: serverHandle ? serverHandle.getDesktopClips() : [],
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

    // Refresh live open windows and recent files asynchronously
    windowManager
      .listOpenWindows()
      .then((windows) => {
        if (launcherWindow && !launcherWindow.isDestroyed() && launcherReady) {
          launcherWindow.webContents.send('launcher:data', { windows });
        }
      })
      .catch(() => {});

    recentFilesManager
      .getRecentFiles(30)
      .then((recentFiles) => {
        if (launcherWindow && !launcherWindow.isDestroyed() && launcherReady) {
          launcherWindow.webContents.send('launcher:data', { recentFiles });
        }
      })
      .catch(() => {});

    if (appIndexer && appIndexer.isStale()) {
      appIndexer
        .getApps(false)
        .then((apps) => {
          if (launcherWindow && !launcherWindow.isDestroyed() && launcherReady) {
            launcherWindow.webContents.send('launcher:data', { apps });
          }
        })
        .catch(() => {});
    }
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

  function getCurrentHotkeys() {
    return hotkeyManager ? hotkeyManager.getStatus() : hotkeyStatus;
  }

  function registerHotkeys(settings) {
    if (hotkeyManager) {
      hotkeyStatus = hotkeyManager.getStatus();
      return hotkeyStatus;
    }
    return hotkeyStatus;
  }

  async function resolveDragIcon(filePath) {
    try {
      const icon = await app.getFileIcon(filePath, { size: 'normal' });
      if (icon && !icon.isEmpty()) return icon;
    } catch {
      // ignore
    }
    const fallback = getIconPath();
    if (fallback && fs.existsSync(fallback)) {
      const img = nativeImage.createFromPath(fallback);
      if (!img.isEmpty()) return img;
    }
    return null;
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
      if (!filePath || !fs.existsSync(filePath)) return { ok: false };
      hide();
      if (payload?.reveal) {
        shell.showItemInFolder(filePath);
        return { ok: true };
      }
      const err = await shell.openPath(filePath);
      return { ok: !err, error: err || undefined };
    });
    ipcMain.on('launcher:start-file-drag', async (event, filePath) => {
      if (!filePath || !fs.existsSync(filePath)) return;
      const icon = await resolveDragIcon(filePath);
      if (!icon) return;
      try {
        event.sender.startDrag({ file: filePath, icon });
      } catch (err) {
        console.warn('[launcher] startDrag file failed:', err?.message || err);
      }
    });
    ipcMain.on('launcher:start-clip-drag', async (event, clipId) => {
      const serverHandle = getServerHandle();
      if (!serverHandle || !clipId) return;
      const clip = serverHandle.getClips().find((c) => c.id === clipId);
      if (!clip || !clip.storedName) return;
      const filePath = path.join(serverHandle.getUploadsDir(), path.basename(clip.storedName));
      if (!fs.existsSync(filePath)) return;
      let icon = null;
      if (clip.kind === 'image') {
        const img = nativeImage.createFromPath(filePath);
        if (!img.isEmpty()) icon = img.resize({ width: 64 });
      }
      if (!icon) icon = await resolveDragIcon(filePath);
      if (!icon) return;
      try {
        event.sender.startDrag({ file: filePath, icon });
      } catch (err) {
        console.warn('[launcher] startDrag clip failed:', err?.message || err);
      }
    });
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
    ipcMain.handle('launcher:copy-clip', (_e, payload) => {
      const serverHandle = getServerHandle();
      if (!serverHandle || !payload?.id) return false;
      const clip = serverHandle.getClips().find((c) => c.id === payload.id);
      if (!clip) return false;
      if (clip.kind === 'text') {
        const text = payload.clean ? clipboardSync.cleanClipText(clip.text) : clip.text;
        clipboardSync.writeText(text);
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
      hide();
      return true;
    });
    ipcMain.handle('launcher:copy-merged-clips', (_e, payload) => {
      const serverHandle = getServerHandle();
      const ids = Array.isArray(payload?.ids) ? payload.ids : [];
      if (!serverHandle || ids.length === 0) return false;
      const all = serverHandle.getClips();
      const parts = [];
      for (const id of ids) {
        const clip = all.find((c) => c.id === id);
        if (clip && clip.kind === 'text' && clip.text) {
          parts.push(payload.clean ? clipboardSync.cleanClipText(clip.text) : clip.text);
        }
      }
      if (parts.length === 0) return false;
      clipboardSync.writeText(parts.join('\n\n'));
      hide();
      return true;
    });
    ipcMain.handle('launcher:pin-clip', (_e, payload) => {
      const serverHandle = getServerHandle();
      if (!serverHandle || !payload?.id) return [];
      serverHandle.togglePinClip(payload.id, Boolean(payload.pinned));
      return serverHandle.getDesktopClips();
    });
    ipcMain.handle('launcher:delete-clip', (_e, id) => {
      const serverHandle = getServerHandle();
      if (!serverHandle || !id) return [];
      serverHandle.deleteClipById(id);
      return serverHandle.getDesktopClips();
    });
    ipcMain.handle('launcher:create-quick-reminder', (_e, payload) => {
      const serverHandle = getServerHandle();
      if (!serverHandle || !payload?.title) return { ok: false };
      const rem = serverHandle.createQuickReminder({
        title: payload.title,
        targetDate: payload.targetDate,
        time: payload.time,
      });
      return { ok: true, reminder: rem };
    });
    ipcMain.handle('launcher:quick-log-water', () => {
      const serverHandle = getServerHandle();
      if (!serverHandle) return { ok: false };
      const result = serverHandle.logWaterQuick(1);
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
    registerHotkeys,
    getHotkeyStatus: getCurrentHotkeys,
    isKeepAwake,
    toggleKeepAwake,
    registerIpc,
    destroy,
  };
}

module.exports = { createLauncherManager };
