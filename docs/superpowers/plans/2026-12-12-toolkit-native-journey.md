# 快速预览与剪贴板历史实用走查

基线 0981a9a8，分支 codex/fitbay-toolkit。仅调整预览窗口、工具专属界面、交互测试和本记录。

## 对照和取舍

- [QuickLook 官方用法](https://github.com/QL-Win/QuickLook)提供空格切换、Esc 关闭、图片滚轮缩放。保留 FitBay 手动开启，不自动注册快捷键。增加适应、100%、双击切换、鼠标位置缩放和拖动，0 和 1 分别对应适应和原尺寸。文本 Ctrl+F 查找，回车和 Shift+回车切换，支持 F3 和全选。搜索框和媒体控件中的空格不关闭窗口。
- [Ditto 官方快捷键](https://github.com/sabrogden/Ditto/wiki)支持 F3 看全文、双击或回车向原窗口粘贴。FitBay 只手动复制，不向其他应用注入按键。搜索框支持上下选择、回车复制，F3 展开可选中的全文并定位命中处。Esc 优先撤销确认、收起全文或清除查询。仍为内存中最近 30 条文本，每条 64 KiB，退出或停止即清空。未标记的敏感文本仍可能被记录。

## 失败、修复与验收

- [x] 改前从首页进入，未找到 100% 或文本搜索框，音频聚焦后空格错误关窗，历史未聚焦且只有省略行。改前的图片和历史截图在本地 tmp/native-journey-hNl1p2。
- [x] 首次改动后媒体收到按下和释放两次切换，播放立即暂停。将空格留给浏览器原生控件，焦点在播放器时左右键按 5 秒跳转。使用无声 WAV 和合成 WebM 实际播放及暂停。恢复焦点到窗口后空格关闭。
- [x] 历史新条目默认置顶。手动选中后保持原项可见，原项被挤出时取消选择。覆盖 30 条滚动、搜索无结果、输入法组合回车、双击、全文末尾命中、点击删除和重新开启。隐藏期间错过的通知在工具面板恢复时补读，离开面板释放观察器。
- [x] 清空和停止有记录的历史须二次确认，说明总条数，默认聚焦取消。收到新记录通知后撤销旧确认。空列表可直接停止。确认只保护界面操作，现有主进程没有按历史版本条件清空接口。
- [x] 320 像素窄窗和常规窗口截图人工复核。现有 Fluent 变量，未改公共主题。截图保留在本地 tmp/native-journey-r0042V，包括 preview-home、image、image-narrow、text-narrow、audio、video、history、history-narrow、history-confirm 九张 PNG。复跑会创建新目录。

## 复测

使用项目现有 Playwright 与本机已有 Chromium 无头版 1259。默认有兼容浏览器时无需 FITBAY_HEADLESS_CHROMIUM。未安装任何依赖。

```powershell
$env:NODE_OPTIONS='--max-old-space-size=128'
$env:WORKBENCH_TEST_BACKGROUND='1'
$env:FITBAY_HEADLESS_CHROMIUM="$env:LOCALAPPDATA/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-win64/chrome-headless-shell.exe"
node scripts/check-toolkit-native-journey.mjs
node --test --test-concurrency=1 --test-skip-pattern='Windows 选择器编译|隔离选择器' scripts/check-toolkit-native.mjs scripts/check-clipboard-history.mjs scripts/check-explorer-preview.mjs
```

五类浏览器流程及 26 项单测通过。使用实际 index.html、view.js、tools-view.js、native-view.js 和历史模块。所有页面资源在隔离浏览器内拦截并从本地提供。模拟文件选择、窗口桥、开关通知及系统剪贴板，测试页允许本地夹具模拟媒体协议。未启动上游应用、真实系统监听、真实剪贴板或系统按键。未改主进程、预加载或打包配置。

主线待验包括资源管理器物理空格、独立包媒体协议与 Windows 解码、不同 DPI 的图片缩放、停靠入口与系统窗口实际关闭。未实现跨文件导航、自动粘贴、持久化或图片历史。
