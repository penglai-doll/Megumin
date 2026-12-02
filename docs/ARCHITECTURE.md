# MEGUMIN 系统架构设计文档 (Architecture Blueprint)

> **代号**: `MEGUMIN` (*Modular Engine for Guided Unpacking, Malware Inspection & Native-instrumentation*)  
> **主题灵感**: 《为美好世界献上祝福》红魔族大魔法师 **惠惠 (Megumin)**  
> **核心理念**: **All-in-One Embedded Rust Core** + **Harness-Style Plugin Kernel** + **Bidirectional AI & MCP Native**

---

## 1. 设计目标与工程原则

1. **真正的一体化内嵌（Zero External Tool Directory）**
   - 彻底告别传统工具“请先配置 `jadx.bat` 路径 / `apktool.jar` 路径 / `frida.exe` 路径”的割裂体验。
   - 所有核心静态解析能力（ZIP/APK、AXML、ARSC、APK 签名、多 DEX、Smali、Dalvik→Java 伪代码反编译、XRefs、ELF `.so`、静态审计规则）均以 **纯 Rust Crate** 形式直接编译进核心二进制中。
   - 动态通信层使用 **纯 Rust ADB Wire Protocol** 客户端；进程插桩层通过 `DynamicProbeEngine` 抽象，支持以 Cargo Feature (`frida-native`) 静态链接 `frida-core` (`frida-rust`) 直接进程内调用，并在默认构建下内置零 FFI 依赖的 `adb-logcat + replay` 引擎，保证无 C/Devkit 环境也能一键编译与完整测试。
2. **DeepSeek Harness 风格的插件化哲学（Kernel-First, Everything-is-a-Plugin）**
   - 内核 `megumin-core` 不硬编码具体分析业务逻辑，只提供五个原语：**Artifact/Workspace Store**、**Plugin Registry**、**Unified Tool Router**、**Lifecycle Hook Bus**、**DAG Pipeline Engine (`Explosion`)**。
   - 即使是内置的 APK 解析、DEX 反编译、ELF 检查、规则扫描、动态探针，也严格实现同一套 `MeguminPlugin` Trait（Dogfooding）。
   - **One Registration → Four Surfaces**：插件每注册一个 `ToolDescriptor`（含名称、描述、JSON Schema、权限 Scope、执行函数），即自动暴露给：
     1. 前端 GUI（命令栏 `Ctrl+K`、工作区面板、插件测试器）
     2. 内置 **Chomusuke AI Agent**（自动映射为 LLM Function/Tool Calling Schema）
     3. 外部 AI Agent 的 **MCP Server**（`tools/list`、`tools/call`、`resources/read`）
     4. Headless **CLI**（`megumin tool run <id>`）
3. **防御与合规导向的安全定位**
   - 动态探针与静态规则聚焦于应用安全审计、恶意软件分析、隐私合规检查、开发调试与加密/配置健壮性评估（例如：生命周期追踪、网络端点遥测、加密算法误用审计、存储 I/O 监控、导出组件暴露面检查、硬编码凭据扫描）。
4. **多端演进与 Windows 优先单文件 `.exe`（Tauri v2 GUI）**
   - **Windows 优先桌面形态 (`src-tauri` / Tauri v2)**：
     - 使用 **Tauri v2 + Windows WebView2** 将 `frontend/dist` 与全套 Rust 引擎（`megumin-core` + 全部内置静态/动态/AI/MCP 插件）编译为原生 Windows 桌面可执行文件 **`megumin.exe`**（可选打包为 NSIS/MSI 安装包或绿色单 `.exe`）。
     - 启动 `megumin.exe` 时，桌面主进程会在后台线程直接内嵌拉起本地 `megumin-server`（监听 `127.0.0.1:7331` 或自动回退可用端口，并通过 Tauri IPC 命令 `get_engine_url` 通知前端），从而**同时实现**：
       1. 原生桌面窗口零延迟渲染；
       2. 系统级原生文件选择与拖拽；
       3. 运行桌面 GUI 的同时自动开放本地 **MCP HTTP Server (`http://127.0.0.1:7331/mcp`)**，让 Claude Code / Codex / Cursor 等外部 AI 直接实时操控当前桌面工作区！
   - **多端扩展（macOS / Linux / Web / Headless CLI）**：
     - 全部核心 Rust Crate 严格禁止 Unix 专属系统调用与硬编码路径分隔符，统一采用 `std::path::PathBuf` 与 `directories` 跨平台配置目录，保证同一份代码无缝编译为 Windows `.exe`、macOS `.app`、Linux AppImage 以及无头服务器 `megumin serve` / `megumin mcp --stdio`。

