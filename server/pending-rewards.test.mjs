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

const OBSERVED = Date.parse("2026-09-16T00:00:00.000Z");
const observedClock = () => OBSERVED;

test("pending availability metadata reports a future date from provider timestamps only", async () => {
  const rows = [
    { licenseId: "license-a", amountMicros: 100, availableAt: "2026-09-22T00:00:00.000Z" },
    { licenseId: "license-a", amountMicros: 250, availableAt: "2026-09-22T00:00:00.000Z" },
    { licenseId: "license-a", amountMicros: 7, availableAt: "2026-09-15T00:00:00.000Z" },
    { licenseId: "license-b", amountMicros: 900, availableAt: "2026-09-14T00:00:00.000Z" },
  ];
  const result = await aggregatePendingRewards({ readMembership: async () => membership, readPage: async offset => (offset === 0 ? rows : []), now: observedClock });

  assert.equal(result.pendingUnlocks.observedAt, "2026-09-16T00:00:00.000Z");
  assert.deepEqual(result.pendingUnlocks.byLicense["license-a"], {
    amountMicros: "357",
    allocationCount: 3,
    unlockState: "scheduled",
    nextUnlockAt: "2026-09-22T00:00:00.000Z",
    nextUnlockAmountMicros: "350",
    lockedMicros: null,
  });
  // A verified timestamp that has already passed is not an unlock, and is not
  // republished as one.
  assert.deepEqual(result.pendingUnlocks.byLicense["license-b"], {
    amountMicros: "900",
    allocationCount: 1,
    unlockState: "none",
    nextUnlockAt: null,
    nextUnlockAmountMicros: null,
    lockedMicros: null,
  });
  // The existing account-scoped totals are unchanged by the new metadata.
  assert.deepEqual(result.pendingByLicense, { "license-a": "357", "license-b": "900" });
});

test("pending unlock metadata stays unknown when the provider omits availableAt", async () => {
  const result = await aggregatePendingRewards({
    readMembership: async () => membership,
    readPage: async offset => (offset === 0 ? [{ licenseId: "license-a", amountMicros: 500 }] : []),
    now: observedClock,
  });
  assert.deepEqual(result.pendingUnlocks.byLicense["license-a"], {
    amountMicros: "500",
    allocationCount: 1,
    unlockState: "unknown",
    nextUnlockAt: null,
    nextUnlockAmountMicros: null,
    lockedMicros: null,
  });
});

test("pending unlock metadata fails closed when one row is future and another is unverifiable", async () => {
  const result = await aggregatePendingRewards({
    readMembership: async () => membership,
    readPage: async offset => (offset === 0 ? [
      { licenseId: "license-a", amountMicros: 100, availableAt: "2026-09-22T00:00:00.000Z" },
      { licenseId: "license-a", amountMicros: 400 },
    ] : []),
    now: observedClock,
  });
  assert.deepEqual(result.pendingUnlocks.byLicense["license-a"], {
    amountMicros: "500",
    allocationCount: 2,
    unlockState: "unknown",
    nextUnlockAt: null,
    nextUnlockAmountMicros: null,
    lockedMicros: null,
  });
});

test("pending unlock metadata treats an unparsable availableAt as unknown instead of inventing a date", async () => {
  const result = await aggregatePendingRewards({
    readMembership: async () => membership,
    readPage: async offset => (offset === 0 ? [{ licenseId: "license-a", amountMicros: 5, availableAt: "not-a-timestamp" }] : []),
    now: observedClock,
  });
  assert.equal(result.pendingUnlocks.byLicense["license-a"].unlockState, "unknown");
  assert.equal(result.pendingUnlocks.byLicense["license-a"].nextUnlockAt, null);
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
        { id: "pending-b", userId: "user-a", type: "network", licenseId: "license-b", amountMicros: 2500, availableAt: "2999-01-01T00:00:00.000Z", createdAt: "2026-09-13T00:00:00Z" },
      ];
      throw new Error("unexpected path " + path);
    },
  });
  const result = await live.load("/api/licenses/pending-rewards", {}, new URLSearchParams());
  assert.equal(result.state, "ok");
  assert.deepEqual(result.data.pendingByLicense, { "license-a": "1250", "license-b": "2500" });
  // Live rows are projected through the same sanitized unlock view as the
  // pure aggregation: an allocation with no reported unlock stays unknown.
  assert.equal(result.data.pendingUnlocks.byLicense["license-a"].unlockState, "unknown");
  assert.deepEqual(result.data.pendingUnlocks.byLicense["license-b"], {
    amountMicros: "2500",
    allocationCount: 1,
    unlockState: "scheduled",
    nextUnlockAt: "2999-01-01T00:00:00.000Z",
    nextUnlockAmountMicros: "2500",
    lockedMicros: null,
  });
  const allocationCall = calls.find(call => call.path.endsWith("rewards_get_allocations"));
  assert.deepEqual(allocationCall.options.body, { skip: 0, take: 20, isCompleted: false });
  assert.equal(allocationCall.options.accessToken, "test-token");
});
