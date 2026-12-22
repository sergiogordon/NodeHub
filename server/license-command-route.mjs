import { ALIAS_ROUTES } from "./license-alias.mjs";
import { LICENSE_EVALUATE_ROUTE } from "./license-evaluate.mjs";
import { ProviderError } from "./provider-http.mjs";

export async function handleLicenseCommand({
  req, res, url, requestId, allowedOrigin, hostOrigin, requestOrigin, runtimeConfig,
  aliasCommands, sessionContext, licenseEvaluator, licenseGroupCommands, readJsonBody, json, errorBody,
}) {
  const alias = ALIAS_ROUTES.has(url.pathname);
  try {
    if (runtimeConfig.mode !== "live") throw new ProviderError("LIVE_MODE_REQUIRED", 503);
    if (req.method !== "POST") throw new ProviderError("METHOD_NOT_ALLOWED", 405);
    if (!hostOrigin || requestOrigin !== hostOrigin || req.headers["sec-fetch-site"] === "cross-site") throw new ProviderError("AUTH_ORIGIN_REQUIRED", 403);
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) throw new ProviderError("JSON_CONTENT_TYPE_REQUIRED", 415);
    if ([...url.searchParams.keys()].length) throw new ProviderError(alias ? "ALIAS_REQUEST_INVALID" : "LICENSE_ACTION_REQUEST_INVALID", 400);
    const body = await readJsonBody(req, alias ? 2048 : 16384);
    const result = alias
      ? await aliasCommands.run(url.pathname, sessionContext, body)
      : url.pathname === LICENSE_EVALUATE_ROUTE
        ? await licenseEvaluator.run(sessionContext, body)
        : await licenseGroupCommands.run(url.pathname, sessionContext, body);
    json(res, 200, { version: 1, ok: true, ...result }, requestId, allowedOrigin);
  } catch (error) {
    json(res, error.status ?? 502, errorBody(error.code ?? (alias ? "ALIAS_REQUEST_FAILED" : "LICENSE_ACTION_REQUEST_FAILED")), requestId, allowedOrigin);
  }
}
