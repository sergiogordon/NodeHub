import test from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { createD1SupportBrainStore } from "./storage/d1-support-brain-store.mjs";
import { createD1WalletSessionStore } from "./storage/d1-session-store.mjs";
import { createD1AiRunLedger } from "./storage/d1-ai-run-ledger.mjs";
import { LUNA_TERMS } from "./support-ai-settings.mjs";
import { signGrokBotRequest } from "./ulo-reply-hmac.mjs";

const origin = "http://localhost:5173";
const route = "/api/licenses/messaging/support-brain/runs";
const fixtureClocks = new WeakSet();

function withAiDispatchHook(db, hook) {
  const wrapStatement = (sql, statement) => ({
    bind: (...values) => wrapStatement(sql, statement.bind(...values)),
    all: (...args) => statement.all(...args),
    first: (...args) => statement.first(...args),
    __execute: (...args) => statement.__execute(...args),
    async run(...args) {
      const result = await statement.run(...args);
      if (/UPDATE\s+ai_run_reservations/i.test(sql) && /SET\s+phase\s*=\s*'dispatched'/i.test(sql)) await hook();
      return result;
    },
  });
  return {
    prepare: sql => wrapStatement(sql, db.prepare(sql)),
    batch: (...args) => db.batch(...args),
    exec: (...args) => db.exec(...args),
    close: (...args) => db.close(...args),
  };
}

