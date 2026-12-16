const valid = (n) => Number.isInteger(n) && n > 0

export function resizePlan(width, height, maxWidth, maxHeight, mode = 'fit') {
  if (![width, height, maxWidth, maxHeight].every(valid) || maxWidth > 16384 || maxHeight > 16384)
    throw Error('宽高须为 1 至 16384 的整数')
  if (!['fit', 'shrink', 'stretch'].includes(mode)) throw Error('请选择缩放方式')
  const scale = Math.min(maxWidth / width, maxHeight / height, mode === 'shrink' ? 1 : Infinity)
  const size =
    mode === 'stretch'
      ? [maxWidth, maxHeight]
      : [width, height].map((n) => Math.max(1, Math.round(n * scale)))
  if (size[0] * size[1] > 32000000) throw Error('单张图片最多 3200 万像素，请减小宽高')
  return size
}

export function montagePlan(sizes, direction, gap) {
  if (!Number.isInteger(gap) || gap < 0 || gap > 200) throw Error('间距须为 0 至 200 的整数')
  if (!['horizontal', 'vertical'].includes(direction)) throw Error('请选择拼接方向')
  if (sizes.length < 2 || sizes.some((size) => size.length !== 2 || !size.every(valid)))
    throw Error('请至少选择两张可读取的图片')
  const axis = direction === 'vertical' ? 1 : 0
  const length = sizes.reduce((sum, size) => sum + size[axis], gap * (sizes.length - 1))
  const breadth = Math.max(...sizes.map((size) => size[1 - axis]))
  if (length > 32760 || breadth > 32760 || length * breadth > 40000000)
    throw Error('长图尺寸过大，请减少图片或改用 PDF')
  let offset = 0
  const points = sizes.map((size) => {
    const inset = Math.floor((breadth - size[1 - axis]) / 2)
    const point = axis ? [inset, offset] : [offset, inset]
    offset += size[axis] + gap
    return point
  })
  return { width: axis ? breadth : length, height: axis ? length : breadth, points }
}
