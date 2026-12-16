import { el, field, choice } from './ui-dom.js'

const stem = (name) => name.replace(/\.[^.]+$/, '').toLowerCase()
function previewTable(rows) {
  const table = el('div', '', 'rename-table')
  table.setAttribute('role', 'table')
  table.setAttribute('aria-label', '改名预览')
  function append(from, to, issue, unchanged, header = false) {
    const line = el('div')
    line.setAttribute('role', 'row')
    for (const text of [from, to]) {
      const cell = el('span', text)
      cell.setAttribute('role', header ? 'columnheader' : 'cell')
      cell.dir = 'auto'
      line.append(cell)
    }
    if (issue || unchanged) {
      const note = el('small', issue || '名称不变，跳过')
      if (issue) note.className = 'kit-failure'
      line.append(note)
    }
    table.append(line)
  }
  append('原文件名', '新文件名', '', false, true)
  for (const row of rows) append(row.from, row.to, row.issue, row.unchanged)
  return table
}

export function renameView({
  panel,
  picker,
  out,
  files,
  paired,
  api,
  notice,
  error,
  onLock,
  onSuccess,
}) {
  const images = files.filter((f) => f.type.startsWith('image/'))
  const texts = files.filter((f) => f.type === 'text/plain')
  const description = paired
    ? '选择图片和 TXT 或 MD 文件。同名文件会自动配对，每组共用一个编号。'
    : '按选择顺序编号，保留扩展名。预览并确认后才会改动原文件。'
  const summary = el('small', '', 'kit-hint')
  summary.textContent = files.length
    ? '已选 ' +
      files.length +
      ' 个文件 · ' +
      files
        .slice(0, 3)
        .map((f) => f.name)
        .join(' · ') +
      (files.length > 3 ? ' …' : '')
    : description
  const options = el('div', '', 'kit-options rename-options')
  const prefix = field(options, '新名称前缀', paired ? '图片' : '文件')
  const start = field(options, '起始编号', '1', 'number')
  const digits = field(options, '编号位数', '3', 'number')
  prefix.maxLength = 140
  Object.assign(start, { min: '0', max: '999999', step: '1' })
  Object.assign(digits, { min: '1', max: '6', step: '1' })
  panel.append(summary, options)
  const matches = new Map()
  if (paired && images.length && texts.length) {
    const pairs = el('div', '', 'rename-pairs')
    const choices = [['', '请选择提示词'], ...texts.map((f) => [f.id, f.name])]
    for (const image of images) {
      const name = image.name + ' 的提示词'
      const label = el('label', name)
      const select = choice(name, choices, api.mountChoice)
      const exact = texts.filter((t) => stem(t.name) === stem(image.name))
      if (exact.length === 1) select.set({ value: exact[0].id })
      label.append(select)
      pairs.append(label)
      matches.set(image.id, select)
    }
    panel.append(pairs)
  }

  const hint = el('small', '', 'kit-hint')
  hint.setAttribute('role', 'status')
  const actions = el('div', '', 'kit-actions')
  const preview = el('button', '预览名称')
  const apply = el('button', '确认重命名', 'kit-primary')
  actions.append(preview, apply)
  panel.append(hint, out, actions)
  let version = 0,
    token,
    applying = false
  function problem() {
    if (!prefix.value.trim()) return '请填写名称前缀'
    if (!Number.isInteger(start.valueAsNumber) || !start.validity.valid)
      return '起始编号须为 0 至 999999 的整数'
    if (!Number.isInteger(digits.valueAsNumber) || !digits.validity.valid)
      return '编号位数须为 1 至 6 的整数'
    if (!paired || !files.length) return ''
    if (images.length !== texts.length || images.length * 2 !== files.length)
      return (
        '已选 ' +
        images.length +
        ' 张图片、' +
        texts.length +
        ' 份文本，请各选相同数量，仅保留图片和文本。'
      )
    const ids = [...matches.values()].map((select) => select.value)
    if (ids.includes('')) return '请为每张图片选择一份提示词'
    if (new Set(ids).size !== ids.length) return '同一份提示词不能配给多张图片'
    return ''
  }
  function invalidate() {
    version++
    token = undefined
    apply.disabled = true
    out.replaceChildren()
    const reason = problem()
    preview.disabled = applying || !files.length || !!reason
    hint.dataset.invalid = String(!!reason)
    hint.textContent =
      reason ||
      '示例 · ' +
        prefix.value +
        '-' +
        String(start.valueAsNumber).padStart(digits.valueAsNumber, '0') +
        (files.length ? files[0].name.match(/\.[^.]+$/)?.[0] || '' : '.png')
  }
  function resetMessage() {
    delete notice.dataset.error
    notice.textContent = ''
  }
  for (const input of [start, digits, prefix, ...matches.values()])
    input.oninput = () => {
      resetMessage()
      invalidate()
    }
  preview.onclick = async () => {
    resetMessage()
    invalidate()
    if (preview.disabled) return
    const revision = version
    preview.disabled = true
    hint.textContent = '正在检查文件和重名冲突…'
    try {
      const next = await api.planRename({
        prefix: prefix.value,
        start: start.valueAsNumber,
        digits: digits.valueAsNumber,
        ...(paired
          ? { pairs: [...matches].map(([id, select]) => [id, select.value]) }
          : { ids: files.map((f) => f.id) }),
      })
      if (revision !== version || !panel.isConnected) return
      const conflicts = next.rows.filter((r) => r.issue).length
      const skipped = next.rows.filter((r) => r.unchanged).length
      const count = next.rows.length - skipped
      hint.dataset.invalid = String(conflicts > 0)
      hint.textContent = conflicts
        ? conflicts + ' 个名称冲突，请调整前缀或起始编号'
        : '将重命名 ' + count + ' 个文件' + (skipped ? ' · 跳过 ' + skipped + ' 个' : '')
      out.replaceChildren(previewTable(next.rows))
      if (!conflicts && count) {
        token = next.token
        apply.disabled = false
      }
    } catch (e) {
      if (revision === version && panel.isConnected) {
        invalidate()
        error(e)
      }
    } finally {
      if (revision === version) preview.disabled = false
    }
  }
  function lock(locked) {
    applying = locked
    onLock(locked)
    for (const input of [prefix, start, digits, preview, picker]) input.disabled = locked
    for (const select of matches.values()) select.set({ disabled: locked })
  }
  apply.onclick = async () => {
    if (!token || applying) return
    resetMessage()
    apply.disabled = true
    lock(true)
    hint.textContent = '正在重命名，请等待完成…'
    const request = token
    token = undefined
    try {
      const message = await api.applyRename(request)
      if (panel.isConnected) {
        onLock(false)
        onSuccess(message)
      }
    } catch (e) {
      if (!panel.isConnected) return
      lock(false)
      hint.textContent = '未能完成改名，请检查文件并重新预览'
      hint.dataset.invalid = 'true'
      error(e)
    }
  }
  invalidate()
}
