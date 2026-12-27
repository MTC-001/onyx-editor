const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ssBridge', {
  ready() { ipcRenderer.send('ss-renderer-ready'); },
  painted() { ipcRenderer.send('ss-first-frame-painted'); },
  activity() { ipcRenderer.send('ss-activity'); },
  onInit(cb) { ipcRenderer.on('ss-init-data', (_ev, data) => cb(data)); },
  done(payload) { ipcRenderer.send('ss-finish', payload); },
  cancel() { ipcRenderer.send('ss-cancel'); },
});
