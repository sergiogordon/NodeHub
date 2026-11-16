/**
 * Admin-confirmed License Pass revoke: the shared contract both stores and the
 * feature use.
 *
 * An issued pass is normally terminal. The visitor holds a working lease code,
 * so the only safe way back to the pool is: the site's admin records a revoke
 * intent, NodeHub confirms that intent with the site, ends the provider lease,
 * reads the license back until the lease is gone, and only then releases the
 * local rows in one batch. These transitions are the whole of that release,
 * and they are reachable only through `revokeIssuedReservation`. The generic
 * `updateAllocation` keeps refusing `issued -> released`.
 */

export const LICENSE_PASS_REVOKE_ROUTE = "/api/public/license-pass/revoke";
export const LICENSE_PASS_OPERATOR_REVOKE_ROUTE = "/api/operator/license-pass/revoke";

/** Authenticate only the operator revoke capability. Missing configuration disables it. */
export async function authenticateOperatorRevoke(authorization, configuredHash) {
  if (typeof configuredHash !== "string" || !/^[a-f0-9]{64}$/i.test(configuredHash)) return "disabled";
  const match = typeof authorization === "string" ? /^Bearer ([A-Za-z0-9._~-]{32,256})$/i.exec(authorization) : null;
  // Hash a fixed value for malformed headers too, and always compare all digest bytes.
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(match?.[1] ?? "invalid-operator-credential")));
  let difference = 0;
  for (let i = 0; i < digest.length; i += 1) difference |= digest[i] ^ Number.parseInt(configuredHash.slice(i * 2, i * 2 + 2), 16);
  return match && difference === 0 ? "authorized" : "unauthorized";
}

/** Off unless the deployment sets exactly "1". Any other value is off. */
export function licensePassRevokeEnabledFromEnv(env = {}) {
  return env?.NODEHUB_LICENSE_PASS_REVOKE_ENABLED === "1";
}

/** Fixed reason codes. Free text is never stored; the allocation reason is `REVOKED_<code>`. */
export const LICENSE_PASS_REVOKE_REASONS = Object.freeze(["TEST_LEAD", "REFUND", "FRAUD", "ADMIN"]);
export const LICENSE_PASS_REVOKED_REASON_PREFIX = "REVOKED_";
export const LICENSE_PASS_REVOKED_REASONS = Object.freeze(LICENSE_PASS_REVOKE_REASONS.map(code => `${LICENSE_PASS_REVOKED_REASON_PREFIX}${code}`));

export function isRevokedAllocationReason(reason) {
  return typeof reason === "string" && LICENSE_PASS_REVOKED_REASONS.includes(reason);
}

/**
 * Every row a revoke moves, and the one move it may make. A row in any other
 * state makes the whole batch a no-op.
 */
export const LICENSE_PASS_REVOKE_TRANSITIONS = Object.freeze({
  reservation: Object.freeze({ from: "assigned", to: "released" }),
  allocation: Object.freeze({ from: "issued", to: "released" }),
  readyLease: Object.freeze({ from: "claimed", to: "expired" }),
  pool: Object.freeze({ from: "assigned", to: "available" }),
});

/** How long one request holds a reservation's revoke before another may take it over. */
export const LICENSE_PASS_REVOKE_LOCK_MS = 2 * 60 * 1000;

/** 32 lowercase hex characters: the lock holder for one request. */
export function createRevokeLockOwner() {
  let hex = "";
  for (const byte of crypto.getRandomValues(new Uint8Array(16))) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

function instant(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * A fresh owned row proves the lease is gone when the provider reports it
 * revoked, when its window has ended, or when the license reports no lease and
 * no lease window at all. `isLeased === false` alone is not proof: an issued
 * code that nobody has redeemed yet also reads `isLeased: false` while its
 * window is still open.
 */
export function licenseLeaseEnded(row, nowMs = Date.now(), { safeReadback = false } = {}) {
  if (safeReadback) return strictRevokeListProof(row);
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  if (row.revoked === true || row.leaseRevoked === true) return true;
  const end = instant(row.leaseTo);
  if (end !== null && Number.isFinite(nowMs) && end <= nowMs) return true;
  return row.isLeased !== true && row.leaseTo == null;
}

/**
 * The live lease on the license is the one this pass issued: its window ends
 * when the allocation recorded it ending, within one second of formatting
 * slack. Anything else, including an allocation with no recorded end, is not
 * proof, and a revoke must not end a lease it cannot attribute to this pass.
 */
export function licenseLeaseMatchesAllocation(row, allocation) {
  const live = instant(row?.leaseTo);
  const issued = instant(allocation?.leaseEndAt);
  return live !== null && issued !== null && Math.abs(live - issued) <= 1000;
}

/** The pool lease state to write once the lease is confirmed gone. Anything unproven stays out of rotation. */
export function revokedPoolLeaseState(row) {
  if (row?.isBound === true || row?.isLeased === true || row?.leaseTo != null) return "unknown";
  return row?.isBound === false && row?.isLeased === false ? "not_leased" : "unknown";
}

/** The list side of a hardened confirmation; the lease RPC is checked separately. */
export function strictRevokeListProof(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  if (row.isLeased !== false || row.isBound !== false) return false;
  if (Object.hasOwn(row, "leaseState") && row.leaseState !== "not_leased") return false;
  return true;
}

/** Confirm a null lease RPC against an explicitly unleased list row. */
export function confirmRevokeListProof(row) {
  if (!row || typeof row !== "object" || Array.isArray(row) || row.isLeased !== false) return false;
  const state = row.leaseState;
  return state == null || (typeof state === "string" && (state.trim() === "" || state === "not_leased"));
}

/** Compare a provider read with the stored code without exposing either value. */
export async function strictRevokeAttribution(lease, reservation, allocation) {
  if (!lease || typeof lease !== "object" || Array.isArray(lease)) return false;
  const live = typeof lease.leaseCode === "string" && lease.leaseCode.length > 0 ? lease.leaseCode : null;
  const stored = typeof reservation?.leaseCode === "string" && reservation.leaseCode.length > 0 ? reservation.leaseCode : null;
  if (live && stored) {
    const [a, b] = await Promise.all([live, stored].map(value => crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
    const left = new Uint8Array(a), right = new Uint8Array(b);
    let difference = 0;
    for (let i = 0; i < left.length; i += 1) difference |= left[i] ^ right[i];
    return difference === 0;
  }
  const end = instant(lease.endAt), issued = instant(allocation?.leaseEndAt);
  return end !== null && issued !== null && Math.abs(end - issued) <= 1000;
}
