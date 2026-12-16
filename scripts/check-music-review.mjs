import assert from 'node:assert/strict'
import { pane, find, nodes, tick, label, button } from './check-music-pane-fixture.mjs'
const song = (key, title) => ({
  key,
  onlineId: key,
  title,
  artist: '测试',
  album: '',
  quality: ['320k'],
})
const rows = [song('main', '风'), song('live', '风 (Live)'), song('next', '雨')]
const scopes = []
const request = Promise.withResolvers()
const download = Promise.withResolvers()
let taskId
const music = {
  searchHistory: async () => [],
  lxSources: async () => ({ active: 'fixture', installed: [{ id: 'fixture', name: '离线' }] }),
  onRecordingsSaved: () => () => {},
  onSourcesChanged: () => () => {},
  lxSearch: () => request.promise,
  lxDownload: (_key, _quality, _detailed, id) => {
    taskId = id
    return download.promise
  },
  cancelDownloadTask: async (id) => scopes.push(id),
  lxCancel: async (scope) => scopes.push(scope),
}
const ui = await pane('LxPanel', music)
const refresh = Promise.withResolvers()
const search = () =>
  ui.render(ui.exports.DownloadPane, { query: '样本', refresh: () => refresh.promise })
search()
await tick()
find(search(), 'form').onSubmit({ preventDefault() {} })
button(search(), '取消').onClick()
assert.deepEqual(scopes, ['search'])
request.resolve({ items: rows, quality: ['320k'] })
await tick()
const pickerNode = nodes(search()).find((n) => n.type?.name === 'RecordingPicker')
const picker = pickerNode.props
const submitted = []
music.queueRecordings = async (keys, quality) => {
  submitted.push([keys, quality])
  return { queued: keys.length, skipped: 0, reasons: [] }
}
const choose = (items = rows) => ui.render(pickerNode.type, { ...picker, items })
button(choose(), '展开 2 个版本').onClick()
nodes(choose())
  .find((n) => n.props['aria-label'] === '选择风 (Live) · 测试')
  .props.onChange()
button(choose(), '收起 2 个版本 · 已选 1').onClick()
assert.equal(find(choose(), 'Checkbox').checked, true, '收起后显示已勾选的版本')
button(choose(), '全选可下载项').onClick()
assert.equal(submitted.length, 0)
assert.ok(button(choose(), '下载所选（2）'), '已选现场版收起后全选不得额外添加原版')
button(choose(), '下载所选（2）').onClick()
await tick()
assert.deepEqual(submitted, [[['live', 'next'], '320k']])
const covers = [song('cover', '晴 (Cover 原唱)')]
find(choose(covers), 'Switch').onChange(null, { checked: false })
assert.match(label(choose(covers)), /翻唱.*显示翻唱/, '筛选无结果时给出恢复路径')
find(choose(covers), 'Switch').onChange(null, { checked: true })
assert.equal(button(choose(covers), '全选可下载项').disabled, false)
console.log('PASS 跨组全选保留手选版本、空筛选可恢复')

picker.row(rows[0], null).props.download()
button(search(), '取消').onClick()
assert.match(taskId, /^[0-9a-f-]{36}$/)
assert.deepEqual(scopes, ['search', taskId], '单首下载取消必须指向该次请求')
download.resolve({ file: 'sample.wav', sources: [], localId: 'local-1' })
await tick()
assert.equal(button(search(), '取消'), undefined, '入库后刷新期间不得误取消下一项下载')
refresh.resolve()
await tick()
ui.close()
console.log('PASS 搜索与单首下载分别取消')

