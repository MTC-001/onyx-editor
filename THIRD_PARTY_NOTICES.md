# Third-Party Notices / 第三方开源组件声明

Onyx 使用了以下优秀的开源组件，特此致谢。各组件均遵循其原始开源许可证。

## 运行时打包组件

1. **Electron**（https://github.com/electron/electron）
   - License: MIT License
   - Copyright (c) Electron contributors, GitHub Inc.
   - Electron 发行包同时附带 Chromium 及其依赖的许可证文本，见其运行目录中的 `LICENSE` 与 `LICENSES.chromium.html`。

## 内联进前端页面的第三方脚本

以下文件位于 `web/vendor/`，由 `build_html.py` 内联进 `index.html` 并计算精确 SHA-256 CSP 哈希：

2. **marked v4.3.0**（https://github.com/markedjs/marked）
   - 文件：`web/vendor/marked.min.js`
   - License: MIT License
   - Copyright (c) 2011-2023, Christopher Jeffrey

3. **Prism**（https://prismjs.com/）
   - 文件：`web/vendor/prism-bundle.js`（本地离线语法高亮打包）
   - License: MIT License
   - Copyright (c) 2012 Lea Verou and Prism contributors

4. **DOMPurify 3.1.6**（https://github.com/cure53/DOMPurify）
   - 文件：`web/vendor/purify.min.js`
   - License: Apache License 2.0 OR Mozilla Public License 2.0（双许可证）
   - Copyright (c) Cure53 and other contributors

## 后端构建工具与标准库

5. **Python 标准库**（PSF License）— 后端核心功能仅使用 Python 标准库，无第三方运行时 Python 依赖。
6. **PyInstaller**（GPLv2 with special exception for frozen executables）— 仅作为构建打包工具使用，生成的独立可执行文件可自由分发，不受 GPL 限制。
7. **electron-builder**（MIT License）— 仅作为构建打包工具使用。
