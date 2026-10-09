import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMessageDraftBatch, MESSAGE_DRAFT_BATCH_LEASE_MS } from './message-draft-batch.mjs';
import { createMemoryMessageDraftBatchStore } from './storage/d1-message-draft-batch-store.mjs';
const session = { tenantId: 'tenant_a', subjectId: 'owner_a' };
function harness({ pages = null, runFailure = null, gate = null } = {}) {
  let time = Date.parse('2026-10-09T10:00:00Z'), paused = false, generationCalls = 0;
  const messages = new Map(), native = new Map(), requests = [];
  const rows = Array.from({ length: 6 }, (_, i) => ({ licenseId: `license_${i}`, conversationId: `conversation_${i}`, alias: `Operator ${i}` }));
  for (const row of rows) messages.set(row.conversationId, { id: `message_${row.conversationId}`, senderUserId: 'customer', body: 'Help me diagnose this issue', sentAt: '2026-10-09T09:00:00Z' });
  const store = createMemoryMessageDraftBatchStore();
  const dependencies = { store, now: () => time, assertDrafting: async () => { if (paused) throw Object.assign(new Error(), { code: 'OWNER_BETA_PAUSED' }); },
    discover: async (_, { afterId }) => pages ? pages(afterId) : { candidates: afterId ? rows.slice(4) : rows.slice(0, 4), nextCursor: afterId ? null : 'conversation_3' },
    loadTarget: async (_, selection) => ({ ...selection, leaseId: 'lease', eligibility: { isEligible: true, uloUserId: 'customer' } }),
    loadConversation: async (s, t) => ({ conversation: { id: t.conversationId, licenseId: t.licenseId, leaseId: t.leaseId, unoUserId: s.subjectId, uloUserId: 'customer' }, messages: [messages.get(t.conversationId)] }),
    runs: {
      async create(input) {
        requests.push(input);
        if (runFailure) await runFailure(input);
        if (native.has(input.idempotencyKey)) return native.get(input.idempotencyKey);
        generationCalls++; if (gate) await gate();
        const run = { runId: `run_${generationCalls}`, licenseId: input.licenseId, latestMessageId: input.expectedLatestMessageId, availability: 'generated', customerDraft: 'Real service mock reply', reason: null };
        native.set(input.idempotencyKey, run); return run;
      },
      async get({ runId }) { return [...native.values()].find(run => run.runId === runId); },
    },
  };
  const service = createMessageDraftBatch(dependencies);
  return { service, dependencies, messages, requests, native, rows, setPaused: value => { paused = value; }, expire: () => { time += MESSAGE_DRAFT_BATCH_LEASE_MS + 1; }, calls: () => generationCalls };
}
test('manual bounded cursor walk persists native run IDs, resumes and isolates tenants', async () => {
  const h = harness(); let batch = await h.service.start(session, { requestId: 'click', limit: 6 });
  for (let i = 0; i < 7; i++) batch = await h.service.advance(session, { batchId: batch.batchId });
  assert.equal(batch.items.length, 6); assert.equal(batch.pages, 2); assert.equal(batch.state, 'completed'); assert.equal(h.calls(), 6);
  const reloaded = createMessageDraftBatch(h.dependencies);
  assert.deepEqual((await reloaded.status(session)).batch, batch);
  assert.equal((await reloaded.status({ tenantId: 'tenant_b', subjectId: 'owner_b' })).batch, null);
  await assert.rejects(reloaded.advance({ tenantId: 'tenant_b', subjectId: 'owner_b' }, { batchId: batch.batchId }), { code: 'MESSAGE_BATCH_NOT_FOUND' });
});
test('duplicate clicks and batches reuse exact owner/conversation/latest request keys', async () => {
  const h = harness(); const b = await h.service.start(session, { requestId: 'click', limit: 1 });
  assert.equal((await h.service.start(session, { requestId: 'another-click', limit: 10 })).batchId, b.batchId);
  await Promise.allSettled([h.service.advance(session, { batchId: b.batchId }), h.service.advance(session, { batchId: b.batchId })]);
  assert.equal(h.calls(), 1);
  await h.service.advance(session, { batchId: b.batchId });
  const next = await h.service.start(session, { requestId: 'new-batch', limit: 1 });
  await h.service.advance(session, { batchId: next.batchId }); assert.equal(h.calls(), 1);
});
test('cancel during a native call preserves its completed draft and prevents next dispatch', async () => {
  let release, entered;
  const enteredPromise = new Promise(resolve => { entered = resolve; });
  const h = harness({ gate: () => { entered(); return new Promise(resolve => { release = resolve; }); } });
  const b = await h.service.start(session, { requestId: 'click', limit: 4 });
  const running = h.service.advance(session, { batchId: b.batchId }); await enteredPromise;
  await h.service.control(session, { batchId: b.batchId, action: 'cancel' }); release();
  const cancelled = await running; assert.equal(cancelled.state, 'cancelled'); assert.equal(cancelled.items[0].runId, 'run_1');
  await h.service.advance(session, { batchId: b.batchId }); assert.equal(h.calls(), 1);
});
test('pause, daily quota and uncertain responses preserve drafts/keys without automatic retries', async () => {
  let reason = 'SUPPORT_RUN_DAILY_LIMIT';
  const h = harness({ runFailure: async () => { if (reason) throw { code: reason }; } });
  let b = await h.service.start(session, { requestId: 'click', limit: 4 });
  b = await h.service.advance(session, { batchId: b.batchId }); assert.equal(b.state, 'paused'); assert.equal(h.calls(), 0);
  const key = h.requests[0].idempotencyKey; reason = 'PROVIDER_TIMEOUT';
  await h.service.control(session, { batchId: b.batchId, action: 'resume' }); b = await h.service.advance(session, { batchId: b.batchId });
  assert.equal(b.state, 'paused'); assert.equal(h.requests[1].idempotencyKey, key);
  reason = null; await h.service.control(session, { batchId: b.batchId, action: 'resume' }); b = await h.service.advance(session, { batchId: b.batchId });
  assert.equal(b.items[0].state, 'generated'); assert.equal(h.requests[2].idempotencyKey, key);
  h.setPaused(true); await assert.rejects(h.service.advance(session, { batchId: b.batchId }), { code: 'OWNER_BETA_PAUSED' }); assert.equal(h.calls(), 1);
});
test('new customer reply invalidates a saved review before exposing text; replied threads are skipped', async () => {
  const h = harness(); let b = await h.service.start(session, { requestId: 'click', limit: 4 }); b = await h.service.advance(session, { batchId: b.batchId });
  const item = b.items[0]; await h.service.review(session, { batchId: b.batchId, itemId: item.itemId, action: 'save', edit: 'Edited reply' });
  h.messages.set(item.conversationId, { ...h.messages.get(item.conversationId), id: 'new_customer_reply' });
  const fresh = await h.service.status(session, item.itemId); assert.equal(fresh.run, null); assert.equal(fresh.batch.items[0].state, 'stale'); assert.equal(fresh.batch.items[0].edit, null);
  h.messages.set('conversation_1', { ...h.messages.get('conversation_1'), senderUserId: session.subjectId });
  b = await h.service.advance(session, { batchId: b.batchId }); assert.equal(b.skippedCount, 1); assert.equal(h.calls(), 1);
});
test('malformed/regressing cursor and discovery failure are explicit; pending state is recoverable', async () => {
  const h = harness({ pages: () => ({ candidates: [], nextCursor: 'bad.cursor' }) });
  const b = await h.service.start(session, { requestId: 'click', limit: 4 });
  await assert.rejects(h.service.advance(session, { batchId: b.batchId }), { code: 'MESSAGE_BATCH_PAGE_INVALID' });
  assert.equal((await h.service.status(session)).batch.state, 'paused'); assert.equal(h.calls(), 0);
});

