import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readMigrations } from "../server/storage/migration-fixtures.mjs";

export const STRIPE_LIVE_CHECKOUT_MIGRATION = "0047_stripe_live_checkout_reservations.sql";
export const AI_RUN_MIGRATION = "0046_ai_run_reservations.sql";
export const STRIPE_DATABASE = "nodehub-production";

const STRIPE_MIGRATION_SQL = readFileSync(
  fileURLToPath(new URL(`../migrations/${STRIPE_LIVE_CHECKOUT_MIGRATION}`, import.meta.url)),
  "utf8",
);
const EXPECTED_STRIPE_MIGRATION_SQL = "ALTER TABLE stripe_checkout_reservations ADD COLUMN stripe_live_session_id TEXT CHECK (stripe_live_session_id IS NULL OR stripe_live_session_id GLOB 'cs_live_*');";

export function assertStripeMigrationDefinition(sql) {
  if (typeof sql !== "string") throw new Error("STRIPE_MIGRATION_SOURCE_INVALID");
  const normalized = sql
    .replace(/^\s*--.*$/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (normalized !== EXPECTED_STRIPE_MIGRATION_SQL) {
    throw new Error("STRIPE_MIGRATION_DEFINITION_MISMATCH");
  }
  return true;
}

export function parseStripePendingMigrationList(output, migrations = readMigrations()) {
  if (typeof output !== "string") throw new Error("STRIPE_MIGRATION_LIST_INVALID");
  if (!Array.isArray(migrations) || migrations.some(row => typeof row.name !== "string")) {
    throw new Error("STRIPE_MIGRATION_SOURCE_INVALID");
  }
  const clean = output.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
  if (/No migrations to apply!/i.test(clean)) return [];
  if (!clean.includes("Migrations to be applied:")) {
    throw new Error("STRIPE_MIGRATION_LIST_UNRECOGNIZED");
  }

  const names = [];
  for (const line of clean.split(/\r?\n/)) {
    const cell = line.match(/^\s*│\s*(.*?)\s*│\s*$/);
    if (!cell) continue;
    const name = cell[1].trim();
    if (!name || name === "Name") continue;
    names.push(name);
  }
  const sourceNames = new Set(migrations.map(row => row.name));
  if (!names.length || new Set(names).size !== names.length || names.some(name => !sourceNames.has(name))) {
    throw new Error("STRIPE_MIGRATION_LIST_UNRECOGNIZED");
  }
  return names;
}

export function assertStripeMigrationInventory(applied, migrations = readMigrations()) {
  if (!Array.isArray(applied) || applied.some(row => typeof row.name !== "string")) {
    throw new Error("STRIPE_MIGRATION_INVENTORY_INVALID");
  }
  if (!Array.isArray(migrations) || migrations.some(row => typeof row.name !== "string")) {
    throw new Error("STRIPE_MIGRATION_SOURCE_INVALID");
  }
  const names = new Set(applied.map(row => row.name));
  if (!names.has(AI_RUN_MIGRATION)) throw new Error("STRIPE_AI_METER_MIGRATION_REQUIRED");
  if (!migrations.some(row => row.name === STRIPE_LIVE_CHECKOUT_MIGRATION)) {
    throw new Error("STRIPE_LIVE_CHECKOUT_MIGRATION_MISSING");
  }
  const pending = migrations.filter(row => !names.has(row.name)).map(row => row.name);
  if (pending.some(name => name !== STRIPE_LIVE_CHECKOUT_MIGRATION)) {
    throw new Error("STRIPE_UNREVIEWED_PENDING_MIGRATION");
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

function run(args) {
  return execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", ...args, "--env", "production", "--remote"], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    env: {
      ...process.env,
      CI: "true",
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_LOG_SANITIZE: "true",
      NO_COLOR: "1",
    },
  });
}

function inspect() {
  assertStripeMigrationDefinition(STRIPE_MIGRATION_SQL);
  const migrations = readMigrations();
  const pendingNames = parseStripePendingMigrationList(
    run(["migrations", "list", STRIPE_DATABASE]),
    migrations,
  );
  const pendingSet = new Set(pendingNames);
  const applied = migrations.filter(row => !pendingSet.has(row.name)).map(row => ({ name: row.name }));
  const pending = assertStripeMigrationInventory(applied, migrations);
  return {
    pending,
    migrationApplied: !pending.includes(STRIPE_LIVE_CHECKOUT_MIGRATION),
  };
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
    migrationApplied: before.migrationApplied,
  }));

  if (operation === "inspect") return;
  // Recheck main after remote inspection and immediately before the migration
  // command so stale workflow inputs cannot apply against a newer source head.
  verifyExpectedHead();
  if (before.pending.length) run(["migrations", "apply", STRIPE_DATABASE]);
  const after = inspect();
  if (after.pending.length || !after.migrationApplied) {
    throw new Error("STRIPE_LIVE_CHECKOUT_MIGRATION_VERIFY_FAILED");
  }
  console.log("STRIPE_LIVE_CHECKOUT_MIGRATION_VERIFIED");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
