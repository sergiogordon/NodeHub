import assert from "node:assert/strict";
import { test } from "node:test";
import { describeLicensePassTerms, isCompleteLicenseSnapshot, licensePassEligibility, resolveLicensePassHandoff } from "../src/lib/license-pass.ts";

// A pass hands one license to a new device, so only the provider's own
// unleased-and-unassigned state is pass-ready. Anything unreported is never
// treated as readiness.
test("license pass eligibility only offers the provider's unleased, unassigned state", () => {
  assert.deepEqual(
    ["ready", "state", "label"].map(key => licensePassEligibility({ id: "a", isLeased: false, isBound: false })[key]),
    [true, "ready", "Pass-ready"],
  );
  assert.equal(licensePassEligibility({ id: "a", isLeased: true, isBound: false }).label, "Awaiting device");
  assert.equal(licensePassEligibility({ id: "a", isLeased: true, isBound: false, leaseTo: "2028-09-01" }).detail, "A lease is already open with no device attached, ending Sep 1, 2028. An open lease is not available to pass on.");
  assert.equal(licensePassEligibility({ id: "a", isLeased: false, isBound: true, deviceName: "rig-12" }).detail, "Already assigned to rig-12.");
  assert.equal(licensePassEligibility({ id: "a", isLeased: false, isBound: true }).detail, "Already assigned to another device.");
  assert.equal(licensePassEligibility({ id: "a", isLeased: false, isBound: false, flagged: true, flagReason: "abuse" }).detail, "Flagged by the provider - abuse");
  assert.equal(licensePassEligibility({ id: "a", isLeased: false, isBound: false, inTransit: true }).label, "In transit");
  // Unreported device state and an unreported lease state both fail closed.
  assert.equal(licensePassEligibility({ id: "a", isLeased: false }).state, "unverified");
  assert.equal(licensePassEligibility({ id: "a" }).state, "unverified");
  assert.equal(licensePassEligibility({ id: "a" }).ready, false);
});

test("a handoff is scoped to the account that prepared it", () => {
  const licenses = [{ id: "license-1", alias: "Alpha", isLeased: false, isBound: false }];
  const foreign = resolveLicensePassHandoff({ handoff: { identity: "wallet-a", licenseIds: ["license-1"] }, identity: "wallet-b", licenses });
  assert.equal(foreign.accountScoped, false);
  assert.deepEqual(foreign.selections, []);
  assert.equal(foreign.readyCount, 0);

  const own = resolveLicensePassHandoff({ handoff: { identity: "wallet-a", licenseIds: ["license-1"] }, identity: "wallet-a", licenses });
  assert.equal(own.accountScoped, true);
  assert.deepEqual(own.selections.map(selection => selection.id), ["license-1"]);
  assert.equal(own.readyCount, 1);

  // A signed-out session cannot inherit the selection either.
  assert.equal(resolveLicensePassHandoff({ handoff: { identity: "wallet-a", licenseIds: ["license-1"] }, identity: undefined, licenses }).accountScoped, false);
  assert.deepEqual(resolveLicensePassHandoff({ handoff: null, identity: "wallet-a", licenses }), { accountScoped: true, selections: [], readyCount: 0, ineligibleCount: 0, missingCount: 0 });
});

test("stale and missing handed-off licenses are named individually", () => {
  const handoff = { identity: "wallet-a", licenseIds: ["license-1", "license-2", "license-3", "license-1"] };
  // license-1 was pass-ready at handoff time and is leased now; license-2 is
  // flagged; license-3 is gone from the account entirely.
  const resolution = resolveLicensePassHandoff({ handoff, identity: "wallet-a", licenses: [
    { id: "license-1", alias: "Alpha", isLeased: true, isBound: false },
    { id: "license-2", alias: "Beta", isLeased: false, isBound: false, flagged: true },
  ] });
  // The repeated ID is de-duplicated, and the handoff order is preserved so
  // "selected first" stays deterministic.
  assert.deepEqual(resolution.selections.map(selection => selection.id), ["license-1", "license-2", "license-3"]);
  assert.equal(resolution.readyCount, 0);
  assert.equal(resolution.ineligibleCount, 2);
  assert.equal(resolution.missingCount, 1);
  assert.equal(resolution.selections[0].eligibility.label, "Awaiting device");
  assert.equal(resolution.selections[1].eligibility.label, "Flagged");
  assert.equal(resolution.selections[2].license, null);
  assert.equal(resolution.selections[2].eligibility.state, "missing");
  assert.match(resolution.selections[2].eligibility.detail, /not in the current complete account snapshot/);
});

test("the current snapshot decides eligibility, not the handoff that produced it", () => {
  const handoff = { identity: "wallet-a", licenseIds: ["license-1"] };
  const before = resolveLicensePassHandoff({ handoff, identity: "wallet-a", licenses: [{ id: "license-1", isLeased: false, isBound: false }] });
  const after = resolveLicensePassHandoff({ handoff, identity: "wallet-a", licenses: [{ id: "license-1", isLeased: false, isBound: true }] });
  assert.equal(before.selections[0].eligibility.ready, true);
  assert.equal(after.selections[0].eligibility.ready, false);
  assert.equal(after.selections[0].eligibility.label, "Assigned");
  // An empty snapshot cannot confirm anything, so the handoff revalidates to
  // "not in snapshot" rather than falling back to the state it was made in.
  const withoutSnapshot = resolveLicensePassHandoff({ handoff, identity: "wallet-a", licenses: [] });
  assert.equal(withoutSnapshot.selections[0].eligibility.state, "missing");
  assert.equal(withoutSnapshot.missingCount, 1);
});

test("snapshot precedence keeps a building index out of the local selection path", () => {
  assert.equal(isCompleteLicenseSnapshot({ state: "complete" }), true);
  assert.equal(isCompleteLicenseSnapshot({ state: "complete", indexing: { indexedCount: 2, providerTotal: 4 } }), true);
  assert.equal(isCompleteLicenseSnapshot({ state: "complete", detailsComplete: false, indexing: { indexedCount: 0, providerTotal: 4 } }), false);
  // Optional summary/group/credit metadata can be partial without making the
  // account's detailed license rows unsafe for pass revalidation.
  assert.equal(isCompleteLicenseSnapshot({ state: "complete", metadataComplete: false }), true);
  assert.equal(isCompleteLicenseSnapshot({ state: "building" }), false);
  assert.equal(isCompleteLicenseSnapshot(null), true); // legacy synthetic rows have no coverage marker
});

test("provider-reported defaults pass through read-only and never invent a value", () => {
  assert.deepEqual(describeLicensePassTerms({ licenseLeaseDefaultSharePercentage: 45, licenseLeaseDefaultDurationMonths: 12, licenseLeaseDefaultMinUptimePercentage: 80, licenseMarketplaceOn: false }), [
    { key: "share", label: "Default ULO share", value: "45%" },
    { key: "duration", label: "Default duration", value: "12 months" },
    { key: "uptime", label: "Default minimum uptime", value: "80%" },
    { key: "marketplace", label: "Marketplace listing", value: "Hidden" },
  ]);
  assert.deepEqual(describeLicensePassTerms({ licenseLeaseDefaultDurationMonths: 1 }).map(row => row.value), ["Not reported", "1 month", "Not reported", "Not reported"]);
  assert.deepEqual(describeLicensePassTerms(null).map(row => row.value), ["Not reported", "Not reported", "Not reported", "Not reported"]);
});
