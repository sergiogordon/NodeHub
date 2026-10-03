import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readMigrations } from "../server/storage/migration-fixtures.mjs";
import { PASS_MIGRATION, assertPassMigrationInventory, assertPassMigrationDigest, passRowsDigest, assertPassApplyPrerequisites, assertZeroCounts, assertPassSchemaObjects } from "./license-pass-schema.mjs";
import { createSqliteD1 } from "../server/storage/d1-sqlite-shim.mjs";
import { runLicensePassFreezeAcceptance } from "./license-pass-freeze-acceptance.mjs";
const migrations = readMigrations();
const withTrial = migrations.some(row => row.name === "0020_trial_plans.sql") ? migrations : [...migrations, { name: "0020_trial_plans.sql", sql: "-- synthetic" }];
const baseline = migrations.filter(row => row.name !== PASS_MIGRATION && !row.name.startsWith("0019_") && !row.name.startsWith("0020_")).map(row => ({ name: row.name }));
test("an unrelated outbox or trial migration remains pending and cannot join the selected pass lane", () => {
  const inventory = assertPassMigrationInventory(baseline, withTrial);
  assert.equal(inventory.applied, false); assert.deepEqual(inventory.unrelatedPending, ["0019_messaging_outbox.sql", "0020_trial_plans.sql"]);
  assert.equal(assertPassMigrationInventory([...baseline, { name: PASS_MIGRATION }]).applied, true);
  assert.throws(() => assertPassMigrationInventory(baseline.slice(1)), /PREREQUISITE/);
  assert.throws(() => assertPassMigrationInventory([...baseline, { name: "0016_other.sql" }]), /PREREQUISITE/);
});
test("SQL changes, missing drain receipts and missing recovery bookmarks refuse apply", () => {
  const sql = readFileSync(new URL(`../docs/release-migrations/${PASS_MIGRATION}`, import.meta.url), "utf8"); assertPassMigrationDigest(sql);
  assert.throws(() => assertPassMigrationDigest(sql + "\n"), /HASH_MISMATCH/);
  const nowMs = Date.parse("2026-10-03T12:00:00Z");
  const receipt = { nowMs, freezeVerifiedAt: "2026-10-03T11:50:00Z", recoveryBookmark: "synthetic-bookmark" }; assertPassApplyPrerequisites(receipt);
  for (const bad of [{ freezeVerifiedAt: undefined }, { freezeVerifiedAt: "2026-10-03T11:51:00Z" }, { freezeVerifiedAt: "2026-10-02T11:49:00Z" }, { recoveryBookmark: "" }]) assert.throws(() => assertPassApplyPrerequisites({ ...receipt, ...bad }));
});
test("preservation digest ignores new columns/order but detects old code/terms/history changes", () => {
  const rows = [{ id: "a", code: "encrypted-fixture-a", state: "issued" }, { id: "b", code: null, state: "reserved" }], columns = ["id", "code", "state"];
  const digest = passRowsDigest(rows, columns);
  assert.equal(passRowsDigest([...rows].reverse().map(row => ({ ...row, widget_id: "added" })), columns), digest);
  assert.notEqual(passRowsDigest([{ ...rows[0], code: "changed" }, rows[1]], columns), digest);
  for (const bad of [[], [{ n: 1 }], [{ n: null }], [{ n: 0 }, { n: 0 }], [{}]]) assert.throws(() => assertZeroCounts(bad));
  assertZeroCounts([{ n: 0 }]);
});
test("staging gate checks repeated writes and fails if a single route escapes the freeze", async () => {
  for (const [includeMultipass, escapedPath] of [[false, null], [false, "/api/public/license-pass/claim"], [true, null], [true, "/api/license-pass/passes"]]) {
    const results = [];
    const calls = [];
    await runLicensePassFreezeAcceptance({ includeMultipass, record: (name, ok) => results.push({ name, ok }), call: async (path, options = {}) => {
      calls.push([path, options.method ?? "GET"]);
      if (options.method === "POST") return { status: path === escapedPath ? 200 : 503, json: { error: { code: "LICENSE_PASS_WRITES_FROZEN" } } };
      if (path.endsWith("passes")) return { status: 200, json: { data: { maintenance: { passWritesFrozen: true }, passes: [] } } };
      return path.endsWith("config") ? { status: 200, json: { maintenance: { passWritesFrozen: true } } } : { status: 200 };
    } });
    assert.equal(results.some(result => !result.ok), escapedPath !== null); assert.equal(results.length, includeMultipass ? 15 : 12);
    assert.equal(calls.filter(([path, method]) => path === "/api/license-pass/passes" && method === "POST").length, includeMultipass ? 2 : 0);
  }
});
test("real SQLite schema must match the pinned table and all four indexes", async t => {
  const db = createSqliteD1(); t.after(() => db.close()); db.exec(migrations.map(row => row.sql).join("\n")); if (!migrations.some(row => row.name === PASS_MIGRATION)) db.exec(readFileSync(new URL(`../docs/release-migrations/${PASS_MIGRATION}`, import.meta.url), "utf8"));
  const rows = (await db.prepare("SELECT name, sql FROM sqlite_master WHERE name IN ('license_pass_definitions','license_pass_definitions_widget','license_pass_definitions_token','license_pass_pool_by_pass','license_pass_reservations_budget')").all()).results;
  assertPassSchemaObjects(rows);
  assert.throws(() => assertPassSchemaObjects(rows.slice(1)), /OBJECT_MISMATCH/);
  assert.throws(() => assertPassSchemaObjects(rows.map((row, index) => index ? row : { ...row, sql: row.sql.replace("STRICT", "") })), /OBJECT_MISMATCH/);
});
