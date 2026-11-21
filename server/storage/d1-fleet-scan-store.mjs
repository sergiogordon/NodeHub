/**
 * D1-backed fleet-scan job store.
 *
 * Contract: see `./contract.mjs`. This is the durable half of the seam
 * `server/fleet-scan-service.mjs` already exposes, and it keeps that service's
 * store surface exactly — `jobs`, `insert()`, `read()`, `purge()` — so
 * `createFleetScanService` needs no call-site change:
 *
 *   hydrate()   load the retained working set once per isolate, and sweep the
 *               rows whose retention window has closed
 *   insert()    validate, refuse at the ceiling, and queue the write
 *   read()      the account-scoped read the service already performs
 *   purge()     drop this isolate's expired terminal jobs
 *   flush()     write every queued delta, and only then accept it
 *   loadJob()   read one job back by id when a lookup misses, so a job another
 *               isolate started is reachable here
 *
 * The record is the six-field summary the service keeps: identity, account
 * scope, executor, timestamps and a bounded outcome. `rows`, license ids and
 * upstream messages are never written, and the outcome is re-encoded through an
 * allowlist on the way out, so a payload cannot reach this table even if the
 * service's own bounding were bypassed.
 *
 * Where the capacity check lives, and why
 * --------------------------------------
 * The in-memory store bounded a `Map`. That bound is per isolate, so it cannot
 * bound a database. Here the ceiling is enforced twice, and the two checks have
 * different jobs:
 *
 *   1. `insert()` refuses synchronously when the retained count this isolate
 *      knows about has reached `maxJobs`, before the executor runs. That keeps
 *      the existing promise that a refused job has not already issued provider
 *      reads, and it is why the documented `FLEET_SCAN_CAPACITY` 503 still comes
 *      from the same place it always did.
 *   2. The insert statement itself is conditional. It counts the *retained* rows
 *      in the same statement that inserts, and inserts nothing when that count
 *      has reached the ceiling. A concurrent start in another isolate therefore
 *      cannot exceed the ceiling: the count and the insert are one statement,
 *      and a database serializes its writers, so two starts cannot both observe
 *      `maxJobs - 1` and both insert. A refusal there is reported as the same
 *      `FLEET_SCAN_CAPACITY` and the job is left unrecorded rather than
 *      confirmed.
 *
 * "Retained" is the purge's own complement, evaluated at the same cutoff: live
 * rows always count, and a terminal row counts until its `finished_at` is older
 * than the retention window. Because the stored timestamps are fixed-width UTC,
 * the SQL comparison is a text `<=` that is also a chronological comparison.
 * `MAX_FLEET_SCAN_JOBS` is 4096 and the retention window is 15 minutes, so this
 * is the ceiling the in-memory store already had, not a new one.
 *
 * Because the table is bounded by that same ceiling and window, `hydrate()` can
 * load the retained set whole, which is what makes check 1 a decision against
 * the database's own retained count instead of this isolate's memory. It reads
 * at most one row past the ceiling, so an over-full table is reported loudly
 * rather than silently truncated, and it never loads an expired row.
 *
 * First-writer-wins
 * -----------------
 * The service already refuses to settle a job twice (`FLEET_SCAN_JOB_SETTLED`)
 * and lets a late executor resolution report without rewriting history. The
 * durable half of that rule is the update guard: no statement here can move a
 * terminal row, so an isolate holding a stale `running` record cannot overwrite
 * the outcome a consumer already recorded. When the guard refuses, this isolate
 * re-reads that one row and adopts it, which is how it converges on the durable
 * winner instead of keeping a stale copy in memory.
 *
 * Encryption
 * ----------
 * Nothing here is encrypted. The record holds no credential: no token, no
 * signature, no provider key, and no upstream message. The Worker Secret is
 * accepted for wiring symmetry with the other D1 adapters and validated, then
 * deliberately unused, exactly as `d1-tenant-store.mjs` and
 * `d1-earning-history-store.mjs` do.
 */
