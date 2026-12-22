# 投屏与触控验收

## 设计取舍

- [scrcpy 的开发说明](https://github.com/Genymobile/scrcpy/blob/master/doc/develop.md)将控制与视频分开。[反馈 #4610](https://github.com/Genymobile/scrcpy/issues/4610) 中用户确认按键延迟大时画面、鼠标仍然正常。惠惠沿用已有投屏接口，新增独立的本机模拟器触控连接。未复制或部署 scrcpy 服务端。
- [Android 新版输入命令](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android16-release/services/core/java/com/android/server/input/InputShellCommand.java)有取消动作，[旧版实现](https://android.googlesource.com/platform/frameworks/base/+/1cff983/cmds/input/src/com/android/commands/input/Input.java)仅有按下、移动、抬起。服务端根据系统实际帮助判断，要求回环服务、本机 ADB、交互权限、启用的动态插件和 Android Emulator 序列号。未明确选择的设备不建立连接。序列号格式只能筛选传输类型，不能证明归属。
- 支持完整动作的模拟器在按下、拖动时就接收事件。前一条未确认时只保留最新移动和必要的结束动作。失焦、[丢失指针捕获](https://developer.mozilla.org/en-US/docs/Web/API/Element/lostpointercapture_event)、离开画面和收起时取消。服务端对断开、撤权、15 秒无后续动作的按压尝试取消。若 ADB 本身断开，无法保证设备收到最后一条指令。
- 旧系统默认保留点击和松开后执行滑动。可明确开启本次“分段滚动”，移动达 72 个设备像素即发起短滑，前一段执行完只追赶最新位置。取消可阻止尚未发送的短滑。仅适合浏览列表，不能用于精细拖放。外部设备继续使用原有单次输入。
- [scrcpy 反馈 #2750](https://github.com/Genymobile/scrcpy/issues/2750) 讨论过解码或显示跟不上时的延迟累积。[视频文档](https://github.com/Genymobile/scrcpy/blob/master/doc/video.md)也说明静止画面的帧率可趋近零。界面把接收、绘制、解码排队、估算跳帧和触控往返分开。绘制时间按浏览器收到包至提交画布计算，触控往返包含设备命令执行时间，两者均不能代表从点击到屏幕变化的总耗时。

## 帧与资源

1. Rust 侧遇到下一张图像的首切片头，就发出前一张完整图像，减少等待一个后续切片的时间。保留多切片处理、静止首帧预览和最后一帧空闲刷新。
2. [WebCodecs 解码队列](https://developer.mozilla.org/en-US/docs/Web/API/VideoDecoder/decodeQueueSize)达到 6 时丢弃积压，重新等待完整关键帧。900 毫秒内没有新关键帧则改用 JPEG，避免丢掉任意参考帧后继续解码。浏览器每次刷新只提交最新可用图像，被替换的位图和视频帧及时释放。JPEG/PNG 同时最多解码一张、等候一张，旧连接的异步结果无法覆盖新画面。
3. 兼容截图仍需要 ADB 读取和编码。JPEG 活动画面的最短间隔从 85 调到 60 毫秒，PNG 保持 160 毫秒，实际帧率受设备和 CPU 限制。连续 4 张相同截图后间隔分别增加到 160、300 毫秒，重复画面不再发送。比较缓存每个查看器最多保存一张 2 MiB 以内的压缩帧，较大帧不去重。静止后首个变化可能额外等待一个采样周期。JPEG 缩放复用每行的列偏移。
4. 隐藏面板停止画面和触控连接，保留输入框草稿。重新显示后恢复连接。分析会话不依赖这两条连接。尚未做长时 CPU、GPU、内存或端到端延迟基准。

## 本轮验证

| 场景 | 结果 |
| --- | --- |
| Rust 动态库 | 8 项通过，涉及键盘、坐标和动作校验、分片、末帧、动态节流与画面尺寸 |
| Rust 回环模拟传输 | 6 项通过，涉及手势顺序、断线与撤权、外接设备和安全审计拒绝、静止预览、视频到截图回退及既有终端行为 |
| Node 24 | 5 项通过，包含 100/125/150/175% 等效坐标变换、慢确认合并、取消、短滑串行、末帧保留 |
| Edge 合成面板 | Browser plugin not available，使用已安装的 Playwright 与 Edge。430×840 验证按住期间收到 MOVE，失焦收到 CANCEL，隐藏关闭连接，返回后草稿保留，兼容模式只发一次滑动。240×400、320×540、455×820 检查菜单和横向溢出。标题、正文、控制台及框架错误检查通过 |
| Android 11 / API 30 隔离模拟器 | 独立 ADB 和空白用户目录，720×1280，未装样本。真实面板连接本地 CLI。静止桌面先显示 JPEG 405×720，画面变化后进入 H.264 400×720。默认兼容滑动成功。分段滚动开启后，松手前发送 3 次短滑，抽屉已经打开。截图对应一秒内接收 30 帧、绘制 28 帧、最近短滑往返 721 毫秒。仅为一次观测 |
| Android 11 旧连续命令试验 | 缺少取消动作。试验中按下和移动耗时合计约 1 秒，出现桌面长按菜单，已撤去此路径。旧系统只提供上表已验证的兼容操作 |
| API 37 与原生连续触控 | 新镜像未通过既有专属实例归属核验，未连接投屏或发送输入。完整的 DOWN、MOVE、UP、CANCEL 仅验证了合成面板与模拟 ADB 传输，尚未在支持该接口的实际模拟器上验收 |

浏览器实测加载当前投屏组件和设置提供器，使用隔离的本地服务或内存模拟，不代表 Tauri 全窗口的设备性能。未连接手机、用户已有模拟器、真实应用或个人数据。

### 离线复测

在仓库根目录运行。Rust 需已有依赖缓存，面板测试需已安装前端依赖及可由 Node 解析的 Playwright。默认使用 Edge，可通过 BROWSER_CHANNEL 指定已有浏览器。

```text
cargo test --locked --offline -p megumin-dynamic --lib -- screen:: video::
cargo test --locked --offline -p megumin-server --lib device_ui::device_wire_tests
node --test scripts/test-screen-input.mjs
node scripts/test-screen-panel.cjs <截图目录>
```

上述命令只复测离线及模拟场景。模拟器结果单独记录，未包含自动操作真实设备的脚本。
