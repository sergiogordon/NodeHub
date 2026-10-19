-- Durable per-tenant UTC-month AI run reservations. Rows are append-only usage
-- receipts: failed and uncertain dispatched attempts remain counted.
CREATE TABLE ai_run_reservations (
  tenant_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  reservation_id TEXT NOT NULL,
  utc_month TEXT NOT NULL CHECK (length(utc_month) = 7),
  idempotency_key_hash TEXT NOT NULL CHECK (length(idempotency_key_hash) = 64),
  purpose TEXT NOT NULL CHECK (purpose IN ('support_run', 'support_brain_draft', 'ulo_scheduled_draft', 'openai_visual_extraction', 'community_generation')),
  provider TEXT NOT NULL CHECK (provider IN ('openai-responses')),
  funding_mode TEXT NOT NULL CHECK (funding_mode IN ('platform', 'byok')),
  reserved_micro_usd INTEGER NOT NULL CHECK (reserved_micro_usd BETWEEN 0 AND 100000),
  settled_micro_usd INTEGER CHECK (settled_micro_usd BETWEEN 0 AND 100000),
  phase TEXT NOT NULL CHECK (phase IN ('reserved', 'dispatched', 'settled', 'uncertain')),
  settlement_outcome TEXT CHECK (settlement_outcome IN ('succeeded', 'failed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  dispatched_at TEXT,
  settled_at TEXT,
  PRIMARY KEY (tenant_id, reservation_id),
  UNIQUE (tenant_id, utc_month, idempotency_key_hash)
);

CREATE INDEX ai_run_reservations_monthly_usage
  ON ai_run_reservations (tenant_id, utc_month, reserved_micro_usd, phase);
