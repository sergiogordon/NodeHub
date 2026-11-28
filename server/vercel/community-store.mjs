import { randomUUID } from "node:crypto";

function parseJson(value, fallback) {
  if (typeof value !== "string" || !value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/**
 * Mask a license ID for reviewer/webhook display: 0x7fdd…ccf1.
 */
export function maskLicenseId(licenseId) {
  const raw = String(licenseId || "").trim();
  if (!raw) return "";
  if (raw.length <= 10) return raw;
  return `${raw.slice(0, 6)}…${raw.slice(-4)}`;
}

/**
 * Build a GrokBot approval card payload for a pending draft or open ticket.
 */
export function buildApprovalCardPayload({ event, tenantId, draft = null, ticket = null }) {
  const base = {
    version: 1,
    event,
    tenantId,
    createdAt: Date.now(),
  };
  if (draft) {
    return {
      ...base,
      draft: {
        draftId: draft.draftId,
        workflowRunId: draft.workflowRunId ?? null,
        hookToken: draft.hookToken ?? null,
        kind: draft.kind,
        maskedLicenseId: maskLicenseId(draft.licenseId),
        licenseAlias: draft.licenseAlias ?? null,
        conversationId: draft.conversationId ?? null,
        inboundPreview: draft.inboundPreview ?? null,
        body: draft.body,
        autoBody: draft.autoBody ?? null,
        flags: Array.isArray(draft.flags) ? draft.flags : [],
        modelId: draft.modelId ?? null,
        state: draft.state,
      },
    };
  }
  if (ticket) {
    return {
      ...base,
      ticket: {
        ticketId: ticket.ticketId,
        workflowRunId: ticket.workflowRunId ?? null,
        hookToken: ticket.hookToken ?? null,
        maskedLicenseId: maskLicenseId(ticket.licenseId),
        conversationId: ticket.conversationId ?? null,
        triggerCode: ticket.triggerCode,
        summary: ticket.summary,
        state: ticket.state,
      },
    };
  }
  return base;
}

/* ── Briefs (cm_briefs) ─────────────────────────────────────────── */

function mapBriefRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    tenantId: row.tenant_id,
    source: row.source,
    title: row.title,
    body: row.body,
    publishedAt: Number(row.published_at),
    syncedAt: Number(row.synced_at),
    revision: Number(row.revision),
    createdAt: Number(row.created_at),
  };
}

export async function upsertBrief(db, brief) {
  const now = Date.now();
  const id = brief.id || `brief_${randomUUID()}`;
  const publishedAt = Number(brief.publishedAt ?? now);
  const syncedAt = Number(brief.syncedAt ?? now);
  const revision = Number(brief.revision ?? 1);
  const createdAt = Number(brief.createdAt ?? now);

  await db
    .prepare(
      `INSERT INTO cm_briefs (id, tenant_id, source, title, body, published_at, synced_at, revision, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
       ON CONFLICT(id) DO UPDATE SET
         source = excluded.source,
         title = excluded.title,
         body = excluded.body,
         published_at = excluded.published_at,
         synced_at = excluded.synced_at,
         revision = cm_briefs.revision + 1`,
    )
    .bind(id, brief.tenantId, brief.source || "telegram", brief.title || "", brief.body || "", publishedAt, syncedAt, revision, createdAt)
    .run();

  const row = await db.prepare("SELECT * FROM cm_briefs WHERE id = ?1").bind(id).first();
  return mapBriefRow(row);
}

export async function getLatestBrief(db, tenantId) {
  const row = await db
    .prepare("SELECT * FROM cm_briefs WHERE tenant_id = ?1 ORDER BY published_at DESC, created_at DESC LIMIT 1")
    .bind(tenantId)
    .first();
  return mapBriefRow(row);
}

export async function listBriefs(db, tenantId, { limit = 20 } = {}) {
  const { results } = await db
    .prepare("SELECT * FROM cm_briefs WHERE tenant_id = ?1 ORDER BY published_at DESC, created_at DESC LIMIT ?2")
    .bind(tenantId, Math.max(1, Math.min(100, Number(limit) || 20)))
    .all();
  return (results ?? []).map(mapBriefRow);
}

/* ── Drafts (cm_drafts) ─────────────────────────────────────────── */

