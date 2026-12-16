import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'

// Exercise the actual IPC handlers with controlled async boundaries, without a desktop.
const stub =
  'data:text/javascript,' +
  encodeURIComponent(`
  import { EventEmitter } from 'node:events'
  export const ipcMain = new EventEmitter()
  ipcMain.handle = ipcMain.on
  export const session = { fromPartition: () => ({
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
    webRequest: { onBeforeRequest() {} },
  }) }
  export class WebContentsView {
    static created = 0
    constructor() { WebContentsView.created++ }
    webContents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false, isCrashed: () => false, send() {},
      loadFile: async () => {}, close: () => this.webContents.emit('destroyed'),
    })
    setBackgroundColor() {}
    setVisible() {}
  }
  export const screen = {}, nativeImage = {}, BaseWindow = class {}
`)
const hook = registerHooks({
  resolve(specifier, context, next) {
    return specifier === 'electron' ? { url: stub, shortCircuit: true } : next(specifier, context)
  },
})
const { componentView } = await import('../examples/component-host/component-view.mjs')
const { ipcMain, WebContentsView } = await import(stub)
hook.deregister()

function fixture(overrides) {
  ipcMain.removeAllListeners()
  WebContentsView.created = 0
  let disposed = 0
  const host = componentView({
    componentRoot: path.resolve('examples/sample-component'),
    here: path.resolve('examples/component-host'),
    shell: () => undefined,
    isShell: () => true,
    isQuitting: () => false,
    keepRunning: () => false,
    onStateChange() {},
    openWorkbench: async () => {},
    secure() {},
    onDispose() {
      disposed++
    },
    ...overrides,
  })
  host.listen()
  const call = (name, ...args) => ipcMain.listeners('prototype:' + name)[0]({}, ...args)
  return { call, disposed: () => disposed, host }
}

function dockedFixture(overrides) {
  const children = new Set()
  const contents = []
  const shell = {
    isDestroyed: () => false,
    isVisible: () => true,
    webContents: { send() {} },
    contentView: {
      addChildView: (view) => children.add(view),
      removeChildView: (view) => children.delete(view),
    },
  }
  const fixtureState = fixture({
    shell: () => shell,
    keepRunning: () => true,
    ...overrides,
    secure(wc) {
      contents.push(wc)
      wc.close = () => {
        wc.closes = (wc.closes ?? 0) + 1
      }
    },
  })
  return { ...fixtureState, children, contents }
}

test('关闭到后台只撤销临时共享，保留播放视图并拒绝后台重新授权', async () => {
  let stopped = 0
  const { call, host, contents, disposed } = dockedFixture({ onBackground: () => stopped++ })
  await call('restore')
  const event = { sender: contents[0], senderFrame: contents[0].mainFrame }
  assert.ok(host.isSender(event, true))
  call('close')
  assert.equal(stopped, 1)
  assert.ok(host.isSender(event))
  assert.equal(host.isSender(event, true), false)
  call('toggle-visibility')
  assert.ok(host.isSender(event, true))
  host.closeWithWorkbench()
  assert.equal(stopped, 2)
  assert.equal(disposed(), 0)
  assert.equal(call('status').phase, 'ready')
  host.quit()
})

test('停止后先释放本轮服务，旧销毁和崩溃事件不会触碰重开的实例', async () => {
  const { call, children, contents, disposed } = dockedFixture()
  await call('restore')
  const old = contents[0]
  call('stop')
  assert.equal(disposed(), 1)
  assert.equal(old.listenerCount('render-process-gone'), 0)
  assert.equal(old.listenerCount('destroyed'), 0)
  assert.equal(children.size, 0)
  await call('restore')
  old.emit('render-process-gone')
  old.emit('destroyed')
  assert.equal(disposed(), 1)
  assert.equal(call('status').phase, 'ready')
  assert.equal(children.size, 1)
  call('stop')
  assert.equal(disposed(), 2)
})

