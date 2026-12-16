import { el } from './ui-dom.js'

const groups = {
  全部: null,
  桌面: [
    'capture',
    'selection',
    'color',
    'topmost',
    'highlight',
    'launcher',
    'preview',
    'clipHistory',
  ],
  图片: ['capture', 'color', 'qr', 'compare', 'album', 'compress', 'resize', 'convert'],
  文本: ['selection', 'clipboard', 'clipHistory', 'diff', 'qr'],
  文件: ['rename', 'pairs', 'owners', 'launcher', 'preview', 'convert'],
}
const aliases = {
  capture: '截图翻译 ocr 贴图 标注 提取文字 截屏',
  selection: '划词翻译 选中文字',
  color: '颜色选取器 吸管 hex rgb',
  topmost: '固定窗口 always on top',
  highlight: '鼠标荧光笔 指针 光标',
  launcher: 'powertoys run 快速启动器 搜索软件 快捷方式 项目',
  owners: 'file locksmith 文件锁 解锁 进程',
  preview: 'quicklook 快速查看 预览文件 空格',
  clipHistory: 'ditto 剪贴板历史记录',
  clipboard: '剪贴板转换 markdown',
  qr: '二维码扫码 zxing 扫描解码',
  rename: 'powerrename 批量改名',
  pairs: '批量改名 文件名 图片 配对',
  convert: '图片 转换 jpeg jpg docx 文档',
  compress: '压缩图片 缩小体积',
  diff: '文本差异 比较 winmerge',
  album: '图片 合并 拼接',
  compare: '图片 比较 分割线 叠加',
  resize: '图片 缩放 尺寸 分辨率 等比',
}
const normalize = (text) => text.normalize('NFKC').toLowerCase().trim()

export function createToolBrowser(glyph) {
  const search = el('div', '', 'kit-search')
  const input = el('input')
  Object.assign(input, {
    type: 'search',
    placeholder: '搜索工具',
    autocomplete: 'off',
    spellcheck: false,
    maxLength: 100,
  })
  input.setAttribute('aria-label', '搜索工具')
  input.title = '搜索工具 (Ctrl+F)'
  search.append(glyph('launcher'), input)
  let group = '全部',
    surface,
    rows = []
  const filters = el('div', '', 'kit-filters')
  filters.setAttribute('role', 'group')
  filters.setAttribute('aria-label', '工具分类')
  const count = el('small')
  count.setAttribute('role', 'status')
  const empty = el('div', '', 'kit-search-empty')
  const reset = el('button', '重置筛选')
  empty.append(el('span', '没有匹配的工具'), reset)
  reset.onclick = () => {
    input.value = ''
    group = '全部'
    filter()
    input.focus()
  }
  const categories = Object.keys(groups).map((name) => {
    const b = el('button', name)
    b.onclick = () => {
      group = name
      filter()
    }
    return b
  })
  filters.append(...categories, count)
  function filter() {
    const words = normalize(input.value).split(/\s+/)
    let total = 0
    for (const { row, query } of rows) {
      row.hidden =
        Boolean(groups[group] && !groups[group].includes(row.dataset.tool)) ||
        !words.every((w) => query.includes(w))
      if (!row.hidden) total++
    }
    for (const b of categories) b.setAttribute('aria-pressed', String(group === b.textContent))
    count.textContent = total + ' 项'
    empty.hidden = total > 0
    for (const section of surface.querySelectorAll('.primary-tools')) {
      section.hidden = !section.querySelector('.tool-row:not([hidden])')
    }
    const heading = surface.querySelector('.tools-heading')
    heading.hidden =
      Boolean(input.value.trim()) || group !== '全部' || heading.nextElementSibling.hidden
  }
  input.oninput = filter
  input.onkeydown = (e) => {
    if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === 'Escape' && (input.value || group !== '全部')) {
      e.preventDefault()
      e.stopPropagation()
      reset.click()
    } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      const shown = rows.filter(({ row }) => !row.hidden)
      const first = shown
        .map(({ row }) => row.querySelector('button[data-tool]:enabled'))
        .find(Boolean)
      if (!first) return
      e.preventDefault()
      e.stopPropagation()
      // Enter may open a local page, but must never start capture or a system action.
      if (
        e.key === 'Enter' &&
        shown.length === 1 &&
        first.dataset.tool in aliases &&
        !groups.桌面.includes(first.dataset.tool)
      )
        first.click()
      else first.focus()
    }
  }
  return {
    search,
    focus() {
      input.focus()
      input.select()
    },
    mount(node) {
      surface = node
      rows = Array.from(node.querySelectorAll('.tool-row'), (row) => ({
        row,
        query: normalize(
          [row.dataset.tool, row.textContent, aliases[row.dataset.tool] || ''].join(' '),
        ),
      }))
      node.prepend(filters)
      node.append(empty)
      filter()
    },
    detach() {
      rows = []
      surface = undefined
    },
  }
}
