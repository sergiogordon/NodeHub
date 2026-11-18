import { createHmac, timingSafeEqual } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";

/**
 * Read-only stale-lease report for the signed Grok automation caller.
 *
 * Auth, replay protection, and tenant scoping are the ones the Grok broadcast
 * audience route uses: the BFF verifies `x-grok-timestamp`/`x-grok-signature`
 * and claims the signature in the shared replay store before this module runs,
 * and this module refuses every tenant except `grokBroadcastGlobalConfig`'s
 * `allowedTenantId`. It performs reads only, through the existing tenant
 * session: `licenses.ids` (leased flag), `licenses.list` (the inventory row,
 * including `validationLastSuccessAt`), and `readLicenseDailyHistory`
 * (`statistics_license_daily`, membership-checked, null uptime preserved).
 */
export const GROK_STALE_REPORT_ROUTE = "/api/automation/grok-licenses/stale-report";
export const GROK_STALE_REPORT_QUERY_KEYS = Object.freeze(["tenantId", "cursor", "limit", "since", "include_daily", "stale_only"]);
export const GROK_STALE_REPORT_WINDOW_DAYS = 90;
export const GROK_STALE_REPORT_DEFAULT_LIMIT = 25;
export const GROK_STALE_REPORT_MAX_LIMIT = 50;
export const GROK_STALE_REPORT_CONCURRENCY = 3;
export const GROK_STALE_REPORT_CALL_DELAY_MS = 100;
// One identity read per page plus up to three reads per license (inventory
// row, daily history, and the lease read when the row carries no lease code).
// A full 50-license page can need 151; the budget stops short of the Worker
// subrequest ceiling and returns a resumable partial page instead.
export const GROK_STALE_REPORT_CALL_BUDGET = 90;
export const GROK_STALE_REPORT_MIN_RETRY_MS = 1_000;
const CALLS_PER_LICENSE = 3;

const DAY = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LICENSE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CURSOR = /^[A-Za-z0-9_-]{1,480}\.[A-Za-z0-9_-]{22}$/;
const CHECKIN_SOURCE = "inventory.validationLastSuccessAt";
const UPTIME_SOURCE = "statistics_license_daily";
const UPTIME_NOTE = "statistics_license_daily is requested per license for at most 90 UTC days. Rows can be sparse: a missing date or a null uptime is counted as unknown, never as zero.";
const LEASE_DATES_NOTE = "lease start/end are not present on this inventory row";
const CURSOR_KEY_LABEL = "nodehub/grok-stale-report/cursor/v1";
const LEASE_REF_KEY_LABEL = "nodehub/grok-stale-report/lease-ref/v1";

function utcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function dayStart(ms) {
  return Math.floor(ms / DAY) * DAY;
}

function parseDate(value) {
  if (typeof value !== "string" || !DATE.test(value)) return NaN;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(ms) && utcDate(ms) === value ? ms : NaN;
}

function flag(params, key) {
  if (!params.has(key)) return false;
  const value = params.get(key);
  if (value !== "0" && value !== "1") throw new ProviderError("GROK_STALE_REPORT_FLAG_INVALID", 400);
  return value === "1";
}

function deriveKey(secret, label) {
  return createHmac("sha256", secret).update(label, "utf8").digest();
}

function cursorMac(key, tenantId, payload) {
  return createHmac("sha256", key).update(`${tenantId}\n${payload}`, "utf8").digest().subarray(0, 16).toString("base64url");
}

export function encodeStaleReportCursor({ key, tenantId, from, since, staleOnly }) {
  const payload = Buffer.from(JSON.stringify({ v: 1, f: from, s: since, o: staleOnly ? 1 : 0 }), "utf8").toString("base64url");
  return `${payload}.${cursorMac(key, tenantId, payload)}`;
}

