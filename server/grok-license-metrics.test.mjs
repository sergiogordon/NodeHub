import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { createBffRequestHandler } from "./bff.mjs";
import { createLiveData } from "./live-data.mjs";
import { ProviderError } from "./provider-http.mjs";
import { grokBroadcastGlobalConfig } from "./grok-broadcast-automation.mjs";
import { createGrokLicenseMetrics, GROK_LICENSE_METRICS_ROUTE } from "./grok-license-metrics.mjs";
import { NODEHUB_LOCAL_ROUTES } from "./route-registry.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationsExcluding } from "./test-fixtures/migrations-excluding.mjs";
import { signGrokBotRequest } from "./ulo-reply-hmac.mjs";

// Synthetic fixtures only.
const TENANT = `acct_${"m".repeat(32)}`;
const SECRET = `synthetic-${"k".repeat(40)}`;
const NOW = Date.parse("2026-11-28T12:00:00.000Z");
const CONFIG = grokBroadcastGlobalConfig({ NODEHUB_GROK_BOT_HMAC_SECRET: SECRET, NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT });
const LICENSE = "0xlicense01";

function day(offset) {
  return new Date(NOW - offset * 86_400_000).toISOString().slice(0, 10);
}

function fixture({ history, queue = {}, conversations = {}, clock = { now: NOW }, config = CONFIG, listRow = {}, listError = null, historyDelay = 0 } = {}) {
  const calls = [];
  const liveData = {
    async readAuthenticatedSource(_session, source, _pagination, extra) {
      calls.push(source);
      if (source === "licenses.ids") return [{ id: LICENSE, alias: "rig", isBound: true, isLeased: true }, { id: "0xother", alias: null, isBound: false, isLeased: false }];
      if (source === "licenses.list") {
        if (listError) throw listError;
        if (extra.licenseId !== LICENSE) return [];
        return [{ id: extra.licenseId, alias: "rig", isBound: true, isLeased: true, leaseFrom: "2026-01-01T00:00:00.000Z", leaseTo: null, validationLastSuccessAt: "2026-11-27T08:30:00.000Z", leaseId: "SYNTHLEASECODE", ...listRow }];
      }
      if (source === "messaging.conversations") {
        const row = conversations[extra.bindingConversationId];
        return row ? [row] : [];
      }
      throw new Error(`unexpected source ${source}`);
    },
    async readLicenseDailyHistory(_session, { licenseId, startDate, endDate, verifiedMembership }) {
      calls.push("statistics.license-daily");
      if (historyDelay) await new Promise(resolve => setTimeout(resolve, historyDelay));
      assert.ok(verifiedMembership.some(row => row.id === licenseId));
      assert.equal(endDate, day(0));
      assert.equal(startDate, day(29));
      return history ?? [];
    },
  };
  const metrics = createGrokLicenseMetrics({
    liveData,
    requireTenantSession: async tenantId => ({ tenantId, subjectId: "uno-1" }),
    authorizeAccount: () => {},
    config,
    getQueueItem: async ({ queueId }) => queue[queueId] ?? null,
    now: () => clock.now,
  });
  return { metrics, calls, clock };
}

const run = (metrics, query) => metrics.metrics({ tenantId: TENANT, params: new URLSearchParams(`tenantId=${TENANT}&${query}`) });
const row = (offset, uptime, amountMicros = "0") => ({ date: day(offset), uptime, amountMicros, allocationCount: 0, buckets: [] });

