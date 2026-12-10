-- Accounts, API-key hashes, OAuth is in KV, and monthly tool-call counts.
-- Contract bytes are not written here.

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  plan TEXT NOT NULL CHECK (plan IN ('free', 'paid')),
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  stripe_status TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE api_keys (
  key_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  prefix TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY (account_id) REFERENCES accounts (id)
);

CREATE INDEX idx_api_keys_account ON api_keys (account_id);

CREATE TABLE usage_monthly (
  account_id TEXT NOT NULL,
  year_month TEXT NOT NULL,
  calls INTEGER NOT NULL CHECK (calls >= 0),
  PRIMARY KEY (account_id, year_month),
  FOREIGN KEY (account_id) REFERENCES accounts (id)
);

CREATE TABLE billing_events (
  stripe_event_id TEXT PRIMARY KEY,
  received_at TEXT NOT NULL
);
