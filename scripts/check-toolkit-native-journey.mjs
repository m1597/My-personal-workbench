import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'
import { createClipboardHistory } from '../components/toolkit/clipboard-history.mjs'
import { readPreview } from '../components/toolkit/file-preview.mjs'
import { toolDefaults } from '../components/toolkit/bindings.mjs'

await mkdir('tmp', { recursive: true })
const evidence = await mkdtemp(path.resolve('tmp/native-journey-'))
console.log(evidence)
const start = 'https://toolkit.invalid/components/toolkit/index.html'
const catalog = JSON.parse(await readFile('components/toolkit/catalog.json', 'utf8'))
const settings = { ...toolDefaults(), catalog, notice: '' }
const long =
  '交接说明 · 草稿\n' + '请逐项核对窗口的窄屏布局与键盘操作。\n'.repeat(19) + '终章 · 手动复制'
const write = []
let tick,
  sequence = 1,
  value,
  changed
const history = createClipboardHistory({
  user32: {
    func(signature) {
      if (signature.includes('GetClipboardSequenceNumber')) return () => sequence
      if (signature.includes('IsClipboardFormatAvailable')) return (id) => id === 13
      if (signature.includes('RegisterClipboardFormatW')) return (name) => name
      throw Error(signature)
    },
  },
  clipboard: {
    readText: async () => value,
    writeText: async (text) => {
      write.push(text)
      sequence++
    },
  },
  schedule(fn) {
    tick = fn
    return () => {
      tick = undefined
    }
  },
  onChange() {
    changed = true
  },
})
const browser = await chromium.launch({
  executablePath: process.env.FITBAY_HEADLESS_CHROMIUM,
  headless: true,
  args: [
    '--mute-audio',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-gpu',
    '--renderer-process-limit=2',
  ],
})
const failures = []
try {
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 380, height: 720 },
    serviceWorkers: 'block',
  })
  context.setDefaultTimeout(2500)
  const home = await context.newPage()
  const btn = (page, name) => page.getByRole('button', { name, exact: true })
  const shot = async (page, name) => {
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      'horizontal overflow ' + name,
    )
    await page.screenshot({ path: path.join(evidence, name + '.png'), animations: 'disabled' })
  }
  const push = async (text) => {
    value = text
    sequence++
    changed = false
    await tick()
    if (changed) await home.evaluate(() => window.notifyHistory())
  }
  const origin = new URL(start).origin
  let video
  const sample = path.join(evidence, '操作说明.txt')
  await writeFile(
    sample,
    '<script>示例</script>\n第一处 校对 内容\n' +
      '示例段落 abc 123\n'.repeat(120) +
      '第二处 校对 内容\n' +
      '示例'.repeat(12000),
  )
  const file = await readPreview(sample)
  const audio = Buffer.alloc(44 + 8000 * 16)
  audio.write('RIFF')
  audio.writeUInt32LE(audio.length - 8, 4)
  audio.write('WAVEfmt ', 8)
  audio.writeUInt32LE(16, 16)
  audio.writeUInt16LE(1, 20)
  audio.writeUInt16LE(1, 22)
  audio.writeUInt32LE(8000, 24)
  audio.writeUInt32LE(8000, 28)
  audio.writeUInt16LE(1, 32)
  audio.writeUInt16LE(8, 34)
  audio.write('data', 36)
  audio.writeUInt32LE(audio.length - 44, 40)
  audio.fill(128, 44)
  await context.route('**/*', async (route) => {
    const u = new URL(route.request().url())
    if (u.origin !== origin) return route.abort()
    if (u.pathname === '/silent.webm')
      return route.fulfill({ contentType: 'video/webm', body: video })
    if (u.pathname === '/silence.wav') {
      const range = route.request().headers().range
      const from = Number(range?.match(/bytes=(\d+)/)?.[1] || 0)
      const headers = { 'accept-ranges': 'bytes' }
      if (range)
        headers['content-range'] = 'bytes ' + from + '-' + (audio.length - 1) + '/' + audio.length
      return route.fulfill({
        contentType: 'audio/wav',
        status: range ? 206 : 200,
        headers,
        body: audio.subarray(from),
      })
    }
    if (
      !/^\/components\/toolkit\/[\w.-]+\.(?:m?js|css|html)$/.test(u.pathname) &&
      u.pathname !== '/src/renderer/src/styles/tokens.css'
    )
      return route.abort()
    const name = u.pathname.slice(1)
    if (name.endsWith('.html'))
      return route.fulfill({
        contentType: 'text/html',
        body: (await readFile(name, 'utf8')).replace(
          'media-src fitbay-preview:',
          "media-src 'self' fitbay-preview:",
        ),
      })
    return route.fulfill({
      path: name,
      contentType: name.endsWith('.css') ? 'text/css' : 'text/javascript',
    })
  })
  context.on('page', (p) => p.on('pageerror', (e) => failures.push(e.message)))
  home.on('pageerror', (e) => failures.push(e.message))
  let next,
    chosen,
    monitor = false
  await home.exposeFunction('previewBridge', (action) => {
    if (action === 'start') monitor = true
    if (action === 'stop') monitor = false
    if (action === 'choose') chosen = next
    return monitor
  })
  await home.exposeFunction('historyBridge', async ({ action, id }) => {
    if (action !== 'list') await history[action](id)
    return { running: history.running, rows: history.list() }
  })
  await home.addInitScript((settings) => {
    let target
    window.toolkit = {
      state: async () => ({ kind: 'home', settings }),
      previewControl: window.previewBridge,
      historyControl: window.historyBridge,
      onToolTarget: (fn) => {
        target = fn
      },
      runTool: async (id) => target(id),
      onHistoryChange: (fn) => {
        window.notifyHistory = fn
      },
      onAvailability: (fn) => {
        window.setEnabled = (id, enabled) => {
          settings[id].enabled = enabled
          fn({ settings })
        }
      },
      dismiss: () => {
        window.dismissed = true
      },
    }
  }, settings)
  await home.goto(start)
  await home.locator('button[data-tool=preview]').click()
  await btn(home, '开启空格预览').click()
  await btn(home, '关闭空格预览').click()
  await btn(home, '开启空格预览').waitFor()
  assert.equal(monitor, false)
  await shot(home, 'preview-home')
  const image = await home.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 1280
    c.height = 800
    const g = c.getContext('2d'),
      bg = g.createLinearGradient(0, 0, 1280, 800)
    bg.addColorStop(0, '#173456')
    bg.addColorStop(1, '#016e75')
    g.fillStyle = bg
    g.fillRect(0, 0, 1280, 800)
    g.strokeStyle = '#91f0d3'
    g.lineWidth = 5
    for (let i = 0; i < 9; i++) {
      g.beginPath()
      g.arc(1100, 490, 120 + 50 * i, 0, Math.PI * 2)
      g.stroke()
    }
    g.fillStyle = 'white'
    g.font = 'bold 98px sans-serif'
    g.fillText('潮汐观测', 98, 354)
    g.font = '44px sans-serif'
    g.fillText('夏季记录    /    06', 102, 454)
    return c.toDataURL()
  })
  async function preview(data, run) {
    next = data
    chosen = undefined
    await btn(home, '选择文件预览').click()
    await expect.poll(() => chosen?.name).toBe(data.name)
    const page = await context.newPage()
    await page.setViewportSize({ width: 680, height: 460 })
    await page.addInitScript((preview) => {
      window.toolkit = {
        state: async () => ({
          kind: 'preview',
          preview,
          material: { brightness: 100, transparency: 0, frost: 0 },
        }),
        onMaterial() {},
        dismiss: () => {
          window.dismissed = true
        },
      }
    }, chosen)
    await page.goto(start)
    await page.locator('.preview-content').waitFor()
    try {
      await run(page)
      console.log('PASS', data.kind)
    } catch (e) {
      failures.push(data.kind + ' ' + e.message.slice(0, 360))
    } finally {
      await page.close()
    }
  }
  await preview({ name: '潮汐观测.png', kind: 'image', url: image }, async (p) => {
    const img = p.locator('img')
    await img.evaluate((im) => im.decode())
    await shot(p, 'image')
    await btn(p, '100%').click()
    assert.equal((await img.boundingBox()).width, 1280)
    const before = await img.boundingBox()
    await p.mouse.move(330, 220)
    await p.mouse.down()
    await p.mouse.move(265, 190, { steps: 4 })
    await p.mouse.up()
    assert((await img.boundingBox()).x < before.x - 20)
    await p.mouse.wheel(0, -100)
    await expect.poll(async () => (await img.boundingBox()).width).toBeGreaterThan(1280)
    await p.setViewportSize({ width: 320, height: 330 })
    await btn(p, '适应').click()
    await expect.poll(async () => (await img.boundingBox()).width).toBeLessThan(320)
    await shot(p, 'image-narrow')
    await p.locator('h2').click()
    await p.keyboard.press('1')
    assert.equal((await img.boundingBox()).width, 1280)
    await p.keyboard.press('0')
    assert((await img.boundingBox()).width < 320)
    await p.keyboard.press('Escape')
    assert(await p.evaluate(() => window.dismissed))
  })
  await preview(file, async (p) => {
    await expect(p.locator('pre')).toContainText('<script>示例</script>')
    await p.keyboard.press('Control+f')
    const search = p.getByRole('searchbox')
    await search.waitFor()
    await expect(search).toBeFocused()
    await search.fill('[.*')
    await expect(p.getByText('0 / 0', { exact: true })).toBeVisible()
    await search.fill('校对 内容')
    await search.press('Enter')
    await expect(p.getByText('2 / 2', { exact: true })).toBeVisible()
    await search.press('Space')
    assert(!(await p.evaluate(() => window.dismissed)))
    await search.fill('校对 内容')
    await search.press('Shift+Enter')
    await expect(p.getByText('2 / 2', { exact: true })).toBeVisible()
    await p.setViewportSize({ width: 320, height: 440 })
    await shot(p, 'text-narrow')
    await btn(p, '全选').click()
    assert.equal(await p.evaluate(() => getSelection().toString()), file.text)
    await p.keyboard.press('Escape')
    assert(await p.evaluate(() => window.dismissed))
  })
  await preview({ name: '无声片段.wav', kind: 'audio', url: '/silence.wav' }, async (p) => {
    const media = p.locator('audio')
    await expect.poll(() => media.evaluate((m) => m.duration)).toBe(16)
    await media.focus()
    await p.keyboard.press('Space')
    assert(!(await p.evaluate(() => window.dismissed)), 'media key closed window')
    await expect.poll(() => media.evaluate((m) => m.paused)).toBe(false)
    await p.keyboard.press('ArrowRight')
    await expect.poll(() => media.evaluate((m) => m.currentTime)).toBeGreaterThanOrEqual(5)
    await p.keyboard.press('Space')
    await expect.poll(() => media.evaluate((m) => m.paused)).toBe(true)
    await p.setViewportSize({ width: 320, height: 300 })
    await shot(p, 'audio')
    await p.locator('h2').click()
    await p.keyboard.press('Space')
    assert(await p.evaluate(() => window.dismissed))
  })
  video = Buffer.from(
    await home.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = 270
      const c = canvas.getContext('2d')
      const stream = canvas.captureStream(12)
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' })
      const done = new Promise((resolve) => {
        recorder.ondataavailable = async (e) =>
          resolve([...new Uint8Array(await e.data.arrayBuffer())])
      })
      recorder.start()
      for (let i = 0; i < 12; i++) {
        c.fillStyle = '#173456'
        c.fillRect(0, 0, 480, 270)
        c.fillStyle = '#91f0d3'
        c.fillRect(28, 158, 30 * (i + 1), 6)
        c.fillStyle = 'white'
        c.font = 'bold 32px sans-serif'
        c.fillText('观测记录 · 06', 28, 126)
        await new Promise((resolve) => setTimeout(resolve, 85))
      }
      recorder.stop()
      for (const track of stream.getTracks()) track.stop()
      return done
    }),
  )
  await preview({ name: '观测记录.webm', kind: 'video', url: '/silent.webm' }, async (p) => {
    const media = p.locator('video')
    await expect.poll(() => media.evaluate((m) => m.videoWidth)).toBe(480)
    assert(await media.evaluate((m) => m.controls && m.paused))
    await media.focus()
    await p.keyboard.press('Space')
    await expect.poll(() => media.evaluate((m) => m.currentTime)).toBeGreaterThan(0)
    await media.press('Space')
    assert(!(await p.evaluate(() => window.dismissed)))
    await shot(p, 'video')
    await btn(p, '关闭').click()
    assert(await p.evaluate(() => window.dismissed))
  })
  await home.evaluate(() => window.setEnabled('preview', false))
  await expect(home.locator('button[data-tool=preview]')).toBeDisabled()
  await home.evaluate(() => window.setEnabled('preview', true))
  await expect(home.locator('button[data-tool=preview]')).toBeEnabled()
  await home.locator('button[data-tool=preview]').click()
  await btn(home, '选择文件预览').waitFor()
  await btn(home, '返回').click()
  await home.locator('button[data-tool=clipHistory]').click()
  await btn(home, '开启记录').click()
  await btn(home, '停止并清空').waitFor()
  for (const text of [long, '交接说明 · 测试版本', '窗口尺寸 320 × 640', '周五复查会议'])
    await push(text)
  await expect(home.locator('.clip-item')).toHaveCount(4)
  await shot(home, 'history')
  try {
    await expect(home.locator('.clip-item[aria-selected=true]')).toContainText('周五复查', {
      timeout: 500,
    })
    const search = home.getByRole('searchbox')
    await expect(search).toBeFocused({ timeout: 1200 })
    await search.fill('终章')
    await search.press('F3')
    await expect(home.locator('.clip-full mark')).toHaveText('终章', { timeout: 600 })
    assert(await home.locator('.clip-full').evaluate((box) => box.scrollTop > 0))
    await search.press('Escape')
    await search.fill('交接')
    await search.press('ArrowDown')
    await search.press('F3')
    await expect(home.locator('.clip-full')).toContainText('终章')
    await home.setViewportSize({ width: 320, height: 620 })
    await shot(home, 'history-narrow')
    await push('交接说明 · 刚刚新增')
    await expect(home.locator('.clip-item')).toHaveCount(3)
    await search.press('Enter')
    await expect.poll(() => write.length).toBe(1)
    assert.equal(write[0], long)
    await search.press('Escape')
    assert(!(await home.evaluate(() => window.dismissed)))
    await btn(home, '清空').click()
    assert.equal(history.list().length, 5)
    await shot(home, 'history-confirm')
    await btn(home, '取消').click()
    await btn(home, '清空').click()
    await push('确认期间新增')
    await expect(btn(home, '确认清空')).toHaveCount(0)
    await btn(home, '清空').click()
    await btn(home, '确认清空').click()
    await expect.poll(() => history.list().length).toBe(0)
    const mixed = 'İ\n' + '段落\n'.repeat(70) + '图标：蓝色插画，FitBay [.*'
    await push('蓝色 图标 · Beta')
    await push('蓝色 · 缺另一关键词')
    await push(mixed)
    await expect(home.locator('.clip-item')).toHaveCount(3)
    await search.fill('蓝色   图标')
    await expect(home.locator('.clip-item')).toHaveCount(2, { timeout: 500 })
    await expect(home.locator('.clip-item').first()).toContainText('图标：蓝色插画')
    await search.fill('蓝色 fItBaY 图标 [.*')
    await expect(home.locator('.clip-item')).toHaveCount(1)
    await search.press('F3')
    const marks = home.locator('.clip-full mark')
    await expect(marks).toHaveText(['图标', '蓝色', 'FitBay', '[.*'])
    assert.equal(await home.locator('.clip-full').textContent(), mixed)
    assert(
      await home.locator('.clip-full').evaluate((box) => {
        const first = box.querySelector('mark').getBoundingClientRect()
        const bounds = box.getBoundingClientRect()
        return first.top >= bounds.top && first.bottom <= bounds.bottom + 1
      }),
    )
    await shot(home, 'history-words')
    await search.press('Escape')
    await search.fill('"蓝色 图标" bEta')
    await expect(home.locator('.clip-item')).toHaveCount(1)
    await expect(home.locator('.clip-item')).toContainText('Beta')
    await search.press('F3')
    await expect(marks).toHaveText(['蓝色 图标', 'Beta'])
    await search.press('Escape')
    await search.fill('“蓝色 图标”')
    await expect(home.locator('.clip-item')).toHaveCount(1)
    await search.fill('蓝色图标')
    await expect(home.locator('.clip-item')).toHaveCount(0)
    await search.fill('图标 蓝色')
    await search.press('ArrowDown')
    await push('蓝色 图标 · 刚刚新增')
    await expect(home.locator('.clip-item')).toHaveCount(3)
    await expect(home.locator('.clip-item[aria-selected=true]')).toContainText('Beta')
    await btn(home, '清空').click()
    await push('撤销确认时恢复键盘选择')
    await expect(btn(home, '确认清空')).toHaveCount(0)
    await expect(search).toBeFocused({ timeout: 500 })
    await home.keyboard.press('F3')
    await expect(home.locator('.clip-full')).toContainText('Beta')
    await home.keyboard.press('Escape')
    await btn(home, '清空').click()
    await home.keyboard.press('Control+f')
    await expect(btn(home, '确认清空')).toHaveCount(0, { timeout: 500 })
    await home.keyboard.press('ArrowUp')
    await expect(home.locator('.clip-item[aria-selected=true]')).toContainText('蓝色插画')
    await btn(home, '刷新').click()
    await expect(search).toBeFocused({ timeout: 500 })
    await home.keyboard.press('ArrowDown')
    await expect(home.locator('.clip-item[aria-selected=true]')).toContainText('Beta')
    await search.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
    assert(!(await home.evaluate(() => window.dismissed)), '输入法处理 Esc 时不应关闭工具集')
    await expect(search).toHaveValue('图标 蓝色')
    await search.fill('FitBay itB BAY')
    await search.press('F3')
    await expect(marks).toHaveText(['FitBay'])
    assert.equal(await home.locator('.clip-full').textContent(), mixed)
    await search.press('Escape')
    await btn(home, '清空').click()
    await btn(home, '确认清空').click()
    await expect.poll(() => history.list().length).toBe(0)
    await btn(home, '停止并清空').click()
    await btn(home, '开启记录').waitFor()
    assert.equal(tick, undefined)
    await btn(home, '开启记录').click()
    await btn(home, '停止并清空').waitFor()
    await push('继续记录')
    for (let i = 0; i < 31; i++) await push('记录 ' + i)
    await expect(home.locator('.clip-item')).toHaveCount(30)
    await search.fill('记录')
    for (let i = 0; i < 8; i++) await search.press('ArrowDown')
    await push('记录 31')
    await expect(home.locator('.clip-item[aria-selected=true]')).toContainText('记录 22')
    assert(
      await home.locator('.clip-items').evaluate((list) => {
        const item = list.querySelector('[aria-selected=true]').getBoundingClientRect()
        return item.bottom <= list.getBoundingClientRect().bottom + 1
      }),
      'selected row is not visible after refresh',
    )
    await home.locator('.tools-surface').evaluate((s) => {
      s.hidden = true
    })
    await push('记录 32')
    await home.locator('.tools-surface').evaluate((s) => {
      s.hidden = false
    })
    await expect(home.locator('.clip-item').first()).toContainText('记录 32', { timeout: 800 })
    await search.fill('记录 32')
    await home.locator('.clip-item').first().dblclick()
    await expect.poll(() => write.at(-1)).toBe('记录 32')
    await btn(home, '删除').click()
    await expect(home.getByText('没有匹配的记录', { exact: true })).toBeVisible()
    await search.press('Escape')
    await expect(home.locator('.clip-item')).toHaveCount(29)
    await push('新条目')
    await home.locator('.clip-item').last().click()
    await push('替换末项')
    await expect(home.locator('.clip-item').first()).toContainText('替换末项')
    await search.press('Enter')
    await expect(home.locator('.clip-item[aria-selected=true]')).toHaveCount(0, { timeout: 400 })
    assert.equal(write.length, 2)
    await search.press('ArrowDown')
    await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    assert.equal(write.length, 2)
    await search.press('Enter')
    await expect.poll(() => write.at(-1)).toBe('替换末项')
    await btn(home, '停止并清空').click()
    await btn(home, '确认停止').click()
    await btn(home, '开启记录').waitFor()
    assert.equal(tick, undefined)
    assert.deepEqual(history.list(), [])
    await home.evaluate(() => window.setEnabled('clipHistory', false))
    await expect(home.locator('button[data-tool=clipHistory]')).toBeDisabled()
    await home.evaluate(() => window.setEnabled('clipHistory', true))
    await expect(home.locator('button[data-tool=clipHistory]')).toBeEnabled()
    await home.locator('button[data-tool=clipHistory]').click()
    await btn(home, '开启记录').waitFor()
    assert(!history.running)
    await btn(home, '返回').click()
    assert.equal(await context.pages().length, 1)
    console.log('PASS history')
  } catch (e) {
    failures.push('history ' + e.message.slice(0, 450))
  }
  assert.deepEqual(failures, [])
} finally {
  history.stop()
  await browser.close()
}
