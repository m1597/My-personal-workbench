import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { registerMusicLan } from '../examples/component-host/music-lan-controller.mjs'

const address = '192.168.1.2'
const iface = (address) => ({ address, family: 'IPv4', internal: false })

// No OS interfaces, user files, listeners or wall-clock timers.
function fixture(t, start) {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE playlists(id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE playlist_tracks(playlist TEXT, track TEXT, position INTEGER);
    CREATE TABLE local_tracks(id TEXT PRIMARY KEY,file TEXT,title TEXT,artist TEXT,fileIdentity TEXT,
      listed INTEGER,available INTEGER,unplayable INTEGER,awaitingLocation INTEGER);
    INSERT INTO playlists VALUES('mine','通勤'),('empty','空');
    INSERT INTO local_tracks VALUES
      ('a','D:/private/a.mp3','A','歌手','1:2:3',1,1,0,0),
      ('b','D:/private/b.mp3','B','B','1:2:4',1,0,0,0),
      ('x','D:/private/x.mp3','X','X','1:2:5',0,1,0,0),
      ('c','D:/private/c.mp3','C','C','1:2:6',1,1,0,0),
      ('d','D:/private/d.mp3','D','D',NULL,1,1,0,0),
      ('e','D:/private/e.mp3','E','E','1:2:7',1,1,1,0),
      ('f','D:/private/f.mp3','F','F','1:2:8',1,1,0,1);
    INSERT INTO playlist_tracks VALUES ('mine','a',5),('mine','b',1),('mine','x',6),('mine','online',7);
  `)
  const handlers = {}
  const calls = []
  const watch = new Set()
  const devices = {
    wifi: [iface(address), iface('127.0.0.1'), iface('8.8.8.8'), iface('169.254.1.2')],
    lan: [
      iface(address),
      iface('10.0.0.1'),
      iface('172.16.2.3'),
      iface('172.32.0.1'),
      iface('172.15.3.1'),
      { ...iface('10.1.2.3'), internal: true },
      iface('::1'),
    ],
  }
  let changes = 0
  const saved = new Map()
  const library = { watchedRoot: () => undefined, acceptsVolume: async () => true }
  const store = {
    db,
    library,
    get: (key) => saved.get(key),
    set: (key, value) => saved.set(key, value),
  }
  const stop = registerMusicLan(
    (name, fn) => {
      handlers[name] = fn
    },
    () => store,
    () => changes++,
    {
      interfaces: () => devices,
      monitor: (tick) => {
        watch.add(tick)
        return () => watch.delete(tick)
      },
      start: async (options) => {
        const info = { status: 'waiting', size: 5, count: 2, expiresAt: Date.now() + 60000 }
        const session = {
          link: 'fixture-link',
          state: () => ({ ...info, file: 'D:/private' }),
          approve: (code) => {
            assert.equal(code, '012345')
            info.status = 'ready'
          },
          deny: () => {
            info.status = 'denied'
          },
          close: () => {
            info.status = 'closed'
          },
        }
        calls.push({ options, info, session })
        if (start) await start(options)
        return session
      },
    },
  )
  t.after(() => {
    stop()
    db.close()
  })
  const call = async (method, ...args) => handlers[`lan${method}`](...args)
  return { call, calls, stop, devices, watch, changes: () => changes, db, library, saved }
}

test('不同电脑的本地曲库不会覆盖同一手机歌单，同一曲库重开保留来源编号', async (t) => {
  const first = fixture(t)
  const second = fixture(t)
  for (const f of [first, second]) {
    await f.call('Start', address, null)
    await f.call('Stop')
    await f.call('Start', address, null)
    const [a, b] = f.calls.map((x) => x.options.playlist.id)
    assert.equal(a, b)
    assert.match(a, /^lan-library-[a-f0-9-]{36}$/)
    assert.deepEqual([...f.saved.values()], [a.slice('lan-library-'.length)])
  }
  assert.notEqual(first.calls[0].options.playlist.id, second.calls[0].options.playlist.id)
})

test('未授权的订阅盘只列出缺失项，盘符被替换即撤销已有分享', async (t) => {
  const { call, calls, library, watch } = fixture(t)
  library.watchedRoot = () => ({ dir: 'D:/private', identity: 'known' })
  library.acceptsVolume = async () => false
  await call('Start', address, 'mine')
  assert.ok(calls[0].options.playlist.tracks.every((t) => t.file === null))
  library.acceptsVolume = async () => true
  await call('Start', address, 'mine')
  assert.ok(calls[1].options.playlist.tracks.some((t) => t.file))
  library.acceptsVolume = async () => false
  for (const tick of watch) await tick()
  assert.equal(calls[1].options.signal.aborted, true)
  assert.equal((await call('State')).status, 'closed')
})

test('删除当前来源立即撤销，其他歌单变化不终止该会话', async (t) => {
  const { call, stop, calls } = fixture(t)
  await call('Start', address, 'mine')
  stop('another')
  assert.equal((await call('State')).status, 'waiting')
  stop('mine')
  assert.equal(calls[0].options.signal.aborted, true)
  assert.equal((await call('State')).status, 'closed')
})

test('批准时立即核对当前订阅盘，不等下轮定时检查；迟到回调不能放行新会话', async (t) => {
  for (const replaced of [false, true]) {
    const { call, library, calls } = fixture(t)
    library.watchedRoot = () => ({ dir: 'D:/private', identity: 'disk' })
    await call('Start', address, 'mine')
    Object.assign(calls[0].info, { status: 'pending', code: '012345' })
    const gate = Promise.withResolvers()
    library.acceptsVolume = () => gate.promise
    const pending = call('Approve', '012345')
    if (replaced) {
      await call('Stop')
      library.acceptsVolume = async () => true
      await call('Start', address, 'mine')
      Object.assign(calls[1].info, { status: 'pending', code: '012345' })
    }
    gate.resolve(replaced)
    await assert.rejects(pending)
    assert.equal((await call('State')).status, replaced ? 'pending' : 'closed')
  }
})

test('只列本机私网地址，拒绝不在网卡上的地址、任意路径、伪造范围或额外参数', async (t) => {
  const { call, calls, watch } = fixture(t)
  assert.equal((await call('State')).status, 'closed')
  assert.deepEqual((await call('Addresses')).sort(), [address, '10.0.0.1', '172.16.2.3'].sort())
  for (const args of [
    ['127.0.0.1', null],
    ['10.0.0.2', null],
    ['8.8.8.8', null],
    ['0.0.0.0', null],
    [address],
    [address, 'D:/private/a.mp3'],
    [address, {}],
    [address, 'system-recommendations'],
    [address, 'empty'],
    [address, null, true],
    [address, null, { port: 80 }],
  ])
    await assert.rejects(call('Start', ...args))
  assert.equal(calls.length, 0)
  assert.equal(watch.size, 0)
})

test('按指定歌单顺序只分享本地成员，保留缺失项，切换后原连接与旧回调失效', async (t) => {
  const { call, calls, changes, db } = fixture(t)
  const state = await call('Start', address, 'mine')
  assert.equal(state.status, 'waiting')
  assert.equal(state.link, 'fixture-link')
  assert.equal(state.playlistId, 'mine')
  assert.equal(state.address, address)
  assert.doesNotMatch(JSON.stringify(state), /private/)
  const { options } = calls[0]
  assert.ok(!options.allowLoopback)
  assert.equal(options.playlist.name, '通勤')
  assert.match(options.playlist.id, /^[a-zA-Z0-9_-]{1,128}$/)
  assert.deepEqual(
    options.playlist.tracks.map((t) => t.title),
    ['B', 'A'],
  )
  assert.equal(options.playlist.tracks[0].file, null)
  assert.equal(options.playlist.tracks[1].fileIdentity, '1:2:3')
  assert.equal(options.playlist.tracks[1].file, 'D:/private/a.mp3')
  await call('Start', address, null)
  assert.equal(options.signal.aborted, true)
  assert.equal(calls[0].info.status, 'closed')
  const before = changes()
  options.onChange()
  assert.equal(changes(), before)
  assert.deepEqual(
    calls[1].options.playlist.tracks.filter((t) => t.file).map((t) => t.title),
    ['A', 'C'],
  )
  db.exec("UPDATE playlists SET name='改名' WHERE id='mine'")
  await call('Start', address, 'mine')
  assert.equal(calls[2].options.playlist.id, options.playlist.id)
})

test('只批准当前待核对的六位验证码，拒绝和终止后不再授权', async (t) => {
  const { call, calls, changes, stop, watch } = fixture(t)
  await call('Start', address, null)
  await assert.rejects(call('Approve', '012345'))
  const { info, options } = calls[0]
  Object.assign(info, { status: 'pending', code: '012345' })
  const before = changes()
  options.onChange()
  assert.ok(changes() > before)
  assert.equal((await call('State')).code, '012345')
  for (const code of ['111111', '12345', 12345, null]) await assert.rejects(call('Approve', code))
  assert.equal((await call('Approve', '012345')).status, 'ready')
  assert.equal((await call('State')).code, undefined)
  assert.equal((await call('Stop')).status, 'closed')
  await call('Start', address, null)
  Object.assign(calls[1].info, { status: 'pending', code: '012345' })
  assert.equal((await call('Deny')).status, 'denied')
  await assert.rejects(call('Approve', '012345'))
  stop()
  assert.equal(watch.size, 0)
  assert.equal((await call('State')).link, undefined)
})

test('启动时停止，中断信号且迟到结果不能恢复服务', async (t) => {
  const gate = Promise.withResolvers()
  const { call, calls, watch } = fixture(t, () => gate.promise)
  const pending = call('Start', address, 'mine')
  await Promise.resolve()
  await call('Stop')
  assert.equal(calls[0].options.signal.aborted, true)
  gate.resolve()
  assert.equal((await pending).status, 'closed')
  assert.equal(calls[0].info.status, 'closed')
  assert.equal((await call('State')).status, 'closed')
  assert.equal(watch.size, 0)
})

test('准备清单时网卡掉线，拒绝旧服务并保留后来重新启动的会话', async (t) => {
  const gate = Promise.withResolvers()
  const { call, calls, watch, devices } = fixture(t, ({ address: ip }) =>
    ip === address ? gate.promise : undefined,
  )
  const pending = call('Start', address, 'mine')
  devices.wifi = []
  devices.lan = [iface('10.0.0.1')]
  for (const tick of watch) tick()
  assert.equal(calls[0].options.signal.aborted, true)
  await call('Start', '10.0.0.1', null)
  gate.resolve()
  assert.equal((await pending).status, 'closed')
  assert.equal((await call('State')).address, '10.0.0.1')
  assert.equal(watch.size, 1)
})

test('定时检查无需读取配对密钥或生成新链接', async (t) => {
  const { call, calls, watch } = fixture(t)
  await call('Start', address, null)
  let reads = 0
  Object.defineProperty(calls[0].session, 'link', {
    get() {
      reads++
      return 'temporary'
    },
  })
  for (const tick of watch) tick()
  assert.equal(reads, 0)
  assert.equal((await call('State')).link, 'temporary')
})

test('地址移除、过期和服务关闭均立即清除链接和检查定时器', async (t) => {
  for (const why of ['removed', 'expired', 'closed']) {
    const { call, calls, watch, devices } = fixture(t)
    await call('Start', address, null)
    const { info, options } = calls[0]
    if (why === 'removed') {
      delete devices.wifi
      delete devices.lan
    }
    if (why === 'expired') info.expiresAt = Date.now() - 1
    if (why === 'closed') {
      info.status = 'closed'
      options.onChange()
    } else for (const tick of watch) tick()
    assert.equal(watch.size, 0)
    assert.equal(options.signal.aborted, true)
    assert.equal((await call('State')).link, undefined)
  }
})

test('启动失败隐藏路径与凭据，释放监控', async (t) => {
  const { call, watch } = fixture(t, () => {
    throw Error('D:/private/password')
  })
  await assert.rejects(call('Start', address, null), (e) => !/private|password/.test(e.message))
  assert.equal(watch.size, 0)
})

test('受控接口仅通知变化，取消订阅后不再回调', async () => {
  const exposed = {}
  const contextBridge = {
    exposeInMainWorld: (key, value) => {
      exposed[key] = value
    },
  }
  const ipcRenderer = new EventEmitter()
  ipcRenderer.invoke = async (...args) => args
  const script = readFileSync(
    new URL('../examples/component-host/music-preload.cjs', import.meta.url),
    'utf8',
  )
  runInNewContext(script, { require: () => ({ contextBridge, ipcRenderer }) })
  for (const op of ['Addresses', 'State', 'Start', 'Stop', 'Approve', 'Deny']) {
    const name = `lan${op}`
    const args = op === 'Start' ? [address, null] : op === 'Approve' ? ['012345'] : []
    assert.deepEqual(await exposed.music[name](...args), [`music:${name}`, ...args])
  }
  const calls = []
  const unsubscribe = exposed.music.onLanChanged((...args) => calls.push(args))
  ipcRenderer.emit('music:lan-changed', {}, 'secret')
  unsubscribe()
  ipcRenderer.emit('music:lan-changed', {})
  assert.deepEqual(calls, [[]])
})

test('元数据中包含本地路径时使用通用名称，避免把目录写进手机清单', async (t) => {
  const { db, call, calls } = fixture(t)
  db.exec(
    "UPDATE playlists SET name='D:/private/song'; UPDATE local_tracks SET title='D:/private/title',artist='file:///user/music'",
  )
  await call('Start', address, 'mine')
  const playlist = calls[0].options.playlist
  assert.equal(playlist.name, '电脑歌单')
  assert.equal(playlist.tracks[1].title, '未知歌曲')
  assert.equal(playlist.tracks[1].artist, '未知艺人')
})
