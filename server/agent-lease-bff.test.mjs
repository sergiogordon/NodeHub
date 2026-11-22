/**
 * Inactive-license reviews and approved lease revokes through the real BFF:
 * real SQL, two real owners, OIDC-signed service calls. Every provider answer
 * is synthetic; nothing leaves the process.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import test from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

const ORIGIN = "http://localhost:8787";
const OIDC = { NODEHUB_AGENT_OIDC_TEAM: "synthetic-team", NODEHUB_AGENT_OIDC_TEAM_ID: "team_syntheticteam01", NODEHUB_AGENT_PROJECT_ID: "prj_syntheticagent01", NODEHUB_AGENT_PROJECT_NAME: "nodehub-agent" };
const CLAIM_SECRET = "claim-status-secret-".padEnd(40, "x");
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: "jwk" }), kid: "key-one", alg: "RS256", use: "sig" };
const part = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const DAY = 86_400_000;
const day = ms => new Date(ms).toISOString().slice(0, 10);

function token(claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = part({ alg: "RS256", typ: "JWT", kid: "key-one" });
  const body = part({ iss: "https://oidc.vercel.com/synthetic-team", aud: "https://vercel.com/synthetic-team", sub: "owner:synthetic-team:project:nodehub-agent:environment:production", owner_id: "team_syntheticteam01", project_id: "prj_syntheticagent01", environment: "production", iat: now, nbf: now - 5, exp: now + 600, ...claims });
  return `${head}.${body}.${createSign("RSA-SHA256").update(`${head}.${body}`).sign(keys.privateKey).toString("base64url")}`;
}

/**
 * Eight licenses per owner.
 *   1, 2, 8  active with a full history: the controls that prove how far back uNetwork answers
 *   3, 4, 5  inactive for the whole window: the ones a revoke may end
 *   6        inactive, with an open early-match claim at the account that has a program
 *   7        earns nothing, but the device checked in yesterday
 */
function fleetFor(name, now) {
  const quiet = number => ({ id: `${name}-L${number}`, active: false, checkedIn: now - 130 * DAY });
  return [
    { id: `${name}-L1`, active: true, checkedIn: now - 1 * 3600_000 }, { id: `${name}-L2`, active: true, checkedIn: now - 2 * 3600_000 },
    quiet(3), quiet(4), quiet(5), quiet(6),
    { id: `${name}-L7`, active: false, checkedIn: now - DAY },
    { id: `${name}-L8`, active: true, checkedIn: now - 3600_000 },
  ].map((license, index) => ({ ...license, code: `LEASECODE-${name}-${index + 1}-${"k".repeat(12)}`, ended: false, leaseFrom: new Date(now - 300 * DAY).toISOString() }));
}

