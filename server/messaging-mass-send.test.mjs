import assert from "node:assert/strict";
import test from "node:test";
import { ProviderError } from "./provider-http.mjs";
import {
  BULK_CHUNK_RAMP,
  BULK_MIN_INTERVAL_MS,
  BULK_RATE_LIMIT_BACKOFF_MS,
  LEASE_CHANGED,
  MESSAGING_MASS_SEND_PATH,
  assertMassSendResponse,
  bulkChunkSize,
  classifyRecipientLease,
  deliveredConversationIds,
  isMassOptInRefusal,
  isMassRateLimit,
  massLeaseIndex,
  planMassTargets,
  postMassMessage,
} from "./messaging-mass-send.mjs";

test("bulk chunk size starts at 10 and grows through the ramp", () => {
  assert.deepEqual(BULK_CHUNK_RAMP, [10, 50, 200, 500]);
  assert.equal(BULK_MIN_INTERVAL_MS, 10_000);
  assert.equal(BULK_RATE_LIMIT_BACKOFF_MS, 60_000);
  assert.equal(bulkChunkSize(0), 10);
  assert.equal(bulkChunkSize(1), 50);
  assert.equal(bulkChunkSize(2), 200);
  assert.equal(bulkChunkSize(3), 500);
  assert.equal(bulkChunkSize(9), 500);
});

test("mass send accepts an integer sentCount and refuses an opt-in error body", () => {
  assert.deepEqual(assertMassSendResponse({ sentCount: 0 }), { sentCount: 0 });
  assert.throws(() => assertMassSendResponse({ sentCount: 1.5 }), { code: "MESSAGING_MASS_SEND_RESULT_INVALID" });
  assert.throws(() => assertMassSendResponse({ code: "MESSAGING_NOT_OPTED_IN", sentCount: 0 }), { code: "MESSAGING_NOT_OPTED_IN" });
});

test("rate limit and opt-in errors are classified without treating every failure as either", () => {
  assert.equal(isMassRateLimit(new ProviderError("PROVIDER_HTTP_429", 429)), true);
  assert.equal(isMassRateLimit(new ProviderError("MESSAGING_BROADCAST_RATE_LIMITED", 429)), true);
  assert.equal(isMassRateLimit(new ProviderError("MESSAGING_MASS_SEND_RESULT_INVALID", 502)), false);
  assert.equal(isMassOptInRefusal(new ProviderError("MESSAGING_NOT_OPTED_IN", 409)), true);
  assert.equal(isMassOptInRefusal(new ProviderError("MY_OPT_IN_REQUIRED", 409)), true);
  assert.equal(isMassOptInRefusal(new ProviderError("PROVIDER_HTTP_429", 429)), false);
});

test("a changed or missing lease fails and a missing stored lease is backfilled", () => {
  const byLicense = massLeaseIndex([
    { licenseId: "lic-1", leaseId: "lease-new", conversationId: "conv-1", uloUserId: "ulo-1" },
  ]);
  assert.deepEqual(classifyRecipientLease({ licenseId: "lic-1", leaseId: null }, byLicense), {
    action: "backfill", leaseId: "lease-new", conversationId: "conv-1",
  });
  assert.deepEqual(classifyRecipientLease({ licenseId: "lic-1", leaseId: "lease-old" }, byLicense).errorCode, LEASE_CHANGED);
  assert.equal(classifyRecipientLease({ licenseId: "lic-9", leaseId: null }, byLicense).errorCode, LEASE_CHANGED);
});

test("already delivered conversations are excluded before send and verified only after dispatch", () => {
  const rows = [
    { id: "conv-1", lastMessageBody: "hello", lastMessageAt: "2026-10-15T12:00:00.000Z" },
    { id: "conv-2", lastMessageBody: "other", lastMessageAt: "2026-10-15T12:00:01.000Z" },
  ];
  assert.deepEqual([...deliveredConversationIds(rows, "hello")], ["conv-1"]);
  const since = Date.parse("2026-10-15T12:00:00.500Z");
  assert.equal(deliveredConversationIds(rows, "hello", since).size, 0);
  assert.deepEqual([...deliveredConversationIds(rows, "other", since)], ["conv-2"]);
});

test("planning keeps a failed lease and an already delivered row out of the chunk", () => {
  const byLicense = massLeaseIndex([
    { licenseId: "lic-1", leaseId: "lease-1", conversationId: "conv-1", uloUserId: "ulo-1" },
    { licenseId: "lic-2", leaseId: "lease-2", conversationId: "conv-2", uloUserId: "ulo-2" },
    { licenseId: "lic-3", leaseId: "lease-3", conversationId: "conv-3", uloUserId: "ulo-3" },
  ]);
  const planned = planMassTargets({
    licenseIds: ["lic-1", "lic-missing", "lic-2", "lic-3"],
    byLicense,
    deliveredIds: new Set(["conv-2"]),
    limit: 1,
  });
  assert.deepEqual(planned.failed.map(row => row.licenseId), ["lic-missing"]);
  assert.deepEqual(planned.already.map(row => row.licenseId), ["lic-2"]);
  assert.deepEqual(planned.chunk.map(row => row.licenseId), ["lic-1"]);
  assert.deepEqual(planned.remaining.map(row => row.licenseId), ["lic-3"]);
});

test("postMassMessage sends one explicit lease list and does not retry", async () => {
  const calls = [];
  await assert.rejects(postMassMessage({ request: null, session: { accessToken: "token" }, leaseIds: ["lease-1"], body: "hello" }), {
    code: "MESSAGING_MASS_SEND_UNAVAILABLE",
  });
  const result = await postMassMessage({
    request: async (path, options) => {
      calls.push({ path, options });
      return { sentCount: 1 };
    },
    session: { accessToken: "token" },
    leaseIds: ["lease-1"],
    body: "hello",
  });
  assert.deepEqual(result, { sentCount: 1 });
  assert.deepEqual(calls, [{
    path: MESSAGING_MASS_SEND_PATH,
    options: { method: "POST", accessToken: "token", body: { leaseIds: ["lease-1"], body: "hello" } },
  }]);
  await assert.rejects(postMassMessage({
    request: async () => ({ sentCount: 1 }),
    session: { accessToken: "token" },
    leaseIds: ["lease-1", "lease-1"],
    body: "hello",
  }), { code: "MESSAGING_MASS_SEND_LEASES_INVALID" });
});
