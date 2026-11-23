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
import { createD1GrokBroadcastStore } from "./storage/d1-grok-broadcast-store.mjs";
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
  const recount = (tenantId, draftId) => {
    const draft = drafts.get(draftKey(tenantId, draftId));
    const rows = [...recipients.entries()].filter(([key]) => key.startsWith(`${tenantId}:${draftId}:`)).map(([, item]) => item);
    draft.pendingCount = rows.filter(item => ["pending", "sending", "unconfirmed"].includes(item.state)).length;
    draft.sentCount = rows.filter(item => item.state === "sent").length;
    draft.failedCount = rows.filter(item => item.state === "failed").length;
  };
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
      draft.bulkBatches = 0;
      draft.nextBulkAt = null;
      drafts.set(draftKey(tenantId, draftId), draft);
      for (const row of rows) recipients.set(`${tenantId}:${draftId}:${row.licenseId}`, { state: "pending", confirmationId: null, errorCode: null, leaseId: null, conversationId: null });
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
    async listMutableRecipients({ tenantId, draftId }) {
      return [...recipients.entries()]
        .filter(([key, row]) => key.startsWith(`${tenantId}:${draftId}:`) && ["pending", "sending", "unconfirmed"].includes(row.state))
        .map(([key, row]) => ({
          licenseId: key.split(":").slice(2).join(":"),
          state: row.state,
          confirmationId: row.confirmationId,
          leaseId: row.leaseId,
          conversationId: row.conversationId,
          errorCode: row.errorCode,
        }));
    },
    async applyRecipientUpdates({ tenantId, draftId, updates }) {
      for (const update of updates) {
        const row = recipients.get(`${tenantId}:${draftId}:${update.licenseId}`);
        if (!row || !["pending", "sending", "unconfirmed"].includes(row.state)) continue;
        row.state = update.state;
        row.leaseId = update.leaseId ?? null;
        row.conversationId = update.conversationId ?? null;
        row.errorCode = update.errorCode ?? null;
      }
      recount(tenantId, draftId);
      return updates.length;
    },
    async claimMassRecipients({ tenantId, draftId, limit }) {
      return [...recipients.entries()]
        .filter(([key, row]) => key.startsWith(`${tenantId}:${draftId}:`) && row.state === "pending" && row.leaseId)
        .sort(([left], [right]) => left.localeCompare(right))
        .slice(0, limit)
        .map(([key, row]) => {
          row.state = "sending";
          row.errorCode = null;
          return { licenseId: key.split(":").slice(2).join(":"), leaseId: row.leaseId, conversationId: row.conversationId, state: row.state };
        });
    },
    async releaseMassClaims({ tenantId, draftId, licenseIds }) {
      for (const licenseId of licenseIds) {
        const row = recipients.get(`${tenantId}:${draftId}:${licenseId}`);
        if (row?.state === "sending" && !row.confirmationId) {
          row.state = "pending";
          row.errorCode = null;
        }
      }
      recount(tenantId, draftId);
    },
    async reserveBulkWindow({ tenantId, draftId, nextBulkAt }) {
      const draft = drafts.get(draftKey(tenantId, draftId));
      if (draft) draft.nextBulkAt = nextBulkAt;
    },
    async recordBulkBatch({ tenantId, draftId, nextBulkAt }) {
      const draft = drafts.get(draftKey(tenantId, draftId));
      if (!draft) return;
      draft.bulkBatches += 1;
      draft.nextBulkAt = nextBulkAt;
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
        massRows: [...new Map(Object.values(members).flat().map(row => [row.licenseId, {
          licenseId: row.licenseId,
          licenseAlias: row.alias ?? null,
          leaseId: row.leaseId ?? `lease-${row.licenseId}`,
          conversationId: row.conversationId ?? `conv-${row.licenseId}`,
          uloUserId: row.uloUserId ?? `ulo-${row.licenseId}`,
        }])).values()],
        fetchedAt: new Date(NOW).toISOString(),
      };
    },
    callCount: () => calls,
  };
}

