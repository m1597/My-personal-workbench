import { el } from './ui-dom.js'
import { compareText, splitChange } from './text-compare.mjs'

const pageSize = 160
function renderResults(out, result) {
  const { rows, groups, added, removed, coarse } = result
  const status = el('p', '', 'kit-hint')
  status.setAttribute('role', 'status')
  out.replaceChildren(status)
  if (!groups.length) {
    status.textContent = '两份文本相同'
    return
  }
  status.textContent =
    groups.length +
    ' 处差异 · 新增 ' +
    added +
    ' 行 · 删除 ' +
    removed +
    ' 行' +
    (coarse ? ' · 更改较多，已按整段显示' : '')
  const nav = el('div', '', 'kit-actions diff-nav')
  const position = el('span')
  position.setAttribute('aria-live', 'polite')
  const previous = el('button', '上一处'),
    next = el('button', '下一处'),
    filter = el('button', '只看差异')
  previous.title = '上一处差异 (Shift+F7)'
  next.title = '下一处差异 (F7)'
  previous.disabled = next.disabled = groups.length === 1
  nav.append(previous, position, next, filter)
  const lines = el('div', '', 'diff-lines')
  lines.tabIndex = 0
  lines.setAttribute('role', 'region')
  lines.setAttribute('aria-label', '差异内容，左侧为原文行号，右侧为新文本行号')
  const pager = el('div', '', 'kit-actions')
  const up = el('button', '上一页'),
    down = el('button', '下一页'),
    range = el('span', '', 'kit-hint')
  pager.append(up, down, range)
  out.append(nav, lines, pager)
  let group = 0,
    onlyChanges = false,
    start = 0
  let visible = rows,
    starts = groups
  function draw(jump) {
    position.textContent = '第 ' + (group + 1) + ' / ' + groups.length + ' 处'
    filter.setAttribute('aria-pressed', String(onlyChanges))
    const offset = starts[group]
    if (jump && (offset < start || offset >= start + pageSize))
      start = Math.floor(offset / pageSize) * pageSize
    const end = Math.min(start + pageSize, visible.length)
    const fragment = document.createDocumentFragment()
    let marked
    for (let index = start; index < end; index++) {
      const row = visible[index]
      const line = el('div', '', row.sign === '+' ? 'added' : row.sign === '−' ? 'removed' : '')
      if (row.group === group) {
        line.dataset.current = 'true'
        marked ??= line
      }
      const body = el('span')
      body.dir = 'auto'
      const change =
        row.peer != null && !coarse ? splitChange(row.text, rows[row.peer].text)?.[0] : null
      if (change?.[1]) body.append(change[0], el('mark', change[1]), change[2])
      else body.textContent = row.text
      line.append(
        el('small', String(row.left ?? '')),
        el('small', String(row.right ?? '')),
        el('small', row.sign),
        body,
      )
      fragment.append(line)
    }
    lines.replaceChildren(fragment)
    lines.scrollTop = marked && jump ? Math.max(0, marked.offsetTop - lines.clientHeight / 3) : 0
    pager.hidden = visible.length <= pageSize
    range.textContent = start + 1 + ' – ' + end + ' / ' + visible.length + ' 行'
    up.disabled = start === 0
    down.disabled = end === visible.length
  }
  function move(delta) {
    group = (group + delta + groups.length) % groups.length
    draw(true)
  }
  previous.onclick = () => move(-1)
  next.onclick = () => move(1)
  filter.onclick = () => {
    onlyChanges = !onlyChanges
    if (onlyChanges) {
      visible = []
      starts = []
      for (const row of rows) {
        if (row.group === -1) continue
        if (starts.length === row.group) starts.push(visible.length)
        visible.push(row)
      }
    } else {
      visible = rows
      starts = groups
    }
    draw(true)
  }
  up.onclick = () => {
    start -= pageSize
    draw(false)
  }
  down.onclick = () => {
    start += pageSize
    draw(false)
  }
  draw(true)
  return move
}

export function diffView({ panel, out, files, api, error, notice }) {
  const tools = el('div', '', 'kit-actions')
  const pick = el('button', '选择两份文本')
  pick.title = '选择两份不超过 4 MiB 的 UTF-8 TXT 或 MD 文件'
  const swap = el('button', '交换'),
    clear = el('button', '清空')
  tools.append(pick, swap, clear)
  const inputs = el('div', '', 'diff-inputs')
  function input(name) {
    const label = el('label', name)
    const box = el('textarea')
    box.rows = 4
    box.placeholder = '粘贴或输入' + name
    box.spellcheck = false
    box.setAttribute('aria-label', name)
    const file = el('span', '', 'kit-hint')
    label.append(file, box)
    inputs.append(label)
    return { box, file }
  }
  const left = input('原文'),
    right = input('新文本')
  const compare = el('button', '比较文本', 'kit-primary')
  const actions = el('div', '', 'kit-actions')
  actions.append(compare, el('small', 'Ctrl+Enter 比较 · F7 下一处', 'diff-tip'))
  panel.append(tools, inputs, actions, out)
  let navigate
  function invalidate() {
    navigate = undefined
    out.replaceChildren()
    notice.textContent = ''
    delete notice.dataset.error
  }
  for (const { box, file } of [left, right])
    box.oninput = () => {
      file.textContent = ''
      invalidate()
    }
  function run() {
    if (compare.disabled) return
    invalidate()
    try {
      navigate = renderResults(out, compareText(left.box.value, right.box.value))
    } catch (e) {
      error(e)
    }
  }
  compare.onclick = run
  swap.onclick = () => {
    invalidate()
    ;[left.box.value, right.box.value] = [right.box.value, left.box.value]
    ;[left.file.textContent, right.file.textContent] = [
      right.file.textContent,
      left.file.textContent,
    ]
  }
  clear.onclick = () => {
    invalidate()
    for (const { box, file } of [left, right]) {
      file.textContent = ''
      box.value = ''
    }
    left.box.focus()
  }
  panel.addEventListener('keydown', (event) => {
    if (event.isComposing || event.altKey || event.metaKey) return
    if (event.key === 'Enter' && event.ctrlKey) {
      event.preventDefault()
      run()
    } else if (event.key === 'F7' && navigate && !event.ctrlKey) {
      event.preventDefault()
      navigate(event.shiftKey ? -1 : 1)
    }
  })
  const lock = (busy) => {
    for (const element of [left.box, right.box, pick, swap, clear, compare]) element.disabled = busy
  }
  async function open(selection) {
    lock(true)
    try {
      const chosen = selection ?? (await api.chooseFiles('diff'))
      if (!chosen || !panel.isConnected) return
      if (chosen.length !== 2 || chosen.some((f) => f.type !== 'text/plain'))
        throw Error('请选择两份 TXT 或 MD 文件')
      const values = await Promise.all(chosen.map((f) => api.readText(f.id)))
      if (!panel.isConnected) return
      invalidate()
      for (const [i, item] of [left, right].entries()) {
        item.file.textContent = chosen[i].name
        item.box.value = values[i]
      }
    } catch (e) {
      if (panel.isConnected) error(e)
    } finally {
      lock(false)
    }
  }
  pick.onclick = () => void open()
  if (files.length) void open(files)
}