test("memory-only Node startup refuses native paid assistance on every restart before any provider call", () => {
  let calls = 0;
  const env = { NODE_ENV: "development", BFF_MODE: "live", SUPPORT_ASSIST_ENABLED: "1", SUPPORT_ASSIST_TENANT_ID: "synthetic-tenant", SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1", OPENAI_API_KEY: "synthetic-test-key" };
  for (let restart = 0; restart < 2; restart++) {
    assert.throws(() => createBffRequestHandler({ env, upstreamFetch: async () => { calls++; throw new Error("No external call allowed"); } }), { code: "SUPPORT_RUN_DURABLE_STORAGE_REQUIRED", status: 503 });
  }
  assert.equal(calls, 0);
  assert.doesNotThrow(() => createBffRequestHandler({ env: { ...env, SUPPORT_ASSIST_ENABLED: "0" } }), "the default Node rollback remains available without native model assistance");
});

async function harness(t, gates = {}) {
  // This fixture's October 2 transcript tests binding, not wall-clock expiry.
  if (!fixtureClocks.has(t)) {
    t.mock.timers.enable({ apis: ["Date"], now: gates.clock ?? new Date("2026-10-03T12:00:00Z") });
    fixtureClocks.add(t);
  }
  const account = privateKeyToAccount(generatePrivateKey());
  const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
  if (gates.omitSupportTable) db.exec("DROP TABLE support_runs");
  const state = { calls: [], owner: account.address, hasNewReply: false, cookie: "", optedIn: true, archived: false, eligible: true };
  const messageTime = gates.messageTime ?? Date.parse("2026-10-02T10:00:00Z");
  const record = () => ({ conversation: { id: "conversation-one", ...(gates.omitConversationLicense ? {} : { licenseId: gates.recordLicenseId ?? "license-one" }), leaseId: "lease-one", unoUserId: "uno-one", uloUserId: "ulo-one", unoBlockedAt: state.unoBlockedAt ?? null, uloBlockedAt: state.uloBlockedAt ?? null, createdAt: "2026-09-01T00:00:00Z", updatedAt: new Date(messageTime).toISOString() }, userRole: "uno", myOptIn: true, theirOptIn: state.optedIn, isArchived: state.archived, hasMore: false, messages: [
    { id: "owner-question", conversationId: "conversation-one", senderUserId: "uno-one", body: "What is the model and Android version?", sentAt: new Date(messageTime - 60 * 60_000).toISOString(), readAt: null },
    { id: "latest-message", conversationId: "conversation-one", senderUserId: "ulo-one", body: state.inbound ?? "Tecno Pop 20, Android15. I wanted to run a second license.", sentAt: new Date(messageTime).toISOString(), readAt: null },
    ...(state.hasNewReply ? [{ id: "new-owner-reply", conversationId: "conversation-one", senderUserId: "uno-one", body: "Answered", sentAt: new Date(messageTime + 60 * 60_000).toISOString(), readAt: null }] : []),
    ...(state.sentMessage && !state.hideSentMessage ? [state.sentMessage] : []),
  ] });
  const upstreamFetch = async (url, options = {}) => {
    const parsed = new URL(url);
    const gatewayCall = parsed.hostname === "ai-gateway.vercel.sh";
    if (parsed.hostname === "api.openai.com" || gatewayCall) {
      if (parsed.pathname === "/v1/models/gpt-6-luna") {
        state.accessChecks = (state.accessChecks ?? 0) + 1;
        if (gates.onAccessCheck) await gates.onAccessCheck(state);
        return Response.json({ object: "model", id: "gpt-6-luna" });
      }
      state.modelRequests = (state.modelRequests ?? 0) + 1;
      const body = JSON.parse(options.body);
      if (parsed.pathname === "/v1/responses/input_tokens") return Response.json({ input_tokens: 16000 });
      state.calls.push(body);
      assert.equal(parsed.pathname, "/v1/responses"); assert.equal(options.headers.authorization, `Bearer ${gatewayCall ? "synthetic-oidc" : state.settingsKey ?? "synthetic-test-key"}`);
      (state.hosts ??= []).push(parsed.hostname);
      if (gates.onModel) await gates.onModel(state);
      const modelInput = JSON.parse(body.input);
      const source = modelInput.transcript?.find(message => message.role === "ulo") ?? modelInput.transcript?.[0];
      const draft = source?.body ?? "Thanks for the update.";
      return Response.json({ status: "completed", usage: { input_tokens: 16000, output_tokens: 100 }, output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ replyNeeded: true, intent: "device_setup", issueSummary: "Second device question", customerDraft: draft, escalationRecommended: false, escalationReason: null, missingFacts: ["second device"], usedPolicyIds: [], claimSupport: source ? [{ claim: draft, sourceIds: [source.id] }] : [], toneCheck: { enthusiastic: true, sympathetic: true, naturalSpokenEnglish: true, personableCare: true, revised: false, ...(modelInput.phase === "tone_review" ? gates.toneReviewCheck : {}) } }) }] }] });
    }
    assert.notEqual(parsed.hostname, "judge.example.test", "Luna must not transmit to a separately configured judge");
    if (parsed.pathname === "/auth/v1/token") return Response.json({ access_token: "synthetic-access", refresh_token: "synthetic-refresh", expires_in: 3600, token_type: "bearer", user: { id: "uno-one" } });
    if (parsed.pathname === "/auth/v1/user") { const sub = `web3:ethereum:${account.address.toLowerCase()}`; return Response.json({ id: "uno-one", identities: [{ id: sub, user_id: "uno-one", provider: "web3", identity_data: { sub } }] }); }
    assert.equal(options.headers.authorization, "Bearer synthetic-access");
    if (parsed.pathname.endsWith("licenses_get_all_ids")) return Response.json([{ id: "license-one", alias: "Synthetic node", isBound: true, isLeased: true, attested: null }]);
    if (parsed.pathname.endsWith("licenses_get_licenses")) return Response.json([{ id: "license-one", alias: "Synthetic node", ownerWalletAddress: state.owner, isLeased: true, leaseUserId: "ulo-one", flagged: true, isOnline: true, uptime: 0.985 }]);
    if (parsed.pathname.endsWith("get_lease_id_by_license")) return Response.json({ leaseCode: "lease-one", startAt: "2026-09-01T00:00:00Z", endAt: "2027-09-01T00:00:00Z", sharePercentage: 45, minUptimePercentage: 60 });
    if (parsed.pathname.endsWith("statistics_license_daily")) return Response.json([{ date: "2026-10-01", uptime: 0.9, sumMicros: 1200000, allocationCount: 2, buckets: ["license_owner"] }]);
    if (parsed.pathname.endsWith("kyc_get_status")) return Response.json({ status: "verified", isVerified: true, verifiedName: "PRIVATE OWNER NAME", verifiedAddress: "PRIVATE ADDRESS", userId: "uno-one" });
    if (parsed.pathname.endsWith("rewards_get_withdrawals")) return Response.json([{ id: "private-withdrawal", userId: "uno-one", amountMicros: 7000000, bypassedMinimum: false, createdAt: "2026-10-01T12:00:00Z", completedAt: null, request: { walletAddress: "private-wallet" } }]);
    if (parsed.pathname.endsWith("messaging_conversation_get_for_lease")) return Response.json(record().conversation);
    if (parsed.pathname.endsWith("messaging_conversations_list")) return Response.json([{ id: "conversation-one", licenseId: gates.summaryLicenseId ?? "license-one", unoUserId: "uno-one" }]);
    if (parsed.pathname.endsWith("messaging_contact_eligibility_get")) return Response.json([{ activeLeaseId: "lease-one", conversationId: "conversation-one", isEligible: state.eligible, reason: state.eligible ? "OK" : "LEASE_RESTRICTED", unoUserId: "uno-one", uloUserId: "ulo-one", unoOptedIn: true, uloOptedIn: state.optedIn }]);
    if (parsed.pathname.endsWith("messaging_conversation_get")) return Response.json(record());
    if (parsed.pathname.endsWith("messaging_send_message")) {
      state.sends = (state.sends ?? 0) + 1;
      const body = JSON.parse(options.body);
      assert.deepEqual(Object.keys(body).sort(), ["body", "leaseId"]);
      assert.equal(body.leaseId, "lease-one");
      state.sentMessage = { id: "sent-message", conversationId: "conversation-one", senderUserId: "uno-one", body: body.body, sentAt: new Date().toISOString(), readAt: null };
      if (gates.ambiguousSend) state.hideSentMessage = true;
      return Response.json({ message: state.sentMessage });
    }
    throw new Error(`Unexpected network destination: ${parsed.hostname}${parsed.pathname}`);
  };
  const handlerDb = gates.onAiDispatch ? withAiDispatchHook(db, async () => gates.onAiDispatch(state)) : db;
  const env = { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: origin, NODEHUB_STORAGE_KEY: "ab".repeat(32), DB: handlerDb };
  let handler = createBffRequestHandler({ env, upstreamFetch });
  const call = async (path, body, requestOrigin = origin) => {
    const response = await runNodeHandler(handler, new Request(origin + path, { method: body === undefined ? "GET" : "POST", headers: { origin: requestOrigin, cookie: state.cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) }));
    if (response.headers.getSetCookie().length) state.cookie = response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    return { status: response.status, body: await response.json() };
  };
  const challenge = await call("/api/auth/challenge", { address: account.address, chainId: 1 }); assert.equal(challenge.status, 200);
  const verified = await call("/api/auth/verify", { message: challenge.body.message, signature: await account.signMessage({ message: challenge.body.message }) }); assert.equal(verified.status, 200);
  const row = await db.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind("uno-one").first();
  const restart = (additionalEnv = {}) => { handler = createBffRequestHandler({ env: { ...env, SUPPORT_ASSIST_ENABLED: "1", SUPPORT_ASSIST_TENANT_ID: row.id, TYPESAFE_JEV_URL: "https://judge.example.test", TYPESAFE_JEV_API_KEY: "synthetic-judge-key", ...gates.env, ...additionalEnv }, upstreamFetch, ...(gates.gatewayToken ? { gatewayToken: gates.gatewayToken } : {}) }); };
  const callRaw = async (path, { method = "GET", body, headers = {}, withSession = true } = {}) => runNodeHandler(handler, new Request(origin + path, {
    method,
    headers: { origin, ...(withSession ? { cookie: state.cookie } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body,
  }));
  restart();
  state.logout = () => call("/api/auth/logout", {});
  return { call, callRaw, state, db, restart, tenantId: row.id, input: { licenseId: "license-one", conversationId: "conversation-one", expectedLatestMessageId: "latest-message", idempotencyKey: "request-one" } };
}

test("signed ULO decide and broadcast send accept one HMAC delivery and reject the replay", async t => {
  const h = await harness(t);
  const secret = "synthetic-grok-hmac-" + "x".repeat(40);
  h.restart({
    NODEHUB_GROK_BOT_HMAC_SECRET: secret,
    NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: h.tenantId,
  });

  const decidePath = "/api/automation/ulo-reply/decide";
  const decideBody = JSON.stringify({ tenantId: h.tenantId, queueId: "q".repeat(32), decision: "approve" });
  const decideTimestamp = Date.now();
  const decideSignature = signGrokBotRequest({ secret, timestamp: decideTimestamp, method: "POST", path: decidePath, rawBody: decideBody });
  const decideHeaders = {
    "user-agent": "nodehub-grok-automation",
    "x-grok-timestamp": String(decideTimestamp),
    "x-grok-signature": decideSignature,
  };
  const signedDecision = await h.callRaw(decidePath, {
    method: "POST", body: decideBody, withSession: false, headers: decideHeaders,
  });
  assert.equal(signedDecision.status, 404);
  assert.equal((await signedDecision.json()).error.code, "ULO_REPLY_QUEUE_NOT_FOUND");
  const replayedDecision = await h.callRaw(decidePath, {
    method: "POST", body: decideBody, withSession: false, headers: decideHeaders,
  });
  assert.equal(replayedDecision.status, 409);
  assert.equal((await replayedDecision.json()).error.code, "ULO_REPLY_GROK_REPLAY");
  assert.equal(h.state.sends ?? 0, 0);

  const sendPath = "/api/automation/grok-broadcast/send";
  const sendBody = JSON.stringify({ tenantId: h.tenantId, draftId: "d".repeat(43), confirm: true });
  const sendTimestamp = Date.now();
  const sendSignature = signGrokBotRequest({ secret, timestamp: sendTimestamp, method: "POST", path: sendPath, rawBody: sendBody });
  const sendHeaders = {
    "user-agent": "nodehub-grok-automation",
    "x-grok-timestamp": String(sendTimestamp),
    "x-grok-signature": sendSignature,
  };
  const signedSend = await h.callRaw(sendPath, {
    method: "POST", body: sendBody, withSession: false, headers: sendHeaders,
  });
  assert.notEqual(signedSend.status, 401);
  assert.equal((await signedSend.json()).error.code, "GROK_BROADCAST_TENANT_FORBIDDEN");
  const replayedSend = await h.callRaw(sendPath, {
    method: "POST", body: sendBody, withSession: false, headers: sendHeaders,
  });
  assert.equal(replayedSend.status, 409);
  assert.equal((await replayedSend.json()).error.code, "ULO_REPLY_GROK_REPLAY");
  assert.equal(h.state.sends ?? 0, 0);

  const pendingPath = `/api/automation/ulo-reply/pending?tenantId=${encodeURIComponent(h.tenantId)}`;
  const readTimestamp = Date.now();
  const readSignature = signGrokBotRequest({ secret, timestamp: readTimestamp, method: "GET", path: pendingPath, rawBody: "" });
  const readHeaders = { "x-grok-timestamp": String(readTimestamp), "x-grok-signature": readSignature };
  const firstRead = await h.callRaw(pendingPath, { headers: readHeaders, withSession: false });
  assert.equal(firstRead.status, 403, "the default tenant automation preference is closed after a valid signature is claimed");
  const replayedRead = await h.callRaw(pendingPath, { headers: readHeaders, withSession: false });
  assert.equal(replayedRead.status, 409);
  assert.equal((await replayedRead.json()).error.code, "ULO_REPLY_GROK_REPLAY");
});

test("tenant admins cannot approve ULO replies or send Grok broadcasts", async t => {
  const h = await harness(t);
  const organization = await h.db.prepare("SELECT id FROM organizations WHERE account_id = ?").bind(h.tenantId).first();
  const adminWallet = `0x${"bc".repeat(20)}`;
  const adminSubject = "synthetic-billing-admin";
  await h.db.prepare("INSERT INTO organization_members (organization_id, account_id, subject_id, wallet_address, role, created_at) VALUES (?, ?, ?, ?, 'admin', ?)")
    .bind(organization.id, h.tenantId, adminSubject, adminWallet, new Date().toISOString()).run();
  const sessionHandle = "q".repeat(43);
  const sessionStore = createD1WalletSessionStore({ db: h.db, storageKey: "ab".repeat(32) });
  await sessionStore.hydrate();
  sessionStore.sessions.set(sessionHandle, {
    tenantId: h.tenantId,
    organizationId: organization.id,
    subjectId: adminSubject,
    walletAddress: adminWallet,
    chainId: 1,
    origin,
    accessToken: "synthetic-admin-access",
    refreshToken: "synthetic-admin-refresh",
    accessExpires: Date.now() + 3_600_000,
    expires: Date.now() + 3_600_000,
  });
  sessionStore.persist();
  await sessionStore.flush();
  h.restart();

  const adminCookie = `nodehub_session=${sessionHandle}`;
  for (const [path, body] of [
    ["/api/automation/ulo-reply/decide", { queueId: "q".repeat(32), decision: "approve" }],
    ["/api/automation/grok-broadcast/send", { draftId: "d".repeat(43), confirm: true }],
  ]) {
    const response = await h.callRaw(path, { method: "POST", body: JSON.stringify(body), withSession: false, headers: { cookie: adminCookie } });
    assert.equal(response.status, 403, `${path} must check the tenant's exact owner identity before creating an approval`);
    assert.equal((await response.json()).error.code, "ACCOUNT_OWNER_REQUIRED");
  }
  assert.equal(h.state.sends ?? 0, 0);
});

const lunaKey = "sk-" + "synthetic-personal-settings-key";

for(const operation of ['archive','logout','account','expiry'])test(`${operation} during shared contact reservation prevents a support POST and retry`,async t=>{
  const h=await configuredLuna(t,{env:{NODEHUB_DEPLOYMENT:'cloudflare-workers',NODEHUB_REVIEWED_MESSAGING:'1',NODEHUB_COMMUNITY_REVIEW:'1'}}),knowledge='/api/settings/luna/knowledge';
  const saved=await h.call(knowledge,{action:'save',revision:null,text:'Reviewed setup advice.'});
  const pub=await h.call(knowledge,{action:'publish',revision:saved.body.data.revision,draftId:saved.body.data.draft.id,reviewed:true,reviewedIssues:[],idempotencyKey:'late-support-publish'});
  assert.equal(pub.status,200,JSON.stringify(pub.body));
  const read=await h.call('/api/licenses/messaging?licenseId=license-one&page=1');
  const generated=await h.call(route,{...h.input,conversationId:read.body.data.conversationRef});
  const run=generated.body.data;assert.equal(run.availability,'generated');
  assert.equal((await h.call(`${route}/${run.runId}/feedback`,{decision:'approved_unchanged',finalReply:run.customerDraft})).status,200);
  const preview=await h.call('/api/licenses/messaging/send/preview',{licenseId:'license-one',page:1,body:run.customerDraft,supportRunId:run.runId});
  assert.equal(preview.status,200,JSON.stringify(preview.body));
  const prepare=h.db.prepare.bind(h.db);let armed=true,archives=0;
  h.db.prepare=sql=>{
    const wrap=statement=>({...statement,bind:(...args)=>wrap(statement.bind(...args)),run:async()=>{
      const result=await statement.run();
      if(armed && /^(?:INSERT INTO|UPDATE) community_records/.test(sql) && statement.__params.includes('contact')){
        armed=false;
        if(operation==='archive')assert.equal((await h.call(knowledge,{action:'archive',revision:pub.body.data.revision,idempotencyKey:'late-support-archive'})).status,200);
        else if(operation==='logout')await prepare('DELETE FROM sessions WHERE account_id = ?').bind(h.tenantId).run();
        else if(operation==='account')await prepare("UPDATE accounts SET status = 'suspended' WHERE id = ?").bind(h.tenantId).run();
        else await prepare('UPDATE sessions SET access_expires_at = ? WHERE account_id = ?').bind(Date.now()+10000,h.tenantId).run();
        archives++;
      }
      return result;
    }});
    return wrap(prepare(sql));
  };
  const confirmed=await h.call('/api/licenses/messaging/send/confirm',{confirmationId:preview.body.confirmationId});
  assert.equal(archives,1);assert.equal(confirmed.status,409,JSON.stringify(confirmed.body));assert.equal(confirmed.body.error.code,'MESSAGING_AUTHORIZATION_CHANGED');
  assert.equal(h.state.sends??0,0);
  assert.equal((await h.db.prepare("SELECT state FROM messaging_outbox").first()).state,'rejected');
  assert.ok([401,403,409].includes((await h.call('/api/licenses/messaging/send/confirm',{confirmationId:preview.body.confirmationId})).status));
  assert.equal(h.state.sends??0,0);
});

test('ordinary manual confirmation also rejects durable logout after contact persistence without model calls',async t=>{
  const h=await harness(t,{env:{NODEHUB_DEPLOYMENT:'cloudflare-workers',NODEHUB_REVIEWED_MESSAGING:'1',NODEHUB_COMMUNITY_REVIEW:'1'}});
  const preview=await h.call('/api/licenses/messaging/send/preview',{licenseId:'license-one',page:1,body:'Reviewed ordinary reply'});
  assert.equal(preview.status,200,JSON.stringify(preview.body));
  const prepare=h.db.prepare.bind(h.db);let armed=true;
  h.db.prepare=sql=>{
    const wrap=statement=>({...statement,bind:(...args)=>wrap(statement.bind(...args)),run:async()=>{
      const result=await statement.run();
      if(armed && /^(?:INSERT INTO|UPDATE) community_records/.test(sql) && statement.__params.includes('contact')){
        armed=false;await prepare('DELETE FROM sessions WHERE account_id = ?').bind(h.tenantId).run();
      }
      return result;
    }});return wrap(prepare(sql));
  };
  const confirmed=await h.call('/api/licenses/messaging/send/confirm',{confirmationId:preview.body.confirmationId});
  assert.equal(armed,false);assert.equal(confirmed.status,409,JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.error.code,'MESSAGING_AUTHORIZATION_CHANGED');assert.equal(h.state.sends??0,0);assert.equal(h.state.calls.length,0);
});

for (const operation of ['archive','publish','rollback','legacy']) test(`support confirmation rejects knowledge ${operation} after approval without a mocked send`, async t => {
  const h=await configuredLuna(t,{env:{NODEHUB_DEPLOYMENT:'cloudflare-workers',NODEHUB_REVIEWED_MESSAGING:'1'}}),knowledge='/api/settings/luna/knowledge';
  const saved=await h.call(knowledge,{action:'save',revision:null,text:'Reviewed device setup advice.'});
  const pub=await h.call(knowledge,{action:'publish',revision:saved.body.data.revision,draftId:saved.body.data.draft.id,reviewed:true,reviewedIssues:[],idempotencyKey:'support-initial-publish'});
  assert.equal(pub.status,200,JSON.stringify(pub.body));
  const read=await h.call('/api/licenses/messaging?licenseId=license-one&page=1');
  const generated=await h.call(route,{...h.input,conversationId:read.body.data.conversationRef});
  assert.equal(generated.status,200,JSON.stringify(generated.body));
  const run=generated.body.data;assert.equal(run.availability,'generated');
  assert.equal((await h.call(`${route}/${run.runId}/feedback`,{decision:'approved_unchanged',finalReply:run.customerDraft})).status,200);
  const preview=await h.call('/api/licenses/messaging/send/preview',{licenseId:'license-one',page:1,body:run.customerDraft,supportRunId:run.runId});
  assert.equal(preview.status,200,JSON.stringify(preview.body));
  let revision=pub.body.data.revision;
  if(operation==='legacy'){
    const store=createD1SupportBrainStore({db:h.db,storageKey:'ab'.repeat(32)}),older=await store.getRun(h.tenantId,run.runId);
    delete older.provenance.knowledgeSnapshot;await store.saveRun(older);await store.flush();h.restart();
  }else if(operation==='publish'){
    const draft=await h.call(knowledge,{action:'save',revision,text:'New reviewed device setup advice.'});
    revision=draft.body.data.revision;
    assert.equal((await h.call(knowledge,{action:'publish',revision,draftId:draft.body.data.draft.id,reviewed:true,reviewedIssues:[],idempotencyKey:'support-republish'})).status,200);
  }else assert.equal((await h.call(knowledge,{action:operation,revision,...(operation==='rollback'?{targetId:pub.body.data.active.id}:{}),idempotencyKey:'support-'+operation})).status,200);
  const confirmed=await h.call('/api/licenses/messaging/send/confirm',{confirmationId:preview.body.confirmationId});
  assert.equal(confirmed.status,409,JSON.stringify(confirmed.body));assert.equal(confirmed.body.error.code,'KNOWLEDGE_CHANGED');assert.equal(h.state.sends??0,0);
});
async function configuredLuna(t, gates = {}) {
  const h = await harness(t, { ...gates, env: { ...gates.env, SUPPORT_ASSIST_SELF_SERVICE: "1" } });
  h.state.settingsKey = lunaKey;
  const saved = await h.call("/api/settings/luna", { action: "save_key", revision: null, apiKey: lunaKey });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const enabled = await h.call("/api/settings/luna", { action: "enable", revision: saved.body.data.revision, termsVersion: LUNA_TERMS.version, dataConsent: true, budgetConsent: true });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
  h.state.settingsRevision = enabled.body.data.revision;
  return h;
}

test("completed grounded reply with negative tone review remains an editable owner-review draft without sending", async t => {
  const h = await configuredLuna(t, { env: { NODEHUB_DEPLOYMENT: "cloudflare-workers", NODEHUB_REVIEWED_MESSAGING: "1" }, toneReviewCheck: { enthusiastic: false, sympathetic: false } });
  const generated = await h.call(route, h.input);
  assert.equal(generated.status, 200, JSON.stringify(generated.body));
  const run = generated.body.data;
  assert.equal(run.availability, "generated"); assert.ok(run.customerDraft);
  assert.ok(run.reviewReasons.includes("tone_review_required"));
  assert.equal(run.provenance.toneCheck.enthusiastic, false);
  assert.equal(run.provenance.toneCheck.sympathetic, false);
  assert.deepEqual(run.provenance.usage.calls[1].toneReviewIssues, ["enthusiastic", "sympathetic"]);
  assert.equal(h.state.calls.length, 2); assert.equal(h.state.sends ?? 0, 0);
  const copied = await h.call(`${route}/${run.runId}/copied`, {});
  assert.equal(copied.status, 409, JSON.stringify(copied.body));
  assert.equal(copied.body.error.code, "SUPPORT_RUN_COPY_INVALID");
  const unapprovedPreview = await h.call("/api/licenses/messaging/send/preview", { licenseId: "license-one", page: 1, body: run.customerDraft, supportRunId: run.runId });
  assert.equal(unapprovedPreview.status, 409, JSON.stringify(unapprovedPreview.body));
  assert.equal(unapprovedPreview.body.error.code, "SUPPORT_RUN_DELIVERY_INVALID"); assert.equal(h.state.sends ?? 0, 0);
  const approved = await h.call(`${route}/${run.runId}/feedback`, { decision: "approved_edited", finalReply: "Thanks for sharing the device details." });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal((await h.call(`${route}/${run.runId}`)).body.data.provenance.toneCheck.enthusiastic, false);
  assert.equal(h.state.calls.length, 2); assert.equal(h.state.sends ?? 0, 0);
});

test("a private draft with a publishing warning does not block shared-guidance Messages generation or enter model context", async t => {
  const h = await configuredLuna(t);
  const privateText = "PRIVATE UNPUBLISHED MEETING. The split is 45/55.";
  const saved = await h.call("/api/settings/luna/knowledge", { action: "save", revision: null, text: privateText });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.data.active, null);
  assert.ok(saved.body.data.draft.issues.includes("protected_split"));
  const generated = await h.call(route, h.input);
  assert.equal(generated.status, 200, JSON.stringify(generated.body));
  assert.equal(generated.body.data.availability, "generated");
  assert.ok(generated.body.data.customerDraft);
  assert.equal(h.state.calls.length, 2);
  for (const call of h.state.calls) {
    assert.doesNotMatch(call.input, /PRIVATE UNPUBLISHED MEETING|45\/55/);
    assert.ok(call.text.format.schema.properties.usedPolicyIds.items.enum.includes("ccv-runtime-skill-1"));
  }
  assert.equal(h.state.sends ?? 0, 0);
  assert.equal((await h.call("/api/settings/luna/knowledge")).body.data.active, null);
});

