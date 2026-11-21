#!/usr/bin/env node
/**
 * Apply `migrations/*.sql` to a libSQL (Turso) database, in filename order,
 * the way `wrangler d1 migrations apply` applies them to D1.
 *
 * Dry run by default: it connects, reads the ledger, and lists what would be
 * applied without writing anything (it does not even create the ledger).
 * `--apply` is required to write. Nothing runs this automatically: not CI, not
 * a build, not a deploy hook.
 *
 *   TURSO_DATABASE_URL=libsql://<db>.turso.io TURSO_AUTH_TOKEN=... \
 *     node scripts/libsql-migrate.mjs            # dry run
 *     node scripts/libsql-migrate.mjs --apply    # write
 *   node scripts/libsql-migrate.mjs --url file:./.data/nodehub.db --apply   # local file
 *
 * The token is read only from TURSO_AUTH_TOKEN, never from an argument, so it
 * cannot land in shell history or a process listing, and it is never printed.
 *
 * Ledger: the same table wrangler keeps in D1,
 *   d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE,
 *                 applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)
 * so a database imported from a D1 export carries its ledger over and only the
 * migrations D1 never saw are applied. Each migration file and its ledger row
 * are one transaction: a failing file leaves neither behind.
 */
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openLibsqlD1 } from "../server/storage/libsql-d1.mjs";

export const LEDGER_TABLE = "d1_migrations";
const LEDGER_DDL = `CREATE TABLE IF NOT EXISTS ${LEDGER_TABLE} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`;
const DEFAULT_DIR = new URL("../migrations/", import.meta.url);
const NAME = /^[0-9]{4}_[a-z0-9_]+\.sql$/;

/** Every migration file in filename order, as `{ name, sql }` (wrangler's order). */
export function readMigrationFiles(directory = DEFAULT_DIR) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      if (!NAME.test(name)) throw new Error(`MIGRATION_NAME_INVALID:${name}`);
      return { name, sql: readFileSync(new URL(name, directory), "utf8") };
    });
}

/**
 * Split each file into single statements, so a file can go into one
 * transactional batch with its ledger row. A `;` ends a statement only where
 * SQLite accepts the text so far as a complete statement (trigger bodies keep
 * their inner semicolons). The files are replayed on a scratch database in
 * order, so a statement that names a table an earlier file created still
 * compiles.
 */
export function splitMigrations(migrations) {
  const scratch = new DatabaseSync(":memory:");
  try {
    return migrations.map(({ name, sql }) => {
      const cleaned = sql.replace(/^[ \t]*--.*$/gm, "");
      const statements = [];
      let start = 0;
      for (let index = 0; index < cleaned.length; index += 1) {
        if (cleaned[index] !== ";") continue;
        const candidate = cleaned.slice(start, index + 1);
        try { scratch.prepare(candidate); } catch { continue; }
        // The scratch copy only has to keep later statements compiling; a
        // data-dependent failure here (a constraint on a fixture row) is the
        // real database's to report when the batch runs.
        try { scratch.exec(candidate); } catch { /* reported by the real apply */ }
        if (candidate.trim() !== ";") statements.push(candidate.trim());
        start = index + 1;
      }
      const tail = cleaned.slice(start).trim();
      if (tail) throw new Error(`MIGRATION_SQL_INCOMPLETE:${name}`);
      return { name, statements };
    });
  } finally {
    scratch.close();
  }
}

async function appliedNames(db) {
  const table = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").bind(LEDGER_TABLE).first();
  if (!table) return { ledger: false, names: new Set() };
  const rows = await db.prepare(`SELECT name FROM ${LEDGER_TABLE} ORDER BY id`).all();
  return { ledger: true, names: new Set(rows.results.map((row) => row.name)) };
}

/** What would run: pending files in order, plus ledger rows this directory does not know. */
export async function planMigrations(db, migrations = readMigrationFiles()) {
  const { ledger, names } = await appliedNames(db);
  const known = new Set(migrations.map((migration) => migration.name));
  return {
    ledger,
    applied: migrations.filter((migration) => names.has(migration.name)).map((migration) => migration.name),
    pending: migrations.filter((migration) => !names.has(migration.name)).map((migration) => migration.name),
    unknown: [...names].filter((name) => !known.has(name)),
  };
}

/**
 * Apply pending migrations when `apply` is true; otherwise only plan. Idempotent:
 * an applied file is never run again, and a second run finds nothing pending.
 */
export async function runMigrations(db, { migrations = readMigrationFiles(), apply = false, log = () => {} } = {}) {
  const plan = await planMigrations(db, migrations);
  if (!apply) return { ...plan, appliedNow: [] };
  const split = new Map(splitMigrations(migrations).map((migration) => [migration.name, migration.statements]));
  await db.prepare(LEDGER_DDL).run();
  const appliedNow = [];
  for (const name of plan.pending) {
    const statements = split.get(name);
    await db.batch([
      ...statements.map((sql) => db.prepare(sql)),
      db.prepare(`INSERT INTO ${LEDGER_TABLE} (name) VALUES (?)`).bind(name),
    ]);
    appliedNow.push(name);
    log(`applied ${name}`);
  }
  return { ...plan, ledger: true, appliedNow };
}

function parseArgs(argv) {
  const options = { apply: false, url: process.env.TURSO_DATABASE_URL, directory: DEFAULT_DIR };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") options.apply = true;
    else if (arg === "--dry-run") options.apply = false;
    else if (arg === "--url") options.url = argv[++index];
    else if (arg === "--dir") options.directory = pathToFileURL(`${argv[++index].replace(/\/?$/, "/")}`);
    else if (/^--(auth-)?token/.test(arg)) throw new Error("Pass the token in TURSO_AUTH_TOKEN, never as an argument.");
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!options.url) throw new Error("Set TURSO_DATABASE_URL or pass --url.");
  return options;
}

function describeTarget(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "file:" ? url : `${parsed.protocol}//${parsed.host}`;
  } catch {
    return url === ":memory:" ? url : "(unparseable URL)";
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  // A new local database file needs its directory; remote URLs are untouched.
  if (options.apply && options.url.startsWith("file:")) {
    const path = options.url.startsWith("file://") ? fileURLToPath(options.url) : resolve(options.url.slice("file:".length));
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = await openLibsqlD1({ url: options.url, authToken: process.env.TURSO_AUTH_TOKEN });
  try {
    const result = await runMigrations(db, { migrations: readMigrationFiles(options.directory), apply: options.apply, log: (line) => console.log(line) });
    console.log(JSON.stringify({
      target: describeTarget(options.url),
      mode: options.apply ? "apply" : "dry-run",
      ledgerPresent: result.ledger,
      alreadyApplied: result.applied.length,
      pending: options.apply ? [] : result.pending,
      appliedNow: result.appliedNow,
      unknownLedgerRows: result.unknown,
    }, null, 2));
    if (!options.apply && result.pending.length > 0) console.log("Dry run: nothing was written. Re-run with --apply to apply the pending migrations.");
  } finally {
    db.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(`libsql-migrate failed: ${error?.message ?? error}`);
    process.exitCode = 1;
  });
}
