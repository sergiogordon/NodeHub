/**
 * The Vercel Functions runtime (`runtime/vercel-runtime.mjs`) and its entry
 * points (`vercel/entry.mjs`): request boundary, cron authorization, queue
 * consumer semantics (the Worker consumer's, line for line), the queue
 * producer, and a real sign-in through the BFF on libSQL.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { openLibsqlD1 } from "./storage/libsql-d1.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import {
  AutomationQueueRetry,
  DEFAULT_AUTOMATION_TOPIC,
  MAX_DELIVERIES,
  automationQueueRetryDirective,
  createVercelQueueProducer,
  createVercelRuntime,
  createVercelRuntimeFromEnv,
  refuseUnauthorizedCron,
  vercelBffEnv,
} from "./runtime/vercel-runtime.mjs";
import { createVercelEntryPoints } from "./vercel/entry.mjs";

const ORIGIN = "http://localhost:5173";
const CRON_SECRET = "s".repeat(40);
const STORAGE_KEY = "7d".repeat(32);

function fakeQueue() {
  const sent = [];
  const deadLetters = [];
  return {
    sent,
    deadLetters,
    binding: Object.freeze({
      topic: DEFAULT_AUTOMATION_TOPIC,
      async send(message, options) { sent.push({ message, options }); },
      async deadLetter(topic, payload, options) { deadLetters.push({ topic, payload, options }); },
    }),
  };
}

function stubApi({ handler, process, scheduled } = {}) {
  const api = handler ?? (async (req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end("{}"); });
  api.automation = { process: process ?? (async () => ({ state: "completed" })), scheduled: scheduled ?? (async () => ({})) };
  return api;
}

function runtimeWith({ api = stubApi(), queue = fakeQueue(), env = {}, logs = [], now } = {}) {
  const runtime = createVercelRuntime({
    env: { NODE_ENV: "development", BFF_MODE: "fixture", UNETWORK_ALLOWED_ORIGINS: ORIGIN, CRON_SECRET, AUTOMATION_QUEUE: queue.binding, ...env },
    requestHandler: api,
    log: (line) => logs.push(JSON.parse(line)),
    now,
  });
  return { runtime, queue, logs };
}

test("fetch: canonical host only, BFF paths only, HSTS on everything it answers", async () => {
  const { runtime } = runtimeWith();
  assert.equal((await runtime.fetch(new Request("https://nodehub-git-main.vercel.app/api/health"))).status, 421);
  const notApp = await runtime.fetch(new Request(`${ORIGIN}/assets/app.js`));
  assert.equal(notApp.status, 404);
  assert.equal(notApp.headers.get("strict-transport-security"), "max-age=31536000");
  const ok = await runtime.fetch(new Request(`${ORIGIN}/api/health`));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("strict-transport-security"), "max-age=31536000");
  assert.equal((await runtime.fetch(new Request(`${ORIGIN}/widget.js`))).status, 200);
});

test("fetch: a forged cf-connecting-ip or front-door header never reaches the BFF; Vercel's x-real-ip does", async () => {
  let seen;
  const api = stubApi({ handler: async (req, res) => { seen = { headers: req.headers, remote: req.socket.remoteAddress }; res.end(); } });
  const { runtime } = runtimeWith({ api });
  await runtime.fetch(new Request(`${ORIGIN}/api/health`, { headers: { "cf-connecting-ip": "6.6.6.6", "x-nodehub-origin-auth": "guess", "x-nodehub-client-ip": "6.6.6.6", "x-real-ip": "203.0.113.7" } }));
  assert.equal(seen.headers["cf-connecting-ip"], "203.0.113.7");
  assert.equal(seen.remote, "203.0.113.7");
  assert.equal(seen.headers["x-nodehub-origin-auth"], undefined);
  assert.equal(seen.headers["x-nodehub-client-ip"], undefined);
  await runtime.fetch(new Request(`${ORIGIN}/api/health`, { headers: { "cf-connecting-ip": "6.6.6.6", "x-real-ip": "not an ip, 1.2.3.4" } }));
  assert.equal(seen.headers["cf-connecting-ip"], undefined, "an unparseable address is dropped, not passed through");
});

test("fetch: request bodies pass through and waitUntil keeps the durable boundary alive", async () => {
  let body;
  const api = stubApi({ handler: async (req, res) => { const chunks = []; for await (const chunk of req) chunks.push(Buffer.from(chunk)); body = Buffer.concat(chunks).toString(); res.end("ok"); } });
  const { runtime } = runtimeWith({ api });
  const kept = [];
  const response = await runtime.fetch(new Request(`${ORIGIN}/api/x`, { method: "POST", body: JSON.stringify({ a: 1 }), headers: { "content-type": "application/json" } }), { waitUntil: (promise) => kept.push(promise) });
  assert.equal(await response.text(), "ok");
  assert.equal(body, '{"a":1}');
  assert.equal(kept.length, 1);
});

test("fetch: a handler failure is an opaque JSON 500, logged without detail", async () => {
  const api = stubApi({ handler: async () => { throw new Error("secret detail"); } });
  const { runtime, logs } = runtimeWith({ api });
  const response = await runtime.fetch(new Request(`${ORIGIN}/api/health`));
  assert.equal(response.status, 500);
  assert.equal(await response.text(), '{"error":{"code":"INTERNAL_SERVER_ERROR"}}');
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(logs, [{ event: "request_failed" }]);
});

test("cron: requires GET and the exact bearer secret, fails closed without one", async () => {
  const calls = [];
  const api = stubApi({ scheduled: async (controller) => { calls.push(controller); return {}; } });
  const at = Date.parse("2026-11-20T08:07:31.000Z");
  const { runtime, logs } = runtimeWith({ api, now: () => at });
  const cron = (headers = {}, method = "GET") => runtime.cron(new Request(`${ORIGIN}/api/vercel/cron/automation`, { method, headers }));
  assert.equal((await cron()).status, 401);
  assert.equal((await cron({ authorization: `Bearer ${CRON_SECRET.slice(1)}` })).status, 401);
  assert.equal((await cron({ authorization: CRON_SECRET })).status, 401);
  assert.equal((await cron({ authorization: `bearer ${CRON_SECRET}` })).status, 401);
  assert.equal((await cron({ authorization: `Bearer ${CRON_SECRET}` }, "POST")).status, 405);
  assert.deepEqual(calls, []);
  const ok = await cron({ authorization: `Bearer ${CRON_SECRET}` });
  assert.equal(ok.status, 200);
  // The slot's own time, like Cloudflare's controller.scheduledTime.
  assert.deepEqual(calls, [{ scheduledTime: Date.parse("2026-11-20T08:00:00.000Z"), cron: "*/15 * * * *" }]);
  assert.deepEqual(await ok.json(), { ok: true, scheduledTime: Date.parse("2026-11-20T08:00:00.000Z") });

  const unset = runtimeWith({ env: { CRON_SECRET: undefined } });
  const refused = await unset.runtime.cron(new Request(`${ORIGIN}/api/vercel/cron/automation`, { headers: { authorization: "Bearer undefined" } }));
  assert.equal(refused.status, 503);
  assert.deepEqual(unset.logs, [{ event: "automation_cron_secret_missing" }]);
  for (const secret of ["", undefined, null]) {
    assert.equal((await refuseUnauthorizedCron(new Request(ORIGIN, { headers: { authorization: "Bearer " } }), secret, () => {})).status, 503);
  }
  assert.equal(logs.length, 0);
});

