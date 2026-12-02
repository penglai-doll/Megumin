# MEGUMIN 0.3 插件开发

给团队分发一条审计规则时，选声明式包。需要隔离运行自己的计算逻辑时，选 WASM。需要在 Explosion 阶段之间读取工作区或实现生命周期钩子时，选 Rust 原生插件。

| 类型 | 官方样例 | 可扩展内容 | 加载时机 |
| --- | --- | --- | --- |
| 声明式包 | `examples/plugins/pack-forensic-starter` | 规则、遥测订阅、豆之助专家指引 | 插件中心重新加载 |
| WASM | `examples/plugins/wasm-ioc-extractor` | 带 JSON 输入契约的计算工具 | 插件中心重新加载 |
| Rust | `examples/plugins/rust-entropy-scanner` | 工具、DAG 阶段、钩子和工作区索引 | 编译进宿主并在启动时注册 |

## 从 CLI 创建

Windows 便携包的 `cli` 目录包含控制台程序。每条命令在输出目录下创建一个项目。已存在的同名目录会保留。

```powershell
.\megumin.exe plugin new case-review --kind pack --out D:\MeguminDev
.\megumin.exe plugin new host-list --kind wasm --out D:\MeguminDev
.\megumin.exe plugin new entropy-review --kind rust --out D:\MeguminDev
```

在「设置 → 存储与路径」选择插件目录，填包目录的上一级，例如 `D:\MeguminDev`。回到插件中心点重新加载，然后从工具目录查找名称。在源码检出中，可把 `examples/plugins` 的绝对路径加入设置的插件目录列表。独立 CLI 和桌面从同一个设置目录读取配置。

## 声明式包

加载器读取 `plugin.toml` 中的 `id`、`name`、`version` 和 `kind="declarative_pack"`。每个包和工具应使用唯一 ID。样例中的 `rules/crypto.toml` 在 DEX 字符串以 `AES/ECB/` 开头时留下带位置的发现。`probes/duration.js` 把应用发出的耗时记录订阅到调试会话。`skills/evidence-review.md` 提供证据复核指引。探针 JS 导出 JSON 对象，宿主解释其中声明的遥测类别。

配置样例目录后可检查完整流程。在工作区的发现列表中核对 `FORENSIC-ECB`。

```powershell
cargo run -p megumin-cli -- plugin list
cargo run -p megumin-cli -- tool run example.forensic.rules
cargo run -p megumin-cli -- explosion dist/verification/v2/fixtures/signed-multidex.apk --json
```

## WASM 工具

样例同时提供 C 源码和编译好的 `plugin.wasm`。它从 HTTP 或 HTTPS 地址提取 ASCII 主机名，例如 `{"hosts":["api.example.test"]}`。在清单的 `[[tools]]` 中声明 `id`、`description` 和 `inputSchema`。宿主传入 UTF-8 JSON，对象含 `tool` 与 `args`。输出也使用 UTF-8 JSON。

| 导出 | 契约 |
| --- | --- |
| `memory` | 一块 WASM32 线性内存 |
| `alloc(len: i32) -> i32` | 返回输入写入地址 |
| `invoke(ptr: i32, len: i32) -> i64` | 高 32 位为结果地址，低 32 位为结果字节数 |

宿主检查签名、内存和数据大小，执行时使用燃料与超时限制。输入上限 1 MiB，输出上限 2 MiB。运行时屏蔽宿主导入。Lite 和 Full 的打包脚本均启用 `wasm-runtime`。从源码启动时加同一 feature。

```sh
cd examples/plugins/wasm-ioc-extractor
clang --target=wasm32 -Oz -nostdlib -Wl,--no-entry -Wl,--export-memory -Wl,--strip-all -o plugin.wasm hosts.c
```

回到仓库根目录，配置好样例目录后运行如下命令。

```sh
cargo run -p megumin-cli --features wasm-runtime -- tool run example.wasm-ioc.hosts --args '{"text":"https://api.example.test/path"}'
```

## Rust 工具与 Explosion

实现 `megumin_plugin_api::MeguminPlugin`。`manifest()` 描述插件，`tools()` 声明工具、输入和权限，`invoke_tool()` 在传入的 `ToolContext` 中调用 `workspace()?` 读取当前样本。每次调用都使用传入的工作区，避免标签切换时读到别的 APK。熵扫描样例返回字符串长度、熵、类、方法和行号，分析员可从这些位置查回原文。

需要进入 DAG 时，实现 `explosion_stages()` 与 `run_explosion_stage()`，为新阶段分配唯一 ID，并声明它使用的已有阶段。在 `crates/megumin-server/src/lib.rs` 的内建注册表接入 `Arc::new(EntropyScanner)`。样例验收用例在测试内完成注册。原生插件与宿主应使用同一份 SDK 源码。脚手架优先发现当前源码检出，也可传入 `--sdk ./crates/megumin-plugin-api`。独立安装的 CLI 在找不到源码检出时提供可编译的 SDK 副本。

```sh
cargo check --manifest-path examples/plugins/rust-entropy-scanner/Cargo.toml
cargo test -p megumin-server --features wasm-runtime --test providers shipped_plugin_examples
```

通过 `hook_points()` 和 `on_hook()` 订阅对应的生命周期事件。宿主会在工作区加载、工具调用、反编译和动态事件处理时调用已注册的钩子。工具注册后可供内置助手与启用的 MCP 服务调用。工具授权依据调用来源和模式判定，并写入调用记录。静态计算使用 `ReadStatic`，设备观测使用 `DynamicObserve`。

## 停靠窗口

`frontend/src/dock/panelRegistry.ts` 的第二个字段控制单例或多开。将组件接入对应工作台的 `renderPanel`，通过 `DockHandle.open(kind,target)` 打开，按样本哈希保存布局。当前声明式包和 WASM 的扩展接口提供工具、规则、探针和指引。自定义 React 停靠面板需要随桌面前端编译。

## 验证

`shipped_plugin_examples` 使用含真实 DEX 的合成 APK，核对规则命中、专家指引与遥测探针加载、Rust 工具返回的工作区 ID，以及 WASM 提取的主机名。发行工具也可单独生成三种类型的脚手架并完成编译或加载。
