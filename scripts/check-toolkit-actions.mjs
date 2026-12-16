import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as policy from '../components/toolkit/assistant-policy.mjs'
import { createPromptActionReader } from '../examples/component-host/prompt-actions.mjs'

test('工具集不探测旧编辑器、登记项或安装状态', async () => {
  for (const file of ['main.mjs', 'assistant-policy.mjs']) {
    const source = await readFile(new URL('../components/toolkit/' + file, import.meta.url), 'utf8')
    assert.equal(
      /installed\s*:|registeredProduct\(['"]prompts|prompts\/component\.json|COMPONENT_ABSENT|提示词仓库未安装/.test(
        source,
      ),
      false,
      file,
    )
  }
})

test('保留动作支持图片、截图 OCR 和划词，只读原文且失效时不调用服务', async (t) => {
  const profile = await mkdtemp(path.join(tmpdir(), 'fitbay-retained-'))
  t.after(() => rm(profile, { force: true, recursive: true }))
  const folder = path.join(profile, 'prompt-library')
  const index = path.join(folder, 'actions.json')
  const text = path.join(profile, 'text.md')
  const settings = path.join(profile, 'settings.json')
  await mkdir(folder)
  const actions = [
    { id: 'old-image', displayName: '旧图像动作', inputType: 'image' },
    { id: 'old-text', displayName: '旧文字动作', inputType: 'text' },
  ]
  const original = JSON.stringify(
    actions.map((a) => ({ ...a, root: profile, relative: a.inputType + '.md' })),
  )
  await writeFile(index, original)
  await writeFile(text, '旧原文')
  await writeFile(path.join(profile, 'image.md'), '分析图像')
  await writeFile(settings, '{}')
  const handlers = {},
    requests = [],
    routes = []
  const state = (values) => ({
    kind: 'result',
    abort: new AbortController(),
    history: [],
    ...values,
  })
  let result
  const selection = state({ tool: 'selection', text: '划词原文' })
  policy.installAssistantHandlers({
    handle: (name, kinds, fn) => {
      assert.deepEqual(kinds, name === 'initial' ? ['result'] : ['screen', 'result'])
      handlers[name] = fn
    },
    reader: createPromptActionReader({ profile }),
    config: () => ({ selection: { enabled: true }, translate: { enabled: true } }),
    selected: (s) => s.image,
    displayFor: () => ({}),
    showResult: (data) => {
      result = state(data)
    },
    connections: {
      resolve: async (route) => {
        routes.push(route)
        return {}
      },
    },
    readSelectionOrOcr: async (bytes) => {
      assert.equal(bytes.toString(), 'fixture')
      return '截图文字'
    },
    complete: async (_, _key, messages) => {
      requests.push(messages[0].content)
      return '回答'
    },
  })
  const run = (id) => handlers.ask(selection, { mode: 'custom', id })
  assert.deepEqual(await handlers.actions(selection), [actions[1]])
  await writeFile(text, '最新指令')
  for (const { id } of actions) {
    let closed = false
    const screen = state({
      kind: 'screen',
      tool: 'capture',
      image: { toDataURL: () => 'data:image/png;base64,AA==', toPNG: () => Buffer.from('fixture') },
      win: {
        close() {
          closed = true
        },
      },
    })
    assert.deepEqual(await handlers.actions(screen), actions)
    await handlers.ask(screen, { mode: 'custom', id })
    assert(closed)
    await handlers.ask(result, handlers.initial(result))
  }
  await run('old-text')
  assert.deepEqual(requests, [
    [
      { type: 'text', text: '分析图像' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } },
    ],
    '最新指令\n\n截图文字',
    '最新指令\n\n划词原文',
  ])
  assert.equal(await readFile(index, 'utf8'), original)
  assert.equal(await readFile(settings, 'utf8'), '{}')
  assert.equal(await readFile(text, 'utf8'), '最新指令')
  await assert.rejects(run('old-image'), /图片/)
  await rm(text)
  await assert.rejects(run('old-text'), /原文/)
  await writeFile(index, '{')
  await assert.rejects(handlers.actions(selection), /索引/)
  await rm(index)
  assert.deepEqual(await handlers.actions(selection), [])
  await assert.rejects(run('old-text'), /不存在/)
  assert.deepEqual(routes, ['vision', 'translation', 'translation'])
})

test('读取器不可用时保留普通划词问答，旧动作给出可用性提示', async () => {
  const handlers = {}
  policy.installAssistantHandlers({
    handle: (name, _kinds, fn) => {
      handlers[name] = fn
    },
    config: () => ({ selection: { enabled: true } }),
    connections: { resolve: async () => ({}) },
    complete: async () => '模拟回答',
  })
  const state = {
    kind: 'result',
    tool: 'selection',
    text: '测试',
    abort: new AbortController(),
    history: [],
  }
  assert.deepEqual(await handlers.actions(state), [])
  await assert.rejects(handlers.ask(state, { mode: 'custom', id: 'old' }), /固定动作暂时不可用/)
  assert.equal(await handlers.ask(state, { mode: 'explain' }), '模拟回答')
})
