import assert from 'node:assert/strict'
import * as music from '../examples/component-host/music-download-diagnosis.mjs'
const src = { platform: 'wy', search: true }
const record = { id: 'fixture', name: '同一首歌', singer: '测试' }
const check = (song) =>
  music.verifyQueuePermission(src, song, '320k', true, new AbortController().signal)
await check({ ...record, allowPermanentSave: true })
await assert.rejects(check(record), /许可/)
await assert.rejects(check({ ...record, trial: true }), /试听/)
await assert.rejects(check({ ...record, allowPermanentSave: false }), /禁止/)
assert.throws(() => music.checkEncoding({ lossless: false, codec: 'MPEG' }, 'flac'), /编码/)
assert.throws(() => music.checkEncoding({ codecProfile: 'CBR', bitrate: 128000 }, '320k'), /编码/)
music.checkEncoding({ lossless: true, bitsPerSample: 24 }, 'flac24bit')
const official = { platform: 'wy', search: false }
const grants = async () => new Map([['42', ['128k']]])
await music.verifyQueuePermission(
  official,
  { id: '42' },
  '128k',
  true,
  new AbortController().signal,
  grants,
)
await assert.rejects(
  music.verifyQueuePermission(
    official,
    { id: '42' },
    '320k',
    true,
    new AbortController().signal,
    grants,
  ),
  /许可/,
)
console.log('PASS 授权消失、仅试听、禁止下载、假无损和码率降级')
