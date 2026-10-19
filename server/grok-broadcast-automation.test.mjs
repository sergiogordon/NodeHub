import assert from "node:assert/strict";
import test from "node:test";
import {
  createGrokBroadcastAutomation,
  createGrokPreviewPacing,
  grokBroadcastAllowed,
  grokBroadcastGlobalConfig,
  GROK_BROADCAST_AUDIENCE_CACHE_TTL_MS,
  GROK_BROADCAST_MAX_RECIPIENTS,
  GROK_OUTBOX_PREVIEW_LIMIT_PER_MINUTE,
} from "./grok-broadcast-automation.mjs";
import {
  MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS,
  MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED,
} from "./license-broadcast.mjs";
import { ProviderError } from "./provider-http.mjs";
import { createDurableLicenseMessaging } from "./durable-license-messaging.mjs";
import { createD1GrokBroadcastStore } from "./storage/d1-grok-broadcast-store.mjs";
import { createD1MessagingOutbox } from "./storage/d1-messaging-outbox.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrations } from "./storage/migration-fixtures.mjs";

const TENANT = "acct_" + "b".repeat(32);
const OTHER = "acct_" + "c".repeat(32);
const testOwnerApproval = { tenantId: TENANT, assertCurrent: async () => {} };
const NOW = Date.parse("2026-10-15T12:00:00.000Z");
const BODY = "Hey team, we're sharing a quick heads up about tonight's maintenance window. Thanks for staying with us, and reach out anytime you need a hand.";

function memoryStore() {
  const drafts = new Map();
  const recipients = new Map();
  const scans = new Map();
  const members = new Map();
  const caches = new Map();
  const scanKey = (tenantId, audience) => `${tenantId}:${audience}`;
  const draftKey = (tenantId, draftId) => `${tenantId}:${draftId}`;
  return {
    async getAudienceCache({ tenantId }) {
      return caches.get(tenantId) ?? null;
    },
    async setAudienceCache({ tenantId, sourceRowCount, boundLeasedTotal, checkedLicenses, fetchedAt, expiresAt, verificationCompleted }) {
      const row = {
        tenantId,
        sourceRowCount,
        boundLeasedTotal,
        checkedLicenses,
        fetchedAt,
        expiresAt: typeof expiresAt === "number" ? expiresAt : Date.parse(expiresAt),
        verificationCompleted: Boolean(verificationCompleted),
      };
      caches.set(tenantId, row);
      return row;
    },
    async replaceAudienceBundle({ tenantId, segments, members: memberMap }) {
      for (const [audience, segment] of Object.entries(segments ?? {})) {
        scans.set(scanKey(tenantId, audience), {
          tenantId,
          audience,
          state: "complete",
          cursorLicenseId: null,
          boundLeasedTotal: segment.boundLeasedLicenses ?? 0,
          checkedLicenses: segment.checkedLicenses ?? 0,
          eligibleRecipients: segment.eligibleRecipients ?? 0,
          eligibleUlos: segment.eligibleUlos ?? 0,
          selectedUloIds: [],
          updatedAt: new Date(NOW).toISOString(),
        });
        members.set(scanKey(tenantId, audience), memberMap[audience] ?? []);
      }
    },
    async getAudienceScan({ tenantId, audience }) {
      return scans.get(scanKey(tenantId, audience)) ?? null;
    },
    async listAudienceMembers({ tenantId, audience, limit }) {
      return (members.get(scanKey(tenantId, audience)) ?? []).slice(0, limit);
    },
    async insertDraft({ tenantId, draftId, audience, body, recipients: rows, lintIssues }) {
      const draft = {
        tenantId, draftId, audience, body, recipientCount: rows.length,
        sentCount: 0, failedCount: 0, pendingCount: rows.length, state: "pending",
        sendConfirmed: false, autoSend: false, lintIssues,
      };
      drafts.set(draftKey(tenantId, draftId), draft);
      for (const row of rows) recipients.set(`${tenantId}:${draftId}:${row.licenseId}`, { state: "pending", confirmationId: null, errorCode: null });
      return { draftId, audience, recipientCount: rows.length, state: "pending" };
    },
    async getDraft({ tenantId, draftId }) {
      const draft = drafts.get(draftKey(tenantId, draftId));
      return draft ? { ...draft, body: draft.body } : null;
    },
    async claimPendingRecipients({ tenantId, draftId, limit }) {
      const rows = [...recipients.entries()]
        .filter(([key, row]) => key.startsWith(`${tenantId}:${draftId}:`) && row.state === "pending")
        .sort(([left], [right]) => left.localeCompare(right))
        .slice(0, limit);
      return rows.map(([key, row]) => {
        row.state = "sending";
        row.errorCode = null;
        return { licenseId: key.split(":").slice(2).join(":"), confirmationId: row.confirmationId, state: row.state, errorCode: row.errorCode };
      });
    },
    async listRecipientsForReconciliation({ tenantId, draftId, limit }) {
      return [...recipients.entries()]
        .filter(([key, row]) => key.startsWith(`${tenantId}:${draftId}:`) && (row.state === "unconfirmed" || (row.state === "sending" && row.confirmationId)))
        .sort(([left], [right]) => left.localeCompare(right))
        .slice(0, limit)
        .map(([key, row]) => ({ licenseId: key.split(":").slice(2).join(":"), confirmationId: row.confirmationId, state: row.state, errorCode: row.errorCode }));
    },
    async releaseRecipientClaim({ tenantId, draftId, licenseId }) {
      const row = recipients.get(`${tenantId}:${draftId}:${licenseId}`);
      if (!row || row.state !== "sending" || row.confirmationId) return false;
      row.state = "pending";
      row.errorCode = null;
      return true;
    },
    async saveRecipientConfirmation({ tenantId, draftId, licenseId, confirmationId }) {
      const row = recipients.get(`${tenantId}:${draftId}:${licenseId}`);
      if (!row || row.state !== "sending") return null;
      if (row.confirmationId && row.confirmationId !== confirmationId) return row.confirmationId;
      row.confirmationId = confirmationId;
      return row.confirmationId;
    },
    async markRecipient({ tenantId, draftId, licenseId, state, errorCode = null, confirmationId = null }) {
      const row = recipients.get(`${tenantId}:${draftId}:${licenseId}`);
      if (!row || !["pending", "sending", "unconfirmed"].includes(row.state)) return false;
      row.state = state;
      row.errorCode = errorCode;
      if (confirmationId) row.confirmationId = confirmationId;
      const draft = drafts.get(draftKey(tenantId, draftId));
      const rows = [...recipients.entries()].filter(([key]) => key.startsWith(`${tenantId}:${draftId}:`)).map(([, item]) => item);
      draft.pendingCount = rows.filter(item => ["pending", "sending", "unconfirmed"].includes(item.state)).length;
      draft.sentCount = rows.filter(item => item.state === "sent").length;
      draft.failedCount = rows.filter(item => item.state === "failed").length;
      return true;
    },
    async setDraftState({ tenantId, draftId, state }) {
      const draft = drafts.get(draftKey(tenantId, draftId));
      if (draft) draft.state = state;
    },
    async setDraftSendConfirmed({ tenantId, draftId, autoSend }) {
      const draft = drafts.get(draftKey(tenantId, draftId));
      draft.sendConfirmed = true;
      draft.autoSend = autoSend;
    },
    async listAutoSendDrafts({ tenantId }) {
      return [...drafts.values()].filter(row => row.tenantId === tenantId && row.autoSend && row.sendConfirmed && row.state === "sending" && row.pendingCount > 0)
        .map(row => row.draftId);
    },
    async status({ tenantId, draftId }) {
      const draft = drafts.get(draftKey(tenantId, draftId));
      if (!draft) return null;
      return {
        draftId, state: draft.state, audience: draft.audience, recipientCount: draft.recipientCount,
        sent: draft.sentCount, failed: draft.failedCount, pending: draft.pendingCount,
        unconfirmed: [...recipients.entries()].filter(([key, row]) => key.startsWith(`${tenantId}:${draftId}:`) && row.state === "unconfirmed").length,
        autoSend: draft.autoSend, sendConfirmed: draft.sendConfirmed,
        updatedAt: new Date(NOW).toISOString(),
      };
    },
    _recipients: recipients,
    _caches: caches,
  };
}

