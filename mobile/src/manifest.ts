export const MAX_MANIFEST_BYTES = 8 * 1024 * 1024

export type Manifest = {
  id: string
  name: string
  tracks: Array<{ id: string; title: string; artist: string; key: string | null }>
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('清单结构无效')
  return value as Record<string, unknown>
}

function text(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || /\p{Cc}/u.test(value))
    throw Error('清单文字无效')
  return value
}

function id(value: unknown) {
  const key = text(value)
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(key)) throw Error('编号无效')
  return key
}

export function audioSuffix(name: string) {
  const suffix = text(name).match(
    /\.((?:mp3|wav|aac|m4a|flac|ogg|opus|aiff?|caf|mp4|webm|m4b|wma))$/i,
  )
  if (!suffix?.[1] || /[\\/:]/.test(name)) throw Error('音频文件名或格式无效')
  return suffix[1].toLowerCase()
}

export function audioKey(md5: unknown, size: unknown) {
  if (
    typeof md5 !== 'string' ||
    !/^[a-f0-9]{32}$/.test(md5) ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 1
  )
    throw Error('文件校验信息无效')
  return md5 + '-' + size
}

export function readManifest(raw: string): Manifest {
  // The native picker also enforces the byte limit before reading any text.
  if (raw.length > MAX_MANIFEST_BYTES) throw Error('清单过大')
  return validateManifest(JSON.parse(raw.replace(/^\uFEFF/, '')))
}

export function validateManifest(input: unknown): Manifest {
  const data = object(input)
  if (
    data.format !== 'fitbay.music.playlist' ||
    data.version !== 1 ||
    !Array.isArray(data.tracks) ||
    data.tracks.length > 10_000
  )
    throw Error('不是受支持的 FitBay 歌单')
  const seen = new Map<string, string | null>()
  const tracks = data.tracks.map((entry: unknown) => {
    const row = object(entry)
    const sourceId = id(row.id)
    let key: string | null = null
    if (row.md5 !== null || row.size !== null || row.fileName !== null) {
      audioSuffix(text(row.fileName))
      key = audioKey(row.md5, row.size)
    }
    if (seen.has(sourceId) && seen.get(sourceId) !== key) throw Error('同一录音的文件信息不一致')
    seen.set(sourceId, key)
    return { id: sourceId, key, title: text(row.title), artist: text(row.artist) }
  })
  return { id: 'pc:' + id(data.id), name: text(data.name), tracks }
}
