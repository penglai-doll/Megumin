# MEGUMIN (惠惠) — All-in-One Rust APK Analysis Workbench

[![Release](https://img.shields.io/badge/release-v0.1.7-crimson)](https://github.com/penglai-doll/Megumin/releases/tag/v0.1.7)
[![Rust](https://img.shields.io/badge/Rust-2024%20Edition-orange)](#从源码构建)
[![Tauri v2](https://img.shields.io/badge/Desktop-Tauri%20v2-24C8DB)](#下载与安装)
[![MCP](https://img.shields.io/badge/MCP-Tool%20Registry-9d6bff)](#核心特性)
[![License: MIT](https://img.shields.io/badge/License-MIT-green)](LICENSE)

惠惠是一个基于 Rust、Tauri 和 React 的 APK 分析工作台。可以离线阅读 APK 和标准 DEX、浏览代码与数据库，也可以在专属 Android 沙箱里调试自己的应用。

**[下载 Windows x64 便携版 · v0.1.7 · 41.83 MiB](https://github.com/penglai-doll/Megumin/releases/download/v0.1.7/Megumin-0.1.7-windows-x64-portable.zip)** · [发布说明](https://github.com/penglai-doll/Megumin/releases/tag/v0.1.7) · [SHA-256 校验文件](https://github.com/penglai-doll/Megumin/releases/download/v0.1.7/SHA256SUMS.txt)

> [!IMPORTANT]
> **Frida、Magisk、LSPosed 均未随包提供，如需使用，必须在自有且已获授权的兼容环境中手动配置。** `PrepareSandbox.exe` 仅准备普通 Android 11 沙箱，不会安装或启用这三个组件。离线阅读和随包 TouchLab 示例均无需它们。

## 下载与安装

| 想做什么 | 从哪里开始 |
| --- | --- |
| 查看 APK、DEX、SQLite，试用请求示例 | 完成[解压与启动](#解压与启动)，再按[离线体验](#离线体验)操作，无需模拟器 |
| 看投屏、试触控、读取自建示例的应用数据 | 在上一步基础上[准备专属沙箱](#准备专属沙箱)，再[运行 TouchLab](#运行-touchlab) |
| 了解三个可选组件的状态 | 查看[高级组件与手动配置](#高级组件与手动配置) |
| 修改代码、开发插件 | 跳到[从源码构建](#从源码构建) |

### 解压与启动

1. 在 [v0.1.7 的 Assets](https://github.com/penglai-doll/Megumin/releases/tag/v0.1.7) 中下载 `Megumin-0.1.7-windows-x64-portable.zip`。请选择 Windows x64 便携包，GitHub 自动生成的 `Source code` 只含源码。使用便携包无需自行安装 Rust、Node.js 或 Android Studio。
2. **校验下载文件。** 本版 Windows 程序未签名。在 ZIP 所在文件夹打开 PowerShell，执行以下命令。将输出的 64 个十六进制字符与发布页的 [SHA256SUMS.txt](https://github.com/penglai-doll/Megumin/releases/download/v0.1.7/SHA256SUMS.txt) 对照，大小写不影响结果。若不一致，请停止运行并重新下载。

   ```powershell
   (Get-FileHash -LiteralPath '.\Megumin-0.1.7-windows-x64-portable.zip' -Algorithm SHA256).Hash
   ```

3. 右键 ZIP，选择「全部解压」，将整个文件夹放到可写的新目录。保留 `engines`、`setup`、`WebView2Loader.dll` 和示例文件。不要直接在压缩包里运行，也不要只复制 EXE。
4. 双击 **`Megumin.exe`**，首次向导可点「直接进入工作台」。看到「分析总览」和「选择 APK 或 DEX 文件」后，就能开始离线体验。

**运行依赖**按用途准备，已有对应运行库可直接使用。

| 用途 | 需要的环境 |
| --- | --- |
| 显示桌面界面 | Windows x64 和 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/)，缺少时可选 Evergreen 安装程序 |
| 运行随附的 Rizin 原生分析引擎 | [Microsoft Visual C++ x64 运行库](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist?view=msvc-170) |
| 运行可选的 `PrepareSandbox.exe` | [.NET Framework 4.8 Runtime](https://dotnet.microsoft.com/en-us/download/dotnet-framework/net48) |

### 离线体验

要阅读代码或导入数据库，在「分析总览」点 **「选择 APK 或 DEX 文件」→「打开离线示例」**。已有工作区时，也可以点顶部「＋」打开同一对话框。看到 `TouchLab.apk` 标签后，示例已载入，此时尚未安装到设备。

- **看代码。** 在「基础档案」中按类名筛选 `LocalNotes`，右键 `classes2.dex`，点「发送到静态分析」。可用「解释类」阅读本地说明，再返回「基础档案」。要试独立 DEX，可直接打开 `示例DEX` 文件夹中的 `LocalNotes.dex` 或 `TouchDemo.dex`。
- **看数据库。** 进入「动态分析」→「添加工具」→「存储与 SQLite」，点「导入 SQLite」，选择解压目录的 `示例笔记.db`。即使未连接设备也可导入。选择 **`演示笔记`** 表，应看到「仅在本机读取」和「欢迎试用惠惠」两行。`空表` 有列、没有记录。看完可点「返回应用」。
- **看请求。** 这是单独的入口。在尚未打开样本的「分析总览」点「体验请求示例」，选择一条记录查看响应，再切换记录比较相同字段。看完点「退出示例」。这些是只读合成数据。TouchLab 自身不联网，启动它不会产生网络请求。

### 准备专属沙箱

仅在需要运行 Android 应用时执行。公开 ZIP 不含 Google Android SDK 和系统镜像。建议在解压所在盘预留 **至少 22 GiB**，另存快照还需要额外空间。

1. 确认电脑支持硬件虚拟化。可在「任务管理器 → 性能 → CPU」查看虚拟化状态。按 [Android 官方加速说明](https://developer.android.com/studio/run/emulator-acceleration) 核对 Windows 虚拟机监控程序平台（Windows Hypervisor Platform）。若需要启用，在 Windows 中搜索「启用或关闭 Windows 功能」，勾选对应项并按系统提示重启。
2. 关闭本目录的惠惠。阅读 [Android SDK 许可条款](https://developer.android.com/studio/terms)，仅在接受条款且有权使用相关组件时继续。双击与 `Megumin.exe` 同级的 **`PrepareSandbox.exe`**。
3. 选择下面的一种方式，输入数字后按回车。直接按回车会取消。

   | 选项 | 操作 |
   | --- | --- |
   | `1` 在线准备 | 从 Google 官方来源下载约 1.77 GiB 的三个组件，无需手填 SDK 路径 |
   | `2` 离线准备 | 先在 `Megumin.exe` 旁新建 `android-packages` 文件夹，放入下表三个已获许可的原版 ZIP。保留原文件名，无需解压 |

   | 组件 | 官方文件 |
   | --- | --- |
   | Platform Tools 37.0.1 | [platform-tools_r37.0.1-win.zip](https://dl.google.com/android/repository/platform-tools_r37.0.1-win.zip) |
   | Android Emulator 37.2.12 | [emulator-windows_x64-16428233.zip](https://dl.google.com/android/repository/emulator-windows_x64-16428233.zip) |
   | Google APIs Android 11 / API 30 r16 x86_64 | [x86_64-30_r16.zip](https://dl.google.com/android/repository/sys-img/google_apis/x86_64-30_r16.zip) |

4. 等待 **「418 项校验完成」**。这表示 417 个组件文件和一份配置已通过校验，并生成了同级 `sandbox` 目录。启动和触控还需在下一步验证。准备工具不会覆盖已有 `sandbox`，也不会改动系统信任或操作设备。工具源码与校验清单随 ZIP 放在 `setup` 目录中。

### 运行 TouchLab

1. 重新打开 `Megumin.exe`，按[离线体验](#离线体验)载入随包示例，进入「动态分析」。核对当前标签为 `TouchLab.apk`，包名为 `dev.megumin.localnotes`。若当前选中其他设备，请先断开应用会话并取消设备选择。
2. 点 **「在专属沙箱安装并启动 TouchLab」**，等待首次启动。此操作只针对随包示例和惠惠管理的专属沙箱。若只想读代码，可跳过安装。
3. 在「设备投屏」里短按示例按钮，点击次数应增加。按住约一秒应显示长按。在「添加工具 → Logcat 日志」中可筛选 `TouchLab`。
4. 在「存储与 SQLite」先看 `files/welcome.txt`，再选「SQLite 1」→ **`notes`**。若仍显示「本地导入」，先点「返回应用」。需要重连时点「连接并读取存储」。点「只读 SQL」，输入下面的查询，再点「执行查询」。预期结果为 **蓝色轨迹，6**。`pending` 是空表。

   ```sql
   SELECT title, score FROM notes WHERE id = 2
   ```

5. 完成后点「断开 PID」。若示例进程仍在且身份核验通过，可点「重新连接 TouchLab」。切换工作区后请重新核对设备和样本。

**可选快照。** 先断开应用会话，再进入「动态分析 → 环境实测」。点「保存快照 → 确认保存」会替换同名的 `Megumin-Ready`。点「恢复快照 → 确认恢复」会回退保存后的来宾更改。恢复后等待投屏重新连接，再重新连接应用并读取存储。

### 高级组件与手动配置

**Frida、Magisk、LSPosed 是可选高级组件，三者都需要用户手动配置。** v0.1.7 公开便携版及普通专属沙箱均不含它们。只有确实需要相关功能时，才需在自有、授权且兼容的自选环境中另行准备。普通沙箱中的高级配置按钮可能不可用。

在专属沙箱启动后，打开「动态分析 → 环境实测 → 重新检查」，查看「高级组件 · 只读检查」。

| 组件 | 默认状态 | 如何理解检查结果 |
| --- | --- | --- |
| Frida | 未随包提供，需手动配置 | 文件或同名进程可见，仍需区分实际服务是否可用 |
| Magisk | 未随包提供，需手动配置 | 管理器存在不能证明相关能力或模块已启用 |
| LSPosed | 未随包提供，需手动配置 | 管理界面、模块目录和日志是不同信息，无匹配日志无法判断模块是否生效 |

「未检测」「无权访问」「未随包提供」含义不同。只读检查不会安装组件或更改权限。看到高级工具入口也不代表当前设备具备相应能力。

### 常见问题与升级

| 遇到的问题 | 建议操作 |
| --- | --- |
| 双击后白屏，或提示缺少 DLL | 确认已完整解压并保留 `WebView2Loader.dll`。按上表检查 WebView2。若仅 Rizin 报错，检查 x64 VC++ 运行库 |
| 准备工具提示缺文件、校验不符或已有 `sandbox` | 对照上表核对原文件名和版本。若已有沙箱，先在应用中检查状态。需要重新准备时使用新的解压目录，保留旧数据 |
| 模拟器启动超时 | 核对虚拟化、磁盘空间和 `Megumin-Data` 下的 `emulator.log`。退出后可将完整目录移至较短的英文路径再试 |
| 没看到示例按钮或按钮呈灰色 | 核对示例、设备选择和当前会话。只读模式下安装不可用。仅在授权调试时，进入「系统设置 → 智能体设置 → 操作权限」，选「交互式调试」并点「保存设置」 |
| 应用正在运行，仍看不到私有数据 | 需要自有可调试应用及可读授权。也可导入应用主动导出的完整、未加密 SQLite 单文件（不超过 1 MiB） |
| 查不到 `notes` 表 | 看面板顶部的数据来源。离线文件用 `演示笔记`，沙箱里的 TouchLab 才有 `notes` |

升级时请将新版解压到新目录，保留旧版及数据。程序旁的 `Megumin-Data` 存放设置、项目和模拟器数据。迁移前请关闭工作台和自己的专属沙箱，再备份整个目录。分享软件请使用原始发布 ZIP，勿上传使用过的工作目录。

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
- **专属沙箱与快照** 支持普通 Android 11 沙箱、实例状态检查和快照保存与恢复。可在高级设置中选择已有的授权测试环境。
- **网络请求** 支持域名、列表筛选、请求与响应详情、正文检索和 HAR 导出。可对同一字段连续比较多条记录。实际可见内容取决于当前会话和已记录的数据。
- **应用调试与存储** 支持 ADB 终端、Logcat 日志、可调试应用的文件、偏好设置和 SQLite 只读查询。Frida 脚本工坊与框架面板保留为高级入口，相关依赖见[高级组件与手动配置](#高级组件与手动配置)。

### 3. 插件化架构与双向 AI / MCP 生态
- **Grimoire 三层插件体系**：统一 `ToolDescriptor` 一次注册即可同时暴露给 **GUI / 内置 AI / MCP Server / CLI**，支持内置 Rust 插件、WASM 沙箱插件（`wasmtime`）与热重载声明式 Rule/Skill/Probe 包。
- **统一工具注册与调用**：原生支持 **MCP stdio**（`megumin mcp --stdio`）与 **Streamable HTTP**（`http://127.0.0.1:7331/mcp`），一键接入 Claude Code、Codex、Cursor 等外部 Agent；内置 AI 助手兼容 DeepSeek / OpenAI / Anthropic / Ollama 本地模型（无 API Key 时自动启用本地确定性规则研判）。
- **精致可定制桌面体验**：Tauri v2 无边框一体化窗口、全局原生上下文右键菜单、Dockview 多窗口自由停靠、四套主题（曜石红魔 / 极夜深蓝 / 羊皮纸浅色 / 高对比度）与常规/中二两套文案随时切换。离线示例无需配置外部模型。

---

## 从源码构建

以下步骤面向开发者。Windows 便携版的安装只需按[下载与安装](#下载与安装)操作。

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

# 4. 运行 Rust 工作区测试
cargo test --locked --workspace
```

### 构建 Windows 桌面端（Tauri v2）

在仓库根目录运行。打包脚本需要完整的 Rizin 引擎目录（含插件和许可文件）。可使用本版便携包解压后的 `engines\rizin`，将下方路径换成实际位置。此命令走开发打包流程，随发布 ZIP 提供的 `PrepareSandbox.exe` 源码及编译说明另见 ZIP 内的 `setup\PrepareSandbox.cs`。

```powershell
.\scripts\build-windows-exe.ps1 -DistributionProfile lite -NativeEngineDir 'D:\Megumin\engines\rizin'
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
