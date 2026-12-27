const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lazyPin', {
  onInit: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('pin:init', listener);
    return () => ipcRenderer.removeListener('pin:init', listener);
  },
  resize: (scale) => ipcRenderer.send('pin:resize', Number(scale) || 1),
  setOpacity: (opacity) => ipcRenderer.send('pin:set-opacity', Number(opacity) || 1),
  copy: () => ipcRenderer.invoke('pin:copy'),
  saveToDesktop: () => ipcRenderer.invoke('pin:save-desktop'),
  close: () => ipcRenderer.send('pin:close'),
});