---

## 2. 总体分层架构

```text
+----------------------------------------------------------------------------------+
|                           FRONTEND & EXTERNAL CONSUMERS                          |
|  [Megumin React/Vite UI (Web / Tauri v2)]   [External AI: Claude/Codex/Cursor]   |
|              HTTP REST + WebSocket                   MCP (stdio / HTTP SSE)      |
+------------------------+------------------------------------+--------------------+
                         |                                    |
+------------------------v------------------------------------v--------------------+
|                         TRANSPORT & INTERFACE LAYER                              |
|  [megumin-server: Axum HTTP + WS + Static UI]    [megumin-mcp: MCP 2025 Server]  |
|  [megumin-cli: CLI / Headless JSON Runner]                                       |
+----------------------------------------+-----------------------------------------+
                                         |
+----------------------------------------v-----------------------------------------+
|                    HARNESS KERNEL (crates/megumin-core)                          |
|  +------------------+  +------------------+  +--------------------------------+  |
|  | Workspace &      |  | Unified Tool     |  | Lifecycle Hook Bus             |  |
|  | Artifact Store   |  | Router + Guard   |  | (Pre/PostAnalyze, OnFinding..) |  |
|  +------------------+  +------------------+  +--------------------------------+  |
|  +------------------+  +------------------------------------------------------+  |
|  | Plugin Registry  |  | Explosion DAG Executor (Topological Parallel Stages) |  |
|  +------------------+  +------------------------------------------------------+  |
+--------+-----------------+-----------------+-----------------+-------------------+
         |                 |                 |                 |
+--------v--------+ +------v-------+ +-------v-------+ +-------v-------------------+
| Builtin Rust    | | Builtin      | | Builtin AI    | | External Plugins          |
| Static Plugins  | | Dynamic      | | Familiar      | | (crates/megumin-wasm-host)|
| - megumin-apk   | | - megumin-   | | - megumin-ai  | | - Sandboxed WASM plugins  |
| - megumin-dex   | |   dynamic    | |   (Chomusuke  | | - Declarative Harness     |
| - megumin-elf   | |   (ADB +     | |    Agent Loop)| |   Skill/Rule/Probe packs  |
| - megumin-rules | |    Frida/    | |               | |   (~/.megumin/plugins/)   |
|                 | |    Logcat)   | |               | |                           |
+-----------------+ +--------------+ +---------------+ +---------------------------+
```

---

## 3. 主题体系与产品术语映射

为了在保持**顶级逆向 IDE 专业感**的同时完整承载惠惠主题的辨识度与趣味性，全系统统一采用以下命名映射：

| 产品模块 / 功能 | 主题代号 | 中文含义 | 职责描述 |
| :--- | :--- | :--- | :--- |
| 项目名称 | **Megumin** | 惠惠工坊 | 全栈 APK 静态与动态分析平台 |
| 一键全量分析 | **EXPLOSION!!** | 爆裂魔法 | 并行 DAG 流水线：解包 → Manifest/ARSC → DEX/XRefs → ELF → 规则审计 → AI 综合研判 |
| 静态逆向工作区 | **Arcane Codex** | 秘术法典 | 文件树、包/类浏览、Java 伪代码 ↔ Smali 双视图、XRefs、Manifest、ELF `.so`、字符串检索 |
| 动态分析工作区 | **Crimson Resonance** | 红魔共鸣 | 内置 ADB 设备管理、进程附加、防御性遥测探针、实时事件流与载荷检视 |
| 内置 AI 助手 | **Chomusuke** | ちょむすけ | 惠惠的黑猫使魔；内置流式 Agent Harness，自主调用工具链协助逆向分析 |
| 插件管理中心 | **Grimoire** | 魔导书 | 管理 Built-in / WASM / Skill 插件、查看 Hook 流水线、在线测试 Tool Schema |
| 外部 AI / MCP 网关 | **Familiar Gate** | 使魔之门 | 管理 MCP Server（stdio & HTTP）、一键复制客户端配置、查看外部 AI 实时调用审计日志 |
| 全局命令面板 | **Chant Bar (`Ctrl+K`)** | 咏唱命令栏 | 模糊跳转类/方法/字符串/告警，或直接执行任意插件 Tool |

---

## 4. Harness 插件开发哲学详述 (`megumin-plugin-api` + `megumin-core`)

受 DeepSeek / Claude Agent Harness 架构启发，Megumin 将分析能力抽象为**可组合、可观测、权限受控的原语**：

### 4.1 四大插件原语

