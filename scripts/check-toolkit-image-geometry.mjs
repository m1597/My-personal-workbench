import test from 'node:test'
import assert from 'node:assert/strict'
import { resizePlan, montagePlan } from '../components/toolkit/image-geometry.mjs'

test('按边界框等比缩放，逐张计算并处理长条图，只有明确选择拉伸才改变比例', () => {
  assert.deepEqual(resizePlan(450, 87, 800, 600), [800, 155])
  assert.deepEqual(resizePlan(1254, 1254, 800, 600), [600, 600])
  assert.deepEqual(resizePlan(1, 10000, 300, 500), [1, 500])
  assert.deepEqual(resizePlan(160, 90, 800, 600, 'shrink'), [160, 90])
  assert.deepEqual(resizePlan(160, 90, 800, 600, 'stretch'), [800, 600])
  assert.deepEqual(resizePlan(900, 1200, 800, 600, 'shrink'), [450, 600])
  for (const value of [-1, 0, NaN, Infinity, 0.1, 16385])
    assert.throws(() => resizePlan(1, 100, value, 500))
  assert.throws(() => resizePlan(100, 100, 800, 600, 'bogus'))
  assert.throws(() => resizePlan(12000, 12000, 8000, 8000))
})

test('拼图按次序居中、间距不重复，拒绝过大画布及错误参数', () => {
  const samples = [
    [100, 300],
    [200, 100],
    [120, 50],
  ]
  assert.deepEqual(montagePlan(samples, 'vertical', 10), {
    width: 200,
    height: 470,
    points: [
      [50, 0],
      [0, 310],
      [40, 420],
    ],
  })
  assert.deepEqual(montagePlan(samples, 'horizontal', 0), {
    width: 420,
    height: 300,
    points: [
      [0, 0],
      [100, 100],
      [300, 125],
    ],
  })
  assert.throws(() =>
    montagePlan(
      [
        [8000, 4000],
        [8000, 4000],
      ],
      'vertical',
      0,
    ),
  )
  for (const gap of [-1, NaN, Infinity, 0.1, 201])
    assert.throws(() => montagePlan(samples, 'vertical', gap))
  assert.throws(() => montagePlan(samples, 'other', 0))
})
