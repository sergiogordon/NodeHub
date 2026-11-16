/**
 * License Pass Widget: the provider contract for handing a requesting device
 * one usable, unassigned license lease.
 *
 * The lease-state vocabulary and term fallback chain were re-derived from the
 * shipped public portal bundle on 2026-09-17
 * (https://manage.unetwork.io/assets/index-BGqiL0r9.js). PR #15 additionally
 * verified one safe live generation through the portal: the two write bodies
 * and the selected-license code-bearing readback are now wrapped by the
 * narrow issueLeaseCode adapter below. The source-controlled approval constant
 * and explicit runtime opt-in still keep every provider write disabled by
 * default.
 */

import { ProviderError } from "./provider-http.mjs";

/**
 * Lease states the portal exposes as its `leaseState` filter. `leased` and
 * `awaiting_claim` are provider-supplied filter values; NodeHub derives the
 * other three from captured license-row booleans and never fabricates
 * `awaiting_claim` locally.
 */
export const LICENSE_LEASE_STATE = Object.freeze({
  NOT_LEASED: "not_leased",
  AWAITING_CLAIM: "awaiting_claim",
  LEASED: "leased",
  LEASED_NO_DEVICE: "leased_no_device",
  LEASED_DEVICE: "leased_device",
  UNKNOWN: "unknown",
});

export const LICENSE_LEASE_STATE_LABELS = Object.freeze({
  not_leased: "Not Leased",
  awaiting_claim: "Awaiting Claim",
  leased: "Leased",
  leased_no_device: "Leased, No Device",
  leased_device: "Leased, Device Bound",
});

/** Exact ordered options observed in the portal's Lease filter group. */
export const LICENSE_LEASE_STATE_FILTERS = Object.freeze([
  "not_leased",
  "awaiting_claim",
  "leased",
  "leased_no_device",
  "leased_device",
]);

/** States a caller may send upstream. `unknown` is a local projection only. */
const REQUESTABLE_LEASE_STATES = new Set(LICENSE_LEASE_STATE_FILTERS);

export function isRequestableLicenseLeaseState(value) {
  return typeof value === "string" && REQUESTABLE_LEASE_STATES.has(value);
}

export function assertRequestableLicenseLeaseState(value) {
  if (!isRequestableLicenseLeaseState(value)) throw new ProviderError("LICENSE_LEASE_STATE_INVALID", 400);
  return value;
}

/**
 * Project one captured license row onto the portal's lease vocabulary.
 *
 * The shipped client derives its label from a legacy `{ lease, bound }` filter
 * pair, where a bound device wins outright. NodeHub's captured rows carry the
 * equivalent booleans: a bound row is `leased_device` even when `isLeased` was
 * not reported, and an unreported pair stays `unknown` rather than being
 * guessed into a dispensible state.
 */
export function deriveLicenseLeaseState(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return LICENSE_LEASE_STATE.UNKNOWN;
  if (row.leaseState !== undefined && row.leaseState !== null) {
    return isRequestableLicenseLeaseState(row.leaseState) ? row.leaseState : LICENSE_LEASE_STATE.UNKNOWN;
  }
  if (row.isBound === true) return LICENSE_LEASE_STATE.LEASED_DEVICE;
  if (row.isLeased === true) return row.isBound === false ? LICENSE_LEASE_STATE.LEASED_NO_DEVICE : LICENSE_LEASE_STATE.LEASED;
  if (row.isLeased === false) return LICENSE_LEASE_STATE.NOT_LEASED;
  return LICENSE_LEASE_STATE.UNKNOWN;
}

export const LICENSE_PASS_ELIGIBILITY = Object.freeze({
  ELIGIBLE: "eligible",
  TARGET_MISMATCH: "license_target_mismatch",
  NOT_OWNED: "not_owned",
  ALREADY_LEASED: "already_leased",
  AWAITING_CLAIM: "awaiting_claim",
  DEVICE_BOUND: "device_bound",
  STATE_UNKNOWN: "lease_state_unknown",
  FLAGGED: "flagged",
  IN_TRANSIT: "in_transit",
});

/**
 * Decide whether one owned license can be handed out as a license pass.
 *
 * Only a license that is presently not leased and not bound to a device is
 * dispensible. Ownership is normally established upstream by the owned read;
 * when the caller passes the session wallet and the row reports an owner, the
 * two must agree or the row is rejected here as a second gate.
 */
