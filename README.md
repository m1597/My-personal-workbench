<p align="center">
  <img src="src/renderer/public/fitbay.png" width="76" alt="FitBay 图标">
</p>

<h1 align="center">FitBay 个人创作工作台</h1>

<p align="center">把音乐、素材和常用工具放在同一个桌面，按自己的工作习惯排布窗口。</p>

<p align="center">
  <a href="https://github.com/m1597/My-personal-workbench/releases/latest">下载 Windows 版</a> ·
  <a href="docs/FitBay功能说明书.md">使用手册</a> ·
  <a href="docs/需求与规划.md">开发进度</a> ·
  <a href="mobile/README.md">手机端 Music</a>
</p>

![FitBay 创作工作台](docs/images/fitbay-manual-cover.png)

做一张海报时，可以把参考图放在左侧，右侧留给截图、取色和图片处理，底部只保留音乐播放栏。需要更多空间时，把组件拖到独立窗口；回到工作台时，再把它停靠到原来的位置。FitBay 会记住上次的布局。

## 选择版本

| 想做什么                         | 从哪里开始                                                                                                                                                               |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 第一次体验工作台                 | [下载 v0.2.8 工作台安装包](https://github.com/m1597/My-personal-workbench/releases/download/v0.2.8/FitBay-Workbench-Setup-0.2.8-x64.exe)，在设置的「组件管理」中按需补装 |
| 离线安装或一次装齐               | [下载 v0.2.8 整合安装包](https://github.com/m1597/My-personal-workbench/releases/download/v0.2.8/FitBay-Offline-Setup-0.2.8-x64.exe)，勾选需要的组件                     |
| 单独安装 Music、提示词库或工具集 | 在 [v0.2.8 发行页](https://github.com/m1597/My-personal-workbench/releases/tag/v0.2.8) 选择 Music、Prompts 或 Toolkit，可用同页的 `SHA256SUMS.txt` 核对下载文件          |
| 试用素材库和工作流               | 使用本仓库的桌面开发版。两项功能尚未包含在 v0.2.8 安装包中                                                                                                               |

正式安装包面向 **Windows x64**。开发构建也可能显示 0.2.8，核对功能前请查看「组件管理与更新」里是否标有「产品开发构建」。

## 工作台里有什么

| 模块             | 可以尝试的操作                                                                                                                                         | 当前范围                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| 工作台           | 拖动标签到边缘分屏，拖回标签栏合并。在「窗口 → 布局」保存常用排列                                                                                      | 桌面                                      |
| Music            | 添加本地音乐文件夹，导入歌单，查看歌词，切换到精简播放栏。可选装[音乐插件](https://github.com/m1597/My-personal-workbench/blob/main/plugins/README.md) | 桌面，另有独立手机端                      |
| Toolkit 工具集   | 在 Windows 上按 `Ctrl+Alt+S` 框选截图、`Ctrl+Alt+T` 处理划词、`Ctrl+Alt+C` 取色。开发版还支持图片压缩和批量改名                                        | 桌面                                      |
| Assets 素材库    | 关联本地文件夹，按标签查找、收藏、评分，筛出还没整理的素材。原文件留在原目录                                                                           | 桌面开发版                                |
| Workflow 自动化  | 在画布上连接文本处理和条件节点，试跑并检查每一步的输出                                                                                                 | 桌面开发版                                |
| Prompts 提示词库 | 收藏、检索和阅读提示词。仓库保留兼容代码                                                                                                               | v0.2.8 可安装，近期桌面试用包已移除该入口 |

<details>
<summary>查看桌面分屏示例（包含旧版提示词库）</summary>

![Music、工具集和提示词库并排停靠在工作台](docs/images/integration-desktop-1122/four.png)

</details>

### 用一个例子看懂 Workflow

在开发版打开「组件 → Workflow 自动化」，点击「试跑」。示例会给输入加上前缀，再检查文本里是否包含「发布」。

| 起始文本     | 处理结果            | 经过的输出节点 |
| ------------ | ------------------- | -------------- |
| 发布新品海报 | 待办 · 发布新品海报 | 加入发布清单   |
| 整理草稿     | 待办 · 整理草稿     | 留作草稿       |

这条示例只在本地处理文本，不会实际发布内容。可以在[示例画布](components/workflow/model.mjs)中修改节点，也可以直接阅读[执行逻辑](components/workflow/engine.mjs)。

### 在手机上听歌

手机端只提供独立的 Music 播放器。Android 0.1.2 已有本地试用构建，可在局域网接收电脑端歌单和授权音频。手机上的改动不会写回电脑。Android 真机验收与 iPhone 签名安装仍待完成，详见[手机端说明](mobile/README.md)。

## 本地开发

桌面端使用 Electron、React、TypeScript、Vite 和 Dockview。使用 [Node.js 24.19.0](.node-version) 和 [npm 11.17.0](package.json)，在仓库根目录执行以下命令。首次安装会下载 Electron。

```bash
npm ci
npm ci --prefix components/workflow --ignore-scripts --include=dev
npm run doctor
```

| 目的                   | 命令                                                       | 验证范围                                                                                   |
| ---------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 在 Linux 上先看界面    | `npm run dev:web`                                          | 打开 [本地预览](http://127.0.0.1:5173)，仅渲染前端，不能验证原生窗口、系统快捷键或桌面桥接 |
| 启动 Electron 开发窗口 | `npm run dev`                                              | 工作台主窗口和渲染进程                                                                     |
| 验证组件原型           | `npm run build:prototype` 后运行 `npm run check:prototype` | 独立窗口、组件停靠及布局恢复                                                               |
| 提交前检查             | `npm run check`                                            | 环境、代码质量、类型、构建和交互。完整检查使用 Windows 环境                                |

### 在 Arch Linux 上快速检查

只想理解工作流或素材库时，可以直接运行下面的模型和接口测试，无需启动 Electron。完整桌面功能、Windows 安装和升级仍要在对应平台验证。

```bash
node --test scripts/check-workflow-engine.mjs scripts/check-workflow-ui.mjs
node --test scripts/check-assets-library.mjs scripts/check-assets-bridge.mjs
```

## 从哪里读代码

| 目标                             | 入口                                                                                                       |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 了解做到了哪里、哪些功能还要验证 | [需求与规划](docs/需求与规划.md) · [全应用验收记录](docs/superpowers/plans/2026-12-12-whole-app-review.md) |
| 找工作台窗口和布局               | [主进程](src/main/index.ts) · [工作台界面](src/renderer/src/app/App.tsx) · [架构说明](docs/架构说明.md)    |
| 修改组件                         | [桌面组件](components/) · [公共宿主](examples/component-host/) · [组件开发](docs/组件开发.md)              |
| 了解素材库和工作流边界           | [素材管理与工作流规划](docs/素材管理与工作流规划.md)                                                       |
| 做界面或交互改动                 | [设计规范](docs/设计规范.md) · [开发流程](docs/开发流程.md)                                                |
| 管理本地资料与依赖               | [数据与交付](docs/数据与交付.md) · [第三方来源](docs/第三方来源.md)                                        |

**数据与隐私**　工作区布局、曲库、素材索引和个人配置需要单独备份。在线音源、翻译和 AI 推荐可能向用户选定的服务发送内容。请按需配置服务，勿将密钥、私人素材或本地数据库提交到仓库。

项目采用 [MIT 许可](LICENSE)。第三方组件和资源遵循各自的许可证。
