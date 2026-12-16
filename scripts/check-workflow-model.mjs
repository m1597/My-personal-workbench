import assert from 'node:assert/strict'
import test from 'node:test'
import { runWorkflow } from '../components/workflow/engine.mjs'
import { connectError, example, restore, save, snapshot } from '../components/workflow/model.mjs'

function storage(graph) {
  let raw = JSON.stringify(graph)
  return {
    getItem: () => raw,
    setItem(_key, value) {
      raw = value
    },
  }
}

for (const [name, damage] of [
  [
    '悬空连线',
    (g) => {
      g.edges[0].target = 'missing'
    },
  ],
  [
    '重复出口',
    (g) => {
      g.edges[3].sourceHandle = 'true'
    },
  ],
  [
    '循环',
    (g) => {
      g.edges[3].target = 'edit'
    },
  ],
  [
    '无效坐标',
    (g) => {
      g.nodes[0].position.y = Infinity
    },
  ],
  [
    '节点类型为数组',
    (g) => {
      g.nodes[3].type = ['output']
    },
  ],
  [
    '输出参数为数组',
    (g) => {
      g.nodes[3].data = []
    },
  ],
  [
    '输出参数为 null',
    (g) => {
      g.nodes[4].data = null
    },
  ],
  [
    '标题非文本',
    (g) => {
      g.nodes[0].data.label = 1
    },
  ],
  [
    '条件缺少比较值',
    (g) => {
      delete g.nodes[2].data.value
    },
  ],
  [
    '超长标识',
    (g) => {
      g.edges[0].id = 'a'.repeat(257)
    },
  ],
  [
    '多余起点',
    (g) => {
      g.nodes.push({ ...g.nodes[0], id: 'other' })
    },
  ],
  [
    '节点超限',
    (g) => {
      g.nodes = Array.from({ length: 257 }, (_, i) => ({ ...g.nodes[3], id: String(i) }))
      g.edges = []
    },
  ],
]) {
  test(`损坏草稿禁止覆盖旧记录，读取时暂停自动保存 · ${name}`, () => {
    const original = example()
    original.nodes[0].data.label = '保留原稿'
    const store = storage(original)
    const broken = example()
    damage(broken)
    assert.equal(save(store, broken), false)
    assert.deepEqual(restore(store).graph, original)
    assert.equal(restore(storage(broken)).blocked, true)
  })
}

test('普通出口只兼容缺省、null、空字符串与 out，不能把假值转换为正常连线', () => {
  for (const sourceHandle of [false, 0, undefined, null, '', 'out']) {
    const graph = example()
    const edge = { ...graph.edges.shift(), sourceHandle }
    const valid = typeof sourceHandle !== 'boolean' && typeof sourceHandle !== 'number'
    assert.equal(connectError(graph, edge) === '', valid)
    graph.edges.unshift(edge)
    assert.equal(runWorkflow(snapshot(graph)).ok, valid)
    assert.equal(!restore(storage(graph)).blocked, valid)
    assert.equal(save(storage(), graph), valid)
  }
})

test('重命名、移动和变更分支不污染旧快照，重名节点仍按标识执行', () => {
  const graph = example()
  const before = snapshot(graph)
  for (const node of graph.nodes) node.data.label = '重复名称'
  graph.nodes[0].position.x += 100
  graph.nodes[0].data.text = '整理'
  graph.edges.reverse()
  assert.deepEqual(before, example())
  const store = storage()
  assert.ok(save(store, graph))
  const loaded = restore(store).graph
  assert.deepEqual(loaded, graph)
  assert.equal(runWorkflow(loaded).steps.at(-1).id, 'no')
})

test('兼容省略可选标题和无参数值的草稿，条件只保留自身字段', () => {
  const graph = example()
  delete graph.nodes[0].data.label
  graph.nodes[1].data = { operation: 'trim' }
  graph.nodes[2].data = { operator: 'notEmpty', operation: 'prefix' }
  const loaded = restore(storage(graph))
  assert.ok(!loaded.blocked)
  assert.equal(loaded.graph.nodes[0].data.label, '手动触发')
  assert.equal(loaded.graph.nodes[1].data.value, '')
  assert.equal(loaded.graph.nodes[2].data.operation, undefined)
  assert.deepEqual(runWorkflow(loaded.graph), runWorkflow(graph))
})

