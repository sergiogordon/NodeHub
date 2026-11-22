/**
 * Durable state for inactive-license reviews and approved lease revokes.
 * Every statement names the account and owner, so another owner's row is
 * indistinguishable from a missing one. Writes are awaited directly: a revoke
 * is never sent before the row that records it has landed.
 */
import { createHmac } from "node:crypto";
import { ProviderError } from "../provider-http.mjs";
import { isStorageKeyring, resolveStorageKey } from "../storage/cloudflare-crypto.mjs";

const unavailable = () => new ProviderError("AGENT_STORAGE_UNAVAILABLE", 503);
const CHUNK = 40;
/** An end this recent on the other path may be newer than the lease read that led here. */
export const FRESH_END_MS = 24 * 3600_000;
const chunks = (list, size = CHUNK) => Array.from({ length: Math.ceil(list.length / size) }, (_, index) => list.slice(index * size, index * size + size));

const reviewView = row => row ? Object.freeze({
  id: row.id, sessionId: row.session_id, state: row.state, reason: row.reason ?? null, asOf: Number(row.as_of), windowDays: Number(row.window_days),
  detail: JSON.parse(row.detail), retryAt: Number(row.retry_at), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
}) : null;
const itemView = row => Object.freeze({ licenseId: row.license_id, selected: Number(row.selected) === 1, verdict: row.verdict ?? null, leaseRef: row.lease_ref ?? null, evidence: JSON.parse(row.evidence) });
const attemptView = row => Object.freeze({ seq: Number(row.seq), licenseId: row.license_id, leaseRef: row.lease_ref, state: row.state, reason: row.reason ?? null, updatedAt: Number(row.updated_at) });

/**
 * The key for `lease_ref`. A deployment holds either one storage key or a
 * rotation keyring, and during a rotation everything new is bound to the new
 * key. A reference therefore stays the same once that key is the only one.
 */
export function leaseRefKey(storageKey) {
  const material = resolveStorageKey(storageKey);
  return createHmac("sha256", isStorageKeyring(material) ? material.v2 : material).update("nodehub/agent/lease-ref/v1", "utf8").digest();
}

