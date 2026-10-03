import { parseInstant } from "./daily-allocations.mjs";

// Server-to-server normalized contract. There is deliberately no live adapter,
// route, token, or provider write in this module. Provider semantics must be
// independently certified before an adapter may supply this evidence.
export const HISTORICAL_ULO_CONTRACT_VERSION = 1;
export const HISTORICAL_ULO_MAX_AGE_MS = 15 * 60 * 1000;
const ID = /^[A-Za-z0-9:_-]{1,160}$/;
const MICROS = /^-?(?:0|[1-9]\d{0,29})$/;
const EXACT = new Set(["direct-ulo-credit", "historical-owner-share"]);
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const id = value => typeof value === "string" && ID.test(value);
function instant(value) {
  if (typeof value !== "string") return null;
  const match = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(\d{1,9}))?Z$/.exec(value);
  // Date.parse truncates submillisecond fractions. Never let that truncation
  // change an earning, lease, finality or freshness boundary.
  if (!match || /[1-9]/.test((match[1] ?? "").slice(3))) return null;
  return parseInstant(value);
}
const period = value => plain(value) && instant(value.startAt) !== null && instant(value.endAt) !== null && instant(value.startAt) < instant(value.endAt);
const samePeriod = (a, b) => period(a) && period(b) && a.startAt === b.startAt && a.endAt === b.endAt;
const micros = value => typeof value === "string" && MICROS.test(value) && value !== "-0";
const bps = value => Number.isInteger(value) && value >= 0 && value <= 10000;
function roundedRatio(amount, numerator, denominator) {
  const product = amount * BigInt(numerator);
  const magnitude = product < 0n ? -product : product;
  const divisor = BigInt(denominator);
  const rounded = magnitude / divisor + (2n * (magnitude % divisor) >= divisor ? 1n : 0n);
  return product < 0n ? -rounded : rounded;
}

/**
 * `expected` is derived from a server-owned claim/policy record, never a claim
 * upload. `contract` is an independently reviewed provider semantics record,
 * never a flag copied from an HTTP response. No current contract is certified.
 * Negative adjustments are retained; sums use BigInt and remain decimal text.
 */
