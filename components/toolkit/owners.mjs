import { lstat } from 'node:fs/promises'
import { scanNames } from './file-scan.mjs'
export async function queryOwners(file, api, signal) {
  signal?.throwIfAborted()
  const stat = await lstat(file)
  if (!stat.isFile() && !stat.isDirectory()) throw Error('请选择普通文件或目录')
  const { files, partial } = stat.isFile()
    ? { files: [file], partial: false }
    : await scanNames([file], { signal })
  if (!files.length) return { rows: [], partial, count: 0 }
  signal?.throwIfAborted()
  const id = api.start()
  try {
    const rows = await api.list(id, files)
    signal?.throwIfAborted()
    return { rows, partial, count: files.length }
  } finally {
    api.end(id)
  }
}
export function restartManager(koffi) {
  const dll = koffi.load('rstrtmgr.dll')
  const start = dll.func('uint32_t __stdcall RmStartSession(void *,uint32_t,void *)')
  const end = dll.func('uint32_t __stdcall RmEndSession(uint32_t)')
  const register = dll.func(
    'uint32_t __stdcall RmRegisterResources(uint32_t,uint32_t,const char16_t **,uint32_t,void *,uint32_t,void *)',
  )
  const list = dll.func('uint32_t __stdcall RmGetList(uint32_t,void *,void *,void *,void *)')
  const call = (fn, ...args) =>
    new Promise((resolve, reject) =>
      fn.async(...args, (err, code) => (err ? reject(err) : resolve(code))),
    )
  return {
    start() {
      const handle = Buffer.alloc(4)
      if (start(handle, 0, Buffer.alloc(66))) throw Error('无法启动 Windows 占用查询')
      return handle.readUInt32LE()
    },
    end,
    async list(id, files) {
      if (await call(register, id, files.length, files, 0, null, 0, null))
        throw Error('无法登记查询文件，请减少文件数量或检查权限')
      // RM_PROCESS_INFO: RM_UNIQUE_PROCESS (12), WCHAR[256], WCHAR[64], four DWORDs.
      const stride = 668,
        max = 256
      const needed = Buffer.alloc(4),
        count = Buffer.alloc(4),
        data = Buffer.alloc(stride * max)
      count.writeUInt32LE(max)
      if (await call(list, id, needed, count, data, Buffer.alloc(4)))
        throw Error('查询未完成，请缩小范围后重试')
      return Array.from({ length: count.readUInt32LE() }, (_, i) => {
        const offset = i * stride
        return {
          pid: data.readUInt32LE(offset),
          name: data.toString('utf16le', offset + 12, offset + 524).split('\0')[0],
        }
      })
    },
  }
}
