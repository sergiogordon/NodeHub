/**
 * Verifies that a request came from the production deployment of the agent's
 * own Vercel project. The token is Vercel's OIDC token for that project, so
 * there is no shared secret to store, rotate or leak.
 */
import { ProviderError } from "../provider-http.mjs";

const JWKS_TTL_MS = 10 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 30;
const MAX_TOKEN = 8192;
const unauthorized = () => new ProviderError("AGENT_SERVICE_UNAUTHORIZED", 401);

function decodePart(part) {
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0))));
}
const bytes = part => Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0));

export function createAgentServiceVerifier({ oidc, fetchImpl = fetch, now = () => Date.now() } = {}) {
  let cached = null;
  async function keys(refresh = false) {
    if (!refresh && cached && cached.expires > now()) return cached.keys;
    const response = await fetchImpl(`https://oidc.vercel.com/${oidc.team}/.well-known/jwks`, { redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new ProviderError("AGENT_SERVICE_KEYS_UNAVAILABLE", 503);
    const body = await response.json();
    if (!Array.isArray(body?.keys)) throw new ProviderError("AGENT_SERVICE_KEYS_UNAVAILABLE", 503);
    cached = { keys: body.keys, expires: now() + JWKS_TTL_MS };
    return cached.keys;
  }

  return async function verifyAgentService(authorization) {
    if (!oidc) throw unauthorized();
    const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(authorization ?? "");
    if (!match || match[1].length > MAX_TOKEN) throw unauthorized();
    const [head, body, signature] = match[1].split(".");
    let header, claims;
    try { header = decodePart(head); claims = decodePart(body); } catch { throw unauthorized(); }
    if (header?.alg !== "RS256" || typeof header.kid !== "string") throw unauthorized();
    // Cheap claim checks first, so an unrelated token never triggers a key fetch.
    const seconds = Math.floor(now() / 1000);
    if (claims?.iss !== `https://oidc.vercel.com/${oidc.team}`
      || claims.aud !== `https://vercel.com/${oidc.team}`
      || claims.owner_id !== oidc.teamId
      || claims.project_id !== oidc.projectId
      || claims.environment !== "production"
      || claims.sub !== `owner:${oidc.team}:project:${oidc.project}:environment:production`
      || claims.external_sub !== undefined
      || !Number.isFinite(claims.exp) || claims.exp <= seconds - CLOCK_SKEW_SECONDS
      || Number.isFinite(claims.nbf) && claims.nbf > seconds + CLOCK_SKEW_SECONDS) throw unauthorized();
    let jwk = (await keys()).find(key => key.kid === header.kid);
    if (!jwk) jwk = (await keys(true)).find(key => key.kid === header.kid);
    if (!jwk || jwk.kty !== "RSA") throw unauthorized();
    let valid;
    try {
      const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
      valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, bytes(signature), new TextEncoder().encode(`${head}.${body}`));
    } catch { valid = false; }
    if (!valid) throw unauthorized();
    return Object.freeze({ projectId: claims.project_id });
  };
}
