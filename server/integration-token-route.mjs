import { INTEGRATION_TOKENS_ROUTE, INTEGRATION_TOKENS_REVOKE_ROUTE } from "./early-match-verify.mjs";
import { ProviderError } from "./provider-http.mjs";

export async function handleIntegrationTokens({
  req, res, url, requestId, allowedOrigin, hostOrigin, requestOrigin, fixtureRequest,
  walletSessions, sessionContext, earlyMatch, readJsonBody, json, errorBody,
}) {
  try {
    if (!hostOrigin || (requestOrigin && requestOrigin !== hostOrigin) || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
    if (fixtureRequest) {
      if (url.pathname === INTEGRATION_TOKENS_ROUTE && req.method === "GET") {
        json(res, 200, { version: 1, route: url.pathname, state: "ok", data: { tokens: [] } }, requestId, allowedOrigin);
      } else if (req.method !== "POST") {
        throw new ProviderError("METHOD_NOT_ALLOWED", 405);
      } else {
        throw new ProviderError("LIVE_MODE_REQUIRED", 503);
      }
      return;
    }
    const session = await walletSessions.requireSession(sessionContext);
    if (typeof session?.tenantId !== "string" || !/^acct_[A-Za-z0-9_-]{32,64}$/.test(session.tenantId)) throw new ProviderError("SIGN_IN_REQUIRED", 401);
    if (url.pathname === INTEGRATION_TOKENS_ROUTE && req.method === "GET") {
      json(res, 200, { version: 1, route: url.pathname, state: "ok", data: { tokens: await earlyMatch.list(session.tenantId) } }, requestId, allowedOrigin);
    } else if (req.method !== "POST") {
      throw new ProviderError("METHOD_NOT_ALLOWED", 405);
    } else {
      if (requestOrigin !== hostOrigin) throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
      if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
      const body = await readJsonBody(req, 4096);
      const data = url.pathname === INTEGRATION_TOKENS_REVOKE_ROUTE
        ? await earlyMatch.revoke(session.tenantId, body?.id)
        : await earlyMatch.create(session.tenantId, body?.label);
      json(res, 200, { version: 1, route: url.pathname, state: "ok", data }, requestId, allowedOrigin);
    }
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 502;
    const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "INTEGRATION_TOKEN_REQUEST_FAILED";
    if (status >= 500) console.error(JSON.stringify({ event: "integration_token_request_failed", code, status }));
    json(res, status, errorBody(code), requestId, allowedOrigin);
  }
}
