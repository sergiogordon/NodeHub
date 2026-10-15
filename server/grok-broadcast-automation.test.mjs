import assert from "node:assert/strict";
import test from "node:test";
import {
  createGrokBroadcastAutomation,
  createGrokBroadcastAudienceCache,
  createGrokPreviewPacing,
  grokBroadcastAllowed,
  grokBroadcastGlobalConfig,
  GROK_OUTBOX_PREVIEW_LIMIT_PER_MINUTE,
} from "./grok-broadcast-automation.mjs";
import {
  createMessagingBroadcast,
  MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS,
  MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED,
} from "./license-broadcast.mjs";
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
    async markRecipient({ tenantId, draftId, licenseId, state }) {
      const row = recipients.get(`${tenantId}:${draftId}:${licenseId}`);
      if (!row || row.state !== "pending") return false;
      row.state = state;
      const draft = drafts.get(key(tenantId, draftId));
      draft.pendingCount -= 1;
      if (state === "sent") draft.sentCount += 1;
      else draft.failedCount += 1;
      return true;
    },
    async setDraftState({ tenantId, draftId, state }) {
      const draft = drafts.get(key(tenantId, draftId));
      if (draft) draft.state = state;
    },
    async status({ tenantId, draftId }) {
      const draft = drafts.get(key(tenantId, draftId));
      if (!draft) return null;
      return {
        draftId,
        state: draft.state,
        audience: draft.audience,
        recipientCount: draft.recipientCount,
        sent: draft.sentCount,
        failed: draft.failedCount,
        pending: draft.pendingCount,
        updatedAt: new Date(NOW).toISOString(),
      };
    },
    _recipients: recipients,
  };
}

function bundleSnapshots() {
  const mk = (audienceId, licenseIds) => ({
    audienceId,
    boundLeasedLicenses: licenseIds.length,
    eligibleRecipients: licenseIds.length,
    eligibleUlos: licenseIds.length,
    maxRecipients: 25,
    coverage: { state: "complete" },
    recipients: licenseIds.map(licenseId => ({ licenseId })),
    partial: false,
  });
  return [
    mk(MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, ["lic-1", "lic-2"]),
    mk(MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED, ["lic-1"]),
  ];
}

function harness(overrides = {}) {
  const audits = [];
  const store = memoryStore();
  const session = { tenantId: TENANT, subjectId: "subject-1", origin: "https://manage.unetworknodes.io" };
  const preferences = { grokBroadcastEnabled: true, grokBroadcastPaused: false };
  const config = grokBroadcastGlobalConfig({
    NODEHUB_GROK_BROADCASTS: "1",
    NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT,
    NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40),
  });
  const previewCalls = [];
  let sendCount = 0;
  let bundleCalls = 0;
  const audienceCache = createGrokBroadcastAudienceCache({ now: () => NOW });
  const previewPacing = createGrokPreviewPacing({ now: () => NOW });
  const service = createGrokBroadcastAutomation({
    store,
    getPreferences: async () => preferences,
    messagingBroadcast: {
      audienceBundleForSession: async () => {
        bundleCalls += 1;
        return { segments: [], snapshots: bundleSnapshots(), fetchedAt: NOW };
      },
      communityAudienceForSession: async () => {
        throw new Error("communityAudienceForSession must not be used by Grok broadcast");
      },
    },
    messagingForTenantSession: () => ({
      preview: async (_ctx, body) => {
        previewCalls.push(body);
        if (overrides.previewError) throw overrides.previewError;
        return { confirmationId: "conf-" + "y".repeat(39) };
      },
      confirm: async () => {
        sendCount += 1;
        return { state: "verified", messageId: `msg-${sendCount}` };
      },
    }),
    requireTenantSession: async tenantId => {
      if (tenantId !== TENANT) throw new ProviderError("GROK_BROADCAST_TENANT_FORBIDDEN", 403);
      return session;
    },
    authorizeAccount: () => {},
    auditLog: { record: event => audits.push(event) },
    config,
    audienceCache,
    previewPacing,
    now: () => NOW,
    ...overrides.deps,
  });
  return { service, store, audits, preferences, config, previewCalls, sendCount: () => sendCount, bundleCalls: () => bundleCalls, previewPacing };
}

test("global and tenant gates", () => {
  const config = grokBroadcastGlobalConfig({ NODEHUB_GROK_BROADCASTS: "1", NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT });
  assert.equal(grokBroadcastAllowed(config, { grokBroadcastEnabled: true, grokBroadcastPaused: false }), true);
  assert.equal(grokBroadcastAllowed(config, { grokBroadcastEnabled: false }), false);
  assert.equal(grokBroadcastAllowed({ ...config, killSwitch: true }, { grokBroadcastEnabled: true }), false);
});

