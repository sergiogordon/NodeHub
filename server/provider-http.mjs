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
// The Worker default stays at 1MB. A named read may ask for more, up to this
// ceiling. A broadcast audience of a few thousand conversations exceeds 1MB
// and must not be able to lift the ceiling by asking.
export const PROVIDER_RESPONSE_BYTE_CEILING = 8 * 1024 * 1024;

function responseByteLimit(defaultMaxBytes, requested) {
  if (!Number.isInteger(requested) || requested < 1) return defaultMaxBytes;
  return Math.min(requested, PROVIDER_RESPONSE_BYTE_CEILING);
}

function providerOperation(path) {
  if (typeof path !== "string") return "request";
  return path.split("?")[0].split("/").filter(Boolean).pop() || "request";
}

// Provider bodies, including error codes and key names, may echo credentials of
// any length. Log only our operation/error classification and numeric status.
function logProviderFailure(path, code, status) {
  const facts = Number.isInteger(status) ? { status } : {};
  console.error(JSON.stringify({ event: "provider_request_failed", operation: providerOperation(path), code, ...facts }));
}

function failProvider(path, code, status, upstreamStatus) {
  logProviderFailure(path, code, upstreamStatus);
  throw new ProviderError(code, status);
}

export function createProviderHttp({ fetchImpl = fetch, timeoutMs = 10000, maxBytes = 4 * 1024 * 1024 } = {}) {
  return async function request(path, { method = "GET", body, accessToken, bridge = false, headers: extraHeaders = {}, timeoutMs: callTimeoutMs, maxBytes: callMaxBytes, requireJsonBody = false, requireStatus200 = false, captureRetryAfter = false, classifyClientError = false } = {}) {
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
      if (captureRetryAfter && response.status === 429) {
        const value = response.headers.get("retry-after");
        const seconds = value && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
        const date = value ? Date.parse(value) : NaN;
        const retryAfterMs = seconds >= 0 ? Math.min(seconds * 1000, 253402300799000 - Date.now()) : Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
        logProviderFailure(path, "PROVIDER_HTTP_429", 429);
        const error = new ProviderError("PROVIDER_HTTP_429", 429);
        error.retryAfterMs = Math.min(Number.isFinite(retryAfterMs) ? retryAfterMs : 0, 253402300799000 - Date.now());
        throw error;
      }
      // Some provider refusals are not JSON. The alias adapter needs the
      // bounded HTTP classification without parsing or exposing the body.
      if (classifyClientError && response.status >= 400 && response.status < 500) {
        if (response.status === 429) {
          const raw = response.headers.get("retry-after");
          const seconds = raw && /^\d+$/.test(raw) ? Number(raw) : null;
          const date = raw && seconds === null ? Date.parse(raw) : NaN;
          const delay = seconds !== null ? seconds * 1000 : Number.isFinite(date) ? date - Date.now() : 0;
          const failure = new ProviderError("PROVIDER_HTTP_429", 429);
          failure.retryAfterMs = Math.max(0, Math.min(86400000, Number.isFinite(delay) ? delay : 0));
          throw failure;
        }
        failProvider(path, `PROVIDER_HTTP_${response.status}`, response.status === 401 ? 401 : 502, response.status);
      }
      if (requireStatus200 && response.status !== 200) failProvider(path, "PROVIDER_UNEXPECTED_STATUS", 502, response.status);
      const responseLimit = responseByteLimit(maxBytes, callMaxBytes);
      if (Number(response.headers.get("content-length") ?? 0) > responseLimit) failProvider(path, "PROVIDER_RESPONSE_TOO_LARGE", 502);
      const chunks = [];
      let bytes = 0;
      if (response.body) for await (const chunk of response.body) {
        bytes += chunk.byteLength;
        if (bytes > responseLimit) failProvider(path, "PROVIDER_RESPONSE_TOO_LARGE", 502);
        chunks.push(Buffer.from(chunk));
      }
      const text = Buffer.concat(chunks).toString("utf8");
      if (requireJsonBody && response.ok && !text.trim()) failProvider(path, "PROVIDER_INVALID_JSON", 502, response.status);
      let result;
      try { result = text ? JSON.parse(text) : null; } catch { failProvider(path, "PROVIDER_INVALID_JSON", 502, response.status); }
      if (!response.ok) {
        const detail = `${result?.error_description ?? ""} ${result?.msg ?? ""} ${result?.message ?? ""}`;
        if (/URI.*not allowed|domain.*not allowed/i.test(detail)) failProvider(path, "UNETWORK_ORIGIN_NOT_ALLOWED", 403, response.status);
        if (/captcha/i.test(detail)) failProvider(path, "UNETWORK_CAPTCHA_REQUIRED", 403, response.status);
        failProvider(path, `PROVIDER_HTTP_${response.status}`, response.status === 401 ? 401 : response.status === 429 ? 429 : 502, response.status);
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
