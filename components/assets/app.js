const api = window.fitbayAssets
const $ = (selector) => document.querySelector(selector)
const paths = {
  sort: 'M4 5h9M4 10h7M4 15h5M17 4v16m-4-4 4 4 4-4',
  rows: 'M3 5h2v2H3zM9 6h12M3 11h2v2H3zM9 12h12M3 17h2v2H3zM9 18h12',
  down: 'm6 9 6 6 6-6',
  check: 'm4 12 5 5L20 6',
  library: 'M3 5h5v14H3zM11 5h3v14h-3zM17 6l3-1 3 13-3 1z',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  plus: 'M5 12h14M12 5v14',
  close: 'M6 6l12 12M18 6 6 18',
  prev: 'm15 6-6 6 6 6',
  next: 'm9 6 6 6-6 6',
  heart: 'M12 21 4 13C-2 7 6 0 12 6c6-6 14 1 8 7z',
  tag: 'M3 3h9l10 10-9 9L3 12zM8 7a1 1 0 1 0 .1 0',
  folder: 'M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2zM2 10h20',
  refresh: 'M20 10a8 8 0 1 0-1 7M20 4v6h-6',
  unlink: 'M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2zM8 14h8',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  image: 'M3 4h18v16H3zM3 16l6-6 5 5 3-3 4 4M16 8a1 1 0 1 1-.1 0',
  video: 'M3 5h18v14H3zM10 9l5 3-5 3z',
  audio:
    'M9 17V5l11-2v12M9 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0M20 15a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0',
  model: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10',
  star: 'm12 2 3 6.5 7 1-5 5 1.2 7-6.2-3.4-6.2 3.4 1.2-7-5-5 7-1z',
}
function element(tag, className, text) {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', paths[name])
  svg.append(path)
  return svg
}
for (const node of document.querySelectorAll('[data-icon]'))
  node.replaceWith(icon(node.dataset.icon))
function button(label, action, glyph, compact = false) {
  const node = element('button', '', compact ? '' : label)
  node.type = 'button'
  node.onclick = action
  if (glyph) node.prepend(icon(glyph))
  if (compact) {
    node.title = label
    node.setAttribute('aria-label', label)
  }
  return node
}
const pressed = (node, value) => node.setAttribute('aria-pressed', String(value))
const grid = $('.grid')
const detail = $('aside')
const search = $('input[type=search]')
const limit = 60
const filters = {}
let sort = 'name'
const orders = { name: '文件名', modified: '修改时间', rating: '评分', size: '文件大小' }
let folders = []
let items = []
let selected
let offset = 0
let revision = 0
let timer
let busy = false

function notice(message = '') {
  $('#notice').hidden = !message
  $('#notice span').textContent = message
}
$('#notice button').onclick = () => notice()
function progress(text) {
  $('#progress').textContent = text
}
function syncControls() {
  $('#offline button').disabled = busy
  $('#unlink').disabled = busy
  $('#add').disabled = busy
  $('#refresh').disabled = busy || !folders.length
  $('#empty button').disabled = busy
  const editor = detail.querySelector('fieldset')
  if (editor) editor.disabled = busy
}
async function perform(message, task) {
  if (busy) return
  busy = true
  notice()
  progress(message)
  syncControls()
  try {
    await task()
  } catch (error) {
    notice(error?.message || '操作失败，请重试')
  } finally {
    busy = false
    progress('')
    syncControls()
  }
}

