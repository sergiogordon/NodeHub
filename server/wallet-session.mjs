import { createHash, randomBytes } from "node:crypto";
import { getAddress, recoverMessageAddress } from "viem";
import { createSiweMessage } from "viem/siwe";
import { ProviderError } from "./provider-http.mjs";
import { createWalletSessionStore } from "./wallet-session-store.mjs";
import { createTenantDirectory } from "./tenant-directory.mjs";
import { assertSessionStore, assertTenantDirectory } from "./storage/contract.mjs";

const CHALLENGE_TTL = 300000;
const SESSION_TTL = 8 * 3600000;
const REMEMBERED_SESSION_TTL = 30 * 24 * 3600000;
const SESSION_IDLE_TTL = 7 * 24 * 3600000;
const REMEMBER_STATEMENT = " Remember this device for up to 30 days. Sessions expire after 7 days of inactivity.";
// The most records one isolate will create before refusing with a 429.
//
// This is no longer a deployment-wide bound. While the D1 store hydrated the
// whole live set, `challenges.size` *was* the deployment's live set, so this
// number capped the deployment at 256 live challenges and 256 live sessions. The
// store now reads one record per handle and keeps its own per-isolate working set
// at `WORKING_SET_CAP` (128, `server/storage/d1-session-store.mjs`), evicting the
// oldest clean entries, so this check is no longer what bounds the deployment —
// and it has to stay above that cap, or a full cache would refuse a sign-in for a
// user who did nothing wrong.
//
// 256 is kept because it still means two things that do not depend on hydration:
// it is the write cap the file-backed adapters enforce for the Node profile
// (`MAX_SESSIONS`/`MAX_CHALLENGES` in `./wallet-session-store.mjs`), and as a
// backstop it now reads "this isolate is holding 256 records whose writes have not
// landed", which is storage backing up, not normal traffic.
const CAPACITY = 256;
const handle = () => randomBytes(32).toString("base64url");
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const cookieName = (origin, kind) => `${origin.startsWith("https:") ? "__Host-" : ""}nodehub_${kind}`;

function cookie(origin, kind, value, seconds) {
  return `${cookieName(origin, kind)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${origin.startsWith("https:") ? "; Secure" : ""}`;
}
function readCookie(origin, kind, header = "") {
  const values = header.split(";").map(p => p.trim()).filter(p => p.startsWith(`${cookieName(origin, kind)}=`));
  if (values.length > 1) throw new ProviderError("SESSION_COOKIE_AMBIGUOUS", 401);
  const value = values[0]?.split("=")[1];
  if (value && !tokenPattern.test(value)) throw new ProviderError("SESSION_COOKIE_INVALID", 401);
  return value ?? null;
}

// /user is authenticated by the upstream. Do not authorize using user_metadata.
export function assertWalletIdentity(user, walletAddress, expectedSubject) {
  if (!user || typeof user.id !== "string" || !user.id || (expectedSubject && user.id !== expectedSubject)) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
  const walletSubject = `web3:ethereum:${walletAddress.toLowerCase()}`;
  const identity = user.identities?.find(i => i.provider === "web3"
    && i.identity_data?.sub === walletSubject && i.id === walletSubject);
  if (!identity || identity.user_id !== user.id) throw new ProviderError("UPSTREAM_WALLET_BINDING_UNVERIFIED", 401);
  return user.id;
}

function validTokens(value, now) {
  if (!value || typeof value.access_token !== "string" || !value.access_token || typeof value.refresh_token !== "string" || !value.refresh_token || value.token_type?.toLowerCase() !== "bearer" || !Number.isFinite(value.expires_in) || value.expires_in <= 0) throw new ProviderError("UPSTREAM_SESSION_INVALID");
  return { accessToken: value.access_token, refreshToken: value.refresh_token, accessExpires: now + value.expires_in * 1000 };
}

