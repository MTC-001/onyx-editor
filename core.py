# -*- coding: utf-8 -*-
"""墨简编辑器 —— 核心文件安全与读写逻辑（纯 Python，可独立审计与单元测试）。

安全设计：
- 读取：二进制内容嗅探（排除 UTF-16 BOM 后检测 NUL 字节、拦截 MZ 可执行文件头），
  支持任意扩展名的纯文本文件打开，同时绝不按文本方式解析二进制可执行/压缩包。
- 写入：文本后缀白名单 + 可执行后缀黑名单双重防线；不向 .exe/.dll/.lnk/.hta 等写入；
  .bat/.cmd/.ps1 仅允许覆盖已存在的纯文本文件（不凭空新建脚本），便于开发者编辑自身脚本。
- 原子写入：同目录临时文件 + fsync + os.replace，防止中途异常损坏原文件。
- 编码：自动识别 UTF-8 / UTF-8 BOM / UTF-16 / GB18030，保留 CRLF/LF 换行。
"""
from __future__ import annotations

import os
import re
import tempfile
from pathlib import Path
from urllib.parse import unquote, urlparse

MAX_EDIT_BYTES = 8 * 1024 * 1024  # 普通编辑模式 8 MB 上限，超出转大文件模式
MAX_TEXT_BYTES = 32 * 1024 * 1024  # 单次写入硬上限 32 MB
MAX_BIG_FILE_BYTES = 4 * 1024 * 1024 * 1024  # 大文件 mmap 模式支持到 4 GB
MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_NAME_LEN = 512

ALLOWED_TEXT_EXTS = {
    ".md", ".markdown", ".mdown", ".mkd", ".txt", ".text", ".log",
    ".json", ".jsonc", ".json5", ".jsonl", ".ndjson",
    ".xml", ".xsl", ".xslt", ".svg", ".xaml", ".plist", ".csproj", ".pom",
    ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".config", ".env", ".properties", ".editorconfig",
    ".html", ".htm", ".css", ".scss", ".sass", ".less",
    ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts",
    ".py", ".pyw", ".pyi", ".java", ".c", ".h", ".cpp", ".cc", ".cxx", ".hpp", ".hxx",
    ".cs", ".go", ".rs", ".kt", ".kts", ".swift", ".rb", ".php", ".sql",
    ".sh", ".bash", ".zsh", ".fish", ".ps1", ".psm1", ".psd1", ".bat", ".cmd",
    ".vue", ".svelte", ".astro", ".diff", ".patch", ".dockerfile", ".make", ".cmake", ".gradle",
    ".csv", ".tsv", ".r", ".lua", ".pl", ".pm", ".dart", ".scala", ".vb", ".groovy",
    ".graphql", ".gql", ".http", ".rest", ".proto", ".lock", ".service",
}

BLOCKED_WRITE_EXTS = {
    ".exe", ".dll", ".so", ".dylib", ".msi", ".scr", ".com", ".pif", ".cpl", ".sys",
    ".lnk", ".url", ".vbs", ".vbe", ".jse", ".wsf", ".wsc", ".wsh", ".hta",
    ".jar", ".class", ".apk", ".appimage",
}
SCRIPT_EXTS = (".bat", ".cmd", ".ps1", ".psm1", ".psd1")

KNOWN_EXTENSIONLESS_NAMES = {
    "dockerfile", "makefile", "gnumakefile", "cmakelists", "license", "readme",
    ".gitignore", ".gitconfig", ".gitattributes", ".editorconfig", ".env",
}

ALLOWED_IMAGE_EXTS = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".ico": "image/x-icon",
}


class CoreError(Exception):
    """可直接展示给用户的业务异常。"""


