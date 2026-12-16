// Run after build:prototype. All commands go through the isolated test shell.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron as electron, expect } from '@playwright/test'
import { offlineSourceRepository } from './music-source-fixture.mjs'

await mkdir('tmp', { recursive: true })
const root = await mkdtemp(path.resolve('tmp/platform-lifecycle-'))
const prototype = path.resolve('dist/component-prototype')
const samples = []
console.log(root)
const app = await electron.launch({
  args: [
    path.join(prototype, 'host'),
    '--mode=workbench',
    '--component=' + path.join(prototype, 'component'),
    '--workbench=' + path.join(prototype, 'workbench/index.html'),
    '--user-data-dir=' + path.join(root, 'profile'),
    '--mute-audio',
  ],
  env: { ...process.env, WORKBENCH_TEST_BACKGROUND: '1' },
})
try {
  const page = await app.firstWindow()
  await offlineSourceRepository(app)
  await page.waitForSelector('.quick-start')
  const sample = async (stage) => {
    await delay(350)
    const data = await app.evaluate(
      async (
        { app, BrowserWindow, BaseWindow, webContents, ipcMain, nativeTheme, screen, session },
        warmed,
      ) => {
        const shell = BrowserWindow.getAllWindows().find((w) => w.getTitle().includes('FitBay'))
        const windows = BaseWindow.getAllWindows()
        const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x))
        if (
          !app.commandLine.hasSwitch('mute-audio') ||
          windows.some((w) => {
            const { x, width } = w.getBounds()
            return w.isFocusable() || x + width > left
          })
        )
          throw Error('必须离屏静音且不可聚焦')
        const metrics = app.getAppMetrics()
        const listeners = (target) =>
          target.eventNames().reduce((n, name) => n + target.listenerCount(name), 0)
        const contents = webContents.getAllWebContents()
        const music = contents.find((c) => c.getURL().includes('/music/index.html'))
        return {
          processes: metrics.length,
          processMemory: metrics.map(({ pid, type, name, serviceName, memory }) => ({
            pid,
            type,
            name,
            serviceName,
            privateKiB: memory.privateBytes,
          })),
          privateKiB: metrics.reduce((n, m) => n + (m.memory.privateBytes ?? 0), 0),
          windows: windows.length,
          hidden: windows.filter((w) => !w.isVisible()).length,
          views: shell.contentView.children.length,
          contents: contents.length,
          musicId: music?.id,
          listeners: [ipcMain, nativeTheme, shell].map(listeners),
          shellCacheBytes: await shell.webContents.session.getCacheSize(),
          musicCacheBytes: warmed
            ? await session.fromPartition('persist:fitbay-music-player').getCacheSize()
            : undefined,
        }
      },
      stage !== 'idle',
    )
    samples.push({ stage, ...data })
    console.log(stage, data.processes, data.windows, data.views, data.contents, data.listeners)
    return data
  }
  async function open(key) {
    const result = await page.evaluate((key) => window[key].open(), key)
    assert.ok(result.ok, result.error)
    await expect
      .poll(() => page.evaluate(async (key) => (await window[key].status()).mode, key))
      .toBe('docked')
  }
  const idle = await sample('idle')
  const stopped = []
  for (let i = 1; i <= 3; i++) {
    await open('musicDock')
    const music = await sample('music-' + i)
    assert.ok(music.musicId)
    await open('componentHost')
    const both = await sample('both-' + i)
    assert.equal(both.views, idle.views + 2)
    assert.equal(both.contents, idle.contents + 2)
    await page.evaluate(async () => {
      await window.musicDock.keepRunning(true)
      await window.musicDock.close()
    })
    await expect
      .poll(() => page.evaluate(async () => (await window.musicDock.status()).presentation))
      .toBe('background')
    assert.equal((await sample('background-' + i)).musicId, music.musicId)
    await page.evaluate(() => window.musicDock.toggleVisibility())
    await expect(page.getByRole('tab', { name: 'Music', exact: true })).toBeVisible()
    assert.equal((await sample('restored-' + i)).musicId, music.musicId)
    await page.evaluate(() => window.musicDock.detach())
    await app.evaluate(({ BaseWindow }) =>
      BaseWindow.getAllWindows()
        .find((w) => w.getTitle() === 'Music')
        .close(),
    )
    const hidden = await sample('hidden-' + i)
    assert.equal(hidden.musicId, music.musicId)
    assert.equal(hidden.hidden, idle.hidden + 1)
    await page.evaluate(() => window.musicDock.toggleVisibility())
    const shown = await sample('shown-' + i)
    assert.equal(shown.musicId, music.musicId)
    assert.equal(shown.hidden, idle.hidden)
    await page.evaluate(async () => {
      await window.componentHost.stop()
      await window.musicDock.stop()
    })
    await expect(page.locator('.quick-start')).toBeVisible()
    stopped.push(await sample('stopped-' + i))
  }
  for (const state of stopped) {
    for (const key of ['views', 'contents', 'windows', 'hidden', 'listeners'])
      assert.deepEqual(state[key], idle[key], key + ' 应恢复空闲基线')
  }
  await delay(5000)
  const settled = await sample('settled')
  // A shared Chromium service surviving multiple cycles is different from one new PID per cycle.
  const cold = new Set(idle.processMemory.map((m) => m.pid))
  for (const m of settled.processMemory) {
    if (m.type !== 'Utility' || cold.has(m.pid)) continue
    console.log(
      'Utility',
      m.serviceName ?? m.name ?? 'unknown',
      m.pid,
      'stopped/settled KiB',
      [...stopped, settled].map(
        (s) => s.processMemory.find((p) => p.pid === m.pid)?.privateKiB ?? null,
      ),
    )
  }
  // A stop sent while discovery is awaiting disk I/O must win over the earlier open.
  for (const key of ['componentHost', 'musicDock']) {
    const result = await page.evaluate(async (key) => {
      const bridge = window[key]
      const [opening] = await Promise.all([bridge.open(), bridge.stop()])
      return { opening, status: await bridge.status() }
    }, key)
    const cancelled = await sample('cancel-' + key)
    console.log(key, result.opening, result.status.phase)
    assert.equal(result.status.phase, 'stopped', '停止后不能被进行中的打开请求复活')
    assert.equal(cancelled.contents, idle.contents)
    assert.equal(cancelled.views, idle.views)
    await open(key)
    await page.evaluate((key) => window[key].stop(), key)
  }
  // Only crash the disposable sample renderer. The dock slot must remain available for retry.
  await open('componentHost')
  await app.evaluate(({ webContents }) => {
    const component = webContents
      .getAllWebContents()
      .find((c) => c.getURL().includes('/component/index.html'))
    if (!component) throw Error('未找到隔离示例组件')
    component.forcefullyCrashRenderer()
  })
  await expect
    .poll(() => page.evaluate(async () => (await window.componentHost.status()).phase))
    .toBe('crashed')
  await expect
    .poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().length))
    .toBe(idle.contents)
  const crashed = await sample('crashed')
  assert.equal(crashed.views, idle.views)
  await open('componentHost')
  assert.equal((await sample('reopened')).views, idle.views + 1)
  await page.evaluate(() => window.componentHost.stop())
} finally {
  await app.close()
  await writeFile(path.join(root, 'samples.json'), JSON.stringify(samples, null, 2))
}
