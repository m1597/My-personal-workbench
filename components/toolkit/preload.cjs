const { contextBridge, ipcRenderer } = require('electron')
const commands = [
  'state',
  'runTool',
  'previewControl',
  'historyControl',
  'queryOwners',
  'launcherRoots',
  'launcherPrograms',
  'launcherRefresh',
  'launcherChanged',
  'launcherSearch',
  'launcherOpen',
  'screenReady',
  'initial',
  'toolTarget',
  'fallbackTranslate',
  'batchInputs',
  'selectionImage',
  'applyAnnotation',
  'extractText',
  'copyMeasuredColor',
  'copyColorResult',
  'repick',
  'scanQr',
  'copyQr',
  'clearQr',
  'chooseFiles',
  'readImage',
  'readText',
  'chooseOutput',
  'finishOutput',
  'writeImage',
  'writeAlbumPdf',
  'clipboardSnapshot',
  'clipboardAction',
  'planRename',
  'applyRename',
  'convertDoc',
  'configure',
  'connections',
  'settingsTarget',
  'enable',
  'capture',
  'crop',
  'copy',
  'save',
  'pin',
  'pinReady',
  'pinFailed',
  'pinZoom',
  'pinMove',
  'dismiss',
  'ask',
  'copyAnswer',
  'top',
  'actions',
]
contextBridge.exposeInMainWorld('toolkit', {
  ...Object.fromEntries(
    commands.map((name) => [name, (value) => ipcRenderer.invoke('toolkit:' + name, value)]),
  ),
  onAvailability: (callback) => {
    ipcRenderer.on('toolkit:availability', (_, state) => callback(state))
  },
  onHistoryChange: (callback) => {
    ipcRenderer.on('toolkit:history-changed', () => callback())
  },
  onMaterial: (callback) => ipcRenderer.on('toolkit:material', (_, m) => callback(m)),
  onToolTarget: (callback) => {
    ipcRenderer.on('toolkit:tool-target', (_, id) => callback(id))
  },
  onConnectionChange: (callback) => {
    ipcRenderer.on('toolkit:connections-changed', () => callback())
  },
  onSettingsTarget: (callback) => {
    ipcRenderer.on('toolkit:settings-target', (_event, route) => callback(route))
  },
})
