/**
 * The durable License Pass Widget store, against a real SQLite engine.
 *
 * The suite applies every committed migration with `readMigrationSql()`, so the
 * schema this adapter writes against is the one the migration actually builds:
 * the `CHECK` constraints, the unique indexes (`(tenant_id, license_id)` on the
 * pool, `(widget_id, claim_hash)` on the reservations) and the `ON CONFLICT`
 * targets are exercised rather than re-implemented. `createSqliteD1` hands the
 * real statements to `node:sqlite`, so the atomic claim's "choose and change in
 * one statement" and the text comparison the expiry sweep relies on run the way
 * D1 runs them.
 *
 * `node:sqlite` is required; the suite skips itself when the runtime does not
 * provide it rather than failing for an unrelated reason.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { createD1LicensePassStore } from "./d1-license-pass-store.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";

const MIGRATION = readMigrationSql();
const STORAGE_KEY = "5b".repeat(32);
const TENANT_A = "acct_license_pass_a";
const TENANT_B = "acct_license_pass_b";

function fixedStamp(offsetMs) {
  return new Date(Date.parse("2026-09-16T12:00:00.000Z") + offsetMs).toISOString();
}

/** A distinct SHA-256-shaped digest per seed, so hashes collide only on purpose. */
function hex(seed) {
  return `0123456789abcdef${Number(seed).toString(16).padStart(48, "0")}`;
}

/**
 * A distinct license id per seed. The pool's unique `(tenant_id, license_id)`
 * index means two entries sharing one id are one row, so a seed has to change
 * the license and not only the entry.
 */
function licenseOf(seed) {
  const text = String(seed);
  const digits = /^\d+$/.test(text)
    ? Number(text).toString().padStart(12, "0")
    : String([...text].reduce((sum, character) => sum * 31 + character.codePointAt(0), 7)).padStart(12, "0");
  // A provider license id is a UUID in production; the fixture keeps the
  // variable part decimal so a failing assertion reads as the seed it came from.
  return `00000000-0000-4000-8000-${digits}`;
}

function configOf(tenantId, widgetId, overrides = {}) {
  return {
    tenantId,
    widgetId,
    name: `Widget ${widgetId}`,
    terms: "One license pass per visitor.",
    state: "open",
    tokenHash: hex(11),
    tokenIssuedAt: fixedStamp(-1000),
    createdAt: fixedStamp(-1000),
    updatedAt: fixedStamp(0),
    ...overrides,
  };
}

function poolEntry(seed, overrides = {}) {
  return {
    tenantId: TENANT_A,
    entryId: `entry-${seed}`,
    licenseId: licenseOf(seed),
    alias: `License ${seed}`,
    leaseState: "not_leased",
    state: "available",
    addedAt: fixedStamp(0),
    updatedAt: fixedStamp(0),
    ...overrides,
  };
}

function reservationOf(tenantId, reservationId, widgetId, overrides = {}) {
  return {
    tenantId,
    reservationId,
    widgetId,
    entryId: "entry-0000",
    licenseId: licenseOf(0),
    alias: null,
    claimHash: hex(reservationId.length % 97),
    state: "reserved",
    leaseCode: null,
    createdAt: fixedStamp(0),
    expiresAt: fixedStamp(15 * 60_000),
    updatedAt: fixedStamp(0),
    ...overrides,
  };
}

function jobOf(tenantId, jobId, reservationId, overrides = {}) {
  return {
    tenantId,
    jobId,
    reservationId,
    kind: "provider_generation",
    status: "queued",
    reason: null,
    createdAt: fixedStamp(0),
    updatedAt: fixedStamp(0),
    ...overrides,
  };
}

let createSqliteD1 = null;
let sqliteUnavailable = false;
try {
  ({ createSqliteD1 } = await import("./d1-sqlite-shim.mjs"));
} catch (error) {
  // Only a genuinely missing `node:sqlite` builtin may skip this suite. A syntax
  // error or a broken specifier inside the shim has to fail loudly instead of
  // turning the suite into a silent no-op.
  const missingSqlite = error?.code === "ERR_UNKNOWN_BUILTIN_MODULE" && /node:sqlite\b/.test(String(error?.message));
  if (!missingSqlite) throw error;
  sqliteUnavailable = true;
}

