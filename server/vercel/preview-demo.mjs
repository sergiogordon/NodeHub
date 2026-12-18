import { createBffRequestHandler } from "../bff.mjs";
import { runNodeHandler } from "../runtime/http-bridge.mjs";

// Only unprovisioned Vercel previews use the existing HTTPS public demo.
// The deployment hostname is supplied by Vercel, never inferred from a client.
export function createPreviewDemo(env) {
  if (env.VERCEL_ENV !== "preview" || env.NODEHUB_STORAGE_KEY || env.NODEHUB_STORAGE_KEY_NEXT || env.TURSO_DATABASE_URL) return null;
  const hosts = [env.VERCEL_URL, env.VERCEL_BRANCH_URL].filter(host => /^[a-z0-9-]+\.vercel\.app$/.test(host ?? ""));
  const reject = status => new Response(null, { status, headers: { "cache-control": "private, no-store" } });
  const offline = async () => { throw new Error("PREVIEW_PROVIDER_DISABLED"); };
  const handlers = new Map();
  return async request => {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || !hosts.includes(url.host) || (request.headers.has("host") && request.headers.get("host") !== url.host)) return reject(421);
    const { pathname } = url;
    const session = pathname === "/api/demo/session";
    if (request.method !== "GET" && !(session && request.method === "DELETE")) return reject(405);
    const origin = request.headers.get("origin");
    if ((origin && origin !== url.origin) || request.headers.get("sec-fetch-site") === "cross-site") return reject(403);
    const demo = request.headers.get("cookie")?.split(";").some(part => part.trim() === "__Host-nodehub_demo=1");
    if (!session && pathname !== "/api/session" && !demo) return reject(401);
    if (pathname === "/api/agent/status") {
      return Response.json({ ok: true, data: { available: false } }, { headers: { "cache-control": "private, no-store" } });
    }
    if (!pathname.startsWith("/api/") || /^\/api\/(auth|public|agent|vercel)(\/|$)/.test(pathname)) return reject(404);

    // No deployment credentials, provider connections, real wallet cookies or
    // writable store. Reuse the demo index within a warm function instance.
    if (!handlers.has(url.host)) {
      handlers.set(url.host, createBffRequestHandler({
        env: { VERCEL_ENV: env.VERCEL_ENV },
        config: { mode: "fixture", previewDemo: true, allowedOrigins: [url.origin] },
        upstreamFetch: offline, stripeFetch: offline, bufferedResponse: true,
      }));
    }
    const headers = new Headers({ origin: url.origin });
    if (demo) headers.set("cookie", "__Host-nodehub_demo=1");
    const response = await runNodeHandler(handlers.get(url.host), new Request(url, { method: request.method, headers }));
    response.headers.set("cache-control", "private, no-store");
    return response;
  };
}
