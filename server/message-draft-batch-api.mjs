import { createMessageDraftBatch } from './message-draft-batch.mjs';
import { createD1MessageDraftBatchStore, createMemoryMessageDraftBatchStore } from './storage/d1-message-draft-batch-store.mjs';
const fail = (code, status = 400) => Object.assign(new Error(code), { code, status });
const publicBatch = batch => batch ? { ...batch, lease: batch.lease ? { expiresAt: batch.lease.expiresAt } : null,
  items: batch.items.map(({ requestKey: _key, ...item }) => item), requestId: undefined, queue: undefined } : null;

export const MESSAGE_DRAFT_BATCH_OWNER = 'acct_16cf963c3e7d43ec9c9fb174de9b232c';
export const messageDraftBatchAvailable = (env, ownerBeta, session) => env.NODEHUB_MESSAGE_DRAFT_BATCH_ENABLED === '1' && ownerBeta.available === true && session.subjectId === MESSAGE_DRAFT_BATCH_OWNER;

/** BFF integration owns session, origin, JSON and live-mode authorization. */
export function createMessageDraftBatchApi({ db, storageKey, ownerBeta, supportRuns, liveData, assertSession, assertDrafting, beforeDraft, available = () => false }) {
  let service;
  const getService = () => service ??= createMessageDraftBatch({
    store: db ? createD1MessageDraftBatchStore({ db, storageKey }) : createMemoryMessageDraftBatchStore(),
    discover: liveData.readUnreadMessagingConversationPage,
    loadTarget: liveData.readOwnedMessagingTarget,
    loadConversation: liveData.readMessagingConversation,
    runs: ownerBeta.available ? ownerBeta.service : supportRuns,
    assertSession, beforeDraft, assertDrafting: async session => {
      await assertDrafting(session);
      if (ownerBeta.available) await ownerBeta.assertDrafting(session);
    },
  });
  return {
    async read(session, query) {
      if ([...query.keys()].some(key => key !== 'itemId') || query.getAll('itemId').length > 1) throw fail('MESSAGE_BATCH_QUERY_INVALID');
      if (!await available(session)) return { available: false, batch: null, run: null };
      const result = await getService().status(session, query.get('itemId'));
      return { available: true, ...result, batch: publicBatch(result.batch) };
    },
    async command(session, body) {
      if (!await available(session)) throw fail('MESSAGE_BATCH_UNAVAILABLE', 503);
      const keys = {
        start: ['action', 'requestId', 'limit'], advance: ['action', 'batchId'], pause: ['action', 'batchId'], resume: ['action', 'batchId'], cancel: ['action', 'batchId'], save: ['action', 'batchId', 'itemId', 'edit'], skip: ['action', 'batchId', 'itemId'],
      };
      if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.hasOwn(keys, body.action) || Object.keys(body).some(key => !keys[body.action].includes(key))) throw fail('MESSAGE_BATCH_REQUEST_INVALID');
      const batch = body.action === 'start' ? await getService().start(session, body)
        : body.action === 'advance' ? await getService().advance(session, body)
        : ['save', 'skip'].includes(body.action) ? await getService().review(session, body) : await getService().control(session, body);
      return { available: true, batch: publicBatch(batch), run: null };
    },
  };
}