export function evaluateLicensePassEligibility({ licenseId, row, ownerWalletAddress } = {}) {
  const detail = {
    licenseId: row?.id ?? null,
    leaseState: deriveLicenseLeaseState(row),
    isLeased: row?.isLeased ?? null,
    isBound: row?.isBound ?? null,
    leaseId: row?.leaseId ?? null,
    deviceName: row?.deviceName ?? null,
  };
  if (!row || typeof row !== "object" || Array.isArray(row)) return Object.freeze({ eligible: false, reason: LICENSE_PASS_ELIGIBILITY.TARGET_MISMATCH, ...detail });
  if (typeof licenseId !== "string" || row.id !== licenseId) return Object.freeze({ eligible: false, reason: LICENSE_PASS_ELIGIBILITY.TARGET_MISMATCH, ...detail });
  if (row.flagged === true) return Object.freeze({ eligible: false, reason: LICENSE_PASS_ELIGIBILITY.FLAGGED, ...detail });
  if (row.inTransit === true) return Object.freeze({ eligible: false, reason: LICENSE_PASS_ELIGIBILITY.IN_TRANSIT, ...detail });
  if (typeof ownerWalletAddress === "string" && typeof row.ownerWalletAddress === "string" && row.ownerWalletAddress.toLowerCase() !== ownerWalletAddress.toLowerCase()) {
    return Object.freeze({ eligible: false, reason: LICENSE_PASS_ELIGIBILITY.NOT_OWNED, ...detail });
  }
  const reason = {
    [LICENSE_LEASE_STATE.NOT_LEASED]: LICENSE_PASS_ELIGIBILITY.ELIGIBLE,
    [LICENSE_LEASE_STATE.LEASED]: LICENSE_PASS_ELIGIBILITY.ALREADY_LEASED,
    [LICENSE_LEASE_STATE.LEASED_NO_DEVICE]: LICENSE_PASS_ELIGIBILITY.ALREADY_LEASED,
    [LICENSE_LEASE_STATE.AWAITING_CLAIM]: LICENSE_PASS_ELIGIBILITY.AWAITING_CLAIM,
    [LICENSE_LEASE_STATE.LEASED_DEVICE]: LICENSE_PASS_ELIGIBILITY.DEVICE_BOUND,
  }[detail.leaseState] ?? LICENSE_PASS_ELIGIBILITY.STATE_UNKNOWN;
  if (reason === LICENSE_PASS_ELIGIBILITY.ELIGIBLE && row.isBound !== false) return Object.freeze({ eligible: false, reason: LICENSE_PASS_ELIGIBILITY.STATE_UNKNOWN, ...detail });
  return Object.freeze({ eligible: reason === LICENSE_PASS_ELIGIBILITY.ELIGIBLE, reason, ...detail });
}

/**
 * A license stays dispensable unless it currently has a live lease that is
 * bound or claimed by an operator, or assigned to another user, and that lease
 * is neither revoked nor expired.
 *
 * A lease record by itself is history. Serg revokes leases (for example when
 * uptime falls to zero) and the historical record stays on the license. Unbound,
 * revoked, expired, and unclaimed-but-reclaimable leases stay available.
 *
 * Fields, all from the owner-session license row, with `lease.endAt` used only
 * as an expiry fallback: `isBound`, `isLeased`, `leaseState`, `leaseUserId`
 * (presence), `nodeId` (presence), `leaseTo`, and an explicit revoked flag.
 * The lease code is never an occupancy fact.
 */
const ACTIVE_ASSIGNED_STATES = new Set(["leased", "leased_no_device", "leased_device"]);

function occupancyText(value) {
  return typeof value === "string" && value.length > 0;
}

