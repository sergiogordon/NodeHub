import { createHash } from "node:crypto";
import { clampGrokAudienceScanCounts } from "../messaging-mass-recipients.mjs";
import { assertD1BoundParamCount, d1MultiRowChunkSize } from "./d1-bound-params.mjs";

const DRAFT_ID = /^[A-Za-z0-9_-]{43}$/;
const AUDIENCE = /^[a-z0-9_]{1,80}$/;
const LICENSE = /^[^\u0000-\u001F\u007F]{1,128}$/;
export const GROK_BROADCAST_STORE_MAX_PENDING_BATCH = 5000;
const GROK_AUDIENCE_MEMBER_PARAMS_PER_ROW = 5;
/** Multi-row INSERT chunk size (5 columns × 20 rows = 100 D1 bound params). */
export const GROK_AUDIENCE_MEMBER_INSERT_CHUNK = d1MultiRowChunkSize(GROK_AUDIENCE_MEMBER_PARAMS_PER_ROW);
export const GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT = 50;

function chunkRows(rows, size) {
  const groups = [];
  for (let index = 0; index < rows.length; index += size) groups.push(rows.slice(index, index + size));
  return groups;
}

export function grokAudienceSegmentBatchStatementCount(memberCount, chunkSize = GROK_AUDIENCE_MEMBER_INSERT_CHUNK) {
  const inserts = memberCount > 0 ? Math.ceil(memberCount / chunkSize) : 0;
  return 2 + inserts;
}

export function grokAudienceSegmentBatchCallCount(memberCount, chunkSize = GROK_AUDIENCE_MEMBER_INSERT_CHUNK) {
  const statements = grokAudienceSegmentBatchStatementCount(memberCount, chunkSize);
  return Math.ceil(statements / GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT);
}

async function runStatementBatches(db, statements) {
  for (let offset = 0; offset < statements.length; offset += GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT) {
    const slice = statements.slice(offset, offset + GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT);
    await db.batch(slice);
  }
}

function invalid(code = "GROK_BROADCAST_STORAGE_INVALID") {
  return Object.assign(new Error(code), { code });
}

function stamp(now) {
  const date = new Date(now());
  if (!Number.isFinite(date.getTime())) throw invalid();
  return date.toISOString();
}

function bodyHash(body) {
  return createHash("sha256").update(body).digest("hex");
}

