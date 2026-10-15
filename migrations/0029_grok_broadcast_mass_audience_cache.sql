-- Portal mass-message RPC audience cache (15-minute TTL). Scan tables retained for history.

CREATE TABLE IF NOT EXISTS grok_broadcast_audience_cache (
  tenant_id               TEXT NOT NULL PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  source_row_count        INTEGER NOT NULL DEFAULT 0,
  bound_leased_total      INTEGER NOT NULL DEFAULT 0,
  checked_licenses        INTEGER NOT NULL DEFAULT 0,
  fetched_at              TEXT NOT NULL,
  expires_at              TEXT NOT NULL,
  verification_completed  INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT grok_broadcast_audience_cache_counts CHECK (
    source_row_count >= 0 AND bound_leased_total >= 0 AND checked_licenses >= 0
  ),
  CONSTRAINT grok_broadcast_audience_cache_timestamps CHECK (
    fetched_at LIKE '____-__-__T__:__:__.___Z'
    AND expires_at LIKE '____-__-__T__:__:__.___Z'
  ),
  CONSTRAINT grok_broadcast_audience_cache_verification CHECK (verification_completed IN (0, 1))
) STRICT;
