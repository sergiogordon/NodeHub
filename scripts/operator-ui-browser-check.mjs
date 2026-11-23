/* global document, innerHeight */
// NODEHUB_TEST_URL points to a Vite or Next.js instance with the public demo available.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { chromium } from "playwright";

const origin = new URL(process.env.NODEHUB_TEST_URL ?? "http://localhost:5182").origin;
const screenshotDir = process.env.NODEHUB_TEST_SCREENSHOTS;
const trustedToken = process.env.NODEHUB_TEST_VERCEL_AUTH === "1" && new URL(origin).hostname.endsWith(".vercel.app")
  ? process.env.VERCEL_OIDC_TOKEN
  : null;
const browser = await chromium.launch();
const errors = [];

async function capture(page, name) {
  if (!screenshotDir) return;
  await mkdir(screenshotDir, { recursive: true });
  await page.screenshot({ path: `${screenshotDir}/${name}.png`, animations: "disabled" });
}

async function demo(width, colorScheme, configurePage) {
  const context = await browser.newContext({ viewport: { width, height: 850 }, colorScheme, reducedMotion: "reduce" });
  if (trustedToken) {
    await context.route(`${origin}/**`, route => route.continue({
      headers: { ...route.request().headers(), "x-vercel-trusted-oidc-idp-token": trustedToken },
    }));
  }
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", error => errors.push(error.message));
  await configurePage?.(page);
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.locator('[aria-label^="Switch to "][aria-label$=" theme"]').first().waitFor({ timeout: 30_000 });
  const cookies = page.getByRole("button", { name: "Continue with essential cookies" });
  if (await cookies.isVisible()) await cookies.click();
  const demoResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/demo/session", { timeout: 30_000 });
  await page.getByRole("button", { name: "Explore the demo" }).click();
  assert.equal((await demoResponse).status(), 200);
  await page.getByRole("heading", { name: "Available rewards", exact: true }).waitFor({ timeout: 35_000 });
  return { page, context };
}

async function fetchFixture(route, url = route.request().url()) {
  const headers = { ...route.request().headers(), ...(trustedToken ? { "x-vercel-trusted-oidc-idp-token": trustedToken } : {}) };
  const response = await route.fetch({ url, headers });
  assert.equal(response.status(), 200);
  return { response, body: await response.json() };
}

async function addUnassignedLeaseFixture(page) {
  // Swap assignment between two flagged rows to keep the fleet totals stable.
  const assignments = new Map([["demo-license-138", false], ["demo-license-782", true]]);
  await page.route(url => ["/api/licenses/inventory", "/api/statistics/fleet-performance"].includes(url.pathname), async route => {
    const { response, body } = await fetchFixture(route);
    for (const row of body.data.licenses ?? []) {
      if (assignments.has(row.id)) row.isBound = assignments.get(row.id);
    }
    for (const row of body.data.rows ?? []) {
      if (assignments.has(row.licenseId)) row.bound = assignments.get(row.licenseId);
    }
    await route.fulfill({ response, json: body });
  });
}

async function noPageOverflow(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
}

