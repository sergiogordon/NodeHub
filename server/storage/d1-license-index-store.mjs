/**
 * D1-backed, account-scoped license index.
 *
 * Contract: see `./contract.mjs`. This is the durable half of the account-wide
 * index `server/license-directory.mjs` builds, and it exists because that build
 * cannot finish inside one invocation: the provider caps a page at 100 rows, the
 * operator's account holds 5,005 licenses, and a Workers Free invocation gets a
 * hard 50 subrequests. The alternative to this adapter is the fail-closed
 * `LICENSE_DIRECTORY_SUBREQUEST_BUDGET` the route already returns, which is what
 * still happens when no store is configured.
 *
 * Lifecycle:
 *   hydrate()  sweep the rows whose retention window has closed
 *   load()     read one account's persisted progress and records, once per
 *              isolate, so a fresh isolate resumes instead of starting over
 *   append()   queue the records of one page read and the progress they imply
 *   complete() queue the terminal state, and only ever for a build that reached
 *              its own end
 *   reset()    queue the deletion of one account's rows, for a stale or
 *              unreadable index that is about to be rebuilt
 *   flush()    write every queued row, and only then accept it as durable
 *
 * The shape of the working set
 * ----------------------------
 * `license_index_records` is a chunked projection of the records the index
 * serves, and the state row carries the progress: how many records are indexed,
 * the provider's own total, and whether the build finished. A complete state
 * with a null `page_size` is the durable directory's membership seed: every
 * account ID is present, but detailed `licenses.list` metadata is still being
 * filled by a replacement slot. A chunk's index is derived from the record's
 * position in the index, so the row set is a prefix the build only ever extends,
 * and "what this isolate believes D1 holds" is a record count rather than a
 * comparison of every row. The one row that is rewritten is the trailing partial
 * chunk, which grows as records arrive and is the reason every write here is an
 * upsert.
 *
 * Three rules make resume safe rather than merely possible:
 *
 *   1. `load()` reports the records it actually read back, and the directory
 *      resumes from that number rather than from the stored offset. A state row
 *      that landed without its chunk therefore cannot make a resumed build skip
 *      a page.
 *   2. `flush()` writes every chunk of a delta - the trailing partial chunk
 *      included - before its state row, so the row that says how many records
 *      are indexed is never stored ahead of the records it counts. A failed
 *      write leaves the account dirty for the next flush in this isolate,
 *      exactly as the session and tenant adapters do.
 *   3. Every statement is idempotent (a chunk is content-addressed by its index
 *      and both writes are upserts), so a retry after a partly landed batch
 *      re-sends the same rows instead of duplicating or corrupting them.
 *
 * A complete index is only ever a state row whose stored record count equals the
 * provider total it recorded, and the migration states that as a constraint, so
 * a partially built account cannot be written as complete even by a defect here.
 *
 * Bounded working set
 * -------------------
 * `maxRecords` defaults to the directory's own `LICENSE_INDEX_MAX_RECORDS`
 * ceiling and is refused here as a storage ceiling; the migration's chunk-index
 * bound is the same ceiling expressed in chunks. Eviction from the per-isolate
 * working set only ever drops what carries nothing: an account whose stored index
 * is already complete in D1, or an entry holding no state and owing no write - the
 * shape a promoted refresh slot leaves behind. An account whose build is in flight
 * is never evicted, so a request can never lose the working set it is writing to.
 * The cache is therefore bounded by the loaded complete indexes plus the builds
 * this isolate is actually running.
 *
 * Encryption
 * ----------
 * Nothing here is encrypted, and for the same reason the fleet-scan store's rows
 * are not: the projected record holds no credential. The Worker Secret is
 * accepted for wiring symmetry with the other D1 adapters and validated, then
 * deliberately unused.
 */
import { LICENSE_INDEX_MAX_RECORDS } from "../license-directory.mjs";
import { parseStorageKey } from "./cloudflare-crypto.mjs";

/**
 * Records per stored chunk, and the number the migration's chunk-index bound is
 * derived from.
 *
 * The ceiling that matters is the migration's 256 KiB `length(records)` CHECK,
 * and the measured size of a projected record is what fixes this constant.
 * `projectLicense` emits the same key set for every record, so a record with
 * every provider string absent already serializes to 589 characters, a record
 * with a real alias, node id, device name and tier is 630, and the same record
 * with generous provider strings (a 100-character alias, 64-character ids, a
 * 200-character flag reason) is 1,039. At 400 records those three shapes are
 * 236 KiB, 252 KiB and 416 KiB against the 256 KiB ceiling: the first two leave
 * no room worth claiming and the third is over it, so 400 is not a chunk size
 * this store can prove. At 200 records the same three shapes are 118 KiB,
 * 126 KiB and 208 KiB, so the worst measured shape still leaves a quarter of the
 * ceiling unused.
 */
