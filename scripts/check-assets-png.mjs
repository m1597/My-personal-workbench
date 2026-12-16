import assert from 'node:assert/strict'
import test from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { readArtwork } from '../examples/component-host/assets-png.mjs'

function chunk(type, ...parts) {
  const data = Buffer.concat([Buffer.from(type), ...parts.map((p) => Buffer.from(p))])
  const out = Buffer.alloc(data.length + 8)
  out.writeUInt32BE(data.length - 4)
  data.copy(out, 4)
  out.writeUInt32BE(crc32(data), data.length + 4)
  return out
}
const header = Buffer.from('89504e470d0a1a0a', 'hex')
const ihdr = chunk('IHDR', Buffer.from('00000001000000010802000000', 'hex'))
const png = (...parts) => Buffer.concat([header, ihdr, ...parts, chunk('IEND')])
function read(data, stats = { bytes: 0 }) {
  return readArtwork(
    {
      async read(buffer, offset, length, position) {
        stats.bytes += length
        return { bytesRead: data.copy(buffer, offset, position, position + length) }
      },
    },
    data.length,
  )
}
test('SD Unicode text, negative, zero seed and whitelisted parameters only', async () => {
  const sd =
    '夜色\n湖水\nNegative prompt: fog\nSteps: 24, Sampler: Euler a, CFG scale: 7, Seed: 0, Size: 512x768, ApiKey: secret'
  const rows = await read(png(chunk('iTXt', 'parameters\0\0\0\0\0', sd)))
  assert.deepEqual(rows, [
    {
      source: 'Stable Diffusion',
      positive: '夜色\n湖水',
      negative: 'fog',
      steps: '24',
      sampler: 'Euler a',
      cfg: '7',
      seed: '0',
      size: '512x768',
    },
  ])
})
test('ComfyUI uses sampler links only and preserves integer text', async () => {
  const graph = {
    1: { class_type: 'CLIPTextEncode', inputs: { text: 'forest', token: 'secret' } },
    2: { class_type: 'CLIPTextEncode', inputs: { text: 'password=secret' } },
    3: { class_type: 'KSampler', inputs: { positive: ['1', 0], negative: ['2', 0], seed: 99 } },
    4: { class_type: 'Custom', inputs: { text: 'secret' } },
  }
  const text = JSON.stringify(graph).replace('"seed":99', '"seed":18446744073709551615')
  const rows = await read(png(chunk('zTXt', 'prompt\0\0', deflateSync(text))))
  assert.deepEqual(rows, [{ source: 'ComfyUI', positive: 'forest', seed: '18446744073709551615' }])
})
test('ordinary images skip pixels, unknown metadata and executable or private fields', async () => {
  const stats = { bytes: 0 }
  assert.deepEqual(
    await read(
      png(chunk('IDAT', Buffer.alloc(1024 * 1024)), chunk('tEXt', 'workflow\0private')),
      stats,
    ),
    [],
  )
  assert.ok(stats.bytes < 128)
  const rows = await read(
    png(
      chunk(
        'tEXt',
        'parameters\0https://private.test/?token=hidden\nSteps: 10, Seed: 2, Model: C:\\private',
      ),
    ),
  )
  assert.deepEqual(rows, [{ source: 'Stable Diffusion', steps: '10', seed: '2' }])
})
test('invalid signature, CRC, truncated chunk and oversized or inflated data fail closed', async () => {
  const broken = png(chunk('tEXt', 'parameters\0Steps: 5'))
  broken[45] ^= 1
  for (const data of [Buffer.alloc(10), broken, png().subarray(0, 38)])
    await assert.rejects(read(data))
  for (const data of [
    chunk('tEXt', Buffer.alloc(1024 * 1024 + 1)),
    chunk('zTXt', 'parameters\0\0', deflateSync(Buffer.alloc(2 * 1024 * 1024 + 1))),
  ])
    await assert.rejects(read(png(data)), /LIMIT/)
})

