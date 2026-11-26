/**
 * Cloudflare runtime for the NodeHub BFF.
 *
 * Same boundary contract as the Node profile:
 *   1. canonical host enforcement (421 for anything else),
 *   2. HSTS on every response,
 *   3. `/api/*` and the public `/widget.js` dispenser loader through the BFF
 *      handler, everything else from the static asset binding with no SPA
 *      fallback,
 *   4. a JSON 500 instead of a stack trace or a partially declared success.
 *
 * The BFF itself is unchanged: `runNodeHandler` adapts the Web request to the
 * Node `(req, res)` shape the existing handlers implement, so both profiles
 * execute one tested request path.
 */
import { configFromEnv, createBffRequestHandler } from "../bff.mjs";
import { contentSecurityPolicy } from "../static-policy.mjs";
import { clientAddressOf, runNodeHandler } from "./http-bridge.mjs";
import { isApplicationRequestPath } from "./application-paths.mjs";
import { HSTS_MAX_AGE, INTERNAL_ERROR_BODY } from "./node-runtime.mjs";
import { ORIGIN_AUTH_HEADER, canonicalizeProxiedRequest, originProxyConfigFromEnv, secretsMatch, withoutProxyHeaders } from "./origin-proxy.mjs";

const ASSET_TYPES = Object.freeze({
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".json": "application/json",
});

const STATIC_SECURITY_HEADERS = Object.freeze({
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), geolocation=(), microphone=()",
});

const ROOT_ASSETS = Object.freeze({
  "/robots.txt": Object.freeze({ type: "text/plain; charset=utf-8", cache: "public, max-age=3600" }),
  "/sitemap.xml": Object.freeze({ type: "application/xml; charset=utf-8", cache: "public, max-age=3600" }),
  "/llms.txt": Object.freeze({ type: "text/plain; charset=utf-8", cache: "public, max-age=300" }),
  "/docs/license-pass.md": Object.freeze({ type: "text/markdown; charset=utf-8", cache: "public, max-age=300" }),
  "/docs/license-pass": Object.freeze({ type: "text/markdown; charset=utf-8", cache: "public, max-age=300", file: "/docs/license-pass.md" }),
});
const ENTRY_PATHS = new Set(["/", "/index.html", "/privacy", "/privacy/", "/terms", "/terms/"]);

const encoder = new TextEncoder();

function extensionOf(pathname) {
  const index = pathname.lastIndexOf(".");
  return index === -1 ? "" : pathname.slice(index).toLowerCase();
}