function occupancyInstant(value) {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function classifyLicenseOccupancy({ row, lease = null, nowMs = Date.now(), safeReadback = false } = {}) {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    return Object.freeze({ occupancy: "unknown", reason: "ROW_MISSING", fields: Object.freeze({}) });
  }
  const isBound = row.isBound === true ? true : row.isBound === false ? false : null;
  const isLeased = row.isLeased === true ? true : row.isLeased === false ? false : null;
  const leaseState = isRequestableLicenseLeaseState(row.leaseState) ? row.leaseState : null;
  const hasLeaseUser = occupancyText(row.leaseUserId);
  const hasNode = occupancyText(row.nodeId);
  const revoked = row.revoked === true || row.leaseRevoked === true || lease?.revoked === true || lease?.leaseRevoked === true;
  const leaseTo = typeof row.leaseTo === "string" ? row.leaseTo : null;
  const endAt = typeof lease?.endAt === "string" ? lease.endAt : null;
  const endMs = occupancyInstant(leaseTo) ?? occupancyInstant(endAt);
  const expired = endMs !== null && Number.isFinite(nowMs) && endMs <= nowMs;
  const fields = Object.freeze({ isBound, isLeased, leaseState, hasLeaseUser, hasNode, revoked, expired, leaseTo, endAt });
  if (safeReadback && (isBound === true || hasLeaseUser || leaseState === "leased_device")) {
    return Object.freeze({ occupancy: "bound", reason: isBound === true || leaseState === "leased_device" ? "DEVICE_BOUND" : "ASSIGNED", fields });
  }
  if (revoked) return Object.freeze({ occupancy: "available", reason: "REVOKED", fields });
  if (expired) return Object.freeze({ occupancy: "available", reason: "EXPIRED", fields });
  if (leaseState === "awaiting_claim" && isBound !== true && !hasLeaseUser) {
    return Object.freeze({ occupancy: "available", reason: "UNCLAIMED", fields });
  }
  const deviceBound = isBound === true || leaseState === "leased_device";
  const assigned = hasLeaseUser && (isLeased === true || ACTIVE_ASSIGNED_STATES.has(leaseState) || hasNode);
  if (deviceBound || assigned) {
    return Object.freeze({ occupancy: "bound", reason: deviceBound ? "DEVICE_BOUND" : "ASSIGNED", fields });
  }
  if ((leaseState === "leased" || leaseState === "leased_no_device") && !hasLeaseUser && isBound !== true) {
    return Object.freeze({ occupancy: "available", reason: "UNCLAIMED", fields });
  }
  if (isLeased === true && isBound !== true && !hasLeaseUser && leaseState === null) {
    return Object.freeze({ occupancy: "unknown", reason: "LEASE_UNATTRIBUTED", fields });
  }
  if (isBound === null && isLeased === null && leaseState === null && !hasLeaseUser) {
    return Object.freeze({ occupancy: "unknown", reason: "FACTS_MISSING", fields });
  }
  return Object.freeze({ occupancy: "available", reason: "NOT_LIVE", fields });
}

/**
 * After an owner revoke readback, the only pool row that becomes dispensable
 * again is one the live-bound audit had marked `unavailable_already_leased`.
 * A disabled row stays disabled, and an assigned pass stays assigned. A lease
 * window that is only history does not keep the license out.
 */
export function endedLeasePoolRelease({ row, entry, nowMs = Date.now() } = {}) {
  if (classifyLicenseOccupancy({ row, nowMs }).occupancy !== "available") return null;
  if (!entry || entry.state !== "unavailable_already_leased" || entry.reservationId) return null;
  if (typeof entry.widgetId !== "string" || typeof entry.licenseId !== "string") return null;
  return Object.freeze({ widgetId: entry.widgetId, licenseId: entry.licenseId });
}

/**
 * Provider defaults for a new lease.
 *
 * The portal pre-fills its generate-lease form from per-license settings when
 * that read succeeds, then from wallet-level settings, then from these fixed
 * literals. NodeHub mirrors that order instead of inventing a default.
 */
export const LICENSE_PASS_DEFAULT_TERMS = Object.freeze({
  sharePercentage: 50,
  durationMonths: 2,
  minUptimePercentage: 30,
  marketplaceOn: false,
});

/** Slider bounds observed in the portal's generate-lease form. */
export const LICENSE_PASS_TERM_BOUNDS = Object.freeze({
  sharePercentage: Object.freeze({ min: 0, max: 100 }),
  durationMonths: Object.freeze({ min: 1, max: 12 }),
  minUptimePercentage: Object.freeze({ min: 0, max: 100 }),
});

/**
 * The portal's share slider clamps to 50 as soon as marketplace visibility is
 * on. sharePercentage is the provider's UNO share, as independently established
 * by its unoShare split renderer and NodeHub's existing inventory projection.
 */
export const LICENSE_PASS_MARKETPLACE_MIN_SHARE_PERCENTAGE = 50;

function boundedInteger(value, field) {
  const bounds = LICENSE_PASS_TERM_BOUNDS[field];
  if (!Number.isInteger(value) || value < bounds.min || value > bounds.max) throw new ProviderError(`LICENSE_PASS_${field.replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase()}_INVALID`, 400);
  return value;
}

function termsFromLicenseSettings(settings) {
  if (!settings || typeof settings !== "object") return null;
  const { leaseDefaultSharePercentage: sharePercentage, leaseDefaultDurationMonths: durationMonths, leaseDefaultMinUptimePercentage: minUptimePercentage, marketplaceOn } = settings;
  if (sharePercentage === undefined && durationMonths === undefined && minUptimePercentage === undefined && marketplaceOn === undefined) return null;
  return {
    sharePercentage: sharePercentage ?? LICENSE_PASS_DEFAULT_TERMS.sharePercentage,
    durationMonths: durationMonths ?? LICENSE_PASS_DEFAULT_TERMS.durationMonths,
    minUptimePercentage: minUptimePercentage ?? LICENSE_PASS_DEFAULT_TERMS.minUptimePercentage,
    marketplaceOn: marketplaceOn ?? LICENSE_PASS_DEFAULT_TERMS.marketplaceOn,
  };
}

