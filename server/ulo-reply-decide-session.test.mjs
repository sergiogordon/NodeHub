import assert from "node:assert/strict";
import test from "node:test";
import { createWalletSessions } from "./wallet-session.mjs";
import { createUloReplyAutomation, uloReplyGlobalConfig } from "./ulo-reply-automation.mjs";
import { createDurableLicenseMessaging } from "./durable-license-messaging.mjs";
import { createD1MessagingOutbox } from "./storage/d1-messaging-outbox.mjs";
import { createD1WalletSessionStore } from "./storage/d1-session-store.mjs";
import { createD1TenantDirectory } from "./storage/d1-tenant-store.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

let createSqliteD1 = null;
let sqliteUnavailable = false;
try {
  ({ createSqliteD1 } = await import("./storage/d1-sqlite-shim.mjs"));
} catch (error) {
  const missingSqlite = error?.code === "ERR_UNKNOWN_BUILTIN_MODULE" && /node:sqlite\b/.test(String(error?.message));
  if (!missingSqlite) throw error;
  sqliteUnavailable = true;
}

const HANDLE_WIDTH = 43;
const STORAGE_KEY = "ab".repeat(32);
const ORIGIN = "https://manage.unetworknodes.io";

function memoryUloStore(now) {
  const queue = new Map();
  const key = (tenantId, queueId) => `${tenantId}:${queueId}`;
  return {
    async getCursor() { return null; },
    async setCursor() {},
    async hasSeen() { return false; },
    async markSeen() {},
    async insertQueue(item) {
      const row = {
        ...item,
        state: "pending",
        previewConfirmationId: null,
        sentMessageId: null,
        rejectReason: null,
        createdAt: new Date(now).toISOString(),
        updatedAt: new Date(now).toISOString(),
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
  };
}

test("decide approves after tenant refresh lands access expiry in D1 before fenceDispatch", { skip: sqliteUnavailable ? "node:sqlite unavailable" : false }, async t => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());

  let current = Date.parse("2026-10-15T23:18:00.000Z");
  const now = () => current;
  const handle = "u".repeat(HANDLE_WIDTH);
  const wallet = `0x${"cd".repeat(20)}`;
  const directory = createD1TenantDirectory({ db, storageKey: STORAGE_KEY, now });
  await directory.hydrate();
  const tenant = directory.provisionForIdentity({ subjectId: "uno-ulo", walletAddress: wallet });
  await directory.flush();

  const sessionStore = createD1WalletSessionStore({ db, storageKey: STORAGE_KEY, now });
  await sessionStore.hydrate();
  const session = {
    tenantId: tenant.accountId,
    organizationId: tenant.organizationId,
    subjectId: "uno-ulo",
    walletAddress: wallet,
    chainId: 1,
    origin: ORIGIN,
    accessToken: "stale-access",
    refreshToken: "tenant-refresh",
    expires: current + 30 * 24 * 3600000,
    accessExpires: current - 60_000,
    lastActivityAt: current,
    refreshing: null,
  };
  sessionStore.sessions.set(handle, session);
  sessionStore.persist();
  await sessionStore.flush();

  const identity = () => ({
    id: "uno-ulo",
    identities: [{
      id: `web3:ethereum:${wallet.toLowerCase()}`,
      provider: "web3",
      user_id: "uno-ulo",
      identity_data: { sub: `web3:ethereum:${wallet.toLowerCase()}` },
    }],
  });
  let refreshes = 0;
  const broker = createWalletSessions({
    origins: [ORIGIN],
    store: sessionStore,
    tenantDirectory: directory,
    now,
    request: async (path, options) => {
      if (path.includes("refresh_token")) {
        refreshes += 1;
        assert.equal(options.body.refresh_token, "tenant-refresh");
        return { access_token: "fresh-access", refresh_token: "fresh-refresh", expires_in: 3600, token_type: "bearer" };
      }
      if (path.includes("/user")) return identity();
      throw new Error(`unexpected upstream ${path}`);
    },
  });

  const messages = [{ id: "msg-in-1", senderUserId: "ulo-1", body: "Help?", sentAt: new Date(current).toISOString() }];
  const uloStore = memoryUloStore(current);
  const queueId = "q".repeat(32);
  await uloStore.insertQueue({
    tenantId: tenant.accountId,
    queueId,
    conversationId: "conv-1",
    licenseId: "lic-1",
    leaseId: "lease-1",
    page: 1,
    inboundMessageId: "msg-in-1",
    inboundPreview: "Help?",
    draftBody: "Thanks for reaching out. We are on it.",
    draftSummary: "summary",
  });

  const service = createUloReplyAutomation({
    store: uloStore,
    getPreferences: async () => ({ uloReplyEnabled: true, uloReplyPaused: false }),
    listPollTenants: async () => [tenant.accountId],
    liveData: {
      readUnreadMessagingConversationPage: async () => ({ candidates: [] }),
      readMessagingConversationDirectory: async () => [],
      readOwnedMessagingTarget: async (_session, { licenseId, conversationId } = {}) => ({
        licenseId: licenseId ?? "lic-1",
        leaseId: "lease-1",
        conversationId: conversationId ?? "conv-1",
        eligibility: { isEligible: true, unoOptedIn: true, uloOptedIn: true, uloUserId: "ulo-1" },
      }),
      readMessagingConversation: async () => ({
        conversation: {
          id: "conv-1",
          licenseId: "lic-1",
          leaseId: "lease-1",
          unoUserId: "uno-ulo",
          uloUserId: "ulo-1",
          createdAt: new Date(current).toISOString(),
          updatedAt: new Date(current).toISOString(),
        },
        messages: messages.map(message => ({ ...message, conversationId: "conv-1" })),
        hasMore: false,
        isArchived: false,
        myOptIn: true,
        theirOptIn: true,
      }),
    },
    prepareDraft: async () => ({ draft: "unused", summary: "unused", decision: { route: "ready" }, state: "ready" }),
    requireTenantSession: tenant => broker.requireTenantSession(tenant),
    authorizeAccount: () => {},
    messagingForTenantSession: (activeSession, sessionsAdapter) => createDurableLicenseMessaging({
      now,
      outbox: createD1MessagingOutbox({ db, storageKey: STORAGE_KEY, now }),
      sessionProof: subject => broker.tenantSessionProof(subject.tenantId, subject),
      sessions: sessionsAdapter,
      readOwnedMessagingTarget: async () => ({
        licenseId: "lic-1",
        leaseId: "lease-1",
        conversationId: "conv-1",
        eligibility: { isEligible: true, unoOptedIn: true, uloOptedIn: true, uloUserId: "ulo-1" },
      }),
      readMessagingConversation: async () => ({
        conversation: {
          id: "conv-1",
          licenseId: "lic-1",
          leaseId: "lease-1",
          unoUserId: "uno-ulo",
          uloUserId: "ulo-1",
          createdAt: new Date(current).toISOString(),
          updatedAt: new Date(current).toISOString(),
        },
        messages: messages.map(message => ({ ...message, conversationId: "conv-1" })),
        hasMore: false,
        isArchived: false,
        myOptIn: true,
        theirOptIn: true,
      }),
      request: async (_path, options) => {
        const message = {
          id: "sent-1",
          conversationId: "conv-1",
          senderUserId: "uno-ulo",
          body: options.body.body,
          sentAt: new Date(current).toISOString(),
        };
        messages.push(message);
        return { message };
      },
    }),
    auditLog: null,
    config: uloReplyGlobalConfig({ NODEHUB_ULO_REPLY_AUTOMATION: "1", NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40) }),
    now,
  });

  await assert.rejects(
    service.decide({ tenantId: tenant.accountId, queueId, decision: "approve" }),
    { code: "ULO_REPLY_OWNER_APPROVAL_REQUIRED", status: 403 },
  );
  const result = await service.decide({
    tenantId: tenant.accountId,
    queueId,
    decision: "approve",
    ownerApproval: { tenantId: tenant.accountId, assertCurrent: async () => {} },
  });
  assert.equal(result.state, "sent");
  assert.equal(refreshes, 1);
  const durable = await db.prepare("SELECT access_expires_at FROM sessions WHERE id = ?").bind(handle).first();
  assert.ok(durable.access_expires_at > current + 3_500_000);
  assert.equal((await uloStore.getQueue({ tenantId: tenant.accountId, queueId })).state, "sent");
  assert.equal((await db.prepare("SELECT state FROM messaging_outbox").first()).state, "verified");
});

