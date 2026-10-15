import assert from "node:assert/strict";
import test from "node:test";
import {
  createGrokBroadcastAutomation,
  createGrokPreviewPacing,
  grokBroadcastAllowed,
  grokBroadcastGlobalConfig,
  GROK_BROADCAST_MAX_RECIPIENTS,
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
  const scans = new Map();
  const members = new Map();
  const scanKey = (tenantId, audience) => `${tenantId}:${audience}`;
  const draftKey = (tenantId, draftId) => `${tenantId}:${draftId}`;
  return {
    async getAudienceScan({ tenantId, audience }) {
      return scans.get(scanKey(tenantId, audience)) ?? null;
    },
    async resetAudienceScan({ tenantId, audience }) {
      const row = {
        tenantId, audience, state: "in_progress", cursorLicenseId: null,
        boundLeasedTotal: 0, checkedLicenses: 0, eligibleRecipients: 0, eligibleUlos: 0,
        selectedUloIds: [], updatedAt: new Date(NOW).toISOString(),
      };
      scans.set(scanKey(tenantId, audience), row);
      members.delete(scanKey(tenantId, audience));
      members.set(scanKey(tenantId, audience), []);
      return row;
    },
    async updateAudienceScan({ tenantId, audience, patch }) {
      const row = scans.get(scanKey(tenantId, audience));
      Object.assign(row, {
        state: patch.state ?? row.state,
        cursorLicenseId: patch.cursorLicenseId === undefined ? row.cursorLicenseId : patch.cursorLicenseId,
        boundLeasedTotal: patch.boundLeasedTotal ?? row.boundLeasedTotal,
        checkedLicenses: patch.checkedLicenses ?? row.checkedLicenses,
        eligibleRecipients: patch.eligibleRecipients ?? row.eligibleRecipients,
        eligibleUlos: patch.eligibleUlos ?? row.eligibleUlos,
        selectedUloIds: patch.selectedUloIds ?? row.selectedUloIds,
        updatedAt: new Date(NOW).toISOString(),
      });
      return row;
    },
    async appendAudienceMembers({ tenantId, audience, members: rows }) {
      const key = scanKey(tenantId, audience);
      const list = members.get(key) ?? [];
      let added = 0;
      for (const row of rows) {
        if (!list.some(item => item.licenseId === row.licenseId)) {
          list.push(row);
          added += 1;
        }
      }
      members.set(key, list);
      return added;
    },
    async listAudienceMembers({ tenantId, audience, limit }) {
      return (members.get(scanKey(tenantId, audience)) ?? []).slice(0, limit);
    },
    async listInProgressAudienceScans({ tenantId }) {
      return [...scans.values()].filter(row => row.tenantId === tenantId && row.state === "in_progress").map(row => row.audience);
    },
    async insertDraft({ tenantId, draftId, audience, body, recipients: rows, lintIssues }) {
      const draft = {
        tenantId, draftId, audience, body, recipientCount: rows.length,
        sentCount: 0, failedCount: 0, pendingCount: rows.length, state: "pending",
        sendConfirmed: false, autoSend: false, lintIssues,
      };
      drafts.set(draftKey(tenantId, draftId), draft);
      for (const row of rows) recipients.set(`${tenantId}:${draftId}:${row.licenseId}`, { state: "pending" });
      return { draftId, audience, recipientCount: rows.length, state: "pending" };
    },
    async getDraft({ tenantId, draftId }) {
      const draft = drafts.get(draftKey(tenantId, draftId));
      return draft ? { ...draft, body: draft.body } : null;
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
      const draft = drafts.get(draftKey(tenantId, draftId));
      draft.pendingCount -= 1;
      if (state === "sent") draft.sentCount += 1;
      else draft.failedCount += 1;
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
        autoSend: draft.autoSend, sendConfirmed: draft.sendConfirmed,
        updatedAt: new Date(NOW).toISOString(),
      };
    },
    _recipients: recipients,
    _scans: scans,
    _members: members,
  };
}

function mockBroadcastFromPages(pagesByAudience) {
  const pageIndexes = new Map();
  return {
    grokAudiencePageForSession: async (_session, audienceId, afterLicenseId, selectedUloIds) => {
      const pages = pagesByAudience[audienceId] ?? [];
      if (afterLicenseId === null) pageIndexes.set(audienceId, 0);
      const index = pageIndexes.get(audienceId) ?? 0;
      pageIndexes.set(audienceId, index + 1);
      const page = pages[index];
      if (!page) {
        return {
          audienceId, recipients: [], nextCursor: null, boundLeasedLicenses: pages[0]?.total ?? 0,
          checkedThisPage: 0, eligibleUlos: selectedUloIds.length, selectedUloIds, complete: true,
        };
      }
      const selectedUlos = new Set([...selectedUloIds, ...page.uloAdds]);
      return {
        audienceId,
        recipients: page.recipients,
        nextCursor: page.nextCursor,
        boundLeasedLicenses: page.total,
        checkedThisPage: page.checkedThisPage,
        eligibleUlos: selectedUlos.size,
        selectedUloIds: [...selectedUlos],
        complete: !page.nextCursor,
      };
    },
  };
}

