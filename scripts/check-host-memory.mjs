// Run after build:prototype. Probe the built host in a private copy, never a user's profile.
import assert from 'node:assert/strict'
import { appendFile, cp, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron as electron, expect } from '@playwright/test'
import { offlineSourceRepository } from './music-source-fixture.mjs'

const prototype = path.resolve('dist/component-prototype')
await mkdir('tmp', { recursive: true })
const dir = await mkdtemp(path.resolve('tmp/host-memory-'))
const host = path.join(dir, 'host')
const profile = path.join(dir, 'profile')
await cp(path.join(prototype, 'host'), host, { recursive: true })
await cp(path.join(prototype, 'music'), path.join(dir, 'music'), { recursive: true })
// Observe module evaluation independently of any product implementation flags.
await appendFile(path.join(host, 'music-service.mjs'), '\nprocess.fitbayMusicLoaded = true\n')
const albums = path.join(host, 'music/albums.mjs')
await rename(albums, path.join(host, 'music/actual-albums.mjs'))
await writeFile(
  albums,
  `export * from './actual-albums.mjs'
  import { AlbumLibrary as Library } from './actual-albums.mjs'
  export class AlbumLibrary extends Library {
    constructor(db) {
      super(db)
      process.fitbayTestAlbums = this
    }
  }`,
)
// Exercise the handler even when a machine's AppData permissions prohibit a live pipe.
const pipe = path.join(host, 'music-source-pipe.mjs')
await rename(pipe, path.join(host, 'actual-pipe.mjs'))
await writeFile(
  pipe,
  `import { startSourcePipe as start } from './actual-pipe.mjs'
  export async function startSourcePipe(profile, call) {
    process.fitbayTestSource = call
    return start(profile, call)
  }`,
)
const app = await electron.launch({
  args: [
    host,
    '--mode=workbench',
    '--user-data-dir=' + profile,
    '--workbench=' + path.join(prototype, 'workbench/index.html'),
  ],
  env: { ...process.env, WORKBENCH_TEST_BACKGROUND: '1' },
})
try {
  const page = await app.firstWindow()
  await offlineSourceRepository(app)
  await page.waitForSelector('#root > *')
  assert.equal(
    await page.evaluate(async () => (await window.musicDock.inventory()).installed),
    true,
  )
  await delay(1500)
  const idle = await app.evaluate(({ app }) => {
    const metrics = app.getAppMetrics()
    return {
      musicLoaded: !!process.fitbayMusicLoaded,
      mainPrivateKiB: metrics.find((m) => m.pid === process.pid)?.memory.privateBytes,
      totalPrivateKiB: metrics.reduce((total, m) => total + (m.memory.privateBytes ?? 0), 0),
      processes: metrics.length,
      heapBytes: process.memoryUsage().heapUsed,
    }
  })
  console.log(JSON.stringify(idle))
  assert.equal(idle.musicLoaded, false, '空工作台查询组件清单不应加载音乐服务')
  // Exercise both cold-start paths, including two concurrent first requests without a window.
  const query = () =>
    app.evaluate(() =>
      process.fitbayTestSource('recent_tracks', { offset: 0 }, new AbortController().signal),
    )
  const open = async () => {
    const result = await page.evaluate(() => window.musicDock.show(false))
    assert.equal(result.ok, true, result.error)
    await expect
      .poll(() => page.evaluate(async () => (await window.musicDock.status()).phase))
      .toBe('ready')
  }
  if (process.argv.includes('--window-first')) await open()
  assert.deepEqual(await Promise.all([query(), query()]), [[], []])
  assert.equal(await app.evaluate(() => process.fitbayMusicLoaded), true)
  if (!process.argv.includes('--window-first')) await open()
  await app.evaluate(() => {
    const library = process.fitbayTestAlbums
    library.groups.set('sample', ['track'])
    library.coverCache.set('sample', { stamp: 'fixture', result: Promise.resolve('data:') })
    library.noCover.set('missing', 'fixture')
  })
  await page.evaluate(() => window.musicDock.stop())
  await expect
    .poll(() =>
      app.evaluate(() => {
        const { groups, coverCache, noCover } = process.fitbayTestAlbums
        return [groups.size, coverCache.size, noCover.size]
      }),
    )
    .toEqual([0, 0, 0])
  await open()
  assert.deepEqual(await query(), [])
  console.log('PASS 工作台空闲按需加载、Music 窗口和模拟的本机请求共用服务')
} finally {
  await app.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 4 })
}
