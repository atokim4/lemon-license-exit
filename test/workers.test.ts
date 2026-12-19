import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SQLITE_SCHEMA, splitStatements } from '../src/db/schema.ts';
import { DOCS_KEY, PRICE_MAP, SECRET } from './helpers.ts';
import { sign } from './stripe-fixtures.ts';

/** The real Worker bundle on workerd + a real local D1, driven over HTTP like a shipped client would. */
let mf: Miniflare;
const url = (p: string) => `http://worker.test${p}`;
const form = (f: Record<string, string>) => ({ method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(f).toString() });

beforeAll(async () => {
  const out = await build({ entryPoints: ['src/worker.ts'], bundle: true, format: 'esm', platform: 'browser', conditions: ['worker', 'browser'], write: false, target: 'es2022' });
  mf = new Miniflare({
    workers: [{
      name: 'license-api',
      modules: true,
      script: out.outputFiles[0]!.text,
      compatibilityDate: '2026-07-01',
      d1Databases: { DB: 'licenses-test' },
      bindings: { STRIPE_WEBHOOK_SECRET: SECRET, PRICE_MAP: JSON.stringify(PRICE_MAP), RATE_LIMIT_PER_MINUTE: '1000' },
    }],
  });
  const db = await mf.getD1Database('DB');
  for (const s of splitStatements(SQLITE_SCHEMA)) await db.prepare(s).run();
  await db.prepare(`INSERT INTO licenses (id, key, store_id, order_id, order_item_id, product_id, product_name, variant_id, variant_name, customer_id, customer_name, customer_email, activation_limit, source, created_at, updated_at)
    VALUES (1, ?, 1, 2, 3, 4, 'Example Product', 5, 'Default', 6, 'John Doe', 'customer@example.com', 3, 'lemonsqueezy', '2021-01-24T14:15:07.000Z', '2021-01-24T14:15:07.000Z')`).bind(DOCS_KEY).run();
}, 60_000);
afterAll(async () => mf?.dispose());

describe('Cloudflare Workers + D1 (miniflare/workerd)', () => {
  it('20 concurrent HTTP activations on a 3-seat key -> 3 seats', async () => {
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => mf.dispatchFetch(url('/v1/licenses/activate'), form({ license_key: DOCS_KEY, instance_name: `m${i}` }))));
    const bodies = (await Promise.all(res.map((r) => r.json()))) as any[];
    expect(res.filter((r) => r.status === 200)).toHaveLength(3);
    expect(bodies.filter((b) => b.error === 'This license key has reached the activation limit.')).toHaveLength(17);
  });

  it('same Stripe event delivered 5x concurrently -> exactly one key', async () => {
    const t = Math.floor(Date.now() / 1000);
    const raw = JSON.stringify({ id: 'evt_wk_1', type: 'checkout.session.completed', created: t, data: { object: { id: 'cs_test_wk1', payment_status: 'paid', status: 'complete', payment_intent: 'pi_wk1', customer_details: { email: 'buyer@example.com', name: 'Worker Buyer' }, metadata: { price_id: 'price_pro_onetime' } } } });
    const hdr = sign(raw, t);
    const res = await Promise.all(Array.from({ length: 5 }, () => mf.dispatchFetch(url('/stripe/webhook'), { method: 'POST', headers: { 'Stripe-Signature': hdr, 'Content-Type': 'application/json' }, body: raw })));
    const actions = ((await Promise.all(res.map((r) => r.json()))) as any[]).map((b) => b.action).sort();
    expect(actions).toEqual(['already_issued', 'already_issued', 'already_issued', 'already_issued', 'issued']);
    const db = await mf.getD1Database('DB');
    const n = await db.prepare('SELECT count(*) AS n FROM licenses WHERE source_ref = ?').bind('cs_test_wk1').first<{ n: number }>();
    expect(n?.n).toBe(1);
    const page = (await (await mf.dispatchFetch(url('/checkout/license?session_id=cs_test_wk1'))).json()) as any;
    const a = await mf.dispatchFetch(url('/v1/licenses/activate'), form({ license_key: page.license_key, instance_name: 'worker' }));
    expect(a.status).toBe(200);
    expect(((await a.json()) as any).meta).toMatchObject({ store_id: 1, product_id: 4 });
  });

  it('unknown key -> 404 with the docs error string', async () => {
    const r = await mf.dispatchFetch(url('/v1/licenses/validate'), form({ license_key: 'nope' }));
    expect(r.status).toBe(404);
    expect(((await r.json()) as any).error).toBe('license_key not found.');
  });
});
