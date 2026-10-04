import test from "node:test";
import assert from "node:assert/strict";
import { sendReviewedLicenseMessage } from "../src/lib/bff-client.ts";

const stamp = "2026-10-04T01:00:00Z";
const input = { licenseId: "synthetic-license", page: 1, body: "Edited exact reply", expectedDraftScope: "threadref-" + "a".repeat(40), expectedLatestMessageId: "latest-one" };
const run = { runId: "synthetic-run", scopeId: "threadref-" + "a".repeat(40), conversationRef: "threadref-" + "a".repeat(40), licenseId: input.licenseId, latestMessageId: "latest-one", unansweredMessageIds: ["latest-one"], availability: "generated", customerDraft: "Original draft", historyPartial: false, reviewReasons: ["operator_review", "provider_flag"], deliveryPermission: "manual_send", summary: "Ready", reason: null, decision: null, finalReply: null, approvedAt: null, copiedAt: null, verifiedSentAt: null, createdAt: stamp, updatedAt: stamp };
const preview = { state: "preview", licenseId: input.licenseId, alias: "Synthetic operator", messageLength: input.body.length, draftScope: input.expectedDraftScope, latestMessageId: input.expectedLatestMessageId, confirmationId: "a".repeat(43), expiresAt: stamp, confirmationRequired: true, readbackRequired: true, liveAccepted: true };
const verified = { state: "verified", licenseId: input.licenseId, messageId: "sent-one", sentAt: stamp, checkedAt: stamp };
const response = value => Response.json({ version: 1, ok: true, ...value });

test("one explicit Send binds edited generated text through feedback, preview and confirmation without copying", async () => {
  const requests = [], stages = [];
  const result = await sendReviewedLicenseMessage({ ...input, supportRun: run }, { onDispatch: () => stages.push("dispatch"), fetcher: async (url, options) => {
    const body = JSON.parse(options.body); requests.push({ url, body });
    assert.equal(options.credentials, "same-origin"); assert.equal(options.cache, "no-store");
    if (url.endsWith("/feedback")) return response({ data: { ...run, finalReply: body.finalReply, approvedAt: stamp } });
    return response(url.endsWith("/preview") ? preview : verified);
  } });
  assert.deepEqual(requests.map(item => item.body), [{ decision: "approved_edited", finalReply: input.body }, { licenseId: input.licenseId, page: input.page, body: input.body, supportRunId: run.runId }, { confirmationId: preview.confirmationId }]);
  assert.deepEqual(stages, ["dispatch"]); assert.equal(result.state, "verified");
  assert.ok(requests.every(item => !/copied|support-brain\/runs$/.test(item.url)));
});

test("Send captures clicked text once even if caller input changes during a pending review", async () => {
  const mutable = { ...input, supportRun: run }; let finish, sent;
  const gate = new Promise(resolve => { finish = resolve; });
  const pending = sendReviewedLicenseMessage(mutable, { fetcher: async (url, options) => {
    if (url.endsWith("/feedback")) { await gate; return response({ data: run }); }
    if (url.endsWith("/preview")) { sent = JSON.parse(options.body).body; return response(preview); }
    return response(verified);
  } });
  mutable.body = "Later edit"; finish(); await pending; assert.equal(sent, input.body);
});

test("Copy-only or foreign generated runs cannot enter the send pipeline", async () => {
  for (const invalid of [{ ...run, deliveryPermission: "copy_only" }, { ...run, deliveryPermission: "prohibited" }, { ...run, licenseId: "foreign" }]) {
    let calls = 0;
    await assert.rejects(sendReviewedLicenseMessage({ ...input, supportRun: invalid }, { fetcher: async () => { calls++; } }), { code: "SUPPORT_RUN_DELIVERY_INVALID" });
    assert.equal(calls, 0);
  }
});

test("unavailable or mismatched preview never confirms and preserves pre-dispatch error distinction", async () => {
  for (const value of [{ ...preview, liveAccepted: false }, { ...preview, messageLength: 1 }, { ...preview, licenseId: "foreign" }]) {
    let calls = 0, dispatches = 0;
    const pending = sendReviewedLicenseMessage(input, { onDispatch: () => dispatches++, fetcher: async () => { calls++; return response(value); } });
    if (!value.liveAccepted) assert.equal((await pending).state, "preview");
    else await assert.rejects(pending, { code: "MESSAGING_RESULT_INVALID" });
    assert.equal(calls, 1); assert.equal(dispatches, 0);
  }
});

test("feedback or preview failures stop before dispatch; a lost confirmation is never retried", async () => {
  for (const stage of ["feedback", "preview", "confirm"]) {
    const requests = []; let dispatches = 0;
    await assert.rejects(sendReviewedLicenseMessage({ ...input, supportRun: run }, { onDispatch: () => dispatches++, fetcher: async (url) => {
      requests.push(url);
      if (url.endsWith(`/${stage}`)) return Response.json({ version: 1, ok: false, error: { code: stage === "confirm" ? "MESSAGING_REQUEST_FAILED" : "SIGN_IN_REQUIRED" } }, { status: stage === "confirm" ? 503 : 401 });
      return response(url.endsWith("/feedback") ? { data: run } : preview);
    } }));
    assert.equal(requests.filter(url => url.endsWith("/confirm")).length, stage === "confirm" ? 1 : 0);
    assert.equal(dispatches, stage === "confirm" ? 1 : 0);
  }
});

test("thread/session abort between stages prevents any later confirmation", async () => {
  for (const stage of ["feedback", "preview"]) {
    const controller = new AbortController(); const requests = []; let dispatches = 0;
    await assert.rejects(sendReviewedLicenseMessage({ ...input, supportRun: run }, { signal: controller.signal, onDispatch: () => dispatches++, fetcher: async url => {
      requests.push(url); if (url.endsWith(`/${stage}`)) controller.abort();
      return response(url.endsWith("/feedback") ? { data: run } : preview);
    } }));
    assert.equal(requests.some(url => url.endsWith("/confirm")), false); assert.equal(dispatches, 0);
  }
});

test("a changed recipient, lease/thread binding or latest message stops before confirmation", async () => {
  for (const [change, code] of [[{ draftScope: "threadref-" + "b".repeat(40) }, "MESSAGING_TARGET_CHANGED"], [{ latestMessageId: "new-question" }, "MESSAGING_INPUT_CHANGED"], [{ draftScope: undefined }, "MESSAGING_TARGET_CHANGED"], [{ latestMessageId: undefined }, "MESSAGING_INPUT_CHANGED"]]) {
    let confirmations = 0;
    await assert.rejects(sendReviewedLicenseMessage(input, { fetcher: async url => { if (url.endsWith("/confirm")) confirmations++; return response({ ...preview, ...change }); } }), { code });
    assert.equal(confirmations, 0);
  }
});
