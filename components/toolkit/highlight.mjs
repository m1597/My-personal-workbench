export function createHighlight(
  read,
  open,
  schedule = (fn) => {
    const timer = setInterval(fn, 16)
    return () => clearInterval(timer)
  },
) {
  let cancel, surface
  function stop() {
    cancel?.()
    cancel = undefined
    surface?.close()
    surface = undefined
  }
  return {
    stop,
    get running() {
      return Boolean(cancel)
    },
    toggle() {
      if (cancel) {
        stop()
        return false
      }
      let previous = read()
      surface = open()
      cancel = schedule(() => {
        const current = read(),
          pressed = current & ~previous
        previous = current
        if (pressed) surface.flash(pressed & 1 ? 1 : 2)
      })
      return true
    },
  }
}
export function windowsHighlight(user32, BrowserWindow, screen, tokens) {
  const key = user32.func('short __stdcall GetAsyncKeyState(int)')
  return createHighlight(
    () => (key(1) & 0x8000 ? 1 : 0) | (key(2) & 0x8000 ? 2 : 0),
    () => {
      const win = new BrowserWindow({
        show: false,
        width: 54,
        height: 54,
        frame: false,
        transparent: true,
        focusable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        hasShadow: false,
        resizable: false,
        webPreferences: { sandbox: true, contextIsolation: true },
      })
      win.setIgnoreMouseEvents(true)
      let hide,
        ready = false
      const markup =
        '<html><style>' +
        tokens +
        'body{margin:5px;border:4px solid var(--accent);background:var(--accent-soft);border-radius:50%}</style><body></body></html>'
      void win.loadURL('data:text/html;charset=UTF-8,' + encodeURIComponent(markup)).then(
        () => {
          ready = true
        },
        () => {},
      )
      return {
        flash(button) {
          if (!ready || win.isDestroyed()) return
          const { x, y } = screen.getCursorScreenPoint()
          const size = button === 1 ? 48 : 62
          win.setBounds({ x: x - size / 2, y: y - size / 2, width: size, height: size })
          win.showInactive()
          clearTimeout(hide)
          hide = setTimeout(() => {
            if (!win.isDestroyed()) win.hide()
          }, 280)
        },
        close() {
          clearTimeout(hide)
          if (!win.isDestroyed()) win.destroy()
        },
      }
    },
  )
}
