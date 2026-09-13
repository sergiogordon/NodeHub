import { buildUpstreamUrl, getObservedRoute } from "./route-registry.mjs";
import { assertAuthContractReady, deriveOwnerFromSession } from "./auth-contract.mjs";

export class BffError extends Error {
  constructor(code, status = 500) {
    super(code);
    this.name = "BffError";
    this.code = code;
    this.status = status;
  }
}

export function resolveReadOwner(routeId, { owner, session } = {}) {
  const observed = getObservedRoute(routeId);
  if (!observed) throw new BffError("UPSTREAM_ROUTE_NOT_ALLOWLISTED", 400);
  if (observed.ownerSource !== "session") return owner;
  if (owner !== undefined) throw new BffError("CLIENT_SUBJECT_SELECTOR_NOT_ALLOWED", 400);
  try {
    return deriveOwnerFromSession(session);
  } catch (error) {
    throw new BffError(error.code ?? "SESSION_OWNER_UNAVAILABLE", 400);
  }
}

function parseJsonSafely(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new BffError("UPSTREAM_INVALID_JSON", 502);
  }
}

async function readResponseTextBounded(response, maxResponseBytes) {
  const declaredLength = Number(response.headers?.get?.("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) {
    throw new BffError("UPSTREAM_RESPONSE_TOO_LARGE", 502);
  }

  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxResponseBytes) {
      throw new BffError("UPSTREAM_RESPONSE_TOO_LARGE", 502);
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxResponseBytes) {
        await reader.cancel();
        throw new BffError("UPSTREAM_RESPONSE_TOO_LARGE", 502);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes).toString("utf8");
}

async function executeRead({ routeId, url, request, controller, timeout, contract, fetchImpl, maxResponseBytes }) {
  try {
    const response = await fetchImpl(url, request);

    if (!response.ok) {
      throw new BffError(`UPSTREAM_HTTP_${response.status}`, response.status >= 500 ? 502 : response.status);
    }

    const text = await readResponseTextBounded(response, maxResponseBytes);
    const body = parseJsonSafely(text);
    try {
      contract.validate(body);
    } catch {
      throw new BffError("UPSTREAM_SCHEMA_INVALID", 502);
    }
    return { routeId, status: response.status, body };
  } catch (error) {
    if (error instanceof BffError) throw error;
    if (error?.name === "AbortError") throw new BffError("UPSTREAM_TIMEOUT", 504);
    throw new BffError("UPSTREAM_NETWORK_ERROR", 502);
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

/**
 * Creates the only code path allowed to call an upstream route. Authenticated
 * routes remain disabled by default; the small public allowlist is still
 * forced through an explicit request and response contract.
 */
export function createVerifiedReadClient({
  fetchImpl = globalThis.fetch,
  routeContracts = {},
  authEvidence = {},
  timeoutMs = 10000,
  maxResponseBytes = 1024 * 1024,
} = {}) {
  if (typeof fetchImpl !== "function") throw new Error("FETCH_IMPLEMENTATION_REQUIRED");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
    throw new Error("UPSTREAM_TIMEOUT_INVALID");
  }
  if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1024) {
    throw new Error("MAX_RESPONSE_BYTES_INVALID");
  }

  return {
    async read({ routeId, owner, session, query, accessToken, requestId } = {}) {
      const observed = getObservedRoute(routeId);
      const contract = routeContracts[routeId];

      if (!observed || !contract) throw new BffError("UPSTREAM_ROUTE_NOT_VERIFIED", 503);
      if (observed.enabled !== true || observed.method === null) {
        throw new BffError("UPSTREAM_ROUTE_NOT_VERIFIED", 503);
      }
      if (routeId.startsWith("auth.")) {
        try {
          assertAuthContractReady(authEvidence);
        } catch {
          throw new BffError("AUTH_CONTRACT_UNVERIFIED", 503);
        }
      }
      if (contract.readOnly !== true || !["GET", "POST"].includes(contract.method)) {
        throw new BffError("UPSTREAM_READ_CONTRACT_INVALID", 503);
      }
      if (contract.method !== observed.method) {
        throw new BffError("UPSTREAM_METHOD_CONTRACT_MISMATCH", 503);
      }
      if (typeof contract.validate !== "function") {
        throw new BffError("UPSTREAM_RESPONSE_SCHEMA_REQUIRED", 503);
      }
      if (contract.method === "POST" && typeof contract.buildRequest !== "function") {
        throw new BffError("UPSTREAM_REQUEST_CONTRACT_REQUIRED", 503);
      }

      let url;
      let controller;
      let timeout;
      try {
        const resolvedOwner = resolveReadOwner(routeId, { owner, session });
        url = buildUpstreamUrl(routeId, { session, query });

        controller = new AbortController();
        timeout = setTimeout(() => controller.abort(), timeoutMs);
        const headers = { accept: "application/json" };
        if (requestId !== undefined) {
          if (typeof requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(requestId)) {
            throw new BffError("UPSTREAM_REQUEST_ID_INVALID", 400);
          }
          headers["x-request-id"] = requestId;
        }
        if (accessToken) headers.authorization = `Bearer ${accessToken}`;

        let request = { method: contract.method, headers, signal: controller.signal };
        if (typeof contract.buildRequest === "function") {
          const built = contract.buildRequest({ owner: resolvedOwner, query, session });
          if (!built || typeof built !== "object") throw new BffError("UPSTREAM_REQUEST_CONTRACT_INVALID", 503);
          request = { ...request, ...built, headers: { ...headers, ...(built.headers ?? {}) } };
        }

        return await executeRead({ routeId, url, request, controller, timeout, contract, fetchImpl, maxResponseBytes });
      } catch (error) {
        if (controller) {
          if (timeout) clearTimeout(timeout);
          controller.abort();
        }
        if (error instanceof BffError) throw error;
        throw new BffError(error.message, 400);
      }
    },
  };
}
