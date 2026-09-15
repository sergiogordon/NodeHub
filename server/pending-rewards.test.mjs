import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregatePendingRewards } from "./pending-rewards.mjs";
import { createLiveData } from "./live-data.mjs";

const membership = [{ id: "license-a" }, { id: "license-b" }];

test("pending reward aggregation scans complete pages and preserves exact micro amounts", async () => {
  const pages = [
    [{ licenseId: "license-a", amountMicros: 10001 }, { licenseId: "license-a", amountMicros: 2 }, ...Array.from({ length: 18 }, () => ({ licenseId: "license-a", amountMicros: 0 }))],
    [{ licenseId: "license-b", amountMicros: 900000 }],
  ];
  const result = await aggregatePendingRewards({
    readMembership: async () => membership,
    readPage: async offset => pages[offset / 20] ?? [],
  });
  assert.deepEqual(result.pendingByLicense, { "license-a": "10003", "license-b": "900000" });
  assert.equal(result.allocationCount, 21);
  assert.equal(result.coverage, "complete");
});

test("pending reward aggregation fails closed for unattributed or foreign allocations", async () => {
  await assert.rejects(
    aggregatePendingRewards({ readMembership: async () => membership, readPage: async () => [{ licenseId: "unknown", amountMicros: 1 }] }),
    { code: "PENDING_REWARDS_ATTRIBUTION_UNAVAILABLE", status: 502 },
  );
  await assert.rejects(
    aggregatePendingRewards({ readMembership: async () => membership, readPage: async () => [{ amountMicros: 1 }] }),
    { code: "PENDING_REWARDS_ATTRIBUTION_UNAVAILABLE", status: 502 },
  );
});

test("pending reward aggregation rejects membership drift after the scan", async () => {
  let reads = 0;
  await assert.rejects(
    aggregatePendingRewards({
      readMembership: async () => { reads += 1; return reads === 1 ? membership : [{ id: "license-a" }]; },
      readPage: async () => [{ licenseId: "license-a", amountMicros: 1 }],
    }),
    { code: "PENDING_REWARDS_MEMBERSHIP_CHANGED", status: 502 },
  );
});

test("live pending-rewards route fails closed when allocation rows omit userId", async () => {
  const live = createLiveData({
    sessions: { requireSession: async () => ({ subjectId: "user-a", walletAddress: "test-wallet", accessToken: "test-token" }) },
    request: async path => {
      if (path.endsWith("licenses_get_all_ids")) return [{ id: "license-a", alias: null, isBound: true, isLeased: false, attested: null }];
      if (path.endsWith("rewards_get_allocations")) return [
        { id: "pending-a", type: "network", licenseId: "license-a", amountMicros: 1250, createdAt: "2026-09-13T00:00:00Z" },
      ];
      throw new Error("unexpected path " + path);
    },
  });
  // The schema now requires the owner id, so the missing-owner row is rejected
  // before the live owner comparison ever runs.
  await assert.rejects(live.load("/api/licenses/pending-rewards", {}, new URLSearchParams()), { code: "PROVIDER_SCHEMA_INVALID" });
});

test("live pending-rewards route forwards the incomplete filter and returns account-scoped totals", async () => {
  const calls = [];
  const live = createLiveData({
    sessions: { requireSession: async () => ({ subjectId: "user-a", walletAddress: "test-wallet", accessToken: "test-token" }) },
    request: async (path, options) => {
      calls.push({ path, options });
      if (path.endsWith("licenses_get_all_ids")) return [
        { id: "license-a", alias: null, isBound: true, isLeased: false, attested: null },
        { id: "license-b", alias: null, isBound: true, isLeased: false, attested: null },
      ];
      if (path.endsWith("rewards_get_allocations")) return [
        { id: "pending-a", userId: "user-a", type: "network", licenseId: "license-a", amountMicros: 1250, createdAt: "2026-09-13T00:00:00Z" },
        { id: "pending-b", userId: "user-a", type: "network", licenseId: "license-b", amountMicros: 2500, createdAt: "2026-09-13T00:00:00Z" },
      ];
      throw new Error("unexpected path " + path);
    },
  });
  const result = await live.load("/api/licenses/pending-rewards", {}, new URLSearchParams());
  assert.equal(result.state, "ok");
  assert.deepEqual(result.data.pendingByLicense, { "license-a": "1250", "license-b": "2500" });
  const allocationCall = calls.find(call => call.path.endsWith("rewards_get_allocations"));
  assert.deepEqual(allocationCall.options.body, { skip: 0, take: 20, isCompleted: false });
  assert.equal(allocationCall.options.accessToken, "test-token");
});
