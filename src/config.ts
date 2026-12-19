/** What a Stripe price sells, expressed as the Lemon Squeezy product your shipped apps already check. */
export interface PriceTarget {
  store_id: number;
  product_id: number;
  product_name: string;
  variant_id: number | null;
  variant_name: string;
  /** null or 0 = unlimited, like Lemon Squeezy */
  activation_limit: number | null;
  /** one-time purchases only: key expires this many days after purchase; null = perpetual */
  license_length_days: number | null;
}

export interface Config {
  stripeWebhookSecret: string;
  /** optional; lets the server read Checkout line items and fulfil from the success page */
  stripeSecretKey?: string;
  priceMap: Record<string, PriceTarget>;
  /** Lemon Squeezy disables a key when its order is refunded. Default true. */
  disableOnRefund: boolean;
  keyCase: 'lower' | 'upper';
  /** per client IP, per minute, across /v1/licenses/*. Lemon Squeezy's own limit is 60. */
  rateLimitPerMinute: number;
  fetch: typeof fetch;
}

export function parsePriceMap(json: string | undefined): Record<string, PriceTarget> {
  if (!json || !json.trim()) return {};
  const raw = JSON.parse(json) as Record<string, Partial<PriceTarget>>;
  const out: Record<string, PriceTarget> = {};
  for (const [price, t] of Object.entries(raw)) {
    if (!Number.isInteger(t.store_id) || !Number.isInteger(t.product_id)) {
      throw new Error(`PRICE_MAP.${price}: store_id and product_id must be integers (copy them from your Lemon Squeezy dashboard)`);
    }
    out[price] = {
      store_id: t.store_id!,
      product_id: t.product_id!,
      product_name: t.product_name ?? '',
      variant_id: t.variant_id ?? null,
      variant_name: t.variant_name ?? 'Default',
      activation_limit: t.activation_limit ?? null,
      license_length_days: t.license_length_days ?? null,
    };
  }
  return out;
}

export function configFromEnv(env: Record<string, string | undefined>, f: typeof fetch = fetch): Config {
  return {
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET ?? '',
    stripeSecretKey: env.STRIPE_SECRET_KEY || undefined,
    priceMap: parsePriceMap(env.PRICE_MAP),
    disableOnRefund: env.DISABLE_ON_REFUND !== 'false',
    keyCase: env.KEY_CASE === 'upper' ? 'upper' : 'lower',
    rateLimitPerMinute: Number(env.RATE_LIMIT_PER_MINUTE ?? 60) || 60,
    fetch: f,
  };
}
