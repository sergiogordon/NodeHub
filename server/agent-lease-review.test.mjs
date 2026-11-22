/** Inactive-license reviews and approved revokes: real SQL, synthetic provider, nothing leaves the process. */
import assert from "node:assert/strict";
import test from "node:test";
import { createLeaseReview, REVIEW_FRESH_MS, revokePhrase, setDigest } from "./agent/lease-review.mjs";
import { createAgentLeaseStore } from "./agent/lease-store.mjs";
import { judge, provenHistory, reviewWindow, summarizeHistory } from "./agent/lease-rules.mjs";
import { createD1GrokStaleRevokeStore } from "./storage/d1-grok-stale-revoke-store.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

const DAY = 86_400_000;
const START = Date.parse("2026-11-22T12:00:00Z");
const iso = ms => new Date(ms).toISOString();
const throttled = () => Object.assign(new Error("429"), { code: "PROVIDER_HTTP_429", status: 429, retryAfterMs: 4000 });

/** A fleet whose licenses are described by what uNetwork would answer. */
async function harness(t, { licenses = {}, reach = 120, config = {} } = {}) {
  const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
  const clock = { ms: START };
  const owners = {};
  for (const name of ["alice", "bruno"]) {
    const accountId = `acct_${name.padEnd(32, "x")}`, at = iso(START);
    await db.prepare("INSERT INTO accounts (id, unetwork_subject, wallet_address, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'free', ?, ?)").bind(accountId, `${name}-subject`, `0x${name.charCodeAt(0).toString(16).padStart(40, "0")}`, at, at).run();
    await db.prepare("INSERT INTO agent_conversations (session_id, account_id, subject_id, title, created_at, updated_at) VALUES (?, ?, ?, 'sealed', 1, 1)").bind(`wrun_${name}_one`, accountId, `${name}-subject`).run();
    owners[name] = { accountId, subjectId: `${name}-subject`, sessionId: `wrun_${name}_one` };
  }
  const fleet = new Map();
  const add = (id, spec = {}) => fleet.set(id, { leased: true, bound: true, uptime7d: 0, earned30d: 0, lifetime: 0, checkinDays: 120, leasedDays: 200, rows: "zero", claim: "none", pass: false, groups: [], lease: `lease-${id}`, ...spec });
  for (let i = 0; i < 4; i += 1) add(`control-${i}`, { uptime7d: 0.9, earned30d: 100, lifetime: 5000 + i, checkinDays: 0, rows: "active" });
  for (const [id, spec] of Object.entries(licenses)) add(id, spec);
  const calls = { history: [], lease: [], row: [], end: [], claims: 0, survey: 0 };
  const hooks = {};
  const rowsOf = (spec, since, until) => {
    if (Array.isArray(spec.rows)) return spec.rows;
    const out = [], oldest = new Date(clock.ms - (reach - 1) * DAY).toISOString().slice(0, 10);
    if (spec.rows === "none") return out;
    for (let at = Date.parse(`${since}T00:00:00Z`); at <= Date.parse(`${until}T00:00:00Z`); at += DAY) {
      const date = new Date(at).toISOString().slice(0, 10);
      if (date < oldest) continue;
      const active = spec.rows === "active" || spec.activeOn === date;
      out.push({ date, uptime: active ? 0.9 : spec.rows === "null" ? null : 0, amountMicros: active || spec.earnedOn === date ? "5000" : "0" });
    }
    return out;
  };
  const provider = {
    writable: () => hooks.writable !== false,
    sessionProof: () => hooks.sessionProof ? hooks.sessionProof() : null,
    survey: async () => { calls.survey += 1; return {
      groupsComplete: hooks.groupsComplete !== false,
      performance: [...fleet].map(([licenseId, s]) => ({ licenseId, alias: `Node ${licenseId}`, leased: s.leased, bound: s.bound, flagged: false, groups: s.groups.map(name => ({ id: null, name, licenseCount: null })), uptime7d: s.uptime7d, ups24hMicros: 0, ups7dMicros: 0, ups30dMicros: s.earned30d, upsAllMicros: s.lifetime })),
      inventory: { asOf: iso(START), rows: [...fleet].filter(([, s]) => !s.unlisted).map(([id, s]) => ({ id, alias: null, validationLastSuccessAt: s.checkinDays === null ? null : s.checkinRaw ?? iso(START - s.checkinDays * DAY), leaseFrom: s.hideFrom ? null : iso(START - s.leasedDays * DAY) })) },
    }; },
    identities: async () => { if (hooks.identities) await hooks.identities(); return [...fleet].map(([id, s]) => ({ id, isLeased: s.leased })); },
    history: async (_p, { licenseId, since, until }) => { calls.history.push(licenseId); if (hooks.history) await hooks.history(licenseId); return rowsOf(fleet.get(licenseId), since, until); },
    lease: async (_p, id) => { calls.lease.push(id); if (hooks.lease) await hooks.lease(id); const s = fleet.get(id); return s.lease ? { leaseCode: s.lease, startAt: s.hideStart ? null : iso(START - s.leasedDays * DAY), endAt: s.endAt === undefined ? iso(START + 300 * DAY) : s.endAt } : null; },
    row: async (_p, id) => { calls.row.push(id); const s = fleet.get(id); return { id, validationLastSuccessAt: s.liveCheckinMs ? iso(s.liveCheckinMs) : s.checkinDays === null ? null : iso(START - s.checkinDays * DAY) }; },
    claims: async (_p, ids) => { calls.claims += 1; if (hooks.claims) return hooks.claims(ids); return new Map(ids.map(id => [id, fleet.get(id)?.claim])); },
    licensePassIds: async (_p, ids) => { if (hooks.passes) return hooks.passes(ids); return new Set(ids.filter(id => fleet.get(id)?.pass)); },
    end: async (_p, command, id) => { assert.equal(command.path, "/rest/v1/rpc/licenses_end_license_lease"); calls.end.push(id); if (hooks.end) return hooks.end(id); fleet.get(id).lease = null; },
    readback: async (_p, id) => { if (hooks.readback) return hooks.readback(id); const s = fleet.get(id); return s.lease ? { leaseCode: s.lease } : null; },
  };
  const audits = [];
  const store = createAgentLeaseStore({ db, now: () => clock.ms });
  const make = (more = {}) => createLeaseReview({ config: { leaseReview: true, leaseRevoke: true, writes: true, ...config, ...more }, store, provider, refKey: Buffer.alloc(32, 7), audit: (...args) => audits.push(args), now: () => clock.ms, sleep: async ms => { clock.ms += ms; } });
  const h = { db, owners, fleet, add, calls, hooks, provider, store, clock, audits, make, service: make() };
  h.run = async (owner, reviewId, criteria = { definition: "all_three" }) => { let result; for (let i = 0; i < 200; i += 1) { result = await h.service.advance(owner, { reviewId, ...criteria }); if (result.state !== "checking" || result.pause) return result; clock.ms += result.retryAfterMs; } throw new Error("never finished"); };
  h.review = async (owner, criteria, windowDays = 90) => { const { reviewId } = await h.service.survey(owner, { windowDays }); return h.run(owner, reviewId, criteria); };
  h.prepare = async (owner, reviewId, input = {}) => {
    const proposal = await h.service.propose(owner, { reviewId, ...input });
    const id = `action-${Math.random().toString(36).slice(2)}`;
    await db.prepare("INSERT INTO agent_actions (id, account_id, subject_id, session_id, kind, state, digest, payload, revision, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, 'lease_revoke', 'executing', ?, 'sealed', 1, 1, 1, 1)").bind(id, owner.accountId, owner.subjectId, owner.sessionId, "a".repeat(64)).run();
    const action = { id, kind: "lease_revoke", payload: { ...proposal.payload, startedAt: clock.ms }, updatedAt: clock.ms };
    await h.service.attach(owner, action, proposal);
    return action;
  };
  h.execute = async (owner, action, options = { assertCurrent: async () => {} }) => { let result; for (let i = 0; i < 300; i += 1) { result = await h.service.runStep(owner, action, options); if (result.done || result.pause) return result; clock.ms += result.retryAfterMs; } throw new Error("never finished"); };
  return h;
}
const held = (result, reason) => result.held.find(row => row.reason === reason)?.count ?? 0;

