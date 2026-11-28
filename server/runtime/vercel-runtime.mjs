/**
 * Vercel Functions runtime for the NodeHub BFF (`NODEHUB_DEPLOYMENT=vercel-functions`).
 *
 * The same BFF the Node and Worker profiles run, hosted as Vercel Functions
 * (Node.js runtime, Fluid compute), with:
 *   - `env.DB`               libSQL (Turso) behind the D1 surface (`../storage/libsql-d1.mjs`),
 *   - `env.AUTOMATION_QUEUE` a Vercel Queues producer exposing the Cloudflare
 *                            binding's `send(message, { delaySeconds })`,
 * and three handlers with the Worker's semantics:
 *
 *   fetch(request)  `/api/*` and `/widget.js` through the BFF: canonical host
 *                   enforcement (421), HSTS, a JSON 500 instead of a stack trace.
 *                   Static files belong to the frontend deployment (404 here).
 *   cron(request)   the `*\/15` schedule: `Authorization: Bearer ${CRON_SECRET}`
 *                   required (constant-time), then `automation.scheduled()`.
 *   consume(payload, metadata)
 *                   one queue message: `automation.process(workId)` with the
 *                   Worker consumer's retry / reschedule / pause / invalid
 *                   handling, `max_retries: 8`, and a dead-letter topic.
 *
 * Delayed delivery is native: Vercel Queues accepts `delaySeconds` on send (up
 * to the message retention, 24 h by default), so a reschedule is a delayed
 * send exactly as on Cloudflare, and a retry is the consumer's
 * `{ afterSeconds }` directive. No cron-polled fallback is needed.
 *
 * Nothing here runs unless a Vercel route imports it; the Node and Worker
 * profiles never load this module.
 */
import { createHash } from "node:crypto";
import { createAutomationAlert } from "../automation-alert.mjs";
import { configFromEnv, createBffRequestHandler } from "../bff.mjs";
import { openLibsqlD1 } from "../storage/libsql-d1.mjs";
import { isApplicationRequestPath } from "./application-paths.mjs";
import { runNodeHandler } from "./http-bridge.mjs";
import { HSTS_MAX_AGE, INTERNAL_ERROR_BODY } from "./node-runtime.mjs";
import { CLIENT_IP_HEADER, ORIGIN_AUTH_HEADER, parseSingleIp, secretsMatch } from "./origin-proxy.mjs";

export const DEFAULT_AUTOMATION_TOPIC = "nodehub-automation";
/** The Worker consumer's `max_retries: 8`: the first delivery plus eight retries. */
export const MAX_DELIVERIES = 9;
/** Cloudflare Queues caps a delay at 12 hours; the application never asks for more than one. */
export const MAX_DELAY_SECONDS = 43_200;
/** Dead letters are kept for the longest retention Vercel Queues allows (7 days). */
const DEAD_LETTER_RETENTION_SECONDS = 604_800;
const CRON_INTERVAL_MS = 15 * 60 * 1000;
const WORK_ID = /^work-[A-Za-z0-9-]{8,96}$/;
const TOPIC = /^[A-Za-z0-9_-]{1,128}$/;
const ERROR_CODE = /^[A-Z0-9_:-]{1,96}$/;

const jsonHeaders = (extra = {}) => ({
  "content-type": "application/json",
  "cache-control": "no-store",
  "strict-transport-security": HSTS_MAX_AGE,
  ...extra,
});

/**
 * Thrown by `consume()` when a message must be redelivered later. The queue
 * route's `retry` option turns it into `{ afterSeconds }`.
 */
export class AutomationQueueRetry extends Error {
  constructor(delaySeconds) {
    super("AUTOMATION_QUEUE_RETRY");
    this.name = "AutomationQueueRetry";
    this.delaySeconds = delaySeconds;
  }
}

/** `retry` option for `handleCallback`: honour our delay, back off 60 s on anything else. */
export function automationQueueRetryDirective(error) {
  if (error instanceof AutomationQueueRetry) return { afterSeconds: error.delaySeconds };
  return { afterSeconds: 60 };
}

function codeOf(error, fallback) {
  return typeof error?.code === "string" && ERROR_CODE.test(error.code) ? error.code : fallback;
}

function boundedDelay(value, { min, max, fallback }) {
  const number = Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.max(min, Math.min(max, number));
}

/**
 * The Cloudflare `AUTOMATION_QUEUE` binding's surface over Vercel Queues.
 * `send` is `@vercel/queue`'s `send(topic, payload, options)`.
 */
