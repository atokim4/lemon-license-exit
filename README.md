# lemon-license-exit

Lemon Squeezy shuts down on **March 31, 2027**. Its migration guide says two things that matter if you sell licensed software:
Stripe Managed Payments "doesn't deliver files, links, or license keys", and API calls and webhooks "don't redirect automatically".
So every app that calls `api.lemonsqueezy.com/v1/licenses/*` stops activating on that date, and new buyers stop getting keys.

This is a self-hosted License API that answers the same three calls with the same request and response shapes, keeps the keys
and activations you already sold, and issues new keys from Stripe webhooks. It runs on Node (SQLite file or Postgres) and on
Cloudflare Workers with D1.

Not affiliated with Lemon Squeezy or Stripe.

## What stays the same for your app

- `POST /v1/licenses/activate`, `/validate`, `/deactivate`, form-encoded, JSON or query string (the official SDK sends
  `application/vnd.api+json`, that works too)
- `activated` / `valid` / `deactivated`, `error`, `license_key`, `instance`, `meta` with the same fields and types
- the six documented error strings, word for word, with their status codes (404, 400, 422)
- `license_key.status`: `inactive`, `active`, `expired`, `disabled`, computed the way the docs describe
- `meta.store_id` / `meta.product_id` / `variant_id`: imported keys keep their Lemon Squeezy ids, and keys sold through Stripe
  carry the ids you map them to. If your app checks `meta.product_id === 12345`, it keeps passing.
- existing activations: instance UUIDs are imported, so machines that are already activated keep validating, and the
  activation limit counts them

## Quick start (Node)

```bash
npm ci
cp .env.example .env    # set STRIPE_WEBHOOK_SECRET and PRICE_MAP
npm start               # http://localhost:8787, SQLite file ./licenses.db
```

Set `DATABASE_URL=postgres://...` to use Postgres instead. Node 22.12+.

```bash
curl -X POST http://localhost:8787/v1/licenses/validate -H "Accept: application/json" -d "license_key=YOUR-KEY"
```

## Cloudflare Workers + D1

```bash
npx wrangler d1 create licenses                 # put the id in wrangler.toml
npx wrangler d1 migrations apply licenses --remote
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npx wrangler deploy
```

`PRICE_MAP` goes in `[vars]`. The schema lives in `src/db/schema.ts`; `npm run d1:migration` regenerates `migrations/0001_init.sql`.

## Moving your keys over

```bash
LEMONSQUEEZY_API_KEY=... LEMONSQUEEZY_STORE_ID=... npm run import
```

Reads `/v1/license-keys` (with product and order item, for the `meta` names) and `/v1/license-key-instances`, 100 per page,
stays under the 300 requests/minute limit and honours `Retry-After` on 429. It upserts, so run it now and again right before
you switch. Lemon Squeezy keeps selling until the shutdown, and re-imports never touch keys Stripe issued: those get ids from
900,000,000 up (still a 32-bit int, some clients parse it as one).

For D1, import into a local SQLite file, then `npm run export-sql -- ./licenses.db > licenses.sql` and
`npx wrangler d1 execute licenses --remote --file=licenses.sql` (it uses `INSERT OR IGNORE`, so loading twice is harmless).

## Selling through Stripe

1. `PRICE_MAP` maps each Stripe price to the Lemon Squeezy product your app expects:

   ```json
   {"price_1Q...": {"store_id": 1, "product_id": 4, "product_name": "Pro", "variant_id": 5, "variant_name": "Default",
     "activation_limit": 3, "license_length_days": null}}
   ```

2. Create Checkout Sessions with `metadata: { price_id: "price_1Q..." }`, or set `STRIPE_SECRET_KEY` and the server reads
   the line items itself.
3. Webhook endpoint `https://your-host/stripe/webhook`, events: `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`, `invoice.paid`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `charge.refunded`.
4. Success page: `success_url = https://your-site/thanks?session_id={CHECKOUT_SESSION_ID}`, then
   `GET /checkout/license?session_id=...` returns the key. If the webhook hasn't landed yet and `STRIPE_SECRET_KEY` is set,
   it fulfils from the session right there.

What happens:

| Stripe | License |
| --- | --- |
| checkout paid (or async payment succeeded) | new key, one per Checkout Session |
| `payment_status: unpaid` (bank debits) | nothing until `async_payment_succeeded` |
| subscription `past_due` / `unpaid` / `incomplete` / `paused` | activate returns "This license key's subscription is not active.", validate still passes (same as Lemon Squeezy) |
| `invoice.paid` | back to active |
| subscription deleted | key expires at `ended_at` |
| full refund | key disabled (`DISABLE_ON_REFUND=false` to turn off) |

Stripe doesn't promise delivery order or single delivery. Events older than the stored subscription state are ignored, a
subscription that was cancelled before its checkout event arrived produces a key that's already expired, and issuance is
idempotent on the Checkout Session id through a UNIQUE column, so webhook retries, duplicate deliveries and the success page
all end up with the same single key.

## Who this hits: a census of public repos

On 2026-12-20 I searched Sourcegraph's public index for License API calls, `activateLicense(`/`validateLicense(`, the
official SDK, the lemon.js overlay and webhook signing. That gave 128 repos, each pinned to a commit and read from the
codeload tarball at that commit. A rule-based classifier (`census/classify.py`) put each repo in a class:

