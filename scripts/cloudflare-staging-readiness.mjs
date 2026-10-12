#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";

export const STAGING_ORIGIN = "https://staging.unetworknodes.io";
export const STAGING_HEALTH_URL = `${STAGING_ORIGIN}/api/health`;

const RETRYABLE_NETWORK_CODES = new Set([
  "ABORT_ERR",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "ETIMEDOUT",
  "ERR_NAME_NOT_RESOLVED",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

function networkErrorCode(error) {
  const seen = new Set();
  let current = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if (typeof current.code === "string") return current.code;
    current = current.cause;
  }
  return null;
}

function isRetryableNetworkError(error) {
  return error?.name === "TimeoutError"
    || RETRYABLE_NETWORK_CODES.has(networkErrorCode(error));
}

function responseRayId(response) {
  return response.headers?.get?.("cf-ray") ?? null;
}

class FatalReadinessError extends Error {}

function timeoutMessage(lastFailure) {
  return `Staging origin did not become ready at ${STAGING_HEALTH_URL} before the deadline${lastFailure ? `; last result: ${lastFailure}` : ""}`;
}

export async function waitForStagingReadiness({
  fetchImpl = globalThis.fetch,
  sleepImpl = (milliseconds) => new Promise(resolve => setTimeout(resolve, milliseconds)),
  now = () => performance.now(),
  timeoutMs = 180_000,
  pollIntervalMs = 3_000,
  requestTimeoutMs = 5_000,
  log = () => {},
} = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required");
  if (typeof sleepImpl !== "function" || typeof now !== "function") throw new TypeError("Clock and sleep implementations are required");
  for (const [name, value] of Object.entries({ timeoutMs, pollIntervalMs, requestTimeoutMs })) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`${name} must be a positive integer`);
  }

  const deadline = now() + timeoutMs;
  let attempt = 0;
  let lastFailure = null;

  while (now() < deadline) {
    attempt += 1;
    try {
      const requestTimeout = Math.min(requestTimeoutMs, Math.max(1, deadline - now()));
      const response = await fetchImpl(STAGING_HEALTH_URL, {
        method: "GET",
        headers: { accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(requestTimeout),
      });
      const rayId = responseRayId(response);

      if (response.status === 200) {
        let body;
        try {
          body = await response.json();
        } catch {
          throw new FatalReadinessError(`Staging health returned invalid JSON (HTTP 200${rayId ? `, cf-ray ${rayId}` : ""})`);
        }
        if (body?.mode !== "live") {
          throw new FatalReadinessError(`Staging health returned an unexpected mode (HTTP 200${rayId ? `, cf-ray ${rayId}` : ""})`);
        }
        log(`Staging origin ready after ${attempt} attempt${attempt === 1 ? "" : "s"}.`);
        return { attempts: attempt, url: STAGING_HEALTH_URL, mode: body.mode };
      }

      if (response.status < 500 || response.status > 599) {
        throw new FatalReadinessError(`Staging readiness refused HTTP ${response.status}${rayId ? ` (cf-ray ${rayId})` : ""}; refusing to continue`);
      }
      lastFailure = `HTTP ${response.status}${rayId ? ` (cf-ray ${rayId})` : ""}`;
    } catch (error) {
      if (error instanceof FatalReadinessError) throw error;
      if (!isRetryableNetworkError(error)) throw error;
      lastFailure = `transient network failure${networkErrorCode(error) ? ` (${networkErrorCode(error)})` : error.name === "TimeoutError" ? " (request timeout)" : ""}`;
    }

    const remainingMs = deadline - now();
    if (remainingMs <= 0) break;
    log(`Staging origin not ready (attempt ${attempt}: ${lastFailure}); retrying within the readiness deadline.`);
    await sleepImpl(Math.min(pollIntervalMs, remainingMs));
  }

  throw new Error(timeoutMessage(lastFailure));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await waitForStagingReadiness({ log: message => console.log(message) });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