export function createVercelQueueProducer({ send, topic = DEFAULT_AUTOMATION_TOPIC } = {}) {
  if (typeof send !== "function") throw new Error("VERCEL_QUEUE_SEND_REQUIRED");
  if (!TOPIC.test(topic)) throw new Error("VERCEL_QUEUE_TOPIC_INVALID");
  return Object.freeze({
    topic,
    async send(message, { delaySeconds, idempotencyKey } = {}) {
      // Every producer in the application sends `{ workId }`; anything else is
      // a bug that must not become a poison message.
      if (!message || typeof message !== "object" || typeof message.workId !== "string" || !WORK_ID.test(message.workId)) throw new Error("AUTOMATION_QUEUE_MESSAGE_INVALID");
      if (delaySeconds !== undefined && (!Number.isSafeInteger(delaySeconds) || delaySeconds < 0 || delaySeconds > MAX_DELAY_SECONDS)) throw new Error("AUTOMATION_QUEUE_DELAY_INVALID");
      const options = { ...(delaySeconds ? { delaySeconds } : {}), ...(idempotencyKey ? { idempotencyKey } : {}) };
      await send(topic, { workId: message.workId }, Object.keys(options).length ? options : undefined);
    },
  });
}

/**
 * The cron gate: GET only, and `Authorization: Bearer ${CRON_SECRET}` compared
 * in constant time. Returns the refusal, or `null` when the request may run.
 * An unset secret fails closed (503) rather than opening the endpoint.
 */
export async function refuseUnauthorizedCron(request, secret, log = console.error) {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { allow: "GET", "cache-control": "no-store" } });
  if (typeof secret !== "string" || !secret) {
    log(JSON.stringify({ event: "automation_cron_secret_missing" }));
    return new Response(JSON.stringify({ error: { code: "CRON_NOT_CONFIGURED" } }), { status: 503, headers: jsonHeaders() });
  }
  if (!(await secretsMatch(request.headers.get("authorization"), `Bearer ${secret}`))) {
    return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED" } }), { status: 401, headers: jsonHeaders() });
  }
  return null;
}

/** The BFF's environment on Vercel: process env plus the two bindings the Worker gets from Wrangler. */
export function vercelBffEnv(processEnv, { db, queue }) {
  return {
    ...processEnv,
    DB: db,
    AUTOMATION_QUEUE: queue,
    // The Worker keeps knowledge imports text-only unless explicitly opted
    // out (bff.mjs keys that default on `cloudflare-workers`); keep the same
    // fail-safe default here rather than open binary imports by omission.
    SUPPORT_KNOWLEDGE_TEXT_ONLY: processEnv.SUPPORT_KNOWLEDGE_TEXT_ONLY ?? "1",
  };
}

/**
 * The Worker trusts `cf-connecting-ip` because Cloudflare overwrites it. On
 * Vercel nothing does, so a client-supplied value (or a forged front-door
 * header) is dropped, and the address Vercel's edge sets in `x-real-ip` is
 * handed to the BFF under the name it already reads.
 */
function requestForBff(request) {
  const headers = new Headers(request.headers);
  const clientIp = parseSingleIp(headers.get("x-real-ip")) ?? parseSingleIp(headers.get("x-forwarded-for")?.split(",")[0]);
  headers.delete(ORIGIN_AUTH_HEADER);
  headers.delete(CLIENT_IP_HEADER);
  headers.delete("cf-connecting-ip");
  if (clientIp) headers.set("cf-connecting-ip", clientIp);
  const hasBody = request.method !== "GET" && request.method !== "HEAD" && request.body;
  return {
    clientIp,
    request: new Request(request.url, { method: request.method, headers, redirect: "manual", ...(hasBody ? { body: request.body, duplex: "half" } : {}) }),
  };
}

/**
 * Build the runtime from already-open bindings. `env` must already carry `DB`
 * and `AUTOMATION_QUEUE` (see `vercelBffEnv`).
 */
