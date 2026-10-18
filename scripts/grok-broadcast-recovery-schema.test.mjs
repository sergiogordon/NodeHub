import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  GROK_AUTOMATION, GROK_RECOVERY, GROK_SCALE, GROK_CACHE, GROK_TARGETS,
  captureGrokRecoverySnapshot, assertGrokRecoveryPreflight, assertGrokRecoveryPostflight,
  createGrokRecoveryPlan, grokRecoveryManifest, writeGrokRecoveryPlan, assertGrokRecoveryPostflightEvidence,
} from "./grok-broadcast-recovery-schema.mjs";

const AT = "2026-10-17T12:00:00.000Z";
const NOW = Date.parse(AT);
const sql = name => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");
const plain = value => JSON.parse(JSON.stringify(value));
const clone = value => structuredClone(value);
const query = db => statement => plain(db.prepare(statement).all());
const snapshot = db => captureGrokRecoverySnapshot(query(db));

function recordMigration(db, name) {
  db.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)").run(name, NOW);
}
function apply(db, name) {
  db.exec("BEGIN");
  try { db.exec(sql(name)); recordMigration(db, name); db.exec("COMMIT"); }
  catch (error) { db.exec("ROLLBACK"); throw error; }
}

function fixture(t, target = "staging") {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`PRAGMA foreign_keys = ON;
    CREATE TABLE accounts (id TEXT PRIMARY KEY) STRICT;
    INSERT INTO accounts VALUES ('tenant-a'), ('tenant-b');
    CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at INTEGER NOT NULL);
  `);
  db.exec(sql("0012_reward_review_automation.sql"));
  db.prepare("INSERT INTO automation_preferences (tenant_id, reward_review_enabled, updated_at) VALUES (?, 1, ?)").run("tenant-a", AT);
  recordMigration(db, "0001_init.sql");
  recordMigration(db, "0012_reward_review_automation.sql");
  // Private migrations share numeric prefixes with repository files. Their
  // exact names, ids, timestamps, schema, and data must survive unchanged.
  for (let ordinal = 25; ordinal <= 36; ordinal += 1) {
    const name = `private_feature_${ordinal}`;
    db.exec(`CREATE TABLE ${name} (id INTEGER PRIMARY KEY, value TEXT NOT NULL, payload BLOB) STRICT;
      INSERT INTO ${name} VALUES (1, 'retained-${ordinal}', X'00FF');`);
    recordMigration(db, `${String(ordinal).padStart(4, "0")}_private_feature.sql`);
  }
  db.exec(`CREATE INDEX private_feature_value ON private_feature_25 (value);
    CREATE TABLE private_audit (id INTEGER PRIMARY KEY, value TEXT);
    CREATE TRIGGER private_feature_audit AFTER UPDATE ON private_feature_25
      BEGIN INSERT INTO private_audit(value) VALUES (NEW.value); END;`);
  if (target === "production") {
    for (const name of [GROK_AUTOMATION, GROK_SCALE, GROK_CACHE]) apply(db, name);
    // Current production has these unrelated features. Staging does not. The
    // planner cannot use matching prefixes to install either on staging.
    db.exec(`CREATE TABLE lease_extension_actions (id TEXT PRIMARY KEY, state TEXT);
      INSERT INTO lease_extension_actions VALUES ('lease-history', 'completed');
      CREATE TABLE ulo_reply_manual_grok (id TEXT PRIMARY KEY, body TEXT);
      INSERT INTO ulo_reply_manual_grok VALUES ('reply-history', 'Keep this reply');`);
    recordMigration(db, "0030_ulo_reply_manual_grok.sql");
    recordMigration(db, "0037_lease_extension_actions.sql");
  }
  return db;
}

