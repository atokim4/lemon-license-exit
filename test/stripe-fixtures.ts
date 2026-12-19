import Stripe from 'stripe';
import { NOW, SECRET } from './helpers.ts';

/** Signed with stripe-node's own test-header generator, so the server is checked against Stripe's
 *  reference implementation rather than against our own signer. */
const stripe = new Stripe('sk_test_fixture_only');
export const T0 = Math.floor(NOW.getTime() / 1000);

let seq = 0;
const evt = (type: string, object: Record<string, unknown>, created = T0, id = `evt_test_${++seq}`) => ({
  id, object: 'event', type, created, api_version: '2025-11-17.clover', livemode: false, data: { object },
});

export function checkoutCompleted(o: { session: string; price?: string; payment_status?: string; subscription?: string; created?: number; type?: string; pi?: string }) {
  return evt(o.type ?? 'checkout.session.completed', {
    id: o.session, object: 'checkout.session', mode: o.subscription ? 'subscription' : 'payment', status: 'complete',
    payment_status: o.payment_status ?? 'paid', subscription: o.subscription ?? null,
    payment_intent: o.subscription ? null : (o.pi ?? `pi_for_${o.session}`), customer: 'cus_test_1',
    customer_details: { email: 'buyer@example.com', name: 'Test Buyer' },
    metadata: o.price ? { price_id: o.price } : {},
  }, o.created);
}

export function invoicePaid(sub: string, created = T0) {
  return evt('invoice.paid', { id: `in_${sub}_${created}`, object: 'invoice', parent: { type: 'subscription_details', subscription_details: { subscription: sub } } }, created);
}
export function subscriptionUpdated(sub: string, status: string, created = T0) {
  return evt('customer.subscription.updated', { id: sub, object: 'subscription', status, ended_at: null }, created);
}
export function subscriptionDeleted(sub: string, created = T0, endedAt = created) {
  return evt('customer.subscription.deleted', { id: sub, object: 'subscription', status: 'canceled', ended_at: endedAt }, created);
}
export function chargeRefunded(pi: string, full = true) {
  return evt('charge.refunded', { id: `ch_${pi}`, object: 'charge', payment_intent: pi, refunded: full });
}

export function sign(raw: string, t = T0, secret = SECRET) {
  return stripe.webhooks.generateTestHeaderString({ payload: raw, secret, timestamp: t });
}

export async function deliver(app: { request: (p: string, i: RequestInit) => Response | Promise<Response> }, ev: object, header?: string) {
  const raw = JSON.stringify(ev);
  const res = await app.request('/stripe/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': header ?? sign(raw) }, body: raw });
  return { status: res.status, body: (await res.json()) as any };
}
