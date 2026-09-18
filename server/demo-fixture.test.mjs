import assert from "node:assert/strict";
import test from "node:test";
import { createBffServer } from "./bff.mjs";
import { createDemoFixture } from "./demo-fixture.mjs";

function start(server) {
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`));
    server.once("error", reject);
  });
}

test("the demo fixture has a useful fleet, reward history, and multiple conversations", async () => {
  const fixture = createDemoFixture(Date.parse("2026-09-17T12:00:00.000Z"));
  assert.equal(fixture.licenses.list.length, 1000);
  assert.equal(fixture.licenses.list.filter(row => row.isLeased).length, 781);
  assert.equal(fixture.licenses.list.filter(row => row.isBound).length, 781);
  assert.equal(fixture.rewards.dailyStatistics.length, 30);
  assert.equal(fixture.rewards.allocations.length, 23450);
  assert.equal(fixture.statistics.licensePerformance.length, 1000);
  assert.equal(fixture.messaging.length, 781);
  assert.ok(fixture.statistics.fleetSummary[0].flaggedLicenses > 0);
  const completedMicros = fixture.rewards.allocations.filter(row => row.completedAt).reduce((total, row) => total + Number(row.amountMicros), 0);
  const averagePerLeasedLicensePerDay = completedMicros / 30 / 781 / 1_000_000;
  assert.ok(averagePerLeasedLicensePerDay > 0.57 && averagePerLeasedLicensePerDay < 0.62);
});

test("the loopback demo serves the richer fixture through the real BFF routes", async t => {
  const server = createBffServer({ config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: ["http://localhost:5173"] }, upstreamFetch: async () => { throw new Error("demo fixture must not call upstream"); } });
  const base = await start(server);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const headers = { origin: "http://localhost:5173" };
  const read = async path => {
    const response = await fetch(`${base}${path}`, { headers });
    assert.equal(response.status, 200, path);
    return response.json();
  };

  const [summary, licenses, statistics, inventory, allocations, messaging, dailyAllocations, history, management, earningCounts, fleetPerformance] = await Promise.all([
    read("/api/dashboard/summary"),
    read("/api/licenses?page=1"),
    read("/api/statistics?page=1"),
    read("/api/licenses/inventory"),
    read("/api/rewards/allocations?page=1"),
    read("/api/licenses/messaging?licenseId=demo-license-02&page=1"),
    read("/api/rewards/daily-allocations"),
    read("/api/licenses/history?licenseId=demo-license-02&days=30"),
    read("/api/licenses/management?licenseId=demo-license-02&page=1"),
    read("/api/statistics/earning-licenses"),
    read("/api/statistics/fleet-performance"),
  ]);
  assert.equal(summary.data.licenseSummary.totalLicensesCount, 1000);
  assert.equal(summary.data.daily.length, 30);
  assert.equal(licenses.data.licenses.length, 1000);
  assert.equal(statistics.data.licensePerformance.length, 1000);
  assert.equal(statistics.data.licenseDaily.length, 30);
  assert.equal(inventory.data.licenses.length, 1000);
  assert.equal(allocations.data.allocations.length, 23450);
  assert.equal(messaging.data.licenseId, "demo-license-02");
  assert.equal(messaging.data.conversation.messages.length, 1);
  let dailyBatch = dailyAllocations.data;
  const dailyDates = new Set(dailyBatch.daily.map(row => row.date));
  let batches = 1;
  while (dailyBatch.coverage.state !== "complete" && batches < 20) {
    const query = new URLSearchParams({ offset: String(dailyBatch.coverage.nextOffset), anchor: dailyBatch.coverage.anchor, asOf: dailyBatch.coverage.fetchedAt, pageSize: String(dailyBatch.coverage.pageSize) });
    const next = await read(`/api/rewards/daily-allocations?${query}`);
    dailyBatch = next.data;
    for (const row of dailyBatch.daily) dailyDates.add(row.date);
    batches += 1;
  }
  assert.equal(dailyBatch.coverage.state, "complete");
  assert.equal(dailyBatch.coverage.allocationCount, 23450);
  assert.ok(batches <= 8);
  assert.equal(dailyDates.size, 30);
  assert.equal(history.data.daily.length, 30);
  assert.equal(history.data.licenseId, "demo-license-02");
  assert.equal(management.data.licenseId, "demo-license-02");
  assert.equal(management.data.source, "synthetic-fixture");
  assert.equal(earningCounts.data.last30Days, 781);
  assert.equal(fleetPerformance.data.totalLicenses, 1000);
  assert.equal(fleetPerformance.data.rows.length, 1000);
});
