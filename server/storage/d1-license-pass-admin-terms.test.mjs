import assert from "node:assert/strict";
import test from "node:test";
import { createSqliteD1 } from "./d1-sqlite-shim.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";
import { createD1AdminTermsPreviews } from "./d1-license-pass-admin-terms.mjs";

test("durable terms previews bind identity and permit recovery only after confirmation", async t => {
  const db = createSqliteD1();
  t.after(() => db.close());
  db.exec(readMigrationSql());
  const store = createD1AdminTermsPreviews(db);
  const row = { id: "a".repeat(64), tenantId: "tenant", subjectId: "owner", walletAddress: "wallet", reservationId: "reservation-one", terms: { sharePercentage: 60, durationMonths: 3, minUptimePercentage: 40, marketplaceOn: false }, expiresAt: 100 };
  assert.equal(await store.create(row), true);
  assert.equal(await store.create(row), false);
  assert.equal(await store.read({ ...row, subjectId: "other" }), null);
  assert.equal(await store.claim({ ...row, now: 100 }), null);
  assert.equal((await store.claim({ ...row, now: 99 })).started, true);
  assert.deepEqual((await store.claim({ ...row, now: 200 })).terms, row.terms);
});
