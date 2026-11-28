import { createLicensePassOpsAlert } from "./license-pass-ops-alert.mjs";
import { runBoundReissue } from "./license-pass-reissue-provider.mjs";
import { licensePassReissueEnabledFromEnv } from "./license-pass-reissue.mjs";
import { CCV_ADMISSION_ORIGIN, requiresCCVAdmission } from './license-pass-admission.mjs';
import { LICENSE_PASS_REVOKE_LOCK_MS, LICENSE_PASS_REVOKE_REASONS, LICENSE_PASS_REVOKE_ROUTE, LICENSE_PASS_OPERATOR_REVOKE_ROUTE, LICENSE_PASS_REVOKE_TRANSITIONS, LICENSE_PASS_REVOKED_REASON_PREFIX, LICENSE_PASS_REVOKED_REASONS, confirmRevokeListProof, createRevokeLockOwner, isRevokedAllocationReason, licenseLeaseEnded, licenseLeaseMatchesAllocation, licensePassRevokeEnabledFromEnv, revokedPoolLeaseState, strictRevokeAttribution } from "./license-pass-revoke.mjs";
/**
 * License Pass Widget: the claim, the reservation, and the owner's control of it.
 *
 * A tenant publishes one widget. A visitor opens the tenant's page, clicks the
 * button, and is handed one license pass: a reservation over one license in the
 * tenant's pool, held for fifteen minutes, identified by an opaque pass id and
 * reachable only with the visitor's own idempotency key.
 *
 * The provider half of this lives in `server/license-pass-provider.mjs` and is
 * deliberately inert: `LICENSE_PASS_WRITE_APPROVED` is false, so no claim and no
 * activation can reach the provider. What this module owns is everything before
 * that call, which is the part that can be built and tested honestly:
 *
 *   1. the anonymous claim refuses an unknown widget, a wrong token, a closed
 *      widget, and a claim with no request key, in that order, so no error
 *      reveals more than the caller already proved;
 *   2. the reservation, pool claim, and queued job are one atomic store
 *      operation, so a failed write cannot strand or duplicate a pool entry;
 *   3. the visitor's request key is stored as a SHA-256 hash and the unique
 *      index over `(widget_id, claim_hash)` is what a reload, a double click,
 *      or a retried request collides with, returning the same pass instead of
 *      consuming a second license;
 *   4. the entry only expires fifteen minutes later, and expiry hands the entry
 *      back to the pool rather than leaving it stuck;
 *   5. activation is the single provider write, it happens once, and an
 *      unconfirmed result takes the license out of rotation rather than
 *      retrying a create that may already have landed.
 *
 * Tokens are hashes, never values. The widget token and the visitor's request
 * key are one-way hashed before they reach the store, so a database read cannot
 * be replayed as a claim, and the claim response never echoes either of them.
 * A response carries no provider token, no device identifier, and no plaintext
 * secret: the only credential-shaped field is `leaseCode`, and the store's own
 * constraint makes it reachable only on a reservation a provider readback
 * confirmed.
 *
 * The store is `server/storage/license-pass-store.mjs` (in-memory, the Node
 * profile) or `server/storage/d1-license-pass-store.mjs` (Cloudflare D1). Both
 * are await-based and are NOT registered with `createStorageRegistry`: this
 * module awaits every call itself, so no response is returned before the write
 * it depends on has landed, which is the invariant that registry exists to
 * protect.
 */
import {
  licensePassIssuingFrozenFromEnv,
  licensePassOwnerActionBlockedDuringIssuingFreeze,
} from "./license-pass-issuing-freeze.mjs";
import {
  LICENSE_PASS_CREATE_LEASE_COMMAND,
  LICENSE_PASS_DEFAULT_TERMS,
  LICENSE_PASS_ELIGIBILITY,
  LICENSE_PASS_SETTINGS_COMMAND,
  LICENSE_PASS_TERM_BOUNDS,
  classifyLicenseOccupancy,
  deriveLicenseLeaseState,
  evaluateLicensePassEligibility,
  issueLeaseCode,
  LICENSE_PASS_ISSUANCE_TIMEOUT_MS,
  licensePassWriteGate,
  resolveLicensePassTerms,
  walletInventoryLicensePassWriteCommands,
  walletInventoryLicensePassWriteGate,
  writeLicensePassLease,
} from "./license-pass-provider.mjs";
import { LICENSE_PASS_EMBED_PATH, LICENSE_PASS_HOSTED_REQUEST_PATH_PREFIX, LICENSE_PASS_WIDGET_ROOT_PATH, LICENSE_PASS_WIDGET_SCRIPT_PATH, licensePassHostedRequestDocument, licensePassHostedRequestContentSecurityPolicy } from "./license-pass-widget.mjs";
import {
  normalizeLicensePassRequestEmail,
  normalizePassPolicy,
  validatedPassTerms,
  assertPassPilot,
  assertPassPolicy,
  normalizeWalletInventoryPolicy,
  assertWalletInventoryPolicy,
  normalizedWalletAddress,
  licensePassTermsForNewPass,
  licensePassWalletSettingsForIssuance,
} from "./license-pass-policy.mjs";
import { LICENSE_PASS_INVENTORY_CANDIDATE_LIMIT, prepareWalletInventorySelection, selectPreparedWalletInventory } from "./license-pass-inventory.mjs";
import {
  LICENSE_PASS_READY_CREATE_COOLDOWN_MS,
  LICENSE_PASS_READY_FILL_MAX_ATTEMPTS_PER_RUN,
  compareReadyLeaseCandidates,
  isReadyCreateProviderCooldownError,
  logReadyCreateProviderFailure,
} from "./license-pass-ready-create.mjs";
import { LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION, revalidateLicensePassGroupOverride } from "./license-pass-group-overrides.mjs";
import { CAP1_PILOT_ORIGIN, cap1PilotProfile, assertCap1PilotOwner, assertCap1PilotPolicy, assertCap1PilotLicense } from "./license-pass-cap1-pilot.mjs";
import { ProviderError } from "./provider-http.mjs";
import { getLeaseWriteCommand } from "./lease-actions.mjs";
import { LICENSE_PASS_BULK_MAX, LICENSE_PASS_BULK_COMMAND, LICENSE_PASS_BULK_END_COMMAND, bulkReadyTenantEnabled, buildBulkLeaseBody, assertFreshBulkTarget, classifyBulkResponse, classifyBulkEndResponse, verifyBulkLeaseReadback, verifyBulkLeaseSettings } from './license-pass-bulk.mjs';
import { createLockedBulkRpcBatch } from './license-pass-operator-bulk-rpc-batch.mjs';

/** How long one claimed pass holds its pool entry. */
export const LICENSE_PASS_RESERVATION_TTL_MS = 15 * 60 * 1000;

/** Per-pass ceiling for codes created before a visitor arrives. 0 disables the pool. */
export const LICENSE_PASS_READY_LEASE_LIMIT_DEFAULT = 0;
/** Signed automation may raise the ready pool only within this ceiling. */
export const LICENSE_PASS_AUTOMATION_READY_LEASE_LIMIT_MAX = 50;
/** Background creates stay inside this window so a refill cannot stampede the provider. */
export const LICENSE_PASS_READY_LEASE_MAX_CREATES_PER_MINUTE = 4;
export const LICENSE_PASS_READY_IDLE_DELAY_DEFAULT_SECONDS = 180;
export const LICENSE_PASS_READY_IDLE_DELAY_MAX_SECONDS = 240;

/**
 * The provider create body has no start timestamp. `startAt` on the lease
 * readback is the create time, and `endAt` does not move when a visitor later
 * claims the code. Lost term is the wait between those two instants.
 */
export function describeLeaseTermStart({ startAt, endAt, claimedAt } = {}) {
  const start = Date.parse(startAt);
  const end = Date.parse(endAt);
  const claimed = Date.parse(claimedAt);
  const termMs = Number.isFinite(start) && Number.isFinite(end) ? end - start : null;
  const lostMs = Number.isFinite(start) && Number.isFinite(claimed) ? Math.max(0, claimed - start) : null;
  return Object.freeze({
    clock: "provider-create",
    deferredStart: false,
    termMs,
    lostMs,
    lostFraction: termMs > 0 && lostMs !== null ? lostMs / termMs : null,
  });
}
/**
 * Activation may take five bounded provider calls (settings, create, and the
 * three account-scoped readback requests). Eight minutes leaves margin over
 * the 60-second per-request ceiling before an expiry sweep can recycle a pass.
 */
export const LICENSE_PASS_ACTIVATION_GRACE_MS = 8 * 60 * 1000;
// A reservation this request just created cannot have reached its 15-minute
// TTL before activation. Claim already swept. Repeating that sweep is another
// D1 round trip and does not change this row's compare-and-set.
const LICENSE_PASS_FRESH_CLAIM_MS = 15_000;

/**
 * The header the visitor presents to read their own pass. It is a header rather
 * than a query parameter on purpose: a URL ends up in logs, in `Referer`, and
 * in the browser's history, and this value is the visitor's only credential.
 */
export const LICENSE_PASS_CLAIM_HEADER = "x-license-pass-claim";

export const LICENSE_PASS_LIST_ROUTE = "/api/license-pass/passes";
export const LICENSE_PASS_CONFIG_ROUTE = "/api/license-pass/config";
export const LICENSE_PASS_ACTIVITY_ROUTE = "/api/license-pass/activity";
export const LICENSE_PASS_ACTIVATE_ROUTE = "/api/license-pass/activate";
export const LICENSE_PASS_RECONCILE_ROUTE = "/api/license-pass/reconcile";
export const LICENSE_PASS_CLAIM_ROUTE = "/api/public/license-pass/claim";
export const LICENSE_PASS_REQUEST_ROUTE = "/api/public/license-pass/request";
export const LICENSE_PASS_REPLAY_ROUTE = "/api/public/license-pass/replay";
export const LICENSE_PASS_WIDGET_ROUTE_PREFIX = "/api/public/license-pass/widget/";
export const LICENSE_PASS_PASS_ROUTE_PREFIX = "/api/public/license-pass/pass/";
export { LICENSE_PASS_HOSTED_REQUEST_PATH_PREFIX } from "./license-pass-widget.mjs";
export { LICENSE_PASS_REVOKE_ROUTE } from "./license-pass-revoke.mjs";

/**
 * Every path this feature answers. `server/route-registry.mjs` re-exports this
 * as the local-route inventory, so the audited set of paths NodeHub serves from
 * its own storage is one list rather than two that can drift.
 */
export const LICENSE_PASS_ROUTE_INVENTORY = Object.freeze({
  [LICENSE_PASS_WIDGET_SCRIPT_PATH]: Object.freeze({ method: "GET", scope: "public", readOnly: true, head: true }),
  [LICENSE_PASS_WIDGET_ROOT_PATH]: Object.freeze({ method: "GET", scope: "public", readOnly: true, head: true }),
  [LICENSE_PASS_EMBED_PATH]: Object.freeze({ method: "GET", scope: "public", readOnly: true, head: true }),
  [LICENSE_PASS_LIST_ROUTE]: Object.freeze({ methods: Object.freeze(["GET", "POST"]), scope: "owner", readOnly: false }),
  [LICENSE_PASS_CONFIG_ROUTE]: Object.freeze({ methods: Object.freeze(["GET", "POST"]), scope: "owner", readOnly: false }),
  [LICENSE_PASS_ACTIVITY_ROUTE]: Object.freeze({ method: "GET", scope: "owner", readOnly: true }),
  [LICENSE_PASS_ACTIVATE_ROUTE]: Object.freeze({ method: "POST", scope: "owner", readOnly: false }),
  [LICENSE_PASS_RECONCILE_ROUTE]: Object.freeze({ method: "POST", scope: "owner", readOnly: false }),
  [LICENSE_PASS_WIDGET_ROUTE_PREFIX]: Object.freeze({ method: "GET", scope: "public", readOnly: true, dynamic: true }),
  [LICENSE_PASS_PASS_ROUTE_PREFIX]: Object.freeze({ method: "GET", scope: "public", readOnly: true, dynamic: true }),
  [LICENSE_PASS_HOSTED_REQUEST_PATH_PREFIX]: Object.freeze({ method: "GET", scope: "public", readOnly: true, dynamic: true, head: true }),
  [LICENSE_PASS_CLAIM_ROUTE]: Object.freeze({ method: "POST", scope: "public", readOnly: false }),
  [LICENSE_PASS_REQUEST_ROUTE]: Object.freeze({ method: "POST", scope: "public", readOnly: false }),
  [LICENSE_PASS_REPLAY_ROUTE]: Object.freeze({ method: "POST", scope: "public", readOnly: true }),
  // Admin-confirmed revoke. Off unless NODEHUB_LICENSE_PASS_REVOKE_ENABLED=1;
  // authorized only by the site's callback attestation, never by the caller.
  [LICENSE_PASS_REVOKE_ROUTE]: Object.freeze({ method: "POST", scope: "public", readOnly: false }),
  [LICENSE_PASS_OPERATOR_REVOKE_ROUTE]: Object.freeze({ method: "POST", scope: "operator_revoke", readOnly: false }),
  ['/api/license-pass/admin/bulk-create']: Object.freeze({ method: 'POST', scope: 'owner', readOnly: false }),
  ['/api/operator/license-pass/bulk-revoke']: Object.freeze({ method: 'POST', scope: 'operator_revoke', readOnly: false }),
});

const OVERLAP_ACTIONS = Object.freeze(["issue-overlap", "promote-secondary", "drop-secondary"]);
export const LICENSE_PASS_ACTIONS = Object.freeze(["save", "publish", "open", "close", "add-pool", "remove-pool", "wallet-create", "wallet-configure", "refresh-pool", "bind-token", "stock-existing", ...OVERLAP_ACTIONS]);
export const LICENSE_PASS_JOB_KIND_PROVIDER_GENERATION = "provider_generation";
export const LICENSE_PASS_MAX_POOL_BATCH = 25;
export const LICENSE_PASS_MAX_ACTIVITY = 100;
export const LICENSE_PASS_DEFAULT_ACTIVITY = 25;
export const LICENSE_PASS_MAX_REQUESTS_PER_MINUTE = 6;
export const LICENSE_PASS_MAX_REQUESTS_PER_TEN_SECONDS = 2;
export const LICENSE_PASS_MAX_ISSUANCES_PER_WINDOW = 500;
const LICENSE_PASS_MAX_RATE_KEYS = 4096;
// Generic allocation moves. `issued` stays terminal here on purpose: the only
// way out of `issued` is `issued -> released` through the admin-confirmed
// revoke (`LICENSE_PASS_REVOKE_TRANSITIONS`, `store.revokeIssuedReservation`),
// which also requires an ended provider lease and the revoke lock.
const ALLOCATION_TRANSITIONS = Object.freeze({
  reserved: new Set(["reserved", "issued", "failed_safe", "ambiguous", "released"]),
  issued: new Set(["issued"]),
  failed_safe: new Set(["failed_safe"]),
  ambiguous: new Set(["ambiguous", "issued", "released"]),
  released: new Set(["released"]),
});
/** The store's own bound on one expiry sweep; mirrored here for documentation. */
export const LICENSE_PASS_MAX_EXPIRY_SWEEP = 500;
/**
 * The terms text a widget starts with. It is the tenant's own copy shown beside
 * the button, not a provider term: the lease terms a pass is created under come
 * from `resolveLicensePassTerms` in the provider contract.
 */
export const LICENSE_PASS_DEFAULT_TERMS_TEXT = "One pass per visitor. A claimed pass holds the license for 15 minutes while it is approved.";

const TENANT_ID = /^[^\u0000-\u001F\u007F]{1,320}$/;
const WIDGET_ID = /^[A-Za-z0-9_-]{8,64}$/;
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const REQUEST_KEY = /^[A-Za-z0-9_.:-]{16,128}$/;
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const LICENSE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const NAME = /^[^\u0000-\u001F\u007F]{1,80}$/;
const TERMS = /^[^\u0000-\u001F\u007F]{0,2000}$/;
/** The fixed-width UTC form `toISOString()` produces, in both stores. */
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function invalid(code = "LICENSE_PASS_REQUEST_INVALID", status = 400) {
  return new ProviderError(code, status);
}

function publishedCandidateSet(value) {
  if (!Array.isArray(value)) throw new Error("LICENSE_PASS_STORAGE_INVALID");
  const ids = new Set();
  for (const id of value) {
    if (typeof id === "string" && LICENSE_ID.test(id)) ids.add(id);
  }
  return ids;
}

function assertPattern(value, pattern, code = "LICENSE_PASS_REQUEST_INVALID", status = 400) {
  if (typeof value !== "string" || !pattern.test(value)) throw invalid(code, status);
  return value;
}

function assertStamp(value) {
  if (typeof value !== "string" || !STAMP.test(value) || new Date(Date.parse(value)).toISOString() !== value) throw invalid("LICENSE_PASS_TIME_INVALID", 500);
  return value;
}

function boundedLimit(value, fallback = LICENSE_PASS_DEFAULT_ACTIVITY) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > LICENSE_PASS_MAX_ACTIVITY) throw invalid("LICENSE_PASS_LIMIT_INVALID");
  return parsed;
}

function randomValue(bytes) {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  let binary = "";
  for (const byte of raw) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** A 32-character URL-safe token: the widget credential, shown once. */
export function createLicensePassToken() {
  return randomValue(24);
}

function createId(prefix, { preferFirst = false } = {}) {
  const raw = crypto.getRandomValues(new Uint8Array(16));
  // A license with no recorded lease window sorts ahead of one that already
  // has leaseFrom/leaseTo, so the claim's entry-id order dispenses a
  // never-leased license first. Both shapes stay `prefix_` plus 32 hex chars.
  if (prefix === "lpe") raw[0] = preferFirst ? (raw[0] & 0x7f) : (raw[0] | 0x80);
  let hex = "";
  for (const byte of raw) hex += byte.toString(16).padStart(2, "0");
  return `${prefix}_${hex}`;
}

function safeClientKey(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 256) return "anonymous";
  return value.replace(/[\u0000-\u001F\u007F]/g, "").slice(0, 256) || "anonymous";
}

function rateWindow(nowMs, widthMs) {
  return Math.floor(nowMs / widthMs) * widthMs;
}

/**
 * SHA-256 hex of one token. WebCrypto rather than `node:crypto`, because this
 * module runs under workerd as well as Node and has no filesystem or stream
 * work to do.
 */
export async function hashLicensePassToken(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) throw invalid("LICENSE_PASS_TOKEN_INVALID", 400);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  let hex = "";
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/**
 * Tombstone for a scalable claim whose provider read confirmed no lease.
 * Rotating the reservation onto this digest frees `(widget_id, claim_hash)`
 * so the same request key can be admitted again. It is not a visitor key.
 */
export async function absentClaimHash(reservationId) {
  return hashLicensePassToken(`license-pass-absent\u0000${reservationId}`);
}

/**
 * Tombstone for a claim that observed a lease this request did not create.
 * Rotating onto it frees the visitor key without storing that lease code.
 */
export async function preexistingClaimHash(reservationId) {
  return hashLicensePassToken(`license-pass-preexisting\u0000${reservationId}`);
}

export const LICENSE_PASS_RECONCILE_SKEW_MS = 10 * 60 * 1000;

/** Idempotency digest for public scalable requests: request key plus normalized email. */
export async function hashLicensePassClaim({ requestKey, email = null, emailScoped = false } = {}) {
  const key = assertPattern(requestKey, REQUEST_KEY, "LICENSE_PASS_REQUEST_KEY_REQUIRED", 400);
  if (!emailScoped) return hashLicensePassToken(key);
  const normalized = normalizeLicensePassRequestEmail(email);
  return hashLicensePassToken(`${key}\u0000${normalized}`);
}

function normalizedWallet(value) {
  if (typeof value !== "string" || !/^0x[0-9a-f]{40}$/i.test(value)) return null;
  return value.toLowerCase();
}

/**
 * Constant-time comparison for two hex digests of equal length. A length
 * mismatch returns false immediately, which is safe: the length of a SHA-256
 * digest is public, and the alternative is comparing a value that is not a
 * digest at all.
 */
export function timingSafeHexEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length === 0 || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

function matchesWidgetToken(config, hash) {
  return timingSafeHexEqual(hash, config?.tokenHash) || timingSafeHexEqual(hash, config?.secondaryTokenHash);
}

function widgetProofCredentials(config) {
  return {
    tokenHash: config.tokenHash,
    ...(config.secondaryTokenHash ? { secondaryTokenHash: config.secondaryTokenHash } : {}),
  };
}

/**
 * The safe pass metadata a visitor or owner sees. Deliberately an explicit
 * shape rather than the stored record: no tenant, no claim hash, no entry id,
 * and no previously issued lease code. The only code-bearing response is the
 * public Request License settlement path. `state` is computed here as well as
 * stored, because a pass whose fifteen minutes have run out has to read as
 * expired even when no sweep has run yet.
 */
function effectiveState(reservation, nowMs) {
  if (reservation.state === "reserved" && Date.parse(reservation.expiresAt) <= nowMs) return "expired";
  return reservation.state;
}

/**
 * `includeLicenseId` is false for every anonymous answer. A provider license
 * identifier is inventory: it names a row an attacker could probe the provider
 * with, and the visitor never needs it to use the pass. The owner, who already
 * holds the whole inventory, is the only caller that gets it back. The lease
 * code is a different thing and stays: it is the credential the visitor came
 * for, and the store only ever writes one after a provider readback.
 */
// Provider sharePercentage is UNO, established independently by the official
// portal split renderer and inventory projection (license-earnings-perspective.md).
function shareView(providerShare) {
  const unoSharePercentage = Number.isSafeInteger(providerShare) && providerShare >= 0 && providerShare <= 100 ? providerShare : null;
  return { unoSharePercentage, uloSharePercentage: unoSharePercentage === null ? null : 100 - unoSharePercentage };
}

const RECONCILE_MISMATCH_CLASS = new Set(["LICENSE_ID", "TIMESTAMP"]);

function reconcileMismatch(kind) {
  const error = invalid("LICENSE_PASS_RECONCILE_MISMATCH", 502);
  if (RECONCILE_MISMATCH_CLASS.has(kind)) error.mismatch = kind;
  return error;
}

function sameObservedLicense(left, right) {
  return typeof left === "string" && typeof right === "string" && left.length > 0 && left.toLowerCase() === right.toLowerCase();
}

function observedPercentage(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 100) return value;
  if (typeof value === "string" && /^(?:100|[1-9]?\d)$/.test(value)) return Number(value);
  return null;
}

function observedLeaseRange(startAt, endAt) {
  if (startAt == null && endAt == null) return null;
  if (typeof startAt !== "string" || typeof endAt !== "string" || !STAMP.test(startAt) || !STAMP.test(endAt)) return false;
  const start = Date.parse(startAt);
  const end = Date.parse(endAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return false;
  if (new Date(start).toISOString() !== startAt || new Date(end).toISOString() !== endAt) return false;
  return { startAt, endAt };
}

function observedLeaseMatchesSnapshot(lease, reservation) {
  const snapshot = reservation?.termsSnapshot;
  if (!snapshot || typeof snapshot !== "object") return false;
  const share = observedPercentage(lease?.sharePercentage);
  const uptime = observedPercentage(lease?.minUptimePercentage);
  return share !== null && uptime !== null && share === snapshot.sharePercentage && uptime === snapshot.minUptimePercentage;
}

/**
 * A same-license lease is one this request created only when its window starts
 * at or after the reservation, within a small clock skew, and its share and
 * minimum uptime match the snapshot. Numeric strings are accepted. A lease
 * that predates the request belongs to someone else and is never stored.
 */
function observedLeaseIsOurs(lease, reservation) {
  const range = observedLeaseRange(lease?.startAt, lease?.endAt);
  if (!range || typeof reservation?.createdAt !== "string") return false;
  const created = Date.parse(reservation.createdAt);
  if (!Number.isFinite(created) || Date.parse(range.startAt) < created - LICENSE_PASS_RECONCILE_SKEW_MS) return false;
  return observedLeaseMatchesSnapshot(lease, reservation);
}

function occupancyPoolState(occupancy) {
  if (occupancy?.occupancy === "bound") return "unavailable_already_leased";
  if (occupancy?.occupancy === "available") return "available";
  return "assigned";
}

function reservationView(reservation, { nowMs, replayed, generation, generationReason, includeLicenseId = false, allocation = null }) {
  const state = effectiveState(reservation, nowMs);
  return {
    passId: reservation.reservationId,
    widgetId: reservation.widgetId,
    state,
    issuedAt: reservation.createdAt,
    expiresAt: reservation.expiresAt,
    ...(includeLicenseId
      ? { license: { id: reservation.licenseId, alias: reservation.alias ?? null } }
      : { licenseLabel: reservation.alias ?? null }),
    leaseCode: null,
    ...(allocation?.leaseEndAt ? { leaseEndsAt: allocation.leaseEndAt } : {}),
    ...(allocation?.leaseStartAt ? { leaseStartsAt: allocation.leaseStartAt } : {}),
    ...(Number.isSafeInteger(allocation?.sharePercentage) ? shareView(allocation.sharePercentage) : {}),
    ...(Number.isSafeInteger(allocation?.minUptimePercentage) ? { minimumUptimePercentage: allocation.minUptimePercentage } : {}),
    providerGeneration: generation,
    providerGenerationReason: generationReason,
    replayed: replayed === true,
  };
}

/**
 * The stored config as the owner sees it. The token hash is not part of this
 * shape at all: the hash is only ever compared, never read back, and the token
 * itself exists in exactly one response, at the moment it is minted.
 */
function configView(config, { origin, widgetScriptPath }) {
  if (!config) return null;
  return {
    widgetId: config.widgetId,
    name: config.name,
    terms: config.terms,
    state: config.state,
    tokenIssuedAt: config.tokenIssuedAt,
    createdAt: config.createdAt,
    updatedAt: config.updatedAt,
    hasToken: config.tokenHash !== null,
    hasSecondaryToken: Boolean(config.secondaryTokenHash),
    scriptUrl: origin ? `${origin}${widgetScriptPath}` : null,
    claimUrl: origin ? `${origin}${LICENSE_PASS_CLAIM_ROUTE}` : null,
    hostedRequestPathPrefix: LICENSE_PASS_HOSTED_REQUEST_PATH_PREFIX,
    ...(config.policyVersion === 2 ? {
      policyVersion: 2,
      revision: config.revision,
      hardLimit: config.hardLimit,
      allowedOrigins: config.allowedOrigins,
      passExpiresAt: config.passExpiresAt,
      scalableMode: config.scalableMode === true,
      explicitOptIn: config.explicitOptIn === true,
      inventoryLimit: config.inventoryLimit ?? null,
      ...(config.scalableMode === true ? { readyLeaseLimit: config.readyLeaseLimit ?? LICENSE_PASS_READY_LEASE_LIMIT_DEFAULT } : {}),
      inventoryRevision: config.inventoryRevision ?? null,
      groupOverrides: config.scalableMode === true ? structuredClone(config.groupOverrides ?? []) : undefined,
      legacy: config.legacy === true,
    } : {}),
  };
}

function ownerActivityView(reservation) {
  return {
    passId: reservation.reservationId,
    widgetId: reservation.widgetId,
    state: reservation.state,
    license: { id: reservation.licenseId, alias: reservation.alias ?? null },
    leaseCode: null,
    createdAt: reservation.createdAt,
    expiresAt: reservation.expiresAt,
    updatedAt: reservation.updatedAt,
  };
}

function jobView(job) {
  return {
    jobId: job.jobId,
    passId: job.reservationId,
    kind: job.kind,
    state: job.status,
    reason: job.reason,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

function tenantOf(session) {
  try {
    return assertPattern(session?.tenantId, TENANT_ID, "LICENSE_PASS_SESSION_INVALID", 401);
  } catch {
    throw invalid("LICENSE_PASS_SESSION_INVALID", 401);
  }
}

/**
 * The in-memory store, for the Node profile and for tests. It implements the
 * same await-based interface as the D1 adapter, including the single-statement
 * shape of the claim: the check and the write below are one synchronous step,
 * which is what makes the atomicity claim true here as well as in SQL.
 */
export function createInMemoryLicensePassStore() {
  const configs = new Map();
  const definitions = new Map();
  const widgets = new Map();
  const tokenOwners = new Map();
  const pool = new Map();
  const reservations = new Map();
  const allocations = new Map();
  const claims = new Map();
  const jobs = new Map();
  const walletSnapshots = new Map();
  const walletFacts = new Map();
  const readyCreateCooldowns = new Map();
  const revocations = new Map();
  const quarantineScheduler = { owner: null, until: null, nextAt: "1970-01-01T00:00:00.000Z" };
  const operatorLeads = new Map();
  const operatorKeys = new Map();
  const operatorAudit = new Map();

  const poolKey = (tenantId, entryId) => `${tenantId}\u0000${entryId}`;
  const claimKey = (tenantId, widgetId, claimHash) => `${tenantId}\u0000${widgetId}\u0000${claimHash}`;
  const walletScopeKey = (tenantId, widgetId) => `${tenantId}\u0000${widgetId}`;
  const walletFactKey = (tenantId, widgetId, licenseId) => `${tenantId}\u0000${widgetId}\u0000${licenseId}`;

  function clone(value) {
    return value === null || value === undefined ? null : structuredClone(value);
  }

  function poolEntries(tenantId) {
    return [...pool.values()].filter((entry) => entry.tenantId === tenantId).sort((left, right) => (left.addedAt === right.addedAt ? left.entryId.localeCompare(right.entryId) : left.addedAt.localeCompare(right.addedAt)));
  }

  return Object.freeze({
    durable: false,
    async listDefinitions(tenantId) {
      return [...definitions.values()].filter(row => row.tenantId === tenantId).map(clone);
    },
    async listOpenScalableWidgetDefinitions() {
      return [...definitions.values()]
        .filter(row => row.scalableMode === true && row.explicitOptIn === true && row.hardLimit === 0 && row.state === "open")
        .map(row => Object.freeze({ tenantId: row.tenantId, widgetId: row.widgetId }));
    },
    async writeDefinition(config, expectedRevision = 0, { expectedTokenHash } = {}) {
      const previous = definitions.get(config.widgetId);
      if (previous && (previous.tenantId !== config.tenantId || previous.revision !== expectedRevision)) return false;
      if (!previous && expectedRevision !== 0) return false;
      if (previous && expectedTokenHash !== undefined && previous.tokenHash !== expectedTokenHash) return false;
      if (!previous && [...definitions.values()].filter(row => row.tenantId === config.tenantId).length >= 20) return false;
      if (config.tokenHash && [...definitions.values(), ...configs.values()].some(row => row.widgetId !== config.widgetId && matchesWidgetToken(row, config.tokenHash))) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      if (config.tokenHash && config.tokenHash === previous?.secondaryTokenHash) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      definitions.set(config.widgetId, clone({
        ...config, revision: expectedRevision + 1,
        secondaryTokenHash: previous?.secondaryTokenHash ?? null,
        secondaryTokenIssuedAt: previous?.secondaryTokenIssuedAt ?? null,
      }));
      return true;
    },
    async writeWidgetCredentials(previous, next) {
      const current = definitions.get(previous.widgetId);
      if (!current || current.tenantId !== previous.tenantId || current.revision !== previous.revision
        || current.tokenHash !== previous.tokenHash || (current.secondaryTokenHash ?? null) !== (previous.secondaryTokenHash ?? null)) return false;
      if (next.secondaryTokenHash && (next.secondaryTokenHash === next.tokenHash
        || [...definitions.values(), ...configs.values()].some(row => matchesWidgetToken(row, next.secondaryTokenHash)))) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      definitions.set(current.widgetId, clone({ ...current, ...next }));
      return true;
    },
    async countAdmissions(tenantId, widgetId) {
      return [...reservations.values()].filter(row => row.tenantId === tenantId && row.widgetId === widgetId).length;
    },
    async readConfig(tenantId) {
      const rows = [...definitions.values()].filter(row => row.tenantId === tenantId);
      return clone(rows.find(row => row.legacy) ?? rows[0] ?? configs.get(tenantId));
    },
    async readConfigByWidget(widgetId) {
      if (definitions.has(widgetId)) return clone(definitions.get(widgetId));
      const tenantId = widgets.get(widgetId);
      return tenantId === undefined ? null : clone(configs.get(tenantId));
    },
    async readConfigByTokenHash(tokenHash) {
      if (typeof tokenHash !== "string" || !/^[0-9a-f]{64}$/.test(tokenHash)) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      const definition = [...definitions.values()].find(row => matchesWidgetToken(row, tokenHash));
      if (definition) return clone(definition);
      const tenantId = tokenOwners.get(tokenHash);
      const legacy = configs.get(tenantId);
      return !legacy || definitions.has(legacy.widgetId) ? null : clone(legacy);
    },
    async writeConfig(config) {
      if (typeof config?.tenantId !== "string" || typeof config?.widgetId !== "string") throw new Error("LICENSE_PASS_STORAGE_INVALID");
      const previous = configs.get(config.tenantId);
      // The widget id is unique, so a rewrite that moved it would orphan the
      // anonymous lookup. The adapter refuses rather than silently retargeting.
      if (previous && previous.widgetId !== config.widgetId) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      if (widgets.has(config.widgetId) && widgets.get(config.widgetId) !== config.tenantId) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      // Reject a hash another dispenser already owns before forgetting this
      // dispenser's current hash. A failed write must leave the old lookup in
      // place, or the published token would stop resolving.
      if (config.tokenHash) {
        const owner = tokenOwners.get(config.tokenHash);
        if ((owner && owner !== config.tenantId) || [...definitions.values()].some(row => row.secondaryTokenHash === config.tokenHash)) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      }
      if (previous?.tokenHash && previous.tokenHash !== config.tokenHash && tokenOwners.get(previous.tokenHash) === config.tenantId) tokenOwners.delete(previous.tokenHash);
      if (config.tokenHash) tokenOwners.set(config.tokenHash, config.tenantId);
      configs.set(config.tenantId, clone(config));
      widgets.set(config.widgetId, config.tenantId);
    },
    async listPool(tenantId, { widgetId } = {}) {
      return poolEntries(tenantId).filter(row => !widgetId || row.widgetId === widgetId).map(clone);
    },
    async countPool(tenantId, { widgetId } = {}) {
      const counts = { available: 0, reserved: 0, assigned: 0, disabled: 0, total: 0 };
      for (const entry of pool.values()) {
        if (entry.tenantId !== tenantId || (widgetId && entry.widgetId !== widgetId)) continue;
        counts.total += 1;
        if (!Object.hasOwn(counts, entry.state)) counts[entry.state] = 0;
        counts[entry.state] += 1;
      }
      return counts;
    },
    async addPoolEntries(entries) {
      const outcomes = [];
      for (const entry of entries) {
        const existing = [...pool.values()].find((candidate) => candidate.tenantId === entry.tenantId && candidate.licenseId === entry.licenseId);
        if (!existing) {
          pool.set(poolKey(entry.tenantId, entry.entryId), { ...clone(entry), state: "available", reservationId: null, reservedUntil: null });
          outcomes.push({ licenseId: entry.licenseId, entryId: entry.entryId, outcome: "inserted" });
        } else if (entry.widgetId && ((existing.widgetId && existing.widgetId !== entry.widgetId) || [...reservations.values()].some(row => row.tenantId === entry.tenantId && row.licenseId === entry.licenseId && ["ambiguous", "issued"].includes(allocations.get(row.reservationId)?.state)))) {
          outcomes.push({ licenseId: entry.licenseId, entryId: existing.entryId, outcome: "conflict" });
        } else if (existing.state === "disabled") {
          Object.assign(existing, { ...(entry.widgetId ? { widgetId: entry.widgetId } : {}), alias: entry.alias, leaseState: entry.leaseState, state: "available", reservationId: null, reservedUntil: null, updatedAt: entry.updatedAt });
          outcomes.push({ licenseId: entry.licenseId, entryId: existing.entryId, outcome: "revived" });
        } else if (existing.state === "available") {
          Object.assign(existing, { ...(entry.widgetId ? { widgetId: entry.widgetId } : {}), alias: entry.alias, leaseState: entry.leaseState, updatedAt: entry.updatedAt });
          outcomes.push({ licenseId: entry.licenseId, entryId: existing.entryId, outcome: "refreshed" });
        } else {
          outcomes.push({ licenseId: entry.licenseId, entryId: existing.entryId, outcome: "unchanged" });
        }
      }
      return outcomes;
    },
    async syncWalletInventory({ tenantId, widgetId, ownerSubjectId, ownerWalletAddress, inventoryRevision, snapshotId, refreshedAt, entries }) {
      const ownerWallet = normalizedWalletAddress(ownerWalletAddress);
      const storedRevision = definitions.get(widgetId);
      if (!storedRevision || storedRevision.tenantId !== tenantId || storedRevision.scalableMode !== true || storedRevision.explicitOptIn !== true
        || storedRevision.ownerSubjectId !== ownerSubjectId || normalizedWalletAddress(storedRevision.ownerWalletAddress) !== ownerWallet
        || storedRevision.inventoryRevision !== inventoryRevision || !ownerWallet || !Array.isArray(entries) || entries.length > 1000) return false;
      const key = walletScopeKey(tenantId, widgetId);
      const prior = walletSnapshots.get(key);
      const snapshot = { tenantId, widgetId, snapshotId, ownerSubjectId, ownerWalletAddress: ownerWallet, inventoryRevision, refreshedAt, state: "syncing" };
      walletSnapshots.set(key, snapshot);
      const incoming = new Set();
      for (const entry of entries) {
        if (!entry || typeof entry.licenseId !== "string" || typeof entry.entryId !== "string" || entry.leaseState !== "not_leased" || !entry.termsSnapshot) return false;
        if (incoming.has(entry.licenseId)) return false;
        incoming.add(entry.licenseId);
        const existing = [...pool.values()].find(candidate => candidate.tenantId === tenantId && candidate.licenseId === entry.licenseId);
        if (existing?.widgetId && existing.widgetId !== widgetId) {
          if (existing.state !== "available") return false;
        }
        const locked = existing && (existing.state === "reserved" || existing.state === "assigned" || existing.state === "unavailable_already_leased" || existing.state === "quarantined_uncertain_create" || existing.state === "cooldown"
          || [...reservations.values()].some(row => row.tenantId === tenantId && row.licenseId === entry.licenseId
            && ["ambiguous", "issued"].includes(allocations.get(row.reservationId)?.state)));
        if (locked) continue;
        const poolEntry = {
          tenantId, widgetId, entryId: existing?.entryId ?? entry.entryId, licenseId: entry.licenseId,
          alias: entry.alias ?? null, leaseState: "not_leased", state: "available", reservationId: null,
          reservedUntil: null, addedAt: existing?.addedAt ?? refreshedAt, updatedAt: refreshedAt,
          ownerSubjectId, ownerWalletAddress: ownerWallet, selectedGroupId: entry.selectedGroupId ?? null,
        };
        if (existing?.widgetId && existing.widgetId !== widgetId && existing.state === "available") {
          Object.assign(existing, poolEntry);
        } else {
          pool.set(poolKey(tenantId, poolEntry.entryId), poolEntry);
        }
        walletFacts.set(walletFactKey(tenantId, widgetId, entry.licenseId), {
          tenantId, widgetId, licenseId: entry.licenseId, ownerSubjectId, ownerWalletAddress: ownerWallet,
          selectedGroupId: entry.selectedGroupId ?? null, termsSnapshot: clone(entry.termsSnapshot), inventoryRevision, snapshotId,
          observedLeaseEndAt: entry.observedLeaseEndAt ?? null,
        });
      }
      for (const entry of pool.values()) {
        if (entry.tenantId === tenantId && entry.widgetId === widgetId && entry.state === "available" && !incoming.has(entry.licenseId)) {
          Object.assign(entry, { state: "disabled", updatedAt: refreshedAt });
        }
      }
      const latest = definitions.get(widgetId);
      if (!latest || latest.tenantId !== tenantId || latest.widgetId !== widgetId
        || latest.inventoryRevision !== inventoryRevision || latest.revision !== storedRevision.revision) return false;
      walletSnapshots.set(key, { ...snapshot, state: "ready" });
      return true;
    },
    async listLockedLicenseIds(tenantId, { licenseIds } = {}) {
      if (typeof tenantId !== "string" || !tenantId || !licenseIds || typeof licenseIds === "string"
        || typeof licenseIds[Symbol.iterator] !== "function"
        || (Array.isArray(licenseIds) && licenseIds.length > LICENSE_PASS_INVENTORY_CANDIDATE_LIMIT)) {
        throw invalid("LICENSE_PASS_STORAGE_INVALID", 503);
      }
      const candidates = new Set();
      let candidateCount = 0;
      for (const id of licenseIds) {
        if (++candidateCount > LICENSE_PASS_INVENTORY_CANDIDATE_LIMIT) throw invalid("LICENSE_PASS_STORAGE_INVALID", 503);
        candidates.add(assertPattern(id, LICENSE_ID, "LICENSE_PASS_STORAGE_INVALID", 503));
      }
      const locked = new Set();
      for (const entry of pool.values()) {
        if (entry.tenantId === tenantId && candidates.has(entry.licenseId)
          && (entry.state === "reserved" || entry.state === "assigned" || entry.state === "unavailable_already_leased" || entry.state === "quarantined_uncertain_create" || entry.state === "cooldown")) locked.add(entry.licenseId);
      }
      for (const reservation of reservations.values()) {
        if (reservation.tenantId !== tenantId || !candidates.has(reservation.licenseId)) continue;
        const allocation = allocations.get(reservation.reservationId);
        if (allocation?.tenantId === tenantId && ["reserved", "issued", "ambiguous"].includes(allocation.state)) {
          locked.add(reservation.licenseId);
        }
      }
      return [...locked].sort();
    },
    async readWalletInventoryStatus({ tenantId, widgetId, ownerSubjectId, ownerWalletAddress, inventoryRevision, nowMs, maxAgeMs = 30_000 }) {
      const config = definitions.get(widgetId);
      const snapshot = walletSnapshots.get(walletScopeKey(tenantId, widgetId));
      const refreshedAt = Date.parse(snapshot?.refreshedAt ?? "");
      const wallet = normalizedWalletAddress(ownerWalletAddress);
      const ready = Boolean(config && snapshot && config.tenantId === tenantId && config.widgetId === widgetId
        && config.scalableMode === true && config.explicitOptIn === true
        && config.ownerSubjectId === ownerSubjectId && normalizedWalletAddress(config.ownerWalletAddress) === wallet
        && config.inventoryRevision === inventoryRevision
        && snapshot.state === "ready" && snapshot.ownerSubjectId === ownerSubjectId
        && normalizedWalletAddress(snapshot.ownerWalletAddress) === wallet && snapshot.inventoryRevision === inventoryRevision
        && Number.isFinite(refreshedAt) && Number.isFinite(nowMs) && nowMs >= refreshedAt && nowMs - refreshedAt <= maxAgeMs);
      return { ready, refreshedAt: Number.isFinite(refreshedAt) ? new Date(refreshedAt).toISOString() : null };
    },
    async disablePoolEntry({ tenantId, entryId, updatedAt, widgetId }) {
      const entry = pool.get(poolKey(tenantId, entryId));
      if (!entry || entry.state !== "available" || (widgetId && entry.widgetId !== widgetId)) return false;
      Object.assign(entry, { ...(widgetId ? { widgetId: null } : {}), state: "disabled", reservationId: null, reservedUntil: null, updatedAt });
      return true;
    },
    async reservePoolEntry({ tenantId, reservationId, expiresAt, updatedAt }) {
      const candidate = poolEntries(tenantId).find((entry) => entry.state === "available" && entry.leaseState === "not_leased");
      if (!candidate) return { reserved: false, entry: null };
      Object.assign(candidate, { state: "reserved", reservationId, reservedUntil: expiresAt, updatedAt });
      return {
        reserved: true,
        entry: { entryId: candidate.entryId, licenseId: candidate.licenseId, alias: candidate.alias ?? null, leaseState: candidate.leaseState },
      };
    },
    async claimReservation({ reservation, job, publishedLicenseIds }) {
      if (!reservation || !job || reservation.tenantId !== job.tenantId || reservation.reservationId !== job.reservationId || reservation.state !== "reserved" || reservation.leaseCode !== null || job.status !== "queued" || job.reason !== null) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      const replayId = claims.get(claimKey(reservation.tenantId, reservation.widgetId, reservation.claimHash));
      if (replayId !== undefined) return { reserved: false, entry: null, existing: clone(reservations.get(replayId)) };
      if (reservations.has(reservation.reservationId)) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      const publishedIds = publishedLicenseIds === undefined ? null : publishedCandidateSet(publishedLicenseIds);
      if (reservation.scalableMode === true) {
        const config = definitions.get(reservation.widgetId);
        const snapshot = walletSnapshots.get(walletScopeKey(reservation.tenantId, reservation.widgetId));
        const nowMs = Date.parse(reservation.createdAt);
        const refreshedAt = Date.parse(snapshot?.refreshedAt ?? "");
        const snapshotFresh = Number.isFinite(nowMs) && Number.isFinite(refreshedAt) && nowMs >= refreshedAt && nowMs - refreshedAt <= 30_000;
        if (!config || config.tenantId !== reservation.tenantId || config.state !== "open" || config.scalableMode !== true
          || config.explicitOptIn !== true || config.hardLimit !== 0 || config.revision !== reservation.configRevision
          || config.inventoryRevision !== reservation.inventoryRevision || !matchesWidgetToken(config, reservation.tokenHash)
          || config.ownerSubjectId !== reservation.ownerSubjectId || normalizedWalletAddress(config.ownerWalletAddress) !== normalizedWalletAddress(reservation.ownerWalletAddress)
          || !snapshot || snapshot.state !== "ready" || snapshot.ownerSubjectId !== config.ownerSubjectId
          || snapshot.ownerWalletAddress !== config.ownerWalletAddress || snapshot.inventoryRevision !== config.inventoryRevision
          || (publishedIds ? false : !snapshotFresh)
          || (config.passExpiresAt && config.passExpiresAt <= reservation.createdAt)) return { reserved: false, entry: null, existing: null };
      } else if (reservation.policyVersion === 2) {
        const config = definitions.get(reservation.widgetId);
        const admitted = [...reservations.values()].filter(row => row.tenantId === reservation.tenantId && row.widgetId === reservation.widgetId).length;
        if (!config || config.tenantId !== reservation.tenantId || config.state !== "open" || config.revision !== reservation.configRevision || !matchesWidgetToken(config, reservation.tokenHash) || (config.passExpiresAt && config.passExpiresAt <= reservation.createdAt) || admitted >= config.hardLimit) return { reserved: false, entry: null, existing: null };
      }
      const claimNowMs = Date.parse(reservation.createdAt);
      let candidate;
      if (reservation.scalableMode === true) {
        const ranked = poolEntries(reservation.tenantId).filter((entry) => {
          if (entry.state !== "available" || entry.leaseState !== "not_leased") return false;
          if (publishedIds && !publishedIds.has(entry.licenseId)) return false;
          const cooldownUntil = readyCreateCooldowns.get(`${reservation.tenantId}:${entry.licenseId}`);
          if (typeof cooldownUntil === "string" && Date.parse(cooldownUntil) > claimNowMs) return false;
          const facts = walletFacts.get(walletFactKey(reservation.tenantId, reservation.widgetId, entry.licenseId));
          return entry.widgetId === reservation.widgetId && entry.ownerSubjectId === reservation.ownerSubjectId
            && normalizedWalletAddress(entry.ownerWalletAddress) === normalizedWalletAddress(reservation.ownerWalletAddress)
            && facts?.snapshotId === walletSnapshots.get(walletScopeKey(reservation.tenantId, reservation.widgetId))?.snapshotId
            && facts?.ownerSubjectId === reservation.ownerSubjectId
            && normalizedWalletAddress(facts?.ownerWalletAddress) === normalizedWalletAddress(reservation.ownerWalletAddress)
            && facts?.inventoryRevision === reservation.inventoryRevision;
        }).map((entry) => {
          const facts = walletFacts.get(walletFactKey(reservation.tenantId, reservation.widgetId, entry.licenseId));
          return {
            entry,
            observedLeaseEndAt: facts?.observedLeaseEndAt ?? null,
            addedAt: entry.addedAt,
            entryId: entry.entryId,
          };
        }).sort((left, right) => compareReadyLeaseCandidates(left, right, claimNowMs));
        candidate = ranked[0]?.entry ?? null;
      } else {
        candidate = poolEntries(reservation.tenantId).find((entry) => {
          if (entry.state !== "available" || entry.leaseState !== "not_leased") return false;
          if (publishedIds && !publishedIds.has(entry.licenseId)) return false;
          return reservation.policyVersion !== 2 || entry.widgetId === reservation.widgetId;
        }) ?? null;
      }
      if (!candidate) return { reserved: false, entry: null, existing: null };
      const facts = reservation.scalableMode === true ? walletFacts.get(walletFactKey(reservation.tenantId, reservation.widgetId, candidate.licenseId)) : null;
      const claimConfig = reservation.scalableMode === true ? definitions.get(reservation.widgetId) : null;
      const claimOverride = facts?.selectedGroupId && Array.isArray(claimConfig?.groupOverrides)
        ? claimConfig.groupOverrides.find(row => row?.groupId === facts.selectedGroupId)
        : null;
      const claimTerms = claimConfig ? validatedPassTerms({
        sharePercentage: claimConfig.sharePercentage,
        durationMonths: claimConfig.durationMonths,
        minUptimePercentage: claimConfig.minUptimePercentage,
        marketplaceOn: claimConfig.marketplaceOn,
        ...(claimOverride?.leaseTerms && typeof claimOverride.leaseTerms === "object" ? claimOverride.leaseTerms : {}),
      }) : null;
      const storedReservation = { ...clone(reservation), ...(claimTerms ? { termsSnapshot: claimTerms, selectedGroupId: facts?.selectedGroupId ?? null } : {}), entryId: candidate.entryId, licenseId: candidate.licenseId, alias: candidate.alias ?? null };
      const storedJob = { ...clone(job), ...(reservation.scalableMode === true ? { ownerSubjectId: reservation.ownerSubjectId, ownerWalletAddress: reservation.ownerWalletAddress } : {}), licenseId: candidate.licenseId };
      Object.assign(candidate, { state: "reserved", reservationId: reservation.reservationId, reservedUntil: reservation.expiresAt, updatedAt: reservation.updatedAt });
      reservations.set(reservation.reservationId, storedReservation);
      allocations.set(reservation.reservationId, {
        tenantId: reservation.tenantId,
        reservationId: reservation.reservationId,
        ...(reservation.scalableMode === true ? { ownerSubjectId: reservation.ownerSubjectId, ownerWalletAddress: reservation.ownerWalletAddress } : {}),
        state: "reserved",
        reason: null,
        leaseStartAt: null,
        leaseEndAt: null,
        sharePercentage: null,
        minUptimePercentage: null,
        createdAt: reservation.createdAt,
        updatedAt: reservation.updatedAt,
        reconciledAt: null,
      });
      claims.set(claimKey(reservation.tenantId, reservation.widgetId, reservation.claimHash), reservation.reservationId);
      jobs.set(job.jobId, storedJob);
      return {
        reserved: true,
        entry: { entryId: candidate.entryId, licenseId: candidate.licenseId, alias: candidate.alias ?? null, leaseState: candidate.leaseState },
        existing: null,
      };
    },
    async releasePoolEntry({ tenantId, entryId, reservationId, updatedAt }) {
      const entry = pool.get(poolKey(tenantId, entryId));
      if (!entry || entry.state !== "reserved" || entry.reservationId !== reservationId) return false;
      Object.assign(entry, { state: "available", reservationId: null, reservedUntil: null, updatedAt });
      return true;
    },
    async releaseUnstartedReservation({ tenantId, entryId, reservationId, reason, updatedAt }) {
      const record = reservations.get(reservationId);
      const entry = pool.get(poolKey(tenantId, entryId));
      const allocation = allocations.get(reservationId);
      // One synchronous compare-and-set: a late duplicate's session failure
      // cannot release a different request's already-started activation.
      if (!record || record.tenantId !== tenantId || record.entryId !== entryId || record.state !== "reserved" || record.updatedAt !== record.createdAt
        || !entry || entry.state !== "reserved" || entry.reservationId !== reservationId || allocation?.tenantId !== tenantId || allocation.state !== "reserved") return false;
      Object.assign(record, { state: "released", leaseCode: null, updatedAt });
      Object.assign(entry, { state: "available", reservationId: null, reservedUntil: null, updatedAt });
      Object.assign(allocation, { state: "failed_safe", reason, updatedAt });
      for (const job of jobs.values()) if (job.tenantId === tenantId && job.reservationId === reservationId && job.status === "queued") Object.assign(job, { status: "refused", reason, updatedAt });
      return true;
    },
    async acquireQuarantineSweep({ owner, nowAt, until }) {
      if ((quarantineScheduler.owner && quarantineScheduler.until > nowAt) || quarantineScheduler.nextAt > nowAt) return false;
      Object.assign(quarantineScheduler, { owner, until }); return true;
    },
    async releaseQuarantineSweep({ owner }) { if (quarantineScheduler.owner === owner) Object.assign(quarantineScheduler, { owner: null, until: null }); },
    async reserveQuarantineRead({ owner, nowAt, nextAt }) {
      if (quarantineScheduler.owner !== owner || quarantineScheduler.until <= nowAt || quarantineScheduler.nextAt > nowAt) return false;
      quarantineScheduler.nextAt = nextAt; return true;
    },
    async deferQuarantineRead({ owner, nextAt }) { if (quarantineScheduler.owner === owner && nextAt > quarantineScheduler.nextAt) quarantineScheduler.nextAt = nextAt; },
    async listQuarantineDue({ nowAt, initialCutoff, limit }) {
      return [...pool.values()].filter(row => row.state === "quarantined_uncertain_create"
        ? !["FOREIGN_LEASE", "ADOPTED_PENDING_ADMIN", "UNCERTAIN_REVOKE"].includes(row.quarantineReason) && (row.reconcileNextAt ? row.reconcileNextAt <= nowAt : row.quarantinedAt && row.quarantinedAt <= initialCutoff)
        : row.state === "cooldown" && row.cooldownUntil && row.cooldownUntil <= nowAt && (!row.reconcileNextAt || row.reconcileNextAt <= nowAt))
        .sort((a,b) => (a.reconcileNextAt ?? a.quarantinedAt ?? a.cooldownUntil).localeCompare(b.reconcileNextAt ?? b.quarantinedAt ?? b.cooldownUntil) || a.entryId.localeCompare(b.entryId))
        .slice(0,limit).map(row => ({ ...clone(row), reason: row.quarantineReason, nullReads: row.reconcileNullReads ?? 0, firstNullAt: row.reconcileFirstNullAt ?? null, lastReadAt: row.reconcileLastReadAt ?? null, nextAt: row.reconcileNextAt ?? null }));
    },
    async settleQuarantineRead({ owner, entry, nowAt, state, reason, nullReads, firstNullAt, nextAt, lease }) {
      const row = pool.get(poolKey(entry.tenantId, entry.entryId));
      if (quarantineScheduler.owner !== owner || quarantineScheduler.until <= nowAt || !row || row.state !== entry.state || row.updatedAt !== entry.updatedAt || row.quarantineReason === "UNCERTAIN_REVOKE") return false;
      Object.assign(row, { state, quarantineReason: reason, reconcileNullReads: nullReads, reconcileFirstNullAt: firstNullAt, reconcileLastReadAt: nowAt, reconcileNextAt: nextAt, updatedAt: nowAt });
      if (state === "available") Object.assign(row, { leaseState: "not_leased", reconcileNullReads: 0, reconcileFirstNullAt: null, reconcileLastReadAt: null, reconcileNextAt: null });
      if (entry.state === "cooldown" && state === "quarantined_uncertain_create") Object.assign(row, { quarantinedAt: nowAt, createStartAt: null, createLeaseIdHash: null, createDispatchedAt: null, createEndAt: null });
      else if (state === "quarantined_uncertain_create") row.quarantinedAt ??= nowAt;
      if (["FOREIGN_LEASE", "ADOPTED_PENDING_ADMIN"].includes(reason) || (state === "available" && entry.state === "quarantined_uncertain_create")) {
        const reservation = [...reservations.values()].filter(r => r.tenantId === entry.tenantId && r.entryId === entry.entryId && allocations.get(r.reservationId)?.state === "ambiguous").sort((a,b) => b.createdAt.localeCompare(a.createdAt) || b.reservationId.localeCompare(a.reservationId))[0];
        const allocation = reservation && allocations.get(reservation.reservationId);
        if (allocation) Object.assign(allocation, state === "available" ? { state: "released", reason: "RECONCILE_CONFIRMED_ABSENT", updatedAt: nowAt, reconciledAt: nowAt } : { reason, leaseStartAt: lease?.startAt ?? null, leaseEndAt: lease?.endAt ?? null, updatedAt: nowAt, reconciledAt: nowAt });
      }
      return true;
    },
    async recordCreateFacts({ tenantId, entryId, reservationId, ...facts }) {
      const entry = pool.get(poolKey(tenantId, entryId));
      if (!entry || !((entry.state === "reserved" && entry.reservationId === reservationId) || (entry.state === "available" && reservationId == null))) return false;
      Object.assign(entry, facts);
      return true;
    },
    async quarantineUncertainCreate({ tenantId, entryId, reservationId, updatedAt }) {
      const entry = pool.get(poolKey(tenantId, entryId));
      if (!entry || !((entry.state === "reserved" && entry.reservationId === reservationId) || (entry.state === "available" && reservationId == null))) return false;
      Object.assign(entry, { state: "quarantined_uncertain_create", reservationId: null, reservedUntil: null, quarantinedAt: updatedAt, quarantineReason: "UNCERTAIN_CREATE", reconcileNullReads: 0, reconcileFirstNullAt: null, reconcileLastReadAt: null, reconcileNextAt: null, updatedAt });
      return true;
    },
    async isUncertainCreateQuarantined({ tenantId, entryId }) {
      return pool.get(poolKey(tenantId, entryId))?.state === "quarantined_uncertain_create";
    },
    async retirePoolEntry({ tenantId, entryId, reservationId, updatedAt }) {
      const entry = pool.get(poolKey(tenantId, entryId));
      if (!entry || entry.state !== "reserved" || entry.reservationId !== reservationId) return false;
      Object.assign(entry, { state: "disabled", reservationId: null, reservedUntil: null, updatedAt });
      return true;
    },
    async assignPoolEntry({ tenantId, entryId, reservationId, updatedAt }) {
      const entry = pool.get(poolKey(tenantId, entryId));
      if (!entry || entry.state !== "reserved" || entry.reservationId !== reservationId) return false;
      Object.assign(entry, { state: "assigned", reservationId: null, reservedUntil: null, updatedAt });
      return true;
    },
    async assignReservation({ tenantId, entryId, reservationId, leaseCode, updatedAt, leaseStartAt = null, leaseEndAt = null, sharePercentage = null, minUptimePercentage = null }) {
      const record = reservations.get(reservationId);
      const entry = pool.get(poolKey(tenantId, entryId));
      if (!record || record.tenantId !== tenantId || record.entryId !== entryId || record.state !== "reserved" || !entry || entry.state !== "reserved" || entry.reservationId !== reservationId || typeof leaseCode !== "string" || leaseCode.length === 0) return false;
      Object.assign(record, { state: "assigned", leaseCode, updatedAt });
      Object.assign(entry, { state: "assigned", reservationId: null, reservedUntil: null, updatedAt });
      const allocation = allocations.get(reservationId);
      if (allocation) Object.assign(allocation, { state: "issued", reason: "READBACK_CONFIRMED", leaseStartAt, leaseEndAt, sharePercentage, minUptimePercentage, updatedAt });
      return true;
    },
    async quarantineInterruptedReservation({ tenantId, reservationId, expectedUpdatedAt, staleBefore, updatedAt }) {
      const record = reservations.get(reservationId);
      const entry = record && pool.get(poolKey(tenantId, record.entryId));
      const allocation = allocations.get(reservationId);
      if (staleBefore >= updatedAt || !record || record.tenantId !== tenantId || record.state !== "reserved" || record.leaseCode !== null || record.updatedAt !== expectedUpdatedAt || record.updatedAt <= record.createdAt || record.updatedAt > staleBefore || !entry || entry.state !== "reserved" || entry.reservationId !== reservationId || allocation?.tenantId !== tenantId || allocation.state !== "reserved") return false;
      Object.assign(record, { state: "released", updatedAt });
      Object.assign(entry, { state: "disabled", reservationId: null, reservedUntil: null, updatedAt });
      Object.assign(allocation, { state: "ambiguous", reason: "ACTIVATION_STALE", updatedAt });
      for (const job of jobs.values()) if (job.tenantId === tenantId && job.reservationId === reservationId && job.status === "queued") Object.assign(job, { status: "refused", reason: "ACTIVATION_STALE", updatedAt });
      return true;
    },
    async reconcileReservation({ tenantId, entryId, reservationId, leaseCode, updatedAt, leaseStartAt = null, leaseEndAt = null, sharePercentage = null, minUptimePercentage = null }) {
      const record = reservations.get(reservationId);
      const entry = pool.get(poolKey(tenantId, entryId));
      const allocation = allocations.get(reservationId);
      if (!record || record.tenantId !== tenantId || record.entryId !== entryId || record.state !== "released" || record.leaseCode !== null || !entry || entry.state !== "disabled" || !allocation || allocation.tenantId !== tenantId || allocation.state !== "ambiguous" || typeof leaseCode !== "string" || leaseCode.length === 0) return false;
      Object.assign(record, { state: "assigned", leaseCode, updatedAt });
      Object.assign(entry, { state: "assigned", reservationId: null, reservedUntil: null, updatedAt });
      Object.assign(allocation, { state: "issued", reason: "RECONCILED_READBACK_CONFIRMED", leaseStartAt, leaseEndAt, sharePercentage, minUptimePercentage, updatedAt, reconciledAt: updatedAt });
      return true;
    },
    async confirmLeaseAbsent({ tenantId, entryId, reservationId, reason, updatedAt, claimHash }) {
      const record = reservations.get(reservationId);
      const entry = pool.get(poolKey(tenantId, entryId));
      const allocation = allocations.get(reservationId);
      if (!record || record.tenantId !== tenantId || record.entryId !== entryId || record.leaseCode !== null) return false;
      if (!entry || !allocation || allocation.tenantId !== tenantId) return false;
      if (typeof claimHash !== "string" || !/^[0-9a-f]{64}$/.test(claimHash) || typeof reason !== "string" || !/^[A-Z0-9_]{1,80}$/.test(reason)) return false;
      if (record.state === "released" && record.claimHash === claimHash && entry.state === "available" && entry.reservationId == null && allocation.state === "released" && allocation.reason === reason) return true;
      const inflight = record.state === "reserved" && entry.state === "reserved" && entry.reservationId === reservationId && allocation.state === "reserved";
      const retired = record.state === "released" && entry.state === "disabled" && entry.reservationId == null && allocation.state === "ambiguous";
      if (!inflight && !retired) return false;
      const previousKey = claimKey(record.tenantId, record.widgetId, record.claimHash);
      const nextKey = claimKey(record.tenantId, record.widgetId, claimHash);
      if (claims.has(nextKey) && claims.get(nextKey) !== reservationId) return false;
      if (claims.get(previousKey) === reservationId) claims.delete(previousKey);
      claims.set(nextKey, reservationId);
      Object.assign(record, { state: "released", claimHash, leaseCode: null, updatedAt });
      Object.assign(entry, { state: "available", reservationId: null, reservedUntil: null, updatedAt });
      Object.assign(allocation, { state: "released", reason, updatedAt, reconciledAt: updatedAt });
      for (const job of jobs.values()) if (job.tenantId === tenantId && job.reservationId === reservationId && job.status === "queued") Object.assign(job, { status: "refused", reason, updatedAt });
      return true;
    },
    async releaseForeignLease({ tenantId, entryId, reservationId, reason, updatedAt, claimHash, poolState }) {
      const record = reservations.get(reservationId);
      const entry = pool.get(poolKey(tenantId, entryId));
      const allocation = allocations.get(reservationId);
      if (!record || record.tenantId !== tenantId || record.entryId !== entryId || !entry || !allocation || allocation.tenantId !== tenantId) return false;
      if (typeof claimHash !== "string" || !/^[0-9a-f]{64}$/.test(claimHash) || typeof reason !== "string" || !/^[A-Z0-9_]{1,80}$/.test(reason)) return false;
      if (!["available", "unavailable_already_leased", "assigned"].includes(poolState)) return false;
      if (record.state === "released" && record.leaseCode == null && record.claimHash === claimHash && entry.state === poolState && entry.reservationId == null && allocation.state === "released" && allocation.reason === reason) return true;
      const issued = record.state === "assigned" && typeof record.leaseCode === "string" && record.leaseCode.length > 0 && entry.state === "assigned" && entry.reservationId == null && allocation.state === "issued";
      const retired = record.state === "released" && record.leaseCode == null && entry.state === "disabled" && entry.reservationId == null && allocation.state === "ambiguous";
      const inflight = record.state === "reserved" && record.leaseCode == null && entry.state === "reserved" && entry.reservationId === reservationId && allocation.state === "reserved";
      const held = record.state === "released" && record.leaseCode == null && entry.state === "assigned" && entry.reservationId == null && allocation.state === "released" && allocation.reason === reason;
      if (!issued && !retired && !inflight && !held) return false;
      const previousKey = claimKey(record.tenantId, record.widgetId, record.claimHash);
      const nextKey = claimKey(record.tenantId, record.widgetId, claimHash);
      if (claims.has(nextKey) && claims.get(nextKey) !== reservationId) return false;
      if (claims.get(previousKey) === reservationId) claims.delete(previousKey);
      claims.set(nextKey, reservationId);
      Object.assign(record, { state: "released", claimHash, leaseCode: null, updatedAt });
      Object.assign(entry, { state: poolState, reservationId: null, reservedUntil: null, updatedAt });
      Object.assign(allocation, { state: "released", reason, leaseStartAt: null, leaseEndAt: null, sharePercentage: null, minUptimePercentage: null, updatedAt, reconciledAt: updatedAt });
      for (const job of jobs.values()) if (job.tenantId === tenantId && job.reservationId === reservationId && job.status === "queued") Object.assign(job, { status: "refused", reason, updatedAt });
      return true;
    },
    async readRevocation({ tenantId, reservationId }) {
      const row = revocations.get(poolKey(tenantId, reservationId));
      return row ? { state: row.state, reasonCode: row.reasonCode, revokedAt: row.revokedAt, lockUntil: row.lockUntil, attemptCount: row.attemptCount } : null;
    },
    async resolveOperatorRevoke({ licenseId = null, leadId = null, allocationId = null }) {
      const mapping = leadId ? operatorLeads.get(leadId.toLowerCase()) : null;
      const matches = [...reservations.values()].filter(r => (leadId ? mapping?.tenantId === r.tenantId && mapping?.reservationId === r.reservationId : r.licenseId === licenseId)
        && (!allocationId || r.reservationId === allocationId) && allocations.has(r.reservationId) && (r.state === "assigned" || (r.state === "released" && isRevokedAllocationReason(allocations.get(r.reservationId)?.reason))));
      const active = matches.filter(r => r.state === "assigned");
      if (active.length > 1 || (active.length === 0 && matches.length !== 1)) return null;
      const r = active[0] ?? matches[0], entry = pool.get(poolKey(r.tenantId, r.entryId));
      return entry ? { tenantId: r.tenantId, reservationId: r.reservationId, poolState: entry.state } : null;
    },
    async operatorRevokeKey({ keyHash }) { return operatorKeys.get(keyHash) ?? null; },
    async reserveOperatorRevokeKey({ keyHash, targetHash, createdAt, lockOwner, lockUntil }) {
      if (!operatorKeys.has(keyHash)) operatorKeys.set(keyHash, { targetHash, tenantId: null, reservationId: null, resultJson: null, lockOwner: null, lockUntil: null });
      const row = operatorKeys.get(keyHash);
      const acquired = row.targetHash === targetHash && !row.resultJson && (!row.lockUntil || row.lockUntil <= createdAt);
      if (acquired) Object.assign(row, { lockOwner, lockUntil });
      return { ...row, acquired };
    },
    async bindOperatorRevokeKey({ keyHash, targetHash, lockOwner, tenantId, reservationId }) {
      const row = operatorKeys.get(keyHash);
      if (!row || row.targetHash !== targetHash || row.lockOwner !== lockOwner || (row.tenantId && (row.tenantId !== tenantId || row.reservationId !== reservationId))) return false;
      Object.assign(row, { tenantId, reservationId });
      return true;
    },
    async finishOperatorRevokeKey({ keyHash, targetHash, lockOwner, result }) {
      const row = operatorKeys.get(keyHash);
      if (!row || row.targetHash !== targetHash || row.lockOwner !== lockOwner || row.resultJson) return false;
      if (["dry_run", "revoked", "refused", "reissued"].includes(result.status)) row.resultJson = JSON.stringify(result);
      Object.assign(row, { lockOwner: null, lockUntil: null });
      return true;
    },
    async beginOperatorRevokeAudit(record) { operatorAudit.set(record.auditId, { ...record, status: "unknown_retry", providerEndCalled: false }); return true; },
    async markOperatorRevokeEnd({ auditId }) { const row = operatorAudit.get(auditId); if (!row) return false; row.providerEndCalled = true; return true; },
    async finishOperatorRevokeAudit({ auditId, status, reasonCode, finishedAt }) { const row = operatorAudit.get(auditId); if (!row) return false; Object.assign(row, { status, reasonCode, finishedAt }); return true; },
    async operatorReservation({ tenantId, reservationId }) {
      const r = reservations.get(reservationId), entry = r && pool.get(poolKey(tenantId, r.entryId));
      return r?.tenantId === tenantId && entry ? { tenantId, reservationId, poolState: entry.state } : null;
    },
    async bindOperatorLead({ leadId, tenantId, reservationId }) {
      if (typeof leadId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(leadId) || operatorLeads.has(leadId.toLowerCase()) || reservations.get(reservationId)?.tenantId !== tenantId) return false;
      operatorLeads.set(leadId.toLowerCase(), { tenantId, reservationId });
      return true;
    },
    async readSafeRevocation({ tenantId, reservationId }) {
      const row = revocations.get(poolKey(tenantId, reservationId));
      return row ? { provider_attempted_at: row.providerAttemptedAt, provider_succeeded_at: row.providerSucceededAt ?? null } : null;
    },
    async noteRevocationProviderSuccess({ tenantId, reservationId, lockOwner, succeededAt }) {
      const row = revocations.get(poolKey(tenantId, reservationId));
      if (!row || row.lockOwner !== lockOwner || !row.providerAttemptedAt) return false;
      row.providerSucceededAt = succeededAt;
      return true;
    },
    async noteRevocationReadbackConfirmed({ tenantId, reservationId, lockOwner, confirmedAt }) {
      const row = revocations.get(poolKey(tenantId, reservationId));
      if (!row || row.lockOwner !== lockOwner || !row.providerAttemptedAt) return false;
      row.providerConfirmedAt = confirmedAt;
      return true;
    },
    async quarantineUncertainRevoke({ tenantId, entryId, reservationId, lockOwner, updatedAt }) {
      const row = revocations.get(poolKey(tenantId, reservationId));
      const entry = pool.get(poolKey(tenantId, entryId));
      if (!row || row.lockOwner !== lockOwner || !entry || !(entry.state === "assigned" || (entry.state === "quarantined_uncertain_create" && entry.quarantineReason === "UNCERTAIN_REVOKE"))) return false;
      Object.assign(entry, { state: "quarantined_uncertain_create", quarantineReason: "UNCERTAIN_REVOKE", quarantinedAt: updatedAt, updatedAt });
      return true;
    },
    async acquireRevocationLock({ tenantId, reservationId, reasonCode, lockOwner, lockUntil, nowAt }) {
      if (!LICENSE_PASS_REVOKE_REASONS.includes(reasonCode) || typeof lockOwner !== "string" || !/^[0-9a-f]{32}$/.test(lockOwner)) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      assertStamp(nowAt);
      assertStamp(lockUntil);
      const record = reservations.get(reservationId);
      if (!record || record.tenantId !== tenantId || record.state !== "assigned" || !record.leaseCode) return false;
      const key = poolKey(tenantId, reservationId);
      const current = revocations.get(key);
      if (current && (current.state !== "pending" || current.lockUntil > nowAt)) return false;
      revocations.set(key, { state: "pending", reasonCode, lockOwner, lockUntil, attemptCount: (current?.attemptCount ?? 0) + 1, providerAttemptedAt: current?.providerAttemptedAt ?? null, providerSucceededAt: current?.providerSucceededAt ?? null, providerConfirmedAt: current?.providerConfirmedAt ?? null, revokedAt: null, createdAt: current?.createdAt ?? nowAt, updatedAt: nowAt });
      return true;
    },
    async noteRevocationProviderAttempt({ tenantId, reservationId, lockOwner, attemptedAt }) {
      const row = revocations.get(poolKey(tenantId, reservationId));
      if (!row || row.state !== "pending" || row.lockOwner !== lockOwner) return false;
      Object.assign(row, { providerAttemptedAt: attemptedAt, updatedAt: attemptedAt });
      return true;
    },
    async releaseRevocationLock({ tenantId, reservationId, lockOwner, updatedAt }) {
      const row = revocations.get(poolKey(tenantId, reservationId));
      if (!row || row.state !== "pending" || row.lockOwner !== lockOwner) return false;
      Object.assign(row, { lockUntil: updatedAt, updatedAt });
      return true;
    },
    async revokeIssuedReservation({ tenantId, entryId, reservationId, licenseId, reason, poolLeaseState, lockOwner, updatedAt, safeReadback = false, cooldownUntil = null }) {
      if (!LICENSE_PASS_REVOKED_REASONS.includes(reason) || !["not_leased", "unknown"].includes(poolLeaseState)) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      assertStamp(updatedAt);
      const record = reservations.get(reservationId);
      const entry = pool.get(poolKey(tenantId, entryId));
      const allocation = allocations.get(reservationId);
      const ledger = revocations.get(poolKey(tenantId, reservationId));
      const { reservation: R, allocation: A, pool: P } = LICENSE_PASS_REVOKE_TRANSITIONS;
      // One synchronous compare-and-set over every row, the same preconditions
      // the D1 batch's first statement carries.
      if (!record || record.tenantId !== tenantId || record.entryId !== entryId || record.licenseId !== licenseId || record.state !== R.from || !record.leaseCode
        || !allocation || allocation.tenantId !== tenantId || allocation.state !== A.from
        || !entry || entry.licenseId !== licenseId || (entry.state !== P.from && !(safeReadback && entry.state === "quarantined_uncertain_create" && entry.quarantineReason === "UNCERTAIN_REVOKE")) || entry.reservationId
        || ledger?.state !== "pending" || ledger.lockOwner !== lockOwner || (safeReadback && !ledger.providerSucceededAt && !ledger.providerConfirmedAt)) return { revoked: false, revokedAt: null };
      Object.assign(record, { state: R.to, leaseCode: null, updatedAt });
      Object.assign(allocation, { state: A.to, reason, updatedAt, reconciledAt: updatedAt });
      Object.assign(entry, { state: safeReadback ? "cooldown" : P.to, ...(safeReadback ? { cooldownUntil } : {}), leaseState: poolLeaseState, reservationId: null, reservedUntil: null, updatedAt });
      Object.assign(ledger, { state: "revoked", revokedAt: updatedAt, lockOwner: null, lockUntil: null, updatedAt });
      return { revoked: true, revokedAt: updatedAt };
    },
    async markPoolOccupancy({ tenantId, widgetId, updatedAt, boundLicenseIds = [], availableLicenseIds = [] }) {
      const bound = new Set(boundLicenseIds);
      const available = new Set(availableLicenseIds.filter(id => !bound.has(id)));
      for (const entry of pool.values()) {
        if (entry.tenantId !== tenantId || entry.widgetId !== widgetId || entry.reservationId) continue;
        if (bound.has(entry.licenseId) && (entry.state === "available" || entry.state === "disabled")) {
          Object.assign(entry, { state: "unavailable_already_leased", reservationId: null, reservedUntil: null, updatedAt });
        } else if (available.has(entry.licenseId) && entry.state === "unavailable_already_leased") {
          Object.assign(entry, { state: "available", updatedAt });
        }
      }
      return true;
    },
    async insertReservation({ reservation, job }) {
      const existing = claims.get(claimKey(reservation.tenantId, reservation.widgetId, reservation.claimHash));
      if (existing) return { inserted: false, existing: clone(reservations.get(existing)) };
      reservations.set(reservation.reservationId, clone(reservation));
      allocations.set(reservation.reservationId, {
        tenantId: reservation.tenantId,
        reservationId: reservation.reservationId,
        state: reservation.state === "assigned" ? "issued" : "reserved",
        reason: null,
        leaseStartAt: null,
        leaseEndAt: null,
        sharePercentage: null,
        minUptimePercentage: null,
        createdAt: reservation.createdAt,
        updatedAt: reservation.updatedAt,
        reconciledAt: null,
      });
      claims.set(claimKey(reservation.tenantId, reservation.widgetId, reservation.claimHash), reservation.reservationId);
      jobs.set(job.jobId, clone(job));
      return { inserted: true, existing: null };
    },
    async readReservationById(reservationId) {
      return clone(reservations.get(reservationId));
    },
    async readReservationByClaim({ tenantId, widgetId, claimHash }) {
      const reservationId = claims.get(claimKey(tenantId, widgetId, claimHash));
      return reservationId === undefined ? null : clone(reservations.get(reservationId));
    },
    async readReservationByIdForTenant({ tenantId, reservationId }) {
      const row = reservations.get(reservationId);
      return row?.tenantId === tenantId ? clone(row) : null;
    },
    async readReservationIdentityById(reservationId) {
      const row = reservations.get(reservationId);
      return row ? { tenantId: row.tenantId, widgetId: row.widgetId } : null;
    },
    async readReservationByProof({ tenantId, widgetId, reservationId, claimHash }) {
      const row = reservations.get(reservationId);
      return row?.tenantId === tenantId && row.widgetId === widgetId && row.claimHash === claimHash ? clone(row) : null;
    },
    async listReservations(tenantId, { limit, widgetId }) {
      return [...reservations.values()]
        .filter((record) => record.tenantId === tenantId && (!widgetId || record.widgetId === widgetId))
        .sort((left, right) => (left.createdAt === right.createdAt ? right.reservationId.localeCompare(left.reservationId) : right.createdAt.localeCompare(left.createdAt)))
        .slice(0, limit)
        .map(clone);
    },
    async expireReservations(nowIso) {
      assertStamp(nowIso);
      let expired = 0;
      for (const record of [...reservations.values()].slice(0, LICENSE_PASS_MAX_EXPIRY_SWEEP)) {
        if (record.state !== "reserved" || record.expiresAt > nowIso) continue;
        if (record.updatedAt > record.createdAt) {
          record.state = "released";
          record.updatedAt = nowIso;
          const held = pool.get(poolKey(record.tenantId, record.entryId));
          if (held?.reservationId === record.reservationId) Object.assign(held, { state: "disabled", reservationId: null, reservedUntil: null, updatedAt: nowIso });
          const allocation = allocations.get(record.reservationId);
          if (allocation?.state === "reserved") Object.assign(allocation, { state: "ambiguous", reason: "ACTIVATION_STALE", updatedAt: nowIso });
          expired += 1;
          continue;
        }
        record.state = "expired";
        record.updatedAt = nowIso;
        expired += 1;
        const allocation = allocations.get(record.reservationId);
        if (allocation && allocation.state === "reserved") Object.assign(allocation, { state: "released", reason: "RESERVATION_EXPIRED", updatedAt: nowIso });
        const entry = pool.get(poolKey(record.tenantId, record.entryId));
        if (entry && entry.state === "reserved" && entry.reservationId === record.reservationId) {
          Object.assign(entry, { state: "available", reservationId: null, reservedUntil: null, updatedAt: nowIso });
        }
      }
      // A process can die after reserving the pool row and before persisting the
      // reservation. Once its deadline passes, return that genuinely orphaned
      // row to rotation. A terminal reservation is deliberately left held: its
      // provider result may have committed before the local response was lost,
      // so making that license claimable again would risk a duplicate lease.
      for (const entry of pool.values()) {
        if (entry.state !== "reserved" || entry.reservedUntil > nowIso) continue;
        const reservation = reservations.get(entry.reservationId);
        if (reservation) continue;
        Object.assign(entry, { state: "available", reservationId: null, reservedUntil: null, updatedAt: nowIso });
      }
      return expired;
    },
    async renewReservation({ reservationId, expectedExpiresAt, expiresAt, updatedAt }) {
      assertStamp(expectedExpiresAt);
      assertStamp(expiresAt);
      assertStamp(updatedAt);
      const record = reservations.get(reservationId);
      const entry = record ? pool.get(poolKey(record.tenantId, record.entryId)) : null;
      if (!record || record.state !== "reserved" || record.expiresAt !== expectedExpiresAt || record.expiresAt <= updatedAt || expiresAt <= expectedExpiresAt || !entry || entry.state !== "reserved" || entry.reservationId !== reservationId || entry.reservedUntil !== expectedExpiresAt || entry.reservedUntil <= updatedAt) return false;
      Object.assign(record, { expiresAt, updatedAt });
      Object.assign(entry, { reservedUntil: expiresAt, updatedAt });
      return true;
    },
    async updateReservation({ reservationId, state, leaseCode, updatedAt }) {
      const record = reservations.get(reservationId);
      if (!record || record.state !== "reserved") return false;
      Object.assign(record, { state, leaseCode, updatedAt });
      return true;
    },
    async updateJob({ tenantId, jobId, status, reason, updatedAt }) {
      const job = jobs.get(jobId);
      if (!job || job.tenantId !== tenantId || job.status !== "queued") return false;
      Object.assign(job, { status, reason, updatedAt });
      return true;
    },
    async listJobs(tenantId, { limit, widgetId }) {
      return [...jobs.values()]
        .filter((job) => job.tenantId === tenantId && (!widgetId || reservations.get(job.reservationId)?.widgetId === widgetId))
        .sort((left, right) => (left.createdAt === right.createdAt ? right.jobId.localeCompare(left.jobId) : right.createdAt.localeCompare(left.createdAt)))
        .slice(0, limit)
        .map(clone);
    },
    async readJobByReservation({ tenantId, reservationId }) {
      const matches = [...jobs.values()].filter((job) => job.tenantId === tenantId && job.reservationId === reservationId);
      matches.sort((left, right) => (left.createdAt === right.createdAt ? right.jobId.localeCompare(left.jobId) : right.createdAt.localeCompare(left.createdAt)));
      return clone(matches[0]);
    },
    async readAllocation(reservationId) {
      return clone(allocations.get(reservationId));
    },
    async readAllocationForTenant({ tenantId, reservationId }) {
      const row = allocations.get(reservationId);
      return row?.tenantId === tenantId ? clone(row) : null;
    },
    async listAllocations(tenantId, { limit, widgetId }) {
      return [...allocations.values()]
        .filter((row) => row.tenantId === tenantId && (!widgetId || reservations.get(row.reservationId)?.widgetId === widgetId))
        .sort((left, right) => (left.createdAt === right.createdAt ? right.reservationId.localeCompare(left.reservationId) : right.createdAt.localeCompare(left.createdAt)))
        .slice(0, limit)
        .map(clone);
    },
    async updateAllocation({ tenantId, reservationId, state, reason = null, leaseStartAt = null, leaseEndAt = null, sharePercentage = null, minUptimePercentage = null, updatedAt, reconciledAt = null }) {
      const allocation = allocations.get(reservationId);
      if (!allocation || allocation.tenantId !== tenantId || !ALLOCATION_TRANSITIONS[allocation.state]?.has(state)) return false;
      Object.assign(allocation, { state, reason, leaseStartAt, leaseEndAt, sharePercentage, minUptimePercentage, updatedAt, reconciledAt });
      return true;
    },
    async insertAllocation(allocation) {
      allocations.set(allocation.reservationId, clone(allocation));
      return true;
    },
    async putReadyCreateCooldown({ tenantId, licenseId, cooldownUntil } = {}) {
      if (typeof tenantId !== "string" || typeof licenseId !== "string" || typeof cooldownUntil !== "string") return false;
      readyCreateCooldowns.set(`${tenantId}:${licenseId}`, cooldownUntil);
      return true;
    },
  });
}

/**
 * Build the feature.
 *
 * `sessions` is the BFF's account session boundary (its `requireSession` also
 * enforces the account's own plan capability, so this module does not repeat
 * that decision). `readOwnedLicenses(session, licenseIds)` is the account-scoped
 * provider read the pool and the activation readback both use; it must reject a
 * license the account does not own rather than returning a row. `request` is the
 * provider transport handed to the gated write. `auditLog` is optional so a
 * test can build the module without one.
 *
 * `writeGate` is a seam, not a switch. Production passes nothing, so the gate is
 * the provider contract's own `licensePassWriteGate`, which refuses while
 * `LICENSE_PASS_WRITE_APPROVED` is false. A test injects an enabling gate to
 * prove this is not the only lock: the command contract carries its own
 * `liveAccepted: false`, which `writeLicensePassLease` checks independently of
 * the gate, so even a gate that reports `enabled` cannot reach the transport and
 * the activation is recorded as the same refusal a policy gate produces.
 */
export function createLicensePass({
  store,
  sessions,
  readOwnedLicenses,
  request = null,
  auditLog = null,
  env = {},
  now = () => Date.now(),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  origin = null,
  widgetScriptPath = LICENSE_PASS_WIDGET_ROOT_PATH,
  writeGate = licensePassWriteGate,
  settingsCommand = LICENSE_PASS_SETTINGS_COMMAND,
  command = LICENSE_PASS_CREATE_LEASE_COMMAND,
  providerSessionForTenant = null,
  resolveTenantOwner = null,
  readWalletInventory = null,
  readWalletPassOptions = null,
  validateWalletSelection = null,
  readLeaseCode = null,
  readQuarantineLease = null,
  readQuarantineListRow = null,
  readLicenseIdentities = null,
  rateLimit = null,
  createToken = createLicensePassToken,
  readPublishedInventory = null,
  readPublishedInventoryGeneration = null,
  sendReadyQueue = null,
  verifyReadyAdmission = null,
  verifyRevocation = null,
} = {}) {
  if (!store || typeof store.claimReservation !== "function" || typeof store.renewReservation !== "function" || typeof store.assignReservation !== "function" || typeof store.releaseUnstartedReservation !== "function") throw new Error("LICENSE_PASS_STORE_REQUIRED");
  if (!sessions || typeof sessions.requireSession !== "function") throw new Error("LICENSE_PASS_SESSIONS_REQUIRED");
  if (typeof writeGate !== "function") throw new Error("LICENSE_PASS_WRITE_GATE_REQUIRED");

  const sendOpsAlert = createLicensePassOpsAlert({ env, now });
  async function alertQuarantine(kind, entry, reason) {
    console.warn(JSON.stringify({ event: "license_pass_ops_alert", kind, tenantId: entry.tenantId, entryId: entry.entryId }));
    await sendOpsAlert({ kind, entry, reason });
  }
  const operatorCapability = Object.freeze({});
  const ownerTermsCapability = Object.freeze({});
  const stamp = () => new Date(now()).toISOString();
  const requestWindows = new Map();
  const issuanceWindows = new Map();
  function mintedWidgetToken() {
    // Callers that supply a token (the public demo) must still meet the public
    // credential shape. A value outside that shape is a wiring fault, not a
    // visitor error.
    return assertPattern(createToken(), TOKEN, "LICENSE_PASS_TOKEN_INVALID", 500);
  }
  function scalableWriteCommands() {
    if (settingsCommand?.liveAccepted === true && command?.liveAccepted === true) {
      return { settingsCommand, command };
    }
    return walletInventoryLicensePassWriteCommands({ env });
  }
  function effectiveWriteGate({ scalable = false } = {}) {
    const gate = writeGate({ env, scalable });
    if (gate?.enabled !== true) return { enabled: false, reason: gate?.reason ?? "WRITE_NOT_APPROVED" };
    const commands = scalable ? scalableWriteCommands() : { settingsCommand, command };
    if (commands.settingsCommand?.liveAccepted !== true || commands.command?.liveAccepted !== true) return { enabled: false, reason: "WRITE_NOT_APPROVED" };
    return gate;
  }
  function writeCommandsFor({ scalable = false } = {}) {
    return scalable ? scalableWriteCommands() : { settingsCommand, command };
  }
  const record = (event) => {
    // The audit boundary refuses an unknown event type, and a refused audit
    // write must never fail the claim it describes.
    try { auditLog?.record?.(event); } catch { /* observability only */ }
  };

  async function requireSession(context) {
    const session = await sessions.requireSession(context);
    const tenantId = tenantOf(session);
    const owner = await ownerIdentity(tenantId);
    if (owner && (session.subjectId !== owner.subjectId || normalizedWallet(session.walletAddress) !== owner.walletAddress)) throw invalid("LICENSE_PASS_OWNER_REQUIRED", 403);
    return { session, tenantId };
  }

  async function ownerIdentity(tenantId) {
    if (typeof resolveTenantOwner !== "function") {
      if (env.NODE_ENV === "production") throw invalid("LICENSE_PASS_OWNER_IDENTITY_UNAVAILABLE", 503);
      return null;
    }
    let owner;
    try { owner = await resolveTenantOwner(tenantId); } catch { throw invalid("LICENSE_PASS_OWNER_IDENTITY_UNAVAILABLE", 503); }
    const walletAddress = normalizedWallet(owner?.walletAddress);
    if (!owner || owner.tenantId !== tenantId || typeof owner.subjectId !== "string" || owner.subjectId.length === 0 || !walletAddress) {
      throw invalid("LICENSE_PASS_OWNER_IDENTITY_UNAVAILABLE", 503);
    }
    return Object.freeze({ tenantId, subjectId: owner.subjectId, walletAddress });
  }

  async function assertProviderOwner(session, tenantId) {
    const owner = await ownerIdentity(tenantId);
    const walletAddress = normalizedWallet(session?.walletAddress);
    if (!session || session.tenantId !== tenantId || !walletAddress || (owner && (session.subjectId !== owner.subjectId || walletAddress !== owner.walletAddress)) || typeof session.accessToken !== "string" || session.accessToken.length === 0) {
      throw invalid("LICENSE_PASS_SESSION_INVALID", 401);
    }
    return owner ?? Object.freeze({ tenantId, subjectId: session.subjectId ?? "test-session", walletAddress });
  }

  function assertExplicitTarget(row, licenseId, ownerWalletAddress) {
    if (!row || row.id !== licenseId || normalizedWallet(row.ownerWalletAddress) !== ownerWalletAddress
      || row.isLeased !== false || row.isBound !== false || row.flagged !== false || row.inTransit !== false
      || deriveLicenseLeaseState(row) !== "not_leased") {
      throw invalid("LICENSE_PASS_TARGET_NOT_ELIGIBLE", 409);
    }
  }

  async function readReservation(tenantId, reservationId) {
    if (typeof store.readReservationByIdForTenant === "function") return store.readReservationByIdForTenant({ tenantId, reservationId });
    const row = await store.readReservationById(reservationId);
    return row?.tenantId === tenantId ? row : null;
  }

  async function readAllocation(tenantId, reservationId) {
    if (typeof store.readAllocationForTenant === "function") return store.readAllocationForTenant({ tenantId, reservationId });
    const row = typeof store.readAllocation === "function" ? await store.readAllocation(reservationId) : null;
    return row?.tenantId === tenantId ? row : null;
  }

  async function readActivationJob(tenantId, reservationId) {
    if (typeof store.readJobByReservation === "function") return store.readJobByReservation({ tenantId, reservationId });
    const listed = await store.listJobs(tenantId, { limit: LICENSE_PASS_MAX_ACTIVITY });
    return listed.find((candidate) => candidate.reservationId === reservationId) ?? null;
  }

  async function getProviderSession(tenantId) {
    if (typeof providerSessionForTenant !== "function") throw invalid("PROVIDER_SESSION_UNAVAILABLE", 503);
    let session;
    try { session = await providerSessionForTenant(tenantId); } catch { throw invalid("PROVIDER_SESSION_UNAVAILABLE", 503); }
    await assertProviderOwner(session, tenantId);
    return session;
  }

  const createHardeningEnabled = () => !["0", "false", "off"].includes(String(env.NODEHUB_LICENSE_PASS_CREATE_HARDENING ?? "").trim().toLowerCase());

  function scalableModeEnabled() {
    return env.NODEHUB_LICENSE_PASS_SCALABLE_ENABLED === "1";
  }

  async function assertSessionStillOwner(session, tenantId) {
    const current = await getProviderSession(tenantId);
    if (current.subjectId !== session?.subjectId || normalizedWallet(current.walletAddress) !== normalizedWallet(session?.walletAddress)) {
      throw invalid("LICENSE_PASS_OWNER_REQUIRED", 403);
    }
    return current;
  }

  async function publishedPassCandidates(tenantId) {
    if (typeof readPublishedInventory !== "function") throw invalid("LICENSE_PASS_BUSY", 503);
    let published;
    try {
      published = await readPublishedInventory(tenantId);
    } catch (error) {
      if (error?.code === "LICENSE_PASS_BUSY") throw error;
      throw invalid("LICENSE_PASS_BUSY", 503);
    }
    if (published == null) throw invalid("LICENSE_PASS_BUSY", 503);
    if (!Number.isSafeInteger(published.generation) || published.generation < 1 || !Array.isArray(published.licenseIds)) {
      throw invalid("LICENSE_PASS_BUSY", 503);
    }
    const ids = [];
    const seen = new Set();
    for (const id of published.licenseIds) {
      if (typeof id !== "string" || !LICENSE_ID.test(id) || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    return ids;
  }

  async function freshWalletInventory(session, tenantId, { forceRefresh = true, config = null } = {}) {
    if (!scalableModeEnabled()) throw invalid("LICENSE_PASS_SCALABLE_DISABLED", 503);
    if (typeof readWalletInventory !== "function") throw invalid("LICENSE_PASS_INVENTORY_READ_UNAVAILABLE", 503);
    const owner = await ownerIdentity(tenantId);
    if (!owner || session?.subjectId !== owner.subjectId || normalizedWallet(session?.walletAddress) !== owner.walletAddress) throw invalid("LICENSE_PASS_OWNER_REQUIRED", 403);
    let inventory;
    try {
      inventory = await readWalletInventory(session, {
        forceRefresh,
        assertSession: async () => assertSessionStillOwner(session, tenantId),
      });
    } catch (error) {
      if (error?.code?.startsWith?.("LICENSE_PASS_")) throw error;
      throw invalid("LICENSE_PASS_INVENTORY_READ_UNAVAILABLE", 503);
    }
    if (!inventory || inventory.owner?.subjectId !== owner.subjectId
      || normalizedWallet(inventory.owner?.walletAddress) !== owner.walletAddress) throw invalid("LICENSE_PASS_OWNER_IDENTITY_UNAVAILABLE", 503);
    const groupOverrides = config?.groupOverrides ?? [];
    const inventoryLimit = config?.inventoryLimit ?? 1000;
    const passSnapshotMaxAgeMs = inventory.snapshot?.coverage?.passSnapshotMaxAgeMs;
    const passTerms = Number.isInteger(config?.sharePercentage)
      && Number.isInteger(config?.durationMonths)
      && Number.isInteger(config?.minUptimePercentage)
      && typeof config?.marketplaceOn === "boolean"
      ? {
        sharePercentage: config.sharePercentage,
        durationMonths: config.durationMonths,
        minUptimePercentage: config.minUptimePercentage,
        marketplaceOn: config.marketplaceOn,
      }
      : null;
    const prepared = prepareWalletInventorySelection({
      owner,
      snapshot: inventory.snapshot,
      groups: inventory.groups,
      walletSettings: licensePassWalletSettingsForIssuance(inventory.walletSettings, config),
      groupOverrides,
      passTerms,
      inventoryLimit,
      now: now(),
      ...(Number.isSafeInteger(passSnapshotMaxAgeMs) ? { maxAgeMs: passSnapshotMaxAgeMs } : {}),
    });
    let durableLockedLicenseIds;
    let cooldownLicenseIds = [];
    try {
      if (typeof store.listLockedLicenseIds !== "function") throw new Error("LICENSE_PASS_INVENTORY_LOCKS_UNAVAILABLE");
      // Only currently eligible provider candidates can be selected. Read locks
      // for every such candidate before applying the 1,000-entry ceiling, so
      // historical locks still cannot starve refill slots.
      durableLockedLicenseIds = await store.listLockedLicenseIds(tenantId, {
        licenseIds: (function* eligibleLicenseIds() {
          for (const candidate of prepared.eligible) yield candidate.licenseId;
        })(),
      });
      if (typeof store.listReadyCreateCooldownLicenseIds === 'function') {
        cooldownLicenseIds = await store.listReadyCreateCooldownLicenseIds(tenantId, {
          licenseIds: prepared.eligible.map(row => row.licenseId), nowAt: stamp(),
        });
      }
    } catch {
      throw invalid("LICENSE_PASS_INVENTORY_LOCKS_UNAVAILABLE", 503);
    }
    if (!Array.isArray(durableLockedLicenseIds)) throw invalid("LICENSE_PASS_INVENTORY_LOCKS_UNAVAILABLE", 503);
    return selectPreparedWalletInventory(prepared, {
      durableLockedLicenseIds,
      cooldownLicenseIds,
      inventoryLimit,
    });
  }

  async function ownerWalletOptions(session, tenantId) {
    const unavailable = { available: false, groups: [], defaults: null };
    if (!scalableModeEnabled() || typeof readWalletPassOptions !== "function") return unavailable;
    const owner = await ownerIdentity(tenantId);
    if (!owner || session?.subjectId !== owner.subjectId || normalizedWallet(session?.walletAddress) !== owner.walletAddress) return unavailable;
    try {
      const options = await readWalletPassOptions(session, {
        assertSession: async () => assertSessionStillOwner(session, tenantId),
      });
      if (options?.owner?.subjectId !== owner.subjectId
        || normalizedWallet(options?.owner?.walletAddress) !== owner.walletAddress
        || !Array.isArray(options.groups)) return unavailable;
      const seen = new Set();
      const groups = options.groups.map(group => {
        if (!group || typeof group.id !== "string" || !group.id || seen.has(group.id)
          || !Array.isArray(group.licenseIds) || group.licenseIds.some(id => typeof id !== "string")) throw invalid("LICENSE_PASS_GROUP_MEMBERSHIP_UNAVAILABLE", 503);
        seen.add(group.id);
        return {
          groupId: group.id,
          name: typeof group.name === "string" && group.name.trim() ? group.name.trim().slice(0, 128) : group.id,
          licenseCount: group.licenseIds.length,
        };
      }).sort((left, right) => left.name.localeCompare(right.name) || left.groupId.localeCompare(right.groupId));
      const settings = options.walletSettings;
      if (!settings || !Number.isSafeInteger(settings.licenseLeaseDefaultSharePercentage)
        || !Number.isSafeInteger(settings.licenseLeaseDefaultDurationMonths)
        || !Number.isSafeInteger(settings.licenseLeaseDefaultMinUptimePercentage)
        || typeof settings.licenseMarketplaceOn !== "boolean") return unavailable;
      const defaults = validatedPassTerms({
        sharePercentage: settings.licenseLeaseDefaultSharePercentage,
        durationMonths: settings.licenseLeaseDefaultDurationMonths,
        minUptimePercentage: settings.licenseLeaseDefaultMinUptimePercentage,
        marketplaceOn: settings.licenseMarketplaceOn,
      });
      return { available: true, groups, defaults };
    } catch {
      return unavailable;
    }
  }

  async function persistWalletInventory(config, selected) {
    if (typeof store.syncWalletInventory !== "function") throw invalid("LICENSE_PASS_INVENTORY_STORE_UNAVAILABLE", 503);
    const refreshedAt = stamp();
    const synced = await store.syncWalletInventory({
      tenantId: config.tenantId,
      widgetId: config.widgetId,
      ownerSubjectId: selected.ownerSubjectId,
      ownerWalletAddress: selected.ownerWalletAddress,
      inventoryRevision: config.inventoryRevision,
      snapshotId: createId("lps"),
      refreshedAt,
      entries: selected.entries.map(entry => ({
        ...entry,
        entryId: createId("lpe", { preferFirst: entry.hasLeaseWindow !== true }),
        leaseState: "not_leased",
        observedLeaseEndAt: typeof entry.observedLeaseEndAt === "string" && entry.observedLeaseEndAt.length > 0
          ? entry.observedLeaseEndAt
          : null,
      })),
    });
    if (synced !== true) throw invalid("LICENSE_PASS_INVENTORY_REVISION_CONFLICT", 409);
    return selected;
  }

  async function assertWalletOwnerSession(session, tenantId, { requireFeature = true } = {}) {
    if (requireFeature && !scalableModeEnabled()) throw invalid("LICENSE_PASS_SCALABLE_DISABLED", 503);
    const owner = await ownerIdentity(tenantId);
    if (!owner || session?.tenantId !== tenantId || session.subjectId !== owner.subjectId
      || normalizedWallet(session.walletAddress) !== owner.walletAddress) throw invalid("LICENSE_PASS_OWNER_REQUIRED", 403);
    return owner;
  }

  async function refreshWalletConfig(session, config, { forceRefresh = true } = {}) {
    const selected = await freshWalletInventory(session, config.tenantId, { forceRefresh, config });
    // A refresh replaces which licenses are eligible. It does not replace the
    // pass's saved lease terms with the wallet's current defaults. That copy
    // turned a 45/12/55 marketplace-off pass into the wallet's marketplace
    // floor (share 50, marketplace on) and the next create sent those numbers.
    const durable = await currentConfig(config.tenantId, config.widgetId);
    if (!durable) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
    await persistWalletInventory(durable, selected);
    return { config: durable, selected };
  }

  function licensePassNeedsGroupRecheck(config, reservation) {
    return (Array.isArray(config?.groupOverrides) && config.groupOverrides.length > 0) || reservation?.selectedGroupId != null;
  }

  async function validateWalletTarget(session, tenantId, reservation, config, onRead = null, { pointOnly = false, signal, deadlineAt } = {}) {
    if (typeof validateWalletSelection !== "function") throw invalid("LICENSE_PASS_TARGET_READ_UNAVAILABLE", 503);
    let verified;
    try {
      verified = await validateWalletSelection(session, {
        licenseId: reservation.licenseId,
        groupId: reservation.selectedGroupId ?? null,
        ownerWalletAddress: reservation.ownerWalletAddress,
        includeGroups: licensePassNeedsGroupRecheck(config, reservation),
        // The pass definition is the terms source once it exists. Wallet
        // settings are not read again on this path; the selected-license row
        // is the eligibility read.
        includeWalletSettings: false,
        ...(pointOnly ? { pointOnly: true } : {}),
        onRead, signal, deadlineAt,
        assertSession: async () => assertSessionStillOwner(session, tenantId),
      });
    } catch (error) {
      if (error?.code?.startsWith?.("LICENSE_PASS_")) throw error;
      throw invalid("LICENSE_PASS_TARGET_READ_UNAVAILABLE", 503);
    }
    const owner = await ownerIdentity(tenantId);
    if (!verified || verified.owner?.subjectId !== owner?.subjectId
      || normalizedWallet(verified.owner?.walletAddress) !== owner?.walletAddress
      || reservation.ownerSubjectId !== owner?.subjectId
      || normalizedWallet(reservation.ownerWalletAddress) !== owner?.walletAddress) throw invalid("LICENSE_PASS_OWNER_REQUIRED", 403);
    if (classifyLicenseOccupancy({ safeReadback: env.NODEHUB_LICENSE_PASS_REVOKE_SAFE_READBACK === "1", row: verified.target, nowMs: now() }).occupancy === "bound") throw invalid("LICENSE_PASS_ALREADY_LEASED", 409);
    assertExplicitTarget(verified.target, reservation.licenseId, owner.walletAddress);
    const configuredOverrides = config.groupOverrides ?? [];
    const overrides = Array.isArray(configuredOverrides)
      ? configuredOverrides.map(row => ({ groupId: row?.groupId, terms: row?.leaseTerms }))
      : configuredOverrides;
    const revalidated = revalidateLicensePassGroupOverride({
      licenseId: reservation.licenseId,
      verifiedGroups: verified.groups,
      groupOverrides: overrides,
      passTerms: {
        sharePercentage: config.sharePercentage,
        durationMonths: config.durationMonths,
        minUptimePercentage: config.minUptimePercentage,
        marketplaceOn: config.marketplaceOn,
      },
      walletSettings: licensePassWalletSettingsForIssuance(verified.walletSettings, config),
      reservation: {
        selectedGroupId: reservation.selectedGroupId ?? null,
        terms: reservation.termsSnapshot,
      },
    });
    if (!revalidated.ok) {
      if (revalidated.code === LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION.AMBIGUOUS) {
        throw invalid("LICENSE_PASS_GROUP_OVERRIDE_AMBIGUOUS", 409);
      }
      if (revalidated.code === LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION.GROUP_CHANGED) {
        throw invalid("LICENSE_PASS_GROUP_MEMBERSHIP_CHANGED", 409);
      }
      if (revalidated.code === LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION.TERMS_CHANGED) {
        throw invalid("LICENSE_PASS_TERMS_CHANGED", 409);
      }
      if (revalidated.code === LICENSE_PASS_GROUP_OVERRIDE_REVALIDATION.TERMS_INVALID) {
        throw invalid("LICENSE_PASS_GROUP_OVERRIDE_INVALID", 409);
      }
      throw invalid("LICENSE_PASS_GROUP_OVERRIDE_INVALID", 503);
    }
    return { owner, target: verified.target, terms: revalidated.terms };
  }

  function assertScalableConfig(config, reservation, requestOrigin = null) {
    if (!scalableModeEnabled()) throw invalid("LICENSE_PASS_SCALABLE_DISABLED", 503);
    if (!config || config.policyVersion !== 2 || config.scalableMode !== true || config.explicitOptIn !== true
      || config.hardLimit !== 0 || config.state !== "open" || !Array.isArray(config.allowedOrigins)
      || !Number.isSafeInteger(config.inventoryLimit) || config.inventoryLimit < 1 || config.inventoryLimit > 1000
      || !reservation.ownerSubjectId || !normalizedWallet(reservation.ownerWalletAddress)
      || config.ownerSubjectId !== reservation.ownerSubjectId
      || normalizedWallet(config.ownerWalletAddress) !== normalizedWallet(reservation.ownerWalletAddress)
      || config.revision !== reservation.configRevision || config.inventoryRevision !== reservation.inventoryRevision) throw invalid("LICENSE_PASS_POLICY_REQUIRED", 403);
    if (config.passExpiresAt && Date.parse(config.passExpiresAt) <= now()) throw invalid("LICENSE_PASS_EXPIRED", 403);
    if (requestOrigin !== null) assertWalletInventoryPolicy(config, { origin: requestOrigin, now: now() });
  }

  async function freshOwnedTarget(session, tenantId, licenseId, { strict = false, requireEligible = true } = {}) {
    const owner = await assertProviderOwner(session, tenantId);
    if (typeof readOwnedLicenses !== "function") throw invalid("LICENSE_PASS_TARGET_READ_UNAVAILABLE", 503);
    let rows;
    try { rows = await readOwnedLicenses(session, [licenseId]); } catch { throw invalid("LICENSE_PASS_TARGET_READ_UNAVAILABLE", 503); }
    const target = Array.isArray(rows) ? rows.find(row => row?.id === licenseId) ?? null : null;
    if (!target || target.id !== licenseId || normalizedWallet(target.ownerWalletAddress) !== owner.walletAddress) throw invalid("LICENSE_PASS_TARGET_NOT_OWNED", 403);
    if (requireEligible && strict) assertExplicitTarget(target, licenseId, owner.walletAddress);
    else if (requireEligible && !evaluateLicensePassEligibility({ licenseId, row: target, ownerWalletAddress: owner.walletAddress }).eligible) throw invalid("LICENSE_PASS_TARGET_NOT_ELIGIBLE", 409);
    return { owner, target };
  }

  async function currentConfig(tenantId, widgetId = null) {
    if (widgetId) assertPattern(widgetId, WIDGET_ID, "LICENSE_PASS_WIDGET_NOT_FOUND", 404);
    const config = widgetId ? await store.readConfigByWidget(widgetId) : await store.readConfig(tenantId);
    if (widgetId && (!config || config.tenantId !== tenantId)) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
    return config ?? null;
  }

  async function ownerData(tenantId, widgetId = null, empty = false) {
    const config = empty ? null : await currentConfig(tenantId, widgetId);
    const selector = config?.policyVersion === 2 ? { widgetId: config.widgetId } : {};
    const [counts, poolEntries] = await Promise.all([store.countPool(tenantId, selector), store.listPool(tenantId, { limit: 10000, ...selector })]);
    const stockOnly = config?.scalableMode === true && existingCodesOnly();
    if (stockOnly) counts.available = typeof store.countReadyLeases === "function" ? await store.countReadyLeases({ tenantId, widgetId: config.widgetId, verifiedAfter: verifiedStockAfter(), requireMatchingTerms: true }) : 0;
    const gate = effectiveWriteGate({ scalable: config?.scalableMode === true });
    const inventoryStatus = config?.scalableMode === true && typeof store.readWalletInventoryStatus === "function"
      ? await store.readWalletInventoryStatus({
        tenantId,
        widgetId: config.widgetId,
        ownerSubjectId: config.ownerSubjectId,
        ownerWalletAddress: config.ownerWalletAddress,
        inventoryRevision: config.inventoryRevision,
        nowMs: now(),
      })
      : config?.scalableMode === true ? { ready: false, refreshedAt: null } : null;
    const configuredTerms = resolveLicensePassTerms({ requested: config ? {
      sharePercentage: config.sharePercentage,
      durationMonths: config.durationMonths,
      minUptimePercentage: config.minUptimePercentage,
      marketplaceOn: config.marketplaceOn,
    } : undefined });
    return {
      existingCodesOnly: stockOnly,
      widget: configView(config, { origin, widgetScriptPath }),
      pool: counts,
      inventory: config?.scalableMode === true ? {
        ready: stockOnly ? counts.available > 0 : inventoryStatus.ready,
        refreshedAt: inventoryStatus.refreshedAt,
        limit: config.inventoryLimit,
        availableCount: stockOnly || inventoryStatus.ready ? counts.available : 0,
      } : null,
      poolEntries: poolEntries.map((entry) => ({
        entryId: entry.entryId,
        licenseId: entry.licenseId,
        alias: entry.alias ?? null,
        state: entry.state,
        leaseState: entry.leaseState,
        allocatable: entry.state === "available" && entry.leaseState === "not_leased",
        reservedUntil: entry.reservedUntil ?? null,
        updatedAt: entry.updatedAt,
      })),
      defaults: { ...LICENSE_PASS_DEFAULT_TERMS },
      admissions: config?.policyVersion === 2 && config.scalableMode !== true ? await store.countAdmissions(tenantId, config.widgetId) : null,
      terms: { ...shareView(configuredTerms.sharePercentage), sharePercentage: configuredTerms.sharePercentage, durationMonths: configuredTerms.durationMonths, minUptimePercentage: configuredTerms.minUptimePercentage, marketplaceOn: configuredTerms.marketplaceOn },
      termBounds: { sharePercentage: { ...LICENSE_PASS_TERM_BOUNDS.sharePercentage }, durationMonths: { ...LICENSE_PASS_TERM_BOUNDS.durationMonths }, minUptimePercentage: { ...LICENSE_PASS_TERM_BOUNDS.minUptimePercentage } },
      writeGate: { enabled: gate.enabled, reason: gate.reason },
      reservationTtlMs: LICENSE_PASS_RESERVATION_TTL_MS,
      actions: [...LICENSE_PASS_ACTIONS],
    };
  }

  async function checkRequestRate({ tenantId, widgetId, walletAddress, clientKey, readyStock = false, verifiedDemand = false }) {
    const safeKey = safeClientKey(clientKey);
    if (typeof rateLimit === "function") {
      let allowed;
      try { allowed = await rateLimit({ tenantId, widgetId, walletAddress, clientKey: safeKey, now: now() }); }
      catch { throw invalid("LICENSE_PASS_RATE_LIMITED", 429); }
      // A limiter that is unavailable or returns an unrecognised shape must not
      // silently become an allow. The seam is deliberately boolean so a
      // provider/storage outage fails closed at the public boundary.
      if (allowed !== true) throw invalid("LICENSE_PASS_RATE_LIMITED", 429);
    }
    if (readyStock && store.durable === true) {
      let allowed = false;
      try { allowed = await store.consumeReadyAdmission?.({ tenantId, widgetId, clientKey: safeKey, nowAt: now(), verifiedDemand }); } catch { /* missing schema/storage fails closed before a stock claim */ }
      if (allowed !== true) throw invalid("LICENSE_PASS_RATE_LIMITED", 429);
      return;
    }
    const current = now();
    const key = `${tenantId}:${walletAddress}:${widgetId}:${safeKey}`;
    const minute = rateWindow(current, 60_000);
    const burst = rateWindow(current, 10_000);
    for (const [entryKey, value] of requestWindows) {
      if (value.minute < minute - 60_000 || value.burst < burst - 10_000) requestWindows.delete(entryKey);
    }
    for (const [entryKey, value] of issuanceWindows) {
      if (value < minute - 60_000) issuanceWindows.delete(entryKey);
    }
    if (!requestWindows.has(key) && requestWindows.size >= LICENSE_PASS_MAX_RATE_KEYS) throw invalid("LICENSE_PASS_RATE_LIMITED", 429);
    const record = requestWindows.get(key) ?? { minute, minuteCount: 0, burst, burstCount: 0 };
    if (record.minute !== minute) { record.minute = minute; record.minuteCount = 0; }
    if (record.burst !== burst) { record.burst = burst; record.burstCount = 0; }
    record.minuteCount += 1;
    record.burstCount += 1;
    requestWindows.set(key, record);
    if (record.minuteCount > (readyStock && verifiedDemand ? 120 : LICENSE_PASS_MAX_REQUESTS_PER_MINUTE) || record.burstCount > (readyStock && verifiedDemand ? 64 : LICENSE_PASS_MAX_REQUESTS_PER_TEN_SECONDS)) throw invalid("LICENSE_PASS_RATE_LIMITED", 429);
    const issuanceKey = `${tenantId}:${walletAddress}:${widgetId}:${minute}`;
    const issued = issuanceWindows.get(issuanceKey) ?? 0;
    if (issued >= LICENSE_PASS_MAX_ISSUANCES_PER_WINDOW) throw invalid("LICENSE_PASS_RATE_LIMITED", 429);
    issuanceWindows.set(issuanceKey, issued + 1);
  }

  async function updateAllocation({ tenantId, reservationId, state, reason, updatedAt, metadata = {} }) {
    if (typeof store.updateAllocation !== "function") return false;
    return store.updateAllocation({ tenantId, reservationId, state, reason, updatedAt, ...metadata });
  }

  async function activateReservation({ session, tenantId, reservationId, publicResponse = false, requestOrigin = null, presentedTokenHash = null, priorPhases = null }) {
    const issuePhases = [];
    if (publicResponse && Array.isArray(priorPhases)) {
      for (const row of priorPhases) {
        if (!row || typeof row.phase !== "string" || !/^[a-z]{3,16}$/.test(row.phase)) continue;
        if (!Number.isInteger(row.ms) || row.ms < 0 || row.ms > 120_000) continue;
        issuePhases.push({ phase: row.phase, ms: row.ms });
      }
    }
    const markPhase = (phase, startedAt, durationMs = null) => {
      if (!publicResponse) return;
      const ms = durationMs == null ? Math.round(performance.now() - startedAt) : durationMs;
      if (!Number.isFinite(ms) || ms < 0 || ms > 120_000) return;
      issuePhases.push({ phase, ms });
    };
    const noteRead = (phase, ms) => markPhase(phase, 0, ms);
    let scalable = false;
    const logIssuePhases = () => {
      if (!publicResponse || issuePhases.length === 0) return;
      console.log(JSON.stringify({ event: "license_pass_issue_phases", scalable: scalable === true, phases: issuePhases }));
    };
    const lookupStarted = performance.now();
    let reservation = await readReservation(tenantId, reservationId);
    markPhase("lookup", lookupStarted);
    if (!reservation) throw invalid("LICENSE_PASS_PASS_NOT_FOUND", 404);
    const at = stamp();
    const createdAgeMs = now() - Date.parse(reservation.createdAt);
    const freshClaim = reservation.state === "reserved"
      && reservation.updatedAt === reservation.createdAt
      && Number.isFinite(createdAgeMs)
      && createdAgeMs >= 0
      && createdAgeMs < LICENSE_PASS_FRESH_CLAIM_MS;
    if (!freshClaim) {
      const sweepStarted = performance.now();
      await store.expireReservations(at);
      markPhase("sweep", sweepStarted);
      const reloadStarted = performance.now();
      reservation = await readReservation(tenantId, reservationId);
      markPhase("reload", reloadStarted);
      if (!reservation) throw invalid("LICENSE_PASS_PASS_NOT_ACTIVE", 409);
    }
    const allocation = await readAllocation(tenantId, reservationId);
    if (reservation.state === "assigned") {
      try { await store.assignPoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: at }); } catch { /* safe readback remains authoritative */ }
      const settled = await readReservation(tenantId, reservationId);
      const operation = await readAllocation(tenantId, reservationId);
      if (!settled || settled.state !== "assigned" || typeof settled.leaseCode !== "string" || settled.leaseCode.length === 0) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      if (publicResponse) {
        // Use the durable settlement timestamp so an idempotent replay returns
        // byte-for-byte stable metadata even when the second request arrives
        // much later. The code itself is still returned only on this requester
        // path; owner/admin responses below explicitly omit it.
        return { data: { leaseCode: settled.leaseCode, issuedAt: operation?.updatedAt ?? settled.updatedAt, leaseEndsAt: operation?.leaseEndAt ?? null, ...shareView(operation?.sharePercentage), minimumUptimePercentage: operation?.minUptimePercentage ?? null } };
      }
      return { data: reservationView(settled, { nowMs: now(), replayed: false, generation: "completed", generationReason: "READBACK_CONFIRMED", includeLicenseId: true, allocation: operation ?? allocation }) };
    }
    // Pending work from an earlier release must not bypass stock-only mode.
    if (reservation.scalableMode === true && existingCodesOnly()) throw invalid("LICENSE_PASS_GENERATION_DISABLED", 503);
    if (reservation.state !== "reserved") {
      // Expiry can settle a stale in-flight activation as released while its
      // provider result remains ambiguous. Preserve the caller's idempotency
      // key so the visitor retries the same reservation instead of rotating
      // into a second admission while the pass still has budget.
      if (allocation?.state === "ambiguous") throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      throw invalid("LICENSE_PASS_PASS_NOT_ACTIVE", 409);
    }
    const factsStarted = performance.now();
    const [job, config] = await Promise.all([
      readActivationJob(tenantId, reservationId),
      currentConfig(tenantId, reservation.widgetId),
    ]);
    markPhase("facts", factsStarted);
    scalable = reservation.scalableMode === true;
    const gate = effectiveWriteGate({ scalable });
    const providerReadsReady = scalable
      ? typeof readWalletInventory === "function" && typeof validateWalletSelection === "function"
      : typeof readOwnedLicenses === "function";
    const refusal = gate?.enabled === true && typeof request === "function" && providerReadsReady ? null : gate?.enabled === true ? "TRANSPORT_UNAVAILABLE" : gate?.reason ?? "WRITE_NOT_APPROVED";
    if (env.NODE_ENV === "production" && store.durable !== true) throw invalid("LICENSE_PASS_DURABLE_STORE_REQUIRED", 503);
    if (refusal !== null) {
      if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason: refusal, updatedAt: at });
      await updateAllocation({ tenantId, reservationId, state: "failed_safe", reason: refusal, updatedAt: at });
      record({ eventType: "license_pass_generation_refused", accountId: tenantId, metadata: { reason: refusal } });
      throw invalid("LICENSE_PASS_GENERATION_DISABLED", 503);
    }

    if (scalable) assertScalableConfig(config, reservation, publicResponse ? requestOrigin : null);
    else {
      assertPassPilot(config, env, now());
      assertCap1PilotLicense(env, [reservation.licenseId], now());
      if (config.policyVersion !== 2 || config.state !== "open" || (config.passExpiresAt && Date.parse(config.passExpiresAt) <= now())) throw invalid("LICENSE_PASS_POLICY_REQUIRED", 403);
    }
    if (publicResponse) {
      if (!scalable) assertPassPolicy(config, { origin: requestOrigin, now: now() });
      if (!matchesWidgetToken(config, presentedTokenHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
    }
    let terms = resolveLicensePassTerms({ requested: reservation.termsSnapshot ?? (config ? {
      sharePercentage: config.sharePercentage,
      durationMonths: config.durationMonths,
      minUptimePercentage: config.minUptimePercentage,
      marketplaceOn: config.marketplaceOn,
    } : undefined) });

    // `updatedAt > createdAt` is the durable in-flight marker. A fresh marker
    // rejects a duplicate request; a stale marker is quarantined, never retried.
    const createdAtMs = Date.parse(reservation.createdAt);
    const updatedAtMs = Date.parse(reservation.updatedAt);
    const nowMs = now();
    if (updatedAtMs > createdAtMs) {
      if (nowMs - updatedAtMs < LICENSE_PASS_ACTIVATION_GRACE_MS) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      const staleAt = stamp();
      const retired = await store.retirePoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: staleAt });
      if (retired) {
        await store.updateReservation({ reservationId, state: "released", leaseCode: null, updatedAt: staleAt });
        await updateAllocation({ tenantId, reservationId, state: "ambiguous", reason: "ACTIVATION_STALE", updatedAt: staleAt });
        if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason: "ACTIVATION_STALE", updatedAt: staleAt });
      }
      record({ eventType: "license_pass_generation_refused", accountId: tenantId, metadata: { reason: "ACTIVATION_STALE" } });
      throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
    }
    const activationStartedAt = new Date(Math.max(nowMs, updatedAtMs + 1)).toISOString();
    const activationExpiresAt = new Date(Math.max(Date.parse(reservation.expiresAt), nowMs) + LICENSE_PASS_ACTIVATION_GRACE_MS).toISOString();
    // The eligibility read needs the license id from the claim and does not
    // write. Start it now so it overlaps the fence instead of waiting for the
    // renew round trip. Provider settings and CREATE still wait until the
    // fence and this read have both succeeded.
    let eligibilityPromise = null;
    if (scalable && session) {
      const prevalidateStarted = performance.now();
      eligibilityPromise = validateWalletTarget(session, tenantId, reservation, config, noteRead).then((verified) => {
        markPhase("prevalidate", prevalidateStarted);
        return verified;
      }, (error) => {
        markPhase("prevalidate", prevalidateStarted);
        throw error;
      });
      eligibilityPromise.catch(() => {});
    }
    const renewStarted = performance.now();
    const renewed = await store.renewReservation({ reservationId, expectedExpiresAt: reservation.expiresAt, expiresAt: activationExpiresAt, updatedAt: activationStartedAt });
    markPhase("renew", renewStarted);
    if (!renewed) {
      const current = await readReservation(tenantId, reservationId);
      if (current?.state !== "reserved") throw invalid("LICENSE_PASS_PASS_NOT_ACTIVE", 409);
      throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
    }
    const rereadStarted = performance.now();
    reservation = await readReservation(tenantId, reservationId);
    markPhase("reread", rereadStarted);
    if (!reservation || reservation.state !== "reserved" || reservation.updatedAt !== activationStartedAt) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);

    let createCommandDispatched = false;
    const settleActivationFailure = async (error, { prewrite = false } = {}) => {
      logIssuePhases();
      if (error?.code === "LICENSE_PASS_ALREADY_LEASED" && typeof store.releaseForeignLease === "function") {
        let released;
        try {
          released = await store.releaseForeignLease({
            tenantId,
            entryId: reservation.entryId,
            reservationId,
            reason: "PREEXISTING_LEASE",
            updatedAt: activationStartedAt,
            claimHash: await preexistingClaimHash(reservationId),
            poolState: "unavailable_already_leased",
          });
        } catch { released = false; }
        if (released) {
          if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason: "PREEXISTING_LEASE", updatedAt: activationStartedAt });
          record({ eventType: "license_pass_generation_refused", accountId: tenantId, metadata: { reason: "PREEXISTING_LEASE" } });
          throw error;
        }
        throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      }
      // The first scalable validation happens before the first provider write.
      // A create is ambiguous only after the guarded path actually dispatches
      // its request. A matching error code alone is not enough: a final guard
      // can reject locally after settings were written but before CREATE.
      const confirmedAbsent = error?.code === "LEASE_CODE_NOT_PRESENT";
      const termsMismatch = error?.termsMismatch === true;
      const ambiguous = createCommandDispatched && (confirmedAbsent || ["LICENSE_PASS_GENERATION_UNCONFIRMED", "LEASE_CODE_GENERATION_UNCONFIRMED", "LEASE_CODE_READBACK_FAILED", "LEASE_CODE_READBACK_INVALID", "LEASE_CODE_READBACK_MISMATCH", "LEASE_CODE_UNCONFIRMED_ABSENT"].includes(error?.code));
      const providerCode = typeof error?.providerCode === "string" ? error.providerCode : null;
      const reportedPercentage = value => Number.isInteger(value) ? value : null;
      if (termsMismatch) {
        console.error(JSON.stringify({
          event: "license_pass_readback_terms_mismatch",
          expectedSharePercentage: reportedPercentage(error.expectedSharePercentage),
          expectedMinUptimePercentage: reportedPercentage(error.expectedMinUptimePercentage),
          observedSharePercentage: reportedPercentage(error.observedSharePercentage),
          observedMinUptimePercentage: reportedPercentage(error.observedMinUptimePercentage),
        }));
      }
      console.error(JSON.stringify({
        event: "license_pass_activation_failed",
        code: typeof error?.code === "string" ? error.code : "UNKNOWN",
        ...(providerCode ? { providerCode } : {}),
        dispatched: createCommandDispatched,
      }));
      // A completed lease read that returned null is not an ambiguous write,
      // but only after CREATE was dispatched. A local guard can reject the
      // create request before that flag is set; issueLeaseCode still reads
      // back and reports the same null. That row stays failed_safe so the
      // claim is not rotated. Legacy dispensers stay quarantined either way:
      // releasing one would also give back a hard-limit admission.
      if (!prewrite && createCommandDispatched && confirmedAbsent && reservation.scalableMode === true && typeof store.confirmLeaseAbsent === "function") {
        let released = false;
        try {
          released = await store.confirmLeaseAbsent({
            tenantId,
            entryId: reservation.entryId,
            reservationId,
            reason: "PROVIDER_LEASE_ABSENT",
            updatedAt: activationStartedAt,
            claimHash: await absentClaimHash(reservationId),
          });
        } catch { /* a failed absence write stays quarantined */ }
        if (released) {
          if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason: "PROVIDER_LEASE_ABSENT", updatedAt: activationStartedAt });
          record({ eventType: "license_pass_generation_refused", accountId: tenantId, metadata: { reason: "PROVIDER_LEASE_ABSENT" } });
          throw invalid("LICENSE_PASS_GENERATION_FAILED", 502);
        }
      }
      const targetIneligible = error?.code === "LICENSE_PASS_TARGET_NOT_ELIGIBLE" || (createHardeningEnabled() && (error?.code === "LICENSE_PASS_PRECREATE_GUARD_FAILED" || error?.createOutcome === "refused"));
      const reason = termsMismatch ? "READBACK_TERMS_MISMATCH" : targetIneligible ? "TARGET_NOT_ELIGIBLE" : prewrite ? "PREWRITE_REVALIDATION_FAILED" : ambiguous
        ? (!publicResponse && error?.code === "LICENSE_PASS_GENERATION_UNCONFIRMED" ? "READBACK_NOT_CONFIRMED" : "PROVIDER_OUTCOME_AMBIGUOUS")
        : (error?.code === "LEASE_CODE_SETTINGS_WRITE_FAILED" ? "SETTINGS_WRITE_FAILED" : createCommandDispatched ? "PROVIDER_CREATE_REFUSED" : "CREATE_NOT_DISPATCHED");
      if (ambiguous && createHardeningEnabled()) {
        const quarantined = await store.quarantineUncertainCreate?.({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: activationStartedAt });
        if (!quarantined) await store.retirePoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: activationStartedAt });
      } else if (ambiguous || targetIneligible) await store.retirePoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: activationStartedAt });
      else await store.releasePoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: activationStartedAt });
      await store.updateReservation({ reservationId, state: "released", leaseCode: null, updatedAt: activationStartedAt });
      await updateAllocation({ tenantId, reservationId, state: ambiguous ? "ambiguous" : "failed_safe", reason, updatedAt: activationStartedAt });
      if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason, updatedAt: activationStartedAt });
      record({ eventType: "license_pass_generation_refused", accountId: tenantId, metadata: { reason } });
      if (prewrite) throw error;
      throw invalid(ambiguous ? "LICENSE_PASS_GENERATION_UNCONFIRMED" : "LICENSE_PASS_GENERATION_FAILED", 502);
    };

    let targetSession;
    let targetRows;
    let target;
    if (scalable && eligibilityPromise) {
      try {
        targetSession = session;
        if (!publicResponse) await assertProviderOwner(targetSession, tenantId);
        const verified = await eligibilityPromise;
        target = verified.target;
        terms = verified.terms;
      } catch (error) {
        await settleActivationFailure(error, { prewrite: true });
      }
    } else if (scalable) {
      try {
        const sessionStarted = performance.now();
        // Public request already loaded this session immediately before
        // activation. Reusing it avoids a second owner round trip before the
        // eligibility read. A caller that did not load one still does.
        targetSession = session ?? await getProviderSession(tenantId);
        if (!session) markPhase("session", sessionStarted);
        if (!publicResponse) await assertProviderOwner(targetSession, tenantId);
        const started = performance.now();
        const verified = await validateWalletTarget(targetSession, tenantId, reservation, config, noteRead);
        markPhase("prevalidate", started);
        target = verified.target;
        terms = verified.terms;
      } catch (error) {
        await settleActivationFailure(error, { prewrite: true });
      }
    } else {
      const sessionStarted = performance.now();
      targetSession = session ?? await getProviderSession(tenantId);
      if (!session) markPhase("session", sessionStarted);
      if (!publicResponse) await assertProviderOwner(targetSession, tenantId);
      const started = performance.now();
      try {
        targetRows = await readOwnedLicenses(targetSession, [reservation.licenseId]);
      } catch {
        targetRows = null;
      }
      markPhase("prevalidate", started);
      target = Array.isArray(targetRows) ? targetRows.find((row) => row?.id === reservation.licenseId) ?? null : null;
    }
    let targetFactFailure = false;
    if (target && config.policyVersion === 2 && !scalable) {
      try { assertExplicitTarget(target, reservation.licenseId, normalizedWallet(targetSession.walletAddress)); }
      catch { targetFactFailure = true; }
    }
    if (!target || targetFactFailure) {
      // Missing or unreadable ownership cannot certify this target as usable.
      // Retire it atomically until a fresh owner re-add, rather than repeatedly
      // admitting the same unverified row ahead of healthy siblings.
      const reason = targetFactFailure ? "TARGET_NOT_ELIGIBLE" : "TARGET_READ_UNAVAILABLE";
      await store.retirePoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: activationStartedAt });
      await store.updateReservation({ reservationId, state: "released", leaseCode: null, updatedAt: activationStartedAt });
      await updateAllocation({ tenantId, reservationId, state: "failed_safe", reason, updatedAt: activationStartedAt });
      if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason, updatedAt: activationStartedAt });
      logIssuePhases();
      throw invalid(targetFactFailure ? "LICENSE_PASS_TARGET_NOT_ELIGIBLE" : "LICENSE_PASS_TARGET_READ_UNAVAILABLE", targetFactFailure ? 409 : 503);
    }

    let outcome;
    try {
      if (!evaluateLicensePassEligibility({ licenseId: reservation.licenseId, row: target, ownerWalletAddress: targetSession?.walletAddress }).eligible || (config.policyVersion === 2 && (target.flagged !== false || target.inTransit !== false))) throw invalid("LICENSE_PASS_TARGET_NOT_ELIGIBLE", 409);
      const guardedRequest = async (path, options) => {
        if (!scalable) assertCap1PilotLicense(env, [reservation.licenseId], now());
        const latest = await currentConfig(tenantId, reservation.widgetId);
        if (scalable) assertScalableConfig(latest, reservation, publicResponse ? requestOrigin : null);
        else {
          assertPassPilot(latest, env, now());
          if (latest.policyVersion !== 2 || latest.state !== "open" || latest.hardLimit < 1 || !latest.allowedOrigins?.length || (latest.passExpiresAt && Date.parse(latest.passExpiresAt) <= now())) throw invalid("LICENSE_PASS_POLICY_REQUIRED", 403);
        }
        if (publicResponse) {
          if (!scalable) assertPassPolicy(latest, { origin: requestOrigin, now: now() });
          if (!matchesWidgetToken(latest, presentedTokenHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
        }
        if (effectiveWriteGate({ scalable })?.enabled !== true) throw invalid("LICENSE_PASS_GENERATION_DISABLED", 503);
        const sessionStarted = performance.now();
        const latestProviderSession = await getProviderSession(tenantId);
        markPhase("session", sessionStarted);
        const validateStarted = performance.now();
        // A pass with no group override already proved this license before any
        // provider write. Repeating that read before settings and again before
        // CREATE was two more full eligibility round trips. Group overrides
        // and a selected group still recheck immediately before each write,
        // because membership can change after settings and must fail closed
        // before CREATE. The provider session and the reservation CAS below
        // still run immediately before every write.
        if (scalable) {
          if (licensePassNeedsGroupRecheck(latest, reservation)) {
            await validateWalletTarget(latestProviderSession, tenantId, reservation, latest, noteRead);
            markPhase("revalidate", validateStarted);
          }
        } else {
          await freshOwnedTarget(latestProviderSession, tenantId, reservation.licenseId, { strict: latest.policyVersion === 2 });
          markPhase("revalidate", validateStarted);
        }
        // This must be the final awaited check: configuration reads can suspend.
        // A command already dispatched at quarantine may still finish; recovery
        // never creates and keeps an unconfirmed readback quarantined.
        const casStarted = performance.now();
        const active = await readReservation(tenantId, reservationId);
        markPhase("cas", casStarted);
        if (active?.state !== "reserved" || active.updatedAt !== activationStartedAt) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
        if (path === command.path) createCommandDispatched = true;
        const writeStarted = performance.now();
        try {
          return await request(path, { ...options, accessToken: latestProviderSession.accessToken });
        } finally {
          markPhase(path === command.path ? "create" : "settings", writeStarted);
        }
      };
      const guardedReadback = async ({ licenseId, timeoutMs }) => {
        const started = performance.now();
        try {
          const latestProviderSession = await getProviderSession(tenantId);
          if (createHardeningEnabled() && typeof readLeaseCode !== "function") throw invalid("LICENSE_PASS_TARGET_READ_UNAVAILABLE", 503);
          const readOptions = createHardeningEnabled() ? { ...(Number.isFinite(timeoutMs) ? { timeoutMs } : {}), requireJsonBody: true } : Number.isFinite(timeoutMs) ? { timeoutMs } : undefined;
          // A successful provider create changes the target from unleased to
          // leased before its authoritative readback. Keep the tenant/wallet
          // ownership check, but apply eligibility only before the write.
          if (scalable) {
            if (typeof readLeaseCode === "function") return readLeaseCode(latestProviderSession, licenseId, readOptions);
            const latest = await currentConfig(tenantId, reservation.widgetId);
            await validateWalletTarget(latestProviderSession, tenantId, reservation, latest);
            return null;
          }
          await freshOwnedTarget(latestProviderSession, tenantId, licenseId, { strict: config.policyVersion === 2, requireEligible: false });
          if (typeof readLeaseCode === "function") return readLeaseCode(latestProviderSession, licenseId, readOptions);
          const rows = await readOwnedLicenses(latestProviderSession, [licenseId]);
          return Array.isArray(rows) ? rows.find((candidate) => candidate?.id === licenseId) ?? null : null;
        } finally {
          markPhase("readback", started);
        }
      };
      if (!publicResponse && typeof readLeaseCode !== "function" && !createHardeningEnabled()) {
        // Compatibility for the pre-PR15 owner-only test seam. The public
        // dispenser never enters this branch; its readback must be the verified
        // code-bearing `get_lease_id_by_license` adapter.
        const activeCommands = writeCommandsFor({ scalable });
        const legacy = await writeLicensePassLease({
          session,
          selection: { licenseId: reservation.licenseId, ...terms },
          request: guardedRequest,
          readback: guardedReadback,
          enabled: true,
          settingsCommand: activeCommands.settingsCommand,
          command: activeCommands.command,
          now,
        });
        if (legacy.state !== "verified" || typeof legacy.leaseId !== "string" || !legacy.leaseId) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
        outcome = { code: legacy.leaseId, startAt: null, endAt: null, sharePercentage: terms.sharePercentage, minUptimePercentage: terms.minUptimePercentage, issuedAt: legacy.checkedAt };
      } else {
        const activeCommands = writeCommandsFor({ scalable });
        outcome = await issueLeaseCode({
          session: targetSession,
          ownerWalletAddress: targetSession.walletAddress,
          // Ownership must be explicit in the fresh provider row. The
          // session-derived wallet is the comparison value, never a fallback
          // that can turn a missing provider binding into an owned target.
          row: target,
          selection: { licenseId: reservation.licenseId, ...terms },
          request: guardedRequest,
          readback: guardedReadback,
          enabled: true,
          settingsCommand: activeCommands.settingsCommand,
          command: activeCommands.command,
          createHardening: createHardeningEnabled(),
          onCreateFacts: async facts => {
            if (!await store.recordCreateFacts?.({ tenantId, entryId: reservation.entryId, reservationId, ...facts })) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
          },
          now,
        });
      }
    } catch (error) {
      await settleActivationFailure(error);
    }

    let settled = false;
    const settleStarted = performance.now();
    try {
      settled = await store.assignReservation({ tenantId, entryId: reservation.entryId, reservationId, leaseCode: outcome.code, updatedAt: activationStartedAt, leaseStartAt: outcome.startAt, leaseEndAt: outcome.endAt, sharePercentage: outcome.sharePercentage, minUptimePercentage: outcome.minUptimePercentage });
    } catch { /* provider success without local settlement is not a public success */ }
    if (!settled) {
      await store.retirePoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: activationStartedAt }).catch(() => {});
      await updateAllocation({ tenantId, reservationId, state: "ambiguous", reason: "LOCAL_SETTLEMENT_FAILED", updatedAt: activationStartedAt });
      if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason: "LOCAL_SETTLEMENT_FAILED", updatedAt: activationStartedAt });
      logIssuePhases();
      throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
    }
    if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "completed", reason: "READBACK_CONFIRMED", updatedAt: activationStartedAt });
    await updateAllocation({ tenantId, reservationId, state: "issued", reason: "READBACK_CONFIRMED", updatedAt: activationStartedAt, metadata: { leaseStartAt: outcome.startAt, leaseEndAt: outcome.endAt, sharePercentage: outcome.sharePercentage, minUptimePercentage: outcome.minUptimePercentage } });
    record({ eventType: "license_pass_generation_completed", accountId: tenantId, metadata: { state: "issued" } });
    const assigned = await readReservation(tenantId, reservationId);
    const operation = await readAllocation(tenantId, reservationId);
    markPhase("settle", settleStarted);
    if (!assigned || assigned.state !== "assigned" || typeof assigned.leaseCode !== "string" || assigned.leaseCode.length === 0) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
    logIssuePhases();
    return publicResponse
      ? { data: { leaseCode: assigned.leaseCode, issuedAt: operation?.updatedAt ?? assigned.updatedAt, leaseEndsAt: operation?.leaseEndAt ?? null, ...shareView(operation?.sharePercentage), minimumUptimePercentage: operation?.minUptimePercentage ?? null } }
      : { data: reservationView(assigned, { nowMs: now(), replayed: false, generation: "completed", generationReason: "READBACK_CONFIRMED", includeLicenseId: true, allocation: operation }) };
  }

  /**
   * The public request names its dispenser by widget id, or by the embed token
   * alone. The token-only form is the Udash `data-token` paste: the hash is
   * looked up, and a miss is the same 401 as a wrong token.
   */
  async function resolveRequestWidgetId(body) {
    const presented = body?.widgetId;
    if (presented !== undefined && presented !== null && presented !== "") return assertPattern(presented, WIDGET_ID, "LICENSE_PASS_WIDGET_NOT_FOUND", 404);
    const token = assertPattern(body?.token, TOKEN, "LICENSE_PASS_TOKEN_INVALID", 401);
    const hash = await hashLicensePassToken(token);
    const config = typeof store.readConfigByTokenHash === "function" ? await store.readConfigByTokenHash(hash) : null;
    if (!config || config.tokenHash === null || !matchesWidgetToken(config, hash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
    return config.widgetId;
  }

  /**
   * Owner reads: the widget, its pool, and the terms a pass would be created
   * under. No token, no hash, and no visitor key is part of any of it.
   */
  function preferredOwnerWidgetId(rows, requestedWidgetId) {
    if (requestedWidgetId) return requestedWidgetId;
    const scalable = rows.filter(row => row?.scalableMode === true && typeof row.widgetId === "string");
    if (!scalable.length) return null;
    scalable.sort((left, right) => String(left.createdAt ?? "").localeCompare(String(right.createdAt ?? "")) || String(left.widgetId).localeCompare(String(right.widgetId)));
    return scalable[scalable.length - 1].widgetId;
  }

  async function ownerListData(tenantId, widgetId = null, session = null) {
    const definitions = await store.listDefinitions(tenantId);
    const legacy = await store.readConfig(tenantId);
    const rows = [...definitions];
    if (legacy && !rows.some(row => row.widgetId === legacy.widgetId)) rows.push(legacy);
    // An omitted widget id used to follow the oldest stored pass. A tenant who
    // already has a manual pass and later creates a wallet dispenser then got
    // the manual row as `widget` while `passes` still advertised the dispenser,
    // and the onboarding view rendered neither card. The default read now
    // follows the newest wallet dispenser. An explicit widget id is unchanged.
    const selectedWidgetId = preferredOwnerWidgetId(rows, widgetId);
    const walletOptions = session ? await ownerWalletOptions(session, tenantId) : { available: false, groups: [], defaults: null };
    return {
      ...(await ownerData(tenantId, selectedWidgetId)),
      walletModeEnabled: scalableModeEnabled(),
      walletOptions,
      passes: rows.map(row => ({ ...configView(row, { origin, widgetScriptPath }), ...shareView(row.sharePercentage ?? 50) })),
    };
  }

  /**
   * Apply one completed lease read to an ambiguous allocation. The lease is
   * recorded only when it is the one this request created: same license, a
   * window that starts at or after the reservation (ten minutes of clock skew),
   * and share plus minimum uptime matching the snapshot. A pre-existing lease
   * is never stored. The pool leaves the available set only when that lease is
   * currently live and bound, claimed, or assigned. A null read on a scalable
   * pass releases the claim. This never calls settings or create.
   */
  async function settleObservedLease({ tenantId, reservation, lease, at, occupancy = null }) {
    const reservationId = reservation.reservationId;
    // Quarantine survives flag changes; a later release requires the delayed reconciliation workflow.
    if ((createHardeningEnabled() || env.NODEHUB_LICENSE_PASS_QUARANTINE_RECONCILE === "1") && await store.isUncertainCreateQuarantined?.({ tenantId, entryId: reservation.entryId })) {
      return { state: "ambiguous", leasePresent: Boolean(lease), data: { reservationId, state: "ambiguous", reconciledAt: at } };
    }
    const leaseCode = typeof lease?.leaseCode === "string" && lease.leaseCode.length > 0 ? lease.leaseCode : null;
    if (leaseCode) {
      if (typeof lease.licenseId === "string" && lease.licenseId.length > 0 && !sameObservedLicense(lease.licenseId, reservation.licenseId)) {
        throw reconcileMismatch("LICENSE_ID");
      }
      const range = observedLeaseRange(lease.startAt, lease.endAt);
      if (range === false) throw reconcileMismatch("TIMESTAMP");
      if (!observedLeaseIsOurs(lease, reservation)) {
        const poolState = occupancyPoolState(occupancy);
        let released = false;
        if (typeof store.releaseForeignLease === "function") {
          try {
            released = await store.releaseForeignLease({
              tenantId,
              entryId: reservation.entryId,
              reservationId,
              reason: "PREEXISTING_LEASE",
              updatedAt: at,
              claimHash: await preexistingClaimHash(reservationId),
              poolState,
            });
          } catch { released = false; }
        }
        if (released) return { state: "released", leasePresent: false, providerCode: "PREEXISTING_LEASE", data: { reservationId, state: "released", reconciledAt: at } };
        return { state: "ambiguous", leasePresent: false, providerCode: "PREEXISTING_LEASE", data: { reservationId, state: "ambiguous", reconciledAt: at } };
      }
      const sharePercentage = observedPercentage(lease.sharePercentage);
      const minUptimePercentage = observedPercentage(lease.minUptimePercentage);
      const settled = typeof store.reconcileReservation === "function"
        ? await store.reconcileReservation({ tenantId, entryId: reservation.entryId, reservationId, leaseCode, updatedAt: at, leaseStartAt: range?.startAt ?? null, leaseEndAt: range?.endAt ?? null, sharePercentage, minUptimePercentage })
        : false;
      const settledReservation = await readReservation(tenantId, reservationId);
      const settledAllocation = await readAllocation(tenantId, reservationId);
      const readbackSettled = settledReservation
        && settledReservation.state === "assigned"
        && typeof settledReservation.leaseCode === "string"
        && settledReservation.leaseCode.length > 0
        && settledAllocation?.state === "issued";
      if (settled || readbackSettled) {
        return {
          state: "issued",
          leasePresent: true,
          data: {
            reservationId,
            state: "issued",
            reconciledAt: settledAllocation?.reconciledAt ?? at,
            leaseStartsAt: settledAllocation?.leaseStartAt ?? lease.startAt,
            leaseEndsAt: settledAllocation?.leaseEndAt ?? lease.endAt,
            ...shareView(settledAllocation?.sharePercentage ?? lease.sharePercentage),
            minimumUptimePercentage: settledAllocation?.minUptimePercentage ?? lease.minUptimePercentage,
          },
        };
      }
      if (settledAllocation?.state === "released") {
        return { state: "released", leasePresent: false, data: { reservationId, state: "released", reconciledAt: settledAllocation.reconciledAt ?? at } };
      }
      if (settledAllocation?.state !== "issued") {
        await updateAllocation({ tenantId, reservationId, state: "ambiguous", reason: "RECONCILE_LOCAL_SETTLEMENT_REQUIRED", updatedAt: at, reconciledAt: at });
      }
      return { state: "ambiguous", leasePresent: true, data: { reservationId, state: "ambiguous", reconciledAt: at } };
    }
    if (!createHardeningEnabled() && (lease === null || lease === undefined) && reservation.scalableMode === true && typeof store.confirmLeaseAbsent === "function") {
      let released = false;
      try {
        released = await store.confirmLeaseAbsent({
          tenantId,
          entryId: reservation.entryId,
          reservationId,
          reason: "RECONCILE_NO_LEASE",
          updatedAt: at,
          claimHash: await absentClaimHash(reservationId),
        });
      } catch { /* keep the ambiguous row when the release cannot be recorded */ }
      if (released) return { state: "released", leasePresent: false, data: { reservationId, state: "released", reconciledAt: at } };
    }
    let settledAllocation = await readAllocation(tenantId, reservationId);
    if (settledAllocation?.state !== "issued") {
      await updateAllocation({ tenantId, reservationId, state: "ambiguous", reason: "RECONCILE_NO_CONFIRMED_LEASE", updatedAt: at, reconciledAt: at });
      settledAllocation = await readAllocation(tenantId, reservationId);
    }
    if (settledAllocation?.state === "issued") {
      return { data: { reservationId, state: "issued", reconciledAt: settledAllocation.reconciledAt ?? at, leaseStartsAt: settledAllocation.leaseStartAt ?? null, leaseEndsAt: settledAllocation.leaseEndAt ?? null, ...shareView(settledAllocation.sharePercentage), minimumUptimePercentage: settledAllocation.minUptimePercentage ?? null }, state: "issued", leasePresent: true };
    }
    return { state: "ambiguous", leasePresent: false, data: { reservationId, state: "ambiguous", reconciledAt: at } };
  }

  function issuedLeaseIsForeign(reservation, allocation) {
    if (reservation?.state !== "assigned" || allocation?.state !== "issued") return false;
    const created = Date.parse(reservation.createdAt ?? "");
    const start = Date.parse(allocation.leaseStartAt ?? "");
    if (!Number.isFinite(created) || !Number.isFinite(start) || start < created - LICENSE_PASS_RECONCILE_SKEW_MS) return true;
    const snapshot = reservation.termsSnapshot;
    if (!snapshot) return true;
    return allocation.sharePercentage !== snapshot.sharePercentage || allocation.minUptimePercentage !== snapshot.minUptimePercentage;
  }

  function logOccupancy(reservationId, occupancy) {
    const fields = occupancy?.fields ?? {};
    console.log(JSON.stringify({
      event: "license_pass_occupancy",
      reservationId,
      occupancy: occupancy?.occupancy ?? "unknown",
      reason: occupancy?.reason ?? "UNREAD",
      isBound: fields.isBound ?? null,
      isLeased: fields.isLeased ?? null,
      leaseState: fields.leaseState ?? null,
      hasLeaseUser: fields.hasLeaseUser === true,
      hasNode: fields.hasNode === true,
      revoked: fields.revoked === true,
      expired: fields.expired === true,
      leaseTo: fields.leaseTo ?? null,
      endAt: fields.endAt ?? null,
    }));
  }

  /**
   * The 2026-10-17 allocation. A lease this request did not create is removed
   * from the reservation and never returned. The license stays dispensable
   * unless the owner-session row shows a live bound, claimed, or assigned lease.
   * After that correction, later runs stay quiet. This never calls create.
   */
  async function reconcileIncidentAllocation() {
    const tenantId = "acct_0a61587b405e4210b9fce96dbf3b498b";
    const reservationId = "lpr_0c906cc2f63ff5947c06e6176021d5ef";
    let reservation;
    let allocation;
    let poolEntry = null;
    try {
      reservation = await readReservation(tenantId, reservationId);
      allocation = await readAllocation(tenantId, reservationId);
      if (reservation?.widgetId && typeof store.listPool === "function") {
        const rows = await store.listPool(tenantId, { widgetId: reservation.widgetId, limit: 10000 });
        poolEntry = Array.isArray(rows) ? rows.find(row => row?.entryId === reservation.entryId) ?? null : null;
      }
    } catch (error) {
      console.log(JSON.stringify({
        event: "license_pass_reconcile",
        reservationId,
        outcome: "unconfirmed",
        leasePresent: false,
        providerCode: typeof error?.code === "string" ? error.code : "READ_FAILED",
      }));
      return;
    }
    const corrected = reservation?.state === "released" && reservation.leaseCode == null && allocation?.reason === "PREEXISTING_LEASE" && poolEntry && poolEntry.state !== "assigned";
    const ambiguous = allocation?.state === "ambiguous" && reservation?.state === "released";
    const foreignIssued = issuedLeaseIsForeign(reservation, allocation);
    const held = reservation?.state === "released" && reservation.leaseCode == null && allocation?.reason === "PREEXISTING_LEASE" && poolEntry?.state === "assigned";
    if (corrected || (!ambiguous && !foreignIssued && !held)) {
      if (!allocation || !reservation) {
        console.log(JSON.stringify({
          event: "license_pass_reconcile",
          reservationId,
          outcome: "unconfirmed",
          leasePresent: false,
          providerCode: !allocation && !reservation ? "ROW_MISSING" : !allocation ? "ALLOCATION_MISSING" : "RESERVATION_MISSING",
        }));
      }
      return;
    }
    let outcome;
    let leasePresent;
    let providerCode = null;
    let occupancy = null;
    let lease = null;
    let readFailed = false;
    try {
      if (typeof readLeaseCode !== "function") throw invalid("LICENSE_PASS_RECONCILE_UNAVAILABLE", 503);
      const session = await getProviderSession(tenantId);
      const owned = await freshOwnedTarget(session, tenantId, reservation.licenseId, { strict: true, requireEligible: false });
      lease = await readLeaseCode(session, reservation.licenseId, { timeoutMs: LICENSE_PASS_ISSUANCE_TIMEOUT_MS });
      occupancy = classifyLicenseOccupancy({ safeReadback: env.NODEHUB_LICENSE_PASS_REVOKE_SAFE_READBACK === "1", row: owned?.target, lease, nowMs: now() });
      logOccupancy(reservationId, occupancy);
    } catch (error) {
      readFailed = true;
      providerCode = typeof error?.code === "string" ? error.code : "READ_FAILED";
    }
    if (foreignIssued || held) {
      const poolState = occupancyPoolState(occupancy);
      let released = false;
      if (typeof store.releaseForeignLease === "function") {
        try {
          released = await store.releaseForeignLease({
            tenantId,
            entryId: reservation.entryId,
            reservationId,
            reason: "PREEXISTING_LEASE",
            updatedAt: stamp(),
            claimHash: await preexistingClaimHash(reservationId),
            poolState,
          });
        } catch { released = false; }
      }
      outcome = released ? "released" : "unconfirmed";
      providerCode = providerCode ?? "PREEXISTING_LEASE";
      console.log(JSON.stringify({
        event: "license_pass_reconcile",
        reservationId,
        outcome,
        leasePresent: false,
        providerCode,
        poolState: released ? poolState : null,
      }));
      return;
    }
    if (readFailed) {
      console.log(JSON.stringify({
        event: "license_pass_reconcile",
        reservationId,
        outcome: "unconfirmed",
        leasePresent: false,
        providerCode: providerCode ?? "READ_FAILED",
      }));
      return;
    }
    try {
      const settled = await settleObservedLease({ tenantId, reservation, lease, at: stamp(), occupancy });
      outcome = settled.state;
      leasePresent = settled.leasePresent === true;
      providerCode = settled.providerCode ?? providerCode;
    } catch (error) {
      const mismatch = typeof error?.mismatch === "string" && RECONCILE_MISMATCH_CLASS.has(error.mismatch) ? error.mismatch : null;
      providerCode = mismatch ?? (typeof error?.code === "string" ? error.code : typeof error?.providerCode === "string" ? error.providerCode : null);
      outcome = "unconfirmed";
      leasePresent = false;
    }
    console.log(JSON.stringify({
      event: "license_pass_reconcile",
      reservationId,
      outcome,
      leasePresent,
      ...(providerCode ? { providerCode } : {}),
    }));
  }

  /**
   * Classify the incident widget's pool from the owner-session identity list.
   * History stays available. A live bound or assigned lease is marked out of
   * the pool. Counts only: no license ids and no lease codes.
   */
  async function auditIncidentPool() {
    const tenantId = "acct_0a61587b405e4210b9fce96dbf3b498b";
    const widgetId = "lpw_99365eabf1d10a54bb5eabb0357fee86";
    if (typeof readLicenseIdentities !== "function" || typeof store.listPool !== "function" || typeof store.markPoolOccupancy !== "function") return;
    let session;
    try { session = await getProviderSession(tenantId); } catch { return; }
    let identities;
    try { identities = await readLicenseIdentities(session); } catch { return; }
    if (!Array.isArray(identities)) return;
    const byId = new Map(identities.filter(row => row && typeof row.id === "string").map(row => [row.id, row]));
    let pool;
    try { pool = await store.listPool(tenantId, { widgetId, limit: 10000 }); } catch { return; }
    if (!Array.isArray(pool)) return;
    let available = 0;
    let bound = 0;
    let pending = 0;
    const boundIds = [];
    const availableIds = [];
    const pendingIds = [];
    for (const entry of pool) {
      const occupancy = classifyLicenseOccupancy({ safeReadback: env.NODEHUB_LICENSE_PASS_REVOKE_SAFE_READBACK === "1", row: byId.get(entry.licenseId) ?? null, nowMs: now() });
      if (occupancy.occupancy === "bound") {
        bound += 1;
        if (entry.state === "available" || entry.state === "disabled") boundIds.push(entry.licenseId);
      } else if (occupancy.occupancy === "available") {
        available += 1;
        if (entry.state === "unavailable_already_leased") availableIds.push(entry.licenseId);
      } else {
        pending += 1;
        if (entry.state === "available" || entry.state === "disabled") pendingIds.push(entry.licenseId);
      }
    }
    const detailIds = pendingIds.slice(0, 8);
    if (detailIds.length > 0 && typeof readOwnedLicenses === "function") {
      try {
        const details = await readOwnedLicenses(session, detailIds);
        const detailed = new Map((Array.isArray(details) ? details : []).filter(row => row?.id).map(row => [row.id, row]));
        for (const licenseId of detailIds) {
          const occupancy = classifyLicenseOccupancy({ safeReadback: env.NODEHUB_LICENSE_PASS_REVOKE_SAFE_READBACK === "1", row: detailed.get(licenseId) ?? null, nowMs: now() });
          if (occupancy.occupancy === "unknown") continue;
          pending -= 1;
          if (occupancy.occupancy === "bound") {
            bound += 1;
            boundIds.push(licenseId);
          } else {
            available += 1;
          }
        }
      } catch { /* the identity counts still stand */ }
    }
    if (boundIds.length > 0 || availableIds.length > 0) {
      try { await store.markPoolOccupancy({ tenantId, widgetId, updatedAt: stamp(), boundLicenseIds: boundIds, availableLicenseIds: availableIds }); } catch { /* counts are still reported */ }
    }
    console.log(JSON.stringify({
      event: "license_pass_pool_audit",
      total: pool.length,
      available,
      bound,
      pending,
    }));
  }

  function readyPoolEnabled() {
    return env.NODEHUB_LICENSE_PASS_ISSUING === "1"
      && env.UNETWORK_LIVE_MUTATIONS === "1"
      && env.NODEHUB_LICENSE_PASS_WRITES_FROZEN !== "1"
      && scalableModeEnabled()
      && effectiveWriteGate({ scalable: true })?.enabled === true
      && typeof store.putReadyLease === "function";
  }

  const existingCodesOnly = () => env.NODEHUB_LICENSE_PASS_EXISTING_CODES_ONLY === "1";
  // Seconds an idle ready-lease chain waits between hops. It stays under the job's
  // five-minute lease so a waiting hop is never doubled, and well inside the
  // 20-minute freshness a claim needs. NODEHUB_LICENSE_PASS_READY_IDLE_DELAY_SECONDS=60
  // restores the old one-minute pace.
  const readyIdleDelaySeconds = () => {
    const value = Number(env.NODEHUB_LICENSE_PASS_READY_IDLE_DELAY_SECONDS);
    return Number.isInteger(value) && value >= 60 && value <= LICENSE_PASS_READY_IDLE_DELAY_MAX_SECONDS ? value : LICENSE_PASS_READY_IDLE_DELAY_DEFAULT_SECONDS;
  };
  const verifiedStockAfter = () => new Date(now() - 20 * 60_000).toISOString();
  const readyWorkId = job => `work-license-pass-ready-${job.job_id ?? job.jobId}-${job.generation}`;

  async function signalReadyRefill(tenantId, widgetId) {
    if (!readyPoolEnabled() || typeof sendReadyQueue !== 'function' || typeof store.signalReadyLeaseJob !== 'function') return false;
    const job = await store.signalReadyLeaseJob({ tenantId, widgetId, jobId: createId('lpf').replaceAll('_', '-'), nowAt: stamp() });
    if (!job) return false;
    // The intent is durable before queue delivery. Cron/next signal can reclaim
    // an expired delivery lease if the send fails after this database write.
    await sendReadyQueue({ workId: readyWorkId(job) });
    return true;
  }

  async function requestExistingStock(body, { origin: requestOrigin, clientKey, allowEmpty = false }) {
    const started = performance.now();
    if (env.NODE_ENV === "production" && store.durable !== true) throw invalid("LICENSE_PASS_DURABLE_STORE_REQUIRED", 503);
    const tokenHash = await hashLicensePassToken(assertPattern(body?.token, TOKEN, "LICENSE_PASS_TOKEN_INVALID", 401));
    const config = typeof body?.widgetId === "string"
      ? await store.readConfigByWidget(assertPattern(body.widgetId, WIDGET_ID, "LICENSE_PASS_WIDGET_NOT_FOUND", 404))
      : await store.readConfigByTokenHash(tokenHash);
    if (!config || config.tokenHash === null) {
      if (allowEmpty) return null;
      throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
    }
    if (!matchesWidgetToken(config, tokenHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
    // Legacy cap-one passes keep their separately reviewed policy and replay.
    if (config.scalableMode !== true) return null;
    // Opted-in prepared dispensers use stock only on the visitor path. An
    // empty pool queues refill instead of dispatching an unbounded create burst.
    if ((config.readyLeaseLimit ?? 0) > 0) allowEmpty = false;
    if (!scalableModeEnabled()) throw invalid("LICENSE_PASS_SCALABLE_DISABLED", 503);
    assertWalletInventoryPolicy(config, { origin: requestOrigin, now: now() });
    const requestKey = assertPattern(body?.requestKey, REQUEST_KEY, "LICENSE_PASS_REQUEST_KEY_REQUIRED", 400);
    const claimHash = await hashLicensePassClaim({ requestKey, email: normalizeLicensePassRequestEmail(body?.email), emailScoped: true });
    if (allowEmpty) {
      const available = typeof store.hasReadyStockOrClaim === 'function'
        ? await store.hasReadyStockOrClaim({ tenantId: config.tenantId, widgetId: config.widgetId, claimHash })
        : typeof store.countReadyLeases === 'function' && await store.countReadyLeases({ tenantId: config.tenantId, widgetId: config.widgetId, nowAt: stamp() }) > 0;
      if (!available) return null;
    }
    const owner = await ownerIdentity(config.tenantId);
    if (owner?.subjectId !== config.ownerSubjectId || normalizedWallet(owner?.walletAddress) !== normalizedWallet(config.ownerWalletAddress)) throw invalid("LICENSE_PASS_OWNER_REQUIRED", 403);
    let existing = await store.readReservationByClaim({ tenantId: config.tenantId, widgetId: config.widgetId, claimHash });
    if (existing?.state === "reserved" && readyPoolEnabled() && typeof store.resumeReadyLeaseClaim === "function") {
      await store.resumeReadyLeaseClaim({ tenantId: config.tenantId, widgetId: config.widgetId, reservationId: existing.reservationId, updatedAt: stamp() });
      existing = await store.readReservationByClaim({ tenantId: config.tenantId, widgetId: config.widgetId, claimHash });
    }
    if (existing) {
      if (existing.scalableMode !== true || existing.ownerSubjectId !== owner.subjectId || normalizedWallet(existing.ownerWalletAddress) !== normalizedWallet(owner.walletAddress)) throw invalid("LICENSE_PASS_OWNER_REQUIRED", 403);
      const allocation = await readAllocation(config.tenantId, existing.reservationId);
      if (existing.state !== "assigned" || allocation?.state !== "issued" || !existing.leaseCode) {
        if (allowEmpty) return null;
        throw invalid(existing.state === "reserved" ? "LICENSE_PASS_GENERATION_DISABLED" : "LICENSE_PASS_GENERATION_UNCONFIRMED", 409);
      }
      return { data: { leaseCode: existing.leaseCode, issuedAt: allocation.updatedAt ?? existing.updatedAt, leaseEndsAt: allocation.leaseEndAt ?? null, ...shareView(allocation.sharePercentage), minimumUptimePercentage: allocation.minUptimePercentage ?? null } };
    }
    if (licensePassIssuingFrozenFromEnv(env) || effectiveWriteGate({ scalable: true })?.enabled !== true) throw invalid("LICENSE_PASS_GENERATION_DISABLED", 503);
    let verifiedDemand = false, attestedLeadId = null;
    if (requiresCCVAdmission(config)) {
      // Bound read-only proof traffic too; missing schema/attestor fails closed.
      try {
        const budget = store.durable !== true || await store.consumeReadyProofBudget?.({ tenantId: config.tenantId, widgetId: config.widgetId, clientKey: safeClientKey(clientKey), nowAt: now() });
        if (budget === false) throw invalid('LICENSE_PASS_RATE_LIMITED', 429);
        const proof = budget === true && await verifyReadyAdmission?.({ tenantId: config.tenantId, widgetId: config.widgetId,
          requestKey, email: normalizeLicensePassRequestEmail(body?.email), ...widgetProofCredentials(config) });
        verifiedDemand = proof === true || proof?.admitted === true;
        if (env.NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED === "1" && proof?.admitted === true) attestedLeadId = proof.leadId ?? null;
      } catch (error) {
        if (error?.code === 'LICENSE_PASS_RATE_LIMITED') throw error;
        /* no proof, no stock admission */
      }
      if (!verifiedDemand) throw invalid('LICENSE_PASS_ADMISSION_REQUIRED', 403);
    }
    await checkRequestRate({ tenantId: config.tenantId, widgetId: config.widgetId, walletAddress: owner.walletAddress, clientKey, readyStock: true, verifiedDemand });
    if (typeof store.claimReadyLease !== "function") throw invalid("LICENSE_PASS_POOL_EMPTY", 409);
    const at = stamp(), reservationId = createId("lpr");
    const reservation = { tenantId: config.tenantId, widgetId: config.widgetId, reservationId, claimHash, policyVersion: 2, configRevision: config.revision, tokenHash, scalableMode: true, ownerSubjectId: owner.subjectId, ownerWalletAddress: normalizedWallet(owner.walletAddress), inventoryRevision: config.inventoryRevision, state: "reserved", leaseCode: null, createdAt: at, expiresAt: new Date(now() + LICENSE_PASS_RESERVATION_TTL_MS).toISOString(), updatedAt: at };
    const job = { tenantId: config.tenantId, jobId: createId("lpj"), reservationId, kind: LICENSE_PASS_JOB_KIND_PROVIDER_GENERATION, status: "queued", reason: null, createdAt: at, updatedAt: at };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const ready = await store.claimReadyLease({ reservation, job, verifiedAfter: verifiedStockAfter(), requireMatchingTerms: existingCodesOnly(), verifiedDemand });
      if (ready?.existing) return requestExistingStock(body, { origin: requestOrigin, clientKey, allowEmpty });
      if (ready?.assigned && ready.readyResult) {
        if (attestedLeadId && typeof store.bindOperatorLead === "function") {
          try { await store.bindOperatorLead({ leadId: attestedLeadId, tenantId: config.tenantId, reservationId, createdAt: stamp() }); } catch { /* issuance remains valid; missing mapping fails closed */ }
        }
        record({ eventType: "license_pass_claimed", accountId: config.tenantId, metadata: { state: "assigned" } });
        console.log(JSON.stringify({ event: "license_pass_ready_response", ms: Math.round(performance.now() - started) }));
        return { data: ready.readyResult };
      }
      if (!ready?.contended) break;
    }
    if (allowEmpty) {
      const stillListed = typeof store.hasReadyStockOrClaim === 'function'
        ? await store.hasReadyStockOrClaim({ tenantId: config.tenantId, widgetId: config.widgetId, claimHash })
        : await store.countReadyLeases({ tenantId: config.tenantId, widgetId: config.widgetId }) > 0;
      return stillListed ? { stockMiss: true } : null;
    }
    const remaining = await store.countReadyLeases({ tenantId: config.tenantId, widgetId: config.widgetId, nowAt: stamp() });
    throw invalid(remaining > 0 ? "LICENSE_PASS_BUSY" : "LICENSE_PASS_POOL_EMPTY", remaining > 0 ? 503 : 409);
  }

  // Owner-only preparation. This function has no settings/create/revoke path.
  // A successful code read is not occupancy proof: check the fresh owned row
  // and durable locks independently before sealing the original code.
  async function stockExistingCodes(session, config, body) {
    if (body?.exclusiveStock !== true) throw invalid("LICENSE_PASS_EXCLUSIVE_STOCK_REQUIRED", 409);
    if (!Array.isArray(body.licenseIds) || body.licenseIds.length < 1 || body.licenseIds.length > LICENSE_PASS_MAX_POOL_BATCH) throw invalid("LICENSE_PASS_TARGET_INVALID");
    if (typeof validateWalletSelection !== "function" || typeof readLeaseCode !== "function" || typeof store.importReadyLease !== "function") throw invalid("LICENSE_PASS_TARGET_READ_UNAVAILABLE", 503);
    const ids = [...new Set(body.licenseIds.map(id => assertPattern(id, LICENSE_ID, "LICENSE_PASS_TARGET_INVALID")))];
    const pool = await store.listPool(config.tenantId, { widgetId: config.widgetId, limit: 10000 });
    const byId = new Map(pool.map(entry => [entry.licenseId, entry]));
    const priorStock = await store.listReadyLeasesForReview({ tenantId: config.tenantId, widgetId: config.widgetId, verifiedBefore: stamp(), limit: 1000 });
    const readyById = new Map(priorStock.map(entry => [entry.licenseId, entry]));
    let imported = 0;
    let verifiedCount = 0;
    const rejected = [];
    for (const licenseId of ids) {
      const entry = byId.get(licenseId);
      if (!entry || entry.state !== "available") { rejected.push({ licenseId, reason: "POOL_CONFLICT" }); continue; }
      try {
        const [verified, code] = await Promise.all([
          validateWalletSelection(session, { licenseId, groupId: null, ownerWalletAddress: config.ownerWalletAddress, includeGroups: false, includeWalletSettings: false, assertSession: async () => assertSessionStillOwner(session, config.tenantId) }),
          readLeaseCode(session, licenseId, { timeoutMs: LICENSE_PASS_ISSUANCE_TIMEOUT_MS }),
        ]);
        const row = verified?.target;
        const ownerOkay = verified?.owner?.subjectId === config.ownerSubjectId && normalizedWallet(verified?.owner?.walletAddress) === normalizedWallet(config.ownerWalletAddress);
        const unoccupied = row?.id === licenseId && normalizedWallet(row.ownerWalletAddress) === normalizedWallet(config.ownerWalletAddress)
          && row.isBound === false && typeof row.isLeased === "boolean" && row.flagged === false && row.inTransit === false
          // The provider retains nodeId on unbound licenses. isBound=false
          // and the fresh recipient/lease facts establish current occupancy.
          && !row.leaseUserId && row.revoked !== true && row.leaseRevoked !== true
          && classifyLicenseOccupancy({ row, nowMs: now(), safeReadback: env.NODEHUB_LICENSE_PASS_REVOKE_SAFE_READBACK === "1" }).occupancy === "available";
        if (!ownerOkay || !unoccupied) throw invalid("LICENSE_PASS_ALREADY_LEASED", 409);
        const start = Date.parse(code?.startAt), end = Date.parse(code?.endAt);
        const expectedTerm = config.durationMonths * (365.25 / 12) * 86400000;
        if (!code || code.licenseId !== licenseId || typeof code.leaseCode !== "string" || !code.leaseCode
          || !Number.isFinite(start) || !Number.isFinite(end) || end <= now() || start > now()
          || Math.abs((end - start) - expectedTerm) > 3.5 * 86400000
          || code.sharePercentage !== config.sharePercentage || !Number.isSafeInteger(code.minUptimePercentage) || code.minUptimePercentage < 0 || code.minUptimePercentage > 100) throw invalid("LICENSE_PASS_EXISTING_TERMS_MISMATCH", 409);
        if ((await store.listLockedLicenseIds(config.tenantId, { licenseIds: [licenseId] })).length) throw invalid("LICENSE_PASS_ALREADY_LEASED", 409);
        // Do not extend a verification timestamp over a changed configuration.
        const current = await currentConfig(config.tenantId, config.widgetId);
        if (current?.revision !== config.revision) throw invalid("LICENSE_PASS_EDIT_CONFLICT", 409);
        const ready = readyById.get(licenseId);
        if (ready) {
          if (ready.leaseCode !== code.leaseCode || ready.sharePercentage !== code.sharePercentage || ready.minUptimePercentage !== code.minUptimePercentage || ready.leaseStartAt !== code.startAt || ready.leaseEndAt !== code.endAt) {
            await store.expireReadyLease({ tenantId: config.tenantId, entryId: entry.entryId, updatedAt: stamp() });
            throw invalid("LICENSE_PASS_EXISTING_CODE_CHANGED", 409);
          }
          if (await store.noteReadyLeaseVerified({ tenantId: config.tenantId, entryId: entry.entryId, verifiedAt: stamp() })) verifiedCount += 1;
        } else if (await store.importReadyLease({ tenantId: config.tenantId, widgetId: config.widgetId, entryId: entry.entryId, licenseId, leaseCode: code.leaseCode, leaseStartAt: code.startAt, leaseEndAt: code.endAt, sharePercentage: code.sharePercentage, minUptimePercentage: code.minUptimePercentage, durationMonths: config.durationMonths, marketplaceOn: config.marketplaceOn, verifiedAt: stamp() })) imported += 1;
        else throw invalid("LICENSE_PASS_EDIT_CONFLICT", 409);
      } catch (error) {
        rejected.push({ licenseId, reason: /^LICENSE_PASS_[A-Z_]+$/.test(error?.code ?? "") ? error.code : "LICENSE_PASS_TARGET_READ_UNAVAILABLE" });
      }
    }
    record({ eventType: "license_pass_pool_updated", accountId: config.tenantId, metadata: { route: "stock-existing", quantity: imported } });
    return { imported, verified: verifiedCount, rejected };
  }

  async function reviewReadyLease(session, config, ready, { signal, deadlineAt } = {}) {
    const at = stamp();
    await store.noteReadyLeaseReviewAttempt?.({ tenantId: config.tenantId, entryId: ready.entryId, attemptedAt: at });
    if (typeof validateWalletSelection !== "function" || typeof readLeaseCode !== "function") return true;
    let target;
    try {
      const verified = await validateWalletSelection(session, {
        licenseId: ready.licenseId,
        groupId: null,
        ownerWalletAddress: config.ownerWalletAddress,
        includeGroups: false,
        includeWalletSettings: false, signal, deadlineAt,
        assertSession: async () => assertSessionStillOwner(session, config.tenantId),
      });
      target = verified?.target ?? null;
    } catch {
      return true;
    }
    const occupancy = classifyLicenseOccupancy({ safeReadback: env.NODEHUB_LICENSE_PASS_REVOKE_SAFE_READBACK === "1", row: target, nowMs: now() });
    const owned = target?.id === ready.licenseId && normalizedWallet(target.ownerWalletAddress) === normalizedWallet(config.ownerWalletAddress);
    const flagged = target?.flagged !== false || target?.inTransit !== false || target?.isBound !== false || typeof target?.isLeased !== "boolean" || target?.revoked === true;
    const assignedElsewhere = occupancy.occupancy !== "available" || Boolean(target?.leaseUserId);
    let code;
    try {
      code = await readLeaseCode(session, ready.licenseId, { timeoutMs: LICENSE_PASS_ISSUANCE_TIMEOUT_MS, signal, deadlineAt });
    } catch {
      return true;
    }
    const present = code != null;
    const matches = present
      && code.leaseCode === ready.leaseCode
      && code.sharePercentage === ready.sharePercentage
      && code.minUptimePercentage === ready.minUptimePercentage
      && code.startAt === ready.leaseStartAt && code.endAt === ready.leaseEndAt
      && (!existingCodesOnly() || code.sharePercentage === config.sharePercentage)
      && Date.parse(code.endAt) > now();
    if (!owned || flagged || assignedElsewhere || !matches) {
      const absent = !present && owned && !flagged && !assignedElsewhere;
      await store.expireReadyLease({ tenantId: config.tenantId, entryId: ready.entryId, updatedAt: at, releaseInventory: absent });
      return false;
    }
    await store.noteReadyLeaseVerified({ tenantId: config.tenantId, entryId: ready.entryId, verifiedAt: at });
    if (ready.reservationId) {
      try { await store.resumeReadyLeaseClaim({ tenantId: config.tenantId, widgetId: config.widgetId, reservationId: ready.reservationId, updatedAt: stamp() }); }
      catch { /* ownership/config changes keep the original stock claim fenced */ }
    }
    return true;
  }

  async function issueReadyCandidate(session, config, candidate, bulkExecution = null, { signal, deadlineAt } = {}) {
    if (bulkExecution && (env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== "1" || !createHardeningEnabled()
      || !readyPoolEnabled() || existingCodesOnly() || store.durable !== true
      || typeof bulkExecution.pacedWrite !== "function" || typeof bulkExecution.readPoint !== "function")) throw invalid("LICENSE_PASS_GENERATION_DISABLED", 503);
    const claimOverride = candidate.selectedGroupId && Array.isArray(config.groupOverrides)
      ? config.groupOverrides.find(row => row?.groupId === candidate.selectedGroupId)
      : null;
    const termsSnapshot = validatedPassTerms({
      sharePercentage: config.sharePercentage,
      durationMonths: config.durationMonths,
      minUptimePercentage: config.minUptimePercentage,
      marketplaceOn: config.marketplaceOn,
      ...(claimOverride?.leaseTerms && typeof claimOverride.leaseTerms === "object" ? claimOverride.leaseTerms : {}),
    });
    const operation = typeof store.reserveReadyLeaseOperation === 'function'
      ? await store.reserveReadyLeaseOperation({ operationId: createId('lpo'), tenantId: config.tenantId, widgetId: config.widgetId, entryId: candidate.entryId, licenseId: candidate.licenseId, configRevision: config.revision, terms: termsSnapshot, createdAt: stamp(), expiresAt: new Date(now() + 5 * 60_000).toISOString() })
      : null;
    if (store.durable === true && !operation) throw invalid('LICENSE_PASS_READY_CAPACITY_BUSY', 429);
    let createDispatched = false;
    let bulkWriteDispatched = false;
    let bulkAmbiguousCreate = false;
    let bulkResponseCode = null;
    let rateLimited = false;
    try {
      const verified = await validateWalletTarget(session, config.tenantId, {
        licenseId: candidate.licenseId, selectedGroupId: candidate.selectedGroupId,
        ownerSubjectId: config.ownerSubjectId, ownerWalletAddress: config.ownerWalletAddress, termsSnapshot,
      }, config, null, { pointOnly: Boolean(bulkExecution), signal, deadlineAt });
      const terms = verified.terms, commands = writeCommandsFor({ scalable: true });
      // Preserve an existing redeemable code until explicit exclusive-stock
      // review. An unbound license does not establish another issuer is absent.
      const existing = await readLeaseCode(session, candidate.licenseId, { timeoutMs: LICENSE_PASS_ISSUANCE_TIMEOUT_MS, signal, deadlineAt });
      if (typeof store.noteReadyLeaseObservation === 'function') {
        const observedEnd = Date.parse(existing?.endAt);
        await store.noteReadyLeaseObservation({ tenantId: config.tenantId, widgetId: config.widgetId, licenseId: candidate.licenseId, configRevision: config.revision,
          leaseEndAt: Number.isFinite(observedEnd) ? new Date(observedEnd).toISOString() : null, checkedAt: stamp() });
      }
      if (existing != null) throw invalid('LICENSE_PASS_EXISTING_CODE_REQUIRES_STOCK_REVIEW', 409);
      if (Number.isFinite(deadlineAt) && now() >= deadlineAt - 100000) {
        if (operation) await store.updateReadyLeaseOperation({ tenantId: config.tenantId, operationId: operation.operationId, state: 'failed_safe', reasonCode: 'RUN_DEADLINE', updatedAt: stamp() });
        return false;
      }
      const outcome = await issueLeaseCode({
        session, ownerWalletAddress: session.walletAddress, row: verified.target,
        selection: { licenseId: candidate.licenseId, ...terms },
        request: async (path, options) => {
          const dispatch = async () => {
            const revalidate = async () => {
              const latestSession = await getProviderSession(config.tenantId);
              if (!readyPoolEnabled() || (bulkExecution && (env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== "1" || !createHardeningEnabled()))) throw invalid('LICENSE_PASS_GENERATION_DISABLED', 503);
              if (bulkExecution?.rpcBatch && env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED !== '1') throw invalid('LICENSE_PASS_GENERATION_DISABLED', 503);
              const current = await currentConfig(config.tenantId, config.widgetId);
              if (current?.state !== 'open' || current.revision !== config.revision) throw invalid('LICENSE_PASS_EDIT_CONFLICT', 409);
              if (bulkExecution) {
                await validateWalletTarget(latestSession, config.tenantId, { licenseId: candidate.licenseId, selectedGroupId: candidate.selectedGroupId,
                  ownerSubjectId: config.ownerSubjectId, ownerWalletAddress: config.ownerWalletAddress, termsSnapshot }, current, null, { pointOnly: true });
                const row = await bulkExecution.readPoint(latestSession, candidate.licenseId);
                assertExplicitTarget(row, candidate.licenseId, normalizedWallet(config.ownerWalletAddress));
                if (row.leaseUserId || row.nodeId || row.deviceId) throw invalid('LICENSE_PASS_TARGET_NOT_ELIGIBLE', 409);
                if (await readLeaseCode(latestSession, candidate.licenseId, { timeoutMs: LICENSE_PASS_ISSUANCE_TIMEOUT_MS, requireJsonBody: true, requireLiteralNull: true }) !== null) throw invalid('LICENSE_PASS_PRECREATE_GUARD_FAILED', 409);
              }
              if (path === commands.command.path) {
                if (operation && !await store.beginReadyLeaseCreate({ tenantId: config.tenantId, operationId: operation.operationId, updatedAt: stamp() })) throw invalid('LICENSE_PASS_READY_CAPACITY_BUSY', 429);
                createDispatched = true;
              }
              if (bulkExecution) bulkWriteDispatched = true;
              return latestSession;
            };
            if (bulkExecution?.rpcBatch && path === commands.command.path) {
              if (env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED !== '1') throw invalid('LICENSE_PASS_GENERATION_DISABLED', 503);
              const result = await bulkExecution.rpcBatch.submit(candidate.licenseId, async () => { await revalidate(); return true; }, JSON.stringify({ revision: config.revision, terms }));
              if (result.outcome !== 'success') { bulkAmbiguousCreate = true; return null; }
              bulkResponseCode = result.code;
              return { id: result.code };
            }
            const latestSession = await revalidate();
            let response;
            if (bulkExecution && path === commands.command.path && env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED === '1') {
              const raw = await request(LICENSE_PASS_BULK_COMMAND.path, { method: LICENSE_PASS_BULK_COMMAND.method,
                accessToken: latestSession.accessToken, timeoutMs: LICENSE_PASS_ISSUANCE_TIMEOUT_MS,
                body: buildBulkLeaseBody([candidate.licenseId], terms) });
              const result = classifyBulkResponse(raw, [candidate.licenseId])[0];
              if (result.outcome !== 'success') { bulkAmbiguousCreate = true; return null; }
              bulkResponseCode = result.code;
              response = { id: result.code };
            } else response = await request(path, { ...options, accessToken: latestSession.accessToken, timeoutMs: LICENSE_PASS_ISSUANCE_TIMEOUT_MS });
            if (bulkExecution && path === commands.command.path && (!response || typeof response !== 'object' || Array.isArray(response) || typeof response.id !== 'string' || !response.id)) bulkAmbiguousCreate = true;
            return response;
          };
          try { return bulkExecution && !(bulkExecution.rpcBatch && path === commands.command.path) ? await bulkExecution.pacedWrite(dispatch) : await dispatch(); }
          catch (error) {
            // A lost create response is uncertain even if an immediate
            // readback happens to find an attributable lease. Keep it out of
            // stock until the uncertainty is reviewed.
            if (bulkExecution && path === commands.command.path && createDispatched) bulkAmbiguousCreate = true;
            if (error?.status === 429 || error?.code === 'PROVIDER_HTTP_429') rateLimited = true;
            throw error;
          }
        },
        readback: async ({ licenseId }) => {
          const value = typeof readLeaseCode === 'function' ? await readLeaseCode(await getProviderSession(config.tenantId), licenseId, { timeoutMs: LICENSE_PASS_ISSUANCE_TIMEOUT_MS, ...(createHardeningEnabled() ? { requireJsonBody: true, ...(bulkExecution ? { requireLiteralNull: true } : {}) } : {}) }) : null;
          if (bulkResponseCode !== null && value?.leaseCode !== bulkResponseCode) throw invalid('LEASE_CODE_READBACK_MISMATCH', 502);
          return value;
        },
        enabled: true, settingsCommand: commands.settingsCommand, command: commands.command,
        propagateCreateClientErrors: true, createHardening: createHardeningEnabled(),
        onCreateFacts: async facts => {
          if (!await store.recordCreateFacts?.({ tenantId: config.tenantId, entryId: candidate.entryId, reservationId: null, ...facts })) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
        }, now,
      });
      if (bulkExecution && (bulkAmbiguousCreate || rateLimited)) throw invalid('LICENSE_PASS_GENERATION_UNCONFIRMED', 502);
      const stored = await store.putReadyLease({
        tenantId: config.tenantId, widgetId: config.widgetId, entryId: candidate.entryId, licenseId: candidate.licenseId,
        leaseCode: outcome.code, leaseStartAt: outcome.startAt, leaseEndAt: outcome.endAt,
        sharePercentage: outcome.sharePercentage, minUptimePercentage: outcome.minUptimePercentage,
        durationMonths: terms.durationMonths, marketplaceOn: terms.marketplaceOn === true, verifiedAt: stamp(),
      });
      if (!stored) throw invalid('LICENSE_PASS_READY_STORAGE_UNCONFIRMED', 503);
      if (operation) await store.updateReadyLeaseOperation({ tenantId: config.tenantId, operationId: operation.operationId, state: 'ready', updatedAt: stamp() });
      // A confirmed readback remains real stock after a lost/429 response, but
      // the producer stops and leaves the rest of its work for a later window.
      if (rateLimited) throw invalid('PROVIDER_HTTP_429', 429);
      return true;
    } catch (error) {
      if (createHardeningEnabled() && (createDispatched || bulkWriteDispatched || error?.code === "LICENSE_PASS_PRECREATE_GUARD_FAILED")) {
        await store.quarantineUncertainCreate?.({ tenantId: config.tenantId, entryId: candidate.entryId, reservationId: null, updatedAt: stamp() });
      }
      if (operation) {
        try {
          let rejected = false;
          if (createDispatched && error instanceof ProviderError && error.code === 'PROVIDER_HTTP_400') {
            try {
              rejected = await readLeaseCode(await getProviderSession(config.tenantId), candidate.licenseId, { timeoutMs: LICENSE_PASS_ISSUANCE_TIMEOUT_MS }) === null;
            } catch { /* a rejected write with unavailable readback stays fenced */ }
          }
          await store.updateReadyLeaseOperation({ tenantId: config.tenantId, operationId: operation.operationId,
            state: rejected ? 'rejected' : createDispatched ? 'uncertain' : 'failed_safe',
            reasonCode: typeof error?.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(error.code) ? error.code : 'READY_CREATE_FAILED', updatedAt: stamp() });
        } catch { /* a failed state write retains the original durable fence */ }
      }
      if (rateLimited) throw invalid('PROVIDER_HTTP_429', 429);
      throw error;
    }
  }

  async function issueReadyBatch(session, config, candidates, { signal, deadlineAt } = {}) {
    if (store.durable !== true || typeof store.bulkReadySchemaAvailable !== 'function' || !await store.bulkReadySchemaAvailable()) {
      throw invalid('LICENSE_PASS_BULK_SCHEMA_REQUIRED',503);
    }
    const batchId = createId('lpb'), prepared = [];
    let attempted = 0, candidateFailures = 0, created = 0, batchError = null, blocked = false;
    const termsFor = candidate => validatedPassTerms({ sharePercentage:config.sharePercentage,durationMonths:config.durationMonths,
      minUptimePercentage:config.minUptimePercentage,marketplaceOn:config.marketplaceOn,
      ...(config.groupOverrides?.find(row => row.groupId === candidate.selectedGroupId)?.leaseTerms ?? {}) });
    for (const candidate of candidates.slice(0,LICENSE_PASS_BULK_MAX)) {
      const terms = termsFor(candidate);
      if (prepared.length && JSON.stringify(terms) !== JSON.stringify(prepared[0].terms)) continue;
      const operation = await store.reserveReadyLeaseOperation({ operationId:createId('lpo'),tenantId:config.tenantId,widgetId:config.widgetId,
        entryId:candidate.entryId,licenseId:candidate.licenseId,configRevision:config.revision,terms,createdAt:stamp(),expiresAt:new Date(now()+5*60_000).toISOString() });
      if (!operation) continue;
      attempted += 1;
      try {
        const verified = await validateWalletTarget(session,config.tenantId,{ licenseId:candidate.licenseId,selectedGroupId:candidate.selectedGroupId,
          ownerSubjectId:config.ownerSubjectId,ownerWalletAddress:config.ownerWalletAddress,termsSnapshot:terms },config, null, { signal, deadlineAt });
        assertFreshBulkTarget(verified.target,candidate.licenseId,config.ownerWalletAddress);
        const existing = await readLeaseCode(session,candidate.licenseId,{timeoutMs:LICENSE_PASS_ISSUANCE_TIMEOUT_MS, signal, deadlineAt});
        if (existing !== null) throw invalid('LICENSE_PASS_EXISTING_CODE_REQUIRES_STOCK_REVIEW',409);
        prepared.push({candidate,operation,terms});
      } catch (error) {
        await store.updateReadyLeaseOperation({tenantId:config.tenantId,operationId:operation.operationId,state:'failed_safe',reasonCode:'BULK_PREFLIGHT_FAILED',updatedAt:stamp()});
        candidateFailures += 1;
        await recordReadyCreateCandidateFailure(config,candidate,error);
        if (!isReadyCreateProviderCooldownError(error)) { blocked = true; break; }
      }
    }
    const settleUnstarted = async () => {
      for (const item of prepared) await store.updateReadyLeaseOperation({tenantId:config.tenantId,operationId:item.operation.operationId,state:'failed_safe',reasonCode:'BULK_NOT_DISPATCHED',updatedAt:stamp()});
    };
    if (!prepared.length || blocked || (Number.isFinite(deadlineAt) && now() >= deadlineAt - 100000)) { await settleUnstarted(); return {created,attempted,candidateFailures,blocked}; }
    let egressAt;
    try {
      for (const item of prepared) {
        if (!await store.tagReadyLeaseBatch({tenantId:config.tenantId,operationId:item.operation.operationId,batchId,batchSize:prepared.length})) throw invalid('LICENSE_PASS_READY_CAPACITY_BUSY',429);
      }
      const latestSession = await getProviderSession(config.tenantId), current = await currentConfig(config.tenantId,config.widgetId);
      if (!readyPoolEnabled() || !bulkReadyTenantEnabled(env,config.tenantId)) throw invalid('LICENSE_PASS_GENERATION_DISABLED',503);
      if (current?.state !== 'open' || current.revision !== config.revision) throw invalid('LICENSE_PASS_EDIT_CONFLICT',409);
      egressAt = stamp();
      if (!await store.beginReadyLeaseBatch({tenantId:config.tenantId,batchId,operationIds:prepared.map(item=>item.operation.operationId),updatedAt:egressAt})) throw invalid('LICENSE_PASS_READY_CAPACITY_BUSY',429);
      // All operation fences and egress evidence have committed. Exactly one
      // non-retrying request; defaults and lease terms are in this same RPC.
      let response;
      try {
        response = await request(LICENSE_PASS_BULK_COMMAND.path,{method:LICENSE_PASS_BULK_COMMAND.method,accessToken:latestSession.accessToken,
          body:buildBulkLeaseBody(prepared.map(item=>item.candidate.licenseId),prepared[0].terms),timeoutMs:LICENSE_PASS_ISSUANCE_TIMEOUT_MS});
      } catch (error) { batchError = error; }
      const outcomes = classifyBulkResponse(response,prepared.map(item=>item.candidate.licenseId));
      for (let i=0;i<prepared.length;i++) {
        const {candidate,operation,terms} = prepared[i], outcome = outcomes[i];
        try {
          if (!await store.noteReadyLeaseBatchResult({tenantId:config.tenantId,operationId:operation.operationId,outcome:outcome.outcome,
            leaseCode:outcome.code,reasonCode:outcome.reason})) throw invalid('LICENSE_PASS_READY_STORAGE_UNCONFIRMED',503);
          // A missing/unknown response remains fenced for owner review. No
          // transport failure or guessed result can turn a foreign code ready.
          if (!['success','error'].includes(outcome.outcome)) throw invalid(outcome.reason,502);
          const code = await readLeaseCode(await getProviderSession(config.tenantId),candidate.licenseId,{timeoutMs:LICENSE_PASS_ISSUANCE_TIMEOUT_MS});
          if (outcome.outcome === 'error' && code === null) {
            await store.updateReadyLeaseOperation({tenantId:config.tenantId,operationId:operation.operationId,state:'rejected',reasonCode:outcome.reason,updatedAt:stamp()});
            await recordReadyCreateCandidateFailure(config,candidate,invalid(outcome.reason,409));
            candidateFailures += 1;
            continue;
          }
          if (outcome.outcome !== 'success') throw invalid('LEASE_CODE_GENERATION_UNCONFIRMED',502);
          const verified = await validateWalletTarget(await getProviderSession(config.tenantId),config.tenantId,{licenseId:candidate.licenseId,
            selectedGroupId:candidate.selectedGroupId,ownerSubjectId:config.ownerSubjectId,ownerWalletAddress:config.ownerWalletAddress,termsSnapshot:terms},config);
          if (verified.target.leaseUserId || verified.target.deviceId || verified.target.activationStartAt || verified.target.activationEndAt) throw invalid('LICENSE_PASS_ALREADY_LEASED',409);
          verifyBulkLeaseSettings(verified.target,terms);
          const lease = verifyBulkLeaseReadback(code,{licenseId:candidate.licenseId,terms,egressAt,nowMs:now(),expectedCode:outcome.code});
          const latest = await currentConfig(config.tenantId,config.widgetId);
          if (latest?.revision !== config.revision || latest.state !== 'open' || !readyPoolEnabled()) throw invalid('LICENSE_PASS_EDIT_CONFLICT',409);
          if (!await store.putReadyLease({tenantId:config.tenantId,widgetId:config.widgetId,entryId:candidate.entryId,licenseId:candidate.licenseId,
            leaseCode:lease.code,leaseStartAt:lease.startAt,leaseEndAt:lease.endAt,sharePercentage:lease.sharePercentage,minUptimePercentage:lease.minUptimePercentage,
            durationMonths:terms.durationMonths,marketplaceOn:terms.marketplaceOn,verifiedAt:stamp()})) throw invalid('LICENSE_PASS_READY_STORAGE_UNCONFIRMED',503);
          await store.updateReadyLeaseOperation({tenantId:config.tenantId,operationId:operation.operationId,state:'ready',updatedAt:stamp()});
          created += 1;
        } catch (error) {
          blocked = true;
          candidateFailures += 1;
          await store.updateReadyLeaseOperation({tenantId:config.tenantId,operationId:operation.operationId,state:'uncertain',reasonCode:'BULK_READBACK_UNCONFIRMED',updatedAt:stamp()});
          logReadyCreateProviderFailure({tenantId:config.tenantId,widgetId:config.widgetId,licenseId:candidate.licenseId,error});
        }
      }
    } catch (error) {
      // failed_safe transitions only reserved rows. If batch begin committed
      // but its receipt was lost, creating rows retain their recovery fence.
      await settleUnstarted();
      blocked = true;
      batchError = error;
    }
    return {created,attempted,candidateFailures,blocked:blocked || Boolean(batchError),limited:batchError?.status===429 || batchError?.code==='PROVIDER_HTTP_429'};
  }

  async function recoverReadyLeaseOperations(session, config, { signal, deadlineAt } = {}) {
    if (typeof store.listReadyLeaseOperations !== 'function') return 0;
    let recovered = 0;
    const operations = await store.listReadyLeaseOperations({ tenantId: config.tenantId, widgetId: config.widgetId, nowAt: stamp(), limit: 2 });
    for (const operation of operations) {
      const at = stamp();
      if (!await store.claimReadyLeaseRecovery({ tenantId: config.tenantId, operationId: operation.operationId, expectedUpdatedAt: operation.updatedAt, updatedAt: at, expiresAt: new Date(now() + 5 * 60_000).toISOString() })) continue;
      try {
        if (await store.settleReadyOperationFromStock({ tenantId: config.tenantId, operationId: operation.operationId, updatedAt: stamp() })) { recovered += 1; continue; }
        // The revision also changes for creation-limit-only edits. This path
        // only reads an already-dispatched operation; validate its original
        // terms/group against current ownership and policy instead.
        const recoveredTarget = await validateWalletTarget(session, config.tenantId, { licenseId: operation.licenseId, selectedGroupId: operation.selectedGroupId, ownerSubjectId: config.ownerSubjectId, ownerWalletAddress: config.ownerWalletAddress, termsSnapshot: operation.terms }, config, null, { signal, deadlineAt });
        const code = await readLeaseCode(session, operation.licenseId, { timeoutMs: LICENSE_PASS_ISSUANCE_TIMEOUT_MS, signal, deadlineAt });
        if (operation.batchId) {
          if (recoveredTarget.target.leaseUserId || recoveredTarget.target.deviceId || recoveredTarget.target.activationStartAt || recoveredTarget.target.activationEndAt) throw invalid('LICENSE_PASS_ALREADY_LEASED',409);
          verifyBulkLeaseSettings(recoveredTarget.target,operation.terms);
          if (!await store.matchesReadyLeaseBatchResponse({operation,leaseCode:code?.leaseCode})) throw invalid('LEASE_CODE_GENERATION_UNCONFIRMED',502);
          verifyBulkLeaseReadback(code,{licenseId:operation.licenseId,terms:operation.terms,egressAt:operation.egressAt,nowMs:now()});
        }
        if (code === null && operation.reasonCode === 'PROVIDER_HTTP_400') {
          await store.updateReadyLeaseOperation({ tenantId: config.tenantId, operationId: operation.operationId, state: 'rejected', reasonCode: 'PROVIDER_HTTP_400', updatedAt: stamp() });
          continue;
        }
        const start = Date.parse(code?.startAt), end = Date.parse(code?.endAt);
        if (!code || (code.licenseId !== undefined && code.licenseId !== operation.licenseId) || typeof code.leaseCode !== 'string'
          || !Number.isFinite(start) || !Number.isFinite(end) || start > now() || end <= now()
          || code.sharePercentage !== operation.terms.sharePercentage || code.minUptimePercentage !== operation.terms.minUptimePercentage
          || Math.abs(end - start - operation.terms.durationMonths * 365.25 / 12 * 86400000) > 3.5 * 86400000) throw invalid('LEASE_CODE_GENERATION_UNCONFIRMED', 502);
        const latest = await currentConfig(config.tenantId, config.widgetId);
        if (latest?.revision !== config.revision || latest.state !== 'open') throw invalid('LICENSE_PASS_EDIT_CONFLICT', 409);
        const stored = await store.putReadyLease({ tenantId: config.tenantId, widgetId: config.widgetId, entryId: operation.entryId, licenseId: operation.licenseId,
          leaseCode: code.leaseCode, leaseStartAt: new Date(start).toISOString(), leaseEndAt: new Date(end).toISOString(),
          sharePercentage: code.sharePercentage, minUptimePercentage: code.minUptimePercentage,
          durationMonths: operation.terms.durationMonths, marketplaceOn: operation.terms.marketplaceOn, verifiedAt: stamp() });
        if (!stored) throw invalid('LICENSE_PASS_READY_STORAGE_UNCONFIRMED', 503);
        await store.updateReadyLeaseOperation({ tenantId: config.tenantId, operationId: operation.operationId, state: 'ready', updatedAt: stamp() });
        recovered += 1;
      } catch (error) {
        await store.updateReadyLeaseOperation({ tenantId: config.tenantId, operationId: operation.operationId, state: 'uncertain',
          reasonCode: operation.reasonCode === 'PROVIDER_HTTP_400' ? operation.reasonCode : typeof error?.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(error.code) ? error.code : 'READY_RECOVERY_UNCONFIRMED', updatedAt: stamp() });
      }
    }
    return recovered;
  }

  async function resolveScalableWidgetByName(tenantId, widgetName) {
    if (typeof store.listDefinitions !== "function") throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
    const matches = (await store.listDefinitions(tenantId)).filter(row => row?.scalableMode === true && row?.name === widgetName);
    if (matches.length === 0) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
    if (matches.length > 1) throw invalid("LICENSE_PASS_WIDGET_AMBIGUOUS", 409);
    return matches[0];
  }

  async function recordReadyCreateCandidateFailure(config, candidate, error) {
    logReadyCreateProviderFailure({
      tenantId: config.tenantId,
      widgetId: config.widgetId,
      licenseId: candidate.licenseId,
      error,
    });
    if (!isReadyCreateProviderCooldownError(error) || typeof store.putReadyCreateCooldown !== "function") return;
    const at = stamp();
    await store.putReadyCreateCooldown({
      tenantId: config.tenantId,
      licenseId: candidate.licenseId,
      cooldownUntil: new Date(now() + LICENSE_PASS_READY_CREATE_COOLDOWN_MS).toISOString(),
      reasonCode: typeof error?.code === "string" && /^[A-Z0-9_]{1,80}$/.test(error.code) ? error.code : "READY_CREATE_FAILED",
      updatedAt: at,
    });
  }

  async function fillReadyLeasePool({ maxCreates = 2, tenantId: scopeTenantId = null, widgetId: scopeWidgetId = null, deadlineAt, signal } = {}) {
    if (!readyPoolEnabled() || !Number.isSafeInteger(maxCreates) || maxCreates < 0 || typeof store.listOpenScalableWidgetDefinitions !== "function") return { created: 0, skipped: true };
    const since = new Date(now() - 60_000).toISOString();
    let budget = existingCodesOnly() ? 0 : maxCreates;
    if (typeof store.countRecentReadyCreates === "function") {
      const recent = await store.countRecentReadyCreates(since);
      budget = Math.min(budget, Math.max(0, LICENSE_PASS_READY_LEASE_MAX_CREATES_PER_MINUTE - recent));
    }
    const open = await store.listOpenScalableWidgetDefinitions();
    let created = 0;
    let attempted = 0;
    let candidateFailures = 0;
    let reviewed = 0;
    const outOfTime = () => Number.isFinite(deadlineAt) && now() >= deadlineAt - 100000;
    for (const { tenantId, widgetId } of open) {
      if (outOfTime()) break;
      if (scopeTenantId && tenantId !== scopeTenantId) continue;
      if (scopeWidgetId && widgetId !== scopeWidgetId) continue;
      try {
        const config = await currentConfig(tenantId, widgetId);
        const limit = config?.readyLeaseLimit ?? LICENSE_PASS_READY_LEASE_LIMIT_DEFAULT;
        if (!config || config.state !== "open" || config.scalableMode !== true || !Number.isSafeInteger(limit) || limit < 0) continue;
        const session = await getProviderSession(tenantId);
        if (typeof store.listReadyLeasesForReview === "function") {
          const stale = await store.listReadyLeasesForReview({ tenantId, widgetId, verifiedBefore: new Date(now() - 5 * 60_000).toISOString(), limit: 4 });
          for (const ready of stale) { if (outOfTime()) break; await reviewReadyLease(session, config, ready, { signal, deadlineAt }); reviewed += 1; }
        }
        await recoverReadyLeaseOperations(session, config, { signal, deadlineAt });
        // Creation limits and the shared attempt budget must not disable
        // read-only maintenance of codes that already exist.
        if (existingCodesOnly() || limit === 0 || created >= budget) continue;
        let readyCount = await store.countReadyLeases({ tenantId, widgetId, nowAt: stamp() });
        if (bulkReadyTenantEnabled(env,tenantId)) {
          const size = Math.min(limit-readyCount,budget-created,LICENSE_PASS_BULK_MAX);
          if (size>0 && !outOfTime()) {
            const candidates = await store.listReadyLeaseCandidates({tenantId,widgetId,limit:size,nowAt:stamp(),freshOnly:true});
            if (outOfTime()) break;
            const result = await issueReadyBatch(session,config,candidates, { signal, deadlineAt });
            created += result.created; attempted += result.attempted; candidateFailures += result.candidateFailures;
            if (result.blocked || result.limited) return {created,skipped:false,blocked:result.blocked,limited:result.limited,attempted,candidateFailures,reviewed};
          }
          continue;
        }
        const successCap = Math.min(limit - readyCount, budget - created, 2);
        let widgetCreated = 0;
        let widgetAttempts = 0;
        while (!outOfTime() && widgetCreated < successCap && widgetAttempts < LICENSE_PASS_READY_FILL_MAX_ATTEMPTS_PER_RUN) {
          const candidates = await store.listReadyLeaseCandidates({ tenantId, widgetId, limit: 1, nowAt: stamp() });
          if (candidates.length === 0 || outOfTime()) break;
          widgetAttempts += 1;
          attempted += 1;
          const candidate = candidates[0];
          try {
            if (await issueReadyCandidate(session, config, candidate, null, { signal, deadlineAt })) {
              created += 1;
              widgetCreated += 1;
              readyCount += 1;
            }
          } catch (error) {
            if (error?.status === 429 || error?.code === "PROVIDER_HTTP_429") {
              return { created, skipped: false, limited: true, attempted, candidateFailures };
            }
            candidateFailures += 1;
            await recordReadyCreateCandidateFailure(config, candidate, error);
            if (!isReadyCreateProviderCooldownError(error)) return { created, skipped: false, blocked: true, attempted, candidateFailures };
          }
        }
      } catch (error) {
        if (bulkReadyTenantEnabled(env,tenantId)) return {created,skipped:false,blocked:true,attempted,candidateFailures,reviewed,
          reason:error?.code === 'LICENSE_PASS_BULK_SCHEMA_REQUIRED' ? error.code : 'LICENSE_PASS_BULK_BLOCKED'};
        // One legacy pass must not stop the others.
      }
    }
    return { created, skipped: budget < 1 && reviewed === 0, attempted, candidateFailures, reviewed };
  }

  const feature = {
    createOperatorCreateBatch({ tenantId, subjectId, walletAddress, widgetId, ids, pacedWrite }) {
      if (env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== '1' || env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED !== '1') throw invalid('BULK_DISABLED', 503);
      return createLockedBulkRpcBatch({ action: 'create', ids, pacedWrite, send: async (licenseIds, groupKey) => {
        if (env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== '1' || env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED !== '1'
          || !readyPoolEnabled() || !createHardeningEnabled() || existingCodesOnly() || store.durable !== true) throw invalid('LICENSE_PASS_GENERATION_DISABLED', 503);
        const { revision, terms } = JSON.parse(groupKey);
        const current = await currentConfig(tenantId, widgetId);
        if (current?.state !== 'open' || current.revision !== revision) throw invalid('LICENSE_PASS_EDIT_CONFLICT', 409);
        const session = await getProviderSession(tenantId);
        if (session.subjectId !== subjectId || normalizedWallet(session.walletAddress) !== normalizedWallet(walletAddress)) throw invalid('LICENSE_PASS_OWNER_REQUIRED', 403);
        return request(LICENSE_PASS_BULK_COMMAND.path, { method: LICENSE_PASS_BULK_COMMAND.method, accessToken: session.accessToken,
          timeoutMs: LICENSE_PASS_ISSUANCE_TIMEOUT_MS, body: buildBulkLeaseBody(licenseIds, terms) });
      } });
    },
    // Only the internal bound runner can supply a batch to operatorRevoke.
    // It keeps each individual revocation lock until its item settles.
    createOperatorRevokeBatch({ tenantId, subjectId, walletAddress, ids, pacedWrite }) {
      if (env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== '1' || env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED !== '1') throw invalid('BULK_DISABLED', 503);
      return createLockedBulkRpcBatch({ action: 'revoke', ids, pacedWrite, send: async licenseIds => {
        if (env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== '1' || env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED !== '1'
          || env.NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED !== '1' || !licensePassRevokeEnabledFromEnv(env)
          || env.UNETWORK_LIVE_MUTATIONS !== '1' || env.NODEHUB_LICENSE_PASS_WRITES_FROZEN === '1') throw invalid('LICENSE_PASS_REVOKE_UNCONFIRMED', 503);
        const session = await getProviderSession(tenantId);
        if (session.subjectId !== subjectId || normalizedWallet(session.walletAddress) !== normalizedWallet(walletAddress)) throw invalid('LICENSE_PASS_OWNER_REQUIRED', 403);
        return request(LICENSE_PASS_BULK_END_COMMAND.path, { method: LICENSE_PASS_BULK_END_COMMAND.method,
          accessToken: session.accessToken, timeoutMs: 2500, requireStatus200: true, body: { license_ids: licenseIds } });
      } });
    },
    async ownerTermsTarget(context, reservationId, { allowRecovery = false } = {}) {
      if (env.NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED !== "1") throw invalid("ADMIN_TOOLS_DISABLED", 404);
      assertPattern(reservationId, /^[A-Za-z0-9_-]{8,64}$/, "LICENSE_PASS_PASS_NOT_FOUND", 404);
      const { session, tenantId } = await requireSession(context);
      const reservation = await readReservation(tenantId, reservationId);
      if (!reservation || reservation.ownerSubjectId !== session.subjectId || normalizedWallet(reservation.ownerWalletAddress) !== normalizedWallet(session.walletAddress)) return null;
      const allocation = await readAllocation(tenantId, reservationId);
      const issued = reservation.state === "assigned" && allocation?.state === "issued";
      const recovering = allowRecovery && reservation.state === "released" && allocation?.state === "released" && allocation.reason === "REVOKED_REISSUE";
      if (!issued && !recovering) return null;
      return { tenantId, reservationId, licenseId: reservation.licenseId };
    },
    async ownerTermsReissue(context, { reservationId, terms, reissueId } = {}) {
      if (env.NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED !== "1") return { status: "refused", reasonCode: "ADMIN_TOOLS_DISABLED" };
      if (typeof reissueId !== "string" || !/^[0-9a-f]{64}$/.test(reissueId)) return { status: "refused", reasonCode: "TERMS_PREVIEW_REQUIRED" };
      const target = await feature.ownerTermsTarget(context, reservationId, { allowRecovery: true });
      if (!target) return { status: "refused", reasonCode: "TERMS_TARGET_UNAVAILABLE" };
      const validated = validatedPassTerms(terms);
      return feature.operatorRevoke({ action: "reissue", licenseId: target.licenseId, allocationId: reservationId, reason: "ADMIN", dryRun: false, idempotencyKey: reissueId },
        { ownerTerms: { capability: ownerTermsCapability, tenantId: target.tenantId, reservationId, terms: validated, context } });
    },
    async ownerList(context, widgetId = null) {
      const { session, tenantId } = await requireSession(context);
      return { data: await ownerListData(tenantId, widgetId, session) };
    },
    async ownerPassUpdate(context, body) {
      const { session, tenantId } = await requireSession(context);
      if (body?.tenantId !== undefined || body?.owner !== undefined
        || body?.ownerSubjectId !== undefined || body?.ownerWalletAddress !== undefined || body?.walletAddress !== undefined) throw invalid();
      const creatingWallet = body?.action === "wallet-create";
      const creating = body?.action === "create" || creatingWallet;
      if (!creating) assertPattern(body?.widgetId, WIDGET_ID, "LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      const action = body?.action === "create" ? "save" : body?.action;
      const result = await feature.ownerUpdate(context, { ...body, action }, { multiPass: true, creating, widgetId: body?.widgetId });
      return { data: { ...(await ownerListData(tenantId, result.data.widget.widgetId, session)), token: result.data.token ?? null, poolResult: result.data.poolResult, stockResult: result.data.stockResult, rejected: result.data.rejected } };
    },
    async ownerConfig(context) {
      const { session, tenantId } = await requireSession(context);
      return { data: { ...(await ownerData(tenantId)), walletModeEnabled: scalableModeEnabled(), walletOptions: await ownerWalletOptions(session, tenantId) } };
    },

    /**
     * The owner's one write surface. `publish` mints a new token and opens the
     * widget in one step, because that is the action a person actually takes;
     * `close` leaves the token in place so reopening does not require handing
     * the snippet to the tenant again.
     */
    async ownerUpdate(context, body, { multiPass = false, creating = false, widgetId = null } = {}) {
      const { session, tenantId } = await requireSession(context);
      const action = assertPattern(body?.action, /^[a-z-]{3,17}$/);
      if (!LICENSE_PASS_ACTIONS.includes(action)) throw invalid("LICENSE_PASS_ACTION_INVALID");
      const at = stamp();
      let config = creating ? null : await currentConfig(tenantId, widgetId);
      if (OVERLAP_ACTIONS.includes(action)) {
        if (config?.policyVersion !== 2) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
        const owner = await assertWalletOwnerSession(session, tenantId, { requireFeature: false });
        if (config.scalableMode === true && (config.ownerSubjectId !== owner.subjectId
          || normalizedWallet(config.ownerWalletAddress) !== owner.walletAddress)) throw invalid("LICENSE_PASS_OWNER_REQUIRED", 403);
        if (body.expectedRevision !== config.revision) throw invalid("LICENSE_PASS_EDIT_CONFLICT", 409);
        if (!config.tokenHash) throw invalid("LICENSE_PASS_TOKEN_REQUIRED", 409);
        const issuing = action === "issue-overlap";
        if (issuing === Boolean(config.secondaryTokenHash)) throw invalid("LICENSE_PASS_OVERLAP_CONFLICT", 409);
        const token = issuing ? mintedWidgetToken() : null;
        const promoting = action === "promote-secondary";
        const next = {
          tokenHash: promoting ? config.secondaryTokenHash : config.tokenHash,
          tokenIssuedAt: promoting ? config.secondaryTokenIssuedAt : config.tokenIssuedAt,
          secondaryTokenHash: issuing ? await hashLicensePassToken(token) : null,
          secondaryTokenIssuedAt: issuing ? at : null,
          updatedAt: at,
        };
        if (typeof store.writeWidgetCredentials !== "function") throw invalid("LICENSE_PASS_OVERLAP_UNAVAILABLE", 503);
        if (!await store.writeWidgetCredentials(config, next)) throw invalid("LICENSE_PASS_EDIT_CONFLICT", 409);
        record({ eventType: "license_pass_widget_credentials_updated", accountId: tenantId, metadata: { action } });
        return { data: { ...(await ownerData(tenantId, config.widgetId)), token } };
      }
      if (licensePassIssuingFrozenFromEnv(env) && licensePassOwnerActionBlockedDuringIssuingFreeze(action, { scalableMode: config?.scalableMode === true })) {
        throw invalid("LICENSE_PASS_WRITES_FROZEN", 503);
      }
      const scalableAction = action === "wallet-create" || action === "wallet-configure" || action === "refresh-pool" || action === "bind-token"
        || config?.scalableMode === true;
      if (scalableAction) await assertWalletOwnerSession(session, tenantId, { requireFeature: action !== "close" });
      else {
        // A scoped stop remains possible after the cap-one activation window ends.
        assertCap1PilotOwner(env, tenantId, now(), { allowExpired: action === "close" });
      }
      const useDefinition = multiPass || config?.policyVersion === 2 || scalableAction;
      if (config?.policyVersion === 2 && (!Number.isSafeInteger(body?.expectedRevision) || body.expectedRevision !== config.revision)) throw invalid("LICENSE_PASS_EDIT_CONFLICT", 409);
      let expectedRevision = config?.policyVersion === 2 ? config.revision : 0;
      let expectedTokenHash = config?.tokenHash;
      const writeConfig = async (next) => {
        if (next.scalableMode === true) {
          const owner = await assertWalletOwnerSession(session, tenantId, { requireFeature: action !== "close" });
          if (next.tenantId !== tenantId || next.hardLimit !== 0 || next.policyVersion !== 2
            || next.ownerSubjectId !== owner.subjectId || normalizedWallet(next.ownerWalletAddress) !== owner.walletAddress
            || next.explicitOptIn !== true && next.state === "open") throw invalid("LICENSE_PASS_POLICY_REQUIRED", 403);
        } else assertCap1PilotPolicy(env, next, { issuing: false, now: now(), allowExpired: action === "close" });
        if (useDefinition) {
          if (!await store.writeDefinition(next, expectedRevision, { expectedTokenHash })) throw invalid("LICENSE_PASS_EDIT_CONFLICT", 409);
          expectedRevision += 1;
          expectedTokenHash = next.tokenHash;
        } else await store.writeConfig(next);
      };
      let widgetToken = null;

      if (action === "wallet-create") {
        if (!creating || config || body?.explicitOptIn !== true) throw invalid("LICENSE_PASS_OPT_IN_REQUIRED", 403);
        const owner = await assertWalletOwnerSession(session, tenantId);
        const name = assertPattern(body?.name ?? "Wallet pass", NAME, "LICENSE_PASS_NAME_INVALID");
        const terms = assertPattern(body?.terms ?? LICENSE_PASS_DEFAULT_TERMS_TEXT, TERMS, "LICENSE_PASS_TERMS_INVALID");
        const policy = normalizePassPolicy(body?.policy ?? {}, { hardLimit: 0, allowedOrigins: [], passExpiresAt: null });
        if (policy.hardLimit !== 0) throw invalid("LICENSE_PASS_POLICY_REQUIRED", 403);
        const walletPolicy = normalizeWalletInventoryPolicy({
          scalableMode: true,
          explicitOptIn: true,
          inventoryLimit: body?.inventoryLimit ?? 1000,
          readyLeaseLimit: body?.readyLeaseLimit ?? LICENSE_PASS_READY_LEASE_LIMIT_DEFAULT,
          groupOverrides: body?.groupOverrides ?? [],
          ownerSubjectId: owner.subjectId,
          ownerWalletAddress: owner.walletAddress,
        });
        // Creating a paused dispenser needs the wallet's lease defaults and a
        // check that any group override belongs to this owner. It does not
        // select licenses, so it must not walk the directory.
        const options = await ownerWalletOptions(session, tenantId);
        if (!options.available || !options.defaults) throw invalid("LICENSE_PASS_WALLET_DEFAULTS_UNAVAILABLE", 503);
        const ownedGroupIds = new Set(options.groups.map(group => group.groupId));
        for (const override of walletPolicy.groupOverrides) {
          if (!ownedGroupIds.has(override.groupId)) throw invalid("LICENSE_PASS_GROUP_OVERRIDE_NOT_OWNED", 403);
        }
        widgetToken = mintedWidgetToken();
        const next = {
          tenantId,
          widgetId: createId("lpw"),
          name,
          terms,
          ...licensePassTermsForNewPass(options.defaults),
          policyVersion: 2,
          hardLimit: 0,
          allowedOrigins: policy.allowedOrigins,
          passExpiresAt: policy.passExpiresAt,
          ...walletPolicy,
          inventoryRevision: 1,
          state: "closed",
          tokenHash: await hashLicensePassToken(widgetToken),
          tokenIssuedAt: at,
          createdAt: at,
          updatedAt: at,
          legacy: false,
        };
        await writeConfig(next);
        config = await currentConfig(tenantId, next.widgetId);
        expectedRevision = config.revision;
      } else if (action === "wallet-configure") {
        if (!config || config.scalableMode !== true || typeof body?.explicitOptIn !== "boolean") throw invalid("LICENSE_PASS_OPT_IN_REQUIRED", 403);
        if (body?.leaseTerms !== undefined) throw invalid("LICENSE_PASS_TERMS_INVALID");
        const owner = await assertWalletOwnerSession(session, tenantId);
        const name = assertPattern(body?.name ?? config.name, NAME, "LICENSE_PASS_NAME_INVALID");
        const terms = assertPattern(body?.terms ?? config.terms ?? "", TERMS, "LICENSE_PASS_TERMS_INVALID");
        const policy = normalizePassPolicy(body?.policy ?? {}, config);
        if (policy.hardLimit !== 0) throw invalid("LICENSE_PASS_POLICY_REQUIRED", 403);
        const walletPolicy = normalizeWalletInventoryPolicy({
          scalableMode: true,
          explicitOptIn: body.explicitOptIn,
          inventoryLimit: body.inventoryLimit,
          readyLeaseLimit: body.readyLeaseLimit,
          groupOverrides: body.groupOverrides,
          ownerSubjectId: owner.subjectId,
          ownerWalletAddress: owner.walletAddress,
        }, config);
        const candidate = { ...config, ...policy, ...walletPolicy };
        const selected = await freshWalletInventory(session, tenantId, { forceRefresh: true, config: candidate });
        const inventoryPolicyChanged = config.inventoryLimit !== walletPolicy.inventoryLimit
          || JSON.stringify(config.groupOverrides ?? []) !== JSON.stringify(walletPolicy.groupOverrides);
        const next = {
          ...candidate,
          name,
          terms,
          state: body.explicitOptIn ? config.state : "closed",
          inventoryRevision: config.inventoryRevision + (inventoryPolicyChanged ? 1 : 0),
          updatedAt: at,
        };
        await writeConfig(next);
        config = await currentConfig(tenantId, config.widgetId);
        expectedRevision = config.revision;
        if (body.explicitOptIn) await persistWalletInventory(config, selected);
      } else if (action === "stock-existing") {
        if (!config || config.scalableMode !== true || config.explicitOptIn !== true) throw invalid("LICENSE_PASS_OPT_IN_REQUIRED", 403);
        const stockResult = await stockExistingCodes(session, config, body);
        return { data: { ...(await ownerData(tenantId, config.widgetId)), stockResult, rejected: stockResult.rejected } };
      } else if (action === "refresh-pool") {
        if (!config || config.scalableMode !== true || config.explicitOptIn !== true) throw invalid("LICENSE_PASS_OPT_IN_REQUIRED", 403);
        const refreshed = await refreshWalletConfig(session, config, { forceRefresh: true });
        config = refreshed.config;
        expectedRevision = config.revision;
      } else if (action === "publish" && config?.scalableMode === true) {
        if (config.explicitOptIn !== true) throw invalid("LICENSE_PASS_OPT_IN_REQUIRED", 403);
        await assertWalletOwnerSession(session, tenantId);
        widgetToken = mintedWidgetToken();
        config = { ...config, tokenHash: await hashLicensePassToken(widgetToken), tokenIssuedAt: at, updatedAt: at };
        await writeConfig(config);
      } else if (action === "bind-token" && config?.scalableMode === true) {
        if (!config || config.explicitOptIn !== true) throw invalid("LICENSE_PASS_OPT_IN_REQUIRED", 403);
        await assertWalletOwnerSession(session, tenantId);
        const presentedToken = body?.token;
        const presentedHash = await hashLicensePassToken(presentedToken);
        if (config.tokenHash === null) {
          config = { ...config, tokenHash: presentedHash, tokenIssuedAt: at, updatedAt: at };
          await writeConfig(config);
        } else if (!timingSafeHexEqual(presentedHash, config.tokenHash)) {
          throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
        }
      } else if (action === "save" || action === "publish") {
        if (config?.scalableMode === true) throw invalid("LICENSE_PASS_ACTION_INVALID");
        // `publish` is the action a person takes first, so it has to stand on
        // its own: no name in the body and no config yet falls back to a
        // renameable label rather than refusing the only step that matters.
        const name = assertPattern(body?.name ?? config?.name ?? "License pass", NAME, "LICENSE_PASS_NAME_INVALID");
        const terms = assertPattern(body?.terms ?? config?.terms ?? LICENSE_PASS_DEFAULT_TERMS_TEXT, TERMS, "LICENSE_PASS_TERMS_INVALID");
        if (body?.leaseTerms !== undefined && (!body.leaseTerms || typeof body.leaseTerms !== "object" || Array.isArray(body.leaseTerms))) throw invalid("LICENSE_PASS_TERMS_INVALID");
        const requestedTerms = { ...(config ? {
          sharePercentage: config.sharePercentage,
          durationMonths: config.durationMonths,
          minUptimePercentage: config.minUptimePercentage,
          marketplaceOn: config.marketplaceOn,
        } : {}), ...body?.leaseTerms };
        const leaseTerms = useDefinition ? validatedPassTerms(requestedTerms) : resolveLicensePassTerms({ requested: requestedTerms });
        config = config
          ? { ...config, name, terms, ...leaseTerms, updatedAt: at }
          : { tenantId, widgetId: createId("lpw"), name, terms, ...leaseTerms, state: "closed", tokenHash: null, tokenIssuedAt: null, createdAt: at, updatedAt: at };
        if (useDefinition) config = { ...config, state: config.policyVersion === 2 ? config.state : "closed", ...normalizePassPolicy(body?.policy, config), ...validatedPassTerms(config), legacy: config.legacy ?? !creating };
        if (action === "publish") {
          widgetToken = mintedWidgetToken();
          config = { ...config, tokenHash: await hashLicensePassToken(widgetToken), tokenIssuedAt: at, state: useDefinition ? config.state : "open", updatedAt: at };
        }
        await writeConfig(config);
      } else if (action === "open" || action === "close") {
        if (!config) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
        if (action === "open" && config.tokenHash === null) throw invalid("LICENSE_PASS_TOKEN_REQUIRED", 409);
        if (config.scalableMode === true) {
          if (action === "open") {
            if (config.explicitOptIn !== true) throw invalid("LICENSE_PASS_OPT_IN_REQUIRED", 403);
            const refreshed = await refreshWalletConfig(session, config, { forceRefresh: true });
            config = refreshed.config;
            expectedRevision = config.revision;
            expectedTokenHash = config.tokenHash;
          }
        }
        config = { ...config, state: action === "open" ? "open" : "closed", updatedAt: at };
        await writeConfig(config);
      } else if (action === "add-pool") {
        if (!config) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
        if (config.scalableMode === true) throw invalid("LICENSE_PASS_ACTION_INVALID");
        assertCap1PilotPolicy(env, config, { issuing: false, now: now() });
        if (typeof readOwnedLicenses !== "function") throw invalid("LICENSE_PASS_TARGET_READ_UNAVAILABLE", 503);
        const requested = Array.isArray(body?.licenseIds) ? body.licenseIds : null;
        if (!requested || requested.length === 0 || requested.length > LICENSE_PASS_MAX_POOL_BATCH) throw invalid("LICENSE_PASS_TARGET_INVALID");
        const licenseIds = [...new Set(requested.map((value) => assertPattern(value, LICENSE_ID, "LICENSE_PASS_TARGET_INVALID")))];
        assertCap1PilotLicense(env, licenseIds, now());
        const rows = await readOwnedLicenses(session, licenseIds);
        if (!Array.isArray(rows)) throw invalid("LICENSE_PASS_TARGET_READ_UNAVAILABLE", 503);
        const byId = new Map(rows.map((row) => [row?.id, row]));
        const accepted = [];
        const rejected = [];
        for (const licenseId of licenseIds) {
          const row = byId.get(licenseId);
          // The account-scoped read is also the ownership gate: a license the
          // account does not hold simply is not in the answer, so it is refused
          // as not owned rather than evaluated as an unknown row.
          if (!row) {
            rejected.push({ licenseId, reason: LICENSE_PASS_ELIGIBILITY.NOT_OWNED });
            continue;
          }
          const eligibility = evaluateLicensePassEligibility({ licenseId, row, ownerWalletAddress: session.walletAddress });
          let explicitFactsOkay = true;
          if (config.policyVersion === 2) {
            try { assertExplicitTarget(row, licenseId, normalizedWallet(session.walletAddress)); }
            catch { explicitFactsOkay = false; }
          }
          if (!eligibility.eligible || !explicitFactsOkay) {
            rejected.push({ licenseId, reason: eligibility.eligible ? LICENSE_PASS_ELIGIBILITY.STATE_UNKNOWN : eligibility.reason });
            continue;
          }
          accepted.push({
            tenantId,
            ...(useDefinition ? { widgetId: config.widgetId } : {}),
            entryId: createId("lpe"),
            licenseId,
            alias: typeof row.alias === "string" && row.alias.length > 0 ? row.alias.slice(0, 128) : null,
            leaseState: deriveLicenseLeaseState(row),
            // The entry is claimable the moment it is written: an ineligible
            // license was refused above rather than stored in the pool, so the
            // only state a new entry can have is `available`.
            state: "available",
            addedAt: at,
            updatedAt: at,
          });
        }
        const outcomes = accepted.length > 0 ? await store.addPoolEntries(accepted) : [];
        for (const outcome of outcomes) if (outcome.outcome === "conflict") rejected.push({ licenseId: outcome.licenseId, reason: "POOL_CONFLICT" });
        record({ eventType: "license_pass_pool_updated", accountId: tenantId, metadata: { route: "add-pool", quantity: outcomes.filter((entry) => entry.outcome === "inserted" || entry.outcome === "revived").length } });
        return { data: { ...(await ownerData(tenantId, config?.widgetId)), poolResult: outcomes, rejected } };
      } else {
        if (!config) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
        if (config.scalableMode === true) throw invalid("LICENSE_PASS_ACTION_INVALID");
        assertCap1PilotPolicy(env, config, { issuing: false, now: now() });
        const requested = Array.isArray(body?.entryIds) ? body.entryIds : null;
        if (!requested || requested.length === 0 || requested.length > LICENSE_PASS_MAX_POOL_BATCH) throw invalid("LICENSE_PASS_TARGET_INVALID");
        const entryIds = [...new Set(requested.map((value) => assertPattern(value, ID, "LICENSE_PASS_TARGET_INVALID")))];
        const removed = [];
        const refused = [];
        for (const entryId of entryIds) {
          const disabled = await store.disablePoolEntry({ tenantId, entryId, updatedAt: at, ...(useDefinition ? { widgetId: config.widgetId } : {}) });
          if (disabled) removed.push(entryId);
          else refused.push(entryId);
        }
        record({ eventType: "license_pass_pool_updated", accountId: tenantId, metadata: { route: "remove-pool", quantity: removed.length } });
        return { data: { ...(await ownerData(tenantId, config?.widgetId)), poolResult: { removed, refused } } };
      }

      const data = { ...(await ownerData(tenantId, config?.widgetId)), token: widgetToken };
      if (widgetToken) record({ eventType: "license_pass_published", accountId: tenantId, metadata: { state: config.state } });
      return { data };
    },

    /**
     * Owner activity: the passes this tenant handed out and the provider work
     * each one still needs. Newest first, bounded, and again without the
     * visitor's key or its hash.
     */
    async ownerActivity(context, query) {
      const { tenantId } = await requireSession(context);
      const limit = boundedLimit(query?.limit);
      const widgetId = query?.get?.("widgetId") ?? query?.widgetId;
      if (widgetId) await currentConfig(tenantId, widgetId);
      const [reservations, jobs, allocations] = await Promise.all([
        store.listReservations(tenantId, { limit, widgetId }),
        store.listJobs(tenantId, { limit, widgetId }),
        typeof store.listAllocations === "function" ? store.listAllocations(tenantId, { limit, widgetId }) : [],
      ]);
      const allocationById = new Map(allocations.map((allocation) => [allocation.reservationId, allocation]));
      const reservationById = new Map(reservations.map(row => [row.reservationId, row]));
      const canReconcile = allocation => {
        if (allocation.state === "ambiguous") return true;
        const row = reservationById.get(allocation.reservationId);
        return allocation.state === "reserved" && row?.state === "reserved" && row.updatedAt > row.createdAt && Date.parse(row.updatedAt) <= now() - LICENSE_PASS_ACTIVATION_GRACE_MS;
      };
      const safeAllocation = (allocation) => allocation ? {
        state: allocation.state,
        reason: allocation.reason,
        leaseStartsAt: allocation.leaseStartAt,
        leaseEndsAt: allocation.leaseEndAt,
        ...shareView(allocation.sharePercentage),
        minimumUptimePercentage: allocation.minUptimePercentage,
        reconciledAt: allocation.reconciledAt,
      } : null;
      return {
        data: {
          reservations: reservations.map((reservation) => ({ ...ownerActivityView(reservation), allocation: safeAllocation(allocationById.get(reservation.reservationId)) })),
          allocations: allocations.map((allocation) => ({ reservationId: allocation.reservationId, canReconcile: canReconcile(allocation), ...safeAllocation(allocation), createdAt: allocation.createdAt, updatedAt: allocation.updatedAt })),
          jobs: jobs.map(jobView),
        },
      };
    },

    /**
     * One owner reconciliation for an ambiguous allocation. A confirmed
     * provider lease moves the local operation to `issued`. A scalable null
     * read releases the license. A thrown read stays ambiguous so a later
     * read can still settle it. Neither path creates a lease.
     */
    async ownerReconcile(context, body) {
      const { session: ownerSession, tenantId } = await requireSession(context);
      // Reconciliation reads the already selected provider lease; it never
      // repeats issuance and must remain available after the pilot expires.
      const reservationId = assertPattern(body?.reservationId, ID, "LICENSE_PASS_PASS_NOT_FOUND", 404);
      let allocation = await readAllocation(tenantId, reservationId);
      let reservation = await readReservation(tenantId, reservationId);
      if (!allocation || !reservation) throw invalid("LICENSE_PASS_PASS_NOT_FOUND", 404);
      const config = await currentConfig(tenantId, reservation.widgetId);
      if (reservation.scalableMode === true) {
        // This is a read-only recovery of the already-reserved row. It must not
        // depend on the public issuance switch, current opt-in, pass expiry, or
        // the cap-one license pin; the immutable owner/pass binding remains the
        // authorization boundary after a close or policy edit.
        const owner = await ownerIdentity(tenantId);
        if (!config || config.tenantId !== tenantId || config.widgetId !== reservation.widgetId
          || !owner || ownerSession.subjectId !== owner.subjectId || normalizedWallet(ownerSession.walletAddress) !== owner.walletAddress
          || reservation.ownerSubjectId !== owner.subjectId || normalizedWallet(reservation.ownerWalletAddress) !== owner.walletAddress
          || config.ownerSubjectId !== owner.subjectId || normalizedWallet(config.ownerWalletAddress) !== owner.walletAddress
          || allocation.ownerSubjectId !== undefined && allocation.ownerSubjectId !== owner.subjectId
          || allocation.ownerWalletAddress !== undefined && normalizedWallet(allocation.ownerWalletAddress) !== owner.walletAddress) {
          throw invalid("LICENSE_PASS_OWNER_REQUIRED", 403);
        }
      } else {
        assertCap1PilotOwner(env, tenantId, now(), { allowExpired: true });
        assertCap1PilotLicense(env, [reservation.licenseId], now(), { allowExpired: true });
        assertCap1PilotPolicy(env, config, { issuing: false, now: now(), allowExpired: true });
      }
      if (allocation.state === "reserved" && reservation.state === "reserved") {
        const at = stamp();
        const cutoff = new Date(now() - LICENSE_PASS_ACTIVATION_GRACE_MS).toISOString();
        if (!(reservation.updatedAt > reservation.createdAt) || reservation.updatedAt > cutoff) throw invalid("LICENSE_PASS_RECONCILE_NOT_REQUIRED", 409);
        if (typeof store.quarantineInterruptedReservation !== "function") throw invalid("LICENSE_PASS_RECONCILE_UNAVAILABLE", 503);
        await store.quarantineInterruptedReservation({ tenantId, reservationId, expectedUpdatedAt: reservation.updatedAt, staleBefore: cutoff, updatedAt: at });
        reservation = await readReservation(tenantId, reservationId);
        allocation = await readAllocation(tenantId, reservationId);
      }
      // A concurrent completion or reconciliation may have already settled it.
      if (reservation?.state === "assigned" && allocation?.state === "issued") return { data: { reservationId, state: "issued", reconciledAt: allocation.reconciledAt ?? allocation.updatedAt } };
      if (allocation?.state !== "ambiguous" || reservation?.state !== "released") throw invalid("LICENSE_PASS_RECONCILE_NOT_REQUIRED", 409);
      if (typeof providerSessionForTenant !== "function" || typeof readLeaseCode !== "function") throw invalid("LICENSE_PASS_RECONCILE_UNAVAILABLE", 503);
      const session = await getProviderSession(tenantId);
      const owned = await freshOwnedTarget(session, tenantId, reservation.licenseId, { strict: true, requireEligible: false });
      let lease;
      try { lease = await readLeaseCode(session, reservation.licenseId, { timeoutMs: LICENSE_PASS_ISSUANCE_TIMEOUT_MS }); } catch { throw invalid("LICENSE_PASS_RECONCILE_UNAVAILABLE", 503); }
      const occupancy = classifyLicenseOccupancy({ safeReadback: env.NODEHUB_LICENSE_PASS_REVOKE_SAFE_READBACK === "1", row: owned?.target, lease, nowMs: now() });
      const settled = await settleObservedLease({ tenantId, reservation, lease, at: stamp(), occupancy });
      return { data: settled.data };
    },

    /**
     * One provider write, one authoritative code readback, and no retry. The
     * same helper serves the legacy owner action and the public Request License
     * path; only the public path receives the bearer code in its response.
     */
    // Internal entry point for the bulk runner. It is not an HTTP route.
    // The caller must add per-item audit/idempotency before exposing it.
    async ownerBulkCreateCandidate(context, body, { bulkExecution } = {}) {
      if (env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== "1") return { status: "refused", reasonCode: "BULK_DISABLED" };
      const { session, tenantId } = await requireSession(context);
      await assertWalletOwnerSession(session, tenantId);
      const widgetId = assertPattern(body?.widgetId, WIDGET_ID, "LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      const licenseId = assertPattern(body?.licenseId, LICENSE_ID, "LICENSE_PASS_TARGET_NOT_ELIGIBLE", 409);
      const config = await currentConfig(tenantId, widgetId);
      const rows = await store.listPool(tenantId, { widgetId, limit: 10000 });
      const matches = rows.filter(row => row.licenseId === licenseId && row.state === "available");
      const cooldown = typeof store.listReadyCreateCooldownLicenseIds === "function"
        ? await store.listReadyCreateCooldownLicenseIds(tenantId, { licenseIds: [licenseId], nowAt: stamp() }) : null;
      if (!config || !Array.isArray(cooldown) || cooldown.includes(licenseId) || matches.length !== 1) return { status: "refused", reasonCode: "TARGET_INELIGIBLE" };
      if (body?.dryRun !== false) return { status: "skipped", reason: "dry_run" };
      if (!bulkExecution || !readyPoolEnabled() || existingCodesOnly() || !createHardeningEnabled() || store.durable !== true) return { status: "refused", reasonCode: "BULK_DISABLED" };
      try {
        await issueReadyCandidate(session, config, matches[0], bulkExecution);
        return { status: "created" };
      } catch { return { status: "unknown_retry" }; }
    },

    async ownerActivate(context, body) {
      const { session, tenantId } = await requireSession(context);
      const reservationId = assertPattern(body?.reservationId, ID, "LICENSE_PASS_PASS_NOT_FOUND", 404);
      return activateReservation({ session, tenantId, reservationId, publicResponse: false });
    },

    /**
     * The anonymous descriptor the widget renders from: the tenant's public
     * name and terms and whether anything is dispensible right now. Unknown and
     * unpublished widgets are one answer, so the endpoint is not an oracle for
     * which tenants are mid-setup.
     */
    async publicWidget(widgetId, { origin: requestOrigin } = {}) {
      const id = assertPattern(widgetId, WIDGET_ID, "LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      const config = await store.readConfigByWidget(id);
      if (!config || config.tokenHash === null) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      const counts = await store.countPool(config.tenantId, config.policyVersion === 2 ? { widgetId: config.widgetId } : {});
      if (config.scalableMode === true && existingCodesOnly()) counts.available = typeof store.countReadyLeases === "function" ? await store.countReadyLeases({ tenantId: config.tenantId, widgetId: config.widgetId, nowAt: stamp(), verifiedAfter: verifiedStockAfter(), requireMatchingTerms: true }) : 0;
      let remaining = counts.available;
      let policyAvailable = false;
      let pilotAvailable = false;
      if (config.scalableMode === true) {
        try { assertWalletInventoryPolicy(config, { origin: requestOrigin, now: now() }); policyAvailable = true; } catch { /* unavailable metadata remains safe to render */ }
        if (scalableModeEnabled() && typeof store.readWalletInventoryStatus === "function") {
          try {
            const owner = await ownerIdentity(config.tenantId);
            const matchingOwner = owner && owner.subjectId === config.ownerSubjectId && owner.walletAddress === normalizedWallet(config.ownerWalletAddress);
            const inventory = matchingOwner ? await store.readWalletInventoryStatus({
              tenantId: config.tenantId,
              widgetId: config.widgetId,
              ownerSubjectId: owner.subjectId,
              ownerWalletAddress: owner.walletAddress,
              inventoryRevision: config.inventoryRevision,
              nowMs: now(),
            }) : { ready: false };
            pilotAvailable = matchingOwner && (existingCodesOnly() || inventory.ready === true);
          } catch { /* unknown current owner or snapshot fails closed */ }
        }
      } else {
        const admissions = config.policyVersion === 2 ? await store.countAdmissions(config.tenantId, config.widgetId) : 0;
        remaining = config.policyVersion === 2 ? Math.max(0, config.hardLimit - admissions) : counts.available;
        try { assertPassPolicy(config, { origin: requestOrigin, now: now() }); policyAvailable = true; } catch { /* metadata stays readable when this origin cannot request a pass */ }
        try { assertPassPilot(config, env, now()); pilotAvailable = true; } catch { /* no public admission without the exact pilot */ }
      }
      return {
        data: {
          widgetId: config.widgetId,
          name: config.name,
          terms: config.terms,
          state: config.state,
          available: effectiveWriteGate({ scalable: config.scalableMode === true })?.enabled === true && pilotAvailable && config.state === "open" && policyAvailable && remaining > 0 && counts.available > 0,
          availableCount: config.scalableMode === true
            ? policyAvailable && pilotAvailable ? counts.available : 0
            : config.policyVersion === 2 ? policyAvailable ? Math.min(counts.available, remaining) : 0 : counts.available,
          reservationTtlMs: LICENSE_PASS_RESERVATION_TTL_MS,
        },
      };
    },

    /**
     * One anonymous claim.
     *
     * The order of the checks is the security property: the widget is looked up
     * first (404 for both unknown and unpublished), then the token (401 for
     * every wrong token regardless of the widget's state), then the state (403),
     * then the replay (the same key returns the same pass), and only then is the
     * pool touched. A caller who cannot produce the token learns nothing about
     * the pool, and a caller who can, cannot consume more than one entry per
     * key.
     */
    async claim(body, { origin: requestOrigin, requirePolicy = false, clientKey = "anonymous", onPhase = null } = {}) {
      // The legacy HTTP route must run the complete issuance flow. Exposing a
      // reservation-only step would let browser-visible tokens consume lifetime
      // budget without attempting issuance. Only module callers retain that seam.
      if (requirePolicy) return feature.request(body, { origin: requestOrigin, clientKey });
      const widgetId = assertPattern(body?.widgetId, WIDGET_ID, "LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      const token = assertPattern(body?.token, TOKEN, "LICENSE_PASS_TOKEN_INVALID", 401);
      const requestKey = assertPattern(body?.requestKey, REQUEST_KEY, "LICENSE_PASS_REQUEST_KEY_REQUIRED", 400);
      const config = await store.readConfigByWidget(widgetId);
      if (!config || config.tokenHash === null) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      const presented = await hashLicensePassToken(token);
      if (!matchesWidgetToken(config, presented)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
      if (config.state !== "open") throw invalid("LICENSE_PASS_WIDGET_CLOSED", 403);
      const scalable = config.scalableMode === true;
      if (scalable) {
        if (!scalableModeEnabled()) throw invalid("LICENSE_PASS_SCALABLE_DISABLED", 503);
        assertWalletInventoryPolicy(config, { origin: requestOrigin, now: now() });
      } else if (config.policyVersion === 2) {
        assertPassPilot(config, env, now());
        assertPassPolicy(config, { origin: requestOrigin, now: now() });
      }
      const tenantId = config.tenantId;
      // Keep the durable digest stable across Worker versions. The unique
      // `(widget_id, claim_hash)` constraint is the atomic idempotency fence;
      // both its replay read and reservation insert are additionally scoped by
      // the trusted tenant and immutable tenant-owner wallet binding. Changing
      // this digest format without a staged key-alias migration would let an
      // old and new Worker create separate reservations for one request key.
      await ownerIdentity(tenantId);
      const claimHash = scalable
        ? await hashLicensePassClaim({ requestKey, email: normalizeLicensePassRequestEmail(body?.email), emailScoped: true })
        : await hashLicensePassToken(requestKey);
      const gate = effectiveWriteGate({ scalable });
      let replay = await store.readReservationByClaim({ tenantId, widgetId, claimHash });
      if (replay?.state === "reserved" && gate.enabled === true && typeof store.resumeReadyLeaseClaim === "function") {
        await store.resumeReadyLeaseClaim({ tenantId, widgetId, reservationId: replay.reservationId, updatedAt: stamp() });
        replay = await store.readReservationByClaim({ tenantId, widgetId, claimHash });
      }
      if (replay) {
        // A replay is not an error and does not consume anything. The gate
        // reason is reported the same way it would be on the first answer.
        return { data: reservationView(replay, { nowMs: now(), replayed: true, generation: replay.state === "assigned" ? "completed" : "queued", generationReason: gate.reason }) };
      }

      let publishedLicenseIds;
      if (scalable) {
        if (gate?.enabled !== true) throw invalid("LICENSE_PASS_GENERATION_DISABLED", 503);
        if (env.NODE_ENV === "production" && store.durable !== true) throw invalid("LICENSE_PASS_DURABLE_STORE_REQUIRED", 503);
      }
      if (scalable && !existingCodesOnly()) {
        const inventoryStarted = performance.now();
        try {
          if (typeof readPublishedInventoryGeneration === "function") {
            let generation;
            try {
              generation = await readPublishedInventoryGeneration(tenantId);
            } catch (error) {
              if (error?.code === "LICENSE_PASS_BUSY") throw error;
              throw invalid("LICENSE_PASS_BUSY", 503);
            }
            // One indexed generation read. The claim joins the published rows
            // in the same database instead of copying every unleased id back
            // through the Worker.
            if (!Number.isSafeInteger(generation) || generation < 1) throw invalid("LICENSE_PASS_BUSY", 503);
            publishedLicenseIds = true;
          } else {
            publishedLicenseIds = await publishedPassCandidates(tenantId);
          }
        } finally {
          if (typeof onPhase === "function") onPhase("inventory", inventoryStarted);
        }
      }

      const at = stamp();
      const expireStarted = performance.now();
      if (!scalable || !existingCodesOnly()) await store.expireReservations(at);
      if (typeof onPhase === "function") onPhase("expire", expireStarted);
      const reservationId = createId("lpr");
      const expiresAt = new Date(now() + LICENSE_PASS_RESERVATION_TTL_MS).toISOString();
      const reservationSeed = {
        tenantId,
        reservationId,
        widgetId,
        claimHash,
        ...(config.policyVersion === 2 ? {
          policyVersion: 2,
          configRevision: config.revision,
          tokenHash: presented,
          ...(scalable ? {
            scalableMode: true,
            ownerSubjectId: config.ownerSubjectId,
            ownerWalletAddress: normalizedWallet(config.ownerWalletAddress),
            inventoryRevision: config.inventoryRevision,
          } : { termsSnapshot: validatedPassTerms(config) }),
        } : {}),
        state: "reserved",
        leaseCode: null,
        createdAt: at,
        expiresAt,
        updatedAt: at,
      };
      const jobSeed = {
        tenantId,
        jobId: createId("lpj"),
        reservationId,
        kind: LICENSE_PASS_JOB_KIND_PROVIDER_GENERATION,
        status: "queued",
        reason: null,
        createdAt: at,
        updatedAt: at,
      };
      if (scalable && typeof store.claimReadyLease === "function") {
        let ready;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          ready = await store.claimReadyLease({ reservation: reservationSeed, job: jobSeed, verifiedAfter: verifiedStockAfter(), requireMatchingTerms: existingCodesOnly() });
          if (!ready?.contended) break;
        }
        if (ready?.existing) return { data: reservationView(ready.existing, { nowMs: now(), replayed: true, generation: ready.existing.state === "assigned" ? "completed" : "queued", generationReason: gate.reason }) };
        if (ready?.assigned && ready.entry) {
          const term = describeLeaseTermStart({ startAt: ready.leaseStartAt, endAt: ready.leaseEndAt, claimedAt: at });
          console.log(JSON.stringify({ event: "license_pass_ready_claim", deferredStart: term.deferredStart, termMs: term.termMs, lostMs: term.lostMs, lostFraction: term.lostFraction === null ? null : Number(term.lostFraction.toFixed(6)) }));
          record({ eventType: "license_pass_claimed", accountId: tenantId, metadata: { state: "assigned" } });
          return { data: reservationView({ ...reservationSeed, entryId: ready.entry.entryId, licenseId: ready.entry.licenseId, state: "assigned" }, { nowMs: now(), replayed: false, generation: "completed", generationReason: "READBACK_CONFIRMED" }) };
        }
      }
      if (scalable && existingCodesOnly()) throw invalid("LICENSE_PASS_POOL_EMPTY", 409);
      const reserveStarted = performance.now();
      let claimed;
      try {
        claimed = await store.claimReservation({
          reservation: reservationSeed,
          job: jobSeed,
          ...(publishedLicenseIds === true || Array.isArray(publishedLicenseIds) ? { publishedLicenseIds } : {}),
        });
      } finally {
        if (typeof onPhase === "function") onPhase("reserve", reserveStarted);
      }
      if (!claimed.reserved || !claimed.entry) {
        if (claimed.existing) return { data: reservationView(claimed.existing, { nowMs: now(), replayed: true, generation: claimed.existing.state === "assigned" ? "completed" : "queued", generationReason: gate.reason }) };
        if (!scalable && config.policyVersion === 2 && await store.countAdmissions(tenantId, widgetId) >= config.hardLimit) throw invalid("LICENSE_PASS_LIMIT_REACHED", 409);
        throw invalid("LICENSE_PASS_POOL_EMPTY", 409);
      }
      const reservation = {
        ...reservationSeed,
        entryId: claimed.entry.entryId,
        licenseId: claimed.entry.licenseId,
        alias: claimed.entry.alias,
      };
      record({ eventType: "license_pass_claimed", accountId: tenantId, metadata: { state: "reserved" } });
      return { data: reservationView(reservation, { nowMs: now(), replayed: false, generation: "queued", generationReason: gate.reason }) };
    },

    /**
     * The public one-request dispenser flow. The caller supplies only the
     * published widget credential and an opaque idempotency key; the server
     * reserves a pool row, revalidates it with the provider, issues exactly one
     * lease code, and returns the code plus safe lease terms.
     */
    async recoverAssignedRequest(body, { origin: requestOrigin } = {}) {
      let config = null;
      try {
        if (typeof body?.widgetId === "string" && WIDGET_ID.test(body.widgetId)) config = await store.readConfigByWidget(body.widgetId);
        else if (typeof body?.token === "string" && TOKEN.test(body.token) && typeof store.readConfigByTokenHash === "function") {
          config = await store.readConfigByTokenHash(await hashLicensePassToken(body.token));
        }
      } catch { config = null; }
      if (config?.scalableMode === true) {
        if (env.NODE_ENV === "production" && store.durable !== true) throw invalid("LICENSE_PASS_DURABLE_STORE_REQUIRED", 503);
        try { assertWalletInventoryPolicy(config, { origin: requestOrigin, now: now() }); } catch { return null; }
        const tokenHash = await hashLicensePassToken(body.token);
        if (!matchesWidgetToken(config, tokenHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
        const key = assertPattern(body?.requestKey, REQUEST_KEY, "LICENSE_PASS_REQUEST_KEY_REQUIRED", 400);
        await ownerIdentity(config.tenantId);
        const claimHash = body?.email !== undefined && body?.email !== null
          ? await hashLicensePassClaim({ requestKey: key, email: body.email, emailScoped: true })
          : await hashLicensePassToken(key);
        const reservation = await store.readReservationByClaim({ tenantId: config.tenantId, widgetId: config.widgetId, claimHash });
        if (!reservation) return null;
        if (reservation.tenantId !== config.tenantId || reservation.widgetId !== config.widgetId
          || reservation.scalableMode !== true || reservation.ownerSubjectId !== config.ownerSubjectId
          || normalizedWallet(reservation.ownerWalletAddress) !== normalizedWallet(config.ownerWalletAddress)) {
          throw invalid("LICENSE_PASS_SESSION_INVALID", 401);
        }
        const allocation = await readAllocation(config.tenantId, reservation.reservationId);
        if (reservation.state !== "assigned") {
          if (allocation?.state === "ambiguous") throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
          return null;
        }
        if (allocation?.state !== "issued" || allocation.tenantId !== reservation.tenantId || allocation.reservationId !== reservation.reservationId
          || typeof reservation.leaseCode !== "string" || !reservation.leaseCode) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
        return { data: { leaseCode: reservation.leaseCode, issuedAt: allocation.updatedAt ?? reservation.updatedAt, leaseEndsAt: allocation.leaseEndAt ?? null, ...shareView(allocation.sharePercentage), minimumUptimePercentage: allocation.minUptimePercentage ?? null } };
      }
      if (env.NODEHUB_LICENSE_PASS_CAP1_PILOT !== "1") return null;
      const pilot = cap1PilotProfile(env, now(), { allowExpired: true });
      if (!pilot?.widgetId) return null;
      if (env.NODE_ENV === "production" && store.durable !== true) throw invalid("LICENSE_PASS_DURABLE_STORE_REQUIRED", 503);
      const widgetId = config?.widgetId ?? await resolveRequestWidgetId(body);
      const capConfig = config ?? await store.readConfigByWidget(widgetId);
      if (capConfig?.scalableMode === true) return null;
      assertCap1PilotPolicy(env, capConfig, { issuing: false, now: now(), allowExpired: true });
      if (requestOrigin !== CAP1_PILOT_ORIGIN) throw invalid("LICENSE_PASS_DOMAIN_NOT_ALLOWED", 403);
      const tokenHash = await hashLicensePassToken(body.token);
      if (!matchesWidgetToken(capConfig, tokenHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
      const key = assertPattern(body?.requestKey, REQUEST_KEY, "LICENSE_PASS_REQUEST_KEY_REQUIRED", 400);
      await ownerIdentity(capConfig.tenantId);
      const claimHash = await hashLicensePassToken(key);
      const reservation = await store.readReservationByClaim({ tenantId: capConfig.tenantId, widgetId, claimHash });
      if (!reservation) return null;
      if (reservation.tenantId !== capConfig.tenantId || reservation.widgetId !== capConfig.widgetId) throw invalid("LICENSE_PASS_SESSION_INVALID", 401);
      assertCap1PilotLicense(env, [reservation.licenseId], now(), { allowExpired: true });
      const allocation = await readAllocation(capConfig.tenantId, reservation.reservationId);
      if (reservation.state !== "assigned") {
        if (allocation?.state === "ambiguous") throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
        return null;
      }
      if (allocation?.state !== "issued" || allocation.tenantId !== reservation.tenantId || allocation.reservationId !== reservation.reservationId
        || typeof reservation.leaseCode !== "string" || !reservation.leaseCode) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      const terms = reservation.termsSnapshot;
      if (terms?.sharePercentage !== 45 || terms.durationMonths !== 12
        || terms.minUptimePercentage !== 50 || terms.marketplaceOn !== false
        || allocation.sharePercentage !== 45 || allocation.minUptimePercentage !== 50) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      return { data: { leaseCode: reservation.leaseCode, issuedAt: allocation.updatedAt ?? reservation.updatedAt, leaseEndsAt: allocation.leaseEndAt ?? null, ...shareView(allocation.sharePercentage), minimumUptimePercentage: allocation.minUptimePercentage ?? null } };
    },

    /**
     * A replay-only public validation operation. Unlike `request()`, this
     * endpoint never falls back to admission or activation: it returns only the
     * original settlement timestamp for the exact already-issued request key,
     * and refuses every missing, unsettled, or mismatched record.
     */
    async replayAssignedRequest(body, { origin: requestOrigin } = {}) {
      const recovered = await feature.recoverAssignedRequest(body, { origin: requestOrigin });
      if (!recovered) throw invalid("LICENSE_PASS_REPLAY_NOT_CONFIRMED", 409);
      const issuedAt = recovered.data?.issuedAt;
      if (typeof issuedAt !== "string" || issuedAt.length === 0) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      return { data: { issuedAt } };
    },

    async request(body, { clientKey = "anonymous", origin: requestOrigin, schedule = null } = {}) {
      const refillReadyPool = async () => {
        if (!readyPoolEnabled()) return;
        if (typeof sendReadyQueue === 'function') {
          try {
            const widgetId = await resolveRequestWidgetId(body);
            const config = await store.readConfigByWidget(widgetId);
            if (config) await signalReadyRefill(config.tenantId, widgetId);
          } catch { console.error(JSON.stringify({ event: 'license_pass_refill_signal_failed' })); }
          return;
        }
        if (typeof schedule !== 'function') return;
        const work = fillReadyLeasePool({ maxCreates: 1 }).catch(() => {});
        try { schedule(work); } catch { /* Node/test fallback has no durable queue binding */ }
      };
      const bindAttestedLead = async (config, reservationId) => {
        if (env.NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED !== "1" || !requiresCCVAdmission(config) || typeof store.bindOperatorLead !== "function") return;
        try {
          const proof = await verifyReadyAdmission?.({ tenantId: config.tenantId, widgetId: config.widgetId, requestKey: body.requestKey,
            email: normalizeLicensePassRequestEmail(body.email), ...widgetProofCredentials(config) });
          if (proof?.admitted === true && proof.leadId) await store.bindOperatorLead({ leadId: proof.leadId, tenantId: config.tenantId, reservationId, createdAt: stamp() });
        } catch { /* Missing CCV evidence leaves the lead unresolvable. */ }
      };
      const preparedStockRequest = async allowEmpty => {
        try { return await requestExistingStock(body, { origin: requestOrigin, clientKey, allowEmpty }); }
        catch (error) {
          if (['LICENSE_PASS_POOL_EMPTY', 'LICENSE_PASS_BUSY'].includes(error?.code)) await refillReadyPool();
          throw error;
        }
      };
      if (existingCodesOnly()) {
        const stocked = await preparedStockRequest(false);
        if (stocked) { await refillReadyPool(); return stocked; }
      }
      const priorPhases = [];
      const mark = (phase, startedAt) => {
        const ms = Math.round(performance.now() - startedAt);
        if (typeof phase !== "string" || !/^[a-z]{3,16}$/.test(phase)) return;
        if (!Number.isFinite(ms) || ms < 0 || ms > 120_000) return;
        priorPhases.push({ phase, ms: Math.round(ms) });
      };
      let started = performance.now();
      const recovered = await feature.recoverAssignedRequest(body, { origin: requestOrigin });
      mark("recover", started);
      if (recovered) return recovered;
      // Ready stock does not need a provider session or the published provider
      // inventory. Keep those reads off the visitor path, including live mode.
      const stocked = await preparedStockRequest(true);
      if (stocked?.data) { await refillReadyPool(); return stocked; }
      if (stocked?.stockMiss) {
        await refillReadyPool();
        // A ready row that needs verification is not empty inventory and must
        // not cause a competing provider create for another license.
        throw invalid('LICENSE_PASS_BUSY', 503);
      }
      if (env.NODE_ENV === "production" && store.durable !== true) throw invalid("LICENSE_PASS_DURABLE_STORE_REQUIRED", 503);
      started = performance.now();
      const widgetId = await resolveRequestWidgetId(body);
      const policy = await store.readConfigByWidget(widgetId);
      if (!policy) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      const scalable = policy.scalableMode === true;
      const gate = effectiveWriteGate({ scalable });
      if (gate?.enabled !== true) throw invalid("LICENSE_PASS_GENERATION_DISABLED", 503);
      if (scalable) {
        if (!scalableModeEnabled()) throw invalid("LICENSE_PASS_SCALABLE_DISABLED", 503);
        normalizeLicensePassRequestEmail(body?.email);
        assertWalletInventoryPolicy(policy, { origin: requestOrigin, now: now() });
      } else {
        assertPassPilot(policy, env, now());
        assertPassPolicy(policy, { origin: requestOrigin, now: now() });
      }
      const owner = await ownerIdentity(policy.tenantId);
      await checkRequestRate({ tenantId: policy.tenantId, widgetId, walletAddress: owner?.walletAddress ?? "nonproduction-unbound-owner", clientKey });
      mark("admit", started);
      const attempts = scalable ? 5 : 1;
      let lastError;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        // The provider session does not depend on which license the claim
        // selects. Start it during inventory, expiry, and reserve so that
        // round trip is off the critical path. The eligibility read still
        // waits for the claimed license id.
        const sessionStarted = performance.now();
        const sessionSettled = scalable
          ? getProviderSession(policy.tenantId).then(
            (providerSession) => { mark("session", sessionStarted); return { ok: true, session: providerSession }; },
            (error) => ({ ok: false, error }),
          )
          : null;
        const claim = await feature.claim({ ...body, widgetId }, { origin: requestOrigin, onPhase: mark });
        const passId = claim?.data?.passId;
        if (typeof passId !== "string" || !passId) throw invalid("LICENSE_PASS_REQUEST_FAILED", 502);
        const [reservation, config, currentHash] = await Promise.all([
          readReservation(policy.tenantId, passId),
          store.readConfigByWidget(widgetId),
          hashLicensePassToken(body.token),
        ]);
        if (!reservation) throw invalid("LICENSE_PASS_REQUEST_FAILED", 502);
        if (!config || config.state !== "open") throw invalid("LICENSE_PASS_WIDGET_CLOSED", 403);
        if (!matchesWidgetToken(config, currentHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
        if (reservation.widgetId !== config.widgetId || reservation.tenantId !== config.tenantId) throw invalid("LICENSE_PASS_SESSION_INVALID", 401);
        if (reservation.state === "assigned") {
          const issued = await activateReservation({ session: null, tenantId: config.tenantId, reservationId: passId, publicResponse: true, requestOrigin, presentedTokenHash: currentHash, priorPhases });
          await bindAttestedLead(config, passId);
          await refillReadyPool();
          return issued;
        }
        if (reservation.state !== "reserved") {
          const allocation = await readAllocation(config.tenantId, passId);
          // A terminal/released reservation is an idempotent record of an earlier
          // outcome. Never turn a replay into another provider-session lookup or
          // a second issuance attempt; ambiguous rows remain quarantined for the
          // owner-only reconciliation flow.
          if (allocation?.state === "ambiguous") throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
          throw invalid("LICENSE_PASS_PASS_NOT_ACTIVE", 409);
        }
        let providerSession;
        let sessionError = null;
        if (sessionSettled) {
          const settled = await sessionSettled;
          if (settled.ok) providerSession = settled.session;
          else sessionError = settled.error;
        } else {
          const sequentialSessionStarted = performance.now();
          try { providerSession = await getProviderSession(config.tenantId); }
          catch (error) { sessionError = error; }
          if (!sessionError) mark("session", sequentialSessionStarted);
        }
        if (sessionError) {
          const at = stamp();
          let released = false;
          try {
            released = await store.releaseUnstartedReservation({ tenantId: config.tenantId, entryId: reservation.entryId, reservationId: passId, reason: "PROVIDER_SESSION_UNAVAILABLE", updatedAt: at });
          } catch { /* inspect the durable reservation before choosing a retry key */ }
          if (released) {
            if (sessionError?.code === "LICENSE_PASS_SESSION_INVALID") throw sessionError;
            throw invalid("PROVIDER_SESSION_UNAVAILABLE", 503);
          }

          // A duplicate may lose the cleanup CAS because another same-key
          // request already started activation or settled the lease. Only tell
          // the visitor to use a fresh key when storage confirms the old
          // reservation was safely released before any provider write.
          let current = null;
          let allocation = null;
          try {
            current = await readReservation(config.tenantId, passId);
            allocation = await readAllocation(config.tenantId, passId);
          } catch { /* an unreadable outcome must preserve the original key */ }
          if (current?.state === "assigned") {
            const issued = await activateReservation({ session: null, tenantId: config.tenantId, reservationId: passId, publicResponse: true, requestOrigin, presentedTokenHash: currentHash, priorPhases });
            await bindAttestedLead(config, passId);
            await refillReadyPool();
            return issued;
          }
          if (current?.state === "released" && allocation?.state === "failed_safe") throw invalid("PROVIDER_SESSION_UNAVAILABLE", 503);
          throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
        }
        try {
          const issued = await activateReservation({ session: providerSession, tenantId: config.tenantId, reservationId: passId, publicResponse: true, requestOrigin, presentedTokenHash: currentHash, priorPhases });
          await bindAttestedLead(config, passId);
          await refillReadyPool();
          return issued;
        } catch (error) {
          lastError = error;
          if (error?.code === "LICENSE_PASS_ALREADY_LEASED" && attempt + 1 < attempts) continue;
          if (error?.code === "LICENSE_PASS_GENERATION_DISABLED" || error?.code === "PROVIDER_SESSION_UNAVAILABLE") throw error;
          throw error;
        }
      }
      throw lastError ?? invalid("LICENSE_PASS_REQUEST_FAILED", 502);
    },

    /**
     * Admin-confirmed revoke of one issued scalable pass.
     *
     * Order matters and every refusal before the provider call is free of side
     * effects: flag, body shape, token, CCV-scoped scalable pass, wallet policy
     * and Origin, owner binding, rate limits, the (requestKey, email) claim,
     * then the site's revocation attestation. Only then does NodeHub take the
     * durable revoke lock, end the provider lease once, and require a fresh
     * owned readback showing the lease gone before one D1 batch releases the
     * reservation, allocation, ready lease and pool row. An unconfirmed
     * provider result leaves every local row as it was, so a retry is safe:
     * it reads first and skips the end call when the lease is already gone.
     *
     * Nothing here logs or returns the token, the email, the request key, the
     * lease code or the license id.
     */
    async operatorRevoke(body, { refusalReason = null, ownerTerms = null, bulkExecution = null } = {}) {
      const ownerTermsRequest = ownerTerms?.capability === ownerTermsCapability;
      if (ownerTermsRequest && env.NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED !== "1") return { status: "refused", reasonCode: "ADMIN_TOOLS_DISABLED" };
      const startedAt = stamp();
      const auditId = createId("lpa");
      const isObject = body && typeof body === "object" && !Array.isArray(body);
      const targetType = isObject && Object.hasOwn(body, "licenseId") && !Object.hasOwn(body, "leadId") ? "license"
        : isObject && Object.hasOwn(body, "leadId") && !Object.hasOwn(body, "licenseId") ? "lead" : "unknown";
      const value = targetType === "license" ? body.licenseId : targetType === "lead" ? body.leadId : null;
      const validTarget = typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
      const validReason = isObject && LICENSE_PASS_REVOKE_REASONS.includes(body.reason);
      const validKey = isObject && (body.idempotencyKey === undefined || (typeof body.idempotencyKey === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(body.idempotencyKey)));
      const validMode = isObject && (body.dryRun === undefined || typeof body.dryRun === "boolean") && (body.execute === undefined || typeof body.execute === "boolean");
      const validAllocation = isObject && (body.allocationId === undefined || (typeof body.allocationId === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(body.allocationId)));
      const reissue = isObject && body.action === "reissue";
      const validAction = isObject && (body.action === undefined || reissue);
      const fields = new Set(["licenseId", "leadId", "allocationId", "reason", "dryRun", "execute", "idempotencyKey", "action"]);
      let validRequest = validTarget && targetType !== "unknown" && validReason && validKey && validMode && validAllocation && validAction && Object.keys(body).every(key => fields.has(key));
      let keyHash = validRequest ? await hashLicensePassToken(body.idempotencyKey ?? `${targetType}:${value}:${body.reason}:${startedAt.slice(0, 10)}${reissue ? ":reissue" : ""}`) : null;
      let targetHash = validRequest ? await hashLicensePassToken(JSON.stringify(reissue ? [targetType, value, body.reason, body.allocationId ?? null, "reissue"] : [targetType, value, body.reason, body.allocationId ?? null])) : null;
      if (validRequest && ownerTermsRequest) targetHash = await hashLicensePassToken(JSON.stringify(["owner-terms", targetType, value, ownerTerms.tenantId, ownerTerms.reservationId, ownerTerms.terms]));
      let auditKeyHash = isObject && typeof body.idempotencyKey === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(body.idempotencyKey)
        ? await hashLicensePassToken(body.idempotencyKey) : keyHash;
      const operatorHash = typeof env.NODEHUB_OPERATOR_REVOKE_TOKEN_SHA256 === "string" ? env.NODEHUB_OPERATOR_REVOKE_TOKEN_SHA256.toLowerCase() : null;
      if (keyHash && timingSafeHexEqual(keyHash, operatorHash)) { validRequest = false; keyHash = null; targetHash = null; }
      if (auditKeyHash && timingSafeHexEqual(auditKeyHash, operatorHash)) auditKeyHash = null;
      let auditTarget = targetType === "license" && validTarget ? await hashLicensePassToken(value)
        : targetType === "lead" && typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;
      if (auditTarget && operatorHash && timingSafeHexEqual(targetType === "license" ? auditTarget : await hashLicensePassToken(value), operatorHash)) auditTarget = null;
      try {
        if (typeof store.beginOperatorRevokeAudit !== "function" || await store.beginOperatorRevokeAudit({ auditId, targetType, target: auditTarget, reason: validReason ? body.reason : null,
          dryRun: !isObject || body.dryRun !== false, keyHash: auditKeyHash, startedAt }) !== true) return { status: "unknown_retry", old_code_rejection: "unverified" };
      } catch { return { status: "unknown_retry", old_code_rejection: "unverified" }; }
      const common = { old_code_rejection: "unverified" };
      const refused = reasonCode => ({ ...common, status: "refused", reasonCode });
      let locked = false, prior = null;
      const lockOwner = createRevokeLockOwner();
      let result;
      try {
        if (refusalReason) result = refused(refusalReason);
        else if (validRequest) {
          prior = await store.reserveOperatorRevokeKey({ keyHash, targetHash, createdAt: startedAt, lockOwner, lockUntil: new Date(now() + LICENSE_PASS_REVOKE_LOCK_MS).toISOString() });
          if (!prior || !timingSafeHexEqual(prior.targetHash, targetHash)) result = refused("IDEMPOTENCY_KEY_CONFLICT");
          else if (prior.resultJson) {
            result = JSON.parse(prior.resultJson);
            if (result.status === "revoked") result.alreadyRevoked = true;
          } else if (!prior.acquired) result = { ...common, status: "unknown_retry" };
          else locked = true;
        }
      } catch { result = { ...common, status: "unknown_retry" }; }
      const run = async () => {
        if (!validRequest) return refused("INVALID_REQUEST");
        if (!body || typeof body !== "object" || Array.isArray(body)) return refused("INVALID_REQUEST");
        const allowed = new Set(["licenseId", "leadId", "allocationId", "reason", "dryRun", "execute", "idempotencyKey", "action"]);
        if (Object.keys(body).some(key => !allowed.has(key)) || Object.hasOwn(body, "licenseId") === Object.hasOwn(body, "leadId")
          || !LICENSE_PASS_REVOKE_REASONS.includes(body.reason) || (body.dryRun !== undefined && typeof body.dryRun !== "boolean")
          || (body.execute !== undefined && typeof body.execute !== "boolean")
          || (body.idempotencyKey !== undefined && (typeof body.idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(body.idempotencyKey)))) return refused("INVALID_REQUEST");
        const target = body.licenseId ?? body.leadId;
        if (typeof target !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(target)
          || (body.allocationId !== undefined && (typeof body.allocationId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(body.allocationId)))) return refused("INVALID_REQUEST");
        const execute = body.dryRun === false;
        if (bulkExecution && (env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== "1" || reissue
          || typeof bulkExecution.pacedWrite !== "function" || typeof bulkExecution.readPoint !== "function")) return refused("BULK_DISABLED");
        if (execute && reissue && !licensePassReissueEnabledFromEnv(env)) return refused("REISSUE_DISABLED");
        if (execute && env.NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED !== "1") return refused("OPERATOR_REVOKE_EXECUTE_DISABLED");
        if (execute && !licensePassRevokeEnabledFromEnv(env)) return refused("LICENSE_PASS_REVOKE_DISABLED");
        if (execute && env.UNETWORK_LIVE_MUTATIONS !== "1") return refused("LIVE_MUTATIONS_DISABLED");
        if (env.NODE_ENV === "production" && store.durable !== true) return refused("DURABLE_STORE_REQUIRED");
        if (typeof store.resolveOperatorRevoke !== "function") return refused("OPERATOR_STORAGE_UNAVAILABLE");
        let resolved;
        try {
          if (prior?.tenantId) {
            resolved = await store.operatorReservation(prior);
            if (!resolved) return { ...common, status: "unknown_retry" };
          } else {
            resolved = await store.resolveOperatorRevoke({ licenseId: body.licenseId ?? null, leadId: body.leadId ?? null, allocationId: body.allocationId ?? null });
          }
        } catch { return { ...common, status: "unknown_retry" }; }
        if (!resolved) return refused(body.leadId ? "LEAD_NOT_RESOLVABLE" : "LICENSE_PASS_NOT_FOUND");
        if (ownerTermsRequest && (resolved.tenantId !== ownerTerms.tenantId || resolved.reservationId !== ownerTerms.reservationId)) return refused("TERMS_TARGET_UNAVAILABLE");
        const readState = async () => {
          const reservation = await readReservation(resolved.tenantId, resolved.reservationId);
          const allocation = await readAllocation(resolved.tenantId, resolved.reservationId);
          if (!reservation || !allocation) throw invalid("LICENSE_PASS_PASS_NOT_FOUND", 404);
          return { reservation, allocation };
        };
        try {
          const current = await readState();
          const config = await store.readConfigByWidget(current.reservation.widgetId);
          const owner = await ownerIdentity(resolved.tenantId);
          if (!config || config.tenantId !== resolved.tenantId || current.reservation.scalableMode !== true
            || owner?.subjectId !== config.ownerSubjectId || normalizedWallet(owner?.walletAddress) !== normalizedWallet(config.ownerWalletAddress)
            || current.reservation.ownerSubjectId !== owner.subjectId || normalizedWallet(current.reservation.ownerWalletAddress) !== owner.walletAddress) return refused("NOT_LICENSE_PASS_LICENSE");
          const alreadyRevoked = current.reservation.state === "released" && current.allocation.state === "released" && isRevokedAllocationReason(current.allocation.reason);
          const reissueHold = reissue && typeof store.readReissueHold === "function" ? await store.readReissueHold({ tenantId: resolved.tenantId, entryId: current.reservation.entryId, reissueId: keyHash }) : null;
          const resumingReissue = reissue && reissueHold?.oldAllocationId === resolved.reservationId && current.reservation.state === "released" && current.allocation.state === "released" && current.allocation.reason === "REVOKED_REISSUE";
          if (!alreadyRevoked && !resumingReissue && (current.reservation.state !== "assigned" || current.allocation.state !== "issued" || !current.reservation.leaseCode)) return refused("NOT_LICENSE_PASS_LICENSE");
          if (reissue && alreadyRevoked) return refused("NOT_LICENSE_PASS_LICENSE");
          if (await store.bindOperatorRevokeKey({ keyHash, targetHash, lockOwner, tenantId: resolved.tenantId, reservationId: resolved.reservationId }) !== true) return { ...common, status: "unknown_retry" };
          if (alreadyRevoked && execute) return { ...common, status: "revoked", alreadyRevoked: true };
          if (!execute) {
            const session = await getProviderSession(resolved.tenantId);
            const lease = await readLeaseCode(session, current.reservation.licenseId, { timeoutMs: 2500, requireJsonBody: true, requireLiteralNull: true });
            const id = current.reservation.licenseId;
            const masked = id.length > 8 ? `${id.slice(0, 4)}…${id.slice(-4)}` : "***";
            const ledger = typeof store.readSafeRevocation === "function" ? await store.readSafeRevocation({ tenantId: resolved.tenantId, reservationId: resolved.reservationId }) : null;
            const attributable = !alreadyRevoked && !ledger?.provider_attempted_at && lease && await strictRevokeAttribution(lease, current.reservation, current.allocation);
            if (reissue) {
              const terms = validatedPassTerms(current.reservation.termsSnapshot ?? config);
              return { ...common, status: "dry_run", wouldReissue: Boolean(attributable), deviceMustReclaim: true,
                newTerm: { durationMonths: terms.durationMonths, startsOnCreate: true }, preview: { licenseId: masked, poolState: resolved.poolState,
                  allocationState: current.allocation.state, liveLease: lease !== null } };
            }
            return { ...common, status: "dry_run", wouldRevoke: Boolean(attributable), preview: { licenseId: masked, poolState: resolved.poolState, allocationState: current.allocation.state,
              liveLease: lease === null ? false : true, startAt: lease?.startAt ?? null, endAt: lease?.endAt ?? null } };
          }
          if (reissue) {
            if (typeof store.acquireReissueHold !== "function" || typeof store.ownsReissueMutationLock !== "function") return refused("OPERATOR_STORAGE_UNAVAILABLE");
            const terms = ownerTermsRequest ? ownerTerms.terms : validatedPassTerms(current.reservation.termsSnapshot ?? config);
            const result = await runBoundReissue({ store, env, tenantId: resolved.tenantId, entryId: current.reservation.entryId,
              reservationId: resolved.reservationId, reissueId: keyHash, lockOwner, licenseId: current.reservation.licenseId,
              ownerSubjectId: owner.subjectId, ownerWalletAddress: owner.walletAddress, reservation: current.reservation, allocation: current.allocation,
              terms, adminTermsChange: ownerTermsRequest, getSession: () => getProviderSession(resolved.tenantId), readLeaseCode, readOwnedLicenses, request, now, sleep,
              newReservationId: () => createId("lpr"), beforeEnd: async () => {
                if (ownerTermsRequest) {
                  const currentOwner = await requireSession(ownerTerms.context);
                  if (currentOwner.tenantId !== ownerTerms.tenantId) return false;
                }
                return store.markOperatorRevokeEnd({ auditId });
              },
              validateTarget: async session => {
                if (ownerTermsRequest) {
                  if (env.NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED !== "1") return false;
                  const currentOwner = await requireSession(ownerTerms.context);
                  if (currentOwner.tenantId !== ownerTerms.tenantId) return false;
                }
                const latest = await currentConfig(resolved.tenantId, current.reservation.widgetId);
                assertScalableConfig(latest, current.reservation);
                await validateWalletTarget(session, resolved.tenantId, current.reservation, latest);
                return true;
              } });
            return { ...common, ...result };
          }
          const result = await feature.revoke({ reason: body.reason }, { operator: { capability: operatorCapability, config, owner, readState, onProviderEnd: () => store.markOperatorRevokeEnd({ auditId }), ...(bulkExecution ? { bulkExecution } : {}) } });
          if (result.status === "already_revoked") { result.status = "revoked"; result.alreadyRevoked = true; }
          return { ...common, ...result };
        } catch { return { ...common, status: "unknown_retry" }; }
      };
      if (!result) {
        try { result = await run(); } catch { result = { ...common, status: "unknown_retry" }; }
      }
      if (locked) {
        try {
          if (await store.finishOperatorRevokeKey({ keyHash, targetHash, lockOwner, result }) !== true) result = { ...common, status: "unknown_retry" };
        } catch { result = { ...common, status: "unknown_retry" }; }
      }
      if (result.status === "unknown_retry" && !result.reasonCode) {
        result = { ...result, reasonCode: "REVOKE_CHECK_FAILED" };
        console.warn(JSON.stringify({ event: "license_pass_revoke_unknown_retry", reasonCode: result.reasonCode }));
      }
      try {
        if (await store.finishOperatorRevokeAudit({ auditId, status: result.status, reasonCode: result.reasonCode ?? null, finishedAt: stamp() }) !== true) return { ...common, status: "unknown_retry" };
      } catch { return { ...common, status: "unknown_retry" }; }
      return result;
    },

    async revoke(body, { origin: requestOrigin, clientKey = "anonymous", operator = null } = {}) {
      const operatorRequest = operator?.capability === operatorCapability;
      const safeReadback = operatorRequest || env.NODEHUB_LICENSE_PASS_REVOKE_SAFE_READBACK === "1";
      const deadline = performance.now() + 44000;
      const boundedRead = async work => {
        let timer;
        try { return await Promise.race([work(), new Promise((_, reject) => { timer = setTimeout(() => reject(invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503)), 2500); })]); }
        finally { clearTimeout(timer); }
      };
      if (!licensePassRevokeEnabledFromEnv(env)) throw invalid("LICENSE_PASS_REVOKE_DISABLED", 503);
      if (env.NODE_ENV === "production" && store.durable !== true) throw invalid("LICENSE_PASS_DURABLE_STORE_REQUIRED", 503);
      let config, owner, readState, requestKey, email;
      if (operatorRequest) {
        ({ config, owner, readState } = operator);
      } else {
        if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid("LICENSE_PASS_REQUEST_INVALID", 400);
        const keys = Object.keys(body);
        if (keys.length !== 4 || !["token", "requestKey", "email", "reason"].every(key => Object.hasOwn(body, key))) throw invalid("LICENSE_PASS_REQUEST_INVALID", 400);
        if (!LICENSE_PASS_REVOKE_REASONS.includes(body.reason)) throw invalid("LICENSE_PASS_REVOKE_REASON_INVALID", 400);
        requestKey = assertPattern(body.requestKey, REQUEST_KEY, "LICENSE_PASS_REQUEST_KEY_REQUIRED", 400);
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestKey)) throw invalid("LICENSE_PASS_REQUEST_KEY_REQUIRED", 400);
        email = normalizeLicensePassRequestEmail(body.email);
        const tokenHash = await hashLicensePassToken(assertPattern(body.token, TOKEN, "LICENSE_PASS_TOKEN_INVALID", 401));
        config = typeof store.readConfigByTokenHash === "function" ? await store.readConfigByTokenHash(tokenHash) : null;
        if (!config || config.tokenHash === null || !matchesWidgetToken(config, tokenHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
        const emptyOrigins = Array.isArray(config.allowedOrigins) && config.allowedOrigins.length === 0;
        if (config.scalableMode !== true || (!emptyOrigins && !requiresCCVAdmission(config))) throw invalid("LICENSE_PASS_REVOKE_NOT_AUTHORIZED", 403);
        if (emptyOrigins && requestOrigin !== CCV_ADMISSION_ORIGIN) throw invalid("LICENSE_PASS_DOMAIN_NOT_ALLOWED", 403);
        assertWalletInventoryPolicy(config, { origin: requestOrigin, now: now() });
        owner = await ownerIdentity(config.tenantId);
        if (owner?.subjectId !== config.ownerSubjectId || normalizedWallet(owner?.walletAddress) !== normalizedWallet(config.ownerWalletAddress)) throw invalid("LICENSE_PASS_OWNER_REQUIRED", 403);
        await checkRequestRate({ tenantId: config.tenantId, widgetId: config.widgetId, walletAddress: owner.walletAddress, clientKey });
        if (store.durable === true) {
          let budget;
          try { budget = await store.consumeReadyProofBudget?.({ tenantId: config.tenantId, widgetId: config.widgetId, clientKey: safeClientKey(clientKey), nowAt: now() }); } catch { budget = false; }
          if (budget !== true) throw invalid("LICENSE_PASS_RATE_LIMITED", 429);
        }

        const claimHash = await hashLicensePassClaim({ requestKey, email, emailScoped: true });
        readState = async () => {
          let reservation = await store.readReservationByClaim({ tenantId: config.tenantId, widgetId: config.widgetId, claimHash });
          // A wrong key and a wrong email are the same answer: no pass.
          if (!reservation) throw invalid("LICENSE_PASS_PASS_NOT_FOUND", 404);
          if (reservation.tenantId !== config.tenantId || reservation.widgetId !== config.widgetId || reservation.scalableMode !== true
            || reservation.ownerSubjectId !== owner.subjectId || normalizedWallet(reservation.ownerWalletAddress) !== normalizedWallet(owner.walletAddress)) {
            throw invalid("LICENSE_PASS_OWNER_REQUIRED", 403);
          }
          const allocation = await readAllocation(config.tenantId, reservation.reservationId);
          // A concurrent revoke can commit between these two reads.
          if (reservation.state === "assigned" && allocation?.state === "released" && isRevokedAllocationReason(allocation.reason)) {
            const refreshed = await store.readReservationByClaim({ tenantId: config.tenantId, widgetId: config.widgetId, claimHash });
            if (!refreshed || refreshed.reservationId !== reservation.reservationId) throw invalid("LICENSE_PASS_PASS_NOT_FOUND", 404);
            reservation = refreshed;
          }
          return { reservation, allocation };
        };
      }
      const revokedResult = allocation => ({ status: "already_revoked", revokedAt: allocation.reconciledAt ?? allocation.updatedAt });
      const classify = ({ reservation, allocation }) => {
        if (reservation.state === "released" && allocation?.state === "released" && isRevokedAllocationReason(allocation.reason)) return "revoked";
        if (reservation.state === "assigned" && allocation?.state === "issued" && typeof reservation.leaseCode === "string" && reservation.leaseCode.length > 0) return "issued";
        // In-flight issuance and unconfirmed provider outcomes belong to the
        // issuing path and the owner reconcile flow, not to revoke.
        if (reservation.state === "reserved" || allocation?.state === "ambiguous" || allocation?.state === "reserved") return "ambiguous";
        return "inactive";
      };
      let current = await readState();
      let kind = classify(current);
      if (kind === "revoked") return revokedResult(current.allocation);
      if (kind === "ambiguous") throw invalid("LICENSE_PASS_REVOKE_AMBIGUOUS", 409);
      if (kind !== "issued") throw invalid("LICENSE_PASS_PASS_NOT_FOUND", 404);

      // The site's attestation is the authorization. A browser-visible token,
      // a known key and email, and an Origin header are not.
      if (!operatorRequest) {
        let attested;
        try {
          attested = typeof verifyRevocation === "function"
            && await verifyRevocation({ tenantId: config.tenantId, widgetId: config.widgetId, requestKey, email, ...widgetProofCredentials(config) }) === true;
        } catch { attested = false; }
        if (!attested) throw invalid("LICENSE_PASS_REVOKE_NOT_AUTHORIZED", 403);

      }
      const endCommand = getLeaseWriteCommand("licenses.end-lease");
      if (!endCommand || endCommand.liveAccepted !== true || env.UNETWORK_LIVE_MUTATIONS !== "1" || typeof request !== "function"
        || typeof store.acquireRevocationLock !== "function" || typeof store.revokeIssuedReservation !== "function") {
        throw invalid("LICENSE_PASS_REVOKE_DISABLED", 503);
      }
      const { reservation } = current;
      const lockOwner = createRevokeLockOwner();
      let acquired;
      try {
        acquired = await store.acquireRevocationLock({ tenantId: config.tenantId, reservationId: reservation.reservationId, reasonCode: body.reason,
          lockOwner, lockUntil: new Date(now() + LICENSE_PASS_REVOKE_LOCK_MS).toISOString(), nowAt: stamp() });
      } catch (error) {
        if (error?.code === "LICENSE_PASS_REVOKE_DISABLED") throw error;
        throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
      }
      if (!acquired) {
        current = await readState();
        if (classify(current) === "revoked") return revokedResult(current.allocation);
        // Another request holds this revoke. Nothing changed here.
        throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
      }
      const release = async () => {
        try { await store.releaseRevocationLock({ tenantId: config.tenantId, reservationId: reservation.reservationId, lockOwner, updatedAt: stamp() }); } catch { /* the lock deadline frees it */ }
      };
      let settled = false;
      try {
        // Re-read under the lock: a revoke that finished between the first
        // read and the lock must not end a lease created since.
        current = await readState();
        kind = classify(current);
        if (kind === "revoked") return revokedResult(current.allocation);
        if (kind !== "issued" || current.reservation.reservationId !== reservation.reservationId) throw invalid("LICENSE_PASS_REVOKE_AMBIGUOUS", 409);
        const { allocation } = current;
        let session;
        try { session = await (safeReadback ? boundedRead(() => getProviderSession(config.tenantId)) : getProviderSession(config.tenantId)); } catch {
          if (safeReadback) {
            try { await store.quarantineUncertainRevoke?.({ tenantId: config.tenantId, entryId: reservation.entryId, reservationId: reservation.reservationId, lockOwner, updatedAt: stamp() }); } catch { /* assigned stays out of rotation */ }
            console.warn(JSON.stringify({ event: "license_pass_revoke_unknown_retry", reasonCode: "PROVIDER_READ_FAILED" }));
            return { status: "unknown_retry", reasonCode: "PROVIDER_READ_FAILED" };
          }
          throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
        }
        const readRow = async () => {
          let rows;
          try { rows = operatorRequest && operator.bulkExecution
            ? [await boundedRead(() => operator.bulkExecution.readPoint(session, reservation.licenseId))]
            : safeReadback ? await boundedRead(() => readOwnedLicenses(session, [reservation.licenseId], { timeoutMs: 2500, requireRawRevokeFields: true })) : await readOwnedLicenses(session, [reservation.licenseId]); } catch { throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503); }
          const row = Array.isArray(rows) ? rows.find(candidate => candidate?.id === reservation.licenseId) ?? null : null;
          if (!row) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
          if (normalizedWallet(row.ownerWalletAddress) !== normalizedWallet(owner.walletAddress)) throw invalid("LICENSE_PASS_REVOKE_AMBIGUOUS", 409);
          return row;
        };
        if (typeof readOwnedLicenses !== "function") {
          if (safeReadback) {
            try { await store.quarantineUncertainRevoke?.({ tenantId: config.tenantId, entryId: reservation.entryId, reservationId: reservation.reservationId, lockOwner, updatedAt: stamp() }); } catch { /* assigned stays out of rotation */ }
            console.warn(JSON.stringify({ event: "license_pass_revoke_unknown_retry", reasonCode: "PROVIDER_READ_FAILED" }));
            return { status: "unknown_retry", reasonCode: "PROVIDER_READ_FAILED" };
          }
          throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
        }
        if (safeReadback) {
          let reasonCode = "REVOKE_CHECK_FAILED";
          let failedListObservation = null;
          try {
            if (typeof readLeaseCode !== "function" || typeof store.readSafeRevocation !== "function"
              || typeof store.noteRevocationProviderSuccess !== "function" || typeof store.quarantineUncertainRevoke !== "function") throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
            const configuredDelay = Number(env.NODEHUB_LICENSE_PASS_REVOKE_CONFIRM_DELAY_MS ?? 30000);
            if (!Number.isFinite(configuredDelay) || configuredDelay < 30000 || configuredDelay > 35000) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
            const readLease = () => boundedRead(() => readLeaseCode(session, reservation.licenseId, { timeoutMs: 2500, requireJsonBody: true, requireLiteralNull: true }));
            const ledger = await store.readSafeRevocation({ tenantId: config.tenantId, reservationId: reservation.reservationId });
            if (!ledger) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
            if (!ledger.provider_attempted_at) {
              const live = await readLease();
              if (!live) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
              if (!(await strictRevokeAttribution(live, current.reservation, allocation))) throw invalid(operatorRequest ? "LICENSE_PASS_LEASE_NOT_ATTRIBUTABLE" : "LICENSE_PASS_REVOKE_UNCONFIRMED", operatorRequest ? 409 : 503);
              if (performance.now() + 3000 > deadline) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
              if (await store.noteRevocationProviderAttempt({ tenantId: config.tenantId, reservationId: reservation.reservationId, lockOwner, attemptedAt: stamp() }) !== true) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
              if (operatorRequest && await operator.onProviderEnd?.() !== true) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
              const dispatchEnd = async () => {
                const revalidateBulkEnd = async () => {
                  if (env.NODEHUB_LICENSE_PASS_BULK_ENABLED !== "1" || env.NODEHUB_LICENSE_PASS_OPERATOR_REVOKE_ENABLED !== "1"
                    || !licensePassRevokeEnabledFromEnv(env) || env.UNETWORK_LIVE_MUTATIONS !== "1"
                    || env.NODEHUB_LICENSE_PASS_WRITES_FROZEN === "1") throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
                  if (performance.now() + configuredDelay + 3000 > deadline) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
                  session = await boundedRead(() => getProviderSession(config.tenantId));
                  if (session.subjectId !== owner.subjectId || normalizedWallet(session.walletAddress) !== normalizedWallet(owner.walletAddress)) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
                  const freshRow = await readRow();
                  const freshLease = await readLease();
                  if (freshRow.flagged !== false || freshRow.inTransit !== false || freshRow.isBound !== false
                    || typeof freshRow.isLeased !== "boolean" || freshRow.leaseState === "awaiting_claim"
                    || freshRow.leaseUserId || freshRow.nodeId || freshRow.deviceId
                    || !await strictRevokeAttribution(freshLease, current.reservation, allocation)) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
                  return true;
                };
                if (operatorRequest && operator.bulkExecution?.rpcBatch) {
                  if (env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED !== '1') throw invalid('LICENSE_PASS_REVOKE_UNCONFIRMED', 503);
                  const result = await operator.bulkExecution.rpcBatch.submit(reservation.licenseId, revalidateBulkEnd);
                  return result.outcome === 'success';
                }
                if (operatorRequest && operator.bulkExecution) await revalidateBulkEnd();
                if (operatorRequest && operator.bulkExecution && env.NODEHUB_LICENSE_PASS_BULK_RPC_ENABLED === '1') {
                  const response = await request(LICENSE_PASS_BULK_END_COMMAND.path, { method: LICENSE_PASS_BULK_END_COMMAND.method,
                    accessToken: session.accessToken, timeoutMs: 2500, requireStatus200: true, body: { license_ids: [reservation.licenseId] } });
                  return classifyBulkEndResponse(response, [reservation.licenseId])[0].outcome === 'success';
                }
                return request(endCommand.path, { method: endCommand.method, accessToken: session.accessToken, timeoutMs: 2500, requireStatus200: true, body: { licenseId: reservation.licenseId } });
              };
              const ended = operatorRequest && operator.bulkExecution && !operator.bulkExecution.rpcBatch
                ? await operator.bulkExecution.pacedWrite(dispatchEnd) : await dispatchEnd();
              if (ended !== true) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
              if (await store.noteRevocationProviderSuccess({ tenantId: config.tenantId, reservationId: reservation.reservationId, lockOwner, succeededAt: stamp() }) !== true) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
            } else if (!ledger.provider_succeeded_at && !operatorRequest) {
              throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
            }
            const waitForConfirm = async () => {
              reasonCode = "CONFIRM_BUDGET_EXHAUSTED";
              if (performance.now() + configuredDelay + 3000 > deadline) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
              const firstAt = now();
              await sleep(configuredDelay);
              if (now() - firstAt < configuredDelay) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
            };
            reasonCode = "PROVIDER_READ_FAILED";
            let lease = await readLease();
            if (lease !== null) {
              await waitForConfirm();
              reasonCode = "PROVIDER_READ_FAILED";
              lease = await readLease();
              reasonCode = "LEASE_STILL_PRESENT";
              if (lease !== null) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
            }
            reasonCode = "PROVIDER_READ_FAILED";
            let row = await readRow();
            let delayedProof = false;
            if (!confirmRevokeListProof(row)) {
              failedListObservation = row;
              await waitForConfirm();
              delayedProof = true;
              reasonCode = "PROVIDER_READ_FAILED";
              lease = await readLease();
              reasonCode = "LEASE_STILL_PRESENT";
              if (lease !== null) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
              reasonCode = "PROVIDER_READ_FAILED";
              row = await readRow();
              reasonCode = "LIST_PROOF_FAILED";
              if (!confirmRevokeListProof(row)) {
                failedListObservation = row;
                throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
              }
            }
            if (!delayedProof) {
              await waitForConfirm();
              reasonCode = "PROVIDER_READ_FAILED";
              lease = await readLease();
              reasonCode = "LEASE_STILL_PRESENT";
              if (lease !== null) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
            }
            reasonCode = "REVOKE_CHECK_FAILED";
            if (operatorRequest && !ledger.provider_succeeded_at) {
              if (typeof store.noteRevocationReadbackConfirmed !== "function" || await store.noteRevocationReadbackConfirmed({ tenantId: config.tenantId, reservationId: reservation.reservationId, lockOwner, confirmedAt: stamp() }) !== true) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
            }
            const minutes = Number(env.NODEHUB_LICENSE_PASS_REVOKE_COOLDOWN_MINUTES ?? 15);
            if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 10080) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
            const updatedAt = stamp();
            const outcome = await store.revokeIssuedReservation({ tenantId: config.tenantId, entryId: reservation.entryId, reservationId: reservation.reservationId,
              licenseId: reservation.licenseId, reason: `${LICENSE_PASS_REVOKED_REASON_PREFIX}${body.reason}`, poolLeaseState: revokedPoolLeaseState(row), lockOwner, updatedAt,
              safeReadback: true, cooldownUntil: new Date(now() + minutes * 60000).toISOString() });
            if (!outcome?.revoked) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
            settled = true;
            record({ eventType: "license_pass_revoked", accountId: config.tenantId, metadata: { state: "revoked", reason: body.reason } });
            return { status: "revoked", revokedAt: outcome.revokedAt };
          } catch (error) {
            try { await store.quarantineUncertainRevoke({ tenantId: config.tenantId, entryId: reservation.entryId, reservationId: reservation.reservationId, lockOwner, updatedAt: stamp() }); } catch { /* assigned remains non-allocatable */ }
            if (operatorRequest && error?.code === "LICENSE_PASS_LEASE_NOT_ATTRIBUTABLE") return { status: "refused", reasonCode: "LEASE_NOT_ATTRIBUTABLE" };
            const observation = failedListObservation ? {
              isLeased: typeof failedListObservation.isLeased === "boolean" ? failedListObservation.isLeased : null,
              isBound: typeof failedListObservation.isBound === "boolean" ? failedListObservation.isBound : null,
              leaseStatePresent: Object.hasOwn(failedListObservation, "leaseState"),
              ...(typeof failedListObservation.leaseState === "string" && /^[a-z][a-z0-9_]{0,31}$/.test(failedListObservation.leaseState)
                ? { leaseState: failedListObservation.leaseState } : {}),
              leaseToPresent: Object.hasOwn(failedListObservation, "leaseTo"),
              leaseToNonEmpty: typeof failedListObservation.leaseTo === "string" && failedListObservation.leaseTo.trim().length > 0,
            } : {};
            console.warn(JSON.stringify({ event: "license_pass_revoke_unknown_retry", reasonCode, ...observation }));
            return { status: "unknown_retry", reasonCode };
          }
        }
        let row = await readRow();
        if (!licenseLeaseEnded(row, now())) {
          // Never end a lease this pass cannot be shown to own.
          if (!licenseLeaseMatchesAllocation(row, allocation)) throw invalid("LICENSE_PASS_REVOKE_AMBIGUOUS", 409);
          try { await store.noteRevocationProviderAttempt?.({ tenantId: config.tenantId, reservationId: reservation.reservationId, lockOwner, attemptedAt: stamp() }); } catch { /* history only */ }
          try {
            await request(endCommand.path, { method: endCommand.method, accessToken: session.accessToken, body: { licenseId: reservation.licenseId } });
          } catch {
            // A lost response may have committed. The readback decides.
          }
          row = await readRow();
          if (!licenseLeaseEnded(row, now())) throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
        }
        let outcome;
        try {
          outcome = await store.revokeIssuedReservation({ tenantId: config.tenantId, entryId: reservation.entryId, reservationId: reservation.reservationId,
            licenseId: reservation.licenseId, reason: `${LICENSE_PASS_REVOKED_REASON_PREFIX}${body.reason}`, poolLeaseState: revokedPoolLeaseState(row), lockOwner, updatedAt: stamp() });
        } catch { outcome = null; }
        if (outcome?.revoked !== true) {
          current = await readState();
          if (classify(current) === "revoked") { settled = true; return revokedResult(current.allocation); }
          // The provider lease is gone but local rows are unchanged; a retry
          // reads the ended lease and skips the provider call.
          throw invalid("LICENSE_PASS_REVOKE_UNCONFIRMED", 503);
        }
        settled = true;
        record({ eventType: "license_pass_revoked", accountId: config.tenantId, metadata: { state: "revoked", reason: body.reason } });
        return { status: "revoked", revokedAt: outcome.revokedAt };
      } finally {
        if (!settled) await release();
      }
    },

    /**
     * The visitor reading their own pass. The pass id says which one; the
     * request key proves it is theirs, and it is compared as a hash.
     */
    async readPass(passId, claimKey) {
      const id = assertPattern(passId, ID, "LICENSE_PASS_PASS_NOT_FOUND", 404);
      const key = assertPattern(claimKey, REQUEST_KEY, "LICENSE_PASS_PASS_TOKEN_INVALID", 401);
      const identity = typeof store.readReservationIdentityById === "function" ? await store.readReservationIdentityById(id) : null;
      if (!identity) {
        if (env.NODE_ENV === "production") throw invalid("LICENSE_PASS_PASS_TOKEN_INVALID", 401);
        const legacy = await store.readReservationById(id);
        if (!legacy) throw invalid("LICENSE_PASS_PASS_NOT_FOUND", 404);
        const presentedLegacy = await hashLicensePassToken(key);
        if (!timingSafeHexEqual(presentedLegacy, legacy.claimHash)) throw invalid("LICENSE_PASS_PASS_TOKEN_INVALID", 401);
        const gate = effectiveWriteGate();
        const state = effectiveState(legacy, now());
        return { data: reservationView(legacy, { nowMs: now(), replayed: false, generation: state === "assigned" ? "completed" : state === "reserved" ? "queued" : "refused", generationReason: state === "assigned" ? "READBACK_CONFIRMED" : gate.reason }) };
      }
      await ownerIdentity(identity.tenantId);
      const claimHash = await hashLicensePassToken(key);
      let reservation;
      if (typeof store.readReservationByProof === "function") {
        reservation = await store.readReservationByProof({ tenantId: identity.tenantId, widgetId: identity.widgetId, reservationId: id, claimHash });
      } else {
        const candidate = await readReservation(identity.tenantId, id);
        if (candidate?.widgetId === identity.widgetId && timingSafeHexEqual(claimHash, candidate.claimHash)) reservation = candidate;
      }
      if (!reservation || reservation.tenantId !== identity.tenantId || reservation.widgetId !== identity.widgetId) throw invalid("LICENSE_PASS_PASS_TOKEN_INVALID", 401);
      const gate = effectiveWriteGate();
      const state = effectiveState(reservation, now());
      return { data: reservationView(reservation, { nowMs: now(), replayed: false, generation: state === "assigned" ? "completed" : state === "reserved" ? "queued" : "refused", generationReason: state === "assigned" ? "READBACK_CONFIRMED" : gate.reason }) };
    },

    async replenishReadyLeases(options) {
      return fillReadyLeasePool(options);
    },

    async processReadyLeaseJob(workId, { deadlineAt, signal } = {}) {
      const match = /^work-license-pass-ready-([A-Za-z0-9-]{8,64})-([0-9]{1,16})$/.exec(workId ?? '');
      if (!match || typeof store.readReadyLeaseJob !== 'function') return { state: 'done' };
      const generation = Number(match[2]);
      if (!Number.isSafeInteger(generation) || generation < 1) return { state: 'done' };
      const job = await store.readReadyLeaseJob(match[1]);
      if (!job || job.state === 'idle' || generation > job.generation) return { state: 'done' };
      if (generation < job.generation) return job.state === 'queued' ? { state: 'rescheduled', workId: readyWorkId(job), delaySeconds: 60 } : { state: 'busy' };
      if (!await store.claimReadyLeaseJob({ jobId: job.jobId, generation, nowAt: stamp() })) return { state: 'busy' };
      const config = await currentConfig(job.tenantId, job.widgetId);
      const needsMaintenance = config && await store.hasReadyLeaseMaintenance?.({ tenantId: job.tenantId, widgetId: job.widgetId });
      const enabled = readyPoolEnabled() && config?.state === 'open' && config.scalableMode === true && (config.readyLeaseLimit > 0 || existingCodesOnly() || needsMaintenance);
      if (!enabled) {
        await store.completeReadyLeaseJob({ jobId: job.jobId, generation, nowAt: stamp(), repeat: false });
        return { state: 'done' };
      }
      const result = await fillReadyLeasePool({ maxCreates: bulkReadyTenantEnabled(env,job.tenantId) ? 3 : 2, tenantId: job.tenantId, widgetId: job.widgetId, deadlineAt, signal });
      const repeat = config.readyLeaseLimit > 0 || existingCodesOnly() || await store.hasReadyLeaseMaintenance?.({ tenantId: job.tenantId, widgetId: job.widgetId }) === true;
      const next = await store.completeReadyLeaseJob({ jobId: job.jobId, generation, nowAt: stamp(), repeat });
      if (!next) return { state: 'busy' };
      if (!repeat) return { state: 'done' };
      const count = await store.countReadyLeases({ tenantId: job.tenantId, widgetId: job.widgetId, nowAt: stamp() });
      const recent = await store.countRecentReadyCreates(new Date(now() - 60_000).toISOString());
      // A run that found the pool full and had nothing to review or create waits
      // longer before the next hop, instead of waking every minute to find the same.
      // Requests and the 15-minute cron still signal the chain, and any run that
      // reviews or creates something keeps the one-minute pace.
      const idle = result.created === 0 && !result.blocked && !result.limited && (result.reviewed ?? 0) === 0 && count >= (config.readyLeaseLimit ?? 0);
      const delaySeconds = result.created > 0 && !result.blocked && !result.limited && count < config.readyLeaseLimit && recent < LICENSE_PASS_READY_LEASE_MAX_CREATES_PER_MINUTE ? 0 : idle ? readyIdleDelaySeconds() : 60;
      // Use the exact 360-hop boundary; only opted-in widgets have cron pickup.
      if (next.generation % 360 === 0 && delaySeconds >= 60 && config.explicitOptIn === true && await store.handoffReadyLeaseJob?.({ jobId: job.jobId, generation: next.generation, nowAt: stamp() })) {
        console.error(JSON.stringify({ event: 'license_pass_ready_chain_handoff', corr: (await hashLicensePassToken(workId)).slice(0, 12) }));
        return { state: 'done' };
      }
      return { state: 'rescheduled', workId: readyWorkId(next), delaySeconds, created: result.created, readyCount: count };
    },

    async replenishReadyLeasePoolAutomation({ tenantId, widgetName, maxRounds = 16, maxCreates = LICENSE_PASS_READY_LEASE_MAX_CREATES_PER_MINUTE } = {}) {
      if (!scalableModeEnabled()) throw invalid("LICENSE_PASS_SCALABLE_DISABLED", 503);
      const widget = await resolveScalableWidgetByName(tenantId, widgetName);
      let created = 0;
      let rounds = 0;
      let limited = false;
      let skipped = false;
      for (; rounds < maxRounds; rounds += 1) {
        const result = await fillReadyLeasePool({ maxCreates, tenantId, widgetId: widget.widgetId });
        created += result.created ?? 0;
        limited = limited || result.limited === true;
        if (result.skipped || result.limited || result.blocked) {
          skipped = result.skipped === true;
          break;
        }
        const config = await currentConfig(tenantId, widget.widgetId);
        const limit = config?.readyLeaseLimit ?? LICENSE_PASS_READY_LEASE_LIMIT_DEFAULT;
        if (!Number.isSafeInteger(limit) || limit < 1) break;
        const readyCount = await store.countReadyLeases({ tenantId, widgetId: widget.widgetId, nowAt: stamp() });
        if (readyCount >= limit) break;
        if ((result.created ?? 0) === 0 && (result.candidateFailures ?? 0) === 0) break;
      }
      const config = await currentConfig(tenantId, widget.widgetId);
      const readyLeaseLimit = config?.readyLeaseLimit ?? LICENSE_PASS_READY_LEASE_LIMIT_DEFAULT;
      const readyCount = await store.countReadyLeases({ tenantId, widgetId: widget.widgetId, nowAt: stamp() });
      return { widgetId: widget.widgetId, widgetName: widget.name, created, rounds, limited, skipped, readyCount, readyLeaseLimit };
    },

    async setReadyLeaseLimitAutomation({ tenantId, widgetName, readyLeaseLimit, expectedRevision }) {
      if (!scalableModeEnabled()) throw invalid("LICENSE_PASS_SCALABLE_DISABLED", 503);
      if (!Number.isInteger(readyLeaseLimit) || readyLeaseLimit < 0 || readyLeaseLimit > LICENSE_PASS_AUTOMATION_READY_LEASE_LIMIT_MAX) {
        throw invalid("LICENSE_PASS_READY_LEASE_LIMIT_INVALID", 400);
      }
      const widget = await resolveScalableWidgetByName(tenantId, widgetName);
      const config = await currentConfig(tenantId, widget.widgetId);
      if (!config || config.policyVersion !== 2) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      if (config.revision !== expectedRevision) throw invalid("LICENSE_PASS_EDIT_CONFLICT", 409);
      const at = stamp();
      const next = {
        ...config,
        readyLeaseLimit,
        updatedAt: at,
      };
      const savedLimit = typeof store.writeReadyLeaseLimit === 'function'
        ? await store.writeReadyLeaseLimit({ tenantId, widgetId:config.widgetId, readyLeaseLimit, expectedRevision, updatedAt:at })
        : await store.writeDefinition(next, expectedRevision);
      if (!savedLimit) throw invalid("LICENSE_PASS_EDIT_CONFLICT", 409);
      const saved = await currentConfig(tenantId, widget.widgetId);
      return { widgetId: saved.widgetId, widgetName: saved.name, readyLeaseLimit: saved.readyLeaseLimit ?? LICENSE_PASS_READY_LEASE_LIMIT_DEFAULT, revision: saved.revision };
    },

    async scheduledQuarantineReconcile() {
      if (env.NODEHUB_LICENSE_PASS_QUARANTINE_RECONCILE !== "1") return { skipped: true, processed: 0 };
      if (typeof store.acquireQuarantineSweep !== "function" || typeof readQuarantineLease !== "function" || typeof readQuarantineListRow !== "function") throw invalid("LICENSE_PASS_QUARANTINE_UNAVAILABLE", 503);
      const configured = String(env.NODEHUB_LICENSE_PASS_QUARANTINE_OFFSETS_MINUTES ?? "2,10,60").split(",").map(Number);
      const offsets = configured.length === 3 && configured.every((n, i) => Number.isFinite(n) && n >= 0 && n <= 10080 && (i === 0 || n > configured[i - 1])) ? configured.map(n => n * 60000) : [120000, 600000, 3600000];
      const owner = crypto.randomUUID();
      const start = now();
      if (!await store.acquireQuarantineSweep({ owner, nowAt: new Date(start).toISOString(), until: new Date(start + 600000).toISOString() })) return { skipped: true, processed: 0 };
      let processed = 0;
      try {
        const entries = await store.listQuarantineDue({ nowAt: stamp(), initialCutoff: new Date(now() - offsets[0]).toISOString(), limit: 10 });
        for (const entry of entries) {
          if (processed > 0) await sleep(2000);
          processed += 1;
          if (entry.state === "quarantined_uncertain_create" && !entry.lastReadAt) await alertQuarantine("quarantined_uncertain", entry, entry.reason ?? "UNCERTAIN_CREATE");
          let lease;
          let row = null;
          try {
            const session = await getProviderSession(entry.tenantId);
            const readAt = now();
            if (!await store.reserveQuarantineRead({ owner, nowAt: new Date(readAt).toISOString(), nextAt: new Date(readAt + 2000).toISOString() })) break;
            lease = await readQuarantineLease(session, entry.licenseId);
            if (lease === undefined) throw invalid("LICENSE_PASS_RECONCILE_UNAVAILABLE", 503);
            if (lease === null) row = await readQuarantineListRow(session, entry.licenseId);
          } catch (error) {
            if (error?.status === 429 || error?.code === "PROVIDER_HTTP_429") {
              await store.deferQuarantineRead({ owner, nextAt: new Date(now() + Math.max(2000, Number(error.retryAfterMs) || 0)).toISOString() });
              break;
            }
            // A failed read contributes no evidence and does not erase earlier nulls.
            if (entry.state === "cooldown") {
              const at = stamp();
              const settled = await store.settleQuarantineRead({ owner, entry, nowAt: at, state: "quarantined_uncertain_create", reason: "COOLDOWN_UNCONFIRMED", nullReads: 0, firstNullAt: null, nextAt: new Date(now() + offsets[0]).toISOString(), lease: null });
              if (settled) await alertQuarantine("quarantined_uncertain", entry, "COOLDOWN_UNCONFIRMED");
            }
            continue;
          }
          const at = stamp();
          const explicitEmpty = row?.isLeased === false && row?.isBound === false && (!Object.hasOwn(row, "leaseState") || row.leaseState === "not_leased");
          let state = entry.state;
          let reason = entry.reason ?? "UNCERTAIN_CREATE";
          let nullReads = entry.nullReads ?? 0;
          let firstNullAt = entry.firstNullAt ?? null;
          let nextAt = null;
          let outcome = null;
          if (entry.state === "cooldown") {
            state = lease === null && explicitEmpty ? "available" : "quarantined_uncertain_create";
            reason = state === "available" ? null : "COOLDOWN_UNCONFIRMED";
            if (state !== "available") { nextAt = new Date(now() + offsets[0]).toISOString(); outcome = "quarantined_uncertain"; }
            nullReads = 0; firstNullAt = null;
          } else if (lease === null) {
            nullReads += 1;
            firstNullAt ??= at;
            const span = now() - Date.parse(firstNullAt);
            if (nullReads >= 3 && span >= 900000 && explicitEmpty) { state = "available"; reason = null; }
            else {
              const anchor = Date.parse(entry.quarantinedAt);
              const scheduled = anchor + offsets[Math.min(nullReads, offsets.length - 1)];
              nextAt = new Date(Math.max(now() + 2000, scheduled, nullReads >= 3 ? Date.parse(firstNullAt) + 900000 : 0)).toISOString();
            }
          } else {
            const validObject = lease && typeof lease === "object" && !Array.isArray(lease);
            const start = validObject && typeof lease.startAt === "string" ? Date.parse(lease.startAt) : NaN;
            const expected = entry.createStartAt ? Date.parse(entry.createStartAt) : NaN;
            const timeMatch = Number.isFinite(start) && Number.isFinite(expected) && Math.abs(start - expected) <= 5000;
            const codeMatch = validObject && typeof lease.leaseCode === "string" && lease.leaseCode.length > 0 && lease.leaseCode.length <= 512 && entry.createLeaseIdHash && await hashLicensePassToken(lease.leaseCode) === entry.createLeaseIdHash;
            reason = timeMatch || codeMatch ? "ADOPTED_PENDING_ADMIN" : "FOREIGN_LEASE";
            outcome = reason === "FOREIGN_LEASE" ? "foreign_lease" : "adopted_pending_admin";
            nullReads = 0; firstNullAt = null;
          }
          const safeInstant = value => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
          const safeLease = lease && typeof lease === "object" ? { startAt: safeInstant(lease.startAt), endAt: safeInstant(lease.endAt) } : null;
          const settled = await store.settleQuarantineRead({ owner, entry, nowAt: at, state, reason, nullReads, firstNullAt, nextAt, lease: safeLease });
          if (settled && outcome) await alertQuarantine(outcome, entry, reason);
        }
        return { skipped: false, processed };
      } finally { await store.releaseQuarantineSweep({ owner }); }
    },

    // Runs first on every cron tick, outside the step budget, so a ready-lease chain
    // that handed off at its 360th hop (or lost a queue delivery) is picked up again
    // even when the budgeted steps run out of time. signalReadyLeaseJob only revives
    // idle or expired-lease jobs, so a live chain is left alone.
    async signalReadyLeaseChains() {
      if (!scalableModeEnabled() || !readyPoolEnabled() || typeof sendReadyQueue !== 'function' || typeof store.listOpenScalableWidgetDefinitions !== "function") return { signalled: 0, skipped: true };
      const open = await store.listOpenScalableWidgetDefinitions();
      let signalled = 0;
      for (const { tenantId, widgetId } of open) {
        try {
          const config = await currentConfig(tenantId, widgetId);
          if (!config || config.tenantId !== tenantId || config.scalableMode !== true || config.explicitOptIn !== true || config.state !== "open") continue;
          if (await signalReadyRefill(tenantId, widgetId)) signalled += 1;
        } catch { /* one broken tenant must not block the pickup */ }
      }
      return { signalled, skipped: false };
    },

    async scheduledWalletInventoryRefresh() {
      // The 2026-10-17 incident checks read the whole incident widget pool twice and the
      // owner's full license list from the provider. They settled long ago, so they now
      // run only when NODEHUB_LICENSE_PASS_INCIDENT_SWEEP=1 (off by default), instead of
      // on every 15-minute tick.
      if (env.NODEHUB_LICENSE_PASS_INCIDENT_SWEEP === "1") {
        try { await reconcileIncidentAllocation(); } catch (error) { console.error(JSON.stringify({ event: "automation_cron_step_failed", step: "reconcileIncidentAllocation", code: /^[A-Z0-9_:-]{1,96}$/.test(error?.code ?? "") ? error.code : "STEP_FAILED" })); }
        try { await auditIncidentPool(); } catch { /* the pool recount must not block the inventory refresh */ }
      }
      if (!scalableModeEnabled() || typeof store.listOpenScalableWidgetDefinitions !== "function") return { refreshed: 0, skipped: true };
      const open = await store.listOpenScalableWidgetDefinitions();
      let refreshed = 0;
      for (const { tenantId, widgetId } of open) {
        try {
          const config = await currentConfig(tenantId, widgetId);
          if (!config || config.tenantId !== tenantId || config.scalableMode !== true || config.explicitOptIn !== true || config.state !== "open") continue;
          if (typeof sendReadyQueue === 'function') await signalReadyRefill(tenantId, widgetId);
          const session = await getProviderSession(tenantId);
          await refreshWalletConfig(session, config, { forceRefresh: true });
          refreshed += 1;
        } catch { /* one broken tenant must not block the sweep */ }
      }
      let readyPool = { created: 0, skipped: true };
      if (readyPoolEnabled() && typeof sendReadyQueue !== 'function') {
        try { readyPool = await fillReadyLeasePool({ maxCreates: LICENSE_PASS_READY_LEASE_MAX_CREATES_PER_MINUTE }); } catch { readyPool = { created: 0, skipped: false }; }
      }
      return { refreshed, skipped: false, readyPool };
    },
  };
  return Object.freeze(feature);
}
