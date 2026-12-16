# Fluent 窄窗列表回归

> 基线 `a18f5db`，当前会话按 executing-plans 执行。

依照[设计规范](../../设计规范.md)，用 Node 和无头 Chrome 在临时 profile 中加载真实 CSS 和最小模拟结构。复用上轮设置页检查。新增 `scripts/check-frontend-rows.mjs`，覆盖工具集 Shadow DOM、Music 在线和本地歌曲行。

- [x] 在 320px、360px、640px 检查工具集标题和说明随三档字号调整、按钮焦点及水平溢出。检查 Music 可聚焦歌曲行的 2px 内嵌蓝色轮廓。先运行并保存失败截图。
- [x] 仅在复现后修复 `components/toolkit/home.css` 和 `components/music/style.css`，保留现有布局、选择状态和键盘行为。
- [x] 复跑两个脚本，核对截图和差异，分步本地提交。

## 复现与处理

测试提交 `e0e2844`。360px 下工具集标题和说明被媒体查询锁定在 15/12px，大号按钮已到 16px。640px 下说明由浏览器缩小到 13.3333px。去掉窄窗字号覆盖，说明使用 caption，三档标题和说明分别为 15/11、16/12、18/14px。

Music 在线行和本地行都使用 songRow 提供的 data-song-row。旧规则只匹配 library-row，在线行实际显示 1px 浅色自动轮廓。改用共享属性，仍限定 tabindex 为 0 且匹配 :focus-visible，保持 2px 蓝色内框。工具集按钮保留 2px 外框。未改动播放、选中或导航逻辑。

## 验收记录

- `node scripts/check-frontend-rows.mjs --screenshot` 通过三个宽度，快速启动行无水平溢出。360px 大号模拟截图保存在本工作树 `tmp/frontend-round2/before.png` 与 `tmp/frontend-round2/after.png`，未入库。重复运行输出 `rows.png`。
- `node scripts/check-frontend-fluent.mjs` 通过 1000px 折叠、1001px 侧栏，以及深色配色、三档字号和自定义控件焦点。设置页未发现需要修改的问题。
- `node --test mobile/tests/theme.test.mjs` 通过 1 项。未修改手机端。
- 以上界面验证使用本机无头 Chrome、最小 DOM、真实样式和脚本 focus()。未运行 Electron、真实键盘导航、Fluent 运行时和原生材质验收。
