import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { D1Like, D1Result, D1Stmt } from './d1.ts';

/** D1-shaped wrapper around node:sqlite (Node >= 22.5). Every call is async like D1, so tests that
 *  interleave awaits behave like concurrent Worker requests hitting one D1 database. */
export function nodeSqlite(path = ':memory:'): D1Like & { close(): void } {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  const norm = (v: unknown): SQLInputValue => (typeof v === 'boolean' ? (v ? 1 : 0) : (v as SQLInputValue));
  type Stmt = D1Stmt & { runSync(): D1Result<unknown> };
  const runSync = (sql: string, args: unknown[]): D1Result<unknown> => {
    const r = db.prepare(sql).run(...args.map(norm));
    return { results: [], meta: { changes: Number(r.changes) } };
  };
  const make = (sql: string, args: unknown[] = []): Stmt => ({
    runSync: () => runSync(sql, args),
    bind: (...values) => make(sql, values),
    first: async <T>() => (db.prepare(sql).get(...args.map(norm)) as T | undefined) ?? null,
    all: async <T>() => ({ results: db.prepare(sql).all(...args.map(norm)) as T[], meta: { changes: 0 } }),
    run: async () => runSync(sql, args),
  });
  return {
    prepare: (sql) => make(sql),
    // Synchronous inside BEGIN..COMMIT so no other caller's statement can slip into the transaction.
    batch: async (stmts) => {
      db.exec('BEGIN');
      try {
        const out: D1Result<unknown>[] = [];
        for (const s of stmts) out.push((s as Stmt).runSync());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    close: () => db.close(),
  };
}
