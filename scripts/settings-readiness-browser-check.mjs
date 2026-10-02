// Local E2E: real sign-in/BFF/provider transport and UI, simulated provider only.
/* global window, document, innerWidth */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { isAbsolute } from "node:path";
import { createServer as portProbe } from "node:net";
import { createServer as createViteServer } from "vite";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createBffServer } from "../server/bff.mjs";
import { createSqliteD1 } from "../server/storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "../server/storage/migration-fixtures.mjs";

const out = process.env.NODEHUB_SETTINGS_EVIDENCE ?? "artifacts/settings-readiness";
await mkdir(out, { recursive: true });
const pw = process.env.PW_MODULE ?? "playwright";
const { chromium } = await import(isAbsolute(pw) ? pathToFileURL(pw).href : pw);
const account = privateKeyToAccount(generatePrivateKey()), subject = "browser-settings-subject";
const initial = { licenseLeaseDefaultSharePercentage: 50, licenseLeaseDefaultDurationMonths: 12, licenseLeaseDefaultMinUptimePercentage: 55, licenseMarketplaceOn: true };
let wallet = { ...initial }, behavior = "save", writes = 0;
const probe = portProbe();
await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const db = createSqliteD1(); db.exec(readMigrationSql());
const bff = createBffServer({
  env: { NODEHUB_ACCOUNT_SETTINGS_ENABLED: "1", SUPPORT_ASSIST_SELF_SERVICE: "1", DB: db, NODEHUB_STORAGE_KEY: "cd".repeat(32) }, config: { mode: "live", accountSettingsEnabled: true, allowedOrigins: [origin] },
  upstreamFetch: async (url, init) => {
    const parsed = new URL(url), rpc = parsed.pathname.split("/").at(-1);
    if (parsed.searchParams.has("grant_type")) return Response.json({ access_token: "browser-settings-access", refresh_token: "browser-settings-refresh", expires_in: 3600, token_type: "bearer", user: { id: subject } });
    if (rpc === "user") return Response.json({ id: subject, identities: [{ id: `web3:ethereum:${account.address.toLowerCase()}`, provider: "web3", user_id: subject, identity_data: { sub: `web3:ethereum:${account.address.toLowerCase()}` } }] });
    if (rpc === "wallet_settings_get") return Response.json([{ walletAddress: account.address, ...wallet }]);
    if (rpc === "wallet_settings_save") { writes++; if (behavior === "save") wallet = JSON.parse(init.body); return Response.json(null); }
    if (rpc === "messaging_opt_in_get") return Response.json(false);
    if (["rewards_get_balance", "licenses_get_activation_credits_balance"].includes(rpc)) return Response.json(0);
    if (rpc === "config") return Response.json({ chains: [], assets: [], swapPairs: [] });
    if (rpc === "licenses_get_uno_licenses_summary") return Response.json([{ totalLicensesCount: 0, activeLicensesCount: 0, leasedLicensesCount: 0, boundLicensesCount: 0, recentlyValidLicensesCount: 0 }]);
    if (rpc === "rewards_get_allocations_summary") return Response.json([{ pendingAmountMicros: 0, totalAmountMicros: 0, todayAmountMicros: 0, thisWeekAmountMicros: 0, last7DaysAmountMicros: 0 }]);
    if (rpc === "logout") return new Response(null, { status: 204 });
    return Response.json([]);
  },
});
await new Promise(resolve => bff.listen(0, "127.0.0.1", resolve));
let vite, browser;
const report = { evidence: "Local provider simulation through real wallet authentication, BFF, provider transport and rendered UI", checks: [], layouts: [], browserErrors: [] };
try {
  vite = await createViteServer({ configFile: false, plugins: [(await import("@vitejs/plugin-react")).default(), (await import("@tailwindcss/vite")).default()], server: { host: "127.0.0.1", port, strictPort: true, proxy: { "/api": { target: `http://127.0.0.1:${bff.address().port}`, changeOrigin: false } } } });
  await vite.listen();
  browser = await chromium.launch({ headless: true, channel: process.env.PW_CHANNEL ?? "chrome" });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce", colorScheme: "dark" });
  await context.addInitScript(address => { window.localStorage.setItem("nodehub-theme", "dark"); window.ethereum = { request: async ({ method }) => method === "eth_chainId" ? "0x1" : method === "eth_accounts" ? [address] : null }; }, account.address);
  const challengeResponse = await context.request.post(origin + "/api/auth/challenge", { headers: { origin }, data: { address: account.address, chainId: 1 } });
  assert.equal(challengeResponse.status(), 200);
  const challenge = await challengeResponse.json();
  const verified = await context.request.post(origin + "/api/auth/verify", { headers: { origin }, data: { message: challenge.message, signature: await account.signMessage({ message: challenge.message }) } });
  assert.equal(verified.status(), 200);
  const page = await context.newPage();
  page.on("pageerror", error => report.browserErrors.push(error.message));
  await page.goto(origin + "/#/settings");
  const consent = page.getByRole("button", { name: "Continue with essential cookies" });
  if (await consent.isVisible()) await consent.click();
  const share = page.getByRole("slider", { name: "Default owner share percentage" });
  await share.waitFor();
  await page.locator("#luna-settings").getByText("No OpenAI key configured", { exact: false }).waitFor();
  assert.equal(await share.isEnabled(), true);
  assert.equal(await page.getByRole("button", { name: "Review changes", exact: true }).isEnabled(), false);
  await page.screenshot({ path: `${out}/before-1440.png`, fullPage: true });
  await share.press("ArrowLeft");
  await page.getByRole("button", { name: "Discard changes", exact: true }).click();
  assert.equal(await share.inputValue(), "50");
  assert.equal(writes, 0);
  report.checks.push("Discard keeps provider values unchanged");
  await share.press("Home");
  await page.getByRole("slider", { name: "Default lease duration in months" }).press("Home");
  await page.getByRole("slider", { name: "Default minimum uptime percentage" }).press("End");
  await page.getByRole("switch", { name: "Default marketplace visibility" }).uncheck();
  await page.getByRole("button", { name: "Review changes", exact: true }).click();
  assert.equal(writes, 0, "Review does not mutate preferences");
  await page.getByRole("button", { name: "Save lease preferences", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Lease preferences saved and verified" }).waitFor();
  assert.equal(writes, 1);
  await page.reload();
  await share.waitFor();
  assert.equal(await share.inputValue(), "0");
  assert.equal(await page.getByRole("switch", { name: "Default marketplace visibility" }).isChecked(), false);
  report.checks.push("Four boundary values saved, read back and persisted after reload");
  await share.press("ArrowRight");
  await page.getByRole("button", { name: "Review changes", exact: true }).click();
  wallet.licenseLeaseDefaultDurationMonths = 2;
  await page.getByRole("button", { name: "Save lease preferences", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "changed after this review" }).waitFor();
  assert.equal(writes, 1);
  assert.equal(await share.isEnabled(), false);
  await page.getByRole("button", { name: "Refresh preferences", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Current account preferences refreshed" }).waitFor();
  assert.equal(await share.inputValue(), "1", "Refresh preserves the operator draft");
  assert.equal(await share.isEnabled(), true);
  report.checks.push("Stale review refuses write; refresh retains draft for a new review");
  behavior = "ignore";
  await page.getByRole("button", { name: "Review changes", exact: true }).click();
  await page.getByRole("button", { name: "Save lease preferences", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "did not confirm" }).waitFor();
  assert.equal(await share.isEnabled(), false);
  assert.equal(writes, 2);
  report.checks.push("Unconfirmed result never shows saved success and requires fresh values");
  await page.getByRole("radio", { name: "Blue accent", exact: true }).click();
  await page.reload();
  await page.getByRole("radio", { name: "Blue accent (selected)", exact: true }).waitFor();
  await page.getByLabel("Choose a custom accent color").fill("#a54d12");
  await page.reload();
  assert.equal(await page.getByLabel("Choose a custom accent color").inputValue(), "#a54d12");
  await page.getByRole("button", { name: "Reset to Green", exact: true }).click();
  await page.getByRole("radio", { name: "Green accent (selected)", exact: true }).waitFor();
  report.checks.push("Accent preset and custom color persist across reload; reset restores account default");
  const automation = page.locator(".automation-workspace");
  await automation.getByLabel("Uptime threshold (%)").fill("101");
  assert.equal(await automation.getByRole("button", { name: "Save preferences", exact: true }).isEnabled(), false);
  await automation.getByLabel("Uptime threshold (%)").fill("95.50");
  await automation.getByLabel("Owner earnings minimum (USD)").fill("0.015487");
  await automation.getByRole("switch", { name: "Enable twice-daily NodeHub Messages triage" }).check();
  assert.equal(await automation.getByRole("switch", { name: "Enable daily reward review" }).isEnabled(), false);
  await automation.getByRole("button", { name: "Save preferences", exact: true }).click();
  await automation.getByRole("status").filter({ hasText: "Automation preferences saved." }).waitFor();
  await page.reload();
  await automation.getByRole("switch", { name: "Enable twice-daily NodeHub Messages triage" }).waitFor();
  assert.equal(await automation.getByRole("switch", { name: "Enable twice-daily NodeHub Messages triage" }).isChecked(), true);
  assert.equal(await automation.getByLabel("Uptime threshold (%)").inputValue(), "95.5");
  assert.equal(await automation.getByLabel("Owner earnings minimum (USD)").inputValue(), "0.015487");
  await automation.getByRole("button", { name: "Run message triage", exact: true }).click();
  await automation.getByText("Inbox triage completed", { exact: true }).waitFor();
  report.checks.push("Automation thresholds and triage opt-in validate and persist; manual triage completes");
  behavior = "save";
  await share.press("ArrowRight");
  await page.getByRole("button", { name: "Review changes", exact: true }).click();
  for (const theme of ["dark", "light"]) {
    if (theme === "light") await page.getByRole("button", { name: "Switch to light theme" }).click();
    for (const width of [375, 768, 1280, 1440]) {
      await page.setViewportSize({ width, height: 1100 });
      const geometry = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth, missingLabels: [...document.querySelectorAll(".settings-workspace input")].filter(input => !input.getAttribute("aria-label") && !input.closest("label")).length }));
      assert.equal(geometry.overflow, false, `${theme} at ${width}px overflows`);
      assert.equal(geometry.missingLabels, 0);
      await page.screenshot({ path: `${out}/after-${theme}-${width}.png`, fullPage: true });
      report.layouts.push({ theme, width, ...geometry });
    }
  }
  await page.locator(".settings-workspace").screenshot({ path: `${out}/lease-preferences-review.png` });
  await page.goto(origin + "/");
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
  assert.equal(await page.locator(".landing-capture").count(), 0, "Real signed-in home never shows synthetic marketing captures");
  report.checks.push("Signed-in root opens real account Overview without demo captures");
  // Inject only an explicit session transport failure; data remains live-mode BFF.
  await page.route("**/api/session", route => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "TEMPORARILY_UNAVAILABLE" } }) }));
  await page.goto(origin + "/");
  await page.getByRole("heading", { name: "Account status is unavailable", exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator(".landing-capture").count(), 0, "An unverified session cannot show example account data");
  await page.unroute("**/api/session");
  await page.getByRole("button", { name: "Reload NodeHub", exact: true }).click();
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
  report.checks.push("Session transport failure shows recovery without synthetic account captures");
  assert.deepEqual(report.browserErrors, []);
  console.log(`PASS: ${report.checks.length} Settings flows and ${report.layouts.length} responsive layouts`);
} finally {
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2) + "\n");
  await browser?.close(); await vite?.close();
  await new Promise(resolve => bff.close(resolve));
  db.close();
}
