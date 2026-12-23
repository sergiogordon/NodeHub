import { configFromEnv } from "../bff.mjs";
import { ProviderError } from "../provider-http.mjs";
import { HSTS_MAX_AGE } from "../runtime/node-runtime.mjs";
import { storageKeyFromEnv } from "../storage/cloudflare-crypto.mjs";
import { createD1WalletSessionStore } from "../storage/d1-session-store.mjs";
import { createD1TenantDirectory } from "../storage/d1-tenant-store.mjs";
import { createD1GrokHmacReplayStore } from "../storage/grok-hmac-replay-store.mjs";
import { openLibsqlD1 } from "../storage/libsql-d1.mjs";
import {
  GROK_SIGNATURE_HEADER,
  GROK_TIMESTAMP_HEADER,
  assertGrokTenantId,
  parseGrokBotSecret,
  verifyGrokBotRequest,
} from "../ulo-reply-hmac.mjs";

const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MUTATING_METHODS = new Set(["POST", "PUT", "DELETE", "PATCH"]);

function securityHeaders(extra = {}) {
  return {
    "content-type": "application/json",
    "cache-control": "no-store",
    "strict-transport-security": HSTS_MAX_AGE,
    ...extra,
  };
}

export function communityJson(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: securityHeaders(extraHeaders),
  });
}

export function communityErrorResponse(error) {
  if (error instanceof ProviderError) {
    return communityJson({ error: { code: error.code, message: error.message } }, error.status || 400);
  }
  const status = typeof error?.status === "number" && error.status >= 400 ? error.status : 500;
  const code = typeof error?.code === "string" && error.code ? error.code : "INTERNAL_ERROR";
  return communityJson({ error: { code } }, status);
}

function assertCanonicalHost(request, allowedOrigins) {
  let url;
  try {
    url = new URL(request.url);
  } catch {
    throw new ProviderError("BAD_REQUEST", 400);
  }
  const canonicalHost = new URL(allowedOrigins[0]).host;
  if (url.host !== canonicalHost) {
    return { url, hostOk: false };
  }
  return { url, hostOk: true };
}

