/**
 * Offline-prepared, target-pinned application procedure for wallet inventory
 * migration 0025. This file does not execute during import. `plan` is the only
 * command that is safe without the action-time release receipt and D1 access.
 *
 * Applying 0025 remains a separately authorized action: it needs D1 Read for
 * pre/postflight, D1 Edit for the one isolated migration, a frozen Worker
 * receipt, and a recovery bookmark. This command never deploys a Worker or
 * changes non-License-Pass settings.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const WALLET_SCHEMA_MIGRATION = "0025_wallet_scoped_license_pass_inventory.sql";
export const WALLET_SCHEMA_MIGRATION_SHA256 = "e281fe10a9b79d53309f2a08682155e89530d06a34686688ce8b86ae9cde753a";
export const WALLET_SCHEMA_NEXT_MIGRATION = "0026_license_pass_reservation_license_lookup.sql";
export const WALLET_SCHEMA_FREEZE_RECEIPT_PURPOSE = "independent-license-pass-freeze-verification";
export const WALLET_SCHEMA_ACCOUNT_ID = "02f254b7029867c10f7bd62a56ec8ecc";
export const WALLET_SCHEMA_TARGETS = Object.freeze({
  staging: Object.freeze({ worker: "nodehub-staging", database: "nodehub-staging", databaseId: "167f457a-fded-49a3-94ab-2d5b00b95869", accountId: WALLET_SCHEMA_ACCOUNT_ID }),
  production: Object.freeze({ worker: "nodehub", database: "nodehub-production", databaseId: "a271f28f-f14a-4ad4-996a-5da42b46418f", accountId: WALLET_SCHEMA_ACCOUNT_ID }),
});

const PASS_TABLES = Object.freeze([
  "license_pass_definitions", "license_pass_pool", "license_pass_reservations",
  "license_pass_jobs", "license_pass_allocations",
]);
const ADDED_COLUMNS = Object.freeze({
  license_pass_definitions: [
    ["owner_subject_id", "TEXT", 0, null], ["owner_wallet_address", "TEXT", 0, null],
    ["scalable_mode", "INTEGER", 1, "0"], ["explicit_opt_in", "INTEGER", 1, "0"],
    ["inventory_limit", "INTEGER", 1, "1000"], ["group_overrides_json", "TEXT", 1, "'[]'"],
    ["inventory_revision", "INTEGER", 1, "1"],
  ],
  license_pass_pool: [["owner_subject_id", "TEXT", 0, null], ["owner_wallet_address", "TEXT", 0, null], ["selected_group_id", "TEXT", 0, null]],
  license_pass_reservations: [
    ["owner_subject_id", "TEXT", 0, null], ["owner_wallet_address", "TEXT", 0, null],
    ["selected_group_id", "TEXT", 0, null], ["scalable_mode", "INTEGER", 1, "0"],
    ["config_revision", "INTEGER", 0, null], ["inventory_revision", "INTEGER", 0, null],
  ],
  license_pass_jobs: [["owner_subject_id", "TEXT", 0, null], ["owner_wallet_address", "TEXT", 0, null]],
  license_pass_allocations: [["owner_subject_id", "TEXT", 0, null], ["owner_wallet_address", "TEXT", 0, null]],
});
const EXPECTED_NEW_OBJECTS = Object.freeze([
  "license_pass_definitions_owner_pair_insert", "license_pass_definitions_owner_immutable",
  "license_pass_pool_owner_pair_insert", "license_pass_pool_owner_match_insert", "license_pass_pool_owner_match_update",
  "license_pass_definitions_owner_pair_update", "license_pass_reservation_owner_pair_insert",
  "license_pass_reservation_scalable_binding_insert", "license_pass_reservation_scalable_binding_update",
  "license_pass_reservation_owner_match_insert", "license_pass_job_owner_match_insert",
  "license_pass_allocation_owner_match_insert", "license_pass_inventory_snapshots",
  "license_pass_wallet_pool_facts", "license_pass_wallet_pool_snapshot",
]);
const ALTERED_TABLES = new Set(PASS_TABLES);
const hash = value => createHash("sha256").update(value).digest("hex");
const stable = value => {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { $blob: Buffer.from(value).toString("base64") };
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
};
const stableJson = value => JSON.stringify(stable(value));
const normalizeSql = value => String(value ?? "").replace(/^\s*--[^\n]*/gm, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();
const migrationPath = () => new URL(`../migrations/${WALLET_SCHEMA_MIGRATION}`, import.meta.url);

export function assertWalletMigrationDigest(sql) {
  if (hash(sql) !== WALLET_SCHEMA_MIGRATION_SHA256) throw new Error("WALLET_SCHEMA_MIGRATION_HASH_MISMATCH");
}

function sqlStatements(sql) {
  const clean = sql.replace(/^\s*--[^\n]*/gm, "");
  const statements = [];
  let cursor = 0;
  while (cursor < clean.length) {
    while (/\s/.test(clean[cursor] ?? "")) cursor++;
    if (cursor >= clean.length) break;
    if (/^CREATE\s+TRIGGER\b/i.test(clean.slice(cursor))) {
      const trigger = /CREATE\s+TRIGGER\b[\s\S]*?\bEND\s*;/iy;
      trigger.lastIndex = cursor;
      const match = trigger.exec(clean);
      if (!match) throw new Error("WALLET_SCHEMA_MIGRATION_STATEMENT_INVALID");
      statements.push(match[0].replace(/;\s*$/, "").trim());
      cursor = trigger.lastIndex;
      continue;
    }
    const end = clean.indexOf(";", cursor);
    if (end < 0) throw new Error("WALLET_SCHEMA_MIGRATION_STATEMENT_INVALID");
    statements.push(clean.slice(cursor, end).trim());
    cursor = end + 1;
  }
  return statements.filter(Boolean);
}

