import path from 'node:path'
import { lstat, open, realpath } from 'node:fs/promises'
import { crc32 } from 'node:zlib'
import { localDrive } from './launcher-windows.mjs'

const media = {
  image: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'],
  audio: ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'],
  video: ['mp4', 'webm', 'mov', 'm4v'],
}
const text = new Set(
  'txt md csv tsv log ini json yaml yml xml html css js ts jsx tsx mjs cjs py rs go java c cpp h toml sql sh ps1 srt lrc'.split(
    ' ',
  ),
)

const maxText = 64 * 1024
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

// Extensionless images require a complete, checksummed PNG header.
function png(bytes) {
  return (
    bytes.length >= 57 &&
    bytes.subarray(0, 16).equals(pngHeader) &&
    bytes.readUInt32BE(16) > 0 &&
    bytes.readUInt32BE(20) > 0 &&
    crc32(bytes.subarray(12, 29)) === bytes.readUInt32BE(29)
  )
}

function decodeText(bytes, truncated) {
  const signature = bytes.subarray(0, 4).toString('hex')
  const invalid = '文件不是可预览的文本'
  if (/^(4d5a|5a4d|25504446|fffe0000|0000feff)/.test(signature)) throw Error(invalid)
  const encodings = signature.startsWith('fffe')
    ? ['utf-16le']
    : signature.startsWith('feff')
      ? ['utf-16be']
      : signature.startsWith('efbbbf')
        ? ['utf-8']
        : ['utf-8', 'gb18030']
  for (const encoding of encodings) {
    let content
    try {
      // Streaming suppresses an incomplete final character only at our byte limit.
      content = new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: truncated })
    } catch {
      continue
    }
    if (/[^\t\n\r\f\P{Cc}]/u.test(content)) throw Error(invalid)
    // GB18030 accepts many arbitrary byte pairs. Require evidence of Chinese text.
    if (encoding === 'gb18030' && !/\p{Script=Han}/u.test(content)) continue
    return content
  }
  throw Error(invalid)
}

async function localInfo(file) {
  if (!localDrive(file) || file.slice(path.parse(file).root.length).includes(':'))
    throw Error('请选择本地文件')
  // Reject parent junctions before accessing their children.
  let parent = path.parse(file).root
  for (const part of file.slice(parent.length).split(path.sep).slice(0, -1)) {
    parent = path.join(parent, part)
    if (!(await lstat(parent)).isDirectory()) throw Error('不支持预览目录或链接')
  }
  const info = await lstat(file, { bigint: true })
  if (!info.isFile() || path.relative(file, await realpath(file)) !== '')
    throw Error('不支持预览目录或链接')
  return info
}

export async function readPreview(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || /^[\\/]{2}/.test(file))
    throw Error('请选择本地文件')
  file = path.normalize(file)
  const info = await localInfo(file)
  const name = path.basename(file)
  const ext = path.extname(name).slice(1).toLowerCase()
  const same = (now) =>
    now.isFile() &&
    now.dev === info.dev &&
    now.ino === info.ino &&
    now.size === info.size &&
    now.mtimeNs === info.mtimeNs &&
    now.ctimeNs === info.ctimeNs
  async function isCurrent() {
    try {
      return same(await localInfo(file))
    } catch {
      return false
    }
  }
  function asset(kind, ext) {
    if (kind === 'image' && info.size > 32 * 1024 * 1024) throw Error('图片超过 32 MiB')
    return { name, kind, ext, isCurrent }
  }
  for (const [kind, extensions] of Object.entries(media)) {
    if (extensions.includes(ext)) return asset(kind, ext)
  }
  if (ext && !text.has(ext)) throw Error('暂不支持此格式，可预览图片、文本及常用音视频')
  const handle = await open(file, 'r')
  try {
    if (!same(await handle.stat({ bigint: true }))) throw Error('文件已变化，请重新预览')
    const limit = Math.min(maxText, Number(info.size))
    const buffer = Buffer.alloc(limit)
    const { bytesRead } = await handle.read(buffer, 0, limit, 0)
    if (bytesRead !== limit || !(await isCurrent())) throw Error('文件已变化，请重新预览')
    if (!ext && png(buffer)) return asset('image', 'png')
    const truncated = info.size > limit
    return { name, kind: 'text', text: decodeText(buffer, truncated), truncated }
  } finally {
    await handle.close()
  }
}
