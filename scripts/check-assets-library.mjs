import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { openLibrary } from '../components/assets/library.mjs'

async function setup(t) {
  const base = await mkdtemp(path.join(tmpdir(), 'fitbay-assets-'))
  const root = path.join(base, '原始素材')
  const dbPath = path.join(base, 'assets.sqlite')
  await mkdir(root)
  const lib = openLibrary(dbPath)
  t.after(async () => {
    lib.close()
    await rm(base, { recursive: true, force: true })
  })
  return { base, root, dbPath, lib }
}

test('递归原位索引四种文件，忽略非素材；重新扫描和重开库不重复、不写原件', async (t) => {
  const { root, dbPath, lib } = await setup(t)
  await mkdir(path.join(root, '项目'))
  for (const name of ['封面.PNG', '示例.mp4', '背景.flac', '项目/建筑.blend', '说明.txt']) {
    await writeFile(path.join(root, name), '原件')
  }
  const before = await readdir(root, { recursive: true })
  const folderId = await lib.addFolder(root)
  assert.equal(await lib.addFolder(root), folderId)
  await lib.refresh(folderId)
  const snapshot = lib.list()
  assert.equal(snapshot.total, 4)
  assert.deepEqual(snapshot.folders, [
    { id: folderId, path: root, name: path.basename(root), offline: false, count: 4 },
  ])
  assert.deepEqual(snapshot.items.map((item) => item.kind).sort(), [
    'audio',
    'image',
    'model',
    'video',
  ])
  const model = snapshot.items.find((item) => item.kind === 'model')
  assert.equal(model.name, '建筑.blend')
  assert.equal(model.folderId, folderId)
  assert.equal(path.normalize(model.relative), path.join('项目', '建筑.blend'))
  assert.equal(model.size, Buffer.byteLength('原件'))
  assert.ok(model.mtime > 0)
  assert.equal(model.missing, false)
  assert.equal(await lib.resolveFile(model.id), path.join(root, '项目', '建筑.blend'))
  assert.deepEqual(await readdir(root, { recursive: true }), before)
  assert.equal(await readFile(path.join(root, model.relative), 'utf8'), '原件')
  lib.close()
  const reopened = openLibrary(dbPath)
  try {
    assert.deepEqual(reopened.list(), snapshot)
  } finally {
    reopened.close()
  }
})

test('同名隔离，保留标签、收藏和评分，搜索支持规范化、字面子串和未标注筛选', async (t) => {
  const { root, base, lib, dbPath } = await setup(t)
  const other = path.join(base, '别处')
  await mkdir(other)
  for (const dir of [root, other]) await writeFile(path.join(dir, 'Fit_Bay.jpg'), '1')
  const folderId = await lib.addFolder(root)
  await lib.addFolder(other)
  const id = lib.list({ folderId }).items[0].id
  lib.update(id, { tags: [' 分镜 ', 'Ai%', 'ai%', 'Café', 'Café'], favorite: true, rating: 5 })
  await lib.refresh(folderId)
  lib.close()
  const reopened = openLibrary(dbPath)
  try {
    const {
      items: [item],
    } = reopened.list({ query: ' 分镜 ', favorite: true, kind: 'image', folderId })
    assert.deepEqual(item.tags, ['分镜', 'Ai%', 'Café'])
    assert.equal(item.rating, 5)
    assert.equal(item.favorite, true)
    assert.equal(reopened.list({ query: 'CAFÉ' }).total, 1)
    assert.equal(reopened.list({ query: '%' }).total, 1)
    assert.equal(reopened.list({ query: 't_bA' }).total, 2)
    assert.equal(reopened.list({ kind: 'model' }).total, 0)
    assert.equal(reopened.list({ untagged: true }).total, 1)
    assert.equal(reopened.list({ favorite: true, untagged: true }).total, 0)
    reopened.update(id, { tags: [] })
    assert.equal(reopened.list({ favorite: true, untagged: true }).total, 1)
    reopened.update(id, { favorite: false, rating: 0 })
    assert.equal(reopened.list({ favorite: true }).total, 0)
    assert.equal(reopened.list({ folderId }).items[0].rating, 0)
  } finally {
    reopened.close()
  }
})

