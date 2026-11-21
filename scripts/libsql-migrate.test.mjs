import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { openLibsqlD1 } from "../server/storage/libsql-d1.mjs";
import { LEDGER_TABLE, planMigrations, readMigrationFiles, runMigrations, splitMigrations } from "./libsql-migrate.mjs";

const SCRIPT = fileURLToPath(new URL("./libsql-migrate.mjs", import.meta.url));

async function schemaOf(db) {
  const rows = await db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> ? ORDER BY type, name").bind(LEDGER_TABLE).all();
  return rows.results.map((row) => `${row.type}:${row.name}`);
}

test("splitting keeps every statement, trigger bodies included, and matches executing the files whole", () => {
  const migrations = readMigrationFiles();
  const split = splitMigrations(migrations);
  assert.equal(split.length, migrations.length);
  const whole = new DatabaseSync(":memory:");
  const pieces = new DatabaseSync(":memory:");
  for (const migration of migrations) whole.exec(migration.sql);
  for (const migration of split) for (const sql of migration.statements) pieces.exec(sql);
  // Comment lines are stripped before splitting, so compare the stored DDL
  // without them.
  const normal = (sql) => (sql ?? "").replace(/^[ \t]*--.*$/gm, "").replace(/\s+/g, " ").trim();
  const names = (db) => db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all().map((row) => `${row.type}:${row.name}:${normal(row.sql)}`);
  assert.deepEqual(names(pieces), names(whole));
  const triggers = split.flatMap((migration) => migration.statements).filter((sql) => /^CREATE TRIGGER/i.test(sql));
  assert.ok(triggers.length > 0);
  for (const trigger of triggers) assert.match(trigger, /END;$/);
});

test("dry run writes nothing, not even the ledger", async (t) => {
  const db = await openLibsqlD1({ url: ":memory:" });
  t.after(() => db.close());
  const result = await runMigrations(db);
  assert.equal(result.ledger, false);
  assert.equal(result.pending.length, readMigrationFiles().length);
  assert.deepEqual(result.appliedNow, []);
  assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name = ?").bind(LEDGER_TABLE).first(), null);
  assert.deepEqual(await schemaOf(db), []);
});

test("apply builds the same schema D1 gets, records every file, and a second run is a no-op", async (t) => {
  const db = await openLibsqlD1({ url: ":memory:" });
  t.after(() => db.close());
  const migrations = readMigrationFiles();
  const first = await runMigrations(db, { apply: true });
  assert.deepEqual(first.appliedNow, migrations.map((migration) => migration.name));
  const reference = new DatabaseSync(":memory:");
  for (const migration of migrations) reference.exec(migration.sql);
  const expected = reference.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((row) => `${row.type}:${row.name}`);
  assert.deepEqual(await schemaOf(db), expected);
  const ledger = await db.prepare(`SELECT name, applied_at FROM ${LEDGER_TABLE} ORDER BY id`).all();
  assert.deepEqual(ledger.results.map((row) => row.name), migrations.map((migration) => migration.name));
  assert.ok(ledger.results.every((row) => typeof row.applied_at === "string" && row.applied_at));
  const second = await runMigrations(db, { apply: true });
  assert.deepEqual(second.pending, []);
  assert.deepEqual(second.appliedNow, []);
});

test("a database carrying a wrangler ledger only gets what D1 never saw", async (t) => {
  const db = await openLibsqlD1({ url: ":memory:" });
  t.after(() => db.close());
  const migrations = readMigrationFiles();
  const cut = migrations.length - 3;
  // A D1 export: the earlier files applied and recorded by wrangler.
  await db.exec(`CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP);`);
  for (const migration of migrations.slice(0, cut)) {
    await db.exec(migration.sql);
    await db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind(migration.name).run();
  }
  await db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind("9999_from_another_branch.sql").run();
  const plan = await planMigrations(db, migrations);
  assert.deepEqual(plan.pending, migrations.slice(cut).map((migration) => migration.name));
  assert.deepEqual(plan.unknown, ["9999_from_another_branch.sql"]);
  const result = await runMigrations(db, { migrations, apply: true });
  assert.deepEqual(result.appliedNow, migrations.slice(cut).map((migration) => migration.name));
});

test("a failing migration leaves neither its statements nor its ledger row", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "nodehub-migrate-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const migrations = [
    { name: "0001_ok.sql", sql: "CREATE TABLE a (id TEXT PRIMARY KEY);\nINSERT INTO a (id) VALUES ('x');" },
    { name: "0002_bad.sql", sql: "CREATE TABLE b (id TEXT PRIMARY KEY);\nINSERT INTO a (id) VALUES ('x');" },
  ];
  const db = await openLibsqlD1({ url: pathToFileURL(join(directory, "db.sqlite")).href });
  t.after(() => db.close());
  await assert.rejects(runMigrations(db, { migrations, apply: true }), /UNIQUE constraint failed/);
  assert.deepEqual((await db.prepare(`SELECT name FROM ${LEDGER_TABLE}`).all()).results, [{ name: "0001_ok.sql" }]);
  assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name = 'b'").first(), null);
});

test("the CLI is a dry run by default, refuses a token argument, and never prints the token", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "nodehub-migrate-cli-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const migrationsDir = join(directory, "migrations");
  mkdirSync(migrationsDir);
  writeFileSync(join(migrationsDir, "0001_one.sql"), "CREATE TABLE one (id TEXT PRIMARY KEY);\n");
  const url = pathToFileURL(join(directory, "cli.db")).href;
  const env = { ...process.env, TURSO_AUTH_TOKEN: "synthetic-token-never-printed", TURSO_DATABASE_URL: "" };
  delete env.NODE_TEST_CONTEXT;
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: "utf8" });

  const dry = run("--url", url, "--dir", migrationsDir);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /"mode": "dry-run"/);
  assert.match(dry.stdout, /0001_one\.sql/);
  const applied = run("--url", url, "--dir", migrationsDir, "--apply");
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /"appliedNow": \[\s*"0001_one\.sql"/);
  const again = run("--url", url, "--dir", migrationsDir, "--apply");
  assert.match(again.stdout, /"appliedNow": \[\]/);
  for (const output of [dry, applied, again]) assert.doesNotMatch(`${output.stdout}${output.stderr}`, /synthetic-token-never-printed/);

  const tokenArg = run("--url", url, "--token", "x");
  assert.equal(tokenArg.status, 1);
  assert.match(tokenArg.stderr, /TURSO_AUTH_TOKEN/);
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /TURSO_DATABASE_URL/);
});
