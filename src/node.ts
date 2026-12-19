import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { configFromEnv } from './config.ts';
import { openNodeRepo } from './node-repo.ts';

const env = process.env;
const repo = await openNodeRepo(env);
const config = configFromEnv(env);
if (!config.stripeWebhookSecret) console.warn('STRIPE_WEBHOOK_SECRET is empty: /stripe/webhook will reject every delivery');
const port = Number(env.PORT ?? 8787);
const app = createApp({
  repo,
  config,
  // Behind a proxy set TRUST_PROXY=1 so rate limiting keys on the real client IP.
  clientKey: (c) => (env.TRUST_PROXY === '1' ? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() : undefined) ?? c.env?.incoming?.socket?.remoteAddress ?? 'anonymous',
  log: (msg, data) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...data })),
});
serve({ fetch: app.fetch, port }, (i) => console.log(`License API listening on http://localhost:${i.port}`));