// Cards and the inspector share at most four in-flight reads. Keep only the current page.
const previews = new Map()
const pending = new Map()
let active = 0
const observer = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting) pending.set(target, Number(target.dataset.id))
    else pending.delete(target)
  }
  pump()
})
function pump() {
  for (const [target, id] of pending) {
    if (active >= 4) break
    pending.delete(target)
    observer.unobserve(target)
    if (!target.isConnected) continue
    const key = target.dataset.version
    if (!previews.has(key)) {
      active++
      previews.set(
        key,
        Promise.resolve()
          .then(() => api.thumbnail(id))
          .catch(() => '')
          .finally(() => {
            active--
            pump()
          }),
      )
    }
    const job = previews.get(key)
    job.then((src) => {
      if (previews.get(key) !== job || !target.isConnected || !src?.startsWith('data:image/'))
        return
      const img = new Image()
      img.alt = ''
      img.draggable = false
      img.onload = () => {
        if (target.isConnected && previews.get(key) === job) target.replaceChildren(img)
      }
      img.src = src
    })
  }
}
function status(item) {
  if (folders.find((f) => f.id === item.folderId)?.offline) return '离线'
  return item.missing ? '文件缺失' : ''
}
function previewKey(item) {
  return [item.folderId, item.id, item.mtime, item.size, item.relative].join(':')
}
function discardPreviews() {
  observer.disconnect()
  pending.clear()
  previews.clear()
}
function preview(item) {
  const box = element('div', 'preview')
  box.append(
    icon(item.kind),
    element('small', '', item.name.split('.').pop().slice(0, 8).toUpperCase()),
  )
  if (item.kind === 'image' && !status(item)) {
    box.dataset.id = item.id
    box.dataset.version = previewKey(item)
    observer.observe(box)
  }
  return box
}
function select(id) {
  selected = id
  for (const node of grid.children) {
    const current = Number(node.dataset.id) === id
    pressed(node, current)
    node.tabIndex = current || (!id && node === grid.firstElementChild) ? 0 : -1
  }
  showDetails(items.find((item) => item.id === id))
}
function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB'
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MB'
  return (bytes / 1073741824).toFixed(1) + ' GB'
}
function directory(item) {
  const folder = folders.find((f) => f.id === item.folderId)
  const parts = item.relative.split(/[\\/]/)
  parts.pop()
  return [folder?.name, ...parts.map((s) => s.trim())].filter(Boolean).join(' / ')
}
function card(item) {
  const node = button('', () => {
    select(item.id)
    node.scrollIntoView({ block: 'nearest' })
  })
  node.className = 'asset'
  node.dataset.id = item.id
  node.title =
    directory(item) + ' / ' + item.name + (item.tags.length ? '\n' + item.tags.join(' · ') : '')
  node.draggable = !status(item)
  node.ondragstart = (event) => {
    event.preventDefault()
    if (!node.draggable) return
    try {
      api.drag(item.id)
    } catch {
      notice('拖出失败，请刷新文件夹后重试')
    }
  }
  const name = element('span', 'filename', item.name)
  if (item.favorite) name.append(icon('heart'))
  const info = element('span', 'info')
  info.append(
    name,
    element(
      'small',
      'subline',
      [status(item), item.tags.join(' · ') || directory(item)].filter(Boolean).join(' · '),
    ),
  )
  node.append(
    preview(item),
    info,
    element('small', 'bytes', formatSize(item.size)),
    element('small', 'date', new Date(item.mtime).toLocaleDateString('zh-CN')),
  )
  if (status(item)) node.append(element('small', 'badge', status(item)))
  if (item.rating) {
    const rating = element('small', 'score', item.rating)
    rating.prepend(icon('star'))
    node.append(rating)
  }
  return node
}

function artworkPanel(item) {
  const panel = element('section', 'artwork')
  const result = element('div', 'artwork-result')
  result.setAttribute('aria-live', 'polite')
  const toggle = button('查看绘画参数', async () => {
    if (toggle.getAttribute('aria-expanded') === 'true') {
      result.replaceChildren()
      toggle.textContent = '查看绘画参数'
      toggle.setAttribute('aria-expanded', 'false')
      return
    }
    toggle.disabled = true
    toggle.textContent = '正在读取…'
    try {
      const { rows, limited } = await api.artwork(item.id)
      if (!panel.isConnected || detail.hidden) return
      result.replaceChildren()
      if (limited || !rows.length) {
        result.append(element('p', '', limited ? '参数过大，已停止读取' : '未发现可显示的绘画参数'))
      } else {
        for (const [index, row] of rows.entries()) {
          const title = rows.length > 1 ? row.source + ' · ' + (index + 1) : row.source
          result.append(element('h3', '', title))
          for (const [key, label] of [
            ['positive', '提示词'],
            ['negative', '负面提示词'],
          ]) {
            if (!row[key]) continue
            const text = element('textarea', '')
            text.readOnly = true
            text.value = row[key]
            text.setAttribute('aria-label', label)
            const copy = button('复制' + label, () => {
              if (!panel.isConnected || detail.hidden) return
              text.select()
              // Use the current selection under a real click. No clipboard privilege in preload.
              try {
                if (document.execCommand('copy')) {
                  feedback.textContent = '已复制' + label
                  return
                }
              } catch {
                // Keep the visible selection for manual copying.
              }
              feedback.textContent = '请按 Ctrl+C 复制已选内容'
            })
            const feedback = element('p', '')
            result.append(element('p', '', label), text, copy, feedback)
          }
          for (const [key, label] of Object.entries({
            seed: '种子',
            steps: '步数',
            cfg: '引导强度',
            sampler: '采样器',
            size: '尺寸',
          })) {
            if (row[key]) result.append(element('p', 'artwork-value', label + '　' + row[key]))
          }
        }
      }
      toggle.textContent = '收起绘画参数'
      toggle.setAttribute('aria-expanded', 'true')
    } catch {
      result.replaceChildren(element('p', '', '读取失败，请检查文件或刷新文件夹后重试'))
      toggle.textContent = '查看绘画参数'
    } finally {
      toggle.disabled = false
    }
  })
  toggle.setAttribute('aria-expanded', 'false')
  panel.append(toggle, result)
  return panel
}

