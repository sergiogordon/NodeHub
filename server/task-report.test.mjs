import assert from "node:assert/strict";
import { test } from "node:test";
import { advanceLiveTaskReport, buildTaskReport, clearTaskReportCache, pageTaskIndex, parseTaskListQuery, readyPage, readyWindow, storeReadyReport } from "./task-report.mjs";

const NOW = Date.parse("2026-10-24T18:00:00.000Z");

function row(id, taskKey, at, micros, extra = {}) {
  return { id, taskKey, createdAt: at, completedAt: at, amountMicros: String(micros), licenseId: extra.licenseId ?? "license-1", availableAt: extra.availableAt ?? null, description: extra.description ?? null, type: "node_reward" };
}

test("task windows follow Central Time and group tiny tasks as Other", () => {
  const rows = [
    row("today-telemetry", null, "2026-10-24T17:00:00.000Z", 1_000_000),
    row("yesterday-cli", "cli_task", "2026-10-23T17:00:00.000Z", 2_000_000, { licenseId: "license-2" }),
    row("old-tiny", "snr_roaming", "2026-08-01T17:00:00.000Z", 1_000),
    row("pending", null, "2026-10-24T16:00:00.000Z", 340_000, { availableAt: "2099-01-02T00:00:00.000Z", licenseId: "license-3" }),
  ];
  const report = buildTaskReport(rows, NOW);
  const day = report.windows["1d"];
  assert.equal(day.summary.allocationCount, 2);
  assert.equal(day.summary.pendingMicros, "340000");
  assert.equal(day.summary.earnedMicros, "1000000");
  assert.equal(day.bucket, "hour");
  assert.ok(day.series.every(bucket => /^\d{2}$/.test(bucket.key)));
  assert.equal(report.windows["7d"].summary.allocationCount, 3);
  assert.equal(report.windows["7d"].families.find(family => family.key === "cli_task").totalMicros, "2000000");
  const all = report.windows.all;
  assert.equal(all.summary.allocationCount, 4);
  assert.equal(all.families.find(family => family.key === "snr_roaming").label, "S&R Roaming");
  assert.ok(all.series.some(bucket => bucket.stacks.some(stack => stack.key === "__other__")));
  assert.equal(all.summary.nextUnlockAt, "2099-01-02T00:00:00.000Z");
  const page = pageTaskIndex(report.indexed, { window: "1d", page: 1, now: NOW });
  assert.equal(page.totalCount, 2);
  assert.equal(page.allocations.length, 2);
  assert.equal("userId" in page.allocations[0], false);
});

test("a live walk continues in bounded reads and then serves every window from cache", async () => {
  clearTaskReportCache();
  const rows = Array.from({ length: 1200 }, (_, index) => row(`row-${index}`, index % 5 === 0 ? "cli_task" : null, new Date(NOW - (index % 40) * 3_600_000).toISOString(), 1000));
  const readPage = async (offset, pageSize) => rows.slice(offset, offset + pageSize);
  const key = "subject-a";
  const first = await advanceLiveTaskReport({ key, readPage, now: NOW, pageSize: 500, maxReads: 1 });
  assert.equal(first.pumped, true);
  assert.equal(readyWindow(key, "7d", NOW, "upstream").state, "building");
  await advanceLiveTaskReport({ key, readPage, now: NOW, pageSize: 500, maxReads: 1 });
  const done = await advanceLiveTaskReport({ key, readPage, now: NOW, pageSize: 500, maxReads: 1 });
  assert.equal(done.pumped, true);
  await advanceLiveTaskReport({ key, readPage, now: NOW, pageSize: 500, maxReads: 1 });
  const report = readyWindow(key, "all", NOW, "upstream");
  assert.equal(report.state, "ready");
  assert.equal(report.summary.allocationCount, 1200);
  assert.equal(report.cache, "hit");
  const page = readyPage(key, { window: "all", task: "cli_task", page: 1, now: NOW }, NOW, "upstream");
  assert.equal(page.state, "ready");
  assert.equal(page.totalCount, 240);
  assert.equal(page.allocations.length, 20);
  const again = await advanceLiveTaskReport({ key, readPage: async () => { throw new Error("cache must not reread"); }, now: NOW });
  assert.equal(again.pumped, false);
  clearTaskReportCache();
});

