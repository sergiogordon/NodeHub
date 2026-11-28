/**
 * The audit boundary.
 *
 * `audit_events` is the security and commercial trail: who signed in, who was
 * refused, what a subscription did, and how much metered work an account used.
 * That makes it the one table where the *shape* of a row is a security property
 * rather than a storage detail, so the rules live here, in one place, and every
 * adapter calls them:
 *
 *   1. Only the event types in `AUDIT_EVENT_TYPES` exist. An unknown type is
 *      refused instead of stored, so a typo cannot invent an event nobody
 *      queries for.
 *   2. Metadata is an allowlisted set of short scalars per event type. Unknown
 *      keys are dropped rather than stored, which is what makes "no token, no
 *      signature, no key, no request body" a property of the code instead of a
 *      property of every call site.
 *   3. A value that looks like a credential is refused even in an allowlisted
 *      field, so a caller who passes a signature as a failure reason gets no
 *      reason recorded rather than a signature in the table.
 *   4. The account scope is either a real `acct_…` id or absent. An event that
 *      precedes tenant binding (a failed sign-in, for example) has no account to
 *      name, and a wrong string is not promoted into the column.
 *
 * This module is deliberately free of Node builtins: `server/bff.mjs` runs it in
 * a Cloudflare Worker, and `server/storage/d1-audit-store.mjs` imports the same
 * normalizer rather than keeping a second set of rules that could drift, the way
 * `server/storage/d1-tenant-store.mjs` imports the tenant directory's.
 *
 * The last rule is the one that changes how the boundary is used: **an audit
 * write may never fail the request it describes.** Observability is not state
 * the response depends on, and a full audit table must not be able to turn a
 * successful sign-in into a 500. `record()` therefore never throws: a refused
 * event, a dropped field and a failed write are counted and reported as a
 * structured log line, and the request continues with its real result.
 */

/**
 * Every event type this deployment writes, and the metadata fields each one is
 * allowed to carry. Frozen and exported so the tests, the adapters and this
 * file's documentation can be read against one list.
 *
 * All events this deployment writes are here, and each one is written by the code
 * path that owns the fact rather than by a caller that can only guess at it:
 * `server/bff.mjs` writes the eight request events, `server/wallet-session.mjs`
 * writes `session_refreshed` when a rotation lands and `session_refresh_failed` when a hard upstream refresh is refused, and
 * `server/fleet-scan-service.mjs` writes `fleet_scan_started` and
 * `fleet_scan_completed` as a scan job starts and reaches a terminal state.
 */
export const AUDIT_METADATA_FIELDS = Object.freeze({
  account_created: Object.freeze(["planId"]),
  account_settings_saved: Object.freeze(["state"]),
  login_success: Object.freeze(["chainId", "origin", "planId"]),
  login_failed: Object.freeze(["reason"]),
  // The refresh path re-validates the relying origin against the session's own
  // before it rotates anything, so the origin is attested rather than copied
  // from the caller. The account is the same session's tenant.
  session_refreshed: Object.freeze(["origin"]),
  // Hard refresh failures name only a stable enum code. Never the upstream
  // body, refresh token, or access token.
  session_refresh_failed: Object.freeze(["origin", "errorCode"]),
  logout: Object.freeze(["upstreamRevoked"]),
  subscription_changed: Object.freeze(["eventId", "planId", "status"]),
  // A scan's status and elapsed time, never its payload, a license id or an
  // upstream message: the job record already keeps the bounded summary and the
  // route's own response is where rows live.
  fleet_scan_started: Object.freeze(["status"]),
  fleet_scan_completed: Object.freeze(["status", "durationMs"]),
  // NodeHub agent: what kind of action and how it ended. Never the text, the
  // recipient, the license or the conversation.
  agent_session_started: Object.freeze(["state"]),
  agent_action_prepared: Object.freeze(["action", "state"]),
  agent_action_decided: Object.freeze(["action", "state"]),
  agent_action_finished: Object.freeze(["action", "state", "reason"]),
  agent_lease_review: Object.freeze(["state", "reason", "quantity"]),
  agent_lease_batch: Object.freeze(["state", "reason", "quantity"]),
  agent_lease_revoke: Object.freeze(["state", "reason"]),
  message_assist_used: Object.freeze(["route", "quantity"]),
  // AI cap denials name only the bounded route purpose and stable error code;
  // prompt text, idempotency keys and provider credentials never enter audit.
  ai_run_denied: Object.freeze(["purpose", "reason"]),
  message_scan_started: Object.freeze(["state"]),
  message_scan_discovered: Object.freeze(["state", "quantity"]),
  message_scan_completed: Object.freeze(["state"]),
  billing_event_processed: Object.freeze(["eventId", "state"]),
  billing_webhook_rejected: Object.freeze(["reason"]),
  billing_action: Object.freeze(["action", "state", "reason"]),
  authorization_denied: Object.freeze(["capability", "reason"]),
  license_pass_published: Object.freeze(["state"]),
  license_pass_widget_credentials_updated: Object.freeze(["action"]),
  license_pass_pool_updated: Object.freeze(["route", "quantity"]),
  license_pass_ready_limit_updated: Object.freeze(["route", "quantity"]),
  license_pass_generation_refused: Object.freeze(["reason"]),
  license_pass_generation_completed: Object.freeze(["state"]),
  license_pass_claimed: Object.freeze(["state"]),
  // Admin-confirmed revoke settled by provider readback and one D1 batch. The
  // reason is the fixed enum code; no license id, email, key or lease code.
  license_pass_revoked: Object.freeze(["state", "reason"]),
  // Owner revoke settled by readback. No license id and no lease code: both
  // can carry a holder secret, and the pool row is the place the license lives.
  lease_revoke_verified: Object.freeze(["state", "quantity"]),
  ulo_reply_poll_started: Object.freeze(["state"]),
  ulo_reply_poll_completed: Object.freeze(["state", "quantity", "reason"]),
  ulo_reply_poll_skipped: Object.freeze(["reason"]),
  ulo_reply_message_skipped: Object.freeze(["reason", "conversationId"]),
  ulo_reply_draft_queued: Object.freeze(["state", "conversationId"]),
  ulo_reply_manual_compose_queued: Object.freeze(["state", "quantity"]),
  ulo_reply_resolve_completed: Object.freeze(["state", "reason"]),
  // correlationId is the opaque per-approval ID shared by the approval and the
  // send entries it leads to; it is random and identifies no tenant or message.
  ulo_reply_draft_approved: Object.freeze(["state", "reason", "correlationId"]),
  ulo_reply_draft_rejected: Object.freeze(["state"]),
  ulo_reply_send_verified: Object.freeze(["state", "reason", "correlationId"]),
  ulo_reply_send_failed: Object.freeze(["reason", "correlationId"]),
  grok_broadcast_draft_created: Object.freeze(["state", "quantity"]),
  grok_broadcast_send_progress: Object.freeze(["state", "quantity"]),
  grok_broadcast_send_completed: Object.freeze(["state", "quantity"]),
  grok_broadcast_mass_audience_verified: Object.freeze(["state", "quantity"]),
  grok_broadcast_mass_audience_mismatch: Object.freeze(["state", "quantity"]),
  // Signed Grok lease extension. Duration and outcome only: the license id
  // and the old and new expiry live in grok_lease_extend_requests, not here.
  grok_lease_extended: Object.freeze(["state", "durationMonths"]),
});