import { ProviderError } from "../provider-http.mjs";
import { FLEET_SCAN_JOB_RETENTION_MS, MAX_FLEET_SCAN_JOBS } from "../fleet-scan-service.mjs";
import { isStorageKeyring, parseStorageKey } from "./cloudflare-crypto.mjs";

const STATUSES = new Set(["pending", "running", "succeeded", "failed"]);
const TERMINAL_STATUSES = new Set(["succeeded", "failed"]);
const JOB_ID = /^[A-Za-z0-9_-]{8,64}$/;
const ACCOUNT_ID = /^[^\u0000-\u001F\u007F]{1,320}$/;
const EXECUTOR = /^[^\u0000-\u001F\u007F]{1,64}$/;
const ERROR_CODE = /^[A-Z0-9_]{1,80}$/;
const PRINTABLE = /^[^\u0000-\u001F\u007F]{1,64}$/;
const FIXED_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MAX_OUTCOME_CHARS = 1024;
const STATEMENTS_PER_BATCH = 100;
// A round of writes can converge a record, queue a deletion for a row the sweep
// removed, and settle a job. This bound turns a defect that would otherwise loop
// into a failure instead of a hung request.
const MAX_FLUSH_PASSES = 8;

// The purge's complement, expressed once and reused by the retained-set read and
// by the guarded insert, so the ceiling and the sweep cannot drift apart.
const RETAINED_PREDICATE = "NOT (status IN ('succeeded', 'failed') AND finished_at IS NOT NULL AND finished_at <= ?)";
const JOB_COLUMNS = "job_id, account_id, executor, status, started_at, updated_at, finished_at, outcome";
const JOB_PURGE = `DELETE FROM fleet_scan_jobs WHERE status IN ('succeeded', 'failed') AND finished_at IS NOT NULL AND finished_at <= ?`;
// The guarded reserve: the count is evaluated inside the same statement that
// inserts, so a concurrent start cannot exceed the ceiling.
const JOB_INSERT_IF_ROOM = `INSERT INTO fleet_scan_jobs (${JOB_COLUMNS})
SELECT ?, ?, ?, ?, ?, ?, ?, ?
WHERE (SELECT COUNT(*) FROM fleet_scan_jobs WHERE ${RETAINED_PREDICATE}) < ?`;
// The first-writer-wins guard: a terminal row can never be moved, and the
// account scope is part of the key, so no statement can write another account's
// job even if a record were mis-assembled here.
const JOB_UPDATE_IF_OPEN = `UPDATE fleet_scan_jobs SET status = ?, updated_at = ?, finished_at = ?, outcome = ?
WHERE job_id = ? AND account_id = ? AND NOT (status IN ('succeeded', 'failed'))`;
const JOB_DELETE = "DELETE FROM fleet_scan_jobs WHERE job_id = ?";
const JOB_SELECT_ONE = `SELECT ${JOB_COLUMNS} FROM fleet_scan_jobs WHERE job_id = ? LIMIT 1`;

function invalid() {
  return new Error("FLEET_SCAN_JOB_STORAGE_INVALID");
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

/** A bounded, printable passthrough field, or `null` when it cannot be one. */
function boundedText(value) {
  return typeof value === "string" && PRINTABLE.test(value) ? value : null;
}

function boundedCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Re-encode an outcome through an allowlist, so the persisted column is the
 * bounded summary by construction. An impossible `state` is the one field that
 * raises: it is the field the service and first-writer-wins both key on, and the
 * service never produces anything else. The rest are normalized down, because a
 * provider value that is merely the wrong shape must not fail a request.
 */
function encodeOutcome(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  if (value.state !== "ok" && value.state !== "error") throw invalid();
  const encoded = value.state === "ok"
    ? {
      state: "ok",
      source: boundedText(value.source),
      coverage: value.coverage === "complete" ? "complete" : null,
      totalLicenses: boundedCount(value.totalLicenses),
      rowCount: boundedCount(value.rowCount),
      startedAt: boundedText(value.startedAt),
      fetchedAt: boundedText(value.fetchedAt),
    }
    : {
      state: "error",
      code: typeof value.code === "string" && ERROR_CODE.test(value.code) ? value.code : "FLEET_SCAN_FAILED",
      status: Number.isSafeInteger(value.status) && value.status >= 100 && value.status <= 599 ? value.status : 502,
    };
  const json = JSON.stringify(encoded);
  if (json.length > MAX_OUTCOME_CHARS) throw invalid();
  return json;
}

function decodeOutcome(json) {
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw invalid();
  }
  // Re-encoded rather than trusted, so a hand-written row is normalized to the
  // shape the service produces, or rejected when it is not a job outcome.
  return JSON.parse(encodeOutcome(parsed));
}