function termsFromWalletSettings(settings) {
  if (!settings || typeof settings !== "object") return null;
  const { licenseLeaseDefaultSharePercentage: sharePercentage, licenseLeaseDefaultDurationMonths: durationMonths, licenseLeaseDefaultMinUptimePercentage: minUptimePercentage, licenseMarketplaceOn: marketplaceOn } = settings;
  if (sharePercentage === undefined && durationMonths === undefined && minUptimePercentage === undefined && marketplaceOn === undefined) return null;
  return {
    sharePercentage: sharePercentage ?? LICENSE_PASS_DEFAULT_TERMS.sharePercentage,
    durationMonths: durationMonths ?? LICENSE_PASS_DEFAULT_TERMS.durationMonths,
    minUptimePercentage: minUptimePercentage ?? LICENSE_PASS_DEFAULT_TERMS.minUptimePercentage,
    marketplaceOn: marketplaceOn ?? LICENSE_PASS_DEFAULT_TERMS.marketplaceOn,
  };
}

/**
 * Resolve the terms for one license pass: per-license settings, then wallet
 * settings, then the observed literals, then caller-supplied overrides.
 * Marketplace visibility keeps the share at or above the observed clamp.
 */
export function resolveLicensePassTerms({ licenseSettings, walletSettings, requested } = {}) {
  const fromLicense = termsFromLicenseSettings(licenseSettings);
  const fromWallet = termsFromWalletSettings(walletSettings);
  const base = fromLicense ?? fromWallet ?? { ...LICENSE_PASS_DEFAULT_TERMS };
  const source = fromLicense ? "license_settings" : fromWallet ? "wallet_settings" : "portal_default";
  const sharePercentage = boundedInteger(requested?.sharePercentage ?? base.sharePercentage, "sharePercentage");
  const durationMonths = boundedInteger(requested?.durationMonths ?? base.durationMonths, "durationMonths");
  const minUptimePercentage = boundedInteger(requested?.minUptimePercentage ?? base.minUptimePercentage, "minUptimePercentage");
  const marketplaceOn = requested?.marketplaceOn ?? base.marketplaceOn;
  if (typeof marketplaceOn !== "boolean") throw new ProviderError("LICENSE_PASS_MARKETPLACE_INVALID", 400);
  if (marketplaceOn && sharePercentage < LICENSE_PASS_MARKETPLACE_MIN_SHARE_PERCENTAGE) throw new ProviderError("LICENSE_PASS_MARKETPLACE_SHARE_INVALID", 400);
  return Object.freeze({ sharePercentage, durationMonths, minUptimePercentage, marketplaceOn, source });
}

/**
 * Exact source-observed write shapes. The portal's generate-lease control saves
 * future defaults first and creates the lease only after that call succeeds, so
 * the widget mirrors a two-command sequence. Both commands stay disabled until
 * authorization, side effects, idempotency, and readback are accepted against a
 * designated target.
 */
export const LICENSE_PASS_SETTINGS_COMMAND = Object.freeze({
  id: "licenses.save-settings",
  path: "/rest/v1/rpc/licenses_save_license_settings",
  method: "POST",
  bodyKeys: Object.freeze(["leaseDefaultDurationMonths", "leaseDefaultMinUptimePercentage", "leaseDefaultSharePercentage", "licenseId", "marketplaceOn"]),
  confirmationRequired: true,
  readbackRequired: true,
  liveAccepted: false,
});

export const LICENSE_PASS_CREATE_LEASE_COMMAND = Object.freeze({
  id: "licenses.create-lease",
  path: "/rest/v1/rpc/licenses_create_license_lease",
  method: "POST",
  bodyKeys: Object.freeze(["durationMonths", "licenseId", "minUptimePercentage", "sharePercentage"]),
  // The portal throws "No data returned" when the RPC has no payload, so a
  // record exists, but its schema was never captured. The row readback below,
  // not this payload, is the authority.
  returnsRecord: true,
  confirmationRequired: true,
  readbackRequired: true,
  liveAccepted: false,
});

/**
 * Issuance settings, create, and the code readback. Longer than the 10s
 * catalog default: a slow create used to abort, and the following read could
 * not tell a lost response from a missing lease. This does not raise the
 * global upstream timeout.
 */
export const LICENSE_PASS_ISSUANCE_TIMEOUT_MS = 20_000;

