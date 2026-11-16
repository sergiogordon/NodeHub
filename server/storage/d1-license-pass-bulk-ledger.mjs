// A pending key never expires: a process may have dispatched before dying.
// Keys and targets are hashes, and neither provider responses nor codes are stored.
export function createD1BulkItemLedger(db) {
  if (!db || typeof db.prepare !== 'function') throw new TypeError('BULK_LEDGER_UNAVAILABLE');
  return Object.freeze({
    async beginAudit({ auditId, keyHash, targetHash, dryRun, at }) {
      const row = await db.prepare(`INSERT INTO license_pass_bulk_item_audit
        (audit_id, key_hash, target_hash, dry_run, status, started_at)
        VALUES (?, ?, ?, ?, 'pending', ?) RETURNING audit_id`)
        .bind(auditId, keyHash, targetHash, dryRun ? 1 : 0, at).first();
      return Boolean(row);
    },
    async reserve({ keyHash, targetHash, at }) {
      const inserted = await db.prepare(`INSERT INTO license_pass_bulk_item_keys
        (key_hash, target_hash, state, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?)
        ON CONFLICT(key_hash) DO NOTHING RETURNING key_hash`).bind(keyHash, targetHash, at, at).first();
      if (inserted) return { acquired: true };
      const prior = await db.prepare('SELECT target_hash, state, result_reason FROM license_pass_bulk_item_keys WHERE key_hash = ?').bind(keyHash).first();
      if (!prior) throw new Error('BULK_LEDGER_UNAVAILABLE');
      if (prior.target_hash !== targetHash) return { acquired: false, status: 'refused' };
      return { acquired: false, status: prior.state === 'pending' ? 'unknown_retry' : prior.state,
        ...(prior.state === 'skipped' ? { reason: prior.result_reason } : {}) };
    },
    async finish({ keyHash, targetHash, status, reason, at }) {
      const safeReasons = ['ineligible', 'invalid_id', 'duplicate', 'not_found', 'read_unavailable', 'local_ineligible', 'not_owned', 'dry_run', 'quarantine_unavailable'];
      if (!['created', 'revoked', 'refused', 'unknown_retry', 'skipped'].includes(status)
        || (status === 'skipped' && !safeReasons.includes(reason))) throw new TypeError('BULK_LEDGER_INVALID');
      const row = await db.prepare(`UPDATE license_pass_bulk_item_keys SET state = ?, result_reason = ?, updated_at = ?
        WHERE key_hash = ? AND target_hash = ? AND state = 'pending' RETURNING key_hash`)
        .bind(status, status === 'skipped' ? reason : null, at, keyHash, targetHash).first();
      return Boolean(row);
    },
    async finishAudit({ auditId, status, at }) {
      if (!['created', 'revoked', 'refused', 'unknown_retry', 'skipped'].includes(status)) throw new TypeError('BULK_LEDGER_INVALID');
      const row = await db.prepare(`UPDATE license_pass_bulk_item_audit SET status = ?, finished_at = ?
        WHERE audit_id = ? AND status = 'pending' RETURNING audit_id`).bind(status, at, auditId).first();
      return Boolean(row);
    },
  });
}
