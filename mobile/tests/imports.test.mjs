import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

// Run the real picker loop against in-memory Expo doubles, without touching device storage.
const disk = new Map()
const assets = [{ uri: 'cache/song', name: 'track.mp3', size: 17 }]
const digest = 'a'.repeat(32)
const destination = 'document/audio/' + digest + '-17.mp3'
export const Paths = { cache: { uri: 'cache/' }, document: { uri: 'document/' } }
export const getDocumentAsync = async () => ({ assets })
export class Directory {
  constructor(parent, name) {
    this.uri = parent.uri + name + '/'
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
    return disk.get(this.uri)?.size ?? 0
  }
  create() {
    assert.equal(this.exists, false)
    disk.set(this.uri, { digest, size: 0 })
  }
  open() {
    const file = disk.get(this.uri)
    return {
      async writeBytes(bytes) {
        file.size += bytes.byteLength
      },
      close() {},
    }
  }
  async digest(algorithm) {
    const source = disk.get(this.uri)
    if (source.unreadable) throw Error('read failed')
    source.onDigest?.(this.uri)
    return algorithm === 'SHA-256' ? (source.sha256 ?? 'b'.repeat(64)) : source.digest
  }
  delete() {
    if (disk.get(this.uri)?.undeletable) throw Error('cannot clean up')
    disk.delete(this.uri)
  }
  rename(name) {
    const to = this.uri.slice(0, this.uri.lastIndexOf('/') + 1) + name
    const source = disk.get(this.uri)
    if (disk.has(to) || !source || source.failRename) throw Error('rename failed')
    disk.set(to, source)
    disk.delete(this.uri)
    this.uri = to
  }
  async move(target) {
    const source = disk.get(this.uri)
    if (disk.has(target.uri)) throw Error('occupied')
    disk.set(target.uri, source)
    this.delete()
    this.uri = target.uri
    if (source.corrupt) source.digest = 'c'.repeat(32)
    if (source.partial) {
      source.size = 1
      throw Error('out of space')
    }
  }
}

let pick, sync, plan
test.before(async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === 'expo-document-picker' || name === 'expo-file-system')
        return { shortCircuit: true, url: import.meta.url }
      return next(name === './manifest' ? './manifest.ts' : name, context)
    },
  })
  try {
    const mod = await import('../src/imports.ts')
    pick = mod.pickAudio
    sync = mod.syncMusic
    plan = mod.planSync
  } finally {
    hooks.deregister()
  }
})
const brokenDb = {
  file: () => null,
  saveFile() {
    throw Error('full')
  },
}

test.beforeEach(() => {
  Paths.availableDiskSpace = 64 * 1024 * 1024
  disk.clear()
  assets.length = 1
  assets[0].uri = 'cache/song'
  disk.set('cache/song', { digest, size: 17 })
})

function shared() {
  const rows = new Map()
  const lists = []
  const db = {
    file: (key) => rows.get(key),
    saveFile: (row) => rows.set(row.key, row),
    importList: (list) => lists.push(list),
  }
  const id = 'b'.repeat(64)
  const file = { id, sha256: id, size: 17, md5: digest, key: digest + '-17', fileName: 'one.mp3' }
  const data = {
    playlist: { id: 'pc:1', name: 'A', tracks: [{ id, key: file.key }] },
    files: [file],
  }
  const calls = []
  const client = {
    async readChunk(key, offset) {
      calls.push([key, offset])
      return new Uint8Array(17)
    },
  }
  const controller = new AbortController()
  const save = (offline = true) => sync(db, client, data, offline, controller.signal, () => {})
  return { db, file, data, lists, rows, client, calls, controller, save }
}
test('catalog only commits the list without requesting audio or checking available space', async () => {
  const { save, calls, lists, data } = shared()
  Paths.availableDiskSpace = 0
  await save(false)
  assert.deepEqual(calls, [])
  assert.deepEqual(lists, [data.playlist])
})
test('verified songs are reused, and missing files are downloaded again', async () => {
  const { save, calls, file, db, data, controller } = shared()
  assert.equal((await plan(db, data, controller.signal)).bytes, 17)
  await save()
  assert.equal((await plan(db, data, controller.signal)).bytes, 0)
  await save()
  assert.deepEqual(calls, [[file.id, 0]])
  disk.delete(destination)
  await save()
  assert.equal(calls.length, 2)
  assert.deepEqual([...disk.keys()], ['cache/song', destination])
})
for (const reason of ['digest', 'space', 'cancel', 'length', 'md5']) {
  test('failed transfer protects previous list and removes temporary file: ' + reason, async () => {
    const { save, calls, file, controller, client, lists, rows } = shared()
    if (reason === 'digest') file.sha256 = '0'.repeat(64)
    if (reason === 'md5') file.md5 = '0'.repeat(32)
    if (reason === 'space') Paths.availableDiskSpace = 17
    if (reason === 'length') client.readChunk = async () => new Uint8Array(0)
    if (reason === 'cancel')
      client.readChunk = async () => {
        controller.abort()
        return new Uint8Array(17)
      }
    await assert.rejects(save())
    if (reason === 'space') assert.deepEqual(calls, [])
    assert.deepEqual([...disk.keys()], ['cache/song'])
    assert.equal(rows.size, 0)
    assert.equal(lists.length, 0)
  })
}