test('允许空白、未接完和暂时超出试跑文本限制的草稿，断开的子图也检查循环', () => {
  const store = storage()
  const graph = example()
  graph.nodes.shift()
  graph.edges.shift()
  graph.edges.pop()
  graph.nodes[0].data.value = 'x'.repeat(65537)
  for (const draft of [{ nodes: [], edges: [] }, graph]) {
    assert.ok(save(store, draft))
    assert.deepEqual(restore(store).graph, draft)
    assert.equal(runWorkflow(draft).ok, false)
  }
  graph.edges.push({ id: 'loop', source: 'if', target: 'edit', sourceHandle: 'false' })
  assert.equal(save(store, graph), false)
  assert.ok(restore(storage(graph)).blocked)
})

test('没有布局信息的纯执行图仍可生成快照，不能当作可恢复的画布保存', () => {
  const graph = example()
  for (const n of graph.nodes) delete n.position
  assert.deepEqual(runWorkflow(snapshot(graph)), runWorkflow(graph))
  assert.equal(save(storage(), graph), false)
})

test('两层条件的三个出口汇入同一处理节点，重载后每次只走一个分支', () => {
  const graph = example()
  const [start, edit, first, yes] = graph.nodes
  edit.data.operation = 'trim'
  const second = {
    ...first,
    id: 'second',
    data: { operator: 'equals', value: '整理', label: '条件分支' },
  }
  const merge = { ...edit, id: 'merge', data: { operation: 'suffix', value: '!', label: '汇合' } }
  graph.nodes = [yes, second, merge, first, edit, start]
  graph.edges = [
    ...graph.edges.slice(0, 2),
    { id: 'a', source: first.id, target: merge.id, sourceHandle: 'true' },
    { id: 'b', source: first.id, target: second.id, sourceHandle: 'false' },
    { id: 'c', source: second.id, target: merge.id, sourceHandle: 'true' },
    { id: 'd', source: second.id, target: merge.id, sourceHandle: 'false' },
    { id: 'e', source: merge.id, target: yes.id },
  ].reverse()
  for (const [text, paths] of [
    ['发布', ['true']],
    ['整理', ['false', 'true']],
    ['其他', ['false', 'false']],
  ]) {
    start.data.text = ` ${text} `
    const store = storage()
    assert.ok(save(store, graph))
    const loaded = restore(store)
    assert.ok(!loaded.blocked)
    const report = runWorkflow(loaded.graph)
    assert.equal(report.ok, true)
    assert.deepEqual(
      report.steps.flatMap((step) => (step.branch ? [step.branch] : [])),
      paths,
    )
    assert.equal(report.steps.filter((step) => step.id === 'merge').length, 1)
    assert.equal(report.steps.at(-1).output, `${text}!`)
  }
})

test('256 个节点逆序加载，连续合流不重复运行，超出上限保留旧稿', () => {
  const {
    nodes: [start, , condition, output],
  } = example()
  const nodes = [
    start,
    ...Array.from({ length: 254 }, (_, i) => ({ ...condition, id: `if-${i}` })),
    output,
  ]
  const edges = nodes.slice(0, -1).flatMap(({ id }, i) =>
    (i === 0 ? ['out'] : ['true', 'false']).map((sourceHandle) => ({
      id: `${id}-${sourceHandle}`,
      source: id,
      target: nodes[i + 1].id,
      sourceHandle,
    })),
  )
  const graph = { nodes: nodes.reverse(), edges: edges.reverse() }
  const store = storage()
  assert.ok(save(store, graph))
  const result = runWorkflow(restore(store).graph)
  assert.equal(result.ok, true)
  assert.equal(result.steps.length, 256)
  assert.equal(result.steps.at(-1).id, output.id)
  assert.equal(save(store, { nodes: [...nodes, { ...output, id: 'extra' }], edges }), false)
  assert.deepEqual(restore(store).graph, graph)
})