async function harness(t, { env: extra = {}, claims = {} } = {}) {
  const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
  const owners = {};
  const startedAt = Date.now();
  const state = { ends: [], endBearers: [], bearers: [], claimCalls: 0, claimIds: [], onEnd: null, historyShort: false, endMode: "ok", sends: [] };
  for (const name of ["alice", "bruno"]) {
    const account = privateKeyToAccount(generatePrivateKey());
    owners[name] = { name, account, subject: `${name}-subject`, bearer: `${name}-access`, cookie: "", fleet: fleetFor(name, startedAt) };
  }
  let signing = null;
  const find = (owner, id) => owner.fleet.find(license => license.id === id);
  const performance = (owner, license) => ({ licenseId: license.id, alias: `${license.id} node`, nodeId: `node-${license.id}`, groups: [{ id: "g1", name: license.id.endsWith("3") ? "Rack B" : "Rack A" }], leased: !license.ended, bound: license.id.endsWith("1"), flagged: false,
    uptime7d: license.active ? 0.95 : 0, ups24hMicros: license.active ? 100000 : 0, ups7dMicros: license.active ? 700000 : 0, ups30dMicros: license.active ? 3000000 : 0, upsAllMicros: license.active ? 90000000 : 4200000, totalCount: owner.fleet.length });
  const listRow = (owner, license) => ({ id: license.id, alias: `${license.id} node`, ownerWalletAddress: owner.account.address, isBound: license.id.endsWith("1"), flagged: false, validationLastSuccessAt: new Date(license.checkedIn).toISOString(), leaseFrom: license.ended ? null : license.leaseFrom, nodeId: `node-${license.id}`, totalCount: owner.fleet.length });
  const claimStatus = id => claims[id] ?? "none";
  const upstreamFetch = async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === "oidc.vercel.com") return Response.json({ keys: [jwk] });
    if (parsed.pathname === "/auth/v1/token") return Response.json({ access_token: signing.bearer, refresh_token: `${signing.name}-refresh`, expires_in: 3600, token_type: "bearer", user: { id: signing.subject } });
    if (parsed.pathname === "/auth/v1/user") { const sub = `web3:ethereum:${signing.account.address.toLowerCase()}`; return Response.json({ id: signing.subject, identities: [{ id: sub, user_id: signing.subject, provider: "web3", identity_data: { sub } }] }); }
    if (parsed.pathname.startsWith("/auth/v1/logout")) return Response.json({});
    if (parsed.hostname === "unetwork.crowncapitalventures.us") {
      assert.equal(parsed.pathname, "/api/integrations/nodehub/early-match-claim-status/bulk");
      assert.equal(options.headers.authorization, undefined, "no provider bearer goes to the claim service");
      state.claimCalls += 1;
      const ids = JSON.parse(options.body).license_ids;
      state.claimIds.push(...ids);
      return Response.json({ version: 1, as_of: new Date().toISOString(), results: ids.map(id => ({ license_id: id, claim_status: claimStatus(id), claim_count: claimStatus(id) === "none" ? 0 : 1 })) });
    }
    const owner = Object.values(owners).find(item => options.headers?.authorization === `Bearer ${item.bearer}`);
    assert.ok(owner, `every provider call carries exactly one owner's bearer: ${parsed.pathname}`);
    const rpc = parsed.pathname.split("/").at(-1);
    state.bearers.push([owner.name, rpc]);
    const body = options.body ? JSON.parse(options.body) : {};
    if (rpc === "licenses_end_license_lease") {
      state.ends.push({ owner: owner.name, body });
      state.endBearers.push(options.headers.authorization);
      if (state.onEnd) await state.onEnd(owner, body);
      const license = find(owner, body.licenseId);
      assert.ok(license, "an owner only ends their own license");
      if (state.endMode === "ok") license.ended = true;
      // "noop": the provider says yes and nothing changes. "refused": it says no.
      if (state.endMode === "refused") return Response.json({ message: "refused" }, { status: 400 });
      return Response.json({});
    }
    if (rpc === "licenses_get_all_ids") return Response.json(owner.fleet.map(license => ({ id: license.id, alias: `${license.id} node`, isBound: license.id.endsWith("1"), isLeased: !license.ended, attested: null })));
    if (rpc === "licenses_get_licenses") {
      if (body.licenseId !== undefined) { const license = find(owner, body.licenseId); return Response.json(license ? [listRow(owner, license)] : []); }
      return Response.json(owner.fleet.slice(body.skip, body.skip + body.take).map(license => listRow(owner, license)));
    }
    if (rpc === "statistics_license_performance") return Response.json(owner.fleet.slice(body.pageOffset, body.pageOffset + body.pageLimit).map(license => performance(owner, license)));
    if (rpc === "get_lease_id_by_license") {
      const license = find(owner, body.licenseid);
      if (!license || license.ended) return Response.json(null);
      return Response.json({ leaseCode: license.code, startAt: license.leaseFrom, endAt: new Date(Date.now() + 300 * DAY).toISOString(), sharePercentage: 45, minUptimePercentage: 60 });
    }
    if (rpc === "statistics_license_daily") {
      const license = find(owner, body.licenseId);
      assert.ok(license, "history only for the owner's own license");
      const rows = [];
      // A short answer ends at the 30-day mark, the way a provider that keeps less history would.
      const first = state.historyShort ? Date.parse(`${body.endDate}T00:00:00Z`) - 29 * DAY : Date.parse(`${body.startDate}T00:00:00Z`);
      for (let at = first; at <= Date.parse(`${body.endDate}T00:00:00Z`); at += DAY) rows.push({ date: day(at), uptime: license.active ? 0.9 : 0, sumMicros: license.active ? "100000" : "0", allocationCount: license.active ? 1 : 0, buckets: [] });
      return Response.json(rows);
    }
    // Messaging, for the one conversation each owner has, so a message action can exist beside a lease action.
    const conversation = { id: `${owner.name}-conversation`, licenseId: owner.fleet[0].id, leaseId: owner.fleet[0].code, unoUserId: owner.subject, uloUserId: `${owner.name}-ulo`, unoBlockedAt: null, uloBlockedAt: null, createdAt: "2026-10-01T00:00:00Z", updatedAt: new Date().toISOString() };
    const inbound = { id: `${owner.name}-inbound`, conversationId: conversation.id, senderUserId: `${owner.name}-ulo`, body: "Hello", sentAt: new Date(Date.now() - 3600000).toISOString(), readAt: null };
    if (rpc === "messaging_conversation_get_for_lease") return Response.json(conversation);
    if (rpc === "messaging_conversations_list") return Response.json([{ id: conversation.id, licenseId: conversation.licenseId, licenseAlias: "node", unoUserId: owner.subject, lastMessageAt: new Date().toISOString(), lastMessageBody: "Hello", lastMessageSenderUserId: `${owner.name}-ulo`, unreadCount: 1, isArchived: false }]);
    if (rpc === "messaging_contact_eligibility_get") return Response.json([{ activeLeaseId: conversation.leaseId, conversationId: conversation.id, isEligible: true, reason: "OK", unoUserId: owner.subject, uloUserId: conversation.uloUserId, unoOptedIn: true, uloOptedIn: true }]);
    if (rpc === "messaging_conversation_get") return Response.json({ conversation, userRole: "uno", myOptIn: true, theirOptIn: true, isArchived: false, hasMore: false, messages: [inbound] });
    if (rpc === "messaging_send_message") { state.sends.push({ owner: owner.name, body }); return Response.json({ message: { id: "sent", conversationId: conversation.id, senderUserId: owner.subject, body: body.body, sentAt: new Date().toISOString(), readAt: null } }); }
    if (rpc === "license_groups_get_all") return Response.json([]);
    if (rpc === "licenses_get_uno_licenses_summary") return Response.json([]);
    if (rpc === "licenses_get_activation_credits_balance") return Response.json(0);
    throw new Error(`Unexpected network destination: ${parsed.hostname}${parsed.pathname}`);
  };
  const baseEnv = { NODE_ENV: "development", BFF_MODE: "live", NODEHUB_REVIEWED_MESSAGING: "1", NODEHUB_DEPLOYMENT: "vercel-functions", UNETWORK_ALLOWED_ORIGINS: ORIGIN, NODEHUB_STORAGE_KEY_NEXT: "ab".repeat(32), DB: db, AUTOMATION_QUEUE: { send: async () => {} },
    NODEHUB_AGENT_ENABLED: "1", NODEHUB_AGENT_WRITES: "1", NODEHUB_AGENT_LEASE_REVIEW: "1", NODEHUB_AGENT_LEASE_REVOKE: "1", UNETWORK_LIVE_MUTATIONS: "1", CCV_NODEHUB_CLAIM_STATUS_SECRET: CLAIM_SECRET,
    NODEHUB_AGENT_URL: "https://agent.example.test", ...OIDC };
  let handler = createBffRequestHandler({ env: { ...baseEnv, ...extra }, upstreamFetch, bufferedResponse: true });
  const request = async (path, { method = "GET", body, headers = {} } = {}) => {
    const response = await runNodeHandler(handler, new Request(ORIGIN + path, { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) }));
    return { status: response.status, body: await response.json().catch(() => null), cookies: response.headers.getSetCookie() };
  };
  const browser = async (owner, path, body, headers = {}) => {
    const result = await request(path, { method: body === undefined ? "GET" : "POST", body, headers: { origin: ORIGIN, ...(owner?.cookie ? { cookie: owner.cookie } : {}), ...headers } });
    if (owner && result.cookies.length) owner.cookie = result.cookies.map(value => value.split(";")[0]).join("; ");
    return result;
  };
  for (const owner of Object.values(owners)) {
    signing = owner;
    const challenge = await browser(owner, "/api/auth/challenge", { address: owner.account.address, chainId: 1 });
    assert.equal(challenge.status, 200, JSON.stringify(challenge.body));
    const verified = await browser(owner, "/api/auth/verify", { message: challenge.body.message, signature: await owner.account.signMessage({ message: challenge.body.message }) });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    owner.accountId = (await db.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind(owner.subject).first()).id;
  }
  // The early-match program belongs to Alice's account only.
  for (const owner of Object.values(owners)) owner.license = owner.fleet[0].id;
  const restart = (more = {}) => { handler = createBffRequestHandler({ env: { ...baseEnv, NODEHUB_AGENT_TENANT_IDS: `${owners.alice.accountId}, ${owners.bruno.accountId}`, NODEHUB_GROK_BROADCAST_TENANT_ID: owners.alice.accountId, ...extra, ...more }, upstreamFetch, bufferedResponse: true }); };
  restart();
  const service = (path, body, { bearer = token(), headers = {} } = {}) => request(`/api/agent/v1/${path}`, { method: "POST", body, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers } });
  const tool = (owner, sessionId, name, input = {}, options) => service("tool", { accountId: owner.accountId, subjectId: owner.subject, sessionId, tool: name, input }, options);
  const bind = (owner, sessionId) => handler.agentGateway.bind({ accountId: owner.accountId, subjectId: owner.subject }, { sessionId, title: "Inactive licenses" });
  return { db, owners, state, request, browser, service, tool, bind, restart, find, get handler() { return handler; }, signAs: owner => { signing = owner; } };
}

