#!/usr/bin/env node
/**
 * Public-origin acceptance for the Cloudflare deployment.
 *
 * This is the execution half of plan tasks 10 and 17: it drives the deployed
 * Worker over HTTPS exactly as a browser does, from an origin that is not
 * loopback, and it signs with a real secp256k1 key rather than a bogus one.
 *
 * Two phases, because "sessions survive a redeploy" cannot be observed inside
 * one process:
 *
 *   node scripts/cloudflare-acceptance.mjs                  # sign in, save state
 *   npx wrangler deploy --env production                    # fresh isolates
 *   ACCEPT_RESUME=1 node scripts/cloudflare-acceptance.mjs  # the cookie still works
 *
 * Usage:
 *   node scripts/cloudflare-acceptance.mjs https://staging.example  # target
 *   ACCEPT_BASE_URL=https://staging.example node scripts/...   # any origin
 *   ACCEPT_PRIVATE_KEY=0x... node scripts/...                  # reuse a wallet
 *   ACCEPT_STATE_FILE=/tmp/state.json node scripts/...         # resume location
 *   ACCEPT_PRINT_TARGET=1 node scripts/...                     # print target, exit
 *
 * The generated key is printed so a run can be repeated against the same
 * account; it is a throwaway test identity and must never hold value.
 */

import { readFileSync, writeFileSync, writeSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { acceptanceBaseUrl, acceptanceStateFile } from "./acceptance-target.mjs";
import { assertAppEnvelope } from "../server/schemas.mjs";
import { LICENSE_DIRECTORY_SNAPSHOT_MAX_AGE_MS } from "../server/license-directory.mjs";

const BASE = acceptanceBaseUrl(process.env.ACCEPT_BASE_URL, process.argv.slice(2)[0]);
const ORIGIN = new URL(BASE).origin;
const SECURE_ORIGIN = ORIGIN.startsWith("https:");
const CHAIN_ID = Number(process.env.ACCEPT_CHAIN_ID ?? 8453);
const TIMEOUT_MS = Number(process.env.ACCEPT_TIMEOUT_MS ?? 30000);
const STATE_FILE = acceptanceStateFile(BASE, process.env.ACCEPT_STATE_FILE);
const RESUME = process.env.ACCEPT_RESUME === "1";

function targetHeader() {
  return `\n=== ${BASE}${RESUME ? " (resume)" : ""} ===\n`;
}

// A side-effect-free way to read the resolved target: print the same header a
// real run prints and stop. This sits before the state file is read, before a
// wallet is constructed, and before the first request, so the flag can only
// ever print. `writeSync` keeps the one line from being truncated by
// `process.exit` when stdout is a pipe.
if (process.env.ACCEPT_PRINT_TARGET === "1") {
  writeSync(1, targetHeader());
  process.exit(0);
}

const results = [];
let failures = 0;

function record(name, ok, detail) {
  const safeDetail = detail === undefined || detail === null ? detail : String(detail).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A").replaceAll(":", "%3A").replaceAll(",", "%2C");
  results.push({ name, ok, detail: safeDetail });
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${safeDetail ? ` - ${safeDetail}` : ""}`);
}

function jar(seed) {
  const cookies = new Map(seed ? Object.entries(seed) : []);
  return {
    entries: () => Object.fromEntries(cookies),
    header: () => [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; "),
    clear: () => cookies.clear(),
    absorb(response) {
      const raw = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
      for (const line of raw) {
        const pair = line.split(";")[0];
        const at = pair.indexOf("=");
        const name = pair.slice(0, at).trim();
        const value = pair.slice(at + 1).trim();
        if (value === "") cookies.delete(name);
        else cookies.set(name, value);
      }
      return raw;
    },
  };
}

async function call(path, { method = "GET", cookie, origin = ORIGIN, body, headers = {}, base = BASE } = {}) {
  const requestHeaders = { ...headers };
  if (origin) requestHeaders.origin = origin;
  if (cookie) requestHeaders.cookie = cookie;
  if (body !== undefined) requestHeaders["content-type"] = "application/json";
  const response = await fetch(`${base}${path}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not every route is JSON */ }
  return { response, status: response.status, headers: response.headers, text, json };
}