export const RECORDS_PER_CHUNK = 200;
/** The hard ceiling on a serialized chunk, matched by the migration's CHECK. */
export const MAX_CHUNK_CHARS = 262144;
/** How long a row may go without an update before the sweep removes it. */
export const MAX_INDEX_AGE_MS = 8 * 24 * 60 * 60 * 1000;
/**
 * How many complete indexes one isolate keeps loaded. A build in flight is never
 * evicted, so this bounds the cache, not the work in progress.
 */
const MAX_LOADED_ACCOUNTS = 8;
const MAX_PAGE_SIZE = 1000;
const STATEMENTS_PER_BATCH = 100;
const MAX_FLUSH_PASSES = 8;

const ACCOUNT_ID = /^[^\u0000-\u001F\u007F]{1,320}$/;
const LICENSE_RECORD_ID = /^[^\u0000-\u001F\u007F]{1,128}$/;
const FIXED_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const STATE_COLUMNS = "account_id, next_offset, page_size, provider_total, indexed_count, complete, started_at, indexed_at, updated_at";
const STATE_SELECT = `SELECT ${STATE_COLUMNS}, revision FROM license_index_state WHERE account_id = ? LIMIT 1`;
const CHUNK_SELECT = "SELECT chunk_index, records FROM license_index_records WHERE account_id = ? ORDER BY chunk_index LIMIT ?";
const CHUNK_ALL_SELECT = "SELECT chunk_index, records FROM license_index_records WHERE account_id = ? ORDER BY chunk_index LIMIT ?";
const STATE_UPSERT = `INSERT INTO license_index_state (${STATE_COLUMNS}, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (account_id) DO UPDATE SET
  next_offset = excluded.next_offset,
  page_size = excluded.page_size,
  provider_total = excluded.provider_total,
  indexed_count = excluded.indexed_count,
  complete = excluded.complete,
  started_at = excluded.started_at,
  indexed_at = excluded.indexed_at,
  updated_at = excluded.updated_at,
  revision = excluded.revision`;
const LEASE_MS = 45_000;
const LEASE_CLAIM = `INSERT INTO license_index_build_leases (account_id, owner, expires_at) VALUES (?, ?, ?)
ON CONFLICT (account_id) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at
WHERE license_index_build_leases.expires_at <= ? RETURNING owner`;
const LEASE_RELEASE = "DELETE FROM license_index_build_leases WHERE account_id = ? AND owner = ?";
// A failed assertion violates the positive-expiry CHECK and rolls back the
// entire batch, including chunk deletes/upserts and the state that names them.
const LEASE_ASSERT = `INSERT INTO license_index_build_leases (account_id, owner, expires_at)
SELECT ?, 'expired', -1 WHERE NOT EXISTS (
  SELECT 1 FROM license_index_build_leases WHERE account_id = ? AND owner = ? AND expires_at > ?
)`;
const CHUNK_UPSERT = `INSERT INTO license_index_records (account_id, chunk_index, records) VALUES (?, ?, ?)
ON CONFLICT (account_id, chunk_index) DO UPDATE SET records = excluded.records`;
const STATE_DELETE = "DELETE FROM license_index_state WHERE account_id = ?";
const CHUNK_DELETE = "DELETE FROM license_index_records WHERE account_id = ?";
// The sweep keys on the state row's age, never on a chunk's, because chunks
// carry no timestamp and a mid-build account legitimately holds chunks that its
// state row describes.
const SWEEP_RECORDS = "DELETE FROM license_index_records WHERE account_id IN (SELECT account_id FROM license_index_state WHERE updated_at <= ?)";
const SWEEP_STATE = "DELETE FROM license_index_state WHERE updated_at <= ?";

/**
 * Every failure this store raises carries its code as a property, not only as the
 * message, because the code is what the caller branches on: the directory decides
 * whether a failed durable build must drop the rows it already appended by testing
 * `FAIL_CLOSED_INDEX_CODES.has(error.code)`, and its refresh log names `error.code`
 * beside the counts. A plain `Error` reads as `undefined` there, which is how a
 * capacity refusal raised mid-build leaves a durable prefix behind that every later
 * attempt resumes from and fails against the same way. The message is kept
 * identical, so anything already matching on the text still matches.
 */
