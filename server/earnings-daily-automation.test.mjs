import assert from "node:assert/strict";
import test from "node:test";
import {
  createEarningsDailyAutomation,
  defaultReportDate,
  earningsDailyGlobalConfig,
  EARNINGS_DAILY_BASIS,
  EARNINGS_DAILY_DAY_SOURCE,
  EARNINGS_DAILY_DEFAULT_TIME_ZONE,
  EARNINGS_DAILY_ROUTE,
  evaluateEarningsDaySanity,
  FLEET_UPS24H_SEMANTICS,
  localDayBoundsUtc,
  sumHourlyIncentivesForLocalDay,
  utcDatesSpanningLocalDay,
} from "./earnings-daily-automation.mjs";
import { signGrokBotRequest, verifyGrokBotRequest } from "./ulo-reply-hmac.mjs";

const TENANT = "acct_" + "a".repeat(32);
const OTHER = "acct_" + "b".repeat(32);
const NOW = Date.parse("2026-10-23T21:33:00.000Z"); // 4:33 PM CT (CDT)
const SECRET = "secret-" + "x".repeat(40);

function harness(overrides = {}) {
  const calls = [];
  const session = { tenantId: TENANT, subjectId: "subject-1", walletAddress: "0xowner", accessToken: "token" };
  const upstream = {
    balance: 302_914_928,
    summary: {
      totalAmountMicros: 3_691_699_479,
      last7DaysAmountMicros: 43_334_213,
      todayAmountMicros: 0,
      pendingAmountMicros: 35_648_957,
      thisWeekAmountMicros: 43_334_213,
    },
    fleet: {
      totalLicenses: 5005,
      avgUptime: 0.97,
      ups24hMicros: 0,
      ups7dMicros: 43_384_213,
      ups30dMicros: 270_552_117,
      availableToLease: 1,
      boundLicenses: 3,
      flaggedLicenses: 0,
      leased24h: 1,
      leasedLicenses: 2,
      leasedNotBonded: 0,
      bestUptime: 1,
      worstUptime: 0.9,
    },
    hourly: new Map(),
    fail: null,
    ...(overrides.upstream ?? {}),
  };
  const liveData = {
    readAuthenticatedSource: async (_session, source, _pagination, extra) => {
      calls.push({ source, extra });
      if (upstream.fail === source) throw Object.assign(new Error("upstream"), { code: "PROVIDER_READ_FAILED", status: 502 });
      if (source === "rewards.balance") return upstream.balance;
      if (source === "rewards.allocations-summary") return [upstream.summary];
      if (source === "statistics.fleet-summary") return [upstream.fleet];
      if (source === "statistics.incentives-by-hour") {
        const endDate = extra?.endDate;
        const startDate = extra?.startDate;
        const key = `${startDate ?? ""}:${endDate ?? ""}`;
        if (upstream.hourly.has(key)) return upstream.hourly.get(key);
        if (endDate && upstream.hourly.has(endDate)) return upstream.hourly.get(endDate);
        return [];
      }
      throw new Error(`unexpected source ${source}`);
    },
  };
  const service = createEarningsDailyAutomation({
    liveData,
    requireTenantSession: async tenantId => {
      if (tenantId !== TENANT) throw Object.assign(new Error("missing"), { code: "PROVIDER_SESSION_UNAVAILABLE", status: 503 });
      return session;
    },
    authorizeAccount: () => {},
    config: earningsDailyGlobalConfig({
      NODEHUB_GROK_BOT_HMAC_SECRET: SECRET,
      NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: TENANT,
    }),
    now: () => NOW,
  });
  return { service, calls, upstream, session };
}

test("default report date is yesterday in the requested timezone", () => {
  assert.equal(defaultReportDate(NOW, EARNINGS_DAILY_DEFAULT_TIME_ZONE), "2026-10-22");
  assert.equal(defaultReportDate(Date.parse("2026-11-02T18:00:00.000Z"), EARNINGS_DAILY_DEFAULT_TIME_ZONE), "2026-11-01");
});

