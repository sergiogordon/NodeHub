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
  LICENSE_PASS_CREATE_LEASE_COMMAND,
  LICENSE_PASS_DEFAULT_TERMS,
  LICENSE_PASS_ELIGIBILITY,
  LICENSE_PASS_SETTINGS_COMMAND,
  LICENSE_PASS_TERM_BOUNDS,
  deriveLicenseLeaseState,
  evaluateLicensePassEligibility,
  issueLeaseCode,
  licensePassWriteGate,
  resolveLicensePassTerms,
  writeLicensePassLease,
} from "./license-pass-provider.mjs";
import { LICENSE_PASS_EMBED_PATH, LICENSE_PASS_WIDGET_ROOT_PATH, LICENSE_PASS_WIDGET_SCRIPT_PATH } from "./license-pass-widget.mjs";
import { normalizePassPolicy, validatedPassTerms, assertPassPilot, assertPassPolicy } from "./license-pass-policy.mjs";
import { CAP1_PILOT_ORIGIN, cap1PilotProfile, assertCap1PilotOwner, assertCap1PilotPolicy, assertCap1PilotLicense } from "./license-pass-cap1-pilot.mjs";
import { ProviderError } from "./provider-http.mjs";

/** How long one claimed pass holds its pool entry. */
export const LICENSE_PASS_RESERVATION_TTL_MS = 15 * 60 * 1000;
/**
 * Activation may take five bounded provider calls (settings, create, and the
 * three account-scoped readback requests). Eight minutes leaves margin over
 * the 60-second per-request ceiling before an expiry sweep can recycle a pass.
 */
export const LICENSE_PASS_ACTIVATION_GRACE_MS = 8 * 60 * 1000;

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
  [LICENSE_PASS_CLAIM_ROUTE]: Object.freeze({ method: "POST", scope: "public", readOnly: false }),
  [LICENSE_PASS_REQUEST_ROUTE]: Object.freeze({ method: "POST", scope: "public", readOnly: false }),
  [LICENSE_PASS_REPLAY_ROUTE]: Object.freeze({ method: "POST", scope: "public", readOnly: true }),
});