function storageError(code, options) {
  const error = new Error(code, options);
  error.code = code;
  return error;
}

function invalid() {
  return storageError("LICENSE_INDEX_STORAGE_INVALID");
}

function capacity() {
  return storageError("LICENSE_INDEX_STORAGE_CAPACITY");
}

function assertString(value, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) throw invalid();
  return value;
}

/**
 * The exact fixed-width UTC form `toISOString()` produces. Requiring the round
 * trip, not just the shape, is what lets the sweep compare timestamps as text.
 */
function fixedStamp(value) {
  if (typeof value !== "string" || !FIXED_STAMP.test(value)) throw invalid();
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== value) throw invalid();
  return value;
}

function optionalStamp(value) {
  return value === null || value === undefined ? null : fixedStamp(value);
}

function boundedCount(value, ceiling) {
  if (!Number.isSafeInteger(value) || value < 0 || value > ceiling) throw invalid();
  return value;
}

function optionalCount(value, ceiling) {
  return value === null || value === undefined ? null : boundedCount(value, ceiling);
}

/**
 * The logical state of one account's index, normalized. Every field is validated
 * against the same rules the migration's CHECK constraints state, so a value
 * that reaches a statement is already the shape the table accepts, and a row
 * that fails these rules is reported as unreadable rather than served.
 */
function logicalState(state, maxRecords) {
  if (!state || typeof state !== "object" || Array.isArray(state)) throw invalid();
  const accountId = assertString(state.accountId, ACCOUNT_ID);
  const indexedCount = boundedCount(state.indexedCount ?? 0, maxRecords);
  const nextOffset = boundedCount(state.nextOffset ?? indexedCount, maxRecords);
  if (indexedCount !== nextOffset) throw invalid();
  const pageSize = optionalCount(state.pageSize, MAX_PAGE_SIZE);
  if (pageSize !== null && pageSize < 1) throw invalid();
  const providerTotal = optionalCount(state.providerTotal, maxRecords);
  const complete = state.complete === true;
  const indexedAt = optionalStamp(state.indexedAt);
  if (complete) {
    if (indexedAt === null) throw invalid();
    if (providerTotal !== null && providerTotal !== indexedCount) throw invalid();
  } else if (indexedAt !== null) {
    throw invalid();
  }
  return {
    accountId,
    nextOffset,
    pageSize,
    providerTotal,
    indexedCount,
    complete,
    startedAt: optionalStamp(state.startedAt),
    indexedAt,
    updatedAt: fixedStamp(state.updatedAt),
  };
}

function rowState(row, maxRecords) {
  if (!row || typeof row !== "object") throw invalid();
  if (row.complete !== 0 && row.complete !== 1) throw invalid();
  return logicalState({
    accountId: row.account_id,
    nextOffset: row.next_offset,
    pageSize: row.page_size,
    providerTotal: row.provider_total,
    indexedCount: row.indexed_count,
    complete: row.complete === 1,
    startedAt: row.started_at,
    indexedAt: row.indexed_at,
    updatedAt: row.updated_at,
  }, maxRecords);
}

function stateValues(state) {
  return [state.accountId, state.nextOffset, state.pageSize, state.providerTotal, state.indexedCount, state.complete ? 1 : 0, state.startedAt, state.indexedAt, state.updatedAt];
}

/**
 * One chunk, serialized through the one ceiling that matters: the serialized
 * length. A projection that grew enough to threaten D1's row value limit fails
 * here, loudly, instead of being written as a row the read path would then have
 * to cope with.
 */
function encodeChunk(records) {
  const json = JSON.stringify(records);
  if (json.length > MAX_CHUNK_CHARS) throw capacity();
  return json;
}

/**
 * A stored chunk, re-validated on the way out so a hand-written row cannot become
 * index data. The record id is the only field the directory itself keys on, so
 * it is the only one checked here; everything else is the projection's business.
 */
function decodeChunk(json) {
  if (typeof json !== "string" || json.length < 2 || json[0] !== "[" || json[json.length - 1] !== "]") throw invalid();
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw invalid();
  }
  if (!Array.isArray(parsed) || parsed.length < 1) throw invalid();
  for (const record of parsed) {
    if (!record || typeof record !== "object" || Array.isArray(record)) throw invalid();
    assertString(record.id, LICENSE_RECORD_ID);
  }
  return parsed;
}

