import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { createBffServer } from "./bff.mjs";
import { demoAuthenticatedReadsFixture } from "./demo-fixture.mjs";

// A fixture session carries no billing tenant. Its runs must not resolve one:
// that answered 401 TENANT_SESSION_MISSING before any draft was prepared.
test("a fixture session can create a support run without a billing tenant", async (t) => {
  const record = demoAuthenticatedReadsFixture.messagingDetail.conversation;
  const original = structuredClone(record);
  const stamp = new Date().toISOString();
  record.messages = [{ id: "fixture-question", senderUserId: record.conversation.uloUserId, body: "I wanted to run my second license.", sentAt: stamp, readAt: null }];
  Object.assign(record, { hasMore: false, isArchived: false });
  demoAuthenticatedReadsFixture.supportConversationRecords = { [record.conversation.id]: record };
  t.after(() => { Object.assign(record, original); delete demoAuthenticatedReadsFixture.supportConversationRecords; });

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