test("cron: a failing schedule is a 500 with only the error code logged", async () => {
  const api = stubApi({ scheduled: async () => { throw Object.assign(new Error("database said: secret"), { code: "D1_UNAVAILABLE" }); } });
  const { runtime, logs } = runtimeWith({ api, now: () => Date.parse("2026-11-26T19:00:00.000Z") });
  const response = await runtime.cron(new Request(`${ORIGIN}/c`, { headers: { authorization: `Bearer ${CRON_SECRET}` } }));
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /secret/);
  // The failure also raises one alert line (no webhook is configured here).
  assert.deepEqual(logs, [
    { event: "automation_cron_failed", code: "D1_UNAVAILABLE" },
    { event: "nodehub_automation_alert", kind: "cron_failed", code: "D1_UNAVAILABLE", created_at: "2026-11-26T19:00:00.000Z", suppressed_since_last: 0, source: "nodehub" },
  ]);
  // A second failure in the same hour is not a second alert.
  await runtime.cron(new Request(`${ORIGIN}/c`, { headers: { authorization: `Bearer ${CRON_SECRET}` } }));
  assert.equal(logs.filter(x => x.event === "nodehub_automation_alert").length, 1);
  assert.doesNotMatch(JSON.stringify(logs), /secret/);
});

test("queue: invalid messages are acknowledged and logged, never processed", async () => {
  let processed = 0;
  const { runtime, logs } = runtimeWith({ api: stubApi({ process: async () => { processed += 1; return { state: "completed" }; } }) });
  for (const payload of [null, {}, { workId: 7 }, { workId: "work-short" }, { workId: "job-aaaaaaaaaaaa" }, { workId: "work-aaaa/../bbbbbbbb" }]) {
    await runtime.consume(payload, { deliveryCount: 1 });
  }
  assert.equal(processed, 0);
  assert.equal(logs.filter((line) => line.event === "automation_queue_message_invalid").length, 6);
});

