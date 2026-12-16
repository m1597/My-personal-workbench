// Exercise the real standalone renderer and file bridge with a private, silent profile.
import assert from 'node:assert/strict'
import { _electron, expect } from '@playwright/test'
import { mkdir, mkdtemp, writeFile, readFile, rm, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

await mkdir('tmp', { recursive: true })
const temp = await mkdtemp(path.resolve('tmp/kit-workflows-'))
const output = path.join(temp, '导出')
await mkdir(output)
const args = [
  '--mute-audio',
  '--disable-background-networking',
  '--fitbay-hosted',
  '--workbench-profile=' + temp,
  '--user-data-dir=' + temp,
]
const executablePath = process.env.FITBAY_TOOLKIT_TEST_EXE
const app = await _electron.launch({
  ...(executablePath ? { executablePath } : {}),
  args: executablePath ? args : ['components/toolkit', ...args],
  env: {
    ...process.env,
    WORKBENCH_TEST_BACKGROUND: '1',
    WORKBENCH_TEST_HIDE_HOME: '1',
    WORKBENCH_TEST_HIDDEN_SURFACES: '1',
  },
})
try {
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(5500)
  const samples = await app.evaluate(({ BrowserWindow, dialog, nativeImage }, dest) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win.isVisible()) throw Error('必须使用隐藏窗口')
    win.setContentSize(570, 700)
    dialog.showOpenDialog = async (_, opts) => {
      const filePaths = opts.properties.includes('openDirectory')
        ? [dest]
        : globalThis.fixtureSelection
      return { canceled: !filePaths?.length, filePaths: filePaths || [] }
    }
    return [
      [450, 87, 124],
      [400, 400, 182],
    ].map(([width, height, fill]) => {
      const data = Buffer.alloc(width * height * 4, fill)
      for (let i = 3; i < data.length; i += 4) data[i] = 255
      return nativeImage.createFromBitmap(data, { width, height }).toPNG().toString('base64')
    })
  }, output)
  const inputs = ['宽图.png', '方形.png']
  for (const [i, name] of inputs.entries())
    await writeFile(path.join(temp, name), Buffer.from(samples[i], 'base64'))
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = async (locator) => {
    await expect(locator).toBeEnabled()
    await locator.evaluate((el) => el.click())
  }
  const press = (name) => click(button(name))
  const open = async (id) => {
    await click(page.locator('button[data-tool="' + id + '"]').first())
    await page.locator('.tool-page h2').waitFor()
  }
  const back = async () => {
    await press('返回')
    await page.locator('button[data-tool=resize]').waitFor({ state: 'attached' })
  }
  const choose = async (names) => {
    await app.evaluate(
      (_, paths) => {
        globalThis.fixtureSelection = paths
      },
      names.map((n) => path.join(temp, n)),
    )
    await press('选择文件')
    await button('重新选择文件').waitFor()
  }
  const dimensions = async (name) => {
    const bytes = await readFile(path.join(output, name))
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
  }
  async function verifyFit(name) {
    for (const width of [320, 570, 980]) {
      await app.evaluate(
        ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 700),
        width,
      )
      await page.waitForFunction((width) => innerWidth === width, width)
      await page.evaluate(() => document.fonts.ready)
      const overflow = await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            '.tool-page,.tools-surface,.tool-row:not([hidden]),.kit-filters,.home-title,#app,body,html',
          ),
        ]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.className || el.tagName),
      )
      assert.deepEqual(overflow, [], name + ' @ ' + width + ' ' + overflow.join(', '))
      if (process.env.FITBAY_TOOL_SHOTS)
        await page.screenshot({
          path: path.join(process.env.FITBAY_TOOL_SHOTS, name + '-' + width + '.png'),
          fullPage: true,
        })
    }
  }
  const query = page.getByRole('searchbox', { name: '搜索工具' })
  const available = page.locator('.tool-row:visible')
  await expect(query).toBeVisible()
  await expect(available).toHaveCount(19)
  await verifyFit('tools')
  await press('图片')
  await expect(page.locator('button[data-tool=resize]')).toBeVisible()
  await expect(page.locator('button[data-tool=diff]')).toBeHidden()
  await query.fill('压缩')
  await expect(available).toHaveCount(1)
  await query.evaluate((el) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  )
  await expect(page.locator('.tool-page h2')).toHaveText('图片压缩')
  await back()
  await expect(query).toHaveValue('压缩')
  await expect(button('图片')).toHaveAttribute('aria-pressed', 'true')
  await query.fill('不存在的工具')
  await expect(available).toHaveCount(0)
  await expect(page.getByText('没有匹配的工具')).toBeVisible()
  await press('重置筛选')
  await expect(available).toHaveCount(19)
  await query.fill('quicklook')
  await expect(available).toHaveCount(1)
  await expect(available).toContainText('快速预览')
  await query.evaluate((el) =>
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    ),
  )
  await expect(query).toHaveValue('')
  await query.fill('图片 拼接')
  await expect(available).toHaveCount(1)
  await expect(available).toContainText('多图拼接')
  await query.fill('')
  await press('文件')
  await verifyFit('files')
  await press('全部')
  await open('resize')
  await choose(inputs)
  await press('生成尺寸副本')
  await expect.poll(async () => (await readdir(output)).length).toBe(2)
  assert.deepEqual(await dimensions(inputs[0]), [800, 155], '默认等比缩放长条图片')
  assert.deepEqual(await dimensions(inputs[1]), [600, 600], '每张图片独立保持比例')
  await verifyFit('resize')
  await back()
  await open('compare')
  await expect(button('选择文件')).toBeVisible()
  await choose(inputs)
  await verifyFit('compare')
  await expect(page.locator('.compare-view img')).toHaveCount(2)
  await expect(button('滑动对比')).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('slider').fill('35')
  assert.match(
    await page
      .locator('.compare-view img')
      .first()
      .evaluate((el) => getComputedStyle(el).clipPath),
    /65%/,
    '分隔线右侧不能透出第一张底图',
  )
  assert.match(
    await page
      .locator('.compare-view img')
      .last()
      .evaluate((el) => getComputedStyle(el).clipPath),
    /35%|65%/,
  )
  await press('半透明叠加')
  await expect(page.locator('.compare-view img').first()).toHaveCSS('clip-path', 'none')
  await expect(page.locator('.compare-view img').last()).toHaveCSS('opacity', '0.35')
  await press('并排查看')
  await expect(page.getByRole('slider')).toHaveCount(0)
  await back()
  await open('album')
  await choose(inputs)
  await press('横向拼接')
  await page.getByLabel('间距（像素）').fill('10')
  await press('导出长图')
  await expect.poll(async () => (await readdir(output)).length).toBe(3)
  assert.deepEqual(await dimensions('长图.png'), [860, 400])
  await verifyFit('album')
  await back()
  await open('compress')
  await choose(inputs)
  await press('压缩并导出')
  await expect.poll(async () => (await readdir(output)).length).toBe(5)
  await expect(page.locator('.kit-progress')).toHaveText('已导出 2 / 2 个文件')
  for (const name of inputs) {
    const saved = name.replace('.png', ' (1).png')
    assert.deepEqual(
      await readFile(path.join(output, saved)),
      await readFile(path.join(temp, name)),
      '已达标 PNG 应保留原格式和所有像素，不改写原文件',
    )
  }
  await expect(page.getByText(/已达标，原样复制/)).toHaveCount(2)
  await verifyFit('compress')
  await press('统一 JPEG')
  await press('压缩并导出')
  await expect.poll(async () => (await readdir(output)).length).toBe(7)
  for (const name of ['宽图.jpg', '方形.jpg'])
    assert.ok((await stat(path.join(output, name))).size <= 250 * 1024)
  await back()
  await open('convert')
  await choose(inputs)
  await press('JPEG')
  await press('开始转换')
  await expect.poll(async () => (await readdir(output)).length).toBe(9)
  assert.equal((await readFile(path.join(output, '宽图 (1).jpg'))).readUInt16BE(0), 0xffd8)
  await verifyFit('convert')
  await back()
  await open('compress')
  await choose(['方形.png'])
  await page.getByLabel('每张最大 KB').fill('1')
  // Reproduce an idle encoder that stops servicing a background tab.
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      if (type === 'image/jpeg') return
      return original.call(this, done, type, quality)
    }
    window.restoreEncoder = () => {
      HTMLCanvasElement.prototype.toBlob = original
      delete window.restoreEncoder
    }
  })
  await press('压缩并导出')
  await expect(page.locator('.kit-progress')).toHaveText('已导出 1 / 1 个文件')
  await page.evaluate(() => window.restoreEncoder())
  const small = await readFile(path.join(output, '方形 (2).jpg'))
  assert.equal(small.readUInt16BE(0), 0xffd8)
  assert.ok(small.length <= 1024)
  await back()
  await open('album')
  await writeFile(path.join(temp, '伪图.png'), '缺少图片内容')
  await choose(['伪图.png', '方形.png'])
  await expect(page.getByText(/无法读取图片/).first()).toBeVisible()
  await expect(button('导出 PDF')).toBeDisabled({ timeout: 500 })
  await expect(button('导出长图')).toBeDisabled()
  await app.evaluate(
    (_, paths) => {
      globalThis.fixtureSelection = paths
    },
    inputs.map((name) => path.join(temp, name)),
  )
  await press('重新选择文件')
  await expect(button('导出 PDF')).toBeEnabled()
  await press('导出 PDF')
  const pdf = path.join(output, '图片合集.pdf')
  await expect
    .poll(async () => (await readdir(output)).includes('图片合集.pdf'), { timeout: 12000 })
    .toBe(true)
  const bytes = await readFile(pdf)
  const data = bytes.toString('latin1')
  assert.ok(data.startsWith('%PDF-'))
  assert.equal(data.match(/\/Type\s*\/Page\b/g)?.length, 2, 'PDF 每张图片单独一页')
  assert.ok((data.match(/\/Subtype\s*\/Image\b/g)?.length ?? 0) >= 2, '导出的页面包含两幅图片')
  await back()
  await open('rename')
  await expect(button('预览名称')).toBeDisabled()
  await writeFile(path.join(temp, '第一份.csv'), '表格')
  await writeFile(path.join(temp, '第二份.txt'), '内容')
  await choose(['第一份.csv', '第二份.txt'])
  const start = page.getByLabel('起始编号', { exact: true })
  const digits = page.getByLabel('编号位数', { exact: true })
  await expect(start).toHaveValue('1')
  await expect(digits).toHaveValue('3')
  await page.getByLabel('新名称前缀').fill('图册')
  await start.fill('0')
  await digits.fill('4')
  await press('预览名称')
  await expect(page.getByText('图册-0000.csv', { exact: true })).toBeVisible()
  await expect(button('确认重命名')).toBeEnabled()
  await start.fill('')
  await expect(button('确认重命名')).toBeDisabled()
  await expect(button('预览名称')).toBeDisabled()
  await expect(page.getByText('图册-0000.csv', { exact: true })).toHaveCount(0)
  await start.fill('17')
  await digits.fill('7')
  await expect(button('预览名称')).toBeDisabled()
  await digits.fill('2')
  await press('预览名称')
  await expect(button('确认重命名')).toBeEnabled()
  await verifyFit('rename')
  await press('确认重命名')
  await expect(page.getByText('已重命名 2 个文件')).toBeVisible()
  assert.equal(await readFile(path.join(temp, '图册-17.csv'), 'utf8'), '表格')
  assert.equal(await readFile(path.join(temp, '图册-18.txt'), 'utf8'), '内容')
  await back()
  await open('pairs')
  await writeFile(path.join(temp, '宽图.md'), '这是一张宽图')
  await choose(['宽图.png'])
  await expect(button('预览名称')).toBeDisabled()
  await app.evaluate(
    (_, paths) => {
      globalThis.fixtureSelection = paths
    },
    ['宽图.png', '宽图.md'].map((n) => path.join(temp, n)),
  )
  await press('重新选择文件')
  await expect(page.getByText('宽图.png 的提示词', { exact: false }).first()).toBeVisible()
  await start.fill('7')
  await digits.fill('2')
  await press('预览名称')
  await expect(button('确认重命名')).toBeEnabled()
  await expect(page.getByText('图片-07.md', { exact: true })).toBeVisible()
  await expect(page.getByText('图片-07.png', { exact: true })).toBeVisible()
  await verifyFit('pairs')
  await press('确认重命名')
  await expect(page.getByText('已重命名 2 个文件')).toBeVisible()
  assert.equal(await readFile(path.join(temp, '图片-07.md'), 'utf8'), '这是一张宽图')
  await back()
  await open('diff')
  const left = page.getByLabel('原文', { exact: true })
  const right = page.getByLabel('新文本', { exact: true })
  await left.fill('blue\nsilver\ncloud\nold')
  await right.fill('blue\nsilver sky\ncloud\nnew')
  await press('比较文本')
  await expect(page.locator('.diff-lines mark').first()).toHaveText(' sky')
  await expect(page.getByText('第 1 / 2 处')).toBeVisible()
  await press('下一处')
  await expect(page.getByText('第 2 / 2 处')).toBeVisible()
  await press('只看差异')
  await expect(page.locator('.diff-lines')).not.toContainText('cloud')
  await press('上一处')
  await verifyFit('diff')
  await right.fill('blue\nsilver\ncloud\nold')
  await expect(page.locator('.diff-lines')).toHaveCount(0)
  await press('比较文本')
  await expect(page.getByText('两份文本相同')).toBeVisible()
  const versions = ['初稿.txt', '修订.md']
  for (const [index, name] of versions.entries())
    await writeFile(path.join(temp, name), index ? '早上\n<img src=x>\n' : '晚上\n原句\n')
  await app.evaluate(
    (_, paths) => {
      globalThis.fixtureSelection = paths
    },
    versions.map((n) => path.join(temp, n)),
  )
  await press('选择两份文本')
  await expect(right).toHaveValue('早上\n<img src=x>\n')
  await press('交换')
  await expect(left).toHaveValue('早上\n<img src=x>\n')
  await press('比较文本')
  await expect(page.locator('.diff-lines')).toContainText('<img src=x>')
  await expect(page.locator('.diff-lines img')).toHaveCount(0)
  await press('清空')
  await expect(left).toHaveValue('')
  await expect(right).toHaveValue('')
  await back()
  assert.deepEqual(errors, [])
  console.log('PASS isolated Toolkit tasks and exported dimensions')
} finally {
  await app.close()
  await rm(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 220 })
}
