import path from 'node:path'

const id = (n) => Number.isSafeInteger(n) && n > 0
const flag = (value) => typeof value === 'boolean'
const listFields = {
  sort: (value) => ['name', 'modified', 'rating', 'size'].includes(value),
  folderId: id,
  kind: (value) => ['image', 'video', 'audio', 'model'].includes(value),
  query: (value) => typeof value === 'string' && value.length <= 256,
  favorite: flag,
  untagged: flag,
  offset: (value) => Number.isSafeInteger(value) && value >= 0,
  limit: (value) => id(value) && value <= 120,
}
const updateFields = {
  tags: (value) =>
    Array.isArray(value) &&
    value.length <= 32 &&
    value.every((tag) => typeof tag === 'string' && tag.length <= 64),
  favorite: flag,
  rating: (value) => Number.isInteger(value) && value >= 0 && value <= 5,
}
function validRecord(value, fields) {
  return (
    value &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.entries(value).every(([key, item]) => Object.hasOwn(fields, key) && fields[key](item))
  )
}

const failures = {
  pickFolder: '无法添加文件夹，请检查读取权限',
  refresh: '无法刷新文件夹，请检查目录是否可用',
  removeFolder: '无法移除文件夹，请等扫描结束后重试',
  list: '无法读取素材库',
  update: '无法保存标注，请检查标签与评分',
  reveal: '找不到原文件，请刷新文件夹',
  artwork: '无法读取绘画参数，请检查 PNG 文件或刷新文件夹',
}

// Closing the library cancels scans. Native thumbnail work can finish independently.
export function attachAssetBridge({
  contents,
  entry,
  library,
  pickFolder,
  thumbnail,
  reveal,
  drag,
}) {
  let closed = false
  // File IDs do not carry their folder. Discard any unfinished file access after revocation.
  let accessVersion = 0
  const authorized = (event, version = accessVersion) => {
    if (closed || version !== accessVersion || event.sender !== contents) return false
    const frame = event.senderFrame
    return frame && !frame.detached && frame === contents.mainFrame && frame.url === entry
  }
  const waiting = []
  const maxWorkers = 3
  const maxPending = maxWorkers + 120
  let pending = 0
  let workers = 0
  // Share only in-flight work in this window. Never cache pixels across reads.
  const previews = new Map()
  async function preview(event, id) {
    if (pending >= maxPending) return ''
    pending++
    const version = accessVersion
    let job = previews.get(id)
    if (!job) {
      job = renderPreview(event, id, version)
      previews.set(id, job)
    }
    try {
      const result = await job
      return authorized(event, version) ? result : ''
    } finally {
      pending--
      if (previews.get(id) === job) previews.delete(id)
    }
  }

  const snapshot =
    library.resolveSnapshot ?? (async (id) => ({ file: await library.resolveFile(id) }))
  async function renderPreview(event, id, version) {
    if (workers >= maxWorkers) {
      await new Promise((resolve) => waiting.push(resolve))
    } else workers++
    try {
      if (!authorized(event, version)) return ''
      const before = await snapshot(id)
      const { file } = before
      if (
        !authorized(event, version) ||
        !/\.(?:png|jpe?g|gif|bmp|webp|avif|heic|heif|tiff?|psd|ico|jxl|dng|raw)$/i.test(file)
      )
        return ''
      const result = await thumbnail(file)
      if (!result || !authorized(event, version)) return ''
      const after = await snapshot(id)
      return after.file === file && after.version === before.version ? result : ''
    } catch {
      return ''
    } finally {
      if (waiting.length) waiting.shift()()
      else workers--
    }
  }

  let reading = false
  let scanning = false
  async function run(event, method, args) {
    const [key, patch] = args
    if (method === 'list') {
      if (args.length > 1 || !validRecord(key === undefined ? {} : key, listFields)) throw Error()
      return library.list(key)
    }
    if (method === 'update') {
      if (
        args.length !== 2 ||
        !id(key) ||
        !validRecord(patch, updateFields) ||
        !Object.keys(patch).length
      )
        throw Error()
      library.update(key, patch)
      return
    }
    if (method === 'pickFolder') {
      if (args.length || scanning) throw Error()
      scanning = true
      try {
        const directory = await pickFolder()
        if (!directory || !authorized(event)) return null
        if (!path.isAbsolute(directory)) throw Error()
        return await library.addFolder(directory)
      } finally {
        scanning = false
      }
    }
    if (args.length !== 1 || !id(key)) throw Error()
    if (method === 'removeFolder') {
      if (scanning) throw Error()
      library.removeFolder(key)
      accessVersion++
      previews.clear()
      return
    }
    if (method === 'refresh') {
      if (scanning) throw Error()
      scanning = true
      try {
        await library.refresh(key)
      } finally {
        scanning = false
      }
      return
    }
    if (method === 'artwork') {
      if (reading) throw Error()
      const version = accessVersion
      const allowed = () => authorized(event, version)
      reading = true
      try {
        const rows = await library.artwork(
          key,
          async (...args) => {
            const { readArtwork } = await import('./assets-png.mjs')
            return readArtwork(...args)
          },
          allowed,
        )
        if (!allowed()) throw Error()
        return { rows }
      } catch (error) {
        if (allowed() && error.message === 'LIMIT') return { limited: true }
        throw error
      } finally {
        reading = false
      }
    }
    if (method === 'thumbnail') return preview(event, key)
    const version = accessVersion
    const file = await library.resolveFile(key)
    if (!authorized(event, version) || !path.isAbsolute(file)) throw Error()
    if (method === 'drag') drag(file)
    else reveal(file)
  }

  async function request(event, method, args) {
    if (!authorized(event)) throw Error('DENIED')
    try {
      return { ok: true, value: await run(event, method, args) }
    } catch {
      return { ok: false, error: failures[method] ?? '素材不可用' }
    }
  }
  for (const method of [...Object.keys(failures), 'thumbnail'])
    contents.ipc.handle('assets:' + method, (event, ...args) => request(event, method, args))
  contents.ipc.on('assets:drag', (event, ...args) => {
    void request(event, 'drag', args).catch(() => {})
  })
  return async () => {
    if (closed) return
    closed = true
    previews.clear()
    for (const wake of waiting.splice(0)) wake()
    library.close()
  }
}