/** The code-bearing read the official portal performs after generation. */
export const LICENSE_PASS_LEASE_READ_COMMAND = Object.freeze({
  id: "lease.id-by-license",
  path: "/rest/v1/rpc/get_lease_id_by_license",
  method: "POST",
  bodyKeys: Object.freeze(["licenseid"]),
  readbackRequired: true,
});

export const LICENSE_PASS_WRITE_COMMANDS = Object.freeze([LICENSE_PASS_SETTINGS_COMMAND, LICENSE_PASS_CREATE_LEASE_COMMAND]);

export function getLicensePassWriteCommand(id) {
  return LICENSE_PASS_WRITE_COMMANDS.find((command) => command.id === id) ?? null;
}

function normalizeLicenseId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new ProviderError("LICENSE_PASS_TARGET_INVALID", 400);
  return value;
}

/** The portal's `createLease` body, in its observed key order. */
export function buildLicensePassCreateLeaseBody({ licenseId, sharePercentage, minUptimePercentage, durationMonths } = {}) {
  return {
    durationMonths: boundedInteger(durationMonths, "durationMonths"),
    licenseId: normalizeLicenseId(licenseId),
    minUptimePercentage: boundedInteger(minUptimePercentage, "minUptimePercentage"),
    sharePercentage: boundedInteger(sharePercentage, "sharePercentage"),
  };
}

/** The portal's `saveLicenseSettings` body, in its observed key order. */
export function buildLicensePassSettingsBody({ licenseId, sharePercentage, minUptimePercentage, durationMonths, marketplaceOn } = {}) {
  const terms = resolveLicensePassTerms({ requested: { sharePercentage, minUptimePercentage, durationMonths, marketplaceOn } });
  return {
    leaseDefaultDurationMonths: terms.durationMonths,
    leaseDefaultMinUptimePercentage: terms.minUptimePercentage,
    leaseDefaultSharePercentage: terms.sharePercentage,
    licenseId: normalizeLicenseId(licenseId),
    marketplaceOn: terms.marketplaceOn,
  };
}

/**
 * Legacy and cap-one provider approval. Wallet-inventory dispensers use the
 * separate reviewed constant below; an environment flag alone can never reach
 * the provider for either path.
 */
export const LICENSE_PASS_WRITE_APPROVED = false;

/**
 * Reviewed source-controlled approval for wallet-inventory dispensers only
 * (policy v2, scalable mode, explicit opt-in, hard limit zero, owner bound).
 * Owner-approved for production issuance. Legacy and cap-one approval stays
 * false. Runtime flags still have to agree: issuing opt-in, live mutations,
 * and the issuance freeze cleared.
 */
export const WALLET_INVENTORY_LICENSE_PASS_WRITE_APPROVED = true;

export function licensePassWriteGate({ approved = LICENSE_PASS_WRITE_APPROVED, env = {} } = {}) {
  if (approved !== true) return Object.freeze({ enabled: false, reason: "WRITE_NOT_APPROVED" });
  if (env.UNETWORK_LIVE_MUTATIONS !== "1") return Object.freeze({ enabled: false, reason: "LIVE_MUTATIONS_NOT_OPTED_IN" });
  return Object.freeze({ enabled: true, reason: "ENABLED" });
}

/** Deployment gate for wallet-scoped scalable dispensers. Source approval is not sufficient on its own. */
export function walletInventoryLicensePassWriteGate({ env = {} } = {}) {
  if (WALLET_INVENTORY_LICENSE_PASS_WRITE_APPROVED !== true) return Object.freeze({ enabled: false, reason: "WRITE_NOT_APPROVED" });
  if (env.NODEHUB_LICENSE_PASS_WRITES_FROZEN === "1") return Object.freeze({ enabled: false, reason: "WRITES_FROZEN" });
  if (env.NODEHUB_LICENSE_PASS_ISSUING !== "1") return Object.freeze({ enabled: false, reason: "ISSUING_NOT_OPTED_IN" });
  if (env.UNETWORK_LIVE_MUTATIONS !== "1") return Object.freeze({ enabled: false, reason: "LIVE_MUTATIONS_NOT_OPTED_IN" });
  return Object.freeze({ enabled: true, reason: "ENABLED" });
}

export function walletInventoryLicensePassWriteCommands({ env = {} } = {}) {
  const gate = walletInventoryLicensePassWriteGate({ env });
  const liveAccepted = gate.enabled === true;
  return Object.freeze({
    gate,
    settingsCommand: Object.freeze({ ...LICENSE_PASS_SETTINGS_COMMAND, liveAccepted }),
    command: Object.freeze({ ...LICENSE_PASS_CREATE_LEASE_COMMAND, liveAccepted }),
  });
}

