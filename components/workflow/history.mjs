import { snapshot } from './model.mjs'

function capture(graph) {
  const copy = snapshot(graph)
  for (const key of ['nodes', 'edges']) {
    copy[key].forEach((item, i) => {
      if (graph[key][i].selected) item.selected = true
    })
  }
  return copy
}

// Only store the state before each operation. Selections and viewport changes never add entries.
export function createHistory(limit = 32) {
  const past = []
  const future = []
  let group
  let lastTime
  function separate() {
    group = undefined
  }
  function travel(from, to, current) {
    if (!from.length) return null
    separate()
    to.push(capture(current))
    return from.pop()
  }
  return {
    get canUndo() {
      return past.length > 0
    },
    get canRedo() {
      return future.length > 0
    },
    separate,
    record(before, key, time = performance.now()) {
      if (!key || key !== group || time - lastTime > 900) {
        past.push(capture(before))
        if (past.length > limit) past.shift()
      }
      future.length = 0
      group = key
      lastTime = time
    },
    undo(current) {
      return travel(past, future, current)
    },
    redo(current) {
      return travel(future, past, current)
    },
  }
}
