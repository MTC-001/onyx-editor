/* Onyx 语法层级代码折叠引擎（纯离线，无外部依赖）
 *
 * 核心安全原则：
 * 1. 折叠只改变显示投影（projection），绝不改动或丢弃文档原文（docText）；
 * 2. 隐藏行只可能是「可见折叠头行之后、下一个可见行之前」的连续区间；
 * 3. 原生 textarea 输入重构全文时，替换区间映射绝不跨隐藏行区间删除（mapEndBoundary 对紧邻换行后的边界落在该换行符紧后方）；
 * 4. 选区定位或替换落在隐藏行内时，先自动展开包含该区间的折叠，再执行操作，保证光标永不落入不可见文本。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.OnyxFolding = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
  const MAX_FOLD_TEXT = 1500000;
  const MAX_FOLD_LINES = 60000;

  function indentWidth(line) {
    let n = 0;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === " ") n++;
      else if (line[i] === "\t") n += 4 - (n % 4);
      else break;
    }
    return n;
  }

  // 扫描并匹配 {} / [] / ()（跳过字符串、模板串、行注释、块注释、正则字面量与 Python/SQL 注释）
  function bracketRanges(lines, lang) {
    const res = [];
    const stack = [];
    const isHashComment = ["python", "yaml", "bash", "ruby", "perl", "r", "toml", "ini", "docker", "powershell"].includes(lang);
    const isSql = lang === "sql";
    const isPlainCommentOnly = lang === "plain" || lang === "markdown";
    if (isPlainCommentOnly) return res;

    const full = lines.join("\n");
    const lineOffsets = new Array(lines.length);
    let acc = 0;
    for (let i = 0; i < lines.length; i++) { lineOffsets[i] = acc; acc += lines[i].length + 1; }
    const posToLine = (p) => {
      let lo = 0, hi = lineOffsets.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineOffsets[mid] <= p) lo = mid; else hi = mid - 1;
      }
      return lo;
    };

    let state = "code", quote = "", esc = false;
    let lastSigChar = "";
    const n = full.length;
    for (let i = 0; i < n; i++) {
      const ch = full[i], nx = full[i + 1];
      if (state === "lineComment") {
        if (ch === "\n") state = "code";
        continue;
      }
      if (state === "blockComment") {
        if (ch === "*" && nx === "/") { i++; state = "code"; lastSigChar = "/"; }
        continue;
      }
      if (state === "string") {
        if (esc) { esc = false; continue; }
        if (ch === "\\") { esc = true; continue; }
        if (ch === quote) { state = "code"; lastSigChar = '"'; }
        continue;
      }
      if (state === "template") {
        if (esc) { esc = false; continue; }
        if (ch === "\\") { esc = true; continue; }
        if (ch === "`") { state = "code"; lastSigChar = '"'; }
        continue;
      }
      // code state
      if (isHashComment && ch === "#") { state = "lineComment"; continue; }
      if (isSql && ch === "-" && nx === "-") { state = "lineComment"; i++; continue; }
      if (ch === "/" && nx === "/") { state = "lineComment"; i++; continue; }
      if (ch === "/" && nx === "*") { state = "blockComment"; i++; continue; }
      if (ch === '"' || ch === "'") { state = "string"; quote = ch; esc = false; continue; }
      if (ch === "`") { state = "template"; esc = false; continue; }
      // 正则字面量简单识别（跟在 (=,:;!&|?{}[return 等符号后）且不含换行
      if (ch === "/" && (!lastSigChar || "(=,:;!&|?{}[".includes(lastSigChar))) {
        let j = i + 1, inClass = false, closed = false;
        for (; j < Math.min(n, i + 2000); j++) {
          const cj = full[j];
          if (cj === "\n") break;
          if (cj === "\\") { j++; continue; }
          if (cj === "[") inClass = true;
          else if (cj === "]") inClass = false;
          else if (cj === "/" && !inClass) { closed = true; break; }
        }
        if (closed) {
          i = j;
          while (i + 1 < n && /[a-z]/i.test(full[i + 1])) i++;
          lastSigChar = "/";
          continue;
        }
      }

      if (ch === "{" || ch === "[" || ch === "(") {
        stack.push({ ch, line: posToLine(i) });
      } else if (ch === "}" || ch === "]" || ch === ")") {
        const openFor = ch === "}" ? "{" : (ch === "]" ? "[" : "(");
        // 弹栈到匹配的开括号（容忍不完整的代码片段，不强配错类型）
        if (stack.length) {
          if (stack[stack.length - 1].ch === openFor) {
            const top = stack.pop();
            const ln = posToLine(i);
            if (ln > top.line) res.push({ start: top.line, end: ln, kind: "bracket", ch: openFor });
          } else {
            // 失配右括号：清掉栈顶直到找到同类开括号，找不到则忽略（不强行折叠）
            let k = stack.length - 1;
            while (k >= 0 && stack[k].ch !== openFor) k--;
            if (k >= 0) {
              const top = stack[k];
              stack.length = k;
              const ln = posToLine(i);
              if (ln > top.line) res.push({ start: top.line, end: ln, kind: "bracket", ch: openFor });
            }
          }
        }
      }
      if (!/\s/.test(ch)) lastSigChar = ch;
    }
    return res;
  }

  // HTML / XML 标签头尾配对（跳过注释、CDATA、DOCTYPE、处理指令、自闭合与 HTML void 标签）
  function tagRanges(lines) {
    const text = lines.join("\n");
    const clean = text
      .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "))
      .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, (m) => m.replace(/[^\n]/g, " "))
      .replace(/<\?[\s\S]*?\?>/g, (m) => m.replace(/[^\n]/g, " "))
      .replace(/<![^>]*>/g, (m) => m.replace(/[^\n]/g, " "));

    const tagRe = /<\s*(\/?)\s*([A-Za-z][A-Za-z0-9:_-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)>/g;
    let m;
    const stack = [];
    const ranges = [];
    // 行号前缀表
    const lineStarts = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === "\n") lineStarts.push(i + 1);
    const posToLine = (p) => {
      let lo = 0, hi = lineStarts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= p) lo = mid; else hi = mid - 1; }
      return lo;
    };

    while ((m = tagRe.exec(clean)) !== null) {
      const closing = m[1] === "/";
      const name = m[2].toLowerCase();
      const rawFull = text.slice(m.index, m.index + m[0].length);
      const selfClose = /\/\s*>$/.test(rawFull) || VOID_TAGS.has(name) || rawFull.startsWith("<!");
      const line = posToLine(m.index);
      if (closing) {
        for (let k = stack.length - 1; k >= 0; k--) {
          if (stack[k].name === name) {
            const open = stack[k];
            stack.length = k; // 丢弃未闭合的内层标签，外配对到同名头尾
            if (line > open.line) {
              ranges.push({ start: open.line, end: line, kind: "tag", tag: name, innerRaw: lines.slice(open.line + 1, line).join("\n") });
            }
            break;
          }
        }
      } else if (!selfClose) {
        stack.push({ name, line });
      }
    }
    return ranges;
  }

  // Python / YAML 缩进层级折叠（以冒号结尾的定义/块头 + 更深缩进的后续内容行）
  function indentRanges(lines, lang) {
    const ranges = [];
    const n = lines.length;
    for (let i = 0; i < n; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      if (lang === "python" && !/:\s*(?:#.*)?$/.test(raw)) continue;
      if (lang === "yaml" && !/:\s*(?:#.*)?$/.test(raw)) continue;
      const baseInd = indentWidth(raw);
      let lastContent = -1, firstChildIndent = -1;
      for (let j = i + 1; j < n; j++) {
        const l2 = lines[j];
        if (!l2.trim()) continue;
        if (l2.trim().startsWith("#")) continue; // 纯注释行不改变缩进判定
        const ind = indentWidth(l2);
        if (ind <= baseInd) break;
        if (firstChildIndent < 0) firstChildIndent = ind;
        lastContent = j;
      }
      if (lastContent > i) {
        ranges.push({ start: i, end: lastContent, kind: "indent" });
      }
    }
    return ranges;
  }

  // Markdown 标题层级折叠（跳过围栏代码块）
  function markdownRanges(lines) {
    const ranges = [];
    const heads = [];
    let inFence = false, fenceCh = "";
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (/^\s*(`{3,}|~{3,})/.test(l)) {
        const ch = l.trim()[0];
        if (!inFence) { inFence = true; fenceCh = ch; } else if (ch === fenceCh) inFence = false;
        continue;
      }
      if (inFence) continue;
      const m = /^(#{1,6})\s+\S/.exec(l);
      if (m) heads.push({ line: i, level: m[1].length });
    }
    for (let k = 0; k < heads.length; k++) {
      const h = heads[k];
      let end = lines.length - 1;
      for (let j = k + 1; j < heads.length; j++) {
        if (heads[j].level <= h.level) { end = heads[j].line - 1; break; }
      }
      while (end > h.line && !lines[end].trim()) end--; // 去掉尾部空行只折实际内容
      if (end > h.line) ranges.push({ start: h.line, end, kind: "heading" });
    }
    return ranges;
  }

  function isPlaceholderInner(r) {
    if (r.kind === "tag") {
      const inner = (r.innerRaw || "").trim();
      if (!inner) return true;
      // 单个空标签或纯自闭合占位标签不强折（如 <div>\n <br/>\n</div> 内的 <br/> 本身无内容，但整个 div 若有多个子项仍可折）
      const tagsOnly = inner.replace(/<[^>]+>/g, "").replace(/\s+/g, "");
      if (!tagsOnly && (inner.match(/</g) || []).length <= 1) return true;
      return false;
    }
    // 大括号/括号/缩进块：去掉注释与纯结构符号后必须还有实际内容（过滤空块、纯注释块、仅括号占位块）
    const innerLines = r.innerLines || [];
    const noBlockComments = innerLines.join("\n").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*#.*$/gm, " ");
    const content = noBlockComments.replace(/\/\/[^\n]*/g, " ").replace(/[\s{}[\](),;:]/g, "");
    return content.length === 0;
  }

  function computeFoldCandidates(text, lang) {
    const candMap = new Map();
    if (typeof text !== "string" || !text) return candMap;
    if (text.length > MAX_FOLD_TEXT) return candMap;
    const lines = text.split("\n");
    if (lines.length > MAX_FOLD_LINES) return candMap;

    let raw = [];
    if (lang === "markup" || lang === "xml" || lang === "html") {
      raw = tagRanges(lines);
      // 标签内部 <script>/<style> 的大括号折叠由通用括号扫描补充
      raw = raw.concat(bracketRanges(lines, lang === "markup" ? "javascript" : "javascript"));
    } else if (lang === "markdown") {
      raw = markdownRanges(lines);
    } else if (lang === "python" || lang === "yaml") {
      raw = indentRanges(lines, lang).concat(bracketRanges(lines, lang));
    } else if (lang === "plain") {
      raw = []; // 纯文本不强折（无语法结构）
    } else {
      raw = bracketRanges(lines, lang || "javascript");
    }

    // 过滤不合格块：必须至少包含 1 行隐藏行（end > start）且内部有实际内容，不是空占位/单行/折不了
    const valid = [];
    for (const r of raw) {
      if (r.end <= r.start) continue;
      if (r.start < 0 || r.end >= lines.length) continue;
      r.innerLines = lines.slice(r.start + 1, r.end + 1);
      if (r.kind !== "tag" && isPlaceholderInner(r)) continue;
      if (r.kind === "tag" && isPlaceholderInner(r)) continue;
      valid.push(r);
    }
    // 同一行多个候选取最外层（end 最大），避免一个行号出现两个三角按钮互相打架
    valid.sort((a, b) => a.start - b.start || b.end - a.end);
    for (const r of valid) {
      if (!candMap.has(r.start)) candMap.set(r.start, r.end);
    }
    return candMap;
  }

  function buildProjection(docText, foldedMap) {
    const docLines = docText.split("\n");
    const n = docLines.length;
    const hidden = new Uint8Array(n);
    let hiddenCount = 0;
    for (const [st, en] of foldedMap.entries()) {
      const s = Math.max(0, st | 0), e = Math.min(n - 1, en | 0);
      if (s < e) {
        for (let k = s + 1; k <= e; k++) {
          if (!hidden[k]) { hidden[k] = 1; hiddenCount++; }
        }
      }
    }
    const visDocIdx = [], projLineStart = [], lineLen = [], docLineStart = [];
    const parts = [];
    let docOff = 0, projOff = 0;
    for (let i = 0; i < n; i++) {
      const len = docLines[i].length;
      if (!hidden[i]) {
        visDocIdx.push(i);
        projLineStart.push(projOff);
        lineLen.push(len);
        docLineStart.push(docOff);
        parts.push(docLines[i]);
        projOff += len + 1;
      }
      docOff += len + 1;
    }
    // 每行真实结尾（不含 \n）在 docText 中的偏移
    const lineEndDoc = docLineStart.map((st, i) => st + lineLen[i]);
    const proj = parts.join("\n");
    return { proj, visDocIdx, projLineStart, lineLen, docLineStart, lineEndDoc, hiddenCount, visCount: visDocIdx.length, docLinesCount: n };
  }

  // 投影位置 -> 文档位置（用于 selectionStart / selectionEnd 映射；保证与 docPosToProj 互逆）
  function projPosToDoc(pos, map) {
    const p = Math.max(0, Math.min(map.proj.length, pos | 0));
    const arr = map.projLineStart;
    let lo = 0, hi = arr.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (arr[mid] <= p) lo = mid; else hi = mid - 1;
    }
    const len = map.lineLen[lo] || 0;
    const k = Math.max(0, Math.min(len, p - arr[lo]));
    return map.docLineStart[lo] + k;
  }

  // 文档位置 -> 投影位置（仅对可见行内的文档位置调用）
  function docPosToProj(docPos, map) {
    const d = Math.max(0, Math.min(map.docLineStart[map.docLineStart.length - 1] + map.lineLen[map.lineLen.length - 1], docPos | 0));
    // 二分定位右most docLineStart <= d 的可见行
    const arr = map.docLineStart;
    let lo = 0, hi = arr.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (arr[mid] <= d) lo = mid; else hi = mid - 1;
    }
    // 若 d 落在隐藏区间（比 lo 行的下一行起点还远），返回下一可见行起点（调用方负责先展开）
    const k = Math.max(0, Math.min(map.lineLen[lo] || 0, d - arr[lo]));
    return map.projLineStart[lo] + k;
  }

  // 替换结束边界映射：绝不跨过隐藏行去删隐藏文本
  function endBoundaryToDoc(pos, map) {
    const p = Math.max(0, Math.min(map.proj.length, pos | 0));
    if (p === map.proj.length) return map.lineEndDoc[map.lineEndDoc.length - 1];
    // 若 p 正好在某个换行符之后（即 p 是下一可见行起点，p>0 且前一个字符是 \n），结束边界落在被删换行符紧后方（保留所有隐藏行）
    if (p > 0 && map.proj[p - 1] === "\n") {
      const arr = map.projLineStart;
      let lo = 0, hi = arr.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (arr[mid] <= p - 1) lo = mid; else hi = mid - 1; }
      // lo 可能是下一可见行（若换行符属于上一行且 arr[lo] === p），此时取 lo-1 作为被删换行所在可见行
      const lineIdx = (arr[lo] === p && lo > 0) ? lo - 1 : lo;
      return map.lineEndDoc[lineIdx] + 1; // +1 跨过 docText 中那一个 \n，隐藏行从下一位置完整保留
    }
    return projPosToDoc(p, map);
  }

  function computeEditSpan(oldP, newP, oldMap) {
    const minL = Math.min(oldP.length, newP.length);
    let pre = 0;
    while (pre < minL && oldP[pre] === newP[pre]) pre++;
    let suf = 0;
    while (suf < minL - pre && oldP[oldP.length - 1 - suf] === newP[newP.length - 1 - suf]) suf++;
    const oldEnd = oldP.length - suf;
    const ins = newP.slice(pre, newP.length - suf);
    const docStart = projPosToDoc(pre, oldMap);
    let docEnd = endBoundaryToDoc(oldEnd, oldMap);
    if (docEnd < docStart) docEnd = docStart;
    return { docStart, docEnd, ins };
  }

  // 纯函数模拟一次原生编辑：给定旧 docText、foldedMap 与新投影 newProj，计算新 docText（与浏览器控制器完全同一实现）
  function applyProjectionEdit(docText, foldedMap, newProj) {
    const oldMap = buildProjection(docText, foldedMap);
    if (newProj === oldMap.proj) return docText;
    const span = computeEditSpan(oldMap.proj, newProj, oldMap);
    const docEnd = Math.min(docText.length, Math.max(span.docStart, span.docEnd));
    return docText.slice(0, span.docStart) + span.ins + docText.slice(docEnd);
  }

  // 纯函数 reconciles 折叠集合：编辑后重算结构候选，仅保留仍然合法的折叠区间（按行偏移平移未受影响的折叠）
  function reconcileFolds(oldFoldedMap, oldDocText, newDocText, newCandMap) {
    const next = new Map();
    // 用行号粗略平移（按编辑前后行差）+ 候选合法性校验，保证绝不折叠不匹配的行区间
    const oldLinesCount = oldDocText.split("\n").length;
    const newLinesCount = newDocText.split("\n").length;
    const lineDelta = newLinesCount - oldLinesCount;
    const oldArr = Array.from(oldFoldedMap.entries()).sort((a, b) => a[0] - b[0]);
    for (const [st, en] of oldArr) {
      const candEnd = newCandMap.get(st);
      if (candEnd !== undefined && candEnd >= st + 1) {
        next.set(st, candEnd);
        continue;
      }
      if (lineDelta !== 0) {
        const st2 = st + lineDelta, en2 = en + lineDelta;
        const cand2 = newCandMap.get(st2);
        if (cand2 !== undefined && cand2 >= st2 + 1) next.set(st2, cand2);
      }
    }
    // 过滤父子重叠已自然兼容（外层折叠包含内层行号本就安全，inner 只是 start 也被标为隐藏——markers 只画可见行的三角）
    void oldLinesCount;
    return next;
  }

  // 会话控制器（浏览器端 DOM 实例属性桥接）
  function createController(editor, hooks) {
    const proto = Object.getPrototypeOf(editor);
    const descVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    const descSS = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "selectionStart");
    const descSE = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "selectionEnd");
    const nativeSetRange = proto.setSelectionRange;
    const nativeSetRangeText = proto.setRangeText;
    const nativeGetVal = () => descVal.get.call(editor);
    const nativeSetVal = (v) => descVal.set.call(editor, v);
    const nativeSelS = () => descSS.get.call(editor);
    const nativeSelE = () => descSE.get.call(editor);

    const FC = {
      folded: new Map(),
      docText: "",
      map: null,
      candMap: new Map(),
      candDirty: true,
    };
    void proto;

    const active = () => FC.folded.size > 0;

    function docOffsetOfLineInText(txt, line0) {
      const lines = txt.split("\n");
      let p = 0;
      for (let i = 0; i < Math.min(Math.max(0, line0), lines.length); i++) p += lines[i].length + 1;
      return p;
    }

    function ensureCandMap() {
      const doc = active() ? FC.docText : nativeGetVal();
      if (FC.candDirty || FC._candDocRef !== doc) {
        FC.candMap = computeFoldCandidates(doc, (hooks.getLang && hooks.getLang()) || "plain");
        FC.candDirty = false;
        FC._candDocRef = doc;
      }
      return FC.candMap;
    }

    function syncFromNativeAfterProgrammaticMap(map, caretDocPos) {
      if (nativeGetVal() !== map.proj) {
        nativeSetVal(map.proj);
      }
      FC.map = map;
      if (typeof caretDocPos === "number") {
        const cp = docPosToProj(caretDocPos, map);
        nativeSetRange.call(editor, cp, cp);
      }
      if (hooks.onViewChanged) hooks.onViewChanged();
    }

    function unfoldDocPositionsIfNeeded(docPositions) {
      if (!active()) return false;
      const lines = FC.docText.split("\n");
      const starts = new Array(lines.length);
      let acc = 0;
      for (let i = 0; i < lines.length; i++) { starts[i] = acc; acc += lines[i].length + 1; }
      let changed = false;
      for (const [st, en] of Array.from(FC.folded.entries())) {
        const lastHiddenLine = Math.min(lines.length - 1, en);
        const hiddenStartOff = starts[st + 1] !== undefined ? starts[st + 1] : acc;
        const hiddenEndOff = starts[lastHiddenLine] + lines[lastHiddenLine].length;
        for (const dp of docPositions) {
          if (dp > hiddenStartOff && dp < hiddenEndOff) {
            FC.folded.delete(st);
            changed = true;
            break;
          }
        }
      }
      return changed;
    }

    function applyFoldMap(nextFolded, caretDocPos) {
      // 进入折叠前先把当前原生值同步为完整全文；展开全部时也必须使用 FC.docText（不能反读仍是投影的原生 value）
      if (!active()) FC.docText = nativeGetVal();
      let cp = caretDocPos;
      if (typeof cp !== "number") {
        if (FC.map) cp = projPosToDoc(nativeSelS(), FC.map);
        else cp = nativeSelS();
      }
      FC.folded = nextFolded;
      const map = buildProjection(FC.docText, FC.folded);
      if (nativeGetVal() !== map.proj) nativeSetVal(map.proj); // 先写完整目标投影（全展开时即完整全文）
      FC.map = active() ? map : null;
      if (!active()) FC.docText = map.proj;
      // 设置光标（全展开时 doc 坐标即原生坐标；仍折叠时经 docPosToProj 映射）
      const targetNativePos = active() ? docPosToProj(cp, map) : Math.min(map.proj.length, Math.max(0, cp));
      try { nativeSetRange.call(editor, targetNativePos, targetNativePos); } catch (_) {}
      if (hooks.onViewChanged) hooks.onViewChanged();
    }

    // 处理真实原生 input 事件（用户打字/粘贴/原生撤销/输入法提交）——在应用 afterEdit 之前同步全文
    function onNativeInput() {
      if (!active()) {
        FC.docText = nativeGetVal();
        return;
      }
      const oldP = FC.map ? FC.map.proj : buildProjection(FC.docText, FC.folded).proj;
      const newP = nativeGetVal();
      if (newP === oldP) return;
      const oldDoc = FC.docText;
      const span = computeEditSpan(oldP, newP, FC.map);
      const ins = span.ins;
      const docStart = span.docStart;
      const newDoc = applyProjectionEdit(oldDoc, FC.folded, newP);
      const docCaretNew = Math.max(0, Math.min(newDoc.length, span.docStart + ins.length));

      // 重算候选并协调现有折叠集合
      const newCands = computeFoldCandidates(newDoc, (hooks.getLang && hooks.getLang()) || "plain");
      FC.candMap = newCands;
      FC.candDirty = false;
      FC._candDocRef = newDoc;
      FC.docText = newDoc;
      FC.folded = reconcileFolds(FC.folded, oldDoc, newDoc, newCands);

      const map = buildProjection(newDoc, FC.folded);
      FC.map = map;
      const cp = docPosToProj(docCaretNew, map);
      if (map.proj !== newP) {
        nativeSetVal(map.proj);
      }
      // 调整 caret 到投影中的精确位置（不覆盖已有非折叠选区方向，简单收敛为当前光标）
      try { nativeSetRange.call(editor, cp, cp); } catch (_) {}
      if (hooks.onModelEdited) hooks.onModelEdited();
    }

    // 包装原生实例属性与选区方法：外部看到的永远是「完整文档全文 + 文档偏移坐标」
    Object.defineProperty(editor, "value", {
      configurable: true,
      enumerable: true,
      get() {
        return active() ? FC.docText : nativeGetVal();
      },
      set(v) {
        const txt = String(v == null ? "" : v);
        FC.folded.clear();
        FC.map = null;
        FC.candDirty = true;
        FC.docText = txt;
        nativeSetVal(txt);
        if (hooks.onViewChanged) hooks.onViewChanged();
      },
    });
    Object.defineProperty(editor, "selectionStart", {
      configurable: true,
      get() {
        if (!active()) return nativeSelS();
        return projPosToDoc(nativeSelS(), FC.map);
      },
      set(v) { this.setSelectionRange(v, v); },
    });
    Object.defineProperty(editor, "selectionEnd", {
      configurable: true,
      get() {
        if (!active()) return nativeSelE();
        return projPosToDoc(nativeSelE(), FC.map);
      },
      set(v) { this.setSelectionRange(this.selectionStart, v); },
    });

    editor.setSelectionRange = function (s, e, dir) {
      const ss = typeof s === "number" ? s : 0;
      const ee = typeof e === "number" ? e : ss;
      if (active()) {
        unfoldDocPositionsIfNeeded([ss, ee]);
        const map = buildProjection(FC.docText, FC.folded);
        if (map.proj !== nativeGetVal()) nativeSetVal(map.proj);
        FC.map = map;
        const ps = docPosToProj(ss, map), pe = docPosToProj(ee, map);
        nativeSetRange.call(editor, Math.min(ps, pe), Math.max(ps, pe), dir);
        // 若原方向反向，恢复方向（selectionDirection 未单独包装，仅常见从左到右）
        if (hooks.onViewChanged) hooks.onViewChanged();
      } else {
        nativeSetRange.call(editor, ss, ee, dir);
      }
    };

    editor.setRangeText = function (newText, s, e, mode) {
      const ss = typeof s === "number" ? s : nativeSelS();
      const ee = typeof e === "number" ? e : nativeSelE();
      if (active()) {
        unfoldDocPositionsIfNeeded([ss, ee]);
        let map = buildProjection(FC.docText, FC.folded);
        FC.map = map;
        const ps = docPosToProj(ss, map), pe = docPosToProj(ee, map);
        nativeSetRangeText.call(editor, String(newText), ps, pe, mode || "end");
        // setRangeText 不触发 input 事件，手动走一次增量同步把 newDoc 与 map 对齐
        FC.docText = buildFullAfterExplicitRange(FC.docText, ss, ee, String(newText));
        FC.candDirty = true;
        map = buildProjection(FC.docText, FC.folded);
        if (nativeGetVal() !== map.proj) nativeSetVal(map.proj);
        FC.map = map;
        if (hooks.onViewChanged) hooks.onViewChanged();
      } else {
        nativeSetRangeText.call(editor, newText, s, e, mode);
      }
    };

    function buildFullAfterExplicitRange(doc, s, e, ins) {
      return doc.slice(0, Math.max(0, s)) + ins + doc.slice(Math.max(0, e));
    }

    const controller = {
      get docText() { return active() ? FC.docText : nativeGetVal(); },
      viewText() { return nativeGetVal(); },
      isActive: active,
      viewRowOfDocLine(docLine0) {
        if (!active() || !FC.map) return docLine0;
        const idx = FC.map.visDocIdx.indexOf(docLine0);
        return idx >= 0 ? idx : FC.map.visDocIdx.length - 1;
      },
      foldedCount: () => FC.folded.size,
      foldedMap: () => FC.folded,
      hiddenLineCount: () => (FC.map ? FC.map.hiddenCount : 0),
      visDocIdx: () => (active() && FC.map ? FC.map.visDocIdx.slice() : null),
      candidateMap: () => ensureCandMap(),
      invalidateCandidates() { FC.candDirty = true; },
      clearFolds(opts) {
        applyFoldMap(new Map());
        FC.candDirty = true;
        if (opts && opts.silent && hooks.onViewChangedSilent) hooks.onViewChangedSilent();
      },
      toggleAtDocLine(docLine0) {
        const cands = ensureCandMap();
        // 若该行已被外层折叠隐藏，先只考虑可见头行；若自身已有折叠则展开
        if (FC.folded.has(docLine0)) {
          const next = new Map(FC.folded);
          next.delete(docLine0);
          // 同时展开其子折叠（折叠子项本来在外层隐藏期内，展开外层时若子项仍折叠则保留子折叠？用户预期逐层展开更清晰：只展开当前层）
          applyFoldMap(next);
          return true;
        }
        if (!cands.has(docLine0)) return false;
        const next = new Map(FC.folded);
        next.set(docLine0, cands.get(docLine0));
        applyFoldMap(next);
        return true;
      },
      toggleCurrent() {
        const doc = FC.docText || nativeGetVal();
        const s = editor.selectionStart;
        const curLine0 = doc.slice(0, Math.min(doc.length, s)).split("\n").length - 1;
        const cands = ensureCandMap();
        if (FC.folded.has(curLine0)) { controller.toggleAtDocLine(curLine0); return true; }
        if (cands.has(curLine0)) { controller.toggleAtDocLine(curLine0); return true; }
        // 若当前行在已折叠区域内，找覆盖它的最小折叠头展开
        let best = null;
        for (const [st, en] of FC.folded.entries()) {
          if (curLine0 > st && curLine0 <= en && (!best || st > best)) best = st;
        }
        if (best !== null) { controller.toggleAtDocLine(best); return true; }
        // 找包含当前行的最内层可折叠候选
        let inner = null;
        for (const [st, en] of cands.entries()) {
          if (st <= curLine0 && curLine0 <= en && (!inner || st > inner.st)) inner = { st, en };
        }
        if (inner) { controller.toggleAtDocLine(inner.st); return true; }
        return false;
      },
      foldAll() {
        const cands = ensureCandMap();
        // 只折最外层候选（被外层隐藏的内层无需重复标记，展开外层时内层保持原样更清晰）
        const entries = Array.from(cands.entries()).sort((a, b) => a[0] - b[0]);
        const next = new Map();
        let outerEnd = -1;
        for (const [st, en] of entries) {
          if (st > outerEnd) { next.set(st, en); outerEnd = en; }
        }
        if (!next.size) return 0;
        applyFoldMap(next);
        return next.size;
      },
      unfoldAll() { controller.clearFolds({ silent: false }); },
      unfoldForDocLine(docLine0) {
        if (unfoldDocPositionsIfNeeded([docOffsetOfLineInText(FC.docText, docLine0)])) {
          const map = buildProjection(FC.docText, FC.folded);
          syncFromNativeAfterProgrammaticMap(map);
          FC.map = map;
          return true;
        }
        return false;
      },
    };

    return { controller, onNativeInput };
  }

  return {
    computeFoldCandidates,
    buildProjection,
    projPosToDoc,
    docPosToProj,
    endBoundaryToDoc,
    applyProjectionEdit,
    reconcileFolds,
    createController,
  };
});
