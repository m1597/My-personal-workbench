import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { createLauncher } from '../components/toolkit/launcher.mjs'

// Use only the disposable tree. Shortcut resolution, installed products and all system actions
// are supplied by this fixture, never by the user's shell or registry.
async function fixture(t) {
  await mkdir('tmp', { recursive: true })
  const base = await mkdtemp(path.resolve('tmp/launcher-project-'))
  const dir = (name) => path.join(base, name)
  const put = async (name) => {
    const file = dir(name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, 'fixture', { flag: 'wx' })
    return file
  }
  const links = new Map(),
    reveals = [],
    launches = [],
    watched = []
  const files = [],
    programs = [],
    apps = []
  let now = 0
  const launcher = createLauncher({
    apps,
    roots: () => files,
    programRoots: () => programs,
    resolveApp: (file) => links.get(file),
    reveal: (file) => reveals.push(file),
    launch: (file) => launches.push(file),
    clock: () => now,
    watch: (roots) => {
      watched.push(...roots)
      return { supported: true }
    },
  })
  t.after(async () => {
    launcher.stop()
    await rm(base, { recursive: true, force: true })
  })
  return {
    launcher,
    files,
    programs,
    apps,
    links,
    reveals,
    launches,
    watched,
    dir,
    put,
    advance: () => {
      now += 3000
    },
  }
}

test('文件目录可定位项目和文件，嵌套根不重复，项目里的程序仍只定位', async (t) => {
  const { launcher, files, dir, put, reveals, launches, watched } = await fixture(t)
  const program = await put('项目/归档/星图 Studio/bin/便携版.exe')
  await put('项目/归档/星图 Studio/星图设计.md')
  files.push(dir('项目'), dir('项目/归档'))
  assert.deepEqual((await launcher.search('')).rows, [])
  const { rows } = await launcher.search('星图')
  assert.deepEqual(rows.map((r) => r.name).sort(), ['星图 Studio', '星图设计.md'])
  const folder = rows.find((r) => r.name === '星图 Studio')
  assert.equal(folder.type, 'file')
  await launcher.open(folder.id)
  const app = (await launcher.search('便携版')).rows[0]
  await launcher.open(app.id)
  assert.deepEqual(reveals, [dir('项目/归档/星图 Studio'), program])
  assert.deepEqual(launches, [])
  assert.deepEqual(watched, [])
  const selected = (await launcher.search('星图 Studio')).rows[0]
  files.length = 0
  await assert.rejects(launcher.open(selected.id), /目录已移除/)
  assert.equal(reveals.length, 2)
})

test('快捷方式先到，外部本地目标稍后落盘，不监听或枚举目标的兄弟文件', async (t) => {
  const { launcher, apps, dir, put, links, advance, watched, launches } = await fixture(t)
  apps.push(dir('菜单'))
  const link = await put('菜单/星图助手.lnk')
  const target = dir('外部/v2/bin/editor.exe')
  links.set(link, target)
  assert.equal((await launcher.search('星图助手')).rows.length, 0)
  await put('外部/v2/bin/editor.exe')
  await put('外部/v2/bin/无关应用.exe')
  assert.equal(await launcher.checkChanges(), false)
  advance()
  assert.ok(await launcher.checkChanges())
  const { rows } = await launcher.search('星图助手')
  assert.equal(rows.length, 1)
  await launcher.open(rows[0].id)
  assert.deepEqual(launches, [target])
  assert.equal((await launcher.search('无关应用')).rows.length, 0)
  assert.ok(watched.every((root) => root === dir('菜单')))
})

test('普通目录不被首个大目录耗尽搜索预算', async (t) => {
  const { launcher, files, dir, put } = await fixture(t)
  files.push(dir('杂项'), dir('工作'))
  for (let i = 0; i < 45; i++) await put('杂项/报价' + i + '.txt')
  await put('工作/报价.xls')
  const { rows, partial } = await launcher.search('报价')
  assert.ok(partial)
  assert.equal(rows.length, 40)
  assert.ok(rows.some((r) => r.name === '报价.xls'))
})

test('不同项目中的便携程序可按项目检索，新结果替换后拒绝旧选择', async (t) => {
  const { launcher, programs, dir, put, launches } = await fixture(t)
  programs.push(dir('便携'))
  const original = await put('便携/星图 Studio/发布版/bin/Run.exe')
  await put('便携/星图工坊/发布版/bin/Run.exe')
  const { rows } = await launcher.search('Studio Run')
  assert.equal(rows.length, 1)
  await rename(original, original + '.old')
  await put('便携/星图 Studio/发布版/bin/Run.exe')
  await assert.rejects(launcher.open(rows[0].id))
  assert.deepEqual(launches, [])
  assert.ok(await launcher.checkChanges())
  assert.notEqual((await launcher.search('Studio Run')).rows[0].revision, rows[0].revision)
})

test('重复快捷方式不会挤占结果限额，别名可替换已入选的弱匹配', async (t) => {
  const { launcher, programs, apps, dir, put, links } = await fixture(t)
  programs.push(dir('工具'))
  apps.push(dir('菜单'))
  for (let i = 0; i < 60; i++) {
    const target = await put('工具/Editor' + i + '.exe')
    links.set(await put('菜单/Editor' + i + '副本.lnk'), target)
    if (i === 59) links.set(await put('工具/Editor.lnk'), target)
  }
  const result = await launcher.search('Editor')
  assert.equal(result.rows.length, 60)
  assert.equal(result.partial, false)
  assert.equal(result.rows[0].name, 'Editor')
  assert.equal(new Set(result.rows.map((row) => row.revision)).size, 60)
})

test('宽查询只保留前 60 名，尾部精确名称和同目标别名仍有优先级', {
  skip: !global.gc,
}, async (t) => {
  const { launcher, programs, dir, put, links } = await fixture(t)
  programs.push(dir('便携'))
  for (let i = 0; i < 2400; i++) await put('便携/项目/Runner' + String(i).padStart(4, '0') + '.exe')
  const target = await put('便携/项目/ZZRunner.exe')
  links.set(await put('便携/项目/Runner.lnk'), target)
  const used = () => {
    global.gc()
    return process.memoryUsage().heapUsed
  }
  const before = used()
  const initial = await launcher.search('Runner')
  assert.equal(initial.indexed, 2402)
  assert.equal(initial.partial, true)
  assert.equal(initial.rows.length, 60)
  assert.equal(initial.rows[0].name, 'Runner')
  assert.equal(initial.rows.at(-1).name, 'Runner0058')
  assert.equal((await launcher.search('ZZRunner')).rows.length, 1)
  const retained = used() - before
  const samples = []
  for (let i = 0; i < 5; i++) {
    const start = used()
    const begin = performance.now()
    await launcher.search('Runner')
    samples.push([
      process.memoryUsage().heapUsed - start,
      Math.round((performance.now() - begin) * 100) / 100,
    ])
  }
  launcher.stop()
  // Heap deltas depend on runtime and path length. Report the median for like-for-like runs.
  const median = (column) => samples.map((row) => row[column]).sort((a, b) => a - b)[2]
  console.log({
    retained,
    samples,
    medianBytes: median(0),
    medianMs: median(1),
    afterStop: used() - before,
  })
})
