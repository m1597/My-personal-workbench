import { el, field } from './ui-dom.js'
import { resizePlan, montagePlan } from './image-geometry.mjs'

function sizeText(n) {
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB'
  return (n / 1024).toFixed(1) + ' KB'
}
const bytesOf = (src) => {
  const tail = src.length - src.indexOf(',') - 1
  return Math.floor((tail * 3) / 4) - (src.endsWith('==') ? 2 : src.endsWith('=') ? 1 : 0)
}
const dimensions = (img) => [img.naturalWidth, img.naturalHeight]
const formatSize = (size) => size.join(' × ')

function segments(label, options, button, update) {
  const bar = el('div', '', 'kit-segments')
  bar.setAttribute('role', 'group')
  bar.setAttribute('aria-label', label)
  for (const [value, title] of Object.entries(options)) {
    const item = button(title, () => {
      for (const child of bar.children) child.setAttribute('aria-pressed', String(child === item))
      update(value)
    })
    item.setAttribute('aria-pressed', String(!bar.childElementCount))
    bar.append(item)
  }
  return bar
}

async function compare({ panel, button, loadImage, live }, inputs) {
  if (inputs.length !== 2) {
    panel.append(el('p', '选择两张图片后，左右拖动分界线即可查看差异。', 'kit-hint'))
    return
  }
  const a = await loadImage(inputs[0].id)
  if (!live()) return
  const b = await loadImage(inputs[1].id)
  if (!live()) return
  const viewer = el('div', '', 'compare-view')
  const title = el('div', '', 'compare-labels')
  for (const [index, img] of [a, b].entries()) {
    img.alt = inputs[index].name
    img.draggable = false
    const label = el('div')
    const name = el('strong', img.alt)
    name.title = img.alt
    label.append(name, el('small', formatSize(dimensions(img))))
    title.append(label)
  }
  const divider = el('span', '', 'compare-divider')
  let current = 'split'
  const bar = segments(
    '对比方式',
    { split: '滑动对比', blend: '半透明叠加', side: '并排查看' },
    button,
    (mode) => {
      current = mode
      draw()
    },
  )
  const controls = el('div', '', 'compare-controls')
  const slider = el('input')
  slider.type = 'range'
  slider.value = '50'
  slider.min = 0
  slider.max = 100
  const amount = el('span')
  const flip = button('切换图片', () => {
    if (current === 'side') {
      viewer.prepend(viewer.children[1])
      title.prepend(title.lastElementChild)
      return
    }
    slider.value = Number(slider.value) >= 50 ? '0' : '100'
    draw()
  })
  const reset = button('重置', () => {
    slider.value = '50'
    if (viewer.firstElementChild !== a) {
      viewer.prepend(a)
      title.prepend(title.lastElementChild)
    }
    draw()
  })
  function draw() {
    const value = Number(slider.value)
    viewer.dataset.mode = current
    slider.hidden = amount.hidden = current === 'side'
    slider.setAttribute('aria-label', current === 'blend' ? '上层不透明度' : '分界线位置')
    amount.textContent = value + '%'
    const top = viewer.children[1]
    for (const img of [a, b]) {
      img.style.opacity = img === top && current === 'blend' ? String(value / 100) : ''
      img.style.clipPath =
        current !== 'split'
          ? ''
          : img === top
            ? 'inset(0 0 0 ' + value + '%)'
            : 'inset(0 ' + (100 - value) + '% 0 0)'
    }
    divider.hidden = current !== 'split'
    divider.style.left = value + '%'
  }
  function slide(event) {
    const rect = viewer.getBoundingClientRect()
    slider.value = String(Math.round(((event.clientX - rect.left) / rect.width) * 100))
    draw()
  }
  viewer.onpointerdown = (event) => {
    if (current !== 'split' || event.button !== 0) return
    viewer.setPointerCapture(event.pointerId)
    slide(event)
  }
  viewer.onpointermove = (event) => {
    if (viewer.hasPointerCapture(event.pointerId) && current === 'split') slide(event)
  }
  slider.oninput = draw
  viewer.append(a, b, divider)
  controls.append(slider, amount, flip, reset)
  panel.append(bar, title, viewer, controls)
  draw()
}

