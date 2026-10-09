import { LicenseMessagingError, type SupportRun } from './bff-client.ts';
const ROUTE = '/api/licenses/messaging/draft-batch';
export type DraftBatchItem = { itemId: string; licenseId: string; conversationId: string; alias: string | null; latestMessageId: string | null; runId: string | null; state: 'generating' | 'generated' | 'no_reply' | 'failed' | 'stale' | 'skipped' | 'sent'; reason: string | null; edit: string | null };
export type DraftBatch = { batchId: string; revision: number; state: 'ready' | 'paused' | 'completed' | 'cancelled'; reason: string | null; limit: number; inspected: number; pages: number; discoveryDone: boolean; cursor: string | null; items: DraftBatchItem[]; lease: { expiresAt: string } | null };
export type DraftBatchResult = { available?: boolean; batch: DraftBatch | null; run: SupportRun | null };
const ID = /^[A-Za-z0-9_-]{1,160}$/;
export async function requestDraftBatch(body: Record<string, unknown> | null = null, itemId?: string, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<DraftBatchResult> {
  const response = await fetcher(ROUTE + (itemId ? `?itemId=${encodeURIComponent(itemId)}` : ''), { method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : {}, ...(body ? { body: JSON.stringify(body) } : {}), signal });
  const envelope = await response.json();
  if (!response.ok || !envelope.ok) throw new LicenseMessagingError(envelope.error?.code ?? envelope.code ?? 'MESSAGE_BATCH_REQUEST_FAILED', response.status);
  const result = envelope.data as DraftBatchResult;
  if (!result || !('batch' in result) || result.batch && (!ID.test(result.batch.batchId) || !Number.isSafeInteger(result.batch.revision) || result.batch.revision < 1 || !['ready', 'paused', 'completed', 'cancelled'].includes(result.batch.state)
    || !Number.isSafeInteger(result.batch.limit) || result.batch.limit < 1 || result.batch.limit > 10 || !Array.isArray(result.batch.items) || result.batch.items.length > 10
    || result.batch.items.some(item => !ID.test(item.itemId) || !ID.test(item.licenseId) || !ID.test(item.conversationId) || !['generating', 'generated', 'no_reply', 'failed', 'stale', 'skipped', 'sent'].includes(item.state)))) throw new LicenseMessagingError('MESSAGE_BATCH_RESULT_INVALID', 502);
  if (result.run && (!ID.test(result.run.runId) || !Array.isArray(result.run.reviewReasons) || !['generated', 'no_reply', 'unavailable'].includes(result.run.availability))) throw new LicenseMessagingError('MESSAGE_BATCH_RESULT_INVALID', 502);
  return result;
}
