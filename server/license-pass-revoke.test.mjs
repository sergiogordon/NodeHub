import assert from "node:assert/strict";
import test from "node:test";
import { verifyCCVRevocation } from "./license-pass-admission.mjs";
import { d1ReadyHarness, openWalletPass, SITE } from "./test-fixtures/license-pass-burst.mjs";
import { createInMemoryLicensePassStore, LICENSE_PASS_ROUTE_INVENTORY, LICENSE_PASS_REVOKE_ROUTE } from "./license-pass.mjs";
import { confirmRevokeListProof, licenseLeaseEnded, licenseLeaseMatchesAllocation, licensePassRevokeEnabledFromEnv, revokedPoolLeaseState } from "./license-pass-revoke.mjs";
import { getLeaseWriteCommand } from "./lease-actions.mjs";
import { ProviderError } from "./provider-http.mjs";
import { createLiveData } from "./live-data.mjs";
import { createAdminTermsCommands } from "./license-pass-admin-terms.mjs";
import { createD1AdminTermsPreviews } from "./storage/d1-license-pass-admin-terms.mjs";

const END_PATH = getLeaseWriteCommand("licenses.end-lease").path;
const options = { origin: SITE, clientKey: "synthetic-revoke-client" };
const ENABLED = { NODEHUB_LICENSE_PASS_REVOKE_ENABLED: "1" };

function key(index) {
  return `${String(index).padStart(8, "0")}-1111-4111-8111-111111111111`;
}

/**
 * A D1-backed harness with one prepared code issued to one visitor. The
 * provider license row carries the issued lease window, and the synthetic end
 * call clears it unless `provider.ignoreEnd` is set.
 */
async function issuedPass(t, { envPatch = ENABLED, attest = () => true, licenseCount = 2, safe = false, attestedLeadId = null, allowedOrigins = [SITE] } = {}) {
  t.mock.method(console, "log", () => {});
  const attestations = [];
  const provider = { endCalls: [], ignoreEnd: false, failEndRequest: false };
  const h = d1ReadyHarness({
    licenseCount,
    fakeSleep: safe,
    envPatch,
    verifyRevocation: async demand => { attestations.push(demand); return attest(demand); },
  });
  t.after(h.close);
  h.faults.attestedLeadId = attestedLeadId;
  h.faults.request = async (path, request) => {
    if (path !== END_PATH) return null;
    provider.endCalls.push(structuredClone(request.body));
    if (!provider.ignoreEnd) {
      if (safe) h.leases.delete(request.body.licenseId);
      Object.assign(h.rows.get(request.body.licenseId), safe ? { isLeased: false, isBound: false, leaseState: "not_leased", leaseTo: null } : { isLeased: false, leaseTo: null, leaseFrom: null });
    }
    if (provider.failEndRequest) throw new Error("SYNTHETIC_LOST_RESPONSE");
    return { value: safe ? true : null };
  };
  const pass = await openWalletPass(h.feature, { tenantId: h.tenantId, inventoryLimit: licenseCount, allowedOrigins });
  await h.feature.setReadyLeaseLimitAutomation({ tenantId: h.tenantId, widgetName: pass.widget.name, readyLeaseLimit: 50, expectedRevision: pass.widget.revision });
  const config = await h.store.readConfigByWidget(pass.widget.widgetId);
  const pool = await h.store.listPool(h.tenantId, { widgetId: pass.widget.widgetId, limit: 100 });
  for (const entry of pool) {
    const lease = { licenseId: entry.licenseId, leaseCode: `SYNTHETIC-REVOKE-CODE-${entry.licenseId}`, startAt: new Date(h.now()).toISOString(), endAt: new Date(h.now() + 365.25 * 86400000).toISOString(), sharePercentage: 45, minUptimePercentage: 50 };
    h.leases.set(entry.licenseId, lease);
    // An issued but unredeemed code: not leased yet, but the window is open.
    Object.assign(h.rows.get(entry.licenseId), { leaseFrom: lease.startAt, leaseTo: lease.endAt });
    assert.equal(await h.store.importReadyLease({ tenantId: h.tenantId, widgetId: pass.widget.widgetId, entryId: entry.entryId, licenseId: entry.licenseId, leaseCode: lease.leaseCode, leaseStartAt: lease.startAt, leaseEndAt: lease.endAt, sharePercentage: 45, minUptimePercentage: 50, durationMonths: 12, marketplaceOn: false, verifiedAt: new Date(h.now()).toISOString() }), true);
  }
  const email = "synthetic-revoke@example.com";
  const requestKey = key(1);
  if (allowedOrigins.length) h.admissions.set(requestKey, { email, tenantId: h.tenantId, widgetId: pass.widget.widgetId, tokenHash: config.tokenHash });
  const issued = await h.feature.request({ widgetId: pass.widget.widgetId, token: pass.token, requestKey, email }, allowedOrigins.length ? options : { ...options, origin: "https://other.example" });
  assert.ok(issued.data.leaseCode);
  const revokeBody = (patch = {}) => ({ token: pass.token, requestKey, email, reason: "REFUND", ...patch });
  const reservation = await h.db.prepare("SELECT reservation_id, entry_id, license_id, claim_hash FROM license_pass_reservations").first();
  return { h, pass, config, email, requestKey, issued, revokeBody, reservation, attestations, provider };
}

async function snapshot(h) {
  const all = async sql => (await h.db.prepare(sql).all()).results.map(row => ({ ...row }));
  return {
    reservations: await all("SELECT reservation_id, state, lease_code, claim_hash, updated_at FROM license_pass_reservations ORDER BY reservation_id"),
    allocations: await all("SELECT reservation_id, state, reason, updated_at, reconciled_at FROM license_pass_allocations ORDER BY reservation_id"),
    pool: await all("SELECT entry_id, state, lease_state, reservation_id FROM license_pass_pool ORDER BY entry_id"),
    ready: await all("SELECT entry_id, state, reservation_id FROM license_pass_ready_leases ORDER BY entry_id"),
  };
}

const rejectsWith = (code, status) => error => error?.code === code && error?.status === status;

test("revoke route is inventoried as a public write and the flag is off unless exactly 1", () => {
  assert.equal(LICENSE_PASS_REVOKE_ROUTE, "/api/public/license-pass/revoke");
  assert.deepEqual({ ...LICENSE_PASS_ROUTE_INVENTORY[LICENSE_PASS_REVOKE_ROUTE] }, { method: "POST", scope: "public", readOnly: false });
  assert.equal(licensePassRevokeEnabledFromEnv({}), false);
  for (const value of ["0", "true", "yes", " 1", 1, true]) assert.equal(licensePassRevokeEnabledFromEnv({ NODEHUB_LICENSE_PASS_REVOKE_ENABLED: value }), false);
  assert.equal(licensePassRevokeEnabledFromEnv({ NODEHUB_LICENSE_PASS_REVOKE_ENABLED: "1" }), true);
});

test("lease-ended proof does not accept an open unredeemed window", () => {
  const now = Date.parse("2026-10-01T00:00:00.000Z");
  assert.equal(licenseLeaseEnded({ isLeased: false, leaseTo: "2027-10-01T00:00:00.000Z" }, now), false);
  assert.equal(licenseLeaseEnded({ isLeased: true, leaseTo: null }, now), false);
  assert.equal(licenseLeaseEnded({ isLeased: false, leaseTo: null }, now), true);
  assert.equal(licenseLeaseEnded({ isLeased: true, leaseTo: "2027-10-01T00:00:00.000Z", revoked: true }, now), true);
  assert.equal(licenseLeaseEnded({ isLeased: true, leaseTo: "2026-09-01T00:00:00.000Z" }, now), true);
  assert.equal(licenseLeaseEnded(null, now), false);
  assert.equal(licenseLeaseMatchesAllocation({ leaseTo: "2027-10-01T00:00:00+00:00" }, { leaseEndAt: "2027-10-01T00:00:00.000Z" }), true);
  assert.equal(licenseLeaseMatchesAllocation({ leaseTo: "2027-10-02T00:00:00.000Z" }, { leaseEndAt: "2027-10-01T00:00:00.000Z" }), false);
  assert.equal(licenseLeaseMatchesAllocation({ leaseTo: "2027-10-01T00:00:00.000Z" }, { leaseEndAt: null }), false);
  assert.equal(revokedPoolLeaseState({ isBound: false, isLeased: false, leaseTo: null }), "not_leased");
  assert.equal(revokedPoolLeaseState({ isBound: true, isLeased: false, leaseTo: null }), "unknown");
  assert.equal(revokedPoolLeaseState({ isLeased: false, leaseTo: null }), "unknown");
});

test("flag off: refused before any callback, provider call or write", async t => {
  const s = await issuedPass(t, { envPatch: {} });
  const before = await snapshot(s.h);
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody(), options), rejectsWith("LICENSE_PASS_REVOKE_DISABLED", 503));
  assert.deepEqual(await snapshot(s.h), before);
  assert.equal(s.attestations.length, 0);
  assert.equal(s.provider.endCalls.length, 0);
});

