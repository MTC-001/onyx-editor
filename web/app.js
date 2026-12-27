(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const editor = $("editor");
  const preview = $("preview");
  const previewScroll = $("preview-scroll");
  const gutter = $("gutter");
  const hlLayer = $("hl-layer");
  const hlCode = $("hl-code");
  const codeStage = $("code-stage");
  const bigLinesEl = $("big-lines");
  const bigContentWrap = $("big-content-wrap");

  const LANG_MAP = {
    ".md": ["markdown", "Markdown"], ".markdown": ["markdown", "Markdown"], ".mdown": ["markdown", "Markdown"],
    ".json": ["json", "JSON"], ".jsonl": ["json", "JSON Lines"], ".jsonc": ["json5", "JSONC"], ".json5": ["json5", "JSON5"],
    ".xml": ["markup", "XML"], ".html": ["markup", "HTML"], ".htm": ["markup", "HTML"], ".svg": ["markup", "SVG"],
    ".xaml": ["markup", "XAML"], ".vue": ["markup", "Vue"], ".svelte": ["markup", "HTML/Svelte"], ".csproj": ["markup", "XML"],
    ".xsl": ["markup", "XSLT"], ".xslt": ["markup", "XSLT"], ".pom": ["markup", "XML"],
    ".css": ["css", "CSS"], ".scss": ["scss", "SCSS"], ".sass": ["scss", "Sass"], ".less": ["less", "Less"],
    ".js": ["javascript", "JavaScript"], ".mjs": ["javascript", "JavaScript"], ".cjs": ["javascript", "JavaScript"],
    ".jsx": ["jsx", "JSX"], ".ts": ["typescript", "TypeScript"], ".tsx": ["tsx", "TSX"], ".mts": ["typescript", "TypeScript"],
    ".py": ["python", "Python"], ".pyw": ["python", "Python"], ".pyi": ["python", "Python"],
    ".java": ["java", "Java"], ".c": ["c", "C"], ".h": ["c", "C 头文件"],
    ".cpp": ["cpp", "C++"], ".cc": ["cpp", "C++"], ".cxx": ["cpp", "C++"], ".hpp": ["cpp", "C++"], ".hxx": ["cpp", "C++"],
    ".cs": ["csharp", "C#"], ".go": ["go", "Go"], ".rs": ["rust", "Rust"], ".kt": ["kotlin", "Kotlin"], ".kts": ["kotlin", "Kotlin"],
    ".swift": ["swift", "Swift"], ".rb": ["ruby", "Ruby"], ".php": ["php", "PHP"], ".sql": ["sql", "SQL"],
    ".yaml": ["yaml", "YAML"], ".yml": ["yaml", "YAML"], ".toml": ["toml", "TOML"],
    ".ini": ["ini", "INI"], ".cfg": ["ini", "配置文件"], ".conf": ["ini", "配置文件"], ".properties": ["properties", "Properties"], ".editorconfig": ["ini", "EditorConfig"],
    ".env": ["ini", "ENV 配置"], ".txt": ["plain", "纯文本 TXT"], ".log": ["plain", "日志文本"],
    ".csv": ["plain", "CSV 表格"], ".tsv": ["plain", "TSV 表格"],
    ".sh": ["bash", "Shell/Bash"], ".bash": ["bash", "Bash"], ".zsh": ["bash", "Zsh"],
    ".ps1": ["powershell", "PowerShell"], ".psm1": ["powershell", "PowerShell"], ".psd1": ["powershell", "PowerShell"],
    ".bat": ["batch", "批处理 Bat"], ".cmd": ["batch", "批处理 Cmd"],
    ".diff": ["diff", "Diff"], ".patch": ["diff", "Patch"], ".gradle": ["java", "Gradle"], ".lock": ["plain", "Lock 文件"],
    ".r": ["r", "R 语言"], ".lua": ["lua", "Lua"], ".pl": ["perl", "Perl"], ".dart": ["dart", "Dart"], ".scala": ["scala", "Scala"],
    ".vb": ["vbnet", "VB.NET"], ".groovy": ["java", "Groovy"], ".graphql": ["graphql", "GraphQL"], ".gql": ["graphql", "GraphQL"],
    ".http": ["http", "HTTP 请求"], ".rest": ["http", "HTTP 请求"], ".proto": ["clike", "Protobuf"],
  };
  const NAME_MAP = {
    dockerfile: ["docker", "Dockerfile"], makefile: ["bash", "Makefile"], ".gitignore": ["plain", "Gitignore"],
  };

  const LANG_SELECT_OPTIONS = [
    ["markdown", "Markdown"], ["plain", "纯文本 / TXT"], ["json", "JSON"], ["json5", "JSON5/JSONC"],
    ["markup", "HTML / XML"], ["css", "CSS"], ["javascript", "JavaScript"], ["typescript", "TypeScript"],
    ["python", "Python"], ["java", "Java"], ["c", "C"], ["cpp", "C++"], ["csharp", "C#"], ["go", "Go"],
    ["rust", "Rust"], ["sql", "SQL"], ["yaml", "YAML"], ["toml", "TOML"], ["ini", "INI/配置"], ["bash", "Shell/Bash"],
    ["powershell", "PowerShell"], ["php", "PHP"], ["ruby", "Ruby"], ["kotlin", "Kotlin"], ["swift", "Swift"],
    ["lua", "Lua"], ["r", "R"], ["diff", "Diff/Patch"], ["graphql", "GraphQL"],
  ];

  // 多标签页全局管理：活动标签的实时状态存于下方 state/editor，切走时快照到对应 tab 对象
  let tabs = [];
  let activeTabId = null;
  let tabSeq = 0;
  
  const state = {
    mode: "edit",           // 'edit' | 'big'
    path: null,
    ext: ".txt",
    lang: "plain",
    langManual: false,
    encoding: "utf-8",
    newline: "CRLF",
    mtime: null,
    dirty: false,
    savedValue: "",
    outlineManualHidden: false,
    diffViewOpen: false, secOpen: false, secTabId: null, secDir: "row", secPreview: false, findScope: "current", findScopeIds: [],
    showInvisible: false,
    invOpts: { spaceTab: false, newline: false, nonPrint: false, ctrlUnicode: false },
    uiZoom: 1,
    outlineWidth: 232,
    mdView: "split",        // Markdown 视图 'edit' | 'split' | 'preview'
    view: "split",
    theme: "light",
    fontSize: 14,
    wrap: false,
    hlEnabled: true,
    headings: [],
    findMatches: [],
    findLengths: [],
    findIndex: -1,
    renderTimer: null,
    hlTimer: null,
    syncTimer: null,
    loading: true,
    initialized: false,
    big: null,
    csv: null,              // CSV 表格视图状态
    jtree: null,            // JSON 树形视图状态
  };

  const DOMPURIFY_OPTS = {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "form", "object", "embed", "iframe", "frame", "frameset", "svg", "math", "link", "meta", "base", "noscript"],
    FORBID_ATTR: ["style", "srcset", "formaction", "action", "xlink:href", "ping", "target", "srcdoc"],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
  };

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function attr(s) { return escapeHtml(s); }

  // ---------------- WebView2 原生 WebMessage RPC 客户端 ----------------
  // 不依赖 pywebview 的 js_api（其内部使用 eval / new Function），保持严格 CSP（禁 eval、禁内联脚本）。
  const rpcPending = new Map();
  const rpcQueue = [];
  let rpcSeq = 0;
  let bridgeReady = false;

  function hasBackendBridge() {
    return !!window.mojianBridge || !!(window.chrome && window.chrome.webview);
  }

  function rawSend(obj) {
    if (window.mojianBridge) window.mojianBridge.postMessage(obj);
    else window.chrome.webview.postMessage(JSON.stringify(obj));
  }

  function rpcCall(method, args) {
    return new Promise((resolve, reject) => {
      const id = "r" + (++rpcSeq) + "_" + Math.random().toString(36).slice(2, 10);
      rpcPending.set(id, { resolve, reject });
      const payload = { id, method, args };
      if (bridgeReady) rawSend(payload);
      else rpcQueue.push(payload);
    });
  }

  const rpcProxy = new Proxy({}, {
    get(target, prop) {
      if (typeof prop !== "string" || prop === "then") return undefined;
      return (...args) => rpcCall(prop, args);
    },
  });

  function handleBridgeMessage(raw) {
    let msg = raw;
    if (typeof raw === "string") { try { msg = JSON.parse(raw); } catch (_) { return; } }
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "bridge_ready") {
      bridgeReady = true;
      while (rpcQueue.length) rawSend(rpcQueue.shift());
      return;
    }
    if (msg.type === "screenshot_done") {
      if (state._onScreenshotDoneHook) state._onScreenshotDoneHook(msg.width, msg.height);
      else toast("区域截图已复制到 Windows 剪贴板，可直接粘贴使用");
      return;
    }
    if (msg.type === "screenshot_error") {
      toast(msg.error || "截图已自动关闭以保护屏幕显示", true);
      return;
    }
    if (msg.type === "global_shot_state") {
      state.globalShotActive = !!msg.active;
      state.globalShotCombo = msg.combo || "";
      if (msg.combo && msg.ok === false) {
        const warn = `全局快捷键「${msg.combo}」注册失败（可能被其它软件占用），当前仅在 Onyx 前台内可用，请换一个组合`;
        toast(warn, true);
        if ($("hotkeys-modal") && $("hotkeys-modal").classList.contains("open")) $("hk-status").textContent = warn;
      }
      return;
    }
    if (msg.type === "external_tab_saved") {
      const t = tabs.find((x) => x.id === msg.key) || tabs.find((x) => msg.path && x.path === msg.path);
      if (t) {
        t.path = msg.path || t.path;
        if (typeof msg.content === "string") t.content = msg.content;
        t.dirty = false;
        if (typeof msg.mtime === "number") t.mtime = msg.mtime;
        if (t.id === activeTabId && state.mode === "edit") {
          state.path = t.path;
          if (typeof msg.mtime === "number") state.mtime = msg.mtime;
          setDirty(false);
          syncAllTabsToBackend();
        }
        renderTabBar();
        syncAllTabsToBackend();
      }
      return;
    }
    if (msg.type === "focus_tab_for_close") {
      const t = tabs.find((x) => x.id === msg.key) || tabs.find((x) => msg.path && x.path === msg.path);
      if (t && t.id !== activeTabId) switchToTab(t.id);
      return;
    }
    if (msg.type === "close_aborted") {
      toast(msg.message || "已取消剩余关闭操作，未处理标签保持原样", true);
      return;
    }
    if (msg.type === "clean_quitting") {
      state.isCleanQuitting = true;
      return;
    }
    if (msg.type === "open_external_file" && typeof msg.path === "string") {
      openPath(msg.path);
      return;
    }
    const p = rpcPending.get(msg.id);
    if (p) {
      rpcPending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error || "后端调用失败"));
    }
  }

  function initRpcListener() {
    if (!hasBackendBridge()) return false;
    if (window.mojianBridge) {
      window.mojianBridge.onMessage(handleBridgeMessage);
    } else {
      window.chrome.webview.addEventListener("message", (ev) => handleBridgeMessage(ev.data));
    }
    window.addEventListener("dragover", (ev) => { ev.preventDefault(); });
    window.addEventListener("drop", (ev) => {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const files = ev.dataTransfer ? ev.dataTransfer.files : null;
      if (!files || !files.length) return;
      if (typeof window.mojianGetPath === "function") {
        const p = window.mojianGetPath(files[0]);
        const paths = [];
        for (let fi = 0; fi < files.length; fi++) {
          const fp = window.mojianGetPath(files[fi]);
          if (fp) paths.push(fp);
        }
        if (paths.length) {
          (async () => { for (const p of paths) await openPath(p); })();
          return;
        }
      }
      if (window.chrome && window.chrome.webview && window.chrome.webview.postMessageWithAdditionalObjects) {
        const id = "drop_" + Date.now();
        rpcPending.set(id, {
          resolve: (paths) => {
            if (Array.isArray(paths) && paths[0]) openPath(paths[0]);
            else toast("未能获取拖入文件的本地路径，请点击「打开」按钮选择。", true);
          },
          reject: () => toast("读取拖入文件失败", true),
        });
        window.chrome.webview.postMessageWithAdditionalObjects(JSON.stringify({ id, type: "dropped_files" }), files);
      } else {
        toast("请使用「打开」按钮选择文件", true);
      }
    }, true);
    return true;
  }

  function api() { return rpcProxy; }

  function toast(msg, isError) {
    const wrap = $("toast-wrap");
    const txt = String(msg);
    // 去重相同文案并最多保留 3 条，避免连续快捷键/缩放叠加一排气泡遮挡界面
    Array.from(wrap.children).forEach((old) => { if (old.textContent === txt) old.remove(); });
    while (wrap.children.length >= 3) wrap.firstElementChild.remove();
    const el = document.createElement("div");
    el.className = "toast" + (isError ? " error" : "");
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => { el.style.opacity = "0"; el.style.transition = "opacity .3s"; }, 2800);
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 3200);
  }

  // 全局模态框互斥队列：同一时间只呈现一个模态框，前一个结束后 40ms 再弹下一个；所有 Promise 保证 resolve
  const _modalJobQueue = [];
  let _modalJobBusy = false;
  function _pumpModalJobs() {
    if (_modalJobBusy || !_modalJobQueue.length) return;
    _modalJobBusy = true;
    const job = _modalJobQueue.shift();
    Promise.resolve()
      .then(() => job.run())
      .then((v) => { job.resolve(v); }, (err) => { job.reject(err); })
      .finally(() => {
        setTimeout(() => { _modalJobBusy = false; _pumpModalJobs(); }, 40);
      });
  }
  function _enqueueModalJob(runFn) {
    return new Promise((resolve, reject) => {
      _modalJobQueue.push({ run: runFn, resolve, reject });
      _pumpModalJobs();
    });
  }
  function showModal(opts) {
    return _enqueueModalJob(() => _runConfirmModalNow(opts));
  }
  function promptModal(opts) {
    return _enqueueModalJob(() => _runInputModalNow(opts));
  }

  function _runConfirmModalNow({ title, bodyHtml, buttons }) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        $("confirm-modal").classList.remove("open");
        resolve(val);
      };
      $("cm-title").textContent = title;
      $("cm-body").innerHTML = bodyHtml;
      $("cm-x").onclick = () => done("cancel");
      const foot = $("cm-foot");
      foot.innerHTML = "";
      buttons.forEach((b, idx) => {
        const btn = document.createElement("button");
        btn.className = "btn " + (b.kind || "bordered");
        btn.textContent = b.label;
        if (b.title) btn.title = b.title;
        btn.addEventListener("click", () => done(b.value));
        foot.appendChild(btn);
        if (idx === 0) setTimeout(() => btn.focus(), 20);
      });
      $("confirm-modal").classList.add("open");
    });
  }

  function _runInputModalNow({ title, desc, value = "", placeholder = "", validate = null }) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        $("input-modal").classList.remove("open");
        resolve(val);
      };
      $("im-title").textContent = title;
      $("im-desc").textContent = desc || "";
      $("im-err").style.display = "none";
      const inp = $("im-input");
      inp.value = value;
      inp.placeholder = placeholder;
      const okClick = () => {
        const v = inp.value.trim();
        if (validate) {
          const err = validate(v);
          if (err) { $("im-err").textContent = err; $("im-err").style.display = "block"; return; }
        }
        done(v);
      };
      $("im-ok").onclick = okClick;
      $("im-cancel").onclick = () => done(null);
      $("im-x").onclick = () => done(null);
      inp.onkeydown = (ev) => {
        if (ev.key === "Enter") { ev.preventDefault(); okClick(); }
        else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); done(null); }
      };
      $("input-modal").classList.add("open");
      setTimeout(() => { inp.focus(); inp.select(); }, 30);
    });
  }

  // ---------------- 语言识别 ----------------
  function detectLang(filePath, extHint) {
    if (!filePath && !extHint) return ["markdown", "Markdown"];
    const base = (filePath || "").split(/[\\/]/).pop().toLowerCase();
    if (NAME_MAP[base]) return NAME_MAP[base];
    const ext = extHint || (base.includes(".") ? "." + base.split(".").pop() : "");
    if (LANG_MAP[ext]) return LANG_MAP[ext];
    return ["plain", "纯文本/未知后缀"];
  }

  function defaultExtForLang(lang) {
    const map = {
      markdown: ".md", json: ".json", json5: ".jsonc", markup: ".html", css: ".css",
      javascript: ".js", typescript: ".ts", python: ".py", java: ".java", c: ".c", cpp: ".cpp",
      csharp: ".cs", go: ".go", rust: ".rs", sql: ".sql", yaml: ".yaml", toml: ".toml", ini: ".ini",
      bash: ".sh", php: ".php", ruby: ".rb", plain: ".txt",
    };
    return map[lang] || ".txt";
  }

  function populateLangSelect(currentLang) {
    const sel = $("lang-select");
    const hasOpt = LANG_SELECT_OPTIONS.some(([v]) => v === currentLang);
    sel.innerHTML = "";
    const list = hasOpt ? LANG_SELECT_OPTIONS : LANG_SELECT_OPTIONS.concat([[currentLang, currentLang]]);
    list.forEach(([v, label]) => {
      const o = document.createElement("option");
      o.value = v; o.textContent = label;
      sel.appendChild(o);
    });
    sel.value = currentLang;
  }

  // ---------------- Markdown 渲染 ----------------
  const PRISM_ALIAS = {
    py: "python", js: "javascript", ts: "typescript", yml: "yaml", md: "markdown", sh: "bash", zsh: "bash",
    ps1: "powershell", "c++": "cpp", golang: "go", rs: "rust", kt: "kotlin", html: "markup", xml: "markup", vue: "markup",
  };

  function prismLangAlias(l) {
    const k = (l || "").toLowerCase();
    if (window.Prism && Prism.languages[k]) return k;
    return PRISM_ALIAS[k] || k;
  }

  function configureMarked() {
    const renderer = new marked.Renderer();
    renderer.image = function (href, title, text) {
      const rawHref = (href || "").trim();
      const alt = text || "";
      if (/^https?:\/\//i.test(rawHref)) {
        let host = "";
        try { host = new URL(rawHref).hostname; } catch (_) { host = ""; }
        return `<button type="button" class="remote-img-ph" data-url="${attr(rawHref)}" title="为保护隐私，编辑器内不加载任何远程图片；点击查看复制链接与浏览器打开方式">远程图片已拦截${host ? " · " + escapeHtml(host) : ""} · 点击查看<br><small style="opacity:.8">${escapeHtml(alt)}</small></button>`;
      }
      return `<img data-local-src="${attr(rawHref)}" alt="${attr(alt)}" title="${attr(title || "")}" class="pending-img">`;
    };
    renderer.link = function (href, title, text) {
      const h = (href || "").trim();
      const m = /^([a-z][a-z0-9+.-]*):/i.exec(h);
      if (m && !/^(https?|mailto|tel)$/i.test(m[1])) return `<span>${text}</span>`;
      const titleAttr = title ? ` title="${attr(title)}"` : "";
      return `<a href="${attr(h)}"${titleAttr}>${text}</a>`;
    };
    marked.setOptions({ gfm: true, breaks: false, headerIds: true, mangle: false, renderer });
    DOMPurify.addHook("afterSanitizeAttributes", function (node) {
      if (node.tagName === "A") node.setAttribute("rel", "noopener noreferrer nofollow");
      if (node.tagName === "IMG") {
        node.removeAttribute("srcset");
        node.removeAttribute("loading");
        const s = node.getAttribute("src") || "";
        // 仅放行内存白名单位图 data URI；其余 src 一律移除（统一经后端本地转码回填）
        if (s && !/^data:image\/(png|jpeg|gif|webp|bmp);base64,/i.test(s)) node.removeAttribute("src");
      }
    });
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (_) {
      const ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch (__) { ok = false; }
      ta.remove();
      return ok;
    }
  }

  async function renderPreview(preserveScroll) {
    if (state.mode !== "edit") return;
    const text = editor.value;
    const top = previewScroll.scrollTop;
    let rawHtml = "";
    try { rawHtml = marked.parse(text); } catch (e) { rawHtml = "<p>解析异常：" + escapeHtml(String(e)) + "</p>"; }
    preview.innerHTML = DOMPurify.sanitize(rawHtml, DOMPURIFY_OPTS);

    preview.querySelectorAll('input[type="checkbox"]').forEach((cb) => { cb.removeAttribute("disabled"); cb.disabled = false; });
    preview.querySelectorAll("table").forEach((tb) => {
      const wrap = document.createElement("div");
      wrap.className = "table-wrap";
      tb.parentNode.insertBefore(wrap, tb);
      wrap.appendChild(tb);
    });

    preview.querySelectorAll("pre").forEach((pre) => {
      const code = pre.querySelector("code");
      if (code) {
        pre.classList.add("code-block");
        const cls = Array.from(code.classList).find((c) => c.startsWith("language-"));
        if (cls && cls.length > 9) {
          const langLabel = cls.slice(9);
          const lang = document.createElement("div");
          lang.className = "code-lang";
          lang.textContent = langLabel;
          pre.insertBefore(lang, code);
          const pl = prismLangAlias(langLabel);
          if (window.Prism && Prism.languages[pl]) {
            try { code.className = "language-" + pl; Prism.highlightElement(code); } catch (_) {}
          }
        }
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "copy-btn";
      btn.textContent = "复制";
      btn.addEventListener("click", async () => {
        const ok = await copyText(pre.querySelector("code") ? pre.querySelector("code").innerText : pre.innerText);
        btn.textContent = ok ? "已复制" : "复制失败";
        setTimeout(() => { btn.textContent = "复制"; }, 1500);
      });
      pre.appendChild(btn);
    });

    const imgs = Array.from(preview.querySelectorAll("img[data-local-src]"));
    if (hasBackendBridge()) {
      await Promise.all(imgs.map(async (img) => {
        const src = img.getAttribute("data-local-src");
        if (!src) return;
        try {
          const uri = await api().resolve_image(src, state.path || null);
          if (uri) { img.src = uri; img.classList.remove("pending-img"); }
          else {
            const note = document.createElement("p");
            note.style.color = "var(--text-dim)";
            note.style.fontSize = "12.5px";
            note.textContent = `[本地图片未加载或格式不支持：${src}]`;
            if (img.parentNode) img.parentNode.replaceChild(note, img);
          }
        } catch (_) {}
      }));
    }
    if (preserveScroll !== false) previewScroll.scrollTop = top;
  }

  function scheduleRender() {
    if (state.lang !== "markdown" || state.mdView === "edit" || state.mode !== "edit") return;
    clearTimeout(state.renderTimer);
    state.renderTimer = setTimeout(() => renderPreview(true), 120);
  }

  // ---------------- 源码 Prism 语法高亮（叠层） ----------------
  function shouldHighlight() {
    return state.mode === "edit" && state.hlEnabled && state.lang !== "plain" &&
      window.Prism && !!Prism.languages[state.lang] && editor.value.length <= 800000;
  }

  function wantFindOverlay() {
    return !(foldCtl && foldCtl.isActive()) && state.mode === "edit" && !isSpecialViewOpen() &&
      $("findbar").classList.contains("open") &&
      $("find-highlight").checked &&
      state.findMatches.length > 0 &&
      editor.value.length <= 2000000;
  }

  function renderHighlight() {
    if (state.mode !== "edit") return;
    const raw = getEditorViewText();
    const findOverlay = wantFindOverlay();
    const invOn = state.showInvisible && raw.length <= 2000000;
    if (shouldHighlight() || findOverlay || invOn) {
      editor.classList.add("hl-on");
      hlLayer.style.display = "block";
      const src = raw.endsWith("\n") ? raw + " " : raw + "\n";
      if (shouldHighlight()) {
        try {
          hlCode.innerHTML = Prism.highlight(src, Prism.languages[state.lang], state.lang);
        } catch (_) {
          hlCode.textContent = src;
        }
      } else {
        hlCode.textContent = src;
      }
      if (invOn) applyInvisibleMarkup(raw.length);
      if (findOverlay) paintFindMarks();
    } else {
      hlLayer.style.display = "none";
      editor.classList.remove("hl-on");
    }
    syncInvisibleLegend();
    syncOverlayScroll();
    scheduleFoldMarkers();
  }

  // ASCII 控制符标准符号（U+2400..U+241F 及 DEL U+2421）与用途说明表
  const CTRL_INFO = [
    ["NUL", "空字符（老式定长字段填充/分隔）"], ["SOH", "标题开始（经典字段分隔符）"], ["STX", "正文开始（数据包/记录起始）"], ["ETX", "正文结束（数据包/记录结束）"],
    ["EOT", "传输结束"], ["ENQ", "询问"], ["ACK", "确认"], ["BEL", "响铃"], ["BS", "退格"], ["HT", "水平制表 Tab"], ["LF", "换行 Line Feed"], ["VT", "垂直制表"], ["FF", "换页"],
    ["CR", "回车 Carriage Return"], ["SO", "移出（切换字符集）"], ["SI", "移入（切回字符集）"], ["DLE", "数据链路转义"], ["DC1", "设备控制 1 (XON)"], ["DC2", "设备控制 2"],
    ["DC3", "设备控制 3 (XOFF)"], ["DC4", "设备控制 4"], ["NAK", "否认/非确认"], ["SYN", "同步空闲"], ["ETB", "块传输结束"], ["CAN", "取消"], ["EM", "介质结束"],
    ["SUB", "替换"], ["ESC", "转义字符（ANSI 颜色序列常用）"], ["FS", "文件分隔符 File Separator"], ["GS", "组分隔符 Group Separator"], ["RS", "记录分隔符 Record Separator"],
    ["US", "单元/字段分隔符 Unit Separator"],
  ];
  const SEP_CHARS = new Set([1, 2, 3, 4, 28, 29, 30, 31]);

  function ctrlSymbol(code) {
    if (code === 127) return "␡";
    return String.fromCharCode(0x2400 + code);
  }

  const INV_OPT_KEYS = ["spaceTab", "newline", "nonPrint", "ctrlUnicode"];
  function invOpts() {
    if (!state.invOpts) state.invOpts = { spaceTab: false, newline: false, nonPrint: false, ctrlUnicode: false };
    return state.invOpts;
  }
  function syncInvMasterFlag() {
    const o = invOpts();
    state.showInvisible = INV_OPT_KEYS.some((k) => o[k]);
  }
  function syncInvMenuChecks() {
    const o = invOpts();
    document.querySelectorAll("[data-inv-opt]").forEach((b) => {
      const on = !!o[b.getAttribute("data-inv-opt")];
      b.classList.toggle("checked", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    const allBtn = document.querySelector("[data-inv-all]");
    if (allBtn) {
      const allOn = INV_OPT_KEYS.every((k) => o[k]);
      allBtn.classList.toggle("checked", allOn);
      allBtn.setAttribute("aria-pressed", allOn ? "true" : "false");
    }
  }
  function persistInvOpts() {
    syncInvMasterFlag();
    try { localStorage.setItem("mojian.invisible", state.showInvisible ? "1" : "0"); } catch (_) {}
    // 只持久化 inv_display（后端会同步算出 invisible 总标志），避免两个键并发回写互相覆盖
    savePrefDebounced("inv_display", Object.assign({}, invOpts()));
  }
  function refreshInvDisplay() {
    syncInvMasterFlag();
    syncInvMenuChecks();
    if (state.mode === "big" && state.big) {
      renderBigLinesDom(state.big.currentLines || [], state.big.currentStart || 1);
      syncInvisibleLegend();
    } else {
      renderHighlight();
    }
  }
  function setInvOption(key, value) {
    if (!INV_OPT_KEYS.includes(key)) return;
    invOpts()[key] = !!value;
    persistInvOpts();
    refreshInvDisplay();
  }

  // 返回字符对应的标记样式与悬浮符号（null 表示不标记）；保持原字符作为 span 文本，光标宽度零偏移
  function invClassForCode(code, o) {
    if (code === 32) return o.spaceTab ? { cls: "inv-sp", sym: null } : null;
    if (code === 9) return o.spaceTab ? { cls: "inv-tab", sym: null } : null;
    if (o.nonPrint) {
      if (code === 160) return { cls: "inv-nbsp", sym: null };
      if (code === 0xFEFF) return { cls: "inv-uni", sym: "Ⓑ" };
      if (code === 0x200B || code === 0x200C || code === 0x200D) return { cls: "inv-uni", sym: "Ⓩ" };
      if (code === 0x2060) return { cls: "inv-uni", sym: "Ⓦ" };
      if ((code >= 0x2000 && code <= 0x200A) || code === 0x202F || code === 0x205F || code === 0x3000) return { cls: "inv-uni", sym: "␣" };
    }
    if (o.ctrlUnicode) {
      if ((code < 32 && code !== 10) || code === 127) return { cls: "inv-ctrl" + (SEP_CHARS.has(code) ? " inv-sep-special" : ""), sym: ctrlSymbol(code) };
      if (code === 0x85) return { cls: "inv-uni", sym: "↵" };
      if (code >= 0x80 && code <= 0x9F) return { cls: "inv-uni", sym: "▣" };
      if (code === 0x2028) return { cls: "inv-uni", sym: "␤" };
      if (code === 0x2029) return { cls: "inv-uni", sym: "¶" };
    }
    return null;
  }

  function applyInvisibleMarkup(maxRealLen) {
    const o = invOpts();
    const walker = document.createTreeWalker(hlCode, NodeFilter.SHOW_TEXT, null);
    const nodes = [];
    let n;
    while ((n = walker.nextNode()) !== null) nodes.push(n);
    let baseOffset = 0;
    for (const node of nodes) {
      const txt = node.nodeValue;
      if (!txt) continue;
      // 只处理属于 editor.value 的真实字符，末尾补位哨兵不做标记
      const realLimit = Math.max(0, Math.min(txt.length, maxRealLen - baseOffset));
      baseOffset += txt.length;
      const frag = document.createDocumentFragment();
      let runStart = 0;
      const flushRun = (end) => { if (end > runStart) frag.appendChild(document.createTextNode(txt.slice(runStart, end))); };
      for (let i = 0; i < realLimit; i++) {
        const code = txt.charCodeAt(i);
        if (code === 10) {
          if (o.newline) {
            flushRun(i);
            const nl = document.createElement("span");
            nl.className = "inv-nl-mark";
            nl.setAttribute("aria-hidden", "true");
            frag.appendChild(nl);
            frag.appendChild(document.createTextNode("\n"));
            runStart = i + 1;
          }
          continue;
        }
        const hit = invClassForCode(code, o);
        if (hit) {
          flushRun(i);
          const sp = document.createElement("span");
          sp.className = hit.cls;
          if (hit.sym) sp.setAttribute("data-sym", hit.sym);
          sp.textContent = txt[i];
          frag.appendChild(sp);
          runStart = i + 1;
        }
      }
      flushRun(txt.length);
      node.parentNode.replaceChild(frag, node);
    }
  }

  function syncInvisibleLegend() {
    syncInvMasterFlag();
    syncInvMenuChecks();
    const o = invOpts();
    const isBig = state.mode === "big" && !!state.big;
    const show = state.showInvisible && (state.mode === "edit" || isBig) && (isBig || (!isSpecialViewOpen() && editor.value.length <= 2000000));
    $("btn-invisible").classList.toggle("toggle-on", !!state.showInvisible);
    $("btn-invisible").setAttribute("aria-pressed", state.showInvisible ? "true" : "false");
    const bar = $("inv-legend-bar");
    bar.style.display = show ? "flex" : "none";
    if (!show) return;
    bar.innerHTML = "";
    const addChip = (html, tip, cls) => {
      const s = document.createElement("span");
      s.className = "inv-chip" + (cls ? " " + cls : "");
      s.innerHTML = html;
      s.title = tip;
      bar.appendChild(s);
    };
    if (o.spaceTab) {
      addChip("<b>·</b> 空格", "普通半角空格（0x20），圆点数就是空格个数", "");
      addChip("<b>→</b> Tab", "制表符 Tab（0x09），箭头后空白为制表位宽度", "");
    }
    if (o.newline) {
      addChip("<b>↵</b> 换行", isBig ? "每行末尾的 ↵ 表示该行为换行结尾" : `换行符：编辑器内显示为 ↵，保存写入格式为 ${state.newline}`, "");
    }
    if (o.nonPrint) {
      addChip("<b>⍽</b> NBSP 紫框", "不间断空格 U+00A0（0xA0），常见于网页复制文本", "");
      addChip("<b>Ⓑ</b> BOM · <b>Ⓩ</b> 零宽字符 · <b>␣</b> 特殊空格", "紫色符号对照：Ⓑ=BOM(U+FEFF)，Ⓩ=零宽空格/零宽连接(U+200B/200C/200D)，Ⓦ=单词连接(U+2060)，␣=全角/特殊 Unicode 空格（均 1 字符宽不压字）", "");
    }
    if (o.ctrlUnicode) {
      const seen = new Uint32Array(128);
      let nelCnt = 0, lsCnt = 0, psCnt = 0, c1Cnt = 0;
      const text = isBig ? (state.big.currentLines || []).join("\n") : editor.value;
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if ((c < 32 && c !== 9 && c !== 10) || c === 127) seen[c]++;
        else if (c === 0x85) nelCnt++;
        else if (c === 0x2028) lsCnt++;
        else if (c === 0x2029) psCnt++;
        else if (c >= 0x80 && c <= 0x9F) c1Cnt++;
      }
      const present = [];
      for (let c = 0; c < 128; c++) if (seen[c] > 0) present.push(c);
      for (const c of present.slice(0, 32)) {
        const info = c === 127 ? ["DEL", "删除控制符"] : CTRL_INFO[c];
        const hex = "0x" + c.toString(16).toUpperCase().padStart(2, "0");
        const escTip = c < 32 ? `正则查找输入 \\x${c.toString(16).padStart(2, "0")} 可定位此字符` : "字符码 0x7F";
        addChip(`<b>${ctrlSymbol(c)}</b> ${hex} ${info[0]} ×${seen[c]}`, `${info[0]}（${hex}）：${info[1]}。${escTip}。`, SEP_CHARS.has(c) ? "inv-chip-sep" : "inv-chip-ctrl");
      }
      if (c1Cnt) addChip(`<b>▣</b> C1 控制符 ×${c1Cnt}`, "C1 控制字符（U+0080–U+009F），正文中显示为紫色 ▣ 方块标记", "");
      if (nelCnt) addChip(`<b>↵</b> NEL U+0085 ×${nelCnt}`, "Unicode 下一行控制符 U+0085（NEL），正文中显示为紫色 ↵（区分普通换行的绿色 ↵）", "");
      if (lsCnt) addChip(`<b>␤</b> LS U+2028 ×${lsCnt}`, "Unicode 行分隔符 U+2028（LINE SEPARATOR），正文中显示为紫色 ␤", "");
      if (psCnt) addChip(`<b>¶</b> PS U+2029 ×${psCnt}`, "Unicode 段分隔符 U+2029（PARAGRAPH SEPARATOR），正文中显示为紫色 ¶", "");
      if (!present.length && !nelCnt && !lsCnt && !psCnt) addChip("当前范围无控制符/Unicode 换行符", "如文件含 0x01/0x1E 等老式分隔符，开启「显示控制字符和 Unicode 换行符」后此处列出十六进制与次数", "");
    }
    if (isBig && state.big.currentLines) {
      const s0 = state.big.currentStart || 1;
      const e0 = s0 + state.big.currentLines.length - 1;
      addChip(`统计范围：第 ${s0.toLocaleString()}–${e0.toLocaleString()} 行`, "大文件只读模式显示当前已加载页的统计", "");
    }
  }

  function toggleInvisibleMode() {
    // 主开关语义：未全部勾选则一键全选；已全部勾选则一键清空（部分勾选时点「显示所有字符」应补全而非清空）
    const o = invOpts();
    const nextAll = !INV_OPT_KEYS.every((k) => o[k]);
    INV_OPT_KEYS.forEach((k) => { o[k] = nextAll; });
    persistInvOpts();
    refreshInvDisplay();
    toast(nextAll ? "已开启「显示所有字符」：空格·、Tab→、换行↵、非打印字符与控制符全部显示" : "已关闭全部不可见字符显示");
  }

  function appendLineInvisible(target, text) {
    const o = invOpts();
    let run = "";
    const flush = () => { if (run) { target.appendChild(document.createTextNode(run)); run = ""; } };
    for (let i = 0; i < text.length; i++) {
      const hit = invClassForCode(text.charCodeAt(i), o);
      if (!hit) { run += text[i]; continue; }
      flush();
      const sp = document.createElement("span");
      sp.className = hit.cls;
      if (hit.sym) sp.setAttribute("data-sym", hit.sym);
      sp.textContent = text[i];
      target.appendChild(sp);
    }
    flush();
  }

  function renderBigLinesDom(lines, startLine) {
    const o = invOpts();
    const frag = document.createDocumentFragment();
    const totalLines = (state.big && state.big.total_lines) || (startLine + lines.length);
    for (let i = 0; i < lines.length; i++) {
      const row = document.createElement("div");
      row.className = "big-row";
      row.setAttribute("data-line", String(startLine + i));
      const ln = document.createElement("span");
      ln.className = "big-ln";
      ln.textContent = String(startLine + i);
      const lc = document.createElement("span");
      lc.className = "big-lc";
      if (state.showInvisible) {
        appendLineInvisible(lc, lines[i]);
        if (o.newline && startLine + i < totalLines) {
          const nl = document.createElement("span");
          nl.className = "inv-nl-badge";
          nl.textContent = "↵";
          lc.appendChild(nl);
        }
        if (!lc.childNodes.length) lc.textContent = " ";
      } else {
        lc.textContent = lines[i] === "" ? " " : lines[i];
      }
      row.appendChild(ln); row.appendChild(lc);
      frag.appendChild(row);
    }
    bigLinesEl.replaceChildren(frag);
  }

  // 在高亮叠层的文本节点上精确包裹 <mark>，不改动字符间距与字体，光标位置零偏移
  function paintFindMarks() {
    const walker = document.createTreeWalker(hlCode, NodeFilter.SHOW_TEXT, null);
    const textNodes = [];
    let n;
    while ((n = walker.nextNode()) !== null) textNodes.push(n);
    let totalLen = 0;
    const spans = textNodes.map((node) => {
      const len = node.nodeValue.length;
      const span = { node, start: totalLen, end: totalLen + len };
      totalLen += len;
      return span;
    });
    // 逆序包裹，避免后切分的文本节点影响前段偏移
    for (let mi = state.findMatches.length - 1; mi >= 0; mi--) {
      const s = state.findMatches[mi];
      const e = s + state.findLengths[mi];
      const pieces = [];
      for (const sp of spans) {
        if (sp.end <= s) continue;
        if (sp.start >= e) break;
        const a = Math.max(s, sp.start), b = Math.min(e, sp.end);
        if (b > a) pieces.push({ node: sp.node, a: a - sp.start, b: b - sp.start });
      }
      for (let k = pieces.length - 1; k >= 0; k--) {
        const p = pieces[k];
        try {
          const textNode = p.node.splitText(p.a);
          textNode.splitText(p.b - p.a);
          const mark = document.createElement("mark");
          mark.className = "find-hit" + (mi === state.findIndex ? " cur" : "");
          mark.setAttribute("data-mi", String(mi));
          textNode.parentNode.insertBefore(mark, textNode);
          mark.appendChild(textNode);
        } catch (_) {}
      }
    }
  }


  function scheduleHighlight() {
    clearTimeout(state.hlTimer);
    state.hlTimer = setTimeout(renderHighlight, 100);
  }

  function syncOverlayScroll() {
    gutter.scrollTop = editor.scrollTop;
    hlCode.style.transform = `translate(${-editor.scrollLeft}px, ${-editor.scrollTop}px)`;
    const fi = $("fold-inner");
    if (fi && $("fold-col").style.display !== "none") {
      fi.style.transform = `translateY(${-editor.scrollTop}px)`;
    }
  }

  // ---------------- 大纲 ----------------
  function isFenceLine(line) { return /^\s*(`{3,}|~{3,})/.test(line); }

  function parseOutline() {
    if (state.lang !== "markdown" || state.mode !== "edit") return;
    const lines = editor.value.split("\n");
    const items = [];
    let inFence = false, fenceCh = "";
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (isFenceLine(l)) {
        const ch = l.trim()[0];
        if (!inFence) { inFence = true; fenceCh = ch; }
        else if (ch === fenceCh) inFence = false;
        continue;
      }
      if (inFence) continue;
      const atx = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l);
      if (atx) { items.push({ level: atx[1].length, text: atx[2], line: i }); continue; }
      if (i + 1 < lines.length && l.trim() !== "" && !isFenceLine(lines[i + 1]) && /^(\s*)(=+|-+)\s*$/.test(lines[i + 1]) && !/^\s*([-*+]\s+)/.test(l)) {
        items.push({ level: lines[i + 1].trim().startsWith("=") ? 1 : 2, text: l.trim(), line: i });
        i++;
      }
    }
    state.headings = items;
    const list = $("outline-list");
    list.innerHTML = "";
    $("ol-count").textContent = items.length ? String(items.length) : "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "ol-empty";
      empty.textContent = "暂无标题。使用 # 一级标题、## 二级标题 创建大纲。";
      list.appendChild(empty);
      return;
    }
    items.forEach((it, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ol-item";
      btn.style.paddingLeft = (8 + (it.level - 1) * 14) + "px";
      btn.textContent = it.text;
      btn.title = it.text;
      btn.addEventListener("click", () => {
        const hs = preview.querySelectorAll("h1,h2,h3,h4,h5,h6");
        if (state.mdView === "preview" && hs[idx]) hs[idx].scrollIntoView({ behavior: "smooth", block: "start" });
        else {
          if (state.mdView === "edit") goToLine(it.line);
          if (hs[idx]) previewScroll.scrollTo({ top: Math.max(0, hs[idx].offsetTop - 10), behavior: "smooth" });
        }
      });
      list.appendChild(btn);
    });
  }

  function goToLine(lineIdx, colIdx) {
    if (foldCtl) foldCtl.unfoldForDocLine(Math.max(0, lineIdx));
    const lines = editor.value.split("\n");
    let pos = 0;
    for (let i = 0; i < Math.min(lineIdx, lines.length); i++) pos += lines[i].length + 1;
    if (typeof colIdx === "number") pos = Math.min(lines[lineIdx] ? lines[lineIdx].length : 0, Math.max(0, colIdx)) + pos;
    editor.focus();
    editor.setSelectionRange(pos, pos);
    const vr = foldCtl ? foldCtl.viewRowOfDocLine(lineIdx) : lineIdx;
    editor.scrollTop = Math.max(0, vr * stateLineHeight() - editor.clientHeight / 3);
    syncOverlayScroll();
    updateCursorStatus();
    scheduleFoldMarkers();
  }

  function stateLineHeight() { return Math.round(state.fontSize * 1.72); }

  // ---------------- 行号、状态栏、同步后端缓冲 ----------------
  function updateGutter() {
    if (state.mode !== "edit") return;
    if (foldCtl && foldCtl.isActive()) {
      const vis = foldCtl.visDocIdx() || [];
      gutter.textContent = vis.map((d) => String(d + 1)).join("\n");
    } else {
      const n = getEditorViewText().split("\n").length;
      const arr = new Array(n);
      for (let i = 1; i <= n; i++) arr[i - 1] = String(i);
      gutter.textContent = arr.join("\n");
    }
  }

  function countWords(text) {
    const cjk = (text.match(/[一-鿿]/g) || []).length;
    const words = (text.replace(/[一-鿿]/g, " ").match(/[A-Za-z0-9_'-]+/g) || []).length;
    return cjk + words;
  }

  function updateCursorStatus() {
    if (state.mode !== "edit") return;
    const pos = editor.selectionStart;
    const before = editor.value.slice(0, pos);
    const line = before.split("\n").length;
    const col = pos - before.lastIndexOf("\n");
    let extra = "";
    if (editor.selectionEnd > editor.selectionStart) {
      extra = `（选中 ${editor.selectionEnd - editor.selectionStart} 字符）`;
    }
    $("status-cursor").textContent = `行 ${line}，列 ${col} ${extra}`;
    updateGutter();
  }

  function encLabel(e) {
    return { "utf-8": "UTF-8", "utf-8-sig": "UTF-8 BOM", "gb18030": "GB18030", "gbk": "GBK", "gb2312": "GB2312", "utf-16": "UTF-16" }[e] || String(e).toUpperCase();
  }

  function updateEncNote() {
    const note = $("enc-note");
    if (!note) return;
    const cur = state.mode === "big" && state.big ? state.big.encoding : state.encoding;
    const shortTxt = `当前文件编码：${encLabel(cur || "utf-8")}。简记：GB2312（常用简体老国标）⊂ GBK（Win 常说的「ANSI 中文」）⊂ GB18030（最全国标，含生僻字，向下兼容 GBK）。`;
    const fullTxt = `当前文件编码：${encLabel(cur || "utf-8")}。\n详细说明：GB2312 是 1980 年的简体常用汉字编码（约 6700 余字）；GBK 是 GB2312 的扩展超集，支持繁体和部分生僻字，Windows 中文系统常说的「ANSI / GB2312」实际默认就是 GBK；GB18030 是最新国标，收录全部汉字与少数民族文字并向下兼容 GBK/GB2312。本软件读取文件时已自动识别 UTF-8 / GBK / GB18030；上方「另存为」菜单可生成指定编码副本（原文件不动）。`;
    note.textContent = shortTxt;
    note.title = fullTxt;
  }

  function updateStatus() {
    if (state.mode === "big" && state.big) {
      const b = state.big;
      $("status-path").textContent = b.path || "";
      $("status-enc").textContent = encLabel(b.encoding);
      $("status-nl").textContent = "只读";
      $("status-words").textContent = "大小 " + (b.size_human || "");
      $("status-lines").textContent = "共 " + (b.total_lines || 0).toLocaleString() + " 行";
      $("status-cursor").textContent = "大文件只读保护";
      document.title = `${b.name}（大文件 ${b.size_human || ""}）- Onyx`;
      return;
    }
    const actT = typeof getActiveTab === "function" ? getActiveTab() : null;
    const name = state.path ? state.path.split(/[\\/]/).pop() : untitledFileName(actT, state.ext || ".txt");
    $("editor-title").textContent = name + (state.dirty ? " •" : "");
    $("dirty-label").textContent = state.dirty ? "未保存" : "已保存";
    $("dirty-label").style.color = state.dirty ? "var(--accent)" : "var(--text-dim)";
    $("status-path").textContent = state.path || name;
    $("status-path").title = state.path || "尚未保存到磁盘";
    $("status-enc").textContent = encLabel(state.encoding);
    $("status-nl").textContent = state.newline;
    const t = editor.value;
    $("status-words").textContent = countWords(t) + " 字";
    $("status-lines").textContent = t.split("\n").length + " 行";
    document.title = (state.dirty ? "* " : "") + name + " - Onyx";
    updateCursorStatus();
  }

  function syncToBackend() {
    if (!hasBackendBridge()) return;
    clearTimeout(state.syncTimer);
    state.syncTimer = setTimeout(() => {
      try {
        if (state.mode === "edit") {
          api().sync_state(state.dirty, editor.value, state.path, state.encoding, state.newline);
        }
        syncAllTabsToBackend();
      } catch (_) {}
    }, 200);
  }

  function setDirty(flag) {
    state.dirty = !!flag;
    if (flag === false) state.savedValue = editor.value;
    updateStatus();
    syncToBackend();
  }

  function isMarkdownLang(l) { return l === "markdown"; }

  function applyLanguageUI() {
    if (state.mode !== "edit") return;
    const specialOpen = isSpecialViewOpen();
    const isMd = isMarkdownLang(state.lang) && !specialOpen;
    $("lang-group").style.display = "inline-flex";
    $("lang-group-sep").style.display = "";
    $("toolbar2").style.display = specialOpen ? "none" : "flex";
    $("view-seg-wrap").style.display = isMd ? "inline-flex" : "none";
    $("btn-outline").style.display = isMd ? "inline-flex" : "none";
    $("btn-export").style.display = isMd ? "inline-flex" : "none";
    $("btn-diff-toggle").style.display = (!specialOpen && state.mode === "edit") ? "inline-flex" : "none";
    $("btn-split-tabs").style.display = (!specialOpen && state.mode === "edit") ? "inline-flex" : "none";

    if (!specialOpen) {
      $("md-format-group").style.display = isMd ? "flex" : "none";
      $("code-tool-group").style.display = isMd ? "none" : "flex";
      $("tool-menus-group").style.display = "flex";
      $("view-tools-sep").style.display = "";
      if (!isMd) updateCodeContextTools();
    }

    if (isMd) {
      $("mode-hint").textContent = "Markdown";
      state.mdView = state.mdView || "split";
      applyViewLayout();
    } else {
      const lbl = (LANG_SELECT_OPTIONS.find((x) => x[0] === state.lang) || [null, state.lang])[1];
      $("mode-hint").textContent = specialOpen ? $("mode-hint").textContent : lbl;
      if (!specialOpen) {
        $("editor-pane").classList.remove("hidden");
        $("preview-pane").classList.add("hidden");
      }
    }
    populateLangSelect(state.lang);
    syncOutlineUI();
    syncInvisibleLegend();
  }

  function syncOutlineUI() {
    const showOutline = state.mode === "edit" && state.lang === "markdown" && !isSpecialViewOpen() && !state.outlineManualHidden;
    $("outline-pane").classList.toggle("hidden", !showOutline);
    $("btn-outline").classList.toggle("toggle-on", !!showOutline);
    $("btn-outline").setAttribute("aria-pressed", showOutline ? "true" : "false");
  }

  function getCommentSpec(lang) {
    const l = lang || "plain";
    if (l === "plain" || l === "diff" || l === "json") return null;
    if (l === "markdown" || l === "markup") return { open: "<!--", close: "-->" };
    if (l === "css") return { open: "/*", close: "*/" };
    if (l === "sql" || l === "lua") return { prefix: "-- " };
    if (l === "vbnet") return { prefix: "' " };
    if (l === "batch") return { prefix: "REM ", ci: true };
    if (["python", "bash", "yaml", "toml", "ini", "properties", "power" + "shell", "ruby", "perl", "r", "docker", "graphql", "http"].includes(l)) return { prefix: "# " };
    return { prefix: "// " };
  }

  function commentDisabledReason(lang) {
    if (lang === "json") return "标准 JSON 不支持注释（JSON5/JSONC 支持）";
    if (lang === "diff") return "Diff 补丁格式不支持注释";
    return "纯文本没有注释语法";
  }

  function updateCodeContextTools() {
    syncFormatMenuCurrentTag();
    const spec = getCommentSpec(state.lang);
    const commentBtn = $("ctx-comment");
    commentBtn.disabled = !spec;
    commentBtn.title = spec ? "切换当前语言注释 (Ctrl+/)" : commentDisabledReason(state.lang);
  }

  function convertSqlKeywords(toUpper) {
    if (isSpecialViewOpen()) { toast("请先返回源码视图"); return; }
    const keywords = new Set(("SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE DROP ALTER ADD COLUMN INDEX VIEW JOIN INNER LEFT RIGHT FULL OUTER CROSS ON GROUP BY ORDER HAVING LIMIT OFFSET DISTINCT AS AND OR NOT NULL IS IN EXISTS LIKE BETWEEN UNION ALL CASE WHEN THEN ELSE END ASC DESC PRIMARY KEY FOREIGN REFERENCES DEFAULT CONSTRAINT UNIQUE CHECK AUTO_INCREMENT SERIAL INT VARCHAR TEXT BIGINT BOOLEAN TIMESTAMP DATE DECIMAL COUNT SUM AVG MAX MIN COALESCE CAST IF OVER PARTITION").split(" "));
    const scope = getToolScope();
    const out = scope.text.replace(/'(?:''|[^'])*'|"[^"]*"|[A-Za-z_][A-Za-z0-9_]*/g, (tok) => {
      if (tok.startsWith("'") || tok.startsWith('"')) return tok;
      const up = tok.toUpperCase();
      if (!keywords.has(up)) return tok;
      return toUpper ? up : up.toLowerCase();
    });
    if (scope.partial) { editor.setSelectionRange(scope.start, scope.end); replaceSelection(out, 0, 0); }
    else replaceWholeText(out);
    editor.focus();
    toast(toUpper ? "SQL 关键字已转为大写" : "SQL 关键字已统一转为小写");
  }

  function toggleLineComment() {
    if (state.mode !== "edit") return;
    if (isSpecialViewOpen()) { toast("请先返回源码视图"); return; }
    const spec = getCommentSpec(state.lang);
    if (!spec) { toast(commentDisabledReason(state.lang)); return; }
    transformSelectedLines((ls) => {
      const nonEmpty = ls.filter((x) => x.trim().length > 0);
      if (spec.open) {
        const allWrapped = nonEmpty.length > 0 && nonEmpty.every((x) => {
          const t = x.trim();
          return t.startsWith(spec.open) && t.endsWith(spec.close) && t.length >= spec.open.length + spec.close.length;
        });
        if (allWrapped) {
          return ls.map((x) => {
            if (!x.trim()) return x;
            const indent = x.match(/^\s*/)[0];
            const trimmed = x.trim();
            let inner = trimmed.slice(spec.open.length, trimmed.length - spec.close.length);
            if (inner.startsWith(" ")) inner = inner.slice(1);
            if (inner.endsWith(" ")) inner = inner.slice(0, -1);
            return indent + inner;
          });
        }
        return ls.map((x) => {
          if (!x.trim()) return x;
          const indent = x.match(/^\s*/)[0];
          return indent + spec.open + " " + x.slice(indent.length) + " " + spec.close;
        });
      }
      const sym = spec.prefix.trim();
      const esc = sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const flags = spec.ci ? "i" : "";
      const prefixRe = new RegExp("^" + esc + "(?:\\s|$)", flags);
      const stripRe = new RegExp("^(\\s*)" + esc + "\\s?", flags);
      const allCommented = nonEmpty.length > 0 && nonEmpty.every((x) => prefixRe.test(x.trimStart()));
      if (allCommented) return ls.map((x) => x.replace(stripRe, "$1"));
      return ls.map((x) => {
        if (!x.trim()) return x;
        const indent = x.match(/^\s*/)[0];
        return indent + spec.prefix + x.slice(indent.length);
      });
    });
  }

  function duplicateCurrentLine() {
    if (state.mode !== "edit" || isSpecialViewOpen()) return;
    const text = editor.value;
    const s = editor.selectionStart, e = editor.selectionEnd;
    const ls = text.lastIndexOf("\n", s - 1) + 1;
    const nl = text.indexOf("\n", e);
    const le = nl === -1 ? text.length : nl;
    const lineText = text.slice(ls, le);
    editor.setSelectionRange(le, le);
    replaceSelection("\n" + lineText, 0, 0);
    editor.setSelectionRange(s + lineText.length + 1, e + lineText.length + 1);
  }

  async function computeFormattedText(menuLang, optId, text) {
    if (menuLang === "json") {
      if (optId === "validate" || optId === "escape" || optId === "unescape") return api().tool_json(optId, text, 2, false);
      if (optId === "i4") return api().tool_json("format", text, 4, false);
      if (optId === "tab") return api().tool_json("format", text, "\t", false);
      if (optId === "min") return api().tool_json("minify", text, 2, false);
      if (optId === "sort2") return api().tool_json("format", text, 2, true);
      if (optId === "sortMin") return api().tool_json("minify", text, 2, true);
      return api().tool_json("format", text, 2, false);
    }
    if (menuLang === "xml") {
      if (optId === "validate" || optId === "escape" || optId === "unescape") return api().tool_xml(optId, text, "  ");
      if (optId === "i4") return api().tool_xml("format", text, "    ");
      if (optId === "tab") return api().tool_xml("format", text, "\t");
      if (optId === "min") return api().tool_xml("minify", text);
      return api().tool_xml("format", text, "  ");
    }
    if (window.OnyxFormatters) return window.OnyxFormatters.formatLocal(menuLang, optId, text);
    return { ok: false, error: "格式化模块未加载" };
  }

  async function applyToolResult(res) {
    if (res && res.ok) {
      if (typeof res.result === "string") {
        const scope = getToolScope();
        if (scope.partial) {
          editor.setSelectionRange(scope.start, scope.end);
          replaceSelection(res.result, 0, 0);
        } else {
          replaceWholeText(res.result);
        }
        toast(res.summary || "格式化完成");
        editor.focus();
      } else {
        toast(res.summary || "处理完成");
      }
      return true;
    }
    const errMsg = (res && res.error) || "格式化失败";
    if (res && typeof res.line === "number") {
      const c = await showModal({
        title: "语法校验未通过",
        bodyHtml: `<p>${escapeHtml(errMsg)}</p><p>位置：<strong>第 ${res.line} 行，第 ${res.col} 列</strong></p>`,
        buttons: [
          { label: "跳转定位", value: "jump", kind: "primary" },
          { label: "关闭", value: "close", kind: "bordered" },
        ],
      });
      if (c === "jump") goToLine(res.line - 1, (res.col || 1) - 1);
    } else {
      toast(errMsg, true);
      if (errMsg.length > 40) {
        await showModal({ title: "格式化提示", bodyHtml: `<p>${escapeHtml(errMsg)}</p>`, buttons: [{ label: "确定", value: 1, kind: "primary" }] });
      }
    }
    return false;
  }

  async function runFormatOption(menuLang, optId) {
    if (state.mode !== "edit" || state.mode === "big") { toast("大文件只读模式不支持格式化写回"); return; }
    if (isSpecialViewOpen()) { toast("当前在表格/树形视图，请先点「返回源码」再格式化"); return; }
    if (menuLang === "sql" && (optId === "kwUpper" || optId === "kwLower")) { convertSqlKeywords(optId === "kwUpper"); return; }
    const scope = getToolScope();
    if (!scope.text.trim()) { toast("当前内容为空"); return; }
    const res = await computeFormattedText(menuLang, optId, scope.text);
    await applyToolResult(res);
  }


  function formatCurrentDoc() {
    if (state.mode !== "edit") return;
    if (isSpecialViewOpen()) { toast("当前视图已是结构化视图，可点「格式化写回源码」"); return; }
    const ml = window.OnyxFormatters ? window.OnyxFormatters.resolveMenuLang(state.lang, state.path, editor.value) : null;
    if (!ml || !window.OnyxFormatters) {
      toast("当前语言暂未配置格式化器");
      return;
    }
    const entry = window.OnyxFormatters.FORMAT_BY_LANG[ml];
    runFormatOption(ml, entry ? entry.defaultOpt : "i2");
  }

  // ---------- 格式化 ▾ 二级语言菜单 + 三级细节 flyout 菜单 ----------
  let fmtFlyoutEl = null, fmtFlyoutForLang = null, fmtFlyoutTimer = null;
  function closeFormatFlyout() {
    if (fmtFlyoutTimer) { clearTimeout(fmtFlyoutTimer); fmtFlyoutTimer = null; }
    if (fmtFlyoutEl) { try { fmtFlyoutEl.remove(); } catch (_) {} fmtFlyoutEl = null; }
    fmtFlyoutForLang = null;
    document.querySelectorAll(".format-lang-item.open-sub").forEach((el) => el.classList.remove("open-sub"));
  }
  function scheduleCloseFormatFlyout() {
    if (fmtFlyoutTimer) clearTimeout(fmtFlyoutTimer);
    fmtFlyoutTimer = setTimeout(() => closeFormatFlyout(), 240);
  }
  function showFormatFlyout(anchorEl, entry) {
    if (fmtFlyoutTimer) { clearTimeout(fmtFlyoutTimer); fmtFlyoutTimer = null; }
    if (fmtFlyoutEl && fmtFlyoutForLang === entry.lang) return;
    closeFormatFlyout();
    fmtFlyoutForLang = entry.lang;
    anchorEl.classList.add("open-sub");
    const fly = document.createElement("div");
    fly.className = "fmt-flyout";
    fly.setAttribute("role", "menu");
    const title = document.createElement("div");
    title.className = "ff-title";
    title.textContent = entry.label;
    fly.appendChild(title);
    entry.opts.forEach((o) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "dd-item";
      b.setAttribute("data-fmt-lang", entry.lang);
      b.setAttribute("data-fmt-opt", o.id);
      const main = document.createElement("span");
      main.textContent = o.label;
      b.appendChild(main);
      b.addEventListener("click", (ev) => { ev.stopPropagation(); closeAllDropdowns(); runFormatOption(entry.lang, o.id); });
      fly.appendChild(b);
    });
    fly.addEventListener("mouseenter", () => { if (fmtFlyoutTimer) { clearTimeout(fmtFlyoutTimer); fmtFlyoutTimer = null; } });
    fly.addEventListener("mouseleave", scheduleCloseFormatFlyout);
    document.body.appendChild(fly);
    fmtFlyoutEl = fly;
    const r = anchorEl.getBoundingClientRect();
    const fw = fly.offsetWidth || 230, fh = fly.offsetHeight || 200;
    const left = Math.max(8, Math.min(window.innerWidth - fw - 8, r.right - 2));
    const top = Math.max(8, Math.min(window.innerHeight - fh - 8, r.top - 6));
    fly.style.left = left + "px";
    fly.style.top = top + "px";
  }

  function buildFormatMenu() {
    const dd = $("format-dd");
    if (!dd || !window.OnyxFormatters) return;
    dd.innerHTML = "";
    window.OnyxFormatters.FORMAT_MENU.forEach((entry) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "dd-item format-lang-item";
      b.setAttribute("data-fmt-lang-entry", entry.lang);
      const left = document.createElement("span");
      left.className = "fl-label";
      const nm = document.createElement("span");
      nm.textContent = entry.label;
      const tag = document.createElement("span");
      tag.className = "fl-cur-tag";
      tag.textContent = "当前";
      tag.style.display = "none";
      tag.setAttribute("data-fmt-cur-tag", entry.lang);
      left.appendChild(nm); left.appendChild(tag);
      const arrow = document.createElement("span");
      arrow.className = "fl-arrow"; arrow.textContent = "▸";
      b.appendChild(left); b.appendChild(arrow);
      b.addEventListener("mouseenter", () => showFormatFlyout(b, entry));
      b.addEventListener("mouseleave", scheduleCloseFormatFlyout);
      b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        // 鼠标移入通常已展开 flyout，点击必须保持展开供选三级项（不能再折叠回去）
        showFormatFlyout(b, entry);
      });
      b.addEventListener("keydown", (ev) => { if (ev.key === "ArrowRight") { ev.preventDefault(); showFormatFlyout(b, entry); } });
      dd.appendChild(b);
    });
    syncFormatMenuCurrentTag();
  }

  function syncFormatMenuCurrentTag() {
    const ml = (window.OnyxFormatters && state.mode === "edit") ? window.OnyxFormatters.resolveMenuLang(state.lang, state.path, editor.value || "") : null;
    document.querySelectorAll("[data-fmt-cur-tag]").forEach((el) => {
      el.style.display = el.getAttribute("data-fmt-cur-tag") === ml ? "" : "none";
    });
  }

  async function jumpToLinePrompt() {
    if (state.mode === "big") { $("big-jump-input").focus(); $("big-jump-input").select(); return; }
    if (isSpecialViewOpen()) { toast("请先返回源码视图再使用跳行"); return; }
    const total = editor.value.split("\n").length;
    const val = await promptModal({
      title: "跳转到指定行 (Ctrl+G)",
      desc: `当前文档共 ${total.toLocaleString()} 行，请输入目标行号（1 - ${total.toLocaleString()}）：`,
      value: String(editor.value.slice(0, editor.selectionStart).split("\n").length),
      placeholder: "行号",
      validate: (v) => (/^\d+$/.test(v) && parseInt(v, 10) >= 1 && parseInt(v, 10) <= total ? null : `请输入 1 到 ${total} 之间的整数`),
    });
    if (val == null) return;
    const lines = editor.value.split("\n");
    let pos = 0;
    const ln = parseInt(val, 10);
    for (let i = 0; i < ln - 1; i++) pos += lines[i].length + 1;
    editor.focus();
    if (foldCtl) foldCtl.unfoldForDocLine(ln - 1);
    editor.setSelectionRange(pos, pos);
    const vrJ = foldCtl ? foldCtl.viewRowOfDocLine(ln - 1) : (ln - 1);
    editor.scrollTop = Math.max(0, (vrJ - 5) * stateLineHeight());
    syncOverlayScroll();
    updateCursorStatus();
  }

  function applyViewLayout() {
    if (state.lang !== "markdown" || state.mode !== "edit") return;
    const v = state.mdView;
    state.view = v;
    document.querySelectorAll(".seg button[data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === v));
    $("editor-pane").classList.toggle("hidden", v === "preview");
    $("preview-pane").classList.toggle("hidden", v === "edit");
    if (v !== "edit") renderPreview(true);
    updateCursorStatus();
    renderHighlight();
  }

  function setMdView(v) {
    state.mdView = v;
    applyViewLayout();
  }

  // ---------------- 普通编辑与大文件视图切换 ----------------
  function applyFileInfo(info) {
    closeSpecialViews();
    state.mode = "edit";
    state.loading = true;
    state.outlineManualHidden = false;
    $("lang-suggest-banner").classList.remove("open");
    $("normal-panes").style.display = "flex";
    $("big-pane").style.display = "none";
    state.big = null;
    state.path = info.path || null;
    state.ext = info.ext || (state.path ? "." + state.path.split(".").pop().toLowerCase() : ".txt");
    state.encoding = info.encoding || "utf-8";
    state.newline = info.newline || "CRLF";
    state.mtime = typeof info.mtime === "number" ? info.mtime : null;
    state.langManual = false;
    state.lang = detectLang(state.path || "", state.ext)[0];
    editor.value = info.content || "";
    state.loading = false;
    $("draft-banner").classList.remove("open");
    applyLanguageUI();
    applyWrap(state.lang === "markdown" ? state.wrap : false);
    setDirty(false);
    renderHighlight();
    renderPreview(false);
    parseOutline();
    editor.scrollTop = 0;
    editor.scrollLeft = 0;
    previewScroll.scrollTop = 0;
    syncOverlayScroll();
    updateStatus();
    if (state.ext === ".csv" || state.ext === ".tsv") openCsvTable(true);
  }

  function applyBigInfo(bigInfo) {
    if (foldCtl) foldCtl.clearFolds({ silent: true });
    closeSpecialViews();
    state.mode = "big";
    state.big = Object.assign({ currentStart: 1, pageSize: parseInt($("big-page-size").value || "2000", 10), searching: false }, bigInfo);
    $("normal-panes").style.display = "none";
    $("outline-pane").classList.add("hidden");
    $("big-pane").style.display = "flex";
    $("view-seg-wrap").style.display = "none";
    $("btn-outline").style.display = "none";
    if ($("btn-split-tabs")) $("btn-split-tabs").style.display = "none";
    if ($("btn-diff-toggle")) { $("btn-diff-toggle").style.display = "none"; $("btn-diff-toggle").classList.remove("toggle-on"); }
    if ($("diff-pane")) { $("diff-pane").style.display = "none"; state.diffViewOpen = false; }
    $("btn-outline").classList.remove("toggle-on");
    $("btn-export").style.display = "none";
    $("toolbar2").style.display = "none";
    $("lang-group").style.display = "none";
    $("lang-group-sep").style.display = "none";
    $("lang-suggest-banner").classList.remove("open");
    $("btn-invisible").classList.toggle("toggle-on", !!state.showInvisible);
    $("mode-hint").textContent = "大文件只读";
    $("big-meta").textContent = `${bigInfo.name} · ${bigInfo.size_human} · 共 ${bigInfo.total_lines.toLocaleString()} 行`;
    $("big-enc-select").value = bigInfo.encoding === "gb18030" ? "gb18030" : (bigInfo.encoding === "latin-1" ? "latin-1" : "utf-8");
    $("big-results-pane").style.display = "none";
    $("big-search-status").textContent = "";
    if (state.big.lastSearch) {
      const ls = state.big.lastSearch;
      $("big-search-input").value = ls.q || "";
      $("big-search-regex").checked = !!ls.useRegex;
      $("big-search-case").checked = !!ls.cs;
      $("big-search-status").textContent = ls.statusText || "";
      fillBigResultsList(ls.results || [], ls.total || 0);
    }
    setDirty(false);
    loadBigPage(state.big.currentStart || 1);
    syncInvisibleLegend();
    updateStatus();
  }

  async function loadBigPage(startLine) {
    if (state.mode !== "big" || !state.big) return;
    const b = state.big;
    const maxStart = Math.max(1, b.total_lines - b.pageSize + 1);
    const s = Math.max(1, Math.min(startLine, maxStart));
    const res = await api().big_page(b.session_id, s, b.pageSize);
    if (!res || !res.ok) { toast((res && res.error) || "读取大文件页失败", true); return; }
    b.currentStart = res.start_line;
    b.total_lines = res.total_lines;
    b.currentLines = res.lines;
    renderBigLinesDom(res.lines, res.start_line);
    $("big-prev-btn").disabled = s <= 1;
    $("big-next-btn").disabled = (s + b.pageSize) > b.total_lines;
    syncInvisibleLegend();
    updateStatus();
  }

  async function jumpToBigLine(lineNo) {
    if (!state.big) return;
    const b = state.big;
    lineNo = Math.max(1, Math.min(parseInt(lineNo, 10) || 1, b.total_lines));
    const start = Math.max(1, Math.min(lineNo - Math.floor(b.pageSize / 3), b.total_lines - b.pageSize + 1));
    await loadBigPage(Math.max(1, start));
    const rows = bigLinesEl.querySelectorAll(".big-row");
    for (const r of rows) {
      if (parseInt(r.getAttribute("data-line"), 10) === lineNo) {
        r.classList.add("active-row");
        if (typeof r.scrollIntoView === "function") r.scrollIntoView({ block: "center" });
        break;
      }
    }
  }

  function fillBigResultsList(results, total) {
    $("big-results-pane").style.display = "flex";
    const listEl = $("big-results-list");
    const frag = document.createDocumentFragment();
    const showN = Math.min(results.length, 1000);
    for (let i = 0; i < showN; i++) {
      const it = results[i];
      const btn = document.createElement("button");
      btn.className = "hit-item";
      btn.type = "button";
      const ln = document.createElement("span");
      ln.className = "hit-ln"; ln.textContent = "行 " + it.line;
      const tx = document.createElement("span");
      tx.className = "hit-txt"; tx.textContent = it.text; tx.title = it.text;
      btn.appendChild(ln); btn.appendChild(tx);
      btn.addEventListener("click", () => jumpToBigLine(it.line));
      frag.appendChild(btn);
    }
    if (results.length > showN) {
      const note = document.createElement("div");
      note.className = "ol-empty";
      note.textContent = `结果较多，列表仅渲染前 ${showN} 条以保证流畅；点击「导出全部匹配行」可保存全部 ${total.toLocaleString()} 行。`;
      frag.appendChild(note);
    }
    listEl.replaceChildren(frag);
  }

  async function runBigSearch() {
    if (!state.big || state.big.searching) return;
    const q = $("big-search-input").value;
    if (!q) { toast("请输入搜索关键词"); return; }
    const b = state.big;
    b.searching = true;
    $("big-search-btn").disabled = true;
    $("big-export-search-btn").disabled = true;
    $("big-stop-btn").disabled = false;
    $("big-search-status").textContent = "正在流式搜索整个文件...（可随时点击停止）";
    const useRegex = $("big-search-regex").checked;
    const cs = $("big-search-case").checked;
    const t0 = performance.now();
    try {
      const res = await api().big_search(b.session_id, q, useRegex, cs, 3000);
      const secs = ((performance.now() - t0) / 1000).toFixed(2);
      if (!res || !res.ok) {
        toast((res && res.error) || "搜索失败", true);
        $("big-search-status").textContent = (res && res.error) || "搜索失败";
        return;
      }
      const total = res.total_found;
      const status = (res.canceled ? "已停止 · " : "") + `共匹配 ${total.toLocaleString()} 行，耗时 ${secs}s` +
        (res.has_more ? `（下方显示前 ${res.results.length} 条，可点「导出全部匹配行」获取完整结果）` : "");
      $("big-search-status").textContent = status;
      b.lastSearch = { results: res.results, total, statusText: status, q, useRegex, cs };
      fillBigResultsList(b.lastSearch.results, total);
    } finally {
      b.searching = false;
      $("big-search-btn").disabled = false;
      $("big-export-search-btn").disabled = false;
      $("big-stop-btn").disabled = true;
    }
  }

  // ---------------- 文件操作 ----------------
  async function ensureSavedOrDiscard(actionLabel) {
    if (state.mode === "big" || !state.dirty) return true;
    syncNow();
    const choice = await showModal({
      title: "有未保存的更改",
      bodyHtml: `<p>当前文档尚未保存，${escapeHtml(actionLabel || "继续操作")}前要保存吗？</p><p style="color:var(--text-dim);font-size:12.5px">${escapeHtml(state.path || "未命名文档")}</p>`,
      buttons: [
        { label: "保存", value: "save", kind: "primary", title: "保存更改后继续操作" },
        { label: "不保存", value: "discard", kind: "bordered", title: "放弃当前未保存修改（自动保留恢复副本供找回）" },
        { label: "取消", value: "cancel", kind: "bordered" },
      ],
    });
    if (choice !== "save" && choice !== "discard") return false;
    if (choice === "discard") return true;
    return await saveFile(false);
  }

  // ---------------- 多标签页核心管理 ----------------
  function getActiveTab() { return tabs.find((t) => t.id === activeTabId) || null; }
  function normPath(p) { return String(p || "").replace(/\//g, "\\").toLowerCase(); }

  function nextUntitledNo(excludeTabId) {
    const used = new Set();
    tabs.forEach((x) => {
      if (x && x.id !== excludeTabId && x.kind === "edit" && !x.path) used.add(x.untitledNo || 1);
    });
    let n = 1;
    while (used.has(n)) n++;
    return n;
  }
  function untitledBaseName(t) {
    const no = (t && t.untitledNo) || 1;
    return no > 1 ? "未命名-" + no : "未命名";
  }
  function untitledFileName(t, ext) {
    return untitledBaseName(t) + (ext || (t && t.ext) || ".txt");
  }
  function tabLabel(t) {
    if (t.labelOverride) return t.labelOverride;
    if (t.kind === "big" && t.big) return (t.big.name || "大文件") + " [大]";
    if (t.path) return t.path.split(/[\\/]/).pop();
    return untitledFileName(t);
  }

  function tabTip(t) {
    if (t.kind === "big" && t.big) return ((t.big.path || "") + "\n大文件只读标签").trim();
    if (t.path) return t.path;
    return "尚未保存到磁盘，按 Ctrl+S 保存";
  }

  function snapshotActiveTab() {
    const t = getActiveTab();
    if (!t) return;
    if (!t.untitledNo && t.kind !== "big") t.untitledNo = nextUntitledNo(t.id);
    if (state.mode === "big" && state.big) {
      t.kind = "big";
      t.big = Object.assign({}, state.big);
      t.path = state.big.path || null;
      t.dirty = false;
      return;
    }
    if (state.csv && state.csv.active) syncCsvToEditor();
    const hadOverride = t.labelOverride;
    t.kind = "edit";
    t.path = state.path;
    t.ext = state.ext;
    t.lang = state.lang;
    t.langManual = state.langManual;
    t.encoding = state.encoding;
    t.newline = state.newline;
    t.mtime = state.mtime;
    t.dirty = state.dirty;
    t.content = editor.value;
    t.savedValue = state.savedValue;
    t.mdView = state.mdView;
    t.scrollTop = editor.scrollTop;
    t.scrollLeft = editor.scrollLeft;
    t.selStart = editor.selectionStart;
    t.selEnd = editor.selectionEnd;
    t.outlineHidden = !!state.outlineManualHidden;
    t.csvViewActive = !!(state.csv && state.csv.active);
    if (hadOverride && t.dirty) t.labelOverride = null;
  }

  function snapshotActiveTabQuiet() {
    const t = getActiveTab();
    if (!t || state.mode !== "edit") return;
    const dirtyChanged = t.dirty !== state.dirty;
    t.kind = "edit";
    t.path = state.path;
    t.dirty = state.dirty;
    t.content = editor.value;
    t.savedValue = state.savedValue;
    if (t.labelOverride && t.dirty) { t.labelOverride = null; renderTabBar(); return; }
    if (dirtyChanged) renderTabBar();
  }

  function renderTabBar() {
    const wrap = $("tab-items");
    if (!wrap) return;
    wrap.innerHTML = "";
    tabs.forEach((t) => {
      const el = document.createElement("button");
      el.className = "tab-item" + (t.id === activeTabId ? " active" : "");
      el.setAttribute("role", "tab");
      el.setAttribute("data-tab-id", t.id);
      el.setAttribute("aria-selected", t.id === activeTabId ? "true" : "false");
      el.title = tabTip(t);

      const lbl = document.createElement("span");
      lbl.className = "tab-label";
      lbl.textContent = tabLabel(t);
      el.appendChild(lbl);

      if (t.kind === "edit" && (t.id === activeTabId ? state.dirty : t.dirty)) {
        const dot = document.createElement("span");
        dot.className = "tab-dirty-dot";
        dot.textContent = "●";
        dot.title = "有未保存修改";
        el.appendChild(dot);
      }

      const closeBtn = document.createElement("span");
      closeBtn.className = "tab-close";
      closeBtn.title = "关闭此标签页 (Ctrl+W)";
      closeBtn.textContent = "✕";
      closeBtn.addEventListener("click", (ev) => { ev.stopPropagation(); closeTab(t.id); });
      el.appendChild(closeBtn);

      el.addEventListener("click", () => switchToTab(t.id));
      el.addEventListener("contextmenu", (ev) => { ev.preventDefault(); ev.stopPropagation(); openTabContextMenu(ev.clientX, ev.clientY, t.id); });
      el.addEventListener("mousedown", (ev) => { if (ev.button === 1) { ev.preventDefault(); closeTab(t.id); } });
      wrap.appendChild(el);
    });
  }

  function findTabByPath(p) {
    if (!p) return null;
    const np = normPath(p);
    return tabs.find((t) => t.path && normPath(t.path) === np) || null;
  }

  function switchToTab(tabId, opts = {}) {
    const t = tabs.find((x) => x.id === tabId);
    if (!t) return;
    if (tabId === activeTabId) {
      if (!opts.noFocus) editor.focus();
      renderTabBar();
      return;
    }
    if (!opts.noSnapshot) snapshotActiveTab();
    closeAllDropdowns();
    closeTabCtxMenu();
    $("lang-suggest-banner").classList.remove("open");
    closeSpecialViews();
    if (state.secOpen && state.secTabId === tabId) state.secTabId = activeTabId;
    activeTabId = t.id;

    if (t.kind === "big") {
      applyBigInfo(Object.assign({}, t.big, { currentStart: (t.big && t.big.currentStart) || 1 }));
      if (!t.big) snapshotActiveTab();
    } else {
      $("big-pane").style.display = "none";
      $("normal-panes").style.display = "flex";
      $("draft-banner").classList.remove("open");
      state.mode = "edit";
      state.big = null;
      state.path = t.path || null;
      state.ext = t.ext || (t.path ? "." + t.path.split(".").pop().toLowerCase() : ".txt");
      state.lang = t.lang || detectLang(state.path || "", state.ext)[0];
      state.langManual = !!t.langManual;
      state.encoding = t.encoding || "utf-8";
      state.newline = t.newline || "CRLF";
      state.mtime = typeof t.mtime === "number" ? t.mtime : null;
      state.mdView = t.mdView || "split";
      state.outlineManualHidden = !!t.outlineHidden;
      state.loading = true;
      editor.value = t.content || "";
      state.savedValue = typeof t.savedValue === "string" ? t.savedValue : editor.value;
      state.loading = false;
      setDirty(!!t.dirty);
      applyLanguageUI();
      renderHighlight();
      renderPreview(false);
      parseOutline();
      if (t.csvViewActive) openCsvTable(true);
      try { editor.setSelectionRange(t.selStart || 0, t.selEnd || t.selStart || 0); } catch (_) {}
      editor.scrollTop = t.scrollTop || 0;
      editor.scrollLeft = t.scrollLeft || 0;
      syncOverlayScroll();
      updateCursorStatus();
      if (!t.path) snapshotActiveTabQuiet();
    }
    renderTabBar();
    if ($("findbar").classList.contains("open")) { computeFindMatches(true); renderHighlight(); }
    syncAllTabsToBackend();
    runCrashSnapshotTick();
    refreshSecondaryAfterTabSwitch();
    if (!opts.noFocus) editor.focus();
  }

  function openResultInNewTab(res) {
    snapshotActiveTab();
    const t = { id: "tab_" + (++tabSeq), untitledNo: nextUntitledNo(), kind: "edit", labelOverride: null };
    tabs.push(t);
    activeTabId = t.id;
    if (res.mode === "big") applyBigInfo(res.big);
    else applyFileInfo(res.file);
    snapshotActiveTab();
    renderTabBar();
    syncAllTabsToBackend();
    if (state.mode === "edit" && state.lang === "plain") maybeSuggestLanguageForContent();
    editor.focus();
  }

  function createUntitledTab(announce = true) {
    snapshotActiveTab();
    const no = nextUntitledNo();
    const t = { id: "tab_" + (++tabSeq), untitledNo: no, kind: "edit", labelOverride: null };
    tabs.push(t);
    activeTabId = t.id;
    applyFileInfo({ path: null, ext: ".txt", content: "", encoding: "utf-8", newline: state.newline || "CRLF" });
    setDirty(false);
    snapshotActiveTab();
    renderTabBar();
    syncAllTabsToBackend();
    if (announce) toast(`已新建 ${tabLabel(t)}，按 Ctrl+S 选择位置保存`);
    editor.focus();
  }

  function registerInitialTab() {
    const isWelcome = !state.path && state.mode === "edit" && editor.value.startsWith("# 欢迎使用 Onyx");
    const t = { id: "tab_" + (++tabSeq), untitledNo: nextUntitledNo(), kind: "edit", labelOverride: isWelcome ? "欢迎说明" : null };
    tabs = [t];
    activeTabId = t.id;
    snapshotActiveTab();
    renderTabBar();
    syncAllTabsToBackend();
  }

  async function closeTab(tabId) { return requestCloseTabs([tabId]); }

  function cycleTab(dir) {
    if (tabs.length < 2) return;
    const idx = tabs.findIndex((t) => t.id === activeTabId);
    const next = ((idx + dir) % tabs.length + tabs.length) % tabs.length;
    switchToTab(tabs[next].id);
  }

  function syncAllTabsToBackend() {
    if (!hasBackendBridge()) return;
    try {
      const list = tabs.map((t) => {
        if (t.id === activeTabId && state.mode === "edit") {
          t.content = editor.value;
          t.dirty = state.dirty;
          t.path = state.path;
          t.encoding = state.encoding;
          t.newline = state.newline;
        }
        return {
          key: t.id,
          path: t.kind === "big" ? (t.big && t.big.path) : t.path,
          dirty: t.kind === "edit" ? !!(t.id === activeTabId ? state.dirty : t.dirty) : false,
          content: t.kind === "edit" ? (t.id === activeTabId ? editor.value : (t.content || "")) : "",
          encoding: t.encoding || "utf-8",
          newline: t.newline || "CRLF",
        };
      });
      api().sync_tabs(list);
    } catch (_) {}
  }

  function syncNow() {
    if (!hasBackendBridge()) return;
    if (state.mode === "edit") {
      if (state.csv && state.csv.active) syncCsvToEditor();
      clearTimeout(state.syncTimer);
      snapshotActiveTab();
      api().sync_state(state.dirty, editor.value, state.path, state.encoding, state.newline);
    }
    syncAllTabsToBackend();
  }

  function newFile() { createUntitledTab(true); }

  function handleOpenResult(res) {
    if (!res) return;
    if (Array.isArray(res.batch)) {
      let openedNew = 0, reused = 0;
      res.batch.forEach((item) => {
        if (item && item.ok && (item.mode === "big" || item.mode === "edit")) {
          const p = item.mode === "big" ? (item.big && item.big.path) : (item.file && item.file.path);
          const dup = findTabByPath(p);
          if (dup) { switchToTab(dup.id, { noFocus: true }); reused++; }
          else { openResultInNewTab(item); openedNew++; }
        } else if (item && item.error) toast(item.error, true);
      });
      if (openedNew > 1 || reused > 0) toast(`已打开 ${openedNew} 个新标签页${reused ? `，${reused} 个文件已在标签页中直接切换` : ""}`);
      return;
    }
    if (res.canceled) return;
    if (res.ok && (res.mode === "big" || res.mode === "edit")) {
      const p = res.mode === "big" ? (res.big && res.big.path) : (res.file && res.file.path);
      const dup = findTabByPath(p);
      if (dup) {
        switchToTab(dup.id);
        toast(`「${tabLabel(dup)}」已在标签页中打开，已为你切换`);
        return;
      }
      openResultInNewTab(res);
      return;
    }
    if (res.error) toast(res.error, true);
  }

  async function openDialog() { handleOpenResult(await api().open_dialog()); }

  async function openPath(p) { handleOpenResult(await api().open_path(p, true)); }

  async function saveFile(forceDialog) {
    if (state.mode === "big") { toast("大文件模式为只读保护，可使用右上角「另存为 UTF-8/GBK」导出副本"); return false; }
    if (state.csv && state.csv.active) syncCsvToEditor();
    const enc = state.encoding;
    const nl = state.newline;
    if (forceDialog || !state.path) {
      const suggested = state.path ? state.path.split(/[\\/]/).pop() : ("未命名" + defaultExtForLang(state.lang));
      const res = await api().save_as(suggested, editor.value, enc, nl);
      if (res && res.ok && res.file) {
        state.path = res.file.path;
        state.ext = "." + (state.path.split(".").pop() || "txt");
        state.mtime = typeof res.file.mtime === "number" ? res.file.mtime : null;
        if (!state.langManual) { state.lang = detectLang(state.path, state.ext)[0]; applyLanguageUI(); renderHighlight(); }
        setDirty(false);
        snapshotActiveTab();
        renderTabBar();
        syncAllTabsToBackend();
        toast("已保存到：" + res.file.path);
        return true;
      }
      if (res && res.ok === false && !res.canceled) toast(res.error || "保存失败", true);
      return false;
    }
    // 外部修改冲突检测：若文件自打开后被其它程序改过或被删除/移动，先询问用户如何处理
    if (typeof state.mtime === "number" && state.mtime > 0) {
      try {
        const chk = await api().check_external_change(state.path, state.mtime);
        if (chk && chk.ok && chk.changed) {
          const choice = await showModal({
            title: "文件已被外部修改，保存冲突保护",
            bodyHtml: `<p><strong>${escapeHtml(state.path.split(/[\\/]/).pop())}</strong> ${chk.missing ? "已被移动或删除。" : "自你打开以来已被其它程序修改过。"}</p>` +
              `<p>直接覆盖保存会丢掉外部程序刚写入的新内容。你的本地修改目前仍安全保留在编辑器里。</p>` +
              `<p style="color:var(--text-dim);font-size:12.5px">${escapeHtml(state.path)}</p>`,
            buttons: [
              { label: "另存副本", value: "saveas", kind: "primary", title: "保留你的修改另存为新文件（推荐，保留双方内容）" },
              { label: "重新加载", value: "reload", kind: "bordered", title: "放弃本地未保存改动，加载外部刚写入的最新版本" },
              { label: "覆盖原文件", value: "overwrite", kind: "bordered", title: "用你的版本覆盖磁盘文件（会覆盖外部刚做的改动）" },
              { label: "取消", value: "cancel", kind: "bordered", title: "不保存，返回继续编辑" },
            ],
          });
          if (choice === "saveas") return await saveFile(true);
          if (choice === "reload") {
            const fresh = await api().open_path(state.path, true);
            if (fresh && fresh.ok && fresh.mode === "edit") {
              applyFileInfo(fresh.file);
              snapshotActiveTab();
              renderTabBar();
              syncAllTabsToBackend();
              toast("已放弃本地改动并加载磁盘最新版本");
            } else toast((fresh && fresh.error) || "重新加载失败", true);
            return false;
          }
          if (choice !== "overwrite") { toast("已取消保存，你的修改仍保留在编辑器中"); return false; }
          state.mtime = typeof chk.mtime === "number" ? chk.mtime : state.mtime;
        }
      } catch (_) { /* 检查失败不阻塞正常保存 */ }
    }
    const res = await api().save(state.path, editor.value, enc, nl);
    if (res && res.ok) {
      if (res.file && typeof res.file.mtime === "number") state.mtime = res.file.mtime;
      setDirty(false); snapshotActiveTab(); renderTabBar(); syncAllTabsToBackend(); toast("已保存：" + res.file.path); return true;
    }
    if (res && res.need_save_as) return await saveFile(true);
    toast((res && res.error) || "保存失败", true);
    return false;
  }

  async function exportHtml() {
    if (state.mode !== "edit") { toast("请先打开 Markdown 文件再导出"); return; }
    await renderPreview(true);
    const clone = preview.cloneNode(true);
    clone.querySelectorAll(".copy-btn, .code-lang").forEach((el) => el.remove());
    clone.querySelectorAll(".remote-img-ph").forEach((el) => { const p = document.createElement("p"); p.textContent = "[远程图片（导出时未联网下载）：" + (el.getAttribute("data-url") || "") + "]"; el.replaceWith(p); });
    clone.querySelectorAll("img").forEach((img) => { if (!(img.getAttribute("src") || "").startsWith("data:")) img.remove(); });
    const safeTitle = escapeHtml(state.path ? state.path.split(/[\\/]/).pop() : "未命名文档");
    const isDark = state.theme === "dark";
    const bg = isDark ? "#16181d" : "#ffffff";
    const fg = isDark ? "#e6e8eb" : "#1f2328";
    const exportCss = (window.__EXPORT_CSS__ || "") +
      `\nhtml,body{margin:0;background:${bg};color:${fg};display:block;height:auto;overflow:auto;}` +
      `\n.markdown-body{max-width:860px;margin:0 auto;padding:32px 24px 64px;font-family:'Segoe UI','Microsoft YaHei',sans-serif;color:${fg};background:${bg};}` +
      `\n.markdown-body pre{padding:14px 16px;border-radius:8px;overflow-x:auto;border:1px solid var(--border);}` +
      `\n.markdown-body .task-list-item{list-style:none;}`;
    const html = `<!DOCTYPE html>\n<html lang="zh-CN" data-theme="${isDark ? "dark" : "light"}"><head><meta charset="utf-8">` +
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline';">` +
      `<meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title>` +
      `<style>${exportCss}</style></head><body style="background:${bg};color:${fg}"><article class="markdown-body">${clone.innerHTML}</article></body></html>`;
    const res = await api().export_html(state.path ? state.path.split(/[\\/]/).pop() : "未命名.md", html);
    if (res && res.ok && res.file) toast("已导出：" + res.file.path);
    else if (res && res.ok === false && !res.canceled) toast(res.error || "导出失败", true);
  }

  // ---------------- 编辑替换与命令 ----------------
  function replaceSelection(newText, selStartOffset, selEndOffset) {
    // 使用 W3C 标准 setRangeText 精确替换选区（避免 execCommand 在部分上下文插入错位残留原文）
    const s = editor.selectionStart;
    const e = editor.selectionEnd;
    editor.setRangeText(newText, s, e, "end");
    const so = selStartOffset || 0;
    const eo = selEndOffset !== undefined ? selEndOffset : so;
    editor.setSelectionRange(s + so, s + eo);
    afterEdit();
  }

  function replaceWholeText(newText, summaryMsg) {
    const len = editor.value.length;
    editor.setSelectionRange(0, len);
    replaceSelection(newText, 0, 0);
    editor.scrollTop = 0; editor.scrollLeft = 0;
    syncOverlayScroll();
    if (summaryMsg) toast(summaryMsg);
  }

  function afterEdit() {
    if (foldCtl) { foldCtl.invalidateCandidates(); scheduleFoldMarkers(); }
    const special = !!(state.csv && state.csv.active) || !!(state.jtree && state.jtree.active);
    setDirty(special || state.mode !== "edit" || editor.value !== (state.savedValue != null ? state.savedValue : ""));
    scheduleRender();
    scheduleHighlight();
    if (state.lang === "markdown") parseOutline();
    if ($("findbar").classList.contains("open")) computeFindMatches(false);
    snapshotActiveTabQuiet();
  }

  function wrapInline(before, after, placeholder) {
    const s = editor.selectionStart, e = editor.selectionEnd;
    const selected = editor.value.slice(s, e) || placeholder || "文本";
    replaceSelection(before + selected + after, before.length, before.length + selected.length);
    editor.focus();
  }

  function transformSelectedLines(fn) {
    const s = editor.selectionStart, e = editor.selectionEnd, text = editor.value;
    const lineStart = text.lastIndexOf("\n", Math.max(0, s - 1)) + 1;
    const nl = text.indexOf("\n", e);
    const lineEnd = nl === -1 ? text.length : nl + 1;
    const lines = text.slice(lineStart, lineEnd).split("\n");
    const hasTrailingNl = lines.length > 1 && lines[lines.length - 1] === "";
    const effective = hasTrailingNl ? lines.slice(0, -1) : lines;
    const result = fn(effective).join("\n") + (hasTrailingNl ? "\n" : "");
    editor.setSelectionRange(lineStart, lineEnd);
    replaceSelection(result, 0, 0);
    // 保持选中本次处理的所有行内容（不含末尾换行），便于 Ctrl+/ 连续切换注释、连续调标题层级
    editor.setSelectionRange(lineStart, lineStart + Math.max(0, result.length - (hasTrailingNl ? 1 : 0)));
    editor.focus();
  }

  function execCmd(cmd) {
    if (state.mode === "big") { toast("大文件只读模式不支持编辑修改"); return; }
    if (isSpecialViewOpen()) { toast("当前在表格/树形视图，请先点「返回源码」再使用文本格式命令"); return; }
    switch (cmd) {
      case "bold": wrapInline("**", "**", "加粗文字"); break;
      case "italic": wrapInline("*", "*", "斜体"); break;
      case "strike": wrapInline("~~", "~~", "删除线"); break;
      case "code": wrapInline("`", "`", "code"); break;
      case "link": {
        const sel = editor.value.slice(editor.selectionStart, editor.selectionEnd) || "链接文字";
        replaceSelection(`[${sel}](https://)`, sel.length + 3, sel.length + 11);
        editor.focus();
        break;
      }
      case "h1": transformSelectedLines((ls) => ls.map((l) => "# " + l.replace(/^#{1,6}\s+/, ""))); break;
      case "h2": transformSelectedLines((ls) => ls.map((l) => "## " + l.replace(/^#{1,6}\s+/, ""))); break;
      case "h3": transformSelectedLines((ls) => ls.map((l) => "### " + l.replace(/^#{1,6}\s+/, ""))); break;
      case "h4": transformSelectedLines((ls) => ls.map((l) => "#### " + l.replace(/^#{1,6}\s+/, ""))); break;
      case "bolditalic": wrapInline("***", "***", "粗斜体文字"); break;
      case "details": {
        const sel = editor.value.slice(editor.selectionStart, editor.selectionEnd) || "这里是折叠内容，点击上方摘要即可展开或收起。";
        const openTag = "\n<details>\n<summary>点击展开详情</summary>\n\n";
        replaceSelection(openTag + sel + "\n\n</details>\n", openTag.length, openTag.length + sel.length);
        editor.focus();
        break;
      }
      case "datetime": {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, "0");
        const s = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        replaceSelection(s, 0, 0);
        editor.focus();
        break;
      }
      case "clearfmt":
        transformSelectedLines((ls) => ls.map((l) => l.replace(/^\s*(#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+|>\s+)/, "").replace(/\*\*([^*]*)\*\*/g, "$1").replace(/\*([^*]*)\*/g, "$1")));
        break;
      case "quote": transformSelectedLines((ls) => ls.map((l) => l.startsWith("> ") ? l.slice(2) : "> " + l)); break;
      case "ul": transformSelectedLines((ls) => ls.map((l) => /^[-*+]\s/.test(l) ? l.replace(/^[-*+]\s/, "") : "- " + l)); break;
      case "ol": transformSelectedLines((ls) => ls.map((l, i) => `${i + 1}. ` + l.replace(/^\d+\.\s/, ""))); break;
      case "task": transformSelectedLines((ls) => ls.map((l) => l.includes("[ ] ") || l.includes("[x] ") ? l : "- [ ] " + l)); break;
      case "codeblock": {
        const sel = editor.value.slice(editor.selectionStart, editor.selectionEnd) || "// 代码";
        replaceSelection("```\n" + sel + "\n```\n", 4, 4 + sel.length);
        editor.focus();
        break;
      }
      case "hr": replaceSelection("\n\n---\n\n", 0, 0); editor.focus(); break;
      case "table": replaceSelection("\n| 列1 | 列2 | 列3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |\n", 3, 5); editor.focus(); break;
      case "image": insertImageDialog(); break;
    }
  }

  async function insertImageDialog() {
    const res = await api().browse_image();
    if (res && res.path) {
      const alt = res.path.split(/[\\/]/).pop().replace(/\.[^.]+$/, "");
      replaceSelection(`![${alt}](${res.path.replace(/\s/g, "%20")})`, 0, 0);
      editor.focus();
    }
  }

  function handleEnterList(e) {
    const s = editor.selectionStart;
    if (s !== editor.selectionEnd) return false;
    const text = editor.value;
    const ls = text.lastIndexOf("\n", s - 1) + 1;
    const nl = text.indexOf("\n", s);
    const lineEnd = nl === -1 ? text.length : nl;
    const fullLine = text.slice(ls, lineEnd);
    let fenceCount = 0;
    text.slice(0, ls).split("\n").forEach((l) => { if (isFenceLine(l)) fenceCount++; });
    if (fenceCount % 2 === 1) return false;
    const m = /^(\s*)([-*+]|\d+\.)([ \t]+)(?:\[([ xX])\][ \t]+)?([\s\S]*)$/.exec(fullLine);
    if (!m) return false;
    e.preventDefault();
    const prefixStr = fullLine.slice(0, fullLine.length - m[5].length);
    if (!m[5].trim()) {
      editor.setSelectionRange(ls, ls + prefixStr.length);
      replaceSelection("", 0, 0);
      return true;
    }
    let nextPrefix = m[1] + m[2] + " ";
    if (/^\d+\.$/.test(m[2])) nextPrefix = m[1] + (parseInt(m[2], 10) + 1) + ". ";
    if (m[4] !== undefined) nextPrefix += "[ ] ";
    const tail = text.slice(s, lineEnd);
    editor.setSelectionRange(s, lineEnd);
    replaceSelection("\n" + nextPrefix + tail, 1 + nextPrefix.length, 1 + nextPrefix.length);
    return true;
  }

  function handleTab(e, outdent) {
    e.preventDefault();
    const s = editor.selectionStart, end = editor.selectionEnd;
    if (s !== end && editor.value.slice(s, end).includes("\n")) {
      transformSelectedLines((ls) => ls.map((l) => outdent ? l.replace(/^(?: {1,4}|\t)/, "") : "    " + l));
    } else if (outdent) {
      const ls = editor.value.lastIndexOf("\n", s - 1) + 1;
      const lead = editor.value.slice(ls, s).match(/^(?: {1,4}|\t)/);
      if (lead) { editor.setSelectionRange(ls, ls + lead[0].length); replaceSelection("", 0, 0); }
    } else {
      replaceSelection("    ", 4, 4);
    }
  }

  function handleCodeEnter() {
    const s = editor.selectionStart;
    const text = editor.value;
    const ls = text.lastIndexOf("\n", s - 1) + 1;
    const lineBefore = text.slice(ls, s);
    const lead = (lineBefore.match(/^[ \t]*/) || [""])[0];
    const unit = lead.includes("\t") ? "\t" : (state.lang === "json" || state.lang === "yaml" ? "  " : "    ");
    const trimmed = lineBefore.trimEnd();
    const extra = /[{[(]$/.test(trimmed) || ((state.lang === "python" || state.lang === "yaml") && trimmed.endsWith(":")) ? unit : "";
    const ins = "\n" + lead + extra;
    replaceSelection(ins, ins.length, ins.length);
  }

  // ---------------- 工具箱 ----------------
  function getToolScope() {
    const s = editor.selectionStart, e = editor.selectionEnd;
    return s !== e ? { text: editor.value.slice(s, e), partial: true, start: s, end: e } : { text: editor.value, partial: false };
  }

  async function runTool(kind, action, opts) {
    if (state.mode === "big") { toast("大文件模式请使用搜索/转码功能；工具箱作用于普通编辑文本", true); return; }
    if (isSpecialViewOpen()) { toast("当前在表格/树形视图，请先点「返回源码」再使用文本工具箱"); return; }
    const scope = getToolScope();
    if (!scope.text.trim()) { toast("当前内容为空"); return; }
    let res;
    try {
      if (kind === "json") res = await api().tool_json(action, scope.text, opts && opts.indent !== undefined ? opts.indent : 2, !!(opts && opts.sortKeys));
      else if (kind === "xml") res = await api().tool_xml(action, scope.text, (opts && opts.indent) || "  ");
      else res = await api().tool_text(action, scope.text);
    } catch (e) { toast("工具调用异常：" + String(e), true); return; }
    await applyToolResult(res);
  }

  function runLineAction(lact) {
    if (state.mode === "big") { toast("大文件只读模式不支持文本批量修改"); return; }
    if (isSpecialViewOpen()) { toast("当前在表格/树形视图，请先点「返回源码」再使用行处理工具"); return; }
    const scope = getToolScope();
    if (!scope.text) { toast("请先输入内容"); return; }
    const applyStr = (fn) => {
      const out = fn(scope.text);
      if (scope.partial) { editor.setSelectionRange(scope.start, scope.end); replaceSelection(out, 0, 0); }
      else replaceWholeText(out);
      editor.focus();
    };
    switch (lact) {
      case "upper": applyStr((s) => s.toUpperCase()); break;
      case "lower": applyStr((s) => s.toLowerCase()); break;
      case "trim_right": applyStr((s) => s.split("\n").map((l) => l.replace(/[ \t]+$/, "")).join("\n")); break;
      case "remove_blank": applyStr((s) => s.split("\n").filter((l) => l.trim() !== "").join("\n")); break;
      case "dedup": applyStr((s) => { const seen = new Set(); return s.split("\n").filter((l) => !seen.has(l) && seen.add(l)).join("\n"); }); break;
      case "sort_asc": applyStr((s) => s.split("\n").sort().join("\n")); break;
      case "sort_desc": applyStr((s) => s.split("\n").sort().reverse().join("\n")); break;
      case "reverse_lines": applyStr((s) => s.split("\n").reverse().join("\n")); break;
      case "tab_to_space": applyStr((s) => s.replace(/\t/g, "    ")); break;
      case "space_to_tab": applyStr((s) => s.split("\n").map((l) => l.replace(/^((?:    )+)/, (m) => "\t".repeat(m.length / 4))).join("\n")); break;
    }
    toast("文本处理已完成");
  }

  // ---------------- 查找与替换（支持正则） ----------------
  function buildFindRegex() {
    const q = $("find-input").value;
    if (!q) return null;
    const flags = ($("find-case").checked ? "" : "i") + "g";
    const pat = $("find-regex").checked ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    try { return new RegExp(pat, flags); }
    catch (e) { return { error: e.message }; }
  }

  // Web Worker 线程内执行正则匹配（原生 RegExp 编译执行，不使用 eval；支持超时 terminate 防主线程卡死）
  const FIND_WORKER_SRC = [
    "self.onmessage = function(ev) {",
    "  const d = ev.data;",
    "  try {",
    "    const re = new RegExp(d.pat, d.flags);",
    "    const out = [];",
    "    let m;",
    "    while ((m = re.exec(d.text)) !== null && out.length < d.cap) {",
    "      if (m[0].length === 0) { re.lastIndex++; continue; }",
    "      out.push([m.index, m[0].length]);",
    "    }",
    "    self.postMessage({ ok: true, matches: out, capped: out.length >= d.cap });",
    "  } catch (e) {",
    "    self.postMessage({ ok: false, error: String(e && e.message || e) });",
    "  }",
    "};",
  ].join("\n");

  let fwWorker = null, fwDebounce = null, fwTimeout = null, fwBlobUrl = null, fwResolve = null;

  function cancelFindWorker(silent) {
    if (fwDebounce) { clearTimeout(fwDebounce); fwDebounce = null; }
    if (fwTimeout) { clearTimeout(fwTimeout); fwTimeout = null; }
    if (fwWorker) { try { fwWorker.terminate(); } catch (_) {} fwWorker = null; }
    if (fwBlobUrl) { try { URL.revokeObjectURL(fwBlobUrl); } catch (_) {} fwBlobUrl = null; }
    if (fwResolve) { const r = fwResolve; fwResolve = null; r(false); }
    if (!silent && $("find-count").textContent === "搜索中…") $("find-count").textContent = "已取消";
  }

  function computeFindMatches(reselect) {
    const q = $("find-input").value;
    // 普通文本查找保持同步毫秒级响应
    if (!q || !$("find-regex").checked) {
      cancelFindWorker(true);
      state.findMatches = [];
      state.findLengths = [];
      if (!q) { $("find-count").textContent = "0 / 0"; scheduleHighlight(); return Promise.resolve(true); }
      const re = buildFindRegex();
      if (!re || re.error) { $("find-count").textContent = "正则错误"; scheduleHighlight(); return Promise.resolve(false); }
      const text = editor.value.length > 2000000 ? editor.value.slice(0, 2000000) : editor.value;
      let m;
      while ((m = re.exec(text)) !== null && state.findMatches.length < 20000) {
        if (m[0].length === 0) { re.lastIndex++; continue; }
        state.findMatches.push(m.index);
        state.findLengths.push(m[0].length);
      }
      state.findCapped = state.findMatches.length >= 20000;
      finishFindMatchState(reselect);
      scheduleHighlight();
      return Promise.resolve(true);
    }

    // 正则查找：校验语法后立即放到 Worker 线程跑，带防抖与超时终止
    const reCheck = buildFindRegex();
    if (!reCheck || reCheck.error) {
      cancelFindWorker(true);
      state.findMatches = [];
      state.findLengths = [];
      $("find-count").textContent = "正则错误";
      renderHighlight();
      return Promise.resolve(false);
    }
    cancelFindWorker(true);
    state.findMatches = [];
    state.findLengths = [];
    $("find-count").textContent = "搜索中…";
    renderHighlight();

    return new Promise((resolve) => {
      fwResolve = resolve;
      fwDebounce = setTimeout(() => {
        fwDebounce = null;
        if (fwResolve !== resolve) return; // 已被更新的查询取代
        const pat = $("find-regex").checked ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const flags = ($("find-case").checked ? "" : "i") + "g";
        const text = editor.value.length > 2000000 ? editor.value.slice(0, 2000000) : editor.value;
        const curLen = editor.value.length;
        try {
          const blob = new Blob([FIND_WORKER_SRC], { type: "text/javascript" });
          fwBlobUrl = URL.createObjectURL(blob);
          const w = new Worker(fwBlobUrl);
          fwWorker = w;
          const finishWorker = (ok) => {
            if (fwTimeout) { clearTimeout(fwTimeout); fwTimeout = null; }
            if (fwWorker === w) fwWorker = null;
            try { w.terminate(); } catch (_) {}
            if (fwBlobUrl) { try { URL.revokeObjectURL(fwBlobUrl); } catch (_) {} fwBlobUrl = null; }
            if (fwResolve === resolve) fwResolve = null;
            resolve(ok);
          };
          fwTimeout = setTimeout(() => {
            finishWorker(false);
            state.findMatches = [];
            state.findLengths = [];
            state.findIndex = -1;
            $("find-count").textContent = "超时已停止";
            renderHighlight();
            toast("正则匹配超时已自动停止，请简化正则", true);
          }, 2500);
          w.onmessage = (ev) => {
            const r = ev.data || {};
            if (r.ok) {
              if (editor.value.length !== curLen) { finishWorker(false); return; } // 文本已被修改，结果作废不写入
              state.findMatches = (r.matches || []).map((x) => x[0]);
              state.findLengths = (r.matches || []).map((x) => x[1]);
              state.findCapped = !!r.capped;
              finishWorker(true);
              finishFindMatchState(reselect);
              renderHighlight();
            } else {
              finishWorker(false);
              $("find-count").textContent = "正则错误";
              renderHighlight();
            }
          };
          w.onerror = () => {
            finishWorker(false);
            $("find-count").textContent = "正则错误";
            renderHighlight();
          };
          w.postMessage({ text, pat, flags, cap: 20000 });
        } catch (e) {
          // Worker 不可用时的兜底（理论上 Electron 内 Blob Worker 可用）
          if (fwTimeout) { clearTimeout(fwTimeout); fwTimeout = null; }
          try { if (fwWorker) fwWorker.terminate(); } catch (_) {}
          fwWorker = null;
          fwResolve = null;
          const re = buildFindRegex();
          if (re && !re.error) {
            state.findMatches = []; state.findLengths = [];
            let m;
            while ((m = re.exec(text)) !== null && state.findMatches.length < 20000) {
              if (m[0].length === 0) { re.lastIndex++; continue; }
              state.findMatches.push(m.index); state.findLengths.push(m[0].length);
            }
            finishFindMatchState(reselect);
            renderHighlight();
            resolve(true);
          } else resolve(false);
        }
      }, 120);
    });
  }

  function finishFindMatchState(reselect) {
    if (reselect) {
      const cur = editor.selectionStart;
      const i = state.findMatches.findIndex((m) => m >= cur);
      state.findIndex = i === -1 ? 0 : i;
    }
    if (state.findIndex < 0 || state.findIndex >= state.findMatches.length) state.findIndex = state.findMatches.length ? 0 : -1;
    $("find-count").textContent = state.findMatches.length
      ? `${state.findIndex + 1} / ${state.findMatches.length}${state.findCapped ? "+" : ""}`
      : "0 / 0";
  }

  function selectMatch(index) {
    if (!state.findMatches.length) { $("find-count").textContent = "0 / 0"; return; }
    const n = state.findMatches.length;
    state.findIndex = ((index % n) + n) % n;
    const start = state.findMatches[state.findIndex];
    const len = state.findLengths[state.findIndex];
    editor.focus();
    editor.setSelectionRange(start, start + len);
    const docLine0 = editor.value.slice(0, start).split("\n").length - 1;
    const vrS = foldCtl ? foldCtl.viewRowOfDocLine(docLine0) : docLine0;
    editor.scrollTop = Math.max(0, (vrS - 3) * stateLineHeight());
    syncOverlayScroll();
    updateCursorStatus();
    renderHighlight();
    $("find-count").textContent = `${state.findIndex + 1} / ${n}${state.findCapped ? "+" : ""}`;
  }

  function openFindbar() {
    $("findbar").classList.add("open");
    $("btn-find").classList.add("toggle-on");
    if (state.mode === "edit") {
      const sel = editor.value.slice(editor.selectionStart, editor.selectionEnd);
      if (sel && !sel.includes("\n")) $("find-input").value = sel;
      $("find-input").focus(); $("find-input").select();
      computeFindMatches(true);
    } else if (state.mode === "big") {
      $("big-search-input").focus();
      toast("大文件请使用上方的大文件全文搜索框");
    }
  }

  function closeFindbar() { cancelFindWorker(true); $("findbar").classList.remove("open"); $("btn-find").classList.remove("toggle-on"); renderHighlight(); editor.focus(); }

  function toggleFindbar() {
    if ($("findbar").classList.contains("open")) closeFindbar();
    else openFindbar();
  }

  async function replaceCurrent() {
    const ok = await computeFindMatches(true);
    if (!ok) return;
    const q = $("find-input").value;
    if (!q || state.findIndex < 0 || !state.findMatches.length) return;
    const start = state.findMatches[state.findIndex];
    const len = state.findLengths[state.findIndex];
    editor.setSelectionRange(start, start + len);
    let rep = $("replace-input").value;
    if ($("find-regex").checked) {
      try { const re = new RegExp(q, $("find-case").checked ? "" : "i"); rep = editor.value.slice(start, start + len).replace(re, rep); } catch (_) {}
    }
    replaceSelection(rep, 0, 0);
    await computeFindMatches(false);
    if (state.findMatches.length) selectMatch(state.findIndex);
  }

  async function replaceAll() {
    const q = $("find-input").value;
    if (!q) return;
    const ok = await computeFindMatches(false);
    if (!ok) { toast("查找表达式错误或匹配超时，未执行替换", true); return; }
    const total = state.findMatches.length;
    if (!total) { toast("没有匹配内容"); return; }
    const rep = $("replace-input").value;
    const re = buildFindRegex();
    if (!re || re.error) { toast("查找表达式有误", true); return; }
    let text;
    try { text = editor.value.replace(re, () => ""); void text; } catch (_) {}
    if ($("find-regex").checked) {
      try { text = editor.value.replace(buildFindRegex(), rep); } catch (e) { toast("替换表达式错误", true); return; }
    } else {
      text = editor.value.replace(re, () => rep);
    }
    replaceWholeText(text, `已替换 ${total} 处`);
    computeFindMatches(false);
  }

  // ---------------- 内容语法自动识别 & 编码另存 ----------------
  function suggestLangFromContent(text) {
    if (typeof text !== "string") return null;
    const sample = text.slice(0, 16384);
    const t = sample.trim();
    if (!t) return null;
    // 1) JSON（仅对首尾明显为对象/数组且可成功解析的文本判定，精度极高）
    if ((t[0] === "{" && t.endsWith("}")) || (t[0] === "[" && t.endsWith("]"))) {
      if (text.length < 1000000) {
        try { const v = JSON.parse(text); if (v !== null && typeof v === "object") return { lang: "json", label: "JSON" }; } catch (_) {}
      }
    }
    // 2) XML / HTML（完整成对标签或 XML 声明）
    if (/^<\?xml\b/i.test(t) || /<([A-Za-z][\w:-]*)(?:\s[^>]*)?>[\s\S]*<\/\1>/.test(t)) {
      return { lang: "markup", label: "XML" };
    }
    // 3) Markdown（标题/列表/加粗/代码围栏/引用/表格综合评分，强特征阈值防误判普通散文）
    const lines = sample.split(/\r?\n/);
    let headings = 0, lists = 0, quotes = 0, fenceCnt = 0, tableLines = 0, boldOrCode = 0;
    for (const ln of lines) {
      if (/^#{1,6}\s+\S/.test(ln)) headings++;
      if (/^\s*(?:[-*+]|\d+\.)\s+\S/.test(ln) && !/^\s*(-\s*){3,}$/.test(ln)) lists++;
      if (/^>\s+\S/.test(ln)) quotes++;
      if (/^\s*```/.test(ln) || /^\s*~~~/.test(ln)) fenceCnt++;
      if (/^\s*\|.*\|\s*$/.test(ln)) tableLines++;
      const mBold = ln.match(/\*\*[^*\n]+\*\*/g); if (mBold) boldOrCode += mBold.length;
      const mCode = ln.match(/`[^`\n]+`/g); if (mCode) boldOrCode += mCode.length;
    }
    const mdScore = headings * 2 + Math.min(lists, 4) + Math.min(boldOrCode, 4) * 0.6 + (fenceCnt >= 2 ? 3 : 0) + Math.min(quotes, 3) * 0.6 + (tableLines >= 2 ? 3 : 0);
    if (mdScore >= 3.5 && (headings >= 1 || fenceCnt >= 2 || tableLines >= 2)) {
      return { lang: "markdown", label: "Markdown" };
    }

    // 4) SQL（严格的语句特征，避免把英文散文里的 select 误判为 SQL）
    const sqlHits = sample.match(/\b(SELECT[\s\S]{1,400}?\bFROM\b|INSERT\s+INTO\s+[\w"]+\s*\(|UPDATE\s+[\w".]+\s+SET\s+[\w"]+\s*=|DELETE\s+FROM\s+[\w"]+|CREATE\s+TABLE\s+[\w"(`]+|ALTER\s+TABLE\s+[\w"]+)/gi);
    if (sqlHits && sqlHits.length >= 1) return { lang: "sql", label: "SQL" };
    return null;
  }

  function applySuggestedLang(lang, label, notifyMsg) {
    state.lang = lang;
    state.langManual = true;
    $("lang-suggest-banner").classList.remove("open");
    applyLanguageUI();
    renderHighlight();
    renderPreview(false);
    parseOutline();
    snapshotActiveTab();
    if (notifyMsg) toast(notifyMsg || ("已按 " + label + " 语法着色"));
  }

  function maybeSuggestLanguageForContent() {
    if (state.mode !== "edit" || state.lang !== "plain" || state.langManual) return;
    const s = suggestLangFromContent(editor.value);
    if (!s || s.lang === state.lang) return;
    state.pendingSuggestedLang = s;
    $("lang-suggest-text").textContent = `检测到这份文本内容很像 ${s.label} 语法。可在「语法」下拉手动选择，或点击右侧按钮按 ${s.label} 高亮显示（仅改显示着色，文件后缀和内容完全不变）：`;
    $("lang-suggest-accept").textContent = `按 ${s.label} 显示`;
    $("lang-suggest-banner").classList.add("open");
  }

  async function saveWithEncoding(enc, label) {
    if (state.mode !== "edit") { toast("大文件请使用大文件栏的「另存为 UTF-8 / GBK」转码按钮"); return; }
    if (isSpecialViewOpen()) { closeSpecialViews(); }
    if (state.csv && state.csv.active) syncCsvToEditor();
    const suggested = state.path ? state.path.split(/[\\/]/).pop() : ("未命名" + defaultExtForLang(state.lang));
    const res = await api().save_as(suggested, editor.value, enc, state.newline);
    if (res && res.ok && res.file) {
      state.encoding = enc;
      state.path = res.file.path;
      setDirty(false);
      snapshotActiveTab();
      renderTabBar();
      syncAllTabsToBackend();
      updateStatus();
      toast(`已另存为 ${label} 编码：${res.file.path}`);
    } else if (res && res.error && !res.canceled) {
      toast("编码另存失败：" + res.error, true);
    }
  }

  // ---------------- CSV 表格视图 & JSON 树形折叠视图 ----------------
  function isSpecialViewOpen() {
    return !!(state.csv && state.csv.active) || !!(state.jtree && state.jtree.active) || !!state.diffViewOpen;
  }

  function showSpecialPane(paneId) {
    $("normal-panes").style.display = "none";
    $("big-pane").style.display = "none";
    $("csv-pane").style.display = paneId === "csv-pane" ? "flex" : "none";
    $("json-tree-pane").style.display = paneId === "json-tree-pane" ? "flex" : "none";
    $("diff-pane").style.display = paneId === "diff-pane" ? "flex" : "none";
    state.diffViewOpen = paneId === "diff-pane";
    $("btn-diff-toggle").style.display = "none";
    $("btn-split-tabs").style.display = "none";
    $("md-format-group").style.display = "none";
    $("code-tool-group").style.display = "none";
    $("toolbar2").style.display = "none";
    $("view-tools-sep").style.display = "none";
    $("view-seg-wrap").style.display = "none";
    $("btn-outline").style.display = "none";
    if ($("btn-split-tabs")) $("btn-split-tabs").style.display = "none";
    if ($("btn-diff-toggle")) { $("btn-diff-toggle").style.display = "none"; $("btn-diff-toggle").classList.remove("toggle-on"); }
    if ($("diff-pane")) { $("diff-pane").style.display = "none"; state.diffViewOpen = false; }
    $("btn-outline").classList.remove("toggle-on");
    $("btn-export").style.display = "none";
    $("inv-legend-bar").style.display = "none";
    $("btn-csv-toggle").classList.toggle("primary", paneId === "csv-pane");
    $("btn-json-tree").classList.toggle("primary", paneId === "json-tree-pane");
  }

  function closeSpecialViews() {
    if (state.csv) state.csv.active = false;
    if (state.jtree) state.jtree.active = false;
    state.csv = null;
    state.jtree = null;
    $("csv-pane").style.display = "none";
    $("json-tree-pane").style.display = "none";
    $("diff-pane").style.display = "none";
    state.diffViewOpen = false;
    $("btn-diff-toggle").classList.remove("toggle-on");
    $("normal-panes").style.display = state.mode === "edit" ? "flex" : "none";
    $("md-format-group").style.display = "";
    $("view-tools-sep").style.display = "";
    $("btn-csv-toggle").classList.remove("primary");
    $("btn-json-tree").classList.remove("primary");
    if (state.mode === "edit") applyLanguageUI();
  }

  // RFC-4180 分隔文本解析（支持引号包裹逗号/换行/双引号转义）
  function detectDelim(text) {
    const sample = text.slice(0, 16384);
    const lines = sample.split(/\r?\n/).slice(0, 20).filter((l) => l.trim().length > 0);
    const candidates = [",", "\t", ";", "|"];
    let best = ",", bestScore = -1;
    for (const c of candidates) {
      let score = 0;
      for (const line of lines) {
        let inQ = false, cnt = 0;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"') inQ = !inQ;
          else if (ch === c && !inQ) cnt++;
        }
        if (cnt > 0) score += cnt;
      }
      if (score > bestScore) { bestScore = score; best = c; }
    }
    return bestScore > 0 ? best : ",";
  }

  function parseDelimited(text, delim) {
    const rows = [];
    let row = [], field = "", inQ = false;
    const maxRows = 200000;
    let truncated = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQ) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQ = false;
        } else field += ch;
      } else if (ch === '"' && field.length === 0) {
        inQ = true;
      } else if (ch === delim) {
        row.push(field); field = "";
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(field); field = "";
        rows.push(row); row = [];
        if (rows.length >= maxRows) { truncated = true; break; }
      } else {
        field += ch;
      }
    }
    if (!truncated && (field.length > 0 || row.length > 0)) {
      row.push(field); rows.push(row);
    }
    let maxCols = 1;
    for (const r of rows) if (r.length > maxCols) maxCols = r.length;
    maxCols = Math.min(maxCols, 200);
    for (const r of rows) { if (r.length > maxCols) r.length = maxCols; while (r.length < maxCols) r.push(""); }
    return { rows, maxCols, truncated };
  }

  function serializeCsv(rows, delim) {
    const esc = (v) => {
      const s = v == null ? "" : String(v);
      return (s.includes(delim) || s.includes('"') || s.includes("\n") || s.includes("\r")) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return rows.map((r) => r.map(esc).join(delim)).join("\n");
  }

  function parseIntoCsvState(forcedDelim) {
    const raw = (state.csv && state.csv.rawSource != null) ? state.csv.rawSource : editor.value;
    const delim = forcedDelim || (state.ext === ".tsv" ? "\t" : detectDelim(raw));
    const parsed = parseDelimited(raw, delim);
    state.csv = {
      active: true, rawSource: raw, delim, rows: parsed.rows, maxCols: parsed.maxCols,
      truncated: parsed.truncated, page: 0, pageSize: 300, filter: "", selectedRow: -1, filterTimer: null,
    };
    $("csv-delim").value = delim;
    $("csv-filter").value = "";
  }

  function syncCsvToEditor() {
    if (!state.csv || !state.csv.rows) return;
    editor.value = serializeCsv(state.csv.rows, state.csv.delim);
  }

  function openCsvTable(silent) {
    if (state.mode !== "edit") { toast("请先打开文本文件再切换 CSV 表格视图"); return; }
    if (state.csv && state.csv.active) {
      if (silent) return;
      syncCsvToEditor();
      closeSpecialViews();
      editor.focus();
      return;
    }
    // 若从 JSON 树切来，保留编辑器现有文本即可（未点写回时源码不变）
    if (state.jtree) { state.jtree = null; $("json-tree-pane").style.display = "none"; }
    parseIntoCsvState(state.ext === ".tsv" ? "\t" : null);
    showSpecialPane("csv-pane");
    $("mode-hint").textContent = "CSV 表格";
    renderCsvTable();
    if (!silent) toast(`CSV 表格 · ${state.csv.rows.length.toLocaleString()} 行 × ${state.csv.maxCols} 列`);
  }

  function renderCsvTable() {
    if (!state.csv) return;
    const st = state.csv;
    const q = (st.filter || "").trim().toLowerCase();
    const filtered = [];
    for (let i = 0; i < st.rows.length; i++) {
      if (!q || st.rows[i].some((c) => String(c).toLowerCase().includes(q))) filtered.push(i);
    }
    const totalFiltered = filtered.length;
    const pages = Math.max(1, Math.ceil(totalFiltered / st.pageSize));
    if (st.page >= pages) st.page = pages - 1;
    if (st.page < 0) st.page = 0;
    const start = st.page * st.pageSize;
    const slice = filtered.slice(start, start + st.pageSize);
    const cols = Math.max(1, st.maxCols);

    let headHtml = '<thead><tr><th class="row-num">行号</th>';
    for (let c = 0; c < cols; c++) {
      const sample = st.rows[0] ? String(st.rows[0][c] == null ? "" : st.rows[0][c]) : "";
      headHtml += `<th><span class="col-name">第 ${c + 1} 列</span><span class="col-h" title="${attr(sample)}">${escapeHtml(sample.slice(0, 24) || "—")}</span></th>`;
    }
    headHtml += "</tr></thead>";

    let bodyHtml = "<tbody>";
    for (const ri of slice) {
      const r = st.rows[ri];
      bodyHtml += `<tr data-ri="${ri}" class="${ri === st.selectedRow ? "sel-row" : ""}"><td class="row-num">${ri + 1}</td>`;
      for (let c = 0; c < cols; c++) {
        const val = r[c] == null ? "" : String(r[c]);
        if (val.includes("\n")) {
          bodyHtml += `<td class="td-ta"><textarea class="csv-input csv-ta" spellcheck="false" rows="1" data-ri="${ri}" data-ci="${c}" title="含换行单元格，可拖拽右下角调整高度编辑">${escapeHtml(val)}</textarea></td>`;
        } else {
          bodyHtml += `<td><input class="csv-input" spellcheck="false" data-ri="${ri}" data-ci="${c}" value="${attr(val)}" title="${attr(val.slice(0, 300))}"></td>`;
        }
      }
      bodyHtml += "</tr>";
    }
    bodyHtml += "</tbody>";

    const tbl = $("csv-table");
    tbl.innerHTML = headHtml + bodyHtml;
    $("csv-empty").style.display = totalFiltered === 0 ? "block" : "none";
    $("csv-meta").textContent = `${st.rows.length.toLocaleString()} 行 × ${cols} 列` +
      (q ? `（筛选后 ${totalFiltered.toLocaleString()} 行）` : "") + (st.truncated ? "（超出 20 万行部分未载入表格）" : "");
    $("csv-page-info").textContent = `${st.page + 1} / ${pages}`;
  }

  // JSON 树形视图：懒加载子节点，每层分页渲染，支持按路径精准展开定位
  function formatJsonPath(segs) {
    let out = "$";
    for (const s of segs) {
      if (typeof s === "number") out += "[" + s + "]";
      else if (/^[\w$\u4e00-\u9fa5][\w$\u4e00-\u9fa5]*$/.test(s)) out += "." + s;
      else out += "[" + JSON.stringify(s) + "]";
    }
    return out;
  }

  function jtPreviewVal(v) {
    if (v === null) return { cls: "jt-null", text: "null" };
    const t = typeof v;
    if (t === "string") return { cls: "jt-str", text: '"' + v + '"' };
    if (t === "number" || t === "boolean") return { cls: "jt-num", text: String(v) };
    return { cls: "jt-null", text: String(v) };
  }

  function jtSummary(v) {
    if (Array.isArray(v)) return `Array [ ${v.length.toLocaleString()} 项 ]`;
    if (v !== null && typeof v === "object") return `{ ${Object.keys(v).length.toLocaleString()} 个键 }`;
    return "";
  }

  async function openJsonTree() {
    if (state.mode !== "edit") { toast("大文件模式不支持 JSON 树视图，请使用大文件搜索/跳行"); return; }
    if (state.jtree && state.jtree.active) { closeSpecialViews(); editor.focus(); return; }
    if (state.csv && state.csv.active) syncCsvToEditor();
    const rawText = editor.value;
    let data;
    try { data = JSON.parse(rawText); }
    catch (e) {
      // 调后端精确行列报错定位
      try {
        const r = await api().tool_json("validate", rawText);
        if (r && !r.ok && r.line) {
          const lines = editor.value.split("\n");
          let pos = 0;
          for (let i = 0; i < Math.min(r.line - 1, lines.length); i++) pos += lines[i].length + 1;
          pos += Math.max(0, (r.col || 1) - 1);
          closeSpecialViews();
          editor.focus();
          editor.setSelectionRange(pos, pos);
          toast(`JSON 语法错误：${r.error || e.message} · 第 ${r.line} 行`, true);
          return;
        }
      } catch (_) {}
      toast("无法解析 JSON 树：" + e.message + "", true);
      return;
    }
    state.csv = null;
    $("csv-pane").style.display = "none";
    state.jtree = { data, active: true, currentPath: [], filterTimer: null };
    $("jt-filter").value = "";
    showSpecialPane("json-tree-pane");
    $("mode-hint").textContent = "JSON 树";
    renderJtTree(parseInt($("jt-depth").value, 10) || 2, null);
  }

  function isPrefixPath(prefix, target) {
    if (!target || prefix.length > target.length) return false;
    for (let i = 0; i < prefix.length; i++) if (prefix[i] !== target[i]) return false;
    return true;
  }

  function renderJtTree(maxDepth, revealPath) {
    if (!state.jtree) return;
    const body = $("jt-body");
    body.innerHTML = "";
    $("jt-info").textContent = "";
    const d = state.jtree.data;
    if (d !== null && typeof d === "object") {
      const keys = Array.isArray(d) ? Object.keys(d) : Object.keys(d);
      if (!keys.length) {
        const emptyEl = document.createElement("div");
        emptyEl.className = "ol-empty";
        emptyEl.textContent = Array.isArray(d) ? "[ ]（空数组）" : "{ }（空对象）";
        body.appendChild(emptyEl);
      } else {
        renderJtChildrenSlice(body, d, [], 0, maxDepth, revealPath || null, 0);
      }
    } else {
      buildJtNode(body, "", d, [], 0, maxDepth, null, true);
    }
    if (revealPath && revealPath.length > 0) {
      const sel = body.querySelector(".jt-row.jt-sel");
      if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: "center" });
      markJtBreadcrumb(revealPath);
      state.jtree.currentPath = revealPath.slice();
    } else {
      markJtBreadcrumb([]);
      state.jtree.currentPath = [];
    }
  }

  function markJtBreadcrumb(segs) {
    $("jt-breadcrumb").textContent = formatJsonPath(segs);
  }

  function jtCollapsedPreview(val) {
    try {
      if (Array.isArray(val)) {
        const items = val.slice(0, 4).map((x) => (x !== null && typeof x === "object") ? (Array.isArray(x) ? "[…]" : "{…}") : JSON.stringify(x));
        return "[" + items.join(", ") + (val.length > 4 ? ", …" : "") + "]";
      }
      const ks = Object.keys(val).slice(0, 4);
      const parts = ks.map((k) => {
        const v = val[k];
        const vs = (v !== null && typeof v === "object") ? (Array.isArray(v) ? "[…]" : "{…}") : JSON.stringify(v);
        return JSON.stringify(k) + ": " + String(vs).slice(0, 16);
      });
      return "{" + parts.join(", ") + (Object.keys(val).length > 4 ? ", …" : "") + "}";
    } catch (_) { return jtSummary(val); }
  }

  function buildJtNode(parentEl, keyLabel, val, segs, depth, maxDepth, revealPath, isRoot) {
    const holder = document.createElement("div");
    const isContainer = val !== null && typeof val === "object";
    const shouldExpand = isContainer && (revealPath ? isPrefixPath(segs, revealPath) && (segs.length < revealPath.length || isRoot) : depth < maxDepth);
    const row = document.createElement("div");
    row.className = "jt-row" + (revealPath && revealPath.length > 0 && segs.length === revealPath.length && isPrefixPath(segs, revealPath) ? " jt-sel" : "");
    const arrow = document.createElement("span");
    arrow.className = "jt-arrow";
    arrow.textContent = isContainer ? (shouldExpand ? "▾" : "▸") : "·";
    row.appendChild(arrow);

    const keySpan = document.createElement("span");
    keySpan.className = "jt-key";
    if (isRoot || keyLabel === "") keySpan.style.display = "none";
    else keySpan.textContent = keyLabel + ": ";
    row.appendChild(keySpan);

    let valSpan = null, prevSpan = null;
    if (isContainer) {
      valSpan = document.createElement("span");
      valSpan.className = "jt-summary";
      valSpan.textContent = jtSummary(val);
      row.appendChild(valSpan);
      prevSpan = document.createElement("span");
      prevSpan.className = "jt-inline-prev";
      prevSpan.textContent = jtCollapsedPreview(val).slice(0, 56);
      prevSpan.style.display = shouldExpand ? "none" : "";
      row.appendChild(prevSpan);
    } else {
      const pv = jtPreviewVal(val);
      valSpan = document.createElement("span");
      valSpan.className = pv.cls;
      const fullText = pv.text;
      valSpan.textContent = fullText.length > 180 ? fullText.slice(0, 180) + '"…' : fullText;
      row.appendChild(valSpan);
      if (val === null || typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
        valSpan.style.cursor = "text";
        valSpan.title = "双击可编辑此值";
        valSpan.addEventListener("dblclick", (ev) => {
          ev.stopPropagation();
          startJtValueEdit(holder, row, valSpan, keySpan, val, (newVal) => {
            const parentObj = getJtAtPath(state.jtree.data, segs.slice(0, -1));
            const lastKey = segs[segs.length - 1];
            if (parentObj != null) parentObj[lastKey] = newVal;
            const p2 = jtPreviewVal(newVal);
            valSpan.className = p2.cls;
            valSpan.textContent = p2.text.length > 180 ? p2.text.slice(0, 180) + '"…' : p2.text;
            editor.value = JSON.stringify(state.jtree.data, null, 2);
            setDirty(true);
            scheduleHighlight();
            snapshotActiveTab();
            $("jt-info").textContent = "已修改并自动同步到源码（可直接 Ctrl+S 保存）";
          });
        });
      }
    }

    row.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (ev.target.classList && ev.target.classList.contains("jt-val-input")) return;
      if (ev.detail >= 2 && !isContainer) return;
      document.querySelectorAll("#jt-body .jt-row.jt-sel").forEach((r) => r.classList.remove("jt-sel"));
      row.classList.add("jt-sel");
      state.jtree.currentPath = segs.slice();
      markJtBreadcrumb(segs);
      if (isContainer) toggleChildren();
    });

    const childrenDiv = document.createElement("div");
    childrenDiv.className = "jt-children";
    let loaded = false;
    if (!shouldExpand) childrenDiv.style.display = "none";
    holder.appendChild(row);
    holder.appendChild(childrenDiv);
    parentEl.appendChild(holder);

    const renderChildren = (revealTarget) => {
      if (loaded) return;
      loaded = true;
      childrenDiv.dataset.loaded = "1";
      renderJtChildrenSlice(childrenDiv, val, segs, depth + 1, maxDepth, revealTarget, 0);
    };
    if (shouldExpand) renderChildren(revealPath && isPrefixPath(segs, revealPath) && segs.length < revealPath.length ? revealPath : null);

    function toggleChildren(force) {
      if (!isContainer) return;
      const open = force !== undefined ? force : (childrenDiv.style.display === "none");
      if (open) {
        renderChildren(revealPath && isPrefixPath(segs, revealPath) && segs.length < revealPath.length ? revealPath : null);
        childrenDiv.style.display = "";
        arrow.textContent = "▾";
        if (prevSpan) prevSpan.style.display = "none";
      } else {
        childrenDiv.style.display = "none";
        arrow.textContent = "▸";
        if (prevSpan) prevSpan.style.display = "";
      }
    }
    row._toggleJt = toggleChildren;
  }

  function getJtAtPath(root, segs) {
    let cur = root;
    for (const s of segs) { if (cur == null || typeof cur !== "object") return null; cur = cur[s]; }
    return cur;
  }

  function renderJtChildrenSlice(containerEl, objVal, parentSegs, depth, maxDepth, revealTarget, startIdx) {
    const isArr = Array.isArray(objVal);
    const keys = isArr ? Object.keys(objVal).map(Number) : Object.keys(objVal);
    const PAGE = 300;
    // 若目标子项不在当前分页内，把分页窗口直接覆盖到目标索引，确保按路径展开不丢失
    let targetIdx = -1;
    if (revealTarget && revealTarget.length > parentSegs.length) {
      targetIdx = keys.indexOf(revealTarget[parentSegs.length]);
    }
    const endIdx = Math.min(keys.length, Math.max(startIdx + PAGE, targetIdx >= startIdx ? targetIdx + 1 : startIdx + PAGE));

    for (let i = startIdx; i < endIdx; i++) {
      const k = keys[i];
      const childSegs = parentSegs.concat([k]);
      const inReveal = revealTarget && isPrefixPath(childSegs, revealTarget);
      buildJtNode(containerEl, isArr ? "[" + k + "]" : k, objVal[k], childSegs, depth, maxDepth, inReveal ? revealTarget : null, false);
    }
    if (endIdx < keys.length) {
      const moreBtn = document.createElement("button");
      moreBtn.className = "jt-more-btn";
      moreBtn.textContent = `显示更多（已显示 ${endIdx.toLocaleString()} / 共 ${keys.length.toLocaleString()} 项，点击再加载下一批）`;
      moreBtn.addEventListener("click", () => {
        moreBtn.remove();
        renderJtChildrenSlice(containerEl, objVal, parentSegs, depth, maxDepth, revealTarget, endIdx);
      });
      containerEl.appendChild(moreBtn);
    }
  }

  function startJtValueEdit(holder, row, valSpan, keySpan, oldVal, onCommit) {
    if (row.querySelector(".jt-val-input")) return;
    const input = document.createElement("input");
    input.className = "jt-val-input";
    input.value = typeof oldVal === "string" ? oldVal : JSON.stringify(oldVal);
    valSpan.style.display = "none";
    keySpan.insertAdjacentElement("afterend", input);
    input.focus();
    input.select();
    let done = false;
    const commit = (save) => {
      if (done) return;
      done = true;
      const txt = input.value;
      input.remove();
      valSpan.style.display = "";
      if (save) {
        let nv = txt;
        if (typeof oldVal === "number") { const num = Number(txt); if (txt.trim() !== "" && !Number.isNaN(num)) nv = num; }
        else if (typeof oldVal === "boolean") { if (txt === "true" || txt === "false") nv = txt === "true"; }
        else if (oldVal === null) { if (txt === "null") nv = null; }
        onCommit(nv);
      }
    };
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); commit(true); }
      else if (ev.key === "Escape") { ev.preventDefault(); commit(false); }
    });
    input.addEventListener("blur", () => commit(true));
  }

  function renderJtFilterResults(q) {
    if (!state.jtree) return;
    const body = $("jt-body");
    body.innerHTML = "";
    const lower = q.toLowerCase();
    const matches = [];
    let visited = 0;
    const MAX_VISIT = 80000, MAX_HIT = 500;

    const walk = (obj, segs, keyLabel) => {
      if (matches.length >= MAX_HIT || visited > MAX_VISIT) return;
      visited++;
      const isContainer = obj !== null && typeof obj === "object";
      const keyHit = segs.length > 0 && String(segs[segs.length - 1]).toLowerCase().includes(lower);
      let valHit = false;
      if (!isContainer && obj !== undefined) {
        if (String(obj).toLowerCase().includes(lower)) valHit = true;
      }
      if (keyHit || valHit) matches.push({ obj, segs, keyLabel });
      if (isContainer && matches.length < MAX_HIT) {
        if (Array.isArray(obj)) {
          for (let i = 0; i < obj.length; i++) { walk(obj[i], segs.concat([i]), "[" + i + "]"); if (matches.length >= MAX_HIT) break; }
        } else {
          for (const k of Object.keys(obj)) { walk(obj[k], segs.concat([k]), k); if (matches.length >= MAX_HIT) break; }
        }
      }
    };
    walk(state.jtree.data, [], "根节点");

    const info = document.createElement("div");
    info.className = "ol-empty";
    info.style.padding = "4px 8px 12px";
    info.textContent = `筛选「${q}」：匹配 ${matches.length} 项${matches.length >= MAX_HIT ? "（已达显示上限 500）" : ""}${visited >= MAX_VISIT ? "（大对象已部分扫描）" : ""}。点击任意结果展开定位到树中位置。`;
    body.appendChild(info);

    matches.forEach((m) => {
      const row = document.createElement("div");
      row.className = "jt-row";
      row.style.marginLeft = "4px";
      const pathSpan = document.createElement("span");
      pathSpan.className = "jt-key";
      pathSpan.textContent = formatJsonPath(m.segs);
      row.appendChild(pathSpan);
      const valSpan = document.createElement("span");
      valSpan.className = "jt-summary";
      const pv = m.obj !== null && typeof m.obj === "object" ? jtSummary(m.obj) : jtPreviewVal(m.obj).text.slice(0, 80);
      valSpan.textContent = " = " + pv;
      row.appendChild(valSpan);
      row.addEventListener("click", () => {
        const target = m.segs.slice();
        $("jt-filter").value = "";
        renderJtTree(0, target);
      });
      body.appendChild(row);
    });
    $("jt-info").textContent = `筛选命中 ${matches.length} 项`;
  }

  // ---------------- 预览点击（外链确认/锚点/相对链接/远程图/任务勾选） ----------------
  function findTaskOffsets(text) {
    const offsets = [];
    const lines = text.split("\n");
    let inFence = false, fenceCh = "", pos = 0;
    for (const line of lines) {
      if (isFenceLine(line)) {
        const ch = line.trim()[0];
        if (!inFence) { inFence = true; fenceCh = ch; }
        else if (ch === fenceCh) inFence = false;
      } else if (!inFence) {
        const m = /^\s*(?:[-*+]|\d+\.)\s+\[([ xX])\]\s+/.exec(line);
        if (m) offsets.push(pos + m[0].lastIndexOf("[") + 1);
      }
      pos += line.length + 1;
    }
    return offsets;
  }

  preview.addEventListener("click", async (ev) => {
    const rbtn = ev.target.closest("button.remote-img-ph");
    if (rbtn) {
      const url = rbtn.getAttribute("data-url") || "";
      if (!/^https?:\/\//i.test(url)) return;
      let host = url;
      try { host = new URL(url).hostname; } catch (_) {}
      const act = await showModal({
        title: "远程图片已拦截（隐私保护）",
        bodyHtml: `<p>为防止泄露你的 IP 与触发追踪像素，Onyx 编辑器内<strong>不会加载任何远程图片</strong>（含 CSS 背景图）。</p><div class="url-box">${escapeHtml(url)}</div><p style="font-size:12.5px;color:var(--text-dim)">来源主机：${escapeHtml(host)}。可复制链接自行核对，或在确认后交由系统默认浏览器打开（会由浏览器访问该网站）。</p>`,
        buttons: [
          { label: "复制链接", value: "copy", kind: "primary" },
          { label: "浏览器打开", value: "open", kind: "bordered" },
          { label: "取消", value: "cancel", kind: "bordered" },
        ],
      });
      if (act === "copy") {
        const ok = await copyText(url);
        toast(ok ? "图片链接已复制到剪贴板" : "复制失败，请手动复制", !ok);
      } else if (act === "open") {
        const r = await api().open_external(url);
        if (r && r.ok === false) toast(r.error || "已阻止打开该链接", true);
      }
      return;
    }
    if (ev.target && ev.target.tagName === "INPUT" && ev.target.type === "checkbox") {
      const boxes = Array.from(preview.querySelectorAll('li input[type="checkbox"]'));
      const idx = boxes.indexOf(ev.target);
      const offsets = findTaskOffsets(editor.value);
      if (idx >= 0 && idx < offsets.length) {
        const off = offsets[idx];
        const next = (editor.value[off] || " ") === " " ? "x" : " ";
        ev.preventDefault();
        editor.setSelectionRange(off, off + 1);
        replaceSelection(next, 0, 0);
      }
      return;
    }
    const a = ev.target.closest("a");
    if (!a) return;
    ev.preventDefault();
    const href = a.getAttribute("href") || "";
    if (!href) return;
    if (href.startsWith("#")) {
      const id = decodeURIComponent(href.slice(1));
      const t = document.getElementById(id) || document.getElementsByName(id)[0];
      if (t && typeof t.scrollIntoView === "function") t.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (/^https?:\/\//i.test(href)) {
      let host = href;
      try { host = new URL(href).hostname; } catch (_) {}
      const c = await showModal({
        title: "打开外部链接确认",
        bodyHtml: `<p>即将在<strong>系统默认浏览器</strong>中打开以下网址：</p><div class="url-box">${escapeHtml(href)}</div><p style="font-size:12.5px;color:var(--text-dim)">目标域名：${escapeHtml(host)}。编辑器自身不联网，仅调用外部浏览器。</p>`,
        buttons: [
          { label: "打开网页", value: "open", kind: "primary" },
          { label: "复制链接", value: "copy", kind: "bordered" },
          { label: "取消", value: "cancel", kind: "bordered" },
        ],
      });
      if (c === "open") {
        const r = await api().open_external(href);
        if (r && r.ok === false) toast(r.error || "已阻止", true);
      } else if (c === "copy") {
        const ok = await copyText(href);
        toast(ok ? "链接已复制" : "复制失败", !ok);
      }
      return;
    }
    if (/^mailto:/i.test(href)) { toast((await copyText(href.replace(/^mailto:/i, ""))) ? "邮箱地址已复制" : "复制失败"); return; }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) { toast("已阻止未知协议链接", true); return; }
    if (!(await ensureSavedOrDiscard("跳转到其它文档"))) return;
    handleOpenResult(await api().open_relative_link(href, state.path || null));
  });

  // ---------------- 主题/字号/换行/设置 ----------------
  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute("data-theme", theme);
    $("btn-theme").textContent = theme === "dark" ? "浅色" : "深色";
    $("set-theme").value = theme;
    try { localStorage.setItem("mojian.theme", theme); } catch (_) {}
    savePrefDebounced("theme", theme);
  }

  function applyFontSize(px) {
    const n = Math.min(24, Math.max(12, parseInt(px, 10) || 14));
    state.fontSize = n;
    const lh = Math.round(n * 1.72) + "px";
    editor.style.fontSize = n + "px"; editor.style.lineHeight = lh;
    hlLayer.style.fontSize = n + "px"; hlLayer.style.lineHeight = lh;
    hlCode.style.fontSize = n + "px"; hlCode.style.lineHeight = lh;
    gutter.style.fontSize = (n - 1.5) + "px"; gutter.style.lineHeight = lh;
    $("set-fontsize").value = n;
    try { localStorage.setItem("mojian.fontSize", String(n)); } catch (_) {}
    savePrefDebounced("fontSize", n);
    renderHighlight();
  }

  function applyWrap(w) {
    state.wrap = !!w;
    editor.classList.toggle("wrap", state.wrap);
    codeStage.classList.toggle("wrap", state.wrap);
    editor.setAttribute("wrap", state.wrap ? "soft" : "off");
    $("set-wrap").checked = state.wrap;
    try { localStorage.setItem("mojian.wrap", state.wrap ? "1" : "0"); } catch (_) {}
    savePrefDebounced("wrap", state.wrap);
    renderHighlight();
  }

  async function refreshAssoc() {
    const st = await api().assoc_status();
    $("ctx-status").textContent = st.context_menu ? "已开启（右键 .md/.txt/.json/.py/.log 等可见）" : "未开启（不影响双击关联）";
    $("btn-ctx-toggle").textContent = st.context_menu ? "关闭" : "开启";
    $("def-status").textContent = st.default_md ? "已开启（双击 .md 直接用 Onyx 打开）" : "未开启（保持系统默认程序）";
    $("btn-def-toggle").textContent = st.default_md ? "关闭" : "开启";
  }

  // ---------------- 下拉菜单 ----------------
  function closeAllDropdowns() {
    document.querySelectorAll(".dropdown.open").forEach((d) => d.classList.remove("open"));
    closeFormatFlyout();
  }

  async function toggleRecentDropdown() {
    const dd = $("recent-dd");
    const wasOpen = dd.classList.contains("open");
    closeAllDropdowns();
    if (wasOpen) return;
    const items = await api().get_recent();
    dd.innerHTML = "";
    const head = document.createElement("div");
    head.className = "dd-head";
    const t = document.createElement("span"); t.textContent = "最近打开";
    const clr = document.createElement("button"); clr.className = "btn"; clr.style.height = "22px"; clr.textContent = "清空";
    clr.addEventListener("click", async (e) => { e.stopPropagation(); await api().clear_recent(); dd.classList.remove("open"); });
    head.appendChild(t); head.appendChild(clr); dd.appendChild(head);
    if (!items || !items.length) {
      const em = document.createElement("div"); em.className = "dd-empty"; em.textContent = "暂无最近打开的文件";
      dd.appendChild(em);
    } else {
      items.forEach((p) => {
        const b = document.createElement("button");
        b.className = "dd-item"; b.textContent = p; b.title = p;
        b.addEventListener("click", () => { dd.classList.remove("open"); openPath(p); });
        dd.appendChild(b);
      });
    }
    dd.classList.add("open");
  }

  // ---------------- 绑定事件 ----------------
  function bindEvents() {
    editor.addEventListener("input", afterEdit);
    editor.addEventListener("scroll", syncOverlayScroll);
    ["click", "keyup", "mouseup", "select", "focus"].forEach((ev) => editor.addEventListener(ev, updateCursorStatus));

    $("btn-new").addEventListener("click", newFile);
    $("btn-open").addEventListener("click", openDialog);
    $("btn-save").addEventListener("click", () => saveFile(false));
    $("btn-saveas").addEventListener("click", () => saveFile(true));
    $("btn-export").addEventListener("click", exportHtml);

    document.querySelectorAll("[data-cmd]").forEach((b) => b.addEventListener("click", () => execCmd(b.dataset.cmd)));
    document.querySelectorAll(".seg button[data-view]").forEach((b) => b.addEventListener("click", () => setMdView(b.dataset.view)));

    document.querySelectorAll("[data-dd]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const target = $(btn.getAttribute("data-dd"));
        if (btn.getAttribute("data-dd") === "recent-dd") { toggleRecentDropdown(); return; }
        const isOpen = target.classList.contains("open");
        closeAllDropdowns();
        if (!isOpen) {
          target.classList.add("open");
          if (btn.getAttribute("data-dd") === "enc-dd") updateEncNote();
        }
      });
    });
            document.querySelectorAll("[data-tact]").forEach((b) => b.addEventListener("click", () => { closeAllDropdowns(); runTool("text", b.dataset.tact); }));
    document.querySelectorAll("[data-lact]").forEach((b) => b.addEventListener("click", () => { closeAllDropdowns(); runLineAction(b.dataset.lact); }));
    document.querySelectorAll("[data-saveenc]").forEach((b) => b.addEventListener("click", () => { closeAllDropdowns(); saveWithEncoding(b.dataset.saveenc, b.textContent.replace(/^另存为\s*/, "").split("（")[0]); }));
    document.addEventListener("click", (ev) => { if (!ev.target.closest(".dropdown") && !ev.target.closest(".fmt-flyout")) closeAllDropdowns(); });
    buildFormatMenu();
    syncInvMenuChecks();

    $("lang-select").addEventListener("change", (e) => {
      if (state.mode !== "edit") return;
      if (isSpecialViewOpen()) closeSpecialViews();
      state.lang = e.target.value;
      state.langManual = true;
      $("lang-suggest-banner").classList.remove("open");
      applyLanguageUI();
      renderHighlight();
      renderPreview(false);
      parseOutline();
      snapshotActiveTab();
    });

    $("btn-tab-add").addEventListener("click", () => createUntitledTab(true));
    $("btn-detect-lang").addEventListener("click", async () => {
      if (state.mode !== "edit") { toast("大文件模式为只读查看，请在左侧「语法」下拉手动选择"); return; }
      if (isSpecialViewOpen()) closeSpecialViews();
      // 手动点击「识别」：不限文件后缀，任何文本文件都分析内容语法，并弹确认框由用户决定是否切换
      const s = suggestLangFromContent(editor.value);
      if (!s) {
        toast("未识别到明显的 Markdown / JSON / XML / SQL 特征，可在左侧下拉手动指定语法");
        return;
      }
      if (s.lang === state.lang) {
        toast(`识别结果：当前文本即为 ${s.label} 语法，与当前显示语法一致，无需切换`);
        return;
      }
      const curLabel = (LANG_SELECT_OPTIONS.find((x) => x[0] === state.lang) || [null, state.lang])[1];
      const choice = await showModal({
        title: "内容语法识别结果",
        bodyHtml: `<p>检测到当前文本内容应为 <strong style="color:var(--accent);font-size:15px">${s.label}</strong> 语法。</p>` +
          `<p>当前显示语法：${escapeHtml(curLabel)}<br>是否切换为 <strong>${s.label}</strong> 高亮显示？</p>` +
          `<p style="color:var(--text-dim);font-size:12px">仅切换编辑器里的语法着色显示，不会修改文件后缀，也不会改动文件内容。</p>`,
        buttons: [
          { label: "切换为 " + s.label, value: "switch", kind: "primary" },
          { label: "保持当前", value: "keep", kind: "bordered" },
        ],
      });
      if (choice === "switch") {
        applySuggestedLang(s.lang, s.label, `已按 ${s.label} 语法高亮显示（文件后缀与内容未修改）`);
      } else {
        toast("已保持当前显示语法不变");
      }
    });
    $("lang-suggest-accept").addEventListener("click", () => {
      const s = state.pendingSuggestedLang;
      if (s) applySuggestedLang(s.lang, s.label, `已按 ${s.label} 高亮显示（文件后缀仍为 .txt / 原后缀，内容未改动）`);
      else $("lang-suggest-banner").classList.remove("open");
    });
    $("lang-suggest-ignore").addEventListener("click", () => {
      state.pendingSuggestedLang = null;
      $("lang-suggest-banner").classList.remove("open");
    });
    $("ctx-comment").addEventListener("click", toggleLineComment);
    $("ctx-indent-inc").addEventListener("click", () => handleTab({ preventDefault() {} }, false));
    $("ctx-indent-dec").addEventListener("click", () => handleTab({ preventDefault() {} }, true));

    $("btn-theme").addEventListener("click", () => applyTheme(state.theme === "dark" ? "light" : "dark"));
    $("btn-outline").addEventListener("click", () => {
      state.outlineManualHidden = !$("outline-pane").classList.contains("hidden");
      syncOutlineUI();
      snapshotActiveTabQuiet();
    });
    $("btn-outline-collapse").addEventListener("click", () => {
      state.outlineManualHidden = true;
      syncOutlineUI();
      snapshotActiveTabQuiet();
    });
    $("btn-find").addEventListener("click", toggleFindbar);
    document.querySelectorAll("[data-inv-opt]").forEach((b) => {
      b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const k = b.getAttribute("data-inv-opt");
        setInvOption(k, !invOpts()[k]);
      });
    });
    const invAllBtn = document.querySelector("[data-inv-all]");
    if (invAllBtn) invAllBtn.addEventListener("click", (ev) => { ev.stopPropagation(); toggleInvisibleMode(); });

    // 状态栏编码与换行切换（实现 GBK 与 UTF-8 互转另存）
    const encOrder = ["utf-8", "utf-8-sig", "gb18030"];
    $("status-enc").addEventListener("click", () => {
      if (state.mode !== "edit") return;
      const cur = state.encoding === "gbk" ? "gb18030" : state.encoding;
      state.encoding = encOrder[(encOrder.indexOf(cur) + 1) % encOrder.length];
      updateStatus();
      toast("保存编码：" + encLabel(state.encoding));
    });
    $("status-nl").addEventListener("click", () => {
      if (state.mode !== "edit") return;
      state.newline = state.newline === "CRLF" ? "LF" : "CRLF";
      updateStatus();
      toast("换行符：" + state.newline);
    });

    // 查找条
    $("find-input").addEventListener("input", () => { computeFindMatches(true); selectMatch(state.findIndex); });
    $("find-case").addEventListener("change", () => { computeFindMatches(true); selectMatch(state.findIndex); });
    $("find-regex").addEventListener("change", () => { computeFindMatches(true); selectMatch(state.findIndex); });
    $("find-input").addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); computeFindMatches(false).then((ok) => { if (ok) selectMatch(state.findIndex + (ev.shiftKey ? -1 : 1)); }); }
      if (ev.key === "Escape") { ev.preventDefault(); closeFindbar(); }
    });
    $("replace-input").addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); replaceCurrent(); }
      if (ev.key === "Escape") { ev.preventDefault(); closeFindbar(); }
    });
    $("find-prev").addEventListener("click", () => { computeFindMatches(false).then((ok) => { if (ok) selectMatch(state.findIndex - 1); }); });
    $("find-next").addEventListener("click", () => { computeFindMatches(false).then((ok) => { if (ok) selectMatch(state.findIndex + 1); }); });
    $("replace-one").addEventListener("click", replaceCurrent);
    $("replace-all").addEventListener("click", replaceAll);
    $("find-close").addEventListener("click", closeFindbar);
    $("find-highlight").addEventListener("change", () => { computeFindMatches(false); renderHighlight(); });

    // CSV 表格视图与 JSON 树形视图控件绑定
    $("btn-csv-toggle").addEventListener("click", () => openCsvTable(false));
    $("btn-json-tree").addEventListener("click", () => openJsonTree());
    $("csv-to-source").addEventListener("click", () => { syncCsvToEditor(); closeSpecialViews(); afterEdit(); });
    $("csv-delim").addEventListener("change", (e) => {
      if (!state.csv) return;
      syncCsvToEditor();
      state.csv.rawSource = editor.value;
      parseIntoCsvState(e.target.value);
      renderCsvTable();
    });
    $("csv-filter").addEventListener("input", (e) => {
      if (!state.csv) return;
      state.csv.filter = e.target.value;
      state.csv.page = 0;
      clearTimeout(state.csv.filterTimer);
      state.csv.filterTimer = setTimeout(renderCsvTable, 120);
    });
    $("csv-add-row").addEventListener("click", () => {
      if (!state.csv) return;
      state.csv.rows.push(new Array(Math.max(1, state.csv.maxCols)).fill(""));
      setDirty(true);
      const pages = Math.max(1, Math.ceil(state.csv.rows.length / state.csv.pageSize));
      state.csv.page = pages - 1;
      state.csv.selectedRow = state.csv.rows.length - 1;
      renderCsvTable();
    });
    $("csv-add-col").addEventListener("click", () => {
      if (!state.csv) return;
      state.csv.maxCols = (state.csv.maxCols || 1) + 1;
      state.csv.rows.forEach((r) => { while (r.length < state.csv.maxCols) r.push(""); r.push(""); });
      setDirty(true);
      renderCsvTable();
    });
    $("csv-del-row").addEventListener("click", () => {
      if (!state.csv || state.csv.selectedRow < 0 || !state.csv.rows[state.csv.selectedRow]) { toast("请先点击选中要删除的行"); return; }
      state.csv.rows.splice(state.csv.selectedRow, 1);
      state.csv.selectedRow = -1;
      setDirty(true);
      renderCsvTable();
    });
    $("csv-prev").addEventListener("click", () => { if (state.csv) { state.csv.page = Math.max(0, state.csv.page - 1); renderCsvTable(); } });
    $("csv-next").addEventListener("click", () => { if (state.csv) { state.csv.page += 1; renderCsvTable(); } });
    $("csv-table").addEventListener("input", (e) => {
      const t = e.target;
      if (!t.classList.contains("csv-input") || !state.csv) return;
      const ri = parseInt(t.dataset.ri, 10), ci = parseInt(t.dataset.ci, 10);
      if (state.csv.rows[ri]) {
        state.csv.rows[ri][ci] = t.value;
        setDirty(true);
        $("csv-meta").textContent = `${state.csv.rows.length.toLocaleString()} 行 × ${state.csv.maxCols} 列（已修改，Ctrl+S 保存）`;
      }
    });
    $("csv-table").addEventListener("click", (e) => {
      const tr = e.target.closest("tr[data-ri]");
      if (!tr || !state.csv) return;
      const ri = parseInt(tr.dataset.ri, 10);
      state.csv.selectedRow = ri;
      document.querySelectorAll("#csv-table tr.sel-row").forEach((r) => r.classList.remove("sel-row"));
      tr.classList.add("sel-row");
    });

    $("jt-close").addEventListener("click", () => { closeSpecialViews(); editor.focus(); });
    $("jt-apply-src").addEventListener("click", () => {
      if (!state.jtree) return;
      editor.value = JSON.stringify(state.jtree.data, null, 2);
      closeSpecialViews();
      afterEdit();
      toast("已按 2 空格缩进格式化并写回源码，Ctrl+S 保存");
    });
    $("jt-apply-depth").addEventListener("click", () => {
      if (!state.jtree) return;
      renderJtTree(parseInt($("jt-depth").value, 10) || 2, null);
    });
    $("jt-collapse-all").addEventListener("click", () => {
      if (!state.jtree) return;
      renderJtTree(0, null);
    });
    $("jt-copy-path").addEventListener("click", async () => {
      if (!state.jtree) return;
      const p = formatJsonPath(state.jtree.currentPath || []);
      const ok = await copyText(p);
      toast(ok ? "已复制路径：" + p : "复制失败", !ok);
    });
    $("jt-filter").addEventListener("input", (e) => {
      if (!state.jtree) return;
      clearTimeout(state.jtree.filterTimer);
      const q = e.target.value.trim();
      state.jtree.filterTimer = setTimeout(() => {
        if (!state.jtree) return;
        if (!q) renderJtTree(parseInt($("jt-depth").value, 10) || 2, null);
        else renderJtFilterResults(q);
      }, 200);
    });

    // 大文件控件
    $("big-jump-btn").addEventListener("click", () => jumpToBigLine($("big-jump-input").value));
    $("big-jump-input").addEventListener("keydown", (e) => { if (e.key === "Enter") jumpToBigLine($("big-jump-input").value); });
    $("big-prev-btn").addEventListener("click", () => { if (state.big) loadBigPage(state.big.currentStart - state.big.pageSize); });
    $("big-next-btn").addEventListener("click", () => { if (state.big) loadBigPage(state.big.currentStart + state.big.pageSize); });
    $("big-page-size").addEventListener("change", (e) => {
      if (!state.big) return;
      state.big.pageSize = parseInt(e.target.value, 10) || 2000;
      loadBigPage(state.big.currentStart);
    });
    $("big-enc-select").addEventListener("change", async (e) => {
      if (!state.big) return;
      const r = await api().big_set_encoding(state.big.session_id, e.target.value);
      if (r && r.ok) { state.big.encoding = r.big.encoding; updateStatus(); await loadBigPage(state.big.currentStart); toast("已按 " + e.target.value.toUpperCase() + " 重新解码显示"); }
      else toast((r && r.error) || "切换编码失败", true);
    });
    $("big-search-btn").addEventListener("click", runBigSearch);
    $("big-search-input").addEventListener("keydown", (e) => { if (e.key === "Enter") runBigSearch(); });
    $("big-stop-btn").addEventListener("click", () => { if (state.big) api().big_cancel_search(state.big.session_id); });
    $("big-results-close").addEventListener("click", () => { $("big-results-pane").style.display = "none"; });
    $("big-export-search-btn").addEventListener("click", async () => {
      if (!state.big || state.big.searching) return;
      const q = $("big-search-input").value;
      if (!q) { toast("请先输入搜索关键词"); return; }
      const r = await api().big_export_search(state.big.session_id, q, $("big-search-regex").checked, $("big-search-case").checked);
      if (r && r.ok) toast(`已导出 ${r.exported} 行匹配记录到：${r.path}`);
      else if (r && r.error) toast(r.error, true);
    });
    $("big-to-utf8").addEventListener("click", async () => {
      if (!state.big) return;
      toast("正在流式转码，大文件可能需要数秒...");
      const r = await api().big_convert_encoding(state.big.session_id, "utf-8");
      if (r && r.ok) toast("已转码保存为 UTF-8：" + r.file.path);
      else if (r && r.error) toast(r.error, true);
    });
    $("big-to-gbk").addEventListener("click", async () => {
      if (!state.big) return;
      const r = await api().big_convert_encoding(state.big.session_id, "gb18030");
      if (r && r.ok) toast("已转码保存为 GBK：" + r.file.path);
      else if (r && r.error) toast(r.error, true);
    });

    // 帮助与设置
    $("btn-help").addEventListener("click", () => $("help-modal").classList.add("open"));
    $("btn-help-close").addEventListener("click", () => $("help-modal").classList.remove("open"));
    $("btn-settings").addEventListener("click", async () => { $("settings-modal").classList.add("open"); await refreshAssoc(); });
    $("btn-settings-close").addEventListener("click", () => $("settings-modal").classList.remove("open"));
    $("set-theme").addEventListener("change", (e) => applyTheme(e.target.value));
    $("set-fontsize").addEventListener("change", (e) => applyFontSize(e.target.value));
    $("set-wrap").addEventListener("change", (e) => applyWrap(e.target.checked));
    $("set-hl").addEventListener("change", (e) => { state.hlEnabled = e.target.checked; renderHighlight(); });
    $("btn-ctx-toggle").addEventListener("click", async () => {
      const cur = (await api().assoc_status()).context_menu;
      const r = await api().set_context_menu(!cur);
      if (r && r.ok === false) toast(r.error || "操作失败", true);
      await refreshAssoc();
    });
    $("btn-def-toggle").addEventListener("click", async () => {
      const cur = (await api().assoc_status()).default_md;
      const r = await api().set_default_md(!cur);
      if (r && r.ok === false) toast(r.error || "操作失败", true);
      await refreshAssoc();
    });
    document.querySelectorAll("[data-close-modal]").forEach((b) => {
      b.addEventListener("click", () => { const m = $(b.dataset.closeModal); if (m) m.classList.remove("open"); });
    });
    [$("settings-modal"), $("help-modal")].forEach((m) => m.addEventListener("click", (e) => { if (e.target === m) m.classList.remove("open"); }));
    $("input-modal").addEventListener("click", (e) => { if (e.target === $("input-modal")) $("im-cancel").click(); });

    $("draft-restore").addEventListener("click", async () => {
      const d = await api().get_draft();
      if (d && typeof d.content === "string") {
        openResultInNewTab({ mode: "edit", file: { path: d.path || null, ext: d.path ? "." + d.path.split(".").pop().toLowerCase() : ".txt", content: d.content, encoding: "utf-8", newline: "CRLF" } });
        setDirty(true);
        toast("已在新标签页恢复未保存草稿，确认无误后按 Ctrl+S 保存");
      }
      $("draft-banner").classList.remove("open");
    });
    $("draft-discard").addEventListener("click", async () => { await api().clear_draft(); $("draft-banner").classList.remove("open"); });

    window.addEventListener("keydown", (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      // 所有模态弹窗开启期间只响应 Esc 关闭弹窗，屏蔽一切全局快捷键穿透
      const openOverlays = document.querySelectorAll(".overlay.open");
      if (openOverlays.length) {
        if (ev.key === "Escape") {
          ev.preventDefault();
          if ($("confirm-modal").classList.contains("open")) { $("cm-x").click(); return; }
          if ($("hotkeys-modal").classList.contains("open")) { closeHotkeysModal(); return; }
          const last = openOverlays[openOverlays.length - 1];
          const xBtn = last.querySelector(".modal-x, [data-close-modal]");
          if (xBtn) xBtn.click();
          else last.classList.remove("open");
        }
        return;
      }
      const tEl = ev.target;
      const inOtherField = !!tEl && tEl !== editor && (tEl.tagName === "INPUT" || tEl.tagName === "SELECT" || tEl.tagName === "TEXTAREA");
      const combo = comboFromEvent(ev);
      if (combo && state.hotkeyMap && state.hotkeyMap[combo]) {
        const actId = state.hotkeyMap[combo];
        const act = HK_BY_ID[actId];
        // 截图快捷键已由主进程注册为系统级全局快捷键时交给主进程触发，避免前台重复开两次截图
        if (actId === "shot.region" && state.globalShotActive) return;
        if (act && (act.scope !== "editor" || !inOtherField)) {
          if (act.when && !act.when()) return;
          ev.preventDefault();
          runAction(actId);
          return;
        }
      }
      if (ev.key === "Escape") {
        closeAllDropdowns();
        if ($("findbar").classList.contains("open")) closeFindbar();
      }
    });

    editor.addEventListener("keydown", (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Tab") { handleTab(ev, ev.shiftKey); return; }
      if (ev.key === "Enter" && !ev.ctrlKey && !ev.shiftKey && state.lang === "markdown") { if (handleEnterList(ev)) return; }
      if (ev.key === "Enter" && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && !ev.metaKey && state.lang !== "markdown" && state.lang !== "diff") {
        ev.preventDefault();
        handleCodeEnter();
        return;
      }
      const pairs = { "`": "`", "(": ")", "[": "]", "{": "}" };
      const doPair = state.lang === "markdown" ? ["`", "(", "["].includes(ev.key) : (state.lang !== "plain" && state.lang !== "diff" && !!pairs[ev.key]);
      if (!ev.ctrlKey && !ev.altKey && doPair) {
        ev.preventDefault();
        const s = editor.selectionStart, e = editor.selectionEnd;
        if (s !== e) wrapInline(ev.key, pairs[ev.key], "");
        else replaceSelection(ev.key + pairs[ev.key], 1, 1);
      }
    });

    // 拖拽打开统一由 initRpcListener 中的原生捕获监听处理
  }


  // =========================================================================
  // 扩展功能模块：偏好持久化、并排分屏、跨多文件查找替换、多标签批量安全关闭、文档差异对比
  // =========================================================================
  function clearPendingPrefWrites() {
    if (state._prefTimers) Object.values(state._prefTimers).forEach((t) => clearTimeout(t));
    state._prefTimers = {};
  }
  function savePrefDebounced(key, value) {
    if (state._applyingPrefs || !hasBackendBridge()) return;
    state._prefTimers = state._prefTimers || {};
    clearTimeout(state._prefTimers[key]);
    state._prefTimers[key] = setTimeout(() => {
      delete state._prefTimers[key];
      try { api().set_pref(key, value).catch(() => {}); } catch (_) {}
    }, 200);
  }

  function applyPrefsFromBackend(prefs) {
    if (!prefs || typeof prefs !== "object") return;
    clearPendingPrefWrites(); // 取消启动早期 localStorage 默认值排入的旧回写任务，防止覆盖后端持久化偏好
    state._applyingPrefs = true;
    try {
      if (prefs.theme === "light" || prefs.theme === "dark") applyTheme(prefs.theme);
      if (prefs.inv_display && typeof prefs.inv_display === "object") {
        state.invOpts = {
          spaceTab: !!prefs.inv_display.spaceTab, newline: !!prefs.inv_display.newline,
          nonPrint: !!prefs.inv_display.nonPrint, ctrlUnicode: !!prefs.inv_display.ctrlUnicode,
        };
        syncInvMasterFlag();
        refreshInvDisplay();
      } else if (typeof prefs.invisible === "boolean") {
        state.invOpts = { spaceTab: prefs.invisible, newline: prefs.invisible, nonPrint: prefs.invisible, ctrlUnicode: prefs.invisible };
        state.showInvisible = prefs.invisible;
        renderHighlight();
      }
      if (prefs.fontSize) applyFontSize(prefs.fontSize);
      if (typeof prefs.wrap === "boolean") applyWrap(prefs.wrap);
      if (typeof prefs.uiZoom === "number") applyUiZoom(prefs.uiZoom, false);
      if (typeof prefs.outlineWidth === "number") applyOutlineWidth(prefs.outlineWidth, false);
    } finally {
      state._applyingPrefs = false;
    }
    if ($("set-close-action")) $("set-close-action").value = prefs.closeAction === "tray" ? "tray" : "exit";
    const ab = prefs.auto_backup !== false;
    if ($("set-auto-backup")) $("set-auto-backup").checked = ab;
    if ($("data-dir-desc") && prefs.data_dir) $("data-dir-desc").textContent = prefs.data_dir;
    if ($("set-data-dir-path") && prefs.data_dir) { $("set-data-dir-path").textContent = prefs.data_dir; $("set-data-dir-path").title = prefs.data_dir; }
    if ($("btn-reset-data-dir") && prefs.default_data_dir) {
      const isDef = String(prefs.data_dir).toLowerCase() === String(prefs.default_data_dir).toLowerCase();
      $("btn-reset-data-dir").disabled = isDef;
      $("btn-reset-data-dir").style.opacity = isDef ? "0.55" : "1";
    }
  }

  // ---------- 并排分屏（对照窗格绑定任意标签，编辑实时回写对应标签） ----------
  function editTabsList() {
    return tabs.filter((t) => t.kind === "edit");
  }

  function pickSecCandidate(excludeId) {
    const cand = editTabsList().filter((t) => t.id !== excludeId);
    return cand.length ? cand[cand.length - 1].id : null;
  }

  function openSecondaryPane(dir, targetTabId) {
    const list = editTabsList();
    if (!list.length) { toast("没有可用于对照的普通文本标签"); return; }
    let secId = targetTabId || (state.secTabId && list.some((t) => t.id === state.secTabId) ? state.secTabId : null);
    if (!secId || secId === activeTabId) {
      secId = pickSecCandidate(targetTabId || activeTabId);
    }
    if (!secId) {
      toast("当前只有 1 个文本标签：请先「打开」或「新建」第二个文件，再用「并排」左右对照。");
      return;
    }
    snapshotActiveTab();
    state.secOpen = true;
    state.secTabId = secId;
    state.secDir = dir === "col" ? "col" : "row";
    $("secondary-pane").style.display = "flex";
    $("split-divider").style.display = "block";
    $("workspace").classList.toggle("dir-col", state.secDir === "col");
    document.querySelectorAll("[data-sec-dir]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-sec-dir") === state.secDir));
    $("btn-split-tabs").classList.add("toggle-on");
    applyPrimarySlotRatio(state.secRatio || 0.5);
    renderSecondaryPane();
  }

  function applyPrimarySlotRatio(ratio) {
    state.secRatio = Math.max(0.2, Math.min(0.8, ratio));
    const host = $("workspace");
    const size = state.secDir === "col" ? host.clientHeight : host.clientWidth;
    const px = size > 50 ? Math.round(size * state.secRatio) : null;
    const prim = $("primary-slot");
    if (px) {
      prim.style.flex = "0 0 " + px + "px";
      if (state.secDir === "col") { prim.style.width = "100%"; }
    } else {
      prim.style.flex = "1";
    }
  }

  function closeSecondaryPane() {
    state.secOpen = false;
    state.secTabId = null;
    $("secondary-pane").style.display = "none";
    $("split-divider").style.display = "none";
    $("workspace").classList.remove("dir-col");
    $("primary-slot").style.flex = "1";
    $("primary-slot").style.width = "";
    $("btn-split-tabs").classList.remove("toggle-on");
  }

  function renderSecondaryPreviewHtml(t) {
    const raw = (t.id === activeTabId && state.mode === "edit") ? editor.value : (t.content || "");
    let html;
    try { html = marked.parse(raw, { gfm: true, breaks: false, mangle: false }); }
    catch (_) { html = "<pre>" + escapeHtml(raw) + "</pre>"; }
    const clean = DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ["style", "form", "input", "button", "iframe", "object", "embed", "link", "meta", "base"],
      FORBID_ATTR: ["style", "srcset", "onerror", "onclick", "onload"],
    });
    $("sec-preview").innerHTML = clean;
    $("sec-preview").querySelectorAll("pre code").forEach((codeEl) => {
      const cls = (codeEl.className || "").match(/language-([\w-]+)/);
      const lg = cls ? cls[1] : "markdown";
      if (window.Prism && Prism.languages[lg]) {
        try { codeEl.innerHTML = Prism.highlight(codeEl.textContent, Prism.languages[lg], lg); } catch (_) {}
      }
    });
  }

  function renderSecondaryPane() {
    if (!state.secOpen) return;
    const list = editTabsList();
    if (!list.some((t) => t.id === state.secTabId) || state.secTabId === activeTabId) {
      state.secTabId = pickSecCandidate(activeTabId);
    }
    if (!state.secTabId) { closeSecondaryPane(); return; }
    const t = list.find((x) => x.id === state.secTabId);
    if (!t) return;

    const sel = $("sec-tab-select");
    sel.innerHTML = "";
    list.forEach((it) => {
      const opt = document.createElement("option");
      opt.value = it.id;
      opt.textContent = tabLabel(it) + (it.dirty ? " ●" : "");
      opt.title = it.path || "尚未保存到磁盘";
      sel.appendChild(opt);
    });
    sel.value = t.id;

    const content = t.id === activeTabId && state.mode === "edit" ? editor.value : (t.content || "");
    const lang = t.lang || "plain";
    const isMd = isMarkdownLang(lang);
    const showPrev = isMd && !!state.secPreview;
    $("sec-preview-btn").style.display = isMd ? "inline-flex" : "none";
    $("sec-preview-btn").classList.toggle("toggle-on", showPrev);
    $("sec-preview-btn").textContent = showPrev ? "源码" : "预览";
    if (showPrev) {
      $("sec-editor-wrap").style.display = "none";
      $("sec-preview-scroll").style.display = "block";
      renderSecondaryPreviewHtml(t);
    } else {
      $("sec-preview-scroll").style.display = "none";
      $("sec-editor-wrap").style.display = "block";
      const secEd = $("sec-editor");
      if (secEd.value !== content) secEd.value = content;
      const code = content.length <= 1200000 ? content : content.slice(0, 1200000) + "\n…（对照窗格超长截断预览）";
      const src = code.endsWith("\n") ? code + " " : code + "\n";
      try {
        $("sec-hl-code").innerHTML = (window.Prism && Prism.languages[lang]) ? Prism.highlight(src, Prism.languages[lang], lang) : escapeHtml(src);
      } catch (_) { $("sec-hl-code").textContent = src; }
      secEd.classList.add("hl-on");
      syncSecScroll();
    }
    $("sec-file-label").textContent = t.path || tabLabel(t);
    $("sec-file-label").title = t.path || "未命名标签";
    $("sec-dirty-label").textContent = t.dirty ? "● 未保存" : "已同步";
    $("sec-dirty-label").style.color = t.dirty ? "var(--danger)" : "var(--text-dim)";
  }

  function syncSecScroll() {
    const secEd = $("sec-editor");
    $("sec-hl").scrollTop = secEd.scrollTop;
    $("sec-hl").scrollLeft = secEd.scrollLeft;
  }

  function onMainScrollSyncSecondary() {
    if (!state.secOpen || !$("sec-sync-scroll").checked || state._syncingSecScroll) return;
    state._syncingSecScroll = true;
    try {
      const ratio = editor.scrollTop / Math.max(1, editor.scrollHeight - editor.clientHeight);
      const target = ($("sec-preview-scroll").style.display !== "none") ? $("sec-preview-scroll") : $("sec-editor");
      target.scrollTop = ratio * Math.max(0, target.scrollHeight - target.clientHeight);
      if (target === $("sec-editor")) syncSecScroll();
    } finally {
      state._syncingSecScroll = false;
    }
  }

  async function saveSecondaryTab() {
    if (!state.secOpen || !state.secTabId) return;
    const t = tabs.find((x) => x.id === state.secTabId);
    if (!t) return;
    const content = $("sec-editor").value;
    t.content = content;
    let res;
    if (t.path) res = await api().save(t.path, content, t.encoding || "utf-8", t.newline || "CRLF");
    else res = await api().save_as(untitledBaseName(t) + defaultExtForLang(t.lang || "plain"), content, t.encoding || "utf-8", t.newline || "CRLF");
    if (res && res.ok && res.file) {
      t.path = res.file.path;
      t.mtime = res.file.mtime || Date.now() / 1000;
      t.dirty = false;
      renderTabBar();
      renderSecondaryPane();
      syncAllTabsToBackend();
      toast("已保存对照标签：" + t.path);
    } else if (res && !res.canceled) {
      toast(res.error || "保存失败", true);
    }
  }

  function refreshSecondaryAfterTabSwitch() {
    if (!state.secOpen) return;
    if (state.secTabId === activeTabId) state.secTabId = pickSecCandidate(activeTabId);
    renderSecondaryPane();
  }

  // ---------- 通用自定义 DOM 弹窗（用于勾选标签范围等） ----------
  function showCustomModal({ title, bodyEl, buttons, width }) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        $("confirm-modal").classList.remove("open");
        resolve(val);
      };
      $("cm-title").textContent = title;
      $("cm-body").innerHTML = "";
      if (bodyEl) $("cm-body").appendChild(bodyEl);
      if (width) document.querySelector("#confirm-modal .modal").style.width = width;
      else document.querySelector("#confirm-modal .modal").style.width = "";
      $("cm-x").onclick = () => { document.querySelector("#confirm-modal .modal").style.width = ""; done("cancel"); };
      const foot = $("cm-foot");
      foot.innerHTML = "";
      buttons.forEach((b, idx) => {
        const btn = document.createElement("button");
        btn.className = "btn " + (b.kind || "bordered");
        btn.textContent = b.label;
        if (b.title) btn.title = b.title;
        btn.addEventListener("click", () => { document.querySelector("#confirm-modal .modal").style.width = ""; done(b.value); });
        foot.appendChild(btn);
        if (idx === 0) setTimeout(() => btn.focus(), 20);
      });
      $("confirm-modal").classList.add("open");
    });
  }

  // ---------- 跨多文件查找与替换 ----------
  function multiFindWorkerRun(docs, query, useRegex, caseSensitive, timeoutMs = 4500) {
    return new Promise((resolve) => {
      if (typeof Worker === "undefined" || typeof Blob === "undefined") { resolve({ ok: false, error: "当前环境不支持 Worker" }); return; }
      const wcode = [
        "self.onmessage = function(ev) {",
        "  const d = ev.data;",
        "  const t0 = Date.now();",
        "  try {",
        "    const flags = (d.caseSensitive ? '' : 'i') + 'g' + (d.useRegex ? '' : '');",
        "    const pattern = d.useRegex ? d.query : d.query.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&');",
        "    const out = [];",
        "    let total = 0;",
        "    for (let i = 0; i < d.docs.length; i++) {",
        "      if (Date.now() - t0 > d.timeoutMs) { self.postMessage({ ok: false, timeout: true }); return; }",
        "      const doc = d.docs[i];",
        "      let re;",
        "      try { re = new RegExp(pattern, flags); } catch (e) { self.postMessage({ ok: false, error: '正则表达式错误：' + e.message }); return; }",
        "      const text = doc.text;",
        "      const mlist = [];",
        "      let m;",
        "      while ((m = re.exec(text)) !== null) {",
        "        if (m[0].length === 0) { re.lastIndex++; continue; }",
        "        mlist.push([m.index, m[0].length]);",
        "        if (mlist.length >= 3000 || total + mlist.length >= 20000) break;",
        "        if (Date.now() - t0 > d.timeoutMs) { self.postMessage({ ok: false, timeout: true }); return; }",
        "      }",
        "      out.push({ tabId: doc.id, matches: mlist });",
        "      total += mlist.length;",
        "      if (total >= 20000) break;",
        "    }",
        "    self.postMessage({ ok: true, results: out });",
        "  } catch (e) { self.postMessage({ ok: false, error: String(e && e.message || e) }); }",
        "};",
      ].join("\n");
      let url, w, timer, done = false;
      const finish = (r) => { if (done) return; done = true; clearTimeout(timer); try { w.terminate(); URL.revokeObjectURL(url); } catch (_) {} resolve(r); };
      try {
        url = URL.createObjectURL(new Blob([wcode], { type: "application/javascript" }));
        w = new Worker(url);
      } catch (e) { resolve({ ok: false, error: "Worker 启动失败：" + (e && e.message || e) }); return; }
      timer = setTimeout(() => finish({ ok: false, timeout: true }), timeoutMs + 200);
      w.onmessage = (ev) => finish(ev.data);
      w.onerror = () => finish({ ok: false, error: "后台搜索线程异常" });
      w.postMessage({ docs, query, useRegex, caseSensitive, timeoutMs });
    });
  }

  async function pickFindScopeCustom() {
    const list = editTabsList();
    if (!list.length) { toast("当前没有可选择的文本标签"); return null; }
    const body = document.createElement("div");
    const tip = document.createElement("p");
    tip.style.cssText = "margin:0 0 10px;color:var(--text-dim);font-size:12.5px";
    tip.textContent = "勾选要查找/替换的标签页（大文件不参与）：";
    body.appendChild(tip);
    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:8px;margin-bottom:8px";
    const bAll = document.createElement("button"); bAll.className = "btn bordered"; bAll.style.height = "26px"; bAll.textContent = "全选";
    const bNone = document.createElement("button"); bNone.className = "btn bordered"; bNone.style.height = "26px"; bNone.textContent = "全不选";
    btnRow.appendChild(bAll); btnRow.appendChild(bNone);
    body.appendChild(btnRow);
    const boxList = document.createElement("div");
    boxList.style.cssText = "max-height:260px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;padding:6px";
    const preSel = (state.findScopeIds && state.findScopeIds.length) ? state.findScopeIds : list.map((t) => t.id);
    const cbs = [];
    list.forEach((t) => {
      const lab = document.createElement("label");
      lab.style.cssText = "display:flex;align-items:center;gap:8px;padding:5px 4px;cursor:pointer;font-size:12.5px";
      const cb = document.createElement("input");
      cb.type = "checkbox"; cb.checked = preSel.includes(t.id); cb.style.width = "15px"; cb.style.height = "15px";
      const sp = document.createElement("span");
      sp.textContent = tabLabel(t) + (t.dirty ? " ●" : "");
      const psp = document.createElement("span");
      psp.style.cssText = "color:var(--text-dim);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:280px";
      psp.textContent = t.path || "未保存到磁盘"; psp.title = t.path || "未保存到磁盘";
      lab.appendChild(cb); lab.appendChild(sp); lab.appendChild(psp);
      boxList.appendChild(lab);
      cbs.push({ cb, id: t.id });
    });
    bAll.addEventListener("click", (ev) => { ev.preventDefault(); cbs.forEach((x) => { x.cb.checked = true; }); });
    bNone.addEventListener("click", (ev) => { ev.preventDefault(); cbs.forEach((x) => { x.cb.checked = false; }); });
    body.appendChild(boxList);

    const val = await showCustomModal({
      title: "选择参与查找的标签页",
      bodyEl: body,
      width: "560px",
      buttons: [
        { label: "确定", value: "ok", kind: "primary" },
        { label: "取消", value: "cancel", kind: "bordered" },
      ],
    });
    if (val !== "ok") return null;
    const chosen = cbs.filter((x) => x.cb.checked).map((x) => x.id);
    if (!chosen.length) { toast("至少需要勾选 1 个标签页"); return null; }
    state.findScopeIds = chosen;
    return chosen;
  }

  function getFindScopeIds() {
    const sc = $("find-scope").value;
    if (sc === "all") return editTabsList().map((t) => t.id);
    if (sc === "custom") {
      const valid = (state.findScopeIds || []).filter((id) => tabs.some((t) => t.id === id && t.kind === "edit"));
      if (valid.length) return valid;
      return [activeTabId];
    }
    return [activeTabId];
  }

  function lineOfOffset(text, pos) {
    let ln = 1;
    const end = Math.min(pos, text.length);
    for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) ln++;
    return ln;
  }

  async function runMultiFind() {
    if (state.mode !== "edit") { toast("请切回文本标签后再使用多文件查找"); return false; }
    const q = $("find-input").value;
    if (!q) { openFindbar(); $("find-input").focus(); toast("请先输入查找内容，再点「结果列表」"); return false; }
    const scopeIds = getFindScopeIds();
    if (!scopeIds.length) { toast("所选范围内没有标签"); return false; }
    if (!openFindbarOpened()) openFindbar();
    $("frp-summary").textContent = "正在后台搜索…";
    $("frp-body").innerHTML = "";
    $("find-results-panel").style.display = "flex";
    $("findbar").classList.add("open");
    $("btn-find").classList.add("toggle-on");

    const docs = [];
    let skippedBig = 0;
    scopeIds.forEach((id) => {
      const t = tabs.find((x) => x.id === id);
      if (!t || t.kind !== "edit") { skippedBig++; return; }
      let text;
      if (id === activeTabId && state.mode === "edit") text = editor.value;
      else text = t.content || "";
      if (text.length > 5 * 1024 * 1024) { skippedBig++; return; }
      docs.push({ id: t.id, text });
    });

    const res = await multiFindWorkerRun(docs, q, $("find-regex").checked, $("find-case").checked, 4500);
    if (!res.ok) {
      $("frp-summary").textContent = res.timeout ? "搜索超时已自动停止（未卡死界面），可缩小范围或简化正则" : (res.error || "搜索失败");
      return false;
    }
    // 保存上下文用于点击跳转与替换
    const docMap = {};
    docs.forEach((d) => { docMap[d.id] = d.text; });
    state.multiFind = { query: q, results: res.results, docMap, docLengths: {} };
    docs.forEach((d) => { state.multiFind.docLengths[d.id] = d.text.length; });
    renderMultiFindResults(skippedBig);
    return true;
  }

  function openFindbarOpened() { return $("findbar").classList.contains("open"); }

  function renderMultiFindResults(skippedBig) {
    const mf = state.multiFind;
    if (!mf) return;
    const body = $("frp-body");
    body.innerHTML = "";
    let totalHits = 0, hitTabs = 0;
    mf.results.forEach((r) => {
      totalHits += r.matches.length;
      if (r.matches.length) hitTabs++;
    });
    $("frp-summary").textContent = `在所选 ${mf.results.length} 个标签中，${hitTabs} 个标签命中，共 ${totalHits.toLocaleString()} 处匹配` + (skippedBig ? `（另跳过 ${skippedBig} 个超大或只读大文件）` : "");
    $("frp-replace-all").disabled = totalHits === 0;

    if (!totalHits) {
      const emp = document.createElement("div");
      emp.className = "ol-empty"; emp.style.padding = "18px";
      emp.textContent = `未找到包含「${mf.query.slice(0, 60)}」的匹配内容。`;
      body.appendChild(emp);
      return;
    }

    mf.results.filter((r) => r.matches.length).forEach((r) => {
      const t = tabs.find((x) => x.id === r.tabId);
      if (!t) return;
      const g = document.createElement("div");
      g.className = "frp-group";
      const head = document.createElement("div");
      head.className = "frp-group-head";
      head.innerHTML = `<span>${escapeHtml(tabLabel(t))}</span><span class="frp-cnt">${r.matches.length} 处</span><span class="frp-path">${escapeHtml(t.path || "未保存到磁盘")}</span>`;
      head.title = "点击展开/收起此文件的结果";
      const listWrap = document.createElement("div");
      head.addEventListener("click", () => { listWrap.style.display = listWrap.style.display === "none" ? "" : "none"; });
      g.appendChild(head);

      const txt = mf.docMap[r.tabId] || "";
      r.matches.slice(0, 1000).forEach(([pos, len], idx) => {
        const item = document.createElement("button");
        item.type = "button"; item.className = "frp-item";
        item.setAttribute("data-tab-id", r.tabId);
        item.setAttribute("data-pos", String(pos));
        item.setAttribute("data-len", String(len));
        const ln = lineOfOffset(txt, pos);
        const ls = Math.max(txt.lastIndexOf("\n", pos - 1) + 1, pos - 30);
        const le = txt.indexOf("\n", pos + len);
        const lineEnd = le === -1 ? Math.min(txt.length, pos + 100) : le;
        const snippetStart = Math.max(ls, pos - 25);
        const snippetEnd = Math.min(lineEnd, pos + len + 60);
        const before = txt.slice(snippetStart, pos);
        const hit = txt.slice(pos, pos + len);
        const after = txt.slice(pos + len, snippetEnd);
        const lnEl = document.createElement("span"); lnEl.className = "frp-ln"; lnEl.textContent = "行 " + ln;
        const txEl = document.createElement("span"); txEl.className = "frp-txt";
        txEl.appendChild(document.createTextNode((snippetStart > ls ? "…" : "") + before));
        const mk = document.createElement("mark"); mk.textContent = hit.length > 80 ? hit.slice(0, 80) + "…" : hit;
        txEl.appendChild(mk);
        txEl.appendChild(document.createTextNode(after + (snippetEnd < lineEnd ? "…" : "")));
        item.appendChild(lnEl); item.appendChild(txEl);
        item.title = "点击跳转到「" + tabLabel(t) + "」第 " + ln + " 行该匹配位置";
        item.addEventListener("click", () => jumpToMultiMatch(r.tabId, pos, len));
        void idx;
        listWrap.appendChild(item);
      });
      g.appendChild(listWrap);
      body.appendChild(g);
    });
  }

  function jumpToMultiMatch(tabId, pos, len) {
    if (!tabs.some((t) => t.id === tabId)) return;
    if (tabId !== activeTabId) switchToTab(tabId, { noFocus: true });
    if (state.mode !== "edit") return;
    if (isSpecialViewOpen()) closeSpecialViews();
    const maxLen = editor.value.length;
    const s = Math.max(0, Math.min(pos, maxLen)), e = Math.max(s, Math.min(pos + len, maxLen));
    editor.focus();
    editor.setSelectionRange(s, e);
    const lineIdx = editor.value.slice(0, s).split("\n").length - 1;
    const lh = parseFloat(getComputedStyle(editor).lineHeight) || 24;
    editor.scrollTop = Math.max(0, lineIdx * lh - editor.clientHeight / 3);
    editor.scrollLeft = 0;
    syncOverlayScroll();
    updateCursorStatus();
  }

  async function replaceMultiResults() {
    const q = $("find-input").value;
    if (!q) { toast("查找内容为空"); return; }
    // 先重新执行一次最新查找，确保替换坐标对应当前文本
    const ok = await runMultiFind();
    if (!ok || !state.multiFind) return;
    const groups = state.multiFind.results.filter((r) => r.matches.length);
    const total = groups.reduce((a, r) => a + r.matches.length, 0);
    if (!total) { toast("没有可替换的匹配"); return; }
    const rep = $("replace-input").value;
    const c = await showModal({
      title: "跨文件替换确认",
      bodyHtml: `<p>即将在 <strong>${groups.length}</strong> 个标签页中替换 <strong>${total.toLocaleString()}</strong> 处匹配。</p>` +
        `<p style="color:var(--text-dim);font-size:12.5px">安全说明：替换后这些内容只在编辑器中修改并标为<strong>未保存（●）</strong>，<strong>不会自动写入磁盘原文件</strong>。你可以逐个检查后再按 Ctrl+S 或用「批量 → 全部保存」统一落盘。</p>`,
      buttons: [
        { label: "执行替换", value: "go", kind: "primary", title: "立即修改所选标签内容，但不写盘" },
        { label: "取消", value: "cancel", kind: "bordered" },
      ],
    });
    if (c !== "go") return;

    let changedTabs = 0;
    for (const r of groups) {
      const t = tabs.find((x) => x.id === r.tabId);
      if (!t || t.kind !== "edit") continue;
      const isActive = (t.id === activeTabId && state.mode === "edit");
      const src = isActive ? editor.value : (t.content || "");
      let out = "", last = 0;
      const hits = r.matches.slice().sort((a, b) => a[0] - b[0]);
      for (const [pos, len] of hits) {
        if (pos < last || pos + len > src.length) continue;
        out += src.slice(last, pos) + rep;
        last = pos + len;
      }
      out += src.slice(last);
      if (out !== src) {
        if (isActive) {
          editor.value = out;
          setDirty(true);
          snapshotActiveTab();
        } else {
          t.content = out;
          t.dirty = true;
        }
        changedTabs++;
      }
    }
    if (changedTabs) {
      scheduleHighlight();
      renderPreview(false);
      parseOutline();
      renderTabBar();
      syncAllTabsToBackend();
      if (state.secOpen) renderSecondaryPane();
    }
    // 替换完成后保留替换结果摘要，并提供一键保存指引
    const summaryText = `已完成：在 ${changedTabs} 个标签中替换 ${total.toLocaleString()} 处（尚未写入磁盘，标签已标为未保存 ●）`;
    await runMultiFind();
    $("frp-summary").textContent = summaryText;
    toast(summaryText + "。可用标签栏右侧「批量 ▾ → 全部保存」统一落盘。");
  }

  // ---------- 多标签批量保存、格式化与统一安全关闭 ----------
  function collectAllDirtyItems() {
    if (state.mode === "edit" && state.csv && state.csv.active) syncCsvToEditor();
    snapshotActiveTab();
    const items = [];
    tabs.forEach((t) => {
      if (t.kind === "edit" && t.dirty) {
        const content = (t.id === activeTabId && state.mode === "edit") ? editor.value : (t.content || "");
        items.push({
          tabId: t.id, path: t.path || null, label: tabLabel(t), content,
          encoding: t.encoding || "utf-8", newline: t.newline || "CRLF",
        });
      }
    });
    return items;
  }


  function showRecoveryBanner(count, immediate) {
    $("recovery-text").textContent = immediate
      ? `已保留 ${count} 个未保存标签的恢复副本（未写入磁盘原文件）。你可以立即找回，或下次启动时再恢复。`
      : `检测到上次保留的 ${count} 个未写入原文件的标签恢复副本。是否找回？`;
    $("recovery-banner").style.display = "flex";
  }

  async function saveOneNonActiveTab(t) {
    const content = t.content || "";
    let res;
    if (t.path) res = await api().save(t.path, content, t.encoding || "utf-8", t.newline || "CRLF");
    else res = await api().save_as(untitledBaseName(t) + defaultExtForLang(t.lang || "plain"), content, t.encoding || "utf-8", t.newline || "CRLF");
    if (res && res.ok && res.file) {
      t.path = res.file.path;
      t.mtime = res.file.mtime || t.mtime;
      t.dirty = false;
      return true;
    }
    return false;
  }

  async function saveAllTabs() {
    const dirtyItems = collectAllDirtyItems();
    if (!dirtyItems.length) { toast("当前没有未保存的标签页"); return true; }
    let saved = 0, failedNames = [];
    for (const item of dirtyItems) {
      const t = tabs.find((x) => x.id === item.tabId);
      if (!t) continue;
      let ok = false;
      if (t.id === activeTabId && state.mode === "edit") {
        // 已有路径直接写盘；无路径弹一次另存对话框
        ok = await saveFile(false);
      } else {
        ok = await saveOneNonActiveTab(t);
      }
      if (ok) saved++;
      else failedNames.push(item.label);
    }
    renderTabBar();
    syncAllTabsToBackend();
    if (state.secOpen) renderSecondaryPane();
    const msg = `全部保存完成：成功 ${saved} 个标签` + (failedNames.length ? `；${failedNames.length} 个未保存（已跳过/取消：${failedNames.join("、")}）` : "");
    toast(msg, failedNames.length > 0);
    return failedNames.length === 0;
  }

  // 统一的多标签关闭入口：所有未保存文件【逐个切换查看、逐个单独确认】，绝不一次保存/丢弃全部
  let requestCloseRunning = false;
  async function requestCloseTabs(idsToClose) {
    if (requestCloseRunning) return false;
    const uniq = [];
    idsToClose.forEach((id) => { if (!uniq.includes(id)) uniq.push(id); });
    const closing = tabs.filter((t) => uniq.includes(t.id));
    if (!closing.length) return false;
    requestCloseRunning = true;
    try {
      snapshotActiveTab();
      if (state.mode === "edit" && state.csv && state.csv.active) syncCsvToEditor();

      const dirtyIdsInitial = new Set();
      closing.forEach((t) => {
        if (t.kind !== "edit") return;
        const isDirty = (t.id === activeTabId && state.mode === "edit") ? state.dirty : !!t.dirty;
        if (isDirty) dirtyIdsInitial.add(t.id);
      });
      const dirtyTotal = dirtyIdsInitial.size;
      const prefs = await api().get_prefs().catch(() => ({ auto_backup: true }));
      const autoBackup = !prefs || prefs.auto_backup !== false;

      const toRemove = [];
      const cleanIdsToRemove = []; // 干净标签先记账不立即移除；只有未整体取消时才随流程清理
      const discardedItems = [];
      let aborted = false, seenDirty = 0;

      for (const item0 of closing) {
        const t = tabs.find((x) => x.id === item0.id);
        if (!t) continue;
        const isDirty = t.kind === "edit" && ((t.id === activeTabId && state.mode === "edit") ? state.dirty : !!t.dirty);
        if (!isDirty) { cleanIdsToRemove.push(t.id); continue; }
        seenDirty++;
        // 逐个聚焦到当前正在确认的标签，用户能直接看到该文件内容
        if (t.id !== activeTabId) switchToTab(t.id);
        else { renderTabBar(); editor.focus(); }
        snapshotActiveTab();
        const curContent = (t.id === activeTabId && state.mode === "edit") ? editor.value : (t.content || "");
        const curEnc = (t.id === activeTabId && state.mode === "edit" ? state.encoding : t.encoding) || "utf-8";
        const curNl = (t.id === activeTabId && state.mode === "edit" ? state.newline : t.newline) || "CRLF";
        const label = tabLabel(t);

        const choice = await showModal({
          title: dirtyTotal > 1 ? `关闭确认 · ${seenDirty}/${dirtyTotal}` : '关闭确认',
          bodyHtml:
            `<p style="margin:4px 0 8px">保存对 <strong>${escapeHtml(label)}</strong> 的更改？</p>` +
            `<p style="font-size:12px;word-break:break-all;color:var(--text-dim);margin:0">${escapeHtml(t.path || '未保存的新文件')}</p>`,
          buttons: [
            { label: "保存", value: "save", kind: "primary" },
            { label: "不保存", value: "discard", kind: "bordered" },
            { label: "取消", value: "cancel", kind: "bordered" },
          ],
        });

        if (choice === "cancel" || choice === "cm_close" || choice == null) { aborted = true; break; }

        if (choice === "save") {
          let ok = false;
          if (t.id === activeTabId && state.mode === "edit") ok = await saveFile(false);
          else ok = await saveOneNonActiveTab(t);
          if (ok) { toRemove.push(t.id); }
          else {
            const nextAct = await showModal({
              title: "当前文件未完成保存",
              bodyHtml: `<p><strong>${escapeHtml(label)}</strong> 未写入磁盘（取消位置选择或保存失败）。为保护数据它<strong>不会被关闭</strong>，仍保留在窗口中。</p><p>是否继续确认下一个未保存文件？</p>`,
              buttons: [
                { label: "继续下一个", value: "next", kind: "primary" },
                { label: "停止剩余关闭", value: "stop", kind: "bordered" },
              ],
            });
            if (nextAct !== "next") { aborted = true; break; }
          }
        } else if (choice === "discard") {
          discardedItems.push({ path: t.path || null, content: curContent, encoding: curEnc, newline: curNl });
          let keepThis = false;
          if (autoBackup) {
            const payload = discardedItems.map((x) => ({ path: x.path, content: x.content, encoding: x.encoding, newline: x.newline }));
            const bak = await api().save_recovery_backup(payload).catch((e) => ({ ok: false, error: String(e) }));
            if (!bak || !bak.ok) {
              const fb = await showModal({
                title: "恢复副本写入失败",
                bodyHtml: `<p>把「${escapeHtml(label)}」写入本机恢复副本失败。为防止数据丢失，已暂时不会关闭它。</p>`,
                buttons: [
                  { label: "仍要直接丢弃并关闭", value: "drop", kind: "danger" },
                  { label: "保留此标签并停止", value: "keep", kind: "primary" },
                ],
              });
              if (fb !== "drop") { discardedItems.pop(); keepThis = true; aborted = true; }
            }
          }
          if (!keepThis) { toRemove.push(t.id); }
          if (aborted) break;
        }
      }

      if (!aborted) toRemove.push(...cleanIdsToRemove);
      if (discardedItems.length && autoBackup) {
        const payload = discardedItems.map((x) => ({ path: x.path, content: x.content, encoding: x.encoding, newline: x.newline }));
        state.pendingRecoveryBackup = { tabs: payload, ts: Date.now() / 1000 };
        showRecoveryBanner(payload.length, true);
      }

      if (!toRemove.length) return false;
      const removeSet = new Set(toRemove);
      let activeRemovedIdx = -1;
      tabs = tabs.filter((t, idx) => {
        if (!removeSet.has(t.id)) return true;
        if (t.id === activeTabId) activeRemovedIdx = idx;
        if (t.kind === "big" && t.big && t.big.session_id) { try { api().close_big(t.big.session_id); } catch (_) {} }
        return false;
      });

      if (!tabs.length) {
        activeTabId = null;
        // 先把后端未保存状态清空并等待确认，防止紧接着 window.close() 触发退出检查时读到旧脏快照而二次弹窗
        try {
          await api().sync_tabs([]);
          await api().sync_state(false, "", null, state.encoding || "utf-8", state.newline || "CRLF");
        } catch (_) {}
        // 所有标签已关闭：不原地刷新出新的未命名标签，直接走正常窗口关闭（遵循设置里「×」的行为：退出或最小化到托盘）
        window.close();
        return true;
      } else if (!tabs.some((t) => t.id === activeTabId)) {
        const pick = tabs[Math.max(0, Math.min(activeRemovedIdx >= 0 ? activeRemovedIdx : 0, tabs.length - 1))];
        activeTabId = null;
        switchToTab(pick.id, { noSnapshot: true });
      } else {
        renderTabBar();
      }

      if (state.secOpen && (!state.secTabId || !tabs.some((t) => t.id === state.secTabId))) {
        state.secTabId = pickSecCandidate(activeTabId);
        if (!state.secTabId) closeSecondaryPane();
      }
      refreshSecondaryAfterTabSwitch();
      renderTabBar();
      syncAllTabsToBackend();
      return true;
    } finally {
      requestCloseRunning = false;
    }
  }

  async function batchFormatOpenTabs() {
    if (!window.OnyxFormatters) { toast("格式化模块未加载", true); return; }
    const candidates = editTabsList().map((t) => {
      const content = (t.id === activeTabId && state.mode === "edit") ? editor.value : (t.content || "");
      const ml = window.OnyxFormatters.resolveMenuLang(t.lang || "", t.path || "", content);
      return ml ? { t, ml, content, entry: window.OnyxFormatters.FORMAT_BY_LANG[ml] } : null;
    }).filter(Boolean);
    if (!candidates.length) { toast("当前标签中没有可自动格式化的语言"); return; }
    let okCnt = 0;
    const errs = [];
    for (const c of candidates) {
      const r = await computeFormattedText(c.ml, c.entry.defaultOpt, c.content);
      if (r && r.ok && typeof r.result === "string") {
        if (c.t.id === activeTabId && state.mode === "edit") { editor.value = r.result; setDirty(true); snapshotActiveTab(); }
        else { c.t.content = r.result; c.t.dirty = true; }
        okCnt++;
      } else {
        errs.push(`${tabLabel(c.t)}（${(r && r.error ? r.error.split("\n")[0].slice(0, 30) : "格式错误")}）`);
      }
    }
    renderTabBar(); syncAllTabsToBackend(); scheduleHighlight();
    if (state.secOpen) renderSecondaryPane();
    toast(`批量格式化完成：成功 ${okCnt} 个，跳过 ${errs.length} 个`, errs.length > 0 && okCnt === 0);
  }

  // ---------- 标签右键菜单 ----------
  function closeTabCtxMenu() { $("tab-ctx-menu").style.display = "none"; }

  function openTabContextMenu(x, y, tabId) {
    closeTabCtxMenu();
    const menu = $("tab-ctx-menu");
    menu.innerHTML = "";
    const addItem = (label, fn, title) => {
      const b = document.createElement("button");
      b.className = "ctx-item"; b.textContent = label;
      if (title) b.title = title;
      b.addEventListener("click", () => { closeTabCtxMenu(); fn(); });
      menu.appendChild(b);
    };
    const addSep = () => { const s = document.createElement("div"); s.className = "ctx-sep"; menu.appendChild(s); };
    const t = tabs.find((it) => it.id === tabId);
    if (!t) return;

    if (t.kind === "edit") {
      addItem("在右侧分屏打开", () => openSecondaryPane("row", tabId), "与当前标签左右并排显示");
      addItem("在下方分屏打开", () => openSecondaryPane("col", tabId), "与当前标签上下排列显示");
      if (tabId !== activeTabId) {
        addItem("与当前标签对比差异", () => {
          openDiffView({ kind: "tab", tabId: activeTabId }, { kind: "tab", tabId });
        }, "左右对照当前标签与此标签的内容差异");
      }
      addSep();
    }
    addItem("保存此标签", async () => {
      if (tabId === activeTabId) await saveFile(false);
      else { await saveOneNonActiveTab(t); renderTabBar(); if (state.secOpen) renderSecondaryPane(); }
    });
    addItem("全部保存", () => saveAllTabs());
    addSep();
    addItem("关闭此标签", () => closeTab(tabId));
    addItem("关闭其它标签", () => requestCloseTabs(tabs.filter((it) => it.id !== tabId).map((it) => it.id)), "先切换到该标签后关闭其余标签");
    // 修正「关闭其它标签」语义为保留右键点击的标签：若右键的不是当前激活标签，先保存当前再关闭其它
    addItem("关闭右侧标签", () => {
      const idx = tabs.findIndex((it) => it.id === tabId);
      if (idx !== -1) requestCloseTabs(tabs.slice(idx + 1).map((it) => it.id));
    });
    addItem("关闭全部标签", () => requestCloseTabs(tabs.map((it) => it.id)));

    document.body.appendChild(menu);
    menu.style.display = "block";
    const mw = menu.offsetWidth || 210, mh = menu.offsetHeight || 320;
    menu.style.left = Math.max(4, Math.min(x, window.innerWidth - mw - 8)) + "px";
    menu.style.top = Math.max(4, Math.min(y, window.innerHeight - mh - 8)) + "px";
    // 移动「关闭其它标签」绑定修正为以 tabId 为保留目标
  }

  // ---------- Beyond Compare 风格文档差异对比（Myers 行级 + 行内高亮 + 相同行折叠） ----------
  function myersDiffOps(a, b) {
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length, endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
    const ops = [];
    if (start > 0) ops.push({ tag: "equal", aStart: 0, aCount: start, bStart: 0, bCount: start });
    const midA = a.slice(start, endA), midB = b.slice(start, endB);
    const n = midA.length, m = midB.length;
    if (n > 0 && m > 0) {
      const max = n + m;
      const maxD = Math.min(max, 2500);
      let v = new Map([[1, 0]]);
      const trace = [];
      let foundD = -1;
      outer:
      for (let d = 0; d <= maxD; d++) {
        trace.push(new Map(v));
        for (let k = -d; k <= d; k += 2) {
          let x;
          if (k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1))) x = v.get(k + 1) ?? 0;
          else x = (v.get(k - 1) ?? 0) + 1;
          let y = x - k;
          while (x < n && y < m && midA[x] === midB[y]) { x++; y++; }
          v.set(k, x);
          if (x >= n && y >= m) { foundD = d; break outer; }
        }
      }
      if (foundD === -1) {
        ops.push({ tag: "replace", aStart: start, aCount: n, bStart: start, bCount: m });
      } else {
        let x = n, y = m;
        const rev = [];
        for (let d = foundD; d > 0; d--) {
          const vPrev = trace[d];
          const k = x - y;
          let prevK;
          if (k === -d || (k !== d && (vPrev.get(k - 1) ?? -1) < (vPrev.get(k + 1) ?? -1))) prevK = k + 1;
          else prevK = k - 1;
          const prevX = vPrev.get(prevK) ?? 0;
          const prevY = prevX - prevK;
          const sx = prevK === k - 1 ? prevX + 1 : prevX;
          const sy = prevK === k + 1 ? prevY + 1 : prevY;
          const snakeLen = Math.min(x - sx, y - sy);
          for (let s = 0; s < snakeLen; s++) rev.push(["equal", 1, 1]);
          rev.push(prevK === k - 1 ? ["delete", 1, 0] : ["insert", 0, 1]);
          x = prevX; y = prevY;
        }
        while (x > 0 && y > 0) { rev.push(["equal", 1, 1]); x--; y--; }
        rev.reverse();
        // 合并相邻的 delete+insert 或连续同类型为块（把相邻的 delete/insert 并成一个 replace 段方便配对显示）
        let curA = start, curB = start;
        let accA = 0, accB = 0, blockTag = null;
        const flush = () => {
          if (blockTag !== null && (accA > 0 || accB > 0)) ops.push({ tag: blockTag, aStart: curA, aCount: accA, bStart: curB, bCount: accB });
          curA += accA; curB += accB; accA = 0; accB = 0;
        };
        for (const [tg, da, db] of rev) {
          const mergedTag = tg === "equal" ? "equal" : "change";
          if (blockTag !== null && mergedTag !== blockTag) flush();
          blockTag = mergedTag; accA += da; accB += db;
        }
        flush();
      }
    } else if (n > 0) {
      ops.push({ tag: "delete", aStart: start, aCount: n, bStart: start, bCount: 0 });
    } else if (m > 0) {
      ops.push({ tag: "insert", aStart: start, aCount: 0, bStart: start, bCount: m });
    }
    if (endA < a.length) ops.push({ tag: "equal", aStart: endA, aCount: a.length - endA, bStart: endB, bCount: b.length - endB });
    return ops;
  }

  function inlineDiffSegments(s, t) {
    let p = 0;
    const maxP = Math.min(s.length, t.length);
    while (p < maxP && s[p] === t[p]) p++;
    let es = s.length, et = t.length;
    while (es > p && et > p && s[es - 1] === t[et - 1]) { es--; et--; }
    return { sPre: s.slice(0, p), sMid: s.slice(p, es), sPost: s.slice(es), tPre: t.slice(0, p), tMid: t.slice(p, et), tPost: t.slice(et) };
  }

  function getDiffSideContent(side) {
    if (!side) return { name: "（未选择）", text: "" };
    if (side.kind === "tab") {
      const t = tabs.find((x) => x.id === side.tabId);
      if (!t) return { name: "（标签已关闭）", text: "" };
      const text = (t.id === activeTabId && state.mode === "edit") ? editor.value : (t.content || "");
      return { name: tabLabel(t), text, path: t.path || "" };
    }
    return { name: side.name || "磁盘文件", text: side.content || "", path: side.path || "" };
  }

  function populateDiffSelects() {
    const sels = [$("diff-left-sel"), $("diff-right-sel")];
    sels.forEach((sel, idx) => {
      const curSide = idx === 0 ? state.diffLeft : state.diffRight;
      sel.innerHTML = "";
      editTabsList().forEach((t) => {
        const o = document.createElement("option");
        o.value = "tab:" + t.id;
        o.textContent = tabLabel(t) + (t.dirty ? " ●" : "");
        o.title = t.path || "未保存到磁盘";
        sel.appendChild(o);
      });
      if (curSide && curSide.kind === "file") {
        const o = document.createElement("option");
        o.value = "file:" + idx;
        o.textContent = curSide.name + "（磁盘文件）";
        sel.appendChild(o);
      }
      const curVal = curSide && curSide.kind === "tab" ? "tab:" + curSide.tabId : "file:" + idx;
      if (Array.from(sel.options).some((o) => o.value === curVal)) sel.value = curVal;
      else if (sel.options.length) sel.value = sel.options[0].value;
    });
  }

  function openDiffView(leftSrc, rightSrc) {
    if (state.mode !== "edit" && !isSpecialViewOpen()) { toast("差异对比作用于普通文本标签"); return; }
    if (state.diffViewOpen && !leftSrc && !rightSrc) { closeSpecialViews(); return; }
    const editList = editTabsList();
    if (!editList.length && !leftSrc) { toast("请先打开至少一个文本文件再使用对比"); return; }

    if (!leftSrc || !rightSrc) {
      const curId = state.mode === "edit" ? activeTabId : (editList[0] && editList[0].id);
      let other = editList.find((t) => t.id !== curId);
      leftSrc = leftSrc || (state.diffLeft || { kind: "tab", tabId: curId });
      rightSrc = rightSrc || (state.diffRight || (other ? { kind: "tab", tabId: other.id } : { kind: "tab", tabId: curId }));
    }
    state.diffLeft = leftSrc;
    state.diffRight = rightSrc;
    state.diffHunkIdx = -1;
    showSpecialPane("diff-pane");
    $("diff-pane").style.display = "flex";
    $("btn-diff-toggle").classList.add("toggle-on");
    $("mode-hint") && ($("mode-hint").textContent = "文档差异对比模式");
    populateDiffSelects();
    computeDiffView();
  }

  function computeDiffView() {
    if (!state.diffLeft || !state.diffRight) return;
    populateDiffSelects();
    const L = getDiffSideContent(state.diffLeft), R = getDiffSideContent(state.diffRight);
    if (L.text.length > 4000000 || R.text.length > 4000000) {
      $("diff-summary").textContent = "文档过大（超过 4MB 字符），请截取片段后再比较";
      $("diff-left-col").innerHTML = ""; $("diff-right-col").innerHTML = "";
      return;
    }
    const aLines = L.text.split("\n");
    const bLines = R.text.split("\n");
    const ops = myersDiffOps(aLines, bLines);
    const foldEq = $("diff-fold-eq").checked;

    const rows = [];   // { lCls, rCls, lNum, rNum, lNodeHtml|text, rText, lMid, rMid, lPre, rPre, lPost, rPost, hunk }
    const hunks = [];  // { hunkIdx, firstRowIdx }
    let hunkCount = 0, addLines = 0, delLines = 0, modLines = 0;
    let curHunk = -1, curHunkLastNonEqRow = -999;

    const pushRow = (rowObj) => {
      rowObj.rowIdx = rows.length;
      if (curHunk >= 0 && rowObj.type !== "eq" && rowObj.type !== "fold") rowObj.hunk = curHunk;
      rows.push(rowObj);
      return rowObj.rowIdx;
    };

    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op.tag === "equal") {
        const cnt = op.aCount;
        if (foldEq && cnt > 8) {
          const ctx = 3;
          for (let k = 0; k < ctx; k++) pushRow({ type: "eq", lCls: "", rCls: "", lNum: op.aStart + k + 1, rNum: op.bStart + k + 1, lText: aLines[op.aStart + k], rText: bLines[op.bStart + k], hunk: -1 });
          const foldId = "fold_" + i + "_" + op.aStart;
          const startHiddenIdx = rows.length;
          pushRow({ type: "fold", foldId, foldCount: cnt - ctx * 2, hunk: -1 });
          for (let k = ctx; k < cnt - ctx; k++) pushRow({ type: "eq", lCls: "", rCls: "", lNum: op.aStart + k + 1, rNum: op.bStart + k + 1, lText: aLines[op.aStart + k], rText: bLines[op.bStart + k], hunk: -1, foldedBy: foldId });
          void startHiddenIdx;
          for (let k = cnt - ctx; k < cnt; k++) pushRow({ type: "eq", lCls: "", rCls: "", lNum: op.aStart + k + 1, rNum: op.bStart + k + 1, lText: aLines[op.aStart + k], rText: bLines[op.bStart + k], hunk: -1 });
          curHunk = -1;
        } else {
          for (let k = 0; k < cnt; k++) {
            if (curHunk >= 0 && rows.length - curHunkLastNonEqRow > 3) curHunk = -1;
            pushRow({ type: "eq", lCls: "", rCls: "", lNum: op.aStart + k + 1, rNum: op.bStart + k + 1, lText: aLines[op.aStart + k], rText: bLines[op.bStart + k], hunk: curHunk });
            if (curHunk >= 0) curHunkLastNonEqRow = rows.length - 1;
          }
        }
      } else {
        if (curHunk === -1 || rows.length - curHunkLastNonEqRow > 3) {
          curHunk = hunkCount++;
          hunks.push({ hunkIdx: curHunk, firstRowIdx: rows.length });
        }
        // 当前 change/delete/insert 连续非 equal 段收集为一个块（避免 change 与 delete 被拆成两段）
        let aCnt = 0, bCnt = 0, aS = op.aStart, bS = op.bStart;
        while (i < ops.length && ops[i].tag !== "equal") {
          aCnt += ops[i].aCount; bCnt += ops[i].bCount;
          i++;
        }
        i--;
        const pairN = Math.max(aCnt, bCnt);
        for (let k = 0; k < pairN; k++) {
          const hasA = k < aCnt, hasB = k < bCnt;
          const aText = hasA ? aLines[aS + k] : "";
          const bText = hasB ? bLines[bS + k] : "";
          let lCls = hasA ? (hasB ? "d-mod" : "d-del") : "d-spacer";
          let rCls = hasB ? (hasA ? "d-mod" : "d-add") : "d-spacer";
          let seg = null;
          if (hasA && hasB) { seg = inlineDiffSegments(aText, bText); modLines++; }
          else { if (hasA) delLines++; if (hasB) addLines++; }
          pushRow({
            type: hasA && hasB ? "mod" : (hasA ? "del" : "add"),
            lCls, rCls,
            lNum: hasA ? aS + k + 1 : "", rNum: hasB ? bS + k + 1 : "",
            lText: aText, rText: bText, seg, hunk: curHunk,
          });
        }
        curHunkLastNonEqRow = rows.length - 1;
      }
    }

    // 注意：change 块合并 hunk 间隔逻辑修正——两个非 equal 块之间只隔着 <=3 行相同行时归为同一处差异上下文，
    // 但用户在 Beyond Compare 习惯按连续修改块跳；这里把连续非 equal 块各自独立（间隔 <=2 行时也合并），由上面 curHunkLastNonEqRow 控制。
    hunks.length = 0;
    const seenH = new Map();
    rows.forEach((r, idx) => {
      if (typeof r.hunk === "number" && r.hunk >= 0 && !seenH.has(r.hunk)) {
        seenH.set(r.hunk, idx);
        hunks.push({ hunkIdx: r.hunk, firstRowIdx: idx });
      }
    });
    hunks.sort((a, b) => a.firstRowIdx - b.firstRowIdx);
    // 重新连续编号 0..hunks.length-1
    const remap = {};
    hunks.forEach((h, idx) => { remap[h.hunkIdx] = idx; h.hunkIdx = idx; });
    rows.forEach((r) => { if (r.hunk >= 0) r.hunk = remap[r.hunk]; });

    state.diffRows = rows;
    state.diffHunks = hunks;
    state.diffHunkIdx = -1;

    const buildColHtml = (isLeft) => {
      const parts = [];
      for (const r of rows) {
        const hideCls = r.foldedBy ? " folded-hidden" : "";
        if (r.type === "fold") {
          parts.push(`<div class="d-foldbar" data-foldbar="${r.foldId}" data-row="${r.rowIdx}">▾ 展开省略的 ${r.foldCount} 行相同内容</div>`);
          continue;
        }
        const cls = (isLeft ? r.lCls : r.rCls) || "";
        const ln = isLeft ? r.lNum : r.rNum;
        const hAttr = r.hunk >= 0 ? ` data-hunk="${r.hunk}"` : "";
        const fAttr = r.foldedBy ? ` data-fold="${r.foldedBy}"` : "";
        let codeHtml;
        if (r.seg) {
          const pre = isLeft ? r.seg.sPre : r.seg.tPre;
          const mid = isLeft ? r.seg.sMid : r.seg.tMid;
          const post = isLeft ? r.seg.sPost : r.seg.tPost;
          const mk = isLeft ? "d-hl-del" : "d-hl-add";
          codeHtml = escapeHtml(pre) + (mid ? `<mark class="${mk}">${escapeHtml(mid)}</mark>` : "") + escapeHtml(post);
        } else {
          codeHtml = escapeHtml(isLeft ? r.lText : r.rText);
        }
        parts.push(`<div class="d-row ${cls}${hideCls}" data-row="${r.rowIdx}"${hAttr}${fAttr}><span class="d-ln">${ln}</span><span class="d-code">${codeHtml || " "}</span></div>`);
      }
      return parts.join("");
    };

    $("diff-left-col").innerHTML = buildColHtml(true);
    $("diff-right-col").innerHTML = buildColHtml(false);

    const onFoldClick = (ev) => {
      const bar = ev.target.closest("[data-foldbar]");
      if (!bar) return;
      const fid = bar.getAttribute("data-foldbar");
      document.querySelectorAll(`[data-fold="${fid}"]`).forEach((el) => el.classList.remove("folded-hidden"));
      document.querySelectorAll(`[data-foldbar="${fid}"]`).forEach((el) => el.remove());
    };
    $("diff-left-col").onclick = onFoldClick;
    $("diff-right-col").onclick = onFoldClick;

    $("diff-summary").textContent = hunks.length
      ? `差异 ${hunks.length} 处（修改 ${modLines} · 左有右无 ${delLines} · 右有左无 ${addLines}）`
      : "两份文档内容完全一致（0 处差异）";
    updateDiffNavPosition();
  }

  function updateDiffNavPosition() {
    const total = state.diffHunks ? state.diffHunks.length : 0;
    const cur = state.diffHunkIdx >= 0 ? state.diffHunkIdx + 1 : 0;
    $("diff-pos").textContent = `${cur} / ${total}`;
    document.querySelectorAll(".diff-col .d-row.hunk-current").forEach((el) => el.classList.remove("hunk-current"));
    if (state.diffHunkIdx >= 0 && total) {
      document.querySelectorAll(`.diff-col .d-row[data-hunk="${state.diffHunkIdx}"]`).forEach((el) => el.classList.add("hunk-current"));
    }
  }

  function jumpDiffHunk(delta, absoluteIdx) {
    const total = state.diffHunks ? state.diffHunks.length : 0;
    if (!total) { toast("两份文档没有差异"); return; }
    let next = absoluteIdx !== undefined ? absoluteIdx : (state.diffHunkIdx + delta);
    if (next < 0) next = total - 1;
    if (next >= total) next = 0;
    state.diffHunkIdx = next;
    const h = state.diffHunks[next];
    updateDiffNavPosition();
    // 如果目标行当前被折叠隐藏（理论上差异块不会折叠，但保险起见先展开对应折叠段）
    const lc = $("diff-left-col");
    let targetEl = lc.querySelector(`.d-row[data-hunk="${next}"]:not(.folded-hidden)`);
    if (!targetEl) {
      const anyH = lc.querySelector(`.d-row[data-hunk="${next}"]`);
      if (anyH) {
        const fid = anyH.getAttribute("data-fold");
        if (fid) {
          document.querySelectorAll(`[data-fold="${fid}"]`).forEach((el) => el.classList.remove("folded-hidden"));
          document.querySelectorAll(`[data-foldbar="${fid}"]`).forEach((el) => el.remove());
        }
        targetEl = anyH;
      }
    }
    if (targetEl) {
      const st = Math.max(0, targetEl.offsetTop - 70);
      $("diff-left-col").scrollTop = st;
      $("diff-right-col").scrollTop = st;
    }
  }

  // ---------- 初始化绑定全部扩展功能事件 ----------
  function initExtendedFeatures() {
    // 标签右键菜单在 renderTabBar 中动态绑定（此处绑定全局点击/右键外部关闭菜单）
    window.addEventListener("mousedown", (ev) => {
      if (!ev.target.closest("#tab-ctx-menu") && !ev.target.closest(".tab-item")) closeTabCtxMenu();
    });
    window.addEventListener("blur", closeTabCtxMenu);

    $("btn-split-tabs").addEventListener("click", () => {
      if (state.secOpen) closeSecondaryPane();
      else openSecondaryPane("row");
    });
    document.querySelectorAll("[data-sec-dir]").forEach((b) => b.addEventListener("click", () => {
      state.secDir = b.getAttribute("data-sec-dir") === "col" ? "col" : "row";
      openSecondaryPane(state.secDir, state.secTabId);
    }));
    $("sec-tab-select").addEventListener("change", (e) => {
      const id = e.target.value;
      if (id === activeTabId) {
        // 若用户在对照栏选中主栏当前标签 -> 交换两者，直观符合预期
        const prevMain = activeTabId;
        switchToTab(id, { noFocus: true });
        openSecondaryPane(state.secDir, prevMain);
      } else {
        state.secTabId = id;
        state.secPreview = false;
        renderSecondaryPane();
      }
    });
    $("sec-swap").addEventListener("click", () => {
      if (!state.secOpen || !state.secTabId) return;
      const oldMain = activeTabId;
      const target = state.secTabId;
      switchToTab(target, { noFocus: true });
      state.secTabId = oldMain;
      renderSecondaryPane();
    });
    $("sec-close").addEventListener("click", closeSecondaryPane);
    $("sec-preview-btn").addEventListener("click", () => { state.secPreview = !state.secPreview; renderSecondaryPane(); });
    $("sec-editor").addEventListener("input", () => {
      if (!state.secOpen || !state.secTabId) return;
      const t = tabs.find((x) => x.id === state.secTabId);
      if (!t) return;
      snapshotActiveTabQuiet();
      t.content = $("sec-editor").value;
      t.dirty = true;
      if (t.labelOverride) t.labelOverride = null;
      // 同步高亮（不重置选区光标）
      const code = t.content.length <= 1200000 ? t.content : t.content.slice(0, 1200000);
      const src = code.endsWith("\n") ? code + " " : code + "\n";
      try { $("sec-hl-code").innerHTML = (window.Prism && Prism.languages[t.lang || "plain"]) ? Prism.highlight(src, Prism.languages[t.lang || "plain"], t.lang || "plain") : escapeHtml(src); } catch (_) { $("sec-hl-code").textContent = src; }
      $("sec-dirty-label").textContent = "● 未保存";
      $("sec-dirty-label").style.color = "var(--danger)";
      renderTabBar();
      syncAllTabsToBackend();
    });
    $("sec-editor").addEventListener("scroll", syncSecScroll);
    $("sec-editor").addEventListener("keydown", (ev) => {
      if (ev.ctrlKey && ev.key.toLowerCase() === "s") { ev.preventDefault(); ev.stopPropagation(); saveSecondaryTab(); }
      if (ev.key === "Tab" && !ev.shiftKey) {
        ev.preventDefault();
        const se = $("sec-editor");
        se.setRangeText("    ", se.selectionStart, se.selectionEnd, "end");
        se.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    editor.addEventListener("scroll", onMainScrollSyncSecondary);

    // 分隔条拖拽调整比例
    const divider = $("split-divider");
    divider.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      const onMove = (mv) => {
        const host = $("workspace").getBoundingClientRect();
        const ratio = state.secDir === "col" ? (mv.clientY - host.top) / Math.max(1, host.height) : (mv.clientX - host.left) / Math.max(1, host.width);
        applyPrimarySlotRatio(ratio);
      };
      const onUp = () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });

    // 跨文件查找与替换
    $("find-scope").addEventListener("change", async (e) => {
      state.findScope = e.target.value;
      if (e.target.value === "custom") {
        const chosen = await pickFindScopeCustom();
        if (!chosen) {
          e.target.value = (state.findScope && state.findScope !== "custom") ? state.findScope : "all";
          state.findScope = e.target.value;
        }
      }
    });
    $("find-results-btn").addEventListener("click", () => runMultiFind());
    $("frp-close").addEventListener("click", () => { $("find-results-panel").style.display = "none"; });
    $("frp-replace-all").addEventListener("click", replaceMultiResults);
    $("frp-copy").addEventListener("click", async () => {
      if (!state.multiFind) { toast("暂无查找结果可复制"); return; }
      const lines = [];
      state.multiFind.results.forEach((r) => {
        const t = tabs.find((x) => x.id === r.tabId);
        if (!t || !r.matches.length) return;
        lines.push(`${tabLabel(t)} (${t.path || "未保存"}) — ${r.matches.length} 处`);
        const txt = state.multiFind.docMap[r.tabId] || "";
        r.matches.forEach(([pos, len]) => { lines.push(`  行 ${lineOfOffset(txt, pos)}: ${txt.slice(pos, pos + len).slice(0, 120)}`); });
      });
      try { await navigator.clipboard.writeText(lines.join("\n")); toast("查找结果已复制到剪贴板"); }
      catch (_) { toast("剪贴板写入失败，可使用导出功能", true); }
    });

    // 批量菜单与关闭操作
    $("mb-save-all").addEventListener("click", () => { closeAllDropdowns(); saveAllTabs(); });
    $("mb-format-all").addEventListener("click", () => { closeAllDropdowns(); batchFormatOpenTabs(); });
    $("mb-close-others").addEventListener("click", () => { closeAllDropdowns(); requestCloseTabs(tabs.filter((t) => t.id !== activeTabId).map((t) => t.id)); });
    $("mb-close-right").addEventListener("click", () => {
      closeAllDropdowns();
      const idx = tabs.findIndex((t) => t.id === activeTabId);
      requestCloseTabs(tabs.slice(idx + 1).map((t) => t.id));
    });
    $("mb-close-all").addEventListener("click", () => { closeAllDropdowns(); requestCloseTabs(tabs.map((t) => t.id)); });

    // 恢复副本横幅
    $("recovery-restore").addEventListener("click", async () => {
      const bak = state.pendingRecoveryBackup || await api().get_recovery_backup();
      if (!bak || !Array.isArray(bak.tabs)) { $("recovery-banner").style.display = "none"; return; }
      let restored = 0;
      for (const item of bak.tabs) {
        if (!item || typeof item.content !== "string" || !item.content) continue;
        // 若原路径已被打开，恢复为未关联原路径的独立标签防止误覆盖
        const existsOpen = item.path && findTabByPath(item.path);
        openResultInNewTab({
          mode: "edit",
          file: { path: existsOpen ? null : (item.path || null), content: item.content, encoding: item.encoding || "utf-8", newline: item.newline || "CRLF", mtime: null },
        });
        state.dirty = true; setDirty(true);
        if (existsOpen || !item.path) {
          state.langManual = true; // 避免恢复后立刻覆盖语言状态
          state.langManual = false;
        }
        snapshotActiveTab();
        restored++;
      }
      await api().clear_recovery_backup().catch(() => {});
      state.pendingRecoveryBackup = null;
      $("recovery-banner").style.display = "none";
      renderTabBar(); syncAllTabsToBackend();
      toast(`已从恢复副本找回 ${restored} 个标签`);
    });
    $("recovery-ignore").addEventListener("click", async () => {
      await api().clear_recovery_backup().catch(() => {});
      state.pendingRecoveryBackup = null;
      $("recovery-banner").style.display = "none";
      toast("已删除恢复副本文件");
    });

    // 差异对比控件
    $("btn-diff-toggle").addEventListener("click", () => openDiffView());
    $("diff-close").addEventListener("click", () => closeSpecialViews());
    $("diff-left-sel").addEventListener("change", (e) => {
      const v = e.target.value;
      if (v.startsWith("tab:")) state.diffLeft = { kind: "tab", tabId: v.slice(4) };
      computeDiffView();
    });
    $("diff-right-sel").addEventListener("change", (e) => {
      const v = e.target.value;
      if (v.startsWith("tab:")) state.diffRight = { kind: "tab", tabId: v.slice(4) };
      computeDiffView();
    });
    $("diff-swap").addEventListener("click", () => { const tmp = state.diffLeft; state.diffLeft = state.diffRight; state.diffRight = tmp; computeDiffView(); });
    $("diff-pick-left").addEventListener("click", async () => {
      const r = await api().pick_compare_file();
      if (r && r.ok && r.file) { state.diffLeft = { kind: "file", name: r.file.name, path: r.file.path, content: r.file.content }; computeDiffView(); }
      else if (r && r.error) toast(r.error, true);
    });
    $("diff-pick-right").addEventListener("click", async () => {
      const r = await api().pick_compare_file();
      if (r && r.ok && r.file) { state.diffRight = { kind: "file", name: r.file.name, path: r.file.path, content: r.file.content }; computeDiffView(); }
      else if (r && r.error) toast(r.error, true);
    });
    $("diff-refresh").addEventListener("click", computeDiffView);
    $("diff-fold-eq").addEventListener("change", computeDiffView);
    $("diff-prev").addEventListener("click", () => jumpDiffHunk(-1));
    $("diff-next").addEventListener("click", () => jumpDiffHunk(1));
    let diffSyncing = false;
    $("diff-left-col").addEventListener("scroll", () => {
      if (!$("diff-sync-scroll").checked || diffSyncing) return;
      diffSyncing = true; $("diff-right-col").scrollTop = $("diff-left-col").scrollTop; diffSyncing = false;
    });
    $("diff-right-col").addEventListener("scroll", () => {
      if (!$("diff-sync-scroll").checked || diffSyncing) return;
      diffSyncing = true; $("diff-left-col").scrollTop = $("diff-right-col").scrollTop; diffSyncing = false;
    });

    // 设置里的隐私与快捷方式控件
    $("btn-make-shortcut").addEventListener("click", async () => {
      const r = await api().create_desktop_shortcut();
      if (r && r.ok) toast("已在桌面创建快捷方式");
      else toast((r && r.error) || "创建桌面快捷方式失败", true);
    });
    $("btn-open-data-dir").addEventListener("click", () => api().open_data_folder());
    const afterDataDirSwitch = async (res) => {
      if (res && res.ok) {
        applyPrefsFromBackend(res.prefs);
        try { state.hotkeyOverrides = (await api().get_hotkeys()) || {}; rebuildHotkeyMap(); } catch (_) {}
        if (res.unchanged) { toast("目标目录与当前数据目录相同，无需切换"); return; }
        toast(res.migrated
          ? `已将偏好、快捷键与恢复数据复制到新目录并立即生效：${res.data_dir}（原目录文件保留未删，确认无误后可自行清理）`
          : `已切换到新数据目录（使用全新默认配置）：${res.data_dir}`);
      } else {
        toast((res && res.error) || "更改数据保存位置失败", true);
      }
    };
    $("btn-change-data-dir").addEventListener("click", async () => {
      const r = await api().pick_data_folder();
      if (!r || !r.ok || !r.path) { if (r && r.error) toast(r.error, true); return; }
      const mode = await showModal({
        title: "更改数据保存位置",
        bodyHtml:
          `<p>新数据目录：<code style="word-break:break-all">${escapeHtml(r.path)}</code></p>` +
          `<p style="font-size:12.5px;color:var(--text-dim);margin-top:8px"><strong>迁移并切换（推荐）</strong>：把当前偏好、快捷键、最近列表和恢复副本复制到新目录后立即生效；旧目录文件保留作备份。<br>` +
          `<strong>全新使用（不迁移）</strong>：直接换到新目录，从默认配置重新开始（原目录数据不动）。</p>`,
        buttons: [
          { label: "迁移并切换", value: "migrate", kind: "primary" },
          { label: "全新使用", value: "fresh", kind: "bordered" },
          { label: "取消", value: "cancel", kind: "bordered" },
        ],
      });
      if (mode !== "migrate" && mode !== "fresh") return;
      const res = await api().change_data_dir(r.path, mode === "migrate").catch((e) => ({ ok: false, error: String(e) }));
      await afterDataDirSwitch(res);
    });
    $("btn-reset-data-dir").addEventListener("click", async () => {
      const p = await api().get_prefs().catch(() => ({}));
      const defDir = (p && p.default_data_dir) || "";
      if (!defDir) return;
      if (p.data_dir && String(p.data_dir).toLowerCase() === String(defDir).toLowerCase()) { toast("当前已是默认数据目录"); return; }
      const ok = await showModal({
        title: "恢复默认数据目录",
        bodyHtml: `<p>将切回默认目录：<code style="word-break:break-all">${escapeHtml(defDir)}</code></p><p style="font-size:12.5px;color:var(--text-dim)">会把当前数据目录中的配置与记录复制迁移过去并立即生效。</p>`,
        buttons: [
          { label: "迁移并恢复默认", value: "yes", kind: "primary" },
          { label: "取消", value: "cancel", kind: "bordered" },
        ],
      });
      if (ok !== "yes") return;
      const res = await api().change_data_dir(defDir, true).catch((e) => ({ ok: false, error: String(e) }));
      await afterDataDirSwitch(res);
    });
    $("btn-clear-traces").addEventListener("click", async () => {
      await api().clear_local_traces();
      toast("已清除最近列表与本地备份副本");
    });
    $("set-auto-backup").addEventListener("change", async (e) => {
      const r = await api().set_pref("auto_backup", e.target.checked);
      if (r && r.ok) toast(e.target.checked ? "已开启自动备份" : "已关闭自动备份");
    });
  }


  // =========================================================================
  // 快捷键动作注册表 + 可视化自定义快捷键 + 截图快捷键 + 剪贴板图片粘贴
  // =========================================================================
  const HK_CATS = [
    { id: "file", label: "文件与标签" },
    { id: "find", label: "查找与跳转" },
    { id: "edit", label: "编辑与代码" },
    { id: "md1", label: "Markdown 文字" },
    { id: "md2", label: "Markdown 块插入" },
    { id: "view", label: "视图与分栏" },
    { id: "tools", label: "工具与截图" },
  ];

  const HK_ACTIONS = [
    // 文件与标签（9）
    { id: "file.new", cat: "file", label: "新建标签页", def: "Ctrl+N", scope: "global", run: () => newFile() },
    { id: "file.open", cat: "file", label: "打开文件", def: "Ctrl+O", scope: "global", run: () => openDialog() },
    { id: "file.save", cat: "file", label: "保存当前标签", def: "Ctrl+S", scope: "global", run: () => saveFile(false) },
    { id: "file.saveAs", cat: "file", label: "另存为副本", def: "Ctrl+Shift+S", scope: "global", run: () => saveFile(true) },
    { id: "app.saveAll", cat: "file", label: "保存全部已修改标签", def: "", scope: "global", run: () => saveAllTabs() },
    { id: "tab.close", cat: "file", label: "关闭当前标签", def: "Ctrl+W", scope: "global", run: () => closeTab(activeTabId) },
    { id: "tab.closeAll", cat: "file", label: "关闭全部标签", def: "Ctrl+Shift+W", scope: "global", run: () => requestCloseTabs(tabs.map((t) => t.id)) },
    { id: "tab.next", cat: "file", label: "切换到下一个标签", def: "Ctrl+Tab", scope: "global", run: () => cycleTab(1) },
    { id: "tab.prev", cat: "file", label: "切换到上一个标签", def: "Ctrl+Shift+Tab", scope: "global", run: () => cycleTab(-1) },
    // 查找与跳转（6）
    { id: "find.bar", cat: "find", label: "打开查找栏", def: "Ctrl+F", scope: "global", run: () => openFindbar() },
    { id: "find.replace", cat: "find", label: "打开替换", def: "Ctrl+H", scope: "global", run: () => { openFindbar(); setTimeout(() => $("replace-input").focus(), 20); } },
    { id: "find.next", cat: "find", label: "下一个匹配项", def: "F3", scope: "global", run: () => computeFindMatches(false).then((ok) => { if (ok) selectMatch(state.findIndex + 1); }) },
    { id: "find.prev", cat: "find", label: "上一个匹配项", def: "Shift+F3", scope: "global", run: () => computeFindMatches(false).then((ok) => { if (ok) selectMatch(state.findIndex - 1); }) },
    { id: "find.multi", cat: "find", label: "跨文件查找结果列表", def: "Ctrl+Alt+F", scope: "global", run: () => { openFindbar(); runMultiFind(); } },
    { id: "goto.line", cat: "find", label: "跳转到指定行", def: "Ctrl+G", scope: "editor", run: () => jumpToLinePrompt() },
    // 编辑与代码（5）
    { id: "edit.comment", cat: "edit", label: "切换行注释", def: "Ctrl+/", scope: "editor", run: () => toggleLineComment() },
    { id: "edit.dupLine", cat: "edit", label: "复制当前行到下一行", def: "Ctrl+D", scope: "editor", run: () => duplicateCurrentLine() },
    { id: "fmt.current", cat: "edit", label: "按当前语言格式化", def: "Ctrl+Shift+F", scope: "editor", run: () => formatCurrentDoc() },
    { id: "fmt.json", cat: "edit", label: "格式化 JSON", def: "Ctrl+Alt+J", scope: "editor", run: () => runTool("json", "format") },
    { id: "view.invisible", cat: "edit", label: "显示所有字符", def: "Ctrl+Alt+U", scope: "global", run: () => toggleInvisibleMode() },
    { id: "fold.toggle", cat: "edit", label: "折叠/展开当前代码层级", def: "Ctrl+Alt+O", scope: "editor", run: () => toggleFoldCurrent() },
    { id: "fold.all", cat: "edit", label: "全部折叠", def: "", scope: "editor", run: () => foldAllCode() },
    { id: "fold.unfoldAll", cat: "edit", label: "全部展开代码折叠", def: "", scope: "editor", run: () => unfoldAllCode() },
    // Markdown 文字（9）
    { id: "md.bold", cat: "md1", label: "加粗", def: "Ctrl+B", scope: "editor", run: () => execCmd("bold") },
    { id: "md.italic", cat: "md1", label: "斜体", def: "Ctrl+I", scope: "editor", run: () => execCmd("italic") },
    { id: "md.boldItalic", cat: "md1", label: "粗斜体", def: "Ctrl+Alt+B", scope: "editor", run: () => execCmd("bolditalic") },
    { id: "md.strike", cat: "md1", label: "删除线", def: "Ctrl+Shift+X", scope: "editor", run: () => execCmd("strike") },
    { id: "md.code", cat: "md1", label: "行内代码", def: "Ctrl+E", scope: "editor", run: () => execCmd("code") },
    { id: "md.h1", cat: "md1", label: "一级标题 H1", def: "Ctrl+Alt+1", scope: "editor", run: () => execCmd("h1") },
    { id: "md.h2", cat: "md1", label: "二级标题 H2", def: "Ctrl+Alt+2", scope: "editor", run: () => execCmd("h2") },
    { id: "md.h3", cat: "md1", label: "三级标题 H3", def: "Ctrl+Alt+3", scope: "editor", run: () => execCmd("h3") },
    { id: "md.h4", cat: "md1", label: "四级标题 H4", def: "Ctrl+Alt+4", scope: "editor", run: () => execCmd("h4") },
    // Markdown 块插入（8）
    { id: "md.codeblock", cat: "md2", label: "围栏代码块", def: "Ctrl+Shift+C", scope: "editor", run: () => execCmd("codeblock") },
    { id: "md.quote", cat: "md2", label: "引用块", def: "Ctrl+Shift+.", scope: "editor", run: () => execCmd("quote") },
    { id: "md.link", cat: "md2", label: "插入超链接", def: "Ctrl+K", scope: "editor", run: () => execCmd("link") },
    { id: "md.image", cat: "md2", label: "插入本地图片", def: "Ctrl+Shift+I", scope: "editor", run: () => execCmd("image") },
    { id: "md.ul", cat: "md2", label: "无序列表", def: "Ctrl+Shift+L", scope: "editor", run: () => execCmd("ul") },
    { id: "md.ol", cat: "md2", label: "有序列表", def: "Ctrl+Shift+O", scope: "editor", run: () => execCmd("ol") },
    { id: "md.task", cat: "md2", label: "任务列表", def: "Ctrl+Shift+T", scope: "editor", run: () => execCmd("task") },
    { id: "md.table", cat: "md2", label: "插入表格", def: "", scope: "editor", run: () => execCmd("table") },
    // 视图与分栏（6）
    { id: "view.mdEdit", cat: "view", label: "Markdown 纯编辑视图", def: "Ctrl+1", scope: "global", when: () => state.lang === "markdown", run: () => setMdView("edit") },
    { id: "view.mdSplit", cat: "view", label: "Markdown 分屏预览", def: "Ctrl+2", scope: "global", when: () => state.lang === "markdown", run: () => setMdView("split") },
    { id: "view.mdPreview", cat: "view", label: "Markdown 纯预览", def: "Ctrl+3", scope: "global", when: () => state.lang === "markdown", run: () => setMdView("preview") },
    { id: "tool.splitTabs", cat: "view", label: "开启/关闭并排对照窗格", def: "", scope: "global", run: () => { if (state.secOpen) closeSecondaryPane(); else openSecondaryPane("row"); } },
    { id: "tool.diff", cat: "view", label: "开启/关闭文档差异对比", def: "", scope: "global", run: () => openDiffView() },
    { id: "view.outline", cat: "view", label: "展开/折叠大纲目录", def: "", scope: "global", when: () => state.lang === "markdown", run: () => { state.outlineManualHidden = !$("outline-pane").classList.contains("hidden"); syncOutlineUI(); } },
    { id: "view.zoomIn", cat: "view", label: "放大界面", def: "Ctrl+=", scope: "global", run: () => zoomByStep(1) },
    { id: "view.zoomOut", cat: "view", label: "缩小界面", def: "Ctrl+-", scope: "global", run: () => zoomByStep(-1) },
    { id: "view.zoomReset", cat: "view", label: "重置界面缩放为 100%", def: "Ctrl+0", scope: "global", run: () => applyUiZoom(1, true, true) },
    // 工具与截图（5）
    { id: "shot.region", cat: "tools", label: "区域截图", def: "Ctrl+Shift+A", scope: "global", run: () => startRegionScreenshot() },
    { id: "tool.csv", cat: "tools", label: "CSV 表格视图切换", def: "", scope: "global", run: () => { if (state.csv && state.csv.active) $("csv-to-source").click(); else openCsvTable(false); } },
    { id: "tool.jtree", cat: "tools", label: "JSON 树视图切换", def: "", scope: "global", run: () => { if (state.jtree && state.jtree.active) $("jt-close").click(); else openJsonTree(); } },
    { id: "tool.formatJsonAlt", cat: "tools", label: "JSON 语法校验", def: "", scope: "editor", run: () => runTool("json", "validate") },
    { id: "help.open", cat: "tools", label: "打开使用说明", def: "F1", scope: "global", run: () => $("help-modal").classList.add("open") },
  ];

  const HK_BY_ID = {};
  HK_ACTIONS.forEach((a) => { HK_BY_ID[a.id] = a; });

  function effectiveHotkey(actionId) {
    const ov = state.hotkeyOverrides || {};
    if (Object.prototype.hasOwnProperty.call(ov, actionId)) return ov[actionId];
    return HK_BY_ID[actionId] ? HK_BY_ID[actionId].def : "";
  }

  function rebuildHotkeyMap() {
    const map = {};
    HK_ACTIONS.forEach((a) => {
      const combo = effectiveHotkey(a.id);
      if (combo) map[combo] = a.id;
    });
    state.hotkeyMap = map;
    refreshHotkeyTitles();
  }

  function refreshHotkeyTitles() {
    const setT = (id, base, actionId) => {
      const el = $(id);
      if (!el) return;
      const hk = effectiveHotkey(actionId);
      el.title = base + (hk ? ` (${hk})` : "");
    };
    setT("btn-new", "新建独立标签页", "file.new");
    setT("btn-open", "打开文件（可多选）", "file.open");
    setT("btn-save", "保存当前标签", "file.save");
    setT("btn-saveas", "另存为副本", "file.saveAs");
    setT("btn-find", "查找与替换（点一次开，再点一次关）", "find.bar");
    setT("btn-invisible", "不可见字符显示选项菜单（快捷键一键全开/全关）", "view.invisible");
    setT("btn-fold-menu", "语法层级折叠菜单（行号右侧小三角单独折叠）", "fold.toggle");
  }

  function formatComboDisplay(combo) {
    if (!combo) return "未绑定";
    return combo.split("+").map((p) => p.trim()).filter(Boolean).join(" + ");
  }

  function comboFromEvent(ev) {
    const k = ev.key;
    if (k === "Control" || k === "Shift" || k === "Alt" || k === "Meta" || k === "AltGraph" || k === "CapsLock" || k === "NumLock") return null;
    const parts = [];
    if (ev.ctrlKey) parts.push("Ctrl");
    if (ev.altKey) parts.push("Alt");
    if (ev.shiftKey) parts.push("Shift");
    if (ev.metaKey) parts.push("Meta");
    let keyName = "";
    if (k === " ") keyName = "Space";
    else if (/^F([1-9]|1[0-2])$/.test(k)) keyName = k;
    else if (k === "PrintScreen") keyName = "PrintScreen";
    else if (k.length === 1) keyName = k.toUpperCase();
    else keyName = k.charAt(0).toUpperCase() + k.slice(1);
    if (!parts.length) {
      // 无修饰键时只允许功能键 F1-F12 / PrintScreen
      if (!/^F([1-9]|1[0-2])$/.test(keyName) && keyName !== "PrintScreen") return null;
    }
    if (keyName === "Escape" || keyName === "Tab" && parts.length === 0) return null;
    parts.push(keyName);
    return parts.join("+");
  }

  function runAction(actionId) {
    const a = HK_BY_ID[actionId];
    if (!a) return false;
    if (a.when && !a.when()) return false;
    try { a.run(); } catch (e) { toast("执行动作异常：" + (e && e.message || e), true); }
    return true;
  }

  // ---------- 快捷键配置弹窗（左侧分类导航 + 右侧紧凑列表，绝不整窗一长串滚动） ----------
  function openHotkeysModal() {
    state.hkActiveCat = state.hkActiveCat || "file";
    state.capturingHotkeyId = null;
    $("hk-conflict-bar").style.display = "none";
    $("hk-search").value = "";
    $("hk-status").classList.remove("recording");
    setDefaultHkStatus();
    $("hotkeys-modal").classList.add("open");
    renderHotkeyModal();
  }

  function closeHotkeysModal() {
    state.capturingHotkeyId = null;
    state.pendingHotkeyConflict = null;
    $("hk-conflict-bar").style.display = "none";
    $("hk-status").classList.remove("recording");
    $("hotkeys-modal").classList.remove("open");
  }

  function setDefaultHkStatus() {
    $("hk-status").textContent = "更改即时保存并立即生效；区域截图快捷键全局生效（请勿设为 Ctrl+C/V 等常用组合）。Esc 取消录制、Backspace 清空。";
  }

  async function persistHotkeys() {
    rebuildHotkeyMap();
    renderHotkeyModal();
    try { await api().save_hotkeys(state.hotkeyOverrides || {}); } catch (_) {}
  }

  function setHotkeyOverride(actionId, combo) {
    state.hotkeyOverrides = state.hotkeyOverrides || {};
    const def = HK_BY_ID[actionId] ? HK_BY_ID[actionId].def : "";
    if (combo === def) delete state.hotkeyOverrides[actionId];
    else state.hotkeyOverrides[actionId] = combo;
    return persistHotkeys();
  }

  function renderHotkeyModal() {
    const catsEl = $("hk-cats");
    catsEl.innerHTML = "";
    const query = ($("hk-search").value || "").trim().toLowerCase();
    HK_CATS.forEach((c) => {
      const cnt = HK_ACTIONS.filter((a) => a.cat === c.id).length;
      const b = document.createElement("button");
      b.className = "hk-cat-btn" + (!query && state.hkActiveCat === c.id ? " active" : "");
      b.setAttribute("data-hk-cat", c.id);
      b.innerHTML = `<span>${escapeHtml(c.label)}</span><span class="hk-cat-cnt">${cnt}</span>`;
      b.addEventListener("click", () => {
        if (state.capturingHotkeyId) endHotkeyCapture();
        state.hkActiveCat = c.id;
        $("hk-search").value = "";
        renderHotkeyModal();
      });
      catsEl.appendChild(b);
    });

    let items = HK_ACTIONS;
    if (query) {
      items = HK_ACTIONS.filter((a) => a.label.toLowerCase().includes(query) || effectiveHotkey(a.id).toLowerCase().includes(query) || a.id.toLowerCase().includes(query));
    } else {
      items = HK_ACTIONS.filter((a) => a.cat === state.hkActiveCat);
    }

    const listEl = $("hk-list");
    listEl.innerHTML = "";
    if (!items.length) {
      const emp = document.createElement("div");
      emp.className = "hk-empty"; emp.textContent = "没有匹配该关键词的快捷键动作";
      listEl.appendChild(emp);
      return;
    }

    items.forEach((a) => {
      const isRec = state.capturingHotkeyId === a.id;
      const row = document.createElement("div");
      row.className = "hk-row" + (isRec ? " recording" : "");
      row.setAttribute("data-hk-id", a.id);

      const lbl = document.createElement("div");
      lbl.className = "hk-row-label";
      lbl.textContent = a.label;
      if (a.id === "shot.region") {
        const gtag = document.createElement("span");
        gtag.className = "hk-global-tag";
        gtag.textContent = "系统全局";
        gtag.title = "已注册到 Windows 系统全局快捷键：最小化、在其它软件中、最小化到托盘时都生效";
        lbl.appendChild(gtag);
      }
      if (query) {
        const mini = document.createElement("span");
        mini.className = "hk-cat-mini";
        mini.textContent = (HK_CATS.find((c) => c.id === a.cat) || {}).label || "";
        lbl.appendChild(mini);
      }

      const curCombo = effectiveHotkey(a.id);
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "hk-key-pill" + (!curCombo ? " unset" : "");
      pill.textContent = isRec ? "请直接按下新组合键…" : formatComboDisplay(curCombo);
      pill.title = "点击修改此快捷键";
      pill.addEventListener("click", () => beginHotkeyCapture(a.id));

      const ops = document.createElement("div");
      ops.className = "hk-row-ops";
      const modBtn = document.createElement("button");
      modBtn.className = "btn bordered"; modBtn.textContent = isRec ? "取消" : "修改";
      modBtn.addEventListener("click", () => {
        if (state.capturingHotkeyId === a.id) { endHotkeyCapture(); setDefaultHkStatus(); }
        else beginHotkeyCapture(a.id);
      });
      const rstBtn = document.createElement("button");
      rstBtn.className = "btn bordered hk-reset-one"; rstBtn.textContent = "默认";
      rstBtn.title = "恢复此动作默认快捷键：" + (a.def || "未绑定");
      rstBtn.addEventListener("click", async () => {
        if (state.capturingHotkeyId) endHotkeyCapture();
        await setHotkeyOverride(a.id, a.def || "");
        $("hk-status").classList.remove("recording");
        $("hk-status").textContent = `「${a.label}」已恢复默认快捷键（${a.def || "未绑定"}）`;
      });
      ops.appendChild(modBtn); ops.appendChild(rstBtn);
      row.appendChild(lbl); row.appendChild(pill); row.appendChild(ops);
      listEl.appendChild(row);
    });
  }

  function beginHotkeyCapture(actionId) {
    if (!HK_BY_ID[actionId]) return;
    state.capturingHotkeyId = actionId;
    state.pendingHotkeyConflict = null;
    $("hk-conflict-bar").style.display = "none";
    $("hk-search").value = ""; // 避免录制时列表被搜索词隐藏
    const a = HK_BY_ID[actionId];
    $("hk-status").classList.add("recording");
    $("hk-status").textContent = `正在录制「${a.label}」：请直接按下新组合键（如 Ctrl+Shift+P），Backspace 清空，Esc 取消`;
    renderHotkeyModal();
  }

  function endHotkeyCapture() {
    state.capturingHotkeyId = null;
    state.pendingHotkeyConflict = null;
    $("hk-conflict-bar").style.display = "none";
    $("hk-status").classList.remove("recording");
  }

  function applyHotkeyCaptureResult(actionId, combo) {
    endHotkeyCapture();
    setHotkeyOverride(actionId, combo).then(() => {
      const a = HK_BY_ID[actionId];
      renderHotkeyModal();
      $("hk-status").classList.remove("recording");
      $("hk-status").textContent = combo
        ? `已保存并生效：「${a.label}」快捷键 = ${formatComboDisplay(combo)}`
        : `已清空：「${a.label}」不再绑定快捷键`;
    });
  }

  function handleHotkeyCaptureKey(ev) {
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.isComposing || ev.keyCode === 229) return;
    const actionId = state.capturingHotkeyId;
    if (!actionId) return;
    if (ev.key === "Escape") {
      if (state.pendingHotkeyConflict) { state.pendingHotkeyConflict = null; $("hk-conflict-bar").style.display = "none"; }
      endHotkeyCapture();
      setDefaultHkStatus();
      renderHotkeyModal();
      return;
    }
    if (state.pendingHotkeyConflict) return; // 冲突提示显示中，先点按钮选择处理方式
    if (ev.key === "Backspace" && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey) {
      applyHotkeyCaptureResult(actionId, "");
      return;
    }
    const combo = comboFromEvent(ev);
    if (!combo) {
      $("hk-status").textContent = "请按下包含 Ctrl 或 Alt 的组合键，或直接按 F1–F12 / PrintScreen（Esc 取消录制）";
      return;
    }
    // 冲突检查
    let conflictId = null;
    for (const a of HK_ACTIONS) {
      if (a.id !== actionId && effectiveHotkey(a.id) === combo) { conflictId = a.id; break; }
    }
    if (conflictId) {
      state.pendingHotkeyConflict = { actionId, combo, conflictId };
      $("hk-conflict-text").textContent = `组合「${formatComboDisplay(combo)}」已被「${HK_BY_ID[conflictId].label}」占用。点「覆盖绑定」将把该组合分配给当前动作，并清空原动作的绑定。`;
      $("hk-conflict-bar").style.display = "flex";
      return;
    }
    applyHotkeyCaptureResult(actionId, combo);
  }

  async function startRegionScreenshot() {
    const r = await api().start_screenshot();
    if (r && r.ok === false) toast(r.error || "启动截图失败", true);
  }

  function initHotkeysPrivacyScreenshotFeatures() {
    // 录制态键盘捕获（capture 阶段拦截，保证按 Ctrl+S 等不会触发真实动作）
    window.addEventListener("keydown", (ev) => {
      if (state.capturingHotkeyId) handleHotkeyCaptureKey(ev);
    }, true);

    $("btn-hotkeys").addEventListener("click", openHotkeysModal);
    $("hk-search").addEventListener("input", () => renderHotkeyModal());
    $("hk-reset-all").addEventListener("click", async () => {
      endHotkeyCapture();
      const ok = await showModal({
        title: "恢复默认快捷键",
        bodyHtml: "<p>确定把所有自定义快捷键恢复为出厂默认吗？</p>",
        buttons: [
          { label: "恢复默认", value: "yes", kind: "primary" },
          { label: "取消", value: "cancel", kind: "bordered" },
        ],
      });
      if (ok !== "yes") return;
      state.hotkeyOverrides = {};
      await persistHotkeys();
      $("hk-status").textContent = "已全部恢复为出厂默认快捷键。";
    });
    // 冲突条三个按钮
    $("hk-conflict-overwrite").addEventListener("click", async () => {
      const pc = state.pendingHotkeyConflict;
      if (!pc) return;
      // 把冲突动作置为空绑定（记录覆盖），再把新组合配给目标动作
      if (!state.hotkeyOverrides) state.hotkeyOverrides = {};
      state.hotkeyOverrides[pc.conflictId] = "";
      state.hotkeyOverrides[pc.actionId] = pc.combo;
      await persistHotkeys();
      const targetLabel = HK_BY_ID[pc.actionId].label;
      endHotkeyCapture();
      $("hk-status").textContent = `已覆盖绑定：「${targetLabel}」使用 ${formatComboDisplay(pc.combo)}（原占用动作已清空绑定）`;
      renderHotkeyModal();
    });
    $("hk-conflict-retry").addEventListener("click", () => {
      state.pendingHotkeyConflict = null;
      $("hk-conflict-bar").style.display = "none";
    });
    $("hk-conflict-cancel").addEventListener("click", () => {
      endHotkeyCapture();
      setDefaultHkStatus();
      renderHotkeyModal();
    });
    // 弹窗背景或右上角 X 关闭时清理录制状态
    $("hotkeys-modal").addEventListener("mousedown", (ev) => {
      if (ev.target === $("hotkeys-modal") || ev.target.closest('[data-close-modal="hotkeys-modal"]')) {
        endHotkeyCapture();
      }
    });

    // 隐私独立弹窗入口
    const openPrivacy = async () => {
      try {
        const p = await api().get_prefs();
        if (p) {
          if (typeof p.auto_backup === "boolean") $("set-auto-backup").checked = p.auto_backup;
          if (p.data_dir) { $("data-dir-desc").textContent = p.data_dir; $("set-data-dir-path").textContent = p.data_dir; }
        }
      } catch (_) {}
      $("privacy-modal").classList.add("open");
    };
    $("btn-privacy").addEventListener("click", openPrivacy);


    // 关闭窗口行为设置
    $("set-close-action").addEventListener("change", async (e) => {
      const val = e.target.value === "tray" ? "tray" : "exit";
      const r = await api().set_pref("closeAction", val);
      if (r && r.ok) toast(val === "tray" ? "已设置：点 × 最小化到托盘" : "已设置：点 × 直接退出");
    });

    // 编辑器 Ctrl+V 粘贴剪贴板图片：安全保存到 images/ 并在 Markdown 中插入引用（剪贴板仍保留图片供外部软件粘贴）
    editor.addEventListener("paste", (ev) => {
      if (state.mode !== "edit") return;
      const cd = ev.clipboardData;
      if (!cd) return;
      let imgFile = null;
      if (cd.files && cd.files.length) {
        for (const f of cd.files) { if (f.type && f.type.indexOf("image/") === 0) { imgFile = f; break; } }
      }
      if (!imgFile && cd.items) {
        for (const it of cd.items) { if (it.type && it.type.indexOf("image/") === 0) { imgFile = it.getAsFile(); break; } }
      }
      if (!imgFile) return; // 普通文本粘贴走默认行为
      ev.preventDefault();
      const reader = new FileReader();
      reader.onload = async () => {
        const res = await api().save_pasted_image(String(reader.result || ""), state.path || null);
        if (res && res.ok) {
          if (isMarkdownLang(state.lang)) {
            const ref = res.rel || String(res.path || "").replace(/\\/g, "/");
            replaceSelection(`![截图](${ref})`, 0, 0);
            renderPreview(false);
            toast("截图已插入，原图已存至本地");
          } else {
            replaceSelection(String(res.path || ""), 0, 0);
            toast("已保存图片并插入文件路径");
          }
        } else {
          toast((res && res.error) || "保存剪贴板图片失败", true);
        }
      };
      reader.readAsDataURL(imgFile);
    });

    // 接收主进程截图完成事件提示
    state._onScreenshotDoneHook = (w, h) => {
      toast(`截图已复制到剪贴板 · ${w}×${h}`);
    };
  }


  // ---------------- 代码折叠视图控制 + 界面缩放 + 大纲拖拽调宽 ----------------
  let foldCtl = null;
  let foldMarkerRaf = 0;
  let foldMarkerTimer = null;

  function getEditorViewText() {
    return foldCtl ? foldCtl.viewText() : editor.value;
  }

  function scheduleFoldMarkers() {
    if (!foldCtl) return;
    if (foldMarkerTimer) clearTimeout(foldMarkerTimer);
    foldMarkerTimer = setTimeout(() => {
      foldMarkerTimer = null;
      if (foldMarkerRaf) return;
      foldMarkerRaf = requestAnimationFrame(() => { foldMarkerRaf = 0; renderFoldMarkers(); });
    }, 40);
  }

  function renderFoldMarkers() {
    const col = $("fold-col"), inner = $("fold-inner");
    if (!col || !inner) return;
    const canFold = !!(foldCtl && window.OnyxFolding && state.mode === "edit" && !isSpecialViewOpen() &&
      state.lang !== "plain" && !(state.lang === "markdown" && state.mdView === "preview") && editor.value.length <= 1500000);
    syncFoldMenuBtn();
    if (!canFold) {
      col.style.display = "none";
      inner.replaceChildren();
      return;
    }
    col.style.display = "block";
    const isF = foldCtl.isActive();
    const viewLinesCount = getEditorViewText().split("\n").length;
    const visDocIdx = isF ? foldCtl.visDocIdx() : null;
    const lh = stateLineHeight();
    const padTop = parseFloat(getComputedStyle(editor).paddingTop) || 14;
    const scrollT = editor.scrollTop;
    const v0 = Math.max(0, Math.floor(scrollT / lh) - 2);
    const v1 = Math.min(viewLinesCount - 1, Math.ceil((scrollT + editor.clientHeight) / lh) + 2);
    const cands = foldCtl.candidateMap();
    const fmap = foldCtl.foldedMap();
    const frag = document.createDocumentFragment();
    for (let v = v0; v <= v1; v++) {
      const dl = visDocIdx ? visDocIdx[v] : v;
      const collapsed = fmap.has(dl);
      if (!collapsed && !cands.has(dl)) continue;
      const endLine = collapsed ? fmap.get(dl) : cands.get(dl);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "fold-tri" + (collapsed ? " collapsed" : "");
      b.setAttribute("data-doc-line", String(dl));
      b.textContent = collapsed ? "▸" : "▾";
      b.style.top = Math.round(padTop + v * lh) + "px";
      b.style.height = Math.max(16, lh - 1) + "px";
      b.title = collapsed
        ? `点击展开第 ${dl + 1}–${endLine + 1} 行（已隐藏 ${endLine - dl} 行）`
        : `点击折叠第 ${dl + 1}–${endLine + 1} 行（收起后下面 ${endLine - dl} 行隐藏，原文不改动）`;
      b.tabIndex = -1;
      frag.appendChild(b);
    }
    inner.replaceChildren(frag);
    inner.style.transform = `translateY(${-scrollT}px)`;
    updateGutter();
  }

  function syncFoldMenuBtn() {
    const btn = $("btn-fold-menu");
    if (!btn) return;
    const n = foldCtl ? foldCtl.foldedCount() : 0;
    btn.classList.toggle("toggle-on", n > 0);
    btn.title = n > 0
      ? `当前有 ${n} 处折叠生效（原文完整保留，点「全部展开」恢复全部显示）`
      : "语法层级折叠：点击行号右侧 ▾/▸ 单独折叠，空块与占位符不强折";
  }

  function toggleFoldCurrent() {
    if (!foldCtl || state.mode !== "edit" || isSpecialViewOpen()) { toast("请先切换到普通源码编辑视图再使用代码折叠"); return; }
    const ok = foldCtl.toggleCurrent();
    if (!ok) toast("当前位置没有可折叠的层级");
    else { renderHighlight(); renderFoldMarkers(); }
  }
  function foldAllCode() {
    if (!foldCtl || state.mode !== "edit" || isSpecialViewOpen()) { toast("请先切换到普通源码编辑视图"); return; }
    const n = foldCtl.foldAll();
    if (n > 0) { renderHighlight(); renderFoldMarkers(); toast(`已折叠 ${n} 个代码块`); }
    else toast("当前文档没有可折叠的多行语法块");
  }
  function unfoldAllCode() {
    if (!foldCtl) return;
    const had = foldCtl.foldedCount();
    foldCtl.clearFolds();
    renderHighlight(); renderFoldMarkers();
    if (had > 0) toast(`已全部展开`);
  }

  function applyUiZoom(val, persist, showTip) {
    const presets = [0.8, 0.9, 1, 1.1, 1.25, 1.35, 1.5];
    let z = parseFloat(val);
    if (!Number.isFinite(z)) z = 1;
    z = Math.min(1.6, Math.max(0.8, Math.round(z * 100) / 100));
    state.uiZoom = z;
    try { if (window.mojianBridge && window.mojianBridge.setZoom) window.mojianBridge.setZoom(z); } catch (_) {}
    const sel = $("set-ui-zoom");
    if (sel) {
      const near = presets.find((p) => Math.abs(p - z) < 0.02);
      sel.value = near !== undefined ? String(near) : "1";
    }
    if (persist) savePrefDebounced("uiZoom", z);
    if (showTip) toast(`界面缩放：${Math.round(z * 100)}%`);
    scheduleFoldMarkers();
  }

  function zoomByStep(dir) {
    const steps = [0.8, 0.9, 1, 1.1, 1.25, 1.35, 1.5];
    const cur = state.uiZoom || 1;
    let target;
    if (dir > 0) target = steps.find((s) => s > cur + 0.01) || 1.6;
    else target = [...steps].reverse().find((s) => s < cur - 0.01) || 0.8;
    applyUiZoom(target, true, true);
  }

  function applyOutlineWidth(px, persist) {
    let w = Math.round(parseInt(px, 10) || 232);
    w = Math.min(480, Math.max(160, w));
    state.outlineWidth = w;
    const pane = $("outline-pane");
    if (pane) pane.style.width = w + "px";
    if (persist) savePrefDebounced("outlineWidth", w);
  }

  function initCodeFoldingFeatures() {
    if (!window.OnyxFolding || foldCtl) return;
    const made = window.OnyxFolding.createController(editor, {
      getLang: () => state.lang,
      onViewChanged: () => {
        syncOverlayScroll();
        renderFoldMarkers();
      },
      onModelEdited: () => {
        syncOverlayScroll();
        renderFoldMarkers();
      },
    });
    foldCtl = made.controller;
    // 必须在 bindEvents() 注册 afterEdit 之前注册，保证用户输入先同步进完整原文模型，再由 afterEdit 触发高亮/预览/快照
    editor.addEventListener("input", () => { made.onNativeInput(); });

    const inner = $("fold-inner");
    if (inner) {
      inner.addEventListener("mousedown", (ev) => { ev.preventDefault(); });
      inner.addEventListener("click", (ev) => {
        const b = ev.target.closest(".fold-tri");
        if (!b) return;
        ev.preventDefault();
        ev.stopPropagation();
        const dl = parseInt(b.getAttribute("data-doc-line"), 10);
        if (Number.isFinite(dl) && foldCtl.toggleAtDocLine(dl)) { renderHighlight(); renderFoldMarkers(); }
      });
    }
    $("mb-fold-cur").addEventListener("click", () => { closeAllDropdowns(); toggleFoldCurrent(); });
    $("mb-fold-all").addEventListener("click", () => { closeAllDropdowns(); foldAllCode(); });
    $("mb-unfold-all").addEventListener("click", () => { closeAllDropdowns(); unfoldAllCode(); });

    // 编辑器滚动时刷新可见折叠三角位置
    editor.addEventListener("scroll", () => { scheduleFoldMarkers(); }, { passive: true });
    window.addEventListener("resize", () => { scheduleFoldMarkers(); });

    // 界面缩放设置下拉
    const uzSel = $("set-ui-zoom");
    if (uzSel) uzSel.addEventListener("change", (e) => applyUiZoom(parseFloat(e.target.value), true, true));

    // 大纲右缘拖拽调宽（持久化到 outlineWidth 偏好）
    const rz = $("outline-resizer"), pane = $("outline-pane");
    if (rz && pane) {
      let dragInfo = null;
      const onMove = (ev) => {
        if (!dragInfo) return;
        applyOutlineWidth(dragInfo.w0 + (ev.clientX - dragInfo.x0), false);
      };
      const onUp = () => {
        if (!dragInfo) return;
        dragInfo = null;
        rz.classList.remove("dragging");
        savePrefDebounced("outlineWidth", state.outlineWidth);
        window.removeEventListener("mousemove", onMove, true);
        window.removeEventListener("mouseup", onUp, true);
      };
      rz.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        dragInfo = { x0: ev.clientX, w0: pane.getBoundingClientRect().width };
        rz.classList.add("dragging");
        window.addEventListener("mousemove", onMove, true);
        window.addEventListener("mouseup", onUp, true);
      });
    }
  }

  // ---------------- 初始化 ----------------
  async function init() {
    if (state.initialized || !initRpcListener()) return;
    state.initialized = true;
    configureMarked();
    initCodeFoldingFeatures();
    bindEvents();
    bindCrashBannerEvents();
    initExtendedFeatures();
    initHotkeysPrivacyScreenshotFeatures();
    populateLangSelect("markdown");

    state._applyingPrefs = true; // 启动阶段的本地兜底默认值只用于首屏防闪烁，绝不回写后端偏好
    try {
      const inv0 = localStorage.getItem("mojian.invisible") === "1";
      state.invOpts = { spaceTab: inv0, newline: inv0, nonPrint: inv0, ctrlUnicode: inv0 };
      state.showInvisible = inv0;
      const savedTheme = localStorage.getItem("mojian.theme");
      const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
      applyTheme(savedTheme || (prefersDark ? "dark" : "light"));
      const fs = localStorage.getItem("mojian.fontSize");
      if (fs) applyFontSize(fs);
      else applyFontSize(14);
      applyWrap(localStorage.getItem("mojian.wrap") === "1");
    } catch (_) { applyFontSize(14); } finally { state._applyingPrefs = false; }

    const initRes = await api().get_initial();
    if (initRes && initRes.prefs) {
      applyPrefsFromBackend(initRes.prefs);
      if (initRes.prefs.data_dir_warning) setTimeout(() => toast(initRes.prefs.data_dir_warning, true), 800);
    }
    try { state.hotkeyOverrides = (await api().get_hotkeys()) || {}; } catch (_) { state.hotkeyOverrides = {}; }
    rebuildHotkeyMap();
    const seenWelcome = !!(initRes && initRes.prefs && initRes.prefs.seenWelcome);
    if (initRes && initRes.file) applyFileInfo(initRes.file);
    else if (initRes && initRes.big) applyBigInfo(initRes.big);
    else {
      state.loading = true;
      editor.value = seenWelcome ? "" : [
        "# 欢迎使用 Onyx（黑曜石）",
        "",
        "一款**离线、安全、零外联**的文本 / 代码 / Markdown / 大文件编辑器。",
        "",
        "## 你能直接做什么（无需安装任何插件）",
        "- **Markdown**：实时预览、代码块高亮、大纲目录、任务列表点击勾选回写。",
        "- **40+ 编程语言彩色高亮**：打开 `.py` `.js` `.ts` `.java` `.cpp` `.go` `.rs` `.json` `.xml` `.yaml` `.html` `.sql` 等文件自动着色，也可在顶部「语法」下拉手动选。",
        "- **内置 JSON 工具**：格式化（Ctrl+Alt+J）、压缩、多行文本转义为 JSON 字符串、反转义、精确到行列的语法报错定位。",
        "- **内置 XML 工具**：格式化、压缩、转义与校验（自动拒绝带 DTD 的 XML 防 XXE 攻击）。",
        "- **内置编码工具**：Base64、URL、Unicode(\\uXXXX 与中文互转)、HTML 实体，以及去空行/去重/排序等文本工具。",
        "- **超大文件秒开**：超过 8MB 自动进入「大文件只读模式」（支持到 4GB），分页秒开、跳行、全文流式搜索、导出全部匹配行、GBK 转 UTF-8。",
        "",
        "## 隐私与安全承诺",
        "本软件**不联网、不监听端口、不收集任何数据**；Markdown 经白名单消毒；远程图片一律不加载（可一键复制链接或浏览器查看）；外链确认后才交给系统浏览器打开。",
        "",
        "> 小提示：点击「打开」或直接把文件拖进窗口即可体验；文件后缀不受限，只要不是二进制文件就能作为文本打开。",
        "",
      ].join("\n");
      state.loading = false;
      applyFileInfo({ path: null, ext: seenWelcome ? ".txt" : ".md", content: editor.value, encoding: "utf-8", newline: "CRLF" });
      setDirty(false);
      if (!seenWelcome) { try { await api().set_pref("seenWelcome", true); } catch (_) {} }
    }

    if (initRes && initRes.error) toast(initRes.error, true);

    if (initRes && initRes.recoveryBackup && Array.isArray(initRes.recoveryBackup.tabs) && initRes.recoveryBackup.tabs.length) {
      state.pendingRecoveryBackup = initRes.recoveryBackup;
      showRecoveryBanner(initRes.recoveryBackup.tabs.length, false);
    } else if (initRes && initRes.draft && initRes.draft.content && !initRes.big) {
      const d = initRes.draft;
      const when = d.ts ? new Date(d.ts * 1000).toLocaleString() : "";
      $("draft-text").textContent = `检测到上次未保存的草稿（${when}）。是否恢复？`;
      $("draft-banner").classList.add("open");
    }
    registerInitialTab();
    if (state.mode === "edit" && state.lang === "plain") maybeSuggestLanguageForContent();

    // 多标签定时崩溃快照（每 30 秒静默快照一次本机文件，正常退出时自动清除）
    setInterval(runCrashSnapshotTick, 30000);
    if (initRes && initRes.crashSnapshot && Array.isArray(initRes.crashSnapshot.tabs) && initRes.crashSnapshot.tabs.length) {
      state.pendingCrashSnap = initRes.crashSnapshot;
      const tstr = initRes.crashSnapshot.ts ? new Date(initRes.crashSnapshot.ts * 1000).toLocaleString() : "";
      $("crash-text").textContent = `检测到上次异常退出/未正常关闭时留有 ${initRes.crashSnapshot.tabs.length} 个未保存标签的快照（${tstr}）。是否恢复为新标签页？`;
      $("crash-restore").textContent = `恢复这 ${initRes.crashSnapshot.tabs.length} 个标签`;
      $("crash-banner").classList.add("open");
    }

    setTimeout(() => editor.focus(), 80);
    window.__mojianReady = true;
  }

  window.__openFileByPath = openPath;
  function collectDirtySnapshotItems() {
    const out = [];
    for (const t of tabs) {
      if (t.kind !== "edit") continue;
      if (t.id === activeTabId && state.mode === "edit") {
        if (state.csv && state.csv.active) syncCsvToEditor();
        if (state.dirty && editor.value) out.push({ path: state.path || null, content: editor.value, ext: state.ext || ".txt", encoding: state.encoding, newline: state.newline });
      } else if (t.dirty && t.content) {
        out.push({ path: t.path || null, content: t.content, encoding: t.encoding || "utf-8", newline: t.newline || "CRLF" });
      }
    }
    return out;
  }

  function runCrashSnapshotTick() {
    if (!hasBackendBridge() || state.isCleanQuitting) return;
    try {
      const items = collectDirtySnapshotItems();
      if (items.length) api().save_crash_snapshot(items);
      else api().clear_crash_snapshot();
    } catch (_) {}
  }

  // 绑定崩溃恢复横幅按钮（在 bindEvents 统一入口内调用）
  function bindCrashBannerEvents() {
    $("crash-restore").addEventListener("click", async () => {
      const snap = state.pendingCrashSnap;
      if (!snap || !Array.isArray(snap.tabs)) { $("crash-banner").classList.remove("open"); return; }
      let n = 0;
      for (const s of snap.tabs) {
        if (!s || typeof s.content !== "string") continue;
        const ext = s.path ? "." + String(s.path).split(".").pop().toLowerCase() : (s.ext || ".txt");
        openResultInNewTab({ mode: "edit", file: { path: s.path || null, ext, content: s.content, encoding: s.encoding || "utf-8", newline: s.newline || "CRLF" } });
        setDirty(true);
        n++;
      }
      state.pendingCrashSnap = null;
      try { await api().clear_crash_snapshot(); } catch (_) {}
      $("crash-banner").classList.remove("open");
      toast(`已恢复 ${n} 个未保存标签`);
    });
    $("crash-ignore").addEventListener("click", async () => {
      state.pendingCrashSnap = null;
      try { await api().clear_crash_snapshot(); } catch (_) {}
      $("crash-banner").classList.remove("open");
      toast("已清除崩溃恢复快照");
    });
  }

  // 原生 WebView2 消息桥就绪即初始化（不依赖 pywebview js_api 的 pywebviewready 事件）
  document.addEventListener("DOMContentLoaded", () => {
    init();
  });
})();
