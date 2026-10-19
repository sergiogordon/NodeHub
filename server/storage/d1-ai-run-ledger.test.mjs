import test from "node:test";
import assert from "node:assert/strict";
import { AI_RUN_PLATFORM_MONTHLY_BUDGET_MICRO_USD, createD1AiRunLedger } from "./d1-ai-run-ledger.mjs";
import { createD1TenantDirectory } from "./d1-tenant-store.mjs";
import { createMeteredAiRun } from "../ai-run-meter.mjs";
import { effectivePlanId } from "../entitlements.mjs";
import { createSqliteD1 } from "./d1-sqlite-shim.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";

function fixture(t, now = () => Date.parse("2026-10-31T23:59:59.000Z")) {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  db.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,status,plan_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
    .bind("acct_0123456789abcdef0123456789abcdef", "subject", `0x${"1".repeat(40)}`, "active", "free", "2026-10-01T00:00:00.000Z", "2026-10-01T00:00:00.000Z").run();
  t.after(() => db.close());
  return { db, ledger: createD1AiRunLedger({ db, now }) };
}

const reserveInput = (patch = {}) => ({
  tenantId: "acct_0123456789abcdef0123456789abcdef",
  idempotencyKey: "support-run-one",
  purpose: "support_run",
  provider: "openai-responses",
  fundingMode: "platform",
  maxRuns: 10,
  ...patch,
});

test("AI reservations atomically enforce UTC-month run and $0.10 reservation ceilings", async t => {
  const { ledger } = fixture(t);
  const results = await Promise.allSettled(Array.from({ length: 20 }, (_, index) => ledger.reserve(reserveInput({ idempotencyKey: `run-${index}`, maxRuns: 3 }))));
  assert.equal(results.filter(result => result.status === "fulfilled").length, 3);
  assert.ok(results.filter(result => result.status === "rejected").every(result => result.reason.code === "AI_RUN_MONTHLY_LIMIT_REACHED"));
  const usage = await ledger.usage(reserveInput().tenantId);
  assert.deepEqual(usage, { utcMonth: "2026-10", runs: 3, reservedMicroUsd: 300_000, platformRuns: 3, byokRuns: 0, dispatchedRuns: 0 });
});

test("idempotency collisions never create a second provider reservation", async t => {
  const { ledger } = fixture(t);
  const first = await ledger.reserve(reserveInput());
  await assert.rejects(ledger.reserve(reserveInput()), { code: "AI_RUN_ALREADY_RESERVED", status: 409 });
  await assert.rejects(ledger.reserve(reserveInput({ fundingMode: "byok" })), { code: "AI_RUN_IDEMPOTENCY_CONFLICT", status: 409 });
  assert.equal((await ledger.usage(first.tenantId)).runs, 1);
});

test("dispatched failures and uncertain attempts remain charged; BYOK still consumes quota", async t => {
  const { ledger } = fixture(t);
  const first = await ledger.reserve(reserveInput({ idempotencyKey: "failed" }));
  await ledger.dispatch({ tenantId: first.tenantId, reservationId: first.reservationId });
  await ledger.markUncertain({ tenantId: first.tenantId, reservationId: first.reservationId });
  const second = await ledger.reserve(reserveInput({ idempotencyKey: "byok", fundingMode: "byok", maxRuns: 2 }));
  await ledger.dispatch({ tenantId: second.tenantId, reservationId: second.reservationId });
  await ledger.settle({ tenantId: second.tenantId, reservationId: second.reservationId, outcome: "failed" });
  const usage = await ledger.usage(first.tenantId);
  assert.equal(usage.runs, 2);
  assert.equal(usage.reservedMicroUsd, 100_000);
  assert.equal(usage.dispatchedRuns, 2);
  assert.equal(usage.byokRuns, 1);
  await assert.rejects(ledger.reserve(reserveInput({ idempotencyKey: "over-cap", maxRuns: 2 })), { code: "AI_RUN_MONTHLY_LIMIT_REACHED", status: 429 });
});

test("UTC month rollover starts a new run allowance without mutating prior receipts", async t => {
  let clock = Date.parse("2026-10-31T23:59:59.000Z");
  const { ledger } = fixture(t, () => clock);
  const october = await ledger.reserve(reserveInput({ maxRuns: 1 }));
  clock += 1000;
  const november = await ledger.reserve(reserveInput({ idempotencyKey: "november", maxRuns: 1 }));
  assert.equal(october.utcMonth, "2026-10");
  assert.equal(november.utcMonth, "2026-11");
  assert.equal((await ledger.usage(october.tenantId, "2026-10")).runs, 1);
  assert.equal((await ledger.usage(october.tenantId, "2026-11")).runs, 1);
});

