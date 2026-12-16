import assert from 'node:assert/strict'
import { randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createLanClient, CHUNK_SIZE } from '../src/lan.ts'

const key = 'fe'.repeat(32)
const link = 'fitbaymusic://pair?v=1&host=192.168.0.5&port=49152#' + key
const recording = {
  id: 'a'.repeat(64),
  title: '夏天',
  artist: '示例',
  fileName: 'song.mp3',
  md5: 'b'.repeat(32),
  size: 262147,
}
const missing = { ...recording, id: 'missing', fileName: null, md5: null, size: null }
const playlist = {
  format: 'fitbay.music.playlist',
  version: 1,
  id: 'sample',
  name: '出行',
  tracks: [recording, missing, recording],
}

const nodeCrypto = {
  random: randomBytes,
  async seal(secret, iv, plain, aad) {
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), iv)
    cipher.setAAD(aad)
    return Buffer.concat([iv, cipher.update(plain), cipher.final(), cipher.getAuthTag()])
  },
  async open(secret, packet, aad) {
    const cipher = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(secret, 'hex'),
      packet.subarray(0, 12),
    )
    cipher.setAAD(aad)
    cipher.setAuthTag(packet.subarray(-16))
    return Buffer.concat([cipher.update(packet.subarray(12, -16)), cipher.final()])
  },
}

function fixture(reply, mutate = () => {}, iv) {
  const requests = []
  const transport = {
    async fetch(url, init) {
      assert.equal(url, 'http://192.168.0.5:49152/v1/sync')
      assert.equal(init.method, 'POST')
      assert.equal(init.redirect, 'error')
      assert.equal(init.credentials, 'omit')
      assert.ok(!JSON.stringify(init.headers).includes(key))
      const packet = Buffer.from(init.body)
      const request = JSON.parse(
        (await nodeCrypto.open(key, packet, Buffer.from('fitbay-music-v1/request'))).toString(),
      )
      requests.push(request)
      const body = await reply(request, requests.length)
      const aad = Buffer.from('fitbay-music-v1/response/' + packet.subarray(0, 12).toString('hex'))
      const binary = await nodeCrypto.seal(
        key,
        iv ?? randomBytes(12),
        body instanceof Uint8Array ? body : Buffer.from(JSON.stringify(body)),
        aad,
      )
      const headers = {
        'Content-Length': String(binary.length),
        'Content-Type': 'application/octet-stream',
      }
      const response = { headers, binary, status: 200, url, redirected: false }
      mutate(response)
      const result = new Response(response.binary, { status: response.status, headers })
      Object.defineProperties(result, {
        url: { value: response.url },
        redirected: { value: response.redirected },
      })
      return result
    },
  }
  return { client: createLanClient(link, nodeCrypto, transport), requests }
}