function assertLicensePassWriteEnabled({ enabled, commands }) {
  if (enabled !== true) throw new ProviderError("LIVE_MUTATION_NOT_ACCEPTED", 503);
  // Both gates, on every command in the sequence: the deployment intent flag is
  // not a substitute for flipping the source-controlled approval on the command
  // itself.
  for (const command of commands) {
    if (command.liveAccepted !== true) throw new ProviderError("LIVE_MUTATION_NOT_ACCEPTED", 503);
  }
}

/**
 * A license pass is verified from the account-scoped license row, never from
 * the create-lease payload: that payload's schema was not captured, and a lease
 * that is merely `awaiting_claim` still counts as handed out.
 */
function readbackConfirmsLease(row, licenseId) {
  if (!row || typeof row !== "object" || row.id !== licenseId) return false;
  const state = deriveLicenseLeaseState(row);
  return state === LICENSE_LEASE_STATE.LEASED
    || state === LICENSE_LEASE_STATE.LEASED_NO_DEVICE
    || state === LICENSE_LEASE_STATE.LEASED_DEVICE
    || state === LICENSE_LEASE_STATE.AWAITING_CLAIM;
}

/**
 * One attempt per command, then one owned readback. A lost or failed response
 * is never retried: creating a second lease for the same license is not
 * equivalent to retrying a read, so an ambiguous result stays `unconfirmed`.
 */
export async function writeLicensePassLease({ session = {}, selection, request, readback, enabled = false, settingsCommand = LICENSE_PASS_SETTINGS_COMMAND, command = LICENSE_PASS_CREATE_LEASE_COMMAND, now = Date.now } = {}) {
  assertLicensePassWriteEnabled({ enabled, commands: [settingsCommand, command] });
  if (typeof request !== "function" || typeof readback !== "function") throw new ProviderError("LICENSE_PASS_TRANSPORT_REQUIRED", 500);
  const settingsBody = buildLicensePassSettingsBody(selection);
  const createBody = buildLicensePassCreateLeaseBody(selection);
  const licenseId = createBody.licenseId;
  const attempt = { settings: "ok", create: "ok" };
  try {
    await request(settingsCommand.path, { method: settingsCommand.method, accessToken: session.accessToken, body: settingsBody });
  } catch {
    // The portal aborts the create when saving defaults fails; mirror that
    // rather than issuing a lease under terms that were never acknowledged.
    attempt.settings = "failed";
    return Object.freeze({ state: "unconfirmed", licenseId, attempt: Object.freeze({ ...attempt }), readback: null, reason: "settings_write_failed", checkedAt: new Date(now()).toISOString() });
  }
  try {
    await request(command.path, { method: command.method, accessToken: session.accessToken, body: createBody });
  } catch {
    attempt.create = "failed";
  }
  let after;
  try {
    after = await readback({ licenseId, session });
  } catch {
    // No false success when the readback or the session is unavailable.
    after = null;
  }
  const row = after && typeof after === "object" && !Array.isArray(after) ? after : null;
  const verified = readbackConfirmsLease(row, licenseId);
  return Object.freeze({
    state: verified ? "verified" : "unconfirmed",
    licenseId,
    leaseId: row?.leaseId ?? null,
    leaseState: deriveLicenseLeaseState(row),
    attempt: Object.freeze({ ...attempt }),
    readback: row,
    reason: verified ? "readback_confirmed" : attempt.create === "failed" ? "write_attempt_failed" : "readback_not_confirmed",
    checkedAt: new Date(now()).toISOString(),
  });
}

const LEASE_CODE_PATTERN = /^[^\x00-\x1F\x7F]{1,256}$/;

function isTimestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function normalizeIssuedLeaseReadback(value, licenseId, terms) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ProviderError("LEASE_CODE_READBACK_INVALID", 502);
  if (value.licenseId !== undefined && value.licenseId !== licenseId) throw new ProviderError("LEASE_CODE_READBACK_MISMATCH", 502);
  if (!LEASE_CODE_PATTERN.test(value.leaseCode) || !isTimestamp(value.startAt) || !isTimestamp(value.endAt)) {
    throw new ProviderError("LEASE_CODE_READBACK_INVALID", 502);
  }
  if (value.sharePercentage !== terms.sharePercentage || value.minUptimePercentage !== terms.minUptimePercentage) {
    const mismatch = new ProviderError("LEASE_CODE_READBACK_MISMATCH", 502);
    mismatch.termsMismatch = true;
    mismatch.expectedSharePercentage = terms.sharePercentage;
    mismatch.expectedMinUptimePercentage = terms.minUptimePercentage;
    mismatch.observedSharePercentage = value.sharePercentage;
    mismatch.observedMinUptimePercentage = value.minUptimePercentage;
    throw mismatch;
  }
  return Object.freeze({
    code: value.leaseCode,
    startAt: new Date(value.startAt).toISOString(),
    endAt: new Date(value.endAt).toISOString(),
    sharePercentage: value.sharePercentage,
    minUptimePercentage: value.minUptimePercentage,
  });
}