test('非法标注整笔拒绝，异常查询和伪造 ID 不触及文件', async (t) => {
  const { lib, root } = await setup(t)
  await writeFile(path.join(root, '图.png'), 'A')
  await lib.addFolder(root)
  const before = lib.list()
  const { id } = before.items[0]
  for (const patch of [
    null,
    {},
    { favorite: true, rating: 6 },
    { rating: -1 },
    { rating: 1.5 },
    { favorite: 1 },
    { tags: 'tag' },
    { tags: [' '] },
    { tags: ['a', false] },
    { tags: ['a'.repeat(65)] },
    { tags: Array(33).fill('a') },
    { tags: ['a\nb'] },
    { path: root },
    { rating: 3, kind: 'audio' },
  ])
    assert.throws(() => lib.update(id, patch))
  assert.throws(() => lib.update(id + 1, { favorite: true }))
  for (const filter of [
    null,
    new Date(),
    { folderId: -1 },
    { offset: -1 },
    { limit: 0 },
    { kind: 'all' },
    { favorite: 'true' },
    { query: 'a'.repeat(257) },
  ]) {
    assert.throws(() => lib.list(filter))
  }
  await assert.rejects(lib.resolveFile('../a.png'))
  await assert.rejects(lib.resolveFile(id + 1))
  await assert.rejects(lib.refresh('1'))
  assert.deepEqual(lib.list(), before)
})

test('文件缺失和根离线保留原记录与标注，重连识别旧文件，换盘和同名替换不能继承', async (t) => {
  const { lib, root, base } = await setup(t)
  const file = path.join(root, 'a.mp3')
  const saved = path.join(base, 'saved.mp3')
  await writeFile(file, 'aaa')
  const folderId = await lib.addFolder(root)
  const id = lib.list().items[0].id
  lib.update(id, { favorite: true })
  const offline = path.join(base, 'offline')
  await rename(root, offline)
  await lib.refresh(folderId)
  assert.equal(lib.list().folders[0].offline, true)
  assert.equal(lib.list().items[0].missing, true)
  lib.update(id, { tags: ['珍藏'] })
  await mkdir(root)
  await writeFile(file, 'bbb')
  await lib.refresh(folderId)
  assert.equal(lib.list().folders[0].offline, true)
  await assert.rejects(lib.resolveFile(id))
  await rename(root, path.join(base, 'new-root'))
  await rename(offline, root)
  await lib.refresh(folderId)
  assert.equal(await lib.resolveFile(id), file)
  await rename(file, saved)
  await lib.refresh(folderId)
  assert.equal(lib.list().items[0].missing, true)
  await writeFile(file, 'ccc')
  await assert.rejects(lib.resolveFile(id))
  await lib.refresh(folderId)
  const { items } = lib.list()
  assert.equal(items.length, 2)
  assert.equal(items.find((row) => row.id !== id).favorite, false)
  assert.deepEqual(items.find((row) => row.id === id).tags, ['珍藏'])
  assert.equal(items.find((row) => row.id === id).missing, true)
  await assert.rejects(lib.resolveFile(id))
  await rename(file, path.join(base, 'different.mp3'))
  await rename(saved, file)
  await lib.refresh(folderId)
  assert.equal(await lib.resolveFile(id), file)
})

test('拒绝嵌套根和目录联接，扫描跳过循环，拖出前复查路径和真实文件身份', async (t) => {
  const { root, base, lib } = await setup(t)
  const child = path.join(root, 'child')
  const alias = path.join(base, 'alias')
  const moved = path.join(base, 'moved')
  await mkdir(child)
  await writeFile(path.join(child, 'image.png'), '1')
  await symlink(root, path.join(root, 'loop'), 'junction')
  await symlink(root, alias, 'junction')
  await assert.rejects(lib.addFolder('.'))
  await assert.rejects(lib.addFolder(alias))
  await assert.rejects(lib.addFolder(path.join(alias, 'child')))
  const folderId = await lib.addFolder(root)
  await assert.rejects(lib.addFolder(child))
  await assert.rejects(lib.addFolder(base))
  assert.equal(lib.list().total, 1)
  const { id } = lib.list().items[0]
  await rename(child, moved)
  await symlink(moved, child, 'junction')
  await assert.rejects(lib.resolveFile(id))
  await lib.refresh(folderId)
  assert.equal(lib.list().items[0].missing, true)
})

