import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const repo = path.resolve(import.meta.dirname, '..')
const dist = path.join(repo, 'dist/component-prototype')
const preload = path.join(dist, 'host/music-preload.cjs')
const renderer = path.join(dist, 'music/index.html')
const address = '192.168.1.2'
const link = 'fitbaymusic://pair?v=1&host=' + address + '&port=49152#' + 'a'.repeat(64)
const code = '001234'
const title = '通勤样本'
const closed = { status: 'closed', count: 0, size: 0, expiresAt: 0 }

// Only this test main runs in Electron. No desktop service, device discovery or actual listener.
async function hiddenMain() {
  const { app, BrowserWindow, Menu, session } = await import('electron')
  const profile = process.env.FITBAY_SHARE_FIXTURE
  assert.equal(process.env.WORKBENCH_TEST_BACKGROUND, '1')
  assert.ok(profile && path.dirname(path.dirname(profile)) === path.join(repo, 'tmp'))
  assert.match(path.basename(path.dirname(profile)), /^music-share-[\w-]+$/)
  assert.equal(path.basename(profile), 'profile')
  app.setPath('userData', profile)
  app.commandLine.appendSwitch('mute-audio')
  await app.whenReady()
  Menu.setApplicationMenu(null)
  const isolated = session.fromPartition('music-share-hidden')
  isolated.setPermissionCheckHandler(() => false)
  isolated.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
  const root = new URL('.', pathToFileURL(renderer)).href
  isolated.webRequest.onBeforeRequest(({ url }, reply) => {
    reply({ cancel: !url.startsWith(root) && !url.startsWith('data:') && !url.startsWith('blob:') })
  })
  const win = new BrowserWindow({
    width: 1000,
    height: 740,
    show: false,
    focusable: false,
    skipTaskbar: true,
    webPreferences: {
      session: isolated,
      preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  })
  const contents = win.webContents
  contents.setAudioMuted(true)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  win.on('show', () => app.exit(2))
  const { MusicStore } = await import('../components/music/store.mjs')
  const { getMusicPreferences } = await import('../examples/component-host/music-preferences.mjs')
  const store = new MusicStore(path.join(profile, 'fixture-library'))
  let snapshot
  try {
    store.library.createPlaylist(title)
    // Include the recommendation playlist so the test actually checks its exclusion.
    store.set('latest-daily-run', 'fixture')
    snapshot = {
      ...store.snapshot(),
      prefs: { ...getMusicPreferences(store), muted: true },
      models: [],
      tasteExclusions: [],
    }
  } finally {
    store.db.close()
  }
  const playlistId = snapshot.playlists.find((p) => p.name === title).id
  const calls = []
  let state = closed
  let offline = false
  const actions = {
    state: () => snapshot,
    refreshLocal: () => {},
    musicGuide: () => ({ doubleClickMs: 500, script: '' }),
    pluginList: () => [],
    albums: () => [],
    recentHistory: () => [],
    playlistArtwork: () => null,
    lanAddresses: () => (offline ? [] : [address]),
    lanState: () => state,
    lanStart: (ip, id) => {
      assert.equal(ip, address)
      assert.ok(id === null || id === playlistId)
      calls.push(id === null ? 'all' : 'list')
      state = {
        status: 'waiting',
        link,
        address,
        playlistId: id,
        count: 2,
        size: 2097152,
        expiresAt: Date.now() + 60000,
      }
      return state
    },
    lanApprove: (value) => {
      assert.equal(state.status, 'pending')
      assert.equal(value, code)
      calls.push('approve')
      state = { ...state, status: 'ready', code: undefined }
      return state
    },
    lanDeny: () => {
      assert.equal(state.status, 'pending')
      calls.push('deny')
      state = { ...closed, status: 'denied' }
      return state
    },
    lanStop: () => {
      calls.push('stop')
      state = closed
      return state
    },
  }
  contents.ipc.handle('music-sample:hello', () => ({
    mode: 'standalone',
    presentation: 'full',
    language: 'zh-CN',
  }))
  for (const [name, action] of Object.entries(actions))
    contents.ipc.handle('music:' + name, (_event, ...args) => action(...args))
  process.shareTest = {
    calls,
    offline() {
      offline = true
    },
    pending() {
      assert.equal(state.status, 'waiting')
      state = { ...state, status: 'pending', code, link: undefined }
      contents.send('music:lan-changed')
    },
    resize() {
      win.setContentSize(480, 560)
    },
  }
  await win.loadFile(renderer)
}

async function checkSurface(dialog) {
  const dimensions = await dialog.evaluate((node) => {
    const rect = node.getBoundingClientRect()
    const content = node.querySelector('.lan-share-content')
    return {
      clipped:
        rect.left < -1 ||
        rect.right > innerWidth + 1 ||
        rect.top < -1 ||
        rect.bottom > innerHeight + 1,
      scroll: Math.max(
        node.scrollWidth - node.clientWidth,
        content.scrollWidth - content.clientWidth,
      ),
    }
  })
  assert.equal(dimensions.clipped, false, '手机同步对话框超出窗口')
  assert.ok(dimensions.scroll <= 1, '同步面板出现横向滚动')
}

async function verify(app, expect) {
  const page = await app.firstWindow()
  page.setDefaultTimeout(6500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.name))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const trigger = button('同步到手机')
  const open = async () => {
    await trigger.click()
    await expect(dialog).toBeVisible()
  }
  const dialog = page.getByRole('dialog', { name: '同步到手机' })
  const scope = dialog.getByRole('combobox', { name: '同步范围' })
  const start = button('确认并开启共享')
  const calls = () => app.evaluate(() => process.shareTest.calls)
  const choose = async (name) => {
    await scope.click()
    const options = page.getByRole('option')
    await expect(options).toHaveText(['整个本地曲库', '歌单 · ' + title])
    await page.getByRole('option', { name, exact: true }).click()
  }
  const hidden = async () => {
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every(
          (win) => !win.isVisible() && !win.isFocused() && win.webContents.isAudioMuted(),
        ),
      ),
    ).toBe(true)
  }
  await expect(trigger).toBeVisible()
  await hidden()
  await open()
  await expect(start).toBeDisabled()
  await expect(dialog.getByRole('combobox', { name: '电脑地址' })).toHaveText(address)
  await choose('歌单 · ' + title)
  await expect(start).toBeEnabled()
  await checkSurface(dialog)
  await button('关闭').click()
  await expect(dialog).toBeHidden()
  expect(await calls()).toEqual([])

  await app.evaluate(() => process.shareTest.resize())
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(500)
  await expect(trigger).toBeInViewport()
  await open()
  await choose('整个本地曲库')
  await start.click()
  const qr = dialog.getByRole('img', { name: '本次同步的配对二维码' })
  await expect
    .poll(() => qr.evaluate((canvas) => canvas.width === canvas.height && canvas.width > 100))
    .toBe(true)
  await checkSurface(dialog)
  const pixels = await qr.evaluate((canvas) => {
    const n = canvas.width
    const rgba = canvas.getContext('2d').getImageData(0, 0, n, n).data
    return Array.from({ length: n * n }, (_, i) => rgba[4 * i])
  })
  const { BinaryBitmap, HybridBinarizer, QRCodeReader, RGBLuminanceSource } = createRequire(
    import.meta.url,
  )('@zxing/library')
  const width = Math.sqrt(pixels.length)
  const bitmap = new BinaryBitmap(
    new HybridBinarizer(new RGBLuminanceSource(Uint8ClampedArray.from(pixels), width, width)),
  )
  assert.ok(new QRCodeReader().decode(bitmap).getText() === link, '二维码应匹配临时分享')
  await dialog.getByText('手动配对', { exact: true }).click()
  const manual = dialog.getByLabel('临时配对链接')
  assert.ok(await manual.evaluate((node, value) => node.readOnly && node.value === value, link))
  await checkSurface(dialog)
  await app.evaluate(() => process.shareTest.pending())
  await expect(qr).toHaveCount(0)
  await expect(manual).toHaveCount(0)
  await expect(dialog.getByText(code, { exact: true })).toBeVisible()
  await checkSurface(dialog)
  await button('核对一致，允许同步').click()
  await expect(dialog.getByText(/已允许这台手机同步/)).toBeVisible()
  await button('停止并关闭').click()
  await expect(dialog).toBeHidden()
  await expect.poll(calls).toEqual(['all', 'approve', 'stop'])
  await open()
  await choose('歌单 · ' + title)
  await start.click()
  await expect(qr).toBeVisible()
  await app.evaluate(() => process.shareTest.pending())
  await button('拒绝').click()
  await expect(dialog.getByText('已拒绝配对。')).toBeVisible()
  await button('关闭').click()
  await expect(dialog).toBeHidden()
  await expect.poll(calls).toEqual(['all', 'approve', 'stop', 'list', 'deny', 'stop'])
  await app.evaluate(() => process.shareTest.offline())
  await open()
  await expect(dialog.getByText(/没有可用的局域网地址/)).toBeVisible()
  await choose('整个本地曲库')
  await expect(start).toBeDisabled()
  await button('关闭').click()
  await hidden()
  expect(errors).toEqual([])
}