/** Verify a create readback using the same terms and dispatch-time attribution on resume. */
export function attributeIssuedLeaseReadback({ value, licenseId, terms, createDispatchedAt } = {}) {
  const dispatchedAt = typeof createDispatchedAt === "number" ? createDispatchedAt : Date.parse(createDispatchedAt);
  if (!Number.isFinite(dispatchedAt) || !terms || !Number.isInteger(terms.durationMonths) || terms.durationMonths < 1 || terms.durationMonths > 12) throw new ProviderError("LEASE_CODE_READBACK_MISMATCH", 502);
  const lease = normalizeIssuedLeaseReadback(value, licenseId, terms);
  const start = Date.parse(lease.startAt);
  const expectedEnd = new Date(start);
  const day = expectedEnd.getUTCDate();
  expectedEnd.setUTCDate(1);
  expectedEnd.setUTCMonth(expectedEnd.getUTCMonth() + terms.durationMonths);
  const lastDay = new Date(Date.UTC(expectedEnd.getUTCFullYear(), expectedEnd.getUTCMonth() + 1, 0)).getUTCDate();
  expectedEnd.setUTCDate(Math.min(day, lastDay));
  if (start < dispatchedAt - 5000 || Math.abs(Date.parse(lease.endAt) - expectedEnd.getTime()) > 86400000) {
    throw new ProviderError("LEASE_CODE_READBACK_MISMATCH", 502);
  }
  return lease;
}

function assertIssueLeaseOwnership({ licenseId, row, ownerWalletAddress }) {
  if (
    !row
    || typeof row !== "object"
    || Array.isArray(row)
    || row.id !== licenseId
    || typeof ownerWalletAddress !== "string"
    || typeof row.ownerWalletAddress !== "string"
    || row.ownerWalletAddress.toLowerCase() !== ownerWalletAddress.toLowerCase()
  ) {
    throw new ProviderError("LICENSE_PASS_OWNER_UNVERIFIED", 401);
  }
}

/**
 * Narrow internal provider adapter for the verified two-write generation flow.
 * A lost create response is resolved by one readback only; the create is
 * never retried.
 */