test('failed database insert removes the newly moved audio and cache copy', async () => {
  assert.match(await pick(brokenDb, () => {}), /失败 1/)
  assert.equal(disk.size, 0)
})

test('failed move removes partial audio', async () => {
  disk.get('cache/song').partial = true
  assert.match(await pick(brokenDb, () => {}), /失败 1/)
  assert.equal(disk.size, 0)
})

test('a pre-existing verified file survives failed indexing and duplicate import', async () => {
  const copy = { digest, size: 17 }
  disk.set(destination, copy)
  assert.match(await pick(brokenDb, () => {}), /失败 1/)
  disk.set('cache/song', { ...copy })
  assert.match(await pick({ file: () => ({ ext: 'mp3' }) }, () => {}), /重复 1/)
  assert.equal(disk.size, 1)
  assert.equal(disk.get(destination), copy)
})

test('successful import keeps one private file and a matching database row', async () => {
  const rows = []
  const db = { file: () => null, saveFile: (row) => rows.push(row) }
  assert.match(await pick(db, () => {}), /导入 1/)
  assert.deepEqual(rows, [{ key: digest + '-17', ext: 'mp3', title: 'track', size: 17 }])
  assert.deepEqual([...disk.keys()], [destination])
})

test('canceling multi-select keeps completed audio and cleans pending cache copies before retry', async () => {
  const { db, rows, controller } = shared()
  const second = { uri: 'cache/two', name: 'two.wav', size: 17 }
  const third = { uri: 'cache/three', name: 'three.flac', size: 17 }
  const original = { uri: 'outside/original', name: 'original.mp3', size: 17 }
  assets.push(second, third, original)
  const copy = { digest: 'b'.repeat(32), size: 17 }
  disk.set(second.uri, { ...copy, onDigest: () => controller.abort() })
  disk.set(third.uri, { digest: 'c'.repeat(32), size: 17 })
  disk.set(original.uri, { digest: 'd'.repeat(32), size: 17 })
  const reports = []
  const result = await pick(db, (text) => reports.push(text), controller.signal)
  assert.equal(rows.size, 1)
  assert.deepEqual([...disk.keys()].sort(), [destination, original.uri])
  assert.equal(reports.length, 2)
  assert.match(result, /取消/)
  assert.match(result, /导入 1/)
  assert.doesNotMatch(result, /失败/)
  assets.length = 2
  disk.set('cache/song', { digest, size: 17 })
  disk.set(second.uri, copy)
  const retry = await pick(db, () => {})
  assert.match(retry, /导入 1/)
  assert.match(retry, /重复 1/)
  assert.equal(rows.size, 2)
})

test('cancel while verifying a staged repair keeps the old file and removes the staged copy', async () => {
  const { db, rows, controller } = shared()
  const damaged = { digest, size: 8 }
  disk.set(destination, damaged)
  disk.get('cache/song').onDigest = (uri) => {
    if (uri.endsWith('.part')) controller.abort()
  }
  const note = await pick(db, () => {}, controller.signal)
  assert.equal(disk.get(destination), damaged)
  assert.deepEqual([...disk.keys()], [destination])
  assert.equal(rows.size, 0)
  assert.match(note, /取消/)
})

