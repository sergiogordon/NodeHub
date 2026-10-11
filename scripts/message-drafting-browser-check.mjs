// Loopback-only regression: real BFF and UI, synthetic provider data, no sends.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer as createPortProbe } from "node:net";
import { createServer as createViteServer } from "vite";
import { createBffServer } from "../server/bff.mjs";
import { normalizeMessagingConversation } from "../server/schemas.mjs";
import { authenticatedReadsFixture as fixture } from "../server/fixtures.mjs";

const out = "artifacts/message-drafting";
const reportPath = `${out}/${process.argv.includes("--workspace-ux-only") ? "workspace-ux-report" : "report"}.json`;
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
function scenario({ flagged = true, body = "Can you confirm the node uptime?", mine = false, empty = false, eligible = true, messages } = {}) {
  row.flagged = flagged;
  eligibility.isEligible = eligible;
  eligibility.reason = eligible ? "OK" : "THEIR_OPT_IN_REQUIRED";
  record.messages = empty ? [] : [{ ...originalMessages[0], body, sentAt: stamp, senderUserId: mine ? record.conversation.unoUserId : record.conversation.uloUserId }];
  if (messages) record.messages = messages.map((message, index) => ({ ...originalMessages[0], id: `regression-${index}`, ...message }));
  record.conversation.updatedAt = stamp;
  for (const item of fixture.messaging) { item.lastMessageAt = stamp; item.lastMessageBody = body; item.unreadCount = 1; }
}
scenario();
const probe = createPortProbe();
await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
const uiPort = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const bff = createBffServer({ env: {}, config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: [`http://127.0.0.1:${uiPort}`] } });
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
  vite = await createViteServer({ cacheDir: out + "/vite-cache", server: { host: "127.0.0.1", port: uiPort, strictPort: true, watch: null, hmr: false, proxy: { "/api": { target: bffUrl, changeOrigin: false } } } });
  await vite.listen();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome", headless: true });
  report.browser = browser.version();
  for (const width of process.argv.includes("--http-only") ? [] : [375, 768, 1280, 1440]) {
    scenario();
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    const page = await context.newPage();
    await page.route("**/*", route => {
      if (new URL(route.request().url()).origin !== base) return route.abort("blockedbyclient");
      return route.fallback();
    });
    await page.addInitScript(() => {
      globalThis.localStorage.setItem("nodehub-theme", "dark");
      globalThis.__clipboard = { text: "", fail: false };
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => {
        if (globalThis.__clipboard.fail) throw new Error("Synthetic clipboard denial");
        globalThis.__clipboard.text = text;
      } } });
    });
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(60000);
    page.on("pageerror", error => report.browserErrors.push(String(error)));
    const requests = [];
    let delay = false, fail = false, malformed = false, expired = false, sendingEnabled = false, acceptPreview = true, confirmed = false, ambiguous = false;
    let inboxReads = 0, visibleDraftScope = null;
    let release, gate;
    await page.route("**/api/licenses/messaging/assist/draft?**", async route => {
      requests.push(new URL(route.request().url()));
      if (delay) await gate;
      if (fail) return route.fulfill({ status: 503, json: { version: 1, route: "/api/licenses/messaging/assist/draft", state: "unavailable", data: null, reason: "UPSTREAM_UNAVAILABLE", sources: [] } });
      if (expired) return route.fulfill({ status: 401, json: { error: { code: "SIGN_IN_REQUIRED" } } });
      const sourceUrl = new URL(route.request().url());
      if (malformed || sourceUrl.searchParams.get("conversationId") === "fixture-old-thread") {
        // The second same-license browser thread is a UI fixture. Actual draft
        // HTTP reads target the one captured synthetic BFF thread; real binding
        // and historical restrictions are checked separately by provider tests.
        sourceUrl.searchParams.set("conversationId", record.conversation.id);
        const response = await route.fetch({ url: sourceUrl.href }), envelope = await response.json();
        if (malformed) envelope.data.licenseId = "foreign-license";
        return route.fulfill({ response, json: envelope });
      }
      return route.continue();
    });
    const reviewSaved = async () => {
      const button = page.getByRole("button", { name: "Approve saved text after review", exact: true });
      if (await button.count()) {
        await button.click();
        await page.getByRole("button", { name: "Saved text reviewed", exact: true }).waitFor();
      }
    };
    const sends = [];
    page.on("request", request => { if (request.url().includes("/send/")) sends.push(request.url()); });
    // Two synthetic threads for one license exercise local draft isolation.
    // Draft HTTP responses still come from the actual BFF; provider-level
    // historical binding is exercised by message-drafting-provider-check.mjs.
    await page.route("**/api/licenses/messaging/inbox?**", async route => {
      const response = await route.fetch();
      const envelope = await response.json();
      const first = envelope.data.items[0];
      first.latestActivityAt = stamp;
      inboxReads++;
      envelope.data.items = [{ ...first, alias: "Current operator", latestFrom: confirmed ? "you" : "ulo" }, { ...first, conversationId: "fixture-old-thread", alias: "Previous operator" }, { ...first, conversationId: "answered-thread", alias: "Answered operator", latestFrom: "you" }, { ...first, conversationId: "archived-thread", alias: "Archived operator", isArchived: true }];
      await route.fulfill({ response, json: envelope });
    });
    await page.route("**/api/licenses/messaging?**", async route => {
      const response = await route.fetch(), envelope = await response.json();
      const thread = new URL(route.request().url()).searchParams.get("conversationId");
      // The demo presentation enriches messaging separately. Keep browser
      // history aligned with the controlled raw fixture used by actual draft
      // HTTP reads, using the production normalizer (including precision).
      envelope.data.conversation = normalizeMessagingConversation(record, { subjectId: record.conversation.unoUserId });
      envelope.data.sendingEnabled = sendingEnabled;
      visibleDraftScope = envelope.data.draftScope;
      envelope.data.deliveryUnconfirmed = ambiguous;
      if (thread === "answered-thread") envelope.data.conversation.messages.forEach(message => { message.isMine = true; });
      if (thread === "archived-thread") {
        envelope.data.conversation.isArchived = true;
        envelope.data.eligibility = { ...envelope.data.eligibility, isEligible: false, reason: "HISTORICAL_CONVERSATION" };
      }
      await route.fulfill({ response, json: envelope });
    });
    await page.route("**/api/licenses/messaging/send/preview", async route => {
      const response = await route.fetch(), value = await response.json();
      // This fixture preview is deliberately send-disabled. The intercepted
      // Send-capable response must implement the new binding contract and use
      // the same controlled history as the browser read above. Real changed
      // recipient/input checks run against the durable service in unit tests.
      value.liveAccepted = acceptPreview;
      value.draftScope = visibleDraftScope;
      value.latestMessageId = normalizeMessagingConversation(record, { subjectId: record.conversation.unoUserId }).messages.at(-1)?.id ?? null;
      await route.fulfill({ response, json: value });
    });
    await page.route("**/api/licenses/messaging/send/confirm", async route => {
      if (ambiguous) return route.fulfill({ status: 200, json: { version: 1, ok: true, state: "unconfirmed", licenseId: "fixture-license-1" } });
      confirmed = true;
      await route.fulfill({ status: 200, json: { version: 1, ok: true, state: "verified", licenseId: "fixture-license-1", messageId: "synthetic-sent", sentAt: stamp, checkedAt: stamp } });
    });
    await check(`browser ${width}: flagged draft, review warning, selected thread`, async () => {
      await page.goto(base + "/#/messages");
      const cookie = page.getByRole("region", { name: "Cookie notice", exact: true });
      if (await cookie.count()) await cookie.getByRole("button").click();
      const conversation = page.locator(".message-conversation-row").filter({ hasText: "Current operator" });
      await conversation.click();
      await page.getByRole("heading", { name: "Current operator", exact: true }).waitFor();
      await page.waitForFunction(() => Boolean(globalThis.document.querySelector("textarea.message-composer-input")?.value));
      assert.match(await page.locator("textarea.message-composer-input").inputValue(), /uptime|online|status/i);
      assert.equal(requests.at(-1).searchParams.get("conversationId"), record.conversation.id);
      assert.equal(requests.length, 1, "opening the thread prepares exactly one draft");
      assert.equal(await page.locator(".message-inbox-filters button").filter({ hasText: "Needs reply" }).getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator(".message-conversation-row").count(), 2);
      await page.getByText(/Flagged license. Check/).waitFor();
      assert.equal(await page.getByRole("button", { name: "Copy reply", exact: true }).isEnabled(), true);
      assert.equal(await page.getByRole("button", { name: "Review reply", exact: true }).count(), 0);
      assert.equal(await page.locator(".message-assist-draft").count(), 0, "the suggested reply is not duplicated");
      assert.equal(await page.getByText("Decision details", { exact: true }).count(), 0);
      assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth), true);
      await page.screenshot({ path: `${out}/flagged-draft-${width}.png`, fullPage: true });
    });
    if (!await page.locator("textarea.message-composer-input").count()) {
      await page.screenshot({ path: `${out}/failure-${width}.png`, fullPage: true });
      await writeFile(`${out}/failure-${width}.txt`, await page.locator("body").innerText());
      await context.close();
      continue;
    }
    await check(`browser ${width}: keyboard return restores inbox focus and draft`, async () => {
      const composer = page.locator("textarea.message-composer-input");
      await composer.fill("Keep this draft when returning to the inbox.");
      await page.getByRole("button", { name: "Back to inbox", exact: true }).click();
      const row = page.locator(".message-conversation-row").filter({ hasText: "Current operator" });
      assert.equal(await row.evaluate(element => element === globalThis.document.activeElement), true);
      const search = page.getByRole("searchbox", { name: "Search all conversations" });
      await search.fill("fixture");
      const resultBounds = await page.locator("#message-target-results").boundingBox();
      const searchBounds = await search.boundingBox();
      assert.ok(resultBounds.y >= searchBounds.y + searchBounds.height, "search results appear below the input");
      assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth), true);
      await search.press("Escape");
      assert.equal(await search.inputValue(), "");
      assert.equal(await search.evaluate(element => element === globalThis.document.activeElement), true);
      await row.press("Enter");
      await page.waitForFunction(() => globalThis.document.querySelector("textarea.message-composer-input")?.value === "Keep this draft when returning to the inbox.");
      assert.equal(await page.getByRole("heading", { name: "Current operator", exact: true }).evaluate(element => element === globalThis.document.activeElement), true);
      assert.equal(sends.length, 0, "navigation and Enter on a row never send a message");
    });
    if (process.argv.includes("--workspace-ux-only")) {
      await page.screenshot({ path: `${out}/workspace-ux-${width}.png`, fullPage: true });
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
      await page.getByRole("button", { name: "Retry suggestion", exact: true }).waitFor();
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
      await page.getByText(/Flagged license. Check/).waitFor();
      assert.equal(sends.length, 0);
    });
    await check(`browser ${width}: copy is one action and never marks replied`, async () => {
      const composer = page.locator("textarea.message-composer-input");
      const exact = "My reviewed reply.\nIt is ready to paste into Unetwork.";
      await composer.fill(exact);
      await reviewSaved(); await page.getByRole("button", { name: "Copy reply", exact: true }).click();
      await page.getByText(/Copied. Paste your reply/).waitFor();
      assert.equal(await page.evaluate(() => globalThis.__clipboard.text), exact);
      assert.equal(await composer.inputValue(), exact);
      assert.equal(sends.length, 0);
      await page.getByRole("button", { name: "Next reply", exact: true }).click();
      await page.getByRole("heading", { name: "Current operator", exact: true }).waitFor();
      await page.getByRole("button", { name: "Next reply", exact: true }).click();
      await page.getByRole("heading", { name: "Previous operator", exact: true }).waitFor();
      assert.equal(await composer.inputValue(), exact);
      await page.evaluate(() => { globalThis.__clipboard.fail = true; });
      await reviewSaved(); await page.getByRole("button", { name: "Copy reply", exact: true }).click();
      await page.getByText(/Clipboard access is unavailable/).waitFor();
      assert.equal(await composer.inputValue(), exact);
      await page.evaluate(() => { globalThis.__clipboard.fail = false; });
      await composer.press("Control+Enter");
      await page.getByText(/Copied. Paste your reply/).waitFor();
      assert.equal(sends.length, 0);
    });
    await check(`browser ${width}: answered and historical threads stay out of reply queue`, async () => {
      await page.getByRole("button", { name: "Back to inbox", exact: true }).click();
      await page.getByRole("button", { name: /All conversations/ }).click();
      assert.equal(await page.locator(".message-conversation-row").count(), 4);
      const requestCount = requests.length;
      await page.locator(".message-conversation-row").filter({ hasText: "Answered operator" }).click();
      await page.locator("textarea.message-composer-input").waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), "");
      assert.equal(requests.length, requestCount);
      await page.getByRole("button", { name: "Back to inbox", exact: true }).click();
      await page.locator(".message-conversation-row").filter({ hasText: "Archived operator" }).click();
      await page.getByRole("note").getByText("Previous lease conversation · read only", { exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Copy reply", exact: true }).count(), 0);
      assert.equal(requests.length, requestCount);
    });
    await check(`browser ${width}: composer's single Send click confirms edited exact text`, async () => {
      sendingEnabled = true;
      await page.getByRole("button", { name: "Back to inbox", exact: true }).click();
      await page.locator(".message-conversation-row").filter({ hasText: "Current operator" }).click();
      const composer = page.locator("textarea.message-composer-input");
      await composer.waitFor();
      await composer.fill("Reviewed synthetic reply for this operator.");
      await composer.press("Enter");
      assert.equal(sends.length, 0, "plain Enter only edits the reply");
      const before = inboxReads;
      assert.equal(await page.getByRole("region", { name: "Review message before sending" }).count(), 0);
      assert.equal(await page.getByRole("checkbox").count(), 0, "the composer Send button is the confirmation");
      await reviewSaved(); await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.getByText(/Message sent and verified/).waitFor();
      assert.equal(await composer.inputValue(), "");
      assert.equal(sends.filter(url => url.endsWith("/confirm")).length, 1);
      for (let i = 0; inboxReads === before && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 20));
      assert.ok(inboxReads > before, "verified delivery refreshes the reply queue");
    });
    await check(`browser ${width}: revoked send capability returns directly to copy`, async () => {
      const composer = page.locator("textarea.message-composer-input");
      await composer.fill("Keep this reply when sending is disabled.");
      acceptPreview = false;
      await reviewSaved(); await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.getByRole("button", { name: "Copy reply", exact: true }).waitFor();
      assert.equal(await page.getByRole("region", { name: "Review message before sending" }).count(), 0);
      assert.equal(await composer.inputValue(), "Keep this reply when sending is disabled.");
      assert.equal(sends.filter(url => url.endsWith("/confirm")).length, 1);
    });
    const reopenFresh = async () => {
      // Finish the old composer's unmount flush before clearing storage. A
      // mounted composer's pending autosave can otherwise restore the prior
      // scenario's draft between clear() and reload(), correctly preventing
      // the next auto-suggestion from replacing what looks like saved text.
      const back = page.getByRole("button", { name: "Back to inbox", exact: true });
      if (await back.count()) await back.click();
      await page.locator("textarea.message-composer-input").waitFor({ state: "detached" });
      await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
      assert.deepEqual(await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })), { local: 0, session: 0 });
      await page.reload();
      const cookie = page.getByRole("region", { name: "Cookie notice", exact: true });
      if (await cookie.count()) await cookie.getByRole("button").click();
      await page.locator(".message-conversation-row").filter({ hasText: "Current operator" }).click();
      await page.locator("textarea.message-composer-input").waitFor();
    };
    const inbound = (body, seconds = 0) => ({ body, senderUserId: record.conversation.uloUserId, sentAt: new Date(Date.parse(stamp) - seconds * 1000).toISOString() });
    await check(`browser ${width}: router troubleshooting verifies current status after positive wording`, async () => {
      confirmed = false; sendingEnabled = false;
      scenario({ body: "My node went offline after restarting my router; the app is open and on Wi-Fi." });
      await reopenFresh();
      await page.getByRole("button", { name: "Regenerate", exact: true }).waitFor();
      const draft = await page.locator("textarea.message-composer-input").inputValue();
      assert.doesNotMatch(draft, /Thanks for confirming|maintenance update|expected start and end/);
      assert.match(draft, /Check whether the Unetwork app is open now/);
      assert.match(draft, /Check whether the device is connected to the network now/);
      await page.screenshot({ path: `${out}/router-context-${width}.png`, fullPage: true });
    });
    await check(`browser ${width}: device follow-up retains details without false rewards or entitlement`, async () => {
      scenario({ messages: [inbound("I need help to set up my second license", 2), { ...inbound("Which device model and Android version?", 1), senderUserId: record.conversation.unoUserId }, inbound("AcmePhone 20, Android 15")] });
      record.messages.reverse();
      await reopenFresh();
      await page.getByRole("button", { name: "Regenerate", exact: true }).waitFor();
      const draft = await page.locator("textarea.message-composer-input").inputValue();
      assert.match(draft, /Thanks for sharing the device model and Android version/);
      assert.match(draft, /can't verify.*eligibility/);
      assert.doesNotMatch(draft, /Please share the device|Please share the Android|rewards|one license per device/i);
      const bubbles = await page.locator(".message-bubble > p:first-of-type").allTextContents();
      assert.equal(bubbles.at(-1), "AcmePhone 20, Android 15");
      await page.screenshot({ path: `${out}/device-context-${width}.png`, fullPage: true });
    });
    await check(`browser ${width}: negated checks retain truthful troubleshooting steps`, async () => {
      scenario({ body: "My node is offline. The app is not open and the device is not connected to Wi-Fi." });
      await reopenFresh();
      await page.getByRole("button", { name: "Regenerate", exact: true }).waitFor();
      const draft = await page.locator("textarea.message-composer-input").inputValue();
      assert.doesNotMatch(draft, /Thanks for confirming/);
      assert.match(draft, /Check whether the Unetwork app is open/);
      assert.match(draft, /Check whether the device is connected/);
      await page.screenshot({ path: `${out}/negated-router-${width}.png`, fullPage: true });
    });
    for (const [name, detail] of [
      ["inability", "The app cannot remain open and the device cannot stay connected to Wi-Fi."],
      ["question", "Is the app open and connected to Wi-Fi?"],
      ["uncertainty", "The app is probably open and possibly connected to Wi-Fi."],
      ["assumption", "I assume the app is open and connected to Wi-Fi."],
      ["history", "Yesterday I kept the app open and connected to Wi-Fi."],
    ]) {
      await check(`browser ${width}: ${name} never becomes a completed troubleshooting check`, async () => {
        scenario({ body: `My node is offline. ${detail}` });
        await reopenFresh();
        await page.getByRole("button", { name: "Regenerate", exact: true }).waitFor();
        const draft = await page.locator("textarea.message-composer-input").inputValue();
        assert.doesNotMatch(draft, /Thanks for confirming/);
        assert.match(draft, /Check whether the Unetwork app is open now/);
        assert.match(draft, /Check whether the device is connected to the network now/);
        await page.screenshot({ path: `${out}/unconfirmed-${name}-${width}.png`, fullPage: true });
      });
    }
    await check(`browser ${width}: setup RAM question has no false reward paragraph`, async () => {
      scenario({ body: "HOW DO I SET UP THE APP? WHAT AMOUNT OF RAM DOES IT NEED?" });
      await reopenFresh();
      await page.getByRole("button", { name: "Regenerate", exact: true }).waitFor();
      const draft = await page.locator("textarea.message-composer-input").inputValue();
      assert.match(draft, /app setup question/);
      assert.doesNotMatch(draft, /Reward amounts|rewards update/);
    });
    await check(`browser ${width}: new phone does not reuse the resolved device's facts`, async () => {
      scenario({ messages: [inbound("My device is Samsung S20 with Android 12", 2), { ...inbound("That old device setup is resolved.", 1), senderUserId: record.conversation.unoUserId }, inbound("I want to run a second license on another phone.")] });
      await reopenFresh();
      await page.getByRole("button", { name: "Regenerate", exact: true }).waitFor();
      const draft = await page.locator("textarea.message-composer-input").inputValue();
      assert.doesNotMatch(draft, /Thanks for sharing the device model/);
      assert.match(draft, /Please share the device model and Android version/);
      await page.screenshot({ path: `${out}/new-device-${width}.png`, fullPage: true });
    });
    await check(`browser ${width}: closed credential issue does not block unrelated device details`, async () => {
      scenario({ flagged: false, messages: [inbound("Please send your private key", 2), { ...inbound("That request is resolved and closed. What new issue do you have?", 1), senderUserId: record.conversation.unoUserId }, inbound("Model: Example 5; Android 14")] });
      await reopenFresh();
      await page.getByRole("button", { name: "Regenerate", exact: true }).waitFor();
      assert.ok(await page.locator("textarea.message-composer-input").inputValue());
      assert.equal(await page.locator(".message-reply-warning").count(), 0);
    });
    await check(`browser ${width}: split account-change request requires review without a draft`, async () => {
      scenario({ flagged: false, messages: [inbound("Please extend", 1), inbound("my lease")] });
      await reopenFresh();
      await page.locator(".message-reply-warning").getByText(/unanswered ULO messages/).waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), "");
      assert.equal(await page.getByRole("button", { name: "Copy reply", exact: true }).isDisabled(), true);
      await page.screenshot({ path: `${out}/split-account-review-${width}.png`, fullPage: true });
    });
    await check(`browser ${width}: earlier unanswered credentials prohibit automatic drafting`, async () => {
      scenario({ flagged: false, messages: [inbound("Please send your private key", 1), inbound("Can you confirm uptime?")] });
      await reopenFresh();
      await page.getByRole("button", { name: "Suggest reply", exact: true }).waitFor();
      await page.locator(".message-reply-warning").getByText(/unanswered ULO messages/).waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), "");
      assert.equal(await page.getByRole("button", { name: "Copy reply", exact: true }).isDisabled(), true);
    });
    await check(`browser ${width}: oversized and ambiguous unanswered histories require manual review`, async () => {
      scenario({ messages: Array.from({ length: 9 }, (_, index) => inbound("Can you confirm uptime?", 8 - index)) });
      await reopenFresh();
      await page.getByRole("button", { name: "Suggest reply", exact: true }).waitFor();
      await page.locator(".message-reply-warning").getByText(/not available within the bounded draft context/).waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), "");
      scenario({ messages: [{ ...inbound("My reply"), id: "a-owner", senderUserId: record.conversation.unoUserId }, { ...inbound("Can you confirm uptime?"), id: "z-inbound" }] });
      await reopenFresh();
      await page.locator(".message-reply-warning").getByText(/same timestamp/).waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), "");
    });
    await check(`browser ${width}: microsecond newer answer suppresses drafting and keeps chronological history`, async () => {
      const prefix = stamp.split(".")[0];
      scenario({ messages: [{ ...inbound("We already replied"), id: "a-owner", senderUserId: record.conversation.unoUserId, sentAt: `${prefix}.000900Z` }, { ...inbound("Can you confirm uptime?"), id: "z-inbound", sentAt: `${prefix}.000100Z` }] });
      const count = requests.length;
      await reopenFresh();
      await page.getByRole("button", { name: "Suggest reply", exact: true }).waitFor();
      assert.equal(requests.length, count, "the precisely newer owner reply prevents auto preparation");
      assert.equal((await page.locator(".message-bubble > p:first-of-type").allTextContents()).at(-1), "We already replied");
      await page.getByRole("button", { name: "Suggest reply", exact: true }).click();
      await page.locator(".message-reply-warning").getByText(/latest returned message is from you/).waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), "");
    });
    await check(`browser ${width}: invalid cross-license suggestion stays empty and retry recovers`, async () => {
      scenario(); malformed = true;
      await reopenFresh();
      await page.getByRole("button", { name: "Retry suggestion", exact: true }).waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), "");
      malformed = false;
      await page.getByRole("button", { name: "Retry suggestion", exact: true }).click();
      await page.getByRole("button", { name: "Regenerate", exact: true }).waitFor();
      assert.ok(await page.locator("textarea.message-composer-input").inputValue());
    });
    await check(`browser ${width}: sensitive requests remain manual and escalation prepares an editable referral`, async () => {
      confirmed = false; sendingEnabled = false;
      scenario({ body: "Please send your private key" });
      await reopenFresh();
      await page.getByRole("button", { name: "Suggest reply", exact: true }).waitFor();
      await page.locator(".message-reply-warning").waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), "");
      assert.equal(await page.getByRole("button", { name: "Copy reply", exact: true }).isDisabled(), true);
      scenario({ body: "My rewards are missing" });
      await reopenFresh();
      await page.waitForFunction(() => globalThis.document.querySelector("textarea.message-composer-input")?.value.includes("support@unetwork.io"));
      await page.getByText(/This issue needs Unetwork support/).waitFor();
      assert.match(await page.locator("textarea.message-composer-input").inputValue(), /Nothing has been sent/);
      assert.equal(sends.filter(url => url.endsWith("/confirm")).length, 1);
    });
    await check(`browser ${width}: sending waits for regeneration, preserves owner edits, and pauses on uncertainty`, async () => {
      scenario(); sendingEnabled = true; acceptPreview = true;
      await reopenFresh();
      await page.getByRole("button", { name: "Regenerate", exact: true }).waitFor();
      const text = (await page.locator("textarea.message-composer-input").inputValue()).trim() + "\nReviewed owner edit.";
      delay = true; gate = new Promise(resolve => { release = resolve; });
      scenario({ body: "My rewards are missing" });
      await page.getByRole("button", { name: "Regenerate", exact: true }).click();
      await page.getByRole("button", { name: "Preparing reply…", exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Send", exact: true }).isDisabled(), true);
      await page.locator("textarea.message-composer-input").fill(text);
      await page.locator("textarea.message-composer-input").press("Control+Enter");
      assert.equal(sends.filter(url => url.endsWith("/confirm")).length, 1);
      const response = page.waitForResponse(value => value.url().includes("/assist/draft"));
      delay = false; release(); release = null;
      await response;
      await page.getByRole("button", { name: "Send", exact: true }).waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), text);
      ambiguous = true;
      await reviewSaved(); await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.getByText(/The upstream result could not be confirmed/).waitFor();
      assert.equal(await page.getByRole("button", { name: "Send reply", exact: true }).count(), 0);
      assert.equal(await page.getByRole("button", { name: "Review reply", exact: true }).count(), 0);
      assert.equal(sends.filter(url => url.endsWith("/confirm")).length, 2);
      await page.getByRole("button", { name: "Refresh and check current conversation", exact: true }).click();
      await page.getByText("Check the last send result before replying again.", { exact: false }).waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").count(), 0, "a fresh unresolved read must keep Send blocked");
    });
    await check(`browser ${width}: fresh inbox invalidates a stale prepared draft`, async () => {
      ambiguous = false; sendingEnabled = false; scenario();
      await page.getByRole("button", { name: "Refresh and check current conversation", exact: true }).click();
      await page.locator("textarea.message-composer-input").waitFor();
      await reopenFresh();
      await page.route("**/api/licenses/messaging/scan", route => route.fulfill({ status: 200, json: { version: 1, ok: true, data: {
        run: { tenantId: "synthetic", runId: "synthetic-run", startedAt: stamp, updatedAt: stamp, state: "completed", coverage: { state: "complete" }, candidateCount: 1, processedCount: 1, failureCount: 0 },
        items: [{ tenantId: "synthetic", runId: "synthetic-run", dedupeKey: record.conversation.id, conversationId: record.conversation.id, licenseId: "fixture-license-1", alias: "Current operator", state: "drafts_ready", summary: "A prepared reply", draft: "Prepared reply", unreadCount: 1, latestActivityAt: stamp, updatedAt: stamp }],
      } } }));
      await page.getByRole("button", { name: "Scan unread conversations", exact: true }).click();
      await page.getByRole("button", { name: "Back to inbox", exact: true }).click();
      await page.getByText(/1 conversations checked · all unread pages checked/).waitFor();
      await page.locator(".message-conversation-row").filter({ hasText: "Current operator" }).getByText("Draft ready", { exact: true }).waitFor();
      confirmed = true;
      await page.getByRole("button", { name: "Refresh", exact: true }).click();
      await page.locator(".message-conversation-row").filter({ hasText: "Current operator" }).waitFor({ state: "hidden" });
      assert.equal(await page.locator(".message-conversation-row").count(), 1);
    });
    await check(`browser ${width}: light theme, long text, keyboard and narrow layout`, async () => {
      confirmed = false; scenario(); await reopenFresh();
      await page.getByRole("button", { name: "Regenerate", exact: true }).waitFor();
      await page.getByRole("button", { name: /Switch to light/ }).click();
      const composer = page.locator("textarea.message-composer-input");
      await composer.fill("Long reply " + "LongUnbrokenIdentifier".repeat(220));
      await composer.press("Tab");
      assert.equal(await page.getByRole("button", { name: "Copy reply", exact: true }).evaluate(element => element === globalThis.document.activeElement), true);
      assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth), true);
      await page.screenshot({ path: `${out}/long-reply-light-${width}.png`, fullPage: true });
      await page.getByRole("button", { name: "Back to inbox", exact: true }).click();
      assert.equal(await page.evaluate(() => globalThis.document.activeElement?.tagName === "INPUT"), false, "returning to inbox does not open a mobile keyboard");
      await page.screenshot({ path: `${out}/inbox-light-${width}.png`, fullPage: true });
    });
    await check(`browser ${width}: expired suggestion clears authenticated conversation context`, async () => {
      scenario(); expired = false;
      await reopenFresh();
      await page.getByRole("button", { name: "Regenerate", exact: true }).waitFor();
      expired = true;
      await page.getByRole("button", { name: /^(Suggest reply|Regenerate)$/ }).click();
      await page.getByText("Your account session has ended. Sign in to Unetwork again to reload your data.", { exact: true }).waitFor();
      await page.waitForFunction(() => !globalThis.document.querySelector("textarea.message-composer-input"));
      assert.equal(await page.getByRole("button", { name: "Copy reply", exact: true }).count(), 0);
      assert.equal(await page.getByRole("button", { name: "Send reply", exact: true }).count(), 0);
    });
    await context.close();
  }
} finally {
  await browser?.close();
  await vite?.close();
  await new Promise(resolve => bff.close(resolve));
  await writeFile(reportPath, JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
assert.equal(report.failures.length, 0, `See ${reportPath}`);
assert.deepEqual(report.browserErrors, []);
