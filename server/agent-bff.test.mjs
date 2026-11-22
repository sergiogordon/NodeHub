/**
 * The agent API against the real BFF, real SQL and two real owners.
 * Every provider answer is synthetic; nothing leaves the process.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import test from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "./bff.mjs";
import { createAgentGateway } from "./agent/gateway.mjs";
import { AGENT_READS } from "./agent/reads.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

const ORIGIN = "http://localhost:8787";
const OIDC = { NODEHUB_AGENT_OIDC_TEAM: "synthetic-team", NODEHUB_AGENT_OIDC_TEAM_ID: "team_syntheticteam01", NODEHUB_AGENT_PROJECT_ID: "prj_syntheticagent01", NODEHUB_AGENT_PROJECT_NAME: "nodehub-agent" };
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const strangerKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: "jwk" }), kid: "key-one", alg: "RS256", use: "sig" };
const part = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

function token(claims = {}, { header = {}, key = keys.privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = part({ alg: "RS256", typ: "JWT", kid: "key-one", ...header });
  const body = part({ iss: "https://oidc.vercel.com/synthetic-team", aud: "https://vercel.com/synthetic-team", sub: "owner:synthetic-team:project:nodehub-agent:environment:production", owner_id: "team_syntheticteam01", project_id: "prj_syntheticagent01", environment: "production", iat: now, nbf: now - 5, exp: now + 600, ...claims });
  return `${head}.${body}.${createSign("RSA-SHA256").update(`${head}.${body}`).sign(key).toString("base64url")}`;
}

async function harness(t, { env: extra = {} } = {}) {
  const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
  const owners = {};
  const state = { sends: [], jwks: 0, sendMode: "ok", bearers: [], onSend: null };
  for (const name of ["alice", "bruno", "casey"]) {
    const account = privateKeyToAccount(generatePrivateKey());
    owners[name] = { name, account, subject: `${name}-subject`, bearer: `${name}-access`, license: `${name}-license`, cookie: "", messages: [
      { id: `${name}-inbound`, conversationId: `${name}-conversation`, senderUserId: `${name}-ulo`, body: `Hello from ${name}'s user`, sentAt: new Date(Date.now() - 3600000).toISOString(), readAt: null },
    ] };
  }
  const byAddress = address => Object.values(owners).find(owner => owner.account.address.toLowerCase() === address.toLowerCase());
  let signing = null;
  const record = owner => ({ conversation: { id: `${owner.name}-conversation`, licenseId: owner.license, leaseId: `${owner.name}-lease`, unoUserId: owner.subject, uloUserId: `${owner.name}-ulo`, unoBlockedAt: null, uloBlockedAt: null, createdAt: "2026-10-01T00:00:00Z", updatedAt: new Date().toISOString() },
    userRole: "uno", myOptIn: true, theirOptIn: true, isArchived: false, hasMore: false, messages: structuredClone(owner.messages) });
  const upstreamFetch = async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.hostname === "oidc.vercel.com") { state.jwks += 1; return Response.json({ keys: [jwk] }); }
    if (parsed.pathname === "/auth/v1/token") return Response.json({ access_token: signing.bearer, refresh_token: `${signing.name}-refresh`, expires_in: 3600, token_type: "bearer", user: { id: signing.subject } });
    if (parsed.pathname === "/auth/v1/user") { const sub = `web3:ethereum:${signing.account.address.toLowerCase()}`; return Response.json({ id: signing.subject, identities: [{ id: sub, user_id: signing.subject, provider: "web3", identity_data: { sub } }] }); }
    if (parsed.pathname.startsWith("/auth/v1/logout")) return Response.json({});
    const owner = Object.values(owners).find(item => options.headers?.authorization === `Bearer ${item.bearer}`);
    assert.ok(owner, "every provider call carries exactly one owner's bearer");
    state.bearers.push([owner.name, parsed.pathname.split("/").at(-1)]);
    if (state.onRead) state.onRead(parsed.pathname.split("/").at(-1));
    const end = name => parsed.pathname.endsWith(name);
    if (end("licenses_get_all_ids")) return Response.json([{ id: owner.license, alias: `${owner.name} node`, isBound: true, isLeased: true, attested: null }]);
    if (end("licenses_get_licenses")) return Response.json([{ id: owner.license, alias: `${owner.name} node`, ownerWalletAddress: owner.account.address, isLeased: true, leaseUserId: `${owner.name}-ulo`, flagged: false, isOnline: true, uptime: 0.985, totalCount: 1 }]);
    if (end("get_lease_id_by_license")) return Response.json({ leaseCode: `${owner.name}-lease`, startAt: "2026-09-01T00:00:00Z", endAt: "2027-09-01T00:00:00Z", sharePercentage: 45, minUptimePercentage: 60 });
    if (end("rewards_get_withdrawals")) return Response.json([{ id: `${owner.name}-withdrawal`, userId: owner.subject, amountMicros: owner.name === "alice" ? 7000000 : 9000000, bypassedMinimum: false, createdAt: "2026-10-01T12:00:00Z", completedAt: null, request: { walletAddress: "private-wallet" } }]);
    if (end("messaging_conversation_get_for_lease")) return Response.json(record(owner).conversation);
    if (end("messaging_conversations_list")) return Response.json([{ id: `${owner.name}-conversation`, licenseId: owner.license, licenseAlias: `${owner.name} node`, unoUserId: owner.subject, lastMessageAt: new Date().toISOString(), lastMessageBody: owner.messages.at(-1).body, lastMessageSenderUserId: `${owner.name}-ulo`, unreadCount: 1, isArchived: false }]);
    if (end("messaging_contact_eligibility_get")) return Response.json([{ activeLeaseId: `${owner.name}-lease`, conversationId: `${owner.name}-conversation`, isEligible: true, reason: "OK", unoUserId: owner.subject, uloUserId: `${owner.name}-ulo`, unoOptedIn: true, uloOptedIn: true }]);
    if (end("messaging_conversation_get")) return Response.json(record(owner));
    if (end("messaging_send_message")) {
      const body = JSON.parse(options.body);
      assert.equal(body.leaseId, `${owner.name}-lease`);
      state.sends.push({ owner: owner.name, body: body.body });
      if (state.onSend) await state.onSend();
      const message = { id: `${owner.name}-sent-${state.sends.length}`, conversationId: `${owner.name}-conversation`, senderUserId: owner.subject, body: body.body, sentAt: new Date().toISOString(), readAt: null };
      state.pendingMessage = { owner, message };
      if (state.sendMode !== "invisible") owner.messages.push(message);
      if (state.sendMode === "lost") throw new Error("synthetic connection loss");
      return Response.json({ message });
    }
    throw new Error(`Unexpected network destination: ${parsed.hostname}${parsed.pathname}`);
  };
  const env = { NODE_ENV: "development", BFF_MODE: "live", NODEHUB_DEPLOYMENT: "vercel-functions", NODEHUB_REVIEWED_MESSAGING: "1", UNETWORK_ALLOWED_ORIGINS: ORIGIN, NODEHUB_STORAGE_KEY_NEXT: "ab".repeat(32), DB: db, AUTOMATION_QUEUE: { send: async () => {} },
    NODEHUB_AGENT_ENABLED: "1", NODEHUB_AGENT_WRITES: "1", NODEHUB_AGENT_URL: "https://agent.example.test", ...OIDC };
  let handler = createBffRequestHandler({ env, upstreamFetch, bufferedResponse: true });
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
  // Alice and Bruno have an agent. Casey is a NodeHub owner without one.
  const restart = (more = {}) => { handler = createBffRequestHandler({ env: { ...env, NODEHUB_AGENT_TENANT_IDS: `${owners.alice.accountId}, ${owners.bruno.accountId}`, ...extra, ...more }, upstreamFetch, bufferedResponse: true }); };
  restart();
  const service = (path, body, { bearer = token(), headers = {} } = {}) => request(`/api/agent/v1/${path}`, { method: "POST", body, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers } });
  const tool = (owner, sessionId, name, input = {}, options) => service("tool", { accountId: owner.accountId, subjectId: owner.subject, sessionId, tool: name, input }, options);
  const bind = (owner, sessionId, title = "Hello") => handler.agentGateway.bind({ accountId: owner.accountId, subjectId: owner.subject }, { sessionId, title });
  const authorize = (owner, details) => handler.agentGateway.authorize({ origin: ORIGIN, cookieHeader: owner.cookie }, details);
  return { db, owners, state, request, browser, service, tool, bind, authorize, restart, get handler() { return handler; }, signAs: owner => { signing = owner; } };
}
const code = result => result.body?.error?.code;

test("an owner without an agent, a signed-out visitor and a disabled deployment all see nothing", async t => {
  const h = await harness(t);
  const alice = await h.browser(h.owners.alice, "/api/agent/status");
  assert.equal(alice.status, 200);
  assert.equal(alice.body.data.available, true);
  assert.doesNotMatch(JSON.stringify(alice.body), /acct_|subject|access|0x/);
  const bruno = await h.browser(h.owners.bruno, "/api/agent/status");
  assert.notEqual(alice.body.data.ownerKey, bruno.body.data.ownerKey);
  for (const visitor of [h.owners.casey, null]) assert.deepEqual((await h.browser(visitor, "/api/agent/status")).body.data, { available: false });
  assert.equal(code(await h.browser(h.owners.casey, "/api/agent/conversations")), "AGENT_UNAVAILABLE");
  assert.equal(code(await h.browser(h.owners.casey, "/api/agent/settings", { model: "anthropic/claude-haiku-5.5" })), "AGENT_UNAVAILABLE");
  await assert.rejects(h.authorize(h.owners.casey, { operation: "create" }), { code: "AGENT_UNAVAILABLE" });
  h.restart({ NODEHUB_AGENT_ENABLED: "0" });
  assert.deepEqual((await h.browser(h.owners.alice, "/api/agent/status")).body.data, { available: false });
  assert.equal(code(await h.tool(h.owners.alice, "wrun_alice_one", "list_withdrawals")), "AGENT_UNAVAILABLE");
  h.restart({ NODEHUB_AGENT_TENANT_IDS: "" });
  assert.deepEqual((await h.browser(h.owners.alice, "/api/agent/status")).body.data, { available: false }, "an empty allowlist is nobody");
});

test("only the agent project's production deployment can use the service API", async t => {
  const h = await harness(t);
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  const past = Math.floor(Date.now() / 1000) - 3600;
  const refused = {
    missing: null,
    garbage: "not-a-token",
    "another project": token({ project_id: "prj_anotherproject1" }),
    "another project name": token({ sub: "owner:synthetic-team:project:other:environment:production" }),
    "another team": token({ owner_id: "team_anotherteam0001" }),
    "another issuer": token({ iss: "https://oidc.vercel.com/other" }),
    "another audience": token({ aud: "https://vercel.com/other" }),
    preview: token({ environment: "preview", sub: "owner:synthetic-team:project:nodehub-agent:environment:preview" }),
    development: token({ environment: "development" }),
    "a person's token": token({ external_sub: "user-1" }),
    expired: token({ exp: past }),
    "not yet valid": token({ nbf: Math.floor(Date.now() / 1000) + 600 }),
    "no expiry": token({ exp: undefined }),
    "no signature algorithm": token({}, { header: { alg: "none" } }),
    "symmetric algorithm": token({}, { header: { alg: "HS256" } }),
    "unknown key": token({}, { header: { kid: "other" } }),
    "another key": token({}, { key: strangerKeys.privateKey }),
    "tampered body": (() => { const [a, , c] = token().split("."); return [a, token({ project_id: "prj_syntheticagent01", extra: 1 }).split(".")[1], c].join("."); })(),
  };
  for (const [name, bearer] of Object.entries(refused)) {
    const result = await h.tool(alice, "wrun_alice_one", "list_withdrawals", {}, { bearer });
    assert.equal(result.status, 401, name);
    assert.equal(code(result), "AGENT_SERVICE_UNAUTHORIZED", name);
  }
  // A browser can never be here, even holding a valid token.
  for (const headers of [{ origin: ORIGIN }, { cookie: alice.cookie }, { "sec-fetch-site": "same-origin" }]) assert.equal((await h.tool(alice, "wrun_alice_one", "list_withdrawals", {}, { headers })).status, 401);
  assert.equal((await h.request("/api/agent/v1/tool")).status, 405);
  assert.equal((await h.service("nothing", {})).status, 404);
  assert.equal(h.state.bearers.length, 0, "no refused caller reached the provider");
  assert.equal((await h.tool(alice, "wrun_alice_one", "list_withdrawals")).status, 200);
});

test("a conversation answers only for the owner who opened it", async t => {
  const h = await harness(t);
  const { alice, bruno, casey } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  await h.bind(bruno, "wrun_bruno_one");

  const mine = await h.tool(alice, "wrun_alice_one", "list_withdrawals");
  assert.equal(mine.body.data.data.withdrawals[0].amount, "$7.00");
  const theirs = await h.tool(bruno, "wrun_bruno_one", "list_withdrawals");
  assert.equal(theirs.body.data.data.withdrawals[0].amount, "$9.00");
  assert.deepEqual([...new Set(h.state.bearers.map(([name]) => name))].sort(), ["alice", "bruno"]);

  h.state.bearers.length = 0;
  const attempts = [
    [{ accountId: bruno.accountId, subject: bruno.subject }, "wrun_alice_one"],
    [{ accountId: alice.accountId, subject: alice.subject }, "wrun_bruno_one"],
    [{ accountId: alice.accountId, subject: bruno.subject }, "wrun_alice_one"],
    [{ accountId: bruno.accountId, subject: alice.subject }, "wrun_alice_one"],
    [{ accountId: casey.accountId, subject: casey.subject }, "wrun_alice_one"],
    [{ accountId: alice.accountId, subject: alice.subject }, "wrun_unbound_one"],
    [{ accountId: "acct_x", subject: "x" }, "wrun_alice_one"],
  ];
  for (const [owner, session] of attempts) {
    const result = await h.tool(owner, session, "list_withdrawals");
    assert.equal(result.status, 404);
    assert.equal(code(result), "AGENT_SESSION_NOT_FOUND");
  }
  assert.equal(h.state.bearers.length, 0);

  // A bound conversation cannot be taken over, listed, opened, stopped or ended by anyone else.
  await assert.rejects(h.bind(bruno, "wrun_alice_one"), { code: "AGENT_SESSION_NOT_FOUND" });
  for (const operation of ["send", "stream", "cancel", "end"]) await assert.rejects(h.authorize(bruno, { operation, sessionId: "wrun_alice_one" }), { code: "AGENT_SESSION_NOT_FOUND" }, operation);
  assert.deepEqual(await h.authorize(alice, { operation: "stream", sessionId: "wrun_alice_one" }), { accountId: alice.accountId, subjectId: alice.subject });
  assert.equal(await h.handler.agentGateway.archive({ accountId: bruno.accountId, subjectId: bruno.subject }, "wrun_alice_one"), false);
  const list = await h.browser(bruno, "/api/agent/conversations");
  assert.deepEqual(list.body.data.conversations.map(item => item.sessionId), ["wrun_bruno_one"]);
  // Titles are sealed at rest.
  const stored = await h.db.prepare("SELECT title FROM agent_conversations WHERE session_id = ?").bind("wrun_alice_one").first();
  assert.match(stored.title, /^v\d\./);

  const waiting = await prepared(h, alice, "wrun_alice_one");
  assert.equal((await h.browser(alice, "/api/agent/status")).body.data.waiting, 1);
  assert.equal((await h.browser(bruno, "/api/agent/status")).body.data.waiting, 0);
  assert.equal(await h.handler.agentGateway.archive({ accountId: alice.accountId, subjectId: alice.subject }, "wrun_alice_one"), true);
  assert.equal((await h.browser(alice, "/api/agent/status")).body.data.waiting, 0);
  assert.equal(code(await approve(h, alice, waiting)), "AGENT_ACTION_ALREADY_DECIDED", "ending a conversation closes what it was waiting for");
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "list_withdrawals")), "AGENT_SESSION_NOT_FOUND", "an ended conversation is closed");
});

test("removing an owner from the list, or signing out, stops the agent at once", async t => {
  const h = await harness(t);
  const { alice, bruno } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  await h.bind(bruno, "wrun_bruno_one");
  h.restart({ NODEHUB_AGENT_TENANT_IDS: bruno.accountId });
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "list_withdrawals")), "AGENT_SESSION_NOT_FOUND");
  assert.equal((await h.tool(bruno, "wrun_bruno_one", "list_withdrawals")).status, 200);
  h.restart();
  assert.equal((await h.tool(alice, "wrun_alice_one", "list_withdrawals")).status, 200);
  h.signAs(alice);
  assert.equal((await h.browser(alice, "/api/auth/logout", {})).status, 200);
  h.state.bearers.length = 0;
  const after = await h.tool(alice, "wrun_alice_one", "list_withdrawals");
  assert.equal(code(after), "PROVIDER_SESSION_UNAVAILABLE");
  assert.equal(h.state.bearers.length, 0);
  assert.deepEqual((await h.browser(alice, "/api/agent/status")).body.data, { available: false });
  await assert.rejects(h.authorize(alice, { operation: "stream", sessionId: "wrun_alice_one" }), { status: 401 });
  assert.equal((await h.tool(bruno, "wrun_bruno_one", "list_withdrawals")).status, 200, "another owner is unaffected");
});

test("tools take only declared fields and reach only catalogue routes", async t => {
  const h = await harness(t);
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  for (const [name, input] of [["get_overview", { owner: "bruno" }], ["search_licenses", { query: "x".repeat(121) }], ["search_licenses", { status: "everything" }], ["search_licenses", { page: 0 }], ["search_licenses", { page: "1" }],
    ["get_license", { licenseId: "../../auth/logout" }], ["get_license", { licenseId: "a?wallet=b" }], ["get_license", {}], ["read_conversation", { licenseId: "a", conversationId: "b/c" }], ["get_license_history", { licenseId: "a", days: 8 }], ["list_messages", []], ["list_messages", "x"]]) {
    const result = await h.tool(alice, "wrun_alice_one", name, input);
    assert.equal(result.status, 400, `${name} ${JSON.stringify(input)}`);
    assert.equal(code(result), "AGENT_INPUT_INVALID");
  }
  for (const name of ["__proto__", "constructor", "toString", "api/auth/logout", "lease_end", ""]) assert.ok([400, 404].includes((await h.tool(alice, "wrun_alice_one", name)).status), name);
  assert.equal(h.state.bearers.length, 0);
  // Every read is a plain GET of an /api route, with no subject selector.
  for (const [name, definition] of Object.entries(AGENT_READS)) {
    const path = definition.path({ licenseId: "x", page: 1, query: "a&b=c", status: "all", days: 30, window: "7d", conversationId: null });
    assert.match(path, /^\/api\/(dashboard|licenses|rewards|statistics|bridge|account|reward-review|license-pass|automation)\b/, name);
    for (const key of new URL(path, ORIGIN).searchParams.keys()) assert.ok(["q", "status", "page", "pageSize", "licenseId", "days", "window", "conversationId"].includes(key), `${name} ${key}`);
  }
  const conversation = await h.tool(alice, "wrun_alice_one", "read_conversation", { licenseId: alice.license });
  assert.equal(conversation.status, 200, JSON.stringify(conversation.body));
  assert.deepEqual(conversation.body.data.data.messages[0].text, { untrustedText: "Hello from alice's user" });
  assert.equal(conversation.body.data.data.canReply, true);
  // Another owner's license id is simply not found.
  assert.ok((await h.tool(alice, "wrun_alice_one", "read_conversation", { licenseId: h.owners.bruno.license })).status >= 400);
});

async function prepared(h, owner, session, body = "Please check that port 443 is open.") {
  const result = await h.tool(owner, session, "prepare_reply", { licenseId: owner.license, body });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const { actionId, digest } = result.body.data;
  return { actionId, digest };
}
const approve = (h, owner, action, decision = "approve") => h.browser(owner, `/api/agent/actions/${action.actionId}/decision`, { decision, digest: action.digest });

test("a reply is sent once, only after the owner approves that exact text", async t => {
  const h = await harness(t);
  const { alice, bruno } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  await h.bind(alice, "wrun_alice_two");
  await h.bind(bruno, "wrun_bruno_one");
  const action = await prepared(h, alice, "wrun_alice_one");
  assert.equal(h.state.sends.length, 0, "preparing sends nothing");
  assert.deepEqual((await h.tool(alice, "wrun_alice_one", "check_action", action)).body.data, { ok: true, state: "prepared", reason: null, meaning: null });

  // Not approved, wrong conversation, wrong owner, altered card.
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "execute_action", action)), "AGENT_APPROVAL_REQUIRED");
  assert.equal(code(await h.tool(alice, "wrun_alice_two", "execute_action", action)), "AGENT_ACTION_NOT_FOUND");
  assert.equal(code(await h.tool(bruno, "wrun_bruno_one", "execute_action", action)), "AGENT_ACTION_NOT_FOUND");
  for (const change of [{ digest: "0".repeat(64) }]) {
    assert.equal((await h.tool(alice, "wrun_alice_one", "check_action", { ...action, ...change })).body.data.ok, false);
    assert.equal(code(await h.tool(alice, "wrun_alice_one", "execute_action", { ...action, ...change })), "AGENT_ACTION_CHANGED");
  }

  // The approval itself: owner, same origin, exact digest.
  assert.equal(code(await approve(h, bruno, action)), "AGENT_ACTION_NOT_FOUND");
  assert.equal(code(await h.browser(h.owners.casey, `/api/agent/actions/${action.actionId}`)), "AGENT_UNAVAILABLE");
  assert.equal((await h.browser(null, `/api/agent/actions/${action.actionId}/decision`, { decision: "approve", digest: action.digest })).status, 401);
  assert.equal(code(await h.browser(alice, `/api/agent/actions/${action.actionId}/decision`, { decision: "approve", digest: "0".repeat(64) })), "AGENT_ACTION_CHANGED");
  assert.equal((await h.request(`/api/agent/actions/${action.actionId}/decision`, { method: "POST", body: { decision: "approve", digest: action.digest }, headers: { cookie: alice.cookie } })).status, 403, "no Origin");
  assert.equal((await h.browser(alice, `/api/agent/actions/${action.actionId}/decision`, { decision: "approve", digest: action.digest }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await h.browser(alice, `/api/agent/actions/${action.actionId}/decision`, { decision: "approve", digest: action.digest }, { "sec-fetch-site": "cross-site" })).status, 403);
  // The agent's own credential is not an approval.
  assert.equal((await h.request(`/api/agent/actions/${action.actionId}/decision`, { method: "POST", body: { decision: "approve", digest: action.digest }, headers: { authorization: `Bearer ${token()}`, origin: ORIGIN } })).status, 401);
  assert.equal(h.state.sends.length, 0);

  const card = (await h.browser(alice, `/api/agent/actions/${action.actionId}`)).body.data;
  assert.equal(card.body, "Please check that port 443 is open.");
  assert.equal(card.recipient, "alice node");
  assert.equal(card.replyingTo.text, "Hello from alice's user");
  assert.equal((await approve(h, alice, action)).body.data.state, "approved");
  assert.equal((await approve(h, alice, action)).body.data.state, "approved", "a repeated click is harmless");
  assert.equal(code(await approve(h, alice, action, "reject")), "AGENT_ACTION_ALREADY_DECIDED");

  const [first, second] = await Promise.all([h.tool(alice, "wrun_alice_one", "execute_action", action), h.tool(alice, "wrun_alice_one", "execute_action", action)]);
  assert.equal(h.state.sends.length, 1, JSON.stringify([first.body, second.body]));
  assert.ok([first, second].some(result => result.body.data.state === "verified"));
  const again = await h.tool(alice, "wrun_alice_one", "execute_action", action);
  assert.equal(again.body.data.state, "verified");
  assert.deepEqual(h.state.sends, [{ owner: "alice", body: "Please check that port 443 is open." }]);
  // A restarted instance, with nothing in memory, still refuses to send again.
  h.restart();
  assert.equal((await h.tool(alice, "wrun_alice_one", "execute_action", action)).body.data.state, "verified");
  assert.equal(h.state.sends.length, 1);

  const audit = (await h.db.prepare("SELECT event_type, metadata FROM audit_events WHERE event_type LIKE 'agent_%'").all()).results;
  assert.ok(["agent_session_started", "agent_action_prepared", "agent_action_decided", "agent_action_finished"].every(type => audit.some(row => row.event_type === type)));
  assert.doesNotMatch(JSON.stringify(audit), /port 443|alice node|alice-license|wrun_/);
  const row = await h.db.prepare("SELECT payload FROM agent_actions").first();
  assert.doesNotMatch(row.payload, /port 443|alice/);
});

test("a declined, expired or superseded reply is never sent", async t => {
  const h = await harness(t);
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  const declined = await prepared(h, alice, "wrun_alice_one", "First");
  assert.equal((await approve(h, alice, declined, "reject")).body.data.state, "rejected");
  assert.equal(code(await approve(h, alice, declined)), "AGENT_ACTION_ALREADY_DECIDED");
  assert.equal((await h.tool(alice, "wrun_alice_one", "execute_action", declined)).body.data.state, "rejected");

  const expired = await prepared(h, alice, "wrun_alice_one", "Second");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 16 * 60 * 1000 });
  assert.equal(code(await approve(h, alice, expired)), "AGENT_ACTION_EXPIRED");
  assert.equal((await h.tool(alice, "wrun_alice_one", "check_action", expired)).body.data.reason, "AGENT_ACTION_EXPIRED");
  t.mock.timers.reset();

  const superseded = await prepared(h, alice, "wrun_alice_one", "Third");
  await approve(h, alice, superseded);
  alice.messages.push({ id: "alice-newer", conversationId: "alice-conversation", senderUserId: "alice-ulo", body: "Wait, it works now", sentAt: new Date().toISOString(), readAt: null });
  const result = await h.tool(alice, "wrun_alice_one", "execute_action", superseded);
  assert.equal(result.body.data.state, "failed");
  assert.equal(result.body.data.reason, "CONVERSATION_CHANGED");
  assert.equal(h.state.sends.length, 0);
});

test("an uncertain delivery is read back and never repeated", async t => {
  const h = await harness(t);
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  h.state.sendMode = "lost";
  const lost = await prepared(h, alice, "wrun_alice_one", "Lost reply");
  await approve(h, alice, lost);
  assert.equal((await h.tool(alice, "wrun_alice_one", "execute_action", lost)).body.data.state, "verified", "the read-back proves it");
  assert.equal(h.state.sends.length, 1);

  h.state.sendMode = "invisible";
  const unknown = await prepared(h, alice, "wrun_alice_one", "Unknown reply");
  await approve(h, alice, unknown);
  assert.equal((await h.tool(alice, "wrun_alice_one", "execute_action", unknown)).body.data.state, "unconfirmed");
  assert.equal((await h.tool(alice, "wrun_alice_one", "execute_action", unknown)).body.data.state, "unconfirmed");
  assert.equal(h.state.sends.length, 2);
  const blocked = await h.tool(alice, "wrun_alice_one", "prepare_reply", { licenseId: alice.license, body: "Trying again" });
  assert.equal(code(blocked), "MESSAGING_DELIVERY_UNCONFIRMED", "nothing new can go out while one is uncertain");
  alice.messages.push(h.state.pendingMessage.message);
  assert.equal((await h.tool(alice, "wrun_alice_one", "execute_action", unknown)).body.data.state, "verified");
  assert.equal(h.state.sends.length, 2);
});

test("an interrupted execution is recovered without a second send", async t => {
  const h = await harness(t);
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  const action = await prepared(h, alice, "wrun_alice_one");
  await approve(h, alice, action);
  // The process that claimed the action died before it could send.
  await h.db.prepare("UPDATE agent_actions SET state = 'executing', revision = revision + 1, updated_at = ? WHERE id = ?").bind(Date.now() - 10 * 60 * 1000, action.actionId).run();
  const result = await h.tool(alice, "wrun_alice_one", "execute_action", action);
  assert.equal(result.body.data.state, "failed");
  assert.equal(result.body.data.reason, "INTERRUPTED_BEFORE_SEND");
  assert.equal(h.state.sends.length, 0);
  // One that is still running is left alone.
  const running = await prepared(h, alice, "wrun_alice_one", "Another");
  await approve(h, alice, running);
  await h.db.prepare("UPDATE agent_actions SET state = 'executing', revision = revision + 1, updated_at = ? WHERE id = ?").bind(Date.now(), running.actionId).run();
  assert.equal((await h.tool(alice, "wrun_alice_one", "execute_action", running)).body.data.state, "executing");
  assert.equal(h.state.sends.length, 0);
});

test("a lost answer cannot become a second message", async t => {
  const h = await harness(t);
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  const action = await prepared(h, alice, "wrun_alice_one", "Exactly this");
  await approve(h, alice, action);
  assert.equal((await h.tool(alice, "wrun_alice_one", "execute_action", action)).body.data.state, "verified");
  // The agent never saw that answer. Asking again tells it what happened, and not to repeat it.
  const check = (await h.tool(alice, "wrun_alice_one", "check_action", action)).body.data;
  assert.deepEqual([check.ok, check.state, check.reason], [false, "verified", "AGENT_ACTION_DECIDED"]);
  assert.match(check.meaning, /Do not prepare or send it again/);
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "prepare_reply", { licenseId: alice.license, body: "Exactly this" })), "AGENT_ACTION_REPEATED");
  await prepared(h, alice, "wrun_alice_one", "Something new");
  assert.equal(h.state.sends.length, 1);

  // An uncertain one is read back by the check itself.
  h.state.sendMode = "invisible";
  const unsure = await prepared(h, alice, "wrun_alice_one", "Unsure reply");
  await approve(h, alice, unsure);
  assert.equal((await h.tool(alice, "wrun_alice_one", "execute_action", unsure)).body.data.state, "unconfirmed");
  assert.match((await h.tool(alice, "wrun_alice_one", "check_action", unsure)).body.data.meaning, /may have been sent/);
  alice.messages.push(h.state.pendingMessage.message);
  assert.equal((await h.tool(alice, "wrun_alice_one", "check_action", unsure)).body.data.state, "verified");
  assert.equal(h.state.sends.length, 2);
});

test("a failure before the send is reported as not sent, and no later call sends it", async t => {
  const h = await harness(t);
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  const action = await prepared(h, alice, "wrun_alice_one", "Never left");
  await approve(h, alice, action);
  // The provider answers the preview, then stops answering before the send.
  let reads = 0;
  h.state.onRead = name => { if (name === "messaging_conversation_get" && (reads += 1) > 1) throw new TypeError("synthetic outage"); };
  const result = await h.tool(alice, "wrun_alice_one", "execute_action", action);
  h.state.onRead = null;
  assert.equal(result.body.data.state, "failed", JSON.stringify(result.body));
  for (let attempt = 0; attempt < 3; attempt += 1) {
    assert.equal((await h.tool(alice, "wrun_alice_one", "execute_action", action)).body.data.state, "failed");
    await h.tool(alice, "wrun_alice_one", "check_action", action);
  }
  assert.equal(h.state.sends.length, 0);
});

test("a long conversation keeps its newest message, and broken characters never reach the model", async t => {
  const h = await harness(t);
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  for (let index = 0; index < 40; index += 1) alice.messages.push({ id: `m${index}`, conversationId: "alice-conversation", senderUserId: "alice-ulo", body: `Message ${index} ${"x".repeat(1200)}`, sentAt: new Date(Date.now() - (40 - index) * 1000).toISOString(), readAt: null });
  const emoji = `${"y".repeat(1498)}\u{1F680}${"z".repeat(50)}`;
  alice.messages.push({ id: "last", conversationId: "alice-conversation", senderUserId: "alice-ulo", body: emoji, sentAt: new Date().toISOString(), readAt: null });
  const read = await h.tool(alice, "wrun_alice_one", "read_conversation", { licenseId: alice.license });
  assert.equal(read.status, 200, JSON.stringify(read.body).slice(0, 300));
  const { messages, olderMessagesOmitted } = read.body.data.data;
  assert.match(messages.at(-1).text.untrustedText, /^yyy/);
  assert.match(messages.at(-2).text.untrustedText, /^Message 39/);
  assert.equal(olderMessagesOmitted, true);
  const text = JSON.stringify(read.body);
  assert.ok(text.length < 16_000);
  assert.ok(messages.every(message => message.text.untrustedText.isWellFormed()));
  const action = await h.tool(alice, "wrun_alice_one", "prepare_reply", { licenseId: alice.license, body: `${"a".repeat(158)}\u{1F680} tail` });
  assert.equal(action.status, 200);
  assert.ok(action.body.data.shows.isWellFormed());
});

test("switching actions off stops preparing, approving and sending, and leaves reading on", async t => {
  const h = await harness(t);
  const { alice } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  const action = await prepared(h, alice, "wrun_alice_one");
  await approve(h, alice, action);
  h.restart({ NODEHUB_AGENT_WRITES: "0" });
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "execute_action", action)), "AGENT_WRITES_DISABLED");
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "prepare_reply", { licenseId: alice.license, body: "Hi" })), "AGENT_WRITES_DISABLED");
  assert.equal(code(await approve(h, alice, action)), "AGENT_WRITES_DISABLED");
  assert.equal((await h.tool(alice, "wrun_alice_one", "check_action", action)).body.data.ok, false);
  assert.equal((await h.tool(alice, "wrun_alice_one", "read_conversation", { licenseId: alice.license })).status, 200);
  assert.equal(h.state.sends.length, 0);
});

test("limits are counted per owner, and one owner cannot use up another's", async t => {
  const h = await harness(t, { env: { NODEHUB_AGENT_OWNER_MONTHLY_USD: "1" } });
  const { alice, bruno } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  await h.bind(bruno, "wrun_bruno_one");
  for (let index = 0; index < 8; index += 1) await prepared(h, alice, "wrun_alice_one", `Reply ${index}`);
  assert.equal(code(await h.tool(alice, "wrun_alice_one", "prepare_reply", { licenseId: alice.license, body: "One too many" })), "AGENT_ACTION_LIMIT");
  await prepared(h, bruno, "wrun_bruno_one");

  const day = new Date().toISOString().slice(0, 10);
  await h.db.prepare("INSERT INTO agent_usage (account_id, day, turns) VALUES (?, ?, 199)").bind(alice.accountId, day).run();
  const turn = { operation: "send", sessionId: "wrun_alice_one", countsTurn: true };
  const results = await Promise.allSettled([h.authorize(alice, turn), h.authorize(alice, turn), h.authorize(alice, turn)]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  await h.authorize(alice, { operation: "stream", sessionId: "wrun_alice_one" });
  await h.authorize(bruno, { operation: "send", sessionId: "wrun_bruno_one", countsTurn: true });

  const report = (owner, session, turnId, costUsd) => h.service("usage", { accountId: owner.accountId, subjectId: owner.subject, sessionId: session, turnId, costUsd });
  assert.equal((await report(bruno, "wrun_bruno_one", "usage-1-1", 0.6)).status, 200);
  assert.equal((await report(bruno, "wrun_bruno_one", "usage-1-1", 0.6)).status, 200);
  assert.equal((await h.browser(bruno, "/api/agent/status")).body.data.limits.monthUsd, 0.6, "a repeated report counts once");
  for (const bad of [-1, NaN, "1", 101, null]) assert.equal((await report(bruno, "wrun_bruno_one", "usage-1-2", bad)).status, 400);
  assert.equal((await report(alice, "wrun_bruno_one", "usage-9-9", 5)).status, 404, "an owner cannot be billed through another's conversation");
  // Ending the conversation mid-answer does not hide what it cost.
  await h.handler.agentGateway.archive({ accountId: bruno.accountId, subjectId: bruno.subject }, "wrun_bruno_one");
  assert.equal((await report(bruno, "wrun_bruno_one", "usage-2-1", 0.5)).status, 200);
  assert.equal(code(await h.tool(bruno, "wrun_bruno_one", "list_withdrawals")), "AGENT_SESSION_NOT_FOUND");
  await h.bind(bruno, "wrun_bruno_two");
  await assert.rejects(h.authorize(bruno, { operation: "send", sessionId: "wrun_bruno_two", spends: true }), { code: "AGENT_MONTHLY_LIMIT" });
  await assert.rejects(h.authorize(bruno, { operation: "send", sessionId: "wrun_bruno_two", countsTurn: true }), { code: "AGENT_MONTHLY_LIMIT" });
});

test("the model choice is per owner and only from the list", async t => {
  const h = await harness(t);
  const { alice, bruno } = h.owners;
  await h.bind(alice, "wrun_alice_one");
  await h.bind(bruno, "wrun_bruno_one");
  assert.equal((await h.browser(alice, "/api/agent/settings", { model: "anthropic/claude-haiku-5.5" })).status, 200);
  for (const body of [{ model: "evil/model" }, { model: "anthropic/claude-haiku-5.5", extra: 1 }, {}]) assert.equal(code(await h.browser(alice, "/api/agent/settings", body)), "AGENT_MODEL_INVALID");
  assert.equal((await h.browser(alice, "/api/agent/settings", [])).status, 400);
  const runtime = (owner, session) => h.service("runtime", { accountId: owner.accountId, subjectId: owner.subject, sessionId: session });
  assert.equal((await runtime(alice, "wrun_alice_one")).body.data.model, "anthropic/claude-haiku-5.5");
  assert.equal((await runtime(bruno, "wrun_bruno_one")).body.data.model, "anthropic/claude-sonnet-5.5");
  await h.db.prepare("UPDATE agent_settings SET model = 'retired/model'").run();
  assert.equal((await runtime(alice, "wrun_alice_one")).body.data.model, "anthropic/claude-sonnet-5.5", "a retired choice falls back");
});

test("the gateway forwards a clean request and never the cookie", async t => {
  const h = await harness(t);
  const { alice, bruno, casey } = h.owners;
  const forwarded = [];
  let answer = () => Response.json({ ok: true, sessionId: "wrun_gateway_one", deliveryId: "d1" }, { status: 202 });
  const logs = [];
  const gateway = createAgentGateway({
    gateway: async () => h.handler.agentGateway, serviceToken: async () => "synthetic-service-token", agentUrl: () => "https://agent.example.test", origin: () => ORIGIN, log: line => logs.push(line),
    fetchImpl: async (url, init) => { forwarded.push({ url: String(url), init }); return answer(url, init); },
  });
  const call = (owner, path, { method = "POST", body, headers = {} } = {}) => gateway(new Request(ORIGIN + path, { method, headers: { ...(method === "POST" ? { origin: ORIGIN, "content-type": "application/json" } : {}), "sec-fetch-site": "same-origin", ...(owner ? { cookie: owner.cookie } : {}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));

  const created = await call(alice, "/eve/v1/session", { body: { message: "Hello there", operationId: "op-1", outputSchema: { evil: true }, callback: "https://evil.example", clientContext: { page: "Messages", secret: "x", licenseId: "<script>" } } });
  assert.equal(created.status, 202);
  assert.equal(forwarded.length, 1);
  assert.deepEqual(JSON.parse(forwarded[0].init.body), { message: "Hello there", clientContext: { page: "Messages" }, operationId: "op-1" });
  assert.equal(forwarded[0].url, "https://agent.example.test/eve/v1/session");
  assert.deepEqual(Object.keys(forwarded[0].init.headers).sort(), ["accept", "authorization", "content-type", "x-nodehub-agent-account", "x-nodehub-agent-subject"]);
  assert.equal(forwarded[0].init.headers["x-nodehub-agent-account"], alice.accountId);
  assert.doesNotMatch(JSON.stringify(forwarded[0].init.headers), /session|cookie/i);
  assert.equal((await h.tool(alice, "wrun_gateway_one", "list_withdrawals")).status, 200, "the new conversation is bound");

  // A client cannot name the owner.
  await call(alice, "/eve/v1/session/wrun_gateway_one", { body: { message: "Again" }, headers: { "x-nodehub-agent-account": bruno.accountId, "x-nodehub-agent-subject": bruno.subject, authorization: "Bearer stolen" } });
  assert.equal(forwarded.at(-1).init.headers["x-nodehub-agent-account"], alice.accountId);
  assert.equal(forwarded.at(-1).init.headers.authorization, "Bearer synthetic-service-token");

  const count = forwarded.length;
  const refused = async (label, promise, status, expected) => { const result = await promise; assert.equal(result.status, status, label); if (expected) assert.equal((await result.json()).code, expected, label); };
  await refused("another owner sends", call(bruno, "/eve/v1/session/wrun_gateway_one", { body: { message: "Mine now" } }), 404, "AGENT_SESSION_NOT_FOUND");
  await refused("another owner reads", call(bruno, "/eve/v1/session/wrun_gateway_one/stream", { method: "GET" }), 410, "session_expired");
  await refused("another owner ends", call(bruno, "/eve/v1/session/wrun_gateway_one/end", { body: {} }), 404);
  await refused("no agent", call(casey, "/eve/v1/session", { body: { message: "Hi" } }), 404, "AGENT_UNAVAILABLE");
  await refused("signed out", call(null, "/eve/v1/session", { body: { message: "Hi" } }), 401);
  await refused("foreign origin", call(alice, "/eve/v1/session", { body: { message: "Hi" }, headers: { origin: "https://evil.example" } }), 403);
  await refused("cross site", call(alice, "/eve/v1/session", { body: { message: "Hi" }, headers: { "sec-fetch-site": "cross-site" } }), 403);
  await refused("same site, other subdomain", call(alice, "/eve/v1/session/wrun_gateway_one/stream", { method: "GET", headers: { "sec-fetch-site": "same-site" } }), 403);
  await refused("form post", call(alice, "/eve/v1/session", { body: { message: "Hi" }, headers: { "content-type": "text/plain" } }), 415);
  for (const message of ["", "   ", "x".repeat(4001), 5, null, [{ type: "file", data: "x", mediaType: "text/html" }], [{ type: "text", text: "a" }, { type: "text", text: "b" }], [{ type: "text", text: "a", providerOptions: {} }]]) await refused(`message ${JSON.stringify(message)?.slice(0, 40)}`, call(alice, "/eve/v1/session/wrun_gateway_one", { body: { message } }), 400, "AGENT_MESSAGE_INVALID");
  for (const answers of [[], "x", [{}], [{ interactionId: "a b" }], new Array(9).fill({ interactionId: "a" }), [{ interactionId: "a", optionId: "bad\u0000id" }], [{ interactionId: "a", optionId: "x".repeat(201) }], [{ interactionId: "a", optionId: {} }]]) await refused("answers", call(alice, "/eve/v1/session/wrun_gateway_one", { body: { answers } }), 400, "AGENT_ANSWER_INVALID");
  for (const path of ["/eve/v1/info", "/eve/v1/health", "/eve/v1/callback/x", "/eve/v1/session/wrun_gateway_one/clear", "/eve/v1/session/wrun_gateway_one/compact", "/eve/v1/session/..%2f..%2finfo", "/eve/v1/dev/schedules/x", "/eve/v1/mcp", "/eve/other/v1/session", "/.well-known/workflow/v1/flow"]) await refused(path, call(alice, path, { body: { message: "Hi" } }), 404);
  await refused("wrong host", gateway(new Request("https://preview.example/eve/v1/session", { method: "POST", headers: { origin: "https://preview.example", "content-type": "application/json" }, body: "{}" })), 421);
  assert.equal(forwarded.length, count, "nothing refused was forwarded");

  // Streaming passes through, with only known query fields and response headers.
  answer = () => new Response("{\"a\":1}\n", { headers: { "content-type": "application/x-ndjson", "set-cookie": "evil=1", "x-powered-by": "x", "x-eve-stream-tail-index": "4" } });
  const stream = await call(alice, "/eve/v1/session/wrun_gateway_one/stream?startIndex=3&includeTailIndex=1&evil=1&startIndex=abc", { method: "GET" });
  assert.equal(forwarded.at(-1).url, "https://agent.example.test/eve/v1/session/wrun_gateway_one/stream?startIndex=3&includeTailIndex=1");
  assert.equal(await stream.text(), "{\"a\":1}\n");
  assert.equal(stream.headers.get("set-cookie"), null);
  assert.equal(stream.headers.get("x-eve-stream-tail-index"), "4");
  assert.match(stream.headers.get("cache-control"), /no-store/);

  // The agent's own refusal, a redirect to a login page, or an outage is never shown as the owner's error.
  for (const broken of [() => new Response("no", { status: 401 }), () => new Response(null, { status: 302, headers: { location: "https://vercel.com/login" } }), () => { throw new TypeError("fetch failed"); }]) {
    answer = broken;
    await refused("upstream", call(alice, "/eve/v1/session/wrun_gateway_one", { body: { message: "Hi" } }), 502, "AGENT_UPSTREAM_UNAVAILABLE");
  }
  assert.doesNotMatch(logs.join(""), /Hi|synthetic-service-token|acct_|wrun_/);

  // A conversation that cannot be recorded is ended, not left running.
  answer = url => String(url).endsWith("/session") ? Response.json({ ok: true, sessionId: "wrun_gateway_one" }, { status: 202 }) : Response.json({ ok: true });
  await refused("id already bound to another owner", call(bruno, "/eve/v1/session", { body: { message: "Hi" } }), 404);
  assert.match(forwarded.at(-1).url, /wrun_gateway_one\/end$/);

  // One the agent already forgot can still be deleted.
  answer = () => Response.json({ ok: false, code: "session_not_active" }, { status: 409 });
  assert.equal((await call(alice, "/eve/v1/session/wrun_gateway_one/end", { body: {} })).status, 409);
  assert.deepEqual((await h.browser(alice, "/api/agent/conversations")).body.data.conversations, []);
});

test("a question's options are answered by their own words, as eve names them", async () => {
  const { cleanBody } = await import("./agent/gateway.mjs");
  assert.deepEqual(cleanBody("send", { answers: [{ interactionId: "wrun_x-ask-1", optionId: "All three: no uptime, no rewards, no check-in", extra: "dropped" }] }), { answers: [{ interactionId: "wrun_x-ask-1", optionId: "All three: no uptime, no rewards, no check-in" }] });
});
