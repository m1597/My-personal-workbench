import { lstat, opendir } from 'node:fs/promises'
import path from 'node:path'
export async function scanNames(
  roots,
  { signal, match = () => true, limit = 128, budget = 3000 } = {},
) {
  const files = [],
    pending = [...roots]
  let partial = false
  while (pending.length) {
    signal?.throwIfAborted()
    const root = pending.shift()
    try {
      if (!(await lstat(root)).isDirectory()) {
        partial = true
        continue
      }
      for await (const entry of await opendir(root)) {
        signal?.throwIfAborted()
        if (--budget < 0) return { files, partial: true }
        const file = path.join(root, entry.name)
        if (entry.isDirectory()) pending.push(file)
        else if (entry.isFile() && match(entry.name)) {
          if (files.length >= limit) return { files, partial: true }
          files.push(file)
        }
      }
    } catch {
      signal?.throwIfAborted()
      partial = true
    }
  }
  return { files, partial }
}
