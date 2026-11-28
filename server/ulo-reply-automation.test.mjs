import assert from "node:assert/strict";
import test from "node:test";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  createUloReplyAutomation,
  uloReplyAutomationAllowed,
  uloReplyGlobalConfig,
  uloReplyQueuePayload,
  ULO_REPLY_POLL_PROCESS_LIMIT,
  ULO_REPLY_QUEUE_ORIGIN_MANUAL_GROK,
} from "./ulo-reply-automation.mjs";
import { dueCentralScheduleSlot } from "./reward-review.mjs";
import { signGrokBotRequest, verifyGrokBotRequest } from "./ulo-reply-hmac.mjs";
import { grokBroadcastGlobalConfig, createGrokBroadcastAutomation } from "./grok-broadcast-automation.mjs";
import { ProviderError } from "./provider-http.mjs";
import { messagingTargetScope } from "./license-messaging.mjs";
import { normalizeAuditEvent } from "./audit-log.mjs";

const TENANT = "acct_" + "a".repeat(32);
const NOW = Date.parse("2026-10-15T12:00:00.000Z");
/** The scope a real preview reports for one lease, conversation and person. */
const scopeFor = ({ leaseId = "lease-1", conversationId = "conv-1", uloUserId = "ulo-1" } = {}) => messagingTargetScope(
  { tenantId: TENANT, subjectId: "subject-1" }, { licenseId: "lic-1", leaseId, conversationId }, { conversation: { uloUserId } });
const ownerApprovalFor = tenantId => ({ tenantId, assertCurrent: async () => {} });

function memoryStore() {
  const cursor = new Map();
  const seen = new Set();
  const queue = new Map();
  const key = (tenantId, queueId) => `${tenantId}:${queueId}`;
  return {
    async getCursor({ tenantId }) { return cursor.get(tenantId) ?? null; },
    async setCursor({ tenantId, messageCursor }) { cursor.set(tenantId, messageCursor); },
    async hasSeen({ tenantId, conversationId, inboundMessageId }) {
      return seen.has(`${tenantId}:${conversationId}:${inboundMessageId}`);
    },
    async markSeen({ tenantId, conversationId, inboundMessageId }) {
      seen.add(`${tenantId}:${conversationId}:${inboundMessageId}`);
    },
    async insertQueue(item) {
      const dup = [...queue.values()].some(row => row.tenantId === item.tenantId
        && row.conversationId === item.conversationId && row.inboundMessageId === item.inboundMessageId);
      if (dup) throw Object.assign(new Error("dup"), { code: "ULO_REPLY_QUEUE_DUPLICATE" });
      const row = {
        ...item,
        state: "pending",
        previewConfirmationId: null,
        sentMessageId: null,
        rejectReason: item.rejectReason ?? null,
        createdAt: new Date(NOW).toISOString(),
        updatedAt: new Date(NOW).toISOString(),
      };
      queue.set(key(item.tenantId, item.queueId), row);
      return row;
    },
    async listPending({ tenantId }) {
      return [...queue.values()].filter(row => row.tenantId === tenantId && row.state === "pending");
    },
    async getQueue({ tenantId, queueId }) { return queue.get(key(tenantId, queueId)) ?? null; },
    async updateQueue({ tenantId, queueId, patch }) {
      const row = queue.get(key(tenantId, queueId));
      if (!row) return null;
      Object.assign(row, patch);
      return row;
    },
    async reopenSuperseded({ tenantId, queueId }) {
      const row = queue.get(key(tenantId, queueId));
      if (row?.state === "skipped" && row.rejectReason === "superseded_by_outbound") Object.assign(row, { state: "pending", rejectReason: null });
      return row ?? null;
    },
    _queue: queue,
  };
}

function harness(overrides = {}) {
  const audits = [];
  const store = memoryStore();
  const session = { tenantId: TENANT, subjectId: "subject-1", origin: "https://manage.unetworknodes.io", accessToken: "token" };
  const preferences = { uloReplyEnabled: true, uloReplyPaused: false };
  let sendCount = 0;
  const previewCalls = [];
  const defaultLiveData = {
    readUnreadMessagingConversationPage: async () => ({
      candidates: [{
        conversationId: "conv-1", licenseId: "lic-1", unreadCount: 1,
      }],
    }),
    readMessagingConversationDirectory: async () => ([
      { id: "conv-1", licenseId: "lic-1", licenseAlias: "Alpha", unoUserId: "subject-1", unreadCount: 1, isArchived: false },
    ]),
    readOwnedMessagingTarget: async () => ({
      licenseId: "lic-1", leaseId: "lease-1", conversationId: "conv-1", eligibility: { isEligible: true },
    }),
    readMessagingConversation: async () => ({
      conversation: { id: "conv-1", leaseId: "lease-1", unoUserId: session.subjectId, uloUserId: "ulo-1" },
      messages: [{ id: "msg-in-1", senderUserId: "ulo-1", body: "Help?", sentAt: new Date(NOW).toISOString() }],
    }),
  };
  const { liveData: liveDataOverride, ...automationDeps } = overrides.deps ?? {};
  const service = createUloReplyAutomation({
    store,
    getPreferences: async () => preferences,
    listPollTenants: async () => (preferences.uloReplyEnabled && !preferences.uloReplyPaused ? [TENANT] : []),
    liveData: { ...defaultLiveData, ...(liveDataOverride ?? {}) },
    prepareDraft: async () => ({ draft: "Draft reply", summary: "summary", decision: { route: "ready" }, state: "ready" }),
    requireTenantSession: async tenantId => {
      if (tenantId !== TENANT || overrides.sessionExpired) throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
      return session;
    },
    authorizeAccount: () => {},
    messagingForTenantSession: () => ({
      preview: async (_ctx, body) => {
        previewCalls.push(body);
        return { confirmationId: "conf-1234567890123456789012345678901234567890123", draftScope: scopeFor() };
      },
      confirm: async () => {
        sendCount += 1;
        return { state: "verified", messageId: "sent-1" };
      },
    }),
    auditLog: { record: event => audits.push(event) },
    config: uloReplyGlobalConfig({ NODEHUB_ULO_REPLY_AUTOMATION: "1", NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40), NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: TENANT }),
    now: () => NOW,
    ...automationDeps,
  });
  return { service, store, audits, session, preferences, sendCount: () => sendCount, previewCalls };
}

test("kill switch and defaults block automation", () => {
  assert.equal(uloReplyAutomationAllowed(uloReplyGlobalConfig({}), { uloReplyEnabled: true }), false);
  assert.equal(uloReplyAutomationAllowed(uloReplyGlobalConfig({ NODEHUB_ULO_REPLY_AUTOMATION: "1" }), { uloReplyEnabled: false }), false);
  assert.equal(uloReplyAutomationAllowed(uloReplyGlobalConfig({ NODEHUB_ULO_REPLY_AUTOMATION: "1", NODEHUB_ULO_REPLY_KILL_SWITCH: "1" }), { uloReplyEnabled: true }), false);
  assert.equal(uloReplyAutomationAllowed(uloReplyGlobalConfig({ NODEHUB_ULO_REPLY_AUTOMATION: "1" }), { uloReplyEnabled: true, uloReplyPaused: true }), false);
  assert.equal(uloReplyAutomationAllowed(uloReplyGlobalConfig({ NODEHUB_ULO_REPLY_AUTOMATION: "1" }), { uloReplyEnabled: true, uloReplyPaused: false }), true);
});

