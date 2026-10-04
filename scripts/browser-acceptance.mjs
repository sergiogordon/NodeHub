/**
 * Signed-in browser pass against a deployed NodeHub origin.
 *
 * Signs in through the real UI with an injected EIP-1193 provider backed by a
 * throwaway secp256k1 key, then walks every dashboard route and records what
 * rendered. This is the browser half of plan tasks 10/17: `cf:accept` proves
 * the API answers, this proves the pages actually draw.
 *
 *   node /tmp/nodehub-browser-acceptance.mjs https://manage.unetworknodes.io
 */
import { mkdirSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const BASE = (process.argv[2] ?? "https://manage.unetworknodes.io").replace(/\/$/, "");
const OUT = process.env.OUT_DIR ?? `/tmp/nodehub-browser-${new URL(BASE).hostname}`;
const SHOTS = process.env.SHOT_DIR ?? `${OUT}/shots`;
mkdirSync(SHOTS, { recursive: true });

// Canonical pages after PR #7 rationalization. Network incentives is an
// Insights detail view; the legacy aliases are checked separately below.
const ROUTES = ["#/overview", "#/nodes", "#/rewards", "#/withdrawals", "#/trends", "#/insights", "#/insights?view=network", "#/tasks", "#/license-pass", "#/messages", "#/bridge", "#/licenses", "#/security", "#/settings"];
const ALIASES = [
  { route: "#/network-incentives", expected: /#\/insights\?view=network/ },
  { route: "#/dispenser", expected: /#\/license-pass/ },
];
// A successful response from an unrelated API route is not evidence that the
// route under test loaded. Keep this allowlist aligned with the data hooks in
// App.tsx so stale shell text or a background request cannot make a deep link
// green by accident.
const ROUTE_API_PATHS = Object.freeze({
  "#/overview": ["/api/dashboard/summary"],
  "#/nodes": ["/api/statistics"],
  "#/rewards": ["/api/dashboard/summary", "/api/rewards/allocations", "/api/rewards/withdrawals"],
  "#/withdrawals": ["/api/withdrawals/capabilities", "/api/rewards/withdrawals"],
  "#/trends": ["/api/dashboard/summary", "/api/statistics", "/api/rewards/daily-allocations"],
  "#/insights": ["/api/dashboard/summary"],
  "#/insights?view=network": ["/api/statistics"],
  "#/tasks": ["/api/dashboard/summary", "/api/rewards/daily-allocations"],
  "#/license-pass": ["/api/licenses/inventory", "/api/account/status"],
  "#/messages": ["/api/licenses/inventory", "/api/licenses/messaging/inbox"],
  "#/bridge": ["/api/bridge"],
  "#/licenses": ["/api/licenses/inventory", "/api/licenses/pending-rewards"],
  "#/security": ["/api/account/status"],
  "#/settings": ["/api/account/status"],
});
const ROUTE_HEADINGS = Object.freeze({
  "#/overview": "Overview", "#/nodes": "Nodes", "#/rewards": "Rewards", "#/withdrawals": "Withdrawals", "#/trends": "Trends",
  "#/insights": "Insights", "#/insights?view=network": "Insights", "#/tasks": "Tasks",
  "#/license-pass": "License Pass", "#/messages": "Messages", "#/bridge": "Bridge",
  "#/licenses": "Licenses", "#/security": "Security", "#/settings": "Settings",
});

function routePathMatches(pathname, route) {
  return (ROUTE_API_PATHS[route] ?? []).includes(pathname);
}

function routeRequestMatches(request, route) {
  if (request.method() !== "GET") return false;
  try { return routePathMatches(new URL(request.url()).pathname, route); } catch { return false; }
}

function routeResponsePathMatches(response, route) {
  return routeRequestMatches(response.request(), route);
}

function routeResponseMatches(response, route) {
  if (response.status() !== 200 || !routeResponsePathMatches(response, route)) return false;
  const contentType = response.headers()["content-type"] ?? "";
  if (!/application\/json/i.test(contentType)) return false;
  return true;
}

const { chromium } = await import(process.env.PW_MODULE ?? "/opt/homebrew/lib/node_modules/playwright/index.mjs");

const privateKey = process.env.ACCEPT_PRIVATE_KEY ?? generatePrivateKey();
const account = privateKeyToAccount(privateKey);
// Diagnostics go to stderr so stdout stays parseable JSON.
console.error(`# wallet ${account.address}`);

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? "chrome" });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });

