import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderError } from "./provider-http.mjs";
import {
  EVALUATE_CONCURRENCY,
  LICENSE_EVALUATE_ROUTE,
  LICENSE_EVALUATE_SOURCE,
  MAX_EVALUATE_LICENSES,
  createLicenseEvaluator,
  isEvaluateEligibleRow,
  isRateLimitedPayload,
  mapWithConcurrency,
  normalizeEvaluateLicenseIds,
  normalizeEvaluateOutcome,
} from "./license-evaluate.mjs";

test("the evaluate source is a bounded read with the provider's published window", () => {
  assert.equal(LICENSE_EVALUATE_ROUTE, "/api/licenses/evaluate");
  assert.equal(LICENSE_EVALUATE_SOURCE.origin, "api");
  assert.equal(LICENSE_EVALUATE_SOURCE.path, "/functions/v1/license_holder_last_seen");
  assert.equal(LICENSE_EVALUATE_SOURCE.method, "POST");
  assert.equal(LICENSE_EVALUATE_SOURCE.readOnly, true);
  assert.equal(LICENSE_EVALUATE_SOURCE.maxPerWindow, 2);
  assert.equal(LICENSE_EVALUATE_SOURCE.windowMs, 86_400_000);
  assert.equal(MAX_EVALUATE_LICENSES, 25);
  assert.equal(EVALUATE_CONCURRENCY, 4);
});

test("rate limiting is a first-class outcome, not an error", () => {
  for (const payload of [{ rateLimited: true }, { rate_limited: true }, { error: "rate_limited" }, { code: "RATE_LIMIT_EXCEEDED" }, { message: "Too many requests: rate limit" }, "rate_limited"]) {
    assert.equal(isRateLimitedPayload(payload), true, JSON.stringify(payload));
    const outcome = normalizeEvaluateOutcome("license-1", payload);
    assert.equal(outcome.state, "rate_limited");
    assert.equal(outcome.onProxy, null);
    assert.equal(outcome.holderFingerprint, null);
  }
  assert.equal(isRateLimitedPayload({ ip: "203.0.113.7", onProxy: true }), false);
  assert.equal(isRateLimitedPayload(null), false);
});

test("a holder record becomes a proxy flag and a fingerprint, never a raw address", () => {
  const outcome = normalizeEvaluateOutcome("license-1", [{ ip: "203.0.113.7", onProxy: true, lastSeen: "2026-09-18T04:00:00.000Z" }]);
  assert.equal(outcome.state, "ok");
  assert.equal(outcome.onProxy, true);
  assert.match(outcome.holderFingerprint, /^[a-f0-9]{12}$/);
  assert.equal(outcome.lastSeenAt, "2026-09-18T04:00:00.000Z");
  assert.equal(JSON.stringify(outcome).includes("203.0.113.7"), false);
  // The same holder always projects to the same fingerprint, so one address
  // serving several licenses is visible without exposing the address.
  assert.equal(normalizeEvaluateOutcome("license-2", { address: "203.0.113.7", proxy: false }).holderFingerprint, outcome.holderFingerprint);

  const nested = normalizeEvaluateOutcome("license-3", { data: { holder: "198.51.100.9", onVpn: false, seenAt: "2026-09-17T00:00:00.000Z" } });
  assert.equal(nested.state, "ok");
  assert.equal(nested.onProxy, false);
  assert.match(nested.holderFingerprint, /^[a-f0-9]{12}$/);
});

test("an unrecognised or empty payload is unavailable rather than a fabricated holder", () => {
  for (const payload of [{}, null, "nonsense", [], [1, 2], { data: null }, { unrelated: true }]) {
    const outcome = normalizeEvaluateOutcome("license-1", payload);
    assert.equal(outcome.state, "unavailable", JSON.stringify(payload));
    assert.equal(outcome.onProxy, null);
    assert.equal(outcome.holderFingerprint, null);
    assert.equal(outcome.lastSeenAt, null);
  }
});

test("the leased-and-bound gate is the same predicate the menu applies", () => {
  assert.equal(isEvaluateEligibleRow({ isLeased: true, isBound: true }), true);
  assert.equal(isEvaluateEligibleRow({ isLeased: true, isBound: false }), false);
  assert.equal(isEvaluateEligibleRow({ isLeased: null, isBound: true }), false);
  assert.equal(isEvaluateEligibleRow(null), false);
  assert.equal(isEvaluateEligibleRow(undefined), false);
});

test("evaluate input is bounded to twenty-five unique license IDs", () => {
  assert.deepEqual(normalizeEvaluateLicenseIds(["a", "a", "b"]), ["a", "b"]);
  assert.throws(() => normalizeEvaluateLicenseIds([]), error => error.code === "EVALUATE_REQUEST_INVALID");
  assert.throws(() => normalizeEvaluateLicenseIds(["a", 2]), error => error.code === "EVALUATE_REQUEST_INVALID");
  assert.throws(() => normalizeEvaluateLicenseIds(Array.from({ length: MAX_EVALUATE_LICENSES + 1 }, (_, index) => `license-${index}`)), error => error.code === "EVALUATE_REQUEST_INVALID");
});

