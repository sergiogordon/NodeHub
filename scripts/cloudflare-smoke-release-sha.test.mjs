import assert from "node:assert/strict";
import { test } from "node:test";
import { runSmoke, SMOKE_CHECKS } from "./cloudflare-smoke.mjs";

const expectedSha = "a".repeat(40);
const jsonHeaders = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "strict-transport-security": "max-age=31536000",
};

function fixtureFetch({ releaseSha = expectedSha, omitReleaseSha = false } = {}) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(input);
    calls.push({ path: url.pathname, method: init?.method, redirect: init?.redirect });
    if (url.pathname === "/api/health") {
      const headers = { ...jsonHeaders };
      if (!omitReleaseSha) headers["x-nodehub-release-sha"] = releaseSha;
      return Response.json({ status: "ok", mode: "live", upstream: "session-required", requestId: "fixture" }, { headers });
    }
    if (url.pathname === "/") {
      return new Response('<html><div id="root"></div></html>', {
        headers: {
          ...jsonHeaders,
          "content-type": "text/html",
          "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
          "x-frame-options": "DENY",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        },
      });
    }
    if (["/api/account/status", "/api/dashboard-layouts"].includes(url.pathname)) {
      return Response.json({ error: { code: "SIGN_IN_REQUIRED" } }, { status: 401, headers: jsonHeaders });
    }
    if (url.pathname === "/api/definitely-not-a-route") {
      return Response.json({ error: { code: "APP_ROUTE_NOT_FOUND" } }, { status: 404, headers: jsonHeaders });
    }
    return new Response(null, { status: 404, headers: jsonHeaders });
  };
  return { fetchImpl, calls };
}

test("runSmoke matches an optional exact release SHA using GET requests only", async () => {
  const { fetchImpl, calls } = fixtureFetch();
  const result = await runSmoke({
    baseUrl: "https://beta.unetworknodes.io",
    expectedReleaseSha: expectedSha,
    fetchImpl,
    allowInsecureLoopback: false,
    log: () => {},
  });
  assert.equal(result.ok, true);
  assert.equal(result.total, SMOKE_CHECKS.length);
  assert.equal(calls.length, SMOKE_CHECKS.length);
  assert.ok(calls.every(call => call.method === "GET" && call.redirect === "manual"));
});

test("runSmoke fails the health check when the optional expected release SHA is wrong or missing", async () => {
  for (const fixture of [fixtureFetch({ releaseSha: "b".repeat(40) }), fixtureFetch({ omitReleaseSha: true })]) {
    const result = await runSmoke({
      baseUrl: "https://beta.unetworknodes.io",
      expectedReleaseSha: expectedSha,
      fetchImpl: fixture.fetchImpl,
      allowInsecureLoopback: false,
      log: () => {},
    });
    assert.equal(result.results[0].ok, false);
    assert.equal(result.failed, 1);
  }
});

test("runSmoke keeps the release header optional when no SHA is supplied", async () => {
  const { fetchImpl } = fixtureFetch({ omitReleaseSha: true });
  const result = await runSmoke({
    baseUrl: "https://manage.unetworknodes.io",
    fetchImpl,
    allowInsecureLoopback: false,
    log: () => {},
  });
  assert.equal(result.ok, true);
  assert.match(result.results[0].detail, /release-sha=unchecked/);
});
