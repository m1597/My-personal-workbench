import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as preview from '../components/toolkit/explorer-preview.mjs'

const file = 'D:\\预览\\图片.png'
const tab = { frame: 11, focus: 13, tab: 12 }
function fixture(open) {
  const keys = new Set(),
    requests = [],
    shown = [],
    errors = []
  let focus = tab,
    poll
  const controller = preview.createPreviewTrigger({
    down: (key) => keys.has(key),
    inspect: () => focus,
    createReader: (snapshot, signal) => () =>
      new Promise((done) => requests.push({ snapshot, signal, done })),
    schedule(fn) {
      assert.equal(poll, undefined)
      poll = fn
      return () => {
        poll = undefined
      }
    },
    onFile: open ?? ((name) => shown.push(name)),
    onError: (error) => errors.push(error),
  })
  return {
    controller,
    keys,
    requests,
    shown,
    errors,
    poll: () => poll?.(),
    focus: (value) => {
      focus = value
    },
  }
}
test('空格保持、按住修饰键和其他窗口不反复触发，停止后取消异步请求', async () => {
  const f = fixture()
  f.keys.add(32)
  f.controller.start()
  f.controller.start()
  f.poll()
  for (const key of [16, 17, 18, 91, 92]) {
    f.keys.delete(32)
    f.poll()
    f.keys.add(key)
    f.keys.add(32)
    f.poll()
    f.keys.delete(key)
    f.poll()
  }
  f.focus(undefined)
  f.keys.clear()
  f.poll()
  f.keys.add(32)
  f.poll()
  assert.equal(f.requests.length, 0)
  f.focus(tab)
  f.keys.clear()
  f.poll()
  f.keys.add(32)
  f.poll()
  f.poll()
  assert.equal(f.requests.length, 1)
  f.controller.stop()
  assert.ok(f.requests[0].signal.aborted)
  f.requests[0].done(file)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(f.shown, [])
  assert.deepEqual(f.errors, [])
})
test('仅打开当前选中的文件，切换标签、重复申请或停止后拒绝旧结果', async () => {
  const f = fixture()
  let first = f.controller.preview()
  f.focus({ ...tab, tab: 40 })
  f.requests[0].done(file)
  assert.equal(await first, false)
  first = f.controller.preview()
  const next = f.controller.preview()
  assert.equal(f.requests[1].signal.aborted, true)
  f.requests[1].done(file)
  assert.equal(await first, false)
  f.requests[2].done(file)
  assert.equal(await next, true)
  assert.deepEqual(f.shown, [file])
  f.focus(undefined)
  assert.equal(await f.controller.preview(), false)
  assert.equal(f.errors.length, 1)
})
test('读取文件期间切换标签或停止，提交预览前再次确认原标签', async () => {
  for (const change of ['tab', 'stop']) {
    const started = Promise.withResolvers()
    const resume = Promise.withResolvers()
    const shown = []
    const f = fixture(async (path, stillCurrent) => {
      started.resolve()
      await resume.promise
      if (stillCurrent && !stillCurrent()) return false
      shown.push(path)
    })
    const pending = f.controller.preview()
    f.requests[0].done(file)
    await started.promise
    if (change === 'stop') f.controller.stop()
    else f.focus({ ...tab, tab: 67 })
    resume.resolve()
    assert.equal(await pending, false)
    assert.deepEqual(shown, [])
  }
})
test('同一窗口和标签内换选或取消选择，预览显示前必须重新核对文件', async () => {
  for (const selected of ['D:\\预览\\另一张.png', undefined, file]) {
    const shown = []
    const f = fixture(async (path, stillCurrent, confirm) => {
      if (!stillCurrent() || !(await confirm())) return false
      shown.push(path)
    })
    const pending = f.controller.preview()
    f.requests[0].done(file)
    await new Promise((resolve) => setImmediate(resolve))
    f.requests[1]?.done(selected)
    assert.equal(await pending, selected === file)
    assert.deepEqual(shown, selected === file ? [file] : [])
    assert.deepEqual(f.errors, [])
  }
})
test('预览窗口绘制完成才检查选区，旧窗口销毁且不显示', async () => {
  for (const change of ['same', 'changed', 'closed', 'stopped']) {
    const win = new EventEmitter()
    const events = []
    let destroyed = false,
      valid = true
    win.isDestroyed = () => destroyed
    win.destroy = () => {
      destroyed = true
      win.emit('closed')
    }
    const reply = Promise.withResolvers()
    const pending = preview.revealPreview(
      win,
      () => valid,
      async () => {
        events.push('confirm')
        return reply.promise
      },
      () => events.push('show'),
    )
    assert.deepEqual(events, [])
    if (change === 'closed') win.destroy()
    else win.emit('ready-to-show')
    await Promise.resolve()
    if (change === 'stopped') valid = false
    reply.resolve(change !== 'changed')
    assert.equal(await pending, change === 'same')
    assert.equal(destroyed, change !== 'same')
    assert.deepEqual(
      events,
      change === 'closed' ? [] : change === 'same' ? ['confirm', 'show'] : ['confirm'],
    )
    assert.equal(win.listenerCount('closed') + win.listenerCount('ready-to-show'), 0)
  }
})
test('空格触发后报告不支持的格式，系统读取错误不暴露路径', async () => {
  for (const error of [Error('不支持此格式'), Object.assign(Error(file), { code: 'ENOENT' })]) {
    const f = fixture(async () => {
      throw error
    })
    f.controller.start()
    f.keys.add(32)
    f.poll()
    f.requests[0].done(file)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(f.errors[0]?.message, error.code ? '无法预览当前选中的文件' : error.message)
    f.controller.stop()
  }
})
test('输入框、重命名、导航树、切换中和非资源管理器窗口不响应', () => {
  const classes = ['CabinetWClass', 'ShellTabWindowClass', 'SHELLDLL_DefView', 'DirectUIHWND']
  const inspect = () =>
    preview.inspectList(
      1,
      4,
      (id) => classes[id - 1],
      (id) => id - 1,
    )
  assert.deepEqual(inspect(), { frame: 1, focus: 4, tab: 2 })
  for (const name of ['Edit', 'SysTreeView32', 'Windows.UI.Input.InputSite.WindowClass']) {
    classes[3] = name
    assert.equal(inspect(), undefined)
  }
  classes[3] = 'SysListView32'
  classes[2] = 'WorkerW'
  assert.equal(inspect(), undefined)
  classes[2] = 'SHELLDLL_DefView'
  classes[0] = 'Chrome_WidgetWin_1'
  assert.equal(inspect(), undefined)
  classes[0] = 'CabinetWClass'
  classes[1] = 'WorkerW'
  assert.equal(inspect().tab, 0)
  assert.equal(
    preview.inspectList(
      99,
      4,
      (id) => classes[id - 1],
      (id) => id - 1,
    ),
    undefined,
  )
})
test('拒绝网络路径、不匹配的标签、多个结果和备用数据流', () => {
  const result = { frame: 11, tab: 12, file }
  assert.equal(preview.selectedPath(tab, JSON.stringify(result)), file)
  for (const bad of [
    null,
    [result, result],
    { ...result, frame: 10 },
    { ...result, tab: 0 },
    ...['\\\\server\\share\\x', 'a.png', 'D:\\x:stream', 'D:\\..\\x', 'D:\\x\n'].map((file) => ({
      ...result,
      file,
    })),
  ])
    assert.equal(preview.selectedPath(tab, JSON.stringify(bad)), undefined)
})
test('Windows 选择器编译检查，零句柄不访问系统选区', { skip: process.platform !== 'win32' }, () => {
  const script = fileURLToPath(
    new URL('../components/toolkit/explorer-selection.ps1', import.meta.url),
  )
  assert.equal(
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        '0',
        '0',
      ],
      { windowsHide: true, encoding: 'utf8' },
    ).trim(),
    '',
  )
})

