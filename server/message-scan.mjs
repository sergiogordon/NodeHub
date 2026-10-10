import { ProviderError } from "./provider-http.mjs";

/**
 * Manual account-wide support scan.
 *
 * This is intentionally a request/session boundary, not a scheduler. The
 * caller starts a run while an interactive NodeHub session is valid. The
 * service persists a running snapshot before bounded discovery + triage, so a
 * request can return the run id and poll its status while the work continues.
 * Every transition is persisted through the supplied store, which means a
 * reload can read the last useful item without starting the provider work a
 * second time.
 */
export const MESSAGE_SCAN_ROUTE = "/api/licenses/messaging/scan";
export const MESSAGE_SCAN_STATUS_ROUTE = "/api/licenses/messaging/scan/status";
export const MESSAGE_SCAN_RETRY_ROUTE = "/api/licenses/messaging/scan/retry";
export const MESSAGE_SCAN_ROUTES = new Set([MESSAGE_SCAN_ROUTE, MESSAGE_SCAN_STATUS_ROUTE, MESSAGE_SCAN_RETRY_ROUTE]);

export const MESSAGE_SCAN_STATES = Object.freeze(["running", "completed", "partial", "failed"]);
export const MESSAGE_SCAN_COVERAGE_STATES = Object.freeze(["complete", "partial", "unavailable"]);
export const MESSAGE_SCAN_ITEM_STATES = Object.freeze(["drafts_ready", "needs_you", "waiting"]);
export const MESSAGE_SCAN_MAX_CONCURRENCY = 4;
export const MESSAGE_SCAN_MAX_CANDIDATES = 5000;
export const MESSAGE_SCAN_MAX_RUNS = 256;

const SAFE_ID = /^[A-Za-z0-9_.:-]{1,320}$/;
const SAFE_CODE = /^[A-Z0-9_:-]{1,96}$/;
const TERMINAL = new Set(["completed", "partial", "failed"]);

function error(code, status = 400) {
  return new ProviderError(code, status);
}

function nowMs(now) {
  const value = typeof now === "function" ? now() : now;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw error("MESSAGE_SCAN_TIME_INVALID");
  return date.getTime();
}

function iso(now) {
  return new Date(nowMs(now)).toISOString();
}

function id(value, code = "MESSAGE_SCAN_ID_INVALID") {
  if (typeof value !== "string" || !SAFE_ID.test(value)) throw error(code);
  return value;
}

function account(value) {
  return id(value, "MESSAGE_SCAN_ACCOUNT_INVALID");
}

function code(value, fallback = "MESSAGE_SCAN_FAILED") {
  return typeof value === "string" && SAFE_CODE.test(value) ? value : fallback;
}

