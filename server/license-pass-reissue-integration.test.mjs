import assert from "node:assert/strict";
import test from "node:test";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { createD1LicensePassStore } from "./storage/d1-license-pass-store.mjs";
import { ProviderError } from "./provider-http.mjs";
import { runBoundReissue } from "./license-pass-reissue-provider.mjs";
import { changePassTerms, previewPassTerms } from "./license-pass-admin-tools.mjs";

async function fixture(t, mode = "happy") {
  const db = createSqliteD1(); t.after(() => db.close()); db.exec(readMigrationSql());
  const store = createD1LicensePassStore({ db, storageKey: "5b".repeat(32) });
  let clock = Date.parse("2026-09-16T12:00:00.000Z"), endCalls = 0, createCalls = 0, createBody = null;
  const timestamp = () => new Date(clock).toISOString();
  const tenantId = "tenant-synthetic", widgetId = "widget-synthetic", entryId = "entry-synthetic", licenseId = "license-synthetic", reservationId = "reservation-old";
  const reissueId = "a".repeat(64), targetHash = "b".repeat(64), lockOwner = "c".repeat(32);
  await store.addPoolEntries([{ tenantId, entryId, licenseId, alias: null, leaseState: "not_leased", state: "available", addedAt: timestamp(), updatedAt: timestamp() }]);
  const claim = await store.claimReservation({ reservation: { tenantId, reservationId, widgetId, claimHash: "d".repeat(64), state: "reserved", leaseCode: null,
    createdAt: timestamp(), expiresAt: new Date(clock + 900000).toISOString(), updatedAt: timestamp() },
    job: { tenantId, jobId: "job-synthetic", reservationId, status: "queued", reason: null, createdAt: timestamp(), updatedAt: timestamp() } });
  assert.equal(claim.reserved, true);
  assert.equal(await store.assignReservation({ tenantId, entryId, reservationId, leaseCode: "synthetic-old", updatedAt: timestamp() }), true);
  await store.reserveOperatorRevokeKey({ keyHash: reissueId, targetHash, lockOwner, createdAt: timestamp(), lockUntil: new Date(clock + 120000).toISOString() });
  assert.equal(await store.bindOperatorRevokeKey({ keyHash: reissueId, targetHash, lockOwner, tenantId, reservationId }), true);
  const old = await store.readReservationById(reservationId), allocation = await store.readAllocation(reservationId);
  let lease = { licenseId, leaseCode: "synthetic-old", startAt: timestamp(), endAt: new Date(clock + 100000000).toISOString(), sharePercentage: 45, minUptimePercentage: 30 };
  const row = { id: licenseId, ownerWalletAddress: "synthetic-wallet", flagged: false, inTransit: false, isLeased: false, isBound: false, leaseState: "not_leased", leaseTo: lease.endAt };
  const env = { NODEHUB_LICENSE_PASS_REISSUE_ENABLED: "1", NODEHUB_LICENSE_PASS_REVOKE_ENABLED: "1", NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED: "1", NODEHUB_LICENSE_PASS_ISSUING: "1", UNETWORK_LIVE_MUTATIONS: "1" };
  const args = { store, env, tenantId, entryId, reservationId, reissueId, lockOwner, licenseId, ownerSubjectId: "synthetic-owner", ownerWalletAddress: "synthetic-wallet", reservation: old, allocation,
    terms: { durationMonths: 2, sharePercentage: 45, minUptimePercentage: 30, marketplaceOn: false }, now: () => clock, sleep: async ms => { clock += ms; }, newReservationId: () => "reservation-new",
    getSession: async () => ({ tenantId, subjectId: "synthetic-owner", walletAddress: "synthetic-wallet", accessToken: "synthetic" }),
    readLeaseCode: async () => lease && { ...lease }, readOwnedLicenses: async () => [{ ...row }],
    request: async (path, options) => {
      if (path.endsWith("licenses_end_license_lease")) { endCalls++; if (mode !== "end_unknown") lease = null; return true; }
      if (path.endsWith("licenses_create_license_lease")) {
        createCalls++;
        createBody = options.body;
        if (mode === "create_refused") throw new ProviderError("PROVIDER_HTTP_400", 400);
        const start = new Date(clock), end = new Date(clock); end.setUTCMonth(end.getUTCMonth() + createBody.durationMonths);
        lease = { licenseId, leaseCode: "synthetic-new", startAt: start.toISOString(), endAt: end.toISOString(), sharePercentage: createBody.sharePercentage, minUptimePercentage: createBody.minUptimePercentage };
        if (mode === "create_unknown") throw new ProviderError("PROVIDER_HTTP_503", 503);
      }
      return true;
    },
  };
  return { args, db, store, getCalls: () => ({ endCalls, createCalls }), getCreateBody: () => createBody, settleEnd: () => { lease = null; } };
}

