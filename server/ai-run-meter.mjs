import { AI_RUN_RESERVATION_MICRO_USD } from "./storage/d1-ai-run-ledger.mjs";

const fail = (code, status = 503) => Object.assign(new Error(code), { code, status });

function openAiRequest(input) {
  let url;
  try {
    url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input?.url);
  } catch {
    throw fail("AI_RUN_PROVIDER_ORIGIN_INVALID", 502);
  }
  if (url.protocol !== "https:" || url.origin !== "https://api.openai.com") throw fail("AI_RUN_PROVIDER_ORIGIN_INVALID", 502);
  return url;
}

/** Scope one OpenAI run to one quota reservation. Each run reserves a full
 * conservative 10-cent envelope before the first request leaves the Worker;
 * additional token-count/review requests share that run receipt. Provider
 * adapters separately bound model, request bytes, calls, and input/output
 * tokens before or after egress, keeping each receipt inside this envelope. */
export function createMeteredAiRun({
  ledger,
  tenantId,
  maxRuns,
  idempotencyKey,
  purpose,
  provider = "openai-responses",
  fundingMode = "platform",
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!ledger || typeof ledger.reserve !== "function" || typeof ledger.dispatch !== "function"
    || typeof ledger.settle !== "function" || typeof ledger.markUncertain !== "function"
    || typeof fetchImpl !== "function") throw fail("AI_RUN_LEDGER_UNAVAILABLE");

  let phase = "not_started";
  let receipt = null;
  let startup = null;
  let lastError = null;

  async function start() {
    if (startup) return startup;
    startup = (async () => {
      receipt = await ledger.reserve({ tenantId, maxRuns, idempotencyKey, purpose, provider, fundingMode });
      phase = "reserved";
      await ledger.dispatch({ tenantId, reservationId: receipt.reservationId });
      phase = "dispatched";
    })().catch(error => {
      lastError = error;
      if (!receipt) phase = "denied";
      throw error;
    });
    return startup;
  }

  const meteredFetch = async (input, init) => {
    openAiRequest(input);
    if (phase === "uncertain" || phase === "settled") throw fail("AI_RUN_ALREADY_RESERVED", 409);
    if (phase === "denied") throw lastError ?? fail("AI_RUN_ALREADY_RESERVED", 409);
    await start();
    try {
      return await fetchImpl(input, init);
    } catch (error) {
      lastError = error;
      if (phase === "dispatched") {
        try { await ledger.markUncertain({ tenantId, reservationId: receipt.reservationId }); } catch { /* Receipt still counts as dispatched. */ }
        phase = "uncertain";
      }
      throw error;
    }
  };

  return Object.freeze({
    fetchImpl: meteredFetch,
    async reserveAndDispatch() {
      await start();
      return { ...receipt };
    },
    get phase() { return phase; },
    get reservationId() { return receipt?.reservationId ?? null; },
    get reservedMicroUsd() { return receipt?.reservedMicroUsd ?? (fundingMode === "platform" ? AI_RUN_RESERVATION_MICRO_USD : 0); },
    get error() { return lastError; },
    async settle(outcome = "succeeded") {
      if (!receipt || !["dispatched", "uncertain"].includes(phase)) return { phase };
      const result = await ledger.settle({ tenantId, reservationId: receipt.reservationId, outcome });
      phase = "settled";
      return result;
    },
    async fail() {
      if (!receipt || !["dispatched", "uncertain"].includes(phase)) return { phase };
      if (phase === "dispatched") {
        try { await ledger.markUncertain({ tenantId, reservationId: receipt.reservationId }); } catch { /* Dispatched receipt still counts. */ }
      }
      phase = "uncertain";
      return { phase };
    },
  });
}