function mockMassBundle(membersByAudience = {}) {
  let calls = 0;
  const defaultMembers = {
    [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS]: [{ licenseId: "lic-1" }, { licenseId: "lic-2" }],
    [MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED]: [{ licenseId: "lic-1" }],
  };
  const members = { ...defaultMembers, ...membersByAudience };
  return {
    massAudienceBundleForSession: async () => {
      calls += 1;
      const segments = Object.entries(members).map(([audienceId, rows]) => ({
        audienceId,
        boundLeasedLicenses: 10,
        checkedLicenses: rows.length,
        eligibleRecipients: rows.length,
        eligibleUlos: rows.length,
        maxRecipients: GROK_BROADCAST_MAX_RECIPIENTS,
        coverage: { state: "complete", status: "complete" },
      }));
      return {
        segments,
        members,
        sourceRowCount: 100,
        boundLeasedTotal: 10,
        checkedLicenses: 3,
        massRows: [{ licenseId: "lic-1", leaseId: "l1", uloUserId: "ulo-1", conversationId: "c1" }],
        fetchedAt: new Date(NOW).toISOString(),
      };
    },
    callCount: () => calls,
  };
}

function harness(overrides = {}) {
  const store = memoryStore();
  const session = { tenantId: TENANT, subjectId: "subject-1", origin: "https://manage.unetworknodes.io" };
  const previewCalls = [];
  let sendCount = 0;
  const mass = overrides.mass ?? mockMassBundle();
  const service = createGrokBroadcastAutomation({
    store,
    getPreferences: async () => ({ grokBroadcastEnabled: true, grokBroadcastPaused: false }),
    messagingBroadcast: mass,
    readMessagingEligibility: async () => ([{
      isEligible: true, unoUserId: session.subjectId, uloUserId: "ulo-1", conversationId: "c1",
    }]),
    messagingForTenantSession: () => ({
      preview: async (_ctx, body) => {
        previewCalls.push(body);
        if (overrides.previewError) throw overrides.previewError;
        if (overrides.preview) return overrides.preview(_ctx, body);
        return { confirmationId: "y".repeat(43) };
      },
      confirm: async (ctx, args) => {
        sendCount += 1;
        if (overrides.confirm) return overrides.confirm(ctx, args);
        return { state: "verified", messageId: `msg-${sendCount}` };
      },
    }),
    requireTenantSession: async tenantId => {
      if (tenantId !== TENANT) throw new ProviderError("GROK_BROADCAST_TENANT_FORBIDDEN", 403);
      return session;
    },
    authorizeAccount: () => {},
    config: grokBroadcastGlobalConfig({
      NODEHUB_GROK_BROADCASTS: "1",
      NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT,
      NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40),
    }),
    previewPacing: createGrokPreviewPacing({ now: () => NOW }),
    now: () => NOW,
    audienceCacheTtlMs: GROK_BROADCAST_AUDIENCE_CACHE_TTL_MS,
    ...overrides.deps,
  });
  return { service, store, session, previewCalls, sendCount: () => sendCount, mass };
}