test("the survey counts every reading of “0 uptime or rewards” with two account-wide reads and no per-license call", async t => {
  const h = await harness(t, { licenses: {
    dead: {}, offline_earning: { earned30d: 9, lifetime: 9 }, online_unpaid: { uptime7d: 0.9, checkinDays: 0 }, silent_but_checked_in: { checkinDays: 2 },
    unclaimed: { bound: false, groups: ["Spring"] }, young: { leasedDays: 20 }, unleased: { leased: false }, unknown_uptime: { uptime7d: null },
  } });
  const result = await h.service.survey(h.owners.alice, {});
  const of = id => result.definitions.find(row => row.definition === id);
  assert.equal(result.windowDays, 90);
  assert.equal(of("all_three").atMost, 3);
  assert.equal(of("uptime_and_rewards").atMost, 4);
  assert.equal(of("uptime_and_rewards").checkedInRecently, 1);
  assert.equal(of("rewards_only").atMost, 5);
  assert.equal(of("uptime_only").atMost, 5);
  assert.equal(of("either").atMost, 6);
  assert.equal(of("all_three").unclaimed, 1);
  assert.deepEqual(result.groups, [{ name: "Spring", licenses: 1 }]);
  assert.match(result.ask, /ambiguous/);
  assert.deepEqual([calls(h).survey, calls(h).history.length, calls(h).lease.length], [1, 0, 0]);
  await assert.rejects(h.service.advance(h.owners.alice, { reviewId: result.reviewId }), { code: "AGENT_INPUT_INVALID", field: "definition" });
});
const calls = h => h.calls;

test("only survivors are read, cheapest decisive read first, and each verdict has its reason", async t => {
  const h = await harness(t, { licenses: {
    dead: {}, sparse_old_checkin: { rows: "none" }, never_active: { rows: "none", checkinDays: null, lifetime: 0 }, never_but_earned: { rows: "none", checkinDays: null, lifetime: 900 },
    null_days: { rows: "null" }, active: { uptime7d: 0.9, earned30d: 5, lifetime: 5, checkinDays: 0, rows: "active" },
    one_good_day: { activeOn: "2026-09-10" }, one_reward: { earnedOn: "2026-09-10" },
    pass: { pass: true }, paid: { claim: "paid_or_qualified" }, open: { claim: "open" }, review: { claim: "needs_review" }, rejected: { claim: "rejected_only" }, mystery: { claim: "something_new" }, unanswered: { claim: undefined },
    ended: { endAt: iso(START - DAY) }, no_end: { endAt: null }, gone: { lease: null }, no_start: { hideStart: true, hideFrom: true }, hidden_young: { hideFrom: true, leasedDays: 10 },
    just_checked_in: { liveCheckinMs: START - DAY },
  } });
  const result = await h.review(h.owners.alice);
  assert.equal(result.state, "complete");
  assert.equal(result.toCheck, 20);
  const items = new Map((await h.service.reviewItems(h.owners.alice, result.reviewId)).items.map(item => [item.licenseId, item]));
  const expected = { dead: "eligible", sparse_old_checkin: "eligible", never_active: "eligible", null_days: "eligible", rejected: "eligible", never_but_earned: "evidence_conflict", one_good_day: "not_inactive", one_reward: "not_inactive",
    pass: "license_pass_lease", paid: "early_match_claim_paid_or_qualified", open: "early_match_claim_open", review: "early_match_claim_needs_review", mystery: "claim_status_unknown", unanswered: "claim_status_unknown",
    ended: "already_ended", no_end: "lease_details_unavailable", gone: "not_leased", no_start: "lease_start_unknown", hidden_young: "lease_too_recent", just_checked_in: "not_inactive" };
  for (const [id, verdict] of Object.entries(expected)) assert.equal(items.get(id)?.verdict, verdict, id);
  assert.deepEqual([items.get("dead").proof, items.get("sparse_old_checkin").proof, items.get("never_active").proof], ["observed", "corroborated", "never_active"]);
  assert.equal(result.eligible, 5);
  // A held or active license costs no more reads than it takes to decide.
  for (const id of ["pass", "paid", "open", "mystery"]) assert.ok(!h.calls.history.includes(id), id);
  for (const id of ["one_good_day", "never_but_earned"]) assert.ok(!h.calls.lease.includes(id), id);
  for (const id of ["ended", "no_start"]) assert.ok(!h.calls.row.includes(id), id);
  assert.ok(!h.calls.history.includes("active"));
  assert.doesNotMatch(JSON.stringify(result), /lease-dead|acct_/);
});

test("a history that does not reach back is refused, not read as ninety days of zeros", async t => {
  const h = await harness(t, { licenses: { dead: {} }, reach: 40 });
  const result = await h.review(h.owners.alice);
  assert.deepEqual([result.state, result.reason, result.eligible], ["failed", "history_window_unproven", 0]);
  assert.equal(result.history.days, 40);
  assert.match(result.help, /40 days/);
  assert.ok(!h.calls.history.includes("dead"));
  await assert.rejects(h.service.propose(h.owners.alice, { reviewId: result.reviewId }), { code: "AGENT_REVIEW_INCOMPLETE" });
  assert.equal((await h.review(h.owners.alice, undefined, 30)).eligible, 1, "a window it can prove still works");
  for (const id of [...h.fleet.keys()].filter(id => id.startsWith("control"))) h.fleet.delete(id);
  assert.equal((await h.review(h.owners.alice)).reason, "history_controls_unavailable");
});

