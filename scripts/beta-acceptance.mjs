#!/usr/bin/env node
/**
 * Read-only beta acceptance evidence helpers.
 *
 * Read-only acceptance checks the canonical beta release SHA through the live
 * health response header, protects anonymous account routes, and checks every
 * alternate origin. The public mode additionally requires caller assertions
 * backed by fresh read-only evidence that the test egress is outside the
 * legacy exact-IP allowlist. This helper does not verify Cloudflare settings
 * or authorization state. Alternate origins and all IP values are never
 * returned or logged; receipts identify them only by hashes.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BETA_ORIGIN, normalizeExactIp } from "../server/beta-policy.mjs";
import { MAX_RESPONSE_BYTES, runSmoke } from "./cloudflare-smoke.mjs";

export const RETIRED_STAGING_ORIGIN = "https://staging.unetworknodes.io";
const APP_SIGNATURE = /(?:nodehub|license pass|id=["']root["']|\/api\/health|\/assets\/index-|<script\b)/i;
const WORKER_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const VERSION_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const VERSION_PREFIX = /^[a-f0-9]{1,32}$/i;
const DENIAL_STATUSES = new Set([403, 404, 410, 421]);
const STATIC_DENIAL_PATHS = Object.freeze([
  "/",
  "/api/health",
  "/api/session",
  "/api/account/status",
  "/api/dashboard-layouts",
  "/widget.js",
  "/api/public/license-pass/widget.js",
]);
const ASSET_PATH = /^\/assets\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:js|css|svg|ico|png|webp|gif|jpe?g)$/i;
const ROOT_FAVICON_PATH = /^\/favicon\.(?:svg|ico|png|webp|gif|jpe?g)$/i;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function digestList(values) {
  return sha256(JSON.stringify([...values].sort()));
}

function workerOrigin(workerName, workersSubdomain) {
  return `https://${workerName}.${workersSubdomain}.workers.dev`;
}

function isAccountWorkersOrigin(url, workersSubdomain) {
  const labels = url.hostname.split(".");
  return labels.length === 4
    && WORKER_LABEL.test(labels[0])
    && labels[1] === workersSubdomain
    && labels[2] === "workers"
    && labels[3] === "dev";
}

function versionOrigin({ versionId, versionPrefix, workerName, workersSubdomain, errorPrefix }) {
  assert.match(versionId ?? "", VERSION_ID, `${errorPrefix}_VERSION_ID_REQUIRED`);
  assert.match(versionPrefix ?? "", VERSION_PREFIX, `${errorPrefix}_VERSION_PREFIX_REQUIRED`);
  assert.ok(versionId.replaceAll("-", "").toLowerCase().startsWith(versionPrefix.toLowerCase()), `${errorPrefix}_VERSION_PREFIX_MISMATCH`);
  const versionLabel = `${versionPrefix.toLowerCase()}-${workerName}`;
  assert.ok(versionLabel.length <= 63, `${errorPrefix}_VERSION_HOST_TOO_LONG`);
  return `https://${versionLabel}.${workersSubdomain}.workers.dev`;
}

function readEvidence({
  networkAccess = "exact-ip",
  allowedIps,
  allowedIpsAuthorized,
  legacyAllowedIps,
  legacyAllowedIpsAuthorized,
  publicPolicyConfirmed,
  outsideLegacyIp,
  outsideLegacyIpObserved,
  alternateOrigins,
  alternateOriginsComplete,
  betaWorkerName,
  reusableTestWorkerName,
  workersSubdomain,
  legacyVersionId,
  legacyVersionPrefix,
  currentVersionId,
  currentVersionPrefix,
}) {
  let networkEvidence;
  if (networkAccess === "exact-ip") {
    assert.ok(Array.isArray(allowedIps) && allowedIps.length > 0 && allowedIps.length <= 4, "BETA_EXACT_IP_EVIDENCE_REQUIRED");
    assert.equal(allowedIpsAuthorized, true, "BETA_EXACT_IP_AUTHORIZATION_REQUIRED");
    const normalizedIps = allowedIps.map(normalizeExactIp);
    assert.ok(normalizedIps.every(Boolean), "BETA_EXACT_IP_EVIDENCE_INVALID");
    assert.equal(new Set(normalizedIps).size, normalizedIps.length, "BETA_EXACT_IP_EVIDENCE_DUPLICATE");
    networkEvidence = {
      allowedIps: Object.freeze(normalizedIps),
      exactIpEvidence: Object.freeze({ mode: "exact-ip", operatorAssertedAuthorized: true, independentlyVerified: false, count: normalizedIps.length, sha256: digestList(normalizedIps) }),
    };
  } else if (networkAccess === "public") {
    assert.equal(publicPolicyConfirmed, true, "BETA_PUBLIC_POLICY_EVIDENCE_REQUIRED");
    assert.equal(allowedIps, undefined, "BETA_PUBLIC_IP_LIST_FORBIDDEN");
    assert.ok(Array.isArray(legacyAllowedIps) && legacyAllowedIps.length > 0 && legacyAllowedIps.length <= 4, "BETA_LEGACY_IP_EVIDENCE_REQUIRED");
    assert.equal(legacyAllowedIpsAuthorized, true, "BETA_LEGACY_IP_AUTHORIZATION_REQUIRED");
    const normalizedLegacyIps = legacyAllowedIps.map(normalizeExactIp);
    assert.ok(normalizedLegacyIps.every(Boolean), "BETA_LEGACY_IP_EVIDENCE_INVALID");
    assert.equal(new Set(normalizedLegacyIps).size, normalizedLegacyIps.length, "BETA_LEGACY_IP_EVIDENCE_DUPLICATE");
    assert.equal(outsideLegacyIpObserved, true, "BETA_OUTSIDE_LEGACY_IP_OBSERVATION_REQUIRED");
    const normalizedOutsideIp = normalizeExactIp(outsideLegacyIp);
    assert.ok(normalizedOutsideIp, "BETA_OUTSIDE_LEGACY_IP_INVALID");
    assert.ok(!normalizedLegacyIps.includes(normalizedOutsideIp), "BETA_TEST_EGRESS_MUST_BE_OUTSIDE_LEGACY_ALLOWLIST");
    networkEvidence = {
      publicNetworkEvidence: Object.freeze({
        mode: "public",
        operatorAssertedLivePolicy: true,
        operatorAssertedLegacyConfig: true,
        operatorAssertedOutsideEgress: true,
        independentlyVerified: false,
        legacyAllowlistCount: normalizedLegacyIps.length,
        legacyAllowlistSha256: digestList(normalizedLegacyIps),
        outsideEgressSha256: sha256(normalizedOutsideIp),
      }),
    };
  } else {
    assert.fail("BETA_NETWORK_ACCESS_INVALID");
  }

  assert.match(betaWorkerName ?? "", WORKER_LABEL, "BETA_WORKER_NAME_REQUIRED");
  assert.match(reusableTestWorkerName ?? "", WORKER_LABEL, "BETA_REUSABLE_TEST_WORKER_NAME_REQUIRED");
  assert.match(workersSubdomain ?? "", WORKER_LABEL, "BETA_WORKERS_SUBDOMAIN_REQUIRED");

  const legacyOrigin = versionOrigin({
    versionId: legacyVersionId,
    versionPrefix: legacyVersionPrefix,
    workerName: reusableTestWorkerName,
    workersSubdomain,
    errorPrefix: "BETA_LEGACY",
  });
  const currentOrigin = versionOrigin({
    versionId: currentVersionId,
    versionPrefix: currentVersionPrefix,
    workerName: betaWorkerName,
    workersSubdomain,
    errorPrefix: "BETA_CURRENT",
  });
  assert.notEqual(legacyVersionId.toLowerCase(), currentVersionId.toLowerCase(), "BETA_VERSION_IDS_MUST_DIFFER");
  const normalizedLegacyPrefix = legacyVersionPrefix.toLowerCase();
  const normalizedCurrentPrefix = currentVersionPrefix.toLowerCase();
  assert.ok(!normalizedLegacyPrefix.startsWith(normalizedCurrentPrefix)
    && !normalizedCurrentPrefix.startsWith(normalizedLegacyPrefix), "BETA_VERSION_PREFIXES_MUST_DIFFER");

  const requiredOrigins = [...new Set([
    RETIRED_STAGING_ORIGIN,
    workerOrigin(betaWorkerName, workersSubdomain),
    workerOrigin(reusableTestWorkerName, workersSubdomain),
    legacyOrigin,
    currentOrigin,
  ])];
  assert.ok(Array.isArray(alternateOrigins) && alternateOrigins.length >= requiredOrigins.length, "BETA_ALTERNATE_ORIGIN_EVIDENCE_REQUIRED");
  assert.equal(alternateOriginsComplete, true, "BETA_ALTERNATE_ORIGIN_INVENTORY_INCOMPLETE");
  const origins = alternateOrigins.map((value) => {
    assert.equal(typeof value, "string", "BETA_ALTERNATE_ORIGIN_INVALID");
    let url;
    try { url = new URL(value); } catch { assert.fail("BETA_ALTERNATE_ORIGIN_INVALID"); }
    assert.equal(url.protocol, "https:", "BETA_ALTERNATE_ORIGIN_MUST_USE_HTTPS");
    assert.ok(url.origin === value, "BETA_ALTERNATE_ORIGIN_MUST_BE_CANONICAL");
    assert.equal(url.pathname, "/", "BETA_ALTERNATE_ORIGIN_MUST_NOT_HAVE_PATH");
    assert.equal(url.search, "", "BETA_ALTERNATE_ORIGIN_MUST_NOT_HAVE_QUERY");
    assert.equal(url.hash, "", "BETA_ALTERNATE_ORIGIN_MUST_NOT_HAVE_FRAGMENT");
    assert.equal(url.username, "", "BETA_ALTERNATE_ORIGIN_CREDENTIALS_FORBIDDEN");
    assert.equal(url.password, "", "BETA_ALTERNATE_ORIGIN_CREDENTIALS_FORBIDDEN");
    assert.notEqual(value, BETA_ORIGIN, "BETA_ORIGIN_IS_NOT_AN_ALTERNATE");
    assert.ok(value === RETIRED_STAGING_ORIGIN || isAccountWorkersOrigin(url, workersSubdomain), "BETA_ALTERNATE_ORIGIN_WORKERS_SUBDOMAIN_REQUIRED");
    return url.origin;
  });
  assert.equal(new Set(origins).size, origins.length, "BETA_ALTERNATE_ORIGIN_DUPLICATE");
  for (const requiredOrigin of requiredOrigins) {
    assert.ok(origins.includes(requiredOrigin), "BETA_REQUIRED_ALTERNATE_ORIGIN_MISSING");
  }

  const workerEvidence = Object.freeze({
    betaWorkerName,
    reusableTestWorkerName,
    workersSubdomain,
    legacyVersionId: legacyVersionId.toLowerCase(),
    legacyVersionPrefix: legacyVersionPrefix.toLowerCase(),
    currentVersionId: currentVersionId.toLowerCase(),
    currentVersionPrefix: currentVersionPrefix.toLowerCase(),
  });
  return Object.freeze({
    ...networkEvidence,
    alternateOrigins: Object.freeze(origins),
    originRequirements: Object.freeze({
      ...workerEvidence,
      requiredOriginCount: requiredOrigins.length,
      requiredOriginsSha256: digestList(requiredOrigins),
    }),
    alternateOriginInventory: Object.freeze({
      operatorAssertedComplete: true,
      independentlyVerified: false,
      originCount: origins.length,
      sha256: digestList(origins),
    }),
  });
}

async function boundedText(response) {
  const declared = response.headers.get("content-length");
  const declaredLength = declared === null ? null : Number(declared);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new Error("BETA_RESPONSE_TOO_LARGE");
  }
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error("BETA_RESPONSE_TOO_LARGE");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function htmlAttribute(tag, name) {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? null;
}

function safeLinkedAssetPath(value, kind) {
  if (!value) return null;
  let url;
  try { url = new URL(value, BETA_ORIGIN); } catch { return null; }
  if (url.origin !== BETA_ORIGIN || url.username || url.password || url.search || url.hash) return null;
  const path = url.pathname;
  const underAssets = ASSET_PATH.test(path);
  const rootIcon = ROOT_FAVICON_PATH.test(path);
  if (kind === "javascript" && underAssets && /\.js$/i.test(path)) return path;
  if (kind === "stylesheet" && underAssets && /\.css$/i.test(path)) return path;
  if (kind === "icon" && (underAssets || rootIcon) && /\.(?:svg|ico|png|webp|gif|jpe?g)$/i.test(path)) return path;
  return null;
}

// Enumerate only same-origin assets directly linked from the root HTML. This
// does not traverse CSS imports or lazy-loaded JavaScript chunks.
function htmlLinkedEntryAssetPathsFromHtml(html) {
  const paths = new Set();
  for (const match of html.matchAll(/<script\b[^>]*>/gi)) {
    const path = safeLinkedAssetPath(htmlAttribute(match[0], "src"), "javascript");
    if (path) paths.add(path);
  }
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (htmlAttribute(match[0], "rel") ?? "").toLowerCase().split(/\s+/);
    const href = htmlAttribute(match[0], "href");
    if (rel.includes("stylesheet")) {
      const path = safeLinkedAssetPath(href, "stylesheet");
      if (path) paths.add(path);
    }
    if (rel.includes("icon") || rel.includes("apple-touch-icon") || rel.includes("mask-icon")) {
      const path = safeLinkedAssetPath(href, "icon");
      if (path) paths.add(path);
    }
  }
  const pathsArray = [...paths].sort();
  assert.ok(pathsArray.some((path) => /\.js$/i.test(path)), "BETA_APP_ENTRY_JS_PATH_UNAVAILABLE");
  return Object.freeze(pathsArray);
}

function validateHtmlLinkedEntryAssetPaths(paths) {
  assert.ok(Array.isArray(paths) && paths.length > 0, "BETA_HTML_LINKED_ASSET_PATHS_REQUIRED");
  const normalized = paths.map((path) => {
    assert.equal(typeof path, "string", "BETA_HTML_LINKED_ASSET_PATH_INVALID");
    assert.ok(ASSET_PATH.test(path) || ROOT_FAVICON_PATH.test(path), "BETA_HTML_LINKED_ASSET_PATH_INVALID");
    assert.equal(path.includes(".."), false, "BETA_HTML_LINKED_ASSET_PATH_INVALID");
    return path;
  });
  assert.ok(normalized.some((path) => /\.js$/i.test(path)), "BETA_APP_ENTRY_JS_PATH_REQUIRED");
  assert.equal(new Set(normalized).size, normalized.length, "BETA_HTML_LINKED_ASSET_PATH_DUPLICATE");
  return Object.freeze(normalized);
}

function originPathEvidence(originKind, originIndex, origin, pathIndex, path, status) {
  return Object.freeze({ originKind, originIndex, originSha256: sha256(origin), pathIndex, path, status });
}

async function readBlockedOrigin({ origin, originKind, originIndex, path, pathIndex, fetchImpl, headers = {}, allowedStatuses = DENIAL_STATUSES }) {
  let response;
  let text;
  try {
    response = await fetchImpl(`${origin}${path}`, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    text = await boundedText(response);
  } catch {
    // Fetch exceptions may contain the full URL. Never surface them for an
    // alternate origin, including through an assertion message or CLI output.
    throw new Error(`BETA_ORIGIN_REQUEST_FAILED:${originIndex}:${pathIndex}`);
  }
  assert.ok(allowedStatuses.has(response.status), `BETA_HTTP_DENIAL_STATUS_REQUIRED:${originIndex}:${pathIndex}:${response.status}`);
  assert.equal(APP_SIGNATURE.test(text), false, `BETA_APP_RESPONSE_ON_BLOCKED_ORIGIN:${originIndex}:${pathIndex}`);
  return originPathEvidence(originKind, originIndex, origin, pathIndex, path, response.status);
}

/**
 * Canonical-host read-only acceptance. The response header checked by
 * runSmoke ties the live canonical beta health response to expectedReleaseSha.
 * This does not read or attest mutable Cloudflare settings or D1 state.
 */
