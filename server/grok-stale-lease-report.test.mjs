import assert from "node:assert/strict";
import test from "node:test";
import { createBffRequestHandler } from "./bff.mjs";
import { grokBroadcastGlobalConfig } from "./grok-broadcast-automation.mjs";
import { classifyStale, createGrokStaleLeaseReport, GROK_STALE_REPORT_ROUTE } from "./grok-stale-lease-report.mjs";
import { ProviderError } from "./provider-http.mjs";
import { NODEHUB_LOCAL_ROUTES } from "./route-registry.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { signGrokBotRequest } from "./ulo-reply-hmac.mjs";

// Synthetic fixtures only.
const TENANT = `acct_${"s".repeat(32)}`;
const SECRET = `synthetic-${"k".repeat(40)}`;
const NOW = Date.parse("2026-11-17T12:00:00.000Z");
const WINDOW_START = "2026-08-20";
const CONFIG = grokBroadcastGlobalConfig({ NODEHUB_GROK_BOT_HMAC_SECRET: SECRET, NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT });

function leaseCode(id) {
  return `SYNTHLEASE${id.toUpperCase()}ZQ`;
}

function fixture({ licenses, history = {}, onHistory = () => {} }) {
  const calls = [];
  const liveData = {
    async readAuthenticatedSource(_session, source, _pagination, extra) {
      calls.push(source);
      if (source === "licenses.ids") return licenses.map(({ id, isLeased }) => ({ id, alias: null, isBound: true, isLeased }));
      if (source === "licenses.list") {
        const row = licenses.find(candidate => candidate.id === extra.licenseId);
        return [{
          id: row.id,
          ownerWalletAddress: "0x0000000000000000000000000000000000000001",
          leaseId: row.isLeased ? leaseCode(row.id) : null,
          leaseUserId: row.isLeased ? `user-${row.id}` : null,
          leaseFrom: row.isLeased ? "2026-01-01T00:00:00.000Z" : null,
          leaseTo: null,
          validationLastSuccessAt: row.checkin ?? null,
        }];
      }
      throw new Error(`unexpected source ${source}`);
    },
    async readLicenseDailyHistory(_session, { licenseId, startDate, endDate, verifiedMembership }) {
      calls.push("statistics.license-daily");
      assert.ok(verifiedMembership.some(row => row.id === licenseId));
      assert.equal(startDate, WINDOW_START);
      assert.equal(endDate, "2026-11-17");
      onHistory(licenseId);
      return history[licenseId] ?? [];
    },
  };
  const report = createGrokStaleLeaseReport({
    liveData,
    requireTenantSession: async tenantId => ({ tenantId }),
    authorizeAccount: () => {},
    config: CONFIG,
    now: () => NOW,
    sleep: async () => {},
  });
  return { report, calls };
}

const run = (report, query = "") => report.report({ tenantId: TENANT, params: new URLSearchParams(`tenantId=${TENANT}${query}`) });

test("unsigned or replayed stale-report requests are rejected before any tenant read", async t => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());
  const upstream = [];
  const handler = createBffRequestHandler({
    env: {
      NODE_ENV: "development",
      BFF_MODE: "live",
      DB: db,
      NODEHUB_STORAGE_KEY: "8b".repeat(32),
      UNETWORK_ALLOWED_ORIGINS: "http://localhost:8787",
      NODEHUB_GROK_BOT_HMAC_SECRET: SECRET,
      NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT,
    },
    upstreamFetch: async url => { upstream.push(String(url)); return Response.json({}); },
  });
  const path = `${GROK_STALE_REPORT_ROUTE}?tenantId=${TENANT}`;
  const unsigned = await runNodeHandler(handler, new Request(`http://localhost:8787${path}`, { headers: { host: "localhost:8787" } }));
  assert.equal(unsigned.status, 401);
  assert.match((await unsigned.json()).error.code, /^ULO_REPLY_GROK_AUTH_/);

  const timestamp = Date.now();
  const headers = {
    host: "localhost:8787",
    "x-grok-timestamp": String(timestamp),
    "x-grok-signature": signGrokBotRequest({ secret: SECRET, timestamp, method: "GET", path, rawBody: "" }),
  };
  const first = await runNodeHandler(handler, new Request(`http://localhost:8787${path}`, { headers }));
  assert.doesNotMatch((await first.json()).error?.code ?? "", /^ULO_REPLY_GROK_/);
  const replay = await runNodeHandler(handler, new Request(`http://localhost:8787${path}`, { headers }));
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).error.code, "ULO_REPLY_GROK_REPLAY");

  const unknownParam = await runNodeHandler(handler, new Request(`http://localhost:8787${path}&wallet=1`, { headers }));
  assert.equal(unknownParam.status, 400);
  assert.equal(upstream.length, 0);
});

