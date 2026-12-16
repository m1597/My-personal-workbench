# Windows 组件宿主关闭与重开

起点 4274cbd，分支 codex/fitbay-platform。沿用[第二轮生命周期测量](2026-12-12-platform-lifecycle-round2.md)与 Node 模拟。仅调整通用宿主和平台专项，保留原 IPC、布局、后台播放及独立窗口复用策略。

### Task 1: 资源回收

- [x] 以 Node 控制销毁事件时序。首次新增三个用例分别观察到停止时尚未调用服务释放、崩溃后仍挂载一个原生子视图、连续退出调用两次关闭。另两项先后复现外部销毁后状态仍为 ready、后台崩溃后重开仍为 background。
- [x] 在 examples/component-host/component-view.mjs 统一解绑所属回调、移除子视图、关闭存活的 WebContents 并调用一次服务清理。失效的打开和停靠事务不可复活旧实例。崩溃保留错误状态，重开不继承隐藏状态。正常退后台不释放视图，停靠布局、协议和独立窗口复用策略不变。

### Task 2: Utility 采样与交接

- [x] scripts/check-platform-lifecycle.mjs 记录 PID、可用时的 serviceName 与私有内存，按 PID 打印冷启动后新增且延时仍在的 Utility 各轮数据。末尾只对隔离示例组件模拟渲染进程崩溃，检查原生视图和 WebContents 回到空闲基线，重开后仅有一个子视图。
- [x] 本轮低内存验证。node --test scripts/check-platform-lifecycle-race.mjs 共 10 项通过，包含原有 5 项。测试以 EventEmitter 模拟 Electron，真实加载宿主处理函数与示例清单。关闭后宿主注册的两类旧事件监听均为零，延迟事件不影响新实例。三份 JS 的 node --check、Biome 格式和警告级 lint、git diff --check 均通过。
- [ ] 总控在重建原型后串行复跑 node scripts/check-platform-lifecycle.mjs、node scripts/check-background-playback.mjs 和 node scripts/check-component-prototype.mjs，验证真实 Electron 事件顺序、播放连续性及布局。压力脚本数据在 tmp/platform-lifecycle-*/samples.json。此前两个额外 Utility 的归属、跨轮复用和常驻内存变化尚未实测。本轮未终止 Chromium 共享服务，未执行构建或 Electron 测试。
