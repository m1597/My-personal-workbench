import assert from 'node:assert/strict'
import test from 'node:test'
import { createClipboardHistory } from '../components/toolkit/clipboard-history.mjs'

// No live clipboard or Windows bindings in this suite.
function fixture(onChange) {
  let tick,
    seq = 1,
    text = '未开启时的文本',
    formats = [13],
    reads = 0
  const writes = []
  const calls = new Map([
    ['GetClipboardSequenceNumber', () => seq],
    ['IsClipboardFormatAvailable', (id) => Number(formats.includes(id))],
    ['RegisterClipboardFormatW', (name) => name],
  ])
  const user32 = {
    func: (signature) => calls.get(signature.match(/__stdcall (\w+)/)[1]),
  }
  function set(value, types = [13]) {
    seq++
    text = value
    formats = types
  }
  const clipboard = {
    async readText() {
      reads++
      return text
    },
    async writeText(value) {
      writes.push(value)
      set(value)
    },
  }
  const history = createClipboardHistory({
    clipboard,
    user32,
    onChange,
    schedule(callback) {
      assert.equal(tick, undefined)
      tick = callback
      return () => {
        tick = undefined
      }
    },
  })
  return {
    history,
    calls,
    clipboard,
    set,
    writes,
    get reads() {
      return reads
    },
    get tick() {
      return tick
    },
    async push(value, types) {
      set(value, types)
      await tick()
    },
  }
}

test('只为已接收条目提醒视图刷新，通知不含剪贴板正文', async () => {
  const events = []
  const f = fixture((...args) => events.push(args))
  f.history.start()
  await f.push('敏感', ['Clipboard Viewer Ignore', 13])
  await f.push('文档')
  await f.tick()
  assert.deepEqual(events, [[]])
  f.history.stop()
})

test('图片与文本同时提供时不读取伴随文字', async () => {
  const f = fixture()
  f.history.start()
  for (const format of [2, 8, 14, 17, 'PNG', 'image/png']) {
    await f.push('图片的附带文本', [13, format])
  }
  assert.equal(f.reads, 0)
  assert.deepEqual(f.history.list(), [])
})

test('读取期间新增隐私标记，即使序列号未变也不能入库', async () => {
  const f = fixture()
  const formats = [13]
  f.history.start()
  const pending = f.push('不应保留', formats)
  formats.push('Clipboard Viewer Ignore')
  await pending
  assert.deepEqual(f.history.list(), [])
})

test('清空时序列号暂不可用，恢复后不回读清空前的文本', async () => {
  const f = fixture()
  const sequence = f.calls.get('GetClipboardSequenceNumber')
  let unavailable = false
  f.calls.set('GetClipboardSequenceNumber', () => (unavailable ? 0 : sequence()))
  f.history.start()
  await f.push('旧内容')
  unavailable = true
  f.history.clear()
  unavailable = false
  await f.tick()
  assert.equal(f.reads, 1)
  assert.deepEqual(f.history.list(), [])
  await f.push('恢复后新内容')
  assert.equal(f.history.list()[0].text, '恢复后新内容')
})

test('手动开启只记录新文本，停止清空并取消监听', async () => {
  const f = fixture(),
    h = f.history
  assert.equal(h.running, false)
  assert.equal(f.tick, undefined)
  h.start()
  h.start()
  assert.equal(h.running, true)
  await f.tick()
  assert.equal(f.reads, 0)
  await f.push('新文本')
  await f.tick()
  assert.equal(f.reads, 1)
  const previous = f.tick
  h.stop()
  h.stop()
  assert.equal(f.tick, undefined)
  assert.equal(h.running, false)
  assert.deepEqual(h.list(), [])
  f.set('停用期间复制')
  h.start()
  await previous()
  await f.tick()
  assert.equal(f.reads, 1)
  assert.deepEqual(h.list(), [])
})

test('图片、文件和隐私标记不读取内容，标记不能注册时拒绝启动', async () => {
  const f = fixture()
  f.history.start()
  for (const marker of [
    'ExcludeClipboardContentFromMonitorProcessing',
    'CanIncludeInClipboardHistory',
    'CanUploadToCloudClipboard',
    'Clipboard Viewer Ignore',
    'ExcludeFromClipboardHistory',
  ])
    await f.push('跳过', [13, marker])
  await f.push('图片', [2])
  await f.push('文件', [13, 15])
  assert.equal(f.reads, 0)
  const failed = fixture()
  failed.calls.set('RegisterClipboardFormatW', () => 0)
  assert.throws(() => failed.history.start())
  assert.equal(failed.history.running, false)
})

