import { createBackButton, createSettingsGear, createSettingsShell } from './settings-shell.js'
import { el, feedback } from './ui-dom.js'
import { createToolBrowser } from './tool-browser.js'
import { clipboardView } from './clipboard-view.js'
import { diffView } from './diff-view.js'
import { renameView } from './rename-view.js'
import { imageTools } from './image-tools.js'
import { toolkitHelp } from './toolkit-help.js'
export { toolkitHome, glyph, makeCanvas }
/* Local toolkit pages use opaque file IDs returned by the native picker. */
const glyphs = {
  preview: 'M2 12Q12 -3 22 12Q12 27 2 12Z M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0',
  clipHistory:
    'M6 4h-2v17h7 M14 4h3v4 M7 2h6v4H7z M22 16a5 5 0 1 1-10 0a5 5 0 1 1 10 0 M17 13v3l2 1',
  qr: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M6 6h1v1H6z M17 6h1v1h-1z M6 17h1v1H6z M14 14h3v3h4v4h-3 M14 18v3 M21 13v1',
  launcher: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6',
  owners: 'M4 4h10l5 5v5M4 4v16h7M14 4v6h5M16 14a3 3 0 1 0 .1 0M18 19l3 3',
  highlight: 'M5 10a7 7 0 0 1 14 0v4a7 7 0 0 1-14 0z M12 3v8 M5 11h14',
  topmost: 'M7 3h10l-2 7 4 4H5l4-4z M12 14v7',
  toolkit: 'M3 8h18v12H3z M8 8V5h8v3 M3 12h18 M9 11v3m6-3v3',
  color: 'M15 3l6 6-2 2-2-2-9 9-4 1 1-4 9-9-1-1z',
  capture: 'M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5 M10 8l7 6-4 1-2 4z',
  selection: 'M6 4h12m-6 0v16m-6 0h12',
  settings:
    'M9 3h6l.6 2.6 2.5 1.4 2.4-.8 2 4-2 1.7v2.4l2 1.7-2 4-2.4-.8-2.5 1.4L15 23H9l-.6-2.4-2.5-1.4-2.4.8-2-4 2-1.7v-2.4l-2-1.7 2-4 2.4.8 2.5-1.4z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  annotate: 'M4 16L16 4l4 4L8 20H4z M14 6l4 4',
  compare: 'M2 5h12v12H2z M16 8h6v13H9v-2',
  album: 'M3 3h18v8H3z M3 14h18v7H3z M5 9l3-3 4 4',
  compress: 'M3 3l6 6m-5 0h5V4m12 17l-6-6m0 5v-5h5',
  clipboard: 'M7 5H4v16h16V5h-3 M8 3h8v4H8z M8 12h8m-8 4h6',
  diff: 'M3 7h8m-4-4v8m6 6h8',
  rename: 'M3 6h12m-12 6h7m-6 5h4m3 2l2-5 6-6 3 3-7 6z',
  resize: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6 M7 17l9-9m-5 0h5v5',
  pairs: 'M2 5h8v6H2z M14 13h8v6h-8z M13 6h5v4M6 14v4h5',
  convert: 'M3 3h8l3 4v4M3 3v18h7m2-5h9m-4-4l4 4-4 4',
  cancel: 'M5 5l14 14m0-14L5 19',
  copy: 'M3 4h12v3M7 8h13v13H7z',
  save: 'M3 3h15l3 3v15H3z M7 3v6h9V3 M7 21v-8h10v8',
  pin: 'M7 3h10l-2 7 4 4H5l4-4z M12 14v7',
  translate: 'M2 6h11m-6-3v3m4 0q-1 7-8 10m1-7l6 6m4 5l4-11 4 11m-7-3h6',
  ask: 'M3 4h18v13H9l-5 4v-4H3z M8 10h8',
  ocr: 'M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5 M8 8h8m-4 0v9',
}
function glyph(name) {
  const ns = 'http://www.w3.org/2000/svg',
    svg = document.createElementNS(ns, 'svg'),
    p = document.createElementNS(ns, 'path')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', 'tool-glyph')
  p.setAttribute('d', glyphs[name] || glyphs.toolkit)
  svg.append(p)
  return svg
}
function makeCanvas(w, h) {
  if (!w || !h || w * h > 40000000 || w > 32760 || h > 32760)
    throw Error('图片尺寸过大，请缩小输入或改用 PDF')
  const c = el('canvas')
  c.width = w
  c.height = h
  return c
}
function toolkitHome(s, { ensureControls, api, root, notice, error, button, settingsContents }) {
  async function loadImage(id) {
    const img = new Image()
    img.src = await api.readImage(id)
    await img.decode()
    return img
  }
  async function exportTo(fn) {
    const batch = await api.chooseOutput()
    if (!batch) return
    try {
      return await fn(batch)
    } finally {
      await api.finishOutput(batch)
    }
  }

  const toolNames = Object.fromEntries(s.catalog.map(([id, name, detail]) => [id, [name, detail]]))
  let files = [],
    active = '',
    generation = 0,
    navigation = 0,
    renaming = false
  const head = el('div', '', 'home-title'),
    gear = createSettingsGear({ label: '设置', onClick: () => void settingsPage().catch(error) })
  const readShortcuts = async () =>
    api.shortcutSettings ? api.shortcutSettings() : (await api.state()).settings
  const help = toolkitHelp(root, readShortcuts)
  const actions = el('div', '', 'toolkit-title-actions')
  actions.append(gear, help.entry())
  const finder = createToolBrowser(glyph)
  const heading = el('div', '', 'kit-heading')
  const scroller = () => root.getRootNode().host ?? document.scrollingElement
  let previousScroll = 0
  const back = createBackButton(() => {
    if (renaming) return
    navigation++
    const last = active
    notice.textContent = ''
    files = []
    active = ''
    draw()
    const trigger = surface.querySelector('button[data-tool="' + last + '"]')
    if (trigger && !trigger.closest('[hidden]')) trigger.focus({ preventScroll: true })
    scroller().scrollTop = previousScroll
  })
  heading.append(back, el('h1', '工具集'))
  head.append(heading, finder.search, actions)
  function lockRename(locked) {
    renaming = locked
    if (locked) navigation++
    for (const button of [back, ...actions.querySelectorAll('button')]) button.disabled = locked
    if (locked) root.dataset.renaming = 'true'
    else delete root.dataset.renaming
  }
  const shortcuts = (event) => {
    if (active || head.hidden || root.dataset.help || event.isComposing || event.defaultPrevented)
      return
    if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      event.stopPropagation()
      finder.focus()
    }
  }
  const eventTarget = root.getRootNode().host ? root : window
  eventTarget.addEventListener('keydown', shortcuts)
  const surface = el('div', '', 'tools-surface'),
    settingsBox = el('div')
  settingsBox.hidden = true
  root.append(head, notice, surface, settingsBox)
  notice.textContent = s.notice
  async function reflectAvailability(values) {
    const settings = values ?? (await readShortcuts())
    if (active && settings[active]?.enabled === false) {
      if (!renaming) select('')
      return
    }
    const hint = surface.querySelector('.tool-row[data-tool="selection"] small')
    if (hint) {
      const selection = settings.selection
      const key = selection.activeKey ?? selection.key
      hint.textContent = !selection.enabled
        ? '划词助手已停用'
        : key
          ? '选中文字后按 ' + key.replace(/^Control\+/i, 'Ctrl+')
          : selection.key
            ? '快捷键未生效，请重新设置'
            : '未绑定，可延时读取选区'
    }
    for (const action of surface.querySelectorAll('button[data-tool]')) {
      action.disabled = settings[action.dataset.tool]?.enabled === false
      action.title = action.disabled ? '已停用，可在设置中启用' : action.textContent
    }
  }
  api.onAvailability?.(({ settings }) => {
    void reflectAvailability(settings).catch(error)
  })
  api.onHistoryChange?.(() => {
    if (active === 'clipHistory' && !surface.hidden)
      surface.querySelector('.tool-page')?.dispatchEvent(new Event('history-change'))
  })
  let refreshShortcuts, selectCategory
  async function settingsPage(category) {
    if (renaming) return
    navigation++
    help.close()
    surface.hidden = true
    settingsBox.hidden = false
    head.hidden = true
    notice.hidden = true
    if (refreshShortcuts) await refreshShortcuts()
    if (!settingsBox.childElementCount) {
      let activeCategory = 'keys'
      const shell = createSettingsShell({
        title: '工具集设置',
        categories: [
          { id: 'keys', name: '快捷键' },
          { id: 'api', name: 'API 与模型' },
        ],
        active: 'keys',
        onSelect: showCategory,
        onBack: () => {
          notice.textContent = ''
          notice.hidden = false
          settingsBox.hidden = true
          head.hidden = false
          surface.hidden = false
          void reflectAvailability().catch(error)
        },
      })
      selectCategory = (id) => {
        shell.select(id)
        showCategory(id)
      }
      const panels = el('div')
      function showCategory(id) {
        activeCategory = id
        for (const box of panels.children)
          box.hidden = (id === 'api') !== box.classList.contains('connections')
      }
      shell.element.querySelector('header').append(help.entry())
      settingsBox.append(shell.element)
      const settingsFeedback = feedback()
      shell.content.append(settingsFeedback.notice, panels)
      try {
        await ensureControls?.()
        const values = await readShortcuts()
        if (!panels.isConnected) return
        refreshShortcuts = settingsContents(values, panels, {
          api,
          ...settingsFeedback,
          catalog: s.catalog,
          onShortcutsChanged: (values) => void reflectAvailability(values).catch(error),
        })
        api.onSettingsTarget?.((route) => {
          if (route) {
            shell.select('api')
            showCategory('api')
          }
        })
        const route = await api.settingsTarget?.()
        shell.select(route ? 'api' : activeCategory)
        showCategory(route ? 'api' : activeCategory)
      } catch (e) {
        settingsBox.replaceChildren()
        notice.hidden = false
        settingsBox.hidden = true
        head.hidden = false
        surface.hidden = false
        throw e
      }
    }
    if (category === 'keys') selectCategory?.('keys')
  }
  api.onSettingsTarget?.(() => settingsPage())
  void api.settingsTarget?.().then((route) => {
    if (route) settingsPage()
  })
  const images = () => files.filter((f) => f.type.startsWith('image/'))
  function select(id, chosen = []) {
    if (renaming) return
    navigation++
    files = chosen
    notice.textContent = ''
    if (!active && id) previousScroll = scroller().scrollTop
    active = id
    draw()
    if (id) scroller().scrollTop = 0
  }
  function tile(title, sub, icon, label, fn) {
    const item = el('div', '', 'tool-row'),
      badge = el('span', '', 'badge ' + icon),
      text = el('div', '', 'tool-text')
    item.dataset.tool = icon
    badge.title = title
    badge.setAttribute('role', 'img')
    badge.setAttribute('aria-label', title)
    badge.append(glyph(icon))
    text.append(el('strong', title), el('small', sub))
    const action = button(label, fn)
    action.dataset.tool = icon
    item.append(badge, text, action)
    if (icon === 'selection') item.append(button('设置快捷键', () => settingsPage('keys')))
    if (icon === 'capture') {
      const translate = button('截图翻译', () => api.capture('translate'))
      translate.dataset.tool = 'translate'
      item.append(translate)
    }
    return item
  }
  async function pick() {
    if (renaming) return
    const turn = ++navigation
    try {
      const chosen = await api.chooseFiles(active || undefined)
      if (chosen && turn === navigation && surface.isConnected) {
        files = chosen
        draw()
      }
    } catch (e) {
      if (turn === navigation && surface.isConnected) throw e
    }
  }
  let releasePage
  function draw() {
    releasePage?.()
    releasePage = undefined
    const current = ++generation
    finder.detach()
    back.hidden = !active
    finder.search.hidden = Boolean(active)
    surface.replaceChildren()
    if (!active) {
      const primary = el('section', '', 'primary-tools')
      primary.append(
        tile('屏幕截图', '框选后可复制、贴图或提取文字', 'capture', '截图', () => api.capture()),
        tile('划词助手', '读取快捷键…', 'selection', '3 秒后读取', async () => {
          await api.runTool('selection')
          notice.textContent = '请在 3 秒内切换到已划词的窗口'
        }),
        tile('屏幕取色', '点选屏幕像素，复制十六进制色值', 'color', '开始取色', () =>
          api.capture('color'),
        ),
      )
      for (const id of ['qr', 'rename']) {
        if (toolNames[id])
          primary.append(
            tile(...toolNames[id], id, id === 'qr' ? '识别' : '重命名', () => openTarget(id)),
          )
      }
      primary.append(
        tile(
          '窗口置顶',
          '3 秒内切到目标窗口，再次操作取消置顶',
          'topmost',
          '切换置顶',
          async () => {
            await api.runTool('topmost')
            notice.textContent = '请在 3 秒内切换窗口'
          },
        ),
      )
      primary.append(
        tile(
          '鼠标点击高亮',
          '左右键点击显示短暂光圈，再次操作停止',
          'highlight',
          '切换高亮',
          async () => {
            const state = await api.runTool('highlight')
            notice.textContent =
              (state?.highlight?.running ?? state) ? '点击高亮已开启' : '点击高亮已停止'
          },
        ),
      )
      primary.append(
        tile('文件占用查询', '只读查看正在使用文件的进程', 'owners', '查询', () =>
          api.runTool('owners'),
        ),
      )
      primary.append(
        tile('快速启动', '启动应用或定位指定目录中的文件', 'launcher', '搜索', () =>
          api.runTool('launcher'),
        ),
      )
      primary.append(
        tile('快速预览', '在资源管理器选中文件，按空格查看', 'preview', '预览', () =>
          api.runTool('preview'),
        ),
        tile('剪贴板历史', '手动开启后，搜索和复用最近复制的文本', 'clipHistory', '查看', () =>
          api.runTool('clipHistory'),
        ),
      )
      const batch = el('section', '', 'primary-tools')
      for (const [id, name, detail] of s.catalog)
        if (id !== 'rename' && id !== 'qr')
          batch.append(tile(name, detail, id, '打开', () => openTarget(id)))
      surface.append(primary, el('h2', '本地工具', 'tools-heading'), batch)
      finder.mount(surface)
      void reflectAvailability().catch(error)
      return
    }
    const panel = el('section', '', 'tool-page'),
      out = el('div', '', 'tool-results')
    surface.append(panel)
    if (active === 'preview' || active === 'clipHistory')
      return import('./native-view.js')
        .then(({ nativeView }) => {
          if (panel.isConnected) return nativeView(active, panel, api, button, error)
        })
        .catch(error)
    if (active === 'launcher')
      return import('./launcher-view.js')
        .then(({ launcherView }) => {
          if (panel.isConnected) launcherView(panel, api, button, error)
        })
        .catch(error)
    if (active === 'owners')
      return import('./owner-view.js')
        .then(({ ownerView }) => ownerView(panel, api, button))
        .catch(error)
    const title = el('div', '', 'kit-page-title')
    title.append(el('h2', toolNames[active][0]))
    panel.append(title)
    if (active === 'qr') {
      const note = el(
        'small',
        '支持 16 MiB 以内的 PNG 或 JPEG。可按 Ctrl+V 识别剪贴板图片。只在本机处理，不会打开链接。',
        'kit-hint',
      )
      const status = el('p', '', 'kit-progress')
      status.setAttribute('role', 'status')
      const result = el('pre', '', 'qr-result')
      result.hidden = true
      const actions = el('div', '', 'kit-actions')
      actions.hidden = true
      let token
      const reset = () => {
        result.textContent = ''
        delete result.dataset.source
        actions.hidden = result.hidden = true
        token = undefined
      }
      const clear = button('清除结果', async () => {
        reset()
        status.textContent = ''
        await api.clearQr()
        file.focus()
      })
      const copy = button('复制结果', async () => {
        await api.copyQr(token)
        status.textContent = '已复制识别结果'
      })
      actions.append(copy, clear)
      const scan = async (source) => {
        file.disabled = clipboard.disabled = true
        reset()
        status.textContent = '正在识别…'
        try {
          const value = await api.scanQr(source)
          if (!panel.isConnected || current !== generation) return
          if (!value) {
            status.textContent = '已取消选择'
            return
          }
          result.textContent = value.text
          result.dataset.source = source
          token = value.id
          status.textContent =
            (source === 'clipboard' ? '剪贴板图片' : '本地图片') +
            ' · 识别到 ' +
            value.text.length +
            ' 个字符'
          actions.hidden = result.hidden = false
        } catch (e) {
          if (panel.isConnected)
            status.textContent = String(e.message || e).replace(/^.*?Error: /, '')
        } finally {
          file.disabled = clipboard.disabled = false
        }
      }
      const file = button('选择图片', () => scan('file')),
        clipboard = button('读取剪贴板图片', () => scan('clipboard'))
      const row = el('div', '', 'kit-actions')
      file.className = copy.className = 'kit-primary'
      row.append(file, clipboard)
      panel.append(row, note, status, result, actions)
      panel.addEventListener('keydown', (event) => {
        if (
          event.isComposing ||
          event.altKey ||
          event.shiftKey ||
          event.metaKey ||
          !event.ctrlKey ||
          event.key.toLowerCase() !== 'v'
        )
          return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat && !clipboard.disabled && !surface.hidden && !root.dataset.help)
          clipboard.click()
      })
      file.focus({ preventScroll: true })
      releasePage = () => {
        void api.clearQr().catch(() => {})
      }
      return
    }
    if (active === 'diff') return diffView({ panel, out, files, api, error, notice })
    if (active === 'clipboard') {
      releasePage = clipboardView({ panel, out, api, button, notice, error })
      return
    }
    const picker = button(files.length ? '重新选择文件' : '选择文件', pick)
    picker.className = 'kit-file-pick'
    title.append(picker)
    const imgs = images()
    if (['compare', 'resize', 'compress', 'convert', 'album'].includes(active)) {
      const inputs =
        active === 'convert'
          ? files.filter((f) => f.type === 'application/docx' || f.type.startsWith('image/'))
          : imgs
      const live = () => current === generation && panel.isConnected
      if (files.length > inputs.length)
        panel.append(
          el('p', '已跳过 ' + (files.length - inputs.length) + ' 个不支持的文件', 'kit-hint'),
        )
      void imageTools(
        {
          id: active,
          panel,
          out,
          button,
          glyph,
          picker,
          loadImage,
          makeCanvas,
          exportTo,
          live,
          api,
        },
        inputs,
      ).catch((e) => {
        if (live()) error(e)
      })
      return
    }
    if (active === 'pairs' || active === 'rename') {
      renameView({
        panel,
        picker,
        out,
        files,
        paired: active === 'pairs',
        api,
        notice,
        error,
        onLock: lockRename,
        onSuccess(message) {
          notice.textContent = message
          files = []
          draw()
        },
      })
    }
  }
  draw()
  let lastBatch
  async function openTarget(target) {
    if (renaming) {
      notice.textContent = '正在重命名文件，请稍后再切换工具'
      return
    }
    const batch = target && typeof target === 'object' ? target : null
    if (batch && lastBatch === batch.id) return
    const id = batch?.tool ?? target
    if (id === 'settings') return settingsPage()
    const turn = ++navigation
    const live = () => turn === navigation && surface.isConnected && !renaming
    help.close()
    settingsBox.hidden = true
    head.hidden = false
    notice.hidden = false
    notice.textContent = ''
    surface.hidden = false
    try {
      if (id === 'files') {
        select('')
        await pick()
        return
      }
      if (!toolNames[id] && !['owners', 'launcher', 'preview', 'clipHistory'].includes(id)) {
        select('')
        return
      }
      if (batch) lastBatch = batch.id
      const chosen = batch ? await api.batchInputs(batch) : []
      if (!live()) return
      const values = await readShortcuts()
      if (!live()) return
      if (values[id]?.enabled === false) throw Error('该工具已停用')
      if (id === 'pairs') await ensureControls?.()
      if (live()) select(id, chosen)
    } catch (e) {
      if (batch && lastBatch === batch.id) lastBatch = undefined
      if (live()) throw e
    }
  }
  api.onToolTarget?.((id) => void openTarget(id).catch(error))
  void api
    .toolTarget?.()
    .then((id) => {
      if (id) return openTarget(id)
    })
    .catch(error)
  return () => {
    navigation++
    releasePage?.()
    eventTarget.removeEventListener('keydown', shortcuts)
    help.dispose()
  }
}
