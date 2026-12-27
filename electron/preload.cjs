const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lazyDesktop', {
  isDesktop: true,
  hasInteractivePopup: true,
  getAutoLaunch: () => ipcRenderer.invoke('desktop:get-auto-launch'),
  setAutoLaunch: (enabled) => ipcRenderer.invoke('desktop:set-auto-launch', Boolean(enabled)),
  getHotkeyStatus: () => ipcRenderer.invoke('desktop:get-hotkey-status'),
  openLauncher: (tab) => ipcRenderer.invoke('desktop:open-launcher', tab),
  onNavigateModule: (cb) => {
    const listener = (_e, moduleId) => cb(moduleId);
    ipcRenderer.on('desktop:navigate-module', listener);
    return () => ipcRenderer.removeListener('desktop:navigate-module', listener);
  },
  onReceiveFiles: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('desktop:receive-files', listener);
    return () => ipcRenderer.removeListener('desktop:receive-files', listener);
  },
  consumeDroppedFiles: (token) => ipcRenderer.invoke('desktop:consume-dropped-files', String(token || '')),
  pasteClipboardToFile: () => ipcRenderer.invoke('desktop:paste-clipboard-to-file'),
  pinClipboardImage: (clipId) => ipcRenderer.invoke('desktop:pin-clipboard-image', clipId ? String(clipId) : ''),
  ignoreNextClipboardText: (text) =>
    ipcRenderer.send('desktop:ignore-clipboard-text', String(text ?? '')),
});
