import { createHash } from "node:crypto";

const DRAFT_ID = /^[A-Za-z0-9_-]{43}$/;
const AUDIENCE = /^[a-z0-9_]{1,80}$/;
const LICENSE = /^[^\u0000-\u001F\u007F]{1,128}$/;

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
  if (!db?.prepare) throw invalid();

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
      const hash = bodyHash(body);
      const at = stamp(now);
      const issues = JSON.stringify(lintIssues ?? []);
      try {
        await run(
          `INSERT INTO grok_broadcast_drafts
            (tenant_id, draft_id, audience, body, body_hash, recipient_count, sent_count, failed_count, pending_count, state, lint_issues, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, 'pending', ?, ?, ?)`,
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
      if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw invalid();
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
        updatedAt: draft.updatedAt,
      };
    },
  });
}