const code = result => result.body?.error?.code;
const data = result => result.body.data.data ?? result.body.data;

/** The tool envelope is `{ data: { data: ... } }` for reads; a failure carries `error.code`. */
async function review(h, owner, session, { definition = "all_three", windowDays = 90 } = {}) {
  let survey;
  // The account's license list is built in the background on first use; the survey asks again.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    survey = await h.tool(owner, session, "survey_inactive_licenses", { windowDays });
    if (code(survey) !== "LICENSE_INVENTORY_BUILDING") break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(survey.status, 200, JSON.stringify(survey.body));
  const { reviewId } = data(survey);
  let last;
  for (let step = 0; step < 40; step += 1) {
    const result = await h.tool(owner, session, "check_inactive_licenses", { reviewId, definition });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    last = data(result);
    if (last.state !== "checking") break;
    if (last.retryAfterMs) await new Promise(resolve => setTimeout(resolve, Math.min(last.retryAfterMs, 400)));
  }
  return { reviewId, survey: data(survey), last };
}
const ids = ({ actionId, digest }) => ({ actionId, digest });
const phrase = count => `REVOKE ${count} LEASE${count === 1 ? "" : "S"}`;
const decide = (h, owner, action, extra = {}, headers = {}) => h.browser(owner, `/api/agent/actions/${action.actionId}/decision`, { decision: "approve", digest: action.digest, acknowledgement: phrase(action.count), ...extra }, headers);

async function prepare(h, owner, session, reviewId, input = {}) {
  const result = await h.tool(owner, session, "prepare_lease_revoke", { reviewId, ...input });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const { actionId, digest, count } = data(result);
  return { actionId, digest, count };
}
async function runAll(h, owner, session, action) {
  let last;
  for (let step = 0; step < 60; step += 1) {
    const result = await h.tool(owner, session, "run_lease_revoke", ids(action));
    assert.equal(result.status, 200, JSON.stringify(result.body));
    last = data(result);
    if (last.done) return last;
    await new Promise(resolve => setTimeout(resolve, Math.min(last.retryAfterMs || 50, 400)));
  }
  throw new Error(`the run did not finish: ${JSON.stringify(last)}`);
}

const endedBy = (h, owner) => h.state.ends.filter(end => end.owner === owner.name).map(end => end.body.licenseId).sort();

