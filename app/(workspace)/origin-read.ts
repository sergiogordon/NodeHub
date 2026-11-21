import "server-only";
import { cookies, headers } from "next/headers";
import { CLIENT_IP_HEADER, ORIGIN_AUTH_HEADER } from "../../proxy";
import { SERVER_READS } from "../../src/lib/session-read-cache";
import { GET as bffGet } from "../../server/vercel/bff-route.mjs";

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
 * else (no cookie, signed out, partial, an error, a timeout), in which case
 * the browser reads the route itself. With NODEHUB_ORIGIN_URL unset the read
 * goes to the in-process BFF instead of the Worker origin.
 */
export async function readOriginEnvelope(path: string): Promise<string | null> {
  if (!READABLE.has(path)) return null;
  const [jar, requestHeaders] = await Promise.all([cookies(), headers()]);
  const cookie = jar.toString();
  const originUrl = process.env.NODEHUB_ORIGIN_URL?.trim();
  if (!cookie) return null;
  // After the backend cutover there is no origin: the BFF runs in this same
  // Vercel project, so read it in-process through its route handler, as the
  // visitor, on the canonical host (it answers 421 to any other host).
  if (!originUrl) return readInProcess(path, cookie, clientIp(requestHeaders));
  const secret = process.env.NODEHUB_ORIGIN_SECRET;
  if (!secret) return null;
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
    return await okEnvelope(response, path);
  } catch {
    return null;
  }
}

function canonicalOrigin(): string | null {
  const first = process.env.UNETWORK_ALLOWED_ORIGINS?.split(",")[0]?.trim();
  if (!first) return null;
  try {
    const url = new URL(first);
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

async function readInProcess(path: string, cookie: string, ip: string | null): Promise<string | null> {
  const origin = canonicalOrigin();
  if (!origin) return null;
  const outbound = new Headers({ accept: "application/json", cookie });
  if (ip) outbound.set("x-real-ip", ip);
  try {
    const request = new Request(new URL(path, origin), { method: "GET", headers: outbound, signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
    return await okEnvelope(await bffGet(request), path);
  } catch {
    return null;
  }
}

async function okEnvelope(response: Response, path: string): Promise<string | null> {
  if (response.status !== 200) return null;
  const body = await response.text();
  const envelope = JSON.parse(body) as { version?: unknown; state?: unknown; route?: unknown; data?: unknown };
  if (envelope.version !== 1 || envelope.state !== "ok" || envelope.route !== path.split("?")[0] || envelope.data == null) return null;
  return body;
}
