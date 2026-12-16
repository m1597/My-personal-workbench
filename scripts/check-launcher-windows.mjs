import assert from 'node:assert/strict'
import { createRequire, registerHooks } from 'node:module'
import test from 'node:test'

const user = -2147483647
const machine = -2147483646
const appPaths = 'Software\\Microsoft\\Windows\\CurrentVersion\\App Paths'
const uninstall = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
const env = {
  USERPROFILE: 'C:\\User',
  APPDATA: 'C:\\User\\Roaming',
  LOCALAPPDATA: 'C:\\User\\Local',
  PUBLIC: 'C:\\Public',
  ProgramData: 'C:\\Common',
  OneDrive: 'D:\\Cloud',
  OneDriveConsumer: 'd:\\cloud\\',
  OneDriveCommercial: 'E:\\Office',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  ProgramW6432: 'c:\\Program Files\\',
}
const app = {
  getPath(name) {
    if (name === 'desktop') return 'E:\\Moved'
    if (name === 'downloads') return 'E:\\Inbox'
    throw Error('unavailable')
  },
}

// Substitute only this module's imports. Native signature checks bind symbols but never invoke them.
let run = 0
async function fixture(t, options = {}) {
  const views = [],
    handles = new Set(),
    bound = new Set(),
    failures = []
  const { rows = new Map(), platform = 'win32', values = env } = options
  const calls = {
    GetFileAttributesW(dir) {
      if (/^Z:|^\\\\|\\Junction\\/i.test(dir)) failures.push(dir)
      if (dir.endsWith('\\Junction')) return 0x410
      if (dir.endsWith('\\Absent')) return 0xffffffff
      return 0x10
    },
    GetDriveTypeW(root) {
      return { C: 3, D: 2, E: 3, Z: 4, F: 5 }[root[0].toUpperCase()] ?? 0
    },
    RegOpenKeyExW(base, name, _unused, mask, out) {
      const view = mask & 0x300
      if (base === user || base === machine) {
        const expected = options.uninstall ? uninstall : appPaths
        if (name.toLowerCase() !== expected.toLowerCase() || (mask & ~0x300) !== 8)
          failures.push(name)
        const key = [base, view].join('/')
        views.push(key)
        if (!rows.has(key)) return 2
        out[0] = { rows: rows.get(key), view }
      } else {
        if (view !== base.view || (mask & ~0x300) !== 1) failures.push(name)
        const row = base.rows.find(([key]) => key === name)
        if (!row || row[1] === null) return 5
        out[0] = { row }
      }
      handles.add(out[0])
      return 0
    },
    RegEnumKeyExW(parent, i, data, size) {
      if (i >= parent.rows.length) return 259
      const name = parent.rows[i][0]
      if (size[0] <= name.length) return 234
      data.write(name, 'utf16le')
      size[0] = name.length
      options.onEnum?.(i)
      return 0
    },
    RegQueryValueExW(child, name, reserved, type, data, size) {
      if (
        reserved !== null ||
        (options.uninstall ? !['DisplayName', 'InstallLocation'].includes(name) : name !== null)
      )
        failures.push(name)
      const [, entry, kind = 1] = child.row
      const text = options.uninstall ? entry[name] : entry
      if (typeof text !== 'string') return 2
      const raw = Buffer.from(text + '\0', 'utf16le')
      if (size[0] < raw.length) return 234
      type[0] = kind
      raw.copy(data)
      size[0] = raw.length
      return 0
    },
    RegCloseKey(handle) {
      if (!handles.delete(handle)) failures.push('unknown handle')
      return 0
    },
  }
  const fake = {
    load(file) {
      if (options.unavailable) throw Error('missing DLL')
      const lib =
        process.platform === 'win32' ? createRequire(import.meta.url)('koffi').load(file) : null
      return {
        func(signature) {
          const name = signature.match(/\b(\w+)\(/)[1]
          if (!calls[name]) failures.push(name)
          if (lib) assert.equal(typeof lib.func(signature), 'function')
          bound.add(name)
          return calls[name]
        },
      }
    },
  }
  const url = new URL('../components/toolkit/launcher-windows.mjs', import.meta.url)
  url.search = String(++run)
  const stub = 'launcherStub' + run
  globalThis[stub] = fake
  t.after(() => {
    delete globalThis[stub]
    assert.deepEqual(failures, [])
    assert.equal(handles.size, 0)
  })
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === url.href) {
        const code =
          specifier === 'node:module'
            ? 'export const createRequire = () => () => globalThis.' + stub
            : specifier === 'node:process'
              ? 'export const env=' +
                JSON.stringify(values) +
                ', platform=' +
                JSON.stringify(platform)
              : null
        if (code)
          return { url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true }
      }
      return next(specifier, context)
    },
  })
  try {
    return { ...(await import(url.href)), views, bound }
  } finally {
    hooks.deregister()
  }
}