test("returns 7d/30d uptime, daily series, check-in, status and earnings for one license", async () => {
  const history = [row(0, 0.5, "10"), row(1, 1, "2000000"), row(2, 0, "0"), row(3, null, "5"), row(10, 0.2), row(20, 0.8)];
  const { metrics, calls } = fixture({ history });
  const out = await run(metrics, `licenseId=${LICENSE}`);
  assert.equal(out.ok, true);
  assert.equal(out.as_of, new Date(NOW).toISOString());
  assert.equal(out.resolved_from, "licenseId");
  const [item] = out.items;
  assert.equal(item.license_id, LICENSE);
  assert.deepEqual(item.status, { bound: true, leased: true, alias: "rig" });
  assert.equal(item.last_checkin.at, "2026-11-27T08:30:00.000Z");
  assert.equal(item.last_positive_uptime_date, day(0));
  // 7d: observed 0.5, 1, 0 -> mean 0.5; the null day and 3 absent days are unknown.
  assert.deepEqual(item.uptime.d7, { days: 7, uptime_pct: 50, days_observed: 3, days_with_positive_uptime: 2, days_unknown: 4, earnings_micros: "2000015" });
  // 30d: 0.5, 1, 0, 0.2, 0.8 -> 2.5 / 5.
  assert.equal(item.uptime.d30.uptime_pct, 50);
  assert.equal(item.uptime.d30.days_observed, 5);
  assert.equal(item.daily.length, 7);
  assert.equal(item.daily.at(-1).date, day(0));
  assert.equal(item.daily.at(-4).state, "unknown");
  assert.equal(item.daily.at(-2).earnings_micros, "2000000");
  assert.equal(out.window.days, 7);
  assert.equal(JSON.stringify(out).includes("SYNTHLEASECODE"), false);
  // Hot path: the point row and the history read only; no account-wide id list.
  assert.deepEqual(calls.sort(), ["licenses.list", "statistics.license-daily"]);
});

test("no data yields null uptime, not zero", async () => {
  const { metrics } = fixture({ history: [] });
  const out = await run(metrics, `licenseId=${LICENSE}&days=30`);
  assert.equal(out.items[0].uptime.d7.uptime_pct, null);
  assert.equal(out.items[0].uptime.d7.days_unknown, 7);
  assert.equal(out.items[0].last_positive_uptime_date, null);
  assert.equal(out.items[0].daily.length, 30);
});

test("short cache serves repeat reads without provider calls; fresh=1 and expiry bypass it", async () => {
  const { metrics, calls, clock } = fixture({ history: [row(0, 1)] });
  assert.equal((await run(metrics, `licenseId=${LICENSE}`)).cached, false);
  const before = calls.length;
  const second = await run(metrics, `licenseId=${LICENSE}&days=3`);
  assert.equal(second.cached, true);
  assert.equal(second.items[0].daily.length, 3);
  assert.equal(calls.length, before);
  assert.equal((await run(metrics, `licenseId=${LICENSE}&fresh=1`)).cached, false);
  clock.now += 61_000;
  const expired = await run(metrics, `licenseId=${LICENSE}`);
  assert.equal(expired.cached, false);
});

test("resolves queueId and conversationId to the license", async () => {
  const { metrics } = fixture({
    history: [row(0, 1)],
    queue: { q1: { queueId: "q1", licenseId: LICENSE }, q2: { queueId: "q2", licenseId: null } },
    conversations: { c1: { id: "c1", licenseId: LICENSE, unoUserId: "uno-1" }, c2: { id: "c2", licenseId: LICENSE, unoUserId: "someone-else" } },
  });
  assert.equal((await run(metrics, "queueId=q1")).items[0].license_id, LICENSE);
  assert.equal((await run(metrics, "conversationId=c1")).resolved_from, "conversationId");
  await assert.rejects(run(metrics, "queueId=missing"), { code: "ULO_REPLY_QUEUE_NOT_FOUND", status: 404 });
  await assert.rejects(run(metrics, "queueId=q2"), { code: "GROK_LICENSE_METRICS_LICENSE_UNRESOLVED", status: 404 });
  await assert.rejects(run(metrics, "conversationId=nope"), { code: "ULO_REPLY_CONVERSATION_NOT_FOUND", status: 404 });
  await assert.rejects(run(metrics, "conversationId=c2"), { code: "UPSTREAM_SUBJECT_MISMATCH" });
});