export const LICENSE_PASS_ACTIONS = Object.freeze(["save", "publish", "open", "close", "add-pool", "remove-pool"]);
export const LICENSE_PASS_JOB_KIND_PROVIDER_GENERATION = "provider_generation";
export const LICENSE_PASS_MAX_POOL_BATCH = 25;
export const LICENSE_PASS_MAX_ACTIVITY = 100;
export const LICENSE_PASS_DEFAULT_ACTIVITY = 25;
export const LICENSE_PASS_MAX_REQUESTS_PER_MINUTE = 6;
export const LICENSE_PASS_MAX_REQUESTS_PER_TEN_SECONDS = 2;
export const LICENSE_PASS_MAX_ISSUANCES_PER_WINDOW = 500;
const LICENSE_PASS_MAX_RATE_KEYS = 4096;
const ALLOCATION_TRANSITIONS = Object.freeze({
  reserved: new Set(["reserved", "issued", "failed_safe", "ambiguous", "released"]),
  issued: new Set(["issued"]),
  failed_safe: new Set(["failed_safe"]),
  ambiguous: new Set(["ambiguous", "issued"]),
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

function createId(prefix) {
  const raw = crypto.getRandomValues(new Uint8Array(16));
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
    scriptUrl: origin ? `${origin}${widgetScriptPath}` : null,
    claimUrl: origin ? `${origin}${LICENSE_PASS_CLAIM_ROUTE}` : null,
    ...(config.policyVersion === 2 ? { policyVersion: 2, revision: config.revision, hardLimit: config.hardLimit, allowedOrigins: config.allowedOrigins, passExpiresAt: config.passExpiresAt, legacy: config.legacy === true } : {}),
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

  const poolKey = (tenantId, entryId) => `${tenantId}\u0000${entryId}`;
  const claimKey = (widgetId, claimHash) => `${widgetId}\u0000${claimHash}`;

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
    async writeDefinition(config, expectedRevision = 0) {
      const previous = definitions.get(config.widgetId);
      if (previous && (previous.tenantId !== config.tenantId || previous.revision !== expectedRevision)) return false;
      if (!previous && expectedRevision !== 0) return false;
      if (!previous && [...definitions.values()].filter(row => row.tenantId === config.tenantId).length >= 20) return false;
      if (config.tokenHash && [...definitions.values(), ...configs.values()].some(row => row.widgetId !== config.widgetId && row.tokenHash === config.tokenHash)) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      definitions.set(config.widgetId, clone({ ...config, revision: expectedRevision + 1 }));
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
      const definition = [...definitions.values()].find(row => row.tokenHash === tokenHash);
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
        if (owner && owner !== config.tenantId) throw new Error("LICENSE_PASS_STORAGE_INVALID");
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
    async claimReservation({ reservation, job }) {
      if (!reservation || !job || reservation.tenantId !== job.tenantId || reservation.reservationId !== job.reservationId || reservation.state !== "reserved" || reservation.leaseCode !== null || job.status !== "queued" || job.reason !== null) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      const replayId = claims.get(claimKey(reservation.widgetId, reservation.claimHash));
      if (replayId !== undefined) return { reserved: false, entry: null, existing: clone(reservations.get(replayId)) };
      if (reservations.has(reservation.reservationId)) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      if (reservation.policyVersion === 2) {
        const config = definitions.get(reservation.widgetId);
        const admitted = [...reservations.values()].filter(row => row.tenantId === reservation.tenantId && row.widgetId === reservation.widgetId).length;
        if (!config || config.tenantId !== reservation.tenantId || config.state !== "open" || config.revision !== reservation.configRevision || config.tokenHash !== reservation.tokenHash || (config.passExpiresAt && config.passExpiresAt <= reservation.createdAt) || admitted >= config.hardLimit) return { reserved: false, entry: null, existing: null };
      }
      const candidate = poolEntries(reservation.tenantId).find((entry) => entry.state === "available" && entry.leaseState === "not_leased" && (reservation.policyVersion !== 2 || entry.widgetId === reservation.widgetId));
      if (!candidate) return { reserved: false, entry: null, existing: null };
      const storedReservation = { ...clone(reservation), entryId: candidate.entryId, licenseId: candidate.licenseId, alias: candidate.alias ?? null };
      const storedJob = { ...clone(job), licenseId: candidate.licenseId };
      Object.assign(candidate, { state: "reserved", reservationId: reservation.reservationId, reservedUntil: reservation.expiresAt, updatedAt: reservation.updatedAt });
      reservations.set(reservation.reservationId, storedReservation);
      allocations.set(reservation.reservationId, {
        tenantId: reservation.tenantId,
        reservationId: reservation.reservationId,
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
      claims.set(claimKey(reservation.widgetId, reservation.claimHash), reservation.reservationId);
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
    async insertReservation({ reservation, job }) {
      const existing = claims.get(claimKey(reservation.widgetId, reservation.claimHash));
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
      claims.set(claimKey(reservation.widgetId, reservation.claimHash), reservation.reservationId);
      jobs.set(job.jobId, clone(job));
      return { inserted: true, existing: null };
    },
    async readReservationById(reservationId) {
      return clone(reservations.get(reservationId));
    },
    async readReservationByClaim({ widgetId, claimHash }) {
      const reservationId = claims.get(claimKey(widgetId, claimHash));
      return reservationId === undefined ? null : clone(reservations.get(reservationId));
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
    async readAllocation(reservationId) {
      return clone(allocations.get(reservationId));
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
  origin = null,
  widgetScriptPath = LICENSE_PASS_WIDGET_ROOT_PATH,
  writeGate = licensePassWriteGate,
  settingsCommand = LICENSE_PASS_SETTINGS_COMMAND,
  command = LICENSE_PASS_CREATE_LEASE_COMMAND,
  providerSessionForTenant = null,
  readLeaseCode = null,
  rateLimit = null,
} = {}) {
  if (!store || typeof store.claimReservation !== "function" || typeof store.renewReservation !== "function" || typeof store.assignReservation !== "function" || typeof store.releaseUnstartedReservation !== "function") throw new Error("LICENSE_PASS_STORE_REQUIRED");
  if (!sessions || typeof sessions.requireSession !== "function") throw new Error("LICENSE_PASS_SESSIONS_REQUIRED");
  if (typeof writeGate !== "function") throw new Error("LICENSE_PASS_WRITE_GATE_REQUIRED");

  const stamp = () => new Date(now()).toISOString();
  const requestWindows = new Map();
  const issuanceWindows = new Map();
  function effectiveWriteGate() {
    const gate = writeGate({ env });
    if (gate?.enabled !== true) return { enabled: false, reason: gate?.reason ?? "WRITE_NOT_APPROVED" };
    // The deployment gate and each command's source-controlled acceptance are
    // independent locks. A test seam or a future miswiring cannot turn on the
    // public route while one of the two provider commands is still unaccepted.
    if (settingsCommand?.liveAccepted !== true || command?.liveAccepted !== true) return { enabled: false, reason: "WRITE_NOT_APPROVED" };
    return gate;
  }
  const record = (event) => {
    // The audit boundary refuses an unknown event type, and a refused audit
    // write must never fail the claim it describes.
    try { auditLog?.record?.(event); } catch { /* observability only */ }
  };

  async function requireSession(context) {
    const session = await sessions.requireSession(context);
    return { session, tenantId: tenantOf(session) };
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
    const gate = effectiveWriteGate();
    const configuredTerms = resolveLicensePassTerms({ requested: config ? {
      sharePercentage: config.sharePercentage,
      durationMonths: config.durationMonths,
      minUptimePercentage: config.minUptimePercentage,
      marketplaceOn: config.marketplaceOn,
    } : undefined });
    return {
      widget: configView(config, { origin, widgetScriptPath }),
      pool: counts,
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
      admissions: config?.policyVersion === 2 ? await store.countAdmissions(tenantId, config.widgetId) : null,
      terms: { ...shareView(configuredTerms.sharePercentage), sharePercentage: configuredTerms.sharePercentage, durationMonths: configuredTerms.durationMonths, minUptimePercentage: configuredTerms.minUptimePercentage, marketplaceOn: configuredTerms.marketplaceOn },
      termBounds: { sharePercentage: { ...LICENSE_PASS_TERM_BOUNDS.sharePercentage }, durationMonths: { ...LICENSE_PASS_TERM_BOUNDS.durationMonths }, minUptimePercentage: { ...LICENSE_PASS_TERM_BOUNDS.minUptimePercentage } },
      writeGate: { enabled: gate.enabled, reason: gate.reason },
      reservationTtlMs: LICENSE_PASS_RESERVATION_TTL_MS,
      actions: [...LICENSE_PASS_ACTIONS],
    };
  }

  async function checkRequestRate({ widgetId, clientKey }) {
    const safeKey = safeClientKey(clientKey);
    if (typeof rateLimit === "function") {
      let allowed;
      try { allowed = await rateLimit({ widgetId, clientKey: safeKey, now: now() }); }
      catch { throw invalid("LICENSE_PASS_RATE_LIMITED", 429); }
      // A limiter that is unavailable or returns an unrecognised shape must not
      // silently become an allow. The seam is deliberately boolean so a
      // provider/storage outage fails closed at the public boundary.
      if (allowed !== true) throw invalid("LICENSE_PASS_RATE_LIMITED", 429);
    }
    const current = now();
    const key = `${widgetId}:${safeKey}`;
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
    if (record.minuteCount > LICENSE_PASS_MAX_REQUESTS_PER_MINUTE || record.burstCount > LICENSE_PASS_MAX_REQUESTS_PER_TEN_SECONDS) throw invalid("LICENSE_PASS_RATE_LIMITED", 429);
    const issuanceKey = `${widgetId}:${minute}`;
    const issued = issuanceWindows.get(issuanceKey) ?? 0;
    if (issued >= LICENSE_PASS_MAX_ISSUANCES_PER_WINDOW) throw invalid("LICENSE_PASS_RATE_LIMITED", 429);
    issuanceWindows.set(issuanceKey, issued + 1);
  }

  async function readAllocation(reservationId) {
    return typeof store.readAllocation === "function" ? store.readAllocation(reservationId) : null;
  }

  async function updateAllocation({ tenantId, reservationId, state, reason, updatedAt, metadata = {} }) {
    if (typeof store.updateAllocation !== "function") return false;
    return store.updateAllocation({ tenantId, reservationId, state, reason, updatedAt, ...metadata });
  }

  async function activateReservation({ session, tenantId, reservationId, publicResponse = false, requestOrigin = null, presentedTokenHash = null }) {
    let reservation = await store.readReservationById(reservationId);
    if (!reservation || reservation.tenantId !== tenantId) throw invalid("LICENSE_PASS_PASS_NOT_FOUND", 404);
    const at = stamp();
    await store.expireReservations(at);
    reservation = await store.readReservationById(reservationId);
    if (!reservation) throw invalid("LICENSE_PASS_PASS_NOT_ACTIVE", 409);
    const allocation = await readAllocation(reservationId);
    if (reservation.state === "assigned") {
      try { await store.assignPoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: at }); } catch { /* safe readback remains authoritative */ }
      const settled = await store.readReservationById(reservationId);
      const operation = await readAllocation(reservationId);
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
    if (reservation.state !== "reserved") {
      // Expiry can settle a stale in-flight activation as released while its
      // provider result remains ambiguous. Preserve the caller's idempotency
      // key so the visitor retries the same reservation instead of rotating
      // into a second admission while the pass still has budget.
      if (allocation?.state === "ambiguous") throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      throw invalid("LICENSE_PASS_PASS_NOT_ACTIVE", 409);
    }
    const jobs = await store.listJobs(tenantId, { limit: LICENSE_PASS_MAX_ACTIVITY });
    const job = jobs.find((candidate) => candidate.reservationId === reservationId) ?? null;
    const gate = effectiveWriteGate();
    const refusal = gate?.enabled === true && typeof request === "function" && typeof readOwnedLicenses === "function" ? null : gate?.enabled === true ? "TRANSPORT_UNAVAILABLE" : gate?.reason ?? "WRITE_NOT_APPROVED";
    if (env.NODE_ENV === "production" && store.durable !== true) throw invalid("LICENSE_PASS_DURABLE_STORE_REQUIRED", 503);
    if (refusal !== null) {
      if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason: refusal, updatedAt: at });
      await updateAllocation({ tenantId, reservationId, state: "failed_safe", reason: refusal, updatedAt: at });
      record({ eventType: "license_pass_generation_refused", accountId: tenantId, metadata: { reason: refusal } });
      throw invalid("LICENSE_PASS_GENERATION_DISABLED", 503);
    }

    const config = await currentConfig(tenantId, reservation.widgetId);
    assertPassPilot(config, env, now());
    assertCap1PilotLicense(env, [reservation.licenseId], now());
    if (config.policyVersion !== 2 || config.state !== "open" || (config.passExpiresAt && Date.parse(config.passExpiresAt) <= now())) throw invalid("LICENSE_PASS_POLICY_REQUIRED", 403);
    if (publicResponse) {
      assertPassPolicy(config, { origin: requestOrigin, now: now() });
      if (!timingSafeHexEqual(config.tokenHash, presentedTokenHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
    }
    const terms = resolveLicensePassTerms({ requested: reservation.termsSnapshot ?? (config ? {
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
    if (!await store.renewReservation({ reservationId, expectedExpiresAt: reservation.expiresAt, expiresAt: activationExpiresAt, updatedAt: activationStartedAt })) {
      const current = await store.readReservationById(reservationId);
      if (current?.state !== "reserved") throw invalid("LICENSE_PASS_PASS_NOT_ACTIVE", 409);
      throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
    }
    reservation = await store.readReservationById(reservationId);
    if (!reservation || reservation.state !== "reserved" || reservation.updatedAt !== activationStartedAt) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);

    let targetRows;
    try {
      targetRows = await readOwnedLicenses(session, [reservation.licenseId]);
    } catch {
      targetRows = null;
    }
    const target = Array.isArray(targetRows) ? targetRows.find((row) => row?.id === reservation.licenseId) ?? null : null;
    if (!target) {
      // Missing or unreadable ownership cannot certify this target as usable.
      // Retire it atomically until a fresh owner re-add, rather than repeatedly
      // admitting the same unverified row ahead of healthy siblings.
      const reason = "TARGET_READ_UNAVAILABLE";
      await store.retirePoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: activationStartedAt });
      await store.updateReservation({ reservationId, state: "released", leaseCode: null, updatedAt: activationStartedAt });
      await updateAllocation({ tenantId, reservationId, state: "failed_safe", reason, updatedAt: activationStartedAt });
      if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason, updatedAt: activationStartedAt });
      throw invalid("LICENSE_PASS_TARGET_READ_UNAVAILABLE", 503);
    }

    let outcome;
    try {
      if (!evaluateLicensePassEligibility({ licenseId: reservation.licenseId, row: target, ownerWalletAddress: session?.walletAddress }).eligible || (config.policyVersion === 2 && (target.flagged !== false || target.inTransit !== false))) throw invalid("LICENSE_PASS_TARGET_NOT_ELIGIBLE", 409);
      const guardedRequest = async (path, options) => {
        assertCap1PilotLicense(env, [reservation.licenseId], now());
        const latest = await currentConfig(tenantId, reservation.widgetId);
        assertPassPilot(latest, env, now());
        if (latest.policyVersion !== 2 || latest.state !== "open" || latest.hardLimit < 1 || !latest.allowedOrigins?.length || (latest.passExpiresAt && Date.parse(latest.passExpiresAt) <= now())) throw invalid("LICENSE_PASS_POLICY_REQUIRED", 403);
        if (publicResponse) {
          assertPassPolicy(latest, { origin: requestOrigin, now: now() });
          if (!timingSafeHexEqual(latest.tokenHash, presentedTokenHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
        }
        if (effectiveWriteGate()?.enabled !== true) throw invalid("LICENSE_PASS_GENERATION_DISABLED", 503);
        // This must be the final awaited check: configuration reads can suspend.
        // A command already dispatched at quarantine may still finish; recovery
        // never creates and keeps an unconfirmed readback quarantined.
        const active = await store.readReservationById(reservationId);
        if (active?.state !== "reserved" || active.updatedAt !== activationStartedAt) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
        return request(path, options);
      };
      if (!publicResponse && typeof readLeaseCode !== "function") {
        // Compatibility for the pre-PR15 owner-only test seam. The public
        // dispenser never enters this branch; its readback must be the verified
        // code-bearing `get_lease_id_by_license` adapter.
        const legacy = await writeLicensePassLease({
          session,
          selection: { licenseId: reservation.licenseId, ...terms },
          request: guardedRequest,
          readback: async ({ licenseId, session: readSession }) => {
            const rows = await readOwnedLicenses(readSession, [licenseId]);
            return Array.isArray(rows) ? rows.find((candidate) => candidate?.id === licenseId) ?? null : null;
          },
          enabled: true,
          settingsCommand,
          command,
          now,
        });
        if (legacy.state !== "verified" || typeof legacy.leaseId !== "string" || !legacy.leaseId) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
        outcome = { code: legacy.leaseId, startAt: null, endAt: null, sharePercentage: terms.sharePercentage, minUptimePercentage: terms.minUptimePercentage, issuedAt: legacy.checkedAt };
      } else {
        outcome = await issueLeaseCode({
          session,
          ownerWalletAddress: session.walletAddress,
          // Ownership must be explicit in the fresh provider row. The
          // session-derived wallet is the comparison value, never a fallback
          // that can turn a missing provider binding into an owned target.
          row: target,
          selection: { licenseId: reservation.licenseId, ...terms },
          request: guardedRequest,
          readback: async ({ licenseId, session: readSession }) => {
            if (typeof readLeaseCode === "function") return readLeaseCode(readSession, licenseId);
            const rows = await readOwnedLicenses(readSession, [licenseId]);
            const row = Array.isArray(rows) ? rows.find((candidate) => candidate?.id === licenseId) ?? null : null;
            return row?.leaseCode ? row : null;
          },
          enabled: true,
          settingsCommand,
          command,
          now,
        });
      }
    } catch (error) {
      const ambiguous = ["LICENSE_PASS_GENERATION_UNCONFIRMED", "LEASE_CODE_GENERATION_UNCONFIRMED", "LEASE_CODE_READBACK_FAILED", "LEASE_CODE_READBACK_INVALID", "LEASE_CODE_READBACK_MISMATCH"].includes(error?.code);
      const targetIneligible = error?.code === "LICENSE_PASS_TARGET_NOT_ELIGIBLE";
      const reason = targetIneligible ? "TARGET_NOT_ELIGIBLE" : ambiguous
        ? (!publicResponse && error?.code === "LICENSE_PASS_GENERATION_UNCONFIRMED" ? "READBACK_NOT_CONFIRMED" : "PROVIDER_OUTCOME_AMBIGUOUS")
        : (error?.code === "LEASE_CODE_SETTINGS_WRITE_FAILED" ? "SETTINGS_WRITE_FAILED" : "PROVIDER_CREATE_REFUSED");
      if (ambiguous || targetIneligible) await store.retirePoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: activationStartedAt });
      else await store.releasePoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: activationStartedAt });
      await store.updateReservation({ reservationId, state: "released", leaseCode: null, updatedAt: activationStartedAt });
      await updateAllocation({ tenantId, reservationId, state: ambiguous ? "ambiguous" : "failed_safe", reason, updatedAt: activationStartedAt });
      if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason, updatedAt: activationStartedAt });
      record({ eventType: "license_pass_generation_refused", accountId: tenantId, metadata: { reason } });
      throw invalid(ambiguous ? "LICENSE_PASS_GENERATION_UNCONFIRMED" : "LICENSE_PASS_GENERATION_FAILED", 502);
    }

    let settled = false;
    try {
      settled = await store.assignReservation({ tenantId, entryId: reservation.entryId, reservationId, leaseCode: outcome.code, updatedAt: activationStartedAt, leaseStartAt: outcome.startAt, leaseEndAt: outcome.endAt, sharePercentage: outcome.sharePercentage, minUptimePercentage: outcome.minUptimePercentage });
    } catch { /* provider success without local settlement is not a public success */ }
    if (!settled) {
      await store.retirePoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: activationStartedAt }).catch(() => {});
      await updateAllocation({ tenantId, reservationId, state: "ambiguous", reason: "LOCAL_SETTLEMENT_FAILED", updatedAt: activationStartedAt });
      if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason: "LOCAL_SETTLEMENT_FAILED", updatedAt: activationStartedAt });
      throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
    }
    if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "completed", reason: "READBACK_CONFIRMED", updatedAt: activationStartedAt });
    await updateAllocation({ tenantId, reservationId, state: "issued", reason: "READBACK_CONFIRMED", updatedAt: activationStartedAt, metadata: { leaseStartAt: outcome.startAt, leaseEndAt: outcome.endAt, sharePercentage: outcome.sharePercentage, minUptimePercentage: outcome.minUptimePercentage } });
    record({ eventType: "license_pass_generation_completed", accountId: tenantId, metadata: { state: "issued" } });
    const assigned = await store.readReservationById(reservationId);
    const operation = await readAllocation(reservationId);
    if (!assigned || assigned.state !== "assigned" || typeof assigned.leaseCode !== "string" || assigned.leaseCode.length === 0) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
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
    if (!config || config.tokenHash === null || !timingSafeHexEqual(hash, config.tokenHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
    return config.widgetId;
  }

  /**
   * Owner reads: the widget, its pool, and the terms a pass would be created
   * under. No token, no hash, and no visitor key is part of any of it.
   */
  async function ownerListData(tenantId, widgetId = null) {
    const definitions = await store.listDefinitions(tenantId);
    const legacy = await store.readConfig(tenantId);
    const rows = [...definitions];
    if (legacy && !rows.some(row => row.widgetId === legacy.widgetId)) rows.push(legacy);
    return { ...(await ownerData(tenantId, widgetId)), passes: rows.map(row => ({ ...configView(row, { origin, widgetScriptPath }), ...shareView(row.sharePercentage ?? 50) })) };
  }
  const feature = {
    async ownerList(context, widgetId = null) {
      const { tenantId } = await requireSession(context);
      return { data: await ownerListData(tenantId, widgetId) };
    },
    async ownerPassUpdate(context, body) {
      const { tenantId } = await requireSession(context);
      if (body?.tenantId !== undefined || body?.owner !== undefined) throw invalid();
      const creating = body?.action === "create";
      if (!creating) assertPattern(body?.widgetId, WIDGET_ID, "LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      const result = await feature.ownerUpdate(context, { ...body, action: creating ? "save" : body.action }, { multiPass: true, creating, widgetId: body?.widgetId });
      return { data: { ...(await ownerListData(tenantId, result.data.widget.widgetId)), token: result.data.token ?? null, poolResult: result.data.poolResult, rejected: result.data.rejected } };
    },
    async ownerConfig(context) {
      const { tenantId } = await requireSession(context);
      return { data: await ownerData(tenantId) };
    },

    /**
     * The owner's one write surface. `publish` mints a new token and opens the
     * widget in one step, because that is the action a person actually takes;
     * `close` leaves the token in place so reopening does not require handing
     * the snippet to the tenant again.
     */
    async ownerUpdate(context, body, { multiPass = false, creating = false, widgetId = null } = {}) {
      const { session, tenantId } = await requireSession(context);
      const action = assertPattern(body?.action, /^[a-z-]{3,16}$/);
      if (!LICENSE_PASS_ACTIONS.includes(action)) throw invalid("LICENSE_PASS_ACTION_INVALID");
      // A scoped stop remains possible after the activation window ends.
      assertCap1PilotOwner(env, tenantId, now(), { allowExpired: action === "close" });
      const at = stamp();
      let config = creating ? null : await currentConfig(tenantId, widgetId);
      const useDefinition = multiPass || config?.policyVersion === 2;
      if (config?.policyVersion === 2 && (!Number.isSafeInteger(body?.expectedRevision) || body.expectedRevision !== config.revision)) throw invalid("LICENSE_PASS_EDIT_CONFLICT", 409);
      const expectedRevision = config?.policyVersion === 2 ? config.revision : 0;
      const writeConfig = async (next) => {
        assertCap1PilotPolicy(env, next, { issuing: false, now: now(), allowExpired: action === "close" });
        if (useDefinition) {
          if (!await store.writeDefinition(next, expectedRevision)) throw invalid("LICENSE_PASS_EDIT_CONFLICT", 409);
        } else await store.writeConfig(next);
      };
      let widgetToken = null;

      if (action === "save" || action === "publish") {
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
          widgetToken = createLicensePassToken();
          config = { ...config, tokenHash: await hashLicensePassToken(widgetToken), tokenIssuedAt: at, state: useDefinition ? config.state : "open", updatedAt: at };
        }
        await writeConfig(config);
      } else if (action === "open" || action === "close") {
        if (!config) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
        if (action === "open" && config.tokenHash === null) throw invalid("LICENSE_PASS_TOKEN_REQUIRED", 409);
        config = { ...config, state: action === "open" ? "open" : "closed", updatedAt: at };
        await writeConfig(config);
      } else if (action === "add-pool") {
        if (!config) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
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
          if (!eligibility.eligible) {
            rejected.push({ licenseId, reason: eligibility.reason });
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
     * One read-only reconciliation for an ambiguous allocation. A confirmed
     * provider lease moves the local operation to `issued`; a null/invalid
     * readback deliberately stays ambiguous because PR #15 did not verify the
     * provider's no-lease response semantics.
     */
    async ownerReconcile(context, body) {
      const { tenantId } = await requireSession(context);
      // Reconciliation reads the already selected provider lease; it never
      // repeats issuance and must remain available after the pilot expires.
      assertCap1PilotOwner(env, tenantId, now(), { allowExpired: true });
      const reservationId = assertPattern(body?.reservationId, ID, "LICENSE_PASS_PASS_NOT_FOUND", 404);
      let allocation = await readAllocation(reservationId);
      let reservation = await store.readReservationById(reservationId);
      if (!allocation || !reservation || reservation.tenantId !== tenantId) throw invalid("LICENSE_PASS_PASS_NOT_FOUND", 404);
      assertCap1PilotLicense(env, [reservation.licenseId], now(), { allowExpired: true });
      assertCap1PilotPolicy(env, await currentConfig(tenantId, reservation.widgetId), { issuing: false, now: now(), allowExpired: true });
      if (allocation.state === "reserved" && reservation.state === "reserved") {
        const at = stamp();
        const cutoff = new Date(now() - LICENSE_PASS_ACTIVATION_GRACE_MS).toISOString();
        if (!(reservation.updatedAt > reservation.createdAt) || reservation.updatedAt > cutoff) throw invalid("LICENSE_PASS_RECONCILE_NOT_REQUIRED", 409);
        if (typeof store.quarantineInterruptedReservation !== "function") throw invalid("LICENSE_PASS_RECONCILE_UNAVAILABLE", 503);
        await store.quarantineInterruptedReservation({ tenantId, reservationId, expectedUpdatedAt: reservation.updatedAt, staleBefore: cutoff, updatedAt: at });
        reservation = await store.readReservationById(reservationId);
        allocation = await readAllocation(reservationId);
      }
      // A concurrent completion or reconciliation may have already settled it.
      if (reservation?.state === "assigned" && allocation?.state === "issued") return { data: { reservationId, state: "issued", reconciledAt: allocation.reconciledAt ?? allocation.updatedAt } };
      if (allocation?.state !== "ambiguous" || reservation?.state !== "released") throw invalid("LICENSE_PASS_RECONCILE_NOT_REQUIRED", 409);
      if (typeof providerSessionForTenant !== "function" || typeof readLeaseCode !== "function") throw invalid("LICENSE_PASS_RECONCILE_UNAVAILABLE", 503);
      const session = await providerSessionForTenant(tenantId);
      if (session?.tenantId !== tenantId) throw invalid("LICENSE_PASS_SESSION_INVALID", 401);
      let lease;
      try { lease = await readLeaseCode(session, reservation.licenseId); } catch { throw invalid("LICENSE_PASS_RECONCILE_UNAVAILABLE", 503); }
      const at = stamp();
      if (lease && reservation.termsSnapshot && (lease.licenseId !== reservation.licenseId || lease.sharePercentage !== reservation.termsSnapshot.sharePercentage || lease.minUptimePercentage !== reservation.termsSnapshot.minUptimePercentage || !Number.isFinite(Date.parse(lease.startAt)) || !Number.isFinite(Date.parse(lease.endAt)) || Date.parse(lease.endAt) <= Date.parse(lease.startAt))) throw invalid("LICENSE_PASS_RECONCILE_MISMATCH", 502);
      if (lease && typeof lease.leaseCode === "string" && lease.leaseCode.length > 0) {
        const settled = typeof store.reconcileReservation === "function"
          ? await store.reconcileReservation({ tenantId, entryId: reservation.entryId, reservationId, leaseCode: lease.leaseCode, updatedAt: at, leaseStartAt: lease.startAt, leaseEndAt: lease.endAt, sharePercentage: lease.sharePercentage, minUptimePercentage: lease.minUptimePercentage })
          : false;
        const settledReservation = await store.readReservationById(reservationId);
        const settledAllocation = await readAllocation(reservationId);
        const readbackSettled = settledReservation?.tenantId === tenantId
          && settledReservation.state === "assigned"
          && typeof settledReservation.leaseCode === "string"
          && settledReservation.leaseCode.length > 0
          && settledAllocation?.state === "issued";
        if (settled || readbackSettled) {
          return {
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
        if (settledAllocation?.state !== "issued") {
          // Never label an active provider lease as locally issued unless the
          // encrypted reservation, pool row, and allocation all settle together.
          await updateAllocation({ tenantId, reservationId, state: "ambiguous", reason: "RECONCILE_LOCAL_SETTLEMENT_REQUIRED", updatedAt: at, reconciledAt: at });
        }
        return { data: { reservationId, state: "ambiguous", reconciledAt: at } };
      }
      let settledAllocation = await readAllocation(reservationId);
      if (settledAllocation?.state !== "issued") {
        await updateAllocation({ tenantId, reservationId, state: "ambiguous", reason: "RECONCILE_NO_CONFIRMED_LEASE", updatedAt: at, reconciledAt: at });
        settledAllocation = await readAllocation(reservationId);
      }
      if (settledAllocation?.state === "issued") {
        return { data: { reservationId, state: "issued", reconciledAt: settledAllocation.reconciledAt ?? at, leaseStartsAt: settledAllocation.leaseStartAt ?? null, leaseEndsAt: settledAllocation.leaseEndAt ?? null, ...shareView(settledAllocation.sharePercentage), minimumUptimePercentage: settledAllocation.minUptimePercentage ?? null } };
      }
      return { data: { reservationId, state: "ambiguous", reconciledAt: at } };
    },

    /**
     * One provider write, one authoritative code readback, and no retry. The
     * same helper serves the legacy owner action and the public Request License
     * path; only the public path receives the bearer code in its response.
     */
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
      const admissions = config.policyVersion === 2 ? await store.countAdmissions(config.tenantId, config.widgetId) : 0;
      const remaining = config.policyVersion === 2 ? Math.max(0, config.hardLimit - admissions) : counts.available;
      let policyAvailable = false;
      try { assertPassPolicy(config, { origin: requestOrigin, now: now() }); policyAvailable = true; } catch { /* metadata stays readable when this origin cannot request a pass */ }
      let pilotAvailable = false;
      try { assertPassPilot(config, env, now()); pilotAvailable = true; } catch { /* no public admission without the exact pilot */ }
      return {
        data: {
          widgetId: config.widgetId,
          name: config.name,
          terms: config.terms,
          state: config.state,
          available: effectiveWriteGate()?.enabled === true && pilotAvailable && config.state === "open" && policyAvailable && remaining > 0 && counts.available > 0,
          availableCount: config.policyVersion === 2 ? policyAvailable ? Math.min(counts.available, remaining) : 0 : counts.available,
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
    async claim(body, { origin: requestOrigin, requirePolicy = false, clientKey = "anonymous" } = {}) {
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
      if (!timingSafeHexEqual(presented, config.tokenHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
      if (config.state !== "open") throw invalid("LICENSE_PASS_WIDGET_CLOSED", 403);
      if (config.policyVersion === 2) { assertPassPilot(config, env, now()); assertPassPolicy(config, { origin: requestOrigin, now: now() }); }
      const claimHash = await hashLicensePassToken(requestKey);
      const gate = effectiveWriteGate();
      const replay = await store.readReservationByClaim({ widgetId, claimHash });
      if (replay) {
        // A replay is not an error and does not consume anything. The gate
        // reason is reported the same way it would be on the first answer.
        return { data: reservationView(replay, { nowMs: now(), replayed: true, generation: replay.state === "assigned" ? "completed" : "queued", generationReason: gate.reason }) };
      }

      const at = stamp();
      await store.expireReservations(at);
      const tenantId = config.tenantId;
      const reservationId = createId("lpr");
      const expiresAt = new Date(now() + LICENSE_PASS_RESERVATION_TTL_MS).toISOString();
      const reservationSeed = {
        tenantId,
        reservationId,
        widgetId,
        claimHash,
        ...(config.policyVersion === 2 ? { policyVersion: 2, configRevision: config.revision, tokenHash: config.tokenHash, termsSnapshot: validatedPassTerms(config) } : {}),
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
      const claimed = await store.claimReservation({ reservation: reservationSeed, job: jobSeed });
      if (!claimed.reserved || !claimed.entry) {
        if (claimed.existing) return { data: reservationView(claimed.existing, { nowMs: now(), replayed: true, generation: claimed.existing.state === "assigned" ? "completed" : "queued", generationReason: gate.reason }) };
        if (config.policyVersion === 2 && await store.countAdmissions(tenantId, widgetId) >= config.hardLimit) throw invalid("LICENSE_PASS_LIMIT_REACHED", 409);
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
      if (env.NODEHUB_LICENSE_PASS_CAP1_PILOT !== "1") return null;
      const pilot = cap1PilotProfile(env, now(), { allowExpired: true });
      if (!pilot?.widgetId) return null;
      if (env.NODE_ENV === "production" && store.durable !== true) throw invalid("LICENSE_PASS_DURABLE_STORE_REQUIRED", 503);
      const widgetId = await resolveRequestWidgetId(body);
      const config = await store.readConfigByWidget(widgetId);
      assertCap1PilotPolicy(env, config, { issuing: false, now: now(), allowExpired: true });
      if (requestOrigin !== CAP1_PILOT_ORIGIN) throw invalid("LICENSE_PASS_DOMAIN_NOT_ALLOWED", 403);
      const tokenHash = await hashLicensePassToken(body.token);
      if (!timingSafeHexEqual(tokenHash, config.tokenHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
      const key = assertPattern(body?.requestKey, REQUEST_KEY, "LICENSE_PASS_REQUEST_KEY_REQUIRED", 400);
      const reservation = await store.readReservationByClaim({ widgetId, claimHash: await hashLicensePassToken(key) });
      if (!reservation) return null;
      if (reservation.tenantId !== config.tenantId || reservation.widgetId !== config.widgetId) throw invalid("LICENSE_PASS_SESSION_INVALID", 401);
      assertCap1PilotLicense(env, [reservation.licenseId], now(), { allowExpired: true });
      const allocation = await readAllocation(reservation.reservationId);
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
      // This is a pure durable read: no reservation expiry, pool repair,
      // provider session lookup, rate-counter write or second issuance.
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

    async request(body, { clientKey = "anonymous", origin: requestOrigin } = {}) {
      const recovered = await feature.recoverAssignedRequest(body, { origin: requestOrigin });
      if (recovered) return recovered;
      const gate = effectiveWriteGate();
      // New admission checks the kill switch before any rate-counter or
      // reservation work. The cap-one recovery above only reads settled data.
      if (gate?.enabled !== true) throw invalid("LICENSE_PASS_GENERATION_DISABLED", 503);
      if (env.NODE_ENV === "production" && store.durable !== true) throw invalid("LICENSE_PASS_DURABLE_STORE_REQUIRED", 503);
      const widgetId = await resolveRequestWidgetId(body);
      const policy = await store.readConfigByWidget(widgetId);
      if (!policy) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      assertPassPilot(policy, env, now());
      assertPassPolicy(policy, { origin: requestOrigin, now: now() });
      await checkRequestRate({ widgetId, clientKey });
      const claim = await feature.claim({ ...body, widgetId }, { origin: requestOrigin });
      const passId = claim?.data?.passId;
      if (typeof passId !== "string" || !passId) throw invalid("LICENSE_PASS_REQUEST_FAILED", 502);
      const reservation = await store.readReservationById(passId);
      if (!reservation) throw invalid("LICENSE_PASS_REQUEST_FAILED", 502);
      const config = await store.readConfigByWidget(widgetId);
      if (!config || config.state !== "open") throw invalid("LICENSE_PASS_WIDGET_CLOSED", 403);
      const currentHash = await hashLicensePassToken(body.token);
      if (!timingSafeHexEqual(currentHash, config.tokenHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
      if (reservation.widgetId !== config.widgetId || reservation.tenantId !== config.tenantId) throw invalid("LICENSE_PASS_SESSION_INVALID", 401);
      if (reservation.state === "assigned") return activateReservation({ session: null, tenantId: config.tenantId, reservationId: passId, publicResponse: true, requestOrigin, presentedTokenHash: currentHash });
      if (reservation.state !== "reserved") {
        const allocation = await readAllocation(passId);
        // A terminal/released reservation is an idempotent record of an earlier
        // outcome. Never turn a replay into another provider-session lookup or
        // a second issuance attempt; ambiguous rows remain quarantined for the
        // owner-only reconciliation flow.
        if (allocation?.state === "ambiguous") throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
        throw invalid("LICENSE_PASS_PASS_NOT_ACTIVE", 409);
      }
      if (typeof providerSessionForTenant !== "function") throw invalid("PROVIDER_SESSION_UNAVAILABLE", 503);
      let providerSession;
      try { providerSession = await providerSessionForTenant(config.tenantId); } catch {
        const at = stamp();
        let released = false;
        try {
          released = await store.releaseUnstartedReservation({ tenantId: config.tenantId, entryId: reservation.entryId, reservationId: passId, reason: "PROVIDER_SESSION_UNAVAILABLE", updatedAt: at });
        } catch { /* inspect the durable reservation before choosing a retry key */ }
        if (released) throw invalid("PROVIDER_SESSION_UNAVAILABLE", 503);

        // A duplicate may lose the cleanup CAS because another same-key
        // request already started activation or settled the lease. Only tell
        // the visitor to use a fresh key when storage confirms the old
        // reservation was safely released before any provider write.
        let current = null;
        let allocation = null;
        try {
          current = await store.readReservationById(passId);
          allocation = await readAllocation(passId);
        } catch { /* an unreadable outcome must preserve the original key */ }
        if (current?.state === "assigned") {
          return activateReservation({ session: null, tenantId: config.tenantId, reservationId: passId, publicResponse: true, requestOrigin, presentedTokenHash: currentHash });
        }
        if (current?.state === "released" && allocation?.state === "failed_safe") throw invalid("PROVIDER_SESSION_UNAVAILABLE", 503);
        throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      }
      if (providerSession?.tenantId !== config.tenantId) throw invalid("LICENSE_PASS_SESSION_INVALID", 401);
      try {
        return await activateReservation({ session: providerSession, tenantId: config.tenantId, reservationId: passId, publicResponse: true, requestOrigin, presentedTokenHash: currentHash });
      } catch (error) {
        if (error?.code === "LICENSE_PASS_GENERATION_DISABLED" || error?.code === "PROVIDER_SESSION_UNAVAILABLE") throw error;
        throw error;
      }
    },

    /**
     * The visitor reading their own pass. The pass id says which one; the
     * request key proves it is theirs, and it is compared as a hash.
     */
    async readPass(passId, claimKey) {
      const id = assertPattern(passId, ID, "LICENSE_PASS_PASS_NOT_FOUND", 404);
      const key = assertPattern(claimKey, REQUEST_KEY, "LICENSE_PASS_PASS_TOKEN_INVALID", 401);
      const reservation = await store.readReservationById(id);
      if (!reservation) throw invalid("LICENSE_PASS_PASS_NOT_FOUND", 404);
      const presented = await hashLicensePassToken(key);
      if (!timingSafeHexEqual(presented, reservation.claimHash)) throw invalid("LICENSE_PASS_PASS_TOKEN_INVALID", 401);
      const gate = effectiveWriteGate();
      const state = effectiveState(reservation, now());
      return { data: reservationView(reservation, { nowMs: now(), replayed: false, generation: state === "assigned" ? "completed" : state === "reserved" ? "queued" : "refused", generationReason: state === "assigned" ? "READBACK_CONFIRMED" : gate.reason }) };
    },
  };
  return Object.freeze(feature);
}