test("queue: each process() outcome maps to the Worker consumer's disposition", async () => {
  const cases = [
    [{ state: "completed" }, null],
    [{ state: "skipped" }, null],
    [{ state: "paused" }, null],
    [{ state: "retry", delaySeconds: 120 }, 120],
    [{ state: "retry", delaySeconds: 0 }, 1],
    [{ state: "retry", delaySeconds: 99_999 }, 3600],
    [{ state: "retry" }, 60],
    [{ state: "busy" }, 30],
    [{ state: "failed" }, 3600],
  ];
  for (const [result, delay] of cases) {
    const { runtime } = runtimeWith({ api: stubApi({ process: async () => result }) });
    const consumed = runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: 1 });
    if (delay === null) await consumed;
    else await assert.rejects(consumed, (error) => error instanceof AutomationQueueRetry && error.delaySeconds === delay, JSON.stringify(result));
  }
});

test("queue: a reschedule is a delayed send of the next work id, then an acknowledgement", async () => {
  const { runtime, queue } = runtimeWith({ api: stubApi({ process: async () => ({ state: "rescheduled", workId: "work-next-12345678", delaySeconds: 900 }) }) });
  await runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: 3 });
  assert.deepEqual(queue.sent, [{ message: { workId: "work-next-12345678" }, options: { delaySeconds: 900 } }]);

  const same = runtimeWith({ api: stubApi({ process: async () => ({ state: "rescheduled", delaySeconds: 99_999 }) }) });
  await same.runtime.consume({ workId: "work-abcdefgh-1234" });
  assert.deepEqual(same.queue.sent, [{ message: { workId: "work-abcdefgh-1234" }, options: { delaySeconds: 3600 } }]);

  const bad = runtimeWith({ api: stubApi({ process: async () => ({ state: "rescheduled", workId: "../x" }) }) });
  await assert.rejects(bad.runtime.consume({ workId: "work-abcdefgh-1234" }), (error) => error.delaySeconds === 60);
  assert.deepEqual(bad.queue.sent, []);
  assert.deepEqual(bad.logs.filter(x => x.event === "automation_queue_process_failed"), [{ event: "automation_queue_process_failed", code: "AUTOMATION_QUEUE_PROCESS_FAILED" }]);
});

test("queue: a provider reconnect requirement pauses (acknowledges); any other throw retries in 60 s", async () => {
  const reconnect = runtimeWith({ api: stubApi({ process: async () => { throw Object.assign(new Error("x"), { code: "PROVIDER_SESSION_RECONNECT_REQUIRED" }); } }) });
  await reconnect.runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: 1 });
  assert.deepEqual(reconnect.logs.filter(x => x.event === "automation_queue_paused_reconnect"), [{ event: "automation_queue_paused_reconnect", code: "PROVIDER_SESSION_RECONNECT_REQUIRED" }]);

  const failing = runtimeWith({ api: stubApi({ process: async () => { throw Object.assign(new Error("x"), { code: "not a safe code!" }); } }) });
  await assert.rejects(failing.runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: 1 }), (error) => error.delaySeconds === 60);
  assert.deepEqual(failing.logs.filter(x => x.event === "automation_queue_process_failed"), [{ event: "automation_queue_process_failed", code: "AUTOMATION_QUEUE_PROCESS_FAILED" }]);
});

