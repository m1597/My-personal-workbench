import { lstat, opendir, realpath } from 'node:fs/promises'
import path from 'node:path'

const windows = process.platform === 'win32'
const key = (file) => (windows ? file.toLowerCase() : file)
const ignored = new Set([
  '.git',
  '.hg',
  '.svn',
  '.cache',
  'node_modules',
  '__pycache__',
  'cache',
  'code cache',
  'gpucache',
  'cachestorage',
  'crashpad',
  'crashdumps',
  'logs',
])
const unwanted =
  /(?:^|[ ._-])(?:卸载|unins(?:t(?:all(?:er)?)?)?(?:\d+|\b|_)|crash[ _-]?(?:pad[_-]?handler|report(?:er|client)?|sender|uploader)|werfault)/i

function candidate(name, mode) {
  const ext = path.extname(name).toLowerCase()
  if (ext !== '.lnk' && (mode !== 'programs' || ext !== '.exe')) return false
  return !unwanted.test(name.slice(0, -4))
}

async function direct(file, directory) {
  const info = await lstat(file)
  if (directory ? !info.isDirectory() : !info.isFile()) return false
  return key(file) === key(await realpath(file))
}

async function checkRoot(root, signal) {
  let current = path.parse(root).root
  for (const part of root.slice(current.length).split(path.sep)) {
    signal?.throwIfAborted()
    current = path.join(current, part)
    if (!(await lstat(current)).isDirectory()) return false
  }
  return true
}

// One directory handle per source. Yield even for ignored entries so that a large
// non-matching directory does not consume the other sources' search budget.
async function* walk(root, roots, state, mode, signal, match) {
  const pending = new Set([root])
  for (const dir of pending) {
    pending.delete(dir)
    if (dir !== root) state.queued -= dir.length
    signal?.throwIfAborted()
    try {
      if ((dir === root && !(await checkRoot(root, signal))) || !(await direct(dir, true))) {
        state.partial = true
        continue
      }
      for await (const entry of await opendir(dir)) {
        signal?.throwIfAborted()
        let found
        const directory = entry.isDirectory()
        if (directory && (mode === 'files' || !ignored.has(entry.name.toLowerCase()))) {
          const child = path.join(dir, entry.name)
          // Explicitly selected subdirectories have a separate turn of their own.
          if (!roots.has(key(child))) {
            if (state.queued + child.length > 2 * 1024 * 1024) state.partial = true
            else {
              pending.add(child)
              state.queued += child.length
            }
          }
        }
        if (mode === 'files') {
          if ((directory || entry.isFile()) && match(entry.name)) {
            const file = path.join(dir, entry.name)
            if (await direct(file, directory).catch(() => false)) found = { file, directory }
            else state.partial = true
          }
        } else if (entry.isFile() && candidate(entry.name, mode)) {
          const file = path.join(dir, entry.name)
          if (await direct(file, false).catch(() => false)) found = file
          else state.partial = true
        }
        yield found
      }
    } catch {
      signal?.throwIfAborted()
      state.partial = true
    }
  }
}

export async function scanPrograms(
  roots,
  { signal, mode, match, onBatch, budget = 200000, limit = 12000 },
) {
  signal?.throwIfAborted()
  if (
    !Array.isArray(roots) ||
    !['shortcuts', 'programs', 'files'].includes(mode) ||
    (mode === 'files' && typeof match !== 'function') ||
    typeof onBatch !== 'function' ||
    !Number.isSafeInteger(budget) ||
    budget < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 0
  )
    throw Error('无效的应用扫描选项')
  const state = { partial: false, queued: 0 }
  const selected = new Map()
  for (const raw of roots) {
    if (
      typeof raw !== 'string' ||
      !path.isAbsolute(raw) ||
      raw.includes('\0') ||
      (windows && !/^[a-z]:[\\/][^:]+$/i.test(raw))
    ) {
      state.partial = true
      continue
    }
    const dir = path.resolve(raw)
    if (selected.has(key(dir))) continue
    if (dir === path.parse(dir).root || selected.size >= 64) {
      state.partial = true
      continue
    }
    selected.set(key(dir), dir)
  }
  const sources = new Set()
  for (const dir of selected.values()) sources.add(walk(dir, selected, state, mode, signal, match))
  let visited = 0
  let count = 0
  let batch = []
  async function flush() {
    signal?.throwIfAborted()
    if (!batch.length) return
    await onBatch(batch)
    batch = []
    signal?.throwIfAborted()
  }
  try {
    rounds: while (sources.size) {
      for (const source of sources) {
        const { done, value } = await source.next()
        signal?.throwIfAborted()
        if (done) {
          sources.delete(source)
          continue
        }
        if (visited === budget || (value && count === limit)) {
          state.partial = true
          break rounds
        }
        visited++
        if (value) {
          count++
          batch.push(value)
        }
        if (batch.length === 100 || visited % 1024 === 0) await flush()
      }
    }
    await flush()
    return { partial: state.partial, visited }
  } finally {
    for (const source of sources) await source.return()
  }
}
