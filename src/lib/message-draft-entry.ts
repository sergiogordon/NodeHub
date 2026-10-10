import { requestDraftBatch, type DraftBatch, type DraftBatchItem, type DraftBatchResult } from './message-draft-batch.ts';

/** An explicit inbox click enters review. Saved queues win over new paid work. */
export async function enterDraftReview({ requestId, forceNew = false, request = requestDraftBatch, active, onBatch, onDraft }: {
  requestId: string;
  forceNew?: boolean;
  request?: typeof requestDraftBatch;
  active: () => boolean;
  onBatch: (batch: DraftBatch | null) => void;
  onDraft: (item: DraftBatchItem, result: DraftBatchResult) => void;
}) {
  let result = await request();
  if (!active()) return;
  let batch = result.batch;
  onBatch(batch);
  // Loading a saved result revalidates current message, ownership and consent.
  // Walk past stale drafts without preparing them again or spending on re-entry.
  let opened = false;
  async function openFirst(value: DraftBatch) {
    if (opened) return;
    for (const item of value.items.filter(item => item.state === 'generated')) {
      const saved = await request(null, item.itemId);
      if (!active()) return;
      batch = saved.batch;
      onBatch(batch);
      const currentItem = batch?.items.find(row => row.itemId === item.itemId);
      if (saved.run && currentItem?.state === 'generated') {
        opened = true; onDraft(currentItem, saved); return;
      }
    }
  }
  if (batch && !forceNew) await openFirst(batch);
  if (!active()) return;
  if (!batch || (forceNew || !opened) && ['completed', 'cancelled'].includes(batch.state)) {
    result = await request({ action: 'start', requestId, limit: 4 });
    if (!active()) return;
    batch = result.batch; onBatch(batch);
  }
  // Paused/error/uncertain queues require deliberate Resume. Terminal queues
  // with reusable drafts open them first; an explicit new entry checks for new
  // unread messages when no draft remains. Stable native keys avoid recharging.
  while (active() && batch?.state === 'ready' && !batch.lease) {
    result = await request({ action: 'advance', batchId: batch.batchId });
    if (!active()) return;
    batch = result.batch; onBatch(batch);
    if (!batch) throw new Error('The saved draft queue is unavailable. Refresh its status.');
    await openFirst(batch);
  }
}