test("one odd license cannot vouch for the window", () => {
  const win = reviewWindow(START, 90);
  const reach = days => ({ history: { firstDay: iso(START - days * DAY).slice(0, 10) } });
  assert.equal(provenHistory([reach(89), reach(30), reach(30)], win).proven, false);
  assert.equal(provenHistory([reach(89), reach(87), reach(30)], win).proven, true);
  assert.equal(provenHistory([{ history: null }, reach(89)], win).reason, "history_controls_unavailable");
});

test("unreadable amounts and rows outside the window never count as zero", () => {
  const win = reviewWindow(START, 90);
  assert.equal(judge({ definition: "all_three", history: summarizeHistory([{ date: win.since, uptime: 0, amountMicros: "x" }], win), checkinMs: null, lifetimeMicros: "0", win }).verdict, "upstream_error");
  assert.equal(summarizeHistory([{ date: "2020-01-01", uptime: 1, amountMicros: "5" }], win).positiveDays, 0);
  assert.equal(judge({ definition: "uptime_only", history: summarizeHistory([], win), checkinMs: START, lifetimeMicros: "0", win }).verdict, "evidence_insufficient", "checked in, but no days: not proof");
});

test("a rule belongs to its review, filters narrow it, and unknown groups are refused", async t => {
  const h = await harness(t, { licenses: { a: { groups: ["Keep"] }, b: { bound: false }, c: {} } });
  const first = await h.service.survey(h.owners.alice, {});
  await assert.rejects(h.service.advance(h.owners.alice, { reviewId: first.reviewId, definition: "all_three", excludeGroups: ["Typo"] }), { field: "excludeGroups" });
  const done = await h.run(h.owners.alice, first.reviewId, { definition: "all_three", excludeGroups: ["Keep"], unclaimed: "exclude" });
  assert.deepEqual([done.toCheck, done.eligible], [1, 1]);
  await assert.rejects(h.service.advance(h.owners.alice, { reviewId: first.reviewId, definition: "either" }), { code: "AGENT_REVIEW_RULE_FIXED" });
  assert.equal((await h.review(h.owners.alice, { definition: "all_three", unclaimed: "only" })).toCheck, 1);
});

test("a rate limit or lost session pauses, saves progress, and resumes without repeating", async t => {
  const h = await harness(t, { licenses: Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`dead-${String(i).padStart(2, "0")}`, {}])) });
  const { reviewId } = await h.service.survey(h.owners.alice, {});
  let left = 25;
  h.hooks.history = async () => { if (left-- === 0) throw throttled(); };
  const paused = await h.run(h.owners.alice, reviewId);
  assert.equal(paused.pause, "rate_limited");
  assert.ok(paused.checked > 0 && paused.checked < 45);
  assert.equal((await h.service.advance(h.owners.alice, { reviewId, definition: "all_three" })).checked, paused.checked, "the pause is respected");
  h.clock.ms += 5000;
  const before = h.calls.history.length;
  h.hooks.identities = async () => { throw Object.assign(new Error("401"), { status: 401 }); };
  assert.equal((await h.run(h.owners.alice, reviewId)).pause, "session_unavailable");
  h.hooks.identities = null;
  const done = await h.run(h.owners.alice, reviewId);
  assert.deepEqual([done.state, done.eligible], ["complete", 45]);
  assert.ok(h.calls.history.length - before <= 45 - paused.checked + 4, "finished licenses are not read again");
});

test("two steppers cannot run one review together, and a lost lock writes nothing", async t => {
  const h = await harness(t, { licenses: { dead: {} } });
  const { reviewId } = await h.service.survey(h.owners.alice, {});
  const scope = { accountId: h.owners.alice.accountId, subjectId: h.owners.alice.subjectId };
  await h.service.advance(h.owners.alice, { reviewId, definition: "all_three" });
  const again = await h.service.survey(h.owners.alice, {});
  assert.equal(await h.store.acquireReview({ id: again.reviewId, ...scope, lockId: "other", lockMs: 60_000 }), true);
  const blocked = await h.service.advance(h.owners.alice, { reviewId: again.reviewId, definition: "all_three" });
  assert.deepEqual([blocked.state, blocked.checked], ["surveyed", 0]);
  await h.store.saveItems({ id: again.reviewId, lockId: "not-the-lock", items: [{ licenseId: "dead", verdict: "eligible", evidence: {} }] });
  assert.equal((await h.store.counts({ id: again.reviewId })).eligible, undefined);
});

test("another owner's review, list or action is simply not there", async t => {
  const h = await harness(t, { licenses: { dead: {} } });
  const done = await h.review(h.owners.alice);
  const { bruno } = h.owners;
  for (const attempt of [() => h.service.advance(bruno, { reviewId: done.reviewId, definition: "all_three" }), () => h.service.report(bruno, { reviewId: done.reviewId }), () => h.service.reviewCard(bruno, done.reviewId), () => h.service.reviewItems(bruno, done.reviewId), () => h.service.propose(bruno, { reviewId: done.reviewId })]) await assert.rejects(attempt, { code: "AGENT_REVIEW_NOT_FOUND", status: 404 });
  const action = await h.prepare(h.owners.alice, done.reviewId);
  assert.equal(await h.service.batchCard(bruno, action), null);
  await assert.rejects(h.service.runStep(bruno, action, { assertCurrent: async () => {} }));
  assert.equal(h.calls.end.length, 0);
  await h.service.stop(bruno, action);
  assert.equal((await h.service.batchCard(h.owners.alice, action)).state, "proposed");
});

