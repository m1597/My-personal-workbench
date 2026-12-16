# FitBay

## Linux 开发

本分支是桌面开发版的源码快照。使用 Node.js 24.19.0 和 npm 11.17.0，在仓库根目录运行下列命令。

```bash
npm ci
npm ci --prefix components/workflow
npm run dev:web
```

浏览器打开 http://127.0.0.1:5173 查看工作台前端。此入口不加载 Electron 原生组件。手机音乐应用单独运行 `npm ci --prefix mobile` 和 `npm test --prefix mobile`。Windows 原生工具和安装脚本仍需 Windows 验证。

## Windows 历史安装版

**[仅安装 FitBay 工作台](https://github.com/m1597/My-personal-workbench/releases/download/v0.2.4/FitBay-Workbench-Setup-0.2.4-x64.exe)** · **[下载整合离线安装包](https://github.com/m1597/My-personal-workbench/releases/download/v0.2.4/FitBay-Offline-Setup-0.2.4-x64.exe)**

仅工作台安装包适合在线使用。安装后打开右上角设置，在「组件管理」中按需下载安装 Music、提示词库和工具集。整合离线安装包内含工作台和这三个组件的完整安装程序，工作台必装，其余三项按需勾选。

首次安装只选一次 FitBay 根目录，组件分别放在 Music、Prompts 和 Toolkit 子目录。以后单独补装会识别工作台位置，已有组件覆盖升级沿用登记目录。桌面只创建工作台快捷方式。[正式发行版与 SHA-256 清单](https://github.com/m1597/My-personal-workbench/releases/latest)

本地优先的个人创作工作台。目前实现真实组件的拖拽、停靠、分组、缩放、关闭重开、最大化与布局恢复。

技术栈：Electron + React + TypeScript + Vite，Dockview 布局。视觉为微软 Fluent 磨砂玻璃，固定深色；中文优先本机 HarmonyOS Sans SC，回退微软雅黑 UI。记住上次布局；首次启动使用空工作区，全部关闭的空工作区也会保留。

## 组件产品方向（已确认公共宿主方案 B）

工作台与音乐/资产等组件分别安装，组件可独立启动，也可接入工作台停靠与分离。方案见 [组件框架设计](docs/组件框架设计.md)。工作台和第一方 Music 分别提供 Windows x64 安装器，第三方组件接入仍在规划中。

## 开始开发

本项目使用 [Superpowers](https://github.com/obra/superpowers)。在一个项目会话里说明想改的入口、目前表现与期望结果。先看[开发流程](docs/开发流程.md)和[版本差异与待验项](docs/需求与规划.md)。[项目技能](.agents/skills/说明.md)随仓库提供，无需另装全局插件。

已验证 Windows、Node **24.19.0**、npm **11.17.0**。在仓库目录执行：

```powershell
npm ci
npm ci --prefix components/workflow --ignore-scripts --include=dev
npm run doctor
npm run check
npm run dev
```

npm ci 按锁文件安装，通过项目 postinstall 下载 Electron，不安装全局工具。自动检查在后台运行，不抢占桌面。已可生成 Windows x64 本地试用安装包。

| 命令                          | 用途                                             |
| ----------------------------- | ------------------------------------------------ |
| npm run doctor                | 只读检查版本、依赖、锁文件和必要配置             |
| npm run dev                   | 启动桌面开发窗口                                 |
| npm run dev:web               | 浏览器预览，http://127.0.0.1:5173，无系统桥接    |
| npm run format / format:check | 写回格式 / 只检查格式                            |
| npm run lint / typecheck      | 静态 / strict 类型检查，含测试和构建配置         |
| npm run build                 | 类型检查并构建至 out/                            |
| npm start                     | electron-vite preview 构建后启动桌面程序         |
| npm test                      | 构建并执行发布、开发两套 Electron 交互测试       |
| npm run check                 | 环境、格式、静态、类型、构建、平台和两套交互测试 |

统一检查失败时先看第一个报错。组件专项、桌面实机和安装升级按影响范围另验。

## 文档入口

- [FitBay 功能说明书](docs/FitBay功能说明书.md)：工作台、Music、提示词库和工具集的功能入口、使用条件和预期结果。
- [需求与规划](docs/需求与规划.md)：已确认、候选与待办。
- [架构说明](docs/架构说明.md)：目录、调用关系与权限边界。
- [开发流程](docs/开发流程.md)：从需求、设计、计划到验证和本地交付。
- [设计规范](docs/设计规范.md)：设计参数与交互状态。
- [视觉验收与社区评估](docs/视觉验收与社区评估.md)：后台截图、DPI 模拟、skill 和组件边界。
- [技术决策](docs/技术决策.md)：选择、取舍与历史。
- [Superpowers 设计与计划](docs/superpowers/README.md)记录行为变更和续做进度。
- [任务记录](docs/任务记录.md)：验收证据与提交。
- [数据与交付](docs/数据与交付.md)：存放、备份、更新与未来发布。
- [第三方来源](docs/第三方来源.md)：实际复用与许可证。
- [AGENTS.md](AGENTS.md)：AI 协作执行约定。

## Assets 素材库

从电脑开发版 `FitBay.cmd` 打开「组件 → Assets 素材库」。点「添加文件夹」选择一个本地素材目录，按名称或标签搜索，通过「未标注」找出待整理的素材。点卡片可收藏、评分、编辑标签或定位原件。拖出卡片会把原文件交给目标软件。

文件保留在原目录，标注存在当前开发配置的 `assets.sqlite`。文件夹内容变化或硬盘重新连接后点「刷新文件夹」。在左侧选中文件夹，点击刷新旁的「移出素材库」并确认，会清除这个目录的索引和标注，硬盘文件保留。手机端仅提供 Music。

## Workflow 自动化

开发版用 `FitBay.cmd` 打开「组件 → Workflow 自动化」。点「试跑」看示例经过哪些节点，再把手动触发的「起始文本」改成「整理草稿」重跑。可直接拖动节点和连线，修改会自动保存到当前开发配置。首版只处理本地文本。见[工作流说明](docs/素材管理与工作流规划.md)。

## 工具集

从「组件 → 工具集」打开停靠面板，或双击 `scripts/open-toolkit.cmd` 独立运行。默认 `Ctrl+Alt+S` 框选，`Ctrl+Alt+T` 读取当前应用选中的文字。工具集设置可分别启停工具、更换快捷键，并为翻译与文字问答、视觉问答选择各自的服务。工作台「全局设置 → API 与模型」可编辑同一份配置。关闭窗口后可从系统托盘重新打开或退出。[截图与划词验收](docs/changes/2026-11-20-desktop-toolkit.md)

首页保留屏幕截图、划词助手和屏幕取色。框选后点「标注」，可用铅笔画线并直接复制或保存。默认 `Ctrl+Alt+C` 唤出取色，点选后复制十六进制色值；可在设置中单独录制和恢复组合键。文件库多选后的改名、改尺寸仍从文件库进入。

## 当前工作区

拖动标签到面板边缘分屏，到标签栏合并；拖动分隔线缩放。「窗口」菜单重新打开模块，「窗口 → 布局」可命名保存当前排列、更新或切换快照、指定或还原默认布局。再次启动会恢复最后使用的工作区，包括全部标签关闭的情况。

![深色实际渲染截图](docs/images/workbench.png)

这是后台真实 Electron 渲染的工作台预览；原生 Acrylic 随 Windows 设置和桌面背景变化。

SQLite 和媒体播放当前用于第一方Music组件。Git 只备份已提交源码与文档，私人素材、Electron 设置和被忽略数据需要单独备份。

## Windows 安装包

运行 `npm run dist:win` 后，`dist/installers/` 内有五个 Windows x64 安装程序。文件名中的 Workbench 表示仅工作台，Offline 表示整合离线安装包，Music、Prompts、Toolkit 各对应一个可独立补装的组件。随包的 `SHA256SUMS.txt` 列出每个文件的摘要。

在「Music → 设置 → 插件」单独下载安装波形与片段试听、歌曲标签与封面整理或智能歌单。安装后点「打开」，以后可从「扩展」进入。歌曲过渡插件在同一页选择本地安装包。卸载保留标记和规则。[公开插件与校验值](https://github.com/m1597/My-personal-workbench/releases/tag/music-v1.0.0)

## 独立组件原型

已实现隔离的公共宿主与 Fluent React 示例，支持系统标题栏拖入预览吸附、Dockview 标签拖出分离。运行 `npm run build:prototype` 后执行 `npm run check:prototype`，自动使用独立 profile 在后台验证；不打开日常工作区。详见 [组件开发与验证](docs/组件开发.md)。此开发入口使用项目的 Electron 运行时，Windows 安装版自带运行时。

## 桌面双击启动

本机桌面的“FitBay”快捷方式直接打开日常工作台。双击原有的“打开个人工作台.cmd”可按数字键选择入口：

- **1 日常工作台**（5 秒后默认）。沿用 `local/desktop-profile` 和已保存布局。

- **7 Music**。可传 `--music` 独立启动，也可从工作台的「组件 → Music」启动或关闭音乐。Music 顶部可以收起为播放栏或隐藏到后台。点播放栏右侧的展开按钮，或在「组件」菜单中打开 Music，可恢复完整界面并继续当前播放。首次打开和再次进入都会直接显示工作页面。右上角的「音乐帮助」问号提供按问题展开的操作说明。到「音乐设置 → 本地曲库」点「添加文件夹」或「添加文件」索引音乐；在列表中单击选中，双击歌曲开始播放。曲库、歌单、找歌和歌手共用底部播放器。

手动验收从项目目录运行 `scripts\open-workbench.cmd --manual`，菜单相同，布局写入 `tmp/manual-builtin-windows/profile`。每次打开验收菜单都使用这个参数。

桌面的 `FitBay.cmd` 启动本机开发版。集成目录固定为 `~/Projects/FitBay/workbench`，分支为 `codex/desktop-development`。各组交付的提交合入这里后，关闭旧窗口并重新双击。入口会检查当前提交及开发源码，有变化时先运行 `npm run build:prototype`，构建成功后沿用原有布局启动。`FitBay.cmd --check` 检查构建，`FitBay.cmd --verify-desktop` 使用独立的临时配置在后台打开验收窗口。

在「··· → 音乐设置」导入洛雪兼容 JS 源并选择下载目录。在「找歌」侧栏选择「普通搜索」，输入歌名、艺人或关键词并按回车。每个录音版本都可直接播放、加入歌单或下载。主动下载后文件进入指定目录并加入本地曲库。支持从[音源目录](docs/音乐源目录与MCP.md)勾选导入并切换活动源。播放器的队列按钮可查看接下来的歌曲，右键曲目可插播或追加。见[洛雪音乐源](docs/组件开发.md#洛雪音乐源)。

在「找歌」侧栏选择「AI 推荐」，可在「歌曲」选择本次参考的本地文件夹、自建歌单及收藏，也可在「公开歌单」描述想听的歌单。歌曲推荐默认使用 DeepSeek，也支持 OpenAI、Claude 和 Gemini。首次点击「生成推荐」时选一个下载目录，选定后会继续本次生成。取消会保留输入。之后可到设置里更换目录和首选音质。输入今天的听歌偏好后，Music 查找曲库以外的作品，将可永久保存、版本明确的完整录音下载并加入「歌曲推荐」歌单。直接键入目标首数（默认五首），Music 自动补推并仅展示成功入库的新歌，排除曾推荐过的歌曲。点「播放本次推荐」即可播放已经下载的录音，剩余下载继续进行。点「终止本次推荐」会停止当前请求，保留已入库歌曲。下载失败时点「查看详情」可核对平台和音源。详见[模型推荐](docs/组件开发.md#模型推荐)。