test("a review, a typed approval and a run end exactly the proven licenses, once each, as their owner", async t => {
  const h = await harness(t, { claims: { "alice-L6": "open" } });
  const { alice, bruno } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  await h.bind(bruno, "wrun_bruno_one");

  const status = (await h.browser(alice, "/api/agent/status")).body.data;
  assert.equal(status.leaseReview, true);
  assert.equal(status.leaseRevoke, true);

  const { reviewId, survey, last } = await review(h, alice, "wrun_alice_one");
  assert.equal(survey.totalLicenses, 8);
  assert.equal(survey.leased, 8);
  const allThree = survey.definitions.find(item => item.definition === "all_three");
  assert.equal(allThree.atMost, 4, "L3 to L6 are silent on every account-wide signal; L7 checked in");
  assert.equal(last.state, "complete", JSON.stringify(last));
  assert.equal(last.history.proven, true);
  assert.equal(last.eligible, 3);
  assert.deepEqual(last.held.map(item => [item.reason, item.count]), [["early_match_claim_open", 1]]);
  assert.equal(h.state.ends.length, 0, "reviewing ends nothing");

  const report = data(await h.tool(alice, "wrun_alice_one", "get_inactive_report", { reviewId }));
  assert.deepEqual(report.licenses.map(item => item.licenseId).sort(), ["alice-L3", "alice-L4", "alice-L5"]);
  assert.ok(report.licenses.every(item => item.proof === "observed"));

  const action = await prepare(h, alice, "wrun_alice_one", reviewId);
  assert.equal(action.count, 3);
  assert.equal(h.state.ends.length, 0, "preparing ends nothing");
  // Not approved yet.
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "run_lease_revoke", ids(action))), "AGENT_APPROVAL_REQUIRED");
  assert.equal(h.state.ends.length, 0);

  assert.equal((await decide(h, alice, action)).status, 200);
  const done = await runAll(h, alice, "wrun_alice_one", action);
  assert.equal(done.list, "finished");
  assert.equal(done.counts.revoked, 3);
  assert.deepEqual(endedBy(h, alice), ["alice-L3", "alice-L4", "alice-L5"], "one end call per license");
  assert.ok(h.state.endBearers.every(bearer => bearer === `Bearer ${alice.bearer}`), "the owner's own bearer");
  assert.deepEqual(h.state.ends.map(end => Object.keys(end.body)), [["licenseId"], ["licenseId"], ["licenseId"]]);
  assert.equal(h.state.ends.filter(end => end.owner === "bruno").length, 0);
  assert.equal(h.state.claimCalls > 0, true);

  // Running again, or asking again, ends nothing more.
  const again = await runAll(h, alice, "wrun_alice_one", action);
  assert.equal(again.done, true);
  assert.equal(h.state.ends.length, 3);
  const row = await h.db.prepare("SELECT state FROM agent_actions WHERE id = ?").bind(action.actionId).first();
  assert.equal(row.state, "verified");

  // The card and the list read for the owner, and say nothing a bearer could use.
  const card = (await h.browser(alice, `/api/agent/actions/${action.actionId}`)).body.data;
  assert.equal(card.leases.state, "finished");
  assert.equal(card.leases.phrase, phrase(3));
  const list = await h.browser(alice, `/api/agent/actions/${action.actionId}/list`);
  assert.deepEqual(list.body.data.items.map(item => [item.licenseId, item.state]), [["alice-L3", "revoked"], ["alice-L4", "revoked"], ["alice-L5", "revoked"]]);
  const items = await h.browser(alice, `/api/agent/lease-reviews/${reviewId}/items`);
  assert.equal(items.status, 200, JSON.stringify(items.body));
  const shown = JSON.stringify([report, card, list.body, items.body, (await h.browser(alice, `/api/agent/lease-reviews/${reviewId}`)).body]);
  assert.doesNotMatch(shown, /LEASECODE|lease_ref|lr_[0-9a-f]{16}|leaseRef|0x[0-9a-fA-F]{40}|alice-access|walletAddress|leaseCode|bearer/i);
});

test("the owner's typed phrase, from their own page, is the only thing that approves a list", async t => {
  const h = await harness(t, { claims: { "alice-L6": "open" } });
  const { alice, bruno } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  const { reviewId } = await review(h, alice, "wrun_alice_one");
  const action = await prepare(h, alice, "wrun_alice_one", reviewId);
  assert.equal(action.count, 3);
  const decision = `/api/agent/actions/${action.actionId}/decision`;
  const attempt = (owner, body, headers) => h.browser(owner, decision, body, headers);
  const exact = { decision: "approve", digest: action.digest, acknowledgement: phrase(3) };

  for (const [label, acknowledgement] of [["missing", undefined], ["empty", ""], ["lower case", phrase(3).toLowerCase()], ["wrong count", phrase(2)], ["singular", phrase(1)], ["padded", ` ${phrase(3)} `], ["trailing text", `${phrase(3)}.`], ["a number", 3]]) {
    const result = await attempt(alice, acknowledgement === undefined ? { decision: "approve", digest: action.digest } : { ...exact, acknowledgement });
    assert.equal(result.status, 400, label);
    assert.ok(["AGENT_PHRASE_REQUIRED", "AGENT_DECISION_INVALID"].includes(code(result)), `${label} ${code(result)}`);
  }
  assert.equal(code(await attempt(alice, { ...exact, digest: "0".repeat(64) })), "AGENT_ACTION_CHANGED");
  assert.equal(code(await attempt(alice, { ...exact, extra: true })), "AGENT_DECISION_INVALID");
  assert.equal(code(await attempt(bruno, exact)), "AGENT_ACTION_NOT_FOUND", "another owner's cookie");
  assert.equal((await attempt(null, exact)).status, 401);
  assert.equal((await h.request(decision, { method: "POST", body: exact, headers: { cookie: alice.cookie } })).status, 403, "no Origin");
  assert.equal((await attempt(alice, exact, { origin: "https://evil.example" })).status, 403);
  assert.equal((await attempt(alice, exact, { "sec-fetch-site": "cross-site" })).status, 403);
  // The agent's own credential is not an approval, and the service routes still refuse a browser.
  assert.equal((await h.request(decision, { method: "POST", body: exact, headers: { authorization: `Bearer ${token()}`, origin: ORIGIN } })).status, 401);
  assert.equal((await h.tool(alice, "wrun_alice_one", "survey_inactive_licenses", {}, { headers: { cookie: alice.cookie } })).status, 401);
  assert.equal((await h.tool(alice, "wrun_alice_one", "run_lease_revoke", ids(action), { headers: { origin: ORIGIN, "sec-fetch-site": "same-origin" } })).status, 401);
  // None of that approved anything.
  assert.equal((await h.browser(alice, `/api/agent/actions/${action.actionId}`)).body.data.state, "prepared");
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "run_lease_revoke", ids(action))), "AGENT_APPROVAL_REQUIRED");

  // Declining takes no phrase, refuses one, and a replayed approval never revives it.
  assert.equal(code(await attempt(alice, { decision: "reject", digest: action.digest, acknowledgement: phrase(3) })), "AGENT_DECISION_INVALID");
  assert.equal((await attempt(alice, { decision: "reject", digest: action.digest })).body.data.state, "rejected");
  assert.equal(code(await attempt(alice, exact)), "AGENT_ACTION_ALREADY_DECIDED");
  assert.equal((await h.browser(alice, `/api/agent/actions/${action.actionId}`)).body.data.state, "rejected");
  const rejected = await h.tool(alice, "wrun_alice_one", "run_lease_revoke", ids(action));
  assert.match(data(rejected).meaning, /did not approve/);
  assert.equal(data(rejected).done, true);

  // A later list is a different action: the old phrase and digest do not carry over.
  const second = await prepare(h, alice, "wrun_alice_one", reviewId);
  assert.notEqual(second.actionId, action.actionId);
  assert.equal(code(await h.browser(alice, `/api/agent/actions/${second.actionId}/decision`, { ...exact, digest: action.digest })), "AGENT_ACTION_CHANGED");
  assert.equal(h.state.ends.length, 0, "nothing above ended a lease");
});

