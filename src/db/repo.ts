import type { ActivateResult, InstanceRow, LicenseRow } from '../ls/types.ts';

export interface NewStripeLicense {
  key: string;
  /** Natural idempotency key: the Checkout Session id. UNIQUE in the schema. */
  source_ref: string;
  stripe_subscription_id: string | null;
  stripe_payment_intent: string | null;
  stripe_customer_id: string | null;
  store_id: number;
  product_id: number;
  product_name: string;
  variant_id: number | null;
  variant_name: string;
  customer_name: string;
  customer_email: string;
  activation_limit: number | null;
  expires_at: string | null;
  sub_status: string | null;
  created_at: string;
}

export interface SubscriptionState {
  id: string;
  status: string;
  /** unix seconds of the Stripe event that set this state; older events are ignored */
  event_created: number;
  ended_at: string | null;
}

/** Storage contract. Two dialects implement it: SQLite (D1 / node:sqlite) and Postgres (pg / PGlite).
 *  Every method that guards an invariant (activation limit, one key per checkout) must be atomic
 *  under concurrent callers; the race tests in test/race.test.ts hold each dialect to that. */
export interface Repo {
  migrate(): Promise<void>;
  findByKey(key: string): Promise<{ license: LicenseRow; usage: number } | null>;
  findInstance(licenseId: number, identifier: string): Promise<InstanceRow | null>;
  /** Insert an instance only if the limit still allows it, atomically. */
  activate(licenseId: number, name: string, identifier: string, nowIso: string): Promise<ActivateResult>;
  deactivate(licenseId: number, identifier: string): Promise<boolean>;
  usage(licenseId: number): Promise<number>;

  /** Insert-if-absent on source_ref. Exactly one concurrent caller gets created=true. */
  issueStripeLicense(row: NewStripeLicense): Promise<{ license: LicenseRow; created: boolean }>;
  findBySubscription(subscriptionId: string): Promise<LicenseRow | null>;
  findBySourceRef(sourceRef: string): Promise<LicenseRow | null>;
  updateSubscriptionLicense(subscriptionId: string, patch: { sub_status: string; expires_at?: string | null }): Promise<number>;
  disableByPaymentIntent(paymentIntent: string): Promise<number>;
  /** Stores the state only if event_created is newer than what is stored. Returns the stored state. */
  upsertSubscriptionState(s: SubscriptionState): Promise<SubscriptionState>;
  getSubscriptionState(id: string): Promise<SubscriptionState | null>;
  /** Audit log of webhook deliveries. Returns true the first time an event id is seen. */
  recordEvent(id: string, type: string, nowIso: string): Promise<boolean>;

  upsertImportedLicense(row: LicenseRow): Promise<'inserted' | 'updated' | 'unchanged'>;
  upsertImportedInstance(row: InstanceRow): Promise<'inserted' | 'unchanged'>;
}
