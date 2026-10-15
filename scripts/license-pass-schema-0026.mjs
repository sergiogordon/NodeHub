/**
 * Fail-closed, single-migration runner for License Pass schema 0026.
 *
 * `plan` (the default) reads only the pinned SQL file and never contacts D1.
 * `apply` is a separate, explicit command. It requires a clean reviewed source
 * snapshot, fresh License-Pass-only release and freeze receipts, and (for
 * production) a hash-pinned successful staging 0026 postflight receipt. It
 * creates an isolated Wrangler migration directory containing only 0026.
 *
 * This module never deploys a Worker, changes settings, or calls a provider.
 * Secret values are left to Wrangler's inherited environment and are never
 * read, printed, or copied into receipts.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const MIGRATION_NAME = "0026_license_pass_reservation_license_lookup.sql";
export const MIGRATION_SHA256 = "9498674f0da47a518ada10360ab0607ee3edcb5c9f5fad3939bafd697471bbce";
export const REQUIRED_PREDECESSOR = "0025_wallet_scoped_license_pass_inventory.sql";
export const PREDECESSOR_SHA256 = "e281fe10a9b79d53309f2a08682155e89530d06a34686688ce8b86ae9cde753a";
export const FREEZE_RECEIPT_PURPOSE = "independent-license-pass-freeze-verification";
export const ACCOUNT_ID = "02f254b7029867c10f7bd62a56ec8ecc";
export const TARGETS = Object.freeze({
  staging: Object.freeze({
    worker: "nodehub-staging", database: "nodehub-staging",
    databaseId: "167f457a-fded-49a3-94ab-2d5b00b95869", accountId: ACCOUNT_ID,
  }),
  production: Object.freeze({
    worker: "nodehub", database: "nodehub-production",
    databaseId: "a271f28f-f14a-4ad4-996a-5da42b46418f", accountId: ACCOUNT_ID,
  }),
});

export const PASS_TABLES = Object.freeze([
  "license_pass_definitions", "license_pass_pool", "license_pass_reservations",
  "license_pass_jobs", "license_pass_allocations",
]);

const REQUIRED_0025_COLUMN_NAMES = Object.freeze({
  license_pass_definitions: [
    "owner_subject_id", "owner_wallet_address", "scalable_mode", "explicit_opt_in",
    "inventory_limit", "group_overrides_json", "inventory_revision",
  ],
  license_pass_pool: ["owner_subject_id", "owner_wallet_address", "selected_group_id"],
  license_pass_reservations: [
    "owner_subject_id", "owner_wallet_address", "selected_group_id", "scalable_mode",
    "config_revision", "inventory_revision",
  ],
  license_pass_jobs: ["owner_subject_id", "owner_wallet_address"],
  license_pass_allocations: ["owner_subject_id", "owner_wallet_address"],
});

const REQUIRED_0025_OBJECTS = Object.freeze({
  license_pass_definitions_owner_pair_insert: { type: "trigger", table: "license_pass_definitions" },
  license_pass_definitions_owner_immutable: { type: "trigger", table: "license_pass_definitions" },
  license_pass_pool_owner_pair_insert: { type: "trigger", table: "license_pass_pool" },
  license_pass_pool_owner_match_insert: { type: "trigger", table: "license_pass_pool" },
  license_pass_pool_owner_match_update: { type: "trigger", table: "license_pass_pool" },
  license_pass_definitions_owner_pair_update: { type: "trigger", table: "license_pass_definitions" },
  license_pass_reservation_owner_pair_insert: { type: "trigger", table: "license_pass_reservations" },
  license_pass_reservation_scalable_binding_insert: { type: "trigger", table: "license_pass_reservations" },
  license_pass_reservation_scalable_binding_update: { type: "trigger", table: "license_pass_reservations" },
  license_pass_reservation_owner_match_insert: { type: "trigger", table: "license_pass_reservations" },
  license_pass_job_owner_match_insert: { type: "trigger", table: "license_pass_jobs" },
  license_pass_allocation_owner_match_insert: { type: "trigger", table: "license_pass_allocations" },
  license_pass_inventory_snapshots: { type: "table", table: "license_pass_inventory_snapshots" },
  license_pass_wallet_pool_facts: { type: "table", table: "license_pass_wallet_pool_facts" },
  license_pass_wallet_pool_snapshot: { type: "index", table: "license_pass_wallet_pool_facts" },
});

const INDEX_NAME = "license_pass_reservations_license";
const INDEX_TABLE = "license_pass_reservations";
const INDEX_COLUMNS = Object.freeze(["tenant_id", "license_id", "reservation_id"]);
const EXPECTED_INDEX_SQL = "CREATE INDEX IF NOT EXISTS license_pass_reservations_license ON license_pass_reservations (tenant_id, license_id, reservation_id)";
const ZERO_WORK_FIELDS = Object.freeze([
  "openPasses", "queuedJobs", "reservedReservations", "reservedPoolRows",
  "reservedAllocations", "ambiguousAllocations",
]);
const sha256 = value => createHash("sha256").update(value).digest("hex");
const stable = value => {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { $blob: Buffer.from(value).toString("base64") };
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  }
  return value;
};
const stableJson = value => JSON.stringify(stable(value));
const normalizeSql = value => String(value ?? "")
  .replace(/^\s*--[^\n]*/gm, "")
  .replace(/\bIF\s+NOT\s+EXISTS\b/gi, "")
  .replace(/\s+/g, " ")
  .replace(/;\s*$/, "")
  .trim()
  .toLowerCase();
function normalizeDdl(value) {
  const source = String(value ?? "");
  let result = "", pendingSpace = false, quote = null;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quote) {
      result += char;
      if (char === quote) {
        if (source[i + 1] === quote && (quote === "'" || quote === '"')) result += source[++i];
        else quote = null;
      }
      continue;
    }
    if (/\s/.test(char)) { pendingSpace = result.length > 0; continue; }
    if (pendingSpace) result += " ";
    pendingSpace = false;
    result += char;
    if (char === "'" || char === '"' || char === "`") quote = char;
    else if (char === "[") quote = "]";
  }
  return result.replace(/;\s*$/, "").trim();
}

export function readPinnedMigration() {
  return readFileSync(new URL(`../migrations/${MIGRATION_NAME}`, import.meta.url), "utf8");
}

export function readPinnedPredecessorMigration() {
  return readFileSync(new URL(`../migrations/${REQUIRED_PREDECESSOR}`, import.meta.url), "utf8");
}

export function assertPredecessorDigest(sql) {
  if (sha256(sql) !== PREDECESSOR_SHA256) throw new Error("LICENSE_PASS_0025_MIGRATION_DIGEST_MISMATCH");
  return true;
}

function findStatementEnd(sql, start, trigger = false) {
  if (trigger) {
    const match = /\bEND\s*;/ig;
    match.lastIndex = start;
    const found = match.exec(sql);
    return found ? match.lastIndex : -1;
  }
  let depth = 0, quote = null;
  for (let i = start; i < sql.length; i++) {
    const char = sql[i];
    if (quote) {
      if (char === quote) {
        if (sql[i + 1] === quote && (quote === "'" || quote === '"')) { i++; continue; }
        quote = null;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === "`") { quote = char; continue; }
    if (char === "[") { quote = "]"; continue; }
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === ";" && depth === 0) return i + 1;
  }
  return -1;
}

function extractCreateStatement(sql, name, type) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(`\\bCREATE\\s+${type}\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${escapedName}\\b`, "i");
  const match = matcher.exec(sql);
  if (!match) throw new Error("LICENSE_PASS_0026_PREDECESSOR_CONTRACT_INVALID");
  const end = findStatementEnd(sql, match.index, type === "TRIGGER");
  if (end < 0) throw new Error("LICENSE_PASS_0026_PREDECESSOR_CONTRACT_INVALID");
  return sql.slice(match.index, end).trim();
}

function firstIdentifier(definition) {
  const match = /^\s*(?:"((?:[^"]|"")+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*))/.exec(definition);
  return match?.[1]?.replace(/""/g, '"') ?? match?.[2] ?? match?.[3] ?? match?.[4] ?? null;
}

