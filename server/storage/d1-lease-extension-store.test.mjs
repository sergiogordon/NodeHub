import assert from "node:assert/strict";
import { test } from "node:test";
import { createD1LeaseExtensionStore } from "./d1-lease-extension-store.mjs";
import { createSqliteD1 } from "./d1-sqlite-shim.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";

const KEY = "7a".repeat(32);
const OWNER = { subjectId: "unetwork-subject-123", walletAddress: `0x${"a".repeat(40)}`, accessToken: "provider-secret-must-not-persist" };
const OTHER_OWNER = { ...OWNER, walletAddress: `0x${"b".repeat(40)}` };
const OTHER_SUBJECT_SAME_WALLET = { ...OWNER, subjectId: "different-unetwork-subject" };
const SELECTION = { action: "extend", licenseId: "owned-license", page: 4, durationMonths: 2 };
const BEFORE = { isLeased: true, leaseStartAt: "2026-09-01T00:00:00.000Z", leaseEndAt: "2027-09-09T00:00:00.000Z", sharePercentage: 40, minUptimePercentage: 70, settings: null };
const PROPOSED = { operation: "extend-lease", additionalDurationMonths: 2, tentativeLeaseEndAt: "2027-11-09T00:00:00.000Z" };
const NOW = Date.parse("2026-10-16T12:00:00.000Z");

function setup() {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  return { db, first: createD1LeaseExtensionStore({ db, storageKey: KEY }), second: createD1LeaseExtensionStore({ db, storageKey: KEY }) };
}

function preview(store, confirmationId, { now = NOW, expiresAt = now + 120_000, session = OWNER } = {}) {
  return store.createPreview({ confirmationId, session, selection: SELECTION, before: BEFORE, proposed: PROPOSED, expiresAt, now });
}

test("D1 lease-extension claims are atomic across adapter instances and bind owner identity", async () => {
  const { db, first, second } = setup();
  try {
    const confirmationId = "a".repeat(43);
    await preview(first, confirmationId);
    const foreign = await second.claim({ confirmationId, session: OTHER_OWNER, now: NOW + 1 });
    assert.equal(foreign.state, "missing");
    assert.equal((await second.claim({ confirmationId, session: OTHER_SUBJECT_SAME_WALLET, now: NOW + 1 })).state, "missing");

    const claims = await Promise.all([
      first.claim({ confirmationId, session: OWNER, now: NOW + 1 }),
      second.claim({ confirmationId, session: OWNER, now: NOW + 1 }),
    ]);
    assert.deepEqual(claims.map(value => value.state).sort(), ["claimed", "in-progress"]);
    const claimed = claims.find(value => value.state === "claimed");
    assert.deepEqual(claimed.selection, SELECTION);
    assert.deepEqual(claimed.before, BEFORE);
    assert.deepEqual(claimed.proposed, PROPOSED);
    assert.equal(await second.beginSubmit({ confirmationId, session: OWNER, attemptNonce: claimed.attemptNonce, now: NOW + 2 }), true);
  } finally { db.close(); }
});

test("completed outcomes replay without reopening the provider attempt", async () => {
  const { db, first, second } = setup();
  try {
    const confirmationId = "b".repeat(43);
    await preview(first, confirmationId);
    const claimed = await first.claim({ confirmationId, session: OWNER, now: NOW + 1 });
    assert.equal(claimed.state, "claimed");
    assert.equal(await first.beginSubmit({ confirmationId, session: OWNER, attemptNonce: claimed.attemptNonce, now: NOW + 1 }), true);
    const result = { state: "unconfirmed", action: "extend", licenseId: "owned-license", before: BEFORE, after: null, checkedAt: new Date(NOW + 2).toISOString() };
    await first.finish({ confirmationId, session: OWNER, status: "unconfirmed", result, now: NOW + 2 });
    assert.deepEqual(await second.claim({ confirmationId, session: OWNER, now: NOW + 3 }), { state: "replay", result });
    assert.equal(await db.prepare("SELECT status FROM lease_extension_actions").first().then(row => row.status), "unconfirmed");
  } finally { db.close(); }
});

test("expired unused reviews and pre-write rejects can be replaced at the same baseline", async () => {
  const { db, first, second } = setup();
  try {
    const expiredId = "c".repeat(43);
    await preview(first, expiredId, { now: NOW, expiresAt: NOW + 100 });
    const freshId = "d".repeat(43);
    await preview(second, freshId, { now: NOW + 101, expiresAt: NOW + 120_101 });
    assert.equal((await first.claim({ confirmationId: expiredId, session: OWNER, now: NOW + 102 })).state, "missing");
    assert.equal((await first.claim({ confirmationId: freshId, session: OWNER, now: NOW + 102 })).state, "claimed");
    await first.reject({ confirmationId: freshId, session: OWNER, now: NOW + 103 });
    const nextId = "e".repeat(43);
    await preview(second, nextId, { now: NOW + 104, expiresAt: NOW + 120_104 });
    assert.equal((await first.claim({ confirmationId: nextId, session: OWNER, now: NOW + 105 })).state, "claimed");
  } finally { db.close(); }
});

test("an expired preflight can be replaced, but a stale confirmer cannot cross the submit fence", async () => {
  const { db, first, second } = setup();
  try {
    const staleId = "h".repeat(43);
    await preview(first, staleId, { now: NOW, expiresAt: NOW + 100 });
    const stale = await first.claim({ confirmationId: staleId, session: OWNER, now: NOW + 1 });
    assert.equal(stale.state, "claimed");

    const freshId = "i".repeat(43);
    await preview(second, freshId, { now: NOW + 101, expiresAt: NOW + 120_101 });
    assert.equal(await first.beginSubmit({ confirmationId: staleId, session: OWNER, attemptNonce: stale.attemptNonce, now: NOW + 102 }), false);
    const fresh = await second.claim({ confirmationId: freshId, session: OWNER, now: NOW + 102 });
    assert.equal(fresh.state, "claimed");
    assert.equal(await second.beginSubmit({ confirmationId: freshId, session: OWNER, attemptNonce: fresh.attemptNonce, now: NOW + 103 }), true);
    assert.equal(await second.cancelBeforeRequest({ confirmationId: freshId, session: OWNER, attemptNonce: fresh.attemptNonce, now: NOW + 104 }), true);
    assert.equal((await first.claim({ confirmationId: freshId, session: OWNER, now: NOW + 105 })).state, "rejected");
  } finally { db.close(); }
});

test("parallel reviews at the same lease baseline cannot create separate provider attempts", async () => {
  const { db, first, second } = setup();
  try {
    const results = await Promise.allSettled([
      preview(first, "f".repeat(43)),
      preview(second, "g".repeat(43)),
    ]);
    assert.equal(results.filter(value => value.status === "fulfilled").length, 1);
    const rejected = results.find(value => value.status === "rejected");
    assert.equal(rejected.reason.code, "LEASE_EXTENSION_ALREADY_PENDING");
    const rows = await db.prepare("SELECT * FROM lease_extension_actions").all();
    assert.equal(rows.results.length, 1);
    assert.doesNotMatch(JSON.stringify(rows.results), /unetwork-subject-123|0x[a-f0-9]{40}|owned-license|provider-secret-must-not-persist/);
    assert.doesNotMatch(JSON.stringify(rows.results), /2027-09-09T00:00:00.000Z/);
  } finally { db.close(); }
});
