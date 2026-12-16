# Music 桌面持续核验

基线 4274cbd，codex/fitbay-music。仅使用离线样本，单进程串行检查，不启动宿主。

- [x] 核对推荐批次、录音选择和缺失歌词复查入口。复现连字符歌名导致版本折叠或翻唱筛选错误。
- [x] 将 LxPanel 的分组与可选录音计算抽到 recordingSelection.ts，供界面与 check-music-recording-selection.mjs 直接共用。测试折叠与展开全选、手选、权限、翻唱与推荐偏好隔离。
- [x] 修复实测错误，复测缺词保护、队列、重启和静态检查，记录剩余边界。

## 执行证据

- 原选择逻辑在关闭翻唱后仍返回 A-B (Cover 原唱)。首次调整又漏掉 A-B - Cover 原唱 (Live)，两次测试均观察到错误键。修复后保留歌名连字符，按版本标记拆分。隐藏的翻唱不会进入当前选择。推荐候选沿用独立偏好，初始无勾选。
- 录音清单单次遍历计算已选项与全选范围，避免每次渲染展平全部候选及逐组创建可选数组。折叠默认取首个合格版本，展开允许多选。缺词扫描保留 128 首分批和补词前后 32 首复核。
- 串行运行 node --max-old-space-size=64 scripts/check-对应名称.mjs，music-recording-selection、music-admission-cancel、music-queue-guards、recommendation-restart、missing-lyrics、music-lyric-repair 均通过。覆盖失效授权、关闭取消、重启手动匹配和手工歌词保护。三个代码文件通过 Biome 格式和错误级检查，差异检查通过。
- 64 MiB 是老生代堆上限，未测桌面内存峰值。未运行重构建、Electron 或真实音源下载。总控集成时复验搜索开关持久化和按钮交互。
