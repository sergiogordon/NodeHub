import { randomUUID } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";

/**
 * Fleet-scan job service.
 *
 * `/api/statistics/fleet-performance` answers with a complete batched scan of
 * every owned license. Until now that scan existed only as the side effect of
 * one HTTP request: nothing recorded that it had run, which account it ran for,
 * or how it ended. The route keeps the same answer, but the scan now runs as a
 * *job* — `start()` records a job id, the account, the start time, the executor
 * and the outcome, and `status()` reads that record back.
 *
 * A job is `pending` from the moment it is recorded until the executor is
 * handed it, `running` while the executor owns it, and `succeeded` or `failed`
 * once an outcome exists. The synchronous executor below runs inside the
 * request, so the first two states are brief there; a queued job that waits for
 * a consumer is the case where the distinction is visible.
 *
 * Where the Queue/Workflow seam is
 * --------------------------------
 * The seam is the `executor` argument to `createFleetScanService`. An executor
 * is called once per job with `{ jobId, accountId, scan, job }` and resolves
 * with `{ payload }` (the scan result the caller receives) or `{ summary }`
 * (bounded metadata only). The default executor runs the existing batched scan
 * in process, so a job goes pending -> running -> succeeded|failed inside the
 * request that asked for it.
 *
 * A Cloudflare Queue or Workflow consumer replaces that object and nothing
 * else. Its `run()` sends `{ jobId, accountId }` to the queue instead of
 * scanning here, the consumer finishes the job in its own isolate through
 * `settle()`, and the executor resolves with the payload read back from that
 * completion. The call site does not change: `start({ accountId, scan })`
 * followed by `await job.result` is the same code for either executor.
 *
 * The second swap point is the job store. The store below is per-isolate and in
 * memory, so a consumer running elsewhere can only complete a job once it is a
 * durable adapter (D1). That is why every job carries its own id and why the
 * stored record is small enough to persist verbatim: identity, timestamps, the
 * executor name and a bounded outcome — never the scan payload.
 *
 * Recording, and where the account scope comes from
 * -----------------------------------------------
 * The service is what knows a scan started and how it ended, so it is what files
 * `fleet_scan_started` and `fleet_scan_completed` through the audit boundary it
 * is handed. Both are written from the transition itself — `start()` for the
 * former, and `complete()`/`fail()`, the only two functions that move a job to a
 * terminal status, for the latter — so a job an external consumer settles is
 * recorded here too, and neither event can be written twice.
 *
 * What is *not* recorded is the payload. The metadata is the job's status and,
 * on completion, its elapsed time: no rows, no license id, no upstream message,
 * none of which this event type's allowlist would accept anyway.
 *
 * The audit scope is the tenant account id, and it is not the job's own
 * `accountId` — that one is the scan's scope key (`subject:wallet`) and naming a
 * session key as an account in the trail would be wrong. The caller that has a
 * tenant hands it in as `auditAccountId`, and the value is held on the job record
 * in memory only: every durable adapter encodes an explicit field list, so it is
 * never stored and never returned by `status()`. A completion settled in another
 * isolate therefore carries `null` — the record it read back has no tenant to
 * name — rather than promoting the scan scope key into the column. That is
 * deliberate: an audit row with no account is worse to read than a precise one,
 * but a row naming the wrong account is worse still.
 */

export const FLEET_SCAN_JOB_STATUSES = Object.freeze(["pending", "running", "succeeded", "failed"]);
// A retained record is small (ids, timestamps, six outcome fields), but the
// store is still bounded the way every other store in this repository is: a
// named ceiling with a loud failure rather than silently dropping a job a
// caller may still be polling. Terminal jobs are pruned after the retention
// window, so a long-lived isolate does not fill the ceiling with finished work.
export const MAX_FLEET_SCAN_JOBS = 4096;
export const FLEET_SCAN_JOB_RETENTION_MS = 15 * 60 * 1000;

const ACCOUNT_ID = /^[^\u0000-\u001F\u007F]{1,320}$/;
const JOB_ID = /^[A-Za-z0-9_-]{8,64}$/;
const ERROR_CODE = /^[A-Z0-9_]{1,80}$/;
const TERMINAL_STATUSES = new Set(["succeeded", "failed"]);

