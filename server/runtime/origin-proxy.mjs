/**
 * Trust contract for the Vercel front door.
 *
 * The public site is served by Vercel, whose Routing Middleware proxies
 * `/api/*` and `/widget.js` to this Worker on a separate origin hostname. The
 * Worker accepts that hostname only from a caller that proves it is the
 * middleware:
 *
 *   NODEHUB_ORIGIN_HOST     plain var, the origin hostname (e.g. origin.manage.example)
 *   NODEHUB_ORIGIN_SECRET   Worker secret, never in the repository
 *   x-nodehub-origin-auth   request header carrying that secret
 *   x-nodehub-client-ip     request header carrying one client IP
 *
 * With either variable unset the whole feature is off and the Worker behaves
 * exactly as it did before. The headers have no meaning on any other host.
 */

export const ORIGIN_AUTH_HEADER = "x-nodehub-origin-auth";
export const CLIENT_IP_HEADER = "x-nodehub-client-ip";

const encoder = new TextEncoder();
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:\d{1,5})?$/;

/** Parse the origin-proxy configuration. Returns null when the feature is off or invalid (fail closed). */
export function originProxyConfigFromEnv(env, canonicalHost) {
  const rawHost = typeof env?.NODEHUB_ORIGIN_HOST === "string" ? env.NODEHUB_ORIGIN_HOST.trim().toLowerCase() : "";
  const secret = typeof env?.NODEHUB_ORIGIN_SECRET === "string" ? env.NODEHUB_ORIGIN_SECRET : "";
  if (!rawHost || !secret) return null;
  if (!HOSTNAME.test(rawHost) || rawHost === canonicalHost) return null;
  return Object.freeze({ host: rawHost, secret });
}

async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

/**
 * Constant-time secret comparison without `node:crypto`. Both sides are hashed
 * to a fixed length first, so neither length nor content decides how long the
 * comparison takes.
 */
export async function secretsMatch(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string" || !expected) return false;
  const [a, b] = await Promise.all([digest(provided), digest(expected)]);
  let diff = a.length ^ b.length;
  for (let index = 0; index < a.length; index += 1) diff |= a[index] ^ (b[index] ?? 0);
  return diff === 0;
}

function isIPv4(value) {
  const parts = value.split(".");
  return parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}

function isIPv6(value) {
  if (!/^[0-9a-fA-F:.]+$/.test(value) || !value.includes(":")) return false;
  try {
    return new URL(`http://[${value}]/`).hostname.length > 0;
  } catch {
    return false;
  }
}

/** A single IPv4 or IPv6 address, or null. Lists, ports, brackets and zones are rejected. */
export function parseSingleIp(value) {
  if (typeof value !== "string") return null;
  const candidate = value.trim();
  if (!candidate || candidate.length > 45) return null;
  return isIPv4(candidate) || isIPv6(candidate) ? candidate : null;
}

/**
 * Turn an authenticated proxy request into the request the BFF would have seen
 * on the canonical public origin: canonical host in the URL and `Host` header
 * (the BFF authorizes on both), the proxy headers removed so they cannot be
 * logged or echoed, and `cf-connecting-ip` set to the validated client IP.
 * This is the only place `x-nodehub-client-ip` is ever read; a missing or
 * invalid value leaves the existing `cf-connecting-ip` untouched.
 */
export function canonicalizeProxiedRequest(request, canonicalHost) {
  const url = new URL(request.url);
  url.host = canonicalHost;
  const headers = new Headers(request.headers);
  const clientIp = parseSingleIp(headers.get(CLIENT_IP_HEADER));
  headers.delete(ORIGIN_AUTH_HEADER);
  headers.delete(CLIENT_IP_HEADER);
  headers.set("host", canonicalHost);
  if (clientIp) headers.set("cf-connecting-ip", clientIp);
  const hasBody = request.method !== "GET" && request.method !== "HEAD" && request.body;
  return new Request(url, {
    method: request.method,
    headers,
    redirect: "manual",
    ...(hasBody ? { body: request.body, duplex: "half" } : {}),
  });
}

/** A canonical-host request never carries trusted proxy headers: drop them before the BFF sees them. */
export function withoutProxyHeaders(request) {
  if (!request.headers.has(ORIGIN_AUTH_HEADER) && !request.headers.has(CLIENT_IP_HEADER)) return request;
  const headers = new Headers(request.headers);
  headers.delete(ORIGIN_AUTH_HEADER);
  headers.delete(CLIENT_IP_HEADER);
  const hasBody = request.method !== "GET" && request.method !== "HEAD" && request.body;
  return new Request(request.url, { method: request.method, headers, redirect: "manual", ...(hasBody ? { body: request.body, duplex: "half" } : {}) });
}
