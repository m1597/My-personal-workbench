export function colorPixel(x, y, r, width, height) {
  const dx = x - r.left,
    dy = y - r.top
  if (dx < 0 || dy < 0 || dx >= r.width || dy >= r.height) return
  return [
    Math.min(width - 1, Math.floor((dx * width) / r.width)),
    Math.min(height - 1, Math.floor((dy * height) / r.height)),
  ]
}
