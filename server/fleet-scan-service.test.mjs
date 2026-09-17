import assert from "node:assert/strict";
import test from "node:test";
import { createFleetScanJobStore, createFleetScanService, FLEET_SCAN_JOB_RETENTION_MS, FLEET_SCAN_JOB_STATUSES, MAX_FLEET_SCAN_JOBS } from "./fleet-scan-service.mjs";
import { FLEET_PERFORMANCE_ROUTE } from "./fleet-performance.mjs";
import { createLiveData } from "./live-data.mjs";
import { ProviderError } from "./provider-http.mjs";
import { assertAppEnvelope } from "./schemas.mjs";

const payload = Object.freeze({
  source: "upstream",
  totalLicenses: 3,
  coverage: "complete",
  startedAt: "2026-09-15T00:00:00.000Z",
  fetchedAt: "2026-09-15T00:00:05.000Z",
  rows: Object.freeze([
    Object.freeze({ licenseId: "license-1", nodeId: "node-1" }),
    Object.freeze({ licenseId: "license-2", nodeId: "node-2" }),
    Object.freeze({ licenseId: "license-3", nodeId: "node-3" }),
  ]),
});

// Deterministic, pattern-valid job ids so a test can name the job it started.
function sequentialJobIds() {
  let issued = 0;
  return () => `job-${String(++issued).padStart(8, "0")}`;
}

