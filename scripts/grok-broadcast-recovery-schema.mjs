/**
 * Offline reviewed Grok schema planner. Never connects, applies, or deploys.
 * Full snapshots below are for SYNTHETIC LOCAL databases only. Never export
 * live customer/session/credential rows to construct them. Production evidence
 * collection needs separate authorization and minimal preservation evidence.
 * Review evidence provenance, then generate a directory containing ONLY files
 * approved for this target. Wrangler retains its regular d1_migrations ledger.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const GROK_AUTOMATION = "0027_grok_broadcast_automation.sql";
export const GROK_RECOVERY = "0041_grok_broadcast_delivery_recovery.sql";
export const GROK_SCALE = "0028_grok_broadcast_scale.sql";
export const GROK_CACHE = "0029_grok_broadcast_mass_audience_cache.sql";
export const GROK_TARGETS = Object.freeze({
  staging: Object.freeze({ database: "nodehub-staging", databaseId: "167f457a-fded-49a3-94ab-2d5b00b95869", migrations: Object.freeze([GROK_AUTOMATION, GROK_RECOVERY, GROK_SCALE, GROK_CACHE]) }),
  production: Object.freeze({ database: "nodehub-production", databaseId: "a271f28f-f14a-4ad4-996a-5da42b46418f", migrations: Object.freeze([GROK_RECOVERY]) }),
});
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const ACCOUNT_ID = "02f254b7029867c10f7bd62a56ec8ecc";
const RECIPIENTS = "grok_broadcast_recipients";
const PREFERENCES = "automation_preferences";
const MAX_EVIDENCE_AGE_MS = 10 * 60 * 1000;
export const GROK_MIN_DRAIN_MS = 10 * 60 * 1000;
const fail = code => { throw new Error(`GROK_RECOVERY_${code}`); };
const sha256 = value => createHash("sha256").update(value).digest("hex");
const identifier = value => `"${value.replaceAll('"', '""')}"`;
const canonical = value => JSON.stringify(value, (_, item) => {
  if (typeof item === "bigint") return { bigint: item.toString() };
  if (ArrayBuffer.isView(item)) return { blob: Buffer.from(item.buffer, item.byteOffset, item.byteLength).toString("base64") };
  if (item && typeof item === "object" && !Array.isArray(item)) return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
  return item;
});
const equal = (left, right) => canonical(left) === canonical(right);
const rowsDigest = rows => sha256(JSON.stringify(rows.map(canonical).sort()));
const normalizeSql = sql => sql.replace(/\bIF NOT EXISTS\s*/g, "").replace(/"([A-Za-z_]\w*)"/g, "$1").replace(/\s+/g, " ").replace(/\s*([(),;])\s*/g, "$1").replace(/;$/, "").trim();
const source = name => readFileSync(join(ROOT, "migrations", name), "utf8");
const targetFor = target => GROK_TARGETS[target] ?? fail("TARGET_INVALID");

export function grokRecoveryManifest(target) {
  return targetFor(target).migrations.map(name => ({ name, sha256: sha256(source(name)) }));
}

/** Synthetic/local-only fixture helper; query(sql) synchronously returns rows. */
export function captureGrokRecoverySnapshot(query) {
  const schema = query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name");
  const tables = {};
  for (const row of schema.filter(row => row.type === "table")) {
    const columns = query(`PRAGMA table_info(${identifier(row.name)})`);
    const rows = query(`SELECT * FROM ${identifier(row.name)}`);
    tables[row.name] = {
      columns, foreignKeys: query(`PRAGMA foreign_key_list(${identifier(row.name)})`),
      count: rows.length, digest: rowsDigest(rows),
      ...([RECIPIENTS, "grok_broadcast_drafts", PREFERENCES, "d1_migrations"].includes(row.name) ? { rows } : {}),
    };
  }
  return { schema, tables, quickCheck: query("PRAGMA quick_check"), foreignKeyCheck: query("PRAGMA foreign_key_check") };
}

