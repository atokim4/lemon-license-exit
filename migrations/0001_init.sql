-- generated from src/db/schema.ts by scripts/gen-d1-migration.ts
CREATE TABLE IF NOT EXISTS licenses (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  store_id INTEGER NOT NULL,
  order_id INTEGER,
  order_item_id INTEGER,
  product_id INTEGER NOT NULL,
  product_name TEXT NOT NULL DEFAULT '',
  variant_id INTEGER,
  variant_name TEXT NOT NULL DEFAULT '',
  customer_id INTEGER,
  customer_name TEXT NOT NULL DEFAULT '',
  customer_email TEXT NOT NULL DEFAULT '',
  activation_limit INTEGER,
  disabled INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  sub_status TEXT,
  source TEXT NOT NULL,
  source_ref TEXT UNIQUE,
  stripe_subscription_id TEXT UNIQUE,
  stripe_payment_intent TEXT,
  stripe_customer_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS instances (
  identifier TEXT PRIMARY KEY,
  license_id INTEGER NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS instances_license ON instances(license_id);

CREATE INDEX IF NOT EXISTS licenses_pi ON licenses(stripe_payment_intent);

CREATE TABLE IF NOT EXISTS stripe_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  received_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stripe_subscriptions (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  event_created INTEGER NOT NULL,
  ended_at TEXT
);
