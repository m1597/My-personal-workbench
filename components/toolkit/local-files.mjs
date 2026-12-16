import { assertImageBounds } from './image-bounds.mjs'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { constants } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import koffi from 'koffi'
import { promisify } from 'node:util'
import { app, BrowserWindow, clipboard, dialog, nativeImage } from 'electron'

const exec = promisify(execFile)
const imageTools = new Set(['compare', 'resize', 'compress', 'album', 'convert'])
const exporting = new Set(['resize', 'compress', 'album', 'convert'])
const { lstat, readFile, writeFile, copyFile, mkdtemp, rm } = fs
const formats = {
  __proto__: null,
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  bmp: 'image/bmp',
  gif: 'image/gif',
  avif: 'image/avif',
  md: 'text/plain',
  txt: 'text/plain',
  docx: 'application/docx',
}
const ext = (file) => path.extname(file).slice(1).toLowerCase()
const base = (file) => path.parse(file).name
function validName(value) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    Array.from(value).some((c) => c.charCodeAt(0) < 32) ||
    value.length > 150 ||
    /[<>:"/\\|?*]/.test(value) ||
    /[ .]$/.test(value) ||
    /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(value)
  )
    throw Error('名称包含 Windows 不支持的字符')
  return value
}
async function available(dir, name, save) {
  const { name: stem, ext: suffix } = path.parse(validName(name))
  for (let i = 0; i < 10000; i++) {
    const file = path.join(dir, i ? stem + ' (' + i + ')' + suffix : name)
    try {
      await save(file)
      return path.basename(file)
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
  }
  throw Error('目标目录存在过多同名文件')
}
function imageBytes(data, format) {
  const mime = formats[format]
  const prefix = 'data:' + mime + ';base64,'
  if (
    !mime?.startsWith('image/') ||
    typeof data !== 'string' ||
    !data.startsWith(prefix) ||
    data.length > 160 * 1024 * 1024
  )
    throw Error('图片无效或过大')
  const bytes = Buffer.from(data.slice(prefix.length), 'base64')
  if (format === 'png' && !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    throw Error('PNG 格式无效')
  if (format === 'jpg' && !(bytes[0] === 255 && bytes[1] === 216)) throw Error('JPEG 格式无效')
  return bytes
}
// Windows file indices can exceed Number's safe integer range.
const identity = (file) => lstat(file, { bigint: true })
function matchesFile(current, expected) {
  return (
    current?.isFile() &&
    current.dev === expected.dev &&
    current.ino === expected.ino &&
    current.birthtimeNs === expected.birthtimeNs &&
    current.mtimeNs === expected.mtimeNs &&
    current.size === expected.size
  )
}
async function verifySource(file, stat) {
  if (!matchesFile(await identity(file).catch(() => null), stat)) throw Error('源文件已变化')
}
async function exists(file) {
  try {
    await lstat(file)
    return true
  } catch (e) {
    if (e.code === 'ENOENT') return false
    throw e
  }
}
// Dialogs and forwarded batches compete for one selection in each window.
// A canceled request invalidates older pending work, not the last committed files.
export function beginToolInputs(s, tool, check) {
  const request = { tool }
  s.inputRequest = request
  return (commit = false) => {
    if (commit && tool && s.inputRequest === request) check?.(s, tool)
    if (s.inputRequest !== request || s.win?.isDestroyed())
      throw Error('文件选择已过期，请重新选择')
  }
}

export async function setToolInputs(
  s,
  paths,
  rename = false,
  confirm = beginToolInputs(s, rename ? 'rename' : undefined),
) {
  confirm()
  if (paths.length > 100) throw Error('每批最多 100 个文件')
  const inputs = new Map()
  const inputStats = new Map()
  const metadataOnly = new Set()
  for (const p of new Set(paths)) {
    const st = await identity(p).finally(confirm)
    if (!st.isFile()) throw Error('请选择普通文件')
    const large = st.size > 64 * 1024 * 1024
    if (!rename && (!formats[ext(p)] || large)) throw Error('请选择 64 MiB 以内的支持格式文件')
    if (large) metadataOnly.add(p)
    const id = randomUUID()
    inputs.set(id, p)
    inputStats.set(id, st)
  }
  confirm(true)
  s.inputTool = s.inputRequest?.tool
  s.inputs = inputs
  s.inputStats = inputStats
  s.metadataOnly = metadataOnly
  s.renameRequest = undefined
  s.renamePlan = null
  return [...inputs].map(([id, p]) => ({
    id,
    name: path.basename(p),
    type: (!metadataOnly.has(p) && formats[ext(p)]) || 'application/octet-stream',
  }))
}
function dockEnabled(id, state) {
  let settings
  try {
    const file = path.join(app.getPath('userData'), 'toolkit/settings.json')
    settings = JSON.parse(readFileSync(file, 'utf8'))[id]
  } catch (error) {
    if (error.code !== 'ENOENT') return false
  }
  if (state) {
    state.toolRevisions ??= new Map()
    const revisions = state.toolRevisions
    const revision = settings?.revocationId
    if (revisions.has(id) && revisions.get(id) !== revision) revokeLocalTool(state, id)
    revisions.set(id, revision)
  }
  return settings?.enabled !== false
}
async function readQrImage(win, source, checkImageSize) {
  const max = 16 * 1024 * 1024
  let bytes
  if (source === 'file') {
    const pick = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'PNG 或 JPEG 图片', extensions: ['png', 'jpg', 'jpeg'] }],
    })
    if (pick.canceled) return null
    const file = pick.filePaths[0],
      stat = await lstat(file)
    if (!stat.isFile() || stat.size > max || !['png', 'jpg', 'jpeg'].includes(ext(file)))
      throw Error('请选择 16 MiB 以内的 PNG 或 JPEG 图片')
    bytes = await readFile(file)
  } else {
    const item = (await clipboard.read()).find((entry) => entry.types.includes('image/png'))
    if (!item) throw Error('剪贴板没有图片，请先复制图片')
    const blob = await item.getType('image/png')
    if (blob.size > max) throw Error('剪贴板图片超过 16 MiB')
    bytes = Buffer.from(await blob.arrayBuffer())
  }
  if (!bytes.length || bytes.length > max) throw Error('图片为空或过大')
  checkImageSize(bytes)
  let image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) throw Error('无法读取图片，请使用 PNG 或 JPEG')
  const { width, height } = image.getSize()
  if (Math.max(width, height) > 2048)
    image = image.resize(width > height ? { width: 2048 } : { height: 2048 })
  return { ...image.getSize(), pixels: image.toBitmap() }
}
export function revokeLocalTool(s, id) {
  if (s.inputTool === id && imageTools.has(id)) {
    s.inputs = new Map()
    s.inputStats = undefined
    s.metadataOnly = undefined
  }
  for (const [key, batch] of s.outputs ?? []) if (batch.tool === id) s.outputs.delete(key)
  if (s.inputRequest?.tool === id) s.inputRequest = undefined
  if (id === 'qr') s.qr?.stop()
  if (id === 'clipboard') {
    s.clip = undefined
    s.clipRequest = undefined
  }
  if (s.renameRequest?.tool === id) s.renameRequest = undefined
  if (s.renamePlan?.tool === id) s.renamePlan = null
}

