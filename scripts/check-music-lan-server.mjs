import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { startMusicShare } from '../examples/component-host/music-lan-server.mjs'
import { readManifest } from '../mobile/src/manifest.ts'

const local = { address: '127.0.0.1', allowLoopback: true }
const device = 'a'.repeat(32)
const pairing = { op: 'pair', device, code: '012345' }
const manifest = { op: 'manifest', device }
const playlist = {
  id: 'pc_123',
  name: '试播',
  tracks: [{ file: null, title: '离线', artist: '未知' }],
}
const blockSize = 262144
const digest = (algorithm, data) => createHash(algorithm).update(data).digest('hex')
const makePacket = (key, message, iv = randomBytes(12)) => {
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from('fitbay-music-v1/request'))
  return Buffer.concat([
    iv,
    cipher.update(JSON.stringify(message)),
    cipher.final(),
    cipher.getAuthTag(),
  ])
}

async function client(t, options = {}) {
  const share = await startMusicShare({ ...local, playlist, ...options })
  t.after(() => share.close())
  const link = new URL(share.link)
  assert.equal(link.protocol, 'fitbaymusic:')
  assert.equal(link.hostname, 'pair')
  assert.equal(link.searchParams.get('host'), '127.0.0.1')
  assert.equal(link.searchParams.get('v'), '1')
  assert.match(link.hash, /^#[a-f0-9]{64}$/)
  const key = Buffer.from(link.hash.slice(1), 'hex')
  const endpoint = `http://127.0.0.1:${link.searchParams.get('port')}/v1/sync`
  const packet = (message, iv) => makePacket(key, message, iv)
  let lastIV
  async function request(body, method = 'POST', extra = '') {
    const response = await fetch(endpoint + extra, {
      method,
      body: method === 'POST' ? body : undefined,
      headers: { 'content-type': 'application/octet-stream' },
      signal: AbortSignal.timeout(3000),
    })
    const bytes = Buffer.from(await response.arrayBuffer())
    if (response.status !== 200) {
      assert.equal(response.status, 403)
      assert.equal(bytes.length, 0)
      return null
    }
    assert.equal(response.headers.get('Content-Type'), 'application/octet-stream')
    assert.equal(Number(response.headers.get('Content-Length')), bytes.length)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    lastIV = bytes.subarray(0, 12)
    const decipher = createDecipheriv('aes-256-gcm', key, lastIV)
    decipher.setAAD(Buffer.from(`fitbay-music-v1/response/${body.subarray(0, 12).toString('hex')}`))
    decipher.setAuthTag(bytes.subarray(-16))
    return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()])
  }
  const send = (message) => request(packet(message))
  const json = async (message) => JSON.parse(await send(message))
  const approve = async () => {
    assert.deepEqual(await json(pairing), { status: 'pending' })
    share.approve(pairing.code)
    assert.deepEqual(await json(pairing), { status: 'ready' })
  }
  return { share, send, request, json, packet, approve, responseIV: () => lastIV }
}