export function createAgentLeaseStore({ db, now = () => Date.now() } = {}) {
  if (!db?.prepare) throw unavailable();
  const changed = async statement => {
    const result = await statement.run();
    if (result?.success === false) throw unavailable();
    return Number(result?.meta?.changes ?? 0);
  };
  const batch = async statements => {
    for (const part of chunks(statements)) for (const result of await db.batch(part)) if (result?.success === false) throw unavailable();
  };
  const all = async statement => (await statement.all()).results ?? [];
  // A lock is a claim on one stepper for a bounded time. It fences every save.
  const acquire = (table, key) => async ({ id, accountId, subjectId, lockId, lockMs }) => {
    const at = now();
    return await changed(db.prepare(`UPDATE ${table} SET lock_id = ?, lock_until = ?, updated_at = ? WHERE ${key} = ? AND account_id = ? AND subject_id = ? AND lock_until <= ? AND retry_at <= ?`)
      .bind(lockId, at + lockMs, at, id, accountId, subjectId, at, at)) === 1;
  };

  return Object.freeze({
    // --- reviews ---------------------------------------------------------
    async createReview({ id, accountId, subjectId, sessionId, asOf, windowDays, detail, items }) {
      const at = now();
      // Written as incomplete, filled, and only then readable as 'surveyed'.
      await batch([db.prepare("INSERT INTO agent_lease_reviews (id, account_id, subject_id, session_id, state, reason, as_of, window_days, detail, created_at, updated_at) VALUES (?, ?, ?, ?, 'failed', 'incomplete', ?, ?, ?, ?, ?)")
        .bind(id, accountId, subjectId, sessionId, asOf, windowDays, JSON.stringify(detail), at, at)]);
      await batch(chunks(items, 20).map(part => db.prepare(`INSERT INTO agent_lease_review_items (review_id, license_id, evidence) VALUES ${part.map(() => "(?, ?, ?)").join(", ")}`)
        .bind(...part.flatMap(item => [id, item.licenseId, JSON.stringify(item.evidence)]))));
      if (await changed(db.prepare("UPDATE agent_lease_reviews SET state = 'surveyed', reason = NULL, updated_at = ? WHERE id = ? AND state = 'failed' AND reason = 'incomplete'").bind(now(), id)) !== 1) throw unavailable();
      return this.getReview({ id, accountId, subjectId });
    },
    async countReviews({ accountId, since }) {
      return Number((await db.prepare("SELECT COUNT(*) AS n FROM agent_lease_reviews WHERE account_id = ? AND created_at > ?").bind(accountId, since).first())?.n ?? 0);
    },
    async pruneReviews({ accountId, before }) {
      // Keep any review a revoke refers to: it is the evidence for that revoke.
      await changed(db.prepare("DELETE FROM agent_lease_reviews WHERE account_id = ? AND created_at < ? AND NOT EXISTS (SELECT 1 FROM agent_lease_batches b WHERE b.review_id = agent_lease_reviews.id)").bind(accountId, before));
    },
    async getReview({ id, accountId, subjectId }) {
      return reviewView(await db.prepare("SELECT * FROM agent_lease_reviews WHERE id = ? AND account_id = ? AND subject_id = ?").bind(id, accountId, subjectId).first());
    },
    acquireReview: acquire("agent_lease_reviews", "id"),
    async releaseReview({ id, lockId, retryAt = 0 }) {
      await changed(db.prepare("UPDATE agent_lease_reviews SET lock_id = NULL, lock_until = 0, retry_at = ? WHERE id = ? AND lock_id = ?").bind(retryAt, id, lockId));
    },
    /** Moves a surveyed review to 'checking' with the chosen rule. Only the lock holder can, so two rules never mix. */
    async startChecking({ id, accountId, subjectId, lockId, detail, selected }) {
      await batch([db.prepare("UPDATE agent_lease_review_items SET selected = 0 WHERE review_id = ? AND EXISTS (SELECT 1 FROM agent_lease_reviews r WHERE r.id = ? AND r.account_id = ? AND r.subject_id = ? AND r.state = 'surveyed' AND r.lock_id = ?)").bind(id, id, accountId, subjectId, lockId)]);
      await batch(chunks(selected, 60).map(part => db.prepare(`UPDATE agent_lease_review_items SET selected = 1 WHERE review_id = ? AND verdict IS NULL AND license_id IN (${part.map(() => "?").join(", ")}) AND EXISTS (SELECT 1 FROM agent_lease_reviews r WHERE r.id = ? AND r.state = 'surveyed' AND r.lock_id = ?)`).bind(id, ...part, id, lockId)));
      return await changed(db.prepare("UPDATE agent_lease_reviews SET state = 'checking', detail = ?, updated_at = ? WHERE id = ? AND account_id = ? AND subject_id = ? AND state = 'surveyed' AND lock_id = ?").bind(JSON.stringify(detail), now(), id, accountId, subjectId, lockId)) === 1;
    },
    async saveReview({ id, lockId, state, reason = null, detail }) {
      return await changed(db.prepare("UPDATE agent_lease_reviews SET state = ?, reason = ?, detail = ?, updated_at = ? WHERE id = ? AND lock_id = ?").bind(state, reason, JSON.stringify(detail), now(), id, lockId)) === 1;
    },
    async openItems({ id, limit }) {
      return (await all(db.prepare("SELECT * FROM agent_lease_review_items WHERE review_id = ? AND selected = 1 AND verdict IS NULL ORDER BY license_id LIMIT ?").bind(id, limit))).map(itemView);
    },
    async saveItems({ id, lockId, items }) {
      if (!items.length) return;
      // Fenced by the lock: a stepper that lost its claim writes nothing.
      await batch(items.map(item => db.prepare("UPDATE agent_lease_review_items SET verdict = ?, lease_ref = ?, evidence = ? WHERE review_id = ? AND license_id = ? AND verdict IS NULL AND EXISTS (SELECT 1 FROM agent_lease_reviews r WHERE r.id = ? AND r.lock_id = ?)")
        .bind(item.verdict, item.leaseRef ?? null, JSON.stringify(item.evidence), id, item.licenseId, id, lockId)));
    },
    async surveyItems({ id }) {
      return (await all(db.prepare("SELECT * FROM agent_lease_review_items WHERE review_id = ? ORDER BY license_id").bind(id))).map(itemView);
    },
    async getItem({ id, licenseId }) {
      const row = await db.prepare("SELECT * FROM agent_lease_review_items WHERE review_id = ? AND license_id = ? AND selected = 1").bind(id, licenseId).first();
      return row ? itemView(row) : null;
    },
    async getItems({ id, licenseIds }) {
      const rows = [];
      for (const part of chunks(licenseIds, 60)) rows.push(...await all(db.prepare(`SELECT * FROM agent_lease_review_items WHERE review_id = ? AND license_id IN (${part.map(() => "?").join(", ")})`).bind(id, ...part)));
      return rows.map(itemView);
    },
    async counts({ id }) {
      const rows = await all(db.prepare("SELECT COALESCE(verdict, 'open') AS verdict, COUNT(*) AS n FROM agent_lease_review_items WHERE review_id = ? AND selected = 1 GROUP BY verdict").bind(id));
      return Object.fromEntries(rows.map(row => [row.verdict, Number(row.n)]));
    },
    async listItems({ id, verdict = null, after = "", limit = 500 }) {
      const rows = verdict === null
        ? await all(db.prepare("SELECT * FROM agent_lease_review_items WHERE review_id = ? AND selected = 1 AND license_id > ? ORDER BY license_id LIMIT ?").bind(id, after, limit))
        : await all(db.prepare("SELECT * FROM agent_lease_review_items WHERE review_id = ? AND selected = 1 AND verdict = ? AND license_id > ? ORDER BY license_id LIMIT ?").bind(id, verdict, after, limit));
      return rows.map(itemView);
    },

    // --- revokes ---------------------------------------------------------
    async createBatch({ actionId, reviewId, accountId, subjectId, items }) {
      const at = now();
      await batch([db.prepare("INSERT INTO agent_lease_batches (action_id, review_id, account_id, subject_id, state, created_at, updated_at) VALUES (?, ?, ?, ?, 'proposed', ?, ?)").bind(actionId, reviewId, accountId, subjectId, at, at)]);
      await batch(chunks(items, 12).map((part, index) => db.prepare(`INSERT INTO agent_lease_attempts (action_id, seq, account_id, license_id, lease_ref, state, updated_at) VALUES ${part.map(() => "(?, ?, ?, ?, ?, 'queued', ?)").join(", ")}`)
        .bind(...part.flatMap((item, offset) => [actionId, index * 12 + offset, accountId, item.licenseId, item.leaseRef, at]))));
    },
    async getBatch({ actionId, accountId, subjectId }) {
      const row = await db.prepare("SELECT * FROM agent_lease_batches WHERE action_id = ? AND account_id = ? AND subject_id = ?").bind(actionId, accountId, subjectId).first();
      return row ? Object.freeze({ actionId: row.action_id, reviewId: row.review_id, state: row.state, reason: row.reason ?? null, retryAt: Number(row.retry_at), lockUntil: Number(row.lock_until), updatedAt: Number(row.updated_at) }) : null;
    },
    async acquireBatch({ actionId, ...rest }) { return acquire("agent_lease_batches", "action_id")({ id: actionId, ...rest }); },
    async releaseBatch({ actionId, lockId, retryAt = 0 }) {
      await changed(db.prepare("UPDATE agent_lease_batches SET lock_id = NULL, lock_until = 0, retry_at = ? WHERE action_id = ? AND lock_id = ?").bind(retryAt, actionId, lockId));
    },
    async setBatch({ actionId, accountId, subjectId, from, state, reason = null }) {
      return await changed(db.prepare(`UPDATE agent_lease_batches SET state = ?, reason = ?, updated_at = ? WHERE action_id = ? AND account_id = ? AND subject_id = ? AND state IN (${from.map(() => "?").join(", ")})`).bind(state, reason, now(), actionId, accountId, subjectId, ...from)) === 1;
    },
    async nextAttempts({ actionId, state, limit }) {
      return (await all(db.prepare("SELECT * FROM agent_lease_attempts WHERE action_id = ? AND state = ? ORDER BY seq LIMIT ?").bind(actionId, state, limit))).map(attemptView);
    },
    async recentDispatched({ actionId, limit }) {
      return (await all(db.prepare("SELECT * FROM agent_lease_attempts WHERE action_id = ? AND state IN ('revoked', 'failed', 'unconfirmed') ORDER BY seq DESC LIMIT ?").bind(actionId, limit))).map(attemptView);
    },
    /**
     * 'conflict' means this license already has an unresolved or fresh end, here or
     * on the Grok stale-revoke path; nothing may be sent. One statement decides it,
     * and Grok's own claim (d1-grok-stale-revoke-store.mjs) checks this table the
     * same way, so the two paths cannot both hold a license.
     */
    async beginDispatch({ actionId, seq, lockId, accountId, subjectId, sessionProof = null }) {
      const at = now(), fresh = new Date(at - FRESH_END_MS).toISOString();
      const grok = `SELECT 1 FROM grok_stale_revoke_attempts g JOIN agent_lease_attempts a ON a.account_id = g.tenant_id AND a.license_id = g.license_id
        WHERE a.action_id = ? AND a.seq = ? AND (g.state IN ('dispatching', 'unconfirmed') OR g.state = 'revoked' AND g.updated_at > ?)`;
      // A sign-out on another instance is only visible here. Same fence as a message send.
      const live = sessionProof === null ? "" : ` AND EXISTS (SELECT 1 FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.id = ? AND s.account_id = ? AND s.unetwork_subject = ?
          AND s.expires_at > ? AND s.access_expires_at > ? AND a.status = 'active' AND a.unetwork_subject = ? AND a.wallet_address = lower(s.wallet_address))`;
      const proof = sessionProof === null ? [] : [sessionProof.id, accountId, subjectId, at, at + 30_000, subjectId];
      try {
        if (await changed(db.prepare(`UPDATE agent_lease_attempts SET state = 'dispatching', updated_at = ? WHERE action_id = ? AND seq = ? AND state = 'queued'
          AND EXISTS (SELECT 1 FROM agent_lease_batches b WHERE b.action_id = ? AND b.lock_id = ? AND b.lock_until > ? AND b.state = 'running') AND NOT EXISTS (${grok})${live}`)
          .bind(at, actionId, seq, actionId, lockId, at, actionId, seq, fresh, ...proof)) === 1) return "claimed";
        return await db.prepare(grok).bind(actionId, seq, fresh).first() ? "conflict" : "lost";
      } catch (error) {
        if (/UNIQUE|constraint/i.test(`${error?.message ?? ""} ${error?.cause?.message ?? ""}`)) return "conflict";
        throw error;
      }
    },
    async settleAttempt({ actionId, seq, from, state, reason = null }) {
      return await changed(db.prepare("UPDATE agent_lease_attempts SET state = ?, reason = ?, updated_at = ? WHERE action_id = ? AND seq = ? AND state = ?").bind(state, reason, now(), actionId, seq, from)) === 1;
    },
    async attemptCounts({ actionId }) {
      const rows = await all(db.prepare("SELECT state, COUNT(*) AS n FROM agent_lease_attempts WHERE action_id = ? GROUP BY state").bind(actionId));
      return Object.fromEntries(rows.map(row => [row.state, Number(row.n)]));
    },
    async attemptReasons({ actionId }) {
      const rows = await all(db.prepare("SELECT reason, COUNT(*) AS n FROM agent_lease_attempts WHERE action_id = ? AND reason IS NOT NULL GROUP BY reason").bind(actionId));
      return Object.fromEntries(rows.map(row => [row.reason, Number(row.n)]));
    },
    async listAttempts({ actionId, after = -1, limit = 500 }) {
      return (await all(db.prepare("SELECT * FROM agent_lease_attempts WHERE action_id = ? AND seq > ? ORDER BY seq LIMIT ?").bind(actionId, after, limit))).map(attemptView);
    },
    /** Unresolved ends of the same license from any path. Throws when it cannot be proven. */
    async unresolved({ accountId, licenseId }) {
      const rows = await all(db.prepare(`SELECT action_id, seq, lease_ref, state FROM agent_lease_attempts WHERE account_id = ? AND license_id = ? AND state IN ('dispatching', 'unconfirmed')
        UNION ALL SELECT NULL, NULL, NULL, state FROM grok_stale_revoke_attempts WHERE tenant_id = ? AND license_id = ? AND state IN ('dispatching', 'unconfirmed')`).bind(accountId, licenseId, accountId, licenseId));
      return rows.map(row => Object.freeze({ actionId: row.action_id ?? null, seq: row.seq === null ? null : Number(row.seq), leaseRef: row.lease_ref ?? null, state: row.state }));
    },
  });
}
