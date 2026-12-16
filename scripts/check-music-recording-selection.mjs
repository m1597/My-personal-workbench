import assert from 'node:assert/strict'
import { recordingGroups, recordingSelection } from '../components/music/recordingSelection.ts'
const song = (key, title, extra = {}) => ({
  key,
  onlineId: key,
  title,
  artist: '艺人',
  album: '专辑',
  quality: ['320k'],
  ...extra,
})
const rows = [
  song('blocked', 'A-B', { blocked: '无许可' }),
  song('live', 'A-B（Live）'),
  song('cover', 'A-B (Cover 原唱)'),
  song('coverLive', 'A-B - Cover 原唱 (Live)'),
  song('explicit', '另一首', { isCover: true }),
  song('local', '已有', { localId: 'saved' }),
  song('low', '低音质', { quality: ['128k'] }),
  song('unknown', 'Cover Story'),
  song('remix', 'A-B - Remix'),
]
const keys = (items) => items.map((item) => item.key)
const hidden = recordingGroups(rows, false, '320k')
assert.deepEqual(
  hidden
    .flatMap((g) => keys(g.items))
    .filter((k) => ['cover', 'explicit', 'coverLive'].includes(k)),
  [],
  '隐藏翻唱后不得提交翻唱',
)
assert.deepEqual(keys(hidden[0].items), ['blocked', 'live', 'remix'], '连字符属于歌名，版本应折叠')
const select = (groups, picks = [], open = [], quality = '320k') =>
  recordingSelection(groups, new Set(picks), new Set(open), quality)
assert.deepEqual(keys(select(hidden).defaults), ['live', 'unknown'])
assert.deepEqual(keys(select(hidden, [], ['blocked']).defaults), ['live', 'remix', 'unknown'])
assert.deepEqual(keys(select(hidden, ['remix', 'cover', 'blocked', 'low', 'local']).selected), [
  'remix',
])
assert.deepEqual(keys(select(hidden, ['live', 'unknown']).selected), ['live', 'unknown'])
assert.equal(select(hidden, ['live', 'unknown']).all, true)
assert.equal(select(hidden, ['live', 'unknown'], ['blocked']).all, false)
assert.equal(recordingGroups(rows, true, '320k').flatMap((g) => g.items).length, rows.length)
const daily = recordingGroups(
  rows.slice(1, 3).map((item) => ({ ...item, workId: 'same' })),
  false,
)
assert.equal(daily.length, 1)
assert.deepEqual(keys(recordingSelection(daily, new Set(), new Set()).selected), [])
assert.deepEqual(keys(recordingSelection(daily, new Set(['cover']), new Set()).selected), ['cover'])
console.log('PASS 手选、折叠与展开全选、翻唱筛选、音质和授权、推荐独立选择')
