/**
 * Inactive-license reviews and approved lease revokes for the NodeHub agent.
 *
 *   survey   two account-wide reads that already exist; counts per definition
 *   check    per-license proof for the survivors only, in short resumable steps
 *   prepare  a frozen list, bound by digest to each license's current lease
 *   run      one approved list, one license at a time, rechecked live before each end
 *
 * The model chooses the rule and when to start. It never supplies evidence, a
 * lease, a claim status or a list that this module did not itself establish.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { leaseRefFor } from "../grok-stale-lease-report.mjs";
import { getLeaseWriteCommand } from "../lease-actions.mjs";
import { ProviderError } from "../provider-http.mjs";
import { clip, parseInput, take } from "./reads.mjs";
import { DAY_MS, DEFINITIONS, HOLDS, WINDOW_DAYS, claimHold, earlyHold, instant, judge, leaseHold, provenHistory, reviewWindow, summarizeHistory, surveySignals } from "./lease-rules.mjs";

const REVIEW_ID = /^[A-Za-z0-9_-]{32}$/;
const REVIEWS_PER_HOUR = 12;
const REVIEW_KEEP_MS = 90 * DAY_MS;
/** A report older than this is not a basis for a revoke. */
export const REVIEW_FRESH_MS = 24 * 3600_000;
export const REVOKE_MAX = 1000;
/** An approved list that has not finished by then stops; the rest needs a new approval. */
const RUN_MAX_MS = 12 * 3600_000;
const CHUNK = 20, WORKERS = 3, READ_GAP_MS = 100, STEP_MS = 18_000, LOCK_MS = 90_000;
/**
 * No license is started after this point in a step. One license costs at most
 * three 8-second calls in a row, so a step ends well inside the caller's 55-second
 * and the function's 60-second limits, however slow uNetwork is.
 */
const START_MS = 26_000;
const END_GAP_MS = 1_000, READ_TIMEOUT_MS = 8_000, END_TIMEOUT_MS = 8_000;
const CONTROLS = 6, BREAKER = 2, CLAIM_BATCH = 10, CLAIM_FRESH_MS = 60_000;
const MAX_LICENSES = 20_000;
/** A provider may ask for a pause, not for years of one. */
const PAUSE_MAX_MS = 10 * 60_000;
const pauseMs = value => Math.min(PAUSE_MAX_MS, Math.max(1000, Number(value) || 0));
const READ = Object.freeze({ captureRetryAfter: true, timeoutMs: READ_TIMEOUT_MS });
const fail = (code, status = 400, field) => Object.assign(new ProviderError(code, status), field ? { field } : {});
const sha256 = value => createHash("sha256").update(value).digest("hex");
/** Answers that prove the end was turned away. Anything else may still complete. */
const REFUSED = /^PROVIDER_HTTP_(400|403|404|422)$/;
const signedOut = error => error?.code === "PROVIDER_HTTP_401";
const limited = error => error?.status === 429 || error?.code === "PROVIDER_HTTP_429";
const iso = ms => ms === null || ms === undefined ? null : new Date(ms).toISOString();
export const setDigest = items => sha256(items.map(item => `${item.licenseId}:${item.leaseRef}`).join("\n"));
export const revokePhrase = count => `REVOKE ${count} LEASE${count === 1 ? "" : "S"}`;

class Pause extends Error { constructor(reason, retryAfterMs = 0) { super(reason); this.reason = reason; this.retryAfterMs = retryAfterMs; } }

