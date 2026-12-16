import test from 'node:test'
import assert from 'node:assert/strict'
import { readManifest, audioKey, audioSuffix } from '../src/manifest.ts'
import { fixture } from './sqlite-fixture.mjs'

const recording = {
  id: 'A',
  title: '海',
  artist: '林',
  fileName: '海.mp3',
  size: 17,
  md5: 'a'.repeat(32),
}
const live = { ...recording, id: 'B', title: '海（现场）', md5: 'b'.repeat(32) }
const missing = { ...recording, id: 'lost', fileName: null, size: null, md5: null }
const list = {
  format: 'fitbay.music.playlist',
  version: 1,
  id: 'listen_1',
  name: '晴天',
  tracks: [recording, missing, live, recording],
}
const parse = (v) => readManifest(JSON.stringify(v))
const file = (item) => ({
  key: audioKey(item.md5, item.size),
  ext: 'mp3',
  title: '已改名',
  size: item.size,
})

test('v1 preserves item IDs, order, repeats and null media', () => {
  const data = parse(list)
  assert.equal(data.id, 'pc:listen_1')
  assert.deepEqual(
    data.tracks.map((t) => t.id),
    ['A', 'lost', 'B', 'A'],
  )
  assert.equal(data.tracks[1].key, null)
  assert.equal(data.tracks[0].key, file(recording).key)
  assert.equal(audioSuffix('a.FLAC'), 'flac')
})

test('reject ambiguous IDs, unsafe paths, oversized and invalid metadata', () => {
  for (const patch of [
    { fileName: '../x.mp3' },
    { fileName: 'C:\\x.mp3' },
    { size: 0 },
    { size: 1.5 },
    { id: '../a' },
    { artist: '' },
    { title: 'a'.repeat(513) },
    { fileName: 'a.exe' },
    { md5: null },
    { md5: '1' },
    { md5: live.md5 },
  ]) {
    assert.throws(() => parse({ ...list, tracks: [recording, { ...recording, ...patch }] }))
  }
  for (const patch of [
    { version: 2 },
    { id: 'local:1' },
    { format: '' },
    { tracks: Array(10001).fill(recording) },
  ]) {
    assert.throws(() => parse({ ...list, ...patch }))
  }
  assert.throws(() => audioKey('../bad', 3))
  assert.throws(() => audioSuffix('noextension'))
})

test('audio before or after a manifest joins strictly by digest and size, duplicates use one file', () => {
  const { library: lib, open } = fixture()
  lib.saveFile(file(live))
  const manifest = parse(list)
  lib.importList(manifest)
  assert.deepEqual(
    lib.rows(manifest.id).map((x) => x.ext),
    [null, null, 'mp3', null],
  )
  lib.saveFile(file({ ...recording, size: 34 }))
  assert.equal(lib.rows(manifest.id)[0].ext, null)
  lib.saveFile(file(recording))
  lib.saveFile(file(recording))
  assert.equal(lib.rows('').length, 3)
  assert.equal(lib.rows('')[1].title, '已改名')
  const restored = open()
  assert.deepEqual(
    restored.rows(manifest.id).map((x) => x.title),
    ['海', '海', '海（现场）', '海'],
  )
  assert.equal(restored.lists()[0].ready, 3)
  assert.equal(restored.rows(manifest.id, 2, 1)[0].title, '海（现场）')
})

test('refresh replaces the same desktop playlist only, local playlist and files survive', () => {
  const { library: lib } = fixture()
  lib.saveFile(file(recording))
  const manifest = parse(list)
  lib.importList(manifest)
  const local = lib.createList('我的歌单')
  lib.append(local, lib.rows(manifest.id)[0])
  lib.append(local, lib.rows(manifest.id)[0])
  assert.throws(() => lib.append(manifest.id, lib.rows('')[0]))
  lib.importList(parse({ ...list, name: '晴天 2', tracks: [live] }))
  assert.equal(lib.lists().length, 2)
  assert.equal(lib.rows(local).length, 2)
  lib.removeEntry(local, lib.rows(local)[0].pos)
  assert.equal(lib.rows(local).length, 1)
  assert.equal(lib.rows(manifest.id)[0].ext, null)
  assert.equal(lib.rows('').length, 1)
})

test('SQL failure rolls back the entire desktop refresh', () => {
  const { library: lib, db } = fixture()
  lib.importList(parse(list))
  db.exec("CREATE TRIGGER fault BEFORE INSERT ON entries BEGIN SELECT raise(ABORT,'fault'); END")
  assert.throws(() => lib.importList(parse({ ...list, name: '错误' })), /fault/)
  assert.equal(lib.lists()[0].name, list.name)
  assert.equal(lib.rows(parse(list).id).length, 4)
})

test('removing and re-adding a local song cannot restore a deleted entry’s progress', () => {
  const { library: lib, open } = fixture()
  lib.saveFile(file(recording))
  const album = lib.createList('通勤')
  const row = lib.rows('')[0]
  lib.append(album, row)
  lib.append(album, row)
  const [first, second] = lib.rows(album)
  lib.remember(album, second, 48)
  lib.removeEntry(album, first.pos)
  assert.equal(
    open().restore().seconds,
    48,
    'removing another entry must keep the current position',
  )
  lib.removeEntry(album, second.pos)
  lib.append(album, row)
  lib.append(album, row)
  assert.equal(open().restore(), null)
  assert.equal(lib.rows('').length, 1)
})