test("a list is frozen: the phrase carries its count and any change to it is refused", async t => {
  const h = await harness(t, { licenses: { a: { checkinDays: 100 }, b: { checkinDays: 300 }, c: { checkinDays: null }, open: { claim: "open" } } });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId, { limit: 2 });
  assert.deepEqual((await h.service.batchList(h.owners.alice, action, -1)).items.map(item => item.licenseId), ["c", "b"], "longest silent first");
  assert.equal(revokePhrase(1), "REVOKE 1 LEASE");
  h.service.assertPhrase(action, "REVOKE 2 LEASES");
  for (const wrong of [undefined, "", "REVOKE LEASE", "revoke 2 leases", "REVOKE 3 LEASES"]) assert.throws(() => h.service.assertPhrase(action, wrong), { code: "AGENT_PHRASE_REQUIRED" });
  await assert.rejects(h.service.propose(h.owners.alice, { reviewId: done.reviewId, licenseIds: ["open"] }), { code: "AGENT_LICENSE_NOT_ELIGIBLE" });
  await assert.rejects(h.service.propose(h.owners.alice, { reviewId: done.reviewId, licenseIds: ["control-0"] }), { code: "AGENT_LICENSE_NOT_ELIGIBLE" });
  await h.db.prepare("UPDATE agent_lease_attempts SET license_id = 'a' WHERE action_id = ? AND seq = 0").bind(action.id).run();
  await assert.rejects(h.service.runStep(h.owners.alice, action, { assertCurrent: async () => {} }), { code: "AGENT_ACTION_CHANGED" });
  assert.equal(h.calls.end.length, 0);
  assert.equal(setDigest([{ licenseId: "a", leaseRef: "x" }]) === setDigest([{ licenseId: "a", leaseRef: "y" }]), false);
  h.clock.ms += REVIEW_FRESH_MS + 1;
  await assert.rejects(h.service.propose(h.owners.alice, { reviewId: done.reviewId }), { code: "AGENT_REVIEW_STALE" });
});

test("an approved list ends each lease once, spaced apart, and reads every one back", async t => {
  const h = await harness(t, { licenses: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`dead-${i}`, { checkinDays: 200 - i }])) });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  const times = [];
  h.hooks.end = id => { times.push(h.clock.ms); h.fleet.get(id).lease = null; };
  const result = await h.execute(h.owners.alice, action);
  assert.deepEqual([result.state, result.counts.revoked, h.calls.end.length, new Set(h.calls.end).size], ["finished", 12, 12, 12]);
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] >= 1000);
  const again = await h.service.runStep(h.owners.alice, action, { assertCurrent: async () => {} });
  assert.equal(again.done, true);
  assert.equal(h.calls.end.length, 12, "a finished list never runs again");
  assert.ok(h.audits.some(([type, , meta]) => type === "agent_lease_batch" && meta.state === "finished" && meta.quantity === 12));
});

test("anything that changed since the report is left alone", async t => {
  const ids = ["first", "relet", "online", "earned", "checked_in", "claimed", "passed", "ended", "unreadable", "fine"];
  const h = await harness(t, { licenses: Object.fromEntries(ids.map((id, i) => [id, { checkinDays: 300 - i }])) });
  const done = await h.review(h.owners.alice);
  assert.equal(done.eligible, ids.length);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  h.fleet.get("relet").lease = "lease-new-holder";
  h.fleet.get("online").activeOn = "2026-11-22";
  h.fleet.get("earned").earnedOn = "2026-11-22";
  h.fleet.get("checked_in").liveCheckinMs = START;
  h.fleet.get("claimed").claim = "open";
  h.fleet.get("passed").pass = true;
  h.fleet.get("ended").lease = null;
  h.hooks.lease = async id => { if (id === "unreadable") throw new Error("boom"); };
  const result = await h.execute(h.owners.alice, action);
  assert.deepEqual(h.calls.end.sort(), ["fine", "first"]);
  const reasons = Object.fromEntries((await h.service.batchList(h.owners.alice, action, -1)).items.map(item => [item.licenseId, [item.state, item.reason]]));
  assert.deepEqual(reasons.relet, ["skipped", "lease_changed"]);
  for (const id of ["online", "earned", "checked_in"]) assert.deepEqual(reasons[id], ["skipped", "activity_resumed"], id);
  assert.deepEqual(reasons.claimed, ["skipped", "early_match_claim_open"]);
  assert.deepEqual(reasons.passed, ["skipped", "license_pass_lease"]);
  assert.deepEqual(reasons.ended, ["already_ended", "not_leased"]);
  assert.deepEqual(reasons.unreadable, ["skipped", "upstream_error"]);
  assert.equal(result.counts.revoked, 2);
});

test("if the first end cannot be confirmed, nothing else is sent", async t => {
  for (const [name, setup, state] of [
    ["still there", h => { h.hooks.end = () => {}; }, "unconfirmed"],
    ["refused", h => { h.hooks.end = () => { throw Object.assign(new Error("400"), { code: "PROVIDER_HTTP_400", status: 502 }); }; }, "failed"],
    ["unclear", h => { h.hooks.end = () => { throw Object.assign(new Error("504"), { code: "PROVIDER_TIMEOUT", status: 504 }); }; }, "unconfirmed"],
    ["read-back lost", h => { h.hooks.readback = () => { throw new Error("offline"); }; }, "unconfirmed"],
  ]) {
    const h = await harness(t, { licenses: { a: {}, b: {}, c: {} } });
    const done = await h.review(h.owners.alice);
    const action = await h.prepare(h.owners.alice, done.reviewId);
    setup(h);
    const result = await h.execute(h.owners.alice, action);
    assert.deepEqual([result.state, result.reason, h.calls.end.length, result.counts[state], result.counts.queued], ["stopped", "first_not_confirmed", 1, 1, 2], name);
    await h.execute(h.owners.alice, action);
    assert.equal(h.calls.end.length, 1, `${name}: never retried`);
  }
});

test("a lost answer that did end the lease is proven by the read-back", async t => {
  const h = await harness(t, { licenses: { a: {} } });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  h.hooks.end = id => { h.fleet.get(id).lease = null; throw new Error("connection reset"); };
  assert.equal((await h.execute(h.owners.alice, action)).counts.revoked, 1);
});

test("two bad results in a row stop the list; one does not", async t => {
  const h = await harness(t, { licenses: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`d${i}`, { checkinDays: 300 - i }])) });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  const bad = new Set(["d1", "d3", "d4"]);
  h.hooks.end = id => { if (!bad.has(id)) h.fleet.get(id).lease = null; };
  const result = await h.execute(h.owners.alice, action);
  assert.deepEqual([result.state, result.reason, h.calls.end], ["stopped", "repeated_failures", ["d0", "d1", "d2", "d3", "d4"]]);
});

test("a crash mid-end is read back, never sent again, and blocks every other path to that license", async t => {
  const h = await harness(t, { licenses: { a: { checkinDays: 300 }, b: { checkinDays: 200 } } });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  h.hooks.end = () => { throw new Error("process died"); };
  h.hooks.readback = () => { throw new Error("process died"); };
  const settle = h.store.settleAttempt;
  const crashing = createLeaseReview({ config: { leaseReview: true, leaseRevoke: true, writes: true }, store: { ...h.store, settleAttempt: async () => { throw new Error("process died"); } }, provider: h.provider, refKey: Buffer.alloc(32, 7), now: () => h.clock.ms, sleep: async ms => { h.clock.ms += ms; } });
  await assert.rejects(crashing.runStep(h.owners.alice, action, { assertCurrent: async () => {} }));
  assert.equal(h.calls.end.length, 1);
  assert.equal((await h.store.attemptCounts({ actionId: action.id })).dispatching, 1);
  // Another list with the same license, before this one is resolved.
  h.hooks.end = h.hooks.readback = null;
  const second = await h.prepare(h.owners.alice, done.reviewId, { licenseIds: ["a"] });
  const blocked = await h.execute(h.owners.alice, second);
  assert.deepEqual([blocked.counts.skipped, blocked.reasons[0].reason, h.calls.end.length], [1, "prior_attempt_unresolved", 1]);
  h.clock.ms += 100_000;
  const resumed = await h.execute(h.owners.alice, action);
  assert.deepEqual([resumed.state, resumed.reason, h.calls.end.length], ["stopped", "first_not_confirmed", 1]);
  assert.equal(settle, h.store.settleAttempt);
});

