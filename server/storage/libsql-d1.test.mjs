/**
 * The libSQL D1 adapter (`libsql-d1.mjs`) on its own: the D1 contract the
 * stores depend on, over both executors.
 *
 * The local executor runs against a real libSQL engine (`@libsql/client`,
 * `:memory:` and `file:`). The remote executor speaks Hrana; there is no Turso
 * server in CI, so it runs against the real `@libsql/hrana-client` Batch /
 * BatchStep / BatchCond code over a stream whose `_batch()` evaluates the
 * protocol's step conditions on node:sqlite. That proves the step program the
 * adapter builds (foreign-key pragma first, BEGIN IMMEDIATE, guarded
 * statements, COMMIT, ROLLBACK on failure) and the result mapping; behaviour
 * against a real Turso database still has to be confirmed before cutover
 * (docs/architecture/vercel-runtime.md).
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createClient } from "@libsql/client";
import { Batch } from "@libsql/hrana-client";
import {
  createLibsqlD1,
  createLocalLibsqlExecutor,
  createRemoteLibsqlExecutor,
  isLocalLibsqlUrl,
  openLibsqlD1,
  remoteHttpUrl,
} from "./libsql-d1.mjs";
import { libsqlUrlForPath } from "./libsql-test-d1.mjs";

const SCHEMA = `
CREATE TABLE parents (id TEXT PRIMARY KEY, label TEXT NOT NULL);
CREATE TABLE children (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id TEXT NOT NULL REFERENCES parents (id) ON DELETE CASCADE,
  note TEXT UNIQUE
);
`;

/** A Hrana stream whose batches run on node:sqlite, honouring step conditions. */
function sqliteHranaClient({ version = 3 } = {}) {
  const database = new DatabaseSync(":memory:");
  const log = [];
  const evaluate = (cond, outcomes) => {
    if (!cond) return true;
    if (cond.type === "ok") return outcomes[cond.step] === "ok";
    if (cond.type === "error") return outcomes[cond.step] === "error";
    if (cond.type === "not") return !evaluate(cond.cond, outcomes);
    if (cond.type === "and") return cond.conds.every((inner) => evaluate(inner, outcomes));
    if (cond.type === "or") return cond.conds.some((inner) => evaluate(inner, outcomes));
    if (cond.type === "is_autocommit") return !database.isTransaction;
    throw new Error(`unsupported condition ${cond.type}`);
  };
  const stream = () => {
    // A fresh stream is a fresh connection setting: foreign keys start off,
    // exactly like a new SQLite connection, unless the batch turns them on.
    database.exec("PRAGMA foreign_keys = OFF");
    const self = {
      intMode: "number",
      _sqlOwner: () => ({}),
      client: () => ({ _ensureVersion(minimum, what) { if (version < minimum) throw new Error(`${what} needs protocol ${minimum}`); } }),
      batch: (useCursor) => new Batch(self, useCursor),
      async _batch(batch) {
        const stepResults = new Map();
        const stepErrors = new Map();
        const outcomes = [];
        batch.steps.forEach(({ stmt, condition }, index) => {
          if (!evaluate(condition, outcomes)) { outcomes.push("skipped"); return; }
          log.push(stmt.sql);
          try {
            const statement = database.prepare(stmt.sql);
            statement.setReadBigInts(true);
            const args = stmt.args;
            const columns = statement.columns().map((column) => ({ name: column.name, decltype: column.type ?? undefined }));
            if (columns.length > 0) {
              const rows = statement.all(...args).map((row) => columns.map((column) => row[column.name]));
              const changes = Number(database.prepare("SELECT changes() AS n").get().n);
              stepResults.set(index, { cols: columns, rows, affectedRowCount: changes, lastInsertRowid: undefined });
            } else {
              const info = statement.run(...args);
              stepResults.set(index, { cols: [], rows: [], affectedRowCount: Number(info.changes), lastInsertRowid: BigInt(info.lastInsertRowid) });
            }
            outcomes.push("ok");
          } catch (error) {
            stepErrors.set(index, { message: `SQLite error: ${error.message}` });
            outcomes.push("error");
          }
        });
        return { stepResults, stepErrors };
      },
      async sequence(sql) { log.push(sql); database.exec(sql); },
      closeGracefully() {},
    };
    return self;
  };
  return { client: { getVersion: async () => version, openStream: stream, close: () => database.close() }, log, database };
}

function localDb(url = ":memory:") {
  return createLibsqlD1({ executor: createLocalLibsqlExecutor({ client: createClient({ url, concurrency: 1, intMode: "number" }) }) });
}

function remoteDb(options) {
  const hrana = sqliteHranaClient(options);
  return { db: createLibsqlD1({ executor: createRemoteLibsqlExecutor({ client: hrana.client }) }), ...hrana };
}

const backends = [
  ["local libSQL", () => ({ db: localDb() })],
  ["remote Hrana", () => remoteDb()],
];

