import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, link, mkdir, open, realpath, rename, unlink } from 'node:fs/promises'

export const promptExtension = /\.(md|txt)$/i
// A substituted drive has its own lifetime. Keep its letter in preferences but
// compare resolved paths on the underlying volume to reject redirected children.
export async function checkedDiskPath(root, relative) {
  if (
    !path.isAbsolute(root) ||
    typeof relative !== 'string' ||
    path.isAbsolute(relative) ||
    (relative !== '' &&
      relative
        .split(/[\\/]/)
        .some(
          (part) =>
            !part ||
            part === '.' ||
            part === '..' ||
            part.includes(':') ||
            part.includes(String.fromCharCode(0)),
        ))
  )
    throw Error('FILE_UNAVAILABLE')
  const drive = path.parse(root).root
  const expected = path.join(await realpath(drive), path.relative(drive, root), relative)
  const file = path.join(root, relative)
  if ((await realpath(file)) !== expected) throw Error('FILE_UNAVAILABLE')
  return file
}
export async function promptPath(root, relative) {
  if (!promptExtension.test(relative)) throw Error('FILE_UNAVAILABLE')
  return checkedDiskPath(root, relative)
}
// An unrelated HTML document may share the same stem (including Markdown and TXT siblings).
export async function visualSidecar(root, name, directory) {
  const source = await promptPath(root, name)
  const owner = Buffer.from(path.basename(name)).toString('base64url')
  const marker = '<!-- FitBay Archify ' + owner + ' '
  const parsed = path.parse(source)
  const dir = directory || parsed.dir
  let available
  for (const leaf of [parsed.name + '.html', parsed.base + '.fitbay.html']) {
    const file = path.join(dir, leaf)
    let handle
    try {
      await checkedDiskPath(directory || root, path.relative(directory || root, file))
      handle = await open(file, 'r')
      const header = Buffer.alloc(1024)
      const { bytesRead } = await handle.read(header, 0, header.length, 0)
      const first = header.toString('utf8', 0, bytesRead).split('\n', 1)[0]
      if (first.startsWith(marker) && /^[a-f0-9]{64} -->$/.test(first.slice(marker.length))) {
        const info = await handle.stat({ bigint: true })
        return {
          file,
          marker,
          revision: first.slice(marker.length, -4),
          stamp: [info.ino, info.size, info.mtimeNs].join('/'),
        }
      }
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      available ??= file
    } finally {
      await handle?.close()
    }
  }
  return { file: available, marker, revision: '' }
}
export async function publishExclusive(source, target) {
  try {
    await link(source, target)
  } catch (e) {
    if (!['ENOSYS', 'ENOTSUP', 'EPERM', 'EXDEV', 'EINVAL', 'EOPNOTSUPP'].includes(e.code)) throw e
    await copyFile(source, target, constants.COPYFILE_EXCL)
  }
}
export async function readPrompt(root, relative) {
  return readSource(root, relative, false)
}
async function readSource(root, relative, pinned) {
  const handle = await open(await promptPath(root, relative), 'r')
  try {
    const stat = await handle.stat()
    if (pinned && stat.nlink !== 1) throw Error('FILE_UNAVAILABLE')
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw Error('仅支持 4 MiB 以内的 UTF-8 文本')
    const bytes = await handle.readFile()
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (pinned) return { text }
    return {
      text,
      bom: bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191])),
      revision: createHash('sha256').update(bytes).digest('hex'),
    }
  } finally {
    await handle.close()
  }
}
export async function atomicWrite(file, contents, beforeReplace) {
  const temp = file + '.' + randomUUID() + '.tmp'
  await writeTemp()
  async function writeTemp() {
    const handle = await open(temp, 'wx')
    try {
      try {
        await handle.writeFile(contents)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await beforeReplace?.()
      await rename(temp, file)
    } finally {
      await unlink(temp).catch(() => {})
    }
  }
}
function validActionPath(root, relative) {
  if (typeof root !== 'string' || typeof relative !== 'string' || !promptExtension.test(relative))
    return false
  const drive = path.parse(root).root
  if (process.platform === 'win32' ? !/^[a-z]:[\\/]$/i.test(drive) : drive !== '/') return false
  const base = root.slice(drive.length).replace(/[\\/]$/, '')
  const parts = (base ? `${base}/${relative}` : relative).split(/[\\/]/)
  return parts.every(
    (part) =>
      part &&
      !/[. ]$/.test(part) &&
      !/[<>:"|?*]/.test(part) &&
      !part.includes(String.fromCharCode(0)) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9]) *(?:\.|$)/i.test(part),
  )
}

export function actionCatalogue(profile) {
  const file = path.join(profile, 'prompt-library', 'actions.json')
  async function load() {
    try {
      await checkedDiskPath(profile, 'prompt-library')
      const handle = await open(await checkedDiskPath(profile, 'prompt-library/actions.json'), 'r')
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.nlink !== 1) throw Error()
        const rows = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await handle.readFile()),
        )
        if (!Array.isArray(rows)) throw Error()
        const ids = new Set()
        for (const row of rows) {
          if (
            typeof row?.id !== 'string' ||
            !row.id.trim() ||
            ids.has(row.id) ||
            typeof row.displayName !== 'string' ||
            !row.displayName.trim() ||
            row.displayName.length > 100 ||
            !['text', 'image'].includes(row.inputType) ||
            !validActionPath(row.root, row.relative)
          )
            throw Error()
          ids.add(row.id)
        }
        return rows
      } finally {
        await handle.close()
      }
    } catch (e) {
      if (e.code === 'ENOENT') return []
      throw Error('INDEX_UNAVAILABLE')
    }
  }
  let pending = Promise.resolve()
  return {
    load,
    pin(root, relative, displayName, inputType) {
      const work = pending.then(async () => {
        if (
          typeof displayName !== 'string' ||
          !displayName.trim() ||
          displayName.length > 100 ||
          !['text', 'image'].includes(inputType)
        )
          throw Error('动作名称或输入类型无效')
        if (!validActionPath(root, relative)) throw Error('FILE_UNAVAILABLE')
        await readSource(root, relative, true)
        const rows = await load()
        const previous = rows.find((r) => r.root === root && r.relative === relative)
        if (previous) Object.assign(previous, { displayName: displayName.trim(), inputType })
        else
          rows.push({
            id: randomUUID(),
            displayName: displayName.trim(),
            inputType,
            root,
            relative,
          })
        await mkdir(path.dirname(file), { recursive: true })
        await checkedDiskPath(profile, 'prompt-library')
        await atomicWrite(file, JSON.stringify(rows))
      })
      pending = work.catch(() => {})
      return work
    },
  }
}
// Legacy callers may still pass installed. The shared catalogue outlives the editor.
export function createPromptActionReader({ profile }) {
  const catalog = actionCatalogue(profile)
  const info = ({ id, displayName, inputType }) => ({ id, displayName, inputType })
  async function query(fn) {
    try {
      return await fn(await catalog.load())
    } catch (e) {
      return {
        ok: false,
        error: e.message === 'INDEX_UNAVAILABLE' ? e.message : 'FILE_UNAVAILABLE',
      }
    }
  }
  return {
    listActions: () => query((rows) => ({ ok: true, actions: rows.map(info) })),
    resolveAction: (id) =>
      query(async (rows) => {
        const row = rows.find((r) => r.id === id)
        if (!row) return { ok: false, error: 'ACTION_NOT_FOUND' }
        const { text: template } = await readSource(row.root, row.relative, true)
        return { ok: true, action: { ...info(row), template } }
      }),
  }
}
