/**
 * Vercel Function entry points for the NodeHub BFF.
 *
 * Three Web-standard handlers, each meant to be re-exported from one Next.js
 * route file (see docs/architecture/vercel-runtime.md, "Frontend wiring"):
 *
 *   bff    every method on `/api/*` and `/widget.js`
 *   cron   GET from Vercel Cron, `Authorization: Bearer ${CRON_SECRET}`
 *   queue  POST from Vercel Queues (push mode), one automation message
 *   agent  `/eve/v1/*`, the authenticated gateway to the agent project
 *
 * The runtime is built once per Function instance on first use (Fluid compute
 * reuses instances across requests) and rebuilt on the next request if
 * building it failed, so a transient database error is not cached.
 */
import { waitUntil as vercelWaitUntil } from "@vercel/functions";
import { getVercelOidcToken } from "@vercel/oidc";
import { QueueClient } from "@vercel/queue";
import { createAgentGateway } from "../agent/gateway.mjs";
import { agentConfigFromEnv } from "../agent/config.mjs";
import { automationQueueRetryDirective, createVercelRuntimeFromEnv, refuseUnauthorizedCron } from "../runtime/vercel-runtime.mjs";
import { HSTS_MAX_AGE, INTERNAL_ERROR_BODY } from "../runtime/node-runtime.mjs";

/** Vercel Queues lease. The queue Function's `maxDuration` must be at least this. */
export const QUEUE_VISIBILITY_TIMEOUT_SECONDS = 300;

export function queueRunBudgetMs(value) {
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) return 240000;
  const number = Number(value);
  return Number.isSafeInteger(number) ? Math.max(30000, Math.min(270000, number)) : 240000;
}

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
    pending ??= createRuntime({ processEnv, queueClient, waitUntil, log, gatewayToken: getVercelOidcToken }).catch((error) => {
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
    async (payload, metadata) => {
      const deadlineAt = Date.now() + queueRunBudgetMs(processEnv.NODEHUB_QUEUE_RUN_BUDGET_MS);
      return (await runtime()).consume(payload, metadata, { deadlineAt });
    },
    { retry: automationQueueRetryDirective, visibilityTimeoutSeconds: QUEUE_VISIBILITY_TIMEOUT_SECONDS },
  );

  const agentConfig = agentConfigFromEnv(processEnv);
  const agent = createAgentGateway({
    async gateway() {
      const current = await runtime();
      if (!current.agentGateway) throw Object.assign(new Error("AGENT_UNAVAILABLE"), { code: "AGENT_UNAVAILABLE", status: 404 });
      return current.agentGateway;
    },
    // Local fixture runs have no Vercel identity; the agent accepts the dev token only under `eve dev`.
    serviceToken: async () => processEnv.VERCEL_ENV === "production" ? getVercelOidcToken() : agentConfig.devToken ?? getVercelOidcToken(),
    agentUrl: () => agentConfig.enabled ? agentConfig.url : null,
    origin: () => {
      try { return new URL((processEnv.UNETWORK_ALLOWED_ORIGINS ?? "").split(",")[0].trim()).origin; } catch { return null; }
    },
    log,
  });

  return Object.freeze({ bff, cron, queue, agent });
}

let defaults = null;
/** The process-wide entry points the route modules export. */
export function entryPoints() {
  defaults ??= createVercelEntryPoints();
  return defaults;
}
