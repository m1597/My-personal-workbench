import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'

class Element {
  children = []
  attrs = {}
  dataset = {}
  isConnected = true
  value = ''
  textContent = ''
  append(...items) {
    this.children.push(...items)
  }
  replaceChildren(...items) {
    this.children = items
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value)
  }
  removeAttribute(name) {
    delete this.attrs[name]
  }
  focus() {}
  scrollIntoView() {
    this.scrolled = true
  }
  all() {
    return [this, ...this.children.flatMap((child) => child.all())]
  }
  get text() {
    return this.all()
      .map((child) => child.textContent)
      .join(' ')
  }
}

const app = { id: 'a', name: 'Notes', type: 'app', folder: 'Apps', source: '开始菜单' }
const file = { id: 'f', name: 'Notes', type: 'file', folder: 'Docs', detail: '带参数，仅定位' }
async function setup(t, overrides = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const [name, value] of Object.entries({
    document: { createElement: () => new Element() },
    HTMLElement: Element,
    customElements: { get: () => true },
  })) {
    globalThis[name] = value
    t.after(() => Reflect.deleteProperty(globalThis, name))
  }
  const { launcherView } = await import('../components/toolkit/launcher-view.js')
  const { feedback } = await import('../components/toolkit/ui-dom.js')
  const panel = new Element()
  const opened = []
  const api = {
    launcherOpen: async (id) => {
      opened.push(id)
    },
    launcherSearch: async () => ({ rows: [app, file] }),
    launcherRoots: async () => [],
    ...overrides,
  }
  launcherView(panel, api, feedback().button, assert.fail)
  await settle()
  const [, input, status, list] = panel.children
  const key = (key, props) => input.onkeydown({ key, isTrusted: true, ...props })
  const advance = async (ms) => {
    t.mock.timers.tick(ms)
    await settle()
  }
  return { panel, input, status, list, opened, key, advance }
}

test('arrows select a visible row, Enter opens only the highlighted result', async (t) => {
  const { key, list, opened, input } = await setup(t)
  key('ArrowDown')
  key('Enter', { isComposing: true })
  key('Enter', { repeat: true })
  key('Enter', { isTrusted: false })
  assert.deepEqual(opened, [])
  key('Enter')
  await settle()
  assert.deepEqual(opened, ['f'])
  assert.match(list.text, /开始菜单/)
  assert.match(list.text, /Docs/)
  assert.match(list.text, /带参数，仅定位/)
  assert.equal(list.children[1].attrs['aria-selected'], 'true')
  assert.equal(input.attrs['aria-activedescendant'], list.children[1].id)
  assert.ok(list.children[1].scrolled)
  key('ArrowUp')
  key('Enter')
  assert.deepEqual(opened, ['f', 'a'])
})

test('an open view picks up later software changes and stops polling when detached', async (t) => {
  let dirty = false,
    polls = 0,
    calls = 0
  const { advance, list, panel } = await setup(t, {
    launcherChanged: async () => {
      polls++
      return dirty
    },
    launcherSearch: async () => {
      calls++
      return { rows: dirty ? [app] : [] }
    },
  })
  await advance(3000)
  assert.equal(polls, 1)
  assert.equal(calls, 1)
  dirty = true
  await advance(3000)
  assert.equal(calls, 2)
  assert.match(list.text, /Notes/)
  panel.isConnected = false
  await advance(3000)
  assert.equal(polls, 2)
})

test('polling holds selection across ID changes and reorder, never opens a replacement', async (t) => {
  let n = 0
  const pending = Promise.withResolvers()
  const { key, opened, status, list, advance } = await setup(t, {
    launcherSearch: async () => {
      n++
      if (n === 2) return pending.promise
      return { rows: n === 1 ? [app, file] : [app], indexing: n < 3, indexed: 42, partial: true }
    },
  })
  assert.match(status.textContent, /42/)
  key('ArrowDown')
  const old = list.children[1]
  await advance(1500)
  key('Enter')
  await old.onclick({ isTrusted: true })
  assert.deepEqual(opened, [])
  pending.resolve({ rows: [{ ...file, id: 'new' }, app], indexing: true })
  await settle()
  assert.deepEqual(opened, [])
  key('Enter')
  await settle()
  assert.deepEqual(opened, ['new'])
  await advance(1500)
  key('Enter')
  assert.deepEqual(opened, ['new'])
  await advance(5000)
  assert.equal(n, 3)
})

test('input cancels an old poll and detachment stops scanning', async (t) => {
  const pending = Promise.withResolvers()
  const queries = []
  const { panel, input, list, advance } = await setup(t, {
    launcherSearch: async (q) => {
      queries.push(q)
      if (queries.length === 2) return pending.promise
      return { rows: [q ? file : app], indexing: true }
    },
  })
  await advance(1500)
  input.value = 'docs'
  input.oninput()
  await advance(180)
  pending.resolve({ rows: [app], indexing: true })
  await settle()
  assert.match(list.text, /Docs/)
  panel.isConnected = false
  await advance(3000)
  assert.deepEqual(queries, ['', '', 'docs'])
})

test('refresh and independent directory lists query the current input', async (t) => {
  const calls = []
  const roots = (kind) => async (request) => {
    calls.push([kind, request])
    return request === 0 ? [] : [kind]
  }
  const { panel, input } = await setup(t, {
    launcherPrograms: roots('Apps'),
    launcherRoots: roots('Docs'),
    launcherRefresh: async () => {
      calls.push('refresh')
    },
    launcherSearch: async (q) => {
      calls.push(q)
      return { rows: [] }
    },
  })
  input.value = 'notes'
  const click = async (label) => {
    const item = panel.all().find((el) => el.textContent === label)
    assert.ok(item, label)
    await item.onclick()
  }
  await click('刷新应用列表')
  assert.deepEqual(calls.slice(-2), ['refresh', 'notes'])
  await click('添加软件目录')
  await click('添加文件目录')
  for (const item of panel.all().filter((el) => el.textContent === '移除')) await item.onclick()
  for (const kind of ['Apps', 'Docs']) {
    assert.deepEqual(
      calls.filter((entry) => entry[0] === kind).map((entry) => entry[1]),
      [undefined, 'add', 0],
    )
  }
})

test('manual refresh restores the chosen result and ignores stale directory reads', async (t) => {
  let refreshed = false
  const initial = Promise.withResolvers()
  const { panel, key, opened } = await setup(t, {
    launcherPrograms: async (request) => (request === 'add' ? ['NewApps'] : initial.promise),
    launcherRefresh: async () => {
      refreshed = true
    },
    launcherSearch: async () => ({
      rows: refreshed ? [app, { ...file, id: 'updated' }] : [app, file],
    }),
  })
  const click = (label) =>
    panel
      .all()
      .find((el) => el.textContent === label)
      .onclick()
  await click('添加软件目录')
  initial.resolve(['OldApps'])
  await settle()
  assert.match(panel.text, /NewApps/)
  assert.doesNotMatch(panel.text, /OldApps/)
  key('ArrowDown')
  await click('刷新应用列表')
  key('Enter')
  assert.deepEqual(opened, ['updated'])
})

test('a temporarily empty index cannot silently switch the selected target', async (t) => {
  const pages = [[app, file], [], [app]]
  const { key, opened, advance } = await setup(t, {
    launcherSearch: async () => ({ rows: pages.shift(), indexing: !!pages.length }),
  })
  key('ArrowDown')
  await advance(1500)
  await advance(1500)
  key('Enter')
  assert.deepEqual(opened, [])
  key('ArrowDown')
  key('Enter')
  assert.deepEqual(opened, ['a'])
})