test('creating a playlist with a song leaves no empty playlist if the first write fails', () => {
  const { library: lib, db } = fixture()
  lib.saveFile(file(recording))
  const track = lib.rows('')[0]
  db.exec("CREATE TRIGGER fault BEFORE INSERT ON entries BEGIN SELECT raise(ABORT,'fault'); END")
  assert.throws(() => lib.createList('途中', track), /fault/)
  assert.deepEqual(lib.lists(), [])
  db.exec('DROP TRIGGER fault')
  const id = lib.createList('途中', track)
  assert.equal(lib.lists().length, 1)
  assert.equal(lib.rows(id)[0].key, track.key)
})

test('a late player update cannot overwrite valid progress after its entry was removed', () => {
  const { library: lib } = fixture()
  lib.saveFile(file(recording))
  const song = lib.rows('')[0]
  const list = lib.createList('练习')
  lib.append(list, song)
  const stale = lib.rows(list)[0]
  lib.removeEntry(list, stale.pos)
  lib.remember('', song, 12)
  lib.remember(list, stale, 48)
  assert.equal(lib.restore()?.seconds, 12)
})

test('queue windows are bounded and preserve duplicate positions when missing items are skipped', () => {
  const { library: lib, open } = fixture()
  const manifest = parse({ ...list, tracks: Array(2500).fill(list.tracks).flat() })
  lib.importList(manifest)
  lib.saveFile(file(recording))
  const queue = lib.queue(manifest.id, 4000)
  assert.equal(queue.before, true)
  assert.equal(queue.after, true)
  assert.ok(queue.items.length <= 12)
  assert.deepEqual(
    queue.items.slice(queue.index, queue.index + 3).map((r) => r.pos),
    [4000, 4003, 4004],
  )
  assert.equal(lib.queue(manifest.id, 4001), null)
  lib.remember(manifest.id, queue.items[queue.index], 21.2)
  const fresh = open()
  assert.equal(fresh.restore().seconds, 21.2)
  assert.equal(fresh.restore().queue.items[fresh.restore().queue.index].pos, 4000)
  fresh.importList(parse(list))
  assert.equal(fresh.restore(), null)
})

test('rolling through 10,000 items in either direction preserves positions and bounds', () => {
  const { library: lib } = fixture()
  const data = parse({ ...list, tracks: Array(10000).fill(recording) })
  lib.importList(data)
  lib.saveFile(file(recording))
  for (const direction of [1, -1]) {
    let pos = direction === 1 ? 0 : 9999
    for (;;) {
      const window = lib.queue(data.id, pos)
      assert.equal(window.items[window.index].pos, pos)
      assert.ok(window.items.length <= 12)
      const next = window.items.at(direction === 1 ? -1 : 0).pos
      assert.ok((next - pos) * direction > 0)
      if (!(direction === 1 ? window.after : window.before)) {
        assert.equal(next, direction === 1 ? 9999 : 0)
        break
      }
      pos = next
    }
  }
})

test('changed recording at the same position never inherits playback progress', () => {
  const { library: lib } = fixture()
  lib.saveFile(file(live))
  lib.saveFile(file(recording))
  const manifest = parse(list)
  lib.importList(manifest)
  lib.remember(manifest.id, lib.rows(manifest.id)[0], 88)
  lib.importList(manifest)
  assert.equal(lib.restore().seconds, 88)
  lib.importList(parse({ ...list, tracks: [live] }))
  assert.equal(lib.restore(), null)
  lib.importList(manifest)
  assert.equal(lib.restore(), null, 'a later refresh must not revive invalidated progress')
  assert.equal(lib.queue('', 1).before, false)
  assert.equal(lib.queue('', 1).after, false)
})

test('browsing a long list evicts old pages without losing duplicate entries', () => {
  const { library: lib } = fixture()
  const data = parse({ ...list, tracks: Array(2500).fill(list.tracks).flat() })
  lib.importList(data)
  const view = lib.view(data.id)
  assert.equal(view.count, 10000)
  const first = view.at(0)
  assert.equal(view.at(0), first)
  for (let i = 1; i < 10000; i += 157) assert.equal(view.at(i).pos, i)
  assert.deepEqual(view.at(0), first)
  assert.notEqual(view.at(0), first)
})

test('library pages and rolling queues use ordered indexes without a temporary sort', () => {
  const plans = []
  const { library: lib } = fixture(plans)
  const data = parse({ ...list, tracks: Array(10000).fill(recording) })
  lib.importList(data)
  lib.saveFile(file(recording))
  for (const [id, pos] of [
    [data.id, 9900],
    ['', 1],
  ]) {
    const page = lib.view(id)
    assert.equal(page.at(page.count - 1).title, recording.title)
    const queue = lib.queue(id, pos)
    assert.equal(queue.items[queue.index].pos, pos)
  }
  assert.equal(plans.length, 6)
  assert.deepEqual(
    plans.flat().filter((step) => /TEMP B-TREE FOR ORDER BY/i.test(step)),
    [],
  )
})
