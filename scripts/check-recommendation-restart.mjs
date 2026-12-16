import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { MusicStore } from '../components/music/store.mjs'
import { recording } from '../components/music/offline-source.mjs'
await mkdir('tmp', { recursive: true })
const dir = await mkdtemp(path.resolve('tmp/music-round2-'))
const output = path.join(dir, 'songs')
await mkdir(output)
const file = path.join(output, '已保存.wav')
const wave = recording('fitbay-tone-1')
await writeFile(file, wave)
await writeFile(path.join(output, '已保存.lrc'), '手工歌词')
let store = new MusicStore(dir)
try {
  store.set('music-recommend-dir', output)
  const batch = store.saveSuggestions(
    '重启测试',
    ['已保存', '待选择'].map((title) => ({ title, artist: '测试', reason: '样本' })),
    '待处理',
    undefined,
    2,
  )
  store.library.upsert({ file, title: '已保存', artist: '测试', album: '', duration: 20 })
  const local = store.db.prepare('SELECT id FROM local_tracks WHERE file=?').get(file).id
  const [saved, waiting] = store.db
    .prepare('SELECT id FROM items WHERE batch=? ORDER BY rowid')
    .all(batch)
  store.db.prepare('UPDATE recommended_items SET local=? WHERE item=?').run(local, saved.id)
  store.status(saved.id, '已入库')
  store.status(waiting.id, '待选录音')
  store.db
    .prepare(
      "UPDATE recommendation_runs SET state='completed',message='候选已就绪，请选择录音' WHERE batch=?",
    )
    .run(batch)
  assert.equal(store.snapshot().batches[0].candidateCount, 1)
  store.db.close()
  store = new MusicStore(dir)
  const current = store.snapshot().batches[0]
  assert.equal(current.candidateCount, 0)
  assert.equal(current.retryableCount, 1)
  assert.deepEqual(
    store.retryableRecommendations(batch).map((row) => row.id),
    [waiting.id],
  )
  assert.deepEqual(store.library.playlists().find((p) => p.system).tracks, [local])
  assert.doesNotMatch(current.message, /候选已就绪/)
  assert.match(current.message, /重新匹配/)
  store.expireRecommendations('2999-01-01')
  assert.equal(store.recommendationSlots(batch), 0)
  assert.deepEqual(store.retryableRecommendations(batch), [])
  assert.deepEqual(await readdir(output), ['已保存.lrc', '已保存.wav'])
  assert.deepEqual(await readFile(file), wave)
  assert.equal(await readFile(path.join(output, '已保存.lrc'), 'utf8'), '手工歌词')
  assert.equal(store.db.prepare('SELECT count(*) n FROM retiring_daily_batches').get().n, 0)
  console.log('PASS 重启后手动匹配、已入库与未选候选分离、跨日保留录音与手工歌词')
} finally {
  store.db.close()
}