function createMassTransport({ getRows, body = BODY, sendError = null, verify = true, verifyError = null, conversationError = null, beforeSend = null, now = () => NOW } = {}) {
  const calls = [];
  const delivered = new Set();
  let phase = "pre";
  const request = async (path, options) => {
    calls.push({ path, method: options?.method, body: options?.body });
    if (String(path).includes("messaging_send_message")) throw new Error("broadcast must not use 1:1 send");
    if (String(path).includes("messaging_conversations_list")) {
      if (String(path).includes("&id=gt.")) return [];
      if (conversationError) throw conversationError;
      const verifying = phase === "verify";
      phase = "pre";
      if (verifyError && verifying) throw verifyError;
      const rows = await getRows();
      return rows.filter(row => row.conversationId).map(row => ({
        id: row.conversationId,
        licenseId: row.licenseId,
        lastMessageBody: delivered.has(row.conversationId) ? body : "earlier note",
        lastMessageAt: new Date(now()).toISOString(),
      }));
    }
    if (String(path).includes("messaging_mass_message_send")) {
      phase = "verify";
      if (beforeSend) await beforeSend(options.body);
      if (sendError) throw sendError;
      if (verify) {
        for (const leaseId of options.body.leaseIds) delivered.add(`conv-${String(leaseId).slice("lease-".length)}`);
      }
      return { sentCount: options.body.leaseIds.length };
    }
    throw new Error(`unexpected provider path ${path}`);
  };
  return {
    request,
    calls,
    markDelivered(conversationId) { delivered.add(conversationId); },
    massSends: () => calls.filter(call => String(call.path).includes("messaging_mass_message_send")),
  };
}

function harness(overrides = {}) {
  const store = overrides.store ?? memoryStore();
  let clock = NOW;
  const session = { tenantId: TENANT, subjectId: "subject-1", origin: "https://manage.unetworknodes.io", accessToken: "synthetic-access" };
  const mass = overrides.mass ?? mockMassBundle(overrides.membersByAudience);
  const transport = overrides.transport ?? createMassTransport({
    getRows: async () => (await mass.massAudienceBundleForSession()).massRows,
    body: overrides.body ?? BODY,
    ...overrides.transportOptions,
    now: () => clock,
  });
  const service = createGrokBroadcastAutomation({
    store,
    getPreferences: async () => ({ grokBroadcastEnabled: true, grokBroadcastPaused: false }),
    messagingBroadcast: mass,
    readMessagingEligibility: async () => ([{
      isEligible: true, unoUserId: session.subjectId, uloUserId: "ulo-1", conversationId: "c1",
    }]),
    messagingForTenantSession: () => ({
      preview: async () => { throw new Error("broadcast must not preview a 1:1 send"); },
      confirm: async () => { throw new Error("broadcast must not confirm a 1:1 send"); },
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
    previewPacing: createGrokPreviewPacing({ now: () => clock }),
    audienceCacheTtlMs: GROK_BROADCAST_AUDIENCE_CACHE_TTL_MS,
    ...overrides.deps,
    request: overrides.deps?.request ?? transport.request,
    now: () => clock,
  });
  return { service, store, session, transport, mass, advance(ms) { clock += ms; } };
}

async function legacyRecoveryHarness(t) {
  const db = createSqliteD1();
  t.after(() => db.close());
  const migrations = readMigrations();
  const recoveryIndex = migrations.findIndex(item => item.name.endsWith("grok_broadcast_delivery_recovery.sql"));
  assert.ok(recoveryIndex >= 0);
  db.exec(migrations.slice(0, recoveryIndex).map(item => item.sql).join("\n"));
  await db.prepare("INSERT INTO accounts (id, unetwork_subject, wallet_address, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'pilot', ?, ?)")
    .bind(TENANT, "subject-1", `0x${"b".repeat(40)}`, new Date(NOW).toISOString(), new Date(NOW).toISOString()).run();
  return { db, remainingMigrationSql: migrations.slice(recoveryIndex).map(item => item.sql).join("\n") };
}

function numberedMembers(count) {
  return {
    [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS]: Array.from({ length: count }, (_, index) => ({ licenseId: `lic-${String(index + 1).padStart(2, "0")}` })),
  };
}

test("manual send requires owner approval before any mass-send call", async () => {
  const { service, store, transport } = harness();
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  await assert.rejects(service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true }), {
    code: "GROK_BROADCAST_OWNER_APPROVAL_REQUIRED", status: 403,
  });
  assert.equal(transport.massSends().length, 0);
  assert.equal((await store.getDraft({ tenantId: TENANT, draftId: draft.draftId })).sendConfirmed, false);
  assert.equal(store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`).state, "pending");
});

test("owner approval is checked again before the mass call and a failure sends nothing", async () => {
  const { service, store, transport } = harness();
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
  assert.equal(checks, 2);
  assert.equal(transport.massSends().length, 0);
  assert.equal((await store.getDraft({ tenantId: TENANT, draftId: draft.draftId })).sendConfirmed, false);
  assert.equal(store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`).state, "pending");
});