test('分页上限与稳定顺序，刷新期间仍可标注', async (t) => {
  const { root, lib } = await setup(t)
  for (let i = 0; i < 125; i++) await writeFile(path.join(root, `${i}.webp`), 'x')
  const folderId = await lib.addFolder(root)
  assert.equal(lib.list().items.length, 60)
  const first = lib.list({ limit: 1000 })
  assert.equal(first.items.length, 120)
  const second = lib.list({ offset: 120 })
  assert.equal(second.items.length, 5)
  assert.equal(new Set([...first.items, ...second.items].map((row) => row.id)).size, 125)
  const refresh = lib.refresh(folderId)
  lib.update(first.items[0].id, { rating: 4 })
  await assert.rejects(lib.refresh(folderId))
  await refresh
  assert.equal(lib.list().items[0].rating, 4)
})

test('撤销文件夹只清理该目录的索引和标注，立即作废在途请求，重加不复用旧编号', async (t) => {
  const { root, base, dbPath, lib } = await setup(t)
  const other = path.join(base, '保留')
  await mkdir(other)
  await writeFile(path.join(other, 'B.jpg'), 'B')
  const keep = await lib.addFolder(other)
  const kept = lib.list({ folderId: keep })
  const file = path.join(root, 'A.jpg')
  await writeFile(file, '原件')
  const folder = await lib.addFolder(root)
  const id = lib.list({ folderId: folder }).items[0].id
  lib.update(id, { tags: ['旧标注'], favorite: true, rating: 5 })
  const scan = lib.refresh(folder)
  assert.throws(() => lib.removeFolder(folder), /扫描/)
  await scan
  for (const invalid of [String(folder), 0, -1, 1.5, folder + 1])
    assert.throws(() => lib.removeFolder(invalid))
  const pending = lib.resolveFile(id)
  lib.removeFolder(folder)
  await assert.rejects(pending)
  assert.deepEqual(lib.list(), kept)
  assert.equal(await readFile(file, 'utf8'), '原件')
  lib.close()
  const reopened = openLibrary(dbPath)
  try {
    const newFolder = await reopened.addFolder(root)
    assert.notEqual(newFolder, folder)
    assert.equal(await reopened.addFolder(root), newFolder)
    const item = reopened.list({ folderId: newFolder }).items[0]
    assert.notEqual(item.id, id)
    assert.deepEqual(item.tags, [])
    assert.equal(item.favorite, false)
    assert.equal(item.rating, 0)
    assert.throws(() => reopened.removeFolder(folder))
    assert.throws(() => reopened.update(id, { rating: 4 }))
    await assert.rejects(reopened.resolveFile(id))
    await assert.rejects(reopened.refresh(folder))
    assert.equal(await reopened.resolveFile(item.id), file)
  } finally {
    reopened.close()
  }
})

test('旧库升级保留标注，撤销失败整笔回滚，成功后不再复用原 ID', async (t) => {
  const { root, lib, dbPath } = await setup(t)
  await writeFile(path.join(root, '图.png'), '1')
  const folder = await lib.addFolder(root)
  const id = lib.list().items[0].id
  lib.update(id, { tags: ['保留'] })
  const before = lib.list()
  lib.close()
  const db = new DatabaseSync(dbPath)
  try {
    // Recreate the first development schema without AUTOINCREMENT.
    const oldSchema = db
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE name IN ('folders','assets') ORDER BY name DESC",
      )
      .all()
    db.exec(
      'ALTER TABLE assets RENAME TO original_assets; ALTER TABLE folders RENAME TO original_folders',
    )
    for (const { sql } of oldSchema) db.exec(sql.replace(' AUTOINCREMENT', ''))
    db.exec(
      'INSERT INTO folders SELECT * FROM original_folders; INSERT INTO assets SELECT * FROM original_assets; DROP TABLE original_assets; DROP TABLE original_folders',
    )
    const upgraded = openLibrary(dbPath)
    try {
      assert.deepEqual(upgraded.list(), before)
      db.exec(
        "CREATE TRIGGER blocked BEFORE DELETE ON folders BEGIN SELECT RAISE(ABORT,'blocked'); END",
      )
      assert.throws(() => upgraded.removeFolder(folder), /blocked/)
      assert.deepEqual(upgraded.list(), before)
      db.exec('DROP TRIGGER blocked')
      upgraded.removeFolder(folder)
      assert.notEqual(await upgraded.addFolder(root), folder)
      assert.notEqual(upgraded.list().items[0].id, id)
    } finally {
      upgraded.close()
    }
  } finally {
    db.close()
  }
})

