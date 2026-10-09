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
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";

const MIGRATIONS_DIR = new URL("../../migrations/", import.meta.url);

/** Every migration file, in filename order, as `{ name, sql }`. */
export function readMigrations() {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({ name, sql: readFileSync(new URL(name, MIGRATIONS_DIR), "utf8") }));
}

/** The same migrations as one multi-statement SQL string, in filename order. */
export function readMigrationSql() {
  return readMigrations().map((migration) => migration.sql).join("\n");
}

/** Let actual SQLite find complete statements, including trigger BEGIN/END and
 * quoted semicolons. D1 prepare() needs one complete statement, not text split
 * at every semicolon. The scratch database also fails closed on bad migrations. */
export function readD1MigrationStatements({ excludePrefixes = [] } = {}) {
  const scratch = new DatabaseSync(':memory:');
  const output = [];
  try {
    for (const migration of readMigrations().filter(m => !excludePrefixes.some(prefix => m.name.startsWith(prefix)))) {
      let start = 0, lastError;
      for (let i = 0; i < migration.sql.length; i++) {
        if (migration.sql[i] !== ';') continue;
        const candidate = migration.sql.slice(start, i + 1);
        try { scratch.prepare(candidate); } catch (error) { lastError = error; continue; }
        scratch.exec(candidate); output.push(candidate); start = i + 1; lastError = null;
      }
      if (migration.sql.slice(start).replace(/--[^\n]*/g, '').trim()) throw lastError ?? Error('MIGRATION_SQL_INCOMPLETE');
    }
    return output;
  } finally { scratch.close(); }
}
