import { activateLicense, deactivateLicense, validateLicense } from '@lemonsqueezy/lemonsqueezy.js';
import { afterEach, describe, expect, it } from 'vitest';
import { DIALECTS, DOCS_KEY, docsLicense, setup } from './helpers.ts';

/** The official SDK (v4.0.0) hard-codes https://api.lemonsqueezy.com and sends a JSON body with
 *  Content-Type: application/vnd.api+json. We route its fetch to our app unchanged. */
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe.each(DIALECTS)('official @lemonsqueezy/lemonsqueezy.js 4.0.0 against this server [$name]', ({ make }) => {
  it('activate -> validate -> deactivate, unmodified SDK calls', async () => {
    const { repo, app } = await setup(make);
    await repo.upsertImportedLicense(docsLicense());
    const seen: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input));
      seen.push(`${init?.method} ${u.host}${u.pathname} ${new Headers(init?.headers).get('content-type')}`);
      return app.request(u.pathname + u.search, init);
    }) as typeof fetch;

    const a = await activateLicense(DOCS_KEY, 'sdk-machine');
    expect(a.error).toBeNull();
    expect(a.statusCode).toBe(200);
    expect(a.data?.activated).toBe(true);
    const id = a.data!.instance!.id;
    const v = await validateLicense(DOCS_KEY, id);
    expect([v.statusCode, v.data?.valid, v.data?.instance?.name]).toEqual([200, true, 'sdk-machine']);
    const d = await deactivateLicense(DOCS_KEY, id);
    expect([d.statusCode, d.data?.deactivated]).toEqual([200, true]);
    expect(seen[0]).toBe('POST api.lemonsqueezy.com/v1/licenses/activate application/vnd.api+json');
  });

  it('SDK sees errors the way it did on Lemon Squeezy (statusCode + data.error)', async () => {
    const { app } = await setup(make);
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input));
      return app.request(u.pathname + u.search, init);
    }) as typeof fetch;
    const r = await validateLicense('not-a-key');
    expect(r.statusCode).toBe(404);
    expect(r.data).toMatchObject({ valid: false, error: 'license_key not found.' });
  });
});

describe.each(DIALECTS)('client/license-client.ts (the SDK drop-in) [$name]', ({ make }) => {
  it('returns the same { statusCode, data, error } as the SDK for success and failure', async () => {
    const { createLicenseClient } = await import('../client/license-client.ts');
    const { repo, app } = await setup(make);
    await repo.upsertImportedLicense(docsLicense({ activation_limit: 1 }));
    const ls = createLicenseClient('https://licenses.example.com/', (input, init) => Promise.resolve(app.request(new URL(String(input)).pathname, init)));
    const a = await ls.activateLicense(DOCS_KEY, 'one');
    expect([a.statusCode, a.data?.activated, a.error]).toEqual([200, true, null]);
    const b = await ls.activateLicense(DOCS_KEY, 'two');
    expect([b.statusCode, b.data?.error, b.error?.name]).toEqual([400, 'This license key has reached the activation limit.', 'Lemon Squeezy Error']);
    expect((await ls.validateLicense(DOCS_KEY)).data?.instance).toBeNull();
    expect((await ls.deactivateLicense(DOCS_KEY, a.data!.instance!.id)).data?.deactivated).toBe(true);
  });
});
