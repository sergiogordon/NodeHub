import assert from "node:assert/strict";
import test from "node:test";
import { createD1GrokHmacReplayStore, createMemoryGrokHmacReplayStore } from "./grok-hmac-replay-store.mjs";
import { createSqliteD1 } from "./d1-sqlite-shim.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";

const HASH = "a".repeat(64);

test("D1 replay claims are shared and atomic across store instances", async t => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());
  const first = createD1GrokHmacReplayStore({ db });
  const second = createD1GrokHmacReplayStore({ db });
  const claim = { signatureHash: HASH, expiresAt: 1_300_000, now: 1_000_000 };
  const results = await Promise.all([first.claim(claim), second.claim(claim)]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM automation_hmac_replays").first()).count, 1);
});

test("expired D1 claims are pruned and malformed or excessive windows are rejected", async t => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());
  const store = createD1GrokHmacReplayStore({ db });
  assert.equal(await store.claim({ signatureHash: HASH, expiresAt: 1_500_000, now: 1_000_000 }), true);
  assert.equal(await store.claim({ signatureHash: HASH, expiresAt: 1_800_000, now: 1_500_000 }), true);
  await assert.rejects(store.claim({ signatureHash: "bad", expiresAt: 2_000_000, now: 1_500_000 }), /INVALID/);
  await assert.rejects(store.claim({ signatureHash: "b".repeat(64), expiresAt: 2_100_001, now: 1_500_000 }), /INVALID/);
});

test("memory replay claims are bounded and expire with the signed request window", async () => {
  const store = createMemoryGrokHmacReplayStore({ maxEntries: 1 });
  assert.equal(await store.claim({ signatureHash: HASH, expiresAt: 1_300_000, now: 1_000_000 }), true);
  assert.equal(await store.claim({ signatureHash: HASH, expiresAt: 1_300_000, now: 1_000_000 }), false);
  await assert.rejects(store.claim({ signatureHash: "b".repeat(64), expiresAt: 1_500_000, now: 1_000_000 }), /CAPACITY/);
  assert.equal(await store.claim({ signatureHash: "b".repeat(64), expiresAt: 1_800_000, now: 1_300_000 }), true);
});