export function migrationContract(sql) {
  assertWalletMigrationDigest(sql);
  const added = {};
  const objects = [];
  for (const statement of sqlStatements(sql)) {
    const alter = statement.match(/^ALTER\s+TABLE\s+([a-z_]+)\s+ADD\s+COLUMN\s+([a-z_]+)\s+([\s\S]+)$/i);
    if (alter) {
      const [, table, column, declaration] = alter;
      (added[table] ??= []).push({ name: column, declaration: `${column} ${declaration}` });
      continue;
    }
    const create = statement.match(/^CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX|TRIGGER)\s+([a-z_]+)/i);
    if (create) objects.push({ type: create[1].toLowerCase(), name: create[2], sql: statement });
    else throw new Error("WALLET_SCHEMA_MIGRATION_STATEMENT_UNEXPECTED");
  }
  const columnCount = Object.values(added).reduce((sum, columns) => sum + columns.length, 0);
  if (columnCount !== 20 || JSON.stringify(Object.fromEntries(Object.entries(added).map(([table, columns]) => [table, columns.map(({ name }) => name)])))
    !== JSON.stringify(Object.fromEntries(Object.entries(ADDED_COLUMNS).map(([table, columns]) => [table, columns.map(([name]) => name)])))) {
    throw new Error("WALLET_SCHEMA_COLUMN_CONTRACT_MISMATCH");
  }
  const names = objects.map(value => value.name).sort();
  if (objects.length !== 15 || JSON.stringify(names) !== JSON.stringify([...EXPECTED_NEW_OBJECTS].sort())) throw new Error("WALLET_SCHEMA_OBJECT_CONTRACT_MISMATCH");
  return { added, objects, columnCount, triggerCount: objects.filter(value => value.type === "trigger").length, tableCount: objects.filter(value => value.type === "table").length, indexCount: objects.filter(value => value.type === "index").length };
}

export function assertWalletSchemaTarget(targetName, confirmation = {}) {
  const target = WALLET_SCHEMA_TARGETS[targetName];
  if (!target) throw new Error("WALLET_SCHEMA_TARGET_INVALID");
  if (confirmation.accountId !== target.accountId || confirmation.databaseId !== target.databaseId
    || confirmation.database !== target.database || confirmation.worker !== target.worker) throw new Error("WALLET_SCHEMA_TARGET_PIN_MISMATCH");
  return target;
}

export function walletPassRowsDigest(rows, columns) {
  if (!Array.isArray(rows) || !Array.isArray(columns) || columns.some(column => !/^[a-z][a-z0-9_]*$/.test(column))) throw new Error("WALLET_SCHEMA_ROW_INPUT_INVALID");
  const normalized = rows.map(row => Object.fromEntries(columns.map(column => [column, stable(row[column])]))).map(stableJson).sort();
  return hash(JSON.stringify(normalized));
}

export function assertWalletLedgerAdvanced(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after) || before.some(row => typeof row?.name !== "string")
    || after.some(row => typeof row?.name !== "string") || before.length === 0
    || new Set(before.map(row => row.name)).size !== before.length || new Set(after.map(row => row.name)).size !== after.length
    || before.some(row => row.name === WALLET_SCHEMA_MIGRATION) || after.length !== before.length + 1
    || after.filter(row => row.name === WALLET_SCHEMA_MIGRATION).length !== 1
    || after.at(-1)?.name !== WALLET_SCHEMA_MIGRATION || after.some(row => row.name === WALLET_SCHEMA_NEXT_MIGRATION)) throw new Error("WALLET_SCHEMA_LEDGER_DELTA_INVALID");
  const afterByName = new Map(after.map(row => [row.name, row]));
  for (const row of before) if (stableJson(afterByName.get(row.name)) !== stableJson(row)) throw new Error("WALLET_SCHEMA_PRIOR_LEDGER_CHANGED");
}

export function walletSchemaLedgerMigrations(rows) {
  if (!Array.isArray(rows) || rows.length === 0
    || rows.some((row, index) => !Number.isSafeInteger(row?.id) || row.id < 1
      || typeof row?.name !== "string" || !row.name.endsWith(".sql")
      || (index > 0 && row.id <= rows[index - 1].id))
    || new Set(rows.map(row => row.name)).size !== rows.length
    || new Set(rows.map(row => row.id)).size !== rows.length) throw new Error("WALLET_SCHEMA_LEDGER_INVALID");
  return rows.map(({ id, name }) => ({ id, name }));
}

export function walletSchemaLedgerMigrationsSha256(rows) {
  return hash(stableJson(walletSchemaLedgerMigrations(rows)));
}

function sourceWalletMigrationNamesBefore0025() {
  const directory = fileURLToPath(new URL("../migrations/", import.meta.url));
  const names = readdirSync(directory).filter(name => name.endsWith(".sql")).sort();
  if (names.some(name => !/^\d{4}_.+\.sql$/.test(name))) throw new Error("WALLET_SCHEMA_MIGRATION_SEQUENCE_INVALID");
  // Two distinct checked-in migrations share the 0011 prefix, so migration
  // chronology must compare the exact filename sequence, not count prefixes.
  const prior = names.filter(name => Number(name.slice(0, 4)) < 25);
  if (!prior.length || Number(prior.at(-1).slice(0, 4)) !== 24) throw new Error("WALLET_SCHEMA_MIGRATION_SEQUENCE_INVALID");
  return prior;
}