// The client hex-encodes the SIWE message before `personal_sign` (that is what
// real wallets receive), so a `0x`-prefixed payload has to be signed as raw
// bytes. Signing it as a string would EIP-191-prefix the ASCII of the hex text
// and recover a different address, which is exactly `WALLET_SIGNATURE_MISMATCH`.
await context.exposeFunction("__nodehubSignMessage", async (message) =>
  account.signMessage({ message: typeof message === "string" && /^0x[0-9a-f]*$/i.test(message) ? { raw: message } : message }));
await context.addInitScript((address) => {
  const listeners = new Map();
  const provider = {
    isMetaMask: true,
    async request({ method, params }) {
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [address];
      if (method === "eth_chainId") return "0x2105";
      if (method === "net_version") return "8453";
      if (method === "personal_sign") {
        // Wallets disagree on argument order; the app sends [message, address].
        const [first, second] = params ?? [];
        const message = typeof first === "string" && first.startsWith("0x") && first.length === 42 && typeof second === "string" ? second : first;
        // `globalThis` rather than `window`: this callback is serialised into the
        // page, where they are the same object, but only `globalThis` is known
        // to the lint configuration.
        return globalThis.__nodehubSignMessage(message);
      }
      if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") return null;
      throw Object.assign(new Error(`unsupported method ${method}`), { code: 4200 });
    },
    on(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    removeListener(event, listener) {
      listeners.set(event, (listeners.get(event) ?? []).filter((entry) => entry !== listener));
    },
  };
  Object.defineProperty(globalThis, "ethereum", { value: provider, configurable: true });
}, account.address);

const page = await context.newPage();
const consoleErrors = [];
const failedRequests = [];
const nonOkResponses = [];
const authTraffic = [];
const successfulApiReads = new Set();
page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(`${message.text()}`); });
page.on("requestfailed", (request) => failedRequests.push(`${request.url()} ${request.failure()?.errorText}`));
page.on("response", (response) => {
  if (response.status() >= 400) nonOkResponses.push(`HTTP ${response.status()} ${response.url()}`);
  if (response.status() !== 200 || response.request().method() !== "GET" || !/application\/json/i.test(response.headers()["content-type"] ?? "")) return;
  try {
    const pathname = new URL(response.url()).pathname;
    if (pathname.startsWith("/api/")) successfulApiReads.add(pathname);
  } catch { /* malformed URL cannot be cache evidence */ }
});
page.on("response", async (response) => {
  if (!response.url().includes("/api/")) return;
  let body = "";
  try { body = (await response.text()).slice(0, 300); } catch { /* body already consumed */ }
  const setCookie = response.headers()["set-cookie"];
  authTraffic.push(`${response.status()} ${new URL(response.url()).pathname}${setCookie ? ` [set-cookie: ${setCookie.replace(/=[^;]+/, "=<redacted>")}]` : ""} ${body}`);
});

const report = { base: BASE, wallet: account.address, signIn: {}, routes: [], consoleErrors, failedRequests, nonOkResponses };
const acceptanceFailures = [];

function observeRouteApi(route) {
  const requests = new Set();
  const pending = new Set();
  const responses = [];
  const requestFailures = [];
  const onRequest = request => {
    if (!routeRequestMatches(request, route)) return;
    requests.add(request);
    pending.add(request);
  };
  const onResponse = response => {
    if (!routeResponsePathMatches(response, route)) return;
    responses.push(response);
    pending.delete(response.request());
  };
  const onRequestFailed = request => {
    if (!requests.has(request)) return;
    pending.delete(request);
    requestFailures.push(request);
  };
  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfailed", onRequestFailed);
  return {
    requests, pending, responses, requestFailures,
    stop() {
      page.off("request", onRequest);
      page.off("response", onResponse);
      page.off("requestfailed", onRequestFailed);
    },
  };
}

