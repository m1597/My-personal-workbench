import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import * as lyrics from '../examples/component-host/music-lyrics.mjs'
await mkdir('tmp', { recursive: true })
const dir = await mkdtemp(path.resolve('tmp/lyrics-only-'))
const db = new DatabaseSync(':memory:')
const file = path.join(dir, 'sample.wav')
const check = (fetch, track = { title: '晨风', artist: '青禾', duration: 90 }, audio = file) =>
  lyrics.saveLyricReport(db, audio, fetch, track)
assert.equal(await check(async () => ''), '音源无词')
assert.equal(await check(async () => ({ instrumental: true })), '纯音乐')
assert.equal(
  await check(async () => {
    throw new DOMException('timeout', 'TimeoutError')
  }),
  '请求超时',
)
assert.equal(await check(async () => 'plain text'), '格式不适用')
assert.equal(await check(async () => '[02:30]错版'), '时长不符')
assert.equal(await check(async () => '[ti:晨风 (Live)]\n[00:05]错版'), '录音不符')
assert.equal(
  await check(async () => '[00:05]歌词', undefined, path.join(dir, 'missing', 'test.mp3')),
  '写入失败',
)
assert.equal(await check(async () => '[00:05]歌词'), '已保存')
await writeFile(lyrics.lyricPath(file), '手工歌词')
let requests = 0
assert.equal(
  await check(async () => {
    requests++
    return '[00:01]替换'
  }),
  '已有文件',
)
assert.equal(requests, 0)
assert.equal(await readFile(lyrics.lyricPath(file), 'utf8'), '手工歌词')
db.close()
console.log('PASS 歌词分类、录音和时长、手工文件保护')
