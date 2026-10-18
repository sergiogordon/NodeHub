// Local-only browser verification. All provider responses and the wallet are
// synthetic; no live account, provider or model is contacted.
/* global window, document, innerWidth */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isAbsolute, join, resolve } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "../server/bff.mjs";
import { authenticatedReadsFixture as fixture } from "../server/fixtures.mjs";

const playwrightModule = process.env.PW_MODULE ?? "playwright";
const { chromium } = await import(isAbsolute(playwrightModule) ? pathToFileURL(playwrightModule).href : playwrightModule);
const root = fileURLToPath(new URL("../", import.meta.url));
const out = resolve(process.env.OUT_DIR ?? join(root, "artifacts/remember-device"));
mkdirSync(out, { recursive: true });
const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const subject = "synthetic-browser-subject";
const eightHours = 8 * 3600000, thirtyDays = 30 * 24 * 3600000;
const realNow = Date.now;
let time = realNow(), invalidRefresh = false, refreshes = 0, handler;
Date.now = () => time;
const report = { checks: [], screenshots: [], externalRequests: [], pageErrors: [] };
const check = (name, assertion) => { assertion(); report.checks.push(name); };
const fixtureMap = {
  rewards_get_balance: 0, rewards_get_allocations: [], rewards_get_allocations_summary: fixture.rewards.allocationsSummary,
  rewards_get_withdrawals: [], statistics_incentives_daily: [], license_groups_get_all: [], licenses_get_licenses: [], licenses_get_all_ids: [],
  licenses_get_activation_credits_balance: 0, licenses_get_uno_licenses_summary: fixture.licenses.summary,
  statistics_incentives_by_hour: [], statistics_withdrawals_summary: fixture.statistics.withdrawalsSummary,
  statistics_fleet_summary: fixture.statistics.fleetSummary, statistics_license_performance: [],
  kyc_get_status: [], wallet_settings_get: [{ walletAddress: account.address }], messaging_conversations_list: [], messaging_opt_in_get: false,
};
const upstreamFetch = async (url) => {
  const parsed = new URL(url), name = parsed.pathname.split("/").at(-1);
  if (parsed.searchParams.get("grant_type") === "refresh_token") {
    refreshes += 1;
    if (invalidRefresh) return Response.json({ error: "invalid_grant" }, { status: 401 });
  }
  if (parsed.searchParams.has("grant_type")) return Response.json({ access_token: `synthetic-browser-access-${refreshes}`, refresh_token: `synthetic-browser-refresh-${refreshes}`, expires_in: 3600, token_type: "bearer", user: { id: subject } });
  if (name === "user") {
    const sub = `web3:ethereum:${account.address.toLowerCase()}`;
    return Response.json({ id: subject, identities: [{ id: sub, provider: "web3", user_id: subject, identity_data: { sub } }] });
  }
  if (name === "logout") return Response.json({});
  if (Object.hasOwn(fixtureMap, name)) return Response.json(fixtureMap[name]);
  throw new Error(`Unexpected synthetic provider route: ${name}`);
};
const server = createServer((req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  if (pathname.startsWith("/api/")) {
    handler(req, res).catch(() => { if (!res.headersSent) { res.statusCode = 500; res.end("fixture request failed"); } });
    return;
  }
  const relative = pathname === "/" ? "index.html" : decodeURIComponent(pathname).slice(1);
  const path = resolve(root, "dist", relative);
  if (!path.startsWith(resolve(root, "dist") + "/") && !path.startsWith(resolve(root, "dist") + "\\")) { res.statusCode = 404; res.end(); return; }
  try {
    const type = path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : path.endsWith(".svg") ? "image/svg+xml" : "text/html";
    res.setHeader("content-type", type); res.end(readFileSync(path));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise(value => server.listen(0, "127.0.0.1", value));
const origin = `http://127.0.0.1:${server.address().port}`;
handler = createBffRequestHandler({ env: {}, config: { mode: "live", allowedOrigins: [origin] }, upstreamFetch });
let browser;
try {
  browser = await chromium.launch({
    ...(process.env.PW_EXECUTABLE_PATH ? { executablePath: process.env.PW_EXECUTABLE_PATH } : { channel: process.env.PW_CHANNEL ?? "chrome" }),
    ...(process.env.BROWSER_CDP_PORT ? { args: [`--remote-debugging-port=${process.env.BROWSER_CDP_PORT}`] } : {}),
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.route("**/*", route => {
    const url = route.request().url();
    if (url.startsWith(origin + "/")) return route.continue();
    report.externalRequests.push(url); return route.abort();
  });
  await context.exposeBinding("__syntheticSign", (_, message) => account.signMessage({ message: { raw: message } }));
  await context.addInitScript(address => {
    window.ethereum = {
      request: async ({ method, params }) => {
        if (["eth_accounts", "eth_requestAccounts"].includes(method)) return [address];
        if (method === "eth_chainId") return "0x1";
        if (method === "personal_sign") return window.__syntheticSign(params[0]);
        throw new Error(`Unexpected synthetic wallet method: ${method}`);
      }, on: () => {}, removeListener: () => {},
    };
  }, account.address);
  const page = await context.newPage();
  page.on("pageerror", error => report.pageErrors.push(error.message));
  let selectedPreference;
  page.on("request", request => { if (request.url().endsWith("/api/auth/challenge")) selectedPreference = request.postDataJSON()?.rememberDevice; });
  await page.goto(origin + "/#/security");
  const checkbox = page.getByRole("checkbox", { name: "Remember this device for 30 days" });
  await checkbox.waitFor();
  const cookieNotice = page.getByRole("button", { name: "Continue with essential cookies", exact: true });
  if (await cookieNotice.isVisible()) await cookieNotice.click();
  check("remember option initially unchecked", () => assert.equal(selectedPreference, undefined));
  assert.equal(await checkbox.isChecked(), false);
  for (const width of [375, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    const layout = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, viewport: innerWidth, label: document.querySelector("input[type=checkbox]").closest("label").getBoundingClientRect().toJSON() }));
    check(`login fits viewport ${width}`, () => { assert.ok(layout.page <= layout.viewport); assert.ok(layout.label.x >= 0 && layout.label.right <= width); });
    const shot = join(out, `login-${width}.png`); await page.screenshot({ path: shot, fullPage: true }); report.screenshots.push(shot);
  }
  const session = () => page.evaluate(async () => (await (await fetch("/api/session")).json()));
  const login = async remember => {
    time = realNow(); invalidRefresh = false;
    if (remember) await checkbox.check(); else await checkbox.uncheck();
    await page.getByRole("button", { name: "Sign in to Unetwork", exact: true }).click();
    await checkbox.waitFor({ state: "hidden" });
    const result = await session();
    check(`UI transmits ${remember ? "remembered" : "default"} choice`, () => assert.equal(selectedPreference, remember));
    check(`${remember ? "remembered" : "default"} server lifetime`, () => assert.equal(Date.parse(result.data.expiresAt) - time, remember ? thirtyDays : eightHours));
    const cookie = (await context.cookies()).find(value => value.name === "nodehub_session");
    check("session cookie is opaque, HttpOnly and Strict", () => { assert.equal(cookie.httpOnly, true); assert.equal(cookie.sameSite, "Strict"); assert.match(cookie.value, /^[A-Za-z0-9_-]{43}$/); });
    check(`${remember ? "30-day" : "eight-hour"} persistent browser cookie`, () => assert.ok(Math.abs(cookie.expires * 1000 - realNow() - (remember ? thirtyDays : eightHours)) < 5000));
    return { result, cookie };
  };
  await login(false);
  time += eightHours;
  assert.equal((await session()).data.authenticated, false);
  report.checks.push("default expires on the server at eight hours");
  await page.reload(); await checkbox.waitFor();
  const remembered = await login(true);
  await page.reload();
  assert.equal((await session()).data.authenticated, true);
  report.checks.push("remembered login survives browser reload");
  time += 9 * 3600000;
  const refreshed = await session();
  check("remembered refresh remains authenticated after eight hours", () => assert.equal(refreshed.data.authenticated, true));
  check("provider refresh preserves the original absolute expiry", () => assert.equal(refreshed.data.expiresAt, remembered.result.data.expiresAt));
  time = Date.parse(remembered.result.data.expiresAt);
  assert.equal((await session()).data.authenticated, false); report.checks.push("remembered session expires at the 30-day server cap");
  await page.reload(); await checkbox.waitFor();
  await login(true);
  time += 3550000; invalidRefresh = true;
  assert.equal((await session()).data.authenticated, false); report.checks.push("invalid upstream refresh signs out before 30 days");
  await page.reload(); await checkbox.waitFor();
  const logoutSession = await login(true);
  await page.getByRole("button", { name: "Sign out of Unetwork", exact: true }).click();
  await checkbox.waitFor();
  assert.equal(await checkbox.isChecked(), false);
  assert.equal((await context.cookies()).some(value => value.name === "nodehub_session"), false);
  report.checks.push("logout clears the persistent browser cookie");
  await context.addCookies([{ ...logoutSession.cookie, value: logoutSession.cookie.value }]);
  assert.equal((await session()).data.authenticated, false); report.checks.push("replaying the revoked remembered cookie cannot resurrect login");
  const storage = await page.evaluate(() => JSON.stringify(localStorage));
  assert.equal(/synthetic-browser-(?:access|refresh)/.test(storage), false);
  report.checks.push("browser tokens stay out of localStorage");
  check("no external request escaped the fixture", () => assert.deepEqual(report.externalRequests, []));
  check("no browser exception", () => assert.deepEqual(report.pageErrors, []));
  writeFileSync(join(out, "browser-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checks: report.checks.length, report: join(out, "browser-report.json"), screenshots: report.screenshots }, null, 2));
} finally {
  await browser?.close();
  await new Promise(value => server.close(value));
  Date.now = realNow;
}