export function assertWalletSchema0025PreflightLedger(rows) {
  const migrations = walletSchemaLedgerMigrations(rows);
  if (migrations.some(row => row.name === WALLET_SCHEMA_MIGRATION)) throw new Error("WALLET_SCHEMA_ALREADY_APPLIED_REQUIRES_READBACK");
  const expected = sourceWalletMigrationNamesBefore0025();
  if (JSON.stringify(migrations.map(row => row.name)) !== JSON.stringify(expected)) throw new Error("WALLET_SCHEMA_LEDGER_NOT_AT_0025_BOUNDARY");
  return migrations;
}

export function assertWalletSchema0025PostflightLedger(rows) {
  const migrations = walletSchemaLedgerMigrations(rows);
  if (migrations.at(-1)?.name !== WALLET_SCHEMA_MIGRATION || migrations.some(row => row.name === WALLET_SCHEMA_NEXT_MIGRATION)) {
    throw new Error("WALLET_SCHEMA_LEDGER_0025_POSTFLIGHT_INVALID");
  }
  const expected = [...sourceWalletMigrationNamesBefore0025(), WALLET_SCHEMA_MIGRATION];
  if (JSON.stringify(migrations.map(row => row.name)) !== JSON.stringify(expected)) throw new Error("WALLET_SCHEMA_LEDGER_0025_POSTFLIGHT_INVALID");
  return migrations;
}

export function assertWalletSchemaStagingLedgerMatchesReceipt(rows, receipt) {
  let liveLedger, receiptLedger;
  try {
    liveLedger = assertWalletSchema0025PostflightLedger(rows);
    receiptLedger = assertWalletSchemaReceiptLedgerEvidence(receipt);
  } catch {
    throw new Error("WALLET_SCHEMA_STAGING_DATABASE_NOT_READY");
  }
  if (stableJson(liveLedger) !== stableJson(receiptLedger)
    || hash(stableJson(liveLedger)) !== receipt.ledgerMigrationsSha256) throw new Error("WALLET_SCHEMA_STAGING_DATABASE_NOT_READY");
  return true;
}

export function assertNoWalletPassWork(counts) {
  const expected = ["openPasses", "queuedJobs", "reservedReservations", "reservedPoolRows", "reservedAllocations", "ambiguousAllocations"];
  if (!counts || expected.some(key => !Number.isSafeInteger(counts[key]) || counts[key] < 0)) throw new Error("WALLET_SCHEMA_WORK_COUNTS_INVALID");
  if (expected.some(key => counts[key] !== 0)) throw new Error("WALLET_SCHEMA_UNRESOLVED_WORK_PRESENT");
  return true;
}

export function assertWalletPassReleaseReceipt(receipt, { targetName, reviewedHead, reviewedTree, nowMs = Date.now() }) {
  const target = assertWalletSchemaTarget(targetName, receipt ?? {});
  const observedAt = Date.parse(receipt?.observedAt);
  if (receipt.target !== targetName || !Number.isFinite(observedAt) || observedAt > nowMs || nowMs - observedAt > 5 * 60_000
    || receipt.schema !== 1 || receipt.migration !== WALLET_SCHEMA_MIGRATION || receipt.migrationSha256 !== WALLET_SCHEMA_MIGRATION_SHA256
    || receipt.reviewedHead !== reviewedHead || receipt.reviewedTree !== reviewedTree
    || receipt.sourceSha !== reviewedHead || receipt.sourceTree !== reviewedTree
    || !/^[0-9a-f]{64}$/.test(receipt.packageManifestSha256 ?? "")
    || !/^[0-9a-f]{64}$/.test(receipt.versionMetadataSha256 ?? "")
    || !/^[0-9a-f]{64}$/.test(receipt.secretBindingNamesSha256 ?? "")
    || !/^[0-9a-f-]{36}$/.test(receipt.activeVersionId ?? "") || receipt.activeTrafficPercent !== 100
    || receipt.licensePassIssuingOff !== true || receipt.licensePassWritesFrozen !== true
    || receipt.freezeScope !== "license-pass-only" || receipt.unrelatedWritesPreserved !== true
    || !/^[0-9a-f]{64}$/.test(receipt.serviceSettingsSha256 ?? "")) throw new Error("WALLET_SCHEMA_RELEASE_RECEIPT_INVALID");
  return target;
}

export function assertWalletSchemaFreezeVerificationReceipt(receipt, { releaseReceipt, releaseReceiptSha256, reviewedHead, reviewedTree, nowMs = Date.now() }) {
  const observedAt = Date.parse(receipt?.observedAt);
  if (receipt?.purpose !== WALLET_SCHEMA_FREEZE_RECEIPT_PURPOSE || receipt?.status !== "PASS"
    || receipt?.reviewStatus !== "INDEPENDENT_PASS" || !/^[0-9a-f]{64}$/.test(receipt?.reviewReportSha256 ?? "")
    || receipt?.releaseReceiptSha256 !== releaseReceiptSha256 || receipt?.target !== releaseReceipt?.target
    || receipt?.accountId !== releaseReceipt?.accountId || receipt?.database !== releaseReceipt?.database
    || receipt?.databaseId !== releaseReceipt?.databaseId || receipt?.worker !== releaseReceipt?.worker
    || receipt?.reviewedHead !== reviewedHead || receipt?.reviewedTree !== reviewedTree
    || receipt?.sourceSha !== releaseReceipt?.sourceSha || receipt?.sourceTree !== releaseReceipt?.sourceTree
    || receipt?.activeVersionId !== releaseReceipt?.activeVersionId || receipt?.activeTrafficPercent !== 100
    || receipt?.packageManifestSha256 !== releaseReceipt?.packageManifestSha256
    || receipt?.versionMetadataSha256 !== releaseReceipt?.versionMetadataSha256
    || receipt?.secretBindingNamesSha256 !== releaseReceipt?.secretBindingNamesSha256
    || receipt?.serviceSettingsSha256 !== releaseReceipt?.serviceSettingsSha256
    || receipt?.licensePassIssuingOff !== true || receipt?.licensePassWritesFrozen !== true
    || receipt?.freezeScope !== "license-pass-only" || receipt?.unrelatedWritesPreserved !== true
    || receipt?.workerDeploymentWindow !== "no-worker-deployments-until-postflight"
    || !Number.isFinite(observedAt) || observedAt > nowMs || nowMs - observedAt > 5 * 60_000) {
    throw new Error("WALLET_SCHEMA_VERIFIED_FREEZE_RECEIPT_INVALID");
  }
  return true;
}