1. **Tool (`ToolDescriptor` + `ToolHandler`)**
   - 原子能力单元，使用 JSON Schema 定义 `input_schema` 与 `output_schema`。
   - 携带 `PermissionScope`（`ReadStatic` / `WriteAnnotation` / `DynamicObserve` / `DynamicInstrument` / `Network` / `FilesystemRead`）。
   - 每次调用都会生成 `ToolInvocationRecord`（调用源：`Ui` / `BuiltinAi` / `McpClient` / `Cli` / `ExplosionDag`，入参、耗时、成功/失败、事件流），实时推送到前端与审计日志。
2. **Hook (`HookPoint` + `HookHandler`)**
   - 可在核心生命周期切面拦截或增强行为：
     - `PreWorkspaceLoad` / `PostWorkspaceLoad`
     - `PreDecompile` / `PostDecompile`（例如自动重命名混淆符号、自动解密常量字符串注解）
     - `OnFindingCreated`（去重、评分加权、补充修复建议）
     - `OnDynamicEvent`（实时将动态日志关联回静态方法签名）
     - `PreToolCall` / `PostToolCall`（权限守卫、敏感参数脱敏、结果缓存）
3. **Explosion Stage (`ExplosionStageSpec`)**
   - 插件可向 **EXPLOSION!!** DAG 注册一个分析阶段并声明 `depends_on: Vec<String>`。
   - 内核自动按拓扑排序并行调度（例如 `dex_index` 与 `elf_audit` 并行，完成后触发 `rules_scan`，最后触发 `ai_synthesis`），每个阶段通过 WebSocket 实时发射进度与魔力消耗百分比。
4. **Skill / Playbook (`SkillSpec`)**
   - 声明式 Markdown/TOML 专家提示词与推荐工具链（例如 `crypto-audit-skill`、`exported-component-triage`），供内置 Chomusuke AI 与外部 MCP `prompts/list` 直接加载。

### 4.2 三层插件加载机制

| 层级 | 格式 | 运行方式 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **Tier 1: Built-in Rust** | Cargo Crate 实现 `MeguminPlugin` | 静态编译进内核，零序列化开销 | APK/AXML/ARSC、DEX 反编译、ELF、ADB/Frida、内置规则、AI Harness |
| **Tier 2: WASM Sandbox** | `plugin.toml` + `plugin.wasm` | `wasmtime` 沙箱执行，JSON-RPC ABI | 第三方脱壳辅助、自定义二进制协议解析、厂商专属分析插件 |
| **Tier 3: Declarative Pack** | `plugin.toml` + YAML Rules / JS Probes / MD Skills | 热加载，无需编译 | 团队自定义安全规则、合规检测集、动态调试探针脚本、AI 专家 Skill |

---

## 5. 内嵌静态分析引擎设计（替代外部 JADX / Apktool）

### 5.1 APK / AXML / ARSC / 签名 (`megumin-apk`)
- **ZIP/APK 解析**：基于 `zip` crate 读取全量目录树与元数据（压缩前/后大小、CRC32、条目类型分类：DEX / Native SO / Resource / Asset / Signature）。
- **二进制 AXML 解码器（纯 Rust）**：完整解析 Android `ResChunk_header`（StringPool、ResourceIdMap、StartNamespace、StartTag、EndTag、TypedValue），将二进制 `AndroidManifest.xml` 无损还原为带缩进与属性类型的标准 XML，并结构化提取：
  - `package_name`、`version_name`、`version_code`、`min_sdk`、`target_sdk`
  - `uses_permission` 列表（自动标注危险等级 `normal` / `dangerous` / `signature`）
  - 四大组件（`Activity` / `Service` / `Receiver` / `Provider`）及其 `exported` 状态、`intent-filter`、DeepLink URI
  - `application` 安全标记（`debuggable`、`allowBackup`、`usesCleartextTraffic`、`networkSecurityConfig`）
- **ARSC (`resources.arsc`) 解码器（纯 Rust）**：解析资源表构造 `HashMap<u32, ResourceEntry>`（如 `0x7f0e0042 -> @string/api_base_url`），供 DEX 反编译阶段自动将十六进制资源 ID 还原为可读符号！
- **签名证书分析**：提取 `META-INF/*.RSA|DSA|EC` (v1) 及 APK Signing Block (`0x7109871a` v2 / `0xf05368c0` v3) 签名方案标识与 X.509 证书指纹（SHA-256 / Subject / Issuer / 有效期）。

