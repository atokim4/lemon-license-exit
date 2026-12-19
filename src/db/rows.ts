import type { InstanceRow, LicenseRow } from '../ls/types.ts';
import { STRIPE_ID_FLOOR } from './schema.ts';

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export function toLicense(r: Record<string, unknown>): LicenseRow {
  return {
    id: Number(r.id),
    key: String(r.key),
    store_id: Number(r.store_id),
    order_id: num(r.order_id),
    order_item_id: num(r.order_item_id),
    product_id: Number(r.product_id),
    product_name: String(r.product_name ?? ''),
    variant_id: num(r.variant_id),
    variant_name: String(r.variant_name ?? ''),
    customer_id: num(r.customer_id),
    customer_name: String(r.customer_name ?? ''),
    customer_email: String(r.customer_email ?? ''),
    activation_limit: num(r.activation_limit),
    disabled: r.disabled === true || r.disabled === 1 || r.disabled === '1',
    expires_at: (r.expires_at as string | null) ?? null,
    sub_status: (r.sub_status as string | null) ?? null,
    source: r.source as LicenseRow['source'],
    created_at: String(r.created_at),
  };
}

export function toInstance(r: Record<string, unknown>): InstanceRow {
  return {
    identifier: String(r.identifier),
    license_id: Number(r.license_id),
    name: String(r.name),
    created_at: String(r.created_at),
  };
}

/** Fields compared on re-import to decide 'unchanged' vs 'updated'. */
export const IMPORT_FIELDS = [
  'key', 'store_id', 'order_id', 'order_item_id', 'product_id', 'product_name', 'variant_id', 'variant_name',
  'customer_id', 'customer_name', 'customer_email', 'activation_limit', 'disabled', 'expires_at', 'sub_status',
] as const;

export function sameImport(a: LicenseRow, b: LicenseRow): boolean {
  return IMPORT_FIELDS.every((f) => a[f] === b[f]);
}

export function assertImportId(id: number): void {
  if (!Number.isSafeInteger(id) || id <= 0 || id >= STRIPE_ID_FLOOR) {
    throw new Error(`Lemon Squeezy license id ${id} is outside 1..${STRIPE_ID_FLOOR - 1}; raise STRIPE_ID_FLOOR before importing`);
  }
}
