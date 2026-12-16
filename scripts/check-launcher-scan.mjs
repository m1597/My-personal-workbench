import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { scanPrograms } from '../components/toolkit/launcher-scan.mjs'

async function fixture(t) {
  const base = await mkdtemp(path.join(tmpdir(), 'fitbay-scan-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = path.join(base, '软件')
  const other = path.join(base, '另一目录')
  await mkdir(root)
  await mkdir(other)
  async function put(name, dir = root) {
    const file = path.join(dir, name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, '')
    return file
  }
  return { root, other, put }
}

async function scan(roots, options = {}) {
  const files = []
  const result = await scanPrograms(roots, {
    mode: 'programs',
    onBatch: (batch) => files.push(...batch),
    ...options,
  })
  return { files, ...result }
}

test('识别便携软件、多版本和中文项目，开始菜单仅收快捷方式，过滤缓存及卸载、崩溃报告', async (t) => {
  const { root, put } = await fixture(t)
  const link = await put('工具.LNK')
  const programs = [link]
  for (const name of [
    'bin/MyApp.EXE',
    '中文项目/Portable/app-2.0.1/bin/画板.exe',
    '中文项目/Portable/app-2.0.2/bin/画板.exe',
    '中文项目/Crash Course.exe',
  ])
    programs.push(await put(name))
  for (const name of [
    '.git/data.exe',
    'node_modules/foo/app.exe',
    'GPUCache/tool.exe',
    'app.exe.txt',
    'app.cmd',
    '卸载画板.lnk',
    'Uninstall Example.LNK',
    'unins000.exe',
    'Uninstaller.exe',
    'Editor-Uninstall.exe',
    'crash_reporter.exe',
    'crashpad_handler.exe',
    'CrashReportClient.exe',
    '写字板.url',
  ])
    await put(name)
  const result = await scan([root])
  assert.equal(result.partial, false)
  assert.deepEqual(result.files.sort(), programs.sort())
  assert.deepEqual((await scan([root], { mode: 'shortcuts' })).files, [link])
})

test('显式选择的根可与父目录重叠、可名为缓存目录，规范化去重', async (t) => {
  const { root, put } = await fixture(t)
  const child = await put('bin/one.exe')
  const special = await put('node_modules/project/bin/two.exe')
  const roots = [root, root + path.sep, path.dirname(child), path.join(root, 'node_modules')]
  const one = await scan(roots)
  assert.deepEqual(one.files.sort(), [child, special].sort())
  assert.equal(one.partial, false)
  assert.equal(one.visited, 6)
})

test('多根轮转，少量预算和候选配额也能发现另一来源', async (t) => {
  const { root, other, put } = await fixture(t)
  for (let i = 0; i < 20; i++) await put(`${i}.exe`)
  const small = await put('小工具.exe', other)
  for (const options of [{ budget: 2 }, { limit: 2 }]) {
    const result = await scan([root, other], options)
    assert.equal(result.files.length, 2)
    assert.ok(result.files.includes(small))
    assert.equal(result.partial, true)
    if (options.budget) assert.equal(result.visited, 2)
  }
  const exact = await scan([other], { budget: 1, limit: 1 })
  assert.deepEqual(exact, { files: [small], visited: 1, partial: false })
})

test('大目录超过 3000 项仍覆盖所有程序，批次串行且每批不超过 100', async (t) => {
  const { root } = await fixture(t)
  for (let i = 0; i < 3100; i++) await writeFile(path.join(root, `${i}.log`), '')
  for (let i = 0; i < 205; i++) await writeFile(path.join(root, `${i}.exe`), '')
  let busy = false
  const found = new Set()
  const result = await scanPrograms([root], {
    mode: 'programs',
    async onBatch(batch) {
      assert.equal(busy, false)
      assert.ok(batch.length > 0 && batch.length <= 100)
      busy = true
      await new Promise((resolve) => setImmediate(resolve))
      for (const file of batch) found.add(file)
      busy = false
    },
  })
  assert.equal(busy, false)
  assert.equal(found.size, 205)
  assert.deepEqual(result, { visited: 3305, partial: false })
})

test('根及祖先联接、子目录回环和失联目录不会泄露外部程序或遮挡其他来源', async (t) => {
  const { root, other, put } = await fixture(t)
  const own = await put('目录/采集.exe')
  await put('深处/外部.exe', other)
  const alias = path.join(root, '别名')
  await symlink(other, alias, 'junction')
  await symlink(root, path.join(root, '环'), 'junction')
  const result = await scan([root, alias, path.join(alias, '深处'), path.join(other, '缺失')])
  assert.deepEqual(result.files, [own])
  assert.equal(result.partial, true)
})

test('在待扫描子目录被换为联接之后不会继续采集', async (t) => {
  const { root, other, put } = await fixture(t)
  const dir = path.join(root, 'Z')
  await put('Z/旧.exe')
  await put('外部.exe', other)
  for (let i = 0; i < 101; i++) await writeFile(path.join(root, `${i}.exe`), '')
  const files = []
  let replaced = false
  await scanPrograms([root], {
    mode: 'programs',
    async onBatch(batch) {
      files.push(...batch)
      if (!replaced) {
        replaced = true
        await rename(dir, path.join(other, '旧目录'))
        await symlink(other, dir, 'junction')
      }
    },
  })
  assert.ok(replaced)
  assert.equal(
    files.some((file) => file.includes('外部.exe')),
    false,
  )
})

test('取消后不再提交，回调异常原样返回且不遗留遍历句柄', async (t) => {
  const { root } = await fixture(t)
  for (let i = 0; i < 105; i++) await writeFile(path.join(root, `${i}.exe`), '')
  const abort = new AbortController()
  let calls = 0
  await assert.rejects(
    scan([root], {
      signal: abort.signal,
      onBatch: () => {
        calls++
        abort.abort()
      },
    }),
    { name: 'AbortError' },
  )
  assert.equal(calls, 1)
  await assert.rejects(scan([root], { signal: abort.signal }), { name: 'AbortError' })
  await assert.rejects(
    scan([root], {
      async onBatch() {
        throw Error('批次失败')
      },
    }),
    /批次失败/,
  )
  assert.equal((await scan([root])).files.length, 105)
})
