import { el } from './ui-dom.js'

const pageSize = 2000
// local-files.mjs clips rich HTML and rejects oversized Markdown exports.
const maxRichSnapshot = 4_000_000
const markdownLimit = 8_000_000

// Bound DOM creation and avoid expanding very long cells or code fences.
function overBudget(html) {
  if (
    html.length >= maxRichSnapshot ||
    (html.length > 512 * 1024 && /<(?:table|code|pre)[\s>]/i.test(html))
  )
    return true
  let tags = 0
  for (let i = html.indexOf('<'); i >= 0; i = html.indexOf('<', i + 1)) {
    if (++tags > 16_384) return true
  }
  return false
}

function simpleTable(table) {
  const columns = table.rows?.[0]?.cells.length
  if (!columns || table.querySelector('table,caption,pre,ol,ul')) return false
  for (const row of table.rows) {
    if (row.cells.length !== columns) return false
    for (const cell of row.cells) {
      if (cell.rowSpan !== 1 || cell.colSpan !== 1) return false
    }
  }
  return true
}

function markdownCode(node) {
  const block = node.localName === 'pre'
  for (const br of node.querySelectorAll('br')) br.replaceWith('\n')
  const source = node.textContent
  if (!source) return ''
  // A copied snippet can itself contain a Markdown fence.
  let width = block ? 3 : 1
  let run = 0
  for (const char of source) {
    run = char === '`' ? run + 1 : 0
    if (run >= width) width = run + 1
  }
  const fence = '`'.repeat(width)
  if (!block) {
    const pad = source.startsWith('`') || source.endsWith('`') ? ' ' : ''
    return `${fence}${pad}${source}${pad}${fence}`
  }
  const classes = node.querySelector('code')?.className || ''
  const language = classes.match(/(?:^|\s)language-([\w+-]{1,32})(?:\s|$)/)?.[1] || ''
  return `${fence}${language}\n${source.replace(/\n$/, '')}\n${fence}\n\n`
}

// Keep markup inert. Only the resulting string is displayed and exported.
function asMarkdown(html, text) {
  if (!html) return { text }
  if (overBudget(html)) return { text, reason: '富文本过长' }
  const template = document.createElement('template')
  template.innerHTML = html
  for (const node of template.content.querySelectorAll('style,script,noscript,iframe,object,svg'))
    node.remove()
  for (const table of template.content.querySelectorAll('table')) {
    if (!simpleTable(table)) return { text, reason: '表格结构复杂' }
  }
  function children(node) {
    const pieces = []
    for (const child of node.childNodes) {
      const body = walk(child)
      if (!body) continue
      if (
        pieces.length &&
        ['table', 'pre', 'ol'].includes(child.localName) &&
        !pieces.at(-1).endsWith('\n\n')
      )
        pieces.push('\n\n')
      pieces.push(body)
    }
    return pieces.join('')
  }
  function walk(node) {
    if (node.nodeType === 3) return node.textContent
    if (node.nodeType !== 1 && node.nodeType !== 11) return ''
    const tag = node.nodeName.toLowerCase()
    if (tag === 'pre' || tag === 'code') return markdownCode(node)
    if (tag === 'table') {
      const rows = []
      for (const row of node.rows) {
        const values = Array.from(row.cells, (cell) =>
          walk(cell).trim().replaceAll('\\', '\\\\').replaceAll('|', '\\|').replace(/\n+/g, '<br>'),
        )
        rows.push(`| ${values.join(' | ')} |`)
        if (rows.length === 1) rows.push(`|${' --- |'.repeat(values.length)}`)
      }
      return `${rows.join('\n')}\n\n`
    }
    if (tag === 'ol') {
      const items = []
      let number = node.reversed && !node.hasAttribute('start') ? node.children.length : node.start
      for (const item of node.children) {
        if (item.localName !== 'li') continue
        if (item.hasAttribute('value')) number = item.value
        items.push(`${number}. ${children(item).trim()}`)
        number += node.reversed ? -1 : 1
      }
      return `${items.join('\n')}\n\n`
    }
    const body = children(node)
    if (['strong', 'b'].includes(tag)) return `**${body}**`
    if (['em', 'i'].includes(tag)) return `*${body}*`
    if (/^h[1-6]$/.test(tag)) return `${'#'.repeat(Number(tag[1]))} ${body}\n\n`
    if (tag === 'a') {
      const href = node.getAttribute('href') || ''
      if (/^https?:\/\/\S+$/i.test(href)) return `[${body}](${href})`
    }
    if (tag === 'li') return `- ${body}\n`
    if (tag === 'br') return '\n'
    return ['p', 'div', 'ul'].includes(tag) ? `${body}\n\n` : body
  }
  return { text: walk(template.content).trim() || text }
}

