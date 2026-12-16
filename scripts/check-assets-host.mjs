import { _electron as electron, expect } from '@playwright/test'
import { checkEditorWindow } from './editor-window-checks.mjs'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const prototype = path.resolve('dist/component-prototype')
const entry = pathToFileURL(path.join(prototype, 'assets/index.html')).href
await mkdir('tmp', { recursive: true })
const root = await mkdtemp(path.resolve('tmp/assets-host-'))
const folder = path.join(root, '样例素材')
const original = path.join(folder, '海岸.png')
const profile = path.join(root, 'profile')
let app

async function openAssets() {
  app = await electron.launch({
    args: [
      path.join(prototype, 'host'),
      '--mode=workbench',
      '--workbench=' + path.resolve('out/renderer/index.html'),
      '--user-data-dir=' + profile,
    ],
    env: { ...process.env, WORKBENCH_TEST_BACKGROUND: '1' },
  })
  // No native dialogs, external window activation or real OS drag in this test.
  await app.evaluate(({ app, dialog, shell }, folder) => {
    let first = true
    dialog.showOpenDialog = async () => {
      const canceled = first
      first = false
      return { canceled, filePaths: canceled ? [] : [folder] }
    }
    app.assetActions = []
    shell.showItemInFolder = (file) => app.assetActions.push(['show', file])
  }, folder)
  const workbench = await app.firstWindow()
  workbench.setDefaultTimeout(8000)
  const quick = workbench.locator('.quick-components').getByRole('button', { name: '素材库' })
  await expect(quick).toBeVisible()
  await workbench.getByRole('button', { name: '组件', exact: true }).click()
  expect(app.windows()).toHaveLength(1)
  const item = workbench.locator('#window-menu').getByText('Assets 素材库', { exact: true })
  await expect(item).toBeVisible()
  const [page] = await Promise.all([app.waitForEvent('window', { timeout: 8000 }), item.click()])
  page.setDefaultTimeout(8000)
  await expect(page).toHaveURL(entry)
  await checkEditorWindow(page, '素材库')
  await app.evaluate(({ app, BrowserWindow }, entry) => {
    const target = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL() === entry)
    target.webContents.startDrag = ({ file }) => app.assetActions.push(['drag', file])
  }, entry)
  await quick.click()
  await expect(quick).toBeEnabled()
  expect(app.windows()).toHaveLength(2)
  expect(await workbench.evaluate(() => typeof window.fitbayAssets)).toBe('undefined')
  expect(
    await page.evaluate(() => [typeof require, typeof process, typeof window.fitbayAssetsHost]),
  ).toEqual(['undefined', 'undefined', 'undefined'])
  expect(await page.evaluate(() => window.open('about:blank') === null)).toBe(true)
  expect(await page.evaluate(() => Notification.requestPermission())).toBe('denied')
  return page
}

try {
  await mkdir(path.join(folder, '项目'), { recursive: true })
  await copyFile('src/renderer/public/fitbay.png', original)
  const before = await readFile(original)
  for (const file of ['项目/模型.blend', '配乐.mp3', '片段.mp4', '忽略.txt'])
    await writeFile(path.join(folder, file), 'test')
  const page = await openAssets()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const cards = page.locator('.asset')
  await button('添加文件夹').click()
  await expect(cards).toHaveCount(0)
  await button('添加文件夹').click()
  await expect(cards).toHaveCount(4)
  const image = cards.filter({ hasText: '海岸' })
  await expect.poll(() => image.locator('img').evaluate((i) => i.naturalWidth)).toBeGreaterThan(0)
  await image.click()
  await button('收藏').click()
  await button('取消收藏').waitFor()
  await button('5 星').click()
  await button('清除评分').waitFor()
  const tagInput = page.getByRole('textbox', { name: '添加标签', exact: true })
  await tagInput.fill('风景')
  await tagInput.press('Enter')
  await button('移除标签 风景').waitFor()
  await button('在文件夹中显示').click()
  await expect.poll(() => app.evaluate(({ app }) => app.assetActions)).toEqual([['show', original]])
  await image.dispatchEvent('dragstart')
  await expect
    .poll(() => app.evaluate(({ app }) => app.assetActions))
    .toEqual([
      ['show', original],
      ['drag', original],
    ])
  if (process.env.ASSETS_SCREENSHOT) await page.screenshot({ path: 'tmp/assets-example.png' })
  await button('未标注').click()
  await expect(cards).toHaveCount(3)
  await expect(image).toHaveCount(0)
  await expect(page.evaluate(() => window.fitbayAssets.thumbnail('../outside'))).rejects.toThrow()
  await app.close()
  app = undefined
  const restored = await openAssets()
  await restored.getByRole('searchbox').fill('风景')
  await expect(restored.locator('.asset')).toHaveCount(1)
  const { items, folders } = await restored.evaluate(() =>
    window.fitbayAssets.list({ favorite: true }),
  )
  expect(items).toHaveLength(1)
  expect(items[0]).toMatchObject({ name: '海岸.png', rating: 5, tags: ['风景'], favorite: true })
  expect((await readFile(original)).equals(before)).toBe(true)
  await rename(folder, folder + '-offline')
  const offline = await restored.evaluate(async (id) => {
    await window.fitbayAssets.refresh(id)
    return window.fitbayAssets.list({ query: '风景' })
  }, folders[0].id)
  expect(offline.items[0]).toMatchObject({ missing: true, tags: ['风景'] })
  await rename(folder + '-offline', folder)
  await restored.evaluate((id) => window.fitbayAssets.refresh(id), folders[0].id)
  const online = await restored.evaluate(() => window.fitbayAssets.list({ query: '风景' }))
  expect(online.items[0]).toMatchObject({ missing: false, id: items[0].id })
  const action = (name) => restored.getByRole('button', { name, exact: true })
  await action('样例素材').click()
  await action('移出素材库').click({ timeout: 2000 })
  await expect(restored.getByRole('dialog')).toContainText(folder)
  await action('取消').click()
  await expect(restored.locator('.asset')).toHaveCount(1)
  await action('移出素材库').click()
  await action('确认移出').click()
  await expect(restored.getByText('添加第一个素材文件夹')).toBeVisible()
  expect((await readFile(original)).equals(before)).toBe(true)
  expect(await restored.evaluate(() => window.fitbayAssets.list())).toMatchObject({
    folders: [],
    total: 0,
  })
  await restored.close()
  await expect.poll(() => app.windows().length).toBe(1)
  console.log(
    'PASS Assets menu, sandbox, folder picker, metadata, filters, restart and reconnection',
  )
} finally {
  await app?.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
