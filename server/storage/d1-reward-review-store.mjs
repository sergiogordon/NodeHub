import { validateAutomationPreferences } from "../reward-review.mjs";
import { assertD1BoundParamCount, d1MultiRowChunkSize } from "./d1-bound-params.mjs";

const RUN_LICENSE_PARAMS_PER_ROW = 5;
const DRAFT_CASE_PARAMS_PER_ROW = 3;
const DRAFT_EVIDENCE_PARAMS_PER_ROW = 15;
const RUN_LICENSE_INSERT_CHUNK = d1MultiRowChunkSize(RUN_LICENSE_PARAMS_PER_ROW);
const DRAFT_CASE_INSERT_CHUNK = d1MultiRowChunkSize(DRAFT_CASE_PARAMS_PER_ROW);
const DRAFT_EVIDENCE_INSERT_CHUNK = d1MultiRowChunkSize(DRAFT_EVIDENCE_PARAMS_PER_ROW);

const DEFAULTS = Object.freeze({
  rewardReviewEnabled: false,
  messageTriageEnabled: false,
  uloReplyEnabled: false,
  uloReplyPaused: false,
  grokBroadcastEnabled: false,
  grokBroadcastPaused: false,
  uptimeThresholdBasisPoints: 9000,
  rewardThresholdMicros: "10000",
});