test('五万项上限只计算在库文件，替换时保留原标注并允许继续刷新', async (t) => {
  const { root, base, dbPath, lib } = await setup(t)
  const file = path.join(root, '封面.png')
  await writeFile(file, 'original')
  const folderId = await lib.addFolder(root)
  const id = lib.list().items[0].id
  lib.update(id, { tags: ['旧图'] })
  const other = path.join(base, 'other')
  await mkdir(other)
  const second = await lib.addFolder(other)
  const db = new DatabaseSync(dbPath)
  try {
    db.prepare(`WITH RECURSIVE numbers(i) AS
      (VALUES(1) UNION ALL SELECT i+1 FROM numbers WHERE i < 49999)
      INSERT INTO assets(folderId,relative,pathKey,identity,name,nameKey,kind,size,mtime)
      SELECT ?,i,i,i,i,i,'image',10,0 FROM numbers`).run(second)
  } finally {
    db.close()
  }
  await rename(file, path.join(base, 'old.png'))
  await writeFile(file, 'replacement')
  await lib.refresh(folderId)
  assert.equal(lib.list({ query: '旧图' }).items[0].missing, true)
  assert.equal(lib.list({ folderId, untagged: true }).total, 1)
  await writeFile(path.join(root, 'extra.png'), 'over limit')
  await assert.rejects(lib.refresh(folderId), /5 万/)
  assert.equal(lib.list({ folderId }).total, 2)
})

test('同名替换立即阻止旧 ID 拖出，合并失败回滚且下次扫描可恢复', async (t) => {
  const { root, base, lib, dbPath } = await setup(t)
  const file = path.join(root, '图.png')
  await writeFile(file, 'A')
  const folderId = await lib.addFolder(root)
  const { id } = lib.list().items[0]
  lib.update(id, { favorite: true })
  const before = lib.list()
  await rename(file, path.join(base, 'old.png'))
  await writeFile(file, 'B')
  await assert.rejects(lib.resolveFile(id))
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(
      "CREATE TRIGGER interrupted BEFORE UPDATE OF offline ON folders BEGIN SELECT RAISE(ABORT,'interrupted'); END",
    )
    await assert.rejects(lib.refresh(folderId), /interrupted/)
    assert.deepEqual(lib.list(), before)
    db.exec('DROP TRIGGER interrupted')
  } finally {
    db.close()
  }
  await lib.refresh(folderId)
  const result = lib.list()
  assert.equal(result.total, 2)
  assert.equal(result.items.find((item) => !item.missing).favorite, false)
  assert.equal(result.items.find((item) => item.favorite).id, id)
})

test('扫描超深拒绝提交不完整结果，关闭取消未完成扫描', async (t) => {
  const { root, lib, dbPath } = await setup(t)
  await writeFile(path.join(root, 'one.obj'), '1')
  const folderId = await lib.addFolder(root)
  const before = lib.list()
  await writeFile(path.join(root, 'two.obj'), '2')
  await mkdir(path.join(root, ...Array(34).fill('x')), { recursive: true })
  await assert.rejects(lib.refresh(folderId))
  assert.deepEqual(lib.list(), before)
  const refresh = lib.refresh(folderId)
  lib.close()
  await assert.rejects(refresh)
  const reopened = openLibrary(dbPath)
  try {
    assert.deepEqual(reopened.list(), before)
  } finally {
    reopened.close()
  }
})