for (const [name, open] of backends) {
  test(`${name}: D1-shaped results for all/first/run`, async (t) => {
    const { db } = open();
    t.after(() => db.close());
    await db.exec(SCHEMA);
    const inserted = await db.prepare("INSERT INTO parents (id, label) VALUES (?, ?)").bind("p1", "one").run();
    assert.equal(inserted.success, true);
    assert.equal(inserted.meta.changes, 1);
    assert.deepEqual(inserted.results, []);
    const child = await db.prepare("INSERT INTO children (parent_id, note) VALUES (?, ?)").bind("p1", "a").run();
    assert.equal(child.meta.changes, 1);
    assert.equal(child.meta.last_row_id, 1);
    const all = await db.prepare("SELECT id, label FROM parents ORDER BY id").all();
    assert.deepEqual(all.results, [{ id: "p1", label: "one" }]);
    assert.equal(all.meta.changes, 0, "a read reports no changes even after a write");
    assert.deepEqual(await db.prepare("SELECT label FROM parents WHERE id = ?").bind("p1").first(), { label: "one" });
    assert.equal(await db.prepare("SELECT label FROM parents WHERE id = ?").bind("p1").first("label"), "one");
    assert.equal(await db.prepare("SELECT label FROM parents WHERE id = ?").bind("missing").first(), null);
    const returning = await db.prepare("UPDATE parents SET label = ? WHERE id = ? RETURNING id").bind("uno", "p1").run();
    assert.deepEqual(returning.results, [{ id: "p1" }]);
    assert.equal(returning.meta.changes, 1, "a RETURNING write reports its real count, as D1 does");
    const none = await db.prepare("UPDATE parents SET label = ? WHERE id = ?").bind("x", "missing").run();
    assert.equal(none.meta.changes, 0);
  });

  test(`${name}: refuses an undefined binding before any I/O`, async (t) => {
    const { db } = open();
    t.after(() => db.close());
    await db.exec(SCHEMA);
    await assert.rejects(db.prepare("INSERT INTO parents (id, label) VALUES (?, ?)").bind("p1", undefined).run(), /LIBSQL_D1_UNDEFINED_BINDING/);
    await assert.rejects(db.batch([db.prepare("SELECT ?").bind(undefined)]), /LIBSQL_D1_UNDEFINED_BINDING/);
  });

  test(`${name}: batch is one transaction and keeps the SQLite error message`, async (t) => {
    const { db } = open();
    t.after(() => db.close());
    await db.exec(SCHEMA);
    await db.prepare("INSERT INTO parents (id, label) VALUES (?, ?)").bind("p1", "one").run();
    await assert.rejects(db.batch([
      db.prepare("INSERT INTO children (parent_id, note) VALUES (?, ?)").bind("p1", "dup"),
      db.prepare("UPDATE parents SET label = ? WHERE id = ?").bind("changed", "p1"),
      db.prepare("INSERT INTO children (parent_id, note) VALUES (?, ?)").bind("p1", "dup"),
    ]), /UNIQUE constraint failed/);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM children").first()).n, 0);
    assert.equal((await db.prepare("SELECT label FROM parents WHERE id = 'p1'").first()).label, "one");
    const results = await db.batch([
      db.prepare("INSERT INTO children (parent_id, note) VALUES (?, ?)").bind("p1", "x"),
      db.prepare("SELECT note FROM children"),
    ]);
    assert.equal(results.length, 2);
    assert.equal(results[0].meta.changes, 1);
    assert.deepEqual(results[1].results, [{ note: "x" }]);
    assert.equal(results[1].meta.changes, 0);
    assert.deepEqual(await db.batch([]), []);
    await assert.rejects(db.batch([{ sql: "SELECT 1" }]), /LIBSQL_D1_BATCH_ITEM_INVALID/);
  });

  test(`${name}: foreign keys are enforced and cascade, as on D1`, async (t) => {
    const { db } = open();
    t.after(() => db.close());
    await db.exec(SCHEMA);
    await assert.rejects(db.prepare("INSERT INTO children (parent_id) VALUES (?)").bind("nobody").run(), /FOREIGN KEY constraint failed/);
    await assert.rejects(db.batch([db.prepare("INSERT INTO children (parent_id) VALUES (?)").bind("nobody")]), /FOREIGN KEY constraint failed/);
    await db.prepare("INSERT INTO parents (id, label) VALUES ('p1', 'one')").run();
    await db.prepare("INSERT INTO children (parent_id) VALUES ('p1')").run();
    await db.prepare("DELETE FROM parents WHERE id = 'p1'").run();
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM children").first()).n, 0);
  });

  test(`${name}: a statement wrapper that forwards only __execute still batches`, async (t) => {
    const { db } = open();
    t.after(() => db.close());
    await db.exec(SCHEMA);
    const inner = db.prepare("INSERT INTO parents (id, label) VALUES (?, ?)").bind("p2", "two");
    await db.batch([{ __execute: (...args) => inner.__execute(...args) }]);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM parents").first()).n, 1);
    await assert.rejects(db.batch([{ __execute: () => ({ sql: "DROP TABLE parents", args: [] }) }]), /LIBSQL_D1_BATCH_ITEM_INVALID/);
  });
}