function populateLegacy(db) {
  const addDraft = db.prepare(`INSERT INTO grok_broadcast_drafts
    (tenant_id,draft_id,audience,body,body_hash,recipient_count,sent_count,failed_count,pending_count,state,lint_issues,created_at,updated_at)
    VALUES (?,?, 'all_eligible_ulos', 'Reviewed body', ?,?,?,?,?,?, '[]', ?,?)`);
  const addRecipient = db.prepare(`INSERT INTO grok_broadcast_recipients
    (tenant_id,draft_id,license_id,state,message_id,error_code,updated_at) VALUES (?,?,?,?,?,?,?)`);
  const drafts = [
    ["tenant-a", "pending-draft", "pending", [["pending", null, null], ["pending", "possible-provider-write", "OLD_ERROR"]]],
    ["tenant-a", "active-draft", "sending", [["sent", "confirmed-history", null], ["failed", null, "PREVIEW_REJECTED"], ["pending", null, null]]],
    ["tenant-a", "completed-draft", "completed", [["sent", "older-sent", null], ["failed", null, "OLDER_FAILURE"]]],
    ["tenant-a", "failed-draft", "failed", [["failed", null, "FINAL_FAILURE"]]],
    ["tenant-a", "cancelled-draft", "cancelled", [["pending", null, null]]],
    ["tenant-b", "active-draft", "sending", [["pending", null, null]]],
  ];
  for (const [tenant, draft, state, recipients] of drafts) {
    const count = value => recipients.filter(row => row[0] === value).length;
    addDraft.run(tenant, draft, `${tenant}-${draft}`, recipients.length, count("sent"), count("failed"), count("pending"), state, AT, AT);
    for (const [index, [state, message, error]] of recipients.entries()) addRecipient.run(tenant, draft, `license-${index}`, state, message, error, AT);
  }
  // Scaled production cache, scan, and selected audience rows also survive.
  if (db.prepare("PRAGMA table_info(grok_broadcast_drafts)").all().some(row => row.name === "auto_send")) {
    db.exec("UPDATE grok_broadcast_drafts SET send_confirmed=1, auto_send=1 WHERE state='sending'");
    db.prepare(`INSERT INTO grok_broadcast_audience_scans (tenant_id,audience,state,bound_leased_total,checked_licenses,eligible_recipients,eligible_ulos,selected_ulo_ids,updated_at)
      VALUES ('tenant-a','all_eligible_ulos','complete',1,1,1,1,'["ulo-1"]',?)`).run(AT);
    db.prepare("INSERT INTO grok_broadcast_audience_members VALUES ('tenant-a','all_eligible_ulos','license-0','Stored alias',?)").run(AT);
    db.prepare("INSERT INTO grok_broadcast_audience_cache VALUES ('tenant-a',1,1,1,?,?,1)").run(AT, AT);
  }
}

function evidence(target, before) {
  const databaseId = GROK_TARGETS[target].databaseId;
  return {
    target, databaseId, candidateSha: "a".repeat(40), observedAt: AT, producersDisabled: true, producersDisabledAt: "2026-10-17T11:40:00.000Z",
    drain: { databaseId, observedAt: "2026-10-17T11:59:00.000Z", activeExecutions: 0, queuedMessages: 0, inFlightMessages: 0 },
    recovery: { databaseId, capturedAt: "2026-10-17T11:59:30.000Z", bookmark: "synthetic-bookmark-20261017" },
    reviewedMigrations: grokRecoveryManifest(target), snapshot: before,
  };
}

test("clean staging order applies only the four original Grok files and preserves private 0025–0036", t => {
  const db = fixture(t);
  const before = snapshot(db);
  const plan = createGrokRecoveryPlan({ target: "staging", evidence: evidence("staging", before), nowMs: NOW });
  assert.deepEqual(plan.migrations.map(row => row.name), [GROK_AUTOMATION, GROK_RECOVERY, GROK_SCALE, GROK_CACHE]);
  for (const { name } of plan.migrations) apply(db, name);
  const after = snapshot(db);
  assert.deepEqual(assertGrokRecoveryPostflight("staging", before, after), {
    result: "schema-and-preservation-verified", target: "staging", migrationLedgerPreserved: true, existingDataPreserved: true, legacyPendingQuarantined: 0, recipientStatesPreserved: true,
  });
  for (const name of ["license_pass_reservation_license_lookup", "lease_extension_actions", "ulo_reply_manual_grok"]) assert.equal(after.tables[name], undefined);
  assert.equal(after.tables.automation_preferences.rows[0].reward_review_enabled, 1);
  assert.equal(after.tables.automation_preferences.rows[0].grok_broadcast_enabled, 0);
  assert.equal(after.tables.automation_preferences.rows[0].grok_broadcast_paused, 0);
});

