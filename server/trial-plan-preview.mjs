import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createStaticSite } from "./static-site.mjs";
import { createBffRequestHandler } from "./bff.mjs";
import { createMemoryPlanStore, createPlanFoundation, TRIAL_MS } from "./trial-plans.mjs";
import { createOwnerLunaDraftProvider } from "./owner-luna.mjs";
import { createSupportBrain } from "./support-brain.mjs";
import { createSupportDecisionLayer } from "./typesafe-jev.mjs";

// Separate, loopback-only synthetic tool. Never imported by production runtime.
const actions = ["reset-trial", "expire-three", "expire-two", "expire-minimum", "partial-two", "unknown", "stale", "next-month", "add-rewards", "paid", "payment-failed", "mock-on", "evaluate-luna"];
const controlsScript = 'document.addEventListener("click",async e=>{const action=e.target.dataset.action;if(!action)return;document.querySelectorAll("button").forEach(b=>b.disabled=true);try{const r=await fetch("/__trial_preview/action",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action})});document.querySelector("pre").textContent=JSON.stringify(await r.json(),null,2);}finally{document.querySelectorAll("button").forEach(b=>b.disabled=false);}});';
const controls = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>NodeHub synthetic trial preview</title><h1>NodeHub synthetic trial preview</h1><p>Local test data only. No real wallet, customer data, Stripe or model connection. Restarting resets only this disposable preview.</p><p><a href="/#/settings" target="_blank" rel="noopener">Open Settings preview</a> in another tab. Return to Settings or refresh its plan status after changing a scenario.</p>' + actions.map(action => '<button data-action="' + action + '">' + action.replaceAll("-", " ") + '</button> ').join("") + '<p>Choose the paid formula explicitly inside Settings before using “paid”. “mock-on” prepares synthetic Luna evaluation; live Luna stays off. “next-month” has no reward evidence until “add-rewards”.</p><pre aria-live="polite">Choose a scenario.</pre><script>' + controlsScript + '</script></html>';

