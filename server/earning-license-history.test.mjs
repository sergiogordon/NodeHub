import test from "node:test";
import assert from "node:assert/strict";
import { createEarningLicenseSnapshotStore } from "./earning-license-history.mjs";

const session = { subjectId: "provider-user", walletAddress: "0xABCDEF" };
const otherSession = { subjectId: "other-user", walletAddress: "0xABCDEF" };
const result = fetchedAt => ({
  coverage: "complete",
  totalLicenses: 10,
  last24h: 2,
  last7Days: 4,
  last30Days: 7,
  fetchedAt,
});

test("earning-license snapshots are complete, date-bounded, and subject-scoped", () => {
  const store = createEarningLicenseSnapshotStore({ now: () => Date.parse("2026-09-13T12:00:00.000Z") });
  assert.deepEqual(store.read(session), []);
  store.record(session, result("2026-09-12T12:00:00.000Z"));
  store.record(session, { ...result("2026-09-13T11:00:00.000Z"), last24h: 3, last7Days: 5 });
  assert.deepEqual(store.read(session), [
    { date: "2026-09-12", observedAt: "2026-09-12T12:00:00.000Z", totalLicenses: 10, last24h: 2, last7Days: 4, last30Days: 7 },
    { date: "2026-09-13", observedAt: "2026-09-13T11:00:00.000Z", totalLicenses: 10, last24h: 3, last7Days: 5, last30Days: 7 },
  ]);
  assert.deepEqual(store.read(session, 1).map(row => row.date), ["2026-09-13"]);
  assert.deepEqual(store.read(otherSession), []);
  assert.doesNotMatch(JSON.stringify(store.read(session)), /provider-user|ABCDEF/);
});

test("a later scan replaces the same UTC day's observation and limits retention", () => {
  const now = () => Date.parse("2026-09-13T12:00:00.000Z");
  const store = createEarningLicenseSnapshotStore({ now, maxSnapshots: 2 });
  store.record(session, result("2026-09-11T12:00:00.000Z"));
  store.record(session, result("2026-09-12T12:00:00.000Z"));
  store.record(session, { ...result("2026-09-12T13:00:00.000Z"), last30Days: 8 });
  store.record(session, result("2026-09-13T12:00:00.000Z"));
  assert.deepEqual(store.read(session), [
    { date: "2026-09-12", observedAt: "2026-09-12T13:00:00.000Z", totalLicenses: 10, last24h: 2, last7Days: 4, last30Days: 8 },
    { date: "2026-09-13", observedAt: "2026-09-13T12:00:00.000Z", totalLicenses: 10, last24h: 2, last7Days: 4, last30Days: 7 },
  ]);
});

test("incomplete or invalid scans never enter the history", () => {
  const store = createEarningLicenseSnapshotStore();
  for (const value of [
    { ...result(new Date().toISOString()), coverage: "partial" },
    { ...result(new Date().toISOString()), last7Days: -1 },
    { ...result("not-a-date") },
  ]) assert.throws(() => store.record(session, value));
  assert.throws(() => store.read(session, 0), /EARNING_SNAPSHOT_RANGE_INVALID/);
  assert.throws(() => store.read(session, 366), /EARNING_SNAPSHOT_RANGE_INVALID/);
});
