import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSqliteD1 } from "../server/storage/d1-sqlite-shim.mjs";
import { readMigrations } from "../server/storage/migration-fixtures.mjs";
import {
  WALLET_SCHEMA_ACCOUNT_ID, WALLET_SCHEMA_MIGRATION, WALLET_SCHEMA_MIGRATION_SHA256, WALLET_SCHEMA_TARGETS,
  assertNoWalletPassWork, assertWalletLedgerAdvanced, assertWalletPassReleaseReceipt, assertWalletSchemaApplyAuthorization,
  assertWalletSchema0025PostflightLedger, assertWalletSchema0025PreflightLedger,
  assertWalletSchemaDelta, assertWalletSchemaFreezeVerificationReceipt, assertWalletSchemaStagingLedgerMatchesReceipt,
  assertWalletSchemaStagingReceipt, assertWalletSchemaTarget,
  createIsolatedWalletMigrationDirectory, migrationContract, walletPassRowsDigest,
  walletSchemaLedgerMigrations, walletSchemaLedgerMigrationsSha256, walletSchemaWorkCounts,
  walletSchemaRecoveryFreezeTimestamp,
  WALLET_SCHEMA_FREEZE_RECEIPT_PURPOSE, writeWalletSchemaReceiptExclusive,
} from "./license-pass-wallet-schema.mjs";

const migrationSql = readFileSync(new URL(`../migrations/${WALLET_SCHEMA_MIGRATION}`, import.meta.url), "utf8");
const sourceMigrations = readMigrations();
const baselineMigrations = sourceMigrations.filter(({ name }) => Number(name.slice(0, 4)) < 25);
const tables = ["license_pass_definitions", "license_pass_pool", "license_pass_reservations", "license_pass_jobs", "license_pass_allocations"];
const timestamp = "2026-10-15T12:00:00.000Z";
const testHash = "a".repeat(64);

function query(db, sql) { return db.prepare(sql).all().then(result => result.results); }

async function createPassFixture(db) {
  for (const migration of baselineMigrations) db.exec(migration.sql);
  db.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at INTEGER NOT NULL);");
  const ledgerInsert = db.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)");
  for (const [index, migration] of baselineMigrations.entries()) await ledgerInsert.bind(migration.name, index + 1).run();
  db.exec(`
    INSERT INTO license_pass_definitions (tenant_id, widget_id, name, terms, state, created_at, updated_at)
    VALUES ('acct-fixture', 'widgetfixture', 'Fixture', '{}', 'closed', '${timestamp}', '${timestamp}');
    INSERT INTO license_pass_pool (tenant_id, entry_id, license_id, alias, lease_state, state, added_at, updated_at, widget_id)
    VALUES
      ('acct-fixture','entry0001','license-assigned','Assigned','leased','assigned','${timestamp}','${timestamp}','widgetfixture'),
      ('acct-fixture','entry0002','license-ambiguous','Ambiguous','unknown','disabled','${timestamp}','${timestamp}','widgetfixture');
    INSERT INTO license_pass_reservations
      (tenant_id,reservation_id,widget_id,entry_id,license_id,alias,claim_hash,state,lease_code,created_at,expires_at,updated_at,terms_json)
    VALUES
      ('acct-fixture','resv00001','widgetfixture','entry0001','license-assigned','Assigned','${testHash}','assigned','enc:fixture-only','${timestamp}','2026-10-15T12:15:00.000Z','${timestamp}','{}'),
      ('acct-fixture','resv00002','widgetfixture','entry0002','license-ambiguous','Ambiguous','${"b".repeat(64)}','released',NULL,'${timestamp}','2026-10-15T12:15:00.000Z','${timestamp}','{}');
    INSERT INTO license_pass_jobs (tenant_id,job_id,reservation_id,kind,status,reason,created_at,updated_at)
    VALUES
      ('acct-fixture','job000001','resv00001','provider_generation','completed','READBACK_CONFIRMED','${timestamp}','${timestamp}'),
      ('acct-fixture','job000002','resv00002','provider_generation','refused','ACTIVATION_STALE','${timestamp}','${timestamp}');
    INSERT INTO license_pass_allocations
      (tenant_id,reservation_id,state,reason,lease_start_at,lease_end_at,share_percentage,min_uptime_percentage,created_at,updated_at,reconciled_at)
    VALUES
      ('acct-fixture','resv00001','issued','READBACK_CONFIRMED','2026-10-15T12:00:00.000Z','2027-10-15T12:00:00.000Z',45,50,'${timestamp}','${timestamp}',NULL),
      ('acct-fixture','resv00002','ambiguous','ACTIVATION_STALE',NULL,NULL,NULL,NULL,'${timestamp}','${timestamp}',NULL);
  `);
}

