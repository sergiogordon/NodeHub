import assert from "node:assert/strict";
import { test } from "node:test";
import { BETA_ORIGIN } from "../server/beta-policy.mjs";
import { requiredAlternateOrigins, includeUploadedPreview, assertAlternateInventory, runBetaAcceptance, runBetaDenial } from "./beta-acceptance.mjs";

const sha = "a".repeat(40);
const inventory = { subdomain: "release-test", legacyVersionId: "22222222-2222-4222-8222-222222222222", currentVersionId: "11111111-1111-4111-8111-111111111111" };
const alternates = [...requiredAlternateOrigins(inventory), "https://11111111-nodehub-beta.release-test.workers.dev", "https://22222222-nodehub-staging.release-test.workers.dev"];
function goodOrigin(fault) {
  return async input => {
    const url = new URL(input);
    if (url.origin !== BETA_ORIGIN) return new Response(fault === "alternate-body" ? '<div id="root">' : null, { status: fault === "alternate-open" ? 200 : 404 });
    const headers = { "cache-control": "no-store", "strict-transport-security": "max-age=31536000", "content-type": "application/json" };
    if (url.pathname === "/api/health") return Response.json({ status: "ok", mode: "live", upstream: "session-required", requestId: "synthetic-check" }, { headers: { ...headers, "x-nodehub-release-sha": fault === "sha" ? "b".repeat(40) : sha } });
    if (url.pathname === "/") return new Response('<html><div id="root"></div></html>', { headers: { ...headers, "content-type": "text/html", "content-security-policy": "default-src 'self'; frame-ancestors 'none'", "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } });
    if (["/api/account/status", "/api/dashboard-layouts"].includes(url.pathname)) return Response.json({ error: { code: "SIGN_IN_REQUIRED" } }, { status: fault === "anonymous" ? 200 : 401, headers });
    if (url.pathname === "/api/definitely-not-a-route") return Response.json({ error: { code: "NOT_FOUND" } }, { status: 404, headers });
    return new Response(null, { status: 404, headers });
  };
}

test("beta acceptance checks exact release, retained auth, security policy and real entrypoint inventory", async () => {
  const input = { sha, alternateOrigins: alternates, inventory };
  assert.equal((await runBetaAcceptance({ ...input, fetchImpl: goodOrigin() })).ok, true);
  for (const fault of ["sha", "anonymous", "alternate-open", "alternate-body"]) {
    await assert.rejects(runBetaAcceptance({ ...input, fetchImpl: goodOrigin(fault) }));
  }
  for (const missing of [[], [alternates[0], alternates[0]], ["https://unrelated.example", "https://denied.example"], alternates.slice(0, -1)]) {
    assert.throws(() => assertAlternateInventory(missing, "nodehub-beta", inventory));
  }
  const reused = [...requiredAlternateOrigins(inventory), "https://11111111-nodehub-staging.release-test.workers.dev", "https://22222222-nodehub-staging.release-test.workers.dev"];
  assert.doesNotThrow(() => assertAlternateInventory(reused, "nodehub-staging", inventory));
  assert.throws(() => assertAlternateInventory(reused.slice(0, -1), "nodehub-staging", inventory));
  assert.throws(() => assertAlternateInventory([...reused.slice(0, -1), "https://abcdef12-nodehub-staging.release-test.workers.dev"], "nodehub-staging", inventory), /KNOWN_LEGACY_PREVIEW/);
  assert.throws(() => assertAlternateInventory(reused, "nodehub", inventory));
  for (const bad of [undefined, { ...inventory, subdomain: "elsewhere.example" }, { ...inventory, currentVersionId: "latest" }, { ...inventory, legacyVersionId: "" }, { ...inventory, currentVersionId: inventory.legacyVersionId }]) {
    assert.throws(() => assertAlternateInventory(reused, "nodehub-staging", bad));
  }
  assert.throws(() => assertAlternateInventory(reused.slice(0, 3), "nodehub-staging", inventory), /LEGACY_PREVIEW/);
  for (const alias of ["https://alias-nodehub-beta.release-test.workers.dev:8443", "https://alias-nodehub-beta.release-test.workers.dev/path", "https://alias-nodehub-beta.other-test.workers.dev", "https://nodehub-beta.release-test.workers.dev@evil.example"]) {
    assert.throws(() => assertAlternateInventory([...alternates, alias], "nodehub-beta", inventory));
  }
});

test("outside-IP check cannot succeed when any path is exposed or proxy headers bypass denial", async () => {
  const calls = [];
  const input = { spoofIp: "198.51.100.7" };
  assert.equal((await runBetaDenial({ ...input, fetchImpl: async (url, options) => { calls.push({ url, options }); return new Response(null, { status: 403 }); } })).ok, true);
  assert.equal(calls.length, 5);
  assert.ok(calls.every(call => call.options.headers["cf-connecting-ip"] === input.spoofIp && call.options.redirect === "manual"));
  await assert.rejects(runBetaDenial({ ...input, fetchImpl: async () => new Response(null, { status: 200 }) }), /NON_ALLOWLISTED_IP/);
  await assert.rejects(runBetaDenial({ fetchImpl: async () => { throw new Error("should not fetch"); } }), /EXACT_SPOOF_IP/);
});

test("freshly uploaded preview is assembled without replacing validated operator inventory", async () => {
  const operator = [...requiredAlternateOrigins(inventory), "https://22222222-nodehub-staging.release-test.workers.dev", "https://qa-alias-nodehub-staging.release-test.workers.dev"];
  for (const workerName of ["nodehub-beta", "nodehub-staging"]) {
    const complete = includeUploadedPreview(operator, workerName, inventory);
    assert.deepEqual(complete.slice(0, operator.length), operator);
    assert.equal(complete.length, operator.length + 1);
    assert.doesNotThrow(() => assertAlternateInventory(complete, workerName, inventory));
    assert.equal((await runBetaAcceptance({ sha, workerName, inventory, alternateOrigins: complete, fetchImpl: goodOrigin() })).ok, true);
    assert.deepEqual(includeUploadedPreview(complete, workerName, inventory), complete);
  }
  assert.equal(operator.length, 5, "operator list was not mutated");
  assert.throws(() => includeUploadedPreview([...operator, operator[0]], "nodehub-beta", inventory), /INVENTORY_INVALID/);
  assert.throws(() => includeUploadedPreview(operator, "nodehub", inventory), /WORKER_NAME_INVALID/);
  assert.throws(() => includeUploadedPreview(operator, "nodehub-beta", { ...inventory, currentVersionId: "latest" }), /VERSION_INVENTORY/);
});
