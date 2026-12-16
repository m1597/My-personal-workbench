// The browser runs offline. Host replies are deliberately delayed and reordered.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'
import { toolDefaults } from '../components/toolkit/bindings.mjs'

const catalog = JSON.parse(await readFile('components/toolkit/catalog.json', 'utf8'))
const start = 'https://toolkit.invalid/components/toolkit/index.html'
const browser = await chromium.launch({
  executablePath: process.env.FITBAY_HEADLESS_CHROMIUM,
  headless: true,
  args: ['--mute-audio', '--disable-background-networking', '--disable-gpu'],
})
try {
  const p = await browser.newPage({
    viewport: { width: 425, height: 710 },
    serviceWorkers: 'block',
  })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.setDefaultTimeout(2200)
  await p.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== new URL(start).origin) return route.abort()
    if (url.pathname.endsWith('/recorder.js'))
      return route.fulfill({ contentType: 'text/javascript', body: 'window.FitBayRecorder={}' })
    if (
      !/^\/components\/toolkit\/[\w.-]+\.(?:m?js|css|html)$/.test(url.pathname) &&
      url.pathname !== '/src/renderer/src/styles/tokens.css'
    )
      return route.abort()
    return route.fulfill({
      path: url.pathname.slice(1),
      contentType: url.pathname.endsWith('.css')
        ? 'text/css'
        : url.pathname.endsWith('.html')
          ? 'text/html'
          : 'text/javascript',
    })
  })
  await p.addInitScript(
    (settings) => {
      const mount = () => ({ render() {}, dispose() {} })
      window.dismissed = 0
      window.pending = {}
      window.toolkit = {
        state: async () => ({ kind: 'home', settings }),
        onToolTarget(cb) {
          window.openTool = cb
        },
        batchInputs: async ({ id }) =>
          new Promise((resolve) => {
            window.pending[id] = resolve
          }),
        mountRecorder: mount,
        mountChoice: mount,
        connections: async () => ({ connections: [], routes: {}, migrationPending: [] }),
        chooseFiles: async () => [{ id: 'x', name: '样本.md', type: 'text/plain' }],
        planRename: async () => ({ token: 'test', rows: [{ from: '样本.md', to: '文件-001.md' }] }),
        applyRename: async () =>
          new Promise((_, reject) => {
            window.fail = () => reject(Error('部分文件已改名，请按预览核对'))
          }),
        dismiss: async () => {
          window.dismissed++
        },
        clearQr: async () => {},
      }
    },
    { ...toolDefaults(), catalog, notice: '' },
  )
  const expectSoon = (locator) => expect(locator, { timeout: 1100 })
  const button = (name) => p.getByRole('button', { name, exact: true })
  const go = async (id) => p.evaluate((id) => window.openTool(id), id)
  const title = p.locator('.tool-page h2')
  const pick = async () => {
    await go('rename')
    await button('选择文件').click()
    await button('预览名称').click()
    await button('确认重命名').click()
    await p.waitForFunction(() => !!window.fail)
  }
  const check = async (name, fn) => {
    await p.goto(start)
    await p.waitForSelector('button[data-tool="rename"]')
    try {
      await fn()
      console.log('PASS', name)
    } catch (e) {
      errors.push(name + ' ' + e.message.slice(0, 180))
    }
  }
  await check('输入法或子控件处理过的 Esc 不能关闭窗口', async () => {
    await go('diff')
    const input = p.getByLabel('原文', { exact: true })
    await input.fill('正在输入')
    await input.evaluate((el) => {
      for (const isComposing of [true, false]) {
        const e = new KeyboardEvent('keydown', {
          key: 'Escape',
          isComposing,
          cancelable: true,
          bubbles: true,
        })
        if (!isComposing) e.preventDefault()
        el.dispatchEvent(e)
      }
    })
    assert.equal(await p.evaluate(() => window.dismissed), 0)
  })
  await check('旧文件批次不能覆盖后开的对比草稿', async () => {
    await go({ id: 'old', tool: 'rename' })
    await p.waitForFunction(() => window.pending.old !== undefined)
    await go('diff')
    const left = p.getByLabel('原文', { exact: true })
    await left.fill('不丢失')
    await p.evaluate(() =>
      window.pending.old([{ id: 'old', name: '旧批次.txt', type: 'text/plain' }]),
    )
    await p.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    )
    await expectSoon(left).toHaveValue('不丢失')
  })
  await check('提交中阻止返回及切页，失败后可核对并恢复', async () => {
    await pick()
    await go('diff')
    await p.evaluate(() => window.fail())
    await expectSoon(title).toHaveText('文件批量重命名')
    await expectSoon(p.getByText('部分文件已改名，请按预览核对')).toBeVisible()
    await expectSoon(p.getByText('文件-001.md', { exact: true })).toBeVisible()
    await expectSoon(button('确认重命名')).toBeDisabled()
    await button('返回').click()
    await expectSoon(p.locator('button[data-tool=diff]')).toBeVisible()
  })
  await check('提交只锁定正在处理的时间，Esc 不丢结果', async () => {
    await pick()
    await p
      .locator('.tool-page')
      .dispatchEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    assert.equal(await p.evaluate(() => window.dismissed), 0)
    await expectSoon(button('设置')).toBeDisabled()
    await expectSoon(button('返回')).toBeDisabled()
    await p.evaluate(() => window.fail())
    await expectSoon(button('返回')).toBeEnabled()
    await expectSoon(button('设置')).toBeEnabled()
  })
  await check('设置中收到工具请求时恢复错误提示区', async () => {
    await button('设置').click()
    await p.locator('.settings-shortcut, .fitbay-settings-shell .binding-help').first().waitFor()
    await pick()
    await p.evaluate(() => window.fail())
    await expectSoon(p.getByText('部分文件已改名，请按预览核对')).toBeVisible()
  })
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
