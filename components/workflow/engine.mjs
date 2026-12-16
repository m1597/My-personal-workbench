const maxNodes = 256
const maxFieldLength = 64 * 1024
const maxOutputLength = 256 * 1024
const maxHistoryLength = 4 * 1024 * 1024

const transforms = new Map([
  ['prefix', (input, value) => value + input],
  ['suffix', (input, value) => input + value],
  ['uppercase', (input) => input.toUpperCase()],
  ['lowercase', (input) => input.toLowerCase()],
  ['trim', (input) => input.trim()],
])

const conditions = new Map([
  ['contains', (input, value) => input.includes(value)],
  ['equals', (input, value) => input === value],
  ['notEmpty', (input) => input.length > 0],
])

function failure(error, nodeId, steps = []) {
  return { ok: false, error, steps, ...(nodeId ? { nodeId } : {}) }
}

function validId(id) {
  return typeof id === 'string' && id.length <= 256 && id.trim().length > 0
}

function validateNode({ type, data }, draft) {
  if (type === 'output') return
  if (!['manual', 'transform', 'condition'].includes(type)) return '不支持此节点类型'
  if (type === 'transform' && !transforms.has(data?.operation)) return '请选择文本处理方式'
  if (type === 'condition' && !conditions.has(data?.operator)) return '请选择判断条件'
  if (type === 'transform' && !['prefix', 'suffix'].includes(data.operation)) return
  if (type === 'condition' && data.operator === 'notEmpty') return
  const field = type === 'manual' ? data?.text : data.value
  if (typeof field !== 'string') return '请填写文本'
  if (!draft && field.length > maxFieldLength) return `文本长度超出 ${maxFieldLength} 的上限`
}

export function sourcePort(handle) {
  return handle == null || handle === '' ? 'out' : handle
}

function connect(nodes, edges, draft) {
  const ids = new Set()
  for (const edge of edges) {
    const from = nodes.get(edge?.source)
    const to = nodes.get(edge?.target)
    if (!from || !to) return failure('连线指向的节点不存在', from?.id ?? to?.id)
    if (!validId(edge.id)) return failure('连线标识无效', from.id)
    if (ids.has(edge.id)) return failure('连线标识重复', from.id)
    ids.add(edge.id)
    if (from.type === 'output') return failure('输出节点不能再连接下游节点', from.id)
    if (to.type === 'manual') return failure('手动触发节点不能作为连线终点', to.id)
    const port = sourcePort(edge.sourceHandle)
    const valid = from.type === 'condition' ? port === 'true' || port === 'false' : port === 'out'
    if (!valid) return failure('请从正确的出口连线', from.id)
    if (from.next.has(port)) return failure('每个出口只能连接一条线', from.id)
    from.next.set(port, to)
  }
  if (draft) return
  for (const node of nodes.values()) {
    if (node.type === 'condition') {
      if (!node.next.has('true')) return failure('请连接条件的「是」分支', node.id)
      if (!node.next.has('false')) return failure('请连接条件的「否」分支', node.id)
    } else if (node.type !== 'output' && !node.next.has('out')) {
      return failure('请连接下一个节点', node.id)
    }
  }
}

// 最多 256 层。只把当前路径上的重访视作循环，允许不同分支合流。
function validatePaths(start, nodes) {
  const active = new Set()
  const done = new Set()
  function visit(node) {
    if (active.has(node)) return failure('连线形成循环，请断开回路', node.id)
    if (done.has(node)) return
    active.add(node)
    for (const child of node.next.values()) {
      const issue = visit(child)
      if (issue) return issue
    }
    active.delete(node)
    done.add(node)
  }
  // 草稿可能还没有起点，断开的子图也不能含环。
  if (start) {
    const issue = visit(start)
    if (issue) return issue
  }
  for (const node of nodes.values()) {
    if (done.has(node)) continue
    if (start) return failure('从手动触发节点无法到达此处', node.id)
    const issue = visit(node)
    if (issue) return issue
  }
}

function prepare(graph, draft) {
  if (!Array.isArray(graph?.nodes) || !Array.isArray(graph.edges))
    return failure('工作流数据不完整')
  if (graph.nodes.length > maxNodes || graph.edges.length > maxNodes * 2) {
    return failure('工作流超出 256 个节点或 512 条连线的上限')
  }
  const nodes = new Map()
  let start
  for (const node of graph.nodes) {
    if (!validId(node?.id)) return failure('节点标识无效')
    if (nodes.has(node.id)) return failure('节点标识重复', node.id)
    const issue = validateNode(node, draft)
    if (issue) return failure(issue, node.id)
    const entry = { id: node.id, type: node.type, data: node.data, next: new Map() }
    nodes.set(node.id, entry)
    if (node.type === 'manual') {
      if (start) return failure('只能有一个手动触发节点', node.id)
      start = entry
    }
  }
  if (!draft && !start) return failure('请添加手动触发节点')
  const issue =
    connect(nodes, graph.edges, draft) ?? validatePaths(draft ? undefined : start, nodes)
  return issue ?? { ok: true, start }
}

export function isValidDraftGraph(graph) {
  return prepare(graph, true).ok
}

export function runWorkflow(graph) {
  const prepared = prepare(graph, false)
  if (!prepared.ok) return prepared

  const steps = []
  let historyLength = 0
  let input = ''
  let current = prepared.start
  while (current) {
    const { id, type, data, next } = current
    const step = { id, input, output: input }
    if (type === 'manual') step.output = data.text
    if (type === 'transform') step.output = transforms.get(data.operation)(input, data.value)
    if (type === 'condition') {
      step.branch = conditions.get(data.operator)(input, data.value) ? 'true' : 'false'
    }
    historyLength += step.output.length
    if (step.output.length > maxOutputLength || historyLength > maxHistoryLength) {
      return failure('试跑结果超出长度上限，请缩短输入或减少处理步骤', id, steps)
    }
    steps.push(step)
    input = step.output
    current = next.get(step.branch ?? 'out')
  }
  return { ok: true, steps }
}