test("a crash after the lease really ended is recovered as ended and the list goes on", async t => {
  const h = await harness(t, { licenses: { a: { checkinDays: 300 }, b: { checkinDays: 200 } } });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  const crashing = createLeaseReview({ config: { leaseReview: true, leaseRevoke: true, writes: true }, store: { ...h.store, settleAttempt: async () => { throw new Error("process died"); } }, provider: h.provider, refKey: Buffer.alloc(32, 7), now: () => h.clock.ms, sleep: async ms => { h.clock.ms += ms; } });
  await assert.rejects(crashing.runStep(h.owners.alice, action, { assertCurrent: async () => {} }));
  h.clock.ms += 100_000;
  const result = await h.execute(h.owners.alice, action);
  assert.deepEqual([result.state, result.counts.revoked, h.calls.end], ["finished", 2, ["a", "b"]]);
});

test("a rate limit or lost session pauses a list and it continues where it stopped", async t => {
  const h = await harness(t, { licenses: Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`d${i}`, { checkinDays: 300 - i }])) });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  let seen = 0;
  h.hooks.lease = async () => { if (++seen === 3) throw throttled(); };
  const paused = await h.execute(h.owners.alice, action);
  assert.deepEqual([paused.pause, paused.counts.revoked, paused.done], ["rate_limited", 2, false]);
  h.hooks.lease = null;
  h.hooks.identities = async () => { throw Object.assign(new Error("401"), { status: 401 }); };
  h.clock.ms += 5000;
  assert.equal((await h.execute(h.owners.alice, action)).pause, "session_unavailable");
  h.hooks.identities = null;
  const result = await h.execute(h.owners.alice, action);
  assert.deepEqual([result.state, result.counts.revoked, h.calls.end.length], ["finished", 4, 4]);
});

test("Stop ends it after the current license, and it cannot be started again", async t => {
  const h = await harness(t, { licenses: Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`d${i}`, { checkinDays: 300 - i }])) });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  h.hooks.end = async id => { h.fleet.get(id).lease = null; if (id === "d1") await h.service.stop(h.owners.alice, action); };
  const result = await h.execute(h.owners.alice, action);
  assert.deepEqual([result.state, result.reason, h.calls.end, result.counts.queued], ["stopped", "stopped_by_owner", ["d0", "d1"], 3]);
  assert.equal((await h.execute(h.owners.alice, action)).counts.queued, 3);
  const before = await h.prepare(h.owners.alice, done.reviewId, { licenseIds: ["d3"] });
  await h.make({ leaseRevoke: false }).stop(h.owners.alice, before);
  await h.execute(h.owners.alice, before);
  assert.equal(h.calls.end.length, 2, "stopped before it began, even with the switch off");
});

test("two runners, a lost approval, a switch turned off and an old approval all send nothing more", async t => {
  const h = await harness(t, { licenses: Object.fromEntries(Array.from({ length: 3 }, (_, i) => [`d${i}`, { checkinDays: 300 - i }])) });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  let inner;
  h.hooks.end = async id => { h.fleet.get(id).lease = null; inner ??= await h.service.runStep(h.owners.alice, action, { assertCurrent: async () => {} }); };
  const result = await h.execute(h.owners.alice, action);
  assert.deepEqual([inner.done, result.counts.revoked, h.calls.end.length], [false, 3, 3]);
  const h2 = await harness(t, { licenses: { a: {}, b: {} } });
  const done2 = await h2.review(h2.owners.alice);
  const action2 = await h2.prepare(h2.owners.alice, done2.reviewId);
  await assert.rejects(h2.service.runStep(h2.owners.alice, action2, { assertCurrent: async () => { throw Object.assign(new Error("no"), { code: "AGENT_ACTION_CHANGED" }); } }), { code: "AGENT_ACTION_CHANGED" });
  for (const off of [{ leaseRevoke: false }, { writes: false }, { leaseReview: false }]) await assert.rejects(h2.make(off).runStep(h2.owners.alice, action2, { assertCurrent: async () => {} }), { status: 503 });
  h2.hooks.writable = false;
  await assert.rejects(h2.service.runStep(h2.owners.alice, action2, { assertCurrent: async () => {} }), { code: "AGENT_LEASE_REVOKE_DISABLED" });
  h2.hooks.writable = true;
  h2.clock.ms += 13 * 3600_000;
  assert.equal((await h2.execute(h2.owners.alice, action2)).reason, "approval_window_ended");
  assert.equal(h2.calls.end.length, 0);
});

test("an unreadable License Pass list, claim source or earlier attempt holds instead of releasing", async t => {
  const h = await harness(t, { licenses: { a: {} } });
  h.hooks.passes = async () => { throw new Error("db"); };
  assert.equal(held(await h.review(h.owners.alice), "license_pass_status_unknown"), 1);
  h.hooks.passes = null; h.hooks.claims = async () => { throw new Error("ccv"); };
  assert.equal(held(await h.review(h.owners.alice), "claim_status_unknown"), 1);
  h.hooks.claims = null;
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  await h.db.prepare("DROP TABLE grok_stale_revoke_attempts").run();
  assert.equal((await h.execute(h.owners.alice, action)).reasons[0].reason, "prior_attempt_unknown");
  assert.equal(h.calls.end.length, 0);
});

test("five thousand licenses: the whole account is surveyed once and only candidates are read", async t => {
  const h = await harness(t);
  for (let i = 0; i < 5000; i += 1) h.add(`lic-${String(i).padStart(4, "0")}`, i % 5 === 0 ? {} : { uptime7d: 0.9, earned30d: 50, lifetime: 500, checkinDays: 0, rows: "active" });
  const result = await h.review(h.owners.alice);
  assert.deepEqual([result.state, result.toCheck, result.eligible], ["complete", 1000, 1000]);
  assert.equal(h.calls.survey, 1);
  assert.ok(h.calls.history.length <= 1000 + 6);
  const action = await h.prepare(h.owners.alice, result.reviewId);
  assert.equal(action.payload.count, 1000);
  await h.service.assertList(action);
});