export function walletSchemaRecoveryFreezeTimestamp(freezeReceipt) {
  if (typeof freezeReceipt?.observedAt !== "string" || !Number.isFinite(Date.parse(freezeReceipt.observedAt))) {
    throw new Error("WALLET_SCHEMA_VERIFIED_FREEZE_RECEIPT_INVALID");
  }
  return freezeReceipt.observedAt;
}

function normalizeRows(rows) {
  if (!Array.isArray(rows)) throw new Error("WALLET_SCHEMA_QUERY_RESULT_INVALID");
  return rows.map(row => stable(row));
}

export function assertWalletSchemaDelta({ beforeObjects, afterObjects, beforeColumns, afterColumns, contract }) {
  const beforeByName = new Map(beforeObjects.map(row => [row.name, row]));
  const afterByName = new Map(afterObjects.map(row => [row.name, row]));
  if (beforeByName.size !== beforeObjects.length || afterByName.size !== afterObjects.length) throw new Error("WALLET_SCHEMA_OBJECTS_INVALID");
  const existingNames = [...beforeByName.keys()].sort();
  if (existingNames.some(name => !afterByName.has(name))) throw new Error("WALLET_SCHEMA_EXISTING_OBJECT_DROPPED");
  const expectedByName = new Map(contract.objects.map(row => [row.name, row]));
  const actualNewNames = [...afterByName.keys()].filter(name => !beforeByName.has(name)).sort();
  if (JSON.stringify(actualNewNames) !== JSON.stringify([...expectedByName.keys()].sort())) throw new Error("WALLET_SCHEMA_NEW_OBJECT_SET_MISMATCH");
  for (const object of contract.objects) {
    const actual = afterByName.get(object.name);
    if (!actual || actual.type !== object.type || normalizeSql(actual.sql) !== normalizeSql(object.sql)) throw new Error("WALLET_SCHEMA_NEW_OBJECT_SQL_MISMATCH");
  }
  for (const name of existingNames) {
    const before = beforeByName.get(name), after = afterByName.get(name);
    if (ALTERED_TABLES.has(name) && before.type === "table") continue;
    if (stableJson(before) !== stableJson(after)) throw new Error("WALLET_SCHEMA_UNRELATED_OBJECT_CHANGED");
  }
  for (const [table, declarations] of Object.entries(contract.added)) {
    const before = beforeColumns[table], after = afterColumns[table];
    if (!Array.isArray(before) || !Array.isArray(after) || after.length !== before.length + declarations.length
      || stableJson(after.slice(0, before.length)) !== stableJson(before)) throw new Error("WALLET_SCHEMA_COLUMN_DELTA_MISMATCH");
    for (let index = 0; index < declarations.length; index++) {
      const expectedName = declarations[index].name, [name, type, notnull, defaultValue] = ADDED_COLUMNS[table][index];
      const actual = after[before.length + index];
      if (actual.name !== name || actual.name !== expectedName || String(actual.type).toUpperCase() !== type
        || Number(actual.notnull) !== notnull || (actual.dflt_value === null ? null : String(actual.dflt_value)) !== defaultValue) throw new Error("WALLET_SCHEMA_COLUMN_CONTRACT_MISMATCH");
    }
    let stripped = normalizeSql(afterByName.get(table)?.sql);
    for (const { declaration } of declarations) {
      const addition = normalizeSql(declaration);
      const marker = `, ${addition}`;
      const position = stripped.lastIndexOf(marker);
      if (position < 0 || position + marker.length > stripped.length - 1) throw new Error("WALLET_SCHEMA_COLUMN_SQL_MISMATCH");
      stripped = `${stripped.slice(0, position)}${stripped.slice(position + marker.length)}`;
    }
    if (stripped !== normalizeSql(beforeByName.get(table)?.sql)) throw new Error("WALLET_SCHEMA_BASE_TABLE_CHANGED");
  }
}

function queryD1(configPath, target, sql) {
  const output = wrangler(configPath, ["d1", "execute", target.database, "--remote", "--command", sql, "--json"]);
  let result;
  try { result = JSON.parse(output); } catch { throw new Error("WALLET_SCHEMA_D1_RESPONSE_INVALID"); }
  if (!Array.isArray(result) || result.length !== 1 || result[0]?.success !== true || !Array.isArray(result[0]?.results)) throw new Error("WALLET_SCHEMA_D1_QUERY_FAILED");
  return result[0].results;
}

function wrangler(configPath, args) {
  try {
    return execFileSync(process.execPath, [fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url)), ...args, "--config", configPath], {
      encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
    });
  } catch { throw new Error("WALLET_SCHEMA_WRANGLER_FAILED"); }
}

