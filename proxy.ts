// Next.js proxy (the Next.js 16 name for middleware; Node.js runtime).
//
// Two jobs, decided by path:
//   1. /api/* and /widget.js: while NODEHUB_ORIGIN_URL is set they are forwarded
//      to the NodeHub Worker origin with the two headers the Worker uses to
//      trust the request (docs/architecture/vercel-front-door.md). Once it is unset (the
//      backend cutover), they pass through to the Next.js route handlers that
//      run the same BFF on Vercel Functions (docs/architecture/vercel-runtime.md).
//   2. Every document gets a fresh CSP nonce. Next.js reads it from the request's
//      Content-Security-Policy header and stamps it on its inline bootstrap
//      scripts. `x-nonce` is also passed on (overwriting any client value)
//      for a Server Component that needs it.
//
// Partial Prerendering: a page's static shell is built once, so it cannot carry
// a nonce. Its only inline scripts are the constants below, allowed by hash;
// everything Next.js emits at request time carries the nonce.
// scripts/next-static-shell.test.mjs checks every prerendered shell against
// this list after each build.
import { createHash } from "node:crypto";
import { NextResponse } from "next/server.js";
import { contentSecurityPolicyWithNonce } from "./server/front-door-csp.mjs";
import { HEAD_SCRIPT } from "./app/head-script.ts";

/**
 * React's reveal-timing script, which React DOM writes into a prerendered shell
 * that contains a Suspense boundary. It is a fixed string in react-dom; if a
 * React upgrade changes it, the static-shell test fails and names it.
 */
export const REACT_SHELL_SCRIPT = "requestAnimationFrame(function(){$RT=performance.now()});";

const sha256 = (source: string) => `'sha256-${createHash("sha256").update(source, "utf8").digest("base64")}'`;

/** CSP hash sources for the constant inline scripts of a static shell. */
export const STATIC_SHELL_SCRIPT_HASHES: readonly string[] = Object.freeze([HEAD_SCRIPT, REACT_SHELL_SCRIPT].map(sha256));

export const config = {
  matcher: [
    "/api/:path*",
    "/widget.js",
    // Documents only: never Next.js build output, public files, workflow callbacks, or the proxied paths.
    "/((?!_next/|api/|eve/v1/|\\.well-known/workflow/|assets/|docs/|widget\\.js|icon\\.svg|robots\\.txt|sitemap\\.xml|llms\\.txt|favicon\\.ico).*)",
  ],
};

export const ORIGIN_AUTH_HEADER = "x-nodehub-origin-auth";
export const CLIENT_IP_HEADER = "x-nodehub-client-ip";
export const NONCE_HEADER = "x-nonce";

type Env = Record<string, string | undefined>;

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

/** Pure API-forwarding handler, unit-testable without the Next.js runtime. */
export function handle(request: Request, env: Env = process.env): Response | undefined {
  const url = new URL(request.url);
  // The matcher also sends documents here; only the proxied paths are forwarded.
  if (!isProxiedPath(url.pathname)) return undefined;

  const originUrl = env.NODEHUB_ORIGIN_URL?.trim();
  // No origin configured: the API runs here (app/api/[...path], Vercel
  // Functions). Pass the request through untouched to the route handler.
  if (!originUrl) return NextResponse.next();
  const secret = env.NODEHUB_ORIGIN_SECRET;
  if (!secret) return unavailable();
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

  const destination = new URL(url.pathname + url.search, origin);
  return NextResponse.rewrite(destination, { request: { headers } });
}

function freshNonce(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/** Pass a document request through with a per-request nonce and matching CSP. */
export function documentResponse(request: Request, env: Env = process.env, nonce: string = freshNonce()): Response {
  const policy = contentSecurityPolicyWithNonce(nonce, { development: env.NODE_ENV === "development", scriptHashes: STATIC_SHELL_SCRIPT_HASHES });
  const headers = new Headers(request.headers);
  // A client-sent x-nonce must never reach the layout.
  headers.set(NONCE_HEADER, nonce);
  headers.set("content-security-policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", policy);
  return response;
}

export function proxy(request: Request): Response {
  return handle(request) ?? documentResponse(request);
}

export default proxy;