async function capture(db) {
  const out = {};
  for (const table of tables) {
    const columns = await query(db, `PRAGMA table_info(${table})`);
    const names = columns.map(column => column.name);
    const rows = await query(db, `SELECT ${names.join(",")} FROM ${table}`);
    out[table] = { columns, names, count: rows.length, digest: walletPassRowsDigest(rows, names) };
  }
  return out;
}

async function objects(db) {
  return query(db, "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name");
}

test("0025 digest and reviewed contract pin exact additive schema (20 columns, 2 tables, 12 triggers, 1 index)", () => {
  const contract = migrationContract(migrationSql);
  assert.equal(contract.columnCount, 20);
  assert.equal(contract.tableCount, 2);
  assert.equal(contract.triggerCount, 12);
  assert.equal(contract.indexCount, 1);
  assert.equal(WALLET_SCHEMA_MIGRATION_SHA256, "e281fe10a9b79d53309f2a08682155e89530d06a34686688ce8b86ae9cde753a");
  assert.throws(() => migrationContract(`${migrationSql}\n`), /HASH_MISMATCH/);
});

test("isolated migration directory contains only pinned 0025 even when repository has unrelated pending migrations", async t => {
  const directory = mkdtempSync(join(tmpdir(), "wallet-schema-isolated-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const pending = join(directory, "repository-migrations");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  mkdirSync(pending);
  writeFileSync(join(pending, "0028_unrelated_pending.sql"), "CREATE TABLE unrelated_pending(id INTEGER);\n");
  const isolated = join(directory, "migrations");
  assert.ok(sourceMigrations.some(row => row.name === WALLET_SCHEMA_MIGRATION));
  const result = createIsolatedWalletMigrationDirectory(isolated, migrationSql);
  assert.deepEqual(result.entries, [WALLET_SCHEMA_MIGRATION]);
  assert.equal(readFileSync(join(isolated, WALLET_SCHEMA_MIGRATION), "utf8"), migrationSql);
  assert.equal(readFileSync(join(pending, "0028_unrelated_pending.sql"), "utf8"), "CREATE TABLE unrelated_pending(id INTEGER);\n");
});

test("local SQLite applies only additive 0025 and preserves assigned and ambiguous history byte-for-byte", async t => {
  const db = createSqliteD1(); t.after(() => db.close());
  await createPassFixture(db);
  const beforeLedger = await query(db, "SELECT * FROM d1_migrations ORDER BY id");
  const before = await capture(db);
  const beforeObjects = await objects(db);
  const beforeColumns = Object.fromEntries(Object.entries(before).map(([name, value]) => [name, value.columns]));
  db.exec(migrationSql);
  await db.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)").bind(WALLET_SCHEMA_MIGRATION, beforeLedger.length + 1).run();
  assertWalletLedgerAdvanced(beforeLedger, await query(db, "SELECT * FROM d1_migrations ORDER BY id"));
  const after = await capture(db);
  const afterObjects = await objects(db);
  const afterColumns = Object.fromEntries(Object.entries(after).map(([name, value]) => [name, value.columns]));
  assertWalletSchemaDelta({ beforeObjects, afterObjects, beforeColumns, afterColumns, contract: migrationContract(migrationSql) });
  for (const table of tables) {
    assert.equal(after[table].count, before[table].count, `${table} count`);
    const preservedRows = await query(db, `SELECT ${before[table].names.join(",")} FROM ${table}`);
    assert.equal(walletPassRowsDigest(preservedRows, before[table].names), before[table].digest, `${table} prior-column digest`);
  }
  const rows = await query(db, "SELECT state,reason FROM license_pass_allocations ORDER BY reservation_id");
  assert.deepEqual(rows.map(row => [row.state, row.reason]), [["issued", "READBACK_CONFIRMED"], ["ambiguous", "ACTIVATION_STALE"]]);
  assert.deepEqual(await query(db, "PRAGMA foreign_key_check"), []);
  assert.equal((await query(db, "PRAGMA quick_check"))[0]?.quick_check, "ok");
});

test("zero-work preflight refuses queued, reserved, or ambiguous work while allowing retained issued history", () => {
  const empty = { openPasses: 0, queuedJobs: 0, reservedReservations: 0, reservedPoolRows: 0, reservedAllocations: 0, ambiguousAllocations: 0 };
  assert.equal(assertNoWalletPassWork(empty), true);
  for (const field of Object.keys(empty)) {
    assert.throws(() => assertNoWalletPassWork({ ...empty, [field]: 1 }), /UNRESOLVED_WORK/);
  }
  assert.throws(() => assertNoWalletPassWork({ queuedJobs: 0 }), /WORK_COUNTS_INVALID/);
});

test("zero-work preflight rejects an orphan reserved pool row with no matching reservation", () => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const migration of baselineMigrations) db.exec(migration.sql);
    db.exec(migrationSql);
    db.exec(`
      INSERT INTO license_pass_definitions (tenant_id, widget_id, name, terms, state, created_at, updated_at)
      VALUES ('acct-orphan', 'widgetorphan', 'Closed fixture', '{}', 'closed', '${timestamp}', '${timestamp}');
      INSERT INTO license_pass_pool
        (tenant_id, entry_id, license_id, alias, lease_state, state, reservation_id, reserved_until, added_at, updated_at, widget_id)
      VALUES
        ('acct-orphan', 'entry-orph', 'license-orphan', 'Orphan', 'not_leased', 'reserved', 'reservation-missing', '2026-10-15T12:15:00.000Z', '${timestamp}', '${timestamp}', 'widgetorphan');
    `);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM license_pass_reservations WHERE reservation_id = 'reservation-missing'").get().count, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM license_pass_pool WHERE state = 'reserved'").get().count, 1);
    assert.throws(() => walletSchemaWorkCounts(sql => db.prepare(sql).all()), /UNRESOLVED_WORK/);
  } finally { db.close(); }
});

