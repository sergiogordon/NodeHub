/**
 * Re-encrypt D1 envelopes from the old storage key (v1) to the new one (v2).
 *
 * Every encrypted D1 store describes its encrypted columns as one or more
 * re-key targets and exposes `rekey()`. The shared runner here does the work,
 * so the paging, compare-and-set and counting rules are written once:
 *
 *   - A page is one `SELECT` of rows that still hold a v1 envelope, ordered by
 *     `rowid` after a cursor. The cursor is the last `rowid` seen, an integer
 *     that says nothing about the row: no tenant id, session handle or other
 *     key value ever leaves through it.
 *   - Each v1 value is opened with the old key and the row's own record
 *     identity (the same AAD builder the store reads with), and sealed as v2
 *     under the same AAD. Nothing else in the row changes: revision, updated_at
 *     and every column the AAD binds stay byte-identical, so every revision
 *     fence the stores rely on still holds.
 *   - The rewrite is one `UPDATE ... WHERE rowid = ? AND <col> IS <old value>`
 *     per row, all of a page's rewrites in one `db.batch()`. A row a request
 *     changed in between fails that compare-and-set and is counted as `raced`;
 *     the request wrote it under the keyring, so it is already v2.
 *   - A row that will not open is left exactly as it is and counted as
 *     `unreadable`. It is never deleted or overwritten, so corruption stays
 *     investigable, and it still counts toward `remaining`.
 *   - Rows already v2 are never selected, so a second run rewrites nothing.
 *
 * Cost per page is two D1 calls (the `SELECT` and the batch), which is what
 * keeps a whole invocation inside the Worker subrequest budget.
 */
import { canRekey, envelopeVersion, openString, sealString } from "./cloudflare-crypto.mjs";

export const REKEY_UNAVAILABLE = "STORAGE_REKEY_UNAVAILABLE";
export const REKEY_CURSOR_INVALID = "STORAGE_REKEY_CURSOR_INVALID";
export const REKEY_DEFAULT_PAGE_SIZE = 10;
export const REKEY_MAX_PAGE_SIZE = 100;
export const REKEY_DEFAULT_MAX_PAGES = 8;
export const REKEY_MAX_PAGES = 20;

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const fail = code => Object.assign(new Error(code), { code });

function identifier(value) {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) throw fail("STORAGE_REKEY_TARGET_INVALID");
  return value;
}

function rowsOf(result) {
  if (!result || !Array.isArray(result.results)) throw fail("STORAGE_REKEY_READ_FAILED");
  return result.results;
}

/** Envelope versions in one stored column value. Chunked columns are a JSON array of envelopes. */
function versionsOf(value, chunked) {
  if (value === null || value === undefined) return [];
  if (!chunked) return [envelopeVersion(value)];
  let parts;
  try { parts = JSON.parse(value); } catch { return [null]; }
  if (!Array.isArray(parts)) return [null];
  return parts.map(part => envelopeVersion(part));
}

/**
 * Describe one table's encrypted columns.
 *
 * `columns[].aad(row, chunkIndex)` must be the store's own AAD builder for that
 * column (chunked columns get the chunk index). `where` is a fixed SQL filter
 * owned by the store (never caller input) for tables shared by two key domains.
 * `defer(row, plaintexts)` lets a store hold back a row that a request is still
 * holding a compare-and-set token for; it is retried on a later run.
 * `maxPageSize` caps the page for tables whose rows are large.
 */
