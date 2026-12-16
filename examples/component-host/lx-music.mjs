import { genres, popular, publicSongs } from './public-playlists.mjs'
import { playlistPlayback } from './playlist-playback.mjs'
import { playbackRepositories } from './playback-repositories.mjs'
import { catalogId, readSourceLink, inspectSource, sourceCatalog } from './lx-source-catalog.mjs'
import {
  titleMatch,
  artistMatches,
  inLibrary,
  searchRecommendation,
  recordingConstraints,
  recordingRank,
  recordingDisplayTitle,
  namesRequestedArtist,
} from './music-discovery.mjs'
import { CatalogUnavailable, platformSearch } from './lx-platform-search.mjs'
import {
  describeFailure,
  isStorageError,
  permission,
  explanations,
  verifyQueuePermission,
  checkEncoding,
} from './music-download-diagnosis.mjs'
export { inspectSource } from './lx-source-catalog.mjs'
import { publishDaily } from './music-recording-identity.mjs'
import { saveLyricReport, downloadLrc, hasLyricFile } from './music-lyrics.mjs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, lstatSync, unlinkSync } from 'node:fs'
import { readFile, rm, lstat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { parseFile } from 'music-metadata'
import { runSource, SourceRequestError } from './lx-runtime.mjs'
import { sourceRequest, openPublic } from './lx-net.mjs'
import { verifyAudio, AudioDecodeError } from './lx-audio-check.mjs'
import { pathKey, openAudio } from './music/local-files.mjs'
import { albumTags } from './music/albums.mjs'
import { chooseQuality, getMusicPreferences } from './music-preferences.mjs'
import { wantsDouyinChart } from './recommendation-weight.mjs'
import { publish } from './music/store.mjs'

class SourceDownloadError extends Error {}
class AddressError extends SourceDownloadError {
  kind = 'address'
}
class BrokenAddress extends AddressError {}
class TransferError extends SourceDownloadError {}
class TransferDeadline extends TransferError {}
class InvalidAudio extends SourceDownloadError {
  kind = 'unusable'
}
class RecordingError extends Error {
  constructor(kind, message) {
    super(message)
    this.kind = kind
  }
}
// Each source can stop waiting independently. Abort the underlying query when its last reader leaves.
async function sharedQuery(cache, key, signal, read) {
  signal.throwIfAborted()
  let entry = cache.get(key)
  if (!entry) {
    const controller = new AbortController()
    entry = { controller, readers: 0, done: false }
    cache.set(key, entry)
    entry.result = read(controller.signal).then(
      (data) => {
        entry.done = true
        if (cache.size > 128) {
          for (const [oldKey, value] of cache) {
            if (value.done) cache.delete(oldKey)
            if (cache.size <= 128) break
          }
        }
        return data
      },
      (error) => {
        if (cache.get(key) === entry) cache.delete(key)
        throw error
      },
    )
  }
  entry.readers++
  let abort
  try {
    return await Promise.race([
      entry.result,
      new Promise((_, reject) => {
        abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
      }),
    ])
  } finally {
    signal.removeEventListener('abort', abort)
    if (!--entry.readers && !entry.done) {
      if (cache.get(key) === entry) cache.delete(key)
      entry.controller.abort()
    }
  }
}
// Search and permission probes are read-only. Only the consumer of a match can publish.
async function* availableSources(sources, probe, signal, parallel) {
  const controller = new AbortController()
  const searchSignal = AbortSignal.any([signal, controller.signal])
  const pending = new Map()
  let next = 0
  function start() {
    const index = next++
    const src = sources[index]
    pending.set(
      index,
      Promise.resolve()
        .then(() => probe(src, searchSignal))
        .then(
          (candidate) => ({ index, src, candidate }),
          (error) => ({ index, src, error }),
        ),
    )
  }
  try {
    while (next < sources.length || pending.size) {
      signal.throwIfAborted()
      if (!pending.size) start()
      // Give the selected source a head start. Fast successful requests usually need no alternatives.
      let timer
      const contenders = [...pending.values()]
      if (next < sources.length && pending.size < parallel)
        contenders.push(
          new Promise((resolve) => {
            timer = setTimeout(resolve, 150)
          }),
        )
      let result
      try {
        result = await Promise.race(contenders)
      } finally {
        clearTimeout(timer)
      }
      signal.throwIfAborted()
      if (!result) {
        start()
        continue
      }
      pending.delete(result.index)
      yield result
    }
  } finally {
    controller.abort()
    await Promise.all(pending.values())
  }
}
function failureKind(error) {
  if (error.kind) return error.kind
  if (error instanceof CatalogUnavailable) return 'network'
  if (error instanceof SourceDownloadError) return 'download'
  if (error instanceof SourceRequestError) return 'source-request'
  if (isStorageError(error)) return 'storage'
  return error.name === 'TimeoutError' ? 'network' : 'other'
}
const text = (v) => (typeof v === 'string' ? v.trim().slice(0, 256) : '')
function searchCoverAddress(row) {
  const value = row?.picUrl || row?.imgUrl || row?.meta?.picUrl
  if (typeof value !== 'string' || value.length > 2048) return
  try {
    const url = new URL(value)
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      /^(?:p[0-9]+\.music\.126\.net|y\.gtimg\.cn|imge?\.kugou\.com)$/i.test(url.hostname)
    )
      return url.href
  } catch {
    /* Source has no usable artwork. */
  }
}
function recordingQualities(source, row) {
  if (source.search || !['tx', 'kg'].includes(source.platform) || !Array.isArray(row.types))
    return source.quality
  return source.quality.filter((q) => row.types?.some((t) => t.type === q))
}
async function versions(source, row, signal, limit = 20, page = 1, offset = 0) {
  const keyword = [row.title, row.artist === '未知艺人' ? '' : row.artist].filter(Boolean).join(' ')
  if (source.search)
    return runSource(
      source.code,
      {
        action: 'search',
        source: source.platform,
        info: { keyword, limit, page, offset },
      },
      signal,
    )
  if (source.platform === 'tx' || source.platform === 'kg')
    return platformSearch(source.platform, keyword, page, limit, signal)
  let response
  try {
    response = await sourceRequest(
      `https://music.163.com/api/search/get?type=1&limit=${limit}&offset=${offset}&s=` +
        encodeURIComponent(keyword),
      { signal },
    )
  } catch {
    signal.throwIfAborted()
    throw new RecordingError('network', '无法连接在线目录，请检查网络后重试')
  }
  if (response.statusCode !== 200)
    throw new RecordingError(
      'network',
      '在线目录请求失败（HTTP ' + response.statusCode + '），请重试',
    )
  const { code, result } = response.body ?? {}
  if (code !== undefined && code !== 200)
    throw new RecordingError('network', '在线目录请求失败（业务码 ' + code + '）')
  const songs = result?.songs
  if (code === 200 && result?.songCount === 0 && songs === undefined) return []
  if (!Array.isArray(songs)) throw new RecordingError('network', '在线目录暂时不可用')
  const grants = response.body.result.privileges ?? response.body.privileges
  const privileges = new Map(Array.isArray(grants) ? grants.map((p) => [String(p.id), p]) : [])
  return songs
    .filter((s) => s && s.id != null)
    .map((s) => {
      const flags = [s, s.meta, s.privilege, privileges.get(String(s.id))].filter(Boolean)
      const rights = flags.flatMap((f) => [f.allowPermanentSave, f.permanentDownload])
      return {
        name: s.name,
        titleAliases: [
          ...(Array.isArray(s.alias) ? s.alias : []),
          ...(Array.isArray(s.transNames) ? s.transNames : []),
        ].filter((v) => typeof v === 'string'),
        artistCredits: s.artists?.map((a) => ({ name: a.name })),
        singer: s.artists?.map((a) => a.name).join('/'),
        artistAliases: s.artists?.map((a) =>
          [a.name, ...(a.alias ?? []), a.trans].filter((v) => typeof v === 'string'),
        ),
        albumName: s.album?.name,
        picUrl: s.album?.picUrl,
        catalogCoverId: s.album?.id && /^\d+$/.test(String(s.id)) ? String(s.id) : undefined,
        durationSeconds: Number(s.duration) / 1000,
        id: String(s.id),
        songmid: String(s.id),
        source: 'wy',
        meta: { wy: { id: String(s.id) } },
        allowPermanentSave: rights.includes(false)
          ? false
          : rights.includes(true)
            ? true
            : undefined,
        trial: flags.some((f) => f.trial || f.isPreview || f.freeTrialInfo),
        downloadable: flags.some((f) => f.downloadable === false || f.dl === 0) ? false : undefined,
      }
    })
}
// A playback bitrate and a maximum catalog bitrate are not download entitlements.
async function freeDownloadQualities(ids, signal) {
  const result = new Map()
  const query = encodeURIComponent(JSON.stringify(ids.map((id) => ({ id }))))
  let response
  try {
    response = await sourceRequest('https://music.163.com/api/v3/song/detail?c=' + query, {
      signal,
    })
  } catch {
    signal.throwIfAborted()
    throw new RecordingError('network', '无法核实网易云录音下载权限')
  }
  if (response.statusCode !== 200)
    throw new RecordingError('network', '权限查询失败（HTTP ' + response.statusCode + '）')
  for (const grant of response.body?.privileges ?? []) {
    if (!ids.includes(String(grant.id))) continue
    const free = []
    if (grant.code === 0 && grant.st === 0 && grant.fee === 0 && grant.dl > 0 && !grant.preSell) {
      for (const [quality, rate] of [
        ['128k', 128000],
        ['320k', 320000],
        ['flac', 999000],
      ]) {
        if (
          grant.dl >= rate &&
          grant.chargeInfoList?.some((r) => r.rate === rate && r.chargeType === 0)
        )
          free.push(quality)
      }
    }
    if (free.length || grant.dl === 0) result.set(String(grant.id), free)
  }
  return result
}
function durationSeconds(row) {
  const sec = Number(row.durationSeconds ?? row._interval)
  if (Number.isFinite(sec) && sec > 0) return sec
  const time = typeof row.interval === 'string' && /^(\d+):([0-5]\d)$/.exec(row.interval)
  return time ? Number(time[1]) * 60 + Number(time[2]) : undefined
}
function searchRows(page) {
  const rows = Array.isArray(page) ? page : (page?.items ?? page?.list ?? page?.songs)
  if (!Array.isArray(rows)) throw Error('源返回了无效的版本列表')
  return rows
}
async function downloadResults(source, track, signal, wantedRecording) {
  const results = []
  const seen = new Set()
  const pages = new Set()
  let offset = 0
  for (let page = 1; page <= 50 && results.length < 50; page++) {
    let data
    try {
      data = await versions(source, track, signal, 50, page, offset)
    } catch (error) {
      signal.throwIfAborted()
      if (results.length && error instanceof CatalogUnavailable)
        return { rows: results, partial: true }
      throw error
    }
    signal.throwIfAborted()
    const rows = searchRows(data)
    if (!rows.length) break
    const signature = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
    if (pages.has(signature)) break
    pages.add(signature)
    for (const row of rows) {
      if (
        !text(row?.name) ||
        (row.source && row.source !== source.platform) ||
        JSON.stringify(row).length > 16384
      )
        continue
      const recording = recordingId(source, row)
      if (wantedRecording !== undefined) {
        if (recording === wantedRecording) return { rows: [row], partial: false }
        continue
      }
      const identity = JSON.stringify([row.source ?? source.platform, recording ?? row])
      if (seen.has(identity)) continue
      seen.add(identity)
      results.push(row)
      if (results.length === 50) break
    }
    offset += rows.length
    if (data.hasMore === false || (Number.isFinite(data.total) && offset >= data.total)) break
  }
  return { rows: results, partial: false }
}
function extension(format) {
  if (format.container === 'FLAC') return '.flac'
  if (format.container === 'WAVE') return '.wav'
  if (format.container === 'MPEG' && /layer 3/i.test(format.codec ?? '')) return '.mp3'
  if (/M4A|isom|mp4/i.test(format.container ?? '') && /AAC|ALAC|MPEG-4/i.test(format.codec ?? ''))
    return '.m4a'
  throw new InvalidAudio('返回的文件不是支持的音频格式')
}
function rememberCopy(store, version, local, automatic) {
  if (automatic && version.source && version.platform)
    store.db
      .prepare('INSERT OR REPLACE INTO recent_daily_sources VALUES(?,?)')
      .run(version.source, version.platform)
  store.db
    .prepare(
      'INSERT OR REPLACE INTO recording_copies(version,local,automatic,source,platform,sourceId,quality,digest,artScope) VALUES(?,?,?,?,?,?,?,?,?)',
    )
    .run(
      version.key,
      local,
      Number(automatic),
      version.source,
      version.platform,
      version.sourceId,
      version.quality,
      version.digest,
      version.artScope ?? null,
    )
}
export function publishToLibrary(temp, row, store, version, dailyId, replacing) {
  const file = row.file
  const before = lstatSync(temp, { bigint: true })
  store.db.exec('BEGIN IMMEDIATE')
  let published = false
  try {
    const indexed = store.db
      .prepare('SELECT id FROM local_tracks WHERE path_key=?')
      .get(pathKey(file))
    if (replacing) {
      const previous = store.db.prepare('SELECT file FROM local_tracks WHERE id=?').get(replacing)
      if (!previous || lstatSync(previous.file, { throwIfNoEntry: false }))
        throw Error('原歌曲文件已发生变化，请刷新曲库')
    }
    if (!dailyId && indexed && indexed.id !== replacing)
      throw Error('目标路径已有曲库记录，请选择其他目录')
    store.library.upsert(
      {
        ...row,
        size: Number(before.size),
        identity: [before.dev, before.ino, before.birthtimeNs].join(':'),
      },
      replacing,
    )
    store.db
      .prepare('UPDATE local_tracks SET importedOrigin=? WHERE path_key=?')
      .run(dailyId ? 'daily' : 'download', pathKey(file))
    if (version) {
      const local = store.db
        .prepare('SELECT id FROM local_tracks WHERE path_key=?')
        .get(pathKey(file)).id
      rememberCopy(store, version, local, !!dailyId)
      if (dailyId) {
        markSaved(store, dailyId, local)
        store.db
          .prepare(`INSERT INTO daily_downloads(local,batch,file,digest,identity)
          SELECT ?,batch,?,?,? FROM items WHERE id=?
          ON CONFLICT(local) DO UPDATE SET batch=excluded.batch,file=excluded.file,
          digest=excluded.digest,identity=excluded.identity`)
          .run(
            local,
            file,
            version.digest,
            [before.dev, before.ino, before.birthtimeNs].join(':'),
            dailyId,
          )
      }
    }
    publish(temp, file)
    published = true
    store.db.exec('COMMIT')
  } catch (e) {
    if (store.db.isTransaction) store.db.exec('ROLLBACK')
    if (published) {
      const actual = lstatSync(file, { bigint: true, throwIfNoEntry: false })
      if (actual?.ino === before.ino && actual.dev === before.dev) unlinkSync(file)
    }
    throw e
  }
}
export async function saveRecording(
  url,
  dir,
  info,
  store,
  signal,
  auditionId,
  version,
  dailyId,
  replacing,
) {
  const temp = path.join(dir, '.fitbay-' + randomUUID() + '.part')
  try {
    const connection = new AbortController()
    const deadline = AbortSignal.timeout(240000)
    const connectionTimer = setTimeout(() => connection.abort(), 12000)
    const res = await openPublic(url, {
      signal: AbortSignal.any([signal, connection.signal, deadline]),
    })
      .catch((error) => {
        signal.throwIfAborted()
        if (connection.signal.aborted || deadline.aborted)
          throw new TransferDeadline('连接音频服务器超时')
        throw new SourceDownloadError(error.message)
      })
      .finally(() => clearTimeout(connectionTimer))
    if (res.statusCode !== 200) {
      res.destroy()
      if (res.statusCode === 410) throw new BrokenAddress('音频地址已永久移除（HTTP 410）')
      throw new SourceDownloadError('音频服务器拒绝下载（HTTP ' + res.statusCode + '）')
    }
    res.setTimeout(dailyId ? 10000 : 120000, () =>
      res.destroy(new TransferError('音频传输超时，请稍后重试')),
    )
    const hash = version && createHash('sha256')
    let size = 0
    const limit = new Transform({
      transform(chunk, _encoding, cb) {
        hash?.update(chunk)
        size += chunk.length
        if (size > 512 * 1024 * 1024) cb(new RecordingError('unusable', '音频超过单曲大小限制'))
        else cb(null, chunk)
      },
    })
    try {
      await pipeline(res, limit, createWriteStream(temp, { flags: 'wx' }), {
        signal,
      })
    } catch (error) {
      signal.throwIfAborted()
      if (deadline.aborted || error.name === 'TimeoutError')
        throw new TransferDeadline('完整录音未能在传输时限内下载')
      if (
        ['ECONNRESET', 'ETIMEDOUT', 'ERR_STREAM_PREMATURE_CLOSE', 'ABORT_ERR'].includes(error.code)
      )
        throw new TransferError('音频传输中断，请稍后重试')
      throw error
    }
    if (version) version.digest = hash.digest('hex')
    if (dailyId) store.status(dailyId, '正在校验')
    if (dailyId && store.ignoresRecording('content', version.digest)) {
      store.status(dailyId, '已跳过')
      return ''
    }
    const { format, common } = await parseFile(temp, {
      duration: true,
      skipCovers: true,
    }).catch((error) => {
      if (error.syscall) throw error
      throw new InvalidAudio('返回的文件不是有效音频')
    })
    if (!(Number.isFinite(format.duration) && format.duration > 0))
      throw new InvalidAudio('音频时长无效')
    if (
      (dailyId || info.scoped) &&
      Number.isFinite(info.durationSeconds) &&
      info.durationSeconds > 0 &&
      Math.abs(info.durationSeconds - format.duration) > Math.max(3, info.durationSeconds * 0.025)
    )
      throw new InvalidAudio('音频时长与所选完整录音不符')
    if (info.expectedQuality) checkEncoding(format, info.expectedQuality, InvalidAudio)
    const name = (info.singer + ' - ' + info.name)
      .normalize()
      .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
      .slice(0, 140)
      .trim()
      .replace(/[. ]+$/, '')
    let filename =
      (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? '_' : '') +
      name +
      (dailyId ? ' - ' + version.key.slice(0, 12) : '') +
      extension(format)
    let file = path.join(dir, filename)
    signal.throwIfAborted()
    if (
      !auditionId &&
      (await lstat(file).then(
        () => true,
        (e) => {
          if (e.code === 'ENOENT') return false
          throw e
        },
      ))
    ) {
      if (!dailyId && !info.scoped) throw Error('目标文件已存在，请选择其他目录')
      const ext = extension(format)
      const suffix = dailyId
        ? randomUUID()
        : createHash('sha256')
            .update(JSON.stringify([version.artScope, version.platform, version.sourceId]))
            .digest('hex')
            .slice(0, 12)
      filename = filename.slice(0, -ext.length) + '-' + suffix + ext
      file = path.join(dir, filename)
    }
    await verifyAudio(temp, signal).catch((error) => {
      if (error instanceof AudioDecodeError) throw new InvalidAudio(error.message)
      throw error
    })
    signal.throwIfAborted()
    const metadata = {
      file,
      title: (dailyId && info.name) || text(common.title) || info.name,
      artist: (dailyId && info.singer) || text(common.artist) || info.singer || '未知艺人',
      album: (dailyId && text(info.albumName)) || text(common.album) || text(info.albumName),
      ...albumTags(common),
      duration: format.duration,
      language: text(common.language),
    }

    if (auditionId) store.cacheOnline(auditionId, temp, metadata, extension(format))
    else if (dailyId) {
      let published = false
      const match = await publishDaily(
        store,
        temp,
        size,
        format.duration,
        version.digest,
        signal,
        () => {
          // A sibling candidate can finish after preflight, even with different encoded bytes.
          const siblings = store.db
            .prepare(
              `SELECT t.title,t.artist,c.platform,c.sourceId FROM items current
             JOIN recommendation_runs run ON run.batch=current.batch
             JOIN items i ON i.batch=current.batch AND i.id!=current.id
             JOIN recommended_items r ON r.item=i.id JOIN local_tracks t ON t.id=r.local
             LEFT JOIN recording_copies c ON c.local=t.id WHERE current.id=?`,
            )
            .all(dailyId)
          if (
            siblings.some(
              (r) => r.platform === version.platform && r.sourceId === version.sourceId,
            ) ||
            inLibrary(metadata, siblings)
          ) {
            store.db
              .prepare(
                "UPDATE recommended_items SET error='本批已有同一录音',diagnosis='duplicate' WHERE item=?",
              )
              .run(dailyId)
            store.status(dailyId, '已在曲库')
            return
          }
          publishToLibrary(temp, metadata, store, version, dailyId)
          published = true
        },
      )
      if (match) {
        if (
          store.db
            .prepare('SELECT 1 FROM recommended_items WHERE item=? AND local=?')
            .get(dailyId, match.local)
        ) {
          if (match.kind === 'SHA-256') rememberCopy(store, version, match.local, true)
          markSaved(store, dailyId, match.local)
          return ''
        }
        store.db
          .prepare("UPDATE recommended_items SET error=?,diagnosis='duplicate' WHERE item=?")
          .run('本地曲库已有相同录音（' + match.kind + '）', dailyId)
        store.status(dailyId, '已在曲库')
        return ''
      }
      if (!published) return ''
    } else publishToLibrary(temp, metadata, store, version, undefined, replacing)
    return filename
  } finally {
    await rm(temp, { force: true })
  }
}
function onlineRecordingId(source, platform, recording, publicSearch = false) {
  return (
    'online-recording-' +
    createHash('sha256')
      .update(JSON.stringify([source, platform, recording, ...(publicSearch ? ['public'] : [])]))
      .digest('hex')
  )
}
function recordingId(src, row) {
  const id =
    (src.platform === 'kg' && !src.search ? row.hash : undefined) ??
    row.songmid ??
    row.id ??
    row.hash ??
    row.meta?.[src.platform]?.id
  return ['number', 'string'].includes(typeof id) && String(id).trim() ? String(id) : null
}
// Persist LX recording identifiers only. A provider may put signed URLs in arbitrary search fields.
function artistCreditNames(row) {
  return Array.isArray(row.artistCredits)
    ? row.artistCredits
        .slice(0, 64)
        .map((a) => ({ name: text(a?.name) }))
        .filter((a) => a.name)
    : undefined
}
function durableRecording(src, row) {
  const out = {
    source: src.platform,
    nativeCatalog: !src.search,
    catalogScope: artworkScope(src),
    name: text(row.name),
    singer: text(row.singer),
    albumName: text(row.albumName),
  }
  const identifier = (v) =>
    (typeof v === 'number' && Number.isFinite(v)) ||
    (typeof v === 'string' && /^[\p{L}\p{N}._:-]{1,256}$/u.test(v))
  for (const key of [
    'id',
    'songmid',
    'songId',
    'isrc',
    'strMediaMid',
    'albumId',
    'albumMid',
    'albumAudioId',
    'hash',
    'interval',
    'durationSeconds',
    '_interval',
  ])
    if (identifier(row[key])) out[key] = row[key]
  const metaId = row.meta?.[src.platform]?.id
  if (identifier(metaId)) out.meta = { [src.platform]: { id: metaId } }
  for (const key of [
    'trial',
    'isPreview',
    'allowPermanentSave',
    'permanentDownload',
    'downloadable',
  ])
    if (typeof row[key] === 'boolean') out[key] = row[key]
  if (row.meta?.allowPermanentSave === false) out.allowPermanentSave = false
  if (row.freeTrialInfo) out.isPreview = true
  if (Array.isArray(row.types)) {
    out.types = row.types
      .filter((t) => src.quality.includes(t?.type))
      .map((t) => (identifier(t.hash) ? { type: t.type, hash: t.hash } : { type: t.type }))
    out._types = Object.fromEntries(out.types.map(({ type, ...info }) => [type, info]))
  }
  return out
}
function artworkScope(src) {
  return src.search ? createHash('sha256').update(src.code).digest('hex') : ''
}
function versionInfo(src, row, quality) {
  const id = recordingId(src, row)
  if (id === null) return null
  const key = createHash('sha256')
    .update(JSON.stringify([src.name, src.platform, String(id), quality]))
    .digest('hex')
  return {
    key,
    source: src.name,
    platform: src.platform,
    sourceId: String(id),
    artScope: artworkScope(src),
    quality,
  }
}
async function verifiedCopy(store, identity, signal, localId) {
  const copies = store.db
    .prepare(
      `SELECT t.*,c.digest FROM recording_copies c JOIN local_tracks t ON t.id=c.local
    WHERE c.version=? AND c.artScope=? AND c.digest IS NOT NULL ORDER BY c.automatic DESC`,
    )
    .all(identity.key, identity.artScope)
  for (const row of copies) {
    if (localId && row.id !== localId) continue
    if (!(await store.library.verify(row))) continue
    try {
      const handle = await openAudio(row.file)
      const before = await handle.stat({ bigint: true })
      const hash = createHash('sha256')
      for await (const chunk of handle.createReadStream({ signal })) hash.update(chunk)
      const after = await lstat(row.file, { bigint: true })
      if (
        before.dev === after.dev &&
        before.ino === after.ino &&
        before.mtimeNs === after.mtimeNs &&
        before.size === after.size &&
        hash.digest('hex') === row.digest &&
        store.db.prepare('SELECT 1 FROM local_tracks WHERE id=? AND file=?').get(row.id, row.file)
      )
        return row
    } catch {
      signal.throwIfAborted()
    }
  }
}
function markSaved(store, id, local) {
  const update = store.db
    .prepare("UPDATE recommended_items SET local=?,error='',diagnosis='',summary='' WHERE item=?")
    .run(local, id)
  if (!update.changes) throw Error('推荐已过期')
  store.status(id, '已入库')
}
export function registerLx(bind, getStore, dialog, lyricsSaved, recordingsSaved) {
  let transferRates
  const sourceKey = (src) => JSON.stringify([src.name, src.platform])
  let active = null
  let searchTask
  let activeScope
  let activeTask
  const reservations = new Set()
  const waiters = new Set()
  const downloads = []
  bind('downloadTasks', () => downloads)
  bind('cancelDownloadTask', (id) => {
    if (activeScope === 'download' && activeTask && activeTask.id === id) active?.abort()
  })
  function downloadTask(title, id = randomUUID()) {
    const task = { id, title, status: '下载中', detail: '' }
    downloads.unshift(task)
    if (downloads.length > 50) {
      const index = downloads.findLastIndex((entry) => !['等待中', '下载中'].includes(entry.status))
      if (index >= 0) downloads.splice(index, 1)
    }
    return task
  }
  const matches = new Map()
  const source = () => {
    const saved = getStore().get('lx-source')
    return saved ? JSON.parse(saved) : null
  }
  async function currentSource(signal, withPlatforms = false) {
    const saved = getStore().get('lx-source')
    if (!saved) return null
    const current = JSON.parse(saved)
    if (current.permissionsVersion === 1 && (!withPlatforms || current.catalogVersion === 2))
      return current
    const parsed = await inspectSource(current.code, signal, current.platform)
    signal.throwIfAborted()
    if (getStore().get('lx-source') !== saved) throw Error('音乐源已变更，请重试')
    catalog().install(parsed, null, true)
    return parsed
  }
  const exclusive =
    (fn, scope) =>
    async (...args) => {
      if (scope === 'search') {
        searchTask?.abort()
        const controller = new AbortController()
        searchTask = controller
        try {
          return await fn(controller.signal, ...args)
        } finally {
          if (searchTask === controller) searchTask = undefined
        }
      }
      if (active && !active.signal.aborted) throw Error('请等待当前音乐源操作完成')
      const task = new AbortController()
      active = task
      activeScope = scope
      try {
        return await fn(task.signal, ...args)
      } finally {
        if (active === task) {
          active = null
          for (const wake of waiters) wake()
          waiters.clear()
        }
      }
    }
  let bank,
    bootstrap,
    retryTimer,
    bootstrapRun,
    retryDelay = 5000
  function startBootstrap(notify) {
    if (bootstrap) return
    const store = getStore()
    if (store.get('lx-bootstrap') === 'done') return
    if (!store.get('lx-bootstrap') && store.get('lx-source')) return
    store.set('lx-bootstrap', 'pending')
    const job = new AbortController()
    bootstrap = job
    async function sync() {
      const work = catalog().synchronize(job.signal, undefined, notify)
      bootstrapRun = work
      let complete = false
      try {
        complete = await work
      } catch {
        /* Offline startup retries while the component remains open. */
      }
      if (job.signal.aborted) return
      bootstrapRun = undefined
      if (complete && store.get('lx-source')) {
        store.set('lx-bootstrap', 'done')
        return
      }
      retryTimer = setTimeout(sync, retryDelay)
      retryTimer.unref()
      retryDelay = Math.min(60000, retryDelay * 2)
    }
    retryTimer = setTimeout(sync, 300)
    retryTimer.unref()
  }
  const catalog = () => {
    if (!bank) {
      const { db } = getStore()
      bank = sourceCatalog(db)
      // Adopt a baseline for failures from releases that did not save the attempted sources.
      db.prepare(
        "UPDATE recommended_items SET attemptSources=? WHERE attemptSources='' AND diagnosis!='' AND item IN (SELECT id FROM items WHERE status='待重试')",
      ).run(bank.configuration())
    }
    return bank
  }
  const repositories = () => playbackRepositories(getStore(), catalog())
  function refreshRecommendationSources(signal, catalogSync) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(60000)])
    return Promise.allSettled([
      catalogSync ? catalogSync() : catalog().synchronize(deadline),
      repositories().refresh(deadline),
    ])
  }
  let playbackRefresh
  function refreshPlayback(scope) {
    if (playbackRefresh?.scope === scope) return playbackRefresh.work
    playbackRefresh?.controller.abort()
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])
    const work = Promise.allSettled([
      bootstrapRun ?? catalog().synchronize(signal),
      repositories().refresh(signal),
    ])
    playbackRefresh = { scope, controller, work }
    return work
  }
  const playback = playlistPlayback({
    store: getStore,
    search: downloadResults,
    identify: recordingId,
    qualities: recordingQualities,
    availableSources,
    address: recordingAddress,
    preferred: () => getMusicPreferences(getStore()).previewQuality,
    refresh: refreshPlayback,
  })
  bind('setPlaybackRepository', (url, enabled) => {
    repositories().configure(url, enabled)
    playbackRefresh?.controller.abort()
    playbackRefresh = undefined
  })
  bind('choosePlaybackVersion', playback.choose)
  bind('lxSources', async () => {
    await catalog().upgrade()
    return {
      ...catalog().list(),
      repositories: repositories().read(),
      configuration: catalog().configuration(),
    }
  })
  bind(
    'lxRefreshCatalog',
    exclusive((signal) => catalog().refresh(signal), 'import'),
  )
  bind(
    'lxImportSelected',
    exclusive((signal, ids) => catalog().importSelected(ids, signal), 'import'),
  )
  bind('lxSelectSource', (id) => {
    catalog().select(id)
    playback.clear()
    matches.clear()
  })
  bind('lxInfo', () => source()?.name ?? '')
  bind('searchHistory', (action = 'list', keyword) => {
    const store = getStore()
    const words = JSON.parse(store.get('music-search-history') || '[]')
    if (action === 'list') return words
    if (
      action !== 'clear' &&
      (typeof keyword !== 'string' || !keyword.trim() || keyword.length > 256)
    )
      throw Error('无效搜索词')
    const next = action === 'clear' ? [] : words.filter((word) => word !== keyword.trim())
    if (action === 'add') next.unshift(keyword.trim())
    else if (action !== 'clear' && action !== 'remove') throw Error('无效历史操作')
    store.set('music-search-history', JSON.stringify(next.slice(0, 6)))
    return next.slice(0, 6)
  })
  const coverDetails = new Map()
  const loadingCovers = new Map()
  function rememberArtwork(src, row) {
    const recording = recordingId(src, row)
    const address = searchCoverAddress(row)
    const catalogId =
      !src.search && src.platform === 'wy' && /^\d+$/.test(row.catalogCoverId ?? '')
        ? row.catalogCoverId
        : null
    if (!recording || (!address && !catalogId)) return
    getStore()
      .db.prepare(`INSERT INTO recording_artwork(scope,platform,recording,address,catalogId) VALUES(?,?,?,?,?)
      ON CONFLICT(scope,platform,recording) DO UPDATE SET
      image=CASE WHEN (excluded.address IS NOT NULL AND excluded.address IS NOT address)
        OR (excluded.catalogId IS NOT NULL AND excluded.catalogId IS NOT catalogId) THEN NULL ELSE image END,address=coalesce(excluded.address,address),catalogId=coalesce(excluded.catalogId,catalogId)`)
      .run(artworkScope(src), src.platform, recording, address ?? null, catalogId)
  }
  function readArtwork(platform, recording, scope) {
    const db = getStore().db
    const record = db
      .prepare('SELECT * FROM recording_artwork WHERE platform=? AND recording=? AND scope=?')
      .get(platform, recording, scope)
    if (!record || record.image) return record?.image ?? null
    const key = JSON.stringify([platform, recording, scope, record.address, record.catalogId])
    if (loadingCovers.has(key)) return loadingCovers.get(key)
    const pending = fetchArtwork(platform, record.address, record.catalogId)
      .then((image) => {
        if (image)
          db.prepare(
            'UPDATE recording_artwork SET image=? WHERE platform=? AND recording=? AND scope=? AND address IS ? AND catalogId IS ?',
          ).run(image, platform, recording, scope, record.address, record.catalogId)
        return image
      })
      .finally(() => loadingCovers.delete(key))
    loadingCovers.set(key, pending)
    return pending
  }
  bind('searchCover', (key) => {
    const match = matches.get(key)
    if (!match) return null
    const src = { platform: match.platform, search: match.customSearch, code: match.sourceCode }
    rememberArtwork(src, match.row)
    const id = recordingId(src, match.row)
    return id
      ? readArtwork(src.platform, id, artworkScope(src))
      : fetchArtwork(src.platform, searchCoverAddress(match.row))
  })
  async function fetchArtwork(platform, address, catalogId) {
    // Resolve thumbnails in small batches only when their first recording scrolls into view.
    if (!address && platform === 'wy' && catalogId) {
      const ids = [...matches.values()]
        .filter(
          (candidate) =>
            !candidate.customSearch && candidate.platform === 'wy' && candidate.row.catalogCoverId,
        )
        .map((candidate) => candidate.row.catalogCoverId)
      const start = Math.floor(ids.indexOf(catalogId) / 8) * 8
      const batch = start < 0 ? [catalogId] : ids.slice(start, start + 8)
      const batchKey = JSON.stringify(batch)
      let request = coverDetails.get(batchKey)
      if (!request) {
        const query = encodeURIComponent(JSON.stringify(batch.map((id) => ({ id }))))
        request = sourceRequest('https://music.163.com/api/v3/song/detail?c=' + query, {
          timeout: 5000,
        }).then(
          ({ statusCode, body }) =>
            new Map(
              statusCode === 200 && body?.code === 200 && Array.isArray(body.songs)
                ? body.songs.map((song) => [
                    String(song.id),
                    searchCoverAddress({ picUrl: song.al?.picUrl }),
                  ])
                : [],
            ),
        )
        coverDetails.set(batchKey, request)
        void request.then(
          (rows) => {
            if (!rows.size && coverDetails.get(batchKey) === request) coverDetails.delete(batchKey)
          },
          () => coverDetails.delete(batchKey),
        )
      }
      address = (await request).get(catalogId)
      if (address) {
        const small = new URL(address)
        small.searchParams.set('param', '96y96')
        address = small.href
      }
    }
    if (!address) return null
    const response = await openPublic(address, { signal: AbortSignal.timeout(5000) })
    try {
      if (response.statusCode !== 200) return null
      const chunks = []
      let length = 0
      for await (const chunk of response) {
        length += chunk.length
        if (length > 512 * 1024) return null
        chunks.push(chunk)
      }
      const bytes = Buffer.concat(chunks)
      const mime = bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
        ? 'jpeg'
        : bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          ? 'png'
          : ''
      return mime ? 'data:image/' + mime + ';base64,' + bytes.toString('base64') : null
    } finally {
      response.destroy()
    }
  }

  bind(
    'lxImport',
    exclusive(async (signal, link) => {
      let code
      if (link !== undefined) code = await readSourceLink(link, signal)
      else {
        const file = await dialog.showOpenDialog({
          title: '导入洛雪音乐源',
          properties: ['openFile'],
          filters: [{ name: '洛雪音乐源', extensions: ['js'] }],
        })
        if (file.canceled) return
        const selected = file.filePaths[0],
          stat = await lstat(selected)
        if (!stat.isFile() || stat.size > 1024 * 1024) throw Error('请选择 1 MB 以内的 JS 源文件')
        code = await readFile(selected, 'utf8')
      }
      const next = await inspectSource(code, signal)
      signal.throwIfAborted()
      catalog().install(next, catalogId(link), true)
      matches.clear()
    }, 'import'),
  )
  bind(
    'lxSearch',
    exclusive(async (signal, id, platform) => {
      const selected = await currentSource(signal, platform !== undefined)
      if (!selected) throw Error('请先导入洛雪音乐源')
      const names = { wy: '网易云音乐', tx: 'QQ 音乐', kg: '酷狗音乐' }
      if (platform !== undefined && !Object.hasOwn(names, platform)) throw Error('无效的下载平台')
      if (platform && !selected.platforms?.[platform])
        throw Error('当前音乐源不支持' + names[platform] + '的搜索和下载，请更换音乐源')
      const src = platform ? { ...selected, ...selected.platforms[platform] } : selected
      let track
      if (typeof id === 'string') {
        track = id.startsWith('local-') ? getStore().library.row(id) : getStore().item(id)
      } else if (
        typeof id?.title === 'string' &&
        id.title.length <= 256 &&
        typeof id.artist === 'string' &&
        id.artist.length <= 256 &&
        (id.title.trim() || id.artist.trim())
      ) {
        track = { title: id.title.trim(), artist: id.artist.trim() }
      }
      if (!track) throw Error('无效曲目')
      matches.clear()
      coverDetails.clear()
      const audition = typeof id === 'string' && !id.startsWith('local-')
      const { rows, partial } = audition
        ? {
            rows: searchRows(await versions(src, track, signal)),
            partial: false,
          }
        : await downloadResults(src, track, signal)
      signal.throwIfAborted()
      if (!Array.isArray(rows)) throw Error('源返回了无效的版本列表')
      const localCopy = getStore().db.prepare(`SELECT t.id FROM recording_copies c
        JOIN local_tracks t ON t.id=c.local
        WHERE c.platform=? AND c.sourceId=? AND c.artScope=? AND t.available=1 AND t.awaitingLocation=0
        ORDER BY t.id LIMIT 1`)
      const scope = artworkScope(src)
      const sourceId = catalog().list().active
      const items = []
      for (const row of audition ? rows.slice(0, 20) : rows) {
        if (!text(row?.name) || JSON.stringify(row).length > 16384) continue
        const key = randomUUID()
        matches.set(key, {
          sourceCode: src.code,
          platform: src.platform,
          customSearch: src.search,
          query: { title: track.title, artist: track.artist },
          row,
          auditionId: typeof id === 'string' && !id.startsWith('local-') ? id : null,
        })
        items.push({
          key,
          onlineId: onlineRecordingId(sourceId, src.platform, recordingId(src, row)),
          localId: localCopy.get(src.platform, String(recordingId(src, row) || ''), scope)?.id,
          title: text(row.name),
          artist: text(row.singer),
          artistCredits: artistCreditNames(row),
          album: text(row.albumName),
          duration: durationSeconds(row),
          hasCover: Boolean(
            searchCoverAddress(row) || (!src.search && src.platform === 'wy' && row.catalogCoverId),
          ),
          quality: recordingQualities(src, row),
          ...availability(src, row),
        })
      }
      return { items, quality: src.quality, partial }
    }, 'search'),
  )
  function availability(src, row) {
    const rights = permission(src, row)
    const id = recordingId(src, row)
    const canPlay =
      !!id &&
      row.playable !== false &&
      row.allowPlayback !== false &&
      recordingQualities(src, row).length > 0
    const blocked =
      !id || !/^[\p{L}\p{N}._:-]{1,256}$/u.test(id)
        ? '缺少录音标识'
        : ['denied', 'preview'].includes(rights)
          ? explanations[rights]
          : ''
    return {
      canPlay,
      blocked,
      isCover: row.isCover === true || row.meta?.isCover === true,
      workId:
        typeof row.workId === 'string' && row.workId.length <= 128 && row.workId
          ? src.platform + ':' + row.workId
          : undefined,
    }
  }
  const onlineRows = new Map()
  function keepRecording(match, quality, context) {
    const selected = context?.selected ?? source()
    if (!match || match.auditionId || selected?.code !== match.sourceCode)
      throw Error('请重新搜索并选择录音')
    const src = { ...selected, ...selected.platforms?.[match.platform] }
    if (context?.publicCatalog) src.search = false
    const row = match.row
    const recording = recordingId(src, row)
    const available = recordingQualities(src, row)
    // Keep unavailable public entries in an imported playlist, including its original order.
    const qualities = !available.length && context?.importList ? src.quality : available
    if (quality === undefined) {
      quality = chooseQuality(qualities, getMusicPreferences(getStore()).previewQuality)
    }
    if (!recording || !/^[\p{L}\p{N}._:-]{1,256}$/u.test(recording) || !qualities.includes(quality))
      throw Error('此版本没有可用的录音标识或音质')
    const sourceId = context?.sourceId ?? catalog().list().active
    if (!sourceId) throw Error('请重新选择音乐源')
    const id = onlineRecordingId(
      sourceId,
      src.platform,
      recording,
      context?.publicCatalog && selected.platforms?.[match.platform]?.search,
    )
    const { db } = getStore()
    if (!context || context.individual) db.exec('BEGIN')
    try {
      db.prepare(`INSERT INTO online_recording_sources VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET quality=excluded.quality,query=excluded.query,identifiers=excluded.identifiers`).run(
        id,
        sourceId,
        src.platform,
        recording,
        quality,
        JSON.stringify(match.query),
        JSON.stringify(durableRecording(src, row)),
      )
      getStore().library.rememberOnline({
        id,
        title: text(row.name),
        artist: text(row.singer),
        artistCredits: artistCreditNames(row),
        album: text(row.albumName),
        duration: Number.isFinite(row.durationSeconds) ? row.durationSeconds : 0,
      })
      if (!context || context.individual) db.exec('COMMIT')
    } catch (error) {
      if (!context || context.individual) db.exec('ROLLBACK')
      throw error
    }
    onlineRows.delete(id)
    rememberArtwork(src, row)
    onlineRows.set(id, row)
    if (onlineRows.size > 64) onlineRows.delete(onlineRows.keys().next().value)
    return id
  }
  function candidateFor(key) {
    for (const [item, group] of choices) {
      const entry = group.rows.get(key)
      if (!entry || !group.batch || group.batch !== getStore().get('latest-daily-run')) continue
      const { src, row, quality } = entry
      const installed = getStore()
        .db.prepare("SELECT id FROM music_sources WHERE disabled='' AND digest=?")
        .get(createHash('sha256').update(src.code).digest('hex'))
      if (!installed) throw Error('推荐音源已变更，请重新匹配')
      const match = {
        sourceCode: src.code,
        platform: src.platform,
        row,
        query: { title: text(row.name), artist: text(row.singer) },
      }
      return {
        item,
        match,
        quality,
        src,
        context: { individual: true, selected: src, sourceId: installed.id },
      }
    }
  }
  bind('batchRecordings', (batch) => {
    if (typeof batch !== 'string' || batch !== getStore().get('latest-daily-run')) return []
    const result = []
    for (const [item, group] of choices) {
      if (group.batch !== batch) continue
      for (const [key, { src, row, quality }] of group.rows) {
        const recording = recordingId(src, row)
        const localId = getStore()
          .db.prepare(
            'SELECT t.id FROM local_tracks t JOIN recording_copies c ON t.id=c.local WHERE c.platform=? AND c.sourceId=? AND c.artScope=? AND t.available=1',
          )
          .get(src.platform, recording, artworkScope(src))?.id
        result.push({
          key,
          onlineId: onlineRecordingId(candidateFor(key)?.context.sourceId, src.platform, recording),
          localId,
          title: text(recordingDisplayTitle(row)),
          artist: text(row.singer),
          album: text(row.albumName),
          duration: durationSeconds(row),
          quality: [quality],
          ...availability(src, row),
          workId: item,
        })
      }
    }
    return result
  })
  bind('rememberOnline', (key, quality) => {
    const candidate = candidateFor(key)
    const match = candidate?.match ?? matches.get(key)
    if (
      match &&
      !availability(
        candidate?.src ?? { ...source(), ...source()?.platforms?.[match.platform] },
        match.row,
      ).canPlay
    )
      throw Error('此录音不可试听')
    return keepRecording(match, quality, candidate?.context)
  })
  const collectionRows = new Map()
  const collectionPictures = new Map()
  bind('publicGenres', genres)
  bind('publicLists', async (platform, tag, page, keyword) => {
    const lists = await popular(platform, tag, page, keyword)
    const pictures = new Map()
    const result = lists.map(({ pic, ...list }) => {
      const key = randomUUID()
      if (
        typeof pic === 'string' &&
        /^https:\/\/(?:p[0-9]+\.music\.126\.net|[a-z]+\.gtimg\.cn|imge?\.kugou\.com|qpic\.y\.qq\.com|y\.gtimg\.cn|qpic\.cn|[a-z]+\.qpic\.cn)\//i.test(
          pic,
        )
      )
        pictures.set(key, pic)
      return { ...list, picture: pictures.has(key) ? key : null }
    })
    for (const [key, url] of pictures) collectionPictures.set(key, url)
    while (collectionPictures.size > 384)
      collectionPictures.delete(collectionPictures.keys().next().value)
    return result
  })
  bind('publicListCover', (key) => fetchArtwork('', collectionPictures.get(key)))
  bind('publicListSongs', async (platform, id) => {
    const rows = await publicSongs(platform, id)
    const selected = source()
    const sourceId = catalog().list().active
    const src = selected?.platforms?.[platform]
      ? { ...selected, ...selected.platforms[platform], search: false }
      : undefined
    const copy = getStore().db.prepare(
      'SELECT local FROM online_local_copies WHERE online=? ORDER BY local LIMIT 1',
    )
    const entries = new Map()
    const result = rows.map((row) => {
      const key = randomUUID()
      const recording = src && recordingId(src, row)
      const onlineId =
        sourceId && recording
          ? onlineRecordingId(sourceId, platform, recording, selected.platforms[platform].search)
          : undefined
      entries.set(key, { platform, listId: id, row })
      return {
        key,
        onlineId,
        localId: onlineId ? copy.get(onlineId)?.local : undefined,
        title: row.name,
        artist: row.singer,
        album: row.albumName,
        duration: row.durationSeconds,
      }
    })
    for (const [key, row] of entries) collectionRows.set(key, row)
    while (collectionRows.size > 30000) collectionRows.delete(collectionRows.keys().next().value)
    return result
  })
  function persistPublic(keys, options = {}) {
    if (!Array.isArray(keys) || !keys.length || keys.length > 10000) throw Error('请选择歌单曲目')
    const src = source()
    if (!src) throw Error('请先在设置中导入可用音乐源')
    const records = keys.map((key) => {
      const entry = collectionRows.get(key)
      if (!entry) throw Error('请重新打开公开歌单')
      if (!src.platforms?.[entry.platform]) throw Error('当前音源不支持该歌单平台')
      return {
        ...entry,
        sourceCode: src.code,
        query: { title: entry.row.name, artist: entry.row.singer },
      }
    })
    const context = {
      selected: src,
      publicCatalog: true,
      importList: Boolean(options.title || options.save),
      sourceId: catalog().list().active,
    }
    const { db } = getStore()
    db.exec('BEGIN')
    try {
      const ids = [],
        skipped = []
      for (const record of records) {
        const platformSource = { ...src, ...src.platforms[record.platform], search: false }
        if (options.skip && !recordingQualities(platformSource, record.row).length) {
          skipped.push(record.row.name)
          continue
        }
        ids.push(keepRecording(record, undefined, context))
      }
      let imported
      if (options.title) {
        const library = getStore().library
        const title = options.title.trim()
        const playlist =
          db.prepare('SELECT id FROM playlists WHERE name=? COLLATE NOCASE').get(title)?.id ??
          library.createPlaylist(title, [], true)
        const added = Number(
          db
            .prepare(`INSERT OR IGNORE INTO playlist_tracks(playlist,track,position,addedAt)
          SELECT ?, value, (SELECT COALESCE(MAX(position),-1)+1 FROM playlist_tracks WHERE playlist=?) + key, ?
          FROM json_each(?) ORDER BY key`)
            .run(playlist, playlist, Date.now(), JSON.stringify(ids)).changes,
        )
        imported = { playlist, added, skipped: ids.length - added }
      }
      db.exec('COMMIT')
      if (imported?.added) getStore().library.changed?.()
      return { ids, skipped, imported }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  bind('keepPublicSongs', (keys, operation) =>
    persistPublic(keys, {
      skip: operation === 'queue' || operation === true,
      save: operation === 'save',
    }),
  )
  bind('importPublicList', async (platform, id, title, snapshot) => {
    if (typeof title !== 'string' || !title.trim() || title.length > 240)
      throw Error('歌单标题无效')
    if (snapshot !== undefined) {
      if (
        !Array.isArray(snapshot) ||
        !snapshot.length ||
        snapshot.length > 10000 ||
        snapshot.some((key) => {
          const entry = collectionRows.get(key)
          return !entry || entry.platform !== platform || entry.listId !== id
        })
      )
        throw Error('歌单内容已过期，请重新打开')
      return persistPublic(snapshot, { title }).imported
    }
    const rows = await publicSongs(platform, id)
    if (!rows.length) throw Error('此歌单没有在线曲目')
    const keys = rows.map((row) => {
      const key = randomUUID()
      collectionRows.set(key, { platform, row })
      return key
    })
    try {
      return persistPublic(keys, { title }).imported
    } finally {
      for (const key of keys) collectionRows.delete(key)
    }
  })
  async function transfer(signal, key, quality, auditionId, detailed = false) {
    const selected = source()
    const match = matches.get(key)
    const src = selected && {
      ...selected,
      ...selected.platforms?.[match?.platform],
    }
    const row = match?.row
    if (
      !src ||
      !row ||
      match.sourceCode !== src.code ||
      !recordingQualities(src, row).includes(quality) ||
      (auditionId && match.auditionId !== auditionId)
    )
      throw Error('请重新选择版本和音质')
    let dir = getStore().cache
    if (!auditionId) {
      dir = getMusicPreferences(getStore()).manualDir
      if (!dir) {
        const folder = await dialog.showOpenDialog({
          title: '选择歌曲下载文件夹',
          properties: ['openDirectory', 'createDirectory'],
        })
        if (folder.canceled) return ''
        dir = folder.filePaths[0]
      }
    } else {
      const item = getStore().item(auditionId)
      if (item.status !== '模型推荐' && !item.track?.startsWith('online-'))
        throw Error('推荐曲目无效')
    }
    signal.throwIfAborted()
    if (auditionId) return fetchRecording(src, row, quality, dir, signal, auditionId)
    return downloadManual(src, row, quality, dir, signal, detailed)
  }
  async function downloadManual(
    src,
    row,
    quality,
    dir,
    signal,
    detailed,
    replacing,
    scoped = false,
  ) {
    await catalog().upgrade()
    if (['denied', 'preview'].includes(permission(src, row))) throw Error('此录音不可下载')
    const eligible = recordingId(src, row) && !['denied', 'preview'].includes(permission(src, row))
    const candidates = [
      src,
      ...(eligible
        ? catalog()
            .alternatives(src.platform, quality, src.code)
            .filter((candidate) => !scoped || artworkScope(candidate) === artworkScope(src))
            .filter((candidate) => !['denied', 'preview'].includes(permission(candidate, row)))
        : []),
    ]
    const tried = []
    const reasons = []
    const resolve = async (candidate, probeSignal) => {
      tried.push(candidate.name)
      return recordingAddress(candidate, row, quality, probeSignal)
    }
    for await (const { src: candidate, candidate: url, error } of availableSources(
      candidates,
      resolve,
      signal,
      2,
    )) {
      try {
        if (error) throw error
        const report = { scoped }
        const file = await fetchRecording(
          candidate,
          row,
          quality,
          dir,
          signal,
          undefined,
          undefined,
          url,
          true,
          undefined,
          replacing,
          scoped ? quality : undefined,
          report,
        )
        if (!detailed) return file
        const localId = getStore()
          .db.prepare('SELECT id FROM local_tracks WHERE file=?')
          .get(path.join(dir, file))?.id
        return { file, sources: tried, localId, lyric: report.lyric }
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof SourceDownloadError)) throw error
        reasons.push(candidate.name + '：' + error.message)
      }
    }
    signal.throwIfAborted()
    throw Error(
      reasons.join('；') +
        (reasons.length === 1 ? '。没有其他可用的已导入音乐源。' : '。已尝试所有可用音乐源。'),
    )
  }
  let repairing
  bind('repairLyrics', async (ids) => {
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 1000 ||
      ids.some((id) => typeof id !== 'string' || id.length > 120)
    )
      throw Error('无效歌词选择')
    if (repairing) throw Error('正在补取歌词')
    const job = new AbortController()
    repairing = job
    const results = []
    const store = getStore()
    try {
      for (const id of new Set(ids)) {
        job.signal.throwIfAborted()
        const track = store.db.prepare('SELECT * FROM local_tracks WHERE id=?').get(id)
        const copy = store.db
          .prepare(
            'SELECT * FROM recording_copies WHERE local=? AND sourceId IS NOT NULL AND digest IS NOT NULL ORDER BY rowid DESC LIMIT 1',
          )
          .get(id)
        async function repair() {
          if (!track || !copy) return '缺少录音标识'
          const current = await verifiedCopy(
            store,
            { key: copy.version, artScope: copy.artScope },
            job.signal,
            id,
          )
          if (!current) return '录音不符'
          if (await hasLyricFile(current.file)) return '已有文件'
          job.signal.throwIfAborted()
          const source = store.db
            .prepare(
              "SELECT id FROM music_sources WHERE disabled='' AND ((?!='' AND digest=?) OR (?='' AND json_extract(payload,'$.name')=?)) LIMIT 1",
            )
            .get(copy.artScope, copy.artScope, copy.artScope, copy.source)
          if (!source) return '原音源不可用'
          const src = sourceForRecording({
            source: source.id,
            platform: copy.platform,
            identifiers: JSON.stringify({
              catalogScope: copy.artScope,
              nativeCatalog: !copy.artScope,
            }),
          })
          const signal = AbortSignal.any([job.signal, AbortSignal.timeout(12000)])
          const row = (
            await downloadResults(
              src,
              { title: track.title, artist: track.artist },
              signal,
              copy.sourceId,
            )
          ).rows[0]
          if (!row || recordingId(src, row) !== copy.sourceId) return '录音不符'
          const duration = durationSeconds(row)
          if (
            duration &&
            track.duration &&
            Math.abs(duration - track.duration) > Math.max(3, track.duration * 0.025)
          )
            return '时长不符'
          return saveRecordingLyrics(src, row, current.file, signal, current)
        }
        const status = await repair().catch((error) =>
          error.name === 'TimeoutError' ? '请求超时' : '请求失败',
        )
        results.push({ id, status })
      }
      return results
    } finally {
      if (repairing === job) repairing = undefined
    }
  })
  async function saveRecordingLyrics(src, row, audio, signal, explicit) {
    if (!explicit && getStore().get('player-option-lrcSave') === 'off') return '保存已关闭'
    const track =
      explicit ??
      getStore()
        .db.prepare('SELECT title,artist,duration FROM local_tracks WHERE file=?')
        .get(audio)
    const saved = await saveLyricReport(
      getStore().db,
      audio,
      async () => {
        if (row.instrumental === true || row.isInstrumental === true) return { instrumental: true }
        const timeout = AbortSignal.any([signal, AbortSignal.timeout(6000)])
        let result = row.lyric
        if (!result) {
          try {
            result = await runSource(
              src.code,
              {
                action: 'lyric',
                source: src.platform,
                info: { musicInfo: row },
              },
              timeout,
            )
          } catch (error) {
            timeout.throwIfAborted()
            if (error.name === 'TimeoutError' || /超时|timeout/i.test(error.message))
              throw new DOMException('timeout', 'TimeoutError')
            if (src.search && src.lyric) throw error
          }
        }
        if (result?.nolyric || result?.instrumental) return { instrumental: true }
        const raw = typeof result === 'string' ? result : result?.lyric
        const bilingual = getStore().get('player-option-lrcLanguage') === 'bilingual'
        if (raw) return downloadLrc(raw, result?.tlyric || row.tlyric, bilingual) || raw
        const id = recordingId(src, row)
        if (src.search || src.platform !== 'wy' || !/^\d+$/.test(id)) return ''
        const response = await sourceRequest(
          'https://music.163.com/api/song/lyric?lv=1&tv=1&id=' + id,
          {
            signal: timeout,
          },
        )
        if (response.body?.nolyric) return { instrumental: true }
        if (response.statusCode !== 200) throw Error('请求失败')
        return (
          downloadLrc(response.body?.lrc?.lyric, response.body?.tlyric?.lyric, bilingual) ||
          response.body?.lrc?.lyric
        )
      },
      track,
    )
    if (saved === '已保存') lyricsSaved?.()
    return saved
  }
  async function recordingAddress(src, row, quality, signal, dailyId) {
    // Manual and audition requests were validated against the original search result.
    // A fallback resolver receives that row unchanged, regardless of its own search dialect.
    if (dailyId && !recordingQualities(src, row).includes(quality))
      throw Error('此录音不提供所选音质，请重新选择')
    let url
    const addressDeadline = AbortSignal.timeout(6500)
    try {
      url = await runSource(
        src.code,
        {
          action: 'musicUrl',
          source: src.platform,
          info: { type: quality, musicInfo: row },
        },
        AbortSignal.any([signal, addressDeadline]),
      )
    } catch (error) {
      signal.throwIfAborted()
      if (addressDeadline.aborted || error.name === 'TimeoutError')
        throw new AddressError('音乐源取址超时')
      throw new AddressError(
        src.name +
          '（' +
          src.platform +
          '）未能取得该版本的 ' +
          quality +
          ' 地址：' +
          error.message,
      )
    }
    if (typeof url !== 'string' || !url || url.length > 16384)
      throw new BrokenAddress('音乐源未返回可用地址')
    if (!URL.canParse(url) || !['http:', 'https:'].includes(new URL(url).protocol))
      throw new BrokenAddress('音乐源返回无效地址')
    return url
  }
  async function fetchRecording(
    src,
    row,
    quality,
    dir,
    signal,
    auditionId,
    dailyId,
    preparedUrl,
    canRetry = true,
    lyricTasks,
    replacing,
    expectedQuality,
    report,
  ) {
    for (let attempt = 0; ; attempt++) {
      const url =
        (!attempt && preparedUrl) || (await recordingAddress(src, row, quality, signal, dailyId))
      try {
        const started = performance.now()
        if (!auditionId) rememberArtwork(src, row)
        const filename = await saveRecording(
          url,
          dir,
          {
            name: dailyId ? text(recordingDisplayTitle(row)) : text(row.name),
            durationSeconds: durationSeconds(row),
            expectedQuality,
            scoped: report?.scoped,
            singer: text(row.singer),
            albumName: text(row.albumName),
          },
          getStore(),
          signal,
          auditionId,
          versionInfo(src, row, quality),
          dailyId,
          replacing,
        )
        if (filename && !auditionId) {
          catalog().recordWorking(src)
          const bytes = (await lstat(path.join(dir, filename)).catch(() => null))?.size
          if (bytes > 0) {
            const key = sourceKey(src)
            const rate = bytes / Math.max(1, performance.now() - started)
            transferRates ??= new Map(JSON.parse(getStore().get('lx-transfer-rates') || '[]'))
            const previous = transferRates.get(key)
            transferRates.delete(key)
            transferRates.set(key, previous ? (previous + rate) / 2 : rate)
            if (transferRates.size > 64) transferRates.delete(transferRates.keys().next().value)
            getStore().set('lx-transfer-rates', JSON.stringify([...transferRates]))
          }
          const lyrics = () => saveRecordingLyrics(src, row, path.join(dir, filename), signal)
          if (lyricTasks) lyricTasks.push(lyrics)
          else if (report) report.lyric = await lyrics()
          else await lyrics()
        }
        return filename
      } catch (e) {
        if (
          !canRetry ||
          attempt > 0 ||
          !(e instanceof TransferError) ||
          (dailyId && e instanceof TransferDeadline)
        )
          throw e
        signal.throwIfAborted()
      }
    }
  }
  bind(
    'lxDownload',
    exclusive(async (signal, key, quality, detailed, requestId) => {
      if (
        requestId !== undefined &&
        (typeof requestId !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
            requestId,
          ) ||
          downloads.some((task) => task.id === requestId))
      )
        throw Error('无效下载任务标识')
      const row = matches.get(key)?.row
      if (!row) throw Error('请重新选择要下载的录音')
      const selected = source()
      const platform = matches.get(key)?.platform ?? selected?.platform
      const src = { ...selected, ...selected?.platforms?.[platform], platform }
      const identity = JSON.stringify([artworkScope(src), platform, recordingId(src, row)])
      if (reservations.has(identity)) throw Error('该录音已在下载队列中')
      reservations.add(identity)
      const task = downloadTask(
        [text(row.name), text(row.singer)].filter(Boolean).join(' · '),
        requestId,
      )
      activeTask = task
      try {
        const result = await transfer(signal, key, quality, undefined, detailed === true)
        task.status = result ? '已入库' : '已取消'
        if (result?.lyric) task.detail = '歌词 · ' + result.lyric
        return result
      } catch (e) {
        task.status = signal.aborted ? '已取消' : '下载失败'
        // Storage errors can contain absolute paths.
        task.detail = isStorageError(e) ? '请检查存储目录' : String(e.message).slice(0, 200)
        throw e
      } finally {
        reservations.delete(identity)
        if (activeTask === task) activeTask = undefined
      }
    }, 'download'),
  )
  // Reserve at admission, before transferring or prompting for a destination.
  // Separate IPC callers and different playlists can refer to the same recording.
  let admissions = Promise.resolve()
  let transfers = Promise.resolve()
  async function downloadableEntry(id) {
    const store = getStore()
    let onlineId = id
    let replacing
    let record
    if (!id.startsWith('online-recording-')) {
      const local = store.db.prepare('SELECT * FROM local_tracks WHERE id=?').get(id)
      if (!local || (await store.library.verify(local))) return
      const version = store.db
        .prepare(
          'SELECT * FROM recording_copies WHERE local=? AND sourceId IS NOT NULL ORDER BY rowid DESC LIMIT 1',
        )
        .get(id)
      if (!version) return
      record = store.db
        .prepare(
          'SELECT o.* FROM online_recording_sources o JOIN recording_copy_links c ON c.online=o.id WHERE c.local=? ORDER BY o.id LIMIT 1',
        )
        .get(id)
      if (!record) {
        const installed = store.db
          .prepare(
            "SELECT id FROM music_sources WHERE disabled='' AND ((?!='' AND digest=?) OR (?='' AND json_extract(payload,'$.name')=?)) ORDER BY id LIMIT 1",
          )
          .get(version.artScope, version.artScope, version.artScope, version.source)
        if (!installed) return
        record = {
          source: installed.id,
          platform: version.platform,
          recording: version.sourceId,
          identifiers: JSON.stringify({ catalogScope: version.artScope }),
          query: JSON.stringify({ title: local.title, artist: local.artist }),
        }
      }
      onlineId = record.id
      replacing = id
    } else {
      if (await store.library.onlineCopy(id)) return
      record = store.db.prepare('SELECT * FROM online_recording_sources WHERE id=?').get(id)
      if (!record) return
      // Restore the original local identity only when this exact recording owned it.
      replacing = store.db
        .prepare(
          'SELECT t.id FROM recording_copy_links c JOIN local_tracks t ON t.id=c.local WHERE c.online=? AND t.available=0 ORDER BY t.id LIMIT 1',
        )
        .get(id)?.id
    }
    return {
      id,
      onlineId,
      record,
      replacing,
      key: JSON.stringify([
        JSON.parse(record.identifiers).catalogScope ?? record.source,
        record.platform,
        record.recording,
      ]),
    }
  }
  const retryOptions = new WeakMap()
  async function admit(ids, collection, selection, generationAtAdmission) {
    function checkAdmission() {
      if (generationAtAdmission !== generation) throw new DOMException('下载已取消', 'AbortError')
    }
    checkAdmission()
    if (
      !Array.isArray(ids) ||
      (!collection && ids.length > 10000) ||
      ids.some((id) => typeof id !== 'string' || id.length > 120) ||
      (collection !== undefined && (typeof collection !== 'string' || collection.length > 120))
    )
      throw Error('所选歌曲无效')
    const selected = new Set(ids)
    const entries = []
    const results = []
    try {
      for (const id of selected) {
        const entry = await downloadableEntry(id)
        checkAdmission()
        if (!entry || reservations.has(entry.key)) {
          results.push({ id, status: 'skipped' })
          continue
        }
        reservations.add(entry.key)
        entries.push(entry)
      }
    } catch (error) {
      for (const entry of entries) reservations.delete(entry.key)
      throw error
    }
    const receipt = { queued: entries.length, skipped: results.length }
    if (!entries.length) return { receipt, finished: Promise.resolve(results) }
    const task = downloadTask(
      (collection ? '歌单下载' : '所选歌曲') + ' · ' + selected.size + ' 首',
    )
    Object.assign(task, { collection, status: '等待中', failedIds: [] })
    if (selection) retryOptions.set(task, selection)
    const run = exclusive(async (signal) => {
      activeTask = task
      task.status = '下载中'
      const prefs = getMusicPreferences(getStore())
      let dir = selection?.daily ? prefs.recommendDir : prefs.manualDir
      if (!dir) {
        const choice = await dialog.showOpenDialog({
          title: '选择歌曲下载文件夹',
          properties: ['openDirectory', 'createDirectory'],
        })
        if (choice.canceled) {
          task.status = '已取消'
          return
        }
        dir = choice.filePaths[0]
      }
      for (const entry of entries) {
        signal.throwIfAborted()
        try {
          const { record, onlineId, replacing, id } = entry
          const src = sourceForRecording(record)
          const saved = record.identifiers && JSON.parse(record.identifiers)
          // Custom search scripts may require fields beyond durable identifiers.
          // Public catalogs already supplied an authoritative row at import time.
          const row =
            onlineRows.get(onlineId) ??
            (saved?.nativeCatalog ? saved : undefined) ??
            (await downloadResults(src, JSON.parse(record.query), signal, record.recording)).rows[0]
          if (!row) throw Error('音乐源中已找不到该录音')
          const choice = selection?.entries.get(id)
          const qualities = recordingQualities(src, row)
          const quality =
            choice?.quality ?? chooseQuality(qualities, getMusicPreferences(getStore()).quality)
          if (recordingId(src, row) !== record.recording || !qualities.includes(quality))
            throw Error('录音版本或音质已变更')
          if (!quality) throw Error('此录音没有可下载音质')
          await verifyQueuePermission(
            src,
            row,
            quality,
            !!selection?.daily,
            signal,
            freeDownloadQualities,
          )
          const result = await downloadManual(src, row, quality, dir, signal, true, replacing, true)
          if (
            choice?.item &&
            result.localId &&
            getStore()
              .db.prepare('SELECT 1 FROM recommended_items WHERE item=? AND local IS NULL')
              .get(choice.item)
          )
            markSaved(getStore(), choice.item, result.localId)
          results.push({
            id,
            status: 'saved',
            lyric: result.lyric,
            onlineId,
            localId: result.localId,
          })
          if (result.lyric) {
            task.lyrics ??= []
            if (task.lyrics.length < 50)
              task.lyrics.push({ id, line: text(row.name) + ' · ' + result.lyric })
          }
        } catch (error) {
          signal.throwIfAborted()
          results.push({
            id: entry.id,
            status: 'failed',
            error: String(error.message).slice(0, 400),
          })
          task.failedIds.push(entry.id)
        }
        task.detail = '已处理 ' + results.length + '/' + selected.size
      }
      const failed = task.failedIds.length
      task.status = failed ? '含失败项' : '已完成'
      task.detail =
        '已下载 ' +
        (entries.length - failed) +
        ' 首 · 已跳过 ' +
        receipt.skipped +
        ' 首 · 失败 ' +
        failed +
        ' 首'
    }, 'download')
    const finished = transfers.then(async () => {
      try {
        while (active && !active.signal.aborted)
          await new Promise((resolve) => waiters.add(resolve))
        if (generation !== generationAtAdmission) {
          task.status = '已取消'
          return results
        }
        await run()
      } catch (error) {
        task.status = error.name === 'AbortError' ? '已取消' : '下载失败'
        if (task.status === '下载失败') {
          task.detail = String(error.message).slice(0, 200)
          const completed = new Set(results.map((result) => result.id))
          for (const { id } of entries) {
            if (completed.has(id)) continue
            results.push({ id, status: 'failed', error: task.detail })
            task.failedIds.push(id)
          }
        }
      } finally {
        for (const entry of entries) reservations.delete(entry.key)
        if (activeTask === task) activeTask = undefined
        const saved = results
          .filter((r) => r.localId)
          .map(({ onlineId, localId }) => ({ onlineId, localId }))
        if (saved.length && generation === generationAtAdmission) recordingsSaved?.(saved)
      }
      return results
    })
    transfers = finished.catch(() => {})
    return { receipt: { ...receipt, taskId: task.id }, finished }
  }
  bind('queueRecordings', async (keys, quality) => {
    if (
      !Array.isArray(keys) ||
      !keys.length ||
      keys.length > 1000 ||
      keys.some((k) => typeof k !== 'string' || k.length > 80) ||
      (quality !== undefined && (typeof quality !== 'string' || quality.length > 32))
    )
      throw Error('无效录音选择')
    const entries = new Map()
    const reasons = []
    const daily = quality === undefined
    for (const key of keys) {
      try {
        const candidate = daily ? candidateFor(key) : undefined
        const match = daily ? candidate?.match : matches.get(key)
        if (!match || match.auditionId) throw Error('候选已过期')
        const selected = candidate?.src ?? source()
        const src = { ...selected, ...selected?.platforms?.[match.platform] }
        const { blocked } = availability(src, match.row)
        if (blocked) throw Error(blocked)
        const q = candidate?.quality ?? quality
        const id = keepRecording(match, q, candidate?.context)
        if (entries.has(id)) reasons.push('重复录音')
        else entries.set(id, { quality: q, item: candidate?.item })
      } catch {
        reasons.push('录音不可用或未获下载许可')
      }
    }
    const { receipt } = await enqueue([...entries.keys()], undefined, { daily, entries })
    if (receipt.skipped) reasons.push('已入库或已排队')
    return { ...receipt, skipped: keys.length - receipt.queued, reasons: [...new Set(reasons)] }
  })
  bind('retryDownloadTask', async (id) => {
    const task = downloads.find((t) => t.id === id)
    if (!task?.failedIds?.length || !['含失败项', '下载失败'].includes(task.status))
      throw Error('没有可重试的失败项')
    return (await enqueue(task.failedIds, task.collection, retryOptions.get(task))).receipt
  })
  function enqueue(ids, collection, selection) {
    const generationAtAdmission = generation
    const admission = admissions.then(() =>
      admit(ids, collection, selection, generationAtAdmission),
    )
    admissions = admission.then(
      () => {},
      () => {},
    )
    return admission
  }
  bind('downloadSelection', async (ids) => (await enqueue(ids)).finished)
  bind('queuePlaylistDownload', async (ids, collection) => (await enqueue(ids, collection)).receipt)
  bind(
    'lxPreview',
    exclusive((signal, id, key, quality) => {
      if (typeof id !== 'string' || !id) throw Error('推荐曲目无效')
      return transfer(signal, key, quality, id)
    }),
  )
  const choices = new Map()
  const running = new Map()
  async function prepare(id, selected, batchSignal, constraints, health) {
    const store = getStore()
    const recommendation = store.db
      .prepare('SELECT local,matchConstraints FROM recommended_items WHERE item=?')
      .get(id)
    if (!recommendation) throw Error('无效推荐记录')
    if (running.has(id) || store.db.prepare('SELECT 1 FROM dismissed_items WHERE item=?').get(id))
      return
    const item = store.item(id)
    const batch = store.db
      .prepare(
        'SELECT b.preference,r.batch AS targeted FROM batches b LEFT JOIN recommendation_runs r ON r.batch=b.id WHERE b.id=?',
      )
      .get(item.batch)
    if (recommendation.matchConstraints) constraints = JSON.parse(recommendation.matchConstraints)
    else {
      // Older runs retained the request text but not the resolved chart or model artist.
      constraints = constraints
        ? { ...constraints }
        : {
            ...recordingConstraints(batch?.preference, getMusicPreferences(store)),
            artist: namesRequestedArtist(batch?.preference, item.artist) ? item.artist : '',
            ...(batch?.targeted && wantsDouyinChart(batch.preference) ? { exactChart: true } : {}),
          }
      if (batch?.targeted)
        store.db
          .prepare('UPDATE recommended_items SET matchConstraints=? WHERE item=?')
          .run(JSON.stringify(constraints), id)
    }
    function hasLocalCopy(recording) {
      if (recommendation.local) return false
      const local = store.db
        .prepare("SELECT title,artist FROM local_tracks WHERE ? OR importedOrigin='local'")
        .all(Number(!!batchSignal))
      return (
        inLibrary(item, local) ||
        (recording && local.some((track) => titleMatch(track, recording) === 'exact'))
      )
    }
    function markDuplicate() {
      choices.delete(id)
      store.db
        .prepare(
          "UPDATE recommended_items SET error='本地曲库已有这首歌，本次未重复下载',diagnosis='duplicate' WHERE item=?",
        )
        .run(id)
      store.status(id, '已在曲库')
    }
    if (hasLocalCopy()) return markDuplicate()
    const bank = catalog()
    let attemptSources = bank.configuration()
    const task = new AbortController()
    running.set(id, task)
    const signal = batchSignal ? AbortSignal.any([batchSignal, task.signal]) : task.signal
    const failures = []
    let refresh
    const refreshSources = () => {
      refresh ??= health?.refreshSources?.() ?? refreshRecommendationSources(signal)
      return refresh
    }
    try {
      let activeSource = await currentSource(signal, true)
      if (!activeSource && !selected) {
        await refreshSources()
        signal.throwIfAborted()
        activeSource = await currentSource(signal, true)
      }
      if (!activeSource) throw new RecordingError('source', '尚未导入音乐源')
      const prefs = getMusicPreferences(store)
      const cache = new Map()
      const choicesForItem = new Map()
      const previews = new Map()
      function listCandidates(versions) {
        const rows = new Map()
        for (const entry of [...versions, ...previews.values()].slice(0, 12))
          rows.set(randomUUID(), entry)
        choices.set(id, { rows, batch: item.batch })
        store.status(id, '待选录音')
      }
      await bank.upgrade()
      attemptSources = bank.configuration(activeSource.code)
      const independent = !!health?.catalogSync && bank.independentManual()
      const installed = bank.discoverySources(activeSource, independent)
      const catalogKey = (src) => (src.search ? src.code + '\0' + src.platform : src.platform)
      if (health) {
        const recent = store.db
          .prepare(
            'SELECT source AS name,platform FROM recent_daily_sources ORDER BY rowid DESC LIMIT 32',
          )
          .all()
        const rank = (src) => {
          const exact = recent.findIndex((r) => sourceKey(r) === sourceKey(src))
          if (exact >= 0) return exact
          const platform = recent.findIndex((r) => r.platform === src.platform)
          return platform >= 0 ? recent.length + platform : Infinity
        }
        transferRates ??= new Map(JSON.parse(store.get('lx-transfer-rates') || '[]'))
        installed.sort((a, b) => {
          const aRate = transferRates.get(sourceKey(a)) ?? 0
          const bRate = transferRates.get(sourceKey(b)) ?? 0
          return bRate - aRate || rank(a) - rank(b)
        })
      }
      const saved = selected && choices.get(id)?.rows.get(selected)
      if (
        selected &&
        (!saved ||
          !installed.some(
            (src) => src.code === saved.src.code && src.platform === saved.src.platform,
          ))
      )
        throw Error('候选已变更，请重试')
      store.status(id, '正在匹配')
      let phase = health ? 'shallow' : 'full'
      const expandable = (error) =>
        ['missing', 'unknown', 'denied', 'preview', 'quality', 'mixed', 'ignored'].includes(
          error.kind,
        )
      let lockedRecording = saved
      function sameVersion(row) {
        if (!lockedRecording) return true
        const first = lockedRecording.row
        if (first === row) return true
        const firstAlbum = text(first.albumName).normalize('NFKC').toLowerCase()
        const nextAlbum = text(row.albumName).normalize('NFKC').toLowerCase()
        const match = titleMatch(
          { title: recordingDisplayTitle(first), artist: first.singer },
          row,
          { exactChart: true },
        )
        if (!match || (firstAlbum && nextAlbum && firstAlbum !== nextAlbum)) return false
        return !(
          first.durationSeconds > 0 &&
          row.durationSeconds > 0 &&
          Math.abs(first.durationSeconds - row.durationSeconds) > 3
        )
      }
      const selectRecording = async (src, probeSignal = signal) => {
        const catalog = catalogKey(src)
        const known = health?.catalogRecordings.get(JSON.stringify([item.title, item.artist]))
        if (
          phase === 'shallow' &&
          catalog === 'wy' &&
          known &&
          titleMatch(item, known.row, constraints)
        ) {
          try {
            return await eligibleRecording(src, [known.row], [], probeSignal, known.rights)
          } catch (error) {
            if (!expandable(error)) throw error
          }
        }
        const cacheKey = (phase === 'deep' ? src.code + catalog : catalog) + '\0' + phase
        let selection
        let rejected
        if (!cache.has(cacheKey)) {
          const deadline = AbortSignal.timeout(7000)
          const lookup = batchSignal ? AbortSignal.any([probeSignal, deadline]) : probeSignal
          cache.set(
            cacheKey,
            searchRecommendation(
              item,
              src.platform,
              (query, page, offset) => {
                const read = (activeSignal) => versions(src, query, activeSignal, 20, page, offset)
                if (!health) return read(lookup)
                const key = JSON.stringify([catalog, query.title, query.artist, page, offset])
                return sharedQuery(health.queries, key, lookup, read)
              },
              lookup,
              constraints,
              phase,
              phase === 'deep'
                ? async (rows) => {
                    try {
                      selection = await eligibleRecording(src, rows, [], lookup)
                      return !!selection
                    } catch (error) {
                      if (!expandable(error)) throw error
                      rejected = error
                      return false
                    }
                  }
                : undefined,
            ).catch((error) => {
              if (
                health &&
                !probeSignal.aborted &&
                (deadline.aborted || ['network', 'source-request'].includes(failureKind(error)))
              )
                backOff(catalog, deadline.aborted ? '平台检索超时' : error.message)
              if (batchSignal && deadline.aborted && !probeSignal.aborted)
                throw new RecordingError('network', '平台检索超时')
              throw error
            }),
          )
        }
        const { matches: relevant, diagnostics } = await cache.get(cacheKey)
        if (selection) return selection
        if (rejected) throw rejected
        return eligibleRecording(src, relevant, diagnostics, probeSignal)
      }
      async function eligibleRecording(src, relevant, diagnostics, probeSignal, knownRights) {
        const officialWy = !src.search && src.platform === 'wy'
        const rightsKey = 'wyRights:' + JSON.stringify(relevant.map((r) => r.id))
        if (officialWy && !knownRights && !cache.has(rightsKey)) {
          const ids = relevant
            .filter((r) => permission(src, r) === 'unknown' && /^\d+$/u.test(r.id))
            .map((r) => r.id)
          if (ids.length) {
            const deadline = AbortSignal.timeout(5500)
            cache.set(
              rightsKey,
              freeDownloadQualities(
                ids,
                batchSignal ? AbortSignal.any([probeSignal, deadline]) : probeSignal,
              ).catch((error) => {
                if (batchSignal && deadline.aborted && !probeSignal.aborted)
                  throw new RecordingError('network', '下载权限查询超时')
                throw error
              }),
            )
          }
        }
        const rights = knownRights ?? (officialWy ? await cache.get(rightsKey) : undefined)
        const candidates = new Map()
        const reasons = new Set()
        for (const row of relevant) {
          if (!sameVersion(row)) continue
          const grant = rights?.get(row.id)
          const right = permission(src, row)
          if (right !== 'granted' && !(right === 'unknown' && grant?.length)) {
            if (
              batch?.targeted &&
              ['preview', 'denied'].includes(right) &&
              previews.size < 12 &&
              availability(src, row).canPlay
            ) {
              const quality = chooseQuality(recordingQualities(src, row), prefs.previewQuality)
              const version = versionInfo(src, row, quality)
              if (quality && version && !store.ignoresRecording(version.platform, version.sourceId))
                previews.set(version.key, { src, row, quality })
            }
            reasons.add(right === 'unknown' && grant && !grant.length ? 'denied' : right)
            continue
          }
          const qualities = recordingQualities(src, row).filter(
            (q) => right === 'granted' || grant.includes(q),
          )
          const order = lockedRecording
            ? [lockedRecording.quality]
            : [prefs.quality, '320k', ...qualities]
          const quality = order.find((q) => qualities.includes(q))
          if (!quality) {
            reasons.add('quality')
            continue
          }
          const version = versionInfo(src, row, quality)
          if (!version) continue
          if (store.ignoresRecording(version.platform, version.sourceId)) {
            reasons.add('ignored')
            continue
          }
          candidates.set(version.key, { src, row, quality })
        }
        if (!candidates.size) {
          if (!reasons.size)
            throw new RecordingError(
              'missing',
              '没有找到歌名和艺人都匹配且音质可用的录音。检索：' + diagnostics.join('；'),
            )
          if (reasons.size === 1 && reasons.has('ignored'))
            throw new RecordingError('ignored', '已标记不感兴趣')
          const error = new RecordingError(
            reasons.size === 1 ? [...reasons][0] : 'mixed',
            '匹配录音：' +
              [...reasons]
                .map(
                  (k) => explanations[k] ?? (k === 'quality' ? '没有兼容音质' : '已标记不感兴趣'),
                )
                .join('、'),
          )
          error.kinds = [...reasons]
          throw error
        }
        if (batch?.targeted) {
          const rank = { exact: 0, variant: 1, cover: 2 }
          const ranked = [...candidates.values()].sort(
            (a, b) =>
              recordingRank(a.row, constraints) - recordingRank(b.row, constraints) ||
              rank[titleMatch(item, a.row, constraints)] -
                rank[titleMatch(item, b.row, constraints)],
          )
          return { ...ranked[0], versions: ranked.slice(0, 12) }
        }
        const exact = [...candidates.values()].filter(
          ({ row }) => titleMatch(item, row) === 'exact',
        )
        if (exact.length === 1) return exact[0]
        for (const [key, entry] of candidates) choicesForItem.set(key, entry)
      }
      const ownedRecording = (identity) =>
        batchSignal &&
        store.db
          .prepare(
            'SELECT 1 FROM recording_copies c JOIN local_tracks t ON t.id=c.local WHERE c.platform=? AND c.sourceId=? AND c.artScope=?',
          )
          .get(identity.platform, identity.sourceId, identity.artScope)
      async function save({ src, row: pick, quality, preparedUrl }, canRetry = true) {
        const identity = versionInfo(src, pick, quality)
        if (store.ignoresRecording(identity.platform, identity.sourceId)) {
          store.status(id, '已跳过')
          return
        }
        if (ownedRecording(identity) || hasLocalCopy(pick)) return markDuplicate()
        const cached = await verifiedCopy(store, identity, signal)
        if (cached) {
          signal.throwIfAborted()
          if (store.ignoresRecording('content', cached.digest)) {
            store.status(id, '已跳过')
            return
          }
          markSaved(store, id, cached.id)
          const lyrics = () => saveRecordingLyrics(src, pick, cached.file, signal)
          if (health?.lyricTasks) health.lyricTasks.push(lyrics)
          else await lyrics()
        } else {
          if (!prefs.recommendDir) throw new RecordingError('storage', '请在设置中选择推荐下载目录')
          store.status(id, '正在保存')
          await fetchRecording(
            src,
            pick,
            quality,
            prefs.recommendDir,
            signal,
            undefined,
            id,
            preparedUrl,
            canRetry,
            health?.lyricTasks,
            undefined,
            !initialSources.has(keyFor(src)) || src !== lockedRecording?.src ? quality : undefined,
          )
        }
      }
      const keyFor = (src) => src.code + '\0' + src.platform
      function backOff(key, message) {
        const previous = health.cooldown.get(key)
        if (previous?.until > Date.now()) return
        // A catalog can reject one recording while still serving the rest of the batch.
        if (!previous || previous.item === id) {
          health.cooldown.set(key, { item: id, until: 0, message })
          return
        }
        const delay = Math.min(120000, (previous.delay ?? 15000) * 2)
        health.cooldown.set(key, { item: id, until: Date.now() + delay, delay, message })
      }
      const probe = async (src, probeSignal) => {
        probeSignal.throwIfAborted()
        if (!bank.isAvailable(src))
          throw new RecordingError('source', '此来源连续返回无效录音，暂缓使用')
        const suspended =
          health &&
          [keyFor(src), catalogKey(src)]
            .map((key) => health.cooldown.get(key))
            .find((entry) => entry?.until > Date.now())
        if (suspended && !recoveredCatalog)
          throw new RecordingError('network', '同批暂时跳过此来源：' + suspended.message)
        if (!batch?.targeted && health && src.permanentSave === false)
          throw new RecordingError('denied', explanations.denied)
        const candidate =
          saved && keyFor(src) === keyFor(saved.src)
            ? saved
            : await selectRecording(src, probeSignal)
        if (candidate) {
          if (
            !sameVersion(candidate.row) ||
            (lockedRecording && lockedRecording.quality !== candidate.quality)
          )
            throw new RecordingError('missing', '此来源缺少已选录音版本或音质')
          lockedRecording ??= candidate
        }
        if (!batch?.targeted && batchSignal && candidate && prefs.recommendDir) {
          const identity = versionInfo(src, candidate.row, candidate.quality)
          if (!ownedRecording(identity) && !hasLocalCopy(candidate.row))
            candidate.preparedUrl = await recordingAddress(
              src,
              candidate.row,
              candidate.quality,
              probeSignal,
              id,
            )
        }
        return candidate
      }
      let sources = saved
        ? [saved.src, ...installed.filter((src) => keyFor(src) !== keyFor(saved.src))]
        : installed
      // Prefer an independent active script while repository-managed candidates are being verified.
      const initialSources = new Set(sources.map(keyFor))
      const triedSources = new Set(initialSources)
      const deferredDeep = []
      let checkedInstalled = !independent
      let recoveredCatalog = false
      async function newSources() {
        signal.throwIfAborted()
        const current = await currentSource(signal, true)
        attemptSources = bank.configuration()
        const next = current
          ? bank.discoverySources(current).filter((src) => !triedSources.has(keyFor(src)))
          : []
        for (const src of next) triedSources.add(keyFor(src))
        return next
      }
      const timedOutUrls = new Set()
      let deferredTransfer
      if (!sources.length && !saved) {
        recoveredCatalog = true
        await refreshSources()
        sources = await newSources()
      }
      while (sources.length) {
        const expand = []
        for await (const { src, candidate, error: searchError } of availableSources(
          sources,
          probe,
          signal,
          batchSignal ? 3 : 1,
        )) {
          try {
            if (searchError) throw searchError
            signal.throwIfAborted()
            if (!candidate) continue
            if (candidate.preparedUrl && timedOutUrls.has(candidate.preparedUrl))
              throw new SourceDownloadError('此来源返回了同一条已超时的下载地址')
            if (batch?.targeted) {
              listCandidates(candidate.versions ?? [candidate])
              return
            }
            await save(candidate)
            choices.delete(id)
            return
          } catch (error) {
            signal.throwIfAborted()
            if (isStorageError(error)) throw error
            if (error instanceof BrokenAddress || error instanceof InvalidAudio) {
              const recording = JSON.stringify(
                [recordingDisplayTitle(lockedRecording.row), lockedRecording.row.singer].map((v) =>
                  String(v).normalize('NFKC').trim().toLowerCase(),
                ),
              )
              if (bank.recordBroken(src, recording)) await refreshSources()
            }
            if (
              health &&
              ['network', 'source-request'].includes(failureKind(error)) &&
              ![keyFor(src), catalogKey(src)].some(
                (key) => health.cooldown.get(key)?.until > Date.now(),
              )
            )
              backOff(keyFor(src), error.message)
            if (health) store.status(id, '正在匹配')
            failures.push({ src, error })
            if (error instanceof TransferDeadline && candidate) {
              if (candidate.preparedUrl) timedOutUrls.add(candidate.preparedUrl)
              deferredTransfer ??= candidate
            }
            if (phase === 'shallow' && expandable(error) && src.permanentSave !== false)
              expand.push(src)
          }
        }
        deferredDeep.push(...expand)
        if (!checkedInstalled && !saved) {
          checkedInstalled = true
          await health.catalogSync()
          sources = await newSources()
          if (sources.length) continue
        }
        sources = deferredDeep.splice(0)
        if (sources.length) {
          phase = 'deep'
          continue
        }
        if (!recoveredCatalog && !choicesForItem.size) {
          recoveredCatalog = true
          await refreshSources()
          sources = await newSources()
          // A refreshed source on the same public platform needs a new catalog lookup.
          cache.clear()
          phase = health ? 'shallow' : 'full'
        }
      }
      if (deferredTransfer) {
        try {
          // Other eligible addresses have had their turn. Resolve once more in case the link changed.
          await save({ ...deferredTransfer, preparedUrl: undefined }, false)
          choices.delete(id)
          return
        } catch (error) {
          signal.throwIfAborted()
          if (isStorageError(error)) throw error
          failures.push({ src: deferredTransfer.src, error })
        }
      }
      if (batch?.targeted && previews.size) return listCandidates([])
      if (choicesForItem.size) {
        choices.set(id, { rows: choicesForItem })
        store.status(id, '待选录音')
        return
      }
      if (failures.length && failures.every(({ error }) => error.kind === 'ignored')) {
        store.status(id, '已跳过')
        return
      }
      throw failures[0]?.error ?? new RecordingError('source', '没有兼容的已安装音乐源')
    } catch (e) {
      if (store.db.prepare('SELECT 1 FROM dismissed_items WHERE item=?').get(id)) return
      const attempts =
        !signal.aborted && failures.some((f) => f.error === e) ? failures : [{ error: e }]
      const issue = describeFailure(
        attempts.map(({ src, error }) => {
          return {
            platform: src?.platform,
            source: src?.name,
            kinds: signal.aborted ? ['cancelled'] : (error.kinds ?? [failureKind(error)]),
            message: signal.aborted
              ? '操作已取消'
              : isStorageError(error) && error.code
                ? '本地存储失败（' + error.code + '）'
                : String(error.message).slice(0, 320),
          }
        }),
      )
      store.db
        .prepare(
          'UPDATE recommended_items SET error=?,diagnosis=?,summary=?,attemptSources=? WHERE item=?',
        )
        .run(issue.detail, issue.kind, issue.summary, attemptSources, id)
      store.status(id, '待重试')
      return attempts.every(({ error }) =>
        ['network', 'source-request'].includes(failureKind(error)),
      )
        ? 'unreachable'
        : undefined
    } finally {
      running.delete(id)
    }
  }
  bind('dismissRecommendation', (id) => {
    const store = getStore()
    for (const item of store.dismiss(id)) {
      running.get(item)?.abort()
      choices.delete(item)
    }
  })
  bind('prepareRecommendation', (id, key) => {
    if (typeof id !== 'string' || (key !== undefined && typeof key !== 'string'))
      throw Error('无效录音')
    return prepare(id, key)
  })
  bind('recommendationChoices', (id) => {
    if (typeof id !== 'string') throw Error('无效录音')
    return [...(choices.get(id)?.rows ?? [])].map(([key, v]) => ({
      key,
      title: text(v.row.name),
      artist: text(v.row.singer),
      album: text(v.row.albumName),
    }))
  })
  bind('lxCancel', (scope) => {
    if (scope === 'search' || scope === undefined) searchTask?.abort()
    if (
      activeScope !== 'download' &&
      (scope === undefined || (['search', 'import'].includes(scope) && scope === activeScope))
    )
      active?.abort()
  })
  let generation = 0
  function sourceForRecording(record) {
    const { db } = getStore()
    const installed = db
      .prepare("SELECT payload FROM music_sources WHERE id=? AND disabled=''")
      .get(record.source)
    const candidates = installed ? [installed] : []
    const saved = record.identifiers && JSON.parse(record.identifiers)
    if (saved?.nativeCatalog && !installed)
      candidates.push(
        ...db
          .prepare("SELECT payload FROM music_sources WHERE disabled='' ORDER BY manual DESC,rowid")
          .all(),
      )
    for (const candidate of candidates) {
      const source = JSON.parse(candidate.payload)
      const platform =
        source.platforms?.[record.platform] ?? (source.platform === record.platform ? source : null)
      if (platform?.quality.length && (installed || !platform.search)) {
        const src = {
          ...source,
          ...platform,
          search: saved?.nativeCatalog ? false : platform.search,
        }
        if (saved?.catalogScope === undefined || artworkScope(src) === saved.catalogScope)
          return src
      }
    }
    throw Error('录音的原音乐源不可用，请重新选择来源')
  }
  return {
    async recordingCover(id) {
      if (typeof id !== 'string' || id.length > 128) return null
      const db = getStore().db
      const versions = db
        .prepare(`SELECT o.platform,o.recording,CASE WHEN json_extract(o.identifiers,'$.nativeCatalog')=0 THEN s.digest ELSE '' END AS scope
          FROM online_recording_sources o LEFT JOIN music_sources s ON s.id=o.source WHERE o.id=?
        UNION SELECT platform,sourceId,coalesce(artScope,'') FROM recording_copies WHERE local=? AND sourceId IS NOT NULL`)
        .all(id, id)
      for (const version of versions) {
        if (version.platform === 'wy' && /^\d+$/.test(version.recording)) {
          // Older profiles have a recording ID, but only native catalogs share NetEase IDs.
          const sources = db
            .prepare(`SELECT payload FROM music_sources WHERE id IN
            (SELECT source FROM online_recording_sources WHERE id=? AND platform='wy')
            OR json_extract(payload,'$.name') IN
            (SELECT source FROM recording_copies WHERE local=? AND platform='wy' AND sourceId=?)`)
            .all(id, id, version.recording)
          const nativeCatalog =
            sources.length &&
            sources.every(({ payload }) => {
              const source = JSON.parse(payload)
              const platform = source.platforms?.wy ?? (source.platform === 'wy' ? source : null)
              return platform && platform.search === false
            })
          if (nativeCatalog)
            db.prepare(`INSERT OR IGNORE INTO recording_artwork(scope,platform,recording,catalogId)
            VALUES('','wy',?,?)`).run(version.recording, version.recording)
        }
        const image = await readArtwork(version.platform, version.recording, version.scope)
        if (image) return image
      }
      return null
    },
    onlinePlayback(id, scope) {
      const record = getStore()
        .db.prepare('SELECT * FROM online_recording_sources WHERE id=?')
        .get(id)
      if (!record) throw Error('歌单录音引用不存在')
      return playback.open(id, record, onlineRows.get(id), scope)
    },
    playbackChoices: playback.list,
    startBootstrap,
    synchronizeSources(signal) {
      if (bootstrapRun && !catalog().independentManual()) {
        const ready = bootstrapRun
        return { ready, finish: () => ready }
      }
      const bank = catalog()
      // Independent user scripts can work immediately. Repository-managed sources wait for the check.
      if (!bank.independentManual()) {
        const ready = bank.synchronize(signal)
        return { ready, finish: () => ready }
      }
      let release
      const gate = new Promise((resolve) => {
        release = resolve
      })
      const finished = bank.synchronize(signal, () => gate)
      // Cancellation can arrive before the caller joins the catalog import.
      void finished.catch(() => {})
      return {
        ready: Promise.resolve(),
        finish: () => {
          release()
          return finished
        },
      }
    },
    async sourceTool(name, args, signal) {
      const bank = catalog()
      await bank.upgrade()
      switch (name) {
        case 'list_sources':
          return bank.list()
        case 'source_capabilities':
          return bank.describe(args.id)
        case 'select_source': {
          const result = bank.select(args.id)
          matches.clear()
          return result
        }
        case 'import_sources':
          return bank.importSelected(args.ids, signal)
        default:
          throw Error('未知的音源操作')
      }
    },
    async chartRecordings(chart, signal, health) {
      // Resolve the public catalog first. The normal source pipeline still verifies and saves.
      const catalog = { platform: 'wy' }
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)])
      const results = []
      const probe = async (song, lookup) => {
        const complete = song.title.replace(/\s*[（(]剪[辑輯]版\d*[)）]\s*$/u, '').trim()
        const rows = await versions(catalog, { title: complete, artist: song.artist }, lookup, 12)
        const matches = rows.filter((row) =>
          [song.title, complete].some(
            (title) =>
              titleMatch({ title, artist: song.artist }, row, { exactChart: true }) === 'exact',
          ),
        )
        if (!matches.length) return
        const rights = await freeDownloadQualities(
          matches.map((row) => row.id),
          lookup,
        )
        const row = matches.find(
          (row) => rights.get(row.id)?.length && !getStore().ignoresRecording('wy', row.id),
        )
        if (!row) return
        const item = { ...song, title: row.name, artist: row.singer }
        if (complete !== song.title && titleMatch(song, row, { exactChart: true }) !== 'exact')
          item.reason += ` · 上榜为《${song.title}》，此处为同艺人完整版本`
        health.catalogRecordings.set(JSON.stringify([item.title, item.artist]), { row, rights })
        return item
      }
      try {
        for await (const { candidate } of availableSources(chart, probe, deadline, 5))
          if (candidate) results.push(candidate)
      } catch {
        signal.throwIfAborted()
      }
      return results.sort((a, b) => a.rank - b.rank)
    },
    async discoveries(seen, local, signal, health) {
      const current = await currentSource(signal, true)
      if (!current) return []
      const bank = catalog()
      await bank.upgrade()
      const src = bank
        .discoverySources(current)
        .find((s) => s.platform === 'wy' && !s.search && s.permanentSave !== false)
      if (!src || health.cooldown.get('wy')?.until > Date.now()) return []
      const pool = []
      const deadline = AbortSignal.timeout(5000)
      const lookup = AbortSignal.any([signal, deadline])
      const artists = [...new Set(seen.map((r) => r.artist))].slice(0, 5)
      const byArtist = (artist, probeSignal) =>
        sharedQuery(
          health.queries,
          JSON.stringify(['discovery', artist]),
          probeSignal,
          async (readSignal) => {
            const hits = searchRows(
              await versions(src, { title: artist, artist: '' }, readSignal, 30),
            ).filter(
              (row) =>
                artistMatches(artist, row.singer, row.artistAliases) &&
                /^\d+$/u.test(row.id) &&
                !['denied', 'preview'].includes(permission(src, row)) &&
                !getStore().ignoresRecording(src.platform, row.id),
            )
            if (!hits.length) return []
            const rights = await freeDownloadQualities(
              hits.map((r) => r.id),
              readSignal,
            )
            return hits.filter((r) => rights.get(r.id)?.length).map((row) => ({ row, rights }))
          },
        )
      try {
        for await (const { candidate } of availableSources(artists, byArtist, lookup, 2)) {
          for (const entry of (candidate ?? []).slice(0, 10)) {
            const { row } = entry
            const item = { title: text(row.name), artist: text(row.singer) }
            if (!inLibrary(item, local) && !inLibrary(item, seen) && !inLibrary(item, pool)) {
              pool.push(item)
              health.catalogRecordings.set(JSON.stringify([item.title, item.artist]), entry)
            }
            if (pool.length >= 50) return pool
          }
        }
      } catch {
        signal.throwIfAborted()
      }
      return pool
    },
    refreshRecommendationSources,
    clearCandidates() {
      choices.clear()
    },
    async batch(batch, signal, sourceHealth, reserveNext) {
      const epoch = generation
      const controller = new AbortController()
      const work = AbortSignal.any([signal, controller.signal])
      let refresh
      sourceHealth.refreshSources ??= () => {
        refresh ??= refreshRecommendationSources(work, sourceHealth.catalogSync)
        return refresh
      }
      let fatal
      const initialWorkers =
        catalog().independentManual() && catalog().independentCount() === 1 ? 5 : 3
      let activeWorkers = initialWorkers
      const workers = []
      const worker = async () => {
        try {
          while (epoch === generation) {
            work.throwIfAborted()
            const id = await reserveNext(work)
            if (!id) break
            const outcome = await prepare(
              id,
              undefined,
              work,
              sourceHealth?.constraints,
              sourceHealth,
            )
            work.throwIfAborted()
            if (sourceHealth) {
              sourceHealth.unreachable =
                outcome === 'unreachable' ? sourceHealth.unreachable + 1 : 0
              if (activeWorkers < 5 && getStore().item(id)?.status === '已入库') {
                activeWorkers++
                workers.push(worker())
              }
            }
          }
        } catch (error) {
          fatal ??= error
          controller.abort()
        }
      }
      try {
        workers.push(...Array.from({ length: initialWorkers }, worker))
        for (const completion of workers) await completion
        if (fatal) throw fatal
        if (sourceHealth.unreachable >= 3)
          throw Error('连续多首歌曲的所有匹配来源均无法访问，请检查网络或音源状态')
      } finally {
        if (sourceHealth?.lyricTasks && !work.aborted) {
          const jobs = sourceHealth.lyricTasks.values()
          const write = async () => {
            for (const job of jobs) {
              if (work.aborted) break
              await job()
            }
          }
          await Promise.all([write(), write()])
        }
        if (work.aborted)
          getStore()
            .db.prepare("UPDATE items SET status='待重试' WHERE batch=? AND status='待处理'")
            .run(batch)
      }
    },
    close() {
      playback.clear()
      playbackRefresh?.controller.abort()
      playbackRefresh = undefined
      clearTimeout(retryTimer)
      bootstrap?.abort()
      bootstrap = undefined
      bootstrapRun = undefined
      retryDelay = 5000
      generation++
      for (const task of running.values()) task.abort()
      active?.abort()
      searchTask?.abort()
      repairing?.abort()
      onlineRows.clear()
      matches.clear()
      choices.clear()
      getStore()?.releaseRecommendationChoices()
    },
  }
}