function readSessionCookie(cookieHeader, origin) {
  if (typeof cookieHeader !== "string" || !cookieHeader) return null;
  const cookieName = `${origin.startsWith("https:") ? "__Host-" : ""}nodehub_session`;
  const matches = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${cookieName}=`));
  if (matches.length > 1) throw new ProviderError("SESSION_COOKIE_AMBIGUOUS", 401);
  if (matches.length === 0) return null;
  const value = matches[0].slice(cookieName.length + 1);
  if (!value || !SESSION_TOKEN_PATTERN.test(value)) {
    throw new ProviderError("SESSION_COOKIE_INVALID", 401);
  }
  return value;
}

async function openCommunityDb(processEnv) {
  if (typeof processEnv?.TURSO_DATABASE_URL !== "string" || !processEnv.TURSO_DATABASE_URL.trim()) {
    throw new ProviderError("COMMUNITY_DB_UNAVAILABLE", 503);
  }
  try {
    return await openLibsqlD1({
      url: processEnv.TURSO_DATABASE_URL,
      authToken: processEnv.TURSO_AUTH_TOKEN,
    });
  } catch {
    throw new ProviderError("COMMUNITY_DB_UNAVAILABLE", 503);
  }
}

/**
 * Shared authentication and host/origin guard for `/api/community/**` routes.
 * Enforces canonical host (421), exact-Origin on mutating requests, Turso DB
 * availability, and an authenticated NodeHub owner session.
 */
export async function requireCommunityOperator(request, { processEnv = process.env, now = Date.now } = {}) {
  const config = configFromEnv(processEnv);
  const { url, hostOk } = assertCanonicalHost(request, config.allowedOrigins);
  if (!hostOk) {
    return { response: new Response(null, { status: 421 }) };
  }

  const requestOrigin = request.headers.get("origin");
  if (MUTATING_METHODS.has(request.method.toUpperCase())) {
    if (!requestOrigin || !config.allowedOrigins.includes(requestOrigin)) {
      return { response: communityJson({ error: { code: "CORS_ORIGIN_NOT_ALLOWED" } }, 403) };
    }
  } else if (requestOrigin && !config.allowedOrigins.includes(requestOrigin)) {
    return { response: communityJson({ error: { code: "CORS_ORIGIN_NOT_ALLOWED" } }, 403) };
  }

  const handle = readSessionCookie(request.headers.get("cookie") ?? "", url.origin);
  if (!handle) {
    return { response: communityJson({ error: { code: "UNAUTHORIZED" } }, 401) };
  }

  const db = await openCommunityDb(processEnv);
  const storageKey = storageKeyFromEnv(processEnv);
  const sessionStore = createD1WalletSessionStore({ db, storageKey, now });
  const session = await sessionStore.loadSession(handle);
  if (!session || session.expires <= now()) {
    return { response: communityJson({ error: { code: "UNAUTHORIZED" } }, 401) };
  }

  if (!session.tenantId || typeof session.tenantId !== "string") {
    return { response: communityJson({ error: { code: "COMMUNITY_OWNER_REQUIRED" } }, 403) };
  }

  const tenantDirectory = createD1TenantDirectory({ db, storageKey, now });
  const tenant = await tenantDirectory.loadTenant(session.tenantId);
  if (
    !tenant ||
    tenant.owner.subjectId !== session.subjectId ||
    tenant.owner.walletAddress !== String(session.walletAddress ?? "").toLowerCase()
  ) {
    return { response: communityJson({ error: { code: "COMMUNITY_OWNER_REQUIRED" } }, 403) };
  }

  return {
    tenantId: session.tenantId,
    db,
    session,
  };
}

/**
 * Shared authentication and HMAC-SHA256 replay guard for `/api/automation/community/**`.
 * Verifies `{ts}.{METHOD}.{path}.{body}` with `NODEHUB_GROK_BOT_HMAC_SECRET`
 * (and optional `_NEXT` rotation secret), enforces a 5-minute replay window
 * backed by `automation_hmac_replays`, and validates the target `tenantId`.
 */
export async function requireGrokBotAutomation(request, { processEnv = process.env, now = Date.now } = {}) {
  const config = configFromEnv(processEnv);
  const { url, hostOk } = assertCanonicalHost(request, config.allowedOrigins);
  if (!hostOk) {
    return { response: new Response(null, { status: 421 }) };
  }

  const method = request.method.toUpperCase();
  const rawBody = method === "GET" || method === "HEAD" ? "" : await request.text();
  const path = `${url.pathname}${url.search}`;
  const secret = parseGrokBotSecret(processEnv.NODEHUB_GROK_BOT_HMAC_SECRET);
  const nextSecret = parseGrokBotSecret(processEnv.NODEHUB_GROK_BOT_HMAC_SECRET_NEXT);
  const currentTime = now();

  const proof = verifyGrokBotRequest({
    secret,
    nextSecret,
    timestampHeader: request.headers.get(GROK_TIMESTAMP_HEADER),
    signatureHeader: request.headers.get(GROK_SIGNATURE_HEADER),
    method,
    path,
    rawBody,
    now: () => currentTime,
  });

  const hasConfiguredTenant = Boolean(
    (typeof processEnv.NODEHUB_GROK_BROADCAST_TENANT_ID === "string" && processEnv.NODEHUB_GROK_BROADCAST_TENANT_ID.trim()) ||
      (typeof processEnv.NODEHUB_COMMUNITY_DEFAULT_TENANT_ID === "string" && processEnv.NODEHUB_COMMUNITY_DEFAULT_TENANT_ID.trim()),
  );
  if (!hasConfiguredTenant) {
    // Do not burn a replay nonce or touch the DB for a request we must refuse.
    throw new ProviderError("GROK_COMMUNITY_TENANT_NOT_CONFIGURED", 503);
  }

  const db = await openCommunityDb(processEnv);
  const replayStore = createD1GrokHmacReplayStore({ db });
  let claimed;
  try {
    claimed = await replayStore.claim({ ...proof, now: currentTime });
  } catch {
    throw new ProviderError("ULO_REPLY_GROK_REPLAY_UNAVAILABLE", 503);
  }
  if (!claimed) {
    throw new ProviderError("ULO_REPLY_GROK_REPLAY", 409);
  }

  let body = null;
  if (rawBody) {
    try {
      body = JSON.parse(rawBody);
    } catch {
      throw new ProviderError("INVALID_JSON_BODY", 400);
    }
  }

  const configuredTenant =
    (typeof processEnv.NODEHUB_GROK_BROADCAST_TENANT_ID === "string" && processEnv.NODEHUB_GROK_BROADCAST_TENANT_ID.trim()) ||
    (typeof processEnv.NODEHUB_COMMUNITY_DEFAULT_TENANT_ID === "string" && processEnv.NODEHUB_COMMUNITY_DEFAULT_TENANT_ID.trim()) ||
    null;

  // Fail closed: GrokBot automation is bound to exactly one configured tenant.
  // With no configured tenant, any caller-supplied tenantId would be trusted.
  if (!configuredTenant) {
    throw new ProviderError("GROK_COMMUNITY_TENANT_NOT_CONFIGURED", 503);
  }
  const requestedTenant =
    (body && typeof body.tenantId === "string" ? body.tenantId.trim() : null) ||
    url.searchParams.get("tenantId")?.trim() ||
    configuredTenant;

  const tenantId = assertGrokTenantId(requestedTenant);
  if (tenantId !== configuredTenant) {
    throw new ProviderError("GROK_BROADCAST_TENANT_FORBIDDEN", 403);
  }

  return {
    tenantId,
    db,
    rawBody,
    body,
    proof,
  };
}
