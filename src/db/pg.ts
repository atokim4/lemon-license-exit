/** Minimal Postgres client surface. Adapters below wrap node-postgres (pg.Pool) and PGlite. */
export interface PgQuery {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>;
}
export interface PgLike extends PgQuery {
  transaction<T>(fn: (tx: PgQuery) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
}

interface PgliteLike {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows?: number }>;
  exec(sql: string): Promise<unknown>;
  transaction<T>(fn: (tx: { query<R>(sql: string, params?: unknown[]): Promise<{ rows: R[]; affectedRows?: number }> }) => Promise<T>): Promise<T>;
}

export function fromPglite(db: PgliteLike): PgLike {
  const wrap = (q: PgliteLike['query']) => async <T>(sql: string, params?: unknown[]) => {
    const r = await q<T>(sql, params);
    return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
  };
  return {
    query: wrap(db.query.bind(db)),
    exec: async (sql) => void (await db.exec(sql)),
    transaction: (fn) => db.transaction((tx) => fn({ query: wrap(tx.query.bind(tx) as PgliteLike['query']) })),
  };
}

interface PgPoolLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
  connect(): Promise<{ query: PgPoolLike['query']; release(err?: unknown): void }>;
}

export function fromPgPool(pool: PgPoolLike): PgLike {
  const q = (run: PgPoolLike['query']) => async <T>(sql: string, params?: unknown[]) => {
    const r = await run(sql, params);
    return { rows: r.rows as T[], rowCount: r.rowCount ?? 0 };
  };
  return {
    query: q(pool.query.bind(pool)),
    exec: async (sql) => void (await pool.query(sql)),
    transaction: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn({ query: q(client.query.bind(client)) });
        await client.query('COMMIT');
        client.release();
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release(e);
        throw e;
      }
    },
  };
}
