import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { MusicStore } from '../components/music/store.mjs'
const runtime = `export class SourceRequestError extends Error {}
export class InvalidSource extends Error {}
export async function runSource(_, {action}){
 if(action==='search') return [{id:'a',name:'单首A',singer:'样本'}]
 throw Error('禁止真实请求')
}`
const fixture = 'data:text/javascript,' + encodeURIComponent(runtime)
const hook = registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './lx-runtime.mjs') return { shortCircuit: true, url: fixture }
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

await mkdir('tmp', { recursive: true })
const root = await mkdtemp(path.resolve('tmp/music-handoff-'))
const results = []
for (const mode of ['late', 'double', 'own']) {
  const store = new MusicStore(path.join(root, mode))
  store.set(
    'lx-source',
    JSON.stringify({
      code: 'offline',
      platform: 'wy',
      name: 'fixture',
      search: true,
      quality: ['320k'],
      permissionsVersion: 1,
    }),
  )
  const handlers = {}
  const a = Promise.withResolvers(),
    b = Promise.withResolvers()
  const dialogs = [a, b]
  const host = registerLx(
    (name, fn) => (handlers[name] = fn),
    () => store,
    { showOpenDialog: () => dialogs.shift().promise },
  )
  try {
    const { items } = await handlers.lxSearch({ title: '样本', artist: '' })
    const id = 'online-recording-' + 'b'.repeat(64)
    store.db
      .prepare('INSERT INTO online_recording_sources VALUES(?,?,?,?,?,?,?)')
      .run(id, 'missing-source', 'wy', 'b', '320k', '{}', '{}')
    const request = randomUUID()
    await assert.rejects(handlers.lxDownload(items[0].key, '320k', true, 'bad'), /无效下载任务/)
    const single = handlers.lxDownload(items[0].key, '320k', true, request)
    assert.equal(dialogs.length, 1)
    assert.equal(handlers.downloadTasks()[0].id, request)
    const cancelA = () => handlers.cancelDownloadTask(request)
    if (mode !== 'late') cancelA()
    const batch = handlers.downloadSelection([id])
    await new Promise((resolve) => setImmediate(resolve))
    const task = handlers.downloadTasks()[0]
    if (mode === 'late') {
      assert.equal(task.status, '等待中')
      a.resolve({ canceled: true })
      await single
    } else {
      assert.equal(task.status, '下载中')
      if (mode === 'double') cancelA()
      a.resolve({ canceled: true })
      await single
    }
    assert.equal(dialogs.length, 0)
    assert.equal(task.status, '下载中')
    if (mode === 'late') {
      cancelA()
      handlers.lxCancel('download')
      handlers.lxCancel()
    }
    if (mode === 'own') handlers.cancelDownloadTask(task.id)
    // An unavailable source ends a live B as a failed item. An aborted B cannot inspect it.
    b.resolve({ canceled: false, filePaths: [root] })
    const result = await batch
    await assert.rejects(handlers.lxDownload(items[0].key, '320k', true, request), /无效下载任务/)
    if (mode !== 'own') assert.equal(result[0]?.status, 'failed')
    results.push([mode, task.status, result.length])
  } finally {
    host.close()
    store.db.close()
  }
}

assert.deepEqual(results, [
  ['late', '含失败项', 1],
  ['double', '含失败项', 1],
  ['own', '已取消', 0],
])
console.log('PASS', results)
