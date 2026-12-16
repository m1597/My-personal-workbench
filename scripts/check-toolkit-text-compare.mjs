import test from 'node:test'
import assert from 'node:assert/strict'
import { compareText, splitChange } from '../components/toolkit/text-compare.mjs'

test('匹配 WinMerge 样例，只标出新增单词，并保留两侧行号', () => {
  const { rows, groups } = compareText('blue\r\nsilver\r\ncloud', 'blue\nsilver sky\ncloud')
  assert.deepEqual(groups, [1])
  assert.deepEqual(
    rows.map(({ sign, left, right, group }) => [sign, left, right, group]),
    [
      [' ', 1, 1, -1],
      ['−', 2, null, 0],
      ['+', null, 2, 0],
      [' ', 3, 3, -1],
    ],
  )
  assert.deepEqual(splitChange('silver', 'silver sky'), [
    ['silver', '', ''],
    ['silver', ' sky', ''],
  ])
})

test('行内差异不拆开肤色、组合附标或同一家庭 emoji', () => {
  for (const [a, b] of [
    ['🤚🏻', '🤚🏾'],
    ['é', 'è'],
    ['👩‍👩‍👦', '👩‍👩‍👧'],
    ['中', '新'],
  ]) {
    assert.deepEqual(splitChange('a' + a + 'z', 'a' + b + 'z'), [
      ['a', a, 'z'],
      ['a', b, 'z'],
    ])
  }
})

test('插入、删除和空行都保留原始文本，可逐行还原', () => {
  const cases = [
    ['', ''],
    ['', 'abc'],
    ['foo', ''],
    ['a\nb\nc', 'a\nc\nd\n'],
    ['\n', 'a\n\n'],
    ['old\nx\nz', 'new\nx\na\nb'],
  ]
  for (const [a, b] of cases) {
    const { rows } = compareText(a, b)
    assert.equal(
      rows
        .filter((r) => r.left !== null)
        .map((r) => r.text)
        .join('\n'),
      a,
    )
    assert.equal(
      rows
        .filter((r) => r.right !== null)
        .map((r) => r.text)
        .join('\n'),
      b,
    )
  }
  assert.deepEqual(compareText('a\nb\nc', 'a\nc\nd\n').groups, [1, 3])
})

test('相距很远的少量改动能在长文件里准确分组', () => {
  const original = Array.from({ length: 25000 }, (_, i) => '第 ' + i + ' 行')
  const revised = original.slice()
  revised[4] = '红'
  revised[24000] = '蓝'
  const { rows, groups } = compareText(original.join('\n'), revised.join('\n'))
  assert.deepEqual(groups, [4, 24001])
  assert.equal(rows.length, 25002)
})

test('长文本有界，超长单行降级成整行比较', () => {
  assert.throws(() => compareText('\n'.repeat(120000), ''), /分段/)
  assert.equal(splitChange('x'.repeat(24000), 'x'), null)
})

test('重复行用随机小样本与动态规划得到的最少增删行数交叉核对', () => {
  let seed = 4711
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0)
  const list = () => Array.from({ length: random() % 23 }, () => String((random() >>> 9) % 6))
  for (let n = 0; n < 500; n++) {
    const a = list(),
      b = list()
    const dp = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
    for (const [i, x] of a.entries())
      for (const [j, y] of b.entries())
        dp[i + 1][j + 1] = x === y ? dp[i][j] + 1 : Math.max(dp[i][j + 1], dp[i + 1][j])
    const { added, removed, rows } = compareText(a.join('\n'), b.join('\n'))
    assert.equal(added + removed, a.length + b.length - 2 * dp[a.length][b.length])
    assert.deepEqual(
      rows.filter((r) => r.left !== null).map((r) => r.text),
      a,
    )
    assert.deepEqual(
      rows.filter((r) => r.right !== null).map((r) => r.text),
      b,
    )
    for (const [i, row] of rows.entries())
      if (row.peer != null) assert.equal(rows[row.peer].peer, i)
  }
})

test('完全不同的大批内容明确标识整段比较，同时保留首尾相同行', () => {
  const result = compareText(
    'START\n' + '甲\n'.repeat(12000) + 'END',
    'START\n' + '乙\n'.repeat(11000) + 'END',
  )
  assert.deepEqual([result.coarse, result.added, result.removed], [true, 11000, 12000])
  assert.equal(result.rows.at(-1).text, 'END')
})
