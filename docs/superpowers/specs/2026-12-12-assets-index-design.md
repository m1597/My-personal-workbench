# Assets 原位索引设计建议

2026-12-12 · [规划](../../素材管理与工作流规划.md) · [隔离验证记录](../plans/2026-12-12-assets-round2.md)

## 选择与边界

建议在用户打开 Assets 时按需打开独立的本地 SQLite 库，原件留在用户授权目录，不写旁车文件。逐次递归搜索会重复读盘，离线也无法整理。复制入库占用额外空间，破坏既有项目路径。索引仅存元数据，允许离线查找和编辑标注。首轮只验证内存模型，不注册组件、不接入宿主或启动服务。

### 参考实现与许可

直接核对 TagStudio main，括号内为读取时的 Git blob 前缀。[项目声明](https://github.com/TagStudioDev/TagStudio/blob/main/pyproject.toml)为 GPL-3.0-only，根 [LICENSE](https://github.com/TagStudioDev/TagStudio/blob/main/LICENSE) 为 GPL v3。下列三个文件各自标有 SPDX MIT。仅参考行为，不移植代码或随包分发。

- [scanners.py](https://github.com/TagStudioDev/TagStudio/blob/main/src/tagstudio/core/library/scanners.py)（883b3bcb）支持 ripgrep 和内置遍历，后者用祖先真实路径防环。FitBay 首期建议用 Node 异步目录迭代，跳过链接、联接点和越界项，拒绝重叠根，记录不可读项。
- [sync.py](https://github.com/TagStudioDev/TagStudio/blob/main/src/tagstudio/core/library/sync.py)（b6ec0aa7）分批新增、复查文件属性，对唯一候选按名称与属性、仅属性、仅名称尝试重连。跨盘复制也可能满足这些条件，FitBay 只据此排序候选，保留人工确认。
- [tag_cache.py](https://github.com/TagStudioDev/TagStudio/blob/main/src/tagstudio/core/library/tag_cache.py)（a6f6747f）按需加载、局部刷新，搜索键去空白、折叠大小写并做 NFC 规范化。先用 SQL 索引，必要时只缓存标签词典，写入成功后失效，关闭即释放。

### 工具取舍

Windows 开发机已有 Node 24、sqlite3 和 ffprobe。选 [Node 内置 SQLite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html) 在单进程内完成隔离断言，无账号、付费、联网或新增分发物。[SQLite CLI](https://sqlite.org/cli.html) 可手工检查测试库，SQLite 核心属[公有领域](https://sqlite.org/copyright.html)，避免依赖 PATH 上的外部二进制。当前不解析媒体，未运行 ffprobe。后续先核对 Electron 所带 Node 对模块的支持和打包许可。

仓库已有 [React 性能 Skill](https://skills.sh/vercel-labs/agent-skills/vercel-react-best-practices)，界面阶段参考列表渲染建议。[Playwright MCP](https://github.com/microsoft/playwright-mcp)（Apache-2.0）适合检查窄窗与焦点，需额外浏览器进程且页面内容可能进入工具上下文。两者均有上游维护入口，当前无需安装、接入账号或传输素材，后续仅用隔离页面，采用前复核具体版本和授权。

## 现有接口能复用到哪里

[文件浏览](../../../examples/component-host/file-browser.mjs)由 [prompt-library](../../../examples/component-host/prompt-library.mjs) 注入授权、收藏目录与近期项。Assets 自有根授权，目录收藏与素材收藏分开，不依赖提示词库安装。

- browse 返回 tree、rows、unavailable、truncated，搜索可截断且会读文本。不能把搜索结果当成全量扫描。image 仅预览支持的图片且限制 48 MiB，按可见区请求并限制并发，其他格式先用图标。
- identity 取 dev/ino，仅作线索。locate 优先接受原路径，权限错误也可能保留位置，不能据此确认文件身份。拖出只接收明确选择的 1–100 个 ID，主进程重新查库、核验卷和文件身份，复用 selectedPaths 与 [checkedDiskPath](../../../examples/component-host/prompt-actions.mjs)，任一项失效则整批拒绝。沿用[批量交接](../../interfaces/toolkit-batch.md)的执行前复查思路。专用 preload 只开放有界查询、标注、重连和拖出等动作，不接收任意 SQL 或系统路径指令。

## 最小持久模型建议

| 表         | 字段与约束                                                                                                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| roots      | root_id 主键，授权根路径、卷标识、状态、最近完整扫描代次。盘符只表示当前位置                                                                                                     |
| assets     | 稳定 asset_id 主键，root_id 外键、相对路径及比较键、文件名、类型、字节数、修改时间、可空文件身份线索、最后见到代次、状态、收藏布尔、评分 NULL 或整数 1–5。根与路径比较键联合唯一 |
| tags       | tag_id 主键、显示名、规范化唯一键                                                                                                                                                |
| asset_tags | 两端外键，联合主键 (asset_id, tag_id)，另建反向索引 (tag_id, asset_id)                                                                                                           |

路径按根所在文件系统的大小写规则比较，保留原文，无法确定冲突时暂停。跨目录同名与跨卷同相对路径各自独立。素材 ID 不复用。标签去首尾空白、NFC、按明确的大小写规则生成键，拒绝空值，保留展示文本。批量标注在事务内按 ID 写入，不随扫描覆盖。

按 (文件名排序键, asset_id) 建索引并使用同序复合游标，每页 100 条，先取素材页再查关联标签，标签筛选用 EXISTS。支持类型、收藏、评分与文件名或标签查询。筛选、排序或库版本变化时重置游标。简单子串搜索先实测，不假定能走普通索引。同步 SQL 工作放在按需创建的工作线程，限制队列，关闭时取消任务、关闭连接并释放缓存。

## 扫描与手动重连

1. 用户选根后校验真实路径、授权与卷身份。换盘符需重新选择并确认根映射。同盘符换卷、无法确认身份、权限失败分别提示，阻止读原件和写回扫描结果。
2. 每根串行扫描，批次写入带代次的暂存区。取消、断盘、局部拒绝访问或旧任务迟到时丢弃未完成代次，保留上次快照。断盘只改根状态，不批量改素材。重插后复核授权与卷身份再重扫。
3. 仅完整遍历且结束复核通过后事务合并。原路径身份冲突标为待确认，不继承旧标注给新文件。未见项标缺失，不删除。疑似移动的新路径先作为待选项，避免扫描抢占目标。
4. 用户从缺失或离线记录选择已授权在线根内的新文件，展示前后路径、大小、时间及差异。确认后复核源记录版本、目标真实路径、卷及文件状态，在单事务更新原 ID 的定位字段与状态。目标已被另一记录占用、版本过期或再次断线则回滚并提示，不合并。取消不写入。跨盘不要求 dev/ino 相同。完全重复检测留到后续阶段。

## 分步验收

- [x] 用[小样](../../../scripts/check-assets-index.mjs)验证万条分页、同名隔离、离线标注、目标占用与重连，结果见专项记录。
- [ ] 用隔离持久库验证关闭重开、迁移失败回滚、标注事务、搜索筛选和翻页中修改排序键。
- [ ] 用临时目录与模拟卷验证重叠授权、路径逃逸、联接环、读错、取消、盘符复用、同路径替换、改名及跨盘确认，逐项核对原件未改。
- [ ] 宿主接入后测冷启动、万条滚动、缩略图峰值和关闭后私有内存，验证拖出前撤权与失效项。获授权后分别验收 Blender 和剪辑软件。
