import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { getLeaseWriteCommand } from "./lease-actions.mjs";
import { ProviderError } from "./provider-http.mjs";
import {
  GROK_STALE_REPORT_WINDOW_DAYS,
  classifyStale,
  leaseRefFor,
  leaseStartOf,
  maskLeaseCode,
  staleReportLeaseRefKey,
  summarizeUptime,
} from "./grok-stale-lease-report.mjs";

/**
 * Signed bulk revoke for stale, non-License-Pass leases.
 * Contract: docs/grok-stale-lease-revoke.md.
 *
 * Auth, replay claim, allowed tenant, and kill switch are the stale report's
 * (the BFF verifies the Grok HMAC and claims the signature before this runs).
 * `dryRun` performs reads only and returns a confirm token bound to the exact
 * set of leases it would revoke. `execute` is behind its own flag
 * (`GROK_STALE_REVOKE_EXECUTE_ENABLED=1`, off when absent) plus the deployment's
 * `UNETWORK_LIVE_MUTATIONS=1`, re-checks every rule live immediately before
 * each `licenses_end_license_lease`, and writes a durable audit row before and
 * after every provider call (`migrations/0063_grok_stale_lease_revoke.sql`).
 *
 * Claim status is never accepted from the caller. It comes from CCV's signed
 * claim-status endpoint; without that source every lease is held for
 * `claim_status_unknown`.
 */
export const GROK_STALE_REVOKE_DRY_RUN_ROUTE = "/api/automation/grok-licenses/revoke/dry-run";
export const GROK_STALE_REVOKE_EXECUTE_ROUTE = "/api/automation/grok-licenses/revoke/execute";
export const GROK_STALE_REVOKE_MAX_LICENSES = 10;
export const GROK_STALE_REVOKE_TOKEN_TTL_MS = 15 * 60_000;
export const GROK_STALE_REVOKE_END_LEASE_INTERVAL_MS = 1_000;
export const GROK_STALE_REVOKE_READ_INTERVAL_MS = 100;
export const GROK_STALE_REVOKE_MAX_BODY_BYTES = 8192;

export const GROK_STALE_REVOKE_REASONS = Object.freeze([
  "not_found",
  "not_leased",
  "already_ended",
  "upstream_error",
  "license_pass_lease",
  "license_pass_status_unknown",
  "early_match_claim_paid_or_qualified",
  "early_match_claim_open",
  "early_match_claim_needs_review",
  "claim_status_unknown",
  "lease_start_unknown",
  "lease_too_recent",
  "lease_changed",
  "prior_attempt_unresolved",
  "recent_checkin",
  "recent_uptime",
  "stale_evidence_insufficient",
]);

const DAY = 86_400_000;
const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const LICENSE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const LEASE_REF = /^lr_[0-9a-f]{16}$/;
const TOKEN = /^gsrc1\.([A-Za-z0-9_-]{1,2400})\.([A-Za-z0-9_-]{43})$/;
const TOKEN_KEY_LABEL = "nodehub/grok-stale-revoke/confirm/v1";
/**
 * CCV claim bucket → hold reason. Only `none` and `rejected_only` release a
 * lease; any other value, a missing entry, or a resolver error holds it.
 */
export const CLAIM_STATUS_RELEASES = Object.freeze(new Set(["none", "rejected_only"]));
export const CLAIM_STATUS_REASON = Object.freeze({
  paid_or_qualified: "early_match_claim_paid_or_qualified",
  open: "early_match_claim_open",
  needs_review: "early_match_claim_needs_review",
});

export function claimHoldReason(status) {
  if (CLAIM_STATUS_RELEASES.has(status)) return null;
  return Object.hasOwn(CLAIM_STATUS_REASON, status) ? CLAIM_STATUS_REASON[status] : "claim_status_unknown";
}