export const AUDIT_EVENT_TYPES = Object.freeze(Object.keys(AUDIT_METADATA_FIELDS));

/**
 * A row's `metadata` column is bounded, and so is the work of deciding that it
 * is: a caller cannot make this boundary inspect an unbounded object.
 */
export const MAX_METADATA_BYTES = 2048;
const MAX_METADATA_KEYS = 32;

export class AuditEventError extends Error {
  constructor(code = "AUDIT_EVENT_INVALID") {
    super(code);
    this.name = "AuditEventError";
    this.code = code;
  }
}

function invalid(code) {
  return new AuditEventError(code);
}

const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,255}$/;
const PLAN_ID = /^[a-z][a-z0-9_-]{1,31}$/;
/**
 * Upper bound on a recorded elapsed time. A batched fleet scan is documented to
 * run for roughly two minutes, so a value beyond a day is not a scan duration; a
 * job that somehow reports one has its duration dropped rather than stored.
 */
const MAX_DURATION_MS = 24 * 60 * 60 * 1000;

/**
 * The second guard behind the field allowlist. A short code or identifier field
 * is exactly where a caller could smuggle a value out of the wrong object — an
 * error message that quotes a token, a provider id that is really a signature —
 * so the shapes that are credentials by construction are refused outright.
 */
const CREDENTIAL_SHAPES = Object.freeze([
  // A wallet address. The full address is identity rather than a secret, and it
  // is still deliberately kept out of the trail: it belongs in `accounts`.
  /^0x[0-9a-fA-F]{40}$/,
  // A signature, or a 32-byte key.
  /^0x[0-9a-fA-F]{64,}$/,
  // A bare hash or key: 64 hex characters with no prefix is what a raw key, a
  // SHA-256 digest and a 32-byte secret all look like.
  /^[0-9a-fA-F]{64,}$/,
  // A JWT, or any other `eyJ`-prefixed base64url triple.
  /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/,
]);

function boundedText(value, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) return null;
  if (CREDENTIAL_SHAPES.some(shape => shape.test(value))) return null;
  return value;
}

const KINDS = Object.freeze({
  code: value => boundedText(value, CODE),
  identifier: value => boundedText(value, IDENTIFIER),
  plan: value => boundedText(value, PLAN_ID),
  flag: value => (typeof value === "boolean" ? value : null),
  count: value => (Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000 ? value : null),
  chain: value => (Number.isSafeInteger(value) && value > 0 && value < 2 ** 32 ? value : null),
  duration: value => (Number.isSafeInteger(value) && value >= 0 && value <= MAX_DURATION_MS ? value : null),
  origin: value => {
    if (typeof value !== "string" || value.length === 0 || value.length > 200) return null;
    let parsed;
    try { parsed = new URL(value); } catch { return null; }
    // `origin === value` is what keeps a full URL — and therefore a query string
    // someone might have put a token in — out of the column.
    return ["http:", "https:"].includes(parsed.protocol) && parsed.origin === value ? value : null;
  },
});

