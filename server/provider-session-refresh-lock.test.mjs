import assert from "node:assert/strict";
import { test } from "node:test";
import { createWalletSessions } from "./wallet-session.mjs";
import { ProviderError } from "./provider-http.mjs";

const origin = "http://localhost:5173";
const HANDLE_WIDTH = 43;
const account = { address: `0x${"ab".repeat(20)}` };
const subject = "refresh-lock-subject";
const tenantId = `acct_${"a".repeat(32)}`;
const organizationId = `org_${"b".repeat(32)}`;
const identity = () => ({
  id: subject,
  identities: [{
    id: `web3:ethereum:${account.address.toLowerCase()}`,
    provider: "web3",
    user_id: subject,
    identity_data: { sub: `web3:ethereum:${account.address.toLowerCase()}` },
  }],
});
const tokens = (overrides = {}) => ({
  access_token: "test-upstream-access",
  refresh_token: "test-upstream-refresh",
  expires_in: 3600,
  token_type: "bearer",
  user: { id: subject },
  ...overrides,
});

const tenantDirectory = {
  ensureSession: value => ({ changed: false, tenantId: value.tenantId, organizationId: value.organizationId ?? organizationId }),
  provisionForIdentity: () => { throw new Error("not called"); },
  resolveSession: value => value,
  publicSession: () => ({ accountId: tenantId, organizationId }),
  authorize: () => true,
};

function createLeaseStore({ now }) {
  const sessions = new Map();
  const control = new Map();

  return {
    challenges: new Map(),
    sessions,
    persist: () => {},
    async tryAcquireRefreshLease(id, owner, ttlMs = 15_000) {
      const current = control.get(id) ?? {
        needsReconnect: false,
        reconnectReason: null,
        lastRefreshAt: null,
        lastRefreshOutcome: null,
        leaseOwner: null,
        leaseExpiresAt: null,
      };
      if (current.needsReconnect) return { acquired: false, needsReconnect: true };
      const t = now();
      if (current.leaseOwner && current.leaseExpiresAt > t && current.leaseOwner !== owner) {
        return { acquired: false, needsReconnect: false };
      }
      control.set(id, { ...current, leaseOwner: owner, leaseExpiresAt: t + ttlMs });
      return { acquired: true, needsReconnect: false };
    },
    async releaseRefreshLease(id, owner) {
      const current = control.get(id);
      if (!current || current.leaseOwner !== owner) return;
      control.set(id, { ...current, leaseOwner: null, leaseExpiresAt: null });
    },
    async markSessionNeedsReconnect(id, reason) {
      const current = control.get(id) ?? {};
      control.set(id, {
        ...current,
        needsReconnect: true,
        reconnectReason: reason,
        lastRefreshAt: now(),
        lastRefreshOutcome: "failed_reconnect",
        leaseOwner: null,
        leaseExpiresAt: null,
      });
    },
    async recordSessionRefreshOutcome(id, outcome) {
      const current = control.get(id) ?? {};
      const clear = outcome === "refreshed" || outcome === "skipped_changed_token";
      control.set(id, {
        ...current,
        needsReconnect: outcome === "failed_reconnect" ? true : clear ? false : current.needsReconnect === true,
        reconnectReason: outcome === "failed_reconnect"
          ? (current.reconnectReason ?? "PROVIDER_REFRESH_REJECTED")
          : clear ? null : current.reconnectReason ?? null,
        lastRefreshAt: now(),
        lastRefreshOutcome: outcome,
        leaseOwner: clear ? null : current.leaseOwner,
        leaseExpiresAt: clear ? null : current.leaseExpiresAt,
      });
    },
    async reloadSessionTokens(id) {
      return sessions.get(id) ?? null;
    },
    async readSessionProviderHealth(id) {
      const row = control.get(id);
      if (!row) {
        return {
          needsReconnect: false,
          reconnectReason: null,
          lastRefreshAt: null,
          lastRefreshOutcome: null,
          leaseOwner: null,
          leaseExpiresAt: null,
        };
      }
      return {
        needsReconnect: row.needsReconnect === true,
        reconnectReason: row.reconnectReason ?? null,
        lastRefreshAt: row.lastRefreshAt ?? null,
        lastRefreshOutcome: row.lastRefreshOutcome ?? null,
        leaseOwner: row.leaseOwner ?? null,
        leaseExpiresAt: row.leaseExpiresAt ?? null,
      };
    },
    async listSessionsForProactiveRefresh({ leadMs, minRemainingMs, limit = 20 } = {}) {
      const t = now();
      const out = [];
      for (const [id, s] of sessions.entries()) {
        if (!s || !Number.isFinite(s.accessExpires) || !Number.isFinite(s.expires)) continue;
        if (s.expires <= t) continue;
        if (control.get(id)?.needsReconnect) continue;
        if (s.accessExpires <= t + leadMs && s.accessExpires > t + minRemainingMs) out.push({ id });
        if (out.length >= limit) break;
      }
      return out;
    },
  };
}

