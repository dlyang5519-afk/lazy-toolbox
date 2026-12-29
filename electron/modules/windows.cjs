const path = require('node:path');

let pinyinFn = null;
try {
  ({ pinyin: pinyinFn } = require('pinyin-pro'));
} catch {
  pinyinFn = null;
}

function buildPinyinKeys(text) {
  const s = String(text || '').trim();
  if (!s || !pinyinFn) return { pinyinFull: '', pinyinInitials: '' };
  try {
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

/**
 * Enumerates visible top-level Windows apps via koffi (pure standard Win32 GUI APIs).
 * No hooks, no SendInput, no PowerShell, zero AV false-positive patterns.
 */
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

function createWindowManager({ app, screen, getMainWindow }) {
  const layeredByUs = new Set();
  const clickThroughMap = new Map();
  let peekSnapshot = null;
  const iconCache = new Map();
  let api = null;
  let loadAttempted = false;

  function ensureWin32() {
    if (process.platform !== 'win32') return null;
    if (loadAttempted) return api;
    loadAttempted = true;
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

      const EnumWindowsProc = koffi.proto('bool __stdcall EnumWindowsProc(void *hwnd, intptr_t lParam)');
      api = {
        koffi,
        EnumWindowsProc,
        EnumWindows: user32.func('bool __stdcall EnumWindows(EnumWindowsProc *cb, intptr_t lParam)'),
        IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(void *hwnd)'),
        GetWindowTextLengthW: user32.func('int __stdcall GetWindowTextLengthW(void *hwnd)'),
        GetWindowTextW: user32.func('int __stdcall GetWindowTextW(void *hwnd, uint16_t *buf, int maxCount)'),
        GetWindowLongW: user32.func('int32_t __stdcall GetWindowLongW(void *hwnd, int nIndex)'),
        SetWindowLongW: user32.func('int32_t __stdcall SetWindowLongW(void *hwnd, int nIndex, int32_t dwNewLong)'),
        GetLayeredWindowAttributes: user32.func('bool __stdcall GetLayeredWindowAttributes(void *hwnd, _Out_ uint32_t *pcrKey, _Out_ uint8_t *pbAlpha, _Out_ uint32_t *pdwFlags)'),
        SetLayeredWindowAttributes: user32.func('bool __stdcall SetLayeredWindowAttributes(void *hwnd, uint32_t crKey, uint8_t bAlpha, uint32_t dwFlags)'),
        SetWindowPos: user32.func('bool __stdcall SetWindowPos(void *hwnd, intptr_t hwndInsertAfter, int x, int y, int cx, int cy, uint32_t flags)'),
        GetWindowThreadProcessId: user32.func('uint32_t __stdcall GetWindowThreadProcessId(void *hwnd, _Out_ uint32_t *pid)'),
        IsIconic: user32.func('bool __stdcall IsIconic(void *hwnd)'),
        IsZoomed: user32.func('bool __stdcall IsZoomed(void *hwnd)'),
        GetWindow: user32.func('void *__stdcall GetWindow(void *hwnd, uint32_t uCmd)'),
        ShowWindow: user32.func('bool __stdcall ShowWindow(void *hwnd, int nCmdShow)'),
        ShowWindowAsync: user32.func('bool __stdcall ShowWindowAsync(void *hwnd, int nCmdShow)'),
        SetForegroundWindow: user32.func('bool __stdcall SetForegroundWindow(void *hwnd)'),
        BringWindowToTop: user32.func('bool __stdcall BringWindowToTop(void *hwnd)'),
        IsWindow: user32.func('bool __stdcall IsWindow(void *hwnd)'),
        GetForegroundWindow: user32.func('void *__stdcall GetForegroundWindow()'),
        GetClassNameW: user32.func('int __stdcall GetClassNameW(void *hwnd, uint16_t *buf, int maxCount)'),
        GetWindowRect: user32.func('bool __stdcall GetWindowRect(void *hwnd, int32_t *rect)'),
        MonitorFromWindow: user32.func('void *__stdcall MonitorFromWindow(void *hwnd, uint32_t flags)'),
        GetMonitorInfoW: user32.func('bool __stdcall GetMonitorInfoW(void *hMonitor, int32_t *lpmi)'),
        DwmGetWindowAttribute: dwmGetWindowAttribute,
        SHQueryUserNotificationState: shell32.func('int32_t __stdcall SHQueryUserNotificationState(_Out_ int32_t *pquns)'),
        OpenProcess: kernel32.func('void *__stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)'),
        QueryFullProcessImageNameW: kernel32.func('bool __stdcall QueryFullProcessImageNameW(void *hProc, uint32_t flags, uint16_t *buf, _Inout_ uint32_t *size)'),
        CloseHandle: kernel32.func('bool __stdcall CloseHandle(void *handle)'),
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
      handle = win32.OpenProcess(0x1000, false, pid);
      if (!handle) return '';
      const buf = Buffer.alloc(1024 * 2);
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

  async function getIconForExe(exePath) {
    if (!exePath) return '';
    if (iconCache.has(exePath)) return iconCache.get(exePath);
    try {
      const img = await app.getFileIcon(exePath, { size: 'normal' });
      const dataUrl = img && !img.isEmpty() ? img.toDataURL() : '';
      iconCache.set(exePath, dataUrl);
      return dataUrl;
    } catch {
      iconCache.set(exePath, '');
      return '';
    }
  }

  function readWindowText(win32, hwnd) {
    try {
      const len = win32.GetWindowTextLengthW(hwnd);
      if (len <= 0 || len > 512) return '';
      const buf = Buffer.alloc((len + 2) * 2);
      const readLen = win32.GetWindowTextW(hwnd, buf, len + 2);
      return buf.toString('utf16le', 0, Math.max(0, readLen) * 2).trim();
    } catch {
      return '';
    }
  }

  function readWindowClass(win32, hwnd) {
    try {
      const buf = Buffer.alloc(128 * 2);
      const len = win32.GetClassNameW(hwnd, buf, 128);
      return len > 0 ? buf.toString('utf16le', 0, len * 2) : '';
    } catch {
      return '';
    }
  }

  function readWindowOpacity(win32, hwnd, exStyle) {
    const WS_EX_LAYERED = 0x00080000;
    const LWA_ALPHA = 0x00000002;
    if ((exStyle & WS_EX_LAYERED) === 0) return 100;
    try {
      const key = [0];
      const alpha = [255];
      const flags = [0];
      if (!win32.GetLayeredWindowAttributes(hwnd, key, alpha, flags)) return 100;
      if ((flags[0] & LWA_ALPHA) === 0) return 100;
      return Math.round((alpha[0] / 255) * 100);
    } catch {
      return 100;
    }
  }

  function isRectOffscreen(rect) {
    if (!screen) return false;
    const [l, t, r, b] = rect;
    if (r <= l || b <= t) return false;
    let displays = [];
    try {
      displays = screen.getAllDisplays();
    } catch {
      return false;
    }
    if (!displays.length) return false;
    for (const d of displays) {
      const wa = physicalArea(screen, d);
      const ix = Math.min(r, wa.x + wa.width) - Math.max(l, wa.x);
      const iy = Math.min(b, wa.y + wa.height) - Math.max(t, wa.y);
      if (ix >= 40 && iy >= 30) return false;
    }
    return true;
  }

  function getForegroundWindowInfo() {
    const win32 = ensureWin32();
    if (!win32) return null;
    try {
      const hwnd = win32.GetForegroundWindow();
      if (!hwnd || !win32.IsWindow(hwnd)) return null;
      const pidArr = [0];
      win32.GetWindowThreadProcessId(hwnd, pidArr);
      const pid = pidArr[0];
      const className = readWindowClass(win32, hwnd);
      const title = readWindowText(win32, hwnd);
      const exStyle = win32.GetWindowLongW(hwnd, -20);
      const isTopmost = (exStyle & 0x00000008) !== 0;
      const isClickThrough = (exStyle & 0x00000020) !== 0;
      const opacity = readWindowOpacity(win32, hwnd, exStyle);
      return {
        hwnd: win32.koffi.address(hwnd).toString(),
        pid,
        className,
        title,
        isTopmost,
        isClickThrough,
        opacity,
        isSelf: pid === process.pid,
        isDesktop: DESKTOP_CLASSES.has(className),
      };
    } catch {
      return null;
    }
  }

  function resolveTargetHwnd(win32, hwndStr) {
    if (hwndStr) {
      const addr = BigInt(String(hwndStr));
      const hwnd = win32.koffi.as(addr, 'void *');
      if (!win32.IsWindow(hwnd)) return null;
      const pidArr = [0];
      win32.GetWindowThreadProcessId(hwnd, pidArr);
      const className = readWindowClass(win32, hwnd);
      if (pidArr[0] === process.pid || DESKTOP_CLASSES.has(className)) return null;
      return hwnd;
    }
    const fg = win32.GetForegroundWindow();
    if (!fg || !win32.IsWindow(fg)) return null;
    const pidArr = [0];
    win32.GetWindowThreadProcessId(fg, pidArr);
    const className = readWindowClass(win32, fg);
    if (pidArr[0] === process.pid || DESKTOP_CLASSES.has(className)) return null;
    return fg;
  }

  function toggleTopmost(hwndStr) {
    const win32 = ensureWin32();
    if (!win32) return { ok: false, error: '当前系统不支持' };
    try {
      const hwnd = resolveTargetHwnd(win32, hwndStr);
      if (!hwnd) return { ok: false, error: '请先切到要置顶的窗口' };
      const exStyle = win32.GetWindowLongW(hwnd, -20);
      const wasTop = (exStyle & 0x00000008) !== 0;
      const HWND_TOPMOST = -1;
      const HWND_NOTOPMOST = -2;
      const flags = 0x0001 | 0x0002 | 0x0010; // SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE
      win32.SetWindowPos(hwnd, wasTop ? HWND_NOTOPMOST : HWND_TOPMOST, 0, 0, 0, 0, flags);
      const title = readWindowText(win32, hwnd);
      return {
        ok: true,
        topmost: !wasTop,
        title,
        hwnd: win32.koffi.address(hwnd).toString(),
      };
    } catch (err) {
      return { ok: false, error: err?.message || '置顶切换失败' };
    }
  }

  function setWindowOpacity(hwndStr, percent) {
    const win32 = ensureWin32();
    if (!win32) return { ok: false, error: '当前系统不支持' };
    try {
      const hwnd = resolveTargetHwnd(win32, hwndStr);
      if (!hwnd) return { ok: false, error: '请先切到要调整的窗口' };
      const clamped = Math.min(100, Math.max(30, Math.round(Number(percent) || 100)));
      const GWL_EXSTYLE = -20;
      const WS_EX_LAYERED = 0x00080000;
      const LWA_ALPHA = 0x00000002;
      const exStyle = win32.GetWindowLongW(hwnd, GWL_EXSTYLE);

      const pid = [0];
      win32.GetWindowThreadProcessId(hwnd, pid);
      const id = pid[0] + ':' + win32.koffi.address(hwnd);
      const key = [0], flags = [0], alpha = [255];
      const layered = (exStyle & WS_EX_LAYERED) !== 0;
      if (layered && !win32.GetLayeredWindowAttributes(hwnd, key, alpha, flags)) {
        return { ok: false, error: '窗口由应用自行合成，已保留原样' };
      }
      if (!layered && clamped < 100) {
        win32.SetWindowLongW(hwnd, GWL_EXSTYLE, exStyle | WS_EX_LAYERED);
        if (!(win32.GetWindowLongW(hwnd, GWL_EXSTYLE) & WS_EX_LAYERED)) return { ok: false };
        layeredByUs.add(id);
      }
      if (layered || clamped < 100) {
        const ok = win32.SetLayeredWindowAttributes(hwnd, key[0], Math.round(clamped * 255 / 100), flags[0] | LWA_ALPHA);
        if ((clamped === 100 || !ok) && layeredByUs.delete(id)) {
          win32.SetWindowLongW(hwnd, GWL_EXSTYLE, exStyle & ~WS_EX_LAYERED);
        }
        if (!ok) return { ok: false, error: '窗口不支持调整透明度' };
      }
      return { ok: true, opacity: clamped, title: readWindowText(win32, hwnd) };
    } catch (err) {
      return { ok: false, error: err?.message || '透明度调整失败' };
    }
  }

  function rescueWindow(hwndStr) {
    const win32 = ensureWin32();
    if (!win32 || !hwndStr) return { ok: false, error: '窗口无效' };
    try {
      const addr = BigInt(String(hwndStr));
      const hwnd = win32.koffi.as(addr, 'void *');
      if (!win32.IsWindow(hwnd)) return { ok: false, error: '窗口已关闭' };
      const preStyle = win32.GetWindowLongW(hwnd, -20);
      if ((preStyle & 0x00000020) !== 0 || clickThroughMap.has(String(hwndStr))) {
        disableClickThrough(hwndStr);
      }
      if (win32.IsIconic(hwnd)) {
        win32.ShowWindow(hwnd, 9); // SW_RESTORE
      }
      const exStyle = win32.GetWindowLongW(hwnd, -20);
      const opacity = readWindowOpacity(win32, hwnd, exStyle);
      if (opacity < 80) {
        setWindowOpacity(hwndStr, 100);
      }
      const wa = screen ? physicalArea(screen, screen.getPrimaryDisplay()) : { x: 0, y: 0, width: 1280, height: 720 };
      const rect = new Int32Array(4);
      win32.GetWindowRect(hwnd, rect);
      const rawW = rect[2] - rect[0];
      const rawH = rect[3] - rect[1];
      const w = Math.min(Math.round(wa.width * 0.88), Math.max(420, rawW > 0 ? rawW : 900));
      const h = Math.min(Math.round(wa.height * 0.88), Math.max(320, rawH > 0 ? rawH : 620));
      const x = Math.round(wa.x + (wa.width - w) / 2);
      const y = Math.round(wa.y + (wa.height - h) / 2);
      win32.SetWindowPos(hwnd, 0, x, y, w, h, 0x0040 | 0x0004); // SWP_SHOWWINDOW | SWP_NOZORDER
      win32.BringWindowToTop(hwnd);
      win32.SetForegroundWindow(hwnd);
      return { ok: true, title: readWindowText(win32, hwnd) };
    } catch (err) {
      return { ok: false, error: err?.message || '拉回窗口失败' };
    }
  }

  function rescueAllOffscreenWindows() {
    const win32 = ensureWin32();
    if (!win32) return { ok: false, count: 0, rescuedTitles: [] };
    const targets = [];
    const cb = win32.koffi.register((hwnd, _lp) => {
      try {
        if (!win32.IsWindowVisible(hwnd) || win32.IsIconic(hwnd)) return true;
        const pidArr = [0];
        win32.GetWindowThreadProcessId(hwnd, pidArr);
        if (!pidArr[0] || pidArr[0] === process.pid) return true;
        const exStyle = win32.GetWindowLongW(hwnd, -20);
        if ((exStyle & 0x00000080) !== 0) return true; // tool window
        const cls = readWindowClass(win32, hwnd);
        if (DESKTOP_CLASSES.has(cls)) return true;
        const title = readWindowText(win32, hwnd);
        if (!title || SKIP_TITLES.has(title)) return true;

        const rect = new Int32Array(4);
        if (!win32.GetWindowRect(hwnd, rect)) return true;
        const opacity = readWindowOpacity(win32, hwnd, exStyle);
        if (isRectOffscreen(rect) || opacity < 60) {
          targets.push({ hwnd: win32.koffi.address(hwnd).toString(), title });
        }
      } catch {
        // skip
      }
      return true;
    }, win32.koffi.pointer(win32.EnumWindowsProc));

    try {
      win32.EnumWindows(cb, 0);
    } finally {
      win32.koffi.unregister(cb);
    }

    const rescuedTitles = [];
    for (const t of targets) {
      const res = rescueWindow(t.hwnd);
      if (res.ok) rescuedTitles.push(t.title);
    }
    return { ok: true, count: rescuedTitles.length, rescuedTitles };
  }

  async function listOpenWindows() {
    const win32 = ensureWin32();
    if (!win32) return [];

    const GWL_EXSTYLE = -20;
    const WS_EX_TOOLWINDOW = 0x00000080;
    const selfPid = process.pid;
    const raw = [];

    const cb = win32.koffi.register((hwnd, _lParam) => {
      try {
        if (!win32.IsWindowVisible(hwnd)) return true;
        const len = win32.GetWindowTextLengthW(hwnd);
        if (len <= 0 || len > 512) return true;
        const exStyle = win32.GetWindowLongW(hwnd, GWL_EXSTYLE);
        if ((exStyle & WS_EX_TOOLWINDOW) !== 0) return true;

        const pidArr = [0];
        win32.GetWindowThreadProcessId(hwnd, pidArr);
        const pid = pidArr[0];
        if (!pid || pid === selfPid) return true;

        const titleBuf = Buffer.alloc((len + 2) * 2);
        const readLen = win32.GetWindowTextW(hwnd, titleBuf, len + 2);
        const title = titleBuf.toString('utf16le', 0, readLen * 2).trim();
        if (!title || SKIP_TITLES.has(title)) return true;

        const minimized = Boolean(win32.IsIconic(hwnd));
        const rect = new Int32Array(4);
        const hasRect = !minimized && Boolean(win32.GetWindowRect(hwnd, rect));
        const offscreen = hasRect ? isRectOffscreen(rect) : false;
        const hwndVal = win32.koffi.address(hwnd);
        raw.push({
          hwnd: hwndVal.toString(),
          pid,
          title,
          minimized,
          isTopmost: (exStyle & 0x00000008) !== 0,
          offscreen,
        });
      } catch {
        // skip problematic window
      }
      return true;
    }, win32.koffi.pointer(win32.EnumWindowsProc));

    try {
      win32.EnumWindows(cb, 0);
    } finally {
      win32.koffi.unregister(cb);
    }

    const result = [];
    for (const item of raw.slice(0, 40)) {
      const exePath = queryExePath(win32, item.pid);
      const exeName = exePath ? path.basename(exePath, path.extname(exePath)) : '';
      const icon = exePath ? await getIconForExe(exePath) : '';
      const py = buildPinyinKeys(`${item.title} ${exeName}`);
      result.push({
        hwnd: item.hwnd,
        title: item.title,
        exeName,
        minimized: item.minimized,
        isTopmost: item.isTopmost,
        offscreen: item.offscreen,
        icon,
        pinyinFull: py.pinyinFull,
        pinyinInitials: py.pinyinInitials,
      });
    }
    return result;
  }

  function focusWindow(hwndStr) {
    const win32 = ensureWin32();
    if (!win32 || !hwndStr) return { ok: false };
    try {
      const addr = BigInt(String(hwndStr));
      const hwnd = win32.koffi.as(addr, 'void *');
      if (!win32.IsWindow(hwnd)) return { ok: false, error: '窗口已关闭' };
      const SW_RESTORE = 9;
      if (win32.IsIconic(hwnd)) {
        win32.ShowWindow(hwnd, SW_RESTORE);
      }
      win32.BringWindowToTop(hwnd);
      win32.SetForegroundWindow(hwnd);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || '切换失败' };
    }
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

      const clsBuf = Buffer.alloc(128 * 2);
      const clsLen = win32.GetClassNameW(fg, clsBuf, 128);
      if (clsLen > 0) {
        const clsName = clsBuf.toString('utf16le', 0, clsLen * 2);
        if (DESKTOP_CLASSES.has(clsName)) return false;
      }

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
      return r - l >= mr - ml && b - t >= mb - mt && l <= ml + 1 && t <= mt + 1;
    } catch {
      return false;
    }
  }

  function getClickThroughWindows() {
    const win32 = ensureWin32();
    const list = [];
    for (const [key, entry] of clickThroughMap.entries()) {
      if (!win32) {
        clickThroughMap.delete(key);
        continue;
      }
      try {
        const hwnd = win32.koffi.as(BigInt(entry.hwndStr), 'void *');
        if (!win32.IsWindow(hwnd)) {
          clickThroughMap.delete(key);
          continue;
        }
        list.push({ hwnd: entry.hwndStr, title: entry.title || '穿透窗口' });
      } catch {
        clickThroughMap.delete(key);
      }
    }
    return list;
  }

  function disableClickThrough(hwndStr) {
    const win32 = ensureWin32();
    if (!win32 || !hwndStr) return { ok: false, error: '当前系统不支持' };
    const key = String(hwndStr);
    const saved = clickThroughMap.get(key);
    clickThroughMap.delete(key);
    try {
      const addr = BigInt(key);
      const hwnd = win32.koffi.as(addr, 'void *');
      if (!win32.IsWindow(hwnd)) return { ok: true, clickThrough: false, closed: true };
      const GWL_EXSTYLE = -20;
      const WS_EX_TRANSPARENT = 0x00000020;
      const SWP_FLAGS = 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020; // NOSIZE|NOMOVE|NOZORDER|NOACTIVATE|FRAMECHANGED
      const exStyle = win32.GetWindowLongW(hwnd, GWL_EXSTYLE);
      if ((exStyle & WS_EX_TRANSPARENT) !== 0) {
        win32.SetWindowLongW(hwnd, GWL_EXSTYLE, exStyle & ~WS_EX_TRANSPARENT);
        win32.SetWindowPos(hwnd, 0, 0, 0, 0, 0, SWP_FLAGS);
      }
      if (saved) {
        if (saved.adjustedOpacity) {
          setWindowOpacity(key, saved.prevOpacity ?? 100);
        }
        if (saved.autoTopmost) {
          const curStyle = win32.GetWindowLongW(hwnd, GWL_EXSTYLE);
          if ((curStyle & 0x00000008) !== 0) {
            win32.SetWindowPos(hwnd, -2 /* HWND_NOTOPMOST */, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
          }
        }
      }
      return { ok: true, clickThrough: false, title: readWindowText(win32, hwnd) || saved?.title || '' };
    } catch (err) {
      return { ok: false, error: err?.message || '恢复穿透失败' };
    }
  }

  function setClickThrough(hwndStr, enabled) {
    const win32 = ensureWin32();
    if (!win32) return { ok: false, error: '当前系统不支持' };
    if (!enabled) {
      return disableClickThrough(hwndStr);
    }
    try {
      const hwnd = resolveTargetHwnd(win32, hwndStr);
      if (!hwnd) return { ok: false, error: '请先切到要穿透的窗口' };
      const key = win32.koffi.address(hwnd).toString();
      const GWL_EXSTYLE = -20;
      const WS_EX_LAYERED = 0x00080000;
      const WS_EX_TRANSPARENT = 0x00000020;
      const SWP_FLAGS = 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020;

      const title = readWindowText(win32, hwnd) || '当前窗口';
      const initialStyle = win32.GetWindowLongW(hwnd, GWL_EXSTYLE);
      const prevOpacity = readWindowOpacity(win32, hwnd, initialStyle);
      const wasTopmost = (initialStyle & 0x00000008) !== 0;

      let adjustedOpacity = false;
      if (prevOpacity >= 95) {
        const opRes = setWindowOpacity(key, 72);
        adjustedOpacity = Boolean(opRes?.ok);
      }

      let autoTopmost = false;
      if (!wasTopmost) {
        const topRes = toggleTopmost(key);
        autoTopmost = Boolean(topRes?.ok && topRes?.topmost);
      }

      let latestStyle = win32.GetWindowLongW(hwnd, GWL_EXSTYLE);
      if ((latestStyle & WS_EX_LAYERED) === 0) {
        const prevStyle = latestStyle;
        win32.SetWindowLongW(hwnd, GWL_EXSTYLE, prevStyle | WS_EX_LAYERED);
        const applied = win32.SetLayeredWindowAttributes(hwnd, 0, 255, 0x00000002 /* LWA_ALPHA */);
        if (!applied) {
          win32.SetWindowLongW(hwnd, GWL_EXSTYLE, prevStyle);
          if (autoTopmost) {
            win32.SetWindowPos(hwnd, -2 /* HWND_NOTOPMOST */, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
          }
          return { ok: false, error: '该窗口不支持鼠标穿透' };
        }
        latestStyle = win32.GetWindowLongW(hwnd, GWL_EXSTYLE);
      }
      win32.SetWindowLongW(hwnd, GWL_EXSTYLE, latestStyle | WS_EX_LAYERED | WS_EX_TRANSPARENT);
      win32.SetWindowPos(hwnd, 0, 0, 0, 0, 0, SWP_FLAGS);

      clickThroughMap.set(key, {
        hwndStr: key,
        title,
        prevOpacity,
        adjustedOpacity,
        autoTopmost,
      });

      return { ok: true, clickThrough: true, hwnd: key, title };
    } catch (err) {
      return { ok: false, error: err?.message || '开启鼠标穿透失败' };
    }
  }

  function toggleClickThrough(hwndStr) {
    const win32 = ensureWin32();
    if (!win32) return { ok: false, error: '当前系统不支持' };
    const key = hwndStr ? String(hwndStr) : '';
    if (key && clickThroughMap.has(key)) {
      return disableClickThrough(key);
    }
    const target = resolveTargetHwnd(win32, hwndStr);
    if (target) {
      const targetKey = win32.koffi.address(target).toString();
      const exStyle = win32.GetWindowLongW(target, -20);
      if ((exStyle & 0x00000020) !== 0 || clickThroughMap.has(targetKey)) {
        return disableClickThrough(targetKey);
      }
      return setClickThrough(targetKey, true);
    }
    return { ok: false, error: '请先切到要穿透的窗口' };
  }

  function restoreAllClickThrough() {
    const keys = Array.from(clickThroughMap.keys());
    let count = 0;
    for (const k of keys) {
      const res = disableClickThrough(k);
      if (res?.ok) count += 1;
    }
    return { ok: true, count };
  }

  function isPeekEntryMinimized(win32, entry) {
    if (!entry) return false;
    if (entry.isMainWindow) {
      const mw = getMainWindow?.();
      return Boolean(mw && !mw.isDestroyed() && mw.isMinimized());
    }
    if (!win32 || !entry.hwndStr) return false;
    try {
      const hwnd = win32.koffi.as(BigInt(entry.hwndStr), 'void *');
      return Boolean(win32.IsWindow(hwnd) && win32.IsIconic(hwnd));
    } catch {
      return false;
    }
  }

  function getDesktopPeekState() {
    const win32 = ensureWin32();
    if (!peekSnapshot) return { active: false, count: 0 };
    let count = 0;
    const kept = [];
    for (const w of peekSnapshot.windows) {
      if (isPeekEntryMinimized(win32, w)) {
        kept.push(w);
        count += 1;
      }
    }
    const mainActive = peekSnapshot.savedMainWindow && isPeekEntryMinimized(win32, { isMainWindow: true });
    if (mainActive) count += 1;
    if (count === 0) {
      peekSnapshot = null;
      return { active: false, count: 0 };
    }
    peekSnapshot.windows = kept;
    peekSnapshot.savedMainWindow = mainActive;
    return { active: true, count };
  }

  function toggleDesktopPeek() {
    const win32 = ensureWin32();
    if (!win32) return { ok: false, error: '当前系统不支持' };

    const action = computePeekAction(peekSnapshot, (entry) => isPeekEntryMinimized(win32, entry));
    if (action === 'restore' && peekSnapshot) {
      const snap = peekSnapshot;
      peekSnapshot = null;
      let restoredCount = 0;
      const SW_RESTORE = 9;
      // Restore in reverse Z-order (bottom to top) to preserve original stacking.
      for (let i = snap.windows.length - 1; i >= 0; i--) {
        const entry = snap.windows[i];
        try {
          const hwnd = win32.koffi.as(BigInt(entry.hwndStr), 'void *');
          if (win32.IsWindow(hwnd) && win32.IsIconic(hwnd)) {
            win32.ShowWindowAsync(hwnd, SW_RESTORE);
            restoredCount += 1;
          }
        } catch {
          // ignore closed window
        }
      }
      if (snap.savedMainWindow) {
        const mw = getMainWindow?.();
        if (mw && !mw.isDestroyed() && mw.isMinimized()) {
          mw.restore();
          restoredCount += 1;
        }
      }
      if (snap.foregroundHwndStr) {
        try {
          const fgHwnd = win32.koffi.as(BigInt(snap.foregroundHwndStr), 'void *');
          if (win32.IsWindow(fgHwnd)) {
            win32.SetForegroundWindow(fgHwnd);
          }
        } catch {
          // ignore
        }
      }
      return { ok: true, action: 'restored', count: restoredCount };
    }

    // Minimize visible normal top-level windows and remember them.
    let foregroundHwndStr = '';
    try {
      const fg = win32.GetForegroundWindow();
      if (fg && win32.IsWindow(fg)) {
        foregroundHwndStr = win32.koffi.address(fg).toString();
      }
    } catch {
      foregroundHwndStr = '';
    }

    const targets = [];
    const GWL_EXSTYLE = -20;
    const WS_EX_TOOLWINDOW = 0x00000080;
    const WS_EX_APPWINDOW = 0x00040000;
    const GW_OWNER = 4;

    const cb = win32.koffi.register((hwnd, _lp) => {
      try {
        if (!win32.IsWindowVisible(hwnd) || win32.IsIconic(hwnd)) return true;
        const pidArr = [0];
        win32.GetWindowThreadProcessId(hwnd, pidArr);
        if (!pidArr[0] || pidArr[0] === process.pid) return true;
        const exStyle = win32.GetWindowLongW(hwnd, GWL_EXSTYLE);
        if ((exStyle & WS_EX_TOOLWINDOW) !== 0) return true;
        const cls = readWindowClass(win32, hwnd);
        if (DESKTOP_CLASSES.has(cls)) return true;
        if (isWindowCloaked(win32, hwnd)) return true;
        const title = readWindowText(win32, hwnd);
        if (!title || SKIP_TITLES.has(title)) return true;
        const rect = new Int32Array(4);
        if (win32.GetWindowRect(hwnd, rect)) {
          if (rect[2] - rect[0] <= 1 || rect[3] - rect[1] <= 1) return true;
        }
        const owner = win32.GetWindow(hwnd, GW_OWNER);
        if (owner && (exStyle & WS_EX_APPWINDOW) === 0) return true;

        targets.push({ hwnd, hwndStr: win32.koffi.address(hwnd).toString(), title });
      } catch {
        // skip
      }
      return true;
    }, win32.koffi.pointer(win32.EnumWindowsProc));

    try {
      win32.EnumWindows(cb, 0);
    } finally {
      win32.koffi.unregister(cb);
    }

    let savedMainWindow = false;
    const mw = getMainWindow?.();
    if (mw && !mw.isDestroyed() && mw.isVisible() && !mw.isMinimized()) {
      mw.minimize();
      savedMainWindow = true;
    }

    const SW_MINIMIZE = 6;
    const savedWindows = [];
    for (const t of targets) {
      try {
        win32.ShowWindowAsync(t.hwnd, SW_MINIMIZE);
        savedWindows.push({ hwndStr: t.hwndStr, title: t.title });
      } catch {
        // skip
      }
    }

    const total = savedWindows.length + (savedMainWindow ? 1 : 0);
    if (total === 0) {
      peekSnapshot = null;
      return { ok: true, action: 'empty', count: 0 };
    }

    peekSnapshot = {
      windows: savedWindows,
      foregroundHwndStr,
      savedMainWindow,
      savedAt: Date.now(),
    };
    return { ok: true, action: 'minimized', count: total };
  }

  return {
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
