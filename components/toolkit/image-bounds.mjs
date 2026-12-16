// Check dimensions before sending bytes to Chromium. Never decode pixels here.
function invalid() {
  throw Error('无法读取图片头，请检查文件格式或重新选择图片')
}

function check(width, height) {
  if (width <= 0 || height <= 0) invalid()
  if (width > 32760 || height > 32760 || width * height > 40000000)
    throw Error('图片尺寸过大，请缩小至 4000 万像素以内，单边不超过 32760 像素')
}

function jpeg(data) {
  // Skip APP/EXIF segments by their declared size, including any embedded thumbnails.
  let offset = 2
  while (data[offset] === 0xff) {
    while (data[offset] === 0xff) offset++
    const marker = data[offset++]
    if (marker === 0xd9 || marker === 0xda || offset + 2 > data.length) invalid()
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue
    const size = data.readUInt16BE(offset)
    if (size < 2 || offset + size > data.length) invalid()
    // SOF markers exclude Huffman tables, JPG extensions and arithmetic coding tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (size < 11 || size !== 8 + 3 * data[offset + 7]) invalid()
      return check(data.readUInt16BE(offset + 5), data.readUInt16BE(offset + 3))
    }
    offset += size
  }
  invalid()
}

function bmp(data) {
  if (data.length < 26) invalid()
  const size = data.readUInt32LE(14)
  if (size === 12) return check(data.readUInt16LE(18), data.readUInt16LE(20))
  if (size < 16 || size + 14 > data.length) invalid()
  // A negative height denotes a Windows top-down bitmap.
  check(data.readInt32LE(18), Math.abs(data.readInt32LE(22)))
}

function webp(data) {
  if (data.length < 20 || data.toString('latin1', 8, 12) !== 'WEBP') invalid()
  const end = data.readUInt32LE(4) + 8
  const size = data.readUInt32LE(16)
  if (end > data.length || 20 + size + (size & 1) > end) invalid()
  switch (data.toString('latin1', 12, 16)) {
    case 'VP8 ':
      if (size < 10 || data[20] & 1 || data.readUIntBE(23, 3) !== 0x9d012a) invalid()
      return check(data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff)
    case 'VP8L': {
      if (size < 5 || data[20] !== 0x2f || data[24] & 0xe0) invalid()
      const bits = data.readUInt32LE(21)
      return check((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
    }
    case 'VP8X':
      if (size !== 10) invalid()
      return check(data.readUIntLE(24, 3) + 1, data.readUIntLE(27, 3) + 1)
    default:
      invalid()
  }
}

export function assertImageBounds(bytes, mime) {
  if (!(bytes instanceof Uint8Array)) invalid()
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // The picker infers MIME from the file name. Check signatures first even for renamed images.
  if (data[0] === 0xff && data[1] === 0xd8) return jpeg(data)
  if (data.toString('hex', 0, 8) === '89504e470d0a1a0a') {
    if (data.length < 33 || data.toString('hex', 8, 16) !== '0000000d49484452') invalid()
    return check(data.readUInt32BE(16), data.readUInt32BE(20))
  }
  const header = data.toString('latin1', 0, 6)
  if (header === 'GIF87a' || header === 'GIF89a') {
    if (data.length < 13) invalid()
    return check(data.readUInt16LE(6), data.readUInt16LE(8))
  }
  if (header.startsWith('BM')) return bmp(data)
  if (header.startsWith('RIFF')) return webp(data)
  // AVIF can assemble a grid from multiple items. A single ispe box cannot bound its canvas.
  if (mime === 'image/avif' && data.toString('latin1', 4, 8) === 'ftyp') return
  invalid()
}
