// Local synthetic BFF only: failed initial reads must never become creates.
/* global document, window */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const executablePath = process.env.BROWSER_EXECUTABLE_PATH;
if (!modulePath || !executablePath) throw new Error("Set PLAYWRIGHT_MODULE_PATH and BROWSER_EXECUTABLE_PATH");
const { chromium } = await import(pathToFileURL(resolve(modulePath)).href);
const evidence = resolve(process.env.LICENSE_PASS_EVIDENCE_DIR ?? "artifacts/license-pass-load");
mkdirSync(evidence, { recursive: true });
const base = "http://127.0.0.1:8897";
const browser = await chromium.launch({ executablePath, headless: true });
const views = [];
try {
  for (const width of [375, 768, 1280, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 1100 } });
    try {
      let failRead = true, posts = 0;
      const errors = [];
      await context.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      await context.route("**/api/license-pass/passes**", route => {
        if (route.request().method() === "POST") posts++;
        if (failRead && route.request().method() === "GET") return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "SYNTHETIC_READ_UNAVAILABLE" } }) });
        return route.fallback();
      });
      const page = await context.newPage();
      page.on("pageerror", error => errors.push(error.message));
      const button = name => page.getByRole("button", { name, exact: true });
      await page.goto(base + "/#/license-pass");
      if (await button("Continue with essential cookies").isVisible()) await button("Continue with essential cookies").click();
      await page.getByRole("alert").filter({ hasText: "NodeHub could not" }).waitFor();
      await page.locator("#license-pass-name").fill(`Load recovery ${width}`);
      assert.equal(await button("New License Pass").isDisabled(), true);
      assert.equal(await button("Create paused pass").isDisabled(), true);
      await button("Create paused pass").evaluate(element => { element.click(); element.click(); });
      assert.equal(posts, 0);
      await page.locator(".license-pass-settings-section").screenshot({ path: resolve(evidence, `failed-load-${width}.png`) });
      failRead = false;
      await button("Refresh pass").click();
      await button("New License Pass").waitFor();
      await page.waitForFunction(() => ![...document.querySelectorAll("button")].find(element => element.textContent.trim() === "New License Pass")?.disabled);
      await button("New License Pass").click();
      await page.locator("#license-pass-name").fill(`Load recovery ${width}`);
      const created = page.waitForResponse(response => response.url().endsWith("/api/license-pass/passes") && response.request().method() === "POST");
      await button("Create paused pass").click();
      const response = await created;
      assert.equal(response.status(), 200);
      const data = (await response.json()).data;
      assert.equal(data.widget.state, "closed");
      assert.equal(data.widget.hardLimit, 0);
      assert.equal(data.widget.hasToken, false);
      assert.equal(data.pool.total, 0);
      assert.equal(data.admissions, 0);
      assert.equal(posts, 1);
      await button("Save configuration").waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await page.locator(".license-pass-settings-section").screenshot({ path: resolve(evidence, `recovered-load-${width}.png`) });
      assert.deepEqual(errors, []);
      views.push({ width, failedReadPosts: 0, confirmedReadCreatePosts: posts, paused: true, hardLimit: 0, pool: 0, token: false, errors, overflow: false });
    } finally { await context.close(); }
  }
  const report = { mode: "local-synthetic-only", failedInitialLoadBlocksAllMutations: true, confirmedReadAllowsExplicitCreate: true, views };
  writeFileSync(resolve(evidence, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
} finally { await browser.close(); }
