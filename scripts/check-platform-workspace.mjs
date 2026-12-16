import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

// Run the real workspace effects with simulated browser events, without mounting Electron.
function load(file, start, end, context, expression) {
  const source = readFileSync(
    new URL(`../src/renderer/src/app/${file}`, import.meta.url),
    'utf8',
  ).replaceAll('\r\n', '\n')
  const first = source.indexOf(start)
  const last = end ? source.indexOf(end, first) : source.length
  assert.ok(first >= 0 && last > first)
  const js = stripTypeScriptTypes(source.slice(first, last).replace(/^export /gm, ''))
  return runInNewContext(`${js}\n${expression}`, context)
}

function signal() {
  const listeners = new Set()
  return {
    listen(fn) {
      listeners.add(fn)
      return { dispose: () => listeners.delete(fn) }
    },
    emit() {
      for (const listener of listeners) listener()
    },
    listeners,
  }
}

test('空闲不轮询停靠区，分屏、遮挡和重新挂载后同步，卸载释放监听', () => {
  const frames = new Map()
  const changes = signal()
  const active = signal()
  const drag = signal()
  const zones = []
  let next = 0
  let reads = 0
  let reports = 0
  let blocked = false
  let width = 500
  const element = {
    getBoundingClientRect() {
      reads++
      return { x: 0, y: 40, width, height: 400 }
    },
    checkVisibility: () => true,
    getClientRects: () => [1],
  }
  const api = {
    groups: [{ id: 'left', element }],
    onWillDragPanel: drag.listen,
    onDidLayoutChange: changes.listen,
    onDidActivePanelChange: active.listen,
  }
  const resize = signal()
  const mutations = signal()
  const observed = new Set()
  function observer(event) {
    return class {
      constructor(callback) {
        this.binding = event.listen(callback)
      }
      observe(target) {
        if (event === resize) observed.add(target)
      }
      unobserve(target) {
        if (event === resize) observed.delete(target)
      }
      disconnect() {
        if (event === resize) observed.clear()
        this.binding.dispose()
      }
    }
  }
  const window = Object.assign(new EventTarget(), {
    componentHost: { dropZone: (zone) => zones.push(zone) },
  })
  const tick = () => {
    const pending = [...frames.values()]
    frames.clear()
    for (const fn of pending) fn()
  }
  let dispose
  const mount = load(
    'componentPrototype.tsx',
    'export function useComponentPrototype(',
    'export function useMusicHostState(',
    {
      window,
      document: {
        body: {},
        documentElement: { dataset: {} },
        querySelector: (s) => (s === '.docking-area' ? element : blocked ? {} : null),
      },
      ResizeObserver: observer(resize),
      MutationObserver: observer(mutations),
      requestAnimationFrame(fn) {
        frames.set(++next, fn)
        return next
      },
      cancelAnimationFrame: (id) => frames.delete(id),
      useEffect: (effect) => {
        dispose = effect()
      },
      trackLayout: () => ({ dispose() {} }),
      bindBuiltinDock: () => ({ report: () => reports++, dispose() {} }),
    },
    'useComponentPrototype',
  )
  for (let cycle = 0; cycle < 3; cycle++) {
    mount(api, 8, () => {})
    tick()
    assert.equal(zones.at(-1)[0].id, 'left')
    const baseline = { reads, reports }
    for (let i = 0; i < 120; i++) tick()
    assert.deepEqual({ reads, reports }, baseline, '120 个静止帧不应重复读取几何或上报工作区')
    const count = zones.length
    width++
    resize.emit()
    resize.emit()
    assert.equal(frames.size, 1)
    tick()
    assert.equal(zones.at(-1)[0].width, width)
    changes.emit()
    tick()
    assert.equal(zones.length, count + 1)
    const right = {
      ...element,
      getBoundingClientRect: () => ({ x: width + 8, y: 40, width: 300, height: 400 }),
    }
    api.groups.push({ id: 'right', element: right })
    changes.emit()
    active.emit()
    tick()
    assert.equal(zones.at(-1)[1].x, width + 8)
    assert.ok(observed.has(right))
    api.groups.pop()
    changes.emit()
    tick()
    assert.ok(!observed.has(right))
    blocked = true
    mutations.emit()
    tick()
    assert.equal(zones.at(-1), null)
    blocked = false
    mutations.emit()
    tick()
    assert.equal(zones.at(-1)[0].id, 'left')
    api.groups = []
    changes.emit()
    tick()
    assert.equal(zones.at(-1)[0].id, '')
    api.groups = [{ id: 'left', element }]
    changes.emit()
    dispose()
    window.dispatchEvent(new Event('resize'))
    assert.equal(observed.size, 0)
    assert.equal(frames.size, 0)
    assert.equal(zones.at(-1), null)
    for (const event of [changes, active, drag, mutations, resize])
      assert.equal(event.listeners.size, 0)
  }
})

