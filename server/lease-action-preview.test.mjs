import assert from "node:assert/strict";
import { test } from "node:test";
import { createLeaseActionPreviews, parseLeaseActionPreview } from "./lease-action-preview.mjs";

const session = { subjectId: "account-a", walletAddress: "0x" + "a".repeat(40), accessToken: "secret-token" };
const baseData = {
  source: "upstream",
  licenseId: "owned-license",
  alias: "NodeHub test",
  isBound: true,
  isLeased: true,
  lease: { startAt: "2026-09-01T00:00:00.000Z", endAt: "2027-09-09T00:00:00.000Z", sharePercentage: 40, minUptimePercentage: 70 },
  settings: { leaseDefaultSharePercentage: 45, leaseDefaultDurationMonths: 12, leaseDefaultMinUptimePercentage: 60, marketplaceOn: true },
  observedAt: "2026-09-13T00:00:00.000Z",
};

function harness(data = baseData) {
  const state = { session, now: 0, reads: 0 };
  const commands = createLeaseActionPreviews({
    now: () => state.now,
    sessions: { requireSession: async () => state.session },
    readManagement: async () => { state.reads++; return { state: "ok", data }; },
  });
  return { state, run: body => commands.run({}, body) };
}

test("lease action preview parsing is exact and preserves bounded source controls", () => {
  assert.deepEqual(parseLeaseActionPreview({ action: "end", licenseId: "owned-license", page: 1 }), { action: "end", licenseId: "owned-license", page: 1 });
  assert.deepEqual(parseLeaseActionPreview({ action: "extend", licenseId: "owned-license", page: 1, durationMonths: 12 }), { action: "extend", licenseId: "owned-license", page: 1, durationMonths: 12 });
  for (const body of [
    { action: "end", licenseId: "owned-license", page: 1, owner: "foreign" },
    { action: "extend", licenseId: "owned-license", page: 1, durationMonths: 0 },
    { action: "extend", licenseId: "owned-license", page: 1, durationMonths: 13 },
    { action: "settings", licenseId: "owned-license", page: 1, leaseDefaultDurationMonths: 12, leaseDefaultMinUptimePercentage: 60, leaseDefaultSharePercentage: 45, marketplaceOn: true, extra: true },
  ]) assert.throws(() => parseLeaseActionPreview(body), error => error.status === 400);
});

test("lease previews re-read current management data and never expose credentials or write", async () => {
  const h = harness();
  const result = await h.run({ action: "extend", licenseId: "owned-license", page: 1, durationMonths: 2 });
  assert.equal(result.state, "preview");
  assert.match(result.confirmationId, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(result.liveAccepted, false);
  assert.equal(result.confirmationRequired, true);
  assert.equal(result.readbackRequired, true);
  assert.equal(result.before.leaseEndAt, baseData.lease.endAt);
  assert.equal(result.proposed.additionalDurationMonths, 2);
  assert.equal(result.proposed.tentativeLeaseEndAt, "2027-11-09T00:00:00.000Z");
  assert.equal(h.state.reads, 1);
  assert.doesNotMatch(JSON.stringify(result), /secret-token|0x[a-f0-9]{40}|ownerWalletAddress/);
});

test("end and settings previews preserve the distinction between active terms and future defaults", async () => {
  const end = await harness().run({ action: "end", licenseId: "owned-license", page: 1 });
  assert.equal(end.proposed.operation, "end-lease");
  const settings = await harness().run({ action: "settings", licenseId: "owned-license", page: 1, leaseDefaultDurationMonths: 6, leaseDefaultMinUptimePercentage: 55, leaseDefaultSharePercentage: 35, marketplaceOn: false });
  assert.equal(settings.proposed.operation, "update-future-lease-defaults");
  assert.equal(settings.proposed.leaseDefaultDurationMonths, 6);
  assert.equal(settings.before.settings.leaseDefaultDurationMonths, 12);
  assert.equal(settings.proposed.marketplaceOn, false);
});

test("lease previews fail closed when required current facts are unavailable", async () => {
  await assert.rejects(harness({ ...baseData, isLeased: false }).run({ action: "extend", licenseId: "owned-license", page: 1, durationMonths: 1 }), { code: "LEASE_NOT_ACTIVE_OR_UNREPORTED" });
  await assert.rejects(harness({ ...baseData, settings: null }).run({ action: "settings", licenseId: "owned-license", page: 1, leaseDefaultDurationMonths: 6, leaseDefaultMinUptimePercentage: 55, leaseDefaultSharePercentage: 35, marketplaceOn: false }), { code: "LEASE_SETTINGS_UNAVAILABLE" });
  await assert.rejects(harness({ ...baseData }).run({ action: "end", licenseId: "other-license", page: 1 }), { code: "LEASE_ACTION_DATA_UNAVAILABLE" });
});