async function durableHarness(t, { legacy = false } = {}) {
  const db = createSqliteD1();
  t.after(() => db.close());
  const migrations = readMigrations();
  const recoveryIndex = migrations.findIndex(item => item.name.endsWith("grok_broadcast_delivery_recovery.sql"));
  assert.ok(recoveryIndex >= 0);
  db.exec(migrations.slice(0, legacy ? recoveryIndex : migrations.length).map(item => item.sql).join("\n"));
  await db.prepare("INSERT INTO accounts (id, unetwork_subject, wallet_address, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'pilot', ?, ?)")
    .bind(TENANT, "subject-1", `0x${"b".repeat(40)}`, new Date(NOW).toISOString(), new Date(NOW).toISOString()).run();
  const state = {
    now: NOW, previews: 0, sends: 0, confirms: [], contacts: [], mode: "ok", readFails: false,
    session: { tenantId: TENANT, subjectId: "subject-1", origin: "https://manage.unetworknodes.io", accessToken: "synthetic-access" },
    messages: [{ id: "inbound-1", conversationId: "conversation-1", senderUserId: "ulo-1", body: "Maintenance question", sentAt: new Date(NOW - 60000).toISOString(), readAt: null }],
  };
  const store = () => createD1GrokBroadcastStore({ db, now: () => state.now });
  const outbox = () => createD1MessagingOutbox({ db, storageKey: "ab".repeat(32), now: () => state.now });
  const tenantSessions = {
    requireTenantSession: async () => state.session,
    assertCurrentTenantSession: (_tenantId, session) => assert.equal(session, state.session),
    tenantConfirmationSessionKey: () => "cd".repeat(32),
  };
  const service = (overrides = {}) => createGrokBroadcastAutomation({
    store: store(),
    getPreferences: async () => ({ grokBroadcastEnabled: true, grokBroadcastPaused: false }),
    messagingBroadcast: mockMassBundle({ [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS]: [{ licenseId: "lic-1" }] }),
    messagingForTenantSession: (_session, sessions) => {
      const messaging = createDurableLicenseMessaging({
        sessions, outbox: outbox(), now: () => state.now,
        readOwnedMessagingTarget: async () => ({
          licenseId: "lic-1", page: 1, alias: "Synthetic device", leaseId: "lease-1", conversationId: "conversation-1",
          eligibility: { isEligible: true, unoOptedIn: true, uloOptedIn: true, uloUserId: "ulo-1" },
        }),
        readMessagingConversation: async () => {
          if (state.readFails) throw new ProviderError("PROVIDER_NETWORK_ERROR", 502);
          return {
            conversation: { id: "conversation-1", licenseId: "lic-1", leaseId: "lease-1", unoUserId: "subject-1", uloUserId: "ulo-1", createdAt: new Date(NOW - 3600000).toISOString(), updatedAt: new Date(state.now).toISOString() },
            userRole: "uno", myOptIn: true, theirOptIn: true, isArchived: false, hasMore: false, messages: structuredClone(state.messages),
          };
        },
        request: async (path, options) => {
          assert.equal(path, "/functions/v1/messaging_send_message");
          assert.equal(options.method, "POST");
          const saved = await db.prepare("SELECT confirmation_id FROM grok_broadcast_recipients WHERE license_id = 'lic-1'").first();
          assert.ok(saved.confirmation_id, "the canonical confirmation must be durable before any provider POST");
          state.sends += 1;
          if (state.beforeSend) await state.beforeSend();
          const message = { id: `sent-${state.sends}`, conversationId: "conversation-1", senderUserId: "subject-1", body: options.body.body, sentAt: new Date(state.now).toISOString(), readAt: null };
          if (state.mode !== "no-change") state.messages.push(message);
          if (state.mode === "read-failure") state.readFails = true;
          if (state.mode === "lost-response") throw new Error("Synthetic response loss after commit");
          return { message };
        },
      });
      return {
        preview: async (...args) => { state.previews += 1; return messaging.preview(...args); },
        confirm: async (context, args) => { state.confirms.push(args.confirmationId); return messaging.confirm(context, args); },
      };
    },
    tenantSessions,
    requireTenantSession: async () => state.session,
    authorizeAccount: () => {},
    onRecipientDispatched: async (session, { licenseId }) => state.contacts.push({ tenantId: session.tenantId, licenseId }),
    config: grokBroadcastGlobalConfig({ NODEHUB_GROK_BROADCASTS: "1", NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT }),
    now: () => state.now,
    ...overrides,
  });
  const createDraft = () => service().createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  return { db, state, store, outbox, service, createDraft, remainingMigrationSql: migrations.slice(recoveryIndex).map(item => item.sql).join("\n") };
}

