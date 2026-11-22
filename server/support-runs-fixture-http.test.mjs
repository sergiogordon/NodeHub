import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { createBffRequestHandler, createBffServer } from "./bff.mjs";
import { demoAuthenticatedReadsFixture } from "./demo-fixture.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

// Gives the demo conversation one fresh unanswered question, so a run can be created for it.
function answerableConversation(t) {
  const record = demoAuthenticatedReadsFixture.messagingDetail.conversation;
  const original = structuredClone(record);
  const stamp = new Date().toISOString();
  record.messages = [{ id: "fixture-question", senderUserId: record.conversation.uloUserId, body: "I wanted to run my second license.", sentAt: stamp, readAt: null }];
  Object.assign(record, { hasMore: false, isArchived: false });
  demoAuthenticatedReadsFixture.supportConversationRecords = { [record.conversation.id]: record };
  t.after(() => { Object.assign(record, original); delete demoAuthenticatedReadsFixture.supportConversationRecords; });
  return record;
}

// A fixture session carries no billing tenant. Its runs must not resolve one:
// that answered 401 TENANT_SESSION_MISSING before any draft was prepared.
test("a fixture session can create a support run without a billing tenant", async (t) => {
  const record = answerableConversation(t);

  // The route requires the server's own origin, so the port is known first.
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const upstream = [];
  const server = createBffServer({
    env: { SUPPORT_ASSIST_FIXTURE_RUNS: "1" },
    config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: [base] },
    upstreamFetch: async (...args) => { upstream.push(args[0]); throw new Error("unexpected upstream call"); },
  });
  await new Promise(resolve => server.listen(port, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch(`${base}/api/licenses/messaging/support-brain/runs`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ licenseId: record.conversation.licenseId, conversationId: record.conversation.id, idempotencyKey: "fixture-run-1", expectedLatestMessageId: "fixture-question" }),
  });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.notEqual(body.error?.code, "TENANT_SESSION_MISSING");
  assert.deepEqual(upstream, []);
});

// Live mode with durable storage and self-service drafting on, as in production.
// The demo visitor has no account, so the run must never reach the store.
test("a public demo visitor cannot save or read support runs", async (t) => {
  const { conversation } = answerableConversation(t);
  const origin = "https://localhost:5173";
  const route = "/api/licenses/messaging/support-brain/runs";
  for (const fixtureRuns of [undefined, "", "0", "true"]) {
    const db = createSqliteD1();
    t.after(() => db.close());
    db.exec(readMigrationSql());
    const upstream = [];
    const handler = createBffRequestHandler({
      env: {
        NODE_ENV: "development", DB: db, NODEHUB_STORAGE_KEY: "ab".repeat(32), SUPPORT_ASSIST_SELF_SERVICE: "1",
        ...(fixtureRuns === undefined ? {} : { SUPPORT_ASSIST_FIXTURE_RUNS: fixtureRuns }),
      },
      config: { mode: "live", publicDemoEnabled: true, allowedOrigins: [origin] },
      upstreamFetch: async (...args) => { upstream.push(args[0]); throw new Error("unexpected upstream call"); },
    });
    const call = async (path, { method = "GET", body, cookie } = {}) => runNodeHandler(handler, new Request(`${origin}${path}`, {
      method,
      headers: { host: "localhost:5173", origin, ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }));
    const cookie = (await call("/api/demo/session")).headers.get("set-cookie")?.split(";", 1)[0];
    assert.equal(cookie, "__Host-nodehub_demo=1");
    const refused = [
      await call(route, { method: "POST", cookie, body: { licenseId: conversation.licenseId, conversationId: conversation.id, idempotencyKey: "demo-run-1", expectedLatestMessageId: "fixture-question" } }),
      await call(`${route}/demo-run-1`, { cookie }),
      await call(`${route}/demo-run-1/feedback`, { method: "POST", cookie, body: { decision: "accepted" } }),
      await call(`${route}/demo-run-1/copied`, { method: "POST", cookie, body: {} }),
    ];
    for (const response of refused) {
      assert.equal(response.status, 503);
      assert.equal((await response.json()).error.code, "SUPPORT_ASSIST_DISABLED");
    }
    const { results } = await db.prepare("SELECT COUNT(*) AS runs FROM support_runs").all();
    assert.equal(results[0].runs, 0);
    assert.deepEqual(upstream, []);
  }
});
