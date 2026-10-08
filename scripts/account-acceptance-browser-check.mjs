// Local UI/BFF/SQLite only. External Google and Unetwork responses are synthetic.
/* global document, requestAnimationFrame */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createServer as createViteServer } from "vite";
import { knowledgeHarness, syntheticPNG } from "../server/fixtures/knowledge-harness.mjs";
import { configureSyntheticGoogle } from "../server/fixtures/google-ocr.mjs";
const { chromium } = await import(pathToFileURL(process.env.PW_MODULE ?? `${process.cwd()}/.browser-tools/node_modules/playwright/index.mjs`).href);
const out = "artifacts/account-acceptance";
await mkdir(out, { recursive: true });
const probe = createServer();
await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const h = await knowledgeHarness({ origin, guideGate: true });
await configureSyntheticGoogle(h, { accept: false });
const bff = createServer((req, res) => h.handler()(req, res));
await new Promise(resolve => bff.listen(0, "127.0.0.1", resolve));
let vite, browser;
const report = { checks: [], layouts: [], browserErrors: [], externalRequests: [] };
try {
  vite = await createViteServer({
    cacheDir: `${process.cwd()}/node_modules/.vite-acceptance`,
    plugins: [{ name: "account-acceptance-local", configureServer(server) {
      server.middlewares.use("/privacy-test", async (_req, res) => {
        res.setHeader("content-type", "text/html");
        res.end(await vite.transformIndexHtml("/privacy-test", `<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local account privacy acceptance</title></head><body><div id="root"></div><script type="module">import React from 'react';import{createRoot}from'react-dom/client';import{AccountAcceptance}from'/src/components/account-acceptance.tsx';import{LunaKnowledge}from'/src/components/luna-knowledge.tsx';import'/src/index.css';createRoot(document.getElementById('root')).render(React.createElement('main',{className:'mx-auto max-w-4xl p-4'},React.createElement(AccountAcceptance,{onUnauthorized:()=>{throw Error('Unexpected revoked UI session')}},React.createElement(LunaKnowledge))));</script></body></html>`));
      });
    } }],
    server: { host: "127.0.0.1", port, strictPort: true, proxy: { "/api": { target: `http://127.0.0.1:${bff.address().port}`, changeOrigin: false } } },
  });
  await vite.listen();
  browser = await chromium.launch({ ...(process.env.PW_EXECUTABLE_PATH ? { executablePath: process.env.PW_EXECUTABLE_PATH } : { channel: process.env.PW_CHANNEL ?? "chrome" }), headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
  await context.addCookies(h.state.cookie.split("; ").map(c => ({ name: c.split("=")[0], value: c.slice(c.indexOf("=") + 1), url: origin, httpOnly: true, sameSite: "Lax" })));
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", e => report.browserErrors.push(e.message));
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.fallback() : (report.externalRequests.push(route.request().url()), route.abort("blockedbyclient")));
  await page.goto(origin + "/privacy-test");
  await page.getByRole("button", { name: "Accept terms and allow Google OCR", exact: true }).waitFor({ state: "visible" });
  await page.waitForFunction(() => !document.querySelector("button")?.disabled);
  assert.equal(await page.locator('input[type="file"]').count(), 0, "first sign-in must show explicit review before uploads");
  for (const width of [375, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 1100 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    await page.screenshot({ path: `${out}/disclosure-${width}.png`, fullPage: true });
    report.layouts.push({ width, disclosure: "fits" });
  }
  report.checks.push("Existing-user review, clear versioned disclosure and responsive layout at four widths");
  await page.getByRole("button", { name: "Accept terms without Google OCR", exact: true }).click();
  await page.getByText("Google OCR permission declined or withdrawn", { exact: true }).waitFor();
  await page.getByLabel("Private screenshot or PDF").waitFor();
  assert.equal(await page.getByRole("button", { name: "Extract private source", exact: true }).isEnabled(), false);
  report.checks.push("Decline keeps workspace available and OCR permission off");
  await page.getByRole("button", { name: "Privacy choices", exact: true }).first().click();
  await page.getByRole("button", { name: "Accept terms and allow Google OCR", exact: true }).click();
  await page.getByText("Google OCR privacy acceptance saved", { exact: true }).waitFor();
  await page.getByText("Your account privacy acceptance covers Google Cloud Vision text extraction", { exact: false }).first().waitFor();
  assert.equal(await page.locator('input[type="checkbox"]').count(), 0, "Google uploads have no consent checkbox");
  for (let i = 1; i <= 2; i++) {
    await page.getByLabel("Private screenshot or PDF").setInputFiles({ name: `synthetic-${i}.png`, mimeType: "image/png", buffer: Buffer.from(syntheticPNG, "base64") });
    await page.getByRole("button", { name: "Extract private source", exact: true }).click();
    await page.waitForFunction(count => [...document.querySelectorAll("p")].filter(p => p.textContent.trim() === "Import: review").length === count, i);
  }
  assert.equal(h.state.googleCalls.length, 2); assert.equal(h.state.calls.length, 0);
  report.checks.push("Two uploads after acceptance use no checkbox, only mocked Google OCR and no fallback");
  await page.reload();
  await page.getByText("Google OCR privacy acceptance saved", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Accept terms and allow Google OCR", exact: true }).count(), 0);
  report.checks.push("Reload retains real account acceptance without another upload checkbox");
  // Capture a stale GET, then release it after a successful withdrawal.
  let release, started;
  const startedPromise = new Promise(resolve => { started = resolve; });
  const releasePromise = new Promise(resolve => { release = resolve; });
  let delayNext = true;
  await page.route("**/api/account/acceptance", async route => {
    if (route.request().method() !== "GET" || !delayNext) return route.fallback();
    delayNext = false;
    const response = await route.fetch(); started(); await releasePromise; await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "Privacy choices", exact: true }).first().click();
  await startedPromise;
  await page.getByRole("button", { name: "Withdraw Google OCR permission", exact: true }).click();
  await page.getByText("Google OCR permission declined or withdrawn", { exact: true }).waitFor();
  release();
  await page.waitForLoadState("networkidle");
  assert.equal(await page.getByText("Google OCR privacy acceptance saved", { exact: true }).count(), 0);
  await page.getByLabel("Private screenshot or PDF").setInputFiles({ name: "synthetic-declined.png", mimeType: "image/png", buffer: Buffer.from(syntheticPNG, "base64") });
  assert.equal(await page.getByRole("button", { name: "Extract private source", exact: true }).isEnabled(), false);
  assert.equal(h.state.googleCalls.length, 2);
  report.checks.push("Withdrawal refreshes upload metadata and late old status cannot restore permission");
  for (const width of [375, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 1100 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    await page.screenshot({ path: `${out}/uploads-${width}.png`, fullPage: true });
  }
  assert.deepEqual(report.browserErrors, []); assert.deepEqual(report.externalRequests, []);
  const audit = (await h.db.prepare("SELECT google_decision FROM account_acceptance_events ORDER BY rowid").all()).results;
  assert.deepEqual(audit.map(r => r.google_decision), ["declined", "accepted", "revoked"]);
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close(); await vite?.close(); await new Promise(resolve => bff.close(resolve)); h.db.close();
}