function count(value, fallback = 0) {
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function text(value, fallback = null, max = 320) {
  if (typeof value !== "string") return fallback;
  const normalized = value.trim().replace(/[\r\n\t]+/g, " ");
  return normalized ? normalized.slice(0, max) : fallback;
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function makeId(prefix = "scan") {
  const random = globalThis.crypto?.randomUUID?.();
  if (random) return `${prefix}-${random}`;
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function normalizeCoverage(value) {
  const input = value && typeof value === "object" ? value : {};
  const state = MESSAGE_SCAN_COVERAGE_STATES.includes(input.state) ? input.state : "unavailable";
  return Object.freeze({
    state,
    source: text(input.source, null, 120),
    reason: text(input.reason, state === "complete" ? null : "ACCOUNT_WIDE_DISCOVERY_UNAVAILABLE", 160),
    discoveredAt: text(input.discoveredAt, null, 40),
  });
}

/** Normalize a provider candidate to the small, non-sensitive scan contract. */
export function normalizeMessageScanCandidate(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw error("MESSAGE_SCAN_CANDIDATE_INVALID");
  const conversationId = text(value.conversationId ?? value.id, null, 320);
  const providerMessageId = text(value.providerMessageId ?? value.messageId ?? value.latestMessageId, null, 320);
  const licenseId = text(value.licenseId, null, 320);
  if (!conversationId && !licenseId) throw error("MESSAGE_SCAN_CANDIDATE_ID_MISSING");
  const latestActivityAt = text(value.latestActivityAt ?? value.lastMessageAt, null, 40);
  const dedupeKey = providerMessageId
    ? `message:${providerMessageId}`
    : conversationId
      ? `conversation:${conversationId}${latestActivityAt ? `:${latestActivityAt}` : ""}`
      : `license:${licenseId}`;
  return Object.freeze({
    dedupeKey,
    providerMessageId,
    conversationId,
    licenseId,
    alias: text(value.alias ?? value.licenseAlias, null, 160),
    unreadCount: count(value.unreadCount, 0),
    latestActivityAt,
    latestMessageId: providerMessageId,
    candidate: clone(value.context ?? value),
  });
}

function normalizeItem(value, { tenantId, runId, candidate, now } = {}) {
  const input = value && typeof value === "object" ? value : {};
  const state = MESSAGE_SCAN_ITEM_STATES.includes(input.state) ? input.state : "needs_you";
  const item = {
    tenantId,
    runId,
    dedupeKey: candidate.dedupeKey,
    providerMessageId: candidate.providerMessageId,
    conversationId: candidate.conversationId,
    licenseId: candidate.licenseId,
    alias: candidate.alias,
    unreadCount: candidate.unreadCount,
    latestActivityAt: candidate.latestActivityAt,
    state,
    summary: text(input.summary, state === "waiting" ? "No reply is needed right now." : "This conversation needs operator review.", 1200),
    draft: input.draft === null || input.draft === undefined ? null : text(input.draft, null, 5000),
    reasonCode: text(input.reasonCode, null, 96),
    decision: input.decision && typeof input.decision === "object" ? clone(input.decision) : null,
    source: text(input.source, null, 120),
    // Retry needs the provider identity, not the message body. Keep the
    // persisted item bounded and let the retry's triage callback reread live
    // conversation context through the interactive session.
    candidate: clone({
      dedupeKey: candidate.dedupeKey,
      providerMessageId: candidate.providerMessageId,
      conversationId: candidate.conversationId,
      licenseId: candidate.licenseId,
      alias: candidate.alias,
      unreadCount: candidate.unreadCount,
      latestActivityAt: candidate.latestActivityAt,
    }),
    attempts: count(input.attempts, 1),
    failureCode: text(input.failureCode, null, 96),
    createdAt: text(input.createdAt, iso(now), 40),
    updatedAt: iso(now),
  };
  return Object.freeze(item);
}

function runSnapshot(record) {
  return Object.freeze(clone({ ...record, coverage: clone(record.coverage) }));
}

function itemKey(tenantId, dedupeKey) {
  return `${tenantId}\u0000${dedupeKey}`;
}

/** In-process store used by the Node profile and by unit tests. */
export function createMessageScanStore({ now = Date.now, maxRuns = MESSAGE_SCAN_MAX_RUNS } = {}) {
  if (!Number.isSafeInteger(maxRuns) || maxRuns < 1 || maxRuns > MESSAGE_SCAN_MAX_RUNS) throw new Error("MESSAGE_SCAN_RUN_LIMIT_INVALID");
  const runs = new Map();
  const items = new Map();
  const active = new Map();

  function purge() {
    if (runs.size < maxRuns) return;
    const terminalRuns = [...runs.values()].filter(run => TERMINAL.has(run.state)).sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
    // Leave a slot for the next run, including after durable hydration restored
    // more history than this isolate retains. Never evict running work or items.
    while (runs.size >= maxRuns && terminalRuns.length) runs.delete(terminalRuns.shift().runId);
  }

  function createRun({ tenantId, startedBy, runId = makeId(), coverage = {}, mode = "scan" } = {}) {
    account(tenantId); id(runId, "MESSAGE_SCAN_RUN_ID_INVALID");
    if (typeof startedBy !== "string" || !startedBy.trim()) throw error("MESSAGE_SCAN_STARTED_BY_INVALID");
    if (active.has(tenantId)) throw error("MESSAGE_SCAN_ALREADY_RUNNING", 409);
    purge();
    if (runs.size >= maxRuns) throw error("MESSAGE_SCAN_CAPACITY", 503);
    const stamp = iso(now);
    const record = {
      tenantId,
      runId,
      startedBy: startedBy.trim().slice(0, 320),
      startedAt: stamp,
      completedAt: null,
      updatedAt: stamp,
      state: "running",
      mode: text(mode, "scan", 32),
      coverage: normalizeCoverage(coverage),
      nextCursor: null,
      candidateCount: 0,
      processedCount: 0,
      draftCount: 0,
      reviewCount: 0,
      escalationCount: 0,
      noActionCount: 0,
      failureCount: 0,
      skippedCount: 0,
      errorCode: null,
    };
    runs.set(runId, record);
    active.set(tenantId, runId);
    return runSnapshot(record);
  }

  function readRun({ tenantId, runId }) {
    account(tenantId); id(runId, "MESSAGE_SCAN_RUN_ID_INVALID");
    const record = runs.get(runId);
    if (!record || record.tenantId !== tenantId) throw error("MESSAGE_SCAN_RUN_NOT_FOUND", 404);
    return record;
  }

  function updateRun({ tenantId, runId, patch = {} }) {
    const record = readRun({ tenantId, runId });
    const next = { ...patch };
    if (next.coverage !== undefined) next.coverage = normalizeCoverage(next.coverage);
    for (const field of ["candidateCount", "processedCount", "draftCount", "reviewCount", "escalationCount", "noActionCount", "failureCount", "skippedCount"]) if (next[field] !== undefined) next[field] = count(next[field]);
    if (next.state !== undefined && !MESSAGE_SCAN_STATES.includes(next.state)) throw error("MESSAGE_SCAN_STATE_INVALID");
    if (next.state === "running") {
      const other = active.get(tenantId);
      if (other && other !== runId) throw error("MESSAGE_SCAN_ALREADY_RUNNING", 409);
      active.set(tenantId, runId);
      next.completedAt = null;
    }
    Object.assign(record, next, { updatedAt: iso(now) });
    if (TERMINAL.has(record.state)) {
      record.completedAt ??= iso(now);
      active.delete(tenantId);
    }
    return runSnapshot(record);
  }

  function putItem(value) {
    const rawCandidate = value?.candidate;
    const candidate = rawCandidate && typeof rawCandidate === "object" && typeof rawCandidate.dedupeKey === "string"
      ? rawCandidate
      : normalizeMessageScanCandidate(rawCandidate);
    const item = normalizeItem(value, { tenantId: value?.tenantId, runId: value?.runId, candidate, now });
    const key = itemKey(item.tenantId, item.dedupeKey);
    const prior = items.get(key);
    // A successful item is immutable for normal scans. Explicit retry or
    // regeneration calls can opt in with `force`, but never silently duplicate
    // provider work just because a run was reloaded.
    if (prior && prior.state !== "needs_you" && value.force !== true) return prior;
    const next = Object.freeze({ ...item, createdAt: prior?.createdAt ?? item.createdAt });
    items.set(key, next);
    return next;
  }

  function readItem({ tenantId, dedupeKey }) {
    account(tenantId);
    return items.get(itemKey(tenantId, dedupeKey)) ?? null;
  }

  function listItems({ tenantId, runId = null } = {}) {
    account(tenantId);
    return [...items.values()].filter(item => item.tenantId === tenantId && (!runId || item.runId === runId)).map(clone);
  }

  function listRuns({ tenantId, limit = 10 } = {}) {
    account(tenantId);
    const bounded = Math.min(Math.max(count(limit, 10), 1), 50);
    return [...runs.values()].filter(run => run.tenantId === tenantId).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)).slice(0, bounded).map(runSnapshot);
  }

  // Durable adapters restore already-normalized rows before the first request;
  // these helpers intentionally bypass createRun's active-lock checks because
  // the database row is the authority during hydration.
  function restoreRun(value) {
    if (!value || typeof value !== "object") throw error("MESSAGE_SCAN_RUN_INVALID");
    const record = {
      ...value,
      tenantId: account(value.tenantId),
      runId: id(value.runId, "MESSAGE_SCAN_RUN_ID_INVALID"),
      coverage: normalizeCoverage(value.coverage),
      state: MESSAGE_SCAN_STATES.includes(value.state) ? value.state : "failed",
    };
    runs.set(record.runId, record);
    if (record.state === "running") active.set(record.tenantId, record.runId);
    else if (active.get(record.tenantId) === record.runId) active.delete(record.tenantId);
    return runSnapshot(record);
  }

  function restoreItem(value) {
    if (!value || typeof value !== "object") throw error("MESSAGE_SCAN_ITEM_INVALID");
    const candidate = normalizeMessageScanCandidate(value.candidate ?? value);
    const item = normalizeItem({ ...value, candidate }, { tenantId: value.tenantId, runId: value.runId, candidate, now });
    items.set(itemKey(item.tenantId, item.dedupeKey), item);
    return clone(item);
  }

  return Object.freeze({
    kind: "in-memory",
    runs,
    items,
    createRun,
    readRun: ({ tenantId, runId }) => runSnapshot(readRun({ tenantId, runId })),
    updateRun,
    putItem,
    readItem,
    listItems,
    listRuns,
    restoreRun,
    restoreItem,
    activeRun: tenantId => active.get(tenantId) ?? null,
    hydrate: undefined,
    flush: undefined,
  });
}

function boundedConcurrency(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > MESSAGE_SCAN_MAX_CONCURRENCY) throw new Error("MESSAGE_SCAN_CONCURRENCY_INVALID");
  return value;
}

