import { MAX_MANIFEST_BYTES, validateManifest, type Manifest } from './manifest.ts'

export const CHUNK_SIZE = 262144
// Match the desktop's 30 GiB chunk budget and reserve IVs for pairing and retries.
const maxChunks = 122880
const maxNonces = 2 * (maxChunks + 16384)
const overhead = 12 + 16
const binary = 'application/octet-stream'
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

export type LanFile = {
  id: string
  sha256: string
  md5: string
  key: string
  fileName: string
  size: number
}
export type LanManifest = { playlist: Manifest; files: LanFile[] }
export type PairStatus = 'pending' | 'ready' | 'denied'
type Fetch = typeof import('expo/fetch').fetch
export type LanTransport = { fetch: Fetch; allowLoopbackForTests?: true }
export type LanCrypto = {
  random(size: number): Uint8Array
  seal(key: string, iv: Uint8Array, plain: Uint8Array, aad: Uint8Array): Promise<Uint8Array>
  open(key: string, packet: Uint8Array, aad: Uint8Array): Promise<Uint8Array>
  fetch?: Fetch
}
export type LanClient = ReturnType<typeof createLanClient>

function endpoint(link: string, allowLoopback = false) {
  if (typeof link !== 'string' || link.length >= 160) throw Error('配对链接格式无效')
  const match =
    /^fitbaymusic:\/\/pair\?v=1&host=((?:\d{1,3}\.){3}\d{1,3})&port=([1-9]\d{3,4})#([a-f0-9]{64})$/.exec(
      link,
    )
  if (!match?.[1] || !match[3]) throw Error('配对链接格式无效')
  const host = match[1]
  const port = Number(match[2])
  const octets = host.split('.').map(Number)
  const [a, b = 0] = octets
  if (
    octets.join('.') !== host ||
    octets.some((n) => n > 255) ||
    !(
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (allowLoopback && host === '127.0.0.1')
    ) ||
    port < 1024 ||
    port > 65535
  )
    throw Error('只支持局域网内的电脑配对链接')
  return { url: 'http://' + host + ':' + port + '/v1/sync', key: match[3] }
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('')
}

function confirmation(crypto: LanCrypto) {
  for (let i = 0; i < 16; i++) {
    const n = Number.parseInt(hex(crypto.random(3)), 16) & 0xfffff
    if (n < 1000000) return String(n).padStart(6, '0')
  }
  throw Error('生成配对码失败')
}

async function receive(
  fetch: Fetch,
  url: string,
  body: Uint8Array,
  limit: number,
  signal: AbortSignal,
) {
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    signal,
    headers: { 'Content-Type': binary, 'Accept-Encoding': 'identity' },
    body: new Uint8Array(body),
  })
  const declared = response.headers.get('content-length')
  const size = Number(declared)
  if (
    response.status !== 200 ||
    response.redirected ||
    response.url !== url ||
    response.headers.get('content-type') !== binary ||
    response.headers.has('content-encoding') ||
    String(size) !== declared ||
    !Number.isSafeInteger(size) ||
    size <= overhead ||
    size > limit + overhead ||
    !response.body
  )
    throw Error()
  const packet = new Uint8Array(size)
  const reader = response.body.getReader()
  let offset = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (signal.aborted || value.length > size - offset) throw Error()
      packet.set(value, offset)
      offset += value.length
    }
  } finally {
    reader.releaseLock()
  }
  if (offset !== size) throw Error()
  return packet
}

