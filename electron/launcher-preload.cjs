const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('launcherApi', {
  onOpen: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('launcher:open', listener);
    return () => ipcRenderer.removeListener('launcher:open', listener);
  },
  onDataUpdate: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('launcher:data', listener);
    return () => ipcRenderer.removeListener('launcher:data', listener);
  },
  hide: () => ipcRenderer.send('launcher:hide'),
  refreshApps: () => ipcRenderer.invoke('launcher:refresh-apps'),
  launchApp: (appPath) => ipcRenderer.invoke('launcher:launch-app', appPath),
  focusWindow: (hwnd) => ipcRenderer.invoke('launcher:focus-window', hwnd),
  getRecentFiles: () => ipcRenderer.invoke('launcher:get-recent-files'),
  openRecentFile: (filePath, reveal) =>
    ipcRenderer.invoke('launcher:open-recent-file', { path: filePath, reveal: Boolean(reveal) }),
  startFileDrag: (filePath) => ipcRenderer.send('launcher:start-file-drag', filePath),
  startClipDrag: (clipId) => ipcRenderer.send('launcher:start-clip-drag', clipId),
  openModule: (moduleId) => ipcRenderer.invoke('launcher:open-module', moduleId),
  copyText: (text) => ipcRenderer.invoke('launcher:copy-text', String(text ?? '')),
  copyClip: (id, clean) => ipcRenderer.invoke('launcher:copy-clip', { id, clean: Boolean(clean) }),
  copyMergedClips: (ids, clean) =>
    ipcRenderer.invoke('launcher:copy-merged-clips', { ids, clean: Boolean(clean) }),
  togglePinClip: (id, pinned) =>
    ipcRenderer.invoke('launcher:pin-clip', { id, pinned: Boolean(pinned) }),
  deleteClip: (id) => ipcRenderer.invoke('launcher:delete-clip', id),
  createQuickReminder: (payload) => ipcRenderer.invoke('launcher:create-quick-reminder', payload),
  quickLogWater: () => ipcRenderer.invoke('launcher:quick-log-water'),
  toggleKeepAwake: () => ipcRenderer.invoke('launcher:toggle-keep-awake'),
  toggleTopmost: (hwnd) => ipcRenderer.invoke('launcher:toggle-topmost', String(hwnd || '')),
  rescueWindow: (hwnd) => ipcRenderer.invoke('launcher:rescue-window', String(hwnd || '')),
  rescueAll: () => ipcRenderer.invoke('launcher:rescue-all'),
  toggleDesktopPeek: () => ipcRenderer.invoke('launcher:toggle-desktop-peek'),
  toggleDimmer: () => ipcRenderer.invoke('launcher:toggle-dimmer'),
  pinClipImage: (clipId) => ipcRenderer.invoke('launcher:pin-clip-image', clipId ? String(clipId) : ''),
  pasteToFile: () => ipcRenderer.invoke('launcher:paste-to-file'),
});
