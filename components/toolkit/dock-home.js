import { mountRecorder, mountChoice } from './recorder.tsx'
import { toolkitHome } from './tools-view.js'
import { feedback } from './ui-dom.js'
import { settingsContents } from './settings-view.js'
import catalog from './catalog.json'
export function mountToolkit(root, bridge) {
  const ui = feedback()
  // Reuse the first availability request to acquire shortcuts and transfer the tray.
  let pending, timer
  const read = () =>
    (pending ??= bridge.shortcuts(null).finally(() => {
      pending = undefined
    }))
  const recorders = []
  const disposeHome = toolkitHome(
    { catalog, notice: '' },
    {
      root,
      settingsContents,
      ...ui,
      api: {
        ...bridge.local,
        mountChoice,
        mountRecorder(node, props) {
          const recorder = mountRecorder(node, props)
          recorders.push(recorder)
          return recorder
        },
        shortcutSettings: read,
        runTool: (id) => bridge.shortcuts({ id, field: 'run', key: '', enabled: true }),
        enable: (v) => bridge.shortcuts(v),
        connections: async () => {
          const { rows, choices } = await window.fitbayConnections.snapshot()
          const describe = (v) =>
            v && {
              ...v,
              subscription: v.authType === 'subscription',
              private: v.owners.length <= 1 && v.authType !== 'subscription',
              name: v.owners.join(' / ') + ' — ' + v.model,
              hasKey: v.configured,
            }
          const find = (use) => {
            const binding = rows.find((r) => r.use === use)?.value
            if (!binding) return null
            return { ...describe(choices.find((c) => c.id === binding.id)), ...binding }
          }
          return {
            defaultConnection: find('default'),
            routes: { translation: find('toolkit.translation'), vision: find('toolkit.vision') },
            connections: choices.map(describe),
            migrationPending: [],
          }
        },
        configure: (v) =>
          window.fitbayConnections.write(
            'toolkit.' + v.route,
            v.connection === 'inherit'
              ? { inherit: true, expectedId: v.expectedId }
              : ['private', 'edit'].includes(v.connection)
                ? { ...v, separate: v.connection === 'private' }
                : { reuse: v.connection, expectedId: v.expectedId },
          ),
        onConnectionChange: (fn) => {
          timer = setInterval(() => {
            if (!root.isConnected) clearInterval(timer)
            else if (root.querySelector('.connections')?.getClientRects().length) fn()
          }, 750)
        },
        open: bridge.open,
        capture: (mode) => (mode ? bridge.open(mode) : bridge.capture()),
      },
    },
  )
  return () =>
    queueMicrotask(() => {
      clearInterval(timer)
      disposeHome()
      for (const recorder of recorders) recorder.dispose()
    })
}