test("success: provider lease ended and confirmed, then one batch releases every row; repeat is already_revoked", async t => {
  const s = await issuedPass(t);
  s.h.advance(5000);
  const result = await s.h.feature.revoke(s.revokeBody(), options);
  assert.equal(result.status, "revoked");
  assert.equal(result.revokedAt, new Date(s.h.now()).toISOString());
  assert.deepEqual(Object.keys(result).sort(), ["revokedAt", "status"]);
  const text = JSON.stringify(result);
  for (const secret of [s.issued.data.leaseCode, s.email, s.requestKey, s.pass.token, s.reservation.license_id]) assert.equal(text.includes(secret), false);
  assert.deepEqual(s.provider.endCalls, [{ licenseId: s.reservation.license_id }]);
  assert.equal(s.attestations.length, 1);
  assert.deepEqual({ ...s.attestations[0], tenantId: undefined, widgetId: undefined }, { requestKey: s.requestKey, email: s.email, tokenHash: s.config.tokenHash, tenantId: undefined, widgetId: undefined });

  const after = await snapshot(s.h);
  const reservation = after.reservations.find(row => row.reservation_id === s.reservation.reservation_id);
  assert.equal(reservation.state, "released");
  assert.equal(reservation.lease_code, null);
  assert.equal(reservation.claim_hash, s.reservation.claim_hash, "the request key can never be admitted again");
  const allocation = after.allocations.find(row => row.reservation_id === s.reservation.reservation_id);
  assert.deepEqual({ state: allocation.state, reason: allocation.reason, reconciled_at: allocation.reconciled_at }, { state: "released", reason: "REVOKED_REFUND", reconciled_at: result.revokedAt });
  assert.deepEqual(after.pool.find(row => row.entry_id === s.reservation.entry_id), { entry_id: s.reservation.entry_id, state: "available", lease_state: "not_leased", reservation_id: null });
  assert.deepEqual(after.ready.find(row => row.entry_id === s.reservation.entry_id), { entry_id: s.reservation.entry_id, state: "expired", reservation_id: null });
  const ledger = await s.h.db.prepare("SELECT * FROM license_pass_revocations").first();
  assert.equal(ledger.state, "revoked");
  assert.equal(ledger.reason_code, "REFUND");
  assert.equal(ledger.revoked_at, result.revokedAt);
  assert.equal(ledger.lock_owner, null);
  assert.ok(!JSON.stringify(ledger).includes(s.email) && !JSON.stringify(ledger).includes(s.reservation.license_id));

  s.h.advance(60_000);
  const repeat = await s.h.feature.revoke(s.revokeBody({ reason: "FRAUD" }), options);
  assert.deepEqual(repeat, { status: "already_revoked", revokedAt: result.revokedAt });
  assert.equal(s.provider.endCalls.length, 1, "an idempotent repeat never calls the provider");
  assert.equal(s.attestations.length, 1, "an idempotent repeat has no side effect to authorize");
  assert.equal((await snapshot(s.h)).allocations.find(row => row.reservation_id === s.reservation.reservation_id).reason, "REVOKED_REFUND");

  // The same visitor request cannot mint another code.
  await assert.rejects(() => s.h.feature.request({ widgetId: s.pass.widget.widgetId, token: s.pass.token, requestKey: s.requestKey, email: s.email }, options));
  assert.equal((await s.h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_reservations").first()).n, 1);
  assert.equal((await s.h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_allocations WHERE state = 'issued'").first()).n, 0);
});

test("not found: a wrong key or wrong email gets the same 404 and no callback", async t => {
  const s = await issuedPass(t);
  const before = await snapshot(s.h);
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody({ email: "someone-else@example.com" }), options), rejectsWith("LICENSE_PASS_PASS_NOT_FOUND", 404));
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody({ requestKey: key(9) }), options), rejectsWith("LICENSE_PASS_PASS_NOT_FOUND", 404));
  assert.deepEqual(await snapshot(s.h), before);
  assert.equal(s.attestations.length, 0);
  assert.equal(s.provider.endCalls.length, 0);
});

test("bad token, origin and body shape are refused before any callback", async t => {
  const s = await issuedPass(t);
  const before = await snapshot(s.h);
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody({ token: "synthetic-wrong-token-0000000000" }), options), rejectsWith("LICENSE_PASS_TOKEN_INVALID", 401));
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody({ token: "short" }), options), rejectsWith("LICENSE_PASS_TOKEN_INVALID", 401));
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody(), { ...options, origin: "https://other.example" }), rejectsWith("LICENSE_PASS_DOMAIN_NOT_ALLOWED", 403));
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody(), { ...options, origin: undefined }), rejectsWith("LICENSE_PASS_DOMAIN_NOT_ALLOWED", 403));
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody({ reason: "because" }), options), rejectsWith("LICENSE_PASS_REVOKE_REASON_INVALID", 400));
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody({ requestKey: "not-a-uuid-request-key" }), options), rejectsWith("LICENSE_PASS_REQUEST_KEY_REQUIRED", 400));
  await assert.rejects(() => s.h.feature.revoke({ ...s.revokeBody(), extra: true }, options), rejectsWith("LICENSE_PASS_REQUEST_INVALID", 400));
  const { reason: _reason, ...missing } = s.revokeBody();
  await assert.rejects(() => s.h.feature.revoke(missing, options), rejectsWith("LICENSE_PASS_REQUEST_INVALID", 400));
  assert.deepEqual(await snapshot(s.h), before);
  assert.equal(s.attestations.length, 0);
  assert.equal(s.provider.endCalls.length, 0);
});

test("empty origin list permits issuance without admission and limits public revoke to CCV with attestation", async t => {
  const s = await issuedPass(t, { allowedOrigins: [] });
  assert.equal(s.h.metrics.admissionChecks, 0);
  const before = await snapshot(s.h);
  for (const origin of ["https://other.example", undefined]) {
    await assert.rejects(() => s.h.feature.revoke(s.revokeBody(), { ...options, origin }), rejectsWith("LICENSE_PASS_DOMAIN_NOT_ALLOWED", 403));
  }
  assert.deepEqual(await snapshot(s.h), before);
  assert.equal(s.attestations.length, 0);
  assert.equal(s.provider.endCalls.length, 0);
  assert.equal((await s.h.feature.revoke(s.revokeBody(), options)).status, "revoked");
  assert.equal(s.attestations.length, 1);
  assert.equal(s.provider.endCalls.length, 1);
});

test("empty origin list still requires a valid token and positive revocation attestation", async t => {
  const s = await issuedPass(t, { allowedOrigins: [], attest: () => false });
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody({ token: "synthetic-wrong-token-0000000000" }), options), rejectsWith("LICENSE_PASS_TOKEN_INVALID", 401));
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody(), options), rejectsWith("LICENSE_PASS_REVOKE_NOT_AUTHORIZED", 403));
  assert.equal(s.attestations.length, 1);
  assert.equal(s.provider.endCalls.length, 0);
});

for (const [name, attest] of [["refuses", () => false], ["is unavailable", () => { throw new Error("SYNTHETIC_CCV_DOWN"); }], ["answers truthy non-true", () => "true"]]) {
  test(`CCV callback ${name}: 403 with no provider call and no local change`, async t => {
    const s = await issuedPass(t, { attest });
    const before = await snapshot(s.h);
    await assert.rejects(() => s.h.feature.revoke(s.revokeBody(), options), rejectsWith("LICENSE_PASS_REVOKE_NOT_AUTHORIZED", 403));
    assert.equal(s.attestations.length, 1);
    assert.equal(s.provider.endCalls.length, 0);
    assert.deepEqual(await snapshot(s.h), before);
    assert.equal((await s.h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_revocations").first()).n, 0);
  });
}

test("provider unconfirmed: 503 and no local change; a retry re-reads and then settles", async t => {
  const s = await issuedPass(t);
  s.provider.ignoreEnd = true;
  s.provider.failEndRequest = true;
  const before = await snapshot(s.h);
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody(), options), rejectsWith("LICENSE_PASS_REVOKE_UNCONFIRMED", 503));
  assert.equal(s.provider.endCalls.length, 1);
  assert.deepEqual(await snapshot(s.h), before, "reservation, allocation, ready lease and pool are untouched");
  const ledger = await s.h.db.prepare("SELECT state, provider_attempted_at, lock_until FROM license_pass_revocations").first();
  assert.equal(ledger.state, "pending");
  assert.ok(ledger.provider_attempted_at);
  assert.ok(ledger.lock_until <= new Date(s.h.now()).toISOString(), "the failed request released its lock");

  // The lease is still the one this pass issued, so the retry may end it.
  s.provider.ignoreEnd = false;
  s.provider.failEndRequest = false;
  s.h.advance(1000);
  assert.equal((await s.h.feature.revoke(s.revokeBody(), options)).status, "revoked");
  assert.equal(s.provider.endCalls.length, 2);
  assert.equal((await s.h.db.prepare("SELECT attempt_count FROM license_pass_revocations").first()).attempt_count, 2);
});

test("retry safety: provider ended but local batch failed; the retry skips the provider call", async t => {
  const s = await issuedPass(t);
  const original = s.h.store.revokeIssuedReservation;
  s.h.store.revokeIssuedReservation = async () => { throw new Error("SYNTHETIC_D1_UNAVAILABLE"); };
  const before = await snapshot(s.h);
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody(), options), rejectsWith("LICENSE_PASS_REVOKE_UNCONFIRMED", 503));
  assert.deepEqual(await snapshot(s.h), before);
  assert.equal(s.provider.endCalls.length, 1);
  s.h.store.revokeIssuedReservation = original;
  s.h.advance(1000);
  assert.equal((await s.h.feature.revoke(s.revokeBody(), options)).status, "revoked");
  assert.equal(s.provider.endCalls.length, 1, "the readback showed the lease gone, so no second end call");
});

test("a live lease this pass cannot be shown to own is never ended", async t => {
  const s = await issuedPass(t);
  Object.assign(s.h.rows.get(s.reservation.license_id), { isLeased: true, leaseTo: "2030-01-01T00:00:00.000Z", leaseUserId: "synthetic-other-holder" });
  const before = await snapshot(s.h);
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody(), options), rejectsWith("LICENSE_PASS_REVOKE_AMBIGUOUS", 409));
  assert.equal(s.provider.endCalls.length, 0);
  assert.deepEqual(await snapshot(s.h), before);
});

test("live mutations off: the revoke is disabled before the lock or provider", async t => {
  const s = await issuedPass(t, { envPatch: { ...ENABLED, UNETWORK_LIVE_MUTATIONS: "0" } });
  await assert.rejects(() => s.h.feature.revoke(s.revokeBody(), options), rejectsWith("LICENSE_PASS_REVOKE_DISABLED", 503));
  assert.equal(s.provider.endCalls.length, 0);
  assert.equal((await s.h.db.prepare("SELECT COUNT(*) AS n FROM license_pass_revocations").first()).n, 0);
});

test("concurrent revokes across isolates end the lease once", async t => {
  const s = await issuedPass(t);
  const results = await Promise.allSettled([s.h.newIsolate().revoke(s.revokeBody(), options), s.h.newIsolate().revoke(s.revokeBody(), options), s.h.newIsolate().revoke(s.revokeBody(), options)]);
  const statuses = results.map(result => result.status === "fulfilled" ? result.value.status : result.reason.code);
  assert.equal(statuses.filter(status => status === "revoked").length, 1, JSON.stringify(statuses));
  assert.ok(statuses.every(status => ["revoked", "already_revoked", "LICENSE_PASS_REVOKE_UNCONFIRMED"].includes(status)), JSON.stringify(statuses));
  assert.equal(s.provider.endCalls.length, 1);
});