test("migration ledger can gain only one new 0025 row and preserves every old row", () => {
  const before = [{ id: 1, name: "0001_init.sql", applied_at: 100 }, { id: 2, name: "0016_license_pass_definitions.sql", applied_at: 200 }];
  assertWalletLedgerAdvanced(before, [...before, { id: 3, name: WALLET_SCHEMA_MIGRATION, applied_at: 300 }]);
  assert.throws(() => assertWalletLedgerAdvanced(before, [...before, { id: 3, name: WALLET_SCHEMA_MIGRATION, applied_at: 300 }, { id: 4, name: "0028_unrelated.sql", applied_at: 301 }]), /LEDGER_DELTA/);
  assert.throws(() => assertWalletLedgerAdvanced(before, [{ ...before[0], applied_at: 101 }, before[1], { id: 3, name: WALLET_SCHEMA_MIGRATION, applied_at: 300 }]), /PRIOR_LEDGER/);
  assert.throws(() => assertWalletLedgerAdvanced(before, [...before, { id: 3, name: "0028_unrelated.sql", applied_at: 300 }]), /LEDGER_DELTA/);
});

test("0025 chronology requires the exact ordered 0001-0024 ledger and blocks any later migration", () => {
  const before = baselineMigrations.map(({ name }, index) => ({ id: index + 1, name, applied_at: index + 100 }));
  const duplicate0011 = before.filter(row => row.name.slice(0, 4) === "0011");
  assert.equal(before.length, 25, "the two checked-in 0011 migrations make prefix count differ from ordinal count");
  assert.deepEqual(duplicate0011.map(row => row.name), ["0011_dashboard_layouts.sql", "0011_license_index_coordination.sql"]);
  assert.deepEqual(assertWalletSchema0025PreflightLedger(before), before.map(({ id, name }) => ({ id, name })));
  const after0025 = [...before, { id: before.length + 1, name: WALLET_SCHEMA_MIGRATION }];
  assert.throws(() => assertWalletSchema0025PreflightLedger(after0025), /ALREADY_APPLIED/);
  assert.throws(() => assertWalletSchema0025PreflightLedger([...before, { id: before.length + 1, name: "0026_license_pass_reservation_license_lookup.sql" }]), /LEDGER_NOT_AT_0025_BOUNDARY/);
  assert.throws(() => assertWalletSchema0025PreflightLedger(before.slice(0, -1)), /LEDGER_NOT_AT_0025_BOUNDARY/);
  const missingEarlierRow = before.filter(row => row.name !== "0011_license_index_coordination.sql");
  assert.equal(missingEarlierRow.at(-1).name, "0024_community_delivery_reservations.sql");
  assert.throws(() => assertWalletSchema0025PreflightLedger(missingEarlierRow), /LEDGER_NOT_AT_0025_BOUNDARY/);
  assert.throws(() => assertWalletSchema0025PreflightLedger([...before, { id: before.length + 1, name: "0024_unexpected.sql" }]), /LEDGER_NOT_AT_0025_BOUNDARY/);
  assert.throws(() => assertWalletSchema0025PreflightLedger(before.map((row, index) => index === 1 ? { ...row, id: 1 } : row)), /LEDGER_INVALID/);
});

