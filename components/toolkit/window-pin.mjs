export function createPins(inspect, set) {
  const owned = new Map()
  return {
    toggle(hwnd) {
      const info = inspect(hwnd)
      if (!info) throw Error('请选择普通应用窗口')
      if (info.top && owned.get(hwnd) !== info.pid) throw Error('该窗口已置顶，请在原应用中取消')
      const next = !info.top
      if (!set(hwnd, next)) throw Error('无法调整窗口，请检查应用权限')
      if (!next) owned.delete(hwnd)
      else owned.set(hwnd, info.pid)
    },
    stop() {
      for (const [hwnd, pid] of owned) {
        const info = inspect(hwnd)
        if (info?.pid === pid && info.top) set(hwnd, false)
      }
      owned.clear()
    },
  }
}
export function windowsPins(user32) {
  const style = user32.func('long __stdcall GetWindowLongW(intptr_t,int)')
  const pidOf = user32.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t,void *)')
  const position = user32.func(
    'int __stdcall SetWindowPos(intptr_t,intptr_t,int,int,int,int,uint32_t)',
  )
  const shell = user32.func('intptr_t __stdcall GetShellWindow()')
  return createPins(
    (hwnd) => {
      if (!hwnd || hwnd === shell()) return
      const output = Buffer.alloc(4)
      if (!pidOf(hwnd, output)) return
      const pid = output.readUInt32LE()
      if (pid === process.pid) return
      return { pid, top: Boolean(style(hwnd, -20) & 8) }
    },
    (hwnd, top) => position(hwnd, top ? -1 : -2, 0, 0, 0, 0, 0x13),
  )
}
