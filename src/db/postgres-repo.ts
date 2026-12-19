import type { ActivateResult, InstanceRow, LicenseRow } from '../ls/types.ts';
import type { PgLike, PgQuery } from './pg.ts';
import type { NewStripeLicense, Repo, SubscriptionState } from './repo.ts';
import { assertImportId, sameImport, toInstance, toLicense } from './rows.ts';
import { POSTGRES_SCHEMA } from './schema.ts';

type Row = Record<string, unknown>;

/** Postgres dialect (node-postgres in production, PGlite in tests). The activation limit is
 *  guarded by a row lock on the license (SELECT ... FOR UPDATE) inside one transaction. */
export class PostgresRepo implements Repo {
  private db: PgLike;
  /** The row lock that serialises activations of one key. Only the fail-without test turns it off. */
  protected lockClause = 'FOR UPDATE';
  constructor(db: PgLike) {
    this.db = db;
  }

  async migrate() {
    await this.db.exec(POSTGRES_SCHEMA);
  }

  private async usageOn(q: PgQuery, licenseId: number) {
    const r = await q.query<{ n: string | number }>('SELECT count(*) AS n FROM instances WHERE license_id = $1', [licenseId]);
    return Number(r.rows[0]?.n ?? 0);
  }

  usage(licenseId: number) {
    return this.usageOn(this.db, licenseId);
  }

  async findByKey(key: string) {
    const r = await this.db.query<Row>('SELECT * FROM licenses WHERE key = $1', [key]);
    if (!r.rows[0]) return null;
    const license = toLicense(r.rows[0]);
    return { license, usage: await this.usage(license.id) };
  }

  async findInstance(licenseId: number, identifier: string) {
    const r = await this.db.query<Row>('SELECT * FROM instances WHERE license_id = $1 AND identifier = $2', [licenseId, identifier]);
    return r.rows[0] ? toInstance(r.rows[0]) : null;
  }

  activate(licenseId: number, name: string, identifier: string, nowIso: string): Promise<ActivateResult> {
    return this.db.transaction(async (tx) => {
      const l = await tx.query<Row>(`SELECT * FROM licenses WHERE id = $1 ${this.lockClause}`, [licenseId]);
      if (!l.rows[0]) return { ok: false, reason: 'not_found' } as const;
      const license = toLicense(l.rows[0]);
      const usage = await this.usageOn(tx, licenseId);
      const limit = license.activation_limit;
      if (limit !== null && limit > 0 && usage >= limit) return { ok: false, reason: 'limit', license, usage } as const;
      await tx.query('INSERT INTO instances (identifier, license_id, name, created_at) VALUES ($1, $2, $3, $4)', [identifier, licenseId, name, nowIso]);
      return { ok: true, license, usage: usage + 1, instance: { identifier, license_id: licenseId, name, created_at: nowIso } } as const;
    });
  }

  async deactivate(licenseId: number, identifier: string) {
    const r = await this.db.query('DELETE FROM instances WHERE license_id = $1 AND identifier = $2', [licenseId, identifier]);
    return r.rowCount === 1;
  }

  async issueStripeLicense(n: NewStripeLicense) {
    const ins = await this.db.query<{ id: string }>(
      `INSERT INTO licenses (key, store_id, product_id, product_name, variant_id, variant_name, customer_name,
         customer_email, activation_limit, disabled, expires_at, sub_status, source, source_ref,
         stripe_subscription_id, stripe_payment_intent, stripe_customer_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, $10, $11, 'stripe', $12, $13, $14, $15, $16, $16)
       ON CONFLICT DO NOTHING RETURNING id`,
      [n.key, n.store_id, n.product_id, n.product_name, n.variant_id, n.variant_name, n.customer_name, n.customer_email,
        n.activation_limit, n.expires_at, n.sub_status, n.source_ref, n.stripe_subscription_id, n.stripe_payment_intent,
        n.stripe_customer_id, n.created_at],
    );
    const created = ins.rows[0];
    if (created) {
      await this.db.query('UPDATE licenses SET order_id = id, order_item_id = id, customer_id = id WHERE id = $1', [created.id]);
    }
    const r = await this.db.query<Row>('SELECT * FROM licenses WHERE source_ref = $1', [n.source_ref]);
    if (!r.rows[0]) throw new Error(`license insert for ${n.source_ref} conflicted on another unique column`);
    return { license: toLicense(r.rows[0]), created: created !== undefined };
  }

