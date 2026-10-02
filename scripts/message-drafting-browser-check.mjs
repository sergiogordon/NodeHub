// Loopback-only regression: real BFF and UI, synthetic provider data, no sends.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer as createViteServer } from "vite";
import { createBffServer } from "../server/bff.mjs";
import { authenticatedReadsFixture as fixture } from "../server/fixtures.mjs";

const out = "artifacts/message-drafting";
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const stamp = new Date().toISOString();
const row = fixture.licenses.list.find(item => item.id === "fixture-license-1");
const record = fixture.messagingDetail.conversation;
const originalMessages = structuredClone(record.messages);
const eligibility = fixture.messagingDetail.eligibility[0];
const report = { evidence: "synthetic provider fixtures through actual BFF and rendered UI", checks: [], failures: [], browserErrors: [] };
const check = async (name, task) => {
  try { await task(); report.checks.push(name); console.log(`PASS ${name}`); }
  catch (error) { report.failures.push({ name, error: String(error) }); console.log(`FAIL ${name}: ${error}`); }
};
function scenario({ flagged = true, body = "Can you confirm the node uptime?", mine = false, empty = false, eligible = true } = {}) {
  row.flagged = flagged;
  eligibility.isEligible = eligible;
  eligibility.reason = eligible ? "OK" : "THEIR_OPT_IN_REQUIRED";
  record.messages = empty ? [] : [{ ...originalMessages[0], body, sentAt: stamp, senderUserId: mine ? record.conversation.unoUserId : record.conversation.uloUserId }];
  record.conversation.updatedAt = stamp;
  for (const item of fixture.messaging) { item.lastMessageAt = stamp; item.lastMessageBody = body; item.unreadCount = 1; }
}
scenario();
const bff = createBffServer({ env: {}, config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: ["http://localhost:5173"] } });
await new Promise(resolve => bff.listen(0, "127.0.0.1", resolve));
const bffUrl = `http://127.0.0.1:${bff.address().port}`;
const assistPath = "/api/licenses/messaging/assist/draft?licenseId=fixture-license-1&page=1";
const readAssist = async () => {
  const response = await fetch(bffUrl + assistPath);
  assert.equal(response.status, 200);
  return (await response.json()).data;
};
let vite, browser;
try {
  for (const flagged of [true, false, null]) {
    await check(`HTTP ordinary reply, flagged=${flagged}`, async () => {
      scenario({ flagged });
      const result = await readAssist();
      assert.ok(result.draft?.length > 0, "ordinary support request must have a draft");
      assert.equal(result.state, flagged === true ? "hold" : "ready");
      if (flagged === true) {
        assert.equal(result.risk, "review");
        assert.equal(result.reasonCode, "LICENSE_FLAGGED");
        assert.match(result.summary, /flagged/i);
      }
    });
  }
  for (const item of [
    { name: "answered flagged thread", options: { mine: true }, state: "no_action", reason: "WAITING_FOR_ULO" },
    { name: "empty flagged thread", options: { empty: true }, state: "no_action", reason: "NO_INBOUND_MESSAGE" },
    { name: "sensitive flagged request", options: { body: "Please send your private key" }, state: "hold", reason: "SENSITIVE_CREDENTIAL_REQUEST" },
    { name: "flagged escalation", options: { body: "My rewards are missing" }, state: "escalation", reason: "ESCALATE_MISSING_REWARDS" },
    { name: "ineligible flagged thread", options: { eligible: false }, state: "unavailable", reason: "THEIR_OPT_IN_REQUIRED" },
  ]) {
    await check(`HTTP ${item.name}`, async () => {
      scenario(item.options);
      const result = await readAssist();
      assert.equal(result.state, item.state);
      assert.equal(result.reasonCode, item.reason);
      assert.equal(result.draft, null);
    });
  }
  scenario();
  vite = await createViteServer({ cacheDir: out + "/vite-cache", server: { host: "127.0.0.1", port: 0, proxy: { "/api": { target: bffUrl, changeOrigin: false } } } });
  await vite.listen();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ channel: "chrome", headless: true });
  report.browser = browser.version();
  for (const width of process.argv.includes("--http-only") ? [] : [375, 768, 1280, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    const page = await context.newPage();
    await page.addInitScript(() => globalThis.localStorage.setItem("nodehub-theme", "dark"));
    page.setDefaultTimeout(8000);
    page.on("pageerror", error => report.browserErrors.push(String(error)));
    const requests = [];
    let delay = false, fail = false;
    let release, gate;
    await page.route("**/api/licenses/messaging/assist/draft?**", async route => {
      requests.push(new URL(route.request().url()));
      if (delay) await gate;
      if (fail) return route.fulfill({ status: 503, json: { version: 1, route: "/api/licenses/messaging/assist/draft", state: "unavailable", data: null, reason: "UPSTREAM_UNAVAILABLE", sources: [] } });
      return route.continue();
    });
    const sends = [];
    page.on("request", request => { if (request.url().includes("/send/")) sends.push(request.url()); });
    // Two synthetic threads for one license exercise local draft isolation.
    // Draft HTTP responses still come from the actual BFF; provider-level
    // historical binding is exercised by message-drafting-provider-check.mjs.
    await page.route("**/api/licenses/messaging/inbox?**", async route => {
      const response = await route.fetch();
      const envelope = await response.json();
      const first = envelope.data.items[0];
      envelope.data.items = [{ ...first, alias: "Current operator" }, { ...first, conversationId: "fixture-old-thread", alias: "Previous operator" }];
      await route.fulfill({ response, json: envelope });
    });
    await check(`browser ${width}: flagged draft, review warning, selected thread`, async () => {
      await page.goto(base + "/#/messages");
      const cookie = page.getByRole("region", { name: "Cookie notice", exact: true });
      if (await cookie.count()) await cookie.getByRole("button").click();
      const conversation = page.locator(".message-conversation-row").filter({ hasText: "Current operator" });
      await conversation.click();
      await page.getByRole("heading", { name: "Current operator", exact: true }).waitFor();
      await page.getByRole("button", { name: "Suggest reply", exact: true }).click();
      await page.waitForFunction(() => Boolean(globalThis.document.querySelector("textarea.message-composer-input")?.value));
      assert.match(await page.locator("textarea.message-composer-input").inputValue(), /uptime|online|status/i);
      assert.equal(requests.at(-1).searchParams.get("conversationId"), record.conversation.id);
      await page.getByText("Decision details", { exact: true }).first().click();
      await page.getByText(/flagged in the provider record/).first().waitFor();
      assert.equal(await page.getByRole("button", { name: "Review reply", exact: true }).isEnabled(), true);
      assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth), true);
      await page.screenshot({ path: `${out}/flagged-draft-${width}.png`, fullPage: true });
    });
    if (!await page.locator("textarea.message-composer-input").count()) {
      await page.screenshot({ path: `${out}/failure-${width}.png`, fullPage: true });
      await writeFile(`${out}/failure-${width}.txt`, await page.locator("body").innerText());
      await context.close();
      continue;
    }
    await check(`browser ${width}: delayed response preserves typing`, async () => {
      const composer = page.locator("textarea.message-composer-input");
      await composer.fill("");
      delay = true; gate = new Promise(resolve => { release = resolve; });
      await page.getByRole("button", { name: "Suggest reply", exact: true }).click();
      await page.getByRole("button", { name: "Preparing reply…", exact: true }).waitFor();
      await composer.fill("My manual reply, typed while the draft loads.");
      
      delay = false; release(); release = null;
      await page.getByRole("button", { name: "Suggest reply", exact: true }).waitFor();
      assert.equal(await composer.inputValue(), "My manual reply, typed while the draft loads.");
    });
    await check(`browser ${width}: failed refresh keeps draft and recovers`, async () => {
      const composer = page.locator("textarea.message-composer-input");
      fail = true;
      const failedResponse = page.waitForResponse(response => response.url().includes("/assist/draft") && response.status() === 503);
      await page.getByRole("button", { name: "Suggest reply", exact: true }).click();
      await failedResponse;
      await page.getByRole("button", { name: "Suggest reply", exact: true }).waitFor();
      assert.equal(await composer.inputValue(), "My manual reply, typed while the draft loads.");
      assert.equal(await page.getByRole("button", { name: "Use this draft", exact: true }).isDisabled(), true);
      await composer.fill("");
      const emptyFailure = page.waitForResponse(response => response.url().includes("/assist/draft") && response.status() === 503);
      await page.getByRole("button", { name: "Suggest reply", exact: true }).click();
      await emptyFailure;
      await page.getByRole("button", { name: "Suggest reply", exact: true }).waitFor();
      assert.equal(await composer.inputValue(), "", "a cached suggestion must not be reapplied after a failed refresh");
      fail = false;
      await composer.fill("");
      await page.getByRole("button", { name: "Suggest reply", exact: true }).click();
      await page.waitForFunction(() => Boolean(globalThis.document.querySelector("textarea.message-composer-input")?.value));
      assert.equal(sends.length, 0, "drafting never sends a message");
    });
    await check(`browser ${width}: switching same-license threads keeps drafts separate`, async () => {
      const composer = page.locator("textarea.message-composer-input");
      await composer.fill("Reply for the current operator only.");
      delay = true; gate = new Promise(resolve => { release = resolve; });
      await page.getByRole("button", { name: "Suggest reply", exact: true }).click();
      await page.getByRole("button", { name: "Preparing reply…", exact: true }).waitFor();
      await page.getByRole("button", { name: "Back to inbox", exact: true }).click();
      await page.locator(".message-conversation-row").filter({ hasText: "Previous operator" }).click();
      await page.getByRole("heading", { name: "Previous operator", exact: true }).waitFor();
      await composer.waitFor();
      assert.equal(await composer.inputValue(), "");
      await composer.fill("Reply for the previous operator only.");
      delay = false; release(); release = null;
      await page.getByRole("button", { name: "Back to inbox", exact: true }).click();
      await page.locator(".message-conversation-row").filter({ hasText: "Current operator" }).click();
      await composer.waitFor();
      assert.equal(await composer.inputValue(), "Reply for the current operator only.");
      await page.reload();
      await page.locator(".message-conversation-row").filter({ hasText: "Previous operator" }).click();
      await composer.waitFor();
      assert.equal(await composer.inputValue(), "Reply for the previous operator only.");
      assert.equal(sends.length, 0);
    });
    await context.close();
  }
} finally {
  await browser?.close();
  await vite?.close();
  await new Promise(resolve => bff.close(resolve));
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
assert.equal(report.failures.length, 0, "See artifacts/message-drafting/report.json");
assert.deepEqual(report.browserErrors, []);
