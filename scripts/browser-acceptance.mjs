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
const ROUTES = ["#/overview", "#/nodes", "#/rewards", "#/trends", "#/insights", "#/insights?view=network", "#/tasks", "#/license-pass", "#/messages", "#/bridge", "#/licenses", "#/security", "#/settings"];
const ALIASES = [
  { route: "#/network-incentives", expected: /#\/insights\?view=network/ },
  { route: "#/dispenser", expected: /#\/license-pass/ },
];

const { chromium } = await import(process.env.PW_MODULE ?? "/opt/homebrew/lib/node_modules/playwright/index.mjs");

const privateKey = process.env.ACCEPT_PRIVATE_KEY ?? generatePrivateKey();
const account = privateKeyToAccount(privateKey);
// Diagnostics go to stderr so stdout stays parseable JSON.
if (!process.env.ACCEPT_PRIVATE_KEY) console.error(`# throwaway key ${privateKey}\n# wallet ${account.address}`);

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
page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(`${message.text()}`); });
page.on("requestfailed", (request) => failedRequests.push(`${request.url()} ${request.failure()?.errorText}`));
page.on("response", (response) => { if (response.status() >= 400) nonOkResponses.push(`HTTP ${response.status()} ${response.url()}`); });
page.on("response", async (response) => {
  if (!response.url().includes("/api/")) return;
  let body = "";
  try { body = (await response.text()).slice(0, 300); } catch { /* body already consumed */ }
  const setCookie = response.headers()["set-cookie"];
  authTraffic.push(`${response.status()} ${new URL(response.url()).pathname}${setCookie ? ` [set-cookie: ${setCookie.replace(/=[^;]+/, "=<redacted>")}]` : ""} ${body}`);
});

const report = { base: BASE, wallet: account.address, signIn: {}, routes: [], consoleErrors, failedRequests, nonOkResponses };

await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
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
// The shell renders the address shortened (`0x4162…b72F`), so the last four
// characters are the part that proves the signed-in wallet is on screen.
report.signIn.walletShown = (await page.locator("body").innerText()).toUpperCase().includes(account.address.slice(-4).toUpperCase());

for (const route of ROUTES) {
  const before = consoleErrors.length;
  const responsePromise = page.waitForResponse((response) => response.url().includes("/api/") && response.status() < 400, { timeout: 20000 }).catch(() => null);
  await page.goto(`${BASE}/${route}`, { waitUntil: "domcontentloaded" });
  await responsePromise;
  await page.waitForTimeout(2500);
  const text = await page.locator("main, #root").first().innerText().catch(() => "");
  const shots = `${SHOTS}/${route.replace(/[#/]/g, "") || "root"}.png`;
  await page.screenshot({ path: shots, fullPage: true });
  report.routes.push({
    route,
    title: await page.title(),
    renderedChars: text.length,
    newConsoleErrors: consoleErrors.slice(before),
    visibleText: text.replace(/\s+/g, " ").slice(0, 220),
    screenshot: shots,
  });
}

// Deep links retained for bookmarks must history-replace into their canonical
// destinations instead of silently rendering Overview.
for (const alias of ALIASES) {
  await page.goto(`${BASE}/${alias.route}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(700);
  report.routes.push({
    route: alias.route,
    canonicalUrl: page.url(),
    aliasRedirected: alias.expected.test(page.url()),
    title: await page.title(),
    visibleText: (await page.locator("main, #root").first().innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 220),
    screenshot: `${SHOTS}/${alias.route.replace(/[#/]/g, "") || "root"}.png`,
  });
  await page.screenshot({ path: `${SHOTS}/${alias.route.replace(/[#/]/g, "") || "root"}.png`, fullPage: true });
}

// Leave the throwaway account signed out rather than holding a live session.
await page.locator('[aria-label="Sign out of Unetwork"]').click();
await page.locator('[aria-label="Sign out of Unetwork"]').waitFor({ state: "detached", timeout: 30000 }).catch(() => null);
report.signedOut = (await page.locator("body").innerText()).includes("Sign in to Unetwork");

await browser.close();
console.log(JSON.stringify(report, null, 2));