function decodeStaleReportCursor({ key, tenantId, cursor }) {
  if (typeof cursor !== "string" || !CURSOR.test(cursor)) throw new ProviderError("GROK_STALE_REPORT_CURSOR_INVALID", 400);
  const [payload, mac] = cursor.split(".");
  const expected = Buffer.from(cursorMac(key, tenantId, payload), "base64url");
  const provided = Buffer.from(mac, "base64url");
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) throw new ProviderError("GROK_STALE_REPORT_CURSOR_INVALID", 400);
  let body;
  try { body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); }
  catch { throw new ProviderError("GROK_STALE_REPORT_CURSOR_INVALID", 400); }
  if (!body || body.v !== 1 || (body.f !== null && (typeof body.f !== "string" || !LICENSE_ID.test(body.f)))
    || !Number.isFinite(parseDate(body.s)) || (body.o !== 0 && body.o !== 1)) throw new ProviderError("GROK_STALE_REPORT_CURSOR_INVALID", 400);
  return { from: body.f, since: body.s, staleOnly: body.o === 1 };
}

/**
 * Validates every value parameter. Shape (allowed keys, no duplicates,
 * required tenantId) is checked by the route before the signature is verified.
 */
export function parseStaleReportQuery(params, { tenantId, cursorKey, nowMs }) {
  let limit = GROK_STALE_REPORT_DEFAULT_LIMIT;
  if (params.has("limit")) {
    const raw = params.get("limit");
    limit = /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(limit) || limit < 1 || limit > GROK_STALE_REPORT_MAX_LIMIT) throw new ProviderError("GROK_STALE_REPORT_LIMIT_INVALID", 400);
  }
  const includeDaily = flag(params, "include_daily");
  let staleOnly = flag(params, "stale_only");
  const today = dayStart(nowMs);
  const earliest = today - (GROK_STALE_REPORT_WINDOW_DAYS - 1) * DAY;
  let since = params.has("since") ? params.get("since") : null;
  if (since !== null) {
    const ms = parseDate(since);
    if (!Number.isFinite(ms) || ms < earliest || ms > today) throw new ProviderError("GROK_STALE_REPORT_SINCE_INVALID", 400);
  }
  let from = null;
  if (params.has("cursor")) {
    const decoded = decodeStaleReportCursor({ key: cursorKey, tenantId, cursor: params.get("cursor") });
    // A cursor continues one walk. Changing its window or filter mid-walk
    // would silently skip or repeat licenses.
    if ((since !== null && since !== decoded.since) || (params.has("stale_only") && staleOnly !== decoded.staleOnly)) {
      throw new ProviderError("GROK_STALE_REPORT_CURSOR_INVALID", 400);
    }
    const ms = parseDate(decoded.since);
    if (ms < earliest || ms > today) throw new ProviderError("GROK_STALE_REPORT_CURSOR_EXPIRED", 400);
    since = decoded.since;
    staleOnly = decoded.staleOnly;
    from = decoded.from;
  }
  since ??= utcDate(earliest);
  return Object.freeze({ limit, includeDaily, staleOnly, since, until: utcDate(today), from });
}

export function maskLeaseCode(code) {
  if (typeof code !== "string" || !code) return null;
  // Showing four characters of a short code would reveal most of a bearer.
  return code.length >= 8 ? `****${code.slice(-4)}` : "****";
}

/** The key `lease_ref` is computed with; shared with the revoke path. */
export function staleReportLeaseRefKey(secret) {
  return deriveKey(secret, LEASE_REF_KEY_LABEL);
}

export function leaseRefFor(key, tenantId, leaseCode) {
  if (typeof leaseCode !== "string" || !leaseCode) return null;
  return `lr_${createHmac("sha256", key).update(`${tenantId}\n${leaseCode}`, "utf8").digest("hex").slice(0, 16)}`;
}

function isRateLimit(error) {
  return error?.status === 429 || error?.code === "PROVIDER_HTTP_429";
}

function isFatal(error) {
  return error?.status === 401;
}

