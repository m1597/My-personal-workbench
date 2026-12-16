import { randomUUID } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import path from 'node:path'

function privateAddresses(interfaces) {
  try {
    const addresses = new Set()
    for (const entries of Object.values(interfaces())) {
      for (const { address, family, internal } of entries ?? []) {
        if (internal || family !== 'IPv4' || !isIPv4(address)) continue
        if (/^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(address)) addresses.add(address)
      }
    }
    return [...addresses]
  } catch {
    return []
  }
}

function label(value, fallback) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 512 ||
    /\p{Cc}|[a-z]:[\\/]|\\\\|file:|^\s*\//iu.test(value)
  )
    return fallback
  return value.trim()
}

function libraryId(store) {
  const key = 'lan-library-id'
  let source = store.get(key)
  if (!/^[a-f0-9-]{36}$/.test(source)) {
    source = randomUUID()
    store.set(key, source)
  }
  return `lan-library-${source}`
}

function scope(store, id) {
  const { db } = store
  const whole = id === null
  if (
    !whole &&
    (typeof id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(id) ||
      id === 'system-recommendations')
  )
    throw Error('请选择个人歌单或本地曲库')
  const playlist = whole
    ? { name: '本地曲库' }
    : db.prepare('SELECT name FROM playlists WHERE id=?').get(id)
  if (!playlist) throw Error('未找到个人歌单')
  // Only the host can resolve file names. Never promote an online row or an unlisted recording.
  const select = `SELECT t.file,t.title,t.artist,t.fileIdentity,t.available,t.awaitingLocation,t.unplayable
    FROM local_tracks t`
  const rows = whole
    ? db
        .prepare(
          `${select} WHERE t.listed=1 ORDER BY t.title COLLATE NOCASE,t.artist,t.id LIMIT 10001`,
        )
        .all()
    : db
        .prepare(
          select +
            ` JOIN playlist_tracks p ON p.track=t.id
        WHERE p.playlist=? AND t.listed=1 ORDER BY p.position,p.rowid LIMIT 10001`,
        )
        .all(id)
  if (!rows.length) throw Error('所选范围没有本地歌曲')
  if (rows.length > 10000) throw Error('单次最多同步一万首，请选择较小的歌单')
  const tracks = rows.map((row) => {
    const usable = row.available && !row.awaitingLocation && !row.unplayable && row.fileIdentity
    return {
      file: usable ? row.file : null,
      fileIdentity: usable ? row.fileIdentity : null,
      title: label(row.title, '未知歌曲'),
      artist: label(row.artist, '未知艺人'),
    }
  })
  return {
    id: whole ? libraryId(store) : `lan-playlist-${id}`,
    name: label(playlist.name, '电脑歌单'),
    tracks,
  }
}

// Resolve subscriptions once per folder and check the physical volume once per root.
// Keep only one representative path per verified root for the duration of the share.
function watchedSources(library, tracks) {
  const dirs = new Map()
  const roots = new Map()
  for (const track of tracks) {
    if (!track.file) continue
    const dir = path.dirname(track.file)
    if (!dirs.has(dir)) dirs.set(dir, library.watchedRoot(track.file))
    const root = dirs.get(dir)
    if (!root) continue
    if (!roots.has(root.dir)) roots.set(root.dir, { ...root, file: track.file, tracks: [] })
    roots.get(root.dir).tracks.push(track)
  }
  return roots
}

async function authorized(library, root) {
  const current = library.watchedRoot(root.file)
  return Boolean(
    root.identity &&
      current?.dir === root.dir &&
      current.identity === root.identity &&
      (await library.acceptsVolume(root.file)),
  )
}

function monitorAddress(tick) {
  const timer = setInterval(tick, 2000)
  timer.unref()
  return () => clearInterval(timer)
}

async function startServer(options) {
  const { startMusicShare } = await import('./music-lan-server.mjs')
  options.signal.throwIfAborted()
  if (!privateAddresses(networkInterfaces).includes(options.address)) throw Error('地址已移除')
  return startMusicShare(options)
}