test("reviews are limited per hour, and an abandoned one is never readable", async t => {
  const h = await harness(t, { licenses: { a: {} } });
  for (let i = 0; i < 12; i += 1) await h.service.survey(h.owners.alice, {});
  await assert.rejects(h.service.survey(h.owners.alice, {}), { code: "AGENT_REVIEW_LIMIT" });
  await h.service.survey(h.owners.bruno, {});
  await h.db.prepare("UPDATE agent_lease_reviews SET state = 'failed', reason = 'incomplete'").run();
  const [{ id }] = (await h.db.prepare("SELECT id FROM agent_lease_reviews WHERE account_id = ?").bind(h.owners.alice.accountId).all()).results;
  await assert.rejects(h.service.reviewCard(h.owners.alice, id), { code: "AGENT_REVIEW_NOT_FOUND" });
});

test("two approved lists that share a license end its lease once, even when they run at the same moment", async t => {
  const h = await harness(t, { licenses: { a: { checkinDays: 300 }, b: { checkinDays: 200 } } });
  const done = await h.review(h.owners.alice);
  const one = await h.prepare(h.owners.alice, done.reviewId), two = await h.prepare(h.owners.alice, done.reviewId, { licenseIds: ["a"] });
  // The second list has read the lease and is about to send when the first finishes ending it.
  let raced = false;
  const racing = async () => { if (raced) return; raced = true; await h.execute(h.owners.alice, one); };
  const result = await h.execute(h.owners.alice, two, { assertCurrent: racing });
  assert.deepEqual(h.calls.end.filter(id => id === "a"), ["a"]);
  assert.deepEqual([result.counts.skipped, result.reasons[0].reason], [1, "prior_attempt_unresolved"]);
});

test("two rules started together never mix, and the loser is told the rule is fixed", async t => {
  const h = await harness(t, { licenses: { silent: {}, online_unpaid: { uptime7d: 0.9, checkinDays: 0, rows: "active" } } });
  const { reviewId } = await h.service.survey(h.owners.alice, {});
  const results = await Promise.allSettled([h.service.advance(h.owners.alice, { reviewId, definition: "all_three" }), h.service.advance(h.owners.alice, { reviewId, definition: "rewards_only" })]);
  const card = await h.service.reviewCard(h.owners.alice, reviewId);
  assert.equal(card.toCheck, (await h.service.reviewItems(h.owners.alice, reviewId)).items.length);
  assert.equal(card.criteria.definition === "all_three" ? card.toCheck : card.toCheck - 1, 1);
  assert.ok(results.some(result => result.status === "fulfilled"));
});

test("an excluded group protects a license however many groups it has, and unread groups refuse the filter", async t => {
  const many = [...Array.from({ length: 12 }, (_, i) => `g${i}`), "Keep"];
  const h = await harness(t, { licenses: { many: { groups: many }, plain: {} } });
  const done = await h.review(h.owners.alice, { definition: "all_three", excludeGroups: ["Keep"] });
  assert.deepEqual((await h.service.reviewItems(h.owners.alice, done.reviewId)).items.map(item => item.licenseId), ["plain"]);
  h.hooks.groupsComplete = false;
  const { reviewId } = await h.service.survey(h.owners.alice, {});
  await assert.rejects(h.service.advance(h.owners.alice, { reviewId, definition: "all_three", excludeGroups: ["Keep"] }), { code: "AGENT_GROUPS_UNAVAILABLE" });
  assert.equal((await h.run(h.owners.alice, reviewId)).state, "complete", "without a group filter it can still be checked");
});

test("a pause is never longer than ten minutes, and a 429 on the end itself leaves the license for later", async t => {
  const h = await harness(t, { licenses: { a: { checkinDays: 300 }, b: { checkinDays: 200 } } });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  h.hooks.end = () => { throw Object.assign(throttled(), { retryAfterMs: 9e12 }); };
  const paused = await h.execute(h.owners.alice, action);
  assert.deepEqual([paused.pause, paused.retryAfterMs, paused.counts.queued, paused.done], ["rate_limited", 600_000, 2, false]);
  h.hooks.end = null; h.clock.ms += 600_001;
  const result = await h.execute(h.owners.alice, action);
  assert.deepEqual([result.state, result.counts.revoked], ["finished", 2]);
});

test("a stopped list still reads back a row a crash left behind, and an old unconfirmed end is settled once the lease is another", async t => {
  const h = await harness(t, { licenses: { a: { checkinDays: 300 } } });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  const crashing = createLeaseReview({ config: { leaseReview: true, leaseRevoke: true, writes: true }, store: { ...h.store, settleAttempt: async () => { throw new Error("process died"); } }, provider: h.provider, refKey: Buffer.alloc(32, 7), now: () => h.clock.ms, sleep: async ms => { h.clock.ms += ms; } });
  await assert.rejects(crashing.runStep(h.owners.alice, action, { assertCurrent: async () => {} }));
  await h.service.stop(h.owners.alice, action);
  assert.equal(await h.service.idle(h.owners.alice, action), false);
  h.clock.ms += 100_000;
  const result = await h.execute(h.owners.alice, action);
  assert.deepEqual([result.state, result.counts.revoked], ["stopped", 1]);
  // The same license, leased again later, with an old unconfirmed attempt on its earlier lease.
  await h.db.prepare("UPDATE agent_lease_attempts SET state = 'unconfirmed'").run();
  Object.assign(h.fleet.get("a"), { lease: "lease-later" });
  h.hooks.end = null;
  const later = await h.review(h.owners.alice);
  const again = await h.prepare(h.owners.alice, later.reviewId);
  assert.equal((await h.execute(h.owners.alice, again)).counts.revoked, 1);
  assert.equal((await h.store.attemptCounts({ actionId: action.id })).revoked, 1);
});

test("a live row without a check-in field is unreadable, never “never checked in”", async t => {
  const h = await harness(t, { licenses: { a: {} } });
  const row = h.provider.row;
  h.service = createLeaseReview({ config: { leaseReview: true, leaseRevoke: true, writes: true }, store: h.store, provider: { ...h.provider, row: async (...args) => { const { validationLastSuccessAt: _gone, ...rest } = await row(...args); return rest; } }, refKey: Buffer.alloc(32, 7), now: () => h.clock.ms, sleep: async ms => { h.clock.ms += ms; } });
  assert.equal(held(await h.review(h.owners.alice), "checkin_unreadable"), 1);
});

