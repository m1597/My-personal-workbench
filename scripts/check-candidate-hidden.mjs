import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { _electron, expect } from '@playwright/test'
import { checkFiles, verifyChecksums } from './build-windows-candidate.mjs'
import { checkEditorWindow } from './editor-window-checks.mjs'
import { offlineSourceRepository } from './music-source-fixture.mjs'

const root = path.resolve(process.argv[2] ?? '')
assert.equal(path.dirname(root), path.resolve('dist'))
assert.match(path.basename(root), /^windows-candidate-[a-f0-9]+-[a-z0-9_-]+$/i)
await checkFiles(root)
await verifyChecksums(root)
const profile = await mkdtemp(path.resolve('tmp/candidate-test-'))
let session
try {
  session = await _electron.launch({
    executablePath: path.join(root, 'FitBay.exe'),
    args: ['--user-data-dir=' + profile, '--disable-background-networking', '--mute-audio'],
    env: {
      ...process.env,
      WORKBENCH_TEST_BACKGROUND: '1',
      WORKBENCH_TEST_HIDE_HOME: '1',
      WORKBENCH_TEST_HIDDEN_SURFACES: '1',
    },
    timeout: 30000,
  })
  const page = await session.firstWindow()
  await offlineSourceRepository(session)
  page.setDefaultTimeout(12000)
  await page.waitForSelector('.quick-start')
  const inventory = await page.evaluate(async () => ({
    assets: !!window.fitbayAssetsHost,
    workflow: !!window.fitbayWorkflow,
    music: (await window.musicDock.inventory()).installed,
    prompts: (await window.promptDock.inventory()).installed,
    toolkit: !!(await window.fitbayToolkit.available()),
  }))
  assert.deepEqual(inventory, {
    assets: true,
    workflow: true,
    music: true,
    prompts: false,
    toolkit: true,
  })
  const quick = page.locator('.quick-components')
  await expect(quick.locator('.quick-component')).toHaveCount(4)
  // The desktop may be wide enough while the intrinsic flex width still wraps the last button.
  const layout = (width) =>
    quick.evaluate((list, width) => {
      list.parentElement.style.width = width ? width + 'px' : ''
      const rows = new Map()
      for (const button of list.children)
        rows.set(button.offsetTop, (rows.get(button.offsetTop) || 0) + 1)
      return [...rows.values()]
    }, width)
  assert.deepEqual(await layout(720), [4])
  assert.deepEqual(await layout(400), [2, 2])
  assert.deepEqual(await layout(210), [1, 1, 1, 1])
  await layout(0)
  for (const [label, folder] of [
    ['素材库', 'assets'],
    ['工作流', 'workflow'],
  ]) {
    const button = quick.getByRole('button', { name: label })
    await expect(button).toBeVisible()
    const [win] = await Promise.all([
      session.waitForEvent('window', { timeout: 12000 }),
      button.click(),
    ])
    await expect(win).toHaveURL(new RegExp('/' + folder + '/index[.]html$'))
    await checkEditorWindow(win, label)
    await expect(
      win.locator(folder === 'workflow' ? '.react-flow__node-manual' : '#empty'),
    ).toBeVisible()
    await expect(button).toBeEnabled()
    await button.click()
    await expect(button).toBeEnabled()
    assert.equal(session.windows().length, 2)
    await win.close()
  }
  await quick.getByRole('button', { name: '工具集', exact: true }).click()
  const toolkit = page.locator('.dv-tab[data-tab-panel-id=component-toolkit]')
  await expect(toolkit).toBeVisible()
  const search = page.getByRole('searchbox', { name: '搜索工具' })
  await search.fill('压缩')
  await expect(page.locator('.tool-row:visible')).toHaveCount(1)
  await page.locator('button[data-tool=compress]').click()
  await expect(page.locator('.tool-page h2')).toHaveText('图片压缩')
  await toolkit.locator('.dv-default-tab-action').click()
  await expect(quick.locator('.quick-component')).toHaveCount(4)
  await quick.getByRole('button', { name: '打开 Music', exact: true }).click()
  await expect(page.locator('.dv-tab[data-tab-panel-id=component-music]')).toBeVisible()
  await expect
    .poll(() => page.evaluate(async () => (await window.musicDock.status()).mode))
    .toBe('docked')
  await page.evaluate(() => window.musicDock.stop())
  await expect(quick.locator('.quick-component')).toHaveCount(4)
  const state = await session.evaluate(({ app, BrowserWindow, screen }) => {
    const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x))
    // The host renders via showInactive outside the desktop to keep Chromium timers running.
    const isolated = BrowserWindow.getAllWindows().every((win) => {
      const { x, width } = win.getBounds()
      return !win.isVisible() || (!win.isFocused() && !win.isFocusable() && x + width <= left)
    })
    return { profile: app.getPath('userData'), packaged: app.isPackaged, isolated }
  })
  assert.equal(path.relative(state.profile, profile), '')
  assert.equal(state.packaged, true)
  assert.equal(state.isolated, true)
  console.log('PASS candidate default launch and all four isolated quick actions', inventory)
} finally {
  await session?.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5 })
}
