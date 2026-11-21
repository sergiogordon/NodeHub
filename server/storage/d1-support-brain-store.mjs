import { isOwnerManualRun, assertProductionRun } from '../owner-manual-run-boundary.mjs';
/**
 * D1 persistence for the support brain.
 *
 * The application-facing store stays synchronous in the in-memory profile;
 * this adapter mirrors mutations and lets the request boundary's storage
 * registry await `hydrate()`/`flush()`.  Only bounded, redacted context is
 * persisted. Provider credentials and model keys never enter these tables.
 */
import { createInMemorySupportBrainStore } from "../support-brain.mjs";
import { parseStorageKey, deriveStorageKey, sealString, openString } from "./cloudflare-crypto.mjs";
import { createRekeyTarget, rekeyMethods } from "./d1-rekey.mjs";
import { SUPPORT_PILOT, supportPilotForTenant } from "../support-pilot-budget.mjs";

// A run still in progress is completed with a compare-and-set on its stored
// envelope (`RUN_COMPLETE`, and the owner-manual adapter's complete/feedback).
// Rewriting that envelope under the request would make the completion miss,
// so a recent in-progress run is deferred to a later re-key run; its own
// completion is written as v2 anyway. One that has sat for longer than this is
// abandoned and is re-keyed like any other row.
const REKEY_IN_PROGRESS_GRACE_MS = 15 * 60_000;

const POLICY_SELECT = "SELECT tenant_id, policy_id, version, category, effective_at, supersedes, authority, customer_safe, content, created_at, updated_at FROM support_policy_entries ORDER BY tenant_id, category, effective_at DESC, policy_id";
const CONTEXT_SELECT = "SELECT tenant_id, thread_id, conversation_id, license_id, participant_identity, recent_messages, durable_summary, unresolved_issue, previous_guidance, support_ticket_number, last_operator_response, latest_inbound_message_id, latest_inbound_at, last_processed_message_id, updated_at FROM support_thread_contexts ORDER BY tenant_id, updated_at DESC";
const EXAMPLE_SELECT = "SELECT tenant_id, example_id, intent, issue_shape, customer_tone, escalation_state, source_conversation_id, approved_reply, ai_edited, edit_distance, policy_version, sent_at, created_at FROM support_reply_examples ORDER BY tenant_id, created_at DESC";
const DRAFT_SELECT = "SELECT tenant_id, draft_id, thread_id, input_message_id, intent, summary, draft, confidence, escalation_recommendation, missing_facts, cited_policy_ids, cited_evidence_ids, retrieved_example_ids, provider, model_version, generated_at, classification, state, original_draft, final_reply, decision, safety_decision, updated_at FROM support_drafts ORDER BY tenant_id, updated_at DESC";
const RUN_COLUMNS = "tenant_id, run_id, scope_id, idempotency_key, conversation_id, license_id, payload, created_at, updated_at";
const RUN_SELECT = `SELECT ${RUN_COLUMNS} FROM support_runs WHERE scope_id NOT LIKE 'community-budget-%' ORDER BY tenant_id, updated_at DESC`;
const RUN_BY_ID = `SELECT ${RUN_COLUMNS} FROM support_runs WHERE tenant_id = ? AND run_id = ? AND scope_id NOT LIKE 'community-budget-%'`;
const RUN_BY_KEY = `SELECT ${RUN_COLUMNS} FROM support_runs WHERE tenant_id = ? AND scope_id = ? AND idempotency_key = ? AND scope_id NOT LIKE 'community-budget-%'`;
const RUN_COUNT = "SELECT COUNT(*) AS count FROM support_runs WHERE tenant_id = ?";
const RUN_COMPLETE = "UPDATE support_runs SET payload = ?, updated_at = ? WHERE tenant_id = ? AND run_id = ? AND payload = ?";

