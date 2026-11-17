import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createLicenseMessaging, MESSAGING_CONFIRM_ROUTE, MESSAGING_PREVIEW_ROUTE, MESSAGING_READ_ROUTE, normalizeMessageBody, parseMessagingQuery } from "./license-messaging.mjs";
import { ProviderError } from "./provider-http.mjs";
import { assertMessagingConversationForLease, normalizeMessagingConversationForLease } from "./schemas.mjs";
import { confirmLicenseMessage, previewLicenseMessage } from "../src/lib/bff-client.ts";
import { authorizeLunaDelivery, createLunaSettings, LUNA_TERMS } from "./support-ai-settings.mjs";
import { createD1SupportAISettingsStore } from "./storage/d1-support-ai-settings.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

const selection = { licenseId: "owned-license", page: 1 };
const wallet = "0x" + "a".repeat(40);
const firstSentAt = "2026-09-13T12:00:00.000Z";
const emptyConversation = Object.fromEntries(["id", "leaseId", "unoUserId", "uloUserId", "createdAt", "updatedAt", "unoBlockedAt", "uloBlockedAt", "unoLastReadAt", "uloLastReadAt"].map(field => [field, null]));

test("final confirmation rejects revoked Luna consent/key or a replaced settings revision before any provider send", async t => {
  for (const timing of ["before_confirmation", "during_final_session_validation"]) {
  for (const action of ["disable", "delete_key", "save_key", "disable_then_enable"]) {
    const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
    const settings = createLunaSettings({ now: () => Date.parse("2026-10-15T00:00:00.000Z"), store: createD1SupportAISettingsStore({ db, storageKey: "ab".repeat(32) }), fetchImpl: async () => Response.json({ object: "model", id: "gpt-6-luna" }) });
    let run;
    const h = harness({ authorizeDraftDelivery: input => authorizeLunaDelivery(input, { runs: { authorizeDelivery: async () => run }, settings, enabled: settings.enabled, selfService: true }) });
    h.state.session.tenantId = "acct_synthetic_delivery";
    const key = "sk-" + "synthetic-final-confirmation-key";
    const saved = await settings.command(h.state.session, { action: "save_key", revision: null, apiKey: key });
    const accepted = await settings.command(h.state.session, { action: "enable", revision: saved.revision, termsVersion: LUNA_TERMS.version, dataConsent: true, budgetConsent: true });
    run = { settingsRevision: accepted.revision };
    const preview = await h.service.preview({}, { ...selection, body: "Human reviewed reply" }, { supportRunId: "run-one" });
    const revoke = async () => { if (action === "disable_then_enable") {
      const disabled = await settings.command(h.state.session, { action: "disable", revision: accepted.revision });
      await settings.command(h.state.session, { action: "enable", revision: disabled.revision, termsVersion: LUNA_TERMS.version, dataConsent: true, budgetConsent: true });
    } else await settings.command(h.state.session, { action, revision: accepted.revision, ...(action === "save_key" ? { apiKey: key + "-replaced" } : {}) }); };
    if (timing === "before_confirmation") await revoke();
    else {
      h.state.sessionReads = 0;
      // Confirm's final session check follows initial auth and the two owned
      // target reads. Revoke inside that awaited check, not before confirm.
      h.state.onSessionRead = async read => { if (read === 4) await revoke(); };
    }
    await assert.rejects(h.service.confirm({}, { confirmationId: preview.confirmationId }), { code: action === "disable_then_enable" ? "LUNA_SETTINGS_CHANGED" : "SUPPORT_ASSIST_DISABLED" });
    assert.equal(h.state.requestCalls.length, 0, action);
  }
  }
});

test("session expiry during the final Luna guard fails synchronously before provider dispatch", async () => {
  const h = harness({ authorizeDraftDelivery: async () => { h.state.session = null; } });
  const preview = await h.service.preview({}, { ...selection, body: "Human reviewed reply" }, { supportRunId: "run-one" });
  await assert.rejects(h.service.confirm({}, { confirmationId: preview.confirmationId }), { code: "SIGN_IN_REQUIRED" });
  assert.equal(h.state.requestCalls.length, 0);
});

