import { spawn } from 'node:child_process'
import { win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

// Only a focused file list inside the Shell view is eligible. A window title or
// a matching Explorer frame alone cannot identify the active Windows 11 tab.
export function inspectList(frame, focus, name, parent) {
  if (!frame || !focus || !['CabinetWClass', 'ExploreWClass'].includes(name(frame))) return
  if (!['DirectUIHWND', 'SysListView32'].includes(name(focus))) return
  let view = false,
    tab = 0,
    node = focus
  for (let depth = 0; depth < 16; depth++) {
    node = parent(node)
    if (!node) return
    if (node === frame) return view ? { frame, focus, tab } : undefined
    const cls = name(node)
    if (cls === 'SHELLDLL_DefView') view = true
    if (cls === 'ShellTabWindowClass') tab = node
  }
}

export function selectedPath(snapshot, output) {
  const answer = JSON.parse(output || 'null')
  if (answer?.frame !== snapshot.frame || answer?.tab !== snapshot.tab) return
  const file = answer.file
  if (typeof file !== 'string' || !/^[A-Za-z]:\\[^:/]+$/.test(file)) return
  if (
    win32.normalize(file) !== file ||
    file.endsWith('\\') ||
    [...file].some((c) => c.charCodeAt(0) < 32)
  )
    return
  return file
}

// The same short-lived selector answers both queries. No new polling or second COM startup.
export function selectionReader(
  snapshot,
  signal,
  script = fileURLToPath(new URL('./explorer-selection.ps1', import.meta.url)),
) {
  const child = spawn(
    win32.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-WindowStyle',
      'Hidden',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script,
      String(snapshot.frame),
      String(snapshot.tab),
      '-ConfirmSelection',
    ],
    { signal, timeout: 5000, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
  )
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  child.on('error', () => lines.close())
  child.stdin.on('error', () => lines.close())
  const results = lines[Symbol.asyncIterator]()
  let first = true
  return async () => {
    if (signal.aborted) return
    if (!first) child.stdin.end('confirm\n')
    first = false
    const { value, done } = await results.next()
    if (done || signal.aborted) return
    return selectedPath(snapshot, value)
  }
}

export function createPreviewTrigger({ down, inspect, createReader, schedule, onFile, onError }) {
  let cancel, job
  async function preview(manual = true) {
    job?.abort()
    const current = new AbortController()
    job = current
    let opening = false
    try {
      const before = inspect()
      if (!before) {
        if (manual) onError(Error('请先在资源管理器列表中选中一个本地文件'))
        return false
      }
      const stillCurrent = () => {
        if (current.signal.aborted) return false
        const after = inspect()
        return (
          before.frame === after?.frame && before.focus === after.focus && before.tab === after.tab
        )
      }
      const read = createReader(before, current.signal)
      const file = await read()
      if (!stillCurrent()) return false
      if (!file) {
        if (manual) onError(Error('请选择一个可读取的本地文件'))
        return false
      }
      opening = true
      const confirm = async () => stillCurrent() && (await read()) === file && stillCurrent()
      return (await onFile(file, stillCurrent, confirm)) !== false
    } catch (error) {
      if ((manual || opening) && !current.signal.aborted)
        onError(
          opening && error instanceof Error && !error.code
            ? error
            : Error('无法预览当前选中的文件'),
        )
      return false
    } finally {
      current.abort()
      if (job === current) job = undefined
    }
  }
  return {
    preview,
    start() {
      if (cancel) return
      let held = down(32)
      cancel = schedule(() => {
        const pressed = down(32)
        const edge = pressed && !held
        held = pressed
        if (edge && ![16, 17, 18, 91, 92].some(down)) void preview(false)
      })
    },
    stop() {
      cancel?.()
      cancel = undefined
      job?.abort()
    },
  }
}

export async function revealPreview(win, valid, confirmSelection, reveal) {
  let shown = false
  try {
    const ready = await new Promise((resolve) => {
      const finish = (value) => {
        clearTimeout(deadline)
        win.removeListener('closed', closed)
        win.removeListener('ready-to-show', painted)
        resolve(value)
      }
      const closed = () => finish(false),
        painted = () => finish(true)
      const deadline = setTimeout(closed, 5000)
      win.once('closed', closed)
      win.once('ready-to-show', painted)
    })
    if (!ready || !valid() || !(await confirmSelection()) || !valid() || win.isDestroyed())
      return false
    reveal()
    shown = true
    return true
  } finally {
    if (!shown && !win.isDestroyed()) win.destroy()
  }
}

export function windowsPreviewTrigger({ user32, foreground, onFile, onError }) {
  const key = user32.func('short __stdcall GetAsyncKeyState(int)')
  const gui = user32.func('int __stdcall GetGUIThreadInfo(uint32_t, void *)')
  const className = user32.func('int __stdcall GetClassNameW(intptr_t, void *, int)')
  const parent = user32.func('intptr_t __stdcall GetParent(intptr_t)')
  const name = (hwnd) => {
    const out = Buffer.alloc(256)
    return out.toString('utf16le', 0, 2 * className(hwnd, out, 128))
  }
  const size = process.arch === 'ia32' ? 4 : 8
  function inspect() {
    const frame = Number(foreground())
    if (!frame) return
    // GUITHREADINFO: two DWORDs, six HWNDs and a RECT.
    const info = Buffer.alloc(24 + 6 * size)
    info.writeUInt32LE(info.length)
    if (!gui(0, info) || info.readUInt32LE(4)) return
    const handle = (i) =>
      size === 4 ? info.readUInt32LE(8 + 4 * i) : Number(info.readBigUInt64LE(8 + 8 * i))
    if (handle(0) !== frame || handle(5)) return
    return inspectList(frame, handle(1), name, (id) => Number(parent(id)))
  }
  return createPreviewTrigger({
    down: (vk) => !!(key(vk) & 0x8000),
    inspect,
    createReader: selectionReader,
    schedule(fn) {
      const timer = setInterval(fn, 32)
      timer.unref()
      return () => clearInterval(timer)
    },
    onFile,
    onError,
  })
}
