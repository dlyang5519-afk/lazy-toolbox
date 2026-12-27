const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lazyPopup', {
  onShow(handler) {
    if (typeof handler !== 'function') return () => {};
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on('popup:show', listener);
    return () => ipcRenderer.removeListener('popup:show', listener);
  },
  action(type, event, extra) {
    return ipcRenderer.invoke('popup:action', {
      action: type,
      event,
      ...(extra || {}),
    });
  },
  setHover(hovering) {
    ipcRenderer.send('popup:hover', Boolean(hovering));
  },
});
