import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { fromPgPool } from '../src/db/pg.ts';
import { PostgresRepo } from '../src/db/postgres-repo.ts';
import { openNodeRepo } from '../src/node-repo.ts';
import { NOW, docsLicense, testConfig } from './helpers.ts';
import { checkoutCompleted, deliver } from './stripe-fixtures.ts';

/** A real Postgres 18 server with a 20-connection pool: concurrent transactions really overlap here,
 *  which PGlite (one connection) cannot show. */
let server: EmbeddedPostgres;
let pool: pg.Pool;
let dir: string;
const port = 25000 + Math.floor(Math.random() * 2000);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'lle-pg-'));
  server = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'local-test-only', port, persistent: false, onLog: () => undefined });
  await server.initialise();
  await server.start();
  pool = new pg.Pool({ host: 'localhost', port, user: 'postgres', password: 'local-test-only', database: 'postgres', max: 20 });
  // Test-only pool: idle clients get 57P01 when the server stops in afterAll.
  pool.on('error', () => undefined);
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await server?.stop();
  rmSync(dir, { recursive: true, force: true });
});

class UnlockedRepo extends PostgresRepo {
  protected override lockClause = '';
}

async function freshRepo<T extends PostgresRepo>(R: new (db: ReturnType<typeof fromPgPool>) => T): Promise<T> {
  await pool.query('DROP TABLE IF EXISTS instances, licenses, stripe_events, stripe_subscriptions CASCADE');
  const repo = new R(fromPgPool(pool));
  await repo.migrate();
  await repo.upsertImportedLicense(docsLicense({ activation_limit: 3 }));
  return repo;
}

const burst = (repo: PostgresRepo, n: number) =>
  Promise.all(Array.from({ length: n }, (_, i) => repo.activate(1, `m${i}`, crypto.randomUUID(), NOW.toISOString())));

describe('real Postgres 18, 20 pooled connections', () => {
  it('20 concurrent activations on a 3-seat key -> exactly 3 (5 rounds)', async () => {
    for (let round = 0; round < 5; round++) {
      const repo = await freshRepo(PostgresRepo);
      const r = await burst(repo, 20);
      expect(r.filter((x) => x.ok)).toHaveLength(3);
      expect(await repo.usage(1)).toBe(3);
    }
  }, 60_000);

  it('fail-without: same code minus FOR UPDATE oversells', async () => {
    const seats: number[] = [];
    for (let round = 0; round < 5; round++) {
      const repo = await freshRepo(UnlockedRepo);
      await burst(repo, 20);
      seats.push(await repo.usage(1));
    }
    console.log(`[measure] without FOR UPDATE, seats taken on a 3-seat key per round: ${seats.join(',')}`);
    expect(Math.max(...seats)).toBeGreaterThan(3);
  }, 60_000);

  it('same Stripe event delivered 10x concurrently -> one key', async () => {
    const repo = await freshRepo(PostgresRepo);
    const app = createApp({ repo, config: testConfig(), now: () => NOW });
    const ev = checkoutCompleted({ session: 'cs_test_pgsrv', price: 'price_pro_onetime' });
    const out = await Promise.all(Array.from({ length: 10 }, () => deliver(app, ev)));
    expect(out.filter((o) => o.body.action === 'issued')).toHaveLength(1);
    const n = await pool.query("SELECT count(*)::int AS n FROM licenses WHERE source_ref = 'cs_test_pgsrv'");
    expect(n.rows[0].n).toBe(1);
  }, 60_000);

  it('Node entry pool survives Postgres killing its idle connections (failover/restart) and keeps serving', async () => {
    const uncaught: unknown[] = [];
    const onUncaught = (e: unknown) => uncaught.push(e);
    process.on('uncaughtException', onUncaught);
    try {
      const url = `postgres://postgres:local-test-only@localhost:${port}/postgres`;
      const repo = await openNodeRepo({ DATABASE_URL: url, PG_POOL_MAX: '3' });
      await repo.upsertImportedLicense(docsLicense({ id: 2, key: 'IDLE-KILL-KEY', activation_limit: 3 }));
      await Promise.all([1, 2, 3].map(() => repo.usage(2)));
      const killed = await pool.query(
        "SELECT count(pg_terminate_backend(pid))::int AS n FROM pg_stat_activity WHERE application_name = 'lemon-license-exit' AND state = 'idle'",
      );
      expect(killed.rows[0].n).toBeGreaterThan(0);
      await new Promise((r) => setTimeout(r, 300));
      expect(await repo.usage(2)).toBe(0);
      expect(uncaught).toEqual([]);
      await (repo as PostgresRepo & { close?: () => Promise<void> }).close?.();
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  }, 60_000);
});