test('canceling a check of an unindexed private file neither deletes nor indexes it', async () => {
  const { db, rows, controller } = shared()
  const orphan = { digest, size: 17, onDigest: () => controller.abort() }
  disk.set(destination, orphan)
  const note = await pick(db, () => {}, controller.signal)
  assert.equal(rows.size, 0)
  assert.equal(disk.get(destination), orphan)
  assert.deepEqual([...disk.keys()], [destination])
  assert.match(note, /取消/)
})

const indexed = { file: () => ({ ext: 'mp3' }) }
const backupPath = `${destination}.bak`

for (const [failure, old, replacement, db] of [
  ['partial move', { digest, size: 8 }, { partial: true }, indexed],
  ['corruption with unchanged size', { digest, size: 8 }, { corrupt: true }, indexed],
  ['failed final rename', { digest, size: 8 }, { failRename: true }, indexed],
  ['failed backup', { digest, size: 8, failRename: true }, {}, indexed],
  ['database failure', { digest: 'b'.repeat(32), size: 17 }, {}, brokenDb],
  ['unreadable existing file', { digest, size: 17, unreadable: true }, {}, indexed],
]) {
  test(`${failure} preserves the original private audio and removes temporary files`, async () => {
    disk.set(destination, old)
    Object.assign(disk.get('cache/song'), replacement)
    assert.match(await pick(db, () => {}), /失败 1/)
    assert.deepEqual([...disk.keys()], [destination])
    assert.equal(disk.get(destination), old)
  })
}

test('a successful repair discards the backup only after indexing succeeds', async () => {
  const old = { digest, size: 8 }
  disk.set(destination, old)
  let backedUp = false
  const db = {
    file: () => null,
    saveFile() {
      backedUp = [...disk.values()].includes(old) && disk.get(destination) !== old
    },
  }
  assert.match(await pick(db, () => {}), /导入 1/)
  assert.equal(backedUp, true)
  assert.deepEqual([...disk.keys()], [destination])
  assert.deepEqual(disk.get(destination), { digest, size: 17 })
})

test('failed cleanup after a committed repair keeps the new file and the backup', async () => {
  const old = { digest, size: 8, undeletable: true }
  disk.set(destination, old)
  assert.match(await pick(indexed, () => {}), /导入 1/)
  assert.deepEqual(disk.get(destination), { digest, size: 17 })
  assert.ok([...disk.values()].includes(old))
})

test('overlapping pickers cannot clean up a concurrent successful import', async () => {
  const old = { digest, size: 8 }
  disk.set(destination, old)
  const first = pick(indexed, () => {})
  const second = pick(indexed, () => {})
  const results = await Promise.all([first, second])
  assert.equal(results[1], null)
  assert.equal(results.filter((s) => /导入 1/.test(s)).length, 1)
  assert.deepEqual([...disk.keys()], [destination])
  assert.deepEqual(disk.get(destination), { digest, size: 17 })
})

for (const uri of ['external/song', 'cache/../external/song', 'cache/%2e%2e/external/song']) {
  test(`an external picker URI is never moved or deleted (${uri})`, async () => {
    disk.clear()
    assets[0].uri = uri
    const original = { digest, size: 17 }
    disk.set(assets[0].uri, original)
    assert.match(await pick(indexed, () => {}), /失败 1/)
    assert.equal(disk.get(assets[0].uri), original)
  })
}

test('a previous interrupted backup is restored before another failed import', async () => {
  const old = { digest, size: 8 }
  disk.set(backupPath, old)
  disk.get('cache/song').partial = true
  assert.match(await pick(indexed, () => {}), /失败 1/)
  assert.deepEqual([...disk.keys()], [destination])
  assert.equal(disk.get(destination), old)
})

test('conflicting backup and damaged destination both survive a retry', async () => {
  const old = { digest, size: 8 }
  const backup = { digest, size: 9 }
  disk.set(destination, old)
  disk.set(backupPath, backup)
  assert.match(await pick(indexed, () => {}), /失败 1/)
  assert.equal(disk.get(destination), old)
  assert.equal(disk.get(backupPath), backup)
})
