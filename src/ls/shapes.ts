import type { InstanceRow, LicenseRow } from './types.ts';

export type LicenseStatus = 'inactive' | 'active' | 'expired' | 'disabled';

/** Lemon Squeezy timestamps look like 2021-01-24T14:15:07.000000Z (microseconds, Z). */
export function lsTime(iso: string | null): string | null {
  if (iso === null) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace(/\.(\d{3})Z$/, '.$1000Z');
}

export function isExpired(row: LicenseRow, now: Date): boolean {
  return row.expires_at !== null && new Date(row.expires_at).getTime() <= now.getTime();
}

export function statusOf(row: LicenseRow, usage: number, now: Date): LicenseStatus {
  if (row.disabled) return 'disabled';
  if (isExpired(row, now)) return 'expired';
  return usage > 0 ? 'active' : 'inactive';
}

export function licenseKeyJson(row: LicenseRow, usage: number, now: Date) {
  return {
    id: row.id,
    status: statusOf(row, usage, now),
    key: row.key,
    activation_limit: row.activation_limit,
    activation_usage: usage,
    created_at: lsTime(row.created_at),
    expires_at: lsTime(row.expires_at),
  };
}

export function instanceJson(inst: InstanceRow) {
  return { id: inst.identifier, name: inst.name, created_at: lsTime(inst.created_at) };
}

export function metaJson(row: LicenseRow) {
  return {
    store_id: row.store_id,
    order_id: row.order_id,
    order_item_id: row.order_item_id,
    product_id: row.product_id,
    product_name: row.product_name,
    variant_id: row.variant_id,
    variant_name: row.variant_name,
    customer_id: row.customer_id,
    customer_name: row.customer_name,
    customer_email: row.customer_email,
  };
}
