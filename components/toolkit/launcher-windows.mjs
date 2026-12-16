import { createRequire } from 'node:module'
import { win32 as path } from 'node:path'
import { env, platform } from 'node:process'
import { setImmediate as yieldTurn } from 'node:timers/promises'

const windows = platform === 'win32'
const require = createRequire(import.meta.url)
let driveType, registryApi, attributes
let personalFolders = []

export function localDrive(file) {
  if (typeof file !== 'string' || /\p{Cc}/u.test(file)) return false
  if (!windows) return /^\/(?![\\/])/.test(file)
  if (!/^[a-z]:[\\/][^:]*$/i.test(file)) return false
  try {
    driveType ??= require('koffi')
      .load('kernel32.dll')
      .func('uint32_t __stdcall GetDriveTypeW(const char16_t *)')
    const type = driveType(file[0].toUpperCase() + ':\\')
    return type === 2 || type === 3
  } catch {
    return false
  }
}

function key(file) {
  return path.normalize(file).replace(/\\+$/, '').toLowerCase()
}

const within = (file, dir) => file === dir || file.startsWith(dir + '\\')

export function windowsSources(app) {
  const shortcuts = [],
    programs = []
  if (!windows) return { shortcuts, programs }
  const known = (name) => {
    try {
      return app?.getPath(name)
    } catch {
      return undefined
    }
  }
  const home = known('home') || env.USERPROFILE
  const roaming = known('appData') || env.APPDATA
  const desktop = known('desktop')
  const downloads = known('downloads') || (home && path.join(home, 'Downloads'))
  personalFolders = [
    desktop,
    downloads,
    known('documents'),
    known('pictures'),
    known('videos'),
    known('music'),
  ]
    .filter((item) => item && localDrive(item) && key(item).length > 2)
    .map(key)
  const clouds = [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial]
  const seen = new Set()
  const excluded = [
    home,
    roaming,
    env.USERPROFILE,
    env.APPDATA,
    env.LOCALAPPDATA,
    env.PUBLIC,
    env.ProgramData,
    ...clouds,
  ]
    .filter(Boolean)
    .map(key)
  function add(group, base, subdir = '') {
    if (!base || !localDrive(base)) return
    const dir = path.join(base, subdir)
    const id = key(dir)
    if (
      id.length <= 2 ||
      seen.has(id) ||
      excluded.some((root) => within(root, id)) ||
      (group === programs && personalFolders.some((root) => within(id, root) || within(root, id)))
    )
      return
    seen.add(id)
    group.push(dir.replace(/\\+$/, ''))
  }
  add(shortcuts, desktop)
  for (const base of [roaming, env.APPDATA, env.ProgramData])
    add(shortcuts, base, 'Microsoft/Windows/Start Menu/Programs')
  add(shortcuts, env.PUBLIC, 'Desktop')
  add(shortcuts, home, 'Desktop')
  add(shortcuts, roaming, 'Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar')
  for (const cloud of clouds) {
    add(shortcuts, cloud, 'Desktop')
    add(shortcuts, cloud, '桌面')
  }
  // A package downloaded into this directory does not become a trusted executable.
  add(shortcuts, downloads)
  add(programs, env.LOCALAPPDATA, 'Programs')
  add(programs, env.ProgramFiles)
  add(programs, env.ProgramW6432)
  add(programs, env['ProgramFiles(x86)'])
  add(programs, env.LOCALAPPDATA, 'Microsoft/WindowsApps')
  add(programs, env.LOCALAPPDATA, 'Microsoft/WinGet/Packages')
  add(programs, home, 'scoop/apps')
  return { shortcuts, programs }
}

const appPaths = 'Software\\Microsoft\\Windows\\CurrentVersion\\App Paths'
const uninstall = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
const hives = [-2147483647, -2147483646] // HKCU before HKLM
const views = [0x100, 0x200] // KEY_WOW64_64KEY, KEY_WOW64_32KEY

function registry() {
  const dll = require('koffi').load('advapi32.dll')
  return {
    open: dll.func(
      'int32_t __stdcall RegOpenKeyExW(intptr_t,str16,uint32_t,uint32_t,_Out_ intptr_t *)',
    ),
    enumerate: dll.func(
      'int32_t __stdcall RegEnumKeyExW(intptr_t,uint32_t,void *,_Inout_ uint32_t *,void *,void *,void *,void *)',
    ),
    read: dll.func(
      'int32_t __stdcall RegQueryValueExW(intptr_t,str16,void *,_Out_ uint32_t *,void *,_Inout_ uint32_t *)',
    ),
    close: dll.func('int32_t __stdcall RegCloseKey(intptr_t)'),
  }
}

