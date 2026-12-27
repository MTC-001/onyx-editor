// Onyx 编辑器 Electron 主进程
// 安全：contextIsolation=true, nodeIntegration=false, 禁新窗口, 外部链接白名单确认后交系统浏览器；
// 文件/工具/大文件核心逻辑由本地 Python 后端子进程（stdin/stdout JSON 行）执行，不监听任何网络端口。

const { app, BrowserWindow, ipcMain, dialog, shell, desktopCapturer, screen, clipboard, nativeImage, Tray, Menu, globalShortcut } = require('electron');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

app.setName('Onyx');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disk-cache-size', '1');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

function getLauncherExe() {
  // portable 自解压包下 process.execPath 是临时解压路径，必须取原始便携 exe 路径用于文件关联与程序目录定位
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
}

function getAppInstallDir() {
  return path.dirname(getLauncherExe());
}

function getDefaultDataDir() {
  return path.join(getAppInstallDir(), 'OnyxData');
}

function isDirWritableSync(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.onyx_w_' + process.pid);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch (_) {
    return false;
  }
}

// 测试隔离用用户数据目录（正常双击不设置此变量；默认把 Electron 运行时缓存也放到程序目录 OnyxData/runtime，不污染 C 盘）
try {
  const udOverride = process.env.MOJIAN_USER_DATA_DIR;
  if (udOverride) {
    app.setPath('userData', udOverride);
  } else {
    const fallbackUd = path.join(app.getPath('appData'), 'Onyx', 'runtime');
    const portableUd = path.join(getDefaultDataDir(), 'runtime');
    const defaultUd = isDirWritableSync(path.dirname(portableUd)) ? portableUd : fallbackUd;
    app.setPath('userData', defaultUd);
  }
} catch (_) {}

let mainWin = null;
let backendProc = null;
let backendReady = false;
let nextSeq = 1;
const pending = new Map(); // 后端响应 id -> resolve/reject
let allowClose = false;
let screenshotWin = null;
let trayIcon = null;
let trayResident = false;
let closeActionPref = 'exit'; // 'exit' 直接退出 | 'tray' 最小化到托盘
let closingInProgress = false;
let restoreMainFocusAfterShot = false; // 全局快捷键后台截图完成后不抢回主窗口焦点
let globalShotAccel = '';
let globalShotActive = false;
let globalShotLastAt = 0;
let mockCloseDialogs = null; // 仅自测脚本注入的模拟原生弹窗答案队列
let mockSavePaths = []; // 自测模拟另存路径队列
let mockSaveAsQueue = []; // 自测「另存为」对话框模拟结果队列（仅 MOJIAN_SELFTEST 生效）
const overlayWindows = new Set(); // 跟踪所有截图覆盖层窗口，任何关闭动作统一销毁，绝不残留孤儿置顶窗
let ssStarting = false;
let ssReadyTimer = null;
let ssIdleTimer = null;
let ssMaxTimer = null;
let ssEscRegistered = false;
let pendingExternalPaths = []; // 窗口尚未完成初始化或托盘驻留时收到的双击文件队列
let mainWindowInitialized = false;

function resolveBackendLaunch() {
  const initial = findInitialFile(process.argv);
  // 打包后后端在 resources 目录；开发模式用环境变量或 Python 脚本
  const packagedBackend = path.join(process.resourcesPath || '', 'mojian_backend.exe');
  if (fs.existsSync(packagedBackend)) {
    return { cmd: packagedBackend, args: [initial || '-', getLauncherExe()] };
  }
  const envCmd = process.env.MOJIAN_BACKEND_EXE;
  if (envCmd && fs.existsSync(envCmd)) {
    return { cmd: envCmd, args: [initial || '-', getLauncherExe()] };
  }
  // 开发回退：直接用 .venv 的 python 运行 backend_server.py
  const py = path.resolve(__dirname, '..', '.venv', 'Scripts', 'python.exe');
  const script = path.resolve(__dirname, '..', 'backend_server.py');
  return { cmd: py, args: ['-u', script, initial || '-', getLauncherExe()] };
}

function findInitialFile(argv) {
  // 过滤 electron 自身参数与调试参数；支持打包后的 argv（从 index 1 起）与开发模式 argv（从 index 2 起）
  const startIdx = app.isPackaged ? 1 : 2;
  for (let i = startIdx; i < argv.length; i++) {
    const a = argv[i];
    if (!a || a.startsWith('-')) continue;
    try {
      if (fs.existsSync(a) && fs.statSync(a).isFile()) return path.resolve(a);
    } catch (_) {}
  }
  return null;
}

function startBackend() {
  const { cmd, args } = resolveBackendLaunch();
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.PYTHONPATH;
  delete env.PYTHONHOME;
  if (!env.ONYX_APP_DIR) env.ONYX_APP_DIR = getAppInstallDir();
  if (!env.ONYX_BOOTSTRAP_FILE) env.ONYX_BOOTSTRAP_FILE = process.env.MOJIAN_BOOTSTRAP_FILE || path.join(getAppInstallDir(), 'OnyxData.location.json');
  backendProc = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
  let buf = '';
  const utf8Decoder = new StringDecoder('utf8'); // 正确处理跨 chunk 边界的 UTF-8 汉字/emoji 多字节序列，杜绝乱码写盘
  backendProc.stdin.on('error', () => { /* EPIPE 等管道错误统一由 exit/pending reject 处理，防主进程崩溃 */ });
  backendProc.stdout.on('data', (chunk) => {
    buf += utf8Decoder.write(chunk);
    if (buf.length > 192 * 1024 * 1024) {
      // 协议缓冲异常膨胀保护：终止异常后端并拒绝挂起请求，避免主进程内存被撑爆
      try { backendProc.kill(); } catch (_) {}
      return;
    }
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      if (!line.trim()) continue;
      try { handleBackendMessage(JSON.parse(line)); } catch (_) {}
    }
  });
  backendProc.stderr.on('data', () => { /* 后端核心无日志依赖，静默 */ });
  backendProc.on('exit', () => {
    backendReady = false;
    for (const [, p] of pending) p.reject(new Error('核心服务已退出'));
    pending.clear();
  });
}

function handleBackendMessage(msg) {
  if (msg.type === 'backend_ready') {
    backendReady = true;
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.webContents.send('backend-msg', { type: 'bridge_ready' });
    }
    return;
  }
  const p = pending.get(msg.id);
  if (p) {
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error || '操作失败'));
  }
}

function callBackend(method, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!backendProc || backendProc.exitCode !== null || !backendProc.stdin || !backendProc.stdin.writable) {
      reject(new Error('核心服务未运行或正在重启，请稍后重试'));
      return;
    }
    const id = 'b' + (++nextSeq);
    const tMs = timeoutMs || (/^big_(search|export_search_to|convert_to)$/.test(method) ? 210000 : 90000);
    const timer = setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error('核心服务响应超时（已取消本次等待，界面不会被卡死）'));
      }
    }, tMs);
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    try {
      const payload = Buffer.from(JSON.stringify({ id, method, args }) + '\n', 'utf8');
      backendProc.stdin.write(payload);
    } catch (e) {
      clearTimeout(timer);
      pending.delete(id);
      reject(e);
    }
  });
}

function sendToRenderer(obj) {
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('backend-msg', obj);
}

const SAVE_EXT_NAMES = {
  txt: '文本文件', md: 'Markdown', markdown: 'Markdown', json: 'JSON', jsonc: 'JSONC', xml: 'XML', html: 'HTML', htm: 'HTML',
  js: 'JavaScript', mjs: 'JavaScript', ts: 'TypeScript', css: 'CSS', py: 'Python', java: 'Java', c: 'C 源文件', h: 'C 头文件',
  cpp: 'C++ 源文件', cs: 'C# 源文件', go: 'Go 源文件', rs: 'Rust 源文件', sql: 'SQL', yaml: 'YAML', yml: 'YAML', toml: 'TOML',
  ini: '配置文件', sh: 'Shell 脚本', ps1: 'PowerShell 脚本', php: 'PHP', rb: 'Ruby', lua: 'Lua', r: 'R 脚本', log: '日志文件', csv: 'CSV 表格',
};
function buildSaveFilters(sExt) {
  const mk = (ext) => ({ name: SAVE_EXT_NAMES[ext] || ('文件 .' + ext), extensions: [ext] });
  const list = [];
  const seen = new Set();
  for (const ext of [sExt, 'txt', 'md', 'json']) {
    const k = String(ext || '').toLowerCase();
    if (!k || k === '*' || seen.has(k)) continue;
    seen.add(k);
    list.push(mk(k));
  }
  list.push({ name: '所有文件', extensions: ['*'] });
  return list;
}

