# 工具集实用场景复查

分支 codex/fitbay-toolkit，起点 2bac2174。保持现有 Fluent 控件、用户授权目录和启动前复核。仅使用临时文件、虚构应用、模拟事件与系统接口，低内存串行运行。

- [x] 首次打开时尚无软件目录，安装后不用重开应用或手动刷新。只检测先前缺失的目录，避免监视用户父目录。
- [x] 核对安装名和文件名不同、在常见路径或可信便携目录内的产品。按安装名称可找到，保留同名不同路径。
- [x] 同名快捷方式改指向同目录的另一程序，或同路径文件被替换，刷新后须重新确认。
- [x] 核查开关、复制、预览与改名，补最影响使用的复现用例。记录边界与主线待验。

## 复现和修复

1. 快速启动 870c3a1。缺失目录无观察器，临时目录恢复后直接搜索仍命中零项。打开面板时借用原有轮询和搜索，每 3 秒最多补查一轮缺失的根，仅重扫已变化的来源。不向用户父目录扩展监听。重叠目录去重时曾丢弃安装名称，两个同名产品按登记名搜索均未命中。现在按最近的安装目录补充产品名称，两条都可找到且不重复扫描。快捷方式行显示目标文件名，刷新时按目标路径和文件身份摘要复核选择，原来会误启动第三次的回车现在要求重新选择。
2. 改名原本复用了读取文件的 64 MiB 限制，模拟 8 GiB 录屏首轮被拒。改名仅处理元数据，超限项不能转给内容工具。预览会标出并跳过不变项，其他同名冲突继续阻止执行。换选和停用使旧计划失效，每次移动前复核，途中停用沿用原有回滚逻辑。普通改名、配对改名分别检查开关。
3. 剪贴板处理曾允许过期对话框写入新内容，停用时也可回填。现在绑定本次读取编号，旧操作拒绝执行。独立工具集停用时立即撤销快照，停靠页每次操作复核共享设置，读到停用后撤销。未新增常驻监听。只在需要 Markdown 时转换 HTML。

## 轻量验证

Node 单进程堆上限 128 MiB，7 个改动脚本均通过语法和 Biome 格式、lint 检查。以下命令选中 98 项，全部通过。

```powershell
$env:NODE_OPTIONS='--max-old-space-size=128'
$env:WORKBENCH_TEST_BACKGROUND='1'
node --test --test-concurrency=1 --test-skip-pattern='packaged worker|Windows 选择器编译|隔离选择器|大目录超过 3000' scripts/check-toolkit-launcher.mjs scripts/check-launcher-view.mjs scripts/check-launcher-coverage.mjs scripts/check-launcher-watch.mjs scripts/check-launcher-windows.mjs scripts/check-toolkit-desktop.mjs scripts/check-launcher-scan.mjs scripts/check-toolkit-local-actions.mjs scripts/check-toolkit-native.mjs scripts/check-clipboard-history.mjs scripts/check-explorer-preview.mjs scripts/check-toolkit-qr.mjs scripts/check-toolkit-actions.mjs
```

程序目录与监听使用本工作树临时样本。系统登记、按键、剪贴板、文件移动、保存对话框和应用启动调用使用模拟数据。未运行打包、Electron、PowerShell 选择器进程和 3305 项目录压力用例。主线需验证全新 Windows 实装后的目录发现、非标准路径便携应用、窄窗中同名程序辨识、停靠和独立版剪贴板保存、真实大文件改名及失败回滚。范围外且没有快捷方式或登记信息的软件仍需手动添加可信目录。
