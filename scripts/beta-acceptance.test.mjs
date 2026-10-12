import assert from "node:assert/strict";
import { test } from "node:test";
import { BETA_ORIGIN } from "../server/beta-policy.mjs";
import { RETIRED_STAGING_ORIGIN, runBetaAcceptance, runBetaDenial } from "./beta-acceptance.mjs";
import { SMOKE_CHECKS } from "./cloudflare-smoke.mjs";

const sha = "a".repeat(40);
// Documentation-only fixture address, never an operator IP.
const allowedIps = ["192.0.2.1"];
// Mock-only hostname, never an observed workers.dev inventory value.
const alternateOrigins = [RETIRED_STAGING_ORIGIN, "https://fixture.example.workers.dev"];
const htmlLinkedEntryAssetPaths = ["/assets/favicon-test.svg", "/assets/index-test.css", "/assets/index-test.js"];
const evidence = {
  allowedIps,
  allowedIpsAuthorized: true,
  alternateOrigins,
  alternateOriginsComplete: true,
};
const calls = [];

function mockFetch(fault) {
  calls.length = 0;
  return async (input, init = {}) => {
    const url = new URL(input);
    calls.push({ origin: url.origin, pathname: url.pathname, method: init.method, redirect: init.redirect, headers: init.headers });
    if (url.origin !== BETA_ORIGIN) {
      if (fault === "alternate-open") return new Response("public app", { status: 200 });
      if (fault === "alternate-redirect") return new Response(null, { status: 302, headers: { location: `${BETA_ORIGIN}/` } });
      if (fault === "alternate-app-on-deny") return new Response("<html>NodeHub</html>", { status: 403 });
      if (["alternate-404", "alternate-410", "alternate-421"].includes(fault) && url.pathname === "/api/session") {
        const status = Number(fault.slice("alternate-".length));
        return new Response(null, { status });
      }
      if (fault === "alternate-fetch-error") throw new Error(`fetch failed for ${url.href}`);
      return new Response(null, { status: 403 });
    }

    if (init.headers?.["cf-connecting-ip"]) {
      if (fault === "beta-denial-open") return new Response("public app", { status: 200 });
      return new Response(null, { status: 403 });
    }

    const commonHeaders = {
      "cache-control": "no-store",
      "strict-transport-security": "max-age=31536000",
      "content-type": "application/json",
    };
    if (url.pathname === "/api/health") {
      return Response.json({ status: "ok", mode: "live", upstream: "session-required", requestId: "synthetic-check" }, {
        status: fault === "beta-unhealthy" ? 503 : 200,
        headers: { ...commonHeaders, "x-nodehub-release-sha": fault === "beta-sha-mismatch" ? "b".repeat(40) : sha },
      });
    }
    if (url.pathname === "/") {
      return new Response('<html><div id="root"></div><link rel="icon" href="/assets/favicon-test.svg"><link rel="stylesheet" href="/assets/index-test.css"><script src="/assets/index-test.js"></script></html>', {
        headers: {
          ...commonHeaders,
          "content-type": "text/html",
          "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
          "x-frame-options": "DENY",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        },
      });
    }
    if (["/api/account/status", "/api/dashboard-layouts"].includes(url.pathname)) {
      return Response.json({ error: { code: "SIGN_IN_REQUIRED" } }, { status: 401, headers: commonHeaders });
    }
    if (url.pathname === "/api/definitely-not-a-route") {
      return Response.json({ error: { code: "APP_ROUTE_NOT_FOUND" } }, { status: 404, headers: commonHeaders });
    }
    if (url.pathname === "/server/bff.mjs") return new Response("", { status: 404, headers: commonHeaders });
    return new Response("", { status: 404, headers: commonHeaders });
  };
}

