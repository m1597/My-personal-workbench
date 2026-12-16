import { desktopTools } from './tool-list.mjs'
import catalog from './catalog.json' with { type: 'json' }
const tools = [...desktopTools, ...catalog]
export const toolDefaults = () =>
  Object.fromEntries(tools.map(([id]) => [id, { enabled: true, key: '' }]))
function normalize(key) {
  if (typeof key !== 'string' || key.length > 80) throw Error('无效快捷键')
  const parts = key.replace(/\bCtrl\b/gi, 'Control').split('+'),
    last = parts.pop()
  if (
    !/^(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Space|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete|MediaPlayPause|MediaNextTrack|MediaPreviousTrack)$/.test(
      last,
    ) ||
    (!parts.length && !/^(F\d|Media)/.test(last)) ||
    parts.some((p) => !['Control', 'Shift', 'Alt', 'Super'].includes(p)) ||
    new Set(parts).size !== parts.length
  )
    throw Error('请录制有效的组合键')
  return [...parts.sort(), last].join('+')
}
export function createBindings({ read, persist, keys, stop, run }) {
  const bound = new Map(),
    errors = new Map()
  function acquire(id, key) {
    if (
      !keys.register(key, () => {
        if (bound.get(id) === key) run(id)
      })
    )
      throw Error('快捷键已占用，请换一个组合键')
  }
  for (const [id, title] of tools) {
    const item = read()[id]
    if (!item?.enabled || !item.key) continue
    try {
      normalize(item.key)
      acquire(id, item.key)
      bound.set(id, item.key)
    } catch (e) {
      errors.set(id, title + '：' + e.message)
    }
  }
  function snapshot() {
    const values = {}
    for (const [id] of tools) {
      const { enabled, key } = read()[id]
      values[id] = { enabled, key, activeKey: bound.get(id) || '' }
    }
    return { ...values, notice: [...errors.values()].join(' ') }
  }
  function set(v) {
    const cfg = read()
    if (v?.id === 'defaults') {
      const next = { ...cfg }
      for (const [id] of tools) next[id] = { ...cfg[id], key: '' }
      persist(next)
      for (const key of bound.values()) keys.unregister(key)
      bound.clear()
      errors.clear()
      return
    }
    if (
      !tools.some(([id]) => id === v?.id) ||
      typeof v.enabled !== 'boolean' ||
      typeof v.key !== 'string' ||
      ![undefined, 'enabled', 'key'].includes(v.field)
    )
      throw Error('无效设置')
    const { id } = v,
      before = cfg[id]
    const enabled = v.field === 'key' ? before.enabled : v.enabled
    const key = v.field === 'enabled' ? before.key : v.key
    const wanted = enabled ? key : ''
    if (key && (enabled || key !== before.key)) {
      const canonical = normalize(key)
      if (
        tools.some(
          ([other]) =>
            other !== id &&
            cfg[other].enabled &&
            cfg[other].key &&
            normalize(cfg[other].key) === canonical,
        )
      )
        throw Error('快捷键已占用，请重新选择')
    }
    const old = bound.get(id)
    if (wanted && wanted !== old) acquire(id, wanted)
    try {
      persist({ ...cfg, [id]: { ...before, enabled, key } })
    } catch (e) {
      if (wanted && wanted !== old) keys.unregister(wanted)
      throw e
    }
    if (old && old !== wanted) keys.unregister(old)
    if (wanted) bound.set(id, wanted)
    else bound.delete(id)
    errors.delete(id)
    if (!enabled) stop(id)
  }
  return { snapshot, set }
}