function draftOf(row) {
  if (!row) return null;
  return {
    tenantId: row.tenant_id,
    draftId: row.draft_id,
    audience: row.audience,
    body: row.body,
    bodyHash: row.body_hash,
    recipientCount: row.recipient_count,
    sentCount: row.sent_count,
    failedCount: row.failed_count,
    pendingCount: row.pending_count,
    state: row.state,
    sendConfirmed: row.send_confirmed === 1,
    autoSend: row.auto_send === 1,
    lintIssues: row.lint_issues ? JSON.parse(row.lint_issues) : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function cacheOf(row) {
  if (!row) return null;
  return {
    tenantId: row.tenant_id,
    sourceRowCount: row.source_row_count,
    boundLeasedTotal: row.bound_leased_total,
    checkedLicenses: row.checked_licenses,
    fetchedAt: row.fetched_at,
    expiresAt: Date.parse(row.expires_at),
    verificationCompleted: row.verification_completed === 1,
  };
}

function scanOf(row) {
  if (!row) return null;
  let selectedUloIds;
  try { selectedUloIds = JSON.parse(row.selected_ulo_ids); } catch { selectedUloIds = []; }
  if (!Array.isArray(selectedUloIds)) selectedUloIds = [];
  return {
    tenantId: row.tenant_id,
    audience: row.audience,
    state: row.state,
    cursorLicenseId: row.cursor_license_id ?? null,
    boundLeasedTotal: row.bound_leased_total,
    checkedLicenses: row.checked_licenses,
    eligibleRecipients: row.eligible_recipients,
    eligibleUlos: row.eligible_ulos,
    selectedUloIds,
    updatedAt: row.updated_at,
  };
}

export function createD1GrokBroadcastStore({ db, now = Date.now } = {}) {
  if (!db?.prepare || typeof db.batch !== "function") throw invalid();

  const first = async (sql, ...params) => db.prepare(sql).bind(...params).first();
  const all = async (sql, ...params) => {
    const result = await db.prepare(sql).bind(...params).all();
    if (!result?.results) throw invalid();
    return result.results;
  };
  const run = async (sql, ...params) => db.prepare(sql).bind(...params).run();

  return Object.freeze({
    kind: "d1",
    async hydrate() {},
    async flush() {},

    async countOutboxPreviewsSince({ tenantId, sinceMs }) {
      const row = await first(
        "SELECT COUNT(*) AS count FROM messaging_outbox WHERE tenant_id = ? AND created_at > ?",
        tenantId, sinceMs,
      );
      return Number(row?.count ?? 0);
    },

    async getAudienceCache({ tenantId }) {
      return cacheOf(await first("SELECT * FROM grok_broadcast_audience_cache WHERE tenant_id = ?", tenantId));
    },

    async setAudienceCache({ tenantId, sourceRowCount, boundLeasedTotal, checkedLicenses, fetchedAt, expiresAt, verificationCompleted }) {
      const at = stamp(now);
      const fetched = typeof fetchedAt === "string" ? fetchedAt : at;
      const expires = typeof expiresAt === "number" ? new Date(expiresAt).toISOString() : expiresAt;
      await run(
        `INSERT INTO grok_broadcast_audience_cache
          (tenant_id, source_row_count, bound_leased_total, checked_licenses, fetched_at, expires_at, verification_completed)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id) DO UPDATE SET
          source_row_count = excluded.source_row_count,
          bound_leased_total = excluded.bound_leased_total,
          checked_licenses = excluded.checked_licenses,
          fetched_at = excluded.fetched_at,
          expires_at = excluded.expires_at,
          verification_completed = CASE
            WHEN excluded.verification_completed = 1 THEN 1
            ELSE grok_broadcast_audience_cache.verification_completed
          END`,
        tenantId,
        sourceRowCount,
        boundLeasedTotal,
        checkedLicenses,
        fetched,
        expires,
        verificationCompleted ? 1 : 0,
      );
      return this.getAudienceCache({ tenantId });
    },

    async setAudienceVerificationCompleted({ tenantId }) {
      await run(
        "UPDATE grok_broadcast_audience_cache SET verification_completed = 1 WHERE tenant_id = ?",
        tenantId,
      );
      return this.getAudienceCache({ tenantId });
    },

    async replaceAudienceBundle({ tenantId, segments, members }) {
      const at = stamp(now);
      for (const [audience, segment] of Object.entries(segments ?? {})) {
        const rows = members?.[audience] ?? [];
        const counts = clampGrokAudienceScanCounts({
          boundLeasedTotal: segment.boundLeasedLicenses ?? segment.boundLeasedTotal ?? 0,
          checkedLicenses: segment.checkedLicenses ?? 0,
          eligibleRecipients: segment.eligibleRecipients ?? rows.length,
          eligibleUlos: segment.eligibleUlos ?? 0,
        });
        const statements = [
          db.prepare("DELETE FROM grok_broadcast_audience_members WHERE tenant_id = ? AND audience = ?").bind(tenantId, audience),
          db.prepare(
            `INSERT INTO grok_broadcast_audience_scans
              (tenant_id, audience, state, cursor_license_id, bound_leased_total, checked_licenses, eligible_recipients, eligible_ulos, selected_ulo_ids, updated_at)
             VALUES (?, ?, 'complete', NULL, ?, ?, ?, ?, '[]', ?)
             ON CONFLICT(tenant_id, audience) DO UPDATE SET
              state = 'complete', cursor_license_id = NULL, bound_leased_total = excluded.bound_leased_total,
              checked_licenses = excluded.checked_licenses, eligible_recipients = excluded.eligible_recipients,
              eligible_ulos = excluded.eligible_ulos, selected_ulo_ids = '[]', updated_at = excluded.updated_at`,
          ).bind(
            tenantId,
            audience,
            counts.boundLeasedTotal,
            counts.checkedLicenses,
            counts.eligibleRecipients,
            counts.eligibleUlos,
            at,
          ),
        ];
        for (const group of chunkRows(rows, GROK_AUDIENCE_MEMBER_INSERT_CHUNK)) {
          if (group.length === 0) continue;
          const placeholders = group.map(() => "(?, ?, ?, ?, ?)").join(", ");
          const params = [];
          for (const member of group) {
            if (!LICENSE.test(member.licenseId)) throw invalid();
            params.push(tenantId, audience, member.licenseId, member.alias ?? null, at);
          }
          assertD1BoundParamCount(params.length, { context: "grok_broadcast_audience_members" });
          statements.push(db.prepare(
            `INSERT OR REPLACE INTO grok_broadcast_audience_members (tenant_id, audience, license_id, alias, updated_at)
             VALUES ${placeholders}`,
          ).bind(...params));
        }
        await runStatementBatches(db, statements);
      }
    },

    async getAudienceScan({ tenantId, audience }) {
      return scanOf(await first(
        "SELECT * FROM grok_broadcast_audience_scans WHERE tenant_id = ? AND audience = ?",
        tenantId, audience,
      ));
    },

    async resetAudienceScan({ tenantId, audience }) {
      const at = stamp(now);
      await run("DELETE FROM grok_broadcast_audience_members WHERE tenant_id = ? AND audience = ?", tenantId, audience);
      await run(
        `INSERT INTO grok_broadcast_audience_scans
          (tenant_id, audience, state, cursor_license_id, bound_leased_total, checked_licenses, eligible_recipients, eligible_ulos, selected_ulo_ids, updated_at)
         VALUES (?, ?, 'in_progress', NULL, 0, 0, 0, 0, '[]', ?)
         ON CONFLICT(tenant_id, audience) DO UPDATE SET
          state = 'in_progress', cursor_license_id = NULL, bound_leased_total = 0, checked_licenses = 0,
          eligible_recipients = 0, eligible_ulos = 0, selected_ulo_ids = '[]', updated_at = excluded.updated_at`,
        tenantId, audience, at,
      );
      return this.getAudienceScan({ tenantId, audience });
    },

    async updateAudienceScan({ tenantId, audience, patch }) {
      const current = await this.getAudienceScan({ tenantId, audience });
      if (!current) throw invalid();
      const at = stamp(now);
      const next = {
        state: patch.state ?? current.state,
        cursorLicenseId: patch.cursorLicenseId === undefined ? current.cursorLicenseId : patch.cursorLicenseId,
        boundLeasedTotal: patch.boundLeasedTotal ?? current.boundLeasedTotal,
        checkedLicenses: patch.checkedLicenses ?? current.checkedLicenses,
        eligibleRecipients: patch.eligibleRecipients ?? current.eligibleRecipients,
        eligibleUlos: patch.eligibleUlos ?? current.eligibleUlos,
        selectedUloIds: patch.selectedUloIds ?? current.selectedUloIds,
      };
      await run(
        `UPDATE grok_broadcast_audience_scans SET state = ?, cursor_license_id = ?, bound_leased_total = ?,
          checked_licenses = ?, eligible_recipients = ?, eligible_ulos = ?, selected_ulo_ids = ?, updated_at = ?
         WHERE tenant_id = ? AND audience = ?`,
        next.state, next.cursorLicenseId, next.boundLeasedTotal, next.checkedLicenses, next.eligibleRecipients,
        next.eligibleUlos, JSON.stringify(next.selectedUloIds), at, tenantId, audience,
      );
      return this.getAudienceScan({ tenantId, audience });
    },

    async appendAudienceMembers({ tenantId, audience, members }) {
      if (!Array.isArray(members) || members.length === 0) return 0;
      const at = stamp(now);
      let added = 0;
      for (const member of members) {
        if (!LICENSE.test(member.licenseId)) throw invalid();
        const result = await run(
          `INSERT OR IGNORE INTO grok_broadcast_audience_members (tenant_id, audience, license_id, alias, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          tenantId, audience, member.licenseId, member.alias ?? null, at,
        );
        if (result?.meta?.changes === 1) added += 1;
      }
      return added;
    },

    async listAudienceMembers({ tenantId, audience, limit }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > GROK_BROADCAST_STORE_MAX_PENDING_BATCH) throw invalid();
      const rows = await all(
        `SELECT license_id, alias FROM grok_broadcast_audience_members
         WHERE tenant_id = ? AND audience = ? ORDER BY license_id ASC LIMIT ?`,
        tenantId, audience, limit,
      );
      return rows.map(row => ({ licenseId: row.license_id, alias: row.alias ?? null }));
    },

    async insertDraft({ tenantId, draftId, audience, body, recipients, lintIssues }) {
      if (!DRAFT_ID.test(draftId) || !AUDIENCE.test(audience) || typeof body !== "string" || !body) throw invalid();
      if (!Array.isArray(recipients) || recipients.length === 0) throw invalid("GROK_BROADCAST_EMPTY_AUDIENCE");
      if (recipients.length > GROK_BROADCAST_STORE_MAX_PENDING_BATCH) throw invalid("GROK_BROADCAST_RECIPIENT_CAP");
      const hash = bodyHash(body);
      const at = stamp(now);
      const issues = JSON.stringify(lintIssues ?? []);
      try {
        await run(
          `INSERT INTO grok_broadcast_drafts
            (tenant_id, draft_id, audience, body, body_hash, recipient_count, sent_count, failed_count, pending_count, state, lint_issues, send_confirmed, auto_send, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, 'pending', ?, 0, 0, ?, ?)`,
          tenantId, draftId, audience, body, hash, recipients.length, recipients.length, issues, at, at,
        );
      } catch (error) {
        if (/UNIQUE constraint failed/i.test(error?.message ?? "")) throw invalid("GROK_BROADCAST_DUPLICATE_DRAFT");
        throw error;
      }
      for (const recipient of recipients) {
        if (!LICENSE.test(recipient.licenseId)) throw invalid();
        await run(
          `INSERT INTO grok_broadcast_recipients (tenant_id, draft_id, license_id, state, message_id, error_code, updated_at)
           VALUES (?, ?, ?, 'pending', NULL, NULL, ?)`,
          tenantId, draftId, recipient.licenseId, at,
        );
      }
      return draftOf(await first("SELECT * FROM grok_broadcast_drafts WHERE tenant_id = ? AND draft_id = ?", tenantId, draftId));
    },

    async getDraft({ tenantId, draftId }) {
      return draftOf(await first("SELECT * FROM grok_broadcast_drafts WHERE tenant_id = ? AND draft_id = ?", tenantId, draftId));
    },

    async listPendingRecipients({ tenantId, draftId, limit }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > GROK_BROADCAST_STORE_MAX_PENDING_BATCH) throw invalid();
      const rows = await all(
        `SELECT license_id FROM grok_broadcast_recipients
         WHERE tenant_id = ? AND draft_id = ? AND state = 'pending'
         ORDER BY license_id ASC LIMIT ?`,
        tenantId, draftId, limit,
      );
      return rows.map(row => row.license_id);
    },

    async markRecipient({ tenantId, draftId, licenseId, state, messageId = null, errorCode = null }) {
      const at = stamp(now);
      const result = await run(
        `UPDATE grok_broadcast_recipients
         SET state = ?, message_id = ?, error_code = ?, updated_at = ?
         WHERE tenant_id = ? AND draft_id = ? AND license_id = ? AND state = 'pending'`,
        state, messageId, errorCode, at, tenantId, draftId, licenseId,
      );
      if (result?.meta?.changes !== 1) return false;
      const delta = state === "sent" ? { sent: 1, failed: 0, pending: -1 } : { sent: 0, failed: 1, pending: -1 };
      await run(
        `UPDATE grok_broadcast_drafts
         SET sent_count = sent_count + ?, failed_count = failed_count + ?, pending_count = pending_count + ?, updated_at = ?
         WHERE tenant_id = ? AND draft_id = ?`,
        delta.sent, delta.failed, delta.pending, at, tenantId, draftId,
      );
      return true;
    },

    async setDraftState({ tenantId, draftId, state }) {
      const at = stamp(now);
      await run(
        "UPDATE grok_broadcast_drafts SET state = ?, updated_at = ? WHERE tenant_id = ? AND draft_id = ?",
        state, at, tenantId, draftId,
      );
    },

    async setDraftSendConfirmed({ tenantId, draftId, autoSend }) {
      const at = stamp(now);
      await run(
        "UPDATE grok_broadcast_drafts SET send_confirmed = 1, auto_send = ?, updated_at = ? WHERE tenant_id = ? AND draft_id = ?",
        autoSend ? 1 : 0, at, tenantId, draftId,
      );
    },

    async listAutoSendDrafts({ tenantId }) {
      const rows = await all(
        `SELECT draft_id FROM grok_broadcast_drafts
         WHERE tenant_id = ? AND auto_send = 1 AND send_confirmed = 1 AND state = 'sending' AND pending_count > 0
         ORDER BY updated_at ASC`,
        tenantId,
      );
      return rows.map(row => row.draft_id);
    },

    async listInProgressAudienceScans({ tenantId }) {
      const rows = await all(
        "SELECT audience FROM grok_broadcast_audience_scans WHERE tenant_id = ? AND state = 'in_progress' ORDER BY audience",
        tenantId,
      );
      return rows.map(row => row.audience);
    },

    async status({ tenantId, draftId }) {
      const draft = await this.getDraft({ tenantId, draftId });
      if (!draft) return null;
      return {
        draftId: draft.draftId,
        state: draft.state,
        audience: draft.audience,
        recipientCount: draft.recipientCount,
        sent: draft.sentCount,
        failed: draft.failedCount,
        pending: draft.pendingCount,
        autoSend: draft.autoSend,
        sendConfirmed: draft.sendConfirmed,
        updatedAt: draft.updatedAt,
      };
    },
  });
}
