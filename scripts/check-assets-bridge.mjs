import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { attachAssetBridge } from '../examples/component-host/assets-bridge.mjs'

function fixture(overrides = {}) {
  const handlers = new Map()
  const entry = 'file:///test/assets/index.html'
  const contents = {
    mainFrame: { url: entry },
    ipc: {
      handle: (key, fn) => handlers.set(key, fn),
      on: (key, fn) => handlers.set(key, fn),
    },
  }
  const event = { sender: contents, senderFrame: contents.mainFrame }
  const calls = []
  const root = path.resolve('test-only-folder')
  const image = path.join(root, 'img.webp')
  const library = {
    addFolder: async (file) => {
      calls.push(['add', file])
      return 6
    },
    list: (params) => {
      calls.push(['list', params])
      return { items: [], folders: [], total: 0 }
    },
    refresh: async (id) => calls.push(['refresh', id]),
    removeFolder: (id) => calls.push(['removeFolder', id]),
    update: (id, patch) => calls.push(['update', id, patch]),
    resolveFile: async (id) => {
      calls.push(['resolve', id])
      return id === 2 ? path.join(root, 'audio.mp3') : image
    },
    close: () => calls.push(['close']),
    ...overrides.library,
  }
  const close = attachAssetBridge({
    contents,
    entry,
    library,
    pickFolder: async () => root,
    thumbnail: async () => 'data:image/png;base64,AA==',
    reveal: (file) => calls.push(['reveal', file]),
    drag: (file) => calls.push(['drag', file]),
    ...overrides.host,
  })
  const send = (e, method, ...args) => handlers.get('assets:' + method)(e, ...args)
  return {
    event,
    root,
    image,
    calls,
    close,
    send,
    call: (method, ...args) => send(event, method, ...args),
  }
}

test('only the active main frame of the assets page can request actions', async () => {
  const { send, event, calls } = fixture()
  for (const bad of [
    { ...event, sender: {} },
    { ...event, senderFrame: { ...event.senderFrame } },
    { ...event, senderFrame: null },
  ]) {
    await assert.rejects(send(bad, 'list', {}), /DENIED/)
    await assert.rejects(send(bad, 'removeFolder', 1), /DENIED/)
    send(bad, 'drag', 1)
  }
  event.senderFrame.url = 'file:///test/other/index.html'
  await assert.rejects(send(event, 'pickFolder'), /DENIED/)
  send(event, 'drag', 1)
  await tick()
  assert.deepEqual(calls, [])
})

test('reject arbitrary paths, extra fields, invalid IDs and unbounded input', async () => {
  const { call, calls } = fixture()
  for (const args of [
    ['pickFolder', 'C:/'],
    ['refresh', 0],
    ['refresh', 1, 2],
    ['removeFolder', '../folder'],
    ['removeFolder', 0],
    ['removeFolder', -1],
    ['removeFolder', 1.5],
    ['removeFolder', Number.MAX_SAFE_INTEGER + 1],
    ['removeFolder', 2, 3],
    ['reveal', 'C:/a'],
    ['thumbnail', 1.5],
    ['update', 1, { path: 'C:/' }],
    ['update', 1, { tags: Array(33).fill('tag') }],
    ['update', 1, { tags: ['1'.repeat(65)] }],
    ['update', 1, { tags: [{}] }],
    ['update', 1, { rating: 6 }],
    ['update', 1, { favorite: 1 }],
    ['update', 1, {}],
    ['list', { kind: 'document' }],
    ['list', { limit: 121 }],
    ['list', { offset: -1 }],
    ['list', { query: 'A'.repeat(257) }],
    ['list', { folderId: '1' }],
    ['list', { path: 'D:/' }],
    ['list', null],
  ])
    assert.equal((await call(...args)).ok, false, JSON.stringify(args))
  call('drag', 'C:/a')
  await tick()
  assert.deepEqual(calls, [])
})

test('revocation is index-only and waits for the user to finish a scan and retry', async () => {
  const gate = Promise.withResolvers()
  const { call, calls } = fixture({ library: { refresh: () => gate.promise } })
  const pending = call('refresh', 6)
  assert.equal((await call('removeFolder', 6)).ok, false)
  assert.deepEqual(calls, [])
  gate.resolve()
  await pending
  assert.deepEqual(await call('removeFolder', 6), { ok: true, value: undefined })
  assert.deepEqual(calls, [['removeFolder', 6]])
})

