const path = require('node:path');

const POPUP_WIDTH = 380;
const POPUP_HEIGHT = 158;
const POPUP_MARGIN = 8;

function createPopupManager({
  BrowserWindow,
  ipcMain,
  nativeTheme,
  screen,
  appUrl,
  electronDir,
  showMainWindow,
  isQuitting,
}) {
  let popupWindow = null;
  let popupReady = false;
  let currentPopupEvent = null;
  const popupQueue = [];
  let popupDismissTimer = null;
  let popupAdvanceTimer = null;
  let popupHovering = false;
  let resolvingSelf = false;

  function clearTimers() {
    if (popupDismissTimer) {
      clearTimeout(popupDismissTimer);
      popupDismissTimer = null;
    }
    if (popupAdvanceTimer) {
      clearTimeout(popupAdvanceTimer);
      popupAdvanceTimer = null;
    }
  }

  function positionWindow() {
    if (!popupWindow || popupWindow.isDestroyed()) return;
    const { workArea } = screen.getPrimaryDisplay();
    const x = Math.round(workArea.x + workArea.width - POPUP_WIDTH - POPUP_MARGIN);
    const y = Math.round(workArea.y + workArea.height - POPUP_HEIGHT - POPUP_MARGIN);
    popupWindow.setBounds({ x, y, width: POPUP_WIDTH, height: POPUP_HEIGHT });
  }

  function ensureWindow() {
    if (popupWindow && !popupWindow.isDestroyed()) return popupWindow;
    popupReady = false;
    popupWindow = new BrowserWindow({
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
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
        preload: path.join(electronDir, 'popup-preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        spellcheck: false,
      },
    });
    popupWindow.setAlwaysOnTop(true, 'screen-saver');
    popupWindow.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
    popupWindow.loadFile(path.join(electronDir, 'reminder-popup.html'));
    popupWindow.webContents.once('did-finish-load', () => {
      popupReady = true;
      if (currentPopupEvent) displayCurrent();
    });
    popupWindow.on('closed', () => {
      popupWindow = null;
      popupReady = false;
    });
    return popupWindow;
  }

  function getTimeoutMs(event) {
    if (!event) return 45_000;
    if (event.isTest || event.type === 'water') return 45_000;
    return 300_000;
  }

  function scheduleAutoDismiss(customMs) {
    if (popupDismissTimer) {
      clearTimeout(popupDismissTimer);
      popupDismissTimer = null;
    }
    if (!currentPopupEvent || popupHovering) return;
    const delay = typeof customMs === 'number' ? customMs : getTimeoutMs(currentPopupEvent);
    popupDismissTimer = setTimeout(() => advance(), delay);
  }

  function displayCurrent() {
    if (!currentPopupEvent) return;
    const win = ensureWindow();
    if (!popupReady) return;
    positionWindow();
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.send('popup:show', {
      event: currentPopupEvent,
      isDark: nativeTheme.shouldUseDarkColors,
      queueCount: popupQueue.length,
    });
    win.showInactive();
    scheduleAutoDismiss();
  }

  function advance() {
    clearTimers();
    popupHovering = false;
    resolvingSelf = false;
    currentPopupEvent = popupQueue.shift() || null;
    if (currentPopupEvent) {
      displayCurrent();
    } else if (popupWindow && !popupWindow.isDestroyed()) {
      popupWindow.hide();
    }
  }

  function isSameEvent(a, b) {
    return Boolean(a && b && a.reminderId === b.reminderId && a.slotKey === b.slotKey);
  }

  function show(event) {
    if (!event || isQuitting()) return;
    if (!event.isTest) {
      if (isSameEvent(currentPopupEvent, event)) return;
      if (popupQueue.some((item) => isSameEvent(item, event))) return;
    }
    if (currentPopupEvent) {
      if (event.isTest) {
        popupQueue.unshift(event);
        advance();
        return;
      }
      popupQueue.push(event);
      if (popupWindow && !popupWindow.isDestroyed() && popupReady) {
        popupWindow.webContents.send('popup:show', {
          event: currentPopupEvent,
          isDark: nativeTheme.shouldUseDarkColors,
          queueCount: popupQueue.length,
        });
      }
      return;
    }
    currentPopupEvent = event;
    displayCurrent();
  }

  function matchesResolved(evt, resolved) {
    if (!evt || !resolved || evt.isTest) return false;
    if (!resolved.reminderId && resolved.type === 'water' && evt.type === 'water') return true;
    if (resolved.reminderId && evt.reminderId === resolved.reminderId) {
      return !resolved.slotKey || evt.slotKey === resolved.slotKey;
    }
    return false;
  }

  function handleResolved(resolved) {
    if (!resolved) return;
    for (let i = popupQueue.length - 1; i >= 0; i--) {
      if (matchesResolved(popupQueue[i], resolved)) popupQueue.splice(i, 1);
    }
    if (!resolvingSelf && currentPopupEvent && matchesResolved(currentPopupEvent, resolved)) {
      advance();
    }
  }

  async function postLocalJson(endpoint, body) {
    const resp = await fetch(`${appUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json().catch(() => ({}));
  }

  function registerIpc() {
    ipcMain.on('popup:hover', (_e, hovering) => {
      popupHovering = Boolean(hovering);
      if (popupHovering) {
        if (popupDismissTimer) {
          clearTimeout(popupDismissTimer);
          popupDismissTimer = null;
        }
      } else if (currentPopupEvent && !popupAdvanceTimer) {
        scheduleAutoDismiss(Math.max(15_000, getTimeoutMs(currentPopupEvent) / 3));
      }
    });

    ipcMain.handle('popup:action', async (_e, payload) => {
      const action = payload?.action;
      if (resolvingSelf || popupAdvanceTimer) return { ok: false };
      const evt = currentPopupEvent;

      if (action === 'dismiss') {
        advance();
        return { ok: true };
      }
      if (action === 'openApp') {
        showMainWindow();
        advance();
        return { ok: true };
      }
      if (!evt) return { ok: false };

      if (action === 'complete') {
        if (evt.isTest) {
          clearTimers();
          popupAdvanceTimer = setTimeout(advance, 800);
          return { ok: true, feedback: '测试成功！平时点这一下就行' };
        }
        resolvingSelf = true;
        try {
          if (evt.type === 'water') {
            const data = await postLocalJson('/api/water/log', { delta: 1 });
            clearTimers();
            popupAdvanceTimer = setTimeout(advance, 750);
            return { ok: true, feedback: `已记 +1 杯（今日 ${data.count ?? 1} 杯）` };
          }
          await postLocalJson(`/api/reminders/${encodeURIComponent(evt.reminderId)}/checkin`, {
            slotKey: evt.slotKey,
            done: true,
          });
          clearTimers();
          popupAdvanceTimer = setTimeout(advance, 750);
          return { ok: true, feedback: evt.type === 'med' ? '已打卡吃药' : '已标记处理' };
        } catch (err) {
          resolvingSelf = false;
          return { ok: false, error: err.message };
        }
      }

      if (action === 'snooze') {
        const minutes = Math.min(Math.max(Number(payload?.minutes) || 10, 1), 120);
        if (evt.isTest) {
          clearTimers();
          popupAdvanceTimer = setTimeout(advance, 800);
          return { ok: true, feedback: `测试：已模拟 ${minutes} 分钟后再提醒` };
        }
        resolvingSelf = true;
        try {
          await postLocalJson(`/api/reminders/${encodeURIComponent(evt.reminderId)}/snooze`, {
            minutes,
            slotKey: evt.slotKey,
          });
          clearTimers();
          popupAdvanceTimer = setTimeout(advance, 750);
          return { ok: true, feedback: `${minutes} 分钟后再提醒` };
        } catch (err) {
          resolvingSelf = false;
          return { ok: false, error: err.message };
        }
      }

      return { ok: false };
    });
  }

  function destroy() {
    clearTimers();
    if (popupWindow && !popupWindow.isDestroyed()) {
      popupWindow.destroy();
      popupWindow = null;
    }
  }

  return { show, handleResolved, registerIpc, destroy };
}

module.exports = { createPopupManager };
