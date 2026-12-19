import type { ActivateResult, InstanceRow, LicenseRow } from '../ls/types.ts';
import type { D1Like } from './d1.ts';
import type { NewStripeLicense, Repo, SubscriptionState } from './repo.ts';
import { assertImportId, sameImport, toInstance, toLicense } from './rows.ts';
import { SQLITE_SCHEMA, STRIPE_ID_FLOOR, splitStatements } from './schema.ts';

type Row = Record<string, unknown>;

/** SQLite dialect for Cloudflare D1 and node:sqlite. Invariants rely on SQLite running each
 *  statement atomically with a single writer, so every guard is ONE statement. */
export class SqliteRepo implements Repo {
  private db: D1Like;
  constructor(db: D1Like) {
    this.db = db;
  }

  async migrate() {
    await this.db.batch(splitStatements(SQLITE_SCHEMA).map((s) => this.db.prepare(s)));
  }

  async usage(licenseId: number) {
    const r = await this.db.prepare('SELECT count(*) AS n FROM instances WHERE license_id = ?').bind(licenseId).first<{ n: number }>();
    return Number(r?.n ?? 0);
  }

  async findByKey(key: string) {
    const r = await this.db.prepare('SELECT * FROM licenses WHERE key = ?').bind(key).first<Row>();
    if (!r) return null;
    const license = toLicense(r);
    return { license, usage: await this.usage(license.id) };
  }

  async findInstance(licenseId: number, identifier: string) {
    const r = await this.db.prepare('SELECT * FROM instances WHERE license_id = ? AND identifier = ?').bind(licenseId, identifier).first<Row>();
    return r ? toInstance(r) : null;
  }

  async activate(licenseId: number, name: string, identifier: string, nowIso: string): Promise<ActivateResult> {
    // Count and insert in one statement: two concurrent activations cannot both see "limit - 1".
    const res = await this.db
      .prepare(
        `INSERT INTO instances (identifier, license_id, name, created_at)
         SELECT ?, l.id, ?, ? FROM licenses l
         WHERE l.id = ? AND (l.activation_limit IS NULL OR l.activation_limit = 0
           OR (SELECT count(*) FROM instances i WHERE i.license_id = l.id) < l.activation_limit)`,
      )
      .bind(identifier, name, nowIso, licenseId)
      .run();
    const lic = await this.db.prepare('SELECT * FROM licenses WHERE id = ?').bind(licenseId).first<Row>();
    if (!lic) return { ok: false, reason: 'not_found' };
    const license = toLicense(lic);
    const usage = await this.usage(licenseId);
    if (res.meta.changes !== 1) return { ok: false, reason: 'limit', license, usage };
    return { ok: true, license, usage, instance: { identifier, license_id: licenseId, name, created_at: nowIso } };
  }

  async deactivate(licenseId: number, identifier: string) {
    const r = await this.db.prepare('DELETE FROM instances WHERE license_id = ? AND identifier = ?').bind(licenseId, identifier).run();
    return r.meta.changes === 1;
  }

  async issueStripeLicense(n: NewStripeLicense) {
    const created = await this.db
      .prepare(
        `INSERT INTO licenses (id, key, store_id, product_id, product_name, variant_id, variant_name, customer_name,
           customer_email, activation_limit, disabled, expires_at, sub_status, source, source_ref,
           stripe_subscription_id, stripe_payment_intent, stripe_customer_id, created_at, updated_at)
         VALUES ((SELECT max(coalesce(max(id) + 1, 0), ?) FROM licenses WHERE id >= ?),
           ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'stripe', ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING RETURNING id`,
      )
      .bind(STRIPE_ID_FLOOR, STRIPE_ID_FLOOR, n.key, n.store_id, n.product_id, n.product_name, n.variant_id, n.variant_name, n.customer_name,
        n.customer_email, n.activation_limit, n.expires_at, n.sub_status, n.source_ref, n.stripe_subscription_id,
        n.stripe_payment_intent, n.stripe_customer_id, n.created_at, n.created_at)
      .first<{ id: number }>();
    if (created) {
      // Shipped clients may parse meta.order_id / customer_id as integers; give them stable ones.
      await this.db.prepare('UPDATE licenses SET order_id = id, order_item_id = id, customer_id = id WHERE id = ?').bind(created.id).run();
    }
    const r = await this.db.prepare('SELECT * FROM licenses WHERE source_ref = ?').bind(n.source_ref).first<Row>();
    if (!r) throw new Error(`license insert for ${n.source_ref} conflicted on another unique column`);
    return { license: toLicense(r), created: created !== null };
  }

