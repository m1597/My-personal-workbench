import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, writeFile, mkdir, symlink } from 'node:fs/promises'
import { createBindings, toolDefaults } from '../components/toolkit/bindings.mjs'

test('预览和历史的快捷键独立，停用释放，冲突保留原值，清除后不自动恢复', () => {
  let saved = toolDefaults()
  const held = new Map(),
    events = []
  const bindings = createBindings({
    read: () => saved,
    persist: (next) => {
      saved = next
    },
    keys: {
      register(key, fn) {
        if (held.has(key)) return false
        held.set(key, fn)
        return true
      },
      unregister: (key) => held.delete(key),
    },
    run: (id) => events.push(id),
    stop: (id) => events.push('stop ' + id),
  })
  const bind = (id, key) => bindings.set({ id, key, field: 'key', enabled: true })
  const toggle = (enabled) => bindings.set({ id: 'preview', key: '', field: 'enabled', enabled })
  bind('preview', 'Control+Alt+P')
  bind('clipHistory', 'Alt+H')
  const old = held.get('Control+Alt+P')
  old()
  assert.throws(() => bind('clipHistory', 'Alt+Ctrl+P'), /占用/)
  held.get('Alt+H')()
  toggle(false)
  old()
  assert.deepEqual(events, ['preview', 'clipHistory', 'stop preview'])
  assert.equal(held.has('Control+Alt+P'), false)
  bind('clipHistory', 'Control+Alt+P')
  assert.throws(() => toggle(true), /占用/)
  assert.deepEqual(saved.preview, { enabled: false, key: 'Control+Alt+P' })
  bind('clipHistory', '')
  toggle(true)
  assert.equal(bindings.snapshot().preview.activeKey, 'Control+Alt+P')
  assert.equal(bindings.snapshot().clipHistory.activeKey, '')
})

test('Windows API 签名可绑定，不调用真实剪贴板或键盘函数', {
  skip: process.platform !== 'win32',
}, async () => {
  const { default: koffi } = await import('koffi')
  const { createClipboardHistory } = await import('../components/toolkit/clipboard-history.mjs')
  const { windowsPreviewTrigger } = await import('../components/toolkit/explorer-preview.mjs')
  const dll = koffi.load('user32.dll')
  const calls = []
  const user32 = {
    func(signature) {
      assert.equal(typeof dll.func(signature), 'function')
      calls.push(signature)
      // Resolve the actual export but only hand the caller a synthetic implementation.
      return () => 1
    },
  }
  const history = createClipboardHistory({ user32, schedule: () => () => {} })
  history.start()
  history.stop()
  windowsPreviewTrigger({ user32 }).stop()
  assert.equal(calls.length, 7)
})

test('内置预览与历史均未绑定热键', () => {
  for (const id of ['preview', 'clipHistory'])
    assert.deepEqual(toolDefaults()[id], { enabled: true, key: '' })
})
test('媒体预览请求前应拒绝同名替换或已移除的文件', async (t) => {
  const { readPreview } = await import('../components/toolkit/file-preview.mjs')
  const { rename, rm } = await import('node:fs/promises')
  const dir = await mkdtemp(path.join(tmpdir(), 'fitbay-media-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'video.mp4')
  await writeFile(file, 'one')
  const media = await readPreview(file)
  assert.equal(typeof media.isCurrent, 'function')
  assert.equal(await media.isCurrent(), true)
  await rename(file, file + '.old')
  await writeFile(file, 'two')
  assert.equal(await media.isCurrent(), false)
  const second = await readPreview(file)
  await rm(file)
  assert.equal(await second.isCurrent(), false)
})
test('预览只读取有限文本，按纯文本处理，不向界面提供路径', async (t) => {
  const { readPreview } = await import('../components/toolkit/file-preview.mjs')
  const root = await mkdtemp(path.join(tmpdir(), 'fitbay-preview-'))
  const { rm } = await import('node:fs/promises')
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = path.join(root, '文本.txt')
  await writeFile(file, '<img src=x>' + '文'.repeat(100000))
  const result = await readPreview(file)
  assert.equal(result.name, '文本.txt')
  assert.ok(result.text.startsWith('<img src=x>'))
  assert.ok(result.text.length < 65536 && result.truncated)
  assert.ok(!JSON.stringify(result).includes(root))
  await writeFile(file, Buffer.from([0, 0, 1, 0]))
  await assert.rejects(readPreview(file), /文本/)
  for (const input of [root, 'relative.txt', '\\\\host\\share\\file.txt', file + ':secret.txt'])
    await assert.rejects(readPreview(input))
  await mkdir(path.join(root, 'dir'))
  await symlink(path.join(root, 'dir'), path.join(root, 'link'), 'junction')
  await writeFile(path.join(root, 'dir', 'nested.txt'), 'abc')
  await assert.rejects(readPreview(path.join(root, 'link', 'nested.txt')))
  const exe = path.join(root, 'file.exe')
  await writeFile(exe, 'demo')
  await assert.rejects(readPreview(exe), /不支持/)
})