async function routeApiEvidence(route, observation) {
  const cachedPaths = (ROUTE_API_PATHS[route] ?? []).filter(path => successfulApiReads.has(path));
  let response = observation.responses.find(item => routeResponseMatches(item, route)) ?? null;
  let responseError = null;
  if (!response && (observation.pending.size > 0 || observation.requests.size === 0 && cachedPaths.length === 0)) {
    try {
      const waited = await page.waitForResponse(item => routeResponsePathMatches(item, route), { timeout: 20000 });
      if (!observation.responses.includes(waited)) observation.responses.push(waited);
      response = routeResponseMatches(waited, route) ? waited : null;
    } catch (error) {
      responseError = String(error).split("\n")[0];
    }
  }
  response ??= observation.responses.find(item => routeResponseMatches(item, route)) ?? null;
  const cached = !response && observation.requests.size === 0 && observation.responses.length === 0 && cachedPaths.length > 0;
  if (!response && !cached && observation.responses.length > 0) responseError = "route dependencies returned no successful JSON response";
  if (!response && !cached && observation.requestFailures.length > 0) responseError = "route dependency request failed";
  return {
    response,
    verified: Boolean(response) || cached,
    source: response ? "network" : cached ? "session-cache" : null,
    cachedPaths: cached ? cachedPaths : [],
    responseError,
  };
}

async function routeHeadingMatches(route) {
  const expected = ROUTE_HEADINGS[route];
  const heading = await page.locator("#main-content h1").innerText().catch(() => "");
  if (!expected || heading.trim().toLocaleLowerCase() !== expected.toLocaleLowerCase()) return false;
  if (route !== "#/insights?view=network") return true;
  const detailHeading = await page.locator("#main-content .network-incentives-detail-heading h2").innerText().catch(() => "");
  return detailHeading.trim().toLocaleLowerCase() === "network incentive detail";
}

await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
// The public entry is a landing page: its "Sign in" control is a link into the
// workspace, and only then does the workspace offer the wallet sign-in button.
// Waiting on the old wording alone made this lane time out on a healthy origin,
// which reads as a broken deployment.
const landingSignIn = page.getByRole("link", { name: /^sign in$/i }).first();
if (await landingSignIn.isVisible().catch(() => false)) await landingSignIn.click({ timeout: 30000 });
await page.getByRole("button", { name: /sign in to unetwork|connect wallet & sign in/i }).first().click({ timeout: 30000 });
try {
  await page.locator('[aria-label="Sign out of Unetwork"]').waitFor({ state: "visible", timeout: 60000 });
} catch (error) {
  report.signIn.error = String(error).split("\n")[0];
  report.signIn.cookies = (await context.cookies()).map((cookie) => `${cookie.name} path=${cookie.path} secure=${cookie.secure} sameSite=${cookie.sameSite} httpOnly=${cookie.httpOnly} domain=${cookie.domain}`);
  report.signIn.authTraffic = authTraffic;
  report.signIn.bodyText = (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 900);
  report.signIn.consoleErrors = consoleErrors;
  report.signIn.failedRequests = failedRequests;
  report.signIn.nonOkResponses = nonOkResponses;
  report.signIn.screenshot = `${SHOTS}/sign-in-failure.png`;
  await page.screenshot({ path: report.signIn.screenshot, fullPage: true });
  await browser.close();
  console.log(JSON.stringify(report, null, 2));
  process.exit(1);
}
report.signIn.ok = true;
const essentialCookieButton = page.getByRole("button", { name: /continue with essential cookies/i }).first();
if (await essentialCookieButton.isVisible().catch(() => false)) await essentialCookieButton.click();
// The shell renders the address shortened (`0x4162…b72F`), so the last four
// characters are the part that proves the signed-in wallet is on screen.
report.signIn.walletShown = (await page.locator("body").innerText()).toUpperCase().includes(account.address.slice(-4).toUpperCase());
if (!report.signIn.walletShown) acceptanceFailures.push({ check: "sign-in-wallet", reason: "authenticated wallet is not visible" });

