import assert from 'node:assert/strict'
import { mkdtemp, readFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'
import { toolDefaults } from '../components/toolkit/bindings.mjs'

await mkdir('tmp', { recursive: true })
const evidence = await mkdtemp(path.resolve('tmp/launcher-owners-'))
console.log(evidence)
const start = 'https://toolkit.invalid/components/toolkit/index.html'
const catalog = JSON.parse(await readFile('components/toolkit/catalog.json', 'utf8'))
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
try {
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 320, height: 640 },
    serviceWorkers: 'block',
  })
  await context.route('**/*', (route) => {
    const u = new URL(route.request().url())
    if (
      u.origin !== new URL(start).origin ||
      (!/^\/components\/toolkit\/[\w.-]+\.(?:m?js|css|html)$/.test(u.pathname) &&
        u.pathname !== '/src/renderer/src/styles/tokens.css')
    )
      return route.abort()
    return route.fulfill({
      path: u.pathname.slice(1),
      contentType: u.pathname.endsWith('.html')
        ? 'text/html'
        : u.pathname.endsWith('.css')
          ? 'text/css'
          : 'text/javascript',
    })
  })
  const p = await context.newPage()
  p.setDefaultTimeout(2500)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.addInitScript(
    (settings) => {
      let target
      const apps = [],
        files = []
      const folders = (paths, path) => async (action) => {
        if (action === 'add' && !window.cancel) paths.push(path)
        if (typeof action === 'number') paths.splice(action, 1)
        return paths.slice()
      }
      window.opens = []
      window.refreshes = 0
      window.polls = 0
      window.toolkit = {
        state: async () => ({ kind: 'home', settings }),
        onToolTarget: (fn) => {
          target = fn
        },
        runTool: async (id) => target(id),
        dismiss: () => {
          window.dismissed = true
        },
        launcherPrograms: folders(apps, 'D:\\Apps\\设计工具\\便携应用'),
        launcherRoots: folders(files, 'E:\\工作区\\文档'),
        launcherChanged: async () => {
          window.polls++
          return false
        },
        launcherRefresh: async () => {
          window.refreshes++
        },
        launcherOpen: async (id) => window.opens.push(id),
        launcherSearch: async (q) => {
          if (q === 'old')
            await new Promise((resolve) => {
              window.finish = resolve
            })
          if (q === 'fail') throw Error('索引暂不可用')
          const rows = [
            {
              id: 'a',
              name: 'Studio',
              type: 'app',
              source: '开始菜单',
              folder: 'C:\\Programs\\Design',
            },
            {
              id: 'b' + window.refreshes,
              name: 'Studio',
              type: 'app',
              source: '软件目录',
              folder: 'D:\\Apps\\PortableStudio\\Design\\Edition2026\\bin',
              detail: 'Studio.exe',
            },
            {
              id: 'f',
              name: 'Studio 手册.pdf',
              type: 'file',
              source: '文件目录',
              folder: 'E:\\工作区\\文档',
            },
          ]
          return { rows: rows.filter((r) => r.name.toLowerCase().includes(q.toLowerCase())) }
        },
        queryOwners: async (kind) => {
          if (window.pending)
            await new Promise((_resolve, reject) => {
              window.finishOwner = () => reject(Error('迟到的失败'))
            })
          if (window.cancel) return
          if (window.failed) throw Error('文件不可访问')
          if (window.empty) return { count: 0, rows: [] }
          if (kind === 'file') return { count: 1, rows: [] }
          return {
            count: 128,
            partial: true,
            rows: [
              { name: 'Studio.exe', pid: 4512 },
              { name: 'VeryLongProcessNameForSyntheticWindowTesting.exe', pid: 6240 },
            ],
          }
        },
      }
    },
    { ...toolDefaults(), catalog, notice: '' },
  )
  await p.goto(start)
  const enter = (id) => p.locator('button[data-tool=' + id + ']').click()
  const btn = (name) => p.getByRole('button', { name, exact: true })
  const shot = async (name) => {
    await p.screenshot({ path: path.join(evidence, name + '.png'), animations: 'disabled' })
    assert(
      await p.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll('.tool-page,.launcher-results,.owner-results'),
        ].every((n) => n.scrollWidth <= n.clientWidth + 1),
      ),
      name,
    )
  }
  const check = expect.configure({ timeout: 1200 })
  await enter('launcher')
  const input = p.getByRole('combobox')
  await check(input).toBeFocused()
  await input.fill('old')
  await p.waitForFunction(() => window.finish)
  await input.fill('studio')
  await check(p.getByRole('option')).toHaveCount(3)
  await p.evaluate(() => window.finish())
  await input.press('ArrowDown')
  await shot('launcher')
  await input.press('Control+Enter')
  const modified = await p.evaluate(() => window.opens.slice())
  await btn('返回').click()
  await enter('owners')
  await btn('选择文件夹').click()
  const panel = p.locator('.tool-page')
  await check(panel).toContainText('4512')
  await check(p.getByRole('searchbox')).toBeFocused()
  await shot('owners')
  await p.evaluate(() => {
    window.cancel = true
  })
  await btn('选择文件').click()
  const kept = (await panel.textContent()).includes('4512')
  assert.deepEqual({ modified, kept }, { modified: [], kept: true })
  await check(panel).toContainText('已取消')
  const filter = p.getByRole('searchbox')
  await filter.fill('6240')
  await check(panel).not.toContainText('4512', { useInnerText: true })
  await check(panel).toContainText('6240', { useInnerText: true })
  await shot('filtered')
  await filter.press('Escape')
  await check(panel).toContainText('4512', { useInnerText: true })
  await filter.fill('missing')
  await check(panel).toContainText('没有匹配', { useInnerText: true })
  await filter.press('Escape')
  await p.evaluate(() => {
    window.cancel = false
    window.failed = true
  })
  await btn('选择文件').click()
  await check(panel).toContainText('文件不可访问')
  await check(panel).toContainText('4512')
  await p.evaluate(() => {
    window.failed = false
  })
  await btn('选择文件').click()
  await check(panel).toContainText('Windows 未报告')
  await check(panel).not.toContainText('4512')
  await p.evaluate(() => {
    window.empty = true
  })
  await btn('选择文件夹').press('Enter')
  await check(panel).toContainText('没有可检查的文件')
  await check(panel).not.toContainText('Windows 未报告')
  await shot('empty')
  await p.evaluate(() => {
    window.empty = false
    window.pending = true
  })
  await btn('选择文件夹').click()
  await check(btn('选择文件')).toBeDisabled()
  await btn('返回').click()
  await p.evaluate(() => window.finishOwner())
  await enter('launcher')
  await check(p.locator('body')).not.toContainText('迟到的失败')
  await input.fill('studio')
  await check(p.getByRole('option')).toHaveCount(3)
  await input.press('ArrowDown')
  await btn('刷新应用列表').click()
  await check(input).toBeFocused()
  await input.press('Enter')
  assert.deepEqual(await p.evaluate(() => window.opens), ['b1'])
  await input.press('Escape')
  await check(input).toHaveValue('')
  await input.fill('fail')
  await check(panel).toContainText('查找失败')
  await input.fill('unknown')
  await check(panel).toContainText('没有匹配')
  await check(p.locator('body')).not.toContainText('索引暂不可用')
  await p.locator('.launcher-settings summary').click()
  await btn('添加软件目录').click()
  await btn('添加文件目录').click()
  await check(p.locator('.launcher-folder')).toHaveCount(2)
  await shot('folders')
  await p.evaluate(() => {
    window.cancel = true
  })
  await btn('添加软件目录').click()
  await check(p.locator('.launcher-folder')).toHaveCount(2)
  await check(btn('添加软件目录')).toBeFocused()
  await check(panel).toContainText('软件目录未变更')
  await p.locator('.launcher-folder button').first().click()
  await check(p.locator('.launcher-folder')).toHaveCount(1)
  await check(btn('添加软件目录')).toBeFocused()
  await p.locator('.launcher-settings summary').press('Escape')
  await check(input).toBeFocused()
  assert.equal(await p.evaluate(() => !!window.dismissed), false)
  await input.evaluate((el) => {
    el.dispatchEvent(new CompositionEvent('compositionstart'))
    el.value = '手册'
    el.dispatchEvent(new InputEvent('input', { isComposing: true }))
    el.dispatchEvent(new CompositionEvent('compositionend'))
  })
  await check(p.getByRole('option')).toHaveCount(1)
  await check(p.locator('.launcher-status')).toHaveCount(1)
  await p.evaluate(() => {
    document.hasFocus = () => false
  })
  await input.press('Enter')
  assert.deepEqual(await p.evaluate(() => window.opens), ['b1'])
  await p.evaluate(() => {
    delete document.hasFocus
  })
  await input.press('Enter')
  assert.deepEqual(await p.evaluate(() => window.opens), ['b1', 'f'])
  await p.evaluate(() => {
    document.querySelector('.tools-surface').hidden = true
    window.polls = 0
  })
  await p.waitForTimeout(3200)
  assert.equal(await p.evaluate(() => window.polls), 0)
  await p.evaluate(() => {
    document.querySelector('.tools-surface').hidden = false
  })
  await p.waitForFunction(() => window.polls > 0, null, { timeout: 4000 })
  await input.fill('studio')
  await check(p.getByRole('option')).toHaveCount(3)
  await p.getByRole('option').first().click()
  assert.deepEqual(await p.evaluate(() => window.opens), ['b1', 'f', 'a'])
  await input.focus()
  await input.press('Escape')
  await input.press('Escape')
  assert.equal(await p.evaluate(() => window.dismissed), true)
  assert.deepEqual(errors, [])
  console.log('launcher + owners journeys passed')
} finally {
  await browser.close()
}