function session() {
  const values = new Map()
  const window = Object.assign(new EventTarget(), {
    musicDock: { layout() {} },
    fitbayToolkit: { available: async () => true },
  })
  const changes = signal()
  const ids = ['component-music', 'component-toolkit']
  const layout = {
    grid: {
      orientation: 'HORIZONTAL',
      width: 1000,
      height: 600,
      root: {
        type: 'branch',
        size: 600,
        data: ids.map((id) => ({
          type: 'leaf',
          size: 496,
          data: { id, views: [id], activeView: id },
        })),
      },
    },
    panels: Object.fromEntries(
      ids.map((id, i) => [id, { id, contentComponent: i ? 'toolkit' : 'component-slot' }]),
    ),
    activeGroup: ids[0],
  }
  const api = {
    groups: ids,
    getPanel: (id) => layout.panels[id],
    toJSON: () => structuredClone(layout),
    fromJSON: (value) => {
      api.restored = value
      api.groups = value.grid.root.data.map((item) => item.data.id)
    },
    onDidLayoutChange: changes.listen,
  }
  const storage = load(
    'layoutStorage.ts',
    'export const layoutStorageKey',
    undefined,
    {
      window,
      document: { documentElement: {} },
      getComputedStyle: () => ({ getPropertyValue: () => '8px' }),
      localStorage: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (k, v) => values.set(k, v),
      },
      fixtureWorkspace: false,
      retiredPanelIds: [],
      modules: [],
      readPreferences: () => ({ language: 'zh-CN' }),
      createDefaultLayout: () => {
        api.restored = 'default'
      },
      structuredClone,
      clearTimeout,
      setTimeout,
    },
    '({trackLayout, restoreLayout, switchLayout, switchingLayout})',
  )
  return { layout, api, window, changes, ...storage }
}

// Dockview.fromJSON clears non-reused panels synchronously before restoring groups.
function mountedWorkspace() {
  const { api, layout, window, switchLayout, switchingLayout } = session()
  const removed = signal()
  const empty = {
    ...layout,
    panels: {},
    grid: { ...layout.grid, root: { ...layout.grid.root, data: [] } },
  }
  delete empty.activeGroup
  api.panels = Object.values(layout.panels)
  api.getPanel = (id) => api.panels.find((panel) => panel.id === id)
  api.onDidAddPanel = signal().listen
  api.onDidActivePanelChange = signal().listen
  api.onDidRemovePanel = removed.listen
  api.addGroup = () => api.groups.push('quick-start')
  api.clear = () => {
    while (api.panels.length) {
      api.panels.pop()
      removed.emit()
    }
    api.groups = []
  }
  api.fromJSON = (snapshot) => {
    const reused = new Map(api.panels.map((panel) => [panel.id, panel]))
    api.clear()
    api.groups = snapshot.grid.root.data.map((item) => item.data.id)
    api.panels = Object.values(snapshot.panels).map((panel) => reused.get(panel.id) ?? panel)
  }
  let dispose
  load(
    'App.tsx',
    'useEffect(() => {\n    const api = workspace.api',
    'const onReady =',
    {
      workspace: { api },
      fixtureWorkspace: false,
      switchingLayout,
      useEffect: (fn) => {
        dispose = fn()
      },
      finishFirstEntry() {},
      setFirstEntry() {},
      setWorkspace() {},
      queueMicrotask,
    },
    'undefined',
  )
  api.removePanel = (panel) => {
    api.groups = api.groups.filter((id) => id !== panel.id)
    api.panels = api.panels.filter((p) => p !== panel)
    removed.emit()
  }
  return { api, empty, layout, window, switchLayout, dispose }
}

test('两次恢复复用工具集面板时，迟到的旧安装状态不能删掉当前面板', async () => {
  const { api, layout, window, switchLayout, dispose } = mountedWorkspace()
  const previous = Promise.withResolvers()
  window.fitbayToolkit.available = () => previous.promise
  switchLayout(api, layout)
  const original = api.getPanel('component-toolkit')
  assert.ok(original)
  window.fitbayToolkit.available = async () => true
  switchLayout(api, layout)
  await Promise.resolve()
  previous.resolve(false)
  await Promise.resolve()
  assert.equal(api.getPanel('component-toolkit'), original)
  window.fitbayToolkit.available = async () => false
  switchLayout(api, layout)
  await Promise.resolve()
  assert.equal(api.getPanel('component-toolkit'), undefined)
  dispose()
})