const OPEN_FILTERS = [
  { name: '文本与代码', extensions: ['md', 'markdown', 'txt', 'json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'log', 'csv', 'py', 'js', 'ts', 'java', 'c', 'cpp', 'h', 'cs', 'go', 'rs', 'html', 'css', 'sql', 'sh'] },
  { name: 'Markdown', extensions: ['md', 'markdown'] },
  { name: 'JSON/XML/配置', extensions: ['json', 'jsonl', 'xml', 'yaml', 'yml', 'toml', 'ini'] },
  { name: '日志与纯文本', extensions: ['log', 'txt'] },
  { name: '所有文件', extensions: ['*'] },
];


// ---------------- 区域截图会话（冻结屏幕背景 + 标注画布 -> Windows 剪贴板；多重防黑屏兜底） ----------------
function clearScreenshotTimers() {
  if (ssReadyTimer) { clearTimeout(ssReadyTimer); ssReadyTimer = null; }
  if (ssIdleTimer) { clearTimeout(ssIdleTimer); ssIdleTimer = null; }
  if (ssMaxTimer) { clearTimeout(ssMaxTimer); ssMaxTimer = null; }
}

function unregisterSessionEsc() {
  if (ssEscRegistered) {
    try { globalShortcut.unregister('Escape'); } catch (_) {}
    ssEscRegistered = false;
  }
}

function cleanupOverlaySessionState() {
  if (overlayWindows.size === 0) {
    clearScreenshotTimers();
    unregisterSessionEsc();
    screenshotWin = null;
  }
}

function armOverlayIdleWatchdog() {
  if (ssIdleTimer) clearTimeout(ssIdleTimer);
  // 15 分钟无任何鼠标键盘活动自动取消截图（避免离开电脑后覆盖层一直盖在屏幕上）
  ssIdleTimer = setTimeout(() => {
    closeScreenshotOverlay();
    if (restoreMainFocusAfterShot && mainWin && !mainWin.isDestroyed()) { try { mainWin.focus(); } catch (_) {} }
  }, 15 * 60 * 1000);
}

function closeScreenshotOverlay() {
  const wins = Array.from(overlayWindows);
  screenshotWin = null;
  for (const w of wins) {
    try {
      overlayWindows.delete(w);
      if (!w.isDestroyed()) {
        w.removeAllListeners('close');
        w.destroy(); // destroy 立即销毁窗口，绝不等待渲染进程 beforeunload（防卡死残留黑屏）
      }
    } catch (_) {}
  }
  clearScreenshotTimers();
  unregisterSessionEsc();
  ssStarting = false;
}

function cancelScreenshotSession() {
  if (!screenshotWin && overlayWindows.size === 0) return;
  const shouldFocus = restoreMainFocusAfterShot;
  restoreMainFocusAfterShot = false;
  closeScreenshotOverlay();
  if (shouldFocus && mainWin && !mainWin.isDestroyed()) {
    try { mainWin.focus(); } catch (_) {}
  }
}

function setupScreenshotIpc() {
  ipcMain.on('ss-renderer-ready', (ev) => {
    if (!screenshotWin || screenshotWin.isDestroyed() || ev.sender !== screenshotWin.webContents) return;
    const payload = screenshotWin._ssInitPayload;
    if (payload) {
      ev.sender.send('ss-init-data', payload);
      armOverlayIdleWatchdog();
      // 首帧绘制超时兜底：10 秒内画布未完成首帧渲染则自动销毁，绝不把未绘制好的黑底窗亮给用户
      if (ssReadyTimer) clearTimeout(ssReadyTimer);
      ssReadyTimer = setTimeout(() => {
        if (screenshotWin && !screenshotWin.isDestroyed() && !screenshotWin._ssPainted) {
          closeScreenshotOverlay();
          sendToRenderer({ type: 'screenshot_error', error: '截图界面初始化超时，已自动关闭（未显示空白窗口）' });
        }
      }, 10000);
    }
  });
  ipcMain.on('ss-first-frame-painted', (ev) => {
    if (!screenshotWin || screenshotWin.isDestroyed() || ev.sender !== screenshotWin.webContents) return;
    screenshotWin._ssPainted = true;
    if (ssReadyTimer) { clearTimeout(ssReadyTimer); ssReadyTimer = null; }
    try {
      const sb = screenshotWin._ssBounds;
      if (sb) { try { screenshotWin.setBounds({ x: sb.x, y: sb.y, width: sb.width, height: sb.height }, false); } catch (_) {} }
      screenshotWin.show();
      screenshotWin.focus();
    } catch (_) {
      closeScreenshotOverlay();
    }
  });
  ipcMain.on('ss-activity', (ev) => {
    if (!screenshotWin || screenshotWin.isDestroyed() || ev.sender !== screenshotWin.webContents) return;
    armOverlayIdleWatchdog();
  });
  ipcMain.on('ss-finish', (ev, payload) => {
    if (!screenshotWin || screenshotWin.isDestroyed() || ev.sender !== screenshotWin.webContents) return;
    try {
      if (payload && typeof payload.dataUrl === 'string' && payload.dataUrl.startsWith('data:image/png;base64,') && payload.dataUrl.length < 80 * 1024 * 1024) {
        const img = nativeImage.createFromDataURL(payload.dataUrl);
        if (img.isEmpty()) {
          closeScreenshotOverlay();
          sendToRenderer({ type: 'screenshot_error', error: '截图图像为空，未能写入剪贴板' });
          return;
        }
        clipboard.writeImage(img);
        try {
          if (process.env.MOJIAN_SELFTEST && process.env.MOJIAN_STATE_DIR) {
            const cbImg = clipboard.readImage();
            fs.writeFileSync(path.join(process.env.MOJIAN_STATE_DIR, 'ss_last_event.json'), JSON.stringify({ type: 'finish', w: img.getSize().width, h: img.getSize().height, cbEmpty: cbImg.isEmpty(), cbSize: cbImg.getSize() }), 'utf-8');
            fs.writeFileSync(path.join(process.env.MOJIAN_STATE_DIR, 'ss_last_clipboard.png'), img.toPNG());
          }
        } catch (_) {}
        closeScreenshotOverlay();
        const shouldFocus = restoreMainFocusAfterShot;
        restoreMainFocusAfterShot = false;
        if (mainWin && !mainWin.isDestroyed()) {
          if (shouldFocus) { try { mainWin.focus(); } catch (_) {} }
          sendToRenderer({ type: 'screenshot_done', width: payload.width || img.getSize().width, height: payload.height || img.getSize().height });
        }
      } else {
        closeScreenshotOverlay();
      }
    } catch (_) {
      closeScreenshotOverlay();
      sendToRenderer({ type: 'screenshot_error', error: '保存截图到剪贴板失败，已关闭截图窗口' });
    }
  });
  ipcMain.on('ss-cancel', (ev) => {
    if (!screenshotWin || ev.sender !== screenshotWin.webContents) return;
    cancelScreenshotSession();
  });
}

function withTimeout(promise, ms, msg) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(msg)), ms); }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

function pickScreenSource(sources, disp) {
  const list = Array.isArray(sources) ? sources : [];
  const valid = list.filter((s) => s && s.thumbnail && !s.thumbnail.isEmpty());
  let src = valid.find((s) => s.display_id && String(s.display_id) === String(disp.id));
  if (!src) {
    const allDisps = screen.getAllDisplays();
    const di = allDisps.findIndex((d) => d.id === disp.id);
    if (di >= 0 && valid.length > 1 && valid[di]) src = valid[di];
  }
  return src || valid[0] || list[0] || null;
}

async function startScreenshotSession(fromGlobal = false) {
  if (screenshotWin && !screenshotWin.isDestroyed() && !screenshotWin._destroyed) {
    try { screenshotWin.focus(); } catch (_) {}
    return { ok: true, alreadyOpen: true };
  }
  if (ssStarting) return { ok: true, starting: true };
  ssStarting = true;
  try {
    // 全局快捷键在其它软件中/最小化/托盘触发时，截完保持用户原工作窗口在前台，不把 Onyx 拉到前台
    restoreMainFocusAfterShot = !fromGlobal && !!(mainWin && !mainWin.isDestroyed() && mainWin.isFocused() && !mainWin.isMinimized());
    const pt = screen.getCursorScreenPoint();
    const disp = screen.getDisplayNearestPoint(pt);
    const pw = Math.max(100, Math.round(disp.size.width * disp.scaleFactor));
    const ph = Math.max(100, Math.round(disp.size.height * disp.scaleFactor));
    const targetSizes = [{ width: pw, height: ph }, { width: disp.size.width, height: disp.size.height }];
    let src = null, size = null, lastDiag = '';
    // 锁屏/UAC/桌面切换或显卡瞬时抖动可能导致返回空缩略图：重试 2 次后再明确报错退出，绝不展示空黑窗口
    for (let attempt = 0; attempt < 2; attempt++) {
      const reqSz = targetSizes[attempt] || targetSizes[0];
      const sources = await withTimeout(
        desktopCapturer.getSources({ types: ['screen'], thumbnailSize: reqSz, fetchWindowIcons: false }),
        12000,
        '捕获屏幕图像超时，已取消截图'
      );
      src = pickScreenSource(sources, disp);
      if (src && !src.thumbnail.isEmpty()) {
        size = src.thumbnail.getSize();
        if (size.width > 0 && size.height > 0) break;
      }
      lastDiag = `sources=${(sources || []).length}, size=${src ? JSON.stringify(src.thumbnail.getSize()) : 'null'}`;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 220));
    }
    if (!src || !size || !size.width || !size.height) {
      closeScreenshotOverlay();
      const friendly = '当前无法读取屏幕画面（系统可能正在锁屏、显示 UAC 安全提示、屏保或切换远程桌面会话），已安全取消截图。';
      return { ok: false, error: friendly, detail: lastDiag };
    }

    const b = disp.bounds;
    const payload = {
      dataUrl: src.thumbnail.toDataURL(), imgW: size.width, imgH: size.height,
      viewW: b.width, viewH: b.height,
      bounds: { x: b.x, y: b.y, width: b.width, height: b.height },
    };
    return await openOverlayWithPayload(payload);
  } catch (err) {
    closeScreenshotOverlay();
    return { ok: false, error: (err && err.message) || String(err) };
  } finally {
    ssStarting = false;
  }
}

// 统一的覆盖层窗口构建（首帧画完才显示、崩溃/卡死自毁、全局 Esc、定时兜底、集合销毁防孤儿窗口）
async function openOverlayWithPayload(initPayload) {
  const b = initPayload.bounds || { x: 0, y: 0, width: initPayload.viewW, height: initPayload.viewH };
  const win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    title: 'OnyxScreenshotOverlay',
    frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, enableLargerThanScreen: true, skipTaskbar: true, hasShadow: false,
    backgroundColor: '#1e293b', show: false, // 首帧画布绘制完成前绝不显示
    webPreferences: {
      preload: path.join(__dirname, 'preload_ss.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false,
    },
  });
  try { win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height }, false); } catch (_) {}
  win._ssBounds = { x: b.x, y: b.y, width: b.width, height: b.height };
  overlayWindows.add(win);
  screenshotWin = win;
  win.on('page-title-updated', (ev) => ev.preventDefault());
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setMenuBarVisibility(false);
  win._ssInitPayload = {
    dataUrl: initPayload.dataUrl, imgW: initPayload.imgW, imgH: initPayload.imgH,
    viewW: initPayload.viewW, viewH: initPayload.viewH,
  };
  win._ssPainted = false;
  win.webContents.on('render-process-gone', () => { closeScreenshotOverlay(); });
  win.webContents.on('unresponsive', () => { closeScreenshotOverlay(); });
  win.webContents.on('did-fail-load', () => { closeScreenshotOverlay(); });
  win.on('closed', () => {
    overlayWindows.delete(win);
    if (screenshotWin === win) screenshotWin = null;
    cleanupOverlaySessionState();
  });
  unregisterSessionEsc();
  try {
    ssEscRegistered = globalShortcut.register('Escape', () => { cancelScreenshotSession(); });
  } catch (_) { ssEscRegistered = false; }
  if (ssMaxTimer) clearTimeout(ssMaxTimer);
  ssMaxTimer = setTimeout(() => { cancelScreenshotSession(); }, 30 * 60 * 1000);

  try {
    await withTimeout(win.loadFile(path.join(__dirname, 'screenshot.html')), 12000, '加载截图界面超时');
  } catch (err) {
    closeScreenshotOverlay();
    throw err;
  }
  if (win.isDestroyed()) return { ok: false, error: '截图窗口已关闭' };
  return { ok: true };
}