test("provider empty conversation composite is absent, but partial identities are rejected", () => {
  assert.equal(assertMessagingConversationForLease(emptyConversation), null);
  assert.equal(normalizeMessagingConversationForLease(emptyConversation), null);
  for (const invalid of [{}, { id: null }, { ...emptyConversation, leaseId: "other-lease" }, { ...emptyConversation, unoUserId: "other-user" }]) {
    assert.throws(() => assertMessagingConversationForLease(invalid));
  }
});

function conversationFor(state) {
  return {
    conversation: {
      id: state.conversationId,
      licenseId: selection.licenseId,
      leaseId: state.leaseId,
      unoUserId: "owner",
      uloUserId: "ulo",
      createdAt: "2026-09-01T12:00:00.000Z",
      updatedAt: state.messages.at(-1)?.sentAt ?? "2026-09-13T11:00:00.000Z",
    },
    userRole: "uno",
    myOptIn: state.eligibility.unoOptedIn,
    theirOptIn: state.eligibility.uloOptedIn,
    isArchived: false,
    hasMore: false,
    messages: state.messages,
  };
}

function harness({ liveAccepted = true, idempotencyAccepted = true, authorizeDraftDelivery } = {}) {
  const state = {
    session: { walletAddress: wallet, subjectId: "owner", accessToken: "unit-access" },
    leaseId: "lease-1",
    conversationId: "conversation-1",
    alias: "Test node",
    eligibility: { isEligible: true, reason: "OK", activeLeaseId: "lease-1", conversationId: "conversation-1", unoUserId: "owner", uloUserId: "ulo", unoOptedIn: true, uloOptedIn: true },
    messages: [{ id: "message-1", conversationId: "conversation-1", body: "Existing message", sentAt: "2026-09-13T11:00:00.000Z", senderUserId: "ulo", readAt: null }],
    requestCalls: [],
    targetReads: 0,
    conversationReads: 0,
    now: 0,
    writeMode: "ok",
    targetError: null,
  };

  const sessions = {
    requireSession: async () => {
      state.sessionReads = (state.sessionReads ?? 0) + 1;
      if (state.onSessionRead) await state.onSessionRead(state.sessionReads);
      if (!state.session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
      return state.session;
    },
    assertCurrentSession: (_context, expected) => {
      if (!state.session || state.session !== expected) throw new ProviderError("SIGN_IN_REQUIRED", 401);
    },
  };
  const target = async (session, requested) => {
    assert.equal(session, state.session);
    assert.deepEqual(requested, selection);
    state.targetReads += 1;
    if (state.targetError) throw state.targetError;
    return {
      licenseId: requested.licenseId,
      alias: state.alias,
      leaseId: state.leaseId,
      leaseStartAt: "2026-09-01T12:00:00.000Z",
      leaseEndAt: "2028-09-01T12:00:00.000Z",
      conversationId: state.conversationId,
      conversation: { unoBlockedAt: null, uloBlockedAt: null },
      eligibility: { ...state.eligibility },
    };
  };
  const detail = async (session, requested) => {
    assert.equal(session, state.session);
    assert.equal(requested.leaseId, state.leaseId);
    assert.equal(requested.conversationId, state.conversationId);
    state.conversationReads += 1;
    return conversationFor(state);
  };
  const request = async (path, options) => {
    state.requestCalls.push({ path, options });
    assert.equal(path, "/functions/v1/messaging_send_message");
    assert.equal(options.method, "POST");
    assert.equal(options.accessToken, "unit-access");
    assert.deepEqual(Object.keys(options.body).sort(), ["body", "leaseId"]);
    assert.equal(options.body.leaseId, state.leaseId);
    const message = { id: `message-${state.requestCalls.length + 1}`, conversationId: state.writeMode === "foreign-conversation" ? "foreign-conversation" : state.conversationId, body: options.body.body, sentAt: firstSentAt, senderUserId: "owner", readAt: null };
    if (state.writeMode !== "no-change" && state.writeMode !== "subject-mismatch") state.messages = [...state.messages, message];
    if (state.writeMode === "lost-response") throw new Error("connection closed after provider commit");
    if (state.writeMode === "subject-mismatch") return { message: { ...message, senderUserId: "foreign-subject" } };
    return { message };
  };
  const service = createLicenseMessaging({ sessions, readOwnedMessagingTarget: target, readMessagingConversation: detail, request, authorizeDraftDelivery, liveAccepted, idempotencyAccepted, now: () => state.now });
  return { state, service };
}

test("messaging request parsing is exact and bounded", () => {
  assert.deepEqual(parseMessagingQuery(new URLSearchParams("licenseId=owned-license&page=2")), { licenseId: "owned-license", page: 2 });
  for (const query of ["page=1", "licenseId=owned-license", "licenseId=owned-license&page=1&extra=x", "licenseId=owned-license&licenseId=other&page=1", "licenseId=../other&page=1", "licenseId=owned-license&page=0", "licenseId=owned-license&page=5002", "licenseId=owned-license&page=one"]) {
    assert.throws(() => parseMessagingQuery(new URLSearchParams(query)), { code: "MESSAGING_QUERY_INVALID" });
  }
  assert.equal(normalizeMessageBody("  Hello ULO  "), "Hello ULO");
  for (const body of ["", "   ", "x".repeat(5001), "bad\u0000message", "bad\u000bmessage"]) assert.throws(() => normalizeMessageBody(body), { code: "MESSAGING_BODY_INVALID" });
});

test("license messaging read is account-scoped and strips upstream identifiers", async () => {
  const { service } = harness();
  const result = await service.read({}, new URLSearchParams("licenseId=owned-license&page=1"));
  assert.equal(result.route, MESSAGING_READ_ROUTE);
  assert.equal(result.state, "ok");
  assert.equal(result.data.licenseId, "owned-license");
  assert.equal(result.data.conversation.messages.length, 1);
  assert.equal(result.data.conversation.unreadCount, 1);
  assert.equal(result.data.conversation.messages[0].readState, "unread");
  const serialized = JSON.stringify(result);
  for (const secret of ["lease-1", "conversation-1", "owner", "ulo", "unit-access"]) assert.doesNotMatch(serialized, new RegExp(secret));
  assert.deepEqual(result.sources.map(source => source.id), ["licenses.ids", "licenses.list", "lease.id-by-license", "messaging.conversation-for-lease", "messaging.eligibility", "messaging.conversation"]);
});

test("omitted provider read state remains unknown instead of becoming unread", async () => {
  const h = harness();
  delete h.state.messages[0].readAt;
  const result = await h.service.read({}, new URLSearchParams("licenseId=owned-license&page=1"));
  assert.equal(result.data.conversation.unreadCount, null);
  assert.equal(result.data.conversation.messages[0].readState, "unknown");
});

test("messaging reads reject messages outside the selected conversation or participants", async () => {
  for (const [field, value, code] of [
    ["conversationId", "foreign-conversation", "MESSAGING_CONVERSATION_MESSAGE_MISMATCH"],
    ["senderUserId", "foreign-user", "MESSAGING_SENDER_MISMATCH"],
  ]) {
    const h = harness();
    h.state.messages[0][field] = value;
    await assert.rejects(h.service.read({}, new URLSearchParams("licenseId=owned-license&page=1")), { code, status: 502 });
  }
});

test("preview stores the exact trimmed body and confirmation is single-use with readback", async () => {
  const h = harness();
  const preview = await h.service.preview({}, { licenseId: selection.licenseId, page: selection.page, body: "  Please check the node.  " });
  assert.equal(preview.state, "preview");
  assert.equal(preview.messageLength, "Please check the node.".length);
  assert.equal(h.state.requestCalls.length, 0);
  assert.doesNotMatch(JSON.stringify(preview), /unit-access|owner|lease-1|conversation-1/);

  const sent = await h.service.confirm({}, { confirmationId: preview.confirmationId });
  assert.equal(sent.state, "verified");
  assert.equal(sent.licenseId, selection.licenseId);
  assert.equal(sent.messageId, "message-2");
  assert.equal(h.state.requestCalls.length, 1);
  assert.deepEqual(h.state.requestCalls[0].options.body, { leaseId: "lease-1", body: "Please check the node." });
  await assert.rejects(h.service.confirm({}, { confirmationId: preview.confirmationId }), { code: "MESSAGING_CONFIRMATION_INVALID" });
  assert.equal(h.state.requestCalls.length, 1);
});

test("model draft delivery is reauthorized at confirmation before any provider write", async () => {
  let checks = 0;
  const h = harness({ authorizeDraftDelivery: async ({ runId, body }) => { checks++; assert.equal(runId, "run-one"); assert.equal(body, "Reviewed reply"); throw Object.assign(new Error("SUPPORT_RUN_STALE_INPUT"), { code: "SUPPORT_RUN_STALE_INPUT" }); } });
  const preview = await h.service.preview({}, { ...selection, body: "Reviewed reply" }, { supportRunId: "run-one" });
  assert.equal(checks, 0); assert.equal(h.state.requestCalls.length, 0);
  await assert.rejects(h.service.confirm({}, { confirmationId: preview.confirmationId }), /SUPPORT_RUN_STALE_INPUT/);
  assert.equal(checks, 1); assert.equal(h.state.requestCalls.length, 0);
  const noHook = harness();
  const missing = await noHook.service.preview({}, { ...selection, body: "Reviewed reply" }, { supportRunId: "run-one" });
  await assert.rejects(noHook.service.confirm({}, { confirmationId: missing.confirmationId }), /SUPPORT_RUN_DELIVERY_INVALID/);
  assert.equal(noHook.state.requestCalls.length, 0);
});

test("confirmation rechecks lease, conversation, eligibility, and ownership before writing", async () => {
  for (const change of ["lease", "conversation", "eligibility", "owner"]) {
    const h = harness();
    const preview = await h.service.preview({}, { ...selection, body: "A controlled test message" });
    if (change === "lease") h.state.leaseId = "lease-2";
    if (change === "conversation") h.state.conversationId = "conversation-2";
    if (change === "eligibility") h.state.eligibility = { ...h.state.eligibility, isEligible: false, reason: "THEIR_OPT_IN_REQUIRED", uloOptedIn: false };
    if (change === "owner") h.state.targetError = new ProviderError("LICENSE_OWNER_UNVERIFIED", 403);
    await assert.rejects(h.service.confirm({}, { confirmationId: preview.confirmationId }));
    assert.equal(h.state.requestCalls.length, 0, change);
  }
});

test("a committed-but-lost response is verified once, while a no-op, subject mismatch, or foreign conversation stays unconfirmed", async () => {
  for (const [writeMode, expected] of [["lost-response", "verified"], ["no-change", "unconfirmed"], ["subject-mismatch", "unconfirmed"], ["foreign-conversation", "unconfirmed"]]) {
    const h = harness();
    h.state.writeMode = writeMode;
    const preview = await h.service.preview({}, { ...selection, body: "Do not retry this automatically" });
    const result = await h.service.confirm({}, { confirmationId: preview.confirmationId });
    assert.equal(result.state, expected, writeMode);
    assert.equal(h.state.requestCalls.length, 1, writeMode);
  }
});

test("disabled live messaging never writes, even after a preview", async () => {
  const h = harness({ liveAccepted: false });
  const preview = await h.service.preview({}, { ...selection, body: "Preview only" });
  assert.equal(preview.liveAccepted, false);
  await assert.rejects(h.service.confirm({}, { confirmationId: preview.confirmationId }), { code: "LIVE_MESSAGING_NOT_ACCEPTED" });
  assert.equal(h.state.requestCalls.length, 0);
});

test("preview stays non-sendable until the idempotency contract is accepted", async () => {
  const h = harness({ liveAccepted: true, idempotencyAccepted: false });
  const preview = await h.service.preview({}, { ...selection, body: "Preview only" });
  assert.equal(preview.liveAccepted, false);
  await assert.rejects(h.service.confirm({}, { confirmationId: preview.confirmationId }), { code: "LIVE_MESSAGING_NOT_ACCEPTED" });
  assert.equal(h.state.requestCalls.length, 0);
});

test("messaging commands reject malformed bodies and do not touch the provider", async () => {
  const h = harness();
  for (const body of [
    { ...selection, body: "message", extra: true },
    { ...selection, body: "" },
    { ...selection, body: "x".repeat(5001) },
    { ...selection, body: "bad\u0000message" },
    { licenseId: "../other", page: 1, body: "message" },
  ]) await assert.rejects(h.service.preview({}, body));
  assert.equal(h.state.requestCalls.length, 0);
});

test("browser messaging client uses same-origin POSTs and does not retry", async () => {
  const calls = [];
  const fetcher = async (path, init) => {
    calls.push({ path, init });
    if (path === MESSAGING_PREVIEW_ROUTE) return Response.json({ version: 1, ok: true, state: "preview", confirmationId: "a".repeat(43), licenseId: selection.licenseId, alias: "Test node", messageLength: 7, expiresAt: "2026-09-13T12:02:00.000Z", confirmationRequired: true, readbackRequired: true, liveAccepted: true });
    return Response.json({ version: 1, ok: true, state: "verified", licenseId: selection.licenseId, messageId: "message-2", sentAt: firstSentAt, checkedAt: firstSentAt });
  };
  await previewLicenseMessage(selection.licenseId, selection.page, "message", undefined, fetcher);
  await confirmLicenseMessage("a".repeat(43), selection.licenseId, undefined, fetcher);
  assert.deepEqual(calls.map(({ path }) => path), [MESSAGING_PREVIEW_ROUTE, MESSAGING_CONFIRM_ROUTE]);
  assert.deepEqual(JSON.parse(calls[0].init.body), { licenseId: selection.licenseId, page: 1, body: "message" });
  assert.deepEqual(JSON.parse(calls[1].init.body), { confirmationId: "a".repeat(43) });
  for (const { init } of calls) {
    assert.equal(init.method, "POST");
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.headers.authorization, undefined);
  }
  let tries = 0;
  await assert.rejects(confirmLicenseMessage("a".repeat(43), selection.licenseId, undefined, async () => { tries += 1; throw new Error("network"); }));
  assert.equal(tries, 1);
});

