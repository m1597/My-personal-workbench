import { registerHooks } from 'node:module'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { MusicStore } from '../components/music/store.mjs'
import { recording } from '../components/music/offline-source.mjs'
import { localLines, lyricPath } from '../examples/component-host/music-lyrics.mjs'
import { pane, find, nodes, tick } from './check-music-pane-fixture.mjs'
const hook = registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('./music/') && ctx.parentURL?.includes('/examples/component-host/'))
      return {
        shortCircuit: true,
        url: new URL('../components/music/' + spec.slice(8), import.meta.url).href,
      }
    return next(spec, ctx)
  },
})
const { forgetLocal } = await import('../examples/component-host/daily-lifecycle.mjs')
hook.deregister()
await mkdir('tmp', { recursive: true })
const dir = await mkdtemp(path.resolve('tmp/music-playback-'))
let store = new MusicStore(dir)
const ids = []
for (const title of ['风', '雨', '云', '雪']) {
  const file = path.join(dir, title + '.wav')
  await writeFile(file, recording('fitbay-tone-1'))
  store.library.upsert({ title, file, artist: '样本', album: '合辑', duration: 20 })
  ids.push(store.db.prepare('SELECT id FROM local_tracks WHERE file=?').get(file).id)
}
const [a, b, c, d] = ids
const online = 'online-recording-' + 'a'.repeat(64)
store.library.rememberOnline({
  id: online,
  title: '风',
  artist: '样本',
  album: '合辑',
  duration: 20,
})
store.db
  .prepare('INSERT INTO online_recording_sources VALUES(?,?,?,?,?,?,?)')
  .run(online, 'fake', 'wy', '1', '320k', '{}', '{"catalogScope":"offline"}')
store.db
  .prepare(
    'INSERT INTO recording_copies(version,local,automatic,source,platform,sourceId,quality,artScope) VALUES(?,?,?,?,?,?,?,?)',
  )
  .run('version', a, 0, 'fake', 'wy', '1', '320k', 'offline')
