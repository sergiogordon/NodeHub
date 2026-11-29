import { ProviderError } from "./provider-http.mjs";

/**
 * Read-only per-license recent uptime and earnings for the signed Grok
 * automation caller.
 *
 * Auth, replay protection and tenant scope are the stale-report route's: the
 * BFF verifies `x-grok-timestamp`/`x-grok-signature` and claims the signature
 * before this module runs, and this module refuses every tenant except
 * `grokBroadcastGlobalConfig`'s `allowedTenantId`. Reads only, through the
 * tenant session: `licenses.list` with the licenseId (ownership, bound/leased,
 * last check-in; `licenses.ids` only when that row omits a flag) in parallel
 * with `statistics.license-daily` (one license, 30 UTC days). A queueId resolves through a read of the reply queue row; a
 * conversationId resolves through the provider's conversation summary.
 * Nothing is written.
 */
export const GROK_LICENSE_METRICS_ROUTE = "/api/automation/grok-licenses/metrics";
export const GROK_LICENSE_METRICS_QUERY_KEYS = Object.freeze(["tenantId", "licenseId", "conversationId", "queueId", "days", "fresh"]);
export const GROK_LICENSE_METRICS_WINDOW_DAYS = 30;
export const GROK_LICENSE_METRICS_DEFAULT_DAYS = 7;
export const GROK_LICENSE_METRICS_CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 200;

const DAY = 86_400_000;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const SOURCE = "statistics_license_daily";
const CHECKIN_SOURCE = "inventory.validationLastSuccessAt";
const NOTE = "Uptime % is the mean of the daily uptime values the provider reported for the window. A missing date or null uptime is unknown and excluded, never counted as zero; days_observed says how many days the figure rests on. The current UTC day is partial.";

function utcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

// Inventory read failures are one contract: auth (401) and rate limit (429)
// pass through, everything else is a 502 that names the inventory read.
function inventoryError(error) {
  const status = error?.status;
  if ((status === 401 || status === 429 || status === 404) && typeof error?.code === "string") return error;
  return new ProviderError("GROK_LICENSE_METRICS_INVENTORY_UNAVAILABLE", 502);
}

function nullableString(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

// Micros are signed: the provider schema accepts a safe integer or a signed
// integer string, and a negative adjustment must not be flattened to zero.
function microsString(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? String(value) : "0";
  return typeof value === "string" && /^-?\d{1,128}$/.test(value) ? BigInt(value).toString() : "0";
}

const round1 = value => Math.round(value * 1000) / 10;

function windowStats(daily, count) {
  const days = daily.slice(-count);
  const known = days.filter(day => day.uptime !== null);
  const sum = known.reduce((total, day) => total + day.uptime, 0);
  let micros = 0n;
  for (const day of days) micros += BigInt(day.earnings_micros);
  return {
    days: days.length,
    uptime_pct: known.length ? round1(sum / known.length) : null,
    days_observed: known.length,
    days_with_positive_uptime: known.filter(day => day.uptime > 0).length,
    days_unknown: days.length - known.length,
    earnings_micros: micros.toString(),
  };
}

/** Builds the per-day series (oldest first) for the 30 UTC days ending today. */
export function buildMetricsDaily(rows, { endDate }) {
  const byDate = new Map(rows.map(row => [row.date, row]));
  const end = Date.parse(`${endDate}T00:00:00.000Z`);
  const daily = [];
  for (let index = GROK_LICENSE_METRICS_WINDOW_DAYS - 1; index >= 0; index -= 1) {
    const date = utcDate(end - index * DAY);
    const row = byDate.get(date);
    const uptime = typeof row?.uptime === "number" && Number.isFinite(row.uptime) ? row.uptime : null;
    daily.push({
      date,
      uptime,
      uptime_pct: uptime === null ? null : round1(uptime),
      state: uptime === null ? "unknown" : uptime > 0 ? "positive" : "zero",
      earnings_micros: microsString(row?.amountMicros),
      observed: row !== undefined,
    });
  }
  return daily;
}

export function parseLicenseMetricsQuery(params) {
  const selectors = ["licenseId", "conversationId", "queueId"].filter(key => params.has(key));
  if (selectors.length !== 1) throw new ProviderError("GROK_LICENSE_METRICS_SELECTOR_INVALID", 400);
  const selector = selectors[0];
  const value = params.get(selector);
  if (!ID.test(value)) throw new ProviderError("GROK_LICENSE_METRICS_SELECTOR_INVALID", 400);
  let days = GROK_LICENSE_METRICS_DEFAULT_DAYS;
  if (params.has("days")) {
    const raw = params.get("days");
    days = /^\d{1,2}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(days) || days < 1 || days > GROK_LICENSE_METRICS_WINDOW_DAYS) throw new ProviderError("GROK_LICENSE_METRICS_DAYS_INVALID", 400);
  }
  let fresh = false;
  if (params.has("fresh")) {
    const raw = params.get("fresh");
    if (raw !== "0" && raw !== "1") throw new ProviderError("GROK_LICENSE_METRICS_FLAG_INVALID", 400);
    fresh = raw === "1";
  }
  return Object.freeze({ selector, value, days, fresh });
}

