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

const TENANT = "acct_" + "b".repeat(32);
const OTHER = "acct_" + "c".repeat(32);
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
    audienceCacheTtlMs: GROK_BROADCAST_AUDIENCE_CACHE_TTL_MS,
    ...overrides.deps,
  });
  return { service, store, session, previewCalls, sendCount: () => sendCount, mass };
}

test("contract exposes scaled recipient ceiling", () => {
  assert.equal(GROK_BROADCAST_MAX_RECIPIENTS, 5000);
  assert.equal(GROK_OUTBOX_PREVIEW_LIMIT_PER_MINUTE, 15);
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
  const result = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true });
  assert.equal(result.sent, 0);
  assert.equal(result.pending, 2);
  assert.equal(store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`).state, "pending");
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
