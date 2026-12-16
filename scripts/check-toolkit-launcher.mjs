import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import * as fs from 'node:fs/promises'
import { createLauncher } from '../components/toolkit/launcher.mjs'

async function fixture(t) {
  const base = await fs.mkdtemp(path.resolve('tmp-launch-'))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const dir = path.join(base, 'docs'),
    other = path.join(base, 'other'),
    apps = path.join(base, 'apps')
  for (const folder of [dir, other, apps]) await fs.mkdir(folder)
  for (const folder of [dir, other]) await fs.writeFile(path.join(folder, 'sample.txt'), '')
  const actions = []
  const make = (roots, target) =>
    createLauncher({
      apps: [apps],
      roots: () => roots,
      resolveApp: () => target,
      launch: (p) => actions.push(p),
      reveal: (p) => actions.push(p),
    })
  return { dir, other, apps, actions, make }
}
test('首次搜索时不存在的安装目录和便携目录出现后，自动发现且不监听父目录', async (t) => {
  const { apps, dir, other } = await fixture(t)
  const programs = path.join(dir, 'Programs')
  const portable = path.join(other, '便携工具')
  const watched = []
  let now = 0
  const launcher = createLauncher({
    apps: [apps],
    programs: [programs],
    programRoots: () => [portable],
    roots: () => [],
    watch: (dirs) => {
      watched.push(...dirs)
      return { supported: true }
    },
    clock: () => now,
  })
  t.after(() => launcher.stop())
  assert.deepEqual((await launcher.search('助手')).rows, [])
  assert.deepEqual(watched, [apps])
  now += 3000
  assert.equal(await launcher.checkChanges(), false)
  for (const root of [programs, portable]) {
    await fs.mkdir(path.join(root, '新版', 'bin'), { recursive: true })
    await fs.writeFile(path.join(root, '新版', 'bin', '助手.exe'), 'fixture')
  }
  now += 3000
  assert.equal(await launcher.checkChanges(), true)
  const result = await launcher.search('助手')
  assert.equal(result.rows.length, 2)
  assert.equal(result.partial, false)
  assert.deepEqual(new Set(watched), new Set([apps, programs, portable]))
  assert.equal(await launcher.checkChanges(), false)
  await fs.rm(portable, { recursive: true })
  launcher.stop()
  assert.equal((await launcher.search('助手')).rows.length, 1)
  await fs.mkdir(portable)
  await fs.writeFile(path.join(portable, '随身助手.exe'), 'fixture')
  now += 3000
  assert.equal((await launcher.search('随身助手')).rows.length, 1)
})

test('安装名称覆盖常见和手选软件目录，变更后撤销旧别名，不为普通文件授予启动权限', async (t) => {
  const { apps, dir, other, actions } = await fixture(t)
  const roots = [dir, other].map((d) => path.join(d, 'Vendor', 'Suite'))
  for (const root of roots) {
    await fs.mkdir(path.join(root, 'bin'), { recursive: true })
    await fs.writeFile(path.join(root, 'bin', 'Runner.exe'), 'fixture')
  }
  let now = 0,
    name = '星图编辑器'
  await fs.writeFile(path.join(apps, '星图编辑器.exe'), 'file only')
  const launcher = createLauncher({
    apps: [],
    programs: [dir],
    programRoots: () => [other],
    roots: () => [apps],
    installed: async () => roots.map((root) => ({ name, root })),
    launch: (p) => actions.push(p),
    clock: () => now,
    watch: () => ({ supported: true }),
  })
  t.after(() => launcher.stop())
  const result = await launcher.search(name)
  assert.equal(result.rows.length, 3)
  assert.equal(result.indexed, 2)
  assert.equal(result.rows.at(-1).type, 'file')
  for (const row of result.rows.slice(0, 2)) {
    assert.equal(row.type, 'app')
    assert.match(row.detail, /星图编辑器/)
    await launcher.open(row.id)
  }
  assert.deepEqual(
    new Set(actions),
    new Set(roots.map((root) => path.join(root, 'bin', 'Runner.exe'))),
  )
  name = '新产品名'
  now += 61000
  assert.deepEqual(
    (await launcher.search('星图编辑器')).rows.map((r) => r.type),
    ['file'],
  )
  assert.equal((await launcher.search(name)).rows.length, 2)
})