test("remote Hrana: the step program puts the foreign-key pragma ahead of BEGIN IMMEDIATE and commits", async (t) => {
  const { db, log } = remoteDb();
  t.after(() => db.close());
  await db.exec(SCHEMA);
  log.length = 0;
  await db.batch([db.prepare("INSERT INTO parents (id, label) VALUES ('a', 'b')")]);
  assert.deepEqual(log, ["PRAGMA foreign_keys = ON", "BEGIN IMMEDIATE", "INSERT INTO parents (id, label) VALUES ('a', 'b')", "COMMIT"]);
  log.length = 0;
  await db.prepare("SELECT 1").all();
  assert.deepEqual(log, ["PRAGMA foreign_keys = ON", "SELECT 1"], "a lone statement is autocommit, with the pragma first");
  log.length = 0;
  await assert.rejects(db.batch([db.prepare("INSERT INTO parents (id, label) VALUES ('a', 'dup')"), db.prepare("SELECT 2")]), /UNIQUE constraint failed/);
  assert.deepEqual(log, ["PRAGMA foreign_keys = ON", "BEGIN IMMEDIATE", "INSERT INTO parents (id, label) VALUES ('a', 'dup')", "ROLLBACK"]);
});

test("remote Hrana: protocol v2 still runs the transaction without autocommit guards", async (t) => {
  const { db, log } = remoteDb({ version: 2 });
  t.after(() => db.close());
  await db.exec(SCHEMA);
  log.length = 0;
  const [result] = await db.batch([db.prepare("INSERT INTO parents (id, label) VALUES ('v2', 'ok')")]);
  assert.equal(result.meta.changes, 1);
  assert.deepEqual(log, ["PRAGMA foreign_keys = ON", "BEGIN IMMEDIATE", "INSERT INTO parents (id, label) VALUES ('v2', 'ok')", "COMMIT"]);
});

test("local libSQL: a lone statement is autocommit, so VACUUM INTO works", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "nodehub-libsql-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const db = localDb(libsqlUrlForPath(join(directory, "source.db")));
  t.after(() => db.close());
  await db.exec(SCHEMA);
  await db.prepare("INSERT INTO parents (id, label) VALUES ('p', 'q')").run();
  const target = join(directory, "copy.db");
  await db.prepare("VACUUM INTO ?").bind(target).run();
  assert.ok(existsSync(target));
});

test("local libSQL: a file database is shared by two adapters, like two isolates on one D1", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "nodehub-libsql-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const url = libsqlUrlForPath(join(directory, "shared.db"));
  const first = localDb(url);
  const second = localDb(url);
  t.after(() => { first.close(); second.close(); });
  await first.exec(SCHEMA);
  await first.prepare("INSERT INTO parents (id, label) VALUES ('p', 'from-first')").run();
  assert.equal((await second.prepare("SELECT label FROM parents WHERE id = 'p'").first()).label, "from-first");
});

test("openLibsqlD1 opens local URLs without a token and requires one for remote URLs", async (t) => {
  const db = await openLibsqlD1({ url: ":memory:" });
  t.after(() => db.close());
  await db.exec(SCHEMA);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM parents").first()).n, 0);
  await assert.rejects(openLibsqlD1({ url: "libsql://example-db.turso.io" }), /LIBSQL_AUTH_TOKEN_REQUIRED/);
  await assert.rejects(openLibsqlD1({ url: "libsql://example-db.turso.io", authToken: "" }), /LIBSQL_AUTH_TOKEN_REQUIRED/);
});

test("remote URLs map to Hrana over HTTPS and refuse anything that could leak or downgrade", () => {
  assert.equal(remoteHttpUrl("libsql://nodehub-prod.turso.io"), "https://nodehub-prod.turso.io/");
  assert.equal(remoteHttpUrl("https://nodehub-prod.turso.io"), "https://nodehub-prod.turso.io/");
  assert.equal(remoteHttpUrl("http://127.0.0.1:8080"), "http://127.0.0.1:8080/");
  for (const bad of ["http://nodehub-prod.turso.io", "wss://x.turso.io", "libsql://user:pass@x.turso.io", "libsql://x.turso.io?authToken=abc", "not a url", "", undefined]) {
    assert.throws(() => remoteHttpUrl(bad), /LIBSQL_URL_INVALID/, String(bad));
  }
  assert.equal(isLocalLibsqlUrl(":memory:"), true);
  assert.equal(isLocalLibsqlUrl("file:/tmp/x.db"), true);
  assert.equal(isLocalLibsqlUrl("libsql://x.turso.io"), false);
});

test("the adapter requires an executor and rejects empty SQL", () => {
  assert.throws(() => createLibsqlD1({}), /LIBSQL_D1_EXECUTOR_REQUIRED/);
  const db = localDb();
  assert.throws(() => db.prepare(""), /LIBSQL_D1_SQL_REQUIRED/);
  db.close();
});