export function createLeaseReview({ config, store, provider, refKey, audit = () => {}, now = () => Date.now(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), readGapMs = READ_GAP_MS, endGapMs = END_GAP_MS, stepMs = STEP_MS, startMs = START_MS }) {
  const scopeOf = principal => ({ accountId: principal.accountId, subjectId: principal.subjectId });
  const require = () => { if (!config.leaseReview || !store || !provider) throw fail("AGENT_LEASE_REVIEW_UNAVAILABLE", 503); };
  const requireRevokes = () => { require(); if (!config.writes || !config.leaseRevoke) throw fail("AGENT_LEASE_REVOKE_DISABLED", 503); };
  async function requireReview(principal, id) {
    require();
    if (!REVIEW_ID.test(id ?? "")) throw fail("AGENT_REVIEW_NOT_FOUND", 404);
    const review = await store.getReview({ id, ...scopeOf(principal) });
    if (!review || review.state === "failed" && review.reason === "incomplete") throw fail("AGENT_REVIEW_NOT_FOUND", 404);
    return review;
  }

  /** Spaces every provider read in one step, and stops all of them at the first 429 or lost session. */
  function pacer() {
    let next = 0, stopped = null;
    return async read => {
      if (stopped) throw stopped;
      const at = now(), wait = Math.max(0, next - at);
      next = Math.max(at, next) + readGapMs;
      if (wait > 0) await sleep(wait);
      if (stopped) throw stopped;
      try { return await read(); }
      catch (error) {
        if (limited(error)) stopped = new Pause("rate_limited", pauseMs(error.retryAfterMs));
        else if (error?.status === 401) stopped = new Pause("session_unavailable");
        throw stopped ?? error;
      }
    };
  }

  // --- Survey ---------------------------------------------------------------
  async function survey(principal, input) {
    require();
    const { windowDays } = parseInput({ windowDays: take.oneOf(WINDOW_DAYS, 90) }, input);
    const scope = scopeOf(principal), asOf = now();
    if (await store.countReviews({ accountId: scope.accountId, since: asOf - 3600_000 }) >= REVIEWS_PER_HOUR) throw fail("AGENT_REVIEW_LIMIT", 429);
    await store.pruneReviews({ accountId: scope.accountId, before: asOf - REVIEW_KEEP_MS });
    const { performance, inventory, groupsComplete } = await provider.survey(principal);
    if (performance.length > MAX_LICENSES) throw fail("AGENT_LEASE_REVIEW_UNAVAILABLE", 503);
    const win = reviewWindow(asOf, windowDays);
    const saved = new Map(inventory.rows.map(row => [row.id, row]));
    const rows = performance.map(row => {
      const listed = saved.get(row.licenseId) ?? null, checkin = instant(listed?.validationLastSuccessAt), from = instant(listed?.leaseFrom).ms;
      return { licenseId: row.licenseId, name: row.alias ?? listed?.alias ?? null, leased: row.leased, bound: row.bound, flagged: row.flagged, groups: (row.groups ?? []).map(group => group.name).filter(Boolean),
        uptime7d: row.uptime7d, earned30dMicros: String(row.ups30dMicros), lifetimeMicros: String(row.upsAllMicros), checkinMs: checkin.ms, checkinInvalid: checkin.invalid, listed: listed !== null, leaseFromMs: from };
    });
    const leased = rows.filter(row => row.leased);
    const candidates = [];
    const definitions = Object.fromEntries(Object.keys(DEFINITIONS).map(id => [id, { meaning: DEFINITIONS[id].label, atMost: 0, unclaimed: 0, checkedInRecently: 0 }]));
    for (const row of leased) {
      const signals = surveySignals(row, win);
      const young = row.leaseFromMs !== null && row.leaseFromMs > win.cutoffMs;
      let any = false;
      for (const [id, { test }] of Object.entries(DEFINITIONS)) {
        if (young || !test(signals)) continue;
        any = true;
        definitions[id].atMost += 1;
        if (!row.bound) definitions[id].unclaimed += 1;
        if (row.checkinMs !== null && row.checkinMs >= win.cutoffMs) definitions[id].checkedInRecently += 1;
      }
      if (any) candidates.push({ licenseId: row.licenseId, evidence: { name: clip(row.name, 120), bound: row.bound, flagged: row.flagged, groups: row.groups, signals, checkinMs: row.checkinMs, checkinInvalid: row.checkinInvalid, lifetimeMicros: row.lifetimeMicros, leaseFromMs: row.leaseFromMs } });
    }
    // Licenses that certainly earned before the last 30 days: they show how far back uNetwork answers.
    const controls = leased.filter(row => (row.uptime7d ?? 0) > 0)
      .map(row => ({ licenseId: row.licenseId, earlier: BigInt(row.lifetimeMicros) - BigInt(row.earned30dMicros) })).filter(row => row.earlier > 0n)
      .sort((a, b) => (a.earlier < b.earlier ? 1 : a.earlier > b.earlier ? -1 : 0)).slice(0, CONTROLS).map(row => row.licenseId);
    const groupCounts = new Map();
    for (const item of candidates) for (const name of item.evidence.groups) groupCounts.set(name, (groupCounts.get(name) ?? 0) + 1);
    const id = randomBytes(24).toString("base64url");
    const detail = { totalLicenses: rows.length, leased: leased.length, notListed: leased.filter(row => !row.listed).length, inventoryAsOf: inventory.asOf ?? null, definitions, controls, groups: [...groupCounts].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([name, licenses]) => ({ name, licenses })), groupsComplete: groupsComplete === true, criteria: null, history: null };
    await store.createReview({ id, ...scope, sessionId: principal.sessionId, asOf, windowDays, detail, items: candidates });
    audit("agent_lease_review", scope.accountId, { state: "surveyed", quantity: candidates.length });
    return {
      reviewId: id, windowDays, totalLicenses: detail.totalLicenses, leased: detail.leased, checkInsAsOf: detail.inventoryAsOf,
      definitions: Object.entries(definitions).map(([definition, value]) => ({ definition, ...value })), groups: detail.groups.slice(0, 15), groupsComplete: detail.groupsComplete,
      note: "These are upper limits from account-wide totals (last 7 days of uptime, last 30 days of rewards, last check-in). Nothing is proven for the whole window until check_inactive_licenses has read each license's own history. Leases known to be younger than the window are already left out.",
      ask: "If the owner did not clearly say which definition they mean, ask them with these numbers before checking. “0 uptime or rewards” is ambiguous: it can mean both are zero or either is zero.",
    };
  }

  // --- Check ----------------------------------------------------------------
  function parseCriteria(input) {
    return parseInput({ reviewId: take.text(64), definition: take.oneOf(Object.keys(DEFINITIONS)), unclaimed: take.oneOf(["include", "exclude", "only"], "include"), onlyGroups: names, excludeGroups: names }, input);
  }
  const names = (value, field) => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > 20 || value.some(name => typeof name !== "string" || !name || name.length > 120)) throw fail("AGENT_INPUT_INVALID", 400, field);
    return [...new Set(value)].sort();
  };
  const sameCriteria = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  async function begin(principal, review, criteria, lockId) {
    // A license whose groups could not be read must not slip past a group the owner excluded.
    if (!review.detail.groupsComplete && (criteria.onlyGroups.length || criteria.excludeGroups.length)) throw fail("AGENT_GROUPS_UNAVAILABLE", 503);
    const items = await store.surveyItems({ id: review.id });
    const known = new Set(items.flatMap(item => item.evidence.groups));
    for (const field of ["onlyGroups", "excludeGroups"]) if (criteria[field].some(name => !known.has(name))) throw fail("AGENT_INPUT_INVALID", 400, field);
    const { test } = DEFINITIONS[criteria.definition];
    const selected = items.filter(({ evidence }) => test(evidence.signals)
      && (criteria.unclaimed === "include" || evidence.bound === (criteria.unclaimed === "exclude"))
      && (criteria.onlyGroups.length === 0 || evidence.groups.some(name => criteria.onlyGroups.includes(name)))
      && !evidence.groups.some(name => criteria.excludeGroups.includes(name))).map(item => item.licenseId);
    const detail = { ...review.detail, criteria, toCheck: selected.length };
    if (!await store.startChecking({ id: review.id, ...scopeOf(principal), lockId, detail, selected })) throw fail("AGENT_REVIEW_RULE_FIXED", 409);
    audit("agent_lease_review", principal.accountId, { state: "checking", quantity: selected.length });
    return requireReview(principal, review.id);
  }

  /** One bounded step. Safe to repeat: progress is saved, and only one stepper holds the lock. */
  async function advance(principal, input) {
    const { reviewId, ...criteria } = parseCriteria(input);
    if (!criteria.definition) throw fail("AGENT_INPUT_INVALID", 400, "definition");
    let review = await requireReview(principal, reviewId);
    // A finished or running review keeps its own rule. A different rule is a new review.
    if (review.detail.criteria && !sameCriteria(review.detail.criteria, criteria)) throw fail("AGENT_REVIEW_RULE_FIXED", 409);
    if (!["surveyed", "checking"].includes(review.state)) return progress(review);
    const lockId = randomUUID();
    if (!await store.acquireReview({ id: review.id, ...scopeOf(principal), lockId, lockMs: LOCK_MS })) return progress(review, { retryAfterMs: Math.max(1500, review.retryAt - now()) });
    let retryAt = 0;
    try {
      review = await requireReview(principal, review.id);
      if (review.state === "surveyed") review = await begin(principal, review, criteria, lockId);
      if (!sameCriteria(review.detail.criteria, criteria)) throw fail("AGENT_REVIEW_RULE_FIXED", 409);
      if (review.state !== "checking") return progress(review);
      const outcome = await checkStep(principal, review, lockId);
      retryAt = outcome.retryAt;
      return progress(await requireReview(principal, review.id), outcome);
    } finally { await store.releaseReview({ id: review.id, lockId, retryAt }); }
  }

  async function checkStep(principal, review, lockId) {
    const startedAt = now(), paced = pacer(), win = reviewWindow(review.asOf, review.windowDays);
    const save = (state, reason, detail) => store.saveReview({ id: review.id, lockId, state, reason, detail });
    const pauseOf = error => {
      if (!(error instanceof Pause)) throw error;
      return error.reason === "rate_limited" ? { retryAt: now() + error.retryAfterMs, retryAfterMs: error.retryAfterMs, pause: "rate_limited" } : { retryAt: 0, retryAfterMs: 0, pause: error.reason };
    };
    let detail = review.detail, membership;
    try { membership = await paced(() => provider.identities(principal, READ)); } catch (error) { return pauseOf(error); }
    if (detail.history === null) {
      // Prove the window on licenses known to have been active before trusting any silence.
      const results = [];
      let next = 0, stopped = null;
      await Promise.all(Array.from({ length: WORKERS }, async () => {
        while (!stopped && next < detail.controls.length) {
          const licenseId = detail.controls[next++];
          try { results.push({ history: summarizeHistory(await paced(() => provider.history(principal, { licenseId, since: win.since, until: win.until, membership }, READ)), win) }); }
          catch (error) { if (error instanceof Pause) stopped ??= error; else results.push({ history: null }); }
        }
      }));
      if (stopped) return pauseOf(stopped);
      detail = { ...detail, history: provenHistory(results, win) };
      if (!detail.history.proven) {
        await save("failed", detail.history.reason, detail);
        audit("agent_lease_review", principal.accountId, { state: "failed", reason: detail.history.reason });
        return { retryAt: 0, retryAfterMs: 0 };
      }
      await save("checking", null, detail);
    }
    let pause = null;
    while (now() - startedAt < stepMs && !pause) {
      const chunk = await store.openItems({ id: review.id, limit: CHUNK });
      if (!chunk.length) {
        await save("complete", null, { ...detail, completedAt: now() });
        audit("agent_lease_review", principal.accountId, { state: "complete", quantity: (await store.counts({ id: review.id })).eligible ?? 0 });
        break;
      }
      const ids = chunk.map(item => item.licenseId);
      const [claims, passes] = await Promise.all([provider.claims(principal, ids).catch(() => new Map()), provider.licensePassIds(principal, ids).catch(() => null)]);
      const results = [];
      let index = 0, stopped = null;
      const worker = async () => {
        while (!stopped && index < chunk.length && now() - startedAt < startMs) {
          const item = chunk[index++];
          try { results.push(await examine(principal, item, { win, paced, membership, definition: detail.criteria.definition, claim: claims.get(item.licenseId), licensePass: passes === null ? null : passes.has(item.licenseId) })); }
          catch (error) { stopped ??= error; }
        }
      };
      await Promise.all(Array.from({ length: WORKERS }, worker));
      // What was finished is kept, whatever happens to the rest of the chunk.
      await store.saveItems({ id: review.id, lockId, items: results });
      if (stopped) pause = pauseOf(stopped);
    }
    return pause ?? { retryAt: 0, retryAfterMs: 0 };
  }

  /** A row without the field says nothing about check-ins. Only an explicit null means never. */
  const liveCheckin = row => Object.hasOwn(row, "validationLastSuccessAt") ? instant(row.validationLastSuccessAt) : { ms: null, invalid: true };

  /** Reads one license, cheapest deciding read first, and stops at the first reason to hold it. */
  async function examine(principal, item, { win, paced, membership, definition, claim, licensePass }) {
    const { licenseId, evidence } = item;
    const done = (verdict, more = {}, leaseRef = null) => ({ licenseId, verdict, leaseRef, evidence: { ...evidence, ...more } });
    const early = earlyHold({ claim, licensePass, checkinInvalid: evidence.checkinInvalid });
    if (early) return done(early);
    if (!membership.some(row => row.id === licenseId)) return done("not_found");
    const guarded = async read => { try { return await paced(read); } catch (error) { if (error instanceof Pause) throw error; return undefined; } };
    const rows = await guarded(() => provider.history(principal, { licenseId, since: win.since, until: win.until, membership }, READ));
    if (!Array.isArray(rows)) return done("upstream_error");
    const history = summarizeHistory(rows, win);
    const first = judge({ definition, history, checkinMs: evidence.checkinMs, lifetimeMicros: evidence.lifetimeMicros, win });
    if (first.verdict !== "eligible") return done(first.verdict, { history });
    const lease = await guarded(() => provider.lease(principal, licenseId, READ));
    if (lease === undefined) return done("upstream_error", { history });
    const leaseFrom = iso(evidence.leaseFromMs);
    const held = leaseHold({ lease, leaseFrom, win, nowMs: now() });
    if (held.hold) return done(held.hold, { history, leaseStartMs: held.startMs, leaseEndMs: held.endMs });
    // The saved check-in can be days old. Only a license about to be called inactive is worth one more read.
    const row = await guarded(() => provider.row(principal, licenseId, READ));
    if (!row) return done("upstream_error", { history });
    const checkin = liveCheckin(row);
    if (checkin.invalid) return done("checkin_unreadable", { history });
    const final = judge({ definition, history, checkinMs: checkin.ms, lifetimeMicros: evidence.lifetimeMicros, win });
    const more = { history, proof: final.proof, checkinMs: checkin.ms, leaseStartMs: held.startMs, leaseEndMs: held.endMs };
    return final.verdict === "eligible" ? done("eligible", more, leaseRefFor(refKey, principal.accountId, lease.leaseCode)) : done(final.verdict, more);
  }

  async function progress(review, { retryAfterMs = 0, pause = null } = {}) {
    const counts = ["checking", "complete"].includes(review.state) ? await store.counts({ id: review.id }) : {};
    const open = counts.open ?? 0, total = review.detail.toCheck ?? 0;
    const held = Object.entries(counts).filter(([key]) => !["open", "eligible"].includes(key)).sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, label: HOLDS[reason] ?? reason, count }));
    return {
      reviewId: review.id, state: review.state, reason: review.reason, windowDays: review.windowDays, asOf: iso(review.asOf),
      criteria: review.detail.criteria ? { ...review.detail.criteria, meaning: DEFINITIONS[review.detail.criteria.definition].label } : null,
      totalLicenses: review.detail.totalLicenses, leased: review.detail.leased, checked: total - open, toCheck: total, eligible: counts.eligible ?? 0, held,
      history: review.detail.history, completedAt: iso(review.detail.completedAt), fresh: review.state === "complete" && now() - review.detail.completedAt <= REVIEW_FRESH_MS,
      retryAfterMs, pause, ...(review.state === "failed" ? { help: review.reason === "history_window_unproven" ? `uNetwork only returned history back to ${review.detail.history.since} (${review.detail.history.days} days) for licenses known to have been active. A ${review.windowDays}-day claim cannot be proven, so nothing was marked inactive. Offer a window it can prove.` : "There were not enough active licenses to prove how far back uNetwork’s history goes, so nothing was marked inactive." } : {}),
    };
  }

  const itemCard = item => ({
    licenseId: item.licenseId, name: item.evidence.name ?? null, verdict: item.verdict, label: item.verdict === "eligible" ? "Inactive" : HOLDS[item.verdict] ?? null, proof: item.evidence.proof ?? null,
    lastCheckIn: iso(item.evidence.checkinMs), leaseStart: iso(item.evidence.leaseStartMs ?? item.evidence.leaseFromMs), leaseEnd: iso(item.evidence.leaseEndMs), claimed: item.evidence.bound, groups: item.evidence.groups,
    daysObserved: item.evidence.history?.daysObserved ?? null, daysOnline: item.evidence.history?.positiveDays ?? null, earnedMicros: item.evidence.history?.earnedMicros ?? null,
  });

  /** For the model: totals, plus a short page of named licenses. */
  async function report(principal, input) {
    const { reviewId, verdict, after } = parseInput({ reviewId: take.text(64), verdict: take.oneOf(["eligible", ...Object.keys(HOLDS)], "eligible"), after: take.optionalId }, input);
    const review = await requireReview(principal, reviewId);
    const items = review.state === "surveyed" ? [] : await store.listItems({ id: review.id, verdict, after: after ?? "", limit: 25 });
    return { ...await progress(review), licenses: items.map(itemCard).map(({ earnedMicros: _earned, ...item }) => item), nextAfter: items.length === 25 ? items.at(-1).licenseId : null };
  }

  // --- For the browser --------------------------------------------------------
  async function reviewCard(owner, id) { return progress(await requireReview(owner, id)); }
  async function reviewItems(owner, id, after = "") {
    const review = await requireReview(owner, id);
    const items = review.state === "surveyed" ? [] : await store.listItems({ id: review.id, after, limit: 500 });
    return { items: items.filter(item => item.verdict !== null).map(itemCard), next: items.length === 500 ? items.at(-1).licenseId : null };
  }

  // --- Prepare ------------------------------------------------------------------
  /** Returns what to put in the action ledger. The caller inserts the action, then `attach` stores the list. */
  async function propose(principal, input) {
    requireRevokes();
    const { reviewId, limit, licenseIds } = parseInput({ reviewId: take.text(64), limit: take.int(1, REVOKE_MAX, REVOKE_MAX), licenseIds: ids }, input);
    const review = await requireReview(principal, reviewId);
    if (review.state !== "complete") throw fail("AGENT_REVIEW_INCOMPLETE", 409);
    if (now() - review.detail.completedAt > REVIEW_FRESH_MS) throw fail("AGENT_REVIEW_STALE", 409);
    const eligible = [];
    for (let after = "";;) {
      const page = await store.listItems({ id: review.id, verdict: "eligible", after, limit: 500 });
      eligible.push(...page);
      if (page.length < 500) break;
      after = page.at(-1).licenseId;
    }
    const byId = new Map(eligible.map(item => [item.licenseId, item]));
    if (licenseIds && licenseIds.some(id => !byId.has(id))) throw fail("AGENT_LICENSE_NOT_ELIGIBLE", 409);
    // Longest silent first: never checked in, then the oldest check-in.
    const chosen = (licenseIds ? licenseIds.map(id => byId.get(id)) : eligible).filter(item => item.leaseRef)
      .sort((a, b) => (a.evidence.checkinMs ?? 0) - (b.evidence.checkinMs ?? 0) || (a.licenseId < b.licenseId ? -1 : 1)).slice(0, limit);
    if (!chosen.length) throw fail("AGENT_LEASE_NONE_ELIGIBLE", 409);
    const items = chosen.map(item => ({ licenseId: item.licenseId, leaseRef: item.leaseRef }));
    const win = reviewWindow(now(), review.windowDays);
    const recent = chosen.filter(item => item.evidence.checkinMs !== null && item.evidence.checkinMs >= win.cutoffMs).length;
    return { payload: { reviewId: review.id, count: items.length, eligible: eligible.length, recent, setDigest: setDigest(items), windowDays: review.windowDays, definition: review.detail.criteria.definition }, items };
  }
  const ids = (value, field) => {
    if (value === undefined || value === null) return null;
    if (!Array.isArray(value) || value.length < 1 || value.length > 200 || value.some(id => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) || new Set(value).size !== value.length) throw fail("AGENT_INPUT_INVALID", 400, field);
    return value;
  };
  const attach = (principal, action, { payload, items }) => store.createBatch({ actionId: action.id, reviewId: payload.reviewId, ...scopeOf(principal), items });

  async function batchItems(actionId) {
    const items = [];
    for (let after = -1;;) {
      const page = await store.listAttempts({ actionId, after, limit: 500 });
      items.push(...page);
      if (page.length < 500) return items;
      after = page.at(-1).seq;
    }
  }
  /** The stored list must still be exactly the one the digest describes. */
  async function assertList(action) {
    const items = await batchItems(action.id);
    if (items.length !== action.payload.count || setDigest(items) !== action.payload.setDigest) throw fail("AGENT_ACTION_CHANGED", 409);
    return items;
  }
  function assertPhrase(action, acknowledgement) { if (acknowledgement !== revokePhrase(action.payload.count)) throw fail("AGENT_PHRASE_REQUIRED", 400); }

  async function batchCard(owner, action) {
    const batch = await store.getBatch({ actionId: action.id, ...scopeOf(owner) });
    if (!batch) return null;
    const counts = await store.attemptCounts({ actionId: action.id });
    return {
      reviewId: batch.reviewId, count: action.payload.count, eligible: action.payload.eligible, checkedInRecently: action.payload.recent ?? 0, windowDays: action.payload.windowDays, rule: DEFINITIONS[action.payload.definition]?.label ?? null, caution: DEFINITIONS[action.payload.definition]?.caution ?? null, phrase: revokePhrase(action.payload.count),
      state: batch.state, reason: batch.reason, counts, reasons: Object.entries(await store.attemptReasons({ actionId: action.id })).map(([reason, count]) => ({ reason, label: HOLDS[reason] ?? null, count })),
    };
  }
  async function batchList(owner, action, after) {
    const page = await store.listAttempts({ actionId: action.id, after, limit: 500 });
    const review = await store.getReview({ id: action.payload.reviewId, ...scopeOf(owner) });
    const named = new Map(review ? (await store.getItems({ id: review.id, licenseIds: page.map(item => item.licenseId) })).map(item => [item.licenseId, itemCard(item)]) : []);
    return { items: page.map(item => ({ licenseId: item.licenseId, state: item.state, reason: item.reason, label: HOLDS[item.reason] ?? null, name: named.get(item.licenseId)?.name ?? null, lastCheckIn: named.get(item.licenseId)?.lastCheckIn ?? null, leaseEnd: named.get(item.licenseId)?.leaseEnd ?? null })), next: page.length === 500 ? page.at(-1).seq : null };
  }
  async function stop(owner, action) {
    await store.setBatch({ actionId: action.id, ...scopeOf(owner), from: ["proposed", "running"], state: "stopped", reason: "stopped_by_owner" });
    return batchCard(owner, action);
  }

  async function idle(owner, action) {
    const batch = await store.getBatch({ actionId: action.id, ...scopeOf(owner) });
    return Boolean(batch) && batch.lockUntil <= now() && !((await store.attemptCounts({ actionId: action.id })).dispatching > 0);
  }

  // --- Run ----------------------------------------------------------------------
  /**
   * One bounded step of an approved list. `assertCurrent` proves, right before
   * every end, that the owner, the switch and the approval still stand.
   */
  async function runStep(principal, action, { assertCurrent }) {
    requireRevokes();
    const command = getLeaseWriteCommand("licenses.end-lease");
    if (command?.liveAccepted !== true || !provider.writable()) throw fail("AGENT_LEASE_REVOKE_DISABLED", 503);
    const scope = scopeOf(principal), actionId = action.id;
    await assertList(action);
    await store.setBatch({ actionId, ...scope, from: ["proposed"], state: "running" });
    const lockId = randomUUID();
    if (!await store.acquireBatch({ actionId, ...scope, lockId, lockMs: LOCK_MS })) {
      const batch = await store.getBatch({ actionId, ...scope });
      return runState(principal, action, { retryAfterMs: Math.max(1500, (batch?.retryAt ?? 0) - now()) });
    }
    let retryAt = 0, outcome;
    try {
      outcome = await runLocked(principal, action, { assertCurrent, command, lockId });
      retryAt = outcome.retryAfterMs ? now() + outcome.retryAfterMs : 0;
    } finally { await store.releaseBatch({ actionId, lockId, retryAt }); }
    return runState(principal, action, outcome);
  }

  async function runState(principal, action, { retryAfterMs = 0, pause = null } = {}) {
    const batch = await batchCard(principal, action);
    const left = (batch.counts.queued ?? 0) + (batch.counts.dispatching ?? 0);
    return { ...batch, left, done: batch.state === "finished" || batch.state === "stopped", retryAfterMs, pause };
  }

  async function runLocked(principal, action, { assertCurrent, command, lockId }) {
    const scope = scopeOf(principal), actionId = action.id, startedAt = now();
    const review = await requireReview(principal, action.payload.reviewId);
    const halt = async reason => { await store.setBatch({ actionId, ...scope, from: ["running"], state: "stopped", reason }); audit("agent_lease_batch", principal.accountId, { state: "stopped", reason }); return {}; };
    const running = async () => (await store.getBatch({ actionId, ...scope }))?.state === "running";
    const paced = pacer();

    // A row left mid-dispatch by a crash is only ever read back, never sent
    // again. This comes first, so a stopped list still learns what happened.
    for (const item of await store.nextAttempts({ actionId, state: "dispatching", limit: 5 })) {
      let state = "unconfirmed", reason = "interrupted";
      try { if (await paced(() => provider.readback(principal, item.licenseId)) === null) { state = "revoked"; reason = null; } }
      catch (error) { if (error instanceof Pause) return pauseOf(error); }
      await store.settleAttempt({ actionId, seq: item.seq, from: "dispatching", state, reason });
    }
    if (!await running()) return {};
    if (now() - (action.payload.startedAt ?? action.updatedAt) > RUN_MAX_MS) return halt("approval_window_ended");
    const before = await tripped(actionId);
    if (before) return halt(before);

    let membership;
    try { membership = await paced(() => provider.identities(principal, READ)); } catch (error) { return pauseOf(error); }
    let lastEndAt = null, claims = new Map(), claimsAt = 0;
    while (now() - startedAt < stepMs) {
      const queue = await store.nextAttempts({ actionId, state: "queued", limit: CLAIM_BATCH });
      if (!queue.length) { await store.setBatch({ actionId, ...scope, from: ["running"], state: "finished" }); audit("agent_lease_batch", principal.accountId, { state: "finished", quantity: (await store.attemptCounts({ actionId })).revoked ?? 0 }); return {}; }
      const item = queue[0];
      if (!claims.has(item.licenseId) || now() - claimsAt > CLAIM_FRESH_MS) {
        claims = await provider.claims(principal, queue.map(row => row.licenseId)).catch(() => new Map());
        // A missing answer is recorded, so it is not asked again for every row.
        for (const row of queue) if (!claims.has(row.licenseId)) claims.set(row.licenseId, "unknown");
        claimsAt = now();
        // A slow claim answer must not push an end past the step's limit. The next step asks again.
        if (now() - startedAt >= startMs) return {};
      }
      // Waiting comes before the recheck, so what it read is moments old when the end is sent.
      if (lastEndAt !== null) { const wait = lastEndAt + endGapMs - now(); if (wait > 0) await sleep(wait); }
      let hold;
      try { hold = await recheck(principal, item, { review, paced, membership, claim: claims.get(item.licenseId) }); }
      catch (error) { return pauseOf(error); }
      if (hold) {
        await store.settleAttempt({ actionId, seq: item.seq, from: "queued", state: ["already_ended", "not_leased"].includes(hold) ? "already_ended" : "skipped", reason: hold });
        if (!await running()) return {};
        continue;
      }
      await assertCurrent();
      // The owner's session must still be live, in memory here and in the database in the claim itself.
      let sessionProof;
      try { sessionProof = provider.sessionProof(principal); }
      catch (error) { if (error?.code === "PROVIDER_SESSION_UNAVAILABLE") return { retryAfterMs: 1500 }; throw error; }
      // The row lands before the provider is called. Without it, nothing is sent.
      const claimed = await store.beginDispatch({ actionId, seq: item.seq, lockId, sessionProof, ...scope });
      // Stopped, taken over, or the session ended. The next step finds out which.
      if (claimed === "lost") return { retryAfterMs: 1500 };
      if (claimed === "conflict") { await store.settleAttempt({ actionId, seq: item.seq, from: "queued", state: "skipped", reason: "prior_attempt_unresolved" }); continue; }
      lastEndAt = now();
      let sendError = null;
      try { await provider.end(principal, command, item.licenseId); } catch (error) { sendError = error; }
      let state, reason = null;
      try {
        const after = await provider.readback(principal, item.licenseId);
        if (after === null) state = "revoked";
        else if (sendError && leaseRefFor(refKey, principal.accountId, after?.leaseCode) === item.leaseRef) {
          // Turned away before it was tried: it waits its turn. Refused outright: failed.
          // A timeout, a 5xx or a lost connection may still end the lease later, so
          // it stays unresolved and nothing sends a second end.
          state = limited(sendError) || signedOut(sendError) ? "queued" : REFUSED.test(sendError.code ?? "") ? "failed" : "unconfirmed";
          reason = state === "failed" ? "provider_refused" : state === "unconfirmed" ? "outcome_unclear" : null;
        }
        else { state = "unconfirmed"; reason = "lease_still_present"; }
      } catch { state = "unconfirmed"; reason = "readback_failed"; }
      await store.settleAttempt({ actionId, seq: item.seq, from: "dispatching", state, reason });
      audit("agent_lease_revoke", principal.accountId, { state, ...(reason ? { reason } : {}) });
      const trip = await tripped(actionId);
      if (trip) return halt(trip);
      if (limited(sendError)) return { retryAfterMs: pauseMs(sendError.retryAfterMs), pause: "rate_limited" };
      if (signedOut(sendError)) return { pause: "session_unavailable" };
      if (!await running()) return {};
    }
    return {};
  }
  const pauseOf = error => {
    if (!(error instanceof Pause)) throw error;
    return error.reason === "rate_limited" ? { retryAfterMs: error.retryAfterMs, pause: "rate_limited" } : { pause: error.reason };
  };
  /** The first end must be confirmed before a second is sent; two bad results in a row stop the list. */
  async function tripped(actionId) {
    const recent = await store.recentDispatched({ actionId, limit: BREAKER });
    if (recent.length === 1 && recent[0].state !== "revoked") return "first_not_confirmed";
    return recent.length === BREAKER && recent.every(item => item.state !== "revoked") ? "repeated_failures" : null;
  }

  /** Everything that could have changed since the report, read again. Returns why not to end it, or null. */
  async function recheck(principal, item, { review, paced, membership, claim }) {
    const { licenseId, leaseRef } = item;
    let unresolved, passes;
    try { unresolved = await store.unresolved({ accountId: principal.accountId, licenseId }); } catch { return "prior_attempt_unknown"; }
    // An unconfirmed end of an earlier lease may be settled below, once the current lease is known to be another one.
    if (unresolved.some(row => row.actionId === null || row.state !== "unconfirmed" || row.leaseRef === leaseRef)) return "prior_attempt_unresolved";
    try { passes = await provider.licensePassIds(principal, [licenseId]); } catch { return "license_pass_status_unknown"; }
    if (passes.has(licenseId)) return "license_pass_lease";
    const held = claimHold(claim);
    if (held) return held;
    if (!membership.some(row => row.id === licenseId)) return "not_found";
    const win = reviewWindow(now(), review.windowDays);
    const [lease, row, rows] = await Promise.all([
      paced(() => provider.lease(principal, licenseId, READ)), paced(() => provider.row(principal, licenseId, READ)),
      paced(() => provider.history(principal, { licenseId, since: win.since, until: win.until, membership }, READ)),
    ].map(read => read.then(value => ({ value }), error => ({ error }))));
    for (const result of [lease, row, rows]) if (result.error instanceof Pause) throw result.error;
    if (lease.error || row.error || rows.error || !row.value || !Array.isArray(rows.value)) return "upstream_error";
    const evidence = await store.getItem({ id: review.id, licenseId });
    if (evidence?.verdict !== "eligible") return "lease_changed";
    const held2 = leaseHold({ lease: lease.value, leaseFrom: iso(evidence.evidence.leaseFromMs), win, nowMs: now() });
    if (held2.hold) return held2.hold;
    if (leaseRefFor(refKey, principal.accountId, lease.value.leaseCode) !== leaseRef) return "lease_changed";
    const checkin = liveCheckin(row.value);
    if (checkin.invalid) return "checkin_unreadable";
    for (const row of unresolved) await store.settleAttempt({ actionId: row.actionId, seq: row.seq, from: "unconfirmed", state: "revoked", reason: "confirmed_later" });
    const verdict = judge({ definition: review.detail.criteria.definition, history: summarizeHistory(rows.value, win), checkinMs: checkin.ms, lifetimeMicros: evidence.evidence.lifetimeMicros, win }).verdict;
    return verdict === "eligible" ? null : verdict === "not_inactive" ? "activity_resumed" : verdict;
  }

  return Object.freeze({ survey, advance, report, reviewCard, reviewItems, propose, attach, assertList, assertPhrase, batchCard, batchList, stop, idle, runStep });
}
