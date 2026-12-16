# 固定动作兼容 Implementation Plan

**Goal** 让未安装或禁用提示词库的工具集继续使用已固定动作。
**Architecture** 在公共 reader 边界校验旧数组索引，执行时复用原有 UTF-8 读取器。
**Tech Stack** Node.js、ESM、node:test。
**Spec** [固定动作兼容设计](../specs/2026-12-12-prompt-action-reader-design.md)

## Global Constraints

从 8828086 在 codex/fitbay-prompts 顺序实施。仅用临时 profile，不启动桌面或改宿主、工具集、登记和个人资料。

## Review Focus

旧 ID、组件回调、索引损坏、目录转向和原文失效。检查列表不含路径或模板，读操作不写回。

### Task 1: 读取和校验

**Files** examples/component-host/prompt-actions.mjs、scripts/check-prompt-action-reader.mjs、scripts/check-prompts.mjs、docs/interfaces/prompt-actions.md。
**Interfaces** listActions() 和 resolveAction(id) 保持 v1 结果结构。

- [x] 编写临时样本，运行 node --test scripts/check-prompt-action-reader.mjs，确认安装检查和非法索引断言失败。
- [x] 去除安装探测，校验索引及目标，更新原专项中旧的 COMPONENT_ABSENT 断言。
- [x] 复跑专项，测量重复解析后的内存与活动资源，检查工具集和宿主依赖。
- [x] 核对文档、差异和提交范围，保留本地分支。

## 2026-12-12 验证与后续集成

首轮 6 组中 5 组按预期失败。补充硬链接索引、空目录重定向和 BOM 用例后分别复现。最终 Node 24.19.0 执行 `node --expose-gc --test scripts/check-prompt-action-reader.mjs`，11 组通过。三份脚本通过 Biome 格式和警告级检查。单独复制 reader 即可读取临时 profile。未安装或禁用通过旧回调和独立模块模拟，未操作真实安装。

256 KiB 原文，预热 20 轮后再顺序执行 200 轮列表和解析。两次 GC 后 heapUsed 从 6,842,952 到 6,920,280 字节，ArrayBuffer 均为 143,787 字节，RSS 从 56,328,192 到 61,849,600 字节，两次均无活动监视器或定时器。一次测试因系统内存分配失败中断，余量恢复后单进程和标准测试命令均通过。这是 Node 采样，无法推断整机节省量。

1. 先发布含新 reader 的工具集并验证升级。scripts/prepare-package.mjs 单独复制 prompt-actions.mjs，旧工具集仍会检查安装状态。components/toolkit/main.mjs 后续可移除 installed 回调、COMPONENT_ABSENT 兼容分支和旧缺组件提示，保留其他登记用途。components/toolkit/view.js 的截图及结果页按名称和 ID 注入按钮，沿用原筛选。当前无 UI 改动，未构建 Electron 原型或截图。
2. 总控确认兼容后再退出宿主入口。examples/component-host/main.mjs 的 configureSession 已按需导入 prompt-palette.mjs，keepRunning 为 false。核对 disposePrompts 调用和 prompt-palette.dispose 对窗口、快捷键、IPC、连接监视及 prompt-library.close 的释放。检查 component-view.mjs、启动参数、发现逻辑和窗口身份。避免启动编辑器才会省去视图和文件监视开销。
3. 核对 scripts/build-component-prototype.mjs 和 prepare-package.mjs 对 prompts、prompt-preload、prompt-library、file-browser、prompt-visuals、prompt-model 与 Archify 的复制和引用。prompt-visuals 静态导入工作流编译器，可延迟到阅读页生成时。移除打包副本只影响磁盘，不能直接计作常驻内存减少。
4. 核对 src/renderer/src/app 下的 layoutStorage、componentPrototype、FirstWorkspaceAction、WindowMenu、ComponentInstallSettings、WorkbenchUpdates，兼容旧 component-prompts 布局。同步审计 installed-products、product-updates、build-installers 和 build-offline-setup。保留共享 profile、动作索引、模型配置、阅读页与原文。切换前验证旧版升级、未安装提示词库时的截图及文字动作和关闭后的进程占用。
