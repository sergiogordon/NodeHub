import test from "node:test";
import assert from "node:assert/strict";
import { createSupportRun } from "../src/lib/bff-client.ts";

const input = { licenseId: "license-one", conversationId: "threadref-" + "a".repeat(40), expectedLatestMessageId: "latest-one", idempotencyKey: "request-one" };
const stamp = "2026-10-02T10:00:00Z";
const run = { runId: "run-one", scopeId: input.conversationId, conversationRef: input.conversationId, licenseId: input.licenseId, latestMessageId: "latest-one", unansweredMessageIds: ["latest-one"], availability: "generated", customerDraft: "Thanks for sharing the details.", historyPartial: false, reviewReasons: ["operator_review"], deliveryPermission: "copy_only", summary: "Draft ready", reason: null, approvedAt: null, copiedAt: null, verifiedSentAt: null, createdAt: stamp, updatedAt: stamp };
const response = data => async () => Response.json({ version: 1, ok: true, state: "ok", data });

test("client binds model draft to license, selected conversation and latest message without sending", async () => {
  let called;
  const result = await createSupportRun(input, undefined, async (url, options) => { called = { url, options }; return response(run)(); });
  assert.equal(result.runId, "run-one"); assert.match(called.url, /support-brain\/runs$/);
  assert.equal(called.options.credentials, "same-origin"); assert.equal(called.options.headers.authorization, undefined);
  assert.deepEqual(JSON.parse(called.options.body), input);
});

test("client rejects foreign, stale, malformed and contradictory model results", async () => {
  for (const changes of [{ licenseId: "foreign" }, { conversationRef: "other" }, { latestMessageId: "older" }, { customerDraft: "x".repeat(5001) }, { customerDraft: "bad\u0000text" }, { availability: "unavailable" }, { unansweredMessageIds: [4] }, { customerDraft: null }, { createdAt: "never" }]) {
    await assert.rejects(createSupportRun(input, undefined, response({ ...run, ...changes })), { code: "SUPPORT_RUN_RESULT_INVALID" });
  }
});

test("expired sessions and cancelled requests cannot become draft data", async () => {
  await assert.rejects(createSupportRun(input, undefined, async () => Response.json({ error: { code: "SIGN_IN_REQUIRED" } }, { status: 401 })), { code: "SIGN_IN_REQUIRED", status: 401 });
  const controller = new AbortController(); controller.abort(); let calls = 0;
  await assert.rejects(createSupportRun(input, controller.signal, async () => { calls++; return response(run)(); }));
  assert.equal(calls, 0);
});
