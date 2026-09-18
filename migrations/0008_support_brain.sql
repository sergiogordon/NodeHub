-- NodeHub Cloudflare D1 schema, migration 8: tenant-scoped support brain.
--
-- These tables contain support workflow metadata and bounded, operator-visible
-- context.  Every key starts with tenant_id so an example, context, or draft
-- can never be selected for another account by an accidental broad query.
-- Provider credentials, access tokens, wallet secrets, and model keys are not
-- stored here.

CREATE TABLE IF NOT EXISTS support_policy_entries (
  tenant_id      TEXT NOT NULL,
  policy_id      TEXT NOT NULL,
  version        TEXT NOT NULL,
  category       TEXT NOT NULL,
  effective_at   TEXT NOT NULL,
  supersedes     TEXT,
  authority      TEXT NOT NULL,
  customer_safe  INTEGER NOT NULL,
  content        TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (tenant_id, policy_id, version),
  CONSTRAINT support_policy_tenant_shape CHECK (length(tenant_id) BETWEEN 1 AND 320),
  CONSTRAINT support_policy_id_shape CHECK (length(policy_id) BETWEEN 1 AND 96),
  CONSTRAINT support_policy_version_shape CHECK (length(version) BETWEEN 1 AND 48),
  CONSTRAINT support_policy_category_shape CHECK (length(category) BETWEEN 1 AND 96),
  CONSTRAINT support_policy_authority_shape CHECK (length(authority) BETWEEN 1 AND 160),
  CONSTRAINT support_policy_customer_safe_domain CHECK (customer_safe IN (0, 1)),
  CONSTRAINT support_policy_content_shape CHECK (length(content) BETWEEN 1 AND 8000),
  CONSTRAINT support_policy_effective_shape CHECK (effective_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT support_policy_created_shape CHECK (created_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT support_policy_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE INDEX IF NOT EXISTS support_policy_current
  ON support_policy_entries (tenant_id, category, effective_at, policy_id);

CREATE TABLE IF NOT EXISTS support_thread_contexts (
  tenant_id                    TEXT NOT NULL,
  thread_id                    TEXT NOT NULL,
  conversation_id              TEXT,
  license_id                   TEXT,
  participant_identity         TEXT,
  recent_messages              TEXT NOT NULL,
  durable_summary              TEXT NOT NULL,
  unresolved_issue             TEXT,
  previous_guidance            TEXT,
  support_ticket_number        TEXT,
  last_operator_response       TEXT,
  latest_inbound_message_id    TEXT,
  latest_inbound_at            TEXT,
  last_processed_message_id    TEXT,
  updated_at                   TEXT NOT NULL,
  PRIMARY KEY (tenant_id, thread_id),
  CONSTRAINT support_context_tenant_shape CHECK (length(tenant_id) BETWEEN 1 AND 320),
  CONSTRAINT support_context_thread_shape CHECK (length(thread_id) BETWEEN 1 AND 160),
  CONSTRAINT support_context_messages_shape CHECK (length(recent_messages) BETWEEN 2 AND 60000),
  CONSTRAINT support_context_summary_shape CHECK (length(durable_summary) BETWEEN 1 AND 12000),
  CONSTRAINT support_context_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE INDEX IF NOT EXISTS support_context_conversation
  ON support_thread_contexts (tenant_id, conversation_id, updated_at);

CREATE TABLE IF NOT EXISTS support_reply_examples (
  tenant_id             TEXT NOT NULL,
  example_id            TEXT NOT NULL,
  intent                TEXT NOT NULL,
  issue_shape           TEXT,
  customer_tone         TEXT,
  escalation_state      TEXT,
  source_conversation_id TEXT,
  approved_reply        TEXT NOT NULL,
  ai_edited             INTEGER NOT NULL,
  edit_distance         INTEGER,
  policy_version        TEXT,
  sent_at               TEXT,
  created_at            TEXT NOT NULL,
  PRIMARY KEY (tenant_id, example_id),
  CONSTRAINT support_example_tenant_shape CHECK (length(tenant_id) BETWEEN 1 AND 320),
  CONSTRAINT support_example_id_shape CHECK (length(example_id) BETWEEN 1 AND 160),
  CONSTRAINT support_example_reply_shape CHECK (length(approved_reply) BETWEEN 1 AND 5000),
  CONSTRAINT support_example_ai_edited_domain CHECK (ai_edited IN (0, 1)),
  CONSTRAINT support_example_edit_domain CHECK (edit_distance IS NULL OR edit_distance >= 0),
  CONSTRAINT support_example_created_shape CHECK (created_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE INDEX IF NOT EXISTS support_examples_retrieval
  ON support_reply_examples (tenant_id, intent, escalation_state, created_at);

CREATE TABLE IF NOT EXISTS support_drafts (
  tenant_id                TEXT NOT NULL,
  draft_id                 TEXT NOT NULL,
  thread_id                TEXT NOT NULL,
  input_message_id         TEXT,
  intent                   TEXT NOT NULL,
  summary                  TEXT NOT NULL,
  draft                    TEXT,
  confidence               TEXT NOT NULL,
  escalation_recommendation TEXT,
  missing_facts            TEXT NOT NULL,
  cited_policy_ids         TEXT NOT NULL,
  cited_evidence_ids       TEXT NOT NULL,
  retrieved_example_ids    TEXT NOT NULL,
  provider                 TEXT NOT NULL,
  model_version            TEXT NOT NULL,
  generated_at             TEXT NOT NULL,
  classification           TEXT NOT NULL,
  state                    TEXT NOT NULL,
  original_draft           TEXT,
  final_reply              TEXT,
  decision                 TEXT,
  updated_at               TEXT NOT NULL,
  PRIMARY KEY (tenant_id, draft_id),
  CONSTRAINT support_draft_tenant_shape CHECK (length(tenant_id) BETWEEN 1 AND 320),
  CONSTRAINT support_draft_id_shape CHECK (length(draft_id) BETWEEN 1 AND 160),
  CONSTRAINT support_draft_summary_shape CHECK (length(summary) BETWEEN 1 AND 12000),
  CONSTRAINT support_draft_body_shape CHECK (draft IS NULL OR length(draft) <= 5000),
  CONSTRAINT support_draft_state_domain CHECK (state IN ('ready', 'hold', 'unavailable', 'approved', 'rejected')),
  CONSTRAINT support_draft_decision_domain CHECK (decision IS NULL OR decision IN ('approved_unchanged', 'approved_edited', 'rejected')),
  CONSTRAINT support_draft_generated_shape CHECK (generated_at LIKE '____-__-__T__:__:__.___Z'),
  CONSTRAINT support_draft_updated_shape CHECK (updated_at LIKE '____-__-__T__:__:__.___Z')
) STRICT;

CREATE INDEX IF NOT EXISTS support_drafts_thread
  ON support_drafts (tenant_id, thread_id, generated_at);
