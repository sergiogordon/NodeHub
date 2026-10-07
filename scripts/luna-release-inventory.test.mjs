import test from "node:test";
import assert from "node:assert/strict";
import { releasePending, RELEASE_MIGRATIONS } from "./luna-release-inventory.mjs";
import { readMigrations } from "../server/storage/migration-fixtures.mjs";

test("release inventory accepts exactly 0020/21/22 after the complete baseline", () => {
  const baseline = readMigrations().filter(row => !RELEASE_MIGRATIONS.includes(row.name)).map(({ name }) => ({ name }));
  assert.deepEqual(releasePending(baseline), RELEASE_MIGRATIONS);
  assert.deepEqual(releasePending([...baseline, { name: RELEASE_MIGRATIONS[0] }]), RELEASE_MIGRATIONS.slice(1));
  assert.deepEqual(releasePending(readMigrations()), []);
  assert.throws(() => releasePending(baseline.slice(1)), /UNREVIEWED/);
  assert.throws(() => releasePending([...baseline, { name: "9999_unknown.sql" }]), /UNKNOWN/);
  assert.throws(() => releasePending([...baseline, baseline[0]]), /DUPLICATE/);
  assert.throws(() => releasePending([...baseline, { name: RELEASE_MIGRATIONS[1] }]), /ORDER/);
  assert.throws(() => releasePending([{}]), /INVALID/);
});
