import { AUTHENTICATED_READ_CONTRACTS } from "./read-contracts.mjs";
import { OBSERVED_UPSTREAM_ROUTES, UPSTREAM_ORIGINS, VERIFIED_PUBLIC_ROUTE_CONTRACTS } from "./route-registry.mjs";
import { ProviderError } from "./provider-http.mjs";

export const BETA_ORIGIN = "https://beta.unetworknodes.io";

// Host detection also protects a misconfigured legacy staging deployment.
export function isRestrictedRelease(env) {
  return ["beta", "retired-staging"].includes(env.NODEHUB_RELEASE_CHANNEL)
    || String(env.UNETWORK_ALLOWED_ORIGINS ?? "").split(",").some(origin => {
      try { return ["beta.unetworknodes.io", "staging.unetworknodes.io"].includes(new URL(origin.trim()).hostname); } catch { return false; }
    });
}

export function normalizeExactIp(value) {
  if (typeof value !== "string" || value !== value.trim() || /[%/\s]/.test(value)) return null;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)) {
    const parts = value.split(".");
    return parts.every(p => String(Number(p)) === p && Number(p) <= 255) ? value : null;
  }
  if (!/^[\da-f:]+$/i.test(value) || !value.includes(":")) return null;
  try { return new URL(`http://[${value}]/`).hostname.slice(1, -1); } catch { return null; }
}

function denied(status) {
  return new Response(null, { status, headers: { "cache-control": "no-store", "strict-transport-security": "max-age=31536000" } });
}

export function betaRequestGate(request, env) {
  if (!isRestrictedRelease(env)) return null;
  if (env.NODEHUB_RELEASE_CHANNEL !== "beta" || new URL(request.url).origin !== BETA_ORIGIN) return denied(403);
  if (request.headers.has("cf-worker")) return denied(403);
  // Explicit deployment policy only: public network access still enters the
  // same authenticated BFF and preserves all beta safety/provider restrictions.
  if (env.NODEHUB_BETA_NETWORK_ACCESS === "public") return null;
  if (env.NODEHUB_BETA_NETWORK_ACCESS !== undefined && env.NODEHUB_BETA_NETWORK_ACCESS !== "exact-ip") return denied(503);
  // Never trust X-Forwarded-For, X-Real-IP or a cookie as access authority.
  // CF-Connecting-IP is authoritative only at the Cloudflare ingress; same-zone
  // Worker subrequests must be separately denied by the zone rule/runbook.
  let allowed;
  try { allowed = JSON.parse(env.NODEHUB_BETA_ALLOWED_IPS ?? ""); } catch { return denied(503); }
  if (!Array.isArray(allowed) || !allowed.length || allowed.length > 4 || allowed.some(ip => !normalizeExactIp(ip))) return denied(503);
  const client = normalizeExactIp(request.headers.get("cf-connecting-ip"));
  if (!client || !allowed.map(normalizeExactIp).includes(client)) return denied(403);
  return null;
}

export function assertBetaSafety(env) {
  if (!isRestrictedRelease(env)) return;
  const safe = {
    NODEHUB_RELEASE_CHANNEL: "beta", NODE_ENV: "production", BFF_MODE: "live",
    NODEHUB_DEPLOYMENT: "cloudflare-workers", UNETWORK_ALLOWED_ORIGINS: BETA_ORIGIN,
    UNETWORK_LIVE_MUTATIONS: "0", UNETWORK_LIVE_MESSAGING: "0",
    NODEHUB_REVIEWED_MESSAGING: "0", NODEHUB_ACCOUNT_SETTINGS_ENABLED: "0",
    NODEHUB_PUBLIC_DEMO: "0", SUPPORT_ASSIST_SELF_SERVICE: "0",
    SUPPORT_KNOWLEDGE_TEXT_ONLY: env.OWNER_BETA_OCR_ENABLED === "1" ? "0" : "1", NODEHUB_COMMUNITY_BACKGROUND: "0",
    NODEHUB_LICENSE_PASS_ISSUING: "0",
  };
  if (env.OWNER_BETA_OCR_ENABLED === "1" && (typeof env.OWNER_BETA_OCR?.extract !== "function" || env.GOOGLE_VISION_SERVICE_ACCOUNT_JSON)) throw new Error("BETA_UNSAFE_CONFIGURATION");
  if (Object.entries(safe).some(([key, value]) => env[key] !== value)
    || env.NODEHUB_COMMUNITY_EXECUTOR_APPROVED === "1" || env.NODEHUB_COMMUNITY_DELIVERY === "1"
    || env.BFF_LOCAL_AUTH === "1" || env.BFF_DEMO_SESSION === "1") throw new Error("BETA_UNSAFE_CONFIGURATION");
}

const readRoutes = Object.entries({ ...AUTHENTICATED_READ_CONTRACTS, ...VERIFIED_PUBLIC_ROUTE_CONTRACTS })
  .filter(([, contract]) => contract.readOnly)
  .map(([id, contract]) => {
    const route = OBSERVED_UPSTREAM_ROUTES[id];
    const url = new URL(route.path.split("?")[0].replace(/^\//, ""), `${UPSTREAM_ORIGINS[route.origin]}/`);
    return { origin: url.origin, pathname: url.pathname, method: contract.method };
  });
const sessionPaths = new Set([
  "/auth/v1/token?grant_type=web3", "/auth/v1/token?grant_type=refresh_token", "/auth/v1/logout?scope=local",
]);

// RPC reads often use POST: permit only the reviewed read contracts, never an
// entire host or /rpc prefix. Wallet-session operations retain the app's auth.
export function betaReadOnlyFetch(fetchImpl = globalThis.fetch) {
  return async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const allowed = !url.username && !url.password && !url.hash && (readRoutes.some(route => route.origin === url.origin && route.pathname === url.pathname && route.method === method)
      || url.origin === UPSTREAM_ORIGINS.api && (method === "GET" && url.pathname === "/auth/v1/user" && !url.search
        || method === "POST" && sessionPaths.has(url.pathname + url.search)));
    if (!allowed) throw new ProviderError("BETA_UPSTREAM_WRITE_FORBIDDEN", 403);
    // Redirects cannot turn a reviewed read into arbitrary egress.
    const response = await fetchImpl(input, { ...init, redirect: "manual" });
    if (response.status >= 300 && response.status < 400 || response.type === "opaqueredirect") throw new ProviderError("PROVIDER_REDIRECT_BLOCKED", 502);
    return response;
  };
}
