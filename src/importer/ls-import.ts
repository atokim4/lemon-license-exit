import type { Repo } from '../db/repo.ts';
import type { LicenseRow } from '../ls/types.ts';

/** Copies license keys and their activations (instances) out of the Lemon Squeezy API, keeping LS's
 *  integer ids and instance UUIDs so already-activated installs keep validating after the URL swap.
 *  Safe to re-run any number of times (upserts); run it again right before cutover. */
export interface ImportOptions {
  apiKey: string;
  storeId?: number;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** LS main API allows 300 requests/minute; we stay under it by spacing requests */
  minIntervalMs?: number;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (msg: string) => void;
}

export interface ImportReport {
  requests: number;
  retries: number;
  licenses: { inserted: number; updated: number; unchanged: number };
  instances: { inserted: number; unchanged: number; skipped_other_store: number };
}

interface JsonApiDoc {
  data: { id: string; type: string; attributes: Record<string, any>; relationships?: Record<string, any> }[];
  included?: { id: string; type: string; attributes: Record<string, any> }[];
  meta?: { page?: { currentPage: number; lastPage: number } };
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function importFromLemonSqueezy(repo: Repo, o: ImportOptions): Promise<ImportReport> {
  const f = o.fetch ?? fetch;
  const base = (o.baseUrl ?? 'https://api.lemonsqueezy.com').replace(/\/$/, '');
  const sleep = o.sleep ?? defaultSleep;
  const minInterval = o.minIntervalMs ?? 210;
  const maxRetries = o.maxRetries ?? 6;
  const report: ImportReport = {
    requests: 0,
    retries: 0,
    licenses: { inserted: 0, updated: 0, unchanged: 0 },
    instances: { inserted: 0, unchanged: 0, skipped_other_store: 0 },
  };
  let last = 0;

  async function get(path: string): Promise<JsonApiDoc> {
    for (let attempt = 0; ; attempt++) {
      const wait = last + minInterval - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      report.requests++;
      const res = await f(`${base}${path}`, {
        headers: { Accept: 'application/vnd.api+json', 'Content-Type': 'application/vnd.api+json', Authorization: `Bearer ${o.apiKey}` },
      });
      if (res.ok) return (await res.json()) as JsonApiDoc;
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= maxRetries) {
        throw new Error(`Lemon Squeezy API ${res.status} on ${path}: ${(await res.text()).slice(0, 200)}`);
      }
      report.retries++;
      const ra = Number(res.headers.get('retry-after'));
      const delay = Number.isFinite(ra) && ra > 0 ? ra * 1000 : Math.min(30_000, 1000 * 2 ** attempt);
      o.onProgress?.(`HTTP ${res.status}, waiting ${delay} ms`);
      await sleep(delay);
    }
  }

  async function* pages(path: string) {
    for (let page = 1; ; page++) {
      const sep = path.includes('?') ? '&' : '?';
      const doc = await get(`${path}${sep}page[number]=${page}&page[size]=100`);
      yield doc;
      const last = doc.meta?.page?.lastPage ?? page;
      if (page >= last || doc.data.length === 0) return;
    }
  }

  const storeFilter = o.storeId ? `filter[store_id]=${o.storeId}&` : '';
  const ids = new Set<number>();
  for await (const doc of pages(`/v1/license-keys?${storeFilter}include=product,order-item`)) {
    const inc = new Map((doc.included ?? []).map((x) => [`${x.type}:${x.id}`, x.attributes]));
    for (const d of doc.data) {
      const row = toLicenseRow(d, inc);
      ids.add(row.id);
      report.licenses[await repo.upsertImportedLicense(row)]++;
    }
    o.onProgress?.(`license keys: ${ids.size}`);
  }

  for await (const doc of pages('/v1/license-key-instances?')) {
    for (const d of doc.data) {
      const a = d.attributes;
      const licenseId = Number(a.license_key_id);
      if (!ids.has(licenseId)) {
        report.instances.skipped_other_store++;
        continue;
      }
      report.instances[await repo.upsertImportedInstance({
        identifier: String(a.identifier),
        license_id: licenseId,
        name: String(a.name ?? ''),
        created_at: String(a.created_at),
      })]++;
    }
  }
  return report;
}

export function toLicenseRow(d: JsonApiDoc['data'][number], inc: Map<string, Record<string, any>>): LicenseRow {
  const a = d.attributes;
  const product = inc.get(`products:${a.product_id}`);
  const orderItem = inc.get(`order-items:${a.order_item_id}`);
  let expires: string | null = a.expires_at ?? null;
  // An LS key can be "expired" because its subscription ended while expires_at stays null; keep it expired.
  if (a.status === 'expired' && !expires) expires = a.updated_at ?? new Date().toISOString();
  return {
    id: Number(d.id),
    key: String(a.key),
    store_id: Number(a.store_id),
    order_id: a.order_id ?? null,
    order_item_id: a.order_item_id ?? null,
    product_id: Number(a.product_id),
    product_name: product?.name ?? orderItem?.product_name ?? '',
    variant_id: orderItem?.variant_id ?? null,
    variant_name: orderItem?.variant_name ?? '',
    customer_id: a.customer_id ?? null,
    customer_name: a.user_name ?? '',
    customer_email: a.user_email ?? '',
    activation_limit: a.activation_limit ?? null,
    disabled: a.disabled === true || a.disabled === 1 || a.status === 'disabled',
    expires_at: expires,
    sub_status: null,
    source: 'lemonsqueezy',
    created_at: String(a.created_at),
  };
}
