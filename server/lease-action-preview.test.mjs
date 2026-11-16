import assert from "node:assert/strict";
import { test } from "node:test";
import { END_LEASE_ACKNOWLEDGEMENT, createLeaseActionPreviews, parseLeaseActionPreview } from "./lease-action-preview.mjs";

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

function memoryExtensionStore({ now = () => 0 } = {}) {
  const rows = new Map();
  const baselines = new Map();
  const ownerKey = identity => `${identity.subjectId}:${identity.walletAddress.toLowerCase()}`;
  return {
    async createPreview({ confirmationId, session: identity, selection, before, proposed, expiresAt }) {
      const key = `${ownerKey(identity)}:${selection.licenseId}:${Date.parse(before.leaseEndAt)}`;
      const existing = baselines.get(key);
      if (existing && existing.state !== "rejected" && !(["preview", "preflight"].includes(existing.state) && existing.expiresAt <= now())) {
        throw Object.assign(new Error("LEASE_EXTENSION_ALREADY_PENDING"), { code: "LEASE_EXTENSION_ALREADY_PENDING", status: 409 });
      }
      const row = { identity: ownerKey(identity), key, selection, before, proposed, expiresAt, state: "preview", result: null };
      rows.set(confirmationId, row); baselines.set(key, row);
    },
    async claim({ confirmationId, session: identity, now: at }) {
      const row = rows.get(confirmationId);
      if (!row || row.identity !== ownerKey(identity)) return { state: "missing" };
      if (["verified", "unconfirmed"].includes(row.state)) return { state: "replay", result: row.result };
      if (row.state === "rejected") return { state: "rejected" };
      if (row.expiresAt <= at) return { state: "expired" };
      if (row.state === "preflight" || row.state === "submitting") return { state: "in-progress" };
      row.state = "preflight";
      row.attemptNonce = "a".repeat(32);
      return { state: "claimed", attemptNonce: row.attemptNonce, selection: row.selection, before: row.before, proposed: row.proposed };
    },
    async beginSubmit({ confirmationId, session: identity, attemptNonce, now: at }) {
      const row = rows.get(confirmationId);
      if (!row || row.identity !== ownerKey(identity) || row.state !== "preflight" || row.attemptNonce !== attemptNonce
        || row.expiresAt <= at || Date.parse(row.before.leaseEndAt) <= at || baselines.get(row.key) !== row) return false;
      row.state = "submitting";
      return true;
    },
    async finish({ confirmationId, session: identity, status, result }) {
      const row = rows.get(confirmationId);
      if (!row || row.identity !== ownerKey(identity) || row.state !== "submitting") throw new Error("LEASE_EXTENSION_STORE_INVALID");
      row.state = status; row.result = result;
    },
    async reject({ confirmationId, session: identity }) {
      const row = rows.get(confirmationId);
      if (!row || row.identity !== ownerKey(identity) || row.state !== "preflight") throw new Error("LEASE_EXTENSION_STORE_INVALID");
      row.state = "rejected";
    },
    async cancelBeforeRequest({ confirmationId, session: identity, attemptNonce }) {
      const row = rows.get(confirmationId);
      if (!row || row.identity !== ownerKey(identity) || row.state !== "submitting" || row.attemptNonce !== attemptNonce) return false;
      row.state = "rejected";
      return true;
    },
  };
}

function harness(data = baseData, options = {}) {
  const state = { session, now: 0, reads: 0 };
  const commands = createLeaseActionPreviews({
    now: () => state.now,
    sessions: { requireSession: async () => state.session },
    extensionStore: memoryExtensionStore({ now: () => state.now }),
    readManagement: async () => { state.reads++; return { state: "ok", data }; },
    ...options,
  });
  return { state, run: body => commands.run({}, body) };
}

function endConfirm(confirmationId, acknowledgement = END_LEASE_ACKNOWLEDGEMENT) {
  return { confirmationId, acknowledgement };
}

