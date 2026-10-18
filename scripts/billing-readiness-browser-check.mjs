import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer as createPortProbe } from "node:net";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer as createViteServer } from "vite";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createBffServer } from "../server/bff.mjs";
import { createSqliteD1 } from "../server/storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "../server/storage/migration-fixtures.mjs";

const out = process.env.NODEHUB_BILLING_EVIDENCE ?? "artifacts/billing-readiness";
await mkdir(out, { recursive: true });
const pw = process.env.PW_MODULE ?? "playwright";
const { chromium } = await import(isAbsolute(pw) ? pathToFileURL(pw).href : pw);
const account = privateKeyToAccount(generatePrivateKey()), subject = "billing-browser-subject";
const probe = createPortProbe();
await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const db = createSqliteD1(); db.exec(readMigrationSql());
const bff = createBffServer({
  env: { DB: db, NODEHUB_STORAGE_KEY: "cd".repeat(32) },
  config: { mode: "live", allowedOrigins: [origin] },
  upstreamFetch: async url => {
    const parsed = new URL(url), rpc = parsed.pathname.split("/").at(-1);
    if (parsed.searchParams.has("grant_type")) return Response.json({ access_token: "billing-browser-access", refresh_token: "billing-browser-refresh", expires_in: 3600, token_type: "bearer", user: { id: subject } });
    if (rpc === "user") return Response.json({ id: subject, identities: [{ id: `web3:ethereum:${account.address.toLowerCase()}`, provider: "web3", user_id: subject, identity_data: { sub: `web3:ethereum:${account.address.toLowerCase()}` } }] });
    return Response.json([]);
  },
});
await new Promise(resolve => bff.listen(0, "127.0.0.1", resolve));
let vite, browser;
const report = { evidence: "Authenticated wallet session through real BFF and rendered Account/Billing routes; Stripe disabled, invoice responses locally simulated", checks: [], layouts: [], browserErrors: [] };
try {
  vite = await createViteServer({ configFile: false, cacheDir: `${out}/vite-cache`, plugins: [(await import("@vitejs/plugin-react")).default(), (await import("@tailwindcss/vite")).default()], server: { host: "127.0.0.1", port, strictPort: true, watch: { ignored: ["**/server/**", "**/scripts/**", "**/docs/**"] }, proxy: { "/api": { target: `http://127.0.0.1:${bff.address().port}`, changeOrigin: false } } } });
  await vite.listen();
  browser = await chromium.launch({ headless: true, ...(process.env.PW_EXECUTABLE_PATH ? { executablePath: process.env.PW_EXECUTABLE_PATH } : { channel: process.env.PW_CHANNEL ?? "chrome" }) });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce", colorScheme: "dark" });
  await context.addInitScript(address => { globalThis.window.localStorage.setItem("nodehub-theme", "dark"); globalThis.window.ethereum = { request: async ({ method }) => method === "eth_chainId" ? "0x1" : method === "eth_accounts" ? [address] : null }; }, account.address);
  const challengeResponse = await context.request.post(origin + "/api/auth/challenge", { headers: { origin }, data: { address: account.address, chainId: 1 } });
  assert.equal(challengeResponse.status(), 200);
  const challenge = await challengeResponse.json();
  const verified = await context.request.post(origin + "/api/auth/verify", { headers: { origin }, data: { message: challenge.message, signature: await account.signMessage({ message: challenge.message }) } });
  assert.equal(verified.status(), 200);
  const page = await context.newPage();
  page.on("pageerror", error => report.browserErrors.push(error.message));

  await page.goto(origin + "/#/account");
  const consent = page.getByRole("button", { name: "Continue with essential cookies" });
  if (await consent.isVisible()) await consent.click();
  await page.getByRole("heading", { name: "Account & plan", exact: true }).waitFor();
  assert.equal(await page.locator("details[open]").count(), 0, "Account identifiers stay collapsed until requested");
  report.checks.push("Account destination renders session-backed plan and keeps identifiers collapsed");

  let statusFailures = 2;
  await page.route("**/api/billing/status", async route => {
    if (statusFailures > 0) {
      statusFailures--;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "TEMPORARILY_UNAVAILABLE" } }) });
      return;
    }
    await route.continue();
  });
  await page.goto(origin + "/#/billing");
  await page.reload();
  await page.getByRole("button", { name: "Retry billing", exact: true }).waitFor();
  await page.getByRole("button", { name: "Retry billing", exact: true }).click();
  await page.getByRole("heading", { name: "Subscription", exact: true }).waitFor();
  await page.getByText("Billing is not configured for this environment.", { exact: true }).waitFor();
  await page.getByText("Invoices are unavailable until billing is configured and a Stripe customer is linked to this account.", { exact: true }).waitFor();
  await page.getByText("Renewal", { exact: true }).waitFor();
  await page.getByText("Not applicable", { exact: true }).waitFor();
  assert.equal(await page.getByText("Renews", { exact: true }).count(), 0, "An account with no subscription must not imply a renewal");
  assert.equal(await page.getByRole("button", { name: "Continue to secure checkout", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Manage billing in Stripe", exact: true }).count(), 0);
  await page.unroute("**/api/billing/status");
  report.checks.push("Billing status recovers from a read failure and keeps checkout/portal closed without test configuration");

  let invoiceAttempts = 0;
  await page.route("**/api/billing/status", async route => {
    const response = await route.fetch();
    const body = await response.json();
    body.data.invoiceHistoryAvailable = true;
    await route.fulfill({ response, json: body });
  });
  await page.route("**/api/billing/invoices", async route => {
    invoiceAttempts++;
    if (invoiceAttempts === 1) {
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "TEMPORARILY_UNAVAILABLE" } }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      version: 1, route: "/api/billing/invoices", state: "ok",
      data: { invoices: [], available: invoiceAttempts === 2 }, sources: [{ id: "stripe.invoices", state: "ok" }],
    }) });
  });
  await page.reload();
  await page.getByRole("alert").filter({ hasText: "Invoice history could not be loaded." }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Retry invoices", exact: true }).count(), 1);
  assert.equal(await page.getByText("No invoices were found for this Stripe customer.", { exact: true }).count(), 0, "Failed invoice reads must not look like an empty history");
  await page.getByRole("button", { name: "Retry invoices", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "No invoices were found for this Stripe customer." }).waitFor();
  assert.equal(invoiceAttempts, 2, "Invoice retry performs a new read and successful empty history is distinct");
  await page.reload();
  await page.getByRole("alert").filter({ hasText: "Invoice history is currently unavailable." }).waitFor();
  assert.equal(await page.getByText("No invoices were found for this Stripe customer.", { exact: true }).count(), 0, "Unavailable invoice history must not look empty");
  await page.unroute("**/api/billing/status");
  await page.unroute("**/api/billing/invoices");
  report.checks.push("Invoice failures and unavailable results offer a dedicated retry; successful empty history is shown separately");

  for (const theme of ["dark", "light"]) {
    const themeButton = page.getByRole("button", { name: theme === "dark" ? "Switch to dark theme" : "Switch to light theme", exact: true });
    if (await themeButton.count()) await themeButton.click();
    for (const width of [375, 768, 1280, 1440]) {
      await page.setViewportSize({ width, height: 1100 });
      for (const route of ["account", "billing"]) {
        await page.goto(`${origin}/#/${route}`);
        await page.getByRole("heading", { name: route === "account" ? "Account & plan" : "Subscription", exact: true }).waitFor();
        assert.equal(await page.locator(".operator-context-bar").count(), 0, `${route} excludes unrelated workspace context`);
        const geometry = await page.evaluate(() => ({ overflow: globalThis.document.documentElement.scrollWidth > globalThis.innerWidth }));
        assert.equal(geometry.overflow, false, `${route} ${theme} at ${width}px overflows`);
        report.layouts.push({ surface: route, theme, width, ...geometry });
        await page.screenshot({ path: `${out}/${route}-${theme}-${width}.png`, fullPage: true });
      }
    }
  }
  const demoPage = await context.newPage();
  demoPage.on("pageerror", error => report.browserErrors.push(error.message));
  await demoPage.route("**/api/session", async route => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: {
      source: "synthetic-fixture", authenticated: true, demo: true,
      walletAddress: "0xd3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3", chainId: 31337,
      expiresAt: null, lunaSettingsAvailable: false,
    } }) });
  });
  const demoBillingCalls = [];
  await demoPage.route("**/api/billing/**", async route => {
    demoBillingCalls.push(new URL(route.request().url()).pathname);
    await route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: { code: "AUTH_SESSION_REQUIRED" } }) });
  });
  await demoPage.goto(origin + "/#/billing");
  await demoPage.getByText("Billing is unavailable in demo mode.", { exact: false }).waitFor();
  assert.deepEqual(demoBillingCalls, [], "Demo session must not call authenticated Billing endpoints");
  await demoPage.getByRole("button", { name: "Exit demo session", exact: true }).waitFor();
  await demoPage.close();
  report.checks.push("Demo Billing does not call authenticated billing endpoints or expire the demo session");
  assert.deepEqual(report.browserErrors, []);
  report.checks.push("Account and Billing have no horizontal overflow at 375, 768, 1280 and 1440px in both themes");
  console.log(`PASS: ${report.checks.length} Account/Billing browser checks and ${report.layouts.length} responsive layouts`);
} finally {
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2) + "\n");
  await browser?.close(); await vite?.close();
  await new Promise(resolve => bff.close(resolve));
  db.close();
}
