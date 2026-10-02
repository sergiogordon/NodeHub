import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readMigrations } from "../server/storage/migration-fixtures.mjs";

const TARGETS = Object.freeze({ staging: { database: "nodehub-staging", id: "167f457a-fded-49a3-94ab-2d5b00b95869" }, production: { database: "nodehub-production", id: "a271f28f-f14a-4ad4-996a-5da42b46418f" } });
export const LUNA_MIGRATIONS = ["0017_support_runs.sql", "0018_support_ai_settings.sql"];
export function assertLunaMigrationInventory(applied, migrations = readMigrations()) {
  if (!Array.isArray(applied) || applied.some(row => typeof row.name !== "string")) throw new Error("LUNA_MIGRATION_INVENTORY_INVALID");
  const names = new Set(applied.map(row => row.name));
  const pending = migrations.filter(row => !names.has(row.name)).map(row => row.name);
  if (pending.some(name => !LUNA_MIGRATIONS.includes(name))) throw new Error("LUNA_UNREVIEWED_PENDING_MIGRATION");
  return pending;
}
function run(target, args) {
  return execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", ...args, "--env", target, "--remote"], { encoding: "utf8", maxBuffer: 1024 * 1024, env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" } });
}
function query(target, sql) {
  const value = JSON.parse(run(target, ["execute", TARGETS[target].database, "--command", sql, "--json"]));
  if (!Array.isArray(value) || value.some(result => result.success === false) || !Array.isArray(value[0]?.results)) throw new Error("LUNA_MIGRATION_QUERY_FAILED");
  return value[0].results;
}
function inspect(target) {
  const applied = query(target, "SELECT name FROM d1_migrations ORDER BY id");
  const pending = assertLunaMigrationInventory(applied);
  const schema = query(target, "SELECT name, sql FROM sqlite_master WHERE name IN ('support_runs', 'support_ai_settings') ORDER BY name");
  // IF NOT EXISTS must never silently accept an unrelated pre-existing table.
  for (const row of schema) {
    const migration = row.name === "support_runs" ? LUNA_MIGRATIONS[0] : LUNA_MIGRATIONS[1];
    const expected = readFileSync(new URL(`../migrations/${migration}`, import.meta.url), "utf8").match(/CREATE TABLE IF NOT EXISTS[\s\S]*?\) STRICT;/)?.[0];
    const normalize = sql => sql.replace(/IF NOT EXISTS\s*/i, "").replace(/\s+/g, " ").replace(/;$/, "").trim();
    if (!expected || normalize(row.sql) !== normalize(expected)) throw new Error("LUNA_SCHEMA_COLLISION");
  }
  console.log(JSON.stringify({ target, database: TARGETS[target], applied: applied.map(row => row.name), pending, schema }, null, 2));
  return { pending, schema };
}
async function main() {
  const target = process.env.LUNA_SCHEMA_TARGET, operation = process.env.LUNA_SCHEMA_OPERATION;
  if (!TARGETS[target] || !["inspect", "apply"].includes(operation)) throw new Error("LUNA_SCHEMA_COMMAND_INVALID");
  const before = inspect(target);
  if (operation === "inspect") return;
  if (target === "production") {
    const staging = inspect("staging");
    if (staging.pending.length || staging.schema.length !== 2) throw new Error("LUNA_STAGING_SCHEMA_REQUIRED");
  }
  if (before.pending.length) console.log(run(target, ["migrations", "apply", TARGETS[target].database]));
  const after = inspect(target);
  if (after.pending.length || after.schema.length !== 2) throw new Error("LUNA_SCHEMA_VERIFICATION_FAILED");
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