def is_binary_sample(raw: bytes) -> bool:
    """判断是否为二进制/可执行文件。

    兼容老式分隔数据文件：只要前 8KB 能严格按 UTF-8 或 GB18030 解码、含可打印文字主体、
    NUL(0x00) 比例极低，即使含大量 0x01(SOH) / 0x1E(RS) / 0x1F(US) 等控制分隔符也视为文本。
    """
    if not raw:
        return False
    head = raw[:8192]
    if head.startswith(b"\xff\xfe") or head.startswith(b"\xfe\xff"):
        return False
    if head.startswith(b"MZ") or head.startswith(b"\x7fELF") or head.startswith(b"PK\x03\x04"):
        return True

    decoded = None
    for cut in (0, 1, 2):
        seg = head[: len(head) - cut] if cut else head
        for enc in ("utf-8", "gb18030"):
            try:
                decoded = seg.decode(enc, errors="strict")
                break
            except UnicodeDecodeError:
                continue
        if decoded is not None:
            break
    if decoded is None:
        return True

    total = max(1, len(decoded))
    nul_count = decoded.count("\x00")
    if nul_count / total > 0.002:  # 超过 0.2% NUL 基本是二进制结构体/压缩数据
        return True
    printable = sum(1 for ch in decoded if ch.isprintable() or ch in "\t\n\r")
    if printable / total < 0.35:
        return True
    # 若含 NUL，要求其余异常控制字符占比不过高（纯 NUL 分隔文本允许出现）
    return False


_DOS_DEVICE_RE = re.compile(r"^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])$", re.I)
_URL_SCHEME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*://")


def _check_path_str(path: str) -> Path:
    if not isinstance(path, str) or not path.strip():
        raise CoreError("路径为空。")
    if path != path.strip():
        raise CoreError("路径首尾包含多余空格，请检查路径。")
    if len(path) > MAX_NAME_LEN:
        raise CoreError("路径过长（超过 512 字符）。")
    if "\x00" in path or any(ord(ch) < 32 for ch in path):
        raise CoreError("路径包含非法控制字符。")
    # 拦截 UNC 网络共享（\\host\share、//host/share）与 file:// 远程主机：防止 Windows 自动发起 SMB 连接泄露 NTLM 凭据哈希
    if path.startswith(("\\\\", "//")):
        raise CoreError("安全保护：不直接访问 UNC 网络共享路径（\\\\主机\\共享），以防泄露内网凭据；如需编辑请先映射盘符或复制到本地。")
    # 拦截 URL 形式传入路径（Windows 盘符 C:\ 不是 URL scheme://）
    if _URL_SCHEME_RE.match(path):
        raise CoreError("请传入本地文件系统路径，而不是 URL 链接。")
    # 禁止 ADS 交换数据流（C 盘盘符后的第二个冒号，例如 evil.txt:hidden 或 C:\dir\a:b）及 Windows 保留字符
    colon_positions = [i for i, ch in enumerate(path) if ch == ":"]
    for pos in colon_positions:
        if not (pos == 1 and path[0].isalpha()):
            raise CoreError("路径包含非法冒号（已拦截 NTFS 隐藏流/非盘符冒号写法）。")
    if any(ch in path for ch in '<>"|?*'):
        raise CoreError("路径包含 Windows 不允许的字符（< > \" | ? *）。")
    p = Path(path).expanduser()
    # 末段文件名末尾空格/句点会被 Win32 静默剥离，导致写到意料之外的文件或绕过后缀黑名单
    name = p.name
    if name and name != name.rstrip(" ."):
        raise CoreError("文件名末尾不能包含空格或句点。")
    stem0 = name.split(".")[0] if name else ""
    if _DOS_DEVICE_RE.match(stem0):
        raise CoreError(f"「{stem0}」是 Windows 保留设备名（CON/NUL/COM/LPT 等），不能作为文件名。")
    return p


def _check_write_allowed(p: Path, is_new: bool) -> None:
    ext = p.suffix.lower()
    name = p.name.lower()
    if ext in BLOCKED_WRITE_EXTS:
        raise CoreError(f"安全保护：拒绝写入可执行或危险脚本后缀（{ext}）。")
    if ext in SCRIPT_EXTS:
        if is_new:
            raise CoreError(f"安全保护：不允许新建 {ext} 脚本文件（可另存为 .txt 或 .md）。")
        if is_binary_sample(p.read_bytes()[:8192]):
            raise CoreError("目标脚本不是纯文本，拒绝覆盖。")
        return
    if ext in ALLOWED_TEXT_EXTS or name in KNOWN_EXTENSIONLESS_NAMES:
        return
    if not is_new and p.is_file() and not is_binary_sample(p.read_bytes()[:8192]):
        return
    raise CoreError("出于安全考虑，新建文件请使用文本/代码类后缀（如 .md/.txt/.json/.py 等）。")


def detect_encoding(raw: bytes) -> str:
    if raw.startswith(b"\xef\xbb\xbf"):
        return "utf-8-sig"
    if raw.startswith(b"\xff\xfe") or raw.startswith(b"\xfe\xff"):
        return "utf-16"
    try:
        raw.decode("utf-8")
        return "utf-8"
    except UnicodeDecodeError:
        return "gb18030"


