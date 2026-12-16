import { randomUUID } from 'node:crypto'

const maxBytes = 64 * 1024
const excludedFormats = [
  'PNG',
  'image/png',
  'ExcludeClipboardContentFromMonitorProcessing',
  'CanIncludeInClipboardHistory',
  'CanUploadToCloudClipboard',
  'Clipboard Viewer Ignore',
  'ExcludeFromClipboardHistory',
]

function monitor(fn) {
  const timer = setInterval(fn, 300)
  timer.unref()
  return () => clearInterval(timer)
}

function windowsClipboard(user32) {
  const sequence = user32.func('uint32_t __stdcall GetClipboardSequenceNumber()')
  const has = user32.func('int __stdcall IsClipboardFormatAvailable(uint32_t)')
  const register = user32.func('uint32_t __stdcall RegisterClipboardFormatW(const char16_t *)')
  // Conservatively skip even opt-in flags. Do not fetch private format payloads.
  // CF_BITMAP, CF_DIB, CF_ENHMETAFILE, CF_HDROP and CF_DIBV5 can accompany text.
  const excluded = [2, 8, 14, 15, 17, ...excludedFormats.map((name) => register(name))]
  if (excluded.some((id) => !id)) throw Error('无法检查剪贴板隐私标记')
  return {
    sequence,
    allowed: () => has(13) && !excluded.some((id) => has(id)), // CF_UNICODETEXT
  }
}

export function createClipboardHistory({ clipboard, user32, schedule = monitor, onChange }) {
  let native, active
  const rows = []
  function remember(text) {
    const index = rows.findIndex((row) => row.text === text)
    const row = index < 0 ? { id: randomUUID(), text } : rows.splice(index, 1)[0]
    rows.unshift(row)
    if (rows.length > 30) rows.pop()
  }
  async function capture(session) {
    if (session !== active || session.busy) return
    const seq = native.sequence()
    const retry = seq === session.retry
    if (!seq || (seq === session.last && !retry)) return
    session.retry = undefined
    // After a failed clear/copy sequence check, establish a new baseline without reading it.
    const baselineMissing = !session.last
    session.last = seq
    if (baselineMissing || !native.allowed() || native.sequence() !== seq) return
    session.busy = true
    const revision = session.revision
    try {
      let text
      try {
        text = await clipboard.readText()
      } catch {
        text = ''
      }
      if (text === '') {
        // Retry only on the next regular tick, with the same format and sequence checks.
        if (!retry && active === session && revision === session.revision && session.last === seq)
          session.retry = seq
        return
      }
      if (
        active !== session ||
        revision !== session.revision ||
        !native.allowed() ||
        native.sequence() !== seq
      )
        return
      if (text.length <= maxBytes && Buffer.byteLength(text) <= maxBytes && text.trim()) {
        remember(text)
        onChange?.()
      }
    } catch {
      // Never log the clipboard or error payload.
    } finally {
      session.busy = false
    }
  }
  function clear() {
    rows.length = 0
    if (active) {
      active.revision++
      active.retry = undefined
      active.last = native.sequence()
    }
  }
  function lookup(id) {
    const row = rows.find((entry) => entry.id === id)
    if (!row) throw Error('该记录已失效')
    return row
  }
  return {
    get running() {
      return Boolean(active)
    },
    start() {
      if (active) return
      native ??= windowsClipboard(user32)
      const session = { last: native.sequence(), revision: 0, busy: false }
      if (!session.last) throw Error('无法读取剪贴板状态')
      session.cancel = schedule(() => capture(session))
      active = session
    },
    stop() {
      active?.cancel()
      active = undefined
      clear()
    },
    list: () => rows.map(({ id, text }) => ({ id, text })),
    clear,
    remove(id) {
      const row = lookup(id)
      active.revision++
      rows.splice(rows.indexOf(row), 1)
    },
    async copy(id) {
      const row = lookup(id)
      const session = active
      await clipboard.writeText(row.text)
      if (active === session) session.last = native.sequence()
      if (rows.includes(row)) remember(row.text)
    },
  }
}
