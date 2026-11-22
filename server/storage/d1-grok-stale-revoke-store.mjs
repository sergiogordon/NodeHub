/**
 * Durable audit ledger and License Pass membership read for the Grok
 * stale-lease revoke (`server/grok-stale-lease-revoke.mjs`,
 * `migrations/0063_grok_stale_lease_revoke.sql`).
 *
 * Every write is sent straight to D1 and awaited, outside the
 * `hydrate()`/`flush()` adapter, so the revoke module can refuse to call the
 * provider until the row it depends on has landed. A missing table, a missing
 * binding, or any D1 error throws, and the caller fails closed.
 */

/** An end this recent by the agent may be newer than the lease read that led here. */
const AGENT_FRESH_END_MS = 24 * 3600_000;
const LIVE_DISPATCH = new Set(["dispatching", "revoked", "unconfirmed"]);

function unavailable() {
  const error = new Error("GROK_STALE_REVOKE_AUDIT_UNAVAILABLE");
  error.code = "GROK_STALE_REVOKE_AUDIT_UNAVAILABLE";
  return error;
}

export function createD1GrokStaleRevokeStore({ db }) {
  if (!db || typeof db.prepare !== "function") throw new Error("GROK_STALE_REVOKE_STORE_INVALID");
  return Object.freeze({
    kind: "d1",
    /**
     * License ids, among `licenseIds`, that appear anywhere in the tenant's
     * License Pass pool, reservation, or ready-lease records, in any state.
     */
    async licensePassLicenseIds({ tenantId, licenseIds }) {
      if (licenseIds.length === 0) return new Set();
      const marks = licenseIds.map(() => "?").join(", ");
      const sql = ["license_pass_pool", "license_pass_reservations", "license_pass_ready_leases"]
        .map(table => `SELECT license_id FROM ${table} WHERE tenant_id = ? AND license_id IN (${marks})`)
        .join(" UNION ");
      const binds = [tenantId, ...licenseIds, tenantId, ...licenseIds, tenantId, ...licenseIds];
      const { results } = await db.prepare(sql).bind(...binds).all();
      return new Set((results ?? []).map(row => row.license_id));
    },
    /** `true` when this token is claimed now; `false` when it was used before. */
    async claimBatch({ tokenDigest, tenantId, setDigest, licenseCount, at }) {
      const result = await db.prepare(
        `INSERT INTO grok_stale_revoke_batches (token_digest, tenant_id, set_digest, license_count, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'started', ?, ?) ON CONFLICT DO NOTHING`,
      ).bind(tokenDigest, tenantId, setDigest, licenseCount, at, at).run();
      return Number(result?.meta?.changes) === 1;
    },
    /**
     * Inserts one attempt row. For a dispatching row, `false` means a live
     * dispatch for the same lease already exists and the caller must not send.
     */
    async recordAttempt({ attemptId, tokenDigest, tenantId, licenseId, leaseRef, state, reason, at }) {
      // A dispatch also needs the NodeHub agent's ledger to be clear for this
      // license (migration 0067). The same statement decides both, and the
      // agent's own claim checks this table, so only one path can hold it.
      const dispatch = state === "dispatching";
      const result = await db.prepare(
        `INSERT INTO grok_stale_revoke_attempts (attempt_id, token_digest, tenant_id, license_id, lease_ref, state, reason, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${dispatch
    ? "NOT EXISTS (SELECT 1 FROM agent_lease_attempts a WHERE a.account_id = ? AND a.license_id = ? AND (a.state IN ('dispatching', 'unconfirmed') OR a.state = 'revoked' AND a.updated_at > ?))"
    : "1 = 1"} ON CONFLICT DO NOTHING`,
      ).bind(attemptId, tokenDigest, tenantId, licenseId, leaseRef ?? null, state, reason ?? null, at, at,
        ...(dispatch ? [tenantId, licenseId, Date.parse(at) - AGENT_FRESH_END_MS] : [])).run();
      return Number(result?.meta?.changes) === 1;
    },
    async finishAttempt({ attemptId, state, reason, at }) {
      const result = await db.prepare(
        "UPDATE grok_stale_revoke_attempts SET state = ?, reason = ?, updated_at = ? WHERE attempt_id = ? AND state = 'dispatching'",
      ).bind(state, reason ?? null, at, attemptId).run();
      return Number(result?.meta?.changes) === 1;
    },
    async finishBatch({ tokenDigest, at }) {
      await db.prepare("UPDATE grok_stale_revoke_batches SET state = 'finished', updated_at = ? WHERE token_digest = ?").bind(at, tokenDigest).run();
    },
    async readAttempts({ tokenDigest }) {
      const { results } = await db.prepare(
        "SELECT license_id, lease_ref, state, reason FROM grok_stale_revoke_attempts WHERE token_digest = ? ORDER BY created_at, attempt_id",
      ).bind(tokenDigest).all();
      return results ?? [];
    },
  });
}

/** Local/synthetic profile only. Not used when the deployment is live. */
export function createMemoryGrokStaleRevokeStore({ licensePassIds = [] } = {}) {
  const batches = new Map();
  const attempts = new Map();
  const passIds = new Set(licensePassIds);
  return Object.freeze({
    kind: "memory",
    async licensePassLicenseIds({ licenseIds }) {
      return new Set(licenseIds.filter(id => passIds.has(id)));
    },
    async claimBatch({ tokenDigest, tenantId, setDigest, licenseCount, at }) {
      if (batches.has(tokenDigest)) return false;
      batches.set(tokenDigest, { tenantId, setDigest, licenseCount, state: "started", at });
      return true;
    },
    async recordAttempt(row) {
      if (attempts.has(row.attemptId)) return false;
      if (LIVE_DISPATCH.has(row.state) && [...attempts.values()].some(other => other.tenantId === row.tenantId
        && other.leaseRef === row.leaseRef && LIVE_DISPATCH.has(other.state))) return false;
      attempts.set(row.attemptId, { ...row });
      return true;
    },
    async finishAttempt({ attemptId, state, reason, at }) {
      const row = attempts.get(attemptId);
      if (!row || row.state !== "dispatching") return false;
      Object.assign(row, { state, reason: reason ?? null, at });
      return true;
    },
    async finishBatch({ tokenDigest }) {
      const batch = batches.get(tokenDigest);
      if (batch) batch.state = "finished";
    },
    async readAttempts({ tokenDigest }) {
      return [...attempts.values()].filter(row => row.tokenDigest === tokenDigest)
        .map(row => ({ license_id: row.licenseId, lease_ref: row.leaseRef ?? null, state: row.state, reason: row.reason ?? null }));
    },
  });
}

/** Live deployment without the D1 binding: every call fails closed. */
export function createUnavailableGrokStaleRevokeStore() {
  const fail = async () => { throw unavailable(); };
  return Object.freeze({
    kind: "unavailable",
    licensePassLicenseIds: fail,
    claimBatch: fail,
    recordAttempt: fail,
    finishAttempt: fail,
    finishBatch: fail,
    readAttempts: fail,
  });
}