test("contract exposes scaled recipient ceiling", () => {
  assert.equal(GROK_BROADCAST_MAX_RECIPIENTS, 5000);
  assert.equal(GROK_OUTBOX_PREVIEW_LIMIT_PER_MINUTE, 15);
});

test("a signed one-off can pass a paused tenant while the cron stays closed", async () => {
  const config = grokBroadcastGlobalConfig({ NODEHUB_GROK_BROADCASTS: "1", NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT });
  const paused = { grokBroadcastEnabled: true, grokBroadcastPaused: true };
  assert.equal(grokBroadcastAllowed(config, paused), false);
  assert.equal(grokBroadcastAllowed(config, paused, { ignorePause: true }), true);
  let sessions = 0;
  const { service } = harness({
    deps: {
      getPreferences: async () => paused,
      requireTenantSession: async () => { sessions += 1; return { tenantId: TENANT, subjectId: "subject-1", origin: "https://manage.unetworknodes.io" }; },
    },
  });
  await assert.rejects(service.listAudiences({ tenantId: TENANT }), { code: "GROK_BROADCAST_DISABLED", status: 503 });
  const listed = await service.listAudiences({ tenantId: TENANT, hmacAuthorized: true });
  assert.ok(listed.segments.length > 0);
  const approved = "Hey everyone, we're sending a note to the whole fleet. Hope everyone has a blessed week!";
  const draft = await service.createDraft({
    tenantId: TENANT,
    audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS,
    body: approved,
    hmacAuthorized: true,
  });
  assert.equal(draft.lint.ok, true);
  assert.deepEqual(draft.lint.issues, []);
  const cron = await service.dispatchScheduledWork();
  assert.equal(cron.sendBatches, 0);
  assert.equal(sessions, 2);
});

test("listAudiences loads complete mass audience immediately", async () => {
  const { service, mass } = harness();
  const listed = await service.listAudiences({ tenantId: TENANT });
  assert.equal(listed.segments[0].coverage.status, "complete");
  assert.equal(listed.segments[0].eligibleRecipients, 2);
  assert.equal(mass.callCount(), 1);
  const cached = await service.listAudiences({ tenantId: TENANT });
  assert.equal(cached.segments[0].eligibleRecipients, 2);
  assert.equal(mass.callCount(), 1);
});

test("createDraft loads mass audience when cache is cold", async () => {
  const { service, mass } = harness();
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  assert.equal(draft.recipientCount, 2);
  assert.equal(mass.callCount(), 1);
});

test("manual send requires owner approval before previewing or confirming", async () => {
  const { service, store, sendCount, previewCalls } = harness();
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  await assert.rejects(service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true }), {
    code: "GROK_BROADCAST_OWNER_APPROVAL_REQUIRED", status: 403,
  });
  assert.equal(previewCalls.length, 0);
  assert.equal(sendCount(), 0);
  assert.equal((await store.getDraft({ tenantId: TENANT, draftId: draft.draftId })).sendConfirmed, false);
});

test("expired owner session after preview cannot persist send authorization or reach provider confirm", async () => {
  const { service, store, sendCount, previewCalls } = harness();
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  let checks = 0;
  const ownerApproval = {
    tenantId: TENANT,
    assertCurrent: async () => {
      checks += 1;
      if (checks === 2) throw new ProviderError("SIGN_IN_REQUIRED", 401);
    },
  };
  await assert.rejects(service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval }), {
    code: "SIGN_IN_REQUIRED", status: 401,
  });
  assert.equal(previewCalls.length, 1);
  assert.equal(sendCount(), 0);
  assert.equal((await store.getDraft({ tenantId: TENANT, draftId: draft.draftId })).sendConfirmed, false);
});

test("send confirms auto-continue and cron finishes pending recipients", async () => {
  let clock = NOW;
  const previewPacing = createGrokPreviewPacing({ limitPerMinute: 1, now: () => clock });
  const { service } = harness({ deps: { previewPacing, now: () => clock } });
  await service.listAudiences({ tenantId: TENANT });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  const first = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(first.sent, 1);
  assert.equal(first.pending, 1);
  assert.equal(first.nextAllowedAt, new Date(NOW + 60000).toISOString());
  clock = NOW + 61000;
  const cron = await service.dispatchScheduledWork({ scheduledTime: clock });
  assert.equal(cron.audiencePages, 0);
  assert.equal(cron.sendBatches, 1);
  const status = await service.draftStatus({ tenantId: TENANT, draftId: draft.draftId });
  assert.equal(status.pending, 0);
  assert.equal(status.sent, 2);
});

