import assert from 'node:assert/strict'
import test from 'node:test'
import { assertImageBounds } from '../components/toolkit/image-bounds.mjs'

// Complete 4×2 FFmpeg samples and a 1×1 GIF. Only mutate headers, never decode large images.
const samples = {
  png: 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAACXBIWXMAAAABAAAAAQBPJcTWAAAADklEQVR4nGNkQAIsyBwAAGgABl3cu1gAAAAASUVORK5CYII=',
  jpeg: '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYzLjI4LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAACAEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAIABAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AJ/AB//Z',
  gif: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
  bmp: 'Qk1OAAAAAAAAADYAAAAoAAAABAAAAAIAAAABABgAAAAAABgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  vp8: 'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoEAAIAAgA0JaQAA3AA/vv9UAA=',
  vp8l: 'UklGRhoAAABXRUJQVlA4TA4AAAAvA0AAAAcQEf0PRET/Aw==',
  vp8x: 'UklGRkgAAABXRUJQVlA4WAoAAAAQAAAAAwAAAQAAQUxQSAkAAAAAf39/f39/f38AVlA4IBgAAAAwAQCdASoEAAIAAgA0JaQAA3AA/vv9UAA=',
}
const sample = (kind) => Buffer.from(samples[kind], 'base64')
const mime = (kind) => `image/${kind.startsWith('vp8') ? 'webp' : kind}`

test('完整样本和带偏移的字节视图均可读取，截断的尺寸字段报错', () => {
  for (const [kind, cut] of Object.entries({
    png: 23,
    jpeg: sample('jpeg').indexOf(Buffer.from([255, 192])) + 8,
    gif: 9,
    bmp: 25,
    vp8: 29,
    vp8l: 24,
    vp8x: 29,
  })) {
    const data = sample(kind)
    const view = new Uint8Array(data.length + 3).subarray(3)
    view.set(data)
    assert.doesNotThrow(() => assertImageBounds(view, mime(kind)), kind)
    for (const length of [0, 1, cut])
      assert.throws(() => assertImageBounds(data.subarray(0, length), mime(kind)), /图片/, kind)
  }
})

test('PNG 恰好达到像素或单边上限可用，超限或零宽不可用', () => {
  const data = sample('png')
  function check(w, h, type = 'image/png') {
    data.writeUInt32BE(w, 16)
    data.writeUInt32BE(h, 20)
    assertImageBounds(data, type)
  }
  check(8000, 5000)
  check(1, 32760)
  assert.throws(() => check(8001, 5000), /尺寸过大/)
  assert.throws(() => check(1, 32761), /尺寸过大/)
  assert.throws(() => check(0, 2), /图片/)
  assert.throws(() => check(12000, 12000, 'image/avif'), /尺寸过大/)
  assert.throws(() => check(0xffffffff, 2), /尺寸过大/)
})

test('JPEG 跳过元数据并检查基线及渐进式 SOF，拒绝越界段和零长度段', () => {
  const data = sample('jpeg')
  const frame = data.indexOf(Buffer.from([255, 192]))
  data.writeUInt16BE(32761, frame + 7)
  assert.throws(() => assertImageBounds(data, 'image/jpeg'), /尺寸过大/)
  data[frame + 1] = 194
  data.writeUInt16BE(9000, frame + 5)
  data.writeUInt16BE(5000, frame + 7)
  assert.throws(() => assertImageBounds(data, 'image/jpeg'), /尺寸过大/)
  for (const length of [0, 1, 65535]) {
    data.writeUInt16BE(length, 4)
    assert.throws(() => assertImageBounds(data, 'image/jpeg'), /图片头/)
  }
})

test('两代 GIF 逻辑画布、BMP 核心头和自上而下的位图均检查真实尺寸', () => {
  const gif = sample('gif')
  gif.writeUInt16LE(32761, 6)
  assert.throws(() => assertImageBounds(gif, 'image/gif'), /尺寸过大/)
  gif.write('GIF87a')
  assert.throws(() => assertImageBounds(gif, 'image/gif'), /尺寸过大/)
  const bmp = sample('bmp')
  bmp.writeInt32LE(-50, 22)
  assertImageBounds(bmp, 'image/bmp')
  bmp.writeInt32LE(-32761, 22)
  assert.throws(() => assertImageBounds(bmp, 'image/bmp'), /尺寸过大/)
  bmp.writeUInt32LE(12, 14)
  bmp.writeUInt16LE(7000, 18)
  bmp.writeUInt16LE(7000, 20)
  assert.throws(() => assertImageBounds(bmp, 'image/bmp'), /尺寸过大/)
})

test('WebP 的有损、无损与扩展头均检查像素数，忽略有损缩放标记', () => {
  const lossy = sample('vp8')
  lossy.writeUInt16LE(0xc004, 26)
  assertImageBounds(lossy, 'image/webp')
  lossy.writeUInt16LE(8000, 26)
  lossy.writeUInt16LE(5001, 28)
  assert.throws(() => assertImageBounds(lossy, 'image/webp'), /尺寸过大/)
  const lossless = sample('vp8l')
  lossless.writeUInt32LE(7999 + (5000 << 14), 21)
  assert.throws(() => assertImageBounds(lossless, 'image/webp'), /尺寸过大/)
  const extended = sample('vp8x')
  extended.writeUIntLE(32760, 27, 3)
  assert.throws(() => assertImageBounds(extended, 'image/webp'), /尺寸过大/)
})

test('已知格式的无效标记或越界头不交给解码器', () => {
  for (const [kind, offset] of [
    ['png', 12],
    ['gif', 4],
    ['bmp', 14],
    ['vp8', 23],
    ['vp8l', 20],
    ['vp8x', 16],
  ]) {
    const data = sample(kind)
    data[offset] = 255
    assert.throws(() => assertImageBounds(data, mime(kind)), /图片头/, kind)
  }
})

test('AVIF 的容器头保留给原有解码器处理', () => {
  const ftyp = Buffer.from('00000018667479706176696600000000617669666d696631', 'hex')
  assert.doesNotThrow(() => assertImageBounds(ftyp, 'image/avif'))
})
