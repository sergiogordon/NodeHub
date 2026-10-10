import { createMessageScanStore } from "../message-scan.mjs";
import { parseStorageKey } from "./cloudflare-crypto.mjs";

const RUN_FIELDS = "tenant_id, run_id, started_by, started_at, completed_at, updated_at, state, mode, coverage_state, coverage_source, coverage_reason, candidate_count, processed_count, draft_count, review_count, escalation_count, no_action_count, failure_count, skipped_count, error_code, next_cursor";
const ITEM_FIELDS = "tenant_id, dedupe_key, run_id, provider_message_id, conversation_id, license_id, alias, unread_count, latest_activity_at, state, summary, draft, reason_code, decision, source, candidate, attempts, failure_code, created_at, updated_at";
const RUN_SELECT = `SELECT ${RUN_FIELDS} FROM message_scan_runs ORDER BY tenant_id, started_at DESC, run_id DESC`;
const ITEM_SELECT = `SELECT ${ITEM_FIELDS} FROM message_scan_items ORDER BY tenant_id, updated_at DESC`;
const RUN_BY_ID = `SELECT ${RUN_FIELDS} FROM message_scan_runs WHERE tenant_id = ? AND run_id = ?`;
const ACTIVE_RUN_BY_TENANT = `SELECT ${RUN_FIELDS} FROM message_scan_runs WHERE tenant_id = ? AND state = 'running' ORDER BY started_at DESC LIMIT 1`;
const ITEMS_BY_RUN = `SELECT ${ITEM_FIELDS} FROM message_scan_items WHERE tenant_id = ? AND run_id = ? ORDER BY updated_at DESC`;
const RUN_UPSERT = `INSERT INTO message_scan_runs (tenant_id, run_id, started_by, started_at, completed_at, updated_at, state, mode, coverage_state, coverage_source, coverage_reason, candidate_count, processed_count, draft_count, review_count, escalation_count, no_action_count, failure_count, skipped_count, error_code, next_cursor)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(tenant_id, run_id) DO UPDATE SET started_by = excluded.started_by, started_at = excluded.started_at, completed_at = excluded.completed_at, updated_at = excluded.updated_at, state = excluded.state, mode = excluded.mode, coverage_state = excluded.coverage_state, coverage_source = excluded.coverage_source, coverage_reason = excluded.coverage_reason, candidate_count = excluded.candidate_count, processed_count = excluded.processed_count, draft_count = excluded.draft_count, review_count = excluded.review_count, escalation_count = excluded.escalation_count, no_action_count = excluded.no_action_count, failure_count = excluded.failure_count, skipped_count = excluded.skipped_count, error_code = excluded.error_code, next_cursor = excluded.next_cursor`;
const ITEM_UPSERT = `INSERT INTO message_scan_items (tenant_id, dedupe_key, run_id, provider_message_id, conversation_id, license_id, alias, unread_count, latest_activity_at, state, summary, draft, reason_code, decision, source, candidate, attempts, failure_code, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(tenant_id, dedupe_key) DO UPDATE SET run_id = excluded.run_id, provider_message_id = excluded.provider_message_id, conversation_id = excluded.conversation_id, license_id = excluded.license_id, alias = excluded.alias, unread_count = excluded.unread_count, latest_activity_at = excluded.latest_activity_at, state = excluded.state, summary = excluded.summary, draft = excluded.draft, reason_code = excluded.reason_code, decision = excluded.decision, source = excluded.source, candidate = excluded.candidate, attempts = excluded.attempts, failure_code = excluded.failure_code, updated_at = excluded.updated_at`;

function rowsOf(result) {
  if (!result || !Array.isArray(result.results)) throw new Error("MESSAGE_SCAN_STORAGE_INVALID");
  return result.results;
}

function json(value, fallback) {
  try { return JSON.parse(value); } catch { if (fallback !== undefined) return fallback; throw new Error("MESSAGE_SCAN_STORAGE_INVALID"); }
}

function runFromRow(row) {
  return {
    tenantId: row.tenant_id,
    runId: row.run_id,
    startedBy: row.started_by,
    startedAt: row.started_at,
    completedAt: row.completed_at ?? null,
    updatedAt: row.updated_at,
    state: row.state,
    mode: row.mode,
    coverage: { state: row.coverage_state, source: row.coverage_source ?? null, reason: row.coverage_reason ?? null },
    candidateCount: row.candidate_count,
    processedCount: row.processed_count,
    draftCount: row.draft_count,
    reviewCount: row.review_count,
    escalationCount: row.escalation_count,
    noActionCount: row.no_action_count,
    failureCount: row.failure_count,
    skippedCount: row.skipped_count,
    errorCode: row.error_code ?? null,
    nextCursor: row.next_cursor ?? null,
  };
}

