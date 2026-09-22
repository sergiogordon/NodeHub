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

function executionHarness({ liveAccepted = true, data = structuredClone(baseData), writeMode = "ok" } = {}) {
  const state = { session, data, now: 0, reads: 0, writes: 0, bodies: [] };
  const commands = createLeaseActionPreviews({
    now: () => state.now,
    liveAccepted,
    sessions: { requireSession: async () => state.session },
    readManagement: async () => { state.reads++; return { state: "ok", data: state.data }; },
    request: async (path, options) => {
      state.writes++;
      state.bodies.push({ path, options });
      if (writeMode !== "no-change") {
        if (Object.hasOwn(options.body, "marketplaceOn")) state.data = { ...state.data, settings: { leaseDefaultDurationMonths: options.body.leaseDefaultDurationMonths, leaseDefaultMinUptimePercentage: options.body.leaseDefaultMinUptimePercentage, leaseDefaultSharePercentage: options.body.leaseDefaultSharePercentage, marketplaceOn: options.body.marketplaceOn } };
        else if (options.body.p_licenseId) state.data = { ...state.data, lease: { ...state.data.lease, endAt: "2028-09-09T00:00:00.000Z" } };
        else state.data = { ...state.data, isLeased: false };
      }
      if (writeMode === "lost-response") throw new Error("response lost after commit");
      return null;
    },
  });
  return { state, run: body => commands.run({}, body), confirm: body => commands.confirm({}, body) };
}

