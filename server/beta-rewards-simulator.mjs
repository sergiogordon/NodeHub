import { ProviderError } from "./provider-http.mjs";

const INVALID = "BETA_REWARDS_COMMAND_INVALID";
const DATE = "2026-10-07";
const NOTICE = "SYNTHETIC TEST ONLY — provider semantics unverified; no real reward claim, payout or support delivery.";

function fixture(id, label, uptimeBasisPoints, ownerAmountMicros, extra = {}) {
  return { id, licenseId: `synthetic-license-${id}`, label, utcDate: DATE, uptimeBasisPoints, ownerAmountMicros,
    pendingAmountMicros: "0", attribution: "mock_owner", settlement: "provisional", result: "not_run", reason: null, ...extra };
}

/** Fixed fixture integers are a mock contract, never a provider interpretation. */
export function initialRewardsState() {
  return {
    mode: "synthetic", providerSemanticsVerified: false, notice: NOTICE,
    reportingDates: [DATE], uptimeThresholdBasisPoints: 9500, rewardThresholdMicros: "100000",
    records: [
      fixture("low-reward", "High uptime, low mock reward", 9900, "50000"),
      fixture("low-uptime", "Low mock uptime", 7000, "50000"),
      fixture("normal", "Above mock reward threshold", 9800, "150000"),
      fixture("missing", "Missing uptime stays unknown", null, "50000"),
      fixture("attribution", "Owner attribution unresolved", 9900, "50000", { attribution: "unknown" }),
      fixture("pending", "Pending-only amount stays unknown", 9900, null, { pendingAmountMicros: "180000" }),
    ],
    cases: [], draft: null, runCount: 0, latestRunAt: null, revisionSimulated: false,
  };
}

function classify(record, state) {
  if (!state.reportingDates.includes(record.utcDate)) return ["unknown", "UTC reporting date does not match the fixture window."];
  if (record.attribution !== "mock_owner") return ["unknown", "Owner-share attribution is unresolved; do not infer a lease split."];
  if (!Number.isSafeInteger(record.uptimeBasisPoints) || record.uptimeBasisPoints < 0 || record.uptimeBasisPoints > 10000) return ["unknown", "Uptime is missing or invalid; it is not zero."];
  if (typeof record.ownerAmountMicros !== "string" || !/^(0|[1-9]\d{0,17})$/.test(record.ownerAmountMicros)) return ["unknown", "Owner reward is missing or invalid; pending allocations are not substituted."];
  if (record.uptimeBasisPoints <= state.uptimeThresholdBasisPoints) return ["low_uptime", "Mock uptime does not exceed the strict review threshold."];
  if (BigInt(record.ownerAmountMicros) < BigInt(state.rewardThresholdMicros)) return ["mock_review", "Mock high uptime and low provisional reward need human review."];
  return ["above_threshold", "Mock reward meets the threshold; the day remains provisional."];
}

function validateCommand(command, keys) {
  if (!command || typeof command !== "object" || Array.isArray(command) || Object.keys(command).some(key => !keys.includes(key))) throw new ProviderError(INVALID, 400);
}

/** Synchronous, JSON-only transition. Root owns beta/auth, CAS and mutation-id fences. */
export function applyRewardsAction(state, command, nowMs) {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8640000000000000) throw new ProviderError(INVALID, 400);
  if (!state || state.mode !== "synthetic" || state.providerSemanticsVerified !== false) throw new ProviderError("BETA_REWARDS_STATE_INVALID", 409);
  const next = structuredClone(state);
  const timestamp = new Date(nowMs).toISOString();
  switch (command?.action) {
    case "run_review": {
      validateCommand(command, ["action"]);
      if (next.runCount >= 100) throw new ProviderError("BETA_REWARDS_RESET_REQUIRED", 409);
      next.runCount += 1; next.latestRunAt = timestamp;
      for (const record of next.records) {
        [record.result, record.reason] = classify(record, next);
        const existing = next.cases.find(item => item.recordId === record.id);
        if (record.result === "mock_review" && !existing) next.cases.push({ caseId: `mock-case-${record.id}`, recordId: record.id, state: "open", decision: null, reviewedAt: null });
        if (record.result === "above_threshold" && existing?.state === "open") existing.state = "mock_recovered";
      }
      if (next.draft) next.draft = { ...next.draft, state: "stale" };
      return next;
    }
    case "review_case": {
      validateCommand(command, ["action", "caseId", "decision"]);
      if (!["investigate", "dismiss"].includes(command.decision)) throw new ProviderError(INVALID, 400);
      const item = next.cases.find(item => item.caseId === command.caseId);
      if (!item || item.state !== "open") throw new ProviderError("BETA_REWARDS_CASE_NOT_OPEN", 409);
      item.decision = command.decision; item.reviewedAt = timestamp;
      if (command.decision === "dismiss") item.state = "dismissed";
      if (next.draft) next.draft.state = "stale";
      return next;
    }
    case "prepare_draft": {
      validateCommand(command, ["action"]);
      const eligible = next.cases.filter(item => item.state === "open" && item.decision === "investigate" && next.records.find(row => row.id === item.recordId)?.result === "mock_review");
      if (!eligible.length) throw new ProviderError("BETA_REWARDS_REVIEW_REQUIRED", 409);
      const lines = eligible.map(item => {
        const row = next.records.find(row => row.id === item.recordId);
        return `${row.licenseId}, ${row.utcDate} UTC: mock uptime ${row.uptimeBasisPoints / 100}%, provisional mock owner amount ${row.ownerAmountMicros} micro-units.`;
      });
      next.draft = { recipient: "support@example.invalid", subject: "[SYNTHETIC TEST] Provisional reward review", body: `${NOTICE}\n\n${lines.join("\n")}\n\nMissing and pending-only rows remain unknown. These fixtures establish no real owner share, UTC boundary or settlement rule.`, state: "draft", preparedAt: timestamp, reviewedAt: null };
      return next;
    }
    case "review_draft": {
      validateCommand(command, ["action"]);
      if (!next.draft || next.draft.state !== "draft") throw new ProviderError("BETA_REWARDS_DRAFT_NOT_REVIEWABLE", 409);
      next.draft.state = "reviewed_mock"; next.draft.reviewedAt = timestamp;
      return next;
    }
    case "simulate_revision": {
      validateCommand(command, ["action"]);
      if (!next.runCount || next.revisionSimulated) throw new ProviderError("BETA_REWARDS_REVISION_NOT_AVAILABLE", 409);
      const revised = next.records.find(record => record.id === "low-reward");
      revised.ownerAmountMicros = "150000";
      revised.result = "not_run";
      revised.reason = "Mock evidence changed. Run review again before preparing a draft.";
      next.revisionSimulated = true;
      if (next.draft) next.draft.state = "stale";
      return next;
    }
    default: throw new ProviderError(INVALID, 400);
  }
}