test('重定向桌面、开始菜单、任务栏、OneDrive 和安装目录按 Windows 路径去重', async (t) => {
  const { windowsSources, views } = await fixture(t)
  const { shortcuts, programs } = windowsSources(app)
  for (const folder of [
    'E:\\Moved',
    'E:\\Inbox',
    'C:\\Public\\Desktop',
    'D:\\Cloud\\Desktop',
    'E:\\Office\\桌面',
    'C:\\User\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs',
    'C:\\Common\\Microsoft\\Windows\\Start Menu\\Programs',
    'C:\\User\\Roaming\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar',
  ])
    assert.ok(shortcuts.includes(folder), folder)
  for (const folder of [
    'C:\\User\\Local\\Programs',
    'C:\\Program Files',
    'C:\\Program Files (x86)',
  ])
    assert.ok(programs.includes(folder), folder)
  assert.ok(!programs.includes('E:\\Inbox'))
  for (const items of [shortcuts, programs])
    assert.equal(new Set(items.map((x) => x.toLowerCase())).size, items.length)
  assert.deepEqual(views, [])
})

test('不默认索引盘根、用户根、应用数据根或映射盘', async (t) => {
  const { windowsSources, localDrive } = await fixture(t, {
    values: {
      ...env,
      ProgramFiles: 'C:\\',
      ProgramW6432: 'C:\\User',
      'ProgramFiles(x86)': env.LOCALAPPDATA,
      OneDriveCommercial: 'Z:\\Cloud',
    },
  })
  const { shortcuts, programs } = windowsSources({ getPath: () => env.USERPROFILE })
  for (const file of [...shortcuts, ...programs])
    assert.ok(
      ![env.USERPROFILE, env.LOCALAPPDATA, env.APPDATA, 'C:\\'].includes(file) &&
        !file.startsWith('Z:'),
    )
  for (const item of ['C:/a.exe', 'D:\\app.exe']) assert.ok(localDrive(item))
  for (const item of [
    'Z:\\mapped.exe',
    'F:\\cd.exe',
    '\\\\server\\dir',
    '\\\\?\\C:\\a.exe',
    'relative.exe',
    'C:relative',
    'C:\\bad:stream',
    null,
  ])
    assert.equal(localDrive(item), false)
})

test('重定向或错误的安装目录配置不得包含整个用户或 AppData 目录', async (t) => {
  const { windowsSources } = await fixture(t, {
    values: {
      ...env,
      USERPROFILE: 'C:\\Users\\Editor',
      APPDATA: 'C:\\Users\\Editor\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\Editor\\AppData\\Local',
      ProgramW6432: 'C:\\Users\\Editor\\AppData',
    },
  })
  const { shortcuts, programs } = windowsSources({
    getPath: (name) => (name === 'desktop' ? 'C:\\Users' : undefined),
  })
  assert.ok(!shortcuts.includes('C:\\Users'))
  assert.ok(!programs.includes('C:\\Users\\Editor\\AppData'))
})

test('只读枚举 HKCU/HKLM 各 32/64 位的默认值，拒绝命令、无效类型和重复目标', async (t) => {
  const rows = new Map([
    [
      user + '/256',
      [
        ['Alpha.exe', '"C:\\Program Files\\Alpha.exe"'],
        ['Skip.exe', null],
        ['not-exe.cmd', 'C:\\evil.exe'],
        ['Text.exe', 'C:\\text.cmd'],
        ['Flags.exe', '"C:\\bad.exe" --flag'],
        ['Launch.exe', 'C:\\bad.exe --app=test.exe'],
        ['Bad.exe', 'C:\\bad.exe\0more'],
        ['Remote.exe', 'Z:\\app.exe'],
        ['Wrong.exe', 'C:\\wrong.exe', 7],
        ['Long.exe', 'a'.repeat(33000)],
        ['a'.repeat(256) + '.exe', 'C:\\hidden.exe'],
      ],
    ],
    [user + '/512', [['Beta.EXE', '%LocalAppData%\\Programs\\Beta.exe', 2]]],
    [machine + '/256', [['Alpha2.exe', 'c:\\program files\\alpha.exe']]],
    [machine + '/512', [['程序.exe', 'D:\\工具\\程序.exe']]],
  ])
  const { registeredPrograms, views, bound } = await fixture(t, { rows })
  const apps = await registeredPrograms()
  assert.deepEqual(apps, [
    { name: 'Alpha', target: 'C:\\Program Files\\Alpha.exe' },
    { name: 'Beta', target: 'C:\\User\\Local\\Programs\\Beta.exe' },
    { name: '程序', target: 'D:\\工具\\程序.exe' },
  ])
  assert.deepEqual(views, [...rows.keys()])
  assert.equal(bound.size, 5)
})

test('搜索取消后立刻释放句柄，不再访问下一视图', async (t) => {
  const job = new AbortController()
  const rows = new Map([
    [
      user + '/256',
      [
        ['a.exe', 'C:\\a.exe'],
        ['b.exe', 'C:\\b.exe'],
      ],
    ],
  ])
  const { registeredPrograms, views } = await fixture(t, { rows, onEnum: () => job.abort() })
  await assert.rejects(registeredPrograms(job.signal), { name: 'AbortError' })
  await assert.rejects(registeredPrograms(job.signal), { name: 'AbortError' })
  assert.equal(views.length, 1)
})

