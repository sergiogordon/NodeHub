import assert from "node:assert/strict";
import { test } from "node:test";
import { readDailyAllocationBatch } from "./daily-allocations.mjs";
import { createTaskFamilyScan, parseTaskFamilyBatch, taskFamilyCoverageLabel } from "../src/lib/task-families-scan.ts";

const OBSERVED = Date.parse("2026-09-18T15:00:00.000Z");
const ANCHOR = "0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9";

const allocation = (overrides = {}) => ({
  id: "allocation-1",
  userId: "user-a",
  type: "node_reward",
  licenseId: "license-1",
  amountMicros: 1000,
  createdAt: "2026-09-18T09:00:00.000Z",
  completedAt: "2026-09-18T09:30:00.000Z",
  ...overrides,
});

// The route returns one bounded batch; the rows a batch read are grouped by the
// provider's own `taskKey`, with a missing key carried as `null`.
async function readBatch(rows) {
  const { data } = await readDailyAllocationBatch({
    readPage: async (offset, take) => rows.slice(offset, offset + take),
    subjectScope: "test:account",
    cursor: null,
    now: () => OBSERVED,
    probePageSize: 500,
    log: () => {},
  });
  return data;
}

// A minimal but strictly valid batch envelope, so the parser tests can vary one
// field at a time against the same shared walk contract.
const envelope = (overrides = {}) => ({
  source: "upstream",
  kind: "allocation-batch",
  daily: [],
  families: [{ key: null, allocationCount: 2, totalMicros: "1000", licenseIds: [] }],
  allocationIds: ["alloc-1", "alloc-2"],
  coverage: {
    state: "complete",
    basis: "completedAt-utc-day",
    fetchedAt: "2026-09-16T03:12:00.000Z",
    offset: 0,
    nextOffset: null,
    anchor: ANCHOR,
    pageSize: 500,
    allocationCount: 2,
  },
  ...overrides,
});

test("a batch carries a strictly additive family split of the rows it read", async () => {
  const data = await readBatch([
    allocation({ id: "a1", taskKey: "cli_task", amountMicros: 150000, licenseId: "lic-a" }),
    allocation({ id: "a2", taskKey: null, amountMicros: 40000, licenseId: "lic-b" }),
    allocation({ id: "a3", taskKey: "cli_task", amountMicros: 50000, licenseId: "lic-a" }),
    allocation({ id: "a4", taskKey: null, amountMicros: -10000, licenseId: "lic-c" }),
  ]);
  // The null key is the baseline Telemetry family and sorts first; both families
  // sum their rows as integer micros and keep only positive-amount licenses.
  assert.deepEqual(data.families, [
    { key: null, allocationCount: 2, totalMicros: "30000", pendingMicros: "0", pendingCount: 0, licenseIds: ["lic-b"] },
    { key: "cli_task", allocationCount: 2, totalMicros: "200000", pendingMicros: "0", pendingCount: 0, licenseIds: ["lic-a"] },
  ]);
  // The additive field never changes the published daily contract.
  assert.ok(data.daily.every(day => BigInt(day.totalMicros) === BigInt(day.unlockedMicros) + BigInt(day.pendingMicros)));
  assert.equal(data.daily.reduce((total, day) => total + BigInt(day.totalMicros), 0n).toString(), "230000");
});

test("a future availableAt stays pending inside its family and does not leave the total", async () => {
  const data = await readBatch([
    allocation({ id: "earned", taskKey: "cli_task", amountMicros: 100000, licenseId: "lic-a", availableAt: "2026-09-01T00:00:00.000Z" }),
    allocation({ id: "locked", taskKey: "cli_task", amountMicros: 40000, licenseId: "lic-a", availableAt: "2099-01-02T00:00:00.000Z" }),
    allocation({ id: "telemetry", taskKey: null, amountMicros: 25000, licenseId: "lic-b", availableAt: null }),
  ]);
  const cli = data.families.find(family => family.key === "cli_task");
  const telemetry = data.families.find(family => family.key === null);
  assert.equal(cli.totalMicros, "140000");
  assert.equal(cli.pendingMicros, "40000");
  assert.equal(cli.pendingCount, 1);
  assert.equal(BigInt(cli.totalMicros) - BigInt(cli.pendingMicros), 100000n);
  assert.equal(telemetry.pendingMicros, "0");
  assert.equal(telemetry.pendingCount, 0);
  assert.equal(data.nextUnlockAt, "2099-01-02T00:00:00.000Z");
});

test("a family with no rows is never reported as a zero family", async () => {
  const data = await readBatch([allocation({ id: "only", taskKey: "new_family", amountMicros: 1000, licenseId: "lic-x" })]);
  assert.deepEqual(data.families.map(family => family.key), ["new_family"]);
  // The two provider-paid families are absent, not zero-of-a-total.
  assert.equal(data.families.some(family => family.key === null || family.key === "cli_task"), false);
});