test("production order recovers populated legacy recipients after scale/cache without changing counters or historical outcomes", t => {
  const db = fixture(t, "production");
  populateLegacy(db);
  const before = snapshot(db);
  const plan = createGrokRecoveryPlan({ target: "production", evidence: evidence("production", before), nowMs: NOW });
  assert.deepEqual(plan.migrations.map(row => row.name), [GROK_RECOVERY]);
  assert.equal(plan.legacyPending, 5);
  apply(db, GROK_RECOVERY);
  const after = snapshot(db);
  assert.equal(assertGrokRecoveryPostflight("production", before, after).legacyPendingQuarantined, 0);
  assert.equal(assertGrokRecoveryPostflight("production", before, after).recipientStatesPreserved, true);
  assert.deepEqual(after.tables.grok_broadcast_drafts.rows, before.tables.grok_broadcast_drafts.rows);
  const rows = after.tables.grok_broadcast_recipients.rows;
  assert.equal(rows.length, before.tables.grok_broadcast_recipients.count);
  assert.equal(rows.filter(row => row.state === "pending").length, before.tables.grok_broadcast_recipients.rows.filter(row => row.state === "pending").length);
  for (const previous of before.tables.grok_broadcast_recipients.rows) {
    const current = rows.find(row => row.tenant_id === previous.tenant_id && row.draft_id === previous.draft_id && row.license_id === previous.license_id);
    assert.deepEqual(current, { ...previous, confirmation_id: null });
  }
  assert.deepEqual(query(db)("PRAGMA index_info(grok_broadcast_recipients_pending)").map(row => row.name), ["tenant_id", "draft_id", "state", "updated_at"]);
});

test("recovery before scale and recovery after scale yield the same final Grok schema and defaults", t => {
  const clean = fixture(t), production = fixture(t, "production");
  for (const name of GROK_TARGETS.staging.migrations) apply(clean, name);
  apply(production, GROK_RECOVERY);
  const getSchema = db => snapshot(db).schema.filter(row => row.name.startsWith("grok_broadcast_"));
  assert.deepEqual(getSchema(clean), getSchema(production));
  for (const db of [clean, production]) {
    const columns = query(db)("PRAGMA table_info(grok_broadcast_drafts)");
    for (const name of ["auto_send", "send_confirmed"]) assert.equal(columns.find(row => row.name === name).dflt_value, "0");
  }
});

test("recovered schema enforces five states, confirmation ids, legacy quarantine exception, and foreign keys", t => {
  const db = fixture(t, "production");
  populateLegacy(db);
  apply(db, GROK_RECOVERY);
  const insert = db.prepare(`INSERT INTO grok_broadcast_recipients
    (tenant_id,draft_id,license_id,state,confirmation_id,error_code,updated_at) VALUES ('tenant-a','active-draft',?,?,?,?,?)`);
  for (const state of ["pending", "sending", "unconfirmed", "sent", "failed"]) insert.run(`valid-${state}`, state, state === "unconfirmed" ? "A_a-".repeat(10) + "xyz" : null, null, AT);
  for (const state of ["unknown", "cancelled", "SENT"]) assert.throws(() => insert.run(`bad-${state}`, state, null, null, AT), /CHECK constraint/);
  for (const value of ["", "x".repeat(42), "x".repeat(44), "x".repeat(42) + "+", "x".repeat(42) + "/"]) assert.throws(() => insert.run(`bad-confirmation-${value}`, "sending", value, null, AT), /CHECK constraint/);
  assert.throws(() => insert.run("unconfirmed-without-proof", "unconfirmed", null, null, AT), /CHECK constraint/);
  assert.throws(() => insert.run("unconfirmed-wrong-marker", "unconfirmed", null, "PROVIDER_FAILED", AT), /CHECK constraint/);
  insert.run("legacy-quarantined", "unconfirmed", null, "LEGACY_DELIVERY_UNCERTAIN", AT);
  assert.throws(() => db.prepare("INSERT INTO grok_broadcast_recipients VALUES ('missing','draft','license','pending',NULL,NULL,NULL,?)").run(AT), /FOREIGN KEY constraint/);
  db.exec("DELETE FROM grok_broadcast_drafts WHERE tenant_id='tenant-a' AND draft_id='active-draft'");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM grok_broadcast_recipients WHERE tenant_id='tenant-a' AND draft_id='active-draft'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM grok_broadcast_recipients WHERE tenant_id='tenant-b' AND draft_id='active-draft'").get().n, 1);
});

