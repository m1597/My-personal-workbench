import { installAssistantHandlers, translationAllowed } from './assistant-policy.mjs'
import { windowsHighlight } from './highlight.mjs'
import { windowsPins } from './window-pin.mjs'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { readPreview } from './file-preview.mjs'
import { revealPreview, windowsPreviewTrigger } from './explorer-preview.mjs'
import { createClipboardHistory } from './clipboard-history.mjs'
import { createBindings, toolDefaults } from './bindings.mjs'
import { resultBounds } from './result-placement.mjs'
import {
  app,
  BrowserWindow,
  Tray,
  Menu,
  clipboard,
  ClipboardItem,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  nativeTheme,
  net,
  protocol,
  safeStorage,
  screen,
  shell,
} from 'electron'
import { watch, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { writeFile, readFile, unlink, lstat } from 'node:fs/promises'
import path from 'node:path'
import { release } from 'node:os'
import koffi from 'koffi'
import {
  beginToolInputs,
  installLocalFiles,
  revokeLocalTool,
  setToolInputs,
} from './local-files.mjs'
import { nativeImage } from 'electron'
import { translateImage } from './image-translation.mjs'
import { complete } from './model.mjs'
import { toolkitConnections } from './toolkit-connections.mjs'
import { readDisplayPixels, readSelectionOrOcr } from './native.mjs'
const here = import.meta.dirname
protocol.registerSchemesAsPrivileged([
  { scheme: 'fitbay-preview', privileges: { standard: true, secure: true, stream: true } },
])
const catalog = JSON.parse(readFileSync(path.join(here, 'catalog.json'), 'utf8'))
const shared =
  process.argv.find((x) => x.startsWith('--workbench-profile='))?.slice(20) ||
  (app.isPackaged
    ? path.join(app.getPath('appData'), 'FitBay', 'desktop-profile')
    : path.resolve(here, '../../local/desktop-profile'))
const { windowsAppIds } = await import(
  app.isPackaged ? './window-identity.mjs' : '../../examples/component-host/window-identity.mjs'
)
app.setAppUserModelId(
  process.argv.includes('--fitbay-hosted') ? windowsAppIds.workbench : windowsAppIds.toolkit,
)
app.setPath('userData', path.join(shared, 'toolkit'))
mkdirSync(app.getPath('userData'), { recursive: true })
let dispatchIntent
const pendingIntents = []
if (!app.requestSingleInstanceLock()) {
  app.exit(0)
} else {
  app.on('second-instance', (_event, argv) => {
    if (dispatchIntent) dispatchIntent(argv)
    else pendingIntents.push(argv)
  })
  void app.whenReady().then(startToolkit)
}
async function startToolkit() {
  nativeTheme.themeSource = 'dark'
  const file = path.join(app.getPath('userData'), 'settings.json')
  const tools = toolDefaults()
  const defaults = {
    ...tools,
    endpoint: 'https://api.openai.com/v1',
    model: '',
    secret: '',
  }
  let cfg = structuredClone(defaults),
    notice = ''
  try {
    cfg = { ...cfg, ...JSON.parse(readFileSync(file, 'utf8')) }
    for (const [id, fallback] of Object.entries(tools)) {
      const item = cfg[id]
      cfg[id] = {
        ...item,
        enabled: typeof item?.enabled === 'boolean' ? item.enabled : fallback.enabled,
        key: typeof item?.key === 'string' ? item.key : '',
      }
    }
  } catch (e) {
    if (e.code !== 'ENOENT') notice = '配置损坏，请重新设置'
  }
  const states = new Map(),
    jobs = new Map(),
    delays = new Map()
  function stopTool(id) {
    if (id === 'clipHistory') history.stop()
    if (id === 'preview') stopPreview()
    for (const state of states.values()) revokeLocalTool(state, id)
    if (id === 'launcher') launcher?.stop()
    if (id === 'highlight') highlight?.stop()
    if (id === 'topmost') pins?.stop()
    jobs.get(id)?.abort()
    clearTimeout(delays.get(id))
    delays.delete(id)
    for (const state of states.values())
      if (
        (state.tool === id || (id === 'translate' && state.translating)) &&
        !state.win.isDestroyed()
      )
        state.win.destroy()
    if ((targetTool?.tool ?? targetTool) === id) {
      targetTool = undefined
      if (home && !home.isDestroyed()) home.webContents.send('toolkit:tool-target', 'home')
    }
  }
  let tray,
    home,
    overlay,
    capturing = false
  const readerUrl = app.isPackaged
    ? new URL('./prompt-actions.mjs', import.meta.url)
    : new URL('../../examples/component-host/prompt-actions.mjs', import.meta.url)
  const reader = await import(readerUrl.href)
    .then(({ createPromptActionReader }) => createPromptActionReader({ profile: shared }))
    .catch(() => undefined)
  function persist(next) {
    // The dock may miss an entire disable/enable cycle between two IPC calls.
    for (const id of ['clipboard', 'rename', 'pairs']) {
      if (cfg[id]?.enabled && next[id]?.enabled === false)
        next[id] = { ...next[id], revocationId: randomUUID() }
    }
    writeFileSync(`${file}.tmp`, JSON.stringify(next))
    renameSync(`${file}.tmp`, file)
    cfg = next
    if (tray) updateTrayMenu()
  }
  function material() {
    try {
      const m = JSON.parse(readFileSync(path.join(shared, 'workbench-material.json'), 'utf8'))
      if (
        ['transparency', 'brightness', 'frost'].every(
          (k) => Number.isInteger(m[k]) && m[k] >= 0 && m[k] <= 100,
        )
      )
        return m
    } catch {}
    return { transparency: 100, brightness: 100, frost: 100 }
  }
  const themedWindows = new Set(['home', 'result', 'color-result'])
  const materialWatcher = watch(shared, { persistent: false }, (_, name) => {
    if (name !== 'workbench-material.json') return
    const current = material()
    for (const { kind, win } of states.values())
      if (themedWindows.has(kind) && !win.isDestroyed())
        win.webContents.send('toolkit:material', current)
  })
  materialWatcher.on('error', () => materialWatcher.close())
  app.once('will-quit', () => materialWatcher.close())
  let hosted = process.argv.includes('--fitbay-hosted')
  const backgroundTest = process.env.WORKBENCH_TEST_BACKGROUND === '1'
  const hiddenSurfaces = backgroundTest && process.env.WORKBENCH_TEST_HIDDEN_SURFACES === '1'
  function show(data, options = {}, fromHost = hosted) {
    const win = new BrowserWindow({
      icon: path.join(here, 'toolkit.ico'),
      width: 550,
      height: 610,
      minWidth: 280,
      show: false,
      backgroundColor: '#202a35',
      ...(Number(release().split('.')[2]) >= 22621 &&
      ['home', 'result', 'message', 'color-result'].includes(data.kind)
        ? { backgroundColor: '#00000000', backgroundMaterial: 'acrylic' }
        : {}),
      autoHideMenuBar: true,
      ...options,
      skipTaskbar: fromHost || Boolean(options.skipTaskbar),
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        preload: path.join(here, 'preload.cjs'),
      },
    })
    if (process.platform === 'win32')
      win.setAppDetails({
        appId: fromHost ? windowsAppIds.workbench : windowsAppIds.toolkit,
        relaunchIcon: path.join(here, 'toolkit.ico'),
        relaunchDisplayName: '工具集',
        relaunchCommand: app.isPackaged
          ? '"' + process.execPath + '"'
          : '"' + process.execPath + '" "' + here + '"',
      })
    const id = win.webContents.id
    states.set(id, {
      ...data,
      win,
      hosted: fromHost,
      abort: new AbortController(),
      history: [],
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.once('closed', () => {
      if (win === home) {
        standaloneHome = false
        launcher?.stop()
      }
      states.get(id)?.abort.abort()
      states.delete(id)
    })
    win.on('page-title-updated', (e) => e.preventDefault())
    const reveal = () => {
      if (backgroundTest && process.env.WORKBENCH_TEST_HIDE_HOME === '1') return
      if (hiddenSurfaces && ['pin', 'screen'].includes(data.kind)) return
      if (backgroundTest) {
        win.setPosition(-30000, -30000)
        win.showInactive()
        return
      }
      win.show()
      if (options.alwaysOnTop) win.setAlwaysOnTop(true, 'screen-saver')
    }
    if (data.kind === 'screen') {
      const deadline = setTimeout(() => {
        if (!win.isDestroyed()) {
          win.destroy()
          fail(Error('截图加载超时，请重试'))
        }
      }, 15000)
      win.once('closed', () => clearTimeout(deadline))
      states.get(id).reveal = () => {
        clearTimeout(deadline)
        reveal()
      }
      win.webContents.once('render-process-gone', () => {
        if (!win.isDestroyed()) win.destroy()
      })
    } else if (data.kind === 'pin' || data.deferPreview) states.get(id).reveal = reveal
    else win.once('ready-to-show', reveal)
    void win.loadFile(path.join(here, 'index.html')).catch(() => {
      if (!win.isDestroyed()) win.destroy()
    })
    return win
  }
  let targetTool, targetRoute
  const connections = toolkitConnections({
    shared,
    packaged: app.isPackaged,
    safeStorage,
    legacy: cfg,
    onMigrated: () => {
      const next = { ...cfg }
      delete next.secret
      delete next.model
      delete next.endpoint
      persist(next)
    },
    onChange: () => {
      for (const state of states.values())
        if (['home', 'result'].includes(state.kind) && !state.win.isDestroyed())
          state.win.webContents.send('toolkit:connections-changed')
    },
  })
  if (process.argv.includes('--toolkit-migrate-connections')) {
    try {
      await connections.snapshot()
    } finally {
      connections.close()
      app.quit()
    }
    return
  }
  function settings(route, fromHost = hosted) {
    targetRoute = route === 'translation' || route === 'vision' ? route : undefined
    if (!home || home.isDestroyed())
      home = show({ kind: 'home' }, { title: 'FitBay 工具集' }, fromHost)
    else {
      const state = states.get(home.webContents.id)
      state.hosted = fromHost
      home.setSkipTaskbar(fromHost)
      if (process.platform === 'win32')
        home.setAppDetails({ appId: fromHost ? windowsAppIds.workbench : windowsAppIds.toolkit })
      if (!backgroundTest) {
        home.restore()
        home.show()
        home.focus()
      }
      if (targetRoute) home.webContents.send('toolkit:settings-target', targetRoute)
    }
  }
  function fail(e, fromHost = hosted) {
    show({ kind: 'message', text: e.message }, { height: 230 }, fromHost)
  }
  async function capture(intent, fromHost = hosted, displayId) {
    const tool = intent || 'capture'
    if (!cfg[tool]?.enabled) throw Error('请先启用该工具')
    if (overlay && !overlay.isDestroyed()) {
      overlay.focus()
      return
    }
    if (capturing) return
    capturing = true
    const job = new AbortController()
    jobs.set(tool, job)
    try {
      const d =
        screen.getAllDisplays().find((display) => display.id === displayId) ??
        screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      const size = {
        width: Math.round(d.size.width * d.scaleFactor),
        height: Math.round(d.size.height * d.scaleFactor),
      }
      const sources = await desktopCapturer
        .getSources({ types: ['screen'], thumbnailSize: size })
        .catch(() => [])
      if (job.signal.aborted) return
      const source =
        sources.find((s) => s.display_id === String(d.id)) ||
        (sources.length === 1 && screen.getAllDisplays().length === 1 && !sources[0].display_id
          ? sources[0]
          : null)
      let full = source?.thumbnail
      const probe =
        full && !full.isEmpty() ? full.resize({ width: 24, height: 24 }).toBitmap() : null
      if (!probe?.some((value, index) => index % 4 !== 3 && value > 2)) {
        full = nativeImage.createFromBuffer(
          await readDisplayPixels(screen.dipToScreenRect(null, d.bounds), job.signal),
        )
      }
      if (job.signal.aborted) return
      if (full.isEmpty()) throw Error('无法读取当前显示器')
      overlay = show(
        { kind: 'screen', tool, full, intent, displayId: d.id },
        {
          ...d.bounds,
          minWidth: 1,
          frame: false,
          thickFrame: false,
          resizable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
        },
        fromHost,
      )
      const currentOverlay = overlay
      currentOverlay.webContents.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && input.key === 'Escape') {
          event.preventDefault()
          currentOverlay.close()
        }
      })
      currentOverlay.once('close', () => {
        if (overlay === currentOverlay) overlay = undefined
      })
      overlay.setBounds(
        backgroundTest && !hiddenSurfaces ? { ...d.bounds, x: -30000, y: -30000 } : d.bounds,
      )
    } catch (e) {
      if (!job.signal.aborted) throw e
    } finally {
      jobs.delete(tool)
      capturing = false
    }
  }
  function displayFor(s) {
    return (
      screen.getAllDisplays().find((display) => display.id === s.displayId) ??
      screen.getDisplayMatching(s.win.getBounds())
    )
  }
  function showResult(data, display, fromHost) {
    const target =
      screen.getAllDisplays().find((d) => d.id === display.id) ??
      screen.getDisplayMatching(display.bounds)
    return show(
      { kind: 'result', ...data, displayId: target.id },
      resultBounds(target.workArea),
      fromHost,
    )
  }
  const user32 = koffi.load('user32.dll')
  const windowRect = user32.func('int __stdcall GetWindowRect(intptr_t hwnd, void *rect)')
  let highlight, pins
  app.once('will-quit', () => highlight?.stop())
  app.once('will-quit', () => pins?.stop())
  const foreground = user32.func('intptr_t __stdcall GetForegroundWindow()')
  const history = createClipboardHistory({
    clipboard,
    user32,
    onChange() {
      if (home && !home.isDestroyed()) home.webContents.send('toolkit:history-changed')
    },
  })
  let previewTrigger,
    previewWindow,
    previewAsset,
    previewVersion = 0,
    listening = false
  function stopPreview() {
    previewVersion++
    listening = false
    previewTrigger?.stop()
    previewAsset = undefined
    if (previewWindow && !previewWindow.isDestroyed()) previewWindow.destroy()
  }
  app.once('will-quit', () => {
    stopPreview()
    history.stop()
  })
  protocol.handle('fitbay-preview', async (request) => {
    const asset = previewAsset
    if (
      !asset ||
      request.method !== 'GET' ||
      request.url !== asset.url ||
      !cfg.preview.enabled ||
      !(await asset.isCurrent()) ||
      asset !== previewAsset ||
      !cfg.preview.enabled
    )
      return new Response(null, { status: 404 })
    const range = request.headers.get('range')
    return net.fetch(pathToFileURL(asset.file).href, { headers: range ? { range } : {} })
  })
  async function openPreview(file, stillCurrent = () => true, confirmSelection) {
    const version = ++previewVersion
    const valid = () => version === previewVersion && cfg.preview.enabled && stillCurrent()
    let source
    try {
      source = await readPreview(file)
    } catch (error) {
      if (!valid() || (confirmSelection && !(await confirmSelection())) || !valid()) return false
      throw error
    }
    if (!valid()) return false
    if (previewWindow && !previewWindow.isDestroyed()) previewWindow.destroy()
    const { isCurrent, ...data } = source
    if (data.kind !== 'text') {
      data.url = 'fitbay-preview://asset/' + randomUUID() + '.' + data.ext
      previewAsset = { file, url: data.url, isCurrent }
    }
    const win = show(
      { kind: 'preview', tool: 'preview', preview: data, deferPreview: Boolean(confirmSelection) },
      {
        title: '快速预览 · ' + data.name,
        width: 780,
        height: 560,
        minHeight: 230,
      },
    )
    previewWindow = win
    win.once('closed', () => {
      if (previewWindow === win) {
        previewWindow = undefined
        previewAsset = undefined
      }
    })
    if (!confirmSelection) return
    const state = states.get(win.webContents.id)
    return revealPreview(win, valid, confirmSelection, state.reveal)
  }
  let readingSelection
  function select(fromHost = hosted) {
    if (readingSelection) return readingSelection
    const job = new AbortController()
    jobs.set('selection', job)
    readingSelection = readForegroundSelection(fromHost, job.signal).finally(() => {
      jobs.delete('selection')
      readingSelection = undefined
    })
    return readingSelection
  }
  async function readForegroundSelection(fromHost, signal) {
    const hwnd = foreground()
    const rect = Buffer.alloc(16)
    const hasRect = hwnd && windowRect(hwnd, rect)
    const [left, top, right, bottom] = [0, 4, 8, 12].map((i) => rect.readInt32LE(i))
    const display =
      hasRect && right > left && bottom > top
        ? screen.getDisplayMatching(
            screen.screenToDipRect(null, {
              x: left,
              y: top,
              width: right - left,
              height: bottom - top,
            }),
          )
        : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    try {
      if (!hwnd) throw Error('没有前台选区')
      const text = await readSelectionOrOcr(undefined, String(hwnd), signal)
      if (signal.aborted) return
      showResult({ tool: 'selection', text, initial: { mode: 'translate' } }, display, fromHost)
    } catch {
      if (signal.aborted) return
      show(
        {
          tool: 'selection',
          kind: 'message',
          text: '没有读到本次选区。可以重新划词，或框选屏幕翻译。',
          fallback: true,
          displayId: display.id,
        },
        resultBounds(display.workArea, 400, 230),
        fromHost,
      )
    }
  }
  function runTool(id, delayed = false) {
    if (typeof id !== 'string' || !Object.hasOwn(tools, id) || !cfg[id].enabled)
      throw Error('请先启用该工具')
    const fromHost = hosted
    if (delayed && ['selection', 'topmost'].includes(id)) {
      clearTimeout(delays.get(id))
      delays.set(
        id,
        setTimeout(() => {
          delays.delete(id)
          trigger(id)
        }, 3000),
      )
      return
    }
    if (id === 'highlight') {
      highlight ??= windowsHighlight(
        user32,
        BrowserWindow,
        screen,
        readFileSync(
          path.resolve(
            here,
            app.isPackaged ? 'tokens.css' : '../../src/renderer/src/styles/tokens.css',
          ),
          'utf8',
        ),
      )
      return highlight.toggle()
    }
    if (id === 'topmost') {
      pins ??= windowsPins(user32)
      pins.toggle(foreground())
      return
    }
    if (id === 'selection') void select(fromHost).catch(fail)
    else if (['capture', 'translate', 'color'].includes(id))
      void capture(id === 'capture' ? undefined : id, fromHost).catch(fail)
    else {
      targetTool = id
      settings()
      home.webContents.send('toolkit:tool-target', id)
    }
  }
  function trigger(id) {
    try {
      runTool(id)
    } catch (e) {
      fail(e)
    }
  }
  const bindings = createBindings({
    read: () => cfg,
    persist,
    keys: globalShortcut,
    stop: stopTool,
    run: trigger,
  })
  function handle(name, kinds, fn) {
    ipcMain.handle(`toolkit:${name}`, (e, v) => {
      const s = states.get(e.sender.id)
      if (!s || e.senderFrame !== e.sender.mainFrame || !kinds.includes(s.kind))
        throw Error('无效窗口')
      return fn(s, v)
    })
  }
  const kinds = ['color-result', 'home', 'screen', 'result', 'pin', 'message', 'preview']
  function shortcutSettings() {
    const data = bindings.snapshot()
    data.highlight.running = Boolean(highlight?.running)
    data.notice = notice || data.notice
    return data
  }
  handle('state', kinds, (s) => ({
    kind: s.kind,
    preview: s.preview,
    intent: s.intent,
    allowColor: cfg.color.enabled,
    allowTranslation: translationAllowed(cfg, s),
    fallback: s.fallback === true,
    material: themedWindows.has(s.kind) ? material() : undefined,
    hex: s.hex,
    text: s.text,
    image: (s.full || s.image)?.toDataURL(),
    settings:
      s.kind === 'home'
        ? {
            material: material(),
            ...shortcutSettings(),
            catalog,
          }
        : undefined,
  }))
  handle('screenReady', ['screen'], (s) => {
    s.reveal?.()
    s.reveal = null
  })
  handle('dismiss', kinds, (s) => s.win.close())
  handle('fallbackTranslate', ['message'], async (s) => {
    if (!s.fallback || !cfg.translate.enabled) throw Error('请先启用截图翻译')
    s.win.hide()
    try {
      await capture('translate', s.hosted, s.displayId)
      s.win.close()
    } catch (error) {
      if (!s.win.isDestroyed()) s.win.showInactive()
      throw error
    }
  })
  handle('settingsTarget', ['home'], () => targetRoute)
  handle('connections', ['home', 'result'], () => connections.snapshot())
  installLocalFiles(handle, (id) => cfg[id]?.enabled === true)
  handle('batchInputs', ['home'], async (s, request) => {
    if (!targetTool?.id || request?.id !== targetTool.id || request.tool !== targetTool.tool)
      throw Error('批次已过期')
    const { id, tool } = targetTool
    if (!cfg[tool]?.enabled) throw Error('该工具已停用')
    const confirm = beginToolInputs(s, tool)
    targetTool = undefined
    const requestFile = path.join(shared, 'toolkit', 'incoming', id + '.json')
    let files
    try {
      const stat = await lstat(requestFile)
      confirm()
      if (!stat.isFile() || stat.size > 1000000) throw Error('批次无效')
      const data = JSON.parse(await readFile(requestFile, 'utf8'))
      confirm()
      if (
        data.version !== 1 ||
        data.tool !== tool ||
        !Array.isArray(data.files) ||
        !data.files.length ||
        data.files.length > 100 ||
        !data.files.every((f) => typeof f === 'string' && path.isAbsolute(f))
      )
        throw Error('批次无效')
      if (
        tool === 'resize' &&
        !data.files.every((f) => /\.(png|jpe?g|bmp|webp|gif|avif)$/i.test(f))
      )
        throw Error('请选择图片')
      files = data.files
    } finally {
      await unlink(requestFile).catch(() => {})
      confirm()
    }
    return setToolInputs(s, files, tool === 'rename', confirm)
  })
  handle('toolTarget', ['home'], () => targetTool)
  handle('capture', ['home'], (s, intent) => {
    const tool = ['color', 'translate'].includes(intent) ? intent : 'capture'
    if (!cfg[tool].enabled) throw Error('请先启用该工具')
    return capture(tool === 'capture' ? undefined : tool, s.hosted)
  })
  function setShortcut(v) {
    bindings.set(v)
    const snapshot = shortcutSettings()
    for (const s of states.values()) {
      if (s.win.isDestroyed()) continue
      s.win.webContents.send('toolkit:availability', {
        allowTranslation: translationAllowed(cfg, s),
        allowColor: cfg.color.enabled,
        settings: s.kind === 'home' ? snapshot : undefined,
      })
    }
  }
  let launcher
  const folders = (key) =>
    Array.isArray(cfg[key])
      ? cfg[key].filter((x) => typeof x === 'string' && path.isAbsolute(x)).slice(0, 32)
      : []
  function checkLauncher(s) {
    if (!cfg.launcher.enabled || s.win.isDestroyed()) throw Error('快速启动已停用')
  }
  for (const key of ['launcherRoots', 'launcherPrograms'])
    handle(key, ['home'], async (s, request) => {
      checkLauncher(s)
      if (request === undefined) return folders(key)
      let next = folders(key)
      if (request === 'add') {
        const { filePaths, canceled } = await dialog.showOpenDialog(s.win, {
          title:
            key === 'launcherPrograms'
              ? '添加可信软件目录，允许启动其中的本地程序'
              : '添加文件目录，仅在资源管理器中定位',
          properties: ['openDirectory'],
        })
        checkLauncher(s)
        next = folders(key)
        if (canceled || next.includes(filePaths[0])) return next
        const { validLauncherRoot } = await import('./launcher.mjs')
        if (!(await validLauncherRoot(filePaths[0])))
          throw Error('请选择本地子目录，不能使用链接目录')
        checkLauncher(s)
        next = folders(key)
        if (next.some((folder) => path.relative(folder, filePaths[0]) === '')) return next
        if (next.length >= 32) throw Error('每类最多添加 32 个本地子目录')
        next.push(filePaths[0])
      } else if (Number.isInteger(request) && request >= 0 && request < next.length)
        next.splice(request, 1)
      else throw Error('目录无效')
      persist({ ...cfg, [key]: next })
      launcher?.stop()
      return next
    })
  handle('launcherRefresh', ['home'], (s) => {
    checkLauncher(s)
    launcher?.stop()
    launcher = undefined
  })
  handle('launcherChanged', ['home'], (s) => {
    checkLauncher(s)
    return launcher?.checkChanges() ?? true
  })
  handle('launcherSearch', ['home'], async (s, q) => {
    const { windowsLauncher } = await import('./launcher.mjs')
    checkLauncher(s)
    launcher ??= windowsLauncher(
      shell,
      () => folders('launcherRoots'),
      () => folders('launcherPrograms'),
      app,
    )
    return launcher.search(q)
  })
  handle('launcherOpen', ['home'], (s, id) => {
    checkLauncher(s)
    if (!launcher || typeof id !== 'string') throw Error('无效结果')
    return launcher.open(id)
  })
  let manager
  handle('queryOwners', ['home'], async (s, kind) => {
    if (!cfg.owners.enabled || !['file', 'folder'].includes(kind) || jobs.has('owners'))
      throw Error('占用查询不可用或正在运行')
    const job = new AbortController()
    jobs.set('owners', job)
    try {
      const { filePaths, canceled } = await dialog.showOpenDialog(s.win, {
        properties: [kind === 'file' ? 'openFile' : 'openDirectory'],
      })
      if (canceled || job.signal.aborted || s.win.isDestroyed()) return
      const { queryOwners, restartManager } = await import('./owners.mjs')
      manager ??= restartManager(koffi)
      return await queryOwners(filePaths[0], manager, AbortSignal.any([job.signal, s.abort.signal]))
    } finally {
      jobs.delete('owners')
    }
  })
  handle('runTool', ['home'], (_, id) => runTool(id, true))
  handle('previewControl', ['home'], async (s, action) => {
    if (!cfg.preview.enabled) throw Error('快速预览已停用')
    if (action === 'choose') {
      const version = ++previewVersion
      const { canceled, filePaths } = await dialog.showOpenDialog(s.win, {
        title: '选择预览文件',
        properties: ['openFile'],
      })
      if (
        version === previewVersion &&
        !canceled &&
        !s.win.isDestroyed() &&
        cfg.preview.enabled &&
        filePaths.length === 1
      )
        await openPreview(filePaths[0])
    } else if (action === 'start') {
      if (backgroundTest) throw Error('隔离测试不监听系统按键')
      previewTrigger ??= windowsPreviewTrigger({
        user32,
        foreground,
        onFile: openPreview,
        onError: (e) => fail(e),
      })
      previewTrigger.start()
      listening = true
    } else if (action === 'stop') stopPreview()
    else if (action !== 'status') throw Error('无效操作')
    return listening
  })
  handle('historyControl', ['home'], async (_, request) => {
    if (!cfg.clipHistory.enabled) throw Error('剪贴板历史已停用')
    switch (request?.action) {
      case 'start':
        if (backgroundTest) throw Error('隔离测试不监听系统剪贴板')
        history.start()
        break
      case 'stop':
        history.stop()
        break
      case 'clear':
        history.clear()
        break
      case 'copy':
        await history.copy(request.id)
        break
      case 'remove':
        history.remove(request.id)
        break
      case 'list':
        break
      default:
        throw Error('无效操作')
    }
    return { running: history.running, rows: history.list() }
  })
  handle('enable', ['home'], (_, v) => setShortcut(v))
  handle('configure', ['home', 'result'], (_s, value) => connections.save(value))
  handle('crop', ['screen'], (s, v) => {
    if (
      !Array.isArray(v) ||
      v.length !== 4 ||
      v.some((x) => !Number.isFinite(x) || x < 0 || x > 1) ||
      v[2] <= v[0] ||
      v[3] <= v[1]
    )
      throw Error('请重新框选')
    const { width, height } = s.full.getSize(),
      x = Math.floor(v[0] * width),
      y = Math.floor(v[1] * height)
    s.region = v
    s.image = s.full.crop({
      x,
      y,
      width: Math.ceil(v[2] * width) - x,
      height: Math.ceil(v[3] * height) - y,
    })
  })
  function selected(s) {
    if (!s.image) throw Error('请先框选')
    return s.image
  }
  handle('selectionImage', ['screen'], (s, mode) => {
    if (mode === 'color') {
      if (!cfg.color.enabled) throw Error('请先启用屏幕取色')
      s.tool = 'color'
    }
    return selected(s).toDataURL()
  })
  handle('applyAnnotation', ['screen'], (s, data) => {
    if (
      typeof data !== 'string' ||
      data.length > 160000000 ||
      !data.startsWith('data:image/png;base64,')
    )
      throw Error('标注图像无效')
    const original = selected(s).getSize(),
      image = nativeImage.createFromDataURL(data),
      size = image.getSize()
    if (image.isEmpty() || size.width !== original.width || size.height !== original.height)
      throw Error('标注尺寸不匹配')
    s.image = image
  })
  handle('extractText', ['screen'], async (s) => {
    const text = await readSelectionOrOcr(selected(s).toPNG(), undefined, s.abort.signal)
    if (!s.win.isDestroyed() && !s.abort.signal.aborted) {
      showResult({ tool: 'capture', text }, displayFor(s), s.hosted)
      s.win.close()
    }
  })
  handle('copyMeasuredColor', ['screen'], async (s, hex) => {
    if (!cfg.color.enabled) throw Error('请先启用屏幕取色')
    if (!/^#[0-9A-F]{6}$/.test(hex)) throw Error('请先取色')
    await clipboard.writeText(hex)
    const display = displayFor(s)
    show(
      { kind: 'color-result', tool: 'color', hex, displayId: display.id },
      {
        title: 'FitBay 取色结果',
        frame: false,
        roundedCorners: true,
        skipTaskbar: true,
        ...resultBounds(display.workArea, 365, 245),
      },
      s.hosted,
    )
    s.win.close()
  })
  handle('copyColorResult', ['color-result'], (s, format) => {
    const channels = s.hex
      .slice(1)
      .match(/../g)
      .map((c) => parseInt(c, 16))
    return clipboard.writeText(format === 'rgb' ? 'rgb(' + channels.join(', ') + ')' : s.hex)
  })
  handle('repick', ['color-result'], async (s) => {
    s.win.hide()
    try {
      await capture('color', s.hosted, s.displayId)
      s.win.close()
    } catch (error) {
      if (!s.win.isDestroyed()) s.win.show()
      throw error
    }
  })
  handle('copy', ['screen'], async (s) => {
    const png = new Blob([selected(s).toPNG()], { type: 'image/png' })
    await clipboard.write([new ClipboardItem({ 'image/png': png })])
    s.win.close()
  })
  handle('save', ['screen'], async (s) => {
    const image = selected(s)
    s.win.setAlwaysOnTop(false)
    let dest
    try {
      dest = await dialog.showSaveDialog(s.win, {
        defaultPath: '截图.png',
        filters: [{ name: 'PNG', extensions: ['png'] }],
      })
    } finally {
      if (!s.win.isDestroyed()) s.win.setAlwaysOnTop(true, 'screen-saver')
    }
    if (!dest.canceled) {
      await writeFile(dest.filePath, image.toPNG())
      s.win.close()
    }
  })
  handle('pinFailed', ['pin'], (s) => s.win.destroy())
  handle('pinReady', ['pin'], (s) => s.finishPaint?.())
  handle('pinMove', ['pin'], (s, delta) => {
    if (
      !Array.isArray(delta) ||
      delta.length !== 2 ||
      !delta.every((n) => Number.isInteger(n) && Math.abs(n) < 32768)
    )
      throw Error('无效移动')
    const [x, y] = s.win.getPosition()
    s.win.setPosition(x + delta[0], y + delta[1])
  })
  handle('pinZoom', ['pin'], (s, step) => {
    if (step !== 1 && step !== -1) return
    const bounds = s.win.getBounds()
    const ratio = Math.min(8, Math.max(0.1, (s.zoom || 1) * 1.2 ** step))
    const width = Math.max(1, Math.round(s.originalSize.width * ratio)),
      height = Math.max(1, Math.round(s.originalSize.height * ratio))
    s.win.setBounds({
      x: bounds.x + Math.round((bounds.width - width) / 2),
      y: bounds.y + Math.round((bounds.height - height) / 2),
      width,
      height,
    })
    s.zoom = ratio
  })
  handle('pin', ['screen'], async (s) => {
    if (s.pinning) return
    const image = selected(s),
      display = displayFor(s)
    const [left, top, right, bottom] = s.region
    const { x, y, width, height } = display.bounds
    const size = {
      width: Math.max(1, Math.round(right * width) - Math.round(left * width)),
      height: Math.max(1, Math.round(bottom * height) - Math.round(top * height)),
    }
    s.pinning = true
    try {
      const pin = show(
        { kind: 'pin', image, originalSize: size },
        {
          title: 'FitBay 贴图',
          x: x + Math.round(left * width),
          y: y + Math.round(top * height),
          ...size,
          frame: false,
          thickFrame: false,
          hasShadow: false,
          roundedCorners: false,
          resizable: false,
          useContentSize: true,
          minWidth: 1,
          minHeight: 1,
          alwaysOnTop: true,
          skipTaskbar: true,
        },
        s.hosted,
      )
      pin.setBounds({ x: x + Math.round(left * width), y: y + Math.round(top * height), ...size })
      const contents = pin.webContents,
        state = states.get(contents.id)
      await new Promise((resolve, reject) => {
        const cancel = () => {
          if (!pin.isDestroyed()) pin.destroy()
        }
        const deadline = setTimeout(cancel, 12000)
        const failed = () => {
          cleanup()
          reject(Error('贴图未能显示，请重试'))
        }
        const cleanup = () => {
          clearTimeout(deadline)
          s.abort.signal.removeEventListener('abort', cancel)
          pin.removeListener('closed', failed)
          contents.removeListener('render-process-gone', cancel)
          state.finishPaint = undefined
        }
        pin.once('closed', failed)
        contents.once('render-process-gone', cancel)
        s.abort.signal.addEventListener('abort', cancel, { once: true })
        state.finishPaint = () => {
          cleanup()
          state.reveal()
          resolve()
        }
      })
      if (!s.win.isDestroyed()) s.win.close()
    } finally {
      s.pinning = false
    }
  })
  handle('top', ['result'], (s) => {
    s.win.setAlwaysOnTop(!s.win.isAlwaysOnTop(), 'screen-saver')
    return s.win.isAlwaysOnTop()
  })
  handle('copyAnswer', ['result'], (s) => {
    const last = s.history.at(-1)
    if (last?.role !== 'assistant') throw Error('没有可复制的结果')
    return clipboard.writeText(last.content)
  })
  installAssistantHandlers({
    handle,
    reader,
    config: () => cfg,
    selected,
    displayFor,
    showResult,
    connections,
    readSelectionOrOcr,
    translateImage,
    complete,
  })
  let ownerTimer
  let standaloneHome = false
  function watchOwner(argv) {
    clearInterval(ownerTimer)
    if (!hosted) return
    const arg = argv.find((value) => /^--fitbay-owner-pid=[1-9]\d*$/.test(value))
    if (!arg) return
    const pid = Number(arg.split('=')[1])
    ownerTimer = setInterval(() => {
      try {
        process.kill(pid, 0)
      } catch (error) {
        if (error.code !== 'ESRCH') return
        clearInterval(ownerTimer)
        if (!standaloneHome || !home || home.isDestroyed()) {
          app.quit()
          return
        }
        hosted = false
        states.get(home.webContents.id).hosted = false
        app.setAppUserModelId(windowsAppIds.toolkit)
        home.setAppDetails({ appId: windowsAppIds.toolkit })
        home.setSkipTaskbar(false)
        syncTray()
      }
    }, 1000)
    ownerTimer.unref()
  }
  app.on('will-quit', () => clearInterval(ownerTimer))
  function openIntent(argv) {
    if (argv.includes('--toolkit-migrate-connections')) {
      void connections.snapshot().catch(() => {})
      return
    }
    hosted = argv.includes('--fitbay-hosted')
    app.setAppUserModelId(hosted ? windowsAppIds.workbench : windowsAppIds.toolkit)
    watchOwner(argv)
    if (hosted) {
      for (const state of states.values()) {
        state.hosted = true
        state.win.setSkipTaskbar(true)
        if (process.platform === 'win32')
          state.win.setAppDetails({ appId: windowsAppIds.workbench })
      }
    }
    syncTray()
    const shortcutJob = argv.find((v) => /^--toolkit-page=shortcuts-[0-9a-f-]{36}$/.test(v))
    if (shortcutJob) {
      const file = path.join(shared, 'toolkit', shortcutJob.slice(15))
      let result
      try {
        const v = JSON.parse(readFileSync(file, 'utf8'))
        if (v?.field === 'run') runTool(v.id, true)
        else if (v) setShortcut(v)
        result = {
          settings: shortcutSettings(),
        }
      } catch (e) {
        result = { error: e.code ? '快捷键请求不可用' : e.message }
      }
      writeFileSync(file + '.tmp', JSON.stringify(result))
      renameSync(file + '.tmp', file + '.reply')
      return
    }
    if (argv.includes('--toolkit-page=translate')) {
      if (!cfg.translate.enabled) {
        fail(Error('请先启用截图翻译'))
        return
      }
      void capture('translate', hosted).catch(fail)
      return
    }
    if (argv.includes('--toolkit-page=color')) {
      if (!cfg.color.enabled) {
        fail(Error('请先启用屏幕取色'))
        return
      }
      void capture('color', hosted).catch(fail)
      return
    }
    if (argv.includes('--toolkit-capture')) {
      if (!cfg.capture.enabled) {
        fail(Error('请先在工具集设置中启用截图'))
        return
      }
      const fromHost = hosted
      void capture(undefined, fromHost).catch((error) => fail(error, fromHost))
    } else {
      targetTool = argv.find((v) => v.startsWith('--toolkit-page='))?.slice(15)
      const batch = argv.find((v) => v.startsWith('--toolkit-batch='))?.slice(16)
      if (batch) {
        if (
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(batch) ||
          !['rename', 'resize'].includes(targetTool)
        ) {
          fail(Error('批次无效'))
          return
        }
        targetTool = { id: batch, tool: targetTool }
      }
      if (!hosted) standaloneHome = true
      settings()
      home.webContents.send('toolkit:tool-target', targetTool)
    }
  }
  app.on('will-quit', () => globalShortcut.unregisterAll())
  function syncTray() {
    if (hosted) {
      tray?.destroy()
      tray = undefined
      return
    }
    if (tray) return
    tray = new Tray(path.join(here, 'toolkit.ico'))
    tray.setToolTip('工具集')
    updateTrayMenu()
    tray.on('click', () => settings())
  }
  function updateTrayMenu() {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: '屏幕截图',
          enabled: cfg.capture.enabled,
          click: () => void capture().catch(fail),
        },
        {
          label: '屏幕取色',
          enabled: cfg.color.enabled,
          click: () => void capture('color').catch(fail),
        },
        { label: '截图翻译', enabled: cfg.translate.enabled, click: () => runTool('translate') },
        {
          label: '划词助手（3 秒后读取）',
          enabled: cfg.selection.enabled,
          click: () => runTool('selection', true),
        },
        { type: 'separator' },
        { label: '工具集设置', click: () => settings() },
        { label: '退出工具集', click: () => app.quit() },
      ]),
    )
  }
  app.on('before-quit', () => {
    connections.close()
    tray?.destroy()
  })
  app.on('window-all-closed', () => {})
  dispatchIntent = openIntent
  openIntent(process.argv)
  for (const argv of pendingIntents.splice(0)) openIntent(argv)
}