test("a list that was tampered with, expired or ended with its conversation never runs", async t => {
  const h = await harness(t);
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  const { reviewId } = await review(h, alice, "wrun_alice_one");

  // Digest checks, before and after approval.
  const first = await prepare(h, alice, "wrun_alice_one", reviewId);
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "run_lease_revoke", { actionId: first.actionId, digest: "0".repeat(64) })), "AGENT_ACTION_CHANGED");
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "execute_action", ids(first))), "AGENT_ACTION_CHANGED", "execute_action refuses a lease action");
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "check_action", { actionId: first.actionId, digest: "0".repeat(64) })) ?? "ok", "ok");

  // The stored list changed after it was shown: approval is refused.
  await h.db.prepare("UPDATE agent_lease_attempts SET lease_ref = 'lr_0000000000000000' WHERE action_id = ? AND seq = 0").bind(first.actionId).run();
  assert.equal(code(await decide(h, alice, first)), "AGENT_ACTION_CHANGED");
  assert.equal((await h.browser(alice, `/api/agent/actions/${first.actionId}`)).body.data.state, "prepared");

  // Changed after approval: the run is refused and nothing is sent.
  const second = await prepare(h, alice, "wrun_alice_one", reviewId);
  assert.equal((await decide(h, alice, second)).status, 200);
  await h.db.prepare("DELETE FROM agent_lease_attempts WHERE action_id = ? AND seq = 2").bind(second.actionId).run();
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "run_lease_revoke", ids(second))), "AGENT_ACTION_CHANGED");
  assert.equal(h.state.ends.length, 0);

  // A card the owner did not answer in time cannot be approved; one approved and left cannot be run.
  const third = await prepare(h, alice, "wrun_alice_one", reviewId);
  const fourth = await prepare(h, alice, "wrun_alice_one", reviewId);
  assert.equal((await decide(h, alice, fourth)).status, 200);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 16 * 60 * 1000 });
  assert.equal(code(await decide(h, alice, third)), "AGENT_ACTION_EXPIRED");
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "run_lease_revoke", ids(fourth))), "AGENT_ACTION_EXPIRED");
  assert.equal((await h.tool(alice, "wrun_alice_one", "check_action", ids(third))).body.data.ok, false);
  t.mock.timers.reset();
  assert.equal(h.state.ends.length, 0);

  // Ending the conversation closes what it was waiting for.
  const fifth = await prepare(h, alice, "wrun_alice_one", reviewId);
  assert.equal(await h.handler.agentGateway.archive({ accountId: alice.accountId, subjectId: alice.subject }, "wrun_alice_one"), true);
  assert.equal(code(await decide(h, alice, fifth)), "AGENT_ACTION_ALREADY_DECIDED");
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "run_lease_revoke", ids(fifth))), "AGENT_SESSION_NOT_FOUND");
  assert.equal(h.state.ends.length, 0);
});

test("a message action and a lease action are not interchangeable", async t => {
  const h = await harness(t);
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  const message = await h.tool(alice, "wrun_alice_one", "prepare_reply", { licenseId: alice.license, body: "Please check port 443." });
  assert.equal(message.status, 200, JSON.stringify(message.body));
  const messageAction = { actionId: data(message).actionId, digest: data(message).digest };
  const { reviewId } = await review(h, alice, "wrun_alice_one");
  const lease = await prepare(h, alice, "wrun_alice_one", reviewId);

  // The approval of a message is not an approval of a revoke, and the reverse.
  assert.equal((await h.browser(alice, `/api/agent/actions/${messageAction.actionId}/decision`, { decision: "approve", digest: messageAction.digest })).status, 200);
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "run_lease_revoke", messageAction)), "AGENT_ACTION_CHANGED", "run_lease_revoke refuses a message action");
  assert.equal(code(await h.browser(alice, `/api/agent/actions/${messageAction.actionId}/decision`, { decision: "approve", digest: messageAction.digest, acknowledgement: phrase(3) })), "AGENT_DECISION_INVALID", "a message takes no phrase");
  assert.equal(code(await h.browser(alice, `/api/agent/actions/${messageAction.actionId}/list`)), "AGENT_ACTION_NOT_FOUND");
  assert.equal(code(await h.browser(alice, `/api/agent/actions/${messageAction.actionId}/stop`, {})), "AGENT_ACTION_NOT_FOUND");
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "execute_action", ids(lease))), "AGENT_ACTION_CHANGED", "execute_action refuses a lease action");
  assert.equal((await h.browser(alice, `/api/agent/actions/${lease.actionId}`)).body.data.state, "prepared");
  assert.equal(h.state.ends.length, 0);
  assert.equal(h.state.sends.length, 0);
});

