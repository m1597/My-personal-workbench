import { build } from 'vite'
import { readFile } from 'node:fs/promises'
import { _electron, expect } from '@playwright/test'
import { mkdir, mkdtemp } from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import { buildToolkitRecorder } from './build-toolkit-recorder.mjs'
await mkdir('tmp', { recursive: true })
const profile = await mkdtemp(path.resolve('tmp/toolkit-desktop-'))
console.log(profile)
await buildToolkitRecorder('dist/component-prototype/toolkit-recorder')
await build({
  configFile: false,
  logLevel: 'error',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: profile,
    emptyOutDir: false,
    lib: {
      entry: 'components/toolkit/dock-home.js',
      name: 'FixtureDock',
      formats: ['iife'],
      fileName: () => 'dock.js',
    },
  },
})
const start = performance.now()
const kit = await _electron.launch({
  args: [
    'components/toolkit',
    '--fitbay-hosted',
    '--workbench-profile=' + profile,
    '--user-data-dir=' + profile,
  ],
  env: { ...process.env, WORKBENCH_TEST_BACKGROUND: '1', WORKBENCH_TEST_HIDE_HOME: '1' },
})
try {
  const page = await kit.firstWindow()
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => console.error(e.message))
  await page.waitForSelector('[data-tool="launcher"]')
  assert.equal(
    await kit.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((w) => w.isVisible()),
    ),
    false,
  )
  console.log('home ms', performance.now() - start)
  const metrics = () =>
    kit.evaluate(({ app }) =>
      app.getAppMetrics().map((m) => [m.type, m.memory.workingSetSize, m.memory.privateBytes]),
    )
  await new Promise((resolve) => setTimeout(resolve, 1000))
  console.log('idle KiB', await metrics())
  assert.equal(await page.evaluate(() => Boolean(window.FitBayRecorder)), false)
  const settings = await page.evaluate(async () => (await window.toolkit.state()).settings)
  assert.equal(
    Object.values(settings).filter((v) => v?.key === '' && v.activeKey === '').length,
    20,
  )
  for (const width of [550, 320]) {
    await kit.evaluate(
      ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 680),
      width,
    )
    await page.waitForFunction((w) => window.innerWidth === w, width)
    const info = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      width: document.documentElement.scrollWidth,
      accent: getComputedStyle(document.body).getPropertyValue('--accent'),
      font: getComputedStyle(document.body).fontFamily,
    }))
    console.log(info)
    assert.equal(info.width, info.viewport)
    assert.equal(info.accent.trim(), '#80baff')
    await page.screenshot({ path: path.join(profile, 'home-' + width + '.png') })
  }
  await page.evaluate(() => document.querySelector('button[aria-label="设置"]').click())
  await page.waitForSelector('.settings-shortcut input')
  await expect(page.locator('.settings-shortcut')).toHaveCount(20)
  await page.screenshot({ path: path.join(profile, 'settings.png') })
  const change = await page.evaluate(async () => {
    const start = performance.now()
    await window.toolkit.enable({ id: 'color', key: '', field: 'enabled', enabled: false })
    const disabled = (await window.toolkit.state()).settings.color
    await window.toolkit.enable({ id: 'color', key: '', field: 'enabled', enabled: true })
    return { disabled, ms: performance.now() - start }
  })
  assert.equal(change.disabled.enabled, false)
  console.log('toggle', change, 'settings KiB', await metrics())
  await page.evaluate(() => window.toolkit.runTool('owners'))
  await page.waitForSelector('.tool-page button')
  assert.match(await page.locator('.tool-page').textContent(), /选择文件夹/)
  await kit.evaluate(({ globalShortcut }) => {
    const held = new Map()
    globalShortcut.register = (key, fn) => {
      if (key === 'Alt+X' || held.has(key)) return false
      held.set(key, fn)
      return true
    }
    globalShortcut.unregister = (key) => held.delete(key)
  })
  const result = await page.evaluate(async () => {
    const change = (key) =>
      window.toolkit.enable({ id: 'translate', key, enabled: true, field: 'key' })
    await change('Alt+Q')
    let conflict = false
    try {
      await change('Alt+X')
    } catch {
      conflict = true
    }
    const old = (await window.toolkit.state()).settings.translate
    await change('')
    const cleared = (await window.toolkit.state()).settings.translate
    return { old, conflict, cleared }
  })
  assert(result.conflict)
  assert.equal(result.old.activeKey, 'Alt+Q')
  assert.equal(result.cleared.activeKey, '')
  await page.evaluate(() => document.querySelector('button[aria-label="返回"]').click())
  await page.waitForSelector('button[data-tool=translate]')
  await page.evaluate(async () => {
    const app = document.querySelector('#app')
    app.hidden = true
    const dock = document.createElement('div')
    dock.className = 'toolkit-panel'
    document.body.append(dock)
    dock.attachShadow({ mode: 'open' })
  })
  await page.addScriptTag({
    url: (await import('node:url')).pathToFileURL(path.join(profile, 'dock.js')).href,
  })
  const css = await Promise.all(
    [
      'components/toolkit/style.css',
      'components/toolkit/home.css',
      'src/renderer/src/app/toolkitPanel.css',
    ].map((p) => readFile(p, 'utf8')),
  )
  await page.evaluate((css) => {
    const outer = document.createElement('style')
    outer.textContent = css[2]
    document.head.append(outer)
    const root = document.querySelector('.toolkit-panel').shadowRoot
    const style = document.createElement('style')
    style.textContent = css[0] + css[1]
    const main = document.createElement('main')
    main.id = 'app'
    root.append(style, main)
    window.fitbayConnections = { snapshot: async () => ({ rows: [], choices: [] }) }
    window.disposeFixture = window.FixtureDock.mountToolkit(main, {
      shortcuts: async (v) => {
        if (v) await window.toolkit.enable(v)
        return (await window.toolkit.state()).settings
      },
    })
  }, css)
  const dock = page.locator('.toolkit-panel')
  await dock.locator('[data-tool=launcher]').first().waitFor()
  assert.equal(await dock.locator('.tool-row').count(), 19)
  await page.screenshot({ path: path.join(profile, 'dock.png') })
  await dock.locator('button[aria-label="设置"]').evaluate((b) => b.click())
  await dock.locator('.settings-shortcut input').last().waitFor()
  await expect(dock.locator('.settings-shortcut')).toHaveCount(20)
  const row = dock.locator('section[aria-label="截图翻译"]')
  await row.getByRole('button', { name: '停用' }).evaluate((b) => b.click())
  await row.getByRole('button', { name: '启用' }).waitFor()
  await page.waitForFunction(
    () => document.querySelector('button[data-tool="translate"]').disabled === true,
    null,
    { timeout: 1200 },
  )
  await page.evaluate(() => window.disposeFixture())
  // A synthetic, non-black surface ensures the normal fallback never needs the real screen.
  await kit.evaluate(({ desktopCapturer, nativeImage, screen }) => {
    const thumbnail = nativeImage.createFromBitmap(Buffer.alloc(64 * 64 * 4, 255), {
      width: 64,
      height: 64,
    })
    if (thumbnail.isEmpty()) throw Error('fixture')
    const mock = async () =>
      screen.getAllDisplays().map((d) => ({ display_id: String(d.id), thumbnail }))
    desktopCapturer.getSources = mock
    if (desktopCapturer.getSources !== mock) throw Error('fixture unavailable')
  })
  const nextScreen = kit.waitForEvent('window', { timeout: 6000 })
  await page.evaluate(() => window.toolkit.capture())
  const screenPage = await nextScreen
  await screenPage.waitForSelector('.screen img', { state: 'attached', timeout: 5000 })
  await screenPage.evaluate(() => window.toolkit.crop([0, 0, 0.5, 0.5]))
  const translate = () => window.toolkit.ask({ mode: 'translate' })
  await assert.rejects(screenPage.evaluate(translate), /请先启用截图翻译/)
  const nextResult = kit.waitForEvent('window', { timeout: 6000 })
  await screenPage
    .evaluate(() => window.toolkit.ask({ mode: 'fixture' }))
    .catch((e) => {
      if (!screenPage.isClosed()) throw e
    })
  const resultPage = await nextResult
  resultPage.setDefaultTimeout(4500)
  await resultPage.waitForSelector('.assistant-result')
  const translateButton = resultPage.getByText('翻译', { exact: true })
  await translateButton.waitFor({ state: 'attached' })
  assert.equal(await translateButton.isVisible(), false)
  await assert.rejects(resultPage.evaluate(translate), /请先启用截图翻译/)
  const setTranslate = (enabled) =>
    page.evaluate(
      (enabled) => window.toolkit.enable({ id: 'translate', field: 'enabled', enabled, key: '' }),
      enabled,
    )
  await setTranslate(true)
  await translateButton.waitFor({ state: 'visible' })
  await setTranslate(false)
  await translateButton.waitFor({ state: 'hidden' })
  await assert.rejects(resultPage.evaluate(translate), /请先启用截图翻译/)
  await resultPage.close()
  console.log('PASS blocked synthetic screen + result, live switch')
  const opened = await page.evaluate(async () => {
    const { launcherView } = await import('./launcher-view.js')
    const { feedback } = await import('./ui-dom.js')
    const panel = document.createElement('section')
    document.body.append(panel)
    const actions = []
    const ui = feedback()
    launcherView(
      panel,
      {
        launcherRoots: async () => [],
        launcherSearch: async (q) => ({ rows: [{ name: q, id: q, type: 'app' }] }),
        launcherOpen: (id) => actions.push(id),
      },
      ui.button,
      ui.error,
    )
    const input = panel.querySelector('input')
    await new Promise((resolve) => setTimeout(resolve, 30))
    input.value = 'Notes'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await new Promise((resolve) => setTimeout(resolve, 260))
    panel.querySelector('.tool-results button').click()
    return actions
  })
  assert.deepEqual(opened, [])
  const batch = await page.evaluate(async () => {
    const { toolkitHome } = await import('./tools-view.js')
    const { feedback } = await import('./ui-dom.js')
    const root = document.createElement('main')
    document.body.append(root)
    const ui = feedback()
    let done,
      release,
      called = 0,
      notify
    const state = { selection: { enabled: false, key: '' }, convert: { enabled: true, key: '' } }
    const paused = new Promise((resolve) => {
      release = resolve
    })
    const finished = new Promise((resolve) => {
      done = resolve
    })
    const dispose = toolkitHome(
      { catalog: [['convert', '转换', '测试']] },
      {
        root,
        ...ui,
        api: {
          shortcutSettings: async () => state,
          onAvailability: (cb) => {
            notify = cb
          },
          chooseFiles: async () =>
            [1, 2].map((id) => ({ name: 'test', type: 'application/docx', id })),
          chooseOutput: async () => 1,
          async convertDoc() {
            called++
            notify({ settings: { ...state, convert: { enabled: false } } })
            await paused
            return 'test'
          },
          finishOutput: () => done(),
        },
      },
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    state.convert.enabled = false
    root.querySelector('button[data-tool=convert]').click()
    await new Promise((resolve) => setTimeout(resolve, 20))
    if (root.querySelector('.tool-page')) throw Error('stale home opened disabled tool')
    state.convert.enabled = true
    root.querySelector('button[data-tool=convert]').click()
    await new Promise((resolve) => setTimeout(resolve, 20))
    root.querySelector('.tool-page button').click()
    await new Promise((resolve) => setTimeout(resolve, 20))
    Array.from(root.querySelectorAll('button'))
      .find((b) => b.textContent === '开始转换')
      .click()
    release()
    await Promise.race([
      finished,
      new Promise((_, reject) => setTimeout(() => reject(Error('batch timeout')), 1500)),
    ])
    dispose()
    return called
  })
  assert.equal(batch, 1)
  console.log('PASS hidden desktop tools + dock fixture + batch cancellation')
} finally {
  await kit.close()
}
