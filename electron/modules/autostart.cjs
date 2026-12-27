const AUTOSTART_ARGS = ['--autostart'];

function getAutoLaunchPath() {
  return process.platform === 'win32' ? `"${process.execPath}"` : process.execPath;
}

function createAutoStartManager({ app, onChanged }) {
  function getEnabled() {
    try {
      const quotedPath = getAutoLaunchPath();
      return Boolean(
        app.getLoginItemSettings({ path: quotedPath, args: AUTOSTART_ARGS }).openAtLogin ||
          app.getLoginItemSettings({ args: AUTOSTART_ARGS }).openAtLogin ||
          app.getLoginItemSettings().openAtLogin
      );
    } catch {
      return false;
    }
  }

  function setEnabled(enabled) {
    try {
      const quotedPath = getAutoLaunchPath();
      if (enabled) {
        app.setLoginItemSettings({
          openAtLogin: true,
          path: quotedPath,
          args: AUTOSTART_ARGS,
        });
      } else {
        app.setLoginItemSettings({ openAtLogin: false, path: quotedPath, args: AUTOSTART_ARGS });
        app.setLoginItemSettings({ openAtLogin: false, args: AUTOSTART_ARGS });
        app.setLoginItemSettings({ openAtLogin: false });
      }
    } catch (err) {
      console.warn('[autostart] setLoginItemSettings failed:', err.message);
    }
    onChanged?.();
    return getEnabled();
  }

  return {
    getEnabled,
    setEnabled,
    isAutoStartLaunch: process.argv.includes('--autostart'),
  };
}

module.exports = { createAutoStartManager };