test("86k allocations aggregate once and the second window is a cache read", () => {
  clearTaskReportCache();
  const count = 86243;
  const rows = Array.from({ length: count }, (_, index) => row(
    `scaled-${index}`,
    index < 72186 ? null : "cli_task",
    new Date(NOW - (index % 90) * 86_400_000).toISOString(),
    500000,
    { licenseId: `license-${index % 781}` },
  ));
  const started = performance.now();
  storeReadyReport("bench", rows, NOW);
  const built = performance.now() - started;
  const hitStarted = performance.now();
  const day = readyWindow("bench", "1d", NOW);
  const week = readyWindow("bench", "7d", NOW);
  const month = readyWindow("bench", "30d", NOW);
  const all = readyWindow("bench", "all", NOW);
  const page = readyPage("bench", { window: "all", page: 1, now: NOW }, NOW);
  const cached = performance.now() - hitStarted;
  assert.equal(all.state, "ready");
  assert.equal(all.summary.allocationCount, count);
  assert.equal(all.families.find(family => family.key === "__telemetry__").allocationCount, 72186);
  assert.equal(all.families.find(family => family.key === "cli_task").allocationCount, count - 72186);
  assert.equal(day.bucket, "hour");
  assert.equal(week.bucket, "day");
  assert.equal(month.bucket, "day");
  assert.equal(all.bucket, "week");
  assert.equal(page.allocations.length, 20);
  assert.ok(built < 5000, `aggregate build took ${built.toFixed(0)}ms`);
  assert.ok(cached < 50, `cached windows took ${cached.toFixed(1)}ms`);
  console.log(`task-report bench rows=${count} build=${built.toFixed(0)}ms cachedWindows=${cached.toFixed(1)}ms`);
  clearTaskReportCache();
});

test("task list query refuses unknown parameters", () => {
  assert.throws(() => parseTaskListQuery(new URLSearchParams("window=7d&sort=amount")), /READ_QUERY_NOT_ALLOWED/);
  assert.equal(parseTaskListQuery(new URLSearchParams("window=30d&page=2&task=cli_task")).window, "30d");
});


test("cold Tasks returns records after one concurrent wave, before complete totals", async () => {
  clearTaskReportCache();
  let active = 0, peak = 0, reads = 0;
  const rows = Array.from({length: 2200}, (_, i) => row(`parallel-${i}`, null, new Date(NOW - i * 1000).toISOString(), 100));
  const readPage = async (offset, size) => {
    reads++; active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 30)); active--;
    return rows.slice(offset, offset + size);
  };
  const start = performance.now();
  await advanceLiveTaskReport({ key: 'parallel', readPage, now: NOW });
  assert.equal(reads, 4); assert.equal(peak, 4);
  assert.ok(performance.now() - start < 250);
  const partial = readyPage('parallel', {window:'all'}, NOW);
  assert.equal(partial.state, 'building'); assert.equal(partial.allocations.length, 20);
  assert.equal(partial.totalCount, 2000);
  assert.equal(readyWindow('parallel', 'all', NOW).summary, undefined);
  await advanceLiveTaskReport({ key: 'parallel', readPage, now: NOW });
  await advanceLiveTaskReport({ key: 'parallel', readPage, now: NOW });
  assert.equal(readyWindow('parallel', 'all', NOW).summary.allocationCount, 2200);
  assert.equal(readyWindow('other-account', 'all', NOW).state, 'building');
});

test("failed and repeating provider pages cannot leave a poisoned or unbounded walk", async () => {
  clearTaskReportCache();
  const repeated = [row('same', null, new Date(NOW).toISOString(), 1)];
  await assert.rejects(advanceLiveTaskReport({key:'bad', readPage: async () => repeated, now: NOW, pageSize: 1}), /TASK_REPORT_PAGINATION_INVALID/);
  await advanceLiveTaskReport({key:'bad', readPage: async () => [], now: NOW});
  assert.equal(readyWindow('bad', 'all', NOW).summary.allocationCount, 0);
});

test("a failed stale refresh retains the snapshot and can restart cleanly", async () => {
  clearTaskReportCache();
  storeReadyReport('refresh', [row('old', null, new Date(NOW).toISOString(), 1)], NOW);
  let calls = 0;
  await assert.rejects(advanceLiveTaskReport({key:'refresh', now:NOW+121_000, pageSize:1, readPage:async()=>{
    if (++calls===2) throw new Error('provider unavailable');
    return [row('new', null, new Date(NOW).toISOString(), 2)];
  }}), /provider unavailable/);
  assert.equal(readyWindow('refresh','all',NOW+121_000).summary.totalMicros,'1');
  await advanceLiveTaskReport({key:'refresh', now:NOW+122_000, readPage:async()=>[]});
  assert.equal(readyWindow('refresh','all',NOW+122_000).summary.allocationCount,0);
});
