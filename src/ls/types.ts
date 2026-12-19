/** One license key row as stored. Integer ids are kept from Lemon Squeezy on import so that
 *  shipped clients comparing meta.store_id / meta.product_id keep passing. */
export interface LicenseRow {
  id: number;
  key: string;
  store_id: number;
  order_id: number | null;
  order_item_id: number | null;
  product_id: number;
  product_name: string;
  variant_id: number | null;
  variant_name: string;
  customer_id: number | null;
  customer_name: string;
  customer_email: string;
  /** null or 0 = unlimited (Lemon Squeezy semantics) */
  activation_limit: number | null;
  disabled: boolean;
  /** ISO 8601, null = perpetual */
  expires_at: string | null;
  /** Stripe/LS subscription status mirror; null = one-time purchase */
  sub_status: string | null;
  source: 'lemonsqueezy' | 'stripe' | 'manual';
  created_at: string;
}

export interface InstanceRow {
  identifier: string;
  license_id: number;
  name: string;
  created_at: string;
}

export type ActivateResult =
  | { ok: true; license: LicenseRow; usage: number; instance: InstanceRow }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'limit'; license: LicenseRow; usage: number };
