/**
 * A production D1-compatible database over libSQL (Turso), for the
 * `vercel-functions` deployment shape.
 *
 * The D1 adapters in this directory only use a small, fixed part of the D1 API:
 * `prepare(sql).bind(...).all()/first()/run()`, a transactional
 * `batch(statements)`, and `exec(sql)` for a multi-statement migration. This
 * module implements exactly that surface, with the same contract the test-only
 * `d1-sqlite-shim.mjs` proves against node:sqlite:
 *
 *   - an `undefined` binding is refused (D1 rejects it; coercing to NULL would
 *     let an adapter pass here and fail on D1),
 *   - `batch()` is one transaction: a failing statement rolls the whole group
 *     back and the original error is rethrown,
 *   - results are D1-shaped: `all()` → `{ success, results, meta }`, `first()`
 *     → plain row object or `null`, `run()` → `{ success, results, meta }` with
 *     `meta.changes` and `meta.last_row_id`,
 *   - SQLite error messages ("UNIQUE constraint failed: ...") are preserved,
 *     because adapters classify constraint failures by message.
 *
 * Foreign keys: D1 enforces them on every query; SQLite and libSQL do not
 * unless `PRAGMA foreign_keys = ON` is set on the connection, outside a
 * transaction. The remote executor therefore opens every Hrana stream with that
 * pragma as the first batch step, ahead of `BEGIN`, and the local executor runs
 * it once on its single connection. Without this, `ON DELETE CASCADE` and the
 * account references `0003_account_foreign_keys.sql` relies on would silently
 * stop being database facts.
 *
 * Two executors:
 *   - remote (`libsql://`, `https://`, loopback `http://`): `@libsql/hrana-client`
 *     over HTTP, one pipelined request per operation. This is what runs on
 *     Vercel. It does not load the native libSQL binary.
 *   - local (`file:` / `:memory:`): `@libsql/client` with a single connection,
 *     for tests and local development against a file database.
 */
import { BatchCond, openHttp } from "@libsql/hrana-client";

const FOREIGN_KEYS_ON = "PRAGMA foreign_keys = ON";
const STATEMENT = Symbol("libsql-d1.statement");
const RETURNING_WRITE = /^\s*(INSERT|UPDATE|DELETE|REPLACE|WITH)\b[\s\S]*\bRETURNING\b/i;

/**
 * SQLite's change counter keeps the last write's value across a later read on
 * the same connection, and both libSQL transports surface it. D1 reports 0 for
 * a read, so a statement that returns rows only reports changes when it is a
 * `... RETURNING` write.
 */
function changesFor(sql, columnCount, reported) {
  return columnCount === 0 || RETURNING_WRITE.test(sql) ? reported : 0;
}

function refuseUndefined(params) {
  for (const value of params) if (value === undefined) throw new Error("LIBSQL_D1_UNDEFINED_BINDING");
  return params;
}

function toPlainRow(row, columns) {
  const plain = {};
  for (let index = 0; index < columns.length; index += 1) plain[columns[index]] = row[index];
  return plain;
}

/** Normalize either executor's per-statement result into one internal shape. */
function normalizedResult({ columns, rows, changes, lastRowId }) {
  return {
    results: rows.map((row) => toPlainRow(row, columns)),
    changes: Number(changes ?? 0),
    lastRowId: lastRowId === undefined || lastRowId === null ? 0 : Number(lastRowId),
  };
}

// Duration is reported as 0: nothing in the application reads it, and a
// wall-clock value would make otherwise identical results compare unequal.
function d1Meta(result) {
  return {
    changes: result.changes,
    last_row_id: result.lastRowId,
    changed_db: result.changes > 0,
    duration: 0,
    rows_read: result.results.length,
    rows_written: result.changes,
  };
}

/**
 * Wrap an executor in the D1 surface. An executor implements:
 *   run(statements, { transaction }) → Promise<Array<{ results, changes, lastRowId }>>
 *   exec(sql) → Promise<void>
 *   close() → void
 */
