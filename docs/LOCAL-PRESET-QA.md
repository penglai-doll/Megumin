# 本地专属沙箱验收

2026-12-20，Windows x86_64，Rust 1.100.1 GNU。测试使用新建的空白来宾，未载入 APK。交付目录为 `desktop`，测试目录只供本机核对。

| 项目 | 实测结果 | 记录 |
| --- | --- | --- |
| 预置文件 | Android 30 r16、Emulator 37.2.12、Platform Tools 37.0.1。421 个文件共 4,581,957,999 字节，全量 SHA-256 与本地清单相符 | `qa/host-check/verify.json` |
| 主机自检 | 清单、AVD 配置、镜像文件、模拟器、ADB、硬件加速、存储空间 7 项通过，均可单项重检。硬件加速返回 WHPX 代码 0 | `qa/host-check/check.json`、`retry.json` |
| 缺失预置 | 高级环境可发现，预置目录缺失时仍返回 6 个失败项和空间检查结果。不会改用系统 SDK 或任一已有 AVD | `qa/host-check/missing.json` |
| 启动与复用 | 两次独立冷启动分别用时 42.00 秒和 53.16 秒。最终构建确认归属、系统完成开机，再次启动复用同一实例，未安装或启动应用，未请求高级配置和代理 | `qa/lab2/boot.json`、`qa/final-lab/{boot,owned,reuse}.json` |
| 关闭 | 只关闭本次自建实例，复查独立 ADB、HTTP 和模拟器端口均已释放 | `qa/final-lab/stop.json` |
| 回归 | 模拟器 crate 共 11 项通过。组装脚本额外检查路径、重复输出、隔离副本、不包含模块、校验失败不暴露半成品 | `qa/host-check/emulator-tests.txt`、`stage-tests.txt` |
| API 37.0 探索 | 独立 SDK 主机检查通过，来宾没有返回启动归属标记，拒绝使用。未纳入正式预置，未放宽校验 | `qa/api37/check.json`、`qa/props37/properties.json` |

## 行为与边界

- `emulator.quick_launch` 使用 `target=preset` 时只接收普通启动、冷启动和显式工作区。无工作区参数时不会安装当前 APK。原有显式设备和 AVD 调用保留。普通启动不调用高级配置。程序只复用本进程跟踪的专属来宾，验证进程存活、启动标记与 AVD 名称，拒绝同名外部模拟器。快速动态采样也必须先确认专属来宾归属。
- 预置仅由程序旁的 `sandbox` 或专门的临时部署环境变量 `MEGUMIN_PRESET_DIR` 提供。可写数据放在独立的 `preset/android-30` 目录。预置路径仅对本次调用生效。快速启动检查镜像关键文件大小、配置和可执行文件，完整文件校验另用 `emulator.verify`。单项重试不会给整套环境出具通过结论。
- 文件清单和版本检查只证明对应主机状态。启动结果单独列出系统启动、归属、安装、启动请求和失败步骤。已有高级配置存在失败、错误或跳过项时，整体不会显示就绪。
- 镜像 `build.prop` 标注安全补丁为 2021-08-05。仅用于本地普通兼容性试验。未验证不可信应用的隔离安全、网络隔离、APK 安装运行、快照恢复、外接设备、自选模拟器实操或高级模块。没有使用真实目标，没有运行旧版全套环境制备、代理、证书、提权或注入测试。
- API 37.0 排查时一次并发查询遇到私有 ADB 进程退出，命令行工具在同一个测试端口自动启动了临时服务，列表为空，已核对路径和进程后停止。最终验收脚本直接检查独立监听者和空设备列表，避免自动重启。所有测试报告只供本机使用。

## 复现

使用 PowerShell 7.3 以上和 Python 3.11 以上。下列变量分别指向现有离线清单根目录、全新的测试目录与本次构建的 CLI。专用验收脚本拒绝已有 ADB、Android 设备或模拟器监听，单独设置用户目录、配置目录和端口。所有测试输出均写入新目录。

```powershell
cargo test --offline --locked -p megumin-emulator --lib
cargo build --offline --locked -p megumin-cli
python scripts/stage-local-preset.py --source $Source --output "$Trial\sandbox"
./scripts/test-local-preset.ps1 -Cli $Cli -Sandbox "$Trial\sandbox" -Output "$Trial\run"
```

验收依据包括 [Android Emulator 命令行选项](https://developer.android.com/studio/run/emulator-commandline)、[虚拟化检查输出](https://developer.android.com/studio/run/emulator-acceleration)、[Android 工具环境变量](https://developer.android.com/tools/variables) 和 [ADB 命令行参考](https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/docs/user/adb.1.md)。
