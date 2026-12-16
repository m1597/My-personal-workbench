import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage } from 'electron'
import path from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { toolDefaults } from '../components/toolkit/bindings.mjs'
const profile = process.argv.find((arg) => arg.startsWith('--user-data-dir='))?.slice(16)
if (
  !profile ||
  path.dirname(profile) !== path.resolve('tmp') ||
  !path.basename(profile).startsWith('qr-')
)
  throw Error('isolated fixture required')
app.setPath('userData', profile)
void app
  .whenReady()
  .then(async () => {
    const defaults = toolDefaults()
    await writeFile(path.join(profile, 'toolkit/settings.json'), JSON.stringify(defaults))
    const png = await readFile(path.join(profile, 'sample.png'))
    const file = path.join(profile, 'sample.jpg')
    await writeFile(file, nativeImage.createFromBuffer(png).toJPEG(92))
    globalThis.copies = []
    const read = async () => [
      { types: ['image/png'], getType: async () => new Blob([png], { type: 'image/png' }) },
    ]
    const write = async (text) => globalThis.copies.push(text)
    clipboard.read = read
    clipboard.writeText = write
    if (clipboard.read !== read || clipboard.writeText !== write)
      throw Error('clipboard mock unavailable')
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    const win = new BrowserWindow({
      width: 360,
      height: 660,
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        preload: path.join(profile, 'workbench-preload.cjs'),
      },
    })
    const state = { win }
    const { installLocalFiles } = await import(
      pathToFileURL(path.join(profile, 'toolkit-local/local-files.mjs'))
    )
    ipcMain.handle('toolkit-launch:shortcuts', () => defaults)
    installLocalFiles((name, _, fn) =>
      ipcMain.handle('toolkit-local:' + name, (event, value) => {
        if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
          throw Error('unexpected sender')
        return fn(state, value)
      }),
    )
    await win.loadFile(path.join(profile, 'dock.html'))
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
