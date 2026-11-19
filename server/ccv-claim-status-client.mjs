import { createHmac } from "node:crypto";

/**
 * Client for CCV's signed, read-only early-match claim-status endpoint
 * (CCV repo: docs/nodehub-claim-status.md). Used by the Grok stale-lease
 * revoke to hold leases that have, or may have, early-match claims.
 *
 * Fail closed: without the secret, or on any transport, status, schema, or
 * freshness problem, the affected licenses get no answer and are held as
 * `claim_status_unknown`. Only `none` and `rejected_only` release a lease.
 */
export const CCV_CLAIM_STATUS_DEFAULT_BASE_URL = "https://unetwork.crowncapitalventures.us";
export const CCV_CLAIM_STATUS_PATH = "/api/integrations/nodehub/early-match-claim-status";
export const CCV_BULK_CLAIM_STATUS_PATH = `${CCV_CLAIM_STATUS_PATH}/bulk`;
export const CCV_CLAIM_STATUS_SECRET_ENV = "CCV_NODEHUB_CLAIM_STATUS_SECRET";
export const CCV_CLAIM_STATUS_BASE_URL_ENV = "CCV_CLAIM_STATUS_BASE_URL";
export const CCV_CLAIM_STATUS_BATCH = 10;
// CCV's production answer for a 10-id batch measured p50 3.0 s, p90 3.8 s,
// max 5.7 s (Nov 18, 2026). At 3 s most batches were aborted and every lease
// in them held as claim_status_unknown.
export const CCV_CLAIM_STATUS_TIMEOUT_MS = 10_000;
export const CCV_CLAIM_STATUS_MAX_RESPONSE_BYTES = 4096;
const MAX_AS_OF_SKEW_MS = 5 * 60_000;
const MIN_SECRET_LENGTH = 32;
export const CCV_CLAIM_STATUSES = Object.freeze(["none", "rejected_only", "paid_or_qualified", "open", "needs_review", "unknown"]);

/** `HMAC-SHA256(secret, "<timestamp>.<METHOD>.<path>.<raw body>")`, lowercase hex. Same as CCV's verifier. */
export function signCcvClaimStatusRequest(secret, timestamp, method, path, rawBody) {
  return createHmac("sha256", secret).update(`${timestamp}.${String(method).toUpperCase()}.${path}.${rawBody}`, "utf8").digest("hex");
}

function baseUrlFrom(value) {
  if (typeof value !== "string" || !value.trim()) return CCV_CLAIM_STATUS_DEFAULT_BASE_URL;
  try {
    const url = new URL(value.trim());
    // A bare https origin only; anything else falls back to no client at all.
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) return null;
    return url.origin;
  } catch { return null; }
}

async function readBounded(response, maxBytes) {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); return null; }
      text += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
  return text + decoder.decode();
}

/**
 * Returns a resolver `{ source, read({ licenseIds }) → Map<licenseId, status> }`.
 * A license missing from the map is held as `claim_status_unknown`.
 */
export function createCcvClaimStatusResolver({ env = {}, fetchImpl = globalThis.fetch, now = Date.now, timeoutMs = CCV_CLAIM_STATUS_TIMEOUT_MS, bulk = false } = {}) {
  const secret = typeof env[CCV_CLAIM_STATUS_SECRET_ENV] === "string" ? env[CCV_CLAIM_STATUS_SECRET_ENV].trim() : "";
  const origin = baseUrlFrom(env[CCV_CLAIM_STATUS_BASE_URL_ENV]);
  if (secret.length < MIN_SECRET_LENGTH || origin === null || typeof fetchImpl !== "function") {
    return Object.freeze({ source: "unavailable", async read() { return new Map(); } });
  }
  const path = bulk ? CCV_BULK_CLAIM_STATUS_PATH : CCV_CLAIM_STATUS_PATH;
  const url = `${origin}${path}`;
  const batchSize = bulk ? 100 : CCV_CLAIM_STATUS_BATCH;

  async function readBatch(ids) {
    const body = JSON.stringify({ license_ids: ids });
    const timestamp = String(now());
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "x-ccv-claim-status-timestamp": timestamp,
          "x-ccv-claim-status-signature": signCcvClaimStatusRequest(secret, timestamp, "POST", path, body),
        },
        body, redirect: "manual", credentials: "omit", cache: "no-store", signal: controller.signal,
      });
      if (response.status !== 200) return new Map();
      const text = await readBounded(response, bulk ? 24_000 : CCV_CLAIM_STATUS_MAX_RESPONSE_BYTES);
      if (text === null) return new Map();
      const parsed = JSON.parse(text);
      const asOf = Date.parse(parsed?.as_of ?? "");
      if (parsed?.version !== 1 || !Array.isArray(parsed.results) || !Number.isFinite(asOf) || Math.abs(now() - asOf) > MAX_AS_OF_SKEW_MS) return new Map();
      const wanted = new Set(ids);
      const seen = new Map();
      for (const result of parsed.results) {
        const id = result?.license_id;
        if (bulk && (!wanted.has(id) || seen.has(id) || !CCV_CLAIM_STATUSES.includes(result.claim_status)
          || !Number.isSafeInteger(result.claim_count) || result.claim_count < 0
          || (result.claim_status === "none" && result.claim_count !== 0)
          || (result.claim_status !== "none" && result.claim_status !== "unknown" && result.claim_count === 0))) return new Map();
        if (typeof id !== "string" || !wanted.has(id)) continue;
        // A duplicate entry is contradictory: drop the license to unknown.
        if (seen.has(id)) { seen.set(id, "unknown"); continue; }
        seen.set(id, CCV_CLAIM_STATUSES.includes(result.claim_status) ? result.claim_status : "unknown");
      }
      if (bulk && seen.size !== wanted.size) return new Map();
      return seen;
    } catch { return new Map(); }
    finally { clearTimeout(timer); controller.abort(); }
  }

  return Object.freeze({
    source: "ccv",
    async read({ licenseIds }) {
      const ids = [...new Set(Array.isArray(licenseIds) ? licenseIds : [])];
      if (bulk && ids.length > batchSize) return new Map();
      const out = new Map();
      for (let index = 0; index < ids.length; index += batchSize) {
        for (const [id, status] of await readBatch(ids.slice(index, index + batchSize))) out.set(id, status);
      }
      return out;
    },
  });
}