| Class | Repos |
| --- | --- |
| License API called from code that runs on someone else's machine (desktop app, browser extension, mobile app, WordPress plugin, self-hosted server) | 15 |
| License API called only from the vendor's own backend | 8 |
| Checkout, subscriptions or webhooks only, no license calls | 24 |
| SDKs, templates, docs, connectors | 14 |
| Not Lemon Squeezy (a function that happens to be named `activateLicense`, other vendors) | 66 |
| Excluded (not a seller) | 1 |

The 15 are the ones that can't be fixed by a server deploy: they break the day after the shutdown unless their users have
installed an update by then. By hand: 2 browser extensions, 5 desktop apps, 1 Android app, 1 WordPress plugin, 6
self-hosted servers. All 15 have `api.lemonsqueezy.com` written into their own code, and none of them uses the official SDK.
Only one loads its license base URL from remote config, with the hard-coded host as a fallback. That one can move without
shipping a release. One self-hosted app already puts its own proxy in front of the License API, so it can move with a
server deploy.

How the labels were checked: before the classifier was tuned, a separate pass sampled 20 repos with a fixed seed, labelled
them by hand, and froze the labels (`census/heldout.json`, sha256 in `census/heldout.sha256`). The classifier was tuned only
on the other 108 repos, then its hash was frozen (`census/classify.frozen.sha256`) and it was scored once. It matched 18 of
the 20 hand labels. Both misses involved an LS integration with no License API calls: a data-warehouse connector it called
billing, and a webhook-only app it missed. Six labels were corrected by hand after reading the code. Each correction has
a written reason in `census/finalize.py`. Every repo, commit and label is in `census/final.json`.

Limits: Sourcegraph indexes a subset of GitHub, so this is a floor and not a total. Private and closed-source apps, which
is most paid software, aren't counted at all.

## Updating your app

This is the part nobody can do for you: shipped binaries call `api.lemonsqueezy.com`, and that host won't forward anything.
Ship an update that points somewhere you control before March 31, 2027, and give it time to roll out.

- **Plain fetch / axios / reqwest / URLSession**: change the base URL. The parser stays as it is.
- **@lemonsqueezy/lemonsqueezy.js**: the SDK hard-codes its base URL (checked in 4.0.0). Copy `client/license-client.ts`
  into your app and change one import; it returns the same `{ statusCode, data, error }`.

  ```ts
  - import { activateLicense, validateLicense, deactivateLicense } from '@lemonsqueezy/lemonsqueezy.js';
  + import { createLicenseClient } from './license-client';
  + const { activateLicense, validateLicense, deactivateLicense } = createLicenseClient('https://licenses.example.com');
  ```

- Put the base URL in config, not in code, so the next move is a config change.

## Tests

`npm test` runs 77 tests: the License API contract on SQLite and Postgres (PGlite), the unmodified official SDK against the
server, the Stripe lifecycle, the importer against a fake paginated API with a 429, the real Worker bundle on workerd with a
local D1, and a real Postgres 18 server with a 20-connection pool.

The races are the reason this exists, so each guard has a test that turns it off and shows the failure:

| Scenario | With the guard | Without it |
| --- | --- | --- |
| 20 activations at once, 3-seat key, Postgres 18, 20 connections | 3 seats, 5 of 5 rounds | 9 to 20 seats per round, 10 of 10 rounds oversold (`SELECT ... FOR UPDATE` removed) |
| same, real Worker bundle on workerd + D1, over HTTP | 3 seats | count-then-insert with an await in between oversells on SQLite |
| same Stripe event delivered 2/5/10 times at once | 1 key | 2 keys (`UNIQUE(source_ref)` removed) |
| official SDK `activateLicense()` | 200 | 422 (body parser that only knew `application/json`) |
| Postgres drops the pool's idle connections (restart, failover) | next query reconnects | uncaught `57P01`, the Node process dies (no pool `error` listener) |

Stripe signatures are checked with WebCrypto (works on Workers) and tested both ways against `stripe-node`.

## Things the docs don't specify

- The 422 wording. Lemon Squeezy runs on Laravel, so this uses Laravel's default ("The license key field is required.").
  Clients normally check the status or the boolean, not this text.
- The 404 body for an unknown key: `license_key`, `meta` (and `instance` on validate) are `null`.
- Rate limiting: 60 requests per minute per client IP (60/min is the hosted API's documented limit). It's per process; on Workers add a Cloudflare
  rate-limiting rule if you need a hard global cap. Behind a proxy on Node, set `TRUST_PROXY=1`.

## Layout

```
src/ls/          License API semantics, response shapes, error strings
src/db/          Repo interface, SQLite (D1 + node:sqlite) and Postgres (pg + PGlite) dialects, schema
src/stripe/      signature check, event handling, issuance
src/importer/    Lemon Squeezy API import
src/app.ts       HTTP routes (Hono)      src/node.ts / src/worker.ts   entry points
client/          drop-in replacement for the SDK's three license calls
test/            contract fixtures copied from the Lemon Squeezy docs, plus all the tests above
census/          search, fetch, classifier, held-out labels and results of the repo census (Python 3, stdlib only)
```

MIT licensed.