test("listAudiences resolves every segment with one bundle call", async () => {
  const { service, bundleCalls } = harness();
  const result = await service.listAudiences({ tenantId: TENANT });
  assert.equal(bundleCalls(), 1);
  assert.equal(result.segments.length, 2);
  await service.listAudiences({ tenantId: TENANT });
  assert.equal(bundleCalls(), 1, "cached bundle avoids another broadcast read");
});

test("create reuses cached audience without another bundle call", async () => {
  const { service, bundleCalls } = harness();
  await service.listAudiences({ tenantId: TENANT });
  assert.equal(bundleCalls(), 1);
  const result = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  assert.equal(bundleCalls(), 1);
  assert.equal(result.recipientCount, 2);
});

test("send batches with confirm and idempotent recipient marks", async () => {
  const { service, sendCount, previewCalls } = harness();
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  await assert.rejects(() => service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: false }), { code: "GROK_BROADCAST_CONFIRM_REQUIRED" });
  const first = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true });
  assert.equal(first.pending, 0);
  assert.equal(first.sent, 2);
  assert.equal(sendCount(), 2);
  assert.equal(previewCalls.length, 2);
  const again = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true });
  assert.equal(again.sent, 2);
  assert.equal(sendCount(), 2);
});

test("send returns pacing hints when preview budget is exhausted", async () => {
  const previewPacing = createGrokPreviewPacing({ limitPerMinute: 1, now: () => NOW });
  const { service } = harness({ deps: { previewPacing } });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  const first = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true });
  assert.equal(first.sent, 1);
  assert.equal(first.pending, 1);
  assert.equal(first.retryAfterMs, 60000);
  assert.equal(first.nextAllowedAt, new Date(NOW + 60000).toISOString());
});

test("rate limited preview leaves recipient pending", async () => {
  const { service, store } = harness({
    previewError: new ProviderError("MESSAGING_RATE_LIMITED", 429),
  });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  const result = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true });
  assert.equal(result.sent, 0);
  assert.equal(result.pending, 2);
  assert.equal(result.failed, 0);
  assert.equal(store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`).state, "pending");
});

test("listAudiences and createDraft use tenant session without cookie context", async () => {
  const tenantSession = { tenantId: TENANT, subjectId: "subject-1", origin: "https://manage.unetworknodes.io" };
  const identities = [
    { id: "lic-1", alias: "alpha", isBound: true, isLeased: true },
    { id: "lic-2", alias: "beta", isBound: true, isLeased: true },
  ];
  const eligibleRow = uloUserId => ({
    isEligible: true,
    reason: "OK",
    activeLeaseId: `lease-${uloUserId}`,
    conversationId: null,
    unoUserId: tenantSession.subjectId,
    uloUserId,
    unoOptedIn: true,
    uloOptedIn: true,
  });
  const messagingBroadcast = createMessagingBroadcast({
    sessions: {
      requireSession: async () => { throw new ProviderError("SIGN_IN_REQUIRED", 401); },
    },
    readMessagingOptIn: async () => true,
    readLicenseIdentities: async () => identities,
    readMessagingEligibility: async (_session, licenseId) => {
      if (licenseId === "lic-1") return [eligibleRow("ulo-1")];
      if (licenseId === "lic-2") return [eligibleRow("ulo-2")];
      return [];
    },
    now: () => NOW,
  });
  const service = createGrokBroadcastAutomation({
    store: memoryStore(),
    getPreferences: async () => ({ grokBroadcastEnabled: true, grokBroadcastPaused: false }),
    messagingBroadcast,
    messagingForTenantSession: () => ({
      preview: async () => ({ confirmationId: "conf-" + "z".repeat(39) }),
      confirm: async () => ({ state: "verified", messageId: "msg-1" }),
    }),
    requireTenantSession: async tenantId => {
      if (tenantId !== TENANT) throw new ProviderError("GROK_BROADCAST_TENANT_FORBIDDEN", 403);
      return tenantSession;
    },
    authorizeAccount: () => {},
    config: grokBroadcastGlobalConfig({
      NODEHUB_GROK_BROADCASTS: "1",
      NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT,
      NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40),
    }),
    audienceCache: createGrokBroadcastAudienceCache({ now: () => NOW }),
    now: () => NOW,
  });
  const audiences = await service.listAudiences({ tenantId: TENANT });
  assert.equal(audiences.segments.length, 2);
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  assert.equal(draft.recipientCount, 2);
});

test("wrong tenant is forbidden", async () => {
  const { service } = harness();
  await assert.rejects(() => service.listAudiences({ tenantId: OTHER }), { code: "GROK_BROADCAST_TENANT_FORBIDDEN" });
});

test("preview pacing tracks outbox limit constant", () => {
  assert.equal(GROK_OUTBOX_PREVIEW_LIMIT_PER_MINUTE, 15);
});
