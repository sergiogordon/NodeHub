/* global document, location */
// Local synthetic browser QA. No wallet, Stripe or model transport is used.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createBffRequestHandler } from "../server/bff.mjs";
import { createStaticSite } from "../server/static-site.mjs";
import { createTrialPlanPreview } from "../server/trial-plan-preview.mjs";
const out = resolve(process.env.NODEHUB_TEST_OUT ?? "artifacts/trial-plans/browser"); await mkdir(out, { recursive: true });
const module = process.env.PW_MODULE ?? "playwright";
const { chromium } = await import(/^(?:[A-Za-z]:[\\/]|\/)/.test(module) ? pathToFileURL(module).href : module);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const site = createStaticSite(resolve("dist")); let bff;
const server = createServer((req, res) => { if (req.url.startsWith("/api/")) bff(req, res).catch(() => { res.writeHead(500); res.end(); }); else site(req, res); });
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); const base = `http://127.0.0.1:${server.address().port}`;
bff = createBffRequestHandler({ env: {}, config: { mode: "fixture", allowedOrigins: [base], demoSessionEnabled: true } });
const report = { mode: "built app with local synthetic browser responses; signed HTTP covered separately", checks: [], screenshots: [], errors: [], expectedOutageErrors: [], blockedExternal: [] };
const check = name => report.checks.push(name);
const envelope = (route, data) => ({ version: 1, route, state: "ok", data, sources: [] });
function trial() {
  const now = Date.now();
  return { activation: "test_only", state: "trial", paidFeatures: true, serverNow: new Date(now).toISOString(), trialStartedAt: new Date(now).toISOString(), trialEndsAt: new Date(now + 30 * 86400000).toISOString(), verifiedNodeCount: null, freeNodeThreshold: 2, paid: false, cancelRequested: false, checkoutAvailable: true, luna: "off", ai: { period: "trial", usedUnits: 0, limitUnits: 100, usedCostMicros: 0, limitCostMicros: 250000, reservationMicros: 10000 }, price: { state: "unavailable" } };
}
async function mount(width, initial = trial()) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: "reduce" }); const page = await context.newPage();
  const state = { plan: initial, calls: [], failed: false, expireAt: null };
  page.on("pageerror", error => report.errors.push(String(error)));
  page.on("console", message => { if (message.type() === "error") {
    if (state.failed && message.text().includes("503")) report.expectedOutageErrors.push(message.text());
    else report.errors.push(message.text());
  } });
  await page.route("**/*", async route => {
    const req = route.request(); const url = new URL(req.url());
    if (url.origin !== base) { report.blockedExternal.push(url.hostname); return route.abort(); }
    const path = url.pathname;
    if (!path.startsWith("/api/")) return route.continue();
    state.calls.push({ path, method: req.method() });
    if (path === "/api/session") return route.fulfill({ json: envelope(path, { authenticated: true, source: "unetwork", demo: false, walletAddress: `0x${"a".repeat(40)}`, chainId: 8453, expiresAt: new Date(Date.now() + 3600000).toISOString(), accountId: `acct_${"a".repeat(32)}`, organizationId: `org_${"a".repeat(32)}`, planId: "pilot", subscriptionStatus: "not_configured", entitlements: { planId: "pilot", planLabel: "Owner pilot", usage: { period: "2026-10", monthlyMessageAssist: 0 }, limits: { monthlyMessageAssist: null, maxMembers: 1 } }, planFoundation: state.plan }) });
    if (path === "/api/automation/status") return route.fulfill({ json: envelope(path, { preferences: { tenantId: `acct_${"a".repeat(32)}`, rewardReviewEnabled: false, messageTriageEnabled: false, uptimeThresholdBasisPoints: 9000, rewardThresholdMicros: "10000", timezone: "America/Chicago" }, providerSemanticsVerified: false, providerGateCode: "REWARD_PROVIDER_RECORD_SEMANTICS_UNVERIFIED", connectionStatus: "connected", lastSuccessfulRun: null, nextRewardRun: null, nextMessageRun: null, latestRewardRun: null, latestMessageRun: null, recentRuns: [] }) });
    if (path.startsWith("/api/account/plan")) {
      if (state.failed) return route.fulfill({ status: 503, json: { error: { code: "PLAN_STORAGE_UNAVAILABLE" } } });
      if (state.expireAt && Date.now() >= state.expireAt) state.plan = { ...state.plan, state: "upgrade_required", paidFeatures: false, verifiedNodeCount: 3, serverNow: new Date(Date.now()).toISOString(), ai: { period: "null:2026-10", usedUnits: 0, limitUnits: 0, usedCostMicros: 0, limitCostMicros: 0, reservationMicros: 10000 } };
      if (path.endsWith("/checkout-preview")) {
        assert.deepEqual(req.postDataJSON(), { consent: true });
        await new Promise(resolve => setTimeout(resolve, 100));
        return route.fulfill({ json: envelope(path, { amountCents: 1000, intentId: "test_intent_synthetic", chargeCreated: false }) });
      }
      if (path.endsWith("/cancel")) state.plan = { ...state.plan, state: "paid_canceling", cancelRequested: true };
      if (path.endsWith("/refresh-evidence")) state.plan = { ...state.plan, evidenceRefresh: "provider_contract_unverified" };
      return route.fulfill({ json: envelope(path, state.plan) });
    }
    if (path.includes("/send/confirm") || path.includes("/billing")) throw new Error(`Unexpected payment/send ${path}`);
    return route.continue();
  });
  await page.goto(`${base}/#/settings`, { waitUntil: "networkidle" });
  const cookies = page.getByRole("button", { name: "Continue with essential cookies" }); if (await cookies.isVisible()) await cookies.click();
  const panel = page.getByRole("region", { name: "Trial and paid plan" }); await panel.waitFor();
  return { context, page, state, panel };
}
async function screenshot(page, name) { const path = resolve(out, name); await page.screenshot({ path, fullPage: true }); report.screenshots.push(path); }
try {
  for (const width of [375, 768, 1280, 1440]) {
    const { context, page, panel } = await mount(width);
    await panel.getByText("30-day free trial", { exact: true }).waitFor();
    assert.match(await panel.innerText(), /Unknown · verification required/); assert.match(await panel.innerText(), /25 checks remaining in this trial/);
    assert.equal(await page.getByText(/no monthly cap/).count(), 0);
    assert.equal(await panel.getByRole("button", { name: "Preview paid plan" }).isEnabled(), false);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${width}: no page overflow`);
    await screenshot(page, `trial-${width}.png`); check(`${width}px: deadline, unknown count, bounded allowance, disabled checkout and no overflow`);
    await context.close();
  }
  {
    const initial = trial(); initial.trialEndsAt = new Date(Date.now() + 2000).toISOString();
    initial.price = { state: "preview", amountCents: 1000, rewardPeriod: "2026-09" };
    const { context, page, panel, state } = await mount(1280, initial); state.expireAt = Date.parse(initial.trialEndsAt);
    await panel.getByText("Trial ended · paid plan required", { exact: true }).waitFor();
    assert.ok(state.calls.some(call => call.path === "/api/account/plan")); check("trial expiry while UI stays open refreshes server state without logout");
    assert.match(await panel.innerText(), /0 checks remaining this UTC month/);
    assert.match(await panel.innerText(), /nodes, rewards, history and saved drafts remain/);
    await panel.getByRole("checkbox").check();
    await panel.getByRole("button", { name: "Preview paid plan" }).evaluate(button => { button.click(); button.click(); });
    await panel.getByText(/No payment or invoice was created/).waitFor();
    assert.equal(state.calls.filter(call => call.path.endsWith("/checkout-preview")).length, 1); check("explicit consent and double-click produce one test checkout preview");
    await screenshot(page, "expired-upgrade-preview-1280.png");
    state.expireAt = null; state.plan = { ...state.plan, state: "free", verifiedNodeCount: 2, paidFeatures: true, ai: { period: "free:2026-10", usedUnits: 0, limitUnits: 10, usedCostMicros: 0, limitCostMicros: 50000, reservationMicros: 10000 } };
    await panel.getByRole("button", { name: "Refresh plan status" }).click(); await panel.getByText("Free · up to 2 nodes", { exact: true }).waitFor(); check("refreshed two-node evidence restores free status");
    state.plan = { ...state.plan, state: "evidence_required", verifiedNodeCount: null, paidFeatures: false };
    await panel.getByRole("button", { name: "Refresh plan status" }).click(); await panel.getByText("Node ownership evidence needed", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "Refresh node evidence" }).click(); await panel.getByText(/Actual provider-owned node counts are awaiting/).waitFor(); check("unknown counts retain useful reads and independent evidence refresh");
    state.plan = { ...state.plan, state: "paid", paid: true, paidFeatures: true, cancelRequested: false, paidThrough: new Date(Date.now() + 86400000).toISOString() };
    await panel.getByRole("button", { name: "Refresh plan status" }).click();
    await panel.getByRole("button", { name: "Cancel test plan" }).evaluate(button => { button.click(); button.click(); });
    await panel.getByText("Paid · cancellation requested", { exact: true }).waitFor();
    assert.equal(state.calls.filter(call => call.path.endsWith("/cancel")).length, 1); check("double-click cancellation preserves confirmed paid-through status");
    state.failed = true; await panel.getByRole("button", { name: "Refresh plan status" }).click(); await panel.getByRole("alert").waitFor(); check("status outage is actionable and does not sign the owner out");
    await context.close();
  }
  {
    const initial = { activation: "off", state: "legacy_pilot", serverNow: new Date().toISOString(), freeNodeThreshold: 2, verifiedNodeCount: null, paidFeatures: true, checkoutAvailable: false, luna: "off" };
    const { context, panel } = await mount(768, initial);
    await panel.getByText("Existing account · access preserved", { exact: true }).waitFor();
    assert.match(await panel.innerText(), /Your existing plan continues/);
    assert.equal(await panel.getByRole("checkbox").count(), 0);
    assert.equal(await panel.getByRole("button", { name: "Preview paid plan" }).count(), 0);
    check("default-off existing accounts retain their plan without trial admission or checkout");
    await context.close();
  }
  const preview = await createTrialPlanPreview({ port: 0 });
  try {
    for (const width of [375, 768, 1280, 1440]) {
      const reset = await fetch(preview.base + "/__trial_preview/action", { method: "POST", headers: { origin: preview.base, "content-type": "application/json" }, body: JSON.stringify({ action: "reset-trial" }) });
      assert.equal(reset.status, 200);
      const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
      await context.route("**/*", route => { const url = new URL(route.request().url()); if (url.origin !== preview.base) { report.blockedExternal.push(url.hostname); return route.abort(); } return route.continue(); });
      const page = await context.newPage(); page.on("pageerror", error => report.errors.push(String(error)));
      await page.goto(preview.settingsUrl, { waitUntil: "networkidle" });
      const cookies = page.getByRole("button", { name: "Continue with essential cookies" }); if (await cookies.isVisible()) await cookies.click();
      const panel = page.getByRole("region", { name: "Trial and paid plan" });
      try { await panel.getByText("30-day free trial", { exact: true }).waitFor(); }
      catch (error) {
        await screenshot(page, "manual-failure-" + width + ".png");
        report.errors.push(JSON.stringify({ width, session: await (await fetch(preview.base + "/api/session")).json(), visible: await page.locator("body").innerText() }));
        throw error;
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
      await screenshot(page, "manual-trial-" + width + ".png"); check(width + "px: persistent synthetic preview serves the real Settings UI");
      if (width === 1280) {
        const controls = await context.newPage(); await controls.goto(preview.controlsUrl);
        const control = async action => { await controls.getByRole("button", { name: action, exact: true }).click(); await controls.waitForFunction(() => [...document.querySelectorAll("button")].every(button => !button.disabled)); };
        const refresh = () => panel.getByRole("button", { name: "Refresh plan status" }).click();
        await control("expire minimum"); await refresh();
        await panel.getByText(/At least 3 - complete count pending/).waitFor();
        assert.match(await panel.innerText(), /More than 2 owned nodes requires/);
        check("verified minimum above two restricts expired features without an exact-count claim");
        await control("partial two"); await refresh();
        await panel.getByText("Node ownership evidence needed", { exact: true }).waitFor();
        await panel.getByText(/At least 2 - complete count pending/).waitFor();
        check("incomplete minimum of two cannot qualify for free");
        await control("expire three"); await refresh(); await panel.getByText("Trial ended · paid plan required", { exact: true }).waitFor();
        // Commit the idempotent intent at the real local preview server, then
        // interrupt its response. Readback and an explicit retry must converge.
        page.on("console", message => {
          if (message.type() === "error" && message.text().includes("net::ERR_FAILED")) report.expectedOutageErrors.push(message.text());
        });
        await page.route("**/api/account/plan/checkout-preview", async route => {
          assert.equal((await route.fetch()).status(), 200);
          await route.abort("failed");
        }, { times: 1 });
        await panel.getByRole("checkbox").check(); await panel.getByRole("button", { name: "Preview paid plan" }).click();
        await panel.getByRole("alert").waitFor();
        const interrupted = (await (await fetch(preview.base + "/api/account/plan")).json()).data;
        assert.ok(interrupted.checkoutIntentId);
        assert.equal(await panel.getByRole("button", { name: "Preview paid plan" }).isEnabled(), false);
        await refresh(); await panel.getByRole("alert").waitFor({ state: "hidden" });
        await panel.getByRole("button", { name: "Preview paid plan" }).click();
        await panel.getByText(/No payment or invoice was created/).waitFor();
        const recovered = (await (await fetch(preview.base + "/api/account/plan")).json()).data;
        assert.equal(recovered.checkoutIntentId, interrupted.checkoutIntentId);
        check("lost committed checkout response disables decisions until readback; explicit retry retains one intent");

        await panel.getByRole("checkbox").check(); await panel.getByRole("button", { name: "Preview paid plan" }).click(); await panel.getByText(/No payment or invoice was created/).waitFor();
        await control("paid"); await refresh(); await panel.getByText("Paid plan", { exact: true }).waitFor();
        check("manual server expiry, explicit consent and reconciled mock invoice produce paid UI");
        await control("mock on"); await refresh(); await panel.getByText(/Luna is ready for synthetic evaluation/).waitFor();
        await control("evaluate luna");
        const evaluation = JSON.parse(await controls.locator("pre").innerText()).data;
        assert.equal(evaluation.modelCalledLive, false); assert.equal(evaluation.evaluation.state, "hold");
        await refresh(); await panel.getByText(/49 checks remaining/).waitFor();
        await screenshot(page, "manual-paid-luna-ready-1280.png"); check("manual Luna readiness/evaluation remains off live, held for review and metered");
        await control("next month"); await refresh();
        const missing = await page.evaluate(async () => { const response = await fetch("/api/account/plan/renewal-preview", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); return { status: response.status, body: await response.json() }; });
        assert.equal(missing.body.error.code, "REWARD_EVIDENCE_REQUIRED");
        await control("add rewards");
        const meter = await page.evaluate(async () => (await fetch("/api/account/plan/renewal-preview", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json());
        assert.equal(meter.data.chargeCreated, false); check("manual month rollover blocks missing evidence and only prepares an immutable meter preview");
        await control("payment failed"); await refresh(); await panel.getByText("Paid plan", { exact: true }).waitFor({ state: "hidden" });
        await control("paid"); await refresh(); await panel.getByRole("button", { name: "Cancel test plan" }).click(); await panel.getByText("Paid · cancellation requested", { exact: true }).waitFor();
        check("manual failed payment revokes paid status and cancellation retains confirmed deadline");
      }
      await context.close();
    }
  } finally { await preview.close(); }
  assert.deepEqual(report.errors, []); assert.deepEqual(report.blockedExternal, []);
} catch (error) { report.errors.push(String(error.stack ?? error)); throw error; }
finally { await writeFile(resolve(out, "browser-report.json"), JSON.stringify(report, null, 2)); await browser.close(); await new Promise(resolve => server.close(resolve)); console.log(JSON.stringify({ checks: report.checks.length, errors: report.errors, out })); }
