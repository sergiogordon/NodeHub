import assert from "node:assert/strict";
import { test } from "node:test";
import { createD1SupportBrainStore } from "./d1-support-brain-store.mjs";
import { createSqliteD1 } from "./d1-sqlite-shim.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";
import { SUPPORT_PILOT } from "../support-pilot-budget.mjs";

const KEY = "ab".repeat(32);
const TENANT = "acct_support_store";

test("cumulative pilot counts failures and legacy rows across days, isolates and restart; duplicate at cap is free", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const run = (index, tenantId = TENANT) => ({ tenantId, runId: `run-${index}`, scopeId: "scope", idempotencyKey: `key-${index}`, conversationId: "conversation", licenseId: "license", reason: "MODEL_TIMEOUT", createdAt: `2026-10-${String(index + 1).padStart(2, "0")}T10:00:00.000Z`, updatedAt: "2026-10-02T10:00:00.000Z" });
    // Pre-pilot persisted rows count as consumed reservations too.
    const legacy = createD1SupportBrainStore({ db }); legacy.saveRun(run(0)); await legacy.flush();
    for (let index = 1; index < SUPPORT_PILOT.maxRuns - 1; index++) await createD1SupportBrainStore({ db }).claimRun(run(index));
    const competitors = await Promise.allSettled([createD1SupportBrainStore({ db }).claimRun(run(9)), createD1SupportBrainStore({ db }).claimRun(run(10))]);
    assert.equal(competitors.filter(item => item.status === "fulfilled").length, 1);
    assert.equal(competitors.find(item => item.status === "rejected").reason.code, "SUPPORT_RUN_PILOT_LIMIT");
    const claimed = competitors.find(item => item.status === "fulfilled").value;
    const restarted = createD1SupportBrainStore({ db }); await restarted.hydrate();
    assert.equal((await restarted.claimRun(claimed)).runId, claimed.runId);
    await assert.rejects(restarted.claimRun(run(20), { maxDailyRuns: 1000 }), { code: "SUPPORT_RUN_PILOT_LIMIT" });
    assert.equal((await restarted.claimRun(run(20, "other-tenant"))).tenantId, "other-tenant");
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM support_runs WHERE tenant_id = ?").bind(TENANT).first()).count, 10);
  } finally { db.close(); }
});

test("durable run reservations enforce daily budget across instances without charging duplicate runs", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const first = createD1SupportBrainStore({ db, storageKey: KEY });
    const second = createD1SupportBrainStore({ db, storageKey: KEY });
    const run = id => ({ tenantId: TENANT, runId: id, scopeId: "scope-one", idempotencyKey: id, conversationId: "conversation-one", licenseId: "license-one", createdAt: "2026-10-02T10:00:00.000Z", updatedAt: "2026-10-02T10:00:00.000Z" });
    const claims = await Promise.allSettled([first.claimRun(run("one"), { maxDailyRuns: 1 }), second.claimRun(run("two"), { maxDailyRuns: 1 })]);
    assert.equal(claims.filter(item => item.status === "fulfilled").length, 1);
    assert.match(claims.find(item => item.status === "rejected").reason.message, /SUPPORT_RUN_DAILY_LIMIT/);
    const claimed = claims.find(item => item.status === "fulfilled").value;
    assert.equal((await second.claimRun(claimed, { maxDailyRuns: 1 })).runId, claimed.runId);
    await first.saveRun({ ...claimed, customerDraft: "Edited reply" }); await first.flush();
    assert.equal((await second.getRun(TENANT, claimed.runId)).customerDraft, "Edited reply");
    assert.equal(await second.getRun("other-tenant", claimed.runId), null);
  } finally { db.close(); }
});

test("D1 support brain store round-trips tenant-scoped context, examples, and drafts", async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrationSql());
    const writer = createD1SupportBrainStore({ db, storageKey: KEY });
    await writer.hydrate();
    writer.upsertPolicy({ tenantId: TENANT, policyId: "uptime", version: "v1", category: "uptime", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "test", customerSafe: true, content: "Use verified uptime only.", createdAt: "2026-09-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z" });
    writer.upsertContext({ tenantId: TENANT, threadId: "thread-1", conversationId: "conversation-1", licenseId: "license-1", participantIdentity: "ulo-1", recentMessages: [{ id: "m-1", body: "Can you confirm uptime?", sentAt: "2026-09-17T00:00:00.000Z", isMine: false }], durableSummary: { text: "Latest inbound: uptime" }, unresolvedIssue: "Can you confirm uptime?", previousGuidance: null, supportTicketNumber: null, lastOperatorResponse: null, latestInboundMessageId: "m-1", latestInboundAt: "2026-09-17T00:00:00.000Z", lastProcessedMessageId: "m-1", updatedAt: "2026-09-17T00:00:00.000Z" });
    writer.upsertExample({ tenantId: TENANT, exampleId: "example-1", intent: "uptime_status", issueShape: "uptime", customerTone: "calm", escalationState: "not_detected", sourceConversationId: "conversation-1", approvedReply: "Verified uptime reply", aiEdited: false, editDistance: 0, policyVersion: "v1", sentAt: "2026-09-17T00:00:00.000Z", createdAt: "2026-09-17T00:00:00.000Z" });
    writer.saveDraft({ tenantId: TENANT, draftId: "draft-1", threadId: "thread-1", inputMessageId: "m-1", intent: "uptime_status", summary: "Verified uptime", draft: "Draft reply", confidence: "high", escalationRecommendation: { recommended: false }, missingFacts: [], citedPolicyIds: ["uptime"], citedEvidenceIds: ["acct_support_store:evidence:uptime"], retrievedExampleIds: ["example-1"], provider: "test", modelVersion: "v1", generatedAt: "2026-09-17T00:00:00.000Z", classification: { intent: "uptime_status" }, state: "ready", originalDraft: "Draft reply", finalReply: null, decision: null, safetyDecision: { route: "review", intent: "uptime", risk: 0.2, confidence: "high", deterministicRules: [], jev: {}, policyVersion: "ccv-unetwork-policy-v1", reason: "Jev unavailable", evaluatedAt: "2026-09-17T00:00:00.000Z" }, updatedAt: "2026-09-17T00:00:00.000Z" });
    await writer.flush();

    const reader = createD1SupportBrainStore({ db, storageKey: KEY });
    await reader.hydrate();
    assert.equal((await reader.listPolicies(TENANT)).length, 1);
    assert.equal((await reader.getContext(TENANT, "thread-1")).latestInboundMessageId, "m-1");
    assert.equal((await reader.retrieveExamples(TENANT, { intent: "uptime_status", limit: 4 }))[0].approvedReply, "Verified uptime reply");
    assert.equal((await reader.getDraft(TENANT, "draft-1")).draft, "Draft reply");
    assert.equal((await reader.getDraft(TENANT, "draft-1")).safetyDecision.route, "review");
    assert.equal((await reader.getContext("acct_other", "thread-1")), null);
  } finally {
    db.close();
  }
});
