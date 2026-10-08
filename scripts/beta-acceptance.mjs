import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BETA_ORIGIN, normalizeExactIp } from "../server/beta-policy.mjs";
import { runSmoke } from "./cloudflare-smoke.mjs";

// The account subdomain is recorded in the reviewed migration inventory. The
// owner must reverify it and enumerate actual active/legacy version URLs at
// action time; arbitrary denied URLs are not evidence of isolation.
export const REQUIRED_ALTERNATE_ORIGINS = [
  "https://nodehub-beta.nodehub-uno.workers.dev",
  "https://nodehub-staging.nodehub-uno.workers.dev",
  "https://staging.unetworknodes.io",
];
export function assertAlternateInventory(origins, workerName = "nodehub-beta") {
  assert.ok(["nodehub-beta", "nodehub-staging"].includes(workerName), "BETA_WORKER_NAME_INVALID");
  assert.ok(Array.isArray(origins) && new Set(origins).size === origins.length, "BETA_ALTERNATE_INVENTORY_INVALID");
  assert.ok(REQUIRED_ALTERNATE_ORIGINS.every(origin => origins.includes(origin)), "BETA_REQUIRED_ALTERNATE_MISSING");
  assert.ok(origins.includes("https://041850cf-nodehub-staging.nodehub-uno.workers.dev"), "BETA_KNOWN_LEGACY_PREVIEW_MISSING");
  for (const worker of workerName === "nodehub-beta" ? ["beta", "staging"] : ["staging"]) {
    const count = origins.filter(origin => new RegExp(`^https://[a-f0-9]{8}-nodehub-${worker}\\.nodehub-uno\\.workers\\.dev$`).test(origin)).length;
    assert.ok(count >= (workerName === "nodehub-staging" ? 2 : 1), "BETA_VERSION_PREVIEW_MISSING");
  }
  for (const origin of origins) {
    assert.ok(REQUIRED_ALTERNATE_ORIGINS.includes(origin) || /^https:\/\/[a-z0-9-]+-nodehub-(beta|staging)\.nodehub-uno\.workers\.dev$/.test(origin), "BETA_UNRELATED_ALTERNATE_FORBIDDEN");
  }
}

export async function runBetaAcceptance({ sha, alternateOrigins, workerName = "nodehub-beta", fetchImpl = fetch, baseUrl = BETA_ORIGIN } = {}) {
  assert.equal(baseUrl, BETA_ORIGIN, "BETA_EXACT_ORIGIN_REQUIRED");
  assert.match(sha ?? "", /^[a-f0-9]{40}$/, "BETA_RELEASE_SHA_REQUIRED");
  assertAlternateInventory(alternateOrigins, workerName);
  const response = await fetchImpl(`${baseUrl}/api/health`, { redirect: "manual", signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, "BETA_RUNNER_IP_NOT_ALLOWED_OR_UNHEALTHY");
  assert.equal(response.headers.get("x-nodehub-release-sha"), sha, "BETA_RELEASE_MISMATCH");
  const smoke = await runSmoke({ baseUrl, fetchImpl, allowInsecureLoopback: false });
  assert.equal(smoke.ok, true, "BETA_SMOKE_FAILED");
  // Includes current workers.dev, previews and retired staging: no route may
  // disclose the app or APIs even to the allowed tester under another host.
  for (const origin of alternateOrigins) {
    const url = new URL(origin);
    assert.equal(url.protocol, "https:");
    assert.notEqual(url.origin, baseUrl);
    assert.equal(url.href, `${url.origin}/`, "BETA_ALTERNATE_MUST_BE_ORIGIN");
    for (const path of ["/", "/api/health", "/assets/index.js", "/api/session"]) {
      const result = await fetchImpl(`${url.origin}${path}`, { redirect: "manual", signal: AbortSignal.timeout(15000) });
      assert.ok([403, 404, 410, 421].includes(result.status), "BETA_ALTERNATE_EXPOSED");
      // A branded SPA 404 still discloses the app. A disabled workers.dev host
      // may return a Cloudflare 404, but never an app/API success envelope.
      const body = await result.text();
      assert.ok(body.length < 256 * 1024 && !/<div\s+id=["']root["']|\/assets\/|"authenticated"|unetwork-uno-dashboard-bff/.test(body), "BETA_ALTERNATE_DISCLOSES_APP");
    }
  }
  return { ok: true, sha, origin: baseUrl, smoke, alternates: alternateOrigins };
}

// Execute from an existing independent network vantage outside the allowlist.
// Client-supplied Cloudflare and proxy headers must never grant access.
export async function runBetaDenial({ fetchImpl = fetch, spoofIp } = {}) {
  assert.ok(normalizeExactIp(spoofIp), "BETA_DENIAL_EXACT_SPOOF_IP_REQUIRED");
  for (const path of ["/", "/api/health", "/assets/index.js", "/api/session", "/widget.js"]) {
    const response = await fetchImpl(BETA_ORIGIN + path, {
      headers: { "cf-connecting-ip": spoofIp, "x-forwarded-for": spoofIp },
      redirect: "manual", signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, 403, "BETA_NON_ALLOWLISTED_IP_EXPOSED");
    await response.body?.cancel();
  }
  return { ok: true, origin: BETA_ORIGIN, mode: "non-allowlisted-IP" };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = process.argv[2] === "denial" ? await runBetaDenial({ spoofIp: JSON.parse(process.env.NODEHUB_BETA_ALLOWED_IPS ?? "[]")[0] }) : await runBetaAcceptance({ sha: process.env.GITHUB_SHA, workerName: process.env.NODEHUB_BETA_WORKER_NAME || "nodehub-beta", alternateOrigins: JSON.parse(process.env.NODEHUB_BETA_ALTERNATE_ORIGINS ?? "[]") });
  console.log(JSON.stringify(result, null, 2));
}
