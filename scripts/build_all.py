# -*- coding: utf-8 -*-
"""一键构建 Onyx 便携正式包。

步骤：
1. PyInstaller 按 backend_build/mojian_backend.spec 冻结后端为 backend_dist/mojian_backend.exe；
2. 运行 build_html.py 内联前端脚本与样式并计算精确 CSP 哈希，同步到 electron_app/index.html；
3. 幂等修补 electron-builder NSIS 便携解压目录模板，避免双开实例互删共享目录；
4. 运行 electron-builder 打包 portable 版本，并复制为仓库根目录 Onyx.exe。

运行方式（仓库根目录）：
    .venv/Scripts/python.exe scripts/build_all.py
"""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
EA = ROOT / "electron_app"


def run(cmd, cwd=None):
    print("[build] " + " ".join(str(c) for c in cmd), flush=True)
    env = dict(os.environ)
    for k in ("PYTHONPATH", "PYTHONHOME", "ELECTRON_RUN_AS_NODE"):
        env.pop(k, None)
    subprocess.run([str(c) for c in cmd], cwd=str(cwd or ROOT), env=env, check=True)


def apply_nsis_portable_patch():
    """让 electron-builder portable 不注入固定共享 UNPACK_DIR_NAME，改用每进程独立 $PLUGINSDIR\\app。"""
    nsis_file = EA / "node_modules" / "app-builder-lib" / "out" / "targets" / "nsis" / "NsisTarget.js"
    if not nsis_file.exists():
        raise SystemExit(f"未找到 electron-builder NsisTarget.js（请先执行 npm install）：{nsis_file}")
    s = nsis_file.read_text(encoding="utf-8")
    target = 'if (typeof unpackDirName === "string" || !unpackDirName)'
    patched = 'if (typeof unpackDirName === "string" && unpackDirName)'
    if patched in s:
        print("[build] NSIS 便携目录补丁已存在，跳过")
        return
    if target not in s:
        raise SystemExit("NsisTarget.js 版本不匹配：未找到预期的 UNPACK_DIR_NAME 条件，请人工确认 electron-builder 版本。")
    nsis_file.write_text(s.replace(target, patched), encoding="utf-8")
    print("[build] 已应用 NSIS 每进程独立解压目录补丁")


def main():
    venv_py = ROOT / ".venv" / "Scripts" / "python.exe"
    py = str(venv_py) if venv_py.exists() else sys.executable
    if Path(py).resolve() != Path(sys.executable).resolve():
        # 使用指定虚拟环境解释器重新调用自身，保证依赖一致
        run([py, ROOT / "scripts" / "build_all.py"])
        return

    run([py, "-m", "PyInstaller", "--noconfirm", "--distpath", "backend_dist",
         "--workpath", "backend_build/work", "backend_build/mojian_backend.spec"])

    run([py, "build_html.py"])
    shutil.copy2(ROOT / "web" / "index.html", EA / "index.html")

    apply_nsis_portable_patch()

    builder_cmd = EA / "node_modules" / ".bin" / ("electron-builder.cmd" if os.name == "nt" else "electron-builder")
    out_dir = EA / "release_build"
    run([builder_cmd, "--win", "portable", f"--config.directories.output={out_dir.name}"], cwd=EA)

    built = out_dir / "Onyx.exe"
    if not built.exists():
        raise SystemExit(f"electron-builder 未产出预期文件：{built}")
    final_exe = ROOT / "Onyx.exe"
    shutil.copy2(built, final_exe)
    digest = hashlib.sha256(final_exe.read_bytes()).hexdigest()
    print(f"\n[build] 构建完成：{final_exe}")
    print(f"[build] 大小：{final_exe.stat().st_size} 字节")
    print(f"[build] SHA-256：{digest}")


if __name__ == "__main__":
    main()
