import { DatabaseSync } from 'node:sqlite'
import { openLibrary } from '../src/library.ts'

export function fixture(queryPlans) {
  const db = new DatabaseSync(':memory:')
  const store = {
    execSync: (sql) => db.exec(sql),
    runSync: (sql, ...args) => db.prepare(sql).run(...args),
    getAllSync: (sql, ...args) => {
      if (queryPlans) {
        const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args)
        queryPlans.push(plan.map((row) => row.detail))
      }
      return db.prepare(sql).all(...args)
    },
    getFirstSync: (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    withTransactionSync: (fn) => {
      db.exec('BEGIN')
      try {
        fn()
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
  }
  const open = () => openLibrary(store)
  return { db, store, open, library: open() }
}
