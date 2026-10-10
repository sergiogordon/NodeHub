import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCAN_MIGRATION, SCAN_SHA256, assertScanInputs, assertScanSql, assertScanSchema, runScanSchema } from "./message-scan-schema.mjs";
const sql = readFileSync(new URL(`../migrations/${SCAN_MIGRATION}`, import.meta.url), "utf8");
const now = Date.parse("2026-10-10T12:00:00Z");
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "scan-schema-test-"));
  const db = new DatabaseSync(":memory:"); t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  db.exec(readFileSync(new URL("../migrations/0010_message_scans.sql", import.meta.url), "utf8"));
  db.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY);" + readFileSync(new URL("../migrations/0030_owner_beta_testing.sql", import.meta.url), "utf8"));
  db.exec("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT, applied_at TEXT);");
  for (const [i, name] of ["0010_message_scans.sql", "0030_owner_beta_testing.sql", "0034_owner_beta_context_consent.sql"].entries()) db.prepare("INSERT INTO d1_migrations VALUES(?,?,?)").run(i + 1, name, "original");
  db.exec("INSERT INTO message_scan_runs(tenant_id,run_id,started_by,started_at,updated_at,state,mode,coverage_state) VALUES('tenant','run','owner','2026-10-10T10:00:00.000Z','2026-10-10T10:00:00.000Z','completed','manual','complete');");
  db.exec("INSERT INTO message_scan_items(tenant_id,dedupe_key,run_id,state,summary,candidate,created_at,updated_at) VALUES('tenant','dedupe','run','waiting','retained fixture','{}','2026-10-10T10:00:00.000Z','2026-10-10T10:00:00.000Z'); INSERT INTO accounts VALUES('owner'); INSERT INTO owner_beta_testing VALUES('owner',0,'revision',NULL,'mutation',0,0)");
  const env = { MESSAGE_SCAN_SCHEMA_TARGET: "beta", MESSAGE_SCAN_SCHEMA_OPERATION: "apply", MESSAGE_SCAN_REVIEWED_HEAD: "a".repeat(40), MESSAGE_SCAN_PAUSED_VERIFIED_AT: "2026-10-10T11:45:00Z", MESSAGE_SCAN_RECOVERY_BOOKMARK: "fixture-bookmark", MESSAGE_SCAN_RECEIPT_OUTPUT: join(directory, "receipt.json") };
  let applied = 0;
  const options = { env, now, q: sql => db.prepare(sql).all().map(row => ({ ...row })), recovery: () => "fixture-bookmark", assertSource: () => {}, apply: () => { applied++; db.exec(sql); db.prepare("INSERT INTO d1_migrations VALUES(4,?,?)").run(SCAN_MIGRATION, "new"); } };
  return { db, env, options, applied: () => applied };
}
test("beta-only0035 applies pinned SQL and preserves real SQLite ledger/rows with exclusive receipt", async t => {
  assertScanSql(sql); assert.throws(() => assertScanSql(sql + "\n"), /HASH_MISMATCH/);
  const f = fixture(t); const result = await runScanSchema(f.options);
  assert.equal(result.sha256, SCAN_SHA256); assert.equal(f.applied(), 1); assert.ok(existsSync(f.env.MESSAGE_SCAN_RECEIPT_OUTPUT));
  assert.equal(result.existingMessageScanRowsPreserved, true);
  for (const cursor of ["", "x".repeat(129)]) assert.throws(() => f.db.prepare("UPDATE message_scan_runs SET next_cursor=?").run(cursor), /CHECK/);
  f.db.prepare("UPDATE message_scan_runs SET next_cursor=?").run("x".repeat(128));
  await assert.rejects(runScanSchema(f.options), /OUTPUT_EXISTS/);
  const inspected = await runScanSchema({ ...f.options, env: { ...f.env, MESSAGE_SCAN_SCHEMA_OPERATION: "inspect" } }); assert.equal(inspected.applied, true);
});
test("production, missing drain/recovery, dirty source and running scan block before apply", async t => {
  const f = fixture(t);
  assert.throws(() => assertScanInputs({ ...f.env, MESSAGE_SCAN_SCHEMA_TARGET: "production" }, now), /BETA_ONLY/);
  assert.throws(() => assertScanInputs({ ...f.env, MESSAGE_SCAN_PAUSED_VERIFIED_AT: "2026-10-10T11:59:00Z" }, now), /DRAIN/);
  await assert.rejects(runScanSchema({ ...f.options, recovery: () => "wrong" }), /RECOVERY_TARGET/);
  await assert.rejects(runScanSchema({ ...f.options, assertSource: () => { throw new Error("dirty source"); } }), /dirty source/);
  f.db.exec("UPDATE message_scan_runs SET state='running'");
  await assert.rejects(runScanSchema(f.options), /PAUSED_REQUIRED/);
  assert.equal(f.applied(), 0); assert.equal(existsSync(f.env.MESSAGE_SCAN_RECEIPT_OUTPUT), false);
});
test("postflight changed history or ledger produces no success receipt", async t => {
  for (const mutate of [db => db.exec("UPDATE message_scan_runs SET mode='changed'"), db => db.exec("DELETE FROM d1_migrations WHERE id=3"), db => db.exec("UPDATE message_scan_items SET summary='changed'"), db => db.exec("UPDATE owner_beta_testing SET mutation_id='changed'")]) {
    const f = fixture(t);
    await assert.rejects(runScanSchema({ ...f.options, apply: () => { f.options.apply(); mutate(f.db); } }), /ROWS_CHANGED|LEDGER_CHANGED/);
    assert.equal(existsSync(f.env.MESSAGE_SCAN_RECEIPT_OUTPUT), false);
  }
});
test("paused control proof refuses enabled beta and exact schema rejects weakened constraint", async t => {
  const f = fixture(t);
  f.db.exec("UPDATE owner_beta_testing SET enabled=1");
  await assert.rejects(runScanSchema(f.options), /PAUSED_REQUIRED/); assert.equal(f.applied(), 0);
  f.db.exec(sql);
  const ddl = f.options.q("SELECT sql FROM sqlite_master WHERE name='message_scan_runs'")[0].sql;
  const columns = f.options.q("PRAGMA table_info(message_scan_runs)");
  assertScanSchema(ddl, columns, true);
  assert.throws(() => assertScanSchema(ddl.replace("BETWEEN 1 AND 128", "BETWEEN 0 AND 999"), columns, true), /SCHEMA_INVALID/);
});
