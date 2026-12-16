import { createHash } from 'node:crypto'
import { lstat, open, unlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { parseBuffer } from 'music-metadata'
import { audioTypes, isDirectPath, openAudio } from '../components/music/local-files.mjs'

const maxBytes = 8 * 1024 * 1024
const windows = process.platform === 'win32'
const driveType = windows
  ? createRequire(import.meta.url)('koffi')
      .load('kernel32.dll')
      .func('uint32_t __stdcall GetDriveTypeW(const char16_t *root)')
  : null
const id = (s) => createHash('sha256').update(s).digest('hex')
const key = (s) => (windows ? s.toLowerCase() : s)
function label(value, fallback) {
  if (
    typeof value !== 'string' ||
    value.length > 512 ||
    /\p{Cc}|\\|:\/|^\/|\/\//u.test(value.trim())
  )
    return fallback
  return value.trim() || fallback
}

class InvalidInput extends Error {}

// Reject network/device names before any filesystem call, including drive-relative paths and ADS.
function localPath(value, dir = process.cwd()) {
  if (!value || /\p{Cc}/u.test(value) || /^[\\/]{2}/.test(value)) return
  const relative = windows ? value.replace(/^[a-z]:[\\/]/i, '') : value
  if (relative.includes(':') || (!windows && relative.includes('\\'))) return
  if (
    windows &&
    relative
      .split(/[\\/]/)
      .some(
        (part) =>
          !['.', '..'].includes(part) &&
          (/[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)),
      )
  )
    return
  const file = path.resolve(dir, value)
  if (windows && !/^[a-z]:\\/i.test(file)) return
  return file
}

function inside(root, file) {
  const rel = path.relative(root, file)
  return rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`)
}

// Walk top down so even a junction that points to a remote share is rejected before traversing it.
async function checkPath(file, directory) {
  const { root } = path.parse(file)
  if (windows && ![2, 3].includes(driveType(root))) throw new InvalidInput('请使用本机磁盘')
  let current = root
  for (const part of file.slice(root.length).split(path.sep)) {
    current = path.join(current, part)
    const info = await lstat(current)
    if (current === file && !directory ? !info.isFile() : !info.isDirectory())
      throw new InvalidInput('仅支持普通文件和目录，请勿使用链接')
  }
  if (!(await isDirectPath(file))) throw new InvalidInput('路径已重定向')
}

async function fingerprint(file, buffer) {
  await checkPath(file, false)
  const handle = await openAudio(file)
  try {
    const before = await handle.stat({ bigint: true })
    const size = Number(before.size)
    if (!Number.isSafeInteger(size) || size <= 0) return
    const md5 = createHash('md5')
    const sha = createHash('sha256')
    // Read tags from a bounded prefix. Artwork and malformed tags must not dominate memory use.
    let offset = 0
    let tags
    while (offset < size) {
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, size - offset),
        offset,
      )
      if (!bytesRead) return
      const chunk = buffer.subarray(0, bytesRead)
      md5.update(chunk)
      sha.update(chunk)
      if (!offset) {
        const metadata = await parseBuffer(
          chunk,
          { path: file, size },
          {
            skipCovers: true,
            maxMemoryAllocation: 1024 * 1024,
          },
        ).catch(() => null)
        tags = metadata?.common
      }
      offset += bytesRead
    }
    const after = await handle.stat({ bigint: true })
    if (after.size !== before.size || after.mtimeNs !== before.mtimeNs) return
    return {
      id: sha.digest('hex'),
      title: label(tags?.title, path.parse(file).name || '未知曲目'),
      artist: label(tags?.artist, '未知艺人'),
      fileName: path.basename(file),
      size,
      md5: md5.digest('hex'),
    }
  } finally {
    await handle.close()
  }
}

async function* entries(handle) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let remaining = maxBytes
  let tail = ''
  for await (const chunk of handle.createReadStream({ autoClose: false })) {
    remaining -= chunk.length
    if (remaining < 0) throw new InvalidInput('输入歌单超过 8 MiB')
    const lines = (tail + decoder.decode(chunk, { stream: true })).split(/[\r\n]+/)
    tail = lines.pop()
    if (tail.length > 32768) throw new InvalidInput('歌单行过长')
    yield* lines
  }
  yield tail + decoder.decode()
}

async function convert(input, output, roots) {
  const name = path.parse(input).name
  if (!label(name)) throw new InvalidInput('请设置有效的歌单文件名')
  const header = { format: 'fitbay.music.playlist', version: 1, id: id(key(input)), name }
  const source = await open(input, 'r')
  let target
  let count = 0
  let missing = 0
  let remaining = maxBytes
  const cache = new Map()
  const buffer = Buffer.allocUnsafe(256 * 1024)
  async function append(value) {
    remaining -= Buffer.byteLength(value)
    if (remaining < 0) throw new InvalidInput('手机清单超过 8 MiB，请拆分歌单')
    await target.writeFile(value)
  }
  try {
    target = await open(output, 'wx', 0o600)
    await append(`${JSON.stringify(header).slice(0, -1)},"tracks":[`)
    for await (const raw of entries(source)) {
      const entry = raw.trim()
      if (!entry || entry.startsWith('#')) continue
      if (count >= 10000) throw new InvalidInput('歌单超过 10000 项，请拆分歌单')
      const file = localPath(entry, path.dirname(input))
      const supported =
        file &&
        Object.hasOwn(audioTypes, path.extname(file).toLowerCase()) &&
        path.basename(file).length <= 512
      const identity = key(file || entry)
      let row = cache.get(identity)
      if (!row) {
        let title = '不可用曲目'
        if (supported && roots.some((root) => inside(root, file))) {
          try {
            row = await fingerprint(file, buffer)
          } catch (error) {
            // Keep a useful label for vanished local files without exposing denied targets.
            if (error.code === 'ENOENT') title = path.parse(file).name || title
          }
        }
        row ??= {
          id: id(`missing:${identity}`),
          title,
          artist: '未知艺人',
          fileName: null,
          size: null,
          md5: null,
        }
        cache.set(identity, row)
      }
      if (!row.md5) missing++
      await append((count ? ',' : '') + JSON.stringify(row))
      count++
    }
    if (!count) throw new InvalidInput('歌单没有任何曲目')
    await append(']}\n')
    await target.close()
    console.log('已导出 %d 项，其中 %d 项缺失或未授权。', count, missing)
  } catch (error) {
    if (target) {
      await target.close()
      await unlink(output)
    }
    throw error
  } finally {
    await source.close()
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { root: { type: 'string', multiple: true } },
  })
  if (positionals.length !== 2 || !values.root?.length) {
    throw new InvalidInput(
      '用法：node scripts/export-mobile-playlist.mjs 输入.m3u8 输出.fitbay.json --root 曲库目录 [--root 其他目录]',
    )
  }
  const input = localPath(positionals[0])
  const output = localPath(positionals[1])
  const roots = values.root.map((value) => localPath(value))
  if (
    !input ||
    !/\.m3u8?$/i.test(input) ||
    !output ||
    !/\.fitbay\.json$/i.test(output) ||
    roots.some((root) => !root)
  )
    throw new InvalidInput('请检查本机曲库目录、输入歌单与 .fitbay.json 输出路径')
  await checkPath(input, false)
  await checkPath(path.dirname(output), true)
  for (const root of roots) await checkPath(root, true)
  await convert(input, output, roots)
}

main().catch((error) => {
  if (error instanceof InvalidInput) console.error(error.message)
  else if (error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') console.error('请使用 UTF-8 歌单')
  else if (error.code === 'EEXIST') console.error('输出已存在，请指定新文件名')
  else console.error('无法导出，请检查文件、目录和访问权限')
  process.exitCode = 1
})
