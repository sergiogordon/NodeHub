import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initialTriageState, applyTriageAction } from "./beta-triage-simulator.mjs";
import { ProviderError } from "./provider-http.mjs";

const START = Date.parse("2026-10-09T07:00:00.000Z");
const act = (state, action, extra = {}, now = START) => applyTriageAction(state, { action, ...extra }, now);
const connected = () => act(initialTriageState(), "reconnect");
const error = (fn, code, status = 400) => assert.throws(fn, cause => cause instanceof ProviderError && cause.code === code && cause.status === status);

test("initial state is disconnected, opt-out, JSON serializable and carries no provider identity", () => {
  const state = initialTriageState();
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state);
  assert.equal(state.connection.status, "disconnected");
  assert.equal(state.schedule.enabled, false);
  assert.equal(state.mode, "synthetic");
});
test("actions leave original state and supplied command immutable", () => {
  const state = initialTriageState(), command = { action: "reconnect" };
  Object.freeze(state.connection); Object.freeze(state); Object.freeze(command);
  assert.equal(applyTriageAction(state, command, START).connection.status, "connected");
  assert.equal(state.connection.status, "disconnected");
});
test("schedule requires a synthetic connection and opt-in", () => {
  error(() => act(initialTriageState(), "schedule", { enabled: true }), "BETA_TRIAGE_RECONNECT_REQUIRED", 409);
  error(() => act(connected(), "run_due"), "BETA_TRIAGE_SCHEDULE_DISABLED", 409);
});
test("twice daily slots use UTC, exact slot boundary means next slot", () => {
  let state = act(connected(), "schedule", { enabled: true });
  assert.equal(state.schedule.nextDueAt, "2026-10-09T08:00:00.000Z");
  const atEight = act(initialTriageState(), "reconnect", {}, START + 3600000);
  assert.equal(act(atEight, "schedule", { enabled: true }, START + 3600000).schedule.nextDueAt, "2026-10-09T20:00:00.000Z");
  const atTwenty = act(initialTriageState(), "reconnect", {}, START + 13 * 3600000);
  assert.equal(act(atTwenty, "schedule", { enabled: true }, START + 13 * 3600000).schedule.nextDueAt, "2026-10-10T08:00:00.000Z");
});
test("a due slot cannot execute early, or execute twice", () => {
  let state = act(connected(), "schedule", { enabled: true });
  error(() => act(state, "run_due"), "BETA_TRIAGE_NOT_DUE", 409);
  state = act(state, "advance_clock", { hours: 1 });
  state = act(state, "run_due");
  assert.equal(state.runs[0].status, "completed");
  assert.equal(state.runs[0].scheduledFor, "2026-10-09T08:00:00.000Z");
  assert.equal(state.schedule.nextDueAt, "2026-10-09T20:00:00.000Z");
  error(() => act(state, "run_due"), "BETA_TRIAGE_NOT_DUE", 409);
});
test("repeat opt-in cannot postpone due slot and opt-out blocks execution", () => {
  let state = act(connected(), "schedule", { enabled: true });
  state = act(state, "advance_clock", { hours: 12 });
  state = act(state, "schedule", { enabled: true });
  assert.equal(state.schedule.nextDueAt, "2026-10-09T08:00:00.000Z");
  state = act(state, "schedule", { enabled: false });
  assert.equal(state.schedule.nextDueAt, null);
  error(() => act(state, "run_due"), "BETA_TRIAGE_SCHEDULE_DISABLED", 409);
});
test("disconnected manual test pauses and evaluates zero conversations", () => {
  const run = act(initialTriageState(), "manual").runs[0];
  assert.equal(run.status, "paused");
  assert.equal(run.coverage, "unavailable");
  assert.equal(run.evaluatedCount, 0);
  assert.ok(run.items.every(item => item.result === "not_evaluated"));
});
test("expired due test consumes slot without reading and can reconnect/retry", () => {
  let state = act(connected(), "schedule", { enabled: true });
  state = act(state, "advance_clock", { hours: 24 });
  assert.equal(state.connection.status, "expired");
  state = act(state, "run_due");
  assert.equal(state.runs[0].status, "paused");
  assert.equal(state.schedule.nextDueAt, "2026-10-10T08:00:00.000Z");
  error(() => act(state, "retry", { runId: state.runs[0].id }), "BETA_TRIAGE_RECONNECT_REQUIRED", 409);
  state = act(state, "reconnect");
  assert.equal(state.connection.expiresAt, "2026-10-11T07:00:00.000Z");
  const retried = act(state, "retry", { runId: state.runs[0].id });
  assert.equal(retried.runs.length, 1);
  assert.equal(retried.runs[0].status, "completed");
  assert.equal(retried.runs[0].retryCount, 1);
});
test("clock cannot revive an explicitly expired or disconnected test connection", () => {
  for (const action of ["expire", "disconnect"]) {
    let state = act(connected(), action);
    state = act(state, "advance_clock", { hours: 1 });
    assert.notEqual(state.connection.status, "connected");
  }
});
test("complete, partial and failed discovery never hide missing coverage", () => {
  for (const [scenario, status, coverage, count] of [["complete", "completed", "complete", 3], ["partial", "partial", "partial", 2], ["failure", "failed", "unavailable", 0]]) {
    const run = act(connected(), "manual", { scenario }).runs[0];
    assert.equal(run.status, status); assert.equal(run.coverage, coverage); assert.equal(run.evaluatedCount, count);
    assert.equal(run.items.filter(item => item.result === "not_evaluated").length, 3 - count);
    assert.equal(run.totalCount, 3);
  }
});
test("retry must target latest incomplete run and completed runs cannot replay", () => {
  let state = act(connected(), "manual", { scenario: "failure" });
  const first = state.runs[0].id;
  state = act(state, "manual", { scenario: "partial" });
  error(() => act(state, "retry", { runId: first }), "BETA_TRIAGE_RETRY_UNAVAILABLE", 409);
  state = act(state, "retry", { runId: state.runs.at(-1).id });
  error(() => act(state, "retry", { runId: state.runs.at(-1).id }), "BETA_TRIAGE_RETRY_UNAVAILABLE", 409);
});
test("retries are bounded even when test failure persists", () => {
  let state = act(connected(), "manual", { scenario: "failure" });
  for (let index = 0; index < 3; index++) state = act(state, "retry", { runId: state.runs[0].id, scenario: "failure" });
  error(() => act(state, "retry", { runId: state.runs[0].id }), "BETA_TRIAGE_RETRY_LIMIT", 409);
});
test("history is bounded and missed slots do not create catch-up storm", () => {
  let state = act(connected(), "schedule", { enabled: true });
  state = act(state, "advance_clock", { hours: 24 });
  state = act(state, "run_due");
  assert.equal(state.runs.length, 1);
  for (let index = 0; index < 30; index++) state = act(state, "manual");
  assert.equal(state.runs.length, 24); assert.equal(state.runSequence, 31);
  assert.equal(state.runs.at(-1).id, "test-triage-31");
});
test("test clock is monotonic despite an earlier request time", () => {
  const state = act(connected(), "advance_clock", { hours: 12 });
  assert.equal(act(state, "manual", {}, START - 3600000).lastClockAt, state.lastClockAt);
});
test("test clock accepts only bounded whole forward hours and cumulative seven days", () => {
  for (const hours of [-1, 0, 0.5, 25, Infinity, "12", null]) error(() => act(connected(), "advance_clock", { hours }), "BETA_TRIAGE_CLOCK_INVALID");
  let state = connected();
  for (let index = 0; index < 7; index++) state = act(state, "advance_clock", { hours: 24 });
  error(() => act(state, "advance_clock", { hours: 1 }), "BETA_TRIAGE_CLOCK_LIMIT", 409);
});
test("strict commands reject real-recipient, credential, envelope, coercion and prototype actions", () => {
  for (const extra of [{ recipient: "real" }, { accessToken: "credential" }, { module: "triage" }, { nowMs: 1 }, { inbox: [] }]) error(() => act(connected(), "manual", extra), "BETA_TRIAGE_COMMAND_INVALID");
  for (const action of ["send", "__proto__", "constructor", null]) error(() => act(connected(), action), "BETA_TRIAGE_ACTION_INVALID");
  for (const enabled of [1, "true", null]) error(() => act(connected(), "schedule", { enabled }), "BETA_TRIAGE_SCHEDULE_INVALID");
  error(() => act(connected(), "manual", { scenario: "live" }), "BETA_TRIAGE_SCENARIO_INVALID");
});
test("invalid states, clocks and retry identities are explicit errors", () => {
  error(() => applyTriageAction(null, { action: "reconnect" }, START), "BETA_TRIAGE_STATE_INVALID", 409);
  error(() => applyTriageAction(connected(), { action: "manual" }, NaN), "BETA_TRIAGE_TIME_INVALID");
  for (const runId of ["other-account", "test-triage-0", {}, null]) error(() => act(connected(), "retry", { runId }), "BETA_TRIAGE_RUN_INVALID");
});
test("malformed persisted connection, schedule and history fail closed", () => {
  for (const extra of [{ connection: null }, { connection: { status: "connected", expiresAt: null } }, { schedule: { enabled: true, nextDueAt: null } }, { runs: [{}] }, { lastClockAt: "invalid" }, { clockOffsetMs: -1 }]) {
    error(() => act({ ...initialTriageState(), ...extra }, "reconnect"), "BETA_TRIAGE_STATE_INVALID", 409);
  }
});
test("JSON reload preserves due identity, retry and bounded synthetic state", () => {
  let state = act(connected(), "schedule", { enabled: true });
  state = act(state, "advance_clock", { hours: 12 });
  state = act(state, "run_due", { scenario: "partial" });
  const serialized = JSON.parse(JSON.stringify(state));
  assert.deepEqual(act(serialized, "retry", { runId: state.runs[0].id }), act(state, "retry", { runId: state.runs[0].id }));
  error(() => act(serialized, "run_due"), "BETA_TRIAGE_NOT_DUE", 409);
});
test("module has no network, timer, queue or real automation capability", () => {
  const source = readFileSync(new URL("./beta-triage-simulator.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\b(?:fetch|setInterval|setTimeout|process|sendMessage|automationStore)\s*[.(]/);
  assert.deepEqual([...source.matchAll(/^import .* from "([^"]+)"/gm)].map(match => match[1]), ["./provider-http.mjs"]);
});
