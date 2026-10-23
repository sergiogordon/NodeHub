import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";

const bundle = await build({
  stdin: { contents: "export * from './src/lib/task-allocation';", resolveDir: process.cwd(), loader: "ts" },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  logLevel: "silent",
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { allocationAvailability, allocationUnlockStatus, isPendingUnlock, taskAllocationStatus, unlockDayLabel, unlockLabel } = compiled.exports;

const NOW = Date.parse("2026-09-16T12:00:00.000Z");

test("future availability wins over completedAt for delayed rewards", () => {
  const row = { completedAt: "2026-09-15T12:00:00.000Z", availableAt: "2026-09-22T03:00:00.000Z" };
  assert.equal(taskAllocationStatus(row, NOW), "Pending unlock");
  assert.equal(isPendingUnlock(row.availableAt, NOW), true);
  assert.equal(unlockLabel(row, NOW), "2026-09-22T03:00:00.000Z");
  assert.equal(unlockDayLabel("2026-09-22T03:00:00.000Z"), "Sep 22, 2026");
});

test("past availability keeps completed and available statuses truthful", () => {
  assert.equal(taskAllocationStatus({ completedAt: "2026-09-15T12:00:00.000Z", availableAt: "2026-09-15T12:00:00.000Z" }, NOW), "Completed");
  assert.equal(taskAllocationStatus({ completedAt: null, availableAt: "2026-09-15T12:00:00.000Z" }, NOW), "Available");
  assert.equal(isPendingUnlock("2026-09-15T12:00:00.000Z", NOW), false);
  assert.equal(unlockLabel({ availableAt: "2026-09-15T12:00:00.000Z" }, NOW), null);
});

test("the tasks list maps only future availableAt to pending unlock", () => {
  assert.equal(allocationUnlockStatus({ availableAt: "2099-01-02T00:00:00.000Z" }, NOW), "Pending unlock");
  assert.equal(allocationUnlockStatus({ completedAt: "2026-09-15T12:00:00.000Z", availableAt: "2099-01-02T00:00:00.000Z" }, NOW), "Pending unlock");
  assert.equal(allocationUnlockStatus({ completedAt: "2026-09-15T12:00:00.000Z", availableAt: null }, NOW), "Completed");
  assert.equal(allocationUnlockStatus({ completedAt: null, availableAt: null }, NOW), "Completed");
  assert.equal(allocationUnlockStatus({ availableAt: "not-a-date" }, NOW), "Completed");
});

test("missing, explicit null, and invalid availability remain distinguishable and fail closed", () => {
  assert.deepEqual(allocationAvailability(undefined, NOW), { state: "missing", at: null });
  assert.deepEqual(allocationAvailability(null, NOW), { state: "null", at: null });
  assert.deepEqual(allocationAvailability("not-a-date", NOW), { state: "invalid", at: null });
  assert.equal(taskAllocationStatus({ completedAt: "2026-09-15T12:00:00.000Z" }, NOW), "Completed");
  assert.equal(taskAllocationStatus({ completedAt: null, availableAt: "not-a-date" }, NOW), "Pending");
  assert.equal(unlockDayLabel("not-a-date"), null);
});
