import { watch } from 'node:fs'
import { win32 } from 'node:path'

const cache =
  /(?:^|[\\/])(?:\.git|\.hg|\.svn|\.cache|node_modules|__pycache__|cache|code cache|gpucache|cachestorage|crashpad|crashdumps|logs)(?:[\\/]|$)/i
const ordinary =
  /\.(?:tmp|log|txt|md|json|xml|ini|bak|db|sqlite|docx?|xlsx?|pptx?|pdf|csv|png|jpe?g|mp[34]|zip|dll|pdb)$/i

function relevant(event, filename, mode) {
  if (!filename) return true
  const name = String(filename)
  if (cache.test(name)) return false
  if (/\.lnk$/i.test(name)) return true
  if (/\.exe$/i.test(name)) return mode === 'programs'
  // A rename can describe an entire directory, including version names such as app-1.2.3.
  return event === 'rename' && !ordinary.test(name)
}

export function watchPrograms(roots, { signal, mode, onDirty, observe = watch }) {
  if (signal.aborted || (process.platform !== 'win32' && observe === watch))
    return { supported: false }

  const status = { supported: true }
  const active = new Set()
  let idle, deadline
  function clear() {
    clearTimeout(idle)
    clearTimeout(deadline)
    idle = deadline = undefined
  }
  function notify() {
    clear()
    if (!signal.aborted) onDirty()
  }
  function dirty() {
    if (signal.aborted) return
    clearTimeout(idle)
    idle = setTimeout(notify, 750)
    idle.unref()
    deadline ??= setTimeout(notify, 3000)
    deadline.unref()
  }
  function release(watcher, closed = false) {
    if (!active.delete(watcher)) return
    status.supported = false
    if (!closed) {
      try {
        watcher.close()
      } catch {
        // The underlying directory or handle may have disappeared already.
      }
    }
    dirty()
  }

  signal.addEventListener(
    'abort',
    () => {
      clear()
      status.supported = false
      for (const watcher of active) release(watcher)
    },
    { once: true },
  )

  const seen = new Set()
  for (const root of roots) {
    if (signal.aborted) break
    const key = win32.resolve(root).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    try {
      const watcher = observe(root, { recursive: true, persistent: false }, (event, name) => {
        if (active.has(watcher) && relevant(event, name, mode)) dirty()
      })
      active.add(watcher)
      watcher.on('error', () => release(watcher))
      watcher.on('close', () => release(watcher, true))
      if (signal.aborted) release(watcher)
    } catch {
      status.supported = false
    }
  }
  return status
}