test("the first mass chunk is 10, then the next send grows, and the preview budget does not cap it", async () => {
  const { service, transport, advance } = harness({
    membersByAudience: numberedMembers(12),
    deps: { previewPacing: createGrokPreviewPacing({ limitPerMinute: 1, now: () => NOW }) },
  });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  const first = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(first.bulk.chunkSize, 10);
  assert.equal(first.bulk.attempted, 10);
  assert.equal(first.bulk.verified, 10);
  assert.equal(first.bulk.providerSentCount, 10);
  assert.equal(first.bulk.nextChunkSize, 50);
  assert.equal(first.sent, 10);
  assert.equal(first.pending, 2);
  assert.equal(transport.massSends().length, 1);
  assert.deepEqual(transport.massSends()[0].body.leaseIds.length, 10);
  assert.equal(transport.massSends()[0].body.body, BODY);
  assert.equal(transport.calls.some(call => String(call.path).includes("messaging_send_message")), false);

  const paced = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(paced.retryAfterMs, 10000);
  assert.equal(paced.nextAllowedAt, new Date(NOW + 10000).toISOString());
  assert.equal(transport.massSends().length, 1);

  advance(10000);
  const second = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(second.bulk.chunkSize, 50);
  assert.equal(second.bulk.attempted, 2);
  assert.equal(second.pending, 0);
  assert.equal(second.state, "completed");
  assert.equal(transport.massSends().length, 2);
  assert.equal(transport.massSends()[1].body.leaseIds.length, 2);
});

test("a provider 429 releases the claim, keeps the chunk size, and waits out the backoff", async () => {
  const { service, store, transport, advance } = harness({
    transportOptions: { sendError: new ProviderError("MESSAGING_RATE_LIMITED", 429) },
  });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  const limited = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(limited.sent, 0);
  assert.equal(limited.pending, 2);
  assert.equal(limited.retryAfterMs, 60000);
  assert.equal(store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`).state, "pending");
  assert.equal((await store.getDraft({ tenantId: TENANT, draftId: draft.draftId })).bulkBatches, 0);
  advance(10000);
  const stillWaiting = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(stillWaiting.retryAfterMs, 50000);
  assert.equal(transport.massSends().length, 1);
});

test("a conversations read that fails before the mass call posts nothing", async () => {
  const { service, store, transport } = harness({
    transportOptions: { conversationError: new ProviderError("PROVIDER_RESPONSE_TOO_LARGE", 502) },
  });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  await assert.rejects(service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval }), {
    code: "PROVIDER_RESPONSE_TOO_LARGE", status: 502,
  });
  assert.equal(transport.massSends().length, 0);
  assert.equal((await store.getDraft({ tenantId: TENANT, draftId: draft.draftId })).bulkBatches, 0);
  assert.equal(store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`).state, "pending");
});

test("a verification read failure leaves the claimed chunk unconfirmed and the next send skips those leases", async () => {
  const { service, store, transport, advance } = harness({
    membersByAudience: numberedMembers(12),
    transportOptions: { verify: false, verifyError: new ProviderError("PROVIDER_RESPONSE_TOO_LARGE", 502) },
  });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  const first = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(first.unconfirmed, 10);
  assert.equal(first.sent, 0);
  assert.equal(first.bulk.verified, 0);
  assert.equal(transport.massSends().length, 1);
  const posted = transport.massSends()[0].body.leaseIds;
  assert.equal(posted.length, 10);
  assert.equal((await store.getDraft({ tenantId: TENANT, draftId: draft.draftId })).bulkBatches, 1);
  advance(10000);
  const second = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(transport.massSends().length, 2);
  const again = transport.massSends()[1].body.leaseIds;
  assert.equal(again.length, 2);
  for (const leaseId of posted) assert.equal(again.includes(leaseId), false);
  assert.equal(second.unconfirmed, 12);
  assert.equal(second.sent, 0);
  assert.equal(store._recipients.get(`${TENANT}:${draft.draftId}:lic-01`).state, "unconfirmed");
  assert.equal(store._recipients.get(`${TENANT}:${draft.draftId}:lic-01`).errorCode, "MASS_DELIVERY_UNCONFIRMED");
});

