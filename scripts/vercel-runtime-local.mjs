#!/usr/bin/env node
/**
 * Run the Vercel Functions runtime locally against a file-based libSQL
 * database, with an in-process stand-in for Vercel Queues.
 *
 *   export TURSO_DATABASE_URL=file:./.data/nodehub-vercel.db NODEHUB_STORAGE_KEY=$(openssl rand -hex 32)
 *   npm run libsql:migrate -- --apply
 *   npm run dev:vercel
 *   npm run dev          # Vite proxies /api to 127.0.0.1:8787
 *
 * Loopback only. The queue stand-in delivers each message to `consume()` after
 * its delay (capped at 60 s locally) and applies the same retry directive and
 * delivery counting the Vercel route does; it is not durable. The cron route is
 * served at GET /__cron with the same bearer check (without CRON_SECRET set, a
 * random one is generated and printed; a CRON_SECRET from the environment is
 * never printed).
 *
 * Defaults: BFF_MODE=fixture, UNETWORK_ALLOWED_ORIGINS=http://localhost:5173.
 * Set BFF_MODE=live to use the provider, exactly as `npm run dev:bff:live`.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { automationQueueRetryDirective, createVercelRuntimeFromEnv } from "../server/runtime/vercel-runtime.mjs";

const HOST = "127.0.0.1";
const LOCAL_DELAY_CAP_MS = 60_000;

/** A non-durable, in-process queue with Vercel Queues' send/retry shape. */
export function createLocalQueue({ log = console.log } = {}) {
  let consume = null;
  const timers = new Set();
  const schedule = (ms, task) => { const timer = setTimeout(() => { timers.delete(timer); task(); }, Math.min(ms, LOCAL_DELAY_CAP_MS)); timers.add(timer); };
  const deliver = async (topic, payload, deliveryCount) => {
    if (!consume || topic.endsWith("-failed")) { log(`[queue] ${topic} ${JSON.stringify(payload)}`); return; }
    try {
      await consume(payload, { deliveryCount, topicName: topic, messageId: `local-${Date.now()}` });
    } catch (error) {
      const directive = automationQueueRetryDirective(error);
      log(`[queue] retry ${payload.workId} in ${directive.afterSeconds}s (delivery ${deliveryCount})`);
      schedule(directive.afterSeconds * 1000, () => deliver(topic, payload, deliveryCount + 1));
    }
  };
  return {
    attach(handler) { consume = handler; },
    async send(topic, payload, options = {}) {
      schedule((options.delaySeconds ?? 0) * 1000, () => deliver(topic, payload, 1));
      return { messageId: null };
    },
    close() { for (const timer of timers) clearTimeout(timer); timers.clear(); },
  };
}

async function main() {
  const url = process.env.TURSO_DATABASE_URL;
  if (!url || !url.startsWith("file:")) throw new Error("Set TURSO_DATABASE_URL to a file: URL (for example file:./.data/nodehub-vercel.db).");
  if (!/^[a-f0-9]{64}$/i.test(process.env.NODEHUB_STORAGE_KEY ?? "")) throw new Error("Set NODEHUB_STORAGE_KEY to 64 hex characters (for example: openssl rand -hex 32). Keep it with the database file; rows encrypted under it are unreadable without it.");
  const path = url.startsWith("file://") ? fileURLToPath(url) : url.slice("file:".length);
  mkdirSync(dirname(path), { recursive: true });
  const generatedSecret = process.env.CRON_SECRET ? null : randomBytes(24).toString("hex");
  const cronSecret = process.env.CRON_SECRET ?? generatedSecret;
  const processEnv = {
    BFF_MODE: "fixture",
    UNETWORK_ALLOWED_ORIGINS: "http://localhost:5173",
    ...process.env,
    CRON_SECRET: cronSecret,
  };
  const queue = createLocalQueue();
  const runtime = await createVercelRuntimeFromEnv({ processEnv, queueClient: queue });
  queue.attach(runtime.consume);

  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length && req.method !== "GET" && req.method !== "HEAD" ? Buffer.concat(chunks) : undefined;
      const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers, body });
      const response = req.url === "/__cron" ? await runtime.cron(request) : await runtime.fetch(request, { waitUntil: (promise) => promise.catch(() => {}) });
      const headers = {};
      for (const [name, value] of response.headers) if (name !== "set-cookie") headers[name] = value;
      const cookies = response.headers.getSetCookie();
      if (cookies.length) headers["set-cookie"] = cookies;
      res.writeHead(response.status, headers);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  const port = Number(process.env.PORT ?? 8787);
  server.listen(port, HOST, () => {
    console.log(`NodeHub Vercel runtime (local) on http://${HOST}:${port}, database ${url}`);
    // Only a secret generated here is printed; one from the environment never is.
    const shown = generatedSecret ?? "$CRON_SECRET";
    console.log(`Cron: curl -H "Authorization: Bearer ${shown}" http://${HOST}:${port}/__cron`);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => { console.error(`vercel-runtime-local failed: ${error?.message ?? error}`); process.exitCode = 1; });
}