export function createLibsqlD1({ executor } = {}) {
  if (!executor || typeof executor.run !== "function" || typeof executor.exec !== "function") throw new Error("LIBSQL_D1_EXECUTOR_REQUIRED");

  const statement = (sql, params) => {
    const single = async () => {
      const [result] = await executor.run([{ sql, args: refuseUndefined(params) }], { transaction: false });
      return result;
    };
    // Plain and unfrozen, like a D1 prepared statement: callers may wrap it.
    return {
      __sql: sql,
      __params: params,
      // A wrapper that forwards only `__execute` (as statement wrappers written
      // for the node:sqlite shim do) still hands `batch()` this exact statement.
      __execute: () => ({ [STATEMENT]: { sql, args: params } }),
      bind: (...more) => statement(sql, [...params, ...more]),
      async all() {
        const result = await single();
        return { success: true, results: result.results, meta: d1Meta(result) };
      },
      async first(column) {
        const result = await single();
        const row = result.results[0] ?? null;
        if (row === null) return null;
        return typeof column === "string" ? (row[column] ?? null) : row;
      },
      async run() {
        const result = await single();
        return { success: true, results: result.results, meta: d1Meta(result) };
      },
      async raw() {
        const result = await single();
        return result.results.map((row) => Object.values(row));
      },
    };
  };

  const batchItem = (item) => {
    if (item && typeof item.__sql === "string" && Array.isArray(item.__params)) return { sql: item.__sql, args: refuseUndefined(item.__params) };
    const described = typeof item?.__execute === "function" ? item.__execute()?.[STATEMENT] : null;
    if (described && typeof described.sql === "string" && Array.isArray(described.args)) return { sql: described.sql, args: refuseUndefined(described.args) };
    throw new Error("LIBSQL_D1_BATCH_ITEM_INVALID");
  };

  // Not frozen: like a D1 binding, callers (and tests) may wrap methods.
  return {
    prepare(sql) {
      if (typeof sql !== "string" || !sql.trim()) throw new Error("LIBSQL_D1_SQL_REQUIRED");
      return statement(sql, []);
    },
    /** One transaction, like D1: all statements commit or none do. */
    async batch(statements) {
      if (!Array.isArray(statements)) throw new Error("LIBSQL_D1_BATCH_INVALID");
      if (statements.length === 0) return [];
      const items = statements.map(batchItem);
      const results = await executor.run(items, { transaction: true });
      return results.map((result) => ({ success: true, results: result.results, meta: d1Meta(result) }));
    },
    /** Applies a multi-statement script (a migration file). Not transactional, like D1's `exec`. */
    async exec(sql) {
      if (typeof sql !== "string") throw new Error("LIBSQL_D1_SQL_REQUIRED");
      const startedAt = Date.now();
      await executor.exec(sql);
      return { count: 1, duration: Date.now() - startedAt };
    },
    close: () => executor.close?.(),
  };
}

/**
 * Remote executor over Hrana HTTP. `client` may be injected (tests); otherwise
 * one is opened from `url` and `authToken`.
 */
export function createRemoteLibsqlExecutor({ url, authToken, client } = {}) {
  const hrana = client ?? openHttp(remoteHttpUrl(url), authToken);
  let versionPromise = null;
  const version = () => {
    versionPromise ??= Promise.resolve(hrana.getVersion()).catch((error) => { versionPromise = null; throw error; });
    return versionPromise;
  };

  async function run(statements, { transaction }) {
    const protocolVersion = await version();
    const stream = hrana.openStream();
    let closed = false;
    try {
      const batch = stream.batch(false);
      // Per stream and outside the transaction, or SQLite ignores it.
      const pragma = batch.step();
      const pragmaPromise = pragma.run(FOREIGN_KEYS_ON);
      let previous = pragma;
      let beginPromise = null;
      if (transaction) {
        const begin = batch.step().condition(BatchCond.ok(previous));
        beginPromise = begin.run("BEGIN IMMEDIATE");
        previous = begin;
      }
      const statementPromises = statements.map(({ sql, args }) => {
        const step = batch.step().condition(BatchCond.ok(previous));
        // A statement that ended the transaction itself must not let the rest
        // run in autocommit mode (Hrana v3 and later can check this).
        if (transaction && protocolVersion >= 3) step.condition(BatchCond.not(BatchCond.isAutocommit(batch)));
        const promise = step.query([sql, args]);
        previous = step;
        return promise;
      });
      let commitPromise = null;
      if (transaction) {
        const commit = batch.step().condition(BatchCond.ok(previous));
        if (protocolVersion >= 3) commit.condition(BatchCond.not(BatchCond.isAutocommit(batch)));
        commitPromise = commit.run("COMMIT");
        batch.step().condition(BatchCond.not(BatchCond.ok(commit))).run("ROLLBACK").catch(() => undefined);
      }
      // Observe every step so a rejected one never becomes an unhandled rejection.
      const settled = Promise.allSettled([pragmaPromise, beginPromise, ...statementPromises, commitPromise].filter(Boolean));
      // Close right after queuing the batch, as @libsql/client does, so the
      // HTTP transport pipelines open + batch + close into one request.
      const executed = batch.execute();
      stream.closeGracefully();
      closed = true;
      await executed;
      await settled;
      await pragmaPromise;
      if (beginPromise) await beginPromise;
      const results = [];
      for (let index = 0; index < statementPromises.length; index += 1) {
        const rows = await statementPromises[index];
        // A skipped step (condition false) resolves undefined: an earlier step failed.
        if (rows === undefined) throw new Error("LIBSQL_D1_BATCH_ROLLED_BACK");
        const columns = rows.columnNames.map((name, column) => name ?? String(column));
        const changes = changesFor(statements[index].sql, columns.length, rows.affectedRowCount);
        results.push(normalizedResult({ columns, rows: rows.rows, changes, lastRowId: changes > 0 ? rows.lastInsertRowid : 0 }));
      }
      if (commitPromise && (await commitPromise) === undefined) throw new Error("LIBSQL_D1_BATCH_ROLLED_BACK");
      return results;
    } finally {
      if (!closed) stream.closeGracefully();
    }
  }

  async function exec(sql) {
    const stream = hrana.openStream();
    const done = stream.sequence(`${FOREIGN_KEYS_ON};\n${sql}`);
    stream.closeGracefully();
    await done;
  }

  return Object.freeze({ run, exec, close: () => hrana.close() });
}

