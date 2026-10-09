// Local UI/BFF/SQLite only. External Google and Unetwork responses are synthetic.
/* global document, requestAnimationFrame */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { isAbsolute } from "node:path";
import { ACCOUNT_DISCLOSURE } from "../src/lib/account-disclosure.mjs";
import { createServer as createViteServer } from "vite";
import { knowledgeHarness, syntheticPNG } from "../server/fixtures/knowledge-harness.mjs";
import { configureSyntheticGoogle } from "../server/fixtures/google-ocr.mjs";
const pw = process.env.PW_MODULE ?? "playwright";
const { chromium } = await import(isAbsolute(pw) ? pathToFileURL(pw).href : pw);
const out = process.env.NODEHUB_ACCEPTANCE_EVIDENCE ?? "artifacts/account-acceptance";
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
  await page.getByLabel("Private screenshot or PDF").waitFor();
  assert.equal(await page.getByRole("heading", { name: "NodeHub terms and privacy", exact: true }).count(), 0, "no login privacy interstitial");
  assert.equal(await page.getByRole("button", { name: "Extract private source", exact: true }).isEnabled(), false);
  assert.equal((await h.call("/api/account/acceptance")).body.data.current, false);
  assert.equal((await h.db.prepare("SELECT count(*) n FROM account_acceptance_events").first()).n, 0);
  report.checks.push("Initial workspace available, no automatic terms/Google login panel and no acceptance inferred");
  for (const width of [375, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 1100 });
    await page.getByRole("button", { name: "Terms and privacy", exact: true }).first().click();
    await page.getByRole("button", { name: "Accept terms and privacy", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Accept terms and allow Google OCR", exact: true }).count(), 0);
    assert.equal(await page.locator('input[type="checkbox"]').count(), 0);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    await page.screenshot({ path: `${out}/disclosure-${width}.png`, fullPage: true });
    report.layouts.push({ width, disclosure: "fits", globalGate: false, googleCheckbox: false });
    await page.getByRole("button", { name: "Close terms and privacy", exact: true }).click();
    await page.getByLabel("Private screenshot or PDF").waitFor();
  }
  report.checks.push("Normal terms review is optional to open, has one affirmative acceptance and fits four widths");
  await page.getByRole("button", { name: "Terms and privacy", exact: true }).first().click();
  await page.getByRole("button", { name: "Accept terms and privacy", exact: true }).click();
  await page.getByText("Your current terms and privacy acceptance covers the disclosed Google Cloud Vision processing", { exact: false }).first().waitFor();
  assert.equal(await page.getByRole("heading", { name: "NodeHub terms and privacy", exact: true }).count(), 0);
  const accepted = (await h.call("/api/account/acceptance")).body.data;
  assert.equal(accepted.current, true); assert.equal(accepted.googleAccepted, true);
  for (const key of ["termsVersion", "privacyVersion", "googleVersion"]) assert.equal(accepted[key], ACCOUNT_DISCLOSURE[key]);
  assert.equal((await h.db.prepare("SELECT action FROM account_acceptance_events ORDER BY rowid").all()).results[0].action, "accept_terms");
  for (let i = 1; i <= 2; i++) {
    await page.getByLabel("Private screenshot or PDF").setInputFiles({ name: `synthetic-${i}.png`, mimeType: "image/png", buffer: Buffer.from(syntheticPNG, "base64") });
    await page.getByRole("button", { name: "Extract private source", exact: true }).click();
    await page.waitForFunction(count => [...document.querySelectorAll("p")].filter(p => p.textContent.trim() === "Import: review").length === count, i);
  }
  assert.equal(h.state.googleCalls.length, 2); assert.equal(h.state.calls.length, 0);
  report.checks.push("Normal affirmative terms records exact action/versions; two synthetic uploads require no dedicated consent checkbox");
  await page.reload();
  await page.getByText("Your current terms and privacy acceptance covers the disclosed Google Cloud Vision processing", { exact: false }).first().waitFor();
  assert.equal(await page.getByRole("heading", { name: "NodeHub terms and privacy", exact: true }).count(), 0);
  report.checks.push("Reload keeps workspace and saved acceptance without a recurring interstitial");
  let release, started;
  const startedPromise = new Promise(resolve => { started = resolve; });
  const releasePromise = new Promise(resolve => { release = resolve; });
  let delayNext = true;
  await page.route("**/api/account/acceptance", async route => {
    if (route.request().method() !== "GET" || !delayNext) return route.fallback();
    delayNext = false;
    const response = await route.fetch(); started(); await releasePromise; await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "Terms and privacy", exact: true }).first().click();
  await startedPromise;
  await page.getByText("Optional Google OCR controls", { exact: true }).click();
  await page.getByRole("button", { name: "Withdraw Google OCR permission", exact: true }).click();
  await page.getByText("Review current Terms and privacy before requesting visual extraction.", { exact: false }).first().waitFor();
  release(); await page.waitForLoadState("networkidle");
  assert.equal((await h.call("/api/account/acceptance")).body.data.googleAccepted, false);
  await page.getByLabel("Private screenshot or PDF").setInputFiles({ name: "synthetic-revoked.png", mimeType: "image/png", buffer: Buffer.from(syntheticPNG, "base64") });
  assert.equal(await page.getByRole("button", { name: "Extract private source", exact: true }).isEnabled(), false);
  assert.equal(h.state.googleCalls.length, 2);
  report.checks.push("Withdrawal blocks uploads and a late old GET cannot restore permission");
  await h.db.prepare("UPDATE account_acceptance SET privacy_version='old-privacy' WHERE account_id=?").bind(h.tenantId).run();
  await page.reload(); await page.getByLabel("Private screenshot or PDF").waitFor();
  assert.equal(await page.getByRole("heading", { name: "NodeHub terms and privacy", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Terms and privacy", exact: true }).first().click();
  await page.getByRole("button", { name: "Accept terms and privacy", exact: true }).click();
  await page.getByRole("heading", { name: "NodeHub terms and privacy", exact: true }).waitFor({ state: "detached" });
  const reaccepted = (await h.call("/api/account/acceptance")).body.data;
  assert.equal(reaccepted.current, true); assert.equal(reaccepted.googleAccepted, false); assert.equal(reaccepted.decision, "revoked");
  await page.getByRole("button", { name: "Terms and privacy", exact: true }).first().click();
  await page.getByText("Optional Google OCR controls", { exact: true }).click();
  await page.getByRole("button", { name: "Restore Google OCR permission", exact: true }).click();
  await page.getByText("Your current terms and privacy acceptance covers the disclosed Google Cloud Vision processing", { exact: false }).first().waitFor();
  assert.equal((await h.call("/api/account/acceptance")).body.data.googleAccepted, true);
  report.checks.push("Updated normal terms preserve prior revocation until a separate optional explicit restore");
  for (const width of [375, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 1100 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    await page.screenshot({ path: `${out}/workspace-${width}.png`, fullPage: true });
  }
  const failurePage = await context.newPage();
  failurePage.on("pageerror", e => report.browserErrors.push(e.message));
  await failurePage.route("**/*", route => new URL(route.request().url()).origin === origin ? route.fallback() : (report.externalRequests.push(route.request().url()), route.abort("blockedbyclient")));
  await failurePage.route("**/api/account/acceptance", route => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "ACCOUNT_ACCEPTANCE_UNAVAILABLE" } }) }));
  await failurePage.goto(origin + "/privacy-test");
  await failurePage.getByLabel("Private screenshot or PDF").waitFor();
  assert.equal(await failurePage.getByRole("heading", { name: "NodeHub terms and privacy", exact: true }).count(), 0);
  await failurePage.getByRole("button", { name: "Terms and privacy", exact: true }).first().click();
  await failurePage.getByRole("alert").waitFor();
  assert.equal(await failurePage.getByRole("button", { name: "Accept terms and privacy", exact: true }).isEnabled(), false);
  await failurePage.unroute("**/api/account/acceptance");
  await failurePage.getByRole("button", { name: "Refresh privacy status", exact: true }).click();
  await failurePage.getByText("Current terms and privacy acceptance saved for this account.", { exact: true }).waitFor();
  assert.equal(await failurePage.getByRole("alert").count(), 0);
  await failurePage.close();
  report.checks.push("Unavailable privacy status never blocks the workspace or permits acceptance; explicit refresh recovers");
  assert.deepEqual(report.browserErrors, []); assert.deepEqual(report.externalRequests, []);
  const audit = (await h.db.prepare("SELECT google_decision,action FROM account_acceptance_events ORDER BY rowid").all()).results;
  assert.deepEqual(audit.map(r => r.action), ["accept_terms", "revoke_google", "accept_terms", "accept_google"]);
  assert.deepEqual(audit.map(r => r.google_decision), ["accepted", "revoked", "revoked", "accepted"]);
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close(); await vite?.close(); await new Promise(resolve => bff.close(resolve)); h.db.close();
}
