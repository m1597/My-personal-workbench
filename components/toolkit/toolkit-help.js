import { el } from './ui-dom.js'
import { createBackButton } from './settings-shell.js'

const topics = [
  [
    '如何把选区贴在屏幕原位？',
    'capture',
    '选「屏幕截图」一行的「截图」，拖出选区。',
    '点工具栏上的图钉，选区会留在原处并保持置顶。拖动可移位，滚轮可缩放，Esc 关闭贴图。',
  ],
  [
    '如何翻译其他应用中选中的一句话？',
    'selection',
    '在原应用中划选一句话，按当前的划词快捷键。结果窗会显示选中的原文和译文。',
    '想继续了解这句话，可点「问 AI」或输入追问。未能读取选区时，点「框选翻译」圈出文字。',
  ],
  [
    '如何框选屏幕并直接翻译？',
    'translate',
    '选「屏幕截图」一行的「截图翻译」，拖动框住文字，松手即开始翻译。',
    '已经用普通截图框选时，点选区工具栏的「翻译」即可。',
  ],
  [
    '如何对照原图查看双语？',
    null,
    '在截图翻译结果中点「双语」，原文和译文按图中的文字块对应显示。',
    '小字可放大，点文字块可看完整译文。点「原图」或「仅中文」可切换显示，沿用本次译文。',
  ],
]
const keyNames = { capture: '截图', selection: '划词', translate: '截图翻译' }

export function toolkitHelp(root, readShortcuts) {
  const panel = el('section', '', 'toolkit-help')
  panel.hidden = true
  panel.setAttribute('aria-label', '工具集帮助')
  root.append(panel)
  let opener,
    question,
    version = 0,
    scroll = []
  const visibility = new IntersectionObserver(() => {
    if (!root.checkVisibility()) close(false)
  })
  function close(restoreFocus = true) {
    if (panel.hidden) return
    visibility.disconnect()
    version++
    window.removeEventListener('focus', refresh)
    panel.hidden = true
    delete root.dataset.help
    if (restoreFocus) opener?.focus({ preventScroll: true })
    for (const [node, top] of scroll) node.scrollTop = top
  }
  function refresh() {
    if (panel.hidden || !question?.[1]) return
    const ticket = ++version
    const id = question[1],
      status = panel.querySelector('[role=status]')
    readShortcuts()
      .then((settings) => {
        if (ticket !== version) return
        const binding = settings[id]
        if (!binding) throw Error()
        status.textContent = !binding.enabled
          ? keyNames[id] + '已停用，可在「设置 → 快捷键」启用。'
          : binding.activeKey
            ? '当前快捷键　' + binding.activeKey.replace(/^Control\+/i, 'Ctrl+')
            : '当前没有生效的快捷键，可在「设置 → 快捷键」重新录制。'
      })
      .catch(() => {
        if (ticket !== version) return
        status.textContent = '未能读取当前快捷键。'
        const retry = el('button', '重试')
        retry.onclick = refresh
        status.append(retry)
      })
  }
  function render(index) {
    version++
    question = topics[index]
    panel.replaceChildren()
    const header = el('header')
    if (question)
      header.append(
        createBackButton(() => {
          render()
          panel.querySelectorAll('.help-topic')[index].focus()
        }),
      )
    const title = el('h2', question ? question[0] : '工具集帮助')
    const end = el('button', '×', 'fitbay-settings-action help-close')
    end.title = '关闭帮助'
    end.setAttribute('aria-label', end.title)
    end.onclick = () => close()
    header.append(title, end)
    panel.append(header)
    if (question) {
      const steps = el('ol')
      for (const line of question.slice(2)) steps.append(el('li', line))
      panel.append(steps)
      if (question[1]) {
        const status = el('p', '正在读取快捷键…')
        status.setAttribute('role', 'status')
        panel.append(status)
        refresh()
      }
    } else {
      for (const [i, [name]] of topics.entries()) {
        const item = el('button', name, 'help-topic')
        item.onclick = () => render(i)
        panel.append(item)
      }
    }
    title.tabIndex = -1
    title.focus({ preventScroll: true })
  }
  panel.onkeydown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
    }
  }
  return {
    close: () => close(false),
    dispose: () => {
      visibility.disconnect()
      window.removeEventListener('focus', refresh)
    },
    entry() {
      const button = el('button', '', 'fitbay-settings-action help-entry')
      const mark = el('span', '?')
      mark.setAttribute('aria-hidden', 'true')
      button.append(mark)
      button.title = '工具集帮助'
      button.setAttribute('aria-label', button.title)
      button.onclick = () => {
        opener = button
        scroll = []
        for (let node = button; node; node = node.parentElement || node.getRootNode().host)
          if (node.scrollTop) scroll.push([node, node.scrollTop])
        root.dataset.help = 'open'
        panel.hidden = false
        visibility.observe(root)
        render()
        window.addEventListener('focus', refresh)
      }
      return button
    },
  }
}
