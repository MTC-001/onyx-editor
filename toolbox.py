# -*- coding: utf-8 -*-
"""内置免插件工具箱：JSON、XML、编码转换（Python 标准库实现，精确行列报错，安全防 XXE）。"""
from __future__ import annotations

import base64
import binascii
import hashlib
import html
import json
import re
import urllib.parse
import xml.parsers.expat
from xml.dom import minidom

MAX_TOOL_INPUT = 50 * 1024 * 1024  # 50 MB


def _check_input(text: str) -> str | None:
    if not isinstance(text, str):
        return "输入格式不正确。"
    if len(text) > MAX_TOOL_INPUT:
        return "文本超过 50 MB 工具处理上限（防止内存占用过高）。"
    if len(text) * 4 > MAX_TOOL_INPUT and len(text.encode("utf-8", errors="ignore")) > MAX_TOOL_INPUT:
        return "文本超过 50 MB 工具处理上限（防止内存占用过高）。"
    return None


def _json_err(e: Exception) -> dict:
    if isinstance(e, json.JSONDecodeError):
        return {"ok": False, "error": e.msg, "line": e.lineno, "col": e.colno}
    if isinstance(e, RecursionError):
        return {"ok": False, "error": "JSON 嵌套层级过深，超出安全解析上限（请检查是否为超深层嵌套或异常括号）。"}
    return {"ok": False, "error": str(e)}


def json_action(action: str, text: str, indent=2, sort_keys: bool = False) -> dict:
    err = _check_input(text)
    if err:
        return {"ok": False, "error": err}
    try:
        if action == "format":
            obj = json.loads(text)
            ind = "\t" if indent in ("\t", "tab") else (int(indent) if indent in (2, 4, 8) or str(indent) in ("2", "4", "8") else 2)
            out = json.dumps(obj, ensure_ascii=False, indent=ind, sort_keys=bool(sort_keys))
            sk = "，键名已按字母排序" if sort_keys else ""
            unit = "Tab" if ind == "\t" else f"{ind} 空格"
            return {"ok": True, "result": out, "summary": f"JSON 格式化成功（{unit}缩进{sk}）"}
        if action == "minify":
            obj = json.loads(text)
            out = json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=bool(sort_keys))
            return {"ok": True, "result": out, "summary": "JSON 压缩成功（语法合法）"}
        if action == "escape":
            out = json.dumps(text, ensure_ascii=False)
            return {"ok": True, "result": out, "summary": "已转为 JSON 字符串字面量（含外层引号，可直接放入 JSON）"}
        if action == "unescape":
            t = text.strip()
            try:
                if t.startswith('"') and t.endswith('"'):
                    val = json.loads(t)
                else:
                    try:
                        val = json.loads('"' + t + '"')
                    except json.JSONDecodeError:
                        # 含真实换行的片段：按行解析拼接
                        val = "\n".join(json.loads('"' + ln + '"') for ln in text.split("\n"))
            except Exception as e:  # noqa: BLE001
                return _json_err(e)
            if not isinstance(val, str):
                val = json.dumps(val, ensure_ascii=False)
            return {"ok": True, "result": val, "summary": "JSON 字符串反转义还原成功"}
        if action == "validate":
            json.loads(text)
            return {"ok": True, "result": None, "summary": "JSON 语法校验通过，完全合法。"}
        return {"ok": False, "error": "未知的 JSON 操作。"}
    except (ValueError, RecursionError) as e:
        # 包含 JSONDecodeError、超大整数 ValueError 与超深嵌套 RecursionError
        return _json_err(e)


def _strip_blank_text_nodes(node) -> None:
    to_remove = []
    for child in node.childNodes:
        if child.nodeType == child.TEXT_NODE and child.nodeValue.strip() == "":
            to_remove.append(child)
        elif child.nodeType == child.ELEMENT_NODE:
            _strip_blank_text_nodes(child)
    for n in to_remove:
        node.removeChild(n)


