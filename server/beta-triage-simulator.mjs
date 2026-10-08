import { ProviderError } from "./provider-http.mjs";

const HOUR = 60 * 60 * 1000;
const MAX_OFFSET = 7 * 24 * HOUR;
const MAX_RUNS = 24;
const FIXTURES = Object.freeze([
  { id: "synthetic-apk", subject: "Test APK install question", result: "drafts_ready", summary: "Synthetic installation instructions are ready for review." },
  { id: "synthetic-owner", subject: "Test ownership exception", result: "needs_you", summary: "Synthetic ownership exception requires an owner decision." },
  { id: "synthetic-thanks", subject: "Test resolved conversation", result: "waiting", summary: "Synthetic conversation is resolved; no reply is needed." },
]);
const fail = (code, status = 400) => { throw new ProviderError(code, status); };
const iso = value => new Date(value).toISOString();
const validTime = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && Date.parse(value) >= 0 && Date.parse(value) <= 8_000_000_000_000_000;

function validState(state) {
  return state && state.version === 1 && state.mode === "synthetic"
    && Array.isArray(state.runs) && state.runs.length <= MAX_RUNS
    && Number.isSafeInteger(state.clockOffsetMs) && state.clockOffsetMs >= 0 && state.clockOffsetMs <= MAX_OFFSET
    && Number.isSafeInteger(state.runSequence) && state.runSequence >= 0 && state.runSequence <= 9999999
    && (state.lastClockAt === null || validTime(state.lastClockAt))
    && ["disconnected", "connected", "expired"].includes(state.connection?.status)
    && (state.connection.status === "disconnected" ? state.connection.expiresAt === null : validTime(state.connection.expiresAt))
    && typeof state.schedule?.enabled === "boolean"
    && (state.schedule.enabled ? validTime(state.schedule.nextDueAt) : state.schedule.nextDueAt === null)
    && state.runs.every(run => run && /^test-triage-[1-9]\d{0,6}$/.test(run.id)
      && ["failed", "partial", "paused", "completed"].includes(run.status)
      && ["complete", "partial", "unavailable"].includes(run.coverage)
      && Number.isSafeInteger(run.retryCount) && run.retryCount >= 0 && run.retryCount <= 3
      && Array.isArray(run.items) && run.items.length === FIXTURES.length);
}

function nextSlot(now) {
  const midnight = Math.floor(now / (24 * HOUR)) * 24 * HOUR;
  for (const candidate of [midnight + 8 * HOUR, midnight + 20 * HOUR, midnight + 32 * HOUR]) {
    if (candidate > now) return iso(candidate);
  }
}

export function initialTriageState() {
  return {
    version: 1, mode: "synthetic",
    connection: { status: "disconnected", expiresAt: null },
    schedule: { enabled: false, nextDueAt: null },
    clockOffsetMs: 0, lastClockAt: null, runSequence: 0, runs: [],
  };
}

function validateCommand(command) {
  if (!command || typeof command !== "object" || Array.isArray(command)) fail("BETA_TRIAGE_COMMAND_INVALID");
  const fields = {
    reconnect: [], disconnect: [], expire: [],
    schedule: ["enabled"], advance_clock: ["hours"],
    manual: ["scenario"], run_due: ["scenario"], retry: ["runId", "scenario"],
  };
  if (!Object.hasOwn(fields, command.action)) fail("BETA_TRIAGE_ACTION_INVALID");
  if (Object.keys(command).some(key => key !== "action" && !fields[command.action].includes(key))) fail("BETA_TRIAGE_COMMAND_INVALID");
  if (Object.hasOwn(command, "scenario") && !["complete", "partial", "failure"].includes(command.scenario)) fail("BETA_TRIAGE_SCENARIO_INVALID");
  if (command.action === "schedule" && typeof command.enabled !== "boolean") fail("BETA_TRIAGE_SCHEDULE_INVALID");
  if (command.action === "advance_clock" && (!Number.isSafeInteger(command.hours) || command.hours < 1 || command.hours > 24)) fail("BETA_TRIAGE_CLOCK_INVALID");
  if (command.action === "retry" && (typeof command.runId !== "string" || !/^test-triage-[1-9]\d{0,6}$/.test(command.runId))) fail("BETA_TRIAGE_RUN_INVALID");
}

