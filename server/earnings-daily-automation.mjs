import { ProviderError } from "./provider-http.mjs";
import { parseGrokBotSecret } from "./ulo-reply-hmac.mjs";

const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;

export function earningsDailyGlobalConfig(env = {}) {
  const allowedHmacTenantIds = typeof env.NODEHUB_ULO_REPLY_HMAC_TENANT_IDS === "string"
    ? [...new Set(env.NODEHUB_ULO_REPLY_HMAC_TENANT_IDS.split(",").map(value => value.trim()).filter(value => ACCOUNT_ID.test(value)))].slice(0, 32)
    : [];
  return Object.freeze({
    grokSecret: parseGrokBotSecret(env.NODEHUB_GROK_BOT_HMAC_SECRET),
    allowedHmacTenantIds: Object.freeze(allowedHmacTenantIds),
  });
}

export const EARNINGS_DAILY_ROUTE = "/api/automation/earnings/daily";
export const EARNINGS_DAILY_DEFAULT_TIME_ZONE = "America/Chicago";

/**
 * Owner-session reward and statistics RPCs credit the authenticated UNO subject.
 * Per-allocation `license_owner` rows are documented as the UNO incentive share
 * (`server/early-match-verify.mjs`, `server/license-owner-rewards.mjs`).
 */
export const EARNINGS_DAILY_BASIS = "uno_share";

/** Hourly buckets from `statistics_incentives_by_hour` (see `daySource`). */
export const EARNINGS_DAILY_DAY_SOURCE = "statistics.incentives-by-hour";

/**
 * Provider `statistics_fleet_summary.ups24hMicros` matches dashboard
 * `todayAmountMicros`: incentives credited on the provider's **current UTC
 * calendar day**, not America/Chicago local midnight and not a trailing 24h
 * wall-clock window. NodeHub labels that boundary in the product UI.
 */
export const FLEET_UPS24H_SEMANTICS = "provider_utc_calendar_day";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MICROS = /^-?\d{1,128}$/;
const TRAILING_24H_MS = 86_400_000;

function microsString(value) {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  if (typeof value === "bigint") return String(value);
  if (typeof value === "string" && MICROS.test(value)) return String(value);
  throw new ProviderError("EARNINGS_DAILY_UPSTREAM_INVALID", 502);
}

function assertTimeZone(value) {
  if (typeof value !== "string" || !value) throw new ProviderError("EARNINGS_DAILY_TIMEZONE_INVALID", 400);
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(0);
  } catch {
    throw new ProviderError("EARNINGS_DAILY_TIMEZONE_INVALID", 400);
  }
  return value;
}

function assertDate(value) {
  if (typeof value !== "string" || !DATE.test(value)) throw new ProviderError("EARNINGS_DAILY_DATE_INVALID", 400);
  const probe = new Date(`${value}T12:00:00.000Z`);
  if (!Number.isFinite(probe.getTime()) || probe.toISOString().slice(0, 10) !== value) {
    throw new ProviderError("EARNINGS_DAILY_DATE_INVALID", 400);
  }
  return value;
}

function localParts(instant, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(instant));
  return Object.fromEntries(parts.filter(part => part.type !== "literal").map(part => [part.type, part.value]));
}

export function localDateLabel(parts) {
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function parseDateLabel(label) {
  const [year, month, day] = label.split("-").map(Number);
  return { year: String(year).padStart(4, "0"), month: String(month).padStart(2, "0"), day: String(day).padStart(2, "0") };
}

export function utcInstantFromLocal({ year, month, day, hour = "00", minute = "00", second = "00" }, timeZone) {
  let guess = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const observed = localParts(guess, timeZone);
    const observedUtc = Date.UTC(
      Number(observed.year),
      Number(observed.month) - 1,
      Number(observed.day),
      Number(observed.hour),
      Number(observed.minute),
      Number(observed.second),
    );
    const targetUtc = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
    const delta = targetUtc - observedUtc;
    if (delta === 0) return guess;
    guess += delta;
  }
  throw new ProviderError("EARNINGS_DAILY_TIMEZONE_INVALID", 400);
}

export function nextCalendarDate(label) {
  const { year, month, day } = parseDateLabel(label);
  const probe = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  probe.setUTCDate(probe.getUTCDate() + 1);
  return probe.toISOString().slice(0, 10);
}

