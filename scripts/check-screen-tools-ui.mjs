import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const { chromium } = createRequire(import.meta.url)('@playwright/test')
const folder = 'tmp/screen-tools-ui'
mkdirSync(folder, { recursive: true })
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: [
    '--mute-audio',
    '--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND',
    '--renderer-process-limit=1',
  ],
})
try {
  const page = await browser.newPage({
    viewport: { width: 720, height: 430 },
    permissions: [],
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const check = (ok, reason) => {
    if (!ok) errors.push(reason)
  }
  // All requests are fulfilled from local project files or aborted. Never load the Electron bridge.
  const origin = 'http://fixture.invalid'
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    const path = url.pathname.slice(1)
    if (path === 'dist/component-prototype/toolkit-recorder/recorder.js') {
      return route.fulfill({ path: resolve(process.env.TOOLKIT_RECORDER || path) })
    }
    if (
      path === 'src/renderer/src/styles/tokens.css' ||
      /^components\/toolkit\/[\w.-]+\.(?:js|mjs|ico|html|css)$/.test(path)
    ) {
      return route.fulfill({
        path: resolve(path),
        ...(path.endsWith('.mjs') && { contentType: 'text/javascript' }),
      })
    }
    return route.abort()
  })
  await page.addInitScript(() => {
    const mode = location.search.slice(1)
    const calls = []
    window.calls = calls
    const frame = document.createElement('canvas')
    frame.width = innerWidth * 2
    frame.height = innerHeight * 2
    const ctx = frame.getContext('2d')
    ctx.scale(2, 2)
    ctx.fillStyle = '#192332'
    ctx.fillRect(0, 0, innerWidth, innerHeight)
    ctx.fillStyle = '#314967'
    ctx.fillRect(24, 24, innerWidth - 48, innerHeight - 48)
    ctx.fillStyle = '#f4f7fc'
    ctx.font = 'bold 26px sans-serif'
    ctx.fillText('Design review', 52, 80)
    ctx.font = '16px sans-serif'
    ctx.fillText('Select a region to annotate or translate.', 52, 114)
    for (const [i, color] of ['#3C80C9', '#67C3AA', '#F2BD69'].entries()) {
      ctx.fillStyle = color
      ctx.fillRect(52 + i * 152, 144, 140, 85)
    }
    ctx.fillStyle = '#FB5132'
    ctx.fillRect(100.5, 180, 0.5, 0.5)
    let image = frame.toDataURL()
    window.toolkit = {
      state: async () =>
        mode === 'pin'
          ? { kind: 'pin', image: sessionStorage.getItem('pin') || image }
          : mode === 'result'
            ? {
                kind: 'color-result',
                hex: '#FB5132',
                material: { brightness: 100, transparency: 0, frost: 100 },
              }
            : { kind: 'screen', image, intent: mode, allowTranslation: true, allowColor: true },
      actions: async () => [],
      onMaterial() {},
      onAvailability(fn) {
        window.availability = fn
      },
      screenReady: async () => {
        window.ready = true
      },
      crop: async ([x, y, r, b]) => {
        const region = document.createElement('canvas')
        const left = Math.floor(x * frame.width),
          top = Math.floor(y * frame.height)
        region.width = Math.ceil(r * frame.width) - left
        region.height = Math.ceil(b * frame.height) - top
        region.getContext('2d').drawImage(frame, -left, -top)
        image = region.toDataURL()
        calls.push(['crop', region.width, region.height])
      },
      selectionImage: async () => image,
      applyAnnotation: async (data) => {
        if (window.failApply) throw Error('标注未能应用，请重试')
        image = data
        calls.push(['apply'])
      },
      pin: async () => {
        if (window.failPin) throw Error('贴图未能显示，请重试')
        sessionStorage.setItem('pin', image)
        calls.push(['pin'])
      },
      pinReady: async () => {
        window.ready = true
      },
      ...Object.fromEntries(
        [
          'copy',
          'save',
          'extractText',
          'ask',
          'dismiss',
          'copyMeasuredColor',
          'copyColorResult',
          'repick',
          'pinMove',
          'pinZoom',
        ].map((name) => [name, async (arg) => calls.push([name, arg])]),
      ),
    }
  })
  async function open(mode, width = 720, height = 430) {
    await page.setViewportSize({ width, height })
    await page.goto(origin + '/components/toolkit/index.html?' + mode)
    if (mode !== 'result') await page.waitForFunction(() => window.ready)
  }
  const shot = (name) => page.screenshot({ path: folder + '/' + name + '.png' })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const calls = () => page.evaluate(() => window.calls)
  async function drag(x, y, r, b) {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(r, b, { steps: 6 })
    await page.mouse.up()
  }
  const visibleBar = page.locator('.screen .bar:visible')
  const fits = () =>
    visibleBar.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return (
        r.x >= 0 &&
        r.y >= 0 &&
        r.right <= innerWidth &&
        r.bottom <= innerHeight &&
        el.scrollWidth <= el.clientWidth + 1
      )
    })
  await open('capture')
  await drag(704, 411, 452, 252)
  await button('标注').waitFor()
  check(await fits(), 'bottom-right toolbar must fit')
  check(
    await button('复制').evaluate((el) => parseFloat(getComputedStyle(el).fontSize) >= 12),
    'primary actions need visible text',
  )
  await shot('edge')
  await button('标注').click()
  await page.locator('.annotation-canvas').waitFor()
  check(await fits(), 'annotation controls must fit')
  const barBox = await visibleBar.boundingBox()
  check(barBox.y + barBox.height <= 252, 'loaded annotation controls must stay above the selection')
  await shot('annotation-edge')
  await button('取消标注').click()
  await button('提取文字').click()
  await button('翻译').click()
  assert.deepEqual(
    (await calls()).map((c) => c[0]),
    ['crop', 'extractText', 'ask'],
  )
  assert.equal((await calls()).at(-1)[1].mode, 'translate')
  await page.keyboard.press('Escape')
  assert.equal((await calls()).filter((c) => c[0] === 'dismiss').length, 1)
  await open('capture', 400, 300)
  await drag(230, 148, 391, 286)
  await button('标注').waitFor()
  await page.evaluate(() => (window.failPin = true))
  await button('贴图置顶').click()
  await page.getByText('贴图未能显示，请重试', { exact: true }).waitFor()
  const errorBox = await visibleBar.boundingBox()
  check(errorBox.y + errorBox.height <= 148, 'pin error must not cover the selected pixels')
  await shot('pin-error')
  check(await fits(), 'toolbar error feedback must stay inside small windows')
  await open('translate')
  await drag(30, 36, 505, 140)
  assert.equal((await calls()).at(-1)[1].mode, 'translate')

  await open('capture')
  await drag(32, 42, 541, 270)
  await button('标注').click()
  const canvas = page.locator('.annotation-canvas')
  await canvas.waitFor()
  const snapshot = () => canvas.evaluate((c) => c.toDataURL())
  const base = await snapshot()
  check(await button('撤销').isDisabled(), 'empty annotation must disable undo')
  await drag(65, 166, 165, 200)
  check((await snapshot()) !== base, 'pen draws pixels')
  await page.keyboard.press('Control+z')
  check((await snapshot()) === base, 'Ctrl+Z restores the original selection')
  if ((await snapshot()) !== base) await button('撤销').click()
  await page.getByRole('combobox', { name: '标注形状' }).click()
  await page.getByRole('option', { name: '矩形' }).click()
  const ink = button('标注蓝色')
  check((await ink.count()) === 1, 'common inks need a one-click palette')
  if (await ink.count()) await ink.click()
  await drag(46, 54, 292, 95)
  const marked = await snapshot()
  check(marked !== base, 'rectangle changes pixels')
  check(
    (await canvas.evaluate((c) =>
      [...c.getContext('2d').getImageData(100, 24, 1, 1).data].join(','),
    )) === '83,173,255,255',
    'palette paints blue',
  )
  await shot('annotated')
  await page.evaluate(() => {
    window.failApply = true
  })
  await button('应用标注').click()
  check(
    await page.getByText('标注未能应用，请重试', { exact: true }).isVisible(),
    'annotation failures must remain visible while editing',
  )
  await page.evaluate(() => {
    window.failApply = false
  })
  const pin = button('贴图置顶')
  if (!(await pin.isVisible())) {
    errors.push('pin should be available directly while annotating')
    await button('应用标注').click()
  }
  await pin.click()
  assert.deepEqual(
    (await calls()).map((c) => c[0]),
    ['crop', 'apply', 'pin'],
  )
  await open('pin', 509, 228)
  check(
    (await page.locator('.pinned img').evaluate((img) => img.src)) === marked,
    'pin must preserve annotated pixels',
  )
  await shot('pin')
  await drag(60, 50, 90, 80)
  await page.mouse.wheel(0, -120)
  await page.waitForFunction(() => window.calls.some((c) => c[0] === 'pinZoom'))
  const moves = (await calls()).filter((c) => c[0] === 'pinMove')
  assert.deepEqual(
    moves.reduce(([x, y], [, [dx, dy]]) => [x + dx, y + dy], [0, 0]),
    [30, 30],
  )
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('-')
  check(
    JSON.stringify((await calls()).slice(-3)) ===
      JSON.stringify([
        ['pinMove', [-1, 0]],
        ['pinMove', [0, 10]],
        ['pinZoom', -1],
      ]),
    'pinned image needs precise keyboard movement and zoom',
  )
  await page.keyboard.press('Escape')
  assert.equal((await calls()).at(-1)[0], 'dismiss')

  await open('color')
  const color = () => page.locator('output').textContent()
  await page.mouse.move(22, 410)
  const panel = page.locator('.measure-panel')
  check(
    await panel.evaluate(
      (el) => el.getBoundingClientRect().bottom < 410 || el.getBoundingClientRect().left > 22,
    ),
    'picker must avoid the sampled pixel',
  )
  await page.mouse.move(100, 180)
  assert.equal(await color(), '#3C80C9')
  check(await panel.locator('canvas').isVisible(), 'magnifier missing')
  await page.keyboard.press('ArrowRight')
  check((await color()) === '#FB5132', 'arrow must reach a single physical pixel at 200%')
  await shot('picker')
  await page.keyboard.press('Enter')
  check(
    (await calls()).some(([name, value]) => name === 'copyMeasuredColor' && value === '#FB5132'),
    'Enter should copy the adjusted color',
  )
  await open('color')
  await page.mouse.move(100, 180)
  await page.keyboard.press('ArrowRight')
  await page.mouse.wheel(0, -120)
  await page.waitForFunction(() => document.querySelector('.color-lens canvas').width === 7)
  check((await color()) === '#FB5132', 'zoom must keep the selected source pixel')
  await page.evaluate(() => {
    window.toolkit.copyMeasuredColor = async () => {
      throw Error('busy')
    }
  })
  await page.mouse.down()
  await page.mouse.up()
  check((await color()).includes('复制失败'), 'copy failure must explain retry')
  await page.evaluate(() => {
    window.toolkit.copyMeasuredColor = async (hex) => window.calls.push(['retry', hex])
  })
  await page.keyboard.press('Enter')
  check(
    (await calls()).at(-1)?.[1] === '#FB5132',
    'click and retry should preserve the keyboard-adjusted pixel',
  )
  await open('capture')
  await drag(32, 42, 541, 270)
  await button('选区取色').click()
  await panel.waitFor()
  await page.mouse.move(100, 180)
  assert.equal(await color(), '#3C80C9')
  await page.mouse.click(24, 30)
  await page.keyboard.press('Enter')
  assert.equal((await calls()).length, 1, 'outside the selection must not copy')
  await page.mouse.click(240, 175)
  assert.deepEqual((await calls()).at(-1), ['copyMeasuredColor', '#67C3AA'])
  await open('color')
  await page.mouse.move(0, 0)
  await page.keyboard.press('Shift+ArrowLeft')
  assert.equal(await color(), '#192332')
  await page.keyboard.press('Escape')
  assert.deepEqual(
    (await calls()).map((c) => c[0]),
    ['dismiss'],
  )
  await open('result', 365, 245)
  await button('复制 RGB').waitFor()
  await shot('color-result')
  check(await page.getByText('已复制 HEX', { exact: true }).isVisible(), 'confirm initial HEX copy')
  await button('复制 RGB').click()
  assert.ok(await page.getByText('已复制 RGB', { exact: true }).isVisible())
  await button('重新取色').click()
  assert.deepEqual(
    (await calls()).map((c) => c.slice(0, c[1] ? 2 : 1)),
    [['copyColorResult', 'rgb'], ['repick']],
  )
  assert.deepEqual(errors, [])
  console.log('PASS isolated screen tools')
} finally {
  await browser.close()
}