test("rejects bad selectors, days, flags, other tenants and licenses not on the account", async () => {
  const { metrics } = fixture({ history: [] });
  for (const query of ["", `licenseId=${LICENSE}&queueId=q1`, "licenseId=bad%20id", "licenseId="]) {
    await assert.rejects(run(metrics, query), { code: "GROK_LICENSE_METRICS_SELECTOR_INVALID", status: 400 });
  }
  for (const days of ["0", "31", "abc", "-1", "2.5"]) {
    await assert.rejects(run(metrics, `licenseId=${LICENSE}&days=${days}`), { code: "GROK_LICENSE_METRICS_DAYS_INVALID", status: 400 });
  }
  await assert.rejects(run(metrics, `licenseId=${LICENSE}&fresh=2`), { code: "GROK_LICENSE_METRICS_FLAG_INVALID", status: 400 });
  await assert.rejects(run(metrics, "licenseId=0xnotmine"), { code: "LICENSE_NOT_AVAILABLE", status: 404 });
  await assert.rejects(metrics.metrics({ tenantId: `acct_${"z".repeat(32)}`, params: new URLSearchParams(`licenseId=${LICENSE}`) }), { code: "GROK_BROADCAST_TENANT_FORBIDDEN", status: 403 });
});

test("route is registered read-only and signed requests are enforced", async t => {
  const entry = NODEHUB_LOCAL_ROUTES[GROK_LICENSE_METRICS_ROUTE];
  assert.deepEqual(entry, { method: "GET", readOnly: true, scope: "grok_hmac", humanApprovalRequired: false });

  const db = createSqliteD1();
  // Migration 0047 is never applied, even to this in-memory fixture.
  db.exec(readMigrationsExcluding(["0047"]).map(migration => migration.sql).join("\n"));
  t.after(() => db.close());
  const upstream = [];
  const handler = createBffRequestHandler({
    env: {
      NODE_ENV: "development",
      BFF_MODE: "live",
      DB: db,
      NODEHUB_STORAGE_KEY: "8b".repeat(32),
      UNETWORK_ALLOWED_ORIGINS: "http://localhost:8787",
      NODEHUB_GROK_BOT_HMAC_SECRET: SECRET,
      NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT,
    },
    upstreamFetch: async url => { upstream.push(String(url)); return Response.json({}); },
  });
  const path = `${GROK_LICENSE_METRICS_ROUTE}?tenantId=${TENANT}&licenseId=${LICENSE}`;
  const unsigned = await runNodeHandler(handler, new Request(`http://localhost:8787${path}`, { headers: { host: "localhost:8787" } }));
  assert.equal(unsigned.status, 401);
  const post = await runNodeHandler(handler, new Request(`http://localhost:8787${path}`, { method: "POST", headers: { host: "localhost:8787" } }));
  assert.equal(post.status, 405);

  const timestamp = Date.now();
  const headers = {
    host: "localhost:8787",
    "x-grok-timestamp": String(timestamp),
    "x-grok-signature": signGrokBotRequest({ secret: SECRET, timestamp, method: "GET", path, rawBody: "" }),
  };
  const first = await runNodeHandler(handler, new Request(`http://localhost:8787${path}`, { headers }));
  // HMAC-signed, per-license ops data: never stored by shared caches.
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.doesNotMatch((await first.json()).error?.code ?? "", /^ULO_REPLY_GROK_/);
  // A valid key over a different request: the signature binds the path and query.
  const tamperedPath = `${GROK_LICENSE_METRICS_ROUTE}?tenantId=${TENANT}&licenseId=0xother`;
  const tampered = await runNodeHandler(handler, new Request(`http://localhost:8787${tamperedPath}`, { headers }));
  assert.equal(tampered.status, 401);
  assert.equal(tampered.headers.get("cache-control"), "no-store");
  const replay = await runNodeHandler(handler, new Request(`http://localhost:8787${path}`, { headers }));
  assert.equal(replay.status, 409);
  const unknown = await runNodeHandler(handler, new Request(`http://localhost:8787${path}&wallet=1`, { headers }));
  assert.equal(unknown.status, 400);
  assert.equal(upstream.length, 0);
});

