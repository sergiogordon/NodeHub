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

export function createProviderHttp({ fetchImpl = fetch, timeoutMs = 10000, maxBytes = 4 * 1024 * 1024 } = {}) {
  return async function request(path, { method = "GET", body, accessToken, bridge = false, headers: extraHeaders = {} } = {}) {
    if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\")) throw new ProviderError("PROVIDER_PATH_INVALID", 500);
    // Never forward an auth bearer to the distinct bridge service.
    if (bridge && accessToken) throw new ProviderError("BRIDGE_CREDENTIAL_FORWARDING_FORBIDDEN", 500);
    const headers = { accept: "application/json", ...extraHeaders };
    if (!bridge) headers.apikey = UNETWORK_PUBLISHABLE_KEY;
    if (accessToken) headers.authorization = `Bearer ${accessToken}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    try {
      const response = await fetchImpl(`${bridge ? UNETWORK_BRIDGE : UNETWORK_API}${path}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      });
      if (Number(response.headers.get("content-length") ?? 0) > maxBytes) throw new ProviderError("PROVIDER_RESPONSE_TOO_LARGE");
      const chunks = [];
      let bytes = 0;
      if (response.body) for await (const chunk of response.body) {
        bytes += chunk.byteLength;
        if (bytes > maxBytes) { throw new ProviderError("PROVIDER_RESPONSE_TOO_LARGE"); }
        chunks.push(Buffer.from(chunk));
      }
      const text = Buffer.concat(chunks).toString("utf8");
      let result;
      try { result = text ? JSON.parse(text) : null; } catch { throw new ProviderError("PROVIDER_INVALID_JSON"); }
      if (!response.ok) {
        const detail = `${result?.error_description ?? ""} ${result?.msg ?? ""} ${result?.message ?? ""}`;
        if (/URI.*not allowed|domain.*not allowed/i.test(detail)) throw new ProviderError("UNETWORK_ORIGIN_NOT_ALLOWED", 403);
        if (/captcha/i.test(detail)) throw new ProviderError("UNETWORK_CAPTCHA_REQUIRED", 403);
        throw new ProviderError(`PROVIDER_HTTP_${response.status}`, response.status === 401 ? 401 : response.status === 429 ? 429 : 502);
      }
      return result;
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (["TimeoutError", "AbortError"].includes(error?.name)) throw new ProviderError("PROVIDER_TIMEOUT", 504);
      throw new ProviderError("PROVIDER_NETWORK_ERROR");
    }
  };
}
