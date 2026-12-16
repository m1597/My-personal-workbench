import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createBindings, toolDefaults } from '../components/toolkit/bindings.mjs'

// Run the real local handlers against disposable files. Never load Electron or read the desktop.
const moveFile =
  process.platform === 'win32'
    ? (await import('koffi')).default
        .load('kernel32.dll')
        .func('int32_t __stdcall MoveFileW(str16, str16)')
    : (from, to) => {
        if (existsSync(to)) return 0
        renameSync(from, to)
        return 1
      }

let sequence = 0
async function fixture(t) {
  await mkdir('tmp', { recursive: true })
  const root = await mkdtemp(path.resolve('tmp/toolkit-files-'))
  const file = (name) => path.join(root, name)
  const state = { win: { isDestroyed: () => false } }
  const moves = [],
    copies = [],
    api = {}
  const key = 'localIntegrity' + ++sequence
  const url = new URL('../components/toolkit/local-files.mjs?test=' + key, import.meta.url)
  globalThis[key] = {
    app: { getPath: () => root },
    dialog: {},
    clipboard: {
      read: async () => [{ types: ['text/plain'], getType: () => new Blob(['临时样例']) }],
      writeText: async (text) => copies.push(text),
    },
    move(from, to) {
      assert.equal(path.dirname(from), root)
      assert.equal(path.dirname(to), root)
      moves.push([path.basename(from), path.basename(to)])
      const ok = moveFile(from, to)
      state.afterMove?.(moves.length)
      return ok
    },
  }
  t.after(async () => {
    Reflect.deleteProperty(globalThis, key)
    await rm(root, { recursive: true, force: true })
  })
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL !== url.href) return next(specifier, context)
      const source =
        specifier === 'electron'
          ? 'export const {app,dialog,clipboard,BrowserWindow,nativeImage}=globalThis.' + key
          : specifier === 'koffi'
            ? 'export default {load:()=>({func:()=>globalThis.' + key + '.move})}'
            : ''
      return source
        ? { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true }
        : next(specifier, context)
    },
  })
  try {
    const { installLocalFiles, setToolInputs } = await import(url)
    installLocalFiles((name, _, handler) => {
      api[name] = (data) => handler(state, data)
    })
    const select = async (...names) => {
      for (const name of names) await writeFile(file(name), name, { flag: 'wx' })
      return (await setToolInputs(state, names.map(file), true)).map((row) => row.id)
    }
    return { api, file, select, moves, copies, state, dialog: globalThis[key].dialog }
  } finally {
    hook.deregister()
  }
}

for (const change of ['撤走', '同名替换']) {
  test('配对中原名不变的照片被' + change + '，确认前整批拒绝', async (t) => {
    const { api, select, file, moves } = await fixture(t)
    const ids = await select('原图.png', '第一份.md', '照片-002.png', '旧文案.md')
    const { rows, token } = await api.planRename({
      prefix: '照片',
      pairs: [ids.slice(0, 2), ids.slice(2)],
    })
    assert.equal(rows[2].unchanged, true)
    await rename(file('照片-002.png'), file('撤走.png'))
    if (change === '同名替换') await writeFile(file('照片-002.png'), '照片-002.png')
    await assert.rejects(api.applyRename(token), /重新预览/)
    assert.deepEqual(moves, [])
    assert.equal(await readFile(file('旧文案.md'), 'utf8'), '旧文案.md')
  })
}

test('保留不变的照片，只改文案，结果只计实际移动', async (t) => {
  const { api, select, moves } = await fixture(t)
  const pairs = [await select('照片-001.png', '旧文案.md')]
  const { token } = await api.planRename({ prefix: '照片', pairs })
  assert.equal(await api.applyRename(token), '已重命名 1 个文件')
  assert.deepEqual(moves, [['旧文案.md', '照片-001.md']])
})

test('移动文案时原照片被撤走，回滚文案', async (t) => {
  const { api, select, file, state } = await fixture(t)
  const pairs = [await select('照片-001.png', '文案.md')]
  const { token } = await api.planRename({ prefix: '照片', pairs })
  state.afterMove = (n) => {
    if (n === 1) renameSync(file('照片-001.png'), file('移走.png'))
  }
  await assert.rejects(api.applyRename(token), /重新预览/)
  assert.equal(await readFile(file('文案.md'), 'utf8'), '文案.md')
  assert.ok(existsSync(file('移走.png')))
})

// A separate settings owner and dock communicate only via the temporary settings file.
async function settingsOwner(file) {
  await mkdir(file('toolkit'))
  const main = await readFile(new URL('../components/toolkit/main.mjs', import.meta.url), 'utf8')
  const persist = main.slice(
    main.indexOf('function persist(next)'),
    main.indexOf('function material()'),
  )
  const owner = {
    cfg: toolDefaults(),
    file: file('toolkit/settings.json'),
    writeFileSync,
    renameSync,
    randomUUID,
    tray: null,
  }
  const bindings = createBindings({
    read: () => owner.cfg,
    persist: runInNewContext(persist + '\npersist', owner),
    keys: { register: assert.fail, unregister: assert.fail },
    stop() {},
    run: assert.fail,
  })
  return (id) => {
    for (const enabled of [false, true]) bindings.set({ id, enabled, key: '', field: 'enabled' })
  }
}