function seedSession(store, { time, refreshToken = "test-upstream-refresh", accessExpiresOffset = -1_000 } = {}) {
  const id = "r".repeat(HANDLE_WIDTH);
  const session = {
    origin,
    accessToken: "test-access",
    refreshToken,
    expires: time + 30 * 24 * 60 * 60 * 1000,
    accessExpires: time + accessExpiresOffset,
    refreshing: null,
    subjectId: subject,
    walletAddress: account.address,
    chainId: 1,
    tenantId,
    organizationId,
    lastActivityAt: time,
  };
  store.sessions.set(id, session);
  return { id, session };
}

test("many simultaneous refreshes under a D1 lease make exactly one upstream call", async () => {
  let time = Date.parse("2026-11-05T12:00:00Z");
  let refreshes = 0;
  let refreshStarted = 0;
  let releaseRefresh;
  const refreshGate = new Promise(resolve => { releaseRefresh = resolve; });
  const durable = {
    refreshToken: "test-upstream-refresh",
    accessToken: "test-access",
    accessExpires: time - 1_000,
  };
  const control = new Map();
  const audits = [];

  function makeIsolateStore() {
    const sessions = new Map();
    return {
      challenges: new Map(),
      sessions,
      persist: () => {},
      async tryAcquireRefreshLease(id, owner, ttlMs = 15_000) {
        const current = control.get(id) ?? { needsReconnect: false, leaseOwner: null, leaseExpiresAt: null };
        if (current.needsReconnect) return { acquired: false, needsReconnect: true };
        if (current.leaseOwner && current.leaseExpiresAt > time && current.leaseOwner !== owner) {
          return { acquired: false, needsReconnect: false };
        }
        control.set(id, { ...current, leaseOwner: owner, leaseExpiresAt: time + ttlMs, needsReconnect: false });
        return { acquired: true, needsReconnect: false };
      },
      async releaseRefreshLease(id, owner) {
        const current = control.get(id);
        if (!current || current.leaseOwner !== owner) return;
        control.set(id, { ...current, leaseOwner: null, leaseExpiresAt: null });
      },
      async markSessionNeedsReconnect() {},
      async recordSessionRefreshOutcome(id, outcome) {
        const current = control.get(id) ?? {};
        control.set(id, {
          ...current,
          needsReconnect: outcome === "failed_reconnect",
          lastRefreshAt: time,
          lastRefreshOutcome: outcome,
          leaseOwner: null,
          leaseExpiresAt: null,
        });
      },
      async reloadSessionTokens(id) {
        const session = sessions.get(id);
        if (!session) return null;
        session.refreshToken = durable.refreshToken;
        session.accessToken = durable.accessToken;
        session.accessExpires = durable.accessExpires;
        return session;
      },
      async readSessionProviderHealth(id) {
        const row = control.get(id);
        return {
          needsReconnect: row?.needsReconnect === true,
          reconnectReason: row?.reconnectReason ?? null,
          lastRefreshAt: row?.lastRefreshAt ?? null,
          lastRefreshOutcome: row?.lastRefreshOutcome ?? null,
          leaseOwner: row?.leaseOwner ?? null,
          leaseExpiresAt: row?.leaseExpiresAt ?? null,
        };
      },
      async listSessionsForProactiveRefresh() { return []; },
    };
  }

  const request = async (path, options) => {
    if (path.includes("grant_type=refresh_token")) {
      refreshStarted += 1;
      refreshes += 1;
      assert.equal(options.body.refresh_token, "test-upstream-refresh");
      await refreshGate;
      durable.refreshToken = "rotated-refresh";
      durable.accessToken = "rotated-access";
      durable.accessExpires = time + 3_600_000;
      return tokens({ access_token: "rotated-access", refresh_token: "rotated-refresh" });
    }
    if (path.endsWith("/user") || path.includes("/auth/v1/user")) return identity();
    throw new Error(`unexpected path ${path}`);
  };

  const stores = [makeIsolateStore(), makeIsolateStore(), makeIsolateStore(), makeIsolateStore()];
  const brokers = stores.map(store => createWalletSessions({
    origins: [origin],
    now: () => time,
    store,
    tenantDirectory,
    auditLog: { record: event => audits.push(event) },
    request,
  }));
  const id = "r".repeat(HANDLE_WIDTH);
  for (const store of stores) {
    store.sessions.set(id, {
      origin,
      accessToken: durable.accessToken,
      refreshToken: durable.refreshToken,
      expires: time + 30 * 24 * 60 * 60 * 1000,
      accessExpires: durable.accessExpires,
      refreshing: null,
      subjectId: subject,
      walletAddress: account.address,
      chainId: 1,
      tenantId,
      organizationId,
      lastActivityAt: time,
    });
  }

  const pending = Promise.all(brokers.map(broker => broker.requireTenantSession(tenantId)));
  for (let i = 0; i < 40 && refreshStarted === 0; i += 1) await new Promise(r => setTimeout(r, 5));
  assert.equal(refreshStarted, 1, "exactly one isolate should start the upstream refresh");
  releaseRefresh();
  await pending;

  assert.equal(refreshes, 1);
  for (const store of stores) {
    assert.equal(store.sessions.get(id).refreshToken, "rotated-refresh");
  }
  assert.equal(audits.filter(event => event.eventType === "session_refreshed").length, 1);
});

