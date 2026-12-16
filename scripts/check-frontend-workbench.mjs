import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdirSync } from 'node:fs'

// Load the real renderer with isolated preferences, a synthetic layout and mock host bridges.
const { chromium } = createRequire(import.meta.url)('@playwright/test')
const renderer = resolve(process.env.FITBAY_RENDERER ?? 'out/renderer')
const dir = 'tmp/review-frontend'
mkdirSync(dir, { recursive: true })
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: [
    '--mute-audio',
    '--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND',
    '--allow-file-access-from-files',
    '--renderer-process-limit=1',
  ],
})
try {
  const page = await browser.newPage({
    viewport: { width: 900, height: 640 },
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route(/^https?:/, (route) => route.abort())
  await page.addInitScript(() => {
    const zh = location.search === '?zh'
    localStorage.setItem(
      'workbench.preferences.v1',
      JSON.stringify(
        zh ? { language: 'zh-CN', size: 'standard' } : { language: 'en', size: 'large' },
      ),
    )
    const leaf = (id, size) => ({ type: 'leaf', size, data: { id, views: [] } })
    const layout = {
      panels: {},
      activeGroup: 'left',
      grid: {
        width: 876,
        height: 584,
        orientation: 'HORIZONTAL',
        root: {
          type: 'branch',
          size: 584,
          data: [
            { type: 'branch', size: 190, data: [leaf('left', 160), leaf('lower', 416)] },
            leaf('right', 678),
          ],
        },
      },
    }
    const tabs = ['component-music', 'component-prompts']
    for (const id of tabs) layout.panels[id] = { id, contentComponent: 'component-slot', title: id }
    Object.assign(layout.grid.root.data[1].data, { views: tabs, activeView: tabs[0] })
    localStorage.setItem('workbench.layout', JSON.stringify({ version: 1, layout }))
    localStorage.setItem(
      'workbench.layoutPresets',
      JSON.stringify({
        version: 1,
        items: Array.from({ length: 25 }, (_, i) => ({
          name: i ? 'Workspace ' + i : 'LongName'.repeat(10),
          layout,
        })),
      }),
    )
    window.firstWorkspace = {}
    window.fitbayToolkit = { available: async () => true }
    window.musicDock = {
      bounds: () => {},
      inventory: async () => ({ installed: true }),
      subscribe: () => () => {},
      status: async () => ({ phase: 'ready', mode: 'standalone', presentation: 'background' }),
      show: async () => ({ ok: false, error: 'ComponentUnavailable'.repeat(9) }),
    }
    window.promptDock = { ...window.musicDock, status: async () => ({ phase: 'unavailable' }) }
  })
  const url = pathToFileURL(resolve(renderer, 'index.html')).href
  await page.goto(url)
  await page.locator('.quick-component').first().waitFor()
  const header = page.locator('.app-header')
  const menu = page.locator('.workbench-menu')
  const capture = (name) => page.screenshot({ path: dir + '/' + name + '.png' })
  await page.evaluate(() => document.fonts.ready.then(() => true))
  const toolbarWidths = () =>
    header.locator(':scope > button').evaluateAll((buttons) => buttons.map((b) => b.clientWidth))
  const normalWidths = await toolbarWidths()
  const fits = (locator) => locator.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
  const check = (ok, description) => {
    if (!ok) errors.push(description)
  }
  const quick = page.locator('.quick-start').first()
  const quickGeometry = await quick.evaluate((el) => {
    const title = el.querySelector('h2').getBoundingClientRect()
    const panel = el.getBoundingClientRect()
    return title.top >= panel.top && el.scrollWidth <= el.clientWidth
  })
  check(quickGeometry, 'the first quick-start title must be reachable in a short split')
  check(
    await quick.evaluate(
      (el) =>
        el.querySelector('button').getBoundingClientRect().bottom <=
        el.getBoundingClientRect().bottom,
    ),
    'the first shortcut must fit below the title without scrolling',
  )
  await capture('quick')
  const last = quick.locator('.quick-component').last()
  await last.focus()
  check(
    await last.evaluate((el) => {
      const panel = el.closest('.quick-start').getBoundingClientRect()
      const rect = el.getBoundingClientRect()
      return rect.top >= panel.top && rect.bottom <= panel.bottom + 1
    }),
    'a focused quick-start action must scroll fully into view',
  )
  await capture('quick-focus')

  const tabs = page.locator('.dv-tab')
  assert.equal(await tabs.count(), 2)
  await tabs.first().focus()
  await page.keyboard.press('ArrowRight')
  check(await tabs.nth(1).evaluate((el) => el.matches(':focus')), 'Dockview arrow navigation')
  check(
    await tabs.nth(1).evaluate((el) => {
      const focus = getComputedStyle(el, '::after')
      return (
        el.matches(':focus-visible') &&
        focus.outlineStyle === 'solid' &&
        focus.outlineColor === 'rgb(128, 186, 255)'
      )
    }),
    'Dockview keyboard focus must have a visible accent outline',
  )
  await capture('tabs')

  await header.getByText('Layouts', { exact: true }).click()
  await menu.waitFor()
  await capture('layouts')
  check(
    await menu.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return rect.top >= 0 && rect.bottom <= innerHeight && el.scrollWidth <= el.clientWidth + 1
    }),
    'the layouts menu and long names must fit the viewport',
  )
  await page.keyboard.press('End')
  check(
    await menu.getByText('Manage layouts', { exact: true }).evaluate((el) => {
      const r = el.getBoundingClientRect()
      return r.top >= 0 && r.bottom <= innerHeight
    }),
    'End must reveal Manage layouts',
  )
  await page.keyboard.press('Enter')
  const dialog = page.locator('.layout-content')
  await dialog.waitFor()
  check(
    await fits(dialog),
    'long names must not push the saved layout dropdown arrow out of the dialog',
  )
  await dialog.getByRole('combobox').click()
  const options = page.getByRole('listbox')
  await options.waitFor()
  check(await fits(options), 'long saved layout names must wrap in the listbox')
  await capture('manage-list')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  await header.getByText('Components', { exact: true }).click()
  await menu.waitFor()
  const states = await menu.locator('.component-menu-columns small').evaluateAll((els) =>
    els.map((el) => ({
      x: Math.round(el.getBoundingClientRect().left),
      fits: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
      described:
        el.closest('[role=menuitemcheckbox]').getAttribute('aria-description') === el.textContent,
    })),
  )
  assert.equal(states.length, 3)
  check(
    states.every((state) => state.fits && state.x === states[0].x),
    'component statuses must fit and align',
  )
  check(
    states.every((state) => state.described),
    'the component status must have an accessible description',
  )
  await capture('components')
  await menu.getByText('Music', { exact: true }).click()
  await header.locator('[role=alert]').waitFor()
  check(
    (await fits(header)) && (await toolbarWidths()).every((w, i) => w >= normalWidths[i]),
    'a long error must not squeeze the toolbar or move Settings offscreen',
  )
  await capture('error')
  // Model the available CSS pixels at 150% zoom and reserve space for window controls.
  await page.setViewportSize({ width: 600, height: 427 })
  await page.addStyleTag({ content: '.app-header { padding-inline-end: 145px; }' })
  check(
    await header
      .locator('.settings-trigger')
      .evaluate((el) => el.getBoundingClientRect().right <= 455),
    'a zoomed error must not push Settings into the native controls',
  )
  check(
    await quick.getByText('Toolkit', { exact: true }).evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el.lastChild)
      return range.getClientRects().length === 1
    }),
    'the Toolkit label must not wrap a single trailing letter at 150%',
  )
  await capture('zoom')
  await page.setViewportSize({ width: 900, height: 640 })

  // Reload into a fresh component tree even if the error hid the gear.
  await page.reload()
  await header.locator('.settings-trigger').click()
  const toggle = page.locator('.category-toggle')
  await toggle.click()
  await page.locator('.category-link').nth(1).press('Enter')
  await page.waitForFunction(
    () => document.querySelector('.category-toggle').ariaExpanded === 'false',
  )
  await capture('category')
  check(
    await toggle.evaluate((el) => el.matches(':focus')),
    'collapsing navigation must retain keyboard focus',
  )
  await page.keyboard.press('Escape')
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  check(
    await header.locator('.settings-trigger').evaluate((el) => el.matches(':focus')),
    'Escape must return to Settings',
  )
  await header.locator('.settings-trigger').click()
  await toggle.click()
  await page.locator('.category-link').nth(1).click()
  await page.locator('.settings-content').getByRole('combobox').first().click()
  await options.waitFor()
  check(await fits(options), 'long layout names must wrap in the startup settings listbox')
  await capture('settings-list')
  await page.keyboard.press('Escape')
  await options.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url + '?zh')
  await page.locator('.quick-component').first().waitFor()
  await header.getByText('组件', { exact: true }).click()
  await menu.waitFor()
  check(await fits(menu), 'Chinese component menu must fit')
  await capture('wide-menu')
  await page.keyboard.press('Escape')
  await header.locator('.settings-trigger').click()
  const category = page.locator('.category-link').nth(1)
  await category.press('Enter')
  check(
    await category.evaluate((el) => el.matches(':focus')),
    'wide sidebar keeps its selected link focused',
  )
  await capture('wide-settings')
  assert.deepEqual(errors, [])
  console.log(
    'PASS quick start, tabs, layouts, component statuses, header error and settings focus',
  )
} finally {
  await browser.close()
}