for (const mode of ["happy", "end_unknown", "create_unknown", "create_refused"]) test(`bound reissue with D1 and fake provider: ${mode}`, async t => {
  const f = await fixture(t, mode);
  const result = await runBoundReissue(f.args);
  assert.equal(result.status, mode === "happy" ? "reissued" : "unknown_retry");
  assert.equal(f.getCalls().endCalls, 1);
  assert.equal(f.getCalls().createCalls, mode === "end_unknown" ? 0 : 1);
  const pool = await f.db.prepare("SELECT state, quarantine_reason FROM license_pass_pool WHERE tenant_id = ? AND entry_id = ?").bind(f.args.tenantId, f.args.entryId).first();
  assert.equal(pool.state, mode === "happy" ? "assigned" : "quarantined_uncertain_create");
  if (mode !== "happy") {
    assert.equal(result.delivery, undefined);
    assert.equal(pool.quarantine_reason, mode === "end_unknown" ? "UNCERTAIN_REVOKE" : mode === "create_refused" ? "REISSUE_CREATE_REFUSED" : "UNCERTAIN_CREATE");
  }
  if (mode === "happy") {
    assert.equal(result.delivery, "pending_owner_approval");
    assert.equal(JSON.stringify(result).includes("synthetic-new"), false);
    const allocation = await f.db.prepare("SELECT reissued_from FROM license_pass_allocations WHERE tenant_id = ? AND reservation_id = ?").bind(f.args.tenantId, "reservation-new").first();
    assert.equal(allocation.reissued_from, f.args.reservationId);
    const next = await f.store.readReservationById("reservation-new");
    const digest = async value => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).toString("hex");
    assert.notEqual(await digest(next.leaseCode), await digest(f.args.reservation.leaseCode));
    const replay = await runBoundReissue(f.args);
    assert.deepEqual(replay, result);
    assert.deepEqual(f.getCalls(), { endCalls: 1, createCalls: 1 });
  }
});

test("bound reissue flag off makes no provider writes", async t => {
  const f = await fixture(t);
  f.args.env.NODEHUB_LICENSE_PASS_REISSUE_ENABLED = "0";
  assert.equal((await runBoundReissue(f.args)).status, "refused");
  assert.deepEqual(f.getCalls(), { endCalls: 0, createCalls: 0 });
});

test("admin terms reissue records the selected terms in the replacement reservation", async t => {
  const f = await fixture(t);
  f.args.terms = { durationMonths: 3, sharePercentage: 60, minUptimePercentage: 40, marketplaceOn: false };
  f.args.adminTermsChange = true;
  assert.equal((await runBoundReissue(f.args)).reasonCode, "ADMIN_TOOLS_DISABLED");
  assert.deepEqual(f.getCalls(), { endCalls: 0, createCalls: 0 });
  f.args.env.NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED = "1";
  assert.equal((await runBoundReissue(f.args)).status, "reissued");
  const next = await f.store.readReservationById("reservation-new");
  assert.deepEqual(next.termsSnapshot, f.args.terms);
  assert.equal(f.getCreateBody().durationMonths, 3);
  assert.equal(f.getCreateBody().sharePercentage, 60);
  assert.equal(f.getCreateBody().minUptimePercentage, 40);
});

test("confirmed terms preview delegates to the durable reissue runner", async t => {
  const f = await fixture(t);
  f.args.env.NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED = "1";
  const previews = new Map();
  const preview = await previewPassTerms({ env: f.args.env, terms: f.args.terms, savePreview: async terms => { previews.set("preview", terms); return "preview"; } });
  const args = { env: f.args.env, previewId: preview.previewId, consumePreview: async id => { const value = previews.get(id); previews.delete(id); return value; },
    reissue: async terms => runBoundReissue({ ...f.args, adminTermsChange: true, terms }) };
  assert.equal((await changePassTerms({ ...args, confirm: false })).reasonCode, "TERMS_CONFIRM_REQUIRED");
  assert.deepEqual(f.getCalls(), { endCalls: 0, createCalls: 0 });
  assert.equal((await changePassTerms({ ...args, confirm: true })).status, "reissued");
  assert.equal((await changePassTerms({ ...args, confirm: true })).reasonCode, "TERMS_PREVIEW_REQUIRED");
  assert.deepEqual(f.getCalls(), { endCalls: 1, createCalls: 1 });
});

