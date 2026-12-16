# 只补缺失歌词 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task.

**Goal** 在开发版曲库「全部歌曲」中主动筛选没有同名 LRC 的本地音频，用户确认后仅补取当前筛选或勾选的缺失项。沿用已有手动补词，不更改播放或导入策略。

**Architecture** 主进程只收曲库 ID，按需检查本地文件。每次补取前重新核对。已有文件（含空文件、非标准格式和手写内容）全部保护，失联、不可读、未登记的音频不当作缺失。页面不持久缓存路径和歌词。无自动联网，不安装客户端。

**参考** 直接核对 LRCGET [TrackList.vue](https://github.com/tranxuanthang/lrcget/blob/58eba220a4fe0d288c09dd98978bffea25ee5a73/src/components/library/TrackList.vue#L77-L90)、[library.rs](https://github.com/tranxuanthang/lrcget/blob/58eba220a4fe0d288c09dd98978bffea25ee5a73/src-tauri/src/library.rs#L25-L45) 和 [MIT License](https://github.com/tranxuanthang/lrcget/blob/58eba220a4fe0d288c09dd98978bffea25ee5a73/LICENSE)（Copyright (c) 2023 tranxuanthang）。其 Vue/Tauri 查询以索引区分同步、纯文本、纯音乐与无词。FitBay 复用 Electron 与现有录音授权，独立实现本地旁文件检查，不复制上游代码或资源，不引入外部下载器、后台扫描或发布功能。

- [x] 临时文件红绿测试。验证缺失、已存在、离线、重复、无效输入与重新核对。接入 music-lyrics、music-service 和专用 preload。
- [x] 曲库手动开关与批量动作。复用录音补取，限制当前结果，退出释放状态。
- [x] 隔离假源、静音窗口、类型、格式和范围复核。

## 验收记录

起点 d400452，开发分支 codex/fitbay-music。1f31174 增加本地确认，dfb7321 接入筛选与补取。进入「曲库 → 全部歌曲 → 歌曲」，点击「缺失歌词」后按每批 128 个 ID 查询，主进程每组最多并发检查 8 条。不启用时不扫描。点击「仅补缺失歌词」才按每批 32 首复核并调用原补词接口。可搜索或多选缩小范围，切出后不再启动下一批。没有原录音标识的文件仍需手工补词。

- `node scripts/check-missing-lyrics.mjs` 先因缺少查询接口失败，完成后通过。含空文件、已有歌词、离线、错误卷、重复、未登记和无效输入。
- `node scripts/check-missing-lyrics-ui.mjs` 先因缺少按钮失败。构建后独立及加 `--docked` 的停靠模式均通过。4 首筛出 3 首，筛选后写入的手工歌词保留，余下 2 首由隔离假源补齐，结果列表刷新。停靠下搜索并单选后未触及另一首。临时截图目录 tmp/missing-ui-hUluZB 和 tmp/missing-ui-bnLEVx，1080 与 420 像素均未横溢，截图使用应用底色模拟透明背景。
- 类型、原型构建和专项静态检查通过。未访问真实歌词服务、个人曲库，未安装外部客户端或测试安装版。筛选仅识别外置 LRC 是否存在，不识别内嵌歌词，也不判断歌词质量。
