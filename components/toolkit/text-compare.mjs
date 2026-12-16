const limit = 100000
function lines(value) {
  if (value.length > 4 * 1024 * 1024) throw Error('文本过长，请分段比较')
  const result = value ? value.split(/\r\n?|\n/, limit + 1) : []
  if (result.length > limit) throw Error('行数过多，请分段比较')
  return result
}

// Myers' frontier only stores reachable diagonals. Keep its trace below 5 MiB,
// regardless of input length. A huge rewrite falls back to a labelled block.
function matches(a, b) {
  const trace = []
  for (let d = 0; d <= Math.min(a.length + b.length, 1500); d++) {
    const frontier = new Int32Array(d + 1)
    const previous = trace[d - 1]
    trace.push(frontier)
    for (let i = 0; i <= d; i++) {
      let x = d === 0 ? 0 : advance(previous, i)
      let y = x - (2 * i - d)
      while (x < a.length && y < b.length && a[x] === b[y]) {
        x++
        y++
      }
      frontier[i] = x
      if (x === a.length && y === b.length) {
        const pairs = []
        for (let k = d; k >= 0; k--) {
          const before = trace[k - 1]
          const start = k === 0 ? 0 : advance(before, i)
          while (x > start) pairs.push([--x, --y])
          if (k > 0) {
            if (deletes(before, i)) {
              x--
              i--
            } else y--
          }
        }
        return pairs.reverse()
      }
    }
  }
  return null
}
function deletes(previous, i) {
  return i > 0 && (i === previous.length || previous[i - 1] >= previous[i])
}
function advance(previous, i) {
  return deletes(previous, i) ? previous[i - 1] + 1 : previous[i]
}

export function compareText(original, revised) {
  const a = lines(original),
    b = lines(revised)
  const rows = [],
    groups = []
  let i = 0,
    j = 0,
    added = 0,
    removed = 0
  function same() {
    const text = a[i]
    rows.push({ sign: ' ', left: ++i, right: ++j, text, group: -1 })
  }
  while (i < a.length && j < b.length && a[i] === b[j]) same()
  let endA = a.length,
    endB = b.length
  while (endA > i && endB > j && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const start = i
  const equal = i === endA || j === endB ? [] : matches(a.slice(i, endA), b.slice(j, endB))
  function changes(x, y) {
    if (i === x && j === y) return
    const group = groups.length
    groups.push(rows.length)
    const pairs = Math.min(x - i, y - j)
    const delta = x - i
    removed += delta
    added += y - j
    const oldStart = i,
      newStart = j
    while (i < x) {
      const peer = i - oldStart < pairs ? rows.length + delta : null
      rows.push({ sign: '−', text: a[i], left: ++i, right: null, group, peer })
    }
    while (j < y) {
      const peer = j - newStart < pairs ? rows.length - delta : null
      rows.push({ sign: '+', text: b[j], left: null, right: ++j, group, peer })
    }
  }
  for (const [x, y] of equal ?? []) {
    changes(start + x, start + y)
    same()
  }
  changes(endA, endB)
  while (i < a.length) same()
  return { rows, groups, added, removed, coarse: !equal }
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
export function splitChange(a, b) {
  if (a.length + b.length > 8192) return null
  const parts = (s) => Array.from(segmenter.segment(s), (part) => part.segment)
  const x = parts(a),
    y = parts(b)
  let start = 0,
    end = 0
  const common = Math.min(x.length, y.length)
  while (start < common && x[start] === y[start]) start++
  while (end < common - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end++
  return [x, y].map((v) => [
    v.slice(0, start).join(''),
    v.slice(start, v.length - end).join(''),
    v.slice(v.length - end).join(''),
  ])
}
