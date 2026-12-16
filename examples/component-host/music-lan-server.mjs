import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { lstat, open, realpath } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { isIPv4 } from 'node:net'
import path from 'node:path'

const chunkSize = 262144
const maxNonces = 262144 // Match the phone's combined request and response budget.
const maxChunks = 122880 // Reserve room for pairing and retries. At most 30 GiB of audio.
const maxManifest = 8 * 1024 * 1024
const lifetime = 30 * 60 * 1000
const windows = process.platform === 'win32'
const driveType = windows
  ? createRequire(import.meta.url)('koffi')
      .load('kernel32.dll')
      .func('uint32_t __stdcall GetDriveTypeW(const char16_t *root)')
  : null

function privateAddress(address) {
  if (!isIPv4(address)) return false
  const [a, b] = address.split('.').map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

function label(value, fallback) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 512 ||
    /[\p{Cc}\\]|:\/|^\/|\/\//u.test(value.trim())
  )
    return fallback
  return value.trim()
}

const identity = (info) => [info.dev, info.ino, info.birthtimeNs].join(':')
const version = (info) => [identity(info), info.size, info.mtimeNs, info.ctimeNs].join(':')
const hashBlock = (data) => createHash('sha256').update(data).digest()
const unavailable = () => Error('音频不可用')