test('indexed PNG remains unchanged and a replaced, removed or non-PNG item cannot be read', async (t) => {
  const { openLibrary } = await import('../components/assets/library.mjs')
  const { mkdtemp, readFile, rename, rm, writeFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const root = await mkdtemp(join(tmpdir(), 'assets-png-'))
  const library = openLibrary(':memory:')
  t.after(async () => {
    library.close()
    await rm(root, { recursive: true, force: true })
  })
  const file = join(root, 'test.PNG')
  const data = png(chunk('tEXt', 'parameters\0sky\nSteps: 8, Seed: 4'))
  await writeFile(file, data)
  await writeFile(join(root, 'audio.mp3'), data)
  const folder = await library.addFolder(root)
  const { items } = library.list()
  const id = items.find((item) => item.kind === 'image').id
  await assert.rejects(library.artwork(items.find((item) => item.kind === 'audio').id, readArtwork))
  assert.equal((await library.artwork(id, readArtwork))[0].positive, 'sky')
  assert.deepEqual(await readFile(file), data)
  assert.deepEqual(library.list().items, items)
  await rename(file, file + '.old')
  await writeFile(file, data)
  await assert.rejects(library.artwork(id, readArtwork))
  library.removeFolder(folder)
  await assert.rejects(library.artwork(id, readArtwork))
})

test('detail loads PNG only on click, copies only visible text, and ignores late responses', async () => {
  const { runInNewContext } = await import('node:vm')
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../components/assets/app.js', import.meta.url), 'utf8')
  const calls = []
  let selectedText
  function node() {
    return {
      dataset: {},
      children: [],
      isConnected: true,
      setAttribute(key, value) {
        this[key] = value
      },
      getAttribute(key) {
        return this[key]
      },
      append(...children) {
        this.children.push(...children)
      },
      replaceChildren(...children) {
        this.children = children
      },
      prepend(child) {
        this.children.unshift(child)
      },
      select() {
        selectedText = this.value
      },
    }
  }
  let response = { rows: [{ source: 'ComfyUI', positive: '<b>sky</b>', token: 'hidden' }] }
  const context = {
    window: {
      fitbayAssets: {
        list: () => new Promise(() => {}),
        artwork: async (id) => {
          calls.push(id)
          return response
        },
      },
    },
    document: {
      createElement: node,
      createElementNS: node,
      querySelector: node,
      querySelectorAll: () => [],
      execCommand(action) {
        calls.push([action, selectedText])
        return true
      },
    },
    clearTimeout,
    IntersectionObserver: class {},
  }
  runInNewContext(source, context)
  const item = { id: 41, kind: 'image', name: 'sample.PNG' }
  const panel = context.artworkPanel(item)
  const flatten = (n) => [n, ...n.children.flatMap(flatten)]
  const click = (root, label) =>
    flatten(root)
      .find((n) => n.textContent === label)
      .onclick()
  assert.deepEqual(calls, [])
  await click(panel, '查看绘画参数')
  assert.equal(JSON.stringify(panel).includes('hidden'), false)
  await click(panel, '复制提示词')
  assert.deepEqual(calls, [41, ['copy', '<b>sky</b>']])
  await click(panel, '收起绘画参数')
  assert.equal(JSON.stringify(panel).includes('sky'), false)
  const late = context.artworkPanel(item)
  const pending = click(late, '查看绘画参数')
  late.isConnected = false
  await pending
  assert.equal(JSON.stringify(late).includes('sky'), false)
  for (const [result, message] of [
    [{ rows: [] }, '未发现可显示的绘画参数'],
    [{ limited: true }, '参数过大，已停止读取'],
  ]) {
    response = result
    const empty = context.artworkPanel(item)
    await click(empty, '查看绘画参数')
    assert.ok(flatten(empty).some((n) => n.textContent === message))
  }
})

test('UTF-8 tEXt preserves Chinese; private prompt lines, unknown nodes and excessive nesting stay out', async () => {
  const sd = '山谷\nNegative prompt: token: secret\nSteps: 8, Seed: 0'
  assert.deepEqual(await read(png(chunk('tEXt', 'parameters\0', sd))), [
    { source: 'Stable Diffusion', positive: '山谷', steps: '8', seed: '0' },
  ])
  const custom = JSON.stringify({ 1: { class_type: 'Untrusted', inputs: { text: 'hidden' } } })
  assert.deepEqual(await read(png(chunk('tEXt', 'prompt\0', custom))), [])
  const deep = '['.repeat(33) + ']'.repeat(33)
  await assert.rejects(read(png(chunk('tEXt', 'prompt\0', deep))), /LIMIT/)
  await assert.rejects(
    readArtwork({ read: () => assert.fail('revoked') }, 100, () => false),
    /INVALID_PNG/,
  )
})
