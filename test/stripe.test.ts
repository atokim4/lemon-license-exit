import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { signStripePayload, verifyStripeSignature } from '../src/stripe/signature.ts';
import { DIALECTS, NOW, SECRET, setup } from './helpers.ts';
import { T0, chargeRefunded, checkoutCompleted, deliver, invoicePaid, sign, subscriptionDeleted, subscriptionUpdated } from './stripe-fixtures.ts';

describe('Stripe signature (WebCrypto) vs stripe-node', () => {
  const raw = JSON.stringify({ id: 'evt_1', type: 'ping' });
  it('accepts a header made by stripe-node', async () => {
    expect(await verifyStripeSignature(raw, sign(raw), SECRET, { nowSec: T0 })).toEqual({ ok: true, timestamp: T0 });
  });
  it('stripe-node accepts a header made by us', async () => {
    const h = await signStripePayload(raw, SECRET, Math.floor(Date.now() / 1000));
    const ev = new Stripe('sk_test_x').webhooks.constructEvent(raw, h, SECRET);
    expect(ev.id).toBe('evt_1');
  });
  it('rejects tampered body, wrong secret, stale timestamp, missing header', async () => {
    expect((await verifyStripeSignature(raw + ' ', sign(raw), SECRET, { nowSec: T0 })).ok).toBe(false);
    expect((await verifyStripeSignature(raw, sign(raw, T0, 'whsec_other'), SECRET, { nowSec: T0 })).ok).toBe(false);
    expect(await verifyStripeSignature(raw, sign(raw, T0 - 301), SECRET, { nowSec: T0 })).toEqual({ ok: false, reason: 'timestamp outside tolerance' });
    expect((await verifyStripeSignature(raw, null, SECRET)).ok).toBe(false);
    expect((await verifyStripeSignature(raw, sign(raw), '', { nowSec: T0 })).ok).toBe(false);
  });
  it('accepts any matching v1 during secret rotation', async () => {
    const good = sign(raw).split(',').find((p) => p.startsWith('v1='))!;
    const h = `t=${T0},v1=${'0'.repeat(64)},${good}`;
    expect((await verifyStripeSignature(raw, h, SECRET, { nowSec: T0 })).ok).toBe(true);
  });
});

/** Clock 100 s after T0: later than every fixture event, still inside the 300 s signature tolerance. */
const AFTER_EVENTS = () => new Date((T0 + 100) * 1000);

