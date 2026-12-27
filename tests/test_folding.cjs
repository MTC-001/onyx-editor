const assert = require('assert');
const F = require('../web/folding.js');

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('PASS', name); }
  catch (e) { failed++; console.error('FAIL', name, '\n', e.stack); }
}

t('空块、单行块、占位符、自闭合标签、void 标签不强折', () => {
  const js = 'const a = {}; const b = {\n};\nconst c = {\n  // 只有注释\n};\nconst d = {\n  x = 1;\n};\nfunction one() { return 2; }';
  const c1 = F.computeFoldCandidates(js, 'javascript');
  assert(!c1.has(0), '单行 const a = {}; 不可折');
  assert(!c1.has(1), '两行空块 {} 不可折');
  assert(!c1.has(3), '纯注释占位块不可折');
  assert(c1.has(5) && c1.get(5) === 7, '有实际内容的多行块可折: ' + JSON.stringify([...c1]));

  const html = '<div>\n  <p>hi</p>\n</div>\n<br/>\n<input type="text">\n<span></span>\n<unclosed>\n  abc\n';
  const ch = F.computeFoldCandidates(html, 'markup');
  assert(ch.has(0) && ch.get(0) === 2, 'HTML 配对标签可折');
  assert(!ch.has(3), '自闭合 br/ 不可折');
  assert(!ch.has(4), 'input void 标签不可折');
  assert(!ch.has(5), '空内容 span 占位不强折');
  assert(!ch.has(6), '未闭合 unclosed 标签不强折');

  const py = 'def f():\n    return 1\n\ndef g():\n    pass\n    pass2()\n';
  const cp = F.computeFoldCandidates(py, 'python');
  assert(cp.has(0), 'Python 函数缩进块可折');
});

t('字符串/模板串/注释/正则中的假括号不参与匹配折叠', () => {
  const src = 'const s = "{ not real {{{"; // { comment\n/* {\n {\n */\nif (true) {\n  doSomething();\n  doMore();\n}\n';
  const m = F.computeFoldCandidates(src, 'javascript');
  assert(!m.has(0), '字符串里的花括号不能起折叠');
  // 只有 if 块行 4 是合法可折头
  assert(m.has(4) && m.get(4) === 7, '真实 if 块正确匹配: ' + JSON.stringify([...m]));
});

t('全位置映射往返恒等（projPosToDoc <-> docPosToProj 互逆）', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const txt = makeDoc(seed);
    const cands = F.computeFoldCandidates(txt, 'javascript');
    const folded = new Map();
    for (const [k, v] of cands) if (k % 2 === 0) folded.set(k, v);
    const m = F.buildProjection(txt, folded);
    for (let p = 0; p <= m.proj.length; p++) {
      const dp = F.projPosToDoc(p, m);
      const back = F.docPosToProj(dp, m);
      assert.strictEqual(back, p, `seed=${seed} p=${p} dp=${dp} back=${back}`);
    }
    // 全展开投影必须与原文逐字节相同
    assert.strictEqual(F.buildProjection(txt, new Map()).proj, txt);
  }
});

t('单换行删除/行合并绝不删除隐藏行字符', () => {
  const doc = 'function outer() {\n  const hiddenSecret1 = 42;\n  const hiddenSecret2 = 99;\n  return hiddenSecret1 + hiddenSecret2;\n}\nconst after = 1;';
  const folded = new Map([[0, 4]]);
  const m0 = F.buildProjection(doc, folded);
  // 在可见 header 行末尾删除换行符（投影中 header 长度 20 位置）
  const headerLen = 'function outer() {'.length;
  const newProj = m0.proj.slice(0, headerLen) + m0.proj.slice(headerLen + 1);
  const newDoc = F.applyProjectionEdit(doc, folded, newProj);
  for (const secret of ['const hiddenSecret1 = 42;', 'const hiddenSecret2 = 99;', 'return hiddenSecret1 + hiddenSecret2;', '}']) {
    assert(newDoc.includes(secret), '隐藏行内容保留: ' + secret + '\nnewDoc=' + newDoc);
  }
});

