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
let scoped = false;
let generation = 0;
const entries = new Map<string, Entry>();

/**
 * Server reads (Next.js only). A workspace page can read a few entry routes on
 * the server, as the visitor, and stream each response body into the document
 * inside its Suspense boundary as `<template data-nodehub-read="/api/...">`.
 * The page's prerendered frame names the reads it will stream with
 * `<template data-nodehub-read-expected="/api/...">`. The first browser read
 * of such a route in this document takes the streamed body instead of going to
 * the network, waiting (at most until the document has finished streaming) if
 * the body has not arrived yet. No body, an empty marker, or a later session
 * means an ordinary network read. Each body is used once.
 *
 * The bodies are read straight from the DOM rather than handed over through
 * React, so they are usable as soon as the HTML parser has seen them, however
 * late React gets round to hydrating the boundary.
 */
export const SERVER_READS = ['/api/dashboard/summary', '/api/statistics?page=1', '/api/licenses/pending-rewards'] as const;
const serverReadable = new Set<string>(SERVER_READS);
const readInDocument = new Set<string>();
let serverReadsUsable = true;

function documentTemplate(attribute: string, path: string): HTMLTemplateElement | null {
  for (const element of document.querySelectorAll<HTMLTemplateElement>(`template[${attribute}]`)) {
    if (element.getAttribute(attribute) === path) return element;
  }
  return null;
}

function templateBody(element: HTMLTemplateElement): string | null {
  // The body is an attribute (see app/(workspace)/server-reads.tsx): text
  // inside a <template> breaks hydration. An empty value means the server read
  // failed and the browser reads the route itself.
  return element.getAttribute('data-nodehub-body') || null;
}

function documentStreamed(): Promise<void> {
  if (document.readyState !== 'loading') return Promise.resolve();
  return new Promise(resolve => document.addEventListener('DOMContentLoaded', () => resolve(), { once: true }));
}

/** The server-read body for this route, or null to read it from the network. */
const jsonResponse = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });

/**
 * GET through a server read when this document carries one, otherwise the
 * network. Without a server read the network call is made synchronously, as
 * before, so callers that abort or rescope right away see no extra tick.
 */
function readFirstFromDocument(path: string, init: RequestInit, fetcher: typeof fetch): Promise<Response> {
  const first = !readInDocument.has(path);
  readInDocument.add(path);
  const eligible = first && serverReadsUsable && fetcher === fetch && (init.method ?? 'GET') === 'GET' && serverReadable.has(path) && typeof document !== 'undefined';
  if (!eligible) return fetcher(path, init);
  const streamed = documentTemplate('data-nodehub-read', path);
  if (streamed) {
    const body = templateBody(streamed);
    return body !== null ? Promise.resolve(jsonResponse(body)) : fetcher(path, init);
  }
  if (!documentTemplate('data-nodehub-read-expected', path)) return fetcher(path, init);
  // Named by the frame but not streamed yet: it arrives before the document finishes.
  return documentStreamed().then(() => {
    init.signal?.throwIfAborted();
    const late = serverReadsUsable ? documentTemplate('data-nodehub-read', path) : null;
    const body = late ? templateBody(late) : null;
    return body !== null ? jsonResponse(body) : fetcher(path, init);
  });
}

export function clearSessionReads() {
  generation++;
  for (const entry of entries.values()) entry.controller.abort();
  entries.clear();
  serverReadsUsable = false;
}
export function setSessionReadScope(next: string | null) {
  if (scope === next) return;
  // The first session this document opens is the one its server reads were
  // made with; every later change of session drops them.
  const first = !scoped && scope === null;
  const usable = serverReadsUsable;
  clearSessionReads();
  if (first) serverReadsUsable = usable;
  if (next !== null) scoped = true;
  scope = next;
  for (const listener of scopeListeners) listener(next);
}

const scopeListeners = new Set<(scope: string | null) => void>();
/** Called now and on every sign-in, account switch and sign-out. `null` means nobody is signed in. */
export function subscribeSessionScope(listener: (scope: string | null) => void) {
  scopeListeners.add(listener);
  listener(scope);
  return () => { scopeListeners.delete(listener); };
}

export function sessionReadFetch(path: string, init: RequestInit = {}, fetcher: typeof fetch = fetch): Promise<Response> {
  if ((init.method ?? 'GET') !== 'GET') { clearSessionReads(); return fetcher(path, init).finally(clearSessionReads); }
  if (!scope || !allowed.has(path) || fetcher !== fetch) return readFirstFromDocument(path, init, fetcher);
  const signal = init.signal;
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  let entry = entries.get(path);
  if (entry?.settled && entry.expires <= Date.now()) { entries.delete(path); entry = undefined; }
  if (!entry) {
    const controller = new AbortController();
    const epoch = generation;
    const next: Entry = { controller, users: 0, settled: false, expires: 0, promise: Promise.resolve({ body: "", status: 200, headers: [] }) };
    next.promise = (async () => {
      const response = await readFirstFromDocument(path, { ...init, signal: controller.signal }, fetcher);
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
export async function warmWorkspaceReads(signal: AbortSignal, onUnauthorized: () => void, communityAvailable = false, skip: ReadonlySet<string> = new Set()) {
  const paths: string[] = [...WORKSPACE_READS.filter(path => !skip.has(path)), ...(communityAvailable ? [COMMUNITY_READ] : [])];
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