function parseManifest(raw: string): LanManifest {
  const data = JSON.parse(raw)
  const playlist = validateManifest(data)
  if (Object.keys(data).length !== 5) throw Error()
  const files = new Map<string, LanFile>()
  let chunks = 0
  const keys = new Set<string>()
  for (const [index, track] of playlist.tracks.entries()) {
    const row = data.tracks[index]
    if (Object.keys(row).length !== 6) throw Error()
    if (!track.key) continue
    const { id, key } = track
    if (!/^[a-f0-9]{64}$/.test(id)) throw Error()
    if (files.has(id)) continue
    chunks += Math.ceil(row.size / CHUNK_SIZE)
    if (chunks > maxChunks) throw Error()
    if (keys.has(key)) throw Error()
    keys.add(key)
    files.set(id, { id, sha256: id, key, fileName: row.fileName, md5: row.md5, size: row.size })
  }
  return { playlist, files: [...files.values()] }
}

export function createLanClient(link: string, crypto: LanCrypto, transport?: LanTransport) {
  const { url, key } = endpoint(link, transport?.allowLoopbackForTests === true)
  const fetch = transport?.fetch ?? crypto.fetch
  const code = confirmation(crypto)
  const device = hex(crypto.random(16))
  const used = new Set<string>()
  let ready = false
  let busy = false
  let sizes = new Map<string, number>()

  async function request<T>(
    payload: Record<string, unknown>,
    limit: number,
    signal: AbortSignal | undefined,
    parse: (plain: Uint8Array) => T,
  ): Promise<T> {
    if (signal?.aborted) throw Error('已取消同步')
    if (!fetch || busy) throw Error('请稍后重试')
    if (used.size + 2 > maxNonces) throw Error('本次传输已达上限，请重新分享')
    busy = true
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal?.addEventListener('abort', abort)
    const timer = setTimeout(abort, 30000)
    try {
      const iv = crypto.random(12)
      const nonce = hex(iv)
      if (used.has(nonce)) throw Error()
      used.add(nonce)
      const plain = encoder.encode(JSON.stringify({ ...payload, device }))
      const body = await crypto.seal(key, iv, plain, encoder.encode('fitbay-music-v1/request'))
      if (
        body.length > 4096 ||
        body.length !== plain.length + overhead ||
        controller.signal.aborted
      )
        throw Error()
      const packet = await receive(fetch, url, body, limit, controller.signal)
      const response = await crypto.open(
        key,
        packet,
        encoder.encode('fitbay-music-v1/response/' + nonce),
      )
      const responseId = hex(packet.subarray(0, 12))
      if (
        controller.signal.aborted ||
        response.length !== packet.length - overhead ||
        used.has(responseId)
      )
        throw Error()
      used.add(responseId)
      return parse(response)
    } catch {
      if (signal?.aborted) throw Error('已取消同步')
      throw Error('同步失败，请检查电脑分享状态和局域网连接')
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      abort()
      busy = false
    }
  }
  return {
    code,
    async pair(signal?: AbortSignal): Promise<PairStatus> {
      return request({ op: 'pair', code }, 256, signal, (bytes) => {
        const result = JSON.parse(decoder.decode(bytes))
        if (
          !['pending', 'ready', 'denied'].includes(result.status) ||
          Object.keys(result).length !== 1
        )
          throw Error()
        ready = result.status === 'ready'
        if (!ready) sizes.clear()
        return result.status
      })
    },
    async manifest(signal?: AbortSignal): Promise<LanManifest> {
      if (!ready) throw Error('请先在电脑上确认配对')
      return request({ op: 'manifest' }, MAX_MANIFEST_BYTES, signal, (bytes) => {
        const result = parseManifest(decoder.decode(bytes))
        sizes = new Map(result.files.map((file) => [file.id, file.size]))
        return result
      })
    },
    async readChunk(id: string, offset: number, signal?: AbortSignal): Promise<Uint8Array> {
      const size = sizes.get(id)
      if (
        !ready ||
        !size ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset >= size ||
        offset % CHUNK_SIZE
      )
        throw Error('音频分块无效')
      const expected = Math.min(size - offset, CHUNK_SIZE)
      return request({ op: 'chunk', id, offset }, expected, signal, (bytes) => {
        if (bytes.length !== expected) throw Error()
        return bytes
      })
    },
  }
}
