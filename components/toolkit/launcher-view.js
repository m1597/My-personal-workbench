import { el } from './ui-dom.js'

// A search issues fresh launch IDs. Only carry a unique visible match across refreshes.
function identity({ type, name, folder, source, detail, revision }) {
  return JSON.stringify([type, name, folder, source, detail, revision])
}

export function launcherView(panel, api, button, error) {
  const input = el('input')
  const list = el('div', '', 'tool-results launcher-results')
  const status = el('small', '', 'launcher-status')
  const header = el('div', '', 'launcher-header')
  const settings = el('details', '', 'launcher-settings')
  header.append(el('h2', '快速启动'))
  list.id = 'launcher-results'
  list.setAttribute('role', 'listbox')
  list.setAttribute('aria-label', '搜索结果')
  status.setAttribute('role', 'status')
  input.type = 'search'
  input.placeholder = '搜索应用或文件名'
  input.maxLength = 128
  input.setAttribute('aria-label', input.placeholder)
  input.setAttribute('role', 'combobox')
  input.setAttribute('aria-controls', list.id)
  input.setAttribute('aria-autocomplete', 'list')

  let rows = []
  let selected = -1
  let selectedKey
  let version = 0
  let timer
  let searching = false
  let opening = false
  let configuring = false
  let indexing = false

  const hint = '↑ ↓ 选择，回车启动应用或定位文件'
  const chooseAgain = '结果已更新，请重新选择'
  const focused = () => !document.hidden && document.hasFocus?.() !== false
  // An embedded view may start without window focus. Pause after it loses focus.
  let wasActive = focused()
  function paused() {
    const active = focused()
    if (active) wasActive = true
    return panel.closest?.('[hidden]') || (wasActive && !active) || opening || configuring
  }

  function select(index, scroll = true) {
    list.children[selected]?.setAttribute('aria-selected', 'false')
    selected = index
    const option = list.children[index]
    if (option) {
      selectedKey = identity(rows[index])
      option.setAttribute('aria-selected', 'true')
      input.setAttribute('aria-activedescendant', option.id)
      if (scroll) {
        status.textContent = status.textContent.replace(chooseAgain, hint)
        option.scrollIntoView?.({ block: 'nearest' })
      }
    } else input.removeAttribute?.('aria-activedescendant')
  }

  function poll() {
    clearTimeout(timer)
    if ((!indexing && !api.launcherChanged) || !panel.isConnected) return
    const generation = version
    timer = setTimeout(
      async () => {
        if (!panel.isConnected || generation !== version) return
        if (paused()) return poll()
        try {
          const changed = indexing || (await api.launcherChanged())
          if (!panel.isConnected || generation !== version) return
          if (paused()) return poll()
          if (changed) void search(true)
          else poll()
        } catch {
          if (panel.isConnected && generation === version) {
            status.textContent = '检查更新失败，可手动刷新应用列表'
          }
        }
      },
      indexing ? 1500 : 3000,
    )
  }

  async function open(event, index, current) {
    if (
      !event.isTrusted ||
      opening ||
      searching ||
      configuring ||
      current !== version ||
      !panel.isConnected ||
      !rows[index]
    )
      return
    clearTimeout(timer)
    select(index)
    opening = true
    try {
      await api.launcherOpen(rows[index].id)
    } catch (e) {
      if (current === version && panel.isConnected)
        status.textContent =
          '操作失败，请刷新应用列表。' + String(e.message || e).replace(/^.*?Error: /, '')
    } finally {
      opening = false
      if (current === version) poll()
    }
  }

  function option(row, index, current) {
    const action = el('button', '', 'launcher-option')
    action.id = list.id + '-' + index
    action.type = 'button'
    action.tabIndex = -1
    action.setAttribute('role', 'option')
    action.setAttribute('aria-selected', 'false')
    const info = [row.source, row.detail, row.folder].filter(Boolean).join(' · ')
    action.append(el('span', row.name), el('small', row.type === 'app' ? '启动' : '定位'))
    if (info) action.append(el('small', info, 'launcher-info'))
    action.title = [row.name, info].filter(Boolean).join('\n')
    action.onmousedown = (event) => event.preventDefault()
    action.onclick = (event) => open(event, index, current)
    return action
  }

  async function search(preserve = false) {
    if (!panel.isConnected || configuring) return
    clearTimeout(timer)
    const current = ++version
    searching = true
    if (!preserve) status.textContent = '正在查找…'
    try {
      const result = await api.launcherSearch(input.value)
      if (current !== version || !panel.isConnected) return
      rows = result.rows
      indexing = !!result.indexing
      const matches = selectedKey ? rows.filter((row) => identity(row) === selectedKey) : []
      const index = selectedKey
        ? matches.length === 1
          ? rows.indexOf(matches[0])
          : -1
        : rows.length
          ? 0
          : -1
      list.replaceChildren()
      for (const [i, row] of rows.entries()) list.append(option(row, i, current))
      input.setAttribute('aria-expanded', String(!!rows.length))
      select(index, false)
      const item = list.children[index]
      if (item && preserve) {
        if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop
        else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight)
          list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight
      }
      const message = !rows.length
        ? indexing
          ? '正在查找…'
          : '没有匹配的名称，可刷新应用列表或在「搜索范围」添加目录'
        : index < 0
          ? chooseAgain
          : hint
      status.textContent = [
        rows.length ? rows.length + ' 项' : '',
        message,
        indexing &&
          '正在扫描' + (result.indexed == null ? '' : '，已索引 ' + result.indexed + ' 项'),
        result.partial && '仅显示部分结果',
      ]
        .filter(Boolean)
        .join(' · ')
      poll()
    } catch (e) {
      if (current === version && panel.isConnected) {
        clearResults()
        status.textContent =
          '查找失败，按回车重试。' + String(e.message || e).replace(/^.*?Error: /, '')
      }
    } finally {
      if (current === version) searching = false
    }
  }

  function clearResults() {
    version++
    clearTimeout(timer)
    indexing = false
    searching = false
    rows = []
    list.replaceChildren()
    select(-1)
    input.setAttribute('aria-expanded', 'false')
  }

  input.addEventListener?.('compositionend', () => input.oninput())
  input.oninput = (event) => {
    selectedKey = undefined
    clearResults()
    if (event?.isComposing) {
      status.textContent = '正在输入…'
      return
    }
    status.textContent = '正在查找…'
    timer = setTimeout(() => void search(), 180)
  }
  panel.addEventListener?.('keydown', (event) => {
    if (event.key !== 'Escape') return
    if (event.isComposing || configuring) {
      event.stopPropagation()
      return
    }
    if (!settings.open && !input.value) return
    event.preventDefault()
    event.stopPropagation()
    if (settings.open) settings.open = false
    else {
      input.value = ''
      input.oninput()
    }
    input.focus()
  })
  input.onkeydown = (event) => {
    if (
      !event.isTrusted ||
      event.isComposing ||
      !panel.isConnected ||
      configuring ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      panel.closest?.('[hidden]') ||
      !focused()
    )
      return
    const { key } = event
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (!rows.length) return
      event.preventDefault?.()
      const next =
        key === 'ArrowDown' ? selected + 1 : selected < 0 ? rows.length - 1 : selected - 1
      select((next + rows.length) % rows.length)
      if (!searching && !opening) poll()
    } else if (key === 'Enter' && !event.repeat) {
      event.preventDefault?.()
      if (searching) return
      if (selected >= 0) void open(event, selected, version)
      else if (!rows.length && !indexing) void search()
    }
  }

  async function change(operation, trigger, destination = input) {
    if (configuring || opening || !panel.isConnected) return
    configuring = true
    clearResults()
    status.textContent = '正在更新…'
    try {
      await operation()
    } catch (e) {
      if (panel.isConnected) error(e)
    } finally {
      configuring = false
      if (trigger && panel.isConnected) {
        const active = panel.getRootNode?.().activeElement
        if (!active || active === trigger || active === document.body) destination.focus?.()
      }
      await search(true)
    }
  }

  function directories(label, request) {
    const group = el('div', '', 'launcher-folders')
    const add = button('添加' + label, (trigger) => change(() => load('add'), trigger, add))
    const note = el('small', '', 'launcher-note')
    note.setAttribute('role', 'status')
    let previous
    let revision = 0
    async function load(value) {
      const current = ++revision
      const paths = await request(value)
      if (current !== revision || !panel.isConnected) return
      note.textContent =
        value === 'add' && JSON.stringify(previous) === JSON.stringify(paths)
          ? label + '未变更'
          : ''
      previous = paths
      group.replaceChildren()
      paths.forEach((path, index) => {
        const row = el('div', '', 'launcher-folder')
        const remove = button('移除', (trigger) => change(() => load(index), trigger, add))
        remove.setAttribute?.('aria-label', '移除' + label + ' ' + path)
        row.append(el('span', path), remove)
        group.append(row)
      })
    }
    settings.append(add, note, group)
    void load().catch((e) => {
      if (panel.isConnected) error(e)
    })
  }

  if (api.launcherRefresh)
    header.append(button('刷新应用列表', (trigger) => change(() => api.launcherRefresh(), trigger)))
  settings.append(el('summary', '搜索范围'))
  if (api.launcherPrograms) {
    settings.append(
      el(
        'p',
        '自动查找开始菜单、桌面、下载和任务栏的快捷方式，以及 Windows 注册应用和常见安装目录。便携版软件可添加所在的可信目录，后续新增的程序会自动更新。',
      ),
    )
    directories('软件目录', api.launcherPrograms)
  }
  settings.append(el('p', '普通文件和带参数的快捷方式仅定位，不会直接运行。'))
  directories('文件目录', api.launcherRoots)
  panel.append(header, input, status, list, settings)
  input.focus()
  void search()
}