test("an unverified mass call is unconfirmed and is never claimed again", async () => {
  const contacts = [];
  const { service, store, transport, advance } = harness({
    transportOptions: { verify: false },
    deps: { onRecipientDispatched: async (_session, { licenseId }) => contacts.push(licenseId) },
  });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  const first = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(first.unconfirmed, 2);
  assert.equal(first.sent, 0);
  assert.equal(first.bulk.verified, 0);
  assert.equal(store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`).errorCode, "MASS_DELIVERY_UNCONFIRMED");
  assert.deepEqual(contacts, []);
  advance(10000);
  const again = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.equal(again.unconfirmed, 2);
  assert.equal(again.sent, 0);
  assert.equal(transport.massSends().length, 1);
  assert.deepEqual(contacts, []);
});

test("a conversation that already has this body is marked sent and left out of the mass call", async () => {
  const { service, transport } = harness();
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  transport.markDelivered("conv-lic-1");
  const result = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.deepEqual(transport.massSends()[0].body.leaseIds, ["lease-lic-2"]);
  assert.equal(result.bulk.alreadyDelivered, 1);
  assert.equal(result.sent, 2);
  assert.equal(result.pending, 0);
});

test("a stored lease that no longer matches the fresh mass row fails and is not sent", async () => {
  const { service, store, transport } = harness();
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`).leaseId = "stale-lease";
  const result = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  assert.deepEqual(transport.massSends()[0].body.leaseIds, ["lease-lic-2"]);
  assert.equal(store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`).state, "failed");
  assert.equal(store._recipients.get(`${TENANT}:${draft.draftId}:lic-1`).errorCode, "LEASE_CHANGED");
  assert.equal(result.failed, 1);
  assert.equal(result.sent, 1);
});

test("scheduled dispatch sends the next bulk chunk only after the tenant is unpaused", async () => {
  let paused = true;
  const { service, transport, advance } = harness({
    membersByAudience: numberedMembers(12),
    deps: { getPreferences: async () => ({ grokBroadcastEnabled: true, grokBroadcastPaused: paused }) },
  });
  const draft = await service.createDraft({
    tenantId: TENANT,
    audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS,
    body: BODY,
    hmacAuthorized: true,
  });
  const held = await service.dispatchScheduledWork();
  assert.equal(held.sendBatches, 0);
  assert.equal(transport.massSends().length, 0);
  const signed = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, hmacAuthorized: true });
  assert.equal(signed.bulk.attempted, 10);
  assert.equal(signed.sendConfirmed, true);
  const blocked = await service.dispatchScheduledWork();
  assert.equal(blocked.sendBatches, 0);
  assert.equal(transport.massSends().length, 1);
  paused = false;
  advance(10000);
  const cron = await service.dispatchScheduledWork({ scheduledTime: NOW + 10000 });
  assert.equal(cron.sendBatches, 1);
  assert.equal(transport.massSends().length, 2);
  assert.equal(transport.massSends()[1].body.leaseIds.length, 2);
  const status = await service.draftStatus({ tenantId: TENANT, draftId: draft.draftId });
  assert.equal(status.pending, 0);
  assert.equal(status.sent, 12);
});

test("an in-flight draft backfills lease ids, skips sent and already-delivered rows, and starts at chunk 10", async (t) => {
  const db = createSqliteD1();
  t.after(() => db.close());
  db.exec(readMigrations().map(item => item.sql).join("\n"));
  const at = new Date(NOW).toISOString();
  await db.prepare("INSERT INTO accounts (id, unetwork_subject, wallet_address, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'pilot', ?, ?)")
    .bind(TENANT, "subject-1", `0x${"b".repeat(40)}`, at, at).run();
  const store = createD1GrokBroadcastStore({ db, now: () => NOW });
  const licenses = Array.from({ length: 16 }, (_, index) => `lic-${String(index + 1).padStart(2, "0")}`);
  const members = licenses.map(licenseId => ({ licenseId }));
  const mass = mockMassBundle({ [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS]: members });
  const transport = createMassTransport({
    getRows: async () => (await mass.massAudienceBundleForSession()).massRows,
    body: BODY,
  });
  transport.markDelivered("conv-lic-02");
  transport.markDelivered("conv-lic-03");
  const { service } = harness({ store, mass, transport });
  const draft = await service.createDraft({ tenantId: TENANT, audience: MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, body: BODY });
  await db.prepare("UPDATE grok_broadcast_recipients SET state = 'sent', message_id = 'already-sent' WHERE tenant_id = ? AND draft_id = ? AND license_id = 'lic-01'")
    .bind(TENANT, draft.draftId).run();
  await db.prepare("UPDATE grok_broadcast_recipients SET state = 'unconfirmed', error_code = 'MASS_DELIVERY_UNCONFIRMED' WHERE tenant_id = ? AND draft_id = ? AND license_id = 'lic-02'")
    .bind(TENANT, draft.draftId).run();
  const result = await service.sendDraft({ tenantId: TENANT, draftId: draft.draftId, confirm: true, ownerApproval: testOwnerApproval });
  const posted = transport.massSends()[0].body.leaseIds;
  assert.equal(posted.length, 10);
  assert.equal(posted.includes("lease-lic-01"), false);
  assert.equal(posted.includes("lease-lic-02"), false);
  assert.equal(posted.includes("lease-lic-03"), false);
  assert.equal(result.bulk.chunkSize, 10);
  assert.equal(result.bulk.alreadyDelivered, 2);
  const rows = (await db.prepare("SELECT license_id, state, lease_id FROM grok_broadcast_recipients WHERE tenant_id = ? AND draft_id = ? ORDER BY license_id").bind(TENANT, draft.draftId).all()).results;
  const byId = Object.fromEntries(rows.map(row => [row.license_id, row]));
  assert.equal(byId["lic-01"].state, "sent");
  assert.equal(byId["lic-01"].lease_id, null);
  assert.equal(byId["lic-02"].state, "sent");
  assert.equal(byId["lic-03"].state, "sent");
  assert.equal(byId["lic-04"].state, "sent");
  assert.equal(byId["lic-04"].lease_id, "lease-lic-04");
  assert.equal(byId["lic-14"].state, "pending");
  assert.equal(byId["lic-14"].lease_id, "lease-lic-14");
});

test("migrated legacy uncertainty remains visible and is not resent as a 1:1 confirmation", async t => {
  const h = await legacyRecoveryHarness(t);
  const draftId = "q".repeat(43);
  const at = new Date(NOW).toISOString();
  await h.db.prepare("INSERT INTO grok_broadcast_drafts (tenant_id, draft_id, audience, body, body_hash, recipient_count, sent_count, failed_count, pending_count, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 3, 1, 1, 1, 'sending', ?, ?)")
    .bind(TENANT, draftId, MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS, BODY, "legacy-body-hash", at, at).run();
  for (const [licenseId, state, messageId, errorCode] of [["lic-1", "pending", null, null], ["lic-2", "sent", "legacy-receipt", null], ["lic-3", "failed", null, "LEGACY_PREVIEW_FAILED"]]) {
    await h.db.prepare("INSERT INTO grok_broadcast_recipients (tenant_id, draft_id, license_id, state, message_id, error_code, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(TENANT, draftId, licenseId, state, messageId, errorCode, at).run();
  }
  h.db.exec(h.remainingMigrationSql);
  const store = createD1GrokBroadcastStore({ db: h.db, now: () => NOW });
  const { service } = harness({
    store,
    deps: { requireTenantSession: async () => ({ tenantId: TENANT, subjectId: "subject-1", origin: "https://manage.unetworknodes.io", accessToken: "synthetic-access" }) },
  });
  const status = await service.draftStatus({ tenantId: TENANT, draftId });
  assert.deepEqual({ sent: status.sent, failed: status.failed, pending: status.pending, unconfirmed: status.unconfirmed }, { sent: 1, failed: 1, pending: 1, unconfirmed: 0 });
  const rows = (await h.db.prepare("SELECT license_id, state, confirmation_id, message_id, error_code, lease_id FROM grok_broadcast_recipients ORDER BY license_id").all()).results.map(row => ({ ...row }));
  assert.deepEqual(rows, [
    { license_id: "lic-1", state: "pending", confirmation_id: null, message_id: null, error_code: null, lease_id: null },
    { license_id: "lic-2", state: "sent", confirmation_id: null, message_id: "legacy-receipt", error_code: null, lease_id: null },
    { license_id: "lic-3", state: "failed", confirmation_id: null, message_id: null, error_code: "LEGACY_PREVIEW_FAILED", lease_id: null },
  ]);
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
