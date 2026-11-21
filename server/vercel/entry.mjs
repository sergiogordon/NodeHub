/**
 * Vercel Function entry points for the NodeHub BFF.
 *
 * Three Web-standard handlers, each meant to be re-exported from one Next.js
 * route file (see docs/vercel-runtime.md, "Frontend wiring"):
 *
 *   bff    every method on `/api/*` and `/widget.js`
 *   cron   GET from Vercel Cron, `Authorization: Bearer ${CRON_SECRET}`
 *   queue  POST from Vercel Queues (push mode), one automation message
 *
 * The runtime is built once per Function instance on first use (Fluid compute
 * reuses instances across requests) and rebuilt on the next request if
 * building it failed, so a transient database error is not cached.
 */
import { waitUntil as vercelWaitUntil } from "@vercel/functions";
import { QueueClient } from "@vercel/queue";
import { automationQueueRetryDirective, createVercelRuntimeFromEnv, refuseUnauthorizedCron } from "../runtime/vercel-runtime.mjs";
import { HSTS_MAX_AGE, INTERNAL_ERROR_BODY } from "../runtime/node-runtime.mjs";

/** Vercel Queues lease. The queue Function's `maxDuration` must be at least this. */
export const QUEUE_VISIBILITY_TIMEOUT_SECONDS = 300;

function configurationFailure() {
  return new Response(INTERNAL_ERROR_BODY, {
    status: 500,
    headers: { "content-type": "application/json", "cache-control": "no-store", "strict-transport-security": HSTS_MAX_AGE },
  });
}

export function createVercelEntryPoints({
  processEnv = process.env,
  queueClient = new QueueClient(),
  waitUntil = vercelWaitUntil,
  createRuntime = createVercelRuntimeFromEnv,
  log = console.error,
} = {}) {
  let pending = null;
  const runtime = () => {
    pending ??= createRuntime({ processEnv, queueClient, waitUntil, log }).catch((error) => {
      pending = null;
      log(JSON.stringify({ event: "vercel_runtime_configuration_failed", message: error instanceof Error ? error.message : "unknown" }));
      throw error;
    });
    return pending;
  };

  async function bff(request) {
    let current;
    try { current = await runtime(); } catch { return configurationFailure(); }
    return current.fetch(request, { waitUntil });
  }

  async function cron(request) {
    // Checked before the runtime (and its database) is touched, so an
    // unauthenticated caller cannot even cause a connection. The runtime
    // checks again.
    const refused = await refuseUnauthorizedCron(request, processEnv.CRON_SECRET, log);
    if (refused) return refused;
    let current;
    try { current = await runtime(); } catch { return configurationFailure(); }
    return current.cron(request);
  }

  const queue = queueClient.handleCallback(
    async (payload, metadata) => (await runtime()).consume(payload, metadata),
    { retry: automationQueueRetryDirective, visibilityTimeoutSeconds: QUEUE_VISIBILITY_TIMEOUT_SECONDS },
  );

  return Object.freeze({ bff, cron, queue });
}

let defaults = null;
/** The process-wide entry points the route modules export. */
export function entryPoints() {
  defaults ??= createVercelEntryPoints();
  return defaults;
}
