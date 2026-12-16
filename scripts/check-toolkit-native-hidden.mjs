import { _electron, expect } from '@playwright/test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import path from 'node:path'
const profile = await mkdtemp(path.resolve('tmp/toolkit-native-'))
const txt = path.join(profile, '预览.txt')
await writeFile(txt, '<script>throw Error()</script>\n本地预览')
const kit = await _electron.launch({
  args: [
    'components/toolkit',
    '--mute-audio',
    '--fitbay-hosted',
    '--workbench-profile=' + profile,
    '--user-data-dir=' + profile,
  ],
  env: { ...process.env, WORKBENCH_TEST_BACKGROUND: '1', WORKBENCH_TEST_HIDE_HOME: '1' },
})
try {
  const page = await kit.firstWindow()
  page.setDefaultTimeout(5000)
  const click = (locator) => locator.evaluate((el) => el.click())
  await click(page.locator('button[data-tool=preview]'))
  await expect(page.getByRole('button', { name: '开启空格预览' })).toBeVisible()
  await kit.evaluate(({ dialog }) => {
    dialog.showOpenDialog = () =>
      new Promise((resolve) => {
        globalThis.finishPick = resolve
      })
  })
  await page.evaluate(() => {
    window.pendingPick = window.toolkit.previewControl('choose')
  })
  await expect.poll(() => kit.evaluate(() => typeof globalThis.finishPick)).toBe('function')
  for (const enabled of [false, true]) {
    await page.evaluate(
      (enabled) => window.toolkit.enable({ id: 'preview', field: 'enabled', enabled, key: '' }),
      enabled,
    )
  }
  await kit.evaluate(
    (_, file) => globalThis.finishPick({ filePaths: [file], canceled: false }),
    txt,
  )
  await page.evaluate(() => window.pendingPick)
  assert.equal(
    await kit.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    1,
    '停用重开不应接受上一次文件选择',
  )
  await page.evaluate(() => window.toolkit.runTool('preview'))
  for (const file of [
    txt,
    path.resolve('src/renderer/public/fitbay.png'),
    path.resolve('tests/fixtures/local-music/tone.mp3'),
  ]) {
    await kit.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ filePaths: [file], canceled: false })
    }, file)
    const opening = kit.waitForEvent('window', { timeout: 6000 })
    await click(page.getByRole('button', { name: '选择文件预览' }))
    const win = await opening
    if (file === txt)
      await expect(win.locator('pre')).toHaveText('<script>throw Error()</script>\n本地预览')
    else {
      const type = file.endsWith('.png') ? 'img' : 'audio'
      await expect
        .poll(() =>
          win.evaluate((type) => {
            const node = document.querySelector(type)
            return type === 'img' ? node?.naturalWidth > 0 : node?.duration > 0
          }, type),
        )
        .toBe(true)
    }
    assert.equal(
      (await win.evaluate(() => JSON.stringify(window.document.body.innerHTML))).includes(profile),
      false,
    )
    const ignored = await win.evaluate(() =>
      ['ctrlKey', 'shiftKey', 'metaKey', 'altKey', 'isComposing'].map((key) =>
        window.dispatchEvent(
          new KeyboardEvent('keydown', { code: 'Space', cancelable: true, [key]: true }),
        ),
      ),
    )
    assert.ok(ignored.every(Boolean), '带修饰键或输入法组合中的空格不应关闭预览')
    const closed = win.waitForEvent('close', { timeout: 4000 })
    // Let the evaluation return before the renderer closes its own window.
    await win.evaluate(() => {
      setTimeout(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' })), 20)
    })
    await closed
  }
  await page.evaluate(() => window.toolkit.runTool('clipHistory'))
  await expect(page.getByRole('button', { name: '开启记录' })).toBeVisible()
  assert.deepEqual(await page.evaluate(() => window.toolkit.historyControl({ action: 'list' })), {
    running: false,
    rows: [],
  })
  await page.screenshot({ path: path.join(profile, 'history.png') })
  for (const id of ['preview', 'clipHistory']) {
    await page.evaluate(
      (id) => window.toolkit.enable({ id, enabled: false, key: '', field: 'enabled' }),
      id,
    )
    await assert.rejects(page.evaluate((id) => window.toolkit.runTool(id), id))
  }
  await assert.rejects(page.evaluate(() => window.toolkit.historyControl({ action: 'list' })))
  await assert.rejects(page.evaluate(() => window.toolkit.previewControl('choose')))
  console.log('PASS 文本转义、图片及音频元数据、空格关闭、历史默认关闭、停用保护', profile)
} finally {
  await kit.close()
}
