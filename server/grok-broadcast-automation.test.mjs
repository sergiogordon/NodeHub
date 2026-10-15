import assert from "node:assert/strict";
import test from "node:test";
import {
  createGrokBroadcastAutomation,
  grokBroadcastAllowed,
  grokBroadcastGlobalConfig,
} from "./grok-broadcast-automation.mjs";
import { MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS } from "./license-broadcast.mjs";
import { ProviderError } from "./provider-http.mjs";

const TENANT = "acct_" + "b".repeat(32);
const OTHER = "acct_" + "c".repeat(32);
const NOW = Date.parse("2026-10-15T12:00:00.000Z");
const BODY = "Hey team, we're sharing a quick heads up about tonight's maintenance window. Thanks for staying with us, and reach out anytime you need a hand.";

function memoryStore() {
  const drafts = new Map();
  const recipients = new Map();
  const key = (tenantId, draftId) => `${tenantId}:${draftId}`;
  return {
    async insertDraft({ tenantId, draftId, audience, body, recipients: rows, lintIssues }) {
      const dup = [...drafts.values()].some(row => row.tenantId === tenantId && row.audience === audience && row.body === body && ["pending", "sending"].includes(row.state));
      if (dup) throw Object.assign(new Error("dup"), { code: "GROK_BROADCAST_DUPLICATE_DRAFT" });
      const draft = {
        tenantId, draftId, audience, body, recipientCount: rows.length,
        sentCount: 0, failedCount: 0, pendingCount: rows.length, state: "pending", lintIssues,
      };
      drafts.set(key(tenantId, draftId), draft);
      for (const row of rows) {
        recipients.set(`${tenantId}:${draftId}:${row.licenseId}`, { state: "pending" });
      }
      return { draftId, audience, recipientCount: rows.length, state: "pending" };
    },
    async getDraft({ tenantId, draftId }) {
      const draft = drafts.get(key(tenantId, draftId));
      if (!draft) return null;
      return { ...draft, body: draft.body };
    },
    async listPendingRecipients({ tenantId, draftId, limit }) {
      return [...recipients.entries()]
        .filter(([k, row]) => k.startsWith(`${tenantId}:${draftId}:`) && row.state === "pending")
        .map(([k]) => k.split(":").slice(2).join(":"))
        .slice(0, limit);
    },
    async claimPendingRecipients({ tenantId, draftId, limit }) {
      const rows = [...recipients.entries()]
        .filter(([key, row]) => key.startsWith(`${tenantId}:${draftId}:`) && row.state === "pending")
        .slice(0, limit);
      for (const [key, row] of rows) { row.state = "sending"; row.updatedAt = new Date(NOW).toISOString(); }
      return rows.map(([key, row]) => ({ licenseId: key.split(":").slice(2).join(":"), confirmationId: row.confirmationId ?? null, state: row.state }));
    },
    async listRecipientsForReconciliation({ tenantId, draftId, limit, staleBefore }) {
      return [...recipients.entries()]
        .filter(([key, row]) => key.startsWith(`${tenantId}:${draftId}:`)
          && (row.state === "unconfirmed" || (row.state === "sending" && (row.confirmationId || Date.parse(row.updatedAt) <= staleBefore))))
        .slice(0, limit)
        .map(([key, row]) => ({ licenseId: key.split(":").slice(2).join(":"), confirmationId: row.confirmationId ?? null, state: row.state, errorCode: row.errorCode ?? null }));
    },
    async saveRecipientConfirmation({ tenantId, draftId, licenseId, confirmationId }) {
      const row = recipients.get(`${tenantId}:${draftId}:${licenseId}`);
      if (!row || row.state !== "sending") return null;
      row.confirmationId ??= confirmationId;
      return row.confirmationId;
    },
    async markRecipient({ tenantId, draftId, licenseId, state, messageId = null, errorCode = null, confirmationId = null }) {
      const row = recipients.get(`${tenantId}:${draftId}:${licenseId}`);
      if (!row || !["pending", "sending", "unconfirmed"].includes(row.state)) return false;
      row.state = state;
      row.confirmationId ??= confirmationId;
      row.messageId = messageId;
      row.errorCode = errorCode;
      row.updatedAt = new Date(NOW).toISOString();
      const draft = drafts.get(key(tenantId, draftId));
      const all = [...recipients.entries()].filter(([recipientKey]) => recipientKey.startsWith(`${tenantId}:${draftId}:`)).map(([, value]) => value);
      draft.sentCount = all.filter(value => value.state === "sent").length;
      draft.failedCount = all.filter(value => value.state === "failed").length;
      draft.pendingCount = all.filter(value => ["pending", "sending", "unconfirmed"].includes(value.state)).length;
      return true;
    },
    async setDraftState({ tenantId, draftId, state }) {
      const draft = drafts.get(key(tenantId, draftId));
      if (draft) draft.state = state;
    },
    async status({ tenantId, draftId }) {
      const draft = drafts.get(key(tenantId, draftId));
      if (!draft) return null;
      const all = [...recipients.entries()].filter(([recipientKey]) => recipientKey.startsWith(`${tenantId}:${draftId}:`)).map(([, value]) => value);
      draft.sentCount = all.filter(value => value.state === "sent").length;
      draft.failedCount = all.filter(value => value.state === "failed").length;
      draft.pendingCount = all.filter(value => ["pending", "sending", "unconfirmed"].includes(value.state)).length;
      return {
        draftId,
        state: draft.state,
        audience: draft.audience,
        recipientCount: draft.recipientCount,
        sent: draft.sentCount,
        failed: draft.failedCount,
        pending: draft.pendingCount,
        unconfirmed: all.filter(value => value.state === "unconfirmed").length,
        updatedAt: new Date(NOW).toISOString(),
      };
    },
  };
}