const POLICY_UPSERT = `INSERT INTO support_policy_entries (tenant_id, policy_id, version, category, effective_at, supersedes, authority, customer_safe, content, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(tenant_id, policy_id, version) DO UPDATE SET category = excluded.category, effective_at = excluded.effective_at, supersedes = excluded.supersedes, authority = excluded.authority, customer_safe = excluded.customer_safe, content = excluded.content, updated_at = excluded.updated_at`;
const CONTEXT_UPSERT = `INSERT INTO support_thread_contexts (tenant_id, thread_id, conversation_id, license_id, participant_identity, recent_messages, durable_summary, unresolved_issue, previous_guidance, support_ticket_number, last_operator_response, latest_inbound_message_id, latest_inbound_at, last_processed_message_id, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(tenant_id, thread_id) DO UPDATE SET conversation_id = excluded.conversation_id, license_id = excluded.license_id, participant_identity = excluded.participant_identity, recent_messages = excluded.recent_messages, durable_summary = excluded.durable_summary, unresolved_issue = excluded.unresolved_issue, previous_guidance = excluded.previous_guidance, support_ticket_number = excluded.support_ticket_number, last_operator_response = excluded.last_operator_response, latest_inbound_message_id = excluded.latest_inbound_message_id, latest_inbound_at = excluded.latest_inbound_at, last_processed_message_id = excluded.last_processed_message_id, updated_at = excluded.updated_at`;
const EXAMPLE_UPSERT = `INSERT INTO support_reply_examples (tenant_id, example_id, intent, issue_shape, customer_tone, escalation_state, source_conversation_id, approved_reply, ai_edited, edit_distance, policy_version, sent_at, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(tenant_id, example_id) DO UPDATE SET intent = excluded.intent, issue_shape = excluded.issue_shape, customer_tone = excluded.customer_tone, escalation_state = excluded.escalation_state, source_conversation_id = excluded.source_conversation_id, approved_reply = excluded.approved_reply, ai_edited = excluded.ai_edited, edit_distance = excluded.edit_distance, policy_version = excluded.policy_version, sent_at = excluded.sent_at`;
const DRAFT_UPSERT = `INSERT INTO support_drafts (tenant_id, draft_id, thread_id, input_message_id, intent, summary, draft, confidence, escalation_recommendation, missing_facts, cited_policy_ids, cited_evidence_ids, retrieved_example_ids, provider, model_version, generated_at, classification, state, original_draft, final_reply, decision, safety_decision, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(tenant_id, draft_id) DO UPDATE SET thread_id = excluded.thread_id, input_message_id = excluded.input_message_id, intent = excluded.intent, summary = excluded.summary, draft = excluded.draft, confidence = excluded.confidence, escalation_recommendation = excluded.escalation_recommendation, missing_facts = excluded.missing_facts, cited_policy_ids = excluded.cited_policy_ids, cited_evidence_ids = excluded.cited_evidence_ids, retrieved_example_ids = excluded.retrieved_example_ids, provider = excluded.provider, model_version = excluded.model_version, generated_at = excluded.generated_at, classification = excluded.classification, state = excluded.state, original_draft = excluded.original_draft, final_reply = excluded.final_reply, decision = excluded.decision, safety_decision = excluded.safety_decision, updated_at = excluded.updated_at`;
const RUN_UPSERT = `INSERT INTO support_runs (tenant_id, run_id, scope_id, idempotency_key, conversation_id, license_id, payload, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(tenant_id, run_id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at WHERE support_runs.idempotency_key NOT LIKE 'owner-manual-v1:%' AND support_runs.scope_id NOT LIKE 'community-budget-%'`;
const RUN_CLAIM = `INSERT INTO support_runs (tenant_id, run_id, scope_id, idempotency_key, conversation_id, license_id, payload, created_at, updated_at)
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
  WHERE (SELECT COUNT(*) FROM support_runs WHERE tenant_id = ? AND created_at >= ? AND created_at < ?) < ?
  AND (SELECT COUNT(*) FROM support_runs WHERE tenant_id = ?) < ?
  ON CONFLICT(tenant_id, scope_id, idempotency_key) DO NOTHING`;

function rowsOf(result) {
  if (!result || !Array.isArray(result.results)) throw new Error("SUPPORT_BRAIN_STORAGE_INVALID");
  return result.results;
}

function json(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed;
  } catch {
    if (fallback !== undefined) return fallback;
    throw new Error("SUPPORT_BRAIN_STORAGE_INVALID");
  }
}

