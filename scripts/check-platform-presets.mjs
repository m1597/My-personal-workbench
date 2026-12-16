import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { _electron as electron, expect } from '@playwright/test'

await mkdir('tmp', { recursive: true })
const root = await mkdtemp(path.resolve('tmp/platform-presets-'))
console.log(root)
const results = []
for (let run = 0; run < 3; run++) {
  const app = await electron.launch({
    args: [
      path.resolve('dist/component-prototype/host'),
      '--mode=workbench',
      '--workbench=' + path.resolve('out/renderer/index.html'),
      '--user-data-dir=' + path.join(root, 'profile-' + run),
      '--mute-audio',
    ],
    env: { ...process.env, WORKBENCH_TEST_BACKGROUND: '1' },
  })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(8000)
    await app.evaluate(({ app, BaseWindow, screen }) => {
      const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x))
      for (const w of BaseWindow.getAllWindows()) {
        const { x, width } = w.getBounds()
        if (w.isFocusable() || x + width > left || !app.commandLine.hasSwitch('mute-audio'))
          throw Error('工作台必须离屏、不可聚焦且静音')
      }
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    await expect(button('打开 Music')).toBeVisible()
    await page.evaluate(() => {
      const layout = {
        grid: {
          width: 1400,
          height: 800,
          orientation: 'HORIZONTAL',
          root: { type: 'branch', size: 800, data: [] },
        },
        panels: {},
      }
      const items = Array.from({ length: 40 }, (_, i) => ({ name: '方案' + i, layout }))
      localStorage.setItem('workbench.layoutPresets', JSON.stringify({ version: 1, items }))
    })
    await page.reload()
    await expect(button('打开 Music')).toBeVisible()
    const session = await page.context().newCDPSession(page)
    async function heap() {
      await session.send('HeapProfiler.collectGarbage')
      return (await session.send('Runtime.getHeapUsage')).usedSize
    }
    await page.waitForTimeout(500)
    const idle = await heap()
    await page.evaluate(() => {
      const get = Storage.prototype.getItem
      window.presetReads = 0
      // Weak references let GC discard every unused parsed tree, even during measurement.
      window.layoutRefs = []
      const parse = JSON.parse
      JSON.parse = (...args) => {
        const value = parse(...args)
        if (value?.items?.[0]?.name === '方案0')
          for (const item of value.items) window.layoutRefs.push(new WeakRef(item.layout))
        return value
      }
      Storage.prototype.getItem = function (key) {
        if (key === 'workbench.layoutPresets') window.presetReads++
        return get.call(this, key)
      }
    })
    for (let cycle = 0; cycle < 3; cycle++) {
      await button('打开 Music').press('Enter')
      await expect
        .poll(() => page.evaluate(async () => (await window.musicDock.status()).phase))
        .toBe('ready')
      await page.evaluate(() => window.musicDock.stop())
      await expect(button('打开 Music')).toBeVisible()
    }
    await page.waitForTimeout(500)
    await heap()
    const reads = await page.evaluate(() => window.presetReads)
    const countLive = () =>
      page.evaluate(() => {
        const live = window.layoutRefs.filter((ref) => ref.deref()).length
        window.layoutRefs = []
        return live
      })
    const retained = await countLive()
    const stopped = await heap()
    await button('布局').press('Enter')
    await expect(page.getByRole('menuitem', { name: '方案0', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toBeHidden()
    await page.waitForTimeout(500)
    await heap()
    const afterClose = await countLive()
    await page.evaluate(() => {
      const key = 'workbench.layoutPresets'
      const presets = JSON.parse(localStorage.getItem(key))
      presets.items[1].name = '新方案'
      localStorage.setItem(key, JSON.stringify(presets))
    })
    await button('布局').press('Enter')
    await expect(page.getByRole('menuitem', { name: '方案0', exact: true })).toBeVisible()
    const fresh = await page.getByRole('menuitem', { name: '新方案' }).isVisible()
    await page.getByRole('menuitem', { name: '方案0', exact: true }).press('Enter')
    await expect(page.locator('.toolbar-layout-name')).toHaveText('方案0')
    await button('工作台设置').press('Enter')
    await expect(page.locator('.settings-page-heading h1')).toHaveCSS('font-size', '18px')
    const combo = page.getByRole('combobox', { name: '字号', exact: true })
    await combo.press('Space')
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await expect(combo).toHaveText('大')
    const styles = []
    for (const width of [1400, 920]) {
      await session.send('Emulation.setDeviceMetricsOverride', {
        width,
        height: 850,
        deviceScaleFactor: 1,
        mobile: false,
      })
      await page.waitForFunction((width) => innerWidth === width, width)
      if (width === 920) await page.locator('.category-toggle').press('Enter')
      const current = page.locator('.category-link[aria-current]')
      await expect(current).toBeVisible()
      await current.focus()
      if (!run)
        await page.screenshot({
          path: path.join(root, width + '.png'),
          animations: 'disabled',
          style: ':root { background: var(--base) !important }',
        })
      styles.push(
        await current.evaluate((el) => {
          const title = getComputedStyle(document.querySelector('.settings-content h2'))
          const heading = getComputedStyle(document.querySelector('.settings-page-heading h1'))
          const style = getComputedStyle(el)
          return [
            heading.fontSize,
            title.fontSize,
            title.fontWeight,
            style.color,
            style.backgroundColor,
          ]
        }),
      )
    }
    await button('布局与启动').press('Enter')
    await page.getByRole('combobox', { name: '启动时打开' }).press('Space')
    await expect(page.getByRole('option', { name: '方案0', exact: true })).toBeVisible()
    await page.getByRole('option', { name: '新方案', exact: true }).click()
    await expect(page.getByRole('combobox', { name: '启动时打开' })).toHaveText('新方案')
    await page.reload()
    await expect(page.locator('.toolbar-layout-name')).toHaveText('新方案')
    results.push({ idle, stopped, reads, retained, afterClose, fresh, styles })
    console.log(JSON.stringify(results.at(-1)))
  } finally {
    await app.close()
  }
}
await writeFile(path.join(root, 'results.json'), JSON.stringify(results, null, 2))
for (const { reads, retained, afterClose, fresh, styles } of results) {
  assert.ok(fresh, '重新展开菜单应显示最新布局')
  assert.equal(reads, 0, '组件开关不应读取隐藏的布局列表')
  assert.equal(retained, 0, '隐藏菜单不应持有布局树')
  assert.equal(afterClose, 0, '关闭菜单应释放布局树')
  for (const style of styles)
    assert.deepEqual(style, [
      '20px',
      '26px',
      '500',
      'rgb(128, 186, 255)',
      'rgba(40, 69, 104, 0.65)',
    ])
}
