import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { _electron as electron, expect } from '@playwright/test'
import { MusicStore } from '../components/music/store.mjs'
import { checkDefaultCatalog } from './public-music-plugin-fixture.mjs'
import { writeFixtureRecording } from './music-recording-fixture.mjs'
import { openDiscovery, openMusicSurface } from './discovery-fixture.mjs'

await mkdir('tmp', { recursive: true })
const root = await mkdtemp(path.resolve('tmp/music-help-'))
const audioFile = path.join(root, '试听.wav')
await writeFixtureRecording(audioFile, 3, 120)
const topics = [
  ['怎样让 AI 只参考我选的歌？', /去重/],
  ['推荐权重怎样生效？', /100%/],
  ['移动文件和加入歌单有什么区别？', /歌词/],
]
const digest = 'a'.repeat(64)
const result = []
const modes = process.argv[2] ? [process.argv[2]] : ['music', 'workbench']
for (const mode of modes) {
  assert.ok(['music', 'workbench'].includes(mode))
  const docked = mode === 'workbench'
  const profile = path.join(root, mode)
  const store = new MusicStore(path.join(profile, 'fitbay-music'))
  store.set('music-plugin-install-rules', digest)
  store.library.upsert({ file: audioFile, title: '试听', artist: '测试', album: '', duration: 120 })
  // Give the results a genuine scroll range independently of the playback fixture.
  for (let i = 0; i < 48; i++) {
    const title = '滚动验收' + i
    store.library.upsert({
      file: path.join(root, title + '.wav'),
      title,
      artist: '测试',
      album: '',
      duration: 2,
    })
  }
  store.db.close()
  const previous = path.join(profile, 'fitbay-music/plugins', 'rules-' + digest)
  await mkdir(previous, { recursive: true })
  const oldFile = path.join(previous, 'panel.js')
  await writeFile(oldFile, 'window.legacyPluginStarted = true')

  for (const restart of [false, true]) {
    const app = await electron.launch({
      args: [
        path.resolve('dist/component-prototype/host'),
        '--mode=' + mode,
        '--mute-audio',
        '--disable-gpu',
        '--user-data-dir=' + profile,
        '--workbench=' + path.resolve('out/renderer/index.html'),
      ],
      env: { ...process.env, WORKBENCH_TEST_BACKGROUND: '1', FITBAY_TEST_PANELS: '1' },
    })
    try {
      const page = await openMusicSurface(app, docked)
      page.setDefaultTimeout(6000)
      const button = (name) => page.getByRole('button', { name, exact: true })
      const dialog = page.getByRole('dialog', { name: '音乐帮助' })
      const help = button('音乐帮助')
      const capture = (name) =>
        page.screenshot({
          path: path.join(root, mode + '-' + name + '.png'),
          style: ':root{background:var(--base)!important}',
          animations: 'disabled',
        })
      await expect(help).toBeVisible()
      await expect(dialog).toHaveCount(0)
      await expect(page.getByRole('tab', { name: '曲库', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      await expect(page.getByRole('complementary', { name: 'Music 使用引导' })).toHaveCount(0)
      const background = await app.evaluate(({ app, BrowserWindow, screen }) => {
        const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x))
        return (
          app.commandLine.hasSwitch('mute-audio') &&
          BrowserWindow.getAllWindows().every(
            (w) => !w.isFocusable() && w.getBounds().x + w.getBounds().width <= left,
          )
        )
      })
      assert.ok(background)
      if (restart) {
        await help.click()
        await expect(dialog.getByRole('button', { name: topics[0][0] })).toBeVisible()
        await expect(dialog.locator('li')).toHaveCount(0)
        await button('关闭帮助').click()
        await expect(dialog).toHaveCount(0)
        result.push({ mode, restart, directoryReopened: true })
        continue
      }
      async function resize(width) {
        await app.evaluate(
          ({ BaseWindow, BrowserWindow }, { width, docked }) => {
            const win = docked
              ? BrowserWindow.getAllWindows()[0]
              : BaseWindow.getAllWindows().find((w) => w.getTitle() === 'Music')
            win.setMinimumSize(320, 320)
            win.setContentSize(width, 660)
          },
          { width, docked },
        )
      }
      await resize(1040)
      const row = page.locator('.library-name strong').filter({ hasText: /^试听$/ })
      await row.dblclick()
      const audio = page.locator('audio')
      const playing = () =>
        audio.evaluate((el) => ({ src: el.currentSrc, time: el.currentTime, paused: el.paused }))
      await expect.poll(async () => (await playing()).time).toBeGreaterThan(0)
      const before = await playing()
      const query = page.getByRole('searchbox', { name: '搜索本地歌曲' })
      await query.fill('滚动验收')
      const scroll = page.locator('.music-scroll')
      await scroll.evaluate((el) => el.scrollTo(0, 180))
      await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(180)
      await button('下载任务').focus()
      await page.keyboard.press('Tab')
      await expect(help).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole('listitem')).toHaveCount(0)
      await capture('目录')
      for (const [name, text] of topics) {
        const entry = dialog.getByRole('button', { name, exact: true })
        await entry.press('Enter')
        await expect(dialog.getByRole('heading', { name, exact: true })).toBeVisible()
        await expect(dialog.getByRole('list')).toContainText(text)
        await button('返回目录').press('Enter')
        await expect(entry).toBeFocused()
      }
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(help).toBeFocused()
      await expect(query).toHaveValue('滚动验收')
      await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(180)
      for (const name of ['曲库', '歌单', '找歌', '歌手']) {
        const tab = page.getByRole('tab', { name, exact: true })
        await tab.click()
        await expect(help).toBeInViewport()
        await expect(page.getByRole('tab', { name: '扩展', exact: true })).toHaveCount(0)
        await help.press('Enter')
        await button('关闭帮助').press('Enter')
        await expect(tab).toHaveAttribute('aria-selected', 'true')
      }
      await openDiscovery(page, false)
      const playlists = page.getByRole('tab', { name: '公开歌单', exact: true })
      await playlists.click()
      const draft = page.getByRole('textbox', { name: '搜索公开歌单' })
      await draft.fill('保留草稿')
      const narrowWidths = []
      for (const hostWidth of docked ? [440, 1680] : [440]) {
        await resize(hostWidth)
        const viewport = () => page.evaluate(() => innerWidth)
        if (docked && hostWidth === 440) await expect.poll(viewport).toBeLessThan(125)
        if (docked && hostWidth === 1680) await expect.poll(viewport).toBeGreaterThan(215)
        await expect.poll(viewport).toBeLessThanOrEqual(480)
        const width = await page.evaluate(() => innerWidth)
        narrowWidths.push(width)
        await expect(help).toBeInViewport({ ratio: 0.98 })
        await help.click()
        await dialog.getByRole('button', { name: topics[2][0] }).click()
        await expect(dialog).toBeInViewport({ ratio: 0.98 })
        await capture('窄窗步骤-' + width)
        await expect(button('返回目录')).toBeInViewport({ ratio: 0.95 })
        await expect(button('关闭帮助')).toBeInViewport({ ratio: 0.95 })
        await button('关闭帮助').click()
      }
      await expect(draft).toHaveValue('保留草稿')
      await expect(playlists).toHaveAttribute('aria-selected', 'true')
      await button('音乐设置').click()
      const settings = page.locator('.music-settings')
      await expect(settings).toBeVisible()
      const section = await settings.locator('h2').first().textContent()
      await help.click()
      await button('关闭帮助').click()
      await expect(settings.locator('h2').first()).toHaveText(section)
      await button('返回').click()
      await button('只显示播放栏').click()
      await expect(button('展开 Music')).toBeVisible()
      await help.click()
      await expect(dialog).toBeVisible()
      await expect(dialog).toBeInViewport({ ratio: 0.98 })
      await button('关闭帮助').click()
      await expect(button('展开 Music')).toBeVisible()
      await button('展开 Music').click()
      await expect(draft).toHaveValue('保留草稿')
      const after = await playing()
      assert.equal(after.src, before.src)
      assert.equal(after.paused, false)
      assert.ok(after.time > before.time)
      const catalog = await checkDefaultCatalog(page)
      assert.equal(catalog.find((p) => p.id === 'rules').outdated, true)
      assert.equal(await page.evaluate(() => window.legacyPluginStarted), undefined)
      assert.equal(
        await app.evaluate(
          ({ webContents }, url) =>
            webContents
              .getAllWebContents()
              .find((w) => w.getURL() === url)
              .session.protocol.isProtocolHandled('fitbay-plugin'),
          page.url(),
        ),
        true,
      )
      assert.equal(await readFile(oldFile, 'utf8'), 'window.legacyPluginStarted = true')
      result.push({
        mode,
        restart,
        narrowWidths,
        secondsBefore: before.time,
        secondsAfter: after.time,
        scroll: 180,
        topics: topics.length,
        settings: section,
      })
    } finally {
      await app.close()
    }
  }
}
await writeFile(path.join(root, 'results.json'), JSON.stringify(result, null, 2))
console.log(
  'PASS Music 主动帮助、四页顶栏、目录和返回、状态保留、窄窗、重启、旧插件保护',
  root,
  result,
)
