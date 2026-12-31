const path = require('node:path');

const { startGuard: forkGuard } = require('./window-guard.cjs');
const TOP = 8, PASS = 0x20, LAYER = 0x80000, ALPHA = 2;
const OWNER = 'LazyToolbox.Click.Owner.1', STATE = 'LazyToolbox.Click.Snapshot.1';
const CLAIM = 'LazyToolbox.Click.Pending.1';
const MANUAL = 'LazyToolbox.Opacity.Alpha.1';
const TEMP_ALPHA = Math.round(255 * 0.72);
let pinyinFn;
function buildPinyinKeys(text) {
  const s = String(text || '').trim();
  if (!s) return { pinyinFull: '', pinyinInitials: '' };
  try {
    pinyinFn ||= require('pinyin-pro').pinyin;
    const full = pinyinFn(s, { toneType: 'none', type: 'string', nonZh: 'consecutive' })
      .replace(/\s+/g, '')
      .toLowerCase();
    const initials = pinyinFn(s, {
      toneType: 'none',
      pattern: 'first',
      type: 'string',
      nonZh: 'consecutive',
    })
      .replace(/\s+/g, '')
      .toLowerCase();
    return { pinyinFull: full, pinyinInitials: initials };
  } catch {
    return { pinyinFull: '', pinyinInitials: '' };
  }
}

const SKIP_TITLES = new Set([
  'Program Manager',
  'Windows Input Experience',
  'Microsoft Text Input Application',
  'Settings',
]);

const DESKTOP_CLASSES = new Set([
  'Progman',
  'WorkerW',
  'Shell_TrayWnd',
  'Shell_SecondaryTrayWnd',
]);

function physicalArea(screen, display) {
  const area = display.workArea;
  if (screen.dipToScreenRect) return screen.dipToScreenRect(null, area);
  const scale = display.scaleFactor || 1;
  const origin = screen.dipToScreenPoint?.({ x: area.x, y: area.y }) ||
    { x: Math.round(area.x * scale), y: Math.round(area.y * scale) };
  return { ...origin, width: Math.round(area.width * scale), height: Math.round(area.height * scale) };
}

function computePeekAction(snapshot, isStillValidAndMinimized) {
  if (!snapshot || typeof snapshot !== 'object') return 'minimize';
  const wins = Array.isArray(snapshot.windows) ? snapshot.windows : [];
  if (typeof isStillValidAndMinimized === 'function') {
    for (const w of wins) {
      if (isStillValidAndMinimized(w)) return 'restore';
    }
    if (snapshot.savedMainWindow && isStillValidAndMinimized({ isMainWindow: true })) {
      return 'restore';
    }
    return 'minimize';
  }
  return wins.length > 0 || snapshot.savedMainWindow ? 'restore' : 'minimize';
}