test("another owner's review, list and run are simply not found, and an account with no early-match program holds everything", async t => {
  const h = await harness(t);
  const { alice, bruno } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  await h.bind(bruno, "wrun_bruno_one");
  const mine = await review(h, alice, "wrun_alice_one");
  const action = await prepare(h, alice, "wrun_alice_one", mine.reviewId);
  assert.equal((await decide(h, alice, action)).status, 200);

  // Bruno names Alice's ids.
  const tool = (name, input) => h.tool(bruno, "wrun_bruno_one", name, input);
  assert.equal(code(await tool("check_inactive_licenses", { reviewId: mine.reviewId, definition: "all_three" })), "AGENT_REVIEW_NOT_FOUND");
  assert.equal(code(await tool("get_inactive_report", { reviewId: mine.reviewId })), "AGENT_REVIEW_NOT_FOUND");
  assert.equal(code(await tool("prepare_lease_revoke", { reviewId: mine.reviewId })), "AGENT_REVIEW_NOT_FOUND");
  assert.equal(code(await tool("run_lease_revoke", ids(action))), "AGENT_ACTION_NOT_FOUND");
  assert.equal(code(await tool("check_action", ids(action))), "AGENT_ACTION_NOT_FOUND");
  assert.equal(code(await h.tool(alice, "wrun_bruno_one", "run_lease_revoke", ids(action))), "AGENT_SESSION_NOT_FOUND", "nor through his conversation");
  for (const path of [`/api/agent/lease-reviews/${mine.reviewId}`, `/api/agent/lease-reviews/${mine.reviewId}/items`, `/api/agent/actions/${action.actionId}`, `/api/agent/actions/${action.actionId}/list`]) assert.equal(code(await h.browser(bruno, path)), path.includes("lease-reviews") ? "AGENT_REVIEW_NOT_FOUND" : "AGENT_ACTION_NOT_FOUND", path);
  assert.equal(code(await h.browser(bruno, `/api/agent/actions/${action.actionId}/stop`, {})), "AGENT_ACTION_NOT_FOUND");
  assert.equal(h.state.ends.length, 0);
  assert.equal(await h.db.prepare("SELECT state FROM agent_lease_batches WHERE action_id = ?").bind(action.actionId).first().then(row => row.state), "proposed");

  // Bruno's own review: his account has no early-match program, so no claim is ever read for it.
  h.state.claimIds.length = 0;
  const his = await review(h, bruno, "wrun_bruno_one");
  assert.equal(his.last.state, "complete");
  assert.equal(his.last.eligible, 0);
  assert.deepEqual(his.last.held.map(item => [item.reason, item.count]), [["claim_status_unknown", 4]]);
  assert.ok(h.state.claimIds.every(id => !id.startsWith("bruno")), "no claim question about his licenses went to the claim service");
  assert.equal(code(await h.tool(bruno, "wrun_bruno_one", "prepare_lease_revoke", { reviewId: his.reviewId })), "AGENT_LEASE_NONE_ELIGIBLE");
  // His own lease list, taken from Alice's, is refused too.
  assert.equal(code(await h.tool(bruno, "wrun_bruno_one", "prepare_lease_revoke", { reviewId: his.reviewId, licenseIds: ["alice-L3"] })), "AGENT_LICENSE_NOT_ELIGIBLE");
  assert.equal(h.state.ends.length, 0);
});

