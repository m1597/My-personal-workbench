import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { _electron, expect } from '@playwright/test'

assert.equal(process.platform, 'win32', 'Windows shortcut integration test')
const repo = path.resolve(import.meta.dirname, '..')
const temp = path.join(repo, 'tmp')
await mkdir(temp, { recursive: true })
const root = await mkdtemp(path.join(temp, 'launcher-hidden-'))
const profile = path.join(root, 'profile')
const toolkit = path.join(root, 'components/toolkit')
const programs = path.join(root, '便携软件目录')
const files = path.join(root, '只定位文件目录')
const desktop = path.join(root, 'desktop')
const deep = path.join(programs, '设备', '图像', '三个版本', '便携版', '2026', '四月', 'x64', 'bin')
const registered = path.join(root, 'RegisteredDemo.exe')
const target = path.join(root, 'ShortcutTarget.exe')
const shortcut = path.join(desktop, '我的快捷工具.lnk')
const advanced = path.join(desktop, '参数快捷工具.lnk')
const ordinary = path.join(files, '普通文档.txt')
const untrusted = path.join(files, 'UntrustedApp.exe')
const actions = []

async function prepare() {
  await cp(path.join(repo, 'components/toolkit'), toolkit, { recursive: true })
  for (const name of [
    'src/renderer/src/styles/tokens.css',
    ...[
      'window-identity',
      'prompt-actions',
      'api-connections',
      'chatgpt-plan',
      'connection-vault',
    ].map((name) => 'examples/component-host/' + name + '.mjs'),
  ])
    await cp(path.join(repo, name), path.join(root, name))
  // Replace only the machine-specific discovery sources. The scanner, drive check,
  // preload, launcher and every IPC handler are the actual toolkit implementation.
  const machine = path.join(toolkit, 'launcher-windows.mjs')
  await cp(machine, path.join(toolkit, 'real-drive.mjs'))
  await writeFile(
    machine,
    [
      "export { localDrive } from './real-drive.mjs'",
      'export const windowsSources=()=>(' +
        JSON.stringify({ shortcuts: [desktop], programs: [] }) +
        ')',
      'export const registeredPrograms=async()=>' +
        JSON.stringify([{ name: '注册工具', target: registered }]),
      'export const installedFolders=async()=>[]',
    ].join('\n'),
  )
  for (const dir of [profile, desktop, files, deep]) await mkdir(dir, { recursive: true })
  for (const file of [
    registered,
    target,
    ordinary,
    untrusted,
    path.join(deep, 'PortableCanvas.exe'),
  ]) {
    await writeFile(file, 'Non-executable launcher fixture')
  }
}

