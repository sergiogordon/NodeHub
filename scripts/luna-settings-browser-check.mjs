// Local browser/service integration; all credentials and account content synthetic.
/* global document, window */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer as createProbe } from "node:net";
import { createServer as createViteServer } from "vite";
import { createBffServer } from "../server/bff.mjs";
import { createLunaSettings } from "../server/support-ai-settings.mjs";
import { createD1SupportAISettingsStore } from "../server/storage/d1-support-ai-settings.mjs";
import { createSqliteD1 } from "../server/storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "../server/storage/migration-fixtures.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = "artifacts/luna-settings"; await mkdir(out, { recursive: true });
const probe = createProbe(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
const base = `http://127.0.0.1:${port}`;
const bff = createBffServer({ config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: [base] } });
await new Promise(resolve => bff.listen(0, "127.0.0.1", resolve));
const vite = await createViteServer({ cacheDir: `${out}/vite-cache`, server: { host: "127.0.0.1", port, strictPort: true, proxy: { "/api": { target: `http://127.0.0.1:${bff.address().port}`, changeOrigin: false } } } });
const report = { scope: "synthetic UI plus real encrypted SQLite settings service; no external calls or sends", checks: [], failures: [], browserErrors: [], sends: 0 };
const check = async (name, task) => { try { await task(); report.checks.push(name); console.log(`PASS ${name}`); } catch (error) { report.failures.push({ name, error: String(error) }); console.log(`FAIL ${name}: ${error}`); } };
let browser;
try {
  await vite.listen(); browser = await chromium.launch({ ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : { channel: process.env.PLAYWRIGHT_CHANNEL ?? "msedge" }), headless: true });
  for (const width of (process.env.TEST_WIDTHS ?? "375,768,1280,1440").split(",").map(Number)) {
    const db = createSqliteD1(); db.exec(readMigrationSql());
    const context = await browser.newContext({ viewport: { width, height: 1000 } }); const page = await context.newPage(); page.setDefaultTimeout(10000);
    page.on("dialog", dialog => dialog.accept());
    page.on("pageerror", error => report.browserErrors.push(String(error)));
    let mode = "ok", release, commands = 0, accessChecks = 0, setupAvailable = false, settingsReads = 0;
    const service = createLunaSettings({ store: createD1SupportAISettingsStore({ db, storageKey: "ab".repeat(32) }), fetchImpl: async (url, options) => {
      assert.equal(url, "https://api.openai.com/v1/models/gpt-6-luna"); accessChecks++;
      assert.equal(options.redirect, "manual");
      if (mode === "slow") await new Promise(resolve => { release = resolve; });
      if (mode === "redirect") return new Response("synthetic redirect", { status: 302, headers: { location: "https://redirect.invalid/leak" } });
      return mode === "denied" ? new Response("synthetic provider rejection", { status: 401 }) : Response.json({ object: "model", id: "gpt-6-luna" });
    } });
    const session = { tenantId: `acct_browser_${width}`, subjectId: "synthetic-owner" };
    await page.route("**/*", route => new URL(route.request().url()).origin === base ? route.fallback() : route.abort("blockedbyclient"));
    await page.route("**/api/session", async route => { const response = await route.fetch(); const body = await response.json(); body.data.demo = false; body.data.lunaSettingsAvailable = setupAvailable; await route.fulfill({ response, json: body }); });
    await page.route("**/api/settings/luna", async route => {
      settingsReads++; const body = route.request().postDataJSON(); if (body) commands++;
      if (mode === "offline" || mode === "expired") return route.fulfill({ status: mode === "expired" ? 401 : 503, json: { error: { code: mode === "expired" ? "SIGN_IN_REQUIRED" : "LUNA_STORAGE_UNAVAILABLE" } } });
      try { const data = body ? await service.command(session, body) : await service.status(session); if (mode === "lost-write" && body) return route.abort("timedout"); await route.fulfill({ json: { version: 1, ok: true, data } }); }
      catch (error) { await route.fulfill({ status: error.status ?? 503, json: { error: { code: error.code ?? "LUNA_STORAGE_UNAVAILABLE" } } }); }
    });
    await page.route("**/api/licenses/messaging/send/**", route => { report.sends++; return route.abort("blockedbyclient"); });
    const card = page.locator("#luna-settings");
    const key = page.getByLabel("OpenAI API key", { exact: true });
    const save = card.getByRole("button", { name: "Save and verify key", exact: true });
    const syntheticKey = "sk-" + "synthetic-browser-fixture-key";
    try {
      await check(`${width}: unavailable capability hides setup without settings/model requests`, async () => {
        await page.goto(`${base}/#/settings/suggested-replies`); await page.getByText("AI suggested replies are unavailable for this account.", { exact: false }).waitFor();
        assert.equal(await card.count(), 0); assert.equal(settingsReads, 0); assert.equal(accessChecks, 0);
        setupAvailable = true;
      });
      await check(`${width}: disabled initial state, responsive keyboard-accessible form`, async () => {
        // Reload the document so the changed fixture capability is read from a
        // new /api/session response; navigating to the same hash does not do so.
        await page.reload(); await card.getByText("No OpenAI key configured", { exact: false }).waitFor();
        const cookieNotice = page.getByRole("region", { name: "Cookie notice", exact: true }); if (await cookieNotice.count()) await cookieNotice.getByRole("button").click();
        assert.equal(accessChecks, 0); assert.equal(await key.getAttribute("type"), "password"); assert.equal(await key.getAttribute("autocomplete"), "off");
        assert.equal(await card.getByRole("button", { name: "Enable AI suggested replies", exact: true }).isEnabled(), false);
        await key.focus(); assert.equal(await key.evaluate(node => document.activeElement === node), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1), false);
        await page.screenshot({ path: `${out}/before-setup-${width}.png`, fullPage: true });
      });
      await check(`${width}: rejected key stays cleared, disabled and retryable`, async () => {
        mode = "denied"; await key.fill(syntheticKey); await save.click(); await card.getByRole("alert").filter({ hasText: "OpenAI rejected" }).waitFor();
        assert.equal(await key.inputValue(), ""); assert.equal((await service.status(session)).keyConfigured, false); assert.equal(await save.isEnabled(), true);
      });
      await check(`${width}: model-check failure keeps key cleared and disabled without blaming the key`, async () => {
        mode = "redirect"; const before = accessChecks; await key.fill(syntheticKey); await save.click();
        await card.getByRole("alert").filter({ hasText: "NodeHub could not complete the OpenAI model check" }).waitFor();
        assert.equal(await key.inputValue(), ""); assert.equal(accessChecks, before + 1);
        assert.equal((await service.status(session)).keyConfigured, false); assert.equal((await service.status(session)).enabled, false);
        assert.equal(await save.isEnabled(), true); assert.equal(await card.getByRole("button", { name: "Enable AI suggested replies", exact: true }).isEnabled(), false);
        await page.screenshot({ path: `${out}/model-check-failed-${width}.png`, fullPage: true });
      });
      await check(`${width}: one save while checking, no browser key persistence`, async () => {
        mode = "slow"; const before = commands; await key.fill(syntheticKey); await save.click();
        await page.waitForFunction(() => document.querySelector("#luna-openai-key").value === ""); assert.equal(await save.isEnabled(), false);
        assert.equal(commands, before + 1); assert.ok(release); mode = "ok"; release();
        await card.getByText("Key encrypted and model access verified.", { exact: false }).waitFor();
        assert.equal((await service.status(session)).enabled, false);
        const storage = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])); assert.ok(!storage.includes(syntheticKey));
        assert.ok(!(await page.content()).includes(syntheticKey));
      });
      await check(`${width}: exact data and spending consent needed before enabling`, async () => {
        const boxes = card.getByRole("checkbox"); const enableButton = card.getByRole("button", { name: "Enable AI suggested replies", exact: true });
        await boxes.nth(0).check(); assert.equal(await enableButton.isEnabled(), false); await boxes.nth(1).check();
        await enableButton.click(); await card.getByText("AI suggested replies enabled for this account.", { exact: false }).waitFor();
        assert.equal((await service.status(session)).enabled, true);
        await card.getByText("Data shared with OpenAI and pilot spending terms", { exact: true }).click();
        assert.match(await card.innerText(), /last 48 hours/); assert.match(await card.innerText(), /not an OpenAI account-wide billing cap/);
        await page.screenshot({ path: `${out}/after-enabled-${width}.png`, fullPage: true });
      });
      await check(`${width}: stale disable recovers through explicit refresh and deletion`, async () => {
        const state = await service.status(session); await service.command(session, { action: "disable", revision: state.revision });
        await card.getByRole("button", { name: "Disable AI suggested replies", exact: true }).click(); await card.getByRole("alert").filter({ hasText: "Settings changed" }).waitFor();
        await card.getByRole("button", { name: "Refresh settings" }).click(); await card.getByText("Settings refreshed.", { exact: true }).waitFor();
      });
      await check(`${width}: deleting a key requires confirmation and cancellation preserves it`, async () => {
        const before = commands;
        await card.getByRole("button", { name: "Delete stored key and disable AI suggested replies" }).click();
        await card.getByRole("group", { name: "Delete the stored OpenAI key?" }).waitFor();
        assert.equal(commands, before); assert.equal((await service.status(session)).keyConfigured, true);
        await card.getByRole("button", { name: "Cancel deletion", exact: true }).click();
        assert.equal(commands, before); assert.equal((await service.status(session)).keyConfigured, true);
        await card.getByRole("button", { name: "Delete stored key and disable AI suggested replies" }).click();
        await card.getByRole("button", { name: "Confirm delete stored key", exact: true }).click(); await card.getByText("Stored key deleted", { exact: false }).waitFor();
        assert.equal(commands, before + 1);
        assert.equal((await service.status(session)).keyConfigured, false);
      });
      await check(`${width}: error/retry stays truthful, unmount clears input, session expiry clears private UI`, async () => {
        mode = "lost-write"; await key.fill(syntheticKey); await save.click(); await card.getByRole("alert").waitFor();
        assert.equal(await key.inputValue(), ""); assert.equal((await service.status(session)).keyConfigured, true);
        mode = "ok"; await card.getByRole("button", { name: "Refresh settings" }).click(); await card.getByText("Settings refreshed.", { exact: true }).waitFor();
        await card.getByRole("button", { name: "Delete stored key and disable AI suggested replies" }).click();
        await card.getByRole("button", { name: "Confirm delete stored key", exact: true }).click(); await card.getByText("Stored key deleted", { exact: false }).waitFor();
        mode = "offline"; await card.getByRole("button", { name: "Refresh settings" }).click(); await card.getByRole("alert").waitFor();
        mode = "ok"; await card.getByRole("button", { name: "Refresh settings" }).click(); await card.getByText("Settings refreshed.", { exact: true }).waitFor();
        await key.fill(syntheticKey); await page.goto(`${base}/#/security`);
        await page.getByRole("heading", { name: "Security", exact: true }).waitFor(); await card.waitFor({ state: "detached" });
        await page.goto(`${base}/#/settings/suggested-replies`); await key.waitFor(); assert.equal(await key.inputValue(), "");
        await key.fill(syntheticKey);
        await page.evaluate(() => { window.location.hash = "#/settings/general"; window.location.hash = "#/settings/suggested-replies"; });
        await page.waitForFunction(() => document.querySelector("#luna-openai-key")?.value === "");
        assert.equal(await key.inputValue(), "");
        mode = "expired"; await card.getByRole("button", { name: "Refresh settings" }).click(); await card.waitFor({ state: "detached" });
        assert.ok(!(await page.content()).includes(syntheticKey));
      });
    } finally { await context.close(); db.close(); }
  }
} finally { await browser?.close(); await vite.close(); await new Promise(resolve => bff.close(resolve)); await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2)); }
assert.equal(report.sends, 0);
if (report.failures.length || report.browserErrors.length) process.exitCode = 1;
