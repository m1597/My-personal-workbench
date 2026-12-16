import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, readFile } from 'node:fs/promises'

import path from 'node:path'

const { chromium } = createRequire(import.meta.url)(process.env.FITBAY_PLAYWRIGHT || 'playwright')
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.FITBAY_CHROMIUM,
})
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 560 } })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const files = new Map()
  for (const name of ['index.html', 'app.js', 'style.css', 'tokens.css', 'editorWindow.css']) {
    const base = ['tokens.css', 'editorWindow.css'].includes(name)
      ? '../src/renderer/src/styles/'
      : '../components/assets/'
    files.set('/' + name, await readFile(new URL(base + name, import.meta.url)))
  }
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== 'https://assets.invalid' || !files.has(url.pathname)) {
      errors.push(url.href)
      return route.abort()
    }
    const ext = url.pathname.split('.').pop()
    return route.fulfill({
      body: files.get(url.pathname),
      contentType: ext === 'js' ? 'text/javascript' : 'text/' + ext,
    })
  })
  await page.addInitScript(() => {
    const folders = []
    const names = [
      '海岸.png',
      '长文件名'.repeat(20) + '.mp4',
      '配乐草稿.wav',
      '展陈模型.glb',
      '林间光线.png',
      '画稿.psd',
      '叠嶂.png',
      '暮色.png',
      '日出.png',
      '海边公路.png',
      '留白.png',
      '建筑手稿.png',
      '茶园.png',
      '峡谷.png',
      '江上.png',
      '新月.png',
    ]
    function landscape(id) {
      const palette = [
        ['#6685aa', '#efc29c', '#2a4960', '#182b43'],
        ['#6aa0b9', '#c7e4df', '#456b79', '#294756'],
        ['#928cbb', '#f3b9af', '#8e657f', '#443e62'],
        ['#49999c', '#e7dec3', '#356c6f', '#1e4046'],
        ['#7e91ab', '#efdfbd', '#706961', '#373847'],
      ][id % 5]
      const [sky, haze, far, near] = palette
      const w = id % 3 === 0 ? 150 : 240
      const x = 35 + ((id * 31) % (w - 70))
      const y = 45 + (id % 4) * 8
      const markup = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="180" viewBox="0 0 ${w} 180">
        <linearGradient id="g" x2="0%" y2="100%"><stop stop-color="${sky}"/><stop offset=".72" stop-color="${haze}"/></linearGradient>
        <rect width="100%" height="180" fill="url(#g)"/><circle cx="${x}" cy="${y}" r="${10 + (id % 5) * 2}" fill="#fff6dd"/>
        <path fill="${far}" d="M0 112L${x / 2} ${y + 15}L${x} 109L${w - 26} ${y + 5}L${w} 84V125H0Z"/>
        <path fill="${sky}" d="M0 120H240V180H0Z"/>
        <path fill="${near}" d="M0 ${70 + (id % 4) * 12} Q${x} 140 ${w} ${132 + (id % 3) * 15}V180H0Z"/>
      </svg>`
      return 'data:image/svg+xml;base64,' + btoa(markup)
    }
    const items = Array.from({ length: 65 }, (_, i) => ({
      id: i + 1,
      folderId: i === 3 ? 2 : 1,
      name: names[i] || '概念设计 ' + i + '.png',
      relative: '参考 / ' + (names[i] || '概念设计 ' + i + '.png'),
      size: (i + 1) * 1048576,
      mtime: 1700000000000 + i * 86400000,
      kind: ['image', 'video', 'audio', 'model'][i] || 'image',
      missing: i === 4,
      tags: i === 2 ? ['配乐'] : [],
      favorite: false,
      rating: i === 7 ? 5 : 0,
    }))
    window.mock = { calls: [], active: 0, peak: 0, images: [] }
    const state = window.mock
    window.fitbayAssets = {
      async list({ folderId, kind, query, favorite, untagged, sort, offset = 0, limit = 60 }) {
        if (state.fail) {
          state.fail = false
          throw Error('模拟失败')
        }
        const rows = !folders.length
          ? []
          : items.filter(
              (x) =>
                (!folderId || x.folderId === folderId) &&
                (!kind || x.kind === kind) &&
                (!favorite || x.favorite) &&
                (!untagged || !x.tags.length) &&
                (!query || [x.name, ...x.tags].some((s) => s.includes(query))),
            )
        state.sort = sort
        const key = { size: 'size', modified: 'mtime', rating: 'rating' }[sort]
        if (key) rows.sort((a, b) => b[key] - a[key] || a.id - b.id)
        if (query === '迟到') await new Promise((r) => setTimeout(r, 650))
        return structuredClone({
          folders,
          total: rows.length,
          items: rows.slice(offset, offset + limit),
        })
      },
      async pickFolder() {
        if (folders.length) return null
        folders.push(
          { id: 1, name: '设计参考', path: 'D:/参考', count: 64, offline: false },
          { id: 2, name: '外置盘', path: 'E:/素材', count: 1, offline: true },
        )
        return 1
      },
      async artwork() {
        return { rows: [{ source: 'ComfyUI', positive: 'Ocean light', seed: '0' }] }
      },
      async refresh(id) {
        if (state.connect) folders.find((f) => f.id === id).offline = false
        state.calls.push(['refresh', id])
        if (state.pause)
          await new Promise((resolve) => {
            state.resume = resolve
          })
      },
      async removeFolder(id) {
        const index = folders.findIndex((f) => f.id === id)
        if (index < 0) throw Error('目录已移除')
        folders.splice(index, 1)
        for (let i = items.length - 1; i >= 0; i--) if (items[i].folderId === id) items.splice(i, 1)
      },
      async update(id, patch) {
        if (state.rejectTag && patch.tags) {
          state.rejectTag = false
          throw Error('标签保存失败')
        }
        if (state.changeImage) {
          items[0].mtime++
          state.changeImage = false
        }
        Object.assign(
          items.find((x) => x.id === id),
          patch,
        )
      },
      async reveal(id) {
        state.calls.push(['reveal', id])
      },
      drag(id) {
        state.calls.push(['drag', id])
      },
      async thumbnail(id) {
        state.images.push(id)
        if (id === 1 && state.deferImage) {
          state.deferImage = false
          return new Promise((resolve) => {
            state.late = () => resolve(landscape(39))
          })
        }
        state.peak = Math.max(state.peak, ++state.active)
        await new Promise((r) => setTimeout(r, 35))
        state.active--
        if (id === 6) throw Error('不可解码')
        return landscape(id)
      },
    }
  })
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const visible = (s) =>
    page.getByText(s, { exact: true }).filter({ visible: true }).first().waitFor()
  const cards = page.locator('.asset')
  const search = page.getByRole('searchbox')
  const shot = async (name) => {
    if (process.env.ASSETS_SCREEN_DIR) {
      await page.waitForTimeout(280)
      await mkdir(process.env.ASSETS_SCREEN_DIR, { recursive: true })
      await page.screenshot({ path: path.join(process.env.ASSETS_SCREEN_DIR, name + '.png') })
    }
    assert.equal(await page.locator('.editor-caption').evaluate((el) => el.offsetHeight), 40)
    assert.equal(
      await page.evaluate(
        () =>
          document.body.scrollWidth <= innerWidth &&
          [
            ...document.querySelectorAll(
              'main,aside,nav,header,.grid,.toolbar,#types,.view-actions,.editor,.editor-surface',
            ),
          ].every((x) => x.scrollWidth <= x.clientWidth),
      ),
      true,
    )
  }
  await page.goto('https://assets.invalid/index.html')
  assert.equal(await page.title(), 'Assets 素材库')
  await visible('添加第一个素材文件夹')
  await shot('empty')
  assert.equal(await page.locator('button:visible').count(), 1, '空库只保留添加入口')
  await click('添加文件夹')
  await cards.nth(59).waitFor()
  await cards.first().locator('img').waitFor()
  await page.waitForFunction(() => window.mock.images.includes(6) && !window.mock.active)
  assert.equal(
    await page.locator('.asset[data-id="6"] .preview').textContent(),
    'PSD',
    '无法解码时显示扩展名',
  )
  await shot('grid-900')
  await click('排序')
  await shot('menu-900')
  await page.getByRole('menuitemradio', { name: '文件大小' }).click()
  await page.waitForFunction(() => document.querySelector('.asset')?.dataset.id === '65')
  assert.equal(await page.evaluate(() => window.mock.sort), 'size')
  await click('排序')
  await page.keyboard.press('Home')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.asset')?.dataset.id === '1')
  await click('列表视图')
  await shot('list-900')
  await cards.first().focus()
  await page.keyboard.press('ArrowDown')
  assert.equal(await cards.nth(1).getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('Escape')
  await click('网格视图')
  await page.keyboard.press('Control+f')
  assert.equal(await search.evaluate((el) => el === document.activeElement), true)
  await page.keyboard.press('Escape')
  await click('下一页')
  await cards.nth(4).waitFor({ state: 'detached' })
  assert.equal(await cards.count(), 4)
  await click('上一页')
  await click('刷新文件夹')
  await click('全部素材')
  await click('3D 模型')
  await visible('离线')
  await cards.first().click()
  assert.equal(await page.getByRole('button', { name: '在文件夹中显示' }).isDisabled(), true)
  assert.equal(await cards.first().getAttribute('draggable'), 'false')
  await click('全部')
  await search.fill('配乐')
  await page.waitForFunction(() => document.querySelectorAll('.asset').length === 1)
  await click('未标注')
  await visible('没有匹配的素材')
  await shot('no-results')
  await click('移除筛选 未标注')
  await page.waitForFunction(() => document.querySelectorAll('.asset').length === 1)
  assert.equal(await search.inputValue(), '配乐')
  await click('清除筛选')
  await cards.nth(59).waitFor()
  await cards.first().click()
  await shot('detail')
  await page.evaluate(() => {
    window.mock.pause = true
  })
  await click('刷新文件夹')
  await visible('正在刷新文件夹…')
  const edits = ['收藏', '5 星', '确认添加标签', '在文件夹中显示']
  const checkBusy = async (disabled) => {
    for (const name of edits)
      assert.equal(
        await page.getByRole('button', { name, exact: true }).isDisabled(),
        disabled,
        name,
      )
    assert.equal(await page.getByLabel('添加标签', { exact: true }).isDisabled(), disabled)
  }
  await checkBusy(true)
  await cards.nth(1).click()
  await checkBusy(true)
  await cards.first().click()
  await page.evaluate(() => {
    window.mock.pause = false
    window.mock.resume()
    delete window.mock.resume
  })
  await page.getByRole('status').waitFor({ state: 'hidden' })
  await checkBusy(false)
  await cards.first().locator('img').waitFor()
  const beforeImages = await page.evaluate(() => window.mock.images.filter((id) => id === 1).length)
  await click('收藏')
  await click('5 星')
  await page.getByLabel('添加标签', { exact: true }).fill('风景')
  await page.getByLabel('添加标签', { exact: true }).press('Enter')
  await visible('风景')
  const tag = page.getByLabel('添加标签', { exact: true })
  assert.equal(
    await tag.evaluate((el) => el === document.activeElement),
    true,
    '标注后保留输入焦点',
  )
  await tag.fill('海报')
  await tag.press('Enter')
  await visible('海报')
  await page.waitForTimeout(150)
  assert.equal(
    await page.evaluate(() => window.mock.images.filter((id) => id === 1).length),
    beforeImages,
    '标注不重新请求同图',
  )
  await page.evaluate(() => {
    window.mock.rejectTag = true
  })
  await tag.fill('临时标签')
  await tag.press('Enter')
  await visible('标签保存失败')
  assert.equal(await tag.inputValue(), '临时标签')
  await tag.press('Escape')
  assert.equal(await tag.inputValue(), '')
  await page.evaluate(() => {
    window.mock.changeImage = true
  })
  await click('4 星')
  await page.waitForFunction(
    (n) => window.mock.images.filter((id) => id === 1).length === n + 1,
    beforeImages,
  )
  await shot('tagged-900')
  assert.ok(
    await page
      .locator('.reveal')
      .evaluate(
        (button) =>
          button.getBoundingClientRect().bottom <=
          button.closest('aside').getBoundingClientRect().bottom - 8,
      ),
    '常用标签与定位操作留出底边',
  )
  await click('我的收藏')
  await visible('风景')
  await click('在文件夹中显示')
  await cards.first().dispatchEvent('dragstart')
  await click('清除评分')
  await click('移除标签 风景')
  await click('移除标签 海报')
  await click('取消收藏')
  await visible('没有匹配的素材')
  await click('清除筛选')
  await search.fill('迟到')
  await page.waitForTimeout(300)
  await search.fill('海岸')
  await page.waitForTimeout(800)
  assert.equal(await cards.count(), 1)
  await page.evaluate(() => {
    window.mock.fail = true
  })
  await click('视频')
  await click('重试')
  await visible('没有匹配的素材')
  await page.setViewportSize({ width: 1280, height: 790 })
  await click('清除筛选')
  await cards.nth(59).waitFor()
  await shot('wide')
  await click('列表视图')
  await shot('list-1280')
  assert.equal(
    await cards.first().locator('.subline').textContent(),
    '设计参考 / 参考',
    '列表副标题显示目录',
  )
  const rects = await page
    .locator('.asset .bytes')
    .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().right))
  assert.equal(new Set(rects).size, 1, '列表大小列应对齐')
  await click('网格视图')
  await cards.first().click()
  await shot('detail-1280')
  await click('查看绘画参数')
  await visible('种子　0')
  await page.setViewportSize({ width: 900, height: 560 })
  await page.evaluate(() => {
    const panel = document.querySelector('aside')
    panel.scrollTop = panel.scrollHeight
  })
  assert.ok((await page.locator('aside').evaluate((el) => el.scrollTop)) > 0)
  await cards.first().focus()
  await page.keyboard.press('ArrowRight')
  assert.equal(
    await page.locator('aside').evaluate((el) => el.scrollTop),
    0,
    '新素材详情从顶部开始',
  )
  await page.keyboard.press('ArrowLeft')
  await page.setViewportSize({ width: 900, height: 560 })
  await page.evaluate(() =>
    document.documentElement.style.setProperty('--workbench-type-offset', '4px'),
  )
  await shot('large-900')
  await click('列表视图')
  await cards.nth(1).click()
  await shot('long-900')
  await click('网格视图')
  await click('排序')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(() => window.mock.sort), 'modified')
  await click('排序')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(() => window.mock.sort), 'rating')
  assert.equal(await cards.first().getAttribute('data-id'), '8')
  await click('排序')
  await page.keyboard.press('Escape')
  assert.equal(await page.getByRole('menu').count(), 0)
  await click('外置盘 离线')
  await cards.first().click()
  await shot('offline')
  await page.evaluate(() => {
    window.mock.connect = true
  })
  await click('重新连接')
  await page.waitForFunction(() => document.querySelector('.asset')?.draggable)
  await click('移出素材库')
  await click('取消')
  assert.equal(await cards.count(), 1)
  await click('移出素材库')
  await click('确认移出')
  await cards.nth(59).waitFor()
  await page.evaluate(() => {
    window.mock.deferImage = true
  })
  await click('设计参考')
  await page.waitForFunction(() => !!window.mock.late)
  await click('移出素材库')
  await click('确认移出')
  await visible('添加第一个素材文件夹')
  assert.equal(await page.locator('.asset').count(), 0)
  await page.evaluate(() => {
    window.mock.late()
    delete window.mock.late
  })
  await page.waitForTimeout(60)
  assert.equal(await page.locator('img').count(), 0)
  await shot('empty-large')
  const state = await page.evaluate(() => window.mock)
  assert.deepEqual(state.calls, [
    ['refresh', 1],
    ['refresh', 1],
    ['refresh', 2],
    ['reveal', 1],
    ['drag', 1],
    ['refresh', 2],
  ])
  assert.ok(state.peak > 0 && state.peak <= 4 && !state.images.includes(5))
  assert.deepEqual(errors, [])
  console.log('Assets UI OK · 900×560 / 1280×790 · thumbnail peak', state.peak)
} finally {
  await browser.close()
}