test("a revoke committed between reservation and allocation reads is recognized", async t => {
  const s = await issuedPass(t);
  const read = s.h.store.readReservationByClaim.bind(s.h.store);
  const stale = await read({ tenantId: s.h.tenantId, widgetId: s.pass.widget.widgetId, claimHash: s.reservation.claim_hash });
  assert.equal((await s.h.feature.revoke(s.revokeBody(), options)).status, "revoked");
  let first = true;
  s.h.store.readReservationByClaim = async args => {
    if (first) { first = false; return stale; }
    return read(args);
  };
  assert.equal((await s.h.feature.revoke(s.revokeBody(), options)).status, "already_revoked");
  assert.equal(s.provider.endCalls.length, 1);
});

test("generic allocation updates still refuse issued -> released", async t => {
  const s = await issuedPass(t);
  assert.equal(await s.h.store.updateAllocation({ tenantId: s.h.tenantId, reservationId: s.reservation.reservation_id, state: "released", reason: "REVOKED_ADMIN", updatedAt: new Date(s.h.now()).toISOString() }), false);
  const memory = createInMemoryLicensePassStore();
  assert.equal(await memory.acquireRevocationLock({ tenantId: "acct_x", reservationId: "lpr_missing0", reasonCode: "ADMIN", lockOwner: "a".repeat(32), lockUntil: "2026-10-01T00:02:00.000Z", nowAt: "2026-10-01T00:00:00.000Z" }), false);
  assert.deepEqual(await memory.revokeIssuedReservation({ tenantId: "acct_x", entryId: "lpe_missing0", reservationId: "lpr_missing0", licenseId: "x", reason: "REVOKED_ADMIN", poolLeaseState: "unknown", lockOwner: "a".repeat(32), updatedAt: "2026-10-01T00:00:00.000Z" }), { revoked: false, revokedAt: null });
});

const SAFE = { ...ENABLED, NODEHUB_LICENSE_PASS_REVOKE_SAFE_READBACK: "1" };

