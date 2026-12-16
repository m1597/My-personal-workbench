import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import test from 'node:test'
import ts from 'typescript'

export const StyleSheet = { create: (styles) => styles }
export const Pressable = () => {},
  ScrollView = () => {},
  Text = () => {},
  View = () => {},
  TextInput = () => {},
  ActivityIndicator = () => {}
let hot, cold
export const Linking = {
  getInitialURL: () => cold.promise,
  addEventListener: (_, cb) => {
    hot = cb
    return {
      remove: () => {
        hot = null
      },
    }
  },
}
export const expoLanCrypto = { random: (n) => new Uint8Array(n) }
let write
export async function syncMusic(...args) {
  return write(...args)
}
export async function planSync() {
  return { files: [{}], bytes: 2048 }
}
let ui
test.before(async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL?.endsWith('/LanSync.tsx')) {
        if (['react-native', './imports', './lan-crypto'].includes(name))
          return { url: import.meta.url, shortCircuit: true }
        if (name === './lan' || name === './theme') return next(name + '.ts', context)
      }
      return next(name, context)
    },
    load(url, context, next) {
      if (!url.endsWith('/LanSync.tsx')) return next(url, context)
      const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        fileName: 'LanSync.tsx',
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      }).outputText
      return { shortCircuit: true, format: 'module', source }
    },
  })
  try {
    ui = await import('../src/LanSync.tsx')
  } finally {
    hooks.deregister()
  }
})
const link = 'fitbaymusic://pair?v=1&host=192.168.0.2&port=50000#' + 'a'.repeat(64)

test('cold and warm links show only the private IP and wait for explicit consent', async () => {
  for (const warm of [false, true]) {
    cold = Promise.withResolvers()
    const seen = []
    const stop = ui.listenForPairs((target) => seen.push(target))
    if (warm) hot({ url: link })
    cold.resolve(link)
    await tick()
    assert.equal(seen.length, 1)
    assert.equal(seen[0].host, '192.168.0.2')
    assert.ok(!JSON.stringify(seen).includes('a'.repeat(64)))
    assert.equal(ui.parseConnection(link.replace('192.168.0.2', '8.8.8.8')), null)
    stop()
    assert.equal(hot, null)
  }
})

function fixture(pair = async () => 'ready') {
  const states = [],
    saved = []
  const manifest = {
    playlist: { id: 'pc:a', name: '歌单', tracks: [{ key: null }, { key: 'key' }] },
    files: [],
  }
  const client = { pair, manifest: async () => manifest, code: '123456' }
  const session = ui.createSyncSession(
    { lists: () => [{ id: 'pc:a', name: '歌单' }] },
    client,
    (state) => states.push(state),
    (id) => saved.push(id),
  )
  return { session, states, saved, client }
}

test('two-second polling stops at preview, duplicate saves are ignored', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let pairs = 0
  const { session, states, saved } = fixture(async () => (++pairs === 1 ? 'pending' : 'ready'))
  const connecting = session.run()
  await tick()
  await session.run()
  assert.equal(pairs, 1)
  t.mock.timers.tick(1999)
  await tick()
  assert.equal(pairs, 1)
  t.mock.timers.tick(1)
  await connecting
  const preview = states.at(-1).preview
  assert.equal(preview.missing, 1)
  assert.equal(preview.count, 1)
  assert.equal(preview.bytes, 2048)
  assert.equal(preview.replace, true)
  const writes = []
  write = async (_lib, _client, _manifest, offline) => {
    writes.push(offline)
    await tick()
  }
  await Promise.all([session.run(false), session.run(true)])
  assert.deepEqual(writes, [false])
  assert.deepEqual(saved, ['pc:a'])
})

test('failed and canceled downloads refresh partial results and keep the paired client', async () => {
  const { session, saved, states, client } = fixture()
  await session.run()
  write = async () => {
    throw Error(link)
  }
  await session.run(true)
  assert.deepEqual(saved, [undefined])
  assert.ok(!JSON.stringify(states).includes(link))
  await session.run()
  write = async (_, used, __, offline, signal) => {
    assert.equal(used, client)
    assert.equal(offline, true)
    await new Promise((resolve) => signal.addEventListener('abort', resolve))
    throw Error('aborted')
  }
  const pending = session.run(true)
  session.cancel()
  await pending
  assert.deepEqual(saved, [undefined, undefined])
  assert.match(states.at(-1).error, /取消/)
})

test('timeouts abort pending pairing and allow retry without starting another client', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let ready = false
  const { session, states } = fixture(async () => (ready ? 'ready' : 'pending'))
  const waiting = session.run()
  await tick()
  t.mock.timers.tick(120000)
  await waiting
  assert.match(states.at(-1).error, /超时/)
  ready = true
  await session.run()
  assert.ok(states.at(-1).preview)
})
