import { colorPixel } from './color-pixel.mjs'
import { api, root, picture, el, button, notice } from './view.js'
import { choice } from './ui-dom.js'
import { makeCanvas } from './tools-view.js'
export { pickScreenColor, annotateRegion }

export function arrowStep(event) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
  const step = event.shiftKey ? 10 : 1
  switch (event.key) {
    case 'ArrowLeft':
      return [-step, 0]
    case 'ArrowRight':
      return [step, 0]
    case 'ArrowUp':
      return [0, -step]
    case 'ArrowDown':
      return [0, step]
  }
}

// The Fluent picker, custom actions and error text can resize a visible toolbar.
export function followSelection(bar, rect) {
  function place() {
    if (!bar.offsetWidth) return
    const box = rect.getBoundingClientRect()
    const height = bar.offsetHeight
    const above = box.top - height - 4
    const below = box.bottom + 4
    const top =
      below + height <= innerHeight || (above < 0 && innerHeight - box.bottom >= box.top)
        ? below
        : above
    bar.style.left = Math.max(0, Math.min(box.left, innerWidth - bar.offsetWidth)) + 'px'
    bar.style.top = Math.max(0, Math.min(top, innerHeight - height)) + 'px'
  }
  const observer = new ResizeObserver(place)
  observer.observe(bar)
  observer.observe(root)
  place()
  return () => observer.disconnect()
}
function pickScreenColor(s, rect) {
  root.className = 'screen'
  const img = picture(s.image),
    panel = el('div', '', 'measure-panel color-picker'),
    output = el('output', '移动鼠标取色')
  const swatch = el('span', '', 'swatch')
  const lens = el('div', '', 'color-lens')
  const canvas = el('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  lens.append(canvas)
  lens.hidden = true
  const info = el('div')
  const value = el('div', '', 'row')
  value.append(swatch, output)
  info.append(value, el('div', '方向键微调 · 滚轮缩放'), el('div', '点击或 Enter 复制 · Esc 取消'))
  panel.append(lens, info)
  if (!rect) root.append(img)
  else {
    root.onpointerdown = root.onpointerup = null
    root.onlostpointercapture = root.onpointercancel = null
  }
  root.append(panel)
  let point,
    hex,
    lastX,
    lastY,
    copying = false,
    cells = 11
  function render() {
    lens.hidden = !point
    if (!point) {
      hex = undefined
      swatch.style.background = ''
      output.textContent = '请在选区内取色'
      return
    }
    const [x, y] = point
    const r = (rect || img).getBoundingClientRect()
    panel.classList.toggle(
      'at-top',
      r.top + ((y + 0.5) * r.height) / img.naturalHeight > innerHeight / 2,
    )
    panel.classList.toggle(
      'at-right',
      r.left + ((x + 0.5) * r.width) / img.naturalWidth < innerWidth / 2,
    )
    // Keep the lens in source pixels even when the display uses fractional scaling.
    const half = (cells - 1) / 2
    if (canvas.width !== cells) {
      canvas.width = canvas.height = cells
      const pixel = Math.round(100 / cells)
      lens.style.setProperty('--pixel', pixel + 'px')
      lens.style.width = pixel * cells + 'px'
    }
    ctx.clearRect(0, 0, cells, cells)
    ctx.drawImage(img, half - x, half - y)
    hex =
      '#' +
      Array.from(ctx.getImageData(half, half, 1, 1).data)
        .slice(0, 3)
        .map((v) => v.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase()
    output.textContent = hex
    swatch.style.background = hex
  }
  function sample(e) {
    if (copying || !img.naturalWidth) return
    // A stationary click should confirm a keyboard adjustment, even after zooming.
    if (lastX === e.clientX && lastY === e.clientY) return
    lastX = e.clientX
    lastY = e.clientY
    point = colorPixel(
      e.clientX,
      e.clientY,
      (rect || img).getBoundingClientRect(),
      img.naturalWidth,
      img.naturalHeight,
    )
    render()
  }
  async function copy() {
    if (!hex || copying) return
    copying = true
    try {
      await api.copyMeasuredColor(hex)
    } catch {
      output.textContent = '复制失败，按 Enter 重试'
    } finally {
      copying = false
    }
  }
  root.onpointermove = sample
  root.onclick = (e) => {
    if (e.target !== root) return
    sample(e)
    void copy()
  }
  root.onwheel = (e) => {
    if (!point || copying || !e.deltaY) return
    e.preventDefault()
    cells = Math.max(7, Math.min(15, cells + Math.sign(e.deltaY) * 4))
    render()
  }
  window.addEventListener('keydown', (e) => {
    if (!point || copying || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return
    if (e.key === 'Enter') {
      e.preventDefault()
      if (!e.repeat) void copy()
      return
    }
    const delta = arrowStep(e)
    if (!delta) return
    e.preventDefault()
    point[0] = Math.max(0, Math.min(img.naturalWidth - 1, point[0] + delta[0]))
    point[1] = Math.max(0, Math.min(img.naturalHeight - 1, point[1] + delta[1]))
    render()
  })
}
async function annotateRegion(rect, bar) {
  if (root.classList.contains('annotating')) return
  const img = new Image()
  img.src = await api.selectionImage()
  await img.decode()
  root.classList.add('annotating')
  const canvas = makeCanvas(img.naturalWidth, img.naturalHeight),
    ctx = canvas.getContext('2d'),
    r = rect.getBoundingClientRect()
  canvas.className = 'annotation-canvas'
  Object.assign(canvas.style, {
    left: r.x + 'px',
    top: r.y + 'px',
    width: r.width + 'px',
    height: r.height + 'px',
  })
  bar.style.display = 'none'
  const controls = el('div', '', 'annotation-controls bar row'),
    mode = choice('标注形状', [
      ['pen', '铅笔'],
      ['rect', '矩形'],
    ]),
    ink = el('input')
  ink.type = 'color'
  ink.value = '#ff453a'
  ink.setAttribute('aria-label', '标注颜色')
  ink.title = '自定义标注颜色'
  const palette = el('div', '', 'annotation-palette')
  for (const [name, color] of [
    ['红', '#ff453a'],
    ['黄', '#ffd60a'],
    ['绿', '#32d583'],
    ['蓝', '#53adff'],
  ]) {
    const chip = el('button')
    chip.title = '标注' + name + '色'
    chip.setAttribute('aria-label', chip.title)
    chip.style.setProperty('--ink', color)
    chip.value = color
    chip.onclick = () => {
      ink.value = color
      markColor()
    }
    palette.append(chip)
  }
  function markColor() {
    for (const chip of palette.children)
      chip.setAttribute('aria-pressed', String(ink.value === chip.value))
  }
  ink.oninput = markColor
  markColor()
  const strokes = []
  let stroke
  const undo = el('button', '撤销')
  undo.title = '撤销 (Ctrl+Z)'
  undo.setAttribute('aria-keyshortcuts', 'Control+Z')
  undo.onclick = () => {
    stroke = null
    strokes.pop()
    draw()
  }
  function shortcut(e) {
    if (!e.ctrlKey || e.shiftKey || e.altKey || e.isComposing || e.key.toLowerCase() !== 'z') return
    e.preventDefault()
    if (!controls.inert) undo.click()
  }
  function draw() {
    undo.disabled = !strokes.length
    ctx.drawImage(img, 0, 0)
    for (const s of strokes) {
      const a = s.points[0],
        b = s.points.at(-1)
      ctx.strokeStyle = s.ink
      ctx.lineWidth = Math.max(2, (3 * canvas.width) / r.width)
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      if (s.mode === 'rect') ctx.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1])
      else {
        ctx.beginPath()
        ctx.moveTo(...a)
        for (const p of s.points) ctx.lineTo(...p)
        ctx.lineTo(b[0] + 0.01, b[1] + 0.01)
        ctx.stroke()
      }
    }
  }
  const pos = (e) => [
    ((e.clientX - r.x) * canvas.width) / r.width,
    ((e.clientY - r.y) * canvas.height) / r.height,
  ]
  canvas.onpointerdown = (e) => {
    e.stopPropagation()
    if (e.button !== 0 || !e.isPrimary || controls.inert) return
    canvas.setPointerCapture(e.pointerId)
    stroke = { mode: mode.value, ink: ink.value, points: [pos(e)] }
    strokes.push(stroke)
    draw()
  }
  canvas.onpointermove = (e) => {
    if (stroke) {
      e.stopPropagation()
      stroke.points.push(pos(e))
      draw()
    }
  }
  canvas.onpointerup =
    canvas.onlostpointercapture =
    canvas.onpointercancel =
      (e) => {
        e.stopPropagation()
        stroke = null
      }
  function close() {
    stopPositioning()
    window.removeEventListener('keydown', shortcut)
    bar.prepend(notice)
    root.classList.remove('annotating')
    canvas.remove()
    controls.remove()
    bar.style.display = 'flex'
  }
  async function apply() {
    const data = canvas.toDataURL()
    controls.inert = true
    try {
      await api.applyAnnotation(data)
    } finally {
      controls.inert = false
    }
    rect.style.backgroundImage = 'url(' + data + ')'
    rect.style.backgroundSize = '100% 100%'
    close()
  }
  controls.append(
    notice,
    mode,
    palette,
    ink,
    undo,
    button('应用标注', apply),
    button('复制', async () => {
      await apply()
      await api.copy()
    }),
    button('保存', async () => {
      await apply()
      await api.save()
    }),
    button('贴图置顶', async () => {
      await apply()
      await api.pin()
    }),
    button('取消标注', close),
  )
  for (const ev of ['pointerdown', 'pointerup', 'pointermove'])
    controls.addEventListener(ev, (e) => e.stopPropagation())
  root.append(canvas, controls)
  const stopPositioning = followSelection(controls, rect)
  window.addEventListener('keydown', shortcut)
  draw()
}