function harness(overrides = {}) {
  const audits = [];
  const store = memoryStore();
  const session = { tenantId: TENANT, subjectId: "subject-1", origin: "https://manage.unetworknodes.io" };
  const preferences = { grokBroadcastEnabled: true, grokBroadcastPaused: false };
  const sessionAdapters = [];
  const tenantSessions = {
    requireTenantSession: async tenantId => tenantId === TENANT ? session : null,
    assertCurrentTenantSession: (tenantId, expected) => {
      if (tenantId !== TENANT || expected !== session) throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
    },
    tenantConfirmationSessionKey: (tenantId, expected) => {
      if (tenantId !== TENANT || expected !== session) throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
      return "d".repeat(64);
    },
  };
  const config = grokBroadcastGlobalConfig({
    NODEHUB_GROK_BROADCASTS: "1",
    NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT,
    NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40),
  });
  const previewCalls = [];
  let sendCount = 0;
  const service = createGrokBroadcastAutomation({
    store,
    getPreferences: async () => preferences,
    messagingBroadcast: {
      communityAudienceForSession: async () => ({
        recipients: [{ licenseId: "lic-1" }, { licenseId: "lic-2" }],
        total: 2,
        nextCursor: null,
      }),
      audience: async () => ({
        state: "complete",
        data: {
          audience: { boundLeasedLicenses: 2, eligibleLicenses: 2, eligibleUlos: 2 },
          recipients: [{ licenseId: "lic-1" }],
          coverage: "complete",
        },
      }),
    },
    messagingForTenantSession: (_session, sessions) => {
      sessionAdapters.push(sessions);
      return {
      preview: async (_ctx, body) => {
        previewCalls.push(body);
        return { confirmationId: "c".repeat(43) };
      },
      confirm: async () => {
        sendCount += 1;
        return { state: "verified", messageId: `msg-${sendCount}` };
      },
    };
    },
    requireTenantSession: async tenantId => {
      if (tenantId !== TENANT) throw new ProviderError("GROK_BROADCAST_TENANT_FORBIDDEN", 403);
      return session;
    },
    authorizeAccount: () => {},
    tenantSessions,
    auditLog: { record: event => audits.push(event) },
    config,
    now: () => NOW,
    ...overrides,
  });
  return { service, store, audits, preferences, config, previewCalls, sessionAdapters, sendCount: () => sendCount };
}

test("global and tenant gates", () => {
  const config = grokBroadcastGlobalConfig({ NODEHUB_GROK_BROADCASTS: "1", NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT });
  assert.equal(grokBroadcastAllowed(config, { grokBroadcastEnabled: true, grokBroadcastPaused: false }), true);
  assert.equal(grokBroadcastAllowed(config, { grokBroadcastEnabled: false }), false);
  assert.equal(grokBroadcastAllowed({ ...config, killSwitch: true }, { grokBroadcastEnabled: true }), false);
});