// The exact paths the browser client uses, so this exercises the real contract
// instead of a guessed one.
const ACCOUNT_READS = [
  "/api/account/status",
  "/api/dashboard/summary",
  "/api/licenses?page=1",
  // The account-wide catalog and the compact progress route the Licenses page
  // actually reads. Without these the wallet-signed lane never touched the
  // durable index it is supposed to gate, and a broken build/serve path would
  // have shipped behind a green acceptance run.
  "/api/licenses/inventory",
  "/api/licenses/index",
  "/api/licenses/search?q=zzz",
  "/api/rewards/allocations?page=1",
  "/api/rewards/withdrawals?page=1",
  "/api/statistics/earning-licenses",
  "/api/statistics/fleet-performance",
  "/api/reference/bridge-config",
  "/api/reference/kyc-countries",
  // The account-owned Overview layouts. This is the one route the operator
  // writes, so the round trip below is what proves the deployed Worker and D1
  // actually store and return it rather than only answering the read.
  "/api/dashboard-layouts",
  // These reads prove that the automation routes can reach the migrated D1
  // schema on the deployed Worker, while scheduled reward review stays gated.
  "/api/automation/status",
  "/api/automation/preferences",
  "/api/reward-review/summary",
];

const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const safeInteger = value => Number.isSafeInteger(value);
const validTimestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.now() + 60_000;
const freshTimestamp = value => validTimestamp(value) && Date.now() - Date.parse(value) <= LICENSE_DIRECTORY_SNAPSHOT_MAX_AGE_MS;

function validReadEnvelope(route, body) {
  if (!isObject(body) || body.version !== 1 || body.route !== route || body.state !== "ok" || !isObject(body.data)) return false;
  try {
    // APP_READ_ROUTES are checked by the same source-order validator used by
    // the BFF. Local automation/layout routes have no APP_READ_ROUTES entry,
    // so they use the explicit envelope checks above and their own data shape.
    if (["/api/account/status", "/api/dashboard/summary", "/api/licenses", "/api/licenses/inventory", "/api/licenses/index", "/api/licenses/search", "/api/licenses/groups", "/api/rewards/allocations", "/api/rewards/withdrawals", "/api/statistics/earning-licenses", "/api/statistics/fleet-performance", "/api/reference/bridge-config", "/api/reference/kyc-countries"].includes(route)) assertAppEnvelope(route, body);
  } catch {
    return false;
  }
  if (Array.isArray(body.sources) && body.sources.some(source => !isObject(source) || source.state !== "ok")) return false;
  return true;
}

function healthyAccountRead(path, read) {
  const route = path.split("?", 1)[0];
  const body = read.json;
  if (read.status !== 200 || !validReadEnvelope(route, body)) return false;
  const data = body.data;
  switch (route) {
    case "/api/account/status":
      return ["kyc", "wallet", "messaging", "optedIn"].every(key => hasOwn(data, key));
    case "/api/dashboard/summary":
      return isObject(data.token) && isObject(data.rewardWindows) && Array.isArray(data.daily) && Array.isArray(data.withdrawals) && isObject(data.bridge)
        && ["balanceMicros", "pendingMicros", "recordedMicros"].every(key => hasOwn(data, key));
    case "/api/licenses":
      return Array.isArray(data.licenses) && Array.isArray(data.groups) && hasOwn(data, "summary") && hasOwn(data, "activationCredits") && isObject(data.pagination);
    case "/api/licenses/inventory":
      return Array.isArray(data.licenses) && Array.isArray(data.groups) && isObject(data.coverage)
        && data.coverage.state === "complete" && data.coverage.detailsComplete !== false && freshTimestamp(data.coverage.indexedAt)
        && isObject(data.counts);
    case "/api/licenses/index":
      return data.phase === "ready" && data.detailsComplete === true && safeInteger(data.indexedCount) && (data.providerTotal === null || safeInteger(data.providerTotal)) && freshTimestamp(data.indexedAt);
    case "/api/licenses/search":
      return Array.isArray(data.licenses) && isObject(data.pagination) && isObject(data.coverage) && data.coverage.state === "complete";
    case "/api/licenses/groups":
      return Array.isArray(data.groups) && isObject(data.coverage) && data.coverage.state === "complete";
    case "/api/rewards/allocations":
      return Array.isArray(data.allocations) && isObject(data.pagination);
    case "/api/rewards/withdrawals":
      return Array.isArray(data.withdrawals) && isObject(data.pagination);
    case "/api/statistics/earning-licenses":
      return data.coverage === "complete" && ["totalLicenses", "last24h", "last7Days", "last30Days"].every(key => safeInteger(data[key])) && validTimestamp(data.fetchedAt);
    case "/api/statistics/fleet-performance":
      return data.coverage === "complete" && safeInteger(data.totalLicenses) && Array.isArray(data.rows) && validTimestamp(data.fetchedAt);
    case "/api/reference/bridge-config":
      return Array.isArray(data.chains);
    case "/api/reference/kyc-countries":
      return Array.isArray(data.countries);
    case "/api/dashboard-layouts":
      return safeInteger(data.revision) && isObject(data.config) && Array.isArray(data.config.dashboards);
    case "/api/automation/status":
      return isObject(data.preferences) && typeof data.providerSemanticsVerified === "boolean" && Array.isArray(data.recentRuns);
    case "/api/reward-review/summary":
      return ["openCaseCount", "unreportedCaseCount", "waitingForSupportCount"].every(key => safeInteger(data[key])) && typeof data.providerSemanticsVerified === "boolean";
    default:
      return false;
  }
}