export function grokStaleRevokeConfig(env = {}) {
  return Object.freeze({
    executeEnabled: env.GROK_STALE_REVOKE_EXECUTE_ENABLED === "1",
    liveMutations: env.UNETWORK_LIVE_MUTATIONS === "1",
  });
}

/**
 * Fallback resolver when no claim source is configured. NodeHub stores
 * early-match inventory and audience snapshots, not claims, so on its own it
 * cannot prove that no claim exists. The BFF wires the CCV resolver
 * (`server/ccv-claim-status-client.mjs`), which degrades to this when its
 * secret is absent.
 */
export const unknownClaimStatuses = Object.freeze({
  source: "unavailable",
  async read() { return new Map(); },
});

function invalid(code = "GROK_STALE_REVOKE_REQUEST_INVALID", status = 400) {
  return new ProviderError(code, status);
}

function parseLicenseIds(value) {
  if (!Array.isArray(value) || value.length < 1) throw invalid();
  if (value.length > GROK_STALE_REVOKE_MAX_LICENSES) throw invalid("GROK_STALE_REVOKE_BATCH_TOO_LARGE");
  if (value.some(id => typeof id !== "string" || !LICENSE_ID.test(id)) || new Set(value).size !== value.length) throw invalid();
  return Object.freeze([...value].sort());
}

function exactKeys(body, keys) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid();
  const present = Object.keys(body);
  // Unknown keys are refused, so a caller cannot supply a claim status.
  if (present.length !== keys.length || present.some(key => !keys.includes(key))) throw invalid();
  if (typeof body.tenantId !== "string" || !ACCOUNT_ID.test(body.tenantId)) throw invalid("ULO_REPLY_TENANT_INVALID");
}

export function parseStaleRevokeDryRunBody(body) {
  exactKeys(body, ["tenantId", "license_ids"]);
  return Object.freeze({ tenantId: body.tenantId, licenseIds: parseLicenseIds(body.license_ids) });
}

export function parseStaleRevokeExecuteBody(body) {
  exactKeys(body, ["tenantId", "confirm_token", "license_ids"]);
  if (typeof body.confirm_token !== "string" || !TOKEN.test(body.confirm_token)) throw invalid("GROK_STALE_REVOKE_TOKEN_INVALID");
  return Object.freeze({ tenantId: body.tenantId, confirmToken: body.confirm_token, licenseIds: parseLicenseIds(body.license_ids) });
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function setDigest(pairs) {
  return sha256(pairs.map(([id, ref]) => `${id}:${ref}`).join("\n"));
}

function tokenMac(key, payload) {
  return createHmac("sha256", key).update(`gsrc1.${payload}`, "utf8").digest("base64url");
}

/** Pairs are `[license_id, lease_ref]`, sorted by license id. */
export function issueStaleRevokeToken({ key, tenantId, pairs, nowMs }) {
  const expiresMs = nowMs + GROK_STALE_REVOKE_TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({
    v: 1, t: tenantId, p: pairs, s: setDigest(pairs), e: expiresMs, n: randomBytes(16).toString("base64url"),
  }), "utf8").toString("base64url");
  return { token: `gsrc1.${payload}.${tokenMac(key, payload)}`, expiresMs };
}

export function verifyStaleRevokeToken({ key, tenantId, token, nowMs }) {
  const match = TOKEN.exec(token);
  if (!match) throw invalid("GROK_STALE_REVOKE_TOKEN_INVALID");
  const [, payload, mac] = match;
  const expected = Buffer.from(tokenMac(key, payload), "base64url");
  const provided = Buffer.from(mac, "base64url");
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) throw invalid("GROK_STALE_REVOKE_TOKEN_INVALID");
  let body;
  try { body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); }
  catch { throw invalid("GROK_STALE_REVOKE_TOKEN_INVALID"); }
  const pairs = body?.p;
  if (!body || body.v !== 1 || body.t !== tenantId || !Number.isSafeInteger(body.e) || typeof body.n !== "string"
    || !Array.isArray(pairs) || pairs.length < 1 || pairs.length > GROK_STALE_REVOKE_MAX_LICENSES
    || pairs.some(pair => !Array.isArray(pair) || pair.length !== 2 || !LICENSE_ID.test(pair[0] ?? "") || !LEASE_REF.test(pair[1] ?? ""))
    || body.s !== setDigest(pairs)) throw invalid("GROK_STALE_REVOKE_TOKEN_INVALID");
  if (body.e <= nowMs || body.e > nowMs + GROK_STALE_REVOKE_TOKEN_TTL_MS) throw invalid("GROK_STALE_REVOKE_TOKEN_EXPIRED", 409);
  return { pairs, setDigest: body.s, tokenDigest: sha256(token), expiresMs: body.e };
}

