import { el } from './ui-dom.js'

function markMatch(node, text, start, length) {
  const end = start + length
  const mark = el('mark', text.slice(start, end))
  node.replaceChildren(text.slice(0, start), mark, text.slice(end))
  return mark
}

export async function nativeView(id, panel, api, button, error) {
  if (id === 'preview') {
    let running = false
    const toggle = button('', async () =>
      update(await api.previewControl(running ? 'stop' : 'start')),
    )
    const choose = button('选择文件预览', () => api.previewControl('choose'))
    choose.classList.add('native-choose')
    toggle.classList.add('native-switch')
    function update(value) {
      running = value
      toggle.textContent = running ? '关闭空格预览' : '开启空格预览'
      toggle.setAttribute('aria-pressed', String(value))
    }
    update(await api.previewControl('status'))
    panel.append(
      el('h2', '快速预览'),
      choose,
      el('small', '图片可缩放拖动，文本可搜索前 64 KiB，音视频可播放。', 'native-note'),
      toggle,
      el(
        'small',
        '开启后，在资源管理器文件列表中选中一个本地文件，按空格查看。再按空格或 Esc 关闭。退出工具集后停止监听。',
        'native-note',
      ),
    )
    return
  }
  return historyView(panel, api, button, error)
}

async function historyView(panel, api, button, error) {
  const input = el('input', '', 'clip-search')
  const list = el('div', '', 'clip-items')
  const status = el('small', '', 'clip-status')
  const badge = el('small', '', 'clip-badge')
  const heading = el('div', '', 'clip-bar')
  heading.append(el('h2', '剪贴板历史'), badge)
  const controls = el('div', '', 'clip-controls')
  const actions = el('div', '', 'clip-actions')
  const full = el('pre', '', 'clip-full')
  full.tabIndex = 0
  full.setAttribute('aria-label', '记录全文')
  const confirm = el('div', '', 'clip-confirm')
  const hint = el('small', '↑ ↓ 选择　回车复制　F3 查看全文', 'native-note')
  const note = el(
    'small',
    '仅在内存保留开启后复制的最近 30 条文本，每条最多 64 KiB。停止或退出即清空，未标记的密码也可能被记录。',
    'native-note',
  )
  status.setAttribute('role', 'status')
  list.id = 'clip-results'
  list.setAttribute('role', 'listbox')
  list.setAttribute('aria-label', '历史记录')
  input.type = 'search'
  input.setAttribute('aria-label', '搜索历史文本')
  input.setAttribute('aria-description', '空格分隔多个关键词，双引号匹配连续原文')
  input.placeholder = '空格分词，双引号匹配原句'
  input.setAttribute('role', 'searchbox')
  input.setAttribute('aria-controls', list.id)
  input.autocomplete = 'off'
  input.spellcheck = false
  let running = false,
    rows = [],
    results = [],
    selected,
    expanded = false,
    pending,
    version = 0,
    busy = false
  let followLatest = true
  let needsSelection = false
  const toggle = button('开启记录', () =>
    !running ? load('start') : rows.length ? ask('stop') : load('stop'),
  )
  const clear = button('清空', () => ask('clear'))
  const refresh = button('刷新', () => {
    cancel()
    input.focus({ preventScroll: true })
    return load('list')
  })
  const copy = button('复制', () => load('copy', selected))
  const remove = button('删除', () => load('remove', selected))
  const detail = button('查看全文', () => expand())
  controls.append(toggle, refresh, clear)
  actions.append(copy, detail, remove)
  function cancel() {
    if (pending && confirm.matches(':focus-within')) input.focus({ preventScroll: true })
    pending = undefined
    confirm.hidden = true
    confirm.replaceChildren()
  }
  function ask(action) {
    if (!rows.length || busy) return
    pending = action
    const stop = action === 'stop'
    confirm.hidden = false
    const back = button('取消', () => {
      cancel()
      input.focus()
    })
    confirm.replaceChildren(
      el(
        'span',
        (stop ? '停止记录并清空' : '清空') + '全部 ' + rows.length + ' 条记录？无法撤销。',
      ),
      back,
      button(stop ? '确认停止' : '确认清空', () => {
        if (pending !== action) return
        cancel()
        return load(action)
      }),
    )
    back.focus()
  }
  // Lowercasing İ normally adds a combining dot, offsetting marks in the original text.
  const fold = (text) => text.replaceAll('İ', 'I').toLowerCase()
  function keywords(query) {
    const parts = fold(query).split(/["“”]/)
    const terms = parts.flatMap((part, i) => (i % 2 ? [part] : part.split(/\s+/)))
    return [...new Set(terms.filter(Boolean))]
  }
  function locate(text, terms) {
    if (!terms.length) return []
    const source = fold(text)
    const hits = []
    for (const term of terms) {
      const start = source.indexOf(term)
      if (start < 0) return
      hits.push({ start, end: start + term.length })
    }
    return hits.sort((a, b) => a.start - b.start)
  }
  function showMatches(text, hits) {
    // Mark each distinct term once and combine overlapping terms without duplicating text.
    const fragment = document.createDocumentFragment()
    let offset = 0
    for (const { start, end } of hits) {
      if (start < offset) {
        if (end > offset) fragment.lastChild.append(text.slice(offset, end))
      } else {
        fragment.append(text.slice(offset, start), el('mark', text.slice(start, end)))
      }
      offset = Math.max(offset, end)
    }
    fragment.append(text.slice(offset))
    full.replaceChildren(fragment)
    full.querySelector('mark')?.scrollIntoView({ block: 'nearest' })
  }
  function select(index, scroll = true) {
    if (scroll) {
      followLatest = false
      if (needsSelection) status.textContent = results.length + ' 条记录'
      needsSelection = false
    }
    const row = results[index]
    selected = row?.id
    for (const [i, option] of Array.from(list.children).entries())
      option.setAttribute('aria-selected', String(i === index))
    if (row) {
      const active = list.children[index]
      input.setAttribute('aria-activedescendant', active.id)
      if (scroll) active.scrollIntoView({ block: 'nearest' })
      else if (!followLatest) {
        const bounds = list.getBoundingClientRect()
        const item = active.getBoundingClientRect()
        if (item.top < bounds.top) list.scrollTop += item.top - bounds.top
        else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom
      }
    } else {
      input.removeAttribute('aria-activedescendant')
      expanded = false
    }
    actions.hidden = !row
    full.hidden = !expanded
    detail.textContent = expanded ? '收起全文' : '查看全文'
    detail.setAttribute('aria-expanded', String(expanded))
    const content = expanded ? row.text : ''
    if (full.textContent !== content) {
      full.scrollTop = 0
      if (expanded && row.hits.length) showMatches(content, row.hits)
      else full.textContent = content
    }
  }
  function expand() {
    if (!selected) return
    followLatest = false
    expanded = !expanded
    select(
      results.findIndex((row) => row.id === selected),
      false,
    )
    input.focus({ preventScroll: true })
    if (expanded) full.scrollIntoView({ block: 'nearest' })
  }
  function draw(reset = false) {
    const terms = keywords(input.value.trim())
    results = []
    for (const row of rows) {
      const hits = locate(row.text, terms)
      if (hits) results.push({ ...row, hits })
    }
    status.textContent = !running
      ? '尚未开启'
      : !rows.length
        ? '等待复制新文本'
        : !results.length
          ? '没有匹配的记录'
          : terms.length
            ? results.length + ' 条匹配'
            : rows.length + ' 条记录'
    list.replaceChildren()
    list.hidden = hint.hidden = !results.length
    for (const [index, row] of results.entries()) {
      const item = el('div', '', 'clip-item')
      item.id = list.id + '-' + index
      item.setAttribute('role', 'option')
      const start = Math.max(0, (row.hits[0]?.start ?? 0) - 4)
      const snippet = row.text
        .slice(start, start + 160)
        .replace(/\s+/g, ' ')
        .trim()
      item.append(
        el('span', (start ? '…' : '') + snippet + (row.text.length > start + 160 ? '…' : '')),
        el('small', row.text.length + ' 字符'),
      )
      item.onclick = () => {
        cancel()
        select(index)
        input.focus({ preventScroll: true })
      }
      item.ondblclick = () => void load('copy', row.id).catch(error)
      list.append(item)
    }
    if (reset) followLatest = !terms.length
    const index = reset || followLatest ? -1 : results.findIndex((row) => row.id === selected)
    if (index < 0) expanded = false
    if (reset || followLatest || !rows.length) needsSelection = false
    else if (selected && index < 0) needsSelection = true
    if (needsSelection && results.length) status.textContent = '原记录已移除，请重新选择'
    select(index < 0 && results.length && !needsSelection ? 0 : index, false)
    if (reset || followLatest) list.scrollTop = 0
  }
  async function load(action, id) {
    if (busy && action !== 'list') return
    const seq = ++version
    const update = action !== 'list'
    if (update) busy = true
    try {
      const state = await api.historyControl({ action, id })
      if (!panel.isConnected || seq !== version) return
      const focus = state.running && !running
      if (
        update ||
        state.running !== running ||
        state.rows.length !== rows.length ||
        state.rows.some((row, i) => row.id !== rows[i]?.id)
      )
        cancel()
      running = state.running
      rows = state.rows
      if (!running || action === 'clear') {
        input.value = ''
        followLatest = true
      }
      input.hidden = refresh.hidden = clear.hidden = !running
      clear.disabled = !rows.length
      status.hidden = !running
      toggle.textContent = running ? '停止并清空' : '开启记录'
      toggle.setAttribute('aria-pressed', String(running))
      badge.textContent = running ? '记录中' : '已停止'
      badge.classList.toggle('clip-on', running)
      draw()
      if (action === 'copy') status.textContent = '已复制到剪贴板'
      if (focus || ['clear', 'remove', 'copy'].includes(action))
        input.focus({ preventScroll: true })
    } finally {
      if (update) busy = false
    }
  }
  input.oninput = () => {
    cancel()
    draw(true)
  }
  panel.addEventListener('keydown', (event) => {
    if (event.isComposing) {
      // Let the IME dismiss its own candidates without closing the toolkit.
      if (event.key === 'Escape') event.stopPropagation()
      return
    }
    if (!running || event.altKey || event.metaKey) return
    const key = event.key
    if (event.ctrlKey) {
      if (key.toLowerCase() !== 'f') return
      cancel()
      input.focus()
      input.select()
    } else if (key === 'Escape') {
      if (pending) cancel()
      else if (expanded) expand()
      else if (input.value) {
        input.value = ''
        draw(true)
      } else return
      input.focus()
    } else if (event.target === input && !pending && results.length) {
      const index = results.findIndex((row) => row.id === selected)
      if (key === 'ArrowDown' || key === 'ArrowUp')
        select(Math.max(0, Math.min(results.length - 1, index + (key === 'ArrowDown' ? 1 : -1))))
      else if (key === 'F3' && !event.repeat) expand()
      else if (key === 'Enter' && !event.repeat && selected)
        void load('copy', selected).catch(error)
      else return
    } else return
    event.preventDefault()
    event.stopPropagation()
  })
  panel.addEventListener('history-change', () => {
    cancel()
    void load('list').catch(error)
  })
  // Settings hide the tool surface and suppress history notifications.
  const surface = panel.closest('.tools-surface')
  if (surface) {
    const visibility = new MutationObserver(() => {
      if (!panel.isConnected || panel.parentElement !== surface) visibility.disconnect()
      else if (surface.hidden) cancel()
      else void load('list').catch(error)
    })
    visibility.observe(surface, { attributes: true, attributeFilter: ['hidden'], childList: true })
  }
  for (const element of [confirm, input, refresh, clear, actions, full, hint]) element.hidden = true
  panel.append(heading, controls, confirm, input, status, list, actions, full, hint, note)
  await load('list')
}

function imageViewer(body, bar, data, button) {
  const img = el('img')
  img.alt = data.name
  img.draggable = false
  body.classList.add('preview-image')
  const readout = el('output')
  let fit = true,
    zoom = 1,
    x = 0,
    y = 0,
    drag
  function paint() {
    if (!img.naturalWidth || !body.clientWidth || !body.clientHeight) return
    const w = body.clientWidth,
      h = body.clientHeight
    if (fit) zoom = Math.min(1, w / img.naturalWidth, h / img.naturalHeight)
    const width = img.naturalWidth * zoom,
      height = img.naturalHeight * zoom
    x = width <= w ? (w - width) / 2 : Math.max(w - width, Math.min(0, x))
    y = height <= h ? (h - height) / 2 : Math.max(h - height, Math.min(0, y))
    Object.assign(img.style, {
      width: width + 'px',
      height: height + 'px',
      transform: 'translate(' + x + 'px,' + y + 'px)',
    })
    readout.textContent = Math.round(zoom * 100) + '%'
    body.classList.toggle('preview-pan', width > w || height > h)
    adapt.setAttribute('aria-pressed', String(fit))
  }
  function scale(value, cx = body.clientWidth / 2, cy = body.clientHeight / 2) {
    if (!img.naturalWidth) return
    fit = value === 0
    const next = Math.min(
      8,
      Math.max(
        Math.min(0.05, body.clientWidth / img.naturalWidth, body.clientHeight / img.naturalHeight),
        value,
      ),
    )
    x = cx - ((cx - x) * next) / zoom
    y = cy - ((cy - y) * next) / zoom
    zoom = next
    paint()
  }
  const adapt = button('适应', () => scale(0))
  const smaller = button('−', () => scale(zoom / 1.25)),
    larger = button('+', () => scale(zoom * 1.25))
  smaller.setAttribute('aria-label', '缩小')
  larger.setAttribute('aria-label', '放大')
  bar.append(
    adapt,
    button('100%', () => scale(1)),
    smaller,
    readout,
    larger,
  )
  body.onwheel = (e) => {
    e.preventDefault()
    if (!e.deltaY) return
    const bounds = body.getBoundingClientRect()
    scale(zoom * (e.deltaY > 0 ? 0.8 : 1.25), e.clientX - bounds.left, e.clientY - bounds.top)
  }
  body.ondblclick = () => scale(fit ? 1 : 0)
  body.onpointerdown = (e) => {
    if (e.button !== 0 || !body.classList.contains('preview-pan')) return
    body.setPointerCapture(e.pointerId)
    drag = { x: e.clientX - x, y: e.clientY - y }
  }
  body.onpointermove = (e) => {
    if (!drag || !body.hasPointerCapture(e.pointerId)) return
    x = e.clientX - drag.x
    y = e.clientY - drag.y
    paint()
  }
  body.onlostpointercapture = () => {
    drag = undefined
  }
  const observer = new ResizeObserver(paint)
  observer.observe(body)
  window.addEventListener('pagehide', () => observer.disconnect(), { once: true })
  img.onload = paint
  img.onerror = () => {
    observer.disconnect()
    bar.replaceChildren()
    body.replaceChildren(el('p', '无法读取图片，请检查文件格式。'))
  }
  body.append(img)
  img.src = data.url
  return (event) => {
    if (event.ctrlKey) return false
    if (event.key === '0') scale(0)
    else if (event.key === '1') scale(1)
    else if (['+', '='].includes(event.key)) scale(zoom * 1.25)
    else if (event.key === '-') scale(zoom / 1.25)
    else return false
    return true
  }
}

function textViewer(body, bar, data, button) {
  const pre = el('pre', data.text)
  body.tabIndex = 0
  body.append(pre)
  const find = el('input')
  find.type = 'search'
  find.placeholder = '查找文本'
  find.setAttribute('aria-label', '查找文本')
  find.maxLength = 256
  const count = el('output')
  const previous = button('↑', () => step(-1)),
    next = button('↓', () => step(1))
  previous.setAttribute('aria-label', '上一个匹配')
  next.setAttribute('aria-label', '下一个匹配')
  const all = button('全选', () => {
    body.focus({ preventScroll: true })
    window.getSelection().selectAllChildren(pre)
  })
  bar.append(find, count, previous, next, all)
  let matches = [],
    index = 0
  function show() {
    count.textContent = matches.length
      ? index + 1 + ' / ' + matches.length
      : find.value
        ? '0 / 0'
        : ''
    previous.disabled = next.disabled = !matches.length
    if (!matches.length) {
      pre.textContent = data.text
      return
    }
    markMatch(pre, data.text, matches[index], find.value.length).scrollIntoView({ block: 'center' })
  }
  function step(n) {
    if (!matches.length) return
    index = (index + n + matches.length) % matches.length
    show()
  }
  find.oninput = () => {
    matches = []
    index = 0
    if (find.value) {
      const pattern = new RegExp(find.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
      for (const match of data.text.matchAll(pattern)) matches.push(match.index)
    }
    show()
  }
  find.onkeydown = (e) => {
    if (e.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      step(e.shiftKey ? -1 : 1)
    }
    if (e.key === 'Escape' && find.value) {
      e.preventDefault()
      e.stopPropagation()
      find.value = ''
      find.oninput()
      body.focus()
    }
  }
  show()
  return (event) => {
    if (event.ctrlKey && event.key.toLowerCase() === 'f') {
      find.focus()
      find.select()
    } else if (event.key === 'F3') step(event.shiftKey ? -1 : 1)
    else if (event.ctrlKey && event.key.toLowerCase() === 'a' && event.target !== find) all.click()
    else return false
    return true
  }
}

export function previewView(root, data, close, button) {
  root.className = 'preview-window'
  const head = el('div', '', 'preview-header')
  const title = el('h2', data.name)
  title.title = data.name
  head.append(title, button('关闭', close))
  const body = el('div', '', 'preview-content')
  const bar = el('div', '', 'preview-bar')
  const footer = el('div', '', 'preview-footer')
  root.append(head, body, footer)
  let keys
  let help
  if (data.kind === 'image') {
    keys = imageViewer(body, bar, data, button)
    help = '滚轮缩放 · 拖动查看'
  } else if (data.kind === 'text') {
    keys = textViewer(body, bar, data, button)
    help = (data.truncated ? '仅显示前 64 KiB · ' : '') + 'Ctrl+F 查找'
  } else {
    const media = el(data.kind)
    media.controls = true
    media.preload = 'metadata'
    media.tabIndex = 0
    // Chromium handles Space on keyup, including its built-in controls.
    media.onkeydown = (e) => {
      if (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.isComposing) return
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key) || !Number.isFinite(media.duration)) return
      e.preventDefault()
      media.currentTime = Math.max(
        0,
        Math.min(media.duration, media.currentTime + (e.key === 'ArrowRight' ? 5 : -5)),
      )
    }
    media.onerror = () => body.replaceChildren(el('p', '无法预览，请检查文件格式或编码。'))
    media.src = data.url
    body.append(media)
    help = '点选播放器后，空格播放或暂停，← → 快退或快进'
  }
  footer.append(bar, el('small', help + ' · Esc 关闭'))
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || e.metaKey || e.altKey) return
    if (keys?.(e)) {
      e.preventDefault()
      return
    }
    if (
      e.code === 'Space' &&
      !e.ctrlKey &&
      !e.shiftKey &&
      !e.target.closest?.('button,input,video,audio')
    ) {
      e.preventDefault()
      if (!e.repeat) void close()
    }
  })
}