function showDetails(item) {
  const old = detail.querySelector('.preview')
  if (old) {
    observer.unobserve(old)
    pending.delete(old)
  }
  detail.replaceChildren()
  detail.hidden = !item
  if (!item) return
  const save = async (patch, adding = false) => {
    const top = detail.scrollTop
    const draft = input.value
    let saved = false
    await perform('正在保存…', async () => {
      await api.update(item.id, patch)
      saved = true
      await load(true, true)
    })
    if (selected !== item.id || detail.hidden) return
    const next = detail.querySelector('.tag-input input')
    if (!next) return
    if (!next.value && (!adding || !saved)) next.value = draft
    detail.scrollTop = top
    if (
      adding &&
      (document.activeElement === document.body || detail.contains(document.activeElement))
    ) {
      next.focus({ preventScroll: true })
      next.scrollIntoView({ block: 'nearest' })
    }
  }
  const head = element('div', 'detail-head')
  const close = () => {
    select()
    grid.querySelector('[data-id="' + item.id + '"]')?.focus()
  }
  head.append(element('h2', '', '素材详情'), button('关闭详情', close, 'close', true))
  const title = element('div', 'detail-title')
  const favorite = button(
    item.favorite ? '取消收藏' : '收藏',
    () => save({ favorite: !item.favorite }),
    'heart',
    true,
  )
  pressed(favorite, item.favorite)
  const heading = element('h3', '', item.name)
  heading.title = item.name
  title.append(heading, favorite)
  const folder = folders.find((f) => f.id === item.folderId)
  const location = element('p', 'location', directory(item))
  location.title = folder?.path || ''
  const size = formatSize(item.size)
  const meta = element('p', '', size + ' · ' + new Date(item.mtime).toLocaleDateString('zh-CN'))
  const stars = element('div', 'stars')
  for (let i = 1; i <= 5; i++) {
    const star = button(i + ' 星', () => save({ rating: i }), 'star', true)
    pressed(star, i <= item.rating)
    stars.append(star)
  }
  const reset = button('清除评分', () => save({ rating: 0 }), 'close', true)
  reset.disabled = !item.rating
  stars.append(reset)
  const tags = element('div', 'tags')
  for (const tag of item.tags) {
    const chip = button('', () => save({ tags: item.tags.filter((t) => t !== tag) }))
    chip.setAttribute('aria-label', '移除标签 ' + tag)
    chip.title = '移除标签 ' + tag
    chip.append(element('span', '', tag), icon('close'))
    tags.append(chip)
  }
  const row = element('div', 'tag-input')
  const input = element('input', '')
  input.placeholder = '回车添加标签'
  input.autocomplete = 'off'
  input.setAttribute('aria-label', '添加标签')
  const addTag = () => {
    const tag = input.value.trim()
    if (!tag) return
    if (
      item.tags.some((t) => t.normalize('NFC').toLowerCase() === tag.normalize('NFC').toLowerCase())
    )
      return notice('已有此标签')
    save({ tags: [...item.tags, tag] }, true)
  }
  input.onkeydown = (event) => {
    if (event.key === 'Enter' && !event.isComposing) addTag()
  }
  row.append(input, button('确认添加标签', addTag, 'plus', true))
  const reveal = button(
    '在文件夹中显示',
    () => perform('正在定位…', () => api.reveal(item.id)),
    'folder',
  )
  reveal.className = 'reveal'
  reveal.disabled = !!status(item)
  const editor = element('fieldset', 'editor')
  editor.setAttribute('aria-label', '素材标注')
  detail.append(head, preview(item), editor)
  editor.append(title, location, meta, stars, element('h3', '', '标签'), tags, row)
  if (status(item))
    editor.append(
      element(
        'p',
        'offline',
        status(item) === '离线'
          ? '文件夹离线，连接磁盘后刷新。'
          : '原文件缺失，恢复至原位置后刷新。',
      ),
    )
  if (item.kind === 'image' && /\.png$/i.test(item.name) && !status(item))
    editor.append(artworkPanel(item))
  editor.append(reveal)
  syncControls()
}