test("falls back to licenses.ids only when the point row omits a bound/leased flag", async () => {
  const { metrics, calls } = fixture({ history: [], listRow: { isBound: undefined, alias: undefined } });
  const out = await run(metrics, `licenseId=${LICENSE}`);
  assert.deepEqual(out.items[0].status, { bound: true, leased: true, alias: "rig" });
  assert.deepEqual(calls.sort(), ["licenses.ids", "licenses.list", "statistics.license-daily"]);
  const both = fixture({ history: [], listRow: { isBound: false, isLeased: false, alias: "row-alias" } });
  const item = (await run(both.metrics, `licenseId=${LICENSE}`)).items[0];
  assert.deepEqual(item.status, { bound: false, leased: false, alias: "row-alias" });
  assert.equal(both.calls.includes("licenses.ids"), false);
});

test("point read and history read overlap, and ownership is checked once from the point row", async () => {
  let active = 0, peak = 0;
  const liveData = {
    async readAuthenticatedSource(_s, source, _p, extra) {
      assert.equal(source, "licenses.list");
      active += 1; peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 20));
      active -= 1;
      return [{ id: extra.licenseId, isBound: true, isLeased: true }];
    },
    async readLicenseDailyHistory() {
      active += 1; peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 20));
      active -= 1;
      return [];
    },
  };
  const metrics = createGrokLicenseMetrics({ liveData, requireTenantSession: async tenantId => ({ tenantId }), authorizeAccount: () => {}, config: CONFIG, now: () => NOW });
  await run(metrics, `licenseId=${LICENSE}`);
  assert.equal(peak, 2);
  // The metrics module does not compare wallets itself: a wallet-less row from
  // a session that has a wallet is accepted here because the provider adapter
  // is the single place that check lives (see the real-adapter test below).
  const walleted = createGrokLicenseMetrics({ liveData, requireTenantSession: async tenantId => ({ tenantId, walletAddress: "0xbbb" }), authorizeAccount: () => {}, config: CONFIG, now: () => NOW });
  assert.equal((await run(walleted, `licenseId=${LICENSE}`)).ok, true);
});

test("licenses.list failures and ownership problems surface instead of becoming null check-ins", async () => {
  for (const [error, expected] of [
    [Object.assign(new Error("boom"), { code: "PROVIDER_UNAVAILABLE", status: 502 }), { status: 502 }],
    [Object.assign(new Error("auth"), { code: "UPSTREAM_AUTH", status: 401 }), { status: 401 }],
    [Object.assign(new Error("rate"), { code: "RATE", status: 429 }), { status: 429 }],
  ]) {
    const { metrics } = fixture({ history: [], listError: error });
    await assert.rejects(run(metrics, `licenseId=${LICENSE}`), expected);
  }
  // Unowned or unknown license: not found, even though the history read ran.
  const { metrics, calls } = fixture({ history: [row(0, 1)] });
  await assert.rejects(run(metrics, "licenseId=0xnotmine"), { code: "LICENSE_NOT_AVAILABLE", status: 404 });
  assert.equal(calls.includes("licenses.ids"), false);
  // A history failure is also surfaced, never partial data.
  const broken = createGrokLicenseMetrics({
    liveData: { readAuthenticatedSource: async () => [{ id: LICENSE, isBound: true, isLeased: true }], readLicenseDailyHistory: async () => { throw Object.assign(new Error("h"), { code: "PROVIDER_UNAVAILABLE", status: 502 }); } },
    requireTenantSession: async tenantId => ({ tenantId }), authorizeAccount: () => {}, config: CONFIG, now: () => NOW,
  });
  await assert.rejects(run(broken, `licenseId=${LICENSE}`), { status: 502 });
});

test("signed negative earnings survive projection and window totals", async () => {
  const { metrics } = fixture({ history: [row(0, 1, "-17"), row(1, 1, "100"), row(2, 1, -5), row(3, 1, "-9007199254740993123"), row(4, 1, "abc")] });
  const out = await run(metrics, `licenseId=${LICENSE}&days=7`);
  const item = out.items[0];
  const byDate = Object.fromEntries(item.daily.map(d => [d.date, d.earnings_micros]));
  assert.equal(byDate[day(0)], "-17");
  assert.equal(byDate[day(2)], "-5");
  assert.equal(byDate[day(3)], "-9007199254740993123");
  assert.equal(byDate[day(4)], "0");
  assert.equal(item.window_summary.earnings_micros, String(-17n + 100n - 5n - 9007199254740993123n));
  assert.equal(item.uptime.d30.earnings_micros, item.window_summary.earnings_micros);
});

