import assert from 'node:assert/strict'
import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import {
  actionCatalogue,
  createPromptActionReader,
  readPrompt,
} from '../examples/component-host/prompt-actions.mjs'

async function sample(t) {
  await mkdir('tmp', { recursive: true })
  const profile = await mkdtemp(path.resolve('tmp', 'action-reader-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const root = path.join(profile, '原文')
  const folder = path.join(profile, 'prompt-library')
  const index = path.join(folder, 'actions.json')
  const relative = '子目录/示例.MD'
  const file = path.join(root, relative)
  const info = { id: 'legacy-1', displayName: '解释', inputType: 'image' }
  const row = { ...info, root, relative }
  await mkdir(folder)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, '\uFEFF原文\r\n[链接](./附件.txt)')
  const save = (rows) => writeFile(index, JSON.stringify(rows))
  await save([row])
  const reader = createPromptActionReader({ profile, installed: () => true })
  return { profile, root, folder, index, file, info, row, save, reader }
}

test('旧索引不依赖组件、偏好或运行时，每次解析都读取最新内容', async (t) => {
  const { profile, file, index, info } = await sample(t)
  const before = await readFile(index)
  let probes = 0
  for (const installed of [() => false, async () => true, undefined]) {
    const reader = createPromptActionReader({
      profile,
      installed:
        installed &&
        (() => {
          probes++
          return installed()
        }),
    })
    assert.deepEqual(await reader.listActions(), { ok: true, actions: [info] })
    assert.deepEqual(await reader.resolveAction(info.id), {
      ok: true,
      action: { ...info, template: '原文\r\n[链接](./附件.txt)' },
    })
  }
  assert.equal(probes, 0)
  const reader = createPromptActionReader({ profile })
  await writeFile(file, '新版')
  assert.equal((await reader.resolveAction(info.id)).action.template, '新版')
  await rename(file, file + '.old')
  assert.deepEqual(await reader.listActions(), { ok: true, actions: [info] })
  assert.deepEqual(await reader.resolveAction(info.id), { ok: false, error: 'FILE_UNAVAILABLE' })
  assert.deepEqual(await readFile(index), before)
  assert.equal(await readFile(file + '.old', 'utf8'), '新版')
})

test('空索引、旧版 pin 和相同原文改名', async (t) => {
  const { profile, root, index } = await sample(t)
  await rename(index, index + '.old')
  const reader = createPromptActionReader({ profile, installed: () => false })
  assert.deepEqual(await reader.listActions(), { ok: true, actions: [] })
  assert.deepEqual(await reader.resolveAction('missing'), { ok: false, error: 'ACTION_NOT_FOUND' })
  await writeFile(path.join(root, 'a.txt'), '文本')
  const catalog = actionCatalogue(profile)
  await catalog.pin(root, 'a.txt', '初版', 'text')
  const [{ id }] = (await reader.listActions()).actions
  await catalog.pin(root, 'a.txt', '改名', 'image')
  assert.deepEqual((await reader.resolveAction(id)).action, {
    id,
    displayName: '改名',
    inputType: 'image',
    template: '文本',
  })
})

test('损坏或歧义索引拒绝整批读取，不改写记录', async (t) => {
  const { row, index, save, reader } = await sample(t)
  const bad = { ok: false, error: 'INDEX_UNAVAILABLE' }
  await writeFile(index, '{')
  assert.deepEqual(await reader.listActions(), bad)
  for (const rows of [
    {},
    [null],
    [row, row],
    ...[
      { id: ' ' },
      { displayName: '' },
      { inputType: 'other' },
      { root: '.' },
      { root: path.join(row.root, 'a') + path.sep + '..' },
      { root: '\\\\server\\share' },
      { root: '\\\\?\\C:\\data' },
      { relative: '../a.md' },
      { relative: 'a\\..\\b.md' },
      { relative: 'a.md:alt.txt' },
      { relative: '/a.md' },
      { relative: 'a.html' },
      { relative: 'NUL.txt' },
    ].map((patch) => [{ ...row, ...patch }]),
  ]) {
    await save(rows)
    assert.deepEqual(await reader.listActions(), bad, JSON.stringify(rows))
    assert.deepEqual(await reader.resolveAction(row.id), bad)
    assert.equal(await readFile(index, 'utf8'), JSON.stringify(rows))
  }
})

test('拒绝根目录和子目录的 junction 及原文硬链接', async (t) => {
  const { root, file, row, save, reader } = await sample(t)
  const unavailable = { ok: false, error: 'FILE_UNAVAILABLE' }
  for (const dir of [root, path.dirname(file)]) {
    await rename(dir, dir + '-real')
    await symlink(dir + '-real', dir, 'junction')
    assert.deepEqual(await reader.resolveAction(row.id), unavailable)
    await rm(dir, { recursive: true })
    await rename(dir + '-real', dir)
  }
  await link(file, path.join(root, 'alias.md'))
  await save([{ ...row, relative: 'alias.md' }])
  assert.deepEqual(await reader.resolveAction(row.id), unavailable)
})

test('索引目录重定向时不采纳外部动作', async (t) => {
  const { folder, reader } = await sample(t)
  await rename(folder, folder + '-other')
  await symlink(folder + '-other', folder, 'junction')
  assert.deepEqual(await reader.listActions(), { ok: false, error: 'INDEX_UNAVAILABLE' })
})

test('索引尚不存在时也不向重定向目录写入', async (t) => {
  const { folder, index, profile, row, reader } = await sample(t)
  await rename(index, index + '.old')
  await rename(folder, folder + '-other')
  await symlink(folder + '-other', folder, 'junction')
  await assert.rejects(
    actionCatalogue(profile).pin(row.root, row.relative, '测试', 'text'),
    /INDEX_UNAVAILABLE/,
  )
  assert.deepEqual(await reader.listActions(), { ok: false, error: 'INDEX_UNAVAILABLE' })
  await assert.rejects(readFile(index), { code: 'ENOENT' })
})

test('旧索引接受 UTF-8 BOM，拒绝非法字节', async (t) => {
  const { index, row, reader, info } = await sample(t)
  await writeFile(index, '\uFEFF' + JSON.stringify([row]))
  assert.deepEqual(await reader.listActions(), { ok: true, actions: [info] })
  const bytes = Buffer.from(JSON.stringify([row]))
  bytes[bytes.indexOf('legacy')] = 255
  await writeFile(index, bytes)
  assert.deepEqual(await reader.listActions(), { ok: false, error: 'INDEX_UNAVAILABLE' })
})

test('拒绝硬链接索引', async (t) => {
  const { index, reader } = await sample(t)
  await link(index, index + '.alias')
  assert.deepEqual(await reader.listActions(), { ok: false, error: 'INDEX_UNAVAILABLE' })
})

test('只复制 reader 即可加载，空 profile 不产生索引，编辑器仍有版本和 BOM', async (t) => {
  const { profile, root, row, info } = await sample(t)
  const module = path.join(profile, 'prompt-actions.mjs')
  await copyFile(new URL('../examples/component-host/prompt-actions.mjs', import.meta.url), module)
  const standalone = await import(pathToFileURL(module).href)
  const empty = standalone.createPromptActionReader({ profile: root })
  assert.deepEqual(await empty.listActions(), { ok: true, actions: [] })
  await assert.rejects(readFile(path.join(root, 'prompt-library/actions.json')), { code: 'ENOENT' })
  const reader = standalone.createPromptActionReader({ profile })
  const source = await readPrompt(root, row.relative)
  assert.equal(source.bom, true)
  assert.match(source.revision, /^[a-f0-9]{64}$/)
  assert.deepEqual((await reader.resolveAction(info.id)).action, { ...info, template: source.text })
})

test('原文按 UTF-8 与 4 MiB 上限校验', async (t) => {
  const { file, info, reader } = await sample(t)
  for (const data of [Buffer.from([255]), Buffer.alloc(4194305)]) {
    await writeFile(file, data)
    assert.deepEqual(await reader.resolveAction(info.id), { ok: false, error: 'FILE_UNAVAILABLE' })
  }
})

test('重复解析不启动监视器或定时器', { skip: !globalThis.gc }, async (t) => {
  const { file, profile, info } = await sample(t)
  const reader = createPromptActionReader({ profile })
  await writeFile(file, 'a'.repeat(256 * 1024))
  async function run(count) {
    for (let i = 0; i < count; i++) {
      assert.equal((await reader.listActions()).actions.length, 1)
      assert.equal((await reader.resolveAction(info.id)).action.template.length, 256 * 1024)
    }
    await setImmediate()
    globalThis.gc()
    await setImmediate()
    globalThis.gc()
    const { heapUsed, arrayBuffers, rss } = process.memoryUsage()
    const resources = process
      .getActiveResourcesInfo()
      .filter((r) => /Watch|Timeout|FSEvent|StatWatcher/i.test(r))
    return { heapUsed, arrayBuffers, rss, resources }
  }
  const warm = await run(20)
  const after = await run(200)
  t.diagnostic(JSON.stringify({ warm, after }))
  assert.deepEqual(warm.resources, [])
  assert.deepEqual(after.resources, [])
})