// Only expand well-known Windows folder variables, never shell expressions.
function localPath(value, type) {
  let target = value.trim()
  if (type === 2)
    target = target.replace(/%([^%]+)%/g, (token, name) => {
      const variable = [
        'ProgramFiles',
        'ProgramFiles(x86)',
        'ProgramW6432',
        'LOCALAPPDATA',
        'APPDATA',
        'USERPROFILE',
        'ProgramData',
        'SystemDrive',
        'SystemRoot',
        'windir',
        'PUBLIC',
      ].find((key) => key.toLowerCase() === name.toLowerCase())
      return (variable && env[variable]) || token
    })
  if (target.startsWith('"') && target.endsWith('"')) target = target.slice(1, -1)
  if (
    /["<>|?*]|\p{Cc}|%[^%]+%|\.exe\s/iu.test(target) ||
    /[. ](?:[\\/]|$)/.test(target) ||
    !localDrive(target)
  )
    return
  return path.normalize(target)
}

function readValue(api, child, name, data) {
  const type = [0],
    size = [data.length]
  if (api.read(child, name, null, type, data, size) !== 0 || ![1, 2].includes(type[0])) return
  if (!size[0] || size[0] > data.length || size[0] % 2) return
  const value = data.toString('utf16le', 0, size[0]).replace(/\0+$/, '')
  return name === 'DisplayName' ? value.trim() : localPath(value, type[0])
}

async function discover(signal, branch, limit, accept) {
  signal?.throwIfAborted()
  if (!windows) return []
  try {
    registryApi ??= registry()
  } catch {
    return []
  }
  const api = registryApi
  const result = new Map()
  const name = Buffer.alloc(512),
    data = Buffer.alloc(65536)
  for (const hive of hives)
    for (const view of views) {
      signal?.throwIfAborted()
      const parent = [0]
      if (api.open(hive, branch, 0, view | 8, parent) !== 0) continue // KEY_ENUMERATE_SUB_KEYS
      try {
        for (let index = 0; index < 4096; index++) {
          if (index && index % 32 === 0) await yieldTurn()
          signal?.throwIfAborted()
          const length = [name.length / 2]
          const status = api.enumerate(parent[0], index, name, length, null, null, null, null)
          if (status === 234) continue // ERROR_MORE_DATA
          if (status !== 0) break
          signal?.throwIfAborted()
          const entry = name.toString('utf16le', 0, length[0] * 2)
          if (!entry || /[\\\p{Cc}]/u.test(entry)) continue
          if (branch === appPaths && !/^[^\\/:*?"<>|]+\.exe$/iu.test(entry)) continue
          const child = [0]
          if (api.open(parent[0], entry, 0, view | 1, child) !== 0) continue // KEY_QUERY_VALUE
          try {
            const item = accept(entry, (field) => readValue(api, child[0], field, data))
            if (!item) continue
            const id = key(item.target ?? item.root)
            if (!result.has(id)) result.set(id, item)
            if (result.size >= limit) return [...result.values()]
          } finally {
            api.close(child[0])
          }
        }
      } finally {
        api.close(parent[0])
      }
    }
  signal?.throwIfAborted()
  return [...result.values()]
}

export async function registeredPrograms(signal) {
  return discover(signal, appPaths, 4096, (entry, read) => {
    const target = read(null)
    if (target && /\.exe$/i.test(target)) return { name: entry.slice(0, -4), target }
  })
}

// Walk top down. Never follow a junction or mount point to check its descendants.
function ordinaryFolder(folder, checked) {
  try {
    attributes ??= require('koffi')
      .load('kernel32.dll')
      .func('uint32_t __stdcall GetFileAttributesW(const char16_t *)')
    let prefix = folder.slice(0, 2)
    for (const part of folder.slice(3).split('\\')) {
      prefix += '\\' + part
      if (checked.has(prefix)) continue
      const flags = attributes(prefix)
      if ((flags & 0x410) !== 0x10) return false
      checked.add(prefix)
    }
    return true
  } catch {
    return false
  }
}

// Product folders may sit underneath an install base, but the base itself is too broad.
const bases = new Set([
  'users',
  'public',
  'appdata',
  'local',
  'locallow',
  'roaming',
  'program files',
  'program files (x86)',
  'programs',
  'applications',
  'apps',
  'software',
  'tools',
  'games',
  'portable',
  'shared',
  'packages',
  '软件',
  '程序',
  '应用',
  '游戏',
  '工具',
  '共享',
])
const protectedTrees = new Set([
  'windows',
  'windows.old',
  'system32',
  'syswow64',
  'system volume information',
  '$recycle.bin',
  'common files',
  'package cache',
  'programdata',
  'temp',
  'downloads',
  'desktop',
  'documents',
  'pictures',
  'videos',
  '下载',
  '桌面',
  '文档',
  '图片',
  '视频',
])

export async function installedFolders(signal) {
  const excluded = [
    env.USERPROFILE,
    env.APPDATA,
    env.LOCALAPPDATA,
    env.ProgramFiles,
    env.ProgramW6432,
    env['ProgramFiles(x86)'],
  ]
    .filter(Boolean)
    .map(key)
  const privateTrees = [
    env.SystemRoot,
    env.windir,
    env.PUBLIC,
    env.ProgramData,
    env.TEMP,
    env.TMP,
    env.OneDrive,
    env.OneDriveConsumer,
    env.OneDriveCommercial,
    env.CommonProgramFiles,
    env['CommonProgramFiles(x86)'],
    env.CommonProgramW6432,
  ]
    .filter(Boolean)
    .map(key)
    .concat(personalFolders)
  const checked = new Set()
  return discover(signal, uninstall, 512, (_entry, read) => {
    const name = read('DisplayName')
    if (!name || name.length > 200 || /[\p{Cc}\\]|:\/|^\/|\/\//u.test(name)) return
    const root = read('InstallLocation')?.replace(/\\+$/, '')
    if (!root || root.length <= 2 || root.length > 1024) return
    const id = key(root)
    if (
      excluded.some((base) => within(base, id)) ||
      privateTrees.some((base) => within(base, id) || within(id, base))
    )
      return
    const parts = id.slice(3).split('\\')
    if (parts.length > 24 || bases.has(parts.at(-1))) return
    if (parts.some((part) => protectedTrees.has(part) || /~\d+$|\.exe$/i.test(part))) return
    if (parts[0] === 'users' && (!env.USERPROFILE || !within(id, key(env.USERPROFILE)))) return
    if (parts.length === 1 && !name.toLowerCase().includes(parts[0])) return
    if (ordinaryFolder(root, checked)) return { root, name }
  })
}
