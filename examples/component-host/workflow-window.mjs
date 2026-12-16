import { BrowserWindow, session } from 'electron'
import { statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

function offlineSession(file) {
  const isolated = session.fromPartition('persist:fitbay-workflow')
  isolated.setPermissionCheckHandler(() => false)
  isolated.setPermissionRequestHandler((_contents, _permission, answer) => answer(false))
  isolated.on('will-download', (event) => event.preventDefault())
  const entry = pathToFileURL(file).href
  const root = new URL('.', entry).href
  isolated.webRequest.onBeforeRequest((request, respond) => {
    const { url, resourceType } = request
    const allowed =
      resourceType === 'mainFrame'
        ? url === entry
        : url === root + 'workflow.js' ||
          url === root + 'workflow.css' ||
          (url.startsWith(root) && /^[\w.-]+\.woff2$/i.test(url.slice(root.length))) ||
          url.startsWith('data:') ||
          url.startsWith('blob:')
    respond({ cancel: !allowed })
  })
  return isolated
}

export function workflowWindow({ file, options, applyWindowCaption, show, secure }) {
  let isolated, current, pending
  async function reveal() {
    if (current && !current.isDestroyed()) {
      if (current.isMinimized()) current.restore()
      show(current)
      return
    }
    for (const name of ['index.html', 'workflow.js', 'workflow.css']) {
      const asset = statSync(path.join(path.dirname(file), name))
      if (!asset.isFile() || !asset.size) throw Error('INCOMPLETE_WORKFLOW')
    }
    isolated ??= offlineSession(file)
    const win = new BrowserWindow({
      ...options(1280, 820),
      minWidth: 900,
      minHeight: 600,
      title: 'FitBay · Workflow',
      webPreferences: {
        session: isolated,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    current = win
    win.once('closed', () => {
      if (current === win) current = undefined
    })
    secure(win.webContents)
    win.webContents.on('will-frame-navigate', (event) => event.preventDefault())
    // Chromium can commit about:blank without emitting will-navigate or a network request.
    win.webContents.on('did-navigate', (_event, url) => {
      if (url !== pathToFileURL(file).href) win.destroy()
    })
    try {
      applyWindowCaption(win)
      await win.loadFile(file)
      if (!win.isDestroyed()) show(win)
    } catch (error) {
      if (!win.isDestroyed()) win.destroy()
      throw error
    }
  }

  return {
    open() {
      pending ??= reveal().finally(() => {
        pending = undefined
      })
      return pending
    },
    close() {
      current?.destroy()
    },
  }
}