test('revocation cancels unresolved shell actions and queued or delayed thumbnails', async () => {
  const pathGate = Promise.withResolvers()
  const imageGate = Promise.withResolvers()
  const { call, calls, image } = fixture({
    library: { resolveFile: (id) => (id === 1 ? pathGate.promise : path.resolve('test-only.jpg')) },
    host: { thumbnail: () => imageGate.promise },
  })
  const pending = call('reveal', 1)
  call('drag', 1)
  const previews = Array.from({ length: 6 }, (_, i) => call('thumbnail', i + 2))
  await tick()
  assert.equal((await call('removeFolder', 6)).ok, true)
  pathGate.resolve(image)
  imageGate.resolve('data:image/png;base64,AA==')
  assert.equal((await pending).ok, false)
  for (const result of await Promise.all(previews)) assert.equal(result.value, '')
  assert.deepEqual(calls, [['removeFolder', 6]])
  assert.equal((await call('reveal', 7)).ok, true)
})

test('picker and file actions only receive trusted paths and resolved IDs', async () => {
  const { call, root, image, calls } = fixture()
  assert.deepEqual(await call('pickFolder'), { ok: true, value: 6 })
  const params = {
    kind: 'image',
    query: '标签',
    favorite: true,
    folderId: 1,
    limit: 120,
    offset: 0,
  }
  assert.equal((await call('list', params)).value.total, 0)
  const patch = { favorite: true, rating: 5, tags: ['海边'] }
  assert.equal((await call('update', 1, patch)).ok, true)
  assert.equal((await call('refresh', 6)).ok, true)
  assert.equal((await call('thumbnail', 2)).value, '')
  assert.equal((await call('reveal', 1)).ok, true)
  call('drag', 1)
  await tick()
  assert.deepEqual(calls, [
    ['add', root],
    ['list', params],
    ['update', 1, patch],
    ['refresh', 6],
    ['resolve', 2],
    ['resolve', 1],
    ['reveal', image],
    ['resolve', 1],
    ['drag', image],
  ])
  const canceled = fixture({ host: { pickFolder: async () => null } })
  assert.deepEqual(await canceled.call('pickFolder'), { ok: true, value: null })
  assert.deepEqual(canceled.calls, [])
})

test('thumbnail workers are bounded and failed reads do not disclose paths', async () => {
  let active = 0,
    peak = 0
  const { call } = fixture({
    host: {
      thumbnail: async () => {
        active++
        peak = Math.max(active, peak)
        await tick()
        active--
        return 'data:image/png;base64,AA=='
      },
    },
  })
  const results = await Promise.all(Array.from({ length: 60 }, (_, i) => call('thumbnail', i + 3)))
  assert.ok(peak > 0 && peak <= 3)
  assert.ok(results.every((r) => r.value.startsWith('data:image/png')))
  const broken = fixture({
    library: {
      resolveFile: async () => {
        throw Error('D:/private/user')
      },
    },
  })
  assert.equal((await broken.call('thumbnail', 1)).value, '')
  const result = await broken.call('reveal', 1)
  assert.equal(result.ok, false)
  assert.doesNotMatch(result.error, /private/)
})

test('a delayed native thumbnail cannot block reopening or publish into a closed window', async () => {
  const gate = Promise.withResolvers()
  const { call, close } = fixture({ host: { thumbnail: () => gate.promise } })
  const pending = call('thumbnail', 1)
  await tick()
  const ready = await Promise.race([close().then(() => true), tick().then(() => false)])
  gate.resolve('data:image/png;base64,AA==')
  assert.equal(ready, true)
  assert.equal((await pending).value, '')
})

test('closing while busy immediately closes the library and cancels late shell work', async () => {
  const gate = Promise.withResolvers()
  const { call, calls, close } = fixture({ library: { resolveFile: () => gate.promise } })
  const pending = call('reveal', 1)
  call('drag', 1)
  await tick()
  const finished = close()
  await assert.rejects(call('list'), /DENIED/)
  assert.deepEqual(calls, [['close']])
  gate.resolve(path.resolve('test-only.jpg'))
  await pending
  await finished
  await close()
  assert.deepEqual(calls, [['close']])
})

test('close interrupts a scan before reopening the library and refuses delayed requests', async () => {
  const scan = Promise.withResolvers()
  const order = []
  const first = fixture({
    library: {
      refresh: async () => {
        order.push('scan')
        await scan.promise
        order.push('canceled')
        throw Error('closed')
      },
      close: () => {
        order.push('close')
        scan.resolve()
      },
    },
  })
  const pending = first.call('refresh', 1)
  await first.close()
  const second = fixture({
    library: {
      list: () => {
        order.push('reopen')
        return { total: 0 }
      },
    },
  })
  await assert.rejects(first.call('list'), /DENIED/)
  assert.equal((await pending).ok, false)
  assert.equal((await second.call('list')).value.total, 0)
  assert.deepEqual(order, ['scan', 'close', 'canceled', 'reopen'])
})

