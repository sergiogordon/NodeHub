export function createD1GrokBulkStaleReportStore(db) {
  const stmt = (sql, ...args) => db.prepare(sql).bind(...args);
  const scope = "tenant_id = ? AND run_id = ?";
  const runs = "grok_bulk_stale_report_runs";
  const items = "grok_bulk_stale_report_items";

  return {
    create(tenantId, runId, asOf) {
      return stmt(`INSERT INTO ${runs} (tenant_id, run_id, as_of_ms) VALUES (?, ?, ?)
        ON CONFLICT DO NOTHING`, tenantId, runId, asOf).run();
    },
    find(tenantId, runId, includeCounts = false) {
      return stmt(`SELECT as_of_ms, leased_count, inventory_offset, inventory_done, page_index,
        finished_at_ms, (page IS NOT NULL) AS page_pending
        ${includeCounts ? `, (SELECT json_group_object(reason, total) FROM (
          SELECT reason, count(*) AS total FROM ${items} WHERE ${scope} GROUP BY reason
        )) AS counts` : ""}
        FROM ${runs} WHERE ${scope}`, ...(includeCounts ? [tenantId, runId] : []), tenantId, runId).first();
    },
    acquire(tenantId, runId, lockId, now, lockUntil) {
      // D1 serializes the update, so even different runs for the tenant share
      // one provider reader and observe the same Retry-After cooldown.
      return stmt(`UPDATE ${runs} SET lock_id = ?, lock_until_ms = ?
        WHERE ${scope} AND finished_at_ms IS NULL AND NOT EXISTS (
          SELECT 1 FROM ${runs} WHERE tenant_id = ? AND (lock_until_ms > ? OR retry_at_ms > ?)
        ) RETURNING *`, lockId, lockUntil, tenantId, runId, tenantId, now, now).first();
    },
    async retryAt(tenantId) {
      const row = await stmt(`SELECT max(retry_at_ms) AS retry_at_ms
        FROM ${runs} WHERE tenant_id = ?`, tenantId).first();
      return row?.retry_at_ms ?? 0;
    },
    release(tenantId, runId, lockId) {
      return stmt(`UPDATE ${runs} SET lock_id = NULL, lock_until_ms = 0 WHERE ${scope} AND lock_id = ?`,
        tenantId, runId, lockId).run();
    },
    async save(tenantId, runId, lockId, now, progress, results) {
      const written = stmt(`INSERT INTO ${items} (tenant_id, run_id, license_id, reason, evidence)
        SELECT r.tenant_id, r.run_id, json_extract(j.value, '$.license_id'),
          coalesce(json_extract(j.value, '$.hold_reason'), 'eligible'), j.value
        FROM ${runs} r, json_each(?) j WHERE r.tenant_id = ? AND r.run_id = ? AND r.lock_id = ? AND r.lock_until_ms > ?
        ON CONFLICT DO NOTHING`, JSON.stringify(results), tenantId, runId, lockId, now);
      const moved = stmt(`UPDATE ${runs} SET
        leased_ids = CASE WHEN ? IS NOT NULL THEN NULL ELSE coalesce(?, leased_ids) END,
        leased_count = coalesce(?, leased_count), inventory_offset = ?, inventory_done = ?,
        page = ?, page_index = ?, retry_at_ms = ?, finished_at_ms = ?,
        lock_id = NULL, lock_until_ms = 0 WHERE ${scope} AND lock_id = ? AND lock_until_ms > ?`,
      progress.finishedAt, progress.leasedIds, progress.leasedCount, progress.offset, progress.inventoryDone,
      progress.page, progress.pageIndex, progress.retryAt, progress.finishedAt, tenantId, runId, lockId, now);
      const [, moveResult] = await db.batch([written, moved]);
      return moveResult.meta.changes === 1;
    },
    async unreported(tenantId, runId, ids, limit) {
      const { results } = await stmt(`SELECT j.value AS id FROM json_each(?) j
        WHERE NOT EXISTS (SELECT 1 FROM ${items} WHERE ${scope} AND license_id = j.value)
        ORDER BY j.key LIMIT ?`, JSON.stringify(ids), tenantId, runId, limit).all();
      return results.map(row => row.id);
    },
    async licensePassIds(tenantId, ids) {
      const { results } = await stmt(`WITH ids AS (SELECT value AS id FROM json_each(?))
        SELECT license_id FROM license_pass_pool WHERE tenant_id = ? AND license_id IN (SELECT id FROM ids)
        UNION
        SELECT license_id FROM license_pass_reservations WHERE tenant_id = ? AND license_id IN (SELECT id FROM ids)
        UNION
        SELECT license_id FROM license_pass_ready_leases WHERE tenant_id = ? AND license_id IN (SELECT id FROM ids)`,
      JSON.stringify(ids), tenantId, tenantId, tenantId).all();
      return new Set(results.map(row => row.license_id));
    },
    async results(tenantId, runId) {
      const { results } = await stmt(`SELECT evidence FROM ${items} WHERE ${scope} ORDER BY license_id`,
        tenantId, runId).all();
      return results.map(row => JSON.parse(row.evidence));
    },
  };
}
