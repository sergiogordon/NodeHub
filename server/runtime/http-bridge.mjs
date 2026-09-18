/**
 * Bridges the Web Request/Response platform to the Node `(req, res)` shape the
 * existing BFF handlers already implement.
 *
 * The BFF uses only a small, fixed part of Node's API: `headers`, `method`,
 * `url`, `socket.remoteAddress`, and an async-iterable body on the request,
 * plus `setHeader`/`writeHead`/`statusCode`/`write`/`end`/`headersSent`/
 * `destroy` on the response. This module provides exactly that and nothing
 * more, so both runtimes execute one tested request path instead of two
 * implementations that can drift.
 */

const encoder = new TextEncoder();
const NO_BODY_STATUS = new Set([101, 204, 205, 304]);

export function createNodeRequest(request, { remoteAddress, waitUntil } = {}) {
  const url = new URL(request.url);
  const headers = Object.create(null);
  for (const [name, value] of request.headers) headers[name.toLowerCase()] = value;
  // Node always delivers a Host header and the BFF authorizes on it. The
  // Workers runtime does not always expose one, so derive it from the URL.
  if (!headers.host) headers.host = url.host;
  const body = request.body;
  const nodeRequest = {
    method: request.method,
    url: `${url.pathname}${url.search}`,
    headers,
    socket: { remoteAddress: remoteAddress ?? "127.0.0.1" },
    async *[Symbol.asyncIterator]() {
      if (!body) return;
      const reader = body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          if (value) yield value;
        }
      } finally {
        reader.releaseLock();
      }
    },
  };
  if (typeof waitUntil === "function") nodeRequest.waitUntil = waitUntil;
  return nodeRequest;
}

export function createNodeResponse() {
  const chunks = [];
  const headers = new Map();
  let status = 200;
  let headersSent = false;
  let destroyed = false;
  let ended = false;
  let resolveFinished;
  const finished = new Promise((resolve) => { resolveFinished = resolve; });
  const setHeader = (name, value) => {
    if (value === undefined) return;
    // A repeated header keeps its array, the way Node keeps it. Collapsing it
    // here is what turned the two Set-Cookie values `/api/auth/verify` issues
    // into one comma-joined line, which a browser parses as a single cookie with
    // a mangled attribute list instead of two cookies — so the session cookie
    // never landed and sign-in could not complete in a real browser.
    headers.set(String(name).toLowerCase(), Array.isArray(value) ? value.map(String) : String(value));
  };
  const res = {
    get statusCode() { return status; },
    set statusCode(value) { status = Number(value); },
    get headersSent() { return headersSent; },
    setHeader,
    getHeader: (name) => headers.get(String(name).toLowerCase()),
    removeHeader: (name) => { headers.delete(String(name).toLowerCase()); },
    writeHead(value, extra) {
      status = Number(value);
      headersSent = true;
      if (Array.isArray(extra)) {
        for (let index = 0; index + 1 < extra.length; index += 2) setHeader(extra[index], extra[index + 1]);
      } else if (extra && typeof extra === "object") {
        for (const [name, headerValue] of Object.entries(extra)) setHeader(name, headerValue);
      }
      return res;
    },
    write(chunk) {
      if (chunk !== undefined && chunk !== null) chunks.push(chunk);
      headersSent = true;
      return true;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) chunks.push(chunk);
      headersSent = true;
      ended = true;
      resolveFinished();
      return res;
    },
    destroy() {
      destroyed = true;
      resolveFinished();
      return res;
    },
  };
  return {
    res,
    finished,
    state: () => ({ status, headers, chunks, destroyed, ended, headersSent }),
  };
}

function toBytes(chunk) {
  if (typeof chunk === "string") return encoder.encode(chunk);
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return encoder.encode(String(chunk));
}

function concatBytes(chunks) {
  const parts = chunks.map(toBytes);
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return merged;
}

/**
 * Run a Node-style `(req, res)` handler against a Web request and return the
 * response it produced. Throws if the handler throws; a destroyed response
 * yields no body, matching Node's `res.destroy()` semantics for a partial write.
 */
export async function runNodeHandler(handler, request, { remoteAddress, waitUntil } = {}) {
  const nodeRequest = createNodeRequest(request, { remoteAddress, waitUntil });
  const { res, finished, state } = createNodeResponse();
  await handler(nodeRequest, res);
  // Defensive: a handler that returns without ending must not hang the request.
  if (!state().ended && !state().destroyed) res.end();
  await finished;
  const result = state();
  const headers = new Headers();
  for (const [name, value] of result.headers) {
    if (!Array.isArray(value)) { headers.set(name, value); continue; }
    // Node writes one line per element for Set-Cookie. Every other repeated
    // header is a single comma-joined line, which is Node's own behaviour.
    if (name === "set-cookie") for (const entry of value) headers.append(name, entry);
    else headers.set(name, value.join(", "));
  }
  const omitBody = result.destroyed || request.method === "HEAD" || NO_BODY_STATUS.has(result.status);
  return new Response(omitBody ? null : concatBytes(result.chunks), { status: result.status, headers });
}

/** The client address the BFF uses for rate limiting. */
export function clientAddressOf(request) {
  // Cloudflare sets CF-Connecting-IP on the incoming request and overwrites any
  // client-supplied value, so it is the same trust level as Node's remoteAddress.
  return request.headers.get("cf-connecting-ip") ?? undefined;
}