async function run() {
  const { _electron: electron, expect } = await import('@playwright/test')
  const temp = path.join(repo, 'tmp')
  await mkdir(temp, { recursive: true })
  const root = await mkdtemp(path.join(temp, 'music-share-'))
  const profile = path.join(root, 'profile')
  let app
  try {
    await mkdir(profile)
    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({ main: 'main.mjs', name: 'share-test', version: '0.0.0' }),
    )
    await writeFile(path.join(root, 'main.mjs'), 'import ' + JSON.stringify(import.meta.url))
    app = await electron.launch({
      args: [root, '--user-data-dir=' + profile, '--mute-audio', '--disable-background-networking'],
      env: { ...process.env, WORKBENCH_TEST_BACKGROUND: '1', FITBAY_SHARE_FIXTURE: profile },
    })
    await verify(app, expect)
    console.log(
      'PASS 隐藏 Music 开发版面板、同步范围、窄屏二维码、允许、拒绝、关闭与无网络状态（模拟 IPC）',
    )
  } finally {
    await app?.close()
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 })
  }
}

if (process.versions.electron) {
  void hiddenMain().catch((failure) => {
    console.error('隐藏 Music 测试初始化失败', failure.message)
    process.exit(1)
  })
} else if (process.argv.includes('--static')) {
  const source = await readFile(path.join(repo, 'components/music/LanShare.tsx'), 'utf8')
  const bridge = await readFile(
    path.join(repo, 'examples/component-host/music-preload.cjs'),
    'utf8',
  )
  for (const method of [
    'lanAddresses',
    'lanState',
    'lanStart',
    'lanApprove',
    'lanDeny',
    'lanStop',
    'onLanChanged',
  ]) {
    assert.ok(source.includes(method) && bridge.includes(method), method)
  }
  for (const label of [
    '同步到手机',
    '同步范围',
    '电脑地址',
    '本次同步的配对二维码',
    '临时配对链接',
    '核对一致，允许同步',
    '停止并关闭',
  ])
    assert.ok(source.includes(label), label)
  console.log('PASS Music 面板与 preload 静态契约，未启动 Electron')
} else {
  assert.ok(
    (await readFile(preload, 'utf8')).includes('lanAddresses') &&
      (await readFile(path.join(dist, 'music/component.js'), 'utf8')).includes('lan-trigger'),
    '请先刷新 Music 开发版构建',
  )
  await run()
}