export function localDayBoundsUtc(label, timeZone) {
  const { year, month, day } = parseDateLabel(label);
  const start = utcInstantFromLocal({ year, month, day, hour: "00", minute: "00", second: "00" }, timeZone);
  const end = utcInstantFromLocal(parseDateLabel(nextCalendarDate(label)), timeZone);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new ProviderError("EARNINGS_DAILY_DATE_INVALID", 400);
  }
  return Object.freeze({ start, end });
}

export function defaultReportDate(now, timeZone) {
  const today = localDateLabel(localParts(now, timeZone));
  const { start } = localDayBoundsUtc(today, timeZone);
  return localDateLabel(localParts(start - 1, timeZone));
}

export function utcDatesSpanningInstantRange(startMs, endMs) {
  const dates = new Set();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new ProviderError("EARNINGS_DAILY_DATE_INVALID", 400);
  }
  for (let instant = startMs; instant < endMs; instant += 3_600_000) {
    dates.add(new Date(instant).toISOString().slice(0, 10));
  }
  dates.add(new Date(endMs - 1).toISOString().slice(0, 10));
  return Object.freeze({ start: startMs, end: endMs, dates: [...dates].sort() });
}

export function utcDatesSpanningLocalDay(label, timeZone) {
  const { start, end } = localDayBoundsUtc(label, timeZone);
  return utcDatesSpanningInstantRange(start, end);
}

function hourBucketInstantUtc(endDate, hourUtc) {
  return Date.UTC(
    Number(endDate.slice(0, 4)),
    Number(endDate.slice(5, 7)) - 1,
    Number(endDate.slice(8, 10)),
    hourUtc,
    0,
    0,
    0,
  );
}

export function sumHourlyIncentivesForInstantWindow(rowsByEndDate, startMs, endMs) {
  const { start, end, dates } = utcDatesSpanningInstantRange(startMs, endMs);
  let sumMicros = 0n;
  let allocationCount = 0;
  for (const endDate of dates) {
    for (const row of rowsByEndDate.get(endDate) ?? []) {
      if (!Number.isInteger(row.hourUtc) || row.hourUtc < 0 || row.hourUtc > 23) {
        throw new ProviderError("EARNINGS_DAILY_UPSTREAM_INVALID", 502);
      }
      const instant = hourBucketInstantUtc(endDate, row.hourUtc);
      if (instant < start || instant >= end) continue;
      sumMicros += BigInt(row.sumMicros);
      allocationCount += row.allocationCount;
    }
  }
  return Object.freeze({ sumMicros, allocationCount, windowStart: start, windowEnd: end });
}

export function sumHourlyIncentivesForLocalDay(rowsByEndDate, label, timeZone) {
  const { start, end } = localDayBoundsUtc(label, timeZone);
  const totals = sumHourlyIncentivesForInstantWindow(rowsByEndDate, start, end);
  return Object.freeze({
    dayMicros: totals.sumMicros,
    dayAllocationCount: totals.allocationCount,
    windowStart: totals.windowStart,
    windowEnd: totals.windowEnd,
  });
}

export function evaluateEarningsDaySanity({ dayMicros, last7DaysMicros, totalMicros }) {
  const day = typeof dayMicros === "bigint" ? dayMicros : BigInt(dayMicros);
  const last7 = typeof last7DaysMicros === "bigint" ? last7DaysMicros : BigInt(last7DaysMicros);
  const total = typeof totalMicros === "bigint" ? totalMicros : BigInt(totalMicros);
  if (day > last7) return Object.freeze({ ok: false, reason: "day_exceeds_last_7_days" });
  if (total > 0n && day * 100n >= total * 99n) return Object.freeze({ ok: false, reason: "day_near_lifetime_total" });
  return Object.freeze({ ok: true });
}

