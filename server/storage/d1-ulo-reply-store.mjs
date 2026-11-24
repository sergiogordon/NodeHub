const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const QUEUE_ID = /^[A-Za-z0-9_-]{43}$/;

function invalid(code = "ULO_REPLY_STORAGE_INVALID") {
  return Object.assign(new Error(code), { code });
}

function stamp(now) {
  const date = new Date(now());
  if (!Number.isFinite(date.getTime())) throw invalid();
  return date.toISOString();
}

function queueOf(row) {
  if (!row) return null;
  return {
    tenantId: row.tenant_id,
    queueId: row.queue_id,
    conversationId: row.conversation_id,
    licenseId: row.license_id,
    leaseId: row.lease_id,
    page: row.page,
    inboundMessageId: row.inbound_message_id,
    inboundPreview: row.inbound_preview ?? null,
    draftBody: row.draft_body ?? null,
    draftSummary: row.draft_summary ?? null,
    state: row.state,
    previewConfirmationId: row.preview_confirmation_id ?? null,
    sentMessageId: row.sent_message_id ?? null,
    rejectReason: row.reject_reason ?? null,
    queueOrigin: row.queue_origin ?? null,
    sendIdempotencyKey: row.send_idempotency_key ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createD1UloReplyStore({ db, now = Date.now } = {}) {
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

    async getCursor({ tenantId }) {
      const row = await first("SELECT message_cursor FROM ulo_reply_cursor WHERE tenant_id = ?", tenantId);
      return row?.message_cursor ?? null;
    },

    async setCursor({ tenantId, messageCursor }) {
      const updatedAt = stamp(now);
      if (messageCursor !== null && (typeof messageCursor !== "string" || !ID.test(messageCursor))) throw invalid("ULO_REPLY_CURSOR_INVALID");
      await run(
        `INSERT INTO ulo_reply_cursor (tenant_id, message_cursor, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(tenant_id) DO UPDATE SET message_cursor = excluded.message_cursor, updated_at = excluded.updated_at`,
        tenantId, messageCursor, updatedAt,
      );
    },

    async hasSeen({ tenantId, conversationId, inboundMessageId }) {
      const row = await first(
        "SELECT 1 AS n FROM ulo_reply_seen WHERE tenant_id = ? AND conversation_id = ? AND inbound_message_id = ?",
        tenantId, conversationId, inboundMessageId,
      );
      return !!row;
    },

    async markSeen({ tenantId, conversationId, inboundMessageId }) {
      const createdAt = stamp(now);
      await run(
        `INSERT OR IGNORE INTO ulo_reply_seen (tenant_id, conversation_id, inbound_message_id, created_at)
         VALUES (?, ?, ?, ?)`,
        tenantId, conversationId, inboundMessageId, createdAt,
      );
    },

    async insertQueue(item) {
      const createdAt = stamp(now);
      if (!QUEUE_ID.test(item.queueId)) throw invalid("ULO_REPLY_QUEUE_ID_INVALID");
      for (const value of [item.conversationId, item.licenseId, item.leaseId, item.inboundMessageId]) {
        if (typeof value !== "string" || !ID.test(value)) throw invalid("ULO_REPLY_QUEUE_INVALID");
      }
      const result = await run(
        `INSERT INTO ulo_reply_queue (
          tenant_id, queue_id, conversation_id, license_id, lease_id, page,
          inbound_message_id, inbound_preview, draft_body, draft_summary, state,
          reject_reason, queue_origin, send_idempotency_key, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
        item.tenantId, item.queueId, item.conversationId, item.licenseId, item.leaseId, item.page,
        item.inboundMessageId, item.inboundPreview ?? null, item.draftBody ?? null, item.draftSummary ?? null,
        item.rejectReason ?? null, item.queueOrigin ?? null, item.sendIdempotencyKey ?? null, createdAt, createdAt,
      );
      if (result?.meta?.changes !== 1) throw invalid("ULO_REPLY_QUEUE_DUPLICATE");
      return queueOf(await first("SELECT * FROM ulo_reply_queue WHERE tenant_id = ? AND queue_id = ?", item.tenantId, item.queueId));
    },

    async listPending({ tenantId, limit = 50 }) {
      const cap = Math.max(1, Math.min(100, limit));
      return (await all(
        `SELECT * FROM ulo_reply_queue WHERE tenant_id = ? AND state = 'pending'
         ORDER BY updated_at DESC LIMIT ?`,
        tenantId, cap,
      )).map(queueOf);
    },

    async getQueue({ tenantId, queueId }) {
      return queueOf(await first("SELECT * FROM ulo_reply_queue WHERE tenant_id = ? AND queue_id = ?", tenantId, queueId));
    },

    // Only a row skipped as superseded_by_outbound may return to pending.
    async reopenSuperseded({ tenantId, queueId }) {
      if (!QUEUE_ID.test(queueId ?? "")) throw invalid();
      await run(
        `UPDATE ulo_reply_queue SET state = 'pending', reject_reason = NULL, updated_at = ?
         WHERE tenant_id = ? AND queue_id = ? AND state = 'skipped' AND reject_reason = 'superseded_by_outbound'`,
        stamp(now), tenantId, queueId,
      );
      return this.getQueue({ tenantId, queueId });
    },

    async updateQueue({ tenantId, queueId, patch }) {
      const allowed = {
        state: "state",
        draftBody: "draft_body",
        draftSummary: "draft_summary",
        previewConfirmationId: "preview_confirmation_id",
        sentMessageId: "sent_message_id",
        rejectReason: "reject_reason",
        queueOrigin: "queue_origin",
        sendIdempotencyKey: "send_idempotency_key",
      };
      const entries = Object.entries(patch).filter(([key]) => allowed[key]);
      if (!entries.length) return this.getQueue({ tenantId, queueId });
      const sets = entries.map(([key]) => `${allowed[key]} = ?`);
      const params = entries.map(([, value]) => value ?? null);
      sets.push("updated_at = ?");
      params.push(stamp(now), tenantId, queueId);
      await run(`UPDATE ulo_reply_queue SET ${sets.join(", ")} WHERE tenant_id = ? AND queue_id = ?`, ...params);
      return this.getQueue({ tenantId, queueId });
    },
  });
}