export async function createTrialPlanPreview({ port = 5294, distDirectory = resolve("dist") } = {}) {
  if (process.env.NODE_ENV === "production") throw new Error("PREVIEW_PRODUCTION_DISABLED");
  const owner = { tenantId: "acct_" + "a".repeat(32), organizationId: "org_" + "a".repeat(32), subjectId: "synthetic-preview-owner", walletAddress: "0x" + "a".repeat(40) };
  let clock, start, store, plans, billingTruth, seq = 0, mockReady = false;
  const reader = Object.assign(async () => structuredClone(billingTruth), { testOnly: true });
  const periodBefore = value => { const date = new Date(value); date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() - 1); return date.toISOString().slice(0, 7); };
  async function addRewards() {
    const period = periodBefore(clock);
    await plans.recordRewardEvidence(owner, { snapshotId: "synthetic-rewards-" + period, ownerSubject: owner.subjectId, ownerWallet: owner.walletAddress, period, asset: "UNO", beneficiary: "owner", currency: "USD", complete: true, verified: true, valuationVerified: true, valuation: "synthetic USD fixture, not provider evidence", usdCents: 22000 });
  }
  async function reset() {
    clock = Date.now(); start = clock; seq = 0; billingTruth = null; mockReady = false; store = createMemoryPlanStore();
    plans = createPlanFoundation({ store, testMode: true, admissionAfter: start, now: () => clock, readTestBillingSnapshot: reader, resolveTenant: async session => {
      if (session.tenantId !== owner.tenantId || session.subjectId !== owner.subjectId) throw new Error("PREVIEW_OWNER_MISMATCH");
      return { accountId: owner.tenantId, organizationId: owner.organizationId, createdAt: new Date(start).toISOString(), owner: { subjectId: owner.subjectId, walletAddress: owner.walletAddress } };
    } });
    await plans.status(owner); await addRewards();
  }
  await reset();
  const status = async () => ({ ...(await plans.status(owner)), lunaMockReady: mockReady });
  async function nodeEvidence(count, stale = false, partial = false) {
    await plans.recordNodeEvidence(owner, { source: "synthetic-preview-only", ownerSubject: owner.subjectId, ownerWallet: owner.walletAddress, unit: "provider-owned-node", unitVerified: true, verified: true, complete: count !== null && !partial, detailsComplete: count !== null, observedAt: new Date(clock - (stale ? 21600000 : 0)).toISOString(), nodes: Array.from({ length: count ?? 0 }, (_, i) => ({ id: "synthetic-commercial-node-" + i, ownerSubject: owner.subjectId })) });
  }
  async function payment(failed) {
    const record = await store.read(owner.tenantId);
    if (!record.state.intent || record.state.intent.canceled) throw Object.assign(new Error("Choose the formula in Settings first"), { code: "PLAN_OPT_IN_REQUIRED", status: 409 });
    const meter = await plans.recurringMeterPreview(owner);
    const intentId = record.state.intent.id; const paidThrough = new Date(clock + TRIAL_MS).toISOString();
    await plans.applyTestEvent({ eventId: "evt_preview_subscription_" + ++seq, created: seq, livemode: false, accountId: owner.tenantId, intentId, meterId: meter.id, planId: "nodehub_paid_v1", priceId: "price_nodehub_test", amountCents: meter.amountCents, currency: "usd", interval: "month", customerId: "cus_preview", subscriptionId: "sub_preview", status: failed ? "past_due" : "active", paidThrough });
    const invoiceId = "in_preview_" + seq;
    billingTruth = { testOnly: true, snapshotId: "synthetic-current-billing-" + seq, observedAt: new Date(clock).toISOString(), accountId: owner.tenantId, intentId, meterId: meter.id, servicePeriod: meter.servicePeriod, customerId: "cus_preview", subscriptionId: "sub_preview", invoiceId, latestInvoiceId: invoiceId, currency: "usd", amountDueCents: meter.amountCents, amountPaidCents: failed ? 0 : meter.amountCents, invoiceStatus: failed ? "open" : "paid", subscriptionStatus: failed ? "past_due" : "active", paidThrough };
    return plans.reconcileTestPayment({ eventId: "evt_preview_invoice_" + seq, type: failed ? "invoice.payment_failed" : "invoice.paid", livemode: false, accountId: owner.tenantId, intentId, meterId: meter.id, planId: "nodehub_paid_v1", invoiceId });
  }
  async function action(name) {
    if (name === "reset-trial") await reset();
    else if (name.startsWith("expire-") || name === "partial-two") { clock = start + TRIAL_MS; await nodeEvidence(name === "expire-two" || name === "partial-two" ? 2 : 3, false, name === "expire-minimum" || name === "partial-two"); await addRewards(); }
    else if (name === "unknown" || name === "stale") { clock = Math.max(clock, start + TRIAL_MS); await nodeEvidence(name === "unknown" ? null : 2, name === "stale"); }
    else if (name === "next-month") { const date = new Date(clock); date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() + 1); date.setUTCHours(0, 0, 0, 0); clock = date.getTime(); }
    else if (name === "add-rewards") await addRewards();
    else if (name === "paid" || name === "payment-failed") await payment(name === "payment-failed");
    else if (name === "mock-on") mockReady = true;
    else if (name === "evaluate-luna") {
      if (!mockReady) throw Object.assign(new Error("Enable the synthetic mock first"), { code: "PREVIEW_MOCK_OFF", status: 409 });
      const provider = createOwnerLunaDraftProvider({ ownerTenantId: owner.tenantId, enabled: true, meter: work => plans.runAI(owner, 1, work), mockRespond: async () => ({ status: "completed", usage: { input_tokens: 400, output_tokens: 20 }, output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ draft: "Please review the current uptime shown in NodeHub." }) }] }] }) });
      const brain = createSupportBrain({ draftProvider: provider, decisionLayer: createSupportDecisionLayer() });
      const result = await brain.prepare({ tenantId: owner.tenantId, threadId: "synthetic-preview-thread", messages: [{ id: "synthetic-preview-inbound", body: "Can you confirm my uptime?", sentAt: new Date(clock).toISOString(), isMine: false }], evidence: { uptime: 0.95 } });
      return { plan: await status(), evaluation: { state: result.state, decision: result.decision, provenance: result.provenance }, modelCalledLive: false, messageSent: false };
    }
    return { plan: await status(), synthetic: true, chargeCreated: false };
  }
  const site = createStaticSite(distDirectory); let base, bff;
  const reply = (res, code, data) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end(JSON.stringify(data)); };
  const server = createServer(async (req, res) => {
    try {
      if (req.headers.host !== new URL(base).host || req.headers["sec-fetch-site"] === "cross-site" || (req.headers.origin && req.headers.origin !== base)) return reply(res, 403, { error: { code: "PREVIEW_ORIGIN_REQUIRED" } });
      const url = new URL(req.url, base); const path = url.pathname;
      if ((path.startsWith("/api/account/plan") || path.startsWith("/__trial_preview")) && url.search) return reply(res, 400, { error: { code: "PREVIEW_QUERY_DISABLED" } });
      const send = data => reply(res, 200, { version: 1, route: path, state: "ok", data });
      if (path === "/__trial_preview" && req.method === "GET") { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'self'; script-src 'sha256-" + createHash("sha256").update(controlsScript).digest("base64") + "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'" }); res.end(controls); return; }
      if (req.method === "POST") {
        if (req.headers.origin !== base || !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) return reply(res, 403, { error: { code: "PREVIEW_ORIGIN_REQUIRED" } });
        let body = ""; for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 2048) throw Object.assign(new Error("Body too large"), { status: 413 }); }
        const input = JSON.parse(body);
        if (path === "/__trial_preview/action" && Object.keys(input).length === 1 && actions.includes(input.action)) return send(await action(input.action));
        if (path === "/api/account/plan/checkout-preview" && Object.keys(input).length === 1 && input.consent === true) return send(await plans.checkoutPreview(owner, input));
        if (Object.keys(input).length === 0 && path === "/api/account/plan/cancel") return send(await plans.cancel(owner));
        if (Object.keys(input).length === 0 && path === "/api/account/plan/refresh-evidence") return send({ ...(await status()), evidenceRefresh: "synthetic_preview_only" });
        if (Object.keys(input).length === 0 && path === "/api/account/plan/renewal-preview") return send(await plans.recurringMeterPreview(owner));
        return reply(res, 403, { error: { code: "PREVIEW_ACTION_DISABLED" } });
      }
      if (req.method !== "GET") return reply(res, 405, { error: { code: "PREVIEW_ACTION_DISABLED" } });
      if (path === "/api/account/plan") return send(await status());
      if (path === "/api/session") return send({ authenticated: true, source: "synthetic-fixture", demo: false, walletAddress: owner.walletAddress, chainId: 8453, expiresAt: new Date(Date.now() + 3600000).toISOString(), accountId: owner.tenantId, organizationId: owner.organizationId, planId: "pilot", subscriptionStatus: "not_configured", planFoundation: await status() });
      if (path === "/api/automation/status") return send({ preferences: { tenantId: owner.tenantId, rewardReviewEnabled: false, messageTriageEnabled: false, uptimeThresholdBasisPoints: 9000, rewardThresholdMicros: "10000", timezone: "America/Chicago" }, providerSemanticsVerified: false, providerGateCode: "REWARD_PROVIDER_RECORD_SEMANTICS_UNVERIFIED", connectionStatus: "connected", lastSuccessfulRun: null, nextRewardRun: null, nextMessageRun: null, latestRewardRun: null, latestMessageRun: null, recentRuns: [] });
      if (path.startsWith("/api/auth/") || path.includes("/billing") || path.includes("/send/")) return reply(res, 403, { error: { code: "PREVIEW_ACTION_DISABLED" } });
      if (path.startsWith("/api/")) return await bff(req, res);
      const writeHead = res.writeHead.bind(res);
      res.writeHead = (...args) => { res.setHeader("content-security-policy", String(res.getHeader("content-security-policy") ?? "default-src 'self'").replace(/connect-src[^;]*/, "connect-src 'self'").replace(/https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\/?/g, "")); return writeHead(...args); };
      site(req, res);
    } catch (error) { if (!res.headersSent) reply(res, error.status ?? 409, { error: { code: error.code ?? "PREVIEW_REQUEST_INVALID", message: error.message } }); }
  });
  await new Promise(resolve => server.listen(port, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + server.address().port;
  bff = createBffRequestHandler({ env: {}, config: { mode: "fixture", allowedOrigins: [base], demoSessionEnabled: true }, upstreamFetch: async () => { throw new Error("PREVIEW_NETWORK_DISABLED"); } });
  return { base, controlsUrl: base + "/__trial_preview", settingsUrl: base + "/#/settings", close: () => new Promise(resolve => server.close(resolve)) };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const preview = await createTrialPlanPreview();
  console.log(JSON.stringify({ controls: preview.controlsUrl, settings: preview.settingsUrl, mode: "synthetic loopback only; live billing and Luna off" }));
  process.on("SIGINT", async () => { await preview.close(); process.exit(0); });
}
