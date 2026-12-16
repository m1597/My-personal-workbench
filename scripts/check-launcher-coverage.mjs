import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdtemp, mkdir, writeFile, rename, rm } from 'node:fs/promises'
import { createLauncher } from '../components/toolkit/launcher.mjs'
import { watchPrograms } from '../components/toolkit/launcher-watch.mjs'
import { setTimeout as wait } from 'node:timers/promises'

test('Windows observes a nested portable application installed after the first query', {
  skip: process.platform !== 'win32',
  timeout: 15000,
}, async (t) => {
  const { opts, make, launches } = await setup(t)
  const launcher = createLauncher({ ...opts, watch: watchPrograms })
  t.after(() => launcher.stop())
  assert.equal((await launcher.search('LateArrival')).rows.length, 0)
  async function expectChange() {
    for (let i = 0; i < 60 && !launcher.needsRefresh(); i++) await wait(100)
    assert.ok(launcher.needsRefresh())
  }
  const late = await make('portable/Version.4/bin/LateArrival.exe')
  await expectChange()
  const { rows } = await launcher.search('LateArrival')
  assert.equal(rows.length, 1)
  await rm(late)
  await assert.rejects(launcher.open(rows[0].id))
  await expectChange()
  assert.equal((await launcher.search('LateArrival')).rows.length, 0)
  assert.deepEqual(launches, [])
  launcher.stop()
})

async function setup(t) {
  const base = await mkdtemp(path.resolve('tmp-launch-'))
  const make = async (leaf) => {
    const file = path.join(base, leaf)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, 'test')
    return file
  }
  const link = await make('desktop/work/绘画助手.lnk')
  const app = await make('portable/九号工作区/2025/Clip Studio Paint.exe')
  const other = await make('portable/another/Clip Studio Paint.exe')
  const reg = await make('outside/OrcaRunner.exe')
  const raw = await make('files/OrcaFile.exe')
  const launches = [],
    reveals = []
  let count = 0
  const programs = [path.join(base, 'portable')]
  const links = new Map([[link, app]])
  const opts = {
    apps: [path.join(base, 'desktop')],
    roots: () => [path.join(base, 'files')],
    programRoots: () => programs,
    registered: async () => {
      count++
      return [
        { name: '工作流工作台', target: reg },
        { name: 'PaintBundle', target: app },
      ]
    },
    resolveApp: (file) => links.get(file),
    launch: (p) => launches.push(p),
    reveal: (p) => reveals.push(p),
  }
  const launcher = createLauncher(opts)
  t.after(async () => {
    launcher.stop()
    await rm(base, { recursive: true, force: true })
  })
  return {
    launcher,
    opts,
    make,
    app,
    other,
    reg,
    raw,
    link,
    links,
    programs,
    launches,
    reveals,
    calls: () => count,
  }
}