test("out-of-range limit, bad since, and a tampered cursor are rejected with 400", async () => {
  const licenses = ["a1", "a2", "a3"].map(id => ({ id, isLeased: true }));
  const { report } = fixture({ licenses });
  for (const limit of ["0", "51", "abc", "-1", "2.5"]) {
    await assert.rejects(run(report, `&limit=${limit}`), { code: "GROK_STALE_REPORT_LIMIT_INVALID", status: 400 });
  }
  for (const since of ["2026-08-19", "2026-11-18", "2026-02-30", "yesterday"]) {
    await assert.rejects(run(report, `&since=${since}`), { code: "GROK_STALE_REPORT_SINCE_INVALID", status: 400 });
  }
  const page = await run(report, "&limit=1");
  assert.ok(page.next_cursor);
  const [payload, mac] = page.next_cursor.split(".");
  const forged = Buffer.from(JSON.stringify({ v: 1, f: "a3", s: WINDOW_START, o: 0 })).toString("base64url");
  const flipped = `${payload}.${mac[0] === "A" ? "B" : "A"}${mac.slice(1)}`;
  for (const cursor of [flipped, `${forged}.${mac}`, "not-a-cursor"]) {
    await assert.rejects(run(report, `&cursor=${cursor}`), { code: "GROK_STALE_REPORT_CURSOR_INVALID", status: 400 });
  }
  // A valid cursor cannot be replayed with a different window or filter.
  await assert.rejects(run(report, `&cursor=${page.next_cursor}&stale_only=1`), { code: "GROK_STALE_REPORT_CURSOR_INVALID" });
  const resumed = await run(report, `&cursor=${page.next_cursor}&limit=1`);
  assert.deepEqual(resumed.items.map(item => item.license_id), ["a2"]);
});

test("the serialized report never contains a full lease code", async () => {
  const licenses = [{ id: "lic01", isLeased: true }, { id: "lic02", isLeased: true }];
  const { report } = fixture({ licenses });
  const first = await run(report, "&include_daily=1");
  const serialized = JSON.stringify(first);
  for (const { id } of licenses) assert.equal(serialized.includes(leaseCode(id)), false);
  assert.equal(serialized.includes(SECRET), false);
  const item = first.items[0];
  assert.equal(item.lease_code_masked, `****${leaseCode("lic01").slice(-4)}`);
  assert.match(item.lease_ref, /^lr_[0-9a-f]{16}$/);
  assert.equal(Object.hasOwn(item, "lease_id"), false);
  assert.deepEqual(item.lessee, { user_id: "user-lic01", wallet: null });
  assert.equal(item.wallet_source, "unavailable");
  assert.equal((await run(report)).items[0].lease_ref, item.lease_ref, "lease_ref must be stable across requests");
});

test("null and missing uptime days are reported as unknown, never as zero, and do not block staleness", async () => {
  const licenses = [
    { id: "zero", isLeased: true },
    { id: "nulls", isLeased: true },
    { id: "alive", isLeased: true },
    { id: "fresh", isLeased: true, checkin: "2026-11-01T00:00:00.000Z" },
  ];
  const day = (date, uptime) => ({ date, uptime, amountMicros: "0", allocationCount: 0, buckets: [] });
  const history = {
    zero: [day("2026-09-01", 0), day("2026-09-02", 0), day("2026-09-03", null)],
    nulls: [day("2026-09-01", null), day("2026-09-02", null)],
    alive: [day("2026-09-01", 0), day("2026-10-01", 0.4)],
    fresh: [day("2026-09-01", 0)],
  };
  const { report } = fixture({ licenses, history });
  const byId = Object.fromEntries((await run(report)).items.map(item => [item.license_id, item]));

  assert.deepEqual(
    { ...byId.zero.uptime_history },
    { window_start: WINDOW_START, window_end: "2026-11-17", days_requested: 90, days_observed: 3, days_with_positive_uptime: 0, days_zero: 2, days_unknown: 88, source: "statistics_license_daily" },
  );
  assert.equal(byId.zero.stale_candidate, true);
  assert.equal(byId.zero.stale_confidence, "partial");
  assert.equal(byId.zero.last_checkin.at, null);

  // Only null observations: unknown days are still counted as unknown, but
  // under the stale rule they count as no uptime, so this is a candidate.
  assert.equal(byId.nulls.uptime_history.days_zero, 0);
  assert.equal(byId.nulls.uptime_history.days_unknown, 90);
  assert.equal(byId.nulls.stale_candidate, true);
  assert.equal(byId.nulls.stale_confidence, "partial");

  assert.equal(byId.alive.stale_candidate, false);
  assert.ok(byId.alive.stale_reasons.includes("positive_uptime_observed"));
  assert.equal(byId.fresh.stale_candidate, false);
  assert.ok(byId.fresh.stale_reasons.includes("checkin_after_cutoff"));
});

