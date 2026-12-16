import { _electron as electron, expect } from '@playwright/test'
import { checkEditorWindow } from './editor-window-checks.mjs'
import { cp, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const prototype = path.resolve('dist/component-prototype')
await mkdir('tmp', { recursive: true })
const root = await mkdtemp(path.resolve('tmp/workflow-host-'))
const fixture = process.argv.includes('--fixture')
const host = path.join(root, 'host')
const workflow = path.join(root, 'workflow')
const entry = pathToFileURL(path.join(workflow, 'index.html')).href

async function checkNetwork(app) {
  let requests = 0
  const server = createServer((_request, response) => {
    requests++
    response.end('test')
  })
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  )
  try {
    const blocked = await app.evaluate(async ({ session }, port) => {
      try {
        await session.fromPartition('persist:fitbay-workflow').fetch('http://127.0.0.1:' + port)
        return false
      } catch (error) {
        return String(error).includes('ERR_BLOCKED_BY_CLIENT')
      }
    }, server.address().port)
    expect(requests).toBe(0)
    expect(blocked).toBe(true)
  } finally {
    server.close()
  }
}

async function checkWrongSender(app) {
  const opening = app.waitForEvent('window', { timeout: 7000 })
  await app.evaluate(
    async ({ BrowserWindow }, preload) => {
      const other = new BrowserWindow({
        show: false,
        focusable: false,
        skipTaskbar: true,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          preload,
          additionalArguments: ['--enable-workflow'],
        },
      })
      await other.loadURL('about:blank')
    },
    path.join(host, 'workbench-preload.cjs'),
  )
  const other = await opening
  await expect(other.evaluate(() => window.fitbayWorkflow.open())).rejects.toThrow(/DENIED/)
  await other.close()
}

function launch(profile) {
  return electron.launch({
    args: [
      host,
      '--mode=workbench',
      '--workbench=' + path.resolve('out/renderer/index.html'),
      '--user-data-dir=' + path.join(root, profile),
    ],
    env: { ...process.env, WORKBENCH_TEST_BACKGROUND: '1' },
  })
}

let app
try {
  await cp(path.join(prototype, 'host'), host, { recursive: true })
  if (fixture) await cp('examples/component-host', host, { recursive: true })
  app = await launch('missing-profile')
  const missing = await app.firstWindow()
  await missing.getByRole('button', { name: '组件', exact: true }).click({ timeout: 7000 })
  await expect(missing.locator('#window-menu')).toBeVisible()
  await expect(missing.locator('#window-menu').getByText(/Workflow/)).toHaveCount(0)
  await expect(
    missing.locator('.quick-components').getByRole('button', { name: /工作流|素材库/ }),
  ).toHaveCount(0)
  expect(await missing.evaluate(() => typeof window.fitbayWorkflow)).toBe('undefined')
  await app.close()
  app = undefined
  if (fixture) {
    await mkdir(workflow)
    await writeFile(path.join(workflow, 'workflow.css'), 'body{color:white}')
    await writeFile(path.join(workflow, 'workflow.js'), '// fixture')
    await writeFile(
      path.join(workflow, 'index.html'),
      '<!doctype html><div id="root">Workflow</div>',
    )
  } else await cp(path.join(prototype, 'workflow'), workflow, { recursive: true })
  app = await launch('profile')
  const shell = await app.firstWindow()
  shell.setDefaultTimeout(7000)
  const quick = shell.locator('.quick-components').getByRole('button', { name: '工作流' })
  await expect(quick).toBeVisible()
  const menu = shell.getByRole('button', { name: '组件', exact: true })
  const item = shell.locator('#window-menu').getByText('Workflow 自动化', { exact: true })
  await menu.click()
  await expect(item).toBeVisible()
  expect(app.windows()).toHaveLength(1)
  await checkWrongSender(app)
  const bundle = path.join(workflow, 'workflow.js')
  await rename(bundle, bundle + '.missing')
  await item.click()
  await expect(shell.getByText('无法打开 Workflow，请重新构建开发版')).toBeVisible()
  expect(app.windows()).toHaveLength(1)
  await rename(bundle + '.missing', bundle)
  await menu.click()
  const opening = app.waitForEvent('window', { timeout: 7000 })
  await item.click()
  const page = await opening
  await expect(page).toHaveURL(entry)
  await expect(page.locator('#root, #app').first()).toBeVisible()
  expect(
    await page.evaluate(() => [typeof require, typeof process, typeof window.fitbayWorkflow]),
  ).toEqual(['undefined', 'undefined', 'undefined'])
  expect(
    await app.evaluate(({ BrowserWindow, session }, entry) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === entry)
      return (
        win.webContents.session === session.fromPartition('persist:fitbay-workflow') &&
        !win.isFocused()
      )
    }, entry),
  ).toBe(true)
  await checkNetwork(app)
  if (!fixture) {
    await checkEditorWindow(page, '工作流')
    await page.getByRole('button', { name: '试跑', exact: true }).click({ timeout: 7000 })
    await expect(page.locator('.steps')).toContainText('加入发布清单')
    if (process.env.WORKFLOW_SCREENSHOT)
      await page.screenshot({ path: path.resolve('tmp/workflow-example.png') })
    await page.getByLabel('起始文本').fill('整理草稿')
    await expect(page.locator('.steps button')).toHaveCount(0)
    await expect(page.locator('.react-flow__node-manual')).toHaveCount(1)
  }
  expect(await page.evaluate(() => Notification.requestPermission())).toBe('denied')
  await page.evaluate(() => localStorage.setItem('workflow-test', 'draft'))
  expect(await shell.evaluate(() => localStorage.getItem('workflow-test'))).toBeNull()
  await menu.click()
  await item.click()
  await shell.evaluate(() =>
    Promise.all([window.fitbayWorkflow.open(), window.fitbayWorkflow.open()]),
  )
  expect(app.windows()).toHaveLength(2)
  expect(await page.evaluate(() => window.open('about:blank') === null)).toBe(true)
  await page.evaluate(() => {
    location.href = '../host/package.json'
    return new Promise((resolve) => requestAnimationFrame(() => resolve()))
  })
  expect(await page.evaluate(() => location.href)).toBe(entry)
  await page.evaluate(() => {
    location.href = 'about:blank'
  })
  await expect.poll(() => page.isClosed()).toBe(true)
  const reopened = app.waitForEvent('window', { timeout: 7000 })
  await quick.click()
  await expect(quick).toBeEnabled()
  const next = await reopened
  expect(app.windows()).toHaveLength(2)
  await expect(next).toHaveURL(entry)
  expect(await next.evaluate(() => localStorage.getItem('workflow-test'))).toBe('draft')
  await shell.close()
  await expect.poll(() => next.isClosed()).toBe(true)
  if (!fixture) {
    await app.close()
    app = undefined
    app = await launch('profile')
    const restored = await app.firstWindow()
    const opened = app.waitForEvent('window', { timeout: 7000 })
    await restored.evaluate(() => window.fitbayWorkflow.open())
    const draft = await opened
    await expect(draft.getByLabel('起始文本')).toHaveValue('整理草稿')
    await draft.getByRole('button', { name: '试跑', exact: true }).click({ timeout: 7000 })
    await expect(draft.locator('.steps')).toContainText('留作草稿')
    await expect(draft.locator('.steps')).not.toContainText('加入发布清单')
    await expect(draft.locator('.steps button')).toHaveCount(4)
  }
  console.log('Workflow 开发版入口、复用、隔离、草稿保留及关闭通过', fixture ? '（测试页）' : '')
} finally {
  await app?.close()
  await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 })
}