/**
 * The logical form of one job: what it means, not how it is stored. A delta is
 * computed by comparing these encodings, so mutating the record the service
 * keeps (the same object `insert()` was handed) is what makes it dirty.
 */
function logicalRecord(record) {
  const jobId = assertString(record?.jobId, JOB_ID);
  const accountId = assertString(record?.accountId, ACCOUNT_ID);
  const executor = assertString(record?.executor, EXECUTOR);
  if (typeof record.status !== "string" || !STATUSES.has(record.status)) throw invalid();
  const startedAt = fixedStamp(record.startedAt);
  const updatedAt = fixedStamp(record.updatedAt);
  const terminal = TERMINAL_STATUSES.has(record.status);
  if (terminal) {
    if (record.finishedAt === null || record.finishedAt === undefined) throw invalid();
    if (record.outcome === null || record.outcome === undefined) throw invalid();
  } else if ((record.finishedAt ?? null) !== null || (record.outcome ?? null) !== null) {
    // A live job carrying an outcome is what the migration's terminal/live
    // constraint refuses, so it is refused here too rather than discovered as a
    // constraint failure after the request has been served.
    throw invalid();
  }
  return {
    jobId,
    accountId,
    executor,
    status: record.status,
    startedAt,
    updatedAt,
    finishedAt: terminal ? fixedStamp(record.finishedAt) : null,
    outcome: terminal ? encodeOutcome(record.outcome) : null,
  };
}

function encodeLogical(logical) {
  return JSON.stringify(logical);
}

/** One persisted row as the same logical form, or `invalid()` if it is not one. */
function rowLogical(row) {
  if (!row || typeof row !== "object") throw invalid();
  const jobId = assertString(row.job_id, JOB_ID);
  const accountId = assertString(row.account_id, ACCOUNT_ID);
  const executor = assertString(row.executor, EXECUTOR);
  if (typeof row.status !== "string" || !STATUSES.has(row.status)) throw invalid();
  const startedAt = fixedStamp(row.started_at);
  const updatedAt = fixedStamp(row.updated_at);
  const terminal = TERMINAL_STATUSES.has(row.status);
  if (terminal) {
    if (row.finished_at === null || row.finished_at === undefined) throw invalid();
    if (row.outcome === null || row.outcome === undefined) throw invalid();
  } else if ((row.finished_at ?? null) !== null || (row.outcome ?? null) !== null) {
    throw invalid();
  }
  return {
    jobId,
    accountId,
    executor,
    status: row.status,
    startedAt,
    updatedAt,
    finishedAt: terminal ? fixedStamp(row.finished_at) : null,
    // Re-encoded through the same allowlist the writer uses, so a row this
    // adapter just read is not immediately considered dirty.
    outcome: terminal ? encodeOutcome(decodeOutcome(row.outcome)) : null,
  };
}

/** The working-set record for a logical job. Mutable, because `settle()` is. */
function recordOf(logical) {
  return {
    jobId: logical.jobId,
    accountId: logical.accountId,
    executor: logical.executor,
    status: logical.status,
    startedAt: logical.startedAt,
    updatedAt: logical.updatedAt,
    finishedAt: logical.finishedAt,
    outcome: logical.outcome === null ? null : decodeOutcome(logical.outcome),
  };
}