test("rate limited preview leaves recipient pending", async () => {
  const { service, store } = harness({ previewError: new ProviderError("MESSAGING_RATE_LIMITED", 429) });
  await service.listAudiences({ tenantId: TENANT });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  const result = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(result.sent, 0);
  assert.equal(result.pending, 2);
  assert.equal(store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`).state, "pending");
});

test("uncertain recipient reuses its confirmation and records dispatch once after a successful state transition", async () => {
  const callbackCalls = [];
  const confirmationIds = [];
  let firstConfirm = true;
  const { service, store, session, previewCalls } = harness({
    mass: mockMassBundle({ [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS]: [{ licenseId: "lic-1" }] }),
    confirm: async (_ctx, { confirmationId }) => {
      confirmationIds.push(confirmationId);
      if (firstConfirm) {
        firstConfirm = false;
        throw new ProviderError("MESSAGING_SEND_UNCONFIRMED", 503);
      }
      return { state: "verified", messageId: "msg-recovered" };
    },
    deps: {
      onRecipientDispatched: async (actualSession, { licenseId }) => callbackCalls.push({ session: actualSession, licenseId }),
    },
  });
  await service.listAudiences({ tenantId: TENANT });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  const first = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(first.sent, 0);
  assert.equal(first.pending, 1);
  assert.equal(first.unconfirmed, 1);
  assert.deepEqual(callbackCalls, []);
  const savedConfirmationId = store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`).confirmationId;
  assert.equal(savedConfirmationId?.length, 43);

  const recovered = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(recovered.sent, 1);
  assert.equal(recovered.pending, 0);
  assert.deepEqual(confirmationIds, [savedConfirmationId, savedConfirmationId]);
  assert.equal(previewCalls.length, 1, "recovery must not create a second provider confirmation");
  assert.deepEqual(callbackCalls, [{ session, licenseId: "lic-1" }]);

  await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.deepEqual(callbackCalls, [{ session, licenseId: "lic-1" }], "an already-sent recipient must not record contact again");
});

test("cron reconciles a saved confirmation even when the preview budget is exhausted", async () => {
  let first = true;
  const contacts = [];
  const { service, previewCalls, sendCount } = harness({
    mass: mockMassBundle({ [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS]: [{ licenseId: "lic-1" }] }),
    confirm: async () => {
      if (first) { first = false; return { state: "unconfirmed" }; }
      return { state: "verified", messageId: "message-1" };
    },
    deps: {
      previewPacing: createGrokPreviewPacing({ limitPerMinute: 1, now: () => NOW }),
      onRecipientDispatched: async (_session, { licenseId }) => contacts.push(licenseId),
    },
  });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  assert.equal((await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval })).unconfirmed, 1);
  const cron = await service.dispatchScheduledWork();
  assert.equal(cron.sendBatches, 1);
  const status = await service.draftStatus({ tenantId: TENANT, draftId: draft.draftId });
  assert.equal(status.sent, 1);
  assert.equal(status.pending, 0);
  assert.equal(previewCalls.length, 1);
  assert.equal(sendCount(), 2, "reconciliation confirms the same id without creating another preview");
  assert.deepEqual(contacts, ["lic-1"]);
});

