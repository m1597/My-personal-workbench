import { crc32, inflate } from 'node:zlib'
import { promisify } from 'node:util'

const unzip = promisify(inflate)
const MiB = 1024 * 1024
const maxText = 256 * 1024
const signature = Buffer.from('89504e470d0a1a0a', 'hex')
const utf8 = new TextDecoder('utf-8', { fatal: true })
function limit(condition) {
  if (condition) throw Error('LIMIT')
}
function valid(condition) {
  if (!condition) throw Error('INVALID_PNG')
}

// Drop the whole free-text field on suspicious content. Never return raw chunks or a graph.
function safeText(value) {
  if (typeof value !== 'string' || value.length > 4096 || !value.isWellFormed()) return
  if (
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Only allow tabs and line endings among C0 controls in imported metadata.
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|:\/\/|[a-z]:[\\/]|\\\\|\/(?:home|users|root|mnt|tmp)\/|@[\w.-]+|(?:api[-_ ]?key|token|secret|password|authorization|cookie|密码|密钥|令牌)["'\s]*[:：=＝]|bearer\s+|sk-[\w-]{12,}/i.test(
      value,
    )
  )
    return
  return value.trim()
}
function row(source, positive, negative, values) {
  const result = { source }
  const fields = { positive: safeText(positive), negative: safeText(negative) }
  for (const key of ['seed', 'steps', 'cfg', 'size', 'sampler']) {
    const value = key === 'sampler' ? safeText(values[key]) : values[key]
    if (!['number', 'string'].includes(typeof value)) continue
    const pattern =
      key === 'sampler'
        ? /^[a-z0-9_. +()-]{1,48}$/i
        : key === 'size'
          ? /^\d{1,6}x\d{1,6}$/
          : /^\d{1,20}(?:\.\d{1,8})?$/
    if (pattern.test(String(value))) fields[key] = String(value)
  }
  for (const [key, value] of Object.entries(fields)) if (value) result[key] = value
  return Object.keys(result).length > 1 ? [result] : []
}
function stableDiffusion(text) {
  const lines = text.trim().split(/\r?\n/, 1025)
  limit(lines.length > 1024)
  const last = lines.pop()
  if (!/^Steps:\s*\d+/i.test(last)) return []
  limit(last.length > 16384)
  const values = new Map()
  for (const part of last.split(',')) {
    const index = part.indexOf(':')
    if (index > 0)
      values.set(part.slice(0, index).trim().toLowerCase(), part.slice(index + 1).trim())
  }
  const [positive, negative] = lines.join('\n').split(/^Negative prompt:\s*/im)
  return row('Stable Diffusion', positive, negative, {
    steps: values.get('steps'),
    sampler: values.get('sampler'),
    cfg: values.get('cfg scale'),
    seed: values.get('seed'),
    size: values.get('size'),
  })
}
function comfy(text) {
  // Bound nesting and object count before JSON.parse, including its reviver.
  let depth = 0,
    quoted = false,
    count = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted && c === '\\') i++
    else if (c === '"') quoted = !quoted
    else if (!quoted && (c === '{' || c === '[')) limit(++depth > 32 || ++count > 8192)
    else if (!quoted && (c === '}' || c === ']')) depth--
  }
  const graph = JSON.parse(text, (key, value, context) =>
    typeof value === 'number' && (key === 'seed' || key === 'noise_seed')
      ? (context?.source ?? (Number.isSafeInteger(value) ? value : undefined))
      : value,
  )
  valid(graph && typeof graph === 'object' && !Array.isArray(graph))
  const linked = (link) => {
    if (!Array.isArray(link) || link[1] !== 0 || typeof link[0] !== 'string') return
    const node = graph[link[0]]
    if (node?.class_type === 'CLIPTextEncode') return node.inputs?.text
  }
  const results = []
  for (const node of Object.values(graph)) {
    if (!['KSampler', 'KSamplerAdvanced'].includes(node?.class_type)) continue
    const v = node.inputs || {}
    results.push(
      ...row('ComfyUI', linked(v.positive), linked(v.negative), {
        seed: v.seed ?? v.noise_seed,
        steps: v.steps,
        cfg: v.cfg,
        sampler: v.sampler_name,
      }),
    )
    limit(results.length > 8)
  }
  return results
}

async function decode(type, data, budget) {
  const end = data.indexOf(0)
  valid(end > 0 && end <= 79)
  const key = data.toString('latin1', 0, end)
  if (key !== 'parameters' && key !== 'prompt') return []
  let start = end + 1
  let compressed = type === 'zTXt'
  if (type === 'iTXt') {
    valid(data[start] === 0 || data[start] === 1)
    compressed = data[start++] === 1
  }
  if (type !== 'tEXt') valid(data[start++] === 0)
  if (type === 'iTXt') {
    for (let i = 0; i < 2; i++) {
      start = data.indexOf(0, start) + 1
      valid(start > 0)
    }
  }
  let bytes = data.subarray(start)
  if (compressed) {
    limit(budget.left <= 0)
    try {
      bytes = await unzip(bytes, { maxOutputLength: Math.min(maxText, budget.left) })
    } catch (error) {
      limit(error.code === 'ERR_BUFFER_TOO_LARGE')
      throw error
    }
  }
  budget.left -= bytes.length
  limit(budget.left < 0 || bytes.length > maxText)
  // Some writers use UTF-8 even for legacy text chunks. iTXt must always be UTF-8.
  let text
  try {
    text = utf8.decode(bytes)
  } catch {
    valid(type !== 'iTXt')
    text = bytes.toString('latin1')
  }
  return key === 'prompt' ? comfy(text) : stableDiffusion(text)
}

// Positional reads skip pixels and ancillary payloads. Only text CRCs are checked.
export async function readArtwork(handle, size, authorized = () => true) {
  let position = 0,
    remaining = MiB,
    texts = 0
  let reads = 0
  const rows = []
  const budget = { left: 2 * MiB }
  async function take(length) {
    valid(authorized() && position + length <= size)
    const buffer = Buffer.alloc(length)
    // A successful positional read can return fewer bytes than requested.
    for (let offset = 0; offset < length; ) {
      limit(++reads > 4096)
      const { bytesRead } = await handle.read(buffer, offset, length - offset, position)
      valid(bytesRead > 0 && bytesRead <= length - offset && authorized())
      offset += bytesRead
      position += bytesRead
    }
    return buffer
  }
  valid((await take(8)).equals(signature))
  for (let i = 0; i < 2048; i++) {
    const header = await take(8)
    const length = header.readUInt32BE()
    const type = header.toString('latin1', 4)
    valid(position + length + 4 <= size && (i || (type === 'IHDR' && length === 13)))
    if (type === 'IEND') {
      valid(length === 0)
      return rows
    }
    if (!['tEXt', 'zTXt', 'iTXt'].includes(type)) {
      position += length + 4
      continue
    }
    remaining -= length
    limit(remaining < 0 || ++texts > 32)
    const data = await take(length)
    valid((await take(4)).readUInt32BE() === crc32(data, crc32(header.subarray(4))))
    rows.push(...(await decode(type, data, budget)))
    limit(rows.length > 8)
  }
  throw Error('LIMIT')
}
