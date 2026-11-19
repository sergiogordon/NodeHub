import { randomUUID } from "node:crypto";
import { CCV_CLAIM_STATUSES } from "./ccv-claim-status-client.mjs";
import { GROK_STALE_REPORT_WINDOW_DAYS, summarizeUptime } from "./grok-stale-lease-report.mjs";
import { ProviderError } from "./provider-http.mjs";
import { assertGrokTenantId } from "./ulo-reply-hmac.mjs";

export const GROK_BULK_STALE_REPORT_ROUTE = "/api/automation/grok-licenses/bulk-stale-report";
export const GROK_BULK_STALE_REPORT_STATUS_ROUTE = `${GROK_BULK_STALE_REPORT_ROUTE}/status`;
export const GROK_BULK_STALE_REPORT_RESULTS_ROUTE = `${GROK_BULK_STALE_REPORT_ROUTE}/results`;

const PAGE_SIZE = 100;
const CHUNK_SIZE = 20;
const CONCURRENCY = 3;
const STEP_BUDGET_MS = 20_000;
const LOCK_MS = 90_000;
const READ_OPTIONS = Object.freeze({ captureRetryAfter: true, timeoutMs: 8_000 });
const DAY_MS = 86_400_000;
const LICENSE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const RUN_ID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

function invalidRequest() {
  return new ProviderError("GROK_BULK_STALE_REPORT_REQUEST_INVALID", 400);
}

export function parseBulkStaleReportRequest(input, { results = false } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some(key => !["tenantId", "run_id", ...(results ? ["format"] : [])].includes(key))
    || typeof input.run_id !== "string" || !RUN_ID.test(input.run_id)
    || (Object.hasOwn(input, "format") && !["csv", "json"].includes(input.format))) throw invalidRequest();
  return { tenantId: assertGrokTenantId(input.tenantId), runId: input.run_id, format: input.format ?? "json" };
}