function nullableString(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Counts a missing date or a null uptime as unknown, never as zero. */
export function summarizeUptime(rows, { since, until, includeDaily }) {
  const byDate = new Map(rows.map(row => [row.date, row.uptime]));
  const start = parseDate(since);
  const end = parseDate(until);
  let positive = 0;
  let zero = 0;
  let unknown = 0;
  const daily = [];
  for (let ms = start; ms <= end; ms += DAY) {
    const date = utcDate(ms);
    const uptime = byDate.get(date);
    let state = "unknown";
    if (typeof uptime === "number" && Number.isFinite(uptime)) state = uptime > 0 ? "positive" : "zero";
    if (state === "positive") positive += 1;
    else if (state === "zero") zero += 1;
    else unknown += 1;
    if (includeDaily) daily.push({ date, uptime: state === "unknown" ? null : uptime, state, observed: byDate.has(date) });
  }
  return {
    window_start: since,
    window_end: until,
    days_requested: Math.round((end - start) / DAY) + 1,
    days_observed: rows.length,
    days_with_positive_uptime: positive,
    days_zero: zero,
    days_unknown: unknown,
    source: UPTIME_SOURCE,
    ...(includeDaily ? { daily } : {}),
  };
}

/** Lease start for the stale rule: the live lease read first, then the inventory row. */
export function leaseStartOf(row, lease) {
  return nullableString(lease?.startAt) ?? nullableString(row?.leaseFrom);
}

/**
 * The stale rule (shared by this report and the revoke dry run/execute). A
 * lease is a stale candidate only when ALL hold:
 * 1. Its start is known and at least 90 days ago (`leaseStartMs <= cutoffMs - 1 day`,
 *    i.e. on or before today - 90 days, 00:00 UTC).
 * 2. No check-in at or after the window cutoff (today - 89 days). Never checked
 *    in counts as no check-in.
 * 3. No day in the 90-day window with positive uptime. A missing or null day
 *    counts as no uptime.
 * Evidence is insufficient only when a read failed or returned an unparseable
 * value (no inventory row, history read failed, unparseable check-in).
 * `stale_confidence` is informational: `high` when every window day was
 * observed, `partial` when some were missing, `insufficient` as above.
 */
export function classifyStale({ inventoryAvailable, lastCheckinMs, checkinUnparseable, history, cutoffMs, leaseStartMs, fullWindow = true }) {
  const reasons = [];
  // A `since` later than the earliest allowed day shortens the window, which
  // cannot prove 90 days without activity.
  if (!fullWindow) reasons.push("window_shorter_than_90_days");
  const leaseStartKnown = Number.isFinite(leaseStartMs);
  if (!leaseStartKnown) reasons.push("lease_start_unknown");
  else reasons.push(leaseStartMs <= cutoffMs - DAY ? "lease_start_before_cutoff" : "lease_start_after_cutoff");
  if (!inventoryAvailable) reasons.push("inventory_row_unavailable");
  else if (checkinUnparseable) reasons.push("checkin_unparseable");
  else if (lastCheckinMs === null) reasons.push("checkin_missing");
  else reasons.push(lastCheckinMs < cutoffMs ? "checkin_before_cutoff" : "checkin_after_cutoff");
  if (history === null) reasons.push("uptime_history_unavailable");
  else if (history.days_with_positive_uptime > 0) reasons.push("positive_uptime_observed");
  else reasons.push("no_positive_uptime_in_window");
  if (history !== null && history.days_unknown > 0) reasons.push("uptime_days_unknown");
  const evidenceReadable = inventoryAvailable && !checkinUnparseable && history !== null;
  const checkinStale = evidenceReadable && (lastCheckinMs === null || lastCheckinMs < cutoffMs);
  const staleCandidate = fullWindow && checkinStale && history.days_with_positive_uptime === 0
    && leaseStartKnown && leaseStartMs <= cutoffMs - DAY;
  const confidence = !evidenceReadable ? "insufficient" : history.days_unknown === 0 ? "high" : "partial";
  return { stale_candidate: staleCandidate, stale_confidence: confidence, stale_reasons: reasons };
}

export function createGrokStaleLeaseReport({
  liveData,
  requireTenantSession,
  authorizeAccount,
  config,
  now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  concurrency = GROK_STALE_REPORT_CONCURRENCY,
  callDelayMs = GROK_STALE_REPORT_CALL_DELAY_MS,
  callBudget = GROK_STALE_REPORT_CALL_BUDGET,
} = {}) {
  if (!liveData || typeof liveData.readAuthenticatedSource !== "function" || typeof liveData.readLicenseDailyHistory !== "function") {
    throw new Error("GROK_STALE_REPORT_LIVE_DATA_INVALID");
  }
  if (typeof requireTenantSession !== "function" || typeof authorizeAccount !== "function") throw new Error("GROK_STALE_REPORT_DEPENDENCY_INVALID");

  function keys() {
    if (!config?.grokSecret) throw new ProviderError("ULO_REPLY_GROK_AUTH_DISABLED", 503);
    return { cursorKey: deriveKey(config.grokSecret, CURSOR_KEY_LABEL), refKey: deriveKey(config.grokSecret, LEASE_REF_KEY_LABEL) };
  }

  function assertTenant(tenantId) {
    // Same tenant scope as the broadcast audience route.
    if (!config?.allowedTenantId || tenantId !== config.allowedTenantId) throw new ProviderError("GROK_BROADCAST_TENANT_FORBIDDEN", 403);
    if (config.killSwitch) throw new ProviderError("GROK_BROADCAST_DISABLED", 503);
  }

  async function report({ tenantId, params }) {
    assertTenant(tenantId);
    const { cursorKey, refKey } = keys();
    const startedAt = now();
    const query = parseStaleReportQuery(params, { tenantId, cursorKey, nowMs: startedAt });
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    if (session?.tenantId !== undefined && session.tenantId !== tenantId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);

    const cutoffMs = parseDate(query.since);
    // Calls are reserved before they start, so concurrent workers can never
    // spend more than the budget between them. The identity read is one.
    let reserved = 1;
    let nextSlot = 0;
    async function paced(read) {
      const at = now();
      const wait = Math.max(0, nextSlot - at);
      nextSlot = Math.max(at, nextSlot) + callDelayMs;
      if (wait > 0) await sleep(wait);
      return read();
    }

    // `nextFrom`: undefined = walk finished; null = restart at the first
    // leased license; a license id = resume at that license.
    const envelope = (items, nextFrom, stop, scanned) => ({
      ok: true,
      generated_at: new Date(startedAt).toISOString(),
      cutoff: new Date(cutoffMs).toISOString(),
      window_days: Math.round((parseDate(query.until) - cutoffMs) / DAY) + 1,
      uptime_coverage: { source: UPTIME_SOURCE, max_days: GROK_STALE_REPORT_WINDOW_DAYS, note: UPTIME_NOTE },
      items,
      next_cursor: nextFrom === undefined ? null : encodeStaleReportCursor({ key: cursorKey, tenantId, from: nextFrom, since: query.since, staleOnly: query.staleOnly }),
      page: { limit: query.limit, count: items.length, scanned },
      rate_limited: stop !== null,
      retry_after_ms: stop?.retryAfterMs ?? 0,
      partial_reason: stop?.reason ?? null,
    });

    let identities;
    try {
      identities = await paced(() => liveData.readAuthenticatedSource(session, "licenses.ids"));
    } catch (error) {
      if (!isRateLimit(error)) throw error;
      const retryAfterMs = Math.max(GROK_STALE_REPORT_MIN_RETRY_MS, Number(error.retryAfterMs) || 0);
      // Nothing was processed: resume exactly where this request started.
      return envelope([], query.from, { reason: "rate_limited", retryAfterMs }, 0);
    }
    if (!Array.isArray(identities)) throw new ProviderError("PROVIDER_SCHEMA_INVALID", 502);
    // Only leased licenses are reported; the identity read is the source that
    // carries the leased flag.
    const leased = identities
      .filter(row => row?.isLeased === true && typeof row.id === "string" && LICENSE_ID.test(row.id))
      .map(row => row.id)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const startIndex = query.from ? leased.findIndex(id => id >= query.from) : 0;
    const remaining = startIndex < 0 ? [] : leased.slice(startIndex);
    const pageIds = remaining.slice(0, query.limit);

    async function readItem(licenseId) {
      let row = null;
      try {
        const rows = await paced(() => liveData.readAuthenticatedSource(session, "licenses.list", undefined, { licenseId }));
        if (Array.isArray(rows) && rows.length === 1 && rows[0]?.id === licenseId) row = rows[0];
      } catch (error) {
        if (isRateLimit(error) || isFatal(error)) throw error;
      }
      let history = null;
      try {
        const rows = await paced(() => liveData.readLicenseDailyHistory(session, { licenseId, startDate: query.since, endDate: query.until, verifiedMembership: identities }));
        history = summarizeUptime(rows, { since: query.since, until: query.until, includeDaily: query.includeDaily });
      } catch (error) {
        if (isRateLimit(error) || isFatal(error)) throw error;
      }
      // `licenses_get_licenses` rows do not carry the lease code in
      // production (the captured row has no `leaseId`), which left
      // `lease_ref` null. The single-license lease read does.
      let lease = null;
      if (row !== null && nullableString(row.leaseId) === null) {
        try {
          const value = await paced(() => liveData.readAuthenticatedSource(session, "lease.id-by-license", undefined, { licenseId }));
          if (value && typeof value === "object" && !Array.isArray(value)) lease = value;
        } catch (error) {
          if (isRateLimit(error) || isFatal(error)) throw error;
        }
      }
      const leaseCode = nullableString(row?.leaseId) ?? nullableString(lease?.leaseCode);
      const checkinRaw = nullableString(row?.validationLastSuccessAt);
      const checkinMs = checkinRaw === null ? null : Date.parse(checkinRaw);
      const checkinUnparseable = checkinRaw !== null && !Number.isFinite(checkinMs);
      const leaseStart = leaseStartOf(row, lease);
      const leaseEnd = nullableString(row?.leaseTo) ?? nullableString(lease?.endAt);
      return {
        license_id: licenseId,
        lease_ref: leaseRefFor(refKey, tenantId, leaseCode),
        lease_code_masked: maskLeaseCode(leaseCode),
        // The inventory row's `leaseId` is the lease code itself, so no
        // separate native lease id exists to report.
        lessee: { user_id: nullableString(row?.leaseUserId), wallet: null },
        wallet_source: "unavailable",
        lease_start: leaseStart,
        lease_end: leaseEnd,
        ...(leaseStart === null || leaseEnd === null ? { lease_dates_note: LEASE_DATES_NOTE } : {}),
        last_checkin: { at: checkinUnparseable || checkinMs === null ? null : new Date(checkinMs).toISOString(), source: CHECKIN_SOURCE },
        uptime_history: history ?? {
          window_start: query.since, window_end: query.until, days_requested: null, days_observed: null,
          days_with_positive_uptime: null, days_zero: null, days_unknown: null, source: UPTIME_SOURCE, unavailable: true,
        },
        ...classifyStale({ inventoryAvailable: row !== null, lastCheckinMs: checkinUnparseable ? null : checkinMs, checkinUnparseable, history, cutoffMs, leaseStartMs: Date.parse(leaseStart ?? ""), fullWindow: Math.round((parseDate(query.until) - cutoffMs) / DAY) + 1 >= GROK_STALE_REPORT_WINDOW_DAYS }),
      };
    }

    const results = new Array(pageIds.length);
    let stop = null;
    let next = 0;
    async function worker() {
      while (stop === null) {
        const index = next;
        if (index >= pageIds.length) return;
        if (reserved + CALLS_PER_LICENSE > callBudget) {
          stop ??= { reason: "budget_exhausted", retryAfterMs: 0 };
          return;
        }
        reserved += CALLS_PER_LICENSE;
        next += 1;
        try {
          results[index] = await readItem(pageIds[index]);
        } catch (error) {
          if (!isRateLimit(error)) throw error;
          stop ??= { reason: "rate_limited", retryAfterMs: Math.max(GROK_STALE_REPORT_MIN_RETRY_MS, Number(error.retryAfterMs) || 0) };
          return;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, pageIds.length)) }, worker));

    // Only the contiguous completed prefix is returned, so the cursor points at
    // the first license that was not fully processed.
    let done = 0;
    while (done < results.length && results[done]) done += 1;
    const processed = results.slice(0, done);
    const items = query.staleOnly ? processed.filter(item => item.stale_candidate) : processed;
    const nextFrom = done < remaining.length ? remaining[done] : undefined;
    return envelope(items, nextFrom, done < pageIds.length ? stop : null, done);
  }

  return Object.freeze({ report });
}

export function staleReportQueryShapeValid(params) {
  const keys = [...params.keys()];
  return params.getAll("tenantId").length === 1
    && keys.every(key => GROK_STALE_REPORT_QUERY_KEYS.includes(key) && params.getAll(key).length === 1);
}
