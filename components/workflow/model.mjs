import { isValidDraftGraph, sourcePort } from './engine.mjs'

export const defaults = {
  manual: { label: '手动触发', text: '' },
  transform: { label: '文本处理', operation: 'prefix', value: '' },
  condition: { label: '条件分支', operator: 'contains', value: '' },
  output: { label: '输出' },
}
export const operations = {
  prefix: '添加前缀',
  suffix: '添加后缀',
  uppercase: '转为大写',
  lowercase: '转为小写',
  trim: '去除首尾空格',
}
export const operators = { contains: '包含', equals: '等于', notEmpty: '不为空' }

export function example() {
  const node = (id, type, x, y, data) => ({
    id,
    type,
    position: { x, y },
    data: { ...defaults[type], ...data },
  })
  const edge = (source, target, sourceHandle = 'out') => ({
    id: `${source}-${target}`,
    source,
    target,
    sourceHandle,
  })
  return {
    nodes: [
      node('start', 'manual', 0, 80, { text: '发布新品海报' }),
      node('edit', 'transform', 210, 80, { value: '待办 · ' }),
      node('if', 'condition', 420, 80, { value: '发布' }),
      node('yes', 'output', 650, 0, { label: '加入发布清单' }),
      node('no', 'output', 650, 160, { label: '留作草稿' }),
    ],
    edges: [
      edge('start', 'edit'),
      edge('edit', 'if'),
      edge('if', 'yes', 'true'),
      edge('if', 'no', 'false'),
    ],
  }
}

export function connectError({ nodes, edges }, { source, target, sourceHandle }) {
  const from = nodes.find((n) => n.id === source)
  const to = nodes.find((n) => n.id === target)
  if (!from || !to) return '找不到连接的节点'
  const port = sourcePort(sourceHandle)
  const allowed = from.type === 'condition' ? ['true', 'false'] : ['out']
  if (from.type === 'output' || to.type === 'manual' || !allowed.includes(port))
    return '请选择有效的输入和输出端口'
  if (edges.some((e) => e.source === source && sourcePort(e.sourceHandle) === port))
    return '此出口已有连线，请先删除原连线'
  const reachable = new Set([target])
  for (const id of reachable) {
    if (source === id) return '这条连线会形成循环'
    for (const e of edges) if (e.source === id) reachable.add(e.target)
  }
  return ''
}

export function snapshot({ nodes, edges }) {
  return {
    nodes: nodes.map(({ id, type, position, data }) => ({
      id,
      type,
      position: position && { x: position.x, y: position.y },
      data: { ...data },
    })),
    edges: edges.map(({ id, source, target, sourceHandle }) => ({
      id,
      source,
      target,
      sourceHandle: sourcePort(sourceHandle),
    })),
  }
}

const key = 'fitbay.workflow.v1'
// 保存和恢复使用同一份规则。试跑所需的完整连线与文本长度限制不阻止编辑。
function draftSnapshot(graph) {
  if (!isValidDraftGraph(graph)) throw Error('草稿结构无效')
  for (const { data } of graph.nodes) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('节点参数无效')
  }
  const draft = snapshot(graph)
  for (const { id } of draft.edges) {
    if (!/^[\w-]+$/.test(id)) throw Error('连线标识无效')
  }
  for (const node of draft.nodes) {
    const { id, type, position, data } = node
    if (!/^[\w-]+$/.test(id) || !Number.isFinite(position?.x) || !Number.isFinite(position.y))
      throw Error('节点标识或位置无效')
    // 引擎已检查必填参数。为旧稿补齐可选标题和隐藏参数，排除其他节点类型的字段。
    const fields = { ...defaults[type] }
    for (const name of Object.keys(fields)) {
      if (data[name] === undefined) continue
      if (typeof data[name] !== 'string') throw Error('节点参数无效')
      fields[name] = data[name]
    }
    node.data = fields
  }
  return draft
}

export function restore(storage) {
  try {
    const raw = (storage ?? window.localStorage).getItem(key)
    if (raw == null) return { graph: example() }
    return { graph: draftSnapshot(JSON.parse(raw)) }
  } catch {
    return { graph: example(), blocked: true }
  }
}
export function save(storage, graph) {
  try {
    const store = storage ?? window.localStorage
    store.setItem(key, JSON.stringify(draftSnapshot(graph)))
    return true
  } catch {
    return false
  }
}
