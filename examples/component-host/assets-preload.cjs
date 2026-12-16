const { contextBridge, ipcRenderer } = require('electron')
async function call(channel, ...args) {
  const result = await ipcRenderer.invoke(channel, ...args)
  if (!result.ok) throw Error(result.error)
  return result.value
}
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('fitbayAssets', {
    pickFolder: () => call('assets:pickFolder'),
    refresh: (id) => call('assets:refresh', id),
    removeFolder: (id) => call('assets:removeFolder', id),
    list: (params = {}) => call('assets:list', params),
    update: (id, patch) => call('assets:update', id, patch),
    artwork: (id) => call('assets:artwork', id),
    thumbnail: (id) => call('assets:thumbnail', id),
    reveal: (id) => call('assets:reveal', id),
    drag: (id) => ipcRenderer.send('assets:drag', id),
  })
}
