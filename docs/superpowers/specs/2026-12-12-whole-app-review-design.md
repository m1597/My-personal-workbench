# FitBay 日常使用走查与跨组件一致性

基线为 `2bac2174`。桌面端以 [Music、工具集与工作台现行设计](../../设计规范.md)为准。手机只做 Music，保留 Android 优先和暂缓 iPhone 签名的安排。

## 用户操作与取舍

- 进入工作台即能看见当前构建可用的组件。快速开始与组件菜单都能打开素材库和工作流，关闭再开恢复内容，避免打开重复窗口。不让未包含组件的安装版出现无效入口。
- 独立窗口保留各自的编辑面积、隔离会话、系统窗口按钮和离线限制。复用工作台的 40px 标题栏和材质，沿用 Music 的导航和搜索样式、工具集的操作行和图标。统一键盘焦点、滚动条、弹层、错误提示和高对比度回退。短期保留独立窗口，不把独立编辑器嵌入停靠区。
- 素材库优先让用户看到作品。整理时能连续加标签、收藏、调整评分，保留当前位置。文件名、路径或标签很长时仍能访问操作。区分离线、缺失和筛选无结果，明确如何恢复。检查重复读取、缩略图失效和索引规模。
- Workflow 优先让流程图在窄窗口也可读、可编辑，设置和试跑反馈按任务让出空间。可撤销误删，运行结果显示最后输出和实际经过的分支，修改后清掉过期结果。保留本地草稿、空白流程、损坏草稿保护，暂不接服务。
- 桌面 Music 走查推荐、同曲版本、翻唱、勾选和批量下载，Android Music 走查队列、导入与重复同步。工具集覆盖安装名称、软件更新、用户指定目录与常用工具。工作台覆盖首次进入、停靠与恢复、闲置资源。各处先用可复现问题决定修改内容。
- 用模拟数据和隔离 profile 复查。无须新增系统常驻服务、账号、遥测或运行时依赖。原始文件和现有安装版保持不变。

## 参考与工具

复用项目里的 [Impeccable](https://github.com/pbakaus/impeccable)、React 性能技能、既有 [Playwright](https://github.com/microsoft/playwright) 测试和 CLI。评估过 [Playwright MCP](https://github.com/microsoft/playwright-mcp)，本轮隐藏 Electron 需要注入临时 profile 和模拟文件选择器，直接复用现有测试入口。界面取舍参考 [Windows 应用指南](https://learn.microsoft.com/en-us/windows/apps/get-started/best-practices)、[React Flow 无障碍](https://reactflow.dev/learn/advanced-use/accessibility)和 [TagStudio 的使用说明](https://github.com/TagStudioDev/TagStudio/blob/main/docs/usage.md)。只借鉴操作方式。沿用已锁定依赖和许可清单。