export function createRekeyTarget({ db, name, table, key, columns, where = null, defer = null, maxPageSize = REKEY_MAX_PAGE_SIZE }) {
  // The database handle is checked when a step runs, not here: describing a
  // target must never change whether a store can be constructed.
  if (key !== undefined && typeof key !== "function") throw fail("STORAGE_REKEY_TARGET_INVALID");
  if (!Array.isArray(columns) || columns.length === 0) throw fail("STORAGE_REKEY_TARGET_INVALID");
  const tableName = identifier(table);
  const specs = columns.map(column => {
    // A column may carry its own purpose key (the session store seals its two
    // token columns under different labels); otherwise the target key is used.
    const columnKey = column?.key ?? key;
    if (typeof column?.aad !== "function" || typeof columnKey !== "function") throw fail("STORAGE_REKEY_TARGET_INVALID");
    return { name: identifier(column.name), aad: column.aad, chunked: column.chunked === true, key: columnKey };
  });
  const label = typeof name === "string" && /^[a-z0-9_.:-]{1,80}$/.test(name) ? name : tableName;
  // `substr(...) = 'v1.'` is exact (LIKE would be case-insensitive). A chunked
  // column is a JSON array, so any element starting `"v1.` marks it. COALESCE
  // keeps a NULL column (an optional ciphertext) from turning the whole
  // predicate NULL, which `NOT (...)` would otherwise not negate.
  const versionPredicate = version => specs.map(column => column.chunked
    ? `COALESCE(instr(${column.name}, '"${version}.') > 0, 0)`
    : `COALESCE(substr(${column.name}, 1, 3) = '${version}.', 0)`).join(" OR ");
  const v1Predicate = versionPredicate("v1");
  const v2Predicate = versionPredicate("v2");
  const filter = where ? ` AND (${where})` : "";
  const pageSql = `SELECT rowid AS rekey_rowid, * FROM ${tableName} WHERE rowid > ? AND (${v1Predicate})${filter} ORDER BY rowid LIMIT ?`;
  const countSql = `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN (${v1Predicate}) THEN 1 ELSE 0 END), 0) AS v1, COALESCE(SUM(CASE WHEN NOT (${v1Predicate}) AND (${v2Predicate}) THEN 1 ELSE 0 END), 0) AS v2 FROM ${tableName}${where ? ` WHERE (${where})` : ""}`;

  async function reseal(derived, row, column) {
    const stored = row[column.name];
    if (!column.chunked) {
      const aad = await column.aad(row);
      const plaintext = await openString(derived, stored, aad);
      return { sealed: await sealString(derived, plaintext, aad), plaintext };
    }
    const parts = JSON.parse(stored);
    const next = [];
    let plaintext = "";
    for (let index = 0; index < parts.length; index += 1) {
      const aad = await column.aad(row, index);
      // A chunk already v2 is kept; a v1 chunk is opened and resealed under
      // the same chunk AAD, so chunk order and binding never change.
      if (envelopeVersion(parts[index]) === "v2") {
        plaintext += await openString(derived, parts[index], aad);
        next.push(parts[index]);
        continue;
      }
      const chunk = await openString(derived, parts[index], aad);
      plaintext += chunk;
      next.push(await sealString(derived, chunk, aad));
    }
    return { sealed: JSON.stringify(next), plaintext };
  }

  async function step({ after = 0, pageSize = REKEY_DEFAULT_PAGE_SIZE } = {}) {
    if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") throw fail(REKEY_UNAVAILABLE);
    const derivedKeys = await Promise.all(specs.map(column => column.key()));
    if (!derivedKeys.every(canRekey)) throw fail(REKEY_UNAVAILABLE);
    const derivedFor = new Map(specs.map((column, index) => [column.name, derivedKeys[index]]));
    // Large chunked rows (knowledge, guides) cap their own page so one batch
    // stays far below D1's request size limits.
    const limit = Math.max(1, Math.min(pageSize, maxPageSize));
    const rows = rowsOf(await db.prepare(pageSql).bind(after, limit).all());
    const result = { scanned: rows.length, rewritten: 0, unreadable: 0, deferred: 0, raced: 0 };
    const updates = [];
    for (const row of rows) {
      const pending = specs.filter(column => versionsOf(row[column.name], column.chunked).includes("v1"));
      if (pending.length === 0) continue;
      const resealed = [];
      const plaintexts = {};
      try {
        for (const column of pending) {
          const { sealed, plaintext } = await reseal(derivedFor.get(column.name), row, column);
          resealed.push(sealed);
          plaintexts[column.name] = plaintext;
        }
      } catch {
        result.unreadable += 1;
        continue;
      }
      if (defer && await defer(row, plaintexts)) { result.deferred += 1; continue; }
      const sql = `UPDATE ${tableName} SET ${pending.map(column => `${column.name} = ?`).join(", ")} WHERE rowid = ? AND ${pending.map(column => `${column.name} IS ?`).join(" AND ")}`;
      updates.push(db.prepare(sql).bind(...resealed, row.rekey_rowid, ...pending.map(column => row[column.name])));
    }
    if (updates.length > 0) {
      const outcomes = await db.batch(updates);
      for (const outcome of outcomes) {
        if (outcome?.meta?.changes === 1) result.rewritten += 1;
        else result.raced += 1;
      }
    }
    const last = rows.at(-1);
    return { ...result, cursor: last ? Number(last.rekey_rowid) : after, done: rows.length < limit };
  }

  async function count() {
    const row = (await db.prepare(countSql).bind().all()).results?.[0];
    const total = Number(row?.total ?? 0), v1 = Number(row?.v1 ?? 0), v2 = Number(row?.v2 ?? 0);
    return { total, remaining: v1, alreadyV2: v2 };
  }

  return Object.freeze({ name: label, table: tableName, step, count });
}