export function createVercelRuntime({ env, requestHandler, upstreamFetch, gatewayToken = null, log = console.error, now = Date.now, waitUntil, alert } = {}) {
  if (!env) throw new Error("VERCEL_ENV_REQUIRED");
  if (typeof env.AUTOMATION_QUEUE?.send !== "function") throw new Error("AUTOMATION_QUEUE_BINDING_REQUIRED");
  const config = configFromEnv(env);
  const api = requestHandler ?? createBffRequestHandler({ env, config, upstreamFetch, gatewayToken, bufferedResponse: true });
  const host = new URL(config.allowedOrigins[0]).host;
  const deadLetterTopic = `${env.AUTOMATION_QUEUE.topic ?? DEFAULT_AUTOMATION_TOPIC}-failed`;
  // Failures nobody is watching (a cron run that threw, a message out of retries)
  // also raise one deduplicated alert; see automation-alert.mjs.
  const raiseAlert = alert ?? createAutomationAlert({ env, log, now });

  async function fetch(incoming, { waitUntil: lifetime = waitUntil } = {}) {
    let url;
    try { url = new URL(incoming.url); } catch { return new Response(null, { status: 400 }); }
    // Preview and `*.vercel.app` hosts are foreign hosts: the BFF authorizes
    // on the canonical origin only, as on every other runtime.
    if (url.host !== host) return new Response(null, { status: 421 });
    if (!isApplicationRequestPath(url.pathname)) {
      return new Response(null, { status: 404, headers: { "cache-control": "no-store", "strict-transport-security": HSTS_MAX_AGE } });
    }
    try {
      const { request, clientIp } = requestForBff(incoming);
      const operation = runNodeHandler(api, request, { remoteAddress: clientIp ?? undefined, waitUntil: lifetime });
      // As on the Worker: a client disconnect must not cancel durable I/O
      // another request may be awaiting; the response still awaits it all.
      lifetime?.(operation.catch(() => {}));
      const response = await operation;
      const headers = new Headers(response.headers);
      headers.set("strict-transport-security", HSTS_MAX_AGE);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    } catch {
      log(JSON.stringify({ event: "request_failed" }));
      return new Response(INTERNAL_ERROR_BODY, { status: 500, headers: jsonHeaders() });
    }
  }

  async function cron(request) {
    const refused = await refuseUnauthorizedCron(request, env.CRON_SECRET, log);
    if (refused) return refused;
    if (typeof api.automation?.scheduled !== "function") throw new Error("AUTOMATION_SCHEDULE_HANDLER_UNAVAILABLE");
    // Cloudflare hands `scheduled()` the slot's own time, not the moment the
    // isolate woke. Schedule keys (`ulo-reply:<bucket>`, the 08:00/20:00 slots)
    // derive from it, so a late or retried invocation lands in the same slot.
    const scheduledTime = Math.floor(now() / CRON_INTERVAL_MS) * CRON_INTERVAL_MS;
    try {
      await api.automation.scheduled({ scheduledTime, cron: "*/15 * * * *" });
      return new Response(JSON.stringify({ ok: true, scheduledTime }), { status: 200, headers: jsonHeaders() });
    } catch (error) {
      const code = codeOf(error, "AUTOMATION_CRON_FAILED");
      log(JSON.stringify({ event: "automation_cron_failed", code }));
      await raiseAlert({ kind: "cron_failed", code });
      return new Response(JSON.stringify({ error: { code: "AUTOMATION_CRON_FAILED" } }), { status: 500, headers: jsonHeaders() });
    }
  }

  function key(prefix, id) {
    if (typeof id !== "string" || !id) return undefined;
    const value = prefix + id;
    return value.length <= 256 && /^[A-Za-z0-9:_.-]+$/.test(value) ? value : prefix + createHash("sha256").update(id).digest("hex");
  }

  async function deadLetter(workId, deliveryCount, metadata) {
    if (!workId.startsWith("work-license-pass-ready-") && !workId.startsWith("work-community-")) {
      try { await api.automation?.markDeadLettered?.(workId); }
      catch (error) { log(JSON.stringify({ event: "automation_queue_source_mark_failed", code: codeOf(error, "SOURCE_MARK_FAILED") })); }
    }
    try {
      if (typeof env.AUTOMATION_QUEUE.deadLetter !== "function") throw new Error("DLQ_UNAVAILABLE");
      const idempotencyKey = key("dlq:", metadata.messageId);
      await env.AUTOMATION_QUEUE.deadLetter(deadLetterTopic, { workId, deliveryCount, failedAt: new Date(now()).toISOString() }, { retentionSeconds: DEAD_LETTER_RETENTION_SECONDS, ...(idempotencyKey ? { idempotencyKey } : {}) });
      log(JSON.stringify({ event: "automation_queue_dead_lettered", topic: deadLetterTopic }));
      await raiseAlert({ kind: "queue_dead_lettered", code: workId.startsWith("work-license-pass-ready-") ? "LICENSE_PASS_READY" : workId.startsWith("work-community-") ? "COMMUNITY" : "REWARD_OR_TRIAGE" });
      return true;
    } catch (error) {
      const code = codeOf(error, "AUTOMATION_DEAD_LETTER_FAILED");
      log(JSON.stringify({ event: "automation_queue_dead_letter_failed", deliveryCount, code }));
      await raiseAlert({ kind: "queue_dead_letter_failed", code });
      return false;
    }
  }

  async function consume(payload, metadata = {}, { deadlineAt } = {}) {
    const started = now();
    const workId = payload?.workId;
    const deliveryCount = Number.isSafeInteger(metadata.deliveryCount) ? metadata.deliveryCount : 1;
    if (!Number.isSafeInteger(metadata.deliveryCount)) log(JSON.stringify({ event: "automation_queue_delivery_count_missing" }));
    const valid = typeof workId === "string" && WORK_ID.test(workId);
    const kind = !valid ? "unknown" : workId.startsWith("work-license-pass-ready-") ? "license_pass_ready" : workId.startsWith("work-community-delivery-") ? "community_delivery" : workId.startsWith("work-community-") ? "community" : "reward_or_triage";
    const corr = valid ? createHash("sha256").update(workId).digest("hex").slice(0, 12) : null;
    const facts = { kind, corr, deliveryCount, ...(env.VERCEL_DEPLOYMENT_ID ? { deploymentId: env.VERCEL_DEPLOYMENT_ID } : {}) };
    log(JSON.stringify({ event: "automation_queue_start", ...facts }));
    let outcome = "done";
    try {
      if (!valid) { outcome = "invalid"; log(JSON.stringify({ event: "automation_queue_message_invalid" })); return; }
      if (typeof api.automation?.process !== "function") throw new Error("AUTOMATION_QUEUE_HANDLER_UNAVAILABLE");
      if (deliveryCount > MAX_DELIVERIES) {
        const published = await deadLetter(workId, deliveryCount, metadata);
        outcome = published ? "dead_lettered" : "dead_letter_failed";
        if (!published && deliveryCount === MAX_DELIVERIES + 1) throw new AutomationQueueRetry(300);
        return;
      }
      let retryAfter;
      try {
        const signal = Number.isFinite(deadlineAt) ? AbortSignal.timeout(Math.max(0, deadlineAt - now())) : undefined;
        const result = await api.automation.process(workId, { deadlineAt, signal });
        if (result.state === "retry") retryAfter = boundedDelay(result.delaySeconds, { min: 1, max: 3600, fallback: 60 });
        else if (result.state === "rescheduled") {
          const nextId = typeof result.workId === "string" ? result.workId : workId;
          if (!WORK_ID.test(nextId)) throw new Error("AUTOMATION_QUEUE_MESSAGE_INVALID");
          const delay = Number.isSafeInteger(result.delaySeconds) ? Math.max(0, Math.min(3600, result.delaySeconds)) : 0;
          const idempotencyKey = key("cont:", metadata.messageId);
          await env.AUTOMATION_QUEUE.send({ workId: nextId }, { delaySeconds: delay, ...(idempotencyKey ? { idempotencyKey } : {}) });
          outcome = "rescheduled"; return;
        } else if (result.state === "busy") retryAfter = 30;
        else if (result.state === "failed") retryAfter = 3600;
        else { outcome = result.state ?? "done"; return; }
      } catch (error) {
        const code = codeOf(error, "AUTOMATION_QUEUE_PROCESS_FAILED");
        if (code === "PROVIDER_SESSION_RECONNECT_REQUIRED") { log(JSON.stringify({ event: "automation_queue_paused_reconnect", code })); outcome = "paused"; return; }
        log(JSON.stringify({ event: "automation_queue_process_failed", code }));
        retryAfter = 60;
      }
      if (deliveryCount >= MAX_DELIVERIES) { await deadLetter(workId, deliveryCount, metadata); outcome = "dead_lettered"; return; }
      outcome = "retry"; throw new AutomationQueueRetry(retryAfter);
    } finally { log(JSON.stringify({ event: "automation_queue_outcome", ...facts, outcome, ms: Math.max(0, now() - started) })); }
  }

  return Object.freeze({ config, host, fetch, cron, consume, agentGateway: api.agentGateway ?? null });
}

