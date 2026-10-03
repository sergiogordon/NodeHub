// Local-only browser verification. Browser dependencies stay outside the project.
/* global document */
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
  assert.deepEqual(errors, []);
  const result = { mode: "local-synthetic-only", browser: "headless Chromium", passes: passes.map(({ name, share, licenseId }) => ({ name, unoSharePercentage: 100 - share, uloSharePercentage: share, licenseId })), asymmetricProviderUnoConversions: [55, 75], repeatedCancelledEdits: true, rotationPreservesPause: true, pauseResume: true, staleEditRecovery: true, lostSaveResponseRecovery: true, lostCreateResponseRecovery: true, repeatedUncertainCreateBlocked: true, errors, views };
  writeFileSync(resolve(evidence, "browser-check.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result));
} finally { await browser.close(); }
