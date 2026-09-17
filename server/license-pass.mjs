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
  licensePassWriteGate,
  resolveLicensePassTerms,
  writeLicensePassLease,
} from "./license-pass-provider.mjs";
import { LICENSE_PASS_WIDGET_SCRIPT_PATH } from "./license-pass-widget.mjs";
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

export const LICENSE_PASS_CONFIG_ROUTE = "/api/license-pass/config";
export const LICENSE_PASS_ACTIVITY_ROUTE = "/api/license-pass/activity";
export const LICENSE_PASS_ACTIVATE_ROUTE = "/api/license-pass/activate";
export const LICENSE_PASS_CLAIM_ROUTE = "/api/public/license-pass/claim";
export const LICENSE_PASS_WIDGET_ROUTE_PREFIX = "/api/public/license-pass/widget/";
export const LICENSE_PASS_PASS_ROUTE_PREFIX = "/api/public/license-pass/pass/";

/**
 * Every path this feature answers. `server/route-registry.mjs` re-exports this
 * as the local-route inventory, so the audited set of paths NodeHub serves from
 * its own storage is one list rather than two that can drift.
 */
export const LICENSE_PASS_ROUTE_INVENTORY = Object.freeze({
  [LICENSE_PASS_WIDGET_SCRIPT_PATH]: Object.freeze({ method: "GET", scope: "public", readOnly: true, head: true }),
  [LICENSE_PASS_CONFIG_ROUTE]: Object.freeze({ methods: Object.freeze(["GET", "POST"]), scope: "owner", readOnly: false }),
  [LICENSE_PASS_ACTIVITY_ROUTE]: Object.freeze({ method: "GET", scope: "owner", readOnly: true }),
  [LICENSE_PASS_ACTIVATE_ROUTE]: Object.freeze({ method: "POST", scope: "owner", readOnly: false }),
  [LICENSE_PASS_WIDGET_ROUTE_PREFIX]: Object.freeze({ method: "GET", scope: "public", readOnly: true, dynamic: true }),
  [LICENSE_PASS_PASS_ROUTE_PREFIX]: Object.freeze({ method: "GET", scope: "public", readOnly: true, dynamic: true }),
  [LICENSE_PASS_CLAIM_ROUTE]: Object.freeze({ method: "POST", scope: "public", readOnly: false }),
});

export const LICENSE_PASS_ACTIONS = Object.freeze(["save", "publish", "open", "close", "add-pool", "remove-pool"]);
export const LICENSE_PASS_JOB_KIND_PROVIDER_GENERATION = "provider_generation";
export const LICENSE_PASS_MAX_POOL_BATCH = 25;
export const LICENSE_PASS_MAX_ACTIVITY = 100;
export const LICENSE_PASS_DEFAULT_ACTIVITY = 25;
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
 * The pass as the visitor, or the owner looking at their own activity, sees it.
 * Deliberately an explicit shape rather than the stored record: no tenant, no
 * claim hash, no entry id. `state` is computed here as well as stored, because
 * a pass whose fifteen minutes have run out has to read as expired even when no
 * sweep has run yet.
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
function reservationView(reservation, { nowMs, replayed, generation, generationReason, includeLicenseId = false }) {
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
    leaseCode: state === "assigned" ? reservation.leaseCode : null,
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
  };
}