function candidateSort(a, b) {
  const at = Date.parse(a.latestActivityAt ?? "");
  const bt = Date.parse(b.latestActivityAt ?? "");
  return (Number.isFinite(bt) ? bt : 0) - (Number.isFinite(at) ? at : 0) || a.dedupeKey.localeCompare(b.dedupeKey);
}

function normalizeDiscovery(value) {
  const input = value && typeof value === "object" ? value : {};
  if (input.nextCursor != null && (typeof input.nextCursor !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(input.nextCursor))) throw error("MESSAGE_SCAN_CURSOR_INVALID", 502);
  if (!Array.isArray(input.candidates)) {
    return {
      coverage: normalizeCoverage({ ...(input.coverage && typeof input.coverage === "object" ? input.coverage : {}), state: "unavailable", reason: "MESSAGE_SCAN_CANDIDATES_INVALID" }),
      candidates: [], reason: "MESSAGE_SCAN_CANDIDATES_INVALID", nextCursor: null,
    };
  }
  const raw = input.candidates;
  const candidates = [];
  const seen = new Set();
  let invalidCount = 0;
  for (const candidate of raw) {
    try {
      const normalized = normalizeMessageScanCandidate(candidate);
      if (seen.has(normalized.dedupeKey)) continue;
      seen.add(normalized.dedupeKey);
      candidates.push(normalized);
    } catch {
      // A malformed provider row is a coverage limitation, not permission to
      // treat an unverified conversation as an inbox item.
      invalidCount += 1;
    }
    if (candidates.length >= MESSAGE_SCAN_MAX_CANDIDATES) break;
  }
  const coverage = normalizeCoverage(input.coverage);
  const truncated = raw.length > MESSAGE_SCAN_MAX_CANDIDATES;
  return {
    coverage: (truncated || invalidCount > 0) && coverage.state === "complete"
      ? normalizeCoverage({ ...coverage, state: "partial", reason: truncated ? "MESSAGE_SCAN_CANDIDATE_LIMIT" : "MESSAGE_SCAN_CANDIDATE_INVALID" }) : coverage,
    candidates: candidates.sort(candidateSort), reason: text(input.reason, null, 160), nextCursor: input.nextCursor ?? null,
  };
}