test("durable hosted transport integrates signed auth, live conversation shape, human draft approval, isolate restart and exact verified send", async t => {
  const h = await configuredLuna(t, { omitConversationLicense: true, env: { NODEHUB_DEPLOYMENT: "cloudflare-workers", NODEHUB_REVIEWED_MESSAGING: "1" } });
  const read = await h.call("/api/licenses/messaging?licenseId=license-one&page=1");
  assert.equal(read.body.data.sendingEnabled, true);
  const generated = await h.call(route, { ...h.input, conversationId: read.body.data.conversationRef });
  assert.equal(generated.status, 200, JSON.stringify(generated.body));
  const run = generated.body.data;
  assert.equal(run.availability, "generated"); assert.equal(run.deliveryPermission, "manual_send");
  assert.equal(h.state.sends ?? 0, 0);
  const approved = await h.call(`${route}/${run.runId}/feedback`, { decision: "approved_unchanged", finalReply: run.customerDraft });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const preview = await h.call("/api/licenses/messaging/send/preview", { licenseId: "license-one", page: 1, body: run.customerDraft, supportRunId: run.runId });
  assert.equal(preview.status, 200, JSON.stringify(preview.body)); assert.equal(preview.body.liveAccepted, true); assert.equal(h.state.sends ?? 0, 0);
  h.restart();
  const confirmed = await h.call("/api/licenses/messaging/send/confirm", { confirmationId: preview.body.confirmationId });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body)); assert.equal(confirmed.body.state, "verified"); assert.equal(h.state.sends, 1);
  h.restart();
  const replayed = await h.call("/api/licenses/messaging/send/confirm", { confirmationId: preview.body.confirmationId });
  assert.equal(replayed.status, 200, JSON.stringify(replayed.body)); assert.equal(replayed.body.state, "verified"); assert.equal(h.state.sends, 1);
  assert.ok((await h.call(`${route}/${run.runId}`)).body.data.verifiedSentAt);
});