test('格式存在但首次读取返回空字符串时也能恢复', async () => {
  const f = fixture()
  f.history.start()
  const read = f.clipboard.readText
  f.clipboard.readText = async () => ''
  await f.push('新文本')
  f.clipboard.readText = read
  await f.tick()
  assert.equal(f.history.list()[0]?.text, '新文本')
  f.history.stop()
})
test('短暂锁定后下次轮询恢复同一条复制，持续锁定只重试一次', async () => {
  const f = fixture()
  f.history.start()
  let attempts = 0
  const read = f.clipboard.readText
  f.clipboard.readText = async () => {
    if (++attempts !== 2) throw Error('locked')
    return read()
  }
  await f.push('第一次复制')
  await f.tick()
  assert.deepEqual(
    f.history.list().map((row) => row.text),
    ['第一次复制'],
  )
  await f.push('持续锁定')
  for (let i = 0; i < 6; i++) await f.tick()
  assert.equal(attempts, 4)
  f.history.stop()
})

test('重试前重新检查隐私标记、清空和停止，不读取旧文本', async () => {
  for (const action of ['privacy', 'clear', 'stop']) {
    const f = fixture()
    f.history.start()
    const read = f.clipboard.readText
    f.clipboard.readText = async () => {
      throw Error('locked')
    }
    const formats = [13]
    await f.push('旧文本', formats)
    f.clipboard.readText = read
    const tick = f.tick
    if (action === 'privacy') formats.push('Clipboard Viewer Ignore')
    else f.history[action]()
    await tick()
    formats.pop()
    await tick()
    assert.equal(f.reads, 0)
    assert.deepEqual(f.history.list(), [])
  }
})
test('无法建立序号基线时拒绝读取，锁定后下次新复制可恢复', async () => {
  const failed = fixture()
  failed.calls.set('GetClipboardSequenceNumber', () => 0)
  assert.throws(() => failed.history.start())
  assert.equal(failed.history.running, false)
  const f = fixture()
  f.history.start()
  const original = f.clipboard.readText
  f.clipboard.readText = async () => {
    throw Error('locked')
  }
  await f.push('locked')
  f.clipboard.readText = original
  await f.push('recovered')
  assert.deepEqual(
    f.history.list().map((row) => row.text),
    ['recovered'],
  )
})

test('文本去重置顶，保留原始换行与空白；副本不能改写历史', async () => {
  const f = fixture(),
    h = f.history
  h.start()
  await f.push(' A\r\n')
  const [a] = h.list()
  await f.push('B')
  await f.push(a.text)
  assert.deepEqual(
    h.list().map((row) => row.text),
    [' A\r\n', 'B'],
  )
  assert.equal(h.list()[0].id, a.id)
  const [, b] = h.list()
  b.text = '修改'
  await h.copy(b.id)
  assert.deepEqual(f.writes, ['B'])
  assert.equal(h.list()[0].text, 'B')
  h.remove(b.id)
  await f.tick()
  assert.deepEqual(h.list(), [a])
  await assert.rejects(h.copy(b.id))
  await assert.rejects(h.copy({ id: a.id }))
  assert.deepEqual(f.writes, ['B'])
})

test('每条最多 64 KiB，保留最近 30 条，清空不影响系统剪贴板', async () => {
  const f = fixture(),
    h = f.history
  h.start()
  await f.push('')
  await f.push('   ')
  await f.push('汉'.repeat(22000))
  assert.equal(h.list().length, 0)
  await f.push('a'.repeat(65536))
  assert.equal(h.list().length, 1)
  for (let i = 1; i <= 31; i++) await f.push(String(i))
  assert.equal(h.list().length, 30)
  assert.equal(h.list().at(-1).text, '2')
  f.set('清空前复制')
  h.clear()
  await f.tick()
  assert.deepEqual(h.list(), [])
  assert.deepEqual(f.writes, [])
  await f.push('仍在监听')
  assert.equal(h.list()[0].text, '仍在监听')
})

test('异步读取期间内容变化、清空或重启不能回填', async () => {
  for (const action of ['change', 'clear', 'restart']) {
    const f = fixture(),
      h = f.history
    h.start()
    const pending = Promise.withResolvers()
    f.clipboard.readText = () => pending.promise
    f.set('读取中')
    const result = f.tick()
    if (action === 'clear') h.clear()
    if (action === 'change') f.set('敏感', [13, 'Clipboard Viewer Ignore'])
    if (action === 'restart') {
      h.stop()
      h.start()
    }
    pending.resolve('过时文本')
    await result
    assert.deepEqual(h.list(), [])
  }
})