await writeFile(lyricPath(store.library.row(a).file), '[00:01]离线歌词')
function checkpoint(id, queue, at, occurrence = 0, pending = []) {
  store.set('play-queue', JSON.stringify(queue))
  store.set('queue-occurrence', String(occurrence))
  store.set('pending-album', JSON.stringify(pending))
  store.checkpoint(id, at)
}
const noop = () => {}
const sub = () => noop
let lyricRead
let refused, libraryChanged
const played = []
const music = {
  musicGuide: async () => ({}),
  onLibraryChanged: (fn) => {
    libraryChanged = fn
    return noop
  },
  onLyricsSaved: sub,
  onLyricLocked: sub,
  refreshLocal: async () => {},
  state: async () => ({ ...store.snapshot(), prefs: { startup: 'pause' } }),
  localSource: async (id) => {
    if (id === refused) throw Error('不可用')
    return 'fitbay-audio://track/' + id
  },
  mediaFailed: async () => undefined,
  playQueue: async (...args) => {
    played.push(args)
    checkpoint(...args)
  },
  setQueue: async (queue, occurrence, pending) =>
    checkpoint(store.snapshot().current, queue, 0, occurrence, pending),
  progress: async () => {},
  setRepeatOne: async () => {},
  lyrics: async (id) => {
    if (!id.startsWith('local-')) return []
    const row = store.library.row(id)
    lyricRead = localLines(row.file, row, true)
    return lyricRead
  },
  lyricTiming: async (id) => (id === a ? 500 : 0),
}
async function mount() {
  let Music
  const ui = await pane('component', music, {
    document: { getElementById: () => ({}) },
    window: {
      addEventListener: noop,
      removeEventListener: noop,
      musicPlugins: { list: async () => [] },
      musicWindow: {
        status: async () => ({ presentation: 'full' }),
        subscribe: sub,
        onTransport: sub,
        thumbnailState: noop,
      },
    },
    modules: {
      'react-dom/client': {
        createRoot: () => ({
          render: (el) => {
            Music = el.type
          },
        }),
      },
      '../../src/renderer/src/app/ComponentTheme': {
        configureBackdrop: noop,
        ComponentTheme: 'theme',
      },
      './songRow': { setSongDoubleClickTime: noop, cancelCredit: noop },
      './LibraryCatalogPage': { useCatalogNavigation: () => ({ locations: [] }) },
      './useLibrarySearch': { useLibrarySearch: () => ({ query: '' }) },
      './useMissingLyrics': { useMissingLyrics: () => ({}) },
      './localSearch': { filterLocalSongs: (r) => r },
      './RecommendationReferences': { useReferencePreview: noop },
      './PlayerOptionsPane': { useOutputDevice: noop },
      './playbackError': { userMessage: String, playbackReason: String },
      './SongCredits': { songAlbum: (r) => r.album, SongCatalog: { Provider: 'catalog' } },
      './LibraryPane': { formatTime: String, LibraryPane: 'LibraryPane' },
      './listeningClips': { listeningCues: async () => null },
    },
  })
  const render = () => ui.render(Music, {})
  const audio = {
    load: noop,
    removeAttribute() {
      this.src = ''
    },
    duration: 20,
    currentTime: 0,
    paused: true,
    pause() {
      this.paused = true
    },
    async play() {
      this.paused = false
    },
  }
  find(render(), 'audio').ref.current = audio
  await tick()
  return { render, audio, close: ui.close }
}
const control = (tree, name) => nodes(tree).find((n) => n.props['aria-label'] === name)?.props
checkpoint(online, [online, b], 6)
store.db.close()
store = new MusicStore(dir)
assert.equal(store.snapshot().onlineTracks[0].localCopy, a)
const restored = await mount()
control(restored.render(), '打开歌词页').onClick()
restored.render()
await lyricRead
await tick()
restored.render()
await tick()
const player = find(restored.render(), 'NowPlaying')
assert.deepEqual(player.lines, [[1, '离线歌词']])
assert.equal(player.offset, 500)
assert.equal(player.coverId, a)
assert.equal(player.trackId, online)
restored.close()
checkpoint(a, [a, b, a, c, d], 8, 0, [b, a, c])
const repeated = await mount()
find(repeated.render(), 'PlaybackQueue').play(a, 1)
await tick()
assert.equal(store.snapshot().queueOccurrence, 1)
assert.equal(store.snapshot().position, 0)
assert.deepEqual(store.snapshot().pendingAlbum, [c], '手动跳至第二次出现的录音应消耗已跳过的插播项')
repeated.close()
checkpoint(a, [a, b], 2)
const shuffled = await mount()
control(shuffled.render(), '当前顺序播放，切换为随机播放').onClick()
find(shuffled.render(), 'LibraryPane').playRow(c)
await tick()
const q = find(shuffled.render(), 'PlaybackQueue')
assert.equal(q.index, 0, '从曲库另选录音后，随机队列仍须定位到当前曲目')
assert.deepEqual([...q.order].sort(), [...ids].sort())
refused = d
find(shuffled.render(), 'LibraryPane').playRow(d)
await tick()
assert.deepEqual(
  find(shuffled.render(), 'PlaybackQueue').order,
  q.order,
  '切歌失败不替换有效随机队列',
)
refused = undefined
shuffled.close()
async function failCurrent(view) {
  const audio = view.audio
  audio.currentSrc = audio.src
  find(view.render(), 'audio').onError({ currentTarget: audio })
  await tick()
}
const original = [a, b, online]
checkpoint(a, original, 0)
const tail = await mount()
control(tail.render(), '当前顺序播放，切换为随机播放').onClick()
find(tail.render(), 'LibraryPane').playAlbum(online, original, false)
await tick()
const visible = find(tail.render(), 'PlaybackQueue').order
assert.equal(visible[0], online)
assert.deepEqual([...visible].sort(), [...original].sort())
await failCurrent(tail)
assert.equal(store.snapshot().current, visible[1], '原队尾随机起播失败后应接续当前可见的下一首')
assert.deepEqual(played.at(-1)[1], original, '宿主不得收到随机顺序')
assert.equal(played.at(-1)[3], 0)
tail.close()

// 先完成加载、后刷新快照的间隙发生错误，顺序已经切换。
checkpoint(a, original, 0)
const early = await mount()
control(early.render(), '当前顺序播放，切换为随机播放').onClick()
const readState = music.state
const stale = await readState()
music.state = async () => stale
find(early.render(), 'LibraryPane').playAlbum(online, original, false)
await tick()
music.state = readState
const beforeSnapshot = find(early.render(), 'PlaybackQueue').order
await failCurrent(early)
assert.equal(store.snapshot().current, beforeSnapshot[1], '快照刷新前应使用已经显示的随机顺序')
assert.deepEqual(store.snapshot().queue, original)
early.close()

checkpoint(online, [online, a], 0)
const inserted = await mount()
find(inserted.render(), 'PlaybackQueue').play(online)
await tick()
find(inserted.render(), 'LibraryPane').queueAlbumNext([c, b])
await tick()
assert.deepEqual(store.snapshot().queue, [online, c, b, a])
await failCurrent(inserted)
assert.equal(store.snapshot().current, c, '失败应遵守插播后顺序')
assert.deepEqual(store.snapshot().queue, [online, c, b, a])
assert.deepEqual(store.snapshot().pendingAlbum, [b])
inserted.close()

checkpoint(online, [online, b, online, c], 0, 1)
const reset = await mount()
find(reset.render(), 'PlaybackQueue').play(online)
await tick()
find(reset.render(), 'LibraryPane').queueAlbumNext([a, online])
await tick()
assert.equal(store.snapshot().queueOccurrence, 0)
await failCurrent(reset)
assert.equal(store.snapshot().current, a, '插播包含当前歌曲的专辑后应使用重置的位置')
reset.close()

