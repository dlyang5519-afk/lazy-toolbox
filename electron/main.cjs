const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const {
  app,
  BrowserWindow,
  BaseWindow,
  Menu,
  Notification,
  Tray,
  clipboard,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  powerMonitor,
  powerSaveBlocker,
  screen,
  shell,
} = require('electron');

const { createAppIndexer } = require('./apps.cjs');
const { createAutoStartManager } = require('./modules/autostart.cjs');
const { createClipboardSync, subscribeClipboard } = require('./modules/clipboard-sync.cjs');
const { createPopupManager } = require('./modules/popup.cjs');
const { createWindowManager } = require('./modules/windows.cjs');
const { createRecentFilesManager } = require('./modules/recent-files.cjs');
const { createLauncherManager } = require('./modules/launcher.cjs');
const { createTrayManager } = require('./modules/tray.cjs');
const { createDockManager } = require('./modules/dock.cjs');
const { createHotkeyManager } = require('./modules/hotkeys.cjs');
const { createPasteToFileManager } = require('./modules/paste-to-file.cjs');
const { createPinImageManager } = require('./modules/pin-image.cjs');
const { createDimmerManager } = require('./modules/dimmer.cjs');

const PORT = Number(process.env.PORT) || 3838;
const APP_URL = `http://127.0.0.1:${PORT}`;

let mainWindow = null;
let canShowMain = false, showRequested = false;
let serverHandle = null;
let isQuitting = false;
let drained = false;
let stopNetwork;
let trayManager = null;

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  return;
}

function getPortableDataDir() {
  if (app.isPackaged) {
    return path.join(path.dirname(process.execPath), 'data');
  }
  return path.join(__dirname, '..', 'data');
}