test('同名快捷方式改指同目录另一应用或目标被替换后，刷新不能沿用先前选择', async (t) => {
  const { apps, dir } = await fixture(t)
  await fs.writeFile(path.join(apps, '画图.lnk'), '')
  const one = path.join(dir, 'one.exe'),
    two = path.join(dir, 'two.exe')
  await fs.writeFile(one, 'one')
  await fs.writeFile(two, 'two')
  let target = one
  const launcher = createLauncher({ apps: [apps], roots: () => [], resolveApp: () => target })
  t.after(() => launcher.stop())
  async function refresh() {
    launcher.stop()
    return (await launcher.search('画图')).rows[0]
  }
  const first = await refresh()
  assert.equal(first.revision, (await refresh()).revision)
  target = two
  const second = await refresh()
  assert.notEqual(first.revision, second.revision)
  assert.match(second.detail, /two\.exe/)
  await fs.writeFile(two, 'replacement')
  assert.notEqual(second.revision, (await refresh()).revision)
})

test('replacing a selected folder by a junction cannot redirect a result', async (t) => {
  const { dir, other, actions, make } = await fixture(t)
  const launcher = make([dir])
  const { rows } = await launcher.search('sample')
  await fs.rename(dir, dir + '-old')
  await fs.symlink(other, dir, 'junction')
  await assert.rejects(launcher.open(rows[0].id))
  assert.deepEqual(actions, [])
})
test('a configured folder behind a junction cannot expand the search scope', async (t) => {
  const { dir, other, make } = await fixture(t)
  await fs.mkdir(path.join(other, 'sub'))
  await fs.writeFile(path.join(other, 'sub', 'sample.txt'), '')
  await fs.symlink(other, path.join(dir, 'alias'), 'junction')
  assert.deepEqual((await make([path.join(dir, 'alias', 'sub')]).search('sample')).rows, [])
})
test('start menu rejects remote paths, alternate streams and missing executables', async (t) => {
  const { apps, make } = await fixture(t)
  await fs.writeFile(path.join(apps, 'sample.lnk'), '')
  for (const target of [
    '//server/share/sample.exe',
    process.execPath + ':other.exe',
    path.join(apps, 'missing.exe'),
  ]) {
    assert.deepEqual((await make([], target).search('sample')).rows, [])
  }
})
test('removing an executable or stopping during confirmation cancels launch', async (t) => {
  const { apps, make, actions } = await fixture(t)
  const target = path.join(apps, 'sample.exe')
  await fs.writeFile(path.join(apps, 'sample.lnk'), '')
  await fs.writeFile(target, '')
  const launcher = make([], target)
  const { rows } = await launcher.search('sample')
  await fs.unlink(target)
  await assert.rejects(launcher.open(rows[0].id))
  await fs.writeFile(target, '')
  const pending = launcher.open(rows[0].id)
  launcher.stop()
  await assert.rejects(pending)
  assert.deepEqual(actions, [])
})
test('Enter during search cannot open a future result', async (t) => {
  class Element {
    children = []
    isConnected = true
    append(...items) {
      this.children.push(...items)
    }
    replaceChildren() {
      this.children = []
    }
    querySelector() {
      return this.children[0]
    }
    setAttribute() {}
    focus() {}
  }
  for (const [name, value] of Object.entries({
    document: { createElement: () => new Element() },
    HTMLElement: Element,
    customElements: { get: () => true },
  })) {
    globalThis[name] = value
    t.after(() => Reflect.deleteProperty(globalThis, name))
  }
  const { launcherView } = await import('../components/toolkit/launcher-view.js')
  const panel = new Element(),
    actions = []
  let revision = 'one'
  const api = {
    launcherRefresh: async () => {},
    launcherRoots: async () => [],
    launcherSearch: async () => ({ rows: [{ id: 'a', type: 'app', name: 'A', revision }] }),
    launcherOpen: (id) => actions.push(id),
  }
  launcherView(panel, api, (_, click) => ({ click }), assert.fail)
  const input = panel.children[1]
  input.value = 'a'
  const enter = () => input.onkeydown({ key: 'Enter', isTrusted: true })
  enter()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(actions, [])
  const first = panel.children[3].children[0]
  await first.onclick({ isTrusted: false })
  input.onkeydown({ key: 'Enter', isTrusted: false })
  assert.deepEqual(actions, [])
  await first.onclick({ isTrusted: true })
  assert.deepEqual(actions, ['a'])
  enter()
  assert.deepEqual(actions, ['a', 'a'])
  await new Promise((resolve) => setImmediate(resolve))
  revision = 'two'
  await panel.children[0].children[1].click()
  enter()
  assert.deepEqual(actions, ['a', 'a'])
  assert.match(panel.children[2].textContent, /重新选择/)
  panel.isConnected = false
  await first.onclick({ isTrusted: true })
  assert.deepEqual(actions, ['a', 'a'])
})