test('崩溃时释放原生视图和监听器，保留崩溃提示并可重开', async () => {
  const { call, children, contents, disposed } = dockedFixture()
  await call('restore')
  const old = contents[0]
  old.emit('render-process-gone')
  assert.equal(call('status').phase, 'crashed')
  assert.match(call('status').error, /CRASHED/)
  assert.equal(children.size, 0)
  assert.equal(old.closes, 1)
  assert.equal(old.listenerCount('render-process-gone'), 0)
  old.emit('destroyed')
  assert.equal(disposed(), 1)
  await call('layout', true)
  assert.equal(call('status').phase, 'ready')
  assert.equal(children.size, 1)
  call('stop')
})

test('外部销毁后不能仍标记为 ready，重开不再使用旧实例', async () => {
  const { call, contents, disposed } = dockedFixture()
  await call('restore')
  const old = contents[0]
  old.isDestroyed = () => true
  old.emit('destroyed')
  assert.equal(call('status').phase, 'crashed')
  assert.equal(old.closes, undefined)
  assert.equal(disposed(), 1)
  await call('layout', true)
  assert.equal(contents.length, 2)
  call('stop')
})

test('后台视图崩溃后重新停靠不继承旧的隐藏状态', async () => {
  const { call, contents } = dockedFixture()
  await call('restore')
  call('close')
  assert.equal(call('status').presentation, 'background')
  contents[0].emit('render-process-gone')
  await call('layout', true)
  assert.equal(call('status').presentation, 'full')
  call('stop')
})

test('后台隐藏和恢复不释放视图，退出只释放一次', async () => {
  const { call, children, contents, disposed, host } = dockedFixture()
  await call('restore')
  call('close')
  assert.equal(call('status').presentation, 'background')
  assert.equal(children.size, 1)
  call('toggle-visibility')
  assert.equal(call('status').presentation, 'full')
  assert.equal(contents.length, 1)
  assert.equal(disposed(), 0)
  host.quit()
  host.quit()
  assert.equal(contents[0].closes, 1)
  assert.equal(disposed(), 1)
})

test('停止优先于清单读取，之后显式再开仍能进入停靠', async () => {
  const gate = Promise.withResolvers()
  const { call } = fixture({ componentRoot: () => gate.promise })
  const first = call('open')
  call('stop')
  const second = call('open')
  gate.resolve(path.resolve('examples/sample-component'))
  const results = await Promise.all([first, second])
  call('stop')
  assert.deepEqual(
    results.map((r) => r.ok),
    [false, true],
  )
  assert.equal(WebContentsView.created, 1)
})

test('未停止时并发打开共用同一个视图', async () => {
  const { call } = fixture()
  const results = await Promise.all([call('open'), call('open')])
  call('stop')
  assert.deepEqual(
    results.map((r) => r.ok),
    [true, true],
  )
  assert.equal(WebContentsView.created, 1)
})

test('会话初始化时停止，释放服务且不创建视图', async () => {
  const entered = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const { call, disposed } = fixture({
    configureSession() {
      entered.resolve()
      return gate.promise
    },
  })
  const opening = call('open')
  await entered.promise
  call('stop')
  gate.resolve()
  const result = await opening
  const phase = call('status').phase
  call('stop')
  assert.equal(result.ok, false)
  assert.equal(phase, 'stopped')
  assert.equal(WebContentsView.created, 0)
  assert.equal(disposed(), 1)
})

test('取消初始化后，旧会话先释放，新会话再启动', async () => {
  const entered = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const events = []
  const { call } = fixture({
    configureSession() {
      events.push('setup')
      entered.resolve()
      return gate.promise
    },
    onDispose() {
      events.push('dispose')
    },
  })
  const opening = call('open')
  await entered.promise
  call('stop')
  const retry = call('open')
  gate.resolve()
  const results = await Promise.all([opening, retry])
  call('stop')
  assert.deepEqual(
    results.map((r) => r.ok),
    [false, true],
  )
  assert.deepEqual(events, ['setup', 'dispose', 'setup', 'dispose'])
})

test('停止后的旧停靠失败不能把组件标为 ready', async () => {
  const entered = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const { call } = fixture({
    openWorkbench() {
      entered.resolve()
      return gate.promise
    },
  })
  const opening = call('open')
  await entered.promise
  call('stop')
  gate.reject(Error('旧窗口已关闭'))
  assert.equal((await opening).ok, false)
  assert.equal(call('status').phase, 'stopped')
})
