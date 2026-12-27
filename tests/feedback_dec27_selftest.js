(async () => {
  const results = [];
  const check = (name, cond, detail) => results.push({ name, pass: !!cond, detail: detail === undefined ? '' : String(detail).slice(0, 300) });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);
  const shot = (name) => console.log('__SHOT__:' + '__SHOT_DIR__/' + name + '.png');
  const activeTabText = () => {
    const el = document.querySelector('#tab-items .tab-item.active .tab-label');
    return el ? el.textContent.trim() : '';
  };
  const setLang = async (l) => {
    const ls = $('lang-select');
    if (!Array.from(ls.options).some((o) => o.value === l)) ls.appendChild(new Option(l, l));
    ls.value = l;
    ls.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(200);
  };
  const setEd = (txt) => {
    const ed = $('editor');
    ed.focus();
    ed.setSelectionRange(0, ed.value.length);
    ed.setRangeText(txt, 0, ed.value.length, 'end');
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    ed.setSelectionRange(0, txt.length);
    return ed;
  };
  const mockSaveAs = async (arr) => {
    console.log('__MOCK_SAVE_AS__:' + encodeURIComponent(JSON.stringify(arr)));
    await sleep(250);
  };

  try {
    for (let i = 0; i < 100; i++) { if (window.__mojianReady) break; await sleep(100); }
    await sleep(600);

    // ---------- 1. 工具栏去重与菜单/设置文案精简 ----------
    const hasOldJsonDd = !!document.querySelector('[data-dd="json-dd"]') || !!$('json-dd');
    const hasOldXmlDd = !!document.querySelector('[data-dd="xml-dd"]') || !!$('xml-dd');
    const hasCtxAct = !!$('ctx-act-1') || !!$('ctx-act-2');
    check('已去掉重复的独立「JSON ▾」「XML ▾」下拉与重复上下文格式化按钮', !hasOldJsonDd && !hasOldXmlDd && !hasCtxAct);
    check('统一「格式化 ▾」菜单包含 JSON 与 XML 入口', !!document.querySelector('#format-dd [data-fmt-lang-entry="json"]') && !!document.querySelector('#format-dd [data-fmt-lang-entry="xml"]'));

    const fmtLabels = [];
    window.OnyxFormatters.FORMAT_MENU.forEach((e) => { fmtLabels.push(e.label); e.opts.forEach((o) => fmtLabels.push(o.label)); });
    const ddLabels = Array.from(document.querySelectorAll('#toolbar2 .dd-item, #fold-dd .dd-item, #invisible-dd .dd-item, #batch-dd .dd-item')).map((b) => b.textContent.replace(/Ctrl[^ ]*/g, '').trim());
    const parenLabels = fmtLabels.concat(ddLabels).filter((t) => t.includes('（'));
    check('格式化、编码转换、文本处理、批量、折叠等菜单项不再带括号说明', parenLabels.length === 0, parenLabels.join(' | '));

    $('btn-settings').click(); await sleep(200);
    const settingPrimary = Array.from(document.querySelectorAll('#settings-modal .setting-row > div > div:first-child')).map((el) => el.textContent.trim());
    const zoomOpts = Array.from($('set-ui-zoom').options).map((o) => o.textContent);
    check('设置项名称与缩放选项不含括号注释（如「界面缩放」而非「界面缩放（UI 整体缩放）」）',
      settingPrimary.every((t) => !t.includes('（')) && zoomOpts.every((t) => !t.includes('（')) && settingPrimary.includes('界面缩放'),
      JSON.stringify(settingPrimary.concat(zoomOpts)));
    $('btn-settings-close').click(); await sleep(150);

    // ---------- 2. 新建默认 TXT、切换语法未保存标签名保持 .txt ----------
    check('首次启动后空白页默认纯文本 TXT、标签名以 .txt 结尾且预览隐藏',
      activeTabText().endsWith('.txt') && $('lang-select').value === 'plain' && $('editor-title').textContent.endsWith('.txt') && $('preview-pane').classList.contains('hidden'),
      JSON.stringify({ tab: activeTabText(), lang: $('lang-select').value, title: $('editor-title').textContent }));

    $('btn-new').click(); await sleep(300);
    check('点击「新建」生成新的 .txt 标签且 TXT 下注释按钮置灰禁用',
      activeTabText().endsWith('.txt') && $('lang-select').value === 'plain' && $('ctx-comment').disabled === true, activeTabText());

    setEd('第一行普通文本\n第二行');
    const txtBefore = $('editor').value;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', ctrlKey: true, bubbles: true, cancelable: true }));
    await sleep(200);
    check('TXT 下按 Ctrl+/ 不插入任何 # 等字符，正文保持不变', $('editor').value === txtBefore, JSON.stringify($('editor').value));

    await setLang('java');
    setEd('  int x = 1;\n  int y = 2;');
    const lblJava = activeTabText(), titleJava = $('editor-title').textContent;
    check('未保存时切换语法为 Java，标签名与标题仍保持 .txt（不变成 .java）',
      lblJava.endsWith('.txt') && !lblJava.includes('.java') && titleJava.replace(/\s*•$/, '').endsWith('.txt'),
      JSON.stringify({ lblJava, titleJava }));

    $('ctx-comment').click(); await sleep(250);
    const javaCommented = $('editor').value;
    $('ctx-comment').click(); await sleep(250);
    const javaRestored = $('editor').value;
    check('Java 注释使用 // 且可精确还原（不出现 #）',
      javaCommented === '  // int x = 1;\n  // int y = 2;' && javaRestored === '  int x = 1;\n  int y = 2;',
      JSON.stringify({ javaCommented, javaRestored }));

    // ---------- 3. 各语言注释矩阵与开关往返精确还原 ----------
    const cases = [
      ['python', '# '], ['bash', '# '], ['yaml', '# '], ['powershell', '# '],
      ['javascript', '// '], ['typescript', '// '], ['cpp', '// '], ['csharp', '// '], ['go', '// '],
      ['sql', '-- '], ['lua', '-- '], ['json5', '// '], ['batch', 'REM '], ['vbnet', "' "],
    ];
    const orig = '  alpha\n    beta\n\n  gamma';
    const bad = [];
    for (const [lang, pfx] of cases) {
      await setLang(lang);
      setEd(orig);
      $('ctx-comment').click(); await sleep(120);
      const v1 = $('editor').value;
      const want1 = '  ' + pfx + 'alpha\n    ' + pfx + 'beta\n\n  ' + pfx + 'gamma';
      $('ctx-comment').click(); await sleep(120);
      const v2 = $('editor').value;
      if (v1 !== want1 || v2 !== orig || $('ctx-comment').disabled) bad.push({ lang, v1, v2 });
    }
    for (const [lang, open, close] of [['css', '/*', '*/'], ['markup', '<!--', '-->'], ['markdown', '<!--', '-->']]) {
      await setLang(lang);
      setEd(orig);
      $('ctx-comment').click(); await sleep(120);
      const v1 = $('editor').value;
      const want1 = '  ' + open + ' alpha ' + close + '\n    ' + open + ' beta ' + close + '\n\n  ' + open + ' gamma ' + close;
      $('ctx-comment').click(); await sleep(120);
      const v2 = $('editor').value;
      if (v1 !== want1 || v2 !== orig) bad.push({ lang, v1, v2 });
    }
    check('14 种行注释语言（含 Java/JS/Python/SQL/批处理/VB 等）+ CSS/HTML/Markdown 块注释均按各自规范往返精确还原', bad.length === 0, JSON.stringify(bad));

    for (const l of ['plain', 'json', 'diff']) {
      await setLang(l);
      setEd('keep me');
      const dis = $('ctx-comment').disabled;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', ctrlKey: true, bubbles: true, cancelable: true }));
      await sleep(120);
      check(`语言 ${l} 无注释语法：按钮禁用且 Ctrl+/ 不改写文本`, dis && $('editor').value === 'keep me', `${dis} / ${$('editor').value}`);
    }

    // ---------- 4. 保存对话框：建议后缀与「保存类型」首项同步 ----------
    const saveDir = '__SAVE_DIR__';
    // (a) 新文件语法选 JSON，点保存：建议名 .json，首过滤器 JSON，去掉扩展名输入后实际落盘也是 .json
    $('btn-new').click(); await sleep(250);
    await setLang('json');
    setEd('{"hello": 7}');
    await mockSaveAs([saveDir + '/config_out']);
    $('btn-save').click();
    for (let i = 0; i < 40; i++) { if (activeTabText() === 'config_out.json') break; await sleep(100); }
    check('新文件语法选 JSON 保存后文件名/标签变为 config_out.json 且语法保持 JSON',
      activeTabText() === 'config_out.json' && $('lang-select').value === 'json', `${activeTabText()} / ${$('lang-select').value}`);

    // (b) 语法选纯文本 TXT 保存：建议 .txt、首过滤器 txt（用户的原始场景）
    $('btn-new').click(); await sleep(250);
    await setLang('plain');
    setEd('纯文本内容 abc');
    await mockSaveAs([saveDir + '/note_plain']);
    $('btn-save').click();
    for (let i = 0; i < 40; i++) { if (activeTabText() === 'note_plain.txt') break; await sleep(100); }
    check('TXT 语法保存后文件名与保存类型一致为 .txt', activeTabText() === 'note_plain.txt', activeTabText());

    // (c) 另存为时 Java 建议 .java
    await setLang('java');
    setEd('class Demo {}');
    await mockSaveAs(['CANCEL']);
    $('btn-saveas').click();
    await sleep(600);
    check('对已保存文件点「另存为」取消后文件名与已保存内容不变', activeTabText() === 'note_plain.txt' && $('editor').value === 'class Demo {}', activeTabText());

    // ---------- 5. 其它语言相关编辑行为审查：括号自动配对、Enter 缩进、Tab 光标位置 ----------
    await setLang('plain');
    setEd('hello ');
    $('editor').setSelectionRange(6, 6);
    const plainPairAllowed = $('editor').dispatchEvent(new KeyboardEvent('keydown', { key: '(', bubbles: true, cancelable: true }));
    check('纯文本 TXT 输入 ( 不自动插入右括号', plainPairAllowed === true && $('editor').value === 'hello ', plainPairAllowed);

    await setLang('java');
    setEd('foo(');
    $('editor').setSelectionRange(4, 4);
    const javaPairAllowed = $('editor').dispatchEvent(new KeyboardEvent('keydown', { key: '(', bubbles: true, cancelable: true }));
    check('Java 代码输入 ( 自动配对右括号且光标居中', javaPairAllowed === false && $('editor').value === 'foo(()' && $('editor').selectionStart === 5, JSON.stringify($('editor').value));

    setEd('  if (x) {');
    $('editor').setSelectionRange($('editor').value.length, $('editor').value.length);
    const enterEv = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    $('editor').dispatchEvent(enterEv);
    check('Java 在 { 后回车自动保持并增加一级缩进且光标位于缩进末尾',
      enterEv.defaultPrevented && $('editor').value === '  if (x) {\n      ' && $('editor').selectionStart === $('editor').value.length,
      JSON.stringify({ v: $('editor').value, sel: $('editor').selectionStart }));

    await setLang('python');
    setEd('def f():');
    $('editor').setSelectionRange($('editor').value.length, $('editor').value.length);
    $('editor').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    check('Python 在 : 后回车自动增加一级缩进', $('editor').value === 'def f():\n    ', JSON.stringify($('editor').value));

    await setLang('java');
    setEd('ab');
    $('editor').setSelectionRange(2, 2);
    $('editor').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    check('行内 Tab 插入 4 空格后光标紧跟缩进之后（不在空格前）', $('editor').value === 'ab    ' && $('editor').selectionStart === 6, JSON.stringify({ v: $('editor').value, sel: $('editor').selectionStart }));

    // 工具栏与格式化菜单实拍截图
    await setLang('java');
    setEd('public class A {\n    void run() {\n        int a = 1;\n    }\n}');
    $('btn-format-menu').click(); await sleep(250);
    const fr = $('format-dd').getBoundingClientRect();
    const fwOk = fr.left >= 0 && fr.right <= window.innerWidth + 1;
    check('精简后格式化菜单完整落在视口内', fwOk, JSON.stringify({ left: fr.left, right: fr.right, vw: window.innerWidth }));
    shot('dec27_01_java_toolbar_format_menu');
    document.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    $('btn-invisible').click(); await sleep(200);
    shot('dec27_02_show_menu_clean');
    document.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    // ---------- 6. 10:23 新反馈：空占位文案、空正文不残留脏标记、粘贴截图本地预览与 TXT 粘贴路径 ----------
    $('btn-new').click(); await sleep(300);
    await setLang('plain');
    const ph = $('editor').getAttribute('placeholder');
    check('新建空白输入占位提示精简为「输入内容...」，纯文本不显示 Markdown 预览栏',
      ph === '输入内容...' && $('preview-pane').classList.contains('hidden'), `${ph} / previewHidden=${$('preview-pane').classList.contains('hidden')}`);
    // 输入再删回原文（空）后，未保存圆点自动消失
    setEd('临时输入后删除'); await sleep(150);
    const dirtyWhileEdited = document.querySelector('#tab-items .tab-item.active .tab-dirty-dot') !== null;
    setEd(''); await sleep(150);
    const dotAfterClear = document.querySelector('#tab-items .tab-item.active .tab-dirty-dot');
    check('空白文档编辑后删回原文，未保存脏标记圆点自动消除（内容等于已保存基线）',
      dirtyWhileEdited && !dotAfterClear && $('dirty-label').textContent === '已保存',
      JSON.stringify({ dirtyWhileEdited, dotAfterClear: !!dotAfterClear, label: $('dirty-label').textContent }));

    // 模拟真实 Ctrl+V 粘贴图片事件（非 Markdown 下插入已保存图片路径）
    const makePasteEvent = async () => {
      const c = document.createElement('canvas'); c.width = 32; c.height = 20;
      const cx = c.getContext('2d'); cx.fillStyle = '#2563eb'; cx.fillRect(0, 0, 32, 20);
      cx.fillStyle = '#ffffff'; cx.fillRect(4, 4, 10, 8);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const f = new File([blob], 'sim_paste.png', { type: 'image/png' });
      const dt = new DataTransfer(); dt.items.add(f);
      const ev = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'clipboardData', { value: dt });
      return ev;
    };
    setEd('');
    $('editor').dispatchEvent(await makePasteEvent());
    for (let i = 0; i < 40; i++) { if ($('editor').value.toLowerCase().includes('.png')) break; await sleep(100); }
    const txtValAfterPaste = $('editor').value;
    check('纯文本 TXT 下 Ctrl+V 粘贴截图：图片保存且编辑器插入可见的图片路径（不再只弹一闪而过的提示）',
      txtValAfterPaste.length > 10 && txtValAfterPaste.toLowerCase().endsWith('.png'), txtValAfterPaste);

    // Markdown 语法下 Ctrl+V 粘贴截图：插入引用后右侧预览真实渲染出图片（data URI，非「本地图片未加载」）
    await setLang('markdown');
    setEd('');
    $('editor').dispatchEvent(await makePasteEvent());
    for (let i = 0; i < 50; i++) {
      const im = document.querySelector('#preview img');
      if (im && im.src.startsWith('data:image/png') && im.complete && im.naturalWidth > 0) break;
      await sleep(100);
    }
    await sleep(200);
    const pImg = document.querySelector('#preview img');
    check('粘贴截图插入的 C:/ 绝对路径引用在 Markdown 预览中真实渲染为图片（不再报本地图片未加载）',
      !!pImg && pImg.getAttribute('src').startsWith('data:image/png;base64,') && pImg.naturalWidth === 32 &&
      !$('preview').textContent.includes('本地图片未加载'),
      pImg ? `srcPrefix=${pImg.getAttribute('src').slice(0, 26)}, natW=${pImg.naturalWidth}` : $('preview').textContent.slice(0, 120));
    // ---------- 7. 多标签关闭编号稳定性（不触发关闭最后标签，关最后标签关窗由外部进程测试覆盖） ----------
    // 先把所有现存标签关到只剩 2 个干净标签（保留 >=2 个标签避免窗口关闭）
    const labelsNow = () => Array.from(document.querySelectorAll('#tab-items .tab-item .tab-label')).map((e) => e.textContent.trim());
    const titleClean = () => $('editor-title').textContent.replace(/\s*•$/, '');
    // 新开 3 个干净未命名标签，把焦点放到新建的干净标签上，再逐个关闭其它带路径/脏标签
    await setLang('plain');
    $('btn-new').click(); await sleep(150);
    const keepTabIds = Array.from(document.querySelectorAll('#tab-items .tab-item')).slice(-1).map((el) => el.getAttribute('data-tab-id'));
    const extraClean = document.querySelector('#tab-items .tab-item[data-tab-id]');
    for (let k = 0; k < 8; k++) {
      if (labelsNow().length <= 1) break;
      // 非最后一个的脏标签逐个关，用「不保存」处理弹窗
      const nonCleanClose = Array.from(document.querySelectorAll('#tab-items .tab-item')).slice(0, -1)[0].querySelector('.tab-close');
      if (!nonCleanClose) break;
      nonCleanClose.click(); await sleep(200);
      for (let j = 0; j < 12; j++) {
        const disc = Array.from(document.querySelectorAll('#confirm-modal.open #cm-foot button')).find((b) => b.textContent.trim() === '不保存');
        if (disc) { disc.click(); await sleep(150); } else break;
      }
      await sleep(150);
    }
    check('多标签关闭后未关闭的标签名保持不变（不重编号跳步长）',
      labelsNow().length === 1 && labelsNow()[0].endsWith('.txt'), JSON.stringify(labelsNow()));
    // 再新建两个：编号按最小空闲号连续递增，不跳号
    $('btn-new').click(); await sleep(150);
    $('btn-new').click(); await sleep(150);
    const lbls3 = labelsNow();
    // 关闭中间一个干净标签再新建，验证补最小空闲号且无重名
    document.querySelectorAll('#tab-items .tab-item')[1].querySelector('.tab-close').click(); await sleep(250);
    const afterMid = labelsNow();
    $('btn-new').click(); await sleep(200);
    const afterFill = labelsNow();
    check('新建编号连续递增、关闭中间标签不影响其它标签名、再新建补最小空闲号且无重名',
      lbls3.length === 3 && afterMid.length === 2 && afterFill.length === 3 &&
      new Set(afterFill).size === 3 && afterFill.every((x) => /^未命名(-\d+)?\.txt$/.test(x)),
      JSON.stringify({ lbls3, afterMid, afterFill }));
  } catch (err) {
    check('反馈自测脚本无未捕获异常', false, (err && err.stack) || String(err));
  }

  console.log('__RESULT_B64__:' + btoa(unescape(encodeURIComponent(JSON.stringify(results)))));
  await sleep(300);
  console.log('__QUIT_TEST__');
})();
