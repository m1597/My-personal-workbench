import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
const hook = registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'electron')
      return {
        shortCircuit: true,
        url: 'data:text/javascript,export const BrowserWindow=null,session=null,net=null,app=null,safeStorage=null,shell=null',
      }
    if (spec.startsWith('./music/') && ctx.parentURL?.includes('/examples/component-host/'))
      return {
        shortCircuit: true,
        url: new URL('../components/music/' + spec.slice(8), import.meta.url).href,
      }
    return next(spec, ctx)
  },
})
const { registerLx } = await import('../examples/component-host/lx-music.mjs')
hook.deregister()
const ready = Promise.withResolvers(),
  release = Promise.withResolvers()
let dialogs = 0,
  calls = 0
const store = {
  library: {
    async onlineCopy() {
      calls++
      if (calls === 2) {
        ready.resolve()
        await release.promise
      }
    },
  },
  db: {
    prepare: (sql) => ({
      get: (id) =>
        sql.includes('FROM online_recording_sources')
          ? { id, source: 'fixture', platform: 'wy', recording: id, identifiers: '{}' }
          : undefined,
    }),
  },
  get: () => '',
  releaseRecommendationChoices() {},
}
const handlers = new Map()
const host = registerLx(
  (name, fn) => handlers.set(name, fn),
  () => store,
  {
    showOpenDialog: async () => {
      dialogs++
      return { canceled: true }
    },
  },
)
const download = handlers.get('downloadSelection')
const ids = Array.from({ length: 2000 }, (_, i) => 'online-recording-' + i)
const first = download(ids)
const second = download([ids[0]])
await ready.promise
host.close()
release.resolve()
const results = await Promise.allSettled([first, second])
assert.equal(dialogs, 0, '关闭后不得再选择下载目录')
assert.equal(calls, 2)
assert.equal(handlers.get('downloadTasks')().length, 0)
for (const result of results) assert.equal(result.reason?.name, 'AbortError')
await download([ids[0]])
assert.equal(dialogs, 1, '新请求可重新选择已释放的录音')
host.close()
console.log('PASS music admission cancellation')