test('artwork accepts only ids, refuses concurrent reads and drops results after revocation', async () => {
  const gate = Promise.withResolvers()
  const { call, event, send, calls } = fixture({
    library: {
      artwork: async (key) => {
        calls.push(key)
        return gate.promise
      },
    },
  })
  assert.equal((await call('artwork', '../img.png')).ok, false)
  assert.equal((await call('artwork', 1, 'extra')).ok, false)
  await assert.rejects(send({ ...event, senderFrame: null }, 'artwork', 1), /DENIED/)
  const pending = call('artwork', 7)
  await tick()
  assert.equal((await call('artwork', 8)).ok, false)
  assert.equal((await call('removeFolder', 6)).ok, true)
  gate.resolve([{ positive: 'private' }])
  assert.equal((await pending).ok, false)
  assert.deepEqual(calls, [7, ['removeFolder', 6]])
})

test('同一素材并发请求只生成一次缩略图，完成后重新读取，不跨授权复用', async () => {
  let renders = 0
  const gate = Promise.withResolvers()
  const { call } = fixture({
    host: {
      thumbnail: async () => {
        const n = ++renders
        if (n === 1) await gate.promise
        return `preview-${n}`
      },
    },
  })
  const group = Array.from({ length: 12 }, () => call('thumbnail', 4))
  await tick()
  gate.resolve()
  const results = await Promise.all(group)
  assert.equal(renders, 1)
  assert.ok(results.every((r) => r.value === 'preview-1'))
  assert.equal((await call('thumbnail', 4)).value, 'preview-2')
})

test('原图在生成期间被改写、替换或目录离线时丢弃缩略图', async (t) => {
  const { mkdir, mkdtemp, rename, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { openLibrary } = await import('../components/assets/library.mjs')
  const dir = await mkdtemp(path.join(tmpdir(), 'fitbay-preview-'))
  const folder = path.join(dir, 'images')
  const library = openLibrary(':memory:')
  t.after(async () => {
    library.close()
    await rm(dir, { recursive: true, force: true })
  })
  await mkdir(folder)
  const image = path.join(folder, 'test.png')
  await writeFile(image, 'original')
  const folderId = await library.addFolder(folder)
  const original = library.list().items[0].id
  let change
  const { call } = fixture({
    library,
    host: {
      thumbnail: async () => {
        await change()
        return 'stale'
      },
    },
  })
  change = () => writeFile(image, 'updated in place')
  assert.equal((await call('thumbnail', original)).value, '')
  change = async () => {
    await rename(image, path.join(dir, 'previous'))
    await writeFile(image, 'replacement')
  }
  assert.equal((await call('thumbnail', original)).value, '')
  await library.refresh(folderId)
  const fresh = library.list().items.find((item) => !item.missing).id
  change = () => rename(folder, path.join(dir, 'offline'))
  assert.equal((await call('thumbnail', fresh)).value, '')
})

test('旧授权未完成的缩略图不能阻塞或覆盖新授权的同号请求', async () => {
  const old = Promise.withResolvers()
  let renders = 0
  const { call } = fixture({
    host: { thumbnail: async () => (++renders === 1 ? old.promise : 'new') },
  })
  const first = call('thumbnail', 1)
  await tick()
  await call('removeFolder', 6)
  const next = call('thumbnail', 1)
  old.resolve('old')
  assert.equal((await first).value, '')
  assert.equal((await next).value, 'new')
})

test('同图合并也保留最多 3 个工作项及 120 个等候请求的上限', async () => {
  const gate = Promise.withResolvers()
  const { call } = fixture({ host: { thumbnail: () => gate.promise } })
  const group = Array.from({ length: 124 }, () => call('thumbnail', 1))
  await tick()
  gate.resolve('preview')
  const results = await Promise.all(group)
  assert.equal(results.filter((result) => result.value === 'preview').length, 123)
})

test('排序白名单只向素材库转交四种合法排序和原筛选条件', async () => {
  const { call, calls } = fixture()
  for (const sort of ['name', 'modified', 'rating', 'size']) {
    const options = {
      sort,
      kind: 'image',
      folderId: 6,
      query: 'a',
      favorite: true,
      offset: 1,
      limit: 2,
    }
    assert.equal((await call('list', options)).ok, true)
    assert.deepEqual(calls.pop(), ['list', options])
  }
  for (const sort of [
    undefined,
    null,
    1,
    false,
    {},
    ['size'],
    '',
    'Name',
    'mtime',
    'constructor',
    '__proto__',
    'name DESC',
  ]) {
    assert.equal((await call('list', { sort })).ok, false)
  }
  assert.deepEqual(calls, [])
})