### 5.2 多 DEX 解析、Smali、XRefs 与内置 Rust 反编译器 (`megumin-dex`)
- **多 DEX 并行解析**：自动扫描 `classes.dex`, `classes2.dex`, ..., `classesN.dex`，解析 Header、StringIds、TypeIds、ProtoIds、FieldIds、MethodIds、ClassDefs、EncodedMethod 与 CodeItem。
- **Dalvik 反汇编器（Smali Emitter）**：将全部 Dalvik 指令（含 `packed-switch`/`sparse-switch`/`fill-array-data` payload、try-catch 块、寄存器范围）还原为标准、带偏移与行号映射的高亮 Smali。
- **内置纯 Rust Dalvik → Java 伪代码反编译器**：
  1. **CFG 构建**：识别跳转目标、分支、异常边界，构造基本块图。
  2. **表达式折叠与 SSA 简化**：折叠 `const`、`iget/iput`、`invoke-*` + `move-result*`、`new-instance` + `<init>`、`StringBuilder` 拼接、ARSC 资源 ID 内联（将 `0x7f...` 注释/替换为 `R.string.xxx`）。
  3. **控制流结构化**：恢复 `if / else`、循环、`switch`、`try / catch`，输出整洁、可读性极高的 Java 伪代码，同时保留一键切换到精确 Smali 视图的能力。
- **全局交叉引用（XRefs）与调用图**：遍历全部方法字节码，构建倒排索引：
  - `method_callers[target_method] -> Vec<CallSite>`
  - `field_refs[target_field] -> Vec<FieldAccessSite>`
  - `string_refs[string_id] -> Vec<MethodRef>`
- **可扩展反编译后端 Trait (`DecompilerBackend`)**：默认启用 `Megumin Native Rust Decompiler`；未来可通过插件热挂高精度外部/内嵌引擎而不改动任何上层接口。

### 5.3 Native `.so` ELF 检查器 (`megumin-elf`)
- 基于 `goblin` 解析 `lib/<abi>/*.so`：
  - 架构 (`arm64-v8a`, `armeabi-v7a`, `x86_64`)
  - 动态导出符号，自动高亮 **JNI 函数** (`Java_*`, `JNI_OnLoad`, `JNI_OnUnload`)
  - 依赖库 (`DT_NEEDED`) 与可疑导入符号
  - 二进制安全缓解检查：**PIE**、**NX (GNU_STACK)**、**RELRO (Partial/Full)**、**Stack Canary (`__stack_chk_fail`)**、**Fortify**、**Stripped**
  - 内嵌 ASCII/UTF-8 可读字符串提取（URL、路径、格式化特征）

### 5.4 静态安全规则引擎 (`megumin-rules`)
- 内置高质量审计规则库（支持通过 Tier-3 插件 YAML 扩展）：
  - Manifest 安全基线（`debuggable=true`、`allowBackup=true`、`usesCleartextTraffic=true`、未受保护的导出组件、危险权限组合）
  - 硬编码敏感信息与端点扫描（URL/Endpoint、疑似 API Token / 私钥头 / 云密钥模式，附带精确类/方法/行号定位）
  - 密码学合规审计（`AES/ECB`、弱哈希 `MD5`/`SHA-1` 用于安全敏感场景、硬编码密钥/IV 字节数组、`TrustAll` 证书校验缺失）
  - WebView 安全审计（`setJavaScriptEnabled` + `addJavascriptInterface` + `setAllowFileAccessFromFileURLs`）
  - 常见第三方 SDK 与加壳特征识别（基于包名与 `.so` 文件特征指纹）

---

## 6. 内嵌动态分析引擎设计 (`megumin-dynamic`)

- **纯 Rust ADB Wire Protocol (`adb.rs`)**：
  - 直接通过 `tokio::net::TcpStream` 连接本地 ADB daemon (`127.0.0.1:5037`) 执行标准 length-prefixed 协议：`host:devices-l`、`host:transport:<serial>`、`shell:ps -A`、`shell:pm list packages`、`shell:logcat -v threadtime`。无需调用外部 `adb` 可执行文件！
- **进程内插桩引擎抽象 (`instrumentation.rs`)**：
  ```rust
  #[async_trait]
  pub trait DynamicProbeEngine: Send + Sync {
      fn engine_name(&self) -> &'static str;
      async fn list_devices(&self) -> anyhow::Result<Vec<DynamicDevice>>;
      async fn list_processes(&self, device_id: &str) -> anyhow::Result<Vec<ProcessInfo>>;
      async fn attach(&self, req: AttachRequest) -> anyhow::Result<DynamicSessionInfo>;
      async fn deploy_probe(&self, session_id: &str, probe: ProbeSpec) -> anyhow::Result<String>;
      async fn detach(&self, session_id: &str) -> anyhow::Result<()>;
  }
  ```
  - **模式 A（默认内置，零外部 FFI 依赖）**：`AdbTelemetryEngine`（真实 ADB 设备发现 + 进程查询 + 结构化 Logcat 捕获）+ `SimulationReplayEngine`（当无真机连接时允许运行可复现的调试回放会话，方便开发与 AI 测试）。
  - **模式 B（Cargo Feature `frida-native`）**：使用 `frida-rust` 直接将 `frida-core` 静态链接至 Rust 二进制，实现真正的进程内 `DeviceManager` / `Session` / `Script` 加载与 RPC 消息回调，全部实时写入 `EventBus`。
