import assert from "node:assert/strict";
import test from "node:test";
import { request } from "node:http";
import { createTrialPlanPreview } from "./trial-plan-preview.mjs";

async function harness(t) {
  const preview = await createTrialPlanPreview({ port: 0 }); t.after(() => preview.close());
  const get = async path => { const response = await fetch(preview.base + path); return { status: response.status, body: await response.json() }; };
  const post = async (path, body, origin = preview.base) => { const response = await fetch(preview.base + path, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: response.status, body: await response.json() }; };
  const action = name => post("/__trial_preview/action", { action: name });
  return { ...preview, get, post, action };
}

test("manual preview requires loopback origins, explicit consent and blocks payment/send/auth operations", async t => {
  const h = await harness(t);
  assert.equal((await h.get("/api/account/plan")).body.data.state, "trial");
  assert.equal((await h.post("/__trial_preview/action", { action: "paid" }, "https://example.com")).status, 403);
  assert.equal((await h.post("/__trial_preview/action", { action: "expire-three", count: 2 })).status, 403);
  assert.equal((await h.get("/api/account/plan?accountId=foreign")).status, 400);
  assert.equal((await h.action("expire-three")).body.data.plan.state, "upgrade_required");
  assert.equal((await h.action("paid")).status, 409);
  assert.equal((await h.post("/api/account/plan/checkout-preview", { consent: true })).status, 200);
  assert.equal((await h.action("paid")).body.data.plan.state, "paid");
  assert.equal((await h.action("payment-failed")).body.data.plan.paid, false);
  for (const path of ["/api/auth/challenge", "/api/billing/webhook", "/api/licenses/messaging/send/confirm"]) assert.equal((await h.post(path, {})).status, 403);
  const rebindingStatus = await new Promise((resolve, reject) => { const req = request(h.base + "/", { headers: { host: "example.com" } }, res => { res.resume(); res.on("end", () => resolve(res.statusCode)); }); req.on("error", reject); req.end(); });
  assert.equal(rebindingStatus, 403);
});

test("manual preview exercises exact expiry, unknown/stale evidence, mock readiness and bounded synthetic evaluation", async t => {
  const h = await harness(t);
  const before = (await h.get("/api/account/plan")).body.data;
  const expired = (await h.action("expire-two")).body.data.plan;
  assert.equal(expired.serverNow, before.trialEndsAt); assert.equal(expired.state, "free");
  assert.equal((await h.action("stale")).body.data.plan.state, "evidence_required");
  assert.equal((await h.action("unknown")).body.data.plan.verifiedNodeCount, null);
  await h.action("reset-trial");
  assert.equal((await h.action("evaluate-luna")).status, 409);
  assert.equal((await h.action("mock-on")).body.data.plan.lunaMockReady, true);
  const evaluation = (await h.action("evaluate-luna")).body.data;
  assert.equal(evaluation.modelCalledLive, false); assert.equal(evaluation.messageSent, false);
  assert.equal(evaluation.evaluation.state, "hold"); assert.equal(evaluation.evaluation.provenance.provider, "openai-luna-mock");
  assert.equal(evaluation.plan.ai.usedCostMicros, 10000); assert.equal(evaluation.plan.luna, "off");
  await h.action("next-month");
  assert.equal((await h.get("/api/account/plan")).body.data.price.state, "unavailable");
  assert.equal((await h.action("add-rewards")).body.data.plan.price.state, "preview");
});
