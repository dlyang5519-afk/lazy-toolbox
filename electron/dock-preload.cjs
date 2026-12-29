const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('lazyDock', {
  getState: () => ipcRenderer.invoke('dock:get-state'),
  expand: (opts) => ipcRenderer.invoke('dock:expand', opts || {}),
  collapse: (opts) => ipcRenderer.invoke('dock:collapse', opts || {}),
  setHeight: (height) => ipcRenderer.send('dock:set-height', Number(height) || 0),
  setPinned: (pinned) => ipcRenderer.send('dock:set-pinned', Boolean(pinned)),
  updateConfig: (patch) => ipcRenderer.invoke('dock:update-config', patch || {}),
  copyClip: (id) => ipcRenderer.invoke('dock:copy-clip', String(id || '')),
  startClipDrag: (clipId) => ipcRenderer.send('dock:start-clip-drag', String(clipId || '')),
  logWater: () => ipcRenderer.invoke('dock:log-water'),
  checkinReminder: (reminderId, slotKey) =>
    ipcRenderer.invoke('dock:checkin-reminder', { reminderId, slotKey }),
  openLauncher: (tab) => ipcRenderer.invoke('dock:open-launcher', tab || 'launch'),
  openMain: (moduleId) => ipcRenderer.invoke('dock:open-main', moduleId || 'reminders'),
  toggleKeepAwake: () => ipcRenderer.invoke('dock:toggle-keep-awake'),
  dropFiles: (paths, target) =>
    ipcRenderer.invoke('dock:drop-files', {
      paths: Array.isArray(paths) ? paths : [],
      target: String(target || 'clipboard'),
    }),
  dropText: (text) => ipcRenderer.invoke('dock:drop-text', String(text ?? '')),
  shelfAdd: (paths) => ipcRenderer.invoke('dock:shelf-add', Array.isArray(paths) ? paths : []),
  shelfRemove: (id) => ipcRenderer.invoke('dock:shelf-remove', String(id || '')),
  shelfClear: () => ipcRenderer.invoke('dock:shelf-clear'),
  shelfDragOne: (id) => ipcRenderer.send('dock:shelf-drag-one', String(id || '')),
  shelfDragAll: () => ipcRenderer.send('dock:shelf-drag-all'),
  shelfZip: () => ipcRenderer.invoke('dock:shelf-zip'),
  shelfSendPhone: () => ipcRenderer.invoke('dock:shelf-send-phone'),
  windowTopmost: () => ipcRenderer.invoke('dock:window-topmost'),
  windowOpacity: () => ipcRenderer.invoke('dock:window-opacity'),
  windowRescue: () => ipcRenderer.invoke('dock:window-rescue'),
  windowClickThrough: () => ipcRenderer.invoke('dock:window-click-through'),
  windowRestoreClickThrough: (hwnd) =>
    ipcRenderer.invoke('dock:window-restore-click-through', hwnd ? String(hwnd) : ''),
  desktopPeek: () => ipcRenderer.invoke('dock:desktop-peek'),
  dimmerToggle: () => ipcRenderer.invoke('dock:dimmer-toggle'),
  dimmerLevel: (level) => ipcRenderer.invoke('dock:dimmer-level', Number(level) || 35),
  pasteToFile: () => ipcRenderer.invoke('dock:paste-to-file'),
  pinImage: (clipId) => ipcRenderer.invoke('dock:pin-image', clipId ? String(clipId) : ''),
  dragStart: () => ipcRenderer.send('dock:drag-start'),
  dragMove: () => ipcRenderer.send('dock:drag-move'),
  dragEnd: () => ipcRenderer.send('dock:drag-end'),
  getFilePath: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === 'function') {
        const p = webUtils.getPathForFile(file);
        if (p) return p;
      }
    } catch {
      // ignore
    }
    return file?.path || '';
  },
  onState: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('dock:state', listener);
    return () => ipcRenderer.removeListener('dock:state', listener);
  },
  onMode: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('dock:mode', listener);
    return () => ipcRenderer.removeListener('dock:mode', listener);
  },
});