test("same caller idempotency key can be reserved again in the next UTC month", async t => {
  let clock = Date.parse("2026-10-31T23:59:59.000Z");
  const { ledger } = fixture(t, () => clock);
  const october = await ledger.reserve(reserveInput({ idempotencyKey: "stable-operation", maxRuns: 1 }));
  clock += 1000;
  const november = await ledger.reserve(reserveInput({ idempotencyKey: "stable-operation", maxRuns: 1 }));
  assert.equal(november.utcMonth, "2026-11");
  assert.equal((await ledger.usage(october.tenantId, "2026-10")).runs, 1);
  assert.equal((await ledger.usage(october.tenantId, "2026-11")).runs, 1);
});

test("provider spy is untouched when the monthly ledger denies a reservation", async t => {
  const { ledger } = fixture(t);
  for (let index = 0; index < 10; index += 1) await ledger.reserve(reserveInput({ idempotencyKey: `filled-${index}` }));
  let calls = 0;
  const meter = createMeteredAiRun({ ledger, ...reserveInput({ idempotencyKey: "blocked" }), fetchImpl: async () => { calls += 1; return Response.json({}); } });
  await assert.rejects(meter.fetchImpl("https://api.openai.com/v1/responses", { method: "POST" }), { code: "AI_RUN_MONTHLY_LIMIT_REACHED", status: 429 });
  assert.equal(calls, 0);
});

test("provider network failures are marked uncertain and retain the reservation", async t => {
  const { ledger } = fixture(t);
  const meter = createMeteredAiRun({ ledger, ...reserveInput(), fetchImpl: async () => { throw new TypeError("network failed"); } });
  await assert.rejects(meter.fetchImpl("https://api.openai.com/v1/responses", { method: "POST" }), /network failed/);
  assert.equal(meter.phase, "uncertain");
  assert.equal((await ledger.usage(reserveInput().tenantId)).reservedMicroUsd, 100_000);
  await assert.rejects(meter.fetchImpl("https://api.openai.com/v1/responses", { method: "POST" }), { code: "AI_RUN_ALREADY_RESERVED" });
});

test("provider egress rechecks caller authorization after reservation dispatch", async t => {
  const { ledger } = fixture(t);
  let providerCalls = 0;
  const meter = createMeteredAiRun({
    ledger,
    ...reserveInput({ idempotencyKey: "authorization-expiry-at-egress" }),
    beforeFetch: () => { throw Object.assign(new Error("MODEL_PRICING_REVIEW_REQUIRED"), { code: "MODEL_PRICING_REVIEW_REQUIRED" }); },
    fetchImpl: async () => { providerCalls += 1; return Response.json({}); },
  });
  await assert.rejects(meter.fetchImpl("https://api.openai.com/v1/responses", { method: "POST" }), { code: "MODEL_PRICING_REVIEW_REQUIRED" });
  assert.equal(providerCalls, 0);
  assert.equal(meter.phase, "dispatched");
  assert.equal((await ledger.usage(reserveInput().tenantId)).dispatchedRuns, 1, "the attempted provider run remains conservatively charged");
});

test("BYOK revocation during the asynchronous dispatch window blocks provider egress", async t => {
  const { ledger } = fixture(t);
  let settingsRevision = "revision-before";
  let providerCalls = 0;
  const delayedLedger = {
    ...ledger,
    async dispatch(input) {
      const result = await ledger.dispatch(input);
      settingsRevision = "revision-after";
      return result;
    },
  };
  const meter = createMeteredAiRun({
    ledger: delayedLedger,
    ...reserveInput({ idempotencyKey: "byok-revoked-during-dispatch", fundingMode: "byok" }),
    beforeFetch: () => {
      if (settingsRevision !== "revision-before") throw Object.assign(new Error("MODEL_SETTINGS_CHANGED"), { code: "MODEL_SETTINGS_CHANGED" });
    },
    fetchImpl: async () => { providerCalls += 1; return Response.json({}); },
  });
  await assert.rejects(meter.fetchImpl("https://api.openai.com/v1/responses", { method: "POST" }), { code: "MODEL_SETTINGS_CHANGED" });
  assert.equal(providerCalls, 0);
  assert.equal(meter.phase, "dispatched");
  assert.deepEqual(await ledger.usage(reserveInput().tenantId), {
    utcMonth: "2026-10", runs: 1, reservedMicroUsd: 0, platformRuns: 0, byokRuns: 1, dispatchedRuns: 1,
  });
});