test("poll queues draft and dedupes inbound message id", async () => {
  const h = harness();
  const first = await h.service.pollTenant(TENANT);
  assert.equal(first.drafted, 1);
  const second = await h.service.pollTenant(TENANT);
  assert.equal(second.skipped, 1);
  assert.equal(h.audits.some(event => event.eventType === "ulo_reply_draft_queued"), true);
});

test("session expiry skips poll without send", async () => {
  const h = harness({ sessionExpired: true });
  const result = await h.service.pollTenant(TENANT);
  assert.equal(result.state, "skipped");
  assert.equal(h.sendCount(), 0);
});

test("public HMAC queue reads respect the tenant automation opt-in and pause", async () => {
  const h = harness();
  await h.service.pollTenant(TENANT);
  h.preferences.uloReplyEnabled = false;
  await assert.rejects(
    () => h.service.listPendingPublic({ tenantId: TENANT }),
    { code: "ULO_REPLY_DISABLED", status: 403 },
  );
});

test("HMAC tenant scope is empty by default and refuses any tenant outside the explicit allowlist", async () => {
  assert.deepEqual(uloReplyGlobalConfig({ NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40) }).allowedHmacTenantIds, []);
  const h = harness();
  await assert.rejects(h.service.listPendingPublic({ tenantId: "acct_" + "z".repeat(32) }), {
    code: "ULO_REPLY_TENANT_FORBIDDEN", status: 403,
  });
});

function productionVar(name) {
  const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const prod = config.slice(config.indexOf('"production":'));
  const match = prod.match(new RegExp('"' + name + '":\\s*("(?:\\\\.|[^"\\\\])*")'));
  assert.ok(match, `${name} is set on the production Worker`);
  return JSON.parse(match[1]);
}

test("production signed routes allow the community tenant and still reject every other tenant", async () => {
  const tenant = productionVar("NODEHUB_COMMUNITY_DEFAULT_TENANT_ID");
  const other = "acct_" + "e".repeat(32);
  assert.equal(productionVar("NODEHUB_ULO_REPLY_HMAC_TENANT_IDS"), tenant);
  assert.equal(productionVar("NODEHUB_GROK_BROADCAST_TENANT_ID"), tenant);
  const secret = "secret-" + "x".repeat(40);
  const uloConfig = uloReplyGlobalConfig({
    NODEHUB_ULO_REPLY_AUTOMATION: "1",
    NODEHUB_GROK_BOT_HMAC_SECRET: secret,
    NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: productionVar("NODEHUB_ULO_REPLY_HMAC_TENANT_IDS"),
  });
  assert.deepEqual(uloConfig.allowedHmacTenantIds, [tenant]);
  const store = memoryStore();
  const service = createUloReplyAutomation({
    store,
    getPreferences: async () => ({ uloReplyEnabled: true, uloReplyPaused: false }),
    listPollTenants: async () => [],
    liveData: {
      readUnreadMessagingConversationPage: async () => ({ candidates: [] }),
      readMessagingConversationDirectory: async () => [],
    },
    prepareDraft: async () => ({ draft: "Draft reply", summary: "summary", decision: { route: "ready" }, state: "ready" }),
    requireTenantSession: async () => { throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503); },
    authorizeAccount: () => {},
    messagingForTenantSession: () => { throw new Error("messaging must not run"); },
    auditLog: { record() {} },
    config: uloConfig,
    now: () => NOW,
  });
  assert.deepEqual(await service.listPendingPublic({ tenantId: tenant }), []);
  await assert.rejects(service.listPendingPublic({ tenantId: other }), { code: "ULO_REPLY_TENANT_FORBIDDEN", status: 403 });
  await assert.rejects(
    service.decide({ tenantId: tenant, queueId: "missing-queue", decision: "approve", hmacAuthorized: true }),
    { code: "ULO_REPLY_QUEUE_NOT_FOUND", status: 404 },
  );
  await assert.rejects(
    service.decide({ tenantId: other, queueId: "missing-queue", decision: "approve", hmacAuthorized: true }),
    { code: "ULO_REPLY_TENANT_FORBIDDEN", status: 403 },
  );

  const broadcast = createGrokBroadcastAutomation({
    store: { async insertDraft() {}, async getDraft() { return null; } },
    getPreferences: async () => ({ grokBroadcastEnabled: true, grokBroadcastPaused: false }),
    messagingBroadcast: { massAudienceBundleForSession() { throw new Error("audience must not run"); } },
    messagingForTenantSession: () => { throw new Error("messaging must not run"); },
    requireTenantSession: async () => { throw new Error("session must not run"); },
    authorizeAccount: () => {},
    config: grokBroadcastGlobalConfig({
      NODEHUB_GROK_BROADCASTS: "1",
      NODEHUB_GROK_BOT_HMAC_SECRET: secret,
      NODEHUB_GROK_BROADCAST_TENANT_ID: productionVar("NODEHUB_GROK_BROADCAST_TENANT_ID"),
      NODEHUB_COMMUNITY_DEFAULT_TENANT_ID: other,
    }),
  });
  await assert.rejects(
    broadcast.sendDraft({ tenantId: other, draftId: "d".repeat(43), confirm: true, hmacAuthorized: true }),
    { code: "GROK_BROADCAST_TENANT_FORBIDDEN", status: 403 },
  );
  await assert.rejects(
    broadcast.sendDraft({ tenantId: tenant, draftId: "d".repeat(43), confirm: true, hmacAuthorized: true }),
    { code: "GROK_BROADCAST_DRAFT_NOT_FOUND", status: 404 },
  );
});

test("approve uses preview then confirm once", async () => {
  const h = harness();
  await h.service.pollTenant(TENANT);
  const pending = await h.service.listPendingPublic({ tenantId: TENANT });
  assert.equal(pending.length, 1);
  const result = await h.service.decide({ tenantId: TENANT, ownerApproval: ownerApprovalFor(TENANT), queueId: pending[0].queueId, decision: "approve" });
  assert.equal(result.state, "sent");
  assert.equal(h.sendCount(), 1);
  await assert.rejects(
    () => h.service.decide({ tenantId: TENANT, ownerApproval: ownerApprovalFor(TENANT), queueId: pending[0].queueId, decision: "approve" }),
    (error) => error?.code === "ULO_REPLY_QUEUE_NOT_FOUND",
  );
  assert.equal(h.sendCount(), 1);
});

test("the approval and the send it leads to share one opaque correlation ID that survives audit normalization", async () => {
  const h = harness();
  await h.service.pollTenant(TENANT);
  const [pending] = await h.service.listPendingPublic({ tenantId: TENANT });
  const result = await h.service.decide({ tenantId: TENANT, ownerApproval: ownerApprovalFor(TENANT), queueId: pending.queueId, decision: "approve" });
  assert.equal(result.state, "sent");
  const approved = h.audits.filter(event => event.eventType === "ulo_reply_draft_approved");
  const sent = h.audits.filter(event => event.eventType === "ulo_reply_send_verified");
  assert.equal(approved.length, 1);
  assert.equal(sent.length, 1);
  const id = approved[0].metadata.correlationId;
  assert.match(id, /^corr_[A-Za-z0-9_-]{24}$/);
  assert.equal(sent[0].metadata.correlationId, id);
  // Opaque: nothing of the tenant, queue item, message or idempotency key in it.
  assert.ok(![TENANT, pending.queueId, result.idempotencyKey, result.messageId].some(value => id.includes(value)));
  // And the real audit boundary keeps it on both rows rather than dropping it.
  for (const event of [approved[0], sent[0]]) {
    const row = normalizeAuditEvent(event);
    assert.equal(row.metadata.correlationId, id);
    assert.equal(row.droppedFields, 0);
  }
});