const closed = Object.freeze({ status: 'closed', count: 0, size: 0, expiresAt: 0 })
export function registerMusicLan(
  bind,
  getStore,
  notify,
  { interfaces = networkInterfaces, monitor = monitorAddress, start = startServer } = {},
) {
  let current
  function stop() {
    const session = current
    current = undefined
    if (session) {
      session.cancel()
      session.abort.abort()
      session.server?.close()
      notify()
    }
    return closed
  }
  function inspect() {
    if (!current) return closed
    const { server, address, playlistId } = current
    if (!privateAddresses(interfaces).includes(address)) return stop()
    if (!server) return closed
    const { status, code, count, size, expiresAt } = server.state()
    if (status === 'closed' || expiresAt <= Date.now()) return stop()
    return {
      status,
      count,
      size,
      expiresAt,
      address,
      playlistId,
      ...(status === 'pending' ? { code } : {}),
    }
  }
  function state() {
    const snapshot = inspect()
    if (snapshot.status === 'waiting' || snapshot.status === 'pending')
      return { ...snapshot, link: current.server.link }
    return snapshot
  }
  async function open(address, playlistId) {
    stop()
    if (!privateAddresses(interfaces).includes(address)) throw Error('请选择当前可用的本机私网地址')
    const store = getStore()
    const playlist = scope(store, playlistId)
    const abort = new AbortController()
    const roots = watchedSources(store.library, playlist.tracks)
    let checking
    async function recheck() {
      try {
        for (const root of roots.values()) {
          const valid = await authorized(store.library, root)
          if (current !== session) return
          if (!valid) return stop()
        }
      } catch {
        if (current === session) stop()
      }
    }
    function tick() {
      if (current !== session || inspect().status === 'closed' || !roots.size) return
      checking ??= recheck().finally(() => {
        checking = undefined
      })
      return checking
    }
    const session = { address, playlistId, abort, tick, cancel: monitor(tick) }
    current = session
    const onChange = () => {
      if (current !== session || !session.server) return
      if (inspect().status !== 'closed') notify()
    }
    try {
      for (const root of roots.values()) {
        if (!(await authorized(store.library, root))) {
          for (const track of root.tracks) {
            track.file = null
            track.fileIdentity = null
          }
          roots.delete(root.dir)
        }
        root.tracks = []
        abort.signal.throwIfAborted()
      }
      const server = await start({ address, playlist, signal: abort.signal, onChange })
      if (current !== session) {
        server.close()
        return closed
      }
      session.server = server
      if (roots.size) await tick()
      if (current !== session) return closed
      const snapshot = state()
      if (snapshot.status !== 'closed') notify()
      return snapshot
    } catch {
      if (current !== session) return closed
      stop()
      throw Error('无法开启共享，请检查网络和曲目后重试')
    }
  }
  async function decide(code, approve) {
    const snapshot = inspect()
    if (snapshot.status !== 'pending') throw Error('此配对请求已失效')
    if (approve) {
      if (typeof code !== 'string' || !/^\d{6}$/.test(code) || snapshot.code !== code)
        throw Error('请核对手机上的六位验证码')
      const session = current
      await session.tick()
      if (current !== session || inspect().code !== code) throw Error('此配对请求已失效')
      session.server.approve(code)
    } else current.server.deny()
    return state()
  }
  function register(name, handler) {
    bind(name, (...args) => {
      if (args.length !== handler.length) throw Error('共享参数无效')
      return handler(...args)
    })
  }
  register('lanAddresses', () => privateAddresses(interfaces))
  register('lanStart', open)
  register('lanState', state)
  register('lanStop', stop)
  register('lanApprove', (code) => decide(code, true))
  register('lanDeny', () => decide(null, false))
  return (id) => {
    if (id === undefined || current?.playlistId === id) stop()
  }
}