function emptyCounts() {
  return { scanned: 0, rewritten: 0, unreadable: 0, deferred: 0, raced: 0 };
}

/** Validate a cursor handed back by a caller against the known target names. */
export function parseRekeyCursor(cursor, targets) {
  if (cursor === null || cursor === undefined) return null;
  if (typeof cursor !== "object" || Array.isArray(cursor) || Object.keys(cursor).some(field => field !== "target" && field !== "after")
    || !targets.some(target => target.name === cursor.target) || !Number.isSafeInteger(cursor.after) || cursor.after < 0) throw fail(REKEY_CURSOR_INVALID);
  return { target: cursor.target, after: cursor.after };
}

/**
 * Run bounded re-key work across `targets`, in order, from `cursor`.
 *
 * At most `maxPages` pages are processed (two D1 calls each), plus one
 * `sqlite_master` read and, with `withCounts`, one count per target touched.
 * Returns per-target counts and the cursor to resume from; `done` is true when
 * every target has been walked to its end.
 */
export async function runRekey(targets, { db, cursor = null, pageSize = REKEY_DEFAULT_PAGE_SIZE, maxPages = REKEY_DEFAULT_MAX_PAGES, withCounts = true } = {}) {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > REKEY_MAX_PAGE_SIZE) throw fail("STORAGE_REKEY_REQUEST_INVALID");
  if (!Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > REKEY_MAX_PAGES) throw fail("STORAGE_REKEY_REQUEST_INVALID");
  const names = new Set();
  for (const target of targets) {
    if (names.has(target.name)) throw fail("STORAGE_REKEY_TARGET_INVALID");
    names.add(target.name);
  }
  const start = parseRekeyCursor(cursor, targets);
  const present = await existingTables(db, targets);
  const tables = {};
  let index = start ? targets.findIndex(target => target.name === start.target) : 0;
  let after = start ? start.after : 0;
  let pages = 0;
  while (index < targets.length && pages < maxPages) {
    const target = targets[index];
    if (!present.has(target.table)) {
      tables[target.name] = { ...emptyCounts(), missing: true };
      index += 1; after = 0;
      continue;
    }
    const outcome = await target.step({ after, pageSize });
    pages += 1;
    const total = tables[target.name] ?? emptyCounts();
    for (const field of Object.keys(emptyCounts())) total[field] += outcome[field];
    tables[target.name] = total;
    if (outcome.done) { index += 1; after = 0; }
    else after = outcome.cursor;
  }
  // Tables that are absent and were never reached are still reported, so an
  // operator sees which ones this deployment does not have.
  while (index < targets.length && !present.has(targets[index].table)) {
    tables[targets[index].name] = { ...emptyCounts(), missing: true };
    index += 1; after = 0;
  }
  if (withCounts) {
    for (const target of targets) {
      if (!tables[target.name] || tables[target.name].missing) continue;
      Object.assign(tables[target.name], await target.count());
    }
  }
  const done = index >= targets.length;
  return { done, cursor: done ? null : { target: targets[index].name, after }, pages, tables };
}

async function existingTables(db, targets) {
  const wanted = [...new Set(targets.map(target => target.table))];
  if (wanted.length === 0) return new Set();
  const rows = rowsOf(await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${wanted.map(() => "?").join(", ")})`).bind(...wanted).all());
  return new Set(rows.map(row => row.name));
}

/**
 * Names and counts only: how many rows of each target still hold a v1
 * envelope. Never reads, opens or returns a value.
 */
export async function rekeyStatus(targets, { db }) {
  const present = await existingTables(db, targets);
  const tables = {};
  let remaining = 0;
  for (const target of targets) {
    if (!present.has(target.table)) { tables[target.name] = { missing: true }; continue; }
    const counts = await target.count();
    tables[target.name] = counts;
    remaining += counts.remaining;
  }
  return { remaining, tables };
}

/**
 * The `rekeyTargets`/`rekey()` pair every encrypted store exposes. `rekey()`
 * runs one bounded invocation over that store's own tables and returns
 * `{ done, cursor, pages, tables: { <target>: { rewritten, alreadyV2,
 * unreadable, remaining, deferred, raced, scanned, total } } }`.
 */
export function rekeyMethods(db, targets) {
  const frozen = Object.freeze([...targets]);
  return { rekeyTargets: frozen, rekey: (options = {}) => runRekey(frozen, { ...options, db }) };
}
