# 工具集离线二维码与文件批量重命名实施计划

基线 d400452，专属分支 codex/fitbay-toolkit。用户已确认复用开源解码器、图片和剪贴板两种输入，结果只显示和手动复制。沿用现有单项开关与未绑定默认值。

选择 [ZXing JS](https://github.com/zxing-js/library) 的 @zxing/library 0.23.0，项目 Node 24 满足引擎要求。已用 160×160 合成二维码完成本地解码小样。沿用 Vite、Electron、Node 工作线程，免去 WASM 路径及网络加载。产品只打包 QR 读码逻辑，测试样例在本地合成。Apache-2.0 和依赖许可随产物交付。

- [x] 先运行 scripts/check-toolkit-qr-hidden.mjs 验证原入口不足，再前移文件批量重命名，核对独立入口预览、冲突阻止和临时文件改名。
- [x] 先运行 node --test scripts/check-toolkit-qr.mjs，验证合成图、无效输入、停用和显式复制。实现按需解码、两个受限输入和结果令牌，无自动跳转。
- [x] 集成首页、设置及主进程两套桥。按需构建独立包和停靠模块，核对许可及产物。用临时 profile、模拟图片剪贴板及文件选择器串行复验，记录缺口。仅提交本地专项。

## 2026-12-12 本地交付

- b96b4c7 前移文件批量重命名，保留 rename 设置和文件库批次入口。新增单独的所有文件选择模式，沿用 100 个文件、单个 64 MiB 的限制。临时 CSV 和 XYZ 文件冲突时不覆盖，明确确认后改名且扩展名不变。
- 0b8f292 锁定 @zxing/library 0.23.0（Apache-2.0），4d94d21 接通 QR 两种入口，a6bf1ab 增加图片尺寸预检和局部打包验证。Vite 只在构建时裁剪上游代码，不改依赖源码。工作线程 124328 字节，服务 3533 字节，随包 QR_NOTICES.txt 14646 字节，含 ZXing 和 ts-custom-error 3.3.1（MIT）许可。可选依赖 @zxing/text-encoding 由 npm 锁定，不进入工作线程。无 CDN 或运行时下载。
- 选择单张 PNG、JPEG 或读取剪贴板 PNG，最多 16 MiB、2400 万像素且单边不超过 8192。解码前长边缩至最多 2048。单次返回一条纯文本，只允许手动复制最新结果，离开页面销毁状态。二维码图片仅用于本地识别，无生成入口。
- node --test scripts/check-toolkit-qr.mjs 通过 6 项，node --test scripts/check-toolkit-desktop.mjs 通过 10 项。改动脚本、目录清单及 package.json 格式检查通过，Biome 警告级检查、工具集 ESLint 与 Git 差异检查通过。
- 隐藏串行运行 node scripts/check-toolkit-qr-hidden.mjs --stage。prepareProduct 生成工具集目录，开发 Electron 模拟打包标志启动该目录。停靠测试使用真实面板、workbench-preload.cjs 和局部生成的工具集模块，以最小宿主模拟开关数据。PNG、JPEG、模拟图片剪贴板、手动复制、禁止自动打开、关闭后拒绝读取及重命名通过。证据在 tmp/qr-NjlMYk 下的 qr.png、dock.png。
- node scripts/check-toolkit-desktop-hidden.mjs 通过。18 个工具首次无绑定，窄面板首页见 tmp/toolkit-desktop-5TdFL2/home-320.png。首页空闲 1 秒渲染进程私有内存 32452 KiB，仅作单次观测。
- 未操作真实剪贴板、物理快捷键或真实文件选择器，未跑整个宿主、完整安装器、全仓检查或远端 CI。未发布或同步。