test("allowed-egress acceptance verifies the live release header and checks every alternate surface", async () => {
  const result = await runBetaAcceptance({
    ...evidence,
    expectedReleaseSha: sha,
    fetchImpl: mockFetch(),
    log: () => {},
  });

  assert.equal(result.ok, true);
  assert.equal(result.origin, BETA_ORIGIN);
  assert.equal(result.expectedReleaseSha, sha);
  assert.deepEqual(result.releaseShaEvidence, { source: "x-nodehub-release-sha", matched: true });
  assert.deepEqual(result.exactIpEvidence, {
    mode: "exact-ip",
    operatorAssertedAuthorized: true,
    independentlyVerified: false,
    count: allowedIps.length,
    sha256: result.exactIpEvidence.sha256,
  });
  assert.equal(result.smoke.total, SMOKE_CHECKS.length);
  assert.equal(result.smoke.failed, 0);
  assert.deepEqual(result.htmlLinkedEntryAssetPaths, htmlLinkedEntryAssetPaths);
  assert.deepEqual(result.alternateOriginInventory, {
    operatorAssertedComplete: true,
    independentlyVerified: false,
    originCount: alternateOrigins.length,
    sha256: result.alternateOriginInventory.sha256,
  });
  assert.equal(result.alternateOriginEvidence.checks.length, alternateOrigins.length * 10);
  assert.ok(result.alternateOriginEvidence.checks.every((check) => check.status === 403));
  assert.ok(result.alternateOriginEvidence.checks.every((check) => check.originKind === "alternate" && !Object.hasOwn(check, "origin")));
  const serialized = JSON.stringify(result);
  for (const alternateOrigin of alternateOrigins) assert.equal(serialized.includes(alternateOrigin), false);
  assert.deepEqual(result.alternateOriginEvidence.checks.slice(0, 10).map((check) => check.path), [
    "/", "/api/health", "/api/session", "/api/account/status", "/api/dashboard-layouts", "/widget.js",
    "/api/public/license-pass/widget.js", ...htmlLinkedEntryAssetPaths,
  ]);
  assert.equal(calls.length, SMOKE_CHECKS.length + alternateOrigins.length * 10);
  assert.ok(calls.every((call) => call.method === "GET" && call.redirect === "manual"));
  assert.ok(calls.some((call) => call.pathname === "/api/account/status"));
  assert.ok(calls.some((call) => call.pathname === "/api/dashboard-layouts"));
  assert.ok(!calls.some((call) => call.pathname === "/api/session" && call.origin === BETA_ORIGIN), "acceptance does not sign in");
});

test("allowed-egress acceptance rejects a wrong source SHA or unhealthy host", async () => {
  for (const fault of ["beta-sha-mismatch", "beta-unhealthy"]) {
    await assert.rejects(
      runBetaAcceptance({ ...evidence, expectedReleaseSha: sha, fetchImpl: mockFetch(fault), log: () => {} }),
      /BETA_SMOKE_FAILED/,
    );
  }
});

test("acceptance requires exact 403 for every alternate path and rejects app responses", async () => {
  for (const fault of ["alternate-open", "alternate-redirect", "alternate-app-on-deny", "alternate-404", "alternate-410", "alternate-421"]) {
    await assert.rejects(
      runBetaAcceptance({ ...evidence, expectedReleaseSha: sha, fetchImpl: mockFetch(fault), log: () => {} }),
      /BETA_HTTP_403_REQUIRED|BETA_APP_RESPONSE_ON_BLOCKED_ORIGIN/,
    );
  }
});

test("outsider denial probes fixed protected routes and HTML-linked entry assets with hashed origin identifiers", async () => {
  const result = await runBetaDenial({ ...evidence, htmlLinkedEntryAssetPaths, fetchImpl: mockFetch() });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "outsider-denial");
  assert.equal(Object.hasOwn(result, "expectedReleaseSha"), false, "denial does not claim source lineage");
  assert.deepEqual(result.exactIpEvidence, {
    mode: "exact-ip",
    operatorAssertedAuthorized: true,
    independentlyVerified: false,
    count: allowedIps.length,
    sha256: result.exactIpEvidence.sha256,
  });
  assert.equal(result.alternateOriginInventory.operatorAssertedComplete, true);
  assert.equal(result.alternateOriginInventory.independentlyVerified, false);
  assert.equal(result.checks.length, (1 + alternateOrigins.length) * 10);
  assert.ok(result.checks.every((check) => check.status === 403));
  assert.ok(result.checks.some((check) => check.path === "/api/session"));
  assert.ok(result.checks.some((check) => check.path === "/api/account/status"));
  assert.ok(result.checks.some((check) => check.path === "/api/dashboard-layouts"));
  assert.ok(result.checks.some((check) => check.path === "/widget.js"));
  for (const path of htmlLinkedEntryAssetPaths) assert.ok(result.checks.some((check) => check.path === path));
  assert.ok(result.checks.every((check) => !Object.hasOwn(check, "origin")));
  const serialized = JSON.stringify(result);
  for (const alternateOrigin of alternateOrigins) assert.equal(serialized.includes(alternateOrigin), false);
  const betaCalls = calls.filter((call) => call.origin === BETA_ORIGIN);
  assert.equal(betaCalls.length, 10);
  assert.ok(betaCalls.every((call) => call.headers["cf-connecting-ip"] === allowedIps[0]));
  assert.ok(betaCalls.every((call) => call.headers["x-forwarded-for"] === allowedIps[0]));
  assert.ok(calls.every((call) => call.method === "GET" && call.redirect === "manual"));
});

