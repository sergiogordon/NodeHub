/**
 * Cloudflare Worker entrypoint for NodeHub.
 *
 * Hosts the same BFF the Node profile runs, plus the built React app from the
 * `ASSETS` binding. Per-isolate state is limited to the derived runtime and the
 * cached entry document, so a recycled isolate costs one extra asset read.
 */
import { createCloudflareRuntime } from "./runtime/cloudflare-runtime.mjs";
import { INTERNAL_ERROR_BODY, HSTS_MAX_AGE } from "./runtime/node-runtime.mjs";
import { assertBetaSafety, betaRequestGate, betaReadOnlyFetch, isRestrictedRelease } from "./beta-policy.mjs";

let cached = null;

function runtimeFor(env) {
  // Wrangler hands the same env object to every request in an isolate.
  if (cached && cached.env === env) return cached.runtime;
  assertBetaSafety(env);
  const runtime = createCloudflareRuntime({ env, upstreamFetch: isRestrictedRelease(env) ? betaReadOnlyFetch(globalThis.fetch, env) : undefined });
  cached = { env, runtime };
  return runtime;
}

function configurationFailure() {
  return new Response(INTERNAL_ERROR_BODY, {
    status: 500,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "strict-transport-security": HSTS_MAX_AGE,
    },
  });
}

export default {
  async fetch(request, env, executionContext) {
    const denial = betaRequestGate(request, env);
    if (denial) return denial;
    try {
      const response = await runtimeFor(env).fetch(request, executionContext);
      const headers = new Headers(response.headers);
      if (isRestrictedRelease(env)) {
        headers.set("cache-control", "private, no-store");
        headers.set("x-robots-tag", "noindex, nofollow");
      }
      if (/^[a-f0-9]{40}$/.test(env.NODEHUB_RELEASE_SHA ?? "")) headers.set("x-nodehub-release-sha", env.NODEHUB_RELEASE_SHA);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    } catch (error) {
      // A configuration error must not return a stack trace or a partially
      // configured runtime. Log the reason and answer with the same opaque
      // failure body the Node profile uses.
      console.error(JSON.stringify({ event: "worker_configuration_failed", message: error instanceof Error ? error.message : "unknown" }));
      return configurationFailure();
    }
  },
  async scheduled(controller, env, executionContext) {
    if (isRestrictedRelease(env)) return;
    const work = runtimeFor(env).scheduled(controller);
    if (typeof executionContext?.waitUntil === "function") executionContext.waitUntil(work);
    else await work;
  },
  async queue(batch, env, executionContext) {
    if (isRestrictedRelease(env)) {
      batch.retryAll({ delaySeconds: 3600 });
      return;
    }
    const work = runtimeFor(env).queue(batch);
    if (typeof executionContext?.waitUntil === "function") executionContext.waitUntil(work);
    else await work;
  },
};
