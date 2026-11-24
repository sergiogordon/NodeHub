import { createHash } from "node:crypto";
import { clampGrokAudienceScanCounts } from "../messaging-mass-recipients.mjs";
import { BULK_CHUNK_RAMP } from "../messaging-mass-send.mjs";
import { assertD1BoundParamCount, d1MultiRowChunkSize } from "./d1-bound-params.mjs";

const DRAFT_ID = /^[A-Za-z0-9_-]{43}$/;
const AUDIENCE = /^[a-z0-9_]{1,80}$/;
const LICENSE = /^[^\u0000-\u001F\u007F]{1,128}$/;
const CONFIRMATION_ID = /^[A-Za-z0-9_-]{43}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const RECIPIENT_STATES = new Set(["pending", "sending", "unconfirmed", "sent", "failed"]);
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
    bulkBatches: Number(row.bulk_batches ?? 0),
    nextBulkAt: row.next_bulk_at ?? null,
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

function recipientOf(row) {
  return {
    licenseId: row.license_id,
    leaseId: row.lease_id ?? null,
    conversationId: row.conversation_id ?? null,
    confirmationId: row.confirmation_id ?? null,
    state: row.state,
    errorCode: row.error_code ?? null,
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
  const recountStatement = (tenantId, draftId, at) => db.prepare(
    `UPDATE grok_broadcast_drafts SET
       sent_count = (SELECT COUNT(*) FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state = 'sent'),
       failed_count = (SELECT COUNT(*) FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state = 'failed'),
       pending_count = (SELECT COUNT(*) FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state IN ('pending', 'sending', 'unconfirmed')),
       updated_at = ?
     WHERE tenant_id = ? AND draft_id = ?`,
  ).bind(tenantId, draftId, tenantId, draftId, tenantId, draftId, at, tenantId, draftId);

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
      const licenseIds = recipients.map(recipient => recipient?.licenseId);
      if (licenseIds.some(licenseId => typeof licenseId !== "string" || !LICENSE.test(licenseId)) || new Set(licenseIds).size !== licenseIds.length) throw invalid();
      const hash = bodyHash(body);
      const at = stamp(now);
      const issues = JSON.stringify(lintIssues ?? []);
      const statements = [db.prepare(
        `INSERT INTO grok_broadcast_drafts
          (tenant_id, draft_id, audience, body, body_hash, recipient_count, sent_count, failed_count, pending_count, state, lint_issues, send_confirmed, auto_send, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, 'pending', ?, 0, 0, ?, ?)`,
      ).bind(tenantId, draftId, audience, body, hash, recipients.length, recipients.length, issues, at, at)];
      for (const recipient of recipients) {
        statements.push(db.prepare(
          `INSERT INTO grok_broadcast_recipients (tenant_id, draft_id, license_id, state, confirmation_id, message_id, error_code, updated_at)
           VALUES (?, ?, ?, 'pending', NULL, NULL, NULL, ?)`,
        ).bind(tenantId, draftId, recipient.licenseId, at));
      }
      try {
        await db.batch(statements);
      } catch (error) {
        if (/UNIQUE constraint failed/i.test(error?.message ?? "")) throw invalid("GROK_BROADCAST_DUPLICATE_DRAFT");
        throw error;
      }
      return draftOf(await first("SELECT * FROM grok_broadcast_drafts WHERE tenant_id = ? AND draft_id = ?", tenantId, draftId));
    },

    // Bodies of the newest broadcasts that may have reached a conversation.
    async listRecentBroadcastBodies({ tenantId, limit = 20 }) {
      const cap = Math.max(1, Math.min(50, Number.isInteger(limit) ? limit : 20));
      return (await all(
        `SELECT body FROM grok_broadcast_drafts WHERE tenant_id = ? AND state <> 'pending'
         ORDER BY created_at DESC LIMIT ?`,
        tenantId, cap,
      )).map(row => row.body).filter(body => typeof body === "string" && body);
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

    async listMutableRecipients({ tenantId, draftId }) {
      const rows = await all(
        `SELECT license_id, lease_id, conversation_id, confirmation_id, state, error_code
         FROM grok_broadcast_recipients
         WHERE tenant_id = ? AND draft_id = ? AND state IN ('pending', 'sending', 'unconfirmed')
         ORDER BY license_id ASC`,
        tenantId, draftId,
      );
      return rows.map(recipientOf);
    },

    async applyRecipientUpdates({ tenantId, draftId, updates }) {
      if (!Array.isArray(updates) || updates.length === 0) return 0;
      const at = stamp(now);
      const statements = updates.map(update => {
        if (!LICENSE.test(update.licenseId) || !RECIPIENT_STATES.has(update.state)) throw invalid();
        return db.prepare(
          `UPDATE grok_broadcast_recipients
           SET state = ?, lease_id = ?, conversation_id = ?, error_code = ?, updated_at = ?
           WHERE tenant_id = ? AND draft_id = ? AND license_id = ? AND state IN ('pending', 'sending', 'unconfirmed')`,
        ).bind(
          update.state,
          update.leaseId ?? null,
          update.conversationId ?? null,
          update.errorCode ?? null,
          at,
          tenantId,
          draftId,
          update.licenseId,
        );
      });
      statements.push(recountStatement(tenantId, draftId, at));
      let changed = 0;
      for (let offset = 0; offset < statements.length; offset += GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT) {
        const result = await db.batch(statements.slice(offset, offset + GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT));
        for (const entry of result ?? []) changed += Number(entry?.meta?.changes ?? 0);
      }
      return changed;
    },

    async claimMassRecipients({ tenantId, draftId, limit }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > BULK_CHUNK_RAMP[BULK_CHUNK_RAMP.length - 1]) throw invalid();
      const rows = await all(
        `UPDATE grok_broadcast_recipients
         SET state = 'sending', error_code = NULL, updated_at = ?
         WHERE tenant_id = ? AND draft_id = ? AND state = 'pending' AND lease_id IS NOT NULL
           AND license_id IN (
             SELECT license_id FROM grok_broadcast_recipients
             WHERE tenant_id = ? AND draft_id = ? AND state = 'pending' AND lease_id IS NOT NULL
             ORDER BY license_id ASC LIMIT ?
           )
         RETURNING license_id, lease_id, conversation_id, state`,
        stamp(now), tenantId, draftId, tenantId, draftId, limit,
      );
      return rows.map(row => ({
        licenseId: row.license_id,
        leaseId: row.lease_id,
        conversationId: row.conversation_id ?? null,
        state: row.state,
      })).sort((left, right) => left.licenseId.localeCompare(right.licenseId));
    },

    async releaseMassClaims({ tenantId, draftId, licenseIds }) {
      if (!Array.isArray(licenseIds) || licenseIds.length === 0) return 0;
      const at = stamp(now);
      const statements = licenseIds.map(licenseId => db.prepare(
        `UPDATE grok_broadcast_recipients
         SET state = 'pending', error_code = NULL, updated_at = ?
         WHERE tenant_id = ? AND draft_id = ? AND license_id = ? AND state = 'sending' AND confirmation_id IS NULL`,
      ).bind(at, tenantId, draftId, licenseId));
      statements.push(recountStatement(tenantId, draftId, at));
      let changed = 0;
      for (let offset = 0; offset < statements.length; offset += GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT) {
        const result = await db.batch(statements.slice(offset, offset + GROK_AUDIENCE_SEGMENT_BATCH_STATEMENT_LIMIT));
        for (const entry of result ?? []) changed += Number(entry?.meta?.changes ?? 0);
      }
      return changed;
    },

    async reserveBulkWindow({ tenantId, draftId, nextBulkAt }) {
      if (!ISO.test(nextBulkAt)) throw invalid();
      await run(
        "UPDATE grok_broadcast_drafts SET next_bulk_at = ?, updated_at = ? WHERE tenant_id = ? AND draft_id = ?",
        nextBulkAt, stamp(now), tenantId, draftId,
      );
    },

    async recordBulkBatch({ tenantId, draftId, nextBulkAt }) {
      if (!ISO.test(nextBulkAt)) throw invalid();
      await run(
        `UPDATE grok_broadcast_drafts
         SET bulk_batches = bulk_batches + 1, next_bulk_at = ?, updated_at = ?
         WHERE tenant_id = ? AND draft_id = ?`,
        nextBulkAt, stamp(now), tenantId, draftId,
      );
    },

    async claimPendingRecipients({ tenantId, draftId, limit }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw invalid();
      const rows = await all(
        `UPDATE grok_broadcast_recipients
         SET state = 'sending', error_code = NULL, updated_at = ?
         WHERE tenant_id = ? AND draft_id = ? AND state = 'pending'
           AND license_id IN (
             SELECT license_id FROM grok_broadcast_recipients
             WHERE tenant_id = ? AND draft_id = ? AND state = 'pending'
             ORDER BY license_id ASC LIMIT ?
           )
         RETURNING license_id, confirmation_id, state, error_code`,
        stamp(now), tenantId, draftId, tenantId, draftId, limit,
      );
      return rows.map(row => ({ licenseId: row.license_id, confirmationId: row.confirmation_id, state: row.state, errorCode: row.error_code }))
        .sort((left, right) => left.licenseId.localeCompare(right.licenseId));
    },

    async releaseRecipientClaim({ tenantId, draftId, licenseId }) {
      const result = await run(
        `UPDATE grok_broadcast_recipients
         SET state = 'pending', error_code = NULL, updated_at = ?
         WHERE tenant_id = ? AND draft_id = ? AND license_id = ?
           AND state = 'sending' AND confirmation_id IS NULL`,
        stamp(now), tenantId, draftId, licenseId,
      );
      return Number(result?.meta?.changes ?? 0) === 1;
    },

    async listRecipientsForReconciliation({ tenantId, draftId, limit, staleBefore }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 25 || !Number.isFinite(staleBefore)) throw invalid();
      const rows = await all(
        `SELECT license_id, confirmation_id, state, error_code FROM grok_broadcast_recipients
         WHERE tenant_id = ? AND draft_id = ?
           AND ((state = 'unconfirmed' AND confirmation_id IS NOT NULL)
             OR (state = 'sending' AND (confirmation_id IS NOT NULL OR updated_at <= ?)))
         ORDER BY updated_at ASC, license_id ASC LIMIT ?`,
        tenantId, draftId, new Date(staleBefore).toISOString(), limit,
      );
      return rows.map(row => ({ licenseId: row.license_id, confirmationId: row.confirmation_id, state: row.state, errorCode: row.error_code }));
    },

    async saveRecipientConfirmation({ tenantId, draftId, licenseId, confirmationId }) {
      if (!CONFIRMATION_ID.test(confirmationId)) throw invalid();
      const at = stamp(now);
      await run(
        `UPDATE grok_broadcast_recipients SET confirmation_id = ?, updated_at = ?
         WHERE tenant_id = ? AND draft_id = ? AND license_id = ? AND state = 'sending' AND confirmation_id IS NULL`,
        confirmationId, at, tenantId, draftId, licenseId,
      );
      const row = await first(
        "SELECT confirmation_id FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND license_id = ? AND state = 'sending'",
        tenantId, draftId, licenseId,
      );
      return row?.confirmation_id ?? null;
    },

    async markRecipient({ tenantId, draftId, licenseId, state, messageId = null, errorCode = null, confirmationId = null }) {
      if (!RECIPIENT_STATES.has(state) || (confirmationId !== null && !CONFIRMATION_ID.test(confirmationId))) throw invalid();
      if (state === "unconfirmed" && confirmationId === null) throw invalid();
      const at = stamp(now);
      const result = await db.batch([
        db.prepare(
          `UPDATE grok_broadcast_recipients
           SET state = ?, message_id = ?, error_code = ?, confirmation_id = COALESCE(?, confirmation_id), updated_at = ?
           WHERE tenant_id = ? AND draft_id = ? AND license_id = ? AND state IN ('pending', 'sending', 'unconfirmed')
             AND ((? IS NULL AND confirmation_id IS NULL) OR confirmation_id = ?)`,
        ).bind(state, messageId, errorCode, confirmationId, at, tenantId, draftId, licenseId, confirmationId, confirmationId),
        db.prepare(
          `UPDATE grok_broadcast_drafts SET
             sent_count = (SELECT COUNT(*) FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state = 'sent'),
             failed_count = (SELECT COUNT(*) FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state = 'failed'),
             pending_count = (SELECT COUNT(*) FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state IN ('pending', 'sending', 'unconfirmed')),
             updated_at = ?
           WHERE tenant_id = ? AND draft_id = ?`,
        ).bind(tenantId, draftId, tenantId, draftId, tenantId, draftId, at, tenantId, draftId),
      ]);
      return Number(result?.[0]?.meta?.changes ?? 0) === 1;
    },

    async setDraftState({ tenantId, draftId, state }) {
      const at = stamp(now);
      await run(
        "UPDATE grok_broadcast_drafts SET state = ?, updated_at = ? WHERE tenant_id = ? AND draft_id = ? AND state IN ('pending', 'sending')",
        state, at, tenantId, draftId,
      );
    },

    async setDraftSendConfirmed({ tenantId, draftId, autoSend }) {
      const at = stamp(now);
      await run(
        `UPDATE grok_broadcast_drafts SET send_confirmed = 1, auto_send = ?,
           state = CASE WHEN state = 'pending' AND ? = 1 THEN 'sending' ELSE state END, updated_at = ?
         WHERE tenant_id = ? AND draft_id = ? AND (? = 0 OR state IN ('pending', 'sending'))`,
        autoSend ? 1 : 0, autoSend ? 1 : 0, at, tenantId, draftId, autoSend ? 1 : 0,
      );
    },

    async listAutoSendDrafts({ tenantId }) {
      const rows = await all(
        `SELECT d.draft_id FROM grok_broadcast_drafts d
         WHERE d.tenant_id = ? AND d.auto_send = 1 AND d.send_confirmed = 1 AND d.state = 'sending'
           AND EXISTS (
             SELECT 1 FROM grok_broadcast_recipients r
             WHERE r.tenant_id = d.tenant_id AND r.draft_id = d.draft_id
               AND r.state IN ('pending', 'sending', 'unconfirmed')
           )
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
      await run(
        `UPDATE grok_broadcast_drafts SET
           sent_count = (SELECT COUNT(*) FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state = 'sent'),
           failed_count = (SELECT COUNT(*) FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state = 'failed'),
           pending_count = (SELECT COUNT(*) FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state IN ('pending', 'sending', 'unconfirmed')),
           state = CASE
             WHEN state IN ('pending', 'sending') AND (SELECT COUNT(*) FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state IN ('pending', 'sending', 'unconfirmed')) = 0
             THEN CASE WHEN (SELECT COUNT(*) FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state = 'sent') = 0
                       AND (SELECT COUNT(*) FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state = 'failed') > 0
                       THEN 'failed' ELSE 'completed' END
             ELSE state END,
           auto_send = CASE
             WHEN (SELECT COUNT(*) FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state IN ('pending', 'sending', 'unconfirmed')) = 0
             THEN 0 ELSE auto_send END
         WHERE tenant_id = ? AND draft_id = ?`,
        tenantId, draftId, tenantId, draftId, tenantId, draftId,
        tenantId, draftId, tenantId, draftId, tenantId, draftId,
        tenantId, draftId, tenantId, draftId,
      );
      const draft = await this.getDraft({ tenantId, draftId });
      if (!draft) return null;
      const unconfirmed = await first(
        "SELECT COUNT(*) AS count FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? AND state = 'unconfirmed'",
        tenantId, draftId,
      );
      return {
        draftId: draft.draftId,
        state: draft.state,
        audience: draft.audience,
        recipientCount: draft.recipientCount,
        sent: draft.sentCount,
        failed: draft.failedCount,
        pending: draft.pendingCount,
        unconfirmed: Number(unconfirmed?.count ?? 0),
        autoSend: draft.autoSend,
        sendConfirmed: draft.sendConfirmed,
        updatedAt: draft.updatedAt,
      };
    },
  });
}