test("refresh skips upstream when D1's refresh token changed since load", async () => {
  let time = Date.parse("2026-11-05T12:00:00Z");
  let refreshes = 0;
  const store = createLeaseStore({ now: () => time });
  let reloadCount = 0;
  const originalReload = store.reloadSessionTokens.bind(store);
  store.reloadSessionTokens = async id => {
    reloadCount += 1;
    const session = store.sessions.get(id);
    if (session && reloadCount === 1) {
      session.refreshToken = "already-rotated-refresh";
      session.accessToken = "already-rotated-access";
      session.accessExpires = time + 3_600_000;
    }
    return originalReload(id);
  };
  const broker = createWalletSessions({
    origins: [origin],
    now: () => time,
    store,
    tenantDirectory,
    request: async path => {
      if (path.includes("grant_type=refresh_token")) {
        refreshes += 1;
        return tokens({ refresh_token: "should-not-be-used" });
      }
      if (path.endsWith("/user") || path.includes("/auth/v1/user")) return identity();
      throw new Error(`unexpected path ${path}`);
    },
  });
  seedSession(store, { time, refreshToken: "stale-refresh" });

  await broker.requireTenantSession(tenantId);
  assert.equal(refreshes, 0);
  assert.equal(store.sessions.get("r".repeat(HANDLE_WIDTH)).refreshToken, "already-rotated-refresh");
  assert.equal(store.sessions.get("r".repeat(HANDLE_WIDTH)).accessToken, "already-rotated-access");
});