/**
 * Build the bounded scan pipeline. `discover` and `triage` are injected so
 * live provider access remains behind the existing interactive session and the
 * service is independently testable with fixture/provider fakes.
 */
export function createMessageScanService({ store = createMessageScanStore(), discover, triage, now = Date.now, concurrency = 3, runId = makeId, auditLog = null } = {}) {
  if (!store || typeof store.createRun !== "function" || typeof store.readRun !== "function" || typeof store.updateRun !== "function" || typeof store.putItem !== "function" || typeof store.listItems !== "function") throw new Error("MESSAGE_SCAN_STORE_INVALID");
  if (typeof discover !== "function" || typeof triage !== "function") throw new Error("MESSAGE_SCAN_DEPENDENCY_INVALID");
  boundedConcurrency(concurrency);
  if (auditLog !== null && typeof auditLog.record !== "function") throw new Error("MESSAGE_SCAN_AUDIT_INVALID");

  function audit(eventType, accountId, metadata) {
    // Synthetic demo subjects are deliberately not tenant accounts and must
    // not be promoted into the durable audit trail.
    if (typeof accountId !== "string" || !/^acct_[A-Za-z0-9_-]{32,64}$/.test(accountId)) return;
    try { auditLog?.record({ eventType, accountId, metadata }); } catch { /* audit never changes scan outcome */ }
  }

  async function execute(run, { candidates = null, retryFailed = false, context = null } = {}) {
    const tenantId = run.tenantId;
    let discovery;
    try {
      discovery = candidates ? normalizeDiscovery({ coverage: run.coverage, candidates }) : normalizeDiscovery(await discover({ tenantId, runId: run.runId, context }));
    } catch (cause) {
      const failureCode = code(cause?.code, "MESSAGE_SCAN_DISCOVERY_FAILED");
      store.updateRun({ tenantId, runId: run.runId, patch: { state: "failed", errorCode: failureCode, coverage: { state: "unavailable", reason: failureCode } } });
      audit("message_scan_completed", tenantId, { state: "failed", coverage: "unavailable" });
      throw cause;
    }
    // A page can consist entirely of archived rows. Its cursor still advances
    // discovery; zero candidates do not establish an empty inbox.
    const filtered = discovery.candidates.filter(candidate => !store.listItems({ tenantId, runId: run.runId }).some(item => item.dedupeKey === candidate.dedupeKey));
    if (discovery.nextCursor && context?.messageCursor && discovery.nextCursor <= context.messageCursor) {
      store.updateRun({ tenantId, runId: run.runId, patch: { state: "failed", errorCode: "MESSAGE_SCAN_CURSOR_STALLED" } });
      throw error("MESSAGE_SCAN_CURSOR_STALLED", 502);
    }
    store.updateRun({ tenantId, runId: run.runId, patch: { coverage: discovery.coverage, candidateCount: run.candidateCount + filtered.length } });
    audit("message_scan_discovered", tenantId, { state: discovery.coverage.state, quantity: filtered.length });

    let next = 0;
    const outcomes = [];
    async function worker() {
      while (true) {
        const index = next++;
        if (index >= filtered.length) return;
        const candidate = filtered[index];
        const existing = store.readItem({ tenantId, dedupeKey: candidate.dedupeKey });
        // Existing rows are authoritative for this provider message. A review
        // decision is not regenerated on reload; only an item explicitly
        // marked with a triage failure is eligible for Retry failed.
        if (existing && !retryFailed && !existing.failureCode) {
          // Reattach the authoritative decision to this run without rerunning
          // triage. Status is scoped by run id, so leaving the row on its prior
          // run would make a successful repeat scan look empty in the inbox.
          const reused = store.putItem({ ...existing, tenantId, runId: run.runId, candidate, force: true });
          outcomes[index] = reused;
          const current = store.readRun({ tenantId, runId: run.runId });
          const patch = { processedCount: current.processedCount + 1, skippedCount: current.skippedCount + 1 };
          if (reused.state === "drafts_ready") patch.draftCount = current.draftCount + 1;
          else if (reused.state === "waiting") patch.noActionCount = current.noActionCount + 1;
          else {
            patch.reviewCount = current.reviewCount + 1;
            if (reused.decision?.route === "escalation") patch.escalationCount = current.escalationCount + 1;
          }
          store.updateRun({ tenantId, runId: run.runId, patch });
          continue;
        }
        let result;
        try {
          result = await triage(candidate, { tenantId, runId: run.runId, retry: retryFailed, context });
          const item = store.putItem({ tenantId, runId: run.runId, candidate, ...result, force: retryFailed });
          outcomes[index] = item;
          const current = store.readRun({ tenantId, runId: run.runId });
          const patch = { processedCount: current.processedCount + 1 };
          if (item.state === "drafts_ready") patch.draftCount = current.draftCount + 1;
          else if (item.state === "waiting") patch.noActionCount = current.noActionCount + 1;
          else { patch.reviewCount = current.reviewCount + 1; if (item.decision?.route === "escalation") patch.escalationCount = current.escalationCount + 1; }
          store.updateRun({ tenantId, runId: run.runId, patch });
        } catch (cause) {
          const current = store.readRun({ tenantId, runId: run.runId });
          const item = store.putItem({ tenantId, runId: run.runId, candidate, state: "needs_you", summary: "The conversation could not be prepared; review it before replying.", reasonCode: code(cause?.code, "MESSAGE_SCAN_TRIAGE_FAILED"), failureCode: code(cause?.code, "MESSAGE_SCAN_TRIAGE_FAILED"), force: true });
          outcomes[index] = item;
          store.updateRun({ tenantId, runId: run.runId, patch: { processedCount: current.processedCount + 1, reviewCount: current.reviewCount + 1, failureCount: current.failureCount + 1 } });
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, filtered.length || 1) }, () => worker()));
    const final = store.readRun({ tenantId, runId: run.runId });
    const state = final.failureCount > 0
      ? (final.processedCount > final.failureCount ? "partial" : "failed")
      : discovery.coverage.state === "complete" ? "completed"
        : discovery.coverage.state === "partial" || final.processedCount > 0 ? "partial" : "failed";
    const errorCode = discovery.coverage.state === "complete" ? null : code(discovery.coverage.reason, "MESSAGE_SCAN_DISCOVERY_INCOMPLETE");
    const completed = store.updateRun({ tenantId, runId: run.runId, patch: { state, coverage: discovery.coverage, errorCode, nextCursor: discovery.nextCursor } });
    audit("message_scan_completed", tenantId, { state });
    return { run: completed, items: store.listItems({ tenantId, runId: run.runId }), nextCursor: discovery.nextCursor };
  }

  function start({ tenantId, startedBy, mode = "scan", context = null } = {}) {
    const run = store.createRun({ tenantId, startedBy, mode, runId: typeof runId === "function" ? runId() : runId, coverage: { state: "unavailable", reason: "SCAN_IN_PROGRESS" } });
    audit("message_scan_started", tenantId, { state: "running" });
    const result = execute(run, { context }).catch(cause => { throw cause; });
    return { ...run, result };
  }

  async function startContinuation({ tenantId, startedBy, runId: previousRunId, context = null } = {}) {
    const previous = store.readRun({ tenantId, runId: previousRunId });
    if (previous.mode !== "scan" || previous.startedBy !== startedBy || previous.state === "running" || !previous.nextCursor) throw error("MESSAGE_SCAN_NOT_RESUMABLE", 409);
    // The client selects a tenant-owned run, never an arbitrary provider cursor.
    const run = store.claimContinuation
      ? await store.claimContinuation({ tenantId, runId: previousRunId, cursor: previous.nextCursor })
      : store.updateRun({ tenantId, runId: previousRunId, patch: { state: "running", errorCode: null } });
    const result = execute(run, { context: { ...context, messageCursor: previous.nextCursor } });
    return { ...run, result };
  }

  async function scan(options = {}) {
    const started = start(options);
    return started.result;
  }

  function startRetry({ tenantId, startedBy, runId: previousRunId, context = null } = {}) {
    const previous = store.readRun({ tenantId, runId: previousRunId });
    const failed = store.listItems({ tenantId, runId: previousRunId }).filter(item => item.state === "needs_you" && item.failureCode).map(item => item.candidate).filter(Boolean);
    if (!failed.length) throw error("MESSAGE_SCAN_NO_FAILED_ITEMS", 409);
    const started = store.createRun({ tenantId, startedBy, mode: "retry_failed", runId: typeof runId === "function" ? runId() : runId, coverage: previous.coverage });
    audit("message_scan_started", tenantId, { state: "running" });
    const result = execute(started, { candidates: failed, retryFailed: true, context }).catch(cause => { throw cause; });
    return { ...started, result };
  }

  async function retry(options = {}) {
    return startRetry(options).result;
  }

  function status({ tenantId, runId: scanRunId }) {
    const run = store.readRun({ tenantId, runId: scanRunId });
    return { run, items: store.listItems({ tenantId, runId: scanRunId }) };
  }

  return Object.freeze({ start, scan, startContinuation, startRetry, retry, execute, status, store });
}

export function parseMessageScanStatusQuery(params = new URLSearchParams()) {
  if (!(params instanceof URLSearchParams) || params.getAll("runId").length !== 1 || [...params.keys()].some(key => key !== "runId")) throw error("MESSAGE_SCAN_QUERY_INVALID");
  return { runId: id(params.get("runId"), "MESSAGE_SCAN_RUN_ID_INVALID") };
}
