(async () => {
  const results = [];
  const outDir = '__OUT_DIR__';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const check = (name, pass, detail) => {
    results.push({ name, pass: !!pass, detail: String(detail == null ? '' : detail) });
    console.log((pass ? 'PASS ' : 'FAIL ') + name + ' :: ' + detail);
  };
  const shot = async (name) => {
    console.log('__SHOT__:' + outDir + '/' + name + '.png');
    await sleep(600);
  };
  const finish = async () => {
    const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(results, null, 2))));
    console.log('__RESULT_B64__:' + b64);
    await sleep(300);
    console.log('__QUIT_TEST__');
  };

  for (let i = 0; i < 80; i++) {
    if (window.__mojianReady) break;
    await sleep(200);
  }
  await sleep(800);

  const bars = document.querySelectorAll('.toolbar');
  const bar1 = bars[0], bar2 = bars[1];
  const cs1 = getComputedStyle(bar1), cs2 = getComputedStyle(bar2);
  check('两个工具栏 overflow 均为 visible（下拉框不再被裁剪进滚动条）',
    cs1.overflowX === 'visible' && cs1.overflowY === 'visible' && cs2.overflowX === 'visible' && cs2.overflowY === 'visible',
    `bar1=${cs1.overflowX}/${cs1.overflowY}, bar2=${cs2.overflowX}/${cs2.overflowY}`);
  check('初始状态两行工具栏高度紧凑且无竖向滚动',
    bar1.clientHeight <= 60 && bar2.clientHeight <= 60 && cs1.overflowY === 'visible' && cs2.overflowY === 'visible',
    `bar1H=${bar1.clientHeight}, bar2H=${bar2.clientHeight}`);

  // 1) 测试「最近」下拉框：悬浮在第二行工具栏之上且不被遮挡
  const recentBtn = document.querySelector('[data-dd="recent-dd"]');
  recentBtn.click();
  await sleep(500);
  const rdd = document.getElementById('recent-dd');
  const rRect = rdd.getBoundingClientRect();
  const btnRect = recentBtn.getBoundingClientRect();
  const b2Rect = bar2.getBoundingClientRect();
  check('最近下拉框已打开且紧贴按钮下方悬浮（覆盖下方区域之上）',
    rdd.classList.contains('open') && rRect.top >= btnRect.bottom - 1 && rRect.bottom > b2Rect.top + 10,
    `ddTop=${Math.round(rRect.top)}, btnBottom=${Math.round(btnRect.bottom)}, bar2Top=${Math.round(b2Rect.top)}`);
  // 命中测试：在下拉框与第二行工具栏重叠处取点，命中的应是下拉框内部元素而非 toolbar2
  const probeY = Math.min(rRect.bottom - 12, b2Rect.top + 12);
  const hitEl = document.elementFromPoint(Math.round(rRect.left + 30), Math.round(probeY));
  check('下拉框重叠区命中测试：元素属于下拉框（未被工具栏2遮挡或裁剪）',
    hitEl && rdd.contains(hitEl), hitEl ? (hitEl.tagName + '.' + hitEl.className + ' "' + hitEl.textContent.slice(0, 20) + '"') : 'null');
  check('打开下拉框后工具栏盒子高度未被撑大',
    bar1.clientHeight <= 60 && getComputedStyle(bar1).overflowY === 'visible', `${bar1.clientHeight}, ov=${getComputedStyle(bar1).overflowY}`);
  await shot('ui_01_recent_dropdown');
  document.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await sleep(200);

  // 2) 测试 XML 下拉框与「转义 XML 特殊字符」真实点击 + Toast 位置在底部
  const ed = document.getElementById('editor');
  ed.value = '<root><a>你好 & 世界</a></root>';
  ed.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(300);
  const fmtBtn = document.getElementById('btn-format-menu');
  fmtBtn.click();
  await sleep(200);
  const xmlLangEntry = document.querySelector('#format-dd [data-fmt-lang-entry="xml"]');
  xmlLangEntry.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
  xmlLangEntry.click();
  await sleep(300);
  const xdd = document.querySelector('.fmt-flyout');
  const xRect = xdd.getBoundingClientRect();
  const xTarget = xdd.querySelector('[data-fmt-lang="xml"][data-fmt-opt="escape"]');
  const xtRect = xTarget.getBoundingClientRect();
  const hitXml = document.elementFromPoint(Math.round(xtRect.left + 30), Math.round(xtRect.top + xtRect.height / 2));
  check('XML 下拉框悬浮在编辑区上方，格式化菜单内「转义特殊字符」菜单项可精确命中',
    xTarget && xRect.top >= bar2.getBoundingClientRect().bottom - 2 && (hitXml === xTarget || xTarget.contains(hitXml)),
    `ddTop=${Math.round(xRect.top)}, hit=${hitXml ? hitXml.textContent : 'null'}`);
  check('打开格式化菜单后第二行工具栏高度紧凑无滚动', bar2.clientHeight <= 60 && getComputedStyle(bar2).overflowY === 'visible', `h=${bar2.clientHeight}, ov=${getComputedStyle(bar2).overflowY}`);
  await shot('ui_02_xml_dropdown_open');
  xTarget.click();
  await sleep(800);
  const expectedEsc = '&lt;root&gt;&lt;a&gt;你好 &amp; 世界&lt;/a&gt;&lt;/root&gt;';
  check('点击格式化菜单「转义特殊字符」后内容精确替换为转义结果',
    ed.value === expectedEsc && !document.querySelector('.fmt-flyout'), ed.value);
  const twRect = document.getElementById('toast-wrap').getBoundingClientRect();
  check('提示气泡（Toast）固定在窗口底部居中而非工具栏区域',
    twRect.height >= 0 && twRect.top >= window.innerHeight - 180, `toastTop=${Math.round(twRect.top)}, innerH=${window.innerHeight}`);
  await shot('ui_03_after_xml_escape');

  // 3) 窄窗口（900px 最小宽度）换行测试：工具栏自动换行不产生竖向滚动条，下拉框仍正常
  console.log('__RESIZE__:900,760');
  await sleep(800);
  const wrapNoScroll = getComputedStyle(bar1).overflowY === 'visible' && getComputedStyle(bar2).overflowY === 'visible' && bar1.clientHeight < 120 && bar2.clientHeight < 120;
  check('窄窗口 900px 下工具栏自动换行且无竖向/横向滚动条', wrapNoScroll, `bar1 ${bar1.scrollHeight}/${bar1.clientHeight}, bar2 ${bar2.scrollHeight}/${bar2.clientHeight}`);
  document.getElementById('btn-format-menu').click();
  await sleep(200);
  const xmlEntry2 = document.querySelector('#format-dd [data-fmt-lang-entry="xml"]');
  xmlEntry2.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
  xmlEntry2.click();
  await sleep(300);
  const xdd2 = document.querySelector('.fmt-flyout');
  const xRect2 = xdd2.getBoundingClientRect();
  const hitXml2 = document.elementFromPoint(Math.round(xRect2.left + 40), Math.round(xRect2.top + 25));
  check('窄窗口换行后格式化菜单与 XML 子菜单依然完整悬浮可点', !!xdd2 && xdd2.contains(hitXml2) && xRect2.left >= 0 && xRect2.right <= window.innerWidth + 1, hitXml2 ? hitXml2.textContent.slice(0, 20) : 'null');
  await shot('ui_04_narrow_wrapped_dropdown');

  await finish();
})();
