import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { startMusicShare } from '../examples/component-host/music-lan-server.mjs'
import { CHUNK_SIZE, createLanClient } from '../mobile/src/lan.ts'
import { openLibrary } from '../mobile/src/library.ts'

// Only replace device APIs. Keep the actual wire protocol, bytes, digests and SQL.
const disk = new Map()
export const Paths = {
  cache: { uri: 'cache/' },
  document: { uri: 'document/' },
  availableDiskSpace: 64 * 1024 * 1024,
}
export const getDocumentAsync = () => assert.fail('LAN sync must not request personal files')
export class Directory {
  constructor(parent, name) {
    this.uri = `${parent.uri}${name}/`
  }
  create() {}
}
export class File {
  constructor(parent, name) {
    this.uri = name ? parent.uri + name : parent
  }
  get exists() {
    return disk.has(this.uri)
  }
  get size() {
    return disk.get(this.uri)?.length ?? 0
  }
  create() {
    assert.equal(this.exists, false)
    disk.set(this.uri, Buffer.alloc(0))
  }
  open() {
    const uri = this.uri
    return {
      writeBytes(bytes) {
        disk.set(uri, Buffer.concat([disk.get(uri), bytes]))
      },
      close() {},
    }
  }
  async digest(algorithm) {
    return createHash(algorithm).update(disk.get(this.uri)).digest('hex')
  }
  delete() {
    disk.delete(this.uri)
  }
  move(target) {
    assert.ok(this.exists && !target.exists)
    disk.set(target.uri, disk.get(this.uri))
    disk.delete(this.uri)
    this.uri = target.uri
  }
  rename(name) {
    this.move(new File(path.posix.join(path.posix.dirname(this.uri), name)))
  }
}

let imports
test.before(async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === 'expo-document-picker' || name === 'expo-file-system')
        return { shortCircuit: true, url: import.meta.url }
      return next(name === './manifest' ? './manifest.ts' : name, context)
    },
  })
  try {
    imports = await import('../mobile/src/imports.ts')
  } finally {
    hooks.deregister()
  }
})