function isoTimestamp(now) {
  const date = new Date(typeof now === "function" ? now() : now);
  if (!Number.isFinite(date.getTime())) throw new Error("FLEET_SCAN_TIME_INVALID");
  return date.toISOString();
}

function assertAccountId(value) {
  if (typeof value !== "string" || !ACCOUNT_ID.test(value)) throw new ProviderError("FLEET_SCAN_ACCOUNT_INVALID", 400);
  return value;
}

function assertJobId(value) {
  if (typeof value !== "string" || !JOB_ID.test(value)) throw new ProviderError("FLEET_SCAN_JOB_ID_INVALID", 400);
  return value;
}

// A job record is written from an error the provider raised, so it must never
// carry a message, a cause or a payload: codes are the only stable, reviewed
// part of a failure, and an upstream message can quote account data.
function errorCode(error) {
  return typeof error?.code === "string" && ERROR_CODE.test(error.code) ? error.code : "FLEET_SCAN_FAILED";
}

function errorStatus(error) {
  return Number.isSafeInteger(error?.status) ? error.status : 502;
}

// The stored outcome is a bounded summary. `payload` is read for the fields
// listed here only; `rows` (and every license identifier inside them) stays in
// the response the route already returns and never reaches the job record.
function boundedOutcome(value) {
  const input = value && typeof value === "object" ? value : {};
  const rowCount = Array.isArray(input.rows) ? input.rows.length : Number.isSafeInteger(input.rowCount) ? input.rowCount : null;
  return Object.freeze({
    source: typeof input.source === "string" ? input.source : null,
    coverage: input.coverage === "complete" ? "complete" : null,
    totalLicenses: Number.isSafeInteger(input.totalLicenses) ? input.totalLicenses : null,
    rowCount,
    startedAt: typeof input.startedAt === "string" ? input.startedAt : null,
    fetchedAt: typeof input.fetchedAt === "string" ? input.fetchedAt : null,
  });
}

function snapshot(record) {
  return Object.freeze({
    jobId: record.jobId,
    accountId: record.accountId,
    status: record.status,
    executor: record.executor,
    startedAt: record.startedAt,
    updatedAt: record.updatedAt,
    finishedAt: record.finishedAt,
    outcome: record.outcome,
  });
}

// The elapsed time of a finished job, or `null` when one of the two fixed-width
// timestamps cannot be read. Both are written by `start()` and by `complete()` /
// `fail()` themselves, so a `null` here means the record was not one this
// service produced and a guessed duration would be worse than none.
function elapsedMs(record) {
  const started = Date.parse(record.startedAt ?? "");
  const finished = Date.parse(record.finishedAt ?? "");
  return Number.isFinite(started) && Number.isFinite(finished) && finished >= started ? finished - started : null;
}

// The terminal status, and the elapsed time when there is a readable one. The
// failure code the job record keeps is deliberately not part of this: an audit
// row names the outcome, and the job record is where a code can be read back.
function completionMetadata(record) {
  const duration = elapsedMs(record);
  return duration === null ? { status: record.status } : { status: record.status, durationMs: duration };
}

export function createFleetScanJobStore({ now = Date.now, maxJobs = MAX_FLEET_SCAN_JOBS, retentionMs = FLEET_SCAN_JOB_RETENTION_MS } = {}) {
  if (!Number.isSafeInteger(maxJobs) || maxJobs < 1 || maxJobs > MAX_FLEET_SCAN_JOBS) throw new Error("FLEET_SCAN_JOB_LIMIT_INVALID");
  if (!Number.isSafeInteger(retentionMs) || retentionMs < 1 || retentionMs > FLEET_SCAN_JOB_RETENTION_MS) throw new Error("FLEET_SCAN_RETENTION_INVALID");
  const jobs = new Map();

  function purge() {
    const cutoff = (typeof now === "function" ? now() : now) - retentionMs;
    for (const [id, record] of jobs) {
      if (!TERMINAL_STATUSES.has(record.status)) continue;
      const finishedAt = Date.parse(record.finishedAt ?? "");
      // A terminal job whose timestamp cannot be read can never be polled
      // usefully, so it is dropped instead of being allowed to wedge the
      // ceiling permanently.
      if (Number.isFinite(finishedAt) && finishedAt > cutoff) continue;
      jobs.delete(id);
    }
    return jobs.size;
  }

  function insert(record) {
    purge();
    if (jobs.size >= maxJobs) throw new ProviderError("FLEET_SCAN_CAPACITY", 503);
    jobs.set(record.jobId, record);
    return record;
  }

  function read({ accountId, jobId }) {
    const record = jobs.get(jobId);
    // The account scope is the authorization, not the caller-supplied id. A job
    // owned by another account is reported exactly like one that does not
    // exist, so the store is not an existence oracle across tenants.
    if (!record || record.accountId !== accountId) throw new ProviderError("FLEET_SCAN_JOB_NOT_FOUND", 404);
    return record;
  }

  return Object.freeze({ jobs, maxJobs, retentionMs, persist: () => {}, purge, insert, read });
}

