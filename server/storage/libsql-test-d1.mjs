/**
 * Test-only: the production libSQL D1 adapter over a local libSQL database,
 * created synchronously so it can stand in for `createSqliteD1()`.
 *
 * `d1-sqlite-shim.mjs` returns this when `NODEHUB_TEST_D1_BACKEND=libsql`, so
 * the existing real-SQL suites run unchanged against the libSQL engine and the
 * exact adapter Vercel uses (`libsql-d1.mjs`), not a second copy of the tests.
 *
 * The client has a single connection, so an `exec()` a suite does not await
 * still completes before the next statement borrows the connection.
 */
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { createLibsqlD1, createLocalLibsqlExecutor } from "./libsql-d1.mjs";

export function libsqlUrlForPath(filePath = ":memory:") {
  if (filePath === ":memory:") return ":memory:";
  return pathToFileURL(isAbsolute(filePath) ? filePath : resolve(filePath)).href;
}

export function createLibsqlTestD1({ filePath = ":memory:" } = {}) {
  const client = createClient({ url: libsqlUrlForPath(filePath), concurrency: 1, intMode: "number" });
  const db = createLibsqlD1({ executor: createLocalLibsqlExecutor({ client }) });
  return {
    ...db,
    // Suites that do not await `exec()` must still see a failing migration.
    exec(sql) {
      const pending = db.exec(sql);
      pending.catch((error) => { process.emitWarning(`libsql test exec failed: ${error?.message}`); });
      return pending;
    },
  };
}