// 失败诊断未返回时，用户仍可切换播放模式。
checkpoint(online, original, 0)
const changed = await mount()
find(changed.render(), 'PlaybackQueue').play(online)
await tick()
const diagnosis = Promise.withResolvers()
const report = music.mediaFailed
music.mediaFailed = () => diagnosis.promise
await failCurrent(changed)
control(changed.render(), '当前顺序播放，切换为随机播放').onClick()
const newOrder = find(changed.render(), 'PlaybackQueue').order
diagnosis.resolve()
await tick()
assert.equal(store.snapshot().current, newOrder[1], '失败诊断返回前切换模式，应按新顺序接续')
assert.deepEqual(store.snapshot().queue, original)
music.mediaFailed = report
changed.close()

// 顺序模式跳过离线项，并保持宿主原队列。手动切歌优先于迟到的诊断。
store.db.prepare('UPDATE local_tracks SET available=0 WHERE id=?').run(b)
checkpoint(online, [online, b, c], 0)
const sequential = await mount()
find(sequential.render(), 'PlaybackQueue').play(online)
await tick()
await failCurrent(sequential)
assert.equal(store.snapshot().current, c)
assert.deepEqual(store.snapshot().queue, [online, b, c])
sequential.close()
store.db.prepare('UPDATE local_tracks SET available=1 WHERE id=?').run(b)
checkpoint(online, [online, b, c], 0)
const manual = await mount()
find(manual.render(), 'PlaybackQueue').play(online)
await tick()
const slow = Promise.withResolvers()
music.mediaFailed = () => slow.promise
await failCurrent(manual)
find(manual.render(), 'PlaybackQueue').play(c, 0)
await tick()
slow.resolve()
await tick()
assert.equal(store.snapshot().current, c, '迟到的错误不能覆盖手动切歌')
music.mediaFailed = report
manual.close()

const other = 'online-recording-' + 'b'.repeat(64)
store.library.rememberOnline({
  id: other,
  title: '雾',
  artist: '样本',
  album: '合辑',
  duration: 20,
})
checkpoint(online, [other, online], 0)
const exhaustion = await mount()
control(exhaustion.render(), '当前顺序播放，切换为随机播放').onClick()
find(exhaustion.render(), 'PlaybackQueue').play(online)
await tick()
await failCurrent(exhaustion)
assert.equal(store.snapshot().current, other)
const atEnd = played.length
await failCurrent(exhaustion)
assert.equal(played.length, atEnd, '随机列表耗尽后不得转入下一轮持续重试')
exhaustion.close()

checkpoint(online, [online, online], 0)
const consecutive = await mount()
find(consecutive.render(), 'PlaybackQueue').play(online)
await tick()
await failCurrent(consecutive)
assert.equal(store.snapshot().queueOccurrence, 1)
const endCount = played.length
await failCurrent(consecutive)
assert.equal(played.length, endCount, '整列失败不应绕回队首')
consecutive.close()

checkpoint(online, [online, b, online, c], 1)
const recovery = await mount()
find(recovery.render(), 'PlaybackQueue').play(online)
await tick()
find(recovery.render(), 'PlaybackQueue').play(online, 1)
await tick()
assert.equal(store.snapshot().queueOccurrence, 1)
await failCurrent(recovery)
assert.equal(
  store.snapshot().current,
  c,
  '同源重复曲目失败时必须从第二个位置接续，不能跳回第一个位置之后',
)
recovery.close()
console.log('PASS 随机末尾起播、插播、重复位置、顺播跳过离线、诊断期间切换、失败不回绕')
checkpoint(a, [a, b, d], 0)
const removal = await mount()
find(removal.render(), 'PlaybackQueue').play(a)
await tick()
const checkpointWait = Promise.withResolvers()
const released = []
music.progress = () => {
  music.progress = async () => {}
  return checkpointWait.promise
}
music.release = async (src) => released.push(src)
const removed = [...forgetLocal(store, [a])]
libraryChanged(removed)
await tick()
assert.equal(removal.audio.paused, true)
assert.equal(store.snapshot().current, '')
assert.deepEqual(store.snapshot().queue, [b, d])
find(removal.render(), 'LibraryPane').playRow(b)
await tick()
assert.equal(removal.audio.src, 'fitbay-audio://track/' + b)
checkpointWait.resolve()
await tick()
assert.equal(removal.audio.src, 'fitbay-audio://track/' + b, '移除当前歌的延迟清理不能清空新歌')
assert.equal(store.snapshot().current, b)
assert.ok(!released.includes(undefined), '过期清理不得释放新曲的播放授权')
removal.close()
store.db.close()
console.log('PASS 重开后副本歌词与封面标识、重复位置接续、随机换列表、移除时切歌')