function evaluate(run, scenario, connected) {
  run.status = !connected ? "paused" : scenario === "failure" ? "failed" : scenario === "partial" ? "partial" : "completed";
  run.coverage = !connected || scenario === "failure" ? "unavailable" : scenario === "partial" ? "partial" : "complete";
  run.reason = !connected ? "TEST_RECONNECT_REQUIRED" : scenario === "failure" ? "TEST_DISCOVERY_FAILED" : scenario === "partial" ? "TEST_INCOMPLETE_COVERAGE" : null;
  const evaluated = run.coverage === "complete" ? 3 : run.coverage === "partial" ? 2 : 0;
  run.evaluatedCount = evaluated;
  run.totalCount = FIXTURES.length;
  run.items = FIXTURES.map((item, index) => ({ ...item, result: index < evaluated ? item.result : "not_evaluated", summary: index < evaluated ? item.summary : "Not evaluated in this test run. Coverage is incomplete." }));
  return run;
}

/** Pure, bounded test state. No provider, scheduler, queue, credentials or clock mutation. */
export function applyTriageAction(previous, command, nowMs) {
  validateCommand(command);
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_000_000_000_000_000 - 2 * MAX_OFFSET) fail("BETA_TRIAGE_TIME_INVALID");
  if (!validState(previous)) fail("BETA_TRIAGE_STATE_INVALID", 409);
  const state = structuredClone(previous);
  if (command.action === "advance_clock") {
    if (state.clockOffsetMs + command.hours * HOUR > MAX_OFFSET) fail("BETA_TRIAGE_CLOCK_LIMIT", 409);
    state.clockOffsetMs += command.hours * HOUR;
  }
  const priorClock = state.lastClockAt === null ? 0 : Date.parse(state.lastClockAt);
  if (!Number.isFinite(priorClock)) fail("BETA_TRIAGE_STATE_INVALID", 409);
  const clock = Math.max(nowMs + state.clockOffsetMs, priorClock);
  state.lastClockAt = iso(clock);
  if (state.connection.status === "connected" && Date.parse(state.connection.expiresAt) <= clock) state.connection.status = "expired";

  switch (command.action) {
    case "reconnect":
      state.connection = { status: "connected", expiresAt: iso(clock + 24 * HOUR) };
      break;
    case "disconnect":
      state.connection = { status: "disconnected", expiresAt: null };
      break;
    case "expire":
      state.connection = { status: "expired", expiresAt: iso(clock) };
      break;
    case "schedule":
      if (command.enabled && state.connection.status !== "connected") fail("BETA_TRIAGE_RECONNECT_REQUIRED", 409);
      // Saving enabled again does not postpone an already due run.
      state.schedule = { enabled: command.enabled, nextDueAt: command.enabled ? state.schedule.nextDueAt ?? nextSlot(clock) : null };
      break;
    case "run_due":
      if (!state.schedule.enabled || !state.schedule.nextDueAt) fail("BETA_TRIAGE_SCHEDULE_DISABLED", 409);
      if (Date.parse(state.schedule.nextDueAt) > clock) fail("BETA_TRIAGE_NOT_DUE", 409);
      // Consume a single due slot even on failure. Explicit retry owns recovery;
      // missed slots are not replayed into an unbounded backlog.
      break;
    case "retry": {
      const run = state.runs.at(-1);
      if (!run || run.id !== command.runId || !["failed", "partial", "paused"].includes(run.status)) fail("BETA_TRIAGE_RETRY_UNAVAILABLE", 409);
      if (state.connection.status !== "connected") fail("BETA_TRIAGE_RECONNECT_REQUIRED", 409);
      if (run.retryCount >= 3) fail("BETA_TRIAGE_RETRY_LIMIT", 409);
      run.retryCount += 1;
      run.finishedAt = iso(clock);
      evaluate(run, command.scenario ?? "complete", true);
      return state;
    }
  }
  if (["manual", "run_due"].includes(command.action)) {
    if (state.runSequence >= 9999999) fail("BETA_TRIAGE_RUN_LIMIT", 409);
    state.runSequence += 1;
    const run = evaluate({
      id: `test-triage-${state.runSequence}`, kind: command.action === "manual" ? "manual" : "scheduled",
      scheduledFor: command.action === "run_due" ? state.schedule.nextDueAt : null,
      finishedAt: iso(clock), retryCount: 0,
    }, command.scenario ?? "complete", state.connection.status === "connected");
    state.runs = [...state.runs, run].slice(-MAX_RUNS);
    if (command.action === "run_due") state.schedule.nextDueAt = nextSlot(clock);
  }
  return state;
}
