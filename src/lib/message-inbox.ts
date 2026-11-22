import { useEffect, useRef, useSyncExternalStore } from 'react';
import { BffClientError, readEnvelope } from './bff-client';

export type InboxItem = { conversationId: string; licenseId: string; alias: string | null; latestActivityAt: string; preview: string; latestFrom: 'you' | 'ulo' | 'unknown'; unreadCount: number; isArchived: boolean };
type Cursor = { before: string; beforeId: string };
export type InboxPage = { items: InboxItem[]; asOf: string; cutoff: string; older: boolean; next: Cursor | null };
type State = { items: InboxItem[]; loading: boolean; loadingOlder: boolean; complete: boolean; error: string | null; hasOlder: boolean; olderLoaded: boolean; unauthorized: boolean; loadedCount: number };
const EMPTY: State = { items: [], loading: false, loadingOlder: false, complete: false, error: null, hasOlder: true, olderLoaded: false, unauthorized: false, loadedCount: 0 };
export const INBOX_FRESH_MS = 30000;

export function createInboxResource(fetcher?: typeof fetch, now = Date.now) {
  let state = EMPTY;
  let updated = 0;
  let generation = 0;
  let page: InboxPage | null = null;
  let olderCursor: Cursor | null = null;
  let pending: Promise<void> | null = null;
  let controller: AbortController | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: Partial<State>) => { state = { ...state, ...next }; listeners.forEach(listener => listener()); };
  const merge = (items: InboxItem[]) => {
    const byId = new Map(state.items.map(item => [item.conversationId, item]));
    items.forEach(item => byId.set(item.conversationId, item));
    return [...byId.values()].sort((a, b) => b.latestActivityAt.localeCompare(a.latestActivityAt) || b.conversationId.localeCompare(a.conversationId));
  };
  async function read(older: boolean, cursor: Cursor | null, signal: AbortSignal) {
    const query = new URLSearchParams();
    if (page) { query.set('asOf', page.asOf); query.set('cutoff', page.cutoff); }
    if (older) query.set('older', '1');
    if (cursor) { query.set('before', cursor.before); query.set('beforeId', cursor.beforeId); }
    const result = await readEnvelope<InboxPage>(`/api/licenses/messaging/inbox?${query}`, fetcher, signal);
    const data = result.data;
    if (result.state !== 'ok' || !data || !Array.isArray(data.items) || data.items.length > 100 || typeof data.asOf !== 'string' || typeof data.cutoff !== 'string' || data.older !== older
      || data.items.some(item => !item || typeof item.conversationId !== 'string' || typeof item.licenseId !== 'string' || !Number.isFinite(Date.parse(item.latestActivityAt)) || typeof item.preview !== 'string')
      || (data.next !== null && (!data.next || typeof data.next.before !== 'string' || typeof data.next.beforeId !== 'string'))
      || (cursor && data.next?.before === cursor.before && data.next?.beforeId === cursor.beforeId)) throw new BffClientError('MESSAGE_INBOX_RESPONSE_INVALID', 502);
    return data;
  }
  function load(older = false, force = false): Promise<void> {
    if (pending) return controller?.signal.aborted ? pending.then(() => load(older, force)) : pending;
    if (!older && !force && state.complete && now() - updated < INBOX_FRESH_MS) return Promise.resolve();
    if (older && (!state.complete || !state.hasOlder)) return Promise.resolve();
    const currentGeneration = generation;
    controller = new AbortController();
    const signal = controller.signal;
    publish({ loading: true, loadingOlder: older, error: null, unauthorized: false, ...(!older ? { complete: false, loadedCount: 0 } : {}) });
    pending = (async () => {
      try {
        if (older) {
          const next = await read(true, olderCursor, signal);
          signal.throwIfAborted();
          olderCursor = next.next;
          publish({ items: merge(next.items), hasOlder: next.next !== null, olderLoaded: true });
        } else {
          // Refresh keeps the previous rows on screen and merges fresh pages by id.
          // Once the last page lands, rows the fresh load did not return are dropped,
          // so the final list equals the fresh load. Pages become visible immediately.
          page = null;
          const fresh = new Set<string>();
          let cursor: Cursor | null = null;
          for (let count = 0; ; count++) {
            if (count >= 500) throw new BffClientError('MESSAGE_INBOX_COVERAGE_LIMIT', 502);
            const next = await read(false, cursor, signal);
            signal.throwIfAborted();
            page = next;
            next.items.forEach(item => fresh.add(item.conversationId));
            if (count === 0) olderCursor = null;
            const merged = merge(next.items);
            publish({ items: next.next === null ? merged.filter(item => fresh.has(item.conversationId)) : merged, loadedCount: fresh.size, complete: next.next === null, hasOlder: true, olderLoaded: false });
            cursor = next.next;
            if (!cursor) break;
          }
          updated = now();
        }
      } catch (error) {
        if (!signal.aborted) {
          const unauthorized = error instanceof BffClientError && error.status === 401;
          publish({ ...(unauthorized ? { items: [], complete: false } : {}), unauthorized, error: unauthorized ? 'Session expired. Reconnect your wallet.' : 'History could not be fully loaded. Retry to confirm coverage.' });
        }
      } finally {
        if (generation === currentGeneration) { publish({ loading: false, loadingOlder: false }); pending = null; controller = null; }
      }
    })();
    return pending;
  }
  return {
    snapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); queueMicrotask(() => { if (!listeners.size) controller?.abort(); }); }; },
    load,
    clear() { generation++; controller?.abort(); controller = null; pending = null; state = EMPTY; updated = 0; page = null; olderCursor = null; listeners.forEach(listener => listener()); },
  };
}
const resources = new Map<string, ReturnType<typeof createInboxResource>>();
const idle = createInboxResource();
function resourceFor(identity?: string) {
  if (!identity) return idle;
  let resource = resources.get(identity);
  if (!resource) {
    resource = createInboxResource(); resources.set(identity, resource);
    if (resources.size > 4) { const oldest = resources.keys().next().value!; resources.get(oldest)?.clear(); resources.delete(oldest); }
  }
  return resource;
}
export function clearMessageInboxCache() {
  for (const resource of resources.values()) resource.clear();
  resources.clear();
}
export function useMessageInbox(identity?: string, revision = 0) {
  const resource = resourceFor(identity);
  const state = useSyncExternalStore(resource.subscribe, resource.snapshot, () => EMPTY);
  const previousRevision = useRef(revision);
  useEffect(() => {
    const force = previousRevision.current !== revision;
    previousRevision.current = revision;
    if (identity) void resource.load(false, force);
  }, [resource, identity, revision]);
  return { ...state, refresh: () => resource.load(false, true), loadOlder: () => resource.load(true) };
}

/** Keep one session subscriber while the inbox warms, independent of navigation. */
export function warmMessageInbox(identity: string, onUnauthorized: () => void) {
  const resource = resourceFor(identity);
  const stop = resource.subscribe(() => { if (resource.snapshot().unauthorized) onUnauthorized(); });
  void resource.load();
  return stop;
}