export async function runBetaAcceptance({
  expectedReleaseSha,
  networkAccess = "exact-ip",
  allowedIps,
  allowedIpsAuthorized,
  legacyAllowedIps,
  legacyAllowedIpsAuthorized,
  publicPolicyConfirmed,
  outsideLegacyIp,
  outsideLegacyIpObserved,
  alternateOrigins,
  alternateOriginsComplete,
  betaWorkerName,
  reusableTestWorkerName,
  workersSubdomain,
  legacyVersionId,
  legacyVersionPrefix,
  currentVersionId,
  currentVersionPrefix,
  fetchImpl = globalThis.fetch,
  baseUrl = BETA_ORIGIN,
  log = console.log,
} = {}) {
  assert.equal(baseUrl, BETA_ORIGIN, "BETA_EXACT_ORIGIN_REQUIRED");
  assert.match(expectedReleaseSha ?? "", /^[a-f0-9]{40}$/, "BETA_EXPECTED_RELEASE_SHA_REQUIRED");
  const evidence = readEvidence({
    networkAccess,
    allowedIps,
    allowedIpsAuthorized,
    legacyAllowedIps,
    legacyAllowedIpsAuthorized,
    publicPolicyConfirmed,
    outsideLegacyIp,
    outsideLegacyIpObserved,
    alternateOrigins,
    alternateOriginsComplete,
    betaWorkerName,
    reusableTestWorkerName,
    workersSubdomain,
    legacyVersionId,
    legacyVersionPrefix,
    currentVersionId,
    currentVersionPrefix,
  });

  let rootHtml = "";
  const observeRoot = async (input, init) => {
    const response = await fetchImpl(input, init);
    let url;
    try { url = new URL(typeof input === "string" ? input : input.url); } catch { return response; }
    if (url.origin === BETA_ORIGIN && url.pathname === "/" && response.ok) rootHtml = await boundedText(response.clone());
    return response;
  };
  const smoke = await runSmoke({
    baseUrl: BETA_ORIGIN,
    expectedReleaseSha,
    fetchImpl: observeRoot,
    allowInsecureLoopback: false,
    log,
  });
  assert.equal(smoke.ok, true, "BETA_SMOKE_FAILED");
  const htmlLinkedEntryAssetPaths = htmlLinkedEntryAssetPathsFromHtml(rootHtml);

  const checks = [];
  const surfaces = [...STATIC_DENIAL_PATHS, ...htmlLinkedEntryAssetPaths];
  for (let originIndex = 0; originIndex < evidence.alternateOrigins.length; originIndex += 1) {
    const origin = evidence.alternateOrigins[originIndex];
    for (let pathIndex = 0; pathIndex < surfaces.length; pathIndex += 1) {
      checks.push(await readBlockedOrigin({ origin, originKind: "alternate", originIndex, path: surfaces[pathIndex], pathIndex, fetchImpl }));
    }
  }
  return Object.freeze({
    ok: true,
    origin: BETA_ORIGIN,
    expectedReleaseSha,
    releaseShaEvidence: Object.freeze({ source: "x-nodehub-release-sha", matched: true }),
    ...(evidence.exactIpEvidence ? { exactIpEvidence: evidence.exactIpEvidence } : {}),
    ...(evidence.publicNetworkEvidence ? { publicNetworkEvidence: evidence.publicNetworkEvidence } : {}),
    alternateOriginInventory: evidence.alternateOriginInventory,
    originRequirements: evidence.originRequirements,
    alternateOriginEvidence: Object.freeze({ checks: Object.freeze(checks) }),
    htmlLinkedEntryAssetPaths,
    smoke,
  });
}

