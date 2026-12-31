const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lazyPopup', {
  onShow(handler) {
    if (typeof handler !== 'function') return () => {};
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on('popup:show', listener);
    return () => ipcRenderer.removeListener('popup:show', listener);
  },
  async action(type, event, extra) {
    const result = await ipcRenderer.invoke('popup:action', {
      action: type,
      event,
      ...(extra || {}),
    });
    if (!result.ok && type !== 'dismiss' && type !== 'openApp') throw Error(result.error);
    return result;
  },
  setHover(hovering) {
    ipcRenderer.send('popup:hover', Boolean(hovering));
  },
});
