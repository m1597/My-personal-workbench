# Music 桌面审查第二轮 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task.

**Goal** 从 a18f5db 核对候选的批次、重启和取消边界，迁移现有歌单回归，保留真实文件保护。只用隔离数据和假源。

**Architecture** 复用 MusicStore、主进程推荐流程和原假源接口。只修可复现问题。检查大曲库列表与异步任务的资源释放，避免新增长驻扫描。

- [x] 临时 SQLite 曲库复现重启后候选提示，验证手动重试、过期与保留文件。
- [x] 迁移 check-recommendation-playlist.mjs，验证生成零传输、换批失效、请求中止及原自定义歌单与磁盘断联保护。
- [x] 复现并修复关闭时仍在查重和等待入队的请求继续选择目录的问题。
- [x] 按范围执行轻量测试、后台原型专项、静态检查和提交核对。

## 本地验证

- 重启后旧提示错误显示候选就绪，修复后提示重新匹配。旧歌单测试曾等待已取消的自动目录选择，迁移后验证先选后下、旧键拒绝、取消生成和 15 个原文件保留。
- 2,000 首假源批次在第 2 首关闭，原先仍触发两次目录选择。修复后查重仅两次，目录请求和任务均为零，重新提交首条成功。未测进程内存峰值。
- Node 专项通过。脚本为 check-recommendation-restart、check-missing-lyrics、check-music-lyric-repair、check-music-queue-guards、check-music-admission-cancel。
- 串行后台隔离原型 check-recommendation-playlist 和 check-missing-lyrics-ui 通过。完整原型构建缺 @zxing/library，使用已有原型替换本轮两个 Music 宿主模块验证。未安装依赖。
- 5 个代码文件 Biome 格式和错误级检查通过，git diff --check 通过。

## 集成复验补记

- round2-hosts.log 的调用行 396 对应启动后首次 checkMembers。页面状态就绪不能保证测试读连接取锁成功。以独立线程持有临时库排他锁 250 毫秒，原连接在 prepare 复现 SQLITE_BUSY（5）。
- 仅为测试只读连接配置 SQLite timeout 3000 毫秒。短锁实验 287 毫秒通过，持续持锁实验约 4.53 秒仍抛出原错误。该参数不保证查询总耗时。未捕获错误或修改断言。
- 同一原型串行后台两轮通过，临时目录 recommendation-playlist-TbkpWG 和 recommendation-playlist-rWTKAe。系统歌单均为 6 → 4 → 3 → 3，自定义歌单和曲库均保留 6 首，负反馈为零。单文件格式、错误级检查与差异检查通过。
