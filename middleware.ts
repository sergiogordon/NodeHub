// Vercel Routing Middleware (framework-agnostic, Node.js runtime by default).
// Proxies /api/* and /widget.js to the NodeHub Worker origin and stamps the two
// headers the Worker uses to trust the request. See docs/vercel-front-door.md.
import { rewrite } from "@vercel/functions";

export const config = { matcher: ["/api/:path*", "/widget.js"] };

export const ORIGIN_AUTH_HEADER = "x-nodehub-origin-auth";
export const CLIENT_IP_HEADER = "x-nodehub-client-ip";

type Env = Record<string, string | undefined>;
declare const process: { env: Env };

function clientIp(headers: Headers): string | null {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const first = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return first || null;
}

function isProxiedPath(pathname: string): boolean {
  return pathname === "/widget.js" || pathname === "/api" || pathname.startsWith("/api/");
}

function unavailable(): Response {
  return new Response(JSON.stringify({ error: "origin_unavailable" }), {
    status: 503,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/** Pure handler so the header logic is unit-testable without the Vercel runtime. */
export function handle(request: Request, env: Env = process.env): Response | undefined {
  const url = new URL(request.url);
  // The matcher already limits this; re-check so a matcher change cannot widen the proxy.
  if (!isProxiedPath(url.pathname)) return undefined;

  const originUrl = env.NODEHUB_ORIGIN_URL?.trim();
  const secret = env.NODEHUB_ORIGIN_SECRET;
  if (!originUrl || !secret) return unavailable();
  let origin: URL;
  try {
    origin = new URL(originUrl);
  } catch {
    return unavailable();
  }
  if (origin.protocol !== "https:" && origin.protocol !== "http:") return unavailable();

  // `request.headers` replaces the upstream request headers, so start from a copy
  // and always overwrite (never append) both trusted headers.
  const headers = new Headers(request.headers);
  headers.delete(ORIGIN_AUTH_HEADER);
  headers.delete(CLIENT_IP_HEADER);
  headers.set(ORIGIN_AUTH_HEADER, secret);
  const ip = clientIp(request.headers);
  if (ip) headers.set(CLIENT_IP_HEADER, ip);

  // Demo baseline only: the browser marks this site's own requests with this
  // site's origin, but the API's same-origin checks (wallet sign-in) expect its
  // own host. Present those requests with the API origin. A request from any
  // other site keeps its origin and is still refused upstream.
  if (request.headers.get("origin") === url.origin) headers.set("origin", origin.origin);

  const destination = new URL(url.pathname + url.search, origin);
  return rewrite(destination, { request: { headers } });
}

export default function middleware(request: Request): Response | undefined {
  return handle(request);
}