for (const tool of ['rename', 'pairs']) {
  test('停靠端未看到停用过程也必须拒绝旧改名确认 ' + tool, async (t) => {
    const { api, file, select, moves } = await fixture(t)
    const toggle = await settingsOwner(file)
    const ids = await select('稿.png', '文.md')
    const input = { prefix: '新版', ...(tool === 'rename' ? { ids } : { pairs: [ids] }) }
    const old = await api.planRename(input)
    toggle(tool)
    await assert.rejects(api.applyRename(old.token), /重新预览/)
    assert.deepEqual(moves, [])
    const fresh = await api.planRename(input)
    toggle(tool === 'pairs' ? 'rename' : 'pairs')
    assert.match(await api.applyRename(fresh.token), /已重命名 2 个/)
  })
}

test('独立端停用再启用，旧剪贴板快照与等待中的导出均失效', async (t) => {
  const { api, file, dialog, copies } = await fixture(t)
  const toggle = await settingsOwner(file)
  const old = await api.clipboardSnapshot()
  const save = Promise.withResolvers()
  dialog.showSaveDialog = () => save.promise
  const pending = api.clipboardAction({ kind: 'prompt', snapshotId: old.id })
  toggle('clipboard')
  save.resolve({ filePath: file('过期.md') })
  await assert.rejects(pending, /重新读取/)
  await assert.rejects(api.clipboardAction({ kind: 'plain', snapshotId: old.id }), /重新读取/)
  assert.ok(!existsSync(file('过期.md')))
  const fresh = await api.clipboardSnapshot()
  toggle('rename')
  await api.clipboardAction({ kind: 'plain', snapshotId: fresh.id })
  assert.deepEqual(copies, ['临时样例'])
})

test('读取剪贴板期间停用再启用，旧读取不能重新授权', async (t) => {
  const { api, file } = await fixture(t)
  const toggle = await settingsOwner(file)
  const pending = api.clipboardSnapshot()
  toggle('clipboard')
  await assert.rejects(pending, /重新读取/)
  assert.equal((await api.clipboardSnapshot()).text, '临时样例')
})

test('起始编号和最少位数可独立设置，保留扩展名与选择顺序', async (t) => {
  const { api, select, file } = await fixture(t)
  const ids = await select('封面.JPG', '说明.md')
  const names = async (options) =>
    (await api.planRename({ prefix: '样例', ids, ...options })).rows.map((r) => r.to)
  assert.deepEqual(await names({}), ['样例-001.JPG', '样例-002.md'])
  assert.deepEqual(await names({ start: 0 }), ['样例-000.JPG', '样例-001.md'])
  assert.deepEqual(await names({ digits: 6 }), ['样例-000001.JPG', '样例-000002.md'])
  assert.deepEqual(await names({ start: 999999, digits: 1 }), [
    '样例-999999.JPG',
    '样例-1000000.md',
  ])
  const { token } = await api.planRename({ prefix: '样例', ids, start: 9, digits: 1 })
  await api.applyRename(token)
  assert.equal(await readFile(file('样例-9.JPG'), 'utf8'), '封面.JPG')
  assert.equal(await readFile(file('样例-10.md'), 'utf8'), '说明.md')
})

test('配对共用同一编号，预览冲突禁止执行', async (t) => {
  const { api, file, select, moves } = await fixture(t)
  const pairs = [await select('原图.png', '原稿.md')]
  await writeFile(file('作品-0042.md'), '保留')
  const { rows, token } = await api.planRename({ pairs, prefix: '作品', start: 42, digits: 4 })
  assert.deepEqual(
    rows.map((r) => r.to),
    ['作品-0042.png', '作品-0042.md'],
  )
  assert.match(rows[1].issue, /存在/)
  await assert.rejects(api.applyRename(token), /冲突/)
  assert.deepEqual(moves, [])
  assert.equal(await readFile(file('作品-0042.md'), 'utf8'), '保留')
})

test('起始编号、位数和文件前缀严格校验，失败后旧预览不可用', async (t) => {
  const { api, select, moves } = await fixture(t)
  const input = { ids: await select('一.txt'), prefix: '样例' }
  const { token } = await api.planRename(input)
  for (const start of [-1, 1000000, 1.1, NaN, Infinity, '1', null, true])
    await assert.rejects(api.planRename({ ...input, start }), /编号/)
  for (const digits of [0, 7, 1.1, NaN, Infinity, '3', null, false])
    await assert.rejects(api.planRename({ ...input, digits }), /位数/)
  for (const prefix of ['', '..', 'CON', '笔记.', 'a/b', 'a:b', 'a'.repeat(150)])
    await assert.rejects(api.planRename({ ...input, prefix }), /名称/)
  await assert.rejects(api.applyRename(token), /重新预览/)
  assert.deepEqual(moves, [])
})

test('带编号批次在执行中遇到新冲突，逆序恢复并保留外来文件', async (t) => {
  const { api, select, file, state, moves } = await fixture(t)
  const ids = await select('甲.txt', '乙.txt', '丙.txt')
  const { token } = await api.planRename({ ids, prefix: '新', start: 0, digits: 2 })
  state.afterMove = (count) => {
    if (count === 2) writeFileSync(file('新-02.txt'), '外来文件', { flag: 'wx' })
  }
  await assert.rejects(api.applyRename(token), /重新预览/)
  assert.deepEqual(moves.slice(-2), [
    ['新-01.txt', '乙.txt'],
    ['新-00.txt', '甲.txt'],
  ])
  for (const name of ['甲.txt', '乙.txt', '丙.txt'])
    assert.equal(await readFile(file(name), 'utf8'), name)
  assert.equal(await readFile(file('新-02.txt'), 'utf8'), '外来文件')
})
