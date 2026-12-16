import { compileFunction } from 'node:vm'
import { rolldown } from 'rolldown'
import { songRow } from '../components/music/songRow.ts'
import * as selection from '../components/music/recordingSelection.ts'
import { guardSearchEnter } from '../components/music/searchSubmit.ts'

const tick = () => new Promise((resolve) => setImmediate(resolve))
// Run TSX handlers in memory. No DOM, IPC, timers, filesystem output or native events.
async function pane(name, music, { modules: extra, window: win, document } = {}) {
  const bundle = await rolldown({
    input: 'components/music/' + name + '.tsx',
    external: (_, parent) => !!parent,
    platform: 'node',
  })
  const { code } = (await bundle.generate({ format: 'cjs' })).output[0]
  await bundle.close()
  const states = new Map(),
    effects = [],
    timers = new Set(),
    storage = new Map()
  let index = 0,
    hooks
  function stateSlot(initial) {
    const slots = hooks
    const n = index++
    if (!(n in slots)) slots[n] = typeof initial === 'function' ? initial() : initial
    return [
      slots[n],
      (v) => {
        slots[n] = typeof v === 'function' ? v(slots[n]) : v
      },
    ]
  }
  const react = {
    useCallback(f, deps) {
      const n = index++
      const old = hooks[n]
      if (!old || !deps.every((v, i) => Object.is(v, old.deps[i]))) hooks[n] = { f, deps }
      return hooks[n].f
    },
    useEffectEvent: (f) => {
      const slot = stateSlot({ f })[0]
      slot.f = f
      return (...args) => slot.f(...args)
    },
    createContext: (v) => v,
    useContext: (v) => v,
    useState: stateSlot,
    useRef: (v) => stateSlot({ current: v })[0],
    useMemo: (f) => f(),
    useEffect(f, deps) {
      const n = index++
      const old = hooks[n]
      if (
        old &&
        deps?.length === old.deps?.length &&
        deps?.every((d, i) => Object.is(d, old.deps[i]))
      )
        return
      effects.push(() => {
        old?.cleanup?.()
        hooks[n] = { deps, cleanup: f() }
      })
    },
  }
  const jsx = (type, props) => ({ type, props })
  const modules = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    './songRow': { songRow },
    './recordingSelection': selection,
    './searchSubmit': { guardSearchEnter },
    './musicFeedback': {
      useMusicFeedback: () => ({
        text: (v) => v,
        error: String,
        membership: (name, added) => (added ? '已加入' : '已在') + name,
      }),
    },
    './LibraryPane': { formatTime: String },
    ...extra,
  }
  const controls = new Proxy({}, { get: (_, key) => key })
  const exports = {}
  compileFunction(code, [
    'exports',
    'require',
    'window',
    'localStorage',
    'setTimeout',
    'clearTimeout',
    'document',
  ])(
    exports,
    (key) => modules[key] ?? controls,
    { music, ...win },
    { getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    (f) => {
      timers.add(f)
      return f
    },
    (f) => timers.delete(f),
    document,
  )
  return {
    exports,
    render(component, props, key = component) {
      hooks = states.get(key) ?? []
      states.set(key, hooks)
      index = 0
      const tree = component(props)
      for (const effect of effects.splice(0)) effect()
      return tree
    },
    async poll() {
      const tasks = [...timers]
      timers.clear()
      for (const task of tasks) await task()
    },
    close() {
      for (const slots of states.values()) for (const h of slots) h?.cleanup?.()
    },
  }
}
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  return tree?.props ? [tree, ...nodes(tree.props.children)] : []
}
const find = (tree, type) =>
  nodes(tree).find((n) => n.type === type || n.type?.name === type)?.props
const label = (v) =>
  Array.isArray(v) ? v.map(label).join('') : v?.props ? label(v.props.children) : String(v ?? '')
const button = (tree, text) =>
  nodes(tree).find((n) => n.type === 'Button' && label(n) === text)?.props

export { pane, find, nodes, tick, label, button }
