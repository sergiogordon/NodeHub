import test from "node:test";
import assert from "node:assert/strict";
import { createSupportRun, SUPPORT_RUN_TIMEOUT_MS } from "../src/lib/bff-client.ts";

const input = { licenseId: "license-one", conversationId: "threadref-" + "a".repeat(40), expectedLatestMessageId: "latest-one", idempotencyKey: "request-one" };
const stamp = "2026-10-02T10:00:00Z";
const run = { runId: "run-one", scopeId: input.conversationId, conversationRef: input.conversationId, licenseId: input.licenseId, latestMessageId: "latest-one", unansweredMessageIds: ["latest-one"], availability: "generated", customerDraft: "Thanks for sharing the details.", historyPartial: false, reviewReasons: ["operator_review"], deliveryPermission: "copy_only", summary: "Draft ready", reason: null, approvedAt: null, copiedAt: null, verifiedSentAt: null, createdAt: stamp, updatedAt: stamp };
const response = data => async () => Response.json({ version: 1, ok: true, state: "ok", data });

test("support creation remains pending beyond the shared messaging deadline and can return its draft", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); let finish, signal;
  const pending = createSupportRun(input, undefined, async (_, options) => { signal = options.signal; return new Promise(resolve => { finish = () => resolve(Response.json({ version: 1, ok: true, data: run })); }); });
  t.mock.timers.tick(45001); assert.equal(signal.aborted, false);
  t.mock.timers.tick(SUPPORT_RUN_TIMEOUT_MS - 45002); assert.equal(signal.aborted, false);
  finish(); assert.equal((await pending).runId, run.runId);
});

test("support deadline reports uncertainty distinctly and aborts only at its own bounded limit", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = createSupportRun(input, undefined, async (_, options) => new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true })));
  const rejected = assert.rejects(pending, { code: "SUPPORT_RUN_TIMEOUT", status: 504 });
  t.mock.timers.tick(SUPPORT_RUN_TIMEOUT_MS); await rejected;
});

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

test("client validates the authoritative 72h window and rejects mis-scoped or malformed provider facts", async () => {
  const historyWindow = { hours: 72, startAt: "2026-09-29T10:00:00Z", endAt: stamp };
  const fact = (value, scope) => ({ state: "available", value, scope, source: "synthetic-provider", readAt: stamp, observedAt: null });
  const unknown = { state: "unknown", value: null, reason: "NOT_EXPOSED_FOR_ULO" };
  const dataView = { version: 1, conversationWindow: historyWindow,
    dailyLicense: { ...fact([{ date: "2026-10-01", uptime: 0.9, rewardMicros: "1200000", allocationCount: 2, recordedTaskBuckets: ["Synthetic"] }], "authenticated_uno_license_view"), measurementWindow: { startDate: "2026-09-29", endDate: "2026-10-02", timezone: "UTC", granularity: "calendar_day", currentDayMayBePartial: true } },
    ownerAccount: { kyc: fact({ status: "verified", isVerified: true, isBlocked: false, updatedAt: stamp, verifiedAt: null }, "uno_owner_account"), withdrawals: { ...fact([], "uno_owner_account"), historyPartial: false } },
    ulo: { earnings: unknown, kyc: unknown, withdrawals: unknown, taskInventory: unknown } };
  const result = await createSupportRun(input, undefined, response({ ...run, historyWindow, dataView }));
  assert.equal(result.dataView.dailyLicense.value[0].uptime, 0.9);
  const invalid = [
    { ...dataView, conversationWindow: { ...historyWindow, hours: 16 } },
    { ...dataView, conversationWindow: { ...historyWindow, startAt: "2026-09-30T09:00:00Z", endAt: "2026-10-02T09:00:00Z" } },
    { ...dataView, dailyLicense: { ...dataView.dailyLicense, scope: "ulo_account" } },
    { ...dataView, dailyLicense: { ...dataView.dailyLicense, value: [{ ...dataView.dailyLicense.value[0], uptime: 91 }] } },
    { ...dataView, ownerAccount: { ...dataView.ownerAccount, kyc: { ...dataView.ownerAccount.kyc, scope: "ulo_account" } } },
    { ...dataView, ulo: { ...dataView.ulo, earnings: fact("7000000", "ulo_account") } },
  ];
  for (const bad of invalid) await assert.rejects(createSupportRun(input, undefined, response({ ...run, historyWindow, dataView: bad })), { code: "SUPPORT_RUN_RESULT_INVALID" });
});