// Never accept paths from a client. Walk the desktop selection top-down before opening it,
// rejecting junctions, alternate data streams, mapped network disks and device paths.
async function withAudio(file, expected, action) {
  if (
    typeof file !== 'string' ||
    file.length > 4096 ||
    !path.isAbsolute(file) ||
    /^[\\/]{2}|\p{Cc}/u.test(file) ||
    !/\.(mp3|m4a|wav|flac)$/i.test(file)
  )
    throw unavailable()
  const root = path.parse(file).root
  if (windows && (!/^[a-z]:[\\/]$/i.test(root) || ![2, 3].includes(driveType(root))))
    throw unavailable()
  const parts = file.slice(root.length).split(/[\\/]/)
  let current = root
  let entry
  for (const [index, part] of parts.entries()) {
    if (!part || /:|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
      throw unavailable()
    current = path.join(current, part)
    entry = await lstat(current, { bigint: true })
    if (index === parts.length - 1 ? !entry.isFile() : !entry.isDirectory()) throw unavailable()
  }
  if (!entry?.ino || entry.size <= 0n || (expected != null && expected !== identity(entry)))
    throw unavailable()
  const handle = await open(current, 'r')
  try {
    const info = await handle.stat({ bigint: true })
    const actual = await realpath(current)
    if (
      !info.isFile() ||
      version(entry) !== version(info) ||
      (windows ? actual.toLowerCase() !== current.toLowerCase() : actual !== current)
    )
      throw unavailable()
    const result = await action(handle, info)
    if (version(await handle.stat({ bigint: true })) !== version(info)) throw unavailable()
    return result
  } finally {
    await handle.close()
  }
}

async function readBlock(handle, buffer, size, offset, checkActive) {
  const length = Math.min(chunkSize, size - offset)
  let read = 0
  while (read < length) {
    checkActive()
    const { bytesRead } = await handle.read(buffer, read, length - read, offset + read)
    if (!bytesRead) throw unavailable()
    read += bytesRead
  }
  return buffer.subarray(0, length)
}

class ShareLimit extends Error {}

async function snapshot(playlist, signal) {
  if (
    typeof playlist?.id !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(playlist.id) ||
    !Array.isArray(playlist.tracks) ||
    !playlist.tracks.length ||
    playlist.tracks.length > 10000
  )
    throw Error('请分享 1 至 10000 首曲目')
  const header = {
    format: 'fitbay.music.playlist',
    version: 1,
    id: playlist.id,
    name: label(playlist.name, '我的歌单'),
  }
  const lines = [Buffer.from(`${JSON.stringify(header).slice(0, -1)},"tracks":[`)]
  let bytes = lines[0].length + 2
  const files = new Map()
  const cache = new Map()
  const scratch = Buffer.allocUnsafe(chunkSize)
  let total = 0
  let chunks = 0

  const checkActive = () => signal?.throwIfAborted()
  async function fingerprint({ file, fileIdentity }) {
    const known = cache.get(file)
    if (known)
      return fileIdentity == null || known.identity === fileIdentity ? known.metadata : null
    const audio = await withAudio(file, fileIdentity, async (handle, info) => {
      const size = Number(info.size)
      const count = Math.ceil(size / chunkSize)
      if (count > maxChunks - chunks) throw new ShareLimit('所选音频过多，请拆分共享')
      const blocks = Buffer.allocUnsafe(count * 32)
      const md5 = createHash('md5')
      const sha = createHash('sha256')
      for (let i = 0; i < count; i++) {
        const block = await readBlock(handle, scratch, size, i * chunkSize, checkActive)
        sha.update(block)
        md5.update(block)
        hashBlock(block).copy(blocks, i * 32)
      }
      const metadata = {
        id: sha.digest('hex'),
        size,
        md5: md5.digest('hex'),
        fileName: path.basename(file),
      }
      return { metadata, file, identity: identity(info), version: version(info), blocks }
    })
    const { id, size } = audio.metadata
    if (!files.has(id)) {
      files.set(id, audio)
      total += size
      chunks += audio.blocks.length / 32
    }
    cache.set(file, { identity: audio.identity, metadata: audio.metadata })
    return audio.metadata
  }

  for (const [index, track] of playlist.tracks.entries()) {
    signal?.throwIfAborted()
    const metadata = track?.file
      ? await fingerprint(track).catch((error) => {
          signal?.throwIfAborted()
          if (error instanceof ShareLimit) throw error
          return null
        })
      : null
    const row = {
      ...(metadata ?? { id: `missing_${index}`, size: null, md5: null, fileName: null }),
      title: label(track?.title, '未知曲目'),
      artist: label(track?.artist, '未知艺人'),
    }
    const line = Buffer.from((index ? ',' : '') + JSON.stringify(row))
    bytes += line.length
    if (bytes > maxManifest) throw new ShareLimit('清单超过 8 MiB，请拆分共享')
    lines.push(line)
  }
  lines.push(Buffer.from(']}'))
  return {
    files,
    manifest: Buffer.concat(lines, bytes),
    size: total,
    count: playlist.tracks.length,
  }
}

async function readChunk(files, id, offset, checkActive) {
  const audio = files.get(id)
  if (
    !audio ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset % chunkSize ||
    offset >= audio.metadata.size
  )
    throw unavailable()
  return withAudio(audio.file, audio.identity, async (handle, info) => {
    if (version(info) !== audio.version) throw unavailable()
    const data = await readBlock(
      handle,
      Buffer.allocUnsafe(chunkSize),
      audio.metadata.size,
      offset,
      checkActive,
    )
    const start = (offset / chunkSize) * 32
    if (!hashBlock(data).equals(audio.blocks.subarray(start, start + 32))) throw unavailable()
    return data
  })
}

const decoder = new TextDecoder('utf-8', { fatal: true })
async function readRequest(req, key, seen) {
  const body = Buffer.allocUnsafe(4096)
  let size = 0
  for await (const bytes of req) {
    if (size + bytes.length > body.length) throw Error()
    bytes.copy(body, size)
    size += bytes.length
  }
  if (size < 29) throw Error()
  const iv = body.subarray(0, 12)
  const nonce = iv.toString('hex')
  if (seen.has(nonce)) throw Error()
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAAD(Buffer.from('fitbay-music-v1/request'))
  decipher.setAuthTag(body.subarray(size - 16, size))
  const plain = decipher.update(body.subarray(12, size - 16))
  decipher.final()
  seen.add(nonce)
  return { message: JSON.parse(decoder.decode(plain)), nonce }
}

function respond(res, key, nonce, plain, seen) {
  const iv = randomBytes(12)
  const responseNonce = iv.toString('hex')
  if (seen.has(responseNonce)) throw Error()
  seen.add(responseNonce)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(`fitbay-music-v1/response/${nonce}`))
  const encrypted = cipher.update(plain)
  cipher.final()
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'no-store',
    'Content-Length': encrypted.length + 28,
  })
  res.write(iv)
  res.write(encrypted)
  res.end(cipher.getAuthTag())
}

