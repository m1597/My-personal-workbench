# 工作台布局内存与设置一致性实施计划

**目标** 减少隐藏入口的布局对象分配，统一设置标题与选中态。

**架构** 使用现有 React、Fluent UI、Electron 和 Playwright。保持组件契约、窗口生命周期与布局存储兼容。见[设计](../specs/2026-12-12-platform-presets-design.md)。

### Task 1: 复现与测量

- [x] 在 scripts/check-platform-presets.mjs 中通过隔离原型测量三轮空闲、Music 反复开关后的工作台 JS 堆和布局读取次数。验证布局菜单与启动选项可用。
- [x] 检查大字号、宽窄设置页和当前分类，保存前后截图。先确认断言失败。

### Task 2: 修复与复核

- [x] 在 WindowMenu 和 WorkbenchSettings 限定命名布局读取时机。在 appearance.css 复用字号和强调色变量。
- [x] 重新构建工作台，复跑专项与后台播放、设置恢复，检查类型、差异并仅本地提交。重点核对菜单重开、启动选择、后台恢复与窄窗导航。

### 本地验收

基线 8828086，分支 codex/fitbay-platform。先执行 npm run build:app 和 node scripts/build-component-prototype.mjs。修复前后的渲染包分别为 index-3c5hAOZH.js 和 index-C1xu40uS.js。运行 node scripts/check-platform-presets.mjs，基线复测使用原型目录保留的旧渲染包。每版三个独立临时 profile，各存入 40 份空白命名布局，离屏静音打开并停止 Music 三次。CDP 强制 GC，WeakRef 统计本轮解析后仍存活的布局树，清除探针引用后再次 GC 读工作台渲染进程 JS 堆。

| 指标                 | 基线                      | 修复后                    |
| -------------------- | ------------------------- | ------------------------- |
| 每轮隐藏布局读取次数 | 26、26、26                | 0、0、0                   |
| 每轮存活布局树       | 80、80、80                | 0、0、0                   |
| 空闲 JS 堆（字节）   | 5471560、5735056、5610116 | 5577268、5576324、5577436 |
| 停止后 JS 堆（字节） | 6708184、6728460、6716936 | 6670688、6667536、6672424 |

基线菜单在父组件渲染时提前构造含布局闭包的菜单项，隐藏设置也解析列表。测试修改本地名称后立即重开菜单，基线三次显示旧名称，修复后三次均读到新名称。修复后另验菜单选择、启动项选取及重载恢复。空闲数据有波动，不能据此推断整机或进程常驻内存下降。未改 Music 订阅与停靠事务。

本工作区 tmp/platform-presets-NhuEGn 和 tmp/platform-presets-FcHQWF 分别保存前后 results.json、1400.png、920.png。Electron 模拟 1400 和 920 CSS 像素视口，窄窗展开分类。大号分类标题从 24px/600 调整为 26px/500，当前分类改用强调色和浅蓝底，键盘焦点可见。工作台设置页标题标准 18px，大号 20px。未验证桌面原生 Acrylic 与混合 DPI。

npm run doctor、npm run typecheck、npm run build:app、改动文件 Biome 格式与 lint 均通过。串行执行 scripts 下的 check-background-playback.mjs、check-workbench-setting-choices.mjs、check-workspace-migration.mjs 均通过。后台与托盘恢复期间同一播放实例进度从 0.338216 秒增至 1.391231 秒。停靠使用测试窗口消息模拟。按授权仅自查，未运行全量 check、远程 CI 或发布。
