# 设计和计划怎么写

[开发流程](../开发流程.md) · [设计技能](../../.agents/skills/brainstorming/SKILL.md) · [计划技能](../../.agents/skills/writing-plans/SKILL.md) · [顺序执行](../../.agents/skills/executing-plans/SKILL.md)

一项行为变更使用同一主题名。设计写清用户能体验到什么，计划写清怎么改和怎么证明。把用户确认过的结论放回设计，便于换会话续做。只讨论的想法、历史待验项不自动转为开发计划。

- 设计保存在 [specs](specs/README.md)，命名为 `YYYY-MM-DD-主题-design.md`。
- 计划保存在 [plans](plans/README.md)，命名为 `YYYY-MM-DD-主题.md`。用仓库相对路径引用设计。
- 执行中把未完成项留在计划里。临时任务摘要、测试日志和进度留在本地 `.superpowers/sdd/`。跨工作区交接前，把必要的提交、验证、限制和下一步写回计划。
- 在 Windows 用 Git Bash 调用上游 Bash 脚本。PowerShell 传参时分别传脚本、计划路径和任务编号。正文可用中文，保留英文 `### Task 1: 标题` 便于提取任务。