export async function issueLeaseCode({
  session = {},
  ownerWalletAddress,
  row,
  selection,
  request,
  readback,
  enabled = false,
  settingsCommand = LICENSE_PASS_SETTINGS_COMMAND,
  command = LICENSE_PASS_CREATE_LEASE_COMMAND,
  readbackCommand = LICENSE_PASS_LEASE_READ_COMMAND,
  propagateCreateClientErrors = false,
  createHardening = false,
  onCreateFacts = async () => {},
  now = Date.now,
} = {}) {
  assertLicensePassWriteEnabled({ enabled, commands: [settingsCommand, command] });
  if (typeof request !== "function" || typeof readback !== "function") throw new ProviderError("LICENSE_PASS_TRANSPORT_REQUIRED", 500);
  if (!selection || typeof selection !== "object" || Array.isArray(selection)) throw new ProviderError("LICENSE_PASS_TARGET_INVALID", 400);

  const licenseId = normalizeLicenseId(selection.licenseId);
  const owner = ownerWalletAddress ?? session.walletAddress;
  assertIssueLeaseOwnership({ licenseId, row, ownerWalletAddress: owner });
  if (row.isLeased !== false || row.isBound !== false || row.flagged === true || row.inTransit === true) {
    throw new ProviderError("LICENSE_PASS_TARGET_NOT_ELIGIBLE", 409);
  }
  const eligibility = evaluateLicensePassEligibility({ licenseId, row, ownerWalletAddress: owner });
  if (!eligibility.eligible) throw new ProviderError("LICENSE_PASS_TARGET_NOT_ELIGIBLE", 409);

  const terms = resolveLicensePassTerms({ requested: selection });
  const settingsBody = buildLicensePassSettingsBody({ ...selection, ...terms });
  const createBody = buildLicensePassCreateLeaseBody({ ...selection, ...terms });
  const issuanceTimeout = { timeoutMs: LICENSE_PASS_ISSUANCE_TIMEOUT_MS };
  if (createHardening) {
    let existing;
    try {
      existing = await readback({ licenseId, session, command: readbackCommand, body: { licenseid: licenseId }, ...issuanceTimeout });
    } catch {
      throw new ProviderError("LICENSE_PASS_PRECREATE_GUARD_FAILED", 502);
    }
    if (existing !== null) throw new ProviderError("LICENSE_PASS_PRECREATE_GUARD_FAILED", 409);
  }
  try {
    await request(settingsCommand.path, { method: settingsCommand.method, accessToken: session.accessToken, body: settingsBody, ...issuanceTimeout });
  } catch {
    throw new ProviderError("LEASE_CODE_SETTINGS_WRITE_FAILED", 502);
  }

  let createFailed = false;
  let createResponse;
  const dispatchedAt = createHardening ? now() : null;
  const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, "0")).join("");
  if (createHardening) await onCreateFacts({ createDispatchedAt: new Date(dispatchedAt).toISOString() });
  try {
    createResponse = await request(command.path, { method: command.method, accessToken: session.accessToken, body: createBody, ...issuanceTimeout });
  } catch (error) {
    if (createHardening && error?.writeNotDispatched === true) { error.createOutcome = "refused"; throw error; }
    if (createHardening && error instanceof ProviderError && error.code !== "PROVIDER_HTTP_429" && error.status !== 429 && (/^PROVIDER_HTTP_4\d\d$/.test(error.code) || (Number.isInteger(error.status) && error.status >= 400 && error.status < 500))) {
      console.error(JSON.stringify({ event: "SETTINGS_WRITTEN_CREATE_REFUSED" }));
      error.createOutcome = "refused";
      throw error;
    }
    if (propagateCreateClientErrors && error instanceof ProviderError
      && error.code !== "PROVIDER_HTTP_429"
      && (error.code === "PROVIDER_HTTP_400"
        || (Number.isInteger(error.status) && error.status >= 400 && error.status < 500))) {
      throw error;
    }
    createFailed = true;
  }

  let createFacts;
  if (createHardening) {
    createFacts = { createOutcome: createFailed ? "unknown" : "ok", createDispatchedAt: new Date(dispatchedAt).toISOString(), createLeaseIdHash: typeof createResponse?.id === "string" && createResponse.id ? await hash(createResponse.id) : null, createStartAt: isTimestamp(createResponse?.startAt) ? new Date(createResponse.startAt).toISOString() : null, createEndAt: isTimestamp(createResponse?.endAt) ? new Date(createResponse.endAt).toISOString() : null };
    await onCreateFacts(createFacts);
  }
  let readbackValue;
  try {
    readbackValue = await readback({
      licenseId,
      session,
      command: readbackCommand,
      body: { licenseid: licenseId },
      ...issuanceTimeout,
    });
  } catch (error) {
    const wrapped = new ProviderError(createFailed ? "LEASE_CODE_GENERATION_UNCONFIRMED" : "LEASE_CODE_READBACK_FAILED", 502);
    if (createHardening) wrapped.createOutcome = createFailed ? "unknown" : "ok";
    if (typeof error?.code === "string" && /^[A-Z0-9_]{1,80}$/.test(error.code)) wrapped.providerCode = error.code;
    throw wrapped;
  }
  // A completed `get_lease_id_by_license` returns JSON null when that license
  // has no lease. That is a confirmed absence, distinct from a thrown read.
  if (createHardening && readbackValue === undefined) {
    const error = new ProviderError("LEASE_CODE_READBACK_FAILED", 502);
    error.createOutcome = createFailed ? "unknown" : "ok";
    throw error;
  }
  if (readbackValue == null) {
    const error = new ProviderError(createHardening && createFailed ? "LEASE_CODE_UNCONFIRMED_ABSENT" : "LEASE_CODE_NOT_PRESENT", 409);
    if (createHardening) error.createOutcome = createFailed ? "unknown" : "ok";
    throw error;
  }
  let lease;
  if (createHardening) {
    try { lease = attributeIssuedLeaseReadback({ value: readbackValue, licenseId, terms, createDispatchedAt: dispatchedAt }); }
    catch (error) { error.createOutcome = createFailed ? "unknown" : "ok"; throw error; }
    if (createFacts.createLeaseIdHash) console.info(JSON.stringify({ event: "license_pass_create_id_comparison", matches: createFacts.createLeaseIdHash === await hash(lease.code) }));
  } else lease = normalizeIssuedLeaseReadback(readbackValue, licenseId, terms);
  return Object.freeze({
    licenseId,
    code: lease.code,
    startAt: lease.startAt,
    endAt: lease.endAt,
    sharePercentage: lease.sharePercentage,
    minUptimePercentage: lease.minUptimePercentage,
    issuedAt: new Date(now()).toISOString(),
    ...(createFacts ?? {}),
  });
}
