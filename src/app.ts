import { Hono, type Context } from 'hono';
import type { Config } from './config.ts';
import type { Repo } from './db/repo.ts';
import { LicenseService } from './ls/service.ts';
import { statusOf } from './ls/shapes.ts';
import { RateLimiter } from './ratelimit.ts';
import { verifyStripeSignature } from './stripe/signature.ts';
import { StripeIssuer } from './stripe/webhook.ts';

export interface AppDeps {
  repo: Repo;
  config: Config;
  now?: () => Date;
  /** how to identify a client for rate limiting; default: CF-Connecting-IP, then X-Forwarded-For[0] */
  clientKey?: (c: Context) => string;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

/** Lemon Squeezy accepts form-encoded bodies (documented), and as a Laravel app also JSON bodies and
 *  query-string fields. Shipped clients use all three, so we merge them: query < body. */
async function readFields(c: Context): Promise<Record<string, string | undefined>> {
  const out: Record<string, string | undefined> = {};
  new URL(c.req.url).searchParams.forEach((v, k) => (out[k] = v));
  const ct = (c.req.header('content-type') ?? '').toLowerCase();
  const raw = await c.req.text();
  if (!raw) return out;
  // The official SDK (@lemonsqueezy/lemonsqueezy.js 4.x) sends JSON as application/vnd.api+json.
  if (/^application\/([\w.-]+\+)?json\b/.test(ct) || (!ct && raw.trimStart().startsWith('{'))) {
    try {
      const j = JSON.parse(raw) as Record<string, unknown>;
      for (const [k, v] of Object.entries(j ?? {})) if (v !== null && v !== undefined) out[k] = String(v);
    } catch {
      /* invalid JSON = no body fields, the 422 path explains what is missing */
    }
  } else {
    new URLSearchParams(raw).forEach((v, k) => (out[k] = v));
  }
  return out;
}

export function createApp(deps: AppDeps) {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => undefined);
  const service = new LicenseService(deps.repo, now);
  const issuer = new StripeIssuer(deps.repo, deps.config, now);
  const limiter = new RateLimiter(deps.config.rateLimitPerMinute, 60_000, () => now().getTime());
  const clientKey = deps.clientKey ?? ((c: Context) => c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'anonymous');

  const app = new Hono();

  app.get('/health', (c) => c.json({ ok: true }));

  for (const action of ['activate', 'validate', 'deactivate'] as const) {
    app.post(`/v1/licenses/${action}`, async (c) => {
      const wait = limiter.hit(clientKey(c));
      if (wait > 0) {
        c.header('Retry-After', String(wait));
        return c.json({ error: 'Too Many Attempts.' }, 429);
      }
      const r = await service[action](await readFields(c));
      return c.json(r.body, r.status as 200);
    });
    app.on(['GET', 'PUT', 'PATCH', 'DELETE'], `/v1/licenses/${action}`, (c) => c.json({ error: 'Method not allowed. Use POST.' }, 405));
  }

  app.post('/stripe/webhook', async (c) => {
    const raw = await c.req.text();
    const sig = await verifyStripeSignature(raw, c.req.header('stripe-signature'), deps.config.stripeWebhookSecret, {
      nowSec: Math.floor(now().getTime() / 1000),
    });
    if (!sig.ok) return c.json({ error: sig.reason }, 400);
    let event: Parameters<StripeIssuer['handle']>[0];
    try {
      event = JSON.parse(raw);
    } catch {
      return c.json({ error: 'invalid JSON' }, 400);
    }
    try {
      const out = await issuer.handle(event);
      log('stripe event', { id: event.id, type: event.type, action: out.action });
      return c.json({ received: true, action: out.action });
    } catch (e) {
      // 5xx makes Stripe retry; issuance is idempotent on the checkout session, so retries are safe.
      log('stripe event failed', { id: event.id, type: event.type, error: String(e) });
      return c.json({ error: 'processing failed' }, 500);
    }
  });

  /** Success page helper: GET /checkout/license?session_id={CHECKOUT_SESSION_ID}. If the webhook has not
   *  arrived yet and STRIPE_SECRET_KEY is set, fulfil from the session now (same idempotent path). */
  app.get('/checkout/license', async (c) => {
    const sid = c.req.query('session_id') ?? '';
    if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(sid)) return c.json({ error: 'session_id is required' }, 422);
    let license = await deps.repo.findBySourceRef(sid);
    if (!license) {
      const session = await issuer.fetchSession(sid);
      if (session && session.status === 'complete' && (session.payment_status === 'paid' || session.payment_status === 'no_payment_required')) {
        const out = await issuer.issueFromSession(session);
        if (out.action === 'issued' || out.action === 'already_issued') license = out.license;
      }
    }
    if (!license) {
      c.header('Retry-After', '2');
      return c.json({ error: 'License not issued yet. Retry in a few seconds.' }, 404);
    }
    const usage = await deps.repo.usage(license.id);
    return c.json({ license_key: license.key, status: statusOf(license, usage, now()), activation_limit: license.activation_limit, product_name: license.product_name });
  });

  return app;
}