test("prerequisites fail closed on malformed bases, ledger/schema divergence, and partially applied rebuilds", t => {
  const db = fixture(t, "production");
  const original = snapshot(db);
  const expect = (change, code) => { const value = clone(original); change(value); assert.throws(() => assertGrokRecoveryPreflight("production", value), code); };
  expect(value => { value.tables.accounts.columns[0].type = "INTEGER"; }, /BASE_PREREQUISITE/);
  expect(value => { value.tables.automation_preferences.columns.find(row => row.name === "grok_broadcast_enabled").dflt_value = "1"; }, /BASE_PREREQUISITE/);
  db.exec("CREATE TABLE grok_broadcast_recipients_next (partial TEXT)");
  assert.throws(() => assertGrokRecoveryPreflight("production", snapshot(db)), /PARTIAL_REBUILD_PRESENT/);
  db.exec("DROP TABLE grok_broadcast_recipients_next");
  db.exec("DROP INDEX grok_broadcast_recipients_pending; CREATE INDEX grok_broadcast_recipients_pending ON grok_broadcast_recipients (state)");
  assert.throws(() => assertGrokRecoveryPreflight("production", snapshot(db)), /SCHEMA_MISMATCH/);
  db.exec("DROP INDEX grok_broadcast_recipients_pending; CREATE INDEX grok_broadcast_recipients_pending ON grok_broadcast_recipients (tenant_id,draft_id,state)");
  db.prepare("DELETE FROM d1_migrations WHERE name=?").run(GROK_SCALE);
  assert.throws(() => assertGrokRecoveryPreflight("production", snapshot(db)), /LEDGER_PREREQUISITE_MISMATCH/);
  recordMigration(db, GROK_SCALE);
  apply(db, GROK_RECOVERY);
  assert.throws(() => assertGrokRecoveryPreflight("production", snapshot(db)), /ALREADY_APPLIED/);
});

test("new recipient references, triggers, and views require review before a destructive table replacement", t => {
  const db = fixture(t, "production");
  for (const [create, drop] of [
    ["CREATE TABLE private_recipient_refs (tenant_id TEXT,draft_id TEXT,license_id TEXT, FOREIGN KEY(tenant_id,draft_id,license_id) REFERENCES grok_broadcast_recipients(tenant_id,draft_id,license_id) ON DELETE CASCADE)", "DROP TABLE private_recipient_refs"],
    ["CREATE TRIGGER recipient_audit AFTER DELETE ON grok_broadcast_recipients BEGIN INSERT INTO private_audit(value) VALUES (OLD.license_id); END", "DROP TRIGGER recipient_audit"],
    ["CREATE TRIGGER private_recipient_mutation AFTER UPDATE ON private_feature_25 BEGIN DELETE FROM grok_broadcast_recipients WHERE license_id=NEW.value; END", "DROP TRIGGER private_recipient_mutation"],
    ["CREATE VIEW private_recipient_view AS SELECT * FROM grok_broadcast_recipients", "DROP VIEW private_recipient_view"],
  ]) {
    db.exec(create);
    assert.throws(() => assertGrokRecoveryPreflight("production", snapshot(db)), /RECIPIENT_DEPENDENCY_REQUIRES_REVIEW/);
    db.exec(drop);
  }
  assert.doesNotThrow(() => assertGrokRecoveryPreflight("production", snapshot(db)));
});

