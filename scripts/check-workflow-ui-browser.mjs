import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { buildWorkflow } from './build-workflow.mjs'

const { chromium } = createRequire(import.meta.url)('@playwright/test')
const dir = await mkdtemp(join(import.meta.dirname, '../components/workflow/.test-'))
let browser
try {
  await buildWorkflow(dir)
  assert.deepEqual((await readdir(dir)).sort(), [
    'THIRD-PARTY-NOTICES.txt',
    'index.html',
    'workflow.css',
    'workflow.js',
  ])
  const notices = await readFile(join(dir, 'THIRD-PARTY-NOTICES.txt'), 'utf8')
  for (const name of ['@xyflow/react', 'lucide-react', 'react-dom', 'd3-zoom'])
    assert.ok(notices.includes(name))
  browser = await chromium.launch({ headless: true, executablePath: process.env.WORKFLOW_CHROMIUM })
  const page = await browser.newPage({ viewport: { width: 1280, height: 790 }, offline: true })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) errors.push(r.url())
  })
  await page.goto(pathToFileURL(join(dir, 'index.html')).href)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const node = (type) => page.locator(`.react-flow__node-${type}`).first()
  const shot = async (name) => {
    if (process.env.WORKFLOW_SHOTS)
      await page.screenshot({ path: join(process.env.WORKFLOW_SHOTS, `${name}.png`) })
  }
  const scale = () => page.locator('nav span').textContent()
  const run = async (label) => {
    await click('试跑')
    await page.locator('.steps').getByText(label, { exact: true }).waitFor()
    assert.equal(await page.locator('.steps button').count(), 4)
  }
  await node('manual').waitFor()
  assert.equal((await page.locator('.editor-caption').boundingBox()).height, 40)
  await shot('wide')
  await page.setViewportSize({ width: 900, height: 560 })
  await click('适应画布')
  await page.waitForFunction(
    () => parseInt(document.querySelector('nav span').textContent, 10) >= 90,
  )
  await shot('narrow')
  await run('加入发布清单')
  await page.getByText('条件分支 · 是', { exact: true }).waitFor()
  assert.ok(
    await page.locator('.final').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
  )
  await shot('narrow-run')
  await page.locator('.steps button').nth(2).click()
  assert.equal(await page.getByLabel('节点名称').inputValue(), '条件分支')
  await page.getByLabel('节点名称').fill('是否发布')
  await run('加入发布清单')
  await page.getByText('是否发布 · 是', { exact: true }).waitFor()
  await page.getByLabel('起始文本').fill('整理草稿')
  assert.equal(await page.locator('.steps button').count(), 0)
  await run('留作草稿')
  await page.getByText('是否发布 · 否', { exact: true }).waitFor()
  await page.getByLabel('起始文本').fill('发布新品海报')
  await page.getByRole('tab', { name: '运行结果' }).press('ArrowRight')
  const search = page.getByRole('searchbox')
  await search.fill('找不到')
  await page.getByText(/没有匹配/).waitFor()
  await search.fill('是否')
  await shot('search')
  await search.press('Enter')
  await page.getByLabel('节点名称').fill('条件分支')
  await page.evaluate(() =>
    document.documentElement.style.setProperty('--workbench-type-offset', '4px'),
  )
  await shot('large-condition')
  await node('transform').click()
  await shot('large-transform')
  assert.ok(
    await page
      .locator('.choices')
      .evaluate(
        (group) =>
          group.getBoundingClientRect().bottom <=
          group.closest('aside').getBoundingClientRect().bottom,
      ),
    '大字号下所有选项应落在面板内',
  )
  await run('加入发布清单')
  await shot('large-run')
  await page.setViewportSize({ width: 1280, height: 790 })
  await page.waitForFunction(() => document.querySelector('aside').clientWidth < 400)
  await page.waitForFunction(
    () => document.querySelector('.react-flow__node-manual').getBoundingClientRect().top > 300,
  )
  await shot('large-wide')
  await page.setViewportSize({ width: 900, height: 560 })
  await page.evaluate(() =>
    document.documentElement.style.removeProperty('--workbench-type-offset'),
  )
  await click('收起面板')
  await page.keyboard.press('Control+f')
  await search.waitFor()
  await search.fill('手动')
  await search.press('Enter')
  await click('新建')
  await page.keyboard.press('Escape')
  assert.equal(await node('manual').count(), 1)
  await page.setViewportSize({ width: 1280, height: 790 })
  await click('适应画布')
  await node('manual').click()
  const pane = page.locator('.react-flow__pane')
  const corner = await pane.boundingBox()
  const start = await node('manual').boundingBox()
  await page.mouse.move(corner.x + 60, corner.y + 80)
  await page.mouse.down()
  await page.mouse.move(corner.x + 110, corner.y + 90, { steps: 6 })
  await page.mouse.up()
  assert.ok((await node('manual').boundingBox()).x > start.x + 25)
  await click('放大')
  await page.waitForFunction(
    (width) =>
      document.querySelector('.react-flow__node-manual').getBoundingClientRect().width > width + 5,
    start.width,
  )
  const zoomBeforeRun = await scale()
  await run('加入发布清单')
  assert.equal(await scale(), zoomBeforeRun)
  await shot('manual-zoom')
  await click('适应画布')
  await page.waitForFunction(
    () => parseInt(document.querySelector('nav span').textContent, 10) <= 115,
  )
  await shot('wide-run')
  await page.locator('.steps button').nth(1).click()
  await page.getByText('本次输入', { exact: true }).waitFor()
  assert.equal(await page.locator('.step-data dd').last().textContent(), '待办 · 发布新品海报')
  await shot('wide-data')
  await page.getByRole('tab', { name: '运行结果' }).click()
  const multiline = `多行摘要\n${'x'.repeat(600)}`
  await page.getByLabel('起始文本').fill(multiline)
  await run('留作草稿')
  assert.equal(await page.locator('.final').textContent(), `待办 · ${multiline}`)
  assert.ok(await page.locator('aside').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await node('manual').click()
  await page.getByLabel('起始文本').fill('整理图片')
  await run('留作草稿')
  await page.reload()
  await run('留作草稿')
  await click('新建')
  await click('确认替换')
  await shot('empty')
  await page.setViewportSize({ width: 900, height: 560 })
  await shot('narrow-empty')
  await page.setViewportSize({ width: 1280, height: 790 })
  await page.keyboard.press('Control+z')
  await node('manual').waitFor()
  assert.equal(await page.getByLabel('起始文本').inputValue(), '整理图片')
  await page.keyboard.press('Control+Shift+z')
  await button('添加起点').waitFor()
  await click('添加起点')
  await click('试跑')
  await page.getByRole('alert').waitFor()
  assert.match(await page.getByRole('alert').textContent(), /手动触发/)
  await shot('error')
  const input = page.getByLabel('起始文本')
  await input.fill('Hi')
  await input.fill('Hello')
  await input.press('End')
  await input.press('Delete')
  assert.equal(await node('manual').count(), 1)
  await click('撤销')
  assert.equal(await input.inputValue(), '')
  await click('重做')
  assert.equal(await input.inputValue(), 'Hello')
  await input.press('End')
  await input.press('x')
  await input.press('Control+z')
  assert.equal(await input.inputValue(), 'Hello')
  assert.equal(await node('manual').count(), 1)
  await click('添加输出')
  const from = page.locator('.react-flow__handle.source').first()
  const to = page.locator('.react-flow__handle.target').first()
  await from.dragTo(to)
  await click('试跑')
  await page.locator('.steps').getByText('Hello', { exact: true }).first().waitFor()
  assert.equal(await page.locator('.steps button').count(), 2)
  const edge = page.locator('.react-flow__edge-interaction')
  await edge.click()
  await click('删除连线')
  await click('撤销')
  await edge.waitFor()
  await click('重做')
  await edge.waitFor({ state: 'detached' })
  await from.waitFor()
  await to.waitFor()
  await from.press('Enter')
  await to.press('Space')
  await edge.waitFor()
  await click('撤销')
  await edge.waitFor({ state: 'detached' })
  await from.click()
  await to.click()
  await edge.waitFor()
  const output = node('output')
  const box = await output.boundingBox()
  await page.mouse.move(box.x + 40, box.y + 30)
  await page.mouse.down()
  await page.mouse.move(box.x + 65, box.y + 105, { steps: 8 })
  await page.mouse.up()
  assert.ok((await output.boundingBox()).y > box.y + 40)
  await click('撤销')
  await output.waitFor()
  assert.ok(Math.abs((await output.boundingBox()).y - box.y) < 2)
  await click('重做')
  await page.reload()
  await output.waitFor()
  await page.waitForFunction(
    () =>
      document.querySelector('.react-flow__node-output').getBoundingClientRect().y >
      document.querySelector('.react-flow__node-manual').getBoundingClientRect().y + 40,
  )
  await output.click()
  const savedY = () =>
    page.evaluate(
      () =>
        JSON.parse(localStorage.getItem('fitbay.workflow.v1')).nodes.find(
          (n) => n.type === 'output',
        ).position.y,
    )
  const oldY = await savedY()
  await output.dispatchEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true })
  await page.waitForFunction(
    (y) =>
      JSON.parse(localStorage.getItem('fitbay.workflow.v1')).nodes.find((n) => n.type === 'output')
        .position.y > y,
    oldY,
  )
  await output.press('Delete')
  await edge.waitFor({ state: 'detached' })
  await page.keyboard.press('Control+z')
  await edge.waitFor()
  await output.click()
  await click('删除节点')
  await edge.waitFor({ state: 'detached' })
  await click('放大')
  await click('适应画布')
  await click('示例')
  await click('确认替换')
  await page.setViewportSize({ width: 960, height: 600 })
  await click('适应画布')
  await run('加入发布清单')
  const checkChoices = async (type, groupName, fieldName, choices) => {
    await node(type).click()
    const group = page.getByRole('group', { name: groupName })
    assert.equal(await group.getByRole('radio').count(), choices.length)
    for (const [name, hasText] of choices) {
      const radio = group.getByRole('radio', { name, exact: true })
      await radio.check()
      assert.equal(await group.getByRole('radio', { checked: true }).count(), 1)
      assert.equal(await page.getByLabel(fieldName).isVisible(), hasText)
      assert.ok((await node(type).textContent()).includes(name))
      assert.ok(
        await radio.evaluate((el) => {
          const label = el.labels[0]
          const panel = label.closest('aside')
          return label.scrollWidth <= label.clientWidth && panel.scrollWidth <= panel.clientWidth
        }),
        name,
      )
    }
  }
  await checkChoices('transform', '处理方式', '附加文本', [
    ['添加前缀', true],
    ['添加后缀', true],
    ['转为大写', false],
    ['转为小写', false],
    ['去除首尾空格', false],
  ])
  await checkChoices('condition', '判断方式', '比较文本', [
    ['包含', true],
    ['不为空', false],
    ['等于', true],
  ])
  await run('留作草稿')
  await page.reload()
  await node('condition').click()
  assert.ok(await page.getByRole('radio', { name: '等于' }).isChecked())
  await page.evaluate(() => localStorage.setItem('fitbay.workflow.v1', '{'))
  await page.reload()
  await button('覆盖保存').waitFor()
  await page.getByLabel('起始文本').fill('临时文本')
  assert.equal(await page.evaluate(() => localStorage.getItem('fitbay.workflow.v1')), '{')
  await click('覆盖保存')
  await shot('confirm')
  await page.keyboard.press('Control+z')
  assert.equal(await page.getByLabel('起始文本').inputValue(), '临时文本')
  await click('取消')
  assert.equal(await page.evaluate(() => localStorage.getItem('fitbay.workflow.v1')), '{')
  await click('覆盖保存')
  await click('确认替换')
  await page.reload()
  assert.equal(await page.getByLabel('起始文本').inputValue(), '临时文本')
  assert.deepEqual(errors, [])
  console.log('离线画布交互通过')
} finally {
  await browser?.close()
  await rm(dir, { recursive: true, force: true })
}