test("a license re-leased after its reply was queued: the real messaging layer never reaches the new holder", { skip: sqliteUnavailable ? "node:sqlite unavailable" : false }, async t => {
  for (const path of ["grok", "dashboard"]) {
    const db = createSqliteD1();
    db.exec(readMigrationSql());
    t.after(() => db.close());
    const now = () => Date.parse("2026-11-22T13:00:00.000Z");
    const at = new Date(now()).toISOString();
    const directory = createD1TenantDirectory({ db, storageKey: STORAGE_KEY, now });
    await directory.hydrate();
    const { accountId, organizationId } = directory.provisionForIdentity({ subjectId: "uno-ulo", walletAddress: `0x${"cd".repeat(20)}` });
    await directory.flush();
    const session = { tenantId: accountId, organizationId, subjectId: "uno-ulo", origin: ORIGIN, accessToken: "token" };
    const eligibility = uloUserId => ({ isEligible: true, unoOptedIn: true, uloOptedIn: true, uloUserId });
    const threads = { "conv-1": { leaseId: "lease-1", uloUserId: "ulo-old" }, "conv-2": { leaseId: "lease-2", uloUserId: "ulo-new" } };
    const targetOf = conversationId => ({ licenseId: "lic-1", leaseId: threads[conversationId].leaseId, conversationId, eligibility: eligibility(threads[conversationId].uloUserId) });
    let currentConversation = "conv-1";
    // The license resolves to its current lease; a conversation ID still reads its own history.
    const readOwnedMessagingTarget = async (_session, { conversationId } = {}) => targetOf(conversationId ?? currentConversation);
    const readMessagingConversation = async (_session, target) => ({
      conversation: { id: target.conversationId, licenseId: "lic-1", unoUserId: "uno-ulo", createdAt: at, updatedAt: at, ...threads[target.conversationId] },
      messages: [{ id: `in-${target.conversationId}`, conversationId: target.conversationId, senderUserId: threads[target.conversationId].uloUserId, body: "Help?", sentAt: at }],
      hasMore: false, isArchived: false, myOptIn: true, theirOptIn: true,
    });
    const sentTo = [];
    const store = memoryUloStore(now());
    const queueId = "r".repeat(43);
    await store.insertQueue({ tenantId: accountId, queueId, conversationId: "conv-1", licenseId: "lic-1", leaseId: "lease-1", page: 1,
      inboundMessageId: "in-conv-1", inboundPreview: "Help?", draftBody: "Your reward of $12 was paid.", draftSummary: "summary" });
    const service = createUloReplyAutomation({
      store, now, auditLog: null, getPreferences: async () => ({ uloReplyEnabled: true, uloReplyPaused: false }), listPollTenants: async () => [accountId],
      liveData: { readUnreadMessagingConversationPage: async () => ({ candidates: [] }), readMessagingConversationDirectory: async () => [], readOwnedMessagingTarget, readMessagingConversation },
      prepareDraft: async () => ({}), requireTenantSession: async () => session, authorizeAccount: () => {},
      messagingForTenantSession: (_session, sessions) => createDurableLicenseMessaging({
        now, sessions, readOwnedMessagingTarget, readMessagingConversation, outbox: createD1MessagingOutbox({ db, storageKey: STORAGE_KEY, now }),
        request: async (_path, options) => { sentTo.push(options.body.leaseId); throw new Error("no provider in this test"); },
      }),
      config: uloReplyGlobalConfig({ NODEHUB_ULO_REPLY_AUTOMATION: "1", NODEHUB_GROK_BOT_HMAC_SECRET: "secret-" + "x".repeat(40), NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: accountId }),
    });
    currentConversation = "conv-2";
    const authority = path === "grok" ? { hmacAuthorized: true } : { ownerApproval: { tenantId: accountId, assertCurrent: async () => {} } };
    await assert.rejects(service.decide({ tenantId: accountId, queueId, decision: "approve", ...authority }), { code: "ULO_REPLY_TARGET_CHANGED", status: 409 }, path);
    assert.deepEqual(sentTo, [], path);
    assert.equal((await store.getQueue({ tenantId: accountId, queueId })).state, "skipped", path);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM messaging_outbox WHERE state <> 'preview'").first()).n, 0, path);
  }
});
