#!/usr/bin/env node
/**
 * Wait for the fixed staging health endpoint to become ready after a Worker
 * publish. This check is intentionally safe before the stateful wallet
 * acceptance: it sends one unauthenticated GET and never follows redirects.
 */

import { fileURLToPath } from "node:url";

export const STAGING_HEALTH_URL = "https://staging.unetworknodes.io/api/health";
export const DEFAULT_DEADLINE_MS = 180_000;
export const DEFAULT_POLL_INTERVAL_MS = 5_000;
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

const RETRYABLE_NETWORK_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

const sleep = (durationMs) => new Promise((resolve) => setTimeout(resolve, durationMs));

function transientNetworkCode(error) {
  let current = error;
  for (let depth = 0; current && depth < 8; depth += 1) {
    if (current.name === "TimeoutError") return "request timeout";
    if (typeof current.code === "string" && RETRYABLE_NETWORK_CODES.has(current.code)) return current.code;
    current = current.cause;
  }
  return null;
}

function requirePositiveFinite(name, value) {
  if (!Number.isFinite(value) || value <= 0) throw new TypeError(`${name} must be a positive finite number`);
}

function fail(message) {
  throw new Error(`STAGING_READINESS_FAILED: ${message}`);
}

/**
 * Poll the fixed, anonymous staging health endpoint until it is live or the
 * bounded deadline expires. Dependencies are injectable for local tests; the
 * target URL itself is deliberately not configurable.
 */
export async function waitForStagingReadiness({
  fetchImpl = fetch,
  sleepImpl = sleep,
  now = () => performance.now(),
  log = console.log,
  deadlineMs = DEFAULT_DEADLINE_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
} = {}) {
  requirePositiveFinite("deadlineMs", deadlineMs);
  requirePositiveFinite("pollIntervalMs", pollIntervalMs);
  requirePositiveFinite("requestTimeoutMs", requestTimeoutMs);

  const deadline = now() + deadlineMs;
  let attempts = 0;
  let lastTransient = "no response";

  while (true) {
    const remainingMs = deadline - now();
    if (remainingMs <= 0) {
      fail(`health endpoint did not become ready within ${deadlineMs} ms (last transient: ${lastTransient})`);
    }

    attempts += 1;
    let retryReason = null;
    let response;

    try {
      response = await fetchImpl(STAGING_HEALTH_URL, {
        method: "GET",
        headers: { accept: "application/json" },
        credentials: "omit",
        redirect: "manual",
        signal: AbortSignal.timeout(Math.min(requestTimeoutMs, remainingMs)),
      });
    } catch (error) {
      const code = transientNetworkCode(error);
      if (!code) fail(`health request failed with a non-retryable error (${error?.name ?? "unknown error"})`);
      retryReason = code;
    }

    if (response) {
      if (response.status === 200) {
        const contentType = response.headers?.get?.("content-type") ?? "";
        if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
          fail(`health endpoint returned HTTP 200 with non-JSON content type (${response.status})`);
        }

        let body;
        try {
          body = await response.json();
        } catch (error) {
          const code = transientNetworkCode(error);
          if (code) retryReason = code;
          else fail("health endpoint returned malformed JSON");
        }

        if (!retryReason) {
          if (!body || typeof body !== "object" || Array.isArray(body) || body.mode !== "live") {
            fail("health endpoint returned an unexpected JSON envelope");
          }
          log(`Staging health is live after ${attempts} GET attempt${attempts === 1 ? "" : "s"}.`);
          return { attempts, status: 200 };
        }
      } else if (response.status >= 500 && response.status <= 599) {
        retryReason = `HTTP ${response.status}`;
      } else {
        fail(`health endpoint returned non-retryable HTTP ${response.status}`);
      }
    }

    lastTransient = retryReason;
    const timeLeftMs = deadline - now();
    if (timeLeftMs <= 0) {
      fail(`health endpoint did not become ready within ${deadlineMs} ms (last transient: ${lastTransient})`);
    }
    const waitMs = Math.min(pollIntervalMs, timeLeftMs);
    log(`Staging health attempt ${attempts} was transient (${retryReason}); retrying in ${waitMs} ms.`);
    await sleepImpl(waitMs);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  waitForStagingReadiness().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