function getIconPath() {
  const candidates = [
    path.join(__dirname, '..', 'assets', 'icon.ico'),
    path.join(path.dirname(process.execPath), '懒人工具箱.ico'),
    path.join(__dirname, '..', 'assets', 'icon.png'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

function showMainWindow() {
  if (isQuitting) return;
  // A second launch can arrive while the worker is still binding the port.
  // Only load the local URL once the service and desktop IPC are both ready.
  if (!canShowMain) {
    showRequested = true;
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function showSimpleNotification(title, body, onClick) {
  try {
    if (!Notification.isSupported()) return;
    const n = new Notification({
      title: title || '懒人工具箱',
      body: body || '',
      icon: getIconPath(),
      silent: false,
    });
    n.on('click', () => {
      if (typeof onClick === 'function') onClick();
      else showMainWindow();
    });
    n.show();
  } catch (err) {
    console.warn('[electron] notification failed:', err.message);
  }
}

function safeHttp(value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {}
}

function openWeb(value) {
  const url = safeHttp(value);
  if (url) shell.openExternal(url.href).catch(() => {});
}

function createWindow() {
  const isDark = nativeTheme.shouldUseDarkColors;
  const win = mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 820,
    minHeight: 580,
    title: '懒人工具箱',
    icon: getIconPath(),
    autoHideMenuBar: true,
    show: false,
    backgroundColor: isDark ? '#191A1D' : '#F3F5F8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      spellcheck: false,
    },
  });

  mainWindow.removeMenu();
  mainWindow.loadURL(APP_URL);
  win.once('ready-to-show', () => {
    if (isQuitting || mainWindow !== win || win.isDestroyed()) return;
    win.show();
    win.focus();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (safeHttp(url)?.origin === APP_URL) return { action: 'allow', overrideBrowserWindowOptions: {
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
    } };
    openWeb(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (safeHttp(url)?.origin === APP_URL) return;
    event.preventDefault();
    openWeb(url);
  });
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

const autoStart = createAutoStartManager({ app, onChanged: () => trayManager?.rebuild() });
const clipboardSync = createClipboardSync({
  clipboard,
  nativeImage,
  subscribe: notify => subscribeClipboard(app, BrowserWindow, notify, BaseWindow),
  getWindow: () => BrowserWindow.getAllWindows()[0],
  getServerHandle: () => serverHandle,
  isQuitting: () => isQuitting,
});
const popupManager = createPopupManager({
  BrowserWindow,
  ipcMain,
  nativeTheme,
  screen,
  appUrl: APP_URL,
  electronDir: __dirname,
  showMainWindow,
  isQuitting: () => isQuitting,
});
const windowManager = createWindowManager({ app, screen, getMainWindow: () => mainWindow });
const recentFilesManager = createRecentFilesManager({ app, shell });
const pasteToFileManager = createPasteToFileManager({
  app,
  clipboard,
  shell,
  electronDir: __dirname,
  windowManager,
  showSimpleNotification,
});
const pinImageManager = createPinImageManager({
  app,
  BrowserWindow,
  clipboard,
  clipboardSync,
  ipcMain,
  nativeImage,
  screen,
  shell,
  electronDir: __dirname,
  getServerHandle: () => serverHandle,
  showSimpleNotification,
});
const hotkeyManager = createHotkeyManager({
  globalShortcut,
  onChanged: () => trayManager?.rebuild(),
});

let appIndexer = null;
let launcher = null;
let dockManager = null;
let dimmerManager = null;

function buildHotkeyHandlers() {
  return {
    launcher: () => launcher?.toggle('launch'),
    clipboard: () => launcher?.toggle('clipboard'),
    pasteFile: () => { pasteToFileManager.pasteNow(); },
    pinImage: () => { pinImageManager.pinFromClipboardOrClip(); },
    topmost: () => {
      const res = windowManager.toggleTopmost();
      if (res.ok) {
        showSimpleNotification(
          res.topmost ? '窗口已置顶' : '已取消置顶',
          res.title || '当前活动窗口'
        );
      } else {
        showSimpleNotification('未置顶窗口', res.error || '请先选中要置顶的窗口');
      }
    },
    desktopPeek: () => {
      const res = windowManager.toggleDesktopPeek();
      dockManager?.refresh();
      trayManager?.rebuild();
      if (!res?.ok) {
        showSimpleNotification('桌面闪现失败', res?.error || '当前系统不支持');
      } else if (res.action === 'empty') {
        showSimpleNotification('没有可收起的窗口', '桌面已经是空的了');
      }
    },
  };
}

const { mimeFor } = require('../server/clipboard.cjs');
const stagedDropTokens = new Map();
const dropTickets = new Map();

function pruneStagedDropTokens() {
  const now = Date.now();
  for (const [key, entry] of dropTickets) {
    if (now - entry.createdAt > 300_000) dropTickets.delete(key);
  }
  for (const [key, entry] of stagedDropTokens.entries()) {
    if (now - entry.createdAt > 60_000) stagedDropTokens.delete(key);
  }
  while (stagedDropTokens.size > 5) {
    const firstKey = stagedDropTokens.keys().next().value;
    if (!firstKey) break;
    stagedDropTokens.delete(firstKey);
  }
}

async function openMainWithFiles(targetModule, filePaths) {
  const validPaths = [];
  for (const p of filePaths) {
    if (typeof p !== 'string' || !p) continue;
    if ((await fs.promises.stat(p).catch(() => null))?.isFile()) validPaths.push(p);
  }
  if (isQuitting || !validPaths.length) return 0;
  pruneStagedDropTokens();
  const token = crypto.randomBytes(12).toString('hex');
  stagedDropTokens.set(token, { targetModule, paths: validPaths, createdAt: Date.now() });

  showMainWindow();
  const sendPayload = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:receive-files', { target: targetModule, token });
    }
  };
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
    sendPayload();
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.once('did-finish-load', sendPayload);
  }
  return validPaths.length;
}

function registerDesktopIpc() {
  ipcMain.handle('desktop:get-auto-launch', () => autoStart.getEnabled());
  ipcMain.handle('desktop:set-auto-launch', (_e, enabled) => autoStart.setEnabled(Boolean(enabled)));
  ipcMain.handle('desktop:get-hotkey-status', () => hotkeyManager.getStatus());
  ipcMain.handle('desktop:paste-clipboard-to-file', () => pasteToFileManager.pasteNow());
  ipcMain.handle('desktop:pin-clipboard-image', (_e, clipId) =>
    pinImageManager.pinFromClipboardOrClip(clipId || '')
  );
  ipcMain.handle('desktop:open-launcher', (_e, tab) => {
    launcher?.open(tab === 'clipboard' ? 'clipboard' : tab === 'files' ? 'files' : 'launch');
    return true;
  });
  ipcMain.handle('desktop:consume-dropped-files', (event, token) => {
    if (event.sender !== mainWindow?.webContents) return [];
    const entry = stagedDropTokens.get(token);
    stagedDropTokens.delete(token);
    if (!entry || Date.now() - entry.createdAt > 60_000) return [];
    pruneStagedDropTokens();
    return entry.paths.map(filePath => {
      const ticket = crypto.randomUUID();
      dropTickets.set(ticket, { filePath, createdAt: Date.now() });
      return { name: path.basename(filePath), ticket,
        mimeType: mimeFor(filePath, true) };
    });
  });
  ipcMain.on('desktop:ignore-clipboard-text', (_e, text) => clipboardSync.ignoreNextText(text));
}

async function quitCleanly() {
  if (isQuitting) return;
  isQuitting = true;
  try {
    const cleanups = [
      () => clipboardSync.stop(), () => windowManager.restoreAllClickThrough(),
      () => dimmerManager?.destroy(), () => stopNetwork?.(), () => dockManager?.drain?.(),
      () => serverHandle?.stop(),
    ];
    for (const cleanup of cleanups) {
      try { await cleanup(); } catch (err) { console.warn('[quit]',err.message); }
    }
  } finally {
    drained = true;
    app.quit();
  }
}

app.setAppUserModelId('cn.lazytoolbox.app');
app.on('second-instance', showMainWindow);

app.whenReady().then(async () => {
  try {
    windowManager.recoverClickThrough();
    const serverEntry = pathToFileURL(path.join(__dirname, 'modules', 'desktop-server.mjs')).href;
    const mod = await import(serverEntry);
    const dataDir = getPortableDataDir();
    const distDir = path.join(__dirname, '..', 'dist');
    const apkPath = path.join(__dirname, '..', 'downloads', 'lazy-toolbox.apk');

    stopNetwork = require('./modules/network-change.cjs').watchAddresses(() => {
      if (!isQuitting) serverHandle?.networkChanged().catch(console.warn);
    });
    serverHandle = await mod.startDesktopServer({
      watchNetwork: Boolean(stopNetwork),
      onExit: () => app.quit(),
      port: PORT,
      takeDrop(ticket) {
        pruneStagedDropTokens();
        const entry = dropTickets.get(ticket);
        dropTickets.delete(ticket);
        return entry?.filePath;
      },
      dataDir,
      distDir,
      apkPath: fs.existsSync(apkPath) ? apkPath : undefined,
      onNativeNotify: (title, body, event) => {
        if (isQuitting) return;
        if (event) popupManager.show(event);
        else showSimpleNotification(title, body);
      },
      onReminderResolved: (resolved) => {
        if (isQuitting) return;
        popupManager.handleResolved(resolved);
        dockManager?.refresh();
      },
      onClipAdded: (clip, meta) => {
        if (isQuitting) return;
        clipboardSync.handleExternalClipAdded(clip, meta);
        dockManager?.refresh({ newClipAt: Date.now() });
      },
      onOpenOnPc: url => { if (!isQuitting) openWeb(url); },
      onSettingsChanged: (next) => {
        if (isQuitting) return;
        clipboardSync.setEnabled(next?.autoSyncClipboard);
        if (!hotkeyManager.matchesSettings(next)) {
          hotkeyManager.registerAll(next, buildHotkeyHandlers());
        }
        dockManager?.applySettings(next);
        trayManager?.rebuild();
      },
    });

    let clockTimer;
    function wake() {
      if (isQuitting) return;
      clipboardSync.refresh();
      serverHandle.wake().catch(err => console.warn('[resume]',err.message));
    }
    powerMonitor.on('resume', wake);
    if (process.platform === 'win32') app.on('browser-window-created', (_, win) => {
      win.hookWindowMessage?.(0x001e, () => { // WM_TIMECHANGE reaches every window
        clearTimeout(clockTimer);
        clockTimer = setTimeout(wake, 50);
      });
    });
    dimmerManager = createDimmerManager({
      BrowserWindow,
      screen,
      electronDir: __dirname,
      onChanged: () => {
        trayManager?.rebuild();
        dockManager?.refresh();
      },
    });
    appIndexer = createAppIndexer({ app, shell, dataDir });
    launcher = createLauncherManager({
      app,
      BrowserWindow,
      ipcMain,
      nativeImage,
      nativeTheme,
      powerSaveBlocker,
      screen,
      shell,
      electronDir: __dirname,
      getIconPath,
      getServerHandle: () => serverHandle,
      appIndexer,
      windowManager,
      dimmerManager,
      recentFilesManager,
      clipboardSync,
      hotkeyManager,
      pasteToFileManager,
      pinImageManager,
      showMainWindow,
      getMainWindow: () => mainWindow,
      isQuitting: () => isQuitting,
      onStatusChanged: () => {
        trayManager?.rebuild();
        dockManager?.refresh();
      },
    });
    dockManager = createDockManager({
      app,
      BrowserWindow,
      ipcMain,
      nativeImage,
      nativeTheme,
      screen,
      shell,
      electronDir: __dirname,
      dataDir,
      appUrl: APP_URL,
      getServerHandle: () => serverHandle,
      windowManager,
      dimmerManager,
      clipboardSync,
      launcher,
      pasteToFileManager,
      pinImageManager,
      showMainWindow,
      openMainWithFiles,
      showSimpleNotification,
      isQuitting: () => isQuitting,
      onStatusChanged: () => trayManager?.rebuild(),
    });
    trayManager = createTrayManager({
      Menu,
      Tray,
      nativeImage,
      getIconPath,
      appUrl: APP_URL,
      getServerHandle: () => serverHandle,
      clipboardSync,
      launcher,
      dockManager,
      dimmerManager,
      pasteToFileManager,
      pinImageManager,
      windowManager,
      autoStart,
      showMainWindow,
      showSimpleNotification,
      onQuit: quitCleanly,
    });

    registerDesktopIpc();
    popupManager.registerIpc();
    launcher.registerIpc();
    dockManager.registerIpc();
    pinImageManager.registerIpc();
    hotkeyManager.registerAll(serverHandle.getSettings(), buildHotkeyHandlers());
    dockManager.start();
    if (!autoStart.isAutoStartLaunch) setTimeout(() => appIndexer?.warmUp(), 1500);

    if (process.argv.includes('--enable-autostart')) {
      autoStart.setEnabled(true);
    }
    canShowMain = true;
    if (showRequested || !autoStart.isAutoStartLaunch) showMainWindow();
    clipboardSync.start(serverHandle.getSettings().autoSyncClipboard);
    trayManager.create();
  } catch (err) {
    if (!serverHandle) await stopNetwork?.();
    console.error('[electron] failed to boot:', err);
    const { dialog } = require('electron');
    dialog.showErrorBox('懒人工具箱启动失败', String(err?.message || err));
    app.quit();
  }
});

app.on('before-quit', event => {
  if (!drained && serverHandle) {
    event.preventDefault();
    void quitCleanly();
    return;
  }
  isQuitting = true;
  clipboardSync.stop();
  windowManager?.restoreAllClickThrough?.();
  dimmerManager?.destroy?.();
  popupManager.destroy();
  dockManager?.destroy();
  pinImageManager?.destroyAll();
  launcher?.destroy();
});

app.on('will-quit', () => {
  try {
    globalShortcut.unregisterAll();
  } catch {
    // ignore
  }
});

app.on('window-all-closed', () => {
  if (drained) app.quit();
});