// Generate small previews one at a time. Never keep a batch of full-resolution images in the DOM.
async function previews(entries, ctx, render) {
  for (const entry of entries) {
    if (!ctx.live()) return
    if (entry.file.type === 'application/docx') continue
    try {
      const image = await ctx.loadImage(entry.file.id)
      if (!ctx.live()) return
      entry.dimensions = dimensions(image)
      entry.size = bytesOf(image.src)
      const [width, height] = resizePlan(...entry.dimensions, 124, 98, 'shrink')
      const canvas = ctx.makeCanvas(width, height)
      canvas.getContext('2d').drawImage(image, 0, 0, width, height)
      entry.visual.replaceChildren(canvas)
      render(false)
    } catch {
      if (!ctx.live()) return
      entry.failed = true
      entry.dimensions = undefined
      entry.meta.textContent = '无法读取图片，请检查格式'
      render(false)
    }
  }
}

function fileRows(inputs, ctx, album, refresh) {
  const order = el('ol', '', 'kit-files')
  const entries = inputs.map((file) => {
    const row = el('li'),
      visual = el('span', '', 'kit-thumbnail'),
      description = el('div', '', 'kit-file-text')
    visual.append(ctx.glyph(file.type === 'application/docx' ? 'clipboard' : 'album'))
    const name = el('strong', file.name)
    name.title = file.name
    const meta = el('small', file.type === 'application/docx' ? 'Word → PDF' : '正在读取尺寸…')
    description.append(name, meta)
    row.append(visual, description)
    order.append(row)
    return { file, visual, meta, row }
  })
  function sync() {
    if (album)
      for (const [i, entry] of entries.entries()) {
        entry.up.disabled = i === 0
        entry.down.disabled = i === entries.length - 1
      }
  }
  if (album)
    for (const entry of entries) {
      for (const [key, delta, label] of [
        ['up', -1, '上移'],
        ['down', 1, '下移'],
      ]) {
        const move = el('button', label)
        move.type = 'button'
        move.setAttribute('aria-label', label + ' ' + entry.file.name)
        move.onclick = () => {
          const from = entries.indexOf(entry)
          const to = from + delta
          if (to < 0 || to >= entries.length) return
          entries.splice(from, 1)
          entries.splice(to, 0, entry)
          order.replaceChildren(...entries.map((e) => e.row))
          sync()
          const next = move.disabled ? (delta === 1 ? entry.up : entry.down) : move
          next.focus({ preventScroll: true })
          entry.row.scrollIntoView({ block: 'nearest' })
          refresh()
        }
        entry[key] = move
        entry.row.append(move)
      }
    }
  sync()
  ctx.panel.append(order)
  return entries
}

function integer(element, min, max) {
  element.min = min
  element.max = max
  element.step = 1
  element.required = true
  return element
}

function convertCanvas(ctx, image, w, h, jpeg) {
  const canvas = ctx.makeCanvas(w, h)
  const target = canvas.getContext('2d')
  if (jpeg) {
    target.fillStyle = 'white'
    target.fillRect(0, 0, w, h)
  }
  target.imageSmoothingQuality = 'high'
  target.drawImage(image, 0, 0, w, h)
  return canvas
}