test("queue: after max_retries (8) the message is dead-lettered and acknowledged, as Cloudflare's DLQ does", async () => {
  assert.equal(MAX_DELIVERIES, 9);
  const at = Date.parse("2026-11-20T12:00:00.000Z");
  const { runtime, queue, logs } = runtimeWith({ api: stubApi({ process: async () => ({ state: "busy" }) }), now: () => at });
  await assert.rejects(runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: MAX_DELIVERIES - 1 }), AutomationQueueRetry);
  assert.deepEqual(queue.deadLetters, []);
  await runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: MAX_DELIVERIES });
  assert.deepEqual(queue.deadLetters, [{
    topic: `${DEFAULT_AUTOMATION_TOPIC}-failed`,
    payload: { workId: "work-abcdefgh-1234", deliveryCount: MAX_DELIVERIES, failedAt: "2026-11-20T12:00:00.000Z" },
    options: { retentionSeconds: 604800 },
  }]);
  assert.deepEqual(logs.filter(x => x.event === "automation_queue_dead_lettered"), [{ event: "automation_queue_dead_lettered", topic: `${DEFAULT_AUTOMATION_TOPIC}-failed` }]);
  assert.deepEqual(logs.filter(x => x.event === "nodehub_automation_alert").map(({ kind, code }) => ({ kind, code })), [{ kind: "queue_dead_lettered", code: "REWARD_OR_TRIAGE" }]);
  // A failing dead-letter write still acknowledges; the log is the record.
  const broken = fakeQueue();
  const brokenBinding = { ...broken.binding, deadLetter: async () => { throw Object.assign(new Error("down"), { code: "VQS_DOWN" }); } };
  const second = runtimeWith({ api: stubApi({ process: async () => ({ state: "failed" }) }), queue: { ...broken, binding: brokenBinding } });
  await second.runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: 12 });
  assert.deepEqual(second.logs.filter(x => x.event === "automation_queue_dead_letter_failed"), [{ event: "automation_queue_dead_letter_failed", deliveryCount: 12, code: "VQS_DOWN" }]);
});

test("queue: the retry directive honours our delay and backs off 60 s on anything else", () => {
  assert.deepEqual(automationQueueRetryDirective(new AutomationQueueRetry(30)), { afterSeconds: 30 });
  assert.deepEqual(automationQueueRetryDirective(new Error("boom")), { afterSeconds: 60 });
});

test("producer: the Cloudflare binding's send(message, { delaySeconds }) over Vercel Queues", async () => {
  const calls = [];
  const producer = createVercelQueueProducer({ send: async (...args) => { calls.push(args); return { messageId: "m" }; } });
  await producer.send({ workId: "work-abcdefgh-1234" });
  await producer.send({ workId: "work-abcdefgh-1234", extra: "dropped" }, { delaySeconds: 0 });
  await producer.send({ workId: "work-abcdefgh-1234" }, { delaySeconds: 900 });
  assert.deepEqual(calls, [
    ["nodehub-automation", { workId: "work-abcdefgh-1234" }, undefined],
    ["nodehub-automation", { workId: "work-abcdefgh-1234" }, undefined],
    ["nodehub-automation", { workId: "work-abcdefgh-1234" }, { delaySeconds: 900 }],
  ]);
  await assert.rejects(producer.send({ workId: "nope" }), /AUTOMATION_QUEUE_MESSAGE_INVALID/);
  await assert.rejects(producer.send(null), /AUTOMATION_QUEUE_MESSAGE_INVALID/);
  for (const delaySeconds of [-1, 1.5, 43_201, "60"]) await assert.rejects(producer.send({ workId: "work-abcdefgh-1234" }, { delaySeconds }), /AUTOMATION_QUEUE_DELAY_INVALID/);
  assert.throws(() => createVercelQueueProducer({ send: async () => {}, topic: "bad topic" }), /TOPIC_INVALID/);
  assert.throws(() => createVercelQueueProducer({}), /SEND_REQUIRED/);
});