async function fixture(t) {
  const base = await mkdtemp(path.join(tmpdir(), 'fitbay-share-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const dir = path.join(base, 'music')
  await mkdir(dir)
  const file = path.join(dir, '演示.wav')
  const data = randomBytes(blockSize + 17)
  await writeFile(file, data)
  return { base, dir, file, data }
}

test('默认禁止回环、通配地址、公网、域名和非规范地址，拒绝超限与已取消请求', async () => {
  for (const address of [
    '127.0.0.1',
    '0.0.0.0',
    '::1',
    'example.invalid',
    '192.168.1.999',
    '203.0.113.1',
    '127.1',
  ])
    await assert.rejects(startMusicShare({ address, playlist }))
  for (const bad of [
    { ...playlist, id: '../x' },
    { ...playlist, tracks: [] },
    { ...playlist, tracks: Array(10001).fill({ file: null }) },
  ])
    await assert.rejects(startMusicShare({ ...local, playlist: bad }))
  await assert.rejects(startMusicShare({ ...local, playlist, signal: AbortSignal.abort() }))
})

test('配对必须本机确认，其他设备不能抢占，重复 IV、明文、篡改及额外参数均拒绝', async (t) => {
  const events = []
  const { share, packet, send, request, json } = await client(t, {
    onChange: () => events.push(true),
  })
  assert.equal(share.state().status, 'waiting')
  assert.ok(share.state().expiresAt > Date.now())
  assert.equal(await send(manifest), null)
  const first = packet(pairing)
  const bad = Buffer.from(first)
  bad[18] ^= 1
  for (const body of [
    bad,
    Buffer.alloc(4097),
    Buffer.from(JSON.stringify(pairing)),
    makePacket(randomBytes(32), pairing),
  ])
    assert.equal(await request(body), null)
  assert.equal(await request(first, 'GET'), null)
  assert.equal(await request(first, 'POST', '?v=1'), null)
  assert.equal(share.state().status, 'waiting')
  assert.deepEqual(JSON.parse(await request(first)), { status: 'pending' })
  assert.equal(await request(first), null)
  assert.equal(share.state().code, '012345')
  assert.equal(await send(manifest), null)
  const other = 'b'.repeat(32)
  assert.deepEqual(await json({ ...pairing, device: other }), { status: 'denied' })
  assert.deepEqual(await json({ ...pairing, code: '222222' }), { status: 'denied' })
  assert.throws(() => share.approve('222222'))
  assert.equal(share.state().status, 'pending')
  share.approve(pairing.code)
  assert.equal(share.state().status, 'ready')
  assert.equal(await send({ ...manifest, device: other }), null)
  assert.equal(await send({ ...manifest, file: 'private.mp3' }), null)
  assert.equal((await json(manifest)).tracks[0].size, null)
  assert.ok(events.length >= 2)
})

test('清单固定、去重、保留缺失，分块仅按摘要读选定文件，变更后拒绝', async (t) => {
  const { base, file, data } = await fixture(t)
  const source = { file, title: '听歌', artist: '示例' }
  const tracks = [
    source,
    { file: null, title: base, artist: 'https://invalid.test/' },
    { ...source, title: '重播' },
    { ...source, fileIdentity: 'old' },
  ]
  const { share, send, json, approve } = await client(t, { playlist: { ...playlist, tracks } })
  assert.equal(share.state().count, 4)
  assert.equal(share.state().size, data.length)
  const id = digest('sha256', data)
  const chunk = { op: 'chunk', device, id, offset: 0 }
  assert.equal(await send(chunk), null)
  await approve()
  const raw = await send(manifest)
  assert.ok(!raw.includes(base) && !raw.includes('invalid.test'))
  const parsed = readManifest(raw.toString())
  assert.equal(parsed.id, 'pc:pc_123')
  assert.equal(parsed.tracks[0].key, `${digest('md5', data)}-${data.length}`)
  assert.equal(parsed.tracks[0].id, id)
  assert.equal(parsed.tracks[1].key, null)
  assert.equal(parsed.tracks[2].id, id)
  assert.equal(parsed.tracks[2].title, '重播')
  assert.equal(parsed.tracks[3].key, null)
  for (const extra of [
    { offset: -1 },
    { offset: 1 },
    { offset: blockSize * 2 },
    { id: file },
    { id: 'c'.repeat(64) },
    { path: file },
    { device: 'd'.repeat(32) },
  ])
    assert.equal(await send({ ...chunk, ...extra }), null)
  assert.deepEqual(await send(chunk), data.subarray(0, blockSize))
  assert.deepEqual(await send({ ...chunk, offset: blockSize }), data.subarray(blockSize))
  await rename(file, path.join(base, 'old.wav'))
  await writeFile(file, randomBytes(data.length))
  assert.equal(await send(chunk), null)
  assert.deepEqual(await json(manifest), JSON.parse(raw))
})

test('拒绝目录联接、非音频、外部路径和缺失文件，同名原位改写后不发送变更内容', async (t) => {
  const { base, dir, file, data } = await fixture(t)
  const alias = path.join(base, 'alias')
  await symlink(dir, alias, 'junction')
  const other = path.join(dir, 'private.txt')
  await writeFile(other, 'not audio')
  const tracks = [
    file,
    path.join(alias, '演示.wav'),
    other,
    dir,
    'relative.mp3',
    'https://example.invalid/file.mp3',
    path.join(dir, 'missing.wav'),
  ].map((file) => ({ file }))
  const { send, approve, json } = await client(t, { playlist: { ...playlist, tracks } })
  await approve()
  const current = await json(manifest)
  assert.equal(current.tracks.filter((row) => row.md5).length, 1)
  await writeFile(file, Buffer.alloc(data.length))
  assert.equal(await send({ op: 'chunk', device, id: current.tracks[0].id, offset: 0 }), null)
})

test('响应 IV 也不能被下一次请求复用', async (t) => {
  const { request, packet, json, responseIV } = await client(t)
  await json(pairing)
  assert.equal(await request(packet(pairing, responseIV())), null)
})

test('超过 8 MiB 的清单在启动前拒绝，计算摘要途中取消不会发布', async (t) => {
  const track = { title: '歌'.repeat(512), artist: '艺'.repeat(512) }
  await assert.rejects(
    startMusicShare({ ...local, playlist: { ...playlist, tracks: Array(3000).fill(track) } }),
    /8 MiB/,
  )
  const { file } = await fixture(t)
  const abort = new AbortController()
  const opening = startMusicShare({
    ...local,
    playlist: { ...playlist, tracks: [{ file }] },
    signal: abort.signal,
  })
  abort.abort()
  await assert.rejects(opening)
})

test('限流到下一时间窗恢复，超时自动关闭', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { share, send, json } = await client(t)
  for (let i = 0; i < 128; i++) assert.deepEqual(await json(pairing), { status: 'pending' })
  assert.equal(await send(pairing), null)
  now += 1000
  assert.deepEqual(await json(pairing), { status: 'pending' })
  now = share.state().expiresAt
  assert.throws(() => share.approve(pairing.code))
  assert.equal(share.state().status, 'closed')
  assert.equal(share.link, '')
})

test('用户拒绝后授权失效，主动关闭、信号撤销均停止监听', async (t) => {
  const { share, json, send } = await client(t)
  await json(pairing)
  share.deny()
  assert.deepEqual(await json(pairing), { status: 'denied' })
  assert.throws(() => share.approve(pairing.code))
  assert.equal(await send(manifest), null)
  share.close()
  share.close()
  assert.equal(share.state().status, 'closed')
  await assert.rejects(send(manifest))
  const controller = new AbortController()
  const second = await client(t, { signal: controller.signal })
  await second.approve()
  controller.abort()
  assert.equal(second.share.state().status, 'closed')
  await assert.rejects(second.send(manifest))
})
