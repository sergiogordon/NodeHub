import assert from "node:assert/strict";
import test from "node:test";
import { createPlanFoundation, createMemoryPlanStore, TRIAL_MS } from "./trial-plans.mjs";
import { createRewardReviewService } from "./reward-review-service.mjs";
import { createRewardReviewStore } from "./reward-review-store.mjs";

test("queued triage checks async entitlement at execution and never retries a commercial cap", async () => {
  const start = Date.parse("2026-09-01T00:00:00Z"); let clock = start;
  const session = { tenantId: `acct_${"a".repeat(32)}`, subjectId: "synthetic-job-owner", walletAddress: `0x${"a".repeat(40)}` };
  const plans = createPlanFoundation({ testMode: true, store: createMemoryPlanStore(), admissionAfter: start, now: () => clock, resolveTenant: async value => {
    assert.equal(value.tenantId, session.tenantId); return { accountId: session.tenantId, owner: { subjectId: session.subjectId, walletAddress: session.walletAddress }, createdAt: new Date(start).toISOString() };
  } });
  await plans.status(session);
  const store = createRewardReviewStore({ now: () => clock }); const queued = []; let prepared = 0;
  const service = createRewardReviewService({ store, now: () => clock, semanticsVerified: true, requireTenantSession: async tenantId => { assert.equal(tenantId, session.tenantId); return session; }, authorizeAccount: async value => plans.authorize(value, "features.paid"), sendQueue: async item => { queued.push(item); }, readLicenseIdentities: async () => [], readLicenseDailyHistory: async () => [], messageScan: { start: () => ({ result: plans.runAI(session, 1, async () => { prepared++; return { run: { runId: "synthetic", state: "completed", failureCount: 0 } }; }) }) } });
  const first = await service.manualRun({ tenantId: session.tenantId, kind: "message_triage", subjectId: session.subjectId });
  clock = start + TRIAL_MS;
  const expired = await service.processWork(queued[0].workId);
  assert.equal(expired.state, "failed"); assert.equal(expired.code, "NODE_EVIDENCE_REQUIRED"); assert.equal(prepared, 0);
  assert.equal((await service.processWork(queued[0].workId)).state, "failed");
  assert.equal((await store.getRun({ tenantId: session.tenantId, runId: first.runId })).errorCode, "NODE_EVIDENCE_REQUIRED");
  clock = start;
  for (let i = 0; i < 25; i++) await plans.runAI(session, 1, async () => "synthetic");
  await service.manualRun({ tenantId: session.tenantId, kind: "message_triage", subjectId: session.subjectId });
  const capped = await service.processWork(queued[1].workId);
  assert.equal(capped.state, "failed"); assert.equal(capped.code, "AI_ALLOWANCE_REACHED"); assert.equal(prepared, 0);
  assert.equal((await store.getWork({ workId: queued[1].workId })).state, "failed");
});
