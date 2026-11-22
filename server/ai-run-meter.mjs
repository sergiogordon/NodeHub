import { AI_RUN_RESERVATION_MICRO_USD } from "./storage/d1-ai-run-ledger.mjs";

const fail = (code, status = 503) => Object.assign(new Error(code), { code, status });

const PROVIDER_ORIGINS = new Set(["https://api.openai.com", "https://ai-gateway.vercel.sh"]);

function providerRequest(input, providerOrigin) {
  let url;
  try {
    url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input?.url);
  } catch {
    throw fail("AI_RUN_PROVIDER_ORIGIN_INVALID", 502);
  }
  if (url.protocol !== "https:" || url.origin !== providerOrigin) throw fail("AI_RUN_PROVIDER_ORIGIN_INVALID", 502);
  return url;
}

/** Scope one model run to one quota reservation. Each run reserves a full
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
  // The wire protocol, recorded in the ledger. The gateway speaks it too.
  provider = "openai-responses",
  // The only origin this run may reach.
  providerOrigin = "https://api.openai.com",
  fundingMode = "platform",
  onDenied = null,
  beforeFetch = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!ledger || typeof ledger.reserve !== "function" || typeof ledger.dispatch !== "function"
    || typeof ledger.settle !== "function" || typeof ledger.markUncertain !== "function"
    || !PROVIDER_ORIGINS.has(providerOrigin) || typeof fetchImpl !== "function" || beforeFetch !== null && typeof beforeFetch !== "function") throw fail("AI_RUN_LEDGER_UNAVAILABLE");

  let phase = "not_started";
  let receipt = null;
  let reservation = null;
  let dispatching = null;
  let lastError = null;

  async function reserve() {
    if (receipt) return { ...receipt };
    if (reservation) return reservation;
    if (phase === "released" || phase === "denied") throw lastError ?? fail("AI_RUN_ALREADY_RESERVED", 409);
    reservation = (async () => {
      receipt = await ledger.reserve({ tenantId, maxRuns, idempotencyKey, purpose, provider, fundingMode });
      phase = "reserved";
      return { ...receipt };
    })().catch(async error => {
      lastError = error;
      if (!receipt) phase = "denied";
      if (["AI_RUN_MONTHLY_LIMIT_REACHED", "AI_RUN_PLATFORM_BUDGET_REACHED"].includes(error?.code) && typeof onDenied === "function") {
        try { await onDenied({ tenantId, purpose, reason: error.code }); } catch { /* Audit loss must not change a fail-closed quota result. */ }
      }
      throw error;
    });
    return reservation;
  }

  async function dispatch() {
    if (phase === "dispatched") return { ...receipt };
    if (phase === "uncertain" || phase === "settled" || phase === "released" || phase === "denied") {
      throw lastError ?? fail("AI_RUN_ALREADY_RESERVED", 409);
    }
    if (dispatching) return dispatching;
    dispatching = (async () => {
      await reserve();
      await ledger.dispatch({ tenantId, reservationId: receipt.reservationId });
      phase = "dispatched";
      return { ...receipt };
    })().catch(async error => {
      lastError = error;
      // The dispatch write may have committed even when its response failed.
      // Keep the quota receipt conservatively and never treat that ambiguity
      // as a pre-egress reservation that can be released.
      if (receipt && phase === "reserved") {
        try { await ledger.markUncertain({ tenantId, reservationId: receipt.reservationId }); } catch { /* The reservation still counts if D1 is unavailable. */ }
        phase = "uncertain";
      }
      throw error;
    });
    return dispatching;
  }

  async function start() {
    await dispatch();
  }

  const meteredFetch = async (input, init) => {
    providerRequest(input, providerOrigin);
    if (phase === "uncertain" || phase === "settled" || phase === "released") throw fail("AI_RUN_ALREADY_RESERVED", 409);
    if (phase === "denied") throw lastError ?? fail("AI_RUN_ALREADY_RESERVED", 409);
    await start();
    // Recheck caller-specific authorization after the asynchronous ledger
    // dispatch and immediately before crossing the provider boundary.
    if (beforeFetch) await beforeFetch();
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
    async reserve() {
      return reserve();
    },
    async dispatch() {
      await dispatch();
      return { phase: "dispatched" };
    },
    async reserveAndDispatch() {
      await start();
      return { ...receipt };
    },
    async release() {
      if (!receipt || phase !== "reserved") return { phase };
      await ledger.release({ tenantId, reservationId: receipt.reservationId });
      phase = "released";
      return { phase };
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
      if (phase === "reserved") {
        await ledger.release({ tenantId, reservationId: receipt.reservationId });
        phase = "released";
        return { phase };
      }
      if (!receipt || !["dispatched", "uncertain"].includes(phase)) return { phase };
      if (phase === "dispatched") {
        try { await ledger.markUncertain({ tenantId, reservationId: receipt.reservationId }); } catch { /* Dispatched receipt still counts. */ }
      }
      phase = "uncertain";
      return { phase };
    },
  });
}
