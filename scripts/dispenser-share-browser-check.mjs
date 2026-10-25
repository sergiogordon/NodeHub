// Synthetic local preview only. Blocks every request outside loopback.
/* global document, window */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { createBffRequestHandler } from "../server/bff.mjs";
import { createStaticSite } from "../server/static-site.mjs";
import { createNodeRequestHandler } from "../server/runtime/node-runtime.mjs";

const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
const executablePath = process.env.BROWSER_EXECUTABLE_PATH;
if (!modulePath || !executablePath) throw new Error("Set PLAYWRIGHT_MODULE_PATH and BROWSER_EXECUTABLE_PATH");
const { chromium } = await import(pathToFileURL(resolve(modulePath)).href);
const server = createServer();
await new Promise(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
const host = `127.0.0.1:${server.address().port}`;
const base = `http://${host}`;
const api = createBffRequestHandler({
  env: { NODE_ENV: "development", BFF_MODE: "fixture", BFF_DEMO_SESSION: "1", UNETWORK_ALLOWED_ORIGINS: base, NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1" },
  upstreamFetch: async () => { throw Error("SYNTHETIC_DISPENSER_PROVIDER_FORBIDDEN"); },
});
const handler = createNodeRequestHandler({ api, site: createStaticSite(fileURLToPath(new URL("../dist", import.meta.url))), host });
server.on("request", (req, res) => {
  Promise.resolve(handler(req, res)).catch(() => { res.writeHead(500); res.end(); });
});
const evidence = resolve(process.env.LICENSE_PASS_EVIDENCE_DIR ?? "artifacts/dispenser-share");
const baseline = process.env.DISPENSER_BASELINE === "1";
const existingStock = process.env.DISPENSER_EXISTING_STOCK === "1";
mkdirSync(evidence, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const views = [];
try {
  for (const width of [375, 768, 1280, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 1100 }, permissions: ["clipboard-read", "clipboard-write"] });
    try {
      const errors = [], externalRequests = [], mutations = [];
      let hideToken = false;
      await context.route("**/*", route => {
        if (new URL(route.request().url()).origin === base) return route.continue();
        externalRequests.push(route.request().url());
        return route.abort();
      });
      await context.route("**/api/license-pass/passes**", async route => {
        if (route.request().method() === "POST") mutations.push(route.request().postDataJSON().action);
        if (route.request().method() === "GET" || route.request().method() === "POST") {
          const response = await route.fetch();
          const body = await response.json();
          if (body.data?.widget) body.data.widget.readyLeaseLimit = 0;
          if (body.data && existingStock) body.data.existingCodesOnly = true;
          if (hideToken && body.data) body.data.token = null;
          return route.fulfill({ response, json: body });
        }
        return route.fallback();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      page.on("pageerror", error => errors.push(error.message));
      const capture = async name => {
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all(document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation => animation.finished.catch(() => {})));
        });
        await page.screenshot({ fullPage: true, path: resolve(evidence, name) });
      };
      const button = name => page.getByRole("button", { name, exact: true });
      await page.goto(base + "/#/license-pass");
      if (await button("Continue with essential cookies").isVisible()) await button("Continue with essential cookies").click();
      await page.locator(".license-pass-onboarding, .license-pass-operator").first().waitFor().catch(async error => { console.error((await page.locator("body").innerText()).slice(-8000)); throw error; });
      const create = button("Create my dispenser");
      if (await create.isVisible()) await create.click();
      const operator = page.locator(".license-pass-operator");
      await operator.waitFor();
      assert.equal(await page.locator(".license-pass-settings-drawer").getAttribute("open"), null);
      assert.equal(await page.locator(".license-pass-operator-handoff > .license-pass-manual-setup").getAttribute("open"), null);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await capture(`${baseline ? "before" : "after"}-${width}.png`);
      if (!baseline) {
        const linkTab = page.getByRole("tab", { name: "Public link", exact: true });
        const embedTab = page.getByRole("tab", { name: "Embed on your website", exact: true });
        assert.equal(await linkTab.getAttribute("aria-selected"), "true");
        assert.ok(!(await operator.innerText()).includes("demo-fake-not-a-real-secret-"), "Token is masked until explicitly revealed");
        await button("Copy public link").click();
        const link = await page.evaluate(() => navigator.clipboard.readText());
        assert.ok(link.startsWith(`${base}/api/public/license-pass/hosted/demo-fake-not-a-real-secret-`));
        const token = link.split("/").at(-1);
        await button("Reveal Public link").click();
        assert.ok((await operator.innerText()).includes(link));
        await button("Hide Public link").click();
        await linkTab.focus();
        await page.keyboard.press("ArrowRight");
        assert.equal(await embedTab.getAttribute("aria-selected"), "true");
        assert.equal(await embedTab.evaluate(element => element === document.activeElement), true);
        await button("Copy website embed").click();
        const embed = await page.evaluate(() => navigator.clipboard.readText());
        assert.ok(embed.includes(`data-token="${token}"`));
        assert.ok(embed.includes(`${base}/widget.js`));
        await capture(`embed-${width}.png`);
        await embedTab.focus();
        await page.keyboard.press("Home");
        assert.equal(await linkTab.getAttribute("aria-selected"), "true");
        await page.keyboard.press("End");
        assert.equal(await embedTab.getAttribute("aria-selected"), "true");
        await page.locator(".license-pass-operator-handoff > .license-pass-manual-setup > summary").click();
        await button("Copy for your AI agent").click();
        const prompt = await page.evaluate(() => navigator.clipboard.readText());
        assert.ok(prompt.includes("$NODEHUB_LICENSE_PASS_TOKEN"));
        assert.ok(!prompt.includes(token), "AI prompt must never disclose the token");
        await page.locator(".license-pass-more > summary").click();
        for (const name of ["Refresh inventory", "Refresh pass", "Bind token"]) assert.equal(await button(name).isVisible(), true);
        if (existingStock) {
          await page.locator(".license-pass-more-panel summary").filter({ hasText: "Stock existing codes" }).click();
          await page.getByLabel("License IDs (up to 25)", { exact: true }).fill("synthetic-license-one\nsynthetic-license-two");
          assert.equal(await button("Verify and stock codes").isDisabled(), true);
          await page.getByRole("checkbox", { name: "These licenses are removed from other active dispensers." }).check();
          assert.equal(await button("Verify and stock codes").isDisabled(), false);
          await capture(`stock-form-${width}.png`);
          await page.locator(".license-pass-more-panel summary").filter({ hasText: "Stock existing codes" }).click();
        }
        await button("Rotate integration token").click();
        const confirmation = page.getByRole("group", { name: "Rotate integration token", exact: true });
        await confirmation.waitFor();
        assert.equal(await confirmation.evaluate(element => element === document.activeElement), true);
        await button("Keep current token").click();
        assert.equal(await confirmation.count(), 0);
        assert.equal(await page.evaluate(token => Object.values(localStorage).concat(Object.values(sessionStorage)).some(value => value.includes(token)), token), false);
        await page.locator(".license-pass-settings-summary").click();
        if (existingStock) {
          await page.locator(".license-pass-advanced-summary").click();
          await page.getByText("Only verified existing codes are delivered.", { exact: false }).waitFor();
        }
        else assert.equal(await page.locator("#license-pass-ready-lease-limit").inputValue(), "0", "A saved disabled ready pool remains disabled");
        await page.locator(".license-pass-settings-summary").click();
        await linkTab.click();
        await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw Error("Synthetic clipboard denial"); }; });
        await button("Copy public link").click();
        await page.getByRole("alert").filter({ hasText: "Could not copy public link" }).waitFor();
        hideToken = true;
        await page.reload();
        await operator.waitFor();
        assert.equal(await button("Copy public link").isDisabled(), true, "A placeholder cannot be copied as a usable link");
        await page.getByText("Use More → Saved integration token", { exact: false }).waitFor();
        await capture(`saved-token-${width}.png`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(externalRequests, []);
      assert.ok(mutations.every(action => action === "wallet-create"), "This check cannot rotate, issue, refresh provider inventory or change a live state");
      views.push({ width, overflow: false, errors, externalRequests: 0, syntheticMutations: mutations, tokenMasked: !baseline, clipboardAndKeyboard: !baseline, savedReadyLeaseLimit: 0 });
    } finally { await context.close(); }
  }
  const report = { mode: "local-synthetic-only", baseline, views };
  writeFileSync(resolve(evidence, `${baseline ? "before" : "after"}-report.json`), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
} finally { await browser.close(); server.closeAllConnections(); await new Promise(resolveClose => server.close(resolveClose)); }