test("hosted messaging requires both durable duplicate-protection indexes and remains off by default", async t => {
  const normal = await harness(t);
  assert.equal((await normal.call("/api/licenses/messaging?licenseId=license-one&page=1")).body.data.sendingEnabled, false);
  const h = await harness(t, { env: { NODEHUB_DEPLOYMENT: "cloudflare-workers", NODEHUB_REVIEWED_MESSAGING: "1" } });
  h.db.exec("DROP INDEX messaging_outbox_once_per_input");
  assert.equal((await h.call("/api/licenses/messaging?licenseId=license-one&page=1")).body.data.sendingEnabled, false);
  const preview = await h.call("/api/licenses/messaging/send/preview", { licenseId: "license-one", page: 1, body: "Reviewed fixture reply" });
  assert.equal(preview.status, 503); assert.equal(preview.body.error.code, "MESSAGING_STORAGE_UNAVAILABLE");
  assert.equal(h.state.sends ?? 0, 0);
});

test("read-only delayed-send reconciliation persists the model delivery ledger and a replayable public receipt", async t => {
  const h = await configuredLuna(t, { ambiguousSend: true, env: { NODEHUB_DEPLOYMENT: "cloudflare-workers", NODEHUB_REVIEWED_MESSAGING: "1" } });
  const read = await h.call("/api/licenses/messaging?licenseId=license-one&page=1");
  const run = (await h.call(route, { ...h.input, conversationId: read.body.data.conversationRef })).body.data;
  assert.equal((await h.call(`${route}/${run.runId}/feedback`, { decision: "approved_unchanged", finalReply: run.customerDraft })).status, 200);
  const preview = await h.call("/api/licenses/messaging/send/preview", { licenseId: "license-one", page: 1, body: run.customerDraft, supportRunId: run.runId });
  const confirmed = await h.call("/api/licenses/messaging/send/confirm", { confirmationId: preview.body.confirmationId });
  assert.equal(confirmed.body.state, "unconfirmed"); assert.equal(h.state.sends, 1);
  assert.equal((await h.call(`${route}/${run.runId}`)).body.data.verifiedSentAt, null);
  h.state.hideSentMessage = false; h.restart();
  const recovered = await h.call("/api/licenses/messaging?licenseId=license-one&page=1");
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  assert.equal(recovered.body.data.deliveryUnconfirmed, false);
  assert.deepEqual(recovered.body.data.deliveryReceipt, { messageId: "sent-message", sentAt: h.state.sentMessage.sentAt, body: run.customerDraft });
  assert.equal(recovered.body.deliveryReceipt, undefined, "internal model run binding is removed");
  assert.ok((await h.call(`${route}/${run.runId}`)).body.data.verifiedSentAt);
  h.restart();
  assert.deepEqual((await h.call("/api/licenses/messaging?licenseId=license-one&page=1")).body.data.deliveryReceipt, recovered.body.data.deliveryReceipt);
  assert.equal(h.state.sends, 1, "GET reconciliation and receipt replay never dispatch");
});