test("cache never serves a window that ended on a previous UTC day", async () => {
  const clock = { now: Date.parse("2026-11-28T23:59:50.000Z") };
  const { metrics } = fixture({ history: [], clock });
  const run2 = async () => metrics.metrics({ tenantId: TENANT, params: new URLSearchParams(`tenantId=${TENANT}&licenseId=${LICENSE}&days=1`) });
  // fixture() asserts endDate against NOW's day, so drive this one directly.
  const calls = [];
  const live = {
    readAuthenticatedSource: async (_s, _src, _p, extra) => [{ id: extra.licenseId, isBound: true, isLeased: true }],
    readLicenseDailyHistory: async (_s, { endDate }) => { calls.push(endDate); return []; },
  };
  const m = createGrokLicenseMetrics({ liveData: live, requireTenantSession: async tenantId => ({ tenantId }), authorizeAccount: () => {}, config: CONFIG, now: () => clock.now });
  const first = await m.metrics({ tenantId: TENANT, params: new URLSearchParams(`tenantId=${TENANT}&licenseId=${LICENSE}&days=1`) });
  assert.equal(first.window.end_date, "2026-11-28");
  clock.now = Date.parse("2026-11-29T00:00:05.000Z"); // well inside the 60s TTL
  const second = await m.metrics({ tenantId: TENANT, params: new URLSearchParams(`tenantId=${TENANT}&licenseId=${LICENSE}&days=1`) });
  assert.equal(second.cached, false);
  assert.equal(second.window.end_date, "2026-11-29");
  assert.deepEqual(calls, ["2026-11-28", "2026-11-29"]);
  const third = await m.metrics({ tenantId: TENANT, params: new URLSearchParams(`tenantId=${TENANT}&licenseId=${LICENSE}&days=1`) });
  assert.equal(third.cached, true);
  void run2;
});

test("conversation selector returns documented 404s through the real provider adapter", async () => {
  const session = { tenantId: TENANT, subjectId: "uno-1", walletAddress: "0xabc", accessToken: "t" };
  const build = summary => createGrokLicenseMetrics({
    liveData: createLiveData({ request: async path => {
      if (path.includes("messaging_conversations_list?")) return summary();
      throw new Error(path);
    } }),
    requireTenantSession: async () => session, authorizeAccount: () => {}, config: CONFIG, now: () => NOW,
  });
  const q = "conversationId=thread-1";
  await assert.rejects(run(build(() => []), q), { code: "ULO_REPLY_CONVERSATION_NOT_FOUND", status: 404 });
  await assert.rejects(run(build(() => [{ id: "thread-1", unoUserId: "uno-1" }]), q), { code: "GROK_LICENSE_METRICS_LICENSE_UNRESOLVED", status: 404 });
  // Ambiguous, mismatched or foreign-subject data still fails closed.
  await assert.rejects(run(build(() => [{ id: "thread-1", licenseId: "a", unoUserId: "uno-1" }, { id: "thread-1", licenseId: "b", unoUserId: "uno-1" }]), q), { code: "MESSAGING_LICENSE_UNVERIFIED", status: 503 });
  await assert.rejects(run(build(() => [{ id: "other", licenseId: "a", unoUserId: "uno-1" }]), q), { code: "MESSAGING_CONVERSATION_MISMATCH", status: 502 });
  await assert.rejects(run(build(() => [{ id: "thread-1", licenseId: "a", unoUserId: "someone" }]), q), { code: "UPSTREAM_SUBJECT_MISMATCH", status: 401 });
});