let retry = Promise.withResolvers()
const requests = []
let tasks = [{ id: 'broken', title: '失败的批次', failedIds: ['a', 'b'], status: '含失败项' }]
const jobs = await pane('DownloadTasks', {
  downloadTasks: async () => tasks,
  retryDownloadTask: async (id) => {
    requests.push(id)
    return retry.promise
  },
  cancelDownloadTask: async (id) => {
    requests.push(id)
    throw Error('busy')
  },
})
const panel = () => jobs.render(jobs.exports.DownloadTasks, { saved: 0 })
find(panel(), 'Popover').onOpenChange(null, { open: true })
panel()
await tick()
function action() {
  const child = nodes(panel()).find((n) => n.type?.name === 'TaskAction')
  return child ? jobs.render(child.type, child.props, child.props.id) : panel()
}
button(action(), '仅重试失败项（2）').onClick()
assert.equal(button(action(), '仅重试失败项（2）').disabled, true)
retry.reject(Error('busy'))
await tick()
assert.match(label(action()), /无法重试下载/)
await jobs.poll()
assert.match(label(action()), /无法重试下载/, '成功刷新任务列表不应清掉操作错误')
retry = Promise.withResolvers()
button(action(), '仅重试失败项（2）').onClick()
retry.resolve({ queued: 1, skipped: 1 })
await tick()
assert.match(label(action()), /已排队 1 首 · 跳过 1 首/)
assert.doesNotMatch(label(action()), /无法重试下载/)
tasks = [{ id: 'active', title: '下载', status: '下载中' }]
await jobs.poll()
button(action(), '取消下载').onClick()
await tick()
await jobs.poll()
assert.match(label(action()), /取消下载失败/)
assert.deepEqual(requests, ['broken', 'broken', 'active'])
jobs.close()
console.log('PASS 下载任务轮询保留取消与重试错误')

const candidates = await pane('LxPanel', music)
let available = rows
music.batchRecordings = async () => {
  if (!available) throw Error('source removed')
  return available
}
const daily = (saved = 0) =>
  candidates.render(candidates.exports.CandidatePane, {
    batch: 'today',
    count: 3,
    saved,
    onAdd: async () => false,
  })
daily()
await tick()
assert.equal(find(daily(), 'RecordingPicker').items.length, 3)
available = null
daily(1)
await tick()
assert.equal(
  !!find(daily(1), 'RecordingPicker')?.items.length,
  false,
  '刷新失败后不应继续显示旧候选',
)
available = [rows[2]]
button(daily(1), '重新读取').onClick()
daily(1)
await tick()
const restored = find(daily(1), 'RecordingPicker')
assert.deepEqual(restored.items, available)
assert.doesNotMatch(label(daily(1)), /重新匹配/)
restored.row(rows[2], null).props.add('list', '歌单')
await tick()
assert.match(label(daily(1)), /已在/, '重复加入歌单应按实际回执显示')
const dailyPicker = nodes(daily(1)).find((n) => n.type?.name === 'RecordingPicker')
const chooseDaily = () => candidates.render(dailyPicker.type, dailyPicker.props)
button(chooseDaily(), '全选可下载项').onClick()
assert.equal(submitted.length, 1, '推荐刷新、重试、加入歌单和全选不应触发下载')
button(chooseDaily(), '下载所选（1）').onClick()
await tick()
assert.deepEqual(submitted[1], [['next'], undefined], '用户确认后只提交重新读取的候选')
candidates.close()
console.log('PASS 推荐候选失效恢复、歌单回执与手动确认')

let plays = 0
const online = await pane('OnlineSongRow', {})
const row = find(
  online.render(online.exports.OnlineSongRow, { busy: false, play: () => plays++ }),
  'li',
)
const target = {}
for (const extra of [
  { repeat: true },
  { nativeEvent: { isComposing: true } },
  { nativeEvent: { keyCode: 229 } },
  { defaultPrevented: true },
  { target: {} },
  {},
])
  row.onKeyDown({
    target,
    currentTarget: target,
    key: 'Enter',
    nativeEvent: {},
    preventDefault() {
      this.defaultPrevented = true
    },
    ...extra,
  })
assert.equal(plays, 1, '只有一次有效 Enter 应触发播放')
online.close()
console.log('PASS 在线歌曲快捷播放忽略连发、输入法和内部按钮')