describe.each(DIALECTS)('Stripe -> license lifecycle [$name]', ({ make }) => {
  it('bad signature: 400 and nothing issued', async () => {
    const { app, repo } = await setup(make);
    const r = await deliver(app, checkoutCompleted({ session: 'cs_test_bad', price: 'price_pro_onetime' }), `t=${T0},v1=${'a'.repeat(64)}`);
    expect(r.status).toBe(400);
    expect(await repo.findBySourceRef('cs_test_bad')).toBeNull();
  });

  it('one-time checkout issues a key that a shipped LS client accepts (same store/product ids)', async () => {
    const { app, post } = await setup(make);
    const r = await deliver(app, checkoutCompleted({ session: 'cs_test_1', price: 'price_pro_onetime' }));
    expect(r.body.action).toBe('issued');
    const page = (await (await app.request('/checkout/license?session_id=cs_test_1')).json()) as any;
    expect(page.license_key).toMatch(/^[0-9a-f-]{36}$/);
    const a = await post('/v1/licenses/activate', { license_key: page.license_key, instance_name: 'MacBook' });
    expect(a.status).toBe(200);
    expect(a.body.meta).toMatchObject({ store_id: 1, product_id: 4, variant_id: 5, customer_email: 'buyer@example.com', customer_name: 'Test Buyer' });
    expect(a.body.license_key.id).toBeGreaterThanOrEqual(900_000_000);
    expect(Number.isInteger(a.body.meta.order_id)).toBe(true);
  });

  it('async payment: unpaid session waits, async_payment_succeeded issues', async () => {
    const { app, repo } = await setup(make);
    expect((await deliver(app, checkoutCompleted({ session: 'cs_test_ach', price: 'price_pro_onetime', payment_status: 'unpaid' }))).body.action).toBe('ignored');
    expect(await repo.findBySourceRef('cs_test_ach')).toBeNull();
    expect((await deliver(app, checkoutCompleted({ session: 'cs_test_ach', price: 'price_pro_onetime', type: 'checkout.session.async_payment_succeeded' }))).body.action).toBe('issued');
  });

  it('license_length_days sets expires_at; the key expires on time', async () => {
    let now = NOW;
    const { app, post } = await setup(make, {}, () => now);
    await deliver(app, checkoutCompleted({ session: 'cs_test_trial', price: 'price_trial_30d' }));
    const key = ((await (await app.request('/checkout/license?session_id=cs_test_trial')).json()) as any).license_key;
    expect((await post('/v1/licenses/validate', { license_key: key })).body.license_key.expires_at).toBe('2027-01-19T00:00:00.000000Z');
    now = new Date('2027-01-19T00:00:01Z');
    const v = await post('/v1/licenses/validate', { license_key: key });
    expect([v.status, v.body.error]).toEqual([400, 'This license key is expired.']);
  });

  it('subscription: past_due blocks new activations, renew restores, delete expires', async () => {
    const { app, post } = await setup(make, {}, AFTER_EVENTS);
    await deliver(app, checkoutCompleted({ session: 'cs_test_sub', price: 'price_pro_yearly', subscription: 'sub_1' }));
    const key = ((await (await app.request('/checkout/license?session_id=cs_test_sub')).json()) as any).license_key;
    expect((await post('/v1/licenses/activate', { license_key: key, instance_name: 'a' })).status).toBe(200);
    await deliver(app, subscriptionUpdated('sub_1', 'past_due', T0 + 10));
    const blocked = await post('/v1/licenses/activate', { license_key: key, instance_name: 'b' });
    expect([blocked.status, blocked.body.error]).toEqual([400, "This license key's subscription is not active."]);
    expect((await post('/v1/licenses/validate', { license_key: key })).body.valid).toBe(true);
    await deliver(app, invoicePaid('sub_1', T0 + 20));
    expect((await post('/v1/licenses/activate', { license_key: key, instance_name: 'b' })).status).toBe(200);
    await deliver(app, subscriptionDeleted('sub_1', T0 + 30));
    const v = await post('/v1/licenses/validate', { license_key: key });
    expect([v.status, v.body.error, v.body.license_key.status]).toEqual([400, 'This license key is expired.', 'expired']);
  });

  it('out-of-order: an older past_due arriving after a newer paid invoice is ignored', async () => {
    const { app, post } = await setup(make);
    await deliver(app, checkoutCompleted({ session: 'cs_test_ooo', price: 'price_pro_yearly', subscription: 'sub_2' }));
    await deliver(app, invoicePaid('sub_2', T0 + 20));
    const stale = await deliver(app, subscriptionUpdated('sub_2', 'past_due', T0 + 10));
    expect(stale.body.action).toBe('ignored');
    const key = ((await (await app.request('/checkout/license?session_id=cs_test_ooo')).json()) as any).license_key;
    expect((await post('/v1/licenses/activate', { license_key: key, instance_name: 'a' })).status).toBe(200);
  });

  it('out-of-order: subscription deleted BEFORE checkout.session.completed -> key born expired', async () => {
    const { app, post } = await setup(make, {}, AFTER_EVENTS);
    await deliver(app, subscriptionDeleted('sub_3', T0 + 5));
    await deliver(app, checkoutCompleted({ session: 'cs_test_late', price: 'price_pro_yearly', subscription: 'sub_3' }));
    const key = ((await (await app.request('/checkout/license?session_id=cs_test_late')).json()) as any).license_key;
    const a = await post('/v1/licenses/activate', { license_key: key, instance_name: 'a' });
    expect([a.status, a.body.error]).toEqual([400, 'This license key is expired.']);
  });

  it('full refund disables the key; partial refund does not', async () => {
    const { app, post } = await setup(make);
    await deliver(app, checkoutCompleted({ session: 'cs_test_ref', price: 'price_pro_onetime', pi: 'pi_ref' }));
    const key = ((await (await app.request('/checkout/license?session_id=cs_test_ref')).json()) as any).license_key;
    expect((await deliver(app, chargeRefunded('pi_ref', false))).body.action).toBe('ignored');
    expect((await post('/v1/licenses/validate', { license_key: key })).body.valid).toBe(true);
    await deliver(app, chargeRefunded('pi_ref', true));
    const v = await post('/v1/licenses/validate', { license_key: key });
    expect([v.status, v.body.error]).toEqual([400, 'This license key is disabled.']);
  });

  it('price outside PRICE_MAP is acknowledged and ignored (not every product sells a license)', async () => {
    const { app, repo } = await setup(make);
    const r = await deliver(app, checkoutCompleted({ session: 'cs_test_tshirt', price: 'price_tshirt' }));
    expect([r.status, r.body.action]).toEqual([200, 'ignored']);
    expect(await repo.findBySourceRef('cs_test_tshirt')).toBeNull();
  });

  it('no metadata.price_id: reads line items with STRIPE_SECRET_KEY', async () => {
    const seen: string[] = [];
    const fakeStripe = (async (url: string, init?: RequestInit) => {
      seen.push(`${url} ${(init?.headers as Record<string, string>)?.Authorization}`);
      return Response.json({ data: [{ price: { id: 'price_pro_onetime' } }] });
    }) as typeof fetch;
    const { app } = await setup(make, { stripeSecretKey: 'sk_test_x', fetch: fakeStripe });
    expect((await deliver(app, checkoutCompleted({ session: 'cs_test_li' }))).body.action).toBe('issued');
    expect(seen).toEqual(['https://api.stripe.com/v1/checkout/sessions/cs_test_li/line_items?limit=1 Bearer sk_test_x']);
  });

  it('a failing Stripe API call returns 500 so Stripe retries; the retry issues once', async () => {
    let fail = true;
    const flaky = (async () => (fail ? new Response('{}', { status: 503 }) : Response.json({ data: [{ price: 'price_pro_onetime' }] }))) as typeof fetch;
    const { app } = await setup(make, { stripeSecretKey: 'sk_test_x', fetch: flaky });
    const ev = checkoutCompleted({ session: 'cs_test_retry' });
    expect((await deliver(app, ev)).status).toBe(500);
    fail = false;
    expect((await deliver(app, ev)).body.action).toBe('issued');
    expect((await deliver(app, ev)).body.action).toBe('already_issued');
  });
});
