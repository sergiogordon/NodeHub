import assert from "node:assert/strict";
import { test } from "node:test";
import { BETA_ORIGIN } from "../server/beta-policy.mjs";
import { RETIRED_STAGING_ORIGIN, runBetaAcceptance } from "./beta-acceptance.mjs";
import { SMOKE_CHECKS } from "./cloudflare-smoke.mjs";

const sha = "a".repeat(40);
const betaWorkerName = "nodehub-beta";
const reusableTestWorkerName = "nodehub-beta-test";
const workersSubdomain = "fixture-account";
const legacyVersionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const legacyVersionPrefix = "bbbbbbbb";
const currentVersionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const currentVersionPrefix = "aaaaaaaa";
const accountWorkerOrigin = workerName => `https://${workerName}.${workersSubdomain}.workers.dev`;
const versionOrigin = (prefix, workerName) => `https://${prefix}-${workerName}.${workersSubdomain}.workers.dev`;
const alternateOrigins = [
  RETIRED_STAGING_ORIGIN,
  accountWorkerOrigin(betaWorkerName),
  accountWorkerOrigin(reusableTestWorkerName),
  versionOrigin(legacyVersionPrefix, reusableTestWorkerName),
  versionOrigin(currentVersionPrefix, betaWorkerName),
  "https://historical-nodehub-beta.fixture-account.workers.dev",
];
const evidence = {
  networkAccess: "public",
  publicPolicyConfirmed: true,
  alternateOrigins,
  alternateOriginsComplete: true,
  betaWorkerName,
  reusableTestWorkerName,
  workersSubdomain,
  legacyVersionId,
  legacyVersionPrefix,
  currentVersionId,
  currentVersionPrefix,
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
        return new Response(null, { status: Number(fault.slice("alternate-".length)) });
      }
      if (fault === "alternate-app-404" && url.pathname === "/api/session") return new Response("<html>NodeHub</html>", { status: 404 });
      if (fault === "alternate-fetch-error") throw new Error(`fetch failed for ${url.href}`);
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

test("public acceptance checks canonical health, anonymous owner-route denial and all alternate surfaces", async () => {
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
  assert.deepEqual(result.publicNetworkEvidence, {
    mode: "public",
    operatorAssertedLivePolicy: true,
    independentlyVerified: false,
  });
  assert.equal(result.smoke.total, SMOKE_CHECKS.length);
  assert.equal(result.smoke.failed, 0);
  assert.match(result.smoke.results[2].detail, /\/api\/account\/status status=401 code=SIGN_IN_REQUIRED/);
  assert.match(result.smoke.results[5].detail, /\/api\/dashboard-layouts status=401 code=SIGN_IN_REQUIRED/);
  assert.deepEqual(result.alternateOriginInventory, {
    operatorAssertedComplete: true,
    independentlyVerified: false,
    originCount: alternateOrigins.length,
    sha256: result.alternateOriginInventory.sha256,
  });
  assert.deepEqual(result.originRequirements, {
    betaWorkerName,
    reusableTestWorkerName,
    workersSubdomain,
    legacyVersionId: legacyVersionId.toLowerCase(),
    legacyVersionPrefix,
    currentVersionId: currentVersionId.toLowerCase(),
    currentVersionPrefix,
    requiredOriginCount: 5,
    requiredOriginsSha256: result.originRequirements.requiredOriginsSha256,
  });
  assert.equal(result.alternateOriginEvidence.checks.length, alternateOrigins.length * 10);
  assert.ok(result.alternateOriginEvidence.checks.every(check => check.status === 403));
  assert.ok(result.alternateOriginEvidence.checks.every(check => check.originKind === "alternate" && !Object.hasOwn(check, "origin")));
  assert.equal(Object.hasOwn(result, "exactIpEvidence"), false);
  const serialized = JSON.stringify(result);
  for (const origin of alternateOrigins) assert.equal(serialized.includes(origin), false);
  assert.deepEqual(result.alternateOriginEvidence.checks.slice(0, 10).map(check => check.path), [
    "/", "/api/health", "/api/session", "/api/account/status", "/api/dashboard-layouts", "/widget.js",
    "/api/public/license-pass/widget.js", ...result.htmlLinkedEntryAssetPaths,
  ]);
  assert.equal(calls.length, SMOKE_CHECKS.length + alternateOrigins.length * 10);
  assert.ok(calls.every(call => call.method === "GET" && call.redirect === "manual"));
  assert.ok(calls.every(call => !call.headers?.["cf-connecting-ip"] && !call.headers?.["x-forwarded-for"]));
  assert.ok(calls.some(call => call.pathname === "/api/account/status"));
  assert.ok(calls.some(call => call.pathname === "/api/dashboard-layouts"));
  assert.ok(!calls.some(call => call.pathname === "/api/session" && call.origin === BETA_ORIGIN), "acceptance does not sign in");
});

