# 惠惠 0.1.4-dev 本地试用与验收

2026-12-20 · Windows x64 · 基线 0bb30d3 · 本机独立开发构建

## 直接体验

在可写目录中保留整个 desktop，双击 Megumin-Trial.exe。约 4.50 GiB，另需给运行时的来宾磁盘留空间。依赖 Windows WebView2 和本机虚拟化能力。随包有加载 DLL、普通 Android 测试环境和 Rizin。无需启动开发服务器。程序初次默认最大化，试用时可以还原窗口。

1. 点击「直接进入工作台」→「体验请求示例」。共 64 条本地合成记录，不需要设备、联网或采集。空工作台可进入，顶部「退出示例」回到本地引擎。进出示例会重新载入界面，先保存其他视图中的编辑。
2. 在列表筛选 `catalog`，选第 1 条，默认显示响应正文。点放大镜，输入 `available`。看第一个结果，从第 1 条的 `false` 切到第 2 条的 `true`。第 2 条顶部「查看源码」会定位到 ApiClient 的第 11 行，点「返回动态分析」回到刚才的位置。只在有对应源码时显示跳转。
3. 清空列表筛选后，第 3、4、6 条分别演示截断、空正文和读取错误。第 6 条是固定失败样例。宽面板可拖分隔条、方向键微调或双击还原，宽度不足 720 时用「列表」返回，域名树可按需打开。
4. 「添加工具」可按名称、工具 ID 和插件搜索，选中插件工具先查看参数。试开两份 Logcat，填不同的筛选词。「布局」可切换双栏、四宫格、合并、悬浮或专注。拖标签可自定义。默认排列保留额外面板。面板草稿和阅读状态只保留在本次会话内，布局可以保存。主动关页、重启、进出示例不保证恢复草稿。
5. 退出示例 →「动态分析」→「专属沙箱」可看主机检查、单项重试或进入高级设置。也可直接在投屏面板点「启动专属沙箱」。普通启动只启动专属空白模拟器，未选中外接设备，不安装应用。结束时选择投屏右上角选项中的关闭模拟器，并核对设备名。

本地截图、工具逐项结果和环境记录未随源码上传。[规划与原始资料](NEXT-WORKBENCH.md)

## 变更与结果

| 领域 | 已验证 | 证据 |
| --- | --- | --- |
| Windows 启动 | 双击等效的原生进程启动，WebView2 内加载打包资源。首次设置、环境重试、工具查找、示例阅读、退出和仓库签名测试 APK 静态载入均通过。另用独立副本验证未指定配置变量时读取相邻 trial-profile 端口并在该目录写入引导偏好 | qa/native.log、portable.log |
| 新手路径 | 保留设备、应用包名和运行状态，去掉六卡片及重复入口，已有指南仍兼容。示例中从返回内容、同字段比较、源码跳转再返回，列表筛选、正文定位与 248 px 滚动恢复。助手草稿保留 | qa/matrix.log、app-reader.png、app-source.png |
| 请求异常 | 90 条本地测试记录。分别延迟 650 和 600 毫秒，过期成功与错误均未覆盖新记录。列表重试、加载、标识不符、无内容、截断、解码失败、详情重试、64 位整数字面量、请求头连续阅读、宽度键盘及指针调整、虚拟列表末行返回通过 | qa/reader.log、scripts/test-traffic-reader.cjs |
| 多工具 | 使用 Dockview 原面板重排。切换插件中心、样本、双栏、四宫格、合并、默认、专注和悬浮后，独立筛选与编辑草稿保留。空布局重建双栏及重载验证通过。相同客户端与会话的多日志视图复用一条读取循环，迟到结果不更新已暂停视图 | qa/matrix.log、log-feed.log |
| 插件 | 13 个内置插件、82 个工具的 ID 与协议及三种接口一致。17 项做了限定调用，3 项用合成数据验证界面，62 项仅核对注册。Rust 模板与 SDK 独立编译测试，WASM 示例运行，规则包加载，三个模板均拒绝覆盖。Rizin 0.9.1 可查询版本，未做原生反编译验收 | qa/registry.log、plugin-tests.log、static-checks.json、rizin-version.txt |
| 预置环境 | WHPX 可用，7 项基础检查、421 个文件校验通过。缺失预置不会改用已有 AVD。命令行冷启动约 42.00 和 53.16 秒，复用与关闭通过。桌面两轮点击至启动接口确认分别为 39.36 和 34.56 秒。最后一轮设备导航底边和工作区底边均为 874 px | qa/host-check、final-lab、live.log，[沙箱报告](LOCAL-PRESET-QA.md) |
| 投屏 | Tauri 窗口连接自建空白 Android 11，实际显示 400×720 H.264，切走释放画面，返回恢复。最终性能截图采样 7 帧接收、7 帧绘制。另一轮 Edge 组件连接独立 CLI，分段滚动松手前已发送 3 次短滑，采样为接收 30 帧、绘制 28 帧，最近短滑往返 721 ms。两者画面变化不同，均为瞬时读数 | qa/live.log、api30-log.json，[投屏报告](screen-notes.md) |
| 构建与单测 | 前端 tsc 与 Vite、Rust CLI 和 Tauri 构建通过。Rust 模拟器 11、动态投屏 8、传输 6，共 25 项。Node 输入与帧处理 5、日志订阅 1，共 6 项。Edge 模拟触控与小面板菜单通过。git diff --check 通过，仅有换行格式提示 | qa/build.txt、desktop-build.txt、cli-build.txt、rust-*.log、touch.log、stream.log |

## 窗口与缩放