export function installLocalFiles(handle, enabled = dockEnabled) {
  const register = (name, fn) => handle(name, ['home'], fn)
  function check(s, id) {
    if (s.win.isDestroyed() || !enabled(id, s)) {
      revokeLocalTool(s, id)
      throw Error('工具已停用或窗口已关闭')
    }
  }
  register('scanQr', async (s, source) => {
    if (!s.qr) {
      const { createQrSession, checkImageSize } = await import('./qr-service.mjs')
      if (s.win.isDestroyed()) throw Error('窗口已关闭')
      if (!s.qr) {
        s.qr = createQrSession({
          enabled: () => enabled('qr'),
          read: (mode) => readQrImage(s.win, mode, checkImageSize),
          copy: (text) => clipboard.writeText(text),
        })
        s.win.once('closed', () => s.qr.stop())
      }
    }
    return s.qr.scan(source)
  })
  register('copyQr', (s, id) => {
    if (!s.qr) throw Error('请先识别二维码')
    return s.qr.copy(id)
  })
  register('clearQr', (s) => s.qr?.stop())
  function file(s, id, rename = false) {
    const f = s.inputs?.get(id)
    if (!f) throw Error('请重新选择文件')
    if (!rename && s.metadataOnly?.has(f)) throw Error('超过 64 MiB 的文件仅可重命名')
    return f
  }
  function selectedInput(s, id) {
    const p = file(s, id)
    const stat = s.inputStats?.get(id)
    if (!stat || stat.size > 64 * 1024 * 1024) throw Error('文件已变化，请重新选择')
    return { id, p, stat, mime: formats[ext(p)] }
  }
  // Keep only identity metadata on the window. Pin each read to one handle and
  // the selected size, even if the path is replaced or grows while reading.
  async function readSelected(s, { id, p, stat }) {
    function verify(current) {
      if (
        s.win.isDestroyed() ||
        s.inputStats?.get(id) !== stat ||
        !matchesFile(current, stat) ||
        current.ctimeNs !== stat.ctimeNs
      )
        throw Error('文件或选择已变化，请重新选择')
    }
    verify(await identity(p).catch(() => null))
    const handle = await fs.open(p, 'r').catch(() => null)
    if (!handle) throw Error('文件已变化或不可读取，请重新选择')
    let bytes
    try {
      verify(await handle.stat({ bigint: true }))
      bytes = Buffer.alloc(Number(stat.size))
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) throw Error('文件已变化，请重新选择')
        offset += bytesRead
      }
      verify(await handle.stat({ bigint: true }))
    } finally {
      await handle.close()
    }
    verify(await identity(p).catch(() => null))
    return bytes
  }
  register('chooseFiles', async (s, mode) => {
    if (mode !== undefined && !['rename', 'pairs', 'diff'].includes(mode) && !imageTools.has(mode))
      throw Error('无效文件选择')
    const rename = mode === 'rename'
    if (mode) check(s, mode)
    const confirm = beginToolInputs(s, mode, check)
    let r
    try {
      r = await dialog.showOpenDialog(s.win, {
        properties: ['openFile', 'multiSelections'],
        filters: rename
          ? [{ name: '所有文件', extensions: ['*'] }]
          : mode === 'diff'
            ? [{ name: '选择两份 UTF-8 文本', extensions: ['txt', 'md'] }]
            : imageTools.has(mode)
              ? [
                  {
                    name: mode === 'convert' ? '图片或 Word 文档' : '图片',
                    extensions: Object.keys(formats).filter(
                      (key) =>
                        formats[key].startsWith('image/') || (mode === 'convert' && key === 'docx'),
                    ),
                  },
                ]
              : [
                  {
                    name: '图片或提示词',
                    extensions: Object.keys(formats).filter((k) => k !== 'docx'),
                  },
                ],
      })
    } finally {
      confirm()
    }
    if (r.canceled) return null
    if (mode) check(s, mode)
    if (
      mode === 'diff' &&
      (new Set(r.filePaths).size !== 2 ||
        !r.filePaths.every((p) => formats[ext(p)] === 'text/plain'))
    )
      throw Error('请选择两份 TXT 或 MD 文件')
    return setToolInputs(s, r.filePaths, rename, confirm)
  })
  register('readText', async (s, id) => {
    check(s, 'diff')
    const source = selectedInput(s, id)
    if (source.mime !== 'text/plain' || source.stat.size > 4 * 1024 * 1024)
      throw Error('请选择 4 MiB 以内的 UTF-8 文本')
    const bytes = await readSelected(s, source)
    check(s, 'diff')
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw Error('文本无法读取，请确认是 UTF-8 编码')
    }
  })
  async function readSelectedImage(s, source) {
    const tool = s.inputTool
    if (tool) check(s, tool)
    const bytes = await readSelected(s, source)
    if (tool) check(s, tool)
    assertImageBounds(bytes, source.mime)
    return bytes
  }
  register('readImage', async (s, id) => {
    const source = selectedInput(s, id)
    if (!source.mime?.startsWith('image/')) throw Error('需要图片')
    if (s.inputTool && !imageTools.has(s.inputTool)) throw Error('请从图片工具重新选择')
    return (
      'data:' + source.mime + ';base64,' + (await readSelectedImage(s, source)).toString('base64')
    )
  })
  function output(s, batch, required) {
    const target = s.outputs?.get(batch)
    if (!target || (required && target.tool !== required)) throw Error('请重新选择输出目录')
    check(s, target.tool)
    if (s.outputs.get(batch) !== target || s.inputs !== target.inputs)
      throw Error('请重新选择输出目录')
    return target.path
  }
  register('finishOutput', (s, batch) => s.outputs?.delete(batch))
  register('chooseOutput', async (s) => {
    const tool = s.inputTool,
      inputs = s.inputs
    if (!exporting.has(tool) || !inputs?.size) throw Error('请先选择本次处理的文件')
    check(s, tool)
    const r = await dialog.showOpenDialog(s.win, {
      title: '选择输出目录',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (r.canceled) return null
    const batch = randomUUID()
    s.outputs ??= new Map()
    if (s.outputs.size >= 16) throw Error('请等待其他导出完成')
    check(s, tool)
    if (inputs !== s.inputs) throw Error('文件已变化，请重新选择输出目录')
    s.outputs.set(batch, { path: r.filePaths[0], tool, inputs })
    return batch
  })
  register('writeImage', async (s, v) => {
    if (v.original === true) {
      const destination = output(s, v.batch, 'compress')
      const source = selectedInput(s, v.id)
      if (!source.mime?.startsWith('image/')) throw Error('需要图片')
      const bytes = await readSelectedImage(s, source)
      return available(destination, path.basename(source.p), (p) => {
        output(s, v.batch, 'compress')
        return writeFile(p, bytes, { flag: 'wx' })
      })
    }
    const destination = output(s, v.batch, v.id ? undefined : 'album')
    if (!['png', 'jpg'].includes(v.format)) throw Error('请选择输出目录')
    const src = v.id ? base(file(s, v.id)) : '长图'
    const bytes = imageBytes(v.data, v.format)
    return available(destination, src + '.' + v.format, (p) => {
      output(s, v.batch)
      return writeFile(p, bytes, { flag: 'wx' })
    })
  })
  register('writeAlbumPdf', async (s, { ids, batch }) => {
    const destination = output(s, batch, 'album')
    if (!Array.isArray(ids) || ids.length < 2 || ids.length > 100)
      throw Error('请选择至少两张图片与输出目录')
    const sources = ids.map((id) => selectedInput(s, id))
    if (
      sources.some(({ mime }) => !mime?.startsWith('image/')) ||
      sources.reduce((total, { stat }) => total + Number(stat.size), 0) > 80 * 1024 * 1024
    )
      throw Error('图片无效或本批 PDF 超过 80 MiB')
    const pages = []
    for (const source of sources) {
      pages.push(
        '<section><img src="data:' +
          source.mime +
          ';base64,' +
          (await readSelectedImage(s, source)).toString('base64') +
          '"></section>',
      )
    }
    const dir = await mkdtemp(path.join(tmpdir(), 'fitbay-pdf-'))
    const print = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, javascript: false },
    })
    try {
      const doc = path.join(dir, 'album.html')
      await writeFile(
        doc,
        '<meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src ' +
          "'none'" +
          '; img-src data:; style-src ' +
          "'unsafe-inline'" +
          '"><style>@page{size:A4;margin:0}*{box-sizing:border-box}body{margin:0}section{height:296mm;width:210mm;break-after:page;display:grid;place-items:center}section:last-child{break-after:auto}img{max-width:100%;max-height:295mm}</style>' +
          pages.join(''),
      )
      await print.loadFile(doc)
      output(s, batch, 'album')
      const pdf = await print.webContents.printToPDF({
        preferCSSPageSize: true,
        printBackground: true,
      })
      return await available(destination, '图片合集.pdf', (p) => {
        output(s, batch, 'album')
        return writeFile(p, pdf, { flag: 'wx' })
      })
    } finally {
      print.destroy()
      await rm(dir, { recursive: true, force: true })
    }
  })
  register('clipboardSnapshot', async (s) => {
    check(s, 'clipboard')
    const id = randomUUID()
    s.clipRequest = id
    s.clip = undefined
    const items = await clipboard.read()
    check(s, 'clipboard')
    if (id !== s.clipRequest) throw Error('请重新读取剪贴板')
    const get = (type) => items.find((item) => item.types.includes(type))?.getType(type)
    const [plain, rich, image] = await Promise.all([
      get('text/plain'),
      get('text/html'),
      get('image/png'),
    ])
    if (plain?.size > 16000000 || image?.size > 64000000) throw Error('剪贴板内容过大')
    const text = (await plain?.text()) || ''
    const bytes = image ? Buffer.from(await image.arrayBuffer()) : null
    const html = rich && rich.size <= 16000000 ? (await rich.text()).slice(0, 4000000) : ''
    check(s, 'clipboard')
    if (id !== s.clipRequest) throw Error('请重新读取剪贴板')
    s.clip = { id, text, image: bytes }
    return { id, text, html, image: !!image }
  })
  register('clipboardAction', async (s, { kind, markdown, snapshotId }) => {
    check(s, 'clipboard')
    const clip = s.clip
    if (kind === 'release') {
      if (clip && clip.id === snapshotId) {
        s.clip = undefined
        s.clipRequest = undefined
      }
      return
    }
    if (!clip || clip.id !== snapshotId) throw Error('请重新读取剪贴板')
    if (kind === 'plain' && clip.text) {
      await clipboard.writeText(clip.text)
      return '已复制纯文本'
    }
    if (kind === 'copy-markdown') {
      if (!clip.text || typeof markdown !== 'string' || markdown.length > 8000000)
        throw Error('没有可导出的 Markdown')
      await clipboard.writeText(markdown)
      return '已复制 Markdown'
    }
    const suffix = kind === 'png' ? 'png' : 'md'
    if (
      !['png', 'markdown', 'prompt'].includes(kind) ||
      (kind === 'png' ? !clip.image : !clip.text)
    )
      throw Error('剪贴板没有此类内容')
    const r = await dialog.showSaveDialog(s.win, {
      title: kind === 'prompt' ? '将提示词保存为 Markdown 文件' : '保存剪贴板内容',
      defaultPath: (kind === 'prompt' ? '提示词' : '剪贴板') + '.' + suffix,
      filters: [{ name: suffix, extensions: [suffix] }],
    })
    if (r.canceled) return '已取消'
    check(s, 'clipboard')
    if (s.clip !== clip) throw Error('请重新读取剪贴板')
    if (ext(r.filePath) !== suffix) throw Error('请选择正确的扩展名')
    if (kind === 'markdown' && (typeof markdown !== 'string' || markdown.length > 8000000))
      throw Error('Markdown 无效')
    await writeFile(
      r.filePath,
      kind === 'png' ? clip.image : kind === 'markdown' ? markdown : clip.text,
      { flag: 'wx' },
    ).catch((e) => {
      if (e.code === 'EEXIST') throw Error('文件已存在，请选择其他名称')
      throw e
    })
    return '已保存 ' + path.basename(r.filePath)
  })
  register('planRename', async (s, options) => {
    s.renamePlan = null
    s.renameRequest = undefined
    const { prefix, pairs, ids: singleIds, start = 1, digits = 3 } = options ?? {}
    const single = Array.isArray(singleIds)
    const request = { tool: single ? 'rename' : 'pairs' }
    check(s, request.tool)
    const selection = s.inputRequest
    s.renameRequest = request
    validName(prefix)
    if (!Number.isInteger(start) || start < 0 || start > 999999)
      throw Error('起始编号须为 0 至 999999 的整数')
    if (!Number.isInteger(digits) || digits < 1 || digits > 6)
      throw Error('编号位数须为 1 至 6 的整数')
    const groups = single ? singleIds.map((id) => [id]) : pairs
    if (
      !Array.isArray(groups) ||
      !groups.length ||
      groups.length * (single ? 1 : 2) !== s.inputs?.size
    )
      throw Error('请重新选择完整的一批文件')
    const ids = new Set(),
      plan = [],
      rows = []
    for (const [i, group] of groups.entries()) {
      if (!Array.isArray(group) || group.length !== (single ? 1 : 2)) throw Error('请先选择配对')
      const paths = group.map((id) => file(s, id, true))
      if (
        !single &&
        (!formats[ext(paths[0])]?.startsWith('image/') || !['txt', 'md'].includes(ext(paths[1])))
      )
        throw Error('请配对图片与文本')
      for (const id of group) {
        if (ids.has(id)) throw Error('文件重复')
        ids.add(id)
      }
      for (const p of paths) {
        const name = validName(
          prefix + '-' + String(start + i).padStart(digits, '0') + path.extname(p),
        )
        const to = path.join(path.dirname(p), name)
        const unchanged = path.basename(p) === name
        const issue = !unchanged && (await exists(to)) ? '目标名称已存在' : ''
        rows.push({ from: path.basename(p), to: name, issue, unchanged })
        const stat = await identity(p)
        if (!stat.isFile()) throw Error('源文件已变化，请重新选择')
        plan.push({ p, to, stat, unchanged })
      }
    }
    check(s, request.tool)
    if (s.renameRequest !== request || s.inputRequest !== selection)
      throw Error('文件已变化，请重新预览')
    const token = randomUUID()
    if (plan.some((entry) => !entry.unchanged) && !rows.some((r) => r.issue))
      s.renamePlan = { token, plan, tool: request.tool }
    return { token, rows }
  })
  register('applyRename', async (s, token) => {
    if (!s.renamePlan || s.renamePlan.token !== token) throw Error('请重新预览并处理所有冲突')
    const { plan, tool } = s.renamePlan
    const request = s.renameRequest
    const selection = s.inputRequest
    s.renamePlan = null
    check(s, tool)
    if (s.renameRequest !== request) throw Error('工具状态已变化，请重新预览')
    const moved = []
    const move = koffi.load('kernel32.dll').func('int32_t __stdcall MoveFileW(str16, str16)')
    const confirm = () => {
      check(s, tool)
      if (s.renameRequest !== request || s.inputRequest !== selection)
        throw Error('文件选择或预览已变化')
    }
    try {
      // Even unchanged members determine which text belongs to which image.
      for (const { p, to, stat, unchanged } of plan) {
        await verifySource(p, stat)
        if (!unchanged && (await exists(to))) throw Error('目标名称已存在')
      }
      for (const entry of plan) {
        const { p, to, stat, unchanged } = entry
        if (unchanged) continue
        await verifySource(p, stat)
        confirm()
        if (!move(p, to)) throw Error('目标被占用或目录不可写')
        moved.push(entry)
      }
      for (const { to, stat } of plan) await verifySource(to, stat)
      confirm()
    } catch (e) {
      let incomplete = false
      for (const { p, to, stat } of moved.reverse()) {
        const current = await identity(to).catch(() => null)
        if (!matchesFile(current, stat) || !move(to, p)) incomplete = true
      }
      if (incomplete)
        throw Error('部分文件已改名，请按预览核对原名和目标名，再重新选择。已有文件已保留')
      throw Error(e.message + '，请重新预览')
    }
    s.inputs = new Map()
    s.inputStats = undefined
    s.renameRequest = undefined
    s.metadataOnly = undefined
    return '已重命名 ' + moved.length + ' 个文件'
  })
  register('convertDoc', async (s, { id, batch }) => {
    const src = file(s, id)
    const destination = output(s, batch, 'convert')
    if (ext(src) !== 'docx') throw Error('请选择 DOCX 与输出目录')
    const folder = await mkdtemp(path.join(tmpdir(), 'fitbay-doc-')),
      pdf = path.join(folder, base(src) + '.pdf')
    try {
      const office = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
        .filter(Boolean)
        .map((root) => path.join(root, 'LibreOffice/program/soffice.exe'))
      for (const dir of (process.env.PATH || '').split(path.delimiter)) {
        if (path.isAbsolute(dir) && path.basename(dir).toLowerCase() === 'program')
          office.push(path.join(dir, 'soffice.exe'))
      }
      let lo
      for (const candidate of office)
        if (await exists(candidate)) {
          lo = candidate
          break
        }
      if (lo) {
        const { pathToFileURL } = await import('node:url')
        await exec(
          lo,
          [
            '-env:UserInstallation=' + pathToFileURL(path.join(folder, 'profile')).href,
            '--headless',
            '--convert-to',
            'pdf',
            '--outdir',
            folder,
            src,
          ],
          { windowsHide: true, timeout: 120000 },
        )
      } else
        await exec(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-STA',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            path.join(import.meta.dirname, 'word-pdf.ps1'),
            src,
            pdf,
          ],
          { windowsHide: true, timeout: 120000 },
        )
      if (!(await lstat(pdf)).size) throw Error()
      return await available(destination, base(src) + '.pdf', (p) => {
        output(s, batch, 'convert')
        return copyFile(pdf, p, constants.COPYFILE_EXCL)
      })
    } catch {
      throw Error('DOCX 转换失败，请确认已安装 Word 或 LibreOffice，且文档可正常打开')
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })
}
