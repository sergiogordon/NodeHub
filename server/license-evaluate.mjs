import { createHash } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";

/**
 * Bounded license-holder evaluation.
 *
 * The provider's `license_holder_last_seen` reports where a leased license is
 * being served from and whether the holder is on a proxy. U-Dash exposes it as
 * "Evaluate", runs it only for licenses that are both leased and bound, and
 * allows two checks per license per rolling day.
 *
 * This adapter is a read, so it can be enabled without the write gate a
 * mutation needs. It is still bounded in three ways: one attempt per license
 * (no retry, because a provider-reported quota is spent by guessing), a local
 * window that refuses a third check inside the provider's window instead of
 * discovering the limit by hitting it, and a concurrency cap so a selection of
 * twenty-five licenses cannot become twenty-five simultaneous requests.
 *
 * The holder address is not promoted into the dashboard contract. The console
 * needs two facts to be useful - whether the holder is on a proxy, and whether
 * one holder is serving several licenses - and both survive as a boolean and a
 * truncated SHA-256 fingerprint. A reversible address is a follow-up decision,
 * not a default this adapter makes.
 */

export const LICENSE_EVALUATE_ROUTE = "/api/licenses/evaluate";

export const LICENSE_EVALUATE_SOURCE = Object.freeze({
  id: "license.holder-last-seen",
  origin: "api",
  path: "/functions/v1/license_holder_last_seen",
  method: "POST",
  readOnly: true,
  /** The provider's published limit: two checks per license per rolling day. */
  maxPerWindow: 2,
  windowMs: 86_400_000,
});

export const EVALUATE_STATES = Object.freeze(["ok", "rate_limited", "unavailable", "skipped"]);
export const MAX_EVALUATE_LICENSES = 25;
export const EVALUATE_CONCURRENCY = 4;
const FINGERPRINT_LENGTH = 12;
const LICENSE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const RATE_LIMIT_CODE = /RATE[_ ]?LIMIT/i;

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function firstString(source, keys) {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

function firstBoolean(source, keys) {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "boolean") return value;
  }
  return null;
}

function holderFingerprint(holder) {
  if (typeof holder !== "string" || holder.length === 0) return null;
  return createHash("sha256").update(holder).digest("hex").slice(0, FINGERPRINT_LENGTH);
}

/**
 * True when the provider answered with its "too many checks" signal rather than
 * a holder record. The exact payload was not captured, so the code, a boolean
 * flag, and a bare string are all accepted as the same outcome.
 */
export function isRateLimitedPayload(payload) {
  if (typeof payload === "string") return payload.toLowerCase().includes("rate_limited") || RATE_LIMIT_CODE.test(payload);
  if (record(payload)) {
    if (payload.rateLimited === true || payload.rate_limited === true) return true;
    if (typeof payload.error === "string" && (payload.error === "rate_limited" || RATE_LIMIT_CODE.test(payload.error))) return true;
    if (typeof payload.code === "string" && RATE_LIMIT_CODE.test(payload.code)) return true;
    if (typeof payload.message === "string" && RATE_LIMIT_CODE.test(payload.message)) return true;
  }
  return false;
}

function unwrapRecord(payload) {
  if (Array.isArray(payload)) return record(payload[0]) ? payload[0] : null;
  if (!record(payload)) return null;
  if (Array.isArray(payload.data)) return record(payload.data[0]) ? payload.data[0] : null;
  if (record(payload.data)) return payload.data;
  // Some provider shapes nest the holder record one level down, so prefer it
  // when it carries the fields this adapter reads.
  if (record(payload.holder) && (Object.hasOwn(payload.holder, "ip") || Object.hasOwn(payload.holder, "address"))) return payload.holder;
  return payload;
}

