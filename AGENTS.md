# FitBay 协作入口

用简体中文。在这个仓库开始会话时先读 [using-superpowers](.agents/skills/using-superpowers/SKILL.md) 和 [Codex 适配](.agents/skills/using-superpowers/references/codex-tools.md)。按任务加载 [对应技能](.agents/skills/说明.md)，工具列表未刷新时直接读仓库内的 SKILL.md。用户明确要求和项目约束优先。

## 开工与续做

- 先查 `git status --short --branch`、`git rev-parse --show-toplevel`、`git branch --show-current`。保留已有改动，核对本次基线、入口、预期和验收方式。新分支用 `codex/` 前缀。
- 产品现状看[功能说明书](docs/FitBay功能说明书.md)，版本差异与待验项看[需求与规划](docs/需求与规划.md)。续做时读指定设计、计划、执行记录和实际 diff。历史记录仅作参考，按本次确认的范围开工。
- 默认在当前会话完成一项需求。仅讨论时不写实现、不派发。按[开发流程](docs/开发流程.md)决定是否隔离工作区、拆任务或请人独立审查。

## 按任务选择流程

- 新平台、新组件或大改动先按[开发流程](docs/开发流程.md#大改动前按需求选工具)在线调研相关 Skill、MCP、CLI 和成熟开源项目，按需选用。同步飞书时区分规划和已交付功能，清理失效参考记录并保留必要的许可与来源。
- 新功能或行为调整用 `brainstorming` 核对现状和取舍。实质性方案确认后用 `writing-plans`，获准实施后按 `executing-plans` 逐项执行。设计和计划放在 [docs/superpowers](docs/superpowers/README.md)。
- 缺陷先用 `systematic-debugging` 复现并定位原因。功能和修复都按 `test-driven-development` 先看测试因预期原因失败，再最小实现、复测、重构。纯文档核对事实、路径和链接。
- 审查先比对需求，再检查质量和回归。收到意见先核实。交付前用 `verification-before-completion` 运行适用检查，记录实际结果、缺口与提交。收尾用 `finishing-a-development-branch`，默认保留本地分支。

## FitBay 边界

- 复用 [Fluent 深色界面与公共控件](docs/设计规范.md)。[主进程](docs/架构说明.md)校验专用 preload 接口输入，禁止通用 IPC、任意系统操作或暴露凭据。按[数据与交付](docs/数据与交付.md)保护个人素材和设置。
- Windows 测试后台静音，使用隔离 profile 和临时文件，不弹控制台、不抢焦点、不动真实鼠标键盘。前台体验、真实付费调用、安装卸载、外部同步需有对应授权。模拟结果单列。
- 只暂存和提交本事项。禁止破坏性 Git 操作，未经授权不推送、不发布、不改全局配置、远程设置或云权限。