async function sha256Base64(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export { contentSecurityPolicy };

/**
 * Static hosting over the `assets` binding. Only the built entry document and
 * `/assets/*` build output are public: no source, no source maps, and no SPA
 * fallback, matching `static-site.mjs`.
 */
export function createCloudflareAssetSite({ assets }) {
  if (!assets || typeof assets.fetch !== "function") throw new Error("CLOUDFLARE_ASSETS_BINDING_REQUIRED");
  let indexPromise = null;
  let policyPromise = null;
  const indexDocument = () => {
    indexPromise ??= (async () => {
      const response = await assets.fetch(new Request("https://assets.nodehub.internal/index.html"));
      if (!response.ok) throw new Error("CLOUDFLARE_ASSETS_INDEX_MISSING");
      return response.text();
    })();
    return indexPromise;
  };
  const policy = () => {
    policyPromise ??= indexDocument()
      .then(async (html) => {
        const inline = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
          .map((match) => match[1])
          .filter((source) => source.trim());
        return contentSecurityPolicy(await Promise.all(inline.map((source) => sha256Base64(source).then((hash) => `'sha256-${hash}'`))));
      })
      // A missing entry document is reported by the request itself; it must not
      // become an unhandled rejection that takes down the whole isolate.
      .catch(() => contentSecurityPolicy([]));
    return policyPromise;
  };

  return async function serveAsset(request) {
    const headers = new Headers(STATIC_SECURITY_HEADERS);
    headers.set("content-security-policy", await policy());
    if (request.method !== "GET" && request.method !== "HEAD") {
      headers.set("allow", "GET, HEAD");
      return new Response(null, { status: 405, headers });
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url).pathname);
    } catch {
      return new Response(null, { status: 400, headers });
    }
    if (ENTRY_PATHS.has(pathname)) {
      const html = await indexDocument();
      headers.set("content-type", "text/html; charset=utf-8");
      headers.set("cache-control", "no-store");
      return new Response(request.method === "HEAD" ? null : html, { status: 200, headers });
    }
    const rootAsset = ROOT_ASSETS[pathname];
    if (rootAsset) {
      const asset = await assets.fetch(new Request(new URL(rootAsset.file ?? pathname, request.url), { method: "GET", headers: { accept: "*/*" } }));
      if (!asset.ok) return new Response(null, { status: 404, headers });
      headers.set("content-type", rootAsset.type);
      headers.set("cache-control", rootAsset.cache);
      return new Response(request.method === "HEAD" ? null : asset.body, { status: 200, headers });
    }
    const type = ASSET_TYPES[extensionOf(pathname)];
    if (!pathname.startsWith("/assets/") || !type) {
      // Render the app's branded 404 for page-like URLs while keeping source,
      // secret, and missing-asset requests as empty 404s.
      if (!extensionOf(pathname) && !pathname.startsWith("/assets/")) {
        const html = await indexDocument();
        headers.set("content-type", "text/html; charset=utf-8");
        headers.set("cache-control", "no-store");
        return new Response(request.method === "HEAD" ? null : html, { status: 404, headers });
      }
      return new Response(null, { status: 404, headers });
    }
    const asset = await assets.fetch(new Request(new URL(pathname, request.url), { method: "GET", headers: { accept: "*/*" } }));
    if (!asset.ok) return new Response(null, { status: 404, headers });
    headers.set("content-type", asset.headers.get("content-type") ?? type);
    headers.set("cache-control", "public, max-age=31536000, immutable");
    return new Response(request.method === "HEAD" ? null : asset.body, { status: 200, headers });
  };
}

/**
 * Build the Worker-facing runtime. `env` is the Wrangler environment object, so
 * configuration uses the same variable names as the Node profile.
 */