try {
  const { page, context } = await demo(1280, "dark", addUnassignedLeaseFixture);
  const attention = page.getByRole("region", { name: "Needs attention now" });
  const flagged = attention.getByRole("link", { name: /flagged licenses returned/ });
  await flagged.waitFor();
  assert.equal(await attention.getByText("Pending rewards are waiting").count(), 0);
  assert.equal(await page.getByRole("region", { name: "Operator attention center" }).getByText("Pending rewards are waiting").count(), 1);
  assert.ok((await attention.boundingBox()).y < (await page.getByRole("button", { name: "Edit dashboard" }).boundingBox()).y);
  await capture(page, "overview-desktop");
  await flagged.click();

  const table = page.getByRole("table", { name: "License inventory table" });
  const search = page.getByRole("searchbox", { name: "Search all licenses by alias, ID, node, or device" });
  const optionsTrigger = page.getByRole("button", { name: "Table options" });
  const options = page.getByRole("dialog", { name: "License table options" });
  const candidates = table.getByRole("button", { name: /^Focus license / });
  await page.getByRole("button", { name: "Clear license filters" }).waitFor();
  await candidates.first().waitFor();
  assert.match(await page.locator(".license-filter-summary").innerText(), /Flagged · \d+ of 1,000 licenses shown/);

  const filters = page.getByRole("group", { name: "Filter licenses by status" });
  const filter = name => filters.getByRole("button", { name });
  const statusSummary = page.locator(".license-filter-summary");
  const leased = filter(/^Leased/), bound = filter(/^Bound/), unassigned = filter(/^Unassigned/);
  await filter(/^All returned/).click();
  await leased.click();
  await bound.click();
  await statusSummary.getByText("Leased + Bound ·", { exact: true }).waitFor();
  assert.match(await statusSummary.innerText(), /780 of 1,000 licenses shown/);
  assert.equal(await leased.getAttribute("aria-pressed"), "true");
  assert.equal(await bound.getAttribute("aria-pressed"), "true");
  assert.match(decodeURIComponent(page.url()), /status=leased,bound/);
  await page.reload();
  await statusSummary.getByText("780 of 1,000 licenses shown", { exact: false }).waitFor();
  assert.equal(await bound.getAttribute("aria-pressed"), "true");

  await bound.press("Space");
  await unassigned.press("Space");
  await statusSummary.getByText("Unassigned + Leased ·", { exact: true }).waitFor();
  assert.match(await statusSummary.innerText(), /1 of 1,000 licenses shown/);
  assert.equal(await leased.getAttribute("aria-pressed"), "true");
  assert.equal(await unassigned.getAttribute("aria-pressed"), "true");
  const waitingForDevice = table.getByRole("row").filter({ hasText: "Unassigned · Leased" });
  assert.equal(await waitingForDevice.count(), 1);
  await capture(page, "leased-unassigned");
  await optionsTrigger.click();
  const csvDownload = page.waitForEvent("download");
  await options.getByRole("button", { name: "Export CSV" }).click();
  const csv = await csvDownload;
  const csvRows = (await readFile(await csv.path(), "utf8")).trim().split(/\r?\n/);
  assert.equal(csvRows.length, 2);
  assert.match(csvRows[1], /^"demo-license-138",/);
  await page.keyboard.press("Escape");
  await options.waitFor({ state: "hidden" });
  await waitingForDevice.getByRole("button", { name: /^Focus license / }).click();
  await page.getByRole("button", { name: "View rewards" }).click();
  await page.getByRole("tab", { name: "Rewards & uptime", selected: true }).waitFor();
  await page.getByRole("button", { name: "Back to inventory" }).click();
  assert.match(await statusSummary.innerText(), /Unassigned \+ Leased · 1 of 1,000/);

  await waitingForDevice.getByRole("button", { name: /^Focus license / }).click();
  await page.getByRole("complementary", { name: "Focused license inspector" }).waitFor();
  await bound.click();
  await page.getByText("No returned licenses match these filters.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("complementary", { name: "Focused license inspector" }).count(), 0);
  await filter(/^All returned/).click();
  await filters.getByRole("button", { name: /^Unassigned/, pressed: false }).waitFor();
  await unassigned.click();
  await filter(/^In transit/).click();
  await statusSummary.getByText("Unassigned + In transit ·", { exact: true }).waitFor();
  assert.match(await statusSummary.innerText(), /6 of 1,000 licenses shown/);
  await filter(/^All returned/).click();
  await filter(/^Flagged/).click();

  await optionsTrigger.click();
  await options.getByRole("button", { name: "30D", exact: true }).click();
  await options.getByRole("button", { name: "Both", exact: true }).click();
  await options.getByRole("checkbox", { name: "Mask license IDs" }).check();
  await options.locator("summary").click();
  await options.getByText(/Snapshot captured/).waitFor();
  await options.getByRole("button", { name: "Export CSV" }).waitFor();
  await page.keyboard.press("Escape");
  await options.waitFor({ state: "hidden" });
  assert.ok(await optionsTrigger.evaluate(node => document.activeElement === node));
  assert.equal(await table.locator(".license-column-caption").innerText(), "30D · Both");

  await page.getByRole("button", { name: "Clear license filters" }).click();
  await search.fill("Cedar");
  await page.waitForFunction(() => document.querySelector(".license-filter-summary")?.textContent?.match(/\b200 of 1,000/));
  const firstLicense = await candidates.first().getAttribute("aria-label");
  const selected = table.getByRole("checkbox", { name: firstLicense.replace("Focus license ", "Select "), exact: true });
  await selected.check();
  await table.evaluate(node => { node.scrollTop = 1024; });
  await page.waitForFunction(() => Number(document.querySelector(".license-row")?.getAttribute("aria-rowindex")) > 2);
  const ids = await candidates.evaluateAll(nodes => nodes.filter(node => {
    const row = node.getBoundingClientRect();
    const frame = node.closest('[role="table"]').getBoundingClientRect();
    return row.top > Math.max(frame.top + 58, 0) && row.bottom < Math.min(frame.bottom, innerHeight);
  }).slice(0, 3).map(node => node.getAttribute("aria-label")));
  assert.equal(ids.length, 3);
  const scrollTop = await table.evaluate(node => node.scrollTop);
  const inspector = page.getByRole("complementary", { name: "Focused license inspector" });
  for (const label of ids) {
    const target = await table.getByRole("button", { name: label, exact: true }).boundingBox();
    await page.mouse.click(target.x + 20, target.y + target.height / 2);
    assert.equal(await inspector.getByRole("heading").innerText(), label.replace("Focus license ", ""));
    assert.equal(await table.evaluate(node => node.scrollTop), scrollTop);
  }
  const inspectorBox = await inspector.boundingBox(), tableBox = await table.boundingBox();
  assert.ok(inspectorBox.x >= tableBox.x + tableBox.width);
  assert.match(await page.locator(".license-bulk-summary").innerText(), /1 selected/);
  assert.equal(await search.inputValue(), "Cedar");
  await noPageOverflow(page);
  await capture(page, "licenses-desktop");
  await inspector.getByRole("button", { name: "View rewards" }).click();
  await page.getByRole("tab", { name: "Rewards & uptime", selected: true }).waitFor();
  await page.getByRole("heading", { name: ids.at(-1).replace("Focus license ", ""), exact: true }).waitFor();
  await page.getByRole("button", { name: "Back to inventory" }).click();
  assert.equal(await search.inputValue(), "Cedar");
  assert.equal(await table.evaluate(node => node.scrollTop), scrollTop);
  assert.match(await page.locator(".license-bulk-summary").innerText(), /1 selected/);

  const palette = page.getByRole("dialog", { name: "Search NodeHub" });
  const searchTrigger = page.getByRole("button", { name: "Search NodeHub", exact: true });
  await page.keyboard.press("ControlOrMeta+k");
  const paletteInput = palette.getByRole("combobox", { name: "Search licenses and pages" });
  await paletteInput.waitFor();
  assert.ok(await paletteInput.evaluate(node => document.activeElement === node));
  await paletteInput.fill("Flagged");
  await palette.getByRole("option", { name: "Flagged licenses", exact: true }).waitFor();
  await paletteInput.press("Enter");
  await palette.waitFor({ state: "hidden" });
  assert.equal(await search.inputValue(), "");
  assert.match(await page.locator(".license-filter-summary").innerText(), /Flagged · \d+ of 1,000/);

  await searchTrigger.click();
  await paletteInput.fill("-658");
  await palette.getByRole("option", { name: /Cedar · License 658/ }).waitFor();
  await capture(page, "search-desktop");
  await paletteInput.press("Escape");
  await palette.waitFor({ state: "hidden" });
  assert.ok(await searchTrigger.evaluate(node => document.activeElement === node));
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await page.getByRole("heading", { name: "Available rewards", exact: true }).waitFor();
  await searchTrigger.click();
  await paletteInput.fill("-658");
  await palette.getByRole("option", { name: /Cedar · License 658/ }).waitFor();
  await paletteInput.press("Enter");
  await page.getByRole("heading", { name: "Cedar · License 658", exact: true }).waitFor();
  assert.match(page.url(), /[?&]license=lr_[a-z0-9]+/);
  assert.doesNotMatch(page.url(), /demo-license-658/);
  await context.close();

  for (const width of [375, 768, 1440]) {
    const { page: responsivePage, context: responsive } = await demo(width, "light");
    await responsivePage.getByRole("region", { name: "Needs attention now" }).getByRole("link").first().click();
    const responsiveFilters = responsivePage.getByRole("group", { name: "Filter licenses by status" });
    await responsiveFilters.getByRole("button", { name: /^Leased/ }).click();
    await responsivePage.locator(".license-filter-summary").getByText("Leased + Flagged ·", { exact: true }).waitFor();
    assert.equal(await responsiveFilters.getByRole("button", { name: /^Flagged/ }).getAttribute("aria-pressed"), "true");
    await noPageOverflow(responsivePage);
    const opener = responsivePage.getByRole("button", { name: /^Focus license / }).first();
    await opener.click();
    if (width >= 1100) {
      const dock = responsivePage.getByRole("complementary", { name: "Focused license inspector" });
      await dock.getByRole("heading").waitFor();
      await responsivePage.keyboard.press("Escape");
      await dock.waitFor({ state: "hidden" });
    } else {
      const sheet = responsivePage.getByRole("dialog").filter({ has: responsivePage.getByRole("button", { name: "Close license details" }) });
      await sheet.waitFor();
      const box = await sheet.boundingBox();
      assert.ok(Math.abs(box.y + box.height - 850) <= 1, `Bottom sheet is at the viewport edge at ${width}px`);
      await capture(responsivePage, `license-sheet-${width}`);
      await sheet.getByRole("button", { name: "Close license details" }).click();
      await sheet.waitFor({ state: "hidden" });
    }
    assert.ok(await opener.evaluate(node => document.activeElement === node));
    await noPageOverflow(responsivePage);
    await responsive.close();
  }
  const stale = await demo(1280, "light", async stalePage => {
    await stalePage.route(url => url.pathname === "/api/licenses/inventory", async route => {
      const full = new URL(route.request().url());
      full.search = "";
      const { response, body } = await fetchFixture(route, full.toString());
      const data = body.data;
      const licenses = data.licenses.filter(row => row.id !== "demo-license-658");
      const indexedAt = new Date(Date.parse(data.indexedAt) - 86_400_000).toISOString();
      body.data = {
        ...data,
        licenses,
        indexedAt,
        providerTotal: licenses.length,
        counts: { ...data.counts, all: licenses.length },
        coverage: { ...data.coverage, indexedAt, indexedCount: licenses.length, providerTotal: licenses.length },
      };
      await route.fulfill({ response, json: body });
    });
  });
  await stale.page.getByRole("link", { name: "Licenses", exact: true }).click();
  await stale.page.getByText("999 of 999 licenses shown", { exact: true }).waitFor();
  await stale.page.getByRole("button", { name: "Search NodeHub", exact: true }).click();
  const staleSearch = stale.page.getByRole("combobox", { name: "Search licenses and pages" });
  await staleSearch.fill("-658");
  await stale.page.getByRole("option", { name: /Cedar · License 658/ }).waitFor();
  await staleSearch.press("Enter");
  await stale.page.getByRole("heading", { name: "Cedar · License 658", exact: true }).waitFor();
  await stale.context.close();

  assert.deepEqual(errors, []);
  console.log("Verified Overview, desktop and mobile license preview, combined license status filters, table options, and global search at 375, 768, 1280, and 1440px.");
} finally {
  await browser.close();
}