export function createEarningsDailyAutomation({
  liveData,
  requireTenantSession,
  authorizeAccount,
  config = earningsDailyGlobalConfig({}),
  now = Date.now,
} = {}) {
  if (!liveData || typeof liveData.readAuthenticatedSource !== "function") {
    throw new Error("EARNINGS_DAILY_LIVE_DATA_INVALID");
  }
  if (typeof requireTenantSession !== "function") throw new Error("EARNINGS_DAILY_SESSION_INVALID");
  if (typeof authorizeAccount !== "function") throw new Error("EARNINGS_DAILY_AUTH_INVALID");

  function assertHmacTenantAllowed(tenantId) {
    if (!config?.grokSecret) throw new ProviderError("ULO_REPLY_GROK_AUTH_DISABLED", 503);
    if (!config.allowedHmacTenantIds?.includes(tenantId)) throw new ProviderError("ULO_REPLY_TENANT_FORBIDDEN", 403);
  }

  async function readSource(session, source, extra) {
    try {
      return await liveData.readAuthenticatedSource(session, source, undefined, extra);
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError("EARNINGS_DAILY_UPSTREAM_FAILED", 502);
    }
  }

  async function readHourlyForUtcDates(session, utcDates) {
    const rowsByEndDate = new Map();
    const hourlyReads = await Promise.all([...utcDates].map(async utcDate => {
      const rows = await readSource(session, "statistics.incentives-by-hour", { startDate: utcDate, endDate: utcDate });
      return [utcDate, rows];
    }));
    for (const [utcDate, rows] of hourlyReads) rowsByEndDate.set(utcDate, rows);
    return rowsByEndDate;
  }

  function utcDatesForReads(...ranges) {
    const dates = new Set();
    for (const range of ranges) {
      for (const date of range.dates) dates.add(date);
    }
    return [...dates].sort();
  }

  async function readDaily({ tenantId, date, tz }) {
    assertHmacTenantAllowed(tenantId);
    const timeZone = assertTimeZone(tz);
    const reportDate = date ? assertDate(date) : defaultReportDate(now(), timeZone);
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");

    const readAtMs = now();
    const dayRange = utcDatesSpanningLocalDay(reportDate, timeZone);
    const trailingRange = utcDatesSpanningInstantRange(readAtMs - TRAILING_24H_MS, readAtMs);
    const utcDates = utcDatesForReads(dayRange, trailingRange);
    const rowsByEndDate = await readHourlyForUtcDates(session, utcDates);

    const [balance, summaryRows, fleetRows] = await Promise.all([
      readSource(session, "rewards.balance"),
      readSource(session, "rewards.allocations-summary"),
      readSource(session, "statistics.fleet-summary"),
    ]);

    const summary = summaryRows?.[0];
    if (!summary) throw new ProviderError("EARNINGS_DAILY_UPSTREAM_INVALID", 502);
    const fleet = fleetRows?.[0];
    if (!fleet) throw new ProviderError("EARNINGS_DAILY_UPSTREAM_INVALID", 502);

    const { dayMicros, dayAllocationCount, windowStart, windowEnd } = sumHourlyIncentivesForLocalDay(rowsByEndDate, reportDate, timeZone);
    const trailing = sumHourlyIncentivesForInstantWindow(rowsByEndDate, trailingRange.start, trailingRange.end);

    const last7DaysMicros = microsString(summary.last7DaysAmountMicros);
    const totalMicros = microsString(summary.totalAmountMicros);
    const sanity = evaluateEarningsDaySanity({ dayMicros, last7DaysMicros, totalMicros });

    const payload = Object.freeze({
      tenantId,
      date: reportDate,
      tz: timeZone,
      dayMicros: String(dayMicros),
      dayAllocationCount,
      dayWindowStartUtc: new Date(windowStart).toISOString(),
      dayWindowEndUtc: new Date(windowEnd).toISOString(),
      daySource: EARNINGS_DAILY_DAY_SOURCE,
      dayHourlyRequestShape: "startDate=endDate per UTC calendar day; hourUtc bucket start in UTC",
      balanceMicros: microsString(balance),
      pendingMicros: microsString(summary.pendingAmountMicros),
      totalMicros,
      last7DaysMicros,
      fleet: Object.freeze({
        ups24hMicros: microsString(fleet.ups24hMicros),
        ups24hSemantics: FLEET_UPS24H_SEMANTICS,
        ups24hNote: "Provider fleet summary field for the current UTC calendar day only; daily batch posts can land on the next UTC date and stay 0 until that UTC day receives allocations.",
        trailing24hMicros: String(trailing.sumMicros),
        trailing24hWindowStartUtc: new Date(trailing.windowStart).toISOString(),
        trailing24hWindowEndUtc: new Date(trailing.windowEnd).toISOString(),
        ups7dMicros: microsString(fleet.ups7dMicros),
        ups30dMicros: microsString(fleet.ups30dMicros),
        licenseCount: fleet.totalLicenses,
        avgUptime: fleet.avgUptime,
      }),
      unit: "UP_micros",
      basis: EARNINGS_DAILY_BASIS,
      readAt: new Date(readAtMs).toISOString(),
    });

    if (!sanity.ok) {
      return Object.freeze({ state: "degraded", reason: sanity.reason, data: payload });
    }
    return Object.freeze({ state: "ok", data: payload });
  }

  return Object.freeze({ readDaily });
}