async function handleFrontendRpc(msg) {
  const { id, method, args = [] } = msg || {};
  if (!id || typeof method !== 'string') return;
  try {
    // 原生对话框由 Electron 主进程统一处理
    if (method === 'open_dialog') {
      const r = await dialog.showOpenDialog(mainWin, { title: '打开文件（可多选）', properties: ['openFile', 'multiSelections'], filters: OPEN_FILTERS });
      if (r.canceled || !r.filePaths.length) { sendToRenderer({ id, ok: true, result: { ok: false, canceled: true } }); return; }
      const results = [];
      for (const fp of r.filePaths) {
        try {
          const res = await callBackend('open_path', [fp, true]);
          results.push(res);
        } catch (e) {
          results.push({ ok: false, error: fp + '：' + (e.message || e) });
        }
      }
      sendToRenderer({ id, ok: true, result: { ok: true, batch: results } });
      return;
    }
    if (method === 'save_as') {
      const [suggested, content, encoding, newline] = args;
      const baseSuggested = suggested || 'untitled.txt';
      const sExt = path.extname(baseSuggested).toLowerCase().replace(/^\./, '') || 'txt';
      const filters = buildSaveFilters(sExt);
      const dlgOpts = { title: '另存为', defaultPath: baseSuggested, defaultExtension: sExt, filters };
      let r = null;
      if (process.env.MOJIAN_SELFTEST) {
        try {
          if (process.env.MOJIAN_STATE_DIR) {
            fs.writeFileSync(path.join(process.env.MOJIAN_STATE_DIR, 'save_as_last_opts.json'), JSON.stringify(dlgOpts, null, 2), 'utf-8');
            fs.appendFileSync(path.join(process.env.MOJIAN_STATE_DIR, 'save_as_opts_history.jsonl'), JSON.stringify(dlgOpts) + '\n', 'utf-8');
          }
        } catch (_) {}
      }
      if (process.env.MOJIAN_SELFTEST && mockSaveAsQueue.length) {
        const item = mockSaveAsQueue.shift();
        if (item === 'CANCEL') r = { canceled: true };
        else if (typeof item === 'string') {
          const fp = path.extname(item) ? item : item + '.' + filters[0].extensions[0];
          r = { canceled: false, filePath: fp };
        } else r = item;
      }
      if (!r) r = await dialog.showSaveDialog(mainWin, dlgOpts);
      if (r.canceled || !r.filePath) { sendToRenderer({ id, ok: true, result: { ok: false, canceled: true } }); return; }
      const res = await callBackend('save', [r.filePath, content, encoding || 'utf-8', newline || 'CRLF']);
      sendToRenderer({ id, ok: true, result: res });
      return;
    }
    if (method === 'export_html') {
      const [suggested, htmlText] = args;
      const base = (suggested || 'document.md').replace(/\.[^.]+$/, '') + '.html';
      const r = await dialog.showSaveDialog(mainWin, { title: '导出为 HTML', defaultPath: base, filters: [{ name: '网页文件', extensions: ['html'] }] });
      if (r.canceled || !r.filePath) { sendToRenderer({ id, ok: true, result: { ok: false, canceled: true } }); return; }
      const res = await callBackend('export_html_to', [r.filePath, htmlText]);
      sendToRenderer({ id, ok: true, result: res });
      return;
    }
    if (method === 'browse_image') {
      const r = await dialog.showOpenDialog(mainWin, {
        title: '插入图片', properties: ['openFile'],
        filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }],
      });
      if (r.canceled || !r.filePaths.length) { sendToRenderer({ id, ok: true, result: { canceled: true } }); return; }
      const res = await callBackend('browse_image_for', [r.filePaths[0]]);
      sendToRenderer({ id, ok: true, result: res });
      return;
    }
    if (method === 'big_export_search') {
      const [sid, q, useRegex, cs] = args;
      const r = await dialog.showSaveDialog(mainWin, { title: '导出全部匹配行', defaultPath: '搜索结果.txt', filters: [{ name: '文本文件', extensions: ['txt'] }] });
      if (r.canceled || !r.filePath) { sendToRenderer({ id, ok: true, result: { ok: false, canceled: true } }); return; }
      const res = await callBackend('big_export_search_to', [sid, q, useRegex, cs, r.filePath]);
      sendToRenderer({ id, ok: true, result: res });
      return;
    }
    if (method === 'big_convert_encoding') {
      const [sid, targetEncoding] = args;
      const defName = targetEncoding === 'utf-8' ? '转码_utf8.txt' : '转码_gbk.txt';
      const r = await dialog.showSaveDialog(mainWin, { title: '另存编码副本', defaultPath: defName, filters: [{ name: '文本文件', extensions: ['txt', 'log'] }] });
      if (r.canceled || !r.filePath) { sendToRenderer({ id, ok: true, result: { ok: false, canceled: true } }); return; }
      const res = await callBackend('big_convert_to', [sid, targetEncoding, r.filePath]);
      sendToRenderer({ id, ok: true, result: res });
      return;
    }
    if (method === 'create_desktop_shortcut') {
      try {
        const targetExe = getLauncherExe();
        const desktopDir = process.env.MOJIAN_TEST_DESKTOP_DIR || app.getPath('desktop');
        const lnkPath = path.join(desktopDir, 'Onyx.lnk');
        const ok = shell.writeShortcutLink(lnkPath, 'create', {
          target: targetExe,
          args: '',
          cwd: path.dirname(targetExe),
          workingDir: path.dirname(targetExe),
          icon: targetExe,
          iconIndex: 0,
          description: 'Onyx - 轻量安全文本与代码编辑器',
        });
        sendToRenderer({ id, ok: true, result: { ok: Boolean(ok), path: lnkPath, target: targetExe, error: ok ? undefined : '创建快捷方式失败' } });
      } catch (err) {
        sendToRenderer({ id, ok: true, result: { ok: false, error: err.message || String(err) } });
      }
      return;
    }
    if (method === 'open_data_folder') {
      try {
        const prefs = await callBackend('get_prefs', []);
        await shell.openPath(prefs.data_dir);
        sendToRenderer({ id, ok: true, result: { ok: true } });
      } catch (err) {
        sendToRenderer({ id, ok: true, result: { ok: false, error: err.message || String(err) } });
      }
      return;
    }
    if (method === 'pick_data_folder') {
      try {
        const curPrefs = await callBackend('get_prefs', []).catch(() => ({}));
        const r = await dialog.showOpenDialog(mainWin, {
          title: '选择 Onyx 数据保存目录（偏好、快捷键与恢复副本）',
          defaultPath: (curPrefs && curPrefs.data_dir) || getDefaultDataDir(),
          properties: ['openDirectory', 'createDirectory'],
        });
        if (r.canceled || !r.filePaths.length) { sendToRenderer({ id, ok: true, result: { ok: false, canceled: true } }); return; }
        sendToRenderer({ id, ok: true, result: { ok: true, path: r.filePaths[0] } });
      } catch (err) {
        sendToRenderer({ id, ok: true, result: { ok: false, error: err.message || String(err) } });
      }
      return;
    }
    if (method === 'pick_compare_file') {
      const r = await dialog.showOpenDialog(mainWin, { title: '选择要对比的文件', properties: ['openFile'], filters: OPEN_FILTERS });
      if (r.canceled || !r.filePaths.length) { sendToRenderer({ id, ok: true, result: { ok: false, canceled: true } }); return; }
      const res = await callBackend('read_for_compare', [r.filePaths[0]]);
      sendToRenderer({ id, ok: true, result: res });
      return;
    }
    if (method === 'start_screenshot') {
      const r = await startScreenshotSession();
      sendToRenderer({ id, ok: true, result: r });
      if (r && r.ok === false) sendToRenderer({ type: 'screenshot_error', error: r.error });
      return;
    }
    if (method === 'open_external') {
      const url = args[0];
      let safeUrl = null;
      try {
        if (typeof url === 'string' && url.length <= 4096 && url === url.trim() && !/[\\\x00-\x1f]/.test(url)) {
          const u = new URL(url);
          if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname && !u.username && !u.password) safeUrl = u.href;
        }
      } catch (_) { safeUrl = null; }
      if (safeUrl) {
        await shell.openExternal(safeUrl);
        sendToRenderer({ id, ok: true, result: { ok: true } });
      } else {
        sendToRenderer({ id, ok: true, result: { ok: false, error: '已阻止非安全 http/https 链接' } });
      }
      return;
    }

    const result = await callBackend(method, args);
    if (method === 'get_initial') {
      mainWindowInitialized = true;
      if (pendingExternalPaths.length) {
        setTimeout(() => flushPendingExternalPaths(), 450);
      }
    }
    if (method === 'set_pref' && args && args[0] === 'closeAction' && result && result.ok) {
      closeActionPref = result.prefs && result.prefs.closeAction === 'tray' ? 'tray' : 'exit';
    }
    if (method === 'save_hotkeys' && result && result.ok) {
      syncGlobalShotFromMapping(args && args[0]);
    }
    if (method === 'change_data_dir' && result && result.ok) {
      closeActionPref = (result.prefs && result.prefs.closeAction === 'tray') ? 'tray' : 'exit';
      try { const hk = await callBackend('get_hotkeys', []); syncGlobalShotFromMapping(hk); } catch (_) {}
    }
    sendToRenderer({ id, ok: true, result });
  } catch (err) {
    sendToRenderer({ id, ok: false, error: err.message || String(err) });
  }
}

// ---------------- 系统全局截图快捷键（最小化、后台、驻留托盘时均可触发） ----------------
function comboToElectronAccelerator(combo) {
  if (!combo || typeof combo !== 'string') return '';
  const rawParts = combo.split('+');
  const keyToken = rawParts[rawParts.length - 1] || '';
  const modTokens = rawParts.slice(0, -1).filter(Boolean);
  const accelMods = [];
  for (const m of modTokens) {
    if (m === 'Ctrl') accelMods.push('Control');
    else if (m === 'Alt') accelMods.push('Alt');
    else if (m === 'Shift') accelMods.push('Shift');
    else if (m === 'Meta') accelMods.push('Super');
    else return '';
  }
  const keyMap = { Enter: 'Return', Escape: 'Escape', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Backspace: 'Backspace', Tab: 'Tab' };
  let k = keyMap[keyToken] || keyToken;
  if (k === '+') k = '=';
  if (!k || k.length > 12) return '';
  return accelMods.concat([k]).join('+');
}