function invalid() { return new Error("REWARD_REVIEW_STORAGE_INVALID"); }
function rows(result) { if (!result || !Array.isArray(result.results)) throw invalid(); return result.results; }
function changed(result) { return Number(result?.meta?.changes ?? 0) > 0; }
function makeId(prefix) { return `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`}`; }
function safeJson(value, fallback = null) { try { return JSON.parse(value); } catch { return fallback; } }

function preferencesOf(row) {
  return {
    tenantId: row.tenant_id,
    rewardReviewEnabled: row.reward_review_enabled === 1,
    messageTriageEnabled: row.message_triage_enabled === 1,
    uloReplyEnabled: row.ulo_reply_enabled === 1,
    uloReplyPaused: row.ulo_reply_paused === 1,
    grokBroadcastEnabled: row.grok_broadcast_enabled === 1,
    grokBroadcastPaused: row.grok_broadcast_paused === 1,
    uptimeThresholdBasisPoints: row.uptime_threshold_basis_pts,
    rewardThresholdMicros: String(row.reward_threshold_micros),
    updatedAt: row.updated_at,
  };
}

function runOf(row) {
  if (!row) return null;
  return {
    tenantId: row.tenant_id, runId: row.run_id, kind: row.kind, scheduleKey: row.schedule_key,
    reportingDate: row.reporting_date ?? null, state: row.state, startedBy: row.started_by,
    uptimeThresholdBasisPoints: row.uptime_threshold_basis_pts ?? null,
    rewardThresholdMicros: row.reward_threshold_micros === null ? null : String(row.reward_threshold_micros),
    startedAt: row.started_at, updatedAt: row.updated_at, finishedAt: row.finished_at ?? null, sourceRunId: row.source_run_id ?? null,
    totalLicenses: row.total_licenses, evaluatedCount: row.evaluated_count,
    notEvaluatedCount: row.not_evaluated_count, qualifyingCount: row.qualifying_count,
    failureCount: row.failure_count, errorCode: row.error_code ?? null,
  };
}

function workOf(row) {
  if (!row) return null;
  return {
    workId: row.work_id, tenantId: row.tenant_id, runId: row.run_id, kind: row.kind,
    state: row.state, attempts: row.attempts, claimToken: row.claim_token ?? null,
    claimExpiresAt: row.claim_expires_at ?? null, availableAt: row.available_at,
    failureCode: row.failure_code ?? null, messageCursor: row.message_cursor ?? null,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function licenseOf(row) {
  return { tenantId: row.tenant_id, runId: row.run_id, licenseId: row.license_id, alias: row.alias ?? null, state: row.state, evaluatedCount: row.evaluated_count ?? 0, notEvaluatedCount: row.not_evaluated_count ?? 0, qualifyingCount: row.qualifying_count ?? 0, updatedAt: row.updated_at, failureCode: row.failure_code ?? null };
}

function caseOf(row) {
  if (!row) return null;
  return {
    tenantId: row.tenant_id, caseId: row.case_id, licenseId: row.license_id, alias: row.alias ?? null,
    state: row.state, firstOccurrence: row.first_occurrence, latestOccurrence: row.latest_occurrence,
    supportStatus: row.support_status, supportResponse: row.support_response ?? null,
    supportResponseAt: row.support_response_at ?? null, measuredRecovery: row.measured_recovery,
    recoveryDate: row.recovery_date ?? null, firstMarkedSentAt: row.first_marked_sent_at ?? null,
    lastMarkedSentAt: row.last_marked_sent_at ?? null, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function caseListOf(row) {
  const item = caseOf(row);
  const latestEvidence = row.latest_evidence_id ? {
    evidenceId: row.latest_evidence_id, runId: row.latest_run_id, caseId: row.case_id,
    licenseId: row.license_id, alias: row.latest_alias ?? null,
    reportingDate: row.latest_reporting_date, state: row.latest_state,
    uptime: row.latest_uptime ?? null,
    uptimeThresholdBasisPoints: row.latest_uptime_threshold_basis_pts,
    rewardThresholdMicros: String(row.latest_reward_threshold_micros),
    ownerRewardMicros: row.latest_owner_reward_micros === null ? null : String(row.latest_owner_reward_micros),
    observedAt: row.latest_observed_at, failureCode: row.latest_failure_code ?? null,
    firstOccurrence: item.firstOccurrence, latestOccurrence: item.latestOccurrence,
  } : null;
  return { ...item, latestEvidence };
}

function evidenceOf(row) {
  if (!row) return null;
  return {
    tenantId: row.tenant_id, evidenceId: row.evidence_id, runId: row.run_id, caseId: row.case_id,
    licenseId: row.license_id, alias: row.alias ?? null, reportingDate: row.reporting_date,
    state: row.state, uptime: row.uptime ?? null,
    uptimeThresholdBasisPoints: row.uptime_threshold_basis_pts,
    rewardThresholdMicros: String(row.reward_threshold_micros),
    ownerRewardMicros: row.owner_reward_micros === null ? null : String(row.owner_reward_micros),
    observedAt: row.observed_at, failureCode: row.failure_code ?? null, createdAt: row.created_at,
  };
}

function draftOf(row, caseIds = [], evidence = []) {
  if (!row) return null;
  return {
    tenantId: row.tenant_id, draftId: row.draft_id, reportingDate: row.reporting_date,
    uptimeThresholdBasisPoints: row.uptime_threshold_basis_pts,
    rewardThresholdMicros: String(row.reward_threshold_micros),
    kind: row.kind, version: row.version, recipient: row.recipient, subject: row.subject,
    body: row.body, caseIds, evidence, caseCount: row.case_count, evidenceCount: row.evidence_count,
    state: row.state, evidenceStale: row.evidence_stale === 1, markedSentAt: row.marked_sent_at ?? null,
    markedSentBy: row.marked_sent_by ?? null, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

/** Direct, tenant-scoped D1 adapter. Every mutation is awaited before its caller can respond. */
export function createD1RewardReviewStore({ db, now = Date.now } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") throw invalid();
  const first = async (sql, ...params) => db.prepare(sql).bind(...params).first();
  const all = async (sql, ...params) => rows(await db.prepare(sql).bind(...params).all());
  const run = async (sql, ...params) => db.prepare(sql).bind(...params).run();
  const stamp = (value = now()) => {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) throw invalid();
    return date.toISOString();
  };

  return Object.freeze({
    kind: "d1",
    async hydrate() {},
    async flush() {},

    async getPreferences({ tenantId } = {}) {
      const updatedAt = stamp();
      await run(`INSERT OR IGNORE INTO automation_preferences (
        tenant_id, reward_review_enabled, message_triage_enabled,
        uptime_threshold_basis_pts, reward_threshold_micros,
        ulo_reply_enabled, ulo_reply_paused, grok_broadcast_enabled, grok_broadcast_paused, updated_at
      ) VALUES (?, 0, 0, ?, ?, 0, 0, 0, 0, ?)`, tenantId, DEFAULTS.uptimeThresholdBasisPoints, DEFAULTS.rewardThresholdMicros, updatedAt);
      const row = await first(`SELECT tenant_id, reward_review_enabled, message_triage_enabled,
        uptime_threshold_basis_pts, reward_threshold_micros,
        ulo_reply_enabled, ulo_reply_paused, grok_broadcast_enabled, grok_broadcast_paused, updated_at
        FROM automation_preferences WHERE tenant_id = ?`, tenantId);
      if (!row) throw invalid();
      return preferencesOf(row);
    },
    async updatePreferences({ tenantId, value } = {}) {
      const current = await this.getPreferences({ tenantId });
      const normalized = validateAutomationPreferences({
        ...current,
        ...value,
        grokBroadcastEnabled: value?.grokBroadcastEnabled === undefined ? current.grokBroadcastEnabled : value.grokBroadcastEnabled,
        grokBroadcastPaused: value?.grokBroadcastPaused === undefined ? current.grokBroadcastPaused : value.grokBroadcastPaused,
      });
      const updatedAt = stamp();
      // Only supplied fields participate in the conflict update. Reading a
      // snapshot for validation must never overwrite a concurrently saved pause.
      const columns = {"rewardReviewEnabled": "reward_review_enabled", "messageTriageEnabled": "message_triage_enabled", "uptimeThresholdBasisPoints": "uptime_threshold_basis_pts", "rewardThresholdMicros": "reward_threshold_micros", "uloReplyEnabled": "ulo_reply_enabled", "uloReplyPaused": "ulo_reply_paused", "grokBroadcastEnabled": "grok_broadcast_enabled", "grokBroadcastPaused": "grok_broadcast_paused"};
      const updates = Object.entries(columns)
        .filter(([key]) => value?.[key] !== undefined)
        .map(([, column]) => `${column} = excluded.${column}`);
      updates.push("updated_at = excluded.updated_at");
      await run(`INSERT INTO automation_preferences (
        tenant_id, reward_review_enabled, message_triage_enabled,
        uptime_threshold_basis_pts, reward_threshold_micros,
        ulo_reply_enabled, ulo_reply_paused, grok_broadcast_enabled, grok_broadcast_paused, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id) DO UPDATE SET
        ${updates.join(", ")}`,
      tenantId, Number(normalized.rewardReviewEnabled), Number(normalized.messageTriageEnabled),
      normalized.uptimeThresholdBasisPoints, normalized.rewardThresholdMicros,
      Number(normalized.uloReplyEnabled), Number(normalized.uloReplyPaused),
      Number(normalized.grokBroadcastEnabled), Number(normalized.grokBroadcastPaused), updatedAt);
      return this.getPreferences({ tenantId });
    },
    async listEnabledTenants({ kind } = {}) {
      const column = kind === "reward_review" ? "reward_review_enabled"
        : kind === "message_triage" ? "message_triage_enabled"
          : kind === "ulo_reply" ? "ulo_reply_enabled" : null;
      if (!column) throw invalid();
      const pausedFilter = kind === "ulo_reply" ? " AND ulo_reply_paused = 0" : "";
      return (await all(`SELECT tenant_id FROM automation_preferences WHERE ${column} = 1${pausedFilter} ORDER BY tenant_id`)).map(row => row.tenant_id);
    },

    async createRun(value = {}) {
      await run(`INSERT OR IGNORE INTO automation_runs (tenant_id, run_id, kind, schedule_key, reporting_date, uptime_threshold_basis_pts, reward_threshold_micros, state, started_by, source_run_id, started_at, updated_at, total_licenses, evaluated_count, not_evaluated_count, qualifying_count, failure_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0)`, value.tenantId, value.runId, value.kind, value.scheduleKey, value.reportingDate ?? null, value.uptimeThresholdBasisPoints ?? null, value.rewardThresholdMicros ?? null, value.state ?? "queued", value.startedBy, value.sourceRunId ?? null, value.startedAt, value.updatedAt ?? value.startedAt, value.totalLicenses ?? null);
      const row = await first("SELECT * FROM automation_runs WHERE tenant_id = ? AND kind = ? AND schedule_key = ?", value.tenantId, value.kind, value.scheduleKey);
      if (!row) throw invalid();
      return runOf(row);
    },
    async getRun({ tenantId, runId } = {}) { return runOf(await first("SELECT * FROM automation_runs WHERE tenant_id = ? AND run_id = ?", tenantId, runId)); },
    async listRuns({ tenantId, kind, limit = 20 } = {}) {
      const cap = Math.max(1, Math.min(100, limit));
      const result = kind
        ? await all("SELECT * FROM automation_runs WHERE tenant_id = ? AND kind = ? ORDER BY started_at DESC LIMIT ?", tenantId, kind, cap)
        : await all("SELECT * FROM automation_runs WHERE tenant_id = ? ORDER BY started_at DESC LIMIT ?", tenantId, cap);
      return result.map(runOf);
    },
    async updateRun({ tenantId, runId, patch = {} } = {}) {
      const columns = { state: "state", finishedAt: "finished_at", totalLicenses: "total_licenses", evaluatedCount: "evaluated_count", notEvaluatedCount: "not_evaluated_count", qualifyingCount: "qualifying_count", failureCount: "failure_count", errorCode: "error_code", sourceRunId: "source_run_id" };
      const entries = Object.entries(patch).filter(([key]) => columns[key]);
      if (!entries.length) return this.getRun({ tenantId, runId });
      const sets = entries.map(([key]) => `${columns[key]} = ?`);
      const params = entries.map(([key, value]) => value ?? null);
      sets.push("updated_at = ?"); params.push(stamp(), tenantId, runId);
      await run(`UPDATE automation_runs SET ${sets.join(", ")} WHERE tenant_id = ? AND run_id = ?`, ...params);
      return this.getRun({ tenantId, runId });
    },

    async createWork(value = {}) {
      const workId = value.workId ?? makeId("work");
      const createdAt = value.createdAt ?? stamp();
      await run(`INSERT OR IGNORE INTO automation_work_items (work_id, tenant_id, run_id, kind, state, attempts, available_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'queued', 0, ?, ?, ?)`, workId, value.tenantId, value.runId, value.kind, value.availableAt ?? createdAt, createdAt, createdAt);
      const row = await first("SELECT * FROM automation_work_items WHERE tenant_id = ? AND run_id = ? AND kind = ?", value.tenantId, value.runId, value.kind);
      if (!row) throw invalid();
      return workOf(row);
    },
    async getWork({ workId } = {}) { return workOf(await first("SELECT * FROM automation_work_items WHERE work_id = ?", workId)); },
    async claimWork({ workId, claimToken, now: current = now(), claimExpiresAt } = {}) {
      const at = stamp(current);
      const currentWork = await this.getWork({ workId });
      if (!currentWork) return null;
      await run("UPDATE automation_work_items SET state = 'retry', claim_token = NULL, claim_expires_at = NULL, updated_at = ? WHERE tenant_id = ? AND state = 'running' AND claim_expires_at IS NOT NULL AND claim_expires_at <= ?", at, currentWork.tenantId, at);
      await run(`UPDATE automation_work_items SET state = 'running', attempts = attempts + 1, claim_token = ?, claim_expires_at = ?, updated_at = ?
        WHERE work_id = ? AND available_at <= ? AND (state IN ('queued', 'retry') OR (state = 'running' AND (claim_expires_at IS NULL OR claim_expires_at <= ?)))
        AND NOT EXISTS (SELECT 1 FROM automation_work_items active WHERE active.tenant_id = automation_work_items.tenant_id AND active.state = 'running' AND active.work_id <> automation_work_items.work_id)`, claimToken, claimExpiresAt, at, workId, at, at);
      const row = await first("SELECT * FROM automation_work_items WHERE work_id = ? AND claim_token = ? AND state = 'running'", workId, claimToken);
      return workOf(row);
    },
    async updateWork({ workId, claimToken, patch = {} } = {}) {
      const columns = { state: "state", attempts: "attempts", availableAt: "available_at", failureCode: "failure_code", messageCursor: "message_cursor" };
      const entries = Object.entries(patch).filter(([key]) => columns[key]);
      if (!entries.length) return this.getWork({ workId });
      const sets = entries.map(([key]) => `${columns[key]} = ?`);
      const params = entries.map(([, value]) => value ?? null);
      if (patch.state && patch.state !== "running") { sets.push("claim_token = NULL", "claim_expires_at = NULL"); }
      sets.push("updated_at = ?"); params.push(stamp(), workId, claimToken);
      await run(`UPDATE automation_work_items SET ${sets.join(", ")} WHERE work_id = ? AND claim_token = ?`, ...params);
      return this.getWork({ workId });
    },
    async sweepExpiredClaims({ now: current = now() } = {}) {
      const at = stamp(current);
      await run("UPDATE automation_work_items SET state='retry', claim_token=NULL, claim_expires_at=NULL, failure_code=COALESCE(failure_code,'CLAIM_EXPIRED'), updated_at=? WHERE state='running' AND claim_expires_at IS NOT NULL AND claim_expires_at<=?", at, at);
    },
    async markDeadLettered({ workId, now: current = now() } = {}) {
      const at = stamp(current);
      const later = new Date(Date.parse(at) + 3600000).toISOString();
      await run("UPDATE automation_work_items SET state=CASE WHEN attempts>=27 THEN 'failed' ELSE 'retry' END, failure_code='DEAD_LETTERED', available_at=?, claim_token=NULL, claim_expires_at=NULL, updated_at=? WHERE work_id=? AND (state IN ('queued','retry') OR (state='running' AND claim_expires_at<=?))", later, at, workId, at);
    },
    async listDueWork({ now: current = now(), limit = 100 } = {}) { return (await all("SELECT * FROM automation_work_items WHERE state IN ('queued', 'retry') AND available_at <= ? ORDER BY available_at LIMIT ?", stamp(current), Math.max(1, Math.min(500, limit)))).map(workOf); },
    async listWorkForTenant({ tenantId, limit = 100 } = {}) { return (await all("SELECT * FROM automation_work_items WHERE tenant_id = ? AND state IN ('queued', 'retry', 'running', 'paused') ORDER BY created_at LIMIT ?", tenantId, Math.max(1, Math.min(500, limit)))).map(workOf); },
    async resumeWork({ tenantId, workId, availableAt = now() } = {}) {
      await run("UPDATE automation_work_items SET state = 'queued', available_at = ?, failure_code = NULL, claim_token = NULL, claim_expires_at = NULL, updated_at = ? WHERE tenant_id = ? AND work_id = ? AND state IN ('paused', 'retry')", stamp(availableAt), stamp(), tenantId, workId);
      return this.getWork({ workId });
    },

    async seedRunLicenses({ tenantId, runId, licenses = [], updatedAt = now() } = {}) {
      const at = stamp(updatedAt);
      let inserted = 0;
      for (let offset = 0; offset < licenses.length; offset += RUN_LICENSE_INSERT_CHUNK) {
        const chunk = licenses.slice(offset, offset + RUN_LICENSE_INSERT_CHUNK).filter(item => typeof item?.id === "string" && item.id.length > 0);
        if (!chunk.length) continue;
        const values = chunk.map(() => "(?, ?, ?, ?, 'pending', ?, NULL)").join(",");
        const params = chunk.flatMap(item => [tenantId, runId, item.id, typeof item.alias === "string" ? item.alias.slice(0, 160) : null, at]);
        assertD1BoundParamCount(params.length, { context: "reward_review_run_licenses" });
        const result = await run(`INSERT OR IGNORE INTO reward_review_run_licenses (tenant_id, run_id, license_id, alias, state, updated_at, failure_code) VALUES ${values}`, ...params);
        inserted += Number(result?.meta?.changes ?? 0);
      }
      return inserted;
    },
    async listPendingRunLicenses({ tenantId, runId, limit = 20 } = {}) { return (await all("SELECT * FROM reward_review_run_licenses WHERE tenant_id = ? AND run_id = ? AND state = 'pending' ORDER BY license_id LIMIT ?", tenantId, runId, Math.max(1, Math.min(100, limit)))).map(licenseOf); },
    async completeRunLicense({ tenantId, runId, licenseId, state = "completed", failureCode = null, evaluatedCount = 0, notEvaluatedCount = 0, qualifyingCount = 0 } = {}) {
      await run("UPDATE reward_review_run_licenses SET state = ?, failure_code = ?, evaluated_count = ?, not_evaluated_count = ?, qualifying_count = ?, updated_at = ? WHERE tenant_id = ? AND run_id = ? AND license_id = ? AND state = 'pending'", state, failureCode, evaluatedCount, notEvaluatedCount, qualifyingCount, stamp(), tenantId, runId, licenseId);
      return licenseOf(await first("SELECT * FROM reward_review_run_licenses WHERE tenant_id = ? AND run_id = ? AND license_id = ?", tenantId, runId, licenseId));
    },
    async countRunLicenses({ tenantId, runId } = {}) {
      const row = await first("SELECT COUNT(*) AS total, SUM(CASE WHEN state = 'pending' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN state = 'completed' THEN 1 ELSE 0 END) AS completed, SUM(CASE WHEN state = 'not_evaluated' THEN 1 ELSE 0 END) AS not_evaluated, SUM(evaluated_count) AS evaluated_count, SUM(not_evaluated_count) AS not_evaluated_count, SUM(qualifying_count) AS qualifying_count FROM reward_review_run_licenses WHERE tenant_id = ? AND run_id = ?", tenantId, runId);
      return { total: row?.total ?? 0, pending: row?.pending ?? 0, completed: row?.completed ?? 0, notEvaluated: row?.not_evaluated ?? 0, evaluatedCount: row?.evaluated_count ?? 0, notEvaluatedCount: row?.not_evaluated_count ?? 0, qualifyingCount: row?.qualifying_count ?? 0 };
    },

    async getOpenCaseByLicense({ tenantId, licenseId } = {}) { return caseOf(await first("SELECT * FROM reward_review_cases WHERE tenant_id = ? AND license_id = ? AND state = 'open' LIMIT 1", tenantId, licenseId)); },
    async createOrUpdateCase({ tenantId, licenseId, alias, occurrenceDate, now: eventTime = now() } = {}) {
      const at = stamp(eventTime);
      await run(`INSERT OR IGNORE INTO reward_review_cases (tenant_id, case_id, license_id, alias, state, first_occurrence, latest_occurrence, support_status, measured_recovery, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'open', ?, ?, 'unreported', 'not_established', ?, ?)`, tenantId, makeId("case"), licenseId, alias ?? null, occurrenceDate, occurrenceDate, at, at);
      await run(`UPDATE reward_review_cases SET alias = COALESCE(NULLIF(?, ''), alias), first_occurrence = MIN(first_occurrence, ?), latest_occurrence = MAX(latest_occurrence, ?), updated_at = ?
        WHERE tenant_id = ? AND license_id = ? AND state = 'open'`, alias ?? null, occurrenceDate, occurrenceDate, at, tenantId, licenseId);
      return this.getOpenCaseByLicense({ tenantId, licenseId });
    },
    async setCaseRecovery({ tenantId, caseId, reportingDate, recovered } = {}) {
      await run("UPDATE reward_review_cases SET measured_recovery = ?, recovery_date = ?, updated_at = ? WHERE tenant_id = ? AND case_id = ? AND state = 'open'", recovered ? "recovered" : "not_established", recovered ? reportingDate : null, stamp(), tenantId, caseId);
      return this.getCase({ tenantId, caseId });
    },
    async listCases({ tenantId, state, limit = 200 } = {}) {
      const cap = Math.max(1, Math.min(5000, limit));
      const base = `SELECT c.*, e.evidence_id AS latest_evidence_id, e.run_id AS latest_run_id, e.alias AS latest_alias, e.reporting_date AS latest_reporting_date, e.state AS latest_state, e.uptime AS latest_uptime, e.uptime_threshold_basis_pts AS latest_uptime_threshold_basis_pts, e.reward_threshold_micros AS latest_reward_threshold_micros, e.owner_reward_micros AS latest_owner_reward_micros, e.observed_at AS latest_observed_at, e.failure_code AS latest_failure_code
        FROM reward_review_cases c LEFT JOIN reward_review_evidence e ON e.tenant_id = c.tenant_id AND e.evidence_id = (SELECT history.evidence_id FROM reward_review_evidence history WHERE history.tenant_id = c.tenant_id AND history.case_id = c.case_id ORDER BY history.reporting_date DESC, history.observed_at DESC, history.evidence_id DESC LIMIT 1)
        WHERE c.tenant_id = ?`;
      const result = state
        ? await all(`${base} AND c.state = ? ORDER BY c.latest_occurrence DESC LIMIT ?`, tenantId, state, cap)
        : await all(`${base} ORDER BY c.latest_occurrence DESC LIMIT ?`, tenantId, cap);
      return result.map(caseListOf);
    },
    async countCases({ tenantId, state, supportStatus } = {}) {
      const clauses = ["tenant_id = ?"], params = [tenantId];
      if (state) { clauses.push("state = ?"); params.push(state); }
      if (supportStatus) { clauses.push("support_status = ?"); params.push(supportStatus); }
      const row = await first(`SELECT COUNT(*) AS count FROM reward_review_cases WHERE ${clauses.join(" AND ")}`, ...params);
      return Number(row?.count ?? 0);
    },
    async getCase({ tenantId, caseId } = {}) { return caseOf(await first("SELECT * FROM reward_review_cases WHERE tenant_id = ? AND case_id = ?", tenantId, caseId)); },
    async updateCase({ tenantId, caseId, patch = {} } = {}) {
      const allowed = { state: "state", supportResponse: "support_response", supportResponseAt: "support_response_at", supportStatus: "support_status", measuredRecovery: "measured_recovery", recoveryDate: "recovery_date" };
      const entries = Object.entries(patch).filter(([key]) => allowed[key]);
      if (!entries.length) return this.getCase({ tenantId, caseId });
      const sets = entries.map(([key]) => `${allowed[key]} = ?`);
      const params = entries.map(([, value]) => value ?? null);
      sets.push("updated_at = ?"); params.push(stamp(), tenantId, caseId);
      await run(`UPDATE reward_review_cases SET ${sets.join(", ")} WHERE tenant_id = ? AND case_id = ?`, ...params);
      return this.getCase({ tenantId, caseId });
    },
    async addEvidence(value = {}) {
      const evidenceId = value.evidenceId ?? makeId("evidence");
      const createdAt = value.createdAt ?? stamp();
      await run(`INSERT OR IGNORE INTO reward_review_evidence (tenant_id, evidence_id, run_id, case_id, license_id, alias, reporting_date, state, uptime_threshold_basis_pts, reward_threshold_micros, uptime, owner_reward_micros, observed_at, failure_code, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, value.tenantId, evidenceId, value.runId, value.caseId, value.licenseId, value.alias ?? null, value.reportingDate, value.state, value.uptimeThresholdBasisPoints, value.rewardThresholdMicros, value.uptime ?? null, value.ownerRewardMicros ?? null, value.observedAt, value.failureCode ?? null, createdAt);
      const row = await first("SELECT * FROM reward_review_evidence WHERE tenant_id = ? AND run_id = ? AND license_id = ? AND reporting_date = ?", value.tenantId, value.runId, value.licenseId, value.reportingDate);
      return evidenceOf(row);
    },
    async listEvidence({ tenantId, caseId, runId, reportingDate } = {}) {
      const clauses = ["tenant_id = ?"], params = [tenantId];
      if (caseId) { clauses.push("case_id = ?"); params.push(caseId); }
      if (runId) { clauses.push("run_id = ?"); params.push(runId); }
      if (reportingDate) { clauses.push("reporting_date = ?"); params.push(reportingDate); }
      return (await all(`SELECT * FROM reward_review_evidence WHERE ${clauses.join(" AND ")} ORDER BY reporting_date, observed_at`, ...params)).map(evidenceOf);
    },

    async createDraft(value = {}) {
      const caseIds = [...new Set(value.caseIds ?? [])];
      const evidence = value.evidence ?? [];
      if (caseIds.length < 1 || caseIds.length > 5000 || evidence.length < 1 || evidence.length > 20000) throw new Error("REWARD_REVIEW_DRAFT_LIMIT");
      const latest = await first("SELECT MAX(version) AS version FROM reward_review_drafts WHERE tenant_id = ? AND reporting_date = ? AND kind = ?", value.tenantId, value.reportingDate, value.kind);
      const version = Number(latest?.version ?? 0) + 1;
      const draftId = value.draftId ?? makeId("draft");
      const createdAt = value.createdAt ?? stamp();
      const statements = [db.prepare(`INSERT INTO reward_review_drafts (tenant_id, draft_id, reporting_date, uptime_threshold_basis_pts, reward_threshold_micros, kind, version, recipient, subject, body, case_count, evidence_count, state, evidence_stale, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 0, ?, ?)`).bind(value.tenantId, draftId, value.reportingDate, value.uptimeThresholdBasisPoints, value.rewardThresholdMicros, value.kind, version, value.recipient, value.subject, value.body, caseIds.length, evidence.length, createdAt, value.updatedAt ?? createdAt)];
      for (let offset = 0; offset < caseIds.length; offset += DRAFT_CASE_INSERT_CHUNK) {
        const chunk = caseIds.slice(offset, offset + DRAFT_CASE_INSERT_CHUNK);
        const params = chunk.flatMap(caseId => [value.tenantId, draftId, caseId]);
        assertD1BoundParamCount(params.length, { context: "reward_review_draft_cases" });
        statements.push(db.prepare(`INSERT INTO reward_review_draft_cases (tenant_id, draft_id, case_id) VALUES ${chunk.map(() => "(?, ?, ?)").join(",")}`).bind(...params));
      }
      for (let offset = 0; offset < evidence.length; offset += DRAFT_EVIDENCE_INSERT_CHUNK) {
        const chunk = evidence.slice(offset, offset + DRAFT_EVIDENCE_INSERT_CHUNK);
        const valuesSql = chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(",");
        const params = chunk.flatMap((row, index) => [value.tenantId, draftId, offset + index, row.caseId, row.licenseId, row.alias ?? null, row.reportingDate, row.state, row.uptimeThresholdBasisPoints ?? value.uptimeThresholdBasisPoints, row.rewardThresholdMicros ?? value.rewardThresholdMicros, row.uptime ?? null, row.ownerRewardMicros ?? null, row.observedAt, row.firstOccurrence, row.latestOccurrence]);
        assertD1BoundParamCount(params.length, { context: "reward_review_draft_evidence" });
        statements.push(db.prepare(`INSERT INTO reward_review_draft_evidence (tenant_id, draft_id, row_index, case_id, license_id, alias, reporting_date, state, uptime_threshold_basis_pts, reward_threshold_micros, uptime, owner_reward_micros, observed_at, first_occurrence, latest_occurrence) VALUES ${valuesSql}`).bind(...params));
      }
      await db.batch(statements);
      return this.getDraft({ tenantId: value.tenantId, draftId });
    },
    async getDraft({ tenantId, draftId } = {}) {
      const row = await first("SELECT * FROM reward_review_drafts WHERE tenant_id = ? AND draft_id = ?", tenantId, draftId);
      if (!row) return null;
      const [caseRows, evidenceRows] = await Promise.all([
        all("SELECT case_id FROM reward_review_draft_cases WHERE tenant_id = ? AND draft_id = ? ORDER BY case_id", tenantId, draftId),
        all("SELECT * FROM reward_review_draft_evidence WHERE tenant_id = ? AND draft_id = ? ORDER BY row_index", tenantId, draftId),
      ]);
      return draftOf(row, caseRows.map(item => item.case_id), evidenceRows.map(item => ({
        caseId: item.case_id, licenseId: item.license_id, alias: item.alias ?? null,
        reportingDate: item.reporting_date, state: item.state, uptime: item.uptime ?? null,
        uptimeThresholdBasisPoints: item.uptime_threshold_basis_pts,
        rewardThresholdMicros: String(item.reward_threshold_micros),
        ownerRewardMicros: item.owner_reward_micros === null ? null : String(item.owner_reward_micros),
        observedAt: item.observed_at, firstOccurrence: item.first_occurrence, latestOccurrence: item.latest_occurrence,
      })));
    },
    async listDrafts({ tenantId, reportingDate, limit = 100 } = {}) {
      const cap = Math.max(1, Math.min(200, limit));
      const result = reportingDate
        ? await all("SELECT * FROM reward_review_drafts WHERE tenant_id = ? AND reporting_date = ? ORDER BY created_at DESC LIMIT ?", tenantId, reportingDate, cap)
        : await all("SELECT * FROM reward_review_drafts WHERE tenant_id = ? ORDER BY reporting_date DESC, created_at DESC LIMIT ?", tenantId, cap);
      return result.map(row => draftOf(row));
    },
    async updateDraft({ tenantId, draftId, patch = {} } = {}) {
      const allowed = { recipient: "recipient", subject: "subject", body: "body", evidenceStale: "evidence_stale" };
      const entries = Object.entries(patch).filter(([key]) => allowed[key]);
      if (!entries.length) return this.getDraft({ tenantId, draftId });
      const sets = entries.map(([key]) => `${allowed[key]} = ?`);
      const params = entries.map(([key, value]) => key === "evidenceStale" ? Number(value) : value);
      sets.push("updated_at = ?"); params.push(stamp(), tenantId, draftId);
      await run(`UPDATE reward_review_drafts SET ${sets.join(", ")} WHERE tenant_id = ? AND draft_id = ? AND state = 'draft'`, ...params);
      return this.getDraft({ tenantId, draftId });
    },
    async markDraftSent({ tenantId, draftId, subjectId, markedAt = now() } = {}) {
      const draft = await this.getDraft({ tenantId, draftId });
      if (!draft || draft.state !== "draft") return null;
      const at = stamp(markedAt);
      const statements = [db.prepare(`UPDATE reward_review_drafts SET state = 'marked_sent', marked_sent_at = ?, marked_sent_by = ?, updated_at = ? WHERE tenant_id = ? AND draft_id = ? AND state = 'draft'`).bind(at, subjectId, at, tenantId, draftId)];
      for (const caseId of draft.caseIds) statements.push(db.prepare(`UPDATE reward_review_cases SET support_status = CASE WHEN support_status = 'responded' THEN 'responded' ELSE 'waiting' END, first_marked_sent_at = COALESCE(first_marked_sent_at, ?), last_marked_sent_at = ?, updated_at = ? WHERE tenant_id = ? AND case_id = ? AND state = 'open'`).bind(at, at, at, tenantId, caseId));
      await db.batch(statements);
      return this.getDraft({ tenantId, draftId });
    },
    async markDraftsStaleForCase({ tenantId, caseId } = {}) {
      const at = stamp();
      const result = await run(`UPDATE reward_review_drafts SET evidence_stale = 1, updated_at = ? WHERE tenant_id = ? AND state = 'draft' AND draft_id IN (SELECT draft_id FROM reward_review_draft_cases WHERE tenant_id = ? AND case_id = ?)`, at, tenantId, tenantId, caseId);
      return Number(result?.meta?.changes ?? 0);
    },
    async markDraftsStaleForDate({ tenantId, reportingDate } = {}) {
      const result = await run("UPDATE reward_review_drafts SET evidence_stale = 1, updated_at = ? WHERE tenant_id = ? AND reporting_date = ? AND state = 'draft'", stamp(), tenantId, reportingDate);
      return Number(result?.meta?.changes ?? 0);
    },
    async exportEvidence({ tenantId, caseIds = [], reportingDate } = {}) {
      if (caseIds.length > 500) throw new Error("REWARD_REVIEW_EXPORT_LIMIT");
      const clauses = ["tenant_id = ?"], params = [tenantId];
      if (reportingDate) { clauses.push("reporting_date = ?"); params.push(reportingDate); }
      if (caseIds.length) { clauses.push(`case_id IN (${caseIds.map(() => "?").join(",")})`); params.push(...caseIds); }
      return (await all(`SELECT * FROM reward_review_evidence WHERE ${clauses.join(" AND ")} ORDER BY reporting_date, license_id, observed_at`, ...params)).map(evidenceOf);
    },
  });
}
