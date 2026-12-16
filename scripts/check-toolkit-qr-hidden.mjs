import { prepareProduct } from './prepare-package.mjs'
import { buildToolkitQr } from './build-toolkit-qr.mjs'
import { build } from 'vite'
import { cp } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { BarcodeFormat, QRCodeWriter, EncodeHintType } from '@zxing/library'
import { _electron } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, unlink } from 'node:fs/promises'
import path from 'node:path'
await mkdir('tmp', { recursive: true })
const profile = await mkdtemp(path.resolve('tmp/qr-'))
console.log(profile)
const files = ['old.csv', 'another.xyz'].map((name) => path.join(profile, name))
for (const file of files) await writeFile(file, 'fixture')
const conflict = path.join(profile, '文件-001.csv')
await writeFile(conflict, 'keep')
const staged = process.argv.includes('--stage')
let entrypoint = 'components/toolkit'
if (staged) {
  const { app } = await prepareProduct('toolkit')
  for (const file of [
    'qr-worker.mjs',
    'qr-service.mjs',
    'QR_NOTICES.txt',
    'tokens.css',
    'recorder.js',
  ])
    assert((await readFile(path.join(app, file))).length)
  entrypoint = path.join(profile, 'standalone.mjs')
  await writeFile(
    entrypoint,
    `import {app} from 'electron'
 Object.defineProperty(app,'isPackaged',{value:true})
 await import(${JSON.stringify(pathToFileURL(path.join(app, 'main.mjs')).href)})`,
  )
}
const kit = await _electron.launch({
  args: [
    entrypoint,
    '--fitbay-hosted',
    '--workbench-profile=' + profile,
    '--user-data-dir=' + profile,
  ],
  env: { ...process.env, WORKBENCH_TEST_BACKGROUND: '1', WORKBENCH_TEST_HIDE_HOME: '1' },
})
try {
  const page = await kit.firstWindow()
  page.setDefaultTimeout(4000)
  await page.waitForSelector('button[data-tool=rename]')
  const click = (locator) => locator.evaluate((el) => el.click())
  const press = (label) => click(page.getByRole('button', { name: label, exact: true }))
  assert.equal(
    await page.locator('.tool-row[data-tool=rename] strong').textContent(),
    '文件批量重命名',
  )
  assert(
    (await page
      .locator('.tool-row')
      .evaluateAll((nodes) => nodes.findIndex((n) => n.dataset.tool === 'rename'))) < 5,
  )
  await kit.evaluate(({ dialog }, filePaths) => {
    dialog.showOpenDialog = async () => ({ filePaths, canceled: false })
  }, files)
  await click(page.locator('button[data-tool=rename]'))
  await press('选择文件')
  await page.getByText(/old.csv · another.xyz/).waitFor()
  await press('预览名称')
  await page.getByText(/目标名称已存在/).waitFor()
  assert(await page.getByText('确认重命名').isDisabled())
  assert.equal(await readFile(conflict, 'utf8'), 'keep')
  await unlink(conflict)
  await press('预览名称')
  await page.waitForFunction(() =>
    [...document.querySelectorAll('button')].some(
      (b) => b.textContent === '确认重命名' && !b.disabled,
    ),
  )
  await press('确认重命名')
  await page.getByText('已重命名 2 个文件').waitFor()
  assert.equal(await readFile(conflict, 'utf8'), 'fixture')
  assert.equal(await readFile(path.join(profile, '文件-002.xyz'), 'utf8'), 'fixture')
  console.log('PASS rename general files, conflict, explicit confirmation')
  await press('返回')
  const payload = 'https://example.invalid/<b>离线测试</b>'
  const matrix = new QRCodeWriter().encode(
    payload,
    BarcodeFormat.QR_CODE,
    240,
    240,
    new Map([[EncodeHintType.CHARACTER_SET, 'UTF-8']]),
  )
  const bitmap = Array.from({ length: 240 * 240 }, (_, i) =>
    matrix.get(i % 240, Math.floor(i / 240)),
  )
  const png = await kit.evaluate(
    ({ dialog, clipboard, nativeImage }, { bitmap, file }) => {
      const pixels = Buffer.alloc(240 * 240 * 4, 255)
      for (let i = 0; i < bitmap.length; i++) if (bitmap[i]) pixels.fill(0, i * 4, i * 4 + 3)
      const png = nativeImage.createFromBitmap(pixels, { width: 240, height: 240 }).toPNG()
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
      globalThis.copies = []
      globalThis.reads = 0
      const write = async (text) => globalThis.copies.push(text)
      const read = async () => {
        globalThis.reads++
        return [
          { types: ['image/png'], getType: async () => new Blob([png], { type: 'image/png' }) },
        ]
      }
      clipboard.read = read
      clipboard.writeText = write
      if (clipboard.read !== read || clipboard.writeText !== write)
        throw Error('clipboard mock unavailable')
      return png.toString('base64')
    },
    { bitmap, file: path.join(profile, 'sample.png') },
  )
  await writeFile(path.join(profile, 'sample.png'), Buffer.from(png, 'base64'))
  const entry = page.locator('button[data-tool=qr]')
  await click(entry)
  assert.equal(await kit.evaluate(() => globalThis.reads), 0)
  await press('选择图片')
  await page.getByText(payload, { exact: true }).waitFor()
  assert.equal(await page.locator('.tool-page a,.tool-page b').count(), 0)
  assert.deepEqual(await kit.evaluate(() => globalThis.copies), [])
  await press('复制结果')
  await page.getByText('已复制识别结果').waitFor()
  assert.deepEqual(await kit.evaluate(() => globalThis.copies), [payload])
  await press('读取剪贴板图片')
  await page.waitForFunction(
    () => document.querySelector('.qr-result')?.dataset.source === 'clipboard',
  )
  assert.deepEqual(await kit.evaluate(() => globalThis.copies), [payload])
  assert.equal(await kit.evaluate(() => globalThis.reads), 1)
  await page.screenshot({ path: path.join(profile, 'qr.png') })
  await press('清除结果')
  await page.locator('.qr-result').waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.qr-result').textContent(), '')
  await page.evaluate(() => {
    const send = (extra = {}) =>
      document.querySelector('.tool-page').dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'v',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
          ...extra,
        }),
      )
    send({ isComposing: true })
    send({ repeat: true })
    send()
    send()
  })
  await page.getByText(payload, { exact: true }).waitFor()
  assert.equal(await kit.evaluate(() => globalThis.reads), 2)
  assert.deepEqual(await kit.evaluate(() => globalThis.copies), [payload])
  await page.evaluate(() =>
    window.toolkit.enable({ id: 'qr', key: '', field: 'enabled', enabled: false }),
  )
  await assert.rejects(
    page.evaluate(() => window.toolkit.scanQr('clipboard')),
    /停用/,
  )
  assert.equal(await kit.evaluate(() => globalThis.reads), 2)
  assert.equal(kit.windows().length, 1)
  assert.equal(
    await kit.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((w) => w.isVisible()),
    ),
    false,
  )
  console.log('PASS file + mock clipboard, plain URL text, explicit copy, disabled guard')
} finally {
  await kit.close()
}
if (staged) {
  const local = path.join(profile, 'toolkit-local')
  await buildToolkitQr(local)
  for (const file of ['local-files.mjs', 'image-bounds.mjs'])
    await cp(path.join('components/toolkit', file), path.join(local, file))
  await cp(
    'examples/component-host/workbench-preload.cjs',
    path.join(profile, 'workbench-preload.cjs'),
  )
  await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      outDir: profile,
      emptyOutDir: false,
      lib: {
        entry: 'components/toolkit/dock-home.js',
        name: 'Dock',
        formats: ['iife'],
        fileName: () => 'dock.js',
      },
    },
  })
  const css = await Promise.all(
    [
      'src/renderer/src/styles/tokens.css',
      'src/renderer/src/app/toolkitPanel.css',
      'components/toolkit/style.css',
      'components/toolkit/home.css',
    ].map((f) => readFile(f, 'utf8')),
  )
  await writeFile(
    path.join(profile, 'dock.html'),
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'self';style-src 'self' 'unsafe-inline'"><style>${css[0]}${css[1]}body{background:var(--base)}</style><div class="toolkit-panel"></div><script src="dock.js"></script>`,
  )
  const host = await _electron.launch({
    args: [path.resolve('scripts/toolkit-qr-dock-fixture.mjs'), '--user-data-dir=' + profile],
  })
  try {
    const page = await host.firstWindow({ timeout: 8000 })
    page.setDefaultTimeout(5000)
    page.on('pageerror', (e) => console.error(e.message))
    await page.waitForFunction(() => window.Dock?.mountToolkit && window.fitbayToolkit)
    await page.evaluate((css) => {
      const shadow = document.querySelector('.toolkit-panel').attachShadow({ mode: 'open' })
      const style = document.createElement('style')
      style.textContent = css.join('\n')
      const main = document.createElement('main')
      main.id = 'app'
      shadow.append(style, main)
      window.Dock.mountToolkit(main, window.fitbayToolkit)
    }, css.slice(2))
    const click = (locator) => locator.evaluate((el) => el.click())
    const press = (label) => click(page.getByRole('button', { name: label, exact: true }))
    await click(page.locator('button[data-tool=qr]'))
    await press('读取剪贴板图片')
    await page.getByText('https://example.invalid/<b>离线测试</b>', { exact: true }).waitFor()
    assert.deepEqual(await host.evaluate(() => globalThis.copies), [])
    await press('复制结果')
    await page.getByText('已复制识别结果').waitFor()
    assert.deepEqual(await host.evaluate(() => globalThis.copies), [
      'https://example.invalid/<b>离线测试</b>',
    ])
    await press('选择图片')
    await page.locator('.qr-result[data-source=file]').waitFor()
    await page.screenshot({ path: path.join(profile, 'dock.png') })
    await press('返回')
    await click(page.locator('button[data-tool=rename]'))
    await page.getByText('预览名称').waitFor()
    assert.equal(
      await host.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
      false,
    )
    console.log('PASS dock staged worker + actual preload + panel, JPEG and mock clipboard')
  } finally {
    await host.close()
  }
}
