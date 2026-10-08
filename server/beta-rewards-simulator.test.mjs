import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initialRewardsState, applyRewardsAction } from "./beta-rewards-simulator.mjs";
import { REWARD_REVIEW_PROVIDER_SEMANTICS_VERIFIED } from "./reward-review.mjs";

const NOW = Date.parse("2026-10-08T23:00:00Z");
const apply = (state, action, fields = {}) => applyRewardsAction(state, { action, ...fields }, NOW);
const fail = (state, command, status = 400) => assert.throws(() => applyRewardsAction(state, command, NOW), error => error.status === status);

test("fixed fixtures are distinct per account, JSON serializable, and never verify the production gate", () => {
  const a = initialRewardsState(); const b = initialRewardsState();
  a.records[0].ownerAmountMicros = "999999";
  assert.equal(b.records[0].ownerAmountMicros, "50000");
  assert.deepEqual(JSON.parse(JSON.stringify(b)), b);
  assert.equal(REWARD_REVIEW_PROVIDER_SEMANTICS_VERIFIED, false);
  assert.equal(b.providerSemanticsVerified, false);
  assert.equal(b.mode, "synthetic");
});

test("review separates mock low reward, low uptime, normal and three unknown records", () => {
  const initial = initialRewardsState(); const before = structuredClone(initial);
  const next = apply(initial, "run_review");
  assert.deepEqual(initial, before);
  assert.deepEqual(next.records.map(row => row.result), ["mock_review", "low_uptime", "above_threshold", "unknown", "unknown", "unknown"]);
  assert.equal(next.cases.length, 1);
  assert.equal(next.records[5].ownerAmountMicros, null);
  assert.equal(next.records[5].pendingAmountMicros, "180000");
  assert.ok(next.records.every(row => row.settlement === "provisional"));
});

test("repeated review never duplicates a case", () => {
  const first = apply(initialRewardsState(), "run_review");
  const twice = apply(first, "run_review");
  assert.equal(twice.runCount, 2); assert.equal(twice.cases.length, 1);
});

test("strict uptime and reward thresholds compare integer units", () => {
  const initial = initialRewardsState(); initial.records[0].uptimeBasisPoints = 9500;
  assert.equal(apply(initial, "run_review").records[0].result, "low_uptime");
  initial.records[0].uptimeBasisPoints = 9501; initial.records[0].ownerAmountMicros = "100000";
  assert.equal(apply(initial, "run_review").records[0].result, "above_threshold");
  initial.records[0].ownerAmountMicros = "99999";
  assert.equal(apply(initial, "run_review").records[0].result, "mock_review");
});

test("missing, malformed, pending, mismatched UTC, or unbound rows remain unknown", () => {
  for (const fields of [{ ownerAmountMicros: null }, { ownerAmountMicros: "-1" }, { ownerAmountMicros: 0 }, { ownerAmountMicros: "1e5" }, { uptimeBasisPoints: null }, { uptimeBasisPoints: -1 }, { uptimeBasisPoints: 10001 }, { attribution: "unknown" }, { utcDate: "2026-10-08" }]) {
    const state = initialRewardsState(); Object.assign(state.records[0], fields);
    const next = apply(state, "run_review");
    assert.equal(next.records[0].result, "unknown");
    assert.equal(next.cases.length, 0);
  }
});

test("draft requires an open case explicitly reviewed for investigation", () => {
  fail(initialRewardsState(), { action: "prepare_draft" }, 409);
  const run = apply(initialRewardsState(), "run_review");
  fail(run, { action: "prepare_draft" }, 409);
  const reviewed = apply(run, "review_case", { caseId: run.cases[0].caseId, decision: "investigate" });
  const prepared = apply(reviewed, "prepare_draft");
  assert.equal(prepared.draft.recipient, "support@example.invalid");
  assert.match(prepared.draft.body, /SYNTHETIC TEST ONLY.*provider semantics unverified/);
  assert.match(prepared.draft.body, /pending-only rows remain unknown/);
  assert.equal(apply(prepared, "review_draft").draft.state, "reviewed_mock");
});

test("dismissed cases cannot enter a draft or be reviewed as open", () => {
  const run = apply(initialRewardsState(), "run_review");
  const dismissed = apply(run, "review_case", { caseId: run.cases[0].caseId, decision: "dismiss" });
  fail(dismissed, { action: "prepare_draft" }, 409);
  fail(dismissed, { action: "review_case", caseId: run.cases[0].caseId, decision: "investigate" }, 409);
});

test("mock revision invalidates old draft and reevaluation records provisional recovery", () => {
  const run = apply(initialRewardsState(), "run_review");
  const reviewed = apply(run, "review_case", { caseId: run.cases[0].caseId, decision: "investigate" });
  const draft = apply(reviewed, "prepare_draft");
  const revised = apply(draft, "simulate_revision");
  assert.equal(revised.draft.state, "stale");
  fail(revised, { action: "review_draft" }, 409);
  fail(revised, { action: "prepare_draft" }, 409);
  assert.equal(revised.records[0].result, "not_run");
  const second = apply(revised, "run_review");
  assert.equal(second.cases[0].state, "mock_recovered");
  assert.equal(second.records[0].settlement, "provisional");
  assert.equal(second.providerSemanticsVerified, false);
  fail(second, { action: "prepare_draft" }, 409);
});

test("rejects arbitrary provider URLs, recipients, records, send/claim/payout and certification commands", () => {
  const state = initialRewardsState();
  for (const command of [null, [], { action: "run_review", providerUrl: "https://api.unityedge.io" }, { action: "run_review", records: [] }, { action: "prepare_draft", recipient: "real@example.com" }, { action: "send" }, { action: "claim" }, { action: "payout" }, { action: "verify_provider" }, { action: "review_case", caseId: "__proto__", decision: "approve" }]) fail(state, command);
});

test("closed or foreign case, invalid state, invalid time and exhausted run bounds fail closed", () => {
  fail(initialRewardsState(), { action: "review_case", caseId: "foreign", decision: "investigate" }, 409);
  fail(initialRewardsState(), { action: "review_draft" }, 409);
  fail(initialRewardsState(), { action: "simulate_revision" }, 409);
  const state = initialRewardsState(); state.runCount = 100;
  fail(state, { action: "run_review" }, 409);
  for (const now of [NaN, Infinity, -1, 1.5, 8640000000000001]) assert.throws(() => applyRewardsAction(initialRewardsState(), { action: "run_review" }, now), error => error.status === 400);
  assert.throws(() => applyRewardsAction({ ...initialRewardsState(), providerSemanticsVerified: true }, { action: "run_review" }, NOW), error => error.status === 409);
});

test("simulator has no network, credential, provider service, or dispatch capability", () => {
  const source = readFileSync(new URL("./beta-rewards-simulator.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bfetch\s*\(|createProviderHttp|accessToken|process\.env|sendMessage|enqueue|node:crypto/);
  assert.deepEqual([...source.matchAll(/^import .*from "(.+)"/gm)].map(match => match[1]), ["./provider-http.mjs"]);
});
