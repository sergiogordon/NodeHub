-- Community Manager on Vercel Workflow SDK v5 + Vercel AI Gateway.
-- Additive tables for Daily Unetwork Briefs, human-in-the-loop drafts,
-- broadcast campaigns, escalation tickets, and outbound GrokBot webhooks.

CREATE TABLE IF NOT EXISTS cm_briefs (
  id           TEXT PRIMARY KEY,
  tenant_id    TEXT NOT NULL,
  source       TEXT NOT NULL,
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  synced_at    INTEGER NOT NULL,
  revision     INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_cm_briefs_tenant_published
  ON cm_briefs (tenant_id, published_at DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS cm_drafts (
  draft_id           TEXT PRIMARY KEY,
  tenant_id          TEXT NOT NULL,
  workflow_run_id    TEXT,
  hook_token         TEXT,
  kind               TEXT NOT NULL CHECK (kind IN ('welcome', 'check_in', 'useful_followup', 'inbound_reply', 'broadcast_item', 'followup')),
  license_id         TEXT,
  license_alias      TEXT,
  contact_id         TEXT,
  conversation_id    TEXT,
  inbound_message_id TEXT,
  inbound_preview    TEXT,
  body               TEXT NOT NULL,
  auto_body          TEXT,
  state              TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'edited', 'rejected', 'superseded', 'sent', 'failed')),
  flags_json         TEXT NOT NULL DEFAULT '[]',
  context_json       TEXT NOT NULL DEFAULT '{}',
  model_id           TEXT,
  generation_id      TEXT,
  decision_source    TEXT,
  decided_at         INTEGER,
  sent_message_id    TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_cm_drafts_tenant_state
  ON cm_drafts (tenant_id, state, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_cm_drafts_conversation
  ON cm_drafts (tenant_id, conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_cm_drafts_hook_token
  ON cm_drafts (hook_token) WHERE hook_token IS NOT NULL;

CREATE TABLE IF NOT EXISTS cm_campaigns (
  campaign_id     TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  workflow_run_id TEXT,
  title           TEXT NOT NULL,
  segment_json    TEXT NOT NULL DEFAULT '{}',
  copy_mode       TEXT NOT NULL CHECK (copy_mode IN ('reusable', 'ai_adapted')),
  template_body   TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('draft', 'running', 'paused_reconnect', 'paused', 'completed', 'failed')),
  total_count     INTEGER NOT NULL DEFAULT 0,
  sent_count      INTEGER NOT NULL DEFAULT 0,
  skipped_count   INTEGER NOT NULL DEFAULT 0,
  failed_count    INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_cm_campaigns_tenant_state
  ON cm_campaigns (tenant_id, state, created_at DESC);

CREATE TABLE IF NOT EXISTS cm_campaign_recipients (
  campaign_id   TEXT NOT NULL REFERENCES cm_campaigns (campaign_id) ON DELETE CASCADE,
  tenant_id     TEXT NOT NULL,
  lease_id      TEXT NOT NULL,
  contact_id    TEXT,
  license_alias TEXT,
  body          TEXT,
  state         TEXT NOT NULL CHECK (state IN ('pending', 'claimed', 'sent', 'skipped', 'failed')),
  message_id    TEXT,
  error         TEXT,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (campaign_id, lease_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_cm_campaign_recipients_state
  ON cm_campaign_recipients (campaign_id, state, updated_at);

CREATE TABLE IF NOT EXISTS cm_tickets (
  ticket_id       TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  workflow_run_id TEXT,
  hook_token      TEXT,
  license_id      TEXT,
  contact_id      TEXT,
  conversation_id TEXT,
  trigger_code    TEXT NOT NULL,
  summary         TEXT NOT NULL,
  evidence_json   TEXT NOT NULL DEFAULT '{}',
  state           TEXT NOT NULL CHECK (state IN ('open', 'resolved', 'handed_back')),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_cm_tickets_tenant_state
  ON cm_tickets (tenant_id, state, created_at DESC);

CREATE TABLE IF NOT EXISTS cm_webhooks (
  tenant_id   TEXT PRIMARY KEY,
  webhook_url TEXT NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  events_json TEXT NOT NULL DEFAULT '["draft.pending","ticket.open"]',
  updated_at  INTEGER NOT NULL
) STRICT;
