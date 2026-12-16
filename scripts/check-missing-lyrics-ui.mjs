import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, writeFile, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { _electron as electron, expect } from '@playwright/test'
import { MusicStore } from '../components/music/store.mjs'
import { recording } from '../components/music/offline-source.mjs'
import { openMusicSurface } from './discovery-fixture.mjs'
await mkdir('tmp', { recursive: true })
const dir = await mkdtemp(path.resolve('tmp/missing-ui-'))
const profile = path.join(dir, 'profile')
const store = new MusicStore(path.join(profile, 'fitbay-music'))
store.set('lx-bootstrap', 'done')
store.set('music-guide-v1', 1)
store.set('music-media-keys', 'off')
const code = `// @name MissingFixture
lx.on('request',({action,info})=>{
 if(action==='search'){const name=info.keyword.split(' ')[0];return [{id:name,name,singer:'艺人',durationSeconds:20}]}
 if(action==='lyric')return {lyric:'[00:01]测试歌词'}
 throw Error('禁止音频请求')
})
lx.send('inited',{sources:{wy:{actions:['search','musicUrl','lyric'],qualitys:['320k']}}})`
const source = path.join(dir, 'fixture.js')
await writeFile(source, code)
const hash = (v) => createHash('sha256').update(v).digest('hex')
for (const title of ['已有', '缺一', '缺二', '临时']) {
  const file = path.join(dir, title + '.wav')
  const bytes = recording('fitbay-tone-1')
  await writeFile(file, bytes)
  store.library.upsert({ title, file, artist: '艺人', album: '', duration: 20 })
  const id = store.db.prepare('SELECT id FROM local_tracks WHERE file=?').get(file).id
  store.db
    .prepare(
      'INSERT INTO recording_copies(version,local,automatic,source,platform,sourceId,quality,digest,artScope) VALUES(?,?,?,?,?,?,?,?,?)',
    )
    .run(title, id, 0, 'MissingFixture', 'wy', title, '320k', hash(bytes), hash(code))
}
store.db.close()
await writeFile(path.join(dir, '已有.lrc'), '用户手工歌词')
const docked = process.argv.includes('--docked')
const app = await electron.launch({
  args: [
    path.resolve('dist/component-prototype/host'),
    docked ? '--mode=workbench' : '--mode=music',
    '--mute-audio',
    '--user-data-dir=' + profile,
    '--workbench=' + path.resolve('out/renderer/index.html'),
  ],
  env: { ...process.env, WORKBENCH_TEST_BACKGROUND: '1' },
})
try {
  const page = await openMusicSurface(app, docked)
  await app.evaluate(({ dialog, BaseWindow, app }, file) => {
    if (
      !app.commandLine.hasSwitch('mute-audio') ||
      BaseWindow.getAllWindows().some((w) => w.isFocusable())
    )
      throw Error('要求后台静音')
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, source)
  await page.evaluate(() => window.music.lxImport())
  await page.getByRole('tab', { name: '曲库', exact: true }).click()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const rows = page.locator('.library-row .library-name strong')
  await expect(rows).toHaveCount(4)
  await button('缺失歌词').click({ timeout: 3000 })
  await expect(rows).toHaveCount(3)
  assert.deepEqual(
    (await readdir(dir)).filter((f) => f.endsWith('.lrc')),
    ['已有.lrc'],
  )
  await writeFile(path.join(dir, '临时.lrc'), '补取前手写')
  for (const width of [1080, 420]) {
    await page.setViewportSize({ width, height: 720 })
    await page.screenshot({
      path: path.join(dir, width + '.png'),
      style: ':root{background:var(--base)!important}',
    })
    assert.ok(
      await page.locator('.library-title').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    )
  }
  if (docked) {
    const input = page.getByLabel('搜索本地歌曲', { exact: true })
    await input.fill('缺一')
    await expect(rows).toHaveCount(1)
    await button('多选').click()
    await page.getByLabel('选择缺一', { exact: true }).check()
    await button('仅补缺失歌词（1）').click()
    await expect(rows).toHaveCount(0, { timeout: 12000 })
    assert.ok(!(await readdir(dir)).includes('缺二.lrc'))
    await button('退出多选').click()
    await input.fill('')
    await expect(rows).toHaveCount(2)
    await button('仅补缺失歌词（2）').click()
  } else await button('仅补缺失歌词（3）').click({ timeout: 4000 })
  await expect(rows).toHaveCount(0, { timeout: 12000 })
  for (const title of ['缺一', '缺二'])
    assert.equal(await readFile(path.join(dir, title + '.lrc'), 'utf8'), '[00:01]测试歌词')
  assert.equal(await readFile(path.join(dir, '临时.lrc'), 'utf8'), '补取前手写')
  assert.equal(await readFile(path.join(dir, '已有.lrc'), 'utf8'), '用户手工歌词')
  await button('缺失歌词').click()
  await expect(rows).toHaveCount(4)
  console.log('PASS 缺失筛选、确认补词、手工保护、列表刷新', dir)
} finally {
  await app.close()
}
