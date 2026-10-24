import { BffClientError, getTaskAllocations, getTaskReport, type ReadEnvelope, type TaskAllocationPage, type TaskReport, type TaskWindowId } from './bff-client';
import { startResourceRead, type Resource } from './resource-state';

export type TaskSelection = { window: TaskWindowId; page?: number; task?: string; status?: string; query?: string };
export const taskReportKey = (identity: string, range: TaskWindowId) => `task-report:${identity}:${range}`;
export const taskPageKey = (identity: string, selection: TaskSelection) => `task-page:${identity}:${JSON.stringify([selection.window, selection.page ?? 1, selection.task ?? 'all', selection.status ?? 'all', selection.query ?? ''])}`;

function delay(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const abort = () => { clearTimeout(timer); reject(signal?.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}
export async function pollTaskReady<T extends { state: string }>(read: (signal?: AbortSignal) => Promise<ReadEnvelope<T>>, signal?: AbortSignal, onProgress?: (envelope: ReadEnvelope<T>) => void) {
  const deadline = Date.now() + 180_000;
  for (let attempt = 0; attempt < 200 && Date.now() < deadline; attempt++) {
    signal?.throwIfAborted();
    const envelope = await read(signal);
    if (envelope.state === 'error' || envelope.state === 'unavailable') throw new BffClientError('TASK_REPORT_UNAVAILABLE', 503);
    if (envelope.data?.state === 'ready') return envelope;
    onProgress?.(envelope);
    await delay(100, signal);
  }
  throw new BffClientError('BFF_READ_TIMEOUT', 504);
}
export function startTaskReport(identity: string, scopeKey: string, range: TaskWindowId, publish: (value: Resource<TaskReport>) => void, onUnauthorized: () => void, force = false) {
  const key = taskReportKey(scopeKey, range);
  return startResourceRead(key, signal => pollTaskReady(s => getTaskReport(range, undefined, s), signal), publish, onUnauthorized, { cacheKey: key, scopeKey, freshMs: force ? 0 : 30_000 });
}
export function startTaskPage(identity: string, scopeKey: string, selection: TaskSelection, publish: (value: Resource<TaskAllocationPage>) => void, onUnauthorized: () => void, force = false) {
  const key = taskPageKey(scopeKey, selection);
  let active = true;
  const stop = startResourceRead(key, signal => pollTaskReady(s => getTaskAllocations(selection, undefined, s), signal, envelope => {
    if (active && !signal?.aborted && envelope.data?.allocations.length) publish({ identity: key, data: envelope.data, loading: true, error: null, partial: true, missing: [] });
  }), publish, onUnauthorized, { cacheKey: key, scopeKey, freshMs: force ? 0 : 30_000 });
  return () => { active = false; stop(); };
}
/** Own the scan at session level, so a route change cannot discard its work. */
export function warmTasks(identity: string, scopeKey: string, onUnauthorized: () => void) {
  const stops: (() => void)[] = [];
  let expanded = false;
  stops.push(startTaskReport(identity, scopeKey, 'all', result => {
    if (result.loading || !result.data || result.error || expanded) return;
    expanded = true;
    for (const range of ['all', '1d', '7d', '30d'] as const) {
      if (range !== 'all') stops.push(startTaskReport(identity, scopeKey, range, () => {}, onUnauthorized));
      stops.push(startTaskPage(identity, scopeKey, { window: range }, () => {}, onUnauthorized));
    }
  }, onUnauthorized));
  return () => stops.forEach(stop => stop());
}
