import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { AlbumLibrary } from '../components/music/albums.mjs'

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE local_tracks (
    id TEXT, file TEXT, title TEXT, artist TEXT, albumArtist TEXT, album TEXT,
    trackNumber INTEGER, discNumber INTEGER, listed INTEGER, available INTEGER, awaitingLocation INTEGER
  );
  INSERT INTO local_tracks VALUES
    ('1','a','One','Artist','Artist','Album',1,1,1,1,0),
    ('2','b','Two','Artist','Artist','Album',2,1,1,1,0);`)
  return new AlbumLibrary(db)
}

test('停止时仍在读取单曲封面，完成后不能重新建立专辑分组', async (t) => {
  const albums = fixture(t)
  albums.picture = async () => null
  const job = albums.trackCover('1')
  albums.releaseCaches()
  assert.equal(await job, null)
  assert.equal(albums.groups.size, 0)
  assert.equal((await albums.list()).length, 1)
  assert.equal(albums.groups.size, 1)
})

test('停止时结束回退搜索，不再读取同专辑的下一首封面', async (t) => {
  const albums = fixture(t)
  const [album] = await albums.list()
  const calls = []
  albums.picture = async (row) => {
    calls.push(row.id)
    return null
  }
  const job = albums.cover(album.id)
  albums.releaseCaches()
  assert.equal(await job, null)
  assert.deepEqual(calls, ['1'])
})