test('五万条素材翻页和修改标注复用目录计数，外部提交与撤销立即失效', async (t) => {
  const { root, lib, dbPath } = await setup(t)
  const folder = await lib.addFolder(root)
  const db = new DatabaseSync(dbPath)
  try {
    const { StatementSync } = await import('node:sqlite')
    const all = StatementSync.prototype.all
    let counts = 0
    t.mock.method(StatementSync.prototype, 'all', function (...args) {
      if (/count\(\*\).*from assets/i.test(this.sourceSQL)) counts++
      return all.apply(this, args)
    })
    db.prepare(
      'WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<50000) ' +
        'INSERT INTO assets(folderId,relative,pathKey,identity,name,nameKey,kind,size,mtime) ' +
        "SELECT ?,i,i,i,i,i,'image',10,0 FROM n",
    ).run(folder)
    const first = lib.list()
    first.folders[0].count = 0
    lib.update(first.items[0].id, { tags: ['风景'], favorite: true })
    const start = performance.now()
    for (let i = 0; i < 20; i++) {
      const page = lib.list({ offset: i * 60 })
      assert.equal(page.total, 50000)
      assert.equal(page.folders[0].count, 50000)
      assert.equal(page.items.length, 60)
    }
    const pages = performance.now() - start
    const favorites = performance.now()
    for (let i = 0; i < 10; i++) assert.equal(lib.list({ favorite: true }).total, 1)
    t.diagnostic(
      '20 pages ' +
        pages.toFixed(1) +
        ' ms, 10 favorite queries ' +
        (performance.now() - favorites).toFixed(1) +
        ' ms, folder counts ' +
        counts,
    )
    assert.equal(counts, 1)
    db.exec('DELETE FROM assets WHERE id=50000')
    assert.equal(lib.list().folders[0].count, 49999)
    lib.removeFolder(folder)
    assert.deepEqual(lib.list(), { items: [], folders: [], total: 0 })
  } finally {
    db.close()
  }
})