test("acceptance rejects wrong source identity, unhealthy beta and unsafe alternate origins", async () => {
  for (const fault of ["beta-sha-mismatch", "beta-unhealthy"]) {
    await assert.rejects(runBetaAcceptance({ ...evidence, expectedReleaseSha: sha, fetchImpl: mockFetch(fault), log: () => {} }), /BETA_SMOKE_FAILED/);
  }
  for (const fault of ["alternate-open", "alternate-redirect", "alternate-app-on-deny", "alternate-app-404"]) {
    await assert.rejects(runBetaAcceptance({ ...evidence, expectedReleaseSha: sha, fetchImpl: mockFetch(fault), log: () => {} }), /BETA_HTTP_DENIAL_STATUS_REQUIRED|BETA_APP_RESPONSE_ON_BLOCKED_ORIGIN/);
  }
  for (const fault of ["alternate-404", "alternate-410", "alternate-421"]) {
    const result = await runBetaAcceptance({ ...evidence, expectedReleaseSha: sha, fetchImpl: mockFetch(fault), log: () => {} });
    assert.ok(result.alternateOriginEvidence.checks.some(check => check.status === Number(fault.slice("alternate-".length))));
  }
});

test("public acceptance needs no client-IP evidence but still requires the public-policy and complete-origin assertions", async () => {
  const unused = async () => { throw new Error("must not fetch without evidence"); };
  await assert.rejects(runBetaAcceptance({ ...evidence, publicPolicyConfirmed: false, expectedReleaseSha: sha, fetchImpl: unused, log: () => {} }), /BETA_PUBLIC_POLICY_EVIDENCE_REQUIRED/);
  await assert.rejects(runBetaAcceptance({ ...evidence, networkAccess: "exact-ip", expectedReleaseSha: sha, fetchImpl: unused, log: () => {} }), /BETA_PUBLIC_ACCESS_REQUIRED/);
  await assert.rejects(runBetaAcceptance({ expectedReleaseSha: sha, fetchImpl: unused, log: () => {} }), /BETA_PUBLIC_POLICY_EVIDENCE_REQUIRED/);
  await assert.rejects(runBetaAcceptance({ ...evidence, alternateOrigins: [RETIRED_STAGING_ORIGIN], expectedReleaseSha: sha, fetchImpl: unused, log: () => {} }), /BETA_ALTERNATE_ORIGIN_EVIDENCE_REQUIRED/);
  await assert.rejects(runBetaAcceptance({ ...evidence, alternateOriginsComplete: false, expectedReleaseSha: sha, fetchImpl: unused, log: () => {} }), /BETA_ALTERNATE_ORIGIN_INVENTORY_INCOMPLETE/);
  await assert.rejects(runBetaAcceptance({ ...evidence, expectedReleaseSha: undefined, fetchImpl: unused, log: () => {} }), /BETA_EXPECTED_RELEASE_SHA_REQUIRED/);
  await assert.rejects(runBetaAcceptance({ ...evidence, expectedReleaseSha: sha, baseUrl: RETIRED_STAGING_ORIGIN, fetchImpl: unused, log: () => {} }), /BETA_EXACT_ORIGIN_REQUIRED/);
  await assert.rejects(runBetaAcceptance({
    ...evidence,
    alternateOrigins: [...alternateOrigins.slice(0, -1), "https://unrelated.workers.dev"],
    expectedReleaseSha: sha,
    fetchImpl: unused,
    log: () => {},
  }), /BETA_ALTERNATE_ORIGIN_WORKERS_SUBDOMAIN_REQUIRED/);
});
