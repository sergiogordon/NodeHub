/** Small, memory-only cache for explicitly selected workspace entry reads.
 * Never cache commands, auth, per-recipient details, or incomplete scans.
 * Each consumer owns its cancellation; navigation cannot cancel sign-in warming.
 */
export const WORKSPACE_READS = [
  '/api/dashboard/summary', '/api/statistics?page=1', '/api/bridge', '/api/account/status',
  '/api/rewards/allocations?page=1', '/api/rewards/withdrawals?page=1',
  '/api/license-pass/passes', '/api/billing/status', '/api/billing/invoices',
] as const;
export const COMMUNITY_READ = '/api/licenses/messaging/broadcast/community';
const allowed = new Set<string>([...WORKSPACE_READS, COMMUNITY_READ]);
const TTL_MS = 30_000;
type Snapshot = { body: string; status: number; headers: [string, string][] };
type Entry = { promise: Promise<Snapshot>; controller: AbortController; users: number; settled: boolean; expires: number };
let scope: string | null = null;
let generation = 0;
const entries = new Map<string, Entry>();

export function clearSessionReads() {
  generation++;
  for (const entry of entries.values()) entry.controller.abort();
  entries.clear();
}
export function setSessionReadScope(next: string | null) {
  if (scope !== next) { clearSessionReads(); scope = next; }
}

export function sessionReadFetch(path: string, init: RequestInit = {}, fetcher: typeof fetch = fetch): Promise<Response> {
  if ((init.method ?? 'GET') !== 'GET') { clearSessionReads(); return fetcher(path, init).finally(clearSessionReads); }
  if (!scope || !allowed.has(path) || fetcher !== fetch) return fetcher(path, init);
  const signal = init.signal;
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  let entry = entries.get(path);
  if (entry?.settled && entry.expires <= Date.now()) { entries.delete(path); entry = undefined; }
  if (!entry) {
    const controller = new AbortController();
    const epoch = generation;
    const next: Entry = { controller, users: 0, settled: false, expires: 0, promise: Promise.resolve({ body: "", status: 200, headers: [] }) };
    next.promise = (async () => {
      const response = await fetcher(path, { ...init, signal: controller.signal });
      const body = await response.text();
      if (generation !== epoch || controller.signal.aborted) throw new DOMException("Session changed", "AbortError");
      let valid = false;
      try { const envelope = JSON.parse(body); valid = response.ok && envelope.version === 1 && ((envelope.state === 'ok' && envelope.route === path.split('?')[0]) || envelope.ok === true) && envelope.data != null; } catch { /* Consumer reports invalid envelopes. */ }
      if (valid && generation === epoch && !controller.signal.aborted) next.expires = Date.now() + TTL_MS;
      else if (entries.get(path) === next) entries.delete(path);
      return { body, status: response.status, headers: Array.from(response.headers.entries()) };
    })().finally(() => { next.settled = true; if (!next.expires && entries.get(path) === next) entries.delete(path); });
    entries.set(path, next);
    entry = next;
  }
  const shared = entry;
  shared.users++;
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = () => {
      if (done) return false;
      done = true; signal?.removeEventListener('abort', abort); shared.users--;
      if (!shared.users && !shared.settled) { if (entries.get(path) === shared) entries.delete(path); shared.controller.abort(); }
      return true;
    };
    const abort = () => { if (finish()) reject(signal?.reason ?? new DOMException('Aborted', 'AbortError')); };
    signal?.addEventListener('abort', abort, { once: true });
    shared.promise.then(value => { if (finish()) resolve(new Response(value.body, { status: value.status, headers: value.headers })); }, error => { if (finish()) reject(error); });
  });
}

/** Two light reads at a time; a failing optional page never blocks the rest. */
export async function warmWorkspaceReads(signal: AbortSignal, onUnauthorized: () => void, communityAvailable = false) {
  const paths: string[] = [...WORKSPACE_READS, ...(communityAvailable ? [COMMUNITY_READ] : [])];
  const run = async () => {
    while (paths.length && !signal.aborted) {
      const path = paths.shift()!;
      try {
        const response = await sessionReadFetch(path, { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
        if (response.status === 401 && !signal.aborted) { onUnauthorized(); return; }
      } catch { /* The foreground page retains its own retry and error UI. */ }
    }
  };
  await Promise.all([run(), run()]);
}