test("admin reissue recovery refuses changed terms before any further provider call", async t => {
  const f = await fixture(t, "end_unknown");
  f.args.env.NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED = "1";
  f.args.adminTermsChange = true;
  assert.equal((await runBoundReissue(f.args)).status, "unknown_retry");
  f.settleEnd();
  const changed = { ...f.args.terms, durationMonths: 3 };
  assert.equal((await runBoundReissue({ ...f.args, terms: changed })).reasonCode, "REISSUE_TERMS_UNVERIFIED");
  assert.deepEqual(f.getCalls(), { endCalls: 1, createCalls: 0 });
  assert.equal((await runBoundReissue(f.args)).status, "reissued");
  assert.deepEqual((await f.store.readReservationById("reservation-new")).termsSnapshot, f.args.terms);
});

test("bound reissue write gates refuse before acquiring a hold", async t => {
  const f = await fixture(t);
  f.args.env.NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED = "0";
  assert.equal((await runBoundReissue(f.args)).status, "refused");
  assert.deepEqual(f.getCalls(), { endCalls: 0, createCalls: 0 });
  assert.equal((await f.store.listPool(f.args.tenantId))[0].state, "assigned");
});

test("bound reissue resumes uncertain end without a second end", async t => {
  const f = await fixture(t, "end_unknown");
  assert.equal((await runBoundReissue(f.args)).status, "unknown_retry");
  f.settleEnd();
  assert.equal((await runBoundReissue(f.args)).status, "reissued");
  assert.deepEqual(f.getCalls(), { endCalls: 1, createCalls: 1 });
});

test("bound reissue adopts attributed uncertain create without another create", async t => {
  const f = await fixture(t, "create_unknown");
  assert.equal((await runBoundReissue(f.args)).status, "unknown_retry");
  assert.equal((await runBoundReissue(f.args)).status, "reissued");
  assert.deepEqual(f.getCalls(), { endCalls: 1, createCalls: 1 });
});

test("bound reissue does not end a lease if its audit write fails", async t => {
  const f = await fixture(t);
  f.args.beforeEnd = async () => false;
  let reads = 0;
  f.args.readLeaseCode = async () => ++reads === 1 ? { leaseCode: f.args.reservation.leaseCode } : null;
  assert.equal((await runBoundReissue(f.args)).status, "unknown_retry");
  assert.equal(reads, 1);
  const pool = await f.db.prepare("SELECT quarantine_reason FROM license_pass_pool WHERE tenant_id = ? AND entry_id = ?").bind(f.args.tenantId, f.args.entryId).first();
  assert.equal(pool.quarantine_reason, "REISSUE_END_NOT_DISPATCHED");
  assert.equal((await runBoundReissue(f.args)).status, "unknown_retry");
  assert.deepEqual(f.getCalls(), { endCalls: 0, createCalls: 0 });
});

test("a pre-create refusal cannot later adopt an unrelated lease", async t => {
  const f = await fixture(t);
  const originalRead = f.args.readLeaseCode;
  let reads = 0;
  f.args.readLeaseCode = async (...args) => {
    reads++;
    if (reads < 4) return originalRead(...args);
    return { licenseId: f.args.licenseId, leaseCode: "synthetic-other", startAt: new Date(f.args.now()).toISOString(),
      endAt: new Date(f.args.now() + 60 * 86400000).toISOString(), sharePercentage: 45, minUptimePercentage: 30 };
  };
  assert.equal((await runBoundReissue(f.args)).status, "unknown_retry");
  const pool = await f.db.prepare("SELECT quarantine_reason FROM license_pass_pool WHERE tenant_id = ? AND entry_id = ?").bind(f.args.tenantId, f.args.entryId).first();
  assert.equal(pool.quarantine_reason, "REISSUE_CREATE_REFUSED");
  assert.equal((await runBoundReissue(f.args)).status, "unknown_retry");
  assert.deepEqual(f.getCalls(), { endCalls: 1, createCalls: 0 });
});
