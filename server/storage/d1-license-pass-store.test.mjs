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
import { readMigrationSql, readMigrations } from "./migration-fixtures.mjs";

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
  const databases = [];

  function freshStore() {
    const directory = mkdtempSync(join(tmpdir(), "nodehub-license-pass-"));
    directories.push(directory);
    const db = createSqliteD1({ filePath: join(directory, "nodehub.sqlite") });
    databases.push(db);
    db.exec(MIGRATION);
    return { db, store: createD1LicensePassStore({ db, storageKey: STORAGE_KEY }) };
  }

  after(() => {
    for (const db of databases) db.close();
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
    assert.equal(byTenant.sharePercentage, 50);
    assert.equal(byTenant.durationMonths, 2);
    assert.equal(byTenant.minUptimePercentage, 30);
    assert.equal(byTenant.marketplaceOn, false);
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
      sharePercentage: 42,
      durationMonths: 6,
      minUptimePercentage: 65,
      marketplaceOn: true,
      createdAt: fixedStamp(-60_000),
      updatedAt: fixedStamp(1000),
    });
    const rotated = await store.readConfig(TENANT_A);
    assert.equal(rotated.tokenHash, hex(1));
    assert.equal(rotated.tokenIssuedAt, fixedStamp(0));
    assert.equal(rotated.name, "Alpha widget renamed");
    assert.equal(rotated.state, "open");
    assert.equal(rotated.sharePercentage, 42);
    assert.equal(rotated.durationMonths, 6);
    assert.equal(rotated.minUptimePercentage, 65);
    assert.equal(rotated.marketplaceOn, true);
    assert.equal(rotated.createdAt, fixedStamp(-60_000));
    assert.equal(rotated.updatedAt, fixedStamp(1000));
    assert.deepEqual(await store.readConfigByTokenHash(hex(1)), rotated);
    assert.equal(await store.readConfigByTokenHash(hex(2)), null);
    // One digest identifies one dispenser. A second tenant cannot claim it.
    await assert.rejects(
      store.writeConfig(configOf(TENANT_B, "widget_beta_1", { tokenHash: hex(1) })),
      (error) => error instanceof Error && /UNIQUE constraint failed: license_pass_configs\.token_hash/.test(error.message),
    );

    // One row per tenant is the primary key, so that rotation updated the row
    // rather than adding a second widget.
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM license_pass_configs").first()).count, 1);

    // Rotating the token out clears both halves of the pair.
    await store.writeConfig(configOf(TENANT_A, "widget_alpha_1", { name: "Alpha widget renamed", tokenHash: null, tokenIssuedAt: null, createdAt: fixedStamp(-60_000), updatedAt: fixedStamp(2000) }));
    const cleared = await store.readConfig(TENANT_A);
    assert.equal(cleared.tokenHash, null);
    assert.equal(cleared.tokenIssuedAt, null);
    assert.equal(await store.readConfigByTokenHash(hex(1)), null);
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

  it("lists tenant-scoped reserved, issued, and ambiguous license locks, including legacy issued history", async () => {
    const { db, store } = freshStore();
    let claimSeed = 200;
    async function addReservation(tenantId, reservationId, licenseId, state = "reserved") {
      const suffix = reservationId.slice("reservation_".length);
      const widgetId = tenantId === TENANT_A ? "widget_alpha_1" : "widget_beta_1";
      const reservation = reservationOf(tenantId, reservationId, widgetId, {
        entryId: `entry_${suffix}`,
        licenseId,
        claimHash: hex(claimSeed++),
        state,
        leaseCode: state === "assigned" ? "legacy-issued-lease-code" : null,
      });
      await store.insertReservation({
        reservation,
        job: jobOf(tenantId, `job_${suffix}`, reservationId),
      });
      return reservation;
    }

    const reserved = await addReservation(TENANT_A, "reservation_lock_reserved", licenseOf("lock-reserved"));
    const issued = await addReservation(TENANT_A, "reservation_lock_issued", licenseOf("lock-issued"), "assigned");
    const ambiguous = await addReservation(TENANT_A, "reservation_lock_ambiguous", licenseOf("lock-ambiguous"));
    assert.equal(await store.updateAllocation({
      tenantId: TENANT_A,
      reservationId: ambiguous.reservationId,
      state: "ambiguous",
      reason: "PROVIDER_OUTCOME_AMBIGUOUS",
      updatedAt: fixedStamp(1000),
    }), true);

    const safe = await addReservation(TENANT_A, "reservation_lock_safe", licenseOf("lock-safe"));
    assert.equal(await store.updateReservation({ reservationId: safe.reservationId, state: "released", leaseCode: null, updatedAt: fixedStamp(1000) }), true);
    assert.equal(await store.updateAllocation({
      tenantId: TENANT_A,
      reservationId: safe.reservationId,
      state: "failed_safe",
      reason: "TARGET_READ_UNAVAILABLE",
      updatedAt: fixedStamp(1000),
    }), true);

    const released = await addReservation(TENANT_A, "reservation_lock_released", licenseOf("lock-released"));
    assert.equal(await store.updateReservation({ reservationId: released.reservationId, state: "released", leaseCode: null, updatedAt: fixedStamp(1000) }), true);
    assert.equal(await store.updateAllocation({
      tenantId: TENANT_A,
      reservationId: released.reservationId,
      state: "released",
      reason: "RESERVATION_RELEASED",
      updatedAt: fixedStamp(1000),
    }), true);

    // Assigned reservations from before the allocation sidecar remain locks,
    // even if there is no allocation row to join yet. Their pool row carries
    // the durable assigned state and uses the existing tenant/license index.
    const legacy = await addReservation(TENANT_A, "reservation_lock_legacy", licenseOf("lock-legacy"), "assigned");
    await store.addPoolEntries([poolEntry("lock-legacy", { entryId: legacy.entryId, licenseId: legacy.licenseId })]);
    await db.prepare("UPDATE license_pass_pool SET state = 'assigned' WHERE tenant_id = ? AND entry_id = ?")
      .bind(TENANT_A, legacy.entryId)
      .run();
    await db.prepare("DELETE FROM license_pass_allocations WHERE tenant_id = ? AND reservation_id = ?")
      .bind(TENANT_A, legacy.reservationId)
      .run();

    const otherTenant = await addReservation(TENANT_B, "reservation_lock_other", licenseOf("lock-other"), "assigned");
    const candidates = [reserved.licenseId, issued.licenseId, ambiguous.licenseId, safe.licenseId, released.licenseId, legacy.licenseId, otherTenant.licenseId];

    assert.deepEqual(await store.listLockedLicenseIds(TENANT_A, { licenseIds: candidates }), [
      ambiguous.licenseId,
      issued.licenseId,
      legacy.licenseId,
      reserved.licenseId,
    ].sort());
    assert.deepEqual(await store.listLockedLicenseIds(TENANT_A, { licenseIds: [otherTenant.licenseId] }), []);
    assert.deepEqual(await store.listLockedLicenseIds(TENANT_B, { licenseIds: [otherTenant.licenseId] }), [otherTenant.licenseId]);
    assert.deepEqual(await store.listLockedLicenseIds(TENANT_A, { licenseIds: [] }), []);
  });

  it("reads more than 100,000 lock candidates in bounded D1 batches and returns a fresh result after the lock revision changes", async () => {
    const { db, store } = freshStore();
    const lock = await store.insertReservation({
      reservation: reservationOf(TENANT_A, "reservation_revision_lock", "widget_alpha_1", {
        entryId: "entry-revision-lock",
        licenseId: licenseOf("revision-lock"),
        claimHash: hex(230),
      }),
      job: jobOf(TENANT_A, "job_revision_lock", "reservation_revision_lock"),
    });
    assert.equal(lock.inserted, true);

    // This crosses the 20-statement request batch boundary while executing the
    // JSON-expanded candidates in real SQLite. D1 sees one JSON bind and two
    // tenant binds per query.
    const candidates = Array.from({ length: 100_000 }, (_, index) => licenseOf(index)).concat(licenseOf("revision-lock"));
    const batchSizes = [];
    const lockQueryBindingCounts = [];
    let candidateCount = 0;
    let maxCandidateGroup = 0;
    let maxJsonBytes = 0;
    const encoder = new TextEncoder();
    const originalBatch = db.batch.bind(db);
    db.batch = async statements => {
      batchSizes.push(statements.length);
      for (const statement of statements) {
        if (statement.__sql.includes("WITH candidates")) {
          lockQueryBindingCounts.push(statement.__params.length);
          const group = JSON.parse(statement.__params[0]);
          candidateCount += group.length;
          maxCandidateGroup = Math.max(maxCandidateGroup, group.length);
          maxJsonBytes = Math.max(maxJsonBytes, encoder.encode(statement.__params[0]).byteLength);
          assert.deepEqual(statement.__params.slice(1), [TENANT_A, TENANT_A]);
        }
      }
      return originalBatch(statements);
    };
    assert.deepEqual(await store.listLockedLicenseIds(TENANT_A, { licenseIds: candidates }), [licenseOf("revision-lock")]);
    assert.deepEqual(batchSizes, [20, 1], "D1 request batches stay bounded while the complete candidate set is queried");
    assert.equal(lockQueryBindingCounts.length, 21);
    assert.ok(lockQueryBindingCounts.every(count => count === 3), "each query binds one JSON list and two tenant IDs");
    assert.equal(candidateCount, candidates.length);
    assert.equal(maxCandidateGroup, 5_000);
    assert.ok(maxJsonBytes <= 1_950_000, "every candidate JSON value stays below D1's string limit with headroom");

    let failedBatchCount = 0;
    db.batch = async statements => {
      failedBatchCount += 1;
      if (failedBatchCount === 2) throw new Error("LOCK_LOOKUP_LATE_BATCH_FAILED");
      return originalBatch(statements);
    };
    await assert.rejects(
      store.listLockedLicenseIds(TENANT_A, { licenseIds: candidates }),
      { message: "LOCK_LOOKUP_LATE_BATCH_FAILED" },
      "a later chunk failure rejects the whole lock snapshot rather than returning partial results",
    );
    assert.equal(failedBatchCount, 2);
    db.batch = originalBatch;

    assert.equal(await store.updateReservation({
      reservationId: "reservation_revision_lock",
      state: "expired",
      leaseCode: null,
      updatedAt: fixedStamp(1000),
    }), true);
    assert.equal(await store.updateAllocation({
      tenantId: TENANT_A,
      reservationId: "reservation_revision_lock",
      state: "released",
      reason: "RESERVATION_EXPIRED",
      updatedAt: fixedStamp(1000),
    }), true);
    batchSizes.length = 0;
    candidateCount = 0;
    db.batch = async statements => {
      batchSizes.push(statements.length);
      for (const statement of statements) {
        if (statement.__sql.includes("WITH candidates")) candidateCount += JSON.parse(statement.__params[0]).length;
      }
      return originalBatch(statements);
    };
    assert.deepEqual(await store.listLockedLicenseIds(TENANT_A, { licenseIds: candidates }), [], "the next lock snapshot exposes the freed inventory slot");
    assert.deepEqual(batchSizes, [20, 1]);
    assert.equal(candidateCount, candidates.length);
  });

  it("prepares only the current D1 batch before the next candidate keys are requested", async () => {
    const { db, store } = freshStore();
    let generated = 0;
    function* candidates() {
      for (let index = 0; index < 101_001; index += 1) {
        generated += 1;
        yield licenseOf(index);
      }
    }
    const generatedAtBatch = [];
    const originalBatch = db.batch.bind(db);
    db.batch = async statements => {
      generatedAtBatch.push(generated);
      assert.ok(statements.length <= 20);
      return originalBatch(statements);
    };

    assert.deepEqual(await store.listLockedLicenseIds(TENANT_A, { licenseIds: candidates() }), []);
    assert.deepEqual(generatedAtBatch, [100_000, 101_001]);
  });

  it("keeps maximum-length Unicode candidate lists below D1's string bind limit", async () => {
    const { db, store } = freshStore();
    const candidates = Array.from({ length: 1_000 }, (_, index) => `${String(index).padStart(3, "0")}-${"界".repeat(120)}`);
    let candidateJsonBytes = 0;
    db.batch = async statements => {
      assert.equal(statements.length, 1);
      candidateJsonBytes = Math.max(...statements.map(statement => new TextEncoder().encode(statement.__params[0]).byteLength));
      return [{ results: [] }];
    };

    assert.deepEqual(await store.listLockedLicenseIds(TENANT_A, { licenseIds: candidates }), []);
    assert.ok(candidateJsonBytes <= 1_950_000, "every valid candidate JSON bind stays below the configured UTF-8 budget");
  });

  it("uses candidate-keyed indexes for a 1,000-license lookup with a populated tenant pool", async () => {
    const { db, store } = freshStore();
    const unrelated = Array.from({ length: 2_000 }, (_, index) => poolEntry(100_000 + index, {
      licenseId: licenseOf(100_000 + index),
    }));
    await store.addPoolEntries(unrelated);
    await db.prepare("ANALYZE").run();

    const candidates = Array.from({ length: 1_000 }, (_, index) => licenseOf(200_000 + index));
    const originalBatch = db.batch.bind(db);
    let queryPlan = [];
    db.batch = async statements => {
      assert.equal(statements.length, 1, "the target 1,000-candidate inventory uses one lookup statement");
      const statement = statements[0];
      queryPlan = (await db.prepare(`EXPLAIN QUERY PLAN ${statement.__sql}`).bind(...statement.__params).all())
        .results.map(row => row.detail);
      return originalBatch(statements);
    };

    assert.deepEqual(await store.listLockedLicenseIds(TENANT_A, { licenseIds: candidates }), []);
    assert.ok(queryPlan.some(detail => /SEARCH p USING INDEX license_pass_pool_license \(tenant_id=\? AND license_id=\?\)/.test(detail)), queryPlan.join("\n"));
    assert.ok(queryPlan.some(detail => /SEARCH r USING COVERING INDEX license_pass_reservations_license \(tenant_id=\? AND license_id=\?\)/.test(detail)), queryPlan.join("\n"));
    assert.ok(queryPlan.some(detail => /SEARCH a(?: EXISTS)? USING INDEX .*(?:\(tenant_id=\? AND reservation_id=\?\)|\(reservation_id=\?\))/.test(detail)), queryPlan.join("\n"));
    assert.equal(queryPlan.some(detail => /SCAN (?:license_pass_pool|license_pass_reservations|license_pass_allocations)/.test(detail)), false, queryPlan.join("\n"));
  });

  it("surfaces durable-lock query failures so inventory selection can fail closed", async () => {
    const { db, store } = freshStore();
    db.batch = async () => { throw new Error("LOCK_LOOKUP_FAILED"); };
    await assert.rejects(
      store.listLockedLicenseIds(TENANT_A, { licenseIds: [licenseOf("lock-query-failure")] }),
      { message: "LOCK_LOOKUP_FAILED" },
    );
  });

  it("keeps configured membership separate from current allocatability and preserves entry identity", async () => {
    const { store } = freshStore();
    const first = poolEntry("membership", { entryId: "entry-membership-old" });
    assert.deepEqual(await store.addPoolEntries([first]), [{ licenseId: first.licenseId, entryId: first.entryId, outcome: "inserted" }]);

    // A fresh provider read can make a configured member ineligible. It remains
    // in the pool for the owner to see, but the claim predicate must skip it.
    const leased = poolEntry("membership", { entryId: "entry-membership-new", leaseState: "leased", alias: "Provider lease" });
    assert.deepEqual(await store.addPoolEntries([leased]), [{ licenseId: first.licenseId, entryId: first.entryId, outcome: "refreshed" }]);
    const configured = (await store.listPool(TENANT_A))[0];
    assert.equal(configured.entryId, first.entryId);
    assert.equal(configured.state, "available");
    assert.equal(configured.leaseState, "leased");
    const refused = await store.reservePoolEntry({ tenantId: TENANT_A, reservationId: "reservation_membership", expiresAt: fixedStamp(15 * 60_000), updatedAt: fixedStamp(1000) });
    assert.deepEqual(refused, { reserved: false, entry: null });

    // Once the provider reports the license free again, the same configured row
    // becomes allocatable without creating a second membership or changing its
    // stable entry id.
    const free = poolEntry("membership", { entryId: "entry-membership-newer", leaseState: "not_leased", alias: "Free again" });
    assert.deepEqual(await store.addPoolEntries([free]), [{ licenseId: first.licenseId, entryId: first.entryId, outcome: "refreshed" }]);
    const claim = await store.reservePoolEntry({ tenantId: TENANT_A, reservationId: "reservation_membership", expiresAt: fixedStamp(15 * 60_000), updatedAt: fixedStamp(2000) });
    assert.equal(claim.reserved, true);
    assert.equal(claim.entry.entryId, first.entryId);
    const replay = await store.reservePoolEntry({ tenantId: TENANT_A, reservationId: "reservation_membership", expiresAt: fixedStamp(30 * 60_000), updatedAt: fixedStamp(3000) });
    assert.deepEqual(replay, claim);
    assert.equal((await store.listPool(TENANT_A)).length, 1);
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
    assert.deepEqual(await store.readAllocation(reservation.reservationId), {
      tenantId: TENANT_A,
      reservationId: reservation.reservationId,
      state: "reserved",
      reason: null,
      leaseStartAt: null,
      leaseEndAt: null,
      sharePercentage: null,
      minUptimePercentage: null,
      createdAt: reservation.createdAt,
      updatedAt: reservation.updatedAt,
      reconciledAt: null,
    });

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

  it("returns one durable winner when two isolates race the same claim key", async () => {
    const { db, store } = freshStore();
    const other = createD1LicensePassStore({ db, storageKey: STORAGE_KEY });
    await store.addPoolEntries([poolEntry("race-key")]);
    const baseReservation = reservationOf(TENANT_A, "reservation_race_a", "widget_alpha_1", { claimHash: hex(77), entryId: "entry-race-key", licenseId: licenseOf("race-key") });
    const attempts = await Promise.all([
      store.claimReservation({ reservation: baseReservation, job: jobOf(TENANT_A, "job_race_a", baseReservation.reservationId) }),
      other.claimReservation({ reservation: { ...baseReservation, reservationId: "reservation_race_b" }, job: jobOf(TENANT_A, "job_race_b", "reservation_race_b") }),
    ]);
    assert.equal(attempts.filter((result) => result.reserved).length, 1);
    const replay = attempts.find((result) => !result.reserved);
    assert.equal(replay.existing?.reservationId, baseReservation.reservationId);
    assert.equal((await store.listReservations(TENANT_A)).length, 1);
    assert.equal((await store.listAllocations(TENANT_A)).length, 1);
    assert.deepEqual(await store.countPool(TENANT_A), { available: 0, reserved: 1, assigned: 0, disabled: 0, total: 1 });
  });

  it("holds one issued allocation across competing reissue acquisitions and inventory claims", async () => {
    const { db, store } = freshStore();
    const other = createD1LicensePassStore({ db, storageKey: STORAGE_KEY });
    await store.addPoolEntries([poolEntry("reissue")]);
    const reservation = reservationOf(TENANT_A, "reservation_reissue", "widget_alpha_1", { claimHash: hex(83) });
    const claim = await store.claimReservation({ reservation, job: jobOf(TENANT_A, "job_reissue", reservation.reservationId) });
    assert.equal(claim.reserved, true);
    assert.equal(await store.assignReservation({ tenantId: TENANT_A, entryId: claim.entry.entryId, reservationId: reservation.reservationId,
      leaseCode: `synthetic-${hex(84)}`, updatedAt: fixedStamp(1000) }), true);
    const base = { tenantId: TENANT_A, entryId: claim.entry.entryId, reservationId: reservation.reservationId,
      nowAt: fixedStamp(2000), lockUntil: fixedStamp(5000) };
    const results = await Promise.all([
      store.acquireReissueHold({ ...base, reissueId: hex(85) }),
      other.acquireReissueHold({ ...base, reissueId: hex(86) }),
    ]);
    assert.equal(results.filter(result => result.acquired).length, 1);
    assert.deepEqual(results.find(result => !result.acquired), { acquired: false, reasonCode: "REISSUE_BUSY" });
    const winner = results[0].acquired ? hex(85) : hex(86);
    const held = await store.readReissueHold({ tenantId: TENANT_A, entryId: claim.entry.entryId, reissueId: winner });
    assert.equal(held.state, "reissuing");
    assert.equal(held.phase, "acquired");
    assert.equal(held.lockUntil, fixedStamp(5000));
    assert.equal(held.oldAllocationId, reservation.reservationId);
    const expectedDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`synthetic-${hex(84)}`));
    assert.equal(held.oldCodeHash, Array.from(new Uint8Array(expectedDigest), byte => byte.toString(16).padStart(2, "0")).join(""));
    assert.equal((await store.listPool(TENANT_A))[0].state, "reissuing");
    assert.equal(await store.acquireRevocationLock({ tenantId: TENANT_A, reservationId: reservation.reservationId, reasonCode: "REFUND",
      lockOwner: "a".repeat(32), nowAt: fixedStamp(2000), lockUntil: fixedStamp(5000) }), false);
    const next = reservationOf(TENANT_A, "reservation_next", "widget_alpha_1", { claimHash: hex(87) });
    assert.equal((await store.claimReservation({ reservation: next, job: jobOf(TENANT_A, "job_next", next.reservationId) })).reserved, false);
    assert.deepEqual(await other.acquireReissueHold({ ...base, reissueId: hex(86), nowAt: fixedStamp(6000), lockUntil: fixedStamp(9000) }),
      { acquired: false, reasonCode: "REISSUE_BUSY" });
  });

  for (const scenario of ["unknown", "refused", "end_unknown", "happy"]) it(`reissue phase transition: ${scenario}`, async () => {
    const confirmed = scenario !== "end_unknown";
    const { db, store } = freshStore();
    await store.addPoolEntries([poolEntry(`phase-b-${confirmed}`)]);
    const reservation = reservationOf(TENANT_A, `reservation_phase_b_${confirmed}`, "widget_alpha_1", { claimHash: hex(91) });
    const claim = await store.claimReservation({ reservation, job: jobOf(TENANT_A, `job_phase_b_${confirmed}`, reservation.reservationId) });
    assert.equal(await store.assignReservation({ tenantId: TENANT_A, entryId: claim.entry.entryId, reservationId: reservation.reservationId,
      leaseCode: `synthetic-${hex(92)}`, updatedAt: fixedStamp(1000) }), true);
    const leadId = "00000000-0000-4000-8000-000000000091";
    assert.equal(await store.bindOperatorLead({ leadId, tenantId: TENANT_A, reservationId: reservation.reservationId, createdAt: fixedStamp(1500) }), true);
    const keyHash = hex(93), lockOwner = "a".repeat(32);
    await store.reserveOperatorRevokeKey({ keyHash, targetHash: hex(94), lockOwner, createdAt: fixedStamp(2000), lockUntil: fixedStamp(120000) });
    assert.equal(await store.bindOperatorRevokeKey({ keyHash, targetHash: hex(94), lockOwner, tenantId: TENANT_A, reservationId: reservation.reservationId }), true);
    const hold = { tenantId: TENANT_A, entryId: claim.entry.entryId, reservationId: reservation.reservationId, reissueId: keyHash };
    assert.equal((await store.acquireReissueHold({ ...hold, nowAt: fixedStamp(2000), lockUntil: fixedStamp(120000) })).acquired, true);
    assert.equal(await store.confirmReissueEnd({ ...hold, lockOwner, updatedAt: fixedStamp(3000) }), false);
    assert.equal(await store.dispatchReissueEnd({ ...hold, lockOwner: "b".repeat(32), updatedAt: fixedStamp(3000) }), false);
    assert.equal(await store.dispatchReissueEnd({ ...hold, lockOwner, updatedAt: fixedStamp(3000) }), true);
    assert.equal(await store.dispatchReissueEnd({ ...hold, lockOwner, updatedAt: fixedStamp(3001) }), false);
    assert.equal(await store.ownsReissueMutationLock({ ...hold, lockOwner, phase: "end_dispatched", nowAt: fixedStamp(3001) }), true);
    assert.equal(await store.ownsReissueMutationLock({ ...hold, lockOwner: "b".repeat(32), phase: "end_dispatched", nowAt: fixedStamp(3001) }), false);
    assert.equal(await store.ownsReissueMutationLock({ ...hold, lockOwner, phase: "end_dispatched", nowAt: fixedStamp(120000) }), false);
    assert.equal(await store.ownsReissueMutationLock({ ...hold, lockOwner, phase: "create_dispatched", nowAt: fixedStamp(3001) }), false);
    if (confirmed) {
      assert.equal(await store.confirmReissueEnd({ ...hold, lockOwner, updatedAt: fixedStamp(34000) }), true);
      assert.equal(await store.confirmReissueEnd({ ...hold, lockOwner, updatedAt: fixedStamp(34001) }), false);
      assert.equal((await store.readReservationById(reservation.reservationId)).state, "released");
      assert.equal((await store.readAllocation(reservation.reservationId)).reason, "REVOKED_REISSUE");
      assert.equal((await store.readReissueHold(hold)).phase, "end_confirmed");
      assert.equal((await store.listPool(TENANT_A))[0].state, "reissuing");
      assert.equal(await store.dispatchReissueCreate({ ...hold, lockOwner: "b".repeat(32), updatedAt: fixedStamp(35000) }), false);
      assert.equal(await store.dispatchReissueCreate({ ...hold, lockOwner, updatedAt: fixedStamp(35000) }), true);
      assert.equal(await store.dispatchReissueCreate({ ...hold, lockOwner, updatedAt: fixedStamp(35001) }), false);
      assert.equal(await store.ownsReissueMutationLock({ ...hold, lockOwner, phase: "end_dispatched", nowAt: fixedStamp(35001) }), false);
      assert.equal(await store.ownsReissueMutationLock({ ...hold, lockOwner, phase: "create_dispatched", nowAt: fixedStamp(35001) }), true);
      if (scenario === "happy") {
        assert.equal(await store.recordReissueCreateFacts({ ...hold, lockOwner, createOutcome: "ok", updatedAt: fixedStamp(35500) }), true);
        const settlement = { ...hold, newReservationId: "reservation_reissued", lockOwner, updatedAt: fixedStamp(36000),
          leaseStartAt: fixedStamp(35000), leaseEndAt: fixedStamp(100000), sharePercentage: 45, minUptimePercentage: 30, attributionConfirmed: true };
        assert.equal(await store.settleReissueCreate({ ...settlement, attributionConfirmed: false, leaseCode: `synthetic-${hex(96)}` }), false);
        assert.equal(await store.settleReissueCreate({ ...settlement, leaseCode: `synthetic-${hex(92)}` }), false);
        assert.equal(await store.settleReissueCreate({ ...settlement, lockOwner: "b".repeat(32), leaseCode: `synthetic-${hex(96)}` }), false);
        db.exec("CREATE TRIGGER reject_reissue_allocation BEFORE INSERT ON license_pass_allocations BEGIN SELECT RAISE(ABORT, 'TEST_ABORT'); END");
        await assert.rejects(store.settleReissueCreate({ ...settlement, leaseCode: `synthetic-${hex(96)}` }));
        db.exec("DROP TRIGGER reject_reissue_allocation");
        assert.equal((await store.readReservationByClaim({ tenantId: TENANT_A, widgetId: reservation.widgetId, claimHash: reservation.claimHash })).reservationId, reservation.reservationId);
        assert.equal((await store.readReissueHold(hold)).state, "reissuing");
        assert.equal(await store.settleReissueCreate({ ...settlement, leaseCode: `synthetic-${hex(96)}` }), true);
        const row = await db.prepare("SELECT state, lease_state FROM license_pass_pool WHERE tenant_id = ? AND entry_id = ?").bind(TENANT_A, claim.entry.entryId).first();
        assert.equal(row.state, "assigned");
        assert.equal(row.lease_state, "awaiting_claim");
        const allocation = await db.prepare("SELECT state, reissued_from FROM license_pass_allocations WHERE tenant_id = ? AND reservation_id = ?").bind(TENANT_A, settlement.newReservationId).first();
        assert.equal(allocation.state, "issued");
        assert.equal(allocation.reissued_from, reservation.reservationId);
        const lead = await db.prepare("SELECT reservation_id FROM license_pass_operator_leads WHERE lead_id = ?").bind(leadId).first();
        assert.equal(lead.reservation_id, settlement.newReservationId);
        assert.equal((await store.readReservationByClaim({ tenantId: TENANT_A, widgetId: reservation.widgetId, claimHash: reservation.claimHash })).reservationId, settlement.newReservationId);
        assert.equal(await store.settleReissueCreate({ ...settlement, leaseCode: `synthetic-${hex(96)}` }), false);
        return;
      }
      if (scenario === "unknown") {
        assert.equal(await store.recordReissueCreateFacts({ ...hold, lockOwner, createOutcome: scenario, updatedAt: fixedStamp(35500),
          createLeaseIdHash: hex(95), createStartAt: fixedStamp(35000), createEndAt: fixedStamp(100000) }), true);
        assert.equal(await store.recordReissueCreateFacts({ ...hold, lockOwner, createOutcome: "ok", updatedAt: fixedStamp(35501) }), false);
        assert.equal((await store.readReissueHold(hold)).createOutcome, scenario);
      }
      assert.equal(await store.quarantineReissueCreate({ ...hold, lockOwner, outcome: scenario, updatedAt: fixedStamp(36000),
        createLeaseIdHash: hex(95), createStartAt: fixedStamp(35000), createEndAt: fixedStamp(100000) }), true);
      const row = await db.prepare("SELECT state, reissue_phase, quarantine_reason, create_dispatched_at, create_lease_id_hash FROM license_pass_pool WHERE tenant_id = ? AND entry_id = ?").bind(TENANT_A, claim.entry.entryId).first();
      assert.equal(row.state, "quarantined_uncertain_create");
      assert.equal(row.reissue_phase, "create_dispatched");
      assert.equal(row.quarantine_reason, scenario === "unknown" ? "UNCERTAIN_CREATE" : "REISSUE_CREATE_REFUSED");
      assert.equal(row.create_dispatched_at, fixedStamp(35000));
      assert.equal(row.create_lease_id_hash, hex(95));
      assert.equal((await store.readReissueHold(hold)).createOutcome, scenario);
      assert.equal(await store.resumeUncertainReissueCreate({ ...hold, lockOwner: "b".repeat(32), updatedAt: fixedStamp(37000) }), false);
      if (scenario === "unknown") {
        assert.equal(await store.resumeUncertainReissueCreate({ ...hold, lockOwner, updatedAt: fixedStamp(37000) }), true);
        assert.equal(await store.dispatchReissueCreate({ ...hold, lockOwner, updatedAt: fixedStamp(37001) }), false);
        assert.equal(await store.settleReissueCreate({ ...hold, lockOwner, newReservationId: "reservation_adopted", updatedAt: fixedStamp(38000),
          leaseCode: `synthetic-${hex(96)}`, leaseStartAt: fixedStamp(35000), leaseEndAt: fixedStamp(100000),
          sharePercentage: 45, minUptimePercentage: 30, attributionConfirmed: true }), true);
      } else assert.equal(await store.resumeUncertainReissueCreate({ ...hold, lockOwner, updatedAt: fixedStamp(37000) }), false);
    } else {
      assert.equal(await store.quarantineReissueEnd({ ...hold, lockOwner, updatedAt: fixedStamp(4000) }), true);
      assert.equal((await store.readReservationById(reservation.reservationId)).state, "assigned");
      const pool = await db.prepare("SELECT state, quarantine_reason FROM license_pass_pool WHERE tenant_id = ? AND entry_id = ?").bind(TENANT_A, claim.entry.entryId).first();
      assert.equal(pool.state, "quarantined_uncertain_create");
      assert.equal(pool.quarantine_reason, "UNCERTAIN_REVOKE");
      assert.equal(await store.acquireRevocationLock({ tenantId: TENANT_A, reservationId: reservation.reservationId, reasonCode: "REFUND",
        lockOwner: "c".repeat(32), nowAt: fixedStamp(4000), lockUntil: fixedStamp(9000) }), false);
      assert.equal(await store.confirmReissueEnd({ ...hold, lockOwner, updatedAt: fixedStamp(5000) }), false);
      assert.equal(await store.resumeUncertainReissueEnd({ ...hold, lockOwner: "b".repeat(32), updatedAt: fixedStamp(5000) }), false);
      assert.equal(await store.resumeUncertainReissueEnd({ ...hold, lockOwner, updatedAt: fixedStamp(5000) }), true);
      assert.equal(await store.dispatchReissueEnd({ ...hold, lockOwner, updatedAt: fixedStamp(5001) }), false);
      assert.equal(await store.confirmReissueEnd({ ...hold, lockOwner, updatedAt: fixedStamp(35000) }), true);
    }
  });

  it("persists and replays a terminal reissue result and audit", async () => {
    const { store } = freshStore();
    const keyHash = hex(98), targetHash = hex(99), lockOwner = "a".repeat(32);
    assert.equal((await store.reserveOperatorRevokeKey({ keyHash, targetHash, lockOwner, createdAt: fixedStamp(0), lockUntil: fixedStamp(5000) })).acquired, true);
    const result = { status: "reissued", delivery: "pending_owner_approval" };
    assert.equal(await store.finishOperatorRevokeKey({ keyHash, targetHash, lockOwner, result }), true);
    const replay = await store.reserveOperatorRevokeKey({ keyHash, targetHash, lockOwner: "b".repeat(32), createdAt: fixedStamp(6000), lockUntil: fixedStamp(10000) });
    assert.equal(replay.acquired, false);
    assert.deepEqual(JSON.parse(replay.resultJson), result);
    assert.equal(await store.beginOperatorRevokeAudit({ auditId: "audit-reissue", targetType: "unknown", target: null, reason: null, dryRun: false, keyHash, startedAt: fixedStamp(0) }), true);
    assert.equal(await store.finishOperatorRevokeAudit({ auditId: "audit-reissue", status: "reissued", reasonCode: null, finishedAt: fixedStamp(1000) }), true);
  });

  it("does not acquire a reissue hold over a pending revoke", async () => {
    const { store } = freshStore();
    await store.addPoolEntries([poolEntry("revoke-fence")]);
    const reservation = reservationOf(TENANT_A, "reservation_revoke_fence", "widget_alpha_1", { claimHash: hex(88) });
    const claim = await store.claimReservation({ reservation, job: jobOf(TENANT_A, "job_revoke_fence", reservation.reservationId) });
    assert.equal(await store.assignReservation({ tenantId: TENANT_A, entryId: claim.entry.entryId, reservationId: reservation.reservationId,
      leaseCode: `synthetic-${hex(89)}`, updatedAt: fixedStamp(1000) }), true);
    assert.equal(await store.acquireRevocationLock({ tenantId: TENANT_A, reservationId: reservation.reservationId, reasonCode: "REFUND",
      lockOwner: "a".repeat(32), nowAt: fixedStamp(2000), lockUntil: fixedStamp(5000) }), true);
    assert.deepEqual(await store.acquireReissueHold({ tenantId: TENANT_A, entryId: claim.entry.entryId, reservationId: reservation.reservationId,
      reissueId: hex(90), nowAt: fixedStamp(6000), lockUntil: fixedStamp(9000) }), { acquired: false, reasonCode: "REISSUE_BUSY" });
  });

  it("renews and assigns a reservation only while both durable rows are held", async () => {
    const { db, store } = freshStore();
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
    assert.equal(await store.assignReservation({
      tenantId: TENANT_A,
      entryId: claim.entry.entryId,
      reservationId: reservation.reservationId,
      leaseCode: "lease-settle",
      leaseStartAt: fixedStamp(3000),
      leaseEndAt: fixedStamp(30 * 24 * 60 * 60 * 1000),
      sharePercentage: 45,
      minUptimePercentage: 70,
      updatedAt: fixedStamp(2000),
    }), true);
    assert.equal((await store.readReservationById(reservation.reservationId)).state, "assigned");
    assert.equal((await store.listPool(TENANT_A))[0].state, "assigned");
    assert.deepEqual(await store.readAllocation(reservation.reservationId), {
      tenantId: TENANT_A,
      reservationId: reservation.reservationId,
      state: "issued",
      reason: "READBACK_CONFIRMED",
      leaseStartAt: fixedStamp(3000),
      leaseEndAt: fixedStamp(30 * 24 * 60 * 60 * 1000),
      sharePercentage: 45,
      minUptimePercentage: 70,
      createdAt: reservation.createdAt,
      updatedAt: fixedStamp(2000),
      reconciledAt: null,
    });
    const raw = await db.prepare("SELECT lease_code FROM license_pass_reservations WHERE reservation_id = ?").bind(reservation.reservationId).first();
    assert.match(raw.lease_code, /^v1\./);
    assert.equal(raw.lease_code.includes("lease-settle"), false);
    // Replaying assignment cannot replace the already-issued envelope or regress
    // the durable operation.
    assert.equal(await store.assignReservation({ tenantId: TENANT_A, entryId: claim.entry.entryId, reservationId: reservation.reservationId, leaseCode: "different-code", updatedAt: fixedStamp(3000) }), true);
    assert.equal((await store.readReservationById(reservation.reservationId)).leaseCode, "lease-settle");
    assert.equal(await store.renewReservation({ reservationId: reservation.reservationId, expectedExpiresAt: reservation.expiresAt, expiresAt: fixedStamp(30 * 60_000), updatedAt: fixedStamp(3000) }), false);
  });

  it("reconciles a released ambiguous reservation atomically with its retired pool row", async () => {
    const { db, store } = freshStore();
    await store.addPoolEntries([poolEntry("reconcile")]);
    const reservation = reservationOf(TENANT_A, "reservation_reconcile", "widget_alpha_1", { entryId: "entry-reconcile", licenseId: licenseOf("reconcile") });
    const claim = await store.claimReservation({ reservation, job: jobOf(TENANT_A, "job_reconcile", reservation.reservationId) });
    assert.equal(await store.retirePoolEntry({ tenantId: TENANT_A, entryId: claim.entry.entryId, reservationId: reservation.reservationId, updatedAt: fixedStamp(1000) }), true);
    assert.equal(await store.updateReservation({ reservationId: reservation.reservationId, state: "released", leaseCode: null, updatedAt: fixedStamp(1000) }), true);
    assert.equal(await store.updateAllocation({ tenantId: TENANT_A, reservationId: reservation.reservationId, state: "ambiguous", reason: "PROVIDER_OUTCOME_AMBIGUOUS", updatedAt: fixedStamp(1000) }), true);
    assert.equal(await store.reconcileReservation({ tenantId: TENANT_A, entryId: claim.entry.entryId, reservationId: reservation.reservationId, leaseCode: "reconciled-code", updatedAt: fixedStamp(2000), leaseStartAt: fixedStamp(2000), leaseEndAt: fixedStamp(30 * 24 * 60 * 60 * 1000), sharePercentage: 50, minUptimePercentage: 30 }), true);
    assert.equal((await store.readReservationById(reservation.reservationId)).state, "assigned");
    assert.equal((await store.readReservationById(reservation.reservationId)).leaseCode, "reconciled-code");
    assert.equal((await store.listPool(TENANT_A)).find(row => row.entryId === claim.entry.entryId).state, "assigned");
    assert.equal((await store.readAllocation(reservation.reservationId)).state, "issued");
    const raw = await db.prepare("SELECT lease_code FROM license_pass_reservations WHERE reservation_id = ?").bind(reservation.reservationId).first();
    assert.doesNotMatch(raw.lease_code, /reconciled-code/);
    assert.equal(await store.confirmLeaseAbsent({
      tenantId: TENANT_A,
      entryId: claim.entry.entryId,
      reservationId: reservation.reservationId,
      reason: "RECONCILE_NO_LEASE",
      updatedAt: fixedStamp(3000),
      claimHash: "ab".repeat(32),
    }), false, "a confirmed lease is not released by a later absence");
    assert.equal((await store.readReservationById(reservation.reservationId)).state, "assigned");
  });

  it("returns a confirmed-absent license to the pool and frees its claim hash", async () => {
    const { db, store } = freshStore();
    await store.addPoolEntries([poolEntry("absent")]);
    const reservation = reservationOf(TENANT_A, "reservation_absent", "widget_alpha_1", { entryId: "entry-absent", licenseId: licenseOf("absent") });
    const claim = await store.claimReservation({ reservation, job: jobOf(TENANT_A, "job_absent", reservation.reservationId) });
    assert.equal(claim.reserved, true);
    const originalHash = (await store.readReservationById(reservation.reservationId)).claimHash;
    const tombstone = "ab".repeat(32);
    assert.notEqual(tombstone, originalHash);
    assert.equal(await store.retirePoolEntry({ tenantId: TENANT_A, entryId: claim.entry.entryId, reservationId: reservation.reservationId, updatedAt: fixedStamp(1000) }), true);
    assert.equal(await store.updateReservation({ reservationId: reservation.reservationId, state: "released", leaseCode: null, updatedAt: fixedStamp(1000) }), true);
    assert.equal(await store.updateAllocation({ tenantId: TENANT_A, reservationId: reservation.reservationId, state: "ambiguous", reason: "PROVIDER_OUTCOME_AMBIGUOUS", updatedAt: fixedStamp(1000) }), true);
    assert.equal(await store.confirmLeaseAbsent({
      tenantId: TENANT_A,
      entryId: claim.entry.entryId,
      reservationId: reservation.reservationId,
      reason: "RECONCILE_NO_LEASE",
      updatedAt: fixedStamp(2000),
      claimHash: tombstone,
    }), true);
    const settled = await store.readReservationById(reservation.reservationId);
    assert.equal(settled.state, "released");
    assert.equal(settled.leaseCode, null);
    assert.equal(settled.claimHash, tombstone);
    assert.equal(await store.readReservationByClaim({ tenantId: TENANT_A, widgetId: reservation.widgetId, claimHash: originalHash }), null);
    assert.equal((await store.listPool(TENANT_A)).find((row) => row.entryId === claim.entry.entryId).state, "available");
    const allocation = await store.readAllocation(reservation.reservationId);
    assert.equal(allocation.state, "released");
    assert.equal(allocation.reason, "RECONCILE_NO_LEASE");
    assert.equal((await store.listJobs(TENANT_A, { limit: 10 }))[0].status, "refused");
    assert.equal(await store.confirmLeaseAbsent({
      tenantId: TENANT_A,
      entryId: claim.entry.entryId,
      reservationId: reservation.reservationId,
      reason: "RECONCILE_NO_LEASE",
      updatedAt: fixedStamp(3000),
      claimHash: tombstone,
    }), true);
    assert.equal(await store.reconcileReservation({
      tenantId: TENANT_A,
      entryId: claim.entry.entryId,
      reservationId: reservation.reservationId,
      leaseCode: "should-not-land",
      updatedAt: fixedStamp(4000),
    }), false);
    const raw = await db.prepare("SELECT lease_code, claim_hash FROM license_pass_reservations WHERE reservation_id = ?").bind(reservation.reservationId).first();
    assert.equal(raw.lease_code, null);
    assert.equal(raw.claim_hash, tombstone);
  });

  it("releases an in-flight reservation when absence is confirmed before retirement", async () => {
    const { store } = freshStore();
    await store.addPoolEntries([poolEntry("inflight-absent")]);
    const reservation = reservationOf(TENANT_A, "reservation_inflight_absent", "widget_alpha_1", { entryId: "entry-inflight-absent", licenseId: licenseOf("inflight-absent") });
    const claim = await store.claimReservation({ reservation, job: jobOf(TENANT_A, "job_inflight_absent", reservation.reservationId) });
    assert.equal(claim.reserved, true);
    const originalHash = (await store.readReservationById(reservation.reservationId)).claimHash;
    const tombstone = "cd".repeat(32);
    assert.equal(await store.confirmLeaseAbsent({
      tenantId: TENANT_A,
      entryId: claim.entry.entryId,
      reservationId: reservation.reservationId,
      reason: "PROVIDER_LEASE_ABSENT",
      updatedAt: fixedStamp(1000),
      claimHash: tombstone,
    }), true);
    assert.equal((await store.readReservationById(reservation.reservationId)).state, "released");
    assert.equal((await store.readReservationById(reservation.reservationId)).claimHash, tombstone);
    assert.equal(await store.readReservationByClaim({ tenantId: TENANT_A, widgetId: reservation.widgetId, claimHash: originalHash }), null);
    assert.equal((await store.listPool(TENANT_A)).find((row) => row.entryId === claim.entry.entryId).state, "available");
    assert.equal((await store.readAllocation(reservation.reservationId)).reason, "PROVIDER_LEASE_ABSENT");
    assert.equal((await store.listJobs(TENANT_A, { limit: 10 }))[0].status, "refused");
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
    assert.equal((await store.readReservationByClaim({ tenantId: TENANT_A, widgetId: "widget_alpha_1", claimHash })).reservationId, "reservation_0001");
    assert.equal((await store.readReservationByIdForTenant({ tenantId: TENANT_A, reservationId: "reservation_0001" })).widgetId, "widget_alpha_1");
    assert.equal(await store.readReservationByIdForTenant({ tenantId: TENANT_B, reservationId: "reservation_0001" }), null);
    assert.deepEqual(await store.readReservationIdentityById("reservation_0001"), { tenantId: TENANT_A, widgetId: "widget_alpha_1" });
    assert.equal((await store.readReservationByProof({ tenantId: TENANT_A, widgetId: "widget_alpha_1", reservationId: "reservation_0001", claimHash })).reservationId, "reservation_0001");
    assert.equal(await store.readReservationByProof({ tenantId: TENANT_B, widgetId: "widget_alpha_1", reservationId: "reservation_0001", claimHash }), null);
    assert.equal((await store.readAllocationForTenant({ tenantId: TENANT_A, reservationId: "reservation_0001" })).state, "reserved");
    assert.equal(await store.readAllocationForTenant({ tenantId: TENANT_B, reservationId: "reservation_0001" }), null);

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
    assert.equal((await store.listAllocations(TENANT_A)).length, 1);
    // A global id lookup is by id alone, and the anonymous pass read uses it.
    assert.equal((await store.readReservationById("reservation_0001")).widgetId, "widget_alpha_1");
    assert.equal(await store.readReservationById("reservation_missing"), null);
    assert.equal(await store.readReservationByClaim({ tenantId: TENANT_A, widgetId: "widget_alpha_1", claimHash: hex(8) }), null);
  });

  it("keeps two tenants apart on every scoped read and write", async () => {
    const { store } = freshStore();
    await store.writeConfig(configOf(TENANT_A, "widget_alpha_1"));
    await store.writeConfig(configOf(TENANT_B, "widget_beta_1", { tokenHash: hex(12) }));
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
    assert.equal((await store.readAllocation("reservation_beta_1")).state, "issued");
    assert.equal((await store.listPool(TENANT_B))[0].state, "assigned");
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
    assert.equal((await store.readAllocation("reservation_past")).state, "released");
    assert.equal((await store.readAllocation("reservation_past")).reason, "RESERVATION_EXPIRED");
    assert.equal((await store.readAllocation("reservation_future")).state, "reserved");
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

  it("keeps allocation terminal states monotonic and tenant-scoped", async () => {
    const { store } = freshStore();
    await store.addPoolEntries([poolEntry("lifecycle")]);
    const reservation = reservationOf(TENANT_A, "reservation_lifecycle", "widget_alpha_1", { entryId: "entry-lifecycle", licenseId: licenseOf("lifecycle") });
    const job = jobOf(TENANT_A, "job_lifecycle", reservation.reservationId);
    assert.equal((await store.claimReservation({ reservation, job })).reserved, true);

    assert.equal(await store.updateAllocation({ tenantId: TENANT_A, reservationId: reservation.reservationId, state: "failed_safe", reason: "TARGET_READ_UNAVAILABLE", updatedAt: fixedStamp(1000) }), true);
    assert.equal((await store.readAllocation(reservation.reservationId)).state, "failed_safe");
    // A failed-safe outcome is terminal and cannot be relabeled ambiguous or
    // issued by a stale provider callback.
    assert.equal(await store.updateAllocation({ tenantId: TENANT_A, reservationId: reservation.reservationId, state: "ambiguous", reason: "PROVIDER_OUTCOME_AMBIGUOUS", updatedAt: fixedStamp(2000) }), false);
    assert.equal(await store.updateAllocation({ tenantId: TENANT_A, reservationId: reservation.reservationId, state: "issued", reason: "READBACK_CONFIRMED", updatedAt: fixedStamp(3000) }), false);
    assert.equal(await store.updateAllocation({ tenantId: TENANT_B, reservationId: reservation.reservationId, state: "failed_safe", reason: "TARGET_READ_UNAVAILABLE", updatedAt: fixedStamp(4000) }), false);
    // Replaying the same terminal state is idempotent and may refresh its
    // bounded reconciliation timestamp without changing the state.
    assert.equal(await store.updateAllocation({ tenantId: TENANT_A, reservationId: reservation.reservationId, state: "failed_safe", reason: "TARGET_READ_UNAVAILABLE", updatedAt: fixedStamp(5000), reconciledAt: fixedStamp(5000) }), true);
    assert.equal((await store.readAllocation(reservation.reservationId)).reconciledAt, fixedStamp(5000));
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

  it("enforces configured term and allocation invariants in SQLite", async () => {
    const { db, store } = freshStore();
    const configColumns = "(tenant_id, widget_id, name, terms, state, token_hash, token_issued_at, share_percentage, duration_months, min_uptime_percentage, marketplace_on, created_at, updated_at)";
    const configValues = [TENANT_A, "widget_terms_1", "Terms", "Terms", "open", null, null, 101, 2, 30, 0, fixedStamp(0), fixedStamp(0)];
    await assert.rejects(db.prepare(`INSERT INTO license_pass_configs ${configColumns} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(...configValues).run());

    const reservation = reservationOf(TENANT_A, "reservation_constraints", "widget_alpha_1");
    await store.insertReservation({ reservation, job: jobOf(TENANT_A, "job_constraints", reservation.reservationId) });
    const allocationColumns = "(tenant_id, reservation_id, state, reason, lease_start_at, lease_end_at, share_percentage, min_uptime_percentage, created_at, updated_at, reconciled_at)";
    const base = [TENANT_A, reservation.reservationId, "reserved", "BAD_REASON", null, null, null, null, fixedStamp(0), fixedStamp(0), null];
    await assert.rejects(db.prepare(`INSERT INTO license_pass_allocations ${allocationColumns} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(...base).run());
    // The valid row created with the reservation still protects the state
    // machine from a direct insert that attempts to replace it.
    assert.equal((await store.readAllocation(reservation.reservationId)).state, "reserved");
  });

  it("rejects malformed arguments with LICENSE_PASS_STORAGE_INVALID", async () => {
    const { store } = freshStore();
    const invalid = { message: "LICENSE_PASS_STORAGE_INVALID" };
    await assert.rejects(store.readConfig(""), invalid);
    await assert.rejects(store.readConfigByWidget("short"), invalid);
    await assert.rejects(store.readConfigByTokenHash("short"), invalid);
    await assert.rejects(store.listPool(TENANT_A, { limit: 0 }), invalid);
    await assert.rejects(store.listReservations(TENANT_A, { limit: 10_001 }), invalid);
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
    await assert.rejects(store.updateAllocation({ tenantId: TENANT_A, reservationId: "reservation_0001", state: "failed_safe", reason: null, updatedAt: fixedStamp(0) }), invalid);
    await assert.rejects(store.updateAllocation({ tenantId: TENANT_A, reservationId: "reservation_0001", state: "reserved", reason: "SHOULD_BE_NULL", updatedAt: fixedStamp(0) }), invalid);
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


it("explicit frozen reads preserve populated legacy rows and switch after 0016 without hiding failures", { skip: sqliteUnavailable }, async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrations().filter(row => !row.name.startsWith("0016_") && !row.name.startsWith("0025_") && !row.name.startsWith("0040_") && !row.name.startsWith("0049_") && !row.name.startsWith("0051_") && !row.name.startsWith("0052_") && !row.name.startsWith("0053_") && !row.name.startsWith("0056_") && !row.name.startsWith("0059_license_pass_reconcile_scheduler") && !row.name.startsWith("0060_") && !row.name.startsWith("0065_")).map(row => row.sql).join("\n"));
    const store = createD1LicensePassStore({ db, storageKey: STORAGE_KEY, allowLegacyFrozenReads: true });
    const strict = createD1LicensePassStore({ db, storageKey: STORAGE_KEY });
    const config = configOf(TENANT_A, "widget_legacy_freeze");
    await store.writeConfig(config);
    await store.addPoolEntries([poolEntry("0000")]);
    await store.insertReservation({ reservation: reservationOf(TENANT_A, "reservation_legacy_freeze", config.widgetId), job: jobOf(TENANT_A, "job_legacy_freeze", "reservation_legacy_freeze") });
    assert.equal((await store.readConfig(TENANT_A)).widgetId, config.widgetId);
    assert.equal((await store.readConfigByWidget(config.widgetId)).tenantId, TENANT_A);
    assert.deepEqual(await store.listDefinitions(TENANT_A), []);
    assert.equal((await store.listPool(TENANT_A, { limit: 20, widgetId: config.widgetId })).length, 1);
    assert.equal((await store.countPool(TENANT_A, { widgetId: config.widgetId })).total, 1);
    assert.equal((await store.listReservations(TENANT_A, { limit: 20 }))[0].reservationId, "reservation_legacy_freeze");
    assert.equal((await store.readReservationById("reservation_legacy_freeze")).leaseCode, null);
    await assert.rejects(strict.readConfig(TENANT_A), /no such table/);
    db.exec(readMigrations().find(row => row.name.startsWith("0016_")).sql);
    assert.equal((await store.listDefinitions(TENANT_A)).length, 1);
    assert.equal((await store.listReservations(TENANT_A, { limit: 20 }))[0].termsSnapshot.sharePercentage, 50);
    db.exec("DROP TABLE license_pass_definitions");
    await assert.rejects(store.readConfig(TENANT_A), /LICENSE_PASS_STORAGE_INVALID/);
  } finally { db.close(); }
  const failed = createD1LicensePassStore({ allowLegacyFrozenReads: true, db: { prepare() { throw new Error("unavailable database"); }, batch() {} } });
  await assert.rejects(failed.listDefinitions(TENANT_A), /unavailable database/);
});
