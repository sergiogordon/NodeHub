// Reuses the actual BFF/Vite fixture harness used by message browser checks.
// One user journey plus required responsive captures; never a provider send.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createServer as createViteServer } from "vite";
import { createBffServer } from "../server/bff.mjs";
import { createUnavailableWithdrawalProvider } from "../server/withdrawal-destinations.mjs";
import { createEncryptedDestinationStore, createMemoryDestinationRepository } from "../server/storage/withdrawal-destination-store.mjs";

const out = "artifacts/withdrawals";
await mkdir(out, { recursive: true });
if (process.argv.includes("--serve")) {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const store = createEncryptedDestinationStore({ repository: createMemoryDestinationRepository(), storageKey: "7b".repeat(32) });
  const provider = {
    capabilities: () => ({ source: "synthetic-fixture", state: "fixture", methods: [{ id: "synthetic-crypto", asset: "FIXTURE", network: "synthetic-chain" }] }),
    validateDestination: value => value.methodId === "synthetic-crypto" && value.asset === "FIXTURE" && value.network === "synthetic-chain" && value.address === "fixture-public-alpha" && value.memo === "fixture-tag",
  };
  const bff = createBffServer({ env: {}, config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: [`http://127.0.0.1:${port}`] }, withdrawalFixture: { store, provider }, upstreamFetch: async () => { throw new Error("No upstream calls permitted"); } });
  await new Promise(resolve => bff.listen(0, "127.0.0.1", resolve));
  const vite = await createViteServer({ cacheDir: out + "/vite-cache", server: { host: "127.0.0.1", port, strictPort: true, proxy: { "/api": { target: `http://127.0.0.1:${bff.address().port}`, changeOrigin: false } } } });
  await vite.listen();
  const base = `http://127.0.0.1:${port}`;
  await writeFile(`${out}/local-server.json`, JSON.stringify({ base }));
  console.log(`Synthetic local withdrawal server: ${base}`);
  const stop = async () => { await vite.close(); await new Promise(resolve => bff.close(resolve)); process.exit(0); };
  process.once("SIGINT", stop); process.once("SIGTERM", stop);
} else {
  const { base } = JSON.parse(await readFile(`${out}/local-server.json`, "utf8"));
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(base).hostname));
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [], writes = [], checks = [];
  page.on("pageerror", error => errors.push(String(error)));
  page.on("request", request => { if (request.method() === "POST") writes.push(new URL(request.url()).pathname); });
  await page.route("**/*", route => new URL(route.request().url()).origin === base ? route.fallback() : route.abort("blockedbyclient"));
  try {
    await page.route("**/api/withdrawals/capabilities", route => route.fulfill({ json: { version: 1, route: "/api/withdrawals/capabilities", data: createUnavailableWithdrawalProvider().capabilities() } }));
    await page.goto(base + "/#/withdrawals");
    await page.getByRole("heading", { name: "Prepare your next withdrawal" }).waitFor();
    await page.getByRole("button", { name: "Continue with essential cookies", exact: true }).click();
    await page.getByRole("heading", { name: "Continue in Unetwork", exact: true }).waitFor();
    const portal = page.getByRole("link", { name: "Open Unetwork withdrawals", exact: true });
    assert.equal(await portal.getAttribute("href"), "https://manage.unetwork.io/withdrawals/allocation");
    assert.equal(await portal.getAttribute("target"), "_blank");
    assert.equal(await portal.getAttribute("rel"), "noopener noreferrer");
    assert.equal(await page.getByRole("button", { name: "Add destination", exact: true }).count(), 0);
    assert.equal(await page.locator("#withdrawal-amount").count(), 0);
    assert.equal(await page.getByRole("button", { name: "Review draft", exact: true }).count(), 0);
    await portal.focus();
    assert.equal(await portal.evaluate(element => element === globalThis.document.activeElement), true);
    for (const theme of ["light", "dark"]) {
      await page.evaluate(value => { globalThis.document.documentElement.dataset.theme = value; }, theme);
      for (const width of [375, 768, 1280, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), true);
        await page.screenshot({ path: `${out}/withdrawals-portal-${theme}-${width}.png`, fullPage: true });
      }
    }
    await page.setViewportSize({ width: 1280, height: 1000 });
    const observations = page.getByRole("region", { name: "Observed payout options", exact: true });
    for (const text of ["Ethereum", "ETH · USDT · USDC · SHIB", "Binance Chain", "BNB · USDT", "Solana", "SOL", "Ripple XRP", "XRP", "Cardano", "ADA", "Bank transfer", "PayPal", "Temporarily unavailable in the inspected screen"]) await observations.getByText(text, { exact: true }).waitFor();
    await observations.getByText(/^USD · EUR · GBP/).waitFor();
    await observations.getByText(/supplied inspection/).waitFor();
    await observations.getByText(/1 UPS = 1 USD/).waitFor();
    checks.push("unsupported embedded payouts offer a keyboard-accessible official portal link without destination or draft data; both themes fit required widths");
    // Provider timestamps are nullable strings; malformed records must not
    // crash the entire withdrawal workspace.
    await page.route("**/api/rewards/withdrawals?*", async route => {
      const response = await route.fetch();
      const envelope = await response.json();
      envelope.data.withdrawals = [{ date: "invalid-provider-timestamp", amountMicros: "1000000", status: "pending" }];
      await route.fulfill({ json: envelope });
    });
    await page.reload();
    const invalidHistory = page.getByRole("table", { name: "Withdrawal history", exact: true });
    await invalidHistory.getByRole("cell", { name: "pending", exact: true }).waitFor();
    await invalidHistory.getByRole("cell", { name: "—", exact: true }).waitFor();
    await page.unroute("**/api/rewards/withdrawals?*");
    checks.push("malformed provider history timestamp remains unavailable without crashing the workspace");
    await page.unroute("**/api/withdrawals/capabilities"); await page.reload();
    let releaseSave;
    const delayedSave = new Promise(resolve => { releaseSave = resolve; });
    let markCommitted;
    const saveCommitted = new Promise(resolve => { markCommitted = resolve; });
    await page.route("**/api/withdrawals/destinations", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch(); markCommitted(); await delayedSave;
      try { await route.fulfill({ response }); } catch { /* The refresh deliberately cancels this response. */ }
    });
    await page.getByRole("button", { name: "Enable saved destinations", exact: true }).click();
    await saveCommitted;
    await page.getByRole("button", { name: "Refresh account", exact: true }).click();
    releaseSave();
    await page.unroute("**/api/withdrawals/destinations");
    await page.getByRole("button", { name: "Add destination", exact: true }).waitFor();
    await page.waitForFunction(() => [...globalThis.document.querySelectorAll("button")].some(button => button.textContent?.trim() === "Add destination" && !button.disabled));
    checks.push("refresh during a committed pending save releases controls without replay");
    await page.getByRole("button", { name: "Add destination", exact: true }).click();
    await page.getByLabel("Destination name", { exact: true }).fill("Synthetic wallet");
    await page.getByLabel("Asset / network", { exact: true }).selectOption("0");
    await page.getByLabel("Public crypto address", { exact: true }).fill("fixture-public-alpha");
    await page.getByLabel("Memo / destination tag", { exact: true }).fill("fixture-tag");
    await page.getByRole("button", { name: "Save destination", exact: true }).click();
    await page.getByRole("button", { name: "Rename Synthetic wallet", exact: true }).click();
    await page.getByLabel("Destination name", { exact: true }).fill("Reusable wallet");
    await page.getByRole("button", { name: "Save destination", exact: true }).click();
    await page.getByRole("button", { name: "Use Reusable wallet", exact: true }).click();
    await page.getByLabel("Amount in reward units", { exact: true }).fill("1.123456");
    await page.getByRole("button", { name: "Review draft", exact: true }).click();
    const review = page.getByRole("dialog", { name: "Review withdrawal draft", exact: true });
    await review.getByText("1.123456 reward units to Reusable wallet.", { exact: true }).waitFor();
    assert.equal(await review.getByRole("button", { name: "Withdraw unavailable", exact: true }).isDisabled(), true);
    await review.getByRole("button", { name: "Close Review withdrawal draft", exact: true }).click();
    checks.push("one opt-in/add/rename/reuse journey retains exact draft and blocks payout");
    for (const width of [375, 768, 1280, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1), true);
      await page.screenshot({ path: `${out}/withdrawals-${width}.png`, fullPage: true });
    }
    checks.push("responsive screenshots and containment at 375/768/1280/1440");
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.route("**/api/withdrawals/destinations", async route => {
      if (route.request().method() === "POST") { await route.fetch(); return route.abort("failed"); }
      return route.continue();
    });
    await page.getByRole("button", { name: "Rename Reusable wallet", exact: true }).click();
    await page.getByLabel("Destination name", { exact: true }).fill("Committed but response lost");
    await page.getByRole("button", { name: "Save destination", exact: true }).click();
    const rename = page.getByRole("dialog", { name: "Rename saved destination", exact: true });
    await rename.getByText(/save could not be confirmed/).waitFor();
    assert.equal(await rename.getByRole("button", { name: "Save destination", exact: true }).isDisabled(), true);
    await rename.getByRole("button", { name: "Close Rename saved destination", exact: true }).click();
    await page.unroute("**/api/withdrawals/destinations");
    await page.getByRole("button", { name: "Refresh destinations", exact: true }).click();
    await page.getByRole("button", { name: "Use Committed but response lost", exact: true }).waitFor();
    checks.push("uncertain save blocks repeats until authoritative refresh");
    await page.route("**/api/withdrawals/capabilities", route => route.fulfill({ status: 401, json: { error: { code: "SIGN_IN_REQUIRED" } } }));
    await page.getByRole("button", { name: "Refresh destinations", exact: true }).click();
    await page.getByText("Your account session has ended. Sign in to Unetwork again to reload your data.", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Use Committed but response lost", exact: true }).count(), 0);
    checks.push("expired session clears destination UI");
    assert.equal(writes.every(path => path === "/api/withdrawals/destinations"), true);
    assert.deepEqual(errors, []);
    await writeFile(`${out}/report.json`, JSON.stringify({ source: "synthetic actual BFF/Vite/browser", checks, writes, errors, browser: browser.version() }, null, 2));
    console.log(JSON.stringify({ checks, writes, errors }, null, 2));
  } finally { await browser.close(); }
}
