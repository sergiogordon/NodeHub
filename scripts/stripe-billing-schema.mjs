import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readMigrations } from "../server/storage/migration-fixtures.mjs";

export const STRIPE_LIVE_CHECKOUT_MIGRATION = "0047_stripe_live_checkout_reservations.sql";
export const AI_RUN_MIGRATION = "0046_ai_run_reservations.sql";
export const STRIPE_DATABASE = "nodehub-production";

const BASE_COLUMNS = Object.freeze([
  "account_id",
  "plan_id",
  "idempotency_key",
  "stripe_session_id",
  "session_expires_at",
  "expires_at",
  "created_at",
]);
const TEST_SESSION_CHECK = /stripe_session_id\s+IS\s+NULL\s+OR\s+stripe_session_id\s+GLOB\s+'cs_test_\*'/i;
const LIVE_SESSION_CHECK = /stripe_live_session_id\s+IS\s+NULL\s+OR\s+stripe_live_session_id\s+GLOB\s+'cs_live_\*'/i;

export function assertStripeMigrationInventory(applied, migrations = readMigrations()) {
  if (!Array.isArray(applied) || applied.some(row => typeof row.name !== "string")) {
    throw new Error("STRIPE_MIGRATION_INVENTORY_INVALID");
  }
  if (!Array.isArray(migrations) || migrations.some(row => typeof row.name !== "string")) {
    throw new Error("STRIPE_MIGRATION_SOURCE_INVALID");
  }
  const migrationNames = migrations.map(row => row.name).sort();
  const appliedNames = applied.map(row => row.name);
  if (new Set(migrationNames).size !== migrationNames.length) throw new Error("STRIPE_MIGRATION_SOURCE_DUPLICATE");
  if (new Set(appliedNames).size !== appliedNames.length) throw new Error("STRIPE_MIGRATION_INVENTORY_DUPLICATE");
  const sourceNames = new Set(migrationNames);
  if (appliedNames.some(name => !sourceNames.has(name))) throw new Error("STRIPE_UNKNOWN_APPLIED_MIGRATION");
  const names = new Set(appliedNames);
  if (!names.has(AI_RUN_MIGRATION)) throw new Error("STRIPE_AI_METER_MIGRATION_REQUIRED");
  if (!migrations.some(row => row.name === STRIPE_LIVE_CHECKOUT_MIGRATION)) {
    throw new Error("STRIPE_LIVE_CHECKOUT_MIGRATION_MISSING");
  }
  const pending = migrationNames.filter(name => !names.has(name));
  if (pending.some(name => name !== STRIPE_LIVE_CHECKOUT_MIGRATION)) {
    throw new Error("STRIPE_UNREVIEWED_PENDING_MIGRATION");
  }
  // Wrangler records the order migrations were applied, which can differ from
  // filename order in this database's legacy history. Require the exact known
  // source prefix by name while preserving the provider's historical ledger order.
  const pendingNames = new Set(pending);
  const expectedAppliedNames = new Set(migrationNames.filter(name => !pendingNames.has(name)));
  if (expectedAppliedNames.size !== names.size || [...expectedAppliedNames].some(name => !names.has(name))) {
    throw new Error("STRIPE_MIGRATION_LEDGER_PREFIX_MISMATCH");
  }
  return pending;
}

export function assertStripeExpectedHead({ expectedHead, actualHead, mainHead }) {
  if (typeof expectedHead !== "string" || !/^[a-f0-9]{40}$/.test(expectedHead)) {
    throw new Error("STRIPE_SCHEMA_EXPECTED_HEAD_INVALID");
  }
  if (actualHead !== expectedHead) throw new Error("STRIPE_SCHEMA_SOURCE_HEAD_MISMATCH");
  if (mainHead !== expectedHead) throw new Error("STRIPE_SCHEMA_MAIN_HEAD_MISMATCH");
  return expectedHead;
}