test("the BFF environment keeps knowledge imports text-only unless explicitly opted out", () => {
  const db = {};
  const queue = {};
  assert.equal(vercelBffEnv({}, { db, queue }).SUPPORT_KNOWLEDGE_TEXT_ONLY, "1");
  assert.equal(vercelBffEnv({ SUPPORT_KNOWLEDGE_TEXT_ONLY: "0" }, { db, queue }).SUPPORT_KNOWLEDGE_TEXT_ONLY, "0");
  const env = vercelBffEnv({ A: "b" }, { db, queue });
  assert.equal(env.DB, db);
  assert.equal(env.AUTOMATION_QUEUE, queue);
  assert.equal(env.A, "b");
});

test("entry points: cron is refused before the runtime (and database) is built", async () => {
  let built = 0;
  const entries = createVercelEntryPoints({
    processEnv: { CRON_SECRET },
    queueClient: { send: async () => {}, handleCallback: (handler) => handler },
    createRuntime: async () => { built += 1; return { cron: async () => new Response("ran") }; },
    log: () => {},
  });
  assert.equal((await entries.cron(new Request(`${ORIGIN}/c`))).status, 401);
  assert.equal((await entries.cron(new Request(`${ORIGIN}/c`, { headers: { authorization: "Bearer wrong" } }))).status, 401);
  assert.equal(built, 0);
  assert.equal(await (await entries.cron(new Request(`${ORIGIN}/c`, { headers: { authorization: `Bearer ${CRON_SECRET}` } }))).text(), "ran");
  assert.equal(built, 1);
});

test("entry points: a configuration failure is an opaque 500 and is retried on the next request", async () => {
  let attempts = 0;
  const logs = [];
  const entries = createVercelEntryPoints({
    processEnv: {},
    queueClient: { send: async () => {}, handleCallback: (handler) => handler },
    createRuntime: async () => { attempts += 1; if (attempts === 1) throw new Error("LIBSQL_AUTH_TOKEN_REQUIRED"); return { fetch: async () => new Response("up") }; },
    log: (line) => logs.push(JSON.parse(line)),
  });
  const failed = await entries.bff(new Request(`${ORIGIN}/api/health`));
  assert.equal(failed.status, 500);
  assert.equal(await failed.text(), '{"error":{"code":"INTERNAL_SERVER_ERROR"}}');
  assert.deepEqual(logs, [{ event: "vercel_runtime_configuration_failed", message: "LIBSQL_AUTH_TOKEN_REQUIRED" }]);
  assert.equal(await (await entries.bff(new Request(`${ORIGIN}/api/health`))).text(), "up");
  assert.equal(attempts, 2);
});

test("entry points: the queue route is handleCallback(consume) with our retry directive and lease", async () => {
  let registered;
  const consumed = [];
  const entries = createVercelEntryPoints({
    processEnv: {},
    queueClient: { send: async () => {}, handleCallback: (handler, options) => { registered = { handler, options }; return async () => new Response(null, { status: 204 }); } },
    createRuntime: async () => ({ consume: async (payload, metadata) => { consumed.push({ payload, metadata }); } }),
    log: () => {},
  });
  assert.equal(typeof entries.queue, "function");
  assert.equal(registered.options.retry, automationQueueRetryDirective);
  assert.equal(registered.options.visibilityTimeoutSeconds, 300);
  await registered.handler({ workId: "work-abcdefgh-1234" }, { deliveryCount: 2 });
  assert.deepEqual(consumed, [{ payload: { workId: "work-abcdefgh-1234" }, metadata: { deliveryCount: 2 } }]);
});

test("createVercelRuntimeFromEnv wires libSQL and the producer; the producer's dead letters go to <topic>-failed", async (t) => {
  const sent = [];
  let opened;
  const runtime = await createVercelRuntimeFromEnv({
    processEnv: { NODE_ENV: "development", BFF_MODE: "fixture", UNETWORK_ALLOWED_ORIGINS: ORIGIN, CRON_SECRET, TURSO_DATABASE_URL: ":memory:", NODEHUB_AUTOMATION_TOPIC: "nodehub-automation-test" },
    queueClient: { send: async (...args) => { sent.push(args); } },
    openDatabase: async (options) => { opened = options; const db = await openLibsqlD1(options); t.after(() => db.close()); return db; },
    requestHandler: stubApi({ process: async () => ({ state: "rescheduled", delaySeconds: 60 }) }),
    log: () => {},
  });
  assert.deepEqual(opened, { url: ":memory:", authToken: undefined });
  await runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: 1 });
  assert.deepEqual(sent, [["nodehub-automation-test", { workId: "work-abcdefgh-1234" }, { delaySeconds: 60 }]]);
  await assert.rejects(createVercelRuntimeFromEnv({ processEnv: {} }), /VERCEL_QUEUE_CLIENT_REQUIRED/);
});

