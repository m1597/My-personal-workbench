# 固定动作读取接口 v1

工具集主进程导入 [prompt-actions.mjs](../../examples/component-host/prompt-actions.mjs)。打包时将该文件放在工具集 main.mjs 同级。`createPromptActionReader({profile})` 接收共享 profile 的绝对路径，返回异步方法 `listActions()` 和 `resolveAction(id)`。旧调用仍可传入 `installed`，读取器不调用它。提示词库未安装、禁用或未运行时均可使用历史动作。

列表成功返回 `{ok:true,actions:[{id,displayName,inputType}]}`。inputType 为 `text` 或 `image`。解析成功返回 `{ok:true,action:{id,displayName,inputType,template}}`。template 是此刻 UTF-8 文件全文。固定时产生 UUID，同一固定项改名不改 ID。工具集在每次执行（包括每次截图）时重新解析；不得持久化模板副本。

## 旧索引和读取边界

两种查询都重读 `<profile>/prompt-library/actions.json`，沿用 UTF-8 数组格式，允许 BOM。记录保留原有非空唯一 ID、1 至 100 字符的非空名称、输入类型、绝对目录 `root` 和相对文件名 `relative`。读取不创建目录、不回写索引、不启动编辑器、监视器或快捷键。列表不打开原文，不返回路径。

旧版允许从临时目录固定动作，因此信任宿主提供的本地 profile 和其中保存的目录授权，不要求目录仍在收藏夹内。调用者只提交 ID，不能传入替代路径。Windows 要求盘符绝对路径，拒绝 UNC、设备路径、路径穿越、附加数据流以及非 .md/.txt 后缀。读取时核对实际路径，拒绝索引和原文重定向或多重硬链接。原文按 UTF-8 解码，限 4 MiB，去掉 BOM，保留换行和相对引用。索引没有签名，不能鉴别拥有 profile 写权限的人伪造的有效记录。

| 情况                                             | 返回                                                        |
| ------------------------------------------------ | ----------------------------------------------------------- |
| 没有索引                                         | 列表成功且为空，解析按未知 ID 处理                          |
| 未知 ID                                          | `{ok:false,error:'ACTION_NOT_FOUND'}`                       |
| 已固定的原文丢失、不可读、重定向、过大或编码无效 | 保留列表项，解析返回 `{ok:false,error:'FILE_UNAVAILABLE'}`  |
| 索引损坏、重定向、记录非法或 ID 重复             | 整批返回 `{ok:false,error:'INDEX_UNAVAILABLE'}`，保留原文件 |

本版不再返回 `COMPONENT_ABSENT`。用户升级工具集后才会使用新读取器。验收命令为 `node --expose-gc --test scripts/check-prompt-action-reader.mjs`。
