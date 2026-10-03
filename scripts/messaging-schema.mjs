import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readMigrations } from "../server/storage/migration-fixtures.mjs";

const TARGETS = Object.freeze({ staging: "nodehub-staging", production: "nodehub-production" });
export const MESSAGING_MIGRATION = "0019_messaging_outbox.sql";
const EXPECTED_NAMES = ["messaging_outbox", "messaging_outbox_account_time", "messaging_outbox_once_per_input", "messaging_outbox_unresolved_thread"];
export function assertMessagingMigrationInventory(applied, migrations = readMigrations()) {
  if (!Array.isArray(applied) || applied.some(row => typeof row.name !== "string")) throw new Error("MESSAGING_MIGRATION_INVENTORY_INVALID");
  const names = new Set(applied.map(row => row.name));
  const pending = migrations.filter(row => !names.has(row.name)).map(row => row.name);
  if (pending.some(name => name !== MESSAGING_MIGRATION)) throw new Error("MESSAGING_UNREVIEWED_PENDING_MIGRATION");
  return pending;
}
export function assertMessagingSchema(schema) {
  const expected = readFileSync(new URL(`../migrations/${MESSAGING_MIGRATION}`, import.meta.url), "utf8");
  const normalize = sql => sql.replace(/IF NOT EXISTS\s*/i, "").replace(/\s+/g, " ").replace(/;$/, "").trim();
  const statements = expected.match(/CREATE (?:UNIQUE )?(?:TABLE|INDEX) IF NOT EXISTS[\s\S]*?;/g) ?? [];
  for (const row of schema) {
    if (!EXPECTED_NAMES.includes(row.name) || !statements.some(sql => normalize(sql) === normalize(row.sql))) throw new Error("MESSAGING_SCHEMA_COLLISION");
  }
}
function run(target, args) {
  return execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", ...args, "--env", target, "--remote"], { encoding: "utf8", maxBuffer: 1024 * 1024, env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" } });
}
function query(target, sql) {
  const value = JSON.parse(run(target, ["execute", TARGETS[target], "--command", sql, "--json"]));
  if (!Array.isArray(value) || value.some(result => result.success === false) || !Array.isArray(value[0]?.results)) throw new Error("MESSAGING_MIGRATION_QUERY_FAILED");
  return value[0].results;
}
function inspect(target) {
  const applied = query(target, "SELECT name FROM d1_migrations ORDER BY id");
  const pending = assertMessagingMigrationInventory(applied);
  const schema = query(target, "SELECT name, sql FROM sqlite_master WHERE name LIKE 'messaging_outbox%' ORDER BY name");
  assertMessagingSchema(schema);
  console.log(JSON.stringify({ target, database: TARGETS[target], applied: applied.map(row => row.name), pending, schema }, null, 2));
  return { pending, schema };
}
async function main() {
  const target = process.env.MESSAGING_SCHEMA_TARGET, operation = process.env.MESSAGING_SCHEMA_OPERATION;
  if (!TARGETS[target] || !["inspect", "apply"].includes(operation)) throw new Error("MESSAGING_SCHEMA_COMMAND_INVALID");
  const before = inspect(target);
  if (operation === "inspect") return;
  if (target === "production") {
    const staging = inspect("staging");
    if (staging.pending.length || staging.schema.length !== EXPECTED_NAMES.length) throw new Error("MESSAGING_STAGING_SCHEMA_REQUIRED");
  }
  if (before.pending.length) console.log(run(target, ["migrations", "apply", TARGETS[target]]));
  const after = inspect(target);
  if (after.pending.length || after.schema.length !== EXPECTED_NAMES.length) throw new Error("MESSAGING_SCHEMA_VERIFICATION_FAILED");
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
