import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { importFromLemonSqueezy } from '../src/importer/ls-import.ts';
import { DIALECTS, setup } from './helpers.ts';
import { checkoutCompleted, deliver } from './stripe-fixtures.ts';

const docsList = JSON.parse(readFileSync(new URL('./fixtures/ls-docs/list-license-keys.json', import.meta.url), 'utf8'));
const docsKey = docsList.data[0];

function key(id: number, over: Record<string, unknown> = {}) {
  return { ...docsKey, id: String(id), attributes: { ...docsKey.attributes, key: `key-${id}`, product_id: 4, order_item_id: 30 + id, ...over } };
}

/** A fake api.lemonsqueezy.com: JSON:API pages, `included` products/order-items, one 429. */
function fakeLemonSqueezy(opts: { keys: object[]; instances: object[]; throttleOnce?: boolean }) {
  const calls: string[] = [];
  let throttled = !opts.throttleOnce;
  const page = <T>(items: T[], url: URL) => {
    const n = Number(url.searchParams.get('page[number]'));
    const size = Number(url.searchParams.get('page[size]'));
    const data = items.slice((n - 1) * size, n * size);
    return { data, meta: { page: { currentPage: n, lastPage: Math.max(1, Math.ceil(items.length / size)), perPage: size, total: items.length } } };
  };
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    calls.push(decodeURIComponent(`${url.pathname}?${url.searchParams}`));
    if ((init?.headers as Record<string, string>).Authorization !== 'Bearer ls_test_key') return new Response('{}', { status: 401 });
    if (!throttled) {
      throttled = true;
      return new Response('{"errors":[{"status":"429"}]}', { status: 429, headers: { 'Retry-After': '7' } });
    }
    if (url.pathname === '/v1/license-keys') {
      return Response.json({
        ...page(opts.keys, url),
        included: [
          { type: 'products', id: '4', attributes: { name: 'Example Product' } },
          ...(opts.keys as { attributes: { order_item_id: number } }[]).map((k) => ({ type: 'order-items', id: String(k.attributes.order_item_id), attributes: { variant_id: 5, variant_name: 'Default', product_name: 'Example Product' } })),
        ],
      });
    }
    if (url.pathname === '/v1/license-key-instances') return Response.json(page(opts.instances, url));
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const inst = (licenseId: number, identifier: string, name = 'old-mac') => ({
  type: 'license-key-instances', id: identifier, attributes: { license_key_id: licenseId, identifier, name, created_at: '2025-05-24T14:15:07.000000Z' },
});

describe.each(DIALECTS)('Lemon Squeezy importer [$name]', ({ make }) => {
  const keys = Array.from({ length: 150 }, (_, i) => key(i + 1, i === 0 ? { activation_limit: 2 } : {}));
  keys.push(key(151, { status: 'expired', expires_at: null, updated_at: '2026-06-01T00:00:00.000000Z' }));
  keys.push(key(152, { disabled: 1, status: 'disabled' }));
  const instances = [
    inst(1, 'f70a79fa-6054-433e-9c1b-6075344292e4', 'laptop'),
    inst(1, '0a3f1c55-7d0e-4b8f-9d61-2b0f9b7f1a10', 'desktop'),
    inst(99999, 'aaaaaaaa-0000-4000-8000-000000000000', 'other store'),
  ];

  it('imports 2 pages, honours Retry-After, skips other stores, then re-runs as a no-op', async () => {
    const { repo } = await setup(make);
    const ls = fakeLemonSqueezy({ keys, instances, throttleOnce: true });
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    const r1 = await importFromLemonSqueezy(repo, { apiKey: 'ls_test_key', storeId: 1, fetch: ls.fetchImpl, sleep, minIntervalMs: 0 });
    expect(r1.licenses).toEqual({ inserted: 152, updated: 0, unchanged: 0 });
    expect(r1.instances).toEqual({ inserted: 2, unchanged: 0, skipped_other_store: 1 });
    expect(r1.retries).toBe(1);
    expect(waits).toContain(7000);
    expect(ls.calls[1]).toContain('filter[store_id]=1');
    expect(ls.calls.filter((c) => c.startsWith('/v1/license-keys'))).toHaveLength(3); // 1 throttled + 2 pages

    const r2 = await importFromLemonSqueezy(repo, { apiKey: 'ls_test_key', storeId: 1, fetch: ls.fetchImpl, sleep, minIntervalMs: 0 });
    expect(r2.licenses).toEqual({ inserted: 0, updated: 0, unchanged: 152 });
    expect(r2.instances).toEqual({ inserted: 0, unchanged: 2, skipped_other_store: 1 });
  });

  it('already-activated installs keep validating with their LS instance_id after the URL swap', async () => {
    const { repo, post } = await setup(make);
    const ls = fakeLemonSqueezy({ keys, instances });
    await importFromLemonSqueezy(repo, { apiKey: 'ls_test_key', fetch: ls.fetchImpl, minIntervalMs: 0 });
    const v = await post('/v1/licenses/validate', { license_key: 'key-1', instance_id: 'f70a79fa-6054-433e-9c1b-6075344292e4' });
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ valid: true, instance: { name: 'laptop' }, license_key: { id: 1, activation_usage: 2, status: 'active' }, meta: { store_id: 1, product_id: 4, variant_id: 5, product_name: 'Example Product' } });
    // 2 of 2 seats were used on Lemon Squeezy, so a third machine is refused here too
    const a = await post('/v1/licenses/activate', { license_key: 'key-1', instance_name: 'third' });
    expect([a.status, a.body.error]).toEqual([400, 'This license key has reached the activation limit.']);
    expect((await post('/v1/licenses/validate', { license_key: 'key-151' })).body.license_key.status).toBe('expired');
    expect((await post('/v1/licenses/validate', { license_key: 'key-152' })).body.error).toBe('This license key is disabled.');
  });

  it('re-import during the overlap window never touches Stripe-issued keys', async () => {
    const { repo, app } = await setup(make);
    await deliver(app, checkoutCompleted({ session: 'cs_test_overlap', price: 'price_pro_onetime' }));
    const stripeKey = (await repo.findBySourceRef('cs_test_overlap'))!;
    const ls = fakeLemonSqueezy({ keys: [key(153)], instances: [] });
    await importFromLemonSqueezy(repo, { apiKey: 'ls_test_key', fetch: ls.fetchImpl, minIntervalMs: 0 });
    expect((await repo.findBySourceRef('cs_test_overlap'))!.key).toBe(stripeKey.key);
    const bad = fakeLemonSqueezy({ keys: [key(stripeKey.id)], instances: [] });
    await expect(importFromLemonSqueezy(repo, { apiKey: 'ls_test_key', fetch: bad.fetchImpl, minIntervalMs: 0 })).rejects.toThrow(/outside 1\.\.|collides/);
  });

  it('a 401 stops the import with a clear error instead of retrying', async () => {
    const { repo } = await setup(make);
    const ls = fakeLemonSqueezy({ keys, instances });
    await expect(importFromLemonSqueezy(repo, { apiKey: 'wrong', fetch: ls.fetchImpl, minIntervalMs: 0 })).rejects.toThrow(/Lemon Squeezy API 401/);
  });
});
