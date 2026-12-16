import { parentPort, workerData } from 'node:worker_threads'
import { BinaryBitmap, HybridBinarizer, QRCodeReader, RGBLuminanceSource } from '@zxing/library'

const { pixels, width, height } = workerData
// Electron on Windows supplies premultiplied BGRA. Composite transparent pixels over white.
const gray = new Uint8ClampedArray(width * height)
for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
  gray[i] = 255 - pixels[p + 3] + (pixels[p] + 2 * pixels[p + 1] + pixels[p + 2]) / 4
}
const source = new RGBLuminanceSource(gray, width, height)
function read() {
  for (const image of [source, source.invert()]) {
    try {
      return new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(image))).getText()
    } catch {
      // A light-on-dark code needs inverted luminance.
    }
  }
}
parentPort.postMessage(read())