test("a batch that does not carry a complete family split is rejected as a contract failure", () => {
  assert.ok(parseTaskFamilyBatch(envelope()));
  // Fewer covered rows than the batch read means the family totals would be short.
  assert.equal(parseTaskFamilyBatch(envelope({ families: [] })), null);
  assert.equal(parseTaskFamilyBatch(envelope({ families: [{ key: null, allocationCount: 1, totalMicros: "1000", licenseIds: [] }] })), null);
  // More distinct licenses than the family has rows cannot be true.
  assert.equal(parseTaskFamilyBatch(envelope({ families: [{ key: null, allocationCount: 1, totalMicros: "1000", licenseIds: ["lic-a", "lic-b"] }] })), null);
  // A duplicate key would double count one family.
  assert.equal(parseTaskFamilyBatch(envelope({
    families: [
      { key: null, allocationCount: 1, totalMicros: "1000", licenseIds: [] },
      { key: null, allocationCount: 1, totalMicros: "1000", licenseIds: [] },
    ],
  })), null);
  // Amounts must stay integer micros, not a float or an expression.
  assert.equal(parseTaskFamilyBatch(envelope({ families: [{ key: null, allocationCount: 2, totalMicros: "1e5", licenseIds: [] }] })), null);
  // The shared walk envelope is still validated first.
  assert.equal(parseTaskFamilyBatch(envelope({ coverage: { ...envelope().coverage, anchor: "nope" } })), null);
});

test("the family scan folds integer sums and distinct licenses across batches", () => {
  const scan = createTaskFamilyScan();
  const first = parseTaskFamilyBatch(envelope({
    families: [
      { key: null, allocationCount: 1, totalMicros: "1000", licenseIds: ["lic-1"] },
      { key: "cli_task", allocationCount: 1, totalMicros: "2000", licenseIds: ["lic-2"] },
    ],
    coverage: { ...envelope().coverage, state: "building", nextOffset: 2, allocationCount: 2 },
  }));
  const second = parseTaskFamilyBatch(envelope({
    allocationIds: ["alloc-3", "alloc-4"],
    families: [
      { key: null, allocationCount: 1, totalMicros: "500", licenseIds: ["lic-1"] },
      { key: "cli_task", allocationCount: 1, totalMicros: "-500", licenseIds: [] },
    ],
    coverage: { ...envelope().coverage, state: "complete", offset: 2, nextOffset: null, allocationCount: 4 },
  }));
  assert.equal(scan.accept(first), true);
  assert.equal(scan.accept(second), true);
  const totals = scan.finish();
  // Caller ID Testing leads, the baseline Telemetry family follows, and a license
  // that earned in two batches still counts once.
  assert.deepEqual(totals.families.map(family => family.family.key), ["cli_task", "__telemetry__"]);
  assert.deepEqual(totals.families.map(family => family.allocationCount), [2, 2]);
  assert.deepEqual(totals.families.map(family => family.totalMicros.toString()), ["1500", "1500"]);
  assert.deepEqual(totals.families.map(family => family.licenseCount), [1, 1]);
  assert.equal(totals.allocationCount, 4);
  assert.equal(totals.batches, 2);
  assert.equal(taskFamilyCoverageLabel(totals), "Account-wide across the most recent 4 allocations");
});

test("an unknown family is listed last and marked unverified rather than dropped", () => {
  const scan = createTaskFamilyScan();
  const parsed = parseTaskFamilyBatch(envelope({
    allocationIds: ["alloc-1"],
    families: [{ key: "snr_roaming", allocationCount: 1, totalMicros: "750", licenseIds: [] }],
    coverage: { ...envelope().coverage, allocationCount: 1 },
  }));
  assert.equal(scan.accept(parsed), true);
  const totals = scan.finish();
  assert.equal(totals.families[0].family.key, "snr_roaming");
  assert.equal(totals.families[0].family.known, false);
  assert.equal(totals.families[0].family.label, "S&R Roaming");
});

test("a repeated or drifting batch stops the family walk instead of re-reading rows", () => {
  const completed = parseTaskFamilyBatch(envelope());
  const done = createTaskFamilyScan();
  assert.equal(done.accept(completed), true);
  // A finished walk accepts nothing more, so a repeated batch cannot double count.
  assert.equal(done.accept(completed), false);

  const scan = createTaskFamilyScan();
  const first = parseTaskFamilyBatch(envelope({ coverage: { ...envelope().coverage, state: "building", nextOffset: 2, allocationCount: 2 } }));
  assert.equal(scan.accept(first), true);
  // A batch that re-reads the same row, or steps backwards, is a torn scan.
  const repeated = parseTaskFamilyBatch(envelope({ coverage: { ...envelope().coverage, state: "building", offset: 0, nextOffset: 2, allocationCount: 2 } }));
  assert.equal(scan.accept(repeated), false);

  const drifting = createTaskFamilyScan();
  assert.equal(drifting.accept(first), true);
  const changedAnchor = parseTaskFamilyBatch(envelope({
    allocationIds: ["alloc-3", "alloc-4"],
    coverage: { ...envelope().coverage, offset: 2, nextOffset: null, allocationCount: 4, anchor: "f".repeat(64) },
  }));
  assert.equal(drifting.accept(changedAnchor), false);
});
