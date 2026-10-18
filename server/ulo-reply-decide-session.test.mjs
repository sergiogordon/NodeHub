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
