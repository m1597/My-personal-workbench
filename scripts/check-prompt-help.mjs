import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { _electron, expect } from '@playwright/test'

await mkdir('tmp', { recursive: true })
const evidence = await mkdtemp(path.resolve('tmp/prompt-help-'))
const docs = path.join(evidence, 'docs'),
  profile = path.join(evidence, 'profile')
await mkdir(docs)
await writeFile(
  path.join(docs, '流程.md'),
  '# 流程\n\n' + Array.from({ length: 180 }, (_, i) => '操作说明 ' + i + '。').join('\n\n'),
)
// No guide preferences or prior component visits. Disable the system shortcut in this isolated profile.
await mkdir(path.join(profile, 'prompt-library'), { recursive: true })
await writeFile(
  path.join(profile, 'prompt-library/catalogue-preferences.json'),
  JSON.stringify({ defaultRoot: docs, shortcut: 'F20', shortcutEnabled: false }),
)
const launch = (mode = 'prompts', directory = profile) =>
  _electron.launch({
    args: [
      path.resolve('dist/component-prototype/host'),
      '--mode=' + mode,
      '--workbench=' + path.resolve('out/renderer/index.html'),
      '--user-data-dir=' + directory,
    ],
    env: { ...process.env, WORKBENCH_TEST_BACKGROUND: '1' },
  })
let app
try {
  for (const visit of ['首次', '重开']) {
    app = await launch()
    const page = await app.firstWindow()
    const button = (name) => page.getByRole('button', { name, exact: true })
    const help = button('提示词库帮助')
    const dialog = page.getByRole('dialog', { name: '提示词库帮助' })
    for (const surface of ['独立', '停靠']) {
      if (surface === '停靠') {
        await button('提示词库设置').click()
        await button('目录').click()
        await button('加入工作台').click()
        await expect(button('独立打开')).toBeVisible()
        await button('返回').click()
      }
      await expect(dialog).toHaveCount(0)
      const search = page.getByLabel('搜索提示词')
      await search.fill('流程')
      await button('流程').click()
      const reader = page.locator('.reader-content')
      await expect
        .poll(() => reader.evaluate((el) => el.scrollHeight - el.clientHeight))
        .toBeGreaterThan(350)
      const top = await reader.evaluate((el) => {
        el.scrollTop = 350
        return el.scrollTop
      })
      assert(top > 0)
      await help.focus()
      await page.keyboard.press('Enter')
      await expect(dialog.getByRole('listitem')).toHaveCount(0)
      const first = button('怎样让提示词库跟随磁盘目录？')
      await expect(first).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(dialog.getByRole('listitem')).toHaveCount(3)
      await expect(button('返回帮助目录')).toBeFocused()
      await button('返回帮助目录').click()
      await expect(first).toBeFocused()
      await button('第一次生成的可视化存在哪里？').click()
      await expect(dialog).toContainText('原文所在文件夹')
      if (visit === '首次') await dialog.screenshot({ path: path.join(evidence, surface + '.png') })
      await button('返回帮助目录').click()
      await button('怎样重看旧图，或按新原文更新？').click()
      await expect(dialog).toContainText('原文已更新')
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(help).toBeFocused()
      await expect(search).toHaveValue('流程')
      assert.equal(await reader.evaluate((el) => el.scrollTop), top)
      await button('提示词库设置').click()
      await button('API 与模型').click()
      await help.click()
      await expect(first).toBeVisible()
      await button('关闭帮助').click()
      await expect(button('API 与模型')).toHaveAttribute('aria-pressed', 'true')
      await button('返回').click()
      await button('返回').click()
      console.log('PASS', visit, surface)
    }
    await app.close()
    app = undefined
  }
  for (const visit of ['首次', '重开']) {
    app = await launch('workbench', path.join(evidence, 'workbench-profile'))
    const host = await app.firstWindow()
    const find = () => app.windows().find((w) => w.url().includes('/prompts/index.html'))
    await expect
      .poll(
        async () =>
          !!find() ||
          (await host.getByRole('button', { name: '提示词库', exact: true }).isVisible()),
      )
      .toBe(true)
    if (!find())
      await host.getByRole('button', { name: '提示词库', exact: true }).click({ timeout: 7000 })
    await expect.poll(() => !!find()).toBe(true)
    const panel = find()
    await expect(panel.getByLabel('搜索提示词')).toBeVisible()
    const dialog = panel.getByRole('dialog', { name: '提示词库帮助' })
    await expect(dialog).toHaveCount(0)
    await panel.getByRole('button', { name: '提示词库帮助' }).click()
    await expect(dialog.locator('li')).toHaveCount(0)
    await dialog.getByRole('button', { name: '关闭帮助' }).click()
    await expect(panel.getByLabel('搜索提示词')).toBeVisible()
    console.log('PASS 工作台入口', visit)
    await app.close()
    app = undefined
  }
  console.log(evidence)
} finally {
  await app?.close()
}