export async function startMusicShare({
  address,
  playlist,
  allowLoopback = false,
  onChange,
  signal,
}) {
  const loopback = allowLoopback === true && address === '127.0.0.1'
  if (!loopback && !privateAddress(address)) throw Error('请选择本机的私网 IPv4 地址')
  signal?.throwIfAborted()
  const { files, manifest, count, size } = await snapshot(playlist, signal)
  signal?.throwIfAborted()
  const key = randomBytes(32)
  const seen = new Set()
  const expiresAt = Date.now() + lifetime
  let status = 'waiting'
  let device, code, timer
  function change(next) {
    status = next
    try {
      onChange?.()
    } catch {
      /* A closed host window cannot affect authorization. */
    }
  }

  function close() {
    if (status === 'closed') return
    clearTimeout(timer)
    signal?.removeEventListener('abort', close)
    server.close()
    server.closeAllConnections()
    files.clear()
    seen.clear()
    key.fill(0)
    manifest.fill(0)
    code = device = undefined
    change('closed')
  }
  function checkActive() {
    if (Date.now() >= expiresAt) close()
    if (status === 'closed') throw Error('共享已停止')
  }
  function approve(value) {
    checkActive()
    if (status !== 'pending' || value !== code) throw Error('请重新核对配对码')
    change('ready')
  }
  function deny() {
    checkActive()
    if (status !== 'pending') throw Error('没有待确认的设备')
    clearTimeout(timer)
    timer = setTimeout(close, Math.min(10_000, expiresAt - Date.now()))
    timer.unref()
    change('denied')
  }

  async function handle(message) {
    if (typeof message?.device !== 'string' || !/^[a-f0-9]{32}$/.test(message.device)) throw Error()
    const fields = Object.keys(message).length
    if (
      message.op === 'pair' &&
      fields === 3 &&
      typeof message.code === 'string' &&
      /^\d{6}$/.test(message.code)
    ) {
      if (status === 'waiting') {
        device = message.device
        code = message.code
        change('pending')
      }
      const paired = device === message.device && code === message.code
      return Buffer.from(JSON.stringify({ status: paired ? status : 'denied' }))
    }
    if (status !== 'ready' || message.device !== device) throw Error()
    if (message.op === 'manifest' && fields === 2) return manifest
    if (message.op === 'chunk' && fields === 4)
      return readChunk(files, message.id, message.offset, checkActive)
    throw Error()
  }

  // Bound the work queue, replay window and simultaneous encrypted response buffers.
  let active = 0
  let allowance = 128
  let renewed = Date.now()
  const server = createServer(
    {
      maxHeaderSize: 8192,
      headersTimeout: 5000,
      requestTimeout: 10000,
      connectionsCheckingInterval: 1000,
      keepAliveTimeout: 3000,
    },
    async (req, res) => {
      const now = Date.now()
      if (now - renewed >= 1000) {
        renewed = now
        allowance = 128
      }
      try {
        checkActive()
        if (seen.size >= maxNonces - 3) {
          close()
          return
        }
        if (
          active >= 2 ||
          allowance <= 0 ||
          req.method !== 'POST' ||
          req.url !== '/v1/sync' ||
          Number(req.headers['content-length']) > 4096 ||
          !(loopback
            ? req.socket.remoteAddress === '127.0.0.1'
            : privateAddress(req.socket.remoteAddress))
        )
          throw Error()
        allowance--
        active++
        res.once('close', () => {
          active--
        })
        const { message, nonce } = await readRequest(req, key, seen)
        checkActive()
        const data = await handle(message)
        checkActive()
        if (!res.destroyed) respond(res, key, nonce, data, seen)
      } catch {
        if (!res.headersSent && !res.destroyed)
          res
            .writeHead(403, {
              'Cache-Control': 'no-store',
              'Content-Length': 0,
              Connection: 'close',
            })
            .end()
      }
    },
  )
  server.maxConnections = 8
  server.setTimeout(10000, (socket) => socket.destroy())
  await new Promise((resolve, reject) => {
    const failed = () => reject(Error('无法启动共享，请检查本机网络'))
    server.once('error', failed)
    server.listen({ host: address, port: 0, exclusive: true }, () => {
      server.off('error', failed)
      resolve()
    })
  })
  server.on('error', close)
  const { port } = server.address()
  if (signal?.aborted || port < 1024) {
    close()
    throw Error('共享未启动')
  }
  timer = setTimeout(close, lifetime)
  timer.unref()
  signal?.addEventListener('abort', close, { once: true })
  return {
    get link() {
      if (status === 'closed') return ''
      return `fitbaymusic://pair?v=1&host=${address}&port=${port}#${key.toString('hex')}`
    },
    state: () => ({ status, ...(status === 'pending' ? { code } : {}), count, size, expiresAt }),
    approve,
    deny,
    close,
  }
}
