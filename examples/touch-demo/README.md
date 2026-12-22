# Touch Lab

这是一个离线、单指的 Android 输入演示。唯一入口为 `dev.megumin.localnotes/.TouchDemoActivity`。应用不请求权限，不安装服务，只在自己的调试目录保存欢迎文件、三个偏好和 lab.db。示例有两个标准 DEX，notes 表含 105 行，pending 表为空。点击按钮会更新计数并记录应用日志，长按仅更新界面。

## 本地构建

需要 JDK 17、Android SDK Platform 34 和 Build Tools 34.0.0。从仓库根目录运行以下 PowerShell 命令，指定一个空的输出目录。

```powershell
./examples/touch-demo/build.ps1 -OutputDirectory (Join-Path $env:TEMP ("touch-lab-" + [guid]::NewGuid()))
```

可选的 `-Sdk` 和 `-Jdk` 参数指定本机工具目录。脚本不联网，会生成一次性本地测试签名和 `TouchLab.apk`，并检查签名、对齐和清单。每次新构建的签名不同，无法用它覆盖安装其他签名的同包名应用。

## 观察方法

- 按住网格后先不要松开。状态应从黄色 DOWN 变为蓝色 MOVE，圆心和轨迹应跟随手指。抬起后显示绿色 UP。只有接收到 Android 的 ACTION_CANCEL 事件时才显示红色 CANCEL。
- “触摸”统计当前活动实例收到的 DOWN 事件，“MOVE”统计当前手势的移动事件。坐标是 Android 屏幕像素。按钮有独立的点击计数，不计入触摸区的统计。
- “首次移动”取第一条移动样本相对按下事件的时间差，单位为毫秒。若事件含有历史样本，则使用最早的历史样本。该值包含用户按住再开始移动的等待时间，无法代表投屏端到端延迟。
- 新手势会重置上一条轨迹。重建 Activity（例如旋转屏幕）会重置所有计数。