test("unknown confirmations remain uncertain and never create a replacement preview", async () => {
  const confirmations = [];
  const contacts = [];
  const { service, store, previewCalls } = harness({
    mass: mockMassBundle({ [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS]: [{ licenseId: "lic-1" }] }),
    confirm: async (_ctx, { confirmationId }) => {
      confirmations.push(confirmationId);
      throw new ProviderError("MESSAGING_CONFIRMATION_INVALID", 409);
    },
    deps: { onRecipientDispatched: async () => contacts.push("contact") },
  });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  await service.dispatchScheduledWork();
  await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  const row = store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`);
  assert.equal(row.state, "unconfirmed");
  assert.equal(row.errorCode, "MESSAGING_CONFIRMATION_INVALID");
  assert.deepEqual(confirmations, Array(3).fill(row.confirmationId));
  assert.equal(previewCalls.length, 1);
  assert.deepEqual(contacts, []);
});

test("a full batch of uncertain confirmations cannot starve an untouched recipient", async () => {
  const contacts = [];
  const { service, previewCalls } = harness({
    mass: mockMassBundle({ [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS]: Array.from({ length: 5 }, (_, index) => ({ licenseId: `lic-${index + 1}` })) }),
    preview: async (_ctx, { licenseId }) => ({ confirmationId: licenseId.at(-1).repeat(43) }),
    confirm: async (_ctx, { confirmationId }) => confirmationId === "5".repeat(43)
      ? { state: "verified", messageId: "message-5" } : { state: "unconfirmed" },
    deps: { onRecipientDispatched: async (_session, { licenseId }) => contacts.push(licenseId) },
  });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  const first = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(first.unconfirmed, 4);
  assert.equal(first.pending, 5);
  await service.dispatchScheduledWork();
  const status = await service.draftStatus({ tenantId: TENANT, draftId: draft.draftId });
  assert.equal(status.sent, 1);
  assert.equal(status.unconfirmed, 4);
  assert.equal(status.pending, 4);
  assert.deepEqual(contacts, ["lic-5"]);
  assert.equal(previewCalls.length, 5);
});

test("durable Grok delivery reconciles response loss and unknown outcomes across service restarts without another POST", async t => {
  for (const mode of ["lost-response", "read-failure", "no-change"]) {
    await t.test(mode, async t => {
      const h = await durableHarness(t);
      h.state.mode = mode;
      const draft = await h.createDraft();
      const first = await h.service().sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
      assert.equal(first.sent, mode === "lost-response" ? 1 : 0);
      assert.equal(h.state.sends, 1);
      const canonical = h.state.confirms[0];
      h.state.readFails = false;
      h.state.session = { ...h.state.session };
      await h.service().dispatchScheduledWork();
      let status = await h.store().status({ tenantId: TENANT, draftId: draft.draftId });
      assert.equal(status.sent, mode === "no-change" ? 0 : 1);
      if (mode === "no-change") {
        assert.equal(status.unconfirmed, 1);
        assert.deepEqual(h.state.contacts, []);
        const savedDraft = await h.store().getDraft({ tenantId: TENANT, draftId: draft.draftId });
        h.state.messages.push({ id: "delayed-commit", conversationId: "conversation-1", senderUserId: "subject-1", body: savedDraft.body, sentAt: new Date(h.state.now).toISOString(), readAt: null });
        await h.service().dispatchScheduledWork();
        status = await h.store().status({ tenantId: TENANT, draftId: draft.draftId });
      }
      assert.equal(status.sent, 1);
      assert.equal(status.pending, 0);
      assert.equal(h.state.previews, 1);
      assert.equal(h.state.sends, 1);
      assert.ok(h.state.confirms.every(id => id === canonical));
      assert.deepEqual(h.state.contacts, [{ tenantId: TENANT, licenseId: "lic-1" }]);
      await h.service().sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
      assert.equal(h.state.contacts.length, 1);
      assert.equal((await h.db.prepare("SELECT COUNT(*) AS count FROM messaging_outbox").first()).count, 1);
    });
  }
});

test("a durable verified receipt repairs a crashed recipient update without replaying the provider POST", async t => {
  const h = await durableHarness(t);
  const draft = await h.createDraft();
  const store = h.store();
  let interrupt = true;
  const interrupted = {
    ...store,
    markRecipient: async args => {
      if (args.state === "sent" && interrupt) { interrupt = false; throw new Error("Synthetic crash before recipient commit"); }
      return store.markRecipient(args);
    },
  };
  await assert.rejects(h.service({ store: interrupted }).sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval }), /Synthetic crash/);
  assert.equal((await h.db.prepare("SELECT state FROM messaging_outbox").first()).state, "verified");
  assert.equal((await h.db.prepare("SELECT state FROM grok_broadcast_recipients").first()).state, "sending");
  assert.equal(h.state.sends, 1);
  assert.deepEqual(h.state.contacts, []);
  await h.service().dispatchScheduledWork();
  const status = await h.store().status({ tenantId: TENANT, draftId: draft.draftId });
  assert.equal(status.sent, 1);
  assert.equal(status.pending, 0);
  assert.equal(h.state.previews, 1);
  assert.equal(h.state.sends, 1);
  assert.equal(new Set(h.state.confirms).size, 1);
  assert.equal(h.state.contacts.length, 1);
});

test("a lost preview acknowledgement cannot authorize cron sends or create a replacement provider confirmation", async t => {
  for (const delay of [0, 360001]) {
    await t.test(delay === 0 ? "still fresh" : "stale recovery", async t => {
      const h = await durableHarness(t);
      const draft = await h.createDraft();
      const store = h.store();
      const interrupted = {
        ...store,
        saveRecipientConfirmation: async args => {
          await store.saveRecipientConfirmation(args);
          throw new Error("Synthetic acknowledgement loss after confirmation commit");
        },
      };
      const first = await h.service({ store: interrupted }).sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
      assert.equal(first.pending, 1);
      assert.equal(first.failed, 0);
      assert.equal(h.state.sends, 0);
      const canonical = (await h.db.prepare("SELECT confirmation_id FROM grok_broadcast_recipients").first()).confirmation_id;
      assert.equal(canonical.length, 43);
      h.state.now += delay;
      await h.service().dispatchScheduledWork();
      await h.service().dispatchScheduledWork();
      let status = await h.store().status({ tenantId: TENANT, draftId: draft.draftId });
      assert.equal(status.sent, 0, "cron cannot continue a send whose owner check did not reach the provider boundary");
      assert.equal(h.state.sends, 0);
      assert.equal(h.state.contacts.length, 0);
      assert.equal((await h.store().getDraft({ tenantId: TENANT, draftId: draft.draftId })).sendConfirmed, false);
      if (delay > 0) {
        await h.service().sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
        status = await h.store().status({ tenantId: TENANT, draftId: draft.draftId });
        assert.equal(status.sent, 0, "an expired/ambiguous provider confirmation remains unconfirmed");
        assert.equal(status.unconfirmed, 1);
        assert.equal(h.state.sends, 0);
        assert.equal(h.state.contacts.length, 0);
      }
      assert.equal(h.state.previews, 1);
      assert.ok(h.state.confirms.every(id => id === canonical), "retry never creates a new provider confirmation");
    });
  }
});

test("a stale claim with no saved confirmation can recover because no provider POST was authorized", async t => {
  const h = await durableHarness(t);
  const draft = await h.createDraft();
  await h.store().setDraftSendConfirmed({ tenantId: TENANT, draftId: draft.draftId, autoSend: true });
  await h.store().claimPendingRecipients({ tenantId: TENANT, draftId: draft.draftId, limit: 1 });
  await h.service().dispatchScheduledWork();
  assert.equal(h.state.previews, 0, "an active claimant keeps its work until the stale threshold");
  h.state.now += 300001;
  await h.service().dispatchScheduledWork();
  const status = await h.store().status({ tenantId: TENANT, draftId: draft.draftId });
  assert.equal(status.sent, 1);
  assert.equal(status.pending, 0);
  assert.equal(h.state.previews, 1);
  assert.equal(h.state.sends, 1);
  assert.equal(h.state.contacts.length, 1);
});

test("concurrent manual and cron services use one durable claim, one POST and one successful contact callback", async t => {
  const h = await durableHarness(t);
  const draft = await h.createDraft();
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const released = new Promise(resolve => { release = resolve; });
  h.state.beforeSend = async () => { enter(); await released; };
  const first = h.service().sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  await entered;
  try {
    await h.service().dispatchScheduledWork();
    assert.equal(h.state.sends, 1);
    assert.equal(h.state.previews, 1);
    assert.deepEqual(h.state.contacts, []);
  } finally {
    release();
  }
  assert.equal((await first).sent, 1);
  await h.service().dispatchScheduledWork();
  assert.equal(h.state.sends, 1);
  assert.equal(h.state.previews, 1);
  assert.equal(h.state.contacts.length, 1);
  assert.equal((await h.store().status({ tenantId: TENANT, draftId: draft.draftId })).pending, 0);
});

test("simultaneous manual approvals and cron recover an interrupted atomic approval without reopening the draft", async t => {
  const h = await durableHarness(t);
  const draft = await h.createDraft();
  const store = h.store();
  const interrupted = {
    ...store,
    setDraftState: async () => { throw new Error("Synthetic crash after atomic approval"); },
  };
  await assert.rejects(h.service({ store: interrupted }).sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval }), /Synthetic crash/);
  const approved = await h.store().getDraft({ tenantId: TENANT, draftId: draft.draftId });
  assert.deepEqual([approved.state, approved.sendConfirmed, approved.autoSend], ["pending", false, false]);
  assert.equal(h.state.sends, 0);
  await Promise.all([
    h.service().sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval }),
    h.service().sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval }),
    h.service().dispatchScheduledWork(),
  ]);
  const status = await h.store().status({ tenantId: TENANT, draftId: draft.draftId });
  assert.deepEqual([status.state, status.sent, status.failed, status.pending, status.autoSend], ["completed", 1, 0, 0, false]);
  assert.equal(h.state.previews, 1);
  assert.equal(h.state.sends, 1);
  assert.equal(h.state.contacts.length, 1);
});

test("concurrent recovery of one verified outbox receipt commits one recipient and contact callback", async t => {
  const h = await durableHarness(t);
  const draft = await h.createDraft();
  const store = h.store();
  const interrupted = {
    ...store,
    markRecipient: async args => {
      if (args.state === "sent") throw new Error("Synthetic crash before recipient commit");
      return store.markRecipient(args);
    },
  };
  await assert.rejects(h.service({ store: interrupted }).sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval }), /Synthetic crash/);
  assert.equal((await h.db.prepare("SELECT state FROM messaging_outbox").first()).state, "verified");
  await Promise.all([
    h.service().sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval }),
    h.service().sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval }),
    h.service().dispatchScheduledWork(),
  ]);
  const status = await h.store().status({ tenantId: TENANT, draftId: draft.draftId });
  assert.deepEqual([status.state, status.sent, status.failed, status.pending, status.autoSend], ["completed", 1, 0, 0, false]);
  assert.equal(h.state.previews, 1);
  assert.equal(h.state.sends, 1);
  assert.equal(new Set(h.state.confirms).size, 1);
  assert.equal(h.state.contacts.length, 1);
});

test("a crash after the durable dispatch claim never authorizes a replacement POST", async t => {
  const h = await durableHarness(t);
  const draft = await h.createDraft();
  const firstService = h.service({ messagingForTenantSession: (_session, sessions) => {
    const outbox = h.outbox();
    const messaging = createDurableLicenseMessaging({
      sessions, outbox, now: () => h.state.now,
      readOwnedMessagingTarget: async () => ({ licenseId: "lic-1", page: 1, leaseId: "lease-1", conversationId: "conversation-1", eligibility: { isEligible: true, unoOptedIn: true, uloOptedIn: true, uloUserId: "ulo-1" } }),
      readMessagingConversation: async () => ({ conversation: { id: "conversation-1", licenseId: "lic-1", leaseId: "lease-1", unoUserId: "subject-1", uloUserId: "ulo-1", createdAt: new Date(NOW - 3600000).toISOString(), updatedAt: new Date(NOW).toISOString() }, userRole: "uno", myOptIn: true, theirOptIn: true, isArchived: false, hasMore: false, messages: structuredClone(h.state.messages) }),
      request: async () => { throw new Error("provider boundary must not be reached"); },
    });
    return {
      preview: async (...args) => { h.state.previews += 1; return messaging.preview(...args); },
      confirm: async (ctx, { confirmationId }) => {
        h.state.confirms.push(confirmationId);
        const record = await outbox.load(confirmationId, h.state.session, sessions.confirmationSessionKey(ctx, h.state.session));
        await outbox.transition(record, "dispatching");
        throw new Error("Synthetic isolate loss after durable dispatch claim");
      },
    };
  } });
  assert.equal((await firstService.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval })).unconfirmed, 1);
  await h.service().dispatchScheduledWork();
  h.state.now += 300001;
  await h.service().dispatchScheduledWork();
  const status = await h.store().status({ tenantId: TENANT, draftId: draft.draftId });
  assert.equal(status.pending, 1);
  assert.equal(status.unconfirmed, 1);
  assert.equal(h.state.sends, 0);
  assert.equal(h.state.previews, 1);
  assert.equal(new Set(h.state.confirms).size, 1);
  assert.deepEqual(h.state.contacts, []);
});

test("migrated legacy uncertainty remains visible and cannot preview, confirm or resend", async t => {
  const h = await durableHarness(t, { legacy: true });
  const draftId = "q".repeat(43);
  const at = new Date(NOW).toISOString();
  await h.db.prepare("INSERT INTO grok_broadcast_drafts (tenant_id, draft_id, audience, body, body_hash, recipient_count, sent_count, failed_count, pending_count, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 3, 1, 1, 1, 'sending', ?, ?)")
    .bind(TENANT, draftId, MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, BODY, "legacy-body-hash", at, at).run();
  for (const [licenseId, state, messageId, errorCode] of [["lic-1", "pending", null, null], ["lic-2", "sent", "legacy-receipt", null], ["lic-3", "failed", null, "LEGACY_PREVIEW_FAILED"]]) {
    await h.db.prepare("INSERT INTO grok_broadcast_recipients (tenant_id, draft_id, license_id, state, message_id, error_code, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(TENANT, draftId, licenseId, state, messageId, errorCode, at).run();
  }
  h.db.exec(h.remainingMigrationSql);
  const status = await h.service().draftStatus({ tenantId: TENANT, draftId });
  assert.deepEqual({ sent: status.sent, failed: status.failed, pending: status.pending, unconfirmed: status.unconfirmed }, { sent: 1, failed: 1, pending: 1, unconfirmed: 0 });
  const rows = (await h.db.prepare("SELECT license_id, state, confirmation_id, message_id, error_code FROM grok_broadcast_recipients ORDER BY license_id").all()).results.map(row => ({ ...row }));
  assert.deepEqual(rows, [
    { license_id: "lic-1", state: "pending", confirmation_id: null, message_id: null, error_code: null },
    { license_id: "lic-2", state: "sent", confirmation_id: null, message_id: "legacy-receipt", error_code: null },
    { license_id: "lic-3", state: "failed", confirmation_id: null, message_id: null, error_code: "LEGACY_PREVIEW_FAILED" },
  ]);
  assert.equal(h.state.previews, 0);
  assert.deepEqual(h.state.confirms, []);
  assert.equal(h.state.sends, 0);
  assert.deepEqual(h.state.contacts, []);
});

test("listAudiences and createDraft use tenant session without cookie context", async () => {
  const tenantSession = { tenantId: TENANT, subjectId: "subject-1", origin: "https://manage.unetworknodes.io" };
  const mass = mockMassBundle();
  const observedSessions = [];
  const messagingBroadcast = {
    massAudienceBundleForSession: async session => {
      observedSessions.push(session);
      return mass.massAudienceBundleForSession(session);
    },
  };
  const service = createGrokBroadcastAutomation({
    store: memoryStore(),
    getPreferences: async () => ({ grokBroadcastEnabled: true, grokBroadcastPaused: false }),
    messagingBroadcast,
    messagingForTenantSession: () => ({
      preview: async () => ({ confirmationId: "conf-" + "z".repeat(39) }),
      confirm: async () => ({ state: "verified", messageId: "msg-1" }),
    }),
    requireTenantSession: async () => tenantSession,
    authorizeAccount: () => {},
    config: grokBroadcastGlobalConfig({
      NODEHUB_GROK_BROADCASTS: "1",
      NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT,
      NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40),
    }),
    now: () => NOW,
  });
  let listed;
  do { listed = await service.listAudiences({ tenantId: TENANT }); } while (listed.segments[0].coverage.status !== "complete");
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  assert.equal(draft.recipientCount, 2);
  assert.deepEqual(observedSessions, [tenantSession]);
});

test("wrong tenant is forbidden", async () => {
  const { service } = harness();
  await assert.rejects(() => service.listAudiences({ tenantId: OTHER }), { code: "GROK_BROADCAST_TENANT_FORBIDDEN" });
});

test("global and tenant gates", () => {
  const config = grokBroadcastGlobalConfig({ NODEHUB_GROK_BROADCASTS: "1", NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT });
  assert.equal(grokBroadcastAllowed(config, { grokBroadcastEnabled: true, grokBroadcastPaused: false }), true);
});

test("bound segment uses bound audience members", async () => {
  const { service } = harness();
  await service.listAudiences({ tenantId: TENANT });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED, body: BODY });
  assert.equal(draft.recipientCount, 1);
});