test("each switch, on its own, stops reviews or revokes, and no end call is made", async t => {
  const reviewOff = await harness(t, { env: { NODEHUB_AGENT_LEASE_REVIEW: "0" } });
  {
    const { alice } = reviewOff.owners;
    await reviewOff.bind(alice, "wrun_alice_one");
    const status = (await reviewOff.browser(alice, "/api/agent/status")).body.data;
    assert.deepEqual([status.leaseReview, status.leaseRevoke], [false, false]);
    assert.equal(code(await reviewOff.tool(alice, "wrun_alice_one", "survey_inactive_licenses", {})), "AGENT_LEASE_REVIEW_UNAVAILABLE");
    assert.equal(code(await reviewOff.tool(alice, "wrun_alice_one", "prepare_lease_revoke", { reviewId: "x".repeat(32) })), "AGENT_LEASE_REVIEW_UNAVAILABLE");
    assert.equal(reviewOff.state.bearers.length, 0, "an off switch reads nothing");
    assert.equal(reviewOff.state.ends.length, 0);
  }

  // Each of the three that a revoke needs, switched off after the review is done and the list approved.
  const cases = [
    ["revoke switch", { NODEHUB_AGENT_LEASE_REVOKE: "0" }, { review: true, revoke: false }],
    ["agent writes", { NODEHUB_AGENT_WRITES: "0" }, { review: true, revoke: false }],
    ["live mutations", { UNETWORK_LIVE_MUTATIONS: "0" }, { review: true, revoke: true }],
  ];
  for (const [label, env, shown] of cases) {
    const h = await harness(t, { claims: { "alice-L6": "open" } });
    const { alice } = h.owners;
    await h.bind(alice, "wrun_alice_one");
    const { reviewId } = await review(h, alice, "wrun_alice_one");
    const approved = await prepare(h, alice, "wrun_alice_one", reviewId);
    assert.equal((await decide(h, alice, approved)).status, 200);
    const pending = await prepare(h, alice, "wrun_alice_one", reviewId);

    h.restart(env);
    const status = (await h.browser(alice, "/api/agent/status")).body.data;
    assert.deepEqual([status.leaseReview, status.leaseRevoke], [shown.review, shown.revoke], label);
    const refused = await h.tool(alice, "wrun_alice_one", "run_lease_revoke", ids(approved));
    assert.ok(["AGENT_LEASE_REVOKE_DISABLED", "AGENT_WRITES_DISABLED"].includes(code(refused)), `${label}: ${JSON.stringify(refused.body)}`);
    assert.ok(refused.status >= 400, label);
    if (env.NODEHUB_AGENT_LEASE_REVOKE === "0" || env.NODEHUB_AGENT_WRITES === "0") {
      const prepareAgain = await h.tool(alice, "wrun_alice_one", "prepare_lease_revoke", { reviewId });
      assert.ok(["AGENT_LEASE_REVOKE_DISABLED", "AGENT_WRITES_DISABLED"].includes(code(prepareAgain)), label);
      assert.ok(["AGENT_LEASE_REVOKE_DISABLED", "AGENT_WRITES_DISABLED"].includes(code(await decide(h, alice, pending))), `${label} approval`);
    }
    // Reading stays on when only a write switch is off.
    if (env.NODEHUB_AGENT_LEASE_REVIEW !== "0") assert.equal((await h.tool(alice, "wrun_alice_one", "get_inactive_report", { reviewId })).status, 200, label);
    assert.equal(h.state.ends.length, 0, `${label}: no end call`);
    // The same list runs once it is switched back on: nothing was spent or lost.
    h.restart();
    const resumed = await runAll(h, alice, "wrun_alice_one", approved);
    assert.equal(resumed.list === "finished" || resumed.done, true, label);
    assert.equal(h.state.ends.length, 3, `${label}: after switching back on`);
  }
});

test("stopping a list ends it, and what has not been ended stays ended-never", async t => {
  const h = await harness(t, { claims: { "alice-L6": "open" } });
  const { alice, bruno } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  const { reviewId } = await review(h, alice, "wrun_alice_one");

  // Stopped before any step.
  const early = await prepare(h, alice, "wrun_alice_one", reviewId);
  const stopped = await h.browser(alice, `/api/agent/actions/${early.actionId}/stop`, {});
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
  assert.equal(stopped.body.data.leases.state, "stopped");
  assert.equal(code(await h.browser(alice, `/api/agent/actions/${early.actionId}/stop`, { force: true })), "AGENT_DECISION_INVALID");
  assert.equal((await decide(h, alice, early)).status, 200);
  assert.equal(data(await h.tool(alice, "wrun_alice_one", "run_lease_revoke", ids(early))).done, true);
  assert.equal(h.state.ends.length, 0, "a stopped list sends nothing even once approved");

  // Stopped from the page while it runs: the end in flight finishes, no further one is sent.
  const running = await prepare(h, alice, "wrun_alice_one", reviewId);
  assert.equal((await decide(h, alice, running)).status, 200);
  h.state.onEnd = async () => {
    h.state.onEnd = null;
    assert.equal(code(await h.browser(bruno, `/api/agent/actions/${running.actionId}/stop`, {})), "AGENT_ACTION_NOT_FOUND", "not by another owner");
    assert.equal((await h.browser(alice, `/api/agent/actions/${running.actionId}/stop`, {})).status, 200);
  };
  const result = await runAll(h, alice, "wrun_alice_one", running);
  assert.equal(result.done, true);
  assert.equal(h.state.ends.length, 1, JSON.stringify(result));
  assert.equal(result.list, "stopped");
  const list = (await h.browser(alice, `/api/agent/actions/${running.actionId}/list`)).body.data.items;
  assert.deepEqual(list.map(item => item.state).sort(), ["queued", "queued", "revoked"]);
  await runAll(h, alice, "wrun_alice_one", running);
  assert.equal(h.state.ends.length, 1, "running it again sends nothing");
});

test("a license that changed after the report is skipped, with the reason, and never ended", async t => {
  const claims = {};
  const h = await harness(t, { claims });
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  const { reviewId, last } = await review(h, alice, "wrun_alice_one");
  assert.equal(last.eligible, 4, "no claim yet: L3 to L6 are all proven");
  const action = await prepare(h, alice, "wrun_alice_one", reviewId);
  assert.equal(action.count, 4);
  assert.equal((await decide(h, alice, action)).status, 200);

  // Between the report and the run: a claim is opened, one license earns again, one is leased to someone else, one is already gone.
  claims["alice-L3"] = "open";
  h.find(alice, "alice-L4").active = true;
  h.find(alice, "alice-L5").code = `LEASECODE-alice-new-${"n".repeat(12)}`;
  h.find(alice, "alice-L6").ended = true;
  const done = await runAll(h, alice, "wrun_alice_one", action);
  assert.equal(h.state.ends.length, 0, JSON.stringify(done));
  assert.equal(done.list, "finished");
  const reasons = Object.fromEntries(done.reasons.map(item => [item.reason, item.count]));
  assert.deepEqual(reasons, { early_match_claim_open: 1, activity_resumed: 1, lease_changed: 1, not_leased: 1 });
  assert.equal((await h.db.prepare("SELECT state FROM agent_actions WHERE id = ?").bind(action.actionId).first()).state, "failed", "nothing was ended");
});