test("the vercel-functions production shape boots the real BFF: config assertion passes with libSQL + queue", async (t) => {
  const db = await openLibsqlD1({ url: ":memory:" });
  t.after(() => db.close());
  await db.exec(readMigrationSql());
  const processEnv = {
    NODE_ENV: "production",
    BFF_MODE: "live",
    NODEHUB_DEPLOYMENT: "vercel-functions",
    UNETWORK_ALLOWED_ORIGINS: "https://manage.nodehub.example",
    TURSO_DATABASE_URL: "libsql://nodehub-example.turso.io",
    TURSO_AUTH_TOKEN: "synthetic-libsql-token",
    NODEHUB_STORAGE_KEY: STORAGE_KEY,
    CRON_SECRET,
  };
  const runtime = await createVercelRuntimeFromEnv({ processEnv, queueClient: { send: async () => {} }, openDatabase: async () => db, log: () => {} });
  assert.equal(runtime.host, "manage.nodehub.example");
  const health = await runtime.fetch(new Request("https://manage.nodehub.example/api/health"));
  assert.equal(health.status, 200);
  // The same environment without the queue or cron secret does not boot.
  await assert.rejects(createVercelRuntimeFromEnv({ processEnv: { ...processEnv, CRON_SECRET: "short" }, queueClient: { send: async () => {} }, openDatabase: async () => db, log: () => {} }), /PRODUCTION_CRON_SECRET_REQUIRED/);
  await assert.rejects(createVercelRuntimeFromEnv({ processEnv: { ...processEnv, TURSO_DATABASE_URL: "file:/tmp/x.db" }, queueClient: { send: async () => {} }, openDatabase: async () => db, log: () => {} }), /PRODUCTION_LIBSQL_URL_REQUIRED/);
});

// Production holds the rotated key alone. Each optional feature builds itself at
// startup, so one that cannot read a key shape takes every route down with it.
const KEY_SHAPES = {
  "the rotated key alone, as in production": { NODEHUB_STORAGE_KEY_NEXT: "9c".repeat(32) },
  "both keys, during a rotation": { NODEHUB_STORAGE_KEY: STORAGE_KEY, NODEHUB_STORAGE_KEY_NEXT: "9c".repeat(32) },
  "one original key": { NODEHUB_STORAGE_KEY: STORAGE_KEY },
};
const TENANT = `acct_${"t".repeat(32)}`;
const SWITCHES = {
  NODEHUB_REVIEWED_MESSAGING: "1", NODEHUB_ACCOUNT_SETTINGS_ENABLED: "1", NODEHUB_PUBLIC_DEMO: "1", SUPPORT_ASSIST_SELF_SERVICE: "1", SUPPORT_KNOWLEDGE_TEXT_ONLY: "1",
  NODEHUB_ULO_REPLY_AUTOMATION: "1", NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: TENANT, NODEHUB_GROK_BROADCASTS: "1", NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT, NODEHUB_GROK_LEASE_EXTEND: "1",
  NODEHUB_GROK_BOT_HMAC_SECRET: "g".repeat(48), CCV_NODEHUB_CLAIM_STATUS_SECRET: "h".repeat(48), UNETWORK_LIVE_MUTATIONS: "1",
  NODEHUB_AGENT_ENABLED: "1", NODEHUB_AGENT_WRITES: "1", NODEHUB_AGENT_TENANT_IDS: TENANT, NODEHUB_AGENT_URL: "https://agent.nodehub.example",
  NODEHUB_AGENT_OIDC_TEAM: "team-slug", NODEHUB_AGENT_OIDC_TEAM_ID: "team_abcdefgh1234", NODEHUB_AGENT_PROJECT_ID: "prj_abcdefgh1234", NODEHUB_AGENT_PROJECT_NAME: "agent",
};
const OPTIONAL = { "switched off": {}, "switched on": { NODEHUB_AGENT_LEASE_REVIEW: "1", NODEHUB_AGENT_LEASE_REVOKE: "1", NODEHUB_DRAFTS_GATEWAY_ENABLED: "1", NODEHUB_DRAFTS_GATEWAY_TENANT_IDS: TENANT, GROK_STALE_REVOKE_EXECUTE_ENABLED: "1" } };
for (const [shape, keys] of Object.entries(KEY_SHAPES)) for (const [label, optional] of Object.entries(OPTIONAL)) {
  test(`production's switches boot and answer with ${shape}, unreleased features ${label}`, async (t) => {
    const db = await openLibsqlD1({ url: ":memory:" });
    t.after(() => db.close());
    await db.exec(readMigrationSql());
    const origin = "https://manage.nodehub.example";
    const runtime = await createVercelRuntimeFromEnv({
      processEnv: { NODE_ENV: "production", BFF_MODE: "live", NODEHUB_DEPLOYMENT: "vercel-functions", UNETWORK_ALLOWED_ORIGINS: origin, TURSO_DATABASE_URL: "libsql://nodehub-example.turso.io", TURSO_AUTH_TOKEN: "synthetic-libsql-token", CRON_SECRET, ...keys, ...SWITCHES, ...optional },
      queueClient: { send: async () => {} }, openDatabase: async () => db, log: () => {},
    });
    assert.notEqual(runtime.agentGateway, null);
    for (const [path, status] of [["/api/health", 200], ["/api/account/status", 401], ["/api/agent/status", 200], [`/api/agent/lease-reviews/${"a".repeat(32)}`, 401]]) {
      assert.equal((await runtime.fetch(new Request(origin + path, { headers: { origin } }))).status, status, path);
    }
  });
}