// Bound the DOM without splitting a surrogate pair or duplicating a long clipboard in an array.
function showPages(container, source, name, canExport) {
  const preview = el('pre', '', 'kit-clipboard-preview')
  preview.tabIndex = 0
  preview.setAttribute('aria-label', `${name}预览`)
  const pager = el('div', '', 'kit-actions kit-clipboard-pages')
  const range = el('small', '', 'kit-hint')
  range.setAttribute('role', 'status')
  const starts = [0]
  let page = 0
  function show(index) {
    page = index
    let end = starts[page]
    let count = 0
    while (end < source.length && count < pageSize) {
      end += source.codePointAt(end) > 0xffff ? 2 : 1
      count++
    }
    starts[page + 1] = end
    preview.textContent = source.slice(starts[page], end)
    preview.scrollTop = 0
    pager.hidden = page === 0 && end === source.length
    range.replaceChildren(
      el('span', `第 ${page + 1} 段`),
      el('span', canExport ? '复制和保存使用全文' : '仅预览'),
    )
    previous.disabled = !page
    next.disabled = end === source.length
  }
  const steps = el('div', '', 'kit-actions')
  const previous = el('button', '上一段')
  const next = el('button', '下一段')
  previous.onclick = () => show(page - 1)
  next.onclick = () => show(page + 1)
  steps.append(previous, next)
  pager.append(range, steps)
  container.append(preview, pager)
  show(0)
}

export function clipboardView({ panel, out, api, button, notice, error }) {
  let version = 0
  let currentSnapshot
  function release(snapshotId) {
    if (snapshotId) void api.clipboardAction({ kind: 'release', snapshotId }).catch(() => {})
  }
  const controls = el('div', '', 'kit-actions')
  const hint = el('small', '', 'kit-hint')
  hint.setAttribute('role', 'status')
  const result = el('small', '', 'kit-hint kit-clipboard-result')
  result.setAttribute('role', 'status')
  const read = button('读取剪贴板', load)
  const clear = button('清除预览', () => {
    reset('已清除预览。此操作不会清空系统剪贴板。')
    read.focus()
  })
  controls.append(read, clear)
  const heading = panel.querySelector('.kit-page-title') || panel
  heading.append(controls)
  panel.append(hint, out, result)
  reset('手动读取一次，可预览文字、转换 Markdown 或保存图片。')

  function reset(message) {
    version++
    release(currentSnapshot)
    currentSnapshot = undefined
    out.replaceChildren()
    out.inert = false
    clear.hidden = true
    read.classList.add('kit-primary')
    result.textContent = ''
    hint.textContent = message
  }

  async function load() {
    reset('正在读取…')
    notice.textContent = ''
    const stamp = version
    const live = () => stamp === version && panel.isConnected
    let clip
    try {
      clip = await api.clipboardSnapshot()
    } catch (e) {
      if (live()) {
        reset('')
        error(e)
      }
      return
    }
    if (!live()) return release(clip.id)
    currentSnapshot = clip.id
    if (!clip.text && !clip.image) return reset('剪贴板没有文字或图片')
    read.classList.remove('kit-primary')
    clear.hidden = false
    hint.textContent = ''
    let conversion

    function action(label, kind) {
      return button(label, async () => {
        if (!live() || out.inert) return
        out.inert = true
        result.textContent =
          kind === 'plain' || kind === 'copy-markdown' ? '正在复制…' : '正在保存…'
        try {
          const payload = { kind, snapshotId: clip.id }
          if (kind === 'copy-markdown' || kind === 'markdown') payload.markdown = conversion.text
          const message = await api.clipboardAction(payload)
          if (live()) result.textContent = message
        } catch (e) {
          if (!live()) return
          result.textContent = ''
          if (/重新读取剪贴板|已停用/.test(e.message)) reset('')
          error(e)
        } finally {
          if (live()) out.inert = false
        }
      })
    }

    if (clip.text) {
      const modes = el('div', '', 'kit-segments')
      modes.setAttribute('role', 'group')
      modes.setAttribute('aria-label', '预览格式')
      const content = el('div', '', 'kit-clipboard-content')
      const plain = button('纯文本', () => view(false))
      const rich = button('Markdown', () => view(true))
      modes.append(plain, rich)
      out.append(modes, content)

      function view(formatted) {
        result.textContent = ''
        if (formatted) conversion ??= asMarkdown(clip.html, clip.text)
        plain.setAttribute('aria-pressed', String(!formatted))
        rich.setAttribute('aria-pressed', String(formatted))
        content.replaceChildren()
        const source = formatted ? conversion.text : clip.text
        const canExport = !formatted || source.length <= markdownLimit
        showPages(content, source, formatted ? 'Markdown' : '纯文本', canExport)
        if (!canExport) {
          content.append(
            el('small', 'Markdown 超过 800 万字符，请改用纯文本或分段复制。', 'kit-hint'),
          )
          return
        }
        if (formatted && conversion.reason)
          content.append(el('small', `${conversion.reason}，已保留纯文本全文。`, 'kit-hint'))
        const actions = el('div', '', 'kit-actions')
        const copy = formatted
          ? action('复制 Markdown', 'copy-markdown')
          : action('复制纯文本', 'plain')
        copy.classList.add('kit-primary')
        actions.append(
          copy,
          formatted ? action('保存 Markdown', 'markdown') : action('存为提示词', 'prompt'),
        )
        content.append(actions)
      }
      view(false)
    }
    if (clip.image) {
      const image = el('div', '', 'kit-actions kit-clipboard-image')
      const save = action('保存 PNG', 'png')
      if (!clip.text) save.classList.add('kit-primary')
      image.append(
        el('small', clip.text ? '同时包含图片' : '已读取图片，可保存为 PNG。', 'kit-hint'),
        save,
      )
      out.append(image)
    }
  }
  return () => reset('')
}
