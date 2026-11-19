-- Run cursor and per-license evidence for the read-only Grok bulk stale report.
-- Rollback after rolling back the route: drop grok_bulk_stale_report_items,
-- then grok_bulk_stale_report_runs. Export any audit evidence needed first.
CREATE TABLE grok_bulk_stale_report_runs (
  tenant_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  as_of_ms INTEGER NOT NULL,
  leased_ids TEXT,
  leased_count INTEGER,
  inventory_offset INTEGER NOT NULL DEFAULT 0,
  inventory_done INTEGER NOT NULL DEFAULT 0 CHECK (inventory_done IN (0, 1)),
  page TEXT,
  page_index INTEGER NOT NULL DEFAULT 0,
  finished_at_ms INTEGER,
  lock_id TEXT,
  lock_until_ms INTEGER NOT NULL DEFAULT 0,
  retry_at_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, run_id)
) STRICT;

CREATE TABLE grok_bulk_stale_report_items (
  tenant_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  license_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence TEXT NOT NULL,
  PRIMARY KEY (tenant_id, run_id, license_id),
  FOREIGN KEY (tenant_id, run_id)
    REFERENCES grok_bulk_stale_report_runs (tenant_id, run_id)
) STRICT;