def _reject_dtd(xml_text: str) -> str | None:
    upper = xml_text.upper()
    if "<!DOCTYPE" in upper or "<!ENTITY" in upper:
        return "安全策略拦截：XML 含有 DTD 或 ENTITY 实体声明。为防止 XXE 外部实体读取本地文件与实体膨胀攻击，内置解析器拒绝处理此类文档（可继续作为纯文本编辑）。"
    return None


def xml_action(action: str, text: str, indent: str = "  ") -> dict:
    err = _check_input(text)
    if err:
        return {"ok": False, "error": err}
    if action == "escape":
        return {"ok": True, "result": html.escape(text, quote=True), "summary": "XML/HTML 特殊字符转义完成（& < > \" '）"}
    if action == "unescape":
        return {"ok": True, "result": html.unescape(text), "summary": "XML/HTML 实体反转义完成"}

    dtd_err = _reject_dtd(text)
    if dtd_err:
        return {"ok": False, "error": dtd_err}

    try:
        doc = minidom.parseString(text.encode("utf-8"))
    except xml.parsers.expat.ExpatError as e:
        return {"ok": False, "error": e.message if hasattr(e, "message") else str(e), "line": e.lineno, "col": e.offset}
    except RecursionError:
        return {"ok": False, "error": "XML 标签嵌套层级过深，超出安全解析上限。"}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e)}

    try:
        _strip_blank_text_nodes(doc)
        if action == "validate":
            return {"ok": True, "result": None, "summary": "XML 语法校验通过（格式良好）。"}
        if action == "format":
            ind = indent if indent in ("  ", "    ", "\t") else "  "
            out = doc.toprettyxml(indent=ind, newl="\n", encoding=None)
            lines = [ln for ln in out.split("\n") if ln.strip()]
            cleaned = "\n".join(lines)
            unit = "Tab" if ind == "\t" else ("4 空格" if ind == "    " else "2 空格")
            if not cleaned.startswith("<?xml"):
                cleaned = '<?xml version="1.0" encoding="UTF-8"?>\n' + cleaned
            return {"ok": True, "result": cleaned, "summary": f"XML 格式化成功（{unit}缩进，已防 XXE）"}
        if action == "minify":
            # minidom 无 pretty 输出紧凑方式：遍历拼接保留文本内容
            out = doc.toxml()
            if not out.startswith("<?xml"):
                out = '<?xml version="1.0" encoding="UTF-8"?>' + out
            # 去掉标签之间的纯空白（文本节点内空白已在 _strip_blank_text_nodes 仅清纯空白节点）
            out = re.sub(r">\s+<", "><", out)
            return {"ok": True, "result": out, "summary": "XML 压缩成功"}
        return {"ok": False, "error": "未知的 XML 操作。"}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e)}


def _unicode_escape(text: str) -> str:
    out = []
    for ch in text:
        code = ord(ch)
        if ch in ("\n", "\r", "\t"):
            out.append({"\n": "\\n", "\r": "\\r", "\t": "\\t"}[ch])
        elif 32 <= code < 127:
            out.append(ch)
        elif code <= 0xFFFF:
            out.append(f"\\u{code:04x}")
        else:
            code -= 0x10000
            hi = 0xD800 + (code >> 10)
            lo = 0xDC00 + (code & 0x3FF)
            out.append(f"\\u{hi:04x}\\u{lo:04x}")
    return "".join(out)


_UNICODE_SEQ_RE = re.compile(r"(?:\\u[0-9a-fA-F]{4})+")


def _unicode_unescape(text: str) -> str:
    def repl(m):
        seq = m.group(0)
        hexs = seq.replace("\\u", "")
        raw = bytes.fromhex(hexs)
        return raw.decode("utf-16-be", errors="replace")

    s = _UNICODE_SEQ_RE.sub(repl, text)
    # 单独处理常见 \n \r \t（只处理文本中出现的反斜杠转义）
    s = s.replace("\\n", "\n").replace("\\r", "\r").replace("\\t", "\t")
    return s