test("fresh target-bound review, producer freeze, zero-work drain and recovery bookmark are mandatory", t => {
  const db = fixture(t, "production");
  populateLegacy(db);
  const original = evidence("production", snapshot(db));
  const checks = [
    [value => { value.databaseId = GROK_TARGETS.staging.databaseId; }, /EVIDENCE_TARGET/],
    [value => { delete value.candidateSha; }, /REVIEWED_CANDIDATE_SHA_REQUIRED/],
    [value => { value.observedAt = "2026-10-17T11:49:59.000Z"; }, /FRESH_SNAPSHOT/],
    [value => { value.observedAt = "2026-10-17T12:00:01.000Z"; }, /FRESH_SNAPSHOT/],
    [value => { value.producersDisabled = false; }, /PRODUCER_FREEZE_DRAIN/],
    [value => { value.producersDisabledAt = "2026-10-17T11:55:00.000Z"; }, /PRODUCER_FREEZE_DRAIN/],
    [value => { delete value.drain; }, /FRESH_DRAIN/],
    [value => { value.drain.observedAt = "2026-10-17T11:49:00.000Z"; }, /FRESH_DRAIN/],
    [value => { value.drain.databaseId = GROK_TARGETS.staging.databaseId; }, /ZERO_WORK_DRAIN/],
    ...["activeExecutions", "queuedMessages", "inFlightMessages"].map(key => [value => { value.drain[key] = 1; }, /ZERO_WORK_DRAIN/]),
    [value => { delete value.drain.inFlightMessages; }, /ZERO_WORK_DRAIN/],
    [value => { value.recovery.capturedAt = "2026-10-17T11:49:00.000Z"; }, /FRESH_RECOVERY/],
    [value => { value.recovery.capturedAt = "2026-10-17T11:58:00.000Z"; }, /RECOVERY_BOOKMARK_TARGET/],
    [value => { value.recovery.databaseId = GROK_TARGETS.staging.databaseId; }, /RECOVERY_BOOKMARK_TARGET/],
    [value => { value.recovery.bookmark = ""; }, /RECOVERY_BOOKMARK_TARGET/],
    [value => { value.reviewedMigrations[0].sha256 = "0".repeat(64); }, /REVIEWED_MIGRATION_HASH/],
    [value => { value.reviewedMigrations.push({ name: "0030_ulo_reply_manual_grok.sql", sha256: "0".repeat(64) }); }, /REVIEWED_MIGRATION_HASH/],
  ];
  for (const [change, code] of checks) {
    const changed = clone(original); change(changed);
    assert.throws(() => createGrokRecoveryPlan({ target: "production", evidence: changed, nowMs: NOW }), code);
  }
});

test("generated scopes preserve exact filenames, source hashes and standard migration ledger", t => {
  const root = mkdtempSync(join(tmpdir(), "grok-recovery-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const target of ["staging", "production"]) {
    const db = fixture(t, target);
    const plan = createGrokRecoveryPlan({ target, evidence: evidence(target, snapshot(db)), nowMs: NOW });
    const output = writeGrokRecoveryPlan(plan, join(root, target));
    assert.deepEqual(readdirSync(join(output.directory, "migrations")).sort(), [...GROK_TARGETS[target].migrations].sort());
    for (const migration of plan.migrations) {
      const bytes = readFileSync(join(output.directory, "migrations", migration.name));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), migration.sha256);
      assert.equal(bytes.toString(), sql(migration.name));
    }
    const config = JSON.parse(readFileSync(output.configPath, "utf8"));
    assert.equal(config.account_id, "02f254b7029867c10f7bd62a56ec8ecc");
    assert.deepEqual(config.d1_databases, [{ binding: "DB", database_name: GROK_TARGETS[target].database, database_id: GROK_TARGETS[target].databaseId, migrations_dir: "migrations", migrations_table: "d1_migrations" }]);
    assert.deepEqual(output.commands.apply.slice(2), ["d1", "migrations", "apply", GROK_TARGETS[target].database, "--remote", "--config", output.configPath]);
    assert.throws(() => writeGrokRecoveryPlan(plan, output.directory), /EEXIST/);
    assert.throws(() => writeGrokRecoveryPlan({ ...plan, migrations: [{ name: GROK_RECOVERY, sha256: "0".repeat(64) }] }, join(root, `${target}-changed`)), /PLAN_OR_SOURCE_CHANGED/);
  }
});

