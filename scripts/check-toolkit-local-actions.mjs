import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'

// Exercise real handlers with an in-memory file table. No desktop, registry or user data.
let run = 0
async function fixture(t, dock = false) {
  const handlers = {},
    state = { win: { isDestroyed: () => false } }
  const files = new Map(),
    moves = [],
    copies = [],
    saves = [],
    disabled = new Set()
  const dialog = {}
  const clipboard = {
    read: async () => [{ types: ['text/plain'], getType: () => new Blob(['第一份']) }],
    writeText: async (text) => copies.push(text),
  }
  const stub = 'localActions' + ++run
  const url = new URL('../components/toolkit/local-files.mjs?fixture=' + run, import.meta.url)
  globalThis[stub] = {
    app: { getPath: () => 'profile' },
    readFileSync: (name) => {
      assert.equal(name, path.join('profile', 'toolkit/settings.json'))
      return JSON.stringify(Object.fromEntries([...disabled].map((id) => [id, { enabled: false }])))
    },
    dialog,
    clipboard,
    move: (from, to) => {
      if (!files.has(from) || files.has(to)) return 0
      files.set(to, files.get(from))
      files.delete(from)
      moves.push([from, to])
      state.onMove?.()
      return 1
    },
    writeFile: async (...args) => saves.push(args),
    lstat: async (file) => {
      if (!files.has(file)) throw Object.assign(Error('missing'), { code: 'ENOENT' })
      return { isFile: () => true, size: files.get(file), ino: 1, mtimeMs: 42 }
    },
  }
  t.after(() => Reflect.deleteProperty(globalThis, stub))
  const mocks = new Map([
    [
      'node:fs',
      'export {constants} from "node:fs"; export const {readFileSync}=globalThis.' + stub,
    ],
    [
      'electron',
      'export const {dialog,clipboard,app,BrowserWindow,nativeImage}=globalThis.' + stub,
    ],
    ['koffi', 'export default {load:()=>({func:()=>globalThis.' + stub + '.move})}'],
    [
      'node:fs/promises',
      'export const {lstat,writeFile,readFile,copyFile,mkdtemp,rm}=globalThis.' + stub,
    ],
  ])
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === url.href && mocks.has(specifier))
        return {
          url: 'data:text/javascript,' + encodeURIComponent(mocks.get(specifier)),
          shortCircuit: true,
        }
      return next(specifier, context)
    },
  })
  try {
    const { installLocalFiles, setToolInputs } = await import(url.href)
    installLocalFiles(
      (name, _, fn) => {
        handlers[name] = (value) => fn(state, value)
      },
      dock ? undefined : (id) => !disabled.has(id),
    )
    function file(name, size = 42) {
      const p = path.resolve('fixture', name)
      files.set(p, size)
      return p
    }
    const select = async (paths) => (await setToolInputs(state, paths, true)).map((row) => row.id)
    return {
      api: handlers,
      state,
      select,
      file,
      setToolInputs,
      dialog,
      clipboard,
      moves,
      copies,
      saves,
      disabled,
    }
  } finally {
    hooks.deregister()
  }
}

test('停靠页从共享设置核对单项开关，停用后旧快照不能随重新开启恢复', async (t) => {
  const { api, disabled, copies, state } = await fixture(t, true)
  const clip = await api.clipboardSnapshot()
  disabled.add('clipboard')
  const copy = () => api.clipboardAction({ kind: 'plain', snapshotId: clip.id })
  await assert.rejects(copy(), /停用/)
  assert.equal(state.clip, undefined)
  disabled.clear()
  await assert.rejects(copy(), /重新读取/)
  assert.deepEqual(copies, [])
})

test('大文件改名只读元数据，不能由改名入口绕开内容工具的大小上限', async (t) => {
  const { api, state, file, select, setToolInputs } = await fixture(t)
  const video = file('录屏.mp4', 2 ** 33)
  const doc = file('报告.docx', 70 * 1024 * 1024)
  await assert.rejects(setToolInputs(state, [doc]), /64 MiB/)
  const ids = await select([video, doc])
  const plan = await api.planRename({ ids, prefix: '归档' })
  assert.deepEqual(
    plan.rows.map((r) => r.to),
    ['归档-001.mp4', '归档-002.docx'],
  )
  state.outputs = new Map([['out', 'fixture']])
  await assert.rejects(api.convertDoc({ id: ids[1], batch: 'out' }), /64 MiB/)
})

test('重命名跳过原名一致的文件，仍拒绝其他文件占用目标', async (t) => {
  const { api, file, select, moves } = await fixture(t)
  const ids = await select([file('稿件-001.md'), file('new.md')])
  const plan = await api.planRename({ ids, prefix: '稿件' })
  assert.equal(plan.rows[0].issue, '')
  assert.equal(plan.rows[0].unchanged, true)
  assert.match(await api.applyRename(plan.token), /已重命名 1 个/)
  assert.deepEqual(
    moves.map(([, to]) => path.basename(to)),
    ['稿件-002.md'],
  )
  const next = await select([file('other.md')])
  const conflict = await api.planRename({ ids: next, prefix: '稿件' })
  assert.match(conflict.rows[0].issue, /存在/)
  await assert.rejects(api.applyRename(conflict.token))
})