test('重复添加原目录不消耗新素材编号，新增与恢复仍可区分', async (t) => {
  const { root, lib, dbPath, base } = await setup(t)
  const file = path.join(root, 'sky.png')
  await writeFile(file, 'old')
  const folder = await lib.addFolder(root)
  const { id } = lib.list().items[0]
  lib.update(id, { favorite: true, tags: ['天空'] })
  await lib.addFolder(root)
  await lib.refresh(folder)
  const db = new DatabaseSync(dbPath)
  try {
    assert.equal(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='assets'").get().seq, id)
  } finally {
    db.close()
  }
  const away = path.join(base, 'away.png')
  await rename(file, away)
  await lib.refresh(folder)
  assert.ok(lib.list().items[0].missing)
  await rename(away, file)
  await writeFile(path.join(root, 'extra.png'), 'new')
  await lib.refresh(folder)
  const result = lib.list()
  assert.equal(result.folders[0].count, 2)
  assert.equal(result.items.find((item) => item.favorite && !item.missing).id, id)
})

test('标注需能无损读回和继续编辑，拒绝不完整字符和规范化后超长的标签', async (t) => {
  const { root, lib } = await setup(t)
  await writeFile(path.join(root, 'sky.jpg'), 'image')
  await lib.addFolder(root)
  const { id } = lib.list().items[0]
  lib.update(id, { tags: ['原始'], favorite: true })
  for (const tag of ['\u0344'.repeat(33), '\ud83d', 'a\u2028b']) {
    assert.throws(() => lib.update(id, { favorite: false, tags: [tag] }))
    assert.deepEqual(lib.list({ favorite: true }).items[0].tags, ['原始'])
  }
})

test('千文件实盘样本分页无遗漏，刷新、离线标注和恢复后保持同一记录', async (t) => {
  const { root, base, lib } = await setup(t)
  for (let i = 0; i < 1000; i++) await writeFile(path.join(root, `${i}.webp`), 'x')
  const start = performance.now()
  const folder = await lib.addFolder(root)
  const indexed = performance.now()
  const ids = new Set()
  for (let offset = 0; offset < 1000; offset += 60) {
    const page = lib.list({ folderId: folder, offset })
    assert.equal(page.total, 1000)
    for (const item of page.items) ids.add(item.id)
  }
  assert.equal(ids.size, 1000)
  const paged = performance.now()
  const first = lib.list().items[0]
  await writeFile(path.join(root, first.relative), 'changed')
  await lib.refresh(folder)
  const updated = lib.list().items[0]
  assert.equal(updated.id, first.id)
  assert.equal(updated.size, 7)
  const refreshed = performance.now()
  const moved = path.join(base, 'disconnected')
  await rename(root, moved)
  await lib.refresh(folder)
  assert.equal(lib.list().folders[0].offline, true)
  lib.update(first.id, { favorite: true, tags: ['离线标注'] })
  assert.equal(lib.list({ favorite: true }).items[0].missing, true)
  await rename(moved, root)
  await lib.refresh(folder)
  const recovered = lib.list({ favorite: true, query: '离线标注' })
  assert.equal(recovered.total, 1)
  assert.equal(recovered.items[0].id, first.id)
  assert.equal(recovered.items[0].missing, false)
  t.diagnostic(
    `1000 files · index ${(indexed - start).toFixed(1)} ms · 17 pages ${(paged - indexed).toFixed(1)} ms · refresh ${(refreshed - paged).toFixed(1)} ms`,
  )
})

test('排序在筛选后分页前执行，同值按规范文件名和编号稳定跨页', async (t) => {
  const { root, lib, dbPath } = await setup(t)
  const folderId = await lib.addFolder(root)
  const db = new DatabaseSync(dbPath)
  try {
    const insert = db.prepare(`INSERT INTO assets
      (folderId,relative,pathKey,identity,name,nameKey,kind,size,mtime,rating,favorite)
      VALUES(?,?,?,?,?,?,'image',?,?,?,?)`)
    const data = [
      ['B.png', 20, 40, 3],
      ['a.png', 20, 40, 3],
      ['A.png', 20, 40, 3],
      ['c.png', 10, 20, 5],
      ['d.png', 50, 10, 1],
      ['e.png', 40, 30, 0],
    ]
    for (const [i, [name, size, mtime, rating]] of data.entries()) {
      const file = `${i}/${name}`
      insert.run(
        folderId,
        file,
        file,
        file,
        name,
        name.toLowerCase(),
        size,
        mtime,
        rating,
        Number(i % 2 === 0),
      )
    }
  } finally {
    db.close()
  }
  const expected = {
    name: [2, 3, 1, 4, 5, 6],
    modified: [2, 3, 1, 6, 4, 5],
    rating: [4, 2, 3, 1, 5, 6],
    size: [5, 6, 2, 3, 1, 4],
  }
  assert.deepEqual(
    lib.list().items.map((item) => item.id),
    expected.name,
  )
  for (const [sort, ids] of Object.entries(expected)) {
    const pages = ids.map((_, offset) => lib.list({ sort, offset, limit: 1 }))
    assert.ok(pages.every((page) => page.total === 6 && page.items.length === 1))
    assert.deepEqual(
      pages.map((page) => page.items[0].id),
      ids,
    )
  }
  const filter = {
    folderId,
    kind: 'image',
    query: 'PNG',
    favorite: true,
    untagged: true,
    sort: 'size',
  }
  lib.update(3, { tags: ['天空'] })
  const result = lib.list({ ...filter, offset: 1, limit: 1 })
  assert.equal(result.total, 2)
  assert.equal(result.items[0].id, 1)
  lib.update(6, { rating: 5 })
  assert.deepEqual(
    lib.list({ sort: 'rating', limit: 2 }).items.map((item) => item.id),
    [4, 6],
  )
})

test('排序字段在数据层独立拒绝未知值、类型转换与 SQL 片段', async (t) => {
  const { lib } = await setup(t)
  for (const sort of [
    undefined,
    null,
    false,
    1,
    {},
    ['name'],
    'Rating',
    '',
    'mtime',
    '__proto__',
    'constructor',
    'name DESC',
  ]) {
    assert.throws(() => lib.list({ sort }))
  }
  assert.equal(lib.list().total, 0)
})

test('排序五万条素材首尾页正确，记录各排序用时', async (t) => {
  const { root, lib, dbPath } = await setup(t)
  const folder = await lib.addFolder(root)
  const db = new DatabaseSync(dbPath)
  try {
    db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<50000)
      INSERT INTO assets(folderId,relative,pathKey,identity,name,nameKey,kind,size,mtime,rating,tags)
      SELECT ?,printf('项目/工作文件/素材/设计/渲染/预览/%05d.png',i),i,i,
        printf('%05d.png',i),printf('%05d.png',i),'image',i,50001-i,i%6,
        '["封面","项目参考","场景概念","待校色","横向构图","风景摄影","参考图"]' FROM n`).run(
      folder,
    )
    for (const [sort, first, last] of [
      ['name', 1, 50000],
      ['modified', 1, 50000],
      ['rating', 5, 49998],
      ['size', 50000, 1],
    ]) {
      const start = performance.now()
      const head = lib.list({ sort })
      const middle = performance.now()
      const tail = lib.list({ sort, offset: 49980 })
      const end = performance.now()
      assert.equal(head.total, 50000)
      assert.equal(head.items[0].id, first)
      assert.equal(tail.items.length, 20)
      assert.equal(tail.items.at(-1).id, last)
      t.diagnostic(
        `${sort} · first ${(middle - start).toFixed(1)} ms · last ${(end - middle).toFixed(1)} ms`,
      )
    }
  } finally {
    db.close()
  }
})