  async findBySourceRef(ref: string) {
    const r = await this.db.query<Row>('SELECT * FROM licenses WHERE source_ref = $1', [ref]);
    return r.rows[0] ? toLicense(r.rows[0]) : null;
  }

  async findBySubscription(id: string) {
    const r = await this.db.query<Row>('SELECT * FROM licenses WHERE stripe_subscription_id = $1', [id]);
    return r.rows[0] ? toLicense(r.rows[0]) : null;
  }

  async updateSubscriptionLicense(id: string, patch: { sub_status: string; expires_at?: string | null }) {
    const now = new Date().toISOString();
    const r = patch.expires_at !== undefined
      ? await this.db.query('UPDATE licenses SET sub_status = $1, expires_at = $2, updated_at = $3 WHERE stripe_subscription_id = $4', [patch.sub_status, patch.expires_at, now, id])
      : await this.db.query('UPDATE licenses SET sub_status = $1, updated_at = $2 WHERE stripe_subscription_id = $3', [patch.sub_status, now, id]);
    return r.rowCount;
  }

  async disableByPaymentIntent(pi: string) {
    const r = await this.db.query('UPDATE licenses SET disabled = TRUE, updated_at = $1 WHERE stripe_payment_intent = $2 AND disabled = FALSE', [new Date().toISOString(), pi]);
    return r.rowCount;
  }

  async upsertSubscriptionState(s: SubscriptionState) {
    await this.db.query(
      `INSERT INTO stripe_subscriptions (id, status, event_created, ended_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET status = excluded.status, event_created = excluded.event_created, ended_at = excluded.ended_at
       WHERE excluded.event_created >= stripe_subscriptions.event_created`,
      [s.id, s.status, s.event_created, s.ended_at],
    );
    return (await this.getSubscriptionState(s.id))!;
  }

  async getSubscriptionState(id: string) {
    const r = await this.db.query<Row>('SELECT * FROM stripe_subscriptions WHERE id = $1', [id]);
    const x = r.rows[0];
    return x ? { id: String(x.id), status: String(x.status), event_created: Number(x.event_created), ended_at: (x.ended_at as string | null) ?? null } : null;
  }

  async recordEvent(id: string, type: string, nowIso: string) {
    const r = await this.db.query('INSERT INTO stripe_events (id, type, received_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id, type, nowIso]);
    return r.rowCount === 1;
  }

  async upsertImportedLicense(row: LicenseRow) {
    assertImportId(row.id);
    const prev = await this.db.query<Row>('SELECT * FROM licenses WHERE id = $1', [row.id]);
    const p = prev.rows[0];
    if (p && p.source !== 'lemonsqueezy') throw new Error(`import id ${row.id} collides with a ${String(p.source)} key`);
    if (p && sameImport(toLicense(p), row)) return 'unchanged' as const;
    await this.db.query(
      `INSERT INTO licenses (id, key, store_id, order_id, order_item_id, product_id, product_name, variant_id, variant_name,
         customer_id, customer_name, customer_email, activation_limit, disabled, expires_at, sub_status, source, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'lemonsqueezy', $17, $18)
       ON CONFLICT (id) DO UPDATE SET key = excluded.key, store_id = excluded.store_id, order_id = excluded.order_id,
         order_item_id = excluded.order_item_id, product_id = excluded.product_id, product_name = excluded.product_name,
         variant_id = excluded.variant_id, variant_name = excluded.variant_name, customer_id = excluded.customer_id,
         customer_name = excluded.customer_name, customer_email = excluded.customer_email,
         activation_limit = excluded.activation_limit, disabled = excluded.disabled, expires_at = excluded.expires_at,
         sub_status = excluded.sub_status, updated_at = excluded.updated_at
       WHERE licenses.source = 'lemonsqueezy'`,
      [row.id, row.key, row.store_id, row.order_id, row.order_item_id, row.product_id, row.product_name, row.variant_id,
        row.variant_name, row.customer_id, row.customer_name, row.customer_email, row.activation_limit, row.disabled,
        row.expires_at, row.sub_status, row.created_at, new Date().toISOString()],
    );
    return p ? ('updated' as const) : ('inserted' as const);
  }

  async upsertImportedInstance(row: InstanceRow) {
    const r = await this.db.query('INSERT INTO instances (identifier, license_id, name, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [row.identifier, row.license_id, row.name, row.created_at]);
    return r.rowCount === 1 ? ('inserted' as const) : ('unchanged' as const);
  }

}
