/** End-to-end request-boundary checks: actual wallet auth, BFF and provider transport. */
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "../server/bff.mjs";
import { runNodeHandler } from "../server/runtime/http-bridge.mjs";
import { createMessageScanStore } from "../server/message-scan.mjs";
import { createD1MessageScanStore } from "../server/storage/d1-message-scan-store.mjs";
import { createSqliteD1 } from "../server/storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "../server/storage/migration-fixtures.mjs";

const origin = "http://localhost:5173";
const account = privateKeyToAccount(generatePrivateKey());
const subject = "settings-readiness-subject";
const initial = { licenseLeaseDefaultSharePercentage: 50, licenseLeaseDefaultDurationMonths: 12, licenseLeaseDefaultMinUptimePercentage: 55, licenseMarketplaceOn: true };
let wallet = { ...initial }, writes = [], behavior = "save", readBehavior = "normal";
let conversations = [], conversationBehavior = "normal", conversationReads = [];
const upstreamFetch = async (url, init) => {
  const parsed = new URL(url);
  if (parsed.searchParams.has("grant_type")) return Response.json({ access_token: "settings-check-access", refresh_token: "settings-check-refresh", expires_in: 3600, token_type: "bearer", user: { id: subject } });
  if (parsed.pathname.endsWith("/user")) return Response.json({ id: subject, identities: [{ id: `web3:ethereum:${account.address.toLowerCase()}`, provider: "web3", user_id: subject, identity_data: { sub: `web3:ethereum:${account.address.toLowerCase()}` } }] });
  if (parsed.pathname.endsWith("wallet_settings_get")) {
    if (readBehavior === "fail") return Response.json({}, { status: 503 });
    if (readBehavior === "empty-settings") return Response.json([]);
    return Response.json([{ walletAddress: readBehavior === "wrong-wallet" ? "0x1111111111111111111111111111111111111111" : account.address, ...wallet }]);
  }
  if (parsed.pathname.endsWith("wallet_settings_save")) {
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer settings-check-access");
    const body = JSON.parse(init.body);
    assert.deepEqual(Object.keys(body).sort(), Object.keys(initial).sort());
    writes.push(body);
    if (behavior !== "ignore") wallet = { ...body };
    if (behavior === "lost-response") throw new Error("Simulated response loss after commit");
    if (behavior === "failed-readback") readBehavior = "fail";
    return Response.json(null);
  }
  if (parsed.pathname.endsWith("kyc_get_status")) return Response.json([]);
  if (parsed.pathname.endsWith("messaging_conversations_list")) {
    conversationReads.push(parsed.search);
    const afterId = parsed.searchParams.get("id")?.replace(/^gt\./, "") ?? "";
    const take = Number(parsed.searchParams.get("limit") ?? conversations.length);
    const rows = conversationBehavior === "ignore-query" ? conversations : conversations.filter(row => row.id > afterId).slice(0, take);
    return Response.json(rows);
  }
  if (parsed.pathname.endsWith("messaging_opt_in_get")) return Response.json(false);
  if (parsed.pathname.endsWith("licenses_get_uno_licenses_summary")) return Response.json([{ totalLicensesCount: 0, activeLicensesCount: 0, leasedLicensesCount: 0, boundLicensesCount: 0, recentlyValidLicensesCount: 0 }]);
  if (parsed.pathname.endsWith("licenses_get_activation_credits_balance")) return Response.json(0);
  if (["licenses_get_licenses", "license_groups_get_all", "licenses_get_all_ids"].some(name => parsed.pathname.endsWith(name))) return Response.json([]);
  if (parsed.pathname.endsWith("/logout")) return new Response(null, { status: 204 });
  throw new Error(`Unexpected provider read: ${parsed.pathname}`);
};
const handler = createBffRequestHandler({ env: { NODEHUB_ACCOUNT_SETTINGS_ENABLED: "1" }, config: { mode: "live", allowedOrigins: [origin], accountSettingsEnabled: true }, upstreamFetch });
let cookie = "";
async function request(path, body, extra = {}, target = handler) {
  return runNodeHandler(target, new Request(origin + path, { method: body === undefined ? "GET" : "POST", headers: { origin, "content-type": "application/json", cookie, ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { remoteAddress: "127.0.0.1" });
}
const save = (expected, proposed, extra, target) => request("/api/account/settings", { expected, proposed }, extra, target);
const challengeResponse = await request("/api/auth/challenge", { address: account.address, chainId: 1 });
assert.equal(challengeResponse.status, 200);
cookie = challengeResponse.headers.getSetCookie().find(value => value.startsWith("nodehub_challenge=")).split(";")[0];
const challenge = await challengeResponse.json();
const verifiedResponse = await request("/api/auth/verify", { message: challenge.message, signature: await account.signMessage({ message: challenge.message }) });
assert.equal(verifiedResponse.status, 200);
cookie = verifiedResponse.headers.getSetCookie().find(value => value.startsWith("nodehub_session=")).split(";")[0];

const proposed = { ...initial, licenseLeaseDefaultSharePercentage: 45, licenseLeaseDefaultDurationMonths: 6, licenseLeaseDefaultMinUptimePercentage: 60, licenseMarketplaceOn: false };
for (const headers of [{ cookie: "" }, { origin: "https://malicious.invalid" }, { "sec-fetch-site": "cross-site" }]) {
  const response = await save(initial, proposed, headers);
  assert.ok([401, 403].includes(response.status), "Signed-out/cross-origin save refused");
}
assert.equal(writes.length, 0);
for (const bad of [
  { ...proposed, licenseLeaseDefaultSharePercentage: -1 },
  { ...proposed, licenseLeaseDefaultMinUptimePercentage: 101 },
  { ...proposed, licenseLeaseDefaultDurationMonths: 0 },
  { ...proposed, licenseLeaseDefaultDurationMonths: 13 },
  { ...proposed, licenseMarketplaceOn: "true" },
  { ...proposed, walletAddress: account.address },
  { licenseLeaseDefaultSharePercentage: 50 },
]) assert.equal((await save(initial, bad)).status, 400);
assert.equal(writes.length, 0);
assert.equal((await save({ ...initial, licenseLeaseDefaultDurationMonths: 1 }, proposed)).status, 409);
readBehavior = "wrong-wallet";
assert.equal((await save(initial, proposed)).status, 401);
readBehavior = "normal";
const unchanged = await save(initial, initial);
assert.equal((await unchanged.json()).data.state, "verified");
assert.equal(writes.length, 0);
const changed = await save(initial, proposed);
assert.equal(changed.status, 200);
assert.deepEqual((await changed.json()).data.wallet, proposed);
assert.equal(writes.length, 1);
assert.deepEqual((await (await request("/api/account/status")).json()).data.wallet, proposed);
// Account counts must cover the complete inbox without requesting message bodies.
conversations = Array.from({ length: 2205 }, (_, index) => ({ id: `conversation-${String(index).padStart(5, "0")}`, unoUserId: subject, unreadCount: index % 3, lastMessageAt: "2026-10-02T12:00:00.000Z" }));
conversationReads = [];
const accountStatus = await (await request("/api/account/status")).json();
assert.equal(accountStatus.data.messaging.conversationCount, 2205);
assert.equal(accountStatus.data.messaging.unreadCount, 2205);
assert.equal(conversationReads.length, 4, "Paged reads continue to an empty page, including a short page");
assert.ok(conversationReads.every(query => query.includes("limit=1000") && !query.includes("lastMessageBody")));
delete conversations[0].unreadCount;
const missingUnread = await (await request("/api/account/status")).json();
assert.equal(missingUnread.data.messaging, null, "Missing unread fields are unknown, never zero");
assert.equal(missingUnread.sources.find(source => source.id === "messaging.conversations").state, "error");
conversations[0].unreadCount = 0;
conversations[0].unoUserId = "foreign-subject";
assert.equal((await request("/api/account/status")).status, 401);
conversations[0].unoUserId = subject;
conversations[0].unreadCount = Number.MAX_SAFE_INTEGER;
assert.equal((await (await request("/api/account/status")).json()).data.messaging, null, "Unread total overflow remains unavailable");
conversations[0].unreadCount = 0;
conversationBehavior = "ignore-query";
assert.equal((await (await request("/api/account/status")).json()).data.messaging, null, "An ignored page limit cannot look complete");
conversationBehavior = "normal";
conversations = [];
behavior = "lost-response";
assert.equal((await (await save(proposed, initial)).json()).data.state, "verified");
assert.equal(writes.length, 2, "Lost response never retried");
behavior = "ignore";
assert.equal((await (await save(initial, proposed)).json()).data.state, "unconfirmed");
assert.equal(writes.length, 3);
behavior = "failed-readback";
assert.equal((await (await save(initial, proposed)).json()).data.state, "unconfirmed");
assert.equal(writes.length, 4);
readBehavior = "normal";
assert.equal((await save(initial, proposed, {}, createBffRequestHandler({ env: {}, config: { mode: "fixture", allowedOrigins: [origin] }, upstreamFetch }))).status, 503);

// A demo cookie left by another tab must never override a real signed-in account.
const hostedOrigin = "https://localhost:5173";
const hosted = createBffRequestHandler({ env: { NODEHUB_PUBLIC_DEMO: "1" }, config: { mode: "live", publicDemoEnabled: true, allowedOrigins: [hostedOrigin] }, upstreamFetch });
let hostedCookies = "";
const hostedCall = (path, body) => runNodeHandler(hosted, new Request(hostedOrigin + path, { method: body === undefined ? "GET" : "POST", headers: { origin: hostedOrigin, cookie: hostedCookies, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
const demo = await hostedCall("/api/demo/session");
assert.equal(demo.status, 200);
const demoCookie = demo.headers.getSetCookie()[0].split(";")[0];
hostedCookies = demoCookie;
const hostedChallenge = await hostedCall("/api/auth/challenge", { address: account.address, chainId: 1 });
hostedCookies += "; " + hostedChallenge.headers.getSetCookie()[0].split(";")[0];
const signedChallenge = await hostedChallenge.json();
const hostedVerified = await hostedCall("/api/auth/verify", { message: signedChallenge.message, signature: await account.signMessage({ message: signedChallenge.message }) });
assert.equal(hostedVerified.status, 200);
assert.ok(hostedVerified.headers.getSetCookie().some(value => value.startsWith("__Host-nodehub_demo=;") && value.includes("Max-Age=0")), "Real sign-in clears demo cookie");
hostedCookies = demoCookie + "; " + hostedVerified.headers.getSetCookie().find(value => value.startsWith("__Host-nodehub_session=")).split(";")[0];
const coexist = await (await hostedCall("/api/session")).json();
assert.equal(coexist.data.source, "unetwork");
assert.notEqual(coexist.data.demo, true);
assert.equal((await (await hostedCall("/api/account/status")).json()).data.source, "upstream");
assert.equal((await hostedCall("/api/demo/session")).status, 409, "A real account cannot silently enter demo");
const hostedLogout = await hostedCall("/api/auth/logout", {});
assert.ok(hostedLogout.headers.getSetCookie().some(value => value.startsWith("__Host-nodehub_demo=;") && value.includes("Max-Age=0")), "Sign-out cannot fall back into a lingering demo");

// The same acceptance helper used by the deployed staging lane, through the
// actual authenticated BFF. Only provider responses are simulated here.
const { validSignInCookies, runLeaseDefaultsAcceptance } = await import("./settings-live-acceptance.mjs");
const exchangeCookies = hostedVerified.headers.getSetCookie();
assert.equal(validSignInCookies(exchangeCookies, true), true);
assert.equal(validSignInCookies([exchangeCookies.join(", ")], true), false);
assert.equal(validSignInCookies(exchangeCookies.slice(0, 2), true), false);
assert.equal(validSignInCookies(exchangeCookies.map(line => line.startsWith("__Host-nodehub_demo=") ? line.replace("Max-Age=0", "Max-Age=100") : line), true), false);
const staging = "https://staging.unetworknodes.io";
const acceptanceCall = async (path, options = {}) => {
  const response = await request(path, options.body);
  return { status: response.status, json: await response.json() };
};
let acceptanceResults = [];
const acceptance = overrides => runLeaseDefaultsAcceptance({ baseUrl: staging, freshWallet: true, walletAddress: account.address, call: acceptanceCall, record: (name, ok, detail) => acceptanceResults.push({ name, ok, detail }), ...overrides });
for (const guard of [{ baseUrl: "https://manage.unetworknodes.io" }, { freshWallet: false }, { baseUrl: `${staging}/unexpected` }]) {
  assert.equal(await acceptance({ ...guard, call: async () => { throw new Error("Guard must run before requests"); } }), false);
}
wallet = { ...initial }; behavior = "save"; writes = []; acceptanceResults = [];
assert.equal(await acceptance({ walletAddress: "0x1111111111111111111111111111111111111111" }), false);
assert.equal(writes.length, 0, "Mismatched session cannot write");
const inventoryFault = async (path, options) => {
  const read = await acceptanceCall(path, options);
  if (path === "/api/licenses/inventory") read.json.data.providerTotal = 1;
  return read;
};
assert.equal(await acceptance({ call: inventoryFault }), false);
assert.equal(writes.length, 0, "Unproven empty inventory cannot write");
for (const unavailable of ["empty-settings", "partial-settings"]) {
  readBehavior = unavailable;
  wallet = unavailable === "partial-settings" ? { licenseMarketplaceOn: false } : { ...initial };
  acceptanceResults = [];
  assert.equal(await acceptance({}), false);
  assert.equal(writes.length, 0, "Missing original provider preferences fail before any save or restore");
  assert.deepEqual(acceptanceResults, [{ name: "live lease-default acceptance", ok: false, detail: "LEASE_PREFERENCES_UNAVAILABLE" }]);
}
readBehavior = "normal"; wallet = { ...initial }; acceptanceResults = [];
wallet.licenseLeaseDefaultDurationMonths = null;
assert.equal(await acceptance({}), false);
assert.equal(writes.length, 0, "Unknown original values cannot write");
wallet = { ...initial }; acceptanceResults = [];
assert.equal(await acceptance({}), true, JSON.stringify(acceptanceResults));
assert.ok(acceptanceResults.every(result => result.ok));
assert.equal(writes.length, 2, "One change and one restoration, with no provider write for stale review");
assert.deepEqual(wallet, initial);
behavior = "lost-response"; writes = [];
assert.equal(await acceptance({}), true);
assert.equal(writes.length, 2, "Response loss is verified by readback, never retried");
assert.deepEqual(wallet, initial);
behavior = "ignore"; writes = [];
assert.equal(await acceptance({}), false);
assert.equal(writes.length, 1, "Unconfirmed no-op does not retry or perform an unnecessary restore");
behavior = "failed-readback"; writes = []; acceptanceResults = [];
assert.equal(await acceptance({}), false);
assert.equal(writes.length, 1, "Unreadable result must not cause blind restoration");
assert.ok(acceptanceResults.some(result => !result.ok && result.name.includes("restoration")));
readBehavior = "normal"; behavior = "save"; wallet = { ...initial }; writes = [];
const concurrentChange = async (path, options) => {
  if (path === "/api/account/settings" && options.body.expected.licenseLeaseDefaultMinUptimePercentage === initial.licenseLeaseDefaultMinUptimePercentage && writes.length === 1) wallet.licenseLeaseDefaultDurationMonths = 6;
  return acceptanceCall(path, options);
};
assert.equal(await acceptance({ call: concurrentChange }), false);
assert.equal(writes.length, 1, "Restoration cannot overwrite an external value");
assert.equal(wallet.licenseLeaseDefaultDurationMonths, 6);
wallet = { ...initial };

// Retention checks use the same workflow that scheduled triage uses, including
// a new D1 adapter instance after each group of runs, not just a single map.
function fill(store, count, suffix) {
  for (let index = 0; index < count; index++) {
    const run = store.createRun({ tenantId: "settings-check-tenant", startedBy: "settings-check", runId: `retention-${suffix}-${index}` });
    store.updateRun({ tenantId: run.tenantId, runId: run.runId, patch: { state: "completed" } });
  }
}
const memory = createMessageScanStore({ maxRuns: 2 });
fill(memory, 8, "memory");
assert.ok(memory.runs.size <= 2);
const db = createSqliteD1();
db.exec(readMigrationSql());
try {
  const durable = createD1MessageScanStore({ db, maxRuns: 2 });
  await durable.hydrate();
  fill(durable, 8, "durable");
  await durable.flush();
  const resumed = createD1MessageScanStore({ db, maxRuns: 2 });
  await resumed.hydrate();
  fill(resumed, 4, "resumed");
  await resumed.flush();
  console.log("PASS: authenticated settings save, authorization, validation, stale review, exact readback, lost response, failed readback and scan retention across D1 restart");
} finally { db.close(); }
