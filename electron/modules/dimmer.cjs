const path = require('node:path');

const DEFAULT_DIMMER_LEVEL = 35;
const MIN_DIMMER_LEVEL = 10;
const MAX_DIMMER_LEVEL = 70;

function clampDimmerLevel(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_DIMMER_LEVEL;
  return Math.min(MAX_DIMMER_LEVEL, Math.max(MIN_DIMMER_LEVEL, Math.round(num)));
}

function createDimmerManager({ BrowserWindow, screen, electronDir, onChanged }) {
  let enabled = false;
  let level = DEFAULT_DIMMER_LEVEL;
  let windows = [];
  let listenersAttached = false;

  function applyMaskLevel(win) {
    if (!win || win.isDestroyed()) return;
    const alpha = (level / 100).toFixed(3);
    win.webContents
      .executeJavaScript(
        `(() => { const m = document.getElementById('mask'); if (m) m.style.backgroundColor = 'rgba(18, 11, 4, ${alpha})'; })();`,
        true
      )
      .catch(() => {});
  }

  function createOverlayForDisplay(display) {
    const { x, y, width, height } = display.bounds;
    const win = new BrowserWindow({
      x,
      y,
      width,
      height,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      enableLargerThanScreen: true,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, 'pop-up-menu');
    win.loadFile(path.join(electronDir, 'dimmer.html'));
    win.webContents.once('did-finish-load', () => {
      applyMaskLevel(win);
      if (enabled && !win.isDestroyed()) {
        win.showInactive();
      }
    });
    return win;
  }

  function closeAllWindows() {
    const list = windows;
    windows = [];
    for (const win of list) {
      try {
        if (win && !win.isDestroyed()) win.destroy();
      } catch {
        // ignore
      }
    }
  }

  function rebuildWindows() {
    closeAllWindows();
    if (!enabled) return;
    let displays = [];
    try {
      displays = screen.getAllDisplays();
    } catch {
      displays = [];
    }
    for (const display of displays) {
      try {
        windows.push(createOverlayForDisplay(display));
      } catch {
        // ignore
      }
    }
  }

  const handleDisplayChange = () => {
    if (enabled) rebuildWindows();
  };

  function attachListeners() {
    if (listenersAttached || !screen) return;
    listenersAttached = true;
    screen.on('display-added', handleDisplayChange);
    screen.on('display-removed', handleDisplayChange);
    screen.on('display-metrics-changed', handleDisplayChange);
  }

  function detachListeners() {
    if (!listenersAttached || !screen) return;
    listenersAttached = false;
    screen.removeListener('display-added', handleDisplayChange);
    screen.removeListener('display-removed', handleDisplayChange);
    screen.removeListener('display-metrics-changed', handleDisplayChange);
  }

  function setEnabled(next) {
    const val = Boolean(next);
    if (val === enabled) return getState();
    enabled = val;
    if (enabled) {
      attachListeners();
      rebuildWindows();
    } else {
      closeAllWindows();
      detachListeners();
    }
    onChanged?.(getState());
    return getState();
  }

  function toggle() {
    return setEnabled(!enabled);
  }

  function setLevel(percent) {
    level = clampDimmerLevel(percent);
    if (enabled) {
      for (const win of windows) applyMaskLevel(win);
    }
    onChanged?.(getState());
    return getState();
  }

  function getState() {
    return { enabled, level };
  }

  function destroy() {
    enabled = false;
    closeAllWindows();
    detachListeners();
  }

  return {
    getState,
    toggle,
    setEnabled,
    setLevel,
    destroy,
  };
}

module.exports = {
  createDimmerManager,
  clampDimmerLevel,
  DEFAULT_DIMMER_LEVEL,
  MIN_DIMMER_LEVEL,
  MAX_DIMMER_LEVEL,
};