function mapDraftRow(row) {
  if (!row) return null;
  return {
    draftId: row.draft_id,
    tenantId: row.tenant_id,
    workflowRunId: row.workflow_run_id ?? null,
    hookToken: row.hook_token ?? null,
    kind: row.kind,
    licenseId: row.license_id ?? null,
    licenseAlias: row.license_alias ?? null,
    contactId: row.contact_id ?? null,
    conversationId: row.conversation_id ?? null,
    inboundMessageId: row.inbound_message_id ?? null,
    inboundPreview: row.inbound_preview ?? null,
    body: row.body,
    autoBody: row.auto_body ?? null,
    state: row.state,
    flags: parseJson(row.flags_json, []),
    context: parseJson(row.context_json, {}),
    modelId: row.model_id ?? null,
    generationId: row.generation_id ?? null,
    decisionSource: row.decision_source ?? null,
    decidedAt: row.decided_at != null ? Number(row.decided_at) : null,
    sentMessageId: row.sent_message_id ?? null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export async function createDraft(db, draft) {
  const now = Date.now();
  const draftId = draft.draftId || `draft_${randomUUID()}`;
  const state = draft.state || "pending";

  await db
    .prepare(
      `INSERT INTO cm_drafts (
        draft_id, tenant_id, workflow_run_id, hook_token, kind,
        license_id, license_alias, contact_id, conversation_id,
        inbound_message_id, inbound_preview, body, auto_body, state,
        flags_json, context_json, model_id, generation_id,
        decision_source, decided_at, sent_message_id, created_at, updated_at
      ) VALUES (
        ?1, ?2, ?3, ?4, ?5,
        ?6, ?7, ?8, ?9,
        ?10, ?11, ?12, ?13, ?14,
        ?15, ?16, ?17, ?18,
        ?19, ?20, ?21, ?22, ?23
      )`,
    )
    .bind(
      draftId,
      draft.tenantId,
      draft.workflowRunId ?? null,
      draft.hookToken ?? null,
      draft.kind,
      draft.licenseId ?? null,
      draft.licenseAlias ?? null,
      draft.contactId ?? null,
      draft.conversationId ?? null,
      draft.inboundMessageId ?? null,
      draft.inboundPreview ?? null,
      draft.body,
      draft.autoBody ?? null,
      state,
      JSON.stringify(draft.flags ?? []),
      JSON.stringify(draft.context ?? {}),
      draft.modelId ?? null,
      draft.generationId ?? null,
      draft.decisionSource ?? null,
      draft.decidedAt ?? null,
      draft.sentMessageId ?? null,
      draft.createdAt ?? now,
      draft.updatedAt ?? now,
    )
    .run();

  return getDraft(db, draft.tenantId, draftId);
}

export async function getDraft(db, tenantId, draftId) {
  const row = await db
    .prepare("SELECT * FROM cm_drafts WHERE tenant_id = ?1 AND draft_id = ?2")
    .bind(tenantId, draftId)
    .first();
  return mapDraftRow(row);
}

export async function getDraftByHookToken(db, tenantId, hookToken) {
  if (!tenantId) throw new Error("TENANT_ID_REQUIRED");
  const row = await db
    .prepare("SELECT * FROM cm_drafts WHERE tenant_id = ?1 AND hook_token = ?2 LIMIT 1")
    .bind(tenantId, hookToken)
    .first();
  return mapDraftRow(row);
}

export async function listDrafts(db, tenantId, { state = null, kind = null, limit = 50 } = {}) {
  const clauses = ["tenant_id = ?1"];
  const params = [tenantId];
  if (state) {
    params.push(state);
    clauses.push(`state = ?${params.length}`);
  }
  if (kind) {
    params.push(kind);
    clauses.push(`kind = ?${params.length}`);
  }
  params.push(Math.max(1, Math.min(200, Number(limit) || 50)));
  const sql = `SELECT * FROM cm_drafts WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT ?${params.length}`;
  const { results } = await db.prepare(sql).bind(...params).all();
  return (results ?? []).map(mapDraftRow);
}

export async function updateDraftDecision(db, tenantId, draftId, { state, body = null, decisionSource = null, sentMessageId = null, decidedAt = Date.now() }) {
  const now = Date.now();
  await db
    .prepare(
      `UPDATE cm_drafts
       SET state = ?3,
           body = COALESCE(?4, body),
           decision_source = COALESCE(?5, decision_source),
           sent_message_id = COALESCE(?6, sent_message_id),
           decided_at = COALESCE(?7, decided_at),
           updated_at = ?8
       WHERE tenant_id = ?1 AND draft_id = ?2`,
    )
    .bind(tenantId, draftId, state, body, decisionSource, sentMessageId, decidedAt, now)
    .run();

  return getDraft(db, tenantId, draftId);
}

/**
 * Atomic compare-and-set draft transition. Applies `patch` only when the draft is
 * still in one of `fromStates`; resolves to `true` when exactly one row changed.
 */
export async function transitionDraft(db, tenantId, draftId, fromStates, { state, body = null, decisionSource = null, sentMessageId = null, decidedAt = Date.now() }) {
  if (!tenantId) throw new Error("TENANT_ID_REQUIRED");
  const states = Array.isArray(fromStates) ? fromStates : [fromStates];
  const placeholders = states.map((_, i) => `?${i + 9}`).join(", ");
  const result = await db
    .prepare(
      `UPDATE cm_drafts
       SET state = ?3,
           body = COALESCE(?4, body),
           decision_source = COALESCE(?5, decision_source),
           sent_message_id = COALESCE(?6, sent_message_id),
           decided_at = COALESCE(?7, decided_at),
           updated_at = ?8
       WHERE tenant_id = ?1 AND draft_id = ?2 AND state IN (${placeholders})`,
    )
    .bind(tenantId, draftId, state, body, decisionSource, sentMessageId, decidedAt, Date.now(), ...states)
    .run();
  return result?.meta?.changes === 1;
}

/* ── Campaigns (cm_campaigns & cm_campaign_recipients) ──────────── */

function mapCampaignRow(row) {
  if (!row) return null;
  return {
    campaignId: row.campaign_id,
    tenantId: row.tenant_id,
    workflowRunId: row.workflow_run_id ?? null,
    title: row.title,
    segment: parseJson(row.segment_json, {}),
    copyMode: row.copy_mode,
    templateBody: row.template_body,
    state: row.state,
    totalCount: Number(row.total_count),
    sentCount: Number(row.sent_count),
    skippedCount: Number(row.skipped_count),
    failedCount: Number(row.failed_count),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapRecipientRow(row) {
  if (!row) return null;
  return {
    campaignId: row.campaign_id,
    tenantId: row.tenant_id,
    leaseId: row.lease_id,
    contactId: row.contact_id ?? null,
    licenseAlias: row.license_alias ?? null,
    body: row.body ?? null,
    state: row.state,
    messageId: row.message_id ?? null,
    error: row.error ?? null,
    updatedAt: Number(row.updated_at),
  };
}

export async function createCampaign(db, campaign) {
  const now = Date.now();
  const campaignId = campaign.campaignId || `camp_${randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO cm_campaigns (
        campaign_id, tenant_id, workflow_run_id, title, segment_json,
        copy_mode, template_body, state, total_count, sent_count,
        skipped_count, failed_count, created_at, updated_at
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
    )
    .bind(
      campaignId,
      campaign.tenantId,
      campaign.workflowRunId ?? null,
      campaign.title,
      JSON.stringify(campaign.segment ?? {}),
      campaign.copyMode || "reusable",
      campaign.templateBody || "",
      campaign.state || "draft",
      Number(campaign.totalCount ?? 0),
      Number(campaign.sentCount ?? 0),
      Number(campaign.skippedCount ?? 0),
      Number(campaign.failedCount ?? 0),
      campaign.createdAt ?? now,
      campaign.updatedAt ?? now,
    )
    .run();

  return getCampaign(db, campaign.tenantId, campaignId);
}

export async function getCampaign(db, tenantId, campaignId) {
  const row = await db
    .prepare("SELECT * FROM cm_campaigns WHERE tenant_id = ?1 AND campaign_id = ?2")
    .bind(tenantId, campaignId)
    .first();
  return mapCampaignRow(row);
}

export async function listCampaigns(db, tenantId, { state = null, limit = 50 } = {}) {
  const clauses = ["tenant_id = ?1"];
  const params = [tenantId];
  if (state) {
    params.push(state);
    clauses.push(`state = ?${params.length}`);
  }
  params.push(Math.max(1, Math.min(200, Number(limit) || 50)));
  const sql = `SELECT * FROM cm_campaigns WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT ?${params.length}`;
  const { results } = await db.prepare(sql).bind(...params).all();
  return (results ?? []).map(mapCampaignRow);
}

export async function updateCampaignState(db, tenantId, campaignId, patch = {}) {
  const now = Date.now();
  await db
    .prepare(
      `UPDATE cm_campaigns
       SET workflow_run_id = COALESCE(?3, workflow_run_id),
           state = COALESCE(?4, state),
           total_count = COALESCE(?5, total_count),
           sent_count = COALESCE(?6, sent_count),
           skipped_count = COALESCE(?7, skipped_count),
           failed_count = COALESCE(?8, failed_count),
           updated_at = ?9
       WHERE tenant_id = ?1 AND campaign_id = ?2`,
    )
    .bind(
      tenantId,
      campaignId,
      patch.workflowRunId ?? null,
      patch.state ?? null,
      patch.totalCount ?? null,
      patch.sentCount ?? null,
      patch.skippedCount ?? null,
      patch.failedCount ?? null,
      now,
    )
    .run();
  return getCampaign(db, tenantId, campaignId);
}

export async function upsertCampaignRecipients(db, campaignId, tenantId, recipients = []) {
  const now = Date.now();
  for (const r of recipients) {
    await db
      .prepare(
        `INSERT INTO cm_campaign_recipients (
          campaign_id, tenant_id, lease_id, contact_id, license_alias, body, state, message_id, error, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
        ON CONFLICT(campaign_id, lease_id) DO UPDATE SET
          contact_id = COALESCE(excluded.contact_id, cm_campaign_recipients.contact_id),
          license_alias = COALESCE(excluded.license_alias, cm_campaign_recipients.license_alias),
          body = COALESCE(excluded.body, cm_campaign_recipients.body),
          updated_at = excluded.updated_at`,
      )
      .bind(
        campaignId,
        tenantId,
        r.leaseId,
        r.contactId ?? null,
        r.licenseAlias ?? null,
        r.body ?? null,
        r.state || "pending",
        r.messageId ?? null,
        r.error ?? null,
        now,
      )
      .run();
  }
}

export async function listCampaignRecipients(db, tenantId, campaignId, { state = null, limit = 500 } = {}) {
  if (!tenantId) throw new Error("TENANT_ID_REQUIRED");
  const clauses = ["tenant_id = ?1", "campaign_id = ?2"];
  const params = [tenantId, campaignId];
  if (state) {
    params.push(state);
    clauses.push(`state = ?${params.length}`);
  }
  params.push(Math.max(1, Math.min(2000, Number(limit) || 500)));
  const sql = `SELECT * FROM cm_campaign_recipients WHERE ${clauses.join(" AND ")} ORDER BY updated_at ASC LIMIT ?${params.length}`;
  const { results } = await db.prepare(sql).bind(...params).all();
  return (results ?? []).map(mapRecipientRow);
}

export async function updateCampaignRecipient(db, tenantId, campaignId, leaseId, patch = {}) {
  if (!tenantId) throw new Error("TENANT_ID_REQUIRED");
  const now = Date.now();
  await db
    .prepare(
      `UPDATE cm_campaign_recipients
       SET state = COALESCE(?3, state),
           body = COALESCE(?4, body),
           message_id = COALESCE(?5, message_id),
           error = ?6,
           updated_at = ?7
       WHERE tenant_id = ?8 AND campaign_id = ?1 AND lease_id = ?2`,
    )
    .bind(
      campaignId,
      leaseId,
      patch.state ?? null,
      patch.body ?? null,
      patch.messageId ?? null,
      patch.error ?? null,
      now,
      tenantId,
    )
    .run();
}

/**
 * Atomically claim `pending` recipients (pending -> claimed) before any upstream
 * send. Returns only the recipients this caller won, so a retried step or a
 * concurrent worker can never send to the same lease twice.
 */
export async function claimCampaignRecipients(db, tenantId, campaignId, leaseIds = []) {
  if (!tenantId) throw new Error("TENANT_ID_REQUIRED");
  const claimed = [];
  const now = Date.now();
  for (const leaseId of leaseIds) {
    const result = await db
      .prepare(
        `UPDATE cm_campaign_recipients
         SET state = 'claimed', updated_at = ?4
         WHERE tenant_id = ?1 AND campaign_id = ?2 AND lease_id = ?3 AND state = 'pending'`,
      )
      .bind(tenantId, campaignId, leaseId, now)
      .run();
    if (result?.meta?.changes === 1) claimed.push(leaseId);
  }
  return claimed;
}

/**
 * Other-campaign context for delivery confirmation on `leaseIds`:
 *   - `overlappingLeaseIds`: leases that another campaign still holds `claimed`
 *     (an unresolved attempt), so a matching message cannot be attributed to this one;
 *   - `creditedMessageIds`: provider message ids already credited to a recipient row.
 */
export async function listOtherAttempts(db, tenantId, campaignId, leaseIds = []) {
  if (!tenantId) throw new Error("TENANT_ID_REQUIRED");
  if (leaseIds.length === 0) return { overlappingLeaseIds: [], creditedMessageIds: [] };
  const overlapping = new Set();
  const credited = new Set();
  for (let i = 0; i < leaseIds.length; i += 200) {
    const slice = leaseIds.slice(i, i + 200);
    const placeholders = slice.map((_, n) => `?${n + 3}`).join(", ");
    const { results } = await db
      .prepare(
        `SELECT lease_id, state, message_id FROM cm_campaign_recipients
         WHERE tenant_id = ?1 AND campaign_id != ?2 AND lease_id IN (${placeholders})
           AND state IN ('claimed', 'sent')`,
      )
      .bind(tenantId, campaignId, ...slice)
      .all();
    for (const row of results ?? []) {
      if (row.state === "claimed") overlapping.add(row.lease_id);
      if (row.message_id) credited.add(row.message_id);
    }
  }
  // Also exclude message ids credited within this campaign.
  const { results: own } = await db
    .prepare(`SELECT message_id FROM cm_campaign_recipients WHERE tenant_id = ?1 AND campaign_id = ?2 AND message_id IS NOT NULL`)
    .bind(tenantId, campaignId)
    .all();
  for (const row of own ?? []) credited.add(row.message_id);
  return { overlappingLeaseIds: [...overlapping], creditedMessageIds: [...credited] };
}

/** Return claimed recipients to `pending` (only when nothing was sent, e.g. 429). */
export async function releaseCampaignRecipients(db, tenantId, campaignId, leaseIds = []) {
  if (!tenantId) throw new Error("TENANT_ID_REQUIRED");
  for (const leaseId of leaseIds) {
    await db
      .prepare(
        `UPDATE cm_campaign_recipients
         SET state = 'pending', error = NULL, updated_at = ?4
         WHERE tenant_id = ?1 AND campaign_id = ?2 AND lease_id = ?3 AND state = 'claimed'`,
      )
      .bind(tenantId, campaignId, leaseId, Date.now())
      .run();
  }
}

/* ── Tickets (cm_tickets) ───────────────────────────────────────── */

function mapTicketRow(row) {
  if (!row) return null;
  return {
    ticketId: row.ticket_id,
    tenantId: row.tenant_id,
    workflowRunId: row.workflow_run_id ?? null,
    hookToken: row.hook_token ?? null,
    licenseId: row.license_id ?? null,
    contactId: row.contact_id ?? null,
    conversationId: row.conversation_id ?? null,
    triggerCode: row.trigger_code,
    summary: row.summary,
    evidence: parseJson(row.evidence_json, {}),
    state: row.state,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export async function createTicket(db, ticket) {
  const now = Date.now();
  const ticketId = ticket.ticketId || `tkt_${randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO cm_tickets (
        ticket_id, tenant_id, workflow_run_id, hook_token, license_id,
        contact_id, conversation_id, trigger_code, summary, evidence_json,
        state, created_at, updated_at
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
    )
    .bind(
      ticketId,
      ticket.tenantId,
      ticket.workflowRunId ?? null,
      ticket.hookToken ?? null,
      ticket.licenseId ?? null,
      ticket.contactId ?? null,
      ticket.conversationId ?? null,
      ticket.triggerCode,
      ticket.summary,
      JSON.stringify(ticket.evidence ?? {}),
      ticket.state || "open",
      ticket.createdAt ?? now,
      ticket.updatedAt ?? now,
    )
    .run();
  return getTicket(db, ticket.tenantId, ticketId);
}

export async function getTicket(db, tenantId, ticketId) {
  const row = await db
    .prepare("SELECT * FROM cm_tickets WHERE tenant_id = ?1 AND ticket_id = ?2")
    .bind(tenantId, ticketId)
    .first();
  return mapTicketRow(row);
}

export async function listTickets(db, tenantId, { state = null, limit = 50 } = {}) {
  const clauses = ["tenant_id = ?1"];
  const params = [tenantId];
  if (state) {
    params.push(state);
    clauses.push(`state = ?${params.length}`);
  }
  params.push(Math.max(1, Math.min(200, Number(limit) || 50)));
  const sql = `SELECT * FROM cm_tickets WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT ?${params.length}`;
  const { results } = await db.prepare(sql).bind(...params).all();
  return (results ?? []).map(mapTicketRow);
}

export async function updateTicketState(db, tenantId, ticketId, { state, summary = null, evidence = null }) {
  const now = Date.now();
  await db
    .prepare(
      `UPDATE cm_tickets
       SET state = ?3,
           summary = COALESCE(?4, summary),
           evidence_json = COALESCE(?5, evidence_json),
           updated_at = ?6
       WHERE tenant_id = ?1 AND ticket_id = ?2`,
    )
    .bind(
      tenantId,
      ticketId,
      state,
      summary,
      evidence != null ? JSON.stringify(evidence) : null,
      now,
    )
    .run();
  return getTicket(db, tenantId, ticketId);
}

/* ── Webhooks (cm_webhooks) ─────────────────────────────────────── */

function mapWebhookRow(row) {
  if (!row) return null;
  return {
    tenantId: row.tenant_id,
    webhookUrl: row.webhook_url,
    enabled: Number(row.enabled) === 1,
    events: parseJson(row.events_json, ["draft.pending", "ticket.open"]),
    updatedAt: Number(row.updated_at),
  };
}

export async function getWebhookConfig(db, tenantId) {
  const row = await db
    .prepare("SELECT * FROM cm_webhooks WHERE tenant_id = ?1")
    .bind(tenantId)
    .first();
  return mapWebhookRow(row);
}

export async function upsertWebhookConfig(db, tenantId, { webhookUrl, enabled = true, events = ["draft.pending", "ticket.open"] }) {
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO cm_webhooks (tenant_id, webhook_url, enabled, events_json, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(tenant_id) DO UPDATE SET
         webhook_url = excluded.webhook_url,
         enabled = excluded.enabled,
         events_json = excluded.events_json,
         updated_at = excluded.updated_at`,
    )
    .bind(tenantId, webhookUrl, enabled ? 1 : 0, JSON.stringify(events), now)
    .run();
  return getWebhookConfig(db, tenantId);
}

/* ── Autonomy Settings (cm_autonomy_settings) ───────────────────── */

const AUTONOMY_MODES = new Set(["review", "guardrailed", "autopilot"]);
const BROADCAST_MODES = new Set(["review", "confirm"]);

function defaultAutonomySettings(tenantId) {
  return {
    tenantId,
    welcomesMode: "review",
    checkinsMode: "review",
    repliesMode: "review",
    broadcastsMode: "review",
    dailyAutoCap: 25,
    updatedAt: null,
  };
}

function mapAutonomyRow(row, tenantId) {
  if (!row) return defaultAutonomySettings(tenantId);
  return {
    tenantId: row.tenant_id,
    welcomesMode: AUTONOMY_MODES.has(row.welcomes_mode) ? row.welcomes_mode : "review",
    checkinsMode: AUTONOMY_MODES.has(row.checkins_mode) ? row.checkins_mode : "review",
    repliesMode: AUTONOMY_MODES.has(row.replies_mode) ? row.replies_mode : "review",
    broadcastsMode: BROADCAST_MODES.has(row.broadcasts_mode) ? row.broadcasts_mode : "review",
    dailyAutoCap: Number.isFinite(Number(row.daily_auto_cap)) ? Math.max(0, Number(row.daily_auto_cap)) : 25,
    updatedAt: row.updated_at != null ? Number(row.updated_at) : null,
  };
}

/**
 * Load per-category autonomy settings for a tenant, defaulting strictly to 'review'.
 */
export async function getAutonomySettings(db, tenantId) {
  const row = await db
    .prepare("SELECT * FROM cm_autonomy_settings WHERE tenant_id = ?1")
    .bind(tenantId)
    .first();
  return mapAutonomyRow(row, tenantId);
}

/**
 * Update per-category autonomy settings for a tenant.
 */
export async function upsertAutonomySettings(db, tenantId, patch = {}) {
  const current = await getAutonomySettings(db, tenantId);

  const normalizeMode = (value, allowed, fallback, field) => {
    if (value === undefined || value === null) return fallback;
    const str = String(value).trim();
    if (!allowed.has(str)) {
      throw new Error(`INVALID_AUTONOMY_MODE:${field}:${str}`);
    }
    return str;
  };

  if (patch.broadcastsMode === "autopilot") {
    throw new Error("BROADCAST_AUTOPILOT_FORBIDDEN");
  }

  const welcomesMode = normalizeMode(patch.welcomesMode, AUTONOMY_MODES, current.welcomesMode, "welcomesMode");
  const checkinsMode = normalizeMode(patch.checkinsMode, AUTONOMY_MODES, current.checkinsMode, "checkinsMode");
  const repliesMode = normalizeMode(patch.repliesMode, AUTONOMY_MODES, current.repliesMode, "repliesMode");
  const broadcastsMode = normalizeMode(patch.broadcastsMode, BROADCAST_MODES, current.broadcastsMode, "broadcastsMode");

  let dailyAutoCap = current.dailyAutoCap;
  if (patch.dailyAutoCap !== undefined && patch.dailyAutoCap !== null) {
    const parsedCap = Number(patch.dailyAutoCap);
    if (!Number.isFinite(parsedCap) || parsedCap < 0) {
      throw new Error("INVALID_DAILY_AUTO_CAP");
    }
    dailyAutoCap = Math.max(0, Math.min(500, Math.trunc(parsedCap)));
  }

  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO cm_autonomy_settings (
        tenant_id, welcomes_mode, checkins_mode, replies_mode, broadcasts_mode, daily_auto_cap, updated_at
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
      ON CONFLICT(tenant_id) DO UPDATE SET
        welcomes_mode = excluded.welcomes_mode,
        checkins_mode = excluded.checkins_mode,
        replies_mode = excluded.replies_mode,
        broadcasts_mode = excluded.broadcasts_mode,
        daily_auto_cap = excluded.daily_auto_cap,
        updated_at = excluded.updated_at`,
    )
    .bind(tenantId, welcomesMode, checkinsMode, repliesMode, broadcastsMode, dailyAutoCap, now)
    .run();

  return getAutonomySettings(db, tenantId);
}

/**
 * Count guardrailed auto-sent drafts for a tenant in the current UTC day.
 */
export async function countTodayAutoSentDrafts(db, tenantId, now = Date.now()) {
  const startOfUtcDay = now - (now % 86_400_000);
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM cm_drafts
       WHERE tenant_id = ?1
         AND decision_source = 'guardrailed_auto'
         AND state = 'sent'
         AND created_at >= ?2`,
    )
    .bind(tenantId, startOfUtcDay)
    .first();
  return Number(row?.n ?? 0);
}

/* ── ULO Directory & Notes (cm_ulo_notes + rollup) ──────────────── */

function ensureDirectoryEntry(map, key) {
  let entry = map.get(key);
  if (!entry) {
    entry = {
      contactId: key,
      licenseId: null,
      licenseAlias: null,
      conversationId: null,
      note: "",
      tags: [],
      draftCount: 0,
      sentCount: 0,
      pendingDraftCount: 0,
      openTicketCount: 0,
      resolvedTicketCount: 0,
      lastDraftAt: null,
      lastSentAt: null,
      lastActivityAt: null,
      hasContactRecord: false,
    };
    map.set(key, entry);
  }
  return entry;
}

function maxTimestamp(a, b) {
  if (a == null) return b ?? null;
  if (b == null) return a;
  return Math.max(a, b);
}

/**
 * Upsert operator note and tags for a ULO contact in `cm_ulo_notes`.
 */
export async function upsertUloNote(db, tenantId, contactId, { note = "", tags = [] } = {}) {
  const normalizedContactId = String(contactId || "").trim();
  if (!normalizedContactId) {
    throw new Error("CONTACT_ID_REQUIRED");
  }
  const normalizedNote = typeof note === "string" ? note : String(note ?? "");
  const normalizedTags = Array.isArray(tags)
    ? [...new Set(tags.map((t) => String(t ?? "").trim()).filter(Boolean))].slice(0, 20)
    : [];
  const now = Date.now();

  await db
    .prepare(
      `INSERT INTO cm_ulo_notes (tenant_id, contact_id, note, tags_json, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(tenant_id, contact_id) DO UPDATE SET
         note = excluded.note,
         tags_json = excluded.tags_json,
         updated_at = excluded.updated_at`,
    )
    .bind(tenantId, normalizedContactId, normalizedNote, JSON.stringify(normalizedTags), now)
    .run();

  return {
    tenantId,
    contactId: normalizedContactId,
    note: normalizedNote,
    tags: normalizedTags,
    updatedAt: now,
  };
}

/**
 * Roll up ULO directory entries across `cm_drafts`, `cm_tickets`, `cm_ulo_notes`,
 * and `community_records` (`kind = 'contact'`).
 */
export async function listUloDirectory(db, tenantId, { search = "", limit = 100 } = {}) {
  const entries = new Map();

  const { results: draftRows } = await db
    .prepare(
      `SELECT contact_id, license_id, license_alias, conversation_id, state, created_at, updated_at, decided_at
       FROM cm_drafts
       WHERE tenant_id = ?1
       ORDER BY created_at DESC`,
    )
    .bind(tenantId)
    .all();

  for (const row of draftRows ?? []) {
    const key = row.contact_id || row.license_id || row.conversation_id;
    if (!key) continue;
    const entry = ensureDirectoryEntry(entries, key);
    if (!entry.licenseId && row.license_id) entry.licenseId = row.license_id;
    if (!entry.licenseAlias && row.license_alias) entry.licenseAlias = row.license_alias;
    if (!entry.conversationId && row.conversation_id) entry.conversationId = row.conversation_id;

    entry.draftCount += 1;
    if (row.state === "sent") {
      entry.sentCount += 1;
      const sentTs = Number(row.decided_at ?? row.updated_at ?? row.created_at);
      entry.lastSentAt = maxTimestamp(entry.lastSentAt, sentTs);
    } else if (row.state === "pending") {
      entry.pendingDraftCount += 1;
    }
    const createdTs = Number(row.created_at);
    const updatedTs = Number(row.updated_at ?? row.created_at);
    entry.lastDraftAt = maxTimestamp(entry.lastDraftAt, createdTs);
    entry.lastActivityAt = maxTimestamp(entry.lastActivityAt, updatedTs);
  }

  const { results: ticketRows } = await db
    .prepare(
      `SELECT contact_id, license_id, conversation_id, state, created_at, updated_at
       FROM cm_tickets
       WHERE tenant_id = ?1
       ORDER BY created_at DESC`,
    )
    .bind(tenantId)
    .all();

  for (const row of ticketRows ?? []) {
    const key = row.contact_id || row.license_id || row.conversation_id;
    if (!key) continue;
    const entry = ensureDirectoryEntry(entries, key);
    if (!entry.licenseId && row.license_id) entry.licenseId = row.license_id;
    if (!entry.conversationId && row.conversation_id) entry.conversationId = row.conversation_id;
    if (row.state === "open") {
      entry.openTicketCount += 1;
    } else if (row.state === "resolved" || row.state === "handed_back") {
      entry.resolvedTicketCount += 1;
    }
    entry.lastActivityAt = maxTimestamp(entry.lastActivityAt, Number(row.updated_at ?? row.created_at));
  }

  const { results: noteRows } = await db
    .prepare(
      `SELECT contact_id, note, tags_json, updated_at
       FROM cm_ulo_notes
       WHERE tenant_id = ?1`,
    )
    .bind(tenantId)
    .all();

  for (const row of noteRows ?? []) {
    if (!row.contact_id) continue;
    const entry = ensureDirectoryEntry(entries, row.contact_id);
    entry.note = row.note ?? "";
    entry.tags = parseJson(row.tags_json, []);
    entry.lastActivityAt = maxTimestamp(entry.lastActivityAt, Number(row.updated_at));
  }

  // `community_records` may be absent in isolated schema tests and its payload may be encrypted.
  try {
    const { results: contactRows } = await db
      .prepare(
        `SELECT record_key, updated_at, payload
         FROM community_records
         WHERE tenant_id = ?1 AND kind = 'contact'`,
      )
      .bind(tenantId)
      .all();

    for (const row of contactRows ?? []) {
      if (!row.record_key) continue;
      const entry = ensureDirectoryEntry(entries, row.record_key);
      entry.hasContactRecord = true;
      entry.lastActivityAt = maxTimestamp(entry.lastActivityAt, Number(row.updated_at));
      if (typeof row.payload === "string" && row.payload.trim().startsWith("{")) {
        const parsed = parseJson(row.payload, null);
        if (parsed && typeof parsed === "object") {
          if (!entry.licenseId && typeof parsed.licenseId === "string") entry.licenseId = parsed.licenseId;
          if (!entry.licenseAlias && typeof parsed.licenseAlias === "string") entry.licenseAlias = parsed.licenseAlias;
          if (!entry.conversationId && typeof parsed.conversationId === "string") entry.conversationId = parsed.conversationId;
        }
      }
    }
  } catch {
    // Ignore when community_records is unavailable.
  }

  const query = String(search || "").trim().toLowerCase();
  let list = [...entries.values()];
  if (query) {
    list = list.filter((item) => {
      const haystack = [
        item.contactId,
        item.licenseId ?? "",
        item.licenseAlias ?? "",
        item.note,
        item.tags.join(" "),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(query);
    });
  }

  list.sort((a, b) => {
    const ta = a.lastActivityAt ?? -1;
    const tb = b.lastActivityAt ?? -1;
    if (ta !== tb) return tb - ta;
    return a.contactId.localeCompare(b.contactId);
  });

  const maxItems = Math.max(1, Math.min(500, Number(limit) || 100));
  return list.slice(0, maxItems);
}

/* ── Analytics (cm_drafts + cm_campaigns + cm_tickets) ──────────── */

/**
 * Compute Community Manager analytics over the trailing `days` window.
 */
export async function getCommunityAnalytics(db, tenantId, { days = 30 } = {}) {
  const clampedDays = Math.max(1, Math.min(365, Math.trunc(Number(days) || 30)));
  const cutoff = Date.now() - clampedDays * 86_400_000;

  const { results: draftRows } = await db
    .prepare(
      `SELECT kind, state, body, auto_body, model_id, decision_source
       FROM cm_drafts
       WHERE tenant_id = ?1 AND created_at >= ?2`,
    )
    .bind(tenantId, cutoff)
    .all();

  let totalDrafts = 0;
  let pendingDrafts = 0;
  let sentDrafts = 0;
  let rejectedDrafts = 0;
  let editedDrafts = 0;
  let guardrailedAutoSent = 0;
  let inboundTotal = 0;
  let inboundSent = 0;
  const byKind = {};
  const byDecisionSource = {};
  const modelStats = new Map();

  for (const row of draftRows ?? []) {
    totalDrafts += 1;
    const kind = row.kind || "unknown";
    byKind[kind] = (byKind[kind] ?? 0) + 1;

    if (row.decision_source) {
      byDecisionSource[row.decision_source] = (byDecisionSource[row.decision_source] ?? 0) + 1;
    }

    if (row.state === "pending") pendingDrafts += 1;
    if (row.state === "sent") sentDrafts += 1;
    if (row.state === "rejected") rejectedDrafts += 1;

    const wasEdited =
      row.state === "edited" ||
      (row.state === "sent" && row.auto_body != null && row.body !== row.auto_body);
    if (wasEdited) editedDrafts += 1;

    if (row.state === "sent" && row.decision_source === "guardrailed_auto") {
      guardrailedAutoSent += 1;
    }

    if (kind === "inbound_reply") {
      inboundTotal += 1;
      if (row.state === "sent") inboundSent += 1;
    }

    if (row.model_id) {
      const existing = modelStats.get(row.model_id) ?? { modelId: row.model_id, count: 0, sentCount: 0 };
      existing.count += 1;
      if (row.state === "sent") existing.sentCount += 1;
      modelStats.set(row.model_id, existing);
    }
  }

  const { results: ticketRows } = await db
    .prepare(
      `SELECT state
       FROM cm_tickets
       WHERE tenant_id = ?1 AND created_at >= ?2`,
    )
    .bind(tenantId, cutoff)
    .all();

  let totalTickets = 0;
  let openTickets = 0;
  let resolvedTickets = 0;
  for (const row of ticketRows ?? []) {
    totalTickets += 1;
    if (row.state === "open") openTickets += 1;
    else if (row.state === "resolved" || row.state === "handed_back") resolvedTickets += 1;
  }

  const { results: campaignRows } = await db
    .prepare(
      `SELECT state, total_count, sent_count, skipped_count, failed_count
       FROM cm_campaigns
       WHERE tenant_id = ?1 AND created_at >= ?2`,
    )
    .bind(tenantId, cutoff)
    .all();

  let totalCampaigns = 0;
  let completedCampaigns = 0;
  const campaignDelivery = { totalCount: 0, sentCount: 0, skippedCount: 0, failedCount: 0 };
  for (const row of campaignRows ?? []) {
    totalCampaigns += 1;
    if (row.state === "completed") completedCampaigns += 1;
    campaignDelivery.totalCount += Number(row.total_count ?? 0);
    campaignDelivery.sentCount += Number(row.sent_count ?? 0);
    campaignDelivery.skippedCount += Number(row.skipped_count ?? 0);
    campaignDelivery.failedCount += Number(row.failed_count ?? 0);
  }

  const byModel = [...modelStats.values()].sort((a, b) => b.count - a.count);

  return {
    days: clampedDays,
    drafts: {
      total: totalDrafts,
      pending: pendingDrafts,
      sent: sentDrafts,
      rejected: rejectedDrafts,
      edited: editedDrafts,
      guardrailedAutoSent,
      editRate: sentDrafts > 0 ? Number((editedDrafts / sentDrafts).toFixed(4)) : 0,
      replyRate: inboundTotal > 0 ? Number((inboundSent / inboundTotal).toFixed(4)) : 0,
      byKind,
      byDecisionSource,
    },
    tickets: {
      total: totalTickets,
      open: openTickets,
      resolved: resolvedTickets,
    },
    campaigns: {
      total: totalCampaigns,
      completed: completedCampaigns,
      delivery: campaignDelivery,
    },
    aiUsage: {
      totalGenerations: byModel.reduce((sum, item) => sum + item.count, 0),
      byModel,
    },
  };
}
