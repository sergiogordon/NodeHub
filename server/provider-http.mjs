// Public browser configuration observed in the Unetwork portal entry bundle.
// This is a publishable key, not a service-role key or a user credential.
export const UNETWORK_PUBLISHABLE_KEY = "sb_publishable_yKqi0fu5vV6G4ryUIMJuzw_NCoFEl1c";
export const UNETWORK_API = "https://api.unityedge.io";
export const UNETWORK_BRIDGE = "https://unityedge.io/api/v1";

export class ProviderError extends Error {
  constructor(code, status = 502) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const FORBIDDEN_EXTRA_HEADERS = new Set(["host", "apikey", "authorization", "content-length", "transfer-encoding", "cookie", "connection"]);
const EXTRA_HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function sanitizeExtraHeaders(extraHeaders) {
  const safe = Object.create(null);
  for (const [rawName, value] of Object.entries(extraHeaders ?? {})) {
    if (typeof rawName !== "string") continue;
    const name = rawName.trim().toLowerCase();
    if (!EXTRA_HEADER_NAME.test(name) || FORBIDDEN_EXTRA_HEADERS.has(name)) continue;
    // An omitted header is simply not sent. Every other value must already be
    // a string: the transport coerces arrays/objects with String(), so a
    // non-string value would slip past the CR/LF check below.
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || /[\r\n]/.test(value)) throw new ProviderError("PROVIDER_HEADER_INVALID", 500);
    safe[name] = value;
  }
  return safe;
}

export function assertProviderPath(path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.includes("#") || /[\u0000-\u001F\u007F\s]/.test(path)) {
    throw new ProviderError("PROVIDER_PATH_INVALID", 500);
  }
  const parts = path.split("?");
  if (parts.length > 2) throw new ProviderError("PROVIDER_PATH_INVALID", 500);
  const [pathname, query = ""] = parts;
  if (!pathname || pathname.split("/").some((segment) => segment === "." || segment === ".." || segment.includes("%"))) {
    throw new ProviderError("PROVIDER_PATH_INVALID", 500);
  }
  // Allowlisted routes use plain query tokens (grant_type, limit, owner). Reject
  // percent-encoding and separators that could rewrite the path after the host.
  if (query && /[%\\/#]/.test(query)) throw new ProviderError("PROVIDER_PATH_INVALID", 500);
}

const PROVIDER_USER_AGENT = "NodeHub";

function providerOperation(path) {
  if (typeof path !== "string") return "request";
  return path.split("?")[0].split("/").filter(Boolean).pop() || "request";
}

const PROVIDER_OPAQUE_TOKEN = /\b(?:bearer\s+)?[A-Za-z0-9_~+/=.-]{24,}\b/gi;

/** Drop bearer tokens, lease codes, and other long opaque strings. */
export function redactProviderText(value) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(PROVIDER_OPAQUE_TOKEN, "[redacted]").replace(/\s+/g, " ").trim().slice(0, 160);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Status, a short provider code, a redacted message, and response key names.
 * Values that can carry a lease code or credential are never logged.
 */
export function providerFailureFacts(result, status) {
  const facts = {};
  if (Number.isInteger(status)) facts.status = status;
  const rawCode = result && typeof result === "object" ? result.code ?? result.error_code ?? null : null;
  if (typeof rawCode === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(rawCode)) facts.providerCode = rawCode;
  const messageSource = result && typeof result === "object"
    ? [result.message, result.msg, result.error_description, result.hint].find(value => typeof value === "string")
    : null;
  const providerMessage = redactProviderText(messageSource ?? null);
  if (providerMessage) facts.providerMessage = providerMessage;
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const responseKeys = Object.keys(result).filter(key => /^[A-Za-z0-9_]{1,40}$/.test(key)).slice(0, 12);
    if (responseKeys.length > 0) facts.responseKeys = responseKeys;
  }
  return facts;
}

/** Operation, status, and a redacted provider message. Never the body, token, or lease code. */
function logProviderFailure(path, code, facts = {}) {
  console.error(JSON.stringify({ event: "provider_request_failed", operation: providerOperation(path), code, ...facts }));
}

function failProvider(path, code, status, facts) {
  logProviderFailure(path, code, facts);
  throw new ProviderError(code, status);
}

export function createProviderHttp({ fetchImpl = fetch, timeoutMs = 10000, maxBytes = 4 * 1024 * 1024 } = {}) {
  return async function request(path, { method = "GET", body, accessToken, bridge = false, headers: extraHeaders = {}, timeoutMs: callTimeoutMs } = {}) {
    assertProviderPath(path);
    // Never forward an auth bearer to the distinct bridge service.
    if (bridge && accessToken) throw new ProviderError("BRIDGE_CREDENTIAL_FORWARDING_FORBIDDEN", 500);
    const safeExtra = sanitizeExtraHeaders(extraHeaders);
    const headers = { accept: "application/json", ...safeExtra };
    // Cloudflare error 1010 rejects an empty Worker user-agent. Identify the
    // product honestly; never copy a browser signature, and never let a caller
    // replace this header.
    headers["user-agent"] = PROVIDER_USER_AGENT;
    if (!bridge) headers.apikey = UNETWORK_PUBLISHABLE_KEY;
    if (accessToken) headers.authorization = `Bearer ${accessToken}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    try {
      const response = await fetchImpl(`${bridge ? UNETWORK_BRIDGE : UNETWORK_API}${path}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        // `redirect: "error"` is the direct way to say "a provider redirect is
        // an integrity failure, never a license to follow it to another host
        // with the publishable key attached". workerd refuses that value
        // outright, so the same rule is enforced explicitly below, matching
        // `server/bundle-audit.mjs`.
        redirect: "manual", signal: AbortSignal.timeout(callTimeoutMs ?? timeoutMs),
      });
      if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) failProvider(path, "PROVIDER_REDIRECT_BLOCKED", 502);
      if (Number(response.headers.get("content-length") ?? 0) > maxBytes) failProvider(path, "PROVIDER_RESPONSE_TOO_LARGE", 502);
      const chunks = [];
      let bytes = 0;
      if (response.body) for await (const chunk of response.body) {
        bytes += chunk.byteLength;
        if (bytes > maxBytes) failProvider(path, "PROVIDER_RESPONSE_TOO_LARGE", 502);
        chunks.push(Buffer.from(chunk));
      }
      const text = Buffer.concat(chunks).toString("utf8");
      let result;
      try { result = text ? JSON.parse(text) : null; } catch { failProvider(path, "PROVIDER_INVALID_JSON", 502, { status: response.status }); }
      if (!response.ok) {
        const facts = providerFailureFacts(result, response.status);
        const detail = `${result?.error_description ?? ""} ${result?.msg ?? ""} ${result?.message ?? ""}`;
        if (/URI.*not allowed|domain.*not allowed/i.test(detail)) failProvider(path, "UNETWORK_ORIGIN_NOT_ALLOWED", 403, facts);
        if (/captcha/i.test(detail)) failProvider(path, "UNETWORK_CAPTCHA_REQUIRED", 403, facts);
        failProvider(path, `PROVIDER_HTTP_${response.status}`, response.status === 401 ? 401 : response.status === 429 ? 429 : 502, facts);
      }
      return result;
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (["TimeoutError", "AbortError"].includes(error?.name)) failProvider(path, "PROVIDER_TIMEOUT", 504);
      logProviderFailure(path, "PROVIDER_NETWORK_ERROR");
      throw new ProviderError("PROVIDER_NETWORK_ERROR");
    }
  };
}
