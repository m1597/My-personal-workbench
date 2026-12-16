import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { scanPrograms } from './launcher-scan.mjs'
import {
  installedFolders,
  localDrive,
  registeredPrograms,
  windowsSources,
} from './launcher-windows.mjs'
import { watchPrograms } from './launcher-watch.mjs'

const norm = (s) => s.normalize('NFKC').toLowerCase()
const compact = (s) => norm(s).replace(/[\s._()·-]+/gu, '')
const key = (file) => (process.platform === 'win32' ? file.toLowerCase() : file)
const exe = (file) => typeof file === 'string' && /\.exe$/i.test(file)
const basename = (file) => path.basename(file).slice(0, -4)
const below = (file, root) => {
  const rel = path.relative(root, file)
  return !!rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}
async function identity(file, directory = false) {
  if (!localDrive(file) || !path.isAbsolute(file)) return
  const normalized = path.resolve(file)
  if (normalized === path.parse(normalized).root) return
  try {
    if (path.relative(normalized, await realpath(normalized)) !== '') return
    const stat = await lstat(normalized, { bigint: true })
    if (directory ? stat.isDirectory() : stat.isFile())
      return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
  } catch {
    return
  }
}
export const validLauncherRoot = async (root) => !!(await identity(root, true))
async function checkedRoots(roots, signal) {
  const valid = []
  for (const root of roots) {
    signal.throwIfAborted()
    if (await validLauncherRoot(root)) valid.push(root)
  }
  return valid
}
function label(name) {
  const initials = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .match(/\b[a-z0-9]/gi)
    ?.join('')
    .toLowerCase()
  return { name, flat: compact(name), initials }
}
function score(entry, needle, words, product) {
  if (!needle) return 6
  let best = 10
  for (const { flat, initials } of entry.aliases) {
    if (flat === needle) return 0
    if (flat.startsWith(needle)) best = Math.min(best, 1)
    else if (initials === needle) best = Math.min(best, 2)
    else if (flat.includes(needle)) best = Math.min(best, 3)
  }
  if (best < 10) return best
  if (entry.context.includes(needle) || product?.flat.includes(needle)) return 4
  return words.length > 1 &&
    words.every(
      (w) =>
        entry.context.includes(w) ||
        product?.flat.includes(w) ||
        entry.aliases.some((a) => a.flat.includes(w)),
    )
    ? 5
    : 10
}

const compareNames = new Intl.Collator('zh-CN').compare
function compare(entry, weight, other) {
  return (
    weight - other.weight ||
    compareNames(entry.name, other.entry.name) ||
    entry.file.localeCompare(other.entry.file)
  )
}

// Keep only visible candidates. A stronger alias may still displace an earlier hit.
function shortlist(limit, files) {
  const best = []
  const ranked = new Map()
  let overflow = false
  return {
    best,
    get partial() {
      return overflow
    },
    offer(entry, weight, product) {
      const outside = best.length === limit && compare(entry, weight, best[limit - 1]) >= 0
      // Once overflow is known, avoid allocating a folded copy of every losing Windows path.
      if (outside && overflow && !files.size) return
      const id = key(entry.target)
      files.delete(id)
      const current = ranked.get(id)
      if (current) {
        if (current.weight <= weight) return
        best.splice(best.indexOf(current), 1)
      } else if (best.length === limit) {
        overflow = true
        if (outside) return
        ranked.delete(best.pop().id)
      }
      let left = 0,
        right = best.length
      while (left < right) {
        const mid = (left + right) >>> 1
        if (compare(entry, weight, best[mid]) < 0) right = mid
        else left = mid + 1
      }
      const hit = { id, entry, weight, product }
      best.splice(left, 0, hit)
      ranked.set(id, hit)
    },
  }
}

// Resolve the closest registered product. Never add a search root solely to attach a label.
function productLookup(locations) {
  const folders = new Map(locations.map(({ root, name }) => [key(path.resolve(root)), label(name)]))
  if (!folders.size) return
  const cache = new Map()
  return (file) => {
    const folder = key(path.dirname(file))
    if (cache.has(folder)) return cache.get(folder)
    let dir = folder
    while (!folders.has(dir) && dir !== path.dirname(dir)) dir = path.dirname(dir)
    const product = folders.get(dir)
    if (cache.size >= 1024) cache.clear()
    cache.set(folder, product)
    return product
  }
}

