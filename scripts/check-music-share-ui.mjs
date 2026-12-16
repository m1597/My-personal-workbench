import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { createRequire, stripTypeScriptTypes } from 'node:module'
import { setImmediate as tick } from 'node:timers/promises'

const require = createRequire(import.meta.url)

const read = (name) => readFileSync(new URL('../components/music/' + name, import.meta.url), 'utf8')
assert.match(read('component.tsx'), /<LanShare\b/, 'Music toolbar needs the mobile sync entry')

// Exercise the actual session logic without loading Electron, React or a network bridge.
const source = read('LanShare.tsx')
assert.match(source, /if \(!open\) return[\s\S]*?\.lanAddresses\(\)/)
assert.match(source, /!p.system && p.id !== 'system-recommendations'/)
assert.match(source, /share.status === 'waiting' && share.link && <Pairing/)
assert.match(source, /disabled=\{!selected \|\| !address\}/)
const logic = source.slice(source.indexOf('type Share'), source.indexOf('function Pairing('))
const zxing = pathToFileURL(require.resolve('@zxing/library')).href
const moduleText = stripTypeScriptTypes(logic).replace('@zxing/library', zxing)
const { createShareSession, pairingMatrix } = await import(
  'data:text/javascript,' + encodeURIComponent(moduleText)
)
const address = '192.168.1.2'
const link = 'fitbaymusic://pair?v=1&host=' + address + '&port=49152#' + 'a'.repeat(64)
const closed = { status: 'closed', count: 0, size: 0, expiresAt: 0 }
const waiting = { ...closed, status: 'waiting', link, expiresAt: Date.now() + 60000 }
const pending = { ...waiting, status: 'pending', code: '001234' }
let state = closed
let view
let changed
const calls = []
const api = {
  lanState: async () => state,
  onLanChanged: (fn) => {
    changed = fn
    return () => {
      changed = undefined
    }
  },
  lanStart: async (...args) => {
    calls.push(args)
    state = waiting
    return state
  },
  lanApprove: async (code) => {
    calls.push(code)
    state = { ...waiting, status: 'ready' }
    return state
  },
  lanDeny: async () => {
    state = { ...closed, status: 'denied' }
    return state
  },
  lanStop: async () => {
    calls.push('stop')
    state = closed
    return state
  },
}
const session = createShareSession(api, (next) => {
  view = next
})
await tick()
assert.equal(calls.length, 0)
await session.start(address, 'mix')
assert.deepEqual(calls, [[address, 'mix']])
assert.equal(view.share.status, 'waiting')
state = pending
changed()
await tick()
await session.approve('999999')
assert.equal(calls.length, 1)
await session.approve('001234')
assert.equal(calls.at(-1), '001234')
assert.equal(view.share.status, 'ready')
await session.stop()
await session.start(address, null)
assert.deepEqual(calls.at(-1), [address, null])
state = pending
changed()
await tick()
await session.deny()
assert.equal(view.share.status, 'denied')
state = { ...waiting, expiresAt: Date.now() - 1 }
changed()
await tick()
assert.equal(view.expired, true)
assert.equal(view.share.link, undefined)
const deferred = Promise.withResolvers()
api.lanStart = () => deferred.promise
const starting = session.start(address, null)
assert.equal(view.busy, 'starting')
await session.stop()
deferred.resolve(waiting)
await starting
assert.equal(view.share.status, 'closed')
session.dispose()
assert.equal(changed, undefined)
state = { ...closed, status: 'denied' }
const closing = createShareSession(api, () => {})
await tick()
const previous = calls.length
closing.dispose()
assert.equal(calls.length, previous + 1, 'closing during denial must stop the server')
state = closed
const delayed = Promise.withResolvers()
api.lanStart = () => delayed.promise
const dismiss = createShareSession(api, (next) => {
  view = next
})
await tick()
const loading = dismiss.start(address, 'mix')
const count = calls.length
dismiss.dispose()
assert.equal(calls.length, count + 1)
const lastView = view
delayed.resolve(waiting)
await loading
assert.equal(view, lastView, 'late startup must not publish after closing')
state = waiting
const disconnected = createShareSession(api, (next) => {
  view = next
})
await tick()
api.lanState = async () => {
  throw new Error('offline')
}
changed()
await tick()
assert.ok(view.error && !view.share.link, 'unverified state must hide the pairing link')
disconnected.dispose()
const matrix = await pairingMatrix(link)
assert.ok(matrix.getWidth() > 30 && matrix.getWidth() === matrix.getHeight())
assert.equal(matrix.get(0, 0), false)
assert.equal(matrix.get(4, 4), true)
const {
  BinaryBitmap,
  HybridBinarizer,
  QRCodeReader,
  RGBLuminanceSource,
} = require('@zxing/library')
const width = matrix.getWidth() * 4
const pixels = new Uint8ClampedArray(width * width)
for (let y = 0; y < width; y++) {
  for (let x = 0; x < width; x++) pixels[y * width + x] = matrix.get(x >> 2, y >> 2) ? 0 : 255
}
const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels, width, width)))
assert.ok(new QRCodeReader().decode(bitmap).getText() === link, 'pairing QR must round-trip')
await assert.rejects(pairingMatrix('https://example.invalid'))
assert.doesNotMatch(source, /console\.|clipboard|localStorage|sessionStorage|fetch\(/)
console.log('PASS Music LAN UI session, cancellation and offline pairing QR')
