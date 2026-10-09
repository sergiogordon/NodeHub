import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BETA_ORIGIN, normalizeExactIp } from "../server/beta-policy.mjs";
import { runSmoke } from "./cloudflare-smoke.mjs";

// Operator-only account/preview inventory is supplied from live metadata.
// No personal network observation or deployed version is committed here.
export function requiredAlternateOrigins({ subdomain } = {}) {
  assert.match(subdomain ?? "", /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, "BETA_WORKERS_SUBDOMAIN_REQUIRED");
  return [
    `https://nodehub-beta.${subdomain}.workers.dev`,
    `https://nodehub-staging.${subdomain}.workers.dev`,
    "https://staging.unetworknodes.io",
  ];
}
export function includeUploadedPreview(origins, workerName, inventory = {}) {
  requiredAlternateOrigins(inventory);
  assert.ok(["nodehub-beta", "nodehub-staging"].includes(workerName), "BETA_WORKER_NAME_INVALID");
  assert.match(inventory.currentVersionId ?? "", /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/, "BETA_LIVE_VERSION_INVENTORY_REQUIRED");
  assert.ok(Array.isArray(origins) && new Set(origins).size === origins.length, "BETA_ALTERNATE_INVENTORY_INVALID");
  const current = `https://${inventory.currentVersionId.slice(0, 8)}-${workerName}.${inventory.subdomain}.workers.dev`;
  return origins.includes(current) ? [...origins] : [...origins, current];
}
export function assertAlternateInventory(origins, workerName = "nodehub-beta", inventory = {}) {
  assert.ok(["nodehub-beta", "nodehub-staging"].includes(workerName), "BETA_WORKER_NAME_INVALID");
  const required = requiredAlternateOrigins(inventory);
  for (const version of [inventory.legacyVersionId, inventory.currentVersionId]) {
    assert.match(version ?? "", /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/, "BETA_LIVE_VERSION_INVENTORY_REQUIRED");
  }
  assert.ok(Array.isArray(origins) && new Set(origins).size === origins.length, "BETA_ALTERNATE_INVENTORY_INVALID");
  assert.ok(required.every(origin => origins.includes(origin)), "BETA_REQUIRED_ALTERNATE_MISSING");
  const legacy = `https://${inventory.legacyVersionId.slice(0, 8)}-nodehub-staging.${inventory.subdomain}.workers.dev`;
  const current = `https://${inventory.currentVersionId.slice(0, 8)}-${workerName}.${inventory.subdomain}.workers.dev`;
  assert.ok(origins.includes(legacy), "BETA_KNOWN_LEGACY_PREVIEW_MISSING");
  assert.ok(origins.includes(current), "BETA_CURRENT_PREVIEW_MISSING");
  if (workerName === "nodehub-staging") assert.notEqual(current, legacy, "BETA_DISTINCT_VERSION_PREVIEWS_REQUIRED");
  for (const origin of origins) {
    const url = new URL(origin);
    assert.equal(url.protocol, "https:");
    assert.equal(url.port, "", "BETA_ALTERNATE_PORT_FORBIDDEN");
    assert.equal(origin, url.origin, "BETA_ALTERNATE_MUST_BE_CANONICAL_ORIGIN");
    assert.equal(url.href, `${url.origin}/`, "BETA_ALTERNATE_MUST_BE_ORIGIN");
    assert.ok(!url.username && !url.password, "BETA_ALTERNATE_CREDENTIALS_FORBIDDEN");
    const preview = ["nodehub-beta", "nodehub-staging"].some(worker => {
      const suffix = `-${worker}.${inventory.subdomain}.workers.dev`;
      return url.hostname.endsWith(suffix) && /^[a-z0-9-]+$/.test(url.hostname.slice(0, -suffix.length));
    });
    assert.ok(required.includes(origin) || preview, "BETA_UNRELATED_ALTERNATE_FORBIDDEN");
  }
}

export async function runBetaAcceptance({ sha, alternateOrigins, workerName = "nodehub-beta", inventory, fetchImpl = fetch, baseUrl = BETA_ORIGIN } = {}) {
  assert.equal(baseUrl, BETA_ORIGIN, "BETA_EXACT_ORIGIN_REQUIRED");
  assert.match(sha ?? "", /^[a-f0-9]{40}$/, "BETA_RELEASE_SHA_REQUIRED");
  assertAlternateInventory(alternateOrigins, workerName, inventory);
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
  let result;
  if (process.argv[2] === "denial") result = await runBetaDenial({ spoofIp: JSON.parse(process.env.NODEHUB_BETA_ALLOWED_IPS ?? "[]")[0] });
  else {
    const workerName = process.env.NODEHUB_BETA_WORKER_NAME || "nodehub-beta";
    const inventory = { subdomain: process.env.NODEHUB_WORKERS_SUBDOMAIN, legacyVersionId: process.env.NODEHUB_BETA_LEGACY_VERSION_ID, currentVersionId: process.env.NODEHUB_BETA_CURRENT_VERSION_ID };
    const alternateOrigins = includeUploadedPreview(JSON.parse(process.env.NODEHUB_BETA_ALTERNATE_ORIGINS ?? "[]"), workerName, inventory);
    result = await runBetaAcceptance({ sha: process.env.GITHUB_SHA, workerName, inventory, alternateOrigins });
  }
  console.log(JSON.stringify(result, null, 2));
}
