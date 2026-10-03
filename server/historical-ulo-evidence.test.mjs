import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateHistoricalUloEvidence } from "./historical-ulo-evidence.mjs";

const nowMs = Date.parse("2026-10-03T12:00:00Z");
function fixture(basis = "direct-ulo-credit") {
  const expected = { tenantId: "acct_synthetic", claimantSubject: "ulo_synthetic", ownerSubject: "uno_synthetic", licenseId: "license_synthetic", leaseId: "lease_synthetic", policyId: "ccv_policy_fixture",
    period: { startAt: "2026-09-01T00:00:00Z", endAt: "2026-10-01T00:00:00Z" }, rewardCategories: ["task"] };
  const contract = { status: "certified", id: "fixture-only", revision: "v1", basis, unit: "UP", periodBasis: "earnedAt-utc", corrections: "signed-effective-period", retention: "complete", finality: "period-final", maxAgeMs: 900000,
    rounding: "per-allocation-half-away-from-zero", shareParity: "same-gross-basis-no-recipient-adjustments", amountRepresentation: "certified-gross-with-recipient-rounding" };
  const snapshot = { version: 1, ...expected, contractId: contract.id, contractRevision: contract.revision, basis, unit: "UP", snapshotId: "snapshot_fixture", revision: "ledger_v7", observedAt: "2026-10-03T11:59:00Z", finalizedAt: "2026-10-02T00:00:00Z",
    coverage: { status: "complete", retention: "complete", corrections: "complete", headRevision: "ledger_v7", tailRevision: "ledger_v7", filtersVerified: true, terminalPageConfirmed: true, expectedRowCount: 1 },
    rows: [{ id: "allocation_1", amountMicros: "5000000", licenseId: expected.licenseId, leaseId: expected.leaseId, category: "task", revision: "ledger_v7", kind: "earning", earnedAt: "2026-09-20T00:00:00Z", type: "license_operator", beneficiarySubject: expected.claimantSubject, perspective: "ulo-net-credit" }] };
  if (basis === "historical-owner-share") Object.assign(snapshot.rows[0], { amountMicros: "4500000", grossAmountMicros: "10000000", type: "license_owner", beneficiarySubject: expected.ownerSubject, perspective: "uno-net-credit", historicalLease: { revision: "lease_v2", leaseId: expected.leaseId, licenseId: expected.licenseId, ownerSubject: expected.ownerSubject, operatorSubject: expected.claimantSubject, validFrom: expected.period.startAt, validThrough: expected.period.endAt, unoShareBps: 4500, uloShareBps: 5500 } });
  return { expected, contract, snapshot, nowMs };
}
test("direct actual ULO credits are exact and do not decide eligibility", () => {
  const result = evaluateHistoricalUloEvidence(fixture());
  assert.equal(result.outcome, "evidence_verified"); assert.equal(result.amount.valueMicros, "5000000"); assert.equal(result.thresholdComparison, "unknown");
});
test("unsupported timestamp precision cannot move earnings across period or lease boundaries", () => {
  const periodInput = fixture();
  periodInput.expected.period = { ...periodInput.expected.period, startAt: "2026-09-01T00:00:00.000001Z" };
  periodInput.snapshot.period = { ...periodInput.expected.period };
  periodInput.snapshot.rows[0].earnedAt = "2026-09-01T00:00:00Z";
  assert.equal(evaluateHistoricalUloEvidence(periodInput).amount, null);
  const leaseInput = fixture("historical-owner-share");
  leaseInput.snapshot.rows[0].earnedAt = "2026-09-20T00:00:00Z";
  leaseInput.snapshot.rows[0].historicalLease.validFrom = "2026-09-20T00:00:00.000001Z";
  assert.equal(evaluateHistoricalUloEvidence(leaseInput).amount, null);
  for (const field of ["observedAt", "finalizedAt"]) {
    const input = fixture(); input.snapshot[field] = input.snapshot[field].replace("Z", ".000001Z");
    assert.equal(evaluateHistoricalUloEvidence(input).amount, null);
  }
  const earningInput = fixture(); earningInput.snapshot.rows[0].earnedAt = "2026-09-20T00:00:00.000001Z";
  assert.equal(evaluateHistoricalUloEvidence(earningInput).amount, null);
});
test("zero-padded millisecond timestamps preserve exact half-open boundaries", () => {
  const input = fixture("historical-owner-share");
  input.snapshot.rows[0].earnedAt = "2026-09-20T00:00:00.123000000Z";
  input.snapshot.rows[0].historicalLease.validFrom = "2026-09-20T00:00:00.123Z";
  assert.equal(evaluateHistoricalUloEvidence(input).amount.valueMicros, "5500000");
  input.snapshot.rows[0].historicalLease.validThrough = "2026-09-20T00:00:00.123000Z";
  assert.equal(evaluateHistoricalUloEvidence(input).amount, null);
});
test("historical owner amounts use the bound share ratio, never today's percentage", () => {
  const input = fixture("historical-owner-share");
  assert.equal(evaluateHistoricalUloEvidence(input).amount.valueMicros, "5500000");
  input.snapshot.rows[0].historicalLease.unoShareBps = 9000; input.snapshot.rows[0].historicalLease.uloShareBps = 1000;
  input.snapshot.rows[0].grossAmountMicros = "5000000";
  assert.equal(evaluateHistoricalUloEvidence(input).amount.valueMicros, "500000");
});
test("signed corrections, zero, huge decimals and per-row negative rounding remain exact", () => {
  const input = fixture("historical-owner-share");
  input.snapshot.rows[0].amountMicros = "-1"; input.snapshot.rows[0].grossAmountMicros = "-3"; Object.assign(input.snapshot.rows[0].historicalLease, { unoShareBps: 4000, uloShareBps: 6000 });
  assert.equal(evaluateHistoricalUloEvidence(input).amount.valueMicros, "-2");
  const direct = fixture(); direct.snapshot.rows.push({ ...direct.snapshot.rows[0], id: "correction_1", kind: "adjustment", adjustsAllocationId: "allocation_1", amountMicros: "-5000000" }); direct.snapshot.coverage.expectedRowCount = 2;
  assert.equal(evaluateHistoricalUloEvidence(direct).amount.valueMicros, "0");
  direct.snapshot.rows[0].amountMicros = "900719925474099300000000";
  assert.equal(evaluateHistoricalUloEvidence(direct).amount.valueMicros, "900719925474099295000000");
});
const mutations = {
  "no certified provider contract": input => { input.contract.status = "unknown"; },
  "tenant mismatch": input => { input.snapshot.tenantId = "acct_foreign"; },
  "claimant mismatch": input => { input.snapshot.claimantSubject = "ulo_foreign"; },
  "wrong period": input => { input.snapshot.period = { ...input.expected.period, endAt: "2026-10-02T00:00:00Z" }; },
  "future observation": input => { input.snapshot.observedAt = "2026-10-03T12:00:01Z"; },
  "stale source": input => { input.nowMs += 900001; },
  "unfinalized period": input => { input.snapshot.finalizedAt = "2026-09-30T23:59:59Z"; },
  "incomplete pages": input => { input.snapshot.coverage.terminalPageConfirmed = false; },
  "missing row": input => { input.snapshot.coverage.expectedRowCount = 2; },
  "changed head": input => { input.snapshot.coverage.headRevision = "ledger_v8"; },
  "unknown corrections": input => { input.snapshot.coverage.corrections = "unknown"; },
  "duplicate": input => { input.snapshot.rows.push(input.snapshot.rows[0]); input.snapshot.coverage.expectedRowCount = 2; },
  "wrong beneficiary": input => { input.snapshot.rows[0].beneficiarySubject = "ulo_foreign"; },
  "current owner total": input => { input.snapshot.rows[0].perspective = "lifetimeUPS"; },
  "unsafe numeric amount": input => { input.snapshot.rows[0].amountMicros = 9007199254740992; },
  "end boundary excluded": input => { input.snapshot.rows[0].earnedAt = input.expected.period.endAt; },
  "referral outside policy": input => { input.snapshot.rows[0].category = "referral"; },
  "wrong lease": input => { input.snapshot.rows[0].leaseId = "other_lease"; },
  "missing category filter": input => { delete input.snapshot.rewardCategories; },
  "different empty category filter": input => { input.snapshot.rows = []; input.snapshot.coverage.expectedRowCount = 0; input.snapshot.rewardCategories = ["referral"]; },
  "correction without original binding": input => { input.snapshot.rows[0].kind = "adjustment"; },
};
for (const [name, mutate] of Object.entries(mutations)) test(`fails closed: ${name}`, () => {
  const input = fixture(); mutate(input); const result = evaluateHistoricalUloEvidence(input);
  assert.equal(result.outcome, "unknown"); assert.equal(result.amount, null); assert.equal(result.thresholdComparison, "unknown");
});
for (const [name, mutate] of Object.entries({
  "no historical lease": input => { delete input.snapshot.rows[0].historicalLease; },
  "different historical claimant": input => { input.snapshot.rows[0].historicalLease.operatorSubject = "other_ulo"; },
  "today's lease starts after earning": input => { input.snapshot.rows[0].historicalLease.validFrom = "2026-10-01T00:00:00Z"; },
  "zero owner share": input => { Object.assign(input.snapshot.rows[0].historicalLease, { unoShareBps: 0, uloShareBps: 10000 }); },
  "unknown share parity": input => { delete input.contract.shareParity; },
  "missing gross amount": input => { delete input.snapshot.rows[0].grossAmountMicros; },
  "inconsistent rounded owner amount": input => { input.snapshot.rows[0].amountMicros = "1"; },
})) test(`historical ratio fails closed: ${name}`, () => {
  const input = fixture("historical-owner-share"); mutate(input); assert.equal(evaluateHistoricalUloEvidence(input).amount, null);
});
test("independent gross share rounding handles inverse-ratio undercounts and overcounts exactly", () => {
  const input = fixture("historical-owner-share"); input.snapshot.rows[0].grossAmountMicros = "3"; input.snapshot.rows[0].amountMicros = "1";
  assert.equal(evaluateHistoricalUloEvidence(input).amount.valueMicros, "2");
  input.snapshot.rows[0].grossAmountMicros = "5";
  Object.assign(input.snapshot.rows[0].historicalLease, { unoShareBps: 1000, uloShareBps: 9000 });
  assert.equal(evaluateHistoricalUloEvidence(input).amount.valueMicros, "5");
  assert.equal(BigInt(input.snapshot.rows[0].amountMicros) * 9000n / 1000n, 9n, "flooring the inverse rounded owner credit overstates the actual operator credit");
  delete input.snapshot.rows[0].grossAmountMicros;
  assert.equal(evaluateHistoricalUloEvidence(input).amount, null);
});
test("empty historical evidence still requires certified representation and rounding semantics", () => {
  for (const key of ["rounding", "shareParity", "amountRepresentation"]) {
    const input = fixture("historical-owner-share"); input.snapshot.rows = []; input.snapshot.coverage.expectedRowCount = 0; delete input.contract[key]; assert.equal(evaluateHistoricalUloEvidence(input).amount, null);
  }
});
test("empty complete evidence differs from missing evidence; repeated evaluation is deterministic", () => {
  const input = fixture(); input.snapshot.rows = []; input.snapshot.coverage.expectedRowCount = 0;
  const result = evaluateHistoricalUloEvidence(input); assert.equal(result.amount.valueMicros, "0");
  assert.deepEqual(evaluateHistoricalUloEvidence(input), result); assert.equal(evaluateHistoricalUloEvidence({ ...input, snapshot: null }).amount, null);
});
test("correction targets require covered originals with the same attribution and effective earning instant", () => {
  for (const mutate of [
    input => { input.snapshot.rows[1].adjustsAllocationId = "absent"; },
    input => { input.snapshot.rows[1].adjustsAllocationId = "correction_1"; },
    input => { input.expected.rewardCategories = input.snapshot.rewardCategories = ["task", "other_task"]; input.snapshot.rows[1].category = "other_task"; },
    input => { input.snapshot.rows[1].earnedAt = "2026-09-21T00:00:00Z"; },
  ]) {
    const input = fixture(); input.snapshot.rows.push({ ...input.snapshot.rows[0], id: "correction_1", kind: "adjustment", adjustsAllocationId: "allocation_1", amountMicros: "-1" }); input.snapshot.coverage.expectedRowCount = 2;
    mutate(input); assert.equal(evaluateHistoricalUloEvidence(input).amount, null);
  }
});
test("an immutable historical lease revision cannot carry conflicting shares or validity bounds", () => {
  for (const mutate of [lease => { lease.unoShareBps = 5000; lease.uloShareBps = 5000; }, lease => { lease.validFrom = "2026-09-02T00:00:00Z"; }]) {
    const input = fixture("historical-owner-share"); input.snapshot.rows.push({ ...input.snapshot.rows[0], id: "allocation_2", historicalLease: { ...input.snapshot.rows[0].historicalLease } }); input.snapshot.coverage.expectedRowCount = 2;
    mutate(input.snapshot.rows[1].historicalLease); assert.equal(evaluateHistoricalUloEvidence(input).amount, null);
  }
});
test("distinct historical revisions with overlapping effective intervals fail closed in either row order", () => {
  for (const reverse of [false, true]) {
    const input = fixture("historical-owner-share");
    input.snapshot.rows.push({ ...input.snapshot.rows[0], id: "allocation_2", amountMicros: "9000000", historicalLease: { ...input.snapshot.rows[0].historicalLease, revision: "lease_v3", unoShareBps: 9000, uloShareBps: 1000 } });
    input.snapshot.coverage.expectedRowCount = 2;
    if (reverse) input.snapshot.rows.reverse();
    const result = evaluateHistoricalUloEvidence(input);
    assert.equal(result.outcome, "unknown"); assert.equal(result.amount, null);
    assert.deepEqual(result.reasonCodes, ["HISTORICAL_LEASE_INTERVAL_CONFLICT"]);
  }
});
test("adjacent historical revisions use exactly one split at the half-open boundary", () => {
  const input = fixture("historical-owner-share"), boundary = "2026-09-21T00:00:00Z";
  input.snapshot.rows[0].historicalLease.validThrough = boundary;
  input.snapshot.rows.push({ ...input.snapshot.rows[0], id: "allocation_2", earnedAt: boundary, amountMicros: "9000000", historicalLease: { ...input.snapshot.rows[0].historicalLease, revision: "lease_v3", validFrom: boundary, validThrough: input.expected.period.endAt, unoShareBps: 9000, uloShareBps: 1000 } });
  input.snapshot.coverage.expectedRowCount = 2;
  assert.equal(evaluateHistoricalUloEvidence(input).amount.valueMicros, "6500000");
  input.snapshot.rows[1].historicalLease.validFrom = "2026-09-20T23:59:59Z";
  assert.equal(evaluateHistoricalUloEvidence(input).amount, null);
});
