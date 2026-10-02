import test from "node:test";
import assert from "node:assert/strict";
import { assertLunaMigrationInventory, LUNA_MIGRATIONS } from "./luna-schema.mjs";
import { readMigrations } from "../server/storage/migration-fixtures.mjs";

test("Luna migration gate permits only reviewed 0017/0018 additions and preserves the PR39 0016 ledger", () => {
  const baseline = readMigrations().filter(row => !LUNA_MIGRATIONS.includes(row.name));
  const applied = baseline.map(row => ({ name: row.name }));
  assert.deepEqual(assertLunaMigrationInventory(applied), LUNA_MIGRATIONS);
  assert.deepEqual(assertLunaMigrationInventory([...applied, { name: "0016_provider_account_lookup.sql" }, { name: LUNA_MIGRATIONS[0] }]), [LUNA_MIGRATIONS[1]]);
  assert.throws(() => assertLunaMigrationInventory(applied.slice(1)), /LUNA_UNREVIEWED_PENDING_MIGRATION/);
  assert.throws(() => assertLunaMigrationInventory(applied, [...readMigrations(), { name: "0019_unreviewed.sql" }]), /LUNA_UNREVIEWED_PENDING_MIGRATION/);
  assert.throws(() => assertLunaMigrationInventory([{}]), /LUNA_MIGRATION_INVENTORY_INVALID/);
});