const FIELD_KINDS = Object.freeze({
  planId: "plan",
  chainId: "chain",
  origin: "origin",
  reason: "code",
  errorCode: "code",
  durationMs: "duration",
  upstreamRevoked: "flag",
  eventId: "identifier",
  status: "code",
  state: "code",
  coverage: "code",
  route: "code",
  purpose: "code",
  quantity: "count",
  durationMonths: "count",
  capability: "code",
  conversationId: "identifier",
  correlationId: "identifier",
  action: "code",
});

function byteLength(value) {
  return new TextEncoder().encode(value).byteLength;
}

/**
 * The one place an event's shape is decided. Returns the record every adapter
 * writes, plus how many caller-supplied fields were dropped, so a caller can
 * report a lossy record instead of assuming it stored what it was given.
 */
export function normalizeAuditEvent({ eventType, accountId, metadata } = {}) {
  if (typeof eventType !== "string" || !AUDIT_EVENT_TYPES.includes(eventType)) throw invalid("AUDIT_EVENT_TYPE_INVALID");
  const fields = AUDIT_METADATA_FIELDS[eventType];
  if (metadata !== undefined && metadata !== null && (typeof metadata !== "object" || Array.isArray(metadata))) {
    throw invalid("AUDIT_METADATA_INVALID");
  }
  const source = metadata ?? {};
  const keys = Object.keys(source);
  // Refused rather than filtered: a metadata object that large is a caller bug,
  // and inspecting it is the cost this bound exists to avoid.
  if (keys.length > MAX_METADATA_KEYS) throw invalid("AUDIT_METADATA_INVALID");

  let droppedFields = 0;
  const output = {};
  for (const key of keys) {
    // The allowlist is checked before the key is used, so a `__proto__` or
    // `constructor` key can never reach the object being built.
    if (!fields.includes(key)) { droppedFields += 1; continue; }
    const value = KINDS[FIELD_KINDS[key]](source[key]);
    if (value === null) { droppedFields += 1; continue; }
    output[key] = value;
  }
  const encoded = JSON.stringify(output);
  if (byteLength(encoded) > MAX_METADATA_BYTES) throw invalid("AUDIT_METADATA_TOO_LARGE");

  let scope = null;
  if (accountId !== undefined && accountId !== null) {
    // A scope that is not an account id is dropped, never stored: an audit row
    // that names a string which is not an account is worse than one that names
    // no account at all.
    if (typeof accountId === "string" && ACCOUNT_ID.test(accountId)) scope = accountId;
    else droppedFields += 1;
  }

  return { eventType, accountId: scope, metadata: JSON.parse(encoded), droppedFields };
}

/**
 * One structured log line per refused field or failed write. Never the metadata
 * itself: a refused record is precisely the one that might have carried a
 * credential, so the counters and the code are all an operator is given.
 */
function reportToConsole(event) {
  console.error(JSON.stringify(event));
}

function assertAuditStore(store) {
  if (!store || typeof store !== "object" || typeof store.record !== "function") throw new Error("AUDIT_LOG_STORE_INVALID");
  return store;
}

/**
 * The boundary the BFF calls. `record()` is fire-and-forget by design: it returns
 * nothing and cannot throw, so a call site can sit inside a request path that has
 * already decided its result without gaining a new failure mode.
 */
export function createAuditLog({ store, report = reportToConsole } = {}) {
  assertAuditStore(store);
  if (typeof report !== "function") throw new Error("AUDIT_LOG_REPORT_INVALID");
  const counters = { recorded: 0, refused: 0, failed: 0, droppedFields: 0 };

  function record(candidate) {
    // One try around the whole body, including normalization: a hostile or
    // merely broken input object (a throwing getter, a non-object) must be
    // reported as a refused event rather than escape into the request.
    let event;
    try {
      event = normalizeAuditEvent(candidate);
    } catch (error) {
      counters.refused += 1;
      report({ event: "audit_event_refused", code: error?.code ?? "AUDIT_EVENT_INVALID" });
      return;
    }
    if (event.droppedFields > 0) {
      counters.droppedFields += event.droppedFields;
      report({ event: "audit_fields_dropped", eventType: event.eventType, droppedFields: event.droppedFields });
    }
    try {
      store.record({ eventType: event.eventType, accountId: event.accountId, metadata: event.metadata });
      counters.recorded += 1;
    } catch (error) {
      counters.failed += 1;
      report({
        event: "audit_write_failed",
        eventType: event.eventType,
        code: error?.code ?? error?.message ?? "AUDIT_WRITE_FAILED",
      });
    }
  }

  return Object.freeze({
    record,
    /** Counters, not state: what was written, refused, lost, or partly dropped. */
    stats: () => ({ ...counters }),
  });
}
