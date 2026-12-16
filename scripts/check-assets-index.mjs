import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

const rss = () => +(process.memoryUsage.rss() / 2 ** 20).toFixed(2)
const elapsed = (start) => +(performance.now() - start).toFixed(2)
const beforeMiB = rss()
const start = performance.now()
const db = new DatabaseSync(':memory:')
try {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE roots(id INTEGER PRIMARY KEY, online INTEGER NOT NULL CHECK(online IN (0,1))) STRICT;
    INSERT INTO roots VALUES (1,1),(2,1);
    CREATE TABLE assets(
      id INTEGER PRIMARY KEY, root INTEGER NOT NULL REFERENCES roots,
      name TEXT NOT NULL, rating INTEGER CHECK(rating BETWEEN 1 AND 5),
      favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1)), UNIQUE(root,name)
    ) STRICT;
    CREATE INDEX paging ON assets(name,id);
    CREATE TABLE tags(id INTEGER PRIMARY KEY, label TEXT UNIQUE NOT NULL) STRICT;
    CREATE TABLE asset_tags(asset INTEGER REFERENCES assets, tag INTEGER REFERENCES tags,
      PRIMARY KEY(asset,tag)) STRICT;
    BEGIN;
  `)
  const insert = db.prepare('INSERT INTO assets(id,root,name) VALUES (?,?,?)')
  for (let i = 1; i <= 5000; i++) {
    const name = String(i).padStart(4, '0') + '.png'
    insert.run(i * 2 - 1, 1, name)
    insert.run(i * 2, 2, name)
  }
  db.exec(`
    UPDATE assets SET rating=5, favorite=1 WHERE id=1;
    INSERT INTO tags VALUES (1,'项目');
    INSERT INTO asset_tags VALUES (1,1);
    COMMIT;
  `)
  const setupMs = elapsed(start)
  const read = db.prepare(`
    SELECT root,name,online,rating,favorite,label FROM assets a JOIN roots r ON r.id=a.root
    LEFT JOIN asset_tags x ON x.asset=a.id LEFT JOIN tags t ON t.id=x.tag WHERE a.id=?
  `)
  const row = (id) => ({ ...read.get(id) })
  const original = { root: 1, name: '0001.png', online: 1, rating: 5, favorite: 1, label: '项目' }
  assert.deepEqual(row(1), original)
  assert.deepEqual(row(2), { ...original, root: 2, rating: null, favorite: 0, label: null })
  assert.throws(() => db.exec('UPDATE assets SET rating=6 WHERE id=1'), /CHECK constraint/)

  // Odd page size deliberately splits pairs of equal filenames.
  const page = db.prepare(
    'SELECT id,name FROM assets WHERE (name,id)>(?,?) ORDER BY name,id LIMIT 99',
  )
  const pagingStart = performance.now()
  let cursor = { name: '', id: 0 }
  let pages = 0
  for (;;) {
    const rows = page.all(cursor.name, cursor.id)
    if (!rows.length) break
    assert.equal(rows.length, Math.min(99, 10000 - cursor.id))
    for (const item of rows) {
      assert.equal(item.id, cursor.id + 1, '分页遗漏或重复')
      cursor = item
    }
    pages++
  }
  assert.equal(cursor.id, 10000)
  assert.equal(pages, 102)
  const pagingMs = elapsed(pagingStart)

  db.exec('UPDATE roots SET online=0 WHERE id=1')
  const offline = { ...original, online: 0 }
  assert.deepEqual(row(1), offline)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM assets WHERE root=1').get().n, 5000)
  assert.equal(row(2).online, 1)
  const reconnect = db.prepare(`
    UPDATE assets SET root=$root,name=$name WHERE id=$id
      AND EXISTS (SELECT 1 FROM roots WHERE id=$root AND online=1)
  `)
  assert.equal(reconnect.run({ root: 1, name: 'new.png', id: 1 }).changes, 0)
  assert.throws(() => reconnect.run({ root: 2, name: '0001.png', id: 1 }), /UNIQUE constraint/)
  assert.deepEqual(row(1), offline)
  assert.equal(reconnect.run({ root: 2, name: 'new.png', id: 1 }).changes, 1)
  assert.deepEqual(row(1), { ...original, root: 2, name: 'new.png' })
  console.log({ node: process.version, pages, setupMs, pagingMs, beforeMiB, openMiB: rss() })
} finally {
  db.close()
}
console.log({ closedMiB: rss(), maxRssMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(2) })