export function evaluateHistoricalUloEvidence({ expected, snapshot, contract, nowMs = Date.now() }) {
  const unknown = reason => ({
    contractVersion: HISTORICAL_ULO_CONTRACT_VERSION,
    outcome: "unknown", amount: null, thresholdComparison: "unknown",
    reasonCodes: [reason],
  });
  if (!plain(expected) || !["tenantId", "claimantSubject", "ownerSubject", "licenseId", "leaseId", "policyId"].every(key => id(expected[key]))
    || !period(expected.period) || !Array.isArray(expected.rewardCategories) || expected.rewardCategories.length === 0
    || expected.rewardCategories.length > 50 || expected.rewardCategories.some(value => !id(value))
    || new Set(expected.rewardCategories).size !== expected.rewardCategories.length) return unknown("CLAIM_POLICY_BINDING_INVALID");
  if (!plain(contract) || contract.status !== "certified" || !id(contract.id) || !id(contract.revision)
    || !EXACT.has(contract.basis) || contract.unit !== "UP" || contract.periodBasis !== "earnedAt-utc"
    || contract.corrections !== "signed-effective-period" || contract.retention !== "complete"
    || contract.finality !== "period-final" || !Number.isSafeInteger(contract.maxAgeMs)
    || contract.maxAgeMs < 1 || contract.maxAgeMs > HISTORICAL_ULO_MAX_AGE_MS
    || (contract.basis === "historical-owner-share" && (contract.rounding !== "per-allocation-half-away-from-zero"
      || contract.shareParity !== "same-gross-basis-no-recipient-adjustments"
      || contract.amountRepresentation !== "certified-gross-with-recipient-rounding"))) return unknown("PROVIDER_CONTRACT_UNVERIFIED");
  if (!plain(snapshot) || snapshot.version !== HISTORICAL_ULO_CONTRACT_VERSION || snapshot.contractId !== contract.id
    || snapshot.contractRevision !== contract.revision || snapshot.basis !== contract.basis || snapshot.unit !== "UP"
    || !id(snapshot.snapshotId) || !id(snapshot.revision) || !samePeriod(snapshot.period, expected.period)
    || !Array.isArray(snapshot.rewardCategories) || snapshot.rewardCategories.length !== expected.rewardCategories.length
    || new Set(snapshot.rewardCategories).size !== expected.rewardCategories.length
    || snapshot.rewardCategories.some(category => !expected.rewardCategories.includes(category))
    || !["tenantId", "claimantSubject", "ownerSubject", "licenseId", "leaseId", "policyId"].every(key => snapshot[key] === expected[key])) return unknown("SOURCE_BINDING_MISMATCH");
  const observed = instant(snapshot.observedAt), finalized = instant(snapshot.finalizedAt);
  if (!Number.isSafeInteger(nowMs) || observed === null || finalized === null || observed > nowMs
    || nowMs - observed > contract.maxAgeMs || finalized < instant(expected.period.endAt) || finalized > observed) return unknown("SOURCE_STALE_OR_UNFINALIZED");
  if (!plain(snapshot.coverage) || snapshot.coverage.status !== "complete" || snapshot.coverage.retention !== "complete"
    || snapshot.coverage.corrections !== "complete" || snapshot.coverage.headRevision !== snapshot.revision
    || snapshot.coverage.tailRevision !== snapshot.revision || snapshot.coverage.filtersVerified !== true
    || snapshot.coverage.terminalPageConfirmed !== true || !Array.isArray(snapshot.rows) || snapshot.rows.length > 200000
    || snapshot.coverage.expectedRowCount !== snapshot.rows.length) return unknown("EARNINGS_COVERAGE_UNKNOWN");
  const seen = new Set();
  const byId = new Map(snapshot.rows.filter(plain).map(row => [row.id, row]));
  const leaseRevisions = new Map();
  let total = 0n;
  for (const row of snapshot.rows) {
    if (!plain(row) || !id(row.id) || seen.has(row.id) || !micros(row.amountMicros)
      || row.licenseId !== expected.licenseId || row.leaseId !== expected.leaseId
      || !id(row.category) || !expected.rewardCategories.includes(row.category)
      || row.revision !== snapshot.revision || !["earning", "adjustment"].includes(row.kind)
      || (row.kind === "adjustment" && !id(row.adjustsAllocationId))) return unknown("ALLOCATION_EVIDENCE_INVALID");
    seen.add(row.id);
    const earned = instant(row.earnedAt);
    if (earned === null || earned < instant(expected.period.startAt) || earned >= instant(expected.period.endAt)) return unknown("ALLOCATION_PERIOD_MISMATCH");
    const amount = BigInt(row.amountMicros);
    if (row.kind === "adjustment") {
      const original = byId.get(row.adjustsAllocationId);
      if (!original || original.kind !== "earning" || !["licenseId", "leaseId", "category", "beneficiarySubject", "perspective", "type", "earnedAt"].every(key => original[key] === row[key])
        || (contract.basis === "historical-owner-share" && original.historicalLease?.revision !== row.historicalLease?.revision)) return unknown("CORRECTION_BINDING_UNVERIFIED");
    }
    if (contract.basis === "direct-ulo-credit") {
      if (row.type !== "license_operator" || row.beneficiarySubject !== expected.claimantSubject
        || row.perspective !== "ulo-net-credit") return unknown("CLAIMANT_ATTRIBUTION_UNVERIFIED");
      total += amount;
    } else {
      const lease = row.historicalLease;
      if (row.type !== "license_owner" || row.beneficiarySubject !== expected.ownerSubject
        || row.perspective !== "uno-net-credit" || !plain(lease) || !id(lease.revision)
        || lease.leaseId !== expected.leaseId || lease.licenseId !== expected.licenseId
        || lease.ownerSubject !== expected.ownerSubject || lease.operatorSubject !== expected.claimantSubject
        || instant(lease.validFrom) === null || instant(lease.validThrough) === null
        || instant(lease.validFrom) > earned || instant(lease.validThrough) <= earned
        || !bps(lease.unoShareBps) || !bps(lease.uloShareBps) || lease.unoShareBps === 0
        || lease.unoShareBps + lease.uloShareBps !== 10000
        || contract.rounding !== "per-allocation-half-away-from-zero"
        || contract.shareParity !== "same-gross-basis-no-recipient-adjustments") return unknown("HISTORICAL_SPLIT_UNVERIFIED");
      const leaseIdentity = JSON.stringify(["leaseId", "licenseId", "ownerSubject", "operatorSubject", "validFrom", "validThrough", "unoShareBps", "uloShareBps"].map(key => lease[key]));
      if (leaseRevisions.has(lease.revision) && leaseRevisions.get(lease.revision).identity !== leaseIdentity) return unknown("HISTORICAL_LEASE_REVISION_CONFLICT");
      leaseRevisions.set(lease.revision, { identity: leaseIdentity, from: instant(lease.validFrom), through: instant(lease.validThrough) });
      // Rounded owner-net micros cannot be inverted to reconstruct exact ULO
      // micros. Require the certified gross amount and verify the owner share
      // against it before independently rounding the operator share.
      if (!micros(row.grossAmountMicros)) return unknown("HISTORICAL_GROSS_UNVERIFIED");
      const gross = BigInt(row.grossAmountMicros);
      if (roundedRatio(gross, lease.unoShareBps, 10000) !== amount) return unknown("HISTORICAL_OWNER_AMOUNT_MISMATCH");
      total += roundedRatio(gross, lease.uloShareBps, 10000);
    }
  }
  // Different revision IDs cannot describe simultaneous effective states for
  // this one bound lease. Half-open adjacent intervals remain valid. Sorting
  // unique revisions avoids a quadratic comparison on large allocation walks.
  const intervals = [...leaseRevisions.values()].sort((a, b) => a.from - b.from);
  for (let index = 1; index < intervals.length; index++) {
    if (intervals[index - 1].through > intervals[index].from) return unknown("HISTORICAL_LEASE_INTERVAL_CONFLICT");
  }
  return {
    contractVersion: HISTORICAL_ULO_CONTRACT_VERSION, outcome: "evidence_verified",
    binding: Object.fromEntries(["tenantId", "claimantSubject", "licenseId", "leaseId", "policyId"].map(key => [key, expected[key]])),
    amount: { valueMicros: total.toString(), unit: "UP", perspective: "historical-ulo-net", period: { ...expected.period }, basis: contract.basis },
    source: { snapshotId: snapshot.snapshotId, revision: snapshot.revision, contractId: contract.id, contractRevision: contract.revision,
      observedAt: snapshot.observedAt, finalizedAt: snapshot.finalizedAt, coverage: "complete", rowCount: snapshot.rows.length },
    // Eligibility (including the 5 UP threshold) remains the CCV policy owner.
    thresholdComparison: "unknown", reasonCodes: [],
  };
}
