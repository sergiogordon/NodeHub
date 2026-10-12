import assert from "node:assert/strict";
import { test } from "node:test";
import { STAGING_HEALTH_URL, STAGING_ORIGIN, waitForStagingReadiness } from "./cloudflare-staging-readiness.mjs";

function fakeResponse(status, body = null, headers = {}) {
  return { status, headers: new Headers(headers), json: async () => body };
}

function fakeClock() {
  let time = 0;
  return {
    now: () => time,
    sleep: async milliseconds => { time += milliseconds; },
  };
}

test("staging readiness is fixed to the isolated custom origin and health route", () => {
  assert.equal(STAGING_ORIGIN, "https://staging.unetworknodes.io");
  assert.equal(STAGING_HEALTH_URL, "https://staging.unetworknodes.io/api/health");
});

test("transient DNS failure retries the same read-only health URL before succeeding", async () => {
  const clock = fakeClock();
  const requests = [];
  let calls = 0;
  const result = await waitForStagingReadiness({
    now: clock.now,
    sleepImpl: clock.sleep,
    pollIntervalMs: 10,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      calls += 1;
      if (calls === 1) throw new TypeError("fetch failed", { cause: Object.assign(new Error("dns"), { code: "ENOTFOUND" }) });
      return fakeResponse(200, { mode: "live" });
    },
  });

  assert.equal(result.attempts, 2);
  assert.equal(result.url, STAGING_HEALTH_URL);
  assert.deepEqual(requests.map(request => request.url), [STAGING_HEALTH_URL, STAGING_HEALTH_URL]);
  for (const { options } of requests) {
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "manual");
    assert.deepEqual(options.headers, { accept: "application/json" });
    assert.equal(Object.hasOwn(options, "body"), false);
  }
});

test("transient 5xx retries but only a live health envelope completes readiness", async () => {
  const clock = fakeClock();
  const statuses = [503, 200];
  const result = await waitForStagingReadiness({
    now: clock.now,
    sleepImpl: clock.sleep,
    pollIntervalMs: 10,
    fetchImpl: async () => {
      const status = statuses.shift();
      return status === 503 ? fakeResponse(503, null, { "cf-ray": "ray-staging" }) : fakeResponse(200, { mode: "live" });
    },
  });
  assert.equal(result.attempts, 2);
});

test("403 fails immediately with the Cloudflare Ray ID and is never treated as ready", async () => {
  let calls = 0;
  await assert.rejects(waitForStagingReadiness({
    fetchImpl: async () => { calls += 1; return fakeResponse(403, null, { "cf-ray": "ray-403" }); },
  }), /HTTP 403 \(cf-ray ray-403\); refusing to continue/);
  assert.equal(calls, 1);
});

test("421 fails immediately and does not retry another hostname", async () => {
  let calls = 0;
  await assert.rejects(waitForStagingReadiness({
    fetchImpl: async url => { calls += 1; assert.equal(url, STAGING_HEALTH_URL); return fakeResponse(421); },
  }), /HTTP 421; refusing to continue/);
  assert.equal(calls, 1);
});

test("redirects and incorrect 200 envelopes fail closed", async () => {
  for (const [response, pattern] of [
    [fakeResponse(302), /HTTP 302; refusing to continue/],
    [fakeResponse(200, { mode: "fixture" }), /unexpected mode/],
    [{ status: 200, headers: new Headers(), json: async () => { throw new SyntaxError("bad JSON"); } }, /invalid JSON/],
  ]) {
    await assert.rejects(waitForStagingReadiness({ fetchImpl: async () => response }), pattern);
  }
});

test("unknown network failures fail immediately instead of being retried blindly", async () => {
  let calls = 0;
  await assert.rejects(waitForStagingReadiness({
    fetchImpl: async () => { calls += 1; throw new Error("unexpected client failure"); },
  }), /unexpected client failure/);
  assert.equal(calls, 1);
});

test("retryable failures stop at the fixed deadline", async () => {
  const clock = fakeClock();
  let calls = 0;
  await assert.rejects(waitForStagingReadiness({
    now: clock.now,
    sleepImpl: clock.sleep,
    timeoutMs: 25,
    pollIntervalMs: 10,
    fetchImpl: async () => { calls += 1; throw new TypeError("fetch failed", { cause: Object.assign(new Error("dns"), { code: "EAI_AGAIN" }) }); },
  }), /before the deadline; last result: transient network failure \(EAI_AGAIN\)/);
  assert.equal(calls, 3);
  assert.equal(clock.now(), 25);
});
