# FitBay 全应用体验复查 Implementation Plan

**Goal**　按日常使用路径发现和修复缺陷，让现有桌面组件更一致，Android Music 能升级试用。

**Architecture**　工作台根据专属桥接能力显示组件，独立编辑器共用宿主标题栏与主题。分组在已建工作树验证行为，再在开发分支集成。

**Tech Stack**　Electron、React、原生 DOM、SQLite、React Flow、Expo、Node、Playwright。

**Spec**　[本轮设计](../specs/2026-12-12-whole-app-review-design.md)

## 范围与风险

保留未提交的功能说明书。只在本地构建，不动个人数据、系统输入、安装状态或云权限。核对未安装组件、离线目录、丢失内容、覆盖失败、反复开关时资源释放。真实服务、原生鼠标和设备体验按条件单列。

### Task 1: 整体入口

- [x] 用隐藏窗口在旧版本复现只显示部分组件，验证缺少入口时的行为。
- [x] 调整 FirstWorkspaceAction 与宿主标题栏，复验快速开始、菜单、窗口复用、无网络与重启。

### Task 2: 素材库

- [x] 用 check-assets-ui.mjs 和临时文件复现标注中断、重复请求与窄窗问题。
- [x] 修改 components/assets 和公共样式，验证搜索、分页、连续标注、异常恢复与目录撤销。

### Task 3: Workflow

- [x] 用 check-workflow-ui-browser.mjs 复现小窗缩放、结果反馈、草稿和误删问题。
- [x] 修改 components/workflow，复验双分支、本地状态、撤销重做、键盘、拖动、错误路径与多尺寸截图。

### Task 4: 各组独立走查

- [x] 集成工作台生命周期和前端、工具集、桌面及手机 Music、素材索引和工作流引擎的已复现问题。逐项审查提交并运行专项测试。
- [x] 复查真实入口、长列表和资源占用，推动后续修复。不得将模拟数据当作实机结论。

### Task 5: 合并验收

- [x] 在主工作区执行适用的静态检查、构建、交互、专项与隐藏窗口回归。从实际候选目录复核组件。
- [x] 校验本地 Windows 包与 Android 安装包，保留旧包。整理试用入口、截图、限制和文档并回读。

## 2026-12-13 本地验收记录

交付代码为 `236bfc8c`，基线 `2bac2174`。保留原安装版、旧测试包和已有的功能说明书改动。没有发布、推送、代装或上传构建。试用目录相对于仓库上一级的 FitBay 文件夹。

| 入口                                                          | 使用方式                                                                                               |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `release/windows/FitBay-Candidate-236bfc8c-win-x64.zip`       | Windows x64，解压全部内容并打开根目录 FitBay.exe，使用独立资料目录。含 Music、工具集、素材库和工作流。 |
| `release/windows/FitBay-Toolkit-Setup-0.2.8-236bfc8c-x64.exe` | 单独的工具集试装包。体验完整工作台时不必安装。                                                         |
| `release/mobile/FitBay-Music-0.1.2-arm64.apk`                 | Android ARM64 本地测试签名。包名和签名证书与 0.1.1 一致，版本号已递增。                                |
| `release/试用指南-236bfc8c/index.html`                        | 本地操作图解，22 张程序截图。360、780、1280 像素宽度实测加载、放大、关闭和横向溢出。                   |

### 按使用路径验证