export function licenseMetricsQueryShapeValid(params) {
  const keys = [...params.keys()];
  return params.getAll("tenantId").length === 1
    && keys.every(key => GROK_LICENSE_METRICS_QUERY_KEYS.includes(key) && params.getAll(key).length === 1);
}

export function createGrokLicenseMetrics({
  liveData,
  requireTenantSession,
  authorizeAccount,
  config,
  getQueueItem = null,
  now = Date.now,
  cacheTtlMs = GROK_LICENSE_METRICS_CACHE_TTL_MS,
} = {}) {
  if (!liveData || typeof liveData.readAuthenticatedSource !== "function" || typeof liveData.readLicenseDailyHistory !== "function") {
    throw new Error("GROK_LICENSE_METRICS_LIVE_DATA_INVALID");
  }
  if (typeof requireTenantSession !== "function" || typeof authorizeAccount !== "function") throw new Error("GROK_LICENSE_METRICS_DEPENDENCY_INVALID");

  // Best-effort per-instance cache of the provider reads only. Keyed by tenant
  // and license; `days` is applied after the cache so any window is one entry.
  const cache = new Map();

  function assertTenant(tenantId) {
    if (!config?.grokSecret) throw new ProviderError("ULO_REPLY_GROK_AUTH_DISABLED", 503);
    if (!config?.allowedTenantId || tenantId !== config.allowedTenantId) throw new ProviderError("GROK_BROADCAST_TENANT_FORBIDDEN", 403);
    if (config.killSwitch) throw new ProviderError("GROK_BROADCAST_DISABLED", 503);
  }

  async function resolveLicense(session, tenantId, { selector, value }) {
    if (selector === "licenseId") return value;
    if (selector === "queueId") {
      if (typeof getQueueItem !== "function") throw new ProviderError("GROK_LICENSE_METRICS_QUEUE_UNAVAILABLE", 503);
      const item = await getQueueItem({ tenantId, queueId: value });
      if (!item) throw new ProviderError("ULO_REPLY_QUEUE_NOT_FOUND", 404);
      if (!nullableString(item.licenseId) || !ID.test(item.licenseId)) throw new ProviderError("GROK_LICENSE_METRICS_LICENSE_UNRESOLVED", 404);
      return item.licenseId;
    }
    // Bound to this subject by the provider read itself, as the reply path does.
    const rows = await liveData.readAuthenticatedSource(session, "messaging.conversations", undefined, { bindingConversationId: value, bindingLookup: true });
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row || row.id !== value) throw new ProviderError("ULO_REPLY_CONVERSATION_NOT_FOUND", 404);
    if (row.unoUserId !== undefined && session?.subjectId !== undefined && row.unoUserId !== session.subjectId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
    if (!nullableString(row.licenseId) || !ID.test(row.licenseId)) throw new ProviderError("GROK_LICENSE_METRICS_LICENSE_UNRESOLVED", 404);
    return row.licenseId;
  }

  async function readLicense(session, tenantId, licenseId, { fresh, nowMs }) {
    const cacheKey = `${tenantId}\u0000${licenseId}`;
    const hit = cache.get(cacheKey);
    const endDate = utcDate(nowMs);
    // A hit must be for the current UTC day, or the window end would be stale.
    if (!fresh && hit && hit.endDate === endDate && nowMs - hit.at < cacheTtlMs) return { ...hit.value, cached: true };

    const startDate = utcDate(nowMs - (GROK_LICENSE_METRICS_WINDOW_DAYS - 1) * DAY);
    // The point read is the ownership proof (readSource rejects a row whose
    // ownerWalletAddress is not the session wallet) and carries the flags. The
    // history read starts in parallel with a placeholder membership, so its
    // result is used only after the point read has verified ownership below.
    const [rowResult, historyResult] = await Promise.allSettled([
      liveData.readAuthenticatedSource(session, "licenses.list", undefined, { licenseId }),
      liveData.readLicenseDailyHistory(session, { licenseId, startDate, endDate, verifiedMembership: [{ id: licenseId }] }),
    ]);
    // Ownership failures win over history failures; nothing is swallowed.
    if (rowResult.status === "rejected") throw inventoryError(rowResult.reason);
    const rows = rowResult.value;
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id !== licenseId) throw new ProviderError("LICENSE_NOT_AVAILABLE", 404);
    const row = rows[0];
    if (historyResult.status === "rejected") throw historyResult.reason;
    const history = historyResult.value;
    // Captured list rows may omit the bound/leased flags: only then fall back
    // to the account-wide id list, matched by exact license id.
    let identity = null;
    if (typeof row.isBound !== "boolean" || typeof row.isLeased !== "boolean") {
      const identities = await liveData.readAuthenticatedSource(session, "licenses.ids").catch(error => { throw inventoryError(error); });
      if (!Array.isArray(identities)) throw new ProviderError("PROVIDER_SCHEMA_INVALID", 502);
      identity = identities.find(candidate => candidate?.id === licenseId) ?? null;
    }
    const flag = key => (typeof row[key] === "boolean" ? row[key] : typeof identity?.[key] === "boolean" ? identity[key] : null);
    const checkinRaw = nullableString(row?.validationLastSuccessAt);
    const checkinMs = checkinRaw === null ? NaN : Date.parse(checkinRaw);
    const daily = buildMetricsDaily(history, { endDate });
    const lastPositive = [...daily].reverse().find(day => day.state === "positive");
    const value = {
      read_at: new Date(nowMs).toISOString(),
      license_id: licenseId,
      status: {
        bound: flag("isBound"),
        leased: flag("isLeased"),
        alias: nullableString(row.alias) ?? nullableString(identity?.alias),
      },
      lease_start: nullableString(row?.leaseFrom),
      lease_end: nullableString(row?.leaseTo),
      last_checkin: { at: Number.isFinite(checkinMs) ? new Date(checkinMs).toISOString() : null, source: CHECKIN_SOURCE, inventory_row_available: true },
      last_positive_uptime_date: lastPositive?.date ?? null,
      daily,
    };
    if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
    cache.set(cacheKey, { at: nowMs, endDate, value });
    return { ...value, cached: false };
  }

  async function metrics({ tenantId, params }) {
    assertTenant(tenantId);
    const query = parseLicenseMetricsQuery(params);
    const nowMs = now();
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    if (session?.tenantId !== undefined && session.tenantId !== tenantId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
    const licenseId = await resolveLicense(session, tenantId, query);
    const item = await readLicense(session, tenantId, licenseId, { fresh: query.fresh, nowMs });
    const window = item.daily.slice(-query.days);
    const earnings = windowStats(item.daily, query.days);
    return {
      ok: true,
      as_of: item.read_at,
      generated_at: new Date(nowMs).toISOString(),
      cached: item.cached,
      cache_ttl_ms: cacheTtlMs,
      resolved_from: query.selector,
      window: { days: query.days, start_date: window[0].date, end_date: window[window.length - 1].date, timezone: "UTC", current_day_partial: true },
      uptime_coverage: { source: SOURCE, max_days: GROK_LICENSE_METRICS_WINDOW_DAYS, note: NOTE },
      items: [{
        license_id: item.license_id,
        status: item.status,
        lease_start: item.lease_start,
        lease_end: item.lease_end,
        last_checkin: item.last_checkin,
        last_positive_uptime_date: item.last_positive_uptime_date,
        uptime: { d7: windowStats(item.daily, 7), d30: windowStats(item.daily, 30) },
        window_summary: earnings,
        daily: window,
      }],
    };
  }

  return Object.freeze({ metrics });
}