function isRateLimit(error) {
  return error?.status === 429 || error?.code === "PROVIDER_HTTP_429";
}

function nullableString(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function utcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

class Stop extends Error {
  constructor(reason, retryAfterMs = 0) { super(reason); this.reason = reason; this.retryAfterMs = retryAfterMs; }
}

export function createGrokStaleLeaseRevoke({
  liveData,
  requireTenantSession,
  authorizeAccount,
  request,
  store,
  config,
  revokeConfig = grokStaleRevokeConfig({}),
  claimStatuses = unknownClaimStatuses,
  auditLog = null,
  now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  readIntervalMs = GROK_STALE_REVOKE_READ_INTERVAL_MS,
  endLeaseIntervalMs = GROK_STALE_REVOKE_END_LEASE_INTERVAL_MS,
} = {}) {
  if (!liveData || typeof liveData.readAuthenticatedSource !== "function" || typeof liveData.readLicenseDailyHistory !== "function"
    || typeof liveData.readLicensePassLease !== "function") throw new Error("GROK_STALE_REVOKE_LIVE_DATA_INVALID");
  if (typeof requireTenantSession !== "function" || typeof authorizeAccount !== "function" || !store) throw new Error("GROK_STALE_REVOKE_DEPENDENCY_INVALID");

  function assertTenant(tenantId) {
    if (!config?.allowedTenantId || tenantId !== config.allowedTenantId) throw new ProviderError("GROK_BROADCAST_TENANT_FORBIDDEN", 403);
    if (config.killSwitch) throw new ProviderError("GROK_BROADCAST_DISABLED", 503);
    if (!config.grokSecret) throw new ProviderError("ULO_REPLY_GROK_AUTH_DISABLED", 503);
    return {
      refKey: staleReportLeaseRefKey(config.grokSecret),
      tokenKey: createHmac("sha256", config.grokSecret).update(TOKEN_KEY_LABEL, "utf8").digest(),
    };
  }

  async function sessionFor(tenantId) {
    const session = await requireTenantSession(tenantId);
    authorizeAccount(session, "account.read");
    if (session?.tenantId !== undefined && session.tenantId !== tenantId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
    return session;
  }

  function audit(tenantId, metadata) {
    try { auditLog?.record?.({ eventType: "grok_stale_lease_revoke", accountId: tenantId, metadata }); } catch { /* never blocks */ }
  }

  function window(nowMs) {
    const today = Math.floor(nowMs / DAY) * DAY;
    const sinceMs = today - (GROK_STALE_REPORT_WINDOW_DAYS - 1) * DAY;
    return { since: utcDate(sinceMs), until: utcDate(today), cutoffMs: sinceMs };
  }

  /** Per-request pacing for reads; provider writes have their own interval. */
  function pacer() {
    let nextSlot = 0;
    return async read => {
      const at = now();
      const wait = Math.max(0, nextSlot - at);
      nextSlot = Math.max(at, nextSlot) + readIntervalMs;
      if (wait > 0) await sleep(wait);
      return read();
    };
  }

  async function licensePassSet(tenantId, licenseIds) {
    try { return await store.licensePassLicenseIds({ tenantId, licenseIds }); } catch { return null; }
  }

  async function claimMap(tenantId, licenseIds) {
    try {
      const result = await claimStatuses.read({ tenantId, licenseIds });
      return result instanceof Map ? result : new Map();
    } catch { return new Map(); }
  }

  /**
   * Reads one license live and returns every reason it must not be revoked.
   * `boundRef` is set during execute: the lease must still be the one the
   * confirm token was issued for.
   */
  async function inspect({ session, identities, licenseId, tenantId, refKey, passIds, claims, win, paced, boundRef = null }) {
    const reasons = [];
    const identity = identities.find(row => row?.id === licenseId) ?? null;
    if (!identity) return { reasons: ["not_found"], view: { license_id: licenseId, lease_ref: null, lease_code_masked: null } };
    let failed = false;
    const guarded = async read => {
      try { return await paced(read); } catch (error) {
        if (isRateLimit(error)) throw new Stop("rate_limited", Math.max(1_000, Number(error.retryAfterMs) || 0));
        if (error?.status === 401) throw new Stop("session_unavailable");
        failed = true;
        return undefined;
      }
    };
    const rows = await guarded(() => liveData.readAuthenticatedSource(session, "licenses.list", undefined, { licenseId }));
    const row = Array.isArray(rows) && rows.length === 1 && rows[0]?.id === licenseId ? rows[0] : null;
    const leaseRead = await guarded(() => liveData.readAuthenticatedSource(session, "lease.id-by-license", undefined, { licenseId }));
    const lease = leaseRead && typeof leaseRead === "object" && !Array.isArray(leaseRead) ? leaseRead : null;
    const historyRows = await guarded(() => liveData.readLicenseDailyHistory(session, { licenseId, startDate: win.since, endDate: win.until, verifiedMembership: identities }));
    const history = Array.isArray(historyRows) ? summarizeUptime(historyRows, { since: win.since, until: win.until, includeDaily: false }) : null;
    if (row === null && !failed) failed = true;

    const leaseCode = nullableString(lease?.leaseCode) ?? nullableString(row?.leaseId);
    const leaseRef = leaseRefFor(refKey, tenantId, leaseCode);
    const leaseEndMs = Date.parse(lease?.endAt ?? "");
    const checkinRaw = nullableString(row?.validationLastSuccessAt);
    const checkinMs = checkinRaw === null ? null : Date.parse(checkinRaw);
    const checkinUnparseable = checkinRaw !== null && !Number.isFinite(checkinMs);
    const view = {
      license_id: licenseId,
      lease_ref: leaseRef,
      lease_code_masked: maskLeaseCode(leaseCode),
      lessee: { user_id: nullableString(row?.leaseUserId) },
      lease_start: leaseStartOf(row, lease),
      lease_end: nullableString(lease?.endAt) ?? nullableString(row?.leaseTo),
      last_checkin: { at: checkinUnparseable || checkinMs === null ? null : new Date(checkinMs).toISOString() },
      uptime: history === null ? null : {
        window_start: history.window_start, window_end: history.window_end, days_requested: history.days_requested,
        days_with_positive_uptime: history.days_with_positive_uptime, days_zero: history.days_zero, days_unknown: history.days_unknown,
      },
    };

    if (leaseRead !== undefined && lease === null) {
      // No current lease. During execute the token proves it was leased at
      // dry run, so this is an end that already happened.
      return { reasons: [boundRef ? "already_ended" : "not_leased"], view };
    }
    if (lease !== null && Number.isFinite(leaseEndMs) && leaseEndMs <= now()) return { reasons: ["already_ended"], view };
    if (identity.isLeased !== true) reasons.push("not_leased");
    if (failed || leaseRef === null) reasons.push("upstream_error");
    if (passIds === null) reasons.push("license_pass_status_unknown");
    else if (passIds.has(licenseId)) reasons.push("license_pass_lease");
    const claimReason = claimHoldReason(claims.get(licenseId));
    if (claimReason) reasons.push(claimReason);
    if (boundRef && leaseRef !== null && leaseRef !== boundRef) reasons.push("lease_changed");
    // The stale rule is the stale report's (`classifyStale`), so the report's
    // `stale_candidate` and this dry run agree.
    const stale = classifyStale({
      inventoryAvailable: row !== null, lastCheckinMs: checkinUnparseable ? null : checkinMs, checkinUnparseable, history,
      cutoffMs: win.cutoffMs, leaseStartMs: Date.parse(view.lease_start ?? ""),
    });
    const has = code => stale.stale_reasons.includes(code);
    if (has("lease_start_unknown")) reasons.push("lease_start_unknown");
    if (has("lease_start_after_cutoff")) reasons.push("lease_too_recent");
    if (has("checkin_after_cutoff")) reasons.push("recent_checkin");
    if (has("positive_uptime_observed")) reasons.push("recent_uptime");
    // Missing or unknown uptime days count as no uptime. This code is left
    // only for an evidence read that failed or returned an unparseable value.
    const staleHolds = ["lease_start_unknown", "lease_too_recent", "recent_checkin", "recent_uptime"].filter(code => reasons.includes(code));
    if (!stale.stale_candidate && (staleHolds.length === 0 || (stale.stale_confidence === "insufficient" && !has("checkin_after_cutoff") && !has("positive_uptime_observed")))) {
      // Never release a lease the stale rule did not mark as a candidate.
      reasons.push("stale_evidence_insufficient");
    }
    return { reasons, view };
  }

  function skippedView(view, reasons) {
    return { license_id: view.license_id, lease_ref: view.lease_ref, lease_code_masked: view.lease_code_masked, reason: reasons[0], reasons };
  }

  async function readIdentities(session, paced) {
    let identities;
    try { identities = await paced(() => liveData.readAuthenticatedSource(session, "licenses.ids")); } catch (error) {
      if (isRateLimit(error)) throw new ProviderError("GROK_STALE_REVOKE_RATE_LIMITED", 429);
      throw error;
    }
    if (!Array.isArray(identities)) throw new ProviderError("PROVIDER_SCHEMA_INVALID", 502);
    return identities;
  }

  async function dryRun({ tenantId, licenseIds }) {
    const { refKey, tokenKey } = assertTenant(tenantId);
    const startedAt = now();
    const win = window(startedAt);
    // The CCV lookup never rejects (failures come back as an empty map), so it
    // can overlap the provider reads instead of adding its latency.
    const claimsPending = claimMap(tenantId, licenseIds);
    const session = await sessionFor(tenantId);
    const paced = pacer();
    const identities = await readIdentities(session, paced);
    const passIds = await licensePassSet(tenantId, licenseIds);
    const claims = await claimsPending;
    const wouldRevoke = [];
    const skipped = [];
    let stop = null;
    for (const licenseId of licenseIds) {
      if (stop) { skipped.push({ license_id: licenseId, lease_ref: null, lease_code_masked: null, reason: "upstream_error", reasons: ["upstream_error"] }); continue; }
      try {
        const { reasons, view } = await inspect({ session, identities, licenseId, tenantId, refKey, passIds, claims, win, paced });
        if (reasons.length === 0) wouldRevoke.push(view);
        else skipped.push(skippedView(view, reasons));
      } catch (error) {
        if (!(error instanceof Stop)) throw error;
        stop = error;
        skipped.push({ license_id: licenseId, lease_ref: null, lease_code_masked: null, reason: "upstream_error", reasons: ["upstream_error"] });
      }
    }
    const pairs = wouldRevoke.map(item => [item.license_id, item.lease_ref]);
    const issued = pairs.length > 0 ? issueStaleRevokeToken({ key: tokenKey, tenantId, pairs, nowMs: now() }) : null;
    return {
      ok: true,
      mode: "dry_run",
      generated_at: new Date(startedAt).toISOString(),
      cutoff: new Date(win.cutoffMs).toISOString(),
      window_days: GROK_STALE_REPORT_WINDOW_DAYS,
      claim_status_source: claimStatuses.source ?? "unavailable",
      would_revoke: wouldRevoke,
      skipped,
      confirm_token: issued?.token ?? null,
      confirm_expires_at: issued ? new Date(issued.expiresMs).toISOString() : null,
      execute_enabled: revokeConfig.executeEnabled === true,
      rate_limited: stop?.reason === "rate_limited",
      retry_after_ms: stop?.retryAfterMs ?? 0,
      partial_reason: stop?.reason ?? null,
    };
  }

  async function execute({ tenantId, confirmToken, licenseIds }) {
    const { refKey, tokenKey } = assertTenant(tenantId);
    if (revokeConfig.executeEnabled !== true) throw new ProviderError("GROK_STALE_REVOKE_FEATURE_DISABLED", 403);
    const command = getLeaseWriteCommand("licenses.end-lease");
    if (revokeConfig.liveMutations !== true || command?.liveAccepted !== true || typeof request !== "function") {
      throw new ProviderError("GROK_STALE_REVOKE_WRITES_DISABLED", 503);
    }
    const startedAt = now();
    const token = verifyStaleRevokeToken({ key: tokenKey, tenantId, token: confirmToken, nowMs: startedAt });
    const boundIds = token.pairs.map(([id]) => id).sort();
    if (boundIds.length !== licenseIds.length || boundIds.some((id, index) => id !== licenseIds[index])) {
      throw new ProviderError("GROK_STALE_REVOKE_SET_MISMATCH", 409);
    }
    const boundRefs = new Map(token.pairs);
    const session = await sessionFor(tenantId);
    const stamp = () => new Date(now()).toISOString();

    let claimed;
    try {
      claimed = await store.claimBatch({ tokenDigest: token.tokenDigest, tenantId, setDigest: token.setDigest, licenseCount: licenseIds.length, at: stamp() });
    } catch { throw new ProviderError("GROK_STALE_REVOKE_AUDIT_UNAVAILABLE", 503); }
    if (claimed !== true) throw new ProviderError("GROK_STALE_REVOKE_TOKEN_REPLAYED", 409);

    const win = window(startedAt);
    const paced = pacer();
    const results = [];
    let stop = null;
    let lastEndAt = null;
    let identities = null;
    try { identities = await readIdentities(session, paced); } catch (error) {
      stop = new Stop(isRateLimit(error) || error?.code === "GROK_STALE_REVOKE_RATE_LIMITED" ? "rate_limited" : "upstream_error", isRateLimit(error) ? 1_000 : 0);
    }

    const record = async row => {
      try { if (await store.recordAttempt({ attemptId: randomUUID(), tokenDigest: token.tokenDigest, tenantId, at: stamp(), ...row }) !== true) throw new Error("conflict"); }
      catch { throw new Stop("audit_unavailable"); }
    };

    for (const licenseId of licenseIds) {
      const boundRef = boundRefs.get(licenseId);
      if (stop) {
        const reason = stop.reason === "audit_unavailable" ? "audit_unavailable" : "upstream_error";
        results.push({ license_id: licenseId, lease_ref: boundRef, status: "not_attempted", reason });
        if (stop.reason !== "audit_unavailable") {
          try { await store.recordAttempt({ attemptId: randomUUID(), tokenDigest: token.tokenDigest, tenantId, licenseId, leaseRef: boundRef, state: "not_attempted", reason, at: stamp() }); } catch { /* the batch row already proves the token is spent */ }
        }
        continue;
      }
      try {
        // Re-check every rule live, immediately before this license's write.
        const passIds = await licensePassSet(tenantId, [licenseId]);
        const claims = await claimMap(tenantId, [licenseId]);
        const { reasons, view } = await inspect({ session, identities, licenseId, tenantId, refKey, passIds, claims, win, paced, boundRef });
        if (reasons.length > 0) {
          const status = reasons[0] === "already_ended" ? "already_ended" : "skipped";
          await record({ licenseId, leaseRef: view.lease_ref, state: status, reason: reasons[0] });
          results.push({ license_id: licenseId, lease_ref: view.lease_ref, status, reason: reasons[0], reasons });
          audit(tenantId, { status, reason: reasons[0] });
          continue;
        }
        const attemptId = randomUUID();
        let inserted;
        try {
          inserted = await store.recordAttempt({ attemptId, tokenDigest: token.tokenDigest, tenantId, licenseId, leaseRef: boundRef, state: "dispatching", reason: null, at: stamp() });
        } catch { throw new Stop("audit_unavailable"); }
        if (inserted !== true) {
          // A previous batch dispatched this lease and has not been reconciled
          // as failed. Never send a second end for it.
          await record({ licenseId, leaseRef: boundRef, state: "skipped", reason: "prior_attempt_unresolved" });
          results.push({ license_id: licenseId, lease_ref: boundRef, status: "skipped", reason: "prior_attempt_unresolved", reasons: ["prior_attempt_unresolved"] });
          continue;
        }
        if (lastEndAt !== null) {
          const wait = lastEndAt + endLeaseIntervalMs - now();
          if (wait > 0) await sleep(wait);
        }
        lastEndAt = now();
        let requestError = null;
        try {
          await request(command.path, { method: command.method, accessToken: session.accessToken, timeoutMs: 2500, requireStatus200: true, body: { licenseId } });
        } catch (error) { requestError = error; }
        let status;
        let reason = null;
        try {
          const after = await paced(() => liveData.readLicensePassLease(session, licenseId, { timeoutMs: 2500, requireJsonBody: true, requireLiteralNull: true }));
          if (after === null) status = "revoked";
          else if (requestError && leaseRefFor(refKey, tenantId, nullableString(after?.leaseCode)) === boundRef) { status = "failed"; reason = "provider_error"; }
          else { status = "unconfirmed"; reason = "lease_still_present"; }
        } catch {
          status = "unconfirmed";
          reason = "readback_failed";
        }
        let finished = false;
        try { finished = await store.finishAttempt({ attemptId, state: status, reason, at: stamp() }); } catch { finished = false; }
        results.push({ license_id: licenseId, lease_ref: boundRef, status, reason, ...(finished ? {} : { audit: "dispatching_row_unfinished" }) });
        audit(tenantId, { status, reason });
        if (!finished) stop = new Stop("audit_unavailable");
        else if (isRateLimit(requestError)) stop = new Stop("rate_limited", Math.max(1_000, Number(requestError.retryAfterMs) || 0));
      } catch (error) {
        if (!(error instanceof Stop)) throw error;
        stop = error;
        const reason = error.reason === "audit_unavailable" ? "audit_unavailable" : "upstream_error";
        results.push({ license_id: licenseId, lease_ref: boundRef, status: "not_attempted", reason });
      }
    }
    try { await store.finishBatch({ tokenDigest: token.tokenDigest, at: stamp() }); } catch { /* attempt rows are the record */ }
    const summary = Object.fromEntries(["revoked", "unconfirmed", "failed", "already_ended", "skipped", "not_attempted"]
      .map(status => [status, results.filter(result => result.status === status).length]));
    return {
      ok: true,
      mode: "execute",
      executed_at: new Date(startedAt).toISOString(),
      claim_status_source: claimStatuses.source ?? "unavailable",
      results,
      summary,
      rate_limited: stop?.reason === "rate_limited",
      retry_after_ms: stop?.retryAfterMs ?? 0,
      partial_reason: stop?.reason ?? null,
    };
  }

  return Object.freeze({ dryRun, execute });
}
