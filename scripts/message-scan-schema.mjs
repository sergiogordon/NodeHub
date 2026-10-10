import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertReceiptOutputAvailable, writeLocalApplyReceipt } from "./license-pass-release-receipts.mjs";

export const SCAN_MIGRATION = "0035_message_scan_continuation.sql";
export const SCAN_SHA256 = "b0d6e26c0bd8548c1f2a45d2e19ab34d47d882e6f0f9f72dbc7dd374c662fb1c";
export const SCAN_DATABASE_ID = "167f457a-fded-49a3-94ab-2d5b00b95869";
const DATABASE = "nodehub-staging";
const TABLES = ["message_scan_runs", "message_scan_items", "owner_beta_testing"];
const hash = value => createHash("sha256").update(value).digest("hex");
const normalize = sql => sql.replace(/--[^\n]*/g, "").replace(/IF NOT EXISTS\s*/gi, "").replace(/\s+/g, " ").replace(/;$/, "").trim();
export function assertScanSql(sql) { if (hash(sql) !== SCAN_SHA256) throw new Error("SCAN_SQL_HASH_MISMATCH"); }
export function assertScanLedger(before, after = null) {
  if (!Array.isArray(before) || before.some(row => typeof row.name !== "string") || new Set(before.map(row => row.name)).size !== before.length
    || !before.some(row => row.name === "0010_message_scans.sql") || !before.some(row => row.name === "0030_owner_beta_testing.sql")
    || before.some(row => row.name.startsWith("0035_") && row.name !== SCAN_MIGRATION)) throw new Error("SCAN_LEDGER_INVALID");
  if (after && (before.some(row => row.name === SCAN_MIGRATION) || after.length !== before.length + 1
    || after.filter(row => row.name === SCAN_MIGRATION).length !== 1
    || before.some(row => {
      const matches = after.filter(candidate => candidate.name === row.name);
      return matches.length !== 1 || JSON.stringify(row) !== JSON.stringify(matches[0]);
    }))) throw new Error("SCAN_LEDGER_CHANGED");
}
export function assertScanSchema(sql, columns, applied) {
  const base = readFileSync(new URL("../migrations/0010_message_scans.sql", import.meta.url), "utf8").match(/CREATE TABLE IF NOT EXISTS message_scan_runs[\s\S]*?;/)[0];
  const cursor = columns.filter(row => row.name === "next_cursor");
  if (applied) {
    if (cursor.length !== 1 || cursor[0].type !== "TEXT" || cursor[0].notnull !== 0 || cursor[0].dflt_value !== null || cursor[0].pk !== 0) throw new Error("SCAN_SCHEMA_INVALID");
    const stripped = normalize(sql).replace(/,\s*next_cursor TEXT\s+CHECK\s*\(next_cursor IS NULL OR length\(next_cursor\) BETWEEN 1 AND 128\)/, "");
    if (stripped !== normalize(base)) throw new Error("SCAN_SCHEMA_INVALID");
  } else if (cursor.length || normalize(sql) !== normalize(base)) throw new Error("SCAN_SCHEMA_COLLISION");
}
export function assertBetaPaused(rows, running) {
  if (!Array.isArray(rows) || rows.some(row => row.enabled !== 0 || !Number.isSafeInteger(row.updated_at) || row.updated_at < 0)
    || running !== 0) throw new Error("SCAN_BETA_PAUSED_REQUIRED");
}
export function scanRowsDigest(rows, columns) {
  return hash(JSON.stringify(rows.map(row => JSON.stringify(columns.map(column => row[column]))).sort()));
}
export function assertScanInputs(env, now = Date.now()) {
  if (env.MESSAGE_SCAN_SCHEMA_TARGET !== "beta" || !["inspect", "apply"].includes(env.MESSAGE_SCAN_SCHEMA_OPERATION ?? "inspect")) throw new Error("SCAN_BETA_ONLY");
  if (env.MESSAGE_SCAN_SCHEMA_OPERATION !== "apply") return;
  if (!/^[a-f0-9]{40}$/.test(env.MESSAGE_SCAN_REVIEWED_HEAD ?? "")) throw new Error("SCAN_REVIEWED_HEAD_REQUIRED");
  const paused = Date.parse(env.MESSAGE_SCAN_PAUSED_VERIFIED_AT);
  if (!Number.isFinite(paused) || now - paused < 600000 || now - paused > 86400000) throw new Error("SCAN_PAUSE_DRAIN_REQUIRED");
  if (!/^[A-Za-z0-9:_-]{8,256}$/.test(env.MESSAGE_SCAN_RECOVERY_BOOKMARK ?? "")) throw new Error("SCAN_RECOVERY_BOOKMARK_REQUIRED");
  assertReceiptOutputAvailable(env.MESSAGE_SCAN_RECEIPT_OUTPUT);
}
// All remote effects are confined to this adapter. Tests inject a local SQLite
// adapter into the same operation, including failures before/after apply.
export async function runScanSchema({ env, q, apply, recovery, assertSource, now = Date.now() }) {
  assertScanInputs(env, now);
  const ledger = q("SELECT * FROM d1_migrations ORDER BY id"); assertScanLedger(ledger);
  const applied = ledger.some(row => row.name === SCAN_MIGRATION);
  const schema = () => assertScanSchema(q("SELECT sql FROM sqlite_master WHERE name='message_scan_runs' AND type='table'")[0]?.sql ?? "", q("PRAGMA table_info(message_scan_runs)"), applied);
  schema();
  const integrity = () => {
    const check = q("PRAGMA quick_check");
    if (check.length !== 1 || check[0].quick_check !== "ok" || q("PRAGMA foreign_key_check").length) throw new Error("SCAN_INTEGRITY_FAILED");
  };
  integrity();
  const paused = () => {
    const rows = q("SELECT * FROM owner_beta_testing");
    assertBetaPaused(rows, q("SELECT COUNT(*) AS n FROM message_scan_runs WHERE state='running'")[0]?.n);
    const verified = env.MESSAGE_SCAN_SCHEMA_OPERATION === "apply" ? Date.parse(env.MESSAGE_SCAN_PAUSED_VERIFIED_AT) : now;
    if (rows.some(row => row.updated_at > verified)) throw new Error("SCAN_PAUSE_DRAIN_REQUIRED");
    return rows;
  };
  paused();
  if ((env.MESSAGE_SCAN_SCHEMA_OPERATION ?? "inspect") === "inspect") return { target: "beta", databaseId: SCAN_DATABASE_ID, applied, migration: SCAN_MIGRATION, sha256: SCAN_SHA256, paused: true };
  if (applied) throw new Error("SCAN_ALREADY_APPLIED_REVIEW_ORIGINAL_RECEIPT");
  assertSource(env.MESSAGE_SCAN_REVIEWED_HEAD);
  if (await recovery(env.MESSAGE_SCAN_PAUSED_VERIFIED_AT) !== env.MESSAGE_SCAN_RECOVERY_BOOKMARK) throw new Error("SCAN_RECOVERY_TARGET_MISMATCH");
  const before = Object.fromEntries(TABLES.map(table => {
    const columns = q(`PRAGMA table_info(${table})`).map(row => row.name);
    if (!columns.length || columns.some(name => !/^[a-z_]+$/.test(name))) throw new Error("SCAN_COLUMNS_INVALID");
    const rows = q(`SELECT * FROM ${table}`);
    return [table, { columns, count: rows.length, digest: scanRowsDigest(rows, columns) }];
  }));
  paused();
  await apply();
  assertScanLedger(ledger, q("SELECT * FROM d1_migrations ORDER BY id"));
  assertScanSchema(q("SELECT sql FROM sqlite_master WHERE name='message_scan_runs' AND type='table'")[0]?.sql ?? "", q("PRAGMA table_info(message_scan_runs)"), true);
  if (q("SELECT COUNT(*) AS n FROM message_scan_runs WHERE next_cursor IS NOT NULL")[0]?.n !== 0) throw new Error("SCAN_CURSOR_IMPORT_CHANGED");
  for (const [table, baseline] of Object.entries(before)) {
    const columns = q(`PRAGMA table_info(${table})`).map(row => row.name);
    const expected = table === "message_scan_runs" ? [...baseline.columns, "next_cursor"] : baseline.columns;
    if (JSON.stringify(columns) !== JSON.stringify(expected)) throw new Error("SCAN_COLUMNS_CHANGED");
    const rows = q(`SELECT ${baseline.columns.join(",")} FROM ${table}`);
    if (rows.length !== baseline.count || scanRowsDigest(rows, baseline.columns) !== baseline.digest) throw new Error("SCAN_ROWS_CHANGED");
  }
  integrity(); paused();
  const receipt = { target: "beta", databaseId: SCAN_DATABASE_ID, reviewedHead: env.MESSAGE_SCAN_REVIEWED_HEAD, migration: SCAN_MIGRATION, sha256: SCAN_SHA256, result: "applied-and-verified", migrationLedgerPreserved: true, existingMessageScanRowsPreserved: true, betaTestingRowsPreserved: true, betaPaused: true };
  return { ...receipt, receiptSha256: writeLocalApplyReceipt(env.MESSAGE_SCAN_RECEIPT_OUTPUT, receipt) };
}
async function main() {
  const env = process.env; assertScanInputs(env);
  const sql = readFileSync(new URL(`../migrations/${SCAN_MIGRATION}`, import.meta.url), "utf8"); assertScanSql(sql);
  const directory = mkdtempSync(join(tmpdir(), "nodehub-scan-schema-"));
  try {
    writeFileSync(join(directory, SCAN_MIGRATION), sql, { mode: 0o600 });
    const config = join(directory, "beta.json");
    writeFileSync(config, JSON.stringify({ name: "nodehub-scan-schema", compatibility_date: "2026-09-14", d1_databases: [{ binding: "DB", database_name: DATABASE, database_id: SCAN_DATABASE_ID, migrations_dir: directory }] }), { mode: 0o600 });
    const run = args => {
      try { return execFileSync(process.execPath, [fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url)), "d1", ...args, "--config", config, ...(args[0] === "time-travel" ? [] : ["--remote"])], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, env: { ...env, CI: "true", WRANGLER_SEND_METRICS: "false" } }); }
      catch { throw new Error("SCAN_REMOTE_OPERATION_FAILED"); }
    };
    const q = sql => {
      const result = JSON.parse(run(["execute", DATABASE, "--command", sql, "--json"]));
      if (!Array.isArray(result) || result.length !== 1 || result[0].success !== true || !Array.isArray(result[0].results)) throw new Error("SCAN_QUERY_FAILED");
      return result[0].results;
    };
    const result = await runScanSchema({ env, q, apply: () => run(["migrations", "apply", DATABASE]), recovery: timestamp => JSON.parse(run(["time-travel", "info", DATABASE, "--timestamp", timestamp, "--json"])).bookmark,
      assertSource: head => {
        if (execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() !== head || execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" }).trim()) throw new Error("SCAN_CLEAN_REVIEWED_HEAD_REQUIRED");
      } });
    console.log(JSON.stringify(result));
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
