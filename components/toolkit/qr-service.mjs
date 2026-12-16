import { Worker } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'

// Reject oversized compressed images before Electron allocates the decoded bitmap.
export function checkImageSize(bytes) {
  function check(width, height) {
    if (!width || !height || width > 8192 || height > 8192 || width * height > 24000000)
      throw Error('图片尺寸过大，请先裁剪至 2400 万像素以内，单边不超过 8192 像素')
  }
  if (bytes.length >= 24 && bytes.toString('hex', 0, 16) === '89504e470d0a1a0a0000000d49484452')
    return check(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
  if (bytes[0] === 255 && bytes[1] === 216) {
    let i = 2
    while (i + 8 < bytes.length && bytes[i] === 255) {
      while (bytes[i] === 255) i++
      if (i + 8 >= bytes.length) break
      const marker = bytes[i++],
        length = bytes.readUInt16BE(i)
      if (length < 2 || i + length > bytes.length || marker === 218) break
      if ([192, 193, 194].includes(marker) && length >= 8)
        return check(bytes.readUInt16BE(i + 5), bytes.readUInt16BE(i + 3))
      i += length
    }
  }
  throw Error('无法读取图片，请使用 PNG 或 JPEG')
}

export async function decodePixels({ pixels, width, height }, signal) {
  signal?.throwIfAborted()
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > 4194304 ||
    pixels?.length !== width * height * 4
  )
    throw Error('图片尺寸无效')
  const worker = new Worker(new URL('./qr-worker.mjs', import.meta.url), {
    workerData: { pixels, width, height },
  })
  let timer, cancel
  try {
    return await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason)
      signal?.addEventListener('abort', cancel, { once: true })
      timer = setTimeout(() => reject(Error('识别超时，请裁剪二维码后再试')), 8000)
      worker.once('message', (text) =>
        typeof text === 'string' && text.length
          ? resolve(text)
          : reject(Error('未识别到二维码，请换用清晰完整的图片')),
      )
      worker.once('error', () => reject(Error('本地二维码解码器加载失败')))
      worker.once('exit', () => reject(Error('二维码识别已结束')))
    })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    await worker.terminate()
  }
}
export function createQrSession({ enabled, read, copy }) {
  let active, result
  function stop() {
    active?.abort()
    active = undefined
    result = undefined
  }
  function check() {
    if (!enabled()) {
      stop()
      throw Error('识别二维码已停用')
    }
  }
  return {
    stop,
    async scan(source) {
      check()
      if (!['file', 'clipboard'].includes(source)) throw Error('无效图片来源')
      if (active) throw Error('正在识别，请稍候')
      const task = new AbortController()
      active = task
      result = undefined
      try {
        const image = await read(source)
        task.signal.throwIfAborted()
        if (!image) return null
        check()
        const text = await decodePixels(image, task.signal)
        task.signal.throwIfAborted()
        check()
        result = { text, id: randomUUID() }
        return result
      } finally {
        if (active === task) active = undefined
      }
    },
    async copy(id) {
      check()
      if (!result || id !== result.id) throw Error('请重新识别二维码')
      await copy(result.text)
    },
  }
}