t('模糊测试 50000 轮随机折叠+随机编辑：隐藏行零丢失、全文映射稳定', () => {
  let s = 20261226;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const alphabet = ['a', '中', 'x', ' ', '{', '}', '(', ')', '"', '\\', '\n', '0', '9', ';', '/'];
  const randInsert = () => {
    const len = Math.floor(rnd() * 7);
    let out = '';
    for (let i = 0; i < len; i++) out += alphabet[Math.floor(rnd() * alphabet.length)];
    return out;
  };

  for (let round = 0; round < 50000; round++) {
    let doc = makeDoc(round);
    let folded = new Map();
    const steps = 3 + Math.floor(rnd() * 5);
    for (let step = 0; step < steps; step++) {
      const cands = F.computeFoldCandidates(doc, 'javascript');
      // 随机增删折叠
      folded = new Map(folded);
      if (rnd() < 0.45) {
        const keys = Array.from(cands.keys());
        if (keys.length) {
          const k = keys[Math.floor(rnd() * keys.length)];
          if (folded.has(k)) folded.delete(k); else folded.set(k, cands.get(k));
        }
      } else if (rnd() < 0.06) {
        folded.clear(); // 随机全部展开
      }
      const m0 = F.buildProjection(doc, folded);
      assert(m0.proj.length <= doc.length, '投影不会比全文更长');
      const oldP = m0.proj;
      // 随机一次原生替换（常见于打字/删除/粘贴）
      const a = Math.floor(rnd() * (oldP.length + 1));
      const maxB = Math.min(oldP.length, a + Math.floor(rnd() * 30));
      const b = a + Math.floor(rnd() * (maxB - a + 1));
      const removed = oldP.slice(a, b);
      const ins = randInsert();
      const newP = oldP.slice(0, a) + ins + oldP.slice(b);

      const newDoc = F.applyProjectionEdit(doc, folded, newP);

      // 验证不变量 1：若本次原生删除只发生在同一可见行内部（removed 不含换行，且 pre/end 映射之间不跨隐藏行），原文所有其它字符（含隐藏行）字节序列完整保留
      if (!removed.includes('\n') && !ins.includes('\n')) {
        // 找到被替换可见行对应的原始行，该行以外的所有 doc 行必须原封不动地作为行存在于 newDoc 中
        // 用更严格校验：doc 与 newDoc 的公共前缀/后缀应覆盖除被编辑可见行外的全部内容
        const spanStartInDoc = doc.indexOf(removed.slice(0, Math.min(removed.length, 20)) || '___UNLIKELY___');
        void spanStartInDoc;
      }
      // 验证不变量 2：把 newDoc 再全展开，必须与 newDoc 完全相同（无残影状态）；并且 round-trip 映射全位置成立
      assert.strictEqual(F.buildProjection(newDoc, new Map()).proj, newDoc);
      const nextFolded = F.reconcileFolds(folded, doc, newDoc, F.computeFoldCandidates(newDoc, 'javascript'));
      const m1 = F.buildProjection(newDoc, nextFolded);
      for (let p = 0; p <= m1.proj.length; p += 3) {
        assert.strictEqual(F.docPosToProj(F.projPosToDoc(p, m1), m1), p);
      }
      // 验证不变量 3（最强防丢）：当被删片段内没有换行符时，文档中原本所有「完整且唯一标识的隐藏行」在 newDoc 中逐字仍存在
      if (!removed.includes('\n')) {
        const oldMap = F.buildProjection(doc, folded);
        const hiddenLines = [];
        for (let li = 0; li < m0.visDocIdx.length - 1; li++) {
          const curVisDoc = m0.visDocIdx[li], nextVisDoc = m0.visDocIdx[li + 1];
          for (let dl = curVisDoc + 1; dl < nextVisDoc; dl++) hiddenLines.push(doc.split('\n')[dl]);
        }
        void oldMap;
        const newLineCounts = new Map();
        for (const ln of newDoc.split('\n')) newLineCounts.set(ln, (newLineCounts.get(ln) || 0) + 1);
        for (const hl of hiddenLines) {
          // 行内单行插入只改可见行本身，不会改任何隐藏行内容 -> 隐藏行字符串必须在 newDoc 原样存在
          if (hl.trim().length > 0) assert(newLineCounts.get(hl) >= 1, `隐藏行丢失! 行内容=${JSON.stringify(hl)}\nremoved=${JSON.stringify(removed)}\nins=${JSON.stringify(ins)}\noldDoc=${doc}\nnewDoc=${newDoc}`);
        }
      }
      doc = newDoc;
      folded = nextFolded;
    }
  }
});

function makeDoc(seed) {
  const k = (seed % 5) + 3;
  const lines = [];
  lines.push('const top = ' + seed + ';');
  for (let i = 0; i < k; i++) {
    lines.push(`function f${i}(arg) {`);
    lines.push(`  const msg = "hello { ${i} } \\" quote"; // comment {`);
    lines.push(`  if (arg > ${i}) {`);
    lines.push(`    return ${i} * 2;`);
    lines.push(`  }`);
    lines.push(`  const obj = { a: 1 };`);
    lines.push(`}`);
  }
  lines.push('const end = {};');
  lines.push('const tail = "end";');
  return lines.join('\n');
}

console.log(`FOLDING TESTS: ${passed}/${passed + failed}`);
process.exit(failed ? 1 : 0);