async function compress(ctx, img, limit) {
  let [width, height] = dimensions(img)
  if (img.src.startsWith('data:image/jpeg;') && bytesOf(img.src) <= limit)
    return { data: img.src, width, height }
  for (;;) {
    if (!ctx.live()) return
    const canvas = convertCanvas(ctx, img, width, height, true)
    try {
      // Take the highest quality that fits at this resolution, at most six probes.
      let best
      let low = 0.24,
        high = 0.96
      for (let i = 0; i < 6; i++) {
        if (!ctx.live()) return
        const q = i === 0 ? high : i === 1 ? low : (low + high) / 2
        // In a hidden tab each idle encoder callback can wait a full second.
        // Bound direct encoding to small frames. Large images stay asynchronous.
        const sample =
          width * height <= 512 * 512
            ? canvas.toDataURL('image/jpeg', q)
            : await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', q))
        if (!sample || sample === 'data:,') throw Error('无法编码 JPEG')
        if ((typeof sample === 'string' ? bytesOf(sample) : sample.size) <= limit) {
          best = sample
          low = q
          if (i === 0) break
        } else {
          high = q
          if (i === 1) break
        }
      }
      if (best) {
        if (typeof best === 'string') return { data: best, width, height }
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result)
          reader.onerror = () => reject(Error('无法读取压缩结果'))
          reader.readAsDataURL(best)
        })
        return { data, width, height }
      }
    } finally {
      canvas.width = canvas.height = 1
    }
    if (width === 1 && height === 1) throw Error('无法达到指定大小')
    width = Math.max(1, Math.floor(width * 0.8))
    height = Math.max(1, Math.floor(height * 0.8))
  }
}

