import test from "node:test";
import assert from "node:assert/strict";
import { createD1AiRunLedger } from "./d1-ai-run-ledger.mjs";
import { createMeteredAiRun } from "../ai-run-meter.mjs";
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