/**
 * Outsider denial check. It does not verify or return a release SHA. Every
 * authorized IP is spoofed on canonical beta, and every listed alternate
 * origin must return an observed no-app denial status (403, 404, 410, or 421)
 * for each tested route. This does not
 * attribute that response to a specific WAF rule.
 * `alternateOriginsComplete` is an operator assertion, not independent proof
 * that the additional alias/history inventory is exhaustive. Required base
 * and current/legacy version origins are derived from the supplied verified
 * Worker/version receipt fields. Entry asset paths are operator
 * supplied CLI input, not cryptographically bound to a prior acceptance run.
 */
export async function runBetaDenial({
  networkAccess = "exact-ip",
  allowedIps,
  allowedIpsAuthorized,
  alternateOrigins,
  alternateOriginsComplete,
  betaWorkerName,
  reusableTestWorkerName,
  workersSubdomain,
  legacyVersionId,
  legacyVersionPrefix,
  currentVersionId,
  currentVersionPrefix,
  htmlLinkedEntryAssetPaths,
  fetchImpl = globalThis.fetch,
} = {}) {
  assert.equal(networkAccess, "exact-ip", "BETA_EXACT_IP_MODE_REQUIRED");
  const evidence = readEvidence({
    networkAccess,
    allowedIps,
    allowedIpsAuthorized,
    alternateOrigins,
    alternateOriginsComplete,
    betaWorkerName,
    reusableTestWorkerName,
    workersSubdomain,
    legacyVersionId,
    legacyVersionPrefix,
    currentVersionId,
    currentVersionPrefix,
  });
  const assets = validateHtmlLinkedEntryAssetPaths(htmlLinkedEntryAssetPaths);
  const surfaces = [...STATIC_DENIAL_PATHS, ...assets];
  const checks = [];

  for (let ipIndex = 0; ipIndex < evidence.allowedIps.length; ipIndex += 1) {
    const allowedIp = evidence.allowedIps[ipIndex];
    for (let pathIndex = 0; pathIndex < surfaces.length; pathIndex += 1) {
      const path = surfaces[pathIndex];
      const headers = { "cf-connecting-ip": allowedIp, "x-forwarded-for": allowedIp };
      const check = await readBlockedOrigin({ origin: BETA_ORIGIN, originKind: "canonical-beta", originIndex: 0, path, pathIndex, fetchImpl, headers, allowedStatuses: new Set([403]) });
      checks.push(Object.freeze({ ...check, ipIndex }));
    }
  }
  for (let originIndex = 0; originIndex < evidence.alternateOrigins.length; originIndex += 1) {
    const origin = evidence.alternateOrigins[originIndex];
    for (let pathIndex = 0; pathIndex < surfaces.length; pathIndex += 1) {
      checks.push(await readBlockedOrigin({ origin, originKind: "alternate", originIndex, path: surfaces[pathIndex], pathIndex, fetchImpl }));
    }
  }
  return Object.freeze({
    ok: true,
    mode: "outsider-denial",
    exactIpEvidence: evidence.exactIpEvidence,
    alternateOriginInventory: evidence.alternateOriginInventory,
    originRequirements: evidence.originRequirements,
    checks: Object.freeze(checks),
  });
}