test("a failed send carries the same correlation ID as its approval, and each approval gets its own", async () => {
  const h = harness({ deps: { messagingForTenantSession: () => ({
    preview: async () => ({ confirmationId: "conf-1234567890123456789012345678901234567890123", draftScope: scopeFor() }),
    confirm: async () => ({ state: "unconfirmed" }),
  }) } });
  await h.service.pollTenant(TENANT);
  const [pending] = await h.service.listPendingPublic({ tenantId: TENANT });
  const result = await h.service.decide({ tenantId: TENANT, ownerApproval: ownerApprovalFor(TENANT), queueId: pending.queueId, decision: "approve" });
  assert.notEqual(result.state, "sent");
  const approved = h.audits.find(event => event.eventType === "ulo_reply_draft_approved");
  const failed = h.audits.find(event => event.eventType === "ulo_reply_send_failed" && event.metadata.correlationId);
  assert.ok(failed);
  assert.equal(failed.metadata.correlationId, approved.metadata.correlationId);
  const other = harness();
  await other.service.pollTenant(TENANT);
  const [second] = await other.service.listPendingPublic({ tenantId: TENANT });
  await other.service.decide({ tenantId: TENANT, ownerApproval: ownerApprovalFor(TENANT), queueId: second.queueId, decision: "approve" });
  assert.notEqual(other.audits.find(event => event.eventType === "ulo_reply_draft_approved").metadata.correlationId, approved.metadata.correlationId);
});

test("paused automation cannot approve or send a pending ULO reply", async () => {
  const h = harness();
  await h.service.pollTenant(TENANT);
  const [pending] = await h.service.listPendingPublic({ tenantId: TENANT });
  h.preferences.uloReplyEnabled = false;
  await assert.rejects(
    () => h.service.decide({ tenantId: TENANT, ownerApproval: ownerApprovalFor(TENANT), queueId: pending.queueId, decision: "approve" }),
    { code: "ULO_REPLY_DISABLED", status: 403 },
  );
  assert.equal(h.sendCount(), 0);
  assert.equal((await h.store.getQueue({ tenantId: TENANT, queueId: pending.queueId })).state, "pending");
});

test("a pause set during preview is rechecked before confirm and leaves the draft pending", async () => {
  let h;
  let sends = 0;
  h = harness({ deps: { messagingForTenantSession: () => ({
    preview: async () => {
      h.preferences.uloReplyPaused = true;
      return { confirmationId: "conf-1234567890123456789012345678901234567890123", draftScope: scopeFor() };
    },
    confirm: async () => { sends += 1; return { state: "verified", messageId: "sent-1" }; },
  }) } });
  await h.service.pollTenant(TENANT);
  const [pending] = await h.service.listPendingPublic({ tenantId: TENANT });
  await assert.rejects(
    () => h.service.decide({ tenantId: TENANT, ownerApproval: ownerApprovalFor(TENANT), queueId: pending.queueId, decision: "approve" }),
    { code: "ULO_REPLY_DISABLED", status: 403 },
  );
  assert.equal(sends, 0);
  assert.equal((await h.store.getQueue({ tenantId: TENANT, queueId: pending.queueId })).state, "pending");
});

test("owner session is rechecked after preview and before the ULO provider confirmation", async () => {
  const h = harness({ deps: { messagingForTenantSession: () => ({
    preview: async () => ({ confirmationId: "conf-1234567890123456789012345678901234567890123", draftScope: scopeFor() }),
    confirm: async () => { throw new Error("Owner approval failure must stop before provider confirm"); },
  }) } });
  await h.service.pollTenant(TENANT);
  const [pending] = await h.service.listPendingPublic({ tenantId: TENANT });
  let checks = 0;
  const ownerApproval = {
    tenantId: TENANT,
    assertCurrent: async () => {
      checks += 1;
      if (checks === 2) throw new ProviderError("SIGN_IN_REQUIRED", 401);
    },
  };
  await assert.rejects(h.service.decide({ tenantId: TENANT, queueId: pending.queueId, decision: "approve", ownerApproval }), {
    code: "SIGN_IN_REQUIRED", status: 401,
  });
  assert.equal(checks, 2);
  assert.equal(h.sendCount(), 0);
  assert.equal((await h.store.getQueue({ tenantId: TENANT, queueId: pending.queueId })).state, "pending");
});

test("a send bound to what the owner saw refuses a newer message or another scope, and stays pending", async () => {
  for (const [preview, sends] of [[{ draftScope: scopeFor(), latestMessageId: "m2" }, 0], [{ draftScope: scopeFor(), latestMessageId: "m1" }, 1]]) {
    let confirmed = 0;
    const h = harness({ deps: { messagingForTenantSession: () => ({
      preview: async () => ({ confirmationId: "conf-1234567890123456789012345678901234567890123", ...preview }),
      confirm: async () => { confirmed += 1; return { state: "verified", messageId: "sent-1" }; },
    }) } });
    await h.service.pollTenant(TENANT);
    const [pending] = await h.service.listPendingPublic({ tenantId: TENANT });
    const decide = expected => h.service.decide({ tenantId: TENANT, ownerApproval: ownerApprovalFor(TENANT), queueId: pending.queueId, decision: "edit", body: "Reviewed text.", expected });
    await assert.rejects(decide({ draftScope: "another-scope", latestMessageId: "m1" }), { code: "ULO_REPLY_TARGET_CHANGED", status: 409 });
    const bound = decide({ draftScope: scopeFor(), latestMessageId: "m1" });
    if (sends) assert.equal((await bound).state, "sent");
    else {
      await assert.rejects(bound, { code: "ULO_REPLY_TARGET_CHANGED", status: 409 });
      assert.equal((await h.store.getQueue({ tenantId: TENANT, queueId: pending.queueId })).state, "pending");
    }
    assert.equal(confirmed, sends);
  }
});

const SEND_PATHS = [
  ["signed Grok approve", { hmacAuthorized: true, decision: "approve" }],
  ["signed Grok edit", { hmacAuthorized: true, decision: "edit", body: "Edited reply." }],
  ["dashboard approve", { ownerApproval: ownerApprovalFor(TENANT), decision: "approve" }],
  ["dashboard edit", { ownerApproval: ownerApprovalFor(TENANT), decision: "edit", body: "Edited reply." }],
];

/** Each way the license's current conversation can differ from the queued one. */
const MOVED = [
  ["another lease and conversation", { leaseId: "lease-2", conversationId: "conv-2", uloUserId: "ulo-2" }],
  ["another conversation on the same lease", { conversationId: "conv-2" }],
  ["another person in the same conversation", { uloUserId: "ulo-2" }],
  ["a new lease in the same conversation", { leaseId: "lease-2" }],
];

test("no send path delivers a queued reply to a license that has moved, and the draft is retired", async () => {
  for (const [path, input] of SEND_PATHS) for (const [change, moved] of MOVED) {
    let confirmed = 0;
    const h = harness({ deps: { messagingForTenantSession: () => ({
      preview: async () => ({ confirmationId: "conf-1234567890123456789012345678901234567890123", draftScope: scopeFor(moved) }),
      confirm: async () => { confirmed += 1; return { state: "verified", messageId: "sent-1" }; },
    }) } });
    await h.service.pollTenant(TENANT);
    const [{ queueId }] = await h.service.listPendingPublic({ tenantId: TENANT });
    await assert.rejects(h.service.decide({ tenantId: TENANT, queueId, ...input }), { code: "ULO_REPLY_TARGET_CHANGED", status: 409 }, `${path}: ${change}`);
    assert.equal(confirmed, 0, `${path}: ${change}`);
    const row = await h.store.getQueue({ tenantId: TENANT, queueId });
    assert.deepEqual([row.state, row.rejectReason], ["skipped", "target_changed"], `${path}: ${change}`);
    assert.equal(h.audits.some(event => event.eventType === "ulo_reply_send_verified"), false);
    await assert.rejects(h.service.decide({ tenantId: TENANT, queueId, ...input }), { code: "ULO_REPLY_QUEUE_NOT_FOUND" });
  }
});