/**
 * Open the bindings from the process environment and build the runtime.
 *
 *   TURSO_DATABASE_URL, TURSO_AUTH_TOKEN   libSQL database (local `file:` URLs need no token)
 *   NODEHUB_AUTOMATION_TOPIC               Vercel Queues topic (default `nodehub-automation`)
 *
 * `queueClient` is an `@vercel/queue` `QueueClient` (or anything with `send`).
 */
export async function createVercelRuntimeFromEnv({ processEnv = process.env, queueClient, openDatabase = openLibsqlD1, ...options } = {}) {
  if (!queueClient || typeof queueClient.send !== "function") throw new Error("VERCEL_QUEUE_CLIENT_REQUIRED");
  const db = await openDatabase({ url: processEnv.TURSO_DATABASE_URL, authToken: processEnv.TURSO_AUTH_TOKEN });
  const producer = createVercelQueueProducer({ send: queueClient.send, topic: processEnv.NODEHUB_AUTOMATION_TOPIC || DEFAULT_AUTOMATION_TOPIC });
  const queue = Object.freeze({ ...producer, send: producer.send, deadLetter: (topic, payload, sendOptions) => queueClient.send(topic, payload, sendOptions) });
  return createVercelRuntime({ env: vercelBffEnv(processEnv, { db, queue }), ...options });
}
