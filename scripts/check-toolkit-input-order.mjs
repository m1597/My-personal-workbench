import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

// Replace Electron, Koffi and filesystem access. Both IPC routes share a window state.
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const main = await readFile(new URL('../components/toolkit/main.mjs', import.meta.url), 'utf8')
const batch = main.slice(main.indexOf("handle('batchInputs'"), main.indexOf("handle('toolTarget'"))
function state() {
  const s = { win: { isDestroyed: () => false } }
  s.outputs = new Map([
    [
      'out',
      {
        path: 'output',
        tool: 'album',
        get inputs() {
          return s.inputs
        },
      },
    ],
  ])
  return s
}
const pick = (...filePaths) => ({ filePaths, canceled: false })
const stale = /选择已过期/
async function fixture(t, temporaryFiles = false) {
  const name = `input${randomUUID().replaceAll('-', '')}`
  const url = new URL(`../components/toolkit/local-files.mjs?${name}`, import.meta.url)
  const files = new Map(),
    api = {},
    dialog = {},
    moves = [],
    opened = [],
    closed = []
  const s = state()
  let ino = 0
  function put(name, body = 'png', size = Buffer.byteLength(body)) {
    const file = path.resolve('synthetic', name)
    files.set(file, {
      bytes: Buffer.from(body),
      isFile: () => true,
      ino: ++ino,
      size,
      mtimeNs: 10n,
      birthtimeNs: 1n,
    })
    return file
  }
  const lookup = (file) => {
    if (!files.has(file)) throw Object.assign(Error('missing'), { code: 'ENOENT' })
    return files.get(file)
  }
  const mocks = {
    dialog,
    lstat: async (file) => {
      const info = lookup(file)
      await mocks.atStat?.(file)
      const { bytes, ...stat } = info
      return stat
    },
    move: (from, to) => {
      if (!files.has(from) || files.has(to)) return 0
      moves.push([from, to])
      files.set(to, lookup(from))
      files.delete(from)
      return 1
    },
    readFile: async (file) => lookup(file).bytes,
    open: async (file) => {
      opened.push(file)
      const info = lookup(file)
      return {
        stat: async () => info,
        read: async (buffer, offset, length, position) => {
          const bytesRead = info.bytes.copy(buffer, offset, position, position + length)
          await mocks.duringRead?.(file)
          return { bytesRead }
        },
        close: async () => {
          closed.push(file)
          await mocks.duringClose?.()
        },
      }
    },
    mkdtemp: async () => {
      throw Error('不应进入 PDF 渲染')
    },
  }
  globalThis[name] = mocks
  t.after(() => Reflect.deleteProperty(globalThis, name))
  const stubs = new Map([
    [
      'electron',
      `export const {dialog,app,clipboard,BrowserWindow,nativeImage}=globalThis.${name}`,
    ],
    ['koffi', `export default {load:()=>({func:()=>globalThis.${name}.move})}`],
    [
      'node:fs/promises',
      `export const {lstat,readFile,open,writeFile,mkdtemp,copyFile,rm}=globalThis.${name}`,
    ],
  ])
  if (temporaryFiles) stubs.delete('node:fs/promises')
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === url.href && stubs.has(specifier))
        return {
          url: `data:text/javascript,${encodeURIComponent(stubs.get(specifier))}`,
          shortCircuit: true,
        }
      return next(specifier, context)
    },
  })
  const local = await import(url).finally(() => hook.deregister())
  const handle = (key, _, fn) => {
    api[key] = fn
  }
  local.installLocalFiles(handle, (id) => id !== mocks.disabled)
  const host = {
    ...local,
    handle,
    path,
    shared: 'synthetic',
    cfg: { rename: { enabled: true }, resize: { enabled: true } },
    lstat: async () => ({ isFile: () => true, size: 100 }),
    unlink: async () => {},
    readFile: () => {},
  }
  runInNewContext(batch, host)
  function forward(filePaths, beforeRead) {
    const request = { id: randomUUID(), tool: 'rename' }
    host.targetTool = request
    host.readFile = async () => {
      await beforeRead?.()
      return JSON.stringify({ version: 1, tool: 'rename', files: filePaths })
    }
    return api.batchInputs(s, request)
  }
  return { s, api, dialog, put, mocks, moves, local, opened, closed, forward }
}

