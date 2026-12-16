import assert from 'node:assert/strict'
import test from 'node:test'
import { example, connectError, snapshot, restore, save } from '../components/workflow/model.mjs'

test('示例有两路输出，拒绝重复出口、环和错误端口，允许合流', () => {
  const graph = example()
  assert.equal(graph.nodes.filter((n) => n.type === 'output').length, 2)
  const partial = { nodes: graph.nodes, edges: [] }
  for (const edge of graph.edges) {
    assert.equal(connectError(partial, edge), '')
    partial.edges.push(edge)
    assert.match(connectError(partial, edge), /出口/)
  }
  const check = (source, target, sourceHandle) =>
    connectError(graph, { source, target, sourceHandle })
  assert.match(check('if', 'yes'), /端口/)
  assert.match(check('yes', 'no'), /端口/)
  assert.match(check('if', 'missing', 'true'), /节点/)
  graph.edges = graph.edges.filter((e) => e.source !== 'if')
  assert.match(check('if', 'edit', 'true'), /循环/)
  assert.equal(check('if', 'yes', 'false'), '')
  graph.edges.push({ source: 'if', target: 'yes', sourceHandle: 'false' })
  assert.equal(check('if', 'yes', 'true'), '')
})

test('未完成图可恢复，排除临时字段，拒绝损坏数据', () => {
  const graph = example()
  graph.edges.pop()
  graph.nodes[0].selected = true
  const stored = snapshot(graph)
  assert.ok(!('selected' in stored.nodes[0]))
  const storage = {
    setItem(k, v) {
      this[k] = v
    },
    getItem(k) {
      return this[k]
    },
  }
  assert.equal(save(storage, stored), true)
  assert.deepEqual(restore(storage).graph, stored)
  for (const value of [
    '{',
    '{}',
    JSON.stringify({ ...stored, nodes: [] }),
    JSON.stringify({ ...stored, nodes: [...stored.nodes, ...stored.nodes] }),
  ]) {
    assert.ok(restore({ getItem: () => value }).blocked)
  }
  assert.ok(
    restore({
      getItem() {
        throw Error()
      },
    }).blocked,
  )
  assert.equal(
    save(
      {
        setItem() {
          throw Error()
        },
      },
      stored,
    ),
    false,
  )
})