test('隔离选择器只接受活动标签的单个本地文件，同一进程再次查询可识别换选', {
  skip: process.platform !== 'win32',
}, async () => {
  const code = readFileSync(
    new URL('../components/toolkit/explorer-selection.ps1', import.meta.url),
    'utf8',
  )
    .replace('New-Object -ComObject Shell.Application', '$MockShell')
    .replace('[ExplorerTab]::Handle($entry)', '$entry.Tab')
  assert.doesNotMatch(code, /Shell\.Application|::Handle\(/)
  const dir = mkdtempSync(join(tmpdir(), 'fitbay-selection-'))
  const script = join(dir, 'fixture.ps1')
  const file = join(dir, '测试 样例.txt')
  const next = join(dir, '另一个文件.txt')
  const selection = join(dir, 'selected.txt')
  writeFileSync(next, 'second')
  writeFileSync(selection, file)
  writeFileSync(file, 'test')
  writeFileSync(
    script,
    `param([string]$Path,[long]$MockTab,[switch]$ConfirmSelection)
$ErrorActionPreference = 'Stop'
$item = [pscustomobject]@{Path=$Path; IsFileSystem=$true; IsFolder=$false; IsLink=$false}
$items = [pscustomobject]@{Count=1}
$items | Add-Member ScriptMethod Item { param($index) $item }
$doc = [pscustomobject]@{}
$doc | Add-Member ScriptMethod SelectedItems {
    if ($ConfirmSelection) { $item.Path = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'selected.txt')) }
    $items
}
$exe = Join-Path $env:windir 'explorer.exe'
$inactive = [pscustomobject]@{ HWND=11; Tab=33; FullName=$exe }
$targetTab = [pscustomobject]@{ HWND=11; Tab=12; FullName=$exe; Document=$doc }
$MockShell = [pscustomobject]@{}
$MockShell | Add-Member ScriptMethod Windows { @($inactive,$targetTab) }
function Invoke-Selection {
${code}
}
if ($ConfirmSelection) {
    Invoke-Selection $Path $MockTab -ConfirmSelection
    return
}
Invoke-Selection 11 12
Invoke-Selection 11 0
Invoke-Selection 11 44
Invoke-Selection 999 12
$items.Count = 2
Invoke-Selection 11 12
$items.Count = 1
$item.IsFolder = $true
Invoke-Selection 11 12
$item.IsFolder = $false
$item.IsLink = $true
Invoke-Selection 11 12
`,
  )
  try {
    const output = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        file,
      ],
      { windowsHide: true, encoding: 'utf8' },
    )
    assert.equal(preview.selectedPath(tab, output.trim()), file)
    const job = new AbortController()
    try {
      const read = preview.selectionReader(tab, job.signal, script)
      assert.equal(await read(), file)
      writeFileSync(selection, next)
      assert.equal(await read(), next)
    } finally {
      job.abort()
    }
  } finally {
    unlinkSync(selection)
    unlinkSync(next)
    unlinkSync(script)
    unlinkSync(file)
    rmdirSync(dir)
  }
})
