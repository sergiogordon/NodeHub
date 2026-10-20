import assert from "node:assert/strict";
import test from "node:test";
import { createProviderHttp, ProviderError, PROVIDER_RESPONSE_BYTE_CEILING } from "./provider-http.mjs";
import {
  BULK_CHUNK_RAMP,
  BULK_MIN_INTERVAL_MS,
  BULK_RATE_LIMIT_BACKOFF_MS,
  LEASE_CHANGED,
  MASS_AUDIENCE_READ_MAX_BYTES,
  MASS_CONVERSATIONS_TIMEOUT_MS,
  MESSAGING_MASS_CONVERSATIONS_PATH,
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
  readMassConversations,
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

test("a 3500-row conversations read above 1MB is accepted only by the mass read", async () => {
  const rows = Array.from({ length: 3500 }, (_, index) => ({
    id: `conv-${String(index).padStart(4, "0")}`,
    licenseId: `lic-${String(index).padStart(4, "0")}`,
    lastMessageBody: "m".repeat(400),
    lastMessageAt: "2026-10-20T00:10:38.986Z",
  }));
  const payload = JSON.stringify(rows);
  const bytes = Buffer.byteLength(payload);
  assert.ok(bytes > 1024 * 1024, `expected a 3500-row body above 1MB, got ${bytes}`);
  assert.ok(bytes < PROVIDER_RESPONSE_BYTE_CEILING, `expected the fixture under the ceiling, got ${bytes}`);
  assert.equal(MASS_AUDIENCE_READ_MAX_BYTES, PROVIDER_RESPONSE_BYTE_CEILING);
  const seen = [];
  const request = createProviderHttp({
    maxBytes: 1024 * 1024,
    fetchImpl: async (url, init) => {
      seen.push({ url, timeout: init.signal });
      return new Response(payload, { headers: { "content-type": "application/json" } });
    },
  });
  await assert.rejects(
    () => request(MESSAGING_MASS_CONVERSATIONS_PATH, { method: "POST", body: { p_role: "uno" }, accessToken: "token" }),
    { code: "PROVIDER_RESPONSE_TOO_LARGE" },
  );
  const accepted = await readMassConversations(request, { accessToken: "token" });
  assert.equal(accepted.length, 3500);
  assert.equal(accepted[3499].id, "conv-3499");
  assert.equal(seen.length, 2);
});

test("the mass conversations read asks for the ceiling and a longer timeout", async () => {
  const calls = [];
  await readMassConversations(async (path, options) => {
    calls.push({ path, options });
    return [{ id: "conv-1", lastMessageBody: "hello" }];
  }, { accessToken: "token" });
  assert.deepEqual(calls, [{
    path: MESSAGING_MASS_CONVERSATIONS_PATH,
    options: {
      method: "POST",
      accessToken: "token",
      body: { p_role: "uno" },
      timeoutMs: MASS_CONVERSATIONS_TIMEOUT_MS,
      maxBytes: MASS_AUDIENCE_READ_MAX_BYTES,
    },
  }]);
  assert.equal(MASS_CONVERSATIONS_TIMEOUT_MS, 30_000);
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