test("the live provider's omitted conversation license ID remains bound through verified ownership and lease before drafting", async t => {
  const h = await configuredLuna(t, { omitConversationLicense: true });
  const read = await h.call("/api/licenses/messaging?licenseId=license-one&page=1");
  assert.equal(read.status, 200, JSON.stringify(read.body));
  const input = { ...h.input, conversationId: read.body.data.conversationRef };
  const result = await h.call(route, input);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.data.availability, "generated");
  assert.equal(result.body.data.conversationRef, read.body.data.conversationRef);
  assert.equal(result.body.data.deliveryPermission, "copy_only");
  assert.equal(h.state.calls.length, 2);
});

test("an omitted conversation license ID never lets a conflicting owner-scoped summary reach the model", async t => {
  const h = await configuredLuna(t, { omitConversationLicense: true, summaryLicenseId: "foreign-license" });
  const result = await h.call(route, h.input);
  assert.equal(result.status, 502); assert.equal(result.body.error.code, "MESSAGING_LICENSE_MISMATCH");
  assert.equal(h.state.calls.length, 0);
  assert.equal((await h.call("/api/settings/luna")).body.data.usedRuns, 0);
});

test("a present conflicting conversation license ID is rejected instead of replaced with the verified target", async t => {
  const h = await configuredLuna(t, { recordLicenseId: "foreign-license" });
  const result = await h.call(route, h.input);
  assert.equal(result.status, 502); assert.equal(result.body.error.code, "MESSAGING_LICENSE_MISMATCH");
  assert.equal(h.state.calls.length, 0);
  assert.equal((await h.call("/api/settings/luna")).body.data.usedRuns, 0);
});

test("self-service account key enables native flagged drafts with no auto-send, then disable restores legacy", async t => {
  const h = await configuredLuna(t);
  assert.equal((await h.call("/api/session")).body.data.lunaSettingsAvailable, true);
  assert.equal(h.state.calls.length, 0, "setup only checks model access, never generates");
  const response = await h.call(route, h.input);
  assert.equal(response.status, 200, JSON.stringify(response.body)); assert.equal(response.body.data.availability, "generated");
  assert.equal(response.body.data.settingsRevision, h.state.settingsRevision);
  assert.equal(response.body.data.deliveryPermission, "copy_only"); assert.equal(h.state.calls.length, 2);
  assert.equal((await h.call(route, h.input)).body.data.runId, response.body.data.runId); assert.equal(h.state.calls.length, 2);
  const status = await h.call("/api/settings/luna"); assert.equal(status.body.data.usedRuns, 1); assert.doesNotMatch(JSON.stringify(status.body), /synthetic-personal|apiKey/);
  const accountSession = await h.call("/api/session");
  assert.deepEqual(accountSession.body.data.aiRunUsage, { period: "2026-10", used: 1, limit: 10, remaining: 9, resetsAt: "2026-11-01T00:00:00.000Z" });
  const disabled = await h.call("/api/settings/luna", { action: "disable", revision: h.state.settingsRevision }); assert.equal(disabled.status, 200);
  assert.equal((await h.call(route, h.input)).status, 503);
  const messaging = await h.call("/api/licenses/messaging?licenseId=license-one&page=1"); assert.equal(messaging.status, 200); assert.equal(messaging.body.data.replyAssist.mode, "legacy");
  assert.equal(h.state.calls.length, 2);
});

test("revocation during generation prevents the second phase and publication, while preserving its spent reservation", async t => {
  const h = await configuredLuna(t, { onModel: async state => {
    if (state.calls.length === 1) {
      const result = await state.disable(); assert.equal(result.status, 200, JSON.stringify(result.body));
    }
  } });
  h.state.disable = () => h.call("/api/settings/luna", { action: "disable", revision: h.state.settingsRevision });
  const response = await h.call(route, h.input); assert.equal(response.status, 503, JSON.stringify(response.body));
  assert.equal(h.state.calls.length, 1); assert.equal(h.state.modelRequests, 2, "only first token preflight and first generation");
  const status = await h.call("/api/settings/luna"); assert.equal(status.body.data.usedRuns, 1); assert.equal(status.body.data.enabled, false);
  const raw = await h.db.prepare("SELECT payload FROM support_runs").first(); assert.match(raw.payload, /^v1\./);
  const id = await h.db.prepare("SELECT run_id FROM support_runs").first();
  const persisted = await createD1SupportBrainStore({ db: h.db, storageKey: "ab".repeat(32) }).getRun(h.tenantId, id.run_id);
  assert.equal(persisted.customerDraft, null); assert.equal(persisted.reason, "SUPPORT_ASSIST_DISABLED");
});

test("BYOK settings revocation during D1 dispatch blocks the first support provider request", async t => {
  const h = await configuredLuna(t, {
    onAiDispatch: async state => {
      const result = await state.disable();
      assert.equal(result.status, 200, JSON.stringify(result.body));
    },
  });
  h.state.disable = () => h.call("/api/settings/luna", { action: "disable", revision: h.state.settingsRevision });
  const response = await h.call(route, h.input);
  assert.equal(response.status, 503, JSON.stringify(response.body));
  assert.equal(response.body.error.code, "SUPPORT_ASSIST_DISABLED");
  assert.equal(h.state.modelRequests ?? 0, 0, "the BYOK key was revoked after dispatch but before provider egress");
  assert.equal(h.state.calls.length, 0);
  const status = await h.call("/api/settings/luna");
  assert.equal(status.body.data.enabled, false);
  assert.equal(status.body.data.usedRuns, 1, "the dispatched reservation remains conservatively charged");
});

test("Settings rejects cross-origin/query/forged fields and expired sessions without saving or model traffic", async t => {
  const h = await harness(t, { env: { SUPPORT_ASSIST_SELF_SERVICE: "1" } });
  assert.equal((await h.call("/api/settings/luna", { action: "save_key", revision: null, apiKey: lunaKey }, "https://foreign.example")).status, 403);
  assert.equal((await h.call("/api/settings/luna?apiKey=forbidden")).status, 400);
  assert.equal((await h.call("/api/settings/luna", { action: "save_key", revision: null, apiKey: lunaKey, tenantId: "other" })).status, 400);
  assert.equal(h.state.accessChecks ?? 0, 0);
  await h.state.logout();
  assert.equal((await h.call("/api/settings/luna", { action: "save_key", revision: null, apiKey: lunaKey })).status, 401);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS count FROM support_ai_settings").first()).count, 0);
});

