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
  const events = ['display-added', 'display-removed', 'display-metrics-changed'];
  const windows = new Map();
  let enabled = false, level = DEFAULT_DIMMER_LEVEL, pending;
  const getState = () => ({ enabled, level });

  function close(key) {
    const win = windows.get(key);
    windows.delete(key);
    if (win && !win.isDestroyed()) {
      try { win.destroy(); }
      catch { try { win.hide(); } catch { /* already closing */ } }
    }
  }

  function destroy() {
    enabled = false;
    clearTimeout(pending);
    for (const event of events) screen?.removeListener(event, schedule);
    for (const key of windows.keys()) close(key);
  }

  async function applyMaskLevel(win) {
    const alpha = (level / 100).toFixed(3);
    await win.webContents.executeJavaScript(
      `(() => { const m = document.getElementById('mask'); if (m) m.style.backgroundColor = 'rgba(18, 11, 4, ${alpha})'; })();`,
      true
    );
  }

  function createOverlay(key, bounds) {
    const win = new BrowserWindow({
      ...bounds,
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
      webPreferences: { contextIsolation: true, nodeIntegration: false, spellcheck: false },
    });
    windows.set(key, win);
    const current = () => windows.get(key) === win;
    const fail = () => { if (current()) setEnabled(false); };
    win.once('closed', fail);
    win.once('unresponsive', fail);
    win.webContents.once('render-process-gone', fail);
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, 'pop-up-menu');
    win.loadFile(path.join(electronDir, 'dimmer.html')).then(async () => {
      if (!current()) return;
      await applyMaskLevel(win);
      if (current() && !win.isDestroyed()) win.showInactive();
    }).catch(fail);
  }

  function reconcile() {
    try {
      const displays = new Map(screen.getAllDisplays().map(({id, bounds, scaleFactor}) =>
        [JSON.stringify([id, bounds, scaleFactor]), bounds]));
      for (const key of windows.keys()) if (!displays.has(key)) close(key);
      for (const [key, bounds] of displays) if (!windows.has(key)) createOverlay(key, bounds);
    } catch {
      // Prefer no mask to an overlay we can't update or dismiss.
      destroy();
    }
  }

  function schedule() {
    clearTimeout(pending);
    pending = setTimeout(() => {
      if (!enabled) return;
      reconcile();
      if (!enabled) onChanged?.(getState());
    }, 60);
  }

  function setEnabled(next) {
    if (!!next === enabled) return getState();
    if (next) {
      enabled = true;
      for (const event of events) screen?.on(event, schedule);
      reconcile();
    } else destroy();
    onChanged?.(getState());
    return getState();
  }

  function setLevel(percent) {
    const next = clampDimmerLevel(percent);
    if (next === level) return getState();
    level = next;
    for (const [key, win] of windows) applyMaskLevel(win).catch(() => {
      if (windows.get(key) === win) setEnabled(false);
    });
    onChanged?.(getState());
    return getState();
  }

  return { getState, toggle: () => setEnabled(!enabled), setEnabled, setLevel, destroy };
}

module.exports = {
  createDimmerManager,
  clampDimmerLevel,
  DEFAULT_DIMMER_LEVEL,
  MIN_DIMMER_LEVEL,
  MAX_DIMMER_LEVEL,
};