function unregisterGlobalShot() {
  if (globalShotAccel) {
    try { globalShortcut.unregister(globalShotAccel); } catch (_) {}
  }
  globalShotAccel = '';
  globalShotActive = false;
}

function broadcastGlobalShotState(extra) {
  sendToRenderer(Object.assign({ type: 'global_shot_state', active: globalShotActive, accelerator: globalShotAccel }, extra || {}));
}

function syncGlobalShotFromMapping(mapping) {
  const defaultCombo = 'Ctrl+Shift+A';
  let combo = defaultCombo;
  if (mapping && typeof mapping === 'object' && Object.prototype.hasOwnProperty.call(mapping, 'shot.region')) {
    combo = typeof mapping['shot.region'] === 'string' ? mapping['shot.region'] : '';
  }
  unregisterGlobalShot();
  if (!combo) {
    broadcastGlobalShotState({ combo: '' });
    return;
  }
  const acc = comboToElectronAccelerator(combo);
  let ok = false;
  try { if (acc) ok = globalShortcut.register(acc, onGlobalShotTriggered); } catch (_) { ok = false; }
  if (ok) {
    globalShotAccel = acc;
    globalShotActive = true;
  }
  broadcastGlobalShotState({ combo, ok, accelerator: ok ? acc : '' });
}

function onGlobalShotTriggered() {
  const now = Date.now();
  if (now - globalShotLastAt < 700) return; // 防抖：按住连发/连按不会瞬间叠多个截图
  globalShotLastAt = now;
  startScreenshotSession(true).then((r) => { if (r && r.ok === false) sendToRenderer({ type: 'screenshot_error', error: r.error }); }).catch(() => {});
}

// ---------------- 退出/托盘共用的「逐文件单独确认」流程 ----------------
function traceCloseFlow(obj) {
  try {
    if (process.env.MOJIAN_SELFTEST && process.env.MOJIAN_STATE_DIR) {
      const f = path.join(process.env.MOJIAN_STATE_DIR, 'close_flow_trace.json');
      let prev = [];
      try { if (fs.existsSync(f)) prev = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) {}
      if (!Array.isArray(prev)) prev = [];
      prev.push(obj);
      fs.writeFileSync(f, JSON.stringify(prev, null, 2), 'utf-8');
    }
  } catch (_) {}
}
function askCloseNative(options) {
  if (process.env.MOJIAN_SELFTEST && Array.isArray(mockCloseDialogs)) {
    const v = mockCloseDialogs.length ? mockCloseDialogs.shift() : 2;
    traceCloseFlow({ step: 'ask', title: options.title, choice: v, remainingChoices: mockCloseDialogs.length });
    return v;
  }
  return dialog.showMessageBoxSync(mainWin, options);
}

