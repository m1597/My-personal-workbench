import { BrowserWindow, dialog, nativeImage, session, shell } from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { statSync } from 'node:fs'
import { attachAssetBridge } from './assets-bridge.mjs'

function isolatedSession(entry) {
  const sandbox = session.fromPartition('fitbay-assets')
  const resources = new Set(
    ['app.js', 'style.css', 'tokens.css', 'editorWindow.css'].map(
      (file) => new URL(file, entry).href,
    ),
  )
  sandbox.setPermissionCheckHandler(() => false)
  sandbox.setPermissionRequestHandler((_contents, _permission, answer) => answer(false))
  sandbox.on('will-download', (event) => event.preventDefault())
  sandbox.webRequest.onBeforeRequest(({ url, resourceType }, respond) => {
    const allowed =
      resourceType === 'mainFrame'
        ? url === entry
        : resources.has(url) || (resourceType === 'image' && url.startsWith('data:image/'))
    respond({ cancel: !allowed })
  })
  return sandbox
}

async function thumbnail(file) {
  const size = { width: 256, height: 256 }
  const image = await nativeImage.createThumbnailFromPath(file, size)
  if (image.isEmpty()) return ''
  const { width, height } = image.getSize()
  const scaled =
    Math.max(width, height) > 256
      ? image.resize(width >= height ? { width: 256 } : { height: 256 })
      : image
  const data = scaled.toDataURL()
  return data.length <= 512 * 1024 ? data : ''
}

export function assetsWindow({ here, profile, options, applyWindowCaption, show, secure }) {
  const root = path.join(here, '../assets')
  const file = path.join(root, 'index.html')
  const entry = pathToFileURL(file).href
  let current, pending, isolated, closing
  let generation = 0
  async function reveal(token) {
    if (current && !current.isDestroyed()) {
      if (current.isMinimized()) current.restore()
      show(current)
      return
    }
    for (const name of [
      'index.html',
      'app.js',
      'style.css',
      'tokens.css',
      'editorWindow.css',
      'library.mjs',
    ]) {
      const asset = statSync(path.join(root, name))
      if (!asset.isFile() || !asset.size) throw Error('INCOMPLETE_ASSETS')
    }
    await closing
    const { openLibrary } = await import(new URL('library.mjs', entry))
    if (token !== generation) return
    isolated ??= isolatedSession(entry)
    const win = new BrowserWindow({
      ...options(1280, 820),
      minWidth: 900,
      minHeight: 600,
      title: 'FitBay · Assets',
      webPreferences: {
        session: isolated,
        preload: path.join(here, 'assets-preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    current = win
    let dispose
    win.once('closed', () => {
      if (current === win) current = undefined
      closing = dispose?.().catch(() => console.warn('素材库关闭时未能保存全部更改'))
    })
    const contents = win.webContents
    try {
      applyWindowCaption(win)
      secure(contents)
      contents.on('will-frame-navigate', (event) => event.preventDefault())
      contents.on('did-navigate', (_event, url) => {
        if (url !== entry) win.destroy()
      })
      const library = openLibrary(path.join(profile, 'assets.sqlite'))
      dispose = async () => library.close()
      dispose = attachAssetBridge({
        contents,
        entry,
        library,
        thumbnail,
        pickFolder: async () => {
          const result = await dialog.showOpenDialog(win, {
            title: '选择素材文件夹',
            properties: ['openDirectory'],
          })
          return result.canceled ? null : result.filePaths[0]
        },
        drag: (file) => contents.startDrag({ file, icon: path.join(here, 'fitbay.png') }),
        reveal: (file) => shell.showItemInFolder(file),
      })
      await win.loadFile(file)
      if (!win.isDestroyed()) show(win)
    } catch (error) {
      if (!win.isDestroyed()) win.destroy()
      throw error
    }
  }
  return {
    open() {
      pending ??= reveal(generation).finally(() => {
        pending = undefined
      })
      return pending
    },
    close() {
      generation++
      current?.destroy()
    },
  }
}
