(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const results = [];
  const check = (name, pass, detail) => results.push({ name, pass: !!pass, detail: String(detail == null ? '' : detail).slice(0, 320) });
  const $ = (id) => document.getElementById(id);
  const outDir = '__OUT_DIR__';
  const foldFile = __FOLD_FILE__;
  const shot = async (name) => { console.log('__SHOT__:' + outDir + '/' + name + '.png'); await sleep(550); };

  const rpcPending = new Map();
  let rpcSeq = 1;
  window.mojianBridge.onMessage((m) => { if (m && m.id && rpcPending.has(m.id)) { const r = rpcPending.get(m.id); rpcPending.delete(m.id); r(m); } });
  const rpc = (method, args = []) => new Promise((resolve) => {
    const id = 'b6_' + (++rpcSeq);
    rpcPending.set(id, (m) => resolve(m.ok ? m.result : { ok: false, error: m.error }));
    window.mojianBridge.postMessage({ id, method, args });
  });
  const taProto = HTMLTextAreaElement.prototype;
  const nativeGetVal = (ed) => Object.getOwnPropertyDescriptor(taProto, 'value').get.call(ed);
  const nativeSetVal = (ed, v) => Object.getOwnPropertyDescriptor(taProto, 'value').set.call(ed, v);
  const nativeSetSel = (ed, s, e) => taProto.setSelectionRange.call(ed, s, e);

  const setLang = async (lang) => {
    const ls = $('lang-select');
    ls.value = lang;
    ls.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(250);
  };
  const closeConfirmCancel = async () => {
    if ($('confirm-modal').classList.contains('open')) {
      const b = Array.from(document.querySelectorAll('#cm-foot button')).find((x) => ['取消', '关闭', '确定'].includes(x.textContent.trim()));
      if (b) b.click(); else $('cm-x').click();
      await sleep(200);
    }
  };

  try {
    for (let i = 0; i < 100; i++) { if (window.__mojianReady) break; await sleep(100); }
    await sleep(600);

    // ---------- 1. 代码折叠：三角按钮、空块不强折、编辑与保存绝不丢隐藏行 ----------
    await window.__openFileByPath(foldFile);
    await sleep(600);
    await setLang('javascript');
    const ed = $('editor');
    const origText = ed.value;
    const hiddenSecretLine = 'const SECRET_HIDDEN_TOKEN_42 = 424242;';
    check('测试夹具包含隐藏标记行与多种块类型', origText.includes(hiddenSecretLine), 'origLen=' + origText.length);

    await sleep(300);
    const foldColVisible = $('fold-col').style.display !== 'none';
    const triBtns = document.querySelectorAll('#fold-inner .fold-tri');
    const allExpandedGlyphs = Array.from(triBtns).every((b) => b.textContent === '▾');
    const triLines = Array.from(triBtns).map(b => Number(b.getAttribute('data-doc-line')));
    check('代码折叠栏显示且可折层级（外层函数与内层 if）均有三角，默认展开 ▾', foldColVisible && triBtns.length >= 2 && triLines.includes(0) && triLines.includes(3) && allExpandedGlyphs, `triLines=${triLines.join(',')}`);

    // 空块 `const emptyBox = {};` 所在行不应出现三角
    const lines0 = origText.split('\n');
    const emptyLineIdx = lines0.findIndex((l) => l.includes('const emptyBox = {};'));
    const emptyTriExists = Array.from(triBtns).some((b) => Number(b.getAttribute('data-doc-line')) === emptyLineIdx);
    check('空对象占位符所在行不强折（无折叠三角）', !emptyTriExists, 'emptyLine=' + emptyLineIdx);

    // 点击第一个外层 function 的三角折叠一层
    triBtns[0].click();
    await sleep(350);
    const afterFoldOneText = ed.value;
    const gutterText1 = $('gutter').textContent;
    const collapsedMarkers = document.querySelectorAll('#fold-inner .fold-tri.collapsed');
    check('点击单个小三角折叠后：编辑器完整原文 editor.value 一字未少，行号栏显示跳号真实行号且三角变 ▸',
      afterFoldOneText === origText && gutterText1.split('\n').some((x, i, a) => i > 0 && Number(x) > Number(a[i - 1]) + 1) && collapsedMarkers.length === 1 && collapsedMarkers[0].textContent === '▸',
      `gutter=${gutterText1.slice(0, 40)}`);

    // 再全部折叠看非连续折叠效果，然后在折叠态真实打字编辑并保存到磁盘验证
    $('btn-fold-menu').click(); await sleep(150);
    $('mb-fold-all').click(); await sleep(350);
    const nativeProjLen = nativeGetVal(ed).length;
    check('「全部折叠」后原生可见投影变短但编辑器完整原文仍为全文（隐藏行未删）',
      nativeProjLen < origText.length && ed.value.length === origText.length && ed.value.includes(hiddenSecretLine),
      `projLen=${nativeProjLen}, fullLen=${ed.value.length}`);

    // 在可见投影第一行末尾模拟原生输入 ' // edit_while_folded'（native setRangeText + input 事件，与用户打字同一事件链）
    const firstLineEnd = nativeGetVal(ed).indexOf('\n');
    nativeSetSel(ed, firstLineEnd, firstLineEnd);
    taProto.setRangeText.call(ed, ' // edit_while_folded', firstLineEnd, firstLineEnd, 'end');
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(450);
    const docAfterTyped = ed.value;
    check('折叠状态下在可见行打字后：新增文字与所有原本隐藏的行全部同时存在于完整原文中',
      docAfterTyped.includes('edit_while_folded') && docAfterTyped.includes(hiddenSecretLine) && docAfterTyped.length === origText.length + ' // edit_while_folded'.length,
      `len=${docAfterTyped.length} (expect ${origText.length + ' // edit_while_folded'.length})`);

    // 折叠未展开状态下直接 Ctrl+S 保存当前文件，再从后端读磁盘校验全文完整落盘
    await shot('b6_01_folded_editor_gutter');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
    await sleep(1200);
    const diskRead = await rpc('read_for_compare', [foldFile]);
    check('保持折叠状态按 Ctrl+S 保存：磁盘文件包含全部原始隐藏行 + 新编辑文字（绝不保存截断投影）',
      diskRead && diskRead.ok && diskRead.file && diskRead.file.content.includes(hiddenSecretLine) && diskRead.file.content.includes('edit_while_folded') && diskRead.file.content.length === docAfterTyped.length,
      `diskLen=${diskRead && diskRead.file ? diskRead.file.content.length : 'n/a'}`);

    // 全部展开
    unfoldByButton: {
      $('btn-fold-menu').click(); await sleep(150);
      $('mb-unfold-all').click(); await sleep(350);
      break unfoldByButton;
    }
    check('「全部展开」后原生可见内容与完整文档 100% 一致且没有残留折叠三角激活态',
      nativeGetVal(ed) === ed.value && !$('btn-fold-menu').classList.contains('toggle-on'), 'len=' + nativeGetVal(ed).length);

    // 重新折叠后再测试跳转到隐藏行自动展开 + 选区偏移一致性
    foldCtlRefold: {
      $('btn-fold-menu').click(); await sleep(150);
      $('mb-fold-all').click(); await sleep(250);
      break foldCtlRefold;
    }
    const secretLineNo = ed.value.split('\n').findIndex((l) => l.includes('SECRET_HIDDEN_TOKEN_42')) + 1;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', ctrlKey: true, bubbles: true, cancelable: true }));
    await sleep(400);
    const im = $('im-input');
    im.value = String(secretLineNo);
    $('im-ok').click();
    await sleep(450);
    const cursorStatus = $('status-cursor').textContent;
    const selLineNow = ed.value.slice(0, ed.selectionStart).split('\n').length;
    check('折叠状态下跳转到隐藏行：自动展开包含该行的折叠并把光标准确落到真实目标行',
      cursorStatus.includes(`行 ${secretLineNo}，`) && selLineNow === secretLineNo, cursorStatus + ' selLine=' + selLineNow);

    // ---------- 2. 远程图片彻底零联网与 XSS/样式外链防护 ----------
    await setLang('markdown');
    ed.value = '# 图片测试\n\n![远程](https://example.invalid/track_pixel.png)\n\n<img src="https://example.invalid/raw.png">\n\n<div style="background-image:url(https://example.invalid/bg.png)">hi</div>';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(600);
    const previewImgs = Array.from($('preview').querySelectorAll('img'));
    const cspMeta = document.querySelector('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    check('CSP img-src 已收紧为仅 data:/blob:（禁止 http/https 图片网络请求）',
      /img-src data: blob:;/.test(cspMeta) && !cspMeta.includes('img-src data: https:'), cspMeta.match(/img-src[^;]+;/)?.[0]);
    check('Markdown 远程图与手写 HTML 远程 img 均无网络 src，只出现本地安全占位按钮',
      $('preview').querySelectorAll('button.remote-img-ph').length === 1 && previewImgs.every((im) => !/^https?:/i.test(im.getAttribute('src') || '')), 'previewImgs=' + previewImgs.length);
    const phBtn = $('preview').querySelector('button.remote-img-ph');
    if (phBtn) phBtn.click();
    await sleep(300);
    check('点击远程图占位按钮弹出零联网说明框（可复制链接/浏览器查看，而非直接加载图片）',
      $('confirm-modal').classList.contains('open') && $('cm-title').textContent.includes('远程图片已拦截') && $('preview').querySelectorAll('img[src^="http"]').length === 0, $('cm-title').textContent);
    await closeConfirmCancel();

    // ---------- 3. 弹窗互斥队列：并发两次触发「恢复默认快捷键」依次弹出并都能正常 resolve ----------
    $('btn-hotkeys').click(); await sleep(250);
    $('hk-reset-all').click();
    await sleep(120);
    $('hk-reset-all').click(); // 在第一个确认框未关时并发第二次调用 showModal
    await sleep(250);
    const firstQTitle = $('cm-title').textContent;
    await closeConfirmCancel();
    await sleep(350);
    const secondQAppeared = $('confirm-modal').classList.contains('open') && $('cm-title').textContent === firstQTitle;
    await closeConfirmCancel();
    await sleep(250);
    check('并发触发两个确认弹窗时进入 FIFO 队列依次弹出，前一个取消后第二个正常出现、处理后队列清空不卡死',
      firstQTitle.includes('恢复默认快捷键') && secondQAppeared && !$('confirm-modal').classList.contains('open'), `qTitle=${firstQTitle}, second=${secondQAppeared}`);
    document.querySelector('[data-close-modal="hotkeys-modal"]').click(); await sleep(150);

    // ---------- 4. 异常格式化输入保护原文不被破坏 ----------
    await setLang('json');
    const badJson = '{"broken": , invalid}';
    ed.value = badJson; ed.dispatchEvent(new Event('input', { bubbles: true })); await sleep(200);
    $('btn-format-menu').click(); await sleep(150);
    const jsonEntry = document.querySelector('#format-dd [data-fmt-lang-entry="json"]');
    jsonEntry.click(); await sleep(250);
    const i2Btn = document.querySelector('.fmt-flyout [data-fmt-lang="json"][data-fmt-opt="i2"]');
    if (i2Btn) i2Btn.click();
    await sleep(500);
    await closeConfirmCancel(); // 若错误详情弹窗打开则关闭
    check('畸形 JSON 执行格式化失败后原文分毫未动（不会把内容清空或替换为错误串）', ed.value === badJson, ed.value);

    // ---------- 5. 界面缩放（UI 整体缩放）与自适应多窗口尺寸 ----------
    $('btn-settings').click(); await sleep(250);
    const uzSel = $('set-ui-zoom');
    uzSel.value = '1.25'; uzSel.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(500);
    const realZoom125 = window.mojianBridge.getZoom();
    const prefZ125 = (await rpc('get_prefs', [])).uiZoom;
    check('界面缩放选择 125% 后 Chromium 实际缩放系数与后端持久化偏好同步变为 1.25',
      Math.abs(realZoom125 - 1.25) < 0.03 && Math.abs(prefZ125 - 1.25) < 0.01, `realZoom=${realZoom125}, pref=${prefZ125}`);
    uzSel.value = '1'; uzSel.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(400);
    const realZoomReset = window.mojianBridge.getZoom();

    // 设置弹窗在多个窗口尺寸下视口内完整可见
    const checkModalInViewport = (id) => {
      const m = $(id).querySelector('.modal');
      const r = m.getBoundingClientRect();
      const foot = m.querySelector('.modal-foot');
      const fr = foot ? foot.getBoundingClientRect() : null;
      return r.left >= -1 && r.top >= -1 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1 && (!fr || (fr.bottom <= r.bottom + 1 && fr.bottom <= window.innerHeight + 1));
    };
    const sizes = [[680, 460], [900, 560], [1360, 880], [1920, 1080]];
    const modalChecks = [];
    for (const [w, h] of sizes) {
      console.log(`__RESIZE__:${w},${h}`);
      await sleep(650);
      const winNow = window.innerWidth;
      const bodyOk = document.documentElement.scrollWidth <= window.innerWidth + 2 && document.body.scrollWidth <= window.innerWidth + 2;
      const settingsOk = checkModalInViewport('settings-modal');
      modalChecks.push({ req: w, inner: winNow, bodyOk, settingsOk });
      if (w === 680) await shot('b6_02_small_window_680x460_settings');
      if (w === 1920) await shot('b6_03_large_window_1920x1080');
    }
    check('窗口拖拽缩放到 680×460 / 900×560 / 1360×880 / 1920×1080 时：页面无横向溢出且设置弹窗（含底部按钮）完全在可视区内',
      realZoomReset >= 0.98 && realZoomReset <= 1.02 && modalChecks.every((x) => x.bodyOk && x.settingsOk), JSON.stringify(modalChecks));
    document.querySelector('[data-close-modal="settings-modal"]').click(); await sleep(150);

    // 其余弹窗在 680×460 小窗口下也在视口内
    console.log('__RESIZE__:680,460');
    await sleep(600);
    const smallFitResults = [];
    for (const [openId, modalId, closeSel] of [
      ['btn-privacy', 'privacy-modal', '[data-close-modal="privacy-modal"]'],
      ['btn-hotkeys', 'hotkeys-modal', '[data-close-modal="hotkeys-modal"]'],
      ['btn-help', 'help-modal', '#btn-help-close'],
    ]) {
      $(openId).click(); await sleep(300);
      const r = $(modalId).querySelector('.modal').getBoundingClientRect();
      smallFitResults.push({ id: modalId, fit: r.left >= -1 && r.top >= -1 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1 });
      const cb = $(modalId).querySelector(closeSel) || document.querySelector(closeSel);
      if (cb) cb.click();
      await sleep(200);
    }
    check('680×460 小窗口下隐私、快捷键、说明弹窗也全部自适应不超出视口', smallFitResults.every((x) => x.fit), JSON.stringify(smallFitResults));

    // 默认 1360 宽度下 Markdown 模式两行工具栏仍紧凑单行（不因自适应 CSS 变高）
    console.log('__RESIZE__:1360,880');
    await sleep(600);
    ed.value = '# 测试标题\n\n正文'; ed.dispatchEvent(new Event('input', { bubbles: true })); await sleep(200);
    await setLang('markdown');
    const bars = document.querySelectorAll('.toolbar');
    check('恢复 1360×880 窗口 Markdown 模式：顶部与工具栏两行高度均 <=60px 紧凑排列',
      bars[0].clientHeight <= 60 && bars[1].clientHeight <= 60, `h1=${bars[0].clientHeight}, h2=${bars[1].clientHeight}`);
    // 主题一致性：浅/深主题切换无异常且按钮文字正确
    $('btn-theme').click(); await sleep(250);
    await shot('b6_04_dark_theme_fold_view');
    $('btn-theme').click(); await sleep(200);

  } catch (err) {
    check('批次 6 UI 自测脚本无未捕获异常', false, (err && err.stack) || String(err));
  }

  console.log('__RESULT_B64__:' + btoa(unescape(encodeURIComponent(JSON.stringify(results)))));
  await sleep(300);
  console.log('__QUIT_TEST__');
})();