/**
 * The executor the route uses today: run the batched scan in process and hand
 * the payload back to the caller. `{ payload }` means "this is the value the
 * call site receives". A queue or workflow executor returns the payload it read
 * back after its consumer called `settle()`, or `{ summary }` when the payload
 * never needs to travel back into the request.
 */
export function synchronousFleetScanExecutor({ scan }) {
  return scan().then(payload => ({ payload }));
}

export function createFleetScanService({ executor = synchronousFleetScanExecutor, store = createFleetScanJobStore(), now = Date.now, jobId = () => randomUUID(), auditLog = null } = {}) {
  if (!store || !(store.jobs instanceof Map) || typeof store.insert !== "function" || typeof store.read !== "function" || typeof store.purge !== "function") {
    throw new Error("FLEET_SCAN_JOB_STORE_INVALID");
  }
  if (typeof executor !== "function" && typeof executor?.run !== "function") throw new Error("FLEET_SCAN_EXECUTOR_INVALID");
  // Optional, because the Node profile runs without a trail. A recorder that is
  // supplied but is not one is a wiring error rather than a scan that silently
  // goes unrecorded.
  if (auditLog !== null && auditLog !== undefined && typeof auditLog.record !== "function") throw new Error("FLEET_SCAN_AUDIT_INVALID");
  const audit = auditLog ?? null;
  const executorName = typeof executor.name === "string" && executor.name.length > 0 ? executor.name : "custom";
  const runExecutor = typeof executor === "function" ? executor : context => executor.run(context);
  // The payload belongs to whoever started the job; the job record never holds
  // it. This map only carries it from the executor to that caller, and drops the
  // entry the moment the job settles.
  const pending = new Map();

  /**
   * File one scan event. `record()` never throws — that is the audit boundary's
   * own contract, and the reason a scan cannot gain an audit failure mode by
   * being recorded — so there is no try/catch here and nothing to unwind.
   * A scope the caller could not supply is passed through as `null` rather than
   * guessed at.
   */
  function auditScan(eventType, record, metadata) {
    if (!audit) return;
    audit.record({ eventType, accountId: record.auditAccountId ?? null, metadata });
  }

  function complete(record, summary) {
    record.status = "succeeded";
    record.finishedAt = isoTimestamp(now);
    record.updatedAt = record.finishedAt;
    record.outcome = Object.freeze({ state: "ok", ...boundedOutcome(summary) });
    auditScan("fleet_scan_completed", record, completionMetadata(record));
  }

  function fail(record, error) {
    record.status = "failed";
    record.finishedAt = isoTimestamp(now);
    record.updatedAt = record.finishedAt;
    record.outcome = Object.freeze({ state: "error", code: errorCode(error), status: errorStatus(error) });
    auditScan("fleet_scan_completed", record, completionMetadata(record));
  }

  function deliver(id, delivery) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    // Reject with the value the executor rejected with, unchanged: the error
    // code, status and shape belong to the provider, not to this service.
    if (delivery.failed) entry.reject(delivery.error);
    else entry.resolve(delivery.payload ?? null);
  }

  function finishSuccess(record, value) {
    // A job an external consumer already settled keeps that outcome: the
    // executor's late resolution may only report, never rewrite, history.
    if (TERMINAL_STATUSES.has(record.status)) return snapshot(record);
    if (!value || typeof value !== "object" || (value.payload === undefined && value.summary === undefined)) {
      return finishFailure(record, new ProviderError("FLEET_SCAN_EXECUTOR_INVALID", 500));
    }
    const payload = value.payload ?? null;
    complete(record, payload ?? value.summary);
    deliver(record.jobId, { failed: false, payload });
    return snapshot(record);
  }

  function finishFailure(record, error) {
    if (TERMINAL_STATUSES.has(record.status)) return snapshot(record);
    fail(record, error);
    deliver(record.jobId, { failed: true, error });
    return snapshot(record);
  }

  function start({ accountId, scan, auditAccountId } = {}) {
    const owner = assertAccountId(accountId);
    if (typeof scan !== "function") throw new ProviderError("FLEET_SCAN_REQUEST_INVALID", 400);
    const id = assertJobId(jobId());
    if (store.jobs.has(id) || pending.has(id)) throw new ProviderError("FLEET_SCAN_JOB_ID_INVALID", 500);
    const startedAt = isoTimestamp(now);
    // `auditAccountId` is carried on the record but is not part of it: every
    // durable adapter encodes an explicit field list, so this value never reaches
    // a row and never reaches `status()`.
    const record = { jobId: id, accountId: owner, status: "pending", executor: executorName, startedAt, updatedAt: startedAt, finishedAt: null, outcome: null, auditAccountId: auditAccountId ?? null };
    // Bounded here, before any upstream work starts: a refused job must not
    // have already issued provider reads.
    store.insert(record);
    record.status = "running";
    record.updatedAt = isoTimestamp(now);
    // Filed after the job exists and before the executor is handed it: a job the
    // store refused records no start, and the start is filed before the first
    // upstream read rather than after it.
    auditScan("fleet_scan_started", record, { status: record.status });

    let resolveResult;
    let rejectResult;
    const result = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
    // The caller may hold this promise for a while before awaiting it (the route
    // caches it for two minutes), and a failure nobody has attached to yet is a
    // recorded job outcome, not an unhandled rejection.
    result.catch(() => {});
    pending.set(id, { reject: rejectResult, resolve: resolveResult });

    // Invoked synchronously so the first upstream read starts in the same tick
    // it did before this service existed.
    let outcome;
    try {
      outcome = runExecutor({ jobId: id, accountId: owner, scan, job: snapshot(record) });
    } catch (error) {
      finishFailure(record, error);
      return { jobId: id, accountId: owner, executor: executorName, startedAt, status: record.status, result };
    }
    Promise.resolve(outcome).then(
      value => finishSuccess(record, value),
      error => finishFailure(record, error),
    );
    return { jobId: id, accountId: owner, executor: executorName, startedAt, status: record.status, result };
  }

  function status({ accountId, jobId: requestedJobId } = {}) {
    return snapshot(store.read({ accountId: assertAccountId(accountId), jobId: assertJobId(requestedJobId) }));
  }

  /**
   * Finish a job by its durable id. This is the entry point an external
   * consumer (a Cloudflare Queue consumer today, a Workflow later) uses, which
   * is why the executor is the only thing that has to change for the scan to
   * leave the request.
   */
  function settle({ accountId, jobId: requestedJobId, outcome } = {}) {
    const record = store.read({ accountId: assertAccountId(accountId), jobId: assertJobId(requestedJobId) });
    if (TERMINAL_STATUSES.has(record.status)) throw new ProviderError("FLEET_SCAN_JOB_SETTLED", 409);
    if (!outcome || typeof outcome !== "object" || Array.isArray(outcome) || (outcome.state !== "ok" && outcome.state !== "error")) {
      throw new ProviderError("FLEET_SCAN_OUTCOME_INVALID", 400);
    }
    if (outcome.state === "error") {
      const error = new ProviderError(errorCode(outcome), errorStatus(outcome));
      fail(record, error);
      deliver(record.jobId, { failed: true, error });
    } else {
      const payload = outcome.payload ?? null;
      complete(record, payload ?? outcome.summary);
      deliver(record.jobId, { failed: false, payload });
    }
    return snapshot(record);
  }

  return Object.freeze({ start, status, settle, store });
}