test('非 Windows 与原生库不可用时不抛错', async (t) => {
  const portable = await fixture(t, { platform: 'linux' })
  assert.deepEqual(portable.windowsSources(app), { shortcuts: [], programs: [] })
  assert.deepEqual(await portable.registeredPrograms(), [])
  assert.deepEqual(await portable.installedFolders(), [])
  assert.equal(portable.localDrive('/tmp/local'), true)
  assert.equal(portable.localDrive('//remote/path'), false)
  assert.equal(portable.bound.size, 0)
  const unavailable = await fixture(t, { unavailable: true })
  assert.deepEqual(await unavailable.registeredPrograms(), [])
  assert.deepEqual(await unavailable.installedFolders(), [])
  assert.equal(unavailable.localDrive('C:\\app.exe'), false)
})

test('只读卸载项的软件名和安装目录，允许非标准软件位置，去重四个视图', async (t) => {
  const rows = new Map([
    [
      user + '/256',
      [
        [
          '{app}',
          {
            DisplayName: '图片工具',
            InstallLocation: '"D:\\Apps\\Photo\\"',
            DisplayIcon: 'ignored',
            UninstallString: 'ignored',
          },
        ],
      ],
    ],
    [user + '/512', [['other', { DisplayName: 'Photo', InstallLocation: 'd:\\apps\\PHOTO' }]]],
    [
      machine + '/256',
      [['another', { DisplayName: 'Studio', InstallLocation: '%LOCALAPPDATA%\\Studio' }, 2]],
    ],
    [machine + '/512', [['editor', { DisplayName: '绘画', InstallLocation: 'E:\\软件\\绘画' }]]],
  ])
  const api = await fixture(t, { uninstall: true, rows })
  api.windowsSources(app)
  assert.deepEqual(await api.installedFolders(), [
    { root: 'D:\\Apps\\Photo', name: '图片工具' },
    { root: 'C:\\User\\Local\\Studio', name: 'Studio' },
    { root: 'E:\\软件\\绘画', name: '绘画' },
  ])
  assert.deepEqual(api.views, [...rows.keys()])
})

test('拒绝根目录、共享基础目录、个人资料、下载、重定向、网络和命令', async (t) => {
  const bad = [
    'C:\\',
    'C:\\Windows',
    'C:\\Windows\\System32',
    'C:\\Users',
    'C:\\Users\\Other',
    'C:\\Users\\Other\\LocalPrograms\\Private',
    'D:\\Software\\Common Files\\Shared',
    'C:\\ProgramData\\Cache\\Vendor',
    'D:\\Documents\\Private',
    'E:\\Packages\\Shared',
    'C:\\Program Files (x86)',
    'C:\\Program Files\\Common Files\\Codec',
    'C:\\PROGRA~1',
    env.USERPROFILE,
    env.APPDATA,
    env.LOCALAPPDATA,
    env.ProgramData,
    env.OneDrive,
    'C:\\User\\Local\\Programs',
    'C:\\User\\Local\\Temp\\App',
    'D:\\Apps',
    'D:\\软件',
    'D:\\Downloads\\Portable',
    'E:\\Inbox\\Install',
    'D:\\Junction\\App',
    'D:\\Apps\\Absent',
    'Z:\\Games\\Foo',
    '\\\\server\\app',
    '\\\\?\\D:\\Game',
    'D:\\Games\\..\\App',
    'D:\\Apps\\setup.exe',
    'D:\\Apps\\run.exe -x',
    'D:\\Apps\\bad:ads',
    'D:\\Apps\\file\0tail',
    'C:\\Windows.\\test',
    'D:\\Apps\\%unknown%',
    'E:\\Moved\\Folder',
  ]
  const entries = bad.map((InstallLocation, i) => [
    String(i),
    { DisplayName: 'App', InstallLocation },
  ])
  entries.push(
    ['missing', { InstallLocation: 'D:\\Apps\\Only' }],
    ['skip', { DisplayName: 'Bad\nTitle', InstallLocation: 'C:\\Apps\\Studio' }],
  )
  const api = await fixture(t, { uninstall: true, rows: new Map([[user + '/256', entries]]) })
  api.windowsSources(app)
  assert.deepEqual(await api.installedFolders(), [])
})

test('安装目录重新枚举能发现新装软件，返回有上限，取消后释放句柄', async (t) => {
  const entries = []
  const rows = new Map([[user + '/256', entries]])
  const api = await fixture(t, { uninstall: true, rows })
  assert.deepEqual(await api.installedFolders(), [])
  for (let i = 0; i < 530; i++)
    entries.push([String(i), { DisplayName: 'New ' + i, InstallLocation: 'D:\\Apps\\New' + i }])
  assert.equal((await api.installedFolders()).length, 512)
  const job = new AbortController()
  const canceled = await fixture(t, { uninstall: true, rows, onEnum: () => job.abort() })
  await assert.rejects(canceled.installedFolders(job.signal), { name: 'AbortError' })
})