function restart() {
  offset = 0
  return load()
}
function reset(folderId) {
  for (const key of Object.keys(filters)) delete filters[key]
  if (folderId !== undefined) filters.folderId = folderId
  search.value = ''
  return restart()
}
function addFolder() {
  return perform('正在添加文件夹…', async () => {
    const id = await api.pickFolder()
    if (id != null) {
      discardPreviews()
      await reset(id)
    }
  })
}
function refresh() {
  return perform('正在刷新文件夹…', async () => {
    const targets = folders.filter(
      (f) => filters.folderId === undefined || filters.folderId === f.id,
    )
    const failed = []
    for (const folder of targets) {
      try {
        await api.refresh(folder.id)
      } catch {
        failed.push(folder.name)
      }
    }
    discardPreviews()
    await load(true)
    if (failed.length) notice('刷新失败，请检查文件夹是否可用 · ' + failed.join('、'))
  })
}
$('#all').onclick = () => reset()
$('#add').onclick = addFolder
$('#refresh').onclick = refresh
$('#offline button').onclick = refresh
const confirmRemoval = $('dialog')
$('#cancel').onclick = () => confirmRemoval.close()
$('#unlink').onclick = () => {
  const folder = folders.find((f) => f.id === filters.folderId)
  if (!folder || busy) return
  $('#location').textContent = folder.path
  $('#confirm').onclick = () => {
    confirmRemoval.close()
    perform('正在移出文件夹…', async () => {
      select()
      await api.removeFolder(folder.id)
      revision++
      discardPreviews()
      grid.replaceChildren()
      items = []
      await reset()
    })
  }
  confirmRemoval.showModal()
}
for (const key of ['favorite', 'untagged']) {
  $('#' + key).onclick = () => {
    if (filters[key]) delete filters[key]
    else filters[key] = true
    restart()
  }
}
for (const [kind, label] of Object.entries({
  all: '全部',
  image: '图片',
  video: '视频',
  audio: '音频',
  model: '3D 模型',
})) {
  const type = button(
    label,
    () => {
      if (kind === 'all') delete filters.kind
      else filters.kind = kind
      restart()
    },
    kind === 'all' ? null : kind,
  )
  type.dataset.kind = kind
  $('#types').append(type)
}
search.oninput = () => {
  clearTimeout(timer)
  revision++
  if (search.value.trim()) filters.query = search.value.trim()
  else delete filters.query
  timer = setTimeout(restart, 180)
}
$('#prev').onclick = () => {
  offset = Math.max(0, offset - limit)
  load()
}
$('#next').onclick = () => {
  offset += limit
  load()
}
const orderMenu = $('#orders')
const orderButton = $('#sort')
function hideMenu(focus = false) {
  orderMenu.hidden = true
  orderButton.setAttribute('aria-expanded', 'false')
  if (focus) orderButton.focus()
}
function openMenu() {
  orderMenu.hidden = false
  orderButton.setAttribute('aria-expanded', 'true')
  orderMenu.querySelector('[aria-checked=true]').focus()
}
for (const [key, label] of Object.entries(orders)) {
  const option = button(
    label,
    () => {
      sort = key
      for (const item of orderMenu.children)
        item.setAttribute('aria-checked', String(item === option))
      $('#sort span').textContent = label
      orderButton.title = '排序 · ' + label
      hideMenu(true)
      restart()
    },
    'check',
  )
  option.setAttribute('role', 'menuitemradio')
  option.setAttribute('aria-checked', String(key === sort))
  option.tabIndex = -1
  option.title = key === 'name' ? '文件名升序' : label + '降序'
  orderMenu.append(option)
}
orderButton.onclick = () => (orderMenu.hidden ? openMenu() : hideMenu(true))
orderButton.onkeydown = (e) => {
  if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
    e.preventDefault()
    openMenu()
  }
}
document.onpointerdown = (e) => {
  if (!orderMenu.hidden && !orderMenu.contains(e.target) && !orderButton.contains(e.target))
    hideMenu()
}
document.onfocusin = (e) => {
  if (!orderMenu.hidden && !orderMenu.contains(e.target) && !orderButton.contains(e.target))
    hideMenu()
}
function changeView(list) {
  grid.classList.toggle('list', list)
  pressed($('#tiles'), !list)
  pressed($('#rows'), list)
  grid.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' })
}
$('#tiles').onclick = () => changeView(false)
$('#rows').onclick = () => changeView(true)