function isoOrNull(value) {
  if (typeof value !== "string") return null;
  return Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

/**
 * One provider answer reduced to a bounded outcome. An unrecognised payload is
 * `unavailable`, never a fabricated holder fact.
 */
export function normalizeEvaluateOutcome(licenseId, payload) {
  if (isRateLimitedPayload(payload)) return Object.freeze({ licenseId, state: "rate_limited", onProxy: null, holderFingerprint: null, lastSeenAt: null, source: "provider" });
  const entry = unwrapRecord(payload);
  if (!entry) return Object.freeze({ licenseId, state: "unavailable", onProxy: null, holderFingerprint: null, lastSeenAt: null, source: "provider" });
  const holder = firstString(entry, ["holder", "holderAddress", "holderIp", "ip", "address"]);
  const onProxy = firstBoolean(entry, ["onProxy", "isProxy", "proxy", "usingProxy", "onVpn"]);
  const lastSeenAt = isoOrNull(firstString(entry, ["lastSeen", "lastSeenAt", "seenAt", "lastSeenTime", "updatedAt"]));
  if (holder === null && onProxy === null && lastSeenAt === null) return Object.freeze({ licenseId, state: "unavailable", onProxy: null, holderFingerprint: null, lastSeenAt: null, source: "provider" });
  return Object.freeze({ licenseId, state: "ok", onProxy, holderFingerprint: holderFingerprint(holder), lastSeenAt, source: "provider" });
}

export function normalizeEvaluateLicenseIds(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_EVALUATE_LICENSES) throw new ProviderError("EVALUATE_REQUEST_INVALID", 400);
  const unique = [];
  const seen = new Set();
  for (const entry of value) {
    if (typeof entry !== "string" || !LICENSE_ID.test(entry)) throw new ProviderError("EVALUATE_REQUEST_INVALID", 400);
    if (seen.has(entry)) continue;
    seen.add(entry);
    unique.push(entry);
  }
  return unique;
}

/**
 * U-Dash's rule, applied server-side from provider-reported facts: only a
 * license the provider reports as leased and bound may be evaluated.
 */
export function isEvaluateEligibleRow(row) {
  return row?.isLeased === true && row?.isBound === true;
}

/** One attempt per license, concurrency-capped, never retried. */
export async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

export function createLicenseEvaluator({ sessions, readOwnedLicense, request, now = Date.now, concurrency = EVALUATE_CONCURRENCY, maxPerWindow = LICENSE_EVALUATE_SOURCE.maxPerWindow, windowMs = LICENSE_EVALUATE_SOURCE.windowMs } = {}) {
  /** licenseId -> array of check timestamps inside the rolling window. */
  const usage = new Map();

  function consume(licenseId) {
    const at = now();
    const cutoff = at - windowMs;
    const recent = (usage.get(licenseId) ?? []).filter(timestamp => timestamp > cutoff);
    if (recent.length >= maxPerWindow) {
      usage.set(licenseId, recent);
      return false;
    }
    recent.push(at);
    usage.set(licenseId, recent);
    return true;
  }

  async function evaluate(session, licenseId) {
    // The local window refuses a third check instead of spending it against the
    // provider limit; the outcome is the same shape the provider returns.
    if (!consume(licenseId)) return Object.freeze({ licenseId, state: "rate_limited", onProxy: null, holderFingerprint: null, lastSeenAt: null, source: "local" });
    try {
      const payload = await request(LICENSE_EVALUATE_SOURCE.path, { method: LICENSE_EVALUATE_SOURCE.method, accessToken: session.accessToken, body: { licenseId } });
      return normalizeEvaluateOutcome(licenseId, payload);
    } catch (error) {
      if (error instanceof ProviderError && RATE_LIMIT_CODE.test(error.code ?? "")) return Object.freeze({ licenseId, state: "rate_limited", onProxy: null, holderFingerprint: null, lastSeenAt: null, source: "provider" });
      return Object.freeze({ licenseId, state: "unavailable", onProxy: null, holderFingerprint: null, lastSeenAt: null, source: "provider" });
    }
  }

  return {
    async run(context, body) {
      const session = await sessions.requireSession(context);
      if (!record(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, "licenseIds")) throw new ProviderError("EVALUATE_REQUEST_INVALID", 400);
      const licenseIds = normalizeEvaluateLicenseIds(body.licenseIds);
      // Ownership and the leased/bound gate come from the session's own rows, so
      // a client cannot ask the console to probe someone else's license.
      const outcomes = await mapWithConcurrency(licenseIds, concurrency, async licenseId => {
        const row = await readOwnedLicense(session, { licenseId });
        if (!isEvaluateEligibleRow(row)) return Object.freeze({ licenseId: row.id, state: "skipped", onProxy: null, holderFingerprint: null, lastSeenAt: null, source: "gate" });
        return evaluate(session, row.id);
      });
      return { outcomes, checkedAt: new Date(now()).toISOString(), perLicenseLimit: maxPerWindow };
    },
  };
}
