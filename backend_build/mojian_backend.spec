# -*- mode: python ; coding: utf-8 -*-
from pathlib import Path

ROOT_DIR = str(Path(SPECPATH).resolve().parent)

a = Analysis(
    [str(Path(ROOT_DIR) / 'backend_server.py')],
    pathex=[ROOT_DIR],
    binaries=[],
    datas=[],
    hiddenimports=[],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=['webview', 'pywebview', 'pythonnet', 'clr', 'clr_loader', 'tkinter', 'PyQt5', 'PySide2', 'PySide6', 'cefpython3'],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='mojian_backend',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