test("0025 receipt ledger evidence is a digest-pinned ordered list of exact {id,name} rows", () => {
  const after = [
    ...baselineMigrations.map(({ name }, index) => ({ id: index + 1, name })),
    { id: baselineMigrations.length + 1, name: WALLET_SCHEMA_MIGRATION },
  ];
  const entries = walletSchemaLedgerMigrations(after);
  assert.equal(entries.at(-1).name, WALLET_SCHEMA_MIGRATION);
  assert.equal(walletSchemaLedgerMigrationsSha256(after), createHash("sha256").update(JSON.stringify(entries)).digest("hex"));
  assert.deepEqual(assertWalletSchema0025PostflightLedger(entries), entries);
  assert.throws(() => assertWalletSchema0025PostflightLedger([...entries, { id: entries.length + 1, name: "0026_license_pass_reservation_license_lookup.sql" }]), /POSTFLIGHT_INVALID/);
  assert.throws(() => walletSchemaLedgerMigrations([...entries.slice(0, -1), { id: entries.length, name: entries.at(-1).name }, { id: entries.length, name: "0028_duplicate_id.sql" }]), /LEDGER_INVALID/);
  const receipt = { ledgerRows: entries.length, ledgerMigrations: entries, ledgerMigrationsSha256: walletSchemaLedgerMigrationsSha256(entries) };
  assert.equal(assertWalletSchemaStagingLedgerMatchesReceipt(entries, receipt), true);
  assert.throws(() => assertWalletSchemaStagingLedgerMatchesReceipt([...entries, { id: entries.length + 1, name: "0026_license_pass_reservation_license_lookup.sql" }], receipt), /STAGING_DATABASE_NOT_READY/);
  assert.throws(() => assertWalletSchemaStagingLedgerMatchesReceipt(entries.map((row, index) => index === entries.length - 1 ? { ...row, id: row.id + 1 } : row), receipt), /STAGING_DATABASE_NOT_READY/);
});