test('切换到只含已移除示例的旧布局，仍保留快速开始入口', async () => {
  const { api, empty, switchLayout, dispose } = mountedWorkspace()
  const id = 'component-example'
  empty.panels[id] = { id, contentComponent: 'component-slot' }
  empty.grid.root.data.push({ type: 'leaf', size: 1000, data: { id, views: [id] } })
  switchLayout(api, empty)
  await Promise.resolve()
  assert.deepEqual(api.groups, ['quick-start'])
  dispose()
})

test('有停靠面板时切换到已关闭快速开始的命名布局，保留显式空布局', async () => {
  const { api, empty, switchLayout, dispose } = mountedWorkspace()
  switchLayout(api, { ...empty, quickStartClosed: true })
  await Promise.resolve()
  assert.equal(api.groups.length, 0)
  dispose()
})

test('从已有快速开始切换空白工作台，结果与空白启动一致', async () => {
  const { api, switchLayout, dispose } = mountedWorkspace()
  api.clear()
  await Promise.resolve()
  assert.equal(api.groups.length, 1)
  switchLayout(api, undefined, true)
  await Promise.resolve()
  assert.equal(api.groups.length, 1)
  dispose()
})

test('面板刚移除就卸载工作台，微任务不再操作旧实例', async () => {
  const { api, dispose } = mountedWorkspace()
  api.clear()
  dispose()
  await Promise.resolve()
  assert.equal(api.groups.length, 0)
})

for (const [name, change] of [
  [
    '零宽',
    (layout) => {
      layout.grid.width = 0
    },
  ],
  [
    '缺失分组',
    (layout) => {
      layout.grid.root.data.pop()
    },
  ],
  [
    '超出读取上限',
    (layout) => {
      layout.panels['component-music'].title = 'x'.repeat(100000)
    },
  ],
]) {
  test(`退出时${name}的快照不能覆盖可恢复的混合停靠布局`, () => {
    const { layout, api, window, changes, trackLayout, restoreLayout } = session()
    const tracker = trackLayout(api)
    tracker.flush()
    change(layout)
    changes.emit()
    window.dispatchEvent(new Event('beforeunload'))
    tracker.dispose()
    restoreLayout(api, 8)
    assert.equal(api.restored.activeGroup, 'component-music')
    assert.deepEqual(
      api.restored.grid.root.data.map((item) => item.size),
      [500, 500],
    )
    assert.equal(api.restored.panels['component-toolkit'].title, '工具集')
    assert.equal(changes.listeners.size, 0)
  })
}

test('暂停时保留提交前布局，恢复后正常清空布局仍能保存', () => {
  const { layout, api, window, trackLayout, restoreLayout } = session()
  const tracker = trackLayout(api)
  tracker.pause()
  layout.grid.root.data = []
  layout.panels = {}
  delete layout.activeGroup
  api.groups = []
  tracker.flush()
  restoreLayout(api, 8)
  assert.equal(api.restored.activeGroup, 'component-music')
  api.groups = []
  tracker.resume()
  window.dispatchEvent(new Event('beforeunload'))
  tracker.dispose()
  restoreLayout(api, 8)
  assert.equal(api.restored.quickStartClosed, true)
  assert.deepEqual(api.restored.panels, {})
})

test('分隔线拖动在松开、取消、窗口失焦和卸载时各释放一次', () => {
  const listeners = new Map()
  let releases = 0
  let dispose
  class Handle {
    closest() {
      return this
    }
    getBoundingClientRect() {
      return { width: 8, height: 600 }
    }
    setPointerCapture() {}
  }
  const target = new Handle()
  target.parentElement = {
    children: [target],
    parentElement: {
      querySelectorAll: (selector) => (selector.includes('dv-view-container') ? [{}, {}] : []),
      getBoundingClientRect: () => ({ width: 1000, left: 0 }),
    },
  }
  const mount = load(
    'useEdgeCollapse.ts',
    'type Size =',
    undefined,
    {
      Element: Handle,
      window: {
        addEventListener(type, fn) {
          assert.ok(!listeners.has(type))
          listeners.set(type, fn)
        },
        removeEventListener(type, fn) {
          if (type === 'pointermove') releases++
          if (listeners.get(type) === fn) listeners.delete(type)
        },
      },
      useEffect: (fn) => {
        dispose = fn()
      },
      useState: () => [[], () => {}],
    },
    'useEdgeCollapse',
  )
  mount({ groups: [] })
  const event = { target, button: 0, pointerId: 7, clientX: 500 }
  for (const type of ['pointerup', 'pointercancel', 'blur']) {
    listeners.get('pointerdown')(event)
    listeners.get(type)?.(event)
    assert.deepEqual([...listeners.keys()], ['pointerdown'], type)
  }
  listeners.get('pointerdown')(event)
  dispose()
  assert.equal(listeners.size, 0)
  assert.equal(releases, 4)
})