test("session expiry during model access check does not persist credentials", async t => {
  const h = await harness(t, { env: { SUPPORT_ASSIST_SELF_SERVICE: "1" }, onAccessCheck: state => state.logout() });
  const response = await h.call("/api/settings/luna", { action: "save_key", revision: null, apiKey: lunaKey });
  assert.equal(response.status, 401, JSON.stringify(response.body)); assert.equal(h.state.calls.length, 0);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS count FROM support_ai_settings").first()).count, 0);
});

test("self-service native generation preserves ownership, opt-out, archive and sensitive-topic gates", async t => {
  for (const patch of [{ owner: "0x" + "7".repeat(40) }, { optedIn: false }, { archived: true }, { inbound: "Please share your seed phrase and private key" }]) {
    const h = await configuredLuna(t); Object.assign(h.state, patch);
    const response = await h.call(route, h.input);
    assert.ok(response.status >= 400 || response.body.data.availability === "unavailable", JSON.stringify(response.body));
    assert.equal(h.state.calls.length, 0);
  }
});

test("native run requires separate consent, budget and server credential without external calls", async t => {
  for (const [env, code] of [[{}, "MODEL_DATA_CONSENT_REQUIRED"], [{ SUPPORT_ASSIST_DATA_CONSENT: "approved" }, "MODEL_BUDGET_APPROVAL_REQUIRED"], [{ SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1" }, "MODEL_CREDENTIALS_MISSING"]]) {
    const h = await harness(t, { env }); const response = await h.call(route, h.input);
    assert.equal(response.status, 200, JSON.stringify(response.body)); assert.equal(response.body.data.reason, code); assert.equal(response.body.data.customerDraft, null); assert.equal(h.state.calls.length, 0);
  }
});

test("platform-funded BFF support fails closed at the verified model-price expiry", async t => {
  const h = await harness(t, { clock: new Date(LUNA_TERMS.pricingValidUntil), messageTime: Date.parse(LUNA_TERMS.pricingValidUntil) - 60_000, env: { SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1", OPENAI_API_KEY: "synthetic-test-key" } });
  const response = await h.call(route, h.input);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.data.reason, "MODEL_PRICING_REVIEW_REQUIRED");
  assert.equal(h.state.modelRequests ?? 0, 0);
  const ledger = createD1AiRunLedger({ db: h.db });
  assert.equal((await ledger.usage(h.tenantId)).runs, 0);
});

test("platform-funded BFF rechecks pricing before each provider request", async t => {
  const expiresAt = Date.parse(LUNA_TERMS.pricingValidUntil);
  const h = await harness(t, {
    clock: new Date(expiresAt - 1),
    messageTime: expiresAt - 60_000,
    env: { SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1", OPENAI_API_KEY: "synthetic-test-key" },
    onModel: async state => { if (state.calls.length === 1) t.mock.timers.setTime(expiresAt); },
  });
  const response = await h.call(route, h.input);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.data.reason, "MODEL_PRICING_REVIEW_REQUIRED");
  assert.equal(h.state.calls.length, 1, "only the first model generation starts before expiry");
  assert.equal(h.state.modelRequests, 2, "the later token-count request is blocked before provider egress");
  const ledger = createD1AiRunLedger({ db: h.db });
  assert.equal((await ledger.usage(h.tenantId, "2026-10")).runs, 1, "the already-dispatched first generation remains charged in its original UTC month");
});

test("native BFF draft binds redacted current context and persists before response, never sends", async t => {
  const h = await harness(t, { env: { SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1", OPENAI_API_KEY: "synthetic-test-key", SUPPORT_ASSIST_MAX_DAILY_RUNS: "1" } });
  const foreign = await h.call(route, h.input, "https://foreign.example"); assert.equal(foreign.status, 403); assert.equal(h.state.calls.length, 0);
  const response = await h.call(route, h.input); assert.equal(response.status, 200, JSON.stringify(response.body)); const run = response.body.data;
  assert.equal(run.availability, "generated", JSON.stringify(run)); assert.equal(run.deliveryPermission, "copy_only"); assert.ok(run.reviewReasons.includes("provider_flag")); assert.equal(run.approvedAt, null); assert.equal(run.verifiedSentAt, null);
  assert.equal(h.state.calls.length, 2); const packet = JSON.parse(h.state.calls[0].input);
  assert.equal(packet.licenseIdKnown, true); assert.equal(packet.verifiedLicenseId, undefined); assert.match(packet.latestMessage.body, /Tecno Pop 20/); assert.deepEqual(packet.unansweredMessageIds, ["m2"]);
  assert.doesNotMatch(JSON.stringify(packet), /ulo-one|uno-one|synthetic-access|lease-one|license-one|owner-question|latest-message/); assert.equal(packet.examples.length, 0);
  assert.equal(packet.evidence.find(value => value.key === "onlineState").observedAt, null); assert.ok(packet.evidence.find(value => value.key === "onlineState").readAt); assert.ok(!packet.evidence.some(value => value.key === "uptime"));
  assert.equal(run.dataView.dailyLicense.value[0].rewardMicros, "1200000");
  assert.equal(run.dataView.ownerAccount.kyc.value.status, "verified");
  assert.equal(run.dataView.ownerAccount.withdrawals.value[0].status, "pending");
  assert.equal(run.dataView.ulo.kyc.state, "unknown");
  assert.doesNotMatch(JSON.stringify(packet), /PRIVATE OWNER NAME|PRIVATE ADDRESS|private-withdrawal|private-wallet|7000000|ownerAccount/);
  assert.equal(packet.supportData.ulo.earnings.state, "unknown");
  assert.equal(packet.evidence.find(item => item.id === "evidence:dailyLicenseHistory").measurementWindow.timezone, "UTC");
  assert.ok(await h.db.prepare("SELECT run_id FROM support_runs WHERE run_id = ?").bind(run.runId).first());
  assert.equal((await h.call(route, h.input)).body.data.runId, run.runId); assert.equal(h.state.calls.length, 2);
  const secondRun = await h.call(route, { ...h.input, idempotencyKey: "second-free-run" });
  assert.equal(secondRun.status, 200, JSON.stringify(secondRun.body));
  assert.equal(h.state.calls.length, 4, "the legacy 1/day environment knob cannot undercut Free's 10/month allowance");
  assert.equal((await h.call(route, { ...h.input, idempotencyKey: "second-free-run" })).body.data.runId, secondRun.body.data.runId);
  assert.equal(h.state.calls.length, 4);
});

test("default-off D1 dashboard works before the separately approved support-run migration", async t => {
  const h = await harness(t, { omitSupportTable: true, env: { SUPPORT_ASSIST_ENABLED: "0" } });
  const read = await h.call("/api/licenses/messaging?licenseId=license-one&page=1"); assert.equal(read.status, 200, JSON.stringify(read.body)); assert.equal(read.body.data.replyAssist.mode, "legacy");
  const disabled = await h.call(route, h.input); assert.equal(disabled.status, 503); assert.equal(disabled.body.error.code, "SUPPORT_ASSIST_DISABLED"); assert.equal(h.state.calls.length, 0);
  assert.equal((await h.call("/api/session")).body.data.lunaSettingsAvailable, false);
});

test("native D1 persists only encrypted run review state and never plaintext intermediate copies", async t => {
  const h = await harness(t, { env: { SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1", OPENAI_API_KEY: "synthetic-test-key" } });
  const response = await h.call(route, h.input); assert.equal(response.status, 200, JSON.stringify(response.body)); const run = response.body.data;
  const assertSealed = async () => {
    const raw = await h.db.prepare("SELECT payload FROM support_runs WHERE run_id = ?").bind(run.runId).first();
    assert.match(raw.payload, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert.doesNotMatch(raw.payload, /Thanks for sharing|Private edited reply|customerDraft|ownerAccount|7000000/);
    for (const table of ["support_thread_contexts", "support_drafts", "support_reply_examples"]) {
      assert.equal((await h.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).bind().first()).count, 0, `${table}: no native plaintext duplicates`);
    }
    return raw.payload;
  };
  const initial = await assertSealed();
  h.restart();
  const loaded = await h.call(`${route}/${run.runId}`); assert.equal(loaded.status, 200, JSON.stringify(loaded.body));
  assert.equal(loaded.body.data.customerDraft, run.customerDraft); assert.equal(loaded.body.data.dataView.ownerAccount.withdrawals.value[0].amountMicros, "7000000");
  const edited = await h.call(`${route}/${run.runId}/feedback`, { decision: "approved_edited", finalReply: "Private edited reply" });
  assert.equal(edited.status, 200, JSON.stringify(edited.body)); assert.equal(edited.body.data.finalReply, "Private edited reply"); assert.ok(edited.body.data.approvedAt);
  assert.notEqual(await assertSealed(), initial, "review write is durable and freshly sealed before the response");
  h.restart();
  const copied = await h.call(`${route}/${run.runId}/copied`, {}); assert.equal(copied.status, 200, JSON.stringify(copied.body)); assert.ok(copied.body.data.copiedAt);
  assert.equal(copied.body.data.finalReply, "Private edited reply"); assert.equal(copied.body.data.verifiedSentAt, null);
  await assertSealed();
  assert.equal((await h.call(route, h.input)).body.data.runId, run.runId); assert.equal(h.state.calls.length, 2, "restart/review/copy/idempotent read make no further model calls or sends");
});

test("BFF enforces the Free monthly AI ledger before provider egress", async t => {
  const h = await harness(t, { env: { SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1", OPENAI_API_KEY: "synthetic-test-key" } });
  const ledger = createD1AiRunLedger({ db: h.db });
  for (let index = 0; index < 10; index++) await ledger.reserve({ tenantId: h.tenantId, idempotencyKey: `preexisting-ai-run-${index}`, purpose: "support_run", provider: "openai-responses", fundingMode: "platform", maxRuns: 10 });
  const denied = await h.call(route, h.input);
  assert.equal(denied.status, 200, JSON.stringify(denied.body)); assert.equal(denied.body.data.reason, "AI_RUN_MONTHLY_LIMIT_REACHED");
  assert.equal(denied.body.data.customerDraft, null);
  assert.equal(h.state.modelRequests ?? 0, 0);
  assert.equal((await ledger.usage(h.tenantId)).runs, 10);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS count FROM support_runs").bind().first()).count, 1, "the terminal cap receipt lets the UI clear this idempotency attempt");
  const denial = await h.db.prepare("SELECT account_id,event_type,metadata FROM audit_events WHERE event_type='ai_run_denied'").first();
  assert.equal(denial.account_id, h.tenantId);
  assert.deepEqual(JSON.parse(denial.metadata), { purpose: "support_run", reason: "AI_RUN_MONTHLY_LIMIT_REACHED" });
});

test("legacy pilot still enforces its cumulative ten-run envelope before an eleventh external generation", async t => {
  const h = await harness(t, { env: { SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1", OPENAI_API_KEY: "synthetic-test-key" } });
  await h.db.prepare("UPDATE accounts SET plan_id='pilot' WHERE id=?").bind(h.tenantId).run();
  h.restart();
  for (let index = 0; index < 10; index++) {
    const response = await h.call(route, { ...h.input, idempotencyKey: `pilot-${index}` });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.data.availability, "generated");
    assert.equal(response.body.data.provenance.usage.calls.length, 2);
    assert.equal(response.body.data.pilotBudget.reservationMicroUsd, 100000);
  }
  assert.equal(h.state.calls.length, 20);
  const duplicate = await h.call(route, { ...h.input, idempotencyKey: "pilot-0" });
  assert.equal(duplicate.status, 200); assert.equal(h.state.calls.length, 20);
  const denied = await h.call(route, { ...h.input, idempotencyKey: "eleventh" });
  assert.equal(denied.status, 429); assert.equal(denied.body.error.code, "SUPPORT_RUN_PILOT_LIMIT");
  assert.equal(h.state.calls.length, 20);
});

test("uncertain run recovery during generation and after restart reuses one durable pilot slot", async t => {
  let entered, release; const started = new Promise(resolve => { entered = resolve; }); const gate = new Promise(resolve => { release = resolve; });
  const h = await harness(t, { env: { SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1", OPENAI_API_KEY: "synthetic-test-key" }, onModel: async state => { if (state.calls.length === 1) { entered(); await gate; } } });
  const first = h.call(route, h.input); await started;
  const pending = await h.call(route, h.input); assert.equal(pending.status, 200); assert.equal(pending.body.data.reason, "RUN_IN_PROGRESS"); assert.equal(h.state.calls.length, 1);
  h.restart(); const recovered = await h.call(route, h.input); assert.equal(recovered.body.data.runId, pending.body.data.runId); assert.equal(h.state.calls.length, 1);
  release(); const completed = await first; assert.equal(completed.body.data.availability, "generated");
  const retry = await h.call(route, h.input); assert.equal(retry.body.data.runId, completed.body.data.runId); assert.equal(retry.body.data.customerDraft, completed.body.data.customerDraft);
  assert.equal(h.state.calls.length, 2, "only the original draft/tone calls run");
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS count FROM support_runs").bind().first()).count, 1);
});

test("ownership failure and a new reply during model generation cannot expose a draft", async t => {
  const gates = { SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1", OPENAI_API_KEY: "synthetic-test-key" };
  const foreign = await harness(t, { env: gates }); foreign.state.owner = "0x" + "a".repeat(40);
  const denied = await foreign.call(route, foreign.input); assert.equal(denied.status, 401, JSON.stringify(denied.body)); assert.equal(denied.body.error.code, "UPSTREAM_SUBJECT_MISMATCH"); assert.equal(foreign.state.calls.length, 0);
  const stale = await harness(t, { env: gates, onModel: state => { state.hasNewReply = true; } });
  const response = await stale.call(route, stale.input); assert.equal(response.status, 200); assert.equal(response.body.data.customerDraft, null); assert.equal(response.body.data.reason, "SUPPORT_RUN_STALE_INPUT");
});

test("logout while generating cannot return a usable support run", async t => {
  const h = await harness(t, { env: { SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1", OPENAI_API_KEY: "synthetic-test-key" }, onModel: async state => { if (state.calls.length === 1) assert.equal((await state.logout()).status, 200); } });
  const response = await h.call(route, h.input);
  assert.equal(response.status, 401, JSON.stringify(response.body)); assert.equal(response.body.data, undefined);
  const store = createD1SupportBrainStore({ db: h.db, storageKey: "ab".repeat(32) });
  const row = await h.db.prepare("SELECT run_id FROM support_runs").bind().first();
  const failed = await store.getRun(h.tenantId, row.run_id); assert.equal(failed.reason, "SUPPORT_RUN_INTERRUPTED"); assert.equal(failed.customerDraft, null);
});

test("BFF rejects approval/copy after permission revocation without a new message", async t => {
  for (const revoke of [state => state.optedIn = false, state => state.archived = true, state => state.eligible = false, state => state.unoBlockedAt = "2026-10-02T11:00:00Z", state => state.uloBlockedAt = "2026-10-02T11:00:00Z"]) {
    const h = await harness(t, { env: { SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1", OPENAI_API_KEY: "synthetic-test-key" } });
    const generated = await h.call(route, h.input), run = generated.body.data; assert.equal(run.availability, "generated");
    const feedback = { decision: "approved_unchanged", finalReply: run.customerDraft };
    assert.equal((await h.call(`${route}/${run.runId}/feedback`, feedback)).status, 200);
    revoke(h.state); h.restart();
    for (const [path, body] of [["feedback", feedback], ["copied", {}]]) {
      const denied = await h.call(`${route}/${run.runId}/${path}`, body); assert.equal(denied.status, 409, JSON.stringify(denied.body)); assert.equal(denied.body.error.code, "SUPPORT_RUN_CONVERSATION_RESTRICTED");
    }
    assert.equal(h.state.calls.length, 2);
  }
});

test("post-model ownership failure persists terminal state and same-key retry never calls the model again", async t => {
  let owner;
  const h = await harness(t, { env: { SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1", OPENAI_API_KEY: "synthetic-test-key" }, onModel: state => { owner ??= state.owner; state.owner = "0x" + "a".repeat(40); } });
  const failed = await h.call(route, h.input); assert.equal(failed.status, 401);
  h.state.owner = owner; h.restart();
  const recovered = await h.call(route, h.input); assert.equal(recovered.status, 200, JSON.stringify(recovered.body)); assert.equal(recovered.body.data.reason, "SUPPORT_RUN_INTERRUPTED"); assert.equal(recovered.body.data.customerDraft, null);
  assert.equal(h.state.calls.length, 2); assert.equal((await h.db.prepare("SELECT COUNT(*) AS count FROM support_runs").bind().first()).count, 1);
});

test("abandoned encrypted D1 claims expire across restart without a second reservation or model call", async t => {
  const h = await harness(t, { env: { SUPPORT_ASSIST_DATA_CONSENT: "approved", SUPPORT_ASSIST_BUDGET_APPROVED: "1", OPENAI_API_KEY: "synthetic-test-key" } });
  const response = await h.call(route, h.input), runId = response.body.data.runId;
  const store = createD1SupportBrainStore({ db: h.db, storageKey: "ab".repeat(32) });
  const run = await store.getRun(h.tenantId, runId);
  store.saveRun({ ...run, reason: "RUN_IN_PROGRESS", availability: "unavailable", customerDraft: null, leaseExpiresAt: new Date(Date.now() - 1).toISOString() }); await store.flush();
  h.restart(); const recovered = await h.call(route, h.input);
  assert.equal(recovered.body.data.reason, "SUPPORT_RUN_INTERRUPTED"); assert.equal(recovered.body.data.runId, runId); assert.equal(recovered.body.data.customerDraft, null); assert.equal(h.state.calls.length, 2);
  assert.equal((await h.call(route, h.input)).body.data.reason, "SUPPORT_RUN_INTERRUPTED"); assert.equal(h.state.calls.length, 2);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS count FROM support_runs").bind().first()).count, 1);
});

const gatewayModel = "anthropic/claude-haiku-5.5";
async function gatewayHarness(t, { listed = true, gates = {} } = {}) {
  const h = await harness(t, { gatewayToken: async () => "synthetic-oidc", clock: new Date("2026-11-22T12:00:00Z"), messageTime: Date.parse("2026-11-22T10:00:00Z"), ...gates, env: { ...gates.env, SUPPORT_ASSIST_SELF_SERVICE: "1" } });
  h.on = (extra = {}) => h.restart({ NODEHUB_DRAFTS_GATEWAY_ENABLED: "1", NODEHUB_DRAFTS_GATEWAY_TENANT_IDS: listed ? h.tenantId : `acct_${"0".repeat(32)}`, ...extra });
  h.on();
  return h;
}

test("a listed account drafts through AI Gateway after the Luna price window, with no key and no OpenAI request", async t => {
  const h = await gatewayHarness(t);
  const messaging = await h.call("/api/licenses/messaging?licenseId=license-one&page=1");
  assert.deepEqual(messaging.body.data.replyAssist, { mode: "model", provider: "ai-gateway", model: gatewayModel });
  const response = await h.call(route, h.input);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const run = response.body.data;
  assert.equal(run.availability, "generated", JSON.stringify(run)); assert.equal(run.deliveryPermission, "copy_only");
  assert.equal(run.settingsRevision, `gateway-v1:${gatewayModel}`);
  assert.equal(run.provenance.provider, "ai-gateway"); assert.equal(run.provenance.modelVersion, gatewayModel);
  assert.deepEqual(h.state.hosts, ["ai-gateway.vercel.sh", "ai-gateway.vercel.sh"]);
  assert.equal(h.state.sends ?? 0, 0);
  const row = await h.db.prepare("SELECT provider, funding_mode, reserved_micro_usd, phase FROM ai_run_reservations").first();
  assert.deepEqual({ ...row }, { provider: "openai-responses", funding_mode: "platform", reserved_micro_usd: 100_000, phase: "settled" });
  assert.equal((await h.call(route, h.input)).body.data.runId, run.runId);
  assert.equal(h.state.calls.length, 2, "a repeated request reuses the run");
});

test("an unlisted account, a missing token or an unknown model never reaches the gateway", async t => {
  for (const [name, options, extra] of [
    ["unlisted", { listed: false }, {}],
    ["no token", { gates: { gatewayToken: null } }, {}],
    ["unknown model", {}, { NODEHUB_DRAFTS_GATEWAY_MODEL: "someone/else" }],
    ["flag off", {}, { NODEHUB_DRAFTS_GATEWAY_ENABLED: "0" }],
  ]) await t.test(name, async t => {
    const h = await gatewayHarness(t, options); h.on(extra);
    const response = await h.call(route, h.input);
    assert.equal(response.status, 503); assert.equal(response.body.error.code, "SUPPORT_ASSIST_DISABLED");
    assert.equal(h.state.modelRequests ?? 0, 0);
  });
});

test("turning the gateway off or changing its model retires a draft before it can be approved or sent", async t => {
  const h = await gatewayHarness(t, { gates: { env: { NODEHUB_DEPLOYMENT: "cloudflare-workers", NODEHUB_REVIEWED_MESSAGING: "1" } } });
  const run = (await h.call(route, h.input)).body.data;
  assert.equal(run.availability, "generated");
  const approved = await h.call(`${route}/${run.runId}/feedback`, { decision: "approved_unchanged", finalReply: run.customerDraft });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const preview = () => h.call("/api/licenses/messaging/send/preview", { licenseId: "license-one", page: 1, body: approved.body.data.finalReply, supportRunId: run.runId });
  assert.equal((await preview()).status, 200);
  h.on({ NODEHUB_DRAFTS_GATEWAY_MODEL: "openai/gpt-6-luna" });
  const changed = await preview();
  assert.equal(changed.status, 409, JSON.stringify(changed.body)); assert.equal(changed.body.error.code, "LUNA_SETTINGS_CHANGED");
  h.on({ NODEHUB_DRAFTS_GATEWAY_ENABLED: "0" });
  assert.notEqual((await preview()).status, 200);
  // Legacy platform flags still match this account; the gateway draft stays retired.
  h.on({ NODEHUB_DRAFTS_GATEWAY_ENABLED: "0", SUPPORT_ASSIST_SELF_SERVICE: "0" });
  const legacy = await preview();
  assert.equal(legacy.status, 503, JSON.stringify(legacy.body));
  assert.equal(legacy.body.error.code, "LUNA_STORAGE_UNAVAILABLE");
  assert.equal(h.state.sends ?? 0, 0);
});

test("gateway drafts still stop at the account's monthly AI run limit", async t => {
  const h = await gatewayHarness(t);
  for (let n = 0; n < 10; n += 1) await h.db.prepare("INSERT INTO ai_run_reservations(tenant_id,reservation_id,utc_month,idempotency_key_hash,purpose,provider,funding_mode,reserved_micro_usd,phase,created_at,updated_at) VALUES(?,?,'2026-11',?,'support_run','openai-responses','platform',100000,'settled','2026-11-01','2026-11-01')").bind(h.tenantId, `r${n}`, String(n).padStart(64, "0")).run();
  const response = await h.call(route, h.input);
  assert.equal(response.body.data.reason, "AI_RUN_MONTHLY_LIMIT_REACHED", JSON.stringify(response.body));
  assert.equal(h.state.modelRequests ?? 0, 0);
});
