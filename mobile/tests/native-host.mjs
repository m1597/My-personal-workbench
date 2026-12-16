import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import ts from 'typescript'

// Keep JSX, component code and its event handlers intact. Only replace platform imports.
export async function loadScreen(name, nativeModule, doubles) {
  const target = new URL(`../src/${name}.tsx`, import.meta.url).href
  const hooks = registerHooks({
    resolve(id, context, next) {
      if (context.parentURL === target) {
        if (id === 'react') return { shortCircuit: true, url: import.meta.url }
        if (doubles.includes(id) || id.startsWith('lucide-react-native/icons/'))
          return { shortCircuit: true, url: nativeModule }
        if (id === './theme' || id === './library' || id === './lan')
          return next(`${id}.ts`, context)
      }
      return next(id, context)
    },
    load(url, context, next) {
      if (url !== target) return next(url, context)
      const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        fileName: `${name}.tsx`,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      }).outputText
      return { shortCircuit: true, format: 'module', source }
    },
  })
  try {
    return await import(target)
  } finally {
    hooks.deregister()
  }
}

// A single component per mount, rendered explicitly after each synthetic native event.
// This tests JS decisions and visible props only. It cannot measure native layout or playback.
let rendering
function slot() {
  const { slots } = rendering
  const index = rendering.index++
  slots[index] ??= {}
  return slots[index]
}
function changed(slot, deps) {
  const previous = slot.deps
  slot.deps = deps
  return !previous || !deps || deps.some((value, index) => !Object.is(value, previous[index]))
}
export function useState(initial) {
  const cell = slot()
  if (!cell.set) {
    cell.value = typeof initial === 'function' ? initial() : initial
    cell.set = (next) => {
      cell.value = typeof next === 'function' ? next(cell.value) : next
    }
  }
  return [cell.value, cell.set]
}
export function useRef(current) {
  const cell = slot()
  cell.ref ??= { current }
  return cell.ref
}
export function useMemo(compute, deps) {
  const cell = slot()
  if (changed(cell, deps)) cell.value = compute()
  return cell.value
}
export function useCallback(fn, deps) {
  return useMemo(() => fn, deps)
}
export function useEffect(run, deps) {
  const cell = slot()
  if (changed(cell, deps))
    rendering.effects.push(() => {
      cell.cleanup?.()
      cell.cleanup = run()
    })
}

export function mount(t, component, props) {
  const slots = []
  t.after(() => {
    for (const cell of slots) cell.cleanup?.()
  })
  return () => {
    const effects = []
    rendering = { slots, index: 0, effects }
    try {
      const element = component(props)
      for (const effect of effects) effect()
      return element
    } finally {
      rendering = undefined
    }
  }
}

export function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements)
  return node?.props ? [node, ...elements(node.props.children)] : []
}