function assertSnapshot(snapshot) {
  if (!Array.isArray(snapshot?.schema) || !snapshot.tables || typeof snapshot.tables !== "object"
    || snapshot.schema.some(row => typeof row.name !== "string" || typeof row.type !== "string" || typeof row.sql !== "string")
    || new Set(snapshot.schema.map(row => row.name)).size !== snapshot.schema.length
    || !equal(snapshot.quickCheck, [{ quick_check: "ok" }]) || !equal(snapshot.foreignKeyCheck, [])) fail("SNAPSHOT_OR_INTEGRITY_INVALID");
  const names = snapshot.schema.filter(row => row.type === "table").map(row => row.name).sort();
  if (!equal(names, Object.keys(snapshot.tables).sort())) fail("SNAPSHOT_TABLES_INVALID");
  for (const table of Object.values(snapshot.tables)) {
    if (!Array.isArray(table.columns) || !table.columns.length || !Array.isArray(table.foreignKeys)
      || !Number.isSafeInteger(table.count) || table.count < 0 || !/^[a-f0-9]{64}$/.test(table.digest)
      || (table.rows && (table.rows.length !== table.count || rowsDigest(table.rows) !== table.digest))) fail("SNAPSHOT_TABLES_INVALID");
  }
}

function referenceSchema({ recovery = false, scale = false, cache = false } = {}) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE accounts (id TEXT PRIMARY KEY); CREATE TABLE automation_preferences (tenant_id TEXT PRIMARY KEY, updated_at TEXT NOT NULL);");
    db.exec(source(GROK_AUTOMATION));
    if (recovery) db.exec(source(GROK_RECOVERY));
    if (scale) db.exec(source(GROK_SCALE));
    if (cache) db.exec(source(GROK_CACHE));
    return db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name LIKE 'grok_broadcast_%' ORDER BY type, name").all();
  } finally { db.close(); }
}

function assertSchemaMatches(snapshot, expected) {
  const actual = snapshot.schema.filter(row => row.name.startsWith("grok_broadcast_"));
  if (actual.length !== expected.length || actual.some(row => !expected.some(other => row.type === other.type && row.name === other.name
    && row.tbl_name === other.tbl_name && normalizeSql(row.sql) === normalizeSql(other.sql)))) fail("SCHEMA_MISMATCH");
}

function ledger(snapshot) {
  const rows = snapshot.tables.d1_migrations?.rows;
  if (!Array.isArray(rows) || rows.some(row => !Number.isSafeInteger(row.id) || row.id < 1 || typeof row.name !== "string")
    || new Set(rows.map(row => row.id)).size !== rows.length || new Set(rows.map(row => row.name)).size !== rows.length) fail("LEDGER_INVALID");
  return [...rows].sort((a, b) => a.id - b.id);
}

function assertBasePrerequisites(snapshot, target) {
  const accounts = snapshot.tables.accounts?.columns;
  const preferences = snapshot.tables[PREFERENCES]?.columns;
  if (!accounts?.some(row => row.name === "id" && row.type === "TEXT" && row.pk === 1)
    || !preferences?.some(row => row.name === "tenant_id" && row.type === "TEXT" && row.pk === 1)
    || !preferences.some(row => row.name === "updated_at" && row.type === "TEXT" && row.notnull === 1)
    || !Array.isArray(snapshot.tables[PREFERENCES].rows)) fail("BASE_PREREQUISITE_MISSING");
  for (const name of ["grok_broadcast_enabled", "grok_broadcast_paused"]) {
    const column = preferences.find(row => row.name === name);
    if (target === "staging" ? Boolean(column) : !column || column.type !== "INTEGER" || column.notnull !== 1 || column.dflt_value !== "0") fail("BASE_PREREQUISITE_MISMATCH");
  }
}