test("a manual Grok draft is bound to the person it was composed for", async () => {
  let moved = {}, confirmed = 0;
  const h = harness({ deps: { messagingForTenantSession: () => ({
    preview: async () => ({ confirmationId: "conf-1234567890123456789012345678901234567890123", draftScope: scopeFor(moved) }),
    confirm: async () => { confirmed += 1; return { state: "verified", messageId: "sent-1" }; },
  }) } });
  const compose = async () => (await h.service.composeManualPublic({ tenantId: TENANT, body: { licenseId: "lic-1", body: "Please update the app." } })).queueId;
  const stale = await compose();
  moved = { leaseId: "lease-2", conversationId: "conv-2", uloUserId: "ulo-2" };
  await assert.rejects(h.service.decide({ tenantId: TENANT, queueId: stale, decision: "approve", hmacAuthorized: true }), { code: "ULO_REPLY_TARGET_CHANGED" });
  assert.equal(confirmed, 0);
  moved = {};
  assert.equal((await h.service.decide({ tenantId: TENANT, queueId: await compose(), decision: "approve", hmacAuthorized: true })).state, "sent");
  assert.equal(confirmed, 1);
});

test("a queued conversation that now belongs to another lease is refused before any preview", async () => {
  const h = harness();
  await h.service.pollTenant(TENANT);
  const [{ queueId }] = await h.service.listPendingPublic({ tenantId: TENANT });
  h.store._queue.get(`${TENANT}:${queueId}`).leaseId = "lease-0";
  await assert.rejects(h.service.decide({ tenantId: TENANT, queueId, decision: "approve", hmacAuthorized: true }), { code: "ULO_REPLY_TARGET_CHANGED", status: 409 });
  assert.equal(h.previewCalls.length, 0);
  assert.equal(h.sendCount(), 0);
  assert.equal((await h.store.getQueue({ tenantId: TENANT, queueId })).state, "skipped");
});

test("an unproven recipient is refused, but does not discard the draft", async () => {
  for (const draftScope of [null, undefined, ""]) {
    const h = harness({ deps: { messagingForTenantSession: () => ({
      preview: async () => ({ confirmationId: "conf-1234567890123456789012345678901234567890123", draftScope }),
      confirm: async () => { throw new Error("must not send without a proven recipient"); },
    }) } });
    await h.service.pollTenant(TENANT);
    const [{ queueId }] = await h.service.listPendingPublic({ tenantId: TENANT });
    await assert.rejects(h.service.decide({ tenantId: TENANT, queueId, decision: "approve", hmacAuthorized: true }), { code: "ULO_REPLY_TARGET_CHANGED" });
    assert.equal((await h.store.getQueue({ tenantId: TENANT, queueId })).state, "pending");
  }
});

test("a license with no current lease is refused and keeps its draft; rejecting always works", async () => {
  const h = harness({ deps: { messagingForTenantSession: () => ({
    preview: async () => { throw new ProviderError("MESSAGING_NO_ACTIVE_LEASE", 409); },
    confirm: async () => { throw new Error("must not send"); },
  }) } });
  await h.service.pollTenant(TENANT);
  const [{ queueId }] = await h.service.listPendingPublic({ tenantId: TENANT });
  await assert.rejects(h.service.decide({ tenantId: TENANT, queueId, decision: "approve", hmacAuthorized: true }), { code: "MESSAGING_NO_ACTIVE_LEASE" });
  assert.equal((await h.store.getQueue({ tenantId: TENANT, queueId })).state, "pending");
  assert.equal((await h.service.decide({ tenantId: TENANT, queueId, decision: "reject", hmacAuthorized: true })).state, "rejected");
});

test("approve returns queue to pending when messaging fence rejects authorization", async () => {
  const h = harness();
  await h.service.pollTenant(TENANT);
  const [pending] = await h.service.listPendingPublic({ tenantId: TENANT });
  const service = createUloReplyAutomation({
    store: h.store,
    getPreferences: async () => h.preferences,
    listPollTenants: async () => [TENANT],
    liveData: {
      readUnreadMessagingConversationPage: async () => ({ candidates: [] }),
      readMessagingConversationDirectory: async () => [],
      readOwnedMessagingTarget: async () => ({
        licenseId: "lic-1", leaseId: "lease-1", conversationId: "conv-1", eligibility: { isEligible: true },
      }),
      readMessagingConversation: async () => ({
        conversation: { id: "conv-1", leaseId: "lease-1", unoUserId: "subject-1", uloUserId: "ulo-1" },
        messages: [{ id: "msg-in-1", senderUserId: "ulo-1", body: "Help?", sentAt: new Date(NOW).toISOString() }],
      }),
    },
    prepareDraft: async () => ({ draft: "Draft reply", summary: "summary", decision: { route: "ready" }, state: "ready" }),
    requireTenantSession: async () => h.session,
    authorizeAccount: () => {},
    messagingForTenantSession: () => ({
      preview: async () => ({ confirmationId: "conf-1234567890123456789012345678901234567890123", draftScope: scopeFor() }),
      confirm: async () => { throw new ProviderError("MESSAGING_AUTHORIZATION_CHANGED", 409); },
    }),
    auditLog: { record: () => {} },
    config: uloReplyGlobalConfig({ NODEHUB_ULO_REPLY_AUTOMATION: "1", NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40), NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: TENANT }),
    now: () => NOW,
  });
  await assert.rejects(
    () => service.decide({ tenantId: TENANT, ownerApproval: ownerApprovalFor(TENANT), queueId: pending.queueId, decision: "approve" }),
    { code: "MESSAGING_AUTHORIZATION_CHANGED", status: 409 },
  );
  const row = await h.store.getQueue({ tenantId: TENANT, queueId: pending.queueId });
  assert.equal(row.state, "pending");
  assert.equal(row.sentMessageId, null);
});

test("reject does not send", async () => {
  const h = harness();
  await h.service.pollTenant(TENANT);
  const [pending] = await h.service.listPendingPublic({ tenantId: TENANT });
  const result = await h.service.decide({ tenantId: TENANT, ownerApproval: ownerApprovalFor(TENANT), queueId: pending.queueId, decision: "reject" });
  assert.equal(result.state, "rejected");
  assert.equal(h.sendCount(), 0);
});

test("scheduled poll runs outside 8 and 20 CT reward hours", async () => {
  const outsideRewardHours = Date.parse("2026-09-23T20:00:00.000Z");
  assert.equal(dueCentralScheduleSlot(outsideRewardHours), null);
  const h = harness({ deps: { now: () => outsideRewardHours } });
  const result = await h.service.dispatchScheduledPoll({ scheduledTime: outsideRewardHours });
  assert.equal(result.state, "dispatched");
  assert.ok(result.slot?.uloReplyScheduleKey);
  assert.equal(result.polled, 1);
});