- **内置防御性调试探针库（Preset Probes）**：
  - `probe.lifecycle`：追踪 Activity/Intent 跳转与组件生命周期
  - `probe.network`：观测应用网络请求 URL、Host 与 TLS 连接参数
  - `probe.crypto`：审计运行时 `Cipher` / `MessageDigest` / `SecretKeySpec` 调用算法与参数合规性
  - `probe.storage`：监控 SharedPreferences 读写、SQLite 查询与文件 I/O 路径
  - `probe.method_trace`：对指定类名与方法名进行参数/返回值/耗时调试追踪

---

## 7. 双向 AI 集成与 MCP 开放接口 (`megumin-ai` + `megumin-mcp`)

### 7.1 内置使魔 Chomusuke AI (`megumin-ai`)
- 支持任意 OpenAI-Compatible API（DeepSeek、OpenAI、本地 Ollama / LM Studio）及 Anthropic 兼容协议，支持运行时动态切换 Provider / Base URL / Model / API Key（API Key 仅存于内存或本地受限配置，绝不硬编码）。
- **Agent Harness 循环**：
  1. 组装系统提示词 + 当前 Workspace 上下文摘要 + 来自 `ToolRegistry` 的全部可用工具 Schema。
  2. 发起流式对话请求；若模型返回 `tool_calls`，通过 `ToolRouter` 执行对应插件工具（遵循权限策略），并通过 WebSocket 实时向前端推送 `AiToolCallStarted` / `AiToolCallFinished` 卡片事件。
  3. 将工具结果回传模型继续推理，直到产出结构化结论或达到最大轮次。

### 7.2 开放给外部 AI 的接口 (`megumin-mcp` + `megumin-server`)
- **原生 MCP Server**：
  - **Stdio 模式**：`megumin mcp --stdio`（供 Claude Code、Codex、Cursor、Antigravity 直接配置启动）。
  - **Streamable HTTP / SSE 模式**：挂载在 `http://127.0.0.1:7331/mcp`，支持跨进程实时连接与状态共享！
  - **暴露内容**：
    - **Tools**：自动镜像 `ToolRegistry` 中全部已启用插件工具（`workspace.*`、`apk.*`、`dex.*`、`elf.*`、`rules.*`、`explosion.*`、`dynamic.*`）。
    - **Resources**：
      - `megumin://workspace/current/summary`
      - `megumin://workspace/current/manifest`
      - `megumin://workspace/current/findings`
      - `megumin://workspace/current/class/{class_name}`
    - **Prompts**：镜像所有插件注册的专家 Analysis Skills（如 `full-security-triage`、`crypto-hygiene-review`、`exported-surface-audit`）。
- **结构化 HTTP REST + WebSocket API**：同时面向前端与外部自动化工作流（如 DeepSeek Harness / LangGraph / CI Pipeline）。

---

## 8. 视觉与交互设计语言 (Megumin UI Spec)

- **美学定位**：*Obsidian Crimson Atelier*（曜石红魔工坊）—— 融合现代原生代码 IDE（Zed / Linear）的极简锐利信息密度，与惠惠主题的深红+炼金金点缀。
- **配色体系**：
  - 画布层级：`#09080D` (Void) → `#100E17` (Panel) → `#171422` (Elevated Card/Editor) → `#211C30` (Hover)
  - 主题主色：Crimson Flame `#E63946` / `#FF5263`；Arcane Gold `#F59E0B` / `#FCD34D`；Chomusuke Violet `#9D6BFF`
  - 语义高亮：Critical `#FB7185`、High `#F97316`、Medium `#FBBF24`、Low `#38BDF8`、Safe/Verified `#34D399`
- **标志性交互**：
  - 顶部常驻 **`EXPLOSION!!`** 爆裂分析主按钮，点击触发多阶段 DAG 魔法阵进度可视化。
  - `Ctrl+K` 咏唱命令栏，毫秒级跳转类、告警、字符串或直接调用插件工具。
  - 右侧可折叠 **Chomusuke AI 抽屉**，支持流式输出与可展开的工具调用凭证卡片，点击类名/行号直接跳转到静态代码视图。
