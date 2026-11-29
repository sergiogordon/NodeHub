/**
 * The committed migrations, read from disk for the real-SQLite fixtures.
 *
 * Five suites build a database by replaying `migrations/*.sql`. They used to
 * name the files explicitly, so every new migration was a five-file edit and a
 * fixture could quietly keep a schema the request path no longer builds. Reading
 * the directory instead makes the next migration a one-file change.
 *
 * Order is filename order, which is the order `0001_`, `0002_`, `0003_`, ...
 * sorts in, and the order `npx wrangler d1 migrations apply` applies them.
 *
 * Two shapes, because the fixtures need both: `readMigrations()` returns the
 * files individually (one suite asserts against `0002` on its own), and
 * `readMigrationSql()` returns the same files joined into the single
 * multi-statement string `db.exec()` takes.
 */
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS_DIR = new URL("../../migrations/", import.meta.url);

/** Every migration file, in filename order, as `{ name, sql }`. */
export function readMigrations() {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort()
    .filter((name) => !skippedPrefixes().some((prefix) => name.startsWith(prefix)))
    .map((name) => ({ name, sql: readFileSync(new URL(name, MIGRATIONS_DIR), "utf8") }));
}

/**
 * Opt-in: NODEHUB_TEST_SKIP_MIGRATIONS="0047,0048" drops those migration files
 * from every fixture built here, so a run can guarantee a given migration is
 * never replayed, even into an in-memory database. Unset by default.
 */
function skippedPrefixes() {
  return (process.env.NODEHUB_TEST_SKIP_MIGRATIONS ?? "").split(",").map((value) => value.trim()).filter(Boolean);
}

/** The same migrations as one multi-statement SQL string, in filename order. */
export function readMigrationSql() {
  return readMigrations().map((migration) => migration.sql).join("\n");
}

/** Strip line comments, then split on `;` only where SQLite accepts a full statement (handles triggers). */
export function migrationStatementsForD1(sql) {
  const cleaned = sql.replace(/^[ \t]*--.*$/gm, "");
  const scratch = new DatabaseSync(":memory:");
  const statements = [];
  let start = 0;
  try {
    for (let index = 0; index < cleaned.length; index += 1) {
      if (cleaned[index] !== ";") continue;
      const candidate = cleaned.slice(start, index + 1);
      try {
        scratch.prepare(candidate);
      } catch {
        continue;
      }
      scratch.exec(candidate);
      statements.push(candidate);
      start = index + 1;
    }
    const tail = cleaned.slice(start).trim();
    if (tail) throw new Error(`MIGRATION_SQL_INCOMPLETE:${tail.slice(0, 120)}`);
    return statements;
  } finally {
    scratch.close();
  }
}

export async function runMigrationStatements(db, { sql, excludePrefixes = [] } = {}) {
  const migrationSql = sql ?? readMigrations()
    .filter(item => !excludePrefixes.some(prefix => item.name.startsWith(prefix)))
    .map(item => item.sql)
    .join("\n");
  for (const candidate of migrationStatementsForD1(migrationSql)) {
    await db.prepare(candidate).run();
  }
}

export function migrationSqlAsStatementList({ excludePrefixes = [] } = {}) {
  const sql = readMigrations()
    .filter(item => !excludePrefixes.some(prefix => item.name.startsWith(prefix)))
    .map(item => item.sql)
    .join("\n");
  return migrationStatementsForD1(sql);
}