test('program discovery reacts to a later install, move and uninstall without a manual refresh', async (t) => {
  const { opts, make, calls } = await setup(t)
  let dirty, watched
  const launcher = createLauncher({
    ...opts,
    watch: (dirs, { onDirty, signal }) => {
      if (dirs.includes(opts.programRoots()[0])) {
        dirty = onDirty
        watched = signal
      }
      return { supported: true }
    },
  })
  t.after(() => launcher.stop())
  assert.equal((await launcher.search('NewSuite')).rows.length, 0)
  assert.equal(launcher.needsRefresh(), false)
  const added = await make('portable/NewSuite/bin/Run.exe')
  dirty()
  assert.equal(launcher.needsRefresh(), true)
  const match = await launcher.search('newSuite')
  assert.equal(match.rows[0].name, 'Run')
  assert.equal(launcher.needsRefresh(), false)
  await rename(added, added + '.bak')
  dirty()
  assert.equal((await launcher.search('NewSuite')).rows.length, 0)
  assert.equal(calls(), 1, 'directory changes should not re-read unrelated registry sources')
  launcher.stop()
  assert.ok(watched.aborted)
})
test('the same build finds per-machine installation folders and newly registered names', async (t) => {
  const { opts, make } = await setup(t)
  let now = 0,
    records = [],
    locations = []
  const launcher = createLauncher({
    ...opts,
    registered: async () => records,
    installed: async () => locations,
    clock: () => now,
  })
  t.after(() => launcher.stop())
  assert.equal((await launcher.search('银河')).rows.length, 0)
  const one = await make('other-drive/odd/path/bin/onestart.exe')
  const two = await make('another-location/program.exe')
  locations = [{ root: path.dirname(path.dirname(one)), name: '银河编辑器' }]
  records = [{ name: '小众播放器', target: two }]
  now += 61000
  assert.ok(launcher.needsRefresh())
  assert.equal((await launcher.search('银河')).rows[0].name, 'onestart')
  assert.equal((await launcher.search('小众播放器')).rows[0].name, '小众播放器')
  locations = []
  records = []
  now += 61000
  assert.equal((await launcher.search('银河')).rows.length, 0)
  assert.equal((await launcher.search('小众播放器')).rows.length, 0)
})
test('finds portable and registered apps by alias, initials, parent project and target; keeps same-name copies', async (t) => {
  const { launcher, app, other, reg, launches, calls } = await setup(t)
  for (const [q, want] of [
    ['绘画助手', app],
    ['九号 工作区', app],
    ['PaintBundle', app],
    ['工作流', reg],
    ['orca runner', reg],
    ['another', other],
  ]) {
    const { rows } = await launcher.search(q)
    assert.equal(rows[0]?.type, 'app', q)
    await launcher.open(rows[0].id)
    assert.equal(launches.at(-1), want)
  }
  assert.equal((await launcher.search('clip studio')).rows.length, 2)
  assert.equal((await launcher.search('CSP')).rows.length, 2)
  assert.equal(calls(), 1)
})
test('a file-only directory never gains app launch privileges, removed roots invalidate results', async (t) => {
  const { launcher, programs, raw, launches, reveals } = await setup(t)
  const { rows } = await launcher.search('OrcaFile')
  assert.equal(rows[0].type, 'file')
  await launcher.open(rows[0].id)
  assert.deepEqual(reveals, [raw])
  const old = await launcher.search('another')
  assert.equal(old.rows.length, 1)
  programs.length = 0
  await assert.rejects(launcher.open(old.rows[0].id))
  assert.deepEqual(launches, [])
})
test('rejects executable replacement and shortcut retarget after display', async (t) => {
  const { launcher, make, other, links, link, reg, launches } = await setup(t)
  const old = await launcher.search('another')
  assert.equal(old.rows.length, 1)
  await rename(other, other + '.old')
  await make('portable/another/Clip Studio Paint.exe')
  await assert.rejects(launcher.open(old.rows[0].id))
  const alias = await launcher.search('绘画助手')
  links.set(link, reg)
  await assert.rejects(launcher.open(alias.rows[0].id))
  assert.deepEqual(launches, [])
})
test('parameterized shortcut can be found and located but never executes a command', async (t) => {
  const { launcher, links, link, reveals, launches } = await setup(t)
  links.set(link, { locateOnly: true })
  const { rows } = await launcher.search('绘画助手')
  assert.equal(rows[0]?.type, 'file')
  await launcher.open(rows[0].id)
  assert.deepEqual(reveals, [link])
  assert.deepEqual(launches, [])
})
test('refresh finds new files, stop cancels pending work and invalidates ids', async (t) => {
  const { launcher, make, calls } = await setup(t)
  assert.equal((await launcher.search('NewThing')).rows.length, 0)
  await make('portable/bin/NewThing.exe')
  launcher.stop()
  const newResult = await launcher.search('NewThing')
  assert.equal(newResult.rows.length, 1)
  assert.equal(calls(), 2)
  launcher.stop()
  await assert.rejects(launcher.open(newResult.rows[0].id))
})
