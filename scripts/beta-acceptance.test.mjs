import assert from "node:assert/strict";
import { test } from "node:test";
import { BETA_ORIGIN } from "../server/beta-policy.mjs";
import { REQUIRED_ALTERNATE_ORIGINS, assertAlternateInventory, runBetaAcceptance, runBetaDenial } from "./beta-acceptance.mjs";

const sha = "a".repeat(40);
const alternates = [...REQUIRED_ALTERNATE_ORIGINS, "https://12345678-nodehub-beta.nodehub-uno.workers.dev", "https://041850cf-nodehub-staging.nodehub-uno.workers.dev"];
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
  const input = { sha, alternateOrigins: alternates };
  assert.equal((await runBetaAcceptance({ ...input, fetchImpl: goodOrigin() })).ok, true);
  for (const fault of ["sha", "anonymous", "alternate-open", "alternate-body"]) {
    await assert.rejects(runBetaAcceptance({ ...input, fetchImpl: goodOrigin(fault) }));
  }
  for (const missing of [[], [alternates[0], alternates[0]], ["https://unrelated.example", "https://denied.example"], alternates.slice(0, -1)]) {
    assert.throws(() => assertAlternateInventory(missing));
  }
  const reused = [...REQUIRED_ALTERNATE_ORIGINS, "https://12345678-nodehub-staging.nodehub-uno.workers.dev", "https://041850cf-nodehub-staging.nodehub-uno.workers.dev"];
  assert.doesNotThrow(() => assertAlternateInventory(reused, "nodehub-staging"));
  assert.throws(() => assertAlternateInventory(reused.slice(0, -1), "nodehub-staging"));
  assert.throws(() => assertAlternateInventory([...reused.slice(0, -1), "https://abcdef12-nodehub-staging.nodehub-uno.workers.dev"], "nodehub-staging"), /KNOWN_LEGACY_PREVIEW/);
  assert.throws(() => assertAlternateInventory(reused, "nodehub"));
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