console.log(targetHeader());

// ---------------------------------------------------------------------------
// Resume phase: the cookie from the previous process must still authenticate
// after the Worker was redeployed. That is what "sessions survive a deploy"
// means in practice.
// ---------------------------------------------------------------------------
if (RESUME) {
  const state = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  const browser = jar(state.cookies);
  console.log(`resuming wallet ${state.walletAddress} from ${STATE_FILE}\n`);

  const session = await call("/api/session", { cookie: browser.header() });
  record(
    "the session survives a Worker redeploy",
    session.status === 200 && session.json?.data?.authenticated === true && session.json?.data?.walletAddress?.toLowerCase() === state.walletAddress.toLowerCase(),
    `status=${session.status} authenticated=${session.json?.data?.authenticated}`,
  );

  for (const path of ACCOUNT_READS) {
    const read = await call(path, { cookie: browser.header() });
    record(`GET ${path} still answers after the redeploy`, read.status === 200, `status=${read.status} state=${read.json?.state ?? read.json?.error?.code ?? "unknown"}`);
    record(`GET ${path} returns a complete validated envelope`, healthyAccountRead(path, read), `state=${read.json?.state ?? "missing"} phase=${read.json?.data?.phase ?? "n/a"}`);
  }

  const logout = await call("/api/auth/logout", { method: "POST", cookie: browser.header(), body: {} });
  browser.absorb(logout.response);
  record("POST /api/auth/logout revokes upstream", logout.status === 200 && logout.json?.upstreamRevoked === true, `${logout.status} revoked=${logout.json?.upstreamRevoked}`);

  const after = await call("/api/session", { cookie: browser.header() });
  record("GET /api/session is anonymous after sign-out", after.status === 200 && after.json?.data?.authenticated === false, `authenticated=${after.json?.data?.authenticated}`);

  console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed.`);
  process.exit(failures > 0 ? 1 : 0);
}

// ---------------------------------------------------------------------------
// 1. The app is served from the public origin with the static security policy.
// ---------------------------------------------------------------------------
{
  const shell = await call("/");
  const csp = shell.headers.get("content-security-policy") ?? "";
  record("GET / serves the app", shell.status === 200 && /text\/html/.test(shell.headers.get("content-type") ?? ""), `status=${shell.status}`);
  record(
    "GET / carries the static security policy",
    csp.includes("frame-ancestors 'none'") && shell.headers.get("x-frame-options") === "DENY" && Boolean(shell.headers.get("strict-transport-security")),
    `csp=${csp ? "present" : "missing"}`,
  );
}
{
  const health = await call("/api/health");
  record("GET /api/health", health.status === 200 && health.json?.mode === "live", JSON.stringify(health.json ?? health.text).slice(0, 110));
}
{
  const anon = await call("/api/session");
  record("GET /api/session is anonymous before sign-in", anon.status === 200 && anon.json?.data?.authenticated === false, `authenticated=${anon.json?.data?.authenticated}`);
}
{
  const foreignOrigin = await call("/api/auth/challenge", { method: "POST", origin: "https://evil.example", body: { address: "0x0000000000000000000000000000000000000001", chainId: CHAIN_ID } });
  record("a foreign Origin is refused", foreignOrigin.status === 403, `${foreignOrigin.status} ${foreignOrigin.json?.error?.code ?? ""}`);
  // The canonical-host check keys off the request URL, not the `Host` header,
  // so the only way to exercise it is to reach the same Worker under a second
  // hostname. `ACCEPT_ALT_ORIGIN` supplies one in production; locally the
  // loopback pair does it, because only the first allowlist entry is canonical.
  const altBase = process.env.ACCEPT_ALT_ORIGIN
    ?? ((/(^|\/\/)(localhost|127\.0\.0\.1)/.test(BASE)) ? BASE.replace(/localhost|127\.0\.0\.1/, (m) => (m === "localhost" ? "127.0.0.1" : "localhost")) : null);
  if (altBase && altBase !== BASE) {
    const alt = await call("/api/health", { base: altBase, origin: null });
    record(`a second hostname pointed at the same Worker is refused`, alt.status === 421, `${alt.status} via ${new URL(altBase).host}`);
  } else {
    console.log("NOTE  set ACCEPT_ALT_ORIGIN to a second hostname that reaches this Worker to exercise the canonical-host check");
  }
}

// ---------------------------------------------------------------------------
// 2. Challenge issuance, and the exact message the wallet is asked to sign.
// ---------------------------------------------------------------------------
const privateKey = process.env.ACCEPT_PRIVATE_KEY ?? generatePrivateKey();
const account = privateKeyToAccount(privateKey);
const intruder = privateKeyToAccount(generatePrivateKey());
console.log(`\nwallet under test: ${account.address}`);
if (!process.env.ACCEPT_PRIVATE_KEY) console.log(`private key: ${privateKey}`);

const browser = jar();

async function issueChallenge() {
  browser.clear();
  const res = await call("/api/auth/challenge", { method: "POST", cookie: browser.header(), body: { address: account.address, chainId: CHAIN_ID } });
  const cookies = browser.absorb(res.response);
  return { ...res, cookies };
}

const first = await issueChallenge();
{
  record("POST /api/auth/challenge issues a SIWE message", first.status === 200 && typeof first.json?.message === "string", `status=${first.status} ${first.json?.error?.code ?? ""}`);
  const cookie = first.cookies.join(" ");
  const prefix = SECURE_ORIGIN ? "__Host-nodehub_challenge" : "nodehub_challenge";
  record(
    `the challenge cookie is ${SECURE_ORIGIN ? "__Host-, Secure, " : ""}HttpOnly and SameSite=Strict`,
    cookie.includes(`${prefix}=`) && /HttpOnly/.test(cookie) && /SameSite=Strict/.test(cookie) && (!SECURE_ORIGIN || /Secure/.test(cookie)),
    cookie.replace(/=[^;]+/, "=<redacted>"),
  );
}

const message = first.json?.message ?? "";
{
  const lines = message.split("\n");
  record("the message is a SIWE message for the provider audience", /^unitynodes\.io wants you to sign in/.test(lines[0]), lines[0]);
  record("the message names the signing wallet in lowercase", lines[1] === account.address.toLowerCase(), lines[1]);
  record("the message carries the connected chain id", lines.includes(`Chain ID: ${CHAIN_ID}`), lines.find((l) => l.startsWith("Chain ID")) ?? "absent");
  record("the message carries a nonce", /^Nonce: [0-9a-f]{32}$/.test(lines.find((l) => l.startsWith("Nonce:")) ?? ""), lines.find((l) => l.startsWith("Nonce:")) ?? "absent");
  record("the message binds the relying NodeHub origin in the statement", message.includes(`Sign in to NodeHub at ${ORIGIN}`), "statement");
  record("the message binds the relying NodeHub origin in Resources", message.endsWith(`Resources:\n- ${ORIGIN}/`), "resources");
  record("the message expires", /Expiration Time: /.test(message), "expiration");
  // The browser client rejects the message unless it matches this shape exactly.
  record(
    "the message satisfies the browser client's own validation",
    message.startsWith("unitynodes.io wants you to sign in with your Ethereum account:\n")
      && message.includes("\nURI: https://unitynodes.io\n")
      && message.includes(`\nSign in to NodeHub at ${ORIGIN} to view my Unetwork account.\n`)
      && /\nNonce: [a-f0-9]{32}\n/.test(message)
      && message.includes(`\nChain ID: ${CHAIN_ID}\n`),
    "client contract",
  );
}

// ---------------------------------------------------------------------------
// 3. Signature binding, owner substitution, and replay.
// ---------------------------------------------------------------------------
{
  const foreign = await call("/api/auth/verify", {
    method: "POST",
    cookie: browser.header(),
    body: { message, signature: await intruder.signMessage({ message }) },
  });
  record(
    "a signature from another wallet is rejected as a mismatch",
    foreign.status === 400 && foreign.json?.error?.code === "WALLET_SIGNATURE_MISMATCH",
    `${foreign.status} ${foreign.json?.error?.code ?? ""}`,
  );
}
{
  const replay = await call("/api/auth/verify", {
    method: "POST",
    cookie: browser.header(),
    body: { message, signature: await account.signMessage({ message }) },
  });
  record(
    "the consumed challenge cannot be replayed",
    replay.status === 400 && replay.json?.error?.code === "SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID",
    `${replay.status} ${replay.json?.error?.code ?? ""}`,
  );
}

// ---------------------------------------------------------------------------
// 4. The real exchange.
// ---------------------------------------------------------------------------
const second = await issueChallenge();
const signature = await account.signMessage({ message: second.json?.message ?? "" });
const exchange = await call("/api/auth/verify", { method: "POST", cookie: browser.header(), body: { message: second.json?.message, signature } });
const exchangeCookies = browser.absorb(exchange.response);

const signedIn = exchange.status === 200 && exchange.json?.authenticated === true;
record(
  "POST /api/auth/verify accepts a real signature",
  signedIn,
  signedIn ? `accountId=${exchange.json?.accountId ?? "?"}` : `status=${exchange.status} ${exchange.json?.error?.code ?? JSON.stringify(exchange.json ?? exchange.text).slice(0, 200)}`,
);

// A browser is the only client that has to be able to store these, and the
// harness's own `absorb()` splits on ";" — so a response that joined both
// Set-Cookie values into one line still yielded the first name/value pair and
// passed every check below while no real browser could sign in. Assert the
// shape a browser needs, not just the pair this parser happens to recover.
{
  const sessionName = SECURE_ORIGIN ? "__Host-nodehub_session" : "nodehub_session";
  const names = exchangeCookies.map((value) => value.split("=", 1)[0].trim());
  record(
    "POST /api/auth/verify returns each cookie as its own Set-Cookie header",
    exchangeCookies.length === 2
      && exchangeCookies.every((value) => !value.includes(","))
      && names.includes(sessionName),
    `${exchangeCookies.length} header(s): ${names.join(", ") || "none"}`,
  );
}

// ---------------------------------------------------------------------------
// 5. Session-bound reads and sign-out.
// ---------------------------------------------------------------------------
if (signedIn) {
  const session = await call("/api/session", { cookie: browser.header() });
  record(
    "GET /api/session reports the signed-in wallet",
    session.status === 200 && session.json?.data?.authenticated === true && session.json?.data?.walletAddress?.toLowerCase() === account.address.toLowerCase(),
    `wallet=${session.json?.data?.walletAddress ?? "?"}`,
  );

  for (const path of ACCOUNT_READS) {
    const read = await call(path, { cookie: browser.header() });
    record(
      `GET ${path} answers for the signed-in account`,
      healthyAccountRead(path, read),
      `status=${read.status} state=${read.json?.state ?? read.json?.error?.code ?? "unknown"}`,
    );
  }

  const automation = await call("/api/automation/status", { cookie: browser.header() });
  record(
    "reward evaluation remains gated on the deployed Worker",
    automation.status === 200
      && automation.json?.data?.providerSemanticsVerified === false
      && automation.json?.data?.providerGateCode === "REWARD_PROVIDER_RECORD_SEMANTICS_UNVERIFIED"
      && automation.json?.data?.preferences?.rewardReviewEnabled === false,
    `status=${automation.status} gate=${automation.json?.data?.providerGateCode ?? "missing"}`,
  );

  const refusedOptIn = await call("/api/automation/preferences", {
    method: "POST",
    cookie: browser.header(),
    body: { rewardReviewEnabled: true, messageTriageEnabled: false, uptimeThresholdBasisPoints: 9000, rewardThresholdMicros: "10000" },
  });
  record(
    "reward opt-in is refused while provider semantics are unverified",
    refusedOptIn.status === 409 && refusedOptIn.json?.error?.code === "REWARD_PROVIDER_RECORD_SEMANTICS_UNVERIFIED",
    `status=${refusedOptIn.status} code=${refusedOptIn.json?.error?.code ?? "missing"}`,
  );

  if (process.env.ACCEPT_AUTOMATION === "1") {
    const started = await call("/api/automation/run", { method: "POST", cookie: browser.header(), body: { kind: "message_triage" } });
    const runId = started.json?.data?.runId;
    record("message triage enters the staging queue", started.status === 200 && typeof runId === "string", `status=${started.status}`);
    let observed = null;
    if (runId) for (let attempt = 0; attempt < 30; attempt += 1) {
      const read = await call("/api/automation/status", { cookie: browser.header() });
      const run = read.json?.data?.latestMessageRun;
      if (read.status === 200 && run?.runId === runId && ["completed", "partial", "failed", "paused"].includes(run.state)) { observed = run; break; }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    record("message triage completes through staging Queue", observed?.state === "completed" && typeof observed.sourceRunId === "string", `state=${observed?.state ?? "not finished"}`);
    if (observed?.sourceRunId) {
      const scan = await call(`/api/licenses/messaging/scan/status?runId=${observed.sourceRunId}`, { cookie: browser.header() });
      record("staging message discovery reports complete coverage", scan.status === 200 && scan.json?.data?.run?.coverage?.state === "complete", `status=${scan.status} code=${scan.json?.error?.code ?? "none"} coverage=${scan.json?.data?.run?.coverage?.state ?? "missing"}`);
    }
  }

  // A layout save is the only write this lane performs, and it is the only way
  // to see that the deployed D1 store really round-trips account state. The
  // stale-revision call afterwards is what keeps the CAS honest: a save that
  // silently overwrote a newer revision would pass every other check here.
  const layouts = await call("/api/dashboard-layouts", { cookie: browser.header() });
  const layoutRecord = layouts.json?.data;
  const layoutReadable = layouts.status === 200
    && Number.isSafeInteger(layoutRecord?.revision)
    && Array.isArray(layoutRecord?.config?.dashboards);
  record(
    "GET /api/dashboard-layouts returns the account's layout collection",
    layoutReadable,
    `status=${layouts.status} revision=${layoutRecord?.revision ?? "?"} dashboards=${layoutRecord?.config?.dashboards?.length ?? "?"}`,
  );

  if (layoutReadable) {
    const savedConfig = layoutRecord.config;
    const mutationId = `acceptance-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const save = await call("/api/dashboard-layouts", {
      method: "POST",
      cookie: browser.header(),
      body: { expectedRevision: layoutRecord.revision, mutationId, config: savedConfig },
    });
    const savedRecord = save.json?.data;
    record(
      "POST /api/dashboard-layouts persists the layout collection",
      save.status === 200
        && savedRecord?.revision === layoutRecord.revision + 1
        && JSON.stringify(savedRecord.config) === JSON.stringify(savedConfig),
      `status=${save.status} revision=${savedRecord?.revision ?? "?"} state=${save.json?.state ?? save.json?.error?.code ?? "unknown"}`,
    );

    const readback = await call("/api/dashboard-layouts", { cookie: browser.header() });
    const durable = readback.json?.data;
    record(
      "the saved layout collection survives a fresh read",
      readback.status === 200
        && durable?.revision === layoutRecord.revision + 1
        && JSON.stringify(durable.config) === JSON.stringify(savedConfig),
      `status=${readback.status} revision=${durable?.revision ?? "?"}`,
    );

    const stale = await call("/api/dashboard-layouts", {
      method: "POST",
      cookie: browser.header(),
      body: { expectedRevision: layoutRecord.revision, mutationId: `${mutationId}-stale`, config: savedConfig },
    });
    record(
      "a stale layout revision is refused instead of overwriting a newer save",
      stale.status === 409 && stale.json?.error?.code === "DASHBOARD_LAYOUT_CONFLICT",
      `status=${stale.status} code=${stale.json?.error?.code ?? "?"}`,
    );
  }

  // A client-supplied subject selector must never reach the upstream.
  const selector = await call("/api/dashboard/summary?owner=0x0000000000000000000000000000000000000002", { cookie: browser.header() });
  record(
    "a client-supplied subject selector is refused",
    selector.status === 400 && selector.json?.error?.code === "CLIENT_SUBJECT_SELECTOR_NOT_ALLOWED",
    `${selector.status} ${selector.json?.error?.code ?? ""}`,
  );

  writeFileSync(STATE_FILE, JSON.stringify({ cookies: browser.entries(), walletAddress: session.json?.data?.walletAddress ?? account.address }, null, 2));
  console.log(`\nsession saved to ${STATE_FILE} for the redeploy-survival phase`);
  console.log(`next: npx wrangler deploy ${BASE.includes("staging") ? "--env staging" : "--env production"} && ACCEPT_RESUME=1 ACCEPT_BASE_URL=${BASE} node scripts/cloudflare-acceptance.mjs`);
}

// ---------------------------------------------------------------------------
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed.`);
if (failures > 0) console.log(`Failures: ${results.filter((r) => !r.ok).map((r) => r.name).join(", ")}`);
process.exit(failures > 0 ? 1 : 0);
