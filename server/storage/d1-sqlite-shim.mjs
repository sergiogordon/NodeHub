/**
 * A D1-shaped adapter over a real SQLite database, for tests only.
 *
 * The D1 adapters' unit tests use hand-written fakes, which prove behaviour but
 * not SQL: a fake accepts any statement that matches its own parser. This shim
 * hands the *real* statements to a real SQLite engine, so the migration's
 * `CREATE TABLE` constraints, unique indexes, `ON CONFLICT` targets and column
 * names are all exercised the way D1 exercises them.
 *
 * It is deliberately not a general D1 emulator. It implements exactly the
 * surface the adapters use: `prepare().bind().all()/first()/run()`, `batch()`,
 * and `exec()` for a migration file.
 */
import { DatabaseSync } from "node:sqlite";

function asBindings(params) {
  // D1 rejects an `undefined` binding ("No value provided for parameter"), so
  // this shim refuses it too: silently coercing to NULL here would let an
  // adapter pass this suite and fail in production.
  for (const value of params) if (value === undefined) throw new Error("D1_SHIM_UNDEFINED_BINDING");
  return params;
}

function statementHandle(database, sql) {
  const statement = database.prepare(sql);
  const build = (params) => ({
    __sql: sql,
    __params: params,
    bind: (...more) => build([...params, ...more]),
    all: async () => ({ success: true, results: statement.all(...asBindings(params)) }),
    first: async () => statement.get(...asBindings(params)) ?? null,
    run: async () => {
      const result = statement.run(...asBindings(params));
      return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
    },
    /** Used by `batch()`: the statement executes once and returns D1-shaped metadata. */
    __execute: () => {
      const results = statement.all(...asBindings(params));
      const changes = Number(database.prepare("SELECT changes() AS changes").get().changes);
      return { results, changes };
    },
  });
  return build([]);
}

/**
 * `NODEHUB_TEST_D1_BACKEND=libsql` runs the same suites against the production
 * libSQL adapter (`libsql-d1.mjs`) over a local libSQL database instead. The
 * default stays node:sqlite.
 */
export function createSqliteD1(options = {}) {
  if (process.env.NODEHUB_TEST_D1_BACKEND === "libsql") {
    if (!libsqlFactory) throw new Error("D1_SHIM_LIBSQL_UNAVAILABLE");
    return libsqlFactory(options);
  }
  return createNodeSqliteD1(options);
}

const libsqlFactory = process.env.NODEHUB_TEST_D1_BACKEND === "libsql"
  ? (await import("./libsql-test-d1.mjs")).createLibsqlTestD1
  : null;

function createNodeSqliteD1({ filePath = ":memory:" } = {}) {
  const database = new DatabaseSync(filePath);
  // The adapters assume the same enforcement D1 applies.
  database.exec("PRAGMA foreign_keys = ON");

  return {
    prepare: (sql) => statementHandle(database, sql),
    /**
     * D1 runs a batch as one transaction, so a constraint failure must roll the
     * whole group back rather than leave half of it applied.
     */
    async batch(statements) {
      database.exec("BEGIN");
      const results = [];
      try {
        for (const item of statements) {
          if (typeof item?.__execute !== "function") throw new Error("D1_SHIM_BATCH_ITEM_INVALID");
          const result = item.__execute();
          results.push({ success: true, meta: { changes: result.changes }, results: result.results });
        }
        database.exec("COMMIT");
      } catch (error) {
        try { database.exec("ROLLBACK"); } catch { /* the original failure is what matters */ }
        throw error;
      }
      return results;
    },
    /** Applies a migration file, which is a multi-statement script. */
    exec: (sql) => { database.exec(sql); return { count: 1, duration: 0 }; },
    close: () => database.close(),
  };
}
