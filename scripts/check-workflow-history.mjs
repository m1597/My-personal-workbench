import test from 'node:test'
import assert from 'node:assert/strict'
import { createHistory } from '../components/workflow/history.mjs'
import { example } from '../components/workflow/model.mjs'

test('连续文字合并，离开字段、停顿或更换字段后分开撤销', () => {
  const h = createHistory()
  const g = example()
  const edit = (text, time, key = 'start:text') => {
    h.record(g, key, time)
    g.nodes[0].data.text = text
  }
  edit('1', 0)
  edit('12', 400)
  edit('123', 2000)
  edit('1234', 2100, 'edit:value')
  h.separate()
  edit('12345', 2200, 'edit:value')
  let current = g
  for (const expected of ['1234', '123', '12', '发布新品海报']) {
    current = h.undo(current)
    assert.equal(current.nodes[0].data.text, expected)
  }
  assert.equal(h.canUndo, false)
  assert.equal(h.redo(current).nodes[0].data.text, '12')
  h.record(g)
  assert.equal(h.canRedo, false)
})

test('历史有上限，保留单选与坐标，不保留测量、拖动和试跑状态', () => {
  const h = createHistory(2)
  const g = example()
  Object.assign(g.nodes[0], {
    selected: true,
    dragging: true,
    measured: { width: 100 },
    className: 'visited',
  })
  for (let i = 0; i < 3; i++) {
    h.record(g)
    g.nodes[0].position.x++
  }
  const previous = h.undo(g)
  const first = h.undo(previous)
  assert.equal(first.nodes[0].position.x, 1)
  assert.equal(first.nodes[0].selected, true)
  assert.equal(first.nodes[0].dragging, undefined)
  assert.equal(first.nodes[0].className, undefined)
  assert.equal(first.nodes[0].measured, undefined)
  assert.equal(h.undo(first), null)
  assert.equal(h.redo(first).nodes[0].position.x, 2)
  assert.equal(h.redo(previous).nodes[0].position.x, 3)
  assert.equal(h.redo(g), null)
})