async function verify(kit) {
  const page = await kit.firstWindow()
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const hidden = async () => {
    assert.ok(
      await kit.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((win) => !win.isVisible() && !win.isFocused()),
      ),
    )
  }
  const entry = page.locator('button[data-tool="launcher"]')
  await expect(entry).toBeVisible()
  await hidden()
  const blocked = await kit.evaluate(
    ({ shell, dialog, BrowserWindow }, paths) => {
      process.fixtureActions = []
      const launch = async (file) => {
        process.fixtureActions.push(['launch', file])
        return ''
      }
      const reveal = (file) => process.fixtureActions.push(['reveal', file])
      const choose = async (_win, options) => {
        if (options.title.startsWith('添加可信软件目录'))
          return { canceled: false, filePaths: [paths.programs] }
        if (options.title.startsWith('添加文件目录'))
          return { canceled: false, filePaths: [paths.files] }
        return { canceled: true, filePaths: [] }
      }
      shell.openPath = launch
      shell.showItemInFolder = reveal
      dialog.showOpenDialog = choose
      for (const win of BrowserWindow.getAllWindows()) {
        win.setFocusable(false)
        win.webContents.setAudioMuted(true)
        win.on('show', () => process.exit(2))
      }
      return (
        shell.openPath === launch &&
        shell.showItemInFolder === reveal &&
        dialog.showOpenDialog === choose &&
        shell.writeShortcutLink(paths.shortcut, 'create', { target: paths.target }) &&
        shell.writeShortcutLink(paths.advanced, 'create', { target: paths.target, args: '--test' })
      )
    },
    { programs, files, target, shortcut, advanced },
  )
  assert.ok(blocked, '未能隔离系统操作，停止测试')
  const enabled = (flag) =>
    page.evaluate(async (enabled) => {
      await window.toolkit.enable({ id: 'launcher', key: '', field: 'enabled', enabled })
      return (await window.toolkit.state()).settings.launcher.enabled
    }, flag)
  assert.equal(await enabled(false), false)
  await expect(entry).toBeDisabled()
  await assert.rejects(
    page.evaluate(() => window.toolkit.launcherSearch('test')),
    /停用/,
  )
  await assert.rejects(
    page.evaluate(() => window.toolkit.runTool('launcher')),
    /启用/,
  )
  assert.equal(await enabled(true), true)
  await expect(entry).toBeEnabled()

  const click = (locator) => locator.evaluate((node) => node.click())
  const button = (name) => page.getByRole('button', { name, exact: true })
  await click(entry)
  const input = page.getByRole('combobox', { name: '搜索应用或文件名' })
  await expect(input).toBeVisible()
  const waitIdle = async () => {
    await expect(page.locator('.launcher-status')).not.toContainText(/正在|失败/)
  }
  async function search(query, kind) {
    await input.evaluate((node, text) => {
      node.value = text
      node.dispatchEvent(new Event('input', { bubbles: true }))
    }, query)
    await waitIdle()
    const options = page.getByRole('option')
    await expect(options).toHaveCount(kind ? 1 : 0)
    if (kind) {
      await expect(options).toContainText(query)
      await expect(options.locator('small').first()).toHaveText(kind)
    }
  }
  await search('我的快捷工具', '启动')
  await search('参数快捷工具', '定位')
  await search('注册工具', '启动')
  await search('PortableCanvas')
  await search('普通文档')
  await click(page.locator('.launcher-settings summary'))
  await click(button('添加软件目录'))
  await expect(page.locator('.launcher-folder')).toHaveCount(1)
  await waitIdle()
  await click(button('添加文件目录'))
  await expect(page.locator('.launcher-folder')).toHaveCount(2)
  await waitIdle()
  await search('PortableCanvas', '启动')
  await expect(page.locator('.launcher-info')).toContainText('软件目录')
  await search('UntrustedApp', '定位')
  await search('普通文档', '定位')
  await expect(page.locator('.launcher-info')).toContainText('文件目录')
  // Exercise the real opaque-ID action with a non-executable fixture and intercepted shell.
  await page.evaluate(async () => {
    const { rows } = await window.toolkit.launcherSearch('普通文档')
    await window.toolkit.launcherOpen(rows[0].id)
  })
  actions.push(['reveal', ordinary])
  assert.deepEqual(await kit.evaluate(() => process.fixtureActions), actions)
  for (const width of [550, 320]) {
    await kit.evaluate(
      ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 680),
      width,
    )
    await page.waitForFunction((w) => innerWidth === w, width)
    const overflow = await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll(
          '.tool-page,.launcher-results,.launcher-settings,.launcher-folder',
        ),
      ]
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => [node.className, node.scrollWidth, node.clientWidth]),
    )
    assert.deepEqual(overflow, [], '窄窗不应横向溢出')
  }
  // Leave an unmatched query open, then install and remove a fixture without a click.
  await search('AutoDiscovered')
  const added = path.join(deep, 'AutoDiscovered.exe')
  await writeFile(added, 'Non-executable launcher fixture')
  await expect(page.getByRole('option')).toContainText('AutoDiscovered', { timeout: 12000 })
  await waitIdle()
  await rm(added)
  await expect(page.getByRole('option')).toHaveCount(0, { timeout: 12000 })
  await waitIdle()
  await search('AfterRefresh')
  await writeFile(path.join(deep, 'AfterRefresh.exe'), 'Non-executable launcher fixture')
  await click(button('刷新应用列表'))
  await waitIdle()
  await expect(page.getByRole('option')).toContainText('AfterRefresh')
  const stale = await page.evaluate(
    async () => (await window.toolkit.launcherSearch('AfterRefresh')).rows[0].id,
  )
  await click(button('移除软件目录 ' + programs))
  await expect(page.locator('.launcher-folder')).toHaveCount(1)
  await waitIdle()
  await assert.rejects(
    page.evaluate((id) => window.toolkit.launcherOpen(id), stale),
    /失效|移除/,
  )
  await search('PortableCanvas')
  await click(button('移除文件目录 ' + files))
  await expect(page.locator('.launcher-folder')).toHaveCount(0)
  await waitIdle()
  await search('普通文档')
  await search('我的快捷工具', '启动')
  await hidden()
  assert.deepEqual(await kit.evaluate(() => process.fixtureActions), actions)
  assert.deepEqual(errors, [])
  const settings = JSON.parse(await readFile(path.join(profile, 'toolkit/settings.json'), 'utf8'))
  assert.deepEqual(settings.launcherPrograms, [])
  assert.deepEqual(settings.launcherRoots, [])
}

let kit
try {
  await prepare()

  kit = await _electron.launch({
    args: [
      toolkit,
      '--fitbay-hosted',
      '--mute-audio',
      '--disable-background-networking',
      '--workbench-profile=' + profile,
      '--user-data-dir=' + profile,
    ],
    env: {
      ...process.env,
      WORKBENCH_TEST_BACKGROUND: '1',
      WORKBENCH_TEST_HIDE_HOME: '1',
      USERPROFILE: profile,
      APPDATA: profile,
      LOCALAPPDATA: profile,
      OneDrive: '',
      OneDriveConsumer: '',
      OneDriveCommercial: '',
    },
  })
  await verify(kit)
  console.log(
    'PASS 隐藏启动器：真实 IPC、目录授权及撤销、深层 EXE、快捷方式、文件仅定位、刷新、开关、窄窗。系统操作已拦截。',
  )
} finally {
  try {
    await kit?.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 })
  }
}