function ownerActivityView(reservation) {
  return {
    passId: reservation.reservationId,
    widgetId: reservation.widgetId,
    state: reservation.state,
    license: { id: reservation.licenseId, alias: reservation.alias ?? null },
    leaseCode: reservation.state === "assigned" ? reservation.leaseCode : null,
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
  const widgets = new Map();
  const pool = new Map();
  const reservations = new Map();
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
    async readConfig(tenantId) {
      return clone(configs.get(tenantId));
    },
    async readConfigByWidget(widgetId) {
      const tenantId = widgets.get(widgetId);
      return tenantId === undefined ? null : clone(configs.get(tenantId));
    },
    async writeConfig(config) {
      if (typeof config?.tenantId !== "string" || typeof config?.widgetId !== "string") throw new Error("LICENSE_PASS_STORAGE_INVALID");
      const previous = configs.get(config.tenantId);
      // The widget id is unique, so a rewrite that moved it would orphan the
      // anonymous lookup. The adapter refuses rather than silently retargeting.
      if (previous && previous.widgetId !== config.widgetId) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      if (widgets.has(config.widgetId) && widgets.get(config.widgetId) !== config.tenantId) throw new Error("LICENSE_PASS_STORAGE_INVALID");
      configs.set(config.tenantId, clone(config));
      widgets.set(config.widgetId, config.tenantId);
    },
    async listPool(tenantId) {
      return poolEntries(tenantId).map(clone);
    },
    async countPool(tenantId) {
      const counts = { available: 0, reserved: 0, assigned: 0, disabled: 0, total: 0 };
      for (const entry of pool.values()) {
        if (entry.tenantId !== tenantId) continue;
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
        } else if (existing.state === "disabled") {
          Object.assign(existing, { alias: entry.alias, leaseState: entry.leaseState, state: "available", reservationId: null, reservedUntil: null, updatedAt: entry.updatedAt });
          outcomes.push({ licenseId: entry.licenseId, entryId: existing.entryId, outcome: "revived" });
        } else if (existing.state === "available") {
          Object.assign(existing, { alias: entry.alias, leaseState: entry.leaseState, updatedAt: entry.updatedAt });
          outcomes.push({ licenseId: entry.licenseId, entryId: existing.entryId, outcome: "refreshed" });
        } else {
          outcomes.push({ licenseId: entry.licenseId, entryId: existing.entryId, outcome: "unchanged" });
        }
      }
      return outcomes;
    },
    async disablePoolEntry({ tenantId, entryId, updatedAt }) {
      const entry = pool.get(poolKey(tenantId, entryId));
      if (!entry || entry.state !== "available") return false;
      Object.assign(entry, { state: "disabled", reservationId: null, reservedUntil: null, updatedAt });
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
      const candidate = poolEntries(reservation.tenantId).find((entry) => entry.state === "available" && entry.leaseState === "not_leased");
      if (!candidate) return { reserved: false, entry: null, existing: null };
      const storedReservation = { ...clone(reservation), entryId: candidate.entryId, licenseId: candidate.licenseId, alias: candidate.alias ?? null };
      const storedJob = { ...clone(job), licenseId: candidate.licenseId };
      Object.assign(candidate, { state: "reserved", reservationId: reservation.reservationId, reservedUntil: reservation.expiresAt, updatedAt: reservation.updatedAt });
      reservations.set(reservation.reservationId, storedReservation);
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
    async assignReservation({ tenantId, entryId, reservationId, leaseCode, updatedAt }) {
      const record = reservations.get(reservationId);
      const entry = pool.get(poolKey(tenantId, entryId));
      if (!record || record.tenantId !== tenantId || record.entryId !== entryId || record.state !== "reserved" || !entry || entry.state !== "reserved" || entry.reservationId !== reservationId || typeof leaseCode !== "string" || leaseCode.length === 0) return false;
      Object.assign(record, { state: "assigned", leaseCode, updatedAt });
      Object.assign(entry, { state: "assigned", reservationId: null, reservedUntil: null, updatedAt });
      return true;
    },
    async insertReservation({ reservation, job }) {
      const existing = claims.get(claimKey(reservation.widgetId, reservation.claimHash));
      if (existing) return { inserted: false, existing: clone(reservations.get(existing)) };
      reservations.set(reservation.reservationId, clone(reservation));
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
    async listReservations(tenantId, { limit }) {
      return [...reservations.values()]
        .filter((record) => record.tenantId === tenantId)
        .sort((left, right) => (left.createdAt === right.createdAt ? right.reservationId.localeCompare(left.reservationId) : right.createdAt.localeCompare(left.createdAt)))
        .slice(0, limit)
        .map(clone);
    },
    async expireReservations(nowIso) {
      assertStamp(nowIso);
      let expired = 0;
      for (const record of [...reservations.values()].slice(0, LICENSE_PASS_MAX_EXPIRY_SWEEP)) {
        if (record.state !== "reserved" || record.expiresAt > nowIso) continue;
        record.state = "expired";
        record.updatedAt = nowIso;
        expired += 1;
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
    async listJobs(tenantId, { limit }) {
      return [...jobs.values()]
        .filter((job) => job.tenantId === tenantId)
        .sort((left, right) => (left.createdAt === right.createdAt ? right.jobId.localeCompare(left.jobId) : right.createdAt.localeCompare(left.createdAt)))
        .slice(0, limit)
        .map(clone);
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
  widgetScriptPath = LICENSE_PASS_WIDGET_SCRIPT_PATH,
  writeGate = licensePassWriteGate,
  settingsCommand = LICENSE_PASS_SETTINGS_COMMAND,
  command = LICENSE_PASS_CREATE_LEASE_COMMAND,
} = {}) {
  if (!store || typeof store.claimReservation !== "function" || typeof store.renewReservation !== "function" || typeof store.assignReservation !== "function") throw new Error("LICENSE_PASS_STORE_REQUIRED");
  if (!sessions || typeof sessions.requireSession !== "function") throw new Error("LICENSE_PASS_SESSIONS_REQUIRED");
  if (typeof writeGate !== "function") throw new Error("LICENSE_PASS_WRITE_GATE_REQUIRED");

  const stamp = () => new Date(now()).toISOString();
  const record = (event) => {
    // The audit boundary refuses an unknown event type, and a refused audit
    // write must never fail the claim it describes.
    try { auditLog?.record?.(event); } catch { /* observability only */ }
  };

  async function requireSession(context) {
    const session = await sessions.requireSession(context);
    return { session, tenantId: tenantOf(session) };
  }

  async function currentConfig(tenantId) {
    const config = await store.readConfig(tenantId);
    return config ?? null;
  }

  async function ownerData(tenantId) {
    const [config, counts] = await Promise.all([currentConfig(tenantId), store.countPool(tenantId)]);
    const gate = writeGate({ env });
    return {
      widget: configView(config, { origin, widgetScriptPath }),
      pool: counts,
      defaults: { ...LICENSE_PASS_DEFAULT_TERMS },
      termBounds: { sharePercentage: { ...LICENSE_PASS_TERM_BOUNDS.sharePercentage }, durationMonths: { ...LICENSE_PASS_TERM_BOUNDS.durationMonths }, minUptimePercentage: { ...LICENSE_PASS_TERM_BOUNDS.minUptimePercentage } },
      writeGate: { enabled: gate.enabled, reason: gate.reason },
      reservationTtlMs: LICENSE_PASS_RESERVATION_TTL_MS,
      actions: [...LICENSE_PASS_ACTIONS],
    };
  }

  /**
   * Owner reads: the widget, its pool, and the terms a pass would be created
   * under. No token, no hash, and no visitor key is part of any of it.
   */
  return Object.freeze({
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
    async ownerUpdate(context, body) {
      const { session, tenantId } = await requireSession(context);
      const action = assertPattern(body?.action, /^[a-z-]{3,16}$/);
      if (!LICENSE_PASS_ACTIONS.includes(action)) throw invalid("LICENSE_PASS_ACTION_INVALID");
      const at = stamp();
      let config = await currentConfig(tenantId);
      let widgetToken = null;

      if (action === "save" || action === "publish") {
        // `publish` is the action a person takes first, so it has to stand on
        // its own: no name in the body and no config yet falls back to a
        // renameable label rather than refusing the only step that matters.
        const name = assertPattern(body?.name ?? config?.name ?? "License pass", NAME, "LICENSE_PASS_NAME_INVALID");
        const terms = assertPattern(body?.terms ?? config?.terms ?? LICENSE_PASS_DEFAULT_TERMS_TEXT, TERMS, "LICENSE_PASS_TERMS_INVALID");
        config = config
          ? { ...config, name, terms, updatedAt: at }
          : { tenantId, widgetId: createId("lpw"), name, terms, state: "closed", tokenHash: null, tokenIssuedAt: null, createdAt: at, updatedAt: at };
        if (action === "publish") {
          widgetToken = createLicensePassToken();
          config = { ...config, tokenHash: await hashLicensePassToken(widgetToken), tokenIssuedAt: at, state: "open", updatedAt: at };
        }
        await store.writeConfig(config);
      } else if (action === "open" || action === "close") {
        if (!config) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
        if (action === "open" && config.tokenHash === null) throw invalid("LICENSE_PASS_TOKEN_REQUIRED", 409);
        config = { ...config, state: action === "open" ? "open" : "closed", updatedAt: at };
        await store.writeConfig(config);
      } else if (action === "add-pool") {
        if (!config) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
        if (typeof readOwnedLicenses !== "function") throw invalid("LICENSE_PASS_TARGET_READ_UNAVAILABLE", 503);
        const requested = Array.isArray(body?.licenseIds) ? body.licenseIds : null;
        if (!requested || requested.length === 0 || requested.length > LICENSE_PASS_MAX_POOL_BATCH) throw invalid("LICENSE_PASS_TARGET_INVALID");
        const licenseIds = [...new Set(requested.map((value) => assertPattern(value, LICENSE_ID, "LICENSE_PASS_TARGET_INVALID")))];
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
        record({ eventType: "license_pass_pool_updated", accountId: tenantId, metadata: { route: "add-pool", quantity: outcomes.filter((entry) => entry.outcome === "inserted" || entry.outcome === "revived").length } });
        return { data: { ...(await ownerData(tenantId)), poolResult: outcomes, rejected } };
      } else {
        if (!config) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
        const requested = Array.isArray(body?.entryIds) ? body.entryIds : null;
        if (!requested || requested.length === 0 || requested.length > LICENSE_PASS_MAX_POOL_BATCH) throw invalid("LICENSE_PASS_TARGET_INVALID");
        const entryIds = [...new Set(requested.map((value) => assertPattern(value, ID, "LICENSE_PASS_TARGET_INVALID")))];
        const removed = [];
        const refused = [];
        for (const entryId of entryIds) {
          const disabled = await store.disablePoolEntry({ tenantId, entryId, updatedAt: at });
          if (disabled) removed.push(entryId);
          else refused.push(entryId);
        }
        record({ eventType: "license_pass_pool_updated", accountId: tenantId, metadata: { route: "remove-pool", quantity: removed.length } });
        return { data: { ...(await ownerData(tenantId)), poolResult: { removed, refused } } };
      }

      const data = { ...(await ownerData(tenantId)), token: widgetToken };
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
      const [reservations, jobs] = await Promise.all([store.listReservations(tenantId, { limit }), store.listJobs(tenantId, { limit })]);
      return { data: { reservations: reservations.map(ownerActivityView), jobs: jobs.map(jobView) } };
    },

    /**
     * The single provider write. One attempt, one readback, and no retry: an
     * ambiguous result retires the license instead of creating a second lease.
     */
    async ownerActivate(context, body) {
      const { session, tenantId } = await requireSession(context);
      const reservationId = assertPattern(body?.reservationId, ID, "LICENSE_PASS_PASS_NOT_FOUND", 404);
      // Named `reservation`, not `record`: `record` is this module's audit
      // helper, and a local of that name would shadow it at the call below.
      let reservation = await store.readReservationById(reservationId);
      if (!reservation || reservation.tenantId !== tenantId) throw invalid("LICENSE_PASS_PASS_NOT_FOUND", 404);
      const at = stamp();
      // Reconcile this tenant's expiries before deciding: an activation that
      // arrives after the fifteen minutes must be told the pass expired rather
      // than writing a lease for a license another visitor may now hold.
      await store.expireReservations(at);
      reservation = await store.readReservationById(reservationId);
      const gate = writeGate({ env });
      if (reservation.state === "assigned") {
        // A prior local settlement may have assigned the reservation before a
        // response was lost. Heal a still-held pool row without touching the
        // provider, then return the already verified pass.
        try { await store.assignPoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: at }); } catch { /* readback below remains authoritative */ }
        return { data: reservationView(reservation, { nowMs: now(), replayed: false, generation: "completed", generationReason: "READBACK_CONFIRMED", includeLicenseId: true }) };
      }
      if (reservation.state !== "reserved") throw invalid("LICENSE_PASS_PASS_NOT_ACTIVE", 409);
      const jobs = await store.listJobs(tenantId, { limit: LICENSE_PASS_MAX_ACTIVITY });
      const job = jobs.find((candidate) => candidate.reservationId === reservationId) ?? null;
      const reason = gate.enabled ? (typeof request === "function" && typeof readOwnedLicenses === "function" ? null : "TRANSPORT_UNAVAILABLE") : gate.reason;
      if (reason !== null) {
        if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason, updatedAt: at });
        record({ eventType: "license_pass_generation_refused", accountId: tenantId, metadata: { reason } });
        // The reservation stays live: a policy refusal happens before any
        // attempt, so the pass is still claimable once the write is approved.
        throw invalid("LICENSE_PASS_GENERATION_DISABLED", 503);
      }

      // Claim expiry is a visitor-facing deadline, but activation can take the
      // bounded settings/create/readback sequence. Renew both durable rows with
      // a conditional write so an expiry sweep either wins before the provider
      // call or observes the extended deadline and leaves this pass alone.
      // `updatedAt > createdAt` while the reservation is still reserved is the
      // short-lived activation marker. It closes the gap between two owners
      // reading the same pass: the first caller renews with a compare-and-set,
      // and a later caller refuses while that marker is fresh instead of
      // starting a second provider write. The grace is longer than the
      // provider's bounded settings/create/readback sequence, so an in-flight
      // call cannot be mistaken for an abandoned one during normal operation;
      // a marker that is stale is retired rather than retried.
      const createdAtMs = Date.parse(reservation.createdAt);
      const updatedAtMs = Date.parse(reservation.updatedAt);
      const nowMs = now();
      if (updatedAtMs > createdAtMs) {
        if (nowMs - updatedAtMs < LICENSE_PASS_ACTIVATION_GRACE_MS) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
        // A process may have died after the provider boundary and before local
        // settlement. Once the bounded marker is stale, never retry the create:
        // retire the held license and close the reservation, preserving the
        // no-duplicate invariant even when the upstream outcome is unknown.
        const staleAt = stamp();
        const retired = await store.retirePoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: staleAt });
        if (retired) {
          const released = await store.updateReservation({ reservationId, state: "released", leaseCode: null, updatedAt: staleAt });
          if (released && job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason: "ACTIVATION_STALE", updatedAt: staleAt });
        }
        record({ eventType: "license_pass_generation_refused", accountId: tenantId, metadata: { reason: "ACTIVATION_STALE" } });
        throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      }
      const activationStartedAt = new Date(Math.max(nowMs, updatedAtMs + 1)).toISOString();
      const activationExpiresAt = new Date(Math.max(Date.parse(reservation.expiresAt), nowMs) + LICENSE_PASS_ACTIVATION_GRACE_MS).toISOString();
      const renewed = await store.renewReservation({ reservationId, expectedExpiresAt: reservation.expiresAt, expiresAt: activationExpiresAt, updatedAt: activationStartedAt });
      if (!renewed) {
        const current = await store.readReservationById(reservationId);
        if (current?.state !== "reserved") throw invalid("LICENSE_PASS_PASS_NOT_ACTIVE", 409);
        // A failed CAS means another activation or the expiry sweep won the
        // same reservation. Do not settle the queued job here: the winning
        // activation still owns it, and changing it would make that result look
        // refused to the owner.
        throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      }
      reservation = await store.readReservationById(reservationId);
      if (!reservation || reservation.state !== "reserved" || reservation.expiresAt !== activationExpiresAt || reservation.updatedAt !== activationStartedAt) {
        throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      }

      // The terms a pass is created under come from the provider contract's
      // observed fallback chain: per-license settings, then wallet settings, then
      // the portal's own literals. This lane captured neither settings read for
      // the widget flow, so the resolved source is the portal default and the job
      // records only that a pass was generated, not terms it never chose.
      const terms = resolveLicensePassTerms({});
      const outcome = await writeLicensePassLease({
        session,
        selection: { licenseId: reservation.licenseId, sharePercentage: terms.sharePercentage, durationMonths: terms.durationMonths, minUptimePercentage: terms.minUptimePercentage },
        request,
        readback: async ({ licenseId, session: readSession }) => {
          const rows = await readOwnedLicenses(readSession, [licenseId]);
          return Array.isArray(rows) ? rows.find((row) => row?.id === licenseId) ?? null : null;
        },
        enabled: true,
        settingsCommand,
        command,
        now,
      });

      if (outcome.state === "verified" && typeof outcome.leaseId === "string" && outcome.leaseId.length > 0) {
        let settled = false;
        try {
          settled = await store.assignReservation({ tenantId, entryId: reservation.entryId, reservationId, leaseCode: outcome.leaseId.slice(0, 256), updatedAt: activationStartedAt });
        } catch { /* a confirmed provider write without local settlement is not success */ }
        if (!settled) {
          try { await store.retirePoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: activationStartedAt }); } catch { /* preserve the fail-closed outcome */ }
          if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason: "LOCAL_SETTLEMENT_FAILED", updatedAt: activationStartedAt });
          record({ eventType: "license_pass_generation_refused", accountId: tenantId, metadata: { reason: "LOCAL_SETTLEMENT_FAILED" } });
          throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
        }
        if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "completed", reason: "READBACK_CONFIRMED", updatedAt: activationStartedAt });
        record({ eventType: "license_pass_generation_completed", accountId: tenantId, metadata: { state: "assigned" } });
        const assigned = await store.readReservationById(reservationId);
        return { data: reservationView(assigned, { nowMs: now(), replayed: false, generation: "completed", generationReason: "READBACK_CONFIRMED", includeLicenseId: true }) };
      }

      // Unconfirmed: the create may or may not have landed upstream, so the
      // pass closes, the license leaves the pool, and nothing here retries.
      // Retire first so a provider result that is ambiguous cannot leave the
      // pool row available while the reservation is being marked terminal. If
      // retirement fails, leave the reservation reserved for the expiry/recovery
      // path rather than claiming that the license is safely out of rotation.
      const retired = await store.retirePoolEntry({ tenantId, entryId: reservation.entryId, reservationId, updatedAt: activationStartedAt });
      if (!retired) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      const released = await store.updateReservation({ reservationId, state: "released", leaseCode: null, updatedAt: activationStartedAt });
      if (!released) throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
      if (job) await store.updateJob({ tenantId, jobId: job.jobId, status: "refused", reason: "READBACK_NOT_CONFIRMED", updatedAt: activationStartedAt });
      record({ eventType: "license_pass_generation_refused", accountId: tenantId, metadata: { reason: "READBACK_NOT_CONFIRMED" } });
      throw invalid("LICENSE_PASS_GENERATION_UNCONFIRMED", 502);
    },

    /**
     * The anonymous descriptor the widget renders from: the tenant's public
     * name and terms and whether anything is dispensible right now. Unknown and
     * unpublished widgets are one answer, so the endpoint is not an oracle for
     * which tenants are mid-setup.
     */
    async publicWidget(widgetId) {
      const id = assertPattern(widgetId, WIDGET_ID, "LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      const config = await store.readConfigByWidget(id);
      if (!config || config.tokenHash === null) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      const counts = await store.countPool(config.tenantId);
      return {
        data: {
          widgetId: config.widgetId,
          name: config.name,
          terms: config.terms,
          state: config.state,
          available: config.state === "open" && counts.available > 0,
          availableCount: counts.available,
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
    async claim(body) {
      const widgetId = assertPattern(body?.widgetId, WIDGET_ID, "LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      const token = assertPattern(body?.token, TOKEN, "LICENSE_PASS_TOKEN_INVALID", 401);
      const requestKey = assertPattern(body?.requestKey, REQUEST_KEY, "LICENSE_PASS_REQUEST_KEY_REQUIRED", 400);
      const config = await store.readConfigByWidget(widgetId);
      if (!config || config.tokenHash === null) throw invalid("LICENSE_PASS_WIDGET_NOT_FOUND", 404);
      const presented = await hashLicensePassToken(token);
      if (!timingSafeHexEqual(presented, config.tokenHash)) throw invalid("LICENSE_PASS_TOKEN_INVALID", 401);
      if (config.state !== "open") throw invalid("LICENSE_PASS_WIDGET_CLOSED", 403);
      const claimHash = await hashLicensePassToken(requestKey);
      const gate = writeGate({ env });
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
      const gate = writeGate({ env });
      const state = effectiveState(reservation, now());
      return { data: reservationView(reservation, { nowMs: now(), replayed: false, generation: state === "assigned" ? "completed" : state === "reserved" ? "queued" : "refused", generationReason: state === "assigned" ? "READBACK_CONFIRMED" : gate.reason }) };
    },
  });
}