test("refresh HTTP 400 marks needs-reconnect, audits an enum code, and stops tenant use", async () => {
  let time = Date.parse("2026-11-05T12:00:00Z");
  const store = createLeaseStore({ now: () => time });
  const audits = [];
  const broker = createWalletSessions({
    origins: [origin],
    now: () => time,
    store,
    tenantDirectory,
    auditLog: { record: event => audits.push(event) },
    request: async path => {
      if (path.includes("grant_type=refresh_token")) {
        throw new ProviderError("PROVIDER_HTTP_400", 400);
      }
      if (path.endsWith("/user") || path.includes("/auth/v1/user")) return identity();
      throw new Error(`unexpected path ${path}`);
    },
  });
  const { id, session } = seedSession(store, { time });

  await assert.rejects(broker.requireTenantSession(tenantId), { code: "PROVIDER_SESSION_RECONNECT_REQUIRED", status: 503 });

  const health = await store.readSessionProviderHealth(id);
  assert.equal(health.needsReconnect, true);
  assert.equal(health.reconnectReason, "PROVIDER_HTTP_400");
  assert.equal(store.sessions.get(id), session);
  assert.ok(session.expires > time);
  assert.equal(session.refreshToken, "test-upstream-refresh");

  const failed = audits.filter(event => event.eventType === "session_refresh_failed");
  assert.equal(failed.length, 1);
  assert.equal(failed[0].metadata.errorCode, "PROVIDER_HTTP_400");
  assert.equal(failed[0].metadata.origin, origin);
  assert.equal(JSON.stringify(failed[0]).includes("test-upstream-refresh"), false);
  assert.equal(JSON.stringify(failed[0]).includes("test-access"), false);

  await assert.rejects(broker.requireTenantSession(tenantId), { code: "PROVIDER_SESSION_RECONNECT_REQUIRED", status: 503 });

  const view = await broker.session({ origin, cookieHeader: `nodehub_session=${id}` });
  assert.equal(view.authenticated, true);
  assert.equal(view.providerSession.status, "reconnect_required");
  assert.equal(view.providerSession.reconnectReason, "PROVIDER_HTTP_400");
  assert.equal(JSON.stringify(view).includes("test-upstream"), false);
});

test("proactive cron refreshes through the same lease when under 15 minutes remain", async () => {
  let time = Date.parse("2026-11-05T12:00:00Z");
  let refreshes = 0;
  const store = createLeaseStore({ now: () => time });
  const broker = createWalletSessions({
    origins: [origin],
    now: () => time,
    store,
    tenantDirectory,
    request: async (path, options) => {
      if (path.includes("grant_type=refresh_token")) {
        refreshes += 1;
        assert.equal(options.body.refresh_token, "test-upstream-refresh");
        return tokens({ access_token: "cron-access", refresh_token: "cron-refresh" });
      }
      if (path.endsWith("/user") || path.includes("/auth/v1/user")) return identity();
      throw new Error(`unexpected path ${path}`);
    },
  });
  seedSession(store, { time, accessExpiresOffset: 10 * 60_000 });

  const result = await broker.refreshSessionsNearingExpiry();
  assert.equal(result.considered, 1);
  assert.equal(result.refreshed, 1);
  assert.equal(result.reconnect, 0);
  assert.equal(result.failed, 0);
  assert.equal(refreshes, 1);
  assert.equal(store.sessions.get("r".repeat(HANDLE_WIDTH)).refreshToken, "cron-refresh");
});

test("providerSession health never includes token material", async () => {
  let time = Date.parse("2026-11-05T12:00:00Z");
  const store = createLeaseStore({ now: () => time });
  const broker = createWalletSessions({
    origins: [origin],
    now: () => time,
    store,
    tenantDirectory,
    request: async () => { throw new Error("not called"); },
  });
  const { id, session } = seedSession(store, { time, accessExpiresOffset: 3_600_000 });
  await store.recordSessionRefreshOutcome(id, "refreshed");
  const health = await broker.providerSessionHealth(id, session);
  assert.equal(health.status, "connected");
  assert.ok(health.accessExpiresAt);
  assert.ok(health.lastRefreshAt);
  assert.equal(health.lastRefreshOutcome, "refreshed");
  assert.equal(health.reconnectReason, null);
  assert.equal(JSON.stringify(health).includes("test-upstream"), false);
  assert.equal(JSON.stringify(health).includes("test-access"), false);
});