// assert.throws compares but does not return the error, and the account-scope
// tests need the errors themselves to prove that two failures are identical.
function thrown(run) {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

test("a synchronous scan job records its id, account, executor and a bounded outcome", async () => {
  const clock = Date.parse("2026-09-15T00:00:00.000Z");
  const service = createFleetScanService({ now: () => clock, jobId: sequentialJobIds() });
  const job = service.start({ accountId: "acct-owner", scan: async () => payload });

  assert.deepEqual(FLEET_SCAN_JOB_STATUSES, ["pending", "running", "succeeded", "failed"]);
  assert.equal(job.jobId, "job-00000001");
  assert.equal(job.accountId, "acct-owner");
  assert.equal(job.executor, "synchronousFleetScanExecutor");
  assert.equal(job.status, "running");
  assert.equal(service.status({ accountId: "acct-owner", jobId: job.jobId }).status, "running");

  assert.equal(await job.result, payload);
  const record = service.status({ accountId: "acct-owner", jobId: job.jobId });
  assert.equal(record.status, "succeeded");
  assert.equal(record.startedAt, "2026-09-15T00:00:00.000Z");
  assert.equal(record.finishedAt, "2026-09-15T00:00:00.000Z");
  assert.deepEqual(record.outcome, {
    state: "ok",
    source: "upstream",
    coverage: "complete",
    totalLicenses: 3,
    rowCount: 3,
    startedAt: "2026-09-15T00:00:00.000Z",
    fetchedAt: "2026-09-15T00:00:05.000Z",
  });

  // The record is a summary: no rows, no license identifiers, no payload.
  const serialized = JSON.stringify(record);
  assert.equal(serialized.includes("\"rows\""), false);
  assert.equal(serialized.includes("license-"), false);
  assert.equal(serialized.includes("node-"), false);

  // A returned snapshot cannot be used to edit the stored job.
  assert.throws(() => { record.status = "failed"; }, TypeError);
  assert.equal(service.status({ accountId: "acct-owner", jobId: job.jobId }).status, "succeeded");
});

test("a failed scan records a failure job and still surfaces the original error", async () => {
  const service = createFleetScanService({ jobId: sequentialJobIds() });
  const failure = new ProviderError("FLEET_COVERAGE_UNAVAILABLE", 502);
  const job = service.start({ accountId: "acct-owner", scan: async () => { throw failure; } });
  // Identity, not just the code: the route's error handling sees exactly the
  // error the provider raised.
  await assert.rejects(job.result, error => error === failure);
  assert.deepEqual(service.status({ accountId: "acct-owner", jobId: job.jobId }).outcome, { state: "error", code: "FLEET_COVERAGE_UNAVAILABLE", status: 502 });

  // A synchronous throw from the scan and an error without a provider code are
  // both recorded, and an upstream message is never persisted.
  const thrown = service.start({ accountId: "acct-owner", scan: () => { throw new ProviderError("FLEET_SCAN_TIMEOUT", 504); } });
  await assert.rejects(thrown.result, { code: "FLEET_SCAN_TIMEOUT", status: 504 });
  assert.equal(service.status({ accountId: "acct-owner", jobId: thrown.jobId }).outcome.code, "FLEET_SCAN_TIMEOUT");

  const raw = new Error("offline: wallet 0xabc is unavailable");
  const opaque = service.start({ accountId: "acct-owner", scan: async () => { throw raw; } });
  await assert.rejects(opaque.result, error => error === raw);
  const record = service.status({ accountId: "acct-owner", jobId: opaque.jobId });
  assert.deepEqual(record.outcome, { state: "error", code: "FLEET_SCAN_FAILED", status: 502 });
  assert.equal(JSON.stringify(record).includes("offline"), false);
  assert.equal(JSON.stringify(record).includes("0xabc"), false);
});

test("a job is readable and completable only by the account that started it", async () => {
  const waits = new Map();
  const service = createFleetScanService({
    jobId: sequentialJobIds(),
    executor: { name: "queue", run: ({ jobId }) => new Promise(resolve => waits.set(jobId, resolve)) },
  });
  const job = service.start({ accountId: "acct-owner", scan: async () => payload });
  assert.equal(service.status({ accountId: "acct-owner", jobId: job.jobId }).accountId, "acct-owner");

  // The foreign account gets the same answer for this job and for one that was
  // never issued, so the store is not an existence oracle across tenants.
  const foreign = thrown(() => service.status({ accountId: "acct-other", jobId: job.jobId }));
  const unknown = thrown(() => service.status({ accountId: "acct-other", jobId: "job-99999999" }));
  const expected = { code: "FLEET_SCAN_JOB_NOT_FOUND", status: 404, message: "FLEET_SCAN_JOB_NOT_FOUND" };
  assert.deepEqual({ code: foreign.code, status: foreign.status, message: foreign.message }, expected);
  assert.deepEqual({ code: unknown.code, status: unknown.status, message: unknown.message }, expected);

  // A foreign account cannot complete the job either, and the job is untouched.
  assert.throws(() => service.settle({ accountId: "acct-other", jobId: job.jobId, outcome: { state: "ok", payload } }), { code: "FLEET_SCAN_JOB_NOT_FOUND", status: 404 });
  assert.equal(service.status({ accountId: "acct-owner", jobId: job.jobId }).status, "running");

  assert.equal(service.settle({ accountId: "acct-owner", jobId: job.jobId, outcome: { state: "ok", payload } }).status, "succeeded");
  waits.get(job.jobId)({ payload });
  assert.equal(await job.result, payload);
});

test("a queue consumer replaces the executor without changing the call site", async () => {
  const enqueued = [];
  const waits = new Map();
  const queueExecutor = { name: "queue", run: ({ jobId, accountId }) => { enqueued.push({ jobId, accountId }); return new Promise(resolve => waits.set(jobId, resolve)); } };
  const service = createFleetScanService({ executor: queueExecutor, jobId: sequentialJobIds() });

  // Identical call site to the synchronous executor.
  const job = service.start({ accountId: "acct-owner", scan: async () => assert.fail("a queued scan must not run in the request") });
  assert.deepEqual(enqueued, [{ jobId: job.jobId, accountId: "acct-owner" }]);
  assert.equal(job.executor, "queue");
  assert.equal(service.status({ accountId: "acct-owner", jobId: job.jobId }).status, "running");

  // The consumer finishes the job in its own isolate by durable job id, and the
  // executor resolves with what that completion recorded.
  assert.equal(service.settle({ accountId: "acct-owner", jobId: job.jobId, outcome: { state: "ok", payload } }).outcome.rowCount, 3);
  waits.get(job.jobId)({ payload });
  assert.equal(await job.result, payload);
  assert.equal(JSON.stringify(service.status({ accountId: "acct-owner", jobId: job.jobId })).includes("license-"), false);

  // A consumer-reported failure fails the same promise the route awaits.
  const failing = service.start({ accountId: "acct-owner", scan: async () => payload });
  service.settle({ accountId: "acct-owner", jobId: failing.jobId, outcome: { state: "error", code: "FLEET_SCAN_TIMEOUT", status: 504 } });
  waits.get(failing.jobId)({ payload });
  await assert.rejects(failing.result, { code: "FLEET_SCAN_TIMEOUT", status: 504 });
  assert.equal(service.status({ accountId: "acct-owner", jobId: failing.jobId }).status, "failed");

  // A terminal job cannot be completed twice, and an unusable outcome is refused.
  assert.throws(() => service.settle({ accountId: "acct-owner", jobId: job.jobId, outcome: { state: "ok", payload } }), { code: "FLEET_SCAN_JOB_SETTLED", status: 409 });
  const open = service.start({ accountId: "acct-owner", scan: async () => payload });
  assert.throws(() => service.settle({ accountId: "acct-owner", jobId: open.jobId, outcome: { state: "partial" } }), { code: "FLEET_SCAN_OUTCOME_INVALID", status: 400 });
});

test("a scan files a start and one completion, with the audit scope it was given", async () => {
  const events = [];
  const auditLog = { record: event => events.push(event) };
  const account = `acct_${"4".repeat(32)}`;
  let time = Date.parse("2026-09-15T00:00:00.000Z");
  const service = createFleetScanService({ now: () => time, jobId: sequentialJobIds(), auditLog });

  const job = service.start({ accountId: "uno-user:0xaa", scan: async () => payload, auditAccountId: account });
  // The scan's own scope key is not the trail's account, and the started event is
  // filed before the executor is handed the job.
  assert.deepEqual(events, [{ eventType: "fleet_scan_started", accountId: account, metadata: { status: "running" } }]);
  assert.equal(service.status({ accountId: "uno-user:0xaa", jobId: job.jobId }).status, "running");

  time += 2500;
  await job.result;
  assert.deepEqual(events[1], { eventType: "fleet_scan_completed", accountId: account, metadata: { status: "succeeded", durationMs: 2500 } });

  // A failure is a completion too: the terminal status and the elapsed time, and
  // never the provider's code, message or payload.
  const failing = service.start({ accountId: "uno-user:0xaa", scan: async () => { throw new ProviderError("FLEET_COVERAGE_UNAVAILABLE", 502); }, auditAccountId: account });
  await assert.rejects(failing.result, { code: "FLEET_COVERAGE_UNAVAILABLE", status: 502 });
  assert.deepEqual(events[3], { eventType: "fleet_scan_completed", accountId: account, metadata: { status: "failed", durationMs: 0 } });

  // A job started without a tenant names no account rather than a stand-in.
  const anonymous = service.start({ accountId: "uno-user:0xaa", scan: async () => payload });
  await anonymous.result;
  assert.deepEqual(events[4], { eventType: "fleet_scan_started", accountId: null, metadata: { status: "running" } });
  assert.deepEqual(events[5], { eventType: "fleet_scan_completed", accountId: null, metadata: { status: "succeeded", durationMs: 0 } });

  // Nothing the scan returned reaches the trail, and neither does the store's own
  // account record: the audit scope is the only account in these events.
  const serialized = JSON.stringify(events);
  for (const secret of ["license-", "node-", "uno-user", "0xaa"]) assert.equal(serialized.includes(secret), false, `${secret} must not reach the trail`);
  assert.equal(events.length, 6);

  // A wiring mistake is refused where it is made, rather than leaving every scan
  // silently unrecorded.
  assert.throws(() => createFleetScanService({ auditLog: {} }), /FLEET_SCAN_AUDIT_INVALID/);
});

test("a job the store refuses files no start: there was no scan", async () => {
  const events = [];
  const service = createFleetScanService({
    store: createFleetScanJobStore({ maxJobs: 1 }),
    jobId: sequentialJobIds(),
    auditLog: { record: event => events.push(event) },
  });
  service.start({ accountId: "uno-user:0xaa", scan: () => new Promise(() => {}) });
  assert.throws(() => service.start({ accountId: "uno-user:0xaa", scan: async () => payload }), { code: "FLEET_SCAN_CAPACITY", status: 503 });
  assert.deepEqual(events.map(event => event.eventType), ["fleet_scan_started"]);
});

test("the job store is bounded and prunes only expired terminal jobs", async () => {
  let clock = Date.parse("2026-09-15T00:00:00.000Z");
  const store = createFleetScanJobStore({ now: () => clock, maxJobs: 3, retentionMs: 60_000 });
  const service = createFleetScanService({ store, now: () => clock, jobId: sequentialJobIds() });
  await service.start({ accountId: "acct-owner", scan: async () => payload }).result;
  await service.start({ accountId: "acct-owner", scan: async () => payload }).result;
  const running = service.start({ accountId: "acct-owner", scan: () => new Promise(() => {}) });
  assert.throws(() => service.start({ accountId: "acct-owner", scan: async () => payload }), { code: "FLEET_SCAN_CAPACITY", status: 503 });

  // Expiry frees the ceiling, but an unfinished job is never pruned: it still
  // owns its outcome.
  clock += 300_000;
  assert.equal(store.purge(), 1);
  assert.equal(service.status({ accountId: "acct-owner", jobId: running.jobId }).status, "running");
  assert.equal(service.start({ accountId: "acct-owner", scan: async () => payload }).status, "running");

  for (const limits of [{ maxJobs: 0 }, { maxJobs: MAX_FLEET_SCAN_JOBS + 1 }, { maxJobs: 1.5 }, { retentionMs: 0 }, { retentionMs: FLEET_SCAN_JOB_RETENTION_MS + 1 }]) {
    assert.throws(() => createFleetScanJobStore(limits), /FLEET_SCAN_JOB_LIMIT_INVALID|FLEET_SCAN_RETENTION_INVALID/);
  }
  assert.throws(() => createFleetScanService({ store: {} }), /FLEET_SCAN_JOB_STORE_INVALID/);
  assert.throws(() => createFleetScanService({ executor: {} }), /FLEET_SCAN_EXECUTOR_INVALID/);
  assert.throws(() => createFleetScanService().start({ accountId: "", scan: async () => payload }), { code: "FLEET_SCAN_ACCOUNT_INVALID", status: 400 });
  assert.throws(() => createFleetScanService().start({ accountId: "acct-owner" }), { code: "FLEET_SCAN_REQUEST_INVALID", status: 400 });
});

// Route-level preservation: the adapter below is the real live-data adapter,
// pointed at a stubbed upstream, so these assertions cover the wiring and not
// just the service in isolation.
const wallet = "0x" + "a".repeat(40);
const session = { subjectId: "uno-user", walletAddress: wallet, accessToken: "test-access" };
const sessionKey = `uno-user:${wallet}`;
const licenseRows = ["license-1", "license-2", "license-3"].map((licenseId, index) => ({
  licenseId, alias: null, nodeId: `node-${index}`, groups: [], leased: false, bound: true, flagged: false,
  uptime7d: 0.9, ups24hMicros: index, ups7dMicros: index * 2, ups30dMicros: index * 3, upsAllMicros: index * 4, totalCount: 3,
}));
const membership = licenseRows.map(row => ({ id: row.licenseId, alias: null, isBound: true, isLeased: false, attested: null }));

function adapter({ rows = () => licenseRows } = {}) {
  const reads = [];
  const service = createFleetScanService({ jobId: sequentialJobIds() });
  const live = createLiveData({
    sessions: { requireSession: async () => session },
    fleetScans: service,
    request: async (path, options) => {
      reads.push(path);
      if (path.endsWith("licenses_get_all_ids")) return membership;
      if (path.endsWith("statistics_license_performance")) return rows().slice(options.body.pageOffset, options.body.pageOffset + options.body.pageLimit);
      throw new Error(`unexpected upstream read ${path}`);
    },
  });
  return { live, reads, service };
}

test("the fleet-performance route answers exactly as it did before the job service", async () => {
  const { live, reads } = adapter();
  const body = await live.load(FLEET_PERFORMANCE_ROUTE, {}, new URLSearchParams());
  assert.doesNotThrow(() => assertAppEnvelope(FLEET_PERFORMANCE_ROUTE, body));
  assert.equal(body.state, "ok");
  assert.equal(body.data.source, "upstream");
  assert.equal(body.data.coverage, "complete");
  assert.equal(body.data.totalLicenses, 3);
  assert.equal(body.data.rows.length, 3);
  assert.equal(body.data.rows[0].licenseId, "license-1");
  assert.match(body.data.fetchedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(Object.keys(body.data).sort(), ["coverage", "fetchedAt", "metadataCoverage", "rows", "source", "startedAt", "totalLicenses"]);
  assert.deepEqual(body.sources, [{ id: "licenses.ids", state: "ok" }, { id: "statistics.license-performance", state: "ok" }]);

  const readAgain = await live.load(FLEET_PERFORMANCE_ROUTE, {}, new URLSearchParams());
  assert.deepEqual(readAgain.data, body.data);
  assert.equal(reads.filter(path => path.endsWith("statistics_license_performance")).length, 1);

  // An unknown query parameter is still refused before any upstream read.
  await assert.rejects(live.load(FLEET_PERFORMANCE_ROUTE, {}, new URLSearchParams("wallet=foreign")), { code: "READ_QUERY_NOT_ALLOWED", status: 400 });
});

test("the route records the scan as an account-scoped job and keeps its error codes", async () => {
  const service = createFleetScanService({ jobId: sequentialJobIds() });
  const reads = [];
  const live = createLiveData({
    sessions: { requireSession: async () => session },
    fleetScans: service,
    request: async (path, options) => {
      reads.push(path);
      if (path.endsWith("licenses_get_all_ids")) return membership;
      if (path.endsWith("statistics_license_performance")) return licenseRows.slice(options.body.pageOffset, options.body.pageOffset + options.body.pageLimit);
      throw new Error(`unexpected upstream read ${path}`);
    },
  });
  await live.load(FLEET_PERFORMANCE_ROUTE, {}, new URLSearchParams());
  assert.equal(service.store.jobs.size, 1);
  const [jobId] = service.store.jobs.keys();
  const record = service.status({ accountId: sessionKey, jobId });
  assert.equal(record.status, "succeeded");
  assert.equal(record.executor, "synchronousFleetScanExecutor");
  assert.equal(record.outcome.totalLicenses, 3);
  // The job is scoped to the authenticated subject and wallet, not to a caller
  // supplied identifier.
  assert.throws(() => service.status({ accountId: "uno-user:0x" + "b".repeat(40), jobId }), { code: "FLEET_SCAN_JOB_NOT_FOUND", status: 404 });

  // A substituted page is still a FLEET_COVERAGE_UNAVAILABLE 502, and the job
  // records that failure instead of a service-specific wrapper.
  const failing = adapter({ rows: () => licenseRows.map(row => ({ ...row, licenseId: "foreign" })) });
  await assert.rejects(failing.live.load(FLEET_PERFORMANCE_ROUTE, {}, new URLSearchParams()), { code: "FLEET_COVERAGE_UNAVAILABLE", status: 502 });
  const [failedJobId] = failing.service.store.jobs.keys();
  const failed = failing.service.status({ accountId: sessionKey, jobId: failedJobId });
  assert.equal(failed.status, "failed");
  assert.deepEqual(failed.outcome, { state: "error", code: "FLEET_COVERAGE_UNAVAILABLE", status: 502 });
});
