// Preload：contextIsolation 下暴露独立命名空间 mojianBridge（避开 Chromium 已有的 window.chrome 只读属性）。
const { contextBridge, ipcRenderer, webUtils, webFrame } = require('electron');

contextBridge.exposeInMainWorld('mojianBridge', {
  postMessage(obj) {
    try {
      const msg = typeof obj === 'string' ? JSON.parse(obj) : obj;
      ipcRenderer.send('backend-rpc', msg);
    } catch (_) {}
  },
  onMessage(cb) {
    if (typeof cb === 'function') {
      ipcRenderer.on('backend-msg', (_ev, data) => cb(data));
    }
  },
  setZoom(factor) {
    try {
      const f = Number(factor);
      if (Number.isFinite(f) && f >= 0.8 && f <= 1.6) webFrame.setZoomFactor(f);
    } catch (_) {}
  },
  getZoom() {
    try { return webFrame.getZoomFactor(); } catch (_) { return 1; }
  },
});

contextBridge.exposeInMainWorld('mojianGetPath', (file) => {
  try { return webUtils.getPathForFile(file); } catch (_) { return ''; }
});