function rowsOf(result) {
  if (!result || !Array.isArray(result.results)) throw invalid();
  return result.results;
}

function chunk(values, size) {
  const chunks = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}

export function createD1LicenseIndexStore({
  db,
  storageKey,
  now = Date.now,
  maxRecords = LICENSE_INDEX_MAX_RECORDS,
  maxAgeMs = MAX_INDEX_AGE_MS,
  maxLoadedAccounts = MAX_LOADED_ACCOUNTS,
} = {}) {
  if (!db || typeof db !== "object" || typeof db.prepare !== "function" || typeof db.batch !== "function") throw storageError("LICENSE_INDEX_STORAGE_CONFIG_INVALID");
  // Optional, and checked anyway so the option that feeds the session adapter
  // cannot quietly carry malformed material into this one. Nothing here is
  // encrypted, so the key is never used after it is validated.
  if (storageKey !== undefined && storageKey !== null) {
    const rawKey = typeof storageKey === "string" ? parseStorageKey(storageKey) : storageKey;
    if (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== 32) throw storageError("LICENSE_INDEX_STORAGE_CONFIG_INVALID");
  }
  if (!Number.isSafeInteger(maxRecords) || maxRecords < RECORDS_PER_CHUNK || maxRecords > LICENSE_INDEX_MAX_RECORDS) throw storageError("LICENSE_INDEX_STORAGE_CONFIG_INVALID");
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 60_000) throw storageError("LICENSE_INDEX_STORAGE_CONFIG_INVALID");
  if (!Number.isSafeInteger(maxLoadedAccounts) || maxLoadedAccounts < 1 || maxLoadedAccounts > 64) throw storageError("LICENSE_INDEX_STORAGE_CONFIG_INVALID");

  const maxChunks = Math.ceil(maxRecords / RECORDS_PER_CHUNK);
  // One entry per account this isolate has touched. `chunks` holds the packed
  // chunks, in order, and `buffer` the trailing records that do not fill one yet;
  // a flush writes both, the buffer as a final row of its own, so the state row's
  // count is always backed by the rows beside it.
  const accounts = new Map();
  const leases = new Map();
  const slotLeases = new Map();
  let hydration = null;
  let draining = false;
  let flushing = null;
  let unreadable = 0;
  let touchCounter = 0;
  const counters = { written: 0, resets: 0, unreadable: 0, sweeps: 0, evictions: 0 };

  function nowIso() {
    const timestamp = typeof now === "function" ? now() : now;
    if (!Number.isFinite(timestamp)) throw invalid();
    return new Date(timestamp).toISOString();
  }

  function freshEntry(accountId) {
    return {
      accountId,
      state: null,
      chunks: [],
      buffer: [],
      count: 0,
      reset: false,
      settled: false,
      dirty: false,
      persistedChunks: [],
      generation: 0,
      view: null,
      revision: null,
      lease: slotLeases.get(accountId) ?? null,
      touchedAt: ++touchCounter,
    };
  }

  /**
   * Keep the per-isolate cache bounded by dropping the least recently touched
   * entry that has nothing to lose: an index that is already complete in D1, or an
   * entry with no state and no queued write. Both re-read on demand, while a build
   * in flight, an entry still being read and a queued delta are never candidates,
   * because dropping one would lose the working set the request is writing to; the
   * cache can therefore hold at most `maxLoadedAccounts` complete indexes plus the
   * builds this isolate is running.
   */
  function evictIfNeeded() {
    while (accounts.size >= maxLoadedAccounts) {
      let oldestId = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [id, entry] of accounts) {
        // An entry nothing loaded and nothing queued for is not a working set at
        // all: an account whose rows are absent, and a slot whose rows a `reset()`
        // already removed in D1, both read back the same answer on demand.
        const idle = entry.settled && !entry.dirty && entry.state === null;
        if (!idle && (entry.dirty || entry.state?.complete !== true)) continue;
        if (entry.touchedAt < oldestAt) {
          oldestAt = entry.touchedAt;
          oldestId = id;
        }
      }
      if (oldestId === null) return;
      accounts.delete(oldestId);
      counters.evictions += 1;
    }
  }

  function entryFor(accountId) {
    assertString(accountId, ACCOUNT_ID);
    if (slotLeases.get(accountId)?.cancelled) throw storageError("LICENSE_INDEX_LEASE_LOST");
    let entry = accounts.get(accountId);
    if (!entry) {
      evictIfNeeded();
      entry = freshEntry(accountId);
      accounts.set(accountId, entry);
    }
    entry.touchedAt = ++touchCounter;
    return entry;
  }

  function emitChunks(entry) {
    while (entry.buffer.length >= RECORDS_PER_CHUNK) {
      if (entry.chunks.length >= maxChunks) throw capacity();
      entry.chunks.push(encodeChunk(entry.buffer.splice(0, RECORDS_PER_CHUNK)));
    }
  }

  /**
   * Pack the trailing partial chunk at completion, so a finished build's rows are
   * all fixed-size. The partial chunk is durable long before this point: a flush
   * writes it as a row of its own.
   */
  function emitRemainder(entry) {
    if (entry.buffer.length === 0) return;
    if (entry.chunks.length >= maxChunks) throw capacity();
    entry.chunks.push(encodeChunk(entry.buffer.splice(0, entry.buffer.length)));
  }

  function viewOf(entry) {
    if (entry.view) return entry.view;
    const records = [];
    for (const json of entry.chunks) for (const record of decodeChunk(json)) records.push(record);
    for (const record of entry.buffer) records.push(record);
    entry.view = Object.freeze({ state: Object.freeze({ ...entry.state }), records: Object.freeze(records), revision: entry.revision });
    return entry.view;
  }

  /**
   * Read one account's persisted progress and records.
   *
   * A row set this file cannot read is not served. Its next lease holder queues
   * deletion and rebuilds it; readers alone cannot delete another builder's
   * working set. That is deliberately different from the session and tenant
   * adapters, which leave an unreadable row for an operator: a license index is
   * derived state that anything can rebuild, and leaving an unreadable one means
   * every later request reads the same unreadable row.
   */
  async function readAccount(accountId, entry) {
    const results = await db.batch([
      db.prepare(STATE_SELECT).bind(accountId),
      db.prepare(CHUNK_SELECT).bind(accountId, maxChunks + 1),
    ]);
    const stateRow = rowsOf(results[0])[0] ?? null;
    const chunkRows = rowsOf(results[1]);
    if (!stateRow && chunkRows.length === 0) {
      entry.settled = true;
      return;
    }
    try {
      if (!stateRow) throw invalid();
      const state = rowState(stateRow, maxRecords);
      if (chunkRows.length > maxChunks) throw capacity();
      const chunks = [];
      let records = 0;
      for (let index = 0; index < chunkRows.length; index += 1) {
        const row = chunkRows[index];
        if (row?.chunk_index !== index) throw invalid();
        const decoded = decodeChunk(row.records);
        records += decoded.length;
        chunks.push(decoded);
      }
      // The stored count is what the state row claims and what the directory
      // served; a row set that disagrees with it is not an index this adapter can
      // serve or resume from.
      if (records !== state.indexedCount) throw invalid();
      entry.state = state;
      entry.revision = stateRow.revision;
      entry.chunks = chunks.map(encodeChunk);
      entry.persistedChunks = [...entry.chunks];
      entry.buffer = [];
      entry.count = records;
      entry.reset = false;
      entry.dirty = false;
      entry.settled = true;
    } catch (error) {
      // The row set is not usable: it is removed rather than served, and only the
      // count and the code are logged, never an account or a license id.
      unreadable += 1;
      counters.unreadable += 1;
      if (slotLeases.has(accountId)) reset(accountId);
      else {
        // Readers cannot delete a generation another isolate may be repairing.
        // The next lease holder re-reads and removes corrupt derived rows.
        entry.state = null;
        entry.revision = null;
      }
      entry.settled = true;
      console.error(JSON.stringify({ event: "license_index_storage_rows_unreadable", rows: unreadable, code: error?.code ?? error?.message ?? "LICENSE_INDEX_STORAGE_INVALID" }));
    }
  }

  /**
   * The working set the directory builds into. `load()` is the only way an
   * account enters it, so `append()` can never write against rows this isolate
   * did not read first.
   */
  async function load(accountId) {
    const entry = entryFor(accountId);
    if (!entry.settled) {
      entry.loading ??= readAccount(accountId, entry);
      try {
        await entry.loading;
      } finally {
        entry.loading = null;
      }
    }
    return entry.state ? viewOf(entry) : null;
  }

  async function loadFresh(accountId) {
    const entry = accounts.get(accountId);
    // An active local lease owns this working set. Its pending rows are flushed
    // at the request boundary and again before the lease is released.
    if (entry?.dirty || slotLeases.has(accountId)) return load(accountId);
    if (entry?.settled) {
      const stateRow = rowsOf(await db.prepare(STATE_SELECT).bind(accountId).all())[0] ?? null;
      // Compare the state too during a rolling deployment: an older Worker
      // does not yet rotate the additive revision column on its final writes.
      try {
        if (stateRow && stateRow.revision === entry.revision && JSON.stringify(rowState(stateRow, maxRecords)) === JSON.stringify(entry.state)) {
          const chunkRows = rowsOf(await db.prepare(CHUNK_ALL_SELECT).bind(accountId, maxChunks + 1).all());
          const sameChunks = chunkRows.length === entry.persistedChunks.length
            && chunkRows.every((row, index) => row.chunk_index === index && row.records === entry.persistedChunks[index]);
          if (sameChunks) return load(accountId);
        }
      } catch { /* Re-read and validate the complete row set below. */ }
      if (!stateRow && entry.state === null) return null;
      accounts.delete(accountId);
    }
    return load(accountId);
  }

  async function withBuildLease(accountId, run) {
    assertString(accountId, ACCOUNT_ID);
    if (leases.has(accountId)) return { acquired: false };
    const lease = { accountId, owner: globalThis.crypto.randomUUID(), cancelled: false };
    const slots = [accountId, `${accountId}:refresh`];
    leases.set(accountId, lease);
    let acquired = false;
    let succeeded = false;
    try {
      const timestamp = Date.parse(nowIso());
      const row = await db.prepare(LEASE_CLAIM).bind(accountId, lease.owner, timestamp + LEASE_MS, timestamp).first();
      if (row?.owner !== lease.owner) return { acquired: false };
      acquired = true;
      for (const slot of slots) {
        // Lease acquisition always resumes authoritative persisted progress.
        // Prior failed writes must never become a new owner's starting state.
        accounts.delete(slot);
        slotLeases.set(slot, lease);
      }
      const value = await run();
      if (lease.cancelled) throw storageError("LICENSE_INDEX_LEASE_LOST");
      await flush();
      succeeded = true;
      return { acquired: true, value };
    } finally {
      if (acquired) {
        try {
          await db.prepare(LEASE_RELEASE).bind(accountId, lease.owner).run();
        } finally {
          leases.delete(accountId);
          for (const slot of slots) {
            slotLeases.delete(slot);
            if (!succeeded || lease.cancelled) accounts.delete(slot);
            else if (accounts.get(slot)) accounts.get(slot).lease = null;
          }
        }
      }
      leases.delete(accountId);
    }
  }

  async function invalidateAccount(accountId) {
    assertString(accountId, ACCOUNT_ID);
    const lease = leases.get(accountId);
    if (lease) lease.cancelled = true;
    // Revoking the lease and removing both generations is one transaction. A
    // delayed builder's guarded batch can no longer restore the obsolete rows.
    await db.batch([
      db.prepare("DELETE FROM license_index_build_leases WHERE account_id = ?").bind(accountId),
      ...[accountId, `${accountId}:refresh`].flatMap(slot => [db.prepare(CHUNK_DELETE).bind(slot), db.prepare(STATE_DELETE).bind(slot)]),
    ]);
    for (const slot of [accountId, `${accountId}:refresh`]) accounts.delete(slot);
  }

  /** The account's entry, or a loud failure when it was never loaded. */
  function loadedEntry(accountId) {
    assertString(accountId, ACCOUNT_ID);
    const entry = accounts.get(accountId);
    if (slotLeases.get(accountId)?.cancelled) throw storageError("LICENSE_INDEX_LEASE_LOST");
    if (!entry) throw invalid();
    entry.touchedAt = ++touchCounter;
    return entry;
  }

  /**
   * Queue one page's projected records, and the progress they imply.
   *
   * The state this writes is derived here, not supplied by the caller: the count
   * is the number of records in the chunks plus the buffer, so the row a flush
   * writes cannot disagree with the rows beside it.
   */
  function append(accountId, { records, pageSize = null, providerTotal = null, startedAt = null, updatedAt = nowIso() } = {}) {
    const entry = loadedEntry(accountId);
    entry.view = null;
    if (!Array.isArray(records)) throw invalid();
    // A zero-record append is allowed only as the precise statement that the
    // provider reported this account as empty. Every other zero-record append is
    // an empty page somewhere in a walk, which is a partial read rather than an
    // index, so it stays refused.
    if (records.length === 0 && providerTotal !== 0) throw invalid();
    if (pageSize !== null && (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE)) throw invalid();
    // The record ceiling is checked first, so a caller that hands over more
    // records than the store may hold gets the capacity failure rather than a
    // shape failure from the total beside it.
    if (entry.count + records.length > maxRecords) throw capacity();
    if (providerTotal !== null && (!Number.isSafeInteger(providerTotal) || providerTotal < 0 || providerTotal > maxRecords)) throw invalid();
    for (const record of records) {
      if (!record || typeof record !== "object" || Array.isArray(record)) throw invalid();
      assertString(record.id, LICENSE_RECORD_ID);
      entry.buffer.push(record);
    }
    entry.count += records.length;
    emitChunks(entry);
    entry.state = logicalState({
      accountId,
      nextOffset: entry.count,
      pageSize: pageSize ?? entry.state?.pageSize ?? null,
      providerTotal: providerTotal ?? entry.state?.providerTotal ?? null,
      indexedCount: entry.count,
      complete: false,
      startedAt: startedAt ?? entry.state?.startedAt ?? null,
      indexedAt: null,
      updatedAt: fixedStamp(updatedAt),
    }, maxRecords);
    entry.dirty = true;
    return Object.freeze({ ...entry.state });
  }

  /**
   * Queue the terminal state. Refused unless the build actually reached its own
   * end: the total the last page read reported is compared with the records this
   * account actually holds, so "complete" is recomputed rather than trusted.
   */
  function complete(accountId, { indexedAt = nowIso(), updatedAt = nowIso() } = {}) {
    const entry = loadedEntry(accountId);
    entry.view = null;
    const providerTotal = entry.state?.providerTotal ?? null;
    // A slot holding no records is completed only when the entry's own state says
    // the provider reported the account as empty. Any other zero-count completion
    // is a claim the row set here does not support, so it stays refused.
    if (entry.count === 0 && providerTotal !== 0) throw invalid();
    emitRemainder(entry);
    if (providerTotal !== null && providerTotal !== entry.count) throw invalid();
    entry.state = logicalState({
      accountId,
      nextOffset: entry.count,
      pageSize: entry.state?.pageSize ?? null,
      providerTotal,
      indexedCount: entry.count,
      complete: true,
      startedAt: entry.state?.startedAt ?? null,
      indexedAt: fixedStamp(indexedAt),
      updatedAt: fixedStamp(updatedAt),
    }, maxRecords);
    entry.dirty = true;
    return Object.freeze({ ...entry.state });
  }

  /**
   * Drop this account's index and start over. The rows are deleted before the
   * `INSERT`s of the rebuild, so a shorter index can never leave a stale chunk
   * behind.
   */
  function reset(accountId) {
    const entry = entryFor(accountId);
    entry.generation += 1;
    entry.persistedChunks = [];
    entry.view = null;
    entry.state = null;
    entry.chunks = [];
    entry.buffer = [];
    entry.count = 0;
    entry.reset = true;
    entry.settled = true;
    entry.dirty = true;
    counters.resets += 1;
    return entry;
  }

  /**
   * Write one account's queued delta: the deletion a reset owes, then every chunk
   * (the trailing partial one included), then the state row that describes them.
   *
   * The trailing partial chunk is persisted on *every* flush, and that is the
   * choice this adapter makes at the one place a build can stop. An invocation
   * that reads fewer records than one chunk holds must still leave the count in
   * `indexed_count` backed by the rows beside it, because `readAccount` refuses a
   * state row whose count disagrees with its chunks - the check that makes a
   * corrupt row set unreadable instead of half-served. Persisting whole chunks
   * only would write exactly the row set production held: a state row counting
   * 300 records with no chunk rows at all, which the read path correctly refuses,
   * so the account reset and restarted forever instead of resuming.
   *
   * The alternative - counting only whole chunks and resuming from that lower
   * boundary - would have to read the provider page those trailing records came
   * from a second time, and the provider's offset is not the record's offset:
   * `sourcePage` is derived from the position a build read, the durable budget
   * counts the repeated read, and a page whose rows shifted between the two reads
   * is a duplicate the directory refuses outright. Writing the partial chunk
   * keeps the resume boundary exact instead: a resumed build starts at the number
   * of records actually stored, so no record is read twice and none is skipped.
   *
   * Only changed chunks are written. The persisted baseline advances after all
   * batches succeed, so a failed drain retries every outstanding upsert. A reset
   * has its own generation: a reset during an awaited write must retain its
   * deletion and cannot inherit the previous generation's baseline.
   */
  async function writeEntry(entry) {
    const accountId = entry.accountId;
    const partial = entry.buffer.length > 0 ? encodeChunk(entry.buffer) : null;
    const rows = partial === null ? [...entry.chunks] : [...entry.chunks, partial];
    if (rows.length > maxChunks) throw capacity();
    const state = entry.state;
    const revision = globalThis.crypto.randomUUID();
    const generation = entry.generation;
    const resetPending = entry.reset;
    const statements = [];
    if (entry.reset) {
      statements.push(db.prepare(CHUNK_DELETE).bind(accountId));
      statements.push(db.prepare(STATE_DELETE).bind(accountId));
    }
    let written = 0;
    rows.forEach((json, index) => {
      if (resetPending || entry.persistedChunks[index] !== json) {
        statements.push(db.prepare(CHUNK_UPSERT).bind(accountId, index, json));
        written += 1;
      }
    });
    if (state) statements.push(db.prepare(STATE_UPSERT).bind(...stateValues(state), revision));
    // Cleared before the write, so a mutation that arrives while this is
    // suspended leaves the account dirty for the next pass. Restored on failure.
    entry.dirty = false;
    try {
      for (const group of chunk(statements, STATEMENTS_PER_BATCH - 1)) {
        const lease = entry.lease;
        if (lease?.cancelled) throw storageError("LICENSE_INDEX_LEASE_LOST");
        const guard = lease ? [db.prepare(LEASE_ASSERT).bind(lease.accountId, lease.accountId, lease.owner, Date.parse(nowIso()))] : [];
        await db.batch([...guard, ...group]);
      }
    } catch (error) {
      entry.dirty = true;
      throw storageError("LICENSE_INDEX_STORAGE_UNAVAILABLE", { cause: error });
    }
    if (entry.generation === generation) {
      entry.reset = false;
      entry.persistedChunks = rows;
      entry.revision = state ? revision : null;
      entry.view = null;
    }
    counters.written += written;
  }

  async function runFlush() {
    for (let pass = 1; ; pass += 1) {
      if (pass > MAX_FLUSH_PASSES) throw invalid();
      const pending = [];
      for (const entry of accounts.values()) if (entry.dirty) pending.push(entry);
      if (pending.length === 0) return;
      for (const entry of pending) await writeEntry(entry);
    }
  }

  /**
   * One drain per isolate at a time; a caller that arrives mid-drain shares its
   * promise rather than racing it for the queued rows.
   */
  function flush() {
    if (!draining) {
      draining = true;
      flushing = runFlush().finally(() => { draining = false; });
    }
    return flushing;
  }

  /**
   * The retention sweep. It is the same hygiene the fleet-scan store performs:
   * a state row whose `updated_at` has left the window is dead, and its chunks go
   * with it. The chunk rows are deleted by joining the state row rather than by
   * absence, so a build that is in flight in another isolate can never be swept
   * out from under itself.
   */
  async function runHydrate() {
    const timestamp = typeof now === "function" ? now() : now;
    if (!Number.isFinite(timestamp)) throw invalid();
    const cutoff = new Date(timestamp - maxAgeMs).toISOString();
    await db.batch([
      db.prepare(SWEEP_RECORDS).bind(cutoff), db.prepare(SWEEP_STATE).bind(cutoff),
      db.prepare("DELETE FROM license_index_build_leases WHERE expires_at <= ?").bind(timestamp),
    ]);
    counters.sweeps += 1;
  }

  async function hydrate() {
    if (!hydration) {
      const attempt = runHydrate();
      // A rejected memo must not poison the isolate: the next request retries
      // instead of re-throwing a stale transient D1 error forever.
      hydration = attempt.catch((error) => {
        hydration = null;
        throw error;
      });
    }
    return hydration;
  }

  return Object.freeze({
    load,
    loadFresh,
    withBuildLease,
    invalidateAccount,
    append,
    complete,
    reset,
    hydrate,
    flush,
    maxRecords,
    recordsPerChunk: RECORDS_PER_CHUNK,
    unreadable: () => unreadable,
    stats: () => ({ ...counters }),
  });
}
