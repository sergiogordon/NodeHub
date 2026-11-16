import { validatedPassTerms } from "../license-pass-policy.mjs";

export function createD1AdminTermsPreviews(db) {
  const decode = row => row ? { reservationId: row.reservation_id, terms: validatedPassTerms(JSON.parse(row.terms_json)), expiresAt: row.expires_at, started: row.started_at !== null } : null;
  return Object.freeze({
    async create({ id, tenantId, subjectId, walletAddress, reservationId, terms, expiresAt }) {
      const result = await db.prepare(`INSERT INTO license_pass_admin_terms_previews (id, tenant_id, subject_id, wallet_address, reservation_id, terms_json, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`).bind(id, tenantId, subjectId, walletAddress, reservationId, JSON.stringify(validatedPassTerms(terms)), expiresAt).run();
      return result.meta.changes === 1;
    },
    async read({ id, tenantId, subjectId, walletAddress }) {
      return decode(await db.prepare(`SELECT reservation_id, terms_json, expires_at, started_at FROM license_pass_admin_terms_previews
        WHERE id = ? AND tenant_id = ? AND subject_id = ? AND wallet_address = ?`).bind(id, tenantId, subjectId, walletAddress).first());
    },
    async claim({ id, tenantId, subjectId, walletAddress, now }) {
      const row = await db.prepare(`UPDATE license_pass_admin_terms_previews SET started_at = COALESCE(started_at, ?)
        WHERE id = ? AND tenant_id = ? AND subject_id = ? AND wallet_address = ? AND (started_at IS NOT NULL OR expires_at > ?)
        RETURNING reservation_id, terms_json, expires_at, started_at`).bind(now, id, tenantId, subjectId, walletAddress, now).first();
      return decode(row);
    },
  });
}

export async function reserveAdminAliasWrite(db, tenantId, now) {
  const row = await db.prepare(`INSERT INTO license_pass_admin_write_pacing (tenant_id, next_write_at) VALUES (?, ?)
    ON CONFLICT(tenant_id) DO UPDATE SET next_write_at = excluded.next_write_at
      WHERE license_pass_admin_write_pacing.next_write_at <= ? RETURNING tenant_id`)
    .bind(tenantId, now + 2000, now).first();
  return Boolean(row);
}

export async function deferAdminAliasWrites(db, tenantId, until) {
  await db.prepare(`UPDATE license_pass_admin_write_pacing SET next_write_at = MAX(next_write_at, ?) WHERE tenant_id = ?`).bind(until, tenantId).run();
}