test("target and source receipts are account/database/version pinned, fresh, frozen, and License-Pass-only", () => {
  const target = WALLET_SCHEMA_TARGETS.production;
  assert.equal(assertWalletSchemaTarget("production", { ...target }), target);
  assert.throws(() => assertWalletSchemaTarget("production", { ...target, databaseId: WALLET_SCHEMA_TARGETS.staging.databaseId }), /TARGET_PIN/);
  const nowMs = Date.parse("2026-10-15T12:00:00.000Z");
  const receipt = {
    schema: 1, target: "production", accountId: target.accountId, database: target.database, databaseId: target.databaseId, worker: target.worker,
    migration: WALLET_SCHEMA_MIGRATION, migrationSha256: WALLET_SCHEMA_MIGRATION_SHA256,
    reviewedHead: "a".repeat(40), reviewedTree: "b".repeat(40), sourceSha: "a".repeat(40), sourceTree: "b".repeat(40),
    packageManifestSha256: "f".repeat(64), versionMetadataSha256: "a".repeat(64), secretBindingNamesSha256: "b".repeat(64),
    activeVersionId: "4cf0a0d8-02fb-42f8-9f6f-31bf9fdad315", activeTrafficPercent: 100,
    licensePassIssuingOff: true, licensePassWritesFrozen: true, freezeScope: "license-pass-only", unrelatedWritesPreserved: true,
    serviceSettingsSha256: "e".repeat(64), observedAt: "2026-10-15T11:59:00.000Z",
  };
  assert.equal(assertWalletPassReleaseReceipt(receipt, { targetName: "production", reviewedHead: receipt.reviewedHead, reviewedTree: receipt.reviewedTree, nowMs }).databaseId, target.databaseId);
  for (const patch of [
    { activeTrafficPercent: 50 }, { licensePassIssuingOff: false }, { licensePassWritesFrozen: false },
    { freezeScope: "all-production-writes" }, { unrelatedWritesPreserved: false }, { databaseId: WALLET_SCHEMA_TARGETS.staging.databaseId },
    { target: "staging" }, { sourceSha: "c".repeat(40) }, { serviceSettingsSha256: undefined }, { observedAt: "2026-10-15T11:54:59.999Z" },
  ]) assert.throws(() => assertWalletPassReleaseReceipt({ ...receipt, ...patch }, { targetName: "production", reviewedHead: receipt.reviewedHead, reviewedTree: receipt.reviewedTree, nowMs }));
  assert.equal(WALLET_SCHEMA_ACCOUNT_ID, target.accountId);
  assert.throws(() => assertWalletSchemaApplyAuthorization({ env: {}, targetName: "production", head: "a".repeat(40), tree: "b".repeat(40), nowMs }), /ACTION_TIME_APPROVAL/);
  const approvedWithoutReceipt = {
    LICENSE_PASS_WALLET_SCHEMA_APPLY_APPROVED: "1", LICENSE_PASS_WALLET_SCHEMA_TARGET: "production",
    LICENSE_PASS_WALLET_SCHEMA_ACCOUNT_ID: target.accountId, LICENSE_PASS_WALLET_SCHEMA_REVIEWED_HEAD: "a".repeat(40),
    LICENSE_PASS_WALLET_SCHEMA_REVIEWED_TREE: "b".repeat(40),
  };
  assert.throws(() => assertWalletSchemaApplyAuthorization({ env: approvedWithoutReceipt, targetName: "production", head: "a".repeat(40), tree: "b".repeat(40), nowMs }), /ACTION_TIME_APPROVAL/);
  assert.throws(() => assertWalletSchemaApplyAuthorization({ env: { ...approvedWithoutReceipt, LICENSE_PASS_WALLET_SCHEMA_RECEIPT: "receipt.json", LICENSE_PASS_WALLET_SCHEMA_RECEIPT_CONFIRM: "receipt.json" }, targetName: "production", head: "a".repeat(40), tree: "b".repeat(40), nowMs }), /ACTION_TIME_APPROVAL/);
  const temp = mkdtempSync(join(tmpdir(), "wallet-schema-release-receipts-"));
  try {
    const releasePath = join(temp, "release.json"), freezePath = join(temp, "freeze.json");
    const releaseSha = writeWalletSchemaReceiptExclusive(releasePath, receipt);
    const freeze = {
      purpose: WALLET_SCHEMA_FREEZE_RECEIPT_PURPOSE, status: "PASS", reviewStatus: "INDEPENDENT_PASS", reviewReportSha256: "c".repeat(64),
      releaseReceiptSha256: releaseSha, target: receipt.target, accountId: receipt.accountId, database: receipt.database,
      databaseId: receipt.databaseId, worker: receipt.worker, reviewedHead: receipt.reviewedHead, reviewedTree: receipt.reviewedTree,
      sourceSha: receipt.sourceSha, sourceTree: receipt.sourceTree, activeVersionId: receipt.activeVersionId, activeTrafficPercent: 100,
      packageManifestSha256: receipt.packageManifestSha256, versionMetadataSha256: receipt.versionMetadataSha256,
      secretBindingNamesSha256: receipt.secretBindingNamesSha256, serviceSettingsSha256: receipt.serviceSettingsSha256,
      licensePassIssuingOff: true, licensePassWritesFrozen: true, freezeScope: "license-pass-only", unrelatedWritesPreserved: true,
      workerDeploymentWindow: "no-worker-deployments-until-postflight",
      observedAt: "2026-10-15T11:59:30.000Z",
    };
    assert.equal(assertWalletSchemaFreezeVerificationReceipt(freeze, { releaseReceipt: receipt, releaseReceiptSha256: releaseSha, reviewedHead: receipt.reviewedHead, reviewedTree: receipt.reviewedTree, nowMs }), true);
    assert.equal(walletSchemaRecoveryFreezeTimestamp(freeze), freeze.observedAt);
    assert.notEqual(walletSchemaRecoveryFreezeTimestamp(freeze), receipt.observedAt);
    assert.throws(() => walletSchemaRecoveryFreezeTimestamp({ observedAt: "invalid" }), /VERIFIED_FREEZE_RECEIPT_INVALID/);
    const freezeSha = writeWalletSchemaReceiptExclusive(freezePath, freeze);
    const approved = {
      LICENSE_PASS_WALLET_SCHEMA_APPLY_APPROVED: "1", LICENSE_PASS_WALLET_SCHEMA_TARGET: "production",
      LICENSE_PASS_WALLET_SCHEMA_ACCOUNT_ID: target.accountId, LICENSE_PASS_WALLET_SCHEMA_REVIEWED_HEAD: receipt.reviewedHead,
      LICENSE_PASS_WALLET_SCHEMA_REVIEWED_TREE: receipt.reviewedTree,
      LICENSE_PASS_WALLET_SCHEMA_RECEIPT: releasePath, LICENSE_PASS_WALLET_SCHEMA_RECEIPT_CONFIRM: releasePath,
      LICENSE_PASS_WALLET_SCHEMA_RECEIPT_SHA256: releaseSha, LICENSE_PASS_WALLET_SCHEMA_RECEIPT_SHA256_CONFIRM: releaseSha,
      LICENSE_PASS_WALLET_SCHEMA_FREEZE_RECEIPT: freezePath, LICENSE_PASS_WALLET_SCHEMA_FREEZE_RECEIPT_CONFIRM: freezePath,
      LICENSE_PASS_WALLET_SCHEMA_FREEZE_RECEIPT_SHA256: freezeSha, LICENSE_PASS_WALLET_SCHEMA_FREEZE_RECEIPT_SHA256_CONFIRM: freezeSha,
    };
    const checked = assertWalletSchemaApplyAuthorization({ env: approved, targetName: "production", head: receipt.reviewedHead, tree: receipt.reviewedTree, nowMs });
    assert.equal(checked.target.databaseId, target.databaseId);
    assert.equal(checked.freezeReceipt.reviewStatus, "INDEPENDENT_PASS");
    assert.throws(() => assertWalletSchemaFreezeVerificationReceipt({ ...freeze, workerDeploymentWindow: undefined }, { releaseReceipt: receipt, releaseReceiptSha256: releaseSha, reviewedHead: receipt.reviewedHead, reviewedTree: receipt.reviewedTree, nowMs }), /VERIFIED_FREEZE_RECEIPT_INVALID/);
    assert.throws(() => assertWalletSchemaApplyAuthorization({ env: { ...approved, LICENSE_PASS_WALLET_SCHEMA_FREEZE_RECEIPT_SHA256: "0".repeat(64) }, targetName: "production", head: receipt.reviewedHead, tree: receipt.reviewedTree, nowMs }), /ACTION_TIME_APPROVAL/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("production migration requires a hash-pinned successful staging postflight receipt", () => {
  const target = WALLET_SCHEMA_TARGETS.staging, nowMs = Date.parse("2026-10-15T12:00:00.000Z");
  const ledgerMigrations = [
    ...baselineMigrations.map(({ name }, index) => ({ id: index + 1, name })),
    { id: baselineMigrations.length + 1, name: WALLET_SCHEMA_MIGRATION },
  ];
  const receipt = {
    schema: 1, phase: "post-apply", result: "applied-postflight-pass-freeze-must-remain", target: "staging",
    accountId: target.accountId, database: target.database, databaseId: target.databaseId, worker: target.worker,
    migration: WALLET_SCHEMA_MIGRATION, migrationSha256: WALLET_SCHEMA_MIGRATION_SHA256,
    reviewedHead: "a".repeat(40), reviewedTree: "b".repeat(40), sourceSha: "a".repeat(40), sourceTree: "b".repeat(40),
    packageManifestSha256: "f".repeat(64), versionMetadataSha256: "a".repeat(64), secretBindingNamesSha256: "b".repeat(64),
    activeVersionId: "4cf0a0d8-02fb-42f8-9f6f-31bf9fdad315", activeTrafficPercent: 100,
    serviceSettingsSha256: "e".repeat(64), licensePassIssuingOff: true, licensePassWritesFrozen: true,
    freezeScope: "license-pass-only", unrelatedWritesPreserved: true,
    workerDeploymentWindow: "no-worker-deployments-until-postflight",
    ledgerRows: ledgerMigrations.length, ledgerMigrations,
    ledgerMigrationsSha256: createHash("sha256").update(JSON.stringify(ledgerMigrations)).digest("hex"),
    observedAt: "2026-10-15T11:59:00.000Z",
  };
  const expected = { reviewedHead: receipt.reviewedHead, reviewedTree: receipt.reviewedTree, sourceSha: receipt.sourceSha, sourceTree: receipt.sourceTree, nowMs };
  assert.equal(assertWalletSchemaStagingReceipt(receipt, expected).databaseId, target.databaseId);
  assert.throws(() => assertWalletSchemaStagingReceipt({ ...receipt, target: "production" }, expected), /STAGING_RECEIPT/);
  assert.throws(() => assertWalletSchemaStagingReceipt({ ...receipt, migrationSha256: "0".repeat(64) }, expected), /STAGING_RECEIPT/);
  assert.throws(() => assertWalletSchemaStagingReceipt({ ...receipt, result: "blocked" }, expected), /STAGING_RECEIPT/);
  assert.throws(() => assertWalletSchemaStagingReceipt({ ...receipt, workerDeploymentWindow: undefined }, expected), /STAGING_RECEIPT/);
  assert.throws(() => assertWalletSchemaStagingReceipt(receipt, { ...expected, sourceSha: "0".repeat(40) }), /STAGING_RECEIPT/);
  const badTail = { ...receipt, ledgerMigrations: [...ledgerMigrations, { id: ledgerMigrations.length + 1, name: "0026_license_pass_reservation_license_lookup.sql" }] };
  badTail.ledgerRows = badTail.ledgerMigrations.length;
  badTail.ledgerMigrationsSha256 = createHash("sha256").update(JSON.stringify(badTail.ledgerMigrations)).digest("hex");
  assert.throws(() => assertWalletSchemaStagingReceipt(badTail, expected), /STAGING_RECEIPT/);
  const missing0025 = { ...receipt, ledgerMigrations: ledgerMigrations.slice(0, -1) };
  missing0025.ledgerRows = missing0025.ledgerMigrations.length;
  missing0025.ledgerMigrationsSha256 = createHash("sha256").update(JSON.stringify(missing0025.ledgerMigrations)).digest("hex");
  assert.throws(() => assertWalletSchemaStagingReceipt(missing0025, expected), /STAGING_RECEIPT/);
  assert.throws(() => assertWalletSchemaStagingReceipt({ ...receipt, ledgerMigrationsSha256: "0".repeat(64) }, expected), /STAGING_RECEIPT/);
  const extraField = { ...receipt, ledgerMigrations: ledgerMigrations.map((row, index) => index === 0 ? { ...row, applied_at: 1 } : row) };
  extraField.ledgerMigrationsSha256 = createHash("sha256").update(JSON.stringify(extraField.ledgerMigrations)).digest("hex");
  assert.throws(() => assertWalletSchemaStagingReceipt(extraField, expected), /STAGING_RECEIPT/);
});

test("receipt writes are exclusive and expose only a digest, not row or secret fields", t => {
  const directory = mkdtempSync(join(tmpdir(), "wallet-schema-receipt-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "pre.json"), receipt = { target: "production", digest: "f".repeat(64), counts: { assigned: 1 }, secretsRead: false };
  const digest = writeWalletSchemaReceiptExclusive(path, receipt);
  assert.equal(digest.length, 64);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), receipt);
  assert.throws(() => writeWalletSchemaReceiptExclusive(path, receipt), /EXISTS_OR_UNWRITABLE/);
});

test("receipt writer rejects a symlinked parent that resolves into the repository", t => {
  const directory = mkdtempSync(join(tmpdir(), "wallet-schema-symlink-receipt-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const linkedRepository = join(directory, "repo-link");
  symlinkSync(process.cwd(), linkedRepository, "dir");
  assert.throws(() => writeWalletSchemaReceiptExclusive(process.cwd(), { safe: true }), /RECEIPT_PATH_UNSAFE/);
  assert.throws(
    () => writeWalletSchemaReceiptExclusive(join(linkedRepository, "should-not-write.json"), { safe: true }),
    /RECEIPT_PATH_UNSAFE/,
  );
});
