# 惠惠本地试用版 · 实施顺序与依据

基线 0bb30d3。优先判据是新手能完成一项工作，且老用户可继续使用既有工具和布局。沿用现有 React 组件、Dockview 4.13.1、四套配色、Lucide 和工具注册表。图标、文字、面板继续由前端实际渲染。无新增外部资产。

1. 先隔离目标。默认仅使用随包专属环境。启动、样本、会话、请求记录分开。按 [Android Emulator 启动选项](https://developer.android.com/studio/run/emulator-commandline) 区分镜像和可写数据、冷启动与快照。旧目录只读，普通镜像、模拟器与平台工具按清单筛选。自检要能区分文件存在、可执行、运行环境通过、启动失败、未验证。自选路径和外部设备必须显式选择。不自动配置提权、代理、证书或注入组件。
2. 让工具可发现。参考 [VS Code Views](https://code.visualstudio.com/api/ux-guidelines/views) 的精简视图与按需欢迎页，取消长驻六卡片与重复导航。主操作用动词，低频选项进菜单。静态和动态共用可搜索的添加入口，复用 ToolDescriptor 与插件中心。继续允许多开、拖放与悬浮。按 [Dockview 渲染文档](https://dockview.dev/docs/core/panels/rendering/) 保持面板实例，预设用 moveTo 重排，避免清空造成草稿与任务丢失。
3. 先读返回值。借鉴 [Firefox 请求详情](https://source.firefox.dev/docs/devtools-user/network_monitor/request_details/index.html) 的按行展开及关闭返回、[JADX 导航](https://github.com/skylot/jadx/wiki/JADX-GUI-Key-bindings) 的返回概念。跨记录保留阅读标签和查找词，跨源码跳转保留选择及滚动。用合成数据核验慢响应、无内容和异常。
4. [mitmweb 社区提案 #8538](https://github.com/mitmproxy/mitmproxy/discussions/8538) 反映反复翻页成本，提到左右/上下、双报文及记忆偏好，属于建议。优先可拖动的列表/详情和连续比较，避免窄空间再拆两块。[Continue #13085](https://github.com/continuedev/continue/issues/13085) 报告侧栏变窄时操作被切掉。即使窗口很宽，也要在助手打开、面板分栏时复测按钮与正文。拖动支持键盘，参考 [WAI 分隔条模式](https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/)。
5. [scrcpy 设计](https://github.com/Genymobile/scrcpy/blob/master/doc/develop.md) 将控制和视频分流，优先显示新帧。分别检验拖动/取消与积帧/回退。只在隔离测试环境验证普通输入，无设备时保留模拟验收界限。
6. 以实际 Windows 应用及可重复的本地合成预览交付。核心场景覆盖找返回内容、连续比较、看源码返回、切换工具与布局。缩放以逻辑窗口与设备像素比换算，同时检查静态、设置、工具选择器和插件兼容。验收与未验证项单独记录。

## 实施时补充核对

- [Dockview 4.13.1 的布局恢复逻辑](https://github.com/dockview/dockview/blob/v4.13.1/packages/dockview-core/src/dockview/dockviewComponent.ts#L1348-L1388) 仅从旧面板中选择新布局包含的 ID。首次恢复使用 fromJSON，运行中用 moveTo 重排。相同客户端、相同会话的多个日志面板共用一轮读取，暂停和筛选保存在各自视图中。
- [Windows 响应式布局](https://learn.microsoft.com/en-us/windows/apps/design/layout/responsive-design) 建议按可用空间重排。实际按 Dockview 面板宽度收起列表，按工作区宽度折行操作。通过真窗口启动发现状态条将设备导航向下挤出 42 像素，已给 Dockview 的外层分配剩余高度，加入提示条出现时的边界断言。
- [Android 快照规则](https://developer.android.com/studio/run/emulator-snapshots) 说明系统镜像、AVD 或模拟器更新可能使快照失效。测试将冷启动、已运行实例复用及快照恢复分列。只验证了前两项。普通 API 30 预置与自选环境分开，不携带既有快照。
- [投屏测量与回退](screen-notes.md)、[专属环境验收](LOCAL-PRESET-QA.md) 和 [本地工作台验收](WORKBENCH-QA.md) 各自记录条件和未验证项。
