import type { Repo } from './db/repo.ts';

/** Postgres when DATABASE_URL is set, otherwise a local SQLite file (node:sqlite, no native build). */
export async function openNodeRepo(env: Record<string, string | undefined>): Promise<Repo> {
  let repo: Repo;
  if (env.DATABASE_URL) {
    const { default: pg } = await import('pg');
    const { fromPgPool } = await import('./db/pg.ts');
    const { PostgresRepo } = await import('./db/postgres-repo.ts');
    repo = new PostgresRepo(fromPgPool(new pg.Pool({ connectionString: env.DATABASE_URL, max: Number(env.PG_POOL_MAX ?? 10) })));
  } else {
    const { nodeSqlite } = await import('./db/node-sqlite.ts');
    const { SqliteRepo } = await import('./db/sqlite-repo.ts');
    repo = new SqliteRepo(nodeSqlite(env.LICENSE_DB_FILE ?? './licenses.db'));
  }
  await repo.migrate();
  return repo;
}