test('换选不能恢复旧改名计划，确认前关闭工具不移动任何文件', async (t) => {
  const { api, file, select, moves, disabled } = await fixture(t)
  const ids = await select([file('初稿.md')])
  const planning = api.planRename({ ids, prefix: '旧' })
  const next = await select([file('新稿.md')])
  await assert.rejects(planning, /重新/)
  const plan = await api.planRename({ ids: next, prefix: '新' })
  disabled.add('rename')
  await assert.rejects(api.applyRename(plan.token), /停用/)
  assert.deepEqual(moves, [])
})

test('全部名称不变时没有可执行的改名计划', async (t) => {
  const { api, file, select, moves } = await fixture(t)
  const ids = await select([file('照片-001.jpg'), file('照片-002.jpg')])
  const plan = await api.planRename({ ids, prefix: '照片' })
  assert(plan.rows.every((row) => row.unchanged))
  await assert.rejects(api.applyRename(plan.token), /重新预览/)
  assert.deepEqual(moves, [])
})

test('批量改名途中停用撤销已移动项，不影响独立的配对改名', async (t) => {
  const { api, file, select, moves, disabled, state } = await fixture(t)
  const first = file('A.png'),
    second = file('A.md')
  const ids = await select([first, second])
  const plan = await api.planRename({ ids, prefix: '新版' })
  state.onMove = () => disabled.add('rename')
  await assert.rejects(api.applyRename(plan.token), /停用/)
  assert.equal(moves.length, 2)
  assert.deepEqual(moves[1], [moves[0][1], first])
  const paired = await api.planRename({ pairs: [ids], prefix: '配对' })
  assert.match(await api.applyRename(paired.token), /已重命名 2 个/)
})

test('两次读取逆序返回时旧文本不能回填，最新预览可导出', async (t) => {
  const { api, clipboard, dialog, saves } = await fixture(t)
  const first = Promise.withResolvers()
  const read = clipboard.read
  clipboard.read = () => first.promise
  const stale = api.clipboardSnapshot()
  clipboard.read = read
  const current = await api.clipboardSnapshot()
  first.resolve([])
  await assert.rejects(stale, /重新读取/)
  dialog.showSaveDialog = async () => ({ filePath: '测试.md' })
  await api.clipboardAction({ kind: 'prompt', snapshotId: current.id })
  assert.deepEqual(saves, [['测试.md', '第一份', { flag: 'wx' }]])
})

test('刷新剪贴板后旧按钮与旧保存对话框不能操作新内容', async (t) => {
  const { api, clipboard, dialog, saves, copies } = await fixture(t)
  const first = await api.clipboardSnapshot()
  const dialogResult = Promise.withResolvers()
  dialog.showSaveDialog = () => dialogResult.promise
  const pending = api.clipboardAction({ kind: 'prompt', snapshotId: first.id })
  clipboard.read = async () => [{ types: ['text/plain'], getType: () => new Blob(['第二份']) }]
  const second = await api.clipboardSnapshot()
  dialogResult.resolve({ filePath: 'fixture.md' })
  await assert.rejects(pending, /重新读取/)
  await assert.rejects(api.clipboardAction({ kind: 'plain', snapshotId: first.id }), /重新读取/)
  await api.clipboardAction({ kind: 'plain', snapshotId: second.id })
  assert.deepEqual(saves, [])
  assert.deepEqual(copies, ['第二份'])
})

test('停用剪贴板处理后丢弃未完成读取，禁止复制和再次读取', async (t) => {
  const { api, clipboard, disabled, state } = await fixture(t)
  const pending = api.clipboardSnapshot()
  disabled.add('clipboard')
  await assert.rejects(pending, /停用/)
  assert.equal(state.clip, undefined)
  clipboard.read = assert.fail
  await assert.rejects(api.clipboardSnapshot(), /停用/)
  await assert.rejects(api.clipboardAction({ kind: 'plain' }), /停用/)
})

test('文本对比仅请求两份 TXT 或 Markdown，停用时不打开选择窗', async (t) => {
  const { api, disabled, dialog, file } = await fixture(t)
  let calls = 0
  dialog.showOpenDialog = async (_, options) => {
    calls++
    assert.deepEqual(options.filters[0].extensions, ['txt', 'md'])
    return { canceled: false, filePaths: [file('old.md'), file('new.txt')] }
  }
  assert.equal((await api.chooseFiles('diff')).length, 2)
  disabled.add('diff')
  await assert.rejects(api.chooseFiles('diff'), /停用/)
  assert.equal(calls, 1)
})

test('清除只释放当前预览，返回上一页后的迟到清除不会误删新快照', async (t) => {
  const { api, state, copies } = await fixture(t)
  const first = await api.clipboardSnapshot()
  const fresh = await api.clipboardSnapshot()
  await api.clipboardAction({ kind: 'release', snapshotId: first.id })
  assert.equal(state.clip.id, fresh.id)
  await api.clipboardAction({ kind: 'release', snapshotId: fresh.id })
  assert.equal(state.clip, undefined)
  await assert.rejects(api.clipboardAction({ kind: 'plain', snapshotId: fresh.id }), /重新读取/)
  assert.deepEqual(copies, [])
})