function createWindowManager({ app, screen, getMainWindow, win32, startGuard = forkGuard }) {
  const clicks = new Map();
  let guard = null, sweep, peekSnapshot = null, listing = null;
  const iconCache = new Map();
  let titleKeys = new Map();
  // Native calls below are synchronous. Decode before handing the buffer to the next call.
  const textBuffer = Buffer.alloc(2048);
  let api = win32;

  function ensureWin32() {
    if (api !== undefined) return api;
    if (process.platform !== 'win32') return null;
    try {
      const koffi = require('koffi');
      const user32 = koffi.load('user32.dll');
      const kernel32 = koffi.load('kernel32.dll');
      const shell32 = koffi.load('shell32.dll');
      let dwmGetWindowAttribute = null;
      try {
        const dwmapi = koffi.load('dwmapi.dll');
        dwmGetWindowAttribute = dwmapi.func(
          'int32_t __stdcall DwmGetWindowAttribute(void *hwnd, uint32_t dwAttribute, _Out_ uint32_t *pvAttribute, uint32_t cbAttribute)'
        );
      } catch {
        dwmGetWindowAttribute = null;
      }

      const EnumWindowsProc = koffi.proto('int __stdcall EnumWindowsProc(void *hwnd, intptr_t lParam)');
      api = {
        koffi,
        EnumWindowsProc,
        EnumWindows: user32.func('int __stdcall EnumWindows(EnumWindowsProc *cb, intptr_t lParam)'),
        IsWindowVisible: user32.func('int __stdcall IsWindowVisible(void *hwnd)'),
        GetWindowTextLengthW: user32.func('int __stdcall GetWindowTextLengthW(void *hwnd)'),
        GetWindowTextW: user32.func('int __stdcall GetWindowTextW(void *hwnd, uint16_t *buf, int maxCount)'),
        GetWindowLongW: user32.func('int32_t __stdcall GetWindowLongW(void *hwnd, int nIndex)'),
        SetWindowLongW: user32.func('int32_t __stdcall SetWindowLongW(void *hwnd, int nIndex, int32_t dwNewLong)'),
        GetLayeredWindowAttributes: user32.func('int __stdcall GetLayeredWindowAttributes(void *hwnd, _Out_ uint32_t *pcrKey, _Out_ uint8_t *pbAlpha, _Out_ uint32_t *pdwFlags)'),
        SetLayeredWindowAttributes: user32.func('int __stdcall SetLayeredWindowAttributes(void *hwnd, uint32_t crKey, uint8_t bAlpha, uint32_t dwFlags)'),
        SetWindowPos: user32.func('int __stdcall SetWindowPos(void *hwnd, intptr_t hwndInsertAfter, int x, int y, int cx, int cy, uint32_t flags)'),
        GetWindowThreadProcessId: user32.func('uint32_t __stdcall GetWindowThreadProcessId(void *hwnd, _Out_ uint32_t *pid)'),
        IsIconic: user32.func('int __stdcall IsIconic(void *hwnd)'),
        IsHungAppWindow: user32.func('int __stdcall IsHungAppWindow(void *hwnd)'),
        GetWindowInfo: user32.func('int __stdcall GetWindowInfo(void *hwnd, uint32_t *info)'),
        GetPropW: user32.func('uintptr_t __stdcall GetPropW(void *hwnd, const char16_t *name)'),
        SetPropW: user32.func('int __stdcall SetPropW(void *hwnd, const char16_t *name, uintptr_t value)'),
        RemovePropW: user32.func('uintptr_t __stdcall RemovePropW(void *hwnd, const char16_t *name)'),
        GetWindow: user32.func('void *__stdcall GetWindow(void *hwnd, uint32_t uCmd)'),
        ShowWindowAsync: user32.func('int __stdcall ShowWindowAsync(void *hwnd, int nCmdShow)'),
        SetForegroundWindow: user32.func('int __stdcall SetForegroundWindow(void *hwnd)'),
        IsWindow: user32.func('int __stdcall IsWindow(void *hwnd)'),
        GetForegroundWindow: user32.func('void *__stdcall GetForegroundWindow()'),
        GetClassNameW: user32.func('int __stdcall GetClassNameW(void *hwnd, uint16_t *buf, int maxCount)'),
        GetWindowRect: user32.func('int __stdcall GetWindowRect(void *hwnd, int32_t *rect)'),
        MonitorFromWindow: user32.func('void *__stdcall MonitorFromWindow(void *hwnd, uint32_t flags)'),
        GetMonitorInfoW: user32.func('int __stdcall GetMonitorInfoW(void *hMonitor, int32_t *lpmi)'),
        DwmGetWindowAttribute: dwmGetWindowAttribute,
        SHQueryUserNotificationState: shell32.func('int32_t __stdcall SHQueryUserNotificationState(_Out_ int32_t *pquns)'),
        OpenProcess: kernel32.func('void *__stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)'),
        QueryFullProcessImageNameW: kernel32.func('int __stdcall QueryFullProcessImageNameW(void *hProc, uint32_t flags, uint16_t *buf, _Inout_ uint32_t *size)'),
        CloseHandle: kernel32.func('int __stdcall CloseHandle(void *handle)'),
      };
    } catch (err) {
      console.warn('[windows] koffi unavailable, window switcher disabled:', err?.message || err);
      api = null;
    }
    return api;
  }

  function isWindowCloaked(win32, hwnd) {
    if (!win32?.DwmGetWindowAttribute) return false;
    try {
      const val = [0];
      const hr = win32.DwmGetWindowAttribute(hwnd, 14 /* DWMWA_CLOAKED */, val, 4);
      return hr === 0 && val[0] !== 0;
    } catch {
      return false;
    }
  }

  function queryExePath(win32, pid) {
    if (!pid) return '';
    let handle = null;
    try {
      // PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
      handle = win32.OpenProcess(0x1000, 0, pid);
      if (!handle) return '';
      const buf = textBuffer;
      const sizeArr = [1024];
      const ok = win32.QueryFullProcessImageNameW(handle, 0, buf, sizeArr);
      if (!ok || !sizeArr[0]) return '';
      return buf.toString('utf16le', 0, sizeArr[0] * 2);
    } catch {
      return '';
    } finally {
      if (handle) {
        try {
          win32.CloseHandle(handle);
        } catch {
          // ignore
        }
      }
    }
  }

  function getIconForExe(exePath, deadline) {
    if (!exePath) return '';
    if (iconCache.has(exePath)) return iconCache.get(exePath);
    const budget = deadline - Date.now();
    if (budget <= 0) return '';
    if (iconCache.size >= 128) iconCache.delete(iconCache.keys().next().value);
    let timer;
    const pending = Promise.race([
      Promise.resolve().then(() => app.getFileIcon(exePath, { size: 'normal' })),
      new Promise(resolve => { timer = setTimeout(resolve, budget); }),
    ]).then(img => img && !img.isEmpty() ? img.toDataURL() : '').catch(() => '').then(url => {
      clearTimeout(timer);
      if (!url) iconCache.delete(exePath);
      return url;
    });
    iconCache.set(exePath, pending);
    return pending;
  }

  function readWindowText(win32, hwnd) {
    try {
      const len = win32.GetWindowTextLengthW(hwnd);
      if (len <= 0 || len > 512) return '';
      const buf = textBuffer;
      const readLen = win32.GetWindowTextW(hwnd, buf, len + 2);
      return buf.toString('utf16le', 0, Math.max(0, readLen) * 2).trim();
    } catch {
      return '';
    }
  }

  function readWindowClass(win32, hwnd) {
    try {
      const buf = textBuffer;
      const len = win32.GetClassNameW(hwnd, buf, 128);
      return len > 0 ? buf.toString('utf16le', 0, len * 2) : '';
    } catch {
      return '';
    }
  }

  function attributes(hwnd) {
    const key = [0], alpha = [255], flags = [0];
    if (!api.GetLayeredWindowAttributes(hwnd, key, alpha, flags)) return null;
    return { key: key[0], alpha: alpha[0], flags: flags[0] };
  }

  function opacity(attrs) {
    return attrs?.flags & ALPHA ? Math.round(attrs.alpha / 255 * 100) : 100;
  }

  function workAreas() {
    try { return screen.getAllDisplays().map(d => physicalArea(screen, d)); }
    catch { return []; }
  }

  function isRectOffscreen(rect, displays) {
    const [l, t, r, b] = rect;
    if (r <= l || b <= t || !displays.length) return false;
    for (const wa of displays) {
      const ix = Math.min(r, wa.x + wa.width) - Math.max(l, wa.x);
      const iy = Math.min(b, wa.y + wa.height) - Math.max(t, wa.y);
      if (ix >= 40 && iy >= 30) return false;
    }
    return true;
  }

  // Never accept a naked IPC handle. Keep the decimal HWND for Explorer separately.
  function describe(hwnd) {
    if (!hwnd || !api.IsWindow(hwnd)) return null;
    const pid = [0], tid = api.GetWindowThreadProcessId(hwnd, pid);
    const className = readWindowClass(api, hwnd);
    if (!tid || !pid[0] || !className) return null;
    const address = api.koffi.address(hwnd).toString();
    return {
      hwnd: address, pid: pid[0], className, isSelf: pid[0] === process.pid,
      isDesktop: DESKTOP_CLASSES.has(className),
      controlId: [address, pid[0], tid, className].join(':'),
    };
  }

  function target(id) {
    if (id === undefined) {
      const fg = api.GetForegroundWindow();
      const info = describe(fg);
      return info && !info.isSelf && !info.isDesktop ? fg : null;
    }
    const address = /^(\d{1,20}):/.exec(String(id))?.[1];
    if (!address) return null;
    const hwnd = BigInt(address), info = describe(hwnd);
    return info && !info.isSelf && !info.isDesktop && info.controlId === id ? hwnd : null;
  }

  function getForegroundWindowInfo() {
    if (!ensureWin32()) return null;
    try {
      const hwnd = api.GetForegroundWindow(), info = describe(hwnd);
      if (!info) return null;
      const style = api.GetWindowLongW(hwnd, -20);
      return {
        ...info, title: readWindowText(api, hwnd), isTopmost: !!(style & TOP),
        isClickThrough: !!(style & PASS), opacity: opacity(style & LAYER && attributes(hwnd)),
      };
    } catch { return null; }
  }

  // A legitimate zero EXSTYLE is indistinguishable from a failed GetWindowLong.
  function styleOf(hwnd) {
    const info = new Uint32Array(15);
    info[0] = info.byteLength;
    if (!api.GetWindowInfo(hwnd, info)) throw Error('窗口无效');
    return info[10];
  }

  function changeStyle(hwnd, bit, set) {
    const old = styleOf(hwnd);
    if (!!(old & bit) === set) return true;
    api.SetWindowLongW(hwnd, -20, set ? old | bit : old & ~bit);
    return !!(styleOf(hwnd) & bit) === set;
  }

  function setTop(hwnd, top) {
    return api.SetWindowPos(hwnd, top ? -1 : -2, 0, 0, 0, 0, 0x13) && !!(styleOf(hwnd) & TOP) === top;
  }

  function toggleTopmost(id) {
    if (!ensureWin32()) return { ok: false, error: '当前系统不支持' };
    try {
      const hwnd = target(id);
      if (!hwnd) return { ok: false, error: '请先切到要置顶的窗口' };
      const topmost = !(styleOf(hwnd) & TOP);
      if (api.IsHungAppWindow(hwnd) || !setTop(hwnd, topmost)) return { ok: false, error: '置顶切换失败' };
      return { ok: true, topmost, title: readWindowText(api, hwnd), hwnd: api.koffi.address(hwnd).toString() };
    } catch (err) { return { ok: false, error: err?.message || '置顶切换失败' }; }
  }

  function setWindowOpacity(id, percent) {
    if (!ensureWin32()) return { ok: false, error: '当前系统不支持' };
    try {
      const hwnd = target(id);
      if (!hwnd || api.IsHungAppWindow(hwnd)) return { ok: false, error: '请先切到要调整的窗口' };
      const clamped = Math.min(100, Math.max(30, Math.round(Number(percent) || 100)));
      const layered = !!(styleOf(hwnd) & LAYER);
      const before = layered ? attributes(hwnd) : { flags: 0, key: 0 };
      if (!before) return { ok: false, error: '窗口由应用自行合成，已保留原样' };
      const alpha = Math.round(clamped * 255 / 100);
      const stamp = api.GetPropW(hwnd, MANUAL);
      const owned = !layered || (stamp && before.flags === ALPHA && stamp === before.alpha)
        || (clicks.has(id) && (api.GetPropW(hwnd, STATE) & WAS_PLAIN));
      if (owned && clamped === 100 && !clicks.has(id)) {
        if (layered && !changeStyle(hwnd, LAYER, false)) return { ok: false };
        api.RemovePropW(hwnd, MANUAL);
      } else {
        if (owned && !api.SetPropW(hwnd, MANUAL, alpha)) return { ok: false };
        let applied = false;
        try {
          if (!layered && !changeStyle(hwnd, LAYER, true)) return { ok: false };
          applied = api.SetLayeredWindowAttributes(hwnd, before.key, alpha, before.flags | ALPHA);
          if (!applied) return { ok: false, error: '窗口不支持调整透明度' };
        } finally {
          if (!applied && owned && api.GetPropW(hwnd, MANUAL) === alpha) {
            if (!layered) changeStyle(hwnd, LAYER, false);
            if (stamp) api.SetPropW(hwnd, MANUAL, stamp);
            else api.RemovePropW(hwnd, MANUAL);
          }
        }
      }
      return { ok: true, opacity: clamped, title: readWindowText(api, hwnd) };
    } catch (err) { return { ok: false, error: err?.message || '透明度调整失败' }; }
  }

  function rescueWindow(id) {
    if (!ensureWin32() || !id) return { ok: false, error: '窗口无效' };
    try {
      const hwnd = target(id);
      if (!hwnd || api.IsHungAppWindow(hwnd)) return { ok: false, error: '窗口已关闭' };
      if (clicks.has(id) && !disableClickThrough(id).ok) return { ok: false };
      if (api.IsIconic(hwnd) && !api.ShowWindowAsync(hwnd, 9)) return { ok: false };
      if ((styleOf(hwnd) & LAYER) && opacity(attributes(hwnd)) < 80 && !setWindowOpacity(id, 100).ok) return { ok: false };
      const wa = screen ? physicalArea(screen, screen.getPrimaryDisplay()) : { x: 0, y: 0, width: 1280, height: 720 };
      const rect = new Int32Array(4);
      if (!api.GetWindowRect(hwnd, rect)) return { ok: false };
      const rawW = rect[2] - rect[0], rawH = rect[3] - rect[1];
      const w = Math.min(Math.round(wa.width * 0.88), Math.max(420, rawW > 0 ? rawW : 900));
      const h = Math.min(Math.round(wa.height * 0.88), Math.max(320, rawH > 0 ? rawH : 620));
      const x = Math.round(wa.x + (wa.width - w) / 2), y = Math.round(wa.y + (wa.height - h) / 2);
      if (target(id) !== hwnd || !api.SetWindowPos(hwnd, 0, x, y, w, h, 0x4044)) return { ok: false };
      api.SetForegroundWindow(hwnd);
      return { ok: true, title: readWindowText(api, hwnd) };
    } catch (err) { return { ok: false, error: err?.message || '拉回窗口失败' }; }
  }

  function enumerate(visit) {
    let complete = true;
    const cb = api.koffi.register(hwnd => {
      try { return visit(hwnd) !== false ? 1 : 0; }
      catch { complete = false; return 1; }
    }, api.koffi.pointer(api.EnumWindowsProc));
    try { return !!api.EnumWindows(cb, 0) && complete; }
    catch { return false; }
    finally { api.koffi.unregister(cb); }
  }

  function candidates(limit = Infinity, includeMinimized = false) {
    const list = [], displays = workAreas();
    enumerate(hwnd => {
      if (!api.IsWindowVisible(hwnd)) return;
      const minimized = !!api.IsIconic(hwnd);
      if (minimized && !includeMinimized) return;
      const style = api.GetWindowLongW(hwnd, -20);
      if (style & 0x80) return; // WS_EX_TOOLWINDOW
      const title = readWindowText(api, hwnd);
      if (!title || SKIP_TITLES.has(title)) return;
      const info = describe(hwnd);
      if (!info || info.isSelf || info.isDesktop) return;
      const rect = new Int32Array(4);
      const hasRect = !minimized && !!api.GetWindowRect(hwnd, rect);
      list.push({ hwnd, id: info.controlId, pid: info.pid, title, minimized, style,
        rect: hasRect ? rect : null, offscreen: hasRect && isRectOffscreen(rect, displays) });
      return list.length < limit;
    });
    return list;
  }

  function rescueAllOffscreenWindows() {
    if (!ensureWin32()) return { ok: false, count: 0, rescuedTitles: [] };
    const rescuedTitles = [];
    for (const w of candidates()) {
      if (!w.rect || isWindowCloaked(api, w.hwnd) || !target(w.id)) continue;
      if (w.offscreen || ((w.style & LAYER) && opacity(attributes(w.hwnd)) < 60)) {
        if (rescueWindow(w.id).ok) rescuedTitles.push(w.title);
      }
    }
    return { ok: true, count: rescuedTitles.length, rescuedTitles };
  }

  function listOpenWindows() {
    if (!ensureWin32()) return Promise.resolve([]);
    listing ||= collectWindows().finally(() => { listing = null; });
    return listing;
  }

  async function collectWindows() {
    const paths = new Map(), nextKeys = new Map(), result = [];
    const items = candidates(40, true), deadline = Date.now() + 750;
    let cursor = 0;
    async function collect() {
      while (cursor < items.length) {
        const index = cursor++;
        const { id, pid, title, minimized, style, offscreen } = items[index];
        if (!paths.has(pid)) paths.set(pid, queryExePath(api, pid));
        const exePath = paths.get(pid);
        const exeName = exePath ? path.basename(exePath, path.extname(exePath)) : '';
        const icon = await getIconForExe(exePath, deadline);
        const text = title + ' ' + exeName;
        const keys = titleKeys.get(text) || buildPinyinKeys(text);
        nextKeys.set(text, keys);
        result[index] = {
          hwnd: id, title, minimized, offscreen, icon, exeName, isTopmost: !!(style & TOP),
          ...keys,
        };
      }
    }
    await Promise.all(Array.from({ length: Math.min(16, items.length) }, collect));
    titleKeys = nextKeys; // At most the last 40 rows.
    return result;
  }

  function focusWindow(id) {
    if (!ensureWin32() || !id) return { ok: false };
    try {
      const hwnd = target(id);
      if (!hwnd) return { ok: false, error: '窗口已关闭' };
      if (api.IsIconic(hwnd) && !api.ShowWindowAsync(hwnd, 9)) return { ok: false };
      return { ok: !!api.SetForegroundWindow(hwnd) };
    } catch (err) { return { ok: false, error: err?.message || '切换失败' }; }
  }

  function isFullscreenAppActive() {
    const win32 = ensureWin32();
    if (!win32) return false;
    try {
      // 1) Windows notification state: 2=QUNS_BUSY, 3=QUNS_RUNNING_D3D_FULL_SCREEN, 4=QUNS_PRESENTATION_MODE
      const stateArr = [0];
      const hr = win32.SHQueryUserNotificationState(stateArr);
      if (hr === 0 && (stateArr[0] === 2 || stateArr[0] === 3 || stateArr[0] === 4)) {
        return true;
      }

      // 2) Fallback: check foreground window bounds against its monitor rcMonitor
      const fg = win32.GetForegroundWindow();
      if (!fg) return false;

      const pidArr = [0];
      win32.GetWindowThreadProcessId(fg, pidArr);
      if (!pidArr[0] || pidArr[0] === process.pid) return false;

      if (DESKTOP_CLASSES.has(readWindowClass(win32, fg))) return false;

      const rect = new Int32Array(4);
      if (!win32.GetWindowRect(fg, rect)) return false;

      // MONITOR_DEFAULTTONEAREST = 2
      const hMon = win32.MonitorFromWindow(fg, 2);
      if (!hMon) return false;

      // MONITORINFO: cbSize(40), rcMonitor(4x int32), rcWork(4x int32), dwFlags(uint32)
      const mi = new Int32Array(10);
      mi[0] = 40;
      if (!win32.GetMonitorInfoW(hMon, mi)) return false;

      const [l, t, r, b] = rect;
      const ml = mi[1];
      const mt = mi[2];
      const mr = mi[3];
      const mb = mi[4];
      return mr > ml && mb > mt && l <= ml + 1 && t <= mt + 1 && r >= mr - 1 && b >= mb - 1;
    } catch {
      return false;
    }
  }

  // Properties belong to the window object, not a reusable HWND. Keep the entire
  // rollback record there so even killing both processes is recoverable on restart.
  const MAGIC = 0x4c420000, WAS_PLAIN = 1 << 10, WAS_TOP = 1 << 11, DIM = 1 << 12;
  function marked(hwnd, owner) {
    return api.GetPropW(hwnd, OWNER) === owner && (api.GetPropW(hwnd, STATE) & 0xffff0000) === MAGIC;
  }

  function restore(id, owner) {
    const hwnd = target(id);
    if (!hwnd) return !marked(BigInt(id.split(':')[0]), owner);
    if (!marked(hwnd, owner)) return true;
    if (api.IsHungAppWindow(hwnd)) return false;
    const state = api.GetPropW(hwnd, STATE);
    if (!changeStyle(hwnd, PASS, false)) return false;
    if (!marked(hwnd, owner)) return true;
    // Retry a failed frame refresh without leaving a transparent window behind.
    const refreshed = api.SetWindowPos(hwnd, 0, 0, 0, 0, 0, 0x37);
    if (!marked(hwnd, owner)) return true;
    if (styleOf(hwnd) & LAYER) {
      const now = attributes(hwnd);
      if (state & WAS_PLAIN) {
        // Keep a later manual opacity adjustment or an application's new color key.
        if (!now || (now.flags === ALPHA && (now.alpha === TEMP_ALPHA || now.alpha === 255))) {
          if (!changeStyle(hwnd, LAYER, false)) return false;
          api.RemovePropW(hwnd, MANUAL);
        }
      } else if (state & DIM) {
        if (!now) return false;
        if (now.alpha === TEMP_ALPHA && now.flags === ((state & 3) | ALPHA)
          && !api.SetLayeredWindowAttributes(hwnd, now.key, (state >> 2) & 255, state & 3)) return false;
      }
    }
    if (!marked(hwnd, owner)) return true;
    if (!(state & WAS_TOP) && (styleOf(hwnd) & TOP) && !setTop(hwnd, false)) return false;
    if (!marked(hwnd, owner)) return true;
    if (!refreshed || (styleOf(hwnd) & PASS)) return false;
    api.RemovePropW(hwnd, STATE);
    api.RemovePropW(hwnd, OWNER);
    return true;
  }

  function recoverClickThrough(owner) {
    if (!ensureWin32()) return { ok: false, count: 0 };
    let count = 0, failures = 0;
    const orphaned = [];
    const complete = enumerate(hwnd => {
      const pid = api.GetPropW(hwnd, OWNER);
      if (!pid || (owner && pid !== owner) || !marked(hwnd, pid)) return;
      if (!owner) {
        try { process.kill(pid, 0); return; }
        catch (err) { if (err.code !== 'ESRCH') return; }
      }
      const info = describe(hwnd);
      if (!info) {
        if (api.IsWindow(hwnd)) failures++;
      } else if (!info.isSelf && !info.isDesktop) orphaned.push({ id: info.controlId, pid });
    });
    for (const entry of orphaned) {
      try { if (restore(entry.id, entry.pid)) { count++; continue; } }
      catch { /* retry on disconnect or next start */ }
      failures++;
    }
    return { ok: complete && !failures, count };
  }

  function release(id) {
    const entry = clicks.get(id);
    if (entry.pending && api.GetPropW(entry.hwnd, CLAIM) === process.pid) api.RemovePropW(entry.hwnd, CLAIM);
    clicks.delete(id);
    if (clicks.size) return;
    clearInterval(sweep);
    sweep = null;
    guard?.then(child => child.stop(), () => {});
    guard = null;
  }

  function getClickThroughWindows() {
    const list = [];
    for (const [id, entry] of clicks) {
      if (entry.pending) continue;
      if (!api.IsWindow(entry.hwnd) || !marked(entry.hwnd, process.pid)) release(id);
      else list.push({ hwnd: id, title: entry.title || '穿透窗口' });
    }
    return list;
  }

  function disableClickThrough(id) {
    const entry = clicks.get(id);
    if (!entry) return { ok: false, error: '恢复穿透失败' };
    try {
      if (!entry.pending && !restore(id, process.pid)) return { ok: false, error: '恢复穿透失败' };
      release(id);
      return { ok: true, clickThrough: false, title: entry.title };
    } catch (err) { return { ok: false, error: err?.message || '恢复穿透失败' }; }
  }

  function restoreAllClickThrough() {
    let count = 0;
    for (const id of clicks.keys()) if (disableClickThrough(id).ok) count++;
    return { ok: !clicks.size, count };
  }

  function applyClick(hwnd) {
    const style = styleOf(hwnd);
    if ((style & PASS) || api.GetPropW(hwnd, OWNER) || api.IsHungAppWindow(hwnd)) return false;
    const before = style & LAYER ? attributes(hwnd) : { key: 0, alpha: 255, flags: 0 };
    const dim = before && opacity(before) >= 95;
    const state = MAGIC | (style & TOP ? WAS_TOP : 0) | (style & LAYER ? 0 : WAS_PLAIN)
      | (dim ? DIM : 0) | (before?.flags || 0) | ((before?.alpha || 0) << 2);
    if (!api.SetPropW(hwnd, STATE, state)) return false;
    if (!api.SetPropW(hwnd, OWNER, process.pid)) {
      api.RemovePropW(hwnd, STATE);
      return false;
    }
    if (!marked(hwnd, process.pid) || !changeStyle(hwnd, LAYER, true)) return false;
    if (!marked(hwnd, process.pid)) return false;
    if (dim && !api.SetLayeredWindowAttributes(hwnd, before.key, TEMP_ALPHA, before.flags | ALPHA)) return false;
    if (!marked(hwnd, process.pid) || (!(style & TOP) && !setTop(hwnd, true))) return false;
    return marked(hwnd, process.pid) && changeStyle(hwnd, PASS, true)
      && marked(hwnd, process.pid) && api.SetWindowPos(hwnd, 0, 0, 0, 0, 0, 0x37)
      && marked(hwnd, process.pid) && !!(styleOf(hwnd) & PASS);
  }

  async function setClickThrough(id, enabled) {
    if (!ensureWin32()) return { ok: false, error: '当前系统不支持' };
    if (!enabled) return disableClickThrough(id);
    let entry;
    try {
      const hwnd = target(id);
      if (!hwnd) return { ok: false, error: '请先切到要穿透的窗口' };
      id ??= describe(hwnd).controlId;
      const existing = clicks.get(id);
      if (existing) return { ok: !existing.pending && marked(hwnd, process.pid), clickThrough: true, hwnd: id };
      if ((styleOf(hwnd) & PASS) || api.IsHungAppWindow(hwnd) || !api.SetPropW(hwnd, CLAIM, process.pid)) {
        return { ok: false, error: '该窗口不支持鼠标穿透' };
      }
      entry = { hwnd, title: readWindowText(api, hwnd) || '当前窗口', pending: true };
      clicks.set(id, entry);
      guard ||= startGuard(() => { guard = null; restoreAllClickThrough(); });
      await guard;
      if (clicks.get(id) !== entry) return { ok: false };
      if (target(id) === hwnd && api.RemovePropW(hwnd, CLAIM) === process.pid) {
        entry.pending = false;
        if (applyClick(hwnd)) {
          // The target can exit without any subsequent tray or dock interaction.
          sweep ||= setInterval(getClickThroughWindows, 60_000);
          sweep.unref?.();
          return { ok: true, clickThrough: true, hwnd: id, title: entry.title };
        }
      }
    } catch { /* Guard startup failure or a vanished target. Roll back any partial writes. */ }
    if (entry && clicks.get(id) === entry) disableClickThrough(id);
    return { ok: false, error: '该窗口不支持鼠标穿透' };
  }

  function toggleClickThrough(id) {
    if (!ensureWin32()) return { ok: false, error: '当前系统不支持' };
    id ??= getForegroundWindowInfo()?.controlId;
    return clicks.has(id) ? disableClickThrough(id) : setClickThrough(id, true);
  }

  function getDesktopPeekState() {
    if (!peekSnapshot) return { active: false, count: 0 };
    const snap = peekSnapshot;
    const mw = getMainWindow?.();
    snap.savedMainWindow = snap.savedMainWindow && mw === snap.main && !mw.isDestroyed() && mw.isMinimized();
    snap.windows = snap.windows.filter(entry => {
      const hwnd = target(entry.id);
      if (!hwnd) return false;
      if (api.IsIconic(hwnd)) {
        entry.pending = false;
        return true;
      }
      // ShowWindowAsync posts to another thread. The tray can refresh immediately.
      return entry.pending && Date.now() - snap.savedAt < 1500;
    });
    const count = snap.windows.length + Number(snap.savedMainWindow);
    if (!count) peekSnapshot = null;
    return { active: count > 0, count };
  }

  function toggleDesktopPeek() {
    if (!ensureWin32()) return { ok: false, error: '当前系统不支持' };
    getDesktopPeekState();
    if (computePeekAction(peekSnapshot) === 'restore') {
      const snap = peekSnapshot;
      let count = 0;
      const failed = [];
      // Restore bottom to top, retaining failed requests for another attempt.
      for (const entry of snap.windows.reverse()) {
        const hwnd = target(entry.id);
        if (!hwnd) continue;
        if (api.ShowWindowAsync(hwnd, 9)) count++;
        else failed.unshift(entry);
      }
      if (snap.savedMainWindow) {
        snap.main.restore();
        snap.savedMainWindow = false;
        count++;
      }
      const fg = snap.foreground && target(snap.foreground);
      if (fg) api.SetForegroundWindow(fg);
      snap.windows = failed;
      if (!failed.length) peekSnapshot = null;
      return { ok: !failed.length, action: 'restored', count };
    }
    const foreground = describe(api.GetForegroundWindow())?.controlId;
    const windows = [];
    for (const { id, hwnd, style, rect } of candidates()) {
      if (isWindowCloaked(api, hwnd) || (api.GetWindow(hwnd, 4) && !(style & 0x40000))) continue;
      if (!rect || rect[2] - rect[0] <= 1 || rect[3] - rect[1] <= 1) continue;
      if (target(id) && api.ShowWindowAsync(hwnd, 6)) windows.push({ id, pending: true });
    }
    const main = getMainWindow?.();
    const savedMainWindow = !!(main && !main.isDestroyed() && main.isVisible() && !main.isMinimized());
    if (savedMainWindow) main.minimize();
    const count = windows.length + Number(savedMainWindow);
    if (count) peekSnapshot = { windows, main, savedMainWindow, foreground, savedAt: Date.now() };
    return { ok: true, action: count ? 'minimized' : 'empty', count };
  }

  return {
    supported: () => !!ensureWin32(),
    recoverClickThrough,
    listOpenWindows,
    focusWindow,
    isFullscreenAppActive,
    getForegroundWindowInfo,
    toggleTopmost,
    setWindowOpacity,
    rescueWindow,
    rescueAllOffscreenWindows,
    toggleDesktopPeek,
    getDesktopPeekState,
    setClickThrough,
    toggleClickThrough,
    disableClickThrough,
    restoreAllClickThrough,
    getClickThroughWindows,
  };
}

module.exports = { createWindowManager, buildPinyinKeys, physicalArea, computePeekAction };
