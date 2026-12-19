import { createApp } from './app.ts';
import { configFromEnv } from './config.ts';
import type { D1Like } from './db/d1.ts';
import { SqliteRepo } from './db/sqlite-repo.ts';

interface Env {
  DB: D1Like;
  STRIPE_WEBHOOK_SECRET: string;
  STRIPE_SECRET_KEY?: string;
  PRICE_MAP?: string;
  DISABLE_ON_REFUND?: string;
  KEY_CASE?: string;
  RATE_LIMIT_PER_MINUTE?: string;
}

// Schema is applied with `wrangler d1 migrations apply` (migrations/0001_init.sql), not per request.
let cached: { env: Env; app: ReturnType<typeof createApp> } | null = null;

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    if (!cached || cached.env !== env) {
      cached = { env, app: createApp({ repo: new SqliteRepo(env.DB), config: configFromEnv(env as unknown as Record<string, string | undefined>) }) };
    }
    return cached.app.fetch(req, env, ctx);
  },
};
