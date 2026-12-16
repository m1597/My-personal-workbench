// Isolated UI exercise. No Electron process or operating-system clipboard.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'
import { toolDefaults } from '../components/toolkit/bindings.mjs'

const catalog = JSON.parse(await readFile('components/toolkit/catalog.json', 'utf8'))
const browser = await chromium.launch({
  executablePath: process.env.FITBAY_HEADLESS_CHROMIUM || process.env.FITBAY_CHROMIUM,
  headless: true,
  args: ['--mute-audio', '--disable-background-networking', '--disable-sync', '--disable-gpu'],
})
try {
  const page = await browser.newPage({
    viewport: { width: 570, height: 720 },
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(2200)
  const failures = []
  page.on('pageerror', (err) => failures.push(err.message))
  await page.route('**/*', (route) => {
    const { origin, pathname } = new URL(route.request().url())
    if (
      origin !== 'https://clipboard.invalid' ||
      (!/^\/components\/toolkit\/[\w.-]+\.(?:m?js|css|html)$/.test(pathname) &&
        pathname !== '/src/renderer/src/styles/tokens.css')
    ) {
      failures.push(`unexpected resource ${pathname}`)
      return route.abort()
    }
    return route.fulfill({ path: pathname.slice(1) })
  })
  await page.addInitScript(
    (settings) => {
      window.reads = 0
      window.calls = []
      window.released = []
      window.toolkit = {
        state: async () => ({ kind: 'home', settings }),
        clipboardSnapshot: async () => {
          window.reads++
          if (window.readError) throw Error(window.readError)
          if (window.delayRead)
            return new Promise((resolve) => {
              window.finishRead = resolve
            })
          return window.sample
        },
        clipboardAction: async (value) => {
          if (value.kind === 'release') {
            window.released.push(value.snapshotId)
            return
          }
          window.calls.push(value)
          if (window.delayAction)
            return new Promise((resolve, reject) => {
              window.finishAction = resolve
              window.failAction = reject
            })
          if (window.actionError) throw Error(window.actionError)
          return window.message
        },
      }
    },
    { ...toolDefaults(), catalog, notice: '' },
  )
  await page.goto('https://clipboard.invalid/components/toolkit/index.html')
  const click = async (node) => {
    await expect(node).toBeEnabled({ timeout: 1800 })
    await node.evaluate((el) => el.click())
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const press = (name) => click(button(name))
  const enter = () => click(page.locator('button[data-tool=clipboard]'))
  const read = async (value) => {
    await page.evaluate((sample) => {
      window.sample = sample
    }, value)
    await press('读取剪贴板')
  }
  const panel = page.locator('.tool-page')
  const preview = panel.locator('pre')
  const sample = {
    id: 'rich',
    text: `选中的文字\n${'湖畔 '.repeat(1000)}尾段`,
    html:
      '<h2>首页</h2><p>导出 <strong>预览</strong> <a href="https://example.invalid/a">详情</a></p>' +
      '<script>window.ran = true</script><img src="https://external.invalid/dot"><iframe src="https://external.invalid/page"></iframe>',
    image: true,
  }
  async function leavePendingAction() {
    await page.evaluate(() => {
      window.delayAction = true
    })
    await press('存为提示词')
    assert.deepEqual(await lastCall(), { kind: 'prompt', snapshotId: sample.id })
    assert.equal(
      await panel.getByText('正在保存…').count(),
      1,
      '打开保存对话框后在操作位置显示进度',
    )
    await expect.poll(() => page.evaluate(() => typeof window.finishAction)).toBe('function')
    await press('返回')
    await page.evaluate(() => {
      window.delayAction = false
      window.finishAction('旧结果')
    })
    assert.equal(await page.getByText('旧结果').count(), 0, '离开工具后不显示上次操作反馈')
  }
  const lastCall = () => page.evaluate(() => window.calls.at(-1))
  async function shot(state, width) {
    await page.setViewportSize({ width, height: 720 })
    const overflow = await page.evaluate(() => {
      const root = document.querySelector('.toolkit-panel')?.shadowRoot || document
      const parts = root.querySelectorAll(
        'body, main, .tools-surface, .tool-page, .tool-results, pre, button',
      )
      return [...parts]
        .filter((e) => e.scrollWidth > e.clientWidth + 1)
        .map((e) => e.className || e.nodeName)
    })
    assert.deepEqual(overflow, [], `${state} @ ${width} ${overflow.join(', ')}`)
    if (process.env.FITBAY_TOOL_SHOTS)
      await page.screenshot({
        path: path.join(process.env.FITBAY_TOOL_SHOTS, `clipboard-${state}-${width}.png`),
        fullPage: true,
        animations: 'disabled',
      })
  }
  await enter()
  assert.equal(await page.evaluate(() => window.reads), 0, '进入工具不读取剪贴板')
  await read(sample)
  assert.match(await preview.textContent(), /^选中的文字/)
  await leavePendingAction()
  await enter()
  await read(sample)
  await expect(panel.getByText('复制和保存使用全文')).toBeVisible()
  assert.ok((await preview.textContent()).length < sample.text.length)
  await shot('long', 320)
  const previousBox = await button('上一段').boundingBox()
  const nextBox = await button('下一段').boundingBox()
  assert.equal(previousBox.y, nextBox.y, '窄窗翻页按钮不能拆开')
  await press('下一段')
  await expect(preview).toContainText('尾段')
  await expect(button('下一段')).toBeDisabled()
  await press('上一段')
  await expect(preview).toContainText('选中的文字')
  await expect(button('上一段')).toBeDisabled()
  await page.evaluate(() => {
    window.message = '已复制纯文本'
  })
  await press('复制纯文本')
  assert.deepEqual(await lastCall(), { kind: 'plain', snapshotId: sample.id })
  await expect(page.getByText('已复制纯文本', { exact: true })).toBeVisible()
  await press('Markdown')
  await expect(button('Markdown')).toHaveAttribute('aria-pressed', 'true')
  assert.equal(
    await preview.textContent(),
    '## 首页\n\n导出 **预览** [详情](https://example.invalid/a)',
  )
  assert.equal(await panel.locator('a,iframe,img,script').count(), 0)
  assert.equal(await page.evaluate(() => window.ran), undefined)
  await shot('markdown', 270)
  await shot('standard', 570)
  const titleBox = await panel.locator('h2').boundingBox()
  const readBox = await button('读取剪贴板').boundingBox()
  assert.ok(Math.abs(titleBox.y - readBox.y) < 10, '常规窗口将读取操作放到标题右侧')
  await page.evaluate(() => {
    window.message = '已复制 Markdown'
  })
  await press('复制 Markdown')
  const markdown = await preview.textContent()
  assert.deepEqual(await lastCall(), { kind: 'copy-markdown', snapshotId: sample.id, markdown })
  await page.evaluate(() => {
    window.message = '已取消'
  })
  await press('保存 Markdown')
  assert.deepEqual(await lastCall(), { kind: 'markdown', snapshotId: sample.id, markdown })
  await expect(page.getByText('已取消', { exact: true })).toBeVisible()
  await expect(preview).toHaveText(markdown)
  await press('纯文本')
  await expect(preview).toContainText('选中的文字')
  await press('清除预览')
  assert.equal(
    await page.evaluate(() => window.released?.at(-1)),
    sample.id,
    '应同时释放主进程中的原始快照',
  )
  assert.equal(await preview.count(), 0)
  assert.equal(await button('保存 PNG').count(), 0)
  await read({ id: 'img', text: '', image: true })
  await shot('image', 320)
  await expect(button('复制纯文本')).toHaveCount(0)
  await page.evaluate(() => {
    window.message = '已保存 预览.png'
  })
  await press('保存 PNG')
  assert.deepEqual(await lastCall(), { kind: 'png', snapshotId: 'img' })
  await expect(page.getByText('已保存 预览.png', { exact: true })).toBeVisible()
  await page.evaluate(() => {
    window.message = `已保存 ${'A'.repeat(140)}.png`
  })
  await press('保存 PNG')
  await shot('file', 320)
  await read({ id: 'empty', text: '', image: false })
  await expect(panel).toContainText('剪贴板没有文字或图片')
  await expect(button('保存 PNG')).toHaveCount(0)

  // Exercise the same clipboard-to-preview-to-export path for pasted rich documents.
  async function checkConversion(id, html, text, expected) {
    await read({ id, text, html })
    await press('Markdown')
    assert.equal(await preview.textContent(), expected, `${id} 预览不能丢失结构或内容`)
    await press('复制 Markdown')
    assert.deepEqual(await lastCall(), {
      kind: 'copy-markdown',
      snapshotId: id,
      markdown: expected,
    })
  }
  await checkConversion(
    '表格',
    '<table><tr><td>A</td><td>B</td></tr><tr><td>1</td><td>2</td></tr></table>',
    'A\tB\n1\t2',
    '| A | B |\n| --- | --- |\n| 1 | 2 |',
  )
  await checkConversion(
    '表头和空列',
    '<table><thead><tr><th>姓名</th><th>备注</th><th>分组</th></tr></thead>' +
      '<tbody><tr><td><strong>红</strong></td><td></td><td>A|B<br>C</td></tr></tbody></table>',
    '姓名\t备注\t分组\n红\t\tA|B C',
    '| 姓名 | 备注 | 分组 |\n| --- | --- | --- |\n| **红** |  | A\\|B<br>C |',
  )
  await checkConversion(
    '带标题的表格',
    '<b>统计</b><table><tr><th>资料</th></tr><tr><td>' +
      '<a href="https://example.invalid/value">来源</a><img src="https://external.invalid/dot">' +
      '</td></tr></table><p>尾注</p>',
    '统计\n资料\n来源\n尾注',
    '**统计**\n\n| 资料 |\n| --- |\n| [来源](https://example.invalid/value) |\n\n尾注',
  )
  assert.equal(await panel.locator('a,iframe,img,script').count(), 0)
  const plainTable = '完整原文\n合并\t单元格\n保留末尾'
  for (const [id, rows] of [
    ['合并列', '<tr><td colspan="2">合并</td></tr>'],
    ['合并行', '<tr><td rowspan="2">合并</td></tr>'],
    ['不规则表格', '<tr><td>a</td><td>b</td></tr><tr><td>c</td></tr>'],
    ['嵌套表格', '<tr><td><table><tr><td>嵌套</td></tr></table></td></tr>'],
    ['超长单元格', `<tr><td>${'项目'.repeat(270_000)}</td></tr>`],
    ['超长表格', '<tr><td>项目</td></tr>'.repeat(10_000)],
  ]) {
    await checkConversion(id, `<p>引言</p><table>${rows}</table>`, plainTable, plainTable)
    await expect(panel).toContainText('已保留纯文本')
  }
  const code = 'if (x < y) {\n  log("```")\n}'
  await checkConversion(
    '代码块',
    '<pre><code class="language-js"><span>if (x &lt; y) {</span><br>  log("```")\n}\n</code><script>ignored</script></pre>',
    code,
    `\`\`\`\`js\n${code}\n\`\`\`\``,
  )
  await checkConversion(
    '有序列表',
    '<ol start="3"><li><p>添加 <strong>配置</strong></p></li><li>输入 <code>npm run</code></li><li value="9">完成</li></ol>',
    '添加配置\n输入 npm run\n完成',
    '3. 添加 **配置**\n4. 输入 `npm run`\n9. 完成',
  )
  // Large pasted fences should not produce many extra megabytes of delimiters.
  await read({ id: 'long-code', text: '代码原文', html: `<pre>${'`'.repeat(530_000)}</pre>` })
  await press('Markdown')
  assert.equal(await preview.textContent(), '代码原文', '超长代码块应保留原始文本')
  await expect(panel).toContainText('已保留纯文本')
  // The host clips rich HTML at 4,000,000 chars. Incomplete markup must not lose the tail.
  await page.evaluate(() => {
    window.sample = {
      id: 'clipped',
      text: '完整的文字及结尾',
      html: '<b>前半段</b>'.padEnd(4_000_000, ' '),
    }
  })
  await press('读取剪贴板')
  await press('Markdown')
  assert.equal(await preview.textContent(), '完整的文字及结尾', '富文本截断时回退至完整纯文本')
  await expect(panel).toContainText('已保留纯文本')
  await page.evaluate(() => {
    window.sample = { id: 'huge', text: 'x'.repeat(8_000_001) }
  })
  await press('读取剪贴板')
  await press('Markdown')
  await expect(panel).toContainText('超过 800 万')
  assert.equal(
    (await panel.textContent()).includes('复制和保存使用全文'),
    false,
    '超过 Markdown 限制时不能同时提示可以保存',
  )
  await page.evaluate(() =>
    document.documentElement.style.setProperty('--workbench-type-offset', '2px'),
  )
  await shot('large', 285)
  await page.evaluate(() =>
    document.documentElement.style.removeProperty('--workbench-type-offset'),
  )
  await expect(button('保存 Markdown')).toHaveCount(0)
  await expect(button('复制 Markdown')).toHaveCount(0)
  await press('纯文本')
  await expect(button('复制纯文本')).toBeEnabled()
  await page.evaluate(() => {
    window.readError = '剪贴板内容过大'
  })
  await press('读取剪贴板')
  await expect(page.getByText('剪贴板内容过大', { exact: true })).toBeVisible()
  await expect(preview).toHaveCount(0)
  await expect(button('保存 Markdown')).toHaveCount(0)
  await page.evaluate(() => {
    window.readError = undefined
  })
  const longText = `${'📘'.repeat(2001)}结尾`
  await read({ id: 'book', text: longText })
  await press('Markdown')
  const part = await preview.textContent()
  assert.equal(part, '📘'.repeat(2000), '不截断代理对')
  await press('下一段')
  assert.equal(await preview.textContent(), '📘结尾')
  await press('复制 Markdown')
  assert.deepEqual(await lastCall(), {
    kind: 'copy-markdown',
    snapshotId: 'book',
    markdown: longText,
  })
  await page.evaluate(() => {
    window.actionError = '文件已存在，请选择其他名称'
  })
  await press('保存 Markdown')
  await expect(page.getByText('文件已存在，请选择其他名称')).toBeVisible()
  await expect(preview).toContainText('结尾')
  await page.evaluate(() => {
    window.actionError = '请重新读取剪贴板'
  })
  await press('保存 Markdown')
  await expect(page.getByText('请重新读取剪贴板')).toBeVisible()
  await expect(preview).toHaveCount(0)
  await expect(button('复制 Markdown')).toHaveCount(0)
  await page.evaluate(() => {
    window.actionError = undefined
    window.delayAction = true
  })
  await read(sample)
  await press('复制纯文本')
  await read({ id: 'new', text: '新的文字' })
  await page.evaluate(() => {
    window.delayAction = false
    window.failAction(new Error('旧请求失败'))
  })
  await expect(preview).toHaveText('新的文字')
  assert.equal(await page.getByText('旧请求失败').count(), 0)
  await page.evaluate(() => {
    window.delayRead = true
  })
  await press('读取剪贴板')
  await expect(preview).toHaveCount(0)
  await expect(button('读取剪贴板')).toBeDisabled()
  await press('返回')
  await page.evaluate(() => {
    window.delayRead = false
    window.finishRead({ id: 'old', text: '迟到的内容' })
  })
  await enter()
  await expect(preview).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.released?.at(-1))).toBe('old')
  await shot('initial', 320)
  // Move the same, live tool into an isolated panel with the workbench's shadow-root CSS.
  await page.evaluate(() => {
    const host = document.createElement('section')
    host.className = 'toolkit-panel'
    const shadow = host.attachShadow({ mode: 'open' })
    const style = document.createElement('style')
    style.textContent = [...document.styleSheets]
      .filter((sheet) => sheet.href?.includes('/components/toolkit/'))
      .flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText))
      .join('\n')
    document.body.append(host)
    shadow.append(style, document.getElementById('app'))
  })
  await read(sample)
  await shot('dock', 320)
  await expect(button('下一段')).toBeEnabled()
  await press('Markdown')
  await expect(preview).toHaveText(markdown)
  await press('清除预览')
  await expect(preview).toHaveCount(0)
  assert.deepEqual(failures, [])
  console.log(
    'PASS clipboard view, Unicode pages, Markdown tables/code/lists, fallback, stale snapshots and narrow layout',
  )
} finally {
  await browser.close()
}
