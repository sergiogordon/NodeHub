// Local-only UI acceptance. All customer content is synthetic; sends are blocked.
/* global document, innerWidth */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer as createProbe } from "node:net";
import { createServer as createViteServer } from "vite";
import { createBffServer } from "../server/bff.mjs";
import { demoAuthenticatedReadsFixture as fixture } from "../server/demo-fixture.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const out = "artifacts/luna-support";
await mkdir(out, { recursive: true });
const record = fixture.messagingDetail.conversation;
const licenseId = record.conversation.licenseId;
fixture.licenses.list.find(row => row.id === licenseId).flagged = true;
const stamp = new Date().toISOString();
record.messages = [
  { id: "fixture-outside", senderUserId: record.conversation.unoUserId, body: "Outside-window synthetic commitment, must not enter model context.", sentAt: new Date(Date.parse(stamp) - 49 * 3600000).toISOString(), readAt: null },
  ...Array.from({ length: 27 }, (_, index) => ({ id: `fixture-earlier-${index}`, senderUserId: record.conversation.uloUserId, body: "Synthetic conversation context.", sentAt: new Date(Date.parse(stamp) - (47 - index) * 3600000).toISOString(), readAt: null })),
  { id: "fixture-question", senderUserId: record.conversation.uloUserId, body: "I wanted to run my second license.", sentAt: new Date(Date.parse(stamp) - 2000).toISOString(), readAt: null },
  { id: "fixture-owner", senderUserId: record.conversation.unoUserId, body: "What is the device model and Android version?", sentAt: new Date(Date.parse(stamp) - 1000).toISOString(), readAt: null },
  { id: "fixture-followup", senderUserId: record.conversation.uloUserId, body: "Tecno Pop 20, Android15. I applied for two licenses when I started.", sentAt: stamp, readAt: null },
];
fixture.supportConversationRecords = { [record.conversation.id]: record };
const probe = createProbe(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
const base = `http://127.0.0.1:${port}`;
const makeFixtureBff = () => createBffServer({ env: { SUPPORT_ASSIST_FIXTURE_RUNS: "1" }, config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: [base] } });
let bff = makeFixtureBff();
await new Promise(resolve => bff.listen(0, "127.0.0.1", resolve));
const bffPort = bff.address().port;
const vite = await createViteServer({ cacheDir: `${out}/vite-cache`, server: { host: "127.0.0.1", port, strictPort: true, proxy: { "/api": { target: `http://127.0.0.1:${bff.address().port}`, changeOrigin: false } } } });
const report = { scope: "synthetic BFF/UI; no live model, customer data or sends", checks: [], failures: [], browserErrors: [] };
const check = async (name, task) => { try { await task(); report.checks.push(name); console.log(`PASS ${name}`); } catch (error) { report.failures.push({ name, error: String(error) }); console.log(`FAIL ${name}: ${error}`); } };
let browser;
try {
  await vite.listen();
  await writeFile(`${out}/browser-target.json`, JSON.stringify({ base, scope: "local synthetic fixture only" }));
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? "msedge", headless: true });
  for (const width of [375, 768, 1280, 1440]) {
    // Each viewport gets a fresh local in-memory fixture pilot. Production D1
    // never resets this way; cumulative persistence is tested in real SQLite.
    if (width !== 375) {
      await new Promise(resolve => bff.close(resolve)); bff = makeFixtureBff();
      await new Promise(resolve => bff.listen(bffPort, "127.0.0.1", resolve));
    }
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    const page = await context.newPage(); page.setDefaultTimeout(10000);
    page.on("pageerror", error => report.browserErrors.push(String(error)));
    await page.route("**/*", route => new URL(route.request().url()).origin === base ? route.fallback() : route.abort("blockedbyclient"));
    await page.addInitScript(() => { localStorage.setItem("nodehub-theme", "dark"); globalThis.__clipboardCalls = 0; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { globalThis.__clipboardCalls++; if (globalThis.__clipboardFailure) throw new Error("synthetic clipboard denial"); globalThis.__copied = text; } } }); });
    let feedbackFailure = null, copyFailure = null, feedbackRequests = 0, copyRequests = 0;
    await page.route("**/api/licenses/messaging/support-brain/runs/*/feedback", route => { feedbackRequests++; return feedbackFailure ? route.fulfill({ status: feedbackFailure.status, json: { error: { code: feedbackFailure.code } } }) : route.fallback(); });
    await page.route("**/api/licenses/messaging/support-brain/runs/*/copied", route => { copyRequests++; return copyFailure ? route.fulfill({ status: copyFailure.status, json: { error: { code: copyFailure.code } } }) : route.fallback(); });
    let calls = 0, mode = "ok", release, gate;
    const runRequests = [], runResponses = [];
    await page.route("**/api/licenses/messaging/inbox?**", async route => {
      const response = await route.fetch(), body = await response.json();
      const item = body.data.items.find(row => row.licenseId === licenseId) ?? body.data.items[0];
      body.data.items = [{ ...item, licenseId, conversationId: record.conversation.id, alias: "Current operator", latestFrom: "ulo", latestActivityAt: stamp }, { ...item, licenseId, conversationId: "fixture-other-thread", alias: "Other operator", latestFrom: "ulo", latestActivityAt: stamp }];
      await route.fulfill({ response, json: body });
    });
    await page.route("**/api/licenses/messaging/support-brain/runs", async route => {
      calls++;
      runRequests.push(JSON.parse(route.request().postData()));
      if (mode === "error") return route.fulfill({ status: 503, json: { error: { code: "MODEL_UNAVAILABLE" } } });
      if (mode === "pilot-limit") return route.fulfill({ status: 429, json: { error: { code: "SUPPORT_RUN_PILOT_LIMIT" } } });
      if (mode === "window-incomplete") return route.fulfill({ status: 409, json: { error: { code: "SUPPORT_WINDOW_INCOMPLETE" } } });
      const response = await route.fetch(), body = await response.json();
      runResponses.push(body.data);
      if (mode === "lost-response") return route.abort("timedout");
      if (mode === "in-progress") body.data = { ...body.data, availability: "unavailable", customerDraft: null, reason: "RUN_IN_PROGRESS", deliveryPermission: "prohibited" };
      if (mode === "interrupted" || mode === "ungrounded") body.data = { ...body.data, availability: "unavailable", customerDraft: null, reason: mode === "interrupted" ? "SUPPORT_RUN_INTERRUPTED" : "MODEL_UNGROUNDED_CLAIM", deliveryPermission: "prohibited" };
      if (mode === "delay") await gate;
      if (mode === "empty") body.data = { ...body.data, availability: "no_reply", customerDraft: null, deliveryPermission: "prohibited" };
      if (mode === "acknowledgement") body.data = { ...body.data, availability: "no_reply", customerDraft: null, reason: "NO_REPLY_NEEDED", deliveryPermission: "prohibited" };
      if (mode === "malformed") body.data.licenseId = "foreign-license";
      if (mode === "malformed-facts") body.data.dataView.dailyLicense.scope = "ulo_account";
      // Only the browser confirmation test simulates a send-capable UI.
      if (mode === "review") body.data.deliveryPermission = "manual_send";
      await route.fulfill({ response, json: body });
    });
    let allowReview = false, deliveryUnconfirmed = false, deliveryReceipt = null, previewRequests = 0, confirmRequests = 0;
    await page.route("**/api/licenses/messaging?**", async route => { const response = await route.fetch(), body = await response.json(); body.data.sendingEnabled = allowReview; body.data.deliveryUnconfirmed = deliveryUnconfirmed; if (deliveryReceipt) body.data.deliveryReceipt = deliveryReceipt; await route.fulfill({ response, json: body }); });
    await page.route("**/api/licenses/messaging/send/preview", async route => { previewRequests++; await route.fulfill({ status: 200, json: { version: 1, ok: true, state: "preview", licenseId, alias: "Current operator", messageLength: JSON.parse(route.request().postData()).body.length, confirmationId: "a".repeat(43), expiresAt: new Date(Date.now() + 60000).toISOString(), confirmationRequired: true, readbackRequired: true, liveAccepted: true } }); });
    await page.route("**/api/licenses/messaging/send/confirm", route => { confirmRequests++; return route.abort("blockedbyclient"); });
    const open = async name => { await page.locator(".message-conversation-row").filter({ hasText: name }).click(); await page.locator("textarea.message-composer-input").waitFor(); };
    const back = async () => page.getByRole("button", { name: "Back to inbox", exact: true }).click();
    await check(`${width}: actual BFF acknowledgment run preserves editable owner text and flag warning`, async () => {
      const originalMessages = record.messages;
      const ackContext = await browser.newContext({ viewport: { width, height: 1000 } });
      const ackPage = await ackContext.newPage(); ackPage.setDefaultTimeout(10000);
      ackPage.on("pageerror", error => report.browserErrors.push(String(error)));
      let ackWrites = 0;
      ackPage.on("request", request => { if (request.method() === "POST" && /\/send\/|\/feedback$|\/copied$/.test(request.url())) ackWrites++; });
      await ackPage.route("**/*", route => new URL(route.request().url()).origin === base ? route.fallback() : route.abort("blockedbyclient"));
      await ackPage.route("**/api/licenses/messaging/inbox?**", async route => {
        const response = await route.fetch(), body = await response.json();
        const item = body.data.items.find(row => row.licenseId === licenseId) ?? body.data.items[0];
        body.data.items = [{ ...item, licenseId, conversationId: record.conversation.id, alias: "Current operator", latestFrom: "ulo", latestActivityAt: stamp }];
        await route.fulfill({ response, json: body });
      });
      await ackPage.addInitScript(() => localStorage.setItem("nodehub-theme", "dark"));
      try {
        record.messages = [
          { ...originalMessages.at(-2), id: "ack-owner", body: "Please follow the app setup guide.", sentAt: new Date(Date.parse(stamp) - 3000).toISOString() },
          { ...originalMessages.at(-1), id: "ack-one", body: "Okay Sir, noted.", sentAt: new Date(Date.parse(stamp) - 2000).toISOString() },
          { ...originalMessages.at(-1), id: "ack-two", body: "Got it, will do. Thanks!", sentAt: new Date(Date.parse(stamp) - 1000).toISOString() },
        ];
        await new Promise(resolve => bff.close(resolve)); bff = makeFixtureBff();
        await new Promise(resolve => bff.listen(bffPort, "127.0.0.1", resolve));
        await ackPage.goto(base + "/#/messages");
        const cookies = ackPage.getByRole("region", { name: "Cookie notice", exact: true }); if (await cookies.count()) await cookies.getByRole("button").click();
        await ackPage.locator(".message-conversation-row").filter({ hasText: "Current operator" }).click();
        await ackPage.locator("textarea.message-composer-input").fill("My owner reply stays editable.");
        await ackPage.screenshot({ path: `${out}/acknowledgment-before-${width}.png`, fullPage: true });
        for (let repeat = 0; repeat < 2; repeat++) {
          const responseReady = ackPage.waitForResponse(response => response.url().endsWith("/support-brain/runs") && response.request().method() === "POST");
          await ackPage.getByRole("button", { name: "Suggest reply", exact: true }).click();
          const response = await responseReady, run = (await response.json()).data;
          assert.equal(response.status(), 200);
          await ackPage.getByText("The latest messages do not need a reply. Your text is kept.", { exact: true }).waitFor();
          await ackPage.getByRole("button", { name: "Suggest reply", exact: true }).waitFor();
          assert.equal(await ackPage.locator("textarea.message-composer-input").inputValue(), "My owner reply stays editable.");
          assert.equal(run.availability, "no_reply"); assert.equal(run.reason, "NO_REPLY_NEEDED");
          assert.equal(run.customerDraft, null); assert.equal(run.provenance, null);
          assert.equal(run.deliveryPermission, "prohibited");
        }
        await ackPage.getByText("The provider flagged this license. Review its record and the conversation before replying.", { exact: true }).waitFor();
        assert.equal(await ackPage.getByText("Reply draft unavailable. Your text is kept.", { exact: true }).count(), 0);
        assert.equal(ackWrites, 0);
        await ackPage.screenshot({ path: `${out}/acknowledgment-after-${width}.png`, fullPage: true });
      } finally {
        // Only isolated synthetic stores reset; production pilot limits never do.
        await ackContext.close(); record.messages = originalMessages;
        await new Promise(resolve => bff.close(resolve)); bff = makeFixtureBff();
        await new Promise(resolve => bff.listen(bffPort, "127.0.0.1", resolve));
      }
    });
    await check(`${width}: dev server renders and navigation works`, async () => {
      await page.goto(base + "/#/messages"); const cookies = page.getByRole("region", { name: "Cookie notice", exact: true }); if (await cookies.count()) await cookies.getByRole("button").click();
      await open("Current operator"); assert.ok((await page.locator("body").innerText()).length > 200);
      assert.equal(await page.locator("vite-error-overlay").count(), 0);
      await page.waitForFunction(() => { const list = document.querySelector(".message-thread-list"); return list.scrollTop + list.clientHeight >= list.scrollHeight - 1; });
      await page.screenshot({ path: `${out}/before-suggest-${width}.png`, fullPage: true });
    });
    await check(`${width}: explicit suggest, flagged editable follow-up, repeated clicks`, async () => {
      assert.equal(calls, 0, "opening a thread cannot make a model run");
      const suggest = page.getByRole("button", { name: "Suggest reply", exact: true }); await suggest.click();
      await page.getByText("Suggested reply ready for your review.", { exact: true }).waitFor();
      const text = await page.locator("textarea.message-composer-input").inputValue(); assert.match(text, /One license is used per device/); assert.doesNotMatch(text, /share.*model|share.*Android/);
      await page.getByText("The provider flagged this license.", { exact: false }).waitFor();
      const facts = page.getByText("Provider support facts", { exact: true });
      await facts.click();
      await page.getByText("These owner-account values are excluded from Luna input.", { exact: false }).waitFor();
      await page.getByText("ULO account", { exact: false }).waitFor();
      assert.match(await page.locator("body").innerText(), /recorded rewards.*reward units/);
      assert.match(await page.locator("body").innerText(), /open task inventory are unknown/);
      await page.screenshot({ path: `${out}/provider-facts-${width}.png`, fullPage: true });
      await facts.click();
      assert.equal(calls, 1); assert.equal(previewRequests, 0); assert.equal(confirmRequests, 0);
      await page.screenshot({ path: `${out}/after-draft-${width}.png`, fullPage: true });
      mode = "delay"; gate = new Promise(resolve => { release = resolve; }); await page.getByRole("button", { name: "Regenerate", exact: true }).click();
      await page.getByRole("button", { name: "Preparing reply", exact: false }).waitFor(); assert.equal(await page.getByRole("button", { name: "Preparing reply", exact: false }).isDisabled(), true);
      await page.locator("textarea.message-composer-input").fill("My own reply, edited while preparing."); mode = "ok"; release();
      await page.getByText("Your edits are kept. Review the suggested alternative above.", { exact: true }).waitFor(); assert.equal(await page.locator("textarea.message-composer-input").inputValue(), "My own reply, edited while preparing.");
      await page.screenshot({ path: `${out}/followup-${width}.png`, fullPage: true });
    });
    await check(`${width}: switching threads drops a late result`, async () => {
      mode = "delay"; gate = new Promise(resolve => { release = resolve; }); await page.getByRole("button", { name: "Suggest reply", exact: true }).click();
      await page.getByRole("button", { name: "Preparing reply", exact: false }).waitFor(); await back(); await open("Other operator");
      await page.locator("textarea.message-composer-input").fill("Other thread reply."); mode = "ok"; release();
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), "Other thread reply.");
      await back(); await open("Current operator");
    });
    await check(`${width}: error, invalid and empty results preserve text and retry`, async () => {
      for (const next of ["error", "malformed", "malformed-facts", "empty", "acknowledgement"]) {
        mode = next; await page.getByRole("button", { name: /^(Suggest reply|Regenerate)$/ }).click();
        await page.getByRole("button", { name: /^(Suggest reply|Regenerate)$/ }).waitFor();
        assert.equal(await page.locator("textarea.message-composer-input").inputValue(), "My own reply, edited while preparing.");
        if (next === "acknowledgement") {
          await page.getByText("The latest messages do not need a reply. Your text is kept.", { exact: true }).waitFor();
          assert.equal(await page.getByText("Reply draft unavailable. Your text is kept.", { exact: true }).count(), 0);
        }
      }
      mode = "ok"; await page.locator("textarea.message-composer-input").fill(""); await page.getByRole("button", { name: "Suggest reply", exact: true }).click();
      await page.waitForFunction(() => document.querySelector("textarea.message-composer-input").value.length > 0);
      await page.getByRole("button", { name: "Copy reply", exact: true }).click();
      await page.getByText("Copied. Paste your reply into Unetwork to send it. Your draft stays here.", { exact: true }).waitFor();
      assert.equal(confirmRequests, 0);
    });
    await check(`${width}: lost response, reload and in-progress retry recover the same reserved run`, async () => {
      mode = "lost-response"; await page.getByRole("button", { name: /^(Suggest reply|Regenerate)$/ }).click();
      await page.getByText("Reply preparation failed", { exact: false }).waitFor();
      const key = runRequests.at(-1).idempotencyKey, runId = runResponses.at(-1).runId;
      await back(); await page.reload(); await open("Current operator");
      mode = "in-progress"; await page.getByRole("button", { name: "Suggest reply", exact: true }).click();
      await page.getByText("Your existing reply run has not completed.", { exact: false }).waitFor();
      assert.equal(runRequests.at(-1).idempotencyKey, key); assert.equal(runResponses.at(-1).runId, runId);
      mode = "ok"; await page.getByRole("button", { name: "Suggest reply", exact: true }).click(); await page.getByText("Suggested reply ready for your review.", { exact: true }).waitFor();
      assert.equal(runRequests.at(-1).idempotencyKey, key); assert.equal(runResponses.at(-1).runId, runId); assert.equal(confirmRequests, 0);
    });
    await check(`${width}: stale and rejected review never fall back to copying`, async () => {
      const composer = page.locator("textarea.message-composer-input");
      const text = await composer.inputValue(); const clipboardCalls = await page.evaluate(() => globalThis.__clipboardCalls); const copiedRequests = copyRequests;
      for (const failure of [{ status: 409, code: "SUPPORT_RUN_STALE_INPUT" }, { status: 403, code: "SUPPORT_RUN_BINDING_INVALID" }, { status: 409, code: "SUPPORT_RUN_CONVERSATION_RESTRICTED" }]) {
        feedbackFailure = failure; await composer.evaluate(input => input.setSelectionRange(2, 2));
        await page.getByRole("button", { name: "Copy reply", exact: true }).click();
        await page.getByText("Your reply was not approved for copying.", { exact: false }).waitFor();
        assert.equal(await page.evaluate(() => globalThis.__clipboardCalls), clipboardCalls); assert.equal(copyRequests, copiedRequests);
        assert.equal(await composer.inputValue(), text); assert.deepEqual(await composer.evaluate(input => [input.selectionStart, input.selectionEnd]), [2, 2]);
        assert.doesNotMatch(await page.locator("body").innerText(), /Clipboard access is unavailable/);
      }
      await page.screenshot({ path: `${out}/review-failure-${width}.png`, fullPage: true }); feedbackFailure = null;
    });
    await check(`${width}: interrupted and ungrounded runs offer truthful manual assistance`, async () => {
      const composer = page.locator("textarea.message-composer-input"), originalText = await composer.inputValue();
      for (const next of ["interrupted", "ungrounded"]) {
        mode = next; await page.getByRole("button", { name: /^(Suggest reply|Regenerate)$/ }).click();
        await page.getByText(next === "interrupted" ? "Reply preparation was interrupted." : "Luna could not verify the sources", { exact: false }).waitFor();
        assert.equal(await composer.inputValue(), originalText); assert.equal(confirmRequests, 0);
        await page.screenshot({ path: `${out}/${next}-${width}.png`, fullPage: true });
      }
      mode = "ok"; await page.getByRole("button", { name: /^(Suggest reply|Regenerate)$/ }).click(); await page.getByText("Suggested reply ready for your review.", { exact: true }).waitFor();
    });
    await check(`${width}: approved review permits only actual clipboard-failure manual fallback`, async () => {
      const reviews = feedbackRequests, receipts = copyRequests; await page.evaluate(() => { globalThis.__clipboardFailure = true; });
      await page.getByRole("button", { name: "Copy reply", exact: true }).click();
      await page.getByText("Clipboard access is unavailable.", { exact: false }).waitFor();
      await page.waitForFunction(() => { const input = document.querySelector("textarea.message-composer-input"); return input.selectionStart === 0 && input.selectionEnd === input.value.length; });
      assert.equal(feedbackRequests, reviews + 1); assert.equal(copyRequests, receipts); assert.equal(confirmRequests, 0);
      await page.screenshot({ path: `${out}/clipboard-fallback-${width}.png`, fullPage: true }); await page.evaluate(() => { globalThis.__clipboardFailure = false; });
    });
    await check(`${width}: copy receipt failure warns against use without claiming clipboard denial`, async () => {
      copyFailure = { status: 409, code: "SUPPORT_RUN_STALE_INPUT" }; const clipboardCalls = await page.evaluate(() => globalThis.__clipboardCalls);
      await page.getByRole("button", { name: "Copy reply", exact: true }).click();
      await page.getByText("Your reply reached the clipboard, but its current review could not be verified.", { exact: false }).waitFor();
      assert.equal(await page.evaluate(() => globalThis.__clipboardCalls), clipboardCalls + 1); assert.doesNotMatch(await page.locator("body").innerText(), /Clipboard access is unavailable/);
      copyFailure = null; await page.getByRole("button", { name: "Copy reply", exact: true }).click(); await page.getByText("Copied. Paste your reply into Unetwork to send it. Your draft stays here.", { exact: true }).waitFor();
      assert.equal(confirmRequests, 0);
    });
    await check(`${width}: human review retains separate send confirmation`, async () => {
      await back(); allowReview = true; mode = "review"; await open("Current operator");
      await page.getByRole("button", { name: /^(Suggest reply|Regenerate)$/ }).click(); await page.getByRole("button", { name: "Review reply", exact: true }).waitFor();
      await page.getByRole("button", { name: "Review reply", exact: true }).click(); await page.getByRole("button", { name: "Send reply", exact: true }).waitFor();
      assert.equal(previewRequests, 1); assert.equal(confirmRequests, 0); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ path: `${out}/send-review-${width}.png`, fullPage: true });
    });
    await check(`${width}: unknown delivery survives reload and blocks resend until a fresh verified read`, async () => {
      await page.getByRole("button", { name: "Keep editing", exact: true }).click();
      const sentText = await page.locator("textarea.message-composer-input").inputValue();
      await back(); deliveryUnconfirmed = true; await page.reload();
      await page.locator(".message-conversation-row").filter({ hasText: "Current operator" }).click();
      await page.getByText("Check the last send result before replying again.", { exact: false }).waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").count(), 0);
      assert.equal(await page.getByRole("button", { name: "Review reply", exact: true }).count(), 0);
      await page.screenshot({ path: `${out}/unknown-delivery-${width}.png`, fullPage: true });
      deliveryUnconfirmed = false;
      deliveryReceipt = { messageId: "synthetic-delivery-receipt", sentAt: new Date().toISOString(), body: sentText };
      await page.getByRole("button", { name: "Refresh and check current conversation", exact: true }).click();
      await page.locator("textarea.message-composer-input").waitFor();
      await page.waitForFunction(() => document.querySelector("textarea.message-composer-input").value === "");
      await page.getByText("Message sent and verified with Unetwork at", { exact: false }).waitFor();
      await page.reload(); await open("Current operator");
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), "", "sent draft does not resurrect after reload");
      await page.locator("textarea.message-composer-input").fill(sentText);
      await page.getByText("Conversation details", { exact: true }).click();
      await page.locator(".message-conversation-content").getByRole("button", { name: "Refresh conversation", exact: true }).click();
      await page.getByText("Refreshing this conversation.", { exact: false }).waitFor({ state: "hidden" });
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), sentText, "a consumed receipt preserves later edits even with identical text");
      assert.equal(confirmRequests, 0);
      // Keep the following pilot-limit check in its existing review state.
      await page.getByRole("button", { name: "Review reply", exact: true }).click();
      await page.getByRole("button", { name: "Send reply", exact: true }).waitFor();
    });
    await check(`${width}: cumulative pilot limit offers truthful manual assistance`, async () => {
      await page.getByRole("button", { name: "Keep editing", exact: true }).click();
      mode = "pilot-limit";
      const originalText = await page.locator("textarea.message-composer-input").inputValue();
      await page.getByRole("button", { name: /^(Suggest reply|Regenerate)$/ }).click();
      await page.getByText("The approved Luna pilot has reached its total run limit.", { exact: false }).waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), originalText);
      assert.equal(confirmRequests, 0);
      await page.screenshot({ path: `${out}/pilot-limit-${width}.png`, fullPage: true });
    });
    await check(`${width}: incomplete 48h history offers complete-conversation manual review`, async () => {
      mode = "window-incomplete";
      const originalText = await page.locator("textarea.message-composer-input").inputValue();
      await page.getByRole("button", { name: /^(Suggest reply|Regenerate)$/ }).click();
      await page.getByText("The provider's latest 100 messages do not cover the full last 48 hours.", { exact: false }).waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").inputValue(), originalText);
      assert.equal(confirmRequests, 0);
      await page.screenshot({ path: `${out}/history-hold-${width}.png`, fullPage: true });
    });
    await check(`${width}: expired review cannot copy or offer manual copy`, async () => {
      await back(); allowReview = false; mode = "ok"; await open("Current operator");
      await page.getByRole("button", { name: /^(Suggest reply|Regenerate)$/ }).click(); await page.getByText("Suggested reply ready for your review.", { exact: true }).waitFor();
      feedbackFailure = { status: 401, code: "SIGN_IN_REQUIRED" }; const clipboardCalls = await page.evaluate(() => globalThis.__clipboardCalls); const receipts = copyRequests;
      await page.getByRole("button", { name: "Copy reply", exact: true }).click();
      await page.getByText("Your account session has ended. Sign in to Unetwork again to reload your data.", { exact: true }).waitFor();
      assert.equal(await page.locator("textarea.message-composer-input").count(), 0, "expiry removes private conversation content");
      assert.equal(await page.evaluate(() => globalThis.__clipboardCalls), clipboardCalls); assert.equal(copyRequests, receipts); assert.equal(confirmRequests, 0);
      assert.doesNotMatch(await page.locator("body").innerText(), /Clipboard access is unavailable/);
    });
    await context.close();
  }
  assert.deepEqual(report.browserErrors, []);
} finally { await browser?.close(); await vite.close(); await new Promise(resolve => bff.close(resolve)); await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2)); }
if (report.failures.length || report.browserErrors.length) process.exitCode = 1;
