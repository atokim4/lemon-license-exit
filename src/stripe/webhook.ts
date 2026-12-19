import type { Config, PriceTarget } from '../config.ts';
import type { Repo } from '../db/repo.ts';
import type { LicenseRow } from '../ls/types.ts';

/** The slice of Stripe objects we read. Field paths checked against Stripe API reference (2025+). */
interface StripeEvent { id: string; type: string; created: number; data: { object: Record<string, any> } }

export type WebhookOutcome =
  | { action: 'issued' | 'already_issued'; license: LicenseRow }
  | { action: 'subscription'; subscription: string; status: string; licenses: number }
  | { action: 'refund'; disabled: number }
  | { action: 'ignored'; reason: string };

const idOf = (v: unknown): string | null => (typeof v === 'string' ? v : v && typeof v === 'object' && 'id' in v ? String((v as { id: unknown }).id) : null);
const isoFromUnix = (s: number | null | undefined) => (typeof s === 'number' ? new Date(s * 1000).toISOString() : null);

/** Stripe statuses that keep a key usable; everything else maps onto Lemon Squeezy's "not active". */
const ACTIVE_LIKE = new Set(['active', 'trialing']);

export class StripeIssuer {
  private repo: Repo;
  private cfg: Config;
  private now: () => Date;
  constructor(repo: Repo, cfg: Config, now: () => Date = () => new Date()) {
    this.repo = repo;
    this.cfg = cfg;
    this.now = now;
  }

  newKey(): string {
    const k = crypto.randomUUID();
    return this.cfg.keyCase === 'upper' ? k.toUpperCase() : k;
  }

  async handle(event: StripeEvent): Promise<WebhookOutcome> {
    await this.repo.recordEvent(event.id, event.type, this.now().toISOString());
    const o = event.data.object;
    switch (event.type) {
      case 'checkout.session.completed':
        if (o.payment_status !== 'paid' && o.payment_status !== 'no_payment_required') {
          return { action: 'ignored', reason: `payment_status ${o.payment_status}; waiting for checkout.session.async_payment_succeeded` };
        }
        return this.issueFromSession(o);
      case 'checkout.session.async_payment_succeeded':
        return this.issueFromSession(o);
      case 'invoice.paid': {
        const sub = idOf(o.parent?.subscription_details?.subscription) ?? idOf(o.subscription);
        if (!sub) return { action: 'ignored', reason: 'invoice without subscription' };
        return this.applySubscription(sub, 'active', event.created, null);
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
        return this.applySubscription(o.id, String(o.status), event.created, isoFromUnix(o.ended_at));
      case 'customer.subscription.deleted':
        return this.applySubscription(o.id, 'canceled', event.created, isoFromUnix(o.ended_at) ?? new Date(event.created * 1000).toISOString());
      case 'charge.refunded': {
        if (!this.cfg.disableOnRefund) return { action: 'ignored', reason: 'DISABLE_ON_REFUND=false' };
        if (o.refunded !== true) return { action: 'ignored', reason: 'partial refund' };
        const pi = idOf(o.payment_intent);
        if (!pi) return { action: 'ignored', reason: 'charge without payment_intent' };
        return { action: 'refund', disabled: await this.repo.disableByPaymentIntent(pi) };
      }
      default:
        return { action: 'ignored', reason: `unhandled event type ${event.type}` };
    }
  }

  /** Also called from the success page (GET /checkout/license) when the webhook hasn't landed yet.
   *  Both paths converge on the UNIQUE source_ref, so the buyer gets exactly one key either way. */
  async issueFromSession(s: Record<string, any>): Promise<WebhookOutcome> {
    const priceId = await this.resolvePrice(s);
    if (!priceId) return { action: 'ignored', reason: 'no price on session (set metadata.price_id or STRIPE_SECRET_KEY)' };
    const target: PriceTarget | undefined = this.cfg.priceMap[priceId];
    if (!target) return { action: 'ignored', reason: `price ${priceId} not in PRICE_MAP` };
    const now = this.now();
    const subscription = idOf(s.subscription);
    let expires: string | null = null;
    let subStatus: string | null = null;
    if (subscription) {
      // A subscription event may have arrived before checkout.session.completed (Stripe doesn't order deliveries).
      const known = await this.repo.getSubscriptionState(subscription);
      subStatus = known && !ACTIVE_LIKE.has(known.status) ? known.status : 'active';
      if (known?.status === 'canceled' || known?.status === 'incomplete_expired') expires = known.ended_at ?? now.toISOString();
    } else if (target.license_length_days) {
      expires = new Date(now.getTime() + target.license_length_days * 86_400_000).toISOString();
    }
    const { license, created } = await this.repo.issueStripeLicense({
      key: this.newKey(),
      source_ref: String(s.id),
      stripe_subscription_id: subscription,
      stripe_payment_intent: idOf(s.payment_intent),
      stripe_customer_id: idOf(s.customer),
      store_id: target.store_id,
      product_id: target.product_id,
      product_name: target.product_name,
      variant_id: target.variant_id,
      variant_name: target.variant_name,
      customer_name: s.customer_details?.name ?? '',
      customer_email: s.customer_details?.email ?? s.customer_email ?? '',
      activation_limit: target.activation_limit,
      expires_at: expires,
      sub_status: subStatus,
      created_at: now.toISOString(),
    });
    return { action: created ? 'issued' : 'already_issued', license };
  }

  private async applySubscription(id: string, status: string, eventCreated: number, endedAt: string | null): Promise<WebhookOutcome> {
    const stored = await this.repo.upsertSubscriptionState({ id, status, event_created: eventCreated, ended_at: endedAt });
    if (stored.event_created !== eventCreated || stored.status !== status) {
      return { action: 'ignored', reason: `stale ${status} event for ${id}; newer state is ${stored.status}` };
    }
    const lsStatus = ACTIVE_LIKE.has(status) ? 'active' : status;
    const ended = status === 'canceled' || status === 'incomplete_expired';
    const n = await this.repo.updateSubscriptionLicense(id, {
      sub_status: lsStatus,
      expires_at: ended ? (endedAt ?? new Date(eventCreated * 1000).toISOString()) : ACTIVE_LIKE.has(status) ? null : undefined,
    });
    return { action: 'subscription', subscription: id, status: lsStatus, licenses: n };
  }

  private async resolvePrice(s: Record<string, any>): Promise<string | null> {
    if (typeof s.metadata?.price_id === 'string' && s.metadata.price_id) return s.metadata.price_id;
    const inline = s.line_items?.data?.[0]?.price;
    if (inline) return idOf(inline);
    if (!this.cfg.stripeSecretKey) return null;
    const res = await this.cfg.fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(String(s.id))}/line_items?limit=1`, {
      headers: { Authorization: `Bearer ${this.cfg.stripeSecretKey}` },
    });
    if (!res.ok) throw new Error(`Stripe line_items ${res.status}`);
    const body = (await res.json()) as { data?: { price?: unknown }[] };
    return idOf(body.data?.[0]?.price);
  }

  async fetchSession(sessionId: string): Promise<Record<string, any> | null> {
    if (!this.cfg.stripeSecretKey) return null;
    const res = await this.cfg.fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { Authorization: `Bearer ${this.cfg.stripeSecretKey}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Stripe session ${res.status}`);
    return (await res.json()) as Record<string, any>;
  }
}