export function createWalletSessions({ request, origins, now = Date.now, store = createWalletSessionStore(), authSecurityStore = null, tenantDirectory = createTenantDirectory({ now }), auditLog = null }) {
  // Shared with the storage adapters so the store and directory contracts have
  // exactly one definition instead of one per call site.
  assertSessionStore(store);
  assertTenantDirectory(tenantDirectory);
  // Optional: the Node profile may run without a trail. A recorder that is
  // supplied but is not one is a wiring error rather than a rotation nobody
  // hears about.
  if (auditLog !== null && auditLog !== undefined && typeof auditLog.record !== "function") throw new Error("WALLET_SESSION_AUDIT_INVALID");
  if (authSecurityStore !== null && (!authSecurityStore || typeof authSecurityStore.consumeLoginAttempt !== "function" || typeof authSecurityStore.touchSession !== "function")) {
    throw new Error("WALLET_AUTH_SECURITY_STORE_INVALID");
  }
  const challenges = store.challenges;
  const sessions = store.sessions;
  const attempts = new Map();
  const persist = () => {
    try { store.persist(); }
    catch { throw new ProviderError("SESSION_STORAGE_UNAVAILABLE", 503); }
  };
  function validateOrigin(origin) {
    if (!origins.includes(origin)) throw new ProviderError("AUTH_ORIGIN_INVALID", 403);
    return new URL(origin);
  }
  function purge() {
    let changed = false;
    for (const [key, c] of challenges) if (c.expires <= now()) { challenges.delete(key); changed = true; }
    for (const [key, s] of sessions) if (s.expires <= now()) { sessions.delete(key); changed = true; }
    for (const [key, a] of attempts) if (a.expires <= now()) attempts.delete(key);
    if (changed) persist();
  }
  async function limit(clientId) {
    purge();
    if (authSecurityStore) {
      let count;
      try { count = await authSecurityStore.consumeLoginAttempt(clientId, now()); }
      catch { throw new ProviderError("AUTH_RATE_LIMIT_UNAVAILABLE", 503); }
      if (!Number.isSafeInteger(count) || count < 1) throw new ProviderError("AUTH_RATE_LIMIT_UNAVAILABLE", 503);
      if (count > 15) throw new ProviderError("AUTH_RATE_LIMITED", 429);
      return;
    }
    const key = typeof clientId === "string" && clientId.length <= 256 ? clientId : "unknown";
    if (!attempts.has(key) && attempts.size >= 1024) throw new ProviderError("AUTH_RATE_LIMITED", 429);
    const rate = attempts.get(key) ?? { count: 0, expires: now() + 60000 };
    rate.count += 1;
    attempts.set(key, rate);
    if (rate.count > 15) throw new ProviderError("AUTH_RATE_LIMITED", 429);
  }
  const view = (s, health = null) => {
    if (!s) {
      return {
        authenticated: false,
        source: "unetwork",
        walletAddress: null,
        chainId: null,
        expiresAt: null,
        providerSession: null,
      };
    }
    const tenant = tenantDirectory.publicSession(s);
    const accessExpiresAt = Number.isFinite(s.accessExpires) ? new Date(s.accessExpires).toISOString() : null;
    const providerSession = {
      status: health?.needsReconnect ? "reconnect_required" : "connected",
      accessExpiresAt,
      lastRefreshAt: health?.lastRefreshAt ? new Date(health.lastRefreshAt).toISOString() : null,
      lastRefreshOutcome: health?.lastRefreshOutcome ?? null,
      reconnectReason: health?.needsReconnect ? (health.reconnectReason ?? "PROVIDER_REFRESH_REJECTED") : null,
    };
    return {
      authenticated: true,
      source: "unetwork",
      walletAddress: s.walletAddress,
      chainId: s.chainId,
      expiresAt: new Date(s.expires).toISOString(),
      providerSession,
      ...tenant,
    };
  };

  function ensureTenant(s) {
    const ensured = tenantDirectory.ensureSession(s);
    if (ensured.changed || s.tenantId !== ensured.tenantId || s.organizationId !== ensured.organizationId) {
      s.tenantId = ensured.tenantId;
      s.organizationId = ensured.organizationId;
      persist();
    }
    tenantDirectory.resolveSession(s);
    return s;
  }

  async function challenge({ origin, address, chainId, rememberDevice = false, clientId = "loopback", cookieHeader }) {
    const url = validateOrigin(origin);
    if (typeof rememberDevice !== "boolean") throw new ProviderError("AUTH_REMEMBER_DEVICE_INVALID", 400);
    await limit(clientId);
    let walletAddress;
    try { walletAddress = getAddress(address); } catch { throw new ProviderError("WALLET_ADDRESS_INVALID", 400); }
    if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new ProviderError("WALLET_CHAIN_INVALID", 400);
    const old = readCookie(origin, "challenge", cookieHeader);
    const oldChallenge = old ? challenges.get(old) : undefined;
    // A replacement frees the handle it replaces, so the refusal is measured on
    // the size this request would leave behind rather than the size it arrived
    // with: a browser replacing a challenge this isolate already holds is still
    // admitted, and a refusal happens before anything is mutated.
    const held = old && challenges.has(old) ? 1 : 0;
    if (challenges.size - held >= CAPACITY) throw new ProviderError("AUTH_CAPACITY", 429);
    if (old) {
      // The handle being replaced was issued by whichever isolate answered the
      // previous POST, so this isolate usually never loaded the row: a local
      // delete alone leaves the replaced challenge in D1 until its own TTL. A
      // store that can say "this handle is gone" is told so explicitly; the
      // in-memory and file stores persist the whole state and are exact without it.
      //
      // The store is told first: if it refuses, nothing has been mutated and the
      // handle is still the live one. The D1 adapter revokes the handle from its
      // own working set as part of this call.
      if (typeof store.revokeChallenge === "function") store.revokeChallenge(old);
      challenges.delete(old);
    }
    const id = handle();
    const issuedAt = now();
    const expires = issuedAt + CHALLENGE_TTL;
    // Unetwork's authentication audience is fixed; the relying NodeHub origin
    // remains explicit in the signed statement/resources and cookie-bound state.
    // GoTrue preserves address casing in its provider subject. Use the same
    // canonical lowercase address as Unetwork/U-Dash, not an alternate account.
    const message = createSiweMessage({ domain: "unitynodes.io", uri: "https://unitynodes.io", address: walletAddress, chainId, version: "1", nonce: randomBytes(16).toString("hex"), issuedAt: new Date(issuedAt), notBefore: new Date(issuedAt), expirationTime: new Date(expires), statement: `Sign in to NodeHub at ${url.origin} to view my Unetwork account.${rememberDevice ? REMEMBER_STATEMENT : ""}`, resources: [`${url.origin}/`] })
      // viem always formats EIP-55, even when given a lowercase address.
      .replace(`\n${walletAddress}\n`, `\n${walletAddress.toLowerCase()}\n`);
    challenges.set(id, { origin, walletAddress, chainId, message, expires });
    try { persist(); }
    catch (error) {
      challenges.delete(id);
      if (oldChallenge) challenges.set(old, oldChallenge);
      throw error;
    }
    return { message, expiresAt: new Date(expires).toISOString(), setCookie: cookie(origin, "challenge", id, 300) };
  }

  async function verify({ origin, message, signature, cookieHeader, clientId = "loopback" }) {
    validateOrigin(origin);
    await limit(clientId);
    const id = readCookie(origin, "challenge", cookieHeader);
    let c = challenges.get(id);
    // The challenge was issued by whichever isolate answered the POST, and this
    // isolate may have hydrated before it existed — a stored adapter can read the
    // one row back, and that read is what separates a valid challenge from an
    // expired one. A miss is still a failure; it is just no longer assumed to be.
    if (!c && id && typeof store.loadChallenge === "function") {
      await store.loadChallenge(id);
      c = challenges.get(id);
    }
    if (!c || c.expires <= now() || c.origin !== origin || c.message !== message) throw new ProviderError("SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID", 400);
    challenges.delete(id); // atomically consume before any asynchronous work
    persist(); // consumption must survive failed exchanges and process restarts
    let recovered;
    try { recovered = await recoverMessageAddress({ message, signature }); } catch { throw new ProviderError("WALLET_SIGNATURE_INVALID", 400); }
    if (recovered.toLowerCase() !== c.walletAddress.toLowerCase()) throw new ProviderError("WALLET_SIGNATURE_MISMATCH", 400);
    if (sessions.size >= CAPACITY) throw new ProviderError("AUTH_CAPACITY", 429);
    const payload = await request("/auth/v1/token?grant_type=web3", { method: "POST", body: { chain: "ethereum", message, signature } });
    const tokens = validTokens(payload, now());
    let subjectId;
    let tenant;
    try {
      const user = await request("/auth/v1/user", { accessToken: tokens.accessToken });
      subjectId = assertWalletIdentity(user, c.walletAddress, payload.user?.id);
      tenant = tenantDirectory.provisionForIdentity({ subjectId, walletAddress: c.walletAddress });
    } catch (error) {
      await request("/auth/v1/logout?scope=local", { method: "POST", accessToken: tokens.accessToken }).catch(() => {});
      throw error;
    }
    const old = readCookie(origin, "session", cookieHeader);
    if (old) {
      if (typeof store.loadSession === "function") await store.loadSession(old);
      sessions.delete(old);
    }
    const sessionHandle = handle();
    // The preference is signed and persisted inside the server-issued SIWE
    // message, so verify-time payloads cannot lengthen a default session.
    // Session activity metadata is tracked separately by each storage adapter.
    const sessionTtl = c.message.includes(`to view my Unetwork account.${REMEMBER_STATEMENT}\n`) ? REMEMBERED_SESSION_TTL : SESSION_TTL;
    const signedInAt = now();
    const s = { ...tokens, origin, subjectId, walletAddress: c.walletAddress, chainId: c.chainId, tenantId: tenant.accountId, organizationId: tenant.organizationId, expires: signedInAt + sessionTtl, lastActivityAt: signedInAt, refreshing: null };
    sessions.set(sessionHandle, s);
    try { persist(); }
    catch (error) {
      sessions.delete(sessionHandle);
      await request("/auth/v1/logout?scope=local", { method: "POST", accessToken: s.accessToken }).catch(() => {});
      throw error;
    }
    return { ...view(s), setCookies: [cookie(origin, "session", sessionHandle, sessionTtl / 1000), cookie(origin, "challenge", "", 0)] };
  }

  // Shared with PR #41: this synchronous guard queues no writes and can be
  // called immediately before publishing after the final durable flush.
  function assertCurrentSession({ origin, cookieHeader }, expected) {
    validateOrigin(origin);
    const id = readCookie(origin, "session", cookieHeader);
    const s = sessions.get(id);
    if (!s || s !== expected || s.origin !== origin || s.refreshing || !Number.isFinite(s.expires) || !Number.isFinite(s.accessExpires) || s.expires <= now() || s.accessExpires <= now()) throw new ProviderError("SIGN_IN_REQUIRED", 401);
    tenantDirectory.resolveSession(s);
    return s;
  }

  function currentSession(context) {
    const id = readCookie(context.origin, "session", context.cookieHeader);
    return assertCurrentSession(context, sessions.get(id));
  }

  async function assertActive(id, s, origin, { touch = false } = {}) {
    let active = Boolean(s && sessions.get(id) === s && s.origin === origin && Number.isFinite(s.expires) && s.expires > now());
    if (active && touch && authSecurityStore) {
      const activityTime = now();
      try { active = await authSecurityStore.touchSession(id, activityTime, SESSION_IDLE_TTL); }
      catch { throw new ProviderError("SESSION_STORAGE_UNAVAILABLE", 503); }
      if (active) s.lastActivityAt = activityTime;
    } else if (active && !touch && typeof store.isSessionActive === "function") {
      active = await store.isSessionActive(id);
    } else if (active && touch) {
      const activityTime = now();
      // File-backed sessions created before this field existed have no reliable
      // last-use timestamp. End those sessions once so an unknown idle interval
      // cannot be treated as fresh activity after upgrade.
      const previousActivity = Number.isFinite(s.lastActivityAt) ? s.lastActivityAt : null;
      if (previousActivity === null || activityTime - previousActivity >= SESSION_IDLE_TTL) active = false;
      else {
        s.lastActivityAt = activityTime;
        persist();
      }
    }
    if (!active) {
      if (s && s.origin === origin && sessions.get(id) === s) { sessions.delete(id); persist(); }
      throw new ProviderError("SIGN_IN_REQUIRED", 401);
    }
    // The storage check itself can suspend across expiry or local logout.
    if (sessions.get(id) !== s || s.expires <= now()) {
      if (sessions.get(id) === s) { sessions.delete(id); persist(); }
      throw new ProviderError("SIGN_IN_REQUIRED", 401);
    }
  }

  const ACCESS_REFRESH_LEAD_MS = 60_000;
  const ACCESS_MIN_REMAINING_MS = 30_000;
  const ACCESS_PROACTIVE_LEAD_MS = 15 * 60_000;
  const REFRESH_LEASE_TTL_MS = 20_000;
  const REFRESH_WAIT_MS = 50;
  const REFRESH_WAIT_MAX_MS = 8_000;

  function isHardRefreshFailure(error) {
    // Only provider/upstream refresh rejects. Do not treat tenant-directory or
    // local 401s (e.g. TENANT_NOT_FOUND) as a hard refresh failure.
    const code = typeof error?.code === "string" ? error.code : "";
    return code === "PROVIDER_HTTP_400"
      || code === "PROVIDER_HTTP_401"
      || code === "UPSTREAM_SESSION_INVALID"
      || code === "UPSTREAM_SUBJECT_MISMATCH"
      || code === "UPSTREAM_WALLET_BINDING_UNVERIFIED"
      || code === "PROVIDER_SESSION_RECONNECT_REQUIRED";
  }

  function refreshFailureCode(error) {
    const code = typeof error?.code === "string" ? error.code : "";
    if (code === "PROVIDER_HTTP_400" || error?.status === 400) return "PROVIDER_HTTP_400";
    if (code === "PROVIDER_HTTP_401" || error?.status === 401) return "PROVIDER_HTTP_401";
    if (code === "UPSTREAM_SESSION_INVALID") return "UPSTREAM_SESSION_INVALID";
    if (code === "PROVIDER_SESSION_RECONNECT_REQUIRED") return "PROVIDER_SESSION_RECONNECT_REQUIRED";
    if (/^[A-Z0-9_]{1,64}$/.test(code)) return code;
    return "PROVIDER_REFRESH_REJECTED";
  }

  async function readProviderHealth(id) {
    if (typeof store.readSessionProviderHealth !== "function") return null;
    try { return await store.readSessionProviderHealth(id); }
    catch { return null; }
  }

  async function waitForRefreshLease(id, owner) {
    const deadline = now() + REFRESH_WAIT_MAX_MS;
    while (now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, REFRESH_WAIT_MS));
      const health = await readProviderHealth(id);
      if (health?.needsReconnect) return { needsReconnect: true };
      if (!health?.leaseOwner || health.leaseOwner === owner || (health.leaseExpiresAt ?? 0) <= now()) {
        return { needsReconnect: false };
      }
      if (typeof store.reloadSessionTokens === "function") {
        const reloaded = await store.reloadSessionTokens(id);
        if (reloaded && reloaded.accessExpires > now() + ACCESS_MIN_REMAINING_MS) {
          return { needsReconnect: false, adopted: true };
        }
      }
    }
    return { needsReconnect: false, timedOut: true };
  }

  /**
   * Rotate provider credentials when the access token is near expiry.
   *
   * Same-isolate callers still share one in-flight promise. Across Worker
   * isolates a D1 lease (migration 0054) elects a single refresher. The winner
   * re-reads D1 immediately before the upstream grant so a stale refresh token
   * is never replayed; losers wait, reload, and skip upstream when the durable
   * refresh material already changed. A hard upstream failure (HTTP 400/401)
   * marks the row needs-reconnect instead of silently leaving a warm-looking
   * session that every automation call fails against.
   */
  async function refreshProviderSessionIfNeeded(id, s, origin, { revokeOnFailure = true, flushDurable = false, leadMs = ACCESS_REFRESH_LEAD_MS } = {}) {
    if (!Number.isFinite(s.accessExpires)) throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
    if (s.accessExpires > now() + leadMs) return;

    const priorHealth = await readProviderHealth(id);
    if (priorHealth?.needsReconnect) {
      throw new ProviderError("PROVIDER_SESSION_RECONNECT_REQUIRED", 503);
    }

    if (!s.refreshing) s.refreshing = (async () => {
      const owner = randomBytes(16).toString("hex");
      let leaseHeld = false;
      let rotated;
      try {
        if (typeof store.tryAcquireRefreshLease === "function") {
          let lease = await store.tryAcquireRefreshLease(id, owner, REFRESH_LEASE_TTL_MS);
          if (lease.needsReconnect) throw new ProviderError("PROVIDER_SESSION_RECONNECT_REQUIRED", 503);
          if (!lease.acquired) {
            const waited = await waitForRefreshLease(id, owner);
            if (waited.needsReconnect) throw new ProviderError("PROVIDER_SESSION_RECONNECT_REQUIRED", 503);
            if (typeof store.reloadSessionTokens === "function") {
              await store.reloadSessionTokens(id);
            }
            if (s.accessExpires > now() + ACCESS_MIN_REMAINING_MS) {
              if (typeof store.recordSessionRefreshOutcome === "function") {
                await store.recordSessionRefreshOutcome(id, "skipped_changed_token");
              }
              return;
            }
            lease = await store.tryAcquireRefreshLease(id, owner, REFRESH_LEASE_TTL_MS);
            if (lease.needsReconnect) throw new ProviderError("PROVIDER_SESSION_RECONNECT_REQUIRED", 503);
            if (!lease.acquired) throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
          }
          leaseHeld = true;
        }

        // Winner: re-read durable tokens. If another isolate already rotated
        // while we waited for the lease write, adopt and skip upstream.
        const refreshBefore = s.refreshToken;
        if (typeof store.reloadSessionTokens === "function") {
          await store.reloadSessionTokens(id);
          if (s.refreshToken !== refreshBefore && s.accessExpires > now() + ACCESS_MIN_REMAINING_MS) {
            if (typeof store.recordSessionRefreshOutcome === "function") {
              await store.recordSessionRefreshOutcome(id, "skipped_changed_token");
            }
            return;
          }
        }

        if (s.accessExpires > now() + leadMs) return;

        try {
          const p = await request("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: s.refreshToken } });
          rotated = validTokens(p, now());
          const user = await request("/auth/v1/user", { accessToken: rotated.accessToken });
          assertWalletIdentity(user, s.walletAddress, s.subjectId);
          // Do not let a token response mutate the cached session until the
          // provider confirms that the rotated bearer still represents the
          // wallet identity already bound to this session. In particular,
          // requireTenantSession opts out of revocation on refresh failure, so
          // an identity mismatch must leave its cached credentials untouched.
          Object.assign(s, rotated);
          tenantDirectory.resolveSession(s);
          await assertActive(id, s, origin);
          persist();
          if (flushDurable && typeof store.flush === "function") await store.flush();
          if (typeof store.recordSessionRefreshOutcome === "function") {
            await store.recordSessionRefreshOutcome(id, "refreshed");
          }
          auditLog?.record({
            eventType: "session_refreshed",
            accountId: s.tenantId ?? null,
            metadata: { origin },
          });
        } catch (error) {
          if (isHardRefreshFailure(error)) {
            const errorCode = refreshFailureCode(error);
            if (typeof store.markSessionNeedsReconnect === "function") {
              await store.markSessionNeedsReconnect(id, errorCode);
            }
            auditLog?.record({
              eventType: "session_refresh_failed",
              accountId: s.tenantId ?? null,
              metadata: { origin, errorCode },
            });
            // TODO(ops-alert): wire session_refresh_failed to the operator alert
            // path when one exists. Do not invent a phone/SMS channel here.
            console.error(JSON.stringify({
              event: "session_refresh_failed",
              accountId: typeof s.tenantId === "string" ? s.tenantId : null,
              errorCode,
            }));
            if (typeof store.recordSessionRefreshOutcome === "function") {
              await store.recordSessionRefreshOutcome(id, "failed_reconnect");
            }
            if (revokeOnFailure) {
              sessions.delete(id);
              if (rotated) await request("/auth/v1/logout?scope=local", { method: "POST", accessToken: rotated.accessToken }).catch(() => {});
              persist();
              // Browser path: session cookie is gone; keep the original provider
              // code so existing sign-in flows stay compatible.
              throw error;
            }
            throw new ProviderError("PROVIDER_SESSION_RECONNECT_REQUIRED", 503);
          }
          if (typeof store.recordSessionRefreshOutcome === "function") {
            await store.recordSessionRefreshOutcome(id, "failed_transient");
          }
          if (revokeOnFailure) {
            sessions.delete(id);
            if (rotated) await request("/auth/v1/logout?scope=local", { method: "POST", accessToken: rotated.accessToken }).catch(() => {});
            persist();
          }
          throw error;
        }
      } finally {
        if (leaseHeld && typeof store.releaseRefreshLease === "function") {
          try { await store.releaseRefreshLease(id, owner); }
          catch { /* lease TTL recovers */ }
        }
        s.refreshing = null;
      }
    })();
    await s.refreshing;
  }

  async function providerSessionHealth(id, s = null) {
    const health = id ? await readProviderHealth(id) : null;
    const accessExpires = s?.accessExpires ?? health?.accessExpiresAt ?? null;
    return {
      status: health?.needsReconnect ? "reconnect_required" : "connected",
      accessExpiresAt: Number.isFinite(accessExpires) ? new Date(accessExpires).toISOString() : null,
      lastRefreshAt: health?.lastRefreshAt ? new Date(health.lastRefreshAt).toISOString() : null,
      lastRefreshOutcome: health?.lastRefreshOutcome ?? null,
      reconnectReason: health?.needsReconnect ? (health.reconnectReason ?? "PROVIDER_REFRESH_REJECTED") : null,
    };
  }

  function sessionHandleFor(s) {
    for (const [id, value] of sessions.entries()) {
      if (value === s) return id;
    }
    return null;
  }

  async function providerSessionForSession(s) {
    return providerSessionHealth(sessionHandleFor(s), s);
  }

  /**
   * Cron path: refresh sessions whose access token has under 15 minutes left,
   * through the same per-session lease as interactive refresh.
   */
  async function refreshSessionsNearingExpiry({ leadMs = ACCESS_PROACTIVE_LEAD_MS, limit = 20 } = {}) {
    if (typeof store.listSessionsForProactiveRefresh !== "function") return { considered: 0, refreshed: 0, reconnect: 0, failed: 0 };
    const due = await store.listSessionsForProactiveRefresh({ leadMs, minRemainingMs: ACCESS_MIN_REMAINING_MS, limit });
    let refreshed = 0;
    let reconnect = 0;
    let failed = 0;
    for (const row of due) {
      try {
        let s = sessions.get(row.id);
        if (!s && typeof store.loadSession === "function") {
          await store.loadSession(row.id);
          s = sessions.get(row.id);
        }
        if (!s) continue;
        await refreshProviderSessionIfNeeded(row.id, s, s.origin, {
          revokeOnFailure: false,
          flushDurable: true,
          leadMs,
        });
        refreshed += 1;
      } catch (error) {
        if (error?.code === "PROVIDER_SESSION_RECONNECT_REQUIRED") reconnect += 1;
        else failed += 1;
      }
    }
    return { considered: due.length, refreshed, reconnect, failed };
  }


  async function requireSession({ origin, cookieHeader }) {
    validateOrigin(origin);
    purge();
    const id = readCookie(origin, "session", cookieHeader);
    let s = sessions.get(id);
    if (!s && id && typeof store.loadSession === "function") {
      await store.loadSession(id);
      s = sessions.get(id);
    }
    await assertActive(id, s, origin, { touch: true });
    // A session records the tenant it was provisioned into, but the tenant's own
    // rows are loaded per isolate and `ensureTenant` resolves them synchronously,
    // failing closed with TENANT_NOT_FOUND. Read the tenant back first whenever
    // this isolate does not have it, or a session written by another isolate
    // authenticates and then fails on its first authorized read.
    if (s.tenantId && typeof tenantDirectory.loadTenant === "function") await tenantDirectory.loadTenant(s.tenantId);
    await assertActive(id, s, origin);
    ensureTenant(s);
    await refreshProviderSessionIfNeeded(id, s, origin);
    // A logout may have completed while an existing refresh was awaited.
    await assertActive(id, s, origin);
    assertCurrentSession({ origin, cookieHeader }, s);
    return s;
  }

  /**
   * Resolve a tenant's provider session for a server-initiated operation.
   * Public dispenser requests do not carry an authenticated browser cookie, so
   * the only safe source is a session already bound to the tenant in durable
   * storage. The access token never crosses the HTTP response boundary.
   */
  async function requireTenantSession(tenantId) {
    if (typeof tenantId !== "string" || !/^acct_[A-Za-z0-9_-]{32,64}$/.test(tenantId)) throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
    purge();
    let candidates = [...sessions.entries()].filter(([, value]) => value?.tenantId === tenantId && value.expires > now());
    if (candidates.length === 0 && typeof store.loadSessionByTenant === "function") {
      const loaded = await store.loadSessionByTenant(tenantId);
      if (loaded?.id && loaded.session) {
        sessions.set(loaded.id, loaded.session);
        candidates = [[loaded.id, loaded.session]];
      }
    }
    candidates.sort((left, right) => (right[1].accessExpires ?? 0) - (left[1].accessExpires ?? 0));
    const candidateEntry = candidates[0];
    const candidateId = candidateEntry?.[0];
    const candidate = candidateEntry?.[1];
    if (!candidate || !candidateId || !Number.isFinite(candidate.expires) || candidate.expires <= now()) throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
    if (typeof tenantDirectory.loadTenant === "function") await tenantDirectory.loadTenant(tenantId);
    // Tenant loading is asynchronous. A concurrent logout can revoke the
    // handle while it is in flight; never let the captured bearer cross the
    // provider boundary after that local revocation has completed.
    if (sessions.get(candidateId) !== candidate || candidate.expires <= now()) throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
    // A warm Worker may still cache a handle another Worker logged out.
    // Use the same direct durable revocation check as browser requireSession.
    try { await assertActive(candidateId, candidate, candidate.origin, { touch: true }); }
    catch (error) { if (error.code === "SIGN_IN_REQUIRED") throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503); throw error; }
    const tenantHealth = await readProviderHealth(candidateId);
    if (tenantHealth?.needsReconnect) throw new ProviderError("PROVIDER_SESSION_RECONNECT_REQUIRED", 503);
    try { await refreshProviderSessionIfNeeded(candidateId, candidate, candidate.origin, { revokeOnFailure: false, flushDurable: true }); }
    catch (error) {
      if (error?.code === "PROVIDER_SESSION_RECONNECT_REQUIRED") throw error;
      throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
    }
    await assertActive(candidateId, candidate, candidate.origin).catch(error => {
      if (error.code === "SIGN_IN_REQUIRED") throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
      throw error;
    });
    if (!Number.isFinite(candidate.accessExpires) || candidate.accessExpires <= now() + ACCESS_MIN_REMAINING_MS) throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
    ensureTenant(candidate);
    if (candidate.tenantId !== tenantId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
    return candidate;
  }

  async function session(context) {
    let s, id;
    try {
      s = await requireSession(context);
      id = readCookie(context.origin, "session", context.cookieHeader);
      // Browser bootstrap must not announce a remembered login whose bearer
      // the provider has already revoked, even before its advertised TTL ends.
      const user = await request("/auth/v1/user", { accessToken: s.accessToken });
      assertWalletIdentity(user, s.walletAddress, s.subjectId);
      await assertActive(id, s, context.origin);
      assertCurrentSession(context, s);
      const health = await readProviderHealth(id);
      return view(s, health);
    }
    catch (error) {
      // Hard provider reconnect: keep the NodeHub cookie so the UI can show
      // "Reconnect Unetwork" without treating the user as fully signed out.
      if (error?.code === "PROVIDER_SESSION_RECONNECT_REQUIRED") {
        id = id || readCookie(context.origin, "session", context.cookieHeader);
        s = s || sessions.get(id);
        if (s) {
          const health = (await readProviderHealth(id)) ?? {
            needsReconnect: true,
            reconnectReason: "PROVIDER_REFRESH_REJECTED",
            lastRefreshAt: null,
            lastRefreshOutcome: "failed_reconnect",
          };
          return view(s, { ...health, needsReconnect: true });
        }
      }
      if (error.status === 401 && s && sessions.get(id) === s) {
        sessions.delete(id); persist();
        await request("/auth/v1/logout?scope=local", { method: "POST", accessToken: s.accessToken }).catch(() => {});
      }
      if (error.status === 401) return view(null);
      throw error;
    }
  }

  async function logout({ origin, cookieHeader }) {
    validateOrigin(origin);
    const id = readCookie(origin, "session", cookieHeader);
    let s = sessions.get(id);
    // Sign-out has to see the row before it can remove it: the DELETE this queues
    // is computed against the accepted baseline, and a session this isolate never
    // loaded is not in that baseline, so the upstream session would outlive the
    // sign-out. Reading it back is what makes the revocation real.
    if (!s && id && typeof store.loadSession === "function") {
      await store.loadSession(id);
      s = sessions.get(id);
    }
    sessions.delete(id);
    try { persist(); }
    catch (error) {
      if (s) sessions.set(id, s);
      throw error;
    }
    let revoked = true;
    if (s?.origin === origin) {
      // Wait for an in-flight rotation before revoking the latest token.
      await s.refreshing?.catch(() => {});
      try { await request("/auth/v1/logout?scope=local", { method: "POST", accessToken: s.accessToken }); }
      catch { revoked = false; }
    }
    // The account the removed session was bound to, read off the row this
    // sign-out just loaded back rather than inferred from the request. It is the
    // same `tenantId` the exchange writes, the refresh path audits and
    // `requireSession` authorizes from; a session that resolves to no tenant
    // names no account. It is scope for the trail — the request boundary strips
    // it from the reply — so the anonymous sign-out view stays anonymous.
    return {
      ...view(null),
      accountId: s?.tenantId ?? null,
      upstreamRevoked: revoked,
      setCookies: [cookie(origin, "session", "", 0), cookie(origin, "challenge", "", 0)],
    };
  }

  function confirmationSessionKey(context, expected) {
    assertCurrentSession(context, expected);
    // Bind confirmations across isolates to the server-issued browser session.
    // Only its one-way digest leaves this boundary, never the cookie or bearer.
    return createHash("sha256").update(JSON.stringify([context.origin, readCookie(context.origin, "session", context.cookieHeader)])).digest("hex");
  }

  function assertCurrentTenantSession(tenantId, expected) {
    purge();
    if (expected?.tenantId !== tenantId || ![...sessions.values()].some(s=>s===expected && s.expires>now() && s.accessExpires>now()+30000)) throw new ProviderError('PROVIDER_SESSION_UNAVAILABLE',503);
    ensureTenant(expected);
  }
  function tenantSessionProof(tenantId,expected) {
    assertCurrentTenantSession(tenantId,expected);
    const entry=[...sessions.entries()].find(([,s])=>s===expected);
    // Internal D1 fence only: never returned by an HTTP endpoint or persisted
    // in a community job. The active session is proven again by SQL at claim.
    return {id:entry[0]};
  }
  function tenantConfirmationSessionKey(tenantId, expected) {
    assertCurrentTenantSession(tenantId, expected);
    const entry = [...sessions.entries()].find(([, value]) => value === expected);
    if (!entry) throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
    // Internal automations have no browser cookie context. Bind their durable
    // confirmations to the actual server-side session handle rather than to a
    // tenant/subject pair that could survive sign-out and a later sign-in.
    return createHash("sha256").update(JSON.stringify(["tenant-session-confirmation:v1", tenantId, entry[0]])).digest("hex");
  }
  return Object.freeze({ challenge, verify, requireSession, currentSession, assertCurrentSession, assertCurrentTenantSession, tenantSessionProof, tenantConfirmationSessionKey, confirmationSessionKey, requireTenantSession, session, logout, providerSessionHealth, providerSessionForSession, sessionHandleFor, refreshSessionsNearingExpiry });
}

// The per-isolate creation bound, exported alongside the file store's
// `MAX_CHALLENGES`/`MAX_SESSIONS`. It is a deployment constant, not a per-call
// option, so the callers that reason about it share the one definition.
export { CAPACITY as WALLET_SESSION_CAPACITY };