/**
 * Local executor over `@libsql/client` (a `file:` or `:memory:` client). The
 * client must be created with `concurrency: 1` so the foreign-key pragma, set
 * once here, holds for every operation.
 *
 * libSQL's local client reports `rowsAffected = 0` for a statement that
 * returns rows (`... RETURNING`), where D1 reports the real count, so every
 * operation runs as a client batch with `changes()` / `last_insert_rowid()`
 * read on the same connection right after each statement.
 */
export function createLocalLibsqlExecutor({ client } = {}) {
  if (!client || typeof client.batch !== "function") throw new Error("LIBSQL_D1_CLIENT_REQUIRED");
  let ready = null;
  const init = () => { ready ??= client.execute(FOREIGN_KEYS_ON); return ready; };
  const counters = "SELECT changes() AS changes, last_insert_rowid() AS last_row_id";

  async function run(statements, { transaction }) {
    await init();
    // A lone statement runs as itself (autocommit), so statements that cannot
    // run inside a transaction (`VACUUM INTO`) behave as they do on D1. Only a
    // `... RETURNING` write needs the batch below to read its real count.
    if (!transaction && statements.length === 1 && !RETURNING_WRITE.test(statements[0].sql)) {
      const set = await client.execute(statements[0]);
      return [normalizedResult({ columns: set.columns, rows: set.rows, changes: set.rowsAffected, lastRowId: set.columns.length === 0 ? set.lastInsertRowid : 0 })];
    }
    const expanded = statements.flatMap(({ sql, args }) => [{ sql, args }, counters]);
    // A non-transactional single statement is still autocommit in effect: the
    // batch only exists to read its counters on the same connection.
    const resultSets = await client.batch(expanded, transaction ? "write" : "deferred");
    const results = [];
    for (let index = 0; index < resultSets.length; index += 2) {
      const set = resultSets[index];
      const count = resultSets[index + 1].rows[0];
      const changes = changesFor(statements[index / 2].sql, set.columns.length, count[0]);
      results.push(normalizedResult({ columns: set.columns, rows: set.rows, changes, lastRowId: changes > 0 ? count[1] : 0 }));
    }
    return results;
  }

  async function exec(sql) {
    await init();
    await client.executeMultiple(sql);
  }

  return Object.freeze({ run, exec, close: () => client.close() });
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Map a Turso URL to the Hrana HTTP endpoint. Plain HTTP is accepted only on loopback. */
export function remoteHttpUrl(value) {
  let url;
  try { url = new URL(String(value ?? "")); } catch { throw new Error("LIBSQL_URL_INVALID"); }
  if (url.username || url.password) throw new Error("LIBSQL_URL_INVALID");
  if (url.search || url.hash) throw new Error("LIBSQL_URL_INVALID");
  // `libsql:` is not a special scheme, so the URL setter cannot switch it to
  // `https:`; rebuild from the parsed host and path instead.
  const path = url.pathname && url.pathname !== "/" ? url.pathname : "/";
  if ((url.protocol === "libsql:" || url.protocol === "https:") && url.host) return `https://${url.host}${path}`;
  if (url.protocol === "http:" && LOOPBACK.has(url.hostname)) return `http://${url.host}${path}`;
  throw new Error("LIBSQL_URL_INVALID");
}

export function isLocalLibsqlUrl(value) {
  return typeof value === "string" && (value === ":memory:" || value.startsWith("file:"));
}

/**
 * Open a D1-compatible database from a URL. Remote URLs use Hrana HTTP; local
 * `file:` / `:memory:` URLs load `@libsql/client` lazily so the Vercel bundle
 * never needs the native binary on the remote path.
 */
export async function openLibsqlD1({ url, authToken } = {}) {
  if (isLocalLibsqlUrl(url)) {
    const { createClient } = await import("@libsql/client");
    return createLibsqlD1({ executor: createLocalLibsqlExecutor({ client: createClient({ url, concurrency: 1, intMode: "number" }) }) });
  }
  if (typeof authToken !== "string" || !authToken) throw new Error("LIBSQL_AUTH_TOKEN_REQUIRED");
  return createLibsqlD1({ executor: createRemoteLibsqlExecutor({ url, authToken }) });
}
