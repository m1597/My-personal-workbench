import type { SQLiteDatabase } from 'expo-sqlite'
import type { Manifest } from './manifest'

type Store = Pick<
  SQLiteDatabase,
  'execSync' | 'runSync' | 'getAllSync' | 'getFirstSync' | 'withTransactionSync'
>
export type Track = {
  pos: number
  title: string
  artist: string
  key: string | null
  ext: string | null
}
export type List = { id: string; name: string; total: number; ready: number }
export type FileRow = { key: string; title: string; ext: string; size: number }
export type Resume = { list: string; pos: number; key: string; seconds: number }
export type Queue = {
  list: string
  items: Track[]
  index: number
  before: boolean
  after: boolean
}
export type Library = ReturnType<typeof openLibrary>

export function openLibrary(db: Store) {
  db.execSync(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS files (
      seq INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, title TEXT NOT NULL, ext TEXT NOT NULL, size INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS lists (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS entries (
      list TEXT NOT NULL, pos INTEGER NOT NULL, source TEXT NOT NULL,
      title TEXT NOT NULL, artist TEXT NOT NULL, key TEXT, PRIMARY KEY(list,pos)
    );
    CREATE INDEX IF NOT EXISTS match_audio ON entries(key);
    CREATE TABLE IF NOT EXISTS resume (
      singleton INTEGER PRIMARY KEY, list TEXT, pos INTEGER, key TEXT, seconds REAL
    );
  `)

  // A UNION view forces SQLite to sort all matching rows before each small page or skip.
  // Read one ordered index directly. Only fixed SQL fragments are composed here.
  function songs(list: string) {
    return list
      ? `SELECT e.list, e.pos, e.title, e.artist, e.key, f.ext
         FROM entries e LEFT JOIN files f ON e.key=f.key WHERE e.list=?`
      : `SELECT '' AS list, f.seq AS pos,
           COALESCE((SELECT title FROM entries WHERE key=f.key LIMIT 1), f.title) AS title,
           COALESCE((SELECT artist FROM entries WHERE key=f.key LIMIT 1), '本地音频') AS artist,
           f.key, f.ext FROM files f WHERE ?=''`
  }

  function rows(list: string, offset = 0, limit = 80) {
    return db.getAllSync<Track>(songs(list) + ' ORDER BY pos LIMIT ? OFFSET ?', list, limit, offset)
  }

  function file(key: string) {
    return db.getFirstSync<FileRow>('SELECT * FROM files WHERE key=?', key)
  }

  function lists() {
    return db.getAllSync<List>(`SELECT l.id,l.name,count(e.pos) AS total,count(f.key) AS ready
      FROM lists l LEFT JOIN entries e ON l.id=e.list LEFT JOIN files f ON f.key=e.key
      GROUP BY l.id ORDER BY l.rowid DESC`)
  }

  function writable(id: string) {
    if (!id.startsWith('local:') || !db.getFirstSync('SELECT 1 FROM lists WHERE id=?', id))
      throw Error('电脑歌单只读')
  }

  function append(id: string, track: Track) {
    writable(id)
    if (!track.key || !file(track.key)) throw Error('请先导入音频')
    db.runSync(
      `INSERT INTO entries(list,pos,source,title,artist,key)
      SELECT ?, COALESCE(MAX(pos),-1)+1, ?,?,?,? FROM entries WHERE list=?`,
      id,
      track.key,
      track.title,
      track.artist,
      track.key,
      id,
    )
  }

  // Keep the native queue bounded, even for a 10,000-entry desktop playlist.
  function queue(list: string, pos: number): Queue | null {
    const left = db.getAllSync<Track>(
      songs(list) + ' AND f.ext IS NOT NULL AND pos<? ORDER BY pos DESC LIMIT 4',
      list,
      pos,
    )
    const right = db.getAllSync<Track>(
      songs(list) + ' AND f.ext IS NOT NULL AND pos>=? ORDER BY pos LIMIT 10',
      list,
      pos,
    )
    if (right[0]?.pos !== pos) return null
    const before = left.length > 3
    const after = right.length > 9
    if (before) left.pop()
    if (after) right.pop()
    return { list, items: left.reverse().concat(right), index: left.length, before, after }
  }

  return {
    rows,
    file,
    lists,
    queue,
    append,
    remember(list: string, row: Track, seconds: number) {
      if (!row.key || !Number.isFinite(seconds) || seconds < 0) return
      // A native status event may arrive after a playlist refresh or removal.
      db.runSync(
        'INSERT OR REPLACE INTO resume ' +
          (list
            ? 'SELECT 1,list,pos,key,? FROM entries WHERE list=? AND pos=? AND key=?'
            : "SELECT 1,'',seq,key,? FROM files WHERE ?='' AND seq=? AND key=?"),
        seconds,
        list,
        row.pos,
        row.key,
      )
    },
    restore() {
      const last = db.getFirstSync<Resume>('SELECT * FROM resume WHERE singleton=1')
      if (!last) return null
      const current = queue(last.list, last.pos)
      if (!current || current.items[current.index]?.key !== last.key) return null
      return { queue: current, seconds: last.seconds }
    },
    saveFile(row: FileRow) {
      db.runSync(
        'INSERT OR IGNORE INTO files(key,title,ext,size) VALUES(?,?,?,?)',
        row.key,
        row.title,
        row.ext,
        row.size,
      )
    },
    view(list: string) {
      const count =
        (list
          ? db.getFirstSync<{ n: number }>('SELECT count(*) AS n FROM entries WHERE list=?', list)
          : db.getFirstSync<{ n: number }>('SELECT count(*) AS n FROM files')
        )?.n ?? 0
      const pages = new Map<number, Track[]>()
      return {
        count,
        at(index: number): Track {
          const offset = index - (index % 64)
          let batch = pages.get(offset)
          if (!batch) {
            batch = rows(list, offset, 64)
            if (pages.size >= 5) pages.delete(pages.keys().next().value ?? 0)
          } else pages.delete(offset)
          pages.set(offset, batch)
          const row = batch[index - offset]
          if (!row) throw Error('歌曲列表已变化')
          return row
        },
      }
    },
    importList(data: Manifest) {
      db.withTransactionSync(() => {
        db.runSync(
          'INSERT INTO lists(id,name) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name',
          data.id,
          data.name,
        )
        db.runSync('DELETE FROM entries WHERE list=?', data.id)
        // Batch bindings to avoid thousands of JS/native crossings and one large JSON copy.
        for (let i = 0; i < data.tracks.length; i += 100) {
          const batch = data.tracks.slice(i, i + 100)
          db.runSync(
            'INSERT INTO entries(list,pos,source,title,artist,key) VALUES ' +
              batch.map(() => '(?,?,?,?,?,?)').join(','),
            ...batch.flatMap((t, j) => [data.id, i + j, t.id, t.title, t.artist, t.key]),
          )
        }
        db.runSync(
          `DELETE FROM resume WHERE list=? AND NOT EXISTS (
             SELECT 1 FROM entries e
             WHERE e.list=resume.list AND e.pos=resume.pos AND e.key=resume.key
           )`,
          data.id,
        )
      })
    },
    createList(name: string, first?: Track) {
      if (!name.trim() || name.length > 64) throw Error('请输入 1 到 64 个字符')
      const id = db.getFirstSync<{ id: string }>("SELECT 'local:' || hex(randomblob(16)) AS id")?.id
      if (!id) throw Error('未生成歌单编号')
      db.withTransactionSync(() => {
        db.runSync('INSERT INTO lists(id,name) VALUES(?,?)', id, name.trim())
        if (first) append(id, first)
      })
      return id
    },
    removeEntry(id: string, pos: number) {
      writable(id)
      db.withTransactionSync(() => {
        db.runSync('DELETE FROM entries WHERE list=? AND pos=?', id, pos)
        db.runSync('DELETE FROM resume WHERE list=? AND pos=?', id, pos)
      })
    },
  }
}
