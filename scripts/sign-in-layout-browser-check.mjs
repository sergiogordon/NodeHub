/** Local browser regression: PW_MODULE may point to an installed Playwright module. */
/* global window, document, innerWidth */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";

const base = process.env.NODEHUB_TEST_URL ?? "http://127.0.0.1:5173";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(base).hostname), "Use a local preview");
const out = process.env.NODEHUB_TEST_OUT ?? "artifacts/sign-in-layout";
mkdirSync(out, { recursive: true });
const { chromium } = await import(process.env.PW_MODULE ?? "playwright");
const browser = await chromium.launch({ headless: true });
const results = [];

try {
  for (const state of ["ready", "disconnected", "unsupported"]) {
    const context = await browser.newContext({ colorScheme: "dark", reducedMotion: "reduce" });
    await context.route("**/api/session", route => route.fulfill({ json: {
      version: 1, route: "/api/session", state: "ok", sources: [],
      data: { source: "synthetic-fixture", authenticated: false, walletAddress: null, chainId: null, expiresAt: null },
    } }));
    await context.route("**/api/reference/bridge-config", route => route.fulfill({ json: {
      version: 1, route: "/api/reference/bridge-config", state: "ok", sources: [],
      data: { chains: [{ chainId: 18180, name: "WMC" }, { chainId: 1, name: "Ethereum" }] },
    } }));
    await context.addInitScript(walletState => {
      localStorage.setItem("nodehub-theme", "dark");
      if (walletState !== "unsupported") window.ethereum = { request: async ({ method }) => {
        if (method === "eth_accounts") return walletState === "ready" ? ["0x1111111111111111111111111111111111111111"] : [];
        if (method === "eth_chainId") return "0x1";
        throw new Error("This layout check never signs or connects a wallet");
      } };
    }, state);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.goto(`${base}/#/overview`);
    await page.locator(".auth-card").waitFor();
    const consent = page.getByRole("button", { name: "Continue with essential cookies" });
    if (await consent.isVisible()) await consent.click();
    const title = state === "ready" ? "Unetwork sign-in required" : state === "disconnected" ? "Connect your wallet" : "A browser wallet is needed";
    await page.getByRole("heading", { name: title, exact: true }).waitFor();
    if (state !== "unsupported") {
      const remember = page.getByRole("checkbox", { name: "Remember this device for 30 days" });
      await remember.check();
      assert.equal(await remember.isChecked(), true);
      await remember.uncheck();
      assert.equal(await page.getByRole("button", { name: state === "ready" ? "Sign in to Unetwork" : "Connect wallet & sign in", exact: true }).isEnabled(), true);
    }
    for (const width of [375, 768, 1280, 1440, 2474]) {
      await page.setViewportSize({ width, height: 1159 });
      await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== "running"));
      const geometry = await page.evaluate(() => {
        const card = document.querySelector(".auth-card").getBoundingClientRect();
        const main = document.querySelector("#main-content").getBoundingClientRect();
        return { centerOffset: Math.abs(card.x + card.width / 2 - main.x - main.width / 2), cardWidth: card.width,
          overflow: document.documentElement.scrollWidth > innerWidth,
          insideMain: card.left >= main.left && card.right <= main.right };
      });
      await page.screenshot({ path: `${out}/${state}-${width}.png`, fullPage: true });
      results.push({ state, width, ...geometry });
      assert.ok(geometry.centerOffset <= 1, `${state} at ${width}px: sign-in panel is ${geometry.centerOffset}px off center`);
      assert.equal(geometry.overflow, false, `${state} at ${width}px: horizontal overflow`);
      assert.equal(geometry.insideMain, true, `${state} at ${width}px: sign-in panel escapes the content area`);
    }
    assert.deepEqual(errors, [], `${state}: browser errors`);
    await context.close();
  }
  console.log(`PASS: ${results.length} sign-in layouts centered without horizontal overflow`);
} finally {
  writeFileSync(`${out}/report.json`, JSON.stringify(results, null, 2) + "\n");
  await browser.close();
}