function valuesOf(logical) {
  return [logical.jobId, logical.accountId, logical.executor, logical.status, logical.startedAt, logical.updatedAt, logical.finishedAt, logical.outcome];
}

function rowsOf(result) {
  if (!result || !Array.isArray(result.results)) throw invalid();
  return result.results;
}

/**
 * How many rows a write touched. D1 always reports this for `run()`; requiring
 * it is what makes the guarded insert's refusal observable at all, so a response
 * is never returned for a scan whose record did not land.
 */
function changesOf(result) {
  const changes = result?.meta?.changes;
  if (!Number.isSafeInteger(changes)) throw invalid();
  return changes;
}

function chunk(values, size) {
  const chunks = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}

export function createD1FleetScanJobStore({ db, storageKey, now = Date.now, maxJobs = MAX_FLEET_SCAN_JOBS, retentionMs = FLEET_SCAN_JOB_RETENTION_MS } = {}) {
  if (!db || typeof db !== "object" || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("FLEET_SCAN_JOB_STORAGE_CONFIG_INVALID");
  // Optional, and checked anyway so the option that feeds the session adapter
  // cannot quietly carry malformed material into this one. Nothing here is
  // encrypted, so the key is never used after it is validated.
  if (storageKey !== undefined && storageKey !== null) {
    const rawKey = typeof storageKey === "string" ? parseStorageKey(storageKey) : storageKey;
    if (!isStorageKeyring(rawKey) && (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== 32)) throw new Error("FLEET_SCAN_JOB_STORAGE_CONFIG_INVALID");
  }
  // The in-memory store's own limits, and its own codes.
  if (!Number.isSafeInteger(maxJobs) || maxJobs < 1 || maxJobs > MAX_FLEET_SCAN_JOBS) throw new Error("FLEET_SCAN_JOB_LIMIT_INVALID");
  if (!Number.isSafeInteger(retentionMs) || retentionMs < 1 || retentionMs > FLEET_SCAN_JOB_RETENTION_MS) throw new Error("FLEET_SCAN_RETENTION_INVALID");

  // The working set the service reads. It holds the very objects `insert()` was
  // handed, because the service keeps mutating that one record from `pending`
  // through its terminal outcome. The delta is computed at flush time for that
  // reason: there is no separate `persist()` step here to hook.
  const jobs = new Map();
  // Job ids the application removed from the working set (the retention sweep)
  // that this isolate still believes are in D1. A removal is deleted once, and
  // only after the `DELETE` has landed.
  const removed = new Set();
  // What this isolate believes D1 holds, as the logical encoding. Only a
  // completed write advances it, so a failed write stays dirty.
  let accepted = new Map();
  let purgeCutoff = null;
  let hydration = null;
  // Rows the last hydrate or read-through could not read. They are left in the
  // database for investigation, exactly like the session and tenant adapters.
  let unreadable = 0;
  const counters = { written: 0, refusals: 0, converged: 0, purgeFailures: 0 };

  function cutoffFor(timestamp) {
    if (!Number.isFinite(timestamp) || timestamp <= 0) throw invalid();
    return new Date(timestamp - retentionMs).toISOString();
  }

  function nowCutoff() {
    return cutoffFor(typeof now === "function" ? now() : now);
  }

  /**
   * Drop this isolate's expired terminal jobs and queue the durable sweep.
   *
   * The rule is the in-memory store's: a terminal job whose recorded finish is
   * unreadable can never be polled usefully, so it is dropped rather than being
   * allowed to occupy the ceiling forever. A live job is never pruned, because
   * it still owns an outcome a caller may be waiting for.
   */
  function purge() {
    const cutoff = nowCutoff();
    const cutoffMs = Date.parse(cutoff);
    for (const [id, record] of jobs) {
      if (!TERMINAL_STATUSES.has(record.status)) continue;
      const finishedAt = Date.parse(record.finishedAt ?? "");
      if (Number.isFinite(finishedAt) && finishedAt > cutoffMs) continue;
      jobs.delete(id);
      removed.add(id);
    }
    purgeCutoff = cutoff;
    return jobs.size;
  }

  /**
   * The retained count this isolate knows: every job it has inserted, plus every
   * row it believes D1 holds, minus the rows whose own `DELETE` is already
   * queued (a purged row has left the working set, and `flush()` runs the sweep
   * before it inserts anything, so it does not occupy the ceiling here any
   * more). The database counts the same set again inside the insert statement,
   * which is what makes the ceiling independent of this isolate's view.
   */
  function retainedCount() {
    let count = 0;
    for (const id of accepted.keys()) if (jobs.has(id) || !removed.has(id)) count += 1;
    for (const id of jobs.keys()) if (!accepted.has(id)) count += 1;
    return count;
  }

  function nextDelta() {
    const next = new Map();
    const inserts = [];
    const updates = [];
    for (const [id, record] of jobs) {
      const encoded = encodeLogical(logicalRecord(record));
      next.set(id, encoded);
      const previous = accepted.get(id);
      if (previous === undefined) inserts.push(record);
      else if (previous !== encoded) updates.push(record);
    }
    const deletes = [];
    for (const id of removed) if (!jobs.has(id) && accepted.has(id)) deletes.push(id);
    return { inserts, updates, deletes, accepted: next, cutoff: purgeCutoff };
  }

  /** Adopt a durable row over a stale local one, which is how this converges. */
  function adopt(logical) {
    const record = recordOf(logical);
    jobs.set(record.jobId, record);
    accepted.set(record.jobId, encodeLogical(logical));
    removed.delete(record.jobId);
    counters.converged += 1;
    return record;
  }

  /** Re-read one row after a refused update, and adopt it or drop it. */
  async function converge(ids) {
    for (const id of ids) {
      const row = rowsOf(await db.prepare(JOB_SELECT_ONE).bind(id).all())[0];
      if (!row) {
        // The row is gone (the sweep reached it), so the local record is not a
        // job any caller can still resolve and the next delta deletes it.
        jobs.delete(id);
        removed.add(id);
        continue;
      }
      adopt(rowLogical(row));
    }
  }

  /**
   * Write one delta. A purge failure is reported and counted rather than raised:
   * the sweep is hygiene, the guarded insert below is the ceiling's authority,
   * and a table that is genuinely full refuses there with its own code.
   */
  async function writeDelta(delta) {
    if (delta.cutoff !== null) {
      try {
        await db.prepare(JOB_PURGE).bind(delta.cutoff).run();
        if (purgeCutoff === delta.cutoff) purgeCutoff = null;
      } catch (error) {
        counters.purgeFailures += 1;
        console.error(JSON.stringify({ event: "fleet_scan_storage_purge_failed", code: error?.code ?? error?.message ?? "FLEET_SCAN_PURGE_FAILED" }));
      }
    }
    for (const group of chunk(delta.deletes, STATEMENTS_PER_BATCH)) {
      await db.batch(group.map(id => db.prepare(JOB_DELETE).bind(id)));
    }
    // The floor can move between two flushes, so it is taken once per write.
    const cutoff = delta.cutoff ?? nowCutoff();
    const refused = [];
    let refusedCapacity = null;
    for (const record of delta.inserts) {
      const logical = logicalRecord(record);
      const result = await db.prepare(JOB_INSERT_IF_ROOM).bind(...valuesOf(logical), cutoff, maxJobs).run();
      if (changesOf(result) === 0) {
        // The database's retained count is at the ceiling, so this job was not
        // recorded. Later inserts in this delta are not attempted: the ceiling
        // has been reached, and trying again would only spend a round trip.
        refusedCapacity = logical.jobId;
        break;
      }
      // Advance the baseline for the write that just landed, before the pass can
      // end early. `flush()` publishes `delta.accepted` only on a clean pass, so
      // without this the refusal below would leave this id looking unwritten,
      // the next flush would re-insert it, and the primary key would turn one
      // capacity refusal into an isolate that can never flush again.
      accepted.set(logical.jobId, encodeLogical(logical));
      counters.written += 1;
    }
    if (refusedCapacity === null) {
      for (const record of delta.updates) {
        const logical = logicalRecord(record);
        const result = await db.prepare(JOB_UPDATE_IF_OPEN)
          .bind(logical.status, logical.updatedAt, logical.finishedAt, logical.outcome, logical.jobId, logical.accountId)
          .run();
        // Zero changes means the row is already terminal (another isolate
        // settled it first) or gone. Neither is a reason to fail this request:
        // the service's own rule is that a late resolution may report, never
        // rewrite, history. The isolate re-reads the row instead of keeping a
        // stale copy.
        if (changesOf(result) === 0) refused.push(logical.jobId);
        else counters.written += 1;
      }
    }
    return { refused, refusedCapacity };
  }

  /**
   * Drain every delta that exists, including one a concurrent request mutates
   * while this flush is suspended on I/O. The accepted baseline advances only
   * after its own writes land, so a failure leaves the affected records dirty
   * for the next flush instead of confirming a state D1 does not have.
   */
  async function flush() {
    for (let pass = 1; ; pass += 1) {
      if (pass > MAX_FLUSH_PASSES) throw invalid();
      const delta = nextDelta();
      if (delta.inserts.length === 0 && delta.updates.length === 0 && delta.deletes.length === 0 && delta.cutoff === null) {
        accepted = delta.accepted;
        return;
      }
      let refused;
      let refusedCapacity;
      try {
        ({ refused, refusedCapacity } = await writeDelta(delta));
      } catch (error) {
        // The delta stays queued: a transient D1 fault is retried by the next
        // flush in this isolate rather than reported as a delivered write.
        throw new Error("FLEET_SCAN_JOB_STORAGE_UNAVAILABLE", { cause: error });
      }
      if (refusedCapacity !== null) {
        // Nothing was recorded for that job, so it leaves the working set: a
        // caller that polls it gets the same answer it would get for a job that
        // was never accepted, and the next flush in this isolate is clean
        // instead of failing every later request on the same record.
        jobs.delete(refusedCapacity);
        removed.delete(refusedCapacity);
        accepted.delete(refusedCapacity);
        counters.refusals += 1;
        throw new ProviderError("FLEET_SCAN_CAPACITY", 503);
      }
      accepted = delta.accepted;
      for (const id of delta.deletes) removed.delete(id);
      if (refused.length) await converge(refused);
    }
  }

  /**
   * Load the retained set once per isolate, then sweep what has expired.
   *
   * This is the one adapter that loads its set whole, and it can because the set
   * is bounded by construction: the ceiling and the retention window apply to
   * the table, so a healthy database has at most `maxJobs` retained rows. That
   * is what lets `insert()` decide against the database's retained count instead
   * of this isolate's memory. Expired rows are excluded by the statement itself,
   * so a long-lived table cannot pull them in.
   */
  async function runHydrate() {
    unreadable = 0;
    const cutoff = nowCutoff();
    const rows = rowsOf(await db
      .prepare(`SELECT ${JOB_COLUMNS} FROM fleet_scan_jobs WHERE ${RETAINED_PREDICATE} ORDER BY started_at, job_id LIMIT ${maxJobs + 1}`)
      .bind(cutoff)
      .all());

    // Built separately and published only after every check passes, so a hydrate
    // that ends up failing leaves no partially loaded working set behind.
    const records = new Map();
    const nextAccepted = new Map();
    for (const row of rows) {
      let logical;
      try {
        logical = rowLogical(row);
      } catch {
        unreadable += 1;
        continue;
      }
      records.set(logical.jobId, recordOf(logical));
      nextAccepted.set(logical.jobId, encodeLogical(logical));
    }

    // A table that yields rows but not one readable job is a schema or key-shape
    // failure, not "this deployment has no jobs", and reporting an empty store
    // would hide it. The same fail-closed posture as the session and tenant
    // adapters' key probe.
    if (rows.length > 0 && unreadable === rows.length) throw invalid();

    // One row past the ceiling is a real overflow, not a truncation: the guarded
    // insert is what prevents it, so seeing it means the ceiling was bypassed (a
    // hand-written row, or a writer outside this adapter). Reported loudly
    // rather than silently keeping a slice.
    if (rows.length > maxJobs) throw new Error("FLEET_SCAN_JOB_STORAGE_CAPACITY_EXCEEDED");

    jobs.clear();
    for (const [id, record] of records) jobs.set(id, record);
    accepted = nextAccepted;
    removed.clear();

    if (unreadable > 0) {
      // A scoped failure: the row is left where it is and excluded here, so one
      // poisoned record cannot take down every other account's requests. Only
      // the count is logged, never an account or a job id.
      console.error(JSON.stringify({ event: "fleet_scan_storage_rows_unreadable", rows: unreadable }));
    }

    // Retention cleanup is opportunistic: the read above already excludes
    // expired rows, so an expired backlog cannot crowd out a live job.
    try {
      await db.prepare(JOB_PURGE).bind(cutoff).run();
      if (purgeCutoff === cutoff) purgeCutoff = null;
    } catch { /* the next sweep retries */ }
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

  /**
   * Read one job back by id. This is the miss path a consumer in a different
   * isolate needs: the isolate that started a job is not the isolate the
   * consumer runs in, and `hydrate()` is memoized for the isolate's lifetime, so
   * this read-through is what makes a job written elsewhere settleable here.
   *
   * The read is deliberately not account-scoped — it only populates the working
   * set. The account check stays in `read()`, which is the only one of the two
   * the service reaches, and neither is reachable from a route. A lookup that
   * misses still returns `null`, and an unreadable row is counted rather than
   * reported as absent.
   */
  async function loadJob(jobId) {
    if (typeof jobId !== "string" || !JOB_ID.test(jobId)) return null;
    const current = jobs.get(jobId);
    if (current) return current;
    const row = rowsOf(await db.prepare(JOB_SELECT_ONE).bind(jobId).all())[0];
    if (!row) return null;
    let logical;
    try {
      logical = rowLogical(row);
    } catch {
      unreadable += 1;
      console.error(JSON.stringify({ event: "fleet_scan_storage_rows_unreadable", rows: unreadable }));
      return null;
    }
    // Re-read after the suspension: a concurrent mutation in this isolate owns
    // the id now, and its record is newer than the stored one by definition.
    return jobs.get(jobId) ?? adopt(logical);
  }

  return Object.freeze({
    jobs,
    maxJobs,
    retentionMs,
    /**
     * Validate a new job, refuse it at the ceiling before any provider read
     * starts, and queue its write. It stores the very record the service keeps,
     * so the service's own mutations are what the next flush writes.
     */
    insert(record) {
      const logical = logicalRecord(record);
      purge();
      if (retainedCount() >= maxJobs) throw new ProviderError("FLEET_SCAN_CAPACITY", 503);
      jobs.set(logical.jobId, record);
      return record;
    },
    /**
     * The account scope is the authorization, not the caller-supplied id. A job
     * owned by another account is reported exactly like one that does not exist,
     * so the store is not an existence oracle across tenants.
     */
    read({ accountId, jobId } = {}) {
      const record = typeof jobId === "string" ? jobs.get(jobId) : undefined;
      if (!record || record.accountId !== accountId) throw new ProviderError("FLEET_SCAN_JOB_NOT_FOUND", 404);
      return record;
    },
    purge,
    hydrate,
    flush,
    loadJob,
    unreadable: () => unreadable,
    stats: () => ({ ...counters }),
  });
}

export { MAX_OUTCOME_CHARS };