test("a looser rule is named on the approval, with how many listed licenses checked in recently", async t => {
  const h = await harness(t, { licenses: { silent: {}, present: { checkinDays: 2 } } });
  const strict = await h.review(h.owners.alice);
  assert.deepEqual([(await h.service.batchCard(h.owners.alice, await h.prepare(h.owners.alice, strict.reviewId))).caution], [null]);
  const loose = await h.review(h.owners.alice, { definition: "either" });
  const card = await h.service.batchCard(h.owners.alice, await h.prepare(h.owners.alice, loose.reviewId));
  assert.deepEqual([card.count, card.checkedInRecently], [2, 1]);
  assert.match(card.caution, /One of the two is enough/);
});

/** A Grok batch whose dispatch claim can be taken for one license. */
async function grokPath(h, owner) {
  const grok = createD1GrokStaleRevokeStore({ db: h.db }), at = () => iso(h.clock.ms);
  let n = 0;
  await grok.claimBatch({ tokenDigest: "b".repeat(64), tenantId: owner.accountId, setDigest: "c".repeat(64), licenseCount: 1, at: at() });
  return { claim: (licenseId, state = "dispatching") => grok.recordAttempt({ attemptId: `grok-${n += 1}`, tokenDigest: "b".repeat(64), tenantId: owner.accountId, licenseId, leaseRef: `lr_${String(n).padStart(16, "0")}`, state, reason: null, at: at() }),
    settle: state => grok.finishAttempt({ attemptId: `grok-${n}`, state, reason: null, at: at() }) };
}

test("the Grok path and the agent never both send an end for one license, whichever claims first", async t => {
  // Grok claims, and even finishes, after the agent has rechecked and is about to send.
  for (const settled of [null, "unconfirmed", "revoked"]) {
    const h = await harness(t, { licenses: { a: {} } });
    const done = await h.review(h.owners.alice);
    const action = await h.prepare(h.owners.alice, done.reviewId);
    const grok = await grokPath(h, h.owners.alice);
    const result = await h.execute(h.owners.alice, action, { assertCurrent: async () => { if (await grok.claim("a") && settled) await grok.settle(settled); } });
    assert.deepEqual([h.calls.end.length, result.counts.skipped, result.reasons[0].reason], [0, 1, "prior_attempt_unresolved"], String(settled));
  }
  // The agent holds or has just ended it: Grok cannot claim. Another owner's license is unaffected.
  const h = await harness(t, { licenses: { a: {}, b: { checkinDays: 400 } } });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId, { licenseIds: ["a"] });
  const grok = await grokPath(h, h.owners.alice);
  let during;
  h.hooks.end = async id => { during = await grok.claim(id); h.fleet.get(id).lease = null; };
  await h.execute(h.owners.alice, action);
  assert.equal(during, false, "while the agent is ending it");
  assert.equal(await grok.claim("a"), false, "just after the agent ended it");
  assert.equal(await grok.claim("a", "skipped"), true, "a row that sends nothing is always recorded");
  assert.equal(await grok.claim("b"), true, "a license the agent never touched");
  await h.db.prepare("UPDATE agent_lease_attempts SET state = 'unconfirmed'").run();
  assert.equal(await grok.claim("a"), false, "an unconfirmed agent end stays blocked");
  h.clock.ms += 30 * DAY;
  assert.equal(await grok.claim("a"), false);
  await h.db.prepare("UPDATE agent_lease_attempts SET state = 'revoked'").run();
  assert.equal(await grok.claim("a"), true, "a lease made long after a finished end is a new one");
});

test("without the agent's ledger the Grok path cannot dispatch", async t => {
  const h = await harness(t);
  const grok = await grokPath(h, h.owners.alice);
  await h.db.prepare("DROP TABLE agent_lease_attempts").run();
  await assert.rejects(grok.claim("a"));
});

test("an end whose answer is unclear stays unresolved, so no other list can send it again", async t => {
  for (const code of ["PROVIDER_TIMEOUT", "PROVIDER_HTTP_504", "PROVIDER_HTTP_503", "PROVIDER_HTTP_502", "PROVIDER_HTTP_500", "PROVIDER_HTTP_409", "PROVIDER_HTTP_408", "PROVIDER_NETWORK_ERROR", "PROVIDER_UNEXPECTED_STATUS", undefined]) {
    const h = await harness(t, { licenses: { a: {} } });
    const done = await h.review(h.owners.alice);
    const one = await h.prepare(h.owners.alice, done.reviewId), two = await h.prepare(h.owners.alice, done.reviewId);
    h.hooks.end = () => { throw Object.assign(new Error("unclear"), { code, status: 502 }); };
    const first = await h.execute(h.owners.alice, one);
    assert.deepEqual([first.counts.unconfirmed, first.reasons[0].reason], [1, "outcome_unclear"], String(code));
    h.hooks.end = null;
    const second = await h.execute(h.owners.alice, two);
    assert.deepEqual([second.counts.skipped, h.calls.end.length], [1, 1], String(code));
    assert.equal(await (await grokPath(h, h.owners.alice)).claim("a"), false, "nor can the Grok path");
  }
});

test("an end refused outright is a failure; one refused for a lost session waits", async t => {
  const h = await harness(t, { licenses: { a: {} } });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  h.hooks.end = () => { throw Object.assign(new Error("401"), { code: "PROVIDER_HTTP_401", status: 401 }); };
  const paused = await h.execute(h.owners.alice, action);
  assert.deepEqual([paused.pause, paused.counts.queued, paused.done], ["session_unavailable", 1, false]);
  h.hooks.end = null;
  assert.equal((await h.execute(h.owners.alice, action)).counts.revoked, 1);
});

