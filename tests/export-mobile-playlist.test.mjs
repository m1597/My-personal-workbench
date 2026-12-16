import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { writeFixtureRecording } from '../scripts/music-recording-fixture.mjs'

const script = path.resolve('scripts/export-mobile-playlist.mjs')
async function fixture(t) {
  const base = path.resolve('tmp')
  await mkdir(base, { recursive: true })
  const root = await mkdtemp(path.join(base, 'mobile-playlist-'))
  t.after(async () => {
    assert.equal(path.dirname(root), base)
    await rm(root, { recursive: true, force: true })
  })
  const music = path.join(root, '我的音乐')
  await mkdir(music)
  const input = path.join(root, '我的歌单.m3u8')
  const output = path.join(root, '手机.fitbay.json')
  const run = (...args) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    })
  return { root, music, input, output, run }
}

test('保留桌面歌单顺序、重复项和失效项，音频按内容匹配，清单不携带目录', async (t) => {
  const { root, music, input, output, run } = await fixture(t)
  const first = path.join(music, '海 岸.wav')
  const other = path.join(root, '第二个目录')
  await mkdir(other)
  await writeFile(first, 'abc')
  await writeFixtureRecording(path.join(other, '海 岸.wav'), 1, 7)
  await writeFile(
    input,
    ['\ufeff#EXTM3U', first, '我的音乐/丢失.wav', '第二个目录/海 岸.wav', first, ''].join('\r\n'),
  )
  const args = ['--root', music, '--root', other]
  const result = run(input, output, ...args)
  assert.equal(result.status, 0, result.stderr)
  const raw = await readFile(output, 'utf8')
  assert.doesNotMatch(raw, /我的音乐|第二个目录|mobile-playlist-|[\\/]/)
  const list = JSON.parse(raw)
  assert.match(list.id, /^[a-zA-Z0-9_-]{1,128}$/)
  assert.equal(list.format, 'fitbay.music.playlist')
  assert.equal(list.version, 1)
  assert.equal(list.name, '我的歌单')
  assert.equal(list.tracks.length, 4)
  const [a, missing, b, repeated] = list.tracks
  assert.match(a.id, /^[a-zA-Z0-9_-]{1,128}$/)
  assert.deepEqual(a, {
    id: a.id,
    title: '海 岸',
    artist: '未知艺人',
    fileName: '海 岸.wav',
    size: 3,
    md5: '900150983cd24fb0d6963f7d28e17f72',
  })
  assert.deepEqual(repeated, a)
  assert.notEqual(a.id, b.id)
  assert.equal(b.size, 112044)
  assert.equal(missing.title, '丢失')
  assert.deepEqual([missing.fileName, missing.size, missing.md5], [null, null, null])
  const again = path.join(root, '更新.fitbay.json')
  await writeFile(input, [first, first].join('\n'))
  assert.equal(run(input, again, ...args).status, 0)
  assert.deepEqual(JSON.parse(await readFile(again, 'utf8')), { ...list, tracks: [a, a] })
})

test('跨块读取全部内容，文件改名不影响匹配，标签中的本机路径不外发', async (t) => {
  const { root, music, output, run } = await fixture(t)
  const input = path.join(root, '标签.m3u')
  const first = path.join(music, '同名.wav')
  await writeFixtureRecording(first, 7, 20)
  const audio = await readFile(first)
  function chunk(tag, data) {
    const header = Buffer.alloc(8)
    header.write(tag)
    header.writeUInt32LE(data.length, 4)
    return Buffer.concat([header, data, Buffer.alloc(data.length % 2)])
  }
  const tags = chunk(
    'LIST',
    Buffer.concat([
      Buffer.from('INFO'),
      chunk('INAM', Buffer.from('New Recording\0')),
      chunk('IART', Buffer.from('D:/private/user/path.wav\0')),
    ]),
  )
  const bytes = Buffer.concat([audio.subarray(0, 36), tags, audio.subarray(36)])
  bytes.writeUInt32LE(bytes.length - 8, 4)
  await writeFile(first, bytes)
  const second = path.join(music, '新文件名.wav')
  await writeFile(second, bytes)
  await writeFile(input, [first, second].join('\n'))
  const result = run(input, output, '--root', music)
  assert.equal(result.status, 0, result.stderr)
  const raw = await readFile(output, 'utf8')
  const [a, b] = JSON.parse(raw).tracks
  assert.equal(a.md5, createHash('md5').update(bytes).digest('hex'))
  assert.equal(a.id, b.id)
  assert.equal(a.title, 'New Recording')
  assert.doesNotMatch(raw, /private/)
})

test('仅接受授权目录内的本机普通音频，禁止邻近前缀、目录联接和网络路径', async (t) => {
  const { root, music, input, output, run } = await fixture(t)
  const other = path.join(root, '我的音乐-私人')
  await mkdir(other)
  await symlink(other, path.join(music, '跳转'), 'junction')
  await writeFile(path.join(other, '私人.mp3'), 'secret')
  await writeFile(path.join(music, 'private.json'), 'secret')
  await writeFile(
    input,
    [
      '#EXTM3U',
      '我的音乐/../我的音乐-私人/私人.mp3',
      '我的音乐/跳转/私人.mp3',
      '我的音乐/private.json',
      'https://example.invalid/private.mp3?token=secret',
      '//example.invalid/private/file.mp3',
      '我的音乐/sample.mp3:hidden.mp3',
    ].join('\n'),
  )
  const result = run(input, output, '--root', music)
  assert.equal(result.status, 0, result.stderr)
  const raw = await readFile(output, 'utf8')
  assert.doesNotMatch(raw + result.stderr + result.stdout, /example\.invalid|secret|hidden/)
  const { tracks } = JSON.parse(raw)
  assert.equal(tracks.length, 6)
  assert.doesNotMatch(tracks[0].title, /私人/)
  for (const row of tracks) {
    assert.deepEqual([row.fileName, row.size, row.md5], [null, null, null])
  }
})

test('拒绝隐式授权、覆盖已有文件、无效编码与超限歌单，失败不保留截断的清单', async (t) => {
  const { root, music, input, output, run } = await fixture(t)
  await writeFile(input, '音乐.mp3')
  const args = ['--root', music]
  assert.match(run(input, output).stderr, /--root/)
  await assert.rejects(stat(output), { code: 'ENOENT' })
  assert.notEqual(run(input, input, ...args).status, 0)
  assert.equal(await readFile(input, 'utf8'), '音乐.mp3')
  const target = path.join(root, '已有.fitbay.json')
  await writeFile(target, 'unchanged')
  assert.notEqual(run(input, target, ...args).status, 0)
  assert.equal(await readFile(target, 'utf8'), 'unchanged')
  for (const [data, reason] of [
    [Buffer.from([0xff, 0xfa]), /UTF-8/],
    ['音乐.mp3\n'.repeat(10001), /10000/],
    [`#${'海'.repeat(300)}\n`.repeat(10000), /8 MiB/],
  ]) {
    await writeFile(input, data)
    const result = run(input, output, ...args)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, reason)
    await assert.rejects(stat(output), { code: 'ENOENT' })
  }
})
