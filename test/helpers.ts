import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../src/app.ts';
import { configFromEnv, type Config } from '../src/config.ts';
import { nodeSqlite } from '../src/db/node-sqlite.ts';
import { fromPglite } from '../src/db/pg.ts';
import { PostgresRepo } from '../src/db/postgres-repo.ts';
import type { Repo } from '../src/db/repo.ts';
import { SqliteRepo } from '../src/db/sqlite-repo.ts';
import type { LicenseRow } from '../src/ls/types.ts';

export const DIALECTS = [
  {
    name: 'sqlite',
    make: async (): Promise<Repo> => {
      const r = new SqliteRepo(nodeSqlite(':memory:'));
      await r.migrate();
      return r;
    },
  },
  {
    name: 'postgres(pglite)',
    make: async (): Promise<Repo> => {
      const r = new PostgresRepo(fromPglite(new PGlite()));
      await r.migrate();
      return r;
    },
  },
] as const;

export const SECRET = 'whsec_test_secret_for_fixtures_only';

export const PRICE_MAP = {
  price_pro_onetime: { store_id: 1, product_id: 4, product_name: 'Example Product', variant_id: 5, variant_name: 'Default', activation_limit: 3, license_length_days: null },
  price_pro_yearly: { store_id: 1, product_id: 4, product_name: 'Example Product', variant_id: 7, variant_name: 'Yearly', activation_limit: 2, license_length_days: null },
  price_trial_30d: { store_id: 1, product_id: 4, product_name: 'Example Product', variant_id: 8, variant_name: '30 days', activation_limit: 1, license_length_days: 30 },
};

export function testConfig(over: Partial<Config> = {}): Config {
  return { ...configFromEnv({ STRIPE_WEBHOOK_SECRET: SECRET, PRICE_MAP: JSON.stringify(PRICE_MAP) }), ...over };
}

/** The license used in the Lemon Squeezy docs examples (key, ids, names). */
export const DOCS_KEY = '38b1460a-5104-4067-a91d-77b872934d51';
export function docsLicense(over: Partial<LicenseRow> = {}): LicenseRow {
  return {
    id: 1, key: DOCS_KEY, store_id: 1, order_id: 2, order_item_id: 3, product_id: 4, product_name: 'Example Product',
    variant_id: 5, variant_name: 'Default', customer_id: 6, customer_name: 'John Doe', customer_email: 'customer@example.com',
    activation_limit: 5, disabled: false, expires_at: null, sub_status: null, source: 'lemonsqueezy',
    created_at: '2021-01-24T14:15:07.000Z', ...over,
  };
}

export const NOW = new Date('2026-12-20T00:00:00.000Z');

export async function setup(make: () => Promise<Repo>, over: Partial<Config> = {}, now = () => NOW) {
  const repo = await make();
  const app = createApp({ repo, config: testConfig(over), now, clientKey: () => 'test' });
  const post = async (path: string, fields: Record<string, string>, mode: 'form' | 'json' | 'query' = 'form') => {
    const qs = new URLSearchParams(fields).toString();
    const init: RequestInit =
      mode === 'form'
        ? { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: qs }
        : mode === 'json'
          ? { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(fields) }
          : { method: 'POST', headers: { Accept: 'application/json' } };
    const res = await app.request(mode === 'query' ? `${path}?${qs}` : path, init);
    return { status: res.status, body: (await res.json()) as any, headers: res.headers };
  };
  return { repo, app, post };
}

/** Recursively replace values by their JSON type so two responses can be compared by shape. */
export function shapeOf(v: unknown): unknown {
  if (v === null) return 'null';
  if (Array.isArray(v)) return v.map(shapeOf);
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v as object).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, shapeOf(x)]));
  return typeof v;
}