test("the real adapter is the single wallet check, and inventory failures map to 502 at the module level", async () => {
  const fixtureRows = JSON.parse(readFileSync(new URL("./fixtures/authenticated-reads.redacted.json", import.meta.url), "utf8")).licenses.list;
  const owned = { ...fixtureRows[0], id: LICENSE, ownerWalletAddress: "0xABC", isBound: true, isLeased: true };
  let mode = "ok";
  const live = createLiveData({ request: async path => {
    if (path.includes("statistics")) return [];
    if (mode === "timeout") throw new ProviderError("PROVIDER_TIMEOUT", 504);
    if (mode === "refused") throw new ProviderError("UNETWORK_ORIGIN_NOT_ALLOWED", 403);
    if (mode === "foreign") return [{ ...owned, ownerWalletAddress: "0xdef" }];
    return [owned];
  } });
  const session = { tenantId: TENANT, subjectId: "uno-1", walletAddress: "0xabc", accessToken: "t" };
  const metrics = createGrokLicenseMetrics({ liveData: live, requireTenantSession: async () => session, authorizeAccount: () => {}, config: CONFIG, now: () => NOW });
  const go = () => run(metrics, `licenseId=${LICENSE}&fresh=1`);
  assert.equal((await go()).items[0].status.bound, true);
  mode = "foreign";
  await assert.rejects(go(), { code: "UPSTREAM_SUBJECT_MISMATCH", status: 401 });
  for (mode of ["timeout", "refused"]) await assert.rejects(go(), { code: "GROK_LICENSE_METRICS_INVENTORY_UNAVAILABLE", status: 502 });
  // Auth and rate-limit statuses keep their own meaning.
  const passthrough = error => createGrokLicenseMetrics({ liveData: { readAuthenticatedSource: async () => { throw error; }, readLicenseDailyHistory: async () => [] }, requireTenantSession: async () => session, authorizeAccount: () => {}, config: CONFIG, now: () => NOW });
  await assert.rejects(run(passthrough(new ProviderError("X", 429)), `licenseId=${LICENSE}`), { status: 429 });
  await assert.rejects(run(passthrough(new ProviderError("X", 401)), `licenseId=${LICENSE}`), { status: 401 });
  await assert.rejects(run(passthrough(new ProviderError("X", 504)), `licenseId=${LICENSE}`), { code: "GROK_LICENSE_METRICS_INVENTORY_UNAVAILABLE", status: 502 });
});

