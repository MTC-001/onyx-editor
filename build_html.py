# -*- coding: utf-8 -*-
"""把样式、marked、DOMPurify、Prism、格式化/折叠模块与应用脚本内联进单个 index.html，生成精确 SHA-256 白名单 CSP（供 Electron 加载）。

为什么内联 + 哈希白名单，而不是 'unsafe-inline' 或外链 'self'？
- file:// 协议下 'self' 的 origin 匹配在部分内嵌浏览器版本不稳定；
- 'unsafe-inline' 允许任何被注入的内联脚本执行；
- 哈希白名单只放行本包内这 3 个确切脚本块，其它任何注入脚本一律拒绝执行。
"""
from __future__ import annotations

import base64
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"


def build(test_script: str | None = None, out_name: str = "index.html") -> None:
    shell = (WEB / "shell.html").read_text("utf-8")
    css = (WEB / "style.css").read_text("utf-8")
    marked_js = (WEB / "vendor" / "marked.min.js").read_text("utf-8")
    purify_js = (WEB / "vendor" / "purify.min.js").read_text("utf-8")
    prism_js = (WEB / "vendor" / "prism-bundle.js").read_text("utf-8")
    fmt_js = (WEB / "formatters.js").read_text("utf-8")
    fold_js = (WEB / "folding.js").read_text("utf-8")
    app_js = "window.__EXPORT_CSS__ = " + json.dumps(css) + ";\n" + (WEB / "app.js").read_text("utf-8")

    scripts = [marked_js, purify_js, prism_js, fmt_js, fold_js, app_js]
    if test_script:
        scripts.append(test_script)
    for idx, s in enumerate(scripts):
        if "</script" in s.lower():
            raise RuntimeError(f"脚本块 {idx} 含字面 </script，需处理后再内联")

    hashes = []
    for s in scripts:
        digest = hashlib.sha256(s.encode("utf-8")).digest()
        hashes.append("'sha256-" + base64.b64encode(digest).decode("ascii") + "'")

    csp = (
        "default-src 'none'; "
        f"script-src {' '.join(hashes)}; "
        "style-src 'unsafe-inline'; "
        "img-src data: blob:; "
        "font-src data:; "
        "worker-src blob:; "
        "connect-src 'none'; "
        "form-action 'none'; "
        "object-src 'none'; "
        "base-uri 'none'"
    )

    tags = "\n".join(f"<script>{s}</script>" for s in scripts)
    out = shell.replace("__CSP__", csp).replace("__STYLE__", css).replace("<!--SCRIPTS-->", tags)
    (WEB / out_name).write_text(out, encoding="utf-8")
    print(f"{out_name} 生成成功，大小 KB：", round(len(out.encode('utf-8')) / 1024, 1))


def main() -> None:
    build()


if __name__ == "__main__":
    main()