test('旧对话框晚于转发批次，不能清除新批次的原文件、大小限制或改名计划', async (t) => {
  const { s, api, dialog, put, forward } = await fixture(t)
  const gate = Promise.withResolvers()
  dialog.showOpenDialog = () => gate.promise
  const pending = api.chooseFiles(s, 'rename')
  const fresh = put('new.png', '', 65 * 1024 * 1024)
  const [{ id }] = await forward([fresh])
  const { token } = await api.planRename(s, { ids: [id], prefix: 'test' })
  gate.resolve(pick(put('old.png')))
  await assert.rejects(pending, stale)
  assert.equal(s.inputs.get(id), fresh)
  assert.equal(s.renamePlan.token, token)
  await assert.rejects(api.readImage(s, id), /64 MiB/)
})

test('转发文件读取期间后选文件优先；另一个窗口的待完成选择互不影响', async (t) => {
  const { s, api, dialog, put, forward } = await fixture(t)
  const gate = Promise.withResolvers(),
    entered = Promise.withResolvers(),
    otherGate = Promise.withResolvers()
  dialog.showOpenDialog = () => otherGate.promise
  const other = state()
  const independent = api.chooseFiles(other)
  const pending = forward([put('old.txt')], () => {
    entered.resolve()
    return gate.promise
  })
  await entered.promise
  dialog.showOpenDialog = async () => pick(put('new.txt'))
  const [{ id }] = await api.chooseFiles(s)
  otherGate.resolve(pick(put('other.png')))
  await independent
  gate.resolve()
  await assert.rejects(pending, stale)
  assert.equal(path.basename(s.inputs.get(id)), 'new.txt')
  assert.equal(path.basename([...other.inputs.values()][0]), 'other.png')
})

test('旧批次的读取错误统一报告为选择过期', async (t) => {
  const { s, api, dialog, put, forward } = await fixture(t)
  const gate = Promise.withResolvers(),
    entered = Promise.withResolvers()
  const pending = forward([put('stale.png')], () => {
    entered.resolve()
    return gate.promise
  })
  await entered.promise
  dialog.showOpenDialog = async () => pick(put('fresh.png'))
  const [{ id }] = await api.chooseFiles(s)
  gate.reject(Error('先前批次已损坏'))
  await assert.rejects(pending, stale)
  assert.ok(s.inputs.has(id))
})

test('对话框晚到的取消和失败均不能替代后来的选择', async (t) => {
  const { s, api, dialog, put } = await fixture(t)
  for (const failed of [false, true]) {
    const gate = Promise.withResolvers()
    dialog.showOpenDialog = () => gate.promise
    const old = api.chooseFiles(s)
    dialog.showOpenDialog = async () => pick(put('fresh.txt'))
    const [{ id }] = await api.chooseFiles(s)
    if (failed) gate.reject(Error('旧对话框已销毁'))
    else gate.resolve({ canceled: true })
    await assert.rejects(old, stale)
    assert.ok(s.inputs.has(id))
  }
})

test('旧文件校验期间取消新选择，保留上次已确认文件；停用或关闭后拒绝迟到选择', async (t) => {
  const { s, api, dialog, put, mocks, local } = await fixture(t)
  const [confirmed] = await local.setToolInputs(s, [put('confirmed.png')])
  const slow = put('pending.png')
  for (const action of ['cancel', 'disable', 'close']) {
    const gate = Promise.withResolvers(),
      entered = Promise.withResolvers()
    mocks.atStat = (p) => {
      if (p === slow) {
        entered.resolve()
        return gate.promise
      }
    }
    dialog.showOpenDialog = async () => pick(slow)
    const pending = api.chooseFiles(s, 'rename')
    await entered.promise
    if (action === 'cancel') {
      dialog.showOpenDialog = async () => ({ canceled: true })
      assert.equal(await api.chooseFiles(s), null)
    } else if (action === 'disable') local.revokeLocalTool(s, 'rename')
    else s.win.isDestroyed = () => true
    gate.resolve()
    await assert.rejects(pending, /过期|关闭|停用/)
    assert.ok(s.inputs.has(confirmed.id))
  }
})

