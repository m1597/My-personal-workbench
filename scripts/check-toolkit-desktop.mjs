import test from 'node:test'
import assert from 'node:assert/strict'
import { createBindings, toolDefaults } from '../components/toolkit/bindings.mjs'
function fixture(saved = {}) {
  let cfg = { ...toolDefaults(), ...saved },
    fail = false
  const held = new Map(),
    stopped = []
  const bindings = createBindings({
    read: () => cfg,
    persist(next) {
      if (fail) throw Error('disk')
      cfg = next
    },
    keys: {
      register(key, fn) {
        if (key === 'Alt+X' || held.has(key)) return false
        held.set(key, fn)
        return true
      },
      unregister: (key) => held.delete(key),
    },
    stop: (id) => stopped.push(id),
    run: () => {},
  })
  return {
    bindings,
    held,
    stopped,
    read: () => cfg,
    breakDisk() {
      fail = true
    },
  }
}
test('desktop tools independently release and restore custom keys including Alt+Space', () => {
  const { bindings, held, stopped } = fixture()
  for (const id of ['topmost', 'highlight', 'color', 'owners', 'launcher']) {
    const save = (enabled) => bindings.set({ id, enabled, key: 'Alt+Space' })
    save(true)
    assert(held.has('Alt+Space'))
    save(false)
    assert.equal(stopped.at(-1), id)
    assert.equal(held.size, 0)
    save(true)
    assert(held.has('Alt+Space'))
    bindings.set({ id, enabled: true, key: '' })
    assert.equal(held.size, 0)
  }
})
test('fresh profile, clear, disable and restart', () => {
  const { bindings: b, held, stopped, read } = fixture()
  assert.equal(held.size, 0)
  for (const value of Object.values(toolDefaults())) assert.equal(value.key, '')
  const save = (key, enabled = true, field = 'key') => b.set({ id: 'capture', enabled, key, field })
  save('Alt+Q')
  save('', false, 'enabled')
  assert.equal(held.size, 0)
  assert.deepEqual(stopped, ['capture'])
  assert.equal(read().capture.key, 'Alt+Q')
  save('', true, 'enabled')
  assert(held.has('Alt+Q'))
  save('')
  assert.equal(held.size, 0)
  assert.equal(read().capture.enabled, true)
  assert.equal(fixture(read()).held.size, 0)
})
test('upgrade preserves disabled and unknown fields, collision and failed writes retain old registration', () => {
  const {
    bindings: b,
    held,
    breakDisk,
    read,
  } = fixture({
    selection: { enabled: false, key: 'Alt+Y' },
    color: { key: 'Control+Alt+C', enabled: true },
    secret: 'private',
  })
  assert.equal(held.size, 1)
  assert.equal(b.snapshot().secret, undefined)
  const save = (key, id = 'color') => b.set({ id, key, enabled: true, field: 'key' })
  assert.throws(() => save('Alt+X'), /占用/)
  assert.throws(() => save('Alt+Ctrl+C', 'capture'), /占用/)
  assert.throws(() => save('A'))
  assert.throws(() => save('Ctrl++'))
  assert.throws(() => save('Alt+Z', '__proto__'))
  breakDisk()
  assert.throws(() => save('Alt+Z'), /disk/)
  assert.deepEqual([...held.keys()], ['Control+Alt+C'])
  assert.equal(read().secret, 'private')
})
test('topmost restores only owned windows, skips recycled handles', async () => {
  const { createPins } = await import('../components/toolkit/window-pin.mjs')
  const windows = new Map([
    [1, { pid: 11, top: false }],
    [2, { pid: 12, top: true }],
  ])
  const pins = createPins(
    (id) => windows.get(id),
    (id, top) => {
      windows.get(id).top = top
      return true
    },
  )
  pins.toggle(1)
  assert(windows.get(1).top)
  pins.toggle(1)
  assert(!windows.get(1).top)
  assert.throws(() => pins.toggle(2), /已置顶/)
  pins.toggle(1)
  pins.stop()
  assert(!windows.get(1).top)
  pins.toggle(1)
  windows.get(1).pid = 13
  pins.stop()
  assert(windows.get(1).top)
})
test('click highlighter only flashes rising edges and releases timers and surface', async () => {
  const { createHighlight } = await import('../components/toolkit/highlight.mjs')
  let mask = 0,
    tick,
    closed = 0
  const flashes = []
  const h = createHighlight(
    () => mask,
    () => ({ flash: (n) => flashes.push(n), close: () => closed++ }),
    (fn) => {
      tick = fn
      return () => {
        tick = null
      }
    },
  )
  assert.equal(tick, undefined)
  assert.equal(h.toggle(), true)
  mask = 1
  tick()
  tick()
  mask = 3
  tick()
  mask = 0
  tick()
  assert.deepEqual(flashes, [1, 2])
  assert.equal(h.toggle(), false)
  h.stop()
  assert.equal(tick, null)
  assert.equal(closed, 1)
})
test('pixel mapping honors mixed DPI and excludes the outer boundary', async () => {
  const { colorPixel } = await import('../components/toolkit/color-pixel.mjs')
  const rect = { left: 10, top: 20, width: 100, height: 100 }
  assert.deepEqual(colorPixel(109.9, 21, rect, 150, 150), [149, 1])
  assert.equal(colorPixel(110, 20, rect, 150, 150), undefined)
  assert.equal(colorPixel(9, 25, rect, 150, 150), undefined)
})
test('bounded folder query skips links and always closes the RM session', async (t) => {
  const { mkdtemp, writeFile, mkdir, rm } = await import('node:fs/promises')
  const { queryOwners } = await import('../components/toolkit/owners.mjs')
  const dir = await mkdtemp('tmp-owners-')
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(dir + '/folder')
  await writeFile(dir + '/folder/a.txt', '')
  let ended = 0
  const session = {
    start: () => 42,
    list: (id, files) => {
      assert.equal(id, 42)
      assert.equal(files.length, 1)
      assert.match(files[0], /a.txt$/)
      return [{ pid: 12, name: 'test' }]
    },
    end: () => ended++,
  }
  const result = await queryOwners(dir, session)
  assert.equal(result.rows[0].pid, 12)
  session.list = () => {
    throw Error('busy')
  }
  await assert.rejects(queryOwners(dir, session), /busy/)
  assert.equal(ended, 2)
  await assert.rejects(queryOwners(dir, session, AbortSignal.abort()), { name: 'AbortError' })
})
test('launcher searches only named roots, revokes stale results and never executes user files', async (t) => {
  const { createLauncher } = await import('../components/toolkit/launcher.mjs')
  const fs = await import('node:fs/promises'),
    path = await import('node:path')
  const root = await fs.mkdtemp(path.resolve('tmp-launch-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const apps = path.join(root, 'apps'),
    dir = path.join(root, 'docs')
  await fs.mkdir(apps)
  await fs.mkdir(dir)
  await fs.writeFile(path.join(apps, 'Notes.lnk'), '')
  await fs.writeFile(path.join(dir, 'notes.exe'), '')
  await fs.writeFile(path.join(dir, 'other.txt'), 'notes')
  let roots = [],
    opened = [],
    revealed = []
  const launcher = createLauncher({
    apps: [apps],
    roots: () => roots,
    resolveApp: () => process.execPath,
    launch: (p) => opened.push(p),
    reveal: (p) => revealed.push(p),
  })
  const first = await launcher.search('notes')
  assert.equal(first.rows.length, 1)
  await launcher.open(first.rows[0].id)
  assert.deepEqual(opened, [process.execPath])
  roots = [dir]
  const { rows } = await launcher.search('NOTES')
  assert.equal(rows.length, 2)
  assert.equal(rows[1].type, 'file')
  await launcher.open(rows[1].id)
  assert.equal(opened.length, 1)
  assert.equal(revealed.length, 1)
  roots = []
  await assert.rejects(launcher.open(rows[1].id))
  await assert.rejects(launcher.open('C:/bad.exe'))
  launcher.stop()
  await assert.rejects(launcher.open(rows[0].id))
})
test('disabled image translation blocks screen, image results and OCR results before service/OCR; text selections still work', async () => {
  const { dispatchAsk } = await import('../components/toolkit/assistant-policy.mjs')
  const cfg = toolDefaults()
  cfg.translate.enabled = false
  let calls = 0
  const send = () => {
    calls++
  }
  for (const s of [
    { kind: 'screen' },
    { kind: 'result', image: {} },
    { kind: 'result', tool: 'capture', text: 'OCR' },
  ]) {
    await assert.rejects(dispatchAsk(cfg, s, { mode: 'translate' }, send), /启用截图翻译/)
  }
  assert.equal(calls, 0)
  await dispatchAsk(
    cfg,
    { kind: 'result', tool: 'selection', text: 'words' },
    { mode: 'translate' },
    send,
  )
  assert.equal(calls, 1)
  cfg.selection.enabled = false
  await assert.rejects(
    dispatchAsk(
      cfg,
      { kind: 'result', tool: 'selection', text: 'words' },
      { mode: 'translate' },
      send,
    ),
    /启用划词/,
  )
  assert.equal(calls, 1)
})
test('fallback region translation follows screenshot switch even for selection errors', async () => {
  const { translationAllowed } = await import('../components/toolkit/assistant-policy.mjs')
  const cfg = toolDefaults()
  cfg.translate.enabled = false
  assert.equal(
    translationAllowed(cfg, { kind: 'message', tool: 'selection', fallback: true }),
    false,
  )
})
test('released binding can be reassigned, conflicting reactivation preserves both records', () => {
  const { bindings, read, held } = fixture({ capture: { enabled: false, key: 'Alt+Q' } })
  const change = (id, key, enabled, field) => bindings.set({ id, key, enabled, field })
  change('color', 'Alt+Q', true, 'key')
  assert.throws(() => change('capture', '', true, 'enabled'), /占用/)
  assert.deepEqual(read().capture, { enabled: false, key: 'Alt+Q' })
  assert.equal(read().color.key, 'Alt+Q')
  change('color', '', true, 'key')
  change('capture', '', true, 'enabled')
  assert(held.has('Alt+Q'))
})
