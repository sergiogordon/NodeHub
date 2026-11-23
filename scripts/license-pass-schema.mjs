import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readMigrations } from "../server/storage/migration-fixtures.mjs";
import { LICENSE_PASS_WRITE_APPROVED } from "../server/license-pass-provider.mjs";
import { assertFrozenWorkerVersion, assertReceiptOutputAvailable, writeLocalApplyReceipt, readLocalStagingReceipt } from "./license-pass-release-receipts.mjs";

export const PASS_MIGRATION = "0016_license_pass_definitions.sql";
export const PASS_MIGRATION_SHA256 = "fbbed7ac8e824d022ce013e2a22b37dc9b117e1d36e9c50e4a8795a08fbc4e5e";
const TARGETS = Object.freeze({
  staging: { database: "nodehub-staging", id: "167f457a-fded-49a3-94ab-2d5b00b95869", origin: "https://beta.unetworknodes.io" },
  production: { database: "nodehub-production", id: "a271f28f-f14a-4ad4-996a-5da42b46418f", origin: "https://manage.unetworknodes.io" },
});
const PASS_TABLES = ["license_pass_configs", "license_pass_pool", "license_pass_reservations", "license_pass_jobs", "license_pass_allocations"];
const hash = value => createHash("sha256").update(value).digest("hex");
export function assertPassMigrationInventory(applied, migrations = readMigrations()) {
  if (!Array.isArray(applied) || applied.some(row => typeof row.name !== "string") || new Set(applied.map(row => row.name)).size !== applied.length) throw new Error("PASS_MIGRATION_INVENTORY_INVALID");
  const names = new Set(applied.map(row => row.name));
  const prerequisites = migrations.filter(row => Number(row.name.slice(0, 4)) <= 18 && row.name !== PASS_MIGRATION).map(row => row.name);
  if (prerequisites.some(name => !names.has(name)) || applied.some(row => row.name.startsWith("0016_") && row.name !== PASS_MIGRATION)) throw new Error("PASS_MIGRATION_PREREQUISITE_MISSING");
  return { applied: names.has(PASS_MIGRATION), unrelatedPending: migrations.filter(row => !names.has(row.name) && row.name !== PASS_MIGRATION).map(row => row.name) };
}
export function assertPassLedgerPreserved(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after) || after.length !== before.length + 1
    || before.some(row => row.name === PASS_MIGRATION)
    || after.filter(row => row.name === PASS_MIGRATION).length !== 1
    || before.some(row => {
      const matches = after.filter(candidate => candidate.name === row.name);
      return matches.length !== 1 || Object.keys(row).length !== Object.keys(matches[0]).length
        || Object.keys(row).some(key => row[key] !== matches[0][key]);
    })) throw new Error("PASS_MIGRATION_LEDGER_CHANGED");
}
export function assertPassMigrationDigest(sql) {
  if (hash(sql) !== PASS_MIGRATION_SHA256) throw new Error("PASS_MIGRATION_HASH_MISMATCH");
}
export function passRowsDigest(rows, columns) {
  return hash(JSON.stringify(rows.map(row => Object.fromEntries(columns.map(column => [column, row[column]]))).map(row => JSON.stringify(row)).sort()));
}
export function assertPassApplyPrerequisites({ freezeVerifiedAt, recoveryBookmark, nowMs = Date.now() }) {
  const verified = Date.parse(freezeVerifiedAt);
  if (!Number.isFinite(verified) || !Number.isSafeInteger(nowMs) || nowMs - verified < 10 * 60 * 1000 || nowMs - verified > 24 * 60 * 60 * 1000) throw new Error("PASS_FREEZE_DRAIN_RECEIPT_REQUIRED");
  if (typeof recoveryBookmark !== "string" || !/^[A-Za-z0-9:_-]{8,256}$/.test(recoveryBookmark)) throw new Error("PASS_RECOVERY_BOOKMARK_REQUIRED");
  if (LICENSE_PASS_WRITE_APPROVED !== false) throw new Error("PASS_ISSUANCE_MUST_REMAIN_OFF");
}
function wrangler(config, args, namespace = "d1") {
  const remote = namespace === "d1" && args[0] !== "time-travel" ? ["--remote"] : [];
  try {
    return execFileSync(process.execPath, [fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url)), ...(namespace ? [namespace] : []), ...args, "--config", config, ...remote], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" } });
  } catch { throw new Error("PASS_SCHEMA_WRANGLER_FAILED"); }
}
function jsonResult(value) {
  try { return JSON.parse(value); } catch { throw new Error("PASS_SCHEMA_RESPONSE_INVALID"); }
}
function query(config, database, sql) {
  const result = jsonResult(wrangler(config, ["execute", database, "--command", sql, "--json"]));
  if (!Array.isArray(result) || result.some(value => value.success !== true) || !Array.isArray(result[0]?.results)) throw new Error("PASS_SCHEMA_QUERY_FAILED");
  return result[0].results;
}
async function assertFreeze(target) {
  for (const route of ["claim", "request"]) {
    const response = await fetch(`${target.origin}/api/public/license-pass/${route}`, { method: "POST", redirect: "manual", headers: { "content-type": "application/json", origin: target.origin }, body: "{}", signal: AbortSignal.timeout(30000) });
    if (response.status !== 503 || (await response.json())?.error?.code !== "LICENSE_PASS_WRITES_FROZEN") throw new Error("PASS_DEPLOYED_FREEZE_REQUIRED");
  }
}
function checkIntegrity(q) {
  const quick = q("PRAGMA quick_check");
  if (q("PRAGMA foreign_key_check").length || quick.length !== 1 || quick[0].quick_check !== "ok") throw new Error("PASS_DATABASE_INTEGRITY_FAILED");
}
export function assertZeroCounts(rows) {
  if (!Array.isArray(rows) || rows.length !== 1 || Object.keys(rows[0]).length !== 1 || Object.values(rows[0])[0] !== 0) throw new Error("PASS_SCHEMA_ZERO_COUNT_REQUIRED");
}
function capturePassRows(q) {
  return Object.fromEntries(PASS_TABLES.map(table => {
    const columns = q(`PRAGMA table_info(${table})`).map(row => row.name);
    if (!columns.length || columns.some(column => !/^[a-z_]+$/.test(column))) throw new Error("PASS_TABLE_COLUMNS_INVALID");
    const rows = q(`SELECT * FROM ${table}`);
    return [table, { columns, count: rows.length, digest: passRowsDigest(rows, columns) }];
  }));
}
function assertPreserved(q, before) {
  for (const [table, baseline] of Object.entries(before)) {
    const rows = q(`SELECT ${baseline.columns.join(",")} FROM ${table}`);
    if (rows.length !== baseline.count || passRowsDigest(rows, baseline.columns) !== baseline.digest) throw new Error("PASS_EXISTING_DATA_CHANGED");
  }
}
function assertImported(q) {
  const checks = readFileSync(new URL("../docs/release-migrations/license-pass-schema-postflight.sql", import.meta.url), "utf8")
    .match(/SELECT COUNT\(\*\) AS (?:imported_definition_mismatches|pool_membership_mismatches|reservation_snapshot_mismatches)[\s\S]*?;/g);
  if (checks?.length !== 3) throw new Error("PASS_IMPORTED_DATA_MISMATCH");
  for (const sql of checks) assertZeroCounts(q(sql));
  assertPassSchemaObjects(q("SELECT name, sql FROM sqlite_master WHERE name IN ('license_pass_definitions','license_pass_definitions_widget','license_pass_definitions_token','license_pass_pool_by_pass','license_pass_reservations_budget')"));
}
export function assertPassSchemaObjects(rows) {
  const sql = readFileSync(new URL(`../docs/release-migrations/${PASS_MIGRATION}`, import.meta.url), "utf8").replace(/--[^\n]*/g, "");
  const expected = sql.match(/CREATE (?:UNIQUE )?(?:TABLE|INDEX)[\s\S]*?;/g) ?? [];
  const normalize = value => typeof value === "string" ? value.replace(/--[^\n]*/g, "").replace(/IF NOT EXISTS\s*/gi, "").replace(/\s+/g, " ").replace(/;$/, "").trim() : null;
  if (!Array.isArray(rows) || rows.length !== 5 || new Set(rows.map(row => row.name)).size !== 5
    || rows.some(row => !expected.some(statement => normalize(statement) === normalize(row.sql)))) throw new Error("PASS_SCHEMA_OBJECT_MISMATCH");
}
async function operate(targetName, operation, config) {
  const target = TARGETS[targetName], q = sql => query(config, target.database, sql);
  const ledgerBefore = q("SELECT * FROM d1_migrations ORDER BY id");
  const inventory = assertPassMigrationInventory(ledgerBefore);
  checkIntegrity(q);
  const before = capturePassRows(q);
  if (inventory.applied) assertImported(q);
  console.log(JSON.stringify({ target: targetName, database: target.database, migration: PASS_MIGRATION, sha256: PASS_MIGRATION_SHA256, ...inventory, counts: Object.fromEntries(Object.entries(before).map(([table, value]) => [table, value.count])) }));
  if (operation === "inspect") return;
  assertPassApplyState(inventory.applied);
  assertReceiptOutputAvailable(process.env.PASS_SCHEMA_RECEIPT_OUTPUT);
  assertPassApplyPrerequisites({ freezeVerifiedAt: process.env.PASS_SCHEMA_FREEZE_VERIFIED_AT, recoveryBookmark: process.env.PASS_SCHEMA_RECOVERY_BOOKMARK });
  const nodeReceipt = jsonResult(readFileSync(new URL("../.wrangler/rollback/receipt.json", import.meta.url), "utf8"));
  if (!/^[0-9a-f]{64}$/.test(process.env.PASS_SCHEMA_NODE_ROLLBACK_SHA256 ?? "") || nodeReceipt.sha256 !== process.env.PASS_SCHEMA_NODE_ROLLBACK_SHA256
    || nodeReceipt.reviewedHead !== process.env.PASS_SCHEMA_REVIEWED_HEAD || nodeReceipt.entrypoint !== "scripts/start-frozen-node-rollback.mjs"
    || nodeReceipt.passWritesFrozen !== true || nodeReceipt.issuanceApproved !== false
    || nodeReceipt.filename !== `nodehub-frozen-node-${nodeReceipt.reviewedHead}.tar.gz`
    || hash(readFileSync(new URL(`../.wrangler/rollback/${nodeReceipt.filename}`, import.meta.url))) !== nodeReceipt.sha256) throw new Error("PASS_REVIEWED_NODE_ROLLBACK_ARTIFACT_REQUIRED");
  await assertFreeze(target);
  const reviewedHead = process.env.PASS_SCHEMA_REVIEWED_HEAD;
  const actualHead = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (!/^[0-9a-f]{40}$/.test(reviewedHead ?? "") || actualHead !== reviewedHead) throw new Error("PASS_REVIEWED_ROLLBACK_HEAD_REQUIRED");
  const versionId = process.env.PASS_SCHEMA_ROLLBACK_VERSION;
  if (!/^[0-9a-f-]{36}$/.test(versionId ?? "")) throw new Error("PASS_FROZEN_ROLLBACK_VERSION_REQUIRED");
  const version = jsonResult(wrangler(config, ["versions", "view", versionId, "--name", targetName === "staging" ? "nodehub-staging" : "nodehub", "--json"], ""));
  assertFrozenWorkerVersion(version, { versionId, reviewedHead, databaseId: target.id });
  const recovery = jsonResult(wrangler(config, ["time-travel", "info", target.database, "--timestamp", process.env.PASS_SCHEMA_FREEZE_VERIFIED_AT, "--json"]));
  if (recovery?.bookmark !== process.env.PASS_SCHEMA_RECOVERY_BOOKMARK) throw new Error("PASS_RECOVERY_BOOKMARK_TARGET_MISMATCH");
  if (q("SELECT name FROM sqlite_master WHERE name LIKE 'license_pass_definitions%'").length
    || q("PRAGMA table_info(license_pass_pool)").some(row => row.name === "widget_id")
    || q("PRAGMA table_info(license_pass_reservations)").some(row => row.name === "terms_json")) throw new Error("PASS_SCHEMA_COLLISION");
  const preflight = readFileSync(new URL("../docs/release-migrations/license-pass-schema-preflight.sql", import.meta.url), "utf8").match(/SELECT COUNT\(\*\) AS (?:invalid_legacy_terms|unmatched_pool_rows|unmatched_reservations|duplicate_token_groups)[\s\S]*?;/g);
  if (preflight?.length !== 4) throw new Error("PASS_LEGACY_DATA_INVALID");
  for (const sql of preflight) assertZeroCounts(q(sql));
  if (q("SELECT COUNT(*) AS n FROM license_pass_jobs WHERE status = 'queued'")[0]?.n !== 0
    || q("SELECT COUNT(*) AS n FROM license_pass_allocations WHERE state IN ('reserved','ambiguous')")[0]?.n !== 0) throw new Error("PASS_UNRESOLVED_WORK_REQUIRES_REVIEW");
  if (targetName === "production") {
    const stagingReceipt = readLocalStagingReceipt({ path: process.env.PASS_SCHEMA_STAGING_RECEIPT_PATH, sha256: process.env.PASS_SCHEMA_STAGING_RECEIPT_SHA256, reviewedHead: process.env.PASS_SCHEMA_STAGING_REVIEWED_HEAD,
      migration: PASS_MIGRATION, migrationHash: PASS_MIGRATION_SHA256, databaseId: TARGETS.staging.id });
    const stagingConfig = createConfig("staging", process.env.PASS_SCHEMA_TEMP_DIR);
    await operate("staging", "inspect", stagingConfig);
    const staging = TARGETS.staging;
    if (!assertPassMigrationInventory(query(stagingConfig, staging.database, "SELECT name FROM d1_migrations ORDER BY id")).applied) throw new Error("PASS_STAGING_SCHEMA_REQUIRED");
    await assertFreeze(staging);
    const stagingVersion = jsonResult(wrangler(stagingConfig, ["versions", "view", stagingReceipt.rollbackVersionId, "--name", "nodehub-staging", "--json"], ""));
    assertFrozenWorkerVersion(stagingVersion, { versionId: stagingReceipt.rollbackVersionId, reviewedHead: process.env.PASS_SCHEMA_STAGING_REVIEWED_HEAD, databaseId: staging.id });
  }
  // Only this exact file exists in this config's migration directory. Wrangler
  // tracks it normally in d1_migrations; there is no manual ledger mutation.
  wrangler(config, ["migrations", "apply", target.database]);
  const ledgerAfter = q("SELECT * FROM d1_migrations ORDER BY id");
  if (!assertPassMigrationInventory(ledgerAfter).applied) throw new Error("PASS_SCHEMA_LEDGER_MISSING");
  assertPassLedgerPreserved(ledgerBefore, ledgerAfter);
  assertImported(q); assertPreserved(q, before); checkIntegrity(q); await assertFreeze(target);
  const receipt = { target: targetName, databaseId: target.id, reviewedHead, migration: PASS_MIGRATION, sha256: PASS_MIGRATION_SHA256, rollbackVersionId: versionId, result: "applied-and-verified", existingPassRowsPreserved: true, migrationLedgerPreserved: true };
  const receiptSha256 = writeLocalApplyReceipt(process.env.PASS_SCHEMA_RECEIPT_OUTPUT, receipt);
  console.log(JSON.stringify({ ...receipt, receiptSha256 }));
}
export function assertPassApplyState(alreadyApplied) {
  if (alreadyApplied !== false) throw new Error("PASS_ALREADY_APPLIED_REQUIRES_SUCCESS_RECEIPT_REVIEW");
}
function createConfig(targetName, directory) {
  const target = TARGETS[targetName], path = join(directory, `${targetName}.json`);
  writeFileSync(path, JSON.stringify({ name: "nodehub-pass-schema", compatibility_date: "2026-09-14", d1_databases: [{ binding: "DB", database_name: target.database, database_id: target.id, migrations_dir: directory }] }), { mode: 0o600 });
  return path;
}
async function main() {
  const targetName = process.env.PASS_SCHEMA_TARGET, operation = process.env.PASS_SCHEMA_OPERATION ?? "inspect";
  if (!TARGETS[targetName] || !["inspect", "apply"].includes(operation)) throw new Error("PASS_SCHEMA_COMMAND_INVALID");
  assertPassSchemaInputShape(process.env);
  const sql = readFileSync(new URL(`../docs/release-migrations/${PASS_MIGRATION}`, import.meta.url), "utf8"); assertPassMigrationDigest(sql);
  const directory = mkdtempSync(join(tmpdir(), "nodehub-pass-schema-"));
  try {
    writeFileSync(join(directory, PASS_MIGRATION), sql, { mode: 0o600 });
    process.env.PASS_SCHEMA_TEMP_DIR = directory;
    await operate(targetName, operation, createConfig(targetName, directory));
  } finally { delete process.env.PASS_SCHEMA_TEMP_DIR; rmSync(directory, { recursive: true, force: true }); }
}
export function assertPassSchemaInputShape(env) {
  const optional = {
    PASS_SCHEMA_FREEZE_VERIFIED_AT: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/,
    PASS_SCHEMA_RECOVERY_BOOKMARK: /^[A-Za-z0-9:_-]{8,256}$/,
    PASS_SCHEMA_REVIEWED_HEAD: /^[0-9a-f]{40}$/,
    PASS_SCHEMA_STAGING_REVIEWED_HEAD: /^[0-9a-f]{40}$/,
    PASS_SCHEMA_ROLLBACK_VERSION: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    PASS_SCHEMA_STAGING_VERIFIED_RUN_ID: /^[1-9]\d{0,15}$/,
    PASS_SCHEMA_STAGING_RECEIPT_SHA256: /^[0-9a-f]{64}$/,
    PASS_SCHEMA_NODE_ROLLBACK_SHA256: /^[0-9a-f]{64}$/,
  };
  // Validate even unused inspection inputs: none can forge a success receipt
  // by injecting JSON/newlines into the workflow's environment log.
  for (const [key, pattern] of Object.entries(optional)) if (env[key] !== undefined && env[key] !== "" && !pattern.test(env[key])) throw new Error("PASS_SCHEMA_INPUT_INVALID");
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