function harness(overrides = {}) {
  const store = memoryStore();
  const session = { tenantId: TENANT, subjectId: "subject-1", origin: "https://manage.unetworknodes.io" };
  const previewCalls = [];
  let sendCount = 0;
  const pages = overrides.pages ?? {
    [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS]: [{
      total: 10, checkedThisPage: 4, recipients: [{ licenseId: "lic-1" }, { licenseId: "lic-2" }], nextCursor: null, uloAdds: ["ulo-1", "ulo-2"],
    }],
    [MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED]: [{
      total: 10, checkedThisPage: 4, recipients: [{ licenseId: "lic-1" }], nextCursor: null, uloAdds: ["ulo-1"],
    }],
  };
  const service = createGrokBroadcastAutomation({
    store,
    getPreferences: async () => ({ grokBroadcastEnabled: true, grokBroadcastPaused: false }),
    messagingBroadcast: mockBroadcastFromPages(pages),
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
    config: grokBroadcastGlobalConfig({
      NODEHUB_GROK_BROADCASTS: "1",
      NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT,
      NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40),
    }),
    previewPacing: createGrokPreviewPacing({ now: () => NOW }),
    now: () => NOW,
    ...overrides.deps,
  });
  return { service, store, session, previewCalls, sendCount: () => sendCount };
}

test("contract exposes scaled recipient ceiling", () => {
  assert.equal(GROK_BROADCAST_MAX_RECIPIENTS, 5000);
  assert.equal(GROK_OUTBOX_PREVIEW_LIMIT_PER_MINUTE, 15);
});

test("listAudiences completes resumable scan with full counts", async () => {
  const paged = {
    [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS]: [
      { total: 100, checkedThisPage: 4, recipients: [{ licenseId: "lic-1" }], nextCursor: "lic-1", uloAdds: ["ulo-1"], after: null },
      { total: 100, checkedThisPage: 4, recipients: [{ licenseId: "lic-2" }], nextCursor: null, uloAdds: ["ulo-2"], after: "lic-1" },
    ],
    [MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED]: [
      { total: 100, checkedThisPage: 4, recipients: [{ licenseId: "lic-1" }, { licenseId: "lic-2" }], nextCursor: null, uloAdds: ["ulo-1", "ulo-2"], after: null },
    ],
  };
  const { service } = harness({ pages: paged });
  const first = await service.listAudiences({ tenantId: TENANT });
  assert.equal(first.segments[0].coverage.status, "in_progress");
  const second = await service.listAudiences({ tenantId: TENANT });
  assert.equal(second.segments[0].coverage.status, "complete");
  assert.equal(second.segments[0].eligibleRecipients, 2);
  assert.equal(second.segments[0].boundLeasedLicenses, 100);
});

test("createDraft requires complete audience scan", async () => {
  const { service } = harness();
  await assert.rejects(() => service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY }), { code: "GROK_BROADCAST_AUDIENCE_INCOMPLETE" });
  await service.listAudiences({ tenantId: TENANT });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  assert.equal(draft.recipientCount, 2);
});

test("send confirms auto-continue and cron finishes pending recipients", async () => {
  let clock = NOW;
  const previewPacing = createGrokPreviewPacing({ limitPerMinute: 1, now: () => clock });
  const { service } = harness({ deps: { previewPacing, now: () => clock } });
  await service.listAudiences({ tenantId: TENANT });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  const first = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true });
  assert.equal(first.sent, 1);
  assert.equal(first.pending, 1);
  assert.equal(first.nextAllowedAt, new Date(NOW + 60000).toISOString());
  clock = NOW + 61000;
  const cron = await service.dispatchScheduledWork({ scheduledTime: clock });
  assert.equal(cron.sendBatches, 1);
  const status = await service.draftStatus({ tenantId: TENANT, draftId: draft.draftId });
  assert.equal(status.pending, 0);
  assert.equal(status.sent, 2);
});

test("rate limited preview leaves recipient pending", async () => {
  const { service, store } = harness({ previewError: new ProviderError("MESSAGING_RATE_LIMITED", 429) });
  await service.listAudiences({ tenantId: TENANT });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  const result = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true });
  assert.equal(result.sent, 0);
  assert.equal(result.pending, 2);
  assert.equal(store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`).state, "pending");
});

test("listAudiences and createDraft use tenant session without cookie context", async () => {
  const tenantSession = { tenantId: TENANT, subjectId: "subject-1", origin: "https://manage.unetworknodes.io" };
  const identities = Array.from({ length: 6 }, (_, index) => ({
    id: `lic-${index + 1}`, alias: `n${index}`, isBound: true, isLeased: true,
  }));
  const eligibleRow = uloUserId => ([{
    isEligible: true, reason: "OK", activeLeaseId: `lease-${uloUserId}`, conversationId: null,
    unoUserId: tenantSession.subjectId, uloUserId, unoOptedIn: true, uloOptedIn: true,
  }]);
  const messagingBroadcast = createMessagingBroadcast({
    sessions: { requireSession: async () => { throw new ProviderError("SIGN_IN_REQUIRED", 401); } },
    readMessagingOptIn: async () => true,
    readLicenseIdentities: async () => identities,
    readMessagingEligibility: async (_session, licenseId) => eligibleRow(`ulo-${licenseId}`),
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
  assert.ok(draft.recipientCount >= 1);
});

test("wrong tenant is forbidden", async () => {
  const { service } = harness();
  await assert.rejects(() => service.listAudiences({ tenantId: OTHER }), { code: "GROK_BROADCAST_TENANT_FORBIDDEN" });
});

test("global and tenant gates", () => {
  const config = grokBroadcastGlobalConfig({ NODEHUB_GROK_BROADCASTS: "1", NODEHUB_GROK_BROADCAST_TENANT_ID: TENANT });
  assert.equal(grokBroadcastAllowed(config, { grokBroadcastEnabled: true, grokBroadcastPaused: false }), true);
});
