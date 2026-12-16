import assert from 'node:assert/strict'
import test from 'node:test'
import { runWorkflow } from '../components/workflow/engine.mjs'

function example(text = ' FitBay ') {
  return {
    nodes: [
      { id: 'start', type: 'manual', data: { text } },
      { id: 'edit', type: 'transform', data: { operation: 'trim' } },
      { id: 'if', type: 'condition', data: { operator: 'contains', value: 'Bay' } },
      { id: 'yes', type: 'output', data: {} },
      { id: 'no', type: 'output', data: {} },
    ],
    edges: [
      { id: 'a', source: 'start', target: 'edit', sourceHandle: null },
      { id: 'b', source: 'edit', target: 'if', sourceHandle: 'out' },
      { id: 'c', source: 'if', target: 'yes', sourceHandle: 'true' },
      { id: 'd', source: 'if', target: 'no', sourceHandle: 'false' },
    ],
  }
}

test('从手动触发开始，只记录命中路径的输入、输出和分支，不改动画布', () => {
  const graph = example()
  graph.nodes.reverse()
  const original = structuredClone(graph)
  assert.deepEqual(runWorkflow(graph), {
    ok: true,
    steps: [
      { id: 'start', input: '', output: ' FitBay ' },
      { id: 'edit', input: ' FitBay ', output: 'FitBay' },
      { id: 'if', input: 'FitBay', output: 'FitBay', branch: 'true' },
      { id: 'yes', input: 'FitBay', output: 'FitBay' },
    ],
  })
  assert.deepEqual(graph, original)
})

for (const [operation, expected] of [
  ['prefix', '前后FitBay'],
  ['suffix', 'FitBay前后'],
  ['uppercase', 'FITBAY'],
  ['lowercase', 'fitbay'],
]) {
  test(`文本处理 ${operation} 后传入下游`, () => {
    const graph = example('FitBay')
    graph.nodes[1].data = { operation, value: '前后' }
    assert.equal(runWorkflow(graph).steps.at(-1).output, expected)
  })
}

for (const [operator, text, branch] of [
  ['equals', 'Bay', 'true'],
  ['equals', 'FitBay', 'false'],
  ['notEmpty', '  ', 'false'],
  ['notEmpty', '0', 'true'],
  ['contains', 'bay', 'false'],
]) {
  test(`${operator} 判断「${text}」走 ${branch}`, () => {
    const graph = example(text)
    graph.nodes[2].data.operator = operator
    const { steps } = runWorkflow(graph)
    assert.equal(steps[2].branch, branch)
    assert.equal(steps[3].id, branch === 'true' ? 'yes' : 'no')
  })
}

test('超长前缀切换为大写后，忽略已隐藏的前缀', () => {
  const graph = example('FitBay')
  graph.nodes[1].data = { operation: 'prefix', value: '字'.repeat(65_537) }
  assert.equal(runWorkflow(graph).nodeId, 'edit')
  graph.nodes[1].data.operation = 'uppercase'
  const result = runWorkflow(graph)
  assert.equal(result.ok, true)
  assert.equal(result.steps.at(-1).output, 'FITBAY')
})

test('包含条件切换为不为空后，忽略已隐藏的超长比较文字', () => {
  const graph = example()
  graph.nodes[2].data.value = '字'.repeat(65_537)
  assert.equal(runWorkflow(graph).nodeId, 'if')
  graph.nodes[2].data.operator = 'notEmpty'
  const result = runWorkflow(graph)
  assert.equal(result.ok, true)
  assert.equal(result.steps.at(-1).id, 'yes')
})

test('允许两个出口合流，只执行一次共同的输出', () => {
  const graph = example()
  graph.nodes.pop()
  graph.edges[3].target = 'yes'
  const result = runWorkflow(graph)
  assert.equal(result.ok, true)
  assert.deepEqual(
    result.steps.map((step) => step.id),
    ['start', 'edit', 'if', 'yes'],
  )
})

for (const [name, change, id, message] of [
  ['无起点', ({ nodes }) => nodes.shift(), undefined, /手动/],
  ['起点重复', ({ nodes }) => nodes.push({ ...nodes[0], id: 'two' }), 'two', /手动/],
  ['节点重复', ({ nodes }) => nodes.push(nodes[1]), 'edit', /重复/],
  ['连线重复', ({ edges }) => edges.push(edges[0]), 'start', /重复/],
  ['缺少否分支', ({ edges }) => edges.pop(), 'if', /否|假/],
  ['断线', ({ edges }) => edges.splice(1, 1), 'edit', /连接/],
  [
    '目标不存在',
    ({ edges }) => {
      edges[2].target = 'gone'
    },
    'if',
    /不存在/,
  ],
  [
    '同一出口多条线',
    ({ edges }) => {
      edges[3].sourceHandle = 'true'
    },
    'if',
    /重复|一条/,
  ],
  [
    '非法出口',
    ({ edges }) => {
      edges[0].sourceHandle = 'true'
    },
    'start',
    /出口/,
  ],
  [
    '未命中分支循环',
    ({ edges }) => {
      edges[3].target = 'edit'
    },
    'edit',
    /循环/,
  ],
  [
    '不可达',
    ({ nodes }) => nodes.push({ id: 'extra', type: 'output', data: {} }),
    'extra',
    /到达|可达/,
  ],
  [
    '输出再连线',
    ({ edges }) => edges.push({ id: 'e', source: 'yes', target: 'no' }),
    'yes',
    /输出/,
  ],
  [
    '未知处理',
    ({ nodes }) => {
      nodes[1].data.operation = 'eval'
    },
    'edit',
    /处理/,
  ],
  [
    '未知条件',
    ({ nodes }) => {
      nodes[2].data.operator = 'toString'
    },
    'if',
    /条件/,
  ],
  [
    '未命中分支有未知节点',
    ({ nodes }) => {
      nodes[4].type = 'http'
    },
    'no',
    /类型/,
  ],
  [
    '输入非文本',
    ({ nodes }) => {
      nodes[0].data.text = {}
    },
    'start',
    /文本/,
  ],
  [
    '输入过长',
    ({ nodes }) => {
      nodes[0].data.text = 'x'.repeat(1000000)
    },
    'start',
    /超/,
  ],
]) {
  test(`运行前定位错误并阻止执行 · ${name}`, () => {
    const graph = example()
    change(graph)
    const result = runWorkflow(graph)
    assert.equal(result.ok, false)
    assert.deepEqual(result.steps, [])
    assert.match(result.error, message)
    assert.equal(result.nodeId, id)
  })
}

test('拒绝损坏和超大画布', () => {
  for (const graph of [
    null,
    {},
    { nodes: [null], edges: [] },
    { nodes: Array(10000), edges: [] },
  ]) {
    assert.equal(runWorkflow(graph).ok, false)
  }
})

test('中间文本连续增长时安全中止，定位超限节点', () => {
  const graph = example('x'.repeat(60000))
  graph.nodes[1].data = { operation: 'suffix', value: 'y'.repeat(60000) }
  for (let i = 0; i < 10; i++) {
    const id = `more${i}`
    graph.nodes.push({ ...graph.nodes[1], id })
    graph.edges.push({ id, source: id, target: graph.edges[1].target })
    graph.edges[1].target = id
  }
  const result = runWorkflow(graph)
  assert.equal(result.ok, false)
  assert.match(result.error, /超/)
  assert.match(result.nodeId, /^more/)
})