test("a real wallet sign-in through the Vercel runtime persists to libSQL and survives a fresh runtime", async (t) => {
  const db = await openLibsqlD1({ url: ":memory:" });
  t.after(() => db.close());
  await db.exec(readMigrationSql());
  const account = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);
  const subject = "subject-vercel";
  const upstreamFetch = async (url) => {
    const parsed = new URL(url);
    const identity = `web3:ethereum:${account.address.toLowerCase()}`;
    if (parsed.searchParams.get("grant_type")) return Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600, token_type: "bearer", user: { id: subject } });
    if (parsed.pathname.endsWith("/user")) return Response.json({ id: subject, identities: [{ id: identity, provider: "web3", user_id: subject, identity_data: { sub: identity } }], user: { id: subject } });
    throw new Error(`unexpected upstream call: ${url}`);
  };
  const processEnv = { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: ORIGIN, NODEHUB_STORAGE_KEY: STORAGE_KEY, CRON_SECRET, TURSO_DATABASE_URL: ":memory:" };
  const build = () => createVercelRuntimeFromEnv({ processEnv, queueClient: { send: async () => {} }, openDatabase: async () => db, upstreamFetch, log: () => {} });
  const runtime = await build();
  const challenge = await runtime.fetch(new Request(`${ORIGIN}/api/auth/challenge`, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ address: account.address, chainId: 8453 }),
  }));
  assert.equal(challenge.status, 200);
  const { message } = await challenge.json();
  const verified = await runtime.fetch(new Request(`${ORIGIN}/api/auth/verify`, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", cookie: challenge.headers.getSetCookie()[0].split(";")[0] },
    body: JSON.stringify({ message, signature: await account.signMessage({ message }) }),
  }));
  assert.equal(verified.status, 200);
  const cookie = verified.headers.getSetCookie()[0];
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM accounts").first()).n, 1);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sessions").first()).n, 1);
  // A new Function instance over the same database still knows the session.
  const fresh = await build();
  const session = await fresh.fetch(new Request(`${ORIGIN}/api/session`, { headers: { origin: ORIGIN, cookie: cookie.split(";")[0] } }));
  assert.equal(session.status, 200);
});

