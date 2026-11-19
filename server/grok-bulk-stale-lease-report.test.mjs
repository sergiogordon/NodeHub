import assert from "node:assert/strict";
import { test } from "node:test";
import { createBffRequestHandler } from "./bff.mjs";
import { CCV_BULK_CLAIM_STATUS_PATH, createCcvClaimStatusResolver, signCcvClaimStatusRequest } from "./ccv-claim-status-client.mjs";
import {
  createGrokBulkStaleLeaseReport,
  GROK_BULK_STALE_REPORT_ROUTE as REPORT,
  GROK_BULK_STALE_REPORT_RESULTS_ROUTE as RESULTS,
} from "./grok-bulk-stale-lease-report.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createD1GrokBulkStaleReportStore } from "./storage/d1-grok-bulk-stale-report-store.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { signGrokBotRequest } from "./ulo-reply-hmac.mjs";

const TENANT = `acct_${"r".repeat(32)}`;
const KEY = "synthetic".repeat(4);
const RUN = { tenantId: TENANT, runId: "11111111-1111-4111-8111-111111111111" };
const AS_OF = Date.parse("2026-11-19T16:00:00.000Z");
const CUTOFF = "2026-08-21T16:00:00.000Z";

function fixture(t) {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());
  return { db, store: createD1GrokBulkStaleReportStore(db) };
}

test("bulk resume keeps the cutoff instant and one claim lookup per inventory page, holding the omitted cutoff-day uptime and skipped inventory row", async t => {
  const { store } = fixture(t);
  const padding = Array.from({ length: 95 }, (_, index) => ({ id: `pad-${index}` }));
  const rows = [
    { id: "recent", validationLastSuccessAt: "2026-08-21T17:00:00Z" },
    { id: "exact-checkin", validationLastSuccessAt: CUTOFF },
    { id: "boundary-positive" }, { id: "exact-start" }, { id: "protected" },
    ...padding, { id: "later-page" },
  ];
  const starts = [];
  const pages = [];
  const claimSizes = [];
  let clock = AS_OF;
  let identities = 0;
  let failed = false;
  const claimStatuses = createCcvClaimStatusResolver({
    env: { CCV_NODEHUB_CLAIM_STATUS_SECRET: KEY }, bulk: true, now: () => clock,
    fetchImpl: async (url, options) => {
      const path = new URL(url).pathname;
      assert.equal(path, CCV_BULK_CLAIM_STATUS_PATH);
      const sig = signCcvClaimStatusRequest(KEY, options.headers["x-ccv-claim-status-timestamp"], "POST", path, options.body);
      assert.ok(options.headers["x-ccv-claim-status-signature"] === sig);
      const { license_ids: ids } = JSON.parse(options.body);
      claimSizes.push(ids.length);
      return Response.json({ version: 1, as_of: new Date(clock).toISOString(), results: ids.map(id => ({
        license_id: id, claim_count: id === "protected" ? 1 : 0,
        claim_status: id === "protected" ? "paid_or_qualified" : id.startsWith("pad-") ? "unknown" : "none",
      })) });
    },
  });
  const liveData = {
    async readAuthenticatedSource(_session, source, page, extra) {
      starts.push(clock);
      if (source === "licenses.ids") {
        identities += 1;
        return [...rows, { id: "not-in-inventory" }].map(({ id }) => ({ id, isLeased: true }));
      }
      if (source === "licenses.list") {
        pages.push([page.offset, page.pageSize]);
        return rows.slice(page.offset, page.offset + page.pageSize);
      }
      assert.equal(source, "lease.id-by-license");
      return { leaseCode: "synthetic-private-marker", startAt: extra.licenseId === "exact-start" ? CUTOFF : "2026-01-01T12:00:00Z", endAt: "2027-01-01T00:00:00Z" };
    },
    async readLicenseDailyHistory(_session, { licenseId, startDate, endDate }, options) {
      starts.push(clock);
      assert.equal(options.captureRetryAfter, true);
      assert.deepEqual([startDate, endDate], ["2026-08-21", "2026-11-19"]);
      if (licenseId === "boundary-positive") return [{ date: startDate, uptime: 0.01 }];
      if (licenseId === "exact-start" && !failed) {
        failed = true;
        throw Object.assign(new Error(), { status: 429, retryAfterMs: 1_500 });
      }
      return [];
    },
  };
  const worker = () => createGrokBulkStaleLeaseReport({
    store, liveData, claimStatuses, config: { allowedTenantId: TENANT },
    requireTenantSession: async tenantId => ({ tenantId }), authorizeAccount: () => {},
    now: () => clock, sleep: async ms => { clock += ms; },
  });
  const first = await worker().advance(RUN);
  assert.equal(first.pause_reason, "provider_rate_limited");
  assert.ok(first.retry_after_ms >= 1_500);
  assert.equal((await worker().advance(RUN)).cursor.next_page_index, first.cursor.next_page_index);
  assert.equal(claimSizes.length, 1);
  await assert.rejects(worker().read(RUN, true), { status: 409 });
  clock += 86_400_000;
  let complete;
  for (let step = 0; step < 10; step++) {
    complete = await worker().advance(RUN);
    if (complete.status === "complete") break;
  }
  assert.equal(complete.status, "complete");
  assert.equal(complete.as_of, new Date(AS_OF).toISOString());
  assert.equal(complete.cutoff, CUTOFF);
  assert.equal(identities, 1);
  assert.deepEqual(pages, [[0, 100], [100, 100]]);
  assert.deepEqual(claimSizes, [100, 1]);
  assert.ok(starts.every((start, index) => index === 0 || start - starts[index - 1] >= 100));

  const exportData = await worker().read(RUN, true);
  const byId = new Map(exportData.items.map(item => [item.license_id, item]));
  assert.deepEqual(exportData.summary, { leased: 102, reported: 102, eligible: 2, by_reason: {
    claim_status_unknown: 95, early_match_claim_paid_or_qualified: 1,
    eligible: 2, inventory_row_unavailable: 1, recent_checkin: 2, recent_uptime: 1,
  } });
  assert.equal(byId.get("boundary-positive").uptime.cutoff_day_positive, true);
  assert.equal(byId.get("exact-start").lease_start, CUTOFF);
  assert.equal(byId.get("exact-start").uptime.days_unknown, 91);
  assert.doesNotMatch(JSON.stringify(exportData), /synthetic-private-marker|confirm_token/);
});