def detect_sample_encoding(raw: bytes) -> str:
    sample = raw[:65536]
    if sample.startswith(b"\xef\xbb\xbf"):
        return "utf-8"
    if sample.startswith(b"\xff\xfe"):
        return "utf-16-le"
    if sample.startswith(b"\xfe\xff"):
        return "utf-16-be"
    for back in range(0, 4):
        s = sample[: len(sample) - back] if back else sample
        try:
            s.decode("utf-8")
            return "utf-8"
        except UnicodeDecodeError as e:
            if e.reason != "unexpected end of data":
                break
    return "gb18030"


def decode_text(raw: bytes) -> tuple[str, str, str]:
    enc = detect_encoding(raw)
    text = raw.decode(enc, errors="replace").lstrip("\ufeff")
    crlf = text.count("\r\n")
    lf_total = text.count("\n")
    newline = "CRLF" if crlf > 0 and crlf >= lf_total - crlf else "LF"
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    return normalized, enc, newline


def read_text_file(path_str: str) -> dict:
    p = _check_path_str(path_str)
    if not p.exists():
        raise CoreError("文件不存在。")
    if not p.is_file():
        raise CoreError("目标不是普通文件。")
    size = p.stat().st_size
    if size > MAX_EDIT_BYTES:
        raise CoreError("文件超过普通编辑模式 8MB 上限，应使用大文件模式。")
    with open(p, "rb") as f:
        head = f.read(min(size, 65536))
    if is_binary_sample(head):
        raise CoreError("检测到该文件是二进制或可执行文件（含空字节或程序头），为保护安全拒绝按文本打开。")
    raw = p.read_bytes()
    content, enc, newline = decode_text(raw)
    return {
        "path": str(p.resolve()),
        "name": p.name,
        "ext": p.suffix.lower(),
        "content": content,
        "encoding": enc,
        "newline": newline,
        "mtime": p.stat().st_mtime,
    }


def atomic_write_bytes(p: Path, data: bytes) -> None:
    parent = p.parent
    if not parent.exists():
        parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".mojian_tmp_", dir=str(parent))
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_name, p)
    except Exception:
        try:
            if os.path.exists(tmp_name):
                os.remove(tmp_name)
        except OSError:
            pass
        raise


def _encode_content(content: str, encoding: str, newline: str) -> bytes:
    lf_text = content.replace("\r\n", "\n").replace("\r", "\n")
    text = lf_text.replace("\n", "\r\n") if newline == "CRLF" else lf_text
    if encoding == "utf-8-sig":
        return text.encode("utf-8-sig")
    if encoding == "utf-16":
        return text.encode("utf-16")
    if encoding == "gb18030":
        return text.encode("gb18030", errors="replace")
    if encoding == "gbk":
        return text.encode("gbk", errors="replace")
    if encoding == "gb2312":
        return text.encode("gb2312", errors="replace")
    return text.encode("utf-8")


def write_text_file(
    path_str: str,
    content: str,
    encoding: str = "utf-8",
    newline: str = "CRLF",
    auto_ext: bool = True,
) -> dict:
    if not isinstance(content, str):
        raise CoreError("内容格式不正确。")
    p = _check_path_str(path_str)
    if not p.suffix and auto_ext and p.name.lower() not in KNOWN_EXTENSIONLESS_NAMES:
        p = p.with_suffix(".md")
    is_new = not p.exists()
    data = _encode_content(content, encoding, newline)
    if len(data) > MAX_TEXT_BYTES:
        raise CoreError("普通编辑内容超过 32 MB 写入上限。")
    _check_write_allowed(p, is_new)
    atomic_write_bytes(p, data)
    st = p.stat()
    return {"path": str(p.resolve()), "name": p.name, "mtime": st.st_mtime, "size": len(data)}


def write_html_file(path_str: str, html_text: str) -> dict:
    p = _check_path_str(path_str)
    if not p.suffix and path_str:
        p = p.with_suffix(".html")
    if p.suffix.lower() not in {".html", ".htm"}:
        raise CoreError("仅允许导出 .html 文件。")
    data = html_text.encode("utf-8")
    if len(data) > MAX_TEXT_BYTES:
        raise CoreError("导出内容超过 32 MB 上限。")
    atomic_write_bytes(p, data)
    return {"path": str(p.resolve()), "name": p.name}