test("poll processes newest unread threads first even when conversation id sorts low", async () => {
  const processed = [];
  const h = harness({
    deps: {
      liveData: {
        readUnreadMessagingConversationPage: async () => ({
          candidates: [
            { conversationId: "conv-aa", licenseId: "lic-aa", unreadCount: 1, latestActivityAt: new Date(NOW).toISOString() },
            { conversationId: "conv-zz", licenseId: "lic-zz", unreadCount: 1, latestActivityAt: new Date(NOW - 1000).toISOString() },
          ],
        }),
        readOwnedMessagingTarget: async (_session, { licenseId }) => ({
          licenseId, leaseId: `lease-${licenseId}`, conversationId: licenseId === "lic-aa" ? "conv-aa" : "conv-zz", eligibility: { isEligible: true },
        }),
        readMessagingConversation: async (_session, target) => ({
          conversation: { id: target.conversationId, leaseId: target.leaseId, unoUserId: "subject-1", uloUserId: "ulo-1" },
          messages: [{ id: `msg-${target.conversationId}`, senderUserId: "ulo-1", body: "Help?", sentAt: new Date(NOW).toISOString() }],
        }),
      },
      prepareDraft: async ({ threadId }) => {
        processed.push(threadId);
        return { draft: `Reply for ${threadId}`, summary: "summary", decision: { route: "ready" }, state: "ready" };
      },
    },
  });
  const result = await h.service.pollTenant(TENANT);
  assert.equal(result.drafted, Math.min(2, ULO_REPLY_POLL_PROCESS_LIMIT));
  assert.deepEqual(processed, ["conv-aa", "conv-zz"]);
});

test("poll binds the unread candidate conversation id when loading thread context", async () => {
  const loads = [];
  const h = harness({
    deps: {
      liveData: {
        readUnreadMessagingConversationPage: async () => ({
          candidates: [{ conversationId: "conv-unread", licenseId: "lic-multi", unreadCount: 2 }],
        }),
        readMessagingConversationDirectory: async () => [],
        readOwnedMessagingTarget: async (_session, selection) => {
          loads.push(selection);
          return {
            licenseId: selection.licenseId,
            leaseId: "lease-1",
            conversationId: selection.conversationId ?? "conv-wrong",
            eligibility: { isEligible: true },
          };
        },
        readMessagingConversation: async (_session, target) => ({
          conversation: { id: target.conversationId, leaseId: target.leaseId, unoUserId: "subject-1", uloUserId: "ulo-1" },
          messages: [
            { id: "msg-1", senderUserId: "ulo-1", body: "Latest question", sentAt: new Date(NOW).toISOString() },
          ],
        }),
      },
    },
  });
  await h.service.pollTenant(TENANT);
  assert.equal(loads.length >= 1, true);
  assert.equal(loads[0].conversationId, "conv-unread");
});

test("poll skips threads whose latest message is already operator outbound", async () => {
  const h = harness({
    deps: {
      liveData: {
        readUnreadMessagingConversationPage: async () => ({
          candidates: [{ conversationId: "conv-1", licenseId: "lic-1", unreadCount: 1 }],
        }),
        readMessagingConversationDirectory: async () => [],
        readOwnedMessagingTarget: async () => ({
          licenseId: "lic-1", leaseId: "lease-1", conversationId: "conv-1", eligibility: { isEligible: true },
        }),
        readMessagingConversation: async () => ({
          conversation: { id: "conv-1", leaseId: "lease-1", unoUserId: "subject-1", uloUserId: "ulo-1" },
          messages: [
            { id: "msg-in-1", senderUserId: "ulo-1", body: "Old question", sentAt: new Date(NOW - 60_000).toISOString() },
            { id: "msg-out-1", senderUserId: "subject-1", body: "We already sent this", sentAt: new Date(NOW).toISOString() },
          ],
        }),
      },
    },
  });
  const result = await h.service.pollTenant(TENANT);
  assert.equal(result.drafted, 0);
  assert.ok(h.audits.some(event => event.eventType === "ulo_reply_message_skipped" && event.metadata?.reason === "already_answered"));
});

test("decide refuses approve when a newer outbound message superseded the inbound", async () => {
  const h = harness();
  await h.store.insertQueue({
    tenantId: TENANT,
    queueId: "q".repeat(43).slice(0, 43),
    conversationId: "conv-1",
    licenseId: "lic-1",
    leaseId: "lease-1",
    page: 1,
    inboundMessageId: "msg-in-1",
    inboundPreview: "Help?",
    draftBody: "Draft reply",
    draftSummary: null,
    rejectReason: null,
    queueOrigin: "poll",
    sendIdempotencyKey: "idem-1",
    state: "pending",
    previewConfirmationId: null,
    sentMessageId: null,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
  });
  const service = createUloReplyAutomation({
    store: h.store,
    getPreferences: async () => h.preferences,
    listPollTenants: async () => [TENANT],
    liveData: {
      readUnreadMessagingConversationPage: async () => ({ candidates: [] }),
      readMessagingConversationDirectory: async () => [],
      readOwnedMessagingTarget: async () => ({
        licenseId: "lic-1", leaseId: "lease-1", conversationId: "conv-1", eligibility: { isEligible: true },
      }),
      readMessagingConversation: async () => ({
        conversation: { id: "conv-1", leaseId: "lease-1", unoUserId: "subject-1", uloUserId: "ulo-1" },
        messages: [
          { id: "msg-in-1", senderUserId: "ulo-1", body: "Help?", sentAt: new Date(NOW - 30_000).toISOString() },
          { id: "msg-out-1", senderUserId: "subject-1", body: "Manual send", sentAt: new Date(NOW).toISOString() },
        ],
      }),
    },
    prepareDraft: async () => ({ draft: "Draft reply", summary: "summary", decision: { route: "ready" }, state: "ready" }),
    requireTenantSession: async () => h.session,
    authorizeAccount: () => {},
    messagingForTenantSession: () => ({
      preview: async () => ({ confirmationId: "conf-1234567890123456789012345678901234567890123", draftScope: scopeFor() }),
      confirm: async () => ({ state: "verified", messageId: "sent-1" }),
    }),
    auditLog: { record: () => {} },
    config: uloReplyGlobalConfig({ NODEHUB_ULO_REPLY_AUTOMATION: "1", NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40), NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: TENANT }),
    now: () => NOW,
  });
  await assert.rejects(
    () => service.decide({ tenantId: TENANT, ownerApproval: ownerApprovalFor(TENANT), queueId: "q".repeat(43).slice(0, 43), decision: "approve" }),
    (error) => error?.code === "ULO_REPLY_SUPERSEDED",
  );
  const row = await h.store.getQueue({ tenantId: TENANT, queueId: "q".repeat(43).slice(0, 43) });
  assert.equal(row.state, "skipped");
});