test("lease action preview parsing is exact and preserves bounded source controls", () => {
  assert.deepEqual(parseLeaseActionPreview({ action: "end", licenseId: "owned-license", page: 1 }), { action: "end", licenseId: "owned-license", page: 1 });
  assert.deepEqual(parseLeaseActionPreview({ action: "extend", licenseId: "owned-license", page: 1, durationMonths: 12 }), { action: "extend", licenseId: "owned-license", page: 1, durationMonths: 12 });
  assert.deepEqual(parseLeaseActionPreview({ action: "request", licenseId: "owned-license", page: 1, durationMonths: 3 }), { action: "request", licenseId: "owned-license", page: 1, durationMonths: 3 });
  for (const body of [
    { action: "end", licenseId: "owned-license", page: 1, owner: "foreign" },
    { action: "extend", licenseId: "owned-license", page: 1, durationMonths: 0 },
    { action: "extend", licenseId: "owned-license", page: 1, durationMonths: 13 },
    { action: "request", licenseId: "owned-license", page: 1, durationMonths: 0 },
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

test("extension-request previews preserve pending semantics without inventing a lease end", async () => {
  const request = await harness().run({ action: "request", licenseId: "owned-license", page: 1, durationMonths: 2 });
  assert.equal(request.proposed.operation, "request-lease-extension");
  assert.equal(request.proposed.requestedDurationMonths, 2);
  assert.equal(request.proposed.tentativeLeaseEndAt, undefined);
});

test("lease previews fail closed when required current facts are unavailable", async () => {
  await assert.rejects(harness({ ...baseData, isLeased: false }).run({ action: "extend", licenseId: "owned-license", page: 1, durationMonths: 1 }), { code: "LEASE_NOT_ACTIVE_OR_UNREPORTED" });
  await assert.rejects(harness({ ...baseData, settings: null }).run({ action: "settings", licenseId: "owned-license", page: 1, leaseDefaultDurationMonths: 6, leaseDefaultMinUptimePercentage: 55, leaseDefaultSharePercentage: 35, marketplaceOn: false }), { code: "LEASE_SETTINGS_UNAVAILABLE" });
  await assert.rejects(harness({ ...baseData }).run({ action: "end", licenseId: "other-license", page: 1 }), { code: "LEASE_ACTION_DATA_UNAVAILABLE" });
});

test("the approved settings command uses its exact source body once and verifies a fresh readback", async () => {
  const h = executionHarness();
  const preview = await h.run({ action: "settings", licenseId: "owned-license", page: 1, leaseDefaultDurationMonths: 6, leaseDefaultMinUptimePercentage: 55, leaseDefaultSharePercentage: 35, marketplaceOn: false });
  assert.equal(preview.liveAccepted, true);
  const result = await h.confirm({ confirmationId: preview.confirmationId });
  assert.equal(result.state, "verified");
  assert.equal(h.state.writes, 1);
  assert.equal(h.state.reads, 3);
  assert.equal(h.state.bodies[0].path, "/rest/v1/rpc/licenses_save_license_settings");
  assert.deepEqual(h.state.bodies[0].options.body, { leaseDefaultDurationMonths: 6, leaseDefaultMinUptimePercentage: 55, leaseDefaultSharePercentage: 35, licenseId: "owned-license", marketplaceOn: false });
  assert.equal(h.state.bodies[0].options.accessToken, "secret-token");
  await assert.rejects(h.confirm({ confirmationId: preview.confirmationId }), { code: "LEASE_ACTION_CONFIRMATION_INVALID" });
  assert.equal(h.state.writes, 1);
});

test("lease lifecycle commands stay review-only even when the deployment opts in", async () => {
  for (const body of [
    { action: "end", licenseId: "owned-license", page: 1 },
    { action: "extend", licenseId: "owned-license", page: 1, durationMonths: 2 },
    { action: "request", licenseId: "owned-license", page: 1, durationMonths: 2 },
  ]) {
    const h = executionHarness();
    const preview = await h.run(body);
    // The deployment opt-in is true here, so this proves the per-command
    // registry approval is the thing keeping these review-only.
    assert.equal(preview.liveAccepted, false, body.action);
    await assert.rejects(h.confirm({ confirmationId: preview.confirmationId }), { code: "LIVE_MUTATION_NOT_ACCEPTED" });
    assert.equal(h.state.writes, 0, body.action);
  }
});

test("lease confirmation never retries an ambiguous write and accepts only verified readback", async () => {
  const h = executionHarness({ writeMode: "lost-response" });
  const preview = await h.run({ action: "settings", licenseId: "owned-license", page: 1, leaseDefaultDurationMonths: 6, leaseDefaultMinUptimePercentage: 55, leaseDefaultSharePercentage: 35, marketplaceOn: false });
  const result = await h.confirm({ confirmationId: preview.confirmationId });
  assert.equal(result.state, "verified");
  assert.equal(h.state.writes, 1);
  const noChange = executionHarness({ writeMode: "no-change" });
  const second = await noChange.run({ action: "settings", licenseId: "owned-license", page: 1, leaseDefaultDurationMonths: 6, leaseDefaultMinUptimePercentage: 55, leaseDefaultSharePercentage: 35, marketplaceOn: false });
  assert.equal((await noChange.confirm({ confirmationId: second.confirmationId })).state, "unconfirmed");
  assert.equal(noChange.state.writes, 1);
});

test("changed lease facts and the disabled gate stop before any mutation", async () => {
  const h = executionHarness({ liveAccepted: false });
  const preview = await h.run({ action: "end", licenseId: "owned-license", page: 1 });
  await assert.rejects(h.confirm({ confirmationId: preview.confirmationId }), { code: "LIVE_MUTATION_NOT_ACCEPTED" });
  assert.equal(h.state.writes, 0);
  const changed = executionHarness();
  const next = await changed.run({ action: "settings", licenseId: "owned-license", page: 1, leaseDefaultDurationMonths: 6, leaseDefaultMinUptimePercentage: 55, leaseDefaultSharePercentage: 35, marketplaceOn: false });
  changed.state.data = { ...changed.state.data, settings: { ...changed.state.data.settings, marketplaceOn: false } };
  await assert.rejects(changed.confirm({ confirmationId: next.confirmationId }), { code: "LEASE_ACTION_CHANGED_SINCE_PREVIEW" });
  assert.equal(changed.state.writes, 0);
});
