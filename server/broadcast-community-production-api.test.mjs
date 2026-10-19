import assert from "node:assert/strict";
import test from "node:test";
import { createCommunityProductionApi } from "./broadcast-community-production-api.mjs";
import { createD1AiRunLedger } from "./storage/d1-ai-run-ledger.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

test("community monthly cap denies before beta ticket or cumulative support reservation", async t => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());
  const owner = { tenantId: `acct_${"a".repeat(32)}`, subjectId: "community-owner", walletAddress: `0x${"1".repeat(40)}` };
  const stamp = "2026-10-01T00:00:00.000Z";
  await db.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,status,plan_id,created_at,updated_at) VALUES(?,?,?,'active','free',?,?)")
    .bind(owner.tenantId, owner.subjectId, owner.walletAddress, stamp, stamp).run();
  const ledger = createD1AiRunLedger({ db, now: () => Date.parse("2026-10-19T12:00:00.000Z") });
  for (let index = 0; index < 10; index += 1) await ledger.reserve({
    tenantId: owner.tenantId,
    idempotencyKey: `previous-ai-${index}`,
    purpose: "support_run",
    provider: "openai-responses",
    fundingMode: "byok",
    maxRuns: 10,
  });

  const proof = { betaAccountId: "acct_beta", sessionId: "synthetic-session", sessionUpdatedAt: stamp, acceptanceRevision: "synthetic-revision" };
  let ticketClaims = 0;
  let legacyBudgetReservations = 0;
  let providerCalls = 0;
  const api = createCommunityProductionApi({
    env: { DB: db, NODEHUB_STORAGE_KEY: "ab".repeat(32), OWNER_COMMUNITY_GENERATION: "1" },
    context: { async claim() { ticketClaims += 1; }, async fail() {} },
    accepted: true,
    dependencies: {
      stores: { async resolveOwner() { return owner; }, async assertOwner() {} },
      proofs: { async authorizeCommunity() { return proof; }, async assertCurrentCommunity() {} },
      settings: { async runtime() { return { revision: "settings-revision", apiKey: "synthetic-byok-key" }; } },
      knowledge: { async snapshot() { return { snapshotId: "published-snapshot" }; }, async assertSnapshot() { return { revision: "knowledge-revision" }; } },
      aiRunLedger: ledger,
      budget: { async reserve() { legacyBudgetReservations += 1; return { reservationId: "synthetic-legacy-reservation" }; } },
      provider: { async generate() { providerCalls += 1; }, async review() { providerCalls += 1; } },
    },
  });

  await assert.rejects(api.generate({ sessionId: proof.sessionId, accessToken: "synthetic" }, {
    jobId: "a".repeat(64), revision: "job-revision", idempotencyKey: "community-over-cap",
  }), { code: "AI_RUN_MONTHLY_LIMIT_REACHED", status: 429 });
  assert.equal(ticketClaims, 0);
  assert.equal(legacyBudgetReservations, 0);
  assert.equal(providerCalls, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM support_runs").first()).count, 0);
  assert.equal((await ledger.usage(owner.tenantId)).runs, 10);
  const denial = await db.prepare("SELECT account_id,event_type,metadata FROM audit_events WHERE event_type='ai_run_denied'").first();
  assert.equal(denial.account_id, owner.tenantId);
  assert.deepEqual(JSON.parse(denial.metadata), { purpose: "community_generation", reason: "AI_RUN_MONTHLY_LIMIT_REACHED" });
});

test("community BYOK settings rotation between provider authorization and metered egress blocks the request", async t => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());
  const owner = { tenantId: `acct_${"b".repeat(32)}`, subjectId: "community-owner-rotation", walletAddress: `0x${"2".repeat(40)}` };
  const stamp = "2026-10-01T00:00:00.000Z";
  await db.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,status,plan_id,created_at,updated_at) VALUES(?,?,?,'active','free',?,?)")
    .bind(owner.tenantId, owner.subjectId, owner.walletAddress, stamp, stamp).run();

  const proof = { betaAccountId: "acct_beta", sessionId: "synthetic-session", sessionUpdatedAt: stamp, acceptanceRevision: "synthetic-revision" };
  const jobId = "c".repeat(64);
  const packet = { purpose: "community_generation", category: "general", tone: "friendly", policies: [], transcript: [] };
  let revision = "settings-revision-before";
  let rotateAfterCurrent = false;
  let providerCalls = 0;
  const ledger = createD1AiRunLedger({ db, now: () => Date.parse("2026-10-19T12:00:00.000Z") });
  const guardedLedger = {
    ...ledger,
    async dispatch(input) {
      const result = await ledger.dispatch(input);
      rotateAfterCurrent = true;
      return result;
    },
  };
  const api = createCommunityProductionApi({
    env: { DB: db, NODEHUB_STORAGE_KEY: "ab".repeat(32), OWNER_COMMUNITY_GENERATION: "1" },
    context: {
      async claim() {
        return {
          ticketId: "12345678-1234-4234-8234-123456789012",
          packet,
          betaAccountId: proof.betaAccountId,
          job: { row: { job_id: jobId, tenant_id: owner.tenantId } },
          proof,
        };
      },
      async assertTicket() {},
      async fail() {},
    },
    fetchImpl: async () => { providerCalls += 1; return Response.json({}); },
    accepted: true,
    dependencies: {
      stores: { async resolveOwner() { return owner; }, async assertOwner() {} },
      proofs: { async authorizeCommunity() { return proof; }, async assertCurrentCommunity() {} },
      settings: {
        async runtime(_session, expectedRevision) {
          if (expectedRevision && expectedRevision !== revision) throw Object.assign(new Error("MODEL_SETTINGS_CHANGED"), { code: "MODEL_SETTINGS_CHANGED" });
          const current = { revision, apiKey: "synthetic-byok-key" };
          if (rotateAfterCurrent) {
            rotateAfterCurrent = false;
            revision = "settings-revision-after";
          }
          return current;
        },
      },
      knowledge: { async snapshot() { return { snapshotId: "published-snapshot" }; }, async assertSnapshot() { return { revision: "knowledge-revision" }; } },
      aiRunLedger: guardedLedger,
      budget: { async reserve() { return { reservationId: "synthetic-legacy-reservation" }; } },
    },
  });

  await assert.rejects(api.generate({ sessionId: proof.sessionId, accessToken: "synthetic" }, {
    jobId, revision: "job-revision", idempotencyKey: "community-settings-rotation",
  }), { code: "MODEL_SETTINGS_CHANGED" });
  assert.equal(providerCalls, 0);
  assert.equal((await ledger.usage(owner.tenantId)).runs, 1, "the already-dispatched BYOK reservation remains counted");
});
