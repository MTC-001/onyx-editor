# Onyx · 黑曜石编辑器

> 免费、零网络外联、单文件免安装的 Windows 文本 / 代码 / Markdown 与大文件编辑器。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20x64-lightgrey)]()
[![Release](https://img.shields.io/github/v/release/MTC-001/onyx-editor)](https://github.com/MTC-001/onyx-editor/releases)

[English README](README.en.md) · [下载最新正式版](https://github.com/MTC-001/onyx-editor/releases/latest) · [问题反馈](https://github.com/MTC-001/onyx-editor/issues)

Onyx 把「Markdown 实时预览、全语言代码高亮、超大文件秒开、免插件开发工具箱、系统级截图标注」装进一个便携单文件里。不写 C 盘配置、不发任何网络请求、不依赖浏览器插件或在线服务，双击即可使用。

## 界面预览

| Markdown 实时预览与大纲 | 深色代码高亮与层级折叠 |
| --- | --- |
| ![Markdown 实时预览](docs/screenshots/01_markdown_preview.png) | ![代码折叠](docs/screenshots/02_dark_python_fold.png) |

| 多语言格式化三级菜单 | 不可见字符分类显示 |
| --- | --- |
| ![格式化菜单](docs/screenshots/03_format_menu.png) | ![显示菜单](docs/screenshots/04_show_invisible_menu.png) |

## 下载与快速开始

1. 打开 [Releases 最新版](https://github.com/MTC-001/onyx-editor/releases/latest)，下载 **`Onyx.exe`**。
2. 放到任意文件夹或 U 盘，双击直接运行，无需安装管理员权限。
3. 首次运行默认在 `Onyx.exe` 同级生成 **`OnyxData`** 文件夹存放偏好、快捷键与恢复副本（不在 C 盘散落配置）。你也可以在「设置 → 数据保存位置」中迁移到其他目录，程序会自动迁移数据并在重启后记住新位置。

### 关于 Windows SmartScreen 提示与文件校验

本软件为个人开源项目，**未购买商业代码签名证书**。Windows 首次运行可能出现蓝色 SmartScreen「Windows 已保护你的电脑」提示，确认文件哈希无误后点击「更多信息 → 仍要运行」即可。

v1.0.0 正式包校验信息：

- 文件大小：`80,811,888` 字节（约 77.1 MiB）
- SHA-256：`dcdc4d51fcb5cf5d6f3f77b3e963603012e5122719d77c380883026d5dcbaf10`

在 Windows 中校验命令：

```bash
certutil -hashfile Onyx.exe SHA256
```

## 核心功能

### 隐私与零网络泄露
- **零网络外联**：不联网、不检查更新、无遥测统计、不监听本地端口；CSP `connect-src 'none'` 从浏览器内核层面禁掉一切网络请求，脚本采用精确 SHA-256 哈希白名单，禁止 `eval`。
- **远程图片零追踪**：Markdown 中的远程图片默认拦截，仅显示安全占位按钮，可一键复制链接自行到浏览器查看。
- **Markdown 安全**：经 DOMPurify 白名单消毒防 XSS，外链经确认才交给系统浏览器打开。
- **本地路径防护**：拦截 UNC 网络路径以防泄露内网 NTLM 凭据哈希、拦截 NTFS ADS 隐藏流与设备保留名；原子写入避免断电写坏文件；XML 解析拒绝 DTD 防 XXE 攻击。

### 编辑与代码体验
- **多标签独立编辑**：新建默认 `.txt` 纯文本，切换语法只改着色与工具方式；未保存时标签名保持 `.txt`；关闭最后一个标签即走窗口关闭流程。关闭多个未保存文件时逐个单独询问「保存 / 不保存 / 取消」。
- **Markdown 实时预览**：编辑 / 分屏 / 预览三种视图（`Ctrl+1` / `Ctrl+2` / `Ctrl+3`）、大纲目录、任务列表勾选回写、导出独立 HTML。
- **全语言高亮**：支持 40+ 编程与配置语法，按后缀识别或点「识别」分析文本内容并确认切换。
- **代码折叠零丢字**：行号旁小三角单独折叠，「折叠 ▾」支持按层级全部折叠/展开；大括号配对、头尾标签配对、Python 缩进块均可折，空块、注释块与占位符不强折；折叠状态下编辑与保存始终基于完整原文。
- **按语言注释与智能缩进**：`Ctrl+/` 按当前语法加注释（`//`、`#`、`--`、`/* */`、`<!-- -->`、`REM` 等；纯文本 TXT 与标准 JSON 自动禁用注释）；支持 Enter 自动缩进、Tab 缩进与 Shift+Tab 反缩进。
- **不可见字符多级勾选**：「显示 ▾」支持显示所有字符、空格和制表符、换行符、非打印字符、控制字符与 Unicode 换行符，附带十六进制图例。

### 大文件秒开（只读分页模式）
- 超过 8 MB 自动进入大文件只读模式，分块内存映射分页加载，最高支持约 4 GB 文件。
- 支持跳行、GBK/UTF-8/Latin-1 切换、流式转码导出；全文搜索（含正则）在独立子进程执行并配超时/取消强杀保护，正则卡死不会拖垮主界面。

### 内置免插件工具箱
- **统一「格式化 ▾」**：二级选语言（JSON、XML、HTML、JS、TS、CSS、SQL、Python、C/C++/Java/C#、YAML），三级选细节（缩进空格数、Tab、压缩单行、键名排序、语法校验、字符串转义与反转义等）。
- **JSON 树与 CSV 表格**：大 JSON 树形懒加载视图，支持路径定位与修改写回；CSV/TSV 表格视图支持筛选、增删行列。
- **编码转换**：Base64（含 GBK 中文）、URL、Unicode、HTML 实体、Hex、MD5/SHA-256，以及 GB2312/GBK/GB18030/UTF-8/BOM/UTF-16 字符集另存。
- **文本处理**：大小写、去行尾空格、去空行、行去重、排序、行反转、Tab/空格互转。

### 全局截图与效率工具
- **系统级全局截图**（默认 `Ctrl+Shift+A`）：在软件最小化、驻留托盘或在其它软件中时均可唤起；支持自定义全局组合键。
- **丰富标注**：选区移动与缩放、矩形、椭圆、圆、三角、直线、箭头、折线、画笔、文字（字号/加粗/描边自适应）、马赛克、虚线开关、线宽与颜色、撤销重做；「保存截图」一键复制到 Windows 剪贴板，也可再 `Ctrl+V` 贴回文档自动存图。
- **多窗口对照与差异对比**：标签并排对照（左右/上下、同步滚动）、跨多标签/跨文件查找替换、Myers 文档差异对比。
- **安全防丢**：30 秒本机快照防崩溃、外部程序修改冲突提醒、关闭行为可配置直接退出或最小化到系统托盘（托盘驻留后再次打开是干净空白窗口，不积累旧文件内存）。
- **自定义快捷键与界面缩放**：分类快捷键自定义与冲突检测；界面整体缩放 80%–150%，拖拽窗口自适应布局。

## 常用快捷键（均可自定义）

| 快捷键 | 功能 | 快捷键 | 功能 |
| --- | --- | --- | --- |
| `Ctrl+N` | 新建标签页 | `Ctrl+O` | 打开文件（可多选） |
| `Ctrl+S` | 保存 | `Ctrl+Shift+S` | 另存为 |
| `Ctrl+F` / `Ctrl+H` | 查找 / 替换 | `Ctrl+Shift+F` | 按当前语言格式化 |
| `Ctrl+/` | 切换当前语言注释 | `Ctrl+Alt+U` | 显示所有字符开关 |
| `Ctrl+W` | 关闭当前标签 | `Ctrl+Tab` | 循环切换标签 |
| `Ctrl+Shift+A` | 全局区域截图 | `Ctrl+1` / `2` / `3` | Markdown 编辑 / 分屏 / 预览 |
| `Ctrl+=` / `Ctrl+-` | 界面放大 / 缩小 | `Ctrl+0` | 重置界面缩放 |

## 已知限制

- 仅支持 **Windows 10 / 11 x64**；不支持 macOS 或 Linux 原生运行。
- 超过 8 MB 的文件进入只读分页模式（保护内存），可直接查看、搜索和另存转码副本，不可在分页视图里直接改原文。
- 点击「全部折叠」或行号三角改变投影行数会重置浏览器原生 `Ctrl+Z` 撤销栈；未操作折叠时正常撤销重做。
- 便携包依赖 PyInstaller 后端进程通信，首次冷启动约需数秒完成解压与初始化。

## 技术架构

- **桌面壳**：Electron 31（自带 Chromium，不依赖系统 WebView2），单实例锁；多标签关闭与托盘逻辑在主进程统一处理。
- **核心后端**：Python（PyInstaller onefile 无窗口子进程 `mojian_backend.exe`），通过 stdin/stdout 逐行 JSON-RPC 通信，严格 `ALLOWED_METHODS` 白名单。
- **前端编辑器**：原生 `textarea` + Prism 高亮叠层 + marked 预览 + DOMPurify 消毒；自研投影式代码折叠引擎与纯本地格式化引擎。

## 从源码构建

环境要求：Python 3.11–3.13、Node.js 20+、Windows x64。

推荐使用国内镜像安装依赖。以下命令均在仓库根目录执行：

```bash
# 1. 创建 Python 虚拟环境并安装构建依赖
python -m venv .venv
.venv\Scripts\python.exe -m pip install pyinstaller pillow -i https://pypi.tuna.tsinghua.edu.cn/simple

# 2. 安装 Electron 构建依赖（含国内 npmmirror Electron 下载镜像配置）
cd electron_app
npm install --registry=https://registry.npmmirror.com
cd ..

# 3. 一键构建后端、生成内联前端并打包便携 Onyx.exe
.venv\Scripts\python.exe scripts/build_all.py
```

构建产物会输出到根目录 **`Onyx.exe`**。`scripts/build_all.py` 会自动对 electron-builder 的 NSIS 便携模板做幂等兼容处理，避免便携包默认共享解压目录导致第二实例启动时互删运行目录。

## 目录结构

```text
├── app.py                  # 后端会话、偏好持久化、文件读写与数据目录管理
├── core.py                 # 编码识别、路径安全校验、本地图片与原子写入
├── toolbox.py              # JSON/XML/编码/文本处理工具箱
├── largefile.py            # 大文件 mmap 分页与流式搜索（含隔离子进程入口）
├── backend_server.py       # JSON-RPC 行协议服务与 ALLOWED_METHODS 白名单
├── build_html.py           # 内联前端资源并生成精确 SHA-256 CSP
├── web/                    # 前端源码、样式、格式化与折叠引擎、第三方 vendor
├── electron_app/           # Electron 主进程、预加载脚本与截图覆盖层
├── scripts/                # 一键构建脚本
├── backend_build/          # PyInstaller spec 配置
└── tests/                  # 单元测试与端到端自测脚本
```

## 运行测试

在构建出根目录 `Onyx.exe` 后，使用虚拟环境 Python 执行：

```bash
.venv\Scripts\python.exe tests\test_core.py
node tests\test_formatters.cjs
node tests\test_folding.cjs

# 打包版端到端测试
.venv\Scripts\python.exe tests\run_feedback_dec27.py packaged
.venv\Scripts\python.exe tests\run_close_last_tab_dec27.py
```

## 许可证与第三方声明

本项目源码以 [MIT License](LICENSE) 开源。

内置或打包的第三方开源组件：
- Electron（MIT）
- marked（MIT）
- Prism（MIT）
- DOMPurify（Apache-2.0 或 MPL-2.0 双许可）

详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