test("a lease review that cannot be built is left off and logged, and every other route still answers", async (t) => {
  const real = await openLibsqlD1({ url: ":memory:" });
  t.after(() => real.close());
  await real.exec(readMigrationSql());
  // The database refuses only the lease store, as a bug in building it would.
  const db = new Proxy(real, { get(target, name) {
    if (name === "prepare" && new Error().stack.includes("createAgentLeaseStore")) throw Object.assign(new TypeError("private detail"), { code: "ERR_INVALID_ARG_TYPE" });
    const value = Reflect.get(target, name, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const logged = [], original = console.error;
  console.error = line => logged.push(String(line));
  t.after(() => { console.error = original; });
  const origin = "https://manage.nodehub.example";
  const keys = KEY_SHAPES["the rotated key alone, as in production"], optional = OPTIONAL["switched on"];
  const runtime = await createVercelRuntimeFromEnv({ processEnv: { NODE_ENV: "production", BFF_MODE: "live", NODEHUB_DEPLOYMENT: "vercel-functions", UNETWORK_ALLOWED_ORIGINS: origin, TURSO_DATABASE_URL: "libsql://nodehub-example.turso.io", TURSO_AUTH_TOKEN: "synthetic-libsql-token", CRON_SECRET, ...keys, ...SWITCHES, ...optional }, queueClient: { send: async () => {} }, openDatabase: async () => db, log: () => {} });
  console.error = original;
  assert.notEqual(runtime.agentGateway, null);
  for (const [path, status] of [["/api/health", 200], ["/api/account/status", 401], ["/api/agent/status", 200], [`/api/agent/lease-reviews/${"a".repeat(32)}`, 401]]) {
    assert.equal((await runtime.fetch(new Request(origin + path, { headers: { origin } }))).status, status, path);
  }
  assert.deepEqual(logged.filter(line => line.includes("agent_lease")), ['{"event":"agent_lease_review_unavailable","code":"ERR_INVALID_ARG_TYPE"}']);
  assert.doesNotMatch(logged.join("\n"), /private detail/);
});

test("delivery 10 bypasses processing (bug: post-process cap skipped when the run is killed)", async () => {
  let calls = 0;
  const { runtime, queue } = runtimeWith({ api: stubApi({ process: async () => { calls++; return { state: "done" }; } }) });
  await runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: 10 });
  assert.equal(calls, 0);
  assert.equal(queue.deadLetters.length, 1);
});

test("DLQ failure retries delivery 10 and acknowledges later deliveries (bug: poison message loops or is lost at the platform cap)", async () => {
  const broken = fakeQueue();
  const queue = { ...broken, binding: { ...broken.binding, deadLetter: async () => { throw new Error("down"); } } };
  const { runtime, logs } = runtimeWith({ queue });
  await assert.rejects(runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: 10 }), error => error.delaySeconds === 300);
  await runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: 11 });
  assert.ok(logs.some(x => x.event === "automation_queue_dead_letter_failed" && x.deliveryCount === 11));
});

test("dead-letter redelivery reuses its key (bug: duplicate dead-letter records)", async () => {
  const { runtime, queue } = runtimeWith();
  for (let i = 0; i < 2; i++) await runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: 10, messageId: "message-1" });
  assert.deepEqual(queue.deadLetters.map(x => x.options.idempotencyKey), ["dlq:message-1", "dlq:message-1"]);
});

test("continuation redelivery reuses its key (bug: chain fork after a lost ack)", async () => {
  const { runtime, queue } = runtimeWith({ api: stubApi({ process: async () => ({ state: "rescheduled" }) }) });
  for (let i = 0; i < 2; i++) await runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: 1, messageId: "message-1" });
  assert.deepEqual(queue.sent.map(x => x.options.idempotencyKey), ["cont:message-1", "cont:message-1"]);
});

test("missing count is recorded (bug: silent cap bypass)", async () => {
  const { runtime, logs } = runtimeWith();
  await runtime.consume({ workId: "work-abcdefgh-1234" });
  assert.ok(logs.some(x => x.event === "automation_queue_delivery_count_missing"));
});

test("opaque continuation IDs are hashed (bug: an opaque message ID crashes the continuation send)", async () => {
  const { runtime, queue } = runtimeWith({ api: stubApi({ process: async () => ({ state: "rescheduled" }) }) });
  for (const messageId of ["a".repeat(257), "odd/id"]) await runtime.consume({ workId: "work-abcdefgh-1234" }, { deliveryCount: 1, messageId });
  assert.ok(queue.sent.every(x => /^cont:[a-f0-9]{64}$/.test(x.options.idempotencyKey)));
});