export async function imageTools(ctx, inputs) {
  const { id, panel, out, live, loadImage, button, api, exportTo, picker } = ctx
  if (id === 'compare') return compare(ctx, inputs)
  const album = id === 'album',
    resize = id === 'resize',
    compression = id === 'compress'
  if (!inputs.length || (album && inputs.length < 2)) {
    panel.append(
      el(
        'p',
        album
          ? '选择至少两张图片，可调整顺序并导出长图或 PDF。'
          : id === 'convert'
            ? '图片可转为 PNG 或 JPEG，Word 文档可转为 PDF。'
            : '选择一张或多张图片，导出为副本，保留原文件。',
        'kit-hint',
      ),
    )
    return
  }
  let mode = 'fit',
    keepSmall = true,
    direction = 'vertical',
    format = 'png',
    width,
    height,
    gap,
    limit
  const settings = el('div', '', 'kit-options')
  const status = el('p', '', 'kit-hint')
  status.setAttribute('role', 'status')
  const progress = el('p', '', 'kit-progress')
  progress.setAttribute('role', 'status')
  const queue = el('div', '', 'kit-actions')
  const files = fileRows(inputs, ctx, album, refresh)
  let stopped = false
  const preserve = (size) =>
    compression && keepSmall && limit.validity.valid && size <= limit.valueAsNumber * 1024
  const sizeOf = (entry) =>
    resizePlan(...entry.dimensions, width.valueAsNumber, height.valueAsNumber, mode)
  const layout = () =>
    montagePlan(
      files.map((e) => e.dimensions),
      direction,
      gap.valueAsNumber,
    )
  function refresh(changed = true) {
    if (!live()) return
    if (changed) {
      out.replaceChildren()
      progress.textContent = ''
    }
    let error = ''
    for (const entry of files) {
      if (!entry.dimensions) continue
      const original = formatSize(entry.dimensions)
      try {
        const target = resize
          ? ' → ' + formatSize(sizeOf(entry))
          : id === 'convert'
            ? ' → ' + (format === 'jpg' ? 'JPEG' : 'PNG')
            : ''
        entry.meta.textContent =
          original +
          target +
          ' · ' +
          sizeText(entry.size) +
          (preserve(entry.size) ? ' · 保留原格式' : '')
      } catch (e) {
        entry.meta.textContent = original
        error = e.message
      }
    }
    if (album) {
      const ready = files.every((f) => f.dimensions)
      const busy = panel.getAttribute('aria-busy') === 'true'
      pdfAction.disabled = !ready || busy
      if (!ready) {
        if (files.some((f) => f.failed)) error = '请重新选择可以正常打开的图片'
        else status.textContent = '正在检查每张图片…'
      }
      try {
        if (ready) {
          const { width, height } = layout()
          status.textContent = '拼接尺寸 ' + width + ' × ' + height + ' px · PDF 每张图片单独一页'
        }
      } catch (e) {
        error = e.message
      }
      action.disabled = busy || !ready || !!error
    } else if (resize) {
      status.textContent =
        mode === 'stretch'
          ? '强制使用指定宽高，可能改变画面比例。'
          : mode === 'shrink'
            ? '只缩小超出范围的图片，小图保留原尺寸。'
            : '等比缩放到指定范围内，导出为 PNG 副本。'
    } else if (compression) {
      status.textContent =
        (keepSmall ? '符合大小的原样复制，超出时转为 JPEG。' : '全部导出为 JPEG。') +
        '转为 JPEG 时透明处填白，动图只保留单帧。'
    } else if (format === 'jpg') {
      status.textContent = 'JPEG 不保留透明度，透明区域填白。'
    } else {
      status.textContent = files.some((e) => e.file.type === 'application/docx')
        ? 'Word 转 PDF 需要本机安装 LibreOffice 或 Microsoft Word。'
        : '保留原图，导出为新文件。'
    }
    if (error) status.textContent = error
    status.dataset.invalid = String(!!error)
  }
  if (resize) {
    settings.append(
      segments(
        '缩放方式',
        { fit: '等比适应', shrink: '仅缩小', stretch: '拉伸填满' },
        button,
        (value) => {
          mode = value
          refresh()
        },
      ),
    )
    const row = el('div', '', 'kit-dimensions')
    width = integer(field(row, '输出宽度（像素）', '800', 'number'), 1, 16384)
    height = integer(field(row, '输出高度（像素）', '600', 'number'), 1, 16384)
    settings.append(row)
  } else if (album) {
    settings.append(
      segments('拼接方式', { vertical: '纵向拼接', horizontal: '横向拼接' }, button, (value) => {
        direction = value
        refresh()
      }),
    )
    gap = integer(field(settings, '间距（像素）', '0', 'number'), 0, 200)
  } else if (compression) {
    settings.append(
      segments('压缩方式', { auto: '按需压缩', jpeg: '统一 JPEG' }, button, (value) => {
        keepSmall = value === 'auto'
        refresh()
      }),
    )
    limit = integer(field(settings, '每张最大 KB', '250', 'number'), 1, 65536)
  } else if (files.some((e) => e.file.type.startsWith('image/'))) {
    settings.append(
      segments('图片输出格式', { png: 'PNG', jpg: 'JPEG' }, button, (value) => {
        format = value
        refresh()
      }),
    )
  }
  settings.oninput = refresh
  settings.append(status)
  const stop = button('停止后续处理', () => {
    stopped = true
    stop.hidden = true
  })
  stop.hidden = true
  const enabled = () => live() && !stopped
  async function writeAlbum(batch, pdf) {
    if (pdf) {
      if (files.some((f) => !f.dimensions || f.failed)) throw Error('请确认每一张图片都能正常打开')
      return api.writeAlbumPdf({ batch, ids: files.map((e) => e.file.id) })
    }
    for (const entry of files) {
      if (!enabled()) return
      if (!entry.dimensions) entry.dimensions = dimensions(await loadImage(entry.file.id))
    }
    const plan = layout()
    const canvas = ctx.makeCanvas(plan.width, plan.height)
    try {
      const draw = canvas.getContext('2d')
      for (const [i, entry] of files.entries()) {
        if (!enabled()) return
        const image = await loadImage(entry.file.id)
        if (!enabled()) return
        if (dimensions(image).some((v, j) => v !== entry.dimensions[j]))
          throw Error('图片尺寸已变化，请重新选择')
        draw.drawImage(image, ...plan.points[i])
        progress.textContent = '正在拼接 ' + (i + 1) + ' / ' + files.length
      }
      if (enabled()) return await api.writeImage({ batch, format: 'png', data: canvas.toDataURL() })
    } finally {
      canvas.width = canvas.height = 1
    }
  }
  async function writeOne(batch, entry) {
    const file = entry.file
    if (file.type === 'application/docx') return api.convertDoc({ id: file.id, batch })
    // A successfully decoded preview already supplied the exact byte count.
    // For an unchanged copy the host revalidates and reads the source itself.
    const image = preserve(entry.size) ? null : await loadImage(file.id)
    if (!enabled()) return
    const original = image ? bytesOf(image.src) : entry.size
    if (preserve(original)) {
      const saved = await api.writeImage({ batch, id: file.id, original: true })
      return saved + ' · ' + sizeText(original) + ' · 已达标，原样复制'
    }
    let w = image.naturalWidth,
      h = image.naturalHeight,
      data
    if (compression) {
      const compressed = await compress(
        { ...ctx, live: enabled },
        image,
        limit.valueAsNumber * 1024,
      )
      if (!compressed || !enabled()) return
      ;({ data, width: w, height: h } = compressed)
    } else {
      if (resize) [w, h] = resizePlan(w, h, width.valueAsNumber, height.valueAsNumber, mode)
      const canvas = convertCanvas(ctx, image, w, h, format === 'jpg')
      try {
        data = canvas.toDataURL(format === 'jpg' ? 'image/jpeg' : 'image/png', 0.92)
      } finally {
        canvas.width = canvas.height = 1
      }
    }
    if (!enabled()) return
    const saved = await api.writeImage({
      batch,
      id: file.id,
      format: compression ? 'jpg' : format,
      data,
    })
    return (
      saved +
      ' · ' +
      formatSize([w, h]) +
      ' · ' +
      (compression ? sizeText(original) + ' → ' : '') +
      sizeText(bytesOf(data))
    )
  }
  async function execute(pdf = false) {
    if (panel.getAttribute('aria-busy') === 'true') return
    if (!pdf) {
      if (resize) {
        for (const entry of files)
          resizePlan(
            ...(entry.dimensions ?? [1, 1]),
            width.valueAsNumber,
            height.valueAsNumber,
            mode,
          )
      }
      if (compression && !limit.validity.valid) throw Error('每张最大 KB 须为 1 至 65536 的整数')
      if (album && !gap.validity.valid) throw Error('间距须为 0 至 200 的整数')
    }
    stopped = false
    out.replaceChildren()
    progress.textContent = '选择输出文件夹后开始处理'
    const lock = [
      picker,
      ...settings.querySelectorAll('input,button'),
      ...queue.querySelectorAll('button'),
      ...panel.querySelectorAll('.kit-files button'),
    ].filter((item) => item !== stop && !item.disabled)
    for (const item of lock) item.disabled = true
    panel.setAttribute('aria-busy', 'true')
    let started = false
    try {
      await exportTo(async (batch) => {
        if (!enabled()) return
        started = true
        stop.hidden = files.length === 1 || pdf
        if (album) {
          progress.textContent = '正在导出…'
          const dest = await writeAlbum(batch, pdf)
          if (live()) progress.textContent = dest ? '已导出 ' + dest : '已停止'
          return
        }
        let done = 0,
          failed = 0
        for (const [index, entry] of files.entries()) {
          if (!enabled()) break
          progress.textContent =
            '正在处理 ' + (index + 1) + ' / ' + files.length + ' · ' + entry.file.name
          try {
            const saved = await writeOne(batch, entry)
            if (!saved || !live()) break
            done++
            out.append(el('p', saved))
          } catch (e) {
            if (!live()) return
            failed++
            out.append(el('p', entry.file.name + ' · ' + e.message, 'kit-failure'))
          }
        }
        if (live())
          progress.textContent =
            (stopped ? '已停止，' : '') +
            '已导出 ' +
            done +
            ' / ' +
            files.length +
            ' 个文件' +
            (failed ? '，失败 ' + failed + ' 个' : '')
      })
      if (!started && live()) progress.textContent = '已取消选择'
    } catch (err) {
      progress.textContent = ''
      throw err
    } finally {
      panel.removeAttribute('aria-busy')
      stop.hidden = true
      for (const item of lock) item.disabled = false
    }
  }
  const action = button(
    { resize: '生成尺寸副本', album: '导出长图', compress: '压缩并导出', convert: '开始转换' }[id],
    () => execute(),
  )
  action.className = 'kit-primary'
  queue.append(action)
  const pdfAction = album ? button('导出 PDF', () => execute(true)) : null
  if (pdfAction) queue.append(pdfAction)
  queue.append(stop)
  panel.append(settings, queue, progress, out)
  refresh()
  void previews([...files], ctx, refresh)
}