def text_action(action: str, text: str) -> dict:
    err = _check_input(text)
    if err:
        return {"ok": False, "error": err}
    try:
        if action == "base64_encode":
            out = base64.b64encode(text.encode("utf-8")).decode("ascii")
            return {"ok": True, "result": out, "summary": "Base64 编码完成（UTF-8）"}
        if action == "base64_decode":
            clean = re.sub(r"\s+", "", text)
            pad = (-len(clean)) % 4
            clean += "=" * pad
            raw = base64.b64decode(clean, validate=True)
            return {"ok": True, "result": raw.decode("utf-8", errors="replace"), "summary": "Base64 解码完成（UTF-8，非 UTF-8 字节已用替代符显示）"}
        if action == "base64_encode_gbk":
            return {"ok": True, "result": base64.b64encode(text.encode("gb18030", errors="replace")).decode("ascii"), "summary": "Base64 编码完成（GBK/GB18030 字节）"}
        if action == "base64_decode_gbk":
            clean = re.sub(r"\s+", "", text)
            clean += "=" * ((-len(clean)) % 4)
            raw = base64.b64decode(clean, validate=True)
            return {"ok": True, "result": raw.decode("gb18030", errors="replace"), "summary": "Base64 解码完成（按 GBK/GB18030 中文解码）"}
        if action == "url_encode":
            return {"ok": True, "result": urllib.parse.quote(text, safe=""), "summary": "URL 编码完成（UTF-8 全编码，空格为 %20）"}
        if action == "url_encode_plus":
            return {"ok": True, "result": urllib.parse.quote_plus(text, safe=""), "summary": "URL 表单编码完成（空格转为 +）"}
        if action == "url_decode":
            return {"ok": True, "result": urllib.parse.unquote(text), "summary": "URL 解码完成（还原 %XX，保留 + 号不变）"}
        if action == "url_decode_plus":
            return {"ok": True, "result": urllib.parse.unquote_plus(text), "summary": "URL 表单解码完成（%XX 及 + 均还原）"}
        if action == "hex_encode":
            hx = text.encode("utf-8").hex()
            spaced = " ".join(hx[i:i + 2] for i in range(0, len(hx), 2))
            return {"ok": True, "result": spaced, "summary": "十六进制 Hex 编码完成（UTF-8 字节，空格分隔）"}
        if action == "hex_decode":
            clean = re.sub(r"0[xX]|[\s,;]+", "", text).strip()
            if not clean:
                return {"ok": False, "error": "未输入有效的十六进制字符。"}
            if len(clean) % 2 != 0 or not re.fullmatch(r"[0-9a-fA-F]+", clean):
                return {"ok": False, "error": "Hex 格式不正确：必须由偶数个十六进制字符（0-9、A-F）组成。"}
            raw = bytes.fromhex(clean)
            try:
                decoded = raw.decode("utf-8")
                enc_note = "UTF-8"
            except UnicodeDecodeError:
                decoded = raw.decode("gb18030", errors="replace")
                enc_note = "GBK/GB18030（检测到非 UTF-8 字节自动按国标解码）"
            return {"ok": True, "result": decoded, "summary": f"Hex 解码完成（{enc_note}）"}
        if action == "md5_hash":
            return {"ok": True, "result": hashlib.md5(text.encode("utf-8")).hexdigest(), "summary": "MD5 计算完成（32 位小写十六进制）"}
        if action == "sha256_hash":
            return {"ok": True, "result": hashlib.sha256(text.encode("utf-8")).hexdigest(), "summary": "SHA-256 计算完成（64 位小写十六进制）"}
        if action == "unicode_escape":
            return {"ok": True, "result": _unicode_escape(text), "summary": "Unicode \\uXXXX 转义完成"}
        if action == "unicode_unescape":
            return {"ok": True, "result": _unicode_unescape(text), "summary": "Unicode \\uXXXX 解码完成"}
        if action == "html_escape":
            return {"ok": True, "result": html.escape(text, quote=True), "summary": "HTML 实体转义完成"}
        if action == "html_unescape":
            return {"ok": True, "result": html.unescape(text), "summary": "HTML 实体解码完成"}
        return {"ok": False, "error": "未知的转换操作。"}
    except (binascii.Error, ValueError) as e:
        return {"ok": False, "error": f"解码失败，输入格式不合法：{e}"}
