import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBroadcastAudiencesFromMassRows,
  clampGrokAudienceScanCounts,
  eligibilityMatchesMassRow,
  normalizeMassMessageRecipientRow,
  pickMassVerificationSample,
} from "./messaging-mass-recipients.mjs";
import {
  MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS,
  MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED,
} from "./license-broadcast.mjs";

const row = (licenseId, uloUserId, conversationId = "conv-1") => ({
  licenseId,
  licenseAlias: `alias-${licenseId}`,
  leaseId: `lease-${licenseId}`,
  conversationId,
  uloUserId,
});

test("normalizeMassMessageRecipientRow retains null conversationId for downstream filtering", () => {
  const withoutConversation = normalizeMassMessageRecipientRow(row("a", "ulo-1", null));
  assert.equal(withoutConversation.conversationId, null);
  assert.ok(normalizeMassMessageRecipientRow(row("a", "ulo-1")));
});

test("buildBroadcastAudiencesFromMassRows dedupes ULOs and filters bound licenses", () => {
  const bound = new Set(["lic-1", "lic-2"]);
  const rows = [
    row("lic-1", "ulo-1"),
    row("lic-2", "ulo-1"),
    row("lic-3", "ulo-2"),
    row("lic-4", "ulo-3", null),
  ];
  const bundle = buildBroadcastAudiencesFromMassRows(rows, { boundLicenseIds: bound, maxRecipients: 100 });
  const all = bundle.segments[MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS];
  const boundSeg = bundle.segments[MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED];
  assert.equal(all.eligibleRecipients, 2);
  assert.equal(all.eligibleUlos, 2);
  assert.equal(all.coverage.state, "complete");
  assert.equal(boundSeg.eligibleRecipients, 2);
  assert.deepEqual(boundSeg.recipients.map(r => r.licenseId).sort(), ["lic-1", "lic-2"]);
});

test("eligibilityMatchesMassRow accepts matching eligibility", () => {
  const mass = normalizeMassMessageRecipientRow(row("lic-1", "ulo-1", "conv-9"));
  const eligibility = [{
    isEligible: true,
    unoUserId: "subject",
    uloUserId: "ulo-1",
    conversationId: "conv-9",
  }];
  assert.equal(eligibilityMatchesMassRow(mass, eligibility, "subject").ok, true);
});

test("checkedLicenses counts only bound portal rows and satisfies scan CHECK", () => {
  const bound = new Set(Array.from({ length: 3338 }, (_, index) => `bound-${index}`));
  const rows = [
    ...Array.from({ length: 3493 }, (_, index) => row(`extra-${index}`, `ulo-${index}`)),
    ...Array.from({ length: 100 }, (_, index) => row(`bound-${index}`, `ulo-b-${index}`)),
  ];
  const bundle = buildBroadcastAudiencesFromMassRows(rows, { boundLicenseIds: bound, maxRecipients: 5000 });
  assert.equal(bundle.sourceRowCount, rows.length);
  assert.equal(bundle.checkedLicenses, 100);
  for (const audienceId of [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED]) {
    const segment = bundle.segments[audienceId];
    assert.ok(segment.checkedLicenses <= segment.boundLeasedLicenses);
    const clamped = clampGrokAudienceScanCounts({
      boundLeasedTotal: segment.boundLeasedLicenses,
      checkedLicenses: segment.checkedLicenses,
      eligibleRecipients: segment.eligibleRecipients,
      eligibleUlos: segment.eligibleUlos,
    });
    assert.ok(clamped.checkedLicenses <= clamped.boundLeasedTotal);
  }
});

test("pickMassVerificationSample returns bounded random sample", () => {
  const rows = Array.from({ length: 20 }, (_, index) => row(`lic-${index}`, `ulo-${index}`));
  const sample = pickMassVerificationSample(rows, 5);
  assert.equal(sample.length, 5);
});
