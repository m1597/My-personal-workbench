import { lstat, open, opendir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const maxAssets = 50_000
const formats = {
  image: 'jpg jpeg png gif bmp webp avif heic heif tif tiff psd ico svg jxl dng raw',
  video: 'mp4 m4v mov mkv avi webm wmv mpg mpeg flv mxf 3gp',
  audio: 'mp3 wav aac m4a flac ogg opus aif aiff caf m4b wma',
  model: 'blend obj fbx glb gltf stl ply dae usd usda usdc usdz abc 3ds 3mf c4d max ma mb',
}
const kinds = new Map()
for (const [kind, extensions] of Object.entries(formats)) {
  for (const ext of extensions.split(' ')) kinds.set(`.${ext}`, kind)
}

const windows = process.platform === 'win32'
const pathKey = (value) => (windows ? value.toLowerCase() : value)
const searchKey = (value) => value.normalize('NFC').toLowerCase()
const identity = (info) => [info.dev, info.ino, info.birthtimeNs].join(':')
const getInfo = (file) => lstat(file, { bigint: true })

function validId(id) {
  if (!Number.isSafeInteger(id) || id <= 0) throw Error('编号无效')
  return id
}

function inside(root, file) {
  const relative = path.relative(root, file)
  return (
    relative &&
    !path.isAbsolute(relative) &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`)
  )
}

async function directoryId(dir) {
  const info = await getInfo(dir)
  if (!info.isDirectory() || !info.ino || pathKey(await realpath(dir)) !== pathKey(dir))
    throw Error('请选择本地普通目录，不能包含链接')
  return identity(info)
}

async function online(root) {
  try {
    return (await directoryId(root.path)) === root.identity
  } catch {
    return false
  }
}

// Keep both traversal and SQLite staging bounded. No in-memory list of every file.
async function scan(root, insert, checkOpen) {
  let visited = 0
  let count = 0
  async function visit(dir, depth) {
    if (depth > 32) throw Error('目录超出 32 层，请选择更小的范围')
    await directoryId(dir)
    for await (const entry of await opendir(dir)) {
      checkOpen()
      if (++visited > 200_000) throw Error('目录项超过 20 万，请选择更小的范围')
      const file = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        await visit(file, depth + 1)
        continue
      }
      const kind = kinds.get(path.extname(entry.name).toLowerCase())
      if (!kind || !entry.isFile()) continue
      if (++count > maxAssets) throw Error('单个目录不能超过 5 万项素材')
      const info = await getInfo(file)
      if (!info.isFile() || !info.ino || pathKey(await realpath(file)) !== pathKey(file)) continue
      const relative = path.relative(root, file)
      insert.run(
        relative,
        pathKey(relative),
        identity(info),
        entry.name,
        searchKey(entry.name),
        kind,
        Number(info.size),
        Number(info.mtimeMs),
      )
    }
  }
  await visit(root, 0)
}

function validateFields(value, keys) {
  if (
    !value ||
    typeof value !== 'object' ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).some((key) => !keys.includes(key))
  )
    throw Error('参数无效')
}

function validateTags(tags) {
  if (!Array.isArray(tags) || tags.length > 32) throw Error('最多添加 32 个标签')
  const cleaned = new Map()
  for (const tag of tags) {
    if (typeof tag !== 'string' || tag.length > 64 || !tag.trim() || /\p{Cc}/u.test(tag))
      throw Error('标签须为 1 至 64 字的单行文字')
    const name = tag.trim().normalize('NFC')
    // NFC may expand some code points. Persist only tags the editor can send back.
    if (name.length > 64 || !name.isWellFormed() || /[\u2028\u2029]/u.test(name))
      throw Error('标签须为 1 至 64 字的单行文字')
    const key = searchKey(name)
    if (!cleaned.has(key)) cleaned.set(key, name)
  }
  return cleaned
}

// SQL identifiers cannot be bound. Only these fixed expressions enter ORDER BY.
const sortOrders = new Map([
  ['name', 'nameKey,id'],
  ['modified', 'mtime DESC,nameKey,id'],
  ['rating', 'rating DESC,nameKey,id'],
  ['size', 'size DESC,nameKey,id'],
])

function filters(options) {
  validateFields(options, [
    'folderId',
    'query',
    'kind',
    'favorite',
    'untagged',
    'offset',
    'limit',
    'sort',
  ])
  const order = sortOrders.get(Object.hasOwn(options, 'sort') ? options.sort : 'name')
  if (!order) throw Error('素材排序无效')
  const {
    folderId,
    kind,
    query = '',
    favorite = false,
    untagged = false,
    offset = 0,
    limit = 60,
  } = options
  if (
    typeof query !== 'string' ||
    query.length > 256 ||
    /\p{Cc}/u.test(query) ||
    typeof favorite !== 'boolean' ||
    typeof untagged !== 'boolean' ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  )
    throw Error('筛选条件无效')
  const conditions = []
  const args = []
  if (folderId !== undefined) {
    conditions.push('folderId=?')
    args.push(validId(folderId))
  }
  if (kind !== undefined) {
    if (typeof kind !== 'string' || !Object.hasOwn(formats, kind)) throw Error('素材类型无效')
    conditions.push('kind=?')
    args.push(kind)
  }
  if (favorite) conditions.push('favorite=1')
  if (untagged) conditions.push("tags='[]'")
  if (query.trim()) {
    conditions.push('(instr(nameKey,?)>0 OR instr(tagKeys,?)>0)')
    const needle = searchKey(query.trim())
    args.push(needle, needle)
  }
  return {
    where: conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '',
    args,
    order,
    offset,
    limit: Math.min(120, limit),
  }
}

const schema = `
  CREATE TABLE IF NOT EXISTS folders(
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, path TEXT UNIQUE NOT NULL,
    identity TEXT NOT NULL, offline INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE IF NOT EXISTS assets(
    id INTEGER PRIMARY KEY AUTOINCREMENT, folderId INTEGER NOT NULL REFERENCES folders,
    relative TEXT NOT NULL, pathKey TEXT NOT NULL, identity TEXT NOT NULL,
    name TEXT NOT NULL, nameKey TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL,
    favorite INTEGER NOT NULL DEFAULT 0, rating INTEGER NOT NULL DEFAULT 0 CHECK(rating BETWEEN 0 AND 5),
    tags TEXT NOT NULL DEFAULT '[]', tagKeys TEXT NOT NULL DEFAULT '', missing INTEGER NOT NULL DEFAULT 0,
    UNIQUE(folderId,pathKey,identity)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS byName ON assets(nameKey,id);
  CREATE INDEX IF NOT EXISTS byFolder ON assets(folderId,nameKey,id);
  CREATE INDEX IF NOT EXISTS byFavorite ON assets(nameKey,id) WHERE favorite=1;
  CREATE TEMP TABLE stage(
    relative TEXT, pathKey TEXT PRIMARY KEY, identity TEXT, name TEXT, nameKey TEXT, kind TEXT, size INTEGER, mtime INTEGER
  ) STRICT;
`

function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

// Upgrade the initial development schema before allowing any IDs to be retired.
function initialize(db) {
  db.exec('PRAGMA foreign_keys=ON')
  const legacy = db
    .prepare(`SELECT 1 FROM sqlite_schema WHERE type='table'
    AND name IN ('folders','assets') AND sql NOT LIKE '%AUTOINCREMENT%'`)
    .get()
  if (!legacy) return db.exec(schema)
  transaction(db, () => {
    db.exec(`ALTER TABLE assets RENAME TO old_assets;
      ALTER TABLE folders RENAME TO old_folders;
      DROP INDEX IF EXISTS byName;
      DROP INDEX IF EXISTS byFavorite;
      DROP INDEX IF EXISTS byFolder;`)
    db.exec(schema)
    db.exec(`INSERT INTO folders SELECT * FROM old_folders;
      INSERT INTO assets SELECT * FROM old_assets;
      DROP TABLE old_assets;
      DROP TABLE old_folders;`)
  })
}

// The same path may be occupied by a different file. Keep the old ID and annotations
// on the missing record, never attach them to the replacement.
function merge(db, root) {
  return transaction(db, () => {
    const id =
      root.id ??
      db
        .prepare('INSERT INTO folders(name,path,identity) VALUES(?,?,?)')
        .run(path.basename(root.path) || root.path, root.path, root.identity).lastInsertRowid
    db.prepare(`INSERT INTO assets(folderId,relative,pathKey,identity,name,nameKey,kind,size,mtime)
      SELECT ?,relative,pathKey,identity,name,nameKey,kind,size,mtime FROM stage
      WHERE NOT EXISTS (SELECT 1 FROM assets a WHERE a.folderId=? AND a.pathKey=stage.pathKey
        AND a.identity=stage.identity AND a.missing=0 AND a.relative=stage.relative
        AND a.size=stage.size AND a.mtime=stage.mtime)
      ON CONFLICT(folderId,pathKey,identity) DO UPDATE SET relative=excluded.relative,
        name=excluded.name,nameKey=excluded.nameKey,kind=excluded.kind,size=excluded.size,mtime=excluded.mtime,missing=0
      `).run(id, id)
    db.prepare(`UPDATE assets SET missing=1 WHERE folderId=? AND missing=0 AND NOT EXISTS
      (SELECT 1 FROM stage WHERE stage.pathKey=assets.pathKey AND stage.identity=assets.identity)`).run(
      id,
    )
    if (db.prepare('SELECT count(*) AS n FROM assets WHERE missing=0').get().n > maxAssets)
      throw Error('素材总数不能超过 5 万项')
    db.prepare('UPDATE folders SET offline=0 WHERE id=?').run(id)
    return id
  })
}

export function openLibrary(dbPath) {
  const db = new DatabaseSync(dbPath)
  try {
    initialize(db)
  } catch (error) {
    db.close()
    throw error
  }
  let closed = false
  let scanning = false
  // Folder counts include missing entries. An annotation never changes membership.
  let folderCache
  const version = db.prepare('PRAGMA data_version')

  function checkOpen() {
    if (closed) throw Error('素材库已关闭')
  }

  async function synchronize(readRoot) {
    checkOpen()
    if (scanning) throw Error('正在扫描，请稍后重试')
    scanning = true
    try {
      const root = await readRoot()
      checkOpen()
      const markOffline = () => {
        checkOpen()
        if (!root.id) throw Error('无法读取所选文件夹')
        db.prepare('UPDATE folders SET offline=1 WHERE id=?').run(root.id)
        return root.id
      }
      if (!(await online(root))) return markOffline()
      try {
        await scan(root.path, db.prepare('INSERT INTO stage VALUES(?,?,?,?,?,?,?,?)'), checkOpen)
      } catch (error) {
        checkOpen()
        if (!(await online(root))) return markOffline()
        throw error
      }
      if (!(await online(root))) return markOffline()
      checkOpen()
      return merge(db, root)
    } finally {
      scanning = false
      folderCache = undefined
      if (!closed) db.exec('DELETE FROM stage')
    }
  }

  function addFolder(dir) {
    return synchronize(async () => {
      if (
        typeof dir !== 'string' ||
        !path.isAbsolute(dir) ||
        (windows && !/^[A-Za-z]:[\\/]/.test(dir))
      )
        throw Error('请选择本地文件夹')
      const root = path.resolve(dir)
      const folders = db.prepare('SELECT * FROM folders').all()
      for (const folder of folders) {
        if (pathKey(root) === pathKey(folder.path)) return folder
        if (inside(root, folder.path) || inside(folder.path, root))
          throw Error('不能添加重叠的素材目录')
      }
      if (folders.length >= 128) throw Error('最多添加 128 个文件夹')
      return { path: root, identity: await directoryId(root) }
    })
  }

  function refresh(id) {
    return synchronize(() => {
      const folder = db.prepare('SELECT * FROM folders WHERE id=?').get(validId(id))
      if (!folder) throw Error('未找到素材文件夹')
      return folder
    })
  }

  function removeFolder(id) {
    checkOpen()
    validId(id)
    if (scanning) throw Error('正在扫描，请稍后重试')
    transaction(db, () => {
      db.prepare('DELETE FROM assets WHERE folderId=?').run(id)
      if (!db.prepare('DELETE FROM folders WHERE id=?').run(id).changes)
        throw Error('未找到素材文件夹')
    })
    folderCache = undefined
  }

  function list(options = {}) {
    checkOpen()
    const { where, args, order, offset, limit } = filters(options)
    const current = version.get().data_version
    if (folderCache?.version !== current) {
      const rows = db
        .prepare(`SELECT id,name,path,offline,
          (SELECT count(*) FROM assets WHERE folderId=folders.id) AS count FROM folders ORDER BY id`)
        .all()
      folderCache = { version: current, rows }
    }
    const folders = folderCache.rows.map((folder) => ({ ...folder, offline: !!folder.offline }))
    const offline = new Set(folders.filter((folder) => folder.offline).map((folder) => folder.id))
    const total = where
      ? db.prepare(`SELECT count(*) AS n FROM assets${where}`).get(...args).n
      : folders.reduce((sum, folder) => sum + folder.count, 0)
    // The name indexes already serve the default order. For other orders, sort
    // narrow keys first and fetch paths and tags for at most one page.
    const page = `${where} ORDER BY ${order} LIMIT ? OFFSET ?`
    const selection =
      order === sortOrders.get('name')
        ? page
        : `WHERE id IN (SELECT id FROM assets ${page}) ORDER BY ${order}`
    const items = db
      .prepare(`SELECT id,folderId,name,relative,kind,size,mtime,tags,favorite,rating,missing
       FROM assets ${selection}`)
      .all(...args, limit, offset)
      .map((row) => ({
        ...row,
        tags: JSON.parse(row.tags),
        favorite: !!row.favorite,
        missing: !!row.missing || offline.has(row.folderId),
      }))
    return { folders, items, total }
  }

  function update(id, patch) {
    checkOpen()
    validId(id)
    validateFields(patch, ['tags', 'favorite', 'rating'])
    const fields = []
    const args = []
    if (Object.hasOwn(patch, 'tags')) {
      const tags = validateTags(patch.tags)
      fields.push('tags=?', 'tagKeys=?')
      args.push(JSON.stringify([...tags.values()]), [...tags.keys()].join('\n'))
    }
    if (Object.hasOwn(patch, 'rating')) {
      if (!Number.isInteger(patch.rating) || patch.rating < 0 || patch.rating > 5)
        throw Error('评分应为 0 至 5 的整数')
      fields.push('rating=?')
      args.push(patch.rating)
    }
    if (Object.hasOwn(patch, 'favorite')) {
      if (typeof patch.favorite !== 'boolean') throw Error('收藏状态无效')
      fields.push('favorite=?')
      args.push(Number(patch.favorite))
    }
    if (!fields.length) throw Error('请选择要更新的标注')
    const result = db.prepare(`UPDATE assets SET ${fields.join(',')} WHERE id=?`).run(...args, id)
    if (!result.changes) throw Error('未找到素材')
  }

  async function resolveSnapshot(id) {
    checkOpen()
    const authorized = db.prepare(`SELECT f.path,f.identity,a.relative,a.identity AS fileId
      FROM assets a JOIN folders f ON f.id=a.folderId
      WHERE a.id=? AND NOT a.missing AND NOT f.offline`)
    const row = authorized.get(validId(id))
    if (!row || !(await online(row))) throw Error('素材不可用，请刷新文件夹')
    const file = path.resolve(row.path, row.relative)
    if (!inside(row.path, file)) throw Error('素材路径超出授权目录')
    const info = await getInfo(file)
    if (
      !info.isFile() ||
      identity(info) !== row.fileId ||
      pathKey(await realpath(file)) !== pathKey(file)
    )
      throw Error('素材已变更，请刷新文件夹')
    checkOpen()
    if (!authorized.get(id)) throw Error('素材授权已失效')
    return {
      file,
      version: [row.fileId, info.size, info.mtimeNs, info.ctimeNs].join(':'),
    }
  }

  async function resolveFile(id) {
    return (await resolveSnapshot(id)).file
  }

  async function artwork(id, parse, authorized = () => true) {
    const file = await resolveFile(id)
    if (!authorized() || path.extname(file).toLowerCase() !== '.png') throw Error()
    const handle = await open(file, 'r')
    try {
      const info = await handle.stat({ bigint: true })
      const verify = () => {
        checkOpen()
        if (
          !authorized() ||
          !info.isFile() ||
          db.prepare('SELECT identity FROM assets WHERE id=? AND NOT missing').get(id)?.identity !==
            identity(info)
        )
          throw Error()
      }
      verify()
      const rows = await parse(handle, Number(info.size), authorized)
      verify()
      const after = await handle.stat({ bigint: true })
      if (
        after.mtimeNs !== info.mtimeNs ||
        after.size !== info.size ||
        (await resolveFile(id)) !== file
      )
        throw Error()
      return rows
    } finally {
      await handle.close()
    }
  }

  return {
    artwork,
    addFolder,
    removeFolder,
    refresh,
    list,
    update,
    resolveFile,
    resolveSnapshot,
    close() {
      if (!closed) db.close()
      closed = true
    },
  }
}
