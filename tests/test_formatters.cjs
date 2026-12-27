const assert = require('assert');
const F = require('../web/formatters.js');

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('PASS', name); }
  catch (e) { failed++; console.log('FAIL', name, '->', e.message); }
}

// 1. JS 字符串/模板/for循环/注释不被破坏且语法可编译
t('JS 格式化保留字符串分号与花括号且结果语法合法', () => {
  const src = 'function test(a){for(let i=0;i<3;i++){if(i>1){console.log("a;b{c}",`hello\n  world ${a}`);}}}const o={b:2,a:[1,2,3]};';
  const r = F.formatLocal('javascript', 'i2', src);
  assert(r.ok, r.error);
  new Function(r.result); // 仅编译不执行，验证语法合法性
  assert(r.result.includes('"a;b{c}"'));
  assert(r.result.includes('`hello\n  world ${a}`'));
  assert(r.result.split('\n').length > 6);
});

// 2. JS 正则与除法区分
t('JS 正则字面量与除号区分不串行', () => {
  const src = 'const re=/a{2}\\/b/gi; const y = a / b / c; if(y){console.log(re.test("aa/b"));';
  const r = F.formatLocal('javascript', 'i4', src);
  assert(r.ok);
  assert(r.result.includes('/a{2}\\/b/gi'));
  assert(r.result.includes('a / b / c'));
});

// 3. C 预处理与字符串
t('C/C++ 预处理独立保留且格式化语法平衡', () => {
  const src = '#include <stdio.h>\nint main(){printf("hi;{}\\n");if(1){return 0;}return 1;}';
  const r = F.formatLocal('clike', 'i2', src);
  assert(r.ok);
  assert(r.result.startsWith('#include <stdio.h>\n'));
  assert(r.result.includes('"hi;{}\\n"'));
});

// 4. CSS 压缩保留后代空格与 url 字符串
t('CSS 格式化与压缩保留选择器空格及字符串', () => {
  const src = '.nav ul li { color: red; background: url("a b;c.png"); } .x::after{content:"{"}';
  const p = F.formatLocal('css', 'i2', src);
  assert(p.ok);
  assert(p.result.includes('.nav ul li'));
  const m = F.formatLocal('css', 'min', src);
  assert(m.ok);
  assert(m.result.includes('url("a b;c.png")'), m.result);
  assert(!m.result.includes('; }') && !m.result.includes('\n'), m.result);
  assert(m.result.startsWith('.nav ul li{') && m.result.includes('"{"') && m.result.includes('color: red'), m.result);
});

// 5. SQL 字符串关键字不动，压缩时 '--' 注释安全转空格
t('SQL 格式化关键字大写不动字符串且子句分行', () => {
  const src = "select id, name from users where name = 'select from x' and age > 18 -- where tail comment\norder by id desc;";
  const r = F.formatLocal('sql', 'i2u', src);
  assert(r.ok);
  assert(r.result.includes("'select from x'"), r.result);
  assert(r.result.includes('SELECT') && r.result.includes('WHERE') && r.result.includes('ORDER BY'), r.result);
  const m = F.formatLocal('sql', 'minu', src);
  assert(!m.result.includes('--'), m.result);
  assert(m.result.includes('WHERE') && m.result.includes('ORDER BY'), 'minify 未被注释吞掉: ' + m.result);
});

// 6. HTML void 标签、pre 原样、script 含 < 号
t('HTML 格式化保留 pre 空白与 script 内 < 运算符', () => {
  const src = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>T</title></head><body><p>Hello</p><pre>  keep\n   raw  </pre><script>if (a < b) { x(); }</script><input disabled></body></html>';
  const r = F.formatLocal('html', 'i2', src);
  assert(r.ok);
  assert(r.result.includes('<p>Hello</p>'), r.result);
  assert(r.result.includes('<pre>  keep\n   raw  </pre>'), r.result);
  assert(r.result.includes('if (a < b) { x(); }'), r.result);
  assert(r.result.includes('<meta charset="utf-8">'));
  const m = F.formatLocal('html', 'min', src);
  assert(m.result.includes('<pre>  keep\n   raw  </pre>'));
});

// 7. Python 安全格式不碰字符串内 Tab
t('Python Tab 转空格只作用行首，清理多余空行', () => {
  const src = 'def f():\n\treturn "\\t keep"\n\n\n\ndef g():\n    pass   \n';
  const r = F.formatLocal('python', 'tab2space', src);
  assert(r.result.includes('    return "\\t keep"'), r.result);
  const c = F.formatLocal('python', 'clean', src);
  assert(!c.result.includes('\n\n\n\n'), JSON.stringify(c.result));
  assert(c.result.includes('"\\t keep"'));
});

// 8. YAML 行首 Tab 与冒号空格
t('YAML Tab 转 2 空格及冒号空格处理', () => {
  const src = ['root:', '\tchild:1', '\t#注释:保持', '\tother:   2  ', ''].join(String.fromCharCode(10));
  const r = F.formatLocal('yaml', 'tab2space', src);
  assert(r.result.includes('  child:1'), JSON.stringify(r.result));
  const c = F.formatLocal('yaml', 'colon', r.result);
  assert(c.result.includes('child: 1') && c.result.includes('#注释:保持') && c.result.includes('other: 2'), c.result);
});

console.log(`FORMAT TESTS: ${passed}/${passed + failed}`);
process.exit(failed ? 1 : 0);
