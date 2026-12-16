import { BaseWindow, WebContentsView, session, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { watchNativeDock, positionAtRelease, outsideRelease } from './native-dock.mjs'
import { musicThumbnails } from './music-thumbnails.mjs'
export function componentView({
  music,
  prompts = false,
  language = 'zh-CN',
  componentRoot,
  here,
  shell,
  isShell,
  options,
  show,
  secure,
  dockTarget,
  openWorkbench,
  background,
  supportsAcrylic,
  isQuitting,
  onDispose,
  onBackground,
  configureSession,
  keepRunning,
  setKeepRunning,
  onStateChange,
}) {
  const hostChannel = prompts ? 'prompt-prototype' : music ? 'music-prototype' : 'prototype'
  const viewChannel = prompts ? 'prompt-sample' : music ? 'music-sample' : 'sample'
  let standalone, view, parent
  let mode = 'standalone'
  let presentation = 'full'
  let fullWindowBounds
  let fullWindowMaximized = false
  let phase = 'stopped'
  let error = ''
  let entry
  const sessionId = randomUUID()
  let transfer = 0
  let confirmedTransfer = 0
  let transferTimer
  let pendingAttach
  let generation = 0
  const thumbnails =
    music && process.platform === 'win32'
      ? musicThumbnails((action) => {
          if (view && !view.webContents.isDestroyed())
            view.webContents.send('music:transport', action)
        })
      : undefined

  let dragOver = null
  let settingsRequest = 0
  let settingsTarget
  let settingsEntries = []
  let version
  let material
  let placement = null
  const snapshot = () => ({
    mode,
    language,
    material: mode === 'docked' ? material : undefined,
    presentation,
    settingsRequest,
    settingsTarget,
    keepRunning: keepRunning(),
    phase,
    error,
    sessionId,
    dragOver,
    placement,
    transfer,
  })
  function broadcast() {
    onStateChange()
    if (phase === 'stopped' || phase === 'crashed') thumbnails?.reset()
    else thumbnails?.owner(parent)
    if (shell() && !shell().isDestroyed())
      shell().webContents.send(`${hostChannel}:state`, snapshot())
    if (view && !view.webContents.isDestroyed() && !view.webContents.isCrashed())
      view.webContents.send(`${viewChannel}:state`, snapshot())
  }
  function isSample(event, foregroundOnly = false) {
    return (
      view &&
      event.sender === view.webContents &&
      event.senderFrame === view.webContents.mainFrame &&
      (!foregroundOnly ||
        (phase === 'ready' &&
          presentation === 'full' &&
          (mode !== 'docked' || shell()?.isVisible())))
    )
  }
  function moveTo(window) {
    if (parent && !parent.isDestroyed()) parent.contentView.removeChildView(view)
    window.contentView.addChildView(view)
    parent = window
  }
  function preview(value) {
    if (JSON.stringify(dragOver) !== JSON.stringify(value)) {
      dragOver = value
      broadcast()
    }
  }
  // Dispose the current session before another open can reuse its services. Electron's
  // destroyed event may arrive after close() returns, including after a new view exists.
  function releaseView(reason = '音乐组件已关闭') {
    if (!view) return
    const current = view
    const contents = current.webContents
    view = undefined
    contents.off('destroyed', onGone)
    contents.off('render-process-gone', onGone)
    if (parent && !parent.isDestroyed()) parent.contentView.removeChildView(current)
    parent = undefined
    if (!contents.isDestroyed()) contents.close()
    onDispose?.(reason)
  }
  function invalidateView() {
    generation++
    pendingAttach = undefined
    clearTimeout(transferTimer)
    placement = null
    dragOver = null
    settingsRequest = 0
    presentation = 'full'
  }
  function onGone() {
    if (view?.webContents !== this) return
    invalidateView()
    phase = 'crashed'
    error = `CRASHED：${music ? '音乐组件' : '示例组件'}退出，可重新打开；工作台仍可使用`
    releaseView('音乐组件渲染进程退出')
    broadcast()
  }
  function stopComponent() {
    invalidateView()
    phase = 'stopped'
    mode = 'standalone'
    fullWindowBounds = undefined
    fullWindowMaximized = false
    const window = standalone
    standalone = undefined
    releaseView()
    window?.close()
    broadcast()
  }
  function setPresentation(next) {
    if (phase !== 'ready' || next === presentation) return
    presentation = next
    if (next !== 'full') onBackground?.()
    view.setVisible(false)
    if (mode === 'standalone' && standalone) {
      if (next === 'background') standalone.hide()
      else {
        if (next === 'bar') {
          fullWindowMaximized = standalone.isMaximized()
          fullWindowBounds = standalone.getNormalBounds()
          if (fullWindowMaximized) standalone.unmaximize()
          standalone.setContentSize(Math.max(560, standalone.getContentSize()[0]), 40)
        } else if (fullWindowBounds) {
          standalone.setBounds(fullWindowBounds)
          if (fullWindowMaximized) standalone.maximize()
          fullWindowBounds = undefined
        }
        view.setVisible(true)
        show(standalone)
      }
    }
    broadcast()
    if (next === 'full' && mode === 'docked') shell()?.webContents.send(`${hostChannel}:activate`)
  }
  function detach(point) {
    clearTimeout(transferTimer)
    if (!view || view.webContents.isDestroyed() || view.webContents.isCrashed()) return
    if (!standalone || standalone.isDestroyed()) {
      standalone = new BaseWindow({
        ...options(660, 620),
        title: prompts
          ? language === 'en'
            ? 'Prompt library'
            : '提示词库'
          : music
            ? 'Music'
            : '示例组件 · 独立窗口',
      })
      watchNativeDock(standalone, {
        target: (point) => {
          return presentation === 'full' && mode === 'standalone' && phase === 'ready'
            ? dockTarget(point, standalone)
            : null
        },
        commit: (hit) => void attach(hit),
        preview,
      })
      standalone.on('resize', () => {
        if (mode === 'standalone' && view) {
          const [width, height] = standalone.getContentSize()
          view.setBounds({ x: 0, y: 0, width, height })
        }
      })
      const owner = standalone
      standalone.on('close', (event) => {
        if (
          standalone === owner &&
          mode === 'standalone' &&
          !isQuitting() &&
          keepRunning() &&
          phase === 'ready'
        ) {
          event.preventDefault()
          setPresentation('background')
        }
      })
      standalone.on('closed', () => {
        if (standalone !== owner) return
        presentation = 'full'
        fullWindowBounds = undefined
        standalone = undefined
        if (!isQuitting() && mode === 'standalone') {
          stopComponent()
        }
      })
    }
    if (point) positionAtRelease(standalone, point, background)
    moveTo(standalone)
    mode = 'standalone'
    phase = 'ready'
    const [width, height] = standalone.getContentSize()
    view.setBounds({ x: 0, y: 0, width, height })
    view.setVisible(true)
    show(standalone)
    broadcast()
  }
  async function discover(reportFailure = true) {
    const started = generation
    try {
      const folder = typeof componentRoot === 'function' ? await componentRoot() : componentRoot
      if (!folder)
        throw new Error(
          music ? 'NOT_INSTALLED：请先安装 FitBay Music' : 'NOT_INSTALLED：未登记组件',
        )
      const root = await realpath(folder)
      const manifest = JSON.parse(await readFile(path.join(root, 'component.json'), 'utf8'))
      if (
        manifest.manifestVersion !== 1 ||
        manifest.protocol !== '0.1' ||
        manifest.hostApi !== '0.1'
      )
        throw new Error('INCOMPATIBLE：需要 manifest 1、协议/宿主 API 0.1')
      if (
        manifest.id !==
          (prompts ? 'io.fitbay.prompts' : music ? 'io.fitbay.music' : 'io.example.counter') ||
        manifest.uiEntry !== 'index.html' ||
        JSON.stringify(manifest.capabilities) !== '["view.transfer"]'
      )
        throw new Error('DENIED：组件标识、入口或权限与固定清单不符')
      entry = await realpath(path.join(root, manifest.uiEntry))
      if (path.dirname(entry) !== root) throw new Error('DENIED：入口越界')
      version = typeof manifest.version === 'string' ? manifest.version : undefined
      settingsEntries = (Array.isArray(manifest.settingsEntries) ? manifest.settingsEntries : [])
        .filter(
          (e) =>
            typeof e?.target === 'string' &&
            /^[a-z][a-z0-9.-]{0,63}$/.test(e.target) &&
            typeof e.name === 'string' &&
            typeof e.path === 'string' &&
            e.path.length <= 300,
        )
        .slice(0, 200)
        .map(({ name, target, path }) => ({
          name,
          target,
          path: prompts ? path.replace(/^(文件库|提示词仓库)(?=\s*[→›])/, '提示词库') : path,
        }))
      return root
    } catch (failure) {
      if (!reportFailure || started !== generation) return
      error = failure.code === 'ENOENT' ? 'NOT_INSTALLED：组件清单或入口不存在' : failure.message
      phase = 'unavailable'
      broadcast()
    }
  }
  let pendingOpen
  function openComponent(restoreWindow, showDetached = true) {
    if (pendingOpen?.generation === generation) return pendingOpen.promise
    const started = generation
    const previous = pendingOpen?.promise
    // Sessions are shared across opens. Finish cancelled setup and disposal before reusing one.
    const promise = loadComponent(restoreWindow, showDetached, started, previous)
      .catch((failure) => {
        if (started !== generation) return false
        throw failure
      })
      .finally(() => {
        if (pendingOpen?.promise === promise) pendingOpen = undefined
      })
    pendingOpen = { generation: started, promise }
    return promise
  }
  async function loadComponent(restoreWindow, showDetached, started, previous) {
    if (previous) await previous.catch(() => {})
    if (started !== generation) return false
    if (view && !view.webContents.isDestroyed() && !view.webContents.isCrashed()) return true
    const root = await discover()
    if (started !== generation || !root || restoreWindow?.isDestroyed()) return false
    releaseView()
    const isolated = session.fromPartition(
      prompts
        ? 'persist:fitbay-prompts'
        : music
          ? 'persist:fitbay-music-player'
          : `component-${sessionId}`,
    )
    await configureSession?.(isolated, root)
    if (started !== generation || restoreWindow?.isDestroyed()) {
      onDispose?.('组件打开已取消')
      return false
    }
    const allowOutput = (contents, permission) =>
      !!music &&
      permission === 'speaker-selection' &&
      contents === view?.webContents &&
      contents?.getURL().split('?')[0] === pathToFileURL(path.join(root, 'index.html')).href
    isolated.setPermissionRequestHandler((contents, permission, callback) =>
      callback(allowOutput(contents, permission)),
    )
    isolated.setPermissionCheckHandler(allowOutput)
    const allowed = new Set(
      ['index.html', 'component.js', 'component.css'].map(
        (file) => pathToFileURL(path.join(root, file)).href,
      ),
    )
    if (music) {
      for (const image of ['default-cover.png', 'default-artist.webp']) {
        allowed.add(pathToFileURL(path.join(root, image)).href)
      }
    }
    isolated.webRequest.onBeforeRequest((details, callback) =>
      callback({
        cancel:
          !allowed.has(details.url.split('?')[0]) &&
          !(
            music &&
            (details.url.startsWith('blob:') ||
              details.url.startsWith('fitbay-audio://track/') ||
              /^fitbay-plugin:\/\/(wave|tags|rules|path)\/panel\.(js|css)(\?|$)/.test(details.url))
          ),
      }),
    )
    view = new WebContentsView({
      webPreferences: {
        session: isolated,
        preload: prompts
          ? path.join(here, 'prompt-preload.cjs')
          : music
            ? path.resolve(root, '../host/music-preload.cjs')
            : path.join(here, 'sample-preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    })
    const loadingView = view
    loadingView.setBackgroundColor(music ? '#202227' : '#00000000')
    secure(view.webContents)
    view.webContents.once('destroyed', onGone)
    view.webContents.once('render-process-gone', onGone)
    error = ''
    if (restoreWindow) restoreDockedView(restoreWindow)
    else if (showDetached) detach()
    await view.webContents.loadFile(entry, {
      query: supportsAcrylic ? { nativeBackdrop: 'acrylic' } : {},
    })
    if (started !== generation || view !== loadingView) return false
    if (music && !loadingView.webContents.isDestroyed()) loadingView.setBackgroundColor('#00000000')
    return true
  }
  function restoreDockedView(target) {
    view.setVisible(false)
    moveTo(target)
    mode = 'docked'
    phase = 'ready'
    standalone?.hide()
    broadcast()
  }
  function cancelAttach(reason) {
    clearTimeout(transferTimer)
    error = reason
    placement = null
    if (parent && parent === standalone && !parent.isDestroyed()) {
      phase = 'ready'
      broadcast()
    } else detach()
  }
  function attach(hit = null) {
    const started = generation
    pendingAttach ??= startAttach(hit, started).finally(() => {
      if (started === generation) pendingAttach = undefined
    })
    return pendingAttach
  }
  async function startAttach(hit, started) {
    if ((mode === 'docked' && phase === 'ready') || phase === 'attaching') return { ok: true }
    try {
      if (!(await openComponent(undefined, false))) return { ok: false, error }
      if (started !== generation) return { ok: false }
      if (mode === 'docked' && phase === 'ready') return { ok: true }
      error = ''
      placement = hit
      transfer++
      phase = 'attaching'
      const attachingView = view
      await openWorkbench()
      if (view !== attachingView || phase === 'stopped') return { ok: false }
      // The shell may already have acknowledged its bounds while loadFile was pending.
      if (mode === 'docked' && phase === 'ready') return { ok: true }
      broadcast()
      transferTimer = setTimeout(() => {
        cancelAttach('TIMEOUT：目标面板未就绪，保留独立窗口')
      }, 5000)
      return { ok: true }
    } catch (failure) {
      if (started !== generation) return { ok: false }
      if (!parent && view && !view.webContents.isDestroyed()) detach()
      phase = 'ready'
      error = failure.message
      broadcast()
      return { ok: false, error }
    }
  }

  return {
    isSender: isSample,
    setLanguage(next) {
      language = next
      if (view && !view.webContents.isDestroyed())
        view.webContents.send('music-sample:state', snapshot())
    },
    setMaterial(next) {
      material = next
      if (mode === 'docked' && view && !view.webContents.isDestroyed())
        view.webContents.send(`${viewChannel}:state`, snapshot())
    },
    discover,
    preview,
    listen() {
      if (music)
        ipcMain.on('music-sample:thumbnail-state', (event, state) => {
          if (isSample(event)) thumbnails?.update(state)
        })
      ipcMain.handle(`${viewChannel}:hello`, (event, payload) => {
        if (!isSample(event) || payload?.protocol !== '0.1') throw new Error('DENIED')
        return snapshot()
      })
      ipcMain.handle(`${viewChannel}:transfer`, (event, action) => {
        if (!isSample(event) || !['attach', 'detach'].includes(action))
          return { ok: false, error: 'DENIED' }
        setPresentation('full')
        if (action === 'attach') return attach()
        detach()
        return { ok: true }
      })
      ipcMain.handle(`${hostChannel}:status`, (event) => {
        if (!isShell(event)) throw new Error('DENIED')
        return snapshot()
      })
      ipcMain.handle(`${hostChannel}:inventory`, async (event) => {
        if (!isShell(event)) throw Error('DENIED')
        const installed = Boolean(await discover(false))
        return {
          installed,
          version: installed ? version : undefined,
          settingsEntries: installed ? settingsEntries : [],
        }
      })
      ipcMain.handle(`${hostChannel}:show`, async (event, settings, target) => {
        if (!isShell(event) || typeof settings !== 'boolean') throw Error('DENIED')
        const started = generation
        if (
          target !== undefined &&
          (!settings ||
            !(await discover(false)) ||
            !settingsEntries.some((e) => e.target === target))
        )
          return { ok: false, error: '设置项已不可用' }
        if (started !== generation) return { ok: false }
        if (settings && mode === 'standalone' && phase === 'ready') {
          setPresentation('full')
          if (parent?.isMinimized()) parent.restore()
          if (parent) show(parent)
        } else {
          if (mode === 'standalone') setPresentation('full')
          const result = await attach()
          if (!result.ok) return result
          setPresentation('full')
          shell()?.webContents.send(`${hostChannel}:activate`)
        }
        settingsTarget = target
        if (settings) settingsRequest++
        broadcast()
        return { ok: true }
      })
      ipcMain.handle(`${hostChannel}:layout`, async (event, included) => {
        if (!isShell(event) || typeof included !== 'boolean') throw Error('DENIED')
        if (!included) {
          if (mode === 'docked' && presentation === 'full') setPresentation('background')
          return
        }
        if (phase === 'ready') {
          presentation = 'full'
          restoreDockedView(shell())
        } else await openComponent(shell())
      })
      ipcMain.handle(`${hostChannel}:restore`, async (event) => {
        if (!isShell(event)) throw Error('DENIED')
        if (presentation !== 'full') return broadcast()
        if (phase === 'stopped') await openComponent(shell())
        else if (phase === 'ready' && mode === 'standalone') restoreDockedView(shell())
      })
      if (music)
        ipcMain.handle('music-sample:presentation', (event, next) => {
          if (!isSample(event) || !['full', 'bar', 'background'].includes(next))
            throw Error('DENIED')
          setPresentation(next)
        })
      ipcMain.handle(`${hostChannel}:toggle-visibility`, (event) => {
        if (!isShell(event)) throw Error('DENIED')
        setPresentation(presentation === 'background' ? 'full' : 'background')
      })
      ipcMain.handle(`${hostChannel}:stop`, (event) => {
        if (!isShell(event)) throw Error('DENIED')
        stopComponent()
      })
      ipcMain.handle(`${hostChannel}:close`, (event) => {
        if (!isShell(event)) throw Error('DENIED')
        if (keepRunning() && phase === 'ready') setPresentation('background')
        else stopComponent()
      })
      ipcMain.handle(`${hostChannel}:keep-running`, (event, value) => {
        if (!isShell(event) || typeof value !== 'boolean') throw Error('DENIED')
        setKeepRunning(value)
        broadcast()
        return value
      })
      ipcMain.handle(`${hostChannel}:open`, (event) => {
        if (!isShell(event)) throw new Error('DENIED')
        setPresentation('full')
        return attach()
      })
      ipcMain.handle(`${hostChannel}:detach`, (event, release) => {
        if (!isShell(event)) throw new Error('DENIED')
        if (mode !== 'docked' || phase !== 'ready') return
        if (release === undefined) return detach()
        const point = outsideRelease(shell(), release)
        if (point) detach(point)
      })
      ipcMain.on(`${hostChannel}:confirmed-transfer`, (event, id) => {
        event.returnValue = Boolean(isShell(event) && id > 0 && id === confirmedTransfer)
      })
      ipcMain.on(`${hostChannel}:bounds`, (event, bounds, id) => {
        if (!isShell(event) || !view || !['ready', 'attaching'].includes(phase)) return
        if (presentation === 'background' || (presentation === 'bar') !== (id === 'bar')) return
        if (phase === 'attaching' && id !== transfer) return
        if (bounds === null) {
          if (parent === shell()) view.setVisible(false)
          return
        }
        if (
          !bounds ||
          !['x', 'y', 'width', 'height'].every(
            (key) => Number.isFinite(bounds[key]) && bounds[key] >= 0,
          )
        )
          return
        const [width, height] = shell().getContentSize()
        if (
          bounds.width < 1 ||
          bounds.height < 1 ||
          bounds.x + bounds.width > width + 1 ||
          bounds.y + bounds.height > height + 1
        )
          return
        if (phase === 'attaching') {
          clearTimeout(transferTimer)
          const transferFocus = !background && standalone?.isFocused()
          moveTo(shell())
          if (transferFocus) shell().focus()
          mode = 'docked'
          confirmedTransfer = transfer
          phase = 'ready'
          standalone?.hide()
          broadcast()
        }
        if (mode === 'docked') {
          view.setBounds(
            Object.fromEntries(Object.entries(bounds).map(([k, v]) => [k, Math.round(v)])),
          )
          view.setVisible(true)
        }
      })
    },
    retained: () => phase === 'ready' && keepRunning(),
    inBackground: () =>
      phase === 'ready' &&
      (presentation === 'background' || (mode === 'docked' && !shell()?.isVisible())),
    closeWithWorkbench() {
      if (phase === 'attaching') cancelAttach('目标工作台已关闭')
      if (phase !== 'ready') return
      if (keepRunning()) {
        if (mode === 'standalone') setPresentation('background')
        else onBackground?.()
        return
      }
      if (mode === 'docked' || presentation === 'background') stopComponent()
    },
    reloading() {
      if (phase === 'attaching') cancelAttach('目标工作台已重新加载')
    },
    quit() {
      invalidateView()
      phase = 'stopped'
      releaseView()
    },
    async open() {
      if (!(await openComponent())) return false
      setPresentation('full')
      const window = parent ?? shell()
      if (mode === 'docked') shell().webContents.send(`${hostChannel}:activate`)
      if (window.isMinimized()) window.restore()
      show(window)
      return true
    },
    failure: () => error,
  }
}