// A search cancels only the previous query. Program discovery lives across keystrokes.
export function createLauncher({
  apps,
  roots,
  resolveApp,
  launch,
  reveal,
  programs = [],
  programRoots = () => [],
  registered = async () => [],
  installed = async () => [],
  clock = Date.now,
  watch = () => ({ supported: false }),
  progressive = false,
}) {
  let query, idle
  const groups = new Map()
  const sources = ['快捷方式', '软件目录', '安装目录', 'Windows 注册', '其他安装位置']
  const items = new Map()
  function stop() {
    clearTimeout(idle)
    query?.abort()
    for (const group of groups.values()) group.controller.abort()
    groups.clear()
    items.clear()
  }
  function due(group) {
    return (
      !group ||
      (!group.busy &&
        (group.dirty ||
          clock() >= group.refreshAt ||
          (group.watcher?.supported === false && clock() - group.finished >= 60000)))
    )
  }
  function needsRefresh() {
    return sources.some((source) => due(groups.get(source)))
  }
  async function checkChanges() {
    // A clean Windows profile may not have a Start Menu or Programs directory yet.
    // Probe absent roots during active searches and view polls. Never watch their parents.
    for (const pool of groups.values()) {
      if (pool.busy || pool.dirty || clock() < pool.nextProbe) continue
      pool.nextProbe = clock() + 3000
      for (const root of pool.missing ?? []) {
        if (pool.controller.signal.aborted) break
        if (await validLauncherRoot(root)) {
          pool.dirty = true
          break
        }
      }
      // A shortcut can be published before its executable. Probe exact local targets
      // in small turns; never watch or enumerate the destination directory.
      const pending = pool.pendingLinks
      if (!pending || pool.dirty) continue
      for (let i = 0; i < Math.min(16, pending.length); i++) {
        if (pool.controller.signal.aborted) break
        const target = pending[pool.cursor++ % pending.length]
        if (await identity(target)) {
          pool.dirty = true
          break
        }
      }
    }
    return needsRefresh()
  }
  function begin(source) {
    const controller = new AbortController()
    const { signal } = controller
    const pool = {
      controller,
      entries: [],
      partial: false,
      busy: true,
      dirty: false,
      refreshAt: Infinity,
      nextProbe: Infinity,
      cursor: 0,
    }
    const custom = programRoots()
    let lastContext
    const add = async (file, alias, root) => {
      signal.throwIfAborted()
      const link = /\.lnk$/i.test(file)
      let target = file,
        only = false
      if (link) {
        const resolved = resolveApp(file)
        if (resolved?.locateOnly) only = true
        else target = resolved
      }
      if (!only && !exe(target)) return
      const stamp = await identity(target)
      signal.throwIfAborted()
      if (!stamp) {
        if (link && !only && localDrive(target)) {
          pool.pendingLinks ??= []
          if (pool.pendingLinks.length < 256) pool.pendingLinks.push(target)
        }
        return
      }
      const name = alias || basename(file)
      const names = [...new Set([name, basename(target)])]
      const relative = root
        ? path.relative(root, path.dirname(file))
        : path.basename(path.dirname(file))
      const context = compact(
        [root && path.basename(root), relative, path.basename(path.dirname(target))].join(' '),
      )
      if (context !== lastContext) lastContext = context
      pool.entries.push({
        file,
        target,
        source,
        stamp,
        only,
        link,
        name,
        context: lastContext,
        aliases: names.map(label),
        root,
      })
    }
    async function scan(list, mode) {
      const valid = await checkedRoots(list, signal)
      signal.throwIfAborted()
      if (source === '软件目录' && valid.length !== list.length) pool.partial = true
      if (source !== '其他安装位置' && valid.length !== list.length) {
        pool.missing = list.filter((root) => !valid.includes(root))
        pool.nextProbe = clock() + 3000
      }
      if (valid.length) {
        pool.watcher = watch(valid.slice(0, 64), {
          mode,
          signal,
          onDirty: () => {
            pool.dirty = true
          },
        })
      }
      let remaining = 200000
      for (let i = 0; i < valid.length; i += 64) {
        if (!remaining || pool.entries.length >= 12000) {
          pool.partial = true
          break
        }
        const batch = valid.slice(i, i + 64)
        const result = await scanPrograms(batch, {
          mode,
          signal,
          budget: remaining,
          limit: 12000 - pool.entries.length,
          onBatch: async (files) => {
            for (const file of files) {
              const root = batch.find((r) => below(file, r))
              if (root) await add(file, undefined, root)
            }
          },
        })
        remaining -= result.visited
        pool.partial ||= result.partial
      }
    }
    async function collect() {
      if (source === '快捷方式') return scan(apps, 'shortcuts')
      if (source === '软件目录') return scan(custom, 'programs')
      if (source === '安装目录') return scan(programs, 'programs')
      if (source === '其他安装位置') {
        const locations = await installed(signal)
        pool.product = productLookup(locations)
        const extra = new Set()
        for (const { root } of locations) {
          if (![...programs, ...custom].some((dir) => key(dir) === key(root) || below(root, dir)))
            extra.add(root)
        }
        return scan([...extra], 'programs')
      }
      const records = await registered(signal)
      for (const { name, target } of records) if (exe(target)) await add(target, name)
    }
    pool.done = collect()
      .catch(() => {
        pool.partial = true
      })
      .finally(() => {
        pool.finished = clock()
        if (pool.pendingLinks) pool.nextProbe = pool.finished + 3000
        pool.refreshAt =
          pool.finished + (source === 'Windows 注册' || source === '其他安装位置' ? 60000 : 300000)
        pool.busy = false
      })
    return pool
  }
  async function search(q) {
    if (typeof q !== 'string' || q.length > 128) throw Error('请输入简短名称')
    clearTimeout(idle)
    query?.abort()
    query = new AbortController()
    const { signal } = query
    items.clear()
    if (groups.size) {
      await checkChanges()
      signal.throwIfAborted()
    }
    for (const source of sources) {
      const group = groups.get(source)
      if (!due(group)) continue
      group?.controller.abort()
      groups.set(source, begin(source))
    }
    const pools = [...groups.values()]
    idle = setTimeout(stop, 5 * 60_000)
    idle.unref?.()
    if (!progressive) await Promise.all(pools.map((pool) => pool.done))
    signal.throwIfAborted()
    const raw = norm(q.trim())
    const needle = compact(raw.replace(/\.(lnk|exe)$/i, ''))
    const words = raw.split(/\s+/).map(compact).filter(Boolean)
    const folders = raw ? roots() : []
    const valid = await checkedRoots(folders, signal)
    // File roots are searched by name only, never watched or added to the program index.
    const matches = new Map()
    const files = await scanPrograms(valid, {
      mode: 'files',
      signal,
      limit: 40,
      budget: 3000,
      match: (name) => norm(name).includes(raw),
      onBatch: (batch) => {
        for (const item of batch) matches.set(key(item.file), item)
      },
    })
    signal.throwIfAborted()
    const ranked = shortlist(60, matches)
    const lookup = groups.get('其他安装位置').product
    for (const pool of pools)
      for (const entry of pool.entries) {
        const product = entry.only ? undefined : lookup?.(entry.target)
        const rank = score(entry, needle, words, product)
        if (rank === 10) continue
        const weight =
          rank * 10 + (entry.only ? 5 : entry.link ? 0 : entry.source === 'Windows 注册' ? 1 : 2)
        ranked.offer(entry, weight, product)
      }
    const rows = []
    function add(entry, type, detail) {
      const id = randomUUID()
      const { name, source, target, file } = entry
      items.set(id, entry)
      const revision = target
        ? createHash('sha256')
            .update(key(target))
            .update('\0')
            .update(entry.stamp)
            .digest('base64url')
        : undefined
      rows.push({ id, name, type, source, folder: path.dirname(target ?? file), detail, revision })
    }
    for (const { entry, product } of ranked.best) {
      const details = [
        product && product.flat !== compact(entry.name) && product.name,
        entry.link && !entry.only && path.basename(entry.target),
      ].filter(Boolean)
      add(
        entry,
        entry.only ? 'file' : 'app',
        entry.only ? '带参数或非程序快捷方式，仅定位' : details.join(' · ') || undefined,
      )
    }
    for (const { file, directory } of matches.values()) {
      add(
        { file, directory, name: path.basename(file), source: '文件目录' },
        'file',
        directory ? '文件夹' : undefined,
      )
    }
    return {
      rows,
      partial:
        pools.some((pool) => pool.partial) ||
        ranked.partial ||
        files.partial ||
        valid.length !== folders.length,
      indexing: pools.some((pool) => pool.busy),
      indexed: pools.reduce((sum, pool) => sum + pool.entries.length, 0),
    }
  }
  async function open(id) {
    const item = items.get(id)
    if (!item) throw Error('结果已失效，请重新搜索')
    const { file, source, target, stamp, only, link, root } = item
    const current = await identity(file, item.directory)
    if (item !== items.get(id)) throw Error('结果已失效')
    if (!current) {
      if (target) groups.get(source).dirty = true
      throw Error('结果已失效')
    }
    if (!target) {
      if (!roots().some((dir) => below(file, dir))) throw Error('目录已移除')
      return reveal(file)
    }
    const now = link && !only ? await identity(target) : current
    if (source === '软件目录' && !programRoots().includes(root)) throw Error('软件目录已移除')
    if (item !== items.get(id)) throw Error('结果已失效')
    if (stamp !== now) {
      groups.get(source).dirty = true
      throw Error('应用已变化，请刷新')
    }
    if (only) return reveal(file)
    if (link && resolveApp(file) !== target) {
      groups.get(source).dirty = true
      throw Error('应用快捷方式已变化')
    }
    return launch(target)
  }
  return { stop, search, open, needsRefresh, checkChanges }
}
export function windowsLauncher(shell, roots, programRoots, app) {
  const { shortcuts, programs } = windowsSources(app)
  return createLauncher({
    apps: shortcuts,
    programs,
    roots,
    programRoots,
    registered: registeredPrograms,
    installed: installedFolders,
    watch: watchPrograms,
    progressive: true,
    resolveApp(link) {
      try {
        const { target, args } = shell.readShortcutLink(link)
        return args || !exe(target) ? { locateOnly: true } : target
      } catch {
        return undefined
      }
    },
    launch: async (file) => {
      if (await shell.openPath(file)) throw Error('无法启动该应用')
    },
    reveal: (file) => shell.showItemInFolder(file),
  })
}
