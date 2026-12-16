import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises'
import path from 'node:path'
import * as lyrics from '../examples/component-host/music-lyrics.mjs'
await mkdir('tmp', { recursive: true })
const dir = await mkdtemp(path.resolve('tmp/missing-lyrics-'))
const db = new DatabaseSync(':memory:')
db.exec(
  'CREATE TABLE local_tracks(id TEXT PRIMARY KEY,file TEXT,available INTEGER,awaitingLocation INTEGER,listed INTEGER)',
)
const store = { db, library: { acceptsVolume: async (file) => !file.endsWith('wrong.wav') } }
for (const key of ['manual', 'empty', 'absent', 'gone', 'offline', 'wrong', 'pending', 'hidden']) {
  const file = path.join(dir, key + '.wav')
  db.prepare('INSERT INTO local_tracks VALUES(?,?,?,?,?)').run(
    'local-' + key,
    file,
    Number(key !== 'offline'),
    Number(key === 'pending'),
    Number(key !== 'hidden'),
  )
  if (key !== 'gone') await writeFile(file, 'audio')
  if (['manual', 'empty'].includes(key))
    await writeFile(lyrics.lyricPath(file), key === 'empty' ? '' : '手工内容')
}
const ids = [
  'manual',
  'empty',
  'absent',
  'gone',
  'offline',
  'wrong',
  'pending',
  'hidden',
  'absent',
  'unknown',
].map((k) => 'local-' + k)
assert.deepEqual(await lyrics.missingLyrics(store, ids), ['local-absent'])
await writeFile(path.join(dir, 'absent.lrc'), '补取前手工写入')
assert.deepEqual(await lyrics.missingLyrics(store, ids), [])
assert.equal(await readFile(path.join(dir, 'manual.lrc'), 'utf8'), '手工内容')
for (const invalid of [null, [dir], ['local-../../secret'], [1], Array(1001).fill('local-test')])
  await assert.rejects(lyrics.missingLyrics(store, invalid), /无效/)
db.close()
console.log('PASS 仅报告确实缺失的本地 LRC，保护手工、空文件和离线曲目，按 ID 去重并复核')