test("expired checkpoint holder cannot overwrite results or cursor after another request acquires the tenant lock", async t => {
  const { store } = fixture(t);
  const other = "22222222-2222-4222-8222-222222222222";
  await store.create(TENANT, RUN.runId, AS_OF);
  await store.create(TENANT, other, AS_OF);
  assert.ok(await store.acquire(TENANT, RUN.runId, "old", 1000, 2000));
  assert.equal(await store.acquire(TENANT, other, "concurrent", 1500, 2500), null);
  assert.ok(await store.acquire(TENANT, other, "replacement", 2000, 3000));
  const progress = { finishedAt: null, leasedIds: null, leasedCount: null, offset: 100, inventoryDone: 0, page: null, pageIndex: 0, retryAt: 0 };
  assert.equal(await store.save(TENANT, RUN.runId, "old", 2100, progress, [
    { license_id: "late-item", eligible: true, hold_reason: null },
  ]), false);
  assert.deepEqual(await store.results(TENANT, RUN.runId), []);
  assert.equal((await store.find(TENANT, RUN.runId)).inventory_offset, 0);
});

test("bulk BFF refuses an unsigned trigger and a format query changed after signing", async t => {
  const { db, store } = fixture(t);
  await store.create(TENANT, RUN.runId, AS_OF);
  await store.acquire(TENANT, RUN.runId, "lock", 1000, 2000);
  const done = { finishedAt: AS_OF, leasedIds: null, leasedCount: 1, offset: 1, inventoryDone: 1, page: null, pageIndex: 0, retryAt: 0 };
  await store.save(TENANT, RUN.runId, "lock", 1500, done, [
    { license_id: "synthetic-license", lease_start: CUTOFF, last_checkin: null, claim_status: "none", uptime: null, eligible: true, hold_reason: null },
  ]);
  const handler = createBffRequestHandler({
    env: {
      NODE_ENV: "development", BFF_MODE: "live", DB: db, NODEHUB_STORAGE_KEY: "8b".repeat(32),
      UNETWORK_ALLOWED_ORIGINS: "http://localhost:8787",
      NODEHUB_GROK_BOT_HMAC_SECRET: KEY, NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT,
    },
    upstreamFetch: async () => assert.fail("unexpected upstream call"),
  });
  const rawBody = JSON.stringify({ tenantId: TENANT, run_id: RUN.runId });
  const timestamp = Date.now();
  const path = `${RESULTS}?tenantId=${TENANT}&run_id=${RUN.runId}&format=csv`;
  const send = (method, requestPath, body = "", signedPath = null) => runNodeHandler(handler,
    new Request(`http://localhost:8787${requestPath}`, {
      method, ...(body && { body }),
      headers: {
        host: "localhost:8787", "content-type": "application/json", "x-grok-timestamp": String(timestamp),
        ...(signedPath && { "x-grok-signature": signGrokBotRequest({ secret: KEY, timestamp, method, path: signedPath, rawBody: body }) }),
      },
    }));
  assert.equal((await send("POST", REPORT, rawBody)).status, 401);
  assert.equal((await send("POST", REPORT, rawBody, REPORT)).status, 200);
  assert.equal((await send("GET", path.replace("=csv", "=json"), "", path)).status, 401);
  const csv = await send("GET", path, "", path);
  assert.equal(csv.status, 200);
  assert.equal(csv.headers.get("cache-control"), "no-store");
  assert.match(await csv.text(), /"synthetic-license","2026-08-21T16:00:00.000Z","","none","true",""/);
});
