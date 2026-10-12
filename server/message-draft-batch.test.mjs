import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMessageDraftBatch, MESSAGE_DRAFT_BATCH_LEASE_MS } from './message-draft-batch.mjs';
import { createMemoryMessageDraftBatchStore } from './storage/d1-message-draft-batch-store.mjs';
const session = { tenantId: 'tenant_a', subjectId: 'owner_a' };
function harness({ pages = null, runFailure = null, gate = null, blockedFirst = null } = {}) {
  let time = Date.parse('2026-10-09T10:00:00Z'), paused = false, generationCalls = 0;
  const messages = new Map(), native = new Map(), requests = [], threads = new Map(), hasMore = new Map();
  const rows = Array.from({ length: 6 }, (_, i) => ({ licenseId: `license_${i}`, conversationId: `conversation_${i}`, alias: `Operator ${i}` }));
  for (const row of rows) messages.set(row.conversationId, { id: `message_${row.conversationId}`, senderUserId: 'customer', body: 'Help me diagnose this issue', sentAt: '2026-10-09T09:00:00Z' });
  const store = createMemoryMessageDraftBatchStore();
  const dependencies = { store, now: () => time, assertDrafting: async () => { if (paused) throw Object.assign(new Error(), { code: 'OWNER_BETA_PAUSED' }); },
    discover: async (_, { afterId }) => pages ? pages(afterId) : { candidates: afterId ? rows.slice(4) : rows.slice(0, 4), nextCursor: afterId ? null : 'conversation_3' },
    loadTarget: async (_, selection) => ({ ...selection, leaseId: 'lease', eligibility: { isEligible: true, uloUserId: 'customer' } }),
    loadConversation: async (s, t) => {
      const record = { conversation: { id: t.conversationId, licenseId: t.licenseId, leaseId: t.leaseId, unoUserId: s.subjectId, uloUserId: 'customer' }, messages: threads.get(t.conversationId) ?? [messages.get(t.conversationId)], hasMore: hasMore.has(t.conversationId) ? hasMore.get(t.conversationId) : false };
      if (t.conversationId === 'conversation_0' && blockedFirst === 'MESSAGE_BATCH_CONTEXT_TRUNCATED') {
        const start = Date.parse('2026-10-09T09:00:00Z');
        record.messages = Array.from({ length: 101 }, (_, i) => ({ id: `blocked_${i}`, senderUserId: 'customer', body: 'q', sentAt: new Date(start + i * 1000).toISOString() }));
        record.hasMore = true;
      } else if (t.conversationId === 'conversation_0' && blockedFirst === 'MESSAGE_ORDER_AMBIGUOUS') {
        record.messages = [
          { id: 'blocked_tie_a', senderUserId: 'customer', body: 'q', sentAt: '2026-10-09T09:00:00Z' },
          { id: 'blocked_tie_b', senderUserId: s.subjectId, body: 'mine', sentAt: '2026-10-09T09:00:00Z' },
        ];
      }
      return record;
    },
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
  return { service, dependencies, messages, threads, hasMore, requests, native, rows, setPaused: value => { paused = value; }, expire: () => { time += MESSAGE_DRAFT_BATCH_LEASE_MS + 1; }, calls: () => generationCalls };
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
test('first-discovery blocked contexts persist visible stale items that can be skipped before the next candidate', async () => {
  for (const reason of ['MESSAGE_BATCH_CONTEXT_TRUNCATED', 'MESSAGE_ORDER_AMBIGUOUS']) {
    const h = harness({ blockedFirst: reason });
    const started = await h.service.start(session, { requestId: `blocked-${reason}`, limit: 2 });
    let batch = await h.service.advance(session, { batchId: started.batchId });
    assert.equal(batch.items.length, 1);
    assert.equal(batch.items[0].state, 'stale');
    assert.equal(batch.items[0].reason, reason);
    assert.equal(batch.items[0].runId, null);
    assert.equal(batch.items[0].latestMessageId, null);
    assert.equal(batch.skippedCount, 1);
    assert.equal(h.calls(), 0, 'blocked first-discovery candidates do not create native runs');

    const visible = await h.service.status(session, batch.items[0].itemId);
    assert.equal(visible.run, null);
    assert.equal(visible.batch.items[0].state, 'stale');
    batch = await h.service.review(session, { batchId: batch.batchId, itemId: batch.items[0].itemId, action: 'skip' });
    assert.equal(batch.items[0].state, 'skipped');
    assert.equal(batch.items[0].reason, reason);
    assert.equal(batch.items[0].runId, null);
    assert.equal(h.calls(), 0);

    batch = await h.service.advance(session, { batchId: batch.batchId });
    assert.equal(batch.items[1].state, 'generated');
    assert.equal(h.calls(), 1);
  }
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
const unanswered = (count, start = Date.parse('2026-10-09T09:00:00Z')) => Array.from({ length: count }, (_, i) => ({ id: `inbound_${i}`, senderUserId: 'customer', body: 'q', sentAt: new Date(start + i * 1000).toISOString() }));
async function admitted(h, limit = 2) {
  const started = await h.service.start(session, { requestId: 'click', limit });
  const batch = await h.service.advance(session, { batchId: started.batchId });
  return batch;
}
test('admitted valid control still exposes its reviewable run', async () => {
  const h = harness(); const b = await admitted(h, 1);
  assert.equal(b.items[0].state, 'generated');
  const status = await h.service.status(session, b.items[0].itemId);
  assert.ok(status.run); assert.equal(status.run.runId, b.items[0].runId); assert.equal(h.calls(), 1);
});
test('a <=100 unanswered stream stays recoverable as stale (boundary control)', async () => {
  const h = harness(); const b = await admitted(h, 1); const item = b.items[0];
  h.threads.set(item.conversationId, unanswered(100));
  const status = await h.service.status(session, item.itemId);
  assert.equal(status.run, null); assert.equal(status.batch.items[0].state, 'stale');
  assert.equal(status.batch.items[0].reason, 'SUPPORT_RUN_STALE_INPUT'); assert.equal(h.calls(), 1);
});
test('>100 unanswered history settles as a clear stale coverage entry without extra native work', async () => {
  const h = harness(); const b = await admitted(h, 2); const item = b.items[0];
  await h.service.review(session, { batchId: b.batchId, itemId: item.itemId, action: 'save', edit: 'Owner edit' });
  const before = h.calls(); h.threads.set(item.conversationId, unanswered(101));
  const status = await h.service.status(session, item.itemId);
  assert.equal(status.run, null); assert.equal(status.batch.items[0].state, 'stale');
  assert.equal(status.batch.items[0].reason, 'MESSAGE_BATCH_CONTEXT_TRUNCATED');
  assert.equal(status.batch.items[0].edit, 'Owner edit'); assert.equal(status.batch.items[0].runId, item.runId);
  assert.equal(status.batch.items[0].requestKey, item.requestKey); assert.equal(h.calls(), before);
  // A save on the now-blocked entry recovers instead of dead-ending the editor.
  const saved = await h.service.review(session, { batchId: b.batchId, itemId: item.itemId, action: 'save', edit: 'Rewritten reply' });
  assert.equal(saved.items[0].state, 'stale'); assert.equal(saved.items[0].reason, 'MESSAGE_BATCH_CONTEXT_TRUNCATED');
  assert.equal(saved.items[0].edit, 'Rewritten reply'); assert.equal(h.calls(), before);
  const refreshed = await h.service.status(session, item.itemId);
  assert.equal(refreshed.run, null); assert.equal(refreshed.batch.items[0].edit, 'Rewritten reply');
  // Advance/resume continue to the next candidate and regenerate nothing here.
  const advanced = await h.service.advance(session, { batchId: b.batchId });
  assert.equal(advanced.items[0].state, 'stale'); assert.equal(advanced.items[0].runId, item.runId);
  assert.equal(advanced.items[1].state, 'generated'); assert.equal(h.calls(), before + 1);
});
test('100-message window with older history and no owner reply settles stale and preserves the saved edit', async () => {
  const h = harness(); const b = await admitted(h, 2); const item = b.items[0];
  await h.service.review(session, { batchId: b.batchId, itemId: item.itemId, action: 'save', edit: 'Owner edit' });
  const before = h.calls(); h.threads.set(item.conversationId, unanswered(100)); h.hasMore.set(item.conversationId, true);
  const status = await h.service.status(session, item.itemId);
  assert.equal(status.run, null); assert.equal(status.batch.items[0].state, 'stale');
  assert.equal(status.batch.items[0].reason, 'MESSAGE_BATCH_CONTEXT_TRUNCATED');
  assert.equal(status.batch.items[0].edit, 'Owner edit'); assert.equal(status.batch.items[0].runId, item.runId);
  assert.equal(h.calls(), before);
});
test('unknown conversation-history completeness blocks an unanswered window without extra native work', async () => {
  for (const marker of [undefined, null]) {
    const h = harness(); const b = await admitted(h, 1); const item = b.items[0];
    await h.service.review(session, { batchId: b.batchId, itemId: item.itemId, action: 'save', edit: 'Owner edit' });
    const before = h.calls();
    h.threads.set(item.conversationId, unanswered(12));
    h.hasMore.set(item.conversationId, marker);
    const status = await h.service.status(session, item.itemId);
    assert.equal(status.run, null); assert.equal(status.batch.items[0].state, 'stale');
    assert.equal(status.batch.items[0].reason, 'MESSAGE_BATCH_CONTEXT_TRUNCATED');
    assert.equal(status.batch.items[0].edit, 'Owner edit'); assert.equal(h.calls(), before);
  }
});
test('an ambiguous tied ordering settles as stale and never exposes the obsolete reply', async () => {
  const h = harness(); const b = await admitted(h, 1); const item = b.items[0];
  const before = h.calls();
  h.threads.set(item.conversationId, [{ id: 'tie_a', senderUserId: 'customer', body: 'q', sentAt: '2026-10-09T09:00:00Z' }, { id: 'tie_b', senderUserId: session.subjectId, body: 'mine', sentAt: '2026-10-09T09:00:00Z' }]);
  const status = await h.service.status(session, item.itemId);
  assert.equal(status.run, null); assert.equal(status.batch.items[0].state, 'stale');
  assert.equal(status.batch.items[0].reason, 'MESSAGE_ORDER_AMBIGUOUS'); assert.equal(h.calls(), before);
});
test('saving during ambiguous ordering retains the newly submitted edit on the stale item', async () => {
  const h = harness(); const b = await admitted(h, 1); const item = b.items[0];
  const before = h.calls();
  h.threads.set(item.conversationId, [{ id: 'tie_a', senderUserId: 'customer', body: 'q', sentAt: '2026-10-09T09:00:00Z' }, { id: 'tie_b', senderUserId: session.subjectId, body: 'mine', sentAt: '2026-10-09T09:00:00Z' }]);
  const saved = await h.service.review(session, { batchId: b.batchId, itemId: item.itemId, action: 'save', edit: 'Owner follow-up edit' });
  assert.equal(saved.items[0].state, 'stale'); assert.equal(saved.items[0].reason, 'MESSAGE_ORDER_AMBIGUOUS');
  assert.equal(saved.items[0].edit, 'Owner follow-up edit'); assert.equal(saved.items[0].runId, item.runId);
  const status = await h.service.status(session, item.itemId);
  assert.equal(status.run, null); assert.equal(status.batch.items[0].edit, 'Owner follow-up edit');
  assert.equal(h.calls(), before, 'saving a blocked edit does not create another native run');
});
