import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EARLY_MATCH_VERIFY_ROUTE,
  buildEarlyMatchVerificationResponse,
  parseAllowedEarlyMatchTenants,
  parseEarlyMatchVerifyBody,
  parseVisibleLicenseIdentifier,
  matchesVisibleLicenseIdentifier,
  verifyEarlyMatchServiceAuthorization,
} from "./early-match-integration.mjs";

const TENANT = `acct_${"a".repeat(32)}`;
const CLAIM = "00000000-0000-4000-8000-000000000001";
const LICENSE = "license-1";

describe("CCV early match integration contract", () => {
  it("keeps the API outside the browser read registry and uses one fixed route", () => {
    assert.equal(EARLY_MATCH_VERIFY_ROUTE, "/api/integrations/ccv/early-match/verify");
  });

  it("accepts bounded exact or visible truncated selectors only for configured tenant accounts", () => {
    const allowed = parseAllowedEarlyMatchTenants(`${TENANT},acct_${"b".repeat(32)}`);
    assert.equal(allowed.size, 2);
    assert.deepEqual(parseEarlyMatchVerifyBody({ version: 2, accountId: TENANT, claims: [{ claimId: CLAIM, licenseId: LICENSE }] }, allowed), {
      version: 2,
      accountId: TENANT,
      claims: [{ claimId: CLAIM, licenseId: LICENSE }],
    });
    assert.deepEqual(parseEarlyMatchVerifyBody({ version: 2, accountId: TENANT, claims: [{ claimId: CLAIM, visibleIdentifier: "lic…nse-1" }] }, allowed).claims[0], {
      claimId: CLAIM,
      visibleIdentifier: "lic…nse-1",
    });
    assert.deepEqual(parseVisibleLicenseIdentifier("lic…nse-1"), ["LIC", "NSE-1"]);
    assert.equal(matchesVisibleLicenseIdentifier("license-1", "lic…nse-1"), true);
    assert.equal(matchesVisibleLicenseIdentifier("licence-1", "lic…nse-1"), false);
    assert.equal(matchesVisibleLicenseIdentifier("license-2", "lic…nse-1"), false);
  });

  it("rejects the old contract version whose coverage field had different semantics", () => {
    assert.throws(() => parseEarlyMatchVerifyBody({
      version: 1,
      accountId: TENANT,
      claims: [{ claimId: CLAIM, licenseId: LICENSE }],
    }, new Set([TENANT])), { code: "CCV_EARLY_MATCH_REQUEST_INVALID" });
  });

  it("rejects caller wallet/node selectors, malformed IDs, duplicate correlations, and oversized batches", () => {
    const allowed = new Set([TENANT]);
    const parse = value => parseEarlyMatchVerifyBody(value, allowed);
    assert.throws(() => parse({ version: 2, accountId: TENANT, walletAddress: "0xabc", claims: [{ claimId: CLAIM, licenseId: LICENSE }] }), { code: "CCV_EARLY_MATCH_REQUEST_INVALID" });
    assert.throws(() => parse({ version: 2, accountId: TENANT, claims: [{ claimId: CLAIM, licenseId: LICENSE, nodeId: "foreign" }] }), { code: "CCV_EARLY_MATCH_REQUEST_INVALID" });
    assert.throws(() => parse({ version: 2, accountId: TENANT, claims: [{ claimId: "claim", licenseId: LICENSE }] }), { code: "CCV_EARLY_MATCH_REQUEST_INVALID" });
    assert.throws(() => parse({ version: 2, accountId: TENANT, claims: [{ claimId: CLAIM, licenseId: "bad id" }] }), { code: "CCV_EARLY_MATCH_REQUEST_INVALID" });
    assert.throws(() => parse({ version: 2, accountId: TENANT, claims: [{ claimId: CLAIM, visibleIdentifier: "ab…123" }] }), { code: "CCV_EARLY_MATCH_REQUEST_INVALID" });
    assert.throws(() => parse({ version: 2, accountId: TENANT, claims: [{ claimId: CLAIM, licenseId: LICENSE }, { claimId: CLAIM, licenseId: LICENSE }] }), { code: "CCV_EARLY_MATCH_REQUEST_INVALID" });
    assert.throws(() => parse({ version: 2, accountId: TENANT, claims: Array.from({ length: 26 }, (_, index) => ({ claimId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, licenseId: LICENSE })) }), { code: "CCV_EARLY_MATCH_REQUEST_INVALID" });
    assert.throws(() => parse({ version: 2, accountId: `acct_${"c".repeat(32)}`, claims: [{ claimId: CLAIM, licenseId: LICENSE }] }), { code: "CCV_EARLY_MATCH_TENANT_NOT_ALLOWED" });
    assert.throws(() => parseAllowedEarlyMatchTenants("invalid"), { code: "CCV_EARLY_MATCH_CONFIG_INVALID" });
  });

  it("authenticates only a bounded bearer credential and fails closed when config is absent", async () => {
    const secret = "s".repeat(48);
    assert.equal(await verifyEarlyMatchServiceAuthorization(`Bearer ${secret}`, secret), true);
    assert.equal(await verifyEarlyMatchServiceAuthorization(`Bearer ${"x".repeat(48)}`, secret), false);
    assert.equal(await verifyEarlyMatchServiceAuthorization(secret, secret), false);
    assert.equal(await verifyEarlyMatchServiceAuthorization(`Bearer ${secret}`, undefined), false);
    assert.equal(await verifyEarlyMatchServiceAuthorization(`Bearer ${"x".repeat(1000)}`, secret), false);
  });

  it("never promotes lifetime UPS and a current split into historical eligibility", () => {
    const request = { version: 2, accountId: TENANT, claims: [{ claimId: CLAIM, licenseId: LICENSE }] };
    const snapshot = {
      snapshotId: "scan-snapshot-1",
      source: "upstream",
      coverage: "complete",
      totalLicenses: 1,
      startedAt: "2026-09-29T10:00:00.000Z",
      fetchedAt: "2026-09-29T10:00:05.000Z",
    };
    const evidenceByClaim = new Map([[CLAIM, {
      ownershipCheck: "verified",
      canonicalLicenseId: LICENSE,
      nodeId: "node-1",
      matchMethod: "prefix_suffix_unique",
      candidateCount: 1,
      inventoryCoverage: "complete",
      inventoryIndexedAt: "2026-09-29T09:59:00.000Z",
      upsAllMicros: 5_500_000,
      distribution: { unoPercentage: 45, uloPercentage: 55, source: "active-lease" },
      lease: { startAt: "2026-09-01T00:00:00.000Z", endAt: "2027-09-01T00:00:00.000Z" },
    }]]);

    const result = buildEarlyMatchVerificationResponse({ request, snapshot, evidenceByClaim });
    const item = result.claims[0];
    assert.equal(result.contractVersion, 2);
    assert.equal(result.sourceSnapshotId, "scan-snapshot-1");
    assert.equal(item.outcome, "review_required");
    assert.equal(item.license.ownershipCheck, "verified");
    assert.equal(item.license.matchMethod, "prefix_suffix_unique");
    assert.equal(item.license.candidateCount, 1);
    assert.equal(item.license.inventoryCoverage, "complete");
    assert.equal(item.amount.valueMicros, "5500000");
    assert.equal(item.amount.perspective, "unknown");
    assert.equal(item.eligibleRewardCategories, "unknown");
    assert.equal(item.split.unoShareBps, 4500);
    assert.equal(item.split.uloShareBps, 5500);
    assert.equal(item.split.historicalApplicability, "unknown");
    assert.equal(item.split.allocationSemantics, "unknown");
    assert.equal(item.assignment.claimantBinding, "unknown");
    assert.equal(item.assignment.attribution, "unknown");
    assert.equal(item.source.providerCapturedAt, null);
    assert.equal(item.source.earningsThroughAt, null);
    assert.equal(item.source.coverage, "unknown");
    assert.equal(result.sourceSnapshot.coverage, "complete");
    assert.equal(item.thresholdComparison, "unknown");
    assert.equal(item.derivedUloMicros, null);
    assert.ok(item.reasonCodes.includes("CLAIMANT_LEASE_BINDING_UNAVAILABLE"));
  });

  it("does not serialize a missing amount as zero or claim ownership after a failed lookup", () => {
    const request = { version: 2, accountId: TENANT, claims: [{ claimId: CLAIM, licenseId: LICENSE }] };
    const result = buildEarlyMatchVerificationResponse({
      request,
      snapshot: null,
      evidenceByClaim: new Map([[CLAIM, { ownershipCheck: "unknown", errorCode: "LICENSE_NOT_AVAILABLE", matchMethod: "exact", candidateCount: 0 }]]),
    });
    const item = result.claims[0];
    assert.equal(item.outcome, "unavailable");
    assert.equal(item.license.ownershipCheck, "not_owned");
    assert.equal(item.amount, null);
    assert.equal(item.derivedUloMicros, null);
    assert.equal(item.source.providerCapturedAt, null);
    assert.ok(item.reasonCodes.includes("LICENSE_NOT_AVAILABLE"));
  });

  it("reports ambiguous candidates as review required without returning an earnings amount", () => {
    const request = { version: 2, accountId: TENANT, claims: [{ claimId: CLAIM, visibleIdentifier: "lic…nse-1" }] };
    const result = buildEarlyMatchVerificationResponse({
      request,
      snapshot: null,
      evidenceByClaim: new Map([[CLAIM, {
        ownershipCheck: "unknown",
        errorCode: "LICENSE_IDENTIFIER_AMBIGUOUS",
        matchMethod: "unresolved",
        candidateCount: 2,
        inventoryCoverage: "complete",
        inventoryIndexedAt: "2026-09-29T09:59:00.000Z",
      }]]),
    });
    assert.equal(result.claims[0].outcome, "review_required");
    assert.equal(result.claims[0].license.candidateCount, 2);
    assert.equal(result.claims[0].amount, null);
    assert.ok(result.claims[0].reasonCodes.includes("LICENSE_IDENTIFIER_AMBIGUOUS"));
  });
});