test("a provider 429 returns the completed prefix with next_cursor at the first unprocessed license", async () => {
  const licenses = ["l1", "l2", "l3", "l4", "l5"].map(id => ({ id, isLeased: true }));
  let throttle = true;
  const { report } = fixture({
    licenses,
    onHistory: licenseId => {
      if (throttle && licenseId === "l3") {
        const error = new ProviderError("PROVIDER_HTTP_429", 429);
        error.retryAfterMs = 7_000;
        throw error;
      }
    },
  });
  const partial = await run(report);
  assert.equal(partial.ok, true);
  assert.equal(partial.rate_limited, true);
  assert.equal(partial.retry_after_ms, 7_000);
  assert.deepEqual(partial.items.map(item => item.license_id), ["l1", "l2"]);
  assert.ok(partial.next_cursor);

  throttle = false;
  const resumed = await run(report, `&cursor=${partial.next_cursor}`);
  assert.equal(resumed.rate_limited, false);
  assert.deepEqual(resumed.items.map(item => item.license_id), ["l3", "l4", "l5"]);
  assert.equal(resumed.next_cursor, null);
});

test("non-leased licenses are excluded and never read", async () => {
  const licenses = [{ id: "leased1", isLeased: true }, { id: "idle1", isLeased: false }, { id: "leased2", isLeased: true }];
  const { report, calls } = fixture({ licenses });
  const result = await run(report);
  assert.deepEqual(result.items.map(item => item.license_id), ["leased1", "leased2"]);
  // One identity read plus exactly two reads per leased license.
  assert.equal(calls.length, 1 + 2 * 2);
});

test("lease_ref is filled from the lease read when the inventory row carries no lease code (null in production)", async () => {
  const liveData = {
    async readAuthenticatedSource(_session, source, _pagination, extra) {
      if (source === "licenses.ids") return [{ id: "prod1", alias: null, isBound: true, isLeased: true }];
      if (source === "licenses.list") return [{ id: extra.licenseId, ownerWalletAddress: "0x01", leaseUserId: "user-prod1" }];
      if (source === "lease.id-by-license") return { leaseCode: leaseCode("prod1"), startAt: "2026-02-01T00:00:00.000Z", endAt: "2027-02-01T00:00:00.000Z", sharePercentage: 45, minUptimePercentage: 60 };
      throw new Error(`unexpected source ${source}`);
    },
    async readLicenseDailyHistory() { return []; },
  };
  const report = createGrokStaleLeaseReport({ liveData, requireTenantSession: async tenantId => ({ tenantId }), authorizeAccount: () => {}, config: CONFIG, now: () => NOW, sleep: async () => {} });
  const [item] = (await run(report)).items;
  assert.match(item.lease_ref, /^lr_[0-9a-f]{16}$/);
  assert.equal(item.lease_code_masked, `****${leaseCode("prod1").slice(-4)}`);
  assert.equal(item.lease_start, "2026-02-01T00:00:00.000Z");
  assert.equal(JSON.stringify(item).includes(leaseCode("prod1")), false);
});

test("the stale-report route is registered as a read-only grok_hmac GET without human approval", () => {
  assert.deepEqual({ ...NODEHUB_LOCAL_ROUTES[GROK_STALE_REPORT_ROUTE] }, { method: "GET", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false });
});

test("stale rule: lease start >= 90 days ago, no check-in and no positive uptime in the window; unknown start holds (catches report and dry run drifting)", () => {
  const cutoffMs = Date.parse("2026-08-20T00:00:00.000Z");
  const empty = { days_with_positive_uptime: 0, days_zero: 0, days_unknown: 90 };
  const base = { inventoryAvailable: true, lastCheckinMs: null, checkinUnparseable: false, history: empty, cutoffMs };
  const at = iso => Date.parse(iso);
  // Never checked in, no uptime rows at all: stale.
  assert.equal(classifyStale({ ...base, leaseStartMs: at("2026-08-19T00:00:00.000Z") }).stale_candidate, true);
  // Started inside the last 90 days.
  const recent = classifyStale({ ...base, leaseStartMs: at("2026-08-19T00:00:01.000Z") });
  assert.equal(recent.stale_candidate, false);
  assert.ok(recent.stale_reasons.includes("lease_start_after_cutoff"));
  // Unknown start.
  const unknown = classifyStale({ ...base, leaseStartMs: NaN });
  assert.equal(unknown.stale_candidate, false);
  assert.ok(unknown.stale_reasons.includes("lease_start_unknown"));
  // A failed history read is the only uptime case that is insufficient.
  assert.equal(classifyStale({ ...base, history: null, leaseStartMs: at("2026-01-01T00:00:00.000Z") }).stale_confidence, "insufficient");
});
