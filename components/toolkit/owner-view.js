import { el } from './ui-dom.js'

export function ownerView(panel, api, button) {
  const actions = el('div', '', 'owner-actions')
  const status = el('small', '', 'owner-status')
  status.setAttribute('role', 'status')
  const out = el('div', '', 'tool-results owner-results')
  let busy = false
  let previous = ''

  function show(kind, result) {
    const { rows, count, partial } = result
    previous =
      (kind === 'folder' ? '文件夹' : '文件') +
      ' · 检查了 ' +
      count +
      ' 个文件 · ' +
      rows.length +
      ' 个进程'
    out.replaceChildren(el('p', previous))
    if (partial) out.append(el('small', '仅显示部分结果，可缩小选择范围后重查。', 'owner-status'))
    if (!rows.length) {
      out.append(el('p', count ? 'Windows 未报告占用进程。' : '没有可检查的文件，请重新选择。'))
      return
    }
    const filter = el('input')
    filter.type = 'search'
    filter.placeholder = '筛选进程名或 PID'
    filter.setAttribute('aria-label', filter.placeholder)
    const list = el('div', '', 'owner-list')
    list.tabIndex = 0
    list.setAttribute('role', 'region')
    list.setAttribute('aria-label', '占用进程')
    for (const { name, pid } of rows) {
      const row = el('div', '', 'owner-row')
      row.append(el('span', name || '未知进程'), el('small', ' PID ' + pid))
      list.append(row)
    }
    const empty = el('p', '没有匹配的进程')
    empty.hidden = true
    filter.oninput = () => {
      const query = filter.value.trim().toLowerCase()
      let matches = 0
      for (const row of list.children) {
        row.hidden = !row.textContent.toLowerCase().includes(query)
        if (!row.hidden) matches++
      }
      empty.hidden = !!matches
      list.scrollTop = 0
    }
    filter.onkeydown = (event) => {
      if (event.key !== 'Escape' || (!filter.value && !event.isComposing)) return
      event.stopPropagation()
      if (event.isComposing) return
      event.preventDefault()
      filter.value = ''
      filter.oninput()
    }
    out.append(filter, empty, list)
  }

  const choose = (kind, label) =>
    button(label, async (trigger) => {
      if (busy || !panel.isConnected) return
      busy = true
      for (const action of actions.children) action.disabled = true
      status.textContent = '正在选择并查询…'
      const keep = previous ? '，保留上次结果' : ''
      try {
        const result = await api.queryOwners(kind)
        if (!panel.isConnected) return
        status.textContent = result ? '' : '已取消' + keep
        if (result) show(kind, result)
      } catch (e) {
        if (panel.isConnected)
          status.textContent =
            '查询失败' + keep + '。' + String(e.message || e).replace(/^.*?Error: /, '')
      } finally {
        busy = false
        for (const action of actions.children) action.disabled = false
        const active = panel.getRootNode().activeElement
        if (panel.isConnected && (!active || active === trigger || active === document.body))
          (out.querySelector('input') || trigger).focus()
      }
    })
  actions.append(choose('file', '选择文件'), choose('folder', '选择文件夹'))
  panel.append(
    el('h2', '文件占用查询'),
    el('p', '只读查询，文件夹最多检查 128 个文件。跳过链接和无法访问的目录。', 'owner-status'),
    actions,
    status,
    out,
  )
  actions.firstElementChild.focus()
}
