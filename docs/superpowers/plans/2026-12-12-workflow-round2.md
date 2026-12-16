# Workflow 通用画布 Implementation Plan

> 使用 executing-plans 在 codex/fitbay-workflow 逐项执行。基线 a18f5db。

**目标** 依据本轮授权交付独立离线画布，覆盖手动触发、文本处理、条件和输出。旧模板规划已由本轮要求替代。

**架构** React Flow 受控图只保存业务字段，localStorage 单草稿允许未接完的图。运行时交给同目录 engine.mjs 的 runWorkflow，步骤和错误只留内存。宿主只需安装子项目依赖并调用 buildWorkflow(outDir)。

**选型** 参考 [n8n 连线](https://docs.n8n.io/workflows/components/connections/)和[手动执行](https://docs.n8n.io/workflows/executions/manual-partial-and-production-executions/)，不引入其代码或服务。[xyflow](https://github.com/xyflow/xyflow) MIT 提供拖动、缩放、端口与选择，比自行维护 SVG 命中和键盘操作合适。用 esbuild 打包经典脚本与本地 CSS，分发依赖许可。沿用仓库 Playwright 做隐藏验证，无需额外安装 [CLI、Skill 或 MCP](https://github.com/microsoft/playwright-cli)。

## 执行与审查

- [x] scripts/check-workflow-ui.mjs 先验证示例、连线约束、草稿和异常，再实现 components/workflow/model.mjs。检查合流和未完成图。
- [x] scripts/check-workflow-ui-browser.mjs 先验证离线构建和编辑闭环，再补 scripts/build-workflow.mjs、页面和样式。检查 CSP、分支高亮、失败定位与删除。
- [x] 隔离 Chromium 复测，记录结果与缺口。只提交前端文件，不动引擎、根清单、宿主。

## 交付记录

- bb6117d 引入独立子项目、模型和两组 Node 测试。先观察到缺少 model.mjs 的失败，实现后 2/2 通过。
- f332678 实现页面、构建及浏览器验收，联用同分支 362a578 引擎。用 npm ci --prefix components/workflow --ignore-scripts --include=dev 准备子项目。scripts/build-workflow.mjs 导出的 buildWorkflow(outDir) 写入 index.html、workflow.js、workflow.css、THIRD-PARTY-NOTICES.txt。页面只读同层脚本和样式，禁止连接和子框架。
- 浏览器脚本先因缺少构建入口失败，之后实测方向键微调未落盘。改为在位置变更结束时存储，拖动、模拟方向键及刷新复测通过。草稿按浏览器存储区保存一份，读取失败暂停写入，显式确认后才覆盖。
- node --test scripts/check-workflow-ui.mjs、局部 Biome check 六文件及 git diff --cached --check 通过。通过串行门运行 node scripts/check-workflow-ui-browser.mjs，NODE_PATH 指向主工作区已有依赖。默认 Chromium 1254 缺失，WORKFLOW_CHROMIUM 指向已有的 1259 headless shell。离线临时上下文验证 file:// 加载、许可、两条分支、错误提示、平移缩放、新建、拖线和点击连线、删除、恢复及损坏保护，覆盖 1280×760 与 960×600。仅用浏览器内模拟事件，无真实桌面输入。
- 待宿主验收 Electron 沙箱加载、重启后同一持久化分区恢复、打包路径与缓存。未运行全仓检查，未调用真实服务。

## 集成修复

主工作区已补充开发版菜单、隔离窗口与重启验收。修复切换为无参数操作后仍校验隐藏值的问题。一次原型构建出现 Windows 1455，调整为先构建画布、按需导入图标，并在构建后关闭 esbuild 服务。开发启动检查宿主文件、页面、脚本、样式及许可。

在真实的后台 Electron 中从「组件」启动，验证示例「是」路径，输入「整理草稿」后完全退出并以同一个临时配置重启，确认文本恢复及「否」路径。无首页预加载、重复窗口或真实服务调用。缺少产物、外部请求、其他窗口调用及通知权限均有拒绝测试。浏览器交互、78 项跨组件专项和 npm run check（两套各 17 项交互）通过。当前仅为本地开发版，未制作安装包。

基于 a29f430 复现根 lint:dropdown 在 app.jsx 第 91 行拒绝原生下拉框。新增浏览器断言先得到 0 个单选项，预期 5 个。改用带组名的 Fluent 风格单选按钮，960×600 逐项检查五种处理和三种判断、面板与标签无水平溢出、参数显隐、命中路径和刷新恢复。隐藏 Chromium 1259、两组 Node 测试、根 npm.cmd run lint:dropdown、变更三文件 Biome format 与 lint --error-on-warnings、git diff --check 均通过。根检查临时借用主工作区现有依赖，检查后移除目录链接。构建脚本和依赖未变。
