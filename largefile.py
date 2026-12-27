# -*- coding: utf-8 -*-
"""大文件引擎（mmap + 稀疏行锚点索引 + 按行边界分块流式搜索 + 增量编码转换）。

面向几百 MB ~ 4 GB 的日志/导出文本：
- 内存恒定（mmap 由操作系统按需分页）；
- 稀疏行锚点：每 4000 行记录一个精确字节偏移，千万行索引仅数百 KB；
- 分页读取：每次最多返回指定行数，超长单行截断显示防 DOM 爆炸；
- 全文搜索：按换行符边界切分 8MB 大块逐行匹配，无跨块重叠漏报、天然按行去重聚合、支持中途取消；
- 流式编码转换与流式导出全部匹配行到磁盘。
"""
from __future__ import annotations

import bisect
import codecs
import mmap
import os
import re
import tempfile
import threading
from pathlib import Path

import core

SAMPLE_LINES = 4000
CHUNK_BYTES = 8 * 1024 * 1024
MAX_LINE_CHARS = 20000
SEARCH_LINE_DISPLAY = 500
MAX_SCAN_LINE_BYTES = 1024 * 1024  # 单行流式扫描缓冲上限 1MB，超长无换行行只保留前缀匹配，防止无换行巨行撑爆内存
MAX_REGEX_LINE_BYTES = 16384  # 正则单行匹配采样上限 16KB，限制回溯爆炸规模
PAGE_MAX_TOTAL_CHARS = 4_500_000  # 单次分页返回总字符预算，防 5000 行超长行造成超大 JSON 序列化峰值


def human_size(n: int) -> str:
    n = float(n)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if n < 1024 or unit == "TB":
            return f"{n:.1f} {unit}" if unit != "B" else f"{int(n)} B"
        n /= 1024
    return f"{n:.1f} TB"