test("postflight evidence binds fresh maintained freeze/drain to the reviewed candidate, SQL hashes and plan", t => {
  const db = fixture(t, "production");
  populateLegacy(db);
  const before = evidence("production", snapshot(db));
  const plan = createGrokRecoveryPlan({ target: "production", evidence: before, nowMs: NOW });
  apply(db, GROK_RECOVERY);
  const after = { ...clone(before), observedAt: "2026-10-17T12:01:00.000Z", snapshot: snapshot(db) };
  after.drain.observedAt = "2026-10-17T12:00:30.000Z";
  const nowMs = NOW + 60 * 1000;
  const verify = (changedAfter = after, changedPlan = plan, changedBefore = before) => assertGrokRecoveryPostflightEvidence({ target: "production", before: changedBefore, after: changedAfter, plan: changedPlan, nowMs });
  assert.equal(verify().evidenceScope, "offline-reviewed-evidence");
  for (const [change, code] of [
    [value => { delete value.observedAt; }, /FRESH_SNAPSHOT/],
    [value => { value.observedAt = "2020-01-01T00:00:00.000Z"; }, /FRESH_SNAPSHOT/],
    [value => { value.producersDisabled = false; }, /PRODUCER_FREEZE_DRAIN/],
    [value => { value.drain.inFlightMessages = 1; }, /ZERO_WORK_DRAIN/],
    [value => { value.drain.observedAt = before.drain.observedAt; }, /POSTFLIGHT_EVIDENCE_NOT_LINKED/],
    [value => { value.candidateSha = "b".repeat(40); }, /POSTFLIGHT_EVIDENCE_NOT_LINKED/],
    [value => { delete value.reviewedMigrations; }, /REVIEWED_MIGRATION_HASH/],
    [value => { value.recovery.bookmark = "different-bookmark"; }, /POSTFLIGHT_EVIDENCE_NOT_LINKED/],
  ]) {
    const changed = clone(after); change(changed);
    assert.throws(() => verify(changed), code);
  }
  assert.throws(() => verify(after, null), /REVIEWED_PLAN_REQUIRED/);
  assert.throws(() => verify(after, { ...plan, evidenceSha256: "0".repeat(64) }), /REVIEWED_PLAN_EVIDENCE_MISMATCH/);
  assert.throws(() => verify(after, { ...plan, candidateSha: "b".repeat(40) }), /REVIEWED_PLAN_EVIDENCE_MISMATCH/);
  const changedBefore = clone(before); changedBefore.snapshot.tables.private_feature_25.digest = "0".repeat(64);
  assert.throws(() => verify(after, plan, changedBefore), /REVIEWED_PLAN_EVIDENCE_MISMATCH/);
});

test("a second apply keeps an empty rebuilt table and refuses to rebuild once rows exist", t => {
  const db = fixture(t, "production");
  populateLegacy(db);
  apply(db, GROK_RECOVERY);
  const before = query(db)("SELECT tenant_id, draft_id, license_id, state, confirmation_id, message_id, error_code, updated_at FROM grok_broadcast_recipients ORDER BY tenant_id, draft_id, license_id");
  assert.throws(() => db.exec(sql(GROK_RECOVERY)), /already holds recipient rows/);
  assert.deepEqual(query(db)("SELECT tenant_id, draft_id, license_id, state, confirmation_id, message_id, error_code, updated_at FROM grok_broadcast_recipients ORDER BY tenant_id, draft_id, license_id"), before);
  db.exec("DELETE FROM grok_broadcast_recipients");
  db.exec(sql(GROK_RECOVERY));
  assert.equal(query(db)("SELECT COUNT(*) AS n FROM grok_broadcast_recipients")[0].n, 0);
  assert.ok(query(db)("PRAGMA table_info(grok_broadcast_recipients)").some(row => row.name === "confirmation_id"));
});

test("postflight detects deleted history, altered counters, unrelated schema/data, and changed ledger entries", t => {
  const db = fixture(t, "production");
  populateLegacy(db);
  const before = snapshot(db);
  apply(db, GROK_RECOVERY);
  const check = (statement, code) => {
    db.exec("SAVEPOINT tamper");
    try { db.exec(statement); assert.throws(() => assertGrokRecoveryPostflight("production", before, snapshot(db)), code); }
    finally { db.exec("ROLLBACK TO tamper; RELEASE tamper"); }
  };
  check("DELETE FROM grok_broadcast_recipients WHERE state='sent'", /RECIPIENT_DATA_CHANGED/);
  check("UPDATE grok_broadcast_recipients SET state='failed', error_code='INFERRED_FAILURE' WHERE state='pending'", /RECIPIENT_DATA_CHANGED/);
  check("UPDATE grok_broadcast_drafts SET sent_count=sent_count+pending_count,pending_count=0 WHERE pending_count>0", /EXISTING_DATA_CHANGED/);
  check("UPDATE private_feature_25 SET value='changed'", /EXISTING_DATA_CHANGED/);
  check("DROP TRIGGER private_feature_audit", /UNRELATED_SCHEMA_CHANGED/);
  check("CREATE TABLE unreviewed_feature (id TEXT)", /UNEXPECTED_SCHEMA_ADDED/);
  check("UPDATE d1_migrations SET applied_at=0 WHERE name='0025_private_feature.sql'", /LEDGER_NOT_PRESERVED/);
  check("INSERT INTO d1_migrations (name,applied_at) VALUES ('0030_unreviewed.sql',0)", /LEDGER_NOT_PRESERVED/);
  assert.doesNotThrow(() => assertGrokRecoveryPostflight("production", before, snapshot(db)));
});