test("listPendingPublic includes recentMessages tail even when inboundPreview is only the latest queued inbound", async () => {
  const address = "0x" + "b".repeat(40);
  const h = harness();
  await h.store.insertQueue({
    tenantId: TENANT,
    queueId: "q".repeat(43).slice(0, 43),
    conversationId: "conv-1",
    licenseId: "lic-1",
    leaseId: "lease-1",
    page: 1,
    inboundMessageId: "msg-ping",
    inboundPreview: "Sir are you there",
    draftBody: null,
    draftSummary: "needs review",
    rejectReason: "needs_review",
    queueOrigin: "poll",
    sendIdempotencyKey: "k-ping",
  });
  const service = createUloReplyAutomation({
    store: h.store,
    getPreferences: async () => h.preferences,
    listPollTenants: async () => [],
    liveData: {
      readUnreadMessagingConversationPage: async () => ({ candidates: [] }),
      readMessagingConversationDirectory: async () => [],
      readOwnedMessagingTarget: async () => ({
        licenseId: "lic-1", leaseId: "lease-1", conversationId: "conv-1", eligibility: { isEligible: true },
      }),
      readMessagingConversation: async () => ({
        conversation: { id: "conv-1", leaseId: "lease-1", unoUserId: "subject-1", uloUserId: "ulo-1" },
        messages: [
          { id: "msg-addr", senderUserId: "ulo-1", body: address, sentAt: new Date(NOW - 120_000).toISOString() },
          { id: "msg-caption", senderUserId: "ulo-1", body: "Above is my Base USDC address", sentAt: new Date(NOW - 60_000).toISOString() },
          { id: "msg-ping", senderUserId: "ulo-1", body: "Sir are you there", sentAt: new Date(NOW).toISOString() },
        ],
      }),
    },
    prepareDraft: async () => ({ draft: "x", summary: "s", decision: { route: "ready" }, state: "ready" }),
    requireTenantSession: async () => h.session,
    authorizeAccount: () => {},
    messagingForTenantSession: () => ({ preview: async () => ({}), confirm: async () => ({ state: "verified" }) }),
    auditLog: { record: () => {} },
    config: uloReplyGlobalConfig({ NODEHUB_ULO_REPLY_AUTOMATION: "1", NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40), NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: TENANT }),
    now: () => NOW,
  });
  const pending = await service.listPendingPublic({ tenantId: TENANT });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].inboundPreview, "Sir are you there");
  assert.ok(pending[0].recentMessages.some(entry => entry.body === address && entry.direction === "inbound"));
  assert.deepEqual(
    pending[0].recentMessages.map(entry => entry.body),
    [address, "Above is my Base USDC address", "Sir are you there"],
  );
});

test("listPendingPublic dedupes conversation loads across multiple pending rows", async () => {
  let conversationLoads = 0;
  const h = harness();
  await h.store.insertQueue({
    tenantId: TENANT,
    queueId: "q".repeat(43).slice(0, 43),
    conversationId: "conv-1",
    licenseId: "lic-1",
    leaseId: "lease-1",
    page: 1,
    inboundMessageId: "msg-in-1",
    inboundPreview: "First",
    draftBody: "Draft one",
    draftSummary: "s1",
    rejectReason: null,
    queueOrigin: "poll",
    sendIdempotencyKey: "k1",
  });
  await h.store.insertQueue({
    tenantId: TENANT,
    queueId: ("r" + "q".repeat(42)).slice(0, 43),
    conversationId: "conv-1",
    licenseId: "lic-1",
    leaseId: "lease-1",
    page: 1,
    inboundMessageId: "msg-in-2",
    inboundPreview: "Second",
    draftBody: "Draft two",
    draftSummary: "s2",
    rejectReason: null,
    queueOrigin: "poll",
    sendIdempotencyKey: "k2",
  });
  const service = createUloReplyAutomation({
    store: h.store,
    getPreferences: async () => h.preferences,
    listPollTenants: async () => [],
    liveData: {
      readUnreadMessagingConversationPage: async () => ({ candidates: [] }),
      readMessagingConversationDirectory: async () => [],
      readOwnedMessagingTarget: async () => ({
        licenseId: "lic-1", leaseId: "lease-1", conversationId: "conv-1", eligibility: { isEligible: true },
      }),
      readMessagingConversation: async () => {
        conversationLoads += 1;
        return {
          conversation: { id: "conv-1", leaseId: "lease-1", unoUserId: "subject-1", uloUserId: "ulo-1" },
          messages: [
            { id: "msg-in-1", senderUserId: "ulo-1", body: "First", sentAt: new Date(NOW - 60_000).toISOString() },
            { id: "msg-in-2", senderUserId: "ulo-1", body: "Second", sentAt: new Date(NOW).toISOString() },
          ],
        };
      },
    },
    prepareDraft: async () => ({ draft: "x", summary: "s", decision: { route: "ready" }, state: "ready" }),
    requireTenantSession: async () => h.session,
    authorizeAccount: () => {},
    messagingForTenantSession: () => ({ preview: async () => ({}), confirm: async () => ({ state: "verified" }) }),
    auditLog: { record: () => {} },
    config: uloReplyGlobalConfig({ NODEHUB_ULO_REPLY_AUTOMATION: "1", NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40), NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: TENANT }),
    now: () => NOW,
  });
  const pending = await service.listPendingPublic({ tenantId: TENANT });
  assert.equal(pending.length, 2);
  assert.equal(conversationLoads, 1);
  assert.deepEqual(pending[0].recentMessages.map(entry => entry.body), ["First", "Second"]);
});

test("follow-up inbound in an answered thread queues pending after prior inbound was seen", async () => {
  const h = harness();
  await h.store.markSeen({ tenantId: TENANT, conversationId: "conv-1", inboundMessageId: "msg-in-1" });
  const service = createUloReplyAutomation({
    store: h.store,
    getPreferences: async () => h.preferences,
    listPollTenants: async () => [TENANT],
    liveData: {
      readUnreadMessagingConversationPage: async () => ({
        candidates: [{ conversationId: "conv-1", licenseId: "lic-1", unreadCount: 1 }],
      }),
      readMessagingConversationDirectory: async () => ([
        { id: "conv-1", licenseId: "lic-1", licenseAlias: "Alpha", unoUserId: "subject-1", unreadCount: 1, isArchived: false },
      ]),
      readOwnedMessagingTarget: async () => ({
        licenseId: "lic-1", leaseId: "lease-1", conversationId: "conv-1", eligibility: { isEligible: true },
      }),
      readMessagingConversation: async () => ({
        conversation: { id: "conv-1", leaseId: "lease-1", unoUserId: "subject-1", uloUserId: "ulo-1" },
        messages: [
          { id: "msg-in-1", senderUserId: "ulo-1", body: "First", sentAt: new Date(NOW - 60_000).toISOString() },
          { id: "msg-in-2", senderUserId: "ulo-1", body: "Follow-up?", sentAt: new Date(NOW).toISOString() },
        ],
      }),
    },
    prepareDraft: async () => ({ draft: "Follow-up draft", summary: "follow_up", decision: { route: "ready" }, state: "ready" }),
    requireTenantSession: async () => h.session,
    authorizeAccount: () => {},
    messagingForTenantSession: () => ({ preview: async () => ({}), confirm: async () => ({ state: "verified" }) }),
    auditLog: { record: () => {} },
    config: uloReplyGlobalConfig({ NODEHUB_ULO_REPLY_AUTOMATION: "1", NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40), NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: TENANT }),
    now: () => NOW,
  });
  const result = await service.pollTenant(TENANT);
  assert.equal(result.drafted, 1);
  const pending = await service.listPendingPublic({ tenantId: TENANT });
  assert.equal(pending[0].inboundMessageId, "msg-in-2");
  assert.equal(pending[0].inboundPreview, "Follow-up?");
});

test("uloReplyQueuePayload queues needs_review for any no-draft decision route", () => {
  assert.deepEqual(uloReplyQueuePayload({ decision: { route: "review" }, summary: "operator review" }), {
    draftBody: null,
    draftSummary: "operator review",
    rejectReason: "needs_review",
  });
  assert.deepEqual(uloReplyQueuePayload({ decision: { route: "escalation" }, summary: "escalation case" }), {
    draftBody: null,
    draftSummary: "escalation case",
    rejectReason: "needs_review",
  });
  assert.equal(uloReplyQueuePayload({ draft: "Hi there!", decision: { route: "ready" } }).rejectReason, null);
});

test("escalation routes without a draft body appear in pending with needs_review", async () => {
  const h = harness({
    deps: {
      prepareDraft: async () => ({
        draft: null,
        summary: "official support escalation",
        decision: { route: "escalation" },
        state: "hold",
      }),
    },
  });
  const result = await h.service.pollTenant(TENANT);
  assert.equal(result.drafted, 1);
  const pending = await h.service.listPendingPublic({ tenantId: TENANT });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].reason, "needs_review");
  assert.equal(pending[0].conversationId, "conv-1");
  assert.equal(pending[0].draftBody, null);
  assert.equal(pending[0].inboundPreview, "Help?");
  assert.ok(h.audits.some(event => event.eventType === "ulo_reply_draft_queued" && event.metadata?.conversationId === "conv-1"));
});

