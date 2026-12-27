# Onyx Editor

> Free, zero-network-egress, portable single-file text, code, Markdown and large-file editor for Windows.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/MTC-001/onyx-editor)](https://github.com/MTC-001/onyx-editor/releases)

[中文说明](README.md) · [Download Latest Release](https://github.com/MTC-001/onyx-editor/releases/latest)

Onyx packs Markdown live preview, 40+ language syntax highlighting, large-file paging, an offline developer toolbox and global screenshot annotation into a single portable Windows executable. No installation, no C: drive config clutter, and zero network requests.

## Highlights

- **Strict offline privacy**: `connect-src 'none'` CSP, SHA-256 script hash allowlist, no telemetry, no update checks, remote images blocked by default, Markdown sanitized with DOMPurify.
- **Markdown & code**: live split preview, outline, HTML export, 40+ Prism languages, projection-based code folding with zero hidden-line data loss, language-aware comment toggling and auto-indent.
- **Huge files**: files over 8 MB open in read-only memory-mapped paged mode (up to ~4 GB). Streaming regex search runs in a separate killable worker process with timeout protection.
- **Built-in toolbox**: unified multi-language formatter menu (JSON/XML/HTML/JS/TS/CSS/SQL/Python/C-like/YAML), JSON tree, CSV table, Base64/GBK/URL/Hex/hash and character-set conversion.
- **Global screenshot annotation**: default global hotkey `Ctrl+Shift+A` works from minimized or system-tray state; shapes, arrows, polylines, dashed lines, text with size/bold, mosaic, undo/redo, one-click copy to clipboard.

## Download

Download **`Onyx.exe`** from the [latest release](https://github.com/MTC-001/onyx-editor/releases/latest) and run it directly on Windows 10/11 x64.

- Preferences and recovery snapshots are stored in an `OnyxData` folder next to the executable by default (configurable in Settings).
- The executable is **not signed with a commercial code-signing certificate**. Windows SmartScreen may show a blue "Windows protected your PC" prompt; verify the SHA-256 hash published in the release notes, then click "More info → Run anyway".

## Building from Source

Requirements: Python 3.11–3.13, Node.js 20+, Windows x64.

```bash
python -m venv .venv
.venv\Scripts\python.exe -m pip install pyinstaller pillow
cd electron_app && npm install && cd ..
.venv\Scripts\python.exe scripts/build_all.py
```

This produces **`Onyx.exe`** in the repository root. See `scripts/build_all.py` for the automated backend freeze, HTML CSP bundling and NSIS portable compatibility patch.

## License

MIT License. Third-party notices are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
