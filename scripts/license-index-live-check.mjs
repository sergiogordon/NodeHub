#!/usr/bin/env node
/**
 * Authenticated cold/warm measurement of the account-wide license index on a
 * deployed origin.
 *
 * `scripts/license-index-benchmark.mjs` is the controlled provider walk and
 * `scripts/license-inventory-browser-check.py` is the fixture browser pass.
 * Neither one is a deployed Worker with a real wallet-signed session, which is
 * what this script adds: it signs in (or resumes the cookie jar the acceptance
 * harness already saved), then reads the same three routes the Licenses page
 * reads and reports what each one cost.
 *
 * Usage:
 *   node scripts/license-index-live-check.mjs https://staging.unetworknodes.io
 *   LIVE_CHECK_REFRESH=1 node scripts/license-index-live-check.mjs <origin>
 *
 * Session, in order of precedence:
 *   LIVE_CHECK_STATE_FILE, else /tmp/nodehub-acceptance-<hostname>.json as
 *   written by scripts/cloudflare-acceptance.mjs; otherwise a throwaway key from
 *   ACCEPT_PRIVATE_KEY, or a freshly generated one, signs in for this run.
 *
 * `LIVE_CHECK_REFRESH=1` adds `?refresh=1` to the first inventory read, which is
 * the operator's own explicit rebuild. Without it every read is served from the
 * durable index, which is the behaviour ordinary navigation should have. A
 * rebuild is an account-wide provider walk, so it stays opt-in.
 *
 * Production is refused unless LIVE_CHECK_ALLOW_PRODUCTION=1, because an
 * accidental rebuild on the operator's live account is a real cost.
 */

import { readFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const PRODUCTION_HOST = "manage.unetworknodes.io";
const BASE = String(process.env.LIVE_CHECK_BASE_URL ?? process.argv[2] ?? "https://staging.unetworknodes.io").replace(/\/+$/, "");
const ORIGIN = new URL(BASE).origin;
const HOST = new URL(BASE).hostname;
const STATE_FILE = process.env.LIVE_CHECK_STATE_FILE ?? `/tmp/nodehub-acceptance-${HOST}.json`;
const REFRESH = process.env.LIVE_CHECK_REFRESH === "1";
const CHAIN_ID = Number(process.env.ACCEPT_CHAIN_ID ?? 8453);
const TIMEOUT_MS = Number(process.env.LIVE_CHECK_TIMEOUT_MS ?? 120000);
const POLL_LIMIT = Number(process.env.LIVE_CHECK_POLL_LIMIT ?? 60);

if (HOST === PRODUCTION_HOST && process.env.LIVE_CHECK_ALLOW_PRODUCTION !== "1") {
  throw new Error(`Refusing ${BASE}: set LIVE_CHECK_ALLOW_PRODUCTION=1 to measure the production account`);
}

const steps = [];

function jar(cookies = {}) {
  const held = new Map(Object.entries(cookies));
  return {
    header: () => [...held.entries()].map(([name, value]) => `${name}=${value}`).join("; "),
    absorb(response) {
      const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
      for (const line of lines) {
        const pair = line.split(";")[0];
        const at = pair.indexOf("=");
        const name = pair.slice(0, at).trim();
        const value = pair.slice(at + 1).trim();
        if (value === "") held.delete(name);
        else held.set(name, value);
      }
    },
  };
}

async function call(path, { method = "GET", cookie, body } = {}) {
  const headers = { origin: ORIGIN, accept: "application/json" };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  const started = performance.now();
  const response = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  const ms = performance.now() - started;
  let json = null;
  try { json = JSON.parse(text); } catch { /* not every answer is JSON */ }
  return { path, status: response.status, ms, bytes: Buffer.byteLength(text), json, response };
}

function describe(result) {
  const data = result.json?.data ?? {};
  return {
    path: result.path,
    status: result.status,
    ms: Number(result.ms.toFixed(1)),
    bytes: result.bytes,
    state: result.json?.state ?? null,
    reason: result.json?.reason ?? null,
    rowCount: Array.isArray(data.licenses) ? data.licenses.length : null,
    coverage: data.coverage ?? null,
    phase: data.phase ?? null,
    indexedAt: data.indexedAt ?? data.coverage?.indexedAt ?? null,
    providerTotal: data.providerTotal ?? data.coverage?.providerTotal ?? null,
    counts: data.counts ?? null,
  };
}

async function loadSession() {
  try {
    const state = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    const browser = jar(state.cookies ?? {});
    const session = await call("/api/session", { cookie: browser.header() });
    const wallet = session.json?.data?.walletAddress ?? null;
    if (session.status === 200 && session.json?.data?.authenticated === true
      && (!state.walletAddress || wallet?.toLowerCase() === String(state.walletAddress).toLowerCase())) {
      return { browser, wallet, source: `state file ${STATE_FILE}` };
    }
    console.log(`# ${STATE_FILE} no longer authenticates; signing a throwaway wallet instead`);
  } catch {
    // No saved session, or it is unreadable: sign in below.
  }
  const privateKey = process.env.ACCEPT_PRIVATE_KEY ?? generatePrivateKey();
  const account = privateKeyToAccount(privateKey);
  const browser = jar();
  const challenge = await call("/api/auth/challenge", { method: "POST", cookie: browser.header(), body: { address: account.address, chainId: CHAIN_ID } });
  browser.absorb(challenge.response);
  if (challenge.status !== 200 || typeof challenge.json?.message !== "string") throw new Error(`challenge failed: ${challenge.status} ${challenge.json?.error?.code ?? ""}`);
  const signature = await account.signMessage({ message: challenge.json.message });
  const verify = await call("/api/auth/verify", { method: "POST", cookie: browser.header(), body: { message: challenge.json.message, signature } });
  browser.absorb(verify.response);
  if (verify.status !== 200 || verify.json?.authenticated !== true) throw new Error(`sign-in failed: ${verify.status} ${verify.json?.error?.code ?? ""}`);
  return { browser, wallet: account.address, source: "throwaway wallet" };
}

const { browser, wallet, source } = await loadSession();

// The progress route first, so the report shows what the page would have seen
// before any read of its own.
const progressBefore = await call("/api/licenses/index", { cookie: browser.header() });

const firstPath = REFRESH ? "/api/licenses/inventory?refresh=1" : "/api/licenses/inventory";
const firstRead = await call(firstPath, { cookie: browser.header() });

const polls = [];
let finalRead = firstRead;
const needsBuild = firstRead.json?.data?.coverage?.state === "building" || firstRead.json?.data?.coverage?.indexing != null;
for (let attempt = 0; needsBuild && attempt < POLL_LIMIT; attempt += 1) {
  const progress = await call("/api/licenses/index", { cookie: browser.header() });
  polls.push(describe(progress));
  if (progress.json?.data?.phase === "ready") {
    finalRead = await call("/api/licenses/inventory", { cookie: browser.header() });
    break;
  }
  const waitMs = Math.min(Math.max(progress.json?.data?.pollAfterMs ?? 1000, 250), 5000);
  await new Promise((resolve) => setTimeout(resolve, waitMs));
}

const repeatRead = await call("/api/licenses/inventory", { cookie: browser.header() });
const indexedRow = Array.isArray(finalRead.json?.data?.licenses) ? finalRead.json.data.licenses.find((row) => typeof row?.alias === "string" && row.alias) : null;
const query = indexedRow?.alias ?? String(finalRead.json?.data?.licenses?.[0]?.id ?? "zzz");
const search = await call(`/api/licenses/search?q=${encodeURIComponent(query)}`, { cookie: browser.header() });
const groups = await call("/api/licenses/groups", { cookie: browser.header() });

const report = {
  base: BASE,
  wallet,
  sessionSource: source,
  forcedRefresh: REFRESH,
  measuredAt: new Date().toISOString(),
  steps: [describe(progressBefore), describe(firstRead), describe(finalRead), describe(repeatRead), describe(search), describe(groups)],
  polls: polls.length,
  pollTimings: polls.map((poll) => ({ ms: poll.ms, phase: poll.phase })),
  summary: {
    coldOrFirstReadMs: Number(firstRead.ms.toFixed(1)),
    afterBuildMs: finalRead === firstRead ? null : Number(finalRead.ms.toFixed(1)),
    warmRepeatMs: Number(repeatRead.ms.toFixed(1)),
    warmSearchMs: Number(search.ms.toFixed(1)),
    warmGroupsMs: Number(groups.ms.toFixed(1)),
    rows: describe(finalRead).rowCount,
    providerTotal: describe(finalRead).providerTotal,
    searchQuery: query,
    searchMatches: describe(search).rowCount,
    coverage: describe(finalRead).coverage,
  },
};

console.log(JSON.stringify(report, null, 2));

const failed = report.steps.filter((step) => step.status !== 200);
if (failed.length) {
  console.error(`\nnon-200: ${failed.map((step) => `${step.path} ${step.status}`).join(", ")}`);
  process.exit(1);
}
