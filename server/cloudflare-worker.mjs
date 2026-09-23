/**
 * Cloudflare Worker entrypoint for NodeHub.
 *
 * Hosts the same BFF the Node profile runs, plus the built React app from the
 * `ASSETS` binding. Per-isolate state is limited to the derived runtime and the
 * cached entry document, so a recycled isolate costs one extra asset read.
 */
import { createCloudflareRuntime } from "./runtime/cloudflare-runtime.mjs";
import { INTERNAL_ERROR_BODY, HSTS_MAX_AGE } from "./runtime/node-runtime.mjs";

let cached = null;

function runtimeFor(env) {
  // Wrangler hands the same env object to every request in an isolate.
  if (cached && cached.env === env) return cached.runtime;
  const runtime = createCloudflareRuntime({ env });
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
    try {
      return await runtimeFor(env).fetch(request, executionContext);
    } catch (error) {
      // A configuration error must not return a stack trace or a partially
      // configured runtime. Log the reason and answer with the same opaque
      // failure body the Node profile uses.
      console.error(JSON.stringify({ event: "worker_configuration_failed", message: error instanceof Error ? error.message : "unknown" }));
      return configurationFailure();
    }
  },
  async scheduled(controller, env, executionContext) {
    const work = runtimeFor(env).scheduled(controller);
    if (typeof executionContext?.waitUntil === "function") executionContext.waitUntil(work);
    else await work;
  },
  async queue(batch, env, executionContext) {
    const work = runtimeFor(env).queue(batch);
    if (typeof executionContext?.waitUntil === "function") executionContext.waitUntil(work);
    else await work;
  },
};