async function collectPerFileCloseDecisions(actionTitle) {
  const st = await callBackend('get_close_state', []);
  let items = (st && Array.isArray(st.dirty_tabs) && st.dirty_tabs.length)
    ? st.dirty_tabs.slice()
    : (st && st.dirty ? [{ key: '', path: st.path || null, content: st.buffer || '', encoding: st.encoding || 'utf-8', newline: st.newline || 'CRLF' }] : []);
  traceCloseFlow({ step: 'start', action: actionTitle, dirtyCount: items.length, items: items.map((t) => ({ key: t.key, path: t.path, len: String(t.content || '').length, dirty: true })) });
  if (!items.length) return { ok: true, count: 0 };
  const prefs = await callBackend('get_prefs', []).catch(() => ({ auto_backup: true }));
  const backupOn = !prefs || prefs.auto_backup !== false;
  const discardItems = [];
  const total = items.length;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  for (let idx = 0; idx < total; idx++) {
    const tab = items[idx];
    const label = tab.path ? path.basename(tab.path) : `未命名文件-${idx + 1}`;
    const preview = String(tab.content || '').replace(/\r/g, '').slice(0, 160);
    // 让后台主窗口同步切到正在确认的标签，用户能直接看到对应文件内容
    sendToRenderer({ type: 'focus_tab_for_close', key: tab.key || '', path: tab.path || null });
    await sleep(110);
    const detail = `${tab.path || '尚未保存到磁盘'}\n\n${preview || ''}`;
    const choice = askCloseNative({
      type: 'question',
      title: `${actionTitle} ${idx + 1}/${total}`,
      message: total > 1 ? `「${label}」有未保存修改 · 第 ${idx + 1}/${total} 个` : `「${label}」有未保存的更改`,
      detail,
      buttons: ['保存', '不保存', '取消'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (choice === 2 || choice === -1) {
      sendToRenderer({ type: 'close_aborted', message: `已取消剩余文件的确认：前面已保存的修改已写盘，未处理的 ${total - idx} 个标签仍保持打开。` });
      return { ok: false, aborted: true };
    }
    if (choice === 0) {
      let target = tab.path || null;
      if (!target) {
        let r;
        if (process.env.MOJIAN_SELFTEST && Array.isArray(mockCloseDialogs)) {
          // 模拟态下绝不弹真实另存对话框（防止测试卡死在不可见的原生模态框上）
          const p = mockSavePaths.length ? mockSavePaths.shift() : 'CANCEL';
          traceCloseFlow({ step: 'save_dialog_mock', target: p });
          r = p === 'CANCEL' ? { canceled: true } : { canceled: false, filePath: p };
        } else {
          r = await dialog.showSaveDialog(mainWin, {
            title: `保存第 ${idx + 1} 个未命名文件`,
            defaultPath: `未命名-${idx + 1}.txt`,
            filters: [{ name: '文本文件', extensions: ['txt'] }, { name: 'Markdown', extensions: ['md'] }],
          });
        }
        if (r.canceled || !r.filePath) {
          sendToRenderer({ type: 'close_aborted', message: '未选择保存位置，已停止剩余文件的关闭确认，所有未处理标签保留打开。' });
          return { ok: false, aborted: true };
        }
        target = r.filePath;
      }
      const res = await callBackend('save_tab_buffer', [target, tab.content || '', tab.encoding || 'utf-8', tab.newline || 'CRLF']);
      traceCloseFlow({ step: 'save_result', target, ok: !!(res && res.ok), error: (res && res.error) || null });
      if (!res || !res.ok) {
        if (mainWin && !mainWin.isDestroyed()) {
          dialog.showMessageBoxSync(mainWin, { type: 'error', title: '保存失败', message: `「${label}」保存失败，已停止后续关闭：\n` + ((res && res.error) || '未知错误') });
        }
        return { ok: false, aborted: true };
      }
      sendToRenderer({ type: 'external_tab_saved', key: tab.key || '', path: target, content: tab.content || '', mtime: (res.file && res.file.mtime) || Date.now() / 1000 });
      await sleep(90);
    } else if (choice === 1) {
      discardItems.push({ path: tab.path || null, content: tab.content || '', encoding: tab.encoding || 'utf-8', newline: tab.newline || 'CRLF' });
    }
  }

  if (discardItems.length && backupOn) {
    const bak = await callBackend('save_recovery_backup', [discardItems]).catch((e) => ({ ok: false, error: String(e && e.message || e) }));
    if (!bak || !bak.ok) {
      if (mainWin && !mainWin.isDestroyed()) {
        dialog.showMessageBoxSync(mainWin, { type: 'error', title: '恢复副本写入失败', message: '写入本机恢复副本失败，为保护数据已取消本次' + actionTitle + '。原窗口保持打开。' });
      }
      return { ok: false, aborted: true };
    }
  }
  return { ok: true, count: total, discardCount: discardItems.length };
}

async function handleMinimizeToTrayRequest() {
  const r = await collectPerFileCloseDecisions('最小化到托盘确认');
  if (!r.ok) return;
  // 全部文件已逐个确认处理：释放后端所有文档/大文件 mmap/启动路径并回收内存，销毁主窗口只留托盘
  await callBackend('release_all_documents', []).catch(() => {});
  ensureTray();
  trayResident = true;
  allowClose = true;
  const w = mainWin;
  if (w && !w.isDestroyed()) w.destroy();
}

function ensureTray() {
  if (trayIcon) return;
  try {
    const iconPath = path.join(__dirname, 'tray.png');
    const nimg = nativeImage.createFromPath(iconPath);
    trayIcon = new Tray(nimg.isEmpty() ? path.join(__dirname, 'icon.ico') : nimg);
    trayIcon.setToolTip('Onyx（驻留托盘 · 文件已全部关闭）');
    const ctxMenu = Menu.buildFromTemplate([
      { label: '打开 Onyx（全新空白文件）', click: () => restoreFromTray() },
      { type: 'separator' },
      { label: '退出 Onyx（彻底结束程序）', click: () => quitFromTray() },
    ]);
    trayIcon.setContextMenu(ctxMenu);
    trayIcon.on('click', () => restoreFromTray());
    trayIcon.on('double-click', () => restoreFromTray());
  } catch (_) {}
}

function flushPendingExternalPaths() {
  if (!mainWindowInitialized || !mainWin || mainWin.isDestroyed() || !pendingExternalPaths.length) return;
  const batch = pendingExternalPaths.splice(0, pendingExternalPaths.length);
  for (const p of batch) {
    try { mainWin.webContents.send('backend-msg', { type: 'open_external_file', path: p }); } catch (_) {}
  }
}

function restoreFromTray() {
  trayResident = false;
  if (mainWin && !mainWin.isDestroyed()) {
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.show();
    mainWin.focus();
  } else {
    createWindow();
  }
}

function quitFromTray() {
  trayResident = false;
  allowClose = true;
  app.quit();
}

async function handleCloseRequest() {
  if (closingInProgress) return;
  closingInProgress = true;
  try {
    if (closeActionPref === 'tray' && !trayResident) {
      await handleMinimizeToTrayRequest();
      return;
    }
    const r = await collectPerFileCloseDecisions('退出确认');
    if (!r.ok) return;
    sendToRenderer({ type: 'clean_quitting' });
    await callBackend('clear_crash_snapshot', []).catch(() => {});
    allowClose = true;
    if (mainWin) mainWin.close();
  } catch (e) {
    // 安全原则：读取关闭状态异常时绝不静默丢弃未保存内容，保持窗口开启
    try { dialog.showMessageBoxSync(mainWin, { type: 'warning', title: '提示', message: '退出前状态检查出现异常，已保留当前窗口不退出，请先手动保存文件。' }); } catch (_) {}
  } finally {
    closingInProgress = false;
  }
}

function createWindow() {
  trayResident = false;
  allowClose = false;
  mainWindowInitialized = false;
  mainWin = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 680,
    minHeight: 460,
    title: 'Onyx',
    icon: path.resolve(__dirname, 'icon.ico'),
    backgroundColor: '#f6f7f9',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      spellcheck: false,
      partition: 'onyx-memory-session',
    },
  });

  mainWin.once('ready-to-show', () => mainWin.show());
  // 每次窗口加载完成（含托盘驻留后重建新窗口）若后端已就绪，必须重新补发 bridge_ready，否则新窗口桥一直排队
  mainWin.webContents.on('did-finish-load', () => { if (backendReady) sendToRenderer({ type: 'bridge_ready' }); });

  // 禁止打开新窗口、禁止页面自行导航到非本地地址
  mainWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const expectedHtmlUrl = pathToFileURL(process.env.MOJIAN_INDEX_PATH || path.join(__dirname, 'index.html')).href;
  mainWin.webContents.on('will-navigate', (ev, url) => {
    // 只允许停留在本应用自身页面，禁止链接把编辑器主窗口导航到其它本地 HTML 或外部页面
    if (url !== expectedHtmlUrl) ev.preventDefault();
  });

  mainWin.on('close', (ev) => {
    if (overlayWindows.size) closeScreenshotOverlay();
    if (!allowClose) {
      ev.preventDefault();
      handleCloseRequest();
    }
  });
  mainWin.on('closed', () => { mainWin = null; });

  // 加载构建好的 index.html（与主进程同目录）
  const htmlFile = path.join(__dirname, 'index.html');
  if (process.env.MOJIAN_INDEX_PATH) {
    mainWin.loadFile(process.env.MOJIAN_INDEX_PATH);
  } else {
    mainWin.loadFile(htmlFile);
  }

    // 本地回归测试钩子：仅当显式设置 MOJIAN_SELFTEST（指向存在的 .js 文件）时注入测试脚本
  const selfTestPath = process.env.MOJIAN_SELFTEST ? path.resolve(process.env.MOJIAN_SELFTEST) : '';
  if (selfTestPath && selfTestPath.endsWith('.js') && fs.existsSync(selfTestPath)) {
    mainWin.webContents.on('did-finish-load', () => {
      setTimeout(() => {
        const testCode = fs.readFileSync(process.env.MOJIAN_SELFTEST, 'utf8');
        mainWin.webContents.executeJavaScript(testCode).catch((e) => {
          fs.writeFileSync(process.env.MOJIAN_SELFTEST + '.err', String(e));
          app.quit();
        });
      }, 500);
    });
    // 暴露给测试脚本的截图能力（通过 console 特殊指令触发）
    mainWin.webContents.on('console-message', async (_ev, level, message) => {
      if (level >= 2 && process.env.MOJIAN_STATE_DIR) {
        try { fs.appendFileSync(path.join(process.env.MOJIAN_STATE_DIR, 'renderer_console.log'), `[L${level}] ` + String(message).slice(0, 600) + '\n'); } catch (_) {}
      }
      if (typeof message === 'string' && message.startsWith('__SHOT__:')) {
        const outPath = message.slice('__SHOT__:'.length);
        try {
          const img = await mainWin.webContents.capturePage();
          fs.writeFileSync(outPath, img.toPNG());
        } catch (_) {}
      } else if (typeof message === 'string' && message.startsWith('__RESULT_B64__:')) {
        try {
          const b64 = message.slice('__RESULT_B64__:'.length);
          const outFile = process.env.MOJIAN_SELFTEST + '.result.json';
          fs.writeFileSync(outFile, Buffer.from(b64, 'base64'));
        } catch (_) {}
      } else if (typeof message === 'string' && message.startsWith('__RESIZE__:')) {
        const parts = message.slice('__RESIZE__:'.length).split(',').map(Number);
        if (parts.length === 2 && parts[0] >= 640 && parts[1] >= 420 && mainWin) {
          mainWin.setSize(parts[0], parts[1]);
        }
      } else if (typeof message === 'string' && message.startsWith('__EXT_MODIFY__:')) {
        // 仅供自测模拟外部程序修改磁盘文件：格式 __EXT_MODIFY__:文件路径
        try {
          const target = message.slice('__EXT_MODIFY__:'.length);
          const original = fs.readFileSync(target, 'utf8');
          fs.writeFileSync(target, original + '\n外部程序新写入的一行内容EXT_NEW\n', 'utf8');
          const future = new Date(Date.now() + 5000);
          fs.utimesSync(target, future, future);
        } catch (_) {}
      } else if (typeof message === 'string' && message.startsWith('__CHECK_CRASH_SNAP__:')) {
        // 仅供自测在指定测试点记录 crash_snapshot.json 是否存在
        try {
          const tag = message.slice('__CHECK_CRASH_SNAP__:'.length).replace(/[^\w]/g, '');
          const sd = process.env.MOJIAN_STATE_DIR || '';
          if (sd && tag) {
            const f = path.join(sd, 'crash_snapshot.json');
            fs.writeFileSync(path.join(sd, 'snapcheck_' + tag + '.txt'), fs.existsSync(f) ? 'EXISTS' : 'DELETED');
          }
        } catch (_) {}
      } else if (typeof message === 'string' && message.startsWith('__RUN_SCREENSHOT_TEST__:')) {
        // 仅供自测：启动截图覆盖层，模拟鼠标框选+矩形/文字标注，点「复制截图」写入真实剪贴板
        (async () => {
          const tag = message.slice('__RUN_SCREENSHOT_TEST__:'.length).replace(/[^\w]/g, '') || 't1';
          const sd = process.env.MOJIAN_STATE_DIR || '';
          const report = (obj) => {
            try { fs.writeFileSync(path.join(sd, 'ss_test_' + tag + '.json'), JSON.stringify(obj, null, 2), 'utf-8'); } catch (_) {}
          };
          try {
            await startScreenshotSession();
            // 等待截图页初始化完成
            for (let i = 0; i < 50; i++) {
              if (!screenshotWin) break;
              try {
                const okBg = await screenshotWin.webContents.executeJavaScript("document.readyState === 'complete' && !!document.getElementById('cv')");
                if (okBg) { await new Promise(r => setTimeout(r, 600)); break; }
              } catch (_) {}
              await new Promise(r => setTimeout(r, 120));
            }
            if (!screenshotWin) { report({ ok: false, error: 'overlay missing' }); return; }
            // 模拟拖拽框选 (80,80) -> (520,380)，画矩形、打字标注，然后点复制
            await screenshotWin.webContents.executeJavaScript(`(async () => {
              const sleep = (ms) => new Promise(r => setTimeout(r, ms));
              const cv = document.getElementById('cv');
              const fire = (type, x, y) => cv.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
              fire('mousedown', 80, 80);
              window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 520, clientY: 380 }));
              fire('mouseup', 520, 380);
              await sleep(150);
              // 矩形标注
              document.querySelector('[data-tool="rect"]').click();
              fire('mousedown', 120, 120);
              window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 260, clientY: 210 }));
              fire('mouseup', 260, 210);
              // 文字标注
              document.querySelector('[data-tool="text"]').click();
              fire('mousedown', 150, 280);
              await sleep(150);
              const ti = document.getElementById('text-input');
              ti.value = '重点标记文字';
              ti.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
              await sleep(100);
              return { selW: document.getElementById('size-badge').textContent, toolbarShown: document.getElementById('tool-bar').style.display };
            })()`).then((simInfo) => {
              // 在复制前用覆盖层画布原生截图作为界面证据
              if (sd && screenshotWin) {
                screenshotWin.webContents.capturePage().then((img) => {
                  try { fs.writeFileSync(path.join(sd, 'ss_overlay_' + tag + '.png'), img.toPNG()); } catch (_) {}
                  if (screenshotWin) screenshotWin.webContents.executeJavaScript("document.getElementById('btn-done').click()");
                });
              } else if (screenshotWin) {
                screenshotWin.webContents.executeJavaScript("document.getElementById('btn-done').click()");
              }
              setTimeout(() => {
                const ci = clipboard.readImage();
                const csz = ci.getSize();
                report({ ok: !ci.isEmpty(), size: csz, sim: simInfo, overlayClosed: !screenshotWin });
                sendToRenderer({ type: 'ss_test_done' });
              }, 900);
            });
          } catch (err) {
            report({ ok: false, error: String(err && err.message || err) });
          }
        })();
      } else if (typeof message === 'string' && message === '__RUN_SS_ADVANCED_TEST__') {
        // 仅供自测：1) 真实抓屏（若系统锁屏等导致失败，必须安全失败不留黑屏窗） 2) 合成位图覆盖层全工具像素级测试 + 渲染崩溃自毁
        (async () => {
          const sd = process.env.MOJIAN_STATE_DIR || '';
          const report = (obj) => {
            try { fs.writeFileSync(path.join(sd, 'ss_advanced_result.json'), JSON.stringify(obj, null, 2), 'utf-8'); } catch (_) {}
          };
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const out = { checks: [] };
          const ck = (name, pass, detail) => { out.checks.push({ name, pass: !!pass, detail: String(detail || '') }); };
          try {
            const realR = await startScreenshotSession(false);
            out.realCaptureOk = !!(realR && realR.ok);
            if (realR && realR.ok) {
              let ovReal = screenshotWin;
              for (let i = 0; i < 40; i++) { if (ovReal && ovReal.isVisible() && ovReal._ssPainted) break; await sleep(100); }
              ck('真实抓屏成功时覆盖层首帧绘制完成后才显示', !!(ovReal && ovReal.isVisible() && ovReal._ssPainted), '');
              cancelScreenshotSession();
              await sleep(250);
              ck('真实抓屏覆盖层取消后干净关闭无残留', overlayWindows.size === 0 && !screenshotWin, '');
            } else {
              await sleep(300);
              ck('系统安全桌面/锁屏等导致抓不到屏幕时优雅报错且 0 残留置顶窗口（不黑屏）', realR && realR.ok === false && !!realR.error && overlayWindows.size === 0 && !screenshotWin, (realR && realR.error || '') + ' ' + (realR && realR.detail || ''));
            }

            // 由主窗口离屏 canvas 生成 1600×900 彩色测试位图（不读取系统锁屏画面，测试自身绘制画布能力）
            const synth = await mainWin.webContents.executeJavaScript(`(() => {
              const c = document.createElement('canvas'); c.width = 1600; c.height = 900;
              const x = c.getContext('2d');
              x.fillStyle = '#e8eef7'; x.fillRect(0, 0, 1600, 900);
              for (let i = 0; i < 16; i++) {
                for (let j = 0; j < 9; j++) {
                  x.fillStyle = (i + j) % 2 ? '#d5e3f5' : '#f3f6fb';
                  x.fillRect(i * 100, j * 100, 100, 100);
                }
              }
              x.fillStyle = '#1e3a8a'; x.font = 'bold 36px sans-serif';
              x.fillText('Onyx Screenshot Synthetic Test Pattern 12345', 60, 60);
              x.fillStyle = '#334155'; x.font = '20px sans-serif';
              x.fillText('Sensitive Phone: 13800138000 | Password: demo123456', 60, 105);
              return c.toDataURL('image/png');
            })()`);
            restoreMainFocusAfterShot = true;
            const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
            const b = disp.bounds;
            const vw = Math.min(1280, b.width), vh = Math.min(760, b.height);
            const rOpen = await openOverlayWithPayload({ dataUrl: synth, imgW: 1600, imgH: 900, viewW: vw, viewH: vh, bounds: { x: b.x, y: b.y, width: vw, height: vh } });
            let ov = screenshotWin;
            for (let i = 0; i < 50; i++) { if (ov && ov.isVisible() && ov._ssPainted) break; await sleep(100); }
            ck('合成位图覆盖层首帧绘制完成后才显示（无黑底闪屏）', !!(rOpen && rOpen.ok && ov && ov.isVisible() && ov._ssPainted), '');
            ck('截图会话期间全局 Esc 兜底快捷键已注册（焦点被抢也能退出）', ssEscRegistered && globalShortcut.isRegistered('Escape'), '');
            await sleep(200);
            if (ov && !ov.isDestroyed()) {
              const drawReport = await ov.webContents.executeJavaScript(`(async () => {
                const sleep = (ms) => new Promise(r => setTimeout(r, ms));
                const cv = document.getElementById('cv');
                const ctx = cv.getContext('2d');
                const fire = (type, x, y) => {
                  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
                  (type === 'mousedown' ? cv : window).dispatchEvent(ev);
                };
                const vw = window.innerWidth, vh = window.innerHeight;
                const x0 = 20, y0 = 60, x1 = vw - 20, y1 = vh - 20;
                fire('mousedown', x0, y0); fire('mousemove', x1, y1); fire('mouseup', x1, y1);
                await sleep(80);
                const toolBtns = Array.from(document.querySelectorAll('[data-tool]')).map(b => b.getAttribute('data-tool'));
                const tbText = Array.from(document.querySelectorAll('#btn-done, #btn-cancel')).map(b => b.textContent.trim()).join('|');
                const barRect = document.getElementById('tool-bar').getBoundingClientRect();
                const barFits = barRect.left >= 0 && barRect.right <= vw && barRect.bottom <= vh;
                const px = (rx, ry) => [x0 + (x1 - x0) * rx, y0 + (y1 - y0) * ry];

                document.querySelector('[data-width="6"]').click();
                document.getElementById('opt-dash').click();
                document.querySelector('[data-tool="rect"]').click();
                let a = px(0.04, 0.05), b2 = px(0.2, 0.22);
                fire('mousedown', a[0], a[1]); fire('mousemove', b2[0], b2[1]); fire('mouseup', b2[0], b2[1]);

                document.getElementById('opt-dash').click();
                document.querySelector('[data-width="3.5"]').click();
                document.querySelector('[data-tool="circle"]').click();
                a = px(0.23, 0.05); b2 = px(0.38, 0.24);
                fire('mousedown', a[0], a[1]); fire('mousemove', b2[0], b2[1]); fire('mouseup', b2[0], b2[1]);

                document.querySelector('[data-tool="ellipse"]').click();
                a = px(0.4, 0.05); b2 = px(0.58, 0.22);
                fire('mousedown', a[0], a[1]); fire('mousemove', b2[0], b2[1]); fire('mouseup', b2[0], b2[1]);

                document.querySelector('[data-tool="triangle"]').click();
                a = px(0.6, 0.05); b2 = px(0.75, 0.22);
                fire('mousedown', a[0], a[1]); fire('mousemove', b2[0], b2[1]); fire('mouseup', b2[0], b2[1]);

                document.querySelector('[data-tool="line"]').click();
                a = px(0.05, 0.3); b2 = px(0.25, 0.3);
                fire('mousedown', a[0], a[1]); fire('mousemove', b2[0], b2[1]); fire('mouseup', b2[0], b2[1]);

                document.getElementById('opt-dash').click();
                document.querySelector('[data-tool="arrow"]').click();
                a = px(0.3, 0.3); b2 = px(0.5, 0.38);
                fire('mousedown', a[0], a[1]); fire('mousemove', b2[0], b2[1]); fire('mouseup', b2[0], b2[1]);
                document.getElementById('opt-dash').click();

                document.querySelector('[data-tool="polyline"]').click();
                for (const [rx, ry] of [[0.55, 0.32], [0.62, 0.4], [0.7, 0.3], [0.78, 0.42]]) {
                  const p = px(rx, ry); fire('mousedown', p[0], p[1]); fire('mouseup', p[0], p[1]);
                  await sleep(25);
                }
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
                await sleep(60);

                document.querySelector('[data-fontsize="28"]').click();
                document.querySelector('[data-color="#ef4444"]').click();
                document.querySelector('[data-tool="text"]').click();
                const tp = px(0.08, 0.56);
                fire('mousedown', tp[0], tp[1]);
                await sleep(80);
                const ti = document.getElementById('text-input');
                ti.value = '重点标注A';
                ti.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
                await sleep(60);

                document.querySelector('[data-color="#22c55e"]').click();
                document.querySelector('[data-tool="text"]').click();
                const tp2 = px(0.4, 0.68);
                fire('mousedown', tp2[0], tp2[1]);
                await sleep(80);
                ti.value = '绿色粗体文字B';
                ti.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
                await sleep(60);

                document.querySelector('[data-tool="mosaic"]').click();
                a = px(0.65, 0.58); b2 = px(0.9, 0.76);
                fire('mousedown', a[0], a[1]); fire('mousemove', b2[0], b2[1]); fire('mouseup', b2[0], b2[1]);
                await sleep(60);

                const countColor = (fn) => {
                  const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
                  let c = 0;
                  for (let i = 0; i < d.length; i += 4) { const r = d[i], g = d[i+1], b = d[i+2]; if (fn(r, g, b)) c++; }
                  return c;
                };
                const isRed = (r, g, b) => r > 205 && g < 95 && b < 95;
                const isGreen = (r, g, b) => g > 150 && r < 90 && b < 110;
                const redBefore = countColor(isRed);
                const greenBefore = countColor(isGreen);
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
                await sleep(30);
                const greenAfterUndoMosaic = countColor(isGreen);
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
                await sleep(30);
                const greenAfterUndoText = countColor(isGreen);
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
                await sleep(30);
                const redAfterUndoText = countColor(isRed);
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true }));
                await sleep(30);
                const redAfterRedoText = countColor(isRed);

                document.querySelector('[data-tool="rect"]').click();
                const r1 = px(0.8, 0.05), r2 = px(0.94, 0.2);
                fire('mousedown', r1[0], r1[1]); fire('mousemove', r2[0], r2[1]); fire('mouseup', r2[0], r2[1]);
                document.querySelector('[data-tool="mosaic"]').click();
                const m1 = px(0.66, 0.6), m2 = px(0.92, 0.78);
                fire('mousedown', m1[0], m1[1]); fire('mousemove', m2[0], m2[1]); fire('mouseup', m2[0], m2[1]);
                await sleep(40);
                return { toolBtns, tbText, barFits, barW: Math.round(barRect.width), redBefore, greenBefore, greenAfterUndoMosaic, greenAfterUndoText, redAfterUndoText, redAfterRedoText };
              })()`);
              ck('截图工具栏含 11 个工具按钮与虚线开关且右侧统一中文「保存截图 / 取消」，工具栏完整落在屏幕内',
                drawReport.toolBtns.length === 11 && drawReport.tbText === '保存截图|取消' && drawReport.barFits, `barW=${drawReport.barW}, text=${drawReport.tbText}`);
              ck('全部图形与文字标注在画布真实绘制出对应颜色像素（红色、绿色标注像素均存在）',
                drawReport.redBefore > 100 && drawReport.greenBefore > 50, `red=${drawReport.redBefore}, green=${drawReport.greenBefore}`);
              ck('撤销(Ctrl+Z)与重做(Ctrl+Y)精确作用于对应标注图层（撤销文字像素减少、重做恢复）',
                drawReport.greenAfterUndoText < drawReport.greenBefore && drawReport.redAfterUndoText < drawReport.redBefore && drawReport.redAfterRedoText > drawReport.redAfterUndoText,
                JSON.stringify(drawReport));

              const cap = await ov.webContents.capturePage();
              try { fs.writeFileSync(path.join(sd, 'ss_all_tools_canvas.png'), cap.toPNG()); } catch (_) {}
              fs.writeFileSync(path.join(sd, 'ss_toolbar_layout.json'), JSON.stringify({ barW: drawReport.barW, tools: drawReport.toolBtns, tbText: drawReport.tbText }), 'utf-8');

              await ov.webContents.executeJavaScript("document.getElementById('btn-done').click()");
              for (let i = 0; i < 30; i++) { if (!screenshotWin && overlayWindows.size === 0) break; await sleep(100); }
              await sleep(300);
              let lastEv = {};
              try { lastEv = JSON.parse(fs.readFileSync(path.join(sd, 'ss_last_event.json'), 'utf-8')); } catch (_) {}
              // 锁屏下系统剪贴板可能被限制（cbEmpty=true 属 OS 限制），但 nativeImage 生成与窗口关闭必须在任何情况下正常
              ck('点「保存截图」后生成非空 PNG 图像、尺寸有效且覆盖层立即关闭', !!(lastEv && lastEv.w > 50 && lastEv.h > 50) && overlayWindows.size === 0 && !screenshotWin, JSON.stringify(lastEv));
              ck('截图会话结束后会话级全局 Esc 快捷键已注销（不占用用户日常 Esc 键）', !ssEscRegistered && !globalShortcut.isRegistered('Escape'), '');

              // --- 像素级框选定位校验（125% DPI 下非整数缩放比例，覆盖曾被系统压缩的任务栏全屏区域） ---
              const synthW = Math.round(b.width * disp.scaleFactor), synthH = Math.round(b.height * disp.scaleFactor);
              const greenX = Math.round(synthW * 0.55), greenY = Math.round(synthH * 0.6), greenW = Math.round(synthW * 0.3), greenH = Math.round(synthH * 0.3);
              const synth2 = await mainWin.webContents.executeJavaScript(`(() => {
                const c = document.createElement('canvas'); c.width = ${synthW}; c.height = ${synthH};
                const x = c.getContext('2d');
                x.fillStyle = 'rgb(10,20,30)'; x.fillRect(0, 0, c.width, c.height);
                x.fillStyle = 'rgb(0,255,0)'; x.fillRect(${greenX}, ${greenY}, ${greenW}, ${greenH});
                return c.toDataURL('image/png');
              })()`);
              await openOverlayWithPayload({ dataUrl: synth2, imgW: synthW, imgH: synthH, viewW: b.width, viewH: b.height, bounds: { x: b.x, y: b.y, width: b.width, height: b.height } });
              ov = screenshotWin;
              for (let i = 0; i < 50; i++) { if (ov && ov.isVisible() && ov._ssPainted) break; await sleep(100); }
              await sleep(200);
              if (ov && !ov.isDestroyed()) {
                const cbR = ov.getContentBounds();
                const innerSz = await ov.webContents.executeJavaScript('({ w: window.innerWidth, h: window.innerHeight })');
                ck('覆盖层覆盖整块显示器含任务栏区域且窗口尺寸与视口尺寸完全一致',
                  Math.abs(cbR.width - b.width) <= 1 && Math.abs(cbR.height - b.height) <= 1 && innerSz.w === b.width && innerSz.h === b.height,
                  JSON.stringify({ cbR, innerSz, expected: b }));
                const scX = synthW / innerSz.w, scY = synthH / innerSz.h;
                // 纯绿色区内部框选（CSS 像素坐标，留出足够余量避开边界）
                const gx0Css = Math.ceil(greenX / scX) + 40, gy0Css = Math.ceil(greenY / scY) + 40;
                const dragSel = async (x0, y0, x1, y1) => {
                  ov.webContents.sendInputEvent({ type: 'mouseDown', x: x0, y: y0, button: 'left', clickCount: 1 });
                  await sleep(30);
                  for (let k = 1; k <= 5; k++) {
                    ov.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(x0 + (x1 - x0) * k / 5), y: Math.round(y0 + (y1 - y0) * k / 5) });
                    await sleep(15);
                  }
                  ov.webContents.sendInputEvent({ type: 'mouseUp', x: x1, y: y1, button: 'left', clickCount: 1 });
                  await sleep(120);
                };
                await dragSel(gx0Css, gy0Css, gx0Css + 100, gy0Css + 80);
                await ov.webContents.executeJavaScript("document.getElementById('btn-done').click()");
                for (let i = 0; i < 30; i++) { if (!screenshotWin && overlayWindows.size === 0) break; await sleep(100); }
                await sleep(200);
                let ev1 = {};
                try { ev1 = JSON.parse(fs.readFileSync(path.join(sd, 'ss_last_event.json'), 'utf-8')); } catch (_) {}
                const cb1 = nativeImage.createFromPath(path.join(sd, 'ss_last_clipboard.png'));
                let pureGreenRatio = 0;
                if (!cb1.isEmpty()) {
                  const bmp = cb1.toBitmap(), sz = cb1.getSize();
                  let green = 0, total = 0;
                  for (let yy = 5; yy < sz.height - 5; yy += 4) {
                    for (let xx = 5; xx < sz.width - 5; xx += 4) {
                      const off = (yy * sz.width + xx) * 4;
                      total++;
                      if (bmp[off] < 20 && bmp[off + 1] > 235 && bmp[off + 2] < 20) green++;
                    }
                  }
                  pureGreenRatio = total ? green / total : 0;
                }
                ck('真实鼠标拖拽框选纯绿区保存后图像尺寸与选区精确对应且 99% 以上为纯绿像素（不偏移到上方画面）',
                  Math.abs(ev1.w - Math.round(100 * scX)) <= 2 && Math.abs(ev1.h - Math.round(80 * scY)) <= 2 && pureGreenRatio >= 0.99 && overlayWindows.size === 0,
                  JSON.stringify({ ev1: { w: ev1.w, h: ev1.h }, expectW: Math.round(100 * scX), expectH: Math.round(80 * scY), pureGreenRatio }));

                // 跨边界框选：绿块左边界/上边界在输出图中的像素位置必须与理论比例吻合
                await openOverlayWithPayload({ dataUrl: synth2, imgW: synthW, imgH: synthH, viewW: b.width, viewH: b.height, bounds: { x: b.x, y: b.y, width: b.width, height: b.height } });
                ov = screenshotWin;
                for (let i = 0; i < 50; i++) { if (ov && ov.isVisible() && ov._ssPainted) break; await sleep(100); }
                await sleep(200);
                const gxCss = greenX / scX, gyCss = greenY / scY;
                const sxCss = Math.max(4, Math.round(gxCss) - 40), syCss = Math.max(4, Math.round(gyCss) - 30);
                await dragSel(sxCss, syCss, sxCss + 120, syCss + 100);
                await ov.webContents.executeJavaScript("document.getElementById('btn-done').click()");
                for (let i = 0; i < 30; i++) { if (!screenshotWin && overlayWindows.size === 0) break; await sleep(100); }
                await sleep(200);
                const cb2 = nativeImage.createFromPath(path.join(sd, 'ss_last_clipboard.png'));
                let edgeOk = false, edgeDetail = '';
                if (!cb2.isEmpty()) {
                  const bmp = cb2.toBitmap(), sz = cb2.getSize();
                  const isGreenAt = (px, py) => {
                    if (px < 0 || py < 0 || px >= sz.width || py >= sz.height) return false;
                    const o = (py * sz.width + px) * 4;
                    return bmp[o + 1] > 235 && bmp[o] < 20;
                  };
                  const expLeftCss = Math.max(0, gxCss - sxCss), expTopCss = Math.max(0, gyCss - syCss);
                  const lx = Math.round(expLeftCss * scX), ty = Math.round(expTopCss * scY);
                  edgeOk = expLeftCss > 0 && expTopCss > 0 && !isGreenAt(lx - 5, ty + 15) && isGreenAt(lx + 5, ty + 15) && !isGreenAt(lx + 20, ty - 5) && isGreenAt(lx + 20, ty + 5);
                  edgeDetail = JSON.stringify({ sz, lx, ty });
                }
                ck('跨边界框选保存后左/上像素边界与拖拽位置按比例精确对齐（误差不超过 5 物理像素）', edgeOk, edgeDetail);
              }

              await openOverlayWithPayload({ dataUrl: synth, imgW: 1600, imgH: 900, viewW: vw, viewH: vh, bounds: { x: b.x, y: b.y, width: vw, height: vh } });
              ov = screenshotWin;
              for (let i = 0; i < 40; i++) { if (ov && ov.isVisible() && ov._ssPainted) break; await sleep(100); }
              if (ov && !ov.isDestroyed()) ov.webContents.forcefullyCrashRenderer();
              for (let i = 0; i < 40; i++) { if (!overlayWindows.size && !screenshotWin) break; await sleep(100); }
              ck('覆盖层渲染进程被强制崩溃后自动销毁全部置顶窗口（绝不残留黑屏死窗）', overlayWindows.size === 0 && !screenshotWin, `remaining=${overlayWindows.size}`);
            } else {
              ck('合成覆盖层窗口可用', false, 'overlay missing');
            }
          } catch (e) {
            ck('截图高级测试无未捕获异常', false, String(e && e.stack || e));
            closeScreenshotOverlay();
          }
          report(out);
          sendToRenderer({ type: 'ss_advanced_done' });
        })();
      } else if (typeof message === 'string' && message.startsWith('__MOCK_SAVE_AS__:')) {
        try { mockSaveAsQueue = JSON.parse(decodeURIComponent(message.slice('__MOCK_SAVE_AS__:'.length))).slice(); } catch (_) {}
      } else if (typeof message === 'string' && message === '__RUN_TRAY_TEST__') {
        // 仅供自测：最小化进托盘（销毁窗口）-> 调后端释放接口 -> 恢复全新窗口并采集证据 -> 退出
        (async () => {
          const sd = process.env.MOJIAN_STATE_DIR || '';
          const writeLog = (obj) => {
            try { fs.writeFileSync(path.join(sd, 'tray_test_result.json'), JSON.stringify(obj, null, 2), 'utf-8'); } catch (_) {}
          };
          const log = {};
          try {
            // 模拟打开过一个大文件或若干标签（打开无脏修改的普通文件即可），先进托盘
            closeActionPref = 'tray';
            await handleMinimizeToTrayRequest();
            await new Promise(r => setTimeout(r, 800));
            log.trayResident = trayResident;
            log.hasTrayIcon = !!trayIcon;
            log.mainWindowCount = BrowserWindow.getAllWindows().filter((w) => w !== screenshotWin).length;
            // 调用后端确认所有文件与大文件缓冲已清空、_initial_path 已清空
            const gs = await callBackend('get_close_state', []);
            const initAgain = await callBackend('get_initial', []);
            log.closeStateDirty = !!(gs && gs.dirty);
            log.initialFileAfterRelease = initAgain && initAgain.file ? 'hasFile' : null;
            log.markStep = 'TRAY_RESIDENT_READY';
            writeLog(log);
            // 给 Python 外部采集驻留内存与 CPU 留时间（通知文件已落盘）
            fs.writeFileSync(path.join(sd, 'tray_resident_ready.flag'), '1', 'utf-8');
            await new Promise(r => setTimeout(r, 12000)); // 等待外部采集驻留资源（留足 PowerShell 测量开销余量，避免测到后续恢复窗口阶段）
            restoreFromTray();
            // 等新窗口加载与初始化完成
            for (let i = 0; i < 80; i++) {
              await new Promise(r => setTimeout(r, 150));
              if (mainWin && !mainWin.isDestroyed()) {
                try {
                  const ready = await mainWin.webContents.executeJavaScript('!!window.__mojianReady');
                  if (ready) break;
                } catch (_) {}
              }
            }
            await new Promise(r => setTimeout(r, 1200));
            if (mainWin && !mainWin.isDestroyed()) {
              log.afterRestore = await mainWin.webContents.executeJavaScript(`JSON.stringify({
                tabs: document.querySelectorAll('#tab-items .tab-item').length,
                editorLen: document.getElementById('editor').value.length,
                editorVal: document.getElementById('editor').value.slice(0, 50),
                hasWelcome: document.getElementById('editor').value.includes('欢迎使用'),
                draftOpen: document.getElementById('draft-banner').classList.contains('open'),
                crashOpen: document.getElementById('crash-banner').classList.contains('open'),
                recoveryVisible: document.getElementById('recovery-banner').style.display !== 'none',
                title: document.title
              })`).then((s) => JSON.parse(s));
            }
            writeLog(log);
            allowClose = true;
            app.quit();
          } catch (e) {
            log.error = String(e && e.message || e);
            writeLog(log);
            try { app.quit(); } catch (_) {}
          }
        })();
      } else if (typeof message === 'string' && message.startsWith('__MOCK_CLOSE_DIALOGS__:')) {
        try {
          const parsed = JSON.parse(decodeURIComponent(message.slice('__MOCK_CLOSE_DIALOGS__:'.length)));
          if (Array.isArray(parsed)) { mockCloseDialogs = parsed.slice(); mockSavePaths = []; }
          else { mockCloseDialogs = Array.isArray(parsed.choices) ? parsed.choices.slice() : []; mockSavePaths = Array.isArray(parsed.saves) ? parsed.saves.slice() : []; }
          if (process.env.MOJIAN_STATE_DIR) { try { fs.unlinkSync(path.join(process.env.MOJIAN_STATE_DIR, 'close_flow_trace.json')); } catch (_) {} }
        } catch (_) {}
      } else if (typeof message === 'string' && message === '__REQUEST_SS_INSPECT__') {
        // 仅供自测：读取当前截图覆盖层的选区与键盘焦点状态写到文件
        (async () => {
          const sd = process.env.MOJIAN_STATE_DIR || '';
          let info = { overlayOpen: !!(screenshotWin && !screenshotWin.isDestroyed()) };
          if (screenshotWin && !screenshotWin.isDestroyed()) {
            try {
              info.detail = await screenshotWin.webContents.executeJavaScript(`JSON.stringify({ focus: document.hasFocus(), activeTag: document.activeElement ? document.activeElement.tagName : '', badge: document.getElementById('size-badge') ? document.getElementById('size-badge').textContent : '' })`).then((s) => JSON.parse(s));
            } catch (e) { info.err = String(e); }
          }
          try { fs.writeFileSync(path.join(sd, 'ss_inspect.json'), JSON.stringify(info, null, 2), 'utf-8'); } catch (_) {}
        })();
      } else if (typeof message === 'string' && message === '__MINIMIZE_MAIN__') {
        if (mainWin && !mainWin.isDestroyed()) mainWin.minimize();
      } else if (typeof message === 'string' && message === '__RESTORE_MAIN__') {
        if (mainWin && !mainWin.isDestroyed()) { mainWin.restore(); mainWin.show(); mainWin.focus(); }
      } else if (typeof message === 'string' && message === '__REPORT_GLOBAL_SHOT__') {
        try {
          const sd = process.env.MOJIAN_STATE_DIR || '';
          let hwndStr = '0';
          try { if (mainWin && !mainWin.isDestroyed()) hwndStr = mainWin.getNativeWindowHandle().readBigUInt64LE().toString(); } catch (_) {}
          fs.writeFileSync(path.join(sd, 'global_shot_status.json'), JSON.stringify({
            mainHwnd: hwndStr,
            active: globalShotActive,
            accel: globalShotAccel,
            isRegistered: !!(globalShotAccel && globalShortcut.isRegistered(globalShotAccel)),
            overlayOpen: !!(screenshotWin && !screenshotWin.isDestroyed()),
            mainWinExists: !!(mainWin && !mainWin.isDestroyed()),
            mainWinMinimized: !!(mainWin && !mainWin.isDestroyed() && mainWin.isMinimized()),
            mainWinFocused: !!(mainWin && !mainWin.isDestroyed() && mainWin.isFocused()),
          }, null, 2), 'utf-8');
        } catch (_) {}
      } else if (typeof message === 'string' && message === '__TEST_CLOSE_WINDOW__') {
        handleCloseRequest();
      } else if (typeof message === 'string' && message === '__TEST_TRAY_CLOSE__') {
        closeActionPref = 'tray';
        handleCloseRequest();
      } else if (typeof message === 'string' && message === '__QUIT_TEST__') {
        allowClose = true;
        setTimeout(() => app.quit(), 400);
      }
    });
  }
}

