import { createHash } from "node:crypto";

const DRAFT_ID = /^[A-Za-z0-9_-]{43}$/;
const AUDIENCE = /^[a-z0-9_]{1,80}$/;
const LICENSE = /^[^\u0000-\u001F\u007F]{1,128}$/;
const CONFIRMATION_ID = /^[A-Za-z0-9_-]{43}$/;
const RECIPIENT_STATES = new Set(["sent", "failed", "unconfirmed"]);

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
    lintIssues: row.lint_issues ? JSON.parse(row.lint_issues) : [],
    createdAt: row.created_at,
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

    async insertDraft({ tenantId, draftId, audience, body, recipients, lintIssues }) {
      if (!DRAFT_ID.test(draftId) || !AUDIENCE.test(audience) || typeof body !== "string" || !body) throw invalid();
      if (!Array.isArray(recipients) || recipients.length === 0) throw invalid("GROK_BROADCAST_EMPTY_AUDIENCE");
      const licenseIds = recipients.map(recipient => recipient?.licenseId);
      if (licenseIds.some(licenseId => typeof licenseId !== "string" || !LICENSE.test(licenseId)) || new Set(licenseIds).size !== licenseIds.length) throw invalid();
      const hash = bodyHash(body);
      const at = stamp(now);
      const issues = JSON.stringify(lintIssues ?? []);
      const statements = [db.prepare(
        `INSERT INTO grok_broadcast_drafts
          (tenant_id, draft_id, audience, body, body_hash, recipient_count, sent_count, failed_count, pending_count, state, lint_issues, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, 'pending', ?, ?, ?)`,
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

    async getDraft({ tenantId, draftId }) {
      return draftOf(await first("SELECT * FROM grok_broadcast_drafts WHERE tenant_id = ? AND draft_id = ?", tenantId, draftId));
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
      return rows.map(row => ({ licenseId: row.license_id, confirmationId: row.confirmation_id, state: row.state, errorCode: row.error_code }));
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
           AND (state = 'unconfirmed' OR (state = 'sending' AND (confirmation_id IS NOT NULL OR updated_at <= ?)))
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
      const at = stamp(now);
      const result = await db.batch([
        db.prepare(
          `UPDATE grok_broadcast_recipients
           SET state = ?, message_id = ?, error_code = ?, confirmation_id = COALESCE(?, confirmation_id), updated_at = ?
           WHERE tenant_id = ? AND draft_id = ? AND license_id = ? AND state IN ('pending', 'sending', 'unconfirmed')`,
        ).bind(state, messageId, errorCode, confirmationId, at, tenantId, draftId, licenseId),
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
        "UPDATE grok_broadcast_drafts SET state = ?, updated_at = ? WHERE tenant_id = ? AND draft_id = ?",
        state, at, tenantId, draftId,
      );
    },

    async status({ tenantId, draftId }) {
      // Reconcile old or interrupted writes from the recipient ledger. New
      // transitions update both rows in one D1 batch; this also heals a prior
      // version that stopped between its recipient and counter statements.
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
             ELSE state END
         WHERE tenant_id = ? AND draft_id = ?`,
        tenantId, draftId, tenantId, draftId, tenantId, draftId,
        tenantId, draftId, tenantId, draftId, tenantId, draftId, tenantId, draftId,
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
        updatedAt: draft.updatedAt,
      };
    },
  });
}
