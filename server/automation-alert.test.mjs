import assert from "node:assert/strict";
import test from "node:test";
import { createAutomationAlert } from "./automation-alert.mjs";

const at = Date.parse("2026-11-26T19:00:00.000Z");

function harness(env = {}, { status = 200 } = {}) {
  const logs = [];
  const calls = [];
  let time = at;
  const alert = createAutomationAlert({
    env,
    log: line => logs.push(JSON.parse(line)),
    now: () => time,
    fetchImpl: async (url, init) => { calls.push({ url, init }); return new Response(null, { status }); },
  });
  return { alert, logs, calls, advance: ms => { time += ms; } };
}

test("an alert is a structured log line and sends nothing without a webhook", async () => {
  const h = harness();
  assert.equal(await h.alert({ kind: "cron_failed", code: "BLOCKED" }), true);
  assert.deepEqual(h.logs, [{ event: "nodehub_automation_alert", kind: "cron_failed", code: "BLOCKED", created_at: "2026-11-26T19:00:00.000Z", suppressed_since_last: 0, source: "nodehub" }]);
  assert.equal(h.calls.length, 0);
});

test("the same failure alerts once an hour and counts what it held back", async () => {
  const h = harness();
  await h.alert({ kind: "cron_failed", code: "BLOCKED" });
  for (let i = 0; i < 3; i += 1) { h.advance(15 * 60_000 - 1); assert.equal(await h.alert({ kind: "cron_failed", code: "BLOCKED" }), false); }
  assert.equal(await h.alert({ kind: "queue_dead_lettered", code: "COMMUNITY" }), true, "another kind or code is its own alert");
  h.advance(15 * 60_000 + 3);
  assert.equal(await h.alert({ kind: "cron_failed", code: "BLOCKED" }), true);
  assert.deepEqual(h.logs.filter(x => x.kind === "cron_failed").map(x => x.suppressed_since_last), [0, 3]);
});

test("unknown kinds are ignored and unsafe codes are replaced", async () => {
  const h = harness();
  assert.equal(await h.alert({ kind: "anything", code: "BLOCKED" }), false);
  await h.alert({ kind: "cron_failed", code: "token=abc secret" });
  assert.equal(h.logs.length, 1);
  assert.equal(h.logs[0].code, "UNKNOWN");
});

test("a configured https webhook gets the same body, with the key as a bearer token", async () => {
  const h = harness({ NODEHUB_AUTOMATION_ALERT_WEBHOOK_URL: " https://alerts.example.invalid/hook ", NODEHUB_AUTOMATION_ALERT_WEBHOOK_KEY: "k1" });
  await h.alert({ kind: "queue_dead_lettered", code: "LICENSE_PASS_READY" });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, "https://alerts.example.invalid/hook");
  assert.equal(h.calls[0].init.method, "POST");
  assert.equal(h.calls[0].init.redirect, "manual");
  assert.equal(h.calls[0].init.headers.Authorization, "Bearer k1");
  assert.deepEqual(JSON.parse(h.calls[0].init.body), h.logs[0]);
});

test("a plain-http webhook is refused and a failing webhook never throws", async () => {
  const plain = harness({ NODEHUB_AUTOMATION_ALERT_WEBHOOK_URL: "http://alerts.example.invalid/hook" });
  await plain.alert({ kind: "cron_failed", code: "X" });
  assert.equal(plain.calls.length, 0);
  assert.ok(plain.logs.some(x => x.event === "automation_alert_webhook_invalid"));
  const down = harness({ NODEHUB_AUTOMATION_ALERT_WEBHOOK_URL: "https://alerts.example.invalid/hook" }, { status: 503 });
  assert.equal(await down.alert({ kind: "cron_failed", code: "X" }), true);
  assert.ok(down.logs.some(x => x.event === "automation_alert_webhook_failed" && x.status === 503));
  const throwing = createAutomationAlert({ env: { NODEHUB_AUTOMATION_ALERT_WEBHOOK_URL: "https://alerts.example.invalid/hook" }, log: () => {}, fetchImpl: async () => { throw new Error("down"); } });
  assert.equal(await throwing({ kind: "cron_failed", code: "X" }), false);
});