// 单实例锁：双击第二个 .md 文件时在已有窗口中打开
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_ev, argv) => {
    const f = findInitialFile(argv);
    if (process.env.MOJIAN_SELFTEST && process.env.MOJIAN_STATE_DIR) {
      try { fs.writeFileSync(path.join(process.env.MOJIAN_STATE_DIR, 'second_instance_trace.json'), JSON.stringify({ ts: Date.now(), argv, foundFile: f, hadMainWin: !!mainWin, trayResident }), 'utf-8'); } catch (_) {}
    }
    if (!mainWin || mainWin.isDestroyed()) {
      // 托盘驻留（主窗口已销毁）时双击 .md 文件：重建全新窗口并排队把该文件送达打开
      restoreFromTray();
      if (f) pendingExternalPaths.push(f);
    } else {
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.show();
      mainWin.focus();
      if (f) {
        if (mainWindowInitialized) mainWin.webContents.send('backend-msg', { type: 'open_external_file', path: f });
        else pendingExternalPaths.push(f);
      }
    }
  });

  app.whenReady().then(() => {
    try {
      const ud = app.getPath('userData');
      for (const sub of ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'Local Storage', 'Session Storage', 'IndexedDB', 'blob_storage']) {
        try { fs.rmSync(path.join(ud, sub), { recursive: true, force: true }); } catch (_) {}
      }
      // 非测试模式下清理旧版遗留在 %APPDATA%\Onyx 的 runtime 网页缓存目录（便携后统一放在程序目录 OnyxData/runtime）
      if (!process.env.MOJIAN_USER_DATA_DIR && !process.env.MOJIAN_STATE_DIR) {
        const legacyRoot = path.join(app.getPath('appData'), 'Onyx');
        const legacyRt = path.join(legacyRoot, 'runtime');
        if (path.resolve(legacyRt) !== path.resolve(ud)) {
          try { fs.rmSync(legacyRt, { recursive: true, force: true }); } catch (_) {}
          try { fs.rmdirSync(legacyRoot); } catch (_) {} // 仅在已空时移除目录，不碰其它文件
        }
      }
    } catch (_) {}
    setupScreenshotIpc();
    startBackend();
    const prefTimer = setInterval(async () => {
      if (backendReady) {
        clearInterval(prefTimer);
        try { const pr = await callBackend('get_prefs', []); closeActionPref = (pr && pr.closeAction === 'tray') ? 'tray' : 'exit'; } catch (_) {}
        try { const hk = await callBackend('get_hotkeys', []); syncGlobalShotFromMapping(hk); } catch (_) { syncGlobalShotFromMapping({}); }
      }
    }, 250);
    ipcMain.on('backend-rpc', (_ev, msg) => handleFrontendRpc(msg));
    if (process.env.MOJIAN_SELFTEST && process.env.MOJIAN_STATE_DIR) {
      // 仅供自动化测试的主进程探针：支持托盘驻留（无主窗口）期间探测覆盖层选区、发送 Chromium 级 Enter 键
      const sd = process.env.MOJIAN_STATE_DIR;
      fs.mkdirSync(sd, { recursive: true });
      const atomicJson = (name, obj) => {
        try {
          const tmp = path.join(sd, name + '.tmp');
          fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf-8');
          fs.renameSync(tmp, path.join(sd, name));
        } catch (_) {}
      };
      const takeFlag = (name) => {
        const p = path.join(sd, name);
        if (!fs.existsSync(p)) return null;
        try { const txt = fs.readFileSync(p, 'utf-8'); fs.unlinkSync(p); return txt; } catch (_) { return null; }
      };
      setInterval(() => {
        if (takeFlag('cmd_ss_probe.flag') !== null) {
          (async () => {
            const out = { overlayOpen: !!(screenshotWin && !screenshotWin.isDestroyed()), mainWinExists: !!(mainWin && !mainWin.isDestroyed()), ts: Date.now() };
            if (screenshotWin && !screenshotWin.isDestroyed()) {
              out.visible = screenshotWin.isVisible();
              out.hwnd = String(screenshotWin.getNativeWindowHandle().readBigUInt64LE());
              try {
                out.info = await screenshotWin.webContents.executeJavaScript(`JSON.stringify({ ready: document.readyState === 'complete', focus: document.hasFocus(), badge: (document.getElementById('size-badge') || {}).textContent || '' })`).then((s) => JSON.parse(s));
              } catch (e) { out.err = String(e); }
            }
            atomicJson('ss_probe.json', out);
          })();
        }
        if (takeFlag('cmd_ss_enter.flag') !== null) {
          if (screenshotWin && !screenshotWin.isDestroyed()) {
            try {
              screenshotWin.webContents.focus();
              screenshotWin.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
              screenshotWin.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
              atomicJson('ss_enter_sent.json', { ok: true, ts: Date.now() });
            } catch (e) { atomicJson('ss_enter_sent.json', { ok: false, err: String(e) }); }
          }
        }
      }, 180);
    }
    createWindow();
    app.on('activate', () => { if (!mainWin || mainWin.isDestroyed()) restoreFromTray(); });
  });

  app.on('window-all-closed', () => { if (!trayResident) app.quit(); });
  app.on('before-quit', () => {
    try { globalShortcut.unregisterAll(); } catch (_) {}
    closeScreenshotOverlay();
    if (trayIcon) { try { trayIcon.destroy(); } catch (_) {} trayIcon = null; }
    sendToRenderer({ type: 'clean_quitting' });
    allowClose = true;
    // 清理运行时产生的脚本/GPU 缓存目录，不在本机积累网页缓存
    try {
      const ud = app.getPath('userData');
      for (const sub of ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'Local Storage', 'Session Storage', 'IndexedDB', 'blob_storage']) {
        try { fs.rmSync(path.join(ud, sub), { recursive: true, force: true }); } catch (_) {}
      }
    } catch (_) {}
    if (backendProc) {
      try { backendProc.kill(); } catch (_) {}
      backendProc = null;
    }
  });
}
