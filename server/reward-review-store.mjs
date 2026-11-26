import { validateAutomationPreferences } from "./reward-review.mjs";

const DEFAULT_PREFERENCES = Object.freeze({
  rewardReviewEnabled: false,
  messageTriageEnabled: false,
  uloReplyEnabled: false,
  uloReplyPaused: false,
  grokBroadcastEnabled: false,
  grokBroadcastPaused: false,
  uptimeThresholdBasisPoints: 9000,
  rewardThresholdMicros: "10000",
});

function id(prefix) {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`}`;
}

function safeCopy(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function tenantKey(tenantId, key) {
  return `${tenantId}\u0000${key}`;
}

function iso(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("REWARD_REVIEW_STORE_TIME_INVALID");
  return date.toISOString();
}

/** Bounded per-process store used by the Node profile and deterministic tests. */
export function createRewardReviewStore({ now = Date.now } = {}) {
  const preferences = new Map();
  const runs = new Map();
  const runBySchedule = new Map();
  const work = new Map();
  const workByRun = new Map();
  const runLicenses = new Map();
  const cases = new Map();
  const openCaseByLicense = new Map();
  const evidence = new Map();
  const evidenceByRunItem = new Map();
  const drafts = new Map();
  const draftsByVersion = new Map();

  const store = {
    kind: "memory",
    async hydrate() {},
    async flush() {},

    async getPreferences({ tenantId } = {}) {
      if (typeof tenantId !== "string" || !tenantId) throw new Error("AUTOMATION_TENANT_INVALID");
      if (!preferences.has(tenantId)) preferences.set(tenantId, { tenantId, ...DEFAULT_PREFERENCES, updatedAt: iso(now()) });
      return safeCopy(preferences.get(tenantId));
    },
    async updatePreferences({ tenantId, value } = {}) {
      if (typeof tenantId !== "string" || !tenantId) throw new Error("AUTOMATION_TENANT_INVALID");
      // Merge and commit without yielding so a concurrent pause cannot be lost.
      const current = preferences.get(tenantId) ?? DEFAULT_PREFERENCES;
      const validated = validateAutomationPreferences({
        ...current,
        ...value,
        grokBroadcastEnabled: value?.grokBroadcastEnabled === undefined ? current.grokBroadcastEnabled : value.grokBroadcastEnabled,
        grokBroadcastPaused: value?.grokBroadcastPaused === undefined ? current.grokBroadcastPaused : value.grokBroadcastPaused,
      });
      const next = { tenantId, ...validated, updatedAt: iso(now()) };
      preferences.set(tenantId, next);
      return safeCopy(next);
    },
    async listEnabledTenants({ kind } = {}) {
      if (kind === "ulo_reply") {
        return [...preferences.values()].filter(row => row.uloReplyEnabled && !row.uloReplyPaused).map(row => row.tenantId);
      }
      const key = kind === "reward_review" ? "rewardReviewEnabled" : "messageTriageEnabled";
      return [...preferences.values()].filter(row => row[key]).map(row => row.tenantId);
    },

    async createRun(value = {}) {
      const scheduleIndex = tenantKey(value.tenantId, `${value.kind}:${value.scheduleKey}`);
      const priorId = runBySchedule.get(scheduleIndex);
      if (priorId) return safeCopy(runs.get(tenantKey(value.tenantId, priorId)));
      const record = {
        ...safeCopy(value),
        state: value.state ?? "queued",
        totalLicenses: value.totalLicenses ?? null,
        evaluatedCount: 0,
        notEvaluatedCount: 0,
        qualifyingCount: 0,
        failureCount: 0,
        finishedAt: null,
      };
      runs.set(tenantKey(value.tenantId, value.runId), record);
      runBySchedule.set(scheduleIndex, value.runId);
      return safeCopy(record);
    },
    async getRun({ tenantId, runId: runIdValue } = {}) {
      const record = runs.get(tenantKey(tenantId, runIdValue));
      return record ? safeCopy(record) : null;
    },
    async listRuns({ tenantId, kind, limit = 20 } = {}) {
      return [...runs.values()].filter(row => row.tenantId === tenantId && (!kind || row.kind === kind))
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit).map(safeCopy);
    },
    async updateRun({ tenantId, runId: runIdValue, patch = {} } = {}) {
      const key = tenantKey(tenantId, runIdValue);
      const record = runs.get(key);
      if (!record) return null;
      Object.assign(record, safeCopy(patch), { updatedAt: iso(now()) });
      if (["completed", "partial", "failed", "paused"].includes(record.state)) record.finishedAt ??= iso(now());
      return safeCopy(record);
    },

    async createWork(value = {}) {
      const unique = tenantKey(value.tenantId, `${value.runId}:${value.kind}`);
      const priorId = workByRun.get(unique);
      if (priorId) return safeCopy(work.get(priorId));
      const record = { state: "queued", attempts: 0, claimToken: null, claimExpiresAt: null, failureCode: null, messageCursor: null, ...safeCopy(value) };
      work.set(record.workId, record);
      workByRun.set(unique, record.workId);
      return safeCopy(record);
    },
    async getWork({ workId } = {}) {
      const record = work.get(workId);
      return record ? safeCopy(record) : null;
    },
    async claimWork({ workId, claimToken, now: current = now(), claimExpiresAt } = {}) {
      const record = work.get(workId);
      if (!record || !["queued", "retry", "running"].includes(record.state) || record.availableAt > iso(current)) return null;
      const stamp = iso(current);
      for (const candidate of work.values()) {
        if (candidate.tenantId !== record.tenantId || candidate.state !== "running" || candidate.workId === workId) continue;
        if (candidate.claimExpiresAt && candidate.claimExpiresAt <= stamp) Object.assign(candidate, { state: "retry", claimToken: null, claimExpiresAt: null, updatedAt: stamp });
        else return null;
      }
      if (record.state === "running" && record.claimExpiresAt && record.claimExpiresAt > stamp) return null;
      Object.assign(record, { state: "running", attempts: record.attempts + 1, claimToken, claimExpiresAt, updatedAt: stamp });
      return safeCopy(record);
    },
    async updateWork({ workId, claimToken, patch = {} } = {}) {
      const record = work.get(workId);
      if (!record || (claimToken && record.claimToken !== claimToken)) return null;
      Object.assign(record, safeCopy(patch), { updatedAt: iso(now()) });
      if (record.state !== "running") { record.claimToken = null; record.claimExpiresAt = null; }
      return safeCopy(record);
    },
    async sweepExpiredClaims({ now: current = now() } = {}) {
      const stamp = iso(current);
      for (const record of work.values()) if (record.state === "running" && record.claimExpiresAt && record.claimExpiresAt <= stamp) Object.assign(record, { state: "retry", claimToken: null, claimExpiresAt: null, failureCode: record.failureCode ?? "CLAIM_EXPIRED", updatedAt: stamp });
    },
    async markDeadLettered({ workId, now: current = now() } = {}) {
      const record = work.get(workId), stamp = iso(current);
      if (!record || !( ["queued", "retry"].includes(record.state) || (record.state === "running" && record.claimExpiresAt && record.claimExpiresAt <= stamp))) return;
      Object.assign(record, { state: record.attempts >= 27 ? "failed" : "retry", failureCode: "DEAD_LETTERED", availableAt: iso(new Date(stamp).getTime() + 3600000), claimToken: null, claimExpiresAt: null, updatedAt: stamp });
    },
    async listDueWork({ now: current = now(), limit = 100 } = {}) {
      const stamp = iso(current);
      return [...work.values()].filter(row => ["queued", "retry"].includes(row.state) && row.availableAt <= stamp)
        .sort((a, b) => a.availableAt.localeCompare(b.availableAt)).slice(0, limit).map(safeCopy);
    },
    async listWorkForTenant({ tenantId, limit = 100 } = {}) {
      return [...work.values()].filter(row => row.tenantId === tenantId && ["queued", "retry", "running", "paused"].includes(row.state))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, Math.min(500, limit)).map(safeCopy);
    },
    async resumeWork({ tenantId, workId, availableAt = now() } = {}) {
      const record = work.get(workId);
      if (!record || record.tenantId !== tenantId || !["paused", "retry"].includes(record.state)) return null;
      Object.assign(record, { state: "queued", availableAt: iso(availableAt), failureCode: null, claimToken: null, claimExpiresAt: null, updatedAt: iso(now()) });
      return safeCopy(record);
    },

    async seedRunLicenses({ tenantId, runId: runIdValue, licenses = [], updatedAt = now() } = {}) {
      const rows = runLicenses.get(tenantKey(tenantId, runIdValue)) ?? new Map();
      for (const license of licenses) {
        if (typeof license?.id !== "string" || !license.id) continue;
        if (!rows.has(license.id)) rows.set(license.id, { tenantId, runId: runIdValue, licenseId: license.id, alias: typeof license.alias === "string" ? license.alias.slice(0, 160) : null, state: "pending", evaluatedCount: 0, notEvaluatedCount: 0, qualifyingCount: 0, updatedAt: iso(updatedAt), failureCode: null });
      }
      runLicenses.set(tenantKey(tenantId, runIdValue), rows);
      return rows.size;
    },
    async listPendingRunLicenses({ tenantId, runId: runIdValue, limit = 20 } = {}) {
      const rows = runLicenses.get(tenantKey(tenantId, runIdValue));
      return rows ? [...rows.values()].filter(row => row.state === "pending").sort((a, b) => a.licenseId.localeCompare(b.licenseId)).slice(0, limit).map(safeCopy) : [];
    },
    async completeRunLicense({ tenantId, runId: runIdValue, licenseId, state = "completed", failureCode = null, evaluatedCount = 0, notEvaluatedCount = 0, qualifyingCount = 0 } = {}) {
      const record = runLicenses.get(tenantKey(tenantId, runIdValue))?.get(licenseId);
      if (!record || record.state !== "pending") return null;
      Object.assign(record, { state, failureCode, evaluatedCount, notEvaluatedCount, qualifyingCount, updatedAt: iso(now()) });
      return safeCopy(record);
    },
    async countRunLicenses({ tenantId, runId: runIdValue } = {}) {
      const rows = [...(runLicenses.get(tenantKey(tenantId, runIdValue))?.values() ?? [])];
      return {
        total: rows.length,
        pending: rows.filter(row => row.state === "pending").length,
        completed: rows.filter(row => row.state === "completed").length,
        notEvaluated: rows.filter(row => row.state === "not_evaluated").length,
        evaluatedCount: rows.reduce((total, row) => total + row.evaluatedCount, 0),
        notEvaluatedCount: rows.reduce((total, row) => total + row.notEvaluatedCount, 0),
        qualifyingCount: rows.reduce((total, row) => total + row.qualifyingCount, 0),
      };
    },

    async getOpenCaseByLicense({ tenantId, licenseId } = {}) {
      const caseId = openCaseByLicense.get(tenantKey(tenantId, licenseId));
      return caseId ? safeCopy(cases.get(tenantKey(tenantId, caseId))) : null;
    },
    async createOrUpdateCase({ tenantId, licenseId, alias, occurrenceDate, now: eventTime = now() } = {}) {
      const openKey = tenantKey(tenantId, licenseId);
      const openId = openCaseByLicense.get(openKey);
      const stamp = iso(eventTime);
      if (openId) {
        const record = cases.get(tenantKey(tenantId, openId));
        if (occurrenceDate < record.firstOccurrence) record.firstOccurrence = occurrenceDate;
        if (occurrenceDate > record.latestOccurrence) record.latestOccurrence = occurrenceDate;
        if (alias) record.alias = alias.slice(0, 160);
        record.updatedAt = stamp;
        return safeCopy(record);
      }
      const caseId = id("case");
      const record = { tenantId, caseId, licenseId, alias: typeof alias === "string" ? alias.slice(0, 160) : null, state: "open", firstOccurrence: occurrenceDate, latestOccurrence: occurrenceDate, supportStatus: "unreported", supportResponse: null, supportResponseAt: null, measuredRecovery: "not_established", recoveryDate: null, firstMarkedSentAt: null, lastMarkedSentAt: null, createdAt: stamp, updatedAt: stamp };
      cases.set(tenantKey(tenantId, caseId), record);
      openCaseByLicense.set(openKey, caseId);
      return safeCopy(record);
    },
    async setCaseRecovery({ tenantId, caseId, reportingDate, recovered } = {}) {
      const record = cases.get(tenantKey(tenantId, caseId));
      if (!record) return null;
      record.measuredRecovery = recovered ? "recovered" : "not_established";
      record.recoveryDate = recovered ? reportingDate : null;
      record.updatedAt = iso(now());
      return safeCopy(record);
    },
    async listCases({ tenantId, state, limit = 200 } = {}) {
      const latestByCase = new Map();
      for (const row of evidence.values()) {
        if (row.tenantId !== tenantId) continue;
        const prior = latestByCase.get(row.caseId);
        if (!prior || row.reportingDate > prior.reportingDate || row.reportingDate === prior.reportingDate && row.observedAt > prior.observedAt) latestByCase.set(row.caseId, row);
      }
      return [...cases.values()].filter(row => row.tenantId === tenantId && (!state || row.state === state))
        .sort((a, b) => b.latestOccurrence.localeCompare(a.latestOccurrence)).slice(0, Math.min(5000, limit)).map(row => safeCopy({ ...row, latestEvidence: latestByCase.get(row.caseId) ?? null }));
    },
    async countCases({ tenantId, state, supportStatus } = {}) {
      return [...cases.values()].filter(row => row.tenantId === tenantId && (!state || row.state === state) && (!supportStatus || row.supportStatus === supportStatus)).length;
    },
    async getCase({ tenantId, caseId } = {}) {
      const record = cases.get(tenantKey(tenantId, caseId));
      return record ? safeCopy(record) : null;
    },
    async updateCase({ tenantId, caseId, patch = {} } = {}) {
      const record = cases.get(tenantKey(tenantId, caseId));
      if (!record) return null;
      Object.assign(record, safeCopy(patch), { updatedAt: iso(now()) });
      if (record.state !== "open") openCaseByLicense.delete(tenantKey(tenantId, record.licenseId));
      if (patch.state === "open") openCaseByLicense.set(tenantKey(tenantId, record.licenseId), caseId);
      return safeCopy(record);
    },
    async addEvidence(value = {}) {
      const itemKey = tenantKey(value.tenantId, `${value.runId}:${value.licenseId}:${value.reportingDate}`);
      const priorId = evidenceByRunItem.get(itemKey);
      if (priorId) return safeCopy(evidence.get(tenantKey(value.tenantId, priorId)));
      const record = { ...safeCopy(value), evidenceId: value.evidenceId ?? id("evidence"), createdAt: iso(value.createdAt ?? now()) };
      evidence.set(tenantKey(value.tenantId, record.evidenceId), record);
      evidenceByRunItem.set(itemKey, record.evidenceId);
      return safeCopy(record);
    },
    async listEvidence({ tenantId, caseId, runId: runIdValue, reportingDate } = {}) {
      return [...evidence.values()].filter(row => row.tenantId === tenantId && (!caseId || row.caseId === caseId) && (!runIdValue || row.runId === runIdValue) && (!reportingDate || row.reportingDate === reportingDate))
        .sort((a, b) => a.reportingDate.localeCompare(b.reportingDate) || a.observedAt.localeCompare(b.observedAt)).map(safeCopy);
    },

    async createDraft(value = {}) {
      const versionKey = tenantKey(value.tenantId, `${value.reportingDate}:${value.kind}`);
      const version = (draftsByVersion.get(versionKey) ?? 0) + 1;
      draftsByVersion.set(versionKey, version);
      const draftId = value.draftId ?? id("draft");
      const record = { ...safeCopy(value), draftId, version, caseCount: (value.caseIds ?? []).length, evidenceCount: (value.evidence ?? []).length, state: "draft", evidenceStale: false, markedSentAt: null, markedSentBy: null };
      drafts.set(tenantKey(value.tenantId, draftId), record);
      return safeCopy(record);
    },
    async getDraft({ tenantId, draftId } = {}) {
      const record = drafts.get(tenantKey(tenantId, draftId));
      return record ? safeCopy(record) : null;
    },
    async listDrafts({ tenantId, reportingDate, limit = 100 } = {}) {
      return [...drafts.values()].filter(row => row.tenantId === tenantId && (!reportingDate || row.reportingDate === reportingDate))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit).map(safeCopy);
    },
    async updateDraft({ tenantId, draftId, patch = {} } = {}) {
      const record = drafts.get(tenantKey(tenantId, draftId));
      if (!record || record.state !== "draft") return null;
      Object.assign(record, safeCopy(patch), { updatedAt: iso(now()) });
      return safeCopy(record);
    },
    async markDraftSent({ tenantId, draftId, subjectId, markedAt = now() } = {}) {
      const record = drafts.get(tenantKey(tenantId, draftId));
      if (!record || record.state !== "draft") return null;
      const stamp = iso(markedAt);
      record.state = "marked_sent";
      record.markedSentAt = stamp;
      record.markedSentBy = subjectId;
      record.updatedAt = stamp;
      for (const caseId of record.caseIds ?? []) {
        const item = cases.get(tenantKey(tenantId, caseId));
        if (!item || item.state !== "open") continue;
        item.supportStatus = item.supportStatus === "responded" ? "responded" : "waiting";
        item.firstMarkedSentAt ??= stamp;
        item.lastMarkedSentAt = stamp;
        item.updatedAt = stamp;
      }
      return safeCopy(record);
    },
    async markDraftsStaleForCase({ tenantId, caseId } = {}) {
      let count = 0;
      for (const record of drafts.values()) {
        if (record.tenantId !== tenantId || record.state !== "draft" || !record.caseIds?.includes(caseId)) continue;
        record.evidenceStale = true;
        record.updatedAt = iso(now());
        count += 1;
      }
      return count;
    },
    async markDraftsStaleForDate({ tenantId, reportingDate } = {}) {
      let changed = 0;
      for (const draft of drafts.values()) {
        if (draft.tenantId !== tenantId || draft.reportingDate !== reportingDate || draft.state !== "draft") continue;
        draft.evidenceStale = true;
        draft.updatedAt = iso(now());
        changed += 1;
      }
      return changed;
    },
    async exportEvidence({ tenantId, caseIds = [], reportingDate } = {}) {
      const allowed = new Set(caseIds);
      return [...evidence.values()].filter(row => row.tenantId === tenantId && (!allowed.size || allowed.has(row.caseId)) && (!reportingDate || row.reportingDate === reportingDate)).map(safeCopy);
    },
  };
  return Object.freeze(store);
}
