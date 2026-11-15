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
export function licenseLeaseEnded(row, nowMs = Date.now()) {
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