export function parseBulkStaleReportQuery(params, options) {
  for (const key of params.keys()) if (params.getAll(key).length !== 1) throw invalidRequest();
  return parseBulkStaleReportRequest(Object.fromEntries(params), options);
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function day(ms) {
  return iso(ms).slice(0, 10);
}

// Accept timestamps with an explicit zone, and persist only normalized evidence.
function timestamp(value) {
  const ms = typeof value === "string" && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? iso(ms) : null;
}

function leaseWindow(asOf) {
  const cutoff = asOf - GROK_STALE_REPORT_WINDOW_DAYS * DAY_MS;
  return { asOf, cutoff, since: day(cutoff), until: day(asOf) };
}

function status(runId, run, counts) {
  const win = leaseWindow(run.as_of_ms);
  return {
    version: 1,
    run_id: runId,
    as_of: iso(win.asOf),
    cutoff: iso(win.cutoff),
    status: run.finished_at_ms === null ? "pending" : "complete",
    completed_at: run.finished_at_ms === null ? null : iso(run.finished_at_ms),
    cursor: {
      next_inventory_offset: run.inventory_offset,
      inventory_complete: Boolean(run.inventory_done),
      next_page_index: run.page_pending ? run.page_index : null,
    },
    ...(counts && {
      summary: {
        leased: run.leased_count,
        reported: Object.values(counts).reduce((sum, count) => sum + count, 0),
        eligible: counts.eligible ?? 0,
        by_reason: counts,
      },
    }),
  };
}

function isRateLimited(error) {
  return error?.status === 429 || error?.code === "PROVIDER_HTTP_429";
}

function evidence(licenseId, row, reason, uptime = null, start = row?.lease_start ?? null) {
  return {
    license_id: licenseId,
    lease_start: start,
    last_checkin: row?.last_checkin ?? null,
    uptime,
    claim_status: row?.claim_status ?? "unknown",
    eligible: reason === null,
    hold_reason: reason,
  };
}

function inventoryEvidence(row, claims, licensePass) {
  const claim = claims?.get(row.id);
  const lastCheckin = timestamp(row.validationLastSuccessAt);
  return {
    license_id: row.id,
    lease_start: timestamp(row.leaseFrom),
    last_checkin: lastCheckin,
    invalid_checkin: row.validationLastSuccessAt != null && row.validationLastSuccessAt !== ""
      && lastCheckin === null,
    leased: row.isLeased !== false,
    claim_status: CCV_CLAIM_STATUSES.includes(claim) ? claim : "unknown",
    license_pass: licensePass === null ? null : licensePass.has(row.id),
  };
}

const CLAIM_HOLDS = Object.freeze({
  paid_or_qualified: "early_match_claim_paid_or_qualified",
  open: "early_match_claim_open",
  needs_review: "early_match_claim_needs_review",
  unknown: "claim_status_unknown",
});

async function inspect(row, win, readLease, readHistory) {
  const id = row.license_id;
  const clockHold = row.invalid_checkin ? "checkin_unparseable"
    : row.last_checkin !== null && Date.parse(row.last_checkin) >= win.cutoff ? "recent_checkin" : null;
  const hold = CLAIM_HOLDS[row.claim_status]
    ?? (row.license_pass === null ? "license_pass_status_unknown" : row.license_pass ? "license_pass_lease" : null)
    ?? (!row.leased ? "not_leased" : clockHold);
  if (hold) return evidence(id, row, hold);

  let start = row.lease_start;
  try {
    const lease = await readLease(id);
    if (lease === null) return evidence(id, row, "not_leased");
    start = timestamp(lease?.startAt) ?? start;
    const end = timestamp(lease?.endAt);
    if (end === null) return evidence(id, row, "lease_details_unavailable", null, start);
    if (Date.parse(end) <= win.asOf) return evidence(id, row, "already_ended", null, start);
    if (start === null) return evidence(id, row, "lease_start_unknown");
    if (Date.parse(start) > win.cutoff) return evidence(id, row, "lease_too_recent", null, start);
    const history = await readHistory(id);
    const uptime = {
      ...summarizeUptime(history, { since: win.since, until: win.until, includeDaily: false }),
      cutoff_day_positive: history.some(d => d.date === win.since && d.uptime > 0),
    };
    return evidence(id, row, uptime.days_with_positive_uptime > 0 ? "recent_uptime" : null, uptime, start);
  } catch (error) {
    if (isRateLimited(error) || error?.status === 401) throw error;
    return evidence(id, row, "upstream_error", null, start);
  }
}

export function createGrokBulkStaleLeaseReport({
  store, liveData, requireTenantSession, authorizeAccount, config, claimStatuses,
  now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), readIntervalMs = 100,
}) {
  function assertAvailable(tenantId) {
    if (!config.allowedTenantId || config.allowedTenantId !== tenantId) {
      throw new ProviderError("GROK_BROADCAST_TENANT_FORBIDDEN", 403);
    }
    if (config.killSwitch) throw new ProviderError("GROK_BROADCAST_DISABLED", 503);
    if (!store) throw new ProviderError("GROK_BULK_STALE_REPORT_UNAVAILABLE", 503);
  }

  async function lookup(tenantId, runId, includeCounts) {
    const run = await store.find(tenantId, runId, includeCounts);
    if (!run) throw new ProviderError("GROK_BULK_STALE_REPORT_NOT_FOUND", 404);
    return run;
  }

  async function walk({ tenantId, runId, run, startedAt, progress, results }) {
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    if (session.tenantId !== undefined && session.tenantId !== tenantId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);

    // All provider reads share a start gate. Once we see a 429 or a lost
    // session, queued workers stop before they can start another read.
    let stoppingError = null;
    let gate = Promise.resolve();
    let nextReadAt = 0;
    async function paced(read) {
      const turn = gate.then(async () => {
        const wait = nextReadAt - now();
        if (wait > 0) await sleep(wait);
        if (stoppingError) throw stoppingError;
        if (now() - startedAt >= LOCK_MS - READ_OPTIONS.timeoutMs) {
          throw new ProviderError("GROK_BULK_STALE_REPORT_LOCK_LOST", 503);
        }
        nextReadAt = now() + readIntervalMs;
      });
      gate = turn.catch(() => {});
      await turn;
      try {
        return await read();
      } catch (error) {
        if (isRateLimited(error) || error?.status === 401) stoppingError ??= error;
        throw error;
      }
    }
    const upstream = (source, pagination, extra, options = READ_OPTIONS) =>
      paced(() => liveData.readAuthenticatedSource(session, source, pagination, extra, options));

    try {
      let leasedIds = run.leased_ids === null ? null : JSON.parse(run.leased_ids);
      if (leasedIds === null) {
        const identities = await upstream("licenses.ids");
        if (!Array.isArray(identities)) throw new ProviderError("PROVIDER_SCHEMA_INVALID", 502);
        leasedIds = [...new Set(identities.filter(row => row.isLeased).map(row => row.id))].sort();
        if (leasedIds.some(id => !LICENSE_ID.test(id))) throw new ProviderError("PROVIDER_SCHEMA_INVALID", 502);
        progress.leasedIds = JSON.stringify(leasedIds);
        progress.leasedCount = leasedIds.length;
      }
      if (leasedIds.length === 0) {
        progress.inventoryDone = 1;
        progress.finishedAt = now();
        return;
      }

      const win = leaseWindow(run.as_of_ms);
      let page = progress.page === null ? null : JSON.parse(progress.page);
      if (page === null && progress.inventoryDone) {
        // Live offset pages can shift while the run is paused. Every leased ID
        // missed by the walk still gets a result and is held without evidence.
        const unseen = await store.unreported(tenantId, runId, leasedIds, PAGE_SIZE);
        results.push(...unseen.map(id => evidence(id, null, "inventory_row_unavailable")));
        if (unseen.length < PAGE_SIZE) progress.finishedAt = now();
        return;
      }

      if (page === null) {
        const rows = await upstream("licenses.list", { source: "licenses.list", offset: progress.offset, pageSize: PAGE_SIZE });
        if (!Array.isArray(rows) || rows.length > PAGE_SIZE
          || new Set(rows.map(row => row.id)).size !== rows.length) throw new ProviderError("PROVIDER_SCHEMA_INVALID", 502);
        const leased = new Set(leasedIds);
        const remaining = await store.unreported(tenantId, runId, rows.filter(row => leased.has(row.id)).map(row => row.id), PAGE_SIZE);
        const wanted = new Set(remaining);
        // CCV treats IDs case-insensitively. A case collision in the membership
        // snapshot cannot support a clear claim result for either license.
        const byKey = new Map();
        for (const id of leasedIds) {
          const key = id.toLowerCase();
          byKey.set(key, byKey.has(key) ? null : id);
        }
        const claimIds = remaining.filter(id => byKey.get(id.toLowerCase()) === id);
        const [claims, passIds] = await Promise.all([
          claimStatuses.read({ licenseIds: claimIds }).catch(() => null),
          store.licensePassIds(tenantId, remaining).catch(() => null),
        ]);
        page = rows.filter(row => wanted.has(row.id)).map(row => inventoryEvidence(row, claims, passIds));
        progress.offset += rows.length;
        progress.inventoryDone = Number(rows.length < PAGE_SIZE);
        progress.page = JSON.stringify(page);
      }

      const end = Math.min(progress.pageIndex + CHUNK_SIZE, page.length);
      const slice = page.slice(progress.pageIndex, end);
      const verifiedMembership = slice.map(row => ({ id: row.license_id }));
      const evaluated = new Array(slice.length);
      let index = 0;
      async function worker() {
        while (!stoppingError && index < slice.length && now() - startedAt < STEP_BUDGET_MS) {
          const current = index++;
          try {
            evaluated[current] = await inspect(slice[current], win,
              id => upstream("lease.id-by-license", undefined, { licenseId: id }, { ...READ_OPTIONS, requireJsonBody: true, requireStatus200: true }),
              id => paced(() => liveData.readLicenseDailyHistory(session, {
                licenseId: id, startDate: win.since, endDate: win.until, verifiedMembership,
              }, READ_OPTIONS)));
          } catch (error) {
            stoppingError ??= error;
          }
        }
      }
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      for (const item of evaluated) {
        if (!item) break;
        results.push(item);
        progress.pageIndex += 1;
      }
      if (progress.pageIndex === page.length) {
        progress.page = null;
        progress.pageIndex = 0;
      }
      if (stoppingError) throw stoppingError;
    } finally {
      // Keep the same start gap when the next signed request takes the lock.
      const wait = nextReadAt - now();
      if (wait > 0) await sleep(wait);
    }
  }

  async function advance({ tenantId, runId }) {
    assertAvailable(tenantId);
    const startedAt = now();
    await store.create(tenantId, runId, startedAt);
    const lockId = randomUUID();
    const run = await store.acquire(tenantId, runId, lockId, startedAt, startedAt + LOCK_MS);
    if (!run) {
      const current = await lookup(tenantId, runId);
      const retry = current.finished_at_ms === null ? Math.max(1_000, await store.retryAt(tenantId) - now()) : 0;
      return { ...status(runId, current), retry_after_ms: retry, pause_reason: null };
    }
    const progress = {
      leasedIds: null, leasedCount: null, offset: run.inventory_offset, inventoryDone: run.inventory_done,
      page: run.page, pageIndex: run.page_index, retryAt: 0, finishedAt: null,
    };
    const results = [];
    let saved = false;
    try {
      try {
        await walk({ tenantId, runId, run, startedAt, progress, results });
      } catch (error) {
        if (!isRateLimited(error) && error?.status !== 401) throw error;
        progress.pauseReason = isRateLimited(error) ? "provider_rate_limited" : "provider_session_unavailable";
        progress.retryAt = now() + Math.max(1_000, Number(error.retryAfterMs) || 0);
      }
      saved = await store.save(tenantId, runId, lockId, now(), progress, results);
      if (!saved) throw new ProviderError("GROK_BULK_STALE_REPORT_LOCK_LOST", 503);
    } finally {
      if (!saved) await store.release(tenantId, runId, lockId);
    }
    return {
      ...status(runId, await lookup(tenantId, runId)),
      retry_after_ms: Math.max(0, progress.retryAt - now()),
      pause_reason: progress.pauseReason ?? null,
    };
  }

  async function read({ tenantId, runId }, includeResults = false) {
    assertAvailable(tenantId);
    const run = await lookup(tenantId, runId, true);
    if (includeResults && run.finished_at_ms === null) throw new ProviderError("GROK_BULK_STALE_REPORT_INCOMPLETE", 409);
    const summary = JSON.parse(run.counts);
    return { ...status(runId, run, summary), ...(includeResults && { items: await store.results(tenantId, runId) }) };
  }
  return { advance, read };
}

export function bulkStaleReportCsv(items) {
  const fields = ["license_id", "lease_start", "last_checkin", "claim_status", "eligible", "hold_reason",
    "window_start", "window_end", "days_requested", "days_observed", "days_with_positive_uptime",
    "days_zero", "days_unknown", "cutoff_day_positive", "source"];
  const csv = value => `"${String(value ?? "").replaceAll('"', '""')}"`;
  return [fields.join(","), ...items.map(item => {
    const row = { ...item, ...item.uptime };
    return fields.map(field => csv(row[field])).join(",");
  })].join("\r\n") + "\r\n";
}