test("an account suspended in another isolate cannot reserve or dispatch AI usage", async t => {
  const { db, ledger } = fixture(t);
  const tenantId = reserveInput().tenantId;
  await db.prepare("UPDATE accounts SET status='suspended' WHERE id=?").bind(tenantId).run();
  let providerCalls = 0;
  const meter = createMeteredAiRun({
    ledger,
    ...reserveInput({ idempotencyKey: "suspended-account", fundingMode: "byok" }),
    fetchImpl: async () => { providerCalls += 1; return Response.json({}); },
  });
  await assert.rejects(meter.fetchImpl("https://api.openai.com/v1/responses", { method: "POST" }), { code: "AI_RUN_ACCOUNT_SUSPENDED", status: 403 });
  assert.equal(providerCalls, 0);
  assert.equal((await ledger.usage(tenantId)).runs, 0);
});

test("meter failure releases only reservations that have not been dispatched", async t => {
  const { ledger } = fixture(t);
  const meter = createMeteredAiRun({ ledger, ...reserveInput({ idempotencyKey: "pre-egress-meter-failure" }) });
  await meter.reserve();
  await meter.fail();
  assert.equal(meter.phase, "released");
  assert.equal((await ledger.usage(reserveInput().tenantId)).runs, 0);
});

test("an ambiguous dispatch write retains its quota receipt and cannot be released or replayed", async t => {
  const { ledger } = fixture(t);
  const flakyLedger = {
    ...ledger,
    async dispatch(input) {
      await ledger.dispatch(input);
      throw new TypeError("dispatch response lost");
    },
  };
  const meter = createMeteredAiRun({ ledger: flakyLedger, ...reserveInput({ idempotencyKey: "ambiguous-dispatch" }) });
  await assert.rejects(meter.reserveAndDispatch(), /dispatch response lost/);
  assert.equal(meter.phase, "uncertain");
  assert.equal((await ledger.usage(reserveInput().tenantId)).dispatchedRuns, 1);
  await meter.fail();
  assert.equal((await ledger.usage(reserveInput().tenantId)).runs, 1);
  await assert.rejects(meter.fetchImpl("https://api.openai.com/v1/responses", { method: "POST" }), { code: "AI_RUN_ALREADY_RESERVED" });
});

test("a warm Pro directory cannot reserve above the current Free allowance after another isolate records past_due", async t => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  const now = () => Date.parse("2026-10-31T23:59:59.000Z");
  const storageKey = "ab".repeat(32);
  t.after(() => db.close());

  const writer = createD1TenantDirectory({ db, storageKey, now });
  await writer.hydrate();
  const created = writer.provisionForIdentity({ subjectId: "fresh-billing-owner", walletAddress: `0x${"9".repeat(40)}` });
  writer.applySubscriptionEvent({ eventId: "evt_ai_active", accountId: created.accountId, status: "active", planId: "pro", customerId: "cus_ai", subscriptionId: "sub_ai" });
  await writer.flush();

  const warm = createD1TenantDirectory({ db, storageKey, now });
  await warm.hydrate();
  const session = { tenantId: created.accountId, organizationId: created.organizationId, subjectId: created.owner.subjectId, walletAddress: created.owner.walletAddress };
  assert.equal(effectivePlanId(warm.resolveSession(session).plan, warm.resolveSession(session).subscription.status), "pro");

  writer.applySubscriptionEvent({ eventId: "evt_ai_past_due", accountId: created.accountId, status: "past_due", planId: "pro", customerId: "cus_ai", subscriptionId: "sub_ai" });
  await writer.flush();
  // The isolate-local tenant snapshot still says Pro, which is why the meter
  // itself must derive the quota from D1 instead of trusting this argument.
  assert.equal(effectivePlanId(warm.resolveSession(session).plan, warm.resolveSession(session).subscription.status), "pro");
  const ledger = createD1AiRunLedger({ db, now });
  for (let index = 0; index < 10; index += 1) await ledger.reserve(reserveInput({ idempotencyKey: `stale-pro-${index}`, maxRuns: 125, tenantId: created.accountId }));
  await assert.rejects(ledger.reserve(reserveInput({ idempotencyKey: "stale-pro-over-cap", maxRuns: 125, tenantId: created.accountId })), { code: "AI_RUN_MONTHLY_LIMIT_REACHED", status: 429 });

  const refreshed = await warm.refreshBillingState(created.accountId);
  assert.equal(effectivePlanId(refreshed.plan, refreshed.subscription.status), "free");
});