function focusCard(index) {
  const node = grid.children[index]
  if (!node) return
  select(Number(node.dataset.id))
  node.focus({ preventScroll: true })
  node.scrollIntoView({ block: 'nearest' })
}
grid.onkeydown = (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || !event.target.matches('.asset')) return
  const index = Array.from(grid.children).indexOf(event.target)
  const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length
  const moves = {
    ArrowLeft: index - 1,
    ArrowRight: index + 1,
    ArrowDown: index + columns,
    ArrowUp: index - columns,
    Home: 0,
    End: items.length - 1,
  }
  if (!Object.hasOwn(moves, event.key)) return
  event.preventDefault()
  focusCard(Math.min(items.length - 1, Math.max(0, moves[event.key])))
}
document.onkeydown = (event) => {
  if (confirmRemoval.open || event.isComposing) return
  if (!orderMenu.hidden) {
    const buttons = Array.from(orderMenu.children)
    const current = buttons.indexOf(document.activeElement)
    const keys = {
      Home: 0,
      End: buttons.length - 1,
      ArrowDown: (current + 1) % buttons.length,
      ArrowUp: (current + buttons.length - 1) % buttons.length,
    }
    if (Object.hasOwn(keys, event.key)) {
      event.preventDefault()
      buttons[keys[event.key]].focus()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      hideMenu(true)
      return
    }
    if (event.key === 'Tab') hideMenu(true)
  }
  if (event.ctrlKey && event.key.toLowerCase() === 'f' && folders.length) {
    event.preventDefault()
    search.focus()
    search.select()
    return
  }
  if (event.target === search && event.key === 'ArrowDown' && !grid.hidden && !timer) {
    event.preventDefault()
    focusCard(0)
  }
  if (event.key !== 'Escape') return
  if (event.target === search) {
    event.preventDefault()
    if (search.value) {
      delete filters.query
      search.value = ''
      restart()
    } else search.blur()
  } else if (event.target.matches('.tag-input input') && event.target.value) event.target.value = ''
  else detail.querySelector('.detail-head button')?.click()
}

