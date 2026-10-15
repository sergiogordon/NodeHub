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
  };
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
    messagingForTenantSession: () => ({
      preview: async (_ctx, body) => {
        previewCalls.push(body);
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
    now: () => NOW,
    ...overrides,
  });
  return { service, store, audits, preferences, config, previewCalls, sendCount: () => sendCount };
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

test("wrong tenant is forbidden", async () => {
  const { service } = harness();
  await assert.rejects(() => service.listAudiences({ tenantId: OTHER }), { code: "GROK_BROADCAST_TENANT_FORBIDDEN" });
});
