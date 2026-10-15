import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ACCOUNT_ID, FREEZE_RECEIPT_PURPOSE, MIGRATION_NAME, MIGRATION_SHA256, PREDECESSOR_SHA256,
  PASS_TABLES, REQUIRED_PREDECESSOR, TARGETS,
  assert0025And0026Applied, assert0025PresentAnd0026Pending, assertApplyAuthorization, assertDataUnchanged,
  recognizeProductionWalletInventoryMigrations, diagnoseStagingWalletInventoryMigration,
  assertFreezeReceipt, assertIndexAbsent, assertIntegrity,
  assertMigrationDigest, assertNoWalletPassWork,
  assertPostflight, assertPreflight, assertProduction0025Receipt, assertProductionStaging0025Receipt, assertProductionStagingReceipt,
  assertReleaseReceipt, assertStagingReceiptsConsistent, assertTarget, assertWorkUnchanged, digestPassRows, plan,
  assert0025LedgerIdentitiesMatch, assertLiveProductionLedgerMatchesProduction0025Receipt, assertLiveStagingLedgerMatchesReceipt,
  assertPredecessorDigest, buildWranglerCommand, parseReceiptBytes, readPinnedMigration,
  readPinnedPredecessorMigration,
} from "./license-pass-schema-0026.mjs";

const NOW = Date.parse("2026-10-15T12:00:00.000Z");
const HEAD = "a".repeat(40);
const TREE = "b".repeat(40);
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const migrationSql = readPinnedMigration();
const predecessorSql = readPinnedPredecessorMigration();
const hash = value => createHash("sha256").update(value).digest("hex");

function makeBaseDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at INTEGER NOT NULL);
    CREATE TABLE license_pass_definitions (
      tenant_id TEXT NOT NULL, widget_id TEXT NOT NULL, state TEXT NOT NULL,
      PRIMARY KEY (tenant_id, widget_id)
    );
    CREATE TABLE license_pass_pool (
      tenant_id TEXT NOT NULL, widget_id TEXT NOT NULL, license_id TEXT NOT NULL, state TEXT NOT NULL,
      PRIMARY KEY (tenant_id, widget_id, license_id)
    );
    CREATE TABLE license_pass_reservations (
      tenant_id TEXT NOT NULL, widget_id TEXT NOT NULL, reservation_id TEXT NOT NULL,
      license_id TEXT, state TEXT, PRIMARY KEY (tenant_id, reservation_id)
    );
    CREATE TABLE license_pass_jobs (
      tenant_id TEXT NOT NULL, job_id TEXT NOT NULL, reservation_id TEXT NOT NULL, status TEXT,
      PRIMARY KEY (tenant_id, job_id)
    );
    CREATE TABLE license_pass_allocations (
      tenant_id TEXT NOT NULL, reservation_id TEXT NOT NULL, state TEXT,
      PRIMARY KEY (tenant_id, reservation_id)
    );
  `);
  db.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)")
    .run("0001_init.sql", 1);
  db.exec(predecessorSql);
  db.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)")
    .run(REQUIRED_PREDECESSOR, 25);
  db.exec(`INSERT INTO license_pass_definitions
    (tenant_id,widget_id,state,owner_subject_id,owner_wallet_address,scalable_mode,explicit_opt_in,inventory_limit,group_overrides_json,inventory_revision)
    VALUES ('tenant-a','widget-a','closed','subject-a','0x${"1".repeat(40)}',0,0,1000,'[]',1)`);
  db.exec(`INSERT INTO license_pass_pool (tenant_id,widget_id,license_id,state,owner_subject_id,owner_wallet_address,selected_group_id)
    VALUES ('tenant-a','widget-a','license-a','assigned','subject-a','0x${"1".repeat(40)}',NULL)`);
  db.exec(`INSERT INTO license_pass_reservations
    (tenant_id,widget_id,reservation_id,license_id,state,owner_subject_id,owner_wallet_address,selected_group_id,scalable_mode,config_revision,inventory_revision)
    VALUES ('tenant-a','widget-a','reservation-a','license-a','issued','subject-a','0x${"1".repeat(40)}',NULL,1,1,1)`);
  db.exec(`INSERT INTO license_pass_jobs (tenant_id,job_id,reservation_id,status,owner_subject_id,owner_wallet_address)
    VALUES ('tenant-a','job-a','reservation-a','completed','subject-a','0x${"1".repeat(40)}')`);
  db.exec(`INSERT INTO license_pass_allocations (tenant_id,reservation_id,state,owner_subject_id,owner_wallet_address)
    VALUES ('tenant-a','reservation-a','issued','subject-a','0x${"1".repeat(40)}')`);
  return db;
}

function query(db, sql) { return db.prepare(sql).all(); }

function capture(db) {
  const tableColumns = Object.fromEntries(PASS_TABLES.map(table => [table, query(db, `PRAGMA table_info(${table})`)]));
  const schemaObjects = query(db, "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name");
  const ledger = query(db, "SELECT * FROM d1_migrations ORDER BY id");
  const workCounts = {
    openPasses: query(db, "SELECT COUNT(*) AS count FROM license_pass_definitions WHERE state='open'")[0].count,
    queuedJobs: query(db, "SELECT COUNT(*) AS count FROM license_pass_jobs WHERE status='queued'")[0].count,
    reservedReservations: query(db, "SELECT COUNT(*) AS count FROM license_pass_reservations WHERE state='reserved'")[0].count,
    reservedPoolRows: query(db, "SELECT COUNT(*) AS count FROM license_pass_pool WHERE state='reserved'")[0].count,
    reservedAllocations: query(db, "SELECT COUNT(*) AS count FROM license_pass_allocations WHERE state='reserved'")[0].count,
    ambiguousAllocations: query(db, "SELECT COUNT(*) AS count FROM license_pass_allocations WHERE state='ambiguous'")[0].count,
  };
  const passTables = Object.fromEntries(PASS_TABLES.map(table => {
    const columns = tableColumns[table].map(column => column.name);
    const rows = query(db, `SELECT ${columns.join(",")} FROM ${table}`);
    return [table, { count: rows.length, digest: digestPassRows(rows, columns) }];
  }));
  return {
    tableColumns, schemaObjects, ledger, workCounts, passTables,
    indexColumns: query(db, "PRAGMA index_info(license_pass_reservations_license)").map(row => row.name),
    quickCheck: query(db, "PRAGMA quick_check"),
    foreignKeyCheck: query(db, "PRAGMA foreign_key_check"),
  };
}

function createRelease(targetName = "production") {
  const target = TARGETS[targetName];
  return {
    schema: 1, target: targetName,
    accountId: target.accountId, database: target.database, databaseId: target.databaseId, worker: target.worker,
    migration: MIGRATION_NAME, migrationSha256: MIGRATION_SHA256,
    reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE,
    packageManifestSha256: HASH_A, versionMetadataSha256: HASH_B,
    secretBindingNamesSha256: "c".repeat(64), serviceSettingsSha256: "d".repeat(64),
    activeVersionId: "4cf0a0d8-02fb-42f8-9f6f-31bf9fdad315", activeTrafficPercent: 100,
    licensePassIssuingOff: true, licensePassWritesFrozen: true,
    freezeScope: "license-pass-only", unrelatedWritesPreserved: true,
    observedAt: new Date(NOW - 30_000).toISOString(),
  };
}

function createFreeze(release, releaseReceiptSha256 = HASH_A) {
  return {
    purpose: FREEZE_RECEIPT_PURPOSE, status: "PASS", reviewStatus: "INDEPENDENT_PASS",
    reviewReportSha256: HASH_B, releaseReceiptSha256,
    target: release.target, accountId: release.accountId, database: release.database,
    databaseId: release.databaseId, worker: release.worker,
    reviewedHead: release.reviewedHead, reviewedTree: release.reviewedTree,
    sourceSha: release.sourceSha, sourceTree: release.sourceTree,
    activeVersionId: release.activeVersionId, activeTrafficPercent: 100,
    packageManifestSha256: release.packageManifestSha256,
    versionMetadataSha256: release.versionMetadataSha256,
    secretBindingNamesSha256: release.secretBindingNamesSha256,
    serviceSettingsSha256: release.serviceSettingsSha256,
    licensePassIssuingOff: true, licensePassWritesFrozen: true,
    freezeScope: "license-pass-only", unrelatedWritesPreserved: true,
    workerDeploymentWindow: "no-worker-deployments-until-postflight",
    observedAt: new Date(NOW - 20_000).toISOString(),
  };
}

function createLedgerRowsThrough0025() {
  return Array.from({ length: 25 }, (_, index) => ({
    id: index + 1,
    name: index === 24 ? REQUIRED_PREDECESSOR : `${String(index + 1).padStart(4, "0")}_migration.sql`,
  }));
}

function createFullLedgerRowsThrough0025() {
  return createLedgerRowsThrough0025().map(row => ({ ...row, applied_at: row.id * 100 }));
}

function createStagingReceipt() {
  const ledgerMigrations = [...createLedgerRowsThrough0025(), { id: 26, name: MIGRATION_NAME }];
  return {
    schema: 1, phase: "post-apply", result: "applied-postflight-pass-freeze-must-remain",
    target: "staging", accountId: TARGETS.staging.accountId, database: TARGETS.staging.database,
    databaseId: TARGETS.staging.databaseId, worker: TARGETS.staging.worker,
    migration: MIGRATION_NAME, migrationSha256: MIGRATION_SHA256,
    reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE,
    packageManifestSha256: HASH_A, versionMetadataSha256: HASH_B,
    secretBindingNamesSha256: "c".repeat(64), serviceSettingsSha256: "d".repeat(64),
    activeVersionId: "4cf0a0d8-02fb-42f8-9f6f-31bf9fdad315", activeTrafficPercent: 100,
    licensePassIssuingOff: true, licensePassWritesFrozen: true,
    freezeScope: "license-pass-only", unrelatedWritesPreserved: true,
    workerDeploymentWindow: "no-worker-deployments-until-postflight",
    ledgerRows: ledgerMigrations.length,
    ledgerSha256: HASH_A,
    ledgerMigrations,
    ledgerMigrationsSha256: hash(JSON.stringify(ledgerMigrations)),
    preReceiptSha256: HASH_B, indexSqlSha256: hash("create index license_pass_reservations_license on license_pass_reservations (tenant_id, license_id, reservation_id)"),
    workCounts: { openPasses: 0, queuedJobs: 0, reservedReservations: 0, reservedPoolRows: 0, reservedAllocations: 0, ambiguousAllocations: 0 },
    passTables: Object.fromEntries(PASS_TABLES.map(table => [table, { count: 1, digest: HASH_A }])),
    observedAt: new Date(NOW - 60_000).toISOString(),
  };
}

function createStaging0025Receipt() {
  const ledgerMigrations = createLedgerRowsThrough0025();
  const fullLedger = createFullLedgerRowsThrough0025();
  return {
    schema: 1, phase: "post-apply", result: "applied-postflight-pass-freeze-must-remain",
    target: "staging", accountId: TARGETS.staging.accountId, database: TARGETS.staging.database,
    databaseId: TARGETS.staging.databaseId, worker: TARGETS.staging.worker,
    migration: REQUIRED_PREDECESSOR, migrationSha256: PREDECESSOR_SHA256,
    reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE,
    packageManifestSha256: HASH_A, versionMetadataSha256: HASH_B,
    secretBindingNamesSha256: "c".repeat(64), serviceSettingsSha256: "d".repeat(64),
    activeVersionId: "4cf0a0d8-02fb-42f8-9f6f-31bf9fdad315", activeTrafficPercent: 100,
    licensePassIssuingOff: true, licensePassWritesFrozen: true,
    freezeScope: "license-pass-only", unrelatedWritesPreserved: true,
    workerDeploymentWindow: "no-worker-deployments-until-postflight",
    releaseReceiptSha256: HASH_A, verifiedFreezeReceiptSha256: HASH_B,
    ledgerRows: ledgerMigrations.length,
    ledgerSha256: hash(JSON.stringify(fullLedger.map(({ id, name, applied_at }) => ({ applied_at, id, name })))),
    ledgerMigrations, ledgerMigrationsSha256: hash(JSON.stringify(ledgerMigrations)), preReceiptSha256: HASH_B,
    workCounts: { openPasses: 0, queuedJobs: 0, reservedReservations: 0, reservedPoolRows: 0, reservedAllocations: 0, ambiguousAllocations: 0 },
    passTables: Object.fromEntries(PASS_TABLES.map(table => [table, { count: 1, digest: HASH_A }])),
    observedAt: new Date(NOW - 60_000).toISOString(),
  };
}

function createProduction0025Receipt() {
  const receipt = createStaging0025Receipt();
  const productionLedger = createFullLedgerRowsThrough0025().map(row => ({
    ...row, applied_at: row.applied_at + 9000,
  }));
  return {
    ...receipt,
    target: "production", accountId: TARGETS.production.accountId,
    database: TARGETS.production.database, databaseId: TARGETS.production.databaseId,
    worker: TARGETS.production.worker,
    ledgerSha256: hash(JSON.stringify(productionLedger.map(({ id, name, applied_at }) => ({ applied_at, id, name })))),
  };
}

test("offline plan pins exact SQL and target IDs without any remote command", () => {
  const result = plan();
  assert.equal(result.mode, "offline-plan-only");
  assert.equal(result.migration, MIGRATION_NAME);
  assert.equal(result.sha256, "9498674f0da47a518ada10360ab0607ee3edcb5c9f5fad3939bafd697471bbce");
  assert.equal(result.predecessor, REQUIRED_PREDECESSOR);
  assert.equal(result.predecessorSha256, PREDECESSOR_SHA256);
  assert.deepEqual(result.index.columns, ["tenant_id", "license_id", "reservation_id"]);
  assert.equal(result.targets.production.databaseId, "a271f28f-f14a-4ad4-996a-5da42b46418f");
  assert.equal(result.targets.staging.databaseId, "167f457a-fded-49a3-94ab-2d5b00b95869");
  assert.equal(result.remoteCommandsRun, false);
  assert.equal(result.workerOrProviderWrites, false);
  assert.throws(() => assertTarget("production", { ...TARGETS.staging }), /TARGET_PIN_MISMATCH/);
  assert.throws(() => assertTarget("unknown", {}), /TARGET_INVALID/);
  const command = buildWranglerCommand("/repo", "/tmp/wrangler.json", ["d1", "execute", "db"]);
  assert.equal(command.executable, process.execPath);
  assert.deepEqual(command.args, ["/repo/node_modules/wrangler/bin/wrangler.js", "d1", "execute", "db", "--config", "/tmp/wrangler.json"]);
  assert.throws(() => buildWranglerCommand("relative", "/tmp/wrangler.json", []), /WRANGLER_COMMAND_INVALID/);
});

test("receipt parser consumes the exact already-hashed bytes and does not reopen a path", () => {
  const bytes = Buffer.from('{"version":"hashed"}');
  const parsed = parseReceiptBytes(bytes);
  bytes.write('{"version":"mutated"}');
  assert.equal(parsed.version, "hashed");
  assert.throws(() => parseReceiptBytes(Buffer.from("not-json")), /RECEIPT_UNREADABLE/);
});

test("only an exact, hash-pinned one-index migration is accepted", () => {
  assert.equal(assertMigrationDigest(migrationSql), true);
  assert.throws(() => assertMigrationDigest(`${migrationSql}\n`), /DIGEST_MISMATCH/);
  assert.throws(() => assertMigrationDigest(migrationSql.replace("reservation_id", "widget_id")), /DIGEST_MISMATCH/);
  assert.equal(assertPredecessorDigest(predecessorSql), true);
  assert.throws(() => assertPredecessorDigest(predecessorSql.replace("inventory_limit BETWEEN 1 AND 1000", "inventory_limit BETWEEN 1 AND 900")), /0025_MIGRATION_DIGEST_MISMATCH/);
});

test("preflight requires the 0025 ledger row and required schema, and refuses already-applied 0026", t => {
  const db = makeBaseDb(); t.after(() => db.close());
  const before = capture(db);
  assertPreflight({ ...before });
  const missing0025 = { ...before, ledger: before.ledger.filter(row => row.name !== REQUIRED_PREDECESSOR) };
  assert.throws(() => assertPreflight(missing0025), /PREDECESSOR_LEDGER_MISSING/);
  const newerLedgerRow = [...before.ledger, { id: 3, name: "0027_unrelated.sql", applied_at: 27 }];
  assert.throws(() => assert0025PresentAnd0026Pending({ ...before, ledger: newerLedgerRow }), /PREDECESSOR_NOT_LATEST/);
  const interveningLedgerRow = [...before.ledger, { id: 3, name: "0025a_intervening.sql", applied_at: 26 }];
  assert.throws(() => assert0025PresentAnd0026Pending({ ...before, ledger: interveningLedgerRow }), /PREDECESSOR_NOT_LATEST/);
  const unorderedLedger = [before.ledger[0], { ...before.ledger[1], id: 3 }, { id: 2, name: "0027_unrelated.sql", applied_at: 27 }];
  assert.throws(() => assert0025PresentAnd0026Pending({ ...before, ledger: unorderedLedger }), /LEDGER_INVALID/);
  const missingColumn = structuredClone(before);
  missingColumn.tableColumns.license_pass_reservations = missingColumn.tableColumns.license_pass_reservations
    .filter(column => column.name !== "owner_wallet_address");
  assert.throws(() => assert0025PresentAnd0026Pending(missingColumn), /PREDECESSOR_SCHEMA_MISSING/);
  assert.throws(() => assert0025PresentAnd0026Pending({
    ...before,
    schemaObjects: before.schemaObjects.filter(object => object.name !== "license_pass_reservation_owner_match_insert"),
  }), /PREDECESSOR_SCHEMA_MISSING/);
  const driftedColumnCheck = before.schemaObjects.map(object => object.name === "license_pass_definitions"
    ? { ...object, sql: object.sql.replace("CHECK (inventory_limit BETWEEN 1 AND 1000)", "CHECK (inventory_limit BETWEEN 1 AND 900)") }
    : object);
  assert.throws(() => assert0025PresentAnd0026Pending({ ...before, schemaObjects: driftedColumnCheck }), /PREDECESSOR_SCHEMA_MISSING/);
  const driftedTriggerSql = before.schemaObjects.map(object => object.name === "license_pass_pool_owner_match_insert"
    ? { ...object, sql: object.sql.replace("LICENSE_PASS_OWNER_BINDING_INVALID", "LICENSE_PASS_OWNER_BINDING_DRIFT") }
    : object);
  assert.throws(() => assert0025PresentAnd0026Pending({ ...before, schemaObjects: driftedTriggerSql }), /PREDECESSOR_SCHEMA_MISSING/);
  const driftedTableSql = before.schemaObjects.map(object => object.name === "license_pass_wallet_pool_facts"
    ? { ...object, sql: object.sql.replace("CHECK (config_revision > 0)", "CHECK (config_revision >= 0)") }
    : object);
  assert.throws(() => assert0025PresentAnd0026Pending({ ...before, schemaObjects: driftedTableSql }), /PREDECESSOR_SCHEMA_MISSING/);
  const wrongTriggerBinding = before.schemaObjects.map(object => object.name === "license_pass_pool_owner_match_insert"
    ? { ...object, tbl_name: "license_pass_reservations" }
    : object);
  assert.throws(() => assert0025PresentAnd0026Pending({ ...before, schemaObjects: wrongTriggerBinding }), /PREDECESSOR_SCHEMA_MISSING/);
  const alreadyApplied = [...before.ledger, { id: 3, name: MIGRATION_NAME, applied_at: 26 }];
  assert.throws(() => assert0025PresentAnd0026Pending({ ...before, ledger: alreadyApplied }), /ALREADY_APPLIED/);
});

test("preflight refuses both an exact pre-existing 0026 index without its ledger row and a wrong-name collision", t => {
  const db = makeBaseDb(); t.after(() => db.close());
  const before = capture(db);
  db.exec("CREATE INDEX license_pass_reservations_license ON license_pass_reservations (tenant_id, license_id, reservation_id)");
  const correct = query(db, "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name='license_pass_reservations_license'");
  assert.throws(() => assertIndexAbsent(correct), /INDEX_PREEXISTS_WITHOUT_LEDGER/);
  db.exec("DROP INDEX license_pass_reservations_license");
  db.exec("CREATE INDEX license_pass_reservations_license ON license_pass_reservations (tenant_id)");
  const wrong = query(db, "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name='license_pass_reservations_license'");
  assert.throws(() => assertIndexAbsent(wrong), /INDEX_NAME_COLLISION/);
  assert.equal(before.indexColumns.length, 0);
});

test("zero-work gate rejects queued, reserved, ambiguous, missing, and changed work counts", () => {
  const clear = { openPasses: 0, queuedJobs: 0, reservedReservations: 0, reservedPoolRows: 0, reservedAllocations: 0, ambiguousAllocations: 0 };
  assert.equal(assertNoWalletPassWork(clear), true);
  assert.throws(() => assertNoWalletPassWork({ ...clear, reservedPoolRows: 1 }), /UNRESOLVED_WORK/);
  assert.throws(() => assertNoWalletPassWork({ ...clear, queuedJobs: undefined }), /WORK_COUNTS_INVALID/);
  assert.throws(() => assertWorkUnchanged(clear, { ...clear, queuedJobs: 1 }), /UNRESOLVED_WORK/);
});

test("data snapshot digests catch row or column-value drift without exposing row data", () => {
  const before = { license_pass_reservations: { count: 1, digest: digestPassRows([{ id: "one", license_id: "private" }], ["id", "license_id"]) } };
  assert.equal(assertDataUnchanged(before, structuredClone(before)), true);
  const after = { license_pass_reservations: { count: 1, digest: digestPassRows([{ id: "one", license_id: "changed" }], ["id", "license_id"]) } };
  assert.throws(() => assertDataUnchanged(before, after), /DATA_CHANGED/);
  assert.throws(() => assertIntegrity({ quickCheck: [{ quick_check: "corrupt" }], foreignKeyCheck: [] }), /INTEGRITY_FAILED/);
});

test("release and freeze receipts must match target, migration, source, fresh time, isolation, and no-deploy window", () => {
  const release = createRelease();
  const freeze = createFreeze(release);
  assert.equal(assertReleaseReceipt(release, { targetName: "production", reviewedHead: HEAD, reviewedTree: TREE, nowMs: NOW }).databaseId, TARGETS.production.databaseId);
  assert.equal(assertFreezeReceipt(freeze, { releaseReceipt: release, releaseReceiptSha256: HASH_A, reviewedHead: HEAD, reviewedTree: TREE, nowMs: NOW }), true);
  assert.throws(() => assertReleaseReceipt({ ...release, target: "staging" }, { targetName: "production", reviewedHead: HEAD, reviewedTree: TREE, nowMs: NOW }), /RELEASE_RECEIPT_INVALID/);
  assert.throws(() => assertReleaseReceipt({ ...release, observedAt: new Date(NOW - 6 * 60_000).toISOString() }, { targetName: "production", reviewedHead: HEAD, reviewedTree: TREE, nowMs: NOW }), /RELEASE_RECEIPT_INVALID/);
  assert.throws(() => assertFreezeReceipt({ ...freeze, workerDeploymentWindow: undefined }, { releaseReceipt: release, releaseReceiptSha256: HASH_A, reviewedHead: HEAD, reviewedTree: TREE, nowMs: NOW }), /FREEZE_RECEIPT_INVALID/);
  assert.throws(() => assertFreezeReceipt({ ...freeze, freezeScope: "all-production-writes" }, { releaseReceipt: release, releaseReceiptSha256: HASH_A, reviewedHead: HEAD, reviewedTree: TREE, nowMs: NOW }), /FREEZE_RECEIPT_INVALID/);
});

test("production authorization requires a hash-pinned, successful 0026 staging postflight receipt", t => {
  const parent = mkdtempSync(join(tmpdir(), "license-pass-0026-gates-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const repoRoot = join(parent, "repository"), outDir = join(parent, "external-receipts");
  mkdirSync(repoRoot); mkdirSync(outDir);
  const release = createRelease("production");
  const releaseBytes = Buffer.from(`${JSON.stringify(release)}\n`);
  const releasePath = join(outDir, "release.json"); writeFileSync(releasePath, releaseBytes);
  const releaseSha = hash(releaseBytes);
  const freeze = createFreeze(release, releaseSha);
  const freezeBytes = Buffer.from(`${JSON.stringify(freeze)}\n`);
  const freezePath = join(outDir, "freeze.json"); writeFileSync(freezePath, freezeBytes);
  const freezeSha = hash(freezeBytes);
  const staging = createStagingReceipt();
  const stagingBytes = Buffer.from(`${JSON.stringify(staging)}\n`);
  const stagingPath = join(outDir, "staging-post.json"); writeFileSync(stagingPath, stagingBytes);
  const stagingSha = hash(stagingBytes);
  const staging0025 = createStaging0025Receipt();
  const staging0025Bytes = Buffer.from(`${JSON.stringify(staging0025)}\n`);
  const staging0025Path = join(outDir, "staging-0025-post.json"); writeFileSync(staging0025Path, staging0025Bytes);
  const staging0025Sha = hash(staging0025Bytes);
  const production0025 = createProduction0025Receipt();
  const production0025Bytes = Buffer.from(`${JSON.stringify(production0025)}\n`);
  const production0025Path = join(outDir, "production-0025-post.json"); writeFileSync(production0025Path, production0025Bytes);
  const production0025Sha = hash(production0025Bytes);

  const prefix = "LICENSE_PASS_WALLET_SCHEMA_0026_";
  const env = {
    [`${prefix}APPLY_APPROVED`]: "1", [`${prefix}TARGET`]: "production", [`${prefix}ACCOUNT_ID`]: ACCOUNT_ID,
    [`${prefix}REVIEWED_HEAD`]: HEAD, [`${prefix}REVIEWED_TREE`]: TREE,
    [`${prefix}RELEASE_RECEIPT`]: releasePath, [`${prefix}RELEASE_RECEIPT_CONFIRM`]: releasePath,
    [`${prefix}RELEASE_RECEIPT_SHA256`]: releaseSha, [`${prefix}RELEASE_RECEIPT_SHA256_CONFIRM`]: releaseSha,
    [`${prefix}FREEZE_RECEIPT`]: freezePath, [`${prefix}FREEZE_RECEIPT_CONFIRM`]: freezePath,
    [`${prefix}FREEZE_RECEIPT_SHA256`]: freezeSha, [`${prefix}FREEZE_RECEIPT_SHA256_CONFIRM`]: freezeSha,
    [`${prefix}STAGING_0025_RECEIPT`]: staging0025Path, [`${prefix}STAGING_0025_RECEIPT_CONFIRM`]: staging0025Path,
    [`${prefix}STAGING_0025_RECEIPT_SHA256`]: staging0025Sha, [`${prefix}STAGING_0025_RECEIPT_SHA256_CONFIRM`]: staging0025Sha,
    [`${prefix}PRODUCTION_0025_RECEIPT`]: production0025Path, [`${prefix}PRODUCTION_0025_RECEIPT_CONFIRM`]: production0025Path,
    [`${prefix}PRODUCTION_0025_RECEIPT_SHA256`]: production0025Sha, [`${prefix}PRODUCTION_0025_RECEIPT_SHA256_CONFIRM`]: production0025Sha,
    [`${prefix}STAGING_0026_RECEIPT`]: stagingPath, [`${prefix}STAGING_0026_RECEIPT_CONFIRM`]: stagingPath,
    [`${prefix}STAGING_0026_RECEIPT_SHA256`]: stagingSha, [`${prefix}STAGING_0026_RECEIPT_SHA256_CONFIRM`]: stagingSha,
    [`${prefix}RECEIPT_DIR`]: outDir,
  };
  const authorization = assertApplyAuthorization({ env, targetName: "production", head: HEAD, tree: TREE, repoRoot, nowMs: NOW });
  assert.equal(authorization.stagingReceiptSha256, stagingSha);
  assert.equal(authorization.production0025ReceiptSha256, production0025Sha);
  assert.equal(authorization.production0025Receipt.target, "production");
  assert.equal(assertStagingReceiptsConsistent(staging0025, staging), true);
  assert.throws(() => assertStagingReceiptsConsistent(staging0025, { ...staging, serviceSettingsSha256: HASH_B }), /STAGING_RECEIPTS_INCONSISTENT/);
  assert.throws(() => assertStagingReceiptsConsistent({ ...staging0025, observedAt: new Date(NOW).toISOString() }, staging), /STAGING_RECEIPTS_INCONSISTENT/);
  assert.throws(() => assertStagingReceiptsConsistent(staging0025, { ...staging, workCounts: { ...staging.workCounts, queuedJobs: 1 } }), /STAGING_RECEIPTS_INCONSISTENT/);
  assert.throws(() => assertStagingReceiptsConsistent(staging0025, {
    ...staging,
    passTables: { ...staging.passTables, license_pass_pool: { count: 2, digest: HASH_B } },
  }), /STAGING_RECEIPTS_INCONSISTENT/);
  const alteredLedgerPrefix = { ...staging, ledgerMigrations: staging.ledgerMigrations.map((row, index) => index === 5 ? { ...row, name: "0099_unexpected.sql" } : row) };
  alteredLedgerPrefix.ledgerMigrationsSha256 = hash(JSON.stringify(alteredLedgerPrefix.ledgerMigrations));
  assert.throws(() => assertStagingReceiptsConsistent(staging0025, alteredLedgerPrefix), /STAGING_RECEIPTS_INCONSISTENT/);
  const missingStage0025 = { ...env };
  delete missingStage0025[`${prefix}STAGING_0025_RECEIPT`];
  delete missingStage0025[`${prefix}STAGING_0025_RECEIPT_CONFIRM`];
  assert.throws(() => assertApplyAuthorization({ env: missingStage0025, targetName: "production", head: HEAD, tree: TREE, repoRoot, nowMs: NOW }), /RECEIPT_PATH_UNSAFE|STAGING_RECEIPT_REQUIRED/);
  const missingProduction0025 = { ...env };
  delete missingProduction0025[`${prefix}PRODUCTION_0025_RECEIPT`];
  delete missingProduction0025[`${prefix}PRODUCTION_0025_RECEIPT_CONFIRM`];
  assert.throws(() => assertApplyAuthorization({ env: missingProduction0025, targetName: "production", head: HEAD, tree: TREE, repoRoot, nowMs: NOW }), /PRODUCTION_RECEIPT_REQUIRED/);
  const changedProduction0025Bytes = Buffer.from(`${JSON.stringify({ ...production0025, ledgerSha256: HASH_B })}\n`);
  writeFileSync(production0025Path, changedProduction0025Bytes);
  assert.throws(() => assertApplyAuthorization({ env, targetName: "production", head: HEAD, tree: TREE, repoRoot, nowMs: NOW }), /PRODUCTION_RECEIPT_HASH_MISMATCH/);
  writeFileSync(production0025Path, production0025Bytes);
  const missingStage0026 = { ...env };
  delete missingStage0026[`${prefix}STAGING_0026_RECEIPT`];
  delete missingStage0026[`${prefix}STAGING_0026_RECEIPT_CONFIRM`];
  assert.throws(() => assertApplyAuthorization({ env: missingStage0026, targetName: "production", head: HEAD, tree: TREE, repoRoot, nowMs: NOW }), /RECEIPT_PATH_UNSAFE|STAGING_RECEIPT_REQUIRED/);
  const mismatchedStage = { ...staging, activeVersionId: "11111111-1111-4111-8111-111111111111" };
  const mismatchedStageBytes = Buffer.from(`${JSON.stringify(mismatchedStage)}\n`);
  writeFileSync(stagingPath, mismatchedStageBytes);
  const mismatchedStageSha = hash(mismatchedStageBytes);
  const mismatchedStageEnv = {
    ...env,
    [`${prefix}STAGING_0026_RECEIPT_SHA256`]: mismatchedStageSha,
    [`${prefix}STAGING_0026_RECEIPT_SHA256_CONFIRM`]: mismatchedStageSha,
  };
  assert.throws(() => assertApplyAuthorization({ env: mismatchedStageEnv, targetName: "production", head: HEAD, tree: TREE, repoRoot, nowMs: NOW }), /STAGING_RECEIPTS_INCONSISTENT/);
  assert.equal(assertProductionStaging0025Receipt(staging0025, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }).databaseId, TARGETS.staging.databaseId);
  assert.throws(() => assertProductionStaging0025Receipt({ ...staging0025, migrationSha256: HASH_B }, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }), /STAGING_RECEIPT_INVALID/);
  assert.throws(() => assertProductionStaging0025Receipt({ ...staging0025, ledgerMigrations: staging0025.ledgerMigrations.slice(0, -1) }, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }), /STAGING_RECEIPT_INVALID/);
  assert.equal(assertProduction0025Receipt(production0025, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }).databaseId, TARGETS.production.databaseId);
  assert.throws(() => assertProduction0025Receipt({ ...production0025, target: "staging" }, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }), /PRODUCTION_RECEIPT_INVALID/);
  assert.throws(() => assertProduction0025Receipt({ ...production0025, migrationSha256: HASH_B }, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }), /PRODUCTION_RECEIPT_INVALID/);
  assert.throws(() => assertProduction0025Receipt({ ...production0025, result: "blocked" }, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }), /PRODUCTION_RECEIPT_INVALID/);
  assert.throws(() => assertProduction0025Receipt({ ...production0025, licensePassWritesFrozen: false }, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }), /PRODUCTION_RECEIPT_INVALID/);
  assert.throws(() => assertProduction0025Receipt({ ...production0025, observedAt: new Date(NOW - 25 * 60 * 60_000).toISOString() }, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }), /PRODUCTION_RECEIPT_INVALID/);
  assert.throws(() => assertProductionStagingReceipt({ ...staging, migrationSha256: HASH_B }, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }), /STAGING_RECEIPT_INVALID/);
  const staleLedgerEvidence = { ...staging, ledgerMigrations: [{ id: 1, name: "0001_init.sql" }, { id: 26, name: MIGRATION_NAME }] };
  staleLedgerEvidence.ledgerRows = staleLedgerEvidence.ledgerMigrations.length;
  staleLedgerEvidence.ledgerMigrationsSha256 = hash(JSON.stringify(staleLedgerEvidence.ledgerMigrations));
  assert.throws(() => assertProductionStagingReceipt(staleLedgerEvidence, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }), /STAGING_RECEIPT_INVALID/);
  const outOfOrderLedgerEvidence = { ...staging, ledgerMigrations: [
    { id: 1, name: "0001_init.sql" },
    { id: 25, name: REQUIRED_PREDECESSOR },
    { id: 26, name: "0025a_intervening.sql" },
    { id: 27, name: MIGRATION_NAME },
  ] };
  outOfOrderLedgerEvidence.ledgerRows = outOfOrderLedgerEvidence.ledgerMigrations.length;
  outOfOrderLedgerEvidence.ledgerMigrationsSha256 = hash(JSON.stringify(outOfOrderLedgerEvidence.ledgerMigrations));
  assert.throws(() => assertProductionStagingReceipt(outOfOrderLedgerEvidence, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }), /STAGING_RECEIPT_INVALID/);
  assert.throws(() => assertProductionStagingReceipt({ ...staging, result: "blocked" }, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }), /STAGING_RECEIPT_INVALID/);
  assert.throws(() => assertProductionStagingReceipt({ ...staging, observedAt: new Date(NOW - 25 * 60 * 60_000).toISOString() }, { reviewedHead: HEAD, reviewedTree: TREE, sourceSha: HEAD, sourceTree: TREE, nowMs: NOW }), /STAGING_RECEIPT_INVALID/);
});

test("SQLite offline simulation applies only the pinned index and passes the complete postflight", t => {
  const db = makeBaseDb(); t.after(() => db.close());
  const before = capture(db);
  assertPreflight({ ...before });
  db.exec(migrationSql);
  db.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)").run(MIGRATION_NAME, 26);
  const after = capture(db);
  assertPostflight({
    beforeLedger: before.ledger, afterLedger: after.ledger,
    beforeObjects: before.schemaObjects, afterObjects: after.schemaObjects,
    beforeColumns: before.tableColumns, afterColumns: after.tableColumns,
    beforeIndexColumns: before.indexColumns, afterIndexColumns: after.indexColumns,
    beforeWorkCounts: before.workCounts, afterWorkCounts: after.workCounts,
    beforePassTables: before.passTables, afterPassTables: after.passTables,
    quickCheck: after.quickCheck, foreignKeyCheck: after.foreignKeyCheck,
  });
  assert.deepEqual(after.indexColumns, ["tenant_id", "license_id", "reservation_id"]);
});

test("production staging read requires every 0025 object at its expected type", t => {
  const db = makeBaseDb(); t.after(() => db.close());
  db.exec(migrationSql);
  db.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)").run(MIGRATION_NAME, 26);
  const after = capture(db);
  for (const [name, wrongType] of [
    ["license_pass_reservation_owner_match_insert", "table"],
    ["license_pass_inventory_snapshots", "index"],
    ["license_pass_wallet_pool_snapshot", "table"],
  ]) {
    const schemaObjects = after.schemaObjects.map(row => row.name === name ? { ...row, type: wrongType } : row);
    assert.throws(() => assert0025And0026Applied({
      ledger: after.ledger, tableColumns: after.tableColumns,
      schemaObjects, indexColumns: after.indexColumns,
    }), /STAGING_SCHEMA_INVALID/);
  }
});

test("production staging live-ledger check binds the complete ordered ledger and both digests", () => {
  const ledger = [
    { id: 1, name: "0001_init.sql", applied_at: 100 },
    { id: 25, name: REQUIRED_PREDECESSOR, applied_at: 2500 },
    { id: 26, name: MIGRATION_NAME, applied_at: 2600 },
  ];
  const migrations = ledger.map(({ id, name }) => ({ id, name }));
  const stableLedger = ledger.map(({ id, name, applied_at }) => ({ applied_at, id, name }));
  const receipt = {
    ledgerRows: ledger.length,
    ledgerSha256: hash(JSON.stringify(stableLedger)),
    ledgerMigrations: migrations,
    ledgerMigrationsSha256: hash(JSON.stringify(migrations)),
  };
  assert.equal(assertLiveStagingLedgerMatchesReceipt(ledger, receipt), true);
  const changedEarlierRow = ledger.map((row, index) => index === 0 ? { ...row, name: "0001_replaced.sql" } : row);
  assert.throws(() => assertLiveStagingLedgerMatchesReceipt(changedEarlierRow, receipt), /STAGING_LIVE_LEDGER_MISMATCH/);
  const changedAppliedAt = ledger.map((row, index) => index === 0 ? { ...row, applied_at: 101 } : row);
  assert.throws(() => assertLiveStagingLedgerMatchesReceipt(changedAppliedAt, receipt), /STAGING_LIVE_LEDGER_MISMATCH/);
});

test("production 0026 preflight ledger binds to local 0025 receipt while cross-target parity ignores target timestamps", () => {
  const stagingReceipt = createStaging0025Receipt();
  const productionReceipt = createProduction0025Receipt();
  const stagingLedger = createFullLedgerRowsThrough0025();
  const productionLedger = stagingLedger.map(row => ({ ...row, applied_at: row.applied_at + 9000 }));
  assert.notEqual(stagingReceipt.ledgerSha256, productionReceipt.ledgerSha256);
  assert.equal(assert0025LedgerIdentitiesMatch(stagingReceipt, productionReceipt), true);
  assert.equal(assertLiveProductionLedgerMatchesProduction0025Receipt(productionLedger, productionReceipt), true);
  const changedCrossTargetId = {
    ...productionReceipt,
    ledgerMigrations: productionReceipt.ledgerMigrations.map((row, index) => index === 4 ? { ...row, id: row.id + 1 } : row),
  };
  changedCrossTargetId.ledgerMigrationsSha256 = hash(JSON.stringify(changedCrossTargetId.ledgerMigrations));
  assert.throws(() => assert0025LedgerIdentitiesMatch(stagingReceipt, changedCrossTargetId), /CROSS_TARGET_LEDGER_IDENTITIES_MISMATCH/);
  const changedCrossTargetName = {
    ...productionReceipt,
    ledgerMigrations: productionReceipt.ledgerMigrations.map((row, index) => index === 4 ? { ...row, name: "0099_changed.sql" } : row),
  };
  changedCrossTargetName.ledgerMigrationsSha256 = hash(JSON.stringify(changedCrossTargetName.ledgerMigrations));
  assert.throws(() => assert0025LedgerIdentitiesMatch(stagingReceipt, changedCrossTargetName), /CROSS_TARGET_LEDGER_IDENTITIES_MISMATCH/);
  const extraRow = [...productionLedger, { id: 26, name: "0026_unexpected.sql", applied_at: 11600 }];
  const changedName = productionLedger.map((row, index) => index === 4 ? { ...row, name: "0005_changed.sql" } : row);
  const changedId = productionLedger.map((row, index) => index === 4 ? { ...row, id: 6 } : row);
  const changedAppliedAt = productionLedger.map((row, index) => index === 4 ? { ...row, applied_at: row.applied_at + 1 } : row);
  const missingRow = productionLedger.filter(row => row.id !== 7);
  for (const drifted of [missingRow, extraRow, changedName, changedId, changedAppliedAt]) {
    assert.throws(() => assertLiveProductionLedgerMatchesProduction0025Receipt(drifted, productionReceipt), /PRODUCTION_0025_SNAPSHOT|LEDGER_INVALID/);
  }
  assert.throws(() => assertLiveProductionLedgerMatchesProduction0025Receipt(productionLedger, null), /PRODUCTION_0025_SNAPSHOT/);
});

test("postflight rejects a wrong index definition, an extra ledger entry, and changed pass data", t => {
  const wrongDb = makeBaseDb(); t.after(() => wrongDb.close());
  const before = capture(wrongDb);
  const args = after => ({
    beforeLedger: before.ledger, afterLedger: after.ledger,
    beforeObjects: before.schemaObjects, afterObjects: after.schemaObjects,
    beforeColumns: before.tableColumns, afterColumns: after.tableColumns,
    beforeIndexColumns: before.indexColumns, afterIndexColumns: after.indexColumns,
    beforeWorkCounts: before.workCounts, afterWorkCounts: after.workCounts,
    beforePassTables: before.passTables, afterPassTables: after.passTables,
    quickCheck: after.quickCheck, foreignKeyCheck: after.foreignKeyCheck,
  });

  wrongDb.exec("CREATE INDEX license_pass_reservations_license ON license_pass_reservations (tenant_id, license_id)");
  wrongDb.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)").run(MIGRATION_NAME, 26);
  const wrongIndex = capture(wrongDb);
  assert.throws(() => assertPostflight(args(wrongIndex)), /INDEX_POSTFLIGHT_INVALID/);

  const ledgerDb = makeBaseDb(); t.after(() => ledgerDb.close());
  const ledgerBefore = capture(ledgerDb);
  ledgerDb.exec(migrationSql);
  ledgerDb.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)").run(MIGRATION_NAME, 26);
  const correctAfter = capture(ledgerDb);
  assert.throws(() => assertPostflight({
    ...args(correctAfter),
    afterLedger: [...correctAfter.ledger, { id: 4, name: "0027_extra.sql", applied_at: 27 }],
  }), /LEDGER_DELTA_INVALID/);

  ledgerDb.exec("UPDATE license_pass_pool SET state = 'disabled' WHERE license_id = 'license-a'");
  const changedData = capture(ledgerDb);
  assert.throws(() => assertPostflight({
    ...args(changedData),
    beforeLedger: ledgerBefore.ledger,
    beforeObjects: ledgerBefore.schemaObjects,
    beforeColumns: ledgerBefore.tableColumns,
    beforeIndexColumns: ledgerBefore.indexColumns,
    beforeWorkCounts: ledgerBefore.workCounts,
    beforePassTables: ledgerBefore.passTables,
  }), /DATA_CHANGED/);
});

test("postflight delta rejects unrelated objects even when the required index exists", t => {
  const db = makeBaseDb(); t.after(() => db.close());
  const before = capture(db);
  db.exec(migrationSql);
  db.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)").run(MIGRATION_NAME, 26);
  db.exec("CREATE TABLE unexpected_after_migration (id INTEGER)");
  const after = capture(db);
  assert.throws(() => assertPostflight({
    beforeLedger: before.ledger, afterLedger: after.ledger,
    beforeObjects: before.schemaObjects, afterObjects: after.schemaObjects,
    beforeColumns: before.tableColumns, afterColumns: after.tableColumns,
    beforeIndexColumns: before.indexColumns, afterIndexColumns: after.indexColumns,
    beforeWorkCounts: before.workCounts, afterWorkCounts: after.workCounts,
    beforePassTables: before.passTables, afterPassTables: after.passTables,
    quickCheck: after.quickCheck, foreignKeyCheck: after.foreignKeyCheck,
  }), /SCHEMA_DELTA_INVALID/);
});

test("recognizeProductionWalletInventoryMigrations accepts non-sequential ledger ids when schema matches", () => {
  const db = makeBaseDb();
  db.exec(migrationSql);
  db.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)").run(MIGRATION_NAME, 28);
  db.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)").run("0027_unrelated_followup.sql", 29);
  const snapshot = capture(db);
  const recognized = recognizeProductionWalletInventoryMigrations({
    ledger: snapshot.ledger,
    tableColumns: snapshot.tableColumns,
    schemaObjects: snapshot.schemaObjects,
    indexColumns: snapshot.indexColumns,
  });
  assert.equal(recognized.status, "recognized");
  assert.equal(recognized.ledgerTail, "0027_unrelated_followup.sql");
  db.close();
});

test("diagnoseStagingWalletInventoryMigration flags owner-beta divergence without wallet inventory", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at INTEGER NOT NULL)");
  db.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)").run("0028_owner_beta_executor_cutover.sql", 28);
  const ledger = query(db, "SELECT * FROM d1_migrations ORDER BY id");
  const diagnosis = diagnoseStagingWalletInventoryMigration({ ledger, tableColumns: {}, schemaObjects: [] });
  assert.equal(diagnosis.status, "owner_beta_divergent");
  assert.equal(diagnosis.readOnly, true);
  db.close();
});
