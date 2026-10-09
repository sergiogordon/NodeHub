import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSqliteD1 } from './d1-sqlite-shim.mjs';
import { createD1MessageDraftBatchStore } from './d1-message-draft-batch-store.mjs';
test('real SQLite CAS survives independent isolates, rejects foreign tenants/owners and encrypts edits', async t => {
  const db = createSqliteD1(); t.after(() => db.close()); db.exec(readFileSync(new URL('../../migrations/0031_message_draft_batches.sql', import.meta.url), 'utf8'));
  const session = { tenantId: 'tenant', subjectId: 'owner' }, a = createD1MessageDraftBatchStore({ db, storageKey: 'ab'.repeat(32) }), b = createD1MessageDraftBatchStore({ db, storageKey: 'ab'.repeat(32) });
  const value = { batchId: 'batch', revision: 1, updatedAt: '2026-10-09T10:00:00Z', edit: 'Private customer reply' };
  assert.equal(await a.write(session, 0, value), true);
  const outcomes = await Promise.all([a.write(session, 1, { ...value, revision: 2, state: 'cancelled' }), b.write(session, 1, { ...value, revision: 2, state: 'ready' })]);
  assert.equal(outcomes.filter(Boolean).length, 1);
  assert.equal((await b.read(session)).revision, 2);
  assert.equal(await b.read({ ...session, subjectId: 'other' }), null); assert.equal(await b.read({ ...session, tenantId: 'other' }), null);
  const raw = await db.prepare('SELECT payload FROM message_draft_batches').bind().first(); assert.match(raw.payload, /^v1\./); assert.doesNotMatch(raw.payload, /Private customer/);
  await db.prepare('UPDATE message_draft_batches SET revision = 3').bind().run(); await assert.rejects(a.read(session), /STORAGE_DECRYPT_FAILED/);
});
