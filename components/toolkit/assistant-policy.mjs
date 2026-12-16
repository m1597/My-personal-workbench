export function translationAllowed(cfg, s) {
  return s.kind === 'result' && s.tool === 'selection'
    ? cfg.selection.enabled
    : cfg.translate.enabled
}
export async function dispatchAsk(cfg, s, v, send) {
  if (s.tool === 'selection' && !cfg.selection.enabled) throw Error('请先启用划词助手')
  const translating = v?.mode === 'translate' && s.tool !== 'selection'
  if (translating && !translationAllowed(cfg, s)) throw Error('请先启用截图翻译')
  if (s.busy) throw Error('请等待当前回答')
  if (translating) s.translating = true
  try {
    return await send(s, v)
  } finally {
    if (translating) s.translating = false
  }
}

function actionError(code) {
  if (code === 'INDEX_UNAVAILABLE') return Error('无法读取固定动作索引')
  if (code === 'ACTION_NOT_FOUND') return Error('该固定动作已不存在，请重新打开工具')
  if (code === 'FILE_UNAVAILABLE') return Error('无法读取固定动作原文，请检查文件是否可用')
  return Error('固定动作暂时不可用')
}

export function installAssistantHandlers({
  handle,
  reader,
  config,
  selected,
  displayFor,
  showResult,
  connections,
  readSelectionOrOcr,
  translateImage,
  complete,
}) {
  handle('actions', ['screen', 'result'], async (s) => {
    const result = await reader?.listActions()
    if (result && !result.ok) throw actionError(result.error)
    return (result?.actions || []).filter(
      (a) => s.kind === 'screen' || s.image || a.inputType === 'text',
    )
  })
  async function ask(s, v) {
    if (s.busy) throw Error('请等待当前回答')
    s.busy = true
    try {
      let prompt = v?.question?.trim(),
        mode = v?.mode
      if (!['translate', 'explain', 'question', 'follow', 'custom'].includes(mode))
        throw Error('无效动作')
      let image = !!s.image && mode !== 'translate'
      if (mode === 'custom') {
        const r = await reader?.resolveAction(v.id)
        if (!r?.ok) throw actionError(r?.error)
        prompt = r.action.template
        image = r.action.inputType === 'image'
        if (image && !s.image) throw Error('动作需要图片')
      }
      if (mode === 'translate') prompt = '请将选区原文翻译为简体中文。'
      if (mode === 'explain') prompt = '请用简体中文解释选区内容。'
      if (!prompt || prompt.length > 120000) throw Error('请输入问题或缩短提示词')
      const follow = mode === 'follow' && s.history.length
      const route = follow ? s.route : image ? 'vision' : 'translation'
      const service = await connections.resolve(route)
      s.abort.signal.throwIfAborted()
      if (mode === 'translate' && s.image) {
        let blocks
        try {
          blocks = await translateImage(selected(s), service, s.abort.signal)
        } catch (error) {
          if (/HTTP (401|403)\b/.test(error.message))
            throw Error('TOOLKIT_CONFIG_translation ' + error.message)
          throw error
        }
        const original = blocks.map((b) => b.text).join('\n')
        const translated = blocks.map((b) => b.zh).join('\n')
        s.history = [
          { role: 'user', content: original },
          { role: 'assistant', content: translated },
        ]
        s.route = 'translation'
        return { blocks }
      }
      const history = follow ? s.history : []
      let content = prompt
      if (!follow) {
        if (image)
          content = [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: selected(s).toDataURL() } },
          ]
        else {
          s.text ??= await readSelectionOrOcr(selected(s).toPNG(), undefined, s.abort.signal)
          content = `${prompt}\n\n${s.text}`
        }
      }
      s.abort.signal.throwIfAborted()
      const messages = [...history, { role: 'user', content }]
      const answer = await complete(service, service.key, messages, s.abort.signal).catch(
        (error) => {
          if (/HTTP (401|403)\b/.test(error.message))
            throw Error('TOOLKIT_CONFIG_' + route + ' ' + error.message)
          throw error
        },
      )
      s.route = route
      s.history = [...messages, { role: 'assistant', content: answer }]
      return answer
    } finally {
      s.busy = false
    }
  }
  handle('ask', ['screen', 'result'], (s, v) => dispatchAsk(config(), s, v, answerRequest))
  function answerRequest(s, v) {
    if (s.kind === 'screen') {
      showResult(
        { tool: v?.mode === 'translate' ? 'translate' : s.tool, image: selected(s), initial: v },
        displayFor(s),
        s.hosted,
      )
      s.win.close()
      return
    }
    return ask(s, v)
  }
  handle('initial', ['result'], (s) => {
    const value = s.initial
    s.initial = null
    return value
  })
}
