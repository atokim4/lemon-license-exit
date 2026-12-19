import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DIALECTS, DOCS_KEY, NOW, docsLicense, setup, shapeOf } from './helpers.ts';

const fixture = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/ls-docs/${n}`, import.meta.url), 'utf8'));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe.each(DIALECTS)('License API contract vs Lemon Squeezy docs [$name]', ({ make }) => {
  it('activate: 200 and the exact response shape of the docs example', async () => {
    const { repo, post } = await setup(make);
    await repo.upsertImportedLicense(docsLicense());
    const r = await post('/v1/licenses/activate', { license_key: DOCS_KEY, instance_name: 'Test' });
    expect(r.status).toBe(200);
    expect(shapeOf(r.body)).toEqual(shapeOf(fixture('activate.success.json')));
    expect(r.body).toMatchObject({
      activated: true, error: null,
      license_key: { id: 1, status: 'active', key: DOCS_KEY, activation_limit: 5, activation_usage: 1, created_at: '2021-01-24T14:15:07.000000Z', expires_at: null },
      instance: { name: 'Test', created_at: '2026-12-20T00:00:00.000000Z' },
      meta: fixture('activate.success.json').meta,
    });
    expect(r.body.instance.id).toMatch(UUID);
  });

  it('activate over the limit: 400, docs error string, docs error shape (no instance)', async () => {
    const { repo, post } = await setup(make);
    await repo.upsertImportedLicense(docsLicense({ activation_limit: 1, product_name: 'Lemonade' }));
    expect((await post('/v1/licenses/activate', { license_key: DOCS_KEY, instance_name: 'a' })).status).toBe(200);
    const r = await post('/v1/licenses/activate', { license_key: DOCS_KEY, instance_name: 'b' });
    expect(r.status).toBe(400);
    expect(shapeOf(r.body)).toEqual(shapeOf(fixture('activate.error-limit.json')));
    expect(r.body.error).toBe(fixture('activate.error-limit.json').error);
    expect(r.body.license_key.activation_usage).toBe(1);
  });

  it('validate with instance_id: docs shape; without: instance null', async () => {
    const { repo, post } = await setup(make);
    await repo.upsertImportedLicense(docsLicense({ expires_at: '2027-01-24T14:15:07.000Z' }));
    const a = await post('/v1/licenses/activate', { license_key: DOCS_KEY, instance_name: 'Test' });
    const v = await post('/v1/licenses/validate', { license_key: DOCS_KEY, instance_id: a.body.instance.id });
    expect(v.status).toBe(200);
    expect(shapeOf(v.body)).toEqual(shapeOf(fixture('validate.success.json')));
    expect(v.body).toMatchObject({ valid: true, error: null, instance: { id: a.body.instance.id, name: 'Test' } });
    const v2 = await post('/v1/licenses/validate', { license_key: DOCS_KEY });
    expect(v2.body.valid).toBe(true);
    expect(v2.body.instance).toBeNull();
  });

  it('deactivate: docs shape, usage drops, status back to inactive', async () => {
    const { repo, post } = await setup(make);
    await repo.upsertImportedLicense(docsLicense());
    const a = await post('/v1/licenses/activate', { license_key: DOCS_KEY, instance_name: 'Test' });
    const d = await post('/v1/licenses/deactivate', { license_key: DOCS_KEY, instance_id: a.body.instance.id });
    expect(d.status).toBe(200);
    expect(shapeOf(d.body)).toEqual(shapeOf(fixture('deactivate.success.json')));
    expect(d.body.license_key).toMatchObject({ status: 'inactive', activation_usage: 0 });
    const again = await post('/v1/licenses/deactivate', { license_key: DOCS_KEY, instance_id: a.body.instance.id });
    expect(again.status).toBe(404);
    expect(again.body.error).toBe('instance_id not found.');
  });

  it('every documented error string and status code', async () => {
    const { repo, post } = await setup(make);
    await repo.upsertImportedLicense(docsLicense());
    await repo.upsertImportedLicense(docsLicense({ id: 2, key: 'disabled-key', disabled: true }));
    await repo.upsertImportedLicense(docsLicense({ id: 3, key: 'expired-key', expires_at: '2026-12-19T23:59:59.000Z' }));
    await repo.upsertImportedLicense(docsLicense({ id: 4, key: 'pastdue-key', sub_status: 'past_due' }));

    for (const ep of ['activate', 'validate', 'deactivate']) {
      const r = await post(`/v1/licenses/${ep}`, { license_key: 'nope', instance_name: 'x', instance_id: 'x' });
      expect([ep, r.status, r.body.error]).toEqual([ep, 404, 'license_key not found.']);
    }
    const wrongInst = await post('/v1/licenses/validate', { license_key: DOCS_KEY, instance_id: '00000000-0000-4000-8000-000000000000' });
    expect([wrongInst.status, wrongInst.body.error]).toEqual([404, 'instance_id not found.']);

    for (const ep of ['activate', 'validate']) {
      const d = await post(`/v1/licenses/${ep}`, { license_key: 'disabled-key', instance_name: 'x' });
      expect([d.status, d.body.error, d.body.license_key.status]).toEqual([400, 'This license key is disabled.', 'disabled']);
      const e = await post(`/v1/licenses/${ep}`, { license_key: 'expired-key', instance_name: 'x' });
      expect([e.status, e.body.error, e.body.license_key.status]).toEqual([400, 'This license key is expired.', 'expired']);
    }
    // docs: "subscription is not active" is only returned by activate
    const pa = await post('/v1/licenses/activate', { license_key: 'pastdue-key', instance_name: 'x' });
    expect([pa.status, pa.body.error]).toEqual([400, "This license key's subscription is not active."]);
    const pv = await post('/v1/licenses/validate', { license_key: 'pastdue-key' });
    expect([pv.status, pv.body.valid]).toEqual([200, true]);
  });

  it('422 for missing required fields, per endpoint', async () => {
    const { post } = await setup(make);
    const cases: [string, Record<string, string>, string][] = [
      ['activate', { instance_name: 'x' }, 'The license key field is required.'],
      ['activate', { license_key: 'k' }, 'The instance name field is required.'],
      ['validate', {}, 'The license key field is required.'],
      ['deactivate', { license_key: 'k' }, 'The instance id field is required.'],
    ];
    for (const [ep, f, msg] of cases) {
      const r = await post(`/v1/licenses/${ep}`, f);
      expect([r.status, r.body.error]).toEqual([422, msg]);
    }
  });

  it('accepts form, JSON and query-string bodies (shipped clients use all three)', async () => {
    const { repo, post } = await setup(make);
    await repo.upsertImportedLicense(docsLicense({ activation_limit: 0 }));
    for (const mode of ['form', 'json', 'query'] as const) {
      const r = await post('/v1/licenses/activate', { license_key: DOCS_KEY, instance_name: mode }, mode);
      expect([mode, r.status, r.body.activated]).toEqual([mode, 200, true]);
    }
  });

  it('activation_limit 0 and null mean unlimited', async () => {
    for (const limit of [0, null]) {
      const { repo, post } = await setup(make);
      await repo.upsertImportedLicense(docsLicense({ activation_limit: limit }));
      for (let i = 0; i < 12; i++) expect((await post('/v1/licenses/activate', { license_key: DOCS_KEY, instance_name: `m${i}` })).status).toBe(200);
    }
  });

  it('rate limit: request 61 in a minute gets 429 with Retry-After', async () => {
    const { post } = await setup(make);
    for (let i = 0; i < 60; i++) expect((await post('/v1/licenses/validate', { license_key: 'x' })).status).toBe(404);
    const r = await post('/v1/licenses/validate', { license_key: 'x' });
    expect(r.status).toBe(429);
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});

it('fixture clock sanity', () => expect(NOW.toISOString()).toBe('2026-12-20T00:00:00.000Z'));