test('desktop loopback interop covers approval, exact bytes, denial and shutdown', async (t) => {
  const { startMusicShare } = await import('../../examples/component-host/music-lan-server.mjs')
  const dir = await mkdtemp(path.join(tmpdir(), 'fitbay-lan-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, '样本.mp3')
  const data = randomBytes(262151)
  await writeFile(file, data)
  const share = await startMusicShare({
    address: '127.0.0.1',
    allowLoopback: true,
    playlist: {
      id: 'real',
      name: '回环',
      tracks: [{ file, title: '测试', artist: '示例' }, { file }, {}],
    },
  })
  try {
    assert.throws(() => createLanClient(share.link, nodeCrypto))
    const transport = { fetch, allowLoopbackForTests: true }
    const client = createLanClient(share.link, nodeCrypto, transport)
    assert.equal(await client.pair(), 'pending')
    assert.equal(share.state().code, client.code)
    share.approve(client.code)
    assert.equal(await client.pair(), 'ready')
    assert.equal(await createLanClient(share.link, nodeCrypto, transport).pair(), 'denied')
    const result = await client.manifest()
    assert.equal(result.files.length, 1)
    assert.equal(result.playlist.tracks.length, 3)
    const id = createHash('sha256').update(data).digest('hex')
    assert.equal(result.files[0].id, id)
    assert.deepEqual(
      Buffer.concat([await client.readChunk(id, 0), await client.readChunk(id, CHUNK_SIZE)]),
      data,
    )
    share.close()
    await assert.rejects(client.readChunk(id, 0))
  } finally {
    share.close()
  }
})

test('only canonical private IPv4 endpoints with one version, host, port and secret are accepted', () => {
  for (const host of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.0.2']) {
    assert.match(createLanClient(link.replace('192.168.0.5', host), nodeCrypto).code, /^\d{6}$/)
  }
  for (const host of [
    '127.0.0.1',
    'localhost',
    '192.168.0.256',
    '192.168.0.01',
    '8.8.8.8',
    '172.32.1.2',
    '172.15.0.2',
    '169.254.3.1',
    '10.1',
    '10.0.0.1@evil',
    '10.0.0.1%23',
    '[::1]',
  ]) {
    assert.throws(() => createLanClient(link.replace('192.168.0.5', host), nodeCrypto))
  }
  for (const bad of [
    link + 'a',
    link.replace(key, key.toUpperCase()),
    link.replace('49152', '80'),
    link.replace('49152', '65536'),
    link.replace('49152', '01024'),
    link.replace('#', '&next=x#'),
    link.replace('v=1', 'v=1&v=1'),
    link.replace('pair', 'pair/'),
    link.replace('fitbaymusic', 'http'),
  ]) {
    assert.throws(() => createLanClient(bad, nodeCrypto))
  }
})

test('authorization gates manifest and chunks, retaining repeats but transferring each file once', async () => {
  const { client, requests } = fixture((r, n) =>
    r.op === 'pair'
      ? { status: n === 1 ? 'pending' : 'ready' }
      : r.op === 'manifest'
        ? playlist
        : Buffer.alloc(r.offset ? 3 : 262144, 4),
  )
  await assert.rejects(client.manifest())
  assert.equal(await client.pair(), 'pending')
  await assert.rejects(client.manifest())
  assert.equal(await client.pair(), 'ready')
  assert.match(requests[0].device, /^[0-9a-f]{32}$/)
  assert.equal(requests[0].code, client.code)
  assert.deepEqual(requests[0], requests[1])
  const { playlist: loaded, files } = await client.manifest()
  assert.equal(loaded.tracks.length, 3)
  assert.equal(loaded.tracks[1].key, null)
  assert.deepEqual(files, [
    {
      id: recording.id,
      sha256: recording.id,
      fileName: recording.fileName,
      md5: recording.md5,
      key: loaded.tracks[0].key,
      size: recording.size,
    },
  ])
  for (const [id, offset] of [
    ['../file', 0],
    [recording.id, 1],
    [recording.id, -CHUNK_SIZE],
    [recording.id, 2 * CHUNK_SIZE],
    ['c'.repeat(64), 0],
  ]) {
    await assert.rejects(client.readChunk(id, offset))
  }
  assert.equal(requests.length, 3)
  assert.equal((await client.readChunk(recording.id, 0)).length, 262144)
  assert.deepEqual([...(await client.readChunk(recording.id, CHUNK_SIZE))], [4, 4, 4])
  assert.deepEqual(requests[4], {
    op: 'chunk',
    device: requests[0].device,
    id: recording.id,
    offset: 262144,
  })
})

test('denied, already aborted and invalid statuses never authorize', async () => {
  const { client, requests } = fixture(() => ({ status: 'denied' }))
  await assert.rejects(client.pair(AbortSignal.abort()))
  assert.equal(requests.length, 0)
  assert.equal(await client.pair(), 'denied')
  await assert.rejects(client.manifest())
  for (const payload of [
    { status: 'no' },
    { status: 'ready', path: 'private' },
    null,
    Buffer.from([0xff]),
  ])
    await assert.rejects(fixture(() => payload).client.pair())
})

test('canceling in-flight pairing discards late authorization and allows a retry', async () => {
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const { client } = fixture(async () => {
    started.resolve()
    await gate.promise
    return { status: 'ready' }
  })
  const controller = new AbortController()
  const pending = client.pair(controller.signal)
  await started.promise
  await assert.rejects(client.pair())
  controller.abort()
  gate.resolve()
  await assert.rejects(pending, /取消/)
  await assert.rejects(client.manifest())
  assert.equal(await client.pair(), 'ready')
})

test('rejects tampering, redirects, inconsistent or unbounded wire lengths before trusting a response', async () => {
  for (const mutate of [
    (r) => {
      r.binary[13] ^= 1
    },
    (r) => {
      r.binary[0] ^= 1
    },
    (r) => {
      r.binary[r.binary.length - 1] ^= 1
    },
    (r) => {
      r.redirected = true
    },
    (r) => {
      r.url = 'http://127.0.0.1:4000/'
    },
    (r) => {
      r.status = 302
    },
    (r) => {
      delete r.headers['Content-Length']
    },
    (r) => {
      r.headers['Content-Length'] = '999999999'
    },
    (r) => {
      r.headers['Content-Length'] = '28'
    },
    (r) => {
      r.headers['Content-Length'] = '30'
    },
    (r) => {
      r.headers['Content-Encoding'] = 'gzip'
    },
    (r) => {
      r.headers['Content-Length'] = '199'
    },
    (r) => {
      r.headers['Content-Type'] = 'text/plain'
    },
  ])
    await assert.rejects(fixture(() => ({ status: 'ready' }), mutate).client.pair())
  const { client } = fixture(() => ({ status: 'pending' }), undefined, Buffer.alloc(12))
  assert.equal(await client.pair(), 'pending')
  await assert.rejects(client.pair())
})

test('invalid manifests and short or oversized chunks are rejected', async () => {
  for (const tracks of [
    [{ ...recording, id: 'not-a-sha' }],
    [{ ...recording, fileName: '../file.mp3' }],
    [{ ...recording, md5: 'oops' }],
    [{ ...recording, extra: 'private' }],
    [{ ...recording, size: 30 * 1024 ** 3 + 1 }],
    [recording, { ...recording, size: 1 }],
  ]) {
    const { client } = fixture((r) =>
      r.op === 'pair' ? { status: 'ready' } : { ...playlist, tracks },
    )
    await client.pair()
    await assert.rejects(client.manifest())
    await assert.rejects(client.readChunk(recording.id, 0))
  }
  for (const count of [2, 4]) {
    const { client } = fixture((r) =>
      r.op === 'pair' ? { status: 'ready' } : r.op === 'manifest' ? playlist : Buffer.alloc(count),
    )
    await client.pair()
    await client.manifest()
    await assert.rejects(client.readChunk(recording.id, CHUNK_SIZE))
  }
})
