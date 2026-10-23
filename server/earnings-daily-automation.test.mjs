import assert from "node:assert/strict";
import test from "node:test";
import {
  createEarningsDailyAutomation,
  defaultReportDate,
  earningsDailyGlobalConfig,
  EARNINGS_DAILY_BASIS,
  EARNINGS_DAILY_DEFAULT_TIME_ZONE,
  EARNINGS_DAILY_ROUTE,
  localDayBoundsUtc,
  sumHourlyIncentivesForLocalDay,
  utcDatesSpanningLocalDay,
} from "./earnings-daily-automation.mjs";
import { signGrokBotRequest, verifyGrokBotRequest } from "./ulo-reply-hmac.mjs";

const TENANT = "acct_" + "a".repeat(32);
const OTHER = "acct_" + "b".repeat(32);
const NOW = Date.parse("2026-03-09T15:00:00.000Z");
const SECRET = "secret-" + "x".repeat(40);

function harness(overrides = {}) {
  const calls = [];
  const session = { tenantId: TENANT, subjectId: "subject-1", walletAddress: "0xowner", accessToken: "token" };
  const upstream = {
    balance: 12_500_000,
    summary: {
      totalAmountMicros: 90_000_000,
      last7DaysAmountMicros: 21_000_000,
      todayAmountMicros: 3_000_000,
      pendingAmountMicros: 1_000_000,
      thisWeekAmountMicros: 5_000_000,
    },
    fleet: {
      totalLicenses: 4,
      avgUptime: 0.97,
      ups24hMicros: 2_000_000,
      ups7dMicros: 8_000_000,
      ups30dMicros: 30_000_000,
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
        return upstream.hourly.get(endDate) ?? [];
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
  assert.equal(defaultReportDate(NOW, EARNINGS_DAILY_DEFAULT_TIME_ZONE), "2026-03-08");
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

test("readDaily returns the automation envelope fields without inventing zeros", async () => {
  const h = harness({
    upstream: {
      hourly: new Map([
        ["2026-03-08", [{ hourUtc: 10, sumMicros: 4_000_000, allocationCount: 2 }]],
        ["2026-03-09", []],
      ]),
    },
  });
  const data = await h.service.readDaily({ tenantId: TENANT, date: "2026-03-08", tz: EARNINGS_DAILY_DEFAULT_TIME_ZONE });
  assert.equal(data.date, "2026-03-08");
  assert.equal(data.tz, EARNINGS_DAILY_DEFAULT_TIME_ZONE);
  assert.equal(data.dayMicros, "4000000");
  assert.equal(data.dayAllocationCount, 2);
  assert.equal(data.balanceMicros, "12500000");
  assert.equal(data.pendingMicros, "1000000");
  assert.equal(data.totalMicros, "90000000");
  assert.equal(data.last7DaysMicros, "21000000");
  assert.equal(data.fleet.licenseCount, 4);
  assert.equal(data.fleet.avgUptime, 0.97);
  assert.equal(data.unit, "UP_micros");
  assert.equal(data.basis, EARNINGS_DAILY_BASIS);
  assert.match(data.readAt, /^2026-03-09T15:00:00.000Z$/);
  assert.ok(h.calls.some(call => call.source === "statistics.incentives-by-hour" && call.extra.endDate === "2026-03-08"));
});

test("readDaily rejects disallowed tenants and propagates upstream failure", async () => {
  const h = harness();
  await assert.rejects(
    () => h.service.readDaily({ tenantId: OTHER, date: "2026-03-08", tz: EARNINGS_DAILY_DEFAULT_TIME_ZONE }),
    { code: "ULO_REPLY_TENANT_FORBIDDEN", status: 403 },
  );
  const failed = harness({ upstream: { fail: "rewards.balance" } });
  await assert.rejects(
    () => failed.service.readDaily({ tenantId: TENANT, date: "2026-03-08", tz: EARNINGS_DAILY_DEFAULT_TIME_ZONE }),
    { code: "EARNINGS_DAILY_UPSTREAM_FAILED", status: 502 },
  );
});

test("signed GET uses the path with query and rejects tampering and expiry", () => {
  const path = `${EARNINGS_DAILY_ROUTE}?tenantId=${encodeURIComponent(TENANT)}&date=2026-03-08&tz=America%2FChicago`;
  const signature = signGrokBotRequest({ secret: SECRET, timestamp: NOW, method: "GET", path, rawBody: "" });
  verifyGrokBotRequest({ secret: SECRET, timestampHeader: String(NOW), signatureHeader: signature, method: "GET", path, rawBody: "", now: () => NOW });
  assert.throws(() => verifyGrokBotRequest({ secret: SECRET, timestampHeader: String(NOW), signatureHeader: signature, method: "GET", path: `${path}&extra=1`, rawBody: "", now: () => NOW }), { code: "ULO_REPLY_GROK_AUTH_INVALID" });
  assert.throws(() => verifyGrokBotRequest({ secret: SECRET, timestampHeader: String(NOW), signatureHeader: signature, method: "GET", path, rawBody: "", now: () => NOW + 300_001 }), { code: "ULO_REPLY_GROK_AUTH_EXPIRED" });
});