test("an undispatched reservation can be released, but dispatched reservations cannot", async t => {
  const { ledger } = fixture(t);
  const pending = await ledger.reserve(reserveInput({ idempotencyKey: "pre-egress", maxRuns: 1 }));
  assert.deepEqual(await ledger.release({ tenantId: pending.tenantId, reservationId: pending.reservationId }), { phase: "released" });
  assert.equal((await ledger.usage(pending.tenantId)).runs, 0);

  const dispatched = await ledger.reserve(reserveInput({ idempotencyKey: "billable", maxRuns: 1 }));
  await ledger.dispatch({ tenantId: dispatched.tenantId, reservationId: dispatched.reservationId });
  await assert.rejects(ledger.release({ tenantId: dispatched.tenantId, reservationId: dispatched.reservationId }), { code: "AI_RUN_RELEASE_INVALID", status: 409 });
  assert.equal((await ledger.usage(pending.tenantId)).runs, 1);
});

test("platform-funded reservations share one atomic deployment-wide monthly budget across tenants", async t => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  const now = () => Date.parse("2026-10-31T23:59:59.000Z");
  const directory = createD1TenantDirectory({ db, storageKey: "cd".repeat(32), now });
  await directory.hydrate();
  t.after(() => db.close());
  const tenants = Array.from({ length: 3 }, (_, index) => directory.provisionForIdentity({
    subjectId: `ai-platform-owner-${index}`,
    walletAddress: `0x${String(index + 1).repeat(40)}`,
  }));
  tenants.forEach((tenant, index) => directory.applySubscriptionEvent({
    eventId: `evt_ai_platform_${index}`,
    accountId: tenant.accountId,
    status: "active",
    planId: "pro",
    customerId: `cus_ai_platform_${index}`,
    subscriptionId: `sub_ai_platform_${index}`,
  }));
  await directory.flush();
  const ledger = createD1AiRunLedger({ db, now });
  let reserved = 0;
  for (; reserved < AI_RUN_PLATFORM_MONTHLY_BUDGET_MICRO_USD / 100_000 - 5; reserved += 1) {
    const tenant = tenants[reserved % tenants.length];
    await ledger.reserve(reserveInput({
      tenantId: tenant.accountId,
      idempotencyKey: `deployment-budget-${reserved}`,
      maxRuns: 125,
    }));
  }

  const burst = await Promise.allSettled(Array.from({ length: 20 }, (_, index) => {
    const tenant = tenants[index % tenants.length];
    return ledger.reserve(reserveInput({
      tenantId: tenant.accountId,
      idempotencyKey: `deployment-budget-burst-${index}`,
      maxRuns: 125,
    }));
  }));
  assert.equal(burst.filter(result => result.status === "fulfilled").length, 5);
  assert.ok(burst.filter(result => result.status === "rejected").every(result => result.reason.code === "AI_RUN_PLATFORM_BUDGET_REACHED"));
  const totalPlatformMicros = (await ledger.usage(tenants[0].accountId)).reservedMicroUsd
    + (await ledger.usage(tenants[1].accountId)).reservedMicroUsd
    + (await ledger.usage(tenants[2].accountId)).reservedMicroUsd;
  assert.equal(totalPlatformMicros, AI_RUN_PLATFORM_MONTHLY_BUDGET_MICRO_USD);

  const denials = [];
  let providerCalls = 0;
  const blocked = createMeteredAiRun({
    ledger,
    tenantId: tenants[0].accountId,
    maxRuns: 125,
    idempotencyKey: "deployment-budget-denial-audit",
    purpose: "support_run",
    fundingMode: "platform",
    onDenied: event => denials.push(event),
    fetchImpl: async () => { providerCalls += 1; return Response.json({}); },
  });
  await assert.rejects(blocked.fetchImpl("https://api.openai.com/v1/responses", { method: "POST" }), { code: "AI_RUN_PLATFORM_BUDGET_REACHED", status: 503 });
  assert.equal(providerCalls, 0);
  assert.deepEqual(denials, [{ tenantId: tenants[0].accountId, purpose: "support_run", reason: "AI_RUN_PLATFORM_BUDGET_REACHED" }]);
});