test("the first end must be read back before a second is sent, and an unconfirmed one is never repeated", async t => {
  for (const mode of ["noop", "refused"]) {
    const h = await harness(t, { claims: { "alice-L6": "open" } });
    const { alice } = h.owners;
    await h.bind(alice, "wrun_alice_one");
    const { reviewId } = await review(h, alice, "wrun_alice_one");
    const action = await prepare(h, alice, "wrun_alice_one", reviewId);
    assert.equal((await decide(h, alice, action)).status, 200);
    h.state.endMode = mode;
    const done = await runAll(h, alice, "wrun_alice_one", action);
    assert.equal(h.state.ends.length, 1, `${mode}: the second license is never tried`);
    assert.equal(done.list, "stopped");
    assert.equal(done.reason, "first_not_confirmed");
    const attempts = (await h.db.prepare("SELECT state, reason FROM agent_lease_attempts WHERE action_id = ? ORDER BY seq").bind(action.actionId).all()).results;
    assert.deepEqual(attempts.map(row => row.state).sort(), ["queued", "queued", mode === "noop" ? "unconfirmed" : "failed"].sort());
    await runAll(h, alice, "wrun_alice_one", action);
    assert.equal(h.state.ends.length, 1, `${mode}: asking again sends nothing`);
    assert.equal((await h.db.prepare("SELECT state FROM agent_actions WHERE id = ?").bind(action.actionId).first()).state, mode === "noop" ? "unconfirmed" : "failed");

    // The same license cannot be ended again from a new list while the first attempt is unresolved.
    if (mode === "noop") {
      h.state.endMode = "ok";
      const fresh = await review(h, alice, "wrun_alice_one");
      assert.ok(fresh.last.eligible >= 3);
      const retry = await prepare(h, alice, "wrun_alice_one", fresh.reviewId, { licenseIds: [h.state.ends[0].body.licenseId] });
      assert.equal((await decide(h, alice, retry)).status, 200);
      const result = await runAll(h, alice, "wrun_alice_one", retry);
      assert.equal(h.state.ends.length, 1, "the unresolved license is held");
      assert.deepEqual(result.reasons.map(item => item.reason), ["prior_attempt_unresolved"]);
    }
  }
});

test("a window uNetwork cannot answer is refused outright, and a rule cannot change under a running review", async t => {
  const h = await harness(t);
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  h.state.historyShort = true;
  const short = await review(h, alice, "wrun_alice_one");
  assert.equal(short.last.state, "failed");
  assert.equal(short.last.reason, "history_window_unproven");
  assert.equal(short.last.eligible, 0);
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "prepare_lease_revoke", { reviewId: short.reviewId })), "AGENT_REVIEW_INCOMPLETE");
  // A shorter window the same answer does prove.
  const shorter = await review(h, alice, "wrun_alice_one", { windowDays: 30 });
  assert.equal(shorter.last.state, "complete");
  assert.equal(shorter.last.history.proven, true);

  h.state.historyShort = false;
  const full = await review(h, alice, "wrun_alice_one", { definition: "all_three" });
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "check_inactive_licenses", { reviewId: full.reviewId, definition: "uptime_only" })), "AGENT_REVIEW_RULE_FIXED");
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "check_inactive_licenses", { reviewId: full.reviewId, definition: "nonsense" })), "AGENT_INPUT_INVALID");
  assert.equal(h.state.ends.length, 0);
});

test("no lease code, bearer or wallet is stored in the lease tables or audit, and every step is audited", async t => {
  const h = await harness(t, { claims: { "alice-L6": "open" } });
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  const { reviewId } = await review(h, alice, "wrun_alice_one");
  const action = await prepare(h, alice, "wrun_alice_one", reviewId);
  assert.equal((await decide(h, alice, action)).status, 200);
  await runAll(h, alice, "wrun_alice_one", action);
  assert.equal(h.state.ends.length, 3);

  const dump = {};
  for (const table of ["agent_lease_reviews", "agent_lease_review_items", "agent_lease_batches", "agent_lease_attempts", "audit_events", "agent_actions", "agent_conversations"]) dump[table] = JSON.stringify((await h.db.prepare(`SELECT * FROM ${table}`).all()).results);
  for (const [table, text] of Object.entries(dump)) {
    assert.ok(text.length > 2, `${table} has rows`);
    assert.doesNotMatch(text, /LEASECODE/, `${table}: lease code`);
    assert.doesNotMatch(text, /alice-access|alice-refresh/, `${table}: bearer`);
    assert.ok(!text.toLowerCase().includes(alice.account.address.toLowerCase()), `${table}: wallet`);
  }
  assert.match(dump.agent_lease_attempts, /lr_[0-9a-f]{16}/, "a keyed reference, not the code, binds the list to the lease");
  const audit = (await h.db.prepare("SELECT event_type, metadata FROM audit_events WHERE event_type LIKE 'agent_lease_%'").all()).results;
  for (const type of ["agent_lease_review", "agent_lease_batch", "agent_lease_revoke"]) assert.ok(audit.some(row => row.event_type === type), type);
  assert.deepEqual([...new Set(audit.filter(row => row.event_type === "agent_lease_review").map(row => JSON.parse(row.metadata).state))].sort(), ["checking", "complete", "surveyed"]);
  assert.equal(audit.filter(row => row.event_type === "agent_lease_revoke").length, 3);
  assert.doesNotMatch(JSON.stringify(audit), /alice-L|node|acct_|wrun_/);
});
