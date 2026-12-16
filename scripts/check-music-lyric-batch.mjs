import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { MusicStore } from '../components/music/store.mjs'
import { recording } from '../components/music/offline-source.mjs'
import {
  missingLyrics,
  lyricPath,
  saveLyricReport,
  lyricLines,
} from '../examples/component-host/music-lyrics.mjs'
const runtime = `export class SourceRequestError extends Error {}
export class InvalidSource extends Error {}
export const calls=[]
export async function runSource(_, {action,info}) {
 const id=info.keyword?.split(' ')[0] ?? info.musicInfo.id
 calls.push(action+'-'+id)
 if(action==='search') return [{id,name:id,singer:'艺人',durationSeconds:20}]
 if(action==='lyric') return {lyric:id==='无词'?'[00:01]\\u200B':'[00:01]歌词'}
 throw Error('禁止音频请求')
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

const { calls } = await import(fixture)
await mkdir('tmp', { recursive: true })
const dir = await mkdtemp(path.resolve('tmp/lyric-batch-'))
const store = new MusicStore(dir)
const handlers = new Map()
const host = registerLx(
  (name, fn) => handlers.set(name, fn),
  () => store,
  {},
)
try {
  const hash = (data) => createHash('sha256').update(data).digest('hex')
  const source = {
    name: 'fixture',
    code: 'stub',
    platform: 'wy',
    quality: ['320k'],
    search: true,
    lyric: true,
  }
  store.db.exec(
    "CREATE TABLE IF NOT EXISTS music_sources(id TEXT PRIMARY KEY,digest TEXT,payload TEXT,disabled TEXT DEFAULT '')",
  )
  store.db
    .prepare('INSERT INTO music_sources(id,digest,payload) VALUES(?,?,?)')
    .run('fixture', hash(source.code), JSON.stringify(source))
  const ids = []
  const wave = recording('fitbay-tone-1')
  const audio = (title) => path.join(dir, title + '.wav')
  for (const title of ['手工', '空白', '无词', '缺失']) {
    const file = audio(title)
    await writeFile(file, wave)
    store.library.upsert({ title, file, artist: '艺人', album: '', duration: 20 })
    const { id } = store.db.prepare('SELECT id FROM local_tracks WHERE file=?').get(file)
    ids.push(id)
    store.db
      .prepare(
        'INSERT INTO recording_copies(version,local,automatic,source,platform,sourceId,quality,digest,artScope) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(title, id, 0, source.name, 'wy', title, '320k', hash(wave), hash(source.code))
  }
  await writeFile(lyricPath(audio('手工')), '手工歌词')
  await writeFile(lyricPath(audio('空白')), '  ')
  // 下载与补词共用保存入口。只有空白字符时不得占用同名歌词路径。
  for (const blank of ['  \t', '[00:01]  ', '[00:01]\u200B\n[00:02]\u200D']) {
    assert.equal(await saveLyricReport(store.db, audio('缺失'), async () => blank), '音源无词')
  }
  assert.deepEqual(lyricLines('[00:01]\u200B\n[00:01]真\u200D词'), [[1, '真\u200D词']])
  const repair = handlers.get('repairLyrics')
  const reports = await repair([...ids, ids[3]])
  assert.deepEqual(
    reports.map((r) => r.status),
    ['已有文件', '已有文件', '音源无词', '已保存'],
  )
  assert.deepEqual(calls, ['search-无词', 'lyric-无词', 'search-缺失', 'lyric-缺失'])
  assert.deepEqual(await missingLyrics(store, ids), [ids[2]])
  assert.equal(await readFile(lyricPath(audio('手工')), 'utf8'), '手工歌词')
  assert.equal(await readFile(lyricPath(audio('空白')), 'utf8'), '  ')
  assert.equal(await readFile(lyricPath(audio('缺失')), 'utf8'), '[00:01]歌词')
  assert.deepEqual(await repair([ids[3]]), [{ id: ids[3], status: '已有文件' }])
  assert.equal(calls.length, 4)
  // 搜索开始后用户新建的手工歌词也必须保留。
  assert.equal(
    await saveLyricReport(store.db, audio('无词'), async () => {
      await writeFile(lyricPath(audio('无词')), '抢先写入', { flag: 'wx' })
      return '[00:01]不应替换'
    }),
    '已有文件',
  )
  assert.equal(await readFile(lyricPath(audio('无词')), 'utf8'), '抢先写入')
  assert.equal(handlers.get('downloadTasks')().length, 0)
  for (const title of ['手工', '空白', '无词', '缺失'])
    assert.deepEqual(await readFile(audio(title)), wave)
  console.log('PASS 已下载歌曲批量补词、空白保护、无词复查与零音频请求')
} finally {
  host.close()
  store.db.close()
}