test("Chicago spring-forward day buckets only hours inside the 23-hour local day", () => {
  const date = "2026-03-08";
  const { dates, start, end } = utcDatesSpanningLocalDay(date, EARNINGS_DAILY_DEFAULT_TIME_ZONE);
  assert.deepEqual(dates, ["2026-03-08", "2026-03-09"]);
  assert.equal((end - start) / 3_600_000, 23);
  const rowsByEndDate = new Map([
    ["2026-03-08", [{ hourUtc: 8, sumMicros: 1_000_000, allocationCount: 1 }, { hourUtc: 9, sumMicros: 2_000_000, allocationCount: 2 }]],
    ["2026-03-09", [{ hourUtc: 3, sumMicros: 9_000_000, allocationCount: 9 }]],
  ]);
  const totals = sumHourlyIncentivesForLocalDay(rowsByEndDate, date, EARNINGS_DAILY_DEFAULT_TIME_ZONE);
  assert.equal(totals.dayMicros, 12_000_000n);
  assert.equal(totals.dayAllocationCount, 12);
});

test("Chicago fall-back day spans 25 local hours across two UTC dates", () => {
  const date = "2026-11-01";
  const bounds = localDayBoundsUtc(date, EARNINGS_DAILY_DEFAULT_TIME_ZONE);
  assert.equal((bounds.end - bounds.start) / 3_600_000, 25);
  const rowsByEndDate = new Map([
    ["2026-11-01", [{ hourUtc: 5, sumMicros: 500_000, allocationCount: 1 }]],
    ["2026-11-02", [{ hourUtc: 6, sumMicros: 700_000, allocationCount: 1 }]],
  ]);
  const totals = sumHourlyIncentivesForLocalDay(rowsByEndDate, date, EARNINGS_DAILY_DEFAULT_TIME_ZONE);
  assert.equal(totals.dayMicros, 500_000n);
  assert.equal(totals.dayAllocationCount, 1);
});

test("Oct 22 2026 CT day uses pinned UTC hourly reads and excludes other days", async () => {
  const lifetimeRow = [{ hourUtc: 0, sumMicros: 3_691_564_479, allocationCount: 86_029 }];
  const oct22Batch = [{ hourUtc: 1, sumMicros: 12_500_000, allocationCount: 420 }];
  const h = harness({
    upstream: {
      hourly: new Map([
        ["2026-10-22:2026-10-22", lifetimeRow],
        ["2026-10-23:2026-10-23", oct22Batch],
        ["2026-10-22", lifetimeRow],
        ["2026-10-23", oct22Batch],
      ]),
    },
  });
  const result = await h.service.readDaily({ tenantId: TENANT, date: "2026-10-22", tz: EARNINGS_DAILY_DEFAULT_TIME_ZONE });
  assert.equal(result.state, "ok");
  assert.equal(result.data.dayMicros, "12500000");
  assert.equal(result.data.dayAllocationCount, 420);
  assert.equal(result.data.daySource, EARNINGS_DAILY_DAY_SOURCE);
  const hourlyCalls = h.calls.filter(call => call.source === "statistics.incentives-by-hour");
  assert.ok(hourlyCalls.some(call => call.extra.startDate === "2026-10-22" && call.extra.endDate === "2026-10-22"));
  assert.ok(hourlyCalls.some(call => call.extra.startDate === "2026-10-23" && call.extra.endDate === "2026-10-23"));
});

test("empty local day returns zero dayMicros", async () => {
  const h = harness({ upstream: { hourly: new Map() } });
  const result = await h.service.readDaily({ tenantId: TENANT, date: "2026-10-21", tz: EARNINGS_DAILY_DEFAULT_TIME_ZONE });
  assert.equal(result.state, "ok");
  assert.equal(result.data.dayMicros, "0");
  assert.equal(result.data.dayAllocationCount, 0);
});