test("the concurrency map caps in-flight work and preserves order", async () => {
  let inFlight = 0;
  let peak = 0;
  const items = Array.from({ length: 11 }, (_, index) => index);
  const results = await mapWithConcurrency(items, 3, async item => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise(resolve => setTimeout(resolve, 1));
    inFlight -= 1;
    return item * 2;
  });
  assert.deepEqual(results, items.map(item => item * 2));
  assert.ok(peak <= 3, `peak concurrency was ${peak}`);
});

function fakeSessions(session) {
  return { async requireSession() { return session; } };
}

test("the evaluator gates on the account's own rows, spends the window once, and never retries", async () => {
  const session = { accessToken: "token" };
  const state = new Map([["leased-bound", { isLeased: true, isBound: true }], ["leased-unbound", { isLeased: true, isBound: false }]]);
  const calls = new Map();
  const evaluator = createLicenseEvaluator({
    sessions: fakeSessions(session),
    readOwnedLicense: async (_session, selection) => ({ id: selection.licenseId, alias: "own", ...(state.get(selection.licenseId) ?? { isLeased: null, isBound: null }) }),
    request: async (_path, options) => {
      const licenseId = options.body.licenseId;
      calls.set(licenseId, (calls.get(licenseId) ?? 0) + 1);
      return [{ ip: "203.0.113.7", onProxy: true, lastSeen: "2026-09-18T04:00:00.000Z" }];
    },
    now: () => Date.parse("2026-09-18T12:00:00.000Z"),
  });

  const first = await evaluator.run({}, { licenseIds: ["leased-bound", "leased-unbound"] });
  const states = Object.fromEntries(first.outcomes.map(outcome => [outcome.licenseId, outcome.state]));
  assert.deepEqual(states, { "leased-bound": "ok", "leased-unbound": "skipped" });
  assert.deepEqual([...calls.keys()], ["leased-bound"]);
  assert.equal(first.perLicenseLimit, 2);

  // Second check inside the window is allowed; the third is refused locally
  // instead of being spent against the provider.
  assert.equal((await evaluator.run({}, { licenseIds: ["leased-bound"] })).outcomes[0].state, "ok");
  const third = await evaluator.run({}, { licenseIds: ["leased-bound"] });
  assert.equal(third.outcomes[0].state, "rate_limited");
  assert.equal(third.outcomes[0].source, "local");
  assert.equal(calls.get("leased-bound"), 2);
});

test("the evaluator surfaces a provider rate limit and an unreadable answer without retrying", async () => {
  const session = { accessToken: "token" };
  let mode = "rate";
  let attempts = 0;
  const evaluator = createLicenseEvaluator({
    sessions: fakeSessions(session),
    readOwnedLicense: async (_session, selection) => ({ id: selection.licenseId, isLeased: true, isBound: true }),
    request: async () => {
      attempts += 1;
      if (mode === "rate") throw new ProviderError("RATE_LIMIT_EXCEEDED", 429);
      if (mode === "boom") throw new ProviderError("PROVIDER_READ_FAILED", 502);
      return { rateLimited: true };
    },
    now: () => Date.parse("2026-09-18T12:00:00.000Z"),
  });

  const limited = await evaluator.run({}, { licenseIds: ["license-1"] });
  assert.equal(limited.outcomes[0].state, "rate_limited");
  assert.equal(limited.outcomes[0].source, "provider");

  mode = "boom";
  const failed = await evaluator.run({}, { licenseIds: ["license-2"] });
  assert.equal(failed.outcomes[0].state, "unavailable");

  mode = "payload";
  const payloadLimited = await evaluator.run({}, { licenseIds: ["license-3"] });
  assert.equal(payloadLimited.outcomes[0].state, "rate_limited");

  assert.equal(attempts, 3);
});

test("the evaluator caps concurrency across a large batch and refuses an unbounded body", async () => {
  const session = { accessToken: "token" };
  let inFlight = 0;
  let peak = 0;
  const evaluator = createLicenseEvaluator({
    sessions: fakeSessions(session),
    readOwnedLicense: async (_session, selection) => ({ id: selection.licenseId, isLeased: true, isBound: true }),
    request: async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise(resolve => setTimeout(resolve, 1));
      inFlight -= 1;
      return [{ ip: "203.0.113.10", onProxy: false }];
    },
    now: () => Date.parse("2026-09-18T12:00:00.000Z"),
  });

  const ids = Array.from({ length: MAX_EVALUATE_LICENSES }, (_, index) => `license-${index}`);
  const result = await evaluator.run({}, { licenseIds: ids });
  assert.equal(result.outcomes.length, MAX_EVALUATE_LICENSES);
  assert.ok(result.outcomes.every(outcome => outcome.state === "ok"));
  assert.ok(peak <= EVALUATE_CONCURRENCY, `peak concurrency was ${peak}`);

  await assert.rejects(evaluator.run({}, { licenseIds: [...ids, "one-too-many"] }), error => error.code === "EVALUATE_REQUEST_INVALID");
  await assert.rejects(evaluator.run({}, { licenseIds: ["a"], extra: true }), error => error.code === "EVALUATE_REQUEST_INVALID");
});
