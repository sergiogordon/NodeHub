/**
 * Test-only: the committed migrations minus the given filename prefixes.
 * Kept out of server/storage/migration-fixtures.mjs because production tooling
 * (e.g. scripts/stripe-billing-schema.mjs) shares that loader and its inventory
 * must stay unconditional.
 */
import { readMigrations } from "../storage/migration-fixtures.mjs";

export function readMigrationsExcluding(prefixes) {
  return readMigrations().filter((migration) => !prefixes.some((prefix) => migration.name.startsWith(prefix)));
}
