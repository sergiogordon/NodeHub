/** Local synthetic fixture QA only; launch a fresh browser, never reuse profiles. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const base = process.env.NODEHUB_TEST_URL ?? "http://127.0.0.1:5173";
if (!["127.0.0.1", "localhost"].includes(new URL(base).hostname)) throw new Error("Fixture QA requires loopback");
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = "artifacts/earnings-perspective/browser";
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const report = { browser: `Google Chrome ${browser.version()}`, scenarios: [], errors: [] };
const stamp = "2026-10-01T12:00:00Z";
const env = (route, data) => ({ version: 1, route, state: "ok", data, sources: [] });
const splits = [
  { unoPercentage: 45, uloPercentage: 55, source: "active-lease" },
  { unoPercentage: 40, uloPercentage: 60, source: "license-default" },
  null, { unoPercentage: 0, uloPercentage: 100, source: "license-default" },
  { unoPercentage: 100, uloPercentage: 0, source: "license-default" },
];
const rows = splits.map((distribution, i) => ({ id: `qa-license-${i + 1}`, alias: `QA License ${i + 1}`, distribution, isBound: true, isLeased: true, isOnline: true, uptime: 0.9, flagged: false, inTransit: false, attested: true, nodeId: "qa-node", deviceName: "Fixture device" }));
const dateAt = (days, index) => new Date(Date.UTC(2026, 9, 1) - (days - 1 - index) * 86400000).toISOString().slice(0, 10);
async function until(read, expected, label) {
  for (let i = 0; i < 150; i++) { if (await read() === expected) return; await new Promise(resolve => setTimeout(resolve, 50)); }
  assert.equal(await read(), expected, label);
}
async function install(page, state) {
  page.on("pageerror", error => report.errors.push(String(error)));
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    const licenseId = url.searchParams.get("licenseId"), days = Number(url.searchParams.get("days") ?? 30);
    let data;
    if (path === "/api/licenses/inventory") data = { source: "synthetic-fixture", licenses: rows, groups: [], summary: null, groupsError: null, activationCredits: null, providerTotal: rows.length, indexedAt: stamp, fetchedAt: stamp, coverage: { state: "complete", indexedCount: rows.length, providerTotal: rows.length, indexedAt: stamp, metadataComplete: true }, counts: { all: 5, reporting: 5, leased: 5, bound: 5, flagged: 0, transit: 0 } };
    else if (path === "/api/statistics/fleet-performance") data = { source: "synthetic-fixture", totalLicenses: 5, coverage: "complete", startedAt: stamp, fetchedAt: stamp, rows: rows.map(row => ({ licenseId: row.id, upsAllMicros: "999000000", ups24hMicros: "99000000", ups7dMicros: "99000000", ups30dMicros: "99000000", uptime7d: 0.9 })) };
    else if (path === "/api/licenses/pending-rewards") data = { source: "synthetic-fixture", coverage: "complete", allocationCount: 5, pendingByLicense: Object.fromEntries(rows.map(row => [row.id, "4500000"])), pendingUnlocks: { observedAt: stamp, byLicense: Object.fromEntries(rows.map(row => [row.id, { amountMicros: "4500000", unlockState: "unknown", nextUnlockAt: null }])) }, fetchedAt: stamp };
    else if (path === "/api/licenses/history") data = { source: "synthetic-fixture", licenseId, days, startDate: dateAt(days, 0), endDate: "2026-10-01", fetchedAt: stamp, daily: state.mode === "empty" ? [] : Array.from({ length: days }, (_, i) => ({ date: dateAt(days, i), amountMicros: "9000000", allocationCount: 9, uptime: i % 2 ? null : 0.9, buckets: ["synthetic-daily"] })) };
    else if (path === "/api/licenses/owner-rewards") {
      const pageNumber = Number(url.searchParams.get("page"));
      state.calls.push({ licenseId, days, page: pageNumber });
      if (state.mode === "fail" && pageNumber === 2) return route.fulfill({ status: 502, json: { version: 1, route: path, state: "unavailable", data: null, sources: [], reason: "fixture_page_failure" } });
      if (state.delay && pageNumber === 2) await new Promise(resolve => setTimeout(resolve, state.delay));
      const all = state.mode === "empty" ? [] : Array.from({ length: days }, (_, i) => ({ id: `${licenseId}-${days}-${i}`, amountMicros: "4500000", completedAt: dateAt(days, i) + "T12:00:00Z" }));
      const allocations = all.slice((pageNumber - 1) * 20, pageNumber * 20);
      data = { source: "synthetic-fixture", licenseId, days, startDate: dateAt(days, 0), endDate: "2026-10-01", page: pageNumber, nextPage: allocations.length === 20 ? pageNumber + 1 : null, examinedIds: allocations.map(row => row.id), allocations };
    } else return route.continue();
    return route.fulfill({ status: 200, json: env(path, data) });
  });
}
async function openHistory(page) {
  await page.goto(base + "/#/licenses");
  await page.getByRole("region", { name: "Cookie notice", exact: true }).getByRole("button").click();
  await page.getByRole("button", { name: "Open license QA License 1 in full workspace", exact: true }).click();
  await page.getByRole("tab", { name: "Rewards & uptime", exact: true }).click();
  await page.getByRole("table", { name: "License daily history", exact: true }).waitFor();
  await panelFor(page).getByText("Pending unlock", { exact: true }).waitFor();
}
const panelFor = page => page.getByRole("region", { name: "License reward and uptime history", exact: true });
const totalFor = panel => panel.locator(".metric-panel").first().locator(".metric-value");
try {
  for (const width of [375, 768, 1280, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage(), state = { mode: "ok", calls: [], delay: 600 };
    await install(page, state);
    await openHistory(page);
    const panel = panelFor(page), group = panel.getByRole("group", { name: "Earnings perspective" });
    assert.equal(await group.getByRole("button", { name: "UNO", exact: true }).getAttribute("aria-pressed"), "true");
    assert.equal(await totalFor(panel).innerText(), "$270.00");
    const lifetimeBefore = await page.getByRole("region", { name: "License metrics", exact: true }).innerText();
    await group.getByRole("button", { name: "ULO estimate", exact: true }).focus();
    await page.keyboard.press("Space");
    await panel.getByText("Loading owner incentives for the ULO estimate.", { exact: true }).waitFor();
    assert.equal(await panel.getByText("$270.00", { exact: true }).count(), 0);
    await until(() => totalFor(panel).innerText(), "$165.00", "45/55 total");
    assert.deepEqual(state.calls.slice(0, 3).map(call => call.page), [1, 2, 1]);
    assert.match(await panel.innerText(), /Historical splits and actual operator credits may differ/);
    assert.ok(/Pending unlock \(UNO\)/i.test(await panel.innerText()), "pending amounts stay labeled UNO");
    assert.equal(await page.getByRole("region", { name: "License metrics", exact: true }).innerText(), lifetimeBefore);
    const table = panel.getByRole("table", { name: "License daily history", exact: true });
    assert.equal(await table.locator("tbody tr").count(), 25);
    assert.match(await table.locator("tbody tr").first().innerText(), /\$5\.50/);
    assert.equal((await panel.locator(".activity-reward").first().innerText()).replace(/\s/g, ""), "$5.50EST.");
    assert.equal(await panel.locator(".activity-reward").first().getAttribute("data-reward-label"), "ULO estimate");
    if (width === 375) assert.equal(await panel.locator(".activity-reward").first().evaluate(element => globalThis.getComputedStyle(element, "::before").content), '"ULO estimate"');
    const analytics = panel.locator('[aria-label="License performance analytics"]');
    assert.match(await analytics.innerText(), /\$165\.00/);
    const chart = panel.getByLabel("License performance chart type", { exact: true });
    for (const type of ["bar", "line", "area"]) {
      await chart.selectOption(type);
      const svg = panel.getByRole("img", { name: `Daily license uptime and estimated ulo rewards ${type} chart for the last 30 days`, exact: true });
      assert.match(await svg.locator("title").first().textContent(), /Estimated ULO rewards: \$5\.50/);
    }
    const pagination = panel.getByRole("navigation", { name: "License history pagination" });
    await pagination.getByRole("button", { name: "Next", exact: true }).click();
    assert.equal(await table.locator("tbody tr").count(), 5);
    await panel.getByLabel("License history period", { exact: true }).selectOption("7");
    await until(() => totalFor(panel).innerText(), "$38.50", "period stays ULO");
    assert.equal(await group.getByRole("button", { name: "ULO estimate" }).getAttribute("aria-pressed"), "true");
    await panel.getByLabel("License history period").selectOption("1");
    await until(() => totalFor(panel).innerText(), "$5.50", "one-day ULO");
    await group.getByRole("button", { name: "UNO", exact: true }).click();
    await until(() => totalFor(panel).innerText(), "$9.00", "restores daily view");
    await group.getByRole("button", { name: "ULO estimate" }).click();
    await until(() => totalFor(panel).innerText(), "$5.50", "repeat toggle");
    await panel.screenshot({ path: `${out}/ulo-${width}.png` });
    const overflow = await page.evaluate("document.documentElement.scrollWidth > window.innerWidth + 1");
    assert.equal(overflow, false, `page overflow at ${width}`);
    await page.getByRole("button", { name: "Next license", exact: true }).click();
    await page.getByRole("tab", { name: "Rewards & uptime", exact: true }).click();
    await until(() => totalFor(panel).innerText(), "$270.00", "new license resets period and UNO");
    assert.equal(await group.getByRole("button", { name: "UNO", exact: true }).getAttribute("aria-pressed"), "true");
    await group.getByRole("button", { name: "ULO estimate" }).click();
    await until(() => totalFor(panel).innerText(), "$202.50", "new license actual 40/60 split");
    for (const condition of ["missing split", "zero owner split"]) {
      await page.getByRole("button", { name: "Next license", exact: true }).click();
      await page.getByRole("tab", { name: "Rewards & uptime", exact: true }).click();
      assert.equal(await group.getByRole("button", { name: "ULO estimate" }).isDisabled(), true, condition);
      assert.match(await panel.innerText(), /valid recorded split with a nonzero UNO share/);
    }
    await page.getByRole("button", { name: "Next license", exact: true }).click();
    await page.getByRole("tab", { name: "Rewards & uptime", exact: true }).click();
    await group.getByRole("button", { name: "ULO estimate" }).click();
    await until(() => totalFor(panel).innerText(), "$0.00", "zero operator is valid");
    report.scenarios.push({ width, passed: true, checks: "keyboard toggle, complete pagination, totals/activity/table/analytics/chart, table pagination, date changes, license reset, missing/zero splits, uptime gaps, unchanged lifetime, overflow" });
    await context.close();
  }
  for (const mode of ["fail", "empty", "stale"]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage(), state = { mode: "ok", calls: [], delay: mode === "stale" ? 900 : 0 };
    await install(page, state); await openHistory(page); state.mode = mode === "stale" ? "ok" : mode;
    const panel = panelFor(page), group = panel.getByRole("group", { name: "Earnings perspective" });
    await group.getByRole("button", { name: "ULO estimate" }).click();
    if (mode === "fail") {
      await panel.getByRole("alert").waitFor();
      assert.match(await panel.getByRole("alert").innerText(), /could not be fully loaded/);
      assert.equal(await panel.locator(".metric-value").count(), 0);
      await panel.screenshot({ path: `${out}/incomplete-page.png` });
      state.mode = "ok"; await panel.getByRole("button", { name: "Retry history" }).click();
      await until(() => totalFor(panel).innerText(), "$165.00", "retry complete totals");
    } else if (mode === "empty") {
      await panel.getByText("No license-owner incentives returned for this period.", { exact: true }).waitFor();
      assert.equal(await totalFor(panel).innerText(), "$0.00");
      // Refresh also removes the independent daily/uptime records.
      await panel.getByRole("button", { name: "Refresh history" }).click();
      await panel.getByText("History unavailable", { exact: true }).waitFor();
      assert.equal(await totalFor(panel).innerText(), "-");
    } else {
      await panel.getByText("Loading owner incentives for the ULO estimate.", { exact: true }).waitFor();
      await panel.getByLabel("License history period").selectOption("7");
      await until(() => totalFor(panel).innerText(), "$38.50", "old period does not leak");
      await new Promise(resolve => setTimeout(resolve, 1100));
      assert.equal(await totalFor(panel).innerText(), "$38.50");
      await panel.getByLabel("License history period").selectOption("30");
      await page.getByRole("button", { name: "Next license", exact: true }).click();
      await page.getByRole("tab", { name: "Rewards & uptime", exact: true }).click();
      await until(() => totalFor(panel).innerText(), "$270.00", "old license does not leak");
      await new Promise(resolve => setTimeout(resolve, 1100));
      assert.equal(await group.getByRole("button", { name: "UNO", exact: true }).getAttribute("aria-pressed"), "true");
    }
    await panel.screenshot({ path: `${out}/${mode}.png` });
    report.scenarios.push({ mode, passed: true });
    await context.close();
  }
  assert.deepEqual(report.errors, [], "browser page errors");
} catch (error) { report.errors.push(String(error)); throw error; }
finally { await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2)); await browser.close(); }
console.log(JSON.stringify(report, null, 2));