export function assertGrokRecoveryPreflight(target, snapshot) {
  const config = targetFor(target);
  assertSnapshot(snapshot);
  assertBasePrerequisites(snapshot, target);
  const applied = new Set(ledger(snapshot).map(row => row.name));
  if (applied.has(GROK_RECOVERY)) fail("ALREADY_APPLIED");
  const required = target === "production" ? [GROK_AUTOMATION, GROK_SCALE, GROK_CACHE] : [];
  if (required.some(name => !applied.has(name)) || (target === "staging" && config.migrations.some(name => applied.has(name)))) fail("LEDGER_PREREQUISITE_MISMATCH");
  if (snapshot.schema.some(row => /\bgrok_broadcast_recipients_next\b/i.test(row.name) || /\bgrok_broadcast_recipients_next\b/i.test(row.sql))) fail("PARTIAL_REBUILD_PRESENT");
  for (const row of snapshot.schema) {
    if (![RECIPIENTS, "grok_broadcast_recipients_pending"].includes(row.name)
      && (row.tbl_name === RECIPIENTS || /\bgrok_broadcast_recipients\b/i.test(row.sql))) fail("RECIPIENT_DEPENDENCY_REQUIRES_REVIEW");
  }
  for (const [name, table] of Object.entries(snapshot.tables)) {
    if (name !== RECIPIENTS && table.foreignKeys.some(row => row.table === RECIPIENTS)) fail("RECIPIENT_DEPENDENCY_REQUIRES_REVIEW");
  }
  assertSchemaMatches(snapshot, target === "production" ? referenceSchema({ scale: true, cache: true }) : []);
  if (target === "production" && !Array.isArray(snapshot.tables[RECIPIENTS]?.rows)) fail("RECIPIENT_ROWS_REQUIRED");
  return { migrations: grokRecoveryManifest(target), legacyPending: snapshot.tables[RECIPIENTS]?.rows.filter(row => row.state === "pending").length ?? 0 };
}

function assertFresh(value, nowMs, code) {
  const at = Date.parse(value);
  if (!Number.isSafeInteger(nowMs) || !Number.isFinite(at) || at > nowMs || nowMs - at > MAX_EVIDENCE_AGE_MS) fail(code);
  return at;
}

function assertEvidence(target, evidence, nowMs, { postflight = false } = {}) {
  const config = targetFor(target);
  if (evidence?.target !== target || evidence.databaseId !== config.databaseId) fail("EVIDENCE_TARGET_MISMATCH");
  if (!/^[a-f0-9]{40}$/.test(evidence.candidateSha ?? "")) fail("REVIEWED_CANDIDATE_SHA_REQUIRED");
  const observed = assertFresh(evidence.observedAt, nowMs, "FRESH_SNAPSHOT_REQUIRED");
  const disabled = Date.parse(evidence.producersDisabledAt);
  if (evidence.producersDisabled !== true || !Number.isFinite(disabled) || disabled > observed - GROK_MIN_DRAIN_MS) fail("PRODUCER_FREEZE_DRAIN_REQUIRED");
  const drain = evidence.drain;
  const drainedAt = assertFresh(drain?.observedAt, nowMs, "FRESH_DRAIN_REQUIRED");
  if (drain?.databaseId !== config.databaseId || drainedAt < disabled + GROK_MIN_DRAIN_MS || drainedAt > observed
    || !["activeExecutions", "queuedMessages", "inFlightMessages"].every(key => drain[key] === 0)) fail("ZERO_WORK_DRAIN_REQUIRED");
  const recovery = evidence.recovery;
  const capturedAt = assertFresh(recovery?.capturedAt, nowMs, "FRESH_RECOVERY_BOOKMARK_REQUIRED");
  if (recovery?.databaseId !== config.databaseId || (!postflight && capturedAt < drainedAt) || capturedAt > observed
    || typeof recovery.bookmark !== "string" || !/^[A-Za-z0-9:_-]{8,256}$/.test(recovery.bookmark)) fail("RECOVERY_BOOKMARK_TARGET_MISMATCH");
  if (!equal(evidence.reviewedMigrations, grokRecoveryManifest(target))) fail("REVIEWED_MIGRATION_HASH_MISMATCH");
  return { config, recovery };
}

export function createGrokRecoveryPlan({ target, evidence, nowMs = Date.now() }) {
  const { config, recovery } = assertEvidence(target, evidence, nowMs);
  const result = assertGrokRecoveryPreflight(target, evidence.snapshot);
  return {
    format: "grok-broadcast-recovery-plan-v1", target, database: config.database, databaseId: config.databaseId,
    candidateSha: evidence.candidateSha, createdAt: new Date(nowMs).toISOString(), evidenceSha256: sha256(canonical(evidence)),
    recoveryBookmark: recovery.bookmark, migrationsTable: "d1_migrations", ...result,
    requirements: ["Keep producers disabled and the queue drained through postflight.", "Revalidate fresh target-bound evidence immediately before applying.", "Apply only the generated directory; retain exact filenames and the regular ledger.", "Run assertGrokRecoveryPostflight against fresh readback before resuming producers."],
  };
}