function passTablesSnapshot(query) {
  return Object.fromEntries(PASS_TABLES.map(table => {
    const columns = query(`PRAGMA table_info(${table})`);
    if (!columns.length || columns.some(row => !/^[a-z][a-z0-9_]*$/.test(row.name))) throw new Error("WALLET_SCHEMA_BASE_TABLE_MISSING");
    const names = columns.map(row => row.name);
    const rows = query(`SELECT ${names.join(",")} FROM ${table}`);
    return [table, { columns, count: rows.length, digest: walletPassRowsDigest(rows, names) }];
  }));
}

function passTableColumns(query) {
  return Object.fromEntries(PASS_TABLES.map(table => [table, query(`PRAGMA table_info(${table})`)]));
}

function schemaObjects(query) {
  return normalizeRows(query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"));
}

function assertPassRowsPreserved(query, before) {
  for (const [table, snapshot] of Object.entries(before)) {
    const columns = snapshot.columns.map(row => row.name);
    const rows = query(`SELECT ${columns.join(",")} FROM ${table}`);
    if (rows.length !== snapshot.count || walletPassRowsDigest(rows, columns) !== snapshot.digest) throw new Error("WALLET_SCHEMA_PASS_DATA_CHANGED");
  }
}

function checkIntegrity(query) {
  const quick = query("PRAGMA quick_check"), foreignKeys = query("PRAGMA foreign_key_check");
  if (quick.length !== 1 || quick[0]?.quick_check !== "ok" || foreignKeys.length !== 0) throw new Error("WALLET_SCHEMA_DATABASE_INTEGRITY_FAILED");
}

function count(query, sql) {
  const rows = query(sql);
  const value = rows?.length === 1 ? Number(rows[0]?.count) : NaN;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("WALLET_SCHEMA_COUNT_INVALID");
  return value;
}

function ledger(query) {
  const rows = normalizeRows(query("SELECT * FROM d1_migrations ORDER BY id"));
  if (!rows.length || rows.some(row => typeof row.name !== "string")) throw new Error("WALLET_SCHEMA_LEDGER_INVALID");
  return rows;
}

export function walletSchemaWorkCounts(query) {
  const counts = {
    openPasses: count(query, "SELECT COUNT(*) AS count FROM license_pass_definitions WHERE state = 'open'"),
    queuedJobs: count(query, "SELECT COUNT(*) AS count FROM license_pass_jobs WHERE status = 'queued'"),
    reservedReservations: count(query, "SELECT COUNT(*) AS count FROM license_pass_reservations WHERE state = 'reserved'"),
    reservedPoolRows: count(query, "SELECT COUNT(*) AS count FROM license_pass_pool WHERE state = 'reserved'"),
    reservedAllocations: count(query, "SELECT COUNT(*) AS count FROM license_pass_allocations WHERE state = 'reserved'"),
    ambiguousAllocations: count(query, "SELECT COUNT(*) AS count FROM license_pass_allocations WHERE state = 'ambiguous'"),
  };
  assertNoWalletPassWork(counts);
  return counts;
}

function isOutsideRepository(path) {
  try {
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
    const realRoot = realpathSync(root);
    let cursor = resolve(path);
    const missing = [];
    while (true) {
      try {
        lstatSync(cursor);
        break;
      } catch (error) {
        if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") return false;
        const parent = dirname(cursor);
        if (parent === cursor) return false;
        missing.unshift(cursor.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
        cursor = parent;
      }
    }
    // Canonicalize the nearest existing ancestor before appending missing path
    // components. This catches an external-looking receipt path whose parent
    // is a symlink into the checkout.
    const realCandidate = resolve(realpathSync(cursor), ...missing);
    const rel = relative(realRoot, realCandidate);
    return rel !== "" && (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
  } catch {
    return false;
  }
}

export function writeWalletSchemaReceiptExclusive(path, receipt) {
  if (typeof path !== "string" || !isAbsolute(path) || !isOutsideRepository(path)) throw new Error("WALLET_SCHEMA_RECEIPT_PATH_UNSAFE");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Recheck after creating parents so a symlinked path cannot redirect the
  // receipt into the repository between the initial validation and the write.
  if (!isOutsideRepository(path)) throw new Error("WALLET_SCHEMA_RECEIPT_PATH_UNSAFE");
  const bytes = `${JSON.stringify(receipt, null, 2)}\n`;
  try { writeFileSync(path, bytes, { flag: "wx", mode: 0o600 }); } catch { throw new Error("WALLET_SCHEMA_RECEIPT_EXISTS_OR_UNWRITABLE"); }
  return hash(bytes);
}

export function createIsolatedWalletMigrationDirectory(directory, sql) {
  const contract = migrationContract(sql);
  mkdirSync(directory, { recursive: false, mode: 0o700 });
  writeFileSync(join(directory, WALLET_SCHEMA_MIGRATION), sql, { flag: "wx", mode: 0o600 });
  const entries = readdirSync(directory).sort();
  if (JSON.stringify(entries) !== JSON.stringify([WALLET_SCHEMA_MIGRATION])) throw new Error("WALLET_SCHEMA_ISOLATED_DIR_INVALID");
  return { directory, entries, contract };
}

export function assertWalletSchemaApplyAuthorization({ env, targetName, head, tree, nowMs = Date.now() }) {
  const receiptPath = env?.LICENSE_PASS_WALLET_SCHEMA_RECEIPT;
  const freezeReceiptPath = env?.LICENSE_PASS_WALLET_SCHEMA_FREEZE_RECEIPT;
  if (env?.LICENSE_PASS_WALLET_SCHEMA_APPLY_APPROVED !== "1"
    || env?.LICENSE_PASS_WALLET_SCHEMA_TARGET !== targetName
    || env?.LICENSE_PASS_WALLET_SCHEMA_ACCOUNT_ID !== WALLET_SCHEMA_ACCOUNT_ID
    || env?.LICENSE_PASS_WALLET_SCHEMA_REVIEWED_HEAD !== head
    || env?.LICENSE_PASS_WALLET_SCHEMA_REVIEWED_TREE !== tree
    || typeof receiptPath !== "string" || !isAbsolute(receiptPath) || !isOutsideRepository(receiptPath)
    || receiptPath !== env?.LICENSE_PASS_WALLET_SCHEMA_RECEIPT_CONFIRM
    || !/^[0-9a-f]{64}$/.test(env?.LICENSE_PASS_WALLET_SCHEMA_RECEIPT_SHA256 ?? "")
    || env.LICENSE_PASS_WALLET_SCHEMA_RECEIPT_SHA256 !== env.LICENSE_PASS_WALLET_SCHEMA_RECEIPT_SHA256_CONFIRM
    || typeof freezeReceiptPath !== "string" || !isAbsolute(freezeReceiptPath) || !isOutsideRepository(freezeReceiptPath)
    || freezeReceiptPath !== env?.LICENSE_PASS_WALLET_SCHEMA_FREEZE_RECEIPT_CONFIRM
    || !/^[0-9a-f]{64}$/.test(env?.LICENSE_PASS_WALLET_SCHEMA_FREEZE_RECEIPT_SHA256 ?? "")
    || env.LICENSE_PASS_WALLET_SCHEMA_FREEZE_RECEIPT_SHA256 !== env.LICENSE_PASS_WALLET_SCHEMA_FREEZE_RECEIPT_SHA256_CONFIRM) {
    throw new Error("WALLET_SCHEMA_ACTION_TIME_APPROVAL_REQUIRED");
  }
  const receiptBytes = readFileSync(receiptPath);
  const receiptSha256 = hash(receiptBytes);
  if (receiptSha256 !== env.LICENSE_PASS_WALLET_SCHEMA_RECEIPT_SHA256) throw new Error("WALLET_SCHEMA_RELEASE_RECEIPT_HASH_MISMATCH");
  const receipt = JSON.parse(receiptBytes.toString("utf8"));
  const target = assertWalletPassReleaseReceipt(receipt, { targetName, reviewedHead: head, reviewedTree: tree, nowMs });
  const freezeReceiptBytes = readFileSync(freezeReceiptPath);
  if (hash(freezeReceiptBytes) !== env.LICENSE_PASS_WALLET_SCHEMA_FREEZE_RECEIPT_SHA256) throw new Error("WALLET_SCHEMA_FREEZE_RECEIPT_HASH_MISMATCH");
  const freezeReceipt = JSON.parse(freezeReceiptBytes.toString("utf8"));
  assertWalletSchemaFreezeVerificationReceipt(freezeReceipt, { releaseReceipt: receipt, releaseReceiptSha256: receiptSha256, reviewedHead: head, reviewedTree: tree, nowMs });
  return { target, receipt, freezeReceipt, receiptSha256, freezeReceiptSha256: hash(freezeReceiptBytes) };
}

export function assertWalletSchemaStagingReceipt(receipt, { reviewedHead, reviewedTree, sourceSha, sourceTree, nowMs = Date.now() }) {
  const target = assertWalletSchemaTarget("staging", receipt ?? {});
  const observedAt = Date.parse(receipt?.observedAt);
  let ledgerMigrations;
  try { ledgerMigrations = assertWalletSchemaReceiptLedgerEvidence(receipt); }
  catch { throw new Error("WALLET_SCHEMA_STAGING_RECEIPT_INVALID"); }
  if (receipt.target !== "staging" || !Number.isFinite(observedAt) || observedAt > nowMs || nowMs - observedAt > 24 * 60 * 60_000
    || receipt.schema !== 1 || receipt.phase !== "post-apply" || receipt.result !== "applied-postflight-pass-freeze-must-remain"
    || receipt.migration !== WALLET_SCHEMA_MIGRATION || receipt.migrationSha256 !== WALLET_SCHEMA_MIGRATION_SHA256
    || receipt.reviewedHead !== reviewedHead || receipt.reviewedTree !== reviewedTree
    || receipt.sourceSha !== sourceSha || receipt.sourceTree !== sourceTree
    || receipt.sourceSha !== reviewedHead || receipt.sourceTree !== reviewedTree
    || receipt.accountId !== target.accountId || receipt.databaseId !== target.databaseId
    || !/^[0-9a-f]{40}$/.test(receipt.sourceSha ?? "") || !/^[0-9a-f]{40}$/.test(receipt.sourceTree ?? "")
    || !/^[0-9a-f]{64}$/.test(receipt.packageManifestSha256 ?? "")
    || !/^[0-9a-f]{64}$/.test(receipt.versionMetadataSha256 ?? "")
    || !/^[0-9a-f]{64}$/.test(receipt.secretBindingNamesSha256 ?? "")
    || !/^[0-9a-f]{64}$/.test(receipt.serviceSettingsSha256 ?? "")
    || !/^[0-9a-f-]{36}$/.test(receipt.activeVersionId ?? "") || receipt.activeTrafficPercent !== 100
    || receipt.licensePassIssuingOff !== true || receipt.licensePassWritesFrozen !== true
    || receipt.freezeScope !== "license-pass-only" || receipt.unrelatedWritesPreserved !== true
    || !ledgerMigrations
    || receipt.workerDeploymentWindow !== "no-worker-deployments-until-postflight") throw new Error("WALLET_SCHEMA_STAGING_RECEIPT_INVALID");
  return target;
}

function assertWalletSchemaReceiptLedgerEvidence(receipt) {
  const rows = receipt?.ledgerMigrations;
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== "object"
    || JSON.stringify(Object.keys(row).sort()) !== JSON.stringify(["id", "name"]))) throw new Error("WALLET_SCHEMA_LEDGER_RECEIPT_INVALID");
  const migrations = assertWalletSchema0025PostflightLedger(rows);
  if (receipt.ledgerRows !== migrations.length
    || receipt.ledgerMigrationsSha256 !== hash(stableJson(migrations))) throw new Error("WALLET_SCHEMA_LEDGER_RECEIPT_INVALID");
  return migrations;
}

function assertGitSnapshot(head, tree) {
  const actualHead = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const actualTree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim();
  const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" }).trim();
  if (actualHead !== head || actualTree !== tree || status) throw new Error("WALLET_SCHEMA_SOURCE_SNAPSHOT_CHANGED");
}

function createD1OnlyConfig(path, target, migrationDir) {
  const config = {
    name: `nodehub-wallet-schema-${target.database}`,
    account_id: target.accountId,
    compatibility_date: "2026-09-14",
    d1_databases: [{ binding: "DB", database_name: target.database, database_id: target.databaseId, migrations_dir: migrationDir }],
  };
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return path;
}

function readRecoveryBookmark(configPath, target, freezeObservedAt) {
  const result = wrangler(configPath, ["d1", "time-travel", "info", target.database, "--timestamp", freezeObservedAt, "--json"]);
  let receipt;
  try { receipt = JSON.parse(result); } catch { throw new Error("WALLET_SCHEMA_RECOVERY_RESPONSE_INVALID"); }
  if (typeof receipt?.bookmark !== "string" || !/^[A-Za-z0-9:_-]{8,256}$/.test(receipt.bookmark)) throw new Error("WALLET_SCHEMA_RECOVERY_BOOKMARK_REQUIRED");
  return receipt.bookmark;
}

async function applyTarget(targetName, { env, head, tree }) {
  assertGitSnapshot(head, tree);
  const { target, receipt: releaseReceipt, freezeReceipt, receiptSha256, freezeReceiptSha256 } = assertWalletSchemaApplyAuthorization({ env, targetName, head, tree });
  assertWalletSchemaTarget(targetName, { accountId: target.accountId, databaseId: target.databaseId, database: target.database, worker: target.worker });
  let stagingReceipt = null;
  if (targetName === "production") {
    const stagingPath = env.LICENSE_PASS_WALLET_SCHEMA_STAGING_RECEIPT;
    if (typeof stagingPath !== "string" || !isAbsolute(stagingPath) || !isOutsideRepository(stagingPath)
      || !/^[0-9a-f]{64}$/.test(env.LICENSE_PASS_WALLET_SCHEMA_STAGING_RECEIPT_SHA256 ?? "")) throw new Error("WALLET_SCHEMA_STAGING_RECEIPT_REQUIRED");
    const stagingBytes = readFileSync(stagingPath);
    if (hash(stagingBytes) !== env.LICENSE_PASS_WALLET_SCHEMA_STAGING_RECEIPT_SHA256) throw new Error("WALLET_SCHEMA_STAGING_RECEIPT_HASH_MISMATCH");
    stagingReceipt = JSON.parse(stagingBytes.toString("utf8"));
    assertWalletSchemaStagingReceipt(stagingReceipt, {
      reviewedHead: head, reviewedTree: tree, sourceSha: releaseReceipt.sourceSha, sourceTree: releaseReceipt.sourceTree,
    });
  }
  const recoveryDir = resolve(env.LICENSE_PASS_WALLET_SCHEMA_RECEIPT_DIR ?? "");
  if (!env.LICENSE_PASS_WALLET_SCHEMA_RECEIPT_DIR || !isAbsolute(recoveryDir) || !isOutsideRepository(recoveryDir)) throw new Error("WALLET_SCHEMA_RECEIPT_PATH_UNSAFE");
  const prefix = `${targetName}-${head}-${WALLET_SCHEMA_MIGRATION.replace(/\.sql$/, "")}`;
  const preReceiptPath = join(recoveryDir, `${prefix}.pre.json`), postReceiptPath = join(recoveryDir, `${prefix}.post.json`);
  if (existsSync(preReceiptPath) || existsSync(postReceiptPath)) throw new Error("WALLET_SCHEMA_RECEIPT_EXISTS_OR_UNWRITABLE");
  const temp = mkdtempSync(join(tmpdir(), "nodehub-wallet-schema-"));
  try {
    const migrationSql = readFileSync(migrationPath(), "utf8");
    const contract = migrationContract(migrationSql);
    const migrationDir = join(temp, "migrations");
    createIsolatedWalletMigrationDirectory(migrationDir, migrationSql);
    const configPath = createD1OnlyConfig(join(temp, "wrangler.json"), target, migrationDir);
    const query = sql => queryD1(configPath, target, sql);
    if (stagingReceipt) {
      const stagingTarget = WALLET_SCHEMA_TARGETS.staging;
      const stagingConfigPath = createD1OnlyConfig(join(temp, "wrangler-staging.json"), stagingTarget, migrationDir);
      const stagedLedgerRows = queryD1(stagingConfigPath, stagingTarget, "SELECT id, name FROM d1_migrations ORDER BY id");
      assertWalletSchemaStagingLedgerMatchesReceipt(stagedLedgerRows, stagingReceipt);
    }
    const freezeObservedAt = walletSchemaRecoveryFreezeTimestamp(freezeReceipt);
    const bookmark = readRecoveryBookmark(configPath, target, freezeObservedAt);
    const beforeLedger = ledger(query);
    if (beforeLedger.some(row => row.name === WALLET_SCHEMA_MIGRATION)) throw new Error("WALLET_SCHEMA_ALREADY_APPLIED_REQUIRES_READBACK");
    const beforeLedgerMigrations = assertWalletSchema0025PreflightLedger(beforeLedger);
    const beforeCounts = walletSchemaWorkCounts(query);
    checkIntegrity(query);
    const beforeData = passTablesSnapshot(query);
    const beforeColumns = passTableColumns(query);
    const beforeObjects = schemaObjects(query);
    const preReceipt = {
      schema: 1, phase: "pre-apply", target: targetName, accountId: target.accountId, database: target.database, databaseId: target.databaseId,
      worker: target.worker, activeVersionId: releaseReceipt.activeVersionId, sourceSha: releaseReceipt.sourceSha,
      sourceTree: releaseReceipt.sourceTree, reviewedHead: head, reviewedTree: tree,
      packageManifestSha256: releaseReceipt.packageManifestSha256, versionMetadataSha256: releaseReceipt.versionMetadataSha256,
      secretBindingNamesSha256: releaseReceipt.secretBindingNamesSha256, serviceSettingsSha256: releaseReceipt.serviceSettingsSha256,
      activeTrafficPercent: releaseReceipt.activeTrafficPercent, licensePassIssuingOff: releaseReceipt.licensePassIssuingOff,
      licensePassWritesFrozen: releaseReceipt.licensePassWritesFrozen, freezeScope: freezeReceipt.freezeScope,
      unrelatedWritesPreserved: freezeReceipt.unrelatedWritesPreserved,
      workerDeploymentWindow: freezeReceipt.workerDeploymentWindow,
      migration: WALLET_SCHEMA_MIGRATION, migrationSha256: WALLET_SCHEMA_MIGRATION_SHA256,
      observedAt: new Date().toISOString(), recoveryBookmark: bookmark, releaseReceiptSha256: receiptSha256,
      verifiedFreezeReceiptSha256: freezeReceiptSha256,
      ledgerRows: beforeLedger.length, ledgerSha256: hash(stableJson(beforeLedger)),
      ledgerMigrations: beforeLedgerMigrations, ledgerMigrationsSha256: hash(stableJson(beforeLedgerMigrations)),
      passTables: Object.fromEntries(Object.entries(beforeData).map(([name, value]) => [name, { count: value.count, digest: value.digest }])),
      workCounts: beforeCounts, objectCount: beforeObjects.length, result: "preflight-complete-do-not-remove-freeze",
    };
    writeWalletSchemaReceiptExclusive(preReceiptPath, preReceipt);
    wrangler(configPath, ["d1", "migrations", "apply", target.database, "--remote"]);
    const afterLedger = ledger(query);
    assertWalletLedgerAdvanced(beforeLedger, afterLedger);
    const afterLedgerMigrations = assertWalletSchema0025PostflightLedger(afterLedger);
    const afterCounts = walletSchemaWorkCounts(query);
    if (stableJson(afterCounts) !== stableJson(beforeCounts)) throw new Error("WALLET_SCHEMA_WORK_STATE_CHANGED");
    const afterData = passTablesSnapshot(query);
    const afterColumns = passTableColumns(query);
    const afterObjects = schemaObjects(query);
    assertWalletSchemaDelta({ beforeObjects, afterObjects, beforeColumns, afterColumns, contract });
    assertPassRowsPreserved(query, beforeData);
    checkIntegrity(query);
    const postReceipt = {
      ...preReceipt, phase: "post-apply", observedAt: new Date().toISOString(),
      ledgerRows: afterLedger.length, ledgerSha256: hash(stableJson(afterLedger)),
      ledgerMigrations: afterLedgerMigrations, ledgerMigrationsSha256: hash(stableJson(afterLedgerMigrations)),
      passTables: Object.fromEntries(Object.entries(afterData).map(([name, value]) => [name, { count: value.count, digest: value.digest }])),
      objectCount: afterObjects.length, result: "applied-postflight-pass-freeze-must-remain",
      preReceiptSha256: hash(readFileSync(preReceiptPath)),
    };
    const postReceiptSha256 = writeWalletSchemaReceiptExclusive(postReceiptPath, postReceipt);
    console.log(JSON.stringify({ target: targetName, databaseId: target.databaseId, migration: WALLET_SCHEMA_MIGRATION, migrationSha256: WALLET_SCHEMA_MIGRATION_SHA256, result: postReceipt.result, preReceiptPath, postReceiptPath, postReceiptSha256 }));
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

function printPlan() {
  const sql = readFileSync(migrationPath(), "utf8"), contract = migrationContract(sql);
  console.log(JSON.stringify({
    mode: "offline-plan-only", migration: WALLET_SCHEMA_MIGRATION, sha256: WALLET_SCHEMA_MIGRATION_SHA256,
    columnsAdded: contract.columnCount, tablesAdded: contract.tableCount, triggersAdded: contract.triggerCount, indexesAdded: contract.indexCount,
    targets: Object.fromEntries(Object.entries(WALLET_SCHEMA_TARGETS).map(([name, value]) => [name, { worker: value.worker, database: value.database, databaseId: value.databaseId, accountId: value.accountId }])),
    remoteCommandsRun: false, workerOrProviderWrites: false,
  }));
}

async function main() {
  const operation = process.argv[2] ?? "plan";
  if (operation === "plan") return printPlan();
  if (operation !== "apply") throw new Error("WALLET_SCHEMA_OPERATION_INVALID");
  const targetName = process.env.LICENSE_PASS_WALLET_SCHEMA_TARGET;
  if (!WALLET_SCHEMA_TARGETS[targetName]) throw new Error("WALLET_SCHEMA_TARGET_INVALID");
  const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim();
  await applyTarget(targetName, { env: process.env, head, tree });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