export function assertStripeSchemaState({ appliedNames, tableSql, columns }) {
  if (!Array.isArray(appliedNames) || !Array.isArray(columns) || typeof tableSql !== "string") {
    throw new Error("STRIPE_CHECKOUT_SCHEMA_INVENTORY_INVALID");
  }
  const columnNames = new Set(columns.map(column => column.name));
  if (BASE_COLUMNS.some(name => !columnNames.has(name)) || !TEST_SESSION_CHECK.test(tableSql)) {
    throw new Error("STRIPE_CHECKOUT_BASE_SCHEMA_MISMATCH");
  }

  const migrationApplied = appliedNames.includes(STRIPE_LIVE_CHECKOUT_MIGRATION);
  const liveColumn = columns.find(column => column.name === "stripe_live_session_id");
  if (Boolean(liveColumn) !== migrationApplied) throw new Error("STRIPE_CHECKOUT_MIGRATION_STATE_DIVERGED");
  if (liveColumn && (
    String(liveColumn.type).toUpperCase() !== "TEXT"
    || liveColumn.notnull !== 0
    || liveColumn.dflt_value !== null
    || !/\bstripe_live_session_id\s+TEXT\b/i.test(tableSql)
    || !LIVE_SESSION_CHECK.test(tableSql)
  )) {
    throw new Error("STRIPE_LIVE_CHECKOUT_COLUMN_MISMATCH");
  }
  return Object.freeze({ migrationApplied, liveColumnPresent: Boolean(liveColumn) });
}

function run(args) {
  return execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", ...args, "--env", "production", "--remote"], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    env: {
      ...process.env,
      CI: "true",
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_LOG_SANITIZE: "true",
    },
  });
}

function query(sql) {
  const value = JSON.parse(run(["execute", STRIPE_DATABASE, "--command", sql, "--json"]));
  if (!Array.isArray(value) || value.some(result => result.success === false) || !Array.isArray(value[0]?.results)) {
    throw new Error("STRIPE_MIGRATION_QUERY_FAILED");
  }
  return value[0].results;
}

function inspect() {
  const applied = query("SELECT name FROM d1_migrations ORDER BY id");
  const pending = assertStripeMigrationInventory(applied);
  const table = query("SELECT sql FROM sqlite_master WHERE type='table' AND name='stripe_checkout_reservations'");
  const columns = query("PRAGMA table_info(stripe_checkout_reservations)");
  if (table.length !== 1) throw new Error("STRIPE_CHECKOUT_TABLE_MISSING");
  const state = assertStripeSchemaState({
    appliedNames: applied.map(row => row.name),
    tableSql: table[0].sql,
    columns,
  });
  return { pending, state };
}

function verifyExpectedHead() {
  const expected = process.env.STRIPE_SCHEMA_EXPECTED_HEAD;
  const repository = process.env.GITHUB_REPOSITORY;
  if (typeof expected !== "string" || !/^[a-f0-9]{40}$/.test(expected)) {
    throw new Error("STRIPE_SCHEMA_EXPECTED_HEAD_INVALID");
  }
  if (typeof repository !== "string" || repository.split("/").length !== 2 || repository.includes(" ")) {
    throw new Error("STRIPE_SCHEMA_REPOSITORY_INVALID");
  }
  const actual = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  let mainHead;
  try {
    mainHead = execFileSync("gh", ["api", `repos/${repository}/commits/main`, "--jq", ".sha"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024,
      env: { GH_TOKEN: process.env.GH_TOKEN },
    }).trim();
  } catch {
    throw new Error("STRIPE_SCHEMA_MAIN_HEAD_UNVERIFIED");
  }
  return assertStripeExpectedHead({ expectedHead: expected, actualHead: actual, mainHead });
}

async function main() {
  const operation = process.env.STRIPE_SCHEMA_OPERATION;
  if (!["inspect", "apply"].includes(operation)) throw new Error("STRIPE_SCHEMA_OPERATION_INVALID");
  const expectedHead = verifyExpectedHead();
  const before = inspect();

  console.log(JSON.stringify({
    operation,
    expectedHead,
    database: STRIPE_DATABASE,
    pending: before.pending,
    migrationApplied: before.state.migrationApplied,
    liveColumnPresent: before.state.liveColumnPresent,
  }));

  if (operation === "inspect") return;
  // Recheck main after remote inspection and immediately before the migration
  // command so stale workflow inputs cannot apply against a newer source head.
  verifyExpectedHead();
  if (before.pending.length) run(["migrations", "apply", STRIPE_DATABASE]);
  const after = inspect();
  if (after.pending.length || !after.state.migrationApplied || !after.state.liveColumnPresent) {
    throw new Error("STRIPE_LIVE_CHECKOUT_MIGRATION_VERIFY_FAILED");
  }
  console.log("STRIPE_LIVE_CHECKOUT_MIGRATION_VERIFIED");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