function itemFromRow(row) {
  return {
    tenantId: row.tenant_id,
    runId: row.run_id,
    dedupeKey: row.dedupe_key,
    providerMessageId: row.provider_message_id ?? null,
    conversationId: row.conversation_id ?? null,
    licenseId: row.license_id ?? null,
    alias: row.alias ?? null,
    unreadCount: row.unread_count,
    latestActivityAt: row.latest_activity_at ?? null,
    state: row.state,
    summary: row.summary,
    draft: row.draft ?? null,
    reasonCode: row.reason_code ?? null,
    decision: json(row.decision, null),
    source: row.source ?? null,
    candidate: json(row.candidate, {}),
    attempts: row.attempts,
    failureCode: row.failure_code ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function runParams(value) {
  return [value.tenantId, value.runId, value.startedBy, value.startedAt, value.completedAt ?? null, value.updatedAt, value.state, value.mode, value.coverage.state, value.coverage.source ?? null, value.coverage.reason ?? null, value.candidateCount, value.processedCount, value.draftCount, value.reviewCount, value.escalationCount, value.noActionCount, value.failureCount, value.skippedCount, value.errorCode ?? null, value.nextCursor ?? null];
}

function itemParams(value) {
  return [value.tenantId, value.dedupeKey, value.runId, value.providerMessageId ?? null, value.conversationId ?? null, value.licenseId ?? null, value.alias ?? null, value.unreadCount, value.latestActivityAt ?? null, value.state, value.summary, value.draft ?? null, value.reasonCode ?? null, JSON.stringify(value.decision ?? null), value.source ?? null, JSON.stringify(value.candidate ?? {}), value.attempts, value.failureCode ?? null, value.createdAt, value.updatedAt];
}

/** Durable D1 mirror of the synchronous message scan store. */
export function createD1MessageScanStore({ db, storageKey, maxRuns } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("MESSAGE_SCAN_STORAGE_INVALID");
  if (storageKey !== undefined) parseStorageKey(storageKey);
  const memory = createMessageScanStore({ maxRuns });
  const pending = [];
  // Only runs with writes still waiting for this isolate's flush may use the
  // in-memory value. Once the batch lands, every refresh must consult D1 so a
  // different isolate's terminal update is visible here too.
  const pendingRunIds = new Set();
  const inFlightRunIds = new Set();
  let schemaHasCursor = false;
  const runSql = sql => schemaHasCursor ? sql : sql.replace(", next_cursor", "");
  const upsertSql = () => schemaHasCursor ? RUN_UPSERT : RUN_UPSERT
    .replace(", next_cursor = excluded.next_cursor", "").replace(", next_cursor)", ")")
    .replace("?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  let hydration = null;
  let hydrated = false;
  let flushTail = Promise.resolve();
  const queue = (sql, params, runId) => pending.push({ sql, params, runId });
  const readAll = async sql => rowsOf(await db.prepare(sql).bind().all());
  const store = {
    ...memory,
    kind: "d1",
    get continuationAvailable() { return schemaHasCursor; },
    async hydrate() {
      if (hydrated) return;
      if (!hydration) {
        hydration = (async () => {
          // Existing canonical/rollback schemas must keep basic session reads
          // working before the additive beta migration is applied.
          const columns = rowsOf(await db.prepare("PRAGMA table_info(message_scan_runs)").all());
          schemaHasCursor = columns.some(column => column.name === "next_cursor");
          const [runs, items] = await Promise.all([readAll(runSql(RUN_SELECT)), readAll(ITEM_SELECT)]);
          for (const row of runs) memory.restoreRun(runFromRow(row));
          for (const row of items) memory.restoreItem(itemFromRow(row));
          hydrated = true;
        })().catch(error => { hydration = null; throw error; });
      }
      await hydration;
    },
    async refreshRun({ tenantId, runId } = {}) {
      await this.hydrate();
      // A scan started in this isolate can have writes queued for flush. Its
      // memory state is newer than D1 until that flush lands.
      if (pendingRunIds.has(runId)) return memory.readRun({ tenantId, runId });
      const row = await db.prepare(runSql(RUN_BY_ID)).bind(tenantId, runId).first();
      if (!row) return null;
      const restored = memory.restoreRun(runFromRow(row));
      const items = rowsOf(await db.prepare(ITEMS_BY_RUN).bind(tenantId, runId).all());
      for (const item of items) memory.restoreItem(itemFromRow(item));
      return restored;
    },
    async refreshActiveTenant({ tenantId } = {}) {
      await this.hydrate();
      const cached = memory.activeRun(tenantId);
      if (cached && pendingRunIds.has(cached)) return cached;
      if (cached) await this.refreshRun({ tenantId, runId: cached });
      const row = await db.prepare(runSql(ACTIVE_RUN_BY_TENANT)).bind(tenantId).first();
      if (row && !pendingRunIds.has(row.run_id)) memory.restoreRun(runFromRow(row));
      return memory.activeRun(tenantId);
    },
    async recoverStaleScheduledRun({ tenantId, now = Date.now(), olderThanMs = 2 * 60 * 1000 } = {}) {
      await this.hydrate();
      if (!Number.isSafeInteger(now) || !Number.isSafeInteger(olderThanMs) || olderThanMs < 60_000) throw new Error("MESSAGE_SCAN_RECOVERY_TIME_INVALID");
      const at = new Date(now).toISOString();
      const cutoff = new Date(now - olderThanMs).toISOString();
      const candidate = await db.prepare("SELECT run_id FROM message_scan_runs WHERE tenant_id = ? AND mode = 'scheduled' AND state = 'running' AND updated_at <= ?")
        .bind(tenantId, cutoff).first();
      if (!candidate) return false;
      const changed = await db.prepare(`UPDATE message_scan_runs
        SET state = CASE WHEN processed_count > 0 THEN 'partial' ELSE 'failed' END,
            coverage_state = 'unavailable', coverage_reason = 'MESSAGE_SCAN_INTERRUPTED',
            error_code = 'MESSAGE_SCAN_INTERRUPTED', completed_at = ?, updated_at = ?
        WHERE tenant_id = ? AND run_id = ? AND mode = 'scheduled' AND state = 'running' AND updated_at <= ?
          AND NOT EXISTS (SELECT 1 FROM automation_work_items work
            WHERE work.tenant_id = message_scan_runs.tenant_id AND work.kind = 'message_triage'
              AND work.state = 'running' AND (work.claim_expires_at IS NULL OR work.claim_expires_at > ?))`)
        .bind(at, at, tenantId, candidate.run_id, cutoff, at).run();
      if (Number(changed?.meta?.changes ?? 0) < 1) return false;
      pendingRunIds.delete(candidate.run_id);
      await this.refreshRun({ tenantId, runId: candidate.run_id });
      return true;
    },
    async claimContinuation({ tenantId, runId, cursor }) {
      await this.hydrate();
      if (!schemaHasCursor) throw Object.assign(new Error("MESSAGE_SCAN_STORAGE_NOT_READY"), { code: "MESSAGE_SCAN_STORAGE_NOT_READY", status: 503 });
      await this.flush();
      const stamp = new Date().toISOString();
      const changed = await db.prepare(`UPDATE message_scan_runs SET state = 'running', completed_at = NULL, updated_at = ?, error_code = NULL
        WHERE tenant_id = ? AND run_id = ? AND state IN ('partial', 'failed') AND next_cursor = ?
        AND NOT EXISTS (SELECT 1 FROM message_scan_runs WHERE tenant_id = ? AND state = 'running')`)
        .bind(stamp, tenantId, runId, cursor, tenantId).run();
      if (Number(changed?.meta?.changes ?? 0) !== 1) throw Object.assign(new Error("MESSAGE_SCAN_NOT_RESUMABLE"), { code: "MESSAGE_SCAN_NOT_RESUMABLE", status: 409 });
      return this.refreshRun({ tenantId, runId });
    },
    flush() {
      // D1 batches for one run must commit in queue order. Serializing the
      // request-local flushes also keeps an older in-flight snapshot from
      // landing after a newer terminal state.
      const operation = flushTail.then(() => flushPending(), () => flushPending());
      flushTail = operation.catch(() => {});
      return operation;
    },
    createRun(value) { const result = memory.createRun(value); pendingRunIds.add(result.runId); queue(upsertSql(), schemaHasCursor ? runParams(result) : runParams(result).slice(0, -1), result.runId); return result; },
    updateRun(value) { const result = memory.updateRun(value); pendingRunIds.add(result.runId); queue(upsertSql(), schemaHasCursor ? runParams(result) : runParams(result).slice(0, -1), result.runId); return result; },
    putItem(value) { const result = memory.putItem(value); pendingRunIds.add(result.runId); queue(ITEM_UPSERT, itemParams(result), result.runId); return result; },
  };

  async function flushPending() {
    if (pending.length === 0) return;
    const batch = pending.splice(0, pending.length);
    const runIds = new Set(batch.map(entry => entry.runId).filter(Boolean));
    for (const runId of runIds) inFlightRunIds.add(runId);
    try {
      await db.batch(batch.map(({ sql, params }) => db.prepare(sql).bind(...params)));
    } catch (error) {
      pending.unshift(...batch);
      throw error;
    } finally {
      for (const runId of runIds) {
        inFlightRunIds.delete(runId);
        if (!pending.some(entry => entry.runId === runId) && !inFlightRunIds.has(runId)) pendingRunIds.delete(runId);
      }
    }
  }

  return store;
}