  async findBySourceRef(ref: string) {
    const r = await this.db.prepare('SELECT * FROM licenses WHERE source_ref = ?').bind(ref).first<Row>();
    return r ? toLicense(r) : null;
  }

  async findBySubscription(id: string) {
    const r = await this.db.prepare('SELECT * FROM licenses WHERE stripe_subscription_id = ?').bind(id).first<Row>();
    return r ? toLicense(r) : null;
  }

  async updateSubscriptionLicense(id: string, patch: { sub_status: string; expires_at?: string | null }) {
    const setExp = patch.expires_at !== undefined;
    const r = await this.db
      .prepare(`UPDATE licenses SET sub_status = ?${setExp ? ', expires_at = ?' : ''}, updated_at = ? WHERE stripe_subscription_id = ?`)
      .bind(...[patch.sub_status, ...(setExp ? [patch.expires_at] : []), new Date().toISOString(), id])
      .run();
    return r.meta.changes;
  }

  async disableByPaymentIntent(pi: string) {
    const r = await this.db.prepare('UPDATE licenses SET disabled = 1, updated_at = ? WHERE stripe_payment_intent = ? AND disabled = 0').bind(new Date().toISOString(), pi).run();
    return r.meta.changes;
  }

  async upsertSubscriptionState(s: SubscriptionState) {
    await this.db
      .prepare(
        `INSERT INTO stripe_subscriptions (id, status, event_created, ended_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET status = excluded.status, event_created = excluded.event_created, ended_at = excluded.ended_at
         WHERE excluded.event_created >= stripe_subscriptions.event_created`,
      )
      .bind(s.id, s.status, s.event_created, s.ended_at)
      .run();
    return (await this.getSubscriptionState(s.id))!;
  }

  async getSubscriptionState(id: string) {
    const r = await this.db.prepare('SELECT * FROM stripe_subscriptions WHERE id = ?').bind(id).first<Row>();
    return r ? { id: String(r.id), status: String(r.status), event_created: Number(r.event_created), ended_at: (r.ended_at as string | null) ?? null } : null;
  }

  async recordEvent(id: string, type: string, nowIso: string) {
    const r = await this.db.prepare('INSERT INTO stripe_events (id, type, received_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').bind(id, type, nowIso).run();
    return r.meta.changes === 1;
  }

  async upsertImportedLicense(row: LicenseRow) {
    assertImportId(row.id);
    const prev = await this.db.prepare('SELECT * FROM licenses WHERE id = ?').bind(row.id).first<Row>();
    if (prev && prev.source !== 'lemonsqueezy') throw new Error(`import id ${row.id} collides with a ${String(prev.source)} key`);
    if (prev && sameImport(toLicense(prev), row)) return 'unchanged' as const;
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `INSERT INTO licenses (id, key, store_id, order_id, order_item_id, product_id, product_name, variant_id, variant_name,
           customer_id, customer_name, customer_email, activation_limit, disabled, expires_at, sub_status, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'lemonsqueezy', ?, ?)
         ON CONFLICT (id) DO UPDATE SET key = excluded.key, store_id = excluded.store_id, order_id = excluded.order_id,
           order_item_id = excluded.order_item_id, product_id = excluded.product_id, product_name = excluded.product_name,
           variant_id = excluded.variant_id, variant_name = excluded.variant_name, customer_id = excluded.customer_id,
           customer_name = excluded.customer_name, customer_email = excluded.customer_email,
           activation_limit = excluded.activation_limit, disabled = excluded.disabled, expires_at = excluded.expires_at,
           sub_status = excluded.sub_status, updated_at = excluded.updated_at
         WHERE licenses.source = 'lemonsqueezy'`,
      )
      .bind(row.id, row.key, row.store_id, row.order_id, row.order_item_id, row.product_id, row.product_name, row.variant_id,
        row.variant_name, row.customer_id, row.customer_name, row.customer_email, row.activation_limit, row.disabled ? 1 : 0,
        row.expires_at, row.sub_status, row.created_at, now)
      .run();
    return prev ? ('updated' as const) : ('inserted' as const);
  }

  async upsertImportedInstance(row: InstanceRow) {
    const r = await this.db
      .prepare('INSERT INTO instances (identifier, license_id, name, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .bind(row.identifier, row.license_id, row.name, row.created_at)
      .run();
    return r.meta.changes === 1 ? ('inserted' as const) : ('unchanged' as const);
  }

}