test("a signed 200 over the real BFF handler and a real wallet session carries Cache-Control: no-store", async t => {
  const account = privateKeyToAccount(generatePrivateKey());
  const origin = "http://localhost:5173";
  const db = createSqliteD1();
  // Migration 0047 is never applied, even to this in-memory fixture.
  db.exec(readMigrationsExcluding(["0047"]).map(migration => migration.sql).join("\n"));
  t.after(() => db.close());
  const today = new Date().toISOString().slice(0, 10);
  let inventoryMode = "ok";
  const upstreamFetch = async url => {
    const { pathname } = new URL(url);
    if (pathname === "/auth/v1/token") return Response.json({ access_token: "synthetic-access", refresh_token: "synthetic-refresh", expires_in: 3600, token_type: "bearer", user: { id: "uno-one" } });
    if (pathname === "/auth/v1/user") { const sub = `web3:ethereum:${account.address.toLowerCase()}`; return Response.json({ id: "uno-one", identities: [{ id: sub, user_id: "uno-one", provider: "web3", identity_data: { sub } }] }); }
    if (pathname.endsWith("licenses_get_licenses")) {
      if (inventoryMode === "timeout") throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
      if (inventoryMode !== "ok") return Response.json({ message: "x" }, { status: Number(inventoryMode) });
    }
    if (pathname.endsWith("licenses_get_licenses")) return Response.json([{ id: LICENSE, alias: "rig", ownerWalletAddress: account.address, isBound: true, isLeased: true, validationLastSuccessAt: "2026-11-27T08:30:00.000Z" }]);
    if (pathname.endsWith("statistics_license_daily")) return Response.json([{ date: today, uptime: 0.9, sumMicros: -17, allocationCount: 1, buckets: ["license_owner"] }]);
    throw new Error(`Unexpected network destination: ${pathname}`);
  };
  const baseEnv = { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: origin, NODEHUB_STORAGE_KEY: "ab".repeat(32), DB: db };
  let handler = createBffRequestHandler({ env: baseEnv, upstreamFetch });
  let cookie = "";
  const post = async (path, body) => {
    const response = await runNodeHandler(handler, new Request(origin + path, { method: "POST", headers: { origin, cookie, "content-type": "application/json" }, body: JSON.stringify(body) }));
    if (response.headers.getSetCookie().length) cookie = response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    return { status: response.status, body: await response.json() };
  };
  const challenge = await post("/api/auth/challenge", { address: account.address, chainId: 1 });
  assert.equal(challenge.status, 200);
  assert.equal((await post("/api/auth/verify", { message: challenge.body.message, signature: await account.signMessage({ message: challenge.body.message }) })).status, 200);
  const tenantId = (await db.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind("uno-one").first()).id;
  handler = createBffRequestHandler({ env: { ...baseEnv, NODEHUB_GROK_BOT_HMAC_SECRET: SECRET, NODEHUB_GROK_BROADCAST_TENANT_ID: tenantId, NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: tenantId }, upstreamFetch });
  const path = `${GROK_LICENSE_METRICS_ROUTE}?tenantId=${tenantId}&licenseId=${LICENSE}&days=1`;
  // Every signed request gets a distinct timestamp (replay identity), kept inside the accepted window.
  let lastTs = Date.now() - 1000;
  const nextTs = () => (lastTs += 1);
  const timestamp = nextTs();
  const signed = await runNodeHandler(handler, new Request(`http://localhost:8787${path}`, { headers: {
    host: "localhost:8787",
    "x-grok-timestamp": String(timestamp),
    "x-grok-signature": signGrokBotRequest({ secret: SECRET, timestamp, method: "GET", path, rawBody: "" }),
  } }));
  const body = await signed.json();
  assert.equal(signed.status, 200, JSON.stringify(body));
  assert.equal(signed.headers.get("cache-control"), "no-store");
  assert.equal(body.items[0].license_id, LICENSE);
  assert.equal(body.items[0].daily[0].earnings_micros, "-17");

  // Inventory failures through the signed BFF mapping: 401/429 keep their meaning, refusals and timeouts become 502.
  const signedGet = async query => {
    const failPath = `${GROK_LICENSE_METRICS_ROUTE}?tenantId=${tenantId}&licenseId=${LICENSE}&days=1&fresh=1${query}`;
    const ts = nextTs();
    const response = await runNodeHandler(handler, new Request(`http://localhost:8787${failPath}`, { headers: {
      host: "localhost:8787",
      "x-grok-timestamp": String(ts),
      "x-grok-signature": signGrokBotRequest({ secret: SECRET, timestamp: ts, method: "GET", path: failPath, rawBody: "" }),
    } }));
    return { status: response.status, cacheControl: response.headers.get("cache-control"), body: await response.json() };
  };
  const failures = [];
  for (const mode of ["timeout", "403", "500", "503", "401", "429"]) {
    inventoryMode = mode;
    failures.push([mode, await signedGet("")]);
  }
  for (const [mode, result] of failures) {
    assert.equal(result.cacheControl, "no-store", mode);
    if (mode === "401" || mode === "429") {
      assert.equal(result.status, Number(mode), JSON.stringify(result.body));
      // Provider 401/429 keep the provider code, which differs from a BFF authentication failure.
      assert.equal(result.body.error?.code, `PROVIDER_HTTP_${mode}`, JSON.stringify(result.body));
    }
    else {
      assert.equal(result.status, 502, `${mode}: ${JSON.stringify(result.body)}`);
      assert.equal(result.body.error?.code ?? result.body.code, "GROK_LICENSE_METRICS_INVENTORY_UNAVAILABLE", `${mode}: ${JSON.stringify(result.body)}`);
    }
  }
  inventoryMode = "ok";
  assert.equal((await signedGet("")).status, 200);
});
