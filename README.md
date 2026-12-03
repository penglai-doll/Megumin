# MEGUMIN (惠惠) — All-in-One Rust APK Analysis Workbench

[![Release](https://img.shields.io/badge/release-v0.1.3-crimson)](https://github.com/penglai-doll/Megumin/releases/tag/v0.1.3)
[![Rust](https://img.shields.io/badge/Rust-2024%20Edition-orange)](#从源码构建)
[![Tauri v2](https://img.shields.io/badge/Desktop-Tauri%20v2-24C8DB)](#下载与安装)
[![MCP](https://img.shields.io/badge/MCP-82%20Unified%20Tools-9d6bff)](#ai-助手与-mcp-协议)
[![License: MIT](https://img.shields.io/badge/License-MIT-green)](LICENSE)

> **MEGUMIN** 是一个面向 Android 移动安全研究与逆向工程的纯 **Rust** 全栈 APK 静态 + 动态 + AI 插件化分析工作台。  
> 零外部工具目录依赖 · Multi-DEX 反编译 · 高速大型 ELF (`.so`) 汇编与 Rizin 伪 C 还原 · H.264/MJPEG 实时投屏 · 本机 HTTP/HTTPS 抓包与诊断 · 全局原生右键菜单 · 82 个统一 MCP 工具。

---

## 核心特性

### 1. 纯 Rust 静态分析内核（免配 JADX / Apktool）
- **APK 归档与基础档案**：内置纯 Rust ZIP / 二进制 AXML / ARSC 解析，支持 v1/v2/v3 签名识别与 X.509 证书指纹提取、权限分级矩阵、四大组件暴露面分析与静态外联 IOC（IP / URL / 域名 / 敏感凭据）提取与导出（CSV / JSON）。
- **Multi-DEX 反编译与 IDE 级代码浏览**：支持 Java 伪代码、Smali 字节码、Dalvik 控制流图（CFG）、全局正则/作用域搜索（`Ctrl+Shift+F`）、符号重命名、行批注与书签持久化。
- **交叉引用与调用层次树**：全新的分栏式 `XRefs & Call Hierarchy` 面板，支持全部引用分组卡片、上下游调用者/被调用者缩进树、递归标记与点击直达源码行。
- **超高速大型 ELF (`.so`) 分析与单函数 Rizin 伪 C**：
  - 使用纯 Rust `goblin` + `yaxpeax` 实现毫秒级符号枚举与 ARM64 / ARM / x86 / x86-64 反汇编（实测 **27.47 MB** AArch64 `.so` 函数列表约 **9 ms**，单函数反汇编约 **24 ms**）。
  - 集成 **Rizin + `rz-ghidra`** 单函数定向伪 C 还原（跳过全库扫描并带内存/磁盘缓存，27 MB `.so` 单函数首次约 **640 ms**，缓存命中约 **28 ms**）。

### 2. 动态分析工作台与模拟器投屏
- **低延迟投屏与直连键鼠控制**：支持 `H.264`（WebCodecs 硬解）/ `MJPEG` / `PNG` 三引擎自适应切换，按设备物理分辨率精确换算触控坐标；点击投屏画面即可直接使用电脑键盘打字、退格、回车、方向键与 `Ctrl+V` 粘贴。
- **模拟器性能调优**：在 **系统设置 → 模拟器与运行环境** 内置 CPU 核心数、内存容量、GPU 渲染模式（`auto` / `angle_indirect` / `host` / `swiftshader_indirect`）、投屏分辨率上限与码率配置，启动 AVD 时自动生效。
- **一键零配置动态分析沙箱**：内置专属 `Megumin-Lab` 沙箱自动探测与一键配齐（自动启用 ADB Root、通过内存 `tmpfs` 自动安装系统级 CA 证书、自动部署并启动 `frida-server` 与 `27042` 端口转发、自动保存 `Megumin-Ready` 快速启动快照），零基础也可开箱即用。
- **本机 HTTP/HTTPS/WebSocket 与 SNI 透明隧道抓包**：内嵌回环代理与 QEMU `-http-proxy` SNI-aware HTTPS MITM 隧道，不仅自动配置 `adb reverse` 与设备系统代理，还可直接解密原生库 / Flutter / Rust 等绕过系统代理的应用 HTTPS/WSS 流量；支持域名树聚类、JSON/Hex/Protobuf 报文检查、cURL 复制、只读重放与 HAR 导出。
- **Frida 实时脚本执行与系统监控**：支持在工作台直接编辑并注入运行 Frida JavaScript（Attach / Spawn 双模式），实时回传 `send()` 与 `console.log()` 到事件流；集成交互式 ADB Shell 终端（`xterm.js`）、结构化 Logcat（堆栈点击跳源码）、沙箱存储/SharedPreferences/SQLite（支持 Root 自动回退读取非调试包与主机侧 `rusqlite` 只读查询）、内存模块映射及 Magisk/LSPosed 框架管理。

### 3. 插件化架构与双向 AI / MCP 生态
- **Grimoire 三层插件体系**：统一 `ToolDescriptor` 一次注册即可同时暴露给 **GUI / 内置 AI / MCP Server / CLI**，支持内置 Rust 插件、WASM 沙箱插件（`wasmtime`）与热重载声明式 Rule/Skill/Probe 包。
- **82 个内建统一工具**：原生支持 **MCP stdio**（`megumin mcp --stdio`）与 **Streamable HTTP**（`http://127.0.0.1:7331/mcp`），一键接入 Claude Code、Codex、Cursor 等外部 Agent；内置 AI 助手兼容 DeepSeek / OpenAI / Anthropic / Ollama 本地模型（无 API Key 时自动启用本地确定性规则研判）。
- **精致可定制桌面体验**：Tauri v2 无边框一体化窗口、全局原生上下文右键菜单、Dockview 多窗口自由停靠、四套主题（曜石红魔 / 极夜深蓝 / 羊皮纸浅色 / 高对比度）与常规/中二双语文案随时切换，100% 本地运行、零后台遥测上报。

---

## 下载与安装

前往 [**GitHub Releases (v0.1.3)**](https://github.com/penglai-doll/Megumin/releases/tag/v0.1.3) 下载 Windows x64 安装包或便携版（内置 Rizin + `rz-ghidra` 引擎与独立 CLI）：

- `Megumin_0.1.3_x64-lite-setup.exe` — Windows NSIS 安装程序（推荐）
- `Megumin_0.1.3_x64-lite-setup.msi` — Windows MSI 安装包
- `Megumin_0.1.3_x64-lite-portable.7z` — 免安装便携版（解压后运行 `Megumin.exe`）
- `SHA256SUMS.txt` — 发布包 SHA-256 校验清单

> **提示**：Lite 版直接复用本机已安装的 Android Studio 模拟器或 USB 调试设备。如需制作完全离线的 Android 沙箱便携目录，可使用仓库内置的 [`scripts/prepare-sandbox.py`](scripts/prepare-sandbox.py) 从官方源校验组装，再通过 `scripts/build-windows-exe.ps1 -Profile full -SandboxDir <目录>` 打包。

---

## 从源码构建

### 环境要求
- Rust `1.93+`（Edition 2024）
- Node.js `20+` / `npm`
- Windows 桌面打包需 WebView2 Runtime（Windows 10/11 通常已预装）及 `7z`（便携归档用）

### 本地开发运行

```bash
# 1. 构建前端静态资源
cd frontend
npm ci
npm run build
cd ..

# 2. 启动内置前端的本地分析服务（默认监听 http://127.0.0.1:7331）
cargo run --locked -p megumin-cli -- serve

# 3. CLI 单样本全量分析 / MCP Server
cargo run --locked -p megumin-cli -- explosion sample.apk --json
cargo run --locked -p megumin-cli -- mcp --stdio --apk sample.apk

# 4. 运行全量 Rust 单元与协议集成测试（72 项）
cargo test --locked --workspace
```

### 构建 Windows 桌面端（Tauri v2）

```powershell
.\scripts\build-windows-exe.ps1 -DistributionProfile lite
```

---

## 项目结构

```text
Megumin/
├── crates/
│   ├── megumin-plugin-api/    # 共享协议、设置模型与插件 SDK Trait
│   ├── megumin-core/          # 内核、工具路由、Hook 总线与 Explosion DAG
│   ├── megumin-apk/           # APK 归档、AXML/ARSC、签名与基础档案
│   ├── megumin-dex/           # Multi-DEX 解析、伪 Java、Smali、XRefs 与 CFG
│   ├── megumin-elf/           # ELF 符号/防护检查、yaxpeax 反汇编与 Rizin 伪 C
│   ├── megumin-rules/         # 静态安全审计规则引擎
│   ├── megumin-dynamic/       # ADB 协议、H.264/MJPEG 投屏、Logcat、SQLite 与框架诊断
│   ├── megumin-traffic/       # 内嵌 HTTP/HTTPS/WS 抓包代理与 CA 管理
│   ├── megumin-emulator/      # 本地 AVD 管理、硬件调优与沙箱环境准备
│   ├── megumin-ai/            # 内置 AI 助手与多轮工具调用 Harness
│   ├── megumin-mcp/           # MCP stdio / Streamable HTTP 服务端
│   ├── megumin-wasm-host/     # 外部 WASM / 声明式插件加载器
│   ├── megumin-server/        # Axum REST / WebSocket / 静态资源服务
│   └── megumin-cli/           # 命令行入口（serve / explosion / mcp / tool）
├── frontend/                  # React 19 + TypeScript + Vite + Dockview 前端
├── src-tauri/                 # Tauri v2 桌面壳
├── shared/                    # 前后端共享工具目录协议与默认配置
├── examples/plugins/          # 官方 Rust / WASM / 声明式插件开发样例
├── docs/                      # 架构设计、API 契约与插件开发指南
└── scripts/                   # Windows 打包、离线沙箱组装与验收脚本
```

更多技术文档请参阅：[系统架构](docs/ARCHITECTURE.md) · [API 与 MCP 协议](docs/API_CONTRACT.md) · [插件开发指南](docs/PLUGIN_DEV_GUIDE.md)

---

## 安全与合规声明

本项目仅面向自有应用研发调试、移动安全教学、CTF 竞赛以及已获得明确书面授权的安全评估与合规研究。严禁将本工具用于未授权的入侵、破解或任何违反当地法律法规的活动；使用者需对自身操作及目标授权范围承担全部法律责任。

## License

Released under the [MIT License](LICENSE).