/** A live session row for an owner, as the sign-in store writes one. */
async function liveSession(h, owner, id = "s".repeat(43)) {
  const { accountId, subjectId } = owner;
  const wallet = (await h.db.prepare("SELECT wallet_address FROM accounts WHERE id = ?").bind(accountId).first()).wallet_address;
  const columns = (await h.db.prepare("SELECT name, type, \"notnull\" AS required, dflt_value FROM pragma_table_info('sessions')").all()).results;
  const known = { id: id, account_id: accountId, unetwork_subject: subjectId, wallet_address: wallet, expires_at: h.clock.ms + DAY, access_expires_at: h.clock.ms + DAY };
  const names = columns.filter(column => Object.hasOwn(known, column.name) || Number(column.required) && column.dflt_value === null).map(column => column.name);
  const organization = (await h.db.prepare("SELECT id FROM organizations LIMIT 1").first())?.id ?? null;
  const value = name => known[name] ?? (name === "organization_id" ? organization : columns.find(column => column.name === name).type === "INTEGER" ? h.clock.ms : name === "origin" ? "https://manage.unetworknodes.io" : "sealed");
  await h.db.prepare("PRAGMA foreign_keys = OFF").run();
  await h.db.prepare(`INSERT INTO sessions (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).bind(...names.map(value)).run();
  return id;
}

test("signing out during a step stops the next end, on this instance or another", async t => {
  const h = await harness(t, { licenses: { a: { checkinDays: 300 }, b: { checkinDays: 200 } } });
  const id = await liveSession(h, h.owners.alice);
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  h.hooks.sessionProof = () => ({ id });
  h.hooks.end = async id => { h.fleet.get(id).lease = null; await h.db.prepare("DELETE FROM sessions").run(); };
  const elsewhere = await h.service.runStep(h.owners.alice, action, { assertCurrent: async () => {} });
  assert.deepEqual([h.calls.end, elsewhere.counts.revoked, elsewhere.counts.queued, elsewhere.done], [["a"], 1, 1, false], "signed out on another instance");
  h.hooks.sessionProof = () => { throw Object.assign(new Error("out"), { code: "PROVIDER_SESSION_UNAVAILABLE", status: 503 }); };
  const here = await h.service.runStep(h.owners.alice, action, { assertCurrent: async () => {} });
  assert.deepEqual([h.calls.end.length, here.counts.queued, here.done], [1, 1, false], "signed out on this one");
});

test("a session or owner that changed between the recheck and the end sends nothing", async t => {
  const changes = {
    "signed out": h => h.db.prepare("DELETE FROM sessions").run(),
    "session replaced by a new sign-in": async h => { await h.db.prepare("DELETE FROM sessions").run(); await liveSession(h, h.owners.alice, "n".repeat(43)); },
    "session expired": h => h.db.prepare("UPDATE sessions SET expires_at = ?").bind(h.clock.ms - 1).run(),
    "provider access expired": h => h.db.prepare("UPDATE sessions SET access_expires_at = ?").bind(h.clock.ms - 1).run(),
    "session handed to another account": h => h.db.prepare("UPDATE sessions SET account_id = ?").bind(h.owners.bruno.accountId).run(),
    "account's uNetwork owner changed": h => h.db.prepare("UPDATE accounts SET unetwork_subject = 'someone-else' WHERE id = ?").bind(h.owners.alice.accountId).run(),
    "account's wallet changed": h => h.db.prepare("UPDATE accounts SET wallet_address = ? WHERE id = ?").bind(`0x${"9".repeat(40)}`, h.owners.alice.accountId).run(),
  };
  for (const [name, change] of Object.entries(changes)) {
    const h = await harness(t, { licenses: { a: {} } });
    const id = await liveSession(h, h.owners.alice);
    const done = await h.review(h.owners.alice);
    const action = await h.prepare(h.owners.alice, done.reviewId);
    h.hooks.sessionProof = () => ({ id });
    // The last thing to run before the claim: the recheck has already passed.
    const result = await h.service.runStep(h.owners.alice, action, { assertCurrent: async () => { await change(h); } });
    assert.deepEqual([h.calls.end.length, result.counts.queued, result.done], [0, 1, false], name);
  }
  // The same list, with the session intact, does send.
  const h = await harness(t, { licenses: { a: {} } });
  const id = await liveSession(h, h.owners.alice);
  const action = await h.prepare(h.owners.alice, (await h.review(h.owners.alice)).reviewId);
  h.hooks.sessionProof = () => ({ id });
  assert.equal((await h.execute(h.owners.alice, action)).counts.revoked, 1);
});

test("a lease reference is the same before, during and after a storage key rotation", async () => {
  const { leaseRefKey } = await import("./agent/lease-store.mjs");
  const { createStorageKeyring } = await import("./storage/cloudflare-crypto.mjs");
  const oldKey = "1a".repeat(32), newKey = "2b".repeat(32);
  const alone = leaseRefKey(createStorageKeyring({ next: newKey })), rotating = leaseRefKey(createStorageKeyring({ current: oldKey, next: newKey }));
  assert.deepEqual(alone, rotating);
  assert.deepEqual(alone, leaseRefKey(newKey));
  assert.notDeepEqual(alone, leaseRefKey(oldKey));
  for (const bad of [undefined, null, {}, "", "short"]) assert.throws(() => leaseRefKey(bad), /STORAGE_KEY_INVALID/);
});

/** Time passes while a call is open, for overlapping calls at once, as it does in production. */
function slowly(h, ms) {
  let started = null;
  return async () => { const at = started = started !== null && h.clock.ms - started < ms ? started : h.clock.ms; await new Promise(resolve => setImmediate(resolve)); h.clock.ms = Math.max(h.clock.ms, at + ms); };
}

test("however slow uNetwork is, a check step ends inside the limit, keeps what it finished, and the review completes", async t => {
  for (const [name, read, claim] of [["reads at 3 seconds", 3_000, 0], ["reads at their 8-second timeout", 8_000, 0], ["slow claims and slow reads", 7_900, 15_000]]) {
    const h = await harness(t, { licenses: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`d${String(i).padStart(2, "0")}`, {}])) });
    const { reviewId } = await h.service.survey(h.owners.alice, {});
    h.hooks.history = h.hooks.lease = h.hooks.identities = slowly(h, read);
    if (claim) h.hooks.claims = async ids => { h.clock.ms += claim; return new Map(ids.map(id => [id, "none"])); };
    let checked = 0, idle = 0, result;
    for (let step = 0; step < 200; step += 1) {
      const at = h.clock.ms;
      result = await h.service.advance(h.owners.alice, { reviewId, definition: "all_three" });
      assert.ok(h.clock.ms - at < 55_000, `${name}: a step took ${h.clock.ms - at} ms`);
      idle = result.checked > checked ? 0 : idle + 1;
      assert.ok(idle < 3, `${name}: steps keep making progress`);
      checked = result.checked;
      if (result.state !== "checking") break;
    }
    assert.deepEqual([result.state, result.eligible], ["complete", 40], name);
  }
});

test("a run step with slow claims and reads ends inside the limit and still ends every lease once", async t => {
  const h = await harness(t, { licenses: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`d${i}`, { checkinDays: 300 - i }])) });
  const done = await h.review(h.owners.alice);
  const action = await h.prepare(h.owners.alice, done.reviewId);
  h.hooks.history = h.hooks.lease = h.hooks.identities = slowly(h, 7_900);
  h.hooks.claims = async ids => { h.clock.ms += 15_000; return new Map(ids.map(id => [id, "none"])); };
  h.hooks.end = async id => { h.clock.ms += 7_900; h.fleet.get(id).lease = null; };
  let result;
  for (let step = 0; step < 60; step += 1) {
    const at = h.clock.ms;
    result = await h.service.runStep(h.owners.alice, action, { assertCurrent: async () => {} });
    assert.ok(h.clock.ms - at < 55_000, `a step took ${h.clock.ms - at} ms`);
    if (result.done) break;
  }
  assert.deepEqual([result.state, result.counts.revoked, h.calls.end.length], ["finished", 6, 6]);
});
