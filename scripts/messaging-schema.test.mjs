import test from "node:test";
import assert from "node:assert/strict";
import { assertMessagingMigrationInventory, assertMessagingSchema, MESSAGING_MIGRATION } from "./messaging-schema.mjs";
import { readMigrations, readMigrationSql } from "../server/storage/migration-fixtures.mjs";
import { createSqliteD1 } from "../server/storage/d1-sqlite-shim.mjs";

test("messaging schema operation accepts only 0019 and cannot apply held or unrelated pending migrations", () => {
  const baseline = readMigrations().filter(row => row.name !== MESSAGING_MIGRATION).map(row => ({ name: row.name }));
  assert.deepEqual(assertMessagingMigrationInventory(baseline), [MESSAGING_MIGRATION]);
  assert.deepEqual(assertMessagingMigrationInventory([...baseline, { name: MESSAGING_MIGRATION }]), []);
  // The regular outbox lane discovers every checked-in migration. It must
  // refuse the production state while 0016 is still pending, even though the
  // dedicated pass lane applies from a one-file temporary migrations_dir.
  assert.throws(() => assertMessagingMigrationInventory(baseline.filter(row => row.name !== "0016_license_pass_definitions.sql")), /UNREVIEWED_PENDING/);
  assert.throws(() => assertMessagingMigrationInventory(baseline.slice(1)), /UNREVIEWED_PENDING/);
  assert.throws(() => assertMessagingMigrationInventory(baseline, [...readMigrations(), { name: "0016_held_pr39.sql" }]), /UNREVIEWED_PENDING/);
  assert.throws(() => assertMessagingMigrationInventory([{}]), /INVENTORY_INVALID/);
});

test("schema readback verifies the actual SQLite table and all duplicate-protection indexes", async t => {
  const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
  const { results } = await db.prepare("SELECT name, sql FROM sqlite_master WHERE name LIKE 'messaging_outbox%' ORDER BY name").all();
  assert.equal(results.length, 4); assert.doesNotThrow(() => assertMessagingSchema(results));
  assert.throws(() => assertMessagingSchema([{ name: "messaging_outbox", sql: "CREATE TABLE messaging_outbox (payload TEXT)" }]), /COLLISION/);
});