test('打开另一个文件选择器时，尚未完成的旧改名预览失效', async (t) => {
  const { s, api, put, local, dialog } = await fixture(t)
  const [{ id }] = await local.setToolInputs(s, [put('old.png')])
  const gate = Promise.withResolvers()
  dialog.showOpenDialog = () => gate.promise
  const planning = api.planRename(s, { ids: [id], prefix: 'test' })
  const pending = api.chooseFiles(s, 'rename')
  await assert.rejects(planning, /重新预览/)
  assert.equal(s.renamePlan, null)
  gate.resolve({ canceled: true })
  await pending
  assert.ok(s.inputs.has(id))
})

test('移动后换选仍在等待对话框，旧改名必须回滚', async (t) => {
  const { s, api, put, local, dialog, mocks, moves } = await fixture(t)
  const original = put('old.png')
  const [{ id }] = await local.setToolInputs(s, [original])
  const { token } = await api.planRename(s, { ids: [id], prefix: 'test' })
  const gate = Promise.withResolvers()
  dialog.showOpenDialog = () => gate.promise
  let pending
  mocks.atStat = () => {
    if (moves.length === 1 && !pending) pending = api.chooseFiles(s, 'rename')
  }
  await assert.rejects(api.applyRename(s, token), /重新预览/)
  assert.equal(moves[1][1], original)
  gate.resolve({ canceled: true })
  await pending
  assert.ok(s.inputs.has(id))
})

test('新批次提交后，正在确认的旧改名回滚，不清空新输入', async (t) => {
  const { s, api, put, mocks, moves, local } = await fixture(t)
  const original = put('before.png'),
    fresh = put('after.png')
  const [row] = await local.setToolInputs(s, [original], true)
  const { token } = await api.planRename(s, { ids: [row.id], prefix: 'test' })
  mocks.atStat = async () => {
    if (moves.length === 1) {
      mocks.atStat = undefined
      await local.setToolInputs(s, [fresh])
    }
  }
  await assert.rejects(api.applyRename(s, token), /重新预览/)
  assert.equal(moves.length, 2)
  assert.equal(moves[1][1], original)
  assert.deepEqual([...s.inputs.values()], [fresh])
})

for (const tool of ['readText', 'readImage', 'writeAlbumPdf']) {
  test(`${tool} 在读取前和读取中拒绝同名等长替换`, async (t) => {
    const { s, api, put, mocks, local, opened, closed } = await fixture(t)
    const name = tool === 'readText' ? 'data.txt' : 'data.png'
    for (const when of ['before', 'during']) {
      const source = put(name, 'abc')
      const [{ id }, other] = await local.setToolInputs(s, [source, put('next.png')])
      if (when === 'before') put(name, 'xyz')
      else mocks.duringRead = () => put(name, 'xyz')
      const arg = tool === 'writeAlbumPdf' ? { ids: [id, other.id], batch: 'out' } : id
      await assert.rejects(api[tool](s, arg), /变化/)
      assert.equal(opened.length, when === 'before' ? 0 : 1)
      assert.deepEqual(opened, closed)
    }
  })
}

test('正常读取文本和图片，PDF 总量与单文件限制在读取前生效', async (t) => {
  const { api, s, put, local, opened, closed } = await fixture(t)
  const [image, text] = await local.setToolInputs(s, [put('one.png', png), put('two.txt', '内容')])
  assert.equal(await api.readImage(s, image.id), 'data:image/png;base64,' + png.toString('base64'))
  assert.equal(await api.readText(s, text.id), '内容')
  assert.deepEqual(opened, closed)
  const rows = await local.setToolInputs(s, [
    put('three.png', '', 50 * 1024 * 1024),
    put('four.png', '', 31 * 1024 * 1024),
  ])
  await assert.rejects(api.writeAlbumPdf(s, { ids: rows.map((x) => x.id), batch: 'out' }), /80 MiB/)
  assert.equal(opened.length, 2)
  await assert.rejects(local.setToolInputs(s, [put('huge.png', '', 65 * 1024 * 1024)]), /64 MiB/)
})

test('关闭读取句柄期间完成换选，旧图片不再返回', async (t) => {
  const { s, api, local, put, mocks } = await fixture(t)
  const [row] = await local.setToolInputs(s, [put('old.png')])
  const next = put('next.png')
  mocks.duringClose = () => local.setToolInputs(s, [next])
  await assert.rejects(api.readImage(s, row.id), /变化/)
  assert.deepEqual([...s.inputs.values()], [next])
})