/** Structural verification only; this pure API does not attest live provenance. */
export function assertGrokRecoveryPostflight(target, before, after) {
  assertGrokRecoveryPreflight(target, before);
  assertSnapshot(after);
  assertSchemaMatches(after, referenceSchema({ recovery: true, scale: true, cache: true }));
  const added = targetFor(target).migrations;
  const oldLedger = ledger(before), newLedger = ledger(after);
  if (newLedger.length !== oldLedger.length + added.length || oldLedger.some((row, index) => !equal(row, newLedger[index]))
    || !equal(newLedger.slice(oldLedger.length).map(row => row.name), added)) fail("LEDGER_NOT_PRESERVED");
  const changedSchema = new Set([RECIPIENTS, "grok_broadcast_recipients_pending", ...(target === "staging" ? [PREFERENCES] : [])]);
  for (const row of before.schema.filter(row => !changedSchema.has(row.name))) {
    if (!after.schema.some(candidate => equal(candidate, row))) fail("UNRELATED_SCHEMA_CHANGED");
  }
  const allowedNew = new Set(referenceSchema({ recovery: true, scale: true, cache: true }).map(row => row.name));
  if (after.schema.some(row => !allowedNew.has(row.name) && !before.schema.some(old => old.name === row.name))) fail("UNEXPECTED_SCHEMA_ADDED");
  for (const [name, table] of Object.entries(before.tables)) {
    if ([RECIPIENTS, "d1_migrations"].includes(name)) continue;
    const next = after.tables[name];
    if (!next) fail("EXISTING_TABLE_LOST");
    if (name === PREFERENCES && target === "staging") {
      const columns = table.columns.map(row => row.name);
      const projected = next.rows?.map(row => Object.fromEntries(columns.map(name => [name, row[name]])));
      const expectedColumns = [...table.columns, ...["grok_broadcast_enabled", "grok_broadcast_paused"].map((name, index) => ({ cid: table.columns.length + index, name, type: "INTEGER", notnull: 1, dflt_value: "0", pk: 0 }))];
      if (!projected || rowsDigest(projected) !== table.digest || !equal(next.columns, expectedColumns) || !equal(next.foreignKeys, table.foreignKeys)
        || next.rows.some(row => row.grok_broadcast_enabled !== 0 || row.grok_broadcast_paused !== 0)) fail("PREFERENCE_DATA_CHANGED");
    } else if (next.count !== table.count || next.digest !== table.digest || !equal(next.columns, table.columns) || !equal(next.foreignKeys, table.foreignKeys)) fail("EXISTING_DATA_CHANGED");
  }
  const expectedRecipients = (before.tables[RECIPIENTS]?.rows ?? []).map(row => ({
    ...row, confirmation_id: null,
  }));
  if (!after.tables[RECIPIENTS]?.rows || rowsDigest(after.tables[RECIPIENTS].rows) !== rowsDigest(expectedRecipients)) fail("RECIPIENT_DATA_CHANGED");
  if (target === "staging" && Object.entries(after.tables).some(([name, table]) => name.startsWith("grok_broadcast_") && table.count !== 0)) fail("UNEXPECTED_NEW_GROK_DATA");
  const pendingBefore = (before.tables[RECIPIENTS]?.rows ?? []).filter(row => row.state === "pending").length;
  const pendingAfter = after.tables[RECIPIENTS].rows.filter(row => row.state === "pending").length;
  if (pendingAfter !== pendingBefore) fail("RECIPIENT_STATE_REMAPPED");
  return { result: "schema-and-preservation-verified", target, migrationLedgerPreserved: true, existingDataPreserved: true, legacyPendingQuarantined: 0, recipientStatesPreserved: pendingAfter === pendingBefore };
}