test("review routes without a draft body appear in pending with needs_review", async () => {
  const h = harness({
    deps: {
      prepareDraft: async () => ({ draft: null, summary: "operator review", decision: { route: "review" }, state: "hold" }),
    },
  });
  const result = await h.service.pollTenant(TENANT);
  assert.equal(result.drafted, 1);
  const pending = await h.service.listPendingPublic({ tenantId: TENANT });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].reason, "needs_review");
  assert.equal(pending[0].draftBody, null);
  assert.equal(pending[0].inboundPreview, "Help?");
  assert.equal(await h.store.hasSeen({ tenantId: TENANT, conversationId: "conv-1", inboundMessageId: "msg-in-1" }), true);
});

test("review routes are not marked seen when queue insert fails", async () => {
  const h = harness({
    deps: {
      prepareDraft: async () => ({ decision: { route: "review" }, state: "hold" }),
    },
  });
  const originalInsert = h.store.insertQueue.bind(h.store);
  h.store.insertQueue = async () => { throw new Error("storage down"); };
  await assert.rejects(() => h.service.pollTenant(TENANT));
  h.store.insertQueue = originalInsert;
  assert.equal(await h.store.hasSeen({ tenantId: TENANT, conversationId: "conv-1", inboundMessageId: "msg-in-1" }), false);
});

test("compose queues manual_grok pending without sending", async () => {
  let previewCalls = 0;
  const h = harness({
    deps: {
      messagingForTenantSession: () => ({
        preview: async () => { previewCalls += 1; return { confirmationId: "conf-1234567890123456789012345678901234567890123", draftScope: scopeFor() }; },
        confirm: async () => ({ state: "verified", messageId: "sent-1" }),
      }),
    },
  });
  const result = await h.service.composeManualPublic({
    tenantId: TENANT,
    body: { conversationId: "conv-1", body: "Operator draft from Grok" },
  });
  assert.equal(result.origin, ULO_REPLY_QUEUE_ORIGIN_MANUAL_GROK);
  assert.equal(previewCalls, 0);
  const pending = await h.service.listPendingPublic({ tenantId: TENANT });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].origin, ULO_REPLY_QUEUE_ORIGIN_MANUAL_GROK);
  assert.match(pending[0].draftBody, /Operator draft/);
});

test("resolve maps short license display to a conversation", async () => {
  const h = harness({
    deps: {
      liveData: {
        readUnreadMessagingConversationPage: async () => ({ candidates: [] }),
        readMessagingConversationDirectory: async () => ([
          { id: "conv-zz", licenseId: "license-zzzz-58F6", licenseAlias: "L-58F6", unoUserId: "subject-1", unreadCount: 0, isArchived: false },
        ]),
        readOwnedMessagingTarget: async () => null,
        readMessagingConversation: async () => null,
      },
    },
  });
  const match = await h.service.resolveConversationPublic({ tenantId: TENANT, query: "L-58F6" });
  assert.equal(match.conversationId, "conv-zz");
});

test("grok hmac verification", () => {
  const secret = "secret-" + "y".repeat(40);
  const timestamp = NOW;
  const rawBody = JSON.stringify({ tenantId: TENANT });
  const signature = signGrokBotRequest({ secret, timestamp, method: "POST", path: "/api/automation/ulo-reply/decide", rawBody });
  verifyGrokBotRequest({ secret, timestampHeader: String(timestamp), signatureHeader: signature, method: "POST", path: "/api/automation/ulo-reply/decide", rawBody, now: () => NOW });
  assert.throws(() => verifyGrokBotRequest({ secret, timestampHeader: String(timestamp), signatureHeader: signature, method: "POST", path: "/api/automation/ulo-reply/decide", rawBody: "{}", now: () => NOW }), { code: "ULO_REPLY_GROK_AUTH_INVALID" });
  assert.throws(() => verifyGrokBotRequest({ secret, timestampHeader: String(timestamp), signatureHeader: signature, method: "POST", path: "/api/automation/ulo-reply/decide", rawBody, now: () => NOW + 300_000 }), { code: "ULO_REPLY_GROK_AUTH_EXPIRED" });
  assert.throws(() => verifyGrokBotRequest({ secret, timestampHeader: String(timestamp), signatureHeader: signature, method: "POST", path: "/api/automation/ulo-reply/decide", rawBody, now: () => NOW + 300_001 }), { code: "ULO_REPLY_GROK_AUTH_EXPIRED" });
});

test("broadcast closes drafts: a Grok broadcast after the inbound neither supersedes a pending draft nor answers the thread", async () => {
  const broadcast = "Hey everyone, happy Monday!\n\n• App 1.3 is out\n\nThanks for keeping going!";
  const messages = [
    { id: "msg-in-1", senderUserId: "ulo-1", body: "Help?", sentAt: new Date(NOW - 60_000).toISOString() },
    // The provider may echo the broadcast with different line breaks.
    { id: "msg-bc-1", senderUserId: "subject-1", body: broadcast.replace(/\n+/g, " "), sentAt: new Date(NOW).toISOString() },
  ];
  const liveData = { readMessagingConversation: async () => ({ conversation: { id: "conv-1", leaseId: "lease-1", unoUserId: "subject-1", uloUserId: "ulo-1" }, messages }) };
  const h = harness({ deps: { liveData, listBroadcastBodies: async () => [broadcast] } });
  const queueId = "b".repeat(43);
  await h.store.insertQueue({ tenantId: TENANT, queueId, conversationId: "conv-1", licenseId: "lic-1", leaseId: "lease-1", page: 1, inboundMessageId: "msg-in-0", inboundPreview: "Earlier?", draftBody: "Draft reply", draftSummary: null, rejectReason: null, queueOrigin: "poll", sendIdempotencyKey: "idem-b" });
  h.store._queue.get(`${TENANT}:${queueId}`).inboundMessageId = "msg-in-1";
  const result = await h.service.pollTenant(TENANT);
  assert.equal((await h.store.getQueue({ tenantId: TENANT, queueId })).state, "pending");
  assert.ok(!h.audits.some(event => event.metadata?.reason === "already_answered" || event.metadata?.reason === "superseded_by_outbound"));
  assert.equal(result.skipped, 1); // the same inbound is already queued, so it is a duplicate, not answered
  const sent = await h.service.decide({ tenantId: TENANT, queueId, decision: "approve", hmacAuthorized: true });
  assert.equal(sent.state, "sent");
});