test('同一批实读隔离临时文件，恢复相同日期的等长替换仍会被拒绝', async (t) => {
  const { s, api, local } = await fixture(t, true)
  const dir = await mkdtemp(path.join(tmpdir(), 'fitbay-selected-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }))
  const file = path.join(dir, '封面.png')
  const date = new Date('2025-01-01T00:00:00Z')
  await writeFile(file, png)
  await utimes(file, date, date)
  const [{ id }] = await local.setToolInputs(s, [file])
  assert.equal(await api.readImage(s, id), 'data:image/png;base64,' + png.toString('base64'))
  await rename(file, `${file}.old`)
  await writeFile(file, Buffer.alloc(png.length))
  await utimes(file, date, date)
  await assert.rejects(api.readImage(s, id), /变化/)
})

test('解码前拒绝小文件超大图像，导出 PDF 也须检查头部', async (t) => {
  const { s, api, put, local } = await fixture(t)
  const huge = Buffer.from(png)
  huge.writeUInt32BE(12000, 16)
  huge.writeUInt32BE(12000, 20)
  const rows = await local.setToolInputs(s, [put('huge.png', huge), put('small.png', png)])
  await assert.rejects(api.readImage(s, rows[0].id), /尺寸过大/)
  await assert.rejects(
    api.writeAlbumPdf(s, { ids: rows.map((r) => r.id), batch: 'out' }),
    /尺寸过大/,
  )
})

test('停靠页选择图片时核对具体工具，停用后不能读取、写入或继续旧批次', async (t) => {
  for (const tool of ['album', 'resize', 'compress', 'convert', 'compare']) {
    const { s, api, put, dialog, mocks } = await fixture(t)
    dialog.showOpenDialog = async () => pick(put('小图.png', png), put('大图.png', png))
    const rows = await api.chooseFiles(s, tool)
    const id = rows[0].id
    assert.match(await api.readImage(s, id), /^data:image\/png/)
    dialog.showOpenDialog = async () => pick('temporary-output')
    const batch = tool !== 'compare' && (await api.chooseOutput(s))
    mocks.disabled = tool
    await assert.rejects(api.readImage(s, id), /停用/)
    await assert.rejects(api.chooseFiles(s, tool), /停用/)
    if (batch) {
      await assert.rejects(
        api.writeImage(s, { id, batch, format: 'png', data: '' }),
        /停用|重新选择/,
      )
      mocks.disabled = ''
      await assert.rejects(api.writeImage(s, { id, batch, format: 'png', data: '' }), /重新选择/)
    }
  }
})

test('选择输出位置时切换到其他输入，不能向旧目录导出', async (t) => {
  const { s, api, put, dialog } = await fixture(t)
  dialog.showOpenDialog = async () => pick(put('a.png', png))
  await api.chooseFiles(s, 'resize')
  const gate = Promise.withResolvers()
  dialog.showOpenDialog = () => gate.promise
  const pending = api.chooseOutput(s)
  dialog.showOpenDialog = async () => pick(put('b.png', png))
  await api.chooseFiles(s, 'compress')
  gate.resolve(pick('old-directory'))
  await assert.rejects(pending, /重新选择|过期/)
})

test('原样复制只适用于压缩工具本次选择的图片，写入前复核文件与工具权限', async (t) => {
  const { s, api, put, dialog, mocks } = await fixture(t)
  const copy = async (tool, input) => {
    dialog.showOpenDialog = async () => pick(input)
    const [{ id }] = await api.chooseFiles(s, tool)
    dialog.showOpenDialog = async () => pick('fake-output')
    return { id, batch: await api.chooseOutput(s), original: true }
  }
  const wrongTool = await copy('resize', put('one.png', png))
  await assert.rejects(api.writeImage(s, wrongTool), /重新选择输出目录/)
  const other = await copy('compress', put('other.txt', 'text'))
  await assert.rejects(api.writeImage(s, other), /需要图片/)
  const changed = await copy('compress', put('two.png', png))
  put('two.png', png)
  await assert.rejects(api.writeImage(s, changed), /变化/)
  const disabled = await copy('compress', put('three.png', png))
  mocks.duringClose = () => {
    mocks.disabled = 'compress'
  }
  await assert.rejects(api.writeImage(s, disabled), /停用/)
})