export function createCloudflareRuntime({ env, assets = env?.ASSETS, log = console.error, upstreamFetch, requestHandler } = {}) {
  if (!env) throw new Error("CLOUDFLARE_ENV_REQUIRED");
  const config = configFromEnv(env);
  // The bridge buffers: `runNodeHandler` materialises the Response only after
  // the handler resolves, so a durable-write failure that happens after the
  // handler ended its response can still replace it with a clean 500.
  const api = requestHandler ?? createBffRequestHandler({ env, config, upstreamFetch, bufferedResponse: true });
  const site = createCloudflareAssetSite({ assets });
  const host = new URL(config.allowedOrigins[0]).host;
  // Optional Vercel front door: null (feature off) unless both the origin host
  // and its secret are configured, in which case behaviour is unchanged.
  const originProxy = originProxyConfigFromEnv(env, host);

  async function handle(incoming, executionContext) {
    // Cloudflare terminates TLS in front of the Worker, so the request URL
    // carries the canonical hostname the client actually asked for.
    let request;
    const requestHost = new URL(incoming.url).host;
    let proxied = false;
    if (requestHost !== host) {
      // The origin host is accepted only from the Vercel middleware. Every
      // other failure is indistinguishable from a foreign host.
      if (!originProxy || requestHost !== originProxy.host
        || !(await secretsMatch(incoming.headers.get(ORIGIN_AUTH_HEADER), originProxy.secret))) {
        return new Response(null, { status: 421 });
      }
      proxied = true;
    }
    try {
      if (proxied) {
        // Static files and entry documents are served by Vercel; this host
        // exposes the BFF only.
        if (!isApplicationRequestPath(new URL(incoming.url).pathname)) {
          return new Response(null, { status: 404, headers: { "cache-control": "no-store", "strict-transport-security": HSTS_MAX_AGE } });
        }
        request = canonicalizeProxiedRequest(incoming, host);
      } else request = withoutProxyHeaders(incoming);
      let response;
      if (isApplicationRequestPath(new URL(request.url).pathname)) {
        const operation = runNodeHandler(api, request, { remoteAddress: clientAddressOf(request), waitUntil: executionContext?.waitUntil?.bind(executionContext) });
        // Hydration and durable flushes are shared by requests in this isolate.
        // A browser abandoning one request must not cancel the I/O another is
        // awaiting. The response still awaits the entire durable boundary; the
        // lifetime hook only keeps it alive on disconnect. Observe failures here
        // too, while the foreground catch retains the opaque error response.
        executionContext?.waitUntil?.(operation.catch(() => {}));
        response = await operation;
      } else response = await site(request);
      const headers = new Headers(response.headers);
      headers.set("strict-transport-security", HSTS_MAX_AGE);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    } catch {
      // Nothing has been streamed to the client yet: the bridge buffers, so a
      // failure after `res.end()` can still be replaced by a clean error body.
      log(JSON.stringify({ event: "request_failed" }));
      return new Response(INTERNAL_ERROR_BODY, {
        status: 500,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
          "strict-transport-security": HSTS_MAX_AGE,
        },
      });
    }
  }

  async function scheduled(controller) {
    if (typeof api.automation?.scheduled !== "function") throw new Error("AUTOMATION_SCHEDULE_HANDLER_UNAVAILABLE");
    return api.automation.scheduled(controller);
  }

  // Vercel adds a pre-dispatch cap, deduplication, and a run deadline; this frozen consumer retains its existing behavior.
  async function queue(batch) {
    if (typeof api.automation?.process !== "function") throw new Error("AUTOMATION_QUEUE_HANDLER_UNAVAILABLE");
    for (const message of batch.messages ?? []) {
      const workId = message.body?.workId;
      if (typeof workId !== "string" || !/^work-[A-Za-z0-9-]{8,96}$/.test(workId)) {
        console.error(JSON.stringify({ event: "automation_queue_message_invalid" }));
        message.ack();
        continue;
      }
      try {
        const result = await api.automation.process(workId);
        if (result.state === "retry") message.retry({ delaySeconds: Math.max(1, Math.min(3600, result.delaySeconds ?? 60)) });
        else if (result.state === "rescheduled") {
          if (typeof env.AUTOMATION_QUEUE?.send !== "function") throw new Error("AUTOMATION_QUEUE_BINDING_REQUIRED");
          const nextId = typeof result.workId === 'string' ? result.workId : workId;
          if (!/^work-[A-Za-z0-9-]{8,96}$/.test(nextId)) throw new Error('AUTOMATION_QUEUE_MESSAGE_INVALID');
          const delay = Number.isSafeInteger(result.delaySeconds) ? Math.max(0, Math.min(3600, result.delaySeconds)) : 0;
          await env.AUTOMATION_QUEUE.send({ workId: nextId }, { delaySeconds: delay });
          message.ack();
        } else if (result.state === "busy") message.retry({ delaySeconds: 30 });
        else if (result.state === "failed") message.retry({ delaySeconds: 3600 });
        else message.ack();
      } catch (error) {
        const code = typeof error?.code === "string" && /^[A-Z0-9_:-]{1,96}$/.test(error.code) ? error.code : "AUTOMATION_QUEUE_PROCESS_FAILED";
        // A hard provider reconnect requirement must not retry-loop the queue.
        // Reward-review already returns { state: "paused" }; this catches any
        // other automation path that still throws the reconnect code.
        if (code === "PROVIDER_SESSION_RECONNECT_REQUIRED") {
          console.error(JSON.stringify({ event: "automation_queue_paused_reconnect", code }));
          message.ack();
          continue;
        }
        console.error(JSON.stringify({ event: "automation_queue_process_failed", code }));
        message.retry({ delaySeconds: 60 });
      }
    }
  }

  return Object.freeze({ config, host, fetch: handle, scheduled, queue });
}
