import assert from 'node:assert/strict'
import test from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { readArtwork } from '../examples/component-host/assets-png.mjs'

// No image decode. Supply a PNG envelope with a single metadata payload.
function sample(text) {
  const payload = Buffer.concat([Buffer.from('zTXtparameters\0\0'), deflateSync(text)])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(payload.length - 4)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(payload))
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de', 'hex'),
    length,
    payload,
    crc,
    Buffer.from('0000000049454e44ae426082', 'hex'),
  ])
}

function stream(data, maxRead, onRead = () => {}) {
  return {
    async read(buffer, offset, length, position) {
      onRead()
      const end = position + Math.min(length, maxRead)
      return { bytesRead: data.copy(buffer, offset, position, end) }
    },
  }
}

test('合成 PNG 发生短读时按偏移补足，零进度或用户撤销时立即停止', async () => {
  const data = sample('ocean\nSteps: 10, Seed: 0')
  const rows = await readArtwork(stream(data, 3), data.length)
  assert.deepEqual(rows, [
    { source: 'Stable Diffusion', positive: 'ocean', steps: '10', seed: '0' },
  ])
  await assert.rejects(readArtwork(stream(data, 0), data.length), /INVALID_PNG/)
  let reads = 0
  const file = stream(data, 3, () => reads++)
  await assert.rejects(
    readArtwork(file, data.length, () => reads < 3),
    /INVALID_PNG/,
  )
  assert.equal(reads, 3)
})

test('提示词和采样器都过滤凭据形态，保留普通采样器与数值', async () => {
  const data = sample(
    '密钥：示例值\nNegative prompt: fog\nSteps: 8, Sampler: sk-xxxxxxxxxxxxxxxx, Seed: 3',
  )
  assert.deepEqual(await readArtwork(stream(data, data.length), data.length), [
    { source: 'Stable Diffusion', negative: 'fog', steps: '8', seed: '3' },
  ])
  const ok = sample('snow\nSteps: 8, Sampler: DPM++ 2M Karras')
  const [row] = await readArtwork(stream(ok, ok.length), ok.length)
  assert.equal(row.sampler, 'DPM++ 2M Karras')
})

test('单块超过 256 KiB 即中止，即使尚有总预算', async () => {
  const data = sample('x'.repeat(256 * 1024 + 1))
  await assert.rejects(readArtwork(stream(data, data.length), data.length), /LIMIT/)
})