def load_local_image_data_uri(doc_path: str, src: str) -> str | None:
    if not src or not isinstance(src, str):
        return None
    if src.startswith("data:"):
        if re.match(r"^data:image/(png|jpeg|gif|webp|bmp);base64,", src, re.I):
            return src if len(src) < MAX_IMAGE_BYTES * 2 else None
        return None
    # Windows 盘符绝对路径（如 C:/foo.png 或 C:////foo.png）须先于 urlparse 判定：
    # 否则 urlparse 会把盘符字母当成 URL scheme（scheme='c'）导致本地绝对路径图片被误判拒绝。
    is_win_abs = bool(re.match(r"^[A-Za-z]:[\\/]", src))
    if is_win_abs:
        raw_rel = src
    else:
        parsed = urlparse(src)
        if parsed.scheme in ("http", "https"):
            return None
        if parsed.scheme not in ("", "file"):
            return None
        if parsed.scheme == "file" and parsed.netloc not in ("", "localhost"):
            return None
        raw_rel = unquote(parsed.path if parsed.scheme == "file" else src)
        # file:///C:/foo -> C:/foo（去掉盘符前多余的正斜杠）
        if re.match(r"^/[A-Za-z]:[\\/]", raw_rel):
            raw_rel = raw_rel[1:]
    # 拦截 UNC 与 ADS：防止 Markdown 内嵌图片触发 Windows SMB 外连泄露凭据，或读取交换数据流
    if src.startswith(("\\\\", "//")) or raw_rel.startswith(("\\\\", "//")):
        return None
    for pos, ch in enumerate(raw_rel):
        if ch == ":" and not (pos == 1 and raw_rel[0].isalpha()):
            return None
    try:
        if not doc_path:
            candidate = Path(raw_rel)
            if not candidate.is_absolute():
                return None
        else:
            base = Path(doc_path).resolve().parent
            candidate = Path(raw_rel) if Path(raw_rel).is_absolute() else (base / raw_rel)
        candidate = candidate.resolve()
        # 双重确认解析后绝非 UNC 网络路径（例如文档在映射盘上但其链接跳出到网络共享）
        if str(candidate).startswith(("\\\\", "//")):
            return None
    except Exception:  # noqa: BLE001
        return None
    ext = candidate.suffix.lower()
    if ext not in ALLOWED_IMAGE_EXTS or not candidate.is_file():
        return None
    if candidate.stat().st_size > MAX_IMAGE_BYTES:
        return None
    import base64

    b64 = base64.b64encode(candidate.read_bytes()).decode("ascii")
    return f"data:{ALLOWED_IMAGE_EXTS[ext]};base64,{b64}"


def is_safe_external_url(url: str) -> bool:
    if not isinstance(url, str) or len(url) > 4096 or url != url.strip():
        return False
    if any(ch in url for ch in ("\x00", "\r", "\n", "\t", "\\")) or any(ord(ch) < 32 for ch in url):
        return False
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc or not parsed.hostname:
        return False
    # 拒绝内嵌账号密码（防 https://可信域名@钓鱼域名 的欺骗链接）
    if parsed.username or parsed.password:
        return False
    return True


def resolve_local_md_link(doc_path: str, href: str) -> dict:
    if not doc_path:
        raise CoreError("请先保存当前文档，再跳转相对链接。")
    if not isinstance(href, str) or not href.strip() or "\x00" in href:
        raise CoreError("链接地址无效。")
    raw = href.strip()
    # Windows 盘符绝对路径（如 C:\a\b.md）不能被 urlparse 当作 scheme='c' 丢掉盘符
    if re.match(r"^[A-Za-z]:[\\/]", raw):
        target = Path(raw)
    else:
        parsed = urlparse(raw)
        if parsed.scheme and parsed.scheme != "file":
            raise CoreError("不是本地相对文件链接。")
        if parsed.netloc not in ("", "localhost"):
            raise CoreError("已拦截指向网络主机的链接（防 SMB 凭据泄露）。")
        rel = unquote(parsed.path)
        if not rel or raw.startswith(("\\\\", "//")) or rel.startswith(("\\\\", "//")):
            raise CoreError("已拦截 UNC 网络共享链接（防凭据泄露）。")
        target = Path(rel)
    candidate = target if target.is_absolute() else (Path(doc_path).resolve().parent / target)
    return read_text_file(str(_check_path_str(str(candidate))))
