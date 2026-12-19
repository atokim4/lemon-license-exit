import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../src/app.ts';
import { nodeSqlite } from '../src/db/node-sqlite.ts';
import { fromPglite } from '../src/db/pg.ts';
import { PostgresRepo } from '../src/db/postgres-repo.ts';
import type { Repo } from '../src/db/repo.ts';
import { POSTGRES_SCHEMA, SQLITE_SCHEMA, splitStatements } from '../src/db/schema.ts';
import { SqliteRepo } from '../src/db/sqlite-repo.ts';
import { DIALECTS, DOCS_KEY, NOW, docsLicense, setup, testConfig } from './helpers.ts';
import { checkoutCompleted, deliver } from './stripe-fixtures.ts';

async function makeWithoutUnique(dialect: string) {
  const strip = (sql: string) => sql.replace('source_ref TEXT UNIQUE', 'source_ref TEXT');
  if (dialect === 'sqlite') {
    const db = nodeSqlite(':memory:');
    for (const s of splitStatements(strip(SQLITE_SCHEMA))) await db.prepare(s).run();
    const repo = new SqliteRepo(db);
    const count = async (ref: string) => Number((await db.prepare('SELECT count(*) AS n FROM licenses WHERE source_ref = ?').bind(ref).first<{ n: number }>())?.n);
    return { repo, app: createApp({ repo, config: testConfig(), now: () => NOW }), count };
  }
  const pg = new PGlite();
  await pg.exec(strip(POSTGRES_SCHEMA));
  const repo = new PostgresRepo(fromPglite(pg));
  const count = async (ref: string) => Number((await pg.query<{ n: number }>('SELECT count(*)::int AS n FROM licenses WHERE source_ref = $1', [ref])).rows[0]?.n);
  return { repo, app: createApp({ repo, config: testConfig(), now: () => NOW }), count };
}

/** The guard each test proves is load-bearing: the same scenario through a naive
 *  check-then-write path must FAIL, or the test isn't testing anything. */
async function naiveActivate(repo: Repo, licenseId: number, name: string) {
  const usage = await repo.usage(licenseId); // check...
  await new Promise((r) => setTimeout(r, 0)); // ...a real request yields here (network, other awaits)
  if (usage >= 3) return false;
  const r = await repo.activate(licenseId, name, crypto.randomUUID(), NOW.toISOString()); // ...then write (limit 0 = unguarded)
  return r.ok;
}

describe.each(DIALECTS)('races [$name]', ({ name, make }) => {
  it('20 concurrent activations on a 3-seat key -> exactly 3 seats', async () => {
    const { repo, post } = await setup(make, { rateLimitPerMinute: 1000 });
    await repo.upsertImportedLicense(docsLicense({ activation_limit: 3 }));
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => post('/v1/licenses/activate', { license_key: DOCS_KEY, instance_name: `m${i}` })));
    expect(res.filter((r) => r.status === 200)).toHaveLength(3);
    expect(res.filter((r) => r.body.error === 'This license key has reached the activation limit.')).toHaveLength(17);
    expect(await repo.usage(1)).toBe(3);
  });

  it('fail-without: naive check-then-insert oversells the same 3-seat key', async () => {
    const repo = await make();
    await repo.upsertImportedLicense(docsLicense({ activation_limit: 0 }));
    const ok = await Promise.all(Array.from({ length: 20 }, (_, i) => naiveActivate(repo, 1, `m${i}`)));
    expect(ok.filter(Boolean).length).toBeGreaterThan(3);
  });

  it('same checkout.session.completed delivered twice at once -> one key', async () => {
    const { repo, app } = await setup(make);
    const ev = checkoutCompleted({ session: 'cs_test_race1', price: 'price_pro_onetime' });
    const [a, b] = await Promise.all([deliver(app, ev), deliver(app, ev)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.action, b.body.action].sort()).toEqual(['already_issued', 'issued']);
    const lic = await repo.findBySourceRef('cs_test_race1');
    expect(lic?.source).toBe('stripe');
  });

  it('webhook and success page racing for the same session -> one key, same key to both', async () => {
    const session = checkoutCompleted({ session: 'cs_test_race2', price: 'price_pro_onetime' }).data.object;
    const fakeStripe = (async (url: string) => {
      if (String(url).endsWith('/v1/checkout/sessions/cs_test_race2')) return Response.json(session);
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const { app } = await setup(make, { stripeSecretKey: 'sk_test_x', fetch: fakeStripe });
    const [hook, page] = await Promise.all([
      deliver(app, checkoutCompleted({ session: 'cs_test_race2', price: 'price_pro_onetime' })),
      Promise.resolve(app.request('/checkout/license?session_id=cs_test_race2')).then((r: Response) => r.json() as Promise<any>),
    ]);
    expect(hook.status).toBe(200);
    const again = (await (await app.request('/checkout/license?session_id=cs_test_race2')).json()) as any;
    expect(page.license_key).toBe(again.license_key);
  });

  it('fail-without: same code, schema without UNIQUE(source_ref) -> the double delivery mints 2 keys', async () => {
    const { repo, app, count } = await makeWithoutUnique(name);
    void repo;
    const ev = checkoutCompleted({ session: 'cs_test_naive', price: 'price_pro_onetime' });
    await Promise.all([deliver(app, ev), deliver(app, ev)]);
    expect(await count('cs_test_naive')).toBe(2);
  });
});