function phone(t) {
  disk.clear()
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  return openLibrary({
    execSync: (sql) => db.exec(sql),
    runSync: (sql, ...args) => db.prepare(sql).run(...args),
    getAllSync: (sql, ...args) => db.prepare(sql).all(...args),
    getFirstSync: (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    withTransactionSync(fn) {
      db.exec('BEGIN')
      try {
        fn()
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
  })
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

const listId = 'pc:integration'
const freshSignal = () => new AbortController().signal
async function connect(t, tracks) {
  const share = await startMusicShare({
    address: '127.0.0.1',
    allowLoopback: true,
    playlist: { id: 'integration', name: '回环歌单', tracks },
  })
  t.after(() => share.close())
  const requests = []
  const client = createLanClient(share.link, nodeCrypto, {
    allowLoopbackForTests: true,
    fetch(url, init) {
      assert.equal(new URL(url).hostname, '127.0.0.1')
      requests.push(url)
      return fetch(url, init)
    },
  })
  assert.equal(await client.pair(), 'pending')
  assert.equal(client.code, share.state().code)
  share.approve(client.code)
  assert.equal(await client.pair(), 'ready')
  const manifest = await client.manifest()
  requests.length = 0
  return {
    share,
    client,
    manifest,
    requests,
    sync: (lib, offline, signal = freshSignal()) =>
      imports.syncMusic(lib, client, manifest, offline, signal, () => {}),
  }
}

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'fitbay-lan-integration-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const first = { file: path.join(dir, 'A.mp3'), title: '序曲', artist: '甲' }
  const last = { file: path.join(dir, 'B.flac'), title: '终曲', artist: '乙' }
  const a = randomBytes(71)
  const b = randomBytes(CHUNK_SIZE + 37)
  await writeFile(first.file, a)
  await writeFile(last.file, b)
  const tracks = [
    first,
    { file: null, title: '暂缺', artist: '未知' },
    { ...first, title: '再现' },
    last,
  ]
  return { lib: phone(t), tracks, first, last, a, b }
}

function assertStored(lib, a, b) {
  const rows = lib.rows(listId)
  assert.deepEqual(
    rows.map((row) => row.title),
    ['序曲', '暂缺', '再现', '终曲'],
  )
  assert.deepEqual(
    rows.map((row) => row.ext),
    ['mp3', null, 'mp3', 'flac'],
  )
  assert.equal(rows[1].key, null)
  assert.equal(rows[0].key, rows[2].key)
  assert.equal(lib.lists()[0].ready, 3)
  assert.equal(lib.rows('').length, 2)
  assert.equal(disk.size, 2)
  assert.deepEqual(disk.get(imports.audioUri(rows[0])), a)
  assert.deepEqual(disk.get(imports.audioUri(rows[3])), b)
  assert.deepEqual(
    lib.queue(listId, 0).items.map((row) => row.pos),
    [0, 2, 3],
  )
}

test('只导入目录不传音频，离线去重后保留播放顺序，更新电脑歌单不影响手机歌单', async (t) => {
  const { lib, tracks, first, last, a, b } = await fixture(t)
  const session = await connect(t, tracks)
  await session.sync(lib, false)
  assert.equal(session.requests.length, 0)
  assert.equal(disk.size, 0)
  assert.equal(lib.lists()[0].ready, 0)
  assert.deepEqual(
    lib.rows(listId).map((row) => row.title),
    ['序曲', '暂缺', '再现', '终曲'],
  )
  const plan = await imports.planSync(lib, session.manifest, freshSignal())
  assert.equal(plan.bytes, a.length + b.length)
  assert.equal(plan.files.length, 2)
  const space = Paths.availableDiskSpace
  try {
    Paths.availableDiskSpace = 0
    await assert.rejects(session.sync(lib, true), /空间不足/)
    assert.equal(session.requests.length, 0)
    assert.equal(disk.size, 0)
    assert.equal(lib.lists()[0].total, 4)
  } finally {
    Paths.availableDiskSpace = space
  }
  await session.sync(lib, true)
  assert.equal(session.requests.length, 3)
  assertStored(lib, a, b)
  await session.sync(lib, true)
  assert.equal(session.requests.length, 3)
  session.share.close()
  const local = lib.createList('手机收藏')
  lib.append(local, lib.rows(listId)[0])
  lib.remember(listId, lib.rows(listId)[0], 12)
  const next = await connect(t, [last, first])
  await next.sync(lib, true)
  assert.equal(next.requests.length, 0)
  assert.equal(lib.lists().length, 2)
  assert.deepEqual(
    lib.rows(listId).map((row) => row.title),
    ['终曲', '序曲'],
  )
  assert.equal(lib.restore(), null)
  assert.deepEqual(disk.get(imports.audioUri(lib.rows(local)[0])), a)
})

for (const revoke of [false, true]) {
  test(`${revoke ? '电脑撤销' : '手机取消'}时保留已验收的整曲和原歌单，重试只下载未完成的曲目`, async (t) => {
    const { lib, tracks, first, a, b } = await fixture(t)
    const old = await connect(t, [first])
    await old.sync(lib, false)
    old.share.close()
    const session = await connect(t, tracks)
    const controller = new AbortController()
    // Interrupt only once the first block of the second file has reached storage.
    const read = session.client.readChunk
    const interruption = t.mock.method(session.client, 'readChunk', async (id, offset, signal) => {
      if (offset === CHUNK_SIZE) {
        const partial = [...disk.keys()].find((uri) => uri.startsWith(Paths.cache.uri))
        assert.deepEqual(disk.get(partial), b.subarray(0, CHUNK_SIZE))
        if (revoke) session.share.close()
        else controller.abort()
      }
      return read(id, offset, signal)
    })
    await assert.rejects(session.sync(lib, true, controller.signal), revoke ? /同步失败/ : /取消/)
    interruption.mock.restore()
    assert.equal(disk.size, 1)
    assert.deepEqual(
      lib.rows(listId).map((row) => row.title),
      ['序曲'],
    )
    assert.deepEqual(disk.get(imports.audioUri(lib.rows(listId)[0])), a)
    if (revoke) await assert.rejects(session.client.manifest())
    const retry = revoke ? await connect(t, tracks) : session
    const plan = await imports.planSync(lib, retry.manifest, freshSignal())
    assert.equal(plan.bytes, b.length)
    const before = retry.requests.length
    await retry.sync(lib, true)
    assert.equal(retry.requests.length - before, 2)
    assertStored(lib, a, b)
  })
}