function executionHarness({ liveAccepted = true, endLeaseLiveAccepted = false, settingsDefaultsLabel = false, data = structuredClone(baseData), writeMode = "ok", onLeaseEnded = null, assertTenantOwner = async identity => {
  if (identity.subjectId !== session.subjectId || identity.walletAddress.toLowerCase() !== session.walletAddress.toLowerCase()) {
    throw Object.assign(new Error("LEASE_OWNER_REQUIRED"), { code: "LEASE_OWNER_REQUIRED", status: 403 });
  }
} } = {}) {
  const state = { session, data, now: 0, reads: 0, writes: 0, bodies: [] };
  const commands = createLeaseActionPreviews({
    now: () => state.now,
    liveAccepted,
    endLeaseLiveAccepted,
    settingsDefaultsLabel,
    assertTenantOwner,
    onLeaseEnded,
    extensionStore: memoryExtensionStore({ now: () => state.now }),
    sessions: { requireSession: async () => state.session },
    readManagement: async () => { state.reads++; return { state: "ok", data: state.data }; },
    request: async (path, options) => {
      state.writes++;
      state.bodies.push({ path, options });
      if (writeMode !== "no-change") {
        if (Object.hasOwn(options.body, "marketplaceOn")) state.data = { ...state.data, settings: { leaseDefaultDurationMonths: options.body.leaseDefaultDurationMonths, leaseDefaultMinUptimePercentage: options.body.leaseDefaultMinUptimePercentage, leaseDefaultSharePercentage: options.body.leaseDefaultSharePercentage, marketplaceOn: options.body.marketplaceOn } };
        else if (options.body.p_licenseId) state.data = { ...state.data, lease: { ...state.data.lease, endAt: writeMode === "wrong-extension-date" ? "2027-10-09T00:00:00.000Z" : "2027-11-09T00:00:00.000Z" } };
        else state.data = { ...state.data, isLeased: false, isBound: false, lease: null };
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
  assert.deepEqual(result.providerFinancials, { price: "not-reported", sideEffects: "unverified" });
  assert.equal(result.before.leaseEndAt, baseData.lease.endAt);
  assert.equal(result.proposed.additionalDurationMonths, 2);
  assert.equal(result.proposed.tentativeLeaseEndAt, "2027-11-09T00:00:00.000Z");
  assert.equal(h.state.reads, 1);
  assert.doesNotMatch(JSON.stringify(result), /secret-token|0x[a-f0-9]{40}|ownerWalletAddress/);
});

test("extension expiry preview follows the provider modal's month-end rollover", async () => {
  const data = { ...baseData, lease: { ...baseData.lease, endAt: "2027-01-31T00:00:00.000Z" } };
  const result = await harness(data).run({ action: "extend", licenseId: "owned-license", page: 1, durationMonths: 1 });
  assert.equal(result.proposed.tentativeLeaseEndAt, "2027-03-03T00:00:00.000Z");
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

test("settings preview explicitly labels future defaults only when enabled", async () => {
  const body = { action: "settings", licenseId: "owned-license", page: 1, leaseDefaultDurationMonths: 6, leaseDefaultMinUptimePercentage: 60, leaseDefaultSharePercentage: 45, marketplaceOn: false };
  assert.equal((await harness().run(body)).scope, undefined);
  assert.equal((await harness(baseData, { settingsDefaultsLabel: true }).run(body)).scope, "future defaults only");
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

test("direct extension requires durable idempotency state and a future lease expiry", async () => {
  const noStore = createLeaseActionPreviews({ sessions: { requireSession: async () => session }, readManagement: async () => ({ state: "ok", data: baseData }) });
  await assert.rejects(noStore.run({}, { action: "extend", licenseId: "owned-license", page: 1, durationMonths: 1 }), { code: "LEASE_ACTION_IDEMPOTENCY_UNAVAILABLE", status: 503 });
  const expired = harness({ ...baseData, lease: { ...baseData.lease, endAt: "2026-09-01T00:00:00.000Z" } });
  expired.state.now = Date.parse("2026-09-02T00:00:00.000Z");
  await assert.rejects(expired.run({ action: "extend", licenseId: "owned-license", page: 1, durationMonths: 1 }), { code: "LEASE_EXPIRED", status: 409 });
});

test("extension expiry is rechecked after a session refresh and before the durable submit fence", async () => {
  const state = { now: Date.parse("2027-09-08T23:59:59.000Z"), session, calls: 0, writes: 0 };
  const extensionStore = memoryExtensionStore({ now: () => state.now });
  const commands = createLeaseActionPreviews({
    now: () => state.now,
    liveAccepted: true,
    extensionStore,
    sessions: { requireSession: async () => {
      state.calls++;
      if (state.calls === 4) state.now = Date.parse("2027-09-09T00:00:00.001Z");
      return state.session;
    } },
    readManagement: async () => ({ state: "ok", data: baseData }),
    request: async () => { state.writes++; },
  });
  const preview = await commands.run({}, { action: "extend", licenseId: "owned-license", page: 1, durationMonths: 1 });
  await assert.rejects(commands.confirm({}, { confirmationId: preview.confirmationId }), { code: "LEASE_EXPIRED", status: 409 });
  assert.equal(state.writes, 0);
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

test("settings write results label future defaults whether verified or unconfirmed", async () => {
  for (const writeMode of ["ok", "no-change"]) {
    const h = executionHarness({ settingsDefaultsLabel: true, writeMode });
    const preview = await h.run({ action: "settings", licenseId: "owned-license", page: 1, leaseDefaultDurationMonths: 6, leaseDefaultMinUptimePercentage: 55, leaseDefaultSharePercentage: 35, marketplaceOn: false });
    const result = await h.confirm({ confirmationId: preview.confirmationId });
    assert.equal(result.state, writeMode === "ok" ? "verified" : "unconfirmed");
    assert.equal(result.scope, "future defaults only");
  }
});

test("extension requests stay review-only even when the deployment opts in", async () => {
  for (const body of [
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

test("direct lease extension sends the exact RPC once and replays its stored readback", async () => {
  const h = executionHarness({ writeMode: "lost-response" });
  const preview = await h.run({ action: "extend", licenseId: "owned-license", page: 1, durationMonths: 2 });
  assert.equal(preview.liveAccepted, true);
  assert.deepEqual(preview.providerFinancials, { price: "not-reported", sideEffects: "unverified" });
  assert.equal(preview.proposed.tentativeLeaseEndAt, "2027-11-09T00:00:00.000Z");
  const result = await h.confirm({ confirmationId: preview.confirmationId });
  assert.equal(result.state, "verified");
  assert.equal(h.state.writes, 1);
  assert.equal(h.state.reads, 3);
  assert.equal(h.state.bodies[0].path, "/rest/v1/rpc/lease_extension_extend");
  assert.deepEqual(h.state.bodies[0].options.body, { p_licenseId: "owned-license", p_durationMonths: 2 });
  assert.equal((await h.confirm({ confirmationId: preview.confirmationId })).state, "verified");
  assert.equal(h.state.writes, 1);
});

test("an advanced extension end that differs from the tentative date stays unconfirmed", async () => {
  const h = executionHarness({ writeMode: "wrong-extension-date" });
  const preview = await h.run({ action: "extend", licenseId: "owned-license", page: 1, durationMonths: 2 });
  const result = await h.confirm({ confirmationId: preview.confirmationId });
  assert.equal(result.state, "unconfirmed");
  assert.equal(result.after.leaseEndAt, "2027-10-09T00:00:00.000Z");
  assert.equal(h.state.writes, 1);
});

test("a lost durable submit response is cancelled before any provider write", async () => {
  const state = { now: 0, writes: 0 };
  const durable = memoryExtensionStore({ now: () => state.now });
  const extensionStore = {
    ...durable,
    async beginSubmit(args) {
      await durable.beginSubmit(args);
      throw new Error("D1 response lost after commit");
    },
  };
  const commands = createLeaseActionPreviews({
    now: () => state.now,
    liveAccepted: true,
    extensionStore,
    sessions: { requireSession: async () => session },
    readManagement: async () => ({ state: "ok", data: baseData }),
    request: async () => { state.writes++; },
  });
  const first = await commands.run({}, { action: "extend", licenseId: "owned-license", page: 1, durationMonths: 1 });

  await assert.rejects(commands.confirm({}, { confirmationId: first.confirmationId }), { code: "LEASE_ACTION_IDEMPOTENCY_UNAVAILABLE", status: 503 });
  assert.equal(state.writes, 0);

  const retryReview = await commands.run({}, { action: "extend", licenseId: "owned-license", page: 1, durationMonths: 1 });
  assert.notEqual(retryReview.confirmationId, first.confirmationId);
});

test("an unconfirmed extension is retained and blocks a new attempt at the same lease end", async () => {
  const h = executionHarness({ writeMode: "no-change" });
  const preview = await h.run({ action: "extend", licenseId: "owned-license", page: 1, durationMonths: 1 });
  const result = await h.confirm({ confirmationId: preview.confirmationId });
  assert.equal(result.state, "unconfirmed");
  assert.equal((await h.confirm({ confirmationId: preview.confirmationId })).state, "unconfirmed");
  assert.equal(h.state.writes, 1);
  await assert.rejects(h.run({ action: "extend", licenseId: "owned-license", page: 1, durationMonths: 1 }), { code: "LEASE_EXTENSION_ALREADY_PENDING", status: 409 });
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
  await assert.rejects(h.confirm(endConfirm(preview.confirmationId)), { code: "LIVE_MUTATION_NOT_ACCEPTED" });
  assert.equal(h.state.writes, 0);
  const extension = executionHarness({ liveAccepted: false });
  const extensionPreview = await extension.run({ action: "extend", licenseId: "owned-license", page: 1, durationMonths: 2 });
  assert.equal(extensionPreview.liveAccepted, false);
  await assert.rejects(extension.confirm({ confirmationId: extensionPreview.confirmationId }), { code: "LIVE_MUTATION_NOT_ACCEPTED" });
  assert.equal(extension.state.writes, 0);
  const changed = executionHarness();
  const next = await changed.run({ action: "settings", licenseId: "owned-license", page: 1, leaseDefaultDurationMonths: 6, leaseDefaultMinUptimePercentage: 55, leaseDefaultSharePercentage: 35, marketplaceOn: false });
  changed.state.data = { ...changed.state.data, settings: { ...changed.state.data.settings, marketplaceOn: false } };
  await assert.rejects(changed.confirm({ confirmationId: next.confirmationId }), { code: "LEASE_ACTION_CHANGED_SINCE_PREVIEW" });
  assert.equal(changed.state.writes, 0);
});

test("owner revoke sends the portal end body once and verifies the lease is gone", async () => {
  const ended = [];
  const h = executionHarness({ onLeaseEnded: async (event) => ended.push(event) });
  const preview = await h.run({ action: "end", licenseId: "owned-license", page: 1 });
  assert.equal(preview.liveAccepted, true);
  assert.equal(preview.proposed.operation, "end-lease");
  const result = await h.confirm(endConfirm(preview.confirmationId));
  assert.equal(result.state, "verified");
  assert.equal(result.after.isLeased, false);
  assert.equal(h.state.writes, 1);
  assert.equal(h.state.bodies[0].path, "/rest/v1/rpc/licenses_end_license_lease");
  assert.deepEqual(h.state.bodies[0].options.body, { licenseId: "owned-license" });
  assert.equal(Object.hasOwn(h.state.bodies[0].options.body, "leaseCode"), false);
  assert.equal(ended.length, 1);
  assert.equal(ended[0].licenseId, "owned-license");
  assert.equal(ended[0].row.isLeased, false);
  await assert.rejects(h.confirm({ confirmationId: preview.confirmationId }), { code: "LEASE_ACTION_CONFIRMATION_INVALID" });
  assert.equal(h.state.writes, 1);
});

test("a revoke of an already ended lease does not call the provider", async () => {
  const h = executionHarness({ data: { ...structuredClone(baseData), isLeased: false, isBound: false, lease: null } });
  const preview = await h.run({ action: "end", licenseId: "owned-license", page: 1 });
  assert.equal(preview.proposed.operation, "end-lease-already-absent");
  const result = await h.confirm(endConfirm(preview.confirmationId));
  assert.equal(result.state, "verified");
  assert.equal(h.state.writes, 0);
});

test("an unclaimed lease with a window is revoked once even when the identity flag is not leased", async () => {
  const h = executionHarness({
    data: { ...structuredClone(baseData), isLeased: false, isBound: false },
  });
  const preview = await h.run({ action: "end", licenseId: "owned-license", page: 1 });
  assert.equal(preview.proposed.operation, "end-lease");
  assert.equal(preview.before.isLeased, false);
  assert.equal(preview.before.leaseEndAt, "2027-09-09T00:00:00.000Z");
  const result = await h.confirm(endConfirm(preview.confirmationId));
  assert.equal(result.state, "verified");
  assert.equal(result.after.isLeased, false);
  assert.equal(result.after.leaseEndAt, null);
  assert.equal(h.state.writes, 1);
  assert.deepEqual(h.state.bodies[0].options.body, { licenseId: "owned-license" });

  const stuck = executionHarness({
    data: { ...structuredClone(baseData), isLeased: false, isBound: false },
    writeMode: "no-change",
  });
  const held = await stuck.run({ action: "end", licenseId: "owned-license", page: 1 });
  const unresolved = await stuck.confirm(endConfirm(held.confirmationId));
  assert.equal(unresolved.state, "unconfirmed");
  assert.equal(unresolved.after.leaseEndAt, "2027-09-09T00:00:00.000Z");
  assert.equal(stuck.state.writes, 1);
  const retry = await stuck.run({ action: "end", licenseId: "owned-license", page: 1 });
  await assert.rejects(stuck.confirm(endConfirm(retry.confirmationId)), { code: "LEASE_REVOKE_UNCONFIRMED" });
  assert.equal(stuck.state.writes, 1);
});

test("an unconfirmed revoke is not sent again", async () => {
  const h = executionHarness({ writeMode: "no-change" });
  const preview = await h.run({ action: "end", licenseId: "owned-license", page: 1 });
  const result = await h.confirm(endConfirm(preview.confirmationId));
  assert.equal(result.state, "unconfirmed");
  assert.equal(h.state.writes, 1);
  const again = await h.run({ action: "end", licenseId: "owned-license", page: 1 });
  await assert.rejects(h.confirm(endConfirm(again.confirmationId)), { code: "LEASE_REVOKE_UNCONFIRMED" });
  assert.equal(h.state.writes, 1);
});

test("production end-lease is owner-only and requires the typed acknowledgement", async () => {
  let ownerAllowed = true;
  const h = executionHarness({
    liveAccepted: false,
    endLeaseLiveAccepted: true,
    assertTenantOwner: async () => {
      if (!ownerAllowed) throw Object.assign(new Error("LEASE_OWNER_REQUIRED"), { code: "LEASE_OWNER_REQUIRED", status: 403 });
    },
  });
  const preview = await h.run({ action: "end", licenseId: "owned-license", page: 1 });
  assert.equal(preview.liveAccepted, true);
  assert.equal(preview.proposed.operation, "end-lease");
  await assert.rejects(h.confirm({ confirmationId: preview.confirmationId }), { code: "LEASE_REVOKE_ACK_REQUIRED", status: 400 });
  await assert.rejects(h.confirm(endConfirm(preview.confirmationId, "revoke lease")), { code: "LEASE_REVOKE_ACK_REQUIRED", status: 400 });
  assert.equal(h.state.writes, 0);
  ownerAllowed = false;
  await assert.rejects(h.confirm(endConfirm(preview.confirmationId)), { code: "LEASE_OWNER_REQUIRED", status: 403 });
  assert.equal(h.state.writes, 0);
  const otherSession = executionHarness({ liveAccepted: false, endLeaseLiveAccepted: true });
  const foreign = await otherSession.run({ action: "end", licenseId: "owned-license", page: 1 });
  otherSession.state.session = { ...session, subjectId: "member-subject" };
  await assert.rejects(otherSession.confirm(endConfirm(foreign.confirmationId)), { code: "LEASE_ACTION_CONFIRMATION_INVALID", status: 409 });
  assert.equal(otherSession.state.writes, 0);
  ownerAllowed = true;
  const result = await h.confirm(endConfirm(preview.confirmationId));
  assert.equal(result.state, "verified");
  assert.equal(result.after.isLeased, false);
  assert.equal(h.state.writes, 1);
  assert.deepEqual(h.state.bodies[0].options.body, { licenseId: "owned-license" });
});

test("the production end-lease flag does not arm extend, request, or settings", async () => {
  const extend = executionHarness({ liveAccepted: false, endLeaseLiveAccepted: true });
  const extension = await extend.run({ action: "extend", licenseId: "owned-license", page: 1, durationMonths: 2 });
  assert.equal(extension.liveAccepted, false);
  await assert.rejects(extend.confirm({ confirmationId: extension.confirmationId }), { code: "LIVE_MUTATION_NOT_ACCEPTED" });
  await assert.rejects(extend.confirm(endConfirm(extension.confirmationId)), { code: "LEASE_ACTION_CONFIRMATION_INVALID" });
  assert.equal(extend.state.writes, 0);
  const settings = executionHarness({ liveAccepted: false, endLeaseLiveAccepted: true });
  const proposed = await settings.run({ action: "settings", licenseId: "owned-license", page: 1, leaseDefaultDurationMonths: 6, leaseDefaultMinUptimePercentage: 55, leaseDefaultSharePercentage: 35, marketplaceOn: false });
  assert.equal(proposed.liveAccepted, false);
  await assert.rejects(settings.confirm({ confirmationId: proposed.confirmationId }), { code: "LIVE_MUTATION_NOT_ACCEPTED" });
  assert.equal(settings.state.writes, 0);
  const request = executionHarness({ liveAccepted: false, endLeaseLiveAccepted: true });
  const asked = await request.run({ action: "request", licenseId: "owned-license", page: 1, durationMonths: 2 });
  assert.equal(asked.liveAccepted, false);
  await assert.rejects(request.confirm({ confirmationId: asked.confirmationId }), { code: "LIVE_MUTATION_NOT_ACCEPTED" });
  assert.equal(request.state.writes, 0);
});

test("a non-owner production preview is not submittable and a missing owner check fails closed", async () => {
  const member = executionHarness({ liveAccepted: false, endLeaseLiveAccepted: true });
  member.state.session = { ...session, walletAddress: "0x" + "b".repeat(40) };
  const hidden = await member.run({ action: "end", licenseId: "owned-license", page: 1 });
  assert.equal(hidden.liveAccepted, false);
  await assert.rejects(member.confirm(endConfirm(hidden.confirmationId)), { code: "LEASE_OWNER_REQUIRED" });
  assert.equal(member.state.writes, 0);
  const closed = executionHarness({ liveAccepted: false, endLeaseLiveAccepted: true, assertTenantOwner: null });
  const preview = await closed.run({ action: "end", licenseId: "owned-license", page: 1 });
  assert.equal(preview.liveAccepted, false);
  await assert.rejects(closed.confirm(endConfirm(preview.confirmationId)), { code: "LEASE_OWNER_REQUIRED" });
  assert.equal(closed.state.writes, 0);
});