function policyFromRow(row) {
  return {
    tenantId: row.tenant_id,
    policyId: row.policy_id,
    version: row.version,
    category: row.category,
    effectiveAt: row.effective_at,
    supersedes: row.supersedes ?? null,
    authority: row.authority,
    customerSafe: row.customer_safe === 1,
    content: row.content,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function contextFromRow(row) {
  return {
    tenantId: row.tenant_id,
    threadId: row.thread_id,
    conversationId: row.conversation_id ?? null,
    licenseId: row.license_id ?? null,
    participantIdentity: row.participant_identity ?? null,
    recentMessages: json(row.recent_messages),
    durableSummary: json(row.durable_summary),
    unresolvedIssue: row.unresolved_issue ?? null,
    previousGuidance: row.previous_guidance ?? null,
    supportTicketNumber: row.support_ticket_number ?? null,
    lastOperatorResponse: row.last_operator_response ?? null,
    latestInboundMessageId: row.latest_inbound_message_id ?? null,
    latestInboundAt: row.latest_inbound_at ?? null,
    lastProcessedMessageId: row.last_processed_message_id ?? null,
    updatedAt: row.updated_at,
  };
}

function exampleFromRow(row) {
  return {
    tenantId: row.tenant_id,
    exampleId: row.example_id,
    intent: row.intent,
    issueShape: row.issue_shape ?? null,
    customerTone: row.customer_tone ?? null,
    escalationState: row.escalation_state ?? null,
    sourceConversationId: row.source_conversation_id ?? null,
    approvedReply: row.approved_reply,
    aiEdited: row.ai_edited === 1,
    editDistance: row.edit_distance ?? null,
    policyVersion: row.policy_version ?? null,
    sentAt: row.sent_at ?? null,
    createdAt: row.created_at,
  };
}

function draftFromRow(row) {
  return {
    tenantId: row.tenant_id,
    draftId: row.draft_id,
    threadId: row.thread_id,
    inputMessageId: row.input_message_id ?? null,
    intent: row.intent,
    summary: row.summary,
    draft: row.draft ?? null,
    confidence: row.confidence,
    escalationRecommendation: json(row.escalation_recommendation, null),
    missingFacts: json(row.missing_facts, []),
    citedPolicyIds: json(row.cited_policy_ids, []),
    citedEvidenceIds: json(row.cited_evidence_ids, []),
    retrievedExampleIds: json(row.retrieved_example_ids, []),
    provider: row.provider,
    modelVersion: row.model_version,
    generatedAt: row.generated_at,
    classification: json(row.classification, {}),
    state: row.state,
    originalDraft: row.original_draft ?? null,
    finalReply: row.final_reply ?? null,
    decision: row.decision ?? null,
    safetyDecision: json(row.safety_decision, null),
    updatedAt: row.updated_at,
  };
}

function policyParams(value) {
  return [value.tenantId, value.policyId, value.version, value.category, value.effectiveAt, value.supersedes ?? null, value.authority, value.customerSafe ? 1 : 0, value.content, value.createdAt, value.updatedAt];
}

function contextParams(value) {
  return [value.tenantId, value.threadId, value.conversationId ?? null, value.licenseId ?? null, value.participantIdentity ?? null, JSON.stringify(value.recentMessages ?? []), JSON.stringify(value.durableSummary ?? {}), value.unresolvedIssue ?? null, value.previousGuidance ?? null, value.supportTicketNumber ?? null, value.lastOperatorResponse ?? null, value.latestInboundMessageId ?? null, value.latestInboundAt ?? null, value.lastProcessedMessageId ?? null, value.updatedAt];
}

function exampleParams(value) {
  return [value.tenantId, value.exampleId, value.intent, value.issueShape ?? null, value.customerTone ?? null, value.escalationState ?? null, value.sourceConversationId ?? null, value.approvedReply, value.aiEdited ? 1 : 0, value.editDistance ?? null, value.policyVersion ?? null, value.sentAt ?? null, value.createdAt];
}

function draftParams(value) {
  return [value.tenantId, value.draftId, value.threadId, value.inputMessageId ?? null, value.intent, value.summary, value.draft ?? null, value.confidence, JSON.stringify(value.escalationRecommendation ?? null), JSON.stringify(value.missingFacts ?? []), JSON.stringify(value.citedPolicyIds ?? []), JSON.stringify(value.citedEvidenceIds ?? []), JSON.stringify(value.retrievedExampleIds ?? []), value.provider, value.modelVersion, value.generatedAt, JSON.stringify(value.classification ?? {}), value.state, value.originalDraft ?? null, value.finalReply ?? null, value.decision ?? null, JSON.stringify(value.safetyDecision ?? null), value.updatedAt];
}

function runParams(value) {
  if (value?.purpose === 'community_generation' || value?.scopeId?.startsWith('community-budget-')) throw new Error('SUPPORT_RUN_NOT_FOUND');
  const payload = JSON.stringify(value);
  // Match the shared envelope's UTF-8 limit before mutating memory or its queue.
  if (typeof payload !== "string" || new TextEncoder().encode(payload).byteLength > 64 * 1024) throw new Error("SUPPORT_RUN_STORAGE_CAPACITY");
  const params = [value.tenantId, value.runId, value.scopeId, value.idempotencyKey, value.conversationId, value.licenseId, payload, value.createdAt, value.updatedAt];
  runIdentity(params);
  return params;
}

function runIdentity(params) {
  const identity = [...params.slice(0, 6), ...params.slice(7, 9)];
  if (identity.length !== 8 || identity.some(value => typeof value !== "string" || !value.length)) throw new Error("SUPPORT_BRAIN_STORAGE_INVALID");
  return JSON.stringify(identity);
}

function rowParams(row) {
  return [row.tenant_id, row.run_id, row.scope_id, row.idempotency_key, row.conversation_id, row.license_id, row.payload, row.created_at, row.updated_at];
}

async function runAad(params) {
  // Hash the canonical identity to bound AAD even for long provider identifiers.
  // Tenant, run, scope, target, idempotency key and timestamps are all bound.
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(runIdentity(params))));
  return `support-run:${Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function createD1SupportBrainStore({ db, storageKey, maxRows = 100_000, runsEnabled = true } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("SUPPORT_BRAIN_STORAGE_INVALID");
  if (typeof runsEnabled !== "boolean") throw new Error("SUPPORT_BRAIN_STORAGE_INVALID");
  const rawKey = parseStorageKey(storageKey);
  let runKey;
  const key = () => runKey ??= deriveStorageKey(rawKey, "support-runs");
  const sealRunParams = async params => {
    const sealed = [...params];
    sealed[6] = await sealString(await key(), params[6], await runAad(params));
    return sealed;
  };
  const runFromRow = async row => {
    const params = rowParams(row);
    const value = json(await openString(await key(), row.payload, await runAad(params)));
    if (runIdentity(runParams(value)) !== runIdentity(params)) throw new Error("SUPPORT_BRAIN_STORAGE_INVALID");
    return value;
  };
  const rekeying = rekeyMethods(db, [createRekeyTarget({ db, name: "support_runs", table: "support_runs", key,
    where: "scope_id NOT LIKE 'community-budget-%'",
    columns: [{ name: "payload", aad: row => runAad(rowParams(row)) }],
    defer: (row, plaintexts) => {
      let value;
      try { value = JSON.parse(plaintexts.payload); } catch { return false; }
      const updated = Date.parse(row.updated_at);
      return value?.reason === "RUN_IN_PROGRESS" && (!Number.isFinite(updated) || Date.now() - updated < REKEY_IN_PROGRESS_GRACE_MS);
    } })]);
  const memory = createInMemorySupportBrainStore();
  const pending = [];
  let flushTail = Promise.resolve();
  let hydration = null;
  let hydrated = false;
  const queue = (sql, params) => pending.push({ sql, params });
  const readAll = async (sql) => {
    const result = await db.prepare(sql).bind().all();
    const rows = rowsOf(result);
    if (rows.length > maxRows) throw new Error("SUPPORT_BRAIN_STORAGE_CAPACITY");
    return rows;
  };
  const flushPending = async () => {
    if (pending.length === 0) return;
    const entries = pending.slice();
    const statements = await Promise.all(entries.map(async ({ sql, params }) => db.prepare(sql).bind(...(sql === RUN_UPSERT ? await sealRunParams(params) : params))));
    await db.batch(statements);
    pending.splice(0, entries.length);
  };
  const store = {
    ...memory,
    ...rekeying,
    kind: "d1",
    async hydrate() {
      if (hydrated) return;
      if (!hydration) {
        hydration = (async () => {
          const [policies, contexts, examples, drafts, runs] = await Promise.all([
            readAll(POLICY_SELECT),
            readAll(CONTEXT_SELECT),
            readAll(EXAMPLE_SELECT),
            readAll(DRAFT_SELECT),
            runsEnabled ? readAll(RUN_SELECT) : [],
          ]);
          const openedRuns = await Promise.all(runs.map(runFromRow));
          for (const row of policies) memory.upsertPolicy(policyFromRow(row));
          for (const row of contexts) memory.upsertContext(contextFromRow(row));
          for (const row of examples) memory.upsertExample(exampleFromRow(row));
          for (const row of drafts) memory.saveDraft(draftFromRow(row));
          for (const run of openedRuns) if (!isOwnerManualRun(run)) memory.saveRun(run);
          hydrated = true;
        })().catch(error => { hydration = null; throw error; });
      }
      await hydration;
    },
    flush() {
      // Encryption is asynchronous: serialize snapshots so one request cannot
      // remove another's queued edit or land an older state after a newer one.
      const operation = flushTail.then(flushPending, flushPending);
      flushTail = operation.catch(() => {});
      return operation;
    },
    upsertPolicy(value) { const result = memory.upsertPolicy(value); queue(POLICY_UPSERT, policyParams(result)); return result; },
    upsertContext(value) { const result = memory.upsertContext(value); queue(CONTEXT_UPSERT, contextParams(result)); return result; },
    upsertExample(value) { const result = memory.upsertExample(value); queue(EXAMPLE_UPSERT, exampleParams(result)); return result; },
    saveDraft(value) { const result = memory.saveDraft(value); queue(DRAFT_UPSERT, draftParams(result)); return result; },
    updateDraft(value) { const result = memory.updateDraft(value); queue(DRAFT_UPSERT, draftParams(result)); return result; },
    async getRun(tenantId, runId) {
      if (!runsEnabled) throw new Error("SUPPORT_ASSIST_DISABLED");
      const cached = memory.getRun(tenantId, runId);
      if (cached && pending.some(entry => entry.sql === RUN_UPSERT && entry.params[0] === tenantId && entry.params[1] === runId)) return assertProductionRun(cached);
      const row = await db.prepare(RUN_BY_ID).bind(tenantId, runId).first();
      return row ? assertProductionRun(await runFromRow(row)) : null;
    },
    async findRunByIdempotency(tenantId, scopeId, idempotencyKey) {
      if (!runsEnabled) throw new Error("SUPPORT_ASSIST_DISABLED");
      const row = await db.prepare(RUN_BY_KEY).bind(tenantId, scopeId, idempotencyKey).first();
      return row ? assertProductionRun(await runFromRow(row)) : null;
    },
    async claimRun(value, { maxDailyRuns = SUPPORT_PILOT.maxRuns, maxTenantRuns = supportPilotForTenant(value?.tenantId).maxRuns } = {}) {
      assertProductionRun(value);
      if (!runsEnabled) throw new Error("SUPPORT_ASSIST_DISABLED");
      if (!Number.isSafeInteger(maxTenantRuns) || maxTenantRuns < 1 || maxTenantRuns > maxRows) throw new Error("SUPPORT_RUN_TENANT_LIMIT_INVALID");
      const start = value.createdAt.slice(0, 10) + "T00:00:00.000Z";
      const end = new Date(Date.parse(start) + 86_400_000).toISOString();
      await db.prepare(RUN_CLAIM).bind(...await sealRunParams(runParams(value)), value.tenantId, start, end, maxDailyRuns, value.tenantId, maxTenantRuns).run();
      const row = await db.prepare(RUN_BY_KEY).bind(value.tenantId, value.scopeId, value.idempotencyKey).first();
      if (!row) {
        const total = await db.prepare(RUN_COUNT).bind(value.tenantId).first();
        const code = total?.count >= maxTenantRuns ? "SUPPORT_RUN_PILOT_LIMIT" : "SUPPORT_RUN_DAILY_LIMIT";
        throw Object.assign(new Error(code), { code, status: 429 });
      }
      const claimed = assertProductionRun(await runFromRow(row));
      memory.saveRun(claimed);
      return claimed;
    },
    async completeRun(value) {
      assertProductionRun(value);
      if (!runsEnabled) throw new Error("SUPPORT_ASSIST_DISABLED");
      const row = await db.prepare(RUN_BY_ID).bind(value.tenantId, value.runId).first();
      if (!row) throw new Error("SUPPORT_RUN_NOT_FOUND");
      const current = assertProductionRun(await runFromRow(row));
      if (current.reason !== "RUN_IN_PROGRESS") return current;
      if (["scopeId", "idempotencyKey", "conversationId", "licenseId", "createdAt"].some(key => value[key] !== current[key])) throw new Error("SUPPORT_RUN_BINDING_INVALID");
      const params = await sealRunParams(runParams(value));
      // Compare the authenticated original envelope, so an expired lease and
      // the original request cannot overwrite each other's terminal result.
      await db.prepare(RUN_COMPLETE).bind(params[6], params[8], value.tenantId, value.runId, row.payload).run();
      const completed = await runFromRow(await db.prepare(RUN_BY_ID).bind(value.tenantId, value.runId).first());
      memory.saveRun(completed);
      return completed;
    },
    saveRun(value) { assertProductionRun(value); if (!runsEnabled) throw new Error("SUPPORT_ASSIST_DISABLED"); const params = runParams(value); const result = memory.saveRun(value); queue(RUN_UPSERT, params); return result; },
  };
  return store;
}
