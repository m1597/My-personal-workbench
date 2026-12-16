import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { watchPrograms } from '../components/toolkit/launcher-watch.mjs'

function fixture(t, mode = 'programs') {
  const controller = new AbortController()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const onDirty = (...args) => calls.push(args)
  const streams = []
  function observe(root, options, listener) {
    if (root === 'D:/missing') throw Error('权限不足')
    const watcher = new EventEmitter()
    watcher.closed = 0
    watcher.close = () => {
      watcher.closed++
      watcher.emit('close')
    }
    watcher.options = options
    watcher.change = listener
    streams.push(watcher)
    return watcher
  }
  t.after(() => controller.abort())
  return {
    controller,
    streams,
    calls,
    tick: (ms) => t.mock.timers.tick(ms),
    start: (roots = ['D:/apps']) =>
      watchPrograms(roots, { signal: controller.signal, mode, onDirty, observe }),
  }
}

test('快捷方式来源递归监听并合并多根变更，忽略 exe、文档、缓存目录', (t) => {
  const { streams, start, tick, calls } = fixture(t, 'shortcuts')
  const status = start(['D:/menu', 'D:/desktop', 'D:/menu'])
  assert.equal(status.supported, true)
  assert.equal(streams.length, 2)
  for (const watcher of streams) {
    assert.equal(watcher.options.recursive, true)
    assert.equal(watcher.options.persistent, false)
    watcher.change('change', '日记.txt')
    watcher.change('rename', '安装包.exe')
    watcher.change('rename', '缓存/文件.pdf')
    watcher.change('rename', '工程\\node_modules\\启动.lnk')
    watcher.change('change', '.git/hooks/link.LNK')
  }
  tick(2000)
  assert.equal(calls.length, 0)
  streams[0].change('rename', '菜单\\绘图.LNK')
  tick(400)
  streams[1].change('change', '新软件.lnk')
  tick(400)
  assert.equal(calls.length, 0)
  tick(1100)
  assert.deepEqual(calls, [[]])
  tick(5000)
  assert.equal(calls.length, 1)
})

test('软件目录响应新增、替换、带点号的版本目录改名和无文件名事件', (t) => {
  const { streams, start, tick, calls } = fixture(t)
  start()
  for (const [type, name] of [
    ['rename', '便携版/软件.exe'],
    ['change', 'bin/Tool.EXE'],
    ['rename', 'app-1.2.3'],
    ['rename', '新项目'],
    ['rename', undefined],
    ['change', Buffer.from('a.LNK')],
  ]) {
    const before = calls.length
    streams[0].change(type, name)
    tick(1500)
    assert.equal(calls.length, before + 1)
    assert.deepEqual(calls.at(-1), [])
  }
})

test('持续安装有通知上限，取消时关闭所有监听、清空定时器并拒绝迟到通知', (t) => {
  const { controller, streams, start, tick, calls } = fixture(t)
  const status = start(['D:/apps', 'D:/other'])
  for (let i = 0; i < 15; i++) {
    streams[0].change('rename', 'app.exe')
    tick(300)
  }
  assert.ok(calls.length >= 1 && calls.length <= 2)
  const before = calls.length
  streams[0].change('rename', 'other.exe')
  controller.abort()
  assert.equal(status.supported, false)
  for (const watcher of streams) {
    assert.equal(watcher.closed, 1)
    watcher.change('rename', 'late.exe')
  }
  tick(10000)
  assert.equal(calls.length, before)
})

test('初始化失败或运行期中断启用兜底，其余根仍能通知，不重复关闭', (t) => {
  const { streams, start, tick, calls, controller } = fixture(t)
  const partial = start(['D:/missing', 'D:/working'])
  assert.equal(partial.supported, false)
  const full = start(['D:/ok', 'D:/other'])
  assert.equal(full.supported, true)
  streams[1].emit('error', Error('监听中断'))
  assert.equal(full.supported, false)
  assert.equal(streams[1].closed, 1)
  tick(2000)
  const before = calls.length
  streams[0].change('rename', 'a.exe')
  streams[2].change('rename', 'b.exe')
  tick(1500)
  assert.equal(calls.length, before + 2)
  controller.abort()
  assert.deepEqual(
    streams.map((s) => s.closed),
    [1, 1, 1],
  )
})

test('系统关闭监听句柄后提示一次失效，忽略后续同源事件', (t) => {
  const { streams, start, tick, calls } = fixture(t)
  const status = start()
  streams[0].emit('close')
  assert.equal(status.supported, false)
  tick(1500)
  assert.deepEqual(calls, [[]])
  streams[0].change('rename', 'outdated.exe')
  tick(1500)
  assert.equal(calls.length, 1)
})

test('已停止的任务不会再创建监听器', (t) => {
  const { controller, streams, start } = fixture(t)
  controller.abort()
  assert.equal(start().supported, false)
  assert.equal(streams.length, 0)
})