export function assertGrokRecoveryPostflightEvidence({ target, before, after, plan, nowMs = Date.now() }) {
  const plannedAt = Date.parse(plan?.createdAt);
  if (!Number.isFinite(plannedAt) || plannedAt > nowMs) fail("REVIEWED_PLAN_REQUIRED");
  const reviewed = createGrokRecoveryPlan({ target, evidence: before, nowMs: plannedAt });
  for (const key of ["format", "target", "database", "databaseId", "candidateSha", "createdAt", "evidenceSha256", "recoveryBookmark", "migrationsTable", "migrations", "legacyPending"]) {
    if (!equal(plan[key], reviewed[key])) fail("REVIEWED_PLAN_EVIDENCE_MISMATCH");
  }
  assertEvidence(target, after, nowMs, { postflight: true });
  if (Date.parse(after.observedAt) < Date.parse(before.observedAt) || Date.parse(after.drain.observedAt) < Date.parse(before.observedAt)
    || after.candidateSha !== before.candidateSha || after.producersDisabledAt !== before.producersDisabledAt || !equal(after.recovery, before.recovery)) fail("POSTFLIGHT_EVIDENCE_NOT_LINKED");
  return { ...assertGrokRecoveryPostflight(target, before.snapshot, after.snapshot), candidateSha: after.candidateSha, evidenceScope: "offline-reviewed-evidence", postflightEvidenceSha256: sha256(canonical(after)) };
}

export function writeGrokRecoveryPlan(plan, directory) {
  const target = targetFor(plan?.target);
  if (plan.format !== "grok-broadcast-recovery-plan-v1" || plan.databaseId !== target.databaseId || plan.database !== target.database
    || !/^[a-f0-9]{40}$/.test(plan.candidateSha ?? "") || !equal(plan.migrations, grokRecoveryManifest(plan.target)) || plan.migrationsTable !== "d1_migrations") fail("PLAN_OR_SOURCE_CHANGED");
  const root = resolve(directory);
  mkdirSync(root); // Exclusive directory: never reuse a broad migration scope.
  mkdirSync(join(root, "migrations"));
  for (const migration of plan.migrations) {
    const sql = source(migration.name);
    if (sha256(sql) !== migration.sha256) fail("PLAN_OR_SOURCE_CHANGED");
    writeFileSync(join(root, "migrations", migration.name), sql, { flag: "wx" });
  }
  const configPath = join(root, "wrangler.json");
  writeFileSync(configPath, JSON.stringify({ account_id: ACCOUNT_ID, name: `grok-broadcast-recovery-${plan.target}`, compatibility_date: plan.createdAt.slice(0, 10), d1_databases: [{
    binding: "DB", database_name: target.database, database_id: target.databaseId, migrations_dir: "migrations", migrations_table: "d1_migrations",
  }] }, null, 2) + "\n", { flag: "wx" });
  const cli = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
  const commands = {
    list: [process.execPath, cli, "d1", "migrations", "list", target.database, "--remote", "--config", configPath],
    apply: [process.execPath, cli, "d1", "migrations", "apply", target.database, "--remote", "--config", configPath],
  };
  writeFileSync(join(root, "plan.json"), JSON.stringify({ ...plan, configPath, commands }, null, 2) + "\n", { flag: "wx" });
  return { directory: root, configPath, commands };
}

function main(args) {
  const [operation, target, ...paths] = args;
  if (operation === "manifest" && paths.length === 0) return console.log(JSON.stringify({ target, ...targetFor(target), migrations: grokRecoveryManifest(target) }, null, 2));
  if (operation === "plan" && paths.length === 2) {
    const evidence = JSON.parse(readFileSync(paths[0], "utf8"));
    const plan = createGrokRecoveryPlan({ target, evidence });
    return console.log(JSON.stringify({ ...plan, ...writeGrokRecoveryPlan(plan, paths[1]) }, null, 2));
  }
  if (operation === "postflight" && paths.length === 3) {
    const before = JSON.parse(readFileSync(paths[0], "utf8"));
    const after = JSON.parse(readFileSync(paths[1], "utf8"));
    const plan = JSON.parse(readFileSync(paths[2], "utf8"));
    return console.log(JSON.stringify(assertGrokRecoveryPostflightEvidence({ target, before, after, plan }), null, 2));
  }
  fail("USAGE: manifest <staging|production> | plan <target> <reviewed-evidence.json> <new-output-dir> | postflight <target> <before-evidence.json> <after-evidence.json> <plan.json>");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