for (const route of ROUTES) {
  const before = consoleErrors.length;
  let navigationError = null;
  const observation = observeRouteApi(route);
  try {
    await page.goto(`${BASE}/${route}`, { waitUntil: "domcontentloaded" });
  } catch (error) {
    navigationError = String(error).split("\n")[0];
  }
  await page.waitForTimeout(2500);
  const apiEvidence = await routeApiEvidence(route, observation);
  observation.stop();
  const text = await page.locator("main, #root").first().innerText().catch(() => "");
  const routeRendered = await routeHeadingMatches(route);
  const visibleAlerts = await page.locator('[role="alert"]:visible').count().catch(() => 0);
  const visibleBusy = await page.locator('[aria-busy="true"]:visible').count().catch(() => 0);
  const shots = `${SHOTS}/${route.replace(/[#/]/g, "") || "root"}.png`;
  await page.screenshot({ path: shots, fullPage: true });
  const routeReport = {
    route,
    title: await page.title(),
    routeResponseReceived: Boolean(apiEvidence.response),
    routeResponseStatus: apiEvidence.response?.status() ?? null,
    routeApiVerified: apiEvidence.verified,
    routeApiSource: apiEvidence.source,
    cachedApiPaths: apiEvidence.cachedPaths,
    routeRendered,
    responseError: apiEvidence.responseError,
    navigationError,
    renderedChars: text.length,
    visibleAlerts,
    visibleBusy,
    newConsoleErrors: consoleErrors.slice(before),
    visibleText: text.replace(/\s+/g, " ").slice(0, 220),
    screenshot: shots,
  };
  report.routes.push(routeReport);
  if (routeReport.navigationError) acceptanceFailures.push({ check: "route-navigation", route, reason: routeReport.navigationError });
  // Shared account resources remain valid across SPA routes. A prior successful
  // read in this signed-in session can therefore prove a cache-backed route only
  // when navigation triggered no new dependency request; the page heading still
  // has to identify the requested route.
  if (!routeReport.routeApiVerified) acceptanceFailures.push({ check: "route-api", route, reason: routeReport.responseError || "route produced neither a successful API read nor a valid session-cache read" });
  if (routeReport.renderedChars === 0 || !routeReport.routeRendered) acceptanceFailures.push({ check: "route-render", route, reason: "route-specific heading or content did not render" });
  if (routeReport.visibleAlerts > 0) acceptanceFailures.push({ check: "route-alert", route, count: routeReport.visibleAlerts, reason: "route rendered an error alert" });
  if (routeReport.visibleBusy > 0) acceptanceFailures.push({ check: "route-loading", route, count: routeReport.visibleBusy, reason: "route still has visible loading state" });
  if (routeReport.newConsoleErrors.length > 0) acceptanceFailures.push({ check: "route-console", route, reason: "route emitted console errors" });
}

