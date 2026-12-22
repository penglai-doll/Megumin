# 惠惠 0.1.6 Windows x64 本地版复现

本次基线为 `0bb30d39a6d267848b8c8c5f6c421818a86d6118`。归档来自独立工作树当前文件，包含在基线上累积的未提交修改。锁文件与 Tauri、前端、工作区版本均为 0.1.6。用户程序只有本地 Windows 便携目录，验收工具另存。

## 从源码构建

使用 Windows x64、PowerShell 7、Rust GNU 1.100.1、MinGW GCC、Node 22.3.0、npm 10.8。先准备好 Cargo 锁文件对应的本地依赖、WebView2 运行时和 npm 依赖。以下命令从源码根目录执行。目标目录可用 CARGO_TARGET_DIR 指向新空目录。本机验证前端使用工作树已有依赖，干净环境可按锁文件安装。

```powershell
$ErrorActionPreference = 'Stop'
$env:TAURI_CONFIG = '{"identifier":"io.megumin.workbench.portable016","productName":"Megumin"}'
$env:MEGUMIN_PORTABLE = '1'
$env:MEGUMIN_LOCAL_TRIAL = $null
$env:VITE_MEGUMIN_TRIAL = $null
$env:CARGO_INCREMENTAL = '0'
$env:CARGO_PROFILE_RELEASE_DEBUG = '0'
$env:CARGO_PROFILE_RELEASE_OPT_LEVEL = '2'
$env:CARGO_PROFILE_RELEASE_CODEGEN_UNITS = '16'
Push-Location frontend
try {
  npm.cmd ci
  if ($LASTEXITCODE) { throw 'npm ci' }
  npm.cmd run build
  if ($LASTEXITCODE) { throw 'frontend build' }
} finally { Pop-Location }
cargo build --release --locked --offline --manifest-path src-tauri/Cargo.toml --features wasm-runtime -j 10
if ($LASTEXITCODE) { throw 'release build' }
```

使用默认 x86_64-pc-windows-gnu 工具链。将 Cargo 目标目录下的 release/megumin.exe 放在新目录中。从本次干净交付包按 SHA256SUMS.txt 校验只读资源并配齐 sandbox、engines、notices、WebView2Loader.dll、LICENSE.txt、请先阅读.txt 和可选的自有示例。新文件需重新计算摘要。不要复制运行后出现的 Megumin-Data、任何来宾盘或私钥。不要指向旧版或开发机的 SDK。程序未签名，没有启用本地试用版的专用入口。构建时间、工具链、路径和示例签名影响摘要，不承诺重建字节相同。

- [Touch Lab](../examples/touch-demo/README.md) 说明 JDK 17、Android 34 与无权限双 DEX 示例。重建使用独立的本地测试签名，禁止打包私钥。数据库包含 notes 和空表 pending。
- [静态样例](../scripts/build-static-notes-fixture.ps1) 只用于本地静态资源和 add_notes 浏览，不安装，不随运行目录交付。
- 源码包排除仓库原有的二进制 APK 签名测试夹具 `crates/megumin-server/tests/fixtures/signed-v1-v2-v3.apk`。生产构建不需要这份夹具。若运行依赖它的历史集成测试，请在保有该夹具的本地仓库中进行。
- 本机检查了 APK、core、DEX、dynamic、emulator 的 Rust 库测试和 server 的 device_wire_tests。浏览器回归使用 scripts/test-workbench-next.cjs、test-traffic-reader.cjs、test-screen-panel.cjs 和 test-storage-reader.cjs。输入和日志的 Node 测试使用支持 TypeScript 的 Node 运行时。
- 实测细节、范围、测试脚本与程序摘要见本地验收目录。仅对自建离线样本和身份校验通过的隔离实例进行设备回归。回环 HTTP 回归单独使用无设备的测试配置，禁止自动设置代理、使用外部服务或安装证书。