function conditions(folder) {
  const chips = []
  const labels = {
    query: filters.query,
    favorite: '我的收藏',
    untagged: '未标注',
    kind: Array.from($('#types').children).find((node) => node.dataset.kind === filters.kind)
      ?.textContent,
  }
  for (const [key, label] of Object.entries(labels)) {
    if (!filters[key]) continue
    const clear = button('', () => {
      delete filters[key]
      if (key === 'query') search.value = ''
      restart()
    })
    clear.title = '移除筛选 ' + label
    clear.setAttribute('aria-label', clear.title)
    clear.append(element('span', '', label), icon('close'))
    chips.push(clear)
  }
  if (chips.length && items.length) chips.push(button('清除筛选', () => reset(filters.folderId)))
  $('#conditions').replaceChildren(...chips)
  $('#offline').hidden = !folder?.offline
  $('#offline span').textContent = folder?.offline ? '文件夹离线 · 连接磁盘后重试' : ''
}
function folderCount() {
  return (
    folders.find((f) => f.id === filters.folderId)?.count ??
    folders.reduce((sum, f) => sum + f.count, 0)
  )
}
function navigation() {
  $('.editor-surface').classList.toggle('welcome', !folders.length)
  const folder = folders.find((f) => f.id === filters.folderId)
  conditions(folder)
  $('#unlink').hidden = !folder
  $('#title').textContent = folder?.name || '全部素材'
  $('#title').title = folder?.path || ''
  $('#all small').textContent = folders.reduce((sum, f) => sum + f.count, 0)
  pressed($('#all'), !folder && !filters.favorite && !filters.untagged)
  pressed($('#favorite'), !!filters.favorite)
  pressed($('#untagged'), !!filters.untagged)
  $('#refresh').disabled = busy || !folders.length
  $('#folders').replaceChildren(
    ...folders.map((f) => {
      const node = button(
        '',
        () => {
          filters.folderId = f.id
          restart()
        },
        'folder',
      )
      node.title = f.path
      node.setAttribute('aria-label', f.name + (f.offline ? ' 离线' : ''))
      node.append(element('span', '', f.name), element('small', '', f.offline ? '离线' : f.count))
      pressed(node, f.id === filters.folderId)
      return node
    }),
  )
  for (const type of $('#types').children)
    pressed(type, type.dataset.kind === (filters.kind || 'all'))
}
function emptyState(error) {
  const empty = $('#empty')
  const first = !error && !folders.length
  const filtered = filters.query || filters.kind || filters.favorite || filters.untagged
  const offline = folders.find((f) => f.id === filters.folderId)?.offline
  const [title, hint, action, handler] = error
    ? ['暂时无法加载素材', '请稍后重试，或检查素材库是否可用。', '重试', () => load()]
    : first
      ? [
          '添加第一个素材文件夹',
          '就地整理图片、视频、音频和 3D 模型，原文件保留在原处。',
          '添加文件夹',
          addFolder,
        ]
      : filtered
        ? [
            '没有匹配的素材',
            '试试其他关键词，或清除当前筛选条件。',
            '清除筛选',
            () => reset(filters.folderId),
          ]
        : [
            offline ? '文件夹已离线' : '还没有素材',
            '确认文件夹可用并包含支持的文件后刷新。',
            '重新扫描',
            refresh,
          ]
  empty.classList.toggle('first', first)
  $('#empty h2').textContent = title
  $('#empty p').textContent = hint
  $('#empty button').textContent = action
  $('#empty button').onclick = handler
  empty.hidden = false
}

async function load(keepPosition = false, reuse = false) {
  clearTimeout(timer)
  timer = undefined
  const turn = ++revision
  const top = keepPosition ? grid.scrollTop : 0
  notice()
  if (!busy) progress('正在加载…')
  $('#prev').disabled = $('#next').disabled = true
  try {
    const result = await api.list({ ...filters, sort, offset, limit })
    if (turn !== revision) return
    if (!result.items.length && offset > 0) {
      offset = Math.max(0, Math.ceil(result.total / limit) - 1) * limit
      return load()
    }
    folders = result.folders
    items = result.items
    navigation()
    observer.disconnect()
    pending.clear()
    const retained = new Set(reuse ? items.filter((item) => !status(item)).map(previewKey) : [])
    for (const key of previews.keys()) if (!retained.has(key)) previews.delete(key)
    grid.replaceChildren(...items.map(card))
    grid.hidden = !items.length
    $('#empty').hidden = true
    if (!items.length) emptyState(false)
    select(items.some((item) => item.id === selected) ? selected : undefined)
    grid.scrollTop = top
    const count = folderCount()
    $('#count').textContent =
      result.total === count
        ? count.toLocaleString() + ' 项素材'
        : '匹配 ' + result.total.toLocaleString() + ' / ' + count.toLocaleString() + ' 项'
    $('#page').textContent =
      offset / limit + 1 + ' / ' + Math.max(1, Math.ceil(result.total / limit))
    $('#prev').disabled = offset === 0
    $('#next').disabled = offset + limit >= result.total
    $('footer').hidden = !folders.length || !items.length
  } catch {
    if (turn !== revision) return
    select()
    discardPreviews()
    grid.replaceChildren()
    $('#conditions').replaceChildren()
    grid.hidden = detail.hidden = $('footer').hidden = true
    emptyState(true)
  } finally {
    if (turn === revision && !busy) progress('')
  }
}
load()