test("safe revoke confirms twice after thirty seconds and enters cooldown", async t => {
  const s = await issuedPass(t, { envPatch: SAFE, safe: true });
  const start = s.h.now();
  const result = await s.h.feature.revoke(s.revokeBody(), options);
  assert.equal(result.status, "revoked");
  assert.equal(s.h.now() - start, 30000);
  const pool = await s.h.db.prepare("SELECT state, cooldown_until FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first();
  assert.deepEqual({ ...pool }, { state: "cooldown", cooldown_until: new Date(s.h.now() + 15 * 60000).toISOString() });
  assert.equal(s.provider.endCalls.length, 1);
});

test("safe revoke quarantines a timed-out end and never repeats it", async t => {
  const s = await issuedPass(t, { envPatch: SAFE, safe: true });
  s.provider.failEndRequest = true;
  assert.equal((await s.h.feature.revoke(s.revokeBody(), options)).status, "unknown_retry");
  s.provider.failEndRequest = false;
  assert.equal((await s.h.feature.revoke(s.revokeBody(), options)).status, "unknown_retry");
  assert.equal(s.provider.endCalls.length, 1);
  const pool = await s.h.db.prepare("SELECT state, quarantine_reason FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first();
  assert.deepEqual({ ...pool }, { state: "quarantined_uncertain_create", quarantine_reason: "UNCERTAIN_REVOKE" });
});

test("safe revoke retries local settlement without another end", async t => {
  const s = await issuedPass(t, { envPatch: SAFE, safe: true });
  const original = s.h.store.revokeIssuedReservation;
  s.h.store.revokeIssuedReservation = async () => { throw new Error("SYNTHETIC_FAILURE"); };
  assert.equal((await s.h.feature.revoke(s.revokeBody(), options)).status, "unknown_retry");
  s.h.store.revokeIssuedReservation = original;
  assert.equal((await s.h.feature.revoke(s.revokeBody(), options)).status, "revoked");
  assert.equal(s.provider.endCalls.length, 1);
});

test("safe revoke fails closed for incomplete list rows and uncertain lease reads", async t => {
  for (const leaseTo of [undefined, null, ""]) {
    for (const isLeased of [null, false]) {
      for (const mode of ["null", "object", "throw", "stale"]) {
        await t.test(`${String(leaseTo)} / ${String(isLeased)} / ${mode}`, async t => {
          const s = await issuedPass(t, { envPatch: SAFE, safe: true });
          const live = structuredClone(s.h.leases.get(s.reservation.license_id));
          let reads = 0;
          s.h.faults.leaseReadOverride = () => {
            reads += 1;
            if (reads === 1) return live;
            Object.assign(s.h.rows.get(s.reservation.license_id), { leaseTo, isLeased });
            if (leaseTo === undefined) delete s.h.rows.get(s.reservation.license_id).leaseTo;
            if (mode === "throw") throw new Error("SYNTHETIC_READ_FAILURE");
            if (mode === "object" || (mode === "stale" && reads === 2)) return live;
            return null;
          };
          const expected = isLeased === false && (mode === "null" || mode === "stale") ? "revoked" : "unknown_retry";
          assert.equal((await s.h.feature.revoke(s.revokeBody(), options)).status, expected);
          if (expected === "revoked") return;
          const pool = await s.h.db.prepare("SELECT state, quarantine_reason FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first();
          assert.deepEqual({ ...pool }, { state: "quarantined_uncertain_create", quarantine_reason: "UNCERTAIN_REVOKE" });
          const reservation = await s.h.db.prepare("SELECT state FROM license_pass_reservations WHERE reservation_id = ?").bind(s.reservation.reservation_id).first();
          assert.equal(reservation.state, "assigned");
        });
      }
    }
  }
});

test("operator waits for a lingering post-end lease and records failed proof", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  const live = structuredClone(s.h.leases.get(s.reservation.license_id));
  let reads = 0;
  s.h.faults.leaseReadOverride = () => { reads += 1; return live; };
  const start = s.h.now();
  const result = await s.h.feature.operatorRevoke({ licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-lingering-key" });
  assert.equal(result.status, "unknown_retry");
  assert.equal(result.reasonCode, "LEASE_STILL_PRESENT");
  assert.equal(s.h.now() - start, 30000);
  assert.ok(reads >= 3);
  assert.equal(s.provider.endCalls.length, 1);
  const audit = await s.h.db.prepare("SELECT reason_code FROM license_pass_operator_revoke_audit ORDER BY rowid DESC LIMIT 1").first();
  assert.equal(audit.reason_code, "LEASE_STILL_PRESENT");
});

test("safe revoke quarantines a stale second lease read", async t => {
  const s = await issuedPass(t, { envPatch: SAFE, safe: true });
  const live = structuredClone(s.h.leases.get(s.reservation.license_id));
  let reads = 0;
  s.h.faults.leaseReadOverride = () => (++reads === 2 ? null : live);
  assert.equal((await s.h.feature.revoke(s.revokeBody(), options)).status, "unknown_retry");
  assert.equal(reads, 3);
  const pool = await s.h.db.prepare("SELECT state FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first();
  assert.equal(pool.state, "quarantined_uncertain_create");
});

test("safe occupancy puts a bound device or holder ahead of expiration", async () => {
  const { classifyLicenseOccupancy } = await import("./license-pass-provider.mjs");
  const row = { isBound: false, isLeased: false, leaseTo: "2020-01-01T00:00:00.000Z" };
  assert.equal(classifyLicenseOccupancy({ row: { ...row, isBound: true }, safeReadback: true }).occupancy, "bound");
  assert.equal(classifyLicenseOccupancy({ row: { ...row, leaseUserId: "synthetic-holder" }, safeReadback: true }).occupancy, "bound");
  assert.equal(classifyLicenseOccupancy({ row: { ...row, isBound: true }, safeReadback: false }).occupancy, "available");
});

test("safe revoke refuses a different lease code even when the end window matches", async t => {
  const s = await issuedPass(t, { envPatch: SAFE, safe: true });
  s.h.leases.get(s.reservation.license_id).leaseCode = "SYNTHETIC-DIFFERENT-CODE";
  assert.equal((await s.h.feature.revoke(s.revokeBody(), options)).status, "unknown_retry");
  assert.equal(s.provider.endCalls.length, 0);
  const pool = await s.h.db.prepare("SELECT state FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first();
  assert.equal(pool.state, "quarantined_uncertain_create");
});

const OPERATOR_ENABLED = { ...SAFE, NODEHUB_LICENSE_PASS_REVOKE_SAFE_READBACK: "0", NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED: "1" };
const FAKE_LEAD = "11111111-2222-4333-8444-555555555555";

test("operator preview resolves license and attested lead without writing or ending", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  assert.equal(await s.h.store.bindOperatorLead({ leadId: FAKE_LEAD, tenantId: s.h.tenantId, reservationId: s.reservation.reservation_id, createdAt: new Date(s.h.now()).toISOString() }), true);
  const before = await snapshot(s.h);
  const a = await s.h.feature.operatorRevoke({ licenseId: s.reservation.license_id, reason: "ADMIN" });
  assert.equal(a.status, "dry_run");
  assert.equal(a.wouldRevoke, true);
  assert.equal(a.preview.liveLease, true);
  assert.equal(a.old_code_rejection, "unverified");
  assert.ok(!JSON.stringify(a).includes(s.issued.data.leaseCode));
  assert.ok(!JSON.stringify(a).includes(s.reservation.license_id));
  const b = await s.h.feature.operatorRevoke({ leadId: FAKE_LEAD, reason: "ADMIN" });
  assert.equal(b.status, "dry_run");
  assert.equal((await s.h.feature.operatorRevoke({ leadId: "11111111-2222-4333-8444-999999999999", reason: "ADMIN" })).reasonCode, "LEAD_NOT_RESOLVABLE");
  assert.deepEqual(await snapshot(s.h), before);
  assert.equal(s.provider.endCalls.length, 0);
});

test("operator execution requires each gate and uses safe revoke when safe flag is off", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  const body = { licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-idempotency-key" };
  for (const [flag, value, reason] of [["NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED", "0", "OPERATOR_REVOKE_EXECUTE_DISABLED"], ["NODEHUB_LICENSE_PASS_REVOKE_ENABLED", "0", "LICENSE_PASS_REVOKE_DISABLED"], ["UNETWORK_LIVE_MUTATIONS", "0", "LIVE_MUTATIONS_DISABLED"]]) {
    const previous = s.h.env[flag]; s.h.env[flag] = value;
    assert.equal((await s.h.feature.operatorRevoke({ ...body, idempotencyKey: `synthetic-gate-${flag}` })).reasonCode, reason);
    s.h.env[flag] = previous;
  }
  assert.equal((await s.h.feature.operatorRevoke(body)).status, "revoked");
  assert.equal((await s.h.feature.operatorRevoke(body)).alreadyRevoked, true);
  const secondKey = { ...body, idempotencyKey: "synthetic-second-key" };
  assert.equal((await s.h.feature.operatorRevoke(secondKey)).alreadyRevoked, true);
  assert.equal((await s.h.feature.operatorRevoke({ ...secondKey, licenseId: "different-synthetic-license" })).reasonCode, "IDEMPOTENCY_KEY_CONFLICT");
  assert.equal((await s.h.feature.operatorRevoke({ licenseId: body.licenseId, reason: "ADMIN" })).status, "dry_run");
  assert.equal(s.provider.endCalls.length, 1);
  assert.equal((await s.h.db.prepare("SELECT state FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first()).state, "cooldown");
});

test("operator timeout is unknown and quarantined without retrying end", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  s.provider.failEndRequest = true;
  const body = { licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-timeout-key" };
  assert.equal((await s.h.feature.operatorRevoke(body)).status, "unknown_retry");
  assert.equal((await s.h.db.prepare("SELECT state FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first()).state, "quarantined_uncertain_create");
  assert.equal((await s.h.feature.operatorRevoke(body)).status, "revoked");
  assert.equal(s.provider.endCalls.length, 1);
  assert.equal((await s.h.db.prepare("SELECT state FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first()).state, "cooldown");
  const audit = (await s.h.db.prepare("SELECT status, provider_end_called FROM license_pass_operator_revoke_audit ORDER BY rowid").all()).results;
  assert.deepEqual(audit.map(row => ({ ...row })), [{ status: "unknown_retry", provider_end_called: 1 }, { status: "revoked", provider_end_called: 0 }]);
});


test("uncertain revoke cannot be promoted by quarantine reconciliation", async t => {
  const s = await issuedPass(t, { envPatch: { ...OPERATOR_ENABLED, NODEHUB_LICENSE_PASS_QUARANTINE_RECONCILE: "1" }, safe: true });
  s.provider.failEndRequest = true;
  await s.h.feature.operatorRevoke({ licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-quarantine-key" });
  for (const duration of [120000, 480000, 3000000]) {
    s.h.advance(duration);
    assert.equal((await s.h.store.listQuarantineDue({ nowAt: new Date(s.h.now()).toISOString(), initialCutoff: new Date(s.h.now()).toISOString(), limit: 10 })).some(row => row.entryId === s.reservation.entry_id), false);
  }
  const entry = await s.h.db.prepare("SELECT state, quarantine_reason, updated_at FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first();
  assert.equal(entry.state, "quarantined_uncertain_create");
  assert.equal(entry.quarantine_reason, "UNCERTAIN_REVOKE");
  assert.equal((await s.h.store.readAllocation(s.reservation.reservation_id)).state, "issued");
  const nowAt = new Date(s.h.now()).toISOString();
  const owner = "synthetic-sweep";
  assert.equal(await s.h.store.acquireQuarantineSweep({ owner, nowAt, until: new Date(s.h.now() + 600000).toISOString() }), true);
  assert.equal(await s.h.store.settleQuarantineRead({ owner, entry: { tenantId: s.h.tenantId, entryId: s.reservation.entry_id, state: entry.state, updatedAt: entry.updated_at }, nowAt, state: "available", reason: null, nullReads: 3, firstNullAt: nowAt, nextAt: null, lease: null }), false);
  assert.equal((await s.h.db.prepare("SELECT state FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first()).state, "quarantined_uncertain_create");
});

test("CCV-attested lead ID is bound when ready stock is assigned", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true, attestedLeadId: FAKE_LEAD });
  const result = await s.h.feature.operatorRevoke({ leadId: FAKE_LEAD, reason: "ADMIN" });
  assert.equal(result.status, "dry_run");
  assert.equal(result.wouldRevoke, true);
});

test("operator idempotency key refuses another target", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  const body = { licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-fixed-key" };
  assert.equal((await s.h.feature.operatorRevoke(body)).status, "revoked");
  assert.equal((await s.h.feature.operatorRevoke({ ...body, licenseId: "different-synthetic-license" })).reasonCode, "IDEMPOTENCY_KEY_CONFLICT");
  assert.equal(s.provider.endCalls.length, 1);
});


test("operator refuses an unattributable lease without ending it", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  s.h.leases.get(s.reservation.license_id).leaseCode = "SYNTHETIC-OTHER-CODE";
  const result = await s.h.feature.operatorRevoke({ licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false });
  assert.equal(result.status, "refused");
  assert.equal(result.reasonCode, "LEASE_NOT_ATTRIBUTABLE");
  s.h.leases.get(s.reservation.license_id).leaseCode = s.issued.data.leaseCode;
  const replay = await s.h.feature.operatorRevoke({ licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false });
  assert.equal(replay.reasonCode, "LEASE_NOT_ATTRIBUTABLE");
  assert.equal(s.provider.endCalls.length, 0);
});


test("operator retry resumes successful end after local settlement failure and audits both attempts", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  const body = { licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-resume-key-123" };
  const original = s.h.store.revokeIssuedReservation;
  s.h.store.revokeIssuedReservation = async () => { throw new Error("SYNTHETIC_FAILURE"); };
  assert.equal((await s.h.feature.operatorRevoke(body)).status, "unknown_retry");
  s.h.store.revokeIssuedReservation = original;
  assert.equal((await s.h.feature.operatorRevoke(body)).status, "revoked");
  assert.equal((await s.h.feature.operatorRevoke(body)).alreadyRevoked, true);
  assert.equal(s.provider.endCalls.length, 1);
  const rows = (await s.h.db.prepare("SELECT * FROM license_pass_operator_revoke_audit ORDER BY rowid").all()).results;
  assert.deepEqual(rows.map(row => row.status), ["unknown_retry", "revoked", "revoked"]);
  assert.deepEqual(rows.map(row => row.provider_end_called), [1, 0, 0]);
  assert.ok(rows.every(row => row.actor_label === "operator" && row.finished_at && row.target_type === "license" && row.target !== s.reservation.license_id));
  const serialized = JSON.stringify(rows);
  for (const secret of [s.reservation.license_id, s.issued.data.leaseCode, s.email, s.pass.token, body.idempotencyKey]) assert.equal(serialized.includes(secret), false);
});

test("operator audit captures dry runs and refusals and key replay is stable", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  const key = "synthetic-preview-key-123";
  const body = { licenseId: s.reservation.license_id, reason: "ADMIN", idempotencyKey: key };
  const first = await s.h.feature.operatorRevoke(body);
  assert.equal(first.status, "dry_run");
  s.h.leases.delete(s.reservation.license_id);
  assert.deepEqual(await s.h.feature.operatorRevoke(body), first);
  assert.equal((await s.h.feature.operatorRevoke({ ...body, reason: "FRAUD" })).reasonCode, "IDEMPOTENCY_KEY_CONFLICT");
  assert.equal((await s.h.feature.operatorRevoke({ ...body, idempotencyKey: "short-key" })).reasonCode, "INVALID_REQUEST");
  assert.equal((await s.h.feature.operatorRevoke({ leadId: FAKE_LEAD, reason: "ADMIN", idempotencyKey: "synthetic-unknown-lead-key" })).reasonCode, "LEAD_NOT_RESOLVABLE");
  const rows = (await s.h.db.prepare("SELECT * FROM license_pass_operator_revoke_audit ORDER BY rowid").all()).results;
  assert.deepEqual(rows.map(row => row.status), ["dry_run", "dry_run", "refused", "refused", "refused"]);
  assert.deepEqual(rows.map(row => row.reason_code), [null, null, "IDEMPOTENCY_KEY_CONFLICT", "INVALID_REQUEST", "LEAD_NOT_RESOLVABLE"]);
  assert.ok(rows.every(row => row.dry_run === 1 && row.provider_end_called === 0));
  assert.equal(rows[4].target, FAKE_LEAD);
  const keyRows = (await s.h.db.prepare("SELECT * FROM license_pass_operator_revoke_keys").all()).results;
  const serialized = JSON.stringify({ rows, keyRows });
  for (const secret of [s.reservation.license_id, s.issued.data.leaseCode, s.email, s.pass.token, key]) assert.equal(serialized.includes(secret), false);
});

test("operator derives the specified daily key and rejects short keys", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  const body = { licenseId: s.reservation.license_id, reason: "REFUND" };
  assert.equal((await s.h.feature.operatorRevoke(body)).status, "dry_run");
  const input = `license:${body.licenseId}:${body.reason}:${new Date(s.h.now()).toISOString().slice(0, 10)}`;
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input)));
  const expected = [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const row = await s.h.db.prepare("SELECT idempotency_key_hash FROM license_pass_operator_revoke_audit ORDER BY rowid DESC LIMIT 1").first();
  assert.equal(row.idempotency_key_hash, expected);
  assert.equal((await s.h.feature.operatorRevoke({ ...body, idempotencyKey: "123456789012345" })).reasonCode, "INVALID_REQUEST");
  assert.equal((await s.h.feature.operatorRevoke({ ...body, idempotencyKey: "a".repeat(129) })).reasonCode, "INVALID_REQUEST");
  assert.equal((await s.h.feature.operatorRevoke({ ...body, idempotencyKey: "a".repeat(16) })).status, "dry_run");
  assert.equal((await s.h.feature.operatorRevoke({ ...body, idempotencyKey: "b".repeat(128) })).status, "dry_run");
});

test("operator retries a stale confirmation with the same key without ending twice", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  const live = structuredClone(s.h.leases.get(s.reservation.license_id));
  let reads = 0;
  s.h.faults.leaseReadOverride = () => { reads += 1; return reads <= 3 ? live : null; };
  const body = { licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-stale-read-key" };
  assert.equal((await s.h.feature.operatorRevoke(body)).status, "unknown_retry");
  assert.equal((await s.h.feature.operatorRevoke(body)).status, "revoked");
  assert.equal(s.provider.endCalls.length, 1);
  const rows = (await s.h.db.prepare("SELECT status, provider_end_called FROM license_pass_operator_revoke_audit ORDER BY rowid").all()).results;
  assert.deepEqual(rows.map(row => ({ ...row })), [{ status: "unknown_retry", provider_end_called: 1 }, { status: "revoked", provider_end_called: 0 }]);
});

test("concurrent requests with the same key cannot bypass an in-flight preview", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  const lease = structuredClone(s.h.leases.get(s.reservation.license_id));
  let release, entered;
  const waiting = new Promise(resolve => { release = resolve; });
  const reading = new Promise(resolve => { entered = resolve; });
  s.h.faults.leaseReadOverride = async () => { entered(); await waiting; return lease; };
  const body = { licenseId: s.reservation.license_id, reason: "ADMIN", idempotencyKey: "synthetic-concurrent-key" };
  const first = s.h.feature.operatorRevoke(body);
  await reading;
  assert.equal((await s.h.feature.operatorRevoke({ ...body, dryRun: false })).status, "unknown_retry");
  release();
  assert.equal((await first).status, "dry_run");
  assert.equal((await s.h.feature.operatorRevoke({ ...body, dryRun: false })).status, "dry_run");
  assert.equal(s.provider.endCalls.length, 0);
});

test("failed audit dispatch marker prevents the provider end call", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  s.h.store.markOperatorRevokeEnd = async () => false;
  const result = await s.h.feature.operatorRevoke({ licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-audit-failure-key" });
  assert.equal(result.status, "unknown_retry");
  assert.equal(s.provider.endCalls.length, 0);
  const row = await s.h.db.prepare("SELECT provider_end_called, status FROM license_pass_operator_revoke_audit").first();
  assert.equal(row.provider_end_called, 0);
  assert.equal(row.status, "unknown_retry");
});

test("operator timeout followed by a live lease stays quarantined without a second end", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  s.provider.ignoreEnd = true;
  s.provider.failEndRequest = true;
  const body = { licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-timeout-live-key" };
  assert.equal((await s.h.feature.operatorRevoke(body)).status, "unknown_retry");
  assert.equal((await s.h.feature.operatorRevoke(body)).status, "unknown_retry");
  assert.equal(s.provider.endCalls.length, 1);
  assert.equal((await s.h.db.prepare("SELECT state FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first()).state, "quarantined_uncertain_create");
});

test("operator reissue is dry-run by default and flag off refuses execution", async t => {
  const s = await issuedPass(t, { safe: true, envPatch: { ...SAFE, NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED: "1" } });
  const body = { action: "reissue", licenseId: s.reservation.license_id, reason: "ADMIN", idempotencyKey: "synthetic-reissue-preview" };
  const preview = await s.h.feature.operatorRevoke(body);
  assert.equal(preview.status, "dry_run");
  assert.equal(preview.wouldReissue, true);
  assert.equal(preview.deviceMustReclaim, true);
  assert.ok(preview.newTerm.durationMonths <= 12);
  assert.equal(s.provider.endCalls.length, 0);
  const refused = await s.h.feature.operatorRevoke({ ...body, dryRun: false, idempotencyKey: "synthetic-reissue-disabled" });
  assert.equal(refused.reasonCode, "REISSUE_DISABLED");
  assert.equal(s.provider.endCalls.length, 0);
});

test("operator reissue executes once and replays without exposing the new code", async t => {
  const s = await issuedPass(t, { safe: true, envPatch: { ...SAFE, NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED: "1", NODEHUB_LICENSE_PASS_REISSUE_ENABLED: "1" } });
  let creates = 0;
  const originalRequest = s.h.faults.request;
  s.h.faults.request = async (path, request) => {
    if (!path.endsWith("licenses_create_license_lease")) return originalRequest(path, request);
    creates++;
    const start = new Date(s.h.now()), end = new Date(s.h.now()); end.setUTCMonth(end.getUTCMonth() + request.body.durationMonths);
    s.h.leases.set(request.body.licenseId, { licenseId: request.body.licenseId, leaseCode: "synthetic-replacement", startAt: start.toISOString(), endAt: end.toISOString(),
      sharePercentage: request.body.sharePercentage, minUptimePercentage: request.body.minUptimePercentage });
    return { value: true };
  };
  const body = { action: "reissue", licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-reissue-execute" };
  const result = await s.h.feature.operatorRevoke(body);
  const debugPool = await s.h.db.prepare("SELECT state, reissue_phase, quarantine_reason, reissue_create_outcome FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first();
  assert.equal(result.status, "reissued", JSON.stringify({ result, pool: debugPool, endCalls: s.provider.endCalls.length, creates }));
  assert.equal(result.delivery, "pending_owner_approval");
  assert.equal(result.old_code_rejection, "unverified");
  assert.equal(s.provider.endCalls.length, 1);
  assert.equal(creates, 1);
  assert.deepEqual(await s.h.feature.operatorRevoke(body), result);
  const { action: _action, ...revokeBody } = body;
  assert.equal((await s.h.feature.operatorRevoke(revokeBody)).reasonCode, "IDEMPOTENCY_KEY_CONFLICT");
  assert.equal(s.provider.endCalls.length, 1);
  assert.equal(creates, 1);
  const stored = await s.h.db.prepare("SELECT reservation_id FROM license_pass_allocations WHERE reissued_from = ?").bind(s.reservation.reservation_id).first();
  assert.ok(stored);
  const assigned = await s.h.store.readReservationById(stored.reservation_id);
  assert.notEqual(assigned.leaseCode, s.issued.data.leaseCode);
  assert.equal(JSON.stringify(result).includes(assigned.leaseCode), false);
  const audit = await s.h.db.prepare("SELECT status, provider_end_called FROM license_pass_operator_revoke_audit ORDER BY rowid").all();
  assert.deepEqual(audit.results.map(row => [row.status, row.provider_end_called]), [["reissued", 1], ["reissued", 0], ["refused", 0]]);
});

test("owner terms action delegates to reissue with selected terms", async t => {
  const s = await issuedPass(t, { safe: true, envPatch: { ...SAFE, NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED: "1", NODEHUB_LICENSE_PASS_REISSUE_ENABLED: "1", NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: "1" } });
  let creates = 0;
  const originalRequest = s.h.faults.request;
  s.h.faults.request = async (path, request) => {
    if (!path.endsWith("licenses_create_license_lease")) return originalRequest(path, request);
    creates++;
    const start = new Date(s.h.now()), end = new Date(s.h.now()); end.setUTCMonth(end.getUTCMonth() + request.body.durationMonths);
    s.h.leases.set(request.body.licenseId, { licenseId: request.body.licenseId, leaseCode: "synthetic-replacement", startAt: start.toISOString(), endAt: end.toISOString(), sharePercentage: request.body.sharePercentage, minUptimePercentage: request.body.minUptimePercentage });
    return true;
  };
  const terms = { durationMonths: 3, sharePercentage: 60, minUptimePercentage: 40, marketplaceOn: false };
  const session = { tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet };
  const commands = createAdminTermsCommands({ env: s.h.env, now: s.h.now, sessions: { requireSession: async () => session }, assertOwner: async () => {},
    readTarget: async (_session, id, options) => s.h.feature.ownerTermsTarget({}, id, options), previews: createD1AdminTermsPreviews(s.h.db),
    reissue: async ({ target, terms: selected, reissueId }) => s.h.feature.ownerTermsReissue({}, { reservationId: target.reservationId, terms: selected, reissueId }) });
  const preview = await commands.preview({}, { reservationId: s.reservation.reservation_id, terms });
  assert.equal(preview.status, "preview");
  assert.match(preview.warning, /new code.*12 months.*unbound.*re-claim/i);
  assert.equal((await commands.confirm({}, { previewId: preview.previewId, confirm: false })).reasonCode, "TERMS_CONFIRM_REQUIRED");
  assert.equal(creates, 0);
  const result = await commands.confirm({}, { previewId: preview.previewId, confirm: true });
  assert.equal(result.status, "reissued");
  assert.equal(creates, 1);
  assert.deepEqual(await commands.confirm({}, { previewId: preview.previewId, confirm: true }), result);
  assert.equal(creates, 1);
  assert.equal((await commands.preview({}, { reservationId: s.reservation.reservation_id, terms })).reasonCode, "TERMS_TARGET_UNAVAILABLE");
  const newAllocation = await s.h.db.prepare("SELECT reservation_id FROM license_pass_allocations WHERE reissued_from = ?").bind(s.reservation.reservation_id).first();
  assert.deepEqual((await s.h.store.readReservationById(newAllocation.reservation_id)).termsSnapshot, terms);
});

test("owner terms preview target rejects a reserved pass", async t => {
  const s = await issuedPass(t, { safe: true, envPatch: { ...SAFE, NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: "1" } });
  const at = new Date(s.h.now()).toISOString(), expires = new Date(s.h.now() + 900000).toISOString();
  const reservationId = "reservation-pending";
  await s.h.store.addPoolEntries([{ tenantId: s.h.tenantId, entryId: "entry-pending", licenseId: "license-pending", alias: null, leaseState: "not_leased", state: "available", addedAt: at, updatedAt: at }]);
  const claimed = await s.h.store.claimReservation({ reservation: { tenantId: s.h.tenantId, reservationId, widgetId: s.pass.widget.widgetId,
    claimHash: "e".repeat(64), state: "reserved", leaseCode: null, createdAt: at, updatedAt: at, expiresAt: expires },
    job: { tenantId: s.h.tenantId, jobId: "job-pending", reservationId, status: "queued", reason: null, createdAt: at, updatedAt: at } });
  assert.equal(claimed.reserved, true);
  await s.h.db.prepare("UPDATE license_pass_reservations SET owner_subject_id = ?, owner_wallet_address = ? WHERE tenant_id = ? AND reservation_id = ?")
    .bind(`owner-${s.h.tenantId}`, s.h.ownerWallet, s.h.tenantId, reservationId).run();
  assert.equal(await s.h.feature.ownerTermsTarget({}, reservationId), null);
  assert.equal(s.provider.endCalls.length, 0);
});

for (const mode of ["end_unknown", "create_unknown", "create_refused"]) test(`operator reissue safely handles ${mode}`, async t => {
  const s = await issuedPass(t, { safe: true, envPatch: { ...SAFE, NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED: "1", NODEHUB_LICENSE_PASS_REISSUE_ENABLED: "1" } });
  if (mode === "end_unknown") s.provider.ignoreEnd = true;
  let creates = 0;
  const originalRequest = s.h.faults.request;
  s.h.faults.request = async (path, request) => {
    if (!path.endsWith("licenses_create_license_lease")) return originalRequest(path, request);
    creates++;
    if (mode === "create_refused") throw new ProviderError("PROVIDER_HTTP_400", 400);
    const start = new Date(s.h.now()), end = new Date(s.h.now()); end.setUTCMonth(end.getUTCMonth() + request.body.durationMonths);
    s.h.leases.set(request.body.licenseId, { licenseId: request.body.licenseId, leaseCode: "synthetic-replacement", startAt: start.toISOString(), endAt: end.toISOString(),
      sharePercentage: request.body.sharePercentage, minUptimePercentage: request.body.minUptimePercentage });
    throw new ProviderError("PROVIDER_HTTP_503", 503);
  };
  const body = { action: "reissue", licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: `synthetic-reissue-${mode}-key` };
  const result = await s.h.feature.operatorRevoke(body);
  assert.equal(result.status, "unknown_retry");
  assert.equal(result.delivery, undefined);
  assert.equal(s.provider.endCalls.length, 1);
  assert.equal(creates, mode === "end_unknown" ? 0 : 1);
  const pool = await s.h.db.prepare("SELECT state, quarantine_reason FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first();
  assert.equal(pool.state, "quarantined_uncertain_create");
  assert.equal(pool.quarantine_reason, mode === "end_unknown" ? "UNCERTAIN_REVOKE" : mode === "create_refused" ? "REISSUE_CREATE_REFUSED" : "UNCERTAIN_CREATE");
  if (mode === "create_refused") assert.equal((await s.h.feature.operatorRevoke(body)).status, "unknown_retry");
  assert.equal(s.provider.endCalls.length, 1);
  assert.equal(creates, mode === "end_unknown" ? 0 : 1);
});

test('bulk-bound operator revoke rechecks a point row inside its paced write', async t => {
  const s = await issuedPass(t, { envPatch: { ...OPERATOR_ENABLED, NODEHUB_LICENSE_PASS_BULK_ENABLED: '1' }, safe: true });
  let paced = 0, reads = 0;
  const body = { licenseId: s.reservation.license_id, reason: 'ADMIN', dryRun: false, idempotencyKey: 'synthetic-bulk-revoke-key' };
  const bulkExecution = { pacedWrite: async write => { paced++; return write(); },
    readPoint: async (_session, id) => { reads++; return { ...s.h.rows.get(id), flagged: false, inTransit: false }; } };
  assert.equal((await s.h.feature.operatorRevoke(body, { bulkExecution })).status, 'revoked');
  assert.equal(paced, 1);
  assert.ok(reads >= 2);
  assert.equal(s.provider.endCalls.length, 1);
  assert.equal((await s.h.feature.operatorRevoke(body, { bulkExecution })).status, 'revoked');
  assert.equal(s.provider.endCalls.length, 1);
});

for (const outcome of ['success', 'error', 'missing', 'null', 'timeout']) {
  test(`bulk end RPC ${outcome} retains safe revoke confirmation`, async t => {
    const s = await issuedPass(t, { envPatch: { ...OPERATOR_ENABLED, NODEHUB_LICENSE_PASS_BULK_ENABLED: '1', NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED: '1' }, safe: true });
    let calls = 0;
    s.h.faults.request = async (path, req) => {
      if (path !== '/rest/v1/rpc/licenses_bulk_end_license_leases') return null;
      calls++;
      assert.deepEqual(req.body, { license_ids: [s.reservation.license_id] });
      if (outcome === 'success' || outcome === 'timeout') {
        s.h.leases.delete(s.reservation.license_id);
        Object.assign(s.h.rows.get(s.reservation.license_id), { isLeased: false, isBound: false, leaseState: 'not_leased', leaseTo: null });
      }
      if (outcome === 'timeout') throw new Error('SYNTHETIC_TIMEOUT');
      return { value: outcome === 'null' ? null : outcome === 'missing' ? [] : [{ license_id: s.reservation.license_id, success: outcome === 'success', error: outcome === 'success' ? null : 'rejected' }] };
    };
    const body = { licenseId: s.reservation.license_id, reason: 'ADMIN', dryRun: false, idempotencyKey: 'synthetic-bulk-rpc-revoke-key' };
    const bulkExecution = { pacedWrite: async write => write(), readPoint: async (_session, id) => ({ ...s.h.rows.get(id), flagged: false, inTransit: false }) };
    assert.equal((await s.h.feature.operatorRevoke(body, { bulkExecution })).status, outcome === 'success' ? 'revoked' : 'unknown_retry');
    assert.equal(calls, 1);
  });
}

test('bulk-bound revoke quarantines when the fresh row becomes flagged', async t => {
  const s = await issuedPass(t, { envPatch: { ...OPERATOR_ENABLED, NODEHUB_LICENSE_PASS_BULK_ENABLED: '1' }, safe: true });
  const body = { licenseId: s.reservation.license_id, reason: 'ADMIN', dryRun: false, idempotencyKey: 'synthetic-bulk-flagged-key' };
  const bulkExecution = { pacedWrite: async write => write(), readPoint: async (_session, id) => ({ ...s.h.rows.get(id), flagged: true, inTransit: false }) };
  assert.equal((await s.h.feature.operatorRevoke(body, { bulkExecution })).status, 'unknown_retry');
  assert.equal(s.provider.endCalls.length, 0);
  const row = await s.h.db.prepare('SELECT state FROM license_pass_pool WHERE entry_id = ?').bind(s.reservation.entry_id).first();
  assert.equal(row.state, 'quarantined_uncertain_create');
});

test('bound bulk revoke combines fresh target resolution with the audited safe path', async t => {
  const { executeBoundBulkRevokes } = await import('./license-pass-operator-bulk-revoke.mjs');
  const s = await issuedPass(t, { envPatch: { ...OPERATOR_ENABLED, NODEHUB_LICENSE_PASS_BULK_ENABLED: '1' }, safe: true });
  let paced = 0;
  const args = { env: s.h.env, ids: [s.reservation.license_id], tenantId: s.h.tenantId,
    subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet, store: s.h.store, feature: s.h.feature,
    reason: 'ADMIN', idempotencyKey: 'synthetic-bulk-revoke-batch', dryRun: false, now: s.h.now,
    getProviderSession: async () => ({ tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: async (_session, id) => ({ ...s.h.rows.get(id), flagged: false, inTransit: false }),
    readLeaseCode: async (_session, id) => s.h.leases.get(id) ?? null,
    pacedWrite: async write => { paced++; return write(); } };
  assert.deepEqual(await executeBoundBulkRevokes({ ...args, dryRun: true }), [{ id: s.reservation.license_id, status: 'skipped', reason: 'dry_run' }]);
  assert.equal(paced, 0);
  assert.equal(s.provider.endCalls.length, 0);
  assert.deepEqual(await executeBoundBulkRevokes(args), [{ id: s.reservation.license_id, status: 'revoked' }]);
  assert.equal(paced, 1);
  assert.equal(s.provider.endCalls.length, 1);
  assert.deepEqual(await executeBoundBulkRevokes({ ...args, getProviderSession: async () => { throw new Error('unavailable'); } }), [{ id: s.reservation.license_id, status: 'revoked' }]);
  assert.equal(paced, 1);
  assert.equal(s.provider.endCalls.length, 1);
  const audit = (await s.h.db.prepare('SELECT status, provider_end_called FROM license_pass_operator_revoke_audit').all()).results;
  assert.deepEqual(audit.map(row => ({ ...row })), [{ status: 'revoked', provider_end_called: 1 }, { status: 'revoked', provider_end_called: 0 }]);
});

test('bound bulk revoke batches locked items and confirms each fake-provider result', async t => {
  const { executeAuditedBulkRevokes } = await import('./license-pass-operator-bulk-audited-revoke.mjs');
  const { createD1BulkItemLedger } = await import('./storage/d1-license-pass-bulk-ledger.mjs');
  const s = await issuedPass(t, { envPatch: { ...OPERATOR_ENABLED, NODEHUB_LICENSE_PASS_BULK_ENABLED: '1', NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED: '1' }, safe: true, licenseCount: 2 });
  const secondKey = key(2), secondEmail = 'synthetic-second@example.com';
  s.h.admissions.set(secondKey, { email: secondEmail, tenantId: s.h.tenantId, widgetId: s.pass.widget.widgetId, tokenHash: s.config.tokenHash });
  await s.h.feature.request({ widgetId: s.pass.widget.widgetId, token: s.pass.token, requestKey: secondKey, email: secondEmail }, options);
  const reservations = (await s.h.db.prepare('SELECT reservation_id, license_id FROM license_pass_reservations ORDER BY license_id').all()).results;
  const ids = reservations.map(row => row.license_id), calls = [];
  s.h.faults.request = async (path, req) => {
    if (path !== '/rest/v1/rpc/licenses_bulk_end_license_leases') return null;
    calls.push(req.body.license_ids);
    const locked = (await s.h.db.prepare("SELECT reservation_id FROM license_pass_revocations WHERE state='pending' AND lock_owner IS NOT NULL").all()).results;
    assert.equal(locked.length, 2);
    for (const id of req.body.license_ids) {
      s.h.leases.delete(id);
      Object.assign(s.h.rows.get(id), { isLeased: false, isBound: false, leaseState: 'not_leased', leaseTo: null });
    }
    return { value: req.body.license_ids.map(license_id => ({ license_id, success: true, error: null })) };
  };
  const args = { env: s.h.env, ids, tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet,
    store: s.h.store, feature: s.h.feature, reason: 'ADMIN', idempotencyKey: 'synthetic-coordinated-revoke', dryRun: false, now: s.h.now,
    getProviderSession: async () => ({ tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: async (_session, id) => ({ ...s.h.rows.get(id), flagged: false, inTransit: false }),
    readLeaseCode: async (_session, id) => s.h.leases.get(id) ?? null, pacedWrite: async write => write() };
  assert.deepEqual(await executeAuditedBulkRevokes({ ...args, ledger: createD1BulkItemLedger(s.h.db),
    resolveOwner: async () => ({ tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet }),
    pacedWriteForTenant: async () => args.pacedWrite }), ids.map(id => ({ id, status: 'revoked' })));
  assert.deepEqual(calls.map(group => [...group].sort()), [ids]);
});

test('coordinated revoke quarantines error and missing rows and excludes a flagged target', async t => {
  const { executeBoundBulkRevokes } = await import('./license-pass-operator-bulk-revoke.mjs');
  const s = await issuedPass(t, { envPatch: { ...OPERATOR_ENABLED, NODEHUB_LICENSE_PASS_BULK_ENABLED: '1', NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED: '1' }, safe: true, licenseCount: 4 });
  for (let index = 2; index <= 4; index++) {
    const requestKey = key(index), email = `synthetic-${index}@example.com`;
    s.h.admissions.set(requestKey, { email, tenantId: s.h.tenantId, widgetId: s.pass.widget.widgetId, tokenHash: s.config.tokenHash });
    await s.h.feature.request({ widgetId: s.pass.widget.widgetId, token: s.pass.token, requestKey, email }, options);
  }
  const ids = (await s.h.db.prepare('SELECT license_id FROM license_pass_reservations ORDER BY license_id').all()).results.map(row => row.license_id);
  s.h.rows.get(ids[3]).flagged = true;
  const calls = [];
  s.h.faults.request = async (path, req) => {
    if (path !== '/rest/v1/rpc/licenses_bulk_end_license_leases') return null;
    calls.push(req.body.license_ids);
    s.h.leases.delete(ids[0]);
    Object.assign(s.h.rows.get(ids[0]), { isLeased: false, isBound: false, leaseState: 'not_leased', leaseTo: null });
    return { value: [{ license_id: ids[0], success: true, error: null }, { license_id: ids[1], success: false, error: 'rejected' }] };
  };
  const args = { env: s.h.env, ids, tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet,
    store: s.h.store, feature: s.h.feature, reason: 'ADMIN', idempotencyKey: 'synthetic-mixed-revoke-key', dryRun: false, now: s.h.now,
    getProviderSession: async () => ({ tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: async (_session, id) => ({ ...s.h.rows.get(id), inTransit: false }),
    readLeaseCode: async (_session, id) => s.h.leases.get(id) ?? null, pacedWrite: async write => write() };
  const result = await executeBoundBulkRevokes(args);
  assert.deepEqual(result.map(row => row.status), ['revoked', 'unknown_retry', 'unknown_retry', 'skipped']);
  assert.equal(result[3].reason, 'ineligible');
  assert.deepEqual(calls.map(group => [...group].sort()), [ids.slice(0, 3)]);
  const pool = await s.h.store.listPool(s.h.tenantId, { limit: 10 });
  assert.ok(pool.filter(row => [ids[1], ids[2]].includes(row.licenseId)).every(row => row.state === 'quarantined_uncertain_create'));
});

test('coordinated revoke defers the next batch after an HTTP-style 429', async t => {
  const { executeBoundBulkRevokes } = await import('./license-pass-operator-bulk-revoke.mjs');
  const { createD1OperatorBulkWritePacer } = await import('./storage/d1-license-pass-operator-bulk-pacing.mjs');
  const s = await issuedPass(t, { envPatch: { ...OPERATOR_ENABLED, NODEHUB_LICENSE_PASS_BULK_ENABLED: '1', NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED: '1' }, safe: true, licenseCount: 4 });
  for (let index = 2; index <= 4; index++) {
    const requestKey = key(index), email = `synthetic-limited-${index}@example.com`;
    s.h.admissions.set(requestKey, { email, tenantId: s.h.tenantId, widgetId: s.pass.widget.widgetId, tokenHash: s.config.tokenHash });
    await s.h.feature.request({ widgetId: s.pass.widget.widgetId, token: s.pass.token, requestKey, email }, options);
  }
  const ids = (await s.h.db.prepare('SELECT license_id FROM license_pass_reservations ORDER BY license_id').all()).results.map(row => row.license_id), calls = [];
  s.h.faults.request = async (path, req) => {
    if (path !== '/rest/v1/rpc/licenses_bulk_end_license_leases') return null;
    calls.push([req.body.license_ids, s.h.now()]);
    if (calls.length === 1) throw Object.assign(new ProviderError('PROVIDER_HTTP_429', 429), { retryAfterMs: 7000 });
    for (const id of req.body.license_ids) {
      s.h.leases.delete(id);
      Object.assign(s.h.rows.get(id), { isLeased: false, isBound: false, leaseState: 'not_leased', leaseTo: null });
    }
    return { value: req.body.license_ids.map(license_id => ({ license_id, success: true, error: null })) };
  };
  const args = { env: s.h.env, ids, tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet,
    store: s.h.store, feature: s.h.feature, reason: 'ADMIN', idempotencyKey: 'synthetic-coordinated-limit', dryRun: false, now: s.h.now,
    getProviderSession: async () => ({ tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: async (_session, id) => ({ ...s.h.rows.get(id), inTransit: false }),
    readLeaseCode: async (_session, id) => s.h.leases.get(id) ?? null,
    pacedWrite: createD1OperatorBulkWritePacer({ db: s.h.db, tenantId: s.h.tenantId, now: s.h.now, sleep: async ms => s.h.advance(ms) }) };
  assert.deepEqual((await executeBoundBulkRevokes(args)).map(row => row.status), ['unknown_retry', 'unknown_retry', 'unknown_retry', 'revoked']);
  assert.deepEqual(calls.map(call => [...call[0]].sort()), [ids.slice(0, 3), ids.slice(3)]);
  assert.ok(calls[1][1] - calls[0][1] >= 7000);
});

test('null multi-revoke response quarantines every dispatched item even after provider side effects', async t => {
  const { executeBoundBulkRevokes } = await import('./license-pass-operator-bulk-revoke.mjs');
  const s = await issuedPass(t, { envPatch: { ...OPERATOR_ENABLED, NODEHUB_LICENSE_PASS_BULK_ENABLED: '1', NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED: '1' }, safe: true, licenseCount: 2 });
  const requestKey = key(2), email = 'synthetic-null@example.com';
  s.h.admissions.set(requestKey, { email, tenantId: s.h.tenantId, widgetId: s.pass.widget.widgetId, tokenHash: s.config.tokenHash });
  await s.h.feature.request({ widgetId: s.pass.widget.widgetId, token: s.pass.token, requestKey, email }, options);
  const ids = (await s.h.db.prepare('SELECT license_id FROM license_pass_reservations ORDER BY license_id').all()).results.map(row => row.license_id);
  let calls = 0;
  s.h.faults.request = async (path, req) => {
    if (path !== '/rest/v1/rpc/licenses_bulk_end_license_leases') return null;
    calls++;
    for (const id of req.body.license_ids) s.h.leases.delete(id);
    return { value: null };
  };
  const result = await executeBoundBulkRevokes({ env: s.h.env, ids, tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet,
    store: s.h.store, feature: s.h.feature, reason: 'ADMIN', idempotencyKey: 'synthetic-null-bulk-revoke', dryRun: false, now: s.h.now,
    getProviderSession: async () => ({ tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: async (_session, id) => ({ ...s.h.rows.get(id), inTransit: false }),
    readLeaseCode: async (_session, id) => s.h.leases.get(id) ?? null, pacedWrite: async write => write() });
  assert.deepEqual(result.map(row => row.status), ['unknown_retry', 'unknown_retry']);
  assert.equal(calls, 1);
  assert.ok((await s.h.store.listPool(s.h.tenantId, { limit: 10 })).every(row => row.state === 'quarantined_uncertain_create'));
});

test('audited bulk revoke records dry run, skips and replay without a second write', async t => {
  const { executeAuditedBulkRevokes } = await import('./license-pass-operator-bulk-audited-revoke.mjs');
  const { createD1BulkItemLedger } = await import('./storage/d1-license-pass-bulk-ledger.mjs');
  const s = await issuedPass(t, { envPatch: { ...OPERATOR_ENABLED, NODEHUB_LICENSE_PASS_BULK_ENABLED: '1' }, safe: true });
  const id = s.reservation.license_id;
  const args = { env: s.h.env, ids: [id], idempotencyKey: 'synthetic-audited-revoke', reason: 'ADMIN', store: s.h.store, feature: s.h.feature,
    ledger: createD1BulkItemLedger(s.h.db), now: s.h.now,
    resolveOwner: async () => ({ tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet }),
    pacedWriteForTenant: async () => async write => write(),
    getProviderSession: async () => ({ tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: async (_session, licenseId) => ({ ...s.h.rows.get(licenseId), flagged: false, inTransit: false }),
    readLeaseCode: async (_session, licenseId) => s.h.leases.get(licenseId) ?? null };
  assert.deepEqual(await executeAuditedBulkRevokes(args), [{ id, status: 'skipped', reason: 'dry_run' }]);
  assert.deepEqual(await executeAuditedBulkRevokes({ ...args, dryRun: false }), [{ id, status: 'revoked' }]);
  assert.deepEqual(await executeAuditedBulkRevokes({ ...args, dryRun: false }), [{ id, status: 'revoked' }]);
  assert.deepEqual(await executeAuditedBulkRevokes({ ...args, dryRun: false, resolveOwner: async () => ({ tenantId: 'different-tenant', subjectId: 'different-owner', walletAddress: s.h.ownerWallet }) }), [{ id, status: 'refused' }]);
  assert.equal(s.provider.endCalls.length, 1);
  const rows = (await s.h.db.prepare('SELECT status FROM license_pass_bulk_item_audit ORDER BY rowid').all()).results;
  assert.deepEqual(rows.map(row => row.status), ['skipped', 'revoked', 'revoked', 'refused']);
});

test('bulk-bound revoke defers a provider 429 and quarantines without retry', async t => {
  const { createBulkWritePacer } = await import('./license-pass-operator-bulk-pacing.mjs');
  const s = await issuedPass(t, { envPatch: { ...OPERATOR_ENABLED, NODEHUB_LICENSE_PASS_BULK_ENABLED: '1' }, safe: true });
  let attempts = 0, deferredUntil = null;
  s.h.faults.request = async path => {
    if (path !== END_PATH) return null;
    attempts++;
    throw Object.assign(new ProviderError('PROVIDER_HTTP_429', 429), { retryAfterMs: 7000 });
  };
  const pacedWrite = createBulkWritePacer({ reserve: async () => true, defer: async until => { deferredUntil = until; },
    sleep: async () => {}, now: s.h.now });
  const body = { licenseId: s.reservation.license_id, reason: 'ADMIN', dryRun: false, idempotencyKey: 'synthetic-bulk-limited-key' };
  const bulkExecution = { pacedWrite, readPoint: async (_session, id) => ({ ...s.h.rows.get(id), flagged: false, inTransit: false }) };
  const before = s.h.now();
  assert.equal((await s.h.feature.operatorRevoke(body, { bulkExecution })).status, 'unknown_retry');
  assert.equal(attempts, 1);
  assert.equal(deferredUntil, before + 7000);
  const pool = await s.h.db.prepare('SELECT state FROM license_pass_pool WHERE entry_id = ?').bind(s.reservation.entry_id).first();
  assert.equal(pool.state, 'quarantined_uncertain_create');
});

test('bound bulk revoke persists provider backoff in the shared D1 schedule', async t => {
  const { executeBoundBulkRevokes } = await import('./license-pass-operator-bulk-revoke.mjs');
  const { createD1OperatorBulkWritePacer } = await import('./storage/d1-license-pass-operator-bulk-pacing.mjs');
  const s = await issuedPass(t, { envPatch: { ...OPERATOR_ENABLED, NODEHUB_LICENSE_PASS_BULK_ENABLED: '1' }, safe: true });
  let attempts = 0;
  s.h.faults.request = async path => {
    if (path !== END_PATH) return null;
    attempts++;
    throw Object.assign(new ProviderError('PROVIDER_HTTP_429', 429), { retryAfterMs: 7000 });
  };
  const pacedWrite = createD1OperatorBulkWritePacer({ db: s.h.db, tenantId: s.h.tenantId, now: s.h.now, sleep: async ms => s.h.advance(ms) });
  const args = { env: s.h.env, ids: [s.reservation.license_id], tenantId: s.h.tenantId,
    subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet, store: s.h.store, feature: s.h.feature,
    reason: 'ADMIN', idempotencyKey: 'synthetic-durable-bulk-key', dryRun: false, now: s.h.now,
    getProviderSession: async () => ({ tenantId: s.h.tenantId, subjectId: `owner-${s.h.tenantId}`, walletAddress: s.h.ownerWallet, accessToken: 'synthetic' }),
    readLicensePassBulkTarget: async (_session, id) => ({ ...s.h.rows.get(id), flagged: false, inTransit: false }),
    readLeaseCode: async (_session, id) => s.h.leases.get(id) ?? null, pacedWrite };
  const before = s.h.now();
  assert.deepEqual(await executeBoundBulkRevokes(args), [{ id: s.reservation.license_id, status: 'unknown_retry' }]);
  assert.equal(attempts, 1);
  const pacing = await s.h.db.prepare('SELECT next_write_at FROM license_pass_admin_write_pacing WHERE tenant_id = ?').bind(s.h.tenantId).first();
  assert.equal(pacing.next_write_at, before + 7000);
  const pool = await s.h.db.prepare('SELECT state FROM license_pass_pool WHERE entry_id = ?').bind(s.reservation.entry_id).first();
  assert.equal(pool.state, 'quarantined_uncertain_create');
});


test("confirm list proof accepts unleased rows and rejects contradictions", () => {
  for (const leaseTo of [undefined, null, "", " ", "2030-01-01"]) for (const leaseState of [undefined, null, "", " ", "not_leased"]) {
    assert.equal(confirmRevokeListProof({ isLeased: false, isBound: true, leaseTo, leaseState }), true);
  }
  assert.equal(confirmRevokeListProof({ isLeased: false, leaseTo: "2030-01-01" }), true);
  for (const leaseState of ["leased", "awaiting_claim", "leased_device", "leased_no_device"]) assert.equal(confirmRevokeListProof({ isLeased: false, leaseState }), false);
  for (const row of [null, {}, { isLeased: true }]) assert.equal(confirmRevokeListProof(row), false);
});

test("operator confirms a bound unleased row and retains unknown pool lease state", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  const live = structuredClone(s.h.leases.get(s.reservation.license_id));
  let reads = 0;
  s.h.faults.leaseReadOverride = () => {
    if (++reads === 1) return live;
    Object.assign(s.h.rows.get(s.reservation.license_id), { isLeased: false, isBound: true, leaseState: null, leaseTo: "2030-01-01" });
    return null;
  };
  const result = await s.h.feature.operatorRevoke({ licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-bound-confirm" });
  assert.equal(result.status, "revoked");
  assert.equal((await s.h.db.prepare("SELECT lease_state FROM license_pass_pool WHERE entry_id = ?").bind(s.reservation.entry_id).first()).lease_state, "unknown");
});

test("operator retries a failed list proof and records bounded observations", async t => {
  const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
  const live = structuredClone(s.h.leases.get(s.reservation.license_id));
  let reads = 0;
  s.h.faults.leaseReadOverride = () => {
    if (++reads === 1) return live;
    Object.assign(s.h.rows.get(s.reservation.license_id), { isLeased: false, isBound: true, leaseState: "awaiting_claim", leaseTo: null });
    return null;
  };
  const warnings = [];
  t.mock.method(console, "warn", line => warnings.push(JSON.parse(line)));
  const start = s.h.now();
  const result = await s.h.feature.operatorRevoke({ licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-failed-list" });
  assert.equal(result.reasonCode, "LIST_PROOF_FAILED");
  assert.equal(s.h.now() - start, 30000);
  assert.equal(reads, 3);
  assert.deepEqual(warnings.find(x => x.reasonCode === "LIST_PROOF_FAILED" && "isLeased" in x), { event: "license_pass_revoke_unknown_retry", reasonCode: "LIST_PROOF_FAILED", isLeased: false, isBound: true, leaseStatePresent: true, leaseState: "awaiting_claim", leaseToPresent: true, leaseToNonEmpty: false });
  assert.equal((await s.h.db.prepare("SELECT reason_code FROM license_pass_operator_revoke_audit ORDER BY rowid DESC LIMIT 1").first()).reason_code, "LIST_PROOF_FAILED");
});

test("operator retries list proof and accepts recovery only with another null lease", async t => {
  for (const secondLeasePresent of [false, true]) await t.test(String(secondLeasePresent), async t => {
    const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
    const live = structuredClone(s.h.leases.get(s.reservation.license_id));
    let reads = 0;
    s.h.faults.leaseReadOverride = () => {
      reads++;
      if (reads === 1) return live;
      Object.assign(s.h.rows.get(s.reservation.license_id), { isLeased: reads === 2, isBound: true, leaseState: null, leaseTo: null });
      return reads === 3 && secondLeasePresent ? live : null;
    };
    const start = s.h.now();
    const result = await s.h.feature.operatorRevoke({ licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-retry-recovery" });
    assert.equal(result.status, secondLeasePresent ? "unknown_retry" : "revoked");
    if (secondLeasePresent) assert.equal(result.reasonCode, "LEASE_STILL_PRESENT");
    assert.equal(s.h.now() - start, 30000);
    assert.equal(reads, 3);
  });
});


test("operator confirms omitted list booleans using unleased identity", async t => {
  for (const leaseTo of [null, undefined]) await t.test(leaseTo === null ? "empty leaseTo" : "absent leaseTo", async t => {
    const s = await issuedPass(t, { envPatch: OPERATOR_ENABLED, safe: true });
    const live = createLiveData({ request: async (path, request) => {
      if (path.endsWith("licenses_get_all_ids")) return [...s.h.rows.values()].map(row => ({ id: row.id, alias: null, isBound: false, isLeased: false, attested: true, flagged: false, inTransit: false }));
      if (path.endsWith("licenses_get_licenses")) return [...s.h.rows.values()].filter(row => row.id === request.body.licenseId);
      throw new Error("unexpected synthetic route");
    } });
    s.h.faults.readOwnedLicenses = live.readLicensePassTargets;
    const lease = structuredClone(s.h.leases.get(s.reservation.license_id));
    let reads = 0;
    s.h.faults.leaseReadOverride = () => {
      if (++reads === 1) return lease;
      const row = s.h.rows.get(s.reservation.license_id);
      delete row.isLeased;
      delete row.isBound;
      delete row.leaseState;
      if (leaseTo === undefined) delete row.leaseTo;
      else row.leaseTo = leaseTo;
      return null;
    };
    const result = await s.h.feature.operatorRevoke({ licenseId: s.reservation.license_id, reason: "ADMIN", dryRun: false, idempotencyKey: "synthetic-missing-booleans" });
    assert.equal(result.status, "revoked");
    assert.equal(reads, 3);
  });
});

test("a reservation issued before overlap is revocable with the new credential while CCV attests the primary hash", async t => {
  let proofHash;
  const s = await issuedPass(t, { attest: demand => verifyCCVRevocation(demand, async () => Response.json({
    version: 1, revoked: true, widgetTokenHash: proofHash,
  })) });
  const { data: overlap } = await s.h.feature.ownerPassUpdate({ tenantId: s.h.tenantId }, {
    action: "issue-overlap", widgetId: s.config.widgetId, expectedRevision: s.config.revision,
  });
  proofHash = s.config.tokenHash;
  const result = await s.h.feature.revoke(s.revokeBody({ token: overlap.token }), options);
  assert.equal(result.status, "revoked");
  assert.equal(s.provider.endCalls.length, 1);
  assert.equal((await s.h.db.prepare("SELECT reservation_id FROM license_pass_reservations").first()).reservation_id, s.reservation.reservation_id);
});
