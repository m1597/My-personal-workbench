import path from 'node:path'
import { artistMatches, titleMatch } from './music-discovery.mjs'
import { createHash } from 'node:crypto'
import { lstat, open } from 'node:fs/promises'

const maximum = 512 * 1024
export const lyricPath = (file) => path.join(path.dirname(file), path.parse(file).name + '.lrc')
const digest = (data) => createHash('sha256').update(data).digest('hex')
// 只判断整行是否可见，不移除正常歌词内部的连接符或方向标记。
const visibleText = (word) => (/[^\s\p{Cf}\p{Cc}]/u.test(word) ? word.trim() : '')
export function lyricLines(raw, translations = false) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > maximum) return []
  const offset = Number(raw.match(/^\s*\[offset:([+-]?\d+)\]/im)?.[1] ?? 0)
  const result = new Map()
  for (const line of raw.split(/\r?\n/)) {
    const tags = /^\s*((?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]\s*)+)(.*)$/.exec(line)
    if (!tags) continue
    for (const match of tags[1].matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)) {
      if (Number(match[2]) >= 60) continue
      const millis =
        (Number(match[1]) * 60 + Number(match[2])) * 1000 +
        Number((match[3] || '').padEnd(3, '0')) -
        offset
      const at = millis / 1000
      // Bilingual LRC sidecars place the original before its translation at the same timestamp.
      const word = visibleText(tags[2])
      const words = result.get(at) ?? []
      if (word && !words.includes(word) && words.length < (translations ? 2 : 1)) words.push(word)
      result.set(at, words)
    }
  }
  if (result.size)
    return [...result]
      .sort((a, b) => a[0] - b[0])
      .map(([at, words]) => [at, ...(words.length ? words : [''])])
  return raw
    .split(/\r?\n/)
    .map(visibleText)
    .filter((line) => line && !/^\[(?:[a-z]+:|\d+:)/i.test(line))
    .map((line) => [null, line])
}
export function downloadLrc(original, translation, bilingual) {
  const rows = lyricLines(original, true)
  if (!rows.length) return ''
  if (rows[0][0] === null) return original
  // Preserve original LRC formatting when there is no second language to add or remove.
  if (!rows.some((row) => row.length > 2) && (!bilingual || !translation)) return original
  const translated = new Map(lyricLines(translation))
  const meta = original.split(/\r?\n/).filter((line) => /^\s*\[(?:ar|al|ti|by|re|ve):/i.test(line))
  for (const [at, word, inline] of rows) {
    const millis = Math.max(0, Math.round(at * 1000))
    const stamp =
      '[' +
      String(Math.floor(millis / 60000)).padStart(2, '0') +
      ':' +
      String(Math.floor(millis / 1000) % 60).padStart(2, '0') +
      '.' +
      String(millis % 1000).padStart(3, '0') +
      ']'
    meta.push(stamp + word)
    const extra = inline || translated.get(at)
    if (bilingual && extra && extra !== word) meta.push(stamp + extra)
  }
  return meta.join('\r\n') + '\r\n'
}
async function content(file) {
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size > maximum) throw Error('歌词文件不可用')
  const handle = await open(file, 'r')
  try {
    const current = await handle.stat()
    if (current.ino !== stat.ino || current.dev !== stat.dev) throw Error('歌词文件已变化')
    const buffer = Buffer.alloc(stat.size + 1)
    const { bytesRead } = await handle.read(buffer)
    if (bytesRead !== stat.size) throw Error('歌词文件已变化')
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}
function matchesTags(raw, track) {
  if (!track) return true
  const artist = raw.match(/^\s*\[ar:([^\]\r\n]+)\]/im)?.[1].trim()
  const title = raw.match(/^\s*\[ti:([^\]\r\n]+)\]/im)?.[1].trim()
  const credits = (name) =>
    name
      .split(/[、,;/&]/u)
      .map((part) => part.trim())
      .filter(Boolean)
  if (artist && track.artist && !['未知艺人', 'Various Artists'].includes(track.artist)) {
    const overlap = credits(track.artist).some((name) =>
      credits(artist).some((tag) => artistMatches(tag, name) || artistMatches(name, tag)),
    )
    if (!overlap) return false
  }
  if (!title || !track.title) return true
  const singer = artist || track.artist || '未知艺人'
  const a = { title: track.title, artist: singer }
  const b = { title, artist: singer }
  if (titleMatch(a, b) === 'exact' || titleMatch(b, a) === 'exact') return true
  // Ignore descriptive subtitles (often nested soundtrack/translation credits), but keep
  // distinguishing edition labels such as "(Live)" and "(Matte Remix)".
  const plain = (name) =>
    name
      .normalize('NFKC')
      .split(
        /\s*\((?![^()]*(?:live|remix|remaster|acoustic|instrumental|version|现场|混音|重制|伴奏|版))/iu,
      )[0]
  a.title = plain(a.title)
  b.title = plain(b.title)
  return titleMatch(a, b) === 'exact' || titleMatch(b, a) === 'exact'
}
// Only confirmed absence is actionable. A bad, empty or unreadable sidecar may be user-owned.
export async function missingLyrics(store, ids) {
  if (
    !Array.isArray(ids) ||
    ids.length > 1000 ||
    ids.some((id) => typeof id !== 'string' || !/^local-[a-zA-Z0-9_-]{1,114}$/.test(id))
  )
    throw Error('无效歌曲列表')
  const query = store.db.prepare(
    'SELECT file FROM local_tracks WHERE id=? AND available=1 AND awaitingLocation=0 AND listed=1',
  )
  async function missing(id) {
    const file = query.get(id)?.file
    if (!file || file.startsWith('\\\\') || file.startsWith('//')) return false
    try {
      if (!(await store.library.acceptsVolume(file)) || !(await lstat(file)).isFile()) return false
      return !(await hasLyricFile(file))
    } catch {
      /* Offline volumes and unreadable audio are not candidates. */
    }
    return false
  }
  const unique = [...new Set(ids)]
  const result = []
  for (let i = 0; i < unique.length; i += 8) {
    const batch = unique.slice(i, i + 8)
    const flags = await Promise.all(batch.map(missing))
    result.push(...batch.filter((_, index) => flags[index]))
  }
  return result
}
export async function localLines(audio, track, translations = false) {
  try {
    const raw = (await content(lyricPath(audio))).toString('utf8')
    return matchesTags(raw, track) ? lyricLines(raw, translations) : []
  } catch {
    return []
  }
}
function records(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS lyric_files(audio TEXT PRIMARY KEY, file TEXT NOT NULL, digest TEXT NOT NULL, identity TEXT NOT NULL)',
  )
  return db
}
export async function hasLyricFile(audio) {
  try {
    await lstat(lyricPath(audio))
    return true
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return false
  }
}
export async function saveLyrics(db, audio, fetchLyric) {
  if (await hasLyricFile(audio)) return
  const file = lyricPath(audio)
  const raw = await fetchLyric()
  if (!lyricLines(raw).some(([, line]) => line)) return
  const handle = await open(file, 'wx')
  let identity
  try {
    await handle.writeFile(raw)
    const stat = await handle.stat({ bigint: true })
    identity = [stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs].join(':')
  } finally {
    await handle.close()
  }
  records(db)
    .prepare('INSERT OR REPLACE INTO lyric_files VALUES (?,?,?,?)')
    .run(audio, file, digest(raw), identity)
  return true
}
export async function saveLyricReport(db, audio, fetchLyric, track) {
  let status = '已有文件'
  try {
    const saved = await saveLyrics(db, audio, async () => {
      let raw
      try {
        raw = await fetchLyric()
      } catch (error) {
        status =
          error.name === 'TimeoutError' || error.code === 'ETIMEDOUT' ? '请求超时' : '请求失败'
        return ''
      }
      if (
        raw?.instrumental ||
        (typeof raw === 'string' && /纯音乐，请欣赏|纯音乐，请您欣赏/.test(raw))
      )
        status = '纯音乐'
      else if (!raw) status = '音源无词'
      else {
        const lines = lyricLines(raw)
        if (!lines.some(([at, line]) => at !== null && line)) {
          const blank = lines.length
            ? !lines.some(([, line]) => line)
            : typeof raw === 'string' && Buffer.byteLength(raw) <= maximum && !visibleText(raw)
          status = blank ? '音源无词' : '格式不适用'
        } else if (!matchesTags(raw, track)) status = '录音不符'
        else if (track?.duration > 0 && lines.some(([at, line]) => line && at > track.duration + 3))
          status = '时长不符'
        else return raw
      }
      return ''
    })
    return saved ? '已保存' : status
  } catch (error) {
    return error.code === 'EEXIST' ? '已有文件' : '写入失败'
  }
}
export async function ownedLyrics(db, audio) {
  const file = lyricPath(audio)
  const row = records(db)
    .prepare('SELECT digest,identity FROM lyric_files WHERE audio=? AND file=?')
    .get(audio, file)
  try {
    if (!row) return null
    const stat = await lstat(file, { bigint: true })
    if (row.identity !== [stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs].join(':')) return null
    return row.digest === digest(await content(file)) ? file : null
  } catch {
    return null
  }
}