// Deep links retained for bookmarks must history-replace into their canonical
// destinations instead of silently rendering Overview.
const aliasFailures = [];
for (const alias of ALIASES) {
  let navigationError = null;
  const canonicalRoute = alias.route === "#/network-incentives" ? "#/insights?view=network" : "#/license-pass";
  const observation = observeRouteApi(canonicalRoute);
  try {
    await page.goto(`${BASE}/${alias.route}`, { waitUntil: "domcontentloaded" });
  } catch (error) {
    navigationError = String(error).split("\n")[0];
  }
  await page.waitForTimeout(2500);
  const apiEvidence = await routeApiEvidence(canonicalRoute, observation);
  observation.stop();
  const canonicalUrl = page.url();
  const aliasRedirected = alias.expected.test(canonicalUrl);
  if (!aliasRedirected) {
    const failure = { route: alias.route, canonicalUrl };
    aliasFailures.push(failure);
    acceptanceFailures.push({ check: "alias-redirect", ...failure, reason: "legacy alias did not reach its canonical route" });
  }
  const aliasText = await page.locator("main, #root").first().innerText().catch(() => "");
  const aliasRendered = await routeHeadingMatches(canonicalRoute);
  const aliasAlerts = await page.locator('[role="alert"]:visible').count().catch(() => 0);
  const aliasBusy = await page.locator('[aria-busy="true"]:visible').count().catch(() => 0);
  if (navigationError) acceptanceFailures.push({ check: "alias-navigation", route: alias.route, reason: navigationError });
  if (!apiEvidence.verified) acceptanceFailures.push({ check: "alias-api", route: alias.route, reason: apiEvidence.responseError || "legacy alias produced neither a successful API read nor a valid session-cache read" });
  if (aliasText.length === 0 || !aliasRendered) acceptanceFailures.push({ check: "alias-render", route: alias.route, reason: "legacy alias did not render its canonical route heading" });
  if (aliasAlerts > 0) acceptanceFailures.push({ check: "alias-alert", route: alias.route, count: aliasAlerts, reason: "legacy alias rendered an error alert" });
  if (aliasBusy > 0) acceptanceFailures.push({ check: "alias-loading", route: alias.route, count: aliasBusy, reason: "legacy alias still has visible loading state" });
  report.routes.push({
    route: alias.route,
    canonicalUrl,
    aliasRedirected,
    routeApiVerified: apiEvidence.verified,
    routeApiSource: apiEvidence.source,
    cachedApiPaths: apiEvidence.cachedPaths,
    routeRendered: aliasRendered,
    title: await page.title(),
    renderedChars: aliasText.length,
    visibleAlerts: aliasAlerts,
    visibleBusy: aliasBusy,
    navigationError,
    routeResponseReceived: Boolean(apiEvidence.response),
    routeResponseStatus: apiEvidence.response?.status() ?? null,
    responseError: apiEvidence.responseError,
    visibleText: aliasText.replace(/\s+/g, " ").slice(0, 220),
    screenshot: `${SHOTS}/${alias.route.replace(/[#/]/g, "") || "root"}.png`,
  });
  await page.screenshot({ path: `${SHOTS}/${alias.route.replace(/[#/]/g, "") || "root"}.png`, fullPage: true });
}
report.aliasFailures = aliasFailures;

// Leave the throwaway account signed out rather than holding a live session.
await page.locator('[aria-label="Sign out of Unetwork"]').click();
await page.locator('[aria-label="Sign out of Unetwork"]').waitFor({ state: "detached", timeout: 30000 }).catch(() => null);
report.signedOut = (await page.locator("body").innerText()).includes("Sign in to Unetwork");
if (!report.signedOut) acceptanceFailures.push({ check: "sign-out", reason: "sign-out did not return to the anonymous view" });
if (consoleErrors.length > 0) acceptanceFailures.push({ check: "console", count: consoleErrors.length, reason: "browser emitted console errors" });
// Signing out deliberately aborts the in-flight session read, so that one
// aborted request is expected. Every other failed request is still a defect.
const unexpectedRequestFailures = failedRequests.filter((entry) => !(entry.includes("/api/session") && entry.includes("ERR_ABORTED")));
if (unexpectedRequestFailures.length > 0) acceptanceFailures.push({ check: "request", count: unexpectedRequestFailures.length, reason: `browser requests failed: ${unexpectedRequestFailures.slice(0, 3).join("; ")}` });
if (nonOkResponses.length > 0) acceptanceFailures.push({ check: "response", count: nonOkResponses.length, reason: "browser responses were not OK" });
report.failures = acceptanceFailures;

await browser.close();
console.log(JSON.stringify(report, null, 2));
if (acceptanceFailures.length > 0) process.exitCode = 1;