describe("D1 license-pass store", { skip: sqliteUnavailable ? "node:sqlite unavailable" : false }, () => {
  const directories = [];

  function freshStore() {
    const directory = mkdtempSync(join(tmpdir(), "nodehub-license-pass-"));
    directories.push(directory);
    const db = createSqliteD1({ filePath: join(directory, "nodehub.sqlite") });
    db.exec(MIGRATION);
    return { db, store: createD1LicensePassStore({ db, storageKey: STORAGE_KEY }) };
  }

  after(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  });

  it("upserts a config and reads it back by tenant and by widget, with a NULL token hash", async () => {
    const { db, store } = freshStore();
    await store.writeConfig({
      tenantId: TENANT_A,
      widgetId: "widget_alpha_1",
      name: "Alpha widget",
      terms: "One license pass per visitor.",
      state: "closed",
      tokenHash: null,
      tokenIssuedAt: null,
      createdAt: fixedStamp(-60_000),
      updatedAt: fixedStamp(0),
    });

    const byTenant = await store.readConfig(TENANT_A);
    assert.equal(byTenant.tokenHash, null);
    assert.equal(byTenant.tokenIssuedAt, null);
    assert.equal(byTenant.state, "closed");
    assert.equal(byTenant.widgetId, "widget_alpha_1");
    assert.deepEqual(await store.readConfigByWidget("widget_alpha_1"), byTenant);
    assert.equal(await store.readConfig("acct_missing"), null);
    assert.equal(await store.readConfigByWidget("widget_missing"), null);

    // The upsert rewrites every column, so rotating a token in sets the pair.
    await store.writeConfig({
      tenantId: TENANT_A,
      widgetId: "widget_alpha_1",
      name: "Alpha widget renamed",
      terms: "Updated terms.",
      state: "open",
      tokenHash: hex(1),
      tokenIssuedAt: fixedStamp(0),
      createdAt: fixedStamp(-60_000),
      updatedAt: fixedStamp(1000),
    });
    const rotated = await store.readConfig(TENANT_A);
    assert.equal(rotated.tokenHash, hex(1));
    assert.equal(rotated.tokenIssuedAt, fixedStamp(0));
    assert.equal(rotated.name, "Alpha widget renamed");
    assert.equal(rotated.state, "open");
    assert.equal(rotated.createdAt, fixedStamp(-60_000));
    assert.equal(rotated.updatedAt, fixedStamp(1000));

    // One row per tenant is the primary key, so that rotation updated the row
    // rather than adding a second widget.
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM license_pass_configs").first()).count, 1);

    // Rotating the token out clears both halves of the pair.
    await store.writeConfig(configOf(TENANT_A, "widget_alpha_1", { name: "Alpha widget renamed", tokenHash: null, tokenIssuedAt: null, createdAt: fixedStamp(-60_000), updatedAt: fixedStamp(2000) }));
    const cleared = await store.readConfig(TENANT_A);
    assert.equal(cleared.tokenHash, null);
    assert.equal(cleared.tokenIssuedAt, null);
  });

  it("classifies a repeated add as inserted, refreshed, revived, or unchanged", async () => {
    const { store } = freshStore();
    const first = poolEntry("a1");

    assert.deepEqual(await store.addPoolEntries([first]), [{ licenseId: first.licenseId, entryId: first.entryId, outcome: "inserted" }]);
    // A second add of an available row refreshes it in place and keeps its id.
    assert.deepEqual(await store.addPoolEntries([first]), [{ licenseId: first.licenseId, entryId: first.entryId, outcome: "refreshed" }]);
    assert.equal((await store.listPool(TENANT_A)).length, 1);

    assert.equal(await store.disablePoolEntry({ tenantId: TENANT_A, entryId: first.entryId, updatedAt: fixedStamp(1000) }), true);
    assert.equal((await store.countPool(TENANT_A)).disabled, 1);
    const revived = poolEntry("a1", { alias: "License a1 rotated", leaseState: "leased", addedAt: fixedStamp(5000), updatedAt: fixedStamp(5000) });
    assert.deepEqual(await store.addPoolEntries([revived]), [{ licenseId: first.licenseId, entryId: first.entryId, outcome: "revived" }]);
    // The revive refreshes alias and lease state, lands back in rotation, and
    // keeps the entry id.
    const afterRevive = (await store.listPool(TENANT_A))[0];
    assert.equal(afterRevive.state, "available");
    assert.equal(afterRevive.alias, "License a1 rotated");
    assert.equal(afterRevive.leaseState, "leased");
    assert.equal(afterRevive.entryId, first.entryId);
    // The row was first added at the original stamp, so the hand-out order is
    // stable across a revive.
    assert.equal(afterRevive.addedAt, fixedStamp(0));

    // A reserved row is never touched by an add, even one that would revive it.
    // The row is brought back to the only lease state a claim may take before
    // the claim, so what this case tests is the reservation and nothing else.
    assert.deepEqual(await store.addPoolEntries([poolEntry("a1", { alias: "License a1 rotated", leaseState: "not_leased", updatedAt: fixedStamp(2000) })]), [{ licenseId: first.licenseId, entryId: first.entryId, outcome: "refreshed" }]);
    const claim = await store.reservePoolEntry({
      tenantId: TENANT_A,
      reservationId: "reservation_0001",
      expiresAt: fixedStamp(15 * 60_000),
      updatedAt: fixedStamp(1000),
    });
    assert.equal(claim.reserved, true);
    assert.deepEqual(await store.addPoolEntries([poolEntry("a1")]), [{ licenseId: first.licenseId, entryId: first.entryId, outcome: "unchanged" }]);
    const held = (await store.listPool(TENANT_A))[0];
    assert.equal(held.state, "reserved");
    assert.equal(held.alias, "License a1 rotated");
    assert.equal(held.reservationId, "reservation_0001");
    assert.equal(held.reservedUntil, fixedStamp(15 * 60_000));
  });

  it("settles 25 concurrent claims on 5 available entries with exactly 5 winners", async () => {
    const { store } = freshStore();
    await store.addPoolEntries([0, 1, 2, 3, 4].map((seed) => poolEntry(String(seed).padStart(2, "0"))));
    // Five distinct rows, not one row added five times.
    assert.deepEqual(await store.countPool(TENANT_A), { available: 5, reserved: 0, assigned: 0, disabled: 0, total: 5 });

    const claims = await Promise.all(Array.from({ length: 25 }, (_, index) => store.reservePoolEntry({
      tenantId: TENANT_A,
      reservationId: `reservation_${String(index).padStart(4, "0")}`,
      expiresAt: fixedStamp(15 * 60_000),
      updatedAt: fixedStamp(1000 + index),
    })));

    const winners = claims.filter((claim) => claim.reserved);
    assert.equal(winners.length, 5);
    // Five distinct entries, not five reads of one row.
    assert.equal(new Set(winners.map((claim) => claim.entry.entryId)).size, 5);
    assert.deepEqual(await store.countPool(TENANT_A), { available: 0, reserved: 5, assigned: 0, disabled: 0, total: 5 });

    // Each claimed row carries the reservation that won it, so no two winners
    // share a row.
    const pool = await store.listPool(TENANT_A);
    assert.deepEqual([...new Set(pool.map((row) => row.reservationId))].sort(), [
      "reservation_0000",
      "reservation_0001",
      "reservation_0002",
      "reservation_0003",
      "reservation_0004",
    ]);

    const late = await store.reservePoolEntry({
      tenantId: TENANT_A,
      reservationId: "reservation_9999",
      expiresAt: fixedStamp(15 * 60_000),
      updatedAt: fixedStamp(9999),
    });
    assert.deepEqual(late, { reserved: false, entry: null });
    assert.deepEqual(await store.countPool(TENANT_A), { available: 0, reserved: 5, assigned: 0, disabled: 0, total: 5 });
  });

  it("claims a pool row and records its reservation and job atomically", async () => {
    const { store } = freshStore();
    await store.addPoolEntries([poolEntry("atomic")]);
    const reservation = {
      tenantId: TENANT_A,
      reservationId: "reservation_atomic",
      widgetId: "widget_alpha_1",
      claimHash: hex(42),
      state: "reserved",
      leaseCode: null,
      createdAt: fixedStamp(0),
      expiresAt: fixedStamp(15 * 60_000),
      updatedAt: fixedStamp(0),
    };
    const job = {
      tenantId: TENANT_A,
      jobId: "job_atomic_1",
      reservationId: reservation.reservationId,
      status: "queued",
      reason: null,
      createdAt: fixedStamp(0),
      updatedAt: fixedStamp(0),
    };
    const first = await store.claimReservation({ reservation, job });
    assert.equal(first.reserved, true);
    assert.equal((await store.readReservationById(reservation.reservationId)).entryId, first.entry.entryId);
    assert.equal((await store.listJobs(TENANT_A)).length, 1);

    // A concurrent replay cannot claim another row: the failed batch rolls its
    // temporary pool update back and returns the winner's reservation.
    const replay = await store.claimReservation({
      reservation: { ...reservation, reservationId: "reservation_atomic_2" },
      job: { ...job, jobId: "job_atomic_2", reservationId: "reservation_atomic_2" },
    });
    assert.equal(replay.reserved, false);
    assert.equal(replay.existing.reservationId, reservation.reservationId);
    assert.deepEqual(await store.countPool(TENANT_A), { available: 0, reserved: 1, assigned: 0, disabled: 0, total: 1 });
  });

  it("renews and assigns a reservation only while both durable rows are held", async () => {
    const { store } = freshStore();
    await store.addPoolEntries([poolEntry("settle")]);
    const reservation = {
      tenantId: TENANT_A,
      reservationId: "reservation_settle",
      widgetId: "widget_alpha_1",
      claimHash: hex(43),
      state: "reserved",
      leaseCode: null,
      createdAt: fixedStamp(0),
      expiresAt: fixedStamp(15 * 60_000),
      updatedAt: fixedStamp(0),
    };
    const job = {
      tenantId: TENANT_A,
      jobId: "job_settle_1",
      reservationId: reservation.reservationId,
      status: "queued",
      reason: null,
      createdAt: fixedStamp(0),
      updatedAt: fixedStamp(0),
    };
    const claim = await store.claimReservation({ reservation, job });
    assert.equal(await store.assignReservation({ tenantId: TENANT_A, entryId: "entry-wrong", reservationId: reservation.reservationId, leaseCode: "lease-wrong", updatedAt: fixedStamp(500) }), false);
    assert.equal((await store.readReservationById(reservation.reservationId)).state, "reserved");
    const extended = fixedStamp(20 * 60_000);
    assert.equal(await store.renewReservation({ reservationId: reservation.reservationId, expectedExpiresAt: reservation.expiresAt, expiresAt: extended, updatedAt: fixedStamp(1000) }), true);
    assert.equal(await store.assignReservation({ tenantId: TENANT_A, entryId: claim.entry.entryId, reservationId: reservation.reservationId, leaseCode: "lease-settle", updatedAt: fixedStamp(2000) }), true);
    assert.equal((await store.readReservationById(reservation.reservationId)).state, "assigned");
    assert.equal((await store.listPool(TENANT_A))[0].state, "assigned");
    assert.equal(await store.renewReservation({ reservationId: reservation.reservationId, expectedExpiresAt: reservation.expiresAt, expiresAt: fixedStamp(30 * 60_000), updatedAt: fixedStamp(3000) }), false);
  });

  it("never claims a row whose lease state is not not_leased", async () => {
    const { db, store } = freshStore();
    // Three rows, written directly so each one's state is exactly what the case
    // needs. The migration describes `disabled` as "the tenant took it out of
    // rotation, or it was added while ineligible", so an entry whose provider
    // lease state is not `not_leased` is added out of rotation.
    const insert = db.prepare("INSERT INTO license_pass_pool (tenant_id, entry_id, license_id, alias, lease_state, state, reservation_id, reserved_until, added_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    // An ineligible row that is nonetheless `available` is the strongest form of
    // the claim: if the lease-state predicate is broken, this row is not skipped
    // and the claim takes it, because it is also the only eligible-looking one.
    await insert.bind(TENANT_A, "entry-lease-device", licenseOf(1), null, "leased_device", "available", null, null, fixedStamp(0), fixedStamp(0)).run();
    // A disabled row whose provider state is not `not_leased`, older than every
    // available row, so the predicate is load-bearing for it too.
    await insert.bind(TENANT_A, "entry-leased-older", licenseOf(2), null, "leased", "disabled", null, null, fixedStamp(-120_000), fixedStamp(-120_000)).run();
    // The one row a correct claim must choose, even though it is the newest.
    await insert.bind(TENANT_A, "entry-free-license", licenseOf(3), null, "not_leased", "available", null, null, fixedStamp(-60_000), fixedStamp(-60_000)).run();

    const claim = await store.reservePoolEntry({
      tenantId: TENANT_A,
      reservationId: "reservation_0001",
      expiresAt: fixedStamp(15 * 60_000),
      updatedAt: fixedStamp(1000),
    });
    assert.equal(claim.reserved, true);
    assert.equal(claim.entry.entryId, "entry-free-license");
    assert.equal(claim.entry.leaseState, "not_leased");
    // The leased-device row kept its own state: the claim neither took it nor
    // moved it, which is what a predicate that reads before it writes would do.
    assert.deepEqual(await store.countPool(TENANT_A), { available: 1, reserved: 1, assigned: 0, disabled: 1, total: 3 });
    assert.equal((await store.listPool(TENANT_A)).find((row) => row.entryId === "entry-lease-device").state, "available");
  });

  it("replays a repeated claim to the winner's reservation", async () => {
    const { store } = freshStore();
    const claimHash = hex(7);
    const reservation = reservationOf(TENANT_A, "reservation_0001", "widget_alpha_1", { claimHash });
    const job = jobOf(TENANT_A, "job_00000001", "reservation_0001");

    const first = await store.insertReservation({ reservation, job });
    assert.deepEqual(first, { inserted: true, existing: null });
    assert.equal((await store.readReservationByClaim({ widgetId: "widget_alpha_1", claimHash })).reservationId, "reservation_0001");

    // The same key again: the unique index refuses the insert, and the caller
    // gets the winner's pass rather than a second license.
    const replay = await store.insertReservation({
      reservation: reservationOf(TENANT_A, "reservation_0002", "widget_alpha_1", { claimHash, createdAt: fixedStamp(2000), updatedAt: fixedStamp(2000) }),
      job: jobOf(TENANT_A, "job_00000002", "reservation_0002", { createdAt: fixedStamp(2000), updatedAt: fixedStamp(2000) }),
    });
    assert.equal(replay.inserted, false);
    assert.equal(replay.existing.reservationId, "reservation_0001");
    assert.equal(replay.existing.claimHash, claimHash);
    assert.equal(replay.existing.state, "reserved");
    assert.equal(replay.existing.leaseCode, null);
    assert.equal((await store.listReservations(TENANT_A)).length, 1);
    assert.equal((await store.listJobs(TENANT_A)).length, 1);
    // A global id lookup is by id alone, and the anonymous pass read uses it.
    assert.equal((await store.readReservationById("reservation_0001")).widgetId, "widget_alpha_1");
    assert.equal(await store.readReservationById("reservation_missing"), null);
    assert.equal(await store.readReservationByClaim({ widgetId: "widget_alpha_1", claimHash: hex(8) }), null);
  });

  it("keeps two tenants apart on every scoped read and write", async () => {
    const { store } = freshStore();
    await store.writeConfig(configOf(TENANT_A, "widget_alpha_1"));
    await store.writeConfig(configOf(TENANT_B, "widget_beta_1"));
    // The two entries carry different ids as well as different tenants, so the
    // tenant-scoped statements below are what keep them apart rather than the
    // primary key.
    await store.addPoolEntries([poolEntry("a1", { entryId: "entry-tenant-a" })]);
    await store.addPoolEntries([poolEntry("b1", { tenantId: TENANT_B, entryId: "entry-tenant-b" })]);
    assert.equal((await store.listPool(TENANT_A)).length, 1);
    assert.equal((await store.listPool(TENANT_B)).length, 1);

    assert.equal((await store.readConfig(TENANT_A)).tenantId, TENANT_A);
    assert.equal((await store.readConfig(TENANT_B)).widgetId, "widget_beta_1");
    assert.deepEqual((await store.listPool(TENANT_A)).map((row) => row.entryId), ["entry-tenant-a"]);
    assert.deepEqual((await store.listPool(TENANT_B)).map((row) => row.entryId), ["entry-tenant-b"]);
    assert.deepEqual(await store.countPool(TENANT_A), { available: 1, reserved: 0, assigned: 0, disabled: 0, total: 1 });

    // Tenant B claims its own entry and records its own pass.
    const claimB = await store.reservePoolEntry({
      tenantId: TENANT_B,
      reservationId: "reservation_beta_1",
      expiresAt: fixedStamp(15 * 60_000),
      updatedAt: fixedStamp(1000),
    });
    assert.equal(claimB.reserved, true);
    assert.equal(claimB.entry.entryId, "entry-tenant-b");
    await store.insertReservation({
      reservation: reservationOf(TENANT_B, "reservation_beta_1", "widget_beta_1", { entryId: "entry-tenant-b", licenseId: licenseOf("b1") }),
      job: jobOf(TENANT_B, "job_beta_0001", "reservation_beta_1"),
    });

    const claimA = await store.reservePoolEntry({
      tenantId: TENANT_A,
      reservationId: "reservation_alpha_1",
      expiresAt: fixedStamp(15 * 60_000),
      updatedAt: fixedStamp(1000),
    });
    assert.equal(claimA.reserved, true);
    await store.insertReservation({
      reservation: reservationOf(TENANT_A, "reservation_alpha_1", "widget_alpha_1", { entryId: "entry-tenant-a", licenseId: licenseOf("a1") }),
      job: jobOf(TENANT_A, "job_alpha_0001", "reservation_alpha_1"),
    });

    assert.deepEqual((await store.listReservations(TENANT_A)).map((row) => row.reservationId), ["reservation_alpha_1"]);
    assert.deepEqual((await store.listReservations(TENANT_B)).map((row) => row.reservationId), ["reservation_beta_1"]);
    assert.deepEqual((await store.listJobs(TENANT_A)).map((row) => row.jobId), ["job_alpha_0001"]);

    // Writes that are keyed on B's pool entry are tenant-scoped, so A's tenant
    // cannot reach a row that is B's: the scope is part of the predicate, not a
    // filter applied afterwards.
    assert.equal(await store.disablePoolEntry({ tenantId: TENANT_A, entryId: "entry-tenant-b", updatedAt: fixedStamp(2000) }), false);
    assert.equal(await store.retirePoolEntry({ tenantId: TENANT_A, entryId: "entry-tenant-b", reservationId: "reservation_beta_1", updatedAt: fixedStamp(2000) }), false);
    assert.equal((await store.listPool(TENANT_B))[0].state, "reserved");
    assert.deepEqual(await store.countPool(TENANT_B), { available: 0, reserved: 1, assigned: 0, disabled: 0, total: 1 });

    // `updateReservation` is the one global transition, keyed on the random
    // reservation id alone because the anonymous pass read is too. It lands on
    // B's reservation and on none of A's, which is the isolation property the
    // shared id space actually relies on.
    assert.equal(await store.updateReservation({ reservationId: "reservation_beta_1", state: "assigned", leaseCode: "code-beta", updatedAt: fixedStamp(2000) }), true);
    assert.equal((await store.readReservationById("reservation_beta_1")).state, "assigned");
    assert.equal((await store.readReservationById("reservation_beta_1")).leaseCode, "code-beta");
    // A's own reservation was not reached by it.
    assert.equal((await store.readReservationById("reservation_alpha_1")).state, "reserved");
    assert.equal((await store.readReservationById("reservation_alpha_1")).leaseCode, null);
  });

  it("expires a past-due reservation, returns its entry, and leaves a future one alone", async () => {
    const { store } = freshStore();
    await store.addPoolEntries([poolEntry("d1"), poolEntry("d2")]);
    const past = await store.reservePoolEntry({
      tenantId: TENANT_A,
      reservationId: "reservation_past",
      expiresAt: fixedStamp(-60_000),
      updatedAt: fixedStamp(-120_000),
    });
    const future = await store.reservePoolEntry({
      tenantId: TENANT_A,
      reservationId: "reservation_future",
      expiresAt: fixedStamp(60 * 60_000),
      updatedAt: fixedStamp(-120_000),
    });
    assert.equal(past.reserved, true);
    assert.equal(future.reserved, true);
    assert.equal((await store.countPool(TENANT_A)).reserved, 2);

    await store.insertReservation({
      reservation: reservationOf(TENANT_A, "reservation_past", "widget_alpha_1", {
        entryId: past.entry.entryId,
        licenseId: past.entry.licenseId,
        createdAt: fixedStamp(-120_000),
        expiresAt: fixedStamp(-60_000),
        updatedAt: fixedStamp(-120_000),
      }),
      job: jobOf(TENANT_A, "job_past_0001", "reservation_past", { createdAt: fixedStamp(-120_000) }),
    });
    await store.insertReservation({
      reservation: reservationOf(TENANT_A, "reservation_future", "widget_alpha_1", {
        entryId: future.entry.entryId,
        licenseId: future.entry.licenseId,
        createdAt: fixedStamp(-120_000),
        expiresAt: fixedStamp(60 * 60_000),
        updatedAt: fixedStamp(-120_000),
      }),
      job: jobOf(TENANT_A, "job_future_01", "reservation_future", { createdAt: fixedStamp(-120_000) }),
    });

    const now = fixedStamp(0);
    assert.equal(await store.expireReservations(now), 1);
    assert.equal((await store.readReservationById("reservation_past")).state, "expired");
    assert.equal((await store.readReservationById("reservation_future")).state, "reserved");
    // The past reservation's entry is back in rotation; the future one's is not.
    const pool = await store.listPool(TENANT_A);
    const freed = pool.find((row) => row.entryId === past.entry.entryId);
    const held = pool.find((row) => row.entryId === future.entry.entryId);
    assert.equal(freed.state, "available");
    assert.equal(freed.reservationId, null);
    assert.equal(freed.reservedUntil, null);
    assert.equal(held.state, "reserved");
    assert.deepEqual(await store.countPool(TENANT_A), { available: 1, reserved: 1, assigned: 0, disabled: 0, total: 2 });
    // A second sweep has nothing left to settle.
    assert.equal(await store.expireReservations(now), 0);
  });

  it("unlocks an orphaned pool claim after its deadline", async () => {
    const { store } = freshStore();
    await store.addPoolEntries([poolEntry("orphan")]);
    const claim = await store.reservePoolEntry({
      tenantId: TENANT_A,
      reservationId: "reservation_orphan",
      expiresAt: fixedStamp(15 * 60_000),
      updatedAt: fixedStamp(0),
    });
    assert.equal(claim.reserved, true);

    // No reservation row was ever written. The bounded sweep still recovers the
    // pool row once the claim deadline passes instead of leaking the license.
    assert.equal(await store.expireReservations(fixedStamp(15 * 60_000)), 0);
    const recovered = (await store.listPool(TENANT_A))[0];
    assert.equal(recovered.state, "available");
    assert.equal(recovered.reservationId, null);
    assert.equal(recovered.reservedUntil, null);
  });

  it("retires a reserved entry so its license is never handed to a second visitor", async () => {
    const { store } = freshStore();
    await store.addPoolEntries([poolEntry("e1"), poolEntry("e2")]);
    const claim = await store.reservePoolEntry({
      tenantId: TENANT_A,
      reservationId: "reservation_retire",
      expiresAt: fixedStamp(15 * 60_000),
      updatedAt: fixedStamp(1000),
    });
    assert.equal(claim.reserved, true);
    assert.deepEqual(await store.countPool(TENANT_A), { available: 1, reserved: 1, assigned: 0, disabled: 0, total: 2 });

    // A reservation id that does not hold this row is refused and changes
    // nothing.
    assert.equal(await store.retirePoolEntry({ tenantId: TENANT_A, entryId: claim.entry.entryId, reservationId: "reservation_other", updatedAt: fixedStamp(2000) }), false);
    assert.equal((await store.listPool(TENANT_A)).find((row) => row.entryId === claim.entry.entryId).state, "reserved");
    assert.deepEqual(await store.countPool(TENANT_A), { available: 1, reserved: 1, assigned: 0, disabled: 0, total: 2 });

    assert.equal(await store.retirePoolEntry({ tenantId: TENANT_A, entryId: claim.entry.entryId, reservationId: "reservation_retire", updatedAt: fixedStamp(3000) }), true);
    const retired = (await store.listPool(TENANT_A)).find((row) => row.entryId === claim.entry.entryId);
    assert.equal(retired.state, "disabled");
    assert.equal(retired.reservationId, null);
    assert.equal(retired.reservedUntil, null);
    assert.equal(retired.updatedAt, fixedStamp(3000));
    assert.deepEqual(await store.countPool(TENANT_A), { available: 1, reserved: 0, assigned: 0, disabled: 1, total: 2 });
    // The retired entry stays out of rotation: a later claim takes the other one.
    const next = await store.reservePoolEntry({
      tenantId: TENANT_A,
      reservationId: "reservation_next_1",
      expiresAt: fixedStamp(15 * 60_000),
      updatedAt: fixedStamp(4000),
    });
    assert.equal(next.reserved, true);
    assert.notEqual(next.entry.entryId, claim.entry.entryId);
  });

  it("refuses a reservation and a pool row the migration would reject", async () => {
    const { db } = freshStore();
    const reservation = reservationOf(TENANT_A, "reservation_bad_1", "widget_alpha_1");
    const columns = "(tenant_id, reservation_id, widget_id, entry_id, license_id, alias, claim_hash, state, lease_code, created_at, expires_at, updated_at)";
    // `assigned` without a lease code is the reservation pair constraint.
    await assert.rejects(db.prepare(`INSERT INTO license_pass_reservations ${columns} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(reservation.tenantId, reservation.reservationId, reservation.widgetId, reservation.entryId, reservation.licenseId, reservation.alias, reservation.claimHash, "assigned", null, reservation.createdAt, reservation.expiresAt, reservation.updatedAt)
      .run());
    // An unknown lease state is outside the domain the claim predicate keys on.
    await assert.rejects(db.prepare("INSERT INTO license_pass_pool (tenant_id, entry_id, license_id, alias, lease_state, state, reservation_id, reserved_until, added_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(TENANT_A, "entry-bad-lease", licenseOf(9), null, "sideways", "available", null, null, fixedStamp(0), fixedStamp(0))
      .run());
  });

  it("rejects malformed arguments with LICENSE_PASS_STORAGE_INVALID", async () => {
    const { store } = freshStore();
    const invalid = { message: "LICENSE_PASS_STORAGE_INVALID" };
    await assert.rejects(store.readConfig(""), invalid);
    await assert.rejects(store.readConfigByWidget("short"), invalid);
    await assert.rejects(store.listPool(TENANT_A, { limit: 0 }), invalid);
    await assert.rejects(store.listReservations(TENANT_A, { limit: 10_000 }), invalid);
    await assert.rejects(store.writeConfig(configOf(TENANT_A, "widget_alpha_1", { state: "paused" })), invalid);
    // The token hash and its issue time are one pair: neither half can appear
    // without the other.
    await assert.rejects(store.writeConfig(configOf(TENANT_A, "widget_alpha_1", { tokenHash: hex(3), tokenIssuedAt: null })), invalid);
    await assert.rejects(store.writeConfig(configOf(TENANT_A, "widget_alpha_1", { tokenHash: null, tokenIssuedAt: fixedStamp(0) })), invalid);
    await assert.rejects(store.writeConfig(configOf(TENANT_A, "widget_alpha_1", { tokenHash: "not-a-digest" })), invalid);
    await assert.rejects(store.writeConfig(configOf(TENANT_A, "widget_alpha_1", { updatedAt: "2026-09-16" })), invalid);
    await assert.rejects(store.addPoolEntries([poolEntry("z1", { state: "reserved" })]), invalid);
    await assert.rejects(store.addPoolEntries([poolEntry("z1", { addedAt: "2026-09-16" })]), invalid);
    await assert.rejects(store.addPoolEntries([poolEntry("z1", { leaseState: "sideways" })]), invalid);
    // The add is tenant-scoped, so a mixed call is refused rather than silently
    // attributed to one tenant.
    await assert.rejects(store.addPoolEntries([poolEntry("z1"), poolEntry("z2", { tenantId: TENANT_B })]), invalid);
    await assert.rejects(store.reservePoolEntry({ tenantId: TENANT_A, reservationId: "reservation_0001", expiresAt: fixedStamp(0) }), invalid);
    await assert.rejects(store.updateReservation({ reservationId: "reservation_0001", state: "reserved", leaseCode: "code", updatedAt: fixedStamp(0) }), invalid);
    await assert.rejects(store.updateReservation({ reservationId: "reservation_0001", state: "assigned", leaseCode: null, updatedAt: fixedStamp(0) }), invalid);
    await assert.rejects(store.updateJob({ tenantId: TENANT_A, jobId: "job_00000001", status: "queued", reason: "WRITE_NOT_APPROVED", updatedAt: fixedStamp(0) }), invalid);
    await assert.rejects(store.updateJob({ tenantId: TENANT_A, jobId: "job_00000001", status: "refused", reason: null, updatedAt: fixedStamp(0) }), invalid);
    await assert.rejects(store.updateJob({ tenantId: TENANT_A, jobId: "job_00000001", status: "done", reason: "WRITE_NOT_APPROVED", updatedAt: fixedStamp(0) }), invalid);
    await assert.rejects(store.insertReservation({
      reservation: reservationOf(TENANT_A, "reservation_0001", "widget_alpha_1", { claimHash: "not-a-digest" }),
      job: jobOf(TENANT_A, "job_00000001", "reservation_0001"),
    }), invalid);
  });

  it("refuses a malformed storage key and a missing database", () => {
    const { db } = freshStore();
    assert.throws(() => createD1LicensePassStore({ db, storageKey: "5b".repeat(31) }), { message: "LICENSE_PASS_STORAGE_INVALID" });
    assert.throws(() => createD1LicensePassStore({ db, storageKey: "not-hex" }), { message: "LICENSE_PASS_STORAGE_INVALID" });
    assert.throws(() => createD1LicensePassStore({}), { message: "LICENSE_PASS_STORAGE_INVALID" });
    // The key is validated and then unused: a valid one still constructs.
    assert.equal(typeof createD1LicensePassStore({ db, storageKey: STORAGE_KEY }).readConfig, "function");
    assert.equal(typeof createD1LicensePassStore({ db }).listJobs, "function");
  });

  it("reports a genuine batch failure as an error, not as a replay", async () => {
    // The batch always fails and the read-back finds no winner, so the failure
    // must surface rather than being reported as a duplicate claim.
    const failing = {
      prepare: () => ({ bind: () => ({ first: async () => null, run: async () => ({ success: true, meta: { changes: 1 } }) }) }),
      batch: async () => { throw new Error("D1_BATCH_FAILURE"); },
    };
    const store = createD1LicensePassStore({ db: failing, storageKey: STORAGE_KEY });
    await assert.rejects(
      store.insertReservation({
        reservation: reservationOf(TENANT_A, "reservation_fail_1", "widget_alpha_1"),
        job: jobOf(TENANT_A, "job_fail_0001", "reservation_fail_1"),
      }),
      { message: "D1_BATCH_FAILURE" },
    );
  });
});
