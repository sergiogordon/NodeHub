// Local-only browser verification. Browser dependencies stay outside the project.
/* global document, window */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const executablePath = process.env.BROWSER_EXECUTABLE_PATH;
if (!modulePath || !executablePath) throw new Error("Set PLAYWRIGHT_MODULE_PATH and BROWSER_EXECUTABLE_PATH for the installed browser tools");
const { chromium } = await import(pathToFileURL(resolve(modulePath)).href);
const evidence = resolve(process.env.LICENSE_PASS_EVIDENCE_DIR ?? "docs/evidence/license-pass");
mkdirSync(evidence, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  // The fixture page can only contact its loopback server, even for assets.
  await context.route("**/*", route => new URL(route.request().url()).origin === "http://127.0.0.1:8897" ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const button = name => page.getByRole("button", { name, exact: true });
  const waitIdle = () => button("Save configuration").waitFor({ state: "visible" });
  const selectedConfig = () => page.evaluate(async () => {
    const id = document.getElementById("license-pass-select").value;
    return (await (await fetch("/api/license-pass/passes?widgetId=" + id)).json()).data;
  });
  const owner = body => page.evaluate(async body => {
    const response = await fetch("/api/license-pass/passes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) throw Error("Fixture owner route " + response.status);
    return (await response.json()).data;
  }, body);
  const selectPass = async id => {
    await page.locator("#license-pass-select").selectOption(id);
    await page.waitForFunction(id => document.getElementById("license-pass-select")?.value === id && !document.querySelector(".loading-line"), id);
  };
  await page.goto("http://127.0.0.1:8897/#/license-pass");
  if (await button("Continue with essential cookies").isVisible()) await button("Continue with essential cookies").click();
  await page.locator(".license-pass-settings-section").waitFor();
  const passes = [];
  for (const [name, share, providerUno, duration, uptime, limit, licenseId] of [["Partner A", 25, 75, 3, 60, 5, "fixture-pass-license-1"], ["Partner B", 70, 30, 6, 75, 8, "fixture-pass-license-2"]]) {
    await button("New License Pass").click();
    for (const [id, value] of [["name", name], ["share", share], ["duration", duration], ["uptime", uptime], ["origins", `https://${name.endsWith("A") ? "alpha" : "beta"}.example`], ["limit", limit], ["expiry", "2026-12-31T23:59"]]) await page.locator(`#license-pass-${id}`).fill(String(value));
    if (share <= 50) await page.locator("#license-pass-marketplace").check();
    const creation = page.waitForResponse(response => response.url().endsWith("/api/license-pass/passes") && response.request().method() === "POST");
    await button("Create paused pass").click();
    assert.equal((await creation).request().postDataJSON().leaseTerms.sharePercentage, providerUno, "ULO input must become the independently established provider UNO value");
    await waitIdle();
    const config = await selectedConfig();
    assert.equal(config.terms.sharePercentage, providerUno, "provider sharePercentage stores UNO, while the input edits ULO");
    assert.equal(config.terms.unoSharePercentage, providerUno);
    assert.equal(config.terms.uloSharePercentage, share);
    assert.equal(config.terms.durationMonths, duration);
    assert.equal(config.terms.minUptimePercentage, uptime);
    assert.equal(config.terms.marketplaceOn, share <= 50);
    assert.equal(config.widget.state, "closed");
    assert.equal(config.widget.hardLimit, limit);
    assert.equal(config.widget.passExpiresAt, "2026-12-31T23:59:00.000Z");
    await owner({ action: "add-pool", widgetId: config.widget.widgetId, expectedRevision: config.widget.revision, licenseIds: [licenseId] });
    passes.push({ id: config.widget.widgetId, name, share, licenseId });
    await page.reload();
    await page.locator(".license-pass-settings-section").waitFor();
    await selectPass(config.widget.widgetId);
  }
  assert.equal((await selectedConfig()).passes.length, 2);
  for (const pass of passes) {
    await selectPass(pass.id);
    assert.equal(await page.locator("#license-pass-share").inputValue(), String(pass.share));
    assert.equal((await selectedConfig()).poolEntries[0].licenseId, pass.licenseId);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await page.locator("#license-pass-name").fill("Cancelled edit");
      await page.locator("#license-pass-share").fill("45");
      await button("Cancel edits").click();
      assert.equal(await page.locator("#license-pass-name").inputValue(), pass.name);
      assert.equal(await page.locator("#license-pass-share").inputValue(), String(pass.share));
    }
  }
  await selectPass(passes[0].id);
  for (const [uloInput, expectedUno] of [[45, 55], [25, 75]]) {
    await page.locator("#license-pass-share").fill(String(uloInput));
    const saved = page.waitForResponse(response => response.url().endsWith("/api/license-pass/passes") && response.request().method() === "POST");
    await button("Save configuration").click();
    const response = await saved;
    assert.equal(response.request().postDataJSON().leaseTerms.sharePercentage, expectedUno);
    const data = (await response.json()).data;
    assert.equal(data.terms.unoSharePercentage, expectedUno);
    assert.equal(data.terms.uloSharePercentage, uloInput);
    await page.waitForFunction(() => ![...document.querySelectorAll("button")].find(button => button.textContent.trim() === "Save configuration")?.disabled);
  }
  await button("Create integration token").click();
  await page.locator(".license-pass-snippet").waitFor();
  const first = await page.locator(".license-pass-token-callout code").textContent();
  await button("Rotate integration token").click();
  await page.waitForFunction(first => document.querySelector(".license-pass-token-callout code")?.textContent !== first, first);
  assert.equal((await selectedConfig()).widget.state, "closed", "token rotation must preserve pause");
  await button("Resume pass").click();
  await button("Pause pass").waitFor();
  await button("Pause pass").click();
  await button("Resume pass").waitFor();
  await button("Cancel edits").click();
  assert.equal(await page.locator(".license-pass-snippet").count(), 0, "screenshots contain no tokens");
  // A second owner tab changes the actual fixture store, then the first tab
  // submits its stale revision. Recovery must read the winner before any retry.
  const beforeConflict = await selectedConfig();
  await owner({ action: "save", widgetId: passes[0].id, expectedRevision: beforeConflict.widget.revision, name: "Other tab saved" });
  await page.locator("#license-pass-name").fill("Stale overwrite");
  await button("Save configuration").click();
  await page.getByRole("alert").filter({ hasText: "Refresh the pass" }).waitFor();
  assert.equal(await button("Save configuration").isDisabled(), true);
  assert.equal((await selectedConfig()).widget.name, "Other tab saved");
  await button("Refresh pass").click();
  await waitIdle();
  assert.equal(await page.locator("#license-pass-name").inputValue(), "Other tab saved");

  // Lose the browser response only after the real BFF has saved the command.
  // This is an uncertain outcome, so repeated clicks must stay blocked until a
  // fresh owner read. In particular, a lost create cannot spawn another pass.
  let loseAction = "save", interruptedCommands = 0;
  await page.route("**/api/license-pass/passes", async route => {
    const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
    if (body?.action === loseAction) {
      loseAction = null;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      interruptedCommands++;
      return route.abort("connectionfailed");
    }
    return route.fallback();
  });
  await page.locator("#license-pass-name").fill("Saved despite interrupted response");
  await button("Save configuration").click();
  await page.getByRole("alert").filter({ hasText: "Refresh the pass" }).waitFor();
  assert.equal(await button("Save configuration").isDisabled(), true);
  assert.equal((await selectedConfig()).widget.name, "Saved despite interrupted response");
  await button("Refresh pass").click();
  await waitIdle();
  assert.equal(await page.locator("#license-pass-name").inputValue(), "Saved despite interrupted response");
  await page.locator("#license-pass-name").fill(passes[0].name);
  await button("Save configuration").click();
  await page.waitForFunction(() => document.querySelector("#license-pass-select option:checked")?.textContent.startsWith("Partner A"));
  loseAction = "create";
  await button("New License Pass").click();
  await page.locator("#license-pass-name").fill("Interrupted creation");
  await button("Create paused pass").click();
  await page.getByRole("alert").filter({ hasText: "Refresh the pass" }).waitFor();
  assert.equal(await button("Create paused pass").isDisabled(), true);
  await button("Create paused pass").evaluate(element => { element.click(); element.click(); });
  assert.equal(interruptedCommands, 2);
  await button("Refresh pass").click();
  await waitIdle();
  const recovered = await selectedConfig();
  assert.equal(recovered.passes.length, 3);
  assert.equal(recovered.passes.filter(pass => pass.name === "Interrupted creation").length, 1);
  assert.equal(recovered.passes.find(pass => pass.name === "Interrupted creation").state, "closed");

  // Activity belongs to the last successfully loaded pass. Fail one refresh to
  // prove that stale ambiguous rows cannot still be reconciled; then hold a
  // reconciliation while closing/reopening the disclosure to expose duplicate
  // reads and stuck loading state without touching provider routes.
  await selectPass(passes[0].id);
  const activityReads = [];
  let activityState = "ambiguous";
  let failActivityRead = false;
  let reconcileStarted;
  let releaseReconcile;
  let holdReconcile = false;
  const reconcileEntered = new Promise(resolve => { reconcileStarted = resolve; });
  const reconcileRelease = new Promise(resolve => { releaseReconcile = resolve; });
  const activityEnvelope = state => ({ version: 1, route: "/api/license-pass/activity", state: "ok", data: {
    allocations: [{ reservationId: "reservation-synthetic-1234", state, reason: state === "ambiguous" ? "PROVIDER_OUTCOME_AMBIGUOUS" : "READBACK_CONFIRMED", leaseStartsAt: null, leaseEndsAt: state === "issued" ? "2026-10-17T00:00:00.000Z" : null, uloSharePercentage: state === "issued" ? 50 : null, unoSharePercentage: state === "issued" ? 50 : null, minimumUptimePercentage: state === "issued" ? 30 : null, createdAt: "2026-10-10T00:00:00.000Z", updatedAt: "2026-10-10T00:00:01.000Z", reconciledAt: state === "issued" ? "2026-10-10T00:00:01.000Z" : null }],
    reservations: [], jobs: [],
  } });
  await page.route("**/api/license-pass/activity**", async route => {
    const widgetId = new URL(route.request().url()).searchParams.get("widgetId");
    activityReads.push(widgetId);
    if (failActivityRead) {
      failActivityRead = false;
      return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "LICENSE_PASS_ACTIVITY_UNAVAILABLE" } }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(activityEnvelope(activityState)) });
  });
  await page.route("**/api/license-pass/reconcile", async route => {
    if (holdReconcile) {
      holdReconcile = false;
      reconcileStarted();
      await reconcileRelease;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ version: 1, route: "/api/license-pass/reconcile", state: "ok", data: { reservationId: "reservation-synthetic-1234", state: "issued", reconciledAt: "2026-10-10T00:00:01.000Z" } }) });
    }
    return route.fallback();
  });
  const disclosure = page.locator(".license-pass-activity-disclosure");
  const summary = disclosure.locator("summary");
  await summary.click();
  await button("Reconcile").waitFor();
  assert.equal(activityReads.at(-1), passes[0].id);
  failActivityRead = true;
  await button("Refresh activity").click();
  await page.getByRole("alert").filter({ hasText: "NodeHub could not save this dispenser change." }).waitFor();
  assert.equal(await button("Reconcile").count(), 0, "a failed activity refresh must remove stale ambiguous actions");
  await summary.click();
  await summary.click();
  await button("Reconcile").waitFor();
  activityState = "issued";
  holdReconcile = true;
  const beforeReconcileReads = activityReads.length;
  await button("Reconcile").click();
  await reconcileEntered;
  await summary.click();
  await summary.click();
  assert.equal(activityReads.length, beforeReconcileReads, "closing and reopening during reconciliation must not start another activity read");
  releaseReconcile();
  await page.getByText("Reconciliation completed and activity was refreshed.", { exact: true }).waitFor();
  await page.waitForFunction(() => ![...document.querySelectorAll("button")].some(button => button.textContent.trim() === "Reconcile"));
  assert.equal(activityReads.length, beforeReconcileReads + 1, "reconciliation performs one authoritative post-check refresh");
  assert.equal(activityReads.at(-1), passes[0].id);

  // A failed pass-B read must keep pass A's config and activity scope paired.
  let failPassReadId = null;
  await page.route("**/api/license-pass/passes**", async route => {
    const requestUrl = new URL(route.request().url());
    if (route.request().method() === "GET" && failPassReadId && requestUrl.searchParams.get("widgetId") === failPassReadId) {
      failPassReadId = null;
      return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "LICENSE_PASS_CONFIG_UNAVAILABLE" } }) });
    }
    return route.fallback();
  });
  await summary.click();
  failPassReadId = passes[1].id;
  const failedPassRead = page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).searchParams.get("widgetId") === passes[1].id);
  await page.locator("#license-pass-select").selectOption(passes[1].id);
  assert.equal((await failedPassRead).status(), 503);
  await page.waitForFunction(id => document.getElementById("license-pass-select")?.value === id && !document.querySelector(".loading-line"), passes[0].id);
  assert.equal(await page.locator("#license-pass-select").inputValue(), passes[0].id);
  await summary.click();
  const activityReadsBeforeFailedSwitchRefresh = activityReads.length;
  const scopedActivityRefresh = page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === "/api/license-pass/activity" && new URL(response.url()).searchParams.get("widgetId") === passes[0].id);
  await button("Refresh activity").click();
  await scopedActivityRefresh;
  assert.equal(activityReads.length, activityReadsBeforeFailedSwitchRefresh + 1);
  assert.equal(activityReads.at(-1), passes[0].id, "activity refresh after a failed pass switch must remain scoped to the visible pass");

  await selectPass(passes[0].id);
  const views = [];
  for (const width of [375, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 1100 });
    await selectPass(width < 1000 ? passes[1].id : passes[0].id);
    const dimensions = await page.evaluate(() => ({ document: document.documentElement.scrollWidth, controls: [...document.querySelectorAll(".license-pass-settings-section input,.license-pass-settings-section textarea,.license-pass-settings-section select")].map(e => ({ left: e.getBoundingClientRect().left, right: e.getBoundingClientRect().right })) }));
    assert.ok(dimensions.document <= width, `page overflow at ${width}`);
    assert.ok(dimensions.controls.every(e => e.left >= 0 && e.right <= width), `controls overflow at ${width}`);
    await page.locator(".license-pass-settings-section").screenshot({ path: resolve(evidence, `portal-${width}.png`) });
    views.push({ width, overflow: false, screenshot: `portal-${width}.png` });
  }
  // Exercise the actual Licenses -> License Pass handoff against an intentionally
  // small synthetic catalog. The selected license is one the real local BFF
  // fixture owns. Pool commands still reach that BFF; only the read-only catalog
  // is simulated, and the initial pass read is held to expose the async reset.
  const beforeHandoff = await selectedConfig();
  await owner({ action: "remove-pool", widgetId: passes[0].id, expectedRevision: beforeHandoff.widget.revision, entryIds: [beforeHandoff.poolEntries[0].entryId] });
  const handoffContext = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  await handoffContext.route("**/*", route => new URL(route.request().url()).origin === "http://127.0.0.1:8897" ? route.continue() : route.abort());
  const handoffPage = await handoffContext.newPage();
  handoffPage.on("pageerror", error => errors.push(error.message));
  await handoffPage.route(/\/api\/licenses\/inventory(?:\?.*)?$/, route => {
    const licenses = passes.map(({ licenseId }, index) => ({ id: licenseId, alias: `Synthetic handoff ${index + 1}`, isBound: false, isLeased: false, flagged: false, inTransit: false }));
    const fetchedAt = new Date().toISOString();
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ version: 1, route: "/api/licenses/inventory", state: "ok", sources: [], data: {
      source: "synthetic-fixture", delivery: "full", licenses, groups: [], groupsError: null, activationCredits: 0,
      summary: { totalLicensesCount: 2, activeLicensesCount: 0, leasedLicensesCount: 0, boundLicensesCount: 0 },
      providerTotal: 2, indexedAt: fetchedAt, fetchedAt, counts: { all: 2, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 },
      coverage: { state: "complete", indexedCount: 2, providerTotal: 2, indexedAt: fetchedAt, detailsComplete: true, metadataComplete: true },
    } }) });
  });
  let releasePassRead;
  const heldPassRead = new Promise(resolve => { releasePassRead = resolve; });
  let holdInitialRead = true;
  await handoffPage.route("**/api/license-pass/passes**", async route => {
    if (holdInitialRead && route.request().method() === "GET") {
      holdInitialRead = false;
      await heldPassRead;
    }
    return route.fallback();
  });
  const handoffButton = name => handoffPage.getByRole("button", { name, exact: true });
  try {
    await handoffPage.goto("http://127.0.0.1:8897/#/licenses");
    if (await handoffButton("Continue with essential cookies").isVisible()) await handoffButton("Continue with essential cookies").click();
    await handoffPage.getByRole("checkbox", { name: "Select Synthetic handoff 1", exact: true }).check();
    await handoffButton("Add to pool").click();
    await handoffPage.getByText("Loading durable dispenser configuration…", { exact: true }).waitFor();
    releasePassRead();
    await handoffPage.locator(".license-pass-settings-section").waitFor();
    const picked = () => handoffPage.getByRole("checkbox", { name: "Deselect Synthetic handoff 1 for pool configuration", exact: true });
    assert.equal(await picked().isChecked(), true, "the late initial read must preserve handed-off rows");
    assert.equal(await handoffButton("Add selected to pool").isEnabled(), true);
    await handoffButton("Refresh pass").click();
    await handoffPage.locator(".license-pass-settings-section").waitFor();
    assert.equal(await picked().isChecked(), true, "refresh must preserve the account-scoped handoff");
    await handoffButton("New License Pass").click();
    await handoffPage.locator("#license-pass-name").fill("Handoff destination");
    await handoffButton("Create paused pass").click();
    await handoffButton("Save configuration").waitFor();
    assert.equal(await picked().isChecked(), true, "creating the destination must retain the selected licenses");
    await handoffPage.locator("#license-pass-name").fill("Canceled destination edit");
    await handoffButton("Cancel edits").click();
    assert.equal(await picked().isChecked(), true, "canceling form edits must preserve the handoff");
    await handoffPage.locator(".license-pass-inventory-panel").screenshot({ path: resolve(evidence, "handoff-selected.png") });
    const addedHandoff = handoffPage.waitForResponse(response => response.url().endsWith("/api/license-pass/passes") && response.request().postDataJSON()?.action === "add-pool");
    await handoffButton("Add selected to pool").click();
    const handoffResponse = await addedHandoff;
    assert.equal(handoffResponse.status(), 200);
    const destination = (await handoffResponse.json()).data;
    assert.deepEqual(destination.poolEntries.map(entry => entry.licenseId), [passes[0].licenseId]);
    await handoffPage.waitForFunction(() => document.querySelector(".license-pass-selection-summary strong")?.textContent === "0 selected");
    await handoffPage.evaluate(() => { window.location.hash = "#/licenses"; });
    assert.equal(await handoffPage.getByRole("checkbox", { name: "Select Synthetic handoff 1", exact: true }).isChecked(), false, "successful pool addition clears the shared handoff");
  } finally { releasePassRead(); await handoffContext.close(); }
  assert.deepEqual(errors, []);
  const result = { mode: "local-synthetic-only", browser: "headless Chromium", passes: passes.map(({ name, share, licenseId }) => ({ name, unoSharePercentage: 100 - share, uloSharePercentage: share, licenseId })), asymmetricProviderUnoConversions: [55, 75], repeatedCancelledEdits: true, rotationPreservesPause: true, pauseResume: true, staleEditRecovery: true, lostSaveResponseRecovery: true, lostCreateResponseRecovery: true, repeatedUncertainCreateBlocked: true, failedActivityRefreshClearsStaleActions: true, reconciliationDisclosureRaceSafe: true, failedPassSwitchKeepsActivityScope: true, asyncLicenseHandoffPreserved: true, handoffSurvivesRefreshCreateAndCancel: true, handoffPoolAdditionClearsSelection: true, activityReads, errors, views };
  writeFileSync(resolve(evidence, "browser-check.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result));
} finally { await browser.close(); }