test("reopen cannot resurrect a rejected or sent ULO reply: only superseded_by_outbound returns to pending, once", async () => {
  const h = harness();
  const ids = { superseded: "s".repeat(43), rejected: "r".repeat(43) };
  for (const [name, queueId] of Object.entries(ids)) {
    await h.store.insertQueue({ tenantId: TENANT, queueId, conversationId: `conv-${name}`, licenseId: "lic-1", leaseId: "lease-1", page: 1, inboundMessageId: `in-${name}`, inboundPreview: "Help?", draftBody: "Draft", draftSummary: null, rejectReason: null, queueOrigin: "poll", sendIdempotencyKey: `idem-${name}` });
  }
  await h.store.updateQueue({ tenantId: TENANT, queueId: ids.superseded, patch: { state: "skipped", rejectReason: "superseded_by_outbound" } });
  await h.store.updateQueue({ tenantId: TENANT, queueId: ids.rejected, patch: { state: "rejected", rejectReason: "operator_rejected" } });
  assert.deepEqual(await h.service.reopenSupersededPublic({ tenantId: TENANT, queueId: ids.superseded }), { queueId: ids.superseded, state: "pending", reopened: true });
  assert.deepEqual(await h.service.reopenSupersededPublic({ tenantId: TENANT, queueId: ids.superseded }), { queueId: ids.superseded, state: "pending", reopened: false });
  await assert.rejects(() => h.service.reopenSupersededPublic({ tenantId: TENANT, queueId: ids.rejected }), { code: "ULO_REPLY_QUEUE_NOT_REOPENABLE" });
  assert.deepEqual(await h.service.queueStatusPublic({ tenantId: TENANT, queueId: ids.rejected }), { queueId: ids.rejected, state: "rejected", reason: "operator_rejected", updatedAt: new Date(NOW).toISOString() });
  assert.equal(h.audits.filter(event => event.eventType === "ulo_reply_queue_reopened").length, 1);
});

function manyThreadsHarness(count, prepareDraft, extraDeps = {}) {
  const ids = Array.from({ length: count }, (_, index) => `conv-${String(index).padStart(2, "0")}`);
  return harness({
    deps: {
      liveData: {
        readUnreadMessagingConversationPage: async () => ({
          candidates: ids.map((id, index) => ({ conversationId: id, licenseId: `lic-${id}`, unreadCount: 1, latestActivityAt: new Date(NOW - index * 1000).toISOString() })),
        }),
        readOwnedMessagingTarget: async (_session, { licenseId }) => ({
          licenseId, leaseId: `lease-${licenseId}`, conversationId: licenseId.slice(4), eligibility: { isEligible: true },
        }),
        readMessagingConversation: async (_session, target) => ({
          conversation: { id: target.conversationId, leaseId: target.leaseId, unoUserId: "subject-1", uloUserId: "ulo-1" },
          messages: [{ id: `msg-${target.conversationId}`, senderUserId: "ulo-1", body: "Help?", sentAt: new Date(NOW).toISOString() }],
        }),
      },
      prepareDraft,
      ...extraDeps,
    },
  });
}

test("threads already drafted no longer use up the poll limit (bug: eight seen unread threads hid every newer one)", async () => {
  const processed = [];
  const h = manyThreadsHarness(ULO_REPLY_POLL_PROCESS_LIMIT + 2, async ({ threadId }) => {
    processed.push(threadId);
    return { draft: `Reply for ${threadId}`, summary: "summary", decision: { route: "ready" }, state: "ready" };
  });
  for (let index = 0; index < ULO_REPLY_POLL_PROCESS_LIMIT; index += 1) {
    const id = `conv-${String(index).padStart(2, "0")}`;
    await h.store.markSeen({ tenantId: TENANT, conversationId: id, inboundMessageId: `msg-${id}` });
  }
  const result = await h.service.pollTenant(TENANT);
  assert.equal(result.drafted, 2);
  assert.deepEqual(processed, [`conv-${String(ULO_REPLY_POLL_PROCESS_LIMIT).padStart(2, "0")}`, `conv-${String(ULO_REPLY_POLL_PROCESS_LIMIT + 1).padStart(2, "0")}`]);
});

test("the poll still sends at most the limit of threads to the AI", async () => {
  let calls = 0;
  const h = manyThreadsHarness(ULO_REPLY_POLL_PROCESS_LIMIT + 5, async () => { calls += 1; return { draft: "x", summary: "s", decision: { route: "ready" }, state: "ready" }; });
  const result = await h.service.pollTenant(TENANT);
  assert.equal(calls, ULO_REPLY_POLL_PROCESS_LIMIT);
  assert.equal(result.drafted, ULO_REPLY_POLL_PROCESS_LIMIT);
});

test("one thread's failed draft skips that thread and the poll carries on (bug: one AI error ended the whole poll)", async () => {
  const h = manyThreadsHarness(3, async ({ threadId }) => {
    if (threadId === "conv-00") throw Object.assign(new Error("model said no"), { code: "AI_PROVIDER_FAILED" });
    return { draft: `Reply for ${threadId}`, summary: "summary", decision: { route: "ready" }, state: "ready" };
  });
  const result = await h.service.pollTenant(TENANT);
  assert.equal(result.state, "ok");
  assert.equal(result.drafted, 2);
  assert.equal(result.skipped, 1);
  assert.ok(h.audits.some(event => event.eventType === "ulo_reply_message_skipped" && event.metadata?.reason === "AI_PROVIDER_FAILED"));
  // The failed thread was not marked seen, so the next poll tries it again.
  assert.equal(await h.store.hasSeen({ tenantId: TENANT, conversationId: "conv-00", inboundMessageId: "msg-conv-00" }), false);
});

test("a spent AI allowance stops the tenant's poll without throwing", async () => {
  let calls = 0;
  const h = manyThreadsHarness(4, async () => { calls += 1; throw Object.assign(new Error("budget"), { code: "AI_RUN_PLATFORM_BUDGET_REACHED" }); });
  const result = await h.service.pollTenant(TENANT);
  assert.equal(calls, 1);
  assert.equal(result.state, "ok");
  assert.equal(result.stopped, "AI_RUN_PLATFORM_BUDGET_REACHED");
  assert.equal(result.drafted, 0);
});

test("a message whose AI receipt already exists is a duplicate skip and does not use up the limit", async () => {
  const processed = [];
  const h = manyThreadsHarness(ULO_REPLY_POLL_PROCESS_LIMIT + 1, async ({ threadId }) => {
    processed.push(threadId);
    if (threadId === "conv-00") throw Object.assign(new Error("again"), { code: "AI_RUN_ALREADY_RESERVED" });
    return { draft: "x", summary: "s", decision: { route: "ready" }, state: "ready" };
  });
  const result = await h.service.pollTenant(TENANT);
  assert.equal(result.drafted, ULO_REPLY_POLL_PROCESS_LIMIT);
  assert.equal(processed.length, ULO_REPLY_POLL_PROCESS_LIMIT + 1);
  assert.ok(h.audits.some(event => event.eventType === "ulo_reply_message_skipped" && event.metadata?.reason === "duplicate" && event.metadata?.conversationId === "conv-00"));
});

test("one tenant's failing poll does not skip the tenants after it (bug: one tenant's outage stopped every ULO poll)", async t => {
  const lines = [];
  t.mock.method(console, "error", line => { lines.push(JSON.parse(line)); });
  const OTHER = "acct_" + "b".repeat(32);
  const polledTenants = [];
  const h = harness({
    deps: {
      listPollTenants: async () => [OTHER, TENANT],
      requireTenantSession: async tenantId => ({ tenantId, subjectId: "subject-1", origin: "https://manage.unetworknodes.io", accessToken: "token" }),
      liveData: {
        readUnreadMessagingConversationPage: async session => {
          polledTenants.push(session.tenantId);
          if (session.tenantId === OTHER) throw Object.assign(new Error("down"), { code: "PROVIDER_HTTP_502" });
          return { candidates: [] };
        },
      },
    },
  });
  const result = await h.service.dispatchScheduledPoll({ scheduledTime: NOW });
  assert.deepEqual(polledTenants, [OTHER, TENANT]);
  assert.equal(result.polled, 1);
  assert.equal(result.failed, 1);
  assert.deepEqual(lines.filter(x => x.event === "ulo_reply_poll_tenant_failed"), [{ event: "ulo_reply_poll_tenant_failed", code: "PROVIDER_HTTP_502" }]);
});