test("sanity guard degrades when dayMicros nears lifetime total", async () => {
  const h = harness({
    upstream: {
      summary: {
        totalAmountMicros: 3_691_699_479,
        last7DaysAmountMicros: 4_000_000_000,
        todayAmountMicros: 0,
        pendingAmountMicros: 35_648_957,
        thisWeekAmountMicros: 43_334_213,
      },
      hourly: new Map([
        ["2026-10-22:2026-10-22", [{ hourUtc: 12, sumMicros: 3_690_000_000, allocationCount: 80_000 }]],
        ["2026-10-23:2026-10-23", []],
      ]),
    },
  });
  const result = await h.service.readDaily({ tenantId: TENANT, date: "2026-10-22", tz: EARNINGS_DAILY_DEFAULT_TIME_ZONE });
  assert.equal(result.state, "degraded");
  assert.equal(result.reason, "day_near_lifetime_total");
});

test("evaluateEarningsDaySanity flags day above last 7 days", () => {
  assert.equal(evaluateEarningsDaySanity({ dayMicros: 100n, last7DaysMicros: 50n, totalMicros: 200n }).reason, "day_exceeds_last_7_days");
});

test("trailing24hMicros sums hourly buckets across the wall-clock window", async () => {
  const h = harness({
    upstream: {
      hourly: new Map([
        ["2026-10-22:2026-10-22", [{ hourUtc: 22, sumMicros: 1_000_000, allocationCount: 1 }]],
        ["2026-10-23:2026-10-23", [
          { hourUtc: 1, sumMicros: 12_500_000, allocationCount: 420 },
          { hourUtc: 21, sumMicros: 99_000, allocationCount: 2 },
        ]],
      ]),
    },
  });
  const result = await h.service.readDaily({ tenantId: TENANT, date: "2026-10-22", tz: EARNINGS_DAILY_DEFAULT_TIME_ZONE });
  assert.equal(result.data.fleet.ups24hMicros, "0");
  assert.equal(result.data.fleet.ups24hSemantics, FLEET_UPS24H_SEMANTICS);
  assert.equal(result.data.fleet.trailing24hMicros, "13599000");
  assert.match(result.data.fleet.trailing24hWindowEndUtc, /^2026-10-23T21:33:00.000Z$/);
});

test("readDaily rejects disallowed tenants and propagates upstream failure", async () => {
  const h = harness();
  await assert.rejects(
    () => h.service.readDaily({ tenantId: OTHER, date: "2026-10-22", tz: EARNINGS_DAILY_DEFAULT_TIME_ZONE }),
    { code: "ULO_REPLY_TENANT_FORBIDDEN", status: 403 },
  );
  const failed = harness({ upstream: { fail: "rewards.balance" } });
  await assert.rejects(
    () => failed.service.readDaily({ tenantId: TENANT, date: "2026-10-22", tz: EARNINGS_DAILY_DEFAULT_TIME_ZONE }),
    { code: "EARNINGS_DAILY_UPSTREAM_FAILED", status: 502 },
  );
});

test("signed GET uses the path with query and rejects tampering and expiry", () => {
  const path = `${EARNINGS_DAILY_ROUTE}?tenantId=${encodeURIComponent(TENANT)}&date=2026-10-22&tz=America%2FChicago`;
  const signature = signGrokBotRequest({ secret: SECRET, timestamp: NOW, method: "GET", path, rawBody: "" });
  verifyGrokBotRequest({ secret: SECRET, timestampHeader: String(NOW), signatureHeader: signature, method: "GET", path, rawBody: "", now: () => NOW });
  assert.throws(() => verifyGrokBotRequest({ secret: SECRET, timestampHeader: String(NOW), signatureHeader: signature, method: "GET", path: `${path}&extra=1`, rawBody: "", now: () => NOW }), { code: "ULO_REPLY_GROK_AUTH_INVALID" });
  assert.throws(() => verifyGrokBotRequest({ secret: SECRET, timestampHeader: String(NOW), signatureHeader: signature, method: "GET", path, rawBody: "", now: () => NOW + 300_001 }), { code: "ULO_REPLY_GROK_AUTH_EXPIRED" });
});
