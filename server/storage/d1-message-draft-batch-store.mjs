import { deriveStorageKey, parseStorageKey, sealString, openString } from './cloudflare-crypto.mjs';

const identity = session => {
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(session?.tenantId ?? '') || !/^[A-Za-z0-9_-]{1,160}$/.test(session?.subjectId ?? '')) throw new Error('MESSAGE_BATCH_SESSION_INVALID');
  return [session.tenantId, session.subjectId];
};
export function createMemoryMessageDraftBatchStore() {
  const rows = new Map();
  return {
    async read(session) { const [tenant, subject] = identity(session); const row = rows.get(tenant); return row?.subjectId === subject ? structuredClone(row.batch) : null; },
    async write(session, expectedRevision, batch) {
      const [tenant, subject] = identity(session), row = rows.get(tenant);
      if (row && (row.subjectId !== subject || row.batch.revision !== expectedRevision) || !row && expectedRevision !== 0) return false;
      rows.set(tenant, { subjectId: subject, batch: structuredClone(batch) }); return true;
    },
  };
}
/** Immediate encrypted CAS writes. No cached whole-table hydration or deferred flush. */
export function createD1MessageDraftBatchStore({ db, storageKey }) {
  const key = deriveStorageKey(parseStorageKey(storageKey), 'message-draft-batches-v1');
  const aad = (session, revision) => JSON.stringify(['message-draft-batch-v1', ...identity(session), revision]);
  return {
    async read(session) {
      const [tenant, subject] = identity(session);
      const row = await db.prepare('SELECT revision, payload FROM message_draft_batches WHERE tenant_id = ? AND subject_id = ?').bind(tenant, subject).first();
      if (!row) return null;
      const batch = JSON.parse(await openString(await key, row.payload, aad(session, row.revision)));
      if (batch.revision !== row.revision) throw new Error('MESSAGE_BATCH_STORAGE_INVALID');
      return batch;
    },
    async write(session, expectedRevision, batch) {
      if (batch.revision !== expectedRevision + 1) throw new Error('MESSAGE_BATCH_REVISION_INVALID');
      const [tenant, subject] = identity(session);
      const payload = await sealString(await key, JSON.stringify(batch), aad(session, batch.revision));
      const result = expectedRevision === 0
        ? await db.prepare('INSERT INTO message_draft_batches (tenant_id, subject_id, revision, payload, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tenant_id) DO NOTHING').bind(tenant, subject, batch.revision, payload, batch.updatedAt).run()
        : await db.prepare('UPDATE message_draft_batches SET revision = ?, payload = ?, updated_at = ? WHERE tenant_id = ? AND subject_id = ? AND revision = ?').bind(batch.revision, payload, batch.updatedAt, tenant, subject, expectedRevision).run();
      return Number(result.meta?.changes ?? 0) === 1;
    },
  };
}