function createTableColumnDefinitions(createSql) {
  const open = createSql.indexOf("(");
  if (open < 0) throw new Error("LICENSE_PASS_0026_TABLE_DDL_INVALID");
  const definitions = [];
  let start = open + 1, depth = 1, quote = null, closed = false;
  for (let i = open + 1; i < createSql.length; i++) {
    const char = createSql[i];
    if (quote) {
      if (char === quote) {
        if (createSql[i + 1] === quote && (quote === "'" || quote === '"')) { i++; continue; }
        quote = null;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === "`") { quote = char; continue; }
    if (char === "[") { quote = "]"; continue; }
    if (char === "(") depth++;
    else if (char === ")") {
      depth--;
      if (depth === 0) {
        definitions.push(createSql.slice(start, i).trim());
        closed = true;
        break;
      }
    } else if (char === "," && depth === 1) {
      definitions.push(createSql.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (!closed) throw new Error("LICENSE_PASS_0026_TABLE_DDL_INVALID");
  const result = new Map();
  for (const definition of definitions) {
    const name = firstIdentifier(definition);
    if (!name || /^(?:CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN)$/i.test(name)) continue;
    if (result.has(name)) throw new Error("LICENSE_PASS_0026_TABLE_DDL_INVALID");
    result.set(name, normalizeDdl(definition));
  }
  return result;
}

function pinned0025Contract() {
  const sql = readPinnedPredecessorMigration();
  assertPredecessorDigest(sql);
  const columns = new Map(Object.keys(REQUIRED_0025_COLUMN_NAMES).map(table => [table, []]));
  const alterColumn = /^\s*ALTER\s+TABLE\s+([A-Za-z_][A-Za-z0-9_]*)\s+ADD\s+COLUMN\s+([A-Za-z_][A-Za-z0-9_]*)\s+([^;]+);\s*$/gim;
  for (const match of sql.matchAll(alterColumn)) {
    const [, table, name, tail] = match;
    if (!columns.has(table)) throw new Error("LICENSE_PASS_0026_PREDECESSOR_CONTRACT_INVALID");
    columns.get(table).push({ name, definition: normalizeDdl(`${name} ${tail}`) });
  }
  for (const [table, expectedNames] of Object.entries(REQUIRED_0025_COLUMN_NAMES)) {
    if (stableJson(columns.get(table).map(column => column.name)) !== stableJson(expectedNames)) {
      throw new Error("LICENSE_PASS_0026_PREDECESSOR_CONTRACT_INVALID");
    }
  }
  const objects = new Map();
  for (const [name, spec] of Object.entries(REQUIRED_0025_OBJECTS)) {
    const type = spec.type.toUpperCase();
    const statement = extractCreateStatement(sql, name, type);
    const binding = type === "TABLE" ? name : /\bON\s+([A-Za-z_][A-Za-z0-9_]*)\b/i.exec(statement)?.[1];
    if (binding !== spec.table) throw new Error("LICENSE_PASS_0026_PREDECESSOR_CONTRACT_INVALID");
    objects.set(name, { ...spec, sql: normalizeDdl(statement) });
  }
  return { columns, objects };
}

export function assertMigrationDigest(sql) {
  if (sha256(sql) !== MIGRATION_SHA256) throw new Error("LICENSE_PASS_0026_MIGRATION_DIGEST_MISMATCH");
  if (normalizeSql(sql) !== normalizeSql(EXPECTED_INDEX_SQL)) throw new Error("LICENSE_PASS_0026_MIGRATION_CONTRACT_MISMATCH");
  return true;
}

export function plan() {
  const sql = readPinnedMigration();
  assertMigrationDigest(sql);
  assertPredecessorDigest(readPinnedPredecessorMigration());
  pinned0025Contract();
  return {
    mode: "offline-plan-only",
    migration: MIGRATION_NAME,
    sha256: MIGRATION_SHA256,
    predecessor: REQUIRED_PREDECESSOR,
    predecessorSha256: PREDECESSOR_SHA256,
    index: { name: INDEX_NAME, table: INDEX_TABLE, columns: [...INDEX_COLUMNS] },
    targets: Object.fromEntries(Object.entries(TARGETS).map(([name, target]) => [name, { ...target }])),
    remoteCommandsRun: false,
    workerOrProviderWrites: false,
  };
}

export function assertTarget(targetName, confirmation = {}) {
  const target = TARGETS[targetName];
  if (!target) throw new Error("LICENSE_PASS_0026_TARGET_INVALID");
  if (confirmation.accountId !== target.accountId || confirmation.databaseId !== target.databaseId
    || confirmation.database !== target.database || confirmation.worker !== target.worker) {
    throw new Error("LICENSE_PASS_0026_TARGET_PIN_MISMATCH");
  }
  return target;
}

function assert0025Schema(tableColumns, schemaObjects, errorCode) {
  const contract = pinned0025Contract();
  const objectMap = new Map((schemaObjects ?? []).map(row => [row?.name, row]));
  if (objectMap.size !== (schemaObjects ?? []).length) throw new Error("LICENSE_PASS_0026_SCHEMA_OBJECTS_INVALID");
  for (const [table, expectedColumns] of contract.columns) {
    const columns = tableColumns?.[table];
    const expectedNames = expectedColumns.map(column => column.name);
    if (!Array.isArray(columns) || columns.length < expectedNames.length
      || stableJson(columns.slice(-expectedNames.length).map(column => column?.name)) !== stableJson(expectedNames)) {
      throw new Error(errorCode);
    }
    const tableObject = objectMap.get(table);
    if (tableObject?.type !== "table" || tableObject?.tbl_name !== table || typeof tableObject?.sql !== "string") {
      throw new Error(errorCode);
    }
    const actualDefinitions = createTableColumnDefinitions(tableObject.sql);
    for (const expected of expectedColumns) {
      if (actualDefinitions.get(expected.name) !== expected.definition) throw new Error(errorCode);
    }
  }
  for (const [name, expected] of contract.objects) {
    const actual = objectMap.get(name);
    if (actual?.type !== expected.type || actual?.tbl_name !== expected.table
      || normalizeDdl(actual?.sql) !== expected.sql) {
      throw new Error(errorCode);
    }
  }
}

function assertLedgerShape(ledger) {
  if (!Array.isArray(ledger) || ledger.length === 0
    || ledger.some((row, index) => !Number.isSafeInteger(row?.id) || row.id < 1
      || typeof row?.name !== "string"
      || (index > 0 && row.id <= ledger[index - 1].id))
    || new Set(ledger.map(row => row.name)).size !== ledger.length) {
    throw new Error("LICENSE_PASS_0026_LEDGER_INVALID");
  }
}

export function assert0025PresentAnd0026Pending({ ledger, tableColumns, schemaObjects }) {
  assertLedgerShape(ledger);
  const predecessorRows = ledger.filter(row => row.name === REQUIRED_PREDECESSOR);
  if (predecessorRows.length !== 1) throw new Error("LICENSE_PASS_0026_PREDECESSOR_LEDGER_MISSING");
  if (ledger.some(row => row.name === MIGRATION_NAME)) throw new Error("LICENSE_PASS_0026_ALREADY_APPLIED_REQUIRES_READBACK");
  if (ledger.at(-1)?.name !== REQUIRED_PREDECESSOR) throw new Error("LICENSE_PASS_0026_PREDECESSOR_NOT_LATEST");
  assert0025Schema(tableColumns, schemaObjects, "LICENSE_PASS_0026_PREDECESSOR_SCHEMA_MISSING");
  return true;
}

export function assert0025And0026Applied({ ledger, tableColumns, schemaObjects, indexColumns, requireLatest = false }) {
  assertLedgerShape(ledger);
  const predecessorIndex = ledger.findIndex(row => row.name === REQUIRED_PREDECESSOR);
  const migrationIndex = ledger.findIndex(row => row.name === MIGRATION_NAME);
  if (ledger.filter(row => row.name === REQUIRED_PREDECESSOR).length !== 1
    || ledger.filter(row => row.name === MIGRATION_NAME).length !== 1
    || migrationIndex !== predecessorIndex + 1
    || predecessorIndex < 0) {
    throw new Error("LICENSE_PASS_0026_STAGING_LEDGER_INVALID");
  }
  if (requireLatest === true && ledger.at(-1)?.name !== MIGRATION_NAME) {
    throw new Error("LICENSE_PASS_0026_STAGING_LEDGER_INVALID");
  }
  assert0025Schema(tableColumns, schemaObjects, "LICENSE_PASS_0026_STAGING_SCHEMA_INVALID");
  assertExactIndex(schemaObjects, indexColumns);
  return true;
}

const OWNER_BETA_LEDGER_MARKERS = Object.freeze([
  "0025_account_acceptance.sql",
  "0026_beta_workflow_tests.sql",
  "0027_account_acceptance_action.sql",
  "0028_owner_beta_executor_cutover.sql",
  "0029_owner_beta_schedules.sql",
  "0030_owner_beta_testing.sql",
]);

/**
 * Recognize a production-equivalent database that already applied wallet
 * inventory migrations under non-sequential ledger ids (for example 27 and 28).
 * Schema identity is authoritative; ledger tail position is not.
 */
export function recognizeProductionWalletInventoryMigrations({ ledger, tableColumns, schemaObjects, indexColumns }) {
  assert0025And0026Applied({ ledger, tableColumns, schemaObjects, indexColumns, requireLatest: false });
  const predecessor = ledger.find(row => row.name === REQUIRED_PREDECESSOR);
  const migration = ledger.find(row => row.name === MIGRATION_NAME);
  return Object.freeze({
    status: "recognized",
    predecessorId: predecessor?.id ?? null,
    migrationId: migration?.id ?? null,
    ledgerTail: ledger.at(-1)?.name ?? null,
  });
}

/**
 * Read-only diagnosis for staging databases whose private owner-beta history
 * diverges from the canonical wallet-inventory migration filenames.
 */
export function diagnoseStagingWalletInventoryMigration({ ledger, tableColumns, schemaObjects } = {}) {
  assertLedgerShape(ledger ?? []);
  const names = ledger.map(row => row.name);
  const hasWalletInventory = names.includes(REQUIRED_PREDECESSOR);
  const hasLookup = names.includes(MIGRATION_NAME);
  const betaHistory = OWNER_BETA_LEDGER_MARKERS.filter(name => names.includes(name));
  if (betaHistory.length > 0 && !hasWalletInventory) {
    return Object.freeze({
      status: "owner_beta_divergent",
      readOnly: true,
      betaMigrationsPresent: Object.freeze([...betaHistory]),
      walletInventoryMigration: REQUIRED_PREDECESSOR,
      lookupMigration: MIGRATION_NAME,
      message: "Staging ledger contains owner-beta private migrations without the canonical wallet-inventory migration; apply nothing from this runner until history is reconciled.",
    });
  }
  if (hasWalletInventory && hasLookup) {
    try {
      assert0025Schema(tableColumns, schemaObjects, "LICENSE_PASS_0026_STAGING_SCHEMA_INVALID");
      return Object.freeze({ status: "wallet_inventory_schema_present", readOnly: true, applyRecommended: false });
    } catch {
      return Object.freeze({ status: "wallet_inventory_ledger_without_schema", readOnly: true, applyRecommended: false });
    }
  }
  if (hasWalletInventory && !hasLookup) {
    try {
      assert0025Schema(tableColumns, schemaObjects, "LICENSE_PASS_0026_PREDECESSOR_SCHEMA_MISSING");
      return Object.freeze({ status: "wallet_inventory_pending_lookup", readOnly: false });
    } catch {
      return Object.freeze({ status: "wallet_inventory_ledger_schema_mismatch", readOnly: true, applyRecommended: false });
    }
  }
  return Object.freeze({ status: "wallet_inventory_not_started", readOnly: false });
}

function assertLiveLedgerMatchesReceipt(ledger, receipt, errorCode) {
  assertLedgerShape(ledger);
  const migrations = ledger.map(row => ({ id: row.id, name: row.name }));
  if (!receipt || receipt.ledgerRows !== ledger.length || receipt.ledgerRows !== receipt.ledgerMigrations?.length
    || stableJson(migrations) !== stableJson(receipt.ledgerMigrations)
    || !validHex(receipt.ledgerSha256) || sha256(stableJson(ledger)) !== receipt.ledgerSha256
    || !validHex(receipt.ledgerMigrationsSha256)
    || sha256(stableJson(migrations)) !== receipt.ledgerMigrationsSha256) {
    throw new Error(errorCode);
  }
  return true;
}

export function assertLiveStagingLedgerMatchesReceipt(ledger, receipt) {
  return assertLiveLedgerMatchesReceipt(ledger, receipt, "LICENSE_PASS_0026_STAGING_LIVE_LEDGER_MISMATCH");
}

export function assertLiveProductionLedgerMatchesProduction0025Receipt(ledger, production0025Receipt) {
  return assertLiveLedgerMatchesReceipt(ledger, production0025Receipt, "LICENSE_PASS_0026_PRODUCTION_LEDGER_NOT_AT_PRODUCTION_0025_SNAPSHOT");
}

export function assertIndexAbsent(schemaObjects) {
  const collisions = (schemaObjects ?? []).filter(row => row?.name === INDEX_NAME);
  if (!collisions.length) return true;
  if (collisions.length === 1 && collisions[0]?.type === "index"
    && collisions[0]?.tbl_name === INDEX_TABLE
    && normalizeSql(collisions[0]?.sql) === normalizeSql(EXPECTED_INDEX_SQL)) {
    throw new Error("LICENSE_PASS_0026_INDEX_PREEXISTS_WITHOUT_LEDGER");
  }
  throw new Error("LICENSE_PASS_0026_INDEX_NAME_COLLISION");
}

export function assertExactIndex(schemaObjects, indexColumns) {
  const matches = (schemaObjects ?? []).filter(row => row?.name === INDEX_NAME);
  if (matches.length !== 1 || matches[0]?.type !== "index" || matches[0]?.tbl_name !== INDEX_TABLE
    || normalizeSql(matches[0]?.sql) !== normalizeSql(EXPECTED_INDEX_SQL)
    || !Array.isArray(indexColumns) || stableJson(indexColumns) !== stableJson(INDEX_COLUMNS)) {
    throw new Error("LICENSE_PASS_0026_INDEX_POSTFLIGHT_INVALID");
  }
  return true;
}

export function assertNoWalletPassWork(counts) {
  if (!counts || ZERO_WORK_FIELDS.some(field => !Number.isSafeInteger(counts[field]) || counts[field] < 0)) {
    throw new Error("LICENSE_PASS_0026_WORK_COUNTS_INVALID");
  }
  if (ZERO_WORK_FIELDS.some(field => counts[field] !== 0)) throw new Error("LICENSE_PASS_0026_UNRESOLVED_WORK_PRESENT");
  return true;
}

export function digestPassRows(rows, columns) {
  if (!Array.isArray(rows) || !Array.isArray(columns)
    || columns.some(column => !/^[a-z][a-z0-9_]*$/.test(column))) {
    throw new Error("LICENSE_PASS_0026_DATA_SNAPSHOT_INVALID");
  }
  const canonicalRows = rows
    .map(row => Object.fromEntries(columns.map(column => [column, stable(row[column])])))
    .map(stableJson)
    .sort();
  return sha256(JSON.stringify(canonicalRows));
}

export function assertDataUnchanged(before, after) {
  if (!before || !after || stableJson(before) !== stableJson(after)) {
    throw new Error("LICENSE_PASS_0026_DATA_CHANGED");
  }
  return true;
}

export function assertWorkUnchanged(before, after) {
  assertNoWalletPassWork(before);
  assertNoWalletPassWork(after);
  if (stableJson(before) !== stableJson(after)) throw new Error("LICENSE_PASS_0026_WORK_STATE_CHANGED");
  return true;
}

export function assertIntegrity({ quickCheck, foreignKeyCheck }) {
  if (!Array.isArray(quickCheck) || quickCheck.length !== 1 || quickCheck[0]?.quick_check !== "ok"
    || !Array.isArray(foreignKeyCheck) || foreignKeyCheck.length !== 0) {
    throw new Error("LICENSE_PASS_0026_DATABASE_INTEGRITY_FAILED");
  }
  return true;
}

export function assertLedgerAdvanced(before, after) {
  assertLedgerShape(before);
  assertLedgerShape(after);
  if (before.some(row => row.name === MIGRATION_NAME)) throw new Error("LICENSE_PASS_0026_ALREADY_APPLIED_REQUIRES_READBACK");
  if (after.length !== before.length + 1
    || after.filter(row => row.name === MIGRATION_NAME).length !== 1
    || after.at(-1)?.name !== MIGRATION_NAME) {
    throw new Error("LICENSE_PASS_0026_LEDGER_DELTA_INVALID");
  }
  const priorRowsAfter = after.filter(row => row.name !== MIGRATION_NAME);
  if (stableJson(priorRowsAfter) !== stableJson(before)) {
    throw new Error("LICENSE_PASS_0026_PRIOR_LEDGER_CHANGED");
  }
  const beforeLastId = before.at(-1)?.id, afterLastId = after.at(-1)?.id;
  if (Number.isSafeInteger(beforeLastId) && Number.isSafeInteger(afterLastId) && afterLastId <= beforeLastId) {
    throw new Error("LICENSE_PASS_0026_LEDGER_DELTA_INVALID");
  }
  return true;
}

export function assertSchemaPostflight({ beforeObjects, afterObjects, beforeColumns, afterColumns, indexColumns }) {
  if (!Array.isArray(beforeObjects) || !Array.isArray(afterObjects)) throw new Error("LICENSE_PASS_0026_SCHEMA_OBJECTS_INVALID");
  const beforeByName = new Map(beforeObjects.map(row => [row?.name, row]));
  const afterByName = new Map(afterObjects.map(row => [row?.name, row]));
  if (beforeByName.size !== beforeObjects.length || afterByName.size !== afterObjects.length) {
    throw new Error("LICENSE_PASS_0026_SCHEMA_OBJECTS_INVALID");
  }
  for (const [name, before] of beforeByName) {
    const after = afterByName.get(name);
    if (!after || stableJson(before) !== stableJson(after)) throw new Error("LICENSE_PASS_0026_UNRELATED_SCHEMA_CHANGED");
  }
  const newNames = [...afterByName.keys()].filter(name => !beforeByName.has(name)).sort();
  if (stableJson(newNames) !== stableJson([INDEX_NAME])) throw new Error("LICENSE_PASS_0026_SCHEMA_DELTA_INVALID");
  if (stableJson(beforeColumns) !== stableJson(afterColumns)) throw new Error("LICENSE_PASS_0026_COLUMNS_CHANGED");
  assertExactIndex(afterObjects, indexColumns);
  return true;
}

function validHex(value, size = 64) { return typeof value === "string" && new RegExp(`^[0-9a-f]{${size}}$`).test(value); }
function freshTimestamp(value, nowMs, maxAgeMs) {
  const observed = Date.parse(value);
  return Number.isFinite(observed) && observed <= nowMs && nowMs - observed <= maxAgeMs;
}

export function assertReleaseReceipt(receipt, { targetName, reviewedHead, reviewedTree, nowMs = Date.now() }) {
  const target = assertTarget(targetName, receipt ?? {});
  if (receipt.target !== targetName || !freshTimestamp(receipt.observedAt, nowMs, 5 * 60_000)
    || receipt.schema !== 1 || receipt.migration !== MIGRATION_NAME || receipt.migrationSha256 !== MIGRATION_SHA256
    || receipt.reviewedHead !== reviewedHead || receipt.reviewedTree !== reviewedTree
    || receipt.sourceSha !== reviewedHead || receipt.sourceTree !== reviewedTree
    || !validHex(receipt.packageManifestSha256) || !validHex(receipt.versionMetadataSha256)
    || !validHex(receipt.secretBindingNamesSha256) || !validHex(receipt.serviceSettingsSha256)
    || !/^[0-9a-f-]{36}$/.test(receipt.activeVersionId ?? "") || receipt.activeTrafficPercent !== 100
    || receipt.licensePassIssuingOff !== true || receipt.licensePassWritesFrozen !== true
    || receipt.freezeScope !== "license-pass-only" || receipt.unrelatedWritesPreserved !== true) {
    throw new Error("LICENSE_PASS_0026_RELEASE_RECEIPT_INVALID");
  }
  return target;
}

export function assertFreezeReceipt(receipt, {
  releaseReceipt, releaseReceiptSha256, reviewedHead, reviewedTree, nowMs = Date.now(),
}) {
  if (receipt?.purpose !== FREEZE_RECEIPT_PURPOSE || receipt?.status !== "PASS"
    || receipt?.reviewStatus !== "INDEPENDENT_PASS" || !validHex(receipt?.reviewReportSha256)
    || receipt?.releaseReceiptSha256 !== releaseReceiptSha256
    || receipt?.target !== releaseReceipt?.target || receipt?.accountId !== releaseReceipt?.accountId
    || receipt?.database !== releaseReceipt?.database || receipt?.databaseId !== releaseReceipt?.databaseId
    || receipt?.worker !== releaseReceipt?.worker || receipt?.reviewedHead !== reviewedHead
    || receipt?.reviewedTree !== reviewedTree || receipt?.sourceSha !== releaseReceipt?.sourceSha
    || receipt?.sourceTree !== releaseReceipt?.sourceTree
    || receipt?.activeVersionId !== releaseReceipt?.activeVersionId || receipt?.activeTrafficPercent !== 100
    || receipt?.packageManifestSha256 !== releaseReceipt?.packageManifestSha256
    || receipt?.versionMetadataSha256 !== releaseReceipt?.versionMetadataSha256
    || receipt?.secretBindingNamesSha256 !== releaseReceipt?.secretBindingNamesSha256
    || receipt?.serviceSettingsSha256 !== releaseReceipt?.serviceSettingsSha256
    || receipt?.licensePassIssuingOff !== true || receipt?.licensePassWritesFrozen !== true
    || receipt?.freezeScope !== "license-pass-only" || receipt?.unrelatedWritesPreserved !== true
    || receipt?.workerDeploymentWindow !== "no-worker-deployments-until-postflight"
    || !freshTimestamp(receipt?.observedAt, nowMs, 5 * 60_000)) {
    throw new Error("LICENSE_PASS_0026_FREEZE_RECEIPT_INVALID");
  }
  return true;
}

export function assertProductionStagingReceipt(receipt, {
  reviewedHead, reviewedTree, sourceSha, sourceTree, nowMs = Date.now(),
}) {
  const target = TARGETS.staging;
  if (receipt?.schema !== 1 || receipt?.phase !== "post-apply"
    || receipt?.result !== "applied-postflight-pass-freeze-must-remain"
    || receipt?.target !== "staging" || receipt?.accountId !== target.accountId
    || receipt?.database !== target.database || receipt?.databaseId !== target.databaseId
    || receipt?.worker !== target.worker || receipt?.migration !== MIGRATION_NAME
    || receipt?.migrationSha256 !== MIGRATION_SHA256 || receipt?.reviewedHead !== reviewedHead
    || receipt?.reviewedTree !== reviewedTree || receipt?.sourceSha !== sourceSha
    || receipt?.sourceTree !== sourceTree || receipt?.sourceSha !== reviewedHead
    || receipt?.sourceTree !== reviewedTree || !validHex(receipt?.packageManifestSha256)
    || !validHex(receipt?.versionMetadataSha256) || !validHex(receipt?.secretBindingNamesSha256)
    || !validHex(receipt?.serviceSettingsSha256) || !validHex(receipt?.ledgerSha256)
    || !validHex(receipt?.ledgerMigrationsSha256)
    || !validHex(receipt?.preReceiptSha256)
    || receipt?.indexSqlSha256 !== sha256(normalizeSql(EXPECTED_INDEX_SQL))
    || !/^[0-9a-f-]{36}$/.test(receipt?.activeVersionId ?? "")
    || receipt?.activeTrafficPercent !== 100 || receipt?.licensePassIssuingOff !== true
    || receipt?.licensePassWritesFrozen !== true || receipt?.freezeScope !== "license-pass-only"
    || receipt?.unrelatedWritesPreserved !== true
    || receipt?.workerDeploymentWindow !== "no-worker-deployments-until-postflight"
    || !freshTimestamp(receipt?.observedAt, nowMs, 24 * 60 * 60_000)) {
    throw new Error("LICENSE_PASS_0026_STAGING_RECEIPT_INVALID");
  }
  assertNoWalletPassWork(receipt.workCounts);
  assertLedgerEvidence(receipt, [REQUIRED_PREDECESSOR, MIGRATION_NAME], "LICENSE_PASS_0026_STAGING_RECEIPT_INVALID");
  const passTables = receipt.passTables;
  if (!passTables || PASS_TABLES.some(table => !Number.isSafeInteger(passTables[table]?.count)
    || passTables[table].count < 0 || !validHex(passTables[table]?.digest))) {
    throw new Error("LICENSE_PASS_0026_STAGING_RECEIPT_INVALID");
  }
  return target;
}

function assert0025PostflightReceipt(receipt, {
  targetName, reviewedHead, reviewedTree, sourceSha, sourceTree,
  nowMs = Date.now(), errorCode,
}) {
  const target = TARGETS[targetName];
  if (receipt?.schema !== 1 || receipt?.phase !== "post-apply"
    || receipt?.result !== "applied-postflight-pass-freeze-must-remain"
    || receipt?.target !== targetName || receipt?.accountId !== target.accountId
    || receipt?.database !== target.database || receipt?.databaseId !== target.databaseId
    || receipt?.worker !== target.worker || receipt?.migration !== REQUIRED_PREDECESSOR
    || receipt?.migrationSha256 !== PREDECESSOR_SHA256 || receipt?.reviewedHead !== reviewedHead
    || receipt?.reviewedTree !== reviewedTree || receipt?.sourceSha !== sourceSha
    || receipt?.sourceTree !== sourceTree || receipt?.sourceSha !== reviewedHead
    || receipt?.sourceTree !== reviewedTree || !validHex(receipt?.packageManifestSha256)
    || !validHex(receipt?.versionMetadataSha256) || !validHex(receipt?.secretBindingNamesSha256)
    || !validHex(receipt?.serviceSettingsSha256) || !validHex(receipt?.ledgerSha256)
    || !validHex(receipt?.ledgerMigrationsSha256)
    || !validHex(receipt?.preReceiptSha256) || !validHex(receipt?.releaseReceiptSha256)
    || !validHex(receipt?.verifiedFreezeReceiptSha256)
    || !/^[0-9a-f-]{36}$/.test(receipt?.activeVersionId ?? "")
    || receipt?.activeTrafficPercent !== 100 || receipt?.licensePassIssuingOff !== true
    || receipt?.licensePassWritesFrozen !== true || receipt?.freezeScope !== "license-pass-only"
    || receipt?.unrelatedWritesPreserved !== true
    || receipt?.workerDeploymentWindow !== "no-worker-deployments-until-postflight"
    || !Number.isSafeInteger(receipt?.ledgerRows) || receipt.ledgerRows < 1
    || !freshTimestamp(receipt?.observedAt, nowMs, 24 * 60 * 60_000)) {
    throw new Error(errorCode);
  }
  assertLedgerEvidence(receipt, [REQUIRED_PREDECESSOR], errorCode);
  try { assertNoWalletPassWork(receipt.workCounts); } catch { throw new Error(errorCode); }
  const passTables = receipt.passTables;
  if (!passTables || PASS_TABLES.some(table => !Number.isSafeInteger(passTables[table]?.count)
    || passTables[table].count < 0 || !validHex(passTables[table]?.digest))) {
    throw new Error(errorCode);
  }
  return target;
}

export function assertProductionStaging0025Receipt(receipt, {
  reviewedHead, reviewedTree, sourceSha, sourceTree, nowMs = Date.now(),
}) {
  return assert0025PostflightReceipt(receipt, {
    targetName: "staging", reviewedHead, reviewedTree, sourceSha, sourceTree,
    nowMs, errorCode: "LICENSE_PASS_0025_STAGING_RECEIPT_INVALID",
  });
}

export function assertProduction0025Receipt(receipt, {
  reviewedHead, reviewedTree, sourceSha, sourceTree, nowMs = Date.now(),
}) {
  return assert0025PostflightReceipt(receipt, {
    targetName: "production", reviewedHead, reviewedTree, sourceSha, sourceTree,
    nowMs, errorCode: "LICENSE_PASS_0025_PRODUCTION_RECEIPT_INVALID",
  });
}

export function assert0025LedgerIdentitiesMatch(staging0025Receipt, production0025Receipt) {
  const errorCode = "LICENSE_PASS_0025_CROSS_TARGET_LEDGER_IDENTITIES_MISMATCH";
  assertLedgerEvidence(staging0025Receipt, [REQUIRED_PREDECESSOR], errorCode);
  assertLedgerEvidence(production0025Receipt, [REQUIRED_PREDECESSOR], errorCode);
  if (stableJson(staging0025Receipt.ledgerMigrations) !== stableJson(production0025Receipt.ledgerMigrations)) {
    throw new Error(errorCode);
  }
  return true;
}

export function assertStagingReceiptsConsistent(staging0025Receipt, staging0026Receipt) {
  const sharedFields = [
    "schema", "phase", "result", "target", "accountId", "database", "databaseId", "worker",
    "reviewedHead", "reviewedTree", "sourceSha", "sourceTree", "packageManifestSha256",
    "versionMetadataSha256", "secretBindingNamesSha256", "serviceSettingsSha256", "activeVersionId",
    "activeTrafficPercent", "licensePassIssuingOff", "licensePassWritesFrozen", "freezeScope",
    "unrelatedWritesPreserved", "workerDeploymentWindow",
  ];
  const observed0025 = Date.parse(staging0025Receipt?.observedAt);
  const observed0026 = Date.parse(staging0026Receipt?.observedAt);
  if (!staging0025Receipt || !staging0026Receipt
    || sharedFields.some(field => staging0025Receipt[field] !== staging0026Receipt[field])
    || stableJson(staging0025Receipt.workCounts) !== stableJson(staging0026Receipt.workCounts)
    || stableJson(staging0025Receipt.passTables) !== stableJson(staging0026Receipt.passTables)
    || !Array.isArray(staging0025Receipt.ledgerMigrations)
    || !Array.isArray(staging0026Receipt.ledgerMigrations)
    || !Number.isSafeInteger(staging0025Receipt.ledgerRows)
    || !Number.isSafeInteger(staging0026Receipt.ledgerRows)
    || staging0025Receipt.ledgerRows !== staging0025Receipt.ledgerMigrations.length
    || staging0026Receipt.ledgerRows !== staging0026Receipt.ledgerMigrations.length
    || staging0026Receipt.ledgerRows !== staging0025Receipt.ledgerRows + 1
    || stableJson(staging0026Receipt.ledgerMigrations.slice(0, -1)) !== stableJson(staging0025Receipt.ledgerMigrations)
    || staging0026Receipt.ledgerMigrations.at(-1)?.name !== MIGRATION_NAME
    || !Number.isFinite(observed0025) || !Number.isFinite(observed0026) || observed0025 > observed0026) {
    throw new Error("LICENSE_PASS_0026_STAGING_RECEIPTS_INCONSISTENT");
  }
  return true;
}

function assertLedgerEvidence(receipt, requiredTail, errorCode) {
  const migrations = receipt?.ledgerMigrations;
  if (!Array.isArray(migrations) || !Number.isSafeInteger(receipt?.ledgerRows)
    || receipt.ledgerRows !== migrations.length || migrations.length < requiredTail.length
    || migrations.some((row, index) => !Number.isSafeInteger(row?.id) || row.id < 1
      || typeof row?.name !== "string" || !row.name.endsWith(".sql")
      || (index > 0 && row.id <= migrations[index - 1].id))
    || new Set(migrations.map(row => row.name)).size !== migrations.length
    || new Set(migrations.map(row => row.id)).size !== migrations.length
    || stableJson(migrations.slice(-requiredTail.length).map(row => row.name)) !== stableJson(requiredTail)
    || (requiredTail.length === 1 && migrations.some(row => row.name === MIGRATION_NAME))
    || receipt.ledgerMigrationsSha256 !== sha256(stableJson(migrations))) {
    throw new Error(errorCode);
  }
}

function canonicalCandidate(path) {
  let cursor = resolve(path);
  const missing = [];
  while (true) {
    try {
      lstatSync(cursor);
      break;
    } catch (error) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
      const parent = dirname(cursor);
      if (parent === cursor) throw new Error("LICENSE_PASS_0026_RECEIPT_PATH_UNSAFE");
      missing.unshift(cursor.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
      cursor = parent;
    }
  }
  return resolve(realpathSync(cursor), ...missing);
}

export function isOutsideRepository(path, repoRoot) {
  try {
    if (typeof path !== "string" || !isAbsolute(path) || typeof repoRoot !== "string" || !isAbsolute(repoRoot)) return false;
    const realRoot = realpathSync(repoRoot);
    const realCandidate = canonicalCandidate(path);
    const rel = relative(realRoot, realCandidate);
    return rel !== "" && (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
  } catch {
    return false;
  }
}

export function parseReceiptBytes(bytes) {
  try { return JSON.parse(Buffer.from(bytes).toString("utf8")); } catch { throw new Error("LICENSE_PASS_0026_RECEIPT_UNREADABLE"); }
}

function assertExternalConfirmedPath(path, confirmation, repoRoot) {
  if (typeof path !== "string" || !isAbsolute(path) || path !== confirmation || !isOutsideRepository(path, repoRoot)) {
    throw new Error("LICENSE_PASS_0026_RECEIPT_PATH_UNSAFE");
  }
}

export function assertApplyAuthorization({ env, targetName, head, tree, repoRoot, nowMs = Date.now() }) {
  const prefix = "LICENSE_PASS_WALLET_SCHEMA_0026_";
  const releasePath = env?.[`${prefix}RELEASE_RECEIPT`];
  const freezePath = env?.[`${prefix}FREEZE_RECEIPT`];
  if (env?.[`${prefix}APPLY_APPROVED`] !== "1" || env?.[`${prefix}TARGET`] !== targetName
    || env?.[`${prefix}ACCOUNT_ID`] !== ACCOUNT_ID || env?.[`${prefix}REVIEWED_HEAD`] !== head
    || env?.[`${prefix}REVIEWED_TREE`] !== tree) throw new Error("LICENSE_PASS_0026_ACTION_TIME_APPROVAL_REQUIRED");
  assertExternalConfirmedPath(releasePath, env?.[`${prefix}RELEASE_RECEIPT_CONFIRM`], repoRoot);
  assertExternalConfirmedPath(freezePath, env?.[`${prefix}FREEZE_RECEIPT_CONFIRM`], repoRoot);
  const releaseSha = env?.[`${prefix}RELEASE_RECEIPT_SHA256`];
  const freezeSha = env?.[`${prefix}FREEZE_RECEIPT_SHA256`];
  if (!validHex(releaseSha) || releaseSha !== env?.[`${prefix}RELEASE_RECEIPT_SHA256_CONFIRM`]
    || !validHex(freezeSha) || freezeSha !== env?.[`${prefix}FREEZE_RECEIPT_SHA256_CONFIRM`]) {
    throw new Error("LICENSE_PASS_0026_ACTION_TIME_APPROVAL_REQUIRED");
  }
  const releaseBytes = readFileSync(releasePath);
  if (sha256(releaseBytes) !== releaseSha) throw new Error("LICENSE_PASS_0026_RELEASE_RECEIPT_HASH_MISMATCH");
  const releaseReceipt = parseReceiptBytes(releaseBytes);
  const target = assertReleaseReceipt(releaseReceipt, { targetName, reviewedHead: head, reviewedTree: tree, nowMs });
  const freezeBytes = readFileSync(freezePath);
  if (sha256(freezeBytes) !== freezeSha) throw new Error("LICENSE_PASS_0026_FREEZE_RECEIPT_HASH_MISMATCH");
  const freezeReceipt = parseReceiptBytes(freezeBytes);
  assertFreezeReceipt(freezeReceipt, {
    releaseReceipt, releaseReceiptSha256: releaseSha, reviewedHead: head, reviewedTree: tree, nowMs,
  });

  let stagingReceipt = null;
  let stagingReceiptSha256 = null;
  let staging0025Receipt = null;
  let staging0025ReceiptSha256 = null;
  let production0025Receipt = null;
  let production0025ReceiptSha256 = null;
  if (targetName === "production") {
    const stagePath = env?.[`${prefix}STAGING_0025_RECEIPT`];
    assertExternalConfirmedPath(stagePath, env?.[`${prefix}STAGING_0025_RECEIPT_CONFIRM`], repoRoot);
    staging0025ReceiptSha256 = env?.[`${prefix}STAGING_0025_RECEIPT_SHA256`];
    if (!validHex(staging0025ReceiptSha256)
      || staging0025ReceiptSha256 !== env?.[`${prefix}STAGING_0025_RECEIPT_SHA256_CONFIRM`]) {
      throw new Error("LICENSE_PASS_0025_STAGING_RECEIPT_REQUIRED");
    }
    const stageBytes = readFileSync(stagePath);
    if (sha256(stageBytes) !== staging0025ReceiptSha256) throw new Error("LICENSE_PASS_0025_STAGING_RECEIPT_HASH_MISMATCH");
    staging0025Receipt = parseReceiptBytes(stageBytes);
    assertProductionStaging0025Receipt(staging0025Receipt, {
      reviewedHead: head, reviewedTree: tree,
      sourceSha: releaseReceipt.sourceSha, sourceTree: releaseReceipt.sourceTree, nowMs,
    });

    const production0025Path = env?.[`${prefix}PRODUCTION_0025_RECEIPT`];
    if (typeof production0025Path !== "string" || !production0025Path) {
      throw new Error("LICENSE_PASS_0025_PRODUCTION_RECEIPT_REQUIRED");
    }
    assertExternalConfirmedPath(production0025Path, env?.[`${prefix}PRODUCTION_0025_RECEIPT_CONFIRM`], repoRoot);
    production0025ReceiptSha256 = env?.[`${prefix}PRODUCTION_0025_RECEIPT_SHA256`];
    if (!validHex(production0025ReceiptSha256)
      || production0025ReceiptSha256 !== env?.[`${prefix}PRODUCTION_0025_RECEIPT_SHA256_CONFIRM`]) {
      throw new Error("LICENSE_PASS_0025_PRODUCTION_RECEIPT_REQUIRED");
    }
    const production0025Bytes = readFileSync(production0025Path);
    if (sha256(production0025Bytes) !== production0025ReceiptSha256) {
      throw new Error("LICENSE_PASS_0025_PRODUCTION_RECEIPT_HASH_MISMATCH");
    }
    production0025Receipt = parseReceiptBytes(production0025Bytes);
    assertProduction0025Receipt(production0025Receipt, {
      reviewedHead: head, reviewedTree: tree,
      sourceSha: releaseReceipt.sourceSha, sourceTree: releaseReceipt.sourceTree, nowMs,
    });
    assert0025LedgerIdentitiesMatch(staging0025Receipt, production0025Receipt);

    const stagingPath = env?.[`${prefix}STAGING_0026_RECEIPT`];
    assertExternalConfirmedPath(stagingPath, env?.[`${prefix}STAGING_0026_RECEIPT_CONFIRM`], repoRoot);
    stagingReceiptSha256 = env?.[`${prefix}STAGING_0026_RECEIPT_SHA256`];
    if (!validHex(stagingReceiptSha256)
      || stagingReceiptSha256 !== env?.[`${prefix}STAGING_0026_RECEIPT_SHA256_CONFIRM`]) {
      throw new Error("LICENSE_PASS_0026_STAGING_RECEIPT_REQUIRED");
    }
    const stagingBytes = readFileSync(stagingPath);
    if (sha256(stagingBytes) !== stagingReceiptSha256) throw new Error("LICENSE_PASS_0026_STAGING_RECEIPT_HASH_MISMATCH");
    stagingReceipt = parseReceiptBytes(stagingBytes);
    assertProductionStagingReceipt(stagingReceipt, {
      reviewedHead: head, reviewedTree: tree,
      sourceSha: releaseReceipt.sourceSha, sourceTree: releaseReceipt.sourceTree, nowMs,
    });
    assertStagingReceiptsConsistent(staging0025Receipt, stagingReceipt);
  }

  const receiptDir = env?.[`${prefix}RECEIPT_DIR`];
  if (typeof receiptDir !== "string" || !isAbsolute(receiptDir) || !isOutsideRepository(receiptDir, repoRoot)) {
    throw new Error("LICENSE_PASS_0026_RECEIPT_PATH_UNSAFE");
  }
  return {
    target, releaseReceipt, releaseReceiptSha256: releaseSha,
    freezeReceipt, freezeReceiptSha256: freezeSha,
    staging0025Receipt, staging0025ReceiptSha256,
    production0025Receipt, production0025ReceiptSha256,
    stagingReceipt, stagingReceiptSha256, receiptDir,
  };
}

export function assertPreflight({
  ledger, tableColumns, schemaObjects, workCounts, quickCheck, foreignKeyCheck,
}) {
  assert0025PresentAnd0026Pending({ ledger, tableColumns, schemaObjects });
  assertIndexAbsent(schemaObjects);
  assertNoWalletPassWork(workCounts);
  assertIntegrity({ quickCheck, foreignKeyCheck });
  return true;
}

export function assertPostflight({
  beforeLedger, afterLedger, beforeObjects, afterObjects, beforeColumns, afterColumns,
  beforeIndexColumns, afterIndexColumns, beforeWorkCounts, afterWorkCounts,
  beforePassTables, afterPassTables, quickCheck, foreignKeyCheck,
}) {
  assertLedgerAdvanced(beforeLedger, afterLedger);
  assert0025And0026Applied({ ledger: afterLedger, tableColumns: afterColumns, schemaObjects: afterObjects, indexColumns: afterIndexColumns });
  assertSchemaPostflight({ beforeObjects, afterObjects, beforeColumns, afterColumns, indexColumns: afterIndexColumns });
  if (beforeIndexColumns.length !== 0) throw new Error("LICENSE_PASS_0026_INDEX_PREEXISTED_DURING_PREFLIGHT");
  assertWorkUnchanged(beforeWorkCounts, afterWorkCounts);
  assertDataUnchanged(beforePassTables, afterPassTables);
  assertIntegrity({ quickCheck, foreignKeyCheck });
  return true;
}

function rows(query, sql) {
  const result = query(sql);
  if (!Array.isArray(result)) throw new Error("LICENSE_PASS_0026_QUERY_RESULT_INVALID");
  return result;
}

function readLedger(query) {
  const result = rows(query, "SELECT * FROM d1_migrations ORDER BY id");
  assertLedgerShape(result);
  return result;
}

function readTableColumns(query) {
  return Object.fromEntries(PASS_TABLES.map(table => {
    const columns = rows(query, `PRAGMA table_info(${table})`);
    if (!columns.length || columns.some(column => !/^[a-z][a-z0-9_]*$/.test(column.name ?? ""))) {
      throw new Error("LICENSE_PASS_0026_BASE_TABLE_MISSING");
    }
    return [table, columns];
  }));
}

function readSchemaObjects(query) {
  const result = rows(query, "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name");
  if (result.some(row => typeof row?.name !== "string")) throw new Error("LICENSE_PASS_0026_SCHEMA_OBJECTS_INVALID");
  return result;
}

function readWorkCounts(query) {
  const count = sql => {
    const result = rows(query, sql);
    const value = result.length === 1 ? Number(result[0]?.count) : NaN;
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("LICENSE_PASS_0026_WORK_COUNTS_INVALID");
    return value;
  };
  return {
    openPasses: count("SELECT COUNT(*) AS count FROM license_pass_definitions WHERE state = 'open'"),
    queuedJobs: count("SELECT COUNT(*) AS count FROM license_pass_jobs WHERE status = 'queued'"),
    reservedReservations: count("SELECT COUNT(*) AS count FROM license_pass_reservations WHERE state = 'reserved'"),
    reservedPoolRows: count("SELECT COUNT(*) AS count FROM license_pass_pool WHERE state = 'reserved'"),
    reservedAllocations: count("SELECT COUNT(*) AS count FROM license_pass_allocations WHERE state = 'reserved'"),
    ambiguousAllocations: count("SELECT COUNT(*) AS count FROM license_pass_allocations WHERE state = 'ambiguous'"),
  };
}

function readIntegrity(query) {
  return {
    quickCheck: rows(query, "PRAGMA quick_check"),
    foreignKeyCheck: rows(query, "PRAGMA foreign_key_check"),
  };
}

function readIndexColumns(query) {
  return rows(query, `PRAGMA index_info(${INDEX_NAME})`).map(row => row.name);
}

function readPassTableSnapshots(query, tableColumns) {
  return Object.fromEntries(PASS_TABLES.map(table => {
    const columns = tableColumns[table].map(row => row.name);
    const data = rows(query, `SELECT ${columns.join(",")} FROM ${table}`);
    return [table, { count: data.length, digest: digestPassRows(data, columns) }];
  }));
}

function checkD1(root, configPath, target, sql) {
  const output = wrangler(root, configPath, ["d1", "execute", target.database, "--remote", "--command", sql, "--json"]);
  let parsed;
  try { parsed = JSON.parse(output); } catch { throw new Error("LICENSE_PASS_0026_D1_RESPONSE_INVALID"); }
  if (!Array.isArray(parsed) || parsed.length !== 1 || parsed[0]?.success !== true || !Array.isArray(parsed[0]?.results)) {
    throw new Error("LICENSE_PASS_0026_D1_QUERY_FAILED");
  }
  return parsed[0].results;
}

export function buildWranglerCommand(root, configPath, args) {
  if (typeof root !== "string" || !isAbsolute(root) || typeof configPath !== "string" || !isAbsolute(configPath)
    || !Array.isArray(args) || args.some(argument => typeof argument !== "string")) {
    throw new Error("LICENSE_PASS_0026_WRANGLER_COMMAND_INVALID");
  }
  return {
    executable: process.execPath,
    args: [join(root, "node_modules", "wrangler", "bin", "wrangler.js"), ...args, "--config", configPath],
  };
}

function wrangler(root, configPath, args) {
  const command = buildWranglerCommand(root, configPath, args);
  try {
    return execFileSync(command.executable, command.args, {
      encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
    });
  } catch {
    // Wrangler output may contain account metadata. Never echo it or the
    // inherited credential environment into a terminal or receipt.
    throw new Error("LICENSE_PASS_0026_WRANGLER_FAILED");
  }
}

function writeReceiptExclusive(path, receipt, repoRoot) {
  if (!isAbsolute(path) || !isOutsideRepository(path, repoRoot)) throw new Error("LICENSE_PASS_0026_RECEIPT_PATH_UNSAFE");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (!isOutsideRepository(path, repoRoot)) throw new Error("LICENSE_PASS_0026_RECEIPT_PATH_UNSAFE");
  const bytes = `${JSON.stringify(receipt, null, 2)}\n`;
  try { writeFileSync(path, bytes, { flag: "wx", mode: 0o600 }); }
  catch { throw new Error("LICENSE_PASS_0026_RECEIPT_EXISTS_OR_UNWRITABLE"); }
  return sha256(bytes);
}

function createIsolatedMigrationDirectory(path, sql) {
  assertMigrationDigest(sql);
  mkdirSync(path, { recursive: false, mode: 0o700 });
  writeFileSync(join(path, MIGRATION_NAME), sql, { flag: "wx", mode: 0o600 });
  if (stableJson(readdirSync(path).sort()) !== stableJson([MIGRATION_NAME])) {
    throw new Error("LICENSE_PASS_0026_ISOLATED_DIRECTORY_INVALID");
  }
}

function createConfig(path, target, migrationDir) {
  const config = {
    name: `nodehub-license-pass-0026-${target.database}`,
    account_id: target.accountId,
    compatibility_date: "2026-09-14",
    d1_databases: [{ binding: "DB", database_name: target.database, database_id: target.databaseId, migrations_dir: migrationDir }],
  };
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return path;
}

function readRecoveryBookmark(root, configPath, target, freezeTimestamp) {
  const output = wrangler(root, configPath, ["d1", "time-travel", "info", target.database, "--timestamp", freezeTimestamp, "--json"]);
  let response;
  try { response = JSON.parse(output); } catch { throw new Error("LICENSE_PASS_0026_RECOVERY_RESPONSE_INVALID"); }
  const bookmark = response?.bookmark;
  if (typeof bookmark !== "string" || !/^[A-Za-z0-9:_-]{8,256}$/.test(bookmark)) {
    throw new Error("LICENSE_PASS_0026_RECOVERY_BOOKMARK_REQUIRED");
  }
  return bookmark;
}

function gitSnapshot() {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: root, encoding: "utf8" }).trim();
  const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: root, encoding: "utf8" }).trim();
  if (!/^[0-9a-f]{40}$/.test(head) || !/^[0-9a-f]{40}$/.test(tree) || status) {
    throw new Error("LICENSE_PASS_0026_SOURCE_SNAPSHOT_DIRTY");
  }
  return { root, head, tree };
}

function migrationActionReceipt({
  phase, result, targetName, target, authorization, head, tree, bookmark,
  ledgerRows, ledgerSha256, ledgerMigrations, workCounts, passTables, schemaObjects, preReceiptSha256,
}) {
  const release = authorization.releaseReceipt;
  const freeze = authorization.freezeReceipt;
  return {
    schema: 1, phase, result, target: targetName,
    accountId: target.accountId, database: target.database, databaseId: target.databaseId, worker: target.worker,
    migration: MIGRATION_NAME, migrationSha256: MIGRATION_SHA256,
    predecessor: REQUIRED_PREDECESSOR,
    reviewedHead: head, reviewedTree: tree, sourceSha: release.sourceSha, sourceTree: release.sourceTree,
    packageManifestSha256: release.packageManifestSha256,
    versionMetadataSha256: release.versionMetadataSha256,
    secretBindingNamesSha256: release.secretBindingNamesSha256,
    serviceSettingsSha256: release.serviceSettingsSha256,
    activeVersionId: release.activeVersionId, activeTrafficPercent: release.activeTrafficPercent,
    licensePassIssuingOff: release.licensePassIssuingOff,
    licensePassWritesFrozen: freeze.licensePassWritesFrozen,
    freezeScope: freeze.freezeScope, unrelatedWritesPreserved: freeze.unrelatedWritesPreserved,
    workerDeploymentWindow: freeze.workerDeploymentWindow,
    releaseReceiptSha256: authorization.releaseReceiptSha256,
    verifiedFreezeReceiptSha256: authorization.freezeReceiptSha256,
    recoveryBookmark: bookmark,
    ledgerRows, ledgerSha256,
    ledgerMigrations,
    ledgerMigrationsSha256: sha256(stableJson(ledgerMigrations)),
    workCounts,
    passTables,
    schemaObjectsSha256: sha256(stableJson(schemaObjects)),
    indexSqlSha256: sha256(normalizeSql(EXPECTED_INDEX_SQL)),
    preReceiptSha256: preReceiptSha256 ?? null,
    observedAt: new Date().toISOString(),
  };
}

async function applyTarget({ root, targetName, target, head, tree, authorization }) {
  const sql = readPinnedMigration();
  assertMigrationDigest(sql);
  const temp = mkdtempSync(join(tmpdir(), "nodehub-license-pass-0026-"));
  const migrationDir = join(temp, "migrations");
  const targetConfigPath = join(temp, "wrangler-target.json");
  try {
    createIsolatedMigrationDirectory(migrationDir, sql);
    createConfig(targetConfigPath, target, migrationDir);
    const queryTarget = statement => checkD1(root, targetConfigPath, target, statement);

    // Production re-reads staging D1 immediately before touching its own
    // target. The receipt alone is not treated as proof that staging still has
    // both reviewed migrations and the exact index.
    if (targetName === "production") {
      const staging = TARGETS.staging;
      const stageConfigPath = join(temp, "wrangler-staging.json");
      createConfig(stageConfigPath, staging, migrationDir);
      const queryStage = statement => checkD1(root, stageConfigPath, staging, statement);
      const stagingLedger = readLedger(queryStage);
      assertLiveStagingLedgerMatchesReceipt(stagingLedger, authorization.stagingReceipt);
      assert0025And0026Applied({
        ledger: stagingLedger, tableColumns: readTableColumns(queryStage),
        schemaObjects: readSchemaObjects(queryStage), indexColumns: readIndexColumns(queryStage),
      });
    }

    const ledgerBefore = readLedger(queryTarget);
    if (targetName === "production") {
      assertLiveProductionLedgerMatchesProduction0025Receipt(ledgerBefore, authorization.production0025Receipt);
    }
    const columnsBefore = readTableColumns(queryTarget);
    const objectsBefore = readSchemaObjects(queryTarget);
    const workBefore = readWorkCounts(queryTarget);
    const integrityBefore = readIntegrity(queryTarget);
    const passTablesBefore = readPassTableSnapshots(queryTarget, columnsBefore);
    const indexColumnsBefore = rows(queryTarget, `PRAGMA index_info(${INDEX_NAME})`).map(row => row.name);
    assertPreflight({
      ledger: ledgerBefore, tableColumns: columnsBefore, schemaObjects: objectsBefore,
      workCounts: workBefore, ...integrityBefore,
    });
    if (indexColumnsBefore.length !== 0) throw new Error("LICENSE_PASS_0026_INDEX_PREEXISTED_WITHOUT_SCHEMA_OBJECT");

    const freezeTimestamp = authorization.freezeReceipt.observedAt;
    if (!freshTimestamp(freezeTimestamp, Date.now(), 5 * 60_000)) throw new Error("LICENSE_PASS_0026_FREEZE_RECEIPT_STALE");
    const bookmark = readRecoveryBookmark(root, targetConfigPath, target, freezeTimestamp);
    const ledgerBeforeSha256 = sha256(stableJson(ledgerBefore));
    const preReceipt = migrationActionReceipt({
      phase: "pre-apply", result: "preflight-complete-do-not-remove-freeze",
      targetName, target, authorization, head, tree, bookmark,
      ledgerRows: ledgerBefore.length, ledgerSha256: ledgerBeforeSha256,
      ledgerMigrations: ledgerBefore.map(row => ({ id: row.id, name: row.name })),
      workCounts: workBefore, passTables: passTablesBefore, schemaObjects: objectsBefore,
    });
    const receiptPrefix = `${targetName}-${head}-${MIGRATION_NAME.replace(/\.sql$/, "")}`;
    const prePath = join(authorization.receiptDir, `${receiptPrefix}.pre.json`);
    const postPath = join(authorization.receiptDir, `${receiptPrefix}.post.json`);
    if (existsSync(prePath) || existsSync(postPath)) throw new Error("LICENSE_PASS_0026_RECEIPT_EXISTS_OR_UNWRITABLE");
    const preReceiptSha256 = writeReceiptExclusive(prePath, preReceipt, root);

    // This isolated config has exactly one allow-listed SQL file, the fixed
    // 0026 migration. Wrangler alone records the new ledger entry.
    wrangler(root, targetConfigPath, ["d1", "migrations", "apply", target.database, "--remote"]);

    const ledgerAfter = readLedger(queryTarget);
    const columnsAfter = readTableColumns(queryTarget);
    const objectsAfter = readSchemaObjects(queryTarget);
    const workAfter = readWorkCounts(queryTarget);
    const integrityAfter = readIntegrity(queryTarget);
    const passTablesAfter = readPassTableSnapshots(queryTarget, columnsAfter);
    const indexColumnsAfter = readIndexColumns(queryTarget);
    assertPostflight({
      beforeLedger: ledgerBefore, afterLedger: ledgerAfter,
      beforeObjects: objectsBefore, afterObjects: objectsAfter,
      beforeColumns: columnsBefore, afterColumns: columnsAfter,
      beforeIndexColumns: indexColumnsBefore, afterIndexColumns: indexColumnsAfter,
      beforeWorkCounts: workBefore, afterWorkCounts: workAfter,
      beforePassTables: passTablesBefore, afterPassTables: passTablesAfter,
      ...integrityAfter,
    });
    const postReceipt = migrationActionReceipt({
      phase: "post-apply", result: "applied-postflight-pass-freeze-must-remain",
      targetName, target, authorization, head, tree, bookmark,
      ledgerRows: ledgerAfter.length, ledgerSha256: sha256(stableJson(ledgerAfter)),
      ledgerMigrations: ledgerAfter.map(row => ({ id: row.id, name: row.name })),
      workCounts: workAfter, passTables: passTablesAfter, schemaObjects: objectsAfter,
      preReceiptSha256,
    });
    const postReceiptSha256 = writeReceiptExclusive(postPath, postReceipt, root);
    console.log(JSON.stringify({
      target: targetName, databaseId: target.databaseId, migration: MIGRATION_NAME,
      migrationSha256: MIGRATION_SHA256, result: postReceipt.result,
      preReceiptPath: prePath, postReceiptPath: postPath, postReceiptSha256,
      remoteCommandsRun: true, workerOrProviderWrites: false,
    }));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function printPlan() {
  console.log(JSON.stringify(plan()));
}

async function main() {
  const operation = process.argv[2] ?? "plan";
  if (operation === "plan") return printPlan();
  if (operation !== "apply") throw new Error("LICENSE_PASS_0026_OPERATION_INVALID");
  const snapshot = gitSnapshot();
  const targetName = process.env.LICENSE_PASS_WALLET_SCHEMA_0026_TARGET;
  const target = assertTarget(targetName, {
    accountId: process.env.LICENSE_PASS_WALLET_SCHEMA_0026_ACCOUNT_ID,
    databaseId: TARGETS[targetName]?.databaseId,
    database: TARGETS[targetName]?.database,
    worker: TARGETS[targetName]?.worker,
  });
  const authorization = assertApplyAuthorization({
    env: process.env, targetName, head: snapshot.head, tree: snapshot.tree, repoRoot: snapshot.root,
  });
  await applyTarget({ ...snapshot, targetName, target, head: snapshot.head, tree: snapshot.tree, authorization });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