class BigFile:
    def __init__(self, path: str):
        p = core._check_path_str(path)
        if not p.exists() or not p.is_file():
            raise core.CoreError("文件不存在或不是普通文件。")
        size = p.stat().st_size
        if size > core.MAX_BIG_FILE_BYTES:
            raise core.CoreError("文件超过 4 GB 大文件模式上限。")
        if size == 0:
            raise core.CoreError("空文件请使用普通编辑模式打开。")
        self.path = str(p.resolve())
        self.name = p.name
        self.ext = p.suffix.lower()
        self.size = size
        self.session_id = None
        self._fp = open(self.path, "rb")
        self._mm = mmap.mmap(self._fp.fileno(), 0, access=mmap.ACCESS_READ)
        try:
            head = self._mm[: min(size, 65536)]
            if core.is_binary_sample(head):
                raise core.CoreError("检测到二进制或可执行文件内容（含空字节或程序头），拒绝打开。")
            self.encoding = core.detect_sample_encoding(head)
            self.bom_skip = 3 if (self.encoding == "utf-8" and head.startswith(b"\xef\xbb\xbf")) else 0
            if self.encoding in ("utf-16-le", "utf-16-be"):
                raise core.CoreError("UTF-16 编码的超大文件请先转换为 UTF-8 后再打开。")
            self._newline = "CRLF" if b"\r\n" in head[:32768] else "LF"
            self._build_anchors()
        except Exception:
            self._close_handles()
            raise
        self._cancel = threading.Event()
        self._io_lock = threading.RLock()
        self._closed = False

    def _close_handles(self):
        for obj in (getattr(self, "_mm", None), getattr(self, "_fp", None)):
            if obj is not None:
                try:
                    obj.close()
                except Exception:  # noqa: BLE001
                    pass
        self._closed = True

    def close(self):
        self._cancel.set()
        with self._io_lock:
            self._close_handles()

    def _build_anchors(self):
        """按 4MB 定长字节块统计换行数并做前缀和：一次顺序 C 级扫描，索引毫秒级完成。"""
        mm = self._mm
        size = self.size
        block_size = 4 * 1024 * 1024
        offsets = list(range(self.bom_skip, size, block_size))
        if not offsets or offsets[0] != self.bom_skip:
            offsets.insert(0, self.bom_skip)
        self._block_offsets = offsets
        prefix = [1]  # 第 i 块起始附近所属行号（1-based）
        total_nl = 0
        for i in range(len(offsets)):
            o1 = offsets[i]
            o2 = offsets[i + 1] if i + 1 < len(offsets) else size
            cnt = mm[o1:o2].count(b"\n")
            total_nl += cnt
            prefix.append(prefix[-1] + cnt)
        # prefix[i] 为第 i 块之前累计行数对应的起始参考行号
        self._block_lines = prefix
        self.total_lines = total_nl + 1

    def _line_offset(self, line_1based: int) -> int:
        line_1based = max(1, min(line_1based, self.total_lines))
        i = max(0, bisect.bisect_right(self._block_lines, line_1based) - 1)
        i = min(i, len(self._block_offsets) - 1)
        o1 = self._block_offsets[i]
        o2 = self._block_offsets[i + 1] if i + 1 < len(self._block_offsets) else self.size
        # 将块起点对齐到行首（防止块边界落在行中间）；若连续单行超过 256KB 找不到前换行，从 BOM 后精确顺序数行兜底
        prev_nl = self._mm.rfind(b"\n", max(self.bom_skip, o1 - 262144), o1)
        if prev_nl < self.bom_skip and o1 > self.bom_skip + 256:
            scan = self.bom_skip
            cur_ln = 1
            limit = min(line_1based, self.total_lines)
            while cur_ln < limit and scan < size:
                nl = self._mm.find(b"\n", scan)
                if nl == -1:
                    return self.size
                scan = nl + 1
                cur_ln += 1
            return scan
        pos = prev_nl + 1 if prev_nl >= self.bom_skip else self.bom_skip
        cur_line = self._block_lines[i]
        need = line_1based - cur_line
        if need <= 0:
            return pos
        buf = self._mm[pos:o2]
        parts = buf.split(b"\n", need)
        if len(parts) <= need:
            return o2
        advance = sum(len(p) + 1 for p in parts[:-1])
        return pos + advance

    def set_encoding(self, enc: str) -> dict:
        enc = (enc or "").strip().lower()
        allowed = {"utf-8", "gb18030", "gbk", "latin-1"}
        if enc not in allowed:
            raise core.CoreError("支持的切换编码：UTF-8、GB18030/GBK、Latin-1。")
        self.encoding = "gb18030" if enc == "gbk" else enc
        return self.info()

    def info(self) -> dict:
        return {
            "session_id": self.session_id,
            "path": self.path,
            "name": self.name,
            "ext": self.ext,
            "size": self.size,
            "size_human": human_size(self.size),
            "encoding": self.encoding,
            "newline": self._newline,
            "total_lines": self.total_lines,
            "mode": "big",
        }

    def read_page(self, start_line: int, count: int = 2000) -> dict:
        with self._io_lock:
            return self._read_page_inner(start_line, count)

    def _read_page_inner(self, start_line: int, count: int = 2000) -> dict:
        if self._closed:
            return {"start_line": 0, "end_line": 0, "total_lines": 0, "lines": []}
        start_line = max(1, int(start_line))
        count = max(1, min(int(count), 5000))
        if start_line > self.total_lines:
            return {"start_line": self.total_lines, "end_line": self.total_lines, "total_lines": self.total_lines, "lines": []}
        mm = self._mm
        size = self.size
        pos = self._line_offset(start_line)
        lines: list[str] = []
        enc = self.encoding
        # 动态按页行数收缩单行显示上限，既保持「一页恰好 count 行」的分页映射，又保证整页字符总量可控
        per_line_cap = max(2000, min(MAX_LINE_CHARS, PAGE_MAX_TOTAL_CHARS // max(1, count)))
        total_chars = 0
        for _ in range(count):
            if pos >= size or len(lines) >= count:
                break
            end = mm.find(b"\n", pos)
            if end == -1:
                end = size
            raw_line = mm[pos:end]
            byte_cap = per_line_cap * 2
            if len(raw_line) > byte_cap:
                s = raw_line[:byte_cap].decode(enc, errors="ignore")
                truncated = True
            else:
                s = raw_line.decode(enc, errors="replace")
                truncated = False
            s = s.rstrip("\r")
            if len(s) > per_line_cap:
                s = s[:per_line_cap]
                truncated = True
            if truncated:
                s += "  … 〔本行超长，已截断显示前 2 万字符〕"
            lines.append(s)
            pos = end + 1
        return {
            "start_line": start_line,
            "end_line": start_line + len(lines) - 1,
            "total_lines": self.total_lines,
            "lines": lines,
        }

    def cancel_search(self):
        self._cancel.set()

    def cancel_search(self):
        self._cancel.set()

    def _iter_lines(self):
        """恒定内存流式行迭代器（8MB 块步进 + 1MB 超长行截尾缓冲）。"""
        yield from _iter_mm_lines(self._mm, self.size, self.bom_skip)

    def search(self, query: str, use_regex: bool = False, case_sensitive: bool = True,
               max_results: int = 3000, export_fp=None) -> dict:
        with self._io_lock:
            return self._search_inner(query, use_regex, case_sensitive, max_results, export_fp)

    def _search_inner(self, query: str, use_regex: bool = False, case_sensitive: bool = True,
               max_results: int = 3000, export_fp=None) -> dict:
        if self._closed:
            return {"ok": False, "error": "文件会话已关闭。"}
        return _execute_search_stream(
            self._mm, self.size, self.bom_skip, self.encoding,
            query, use_regex, case_sensitive, max_results, export_fp, self._cancel,
        )

    def convert_encoding_to(self, target_path: str, target_encoding: str = "utf-8") -> dict:
        with self._io_lock:
            return self._convert_inner(target_path, target_encoding)

    def _convert_inner(self, target_path: str, target_encoding: str = "utf-8") -> dict:
        if self._closed:
            raise core.CoreError("文件会话已关闭。")
        target_path = str(core._check_path_str(target_path))
        out_dir = Path(target_path).resolve().parent
        out_dir.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(prefix=".mojian_conv_", dir=str(out_dir))
        dec_name = self.encoding
        decoder = codecs.getincrementaldecoder(dec_name)(errors="replace")
        try:
            with os.fdopen(fd, "wb") as out_f:
                pos = self.bom_skip
                while pos < self.size:
                    end = min(self.size, pos + CHUNK_BYTES)
                    text = decoder.decode(self._mm[pos:end], final=(end == self.size))
                    out_f.write(text.encode(target_encoding, errors="replace"))
                    pos = end
                out_f.flush()
                os.fsync(out_f.fileno())
            os.replace(tmp_name, target_path)
        except Exception:
            try:
                os.remove(tmp_name)
            except OSError:
                pass
            raise
        return {"path": str(Path(target_path).resolve()), "name": Path(target_path).name, "size": Path(target_path).stat().st_size}


def _iter_mm_lines(mm, size: int, bom_skip: int):
    """恒定内存按行流式生成器：固定 8MB 块步进，单行最多缓存 1MB 前缀；无换行巨行截尾丢弃但行号精确。"""
    pos = bom_skip
    line_no = 1
    carry = bytearray()
    dropping = False
    while pos < size:
        end = min(size, pos + CHUNK_BYTES)
        chunk = mm[pos:end]
        parts = chunk.split(b"\n")
        has_final_nl = end == size and bool(chunk) and chunk[-1:] == b"\n"
        for part in parts[:-1]:
            if dropping:
                yield line_no, bytes(carry)
                dropping = False
                carry.clear()
            else:
                yield line_no, (bytes(carry) + part if carry else part)
                carry.clear()
            line_no += 1
        tail = parts[-1]
        if tail and not has_final_nl and not dropping:
            room = MAX_SCAN_LINE_BYTES - len(carry)
            if room > 0:
                carry.extend(tail[:room])
            if len(carry) + len(tail) > MAX_SCAN_LINE_BYTES:
                dropping = True
        pos = end  # 关键：推进到下一块起点，否则 while 原地死循环
    if dropping or carry:
        yield line_no, bytes(carry)


def _execute_search_stream(mm, size, bom_skip, encoding, query, use_regex, case_sensitive, max_results, export_fp=None, cancel_event=None) -> dict:
    if not query or not isinstance(query, str):
        return {"ok": False, "error": "搜索关键词不能为空。"}
    if len(query) > 4000:
        return {"ok": False, "error": "搜索关键词过长（上限 4000 字符）。"}
    if use_regex and len(query) > 2000:
        return {"ok": False, "error": "正则表达式过长（上限 2000 字符，防回溯爆炸）。"}
    try:
        max_results = int(max_results)
    except Exception:  # noqa: BLE001
        max_results = 3000
    max_results = max(10, min(max_results, 20000))
    results: list[dict] = []
    total_found = 0
    exported = 0
    canceled = False
    pat = None
    needle = None
    try:
        if use_regex:
            flags = 0 if case_sensitive else re.I
            pat = re.compile(query, flags)
        else:
            needle = query.encode(encoding, errors="strict")
            if not case_sensitive:
                needle = needle.lower()
    except UnicodeEncodeError:
        return {"ok": False, "error": "关键词无法按当前文件编码表示，请切换文件编码后重试。"}
    except re.error as exc:
        return {"ok": False, "error": f"正则表达式语法错误：{exc}"}

    try:
        for ln, row in _iter_mm_lines(mm, size, bom_skip):
            if cancel_event is not None and cancel_event.is_set():
                canceled = True
                break
            sample_b = row[:MAX_REGEX_LINE_BYTES] if use_regex else (row[:65536] if len(row) > 65536 else row)
            if pat is not None:
                text = sample_b.decode(encoding, errors="replace").rstrip("\r")
                matched = pat.search(text) is not None
            else:
                probe = sample_b.lower() if (needle and not case_sensitive) else sample_b
                matched = needle in probe
            if not matched:
                continue
            total_found += 1
            if export_fp is not None:
                line_text = row.decode(encoding, errors="replace").rstrip("\r")
                export_fp.write(f"{ln}: ".encode("utf-8") + line_text.encode("utf-8", errors="replace")[:2097152] + b"\r\n")
                exported += 1
            elif len(results) < max_results:
                t = row.decode(encoding, errors="replace").rstrip("\r")
                if len(t) > SEARCH_LINE_DISPLAY:
                    t = t[:SEARCH_LINE_DISPLAY] + " …"
                results.append({"line": ln, "text": t})
    finally:
        if export_fp is not None:
            try:
                export_fp.flush()
            except Exception:  # noqa: BLE001
                pass

    return {
        "ok": True,
        "total_found": total_found,
        "exported": exported if export_fp is not None else None,
        "results": results if export_fp is None else [],
        "has_more": export_fp is None and total_found > len(results),
        "canceled": canceled,
    }


def run_standalone_search(req: dict) -> dict:
    """独立搜索子进程入口：自行只读 mmap 目标文件，不持有主后端会话锁，支持超时强杀与取消。"""
    path = core._check_path_str(str(req.get("path") or ""))
    if not path.is_file():
        return {"ok": False, "error": "大文件不存在或已被移动。"}
    size = path.stat().st_size
    if size == 0 or size > core.MAX_BIG_FILE_BYTES:
        return {"ok": False, "error": "大文件大小超出支持范围。"}
    enc = str(req.get("encoding") or "utf-8")
    if enc not in ("utf-8", "gb18030", "latin-1"):
        enc = "utf-8"
    export_to = req.get("export_to")
    export_fp = None
    tmp_out = None
    try:
        fp = open(path, "rb")
        mm = None
        try:
            mm = mmap.mmap(fp.fileno(), 0, access=mmap.ACCESS_READ)
            bom_skip = 3 if (enc == "utf-8" and mm[:3] == b"\xef\xbb\xbf") else 0
            if export_to:
                target = str(export_to)
                if target.lower().endswith(".txt"):
                    out_final = target
                else:
                    out_final = target + ".txt"
                tmp_out = out_final + ".partial"
                export_fp = open(tmp_out, "wb")
            else:
                out_final = None
            res = _execute_search_stream(
                mm, size, bom_skip, enc,
                req.get("query"), bool(req.get("use_regex")), bool(req.get("case_sensitive")),
                req.get("max_results", 3000), export_fp, None,
            )
            if export_fp is not None:
                export_fp.close()
                export_fp = None
                if res.get("ok"):
                    os.replace(tmp_out, out_final)
                    res["path"] = str(Path(out_final).resolve())
                else:
                    try:
                        os.remove(tmp_out)
                    except OSError:
                        pass
            return res
        finally:
            try:
                if mm is not None:
                    mm.close()
            except Exception:  # noqa: BLE001
                pass
            try:
                fp.close()
            except Exception:  # noqa: BLE001
                pass
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": f"大文件搜索异常：{exc}"}
    finally:
        if export_fp is not None:
            try:
                export_fp.close()
            except Exception:  # noqa: BLE001
                pass
        if tmp_out and os.path.exists(tmp_out):
            try:
                os.remove(tmp_out)
            except OSError:
                pass
