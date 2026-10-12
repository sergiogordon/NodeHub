import { replyContext } from './message-context.mjs';

export const MESSAGE_DRAFT_BATCH_ROUTE = '/api/licenses/messaging/draft-batch';
export const MESSAGE_DRAFT_BATCH_LEASE_MS = 6 * 60_000;
const ID = /^[A-Za-z0-9_-]{1,160}$/;
const fail = (code, status = 409) => Object.assign(new Error(code), { code, status });
const code = error => /^[A-Z0-9_:-]{1,96}$/.test(error?.code ?? '') ? error.code : 'MESSAGE_BATCH_REQUEST_FAILED';
const quota = reason => /LIMIT|BUDGET|PAUSED|DISABLED|SETTINGS_CHANGED|KNOWLEDGE_CHANGED/.test(reason);
const done = item => ['generated', 'no_reply', 'failed', 'stale', 'skipped', 'sent'].includes(item.state);
// A newer inbound / changed eligibility is recoverable by marking the queue
// entry stale. A context we cannot safely order (tied ordering, or more unread
// history than the walk can bound) is the same: stale, never a stuck item.
const recoverable = value => /STALE|REPLIED|RESTRICTED|BINDING/.test(value);
const blockedContext = value => /MESSAGE_ORDER_AMBIGUOUS|MESSAGE_BATCH_CONTEXT_TRUNCATED/.test(value);
async function digest(parts) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts))));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** One user-requested step per invocation. No scheduler and no send transport. */
export function createMessageDraftBatch({ store, discover, loadTarget, loadConversation, runs, assertDrafting, assertSession = () => {}, beforeDraft = () => {}, now = Date.now }) {
  const stamp = () => new Date(now()).toISOString();
  async function write(session, previous, next) {
    await assertSession(session);
    const value = { ...next, revision: (previous?.revision ?? 0) + 1, updatedAt: stamp() };
    if (!await store.write(session, previous?.revision ?? 0, value)) throw fail('MESSAGE_BATCH_CONFLICT');
    return value;
  }
  async function requireBatch(session, batchId) {
    await assertSession(session);
    const batch = await store.read(session);
    if (!batch || batch.batchId !== batchId) throw fail('MESSAGE_BATCH_NOT_FOUND', 404);
    return batch;
  }
  async function current(session, item) {
    const target = await loadTarget(session, { licenseId: item.licenseId, conversationId: item.conversationId });
    const record = await loadConversation(session, target);
    await assertSession(session);
    const c = record?.conversation;
    if (!c || target.licenseId !== item.licenseId || target.conversationId !== item.conversationId || c.id !== item.conversationId
      || c.licenseId !== item.licenseId || c.leaseId !== target.leaseId || c.unoUserId !== session.subjectId
      || c.uloUserId !== (target.eligibility?.uloUserId ?? c.uloUserId)) throw fail('MESSAGE_BATCH_BINDING_INVALID');
    if (target.eligibility?.isEligible !== true || record.isArchived || record.myOptIn === false || record.theirOptIn === false || c.unoBlockedAt || c.uloBlockedAt) throw fail('CONVERSATION_RESTRICTED');
    const messages = (record.messages ?? []).map(message => ({ ...message, isMine: message.senderUserId === session.subjectId }));
    const context = replyContext(messages, 100);
    if (context.ambiguous) throw fail('MESSAGE_ORDER_AMBIGUOUS');
  // Missing hasMore is unknown, not an assertion that this is the entire
  // conversation. Without an owner message, an incomplete tail could hide an
  // earlier owner reply and make the generated draft unsafe to review.
  if (context.truncated || (record.hasMore !== false && !messages.some(message => message.isMine))) throw fail('MESSAGE_BATCH_CONTEXT_TRUNCATED');
    const latest = context.ordered.at(-1);
    if (!latest || latest.isMine) throw fail('MESSAGE_BATCH_ALREADY_REPLIED');
    if (!ID.test(latest.id)) throw fail('MESSAGE_BATCH_MESSAGE_INVALID');
    if (item.latestMessageId && item.latestMessageId !== latest.id) throw fail('SUPPORT_RUN_STALE_INPUT');
    return latest.id;
  }
  async function start(session, input) {
    if (!ID.test(input.requestId ?? '') || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 10) throw fail('MESSAGE_BATCH_REQUEST_INVALID', 400);
    await assertDrafting(session); await assertSession(session);
    const previous = await store.read(session);
    if (previous && (previous.requestId === input.requestId || !['completed', 'cancelled'].includes(previous.state) || previous.lease && Date.parse(previous.lease.expiresAt) > now())) return previous;
    return write(session, previous, { batchId: crypto.randomUUID(), requestId: input.requestId, limit: input.limit,
      state: 'ready', reason: null, cursor: null, discoveryDone: false, pages: 0, segmentPages: 0, inspected: 0, skippedCount: 0, queue: [], items: [], lease: null, createdAt: stamp() });
  }
  async function control(session, { batchId, action }) {
    if (!['pause', 'resume', 'cancel'].includes(action)) throw fail('MESSAGE_BATCH_REQUEST_INVALID', 400);
    const batch = await requireBatch(session, batchId);
    if (['completed', 'cancelled'].includes(batch.state)) return batch;
    if (action === 'resume') await assertDrafting(session);
    return write(session, batch, { ...batch, state: action === 'cancel' ? 'cancelled' : action === 'pause' ? 'paused' : 'ready', reason: null, ...(action === 'resume' ? { segmentPages: 0 } : {}) });
  }
  async function advance(session, { batchId }) {
    let batch = await requireBatch(session, batchId);
    if (batch.state !== 'ready') return batch;
    await assertDrafting(session);
    if (batch.lease && Date.parse(batch.lease.expiresAt) > now()) return batch;
    // After a lost response retry the same durable request key. Canonical native
    // runs recover their own lease and never repeat an uncertain model call.
    const token = crypto.randomUUID();
    batch = await write(session, batch, { ...batch, lease: { token, expiresAt: new Date(now() + MESSAGE_DRAFT_BATCH_LEASE_MS).toISOString() } });
    try {
      let item = batch.items.find(value => value.state === 'generating');
      if (!item && batch.items.length >= batch.limit) return finish({ ...batch, state: 'completed', reason: 'BATCH_LIMIT_REACHED' });
      if (!item && !batch.queue.length && !batch.discoveryDone) {
        if (batch.segmentPages >= 20) return finish({ ...batch, state: 'paused', reason: 'DISCOVERY_BOUND_REACHED' });
        const page = await discover(session, { afterId: batch.cursor });
        if (!Array.isArray(page.candidates) || page.candidates.length > 4 || page.nextCursor !== null && !ID.test(page.nextCursor ?? '')
          || page.nextCursor !== null && batch.cursor !== null && page.nextCursor <= batch.cursor) throw fail('MESSAGE_BATCH_PAGE_INVALID', 502);
        const queue = page.candidates.map(value => {
          if (!ID.test(value.licenseId ?? '') || !ID.test(value.conversationId ?? '')) throw fail('MESSAGE_BATCH_PAGE_INVALID', 502);
          return { licenseId: value.licenseId, conversationId: value.conversationId, alias: typeof value.alias === 'string' ? value.alias.slice(0, 160) : null };
        });
        batch = await replace({ ...batch, queue, cursor: page.nextCursor, discoveryDone: page.nextCursor === null, pages: batch.pages + 1, segmentPages: batch.segmentPages + 1 });
      }
      if (!item) {
        const candidate = batch.queue[0];
        if (!candidate) return finish({ ...batch, state: batch.discoveryDone ? 'completed' : 'ready' });
        batch = await replace({ ...batch, queue: batch.queue.slice(1), inspected: batch.inspected + 1 });
        let latest;
        try { latest = await current(session, candidate); }
        catch (error) {
          const reason = code(error);
          if (blockedContext(reason)) {
            const staleItem = {
              ...candidate,
              itemId: crypto.randomUUID(),
              latestMessageId: null,
              runId: null,
              state: 'stale',
              reason,
              edit: null,
              requestKey: null,
            };
            return finish({ ...batch, items: [...batch.items, staleItem], skippedCount: batch.skippedCount + 1, lastSkipReason: reason });
          }
          return finish({ ...batch, skippedCount: batch.skippedCount + 1, lastSkipReason: reason });
        }
        if (batch.items.some(value => value.conversationId === candidate.conversationId && value.latestMessageId === latest)) return finish(batch);
        item = { ...candidate, itemId: crypto.randomUUID(), latestMessageId: latest, runId: null, state: 'generating', reason: null, edit: null,
          requestKey: `message-batch-v1:${await digest([session.tenantId, session.subjectId, candidate.conversationId, latest])}` };
        batch = await replace({ ...batch, items: [...batch.items, item] });
      }
      try { await current(session, item); }
      catch (error) {
        const reason = code(error);
        if (!recoverable(reason) && !blockedContext(reason)) throw error;
        return finish({ ...batch, items: batch.items.map(value => value.itemId === item.itemId ? { ...value, state: 'stale', reason } : value) });
      }
      await assertDrafting(session);
      const before = await requireBatch(session, batchId);
      if (before.state !== 'ready' || before.lease?.token !== token) return finish(before);
      let run;
      try {
        await beforeDraft(session, item);
        const dispatchState = await requireBatch(session, batchId);
        if (dispatchState.state !== 'ready' || dispatchState.lease?.token !== token) return finish(dispatchState);
        await assertDrafting(session);
        run = await runs.create({ session, licenseId: item.licenseId, conversationId: item.conversationId, expectedLatestMessageId: item.latestMessageId, idempotencyKey: item.requestKey }, { assertSession: () => assertSession(session) });
      } catch (error) {
        const reason = code(error);
        // Preserve uncertain request keys; a later explicit resume reuses them.
        const uncertain = /TIMEOUT|FAILED|UNAVAILABLE|CONFLICT/.test(reason) && !quota(reason);
        return finish({ ...batch, state: quota(reason) || uncertain ? 'paused' : 'ready', reason,
          items: batch.items.map(value => value.itemId === item.itemId ? { ...value, state: uncertain || quota(reason) ? 'generating' : 'failed', reason } : value) });
      }
      if (run.reason === 'RUN_IN_PROGRESS') return finish({ ...batch, state: 'paused', reason: 'RUN_IN_PROGRESS' });
      const state = run.availability === 'generated' ? 'generated' : run.availability === 'no_reply' ? 'no_reply' : run.reason === 'SUPPORT_RUN_STALE_INPUT' ? 'stale' : 'failed';
      return finish({ ...batch, items: batch.items.map(value => value.itemId === item.itemId ? { ...value, runId: run.runId, state, reason: run.reason } : value),
        state: quota(run.reason ?? '') ? 'paused' : 'ready', reason: quota(run.reason ?? '') ? run.reason : null });
    } catch (error) {
      const latest = await requireBatch(session, batchId);
      if (latest.lease?.token === token) await finish({ ...latest, state: 'paused', reason: code(error) });
      throw error;
    }
    async function replace(next) {
      const fresh = await requireBatch(session, batchId);
      if (fresh.lease?.token !== token) throw fail('MESSAGE_BATCH_CONFLICT');
      const changed = new Map(next.items.filter(item => JSON.stringify(item) !== JSON.stringify(batch.items.find(value => value.itemId === item.itemId))).map(item => [item.itemId, item]));
      const freshIds = new Set(fresh.items.map(item => item.itemId));
      const items = fresh.items.map(item => changed.get(item.itemId) ?? item);
      for (const item of changed.values()) if (!freshIds.has(item.itemId)) items.push(item);
      // Pause/cancel is monotonic for this invocation; late completion keeps
      // its run pointer but never restarts processing after the human stops it.
      batch = await write(session, fresh, { ...next, items, state: fresh.state === 'ready' ? next.state : fresh.state });
      return batch;
    }
    async function finish(next) { return replace({ ...next, lease: null }); }
  }
  async function review(session, { batchId, itemId, action, edit }) {
    const batch = await requireBatch(session, batchId), item = batch.items.find(value => value.itemId === itemId);
    if (!item || !['save', 'skip'].includes(action) || action === 'save' && (typeof edit !== 'string' || edit.length > 5000)) throw fail('MESSAGE_BATCH_REVIEW_INVALID', 400);
    if (batch.lease && Date.parse(batch.lease.expiresAt) > now()) throw fail('MESSAGE_BATCH_BUSY');
    if (!done(item)) throw fail('MESSAGE_BATCH_BUSY');
    if (action === 'save') {
      try { await current(session, item); }
      catch (error) {
        const reason = code(error);
        // A save on a now-unorderable context must not throw the editor into a
        // dead end; settle the queue entry as stale and stop, without touching
        // any native run, reservation or send.
        if (!blockedContext(reason)) throw error;
        return write(session, batch, { ...batch, items: batch.items.map(value => value.itemId === itemId ? { ...value, state: 'stale', reason, edit } : value) });
      }
    }
    return write(session, batch, { ...batch, items: batch.items.map(value => value.itemId === itemId ? { ...value, ...(action === 'skip' ? { state: 'skipped' } : { edit }) } : value) });
  }
  async function status(session, itemId = null) {
    await assertSession(session);
    const batch = await store.read(session);
    if (!batch || !itemId) return { batch, run: null };
    const item = batch.items.find(value => value.itemId === itemId);
    if (!item?.runId) return { batch, run: null };
    try {
      const run = await runs.get({ session, runId: item.runId });
      if (run.latestMessageId !== item.latestMessageId || run.licenseId !== item.licenseId) throw fail('SUPPORT_RUN_STALE_INPUT');
      if (run.verifiedSentAt) {
        const sent = item.state === 'sent' ? batch : await write(session, batch, { ...batch, items: batch.items.map(value => value.itemId === itemId ? { ...value, state: 'sent', edit: null } : value) });
        return { batch: sent, run: null };
      }
      await current(session, item);
      return { batch, run };
    } catch (error) {
      // Never expose obsolete text as a currently reviewable reply. Preserve
      // native historical draft, but mark this queue item stale for navigation.
      const reason = code(error);
      if (recoverable(reason) || blockedContext(reason)) {
        // For an unorderable context keep the owner's saved edit on the entry
        // (the editor is only rendered for a live generated run, so no stale
        // reply text is exposed); for a newer reply clear it as before.
        const value = await write(session, batch, { ...batch, items: batch.items.map(value => value.itemId === itemId ? { ...value, state: 'stale', ...(blockedContext(reason) ? {} : { edit: null }), reason } : value) });
        return { batch: value, run: null };
      }
      throw error;
    }
  }
  return { start, advance, control, review, status };
}
