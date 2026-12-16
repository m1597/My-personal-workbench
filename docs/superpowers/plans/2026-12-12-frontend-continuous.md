# Music 桌面端局域网配对

> 基线 `4274cbd`。按总控已确认的 music-lan 设计和 executing-plans 执行，宿主与手机由其他会话负责。

曲库与歌单工具栏共用入口。Fluent 对话框打开后才枚举地址，明确选择本地曲库或指定歌单后开启。仅等待时在本机生成二维码并提供手动选中链接。配对前当面核对六位码，拒绝、停止、关闭、过期均隐藏配对信息。共享期间锁定范围和地址，先停止才能切换。

- [x] 在 `scripts/check-music-share-ui.mjs` 以模拟宿主验证流程及取消竞争，先记录失败。
- [x] 在 `components/music/component.tsx` 接入 `LanShare.tsx` 和专用样式，使用已有 Fluent 控件及 ZXing。
- [x] 低内存复测和静态检查，记录未验项。仅提交本事项，不运行构建、网络或剪贴板。

## 实施与证据

- 对照总控主目录的 `docs/superpowers/specs/2026-12-12-music-lan.md`、`examples/component-host/music-lan-controller.mjs` 与 preload 接口，声明 LanAPI。入口仅在完整曲库和歌单页显示，740px 以下保留手机图标、名称及提示。个人歌单可预选，其他入口需明确选择，不默认共享整个曲库。
- 初测因缺少工具栏入口失败。补测先后复现拒绝后关闭仍未停止服务、状态读取失败仍保留链接，已修复。使用真实会话函数和模拟宿主覆盖范围传参、六位码含前导零、错误码不批准、停止、拒绝、过期、启动中取消和关闭、晚到结果及异常状态。使用合成配对串在内存生成并解码 ZXing 矩阵，确认往返一致。
- `node --max-old-space-size=128 scripts/check-music-share-ui.mjs` 通过。Node 24 的 stripTypeScriptTypes 提示实验性 API。工作树无 node_modules，仅在测试进程用 NODE_PATH 只读复用主目录现有依赖。Biome 对入口、新组件、样式和脚本的检查通过。
- 未操作真实网络、剪贴板或用户资料。未运行构建、全量类型检查或 Electron。待总控合并后复核动态加载、实际窗口窄屏与焦点、宿主事件、手机扫码与到期断开。