使用 Windows 上的 Edge 159 与 Playwright，通过物理尺寸除以缩放系数并向下取整设置逻辑视口，同时设置对应 deviceScaleFactor。WebView2 原生窗口另以 CDP 复测 1440×900 与 780×438。未改变系统显示设置，未做跨显示器 DPI 切换或真人新手盲测。检查了页面标题、正文、报错、控件位置和遮挡。还覆盖 240、320、455 像素宽的独立投屏面板。

| 屏幕 | 缩放 | 逻辑视口 | 结果 |
| --- | --- | --- | --- |
| 1920×1080 | 100% | 1920×1080 | 通过，含多工具重排和切换样本 |
| 1600×900 | 125% | 1280×720 | 通过 |
| 1920×1080 | 150% | 1280×720 | 通过，含专业模式浅色、重载布局 |
| 1366×768 | 175% | 780×438 | 通过，含多工具、助手及窄面板 |
| 1280×720 | 100% | 1280×720 | 通过，含专业模式高对比度、重载布局 |
| 1366×768 | 125% | 1092×614 | 通过 |

## 仍需验证

- 这是未签名、未优化的开发构建。Windows 文件版本为 0.1.4-dev，仓库与后端包版本维持 0.1.3。Vite 报主包最小化后约 559 kB 的体积提示。未验收其他电脑、长期负载、所有第三方插件或全部参数组合。
- 专属 Android 11 / API 30 镜像的安全补丁日期为 2021-08-05，只用于本机普通兼容性体验。没有验证不可信样本隔离、联网隔离、APK 安装运行、快照恢复、自选环境完整流程或外接设备。请勿用它运行来源不明的 APK。API 37 来宾未返回可确认的归属标记，已停止试验并保留拒绝逻辑。
- Android 11 缺少所需触控取消能力。默认继续在松手时执行兼容滑动，投屏下方可明确启用分段滚动，适合列表。真正连续的按下、移动、抬起与取消只通过模拟传输测试，未在支持完整动作的真实模拟器上验收。没有稳定帧率或端到端延迟保证。
- 真实设备、真实业务流量、受保护流量、提权、信任配置、代码注入及 Hook 均未参与测试。未提供这类新增自动化或配套载荷。现有高级工具入口保留，实际可用性以清单为准。
- MEGUMIN_CONFIG_DIR 若已设置会优先使用指定配置。敏感草稿不落盘。新试用目录首次使用后可能含本地设置或来宾数据。仅 desktop 是应用目录，qa、构建缓存和测试归档请留在本机。自动审批阻止批量清理本次测试来宾缓存、临时测试密钥与副本，原始数据已保留。没有删除用户文件、提交、推送或发布。

## 复现方法

使用本工作树根目录。已安装 Node、PowerShell 7、Python 3.12、Rust 1.100.1 GNU、前端依赖、离线 Cargo 缓存、WebView2，以及 Node 可解析的 Playwright。Node 的 TypeScript 单测使用 Node 24。CLI 与 Tauri 同名，分开复制各自产物。构建配置仅对本次终端生效。重建请使用独立的新输出目录。

```powershell
$env:MEGUMIN_LOCAL_TRIAL = '1'
$env:VITE_MEGUMIN_TRIAL = '1'
$env:TAURI_CONFIG = '{"identifier":"io.megumin.workbench.trial9d5e","version":"0.1.4-dev","productName":"Megumin Trial"}'
$env:CARGO_PROFILE_DEV_DEBUG = '0'
$env:CARGO_PROFILE_DEV_INCREMENTAL = 'false'
npm.cmd --prefix frontend run build
cargo build --offline --locked --manifest-path src-tauri/Cargo.toml --features wasm-runtime
# 在构建 CLI 前，将目标目录 debug 下的 megumin.exe 与 WebView2Loader.dll 复制到新目录
cargo build --offline --locked -p megumin-cli --features wasm-runtime
cargo test --offline --locked -p megumin-emulator --lib
cargo test --offline --locked -p megumin-dynamic --lib -- screen:: video::
cargo test --offline --locked -p megumin-server --lib device_ui::device_wire_tests
node --test scripts/test-screen-input.mjs scripts/test-log-feed.mjs
$trial = Read-Host '输入本地试用目录'
python scripts/test-registry-transports.py --engine "$trial/cli/megumin.exe"
python scripts/test-plugin-scaffolds.py --cli "$trial/cli/megumin.exe" --apk crates/megumin-server/tests/fixtures/signed-v1-v2-v3.apk --out "$trial/qa"
node scripts/test-screen-panel.cjs "$trial/qa/recheck-screen"
```

第一条命令需要前端目录的 Vite 开发服务，第二条使用生产前端。服务均只绑定 127.0.0.1。请从仓库根目录运行测试，端口替换为实际端口。独立沙箱复测须使用新目录和专用测试脚本，见沙箱报告。没有使用原完整发行打包流程。

```powershell
node scripts/test-traffic-reader.cjs http://127.0.0.1:5173 "$trial/qa/recheck-reader"
node scripts/test-workbench-next.cjs http://127.0.0.1:18294 "$trial/qa/recheck-matrix"
```

复现窗口矩阵时用 `python -m http.server 18294 --bind 127.0.0.1 --directory frontend/dist` 配合第二条命令。原生窗口检查脚本为 qa/native.cjs、portable.cjs。静态工具核对脚本为 qa/fixture-check.py，汇总为 qa/inventory.py。每轮会生成新的本地配置与截图，请在独立副本复测。

## 本机文件

- 试用程序 SHA-256 为 71d1b02598c3f5c38e9e1365ee796192fa840bdc1b3eb6ada08fe566a0e2f6be。
- 变更源码备份 保留相对路径，只含相对基线的新增及修改文件。
- 测试记录 与 构建及空白来宾缓存 含本机测试资料，均不属于应用目录。