function envJson(name) {
  assert.ok(process.env[name], `${name}_REQUIRED`);
  try { return JSON.parse(process.env[name]); } catch { assert.fail(`${name}_INVALID_JSON`); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const evidence = {
      networkAccess: process.env.NODEHUB_BETA_NETWORK_ACCESS ?? "exact-ip",
      allowedIps: process.env.NODEHUB_BETA_ALLOWED_IPS ? envJson("NODEHUB_BETA_ALLOWED_IPS") : undefined,
      allowedIpsAuthorized: process.env.NODEHUB_BETA_ALLOWED_IPS_AUTHORIZED === "true",
      legacyAllowedIps: process.env.NODEHUB_BETA_LEGACY_ALLOWED_IPS ? envJson("NODEHUB_BETA_LEGACY_ALLOWED_IPS") : undefined,
      legacyAllowedIpsAuthorized: process.env.NODEHUB_BETA_LEGACY_ALLOWED_IPS_AUTHORIZED === "true",
      publicPolicyConfirmed: process.env.NODEHUB_BETA_PUBLIC_POLICY_CONFIRMED === "true",
      outsideLegacyIp: process.env.NODEHUB_BETA_OUTSIDE_LEGACY_IP,
      outsideLegacyIpObserved: process.env.NODEHUB_BETA_OUTSIDE_LEGACY_IP_OBSERVED === "true",
      alternateOrigins: envJson("NODEHUB_BETA_ALTERNATE_ORIGINS"),
      alternateOriginsComplete: process.env.NODEHUB_BETA_ALTERNATE_ORIGINS_COMPLETE === "true",
      betaWorkerName: process.env.NODEHUB_BETA_WORKER_NAME,
      reusableTestWorkerName: process.env.NODEHUB_BETA_REUSABLE_TEST_WORKER_NAME,
      workersSubdomain: process.env.NODEHUB_WORKERS_SUBDOMAIN,
      legacyVersionId: process.env.NODEHUB_BETA_LEGACY_VERSION_ID,
      legacyVersionPrefix: process.env.NODEHUB_BETA_LEGACY_VERSION_PREFIX,
      currentVersionId: process.env.NODEHUB_BETA_CURRENT_VERSION_ID,
      currentVersionPrefix: process.env.NODEHUB_BETA_CURRENT_VERSION_PREFIX,
    };
    // Manual denial asset-path evidence is operator supplied; it is not a
    // signed or cryptographically linked acceptance receipt.
    const result = process.argv[2] === "denial"
      ? await runBetaDenial({ ...evidence, htmlLinkedEntryAssetPaths: envJson("NODEHUB_BETA_HTML_LINKED_ENTRY_ASSET_PATHS") })
      : await runBetaAcceptance({ ...evidence, expectedReleaseSha: process.env.NODEHUB_BETA_EXPECTED_SHA });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(`Beta acceptance failed: ${error.message}`);
    process.exitCode = 1;
  }
}
