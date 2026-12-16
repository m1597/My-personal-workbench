import { _electron, expect } from '@playwright/test'
import electron from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir } from 'node:fs/promises'
import path from 'node:path'
const evidence = await mkdtemp(path.resolve('tmp/toolkit-help-'))
const profile = path.join(evidence, 'profile')
await mkdir(path.join(profile, 'toolkit'), { recursive: true })
const env = { ...process.env, WORKBENCH_TEST_BACKGROUND: '1' }
const launch = () =>
  _electron.launch({ args: ['components/toolkit', '--workbench-profile=' + profile], env })
const b = (p, name) => p.getByRole('button', { name, exact: true })
const topic = '如何翻译其他应用中选中的一句话？'
async function check(p, tag) {
  await expect(b(p, '截图')).toBeVisible()
  await expect(b(p, topic)).toHaveCount(0)
  const open = b(p, '工具集帮助')
  const header = p.locator('.home-title')
  await header.screenshot({ path: path.join(evidence, tag + '-entry.png') })
  await open.focus()
  await open.press('Enter')
  await expect(b(p, topic)).toBeVisible()
  await expect(p.locator('.toolkit-help ol')).toHaveCount(0)
  await p.locator('.toolkit-help').screenshot({ path: path.join(evidence, tag + '-index.png') })
  await b(p, topic).click()
  await expect(p.locator('.toolkit-help ol')).toBeVisible()
  await b(p, '返回').click()
  await expect(b(p, topic)).toBeFocused()
  await b(p, '如何对照原图查看双语？').press('Enter')
  await p.locator('.toolkit-help').screenshot({ path: path.join(evidence, tag + '-bilingual.png') })
  await b(p, '关闭帮助').press('Escape')
  await expect(open).toBeFocused()
  await expect(b(p, '截图')).toBeVisible()
}
let app, host
try {
  app = await launch()
  let p = await app.firstWindow()
  await p.setViewportSize({ width: 320, height: 560 })
  await check(p, 'standalone')
  await b(p, '设置快捷键').click()
  const row = p.getByRole('region', { name: '划词助手', exact: true })
  const key = row.getByRole('textbox')
  await key.click()
  await key.press('Control+Shift+F11')
  await b(row, '保存划词助手快捷键').click()
  await expect(p.getByText('快捷键已保存', { exact: true })).toBeVisible()
  await b(p, '工具集帮助').click()
  await b(p, topic).click()
  await expect(p.locator('.toolkit-help [role=status]')).toContainText('Ctrl+Shift+F11')
  await b(p, '关闭帮助').click()
  await expect(key).toHaveValue('Ctrl+Shift+F11')
  await b(row, '停用').click()
  await b(p, '工具集帮助').click()
  await b(p, topic).click()
  await expect(p.locator('.toolkit-help [role=status]')).toContainText('划词已停用')
  await b(p, '关闭帮助').click()
  await b(p, '返回').click()
  await b(p, '工具集帮助').click()
  await promisify(execFile)(electron, ['components/toolkit', '--workbench-profile=' + profile], {
    env,
    windowsHide: true,
  })
  await expect(b(p, '截图')).toBeVisible()
  await b(p, '工具集帮助').click()
  await app.close()
  app = await launch()
  p = await app.firstWindow()
  await expect(b(p, '截图')).toBeVisible()
  await expect(b(p, topic)).toHaveCount(0)
  host = await _electron.launch({
    args: [
      'dist/component-prototype/host',
      '--mode=workbench',
      '--workbench=' + path.resolve('out/renderer/index.html'),
      '--user-data-dir=' + profile,
    ],
    env,
  })
  const w = await host.firstWindow()
  async function toggle() {
    await b(w, '组件').click()
    await w.locator('#window-menu').getByText('工具集', { exact: true }).click()
  }
  await toggle()
  const pane = w.locator('.toolkit-panel')
  await check(pane, 'docked')
  await b(pane, '设置快捷键').click()
  await b(pane, '工具集帮助').click()
  await b(pane, topic).click()
  await expect(pane.locator('.toolkit-help [role=status]')).toContainText('划词已停用')
  await b(pane, '关闭帮助').click()
  const dockKey = pane.getByRole('region', { name: '划词助手', exact: true }).getByRole('textbox')
  await dockKey.click()
  await dockKey.press('Control+Shift+F12')
  await b(pane, '工具集帮助').click()
  await b(pane, '关闭帮助').click()
  await expect(dockKey).toHaveValue('Ctrl+Shift+F12')
  await b(pane, '返回').click()
  await b(pane, '工具集帮助').click()
  await b(w, 'Close 工具集').click()
  await expect(pane).toHaveCount(0)
  await toggle()
  await expect(b(pane, '截图')).toBeVisible()
  await expect(b(pane, topic)).toHaveCount(0)
  console.log(
    'PASS standalone/docked help, keyboard, close, re-entry, pending recorder edit, actual binding and disabled state',
    evidence,
  )
} finally {
  await host?.close()
  await app?.close()
}
