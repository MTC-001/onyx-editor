/* Onyx 离线多语言格式化引擎（纯本地执行，不联网、不 eval、不改动字符串字面量内容）。
 * 挂载为 window.OnyxFormatters；在 Node 环境下也可 require 供单元测试直接调用。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.OnyxFormatters = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const INDENT_OPTS = [
    { id: "i2", label: "2 空格缩进" },
    { id: "i4", label: "4 空格缩进" },
    { id: "tab", label: "Tab 缩进" },
  ];

  // 菜单二级按语言，三级为各语言的细节格式化选项；defaultOpt 供 Ctrl+Shift+F 与批量格式化使用
  const FORMAT_MENU = [
    {
      lang: "json", label: "JSON", defaultOpt: "i2",
      opts: [
        { id: "i2", label: "2 空格缩进" },
        { id: "i4", label: "4 空格缩进" },
        { id: "tab", label: "Tab 缩进" },
        { id: "min", label: "压缩为单行" },
        { id: "sort2", label: "按键名排序" },
        { id: "sortMin", label: "按键名排序并压缩" },
        { id: "validate", label: "校验语法" },
        { id: "escape", label: "转义为字符串" },
        { id: "unescape", label: "反转义字符串" },
      ],
    },
    {
      lang: "xml", label: "XML", defaultOpt: "i2",
      opts: [
        { id: "i2", label: "2 空格缩进" },
        { id: "i4", label: "4 空格缩进" },
        { id: "tab", label: "Tab 缩进" },
        { id: "min", label: "压缩为单行" },
        { id: "validate", label: "校验格式" },
        { id: "escape", label: "转义特殊字符" },
        { id: "unescape", label: "反转义实体" },
      ],
    },
    {
      lang: "html", label: "HTML", defaultOpt: "i2",
      opts: [
        { id: "i2", label: "2 空格缩进" },
        { id: "i4", label: "4 空格缩进" },
        { id: "min", label: "压缩标签间空白" },
      ],
    },
    { lang: "javascript", label: "JavaScript", defaultOpt: "i2", opts: INDENT_OPTS.map((o) => Object.assign({}, o)) },
    { lang: "typescript", label: "TypeScript", defaultOpt: "i2", opts: INDENT_OPTS.map((o) => Object.assign({}, o)) },
    { lang: "css", label: "CSS", defaultOpt: "i2", opts: INDENT_OPTS.map((o) => Object.assign({}, o)).concat([{ id: "min", label: "压缩为单行" }]) },
    {
      lang: "sql", label: "SQL", defaultOpt: "i2u",
      opts: [
        { id: "i2u", label: "关键字大写 + 2 空格缩进" },
        { id: "i4u", label: "关键字大写 + 4 空格缩进" },
        { id: "i2k", label: "保持原大小写 + 2 空格缩进" },
        { id: "minu", label: "压缩为单行且大写" },
        { id: "kwUpper", label: "仅关键字转大写" },
        { id: "kwLower", label: "仅关键字转小写" },
      ],
    },
    {
      lang: "python", label: "Python", defaultOpt: "clean",
      opts: [
        { id: "clean", label: "清理多余空行与行尾空格" },
        { id: "tab2space", label: "行首 Tab 转 4 空格" },
        { id: "space2tab", label: "行首空格转 Tab" },
        { id: "trim", label: "清理行尾空格" },
      ],
    },
    { lang: "clike", label: "C / C++ / Java / C#", defaultOpt: "i2", opts: INDENT_OPTS.map((o) => Object.assign({}, o)) },
    {
      lang: "yaml", label: "YAML", defaultOpt: "tab2space",
      opts: [
        { id: "tab2space", label: "行首 Tab 转 2 空格" },
        { id: "colon", label: "冒号后统一单空格" },
        { id: "trim", label: "清理行尾空格" },
      ],
    },
  ];

  const FORMAT_BY_LANG = {};
  FORMAT_MENU.forEach((m) => { FORMAT_BY_LANG[m.lang] = m; });

  function unitOf(optId) {
    if (optId === "tab") return "\t";
    if (optId === "i4" || optId === "i4u") return "    ";
    return "  ";
  }

  // 判断编辑器当前 lang/path 对应哪个格式化语言入口（用于菜单高亮「当前」、Ctrl+Shift+F 和批量格式化）
  function resolveMenuLang(stateLang, path, sampleText) {
    const l = stateLang || "";
    const p = (path || "").toLowerCase();
    if (l === "json" || l === "json5") return "json";
    if (l === "markup") {
      if (/\.(html?|htm)$/i.test(p)) return "html";
      if (p.endsWith(".xml") || /\.xml$/i.test(p)) return "xml";
      const head = (sampleText || "").trimStart().slice(0, 120).toLowerCase();
      if (head.startsWith("<!doctype html") || head.startsWith("<html")) return "html";
      return "xml";
    }
    if (l === "javascript" || l === "jsx") return "javascript";
    if (l === "typescript" || l === "tsx") return "typescript";
    if (l === "css" || l === "scss" || l === "less") return "css";
    if (l === "sql") return "sql";
    if (l === "python") return "python";
    if (l === "c" || l === "cpp" || l === "java" || l === "csharp" || l === "clike") return "clike";
    if (l === "yaml") return "yaml";
    return null;
  }

  // ---------------- JavaScript / TypeScript / C 系格式化 ----------------
  const CONTROL_PAREN = new Set(["if", "for", "while", "switch", "catch", "with"]);
  const REGEX_PREV = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "return", "typeof", "case", "in", "of", "void", "delete", "throw", "yield", "await", "=>"]);
  const MULTI_OPS = ["===", "!==", ">>>", "**=", "...", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "**", "<<", ">>", "&=", "|=", "^="];

  function tokenizeBraceCode(text, isJs) {
    const toks = [];
    let i = 0, n = text.length;
    let atLineStart = true;
    while (i < n) {
      const ch = text[i];
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        atLineStart = ch === "\n" || (atLineStart && (ch === " " || ch === "\t"));
        i++;
        continue;
      }
      if (ch === "#" && atLineStart && !isJs) {
        let j = i;
        while (j < n && text[j] !== "\n") j++;
        toks.push({ t: "pre", v: text.slice(i, j).trimEnd() });
        i = j;
        atLineStart = true;
        continue;
      }
      atLineStart = false;
      if (ch === "/" && text[i + 1] === "/") {
        let j = i + 2;
        while (j < n && text[j] !== "\n") j++;
        toks.push({ t: "linecomment", v: text.slice(i, j).trimEnd() });
        i = j;
        continue;
      }
      if (ch === "/" && text[i + 1] === "*") {
        let j = i + 2;
        while (j < n && !(text[j] === "*" && text[j + 1] === "/")) j++;
        j = Math.min(n, j + 2);
        toks.push({ t: "blockcomment", v: text.slice(i, j) });
        i = j;
        continue;
      }
      if (ch === '"' || ch === "'" || (isJs && ch === "`")) {
        const q = ch;
        let j = i + 1;
        while (j < n) {
          if (text[j] === "\\") { j += 2; continue; }
          if (text[j] === q) { j++; break; }
          j++;
        }
        toks.push({ t: "str", v: text.slice(i, j) });
        i = j;
        continue;
      }
      // 正则字面量启发式（仅在合理前置 token 后尝试，且必须本行内闭合，避免把除法误当正则吞掉后半行）
      if (ch === "/") {
        const prev = [...toks].reverse().find((x) => x.t !== "blockcomment" && x.t !== "linecomment");
        if (!prev || REGEX_PREV.has(prev.v)) {
          let j = i + 1, inClass = false, ok = false;
          while (j < n && text[j] !== "\n") {
            if (text[j] === "\\") { j += 2; continue; }
            if (text[j] === "[") inClass = true;
            else if (text[j] === "]") inClass = false;
            else if (text[j] === "/" && !inClass) { j++; ok = true; break; }
            j++;
          }
          if (ok) {
            while (j < n && /[a-z]/i.test(text[j])) j++;
            toks.push({ t: "str", v: text.slice(i, j) });
            i = j;
            continue;
          }
        }
      }
      if (/[A-Za-z_$]/.test(ch)) {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_$]/.test(text[j])) j++;
        toks.push({ t: "word", v: text.slice(i, j) });
        i = j;
        continue;
      }
      if (/[0-9]/.test(ch)) {
        let j = i + 1;
        while (j < n && /[0-9a-fA-FxXoObBn_.]/.test(text[j])) j++;
        toks.push({ t: "num", v: text.slice(i, j) });
        i = j;
        continue;
      }
      let op = ch;
      for (const m of MULTI_OPS) {
        if (text.startsWith(m, i)) { op = m; break; }
      }
      toks.push({ t: "punct", v: op });
      i += op.length;
    }
    return toks;
  }

  function formatBraceCode(text, indentOpt, isJs) {
    const toks = tokenizeBraceCode(text, isJs);
    const unit = unitOf(indentOpt);
    const lines = [];
    let cur = "", curIndent = 0, indent = 0, parenDepth = 0;

    const lastChar = () => (cur.length ? cur[cur.length - 1] : "");
    const trimRight = () => { cur = cur.replace(/[ \t]+$/, ""); };
    const ensureCur = () => { if (!cur) curIndent = indent; };
    const newLine = () => {
      if (cur.trim()) lines.push(unit.repeat(Math.max(0, curIndent)) + cur.trimEnd());
      cur = "";
    };
    const addWordLike = (s) => {
      ensureCur();
      const lc = lastChar();
      if (cur && lc && !"([{,;:.+-*/=!?&|<>%".includes(lc) && lc !== " ") cur += " ";
      cur += s;
    };

    for (let i = 0; i < toks.length; i++) {
      const tok = toks[i];
      const v = tok.v;
      if (tok.t === "pre") {
        newLine();
        lines.push(v);
        continue;
      }
      if (tok.t === "linecomment") {
        ensureCur();
        trimRight();
        if (cur) cur += " ";
        cur += v;
        newLine();
        continue;
      }
      if (tok.t === "blockcomment") {
        if (v.includes("\n")) {
          newLine();
          const pad = unit.repeat(Math.max(0, indent));
          v.split("\n").forEach((ln) => { if (ln.trim()) lines.push(pad + ln.trim()); });
        } else {
          addWordLike(v);
          cur += " ";
        }
        continue;
      }
      if (v === "{") {
        ensureCur();
        trimRight();
        if (cur) cur += " ";
        cur += "{";
        newLine();
        indent++;
      } else if (v === "}") {
        newLine();
        indent = Math.max(0, indent - 1);
        ensureCur();
        cur = "}";
        const next = toks[i + 1];
        if (!next || !([";", ",", ")", "]", ".", "?.", "else", "catch", "finally", "while"].includes(next.v))) newLine();
      } else if (v === ";") {
        ensureCur();
        trimRight();
        cur += ";";
        if (parenDepth === 0) newLine();
        else cur += " ";
      } else if (v === "(") {
        ensureCur();
        if (cur) {
          trimRight();
          const m = cur.match(/([A-Za-z_$][A-Za-z0-9_$]*)$/);
          if (m && CONTROL_PAREN.has(m[1])) cur += " ";
        }
        cur += "(";
        parenDepth++;
      } else if (v === ")") {
        trimRight();
        if (!cur) curIndent = indent;
        cur += ")";
        parenDepth = Math.max(0, parenDepth - 1);
      } else if (v === "[") {
        ensureCur();
        const m = cur.match(/([A-Za-z_$][A-Za-z0-9_$]*)$/);
        if (m && (m[1] === "return" || m[1] === "typeof" || m[1] === "case" || m[1] === "yield")) cur += " ";
        cur += "[";
      } else if (v === "]") {
        trimRight();
        cur += "]";
      } else if (v === ",") {
        trimRight();
        if (!cur) curIndent = indent;
        cur += ",";
        const next = toks[i + 1];
        if (next && next.v !== "}" && next.v !== "]" && next.v !== ")" && next.t !== "linecomment") cur += " ";
      } else if (v === "." || v === "?.") {
        trimRight();
        cur += v;
      } else if (v === ":") {
        trimRight();
        cur += ": ";
      } else if (v === "++" || v === "--") {
        trimRight();
        cur += v;
      } else if (tok.t === "word" || tok.t === "num" || tok.t === "str") {
        // 模板字符串或含换行字符串单独成行保护，绝不拆开内容
        addWordLike(v);
      } else {
        // 二元/通用运算符：两侧留空格（紧贴行首则不留前导空格）
        ensureCur();
        trimRight();
        if (cur) cur += " ";
        cur += v + " ";
      }
    }
    newLine();
    return lines.join("\n");
  }

  // ---------------- CSS 格式化 ----------------
  function tokenizeCss(text) {
    const toks = [];
    let i = 0, n = text.length;
    while (i < n) {
      const ch = text[i];
      if (/\s/.test(ch)) {
        let j = i + 1;
        while (j < n && /\s/.test(text[j])) j++;
        toks.push({ t: "ws", v: " " });
        i = j;
        continue;
      }
      if (ch === "/" && text[i + 1] === "*") {
        let j = i + 2;
        while (j < n && !(text[j] === "*" && text[j + 1] === "/")) j++;
        j = Math.min(n, j + 2);
        toks.push({ t: "comment", v: text.slice(i, j) });
        i = j;
        continue;
      }
      if (ch === '"' || ch === "'") {
        const q = ch;
        let j = i + 1;
        while (j < n) {
          if (text[j] === "\\") { j += 2; continue; }
          if (text[j] === q) { j++; break; }
          j++;
        }
        toks.push({ t: "str", v: text.slice(i, j) });
        i = j;
        continue;
      }
      if (ch === "{" || ch === "}" || ch === ";" || ch === "(" || ch === ")" || ch === ":") {
        toks.push({ t: "punct", v: ch });
        i++;
        continue;
      }
      let j = i + 1;
      while (j < n && !/[\s{};():"'\/]/.test(text[j])) {
        if (text[j] === "/" && (text[j + 1] === "*" || text[j + 1] === "/")) break;
        j++;
      }
      toks.push({ t: "raw", v: text.slice(i, j) });
      i = j;
    }
    return toks;
  }

  function formatCss(text, optId) {
    const toks = tokenizeCss(text);
    const minify = optId === "min";
    if (minify) {
      let out = "";
      const prevReal = (idx) => { for (let k = idx - 1; k >= 0; k--) if (toks[k].t !== "ws" && toks[k].t !== "comment") return toks[k]; return null; };
      const nextReal = (idx) => { for (let k = idx + 1; k < toks.length; k++) if (toks[k].t !== "ws" && toks[k].t !== "comment") return toks[k]; return null; };
      for (let i = 0; i < toks.length; i++) {
        const t = toks[i];
        if (t.t === "comment") continue;
        if (t.t === "ws") {
          const pr = prevReal(i), nx = nextReal(i);
          if (pr && nx && !"{}();,".includes(pr.v) && !"{}();,".includes(nx.v) && !out.endsWith(" ") && out.length) out += " ";
          continue;
        }
        if (t.v === "{") { out = out.replace(/ +$/, "") + "{"; }
        else if (t.v === "}") {
          out = out.replace(/ +$/, "");
          if (out.endsWith(";")) out = out.slice(0, -1);
          out += "}";
        } else if (t.v === ";") { out = out.replace(/ +$/, "") + ";"; }
        else if (t.v === "(") { out = out.replace(/ +$/, "") + "("; }
        else if (t.v === ")") { out = out.replace(/ +$/, "") + ")"; }
        else { out += t.v; }
      }
      return out.replace(/ +$/, "");
    }
    const unit = unitOf(optId);
    const lines = [];
    let cur = "", curIndent = 0, indent = 0, parenDepth = 0;
    const ensureCur = () => { if (!cur) curIndent = indent; };
    const trimRight = () => { cur = cur.replace(/ +$/, ""); };
    const newLine = () => { if (cur.trim()) lines.push(unit.repeat(Math.max(0, curIndent)) + cur.trimEnd()); cur = ""; };
    const appendPiece = (v) => {
      ensureCur();
      if (cur && !/[ (,:>~+{[]$/.test(cur) && !/^[),;:>~+{}]/.test(v)) cur += " ";
      cur += v;
    };
    for (let i = 0; i < toks.length; i++) {
      const tok = toks[i];
      if (tok.t === "ws") {
        if (cur && !cur.endsWith(" ") && cur !== unit.repeat(curIndent)) {
          const tail = cur[cur.length - 1];
          if (tail !== "{" && tail !== ";" && tail !== "(" && tail !== ":" && tail !== ",") cur += " ";
        }
        continue;
      }
      if (tok.t === "comment") continue;
      const v = tok.v;
      if (v === "{") {
        trimRight();
        if (cur) cur += " ";
        cur += "{";
        newLine();
        indent++;
      } else if (v === "}") {
        newLine();
        indent = Math.max(0, indent - 1);
        curIndent = indent;
        cur = "}";
        newLine();
      } else if (v === ";") {
        trimRight();
        ensureCur();
        cur += ";";
        if (parenDepth === 0) newLine();
        else cur += " ";
      } else if (v === ":") { trimRight(); ensureCur(); cur += ":"; if (parenDepth === 0 && indent > 0) cur += " "; }
      else if (v === "(") { trimRight(); cur += "("; parenDepth++; }
      else if (v === ")") { trimRight(); cur += ")"; parenDepth = Math.max(0, parenDepth - 1); }
      else appendPiece(v);
    }
    newLine();
    return lines.join("\n");
  }

  // ---------------- SQL 格式化 ----------------
  const SQL_KEYWORDS = new Set(("SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE DROP ALTER ADD COLUMN INDEX VIEW JOIN INNER LEFT RIGHT FULL OUTER CROSS ON GROUP BY ORDER HAVING LIMIT OFFSET DISTINCT AS AND OR NOT NULL IS IN EXISTS LIKE BETWEEN UNION ALL CASE WHEN THEN ELSE END ASC DESC PRIMARY KEY FOREIGN REFERENCES DEFAULT CONSTRAINT UNIQUE CHECK AUTO_INCREMENT SERIAL INT VARCHAR TEXT BIGINT BOOLEAN TIMESTAMP DATE DECIMAL COUNT SUM AVG MAX MIN COALESCE CAST IF OVER PARTITION").split(" "));
  const SQL_CLAUSE_NEWLINE = new Set(["SELECT", "FROM", "WHERE", "HAVING", "LIMIT", "OFFSET", "VALUES", "INSERT", "UPDATE", "SET", "DELETE", "CREATE", "DROP", "ALTER", "UNION"]);

  function tokenizeSql(text) {
    const toks = [];
    let i = 0, n = text.length;
    while (i < n) {
      const ch = text[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === "-" && text[i + 1] === "-") {
        let j = i + 2;
        while (j < n && text[j] !== "\n") j++;
        toks.push({ t: "comment", v: text.slice(i, j).trimEnd() });
        i = j;
        continue;
      }
      if (ch === "/" && text[i + 1] === "*") {
        let j = i + 2;
        while (j < n && !(text[j] === "*" && text[j + 1] === "/")) j++;
        j = Math.min(n, j + 2);
        toks.push({ t: "comment", v: text.slice(i, j) });
        i = j;
        continue;
      }
      if (ch === "'") {
        let j = i + 1;
        while (j < n) {
          if (text[j] === "'" && text[j + 1] === "'") { j += 2; continue; }
          if (text[j] === "'") { j++; break; }
          if (text[j] === "\\") { j += 2; continue; }
          j++;
        }
        toks.push({ t: "str", v: text.slice(i, j) });
        i = j;
        continue;
      }
      if (ch === '"' || ch === "`" || ch === "[") {
        const close = ch === "[" ? "]" : ch;
        let j = i + 1;
        while (j < n && text[j] !== close) j++;
        j = Math.min(n, j + 1);
        toks.push({ t: "ident", v: text.slice(i, j) });
        i = j;
        continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_$]/.test(text[j])) j++;
        toks.push({ t: "word", v: text.slice(i, j), up: text.slice(i, j).toUpperCase() });
        i = j;
        continue;
      }
      if (/[0-9]/.test(ch)) {
        let j = i + 1;
        while (j < n && /[0-9.]/.test(text[j])) j++;
        toks.push({ t: "num", v: text.slice(i, j) });
        i = j;
        continue;
      }
      const two = text.slice(i, i + 2);
      if (["<>", "!=", "<=", ">=", "||", "::"].includes(two)) {
        toks.push({ t: "op", v: two }); i += 2; continue;
      }
      toks.push({ t: "punct", v: ch });
      i++;
    }
    return toks;
  }

  function formatSql(text, optId) {
    const minify = optId === "minu";
    const upper = optId === "i2u" || optId === "i4u" || optId === "minu";
    const unit = optId === "i4u" ? "    " : "  ";
    const toks = tokenizeSql(text);

    if (minify) {
      let out = "";
      for (const t of toks) {
        if (t.t === "comment") {
          // 单行 '--' 注释若直接删除会把后句粘连，必须替换为空格安全分隔
          if (out && !out.endsWith(" ") && !out.endsWith("(")) out += " ";
          continue;
        }
        const val = (upper && t.t === "word" && SQL_KEYWORDS.has(t.up)) ? t.up : t.v;
        if (val === ")" || val === "," || val === ";" || val === ".") {
          out = out.replace(/ +$/, "") + val;
        } else if (val === "(") {
          // IN (...) / VALUES (...) 保留括号前空格可读性更好，函数调用紧贴
          out += (out.endsWith(" ") || !out ? "" : " ") + "(";
        } else {
          out += (out && !/[ (,.]$/.test(out) ? " " : "") + val;
        }
      }
      return out.trim();
    }

    const lines = [];
    let cur = "", curIndent = 0, baseIndent = 0, parenDepth = 0, inSelectCols = false;
    const ensureCur = () => { if (!cur) curIndent = baseIndent; };
    const trimRight = () => { cur = cur.replace(/ +$/, ""); };
    const newLine = () => { if (cur.trim()) lines.push(unit.repeat(Math.max(0, curIndent)) + cur.trimEnd()); cur = ""; };
    const joinSpaceNeeded = (s) => {
      if (!cur) return false;
      const lc = cur[cur.length - 1];
      if ("(.[".includes(lc) || lc === " ") return false;
      if ([".", ")", ",", ";"].includes(s[0])) return false;
      return true;
    };
    const addTok = (s) => {
      ensureCur();
      trimRight();
      if (joinSpaceNeeded(s)) cur += " ";
      cur += s;
    };

    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.t === "comment") {
        ensureCur();
        if (t.v.startsWith("--")) { trimRight(); if (cur) cur += " "; cur += t.v; newLine(); }
        else addTok(t.v);
        continue;
      }
      const up = t.t === "word" ? t.up : "";
      const next = toks[i + 1];
      const nextUp = next && next.t === "word" ? next.up : "";
      let phrase = null;
      if (up === "GROUP" && nextUp === "BY") phrase = { text: "GROUP BY", consume: 1, startKey: "GROUP" };
      else if (up === "ORDER" && nextUp === "BY") phrase = { text: "ORDER BY", consume: 1, startKey: "ORDER" };
      else if (up === "INSERT" && nextUp === "INTO") phrase = { text: "INSERT INTO", consume: 1, startKey: "INSERT" };
      else if (up === "DELETE" && nextUp === "FROM") phrase = { text: "DELETE FROM", consume: 1, startKey: "DELETE" };
      else if (["LEFT", "RIGHT", "INNER", "FULL", "CROSS"].includes(up) && nextUp === "OUTER" && toks[i + 2] && toks[i + 2].up === "JOIN") {
        phrase = { text: up + " OUTER JOIN", consume: 2, startKey: "JOIN" };
      } else if (["LEFT", "RIGHT", "INNER", "FULL", "CROSS"].includes(up) && nextUp === "JOIN") {
        phrase = { text: up + " JOIN", consume: 1, startKey: "JOIN" };
      } else if (up === "UNION" && nextUp === "ALL") phrase = { text: "UNION ALL", consume: 1, startKey: "UNION" };

      const isClause = (t.t === "word" && SQL_CLAUSE_NEWLINE.has(up)) || (phrase && phrase.startKey === "JOIN") || up === "JOIN" || (phrase && (phrase.startKey === "GROUP" || phrase.startKey === "ORDER"));

      if (t.v === "(") {
        ensureCur();
        trimRight();
        cur += "(";
        parenDepth++;
        inSelectCols = false;
        continue;
      }
      if (t.v === ")") { trimRight(); cur += ")"; parenDepth = Math.max(0, parenDepth - 1); continue; }
      if (t.v === ".") { trimRight(); cur += "."; continue; }
      if (t.v === ";") {
        trimRight(); cur += ";";
        newLine();
        lines.push("");
        baseIndent = 0; parenDepth = 0; inSelectCols = false;
        continue;
      }
      if (t.v === ",") {
        trimRight(); ensureCur(); cur += ",";
        if (inSelectCols && parenDepth === 0) { newLine(); curIndent = baseIndent + 1; }
        else cur += " ";
        continue;
      }

      if (isClause) {
        newLine();
        curIndent = baseIndent;
        let label = phrase ? phrase.text : up;
        if (!upper) {
          // 保持原大小写模式：组合短语按原 token 拼回
          if (phrase) {
            const parts = phrase.text.split(" ");
            label = toks.slice(i, i + phrase.consume + 1).map((x) => x.v).join(" ");
            void parts;
          } else label = t.v;
        }
        cur = label;
        if (phrase) i += phrase.consume;
        if (up === "SELECT") {
          inSelectCols = true;
          newLine();
          curIndent = baseIndent + 1;
          continue;
        }
        cur += " ";
        continue;
      }
      if (up === "ON") {
        newLine();
        curIndent = baseIndent + 1;
        cur = (upper ? "ON" : t.v) + " ";
        continue;
      }
      if (up === "AND" || up === "OR") {
        if (parenDepth === 0) {
          newLine();
          curIndent = baseIndent + 1;
          cur = (upper ? up : t.v) + " ";
          continue;
        }
      }
      const outV = (upper && t.t === "word" && SQL_KEYWORDS.has(t.up)) ? t.up : t.v;
      addTok(outV);
    }
    newLine();
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\n+$/, "");
  }

  // ---------------- HTML 格式化 ----------------
  const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
  const INLINE_TAGS = new Set(["a", "span", "b", "i", "u", "em", "strong", "small", "code", "label", "sub", "sup", "abbr", "cite", "q", "font"]);
  const RAW_TAGS = new Set(["script", "style", "pre", "textarea"]);

  function readHtmlTagEnd(text, start) {
    let q = null, j = start;
    for (; j < text.length; j++) {
      const c = text[j];
      if (q) { if (c === q) q = null; }
      else if (c === '"' || c === "'") q = c;
      else if (c === ">") return j + 1;
    }
    return text.length;
  }

  function tokenizeHtml(text) {
    const toks = [];
    let i = 0, n = text.length;
    while (i < n) {
      if (text[i] !== "<") {
        const j = text.indexOf("<", i);
        const end = j === -1 ? n : j;
        toks.push({ type: "text", v: text.slice(i, end) });
        i = end;
        continue;
      }
      if (text.startsWith("<!--", i)) {
        const e = text.indexOf("-->", i + 4);
        const end = e === -1 ? n : e + 3;
        toks.push({ type: "comment", v: text.slice(i, end) });
        i = end;
        continue;
      }
      if (text.startsWith("<!", i)) {
        const end = readHtmlTagEnd(text, i + 2);
        toks.push({ type: "decl", v: text.slice(i, end).trim() });
        i = end;
        continue;
      }
      const end = readHtmlTagEnd(text, i + 1);
      const rawTag = text.slice(i, end);
      const m = rawTag.match(/^<\s*(\/?)\s*([A-Za-z][\w:-]*)/);
      if (!m) {
        // 非标签的 '<' 普通字符（如 1 < 2）
        toks.push({ type: "text", v: "<" });
        i++;
        continue;
      }
      const closing = m[1] === "/";
      const tag = m[2].toLowerCase();
      const selfClosing = !closing && (/\/\s*>$/.test(rawTag) || VOID_TAGS.has(tag));
      if (!closing && !selfClosing && RAW_TAGS.has(tag)) {
        // 找到对应结束标签：script/style/pre/textarea 内部原样保留
        const reClose = new RegExp("</\\s*" + tag + "\\s*>", "i");
        reClose.lastIndex = 0;
        const rest = text.slice(end);
        const cm = reClose.exec(rest);
        const closeStart = cm ? end + cm.index : n;
        const closeEnd = cm ? closeStart + cm[0].length : n;
        const closeStr = cm ? text.slice(closeStart, closeEnd) : "";
        toks.push({ type: "rawblock", tag, openStr: rawTag.trim(), inner: text.slice(end, closeStart), closeStr, v: rawTag.trim() + text.slice(end, closeStart) + closeStr });
        i = closeEnd;
        continue;
      }
      toks.push({ type: closing ? "close" : "open", tag, selfClosing, openStr: closing ? undefined : rawTag.trim(), v: rawTag.trim() });
      i = end;
    }
    return toks;
  }

  function formatHtml(text, optId) {
    const minify = optId === "min";
    const unit = unitOf(optId);
    const toks = tokenizeHtml(text);
    // 寻找 open 对应的配对 close 下标，要求中间不含块级标签/原始块（纯行内文本子树）
    const findInlineOnlyClose = (idx) => {
      const openTok = toks[idx];
      const stack = [openTok.tag];
      for (let k = idx + 1; k < toks.length; k++) {
        const tk = toks[k];
        if (tk.type === "rawblock" || tk.type === "decl") return -1;
        if (tk.type === "open") {
          if (!tk.selfClosing) {
            if (!INLINE_TAGS.has(tk.tag)) return -1;
            stack.push(tk.tag);
          }
        } else if (tk.type === "close") {
          if (stack.length === 1 && tk.tag === openTok.tag) return k;
          if (stack[stack.length - 1] === tk.tag) stack.pop();
        }
      }
      return -1;
    };

    if (minify) {
      const out = [];
      for (const t of toks) {
        if (t.type === "rawblock") {
          if (t.tag === "pre" || t.tag === "textarea") out.push(t.v);
          else out.push(t.openStr + t.inner.trim() + t.closeStr);
        } else if (t.type === "text") {
          const collapsed = t.v.replace(/\s+/g, " ");
          if (collapsed.trim()) out.push(collapsed.trim());
        } else {
          out.push(t.v);
        }
      }
      return out.join("");
    }

    const lines = [];
    let cur = "", curIndent = 0, indent = 0;
    const ensureCur = () => { if (!cur) curIndent = indent; };
    const newLine = () => { if (cur.trim()) lines.push(unit.repeat(Math.max(0, curIndent)) + cur.trim()); cur = ""; };

    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      const prev = toks[i - 1], next = toks[i + 1];
      if (t.type === "comment" || t.type === "decl") {
        newLine();
        lines.push(unit.repeat(Math.max(0, indent)) + t.v);
        continue;
      }
      if (t.type === "rawblock") {
        newLine();
        if (t.tag === "pre" || t.tag === "textarea") {
          lines.push(unit.repeat(Math.max(0, indent)) + t.v);
        } else {
          lines.push(unit.repeat(Math.max(0, indent)) + t.openStr);
          const innerTrim = t.inner.replace(/^\s*\n/, "").replace(/\s+$/, "");
          if (innerTrim) innerTrim.split("\n").forEach((ln) => { lines.push(unit.repeat(Math.max(0, indent + 1)) + ln.replace(/^\s+/, "")); });
          lines.push(unit.repeat(Math.max(0, indent)) + (t.closeStr || ""));
        }
        continue;
      }
      // 纯行内子树（如 <p>Hello <b>world</b> end</p>、<li>项目</li>）整段原样单行输出，内部空格分毫不动
      if (t.type === "open" && !t.selfClosing) {
        const closeIdx = findInlineOnlyClose(i);
        if (closeIdx !== -1) {
          const innerRaw = toks.slice(i + 1, closeIdx).map((x) => x.v).join("");
          const oneLine = t.openStr + innerRaw + toks[closeIdx].v;
          if (INLINE_TAGS.has(t.tag) || t.tag === "br") {
            ensureCur();
            cur += oneLine;
          } else {
            newLine();
            lines.push(unit.repeat(Math.max(0, indent)) + oneLine);
          }
          i = closeIdx;
          continue;
        }
      }
      if (t.type === "text") {
        if (!t.v.trim()) {
          // 行内元素之间原有的单个空格必须保留，行内与块级边界之间的纯缩进空白忽略
          const prevInline = prev && (prev.type === "close" && (INLINE_TAGS.has(prev.tag) || prev.tag === "br") || prev.type === "text");
          const nextInline = next && (next.type === "open" && (INLINE_TAGS.has(next.tag) || next.tag === "br") || next.type === "text");
          if (prevInline && nextInline) { ensureCur(); if (cur && !cur.endsWith(" ")) cur += " "; }
          continue;
        }
        let clean = t.v.replace(/\s+/g, " ");
        ensureCur();
        const prevBoundary = prev && (prev.type === "open" || prev.type === "close" || prev.type === "rawblock" || prev.type === "decl" || prev.type === "comment") && !(prev.type === "close" && INLINE_TAGS.has(prev.tag));
        const nextBoundary = next && ((next.type === "open" && !INLINE_TAGS.has(next.tag)) || (next.type === "close" && !INLINE_TAGS.has(next.tag)) || next.type === "rawblock" || next.type === "decl" || next.type === "comment");
        if (prevBoundary && !cur) clean = clean.replace(/^ +/, "");
        if (nextBoundary) clean = clean.replace(/ +$/, "");
        cur += clean;
        if (nextBoundary) newLine();
        continue;
      }
      const tagIsInline = INLINE_TAGS.has(t.tag) || t.tag === "br";
      if (tagIsInline) {
        ensureCur();
        cur += t.v;
        if (t.type === "close" && next && next.type === "open" && !INLINE_TAGS.has(next.tag)) newLine();
        continue;
      }
      newLine();
      if (t.type === "open") {
        lines.push(unit.repeat(Math.max(0, indent)) + t.openStr);
        if (!t.selfClosing) indent++;
      } else {
        indent = Math.max(0, indent - 1);
        lines.push(unit.repeat(Math.max(0, indent)) + t.v);
      }
    }
    newLine();
    return lines.join("\n");
  }

  // ---------------- SQL 与 Python/YAML 安全行格式修正 ----------------
  function expandLeadingTabs(line, tabWidth) {
    const m = line.match(/^[ \t]*/);
    const ws = m ? m[0] : "";
    if (!ws.includes("\t")) return line;
    let col = 0, out = "";
    for (const c of ws) {
      if (c === "\t") { const add = tabWidth - (col % tabWidth); out += " ".repeat(add); col += add; }
      else { out += " "; col++; }
    }
    return out + line.slice(ws.length);
  }

  function formatPythonSafe(text, optId) {
    const rawLines = text.replace(/\r\n?/g, "\n").split("\n");
    if (optId === "trim") {
      return rawLines.map((l) => l.replace(/[ \t]+$/, "")).join("\n");
    }
    if (optId === "tab2space") {
      return rawLines.map((l) => expandLeadingTabs(l, 4).replace(/[ \t]+$/, "")).join("\n");
    }
    if (optId === "space2tab") {
      return rawLines.map((l) => {
        const m = l.match(/^( *)/);
        const sp = m ? m[1].length : 0;
        const tabs = Math.floor(sp / 4), rem = sp % 4;
        return "\t".repeat(tabs) + " ".repeat(rem) + l.slice(sp);
      }).join("\n").replace(/[ \t]+$/gm, "");
    }
    // clean：清理行尾空格，连续 3+ 空行压缩为最多 2 个空行，去掉文件开头多余空行
    const cleaned = rawLines.map((l) => l.replace(/[ \t]+$/, ""));
    const out = [];
    let blankRun = 0;
    for (const l of cleaned) {
      if (l === "") {
        blankRun++;
        if (blankRun <= 2) out.push(l);
      } else { blankRun = 0; out.push(l); }
    }
    while (out.length && out[0] === "") out.shift();
    return out.join("\n");
  }

  function formatYamlSafe(text, optId) {
    const rawLines = text.replace(/\r\n?/g, "\n").split("\n");
    if (optId === "trim") return rawLines.map((l) => l.replace(/[ \t]+$/, "")).join("\n");
    if (optId === "colon") {
      return rawLines.map((l) => {
        if (/^\s*#/.test(l)) return l.replace(/[ \t]+$/, "");
        // 跳过块标量指示符与含引号/冒号的复杂行，仅规范简单 key:value
        return l.replace(/^(\s*(?:-\s+)?[A-Za-z0-9_\u4e00-\u9fa5.-]+):[ \t]*(\S.*)$/, "$1: $2").replace(/[ \t]+$/, "");
      }).join("\n");
    }
    return rawLines.map((l) => expandLeadingTabs(l, 2).replace(/[ \t]+$/, "")).join("\n");
  }

  // 本地同步格式化（json / xml 由 app.js 路由到 Python 标准库后端）
  function formatLocal(lang, optId, text) {
    try {
      if (typeof text !== "string") return { ok: false, error: "格式化输入不是文本" };
      if (lang === "javascript" || lang === "typescript") {
        return { ok: true, result: formatBraceCode(text, optId, true), summary: (lang === "typescript" ? "TypeScript" : "JavaScript") + " 已按「" + unitLabel(optId) + "」重新排版（字符串与模板内容未改动）" };
      }
      if (lang === "clike") {
        return { ok: true, result: formatBraceCode(text, optId, false), summary: "C/C++/Java/C# 代码已按「" + unitLabel(optId) + "」重新排版（预处理指令独立保留）" };
      }
      if (lang === "css") {
        return { ok: true, result: formatCss(text, optId), summary: optId === "min" ? "CSS 已安全压缩为紧凑格式" : "CSS 已格式化（" + unitLabel(optId) + "）" };
      }
      if (lang === "sql") {
        const r = formatSql(text, optId);
        return { ok: true, result: r, summary: optId === "minu" ? "SQL 已压缩为单行并大写关键字（字符串未改动）" : "SQL 已按子句分行排版" };
      }
      if (lang === "html") {
        return { ok: true, result: formatHtml(text, optId), summary: optId === "min" ? "HTML 已压缩标签间空白（pre/textarea 保持原样）" : "HTML 已格式化（" + unitLabel(optId) + "，pre/textarea 内容未改动）" };
      }
      if (lang === "python") {
        return { ok: true, result: formatPythonSafe(text, optId), summary: "Python 安全格式处理完成（不重排缩进层级，避免改变语法逻辑）" };
      }
      if (lang === "yaml") {
        return { ok: true, result: formatYamlSafe(text, optId), summary: "YAML 安全格式处理完成" };
      }
      return { ok: false, error: "该语言由后端处理或不支持本地格式化" };
    } catch (e) {
      return { ok: false, error: "格式化失败：" + String(e && e.message || e) };
    }
  }

  function unitLabel(optId) {
    if (optId === "tab") return "Tab";
    if (optId === "i4" || optId === "i4u") return "4 空格";
    return "2 空格";
  }

  return { FORMAT_MENU, FORMAT_BY_LANG, resolveMenuLang, formatLocal };
});
