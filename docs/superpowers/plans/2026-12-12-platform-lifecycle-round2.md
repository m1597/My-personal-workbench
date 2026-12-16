# 工作台组件生命周期复核

起点 a18f5db，分支 codex/fitbay-platform。范围为组件宿主和专项检查。保持停靠、后台播放、旧布局和 IPC 契约。使用现有 Node、Electron、Playwright 与独立 profile，禁止真实输入，重型检查串行。

### Task 1: 测量与复现

- [x] 在 scripts/check-platform-lifecycle.mjs 对比空闲、反复打开、共同运行、退后台、恢复及停止。记录进程、内存、窗口、原生子视图、监听器和缓存。检查后台实例身份和停止后的释放。

基线三轮正常开关均回到一个 WebContents，IPC、nativeTheme、主窗事件监听器分别为 11、1、9。快速打开后立即停止示例组件时，旧请求返回成功并进入 attaching，350 ms 后仍有一个子视图和两个 WebContents。Node 的 scripts/check-platform-lifecycle-race.mjs 用假 Electron 和真实宿主处理函数复现三种时序，首次全部失败。

### Task 2: 修复与复验

- [x] 按复现证据在 examples/component-host/component-view.mjs 修复资源生命周期。复跑专项、后台播放和恢复，记录差异与提示词库退出前置条件。

复现提交 b24210b。显式停止时递增组件打开代次，取消未完成的发现、加载和停靠结果。旧会话初始化完成后先清理，再接受排队的重开。同代次并发打开仍复用一个视图。保留后台运行时的隐藏行为。未改变组件清单、IPC 或布局格式。

### 本地证据与复跑

1. 轻量模拟执行 `node --test scripts/check-platform-lifecycle-race.mjs`。五项通过，涵盖清单读取时停止并重开、并发打开、初始化取消与清理顺序、旧停靠失败。三份 JS 文件的 Biome 格式和警告级 lint 通过。
2. 原型齐备后在专属工作区依次运行 `node scripts/check-platform-lifecycle.mjs` 与 `node scripts/check-background-playback.mjs`。用总控 fitbay-heavy.ps1 互斥，设置 WORKBENCH_TEST_BACKGROUND=1、RAYON_NUM_THREADS=2。每轮使用临时 profile。压力脚本以 Music 和示例组件为对象，记录每阶段等待 350 ms 后的样本。基线见 tmp/platform-lifecycle-D5wmTY/samples.json，修复后见 tmp/platform-lifecycle-QpvIfe/samples.json。
3. 快速停止示例组件后进程数由 7 回到 6，子视图由 1 回到 0，WebContents 由 2 回到 1。Music 同样保持 stopped，二者都可再次显式打开。正常三轮同时打开时各有 8 个进程和 3 个 WebContents。每轮停止后剩主窗一个、隐藏窗口零个、子视图零个，三类事件监听器总数各自稳定在 11、1、9。仅统计 EventEmitter 监听器，未统计 ipcMain.handle 表。工作台及已启动的 Music 会话 HTTP 缓存采样均为 0 字节。
4. 独立窗口关闭转后台时恰有一个隐藏窗口，恢复后为零，单轮内 Music 的 WebContents ID 不变。tmp/tray-playback-zQMfEd/evidence.json 记录本地音频从 0.337882 秒连续前进至 1.561069 秒，托盘恢复、关闭后台选项及显式退出均通过。

### 待验与限制

- 空闲共 4 个进程，私有内存 294152 KiB。三轮停止后分别为 508108、531544、538744 KiB，再等约 5 秒为 535460 KiB。其中 GPU 为 288040 KiB，工作台 Tab 为 76772 KiB，仍有两个额外 Utility 进程。需更长时间采样及堆分析确认，不能由三轮样本判定泄漏或声称整体内存下降。
- 本工作区缺少 @zxing/library，完整原型在工具集二维码步骤中断。未安装依赖。工作台 build:app 通过，原型构建脚本仅在内存中跳过 buildToolkitQr 调用，其他步骤通过，修复后覆盖原型中的 component-view.mjs 并核对源码哈希。未验二维码、安装版、全仓检查或真实桌面。

### 下轮提示词库移除阻塞项

- 先验证旧版工具集升级后能独立读取固定动作，覆盖未安装提示词库的文字及截图动作。保留原文、索引、阅读页与模型配置，确认迁移和回退路径。参见[固定动作兼容计划](2026-12-12-prompt-action-reader.md)。
- 统筹旧 component-prompts 布局、快捷入口、设置搜索、promptDock、启动参数、窗口身份、安装登记、更新检查和打包清单。必须兼容仍安装旧组件的用户。
- 核验 promptService 释放窗口、快捷键、文件监视、连接和 IPC 处理器，梳理共享模块与工具集依赖后再移除。本轮未移除或启动提示词库。
