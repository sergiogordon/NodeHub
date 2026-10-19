import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_DEADLINE_MS,
  STAGING_HEALTH_URL,
  waitForStagingReadiness,
} from "./cloudflare-staging-readiness.mjs";

const jsonResponse = (status, body, contentType = "application/json; charset=utf-8") => ({
  status,
  headers: { get: (name) => name.toLowerCase() === "content-type" ? contentType : null },
  json: async () => body,
});

test("staging readiness performs an anonymous fixed-origin GET and accepts live JSON", async () => {
  let request;
  const result = await waitForStagingReadiness({
    fetchImpl: async (url, options) => {
      request = { url, options };
      return jsonResponse(200, { status: "ok", mode: "live" });
    },
    now: () => 0,
    log: () => {},
  });

  assert.equal(STAGING_HEALTH_URL, "https://staging.unetworknodes.io/api/health");
  assert.equal(request.url, STAGING_HEALTH_URL);
  assert.equal(request.options.method, "GET");
  assert.equal(request.options.redirect, "manual");
  assert.equal(request.options.credentials, "omit");
  assert.deepEqual(request.options.headers, { accept: "application/json" });
  assert.equal(result.attempts, 1);
  assert.equal(result.status, 200);
});

test("known transient DNS/connectivity failures and 5xx responses retry until healthy", async () => {
  const observed = [];
  let attempt = 0;
  let clock = 0;
  const result = await waitForStagingReadiness({
    fetchImpl: async () => {
      attempt += 1;
      if (attempt === 1) throw new TypeError("fetch failed", { cause: Object.assign(new Error("DNS lookup failed"), { code: "ENOTFOUND" }) });
      if (attempt === 2) return jsonResponse(503, { error: "not ready" });
      return jsonResponse(200, { mode: "live" });
    },
    now: () => clock,
    sleepImpl: async (ms) => { clock += ms; observed.push(ms); },
    log: () => {},
    pollIntervalMs: 5,
  });

  assert.equal(result.attempts, 3);
  assert.deepEqual(observed, [5, 5]);
});

test("403, 421, redirects, other non-5xx statuses, and wrong health envelopes fail immediately", async (t) => {
  const cases = [
    ["WAF forbidden", jsonResponse(403, {})],
    ["misdirected request", jsonResponse(421, {})],
    ["redirect", jsonResponse(302, {})],
    ["not found", jsonResponse(404, {})],
    ["wrong content type", jsonResponse(200, { mode: "live" }, "text/html")],
    ["malformed JSON", { ...jsonResponse(200, {}), json: async () => { throw new SyntaxError("bad JSON"); } }],
    ["wrong envelope", jsonResponse(200, { mode: "fixture" })],
    ["array envelope", jsonResponse(200, [{ mode: "live" }])],
  ];

  for (const [name, response] of cases) {
    await t.test(name, async () => {
      let calls = 0;
      await assert.rejects(waitForStagingReadiness({
        fetchImpl: async () => { calls += 1; return response; },
        now: () => 0,
        log: () => {},
      }), /STAGING_READINESS_FAILED/);
      assert.equal(calls, 1, `${name} must fail without retrying`);
    });
  }
});

test("unknown request failures are not retried", async () => {
  let calls = 0;
  await assert.rejects(waitForStagingReadiness({
    fetchImpl: async () => { calls += 1; throw new Error("unexpected failure"); },
    now: () => 0,
    log: () => {},
  }), /non-retryable error/);
  assert.equal(calls, 1);
});

test("transient failures stop at the bounded 180-second deadline", async () => {
  let calls = 0;
  let clock = 0;
  await assert.rejects(waitForStagingReadiness({
    fetchImpl: async () => { calls += 1; return jsonResponse(503, {}); },
    now: () => clock,
    sleepImpl: async (ms) => { clock += ms; },
    log: () => {},
    pollIntervalMs: 60_000,
  }), /did not become ready within 180000 ms/);

  assert.equal(DEFAULT_DEADLINE_MS, 180_000);
  assert.equal(clock, DEFAULT_DEADLINE_MS);
  assert.equal(calls, 3);
});
