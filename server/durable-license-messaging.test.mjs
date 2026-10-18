import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createDurableLicenseMessaging } from "./durable-license-messaging.mjs";
import { createD1MessagingOutbox } from "./storage/d1-messaging-outbox.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { ProviderError } from "./provider-http.mjs";
import { sendReviewedLicenseMessage } from "../src/lib/bff-client.ts";

const hash = text => createHash("sha256").update(text).digest("hex");
const selection = { licenseId: "synthetic-license", page: 1 };
function harness(t) {
  const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
  const state = { now: Date.parse("2026-10-03T16:00:00Z"), session: { tenantId: "synthetic-tenant", subjectId: "uno", accessToken: "synthetic-access" }, sessionHash: hash("browser-session"),
    leaseId: "lease-one", conversationId: "conversation-one", eligible: true, optedIn: true, archived: false, sends: 0, mode: "ok", readFails: false, participant: "ulo", expectedParticipant: "ulo",
    messages: [{ id: "message-one", conversationId: "conversation-one", senderUserId: "ulo", body: "The app is open on Wi-Fi", sentAt: "2026-10-03T15:00:00Z", readAt: null }] };
  const dependencies = {
    now: () => state.now,
    sessions: { requireSession: async () => { if (!state.session) throw new ProviderError("SIGN_IN_REQUIRED", 401); return state.session; },
      assertCurrentSession: (_context, expected) => { if (!state.session || state.session !== expected) throw new ProviderError("SIGN_IN_REQUIRED", 401); },
      confirmationSessionKey: () => state.sessionHash },
    readOwnedMessagingTarget: async () => {
      if (state.ownershipFailure) throw new ProviderError("LICENSE_OWNER_UNVERIFIED", 403);
      return { ...selection, alias: "Synthetic device", leaseId: state.leaseId, conversationId: state.conversationId, ...(state.summaryParticipant ? { conversation: { uloUserId: state.summaryParticipant } } : {}), eligibility: { isEligible: state.eligible, reason: "MESSAGING_NOT_ELIGIBLE", unoOptedIn: true, uloOptedIn: state.optedIn, uloUserId: state.expectedParticipant } };
    },
    readMessagingConversation: async () => {
      if (state.readFails) throw new ProviderError("PROVIDER_NETWORK_ERROR", 502);
      return { conversation: { id: state.conversationId, licenseId: selection.licenseId, leaseId: state.leaseId, unoUserId: "uno", uloUserId: state.participant, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-03T15:00:00Z" },
        userRole: "uno", myOptIn: true, theirOptIn: state.optedIn, isArchived: state.archived, hasMore: false, messages: structuredClone(state.messages).map(message => message.senderUserId === "ulo" ? { ...message, senderUserId: state.participant } : message) };
    },
    request: async (path, options) => {
      assert.equal(path, "/functions/v1/messaging_send_message"); assert.equal(options.method, "POST");
      assert.deepEqual(options.body, { leaseId: state.leaseId, body: "Reviewed synthetic reply" });
      assert.equal(options.accessToken, "synthetic-access"); state.sends++;
      if (state.beforeSend) await state.beforeSend();
      const message = { id: "sent-one", conversationId: state.conversationId, senderUserId: "uno", body: options.body.body, sentAt: new Date(state.now).toISOString(), readAt: null };
      if (state.mode !== "no-change") state.messages.push(message);
      if (state.mode === "read-failure") state.readFails = true;
      if (state.mode === "lost-response") throw new Error("Synthetic response loss after commit");
      return { message };
    },
  };
  const service = (options = {}) => createDurableLicenseMessaging({ ...dependencies, outbox: createD1MessagingOutbox({ db, storageKey: "ab".repeat(32), now: () => state.now }), ...options });
  const preview = instance => instance.preview({}, { ...selection, body: "Reviewed synthetic reply" });
  return { db, state, dependencies, service, preview };
}

test("durable preview never sends, survives isolate/session hydration, and replays a receipt without resending", async t => {
  const h = harness(t), first = h.service(); const preview = await h.preview(first);
  assert.equal(h.state.sends, 0); assert.equal(preview.liveAccepted, true);
  const stored = await h.db.prepare("SELECT payload FROM messaging_outbox").first();
  assert.doesNotMatch(stored.payload, /Reviewed|synthetic-access|lease-one/);
  h.state.session = { ...h.state.session };
  const result = await h.service().confirm({}, { confirmationId: preview.confirmationId });
  assert.equal(result.state, "verified"); assert.equal(h.state.sends, 1);
  assert.deepEqual(await h.service().confirm({}, { confirmationId: preview.confirmationId }), result);
  assert.equal(h.state.sends, 1);
});

test("one-click Send compares the fresh preview with the recipient and latest message visible when clicked", async t => {
  for (const change of ["lease", "recipient", "latest_message"]) {
    const h = harness(t), service = h.service();
    const before = (await service.read({}, new URLSearchParams({ licenseId: selection.licenseId, page: "1" }))).data;
    if (change === "lease") h.state.leaseId = "replacement-lease";
    if (change === "recipient") h.state.participant = h.state.expectedParticipant = "replacement-ulo";
    if (change === "latest_message") h.state.messages.push({ ...h.state.messages[0], id: "new-question", sentAt: new Date(h.state.now).toISOString(), body: "New question after the composer read" });
    let confirmations = 0;
    await assert.rejects(sendReviewedLicenseMessage({ ...selection, body: "Reviewed synthetic reply", expectedDraftScope: before.draftScope, expectedLatestMessageId: before.conversation.messages.at(-1).id }, { fetcher: async (url, options) => {
      const body = JSON.parse(options.body);
      if (url.endsWith("/confirm")) { confirmations++; return Response.json({ version: 1, ok: true, ...await service.confirm({}, body) }); }
      return Response.json({ version: 1, ok: true, ...await service.preview({}, body) });
    } }), { code: change === "latest_message" ? "MESSAGING_INPUT_CHANGED" : "MESSAGING_TARGET_CHANGED" });
    assert.equal(confirmations, 0); assert.equal(h.state.sends, 0);
    assert.equal((await h.db.prepare("SELECT COUNT(*) AS count FROM messaging_outbox WHERE state != 'preview'").first()).count, 0);
  }
});

test("concurrent confirmations across independent adapters permit one provider dispatch", async t => {
  const h = harness(t); const p = await h.preview(h.service());
  let release, entered;
  const dispatchEntered = new Promise(resolve => { entered = resolve; });
  const dispatchRelease = new Promise(resolve => { release = resolve; });
  h.state.beforeSend = async () => { entered(); await dispatchRelease; };
  const first = h.service().confirm({}, { confirmationId: p.confirmationId });
  await dispatchEntered;
  assert.equal((await h.service().confirm({}, { confirmationId: p.confirmationId })).state, "unconfirmed");
  assert.equal((await h.db.prepare("SELECT state FROM messaging_outbox").first()).state, "dispatching");
  release(); assert.equal((await first).state, "verified"); assert.equal(h.state.sends, 1);
});

test("different previews for the same observed thread cannot dispatch twice", async t => {
  const h = harness(t); const p1 = await h.preview(h.service()), p2 = await h.preview(h.service());
  const snapshot = structuredClone(h.state.messages);
  assert.equal((await h.service().confirm({}, { confirmationId: p1.confirmationId })).state, "verified");
  // Even an eventually stale provider read cannot reopen the claimed snapshot.
  h.state.messages = snapshot;
  await assert.rejects(h.service().confirm({}, { confirmationId: p2.confirmationId }), { code: "MESSAGING_INPUT_ALREADY_CLAIMED" });
  assert.equal(h.state.sends, 1);
});

test("committed response loss verifies once; unavailable readback stays durable and only reconciles", async t => {
  for (const mode of ["lost-response", "read-failure", "no-change"]) {
    const h = harness(t); h.state.mode = mode; const p = await h.preview(h.service());
    const result = await h.service().confirm({}, { confirmationId: p.confirmationId });
    assert.equal(result.state, mode === "lost-response" ? "verified" : "unconfirmed"); assert.equal(h.state.sends, 1);
    h.state.readFails = false;
    const again = await h.service().confirm({}, { confirmationId: p.confirmationId });
    assert.equal(again.state, mode === "no-change" ? "unconfirmed" : "verified"); assert.equal(h.state.sends, 1);
    if (mode === "no-change") {
      const next = await h.preview(h.service());
      await assert.rejects(h.service().confirm({}, { confirmationId: next.confirmationId }), { code: "MESSAGING_INPUT_ALREADY_CLAIMED" });
      assert.equal(h.state.sends, 1);
    }
  }
});

test("ownership, tenant, subject, browser session, expiry, opt-in, archival and new messages fail before dispatch", async t => {
  for (const change of ["ownership", "tenant", "subject", "browser", "expiry", "opt-in", "archived", "lease", "conversation", "message"]) {
    const h = harness(t); const p = await h.preview(h.service());
    if (change === "ownership") h.state.ownershipFailure = true;
    if (change === "tenant") h.state.session.tenantId = "other-tenant";
    if (change === "subject") h.state.session.subjectId = "other-subject";
    if (change === "browser") h.state.sessionHash = hash("different-session");
    if (change === "expiry") h.state.now += 120001;
    if (change === "opt-in") h.state.optedIn = false;
    if (change === "archived") h.state.archived = true;
    if (change === "lease") h.state.leaseId = "lease-two";
    if (change === "conversation") h.state.conversationId = "conversation-two";
    if (change === "message") h.state.messages.push({ ...h.state.messages[0], id: "new-message", body: "A newer question" });
    await assert.rejects(h.service().confirm({}, { confirmationId: p.confirmationId }), undefined, change);
    assert.equal(h.state.sends, 0, change);
  }
});

test("final model delivery consent and synchronous session guards survive the durable claim", async t => {
  for (const code of ["LUNA_SETTINGS_CHANGED", "SIGN_IN_REQUIRED"]) {
    const h = harness(t);
    h.dependencies.authorizeDraftDelivery = async () => { if (code === "SIGN_IN_REQUIRED") h.state.session = null; else throw new ProviderError(code, 409); };
    const instance = h.service(); const p = await instance.preview({}, { ...selection, body: "Reviewed synthetic reply" }, { supportRunId: "synthetic-run" });
    await assert.rejects(instance.confirm({}, { confirmationId: p.confirmationId }), { code });
    assert.equal(h.state.sends, 0);
    assert.equal((await h.db.prepare("SELECT state FROM messaging_outbox").first()).state, "rejected");
  }
});

test("shared community contact is persisted before sending and failure closes the provider boundary", async t => {
  const failed = harness(t);
  const blocked = failed.service({ onContactClaim: async () => { throw new ProviderError("COMMUNITY_STATE_CHANGED", 409); } });
  const pending = await failed.preview(blocked);
  await assert.rejects(blocked.confirm({}, { confirmationId: pending.confirmationId }), { code: "COMMUNITY_STATE_CHANGED" });
  assert.equal(failed.state.sends, 0);
  assert.equal((await failed.db.prepare("SELECT state FROM messaging_outbox").first()).state, "rejected");

  const uncertain = harness(t); uncertain.state.mode = "no-change";
  let contactRecorded = false;
  const service = uncertain.service({ onContactClaim: async (session, target) => {
    assert.equal(uncertain.state.sends, 0);
    assert.equal(session.tenantId, uncertain.state.session.tenantId);
    assert.equal(target.eligibility.uloUserId, uncertain.state.expectedParticipant);
    contactRecorded = true;
  } });
  uncertain.state.beforeSend = async () => assert.equal(contactRecorded, true);
  const preview = await uncertain.preview(service);
  assert.equal((await service.confirm({}, { confirmationId: preview.confirmationId })).state, "unconfirmed");
  assert.equal(contactRecorded, true);
  assert.equal((await service.confirm({}, { confirmationId: preview.confirmationId })).state, "unconfirmed");
  assert.equal(uncertain.state.sends, 1);
});

test("verified receipt replay after lease rotation retains only the original pre-dispatch contact", async t => {
  const h = harness(t);
  const contacts = [];
  const onContactClaim = async (_session, target) => {
    assert.equal(h.state.sends, 0);
    contacts.push({ leaseId: target.leaseId, uloUserId: target.eligibility.uloUserId });
  };
  const service = h.service({ onContactClaim });
  const preview = await h.preview(service);
  const verified = await service.confirm({}, { confirmationId: preview.confirmationId });
  assert.equal(verified.state, "verified");
  h.state.leaseId = "replacement-lease";
  h.state.expectedParticipant = h.state.participant = "replacement-ulo";
  assert.deepEqual(await h.service({ onContactClaim }).confirm({}, { confirmationId: preview.confirmationId }), verified);
  assert.deepEqual(contacts, [{ leaseId: "lease-one", uloUserId: "ulo" }]);
  assert.equal(h.state.sends, 1);
});

test("transcript ordering does not alter binding, while a delayed old message cannot prove a new send", async t => {
  const h = harness(t); h.state.messages.push({ ...h.state.messages[0], id: "message-two", body: "Other context" });
  const p = await h.preview(h.service()); h.state.messages.reverse();
  assert.equal((await h.service().confirm({}, { confirmationId: p.confirmationId })).state, "verified");
  const old = harness(t); old.state.mode = "no-change";
  old.state.beforeSend = async () => { old.state.messages.push({ ...old.state.messages[0], id: "delayed-old-own", senderUserId: "uno", body: "Reviewed synthetic reply" }); };
  const preview = await old.preview(old.service());
  assert.equal((await old.service().confirm({}, { confirmationId: preview.confirmationId })).state, "unconfirmed");
  assert.equal(old.state.sends, 1);
});

test("tampered encrypted identity and cross-isolate rate limits fail closed", async t => {
  const h = harness(t); const p = await h.preview(h.service());
  await h.db.prepare("UPDATE messaging_outbox SET state = 'verified'").run();
  await assert.rejects(h.service().confirm({}, { confirmationId: p.confirmationId }), /STORAGE_DECRYPT_FAILED/);
  assert.equal(h.state.sends, 0);
  const limited = harness(t);
  for (let index = 0; index < 15; index++) await limited.preview(limited.service());
  await assert.rejects(limited.preview(limited.service()), { code: "MESSAGING_RATE_LIMITED" });
  assert.equal(limited.state.sends, 0);
});

test("reload exposes unresolved delivery and fresh exact history reconciles it without another dispatch", async t => {
  const h = harness(t); h.state.mode = "no-change";
  const p = await h.preview(h.service());
  assert.equal((await h.service().confirm({}, { confirmationId: p.confirmationId })).state, "unconfirmed");
  const query = new URLSearchParams({ licenseId: selection.licenseId, page: "1" });
  const uncertain = await h.service().read({}, query);
  assert.equal(uncertain.data.deliveryUnconfirmed, true); assert.equal(h.state.sends, 1);
  h.state.messages.push({ id: "delayed-committed-message", conversationId: h.state.conversationId, senderUserId: "uno", body: "Reviewed synthetic reply", sentAt: new Date(h.state.now).toISOString(), readAt: null });
  const recovered = await h.service().read({}, query);
  assert.equal(recovered.data.deliveryUnconfirmed, false); assert.equal(h.state.sends, 1);
  assert.equal(recovered.deliveryReceipt.body, "Reviewed synthetic reply");
  assert.equal(recovered.deliveryReceipt.messageId, "delayed-committed-message");
  assert.deepEqual((await h.service().read({}, query)).deliveryReceipt, recovered.deliveryReceipt, "lost read response still has a durable receipt");
  assert.equal((await h.service().confirm({}, { confirmationId: p.confirmationId })).state, "verified");
  assert.equal(h.state.sends, 1);
});

test("missing duplicate indexes cannot be hidden by a healthy read or bypassed by confirmation", async t => {
  const h = harness(t); const p = await h.preview(h.service());
  h.db.exec("DROP INDEX messaging_outbox_unresolved_thread");
  const read = await h.service().read({}, new URLSearchParams({ licenseId: selection.licenseId, page: "1" }));
  assert.equal(read.data.sendingEnabled, false); assert.equal(read.data.deliveryUnconfirmed, true);
  await assert.rejects(h.service().confirm({}, { confirmationId: p.confirmationId }), { code: "MESSAGING_STORAGE_UNAVAILABLE" });
  assert.equal(h.state.sends, 0);
});

test("hosted single-thread sending requires an existing verified conversation", async t => {
  const h = harness(t); h.state.conversationId = null;
  const read = await h.service().read({}, new URLSearchParams({ licenseId: selection.licenseId, page: "1" }));
  assert.equal(read.data.sendingEnabled, false);
  await assert.rejects(h.preview(h.service()), { code: "MESSAGING_CONVERSATION_REQUIRED" });
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS count FROM messaging_outbox").first()).count, 0);
  assert.equal(h.state.sends, 0);
});

test("mismatched or missing participant bindings fail before preview and dispatch", async t => {
  for (const kind of ["eligibility", "summary", "missing", "changed"]) {
    const h = harness(t);
    const preview = kind === "changed" ? await h.preview(h.service()) : null;
    if (kind === "summary") h.state.summaryParticipant = "foreign-ulo";
    else if (kind === "missing") h.state.expectedParticipant = null;
    else h.state.participant = "foreign-ulo";
    const action = preview ? h.service().confirm({}, { confirmationId: preview.confirmationId }) : h.preview(h.service());
    await assert.rejects(action, { code: "MESSAGING_PARTICIPANT_MISMATCH" }, kind);
    assert.equal(h.state.sends, 0);
  }
});

test("readback proves a committed message even when the recipient opts out after dispatch", async t => {
  const h = harness(t); h.state.beforeSend = async () => { h.state.optedIn = false; };
  const preview = await h.preview(h.service());
  assert.equal((await h.service().confirm({}, { confirmationId: preview.confirmationId })).state, "verified");
  await assert.rejects(h.preview(h.service())); assert.equal(h.state.sends, 1);
});
