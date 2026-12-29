const HOTKEY_SPECS = [
  { keyField: 'launcherHotkey', regField: 'launcherRegistered', defaultAccel: 'Alt+Q', handlerName: 'launcher' },
  { keyField: 'clipboardHotkey', regField: 'clipboardRegistered', defaultAccel: 'Alt+V', handlerName: 'clipboard' },
  { keyField: 'pasteFileHotkey', regField: 'pasteFileRegistered', defaultAccel: 'Alt+S', handlerName: 'pasteFile' },
  { keyField: 'pinImageHotkey', regField: 'pinImageRegistered', defaultAccel: 'Alt+P', handlerName: 'pinImage' },
  { keyField: 'topmostHotkey', regField: 'topmostRegistered', defaultAccel: 'Alt+T', handlerName: 'topmost' },
  { keyField: 'desktopPeekHotkey', regField: 'desktopPeekRegistered', defaultAccel: 'Alt+D', handlerName: 'desktopPeek' },
];

function createHotkeyManager({ globalShortcut, onChanged }) {
  let status = {
    launcherHotkey: 'Alt+Q',
    launcherRegistered: false,
    clipboardHotkey: 'Alt+V',
    clipboardRegistered: false,
    pasteFileHotkey: 'Alt+S',
    pasteFileRegistered: false,
    pinImageHotkey: 'Alt+P',
    pinImageRegistered: false,
    topmostHotkey: 'Alt+T',
    topmostRegistered: false,
    desktopPeekHotkey: 'Alt+D',
    desktopPeekRegistered: false,
  };

  function resolveAccel(settings, spec) {
    const raw = settings?.[spec.keyField];
    if (raw === undefined || raw === null) return spec.defaultAccel;
    const trimmed = String(raw).trim();
    return trimmed || 'off';
  }

  function registerAll(settings, handlers = {}) {
    try {
      globalShortcut.unregisterAll();
    } catch {
      // ignore
    }

    const used = new Set();
    const nextStatus = {};

    for (const spec of HOTKEY_SPECS) {
      const accel = resolveAccel(settings, spec);
      const norm = accel.toLowerCase();
      nextStatus[spec.keyField] = accel;
      let registered = false;

      if (accel && norm !== 'off' && !used.has(norm)) {
        const fn = handlers[spec.handlerName];
        if (typeof fn === 'function') {
          try {
            registered = Boolean(globalShortcut.register(accel, fn));
          } catch {
            registered = false;
          }
          if (registered) used.add(norm);
        }
      }
      nextStatus[spec.regField] = registered;
    }

    status = nextStatus;
    onChanged?.(status);
    return status;
  }

  function matchesSettings(settings) {
    if (!settings) return true;
    for (const spec of HOTKEY_SPECS) {
      if (resolveAccel(settings, spec) !== status[spec.keyField]) return false;
    }
    return true;
  }

  return {
    registerAll,
    matchesSettings,
    getStatus: () => ({ ...status }),
  };
}

module.exports = { createHotkeyManager, HOTKEY_SPECS };