test('stale interrupted item settles, restricted candidates do not consume admission limit', async () => {
  let fail = true;
  const h = harness({ runFailure: async () => { if (fail) throw { code: 'PROVIDER_TIMEOUT' }; } });
  let b = await h.service.start(session, { requestId: 'click', limit: 2 }); b = await h.service.advance(session, { batchId: b.batchId });
  const item = b.items[0]; h.messages.set(item.conversationId, { ...h.messages.get(item.conversationId), id: 'new_reply' });
  fail = false; await h.service.control(session, { batchId: b.batchId, action: 'resume' }); b = await h.service.advance(session, { batchId: b.batchId });
  assert.equal(b.items[0].state, 'stale'); b = await h.service.advance(session, { batchId: b.batchId }); assert.equal(b.items[1].state, 'generated');
  const other = harness(); other.messages.set('conversation_0', { ...other.messages.get('conversation_0'), senderUserId: session.subjectId });
  let n = await other.service.start(session, { requestId: 'click', limit: 1 }); n = await other.service.advance(session, { batchId: n.batchId }); n = await other.service.advance(session, { batchId: n.batchId });
  assert.equal(n.items.length, 1); assert.equal(n.items[0].conversationId, 'conversation_1'); assert.equal(other.calls(), 1);
});
test('new batch cannot replace cancelled queue until its active lease completes', async () => {
  let release, enter;
  const entered = new Promise(resolve => { enter = resolve; });
  const h = harness({ gate: () => { enter(); return new Promise(resolve => { release = resolve; }); } });
  const b = await h.service.start(session, { requestId: 'click', limit: 1 }); const operation = h.service.advance(session, { batchId: b.batchId }); await entered;
  await h.service.control(session, { batchId: b.batchId, action: 'cancel' });
  assert.equal((await h.service.start(session, { requestId: 'new', limit: 1 })).batchId, b.batchId);
  release(); const complete = await operation; assert.equal(complete.items[0].runId, 'run_1'); assert.equal(complete.state, 'cancelled');
});
test('unrelated generation completion cannot resurrect a concurrently invalidated edit', async () => {
  let release, enter, gated = false;
  const entered = new Promise(resolve => { enter = resolve; });
  const h = harness({ gate: () => gated ? (enter(), new Promise(resolve => { release = resolve; })) : undefined });
  let b = await h.service.start(session, { requestId: 'click', limit: 2 }); b = await h.service.advance(session, { batchId: b.batchId });
  const first = b.items[0]; await h.service.review(session, { batchId: b.batchId, itemId: first.itemId, action: 'save', edit: 'Obsolete text' });
  gated = true; const operation = h.service.advance(session, { batchId: b.batchId }); await entered;
  h.messages.set(first.conversationId, { ...h.messages.get(first.conversationId), id: 'new_reply' });
  await h.service.status(session, first.itemId); release(); b = await operation;
  assert.equal(b.items[0].state, 'stale'); assert.equal(b.items[0].edit, null); assert.equal(b.items[1].state, 'generated');
});
test('discovery segment cap resumes with its persisted cursor', async () => {
  const h = harness({ pages: after => ({ candidates: [], nextCursor: `cursor_${String(Number(after?.slice(7) ?? 0) + 1).padStart(3, '0')}` }) });
  let b = await h.service.start(session, { requestId: 'click', limit: 1 });
  for (let i = 0; i < 21; i++) b = await h.service.advance(session, { batchId: b.batchId });
  assert.equal(b.state, 'paused'); assert.equal(b.pages, 20); const cursor = b.cursor;
  await h.service.control(session, { batchId: b.batchId, action: 'resume' }); b = await h.service.advance(session, { batchId: b.batchId });
  assert.equal(b.pages, 21); assert.notEqual(b.cursor, cursor); assert.equal(b.state, 'ready');
});