test("create draft returns lint and recipient count", async () => {
  const { service } = harness();
  const result = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  assert.match(result.draftId, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(result.recipientCount, 2);
  assert.equal(result.lint.ok, true);
});

test("send batches with confirm and idempotent recipient marks", async () => {
  const { service, sendCount, previewCalls, sessionAdapters } = harness();
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  await assert.rejects(() => service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: false }), { code: "GROK_BROADCAST_CONFIRM_REQUIRED" });
  const first = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true });
  assert.equal(first.pending, 0);
  assert.equal(first.sent, 2);
  assert.equal(first.unconfirmed, 0);
  assert.equal(sendCount(), 2);
  assert.equal(previewCalls.length, 2);
  assert.equal(typeof sessionAdapters[0].requireSession, "function");
  assert.equal(typeof sessionAdapters[0].assertCurrentSession, "function");
  assert.equal(typeof sessionAdapters[0].confirmationSessionKey, "function");
  assert.equal(await sessionAdapters[0].requireSession(), await sessionAdapters[0].requireSession());
  assert.equal(sessionAdapters[0].confirmationSessionKey({}, await sessionAdapters[0].requireSession()), "d".repeat(64));
  const again = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true });
  assert.equal(again.sent, 2);
  assert.equal(sendCount(), 2);
});

test("uncertain confirmations retain their id and reconcile without a second send", async () => {
  const { service, store } = harness();
  const confirmations = [];
  const providerDispatches = new Set();
  const session = { tenantId: TENANT, subjectId: "subject-1", origin: "https://manage.unetworknodes.io" };
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  // Replace only the messaging facade so every confirm uses the same durable
  // id and the fake provider records its first dispatch once.
  const testService = createGrokBroadcastAutomation({
    store,
    getPreferences: async () => ({ grokBroadcastEnabled: true, grokBroadcastPaused: false }),
    messagingBroadcast: { communityAudienceForSession: async () => ({ recipients: [], nextCursor: null, total: 0 }) },
    messagingForTenantSession: () => ({
      preview: async (_ctx, body) => ({ confirmationId: (body.licenseId === "lic-1" ? "u" : "v").repeat(43) }),
      confirm: async (_ctx, body) => {
        confirmations.push(body.confirmationId);
        if (!providerDispatches.has(body.confirmationId)) {
          providerDispatches.add(body.confirmationId);
          return { state: "unconfirmed" };
        }
        return { state: "verified", messageId: "reconciled-message" };
      },
    }),
    requireTenantSession: async () => session,
    authorizeAccount: () => {},
    tenantSessions: {
      requireTenantSession: async () => session,
      assertCurrentTenantSession: () => {}, tenantConfirmationSessionKey: () => "e".repeat(64),
    },
    config: grokBroadcastGlobalConfig({ NODEHUB_GROK_BROADCASTS: "1", NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT }),
    now: () => NOW,
  });
  const first = await testService.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true });
  assert.equal(first.pending, 2);
  assert.equal(first.unconfirmed, 2);
  assert.equal(first.failed, 0);
  const second = await testService.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true });
  assert.equal(second.pending, 0);
  assert.equal(second.sent, 2);
  assert.equal(second.unconfirmed, 0);
  assert.deepEqual(confirmations, ["u".repeat(43), "v".repeat(43), "u".repeat(43), "v".repeat(43)]);
  assert.equal(providerDispatches.size, 2);
});

test("concurrent send requests claim each recipient once", async () => {
  let enteredPreview;
  let releasePreview;
  const previewEntered = new Promise(resolve => { enteredPreview = resolve; });
  const previewGate = new Promise(resolve => { releasePreview = resolve; });
  let previewCount = 0;
  let dispatchCount = 0;
  const h = harness({
    messagingForTenantSession: () => ({
      preview: async () => {
        previewCount += 1;
        enteredPreview();
        await previewGate;
        return { confirmationId: "r".repeat(43) };
      },
      confirm: async () => { dispatchCount += 1; return { state: "verified", messageId: "synthetic-message" }; },
    }),
  });
  const draft = await h.service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  const first = h.service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true });
  await previewEntered;
  const concurrent = await h.service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true });
  assert.equal(concurrent.pending, 2);
  assert.equal(previewCount, 1);
  releasePreview();
  const completed = await first;
  assert.equal(completed.sent, 2);
  assert.equal(dispatchCount, 2);
});

test("wrong tenant is forbidden", async () => {
  const { service } = harness();
  await assert.rejects(() => service.listAudiences({ tenantId: OTHER }), { code: "GROK_BROADCAST_TENANT_FORBIDDEN" });
});