- **工作台**　打包后省略启动模式参数，直接打开四个入口。旧版宽窗中三个入口在第一行，第四个换行。修复后 720、400、210 像素分别显示四列、两列、一列。素材库和工作流沿用工作台标题栏与主题。
- **工具集**　从 19 行工具中搜索，逐项开关覆盖 20 个设置项，截图翻译与截图同一行。桌面环境使用隐藏窗口和临时资料。已试文件及目录选择、结果筛选、热键开关与取消、文本和媒体预览、按词查剪贴板历史、Markdown 转换、截图标注和取色、二维码离线识别。临时目录变化使用 Windows 真实文件事件，目录和进程列表使用测试数据。
- **批处理**　重命名按选择顺序预览，确认前复核文件是否被替换，冲突时回滚。对比支持多行和行内高亮，图片可滑动、并排、叠加。长图与 PDF 在导出前等待各图解码，损坏样本被拦截，正常样本生成两页并含两幅图。图片处理在输入和写入时重新核对工具开关和文件批次。
- **压缩实测**　原先 5.6 KB 的 PNG 导出 JPEG 后增至 7.3 KB。按需压缩现在逐字节保留达标图，另一张 1.9 MB 的图片在 250 KB 目标下输出 194.7 KB。后台小图异步编码曾遇到约一秒的回调等待。改用有像素上限的直接编码后，样本单次编码耗时 1 到 5 毫秒，1 KB 目标得到 1,011 字节。大图继续异步编码。只代表本机样本。
- **Music**　模拟推荐、版本分组、翻唱筛选、多选、取消、手动确认下载、保留副本歌词和队列失败接续。2,500 首模拟队列首批渲染 100 首，可以继续加载。手机端 91 项测试包括授权、拒绝、字节比对、停止共享及离线导入。当前仅从电脑向手机传曲库、歌单和选定音频，未传歌词，不需要账号。
- **素材库与工作流**　900 × 560 和 1280 × 790 界面均走查。素材缩略图请求峰值 4，复核连续标注、排序、目录断开与恢复。工作流验证键盘连线、条件分支、本地试跑、清除失效结果、撤销重做和重启恢复，未连接外部服务。
- **内存**　空白隔离资料冷启动五次，在工作台加载后等待 1.5 秒采样。四个 Electron 进程合计私有内存为 260640、275176、278256、280088、276152 KiB，中位数 269.7 MiB。主进程中位数 59.7 MiB。五次均未提前加载 Music。另测三轮打开、后台保留、恢复和停止，窗口数、视图数和监听器回到基线。不是长时播放、日常安装版或进程工作集数据。

### 复验入口

- `npm.cmd run check` 通过，生产与开发模式各 17 项交互。执行 `npm.cmd run build:prototype` 后运行 `npm.cmd run check:prototype`。一次中间构建测试中，模拟停靠预览等待超过 5 秒，最终整套复测和两次单独运行 `check-builtin-modules.mjs` 均通过，未稳定复现。真实桌面拖窗待验。
- `npm.cmd run build:prototype -- --windows-candidate` 后运行 `node scripts/build-windows-candidate.mjs --verify <目录>`、`node scripts/check-candidate-hidden.mjs <目录>`。候选目录清单、压缩包完整性及三份交付件的 SHA256 均通过。另将交付的 ZIP 解压到新目录，重新启动工作台，复核四个入口和工具集实际文件导出。工具集额外以候选版和安装包解包目录中的可执行文件运行 `scripts/check-toolkit-workflows.mjs`。
- 工具集、剪贴板、启动器及 Windows 打包检查合计 111 项通过。另跑 `check-toolkit-native-journey`、`check-toolkit-launcher-owners-journey`、`check-screen-tools-ui`、`check-toolkit-desktop-hidden`、`check-toolkit-qr-hidden`、`check-toolkit-navigation` 和 `check-toolkit-clipboard-view`。脚本均在 `scripts` 下，后缀为 `.mjs`。
- `npm.cmd --prefix mobile test` 和 `npm.cmd --prefix mobile run typecheck` 通过。安卓包已核对签名、版本、资源和对齐。手机单独的真机试听、扫码配对、后台播放与跨设备传输待验。iOS 仅导出资源，未签名。
- Windows 未签名，未验证安装卸载、跨电脑、真实全局按键、前台置顶和点击高亮、个人剪贴板、真实音源、付费翻译或真实 Word 转换。截图、按键、剪贴板与文件选择器使用合成样例或进程内模拟，未控制真实鼠标键盘。

### 参考验证与清理

在隔离目录调用 [QuickLook 4.6.0](https://github.com/QL-Win/QuickLook/releases/tag/4.6.0) 图片与文本插件，验证无扩展名、中文编码和照片方向。使用 [Ditto 3.25.113.0](https://github.com/sabrogden/Ditto/releases/tag/3.25.113.0) 搜索扩展与临时 SQLite 测试查询。没有接管资源管理器或系统剪贴板。用 [WinMerge](https://manual.winmerge.org/en/Command_line.html) 比对文本报告，用本机 [ImageMagick](https://imagemagick.org/script/command-line-options.php#resize) 核对等比尺寸。[PowerToys Run](https://learn.microsoft.com/en-us/windows/powertoys/run) 参考公开说明和代码。临时下载已清除，没有卸载已有工具。

已回读飞书开发页和手机页。