for (const initiallyEmpty of [false, true]) test(`live BFF messaging flow authenticates, reads, and sends exactly once (new conversation: ${initiallyEmpty})`, async (t) => {
  const walletAccount = privateKeyToAccount(generatePrivateKey());
  const origin = "http://localhost:5173";
  const conversationId = "conversation-1";
  const leaseId = "lease-1";
  const subjectId = "unit-user";
  let messages = [{ id: "message-1", conversationId, body: "Existing message", sentAt: "2026-09-13T11:00:00.000Z", senderUserId: "ulo-user", readAt: null }];
  if (initiallyEmpty) messages = [];
  let writes = 0;
  const upstreamFetch = async (url, options = {}) => {
    const parsed = new URL(url);
    const body = options.body ? JSON.parse(options.body) : undefined;
    if (parsed.pathname === "/auth/v1/token") return Response.json({ access_token: "unit-access", refresh_token: "unit-refresh", expires_in: 3600, token_type: "bearer", user: { id: subjectId } });
    if (parsed.pathname === "/auth/v1/user") {
      const walletSubject = `web3:ethereum:${walletAccount.address.toLowerCase()}`;
      return Response.json({ id: subjectId, identities: [{ id: walletSubject, user_id: subjectId, provider: "web3", identity_data: { sub: walletSubject } }] });
    }
    assert.equal(options.headers.authorization, "Bearer unit-access");
    if (parsed.pathname.endsWith("licenses_get_all_ids")) return Response.json([{ id: selection.licenseId, alias: "Test node", isBound: true, isLeased: true, attested: null }]);
    if (parsed.pathname.endsWith("licenses_get_licenses")) {
      assert.deepEqual(body, { role: "uno", licenseId: selection.licenseId, skip: 0, take: 1 });
      return Response.json([{ id: selection.licenseId, alias: "Test node", ownerWalletAddress: walletAccount.address, isLeased: true, nodeId: "node-1", leaseUserId: "ulo-user", leaseTo: "2028-09-01T12:00:00.000Z" }]);
    }
    if (parsed.pathname.endsWith("get_lease_id_by_license")) {
      assert.deepEqual(body, { licenseid: selection.licenseId });
      return Response.json({ endAt: "2028-09-01T12:00:00.000Z", startAt: "2026-09-01T12:00:00.000Z", leaseCode: leaseId, sharePercentage: 50, minUptimePercentage: 30 });
    }
    if (parsed.pathname.endsWith("messaging_conversation_get_for_lease")) {
      assert.deepEqual(body, { p_lease_id: leaseId });
      if (initiallyEmpty && writes === 0) return Response.json(emptyConversation);
      return Response.json({ id: conversationId, leaseId, unoUserId: subjectId, uloUserId: "ulo-user", createdAt: "2026-09-01T12:00:00.000Z", updatedAt: "2026-09-13T11:00:00.000Z" });
    }
    if (parsed.pathname.endsWith("messaging_contact_eligibility_get")) {
      assert.deepEqual(body, { p_license_id: selection.licenseId, p_role: "uno" });
      return Response.json([{ isEligible: true, reason: "OK", activeLeaseId: leaseId, conversationId: initiallyEmpty && writes === 0 ? null : conversationId, unoUserId: subjectId, uloUserId: "ulo-user", unoOptedIn: true, uloOptedIn: true }]);
    }
    if (parsed.pathname.endsWith("messaging_conversation_get")) {
      assert.deepEqual(body, { p_conversation_id: conversationId, p_take: 100 });
      return Response.json({ conversation: { id: conversationId, licenseId: selection.licenseId, leaseId, unoUserId: subjectId, uloUserId: "ulo-user", createdAt: "2026-09-01T12:00:00.000Z", updatedAt: messages.at(-1)?.sentAt ?? "2026-09-13T11:00:00.000Z" }, userRole: "uno", myOptIn: true, theirOptIn: true, isArchived: false, hasMore: false, messages });
    }
    if (parsed.pathname.endsWith("messaging_send_message")) {
      writes += 1;
      assert.equal(options.method, "POST");
      assert.deepEqual(Object.keys(body).sort(), ["body", "leaseId"]);
      assert.equal(body.leaseId, leaseId);
      const message = { id: `message-${writes + 1}`, conversationId, body: body.body, sentAt: "2026-09-13T12:00:00.000Z", senderUserId: subjectId, readAt: null };
      messages = [...messages, message];
      return Response.json({ message });
    }
    throw new Error(`Unexpected upstream path: ${parsed.pathname}`);
  };
  const server = (await import("./bff.mjs")).createBffServer({ config: { mode: "live", allowedOrigins: [origin], messagingLiveAccepted: true, messagingIdempotencyAccepted: true }, upstreamFetch });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  let cookies = "";
  const call = (path, { method = "GET", body, requestOrigin = origin } = {}) => new Promise((resolve, reject) => {
    const headers = { host: "localhost:5173", origin: requestOrigin, ...(cookies ? { cookie: cookies } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) };
    const req = httpRequest({ hostname: "127.0.0.1", port: server.address().port, path, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        if (res.headers["set-cookie"]) cookies = res.headers["set-cookie"].map((value) => value.split(";")[0]).join("; ");
        resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.end(JSON.stringify(body)); else req.end();
  });

  assert.equal((await call(`${MESSAGING_READ_ROUTE}?licenseId=${selection.licenseId}&page=1`)).status, 401);
  assert.equal((await call(`${MESSAGING_READ_ROUTE}?licenseId=${selection.licenseId}&page=1`, { requestOrigin: "https://foreign.example" })).status, 403);
  const challenge = await call("/api/auth/challenge", { method: "POST", body: { address: walletAccount.address, chainId: 1 } });
  assert.equal(challenge.status, 200);
  const verify = await call("/api/auth/verify", { method: "POST", body: { message: challenge.body.message, signature: await walletAccount.signMessage({ message: challenge.body.message }) } });
  assert.equal(verify.status, 200);

  const read = await call(`${MESSAGING_READ_ROUTE}?licenseId=${selection.licenseId}&page=1`);
  assert.equal(read.status, 200);
  if (initiallyEmpty) assert.equal(read.body.data.conversation, null);
  else assert.equal(read.body.data.conversation.messages.length, 1);
  assert.doesNotMatch(JSON.stringify(read.body), /lease-1|conversation-1|unit-user|ulo-user|unit-access/);

  const preview = await call(MESSAGING_PREVIEW_ROUTE, { method: "POST", body: { ...selection, body: "  Please check this node.  " } });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.messageLength, "Please check this node.".length);
  assert.equal(writes, 0);
  const sent = await call(MESSAGING_CONFIRM_ROUTE, { method: "POST", body: { confirmationId: preview.body.confirmationId } });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.state, "verified");
  assert.equal(sent.body.licenseId, selection.licenseId);
  assert.equal(writes, 1);
  const replay = await call(MESSAGING_CONFIRM_ROUTE, { method: "POST", body: { confirmationId: preview.body.confirmationId } });
  assert.equal(replay.status, 409);
  assert.equal(replay.body.error.code, "MESSAGING_CONFIRMATION_INVALID");
  assert.equal(writes, 1);
});
