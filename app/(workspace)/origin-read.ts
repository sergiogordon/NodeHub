import "server-only";
import { cookies, headers } from "next/headers";
import { CLIENT_IP_HEADER, ORIGIN_AUTH_HEADER } from "../../proxy";
import { SERVER_READS } from "../../src/lib/session-read-cache";

const READABLE = new Set<string>(SERVER_READS);
// The browser may be waiting on this read (see session-read-cache.ts), so it gives
// up early and lets the browser read the route itself.
const READ_TIMEOUT_MS = 4_000;

function clientIp(requestHeaders: Headers): string | null {
  const real = requestHeaders.get("x-real-ip")?.trim();
  if (real) return real;
  return requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
}

/**
 * Read one workspace entry route from the NodeHub API on the server, as the
 * visitor, through the same origin contract proxy.ts uses: NODEHUB_ORIGIN_URL,
 * the `x-nodehub-origin-auth` secret, the client IP, and the visitor's own
 * cookie. Server only: the secret never leaves this process, and only the
 * response body (which the browser could read itself) is handed to the client.
 *
 * Resolves to the JSON body of a complete `ok` envelope, or null for anything
 * else (no cookie, signed out, partial, an error, a timeout, no origin
 * configured), in which case the browser reads the route itself.
 */
export async function readOriginEnvelope(path: string): Promise<string | null> {
  if (!READABLE.has(path)) return null;
  const [jar, requestHeaders] = await Promise.all([cookies(), headers()]);
  const cookie = jar.toString();
  const originUrl = process.env.NODEHUB_ORIGIN_URL?.trim();
  const secret = process.env.NODEHUB_ORIGIN_SECRET;
  if (!cookie || !originUrl || !secret) return null;
  let origin: URL;
  try {
    origin = new URL(originUrl);
  } catch {
    return null;
  }
  if (origin.protocol !== "https:" && origin.protocol !== "http:") return null;
  const outbound = new Headers({ accept: "application/json", cookie, [ORIGIN_AUTH_HEADER]: secret });
  const ip = clientIp(requestHeaders);
  if (ip) outbound.set(CLIENT_IP_HEADER, ip);
  try {
    const response = await fetch(new URL(path, origin), { method: "GET", headers: outbound, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
    if (response.status !== 200) return null;
    const body = await response.text();
    const envelope = JSON.parse(body) as { version?: unknown; state?: unknown; route?: unknown; data?: unknown };
    if (envelope.version !== 1 || envelope.state !== "ok" || envelope.route !== path.split("?")[0] || envelope.data == null) return null;
    return body;
  } catch {
    return null;
  }
}