test("outsider denial rejects a spoofed allowed header that reaches the app", async () => {
  await assert.rejects(
    runBetaDenial({ ...evidence, htmlLinkedEntryAssetPaths, fetchImpl: mockFetch("beta-denial-open") }),
    /BETA_HTTP_403_REQUIRED/,
  );
});

test("outsider denial rejects every non-403 alternate response, redirects, and app content", async () => {
  for (const fault of ["alternate-open", "alternate-redirect", "alternate-app-on-deny", "alternate-404", "alternate-410", "alternate-421"]) {
    await assert.rejects(
      runBetaDenial({ ...evidence, htmlLinkedEntryAssetPaths, fetchImpl: mockFetch(fault) }),
      /BETA_HTTP_403_REQUIRED|BETA_APP_RESPONSE_ON_BLOCKED_ORIGIN/,
    );
  }
});

test("denial errors redact alternate origins and require complete evidence before fetching", async () => {
  const unused = async () => { throw new Error("must not fetch without evidence"); };
  await assert.rejects(runBetaDenial({ htmlLinkedEntryAssetPaths, fetchImpl: unused }), /BETA_EXACT_IP_EVIDENCE_REQUIRED/);
  await assert.rejects(runBetaDenial({ ...evidence, htmlLinkedEntryAssetPaths, alternateOriginsComplete: false, fetchImpl: unused }), /BETA_ALTERNATE_ORIGIN_INVENTORY_INCOMPLETE/);
  await assert.rejects(runBetaDenial({ ...evidence, htmlLinkedEntryAssetPaths: [], fetchImpl: unused }), /BETA_HTML_LINKED_ASSET_PATHS_REQUIRED/);
  for (const unsafe of ["https://fixture.example.workers.dev/assets/foreign.js", "/assets/../private.js", "/assets/index-test.css?token=secret", "/assets/not-a-static-resource.wasm"]) {
    await assert.rejects(runBetaDenial({ ...evidence, htmlLinkedEntryAssetPaths: ["/assets/index-test.js", unsafe], fetchImpl: unused }), /BETA_HTML_LINKED_ASSET_PATH_INVALID/);
  }
  await assert.rejects(
    runBetaDenial({ ...evidence, htmlLinkedEntryAssetPaths, fetchImpl: mockFetch("alternate-fetch-error") }),
    (error) => !error.message.includes(alternateOrigins[0]) && /BETA_ORIGIN_REQUEST_FAILED/.test(error.message),
  );
});

test("acceptance rejects missing or malformed IP, origin, and source evidence before fetch", async () => {
  const unused = async () => { throw new Error("must not fetch without evidence"); };
  await assert.rejects(runBetaAcceptance({ expectedReleaseSha: sha, fetchImpl: unused, log: () => {} }), /BETA_EXACT_IP_EVIDENCE_REQUIRED/);
  await assert.rejects(runBetaAcceptance({ ...evidence, allowedIpsAuthorized: false, expectedReleaseSha: sha, fetchImpl: unused, log: () => {} }), /BETA_EXACT_IP_AUTHORIZATION_REQUIRED/);
  await assert.rejects(runBetaAcceptance({ ...evidence, allowedIps: ["0.0.0.0/0"], expectedReleaseSha: sha, fetchImpl: unused, log: () => {} }), /BETA_EXACT_IP_EVIDENCE_INVALID/);
  await assert.rejects(runBetaAcceptance({ ...evidence, alternateOrigins: [RETIRED_STAGING_ORIGIN], expectedReleaseSha: sha, fetchImpl: unused, log: () => {} }), /BETA_ALTERNATE_ORIGIN_EVIDENCE_REQUIRED/);
  await assert.rejects(runBetaAcceptance({ ...evidence, alternateOriginsComplete: false, expectedReleaseSha: sha, fetchImpl: unused, log: () => {} }), /BETA_ALTERNATE_ORIGIN_INVENTORY_INCOMPLETE/);
  await assert.rejects(runBetaAcceptance({ ...evidence, expectedReleaseSha: undefined, fetchImpl: unused, log: () => {} }), /BETA_EXPECTED_RELEASE_SHA_REQUIRED/);
  await assert.rejects(runBetaAcceptance({ ...evidence, expectedReleaseSha: sha, baseUrl: RETIRED_STAGING_ORIGIN, fetchImpl: unused, log: () => {} }), /BETA_EXACT_ORIGIN_REQUIRED/);
});
