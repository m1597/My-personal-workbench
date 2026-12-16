import test from 'node:test'
import assert from 'node:assert/strict'
import { BarcodeFormat, QRCodeWriter, EncodeHintType } from '@zxing/library'
import { decodePixels, createQrSession } from '../components/toolkit/qr-service.mjs'
import { toolDefaults } from '../components/toolkit/bindings.mjs'
function fixture(text, invert = false) {
  const width = 240
  const matrix = new QRCodeWriter().encode(
    text,
    BarcodeFormat.QR_CODE,
    width,
    width,
    new Map([[EncodeHintType.CHARACTER_SET, 'UTF-8']]),
  )
  const pixels = Buffer.alloc(width * width * 4, 255)
  for (let i = 0; i < width * width; i++)
    if (matrix.get(i % width, Math.floor(i / width)) !== invert) pixels.fill(0, i * 4, i * 4 + 3)
  return { width, height: width, pixels }
}
test('real offline QR reader: Unicode, untrusted URL, inverted image, no QR', async () => {
  for (const text of ['你好，FitBay', 'https://example.invalid/?q=<b>']) {
    assert.equal(await decodePixels(fixture(text)), text)
    assert.equal(await decodePixels(fixture(text, true)), text)
  }
  await assert.rejects(
    decodePixels({ width: 120, height: 120, pixels: Buffer.alloc(120 * 120 * 4, 255) }),
    /未识别/,
  )
  await assert.rejects(
    decodePixels({ width: 100000, height: 100000, pixels: Buffer.alloc(0) }),
    /尺寸/,
  )
})
test('dedicated input, manual copy only, previous result invalidated, disabled rejects both paths', async () => {
  let enabled = true,
    reads = 0
  const writes = []
  const qr = createQrSession({
    enabled: () => enabled,
    read: async (source) => {
      reads++
      return fixture(source)
    },
    copy: (text) => writes.push(text),
  })
  await assert.rejects(qr.scan('C:/x.png'), /来源/)
  const first = await qr.scan('file')
  const second = await qr.scan('clipboard')
  assert.equal(first.text, 'file')
  assert.equal(second.text, 'clipboard')
  assert.deepEqual(writes, [])
  await assert.rejects(qr.copy(first.id))
  await assert.rejects(qr.copy('arbitrary text'))
  await qr.copy(second.id)
  assert.deepEqual(writes, ['clipboard'])
  enabled = false
  await assert.rejects(qr.scan('file'), /停用/)
  await assert.rejects(qr.copy(second.id), /停用/)
  assert.equal(reads, 2)
})
test('stop discards pending image before decoding', async () => {
  let release
  const session = createQrSession({
    enabled: () => true,
    read: () =>
      new Promise((resolve) => {
        release = resolve
      }),
  })
  const pending = session.scan('file')
  session.stop()
  release(fixture('ignored'))
  await assert.rejects(pending, { name: 'AbortError' })
})
test('QR has an independent blank binding and preserves rename ID', () => {
  assert.deepEqual(toolDefaults().qr, { enabled: true, key: '' })
  assert.deepEqual(toolDefaults().rename, { enabled: true, key: '' })
})
test('packaged worker decodes without a runtime package import and ships notices', async (t) => {
  const { buildToolkitQr } = await import('./build-toolkit-qr.mjs')
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  const { pathToFileURL } = await import('node:url')
  const dir = await fs.mkdtemp(path.resolve('tmp-qr-stage-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  await buildToolkitQr(dir)
  const worker = await fs.readFile(path.join(dir, 'qr-worker.mjs'), 'utf8')
  assert.doesNotMatch(worker, /from\s*['"]@zxing|QRCodeWriter|https?:\/\/cdn\./)
  const notices = await fs.readFile(path.join(dir, 'QR_NOTICES.txt'), 'utf8')
  assert.match(notices, /@zxing\/library@0.23.0/)
  assert.match(notices, /Apache License/)
  assert.match(notices, /Adrien Gibrat/)
  const staged = await import(pathToFileURL(path.join(dir, 'qr-service.mjs')))
  assert.equal(await staged.decodePixels(fixture('离线识别')), '离线识别')
  console.log('QR worker bytes', Buffer.byteLength(worker))
})
test('reject excessive pixel counts before allocating a bitmap', async () => {
  const { checkImageSize } = await import('../components/toolkit/qr-service.mjs')
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000010000000100', 'hex')
  checkImageSize(png)
  png.writeUInt32BE(300000, 16)
  assert.throws(() => checkImageSize(png), /尺寸/)
  const jpg = Buffer.from('ffd8ffe00004aaaaffc2000b080100010001011100', 'hex')
  checkImageSize(jpg)
  jpg.writeUInt16BE(60000, 13)
  assert.throws(() => checkImageSize(jpg), /尺寸/)
  assert.throws(() => checkImageSize(Buffer.from('not an image')), /PNG/)
})
