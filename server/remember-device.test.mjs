import assert from "node:assert/strict";
import test from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { parseSiweMessage } from "viem/siwe";
import { createWalletSessions } from "./wallet-session.mjs";
import { createWalletSessionStore } from "./wallet-session-store.mjs";
import { ProviderError } from "./provider-http.mjs";
import { createTenantDirectory } from "./tenant-directory.mjs";

const EIGHT_HOURS = 8 * 3600000;
const THIRTY_DAYS = 30 * 24 * 3600000;
const SEVEN_DAYS = 7 * 24 * 3600000;
const SIX_DAYS = 6 * 24 * 3600000;
const START = 1_800_000_000_000;
const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const subject = "synthetic-remember-device";
const identity = () => {
  const sub = `web3:ethereum:${account.address.toLowerCase()}`;
  return { id: subject, identities: [{ id: sub, provider: "web3", user_id: subject, identity_data: { sub } }] };
};
const tokens = (index = 0) => ({ access_token: `synthetic-access-${index}`, refresh_token: `synthetic-refresh-${index}`, expires_in: 3600, token_type: "bearer", user: { id: subject } });
const cookies = result => (result.setCookies ?? [result.setCookie]).map(value => value.split(";")[0]).join("; ");
const deferred = () => { let resolve; const promise = new Promise(value => { resolve = value; }); return { promise, resolve }; };

function fixture({ origin = "https://nodehub.example", intercept, tenantDirectory, store = createWalletSessionStore() } = {}) {
  let time = START;
  const calls = [];
  const request = async (path, options) => {
    calls.push({ path, options });
    if (intercept) {
      const result = await intercept(path, options);
      if (result !== undefined) return result;
    }
    if (path.includes("grant_type")) return tokens(calls.length);
    if (path.endsWith("/user")) return identity();
    if (path.includes("logout")) return null;
    throw new Error(`Unexpected fixture path: ${path}`);
  };
  const broker = createWalletSessions({ origins: [origin], now: () => time, store, request, ...(tenantDirectory ? { tenantDirectory } : {}) });
  const context = { origin };
  return { broker, store, calls, context, get time() { return time; }, advance: value => { time += value; },
    async login(rememberDevice) {
      const challenge = await broker.challenge({ origin, address: account.address, chainId: 1, ...(rememberDevice === undefined ? {} : { rememberDevice }) });
      const verified = await broker.verify({ origin, cookieHeader: cookies(challenge), message: challenge.message, signature: await account.signMessage({ message: challenge.message }) });
      context.cookieHeader = cookies(verified);
      return { challenge, verified };
    },
  };
}

async function advanceWithActivity(f, duration) {
  let remaining = duration;
  while (remaining > 0) {
    const interval = Math.min(remaining, SIX_DAYS);
    f.advance(interval);
    remaining -= interval;
    await f.broker.requireSession(f.context);
  }
}

for (const preference of [undefined, false, true]) {
  test(`signed opt-in ${String(preference)} sets a fixed ${preference ? "30-day" : "eight-hour"} server and cookie lifetime`, async () => {
    const f = fixture();
    const { challenge, verified } = await f.login(preference);
    const ttl = preference ? THIRTY_DAYS : EIGHT_HOURS;
    assert.equal(Date.parse(verified.expiresAt), START + ttl);
    assert.match(verified.setCookies[0], new RegExp(`^__Host-nodehub_session=[A-Za-z0-9_-]{43}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${ttl / 1000}; Secure$`));
    const signed = parseSiweMessage(challenge.message);
    assert.equal(+signed.expirationTime - +signed.issuedAt, 300000);
    assert.equal(signed.statement, `Sign in to NodeHub at ${f.context.origin} to view my Unetwork account.${preference ? " Remember this device for up to 30 days. Sessions expire after 7 days of inactivity." : ""}`);
    assert.equal(JSON.stringify(verified).includes("synthetic-access"), false);
    f.advance(ttl);
    assert.equal((await f.broker.session(f.context)).authenticated, false);
    assert.equal(f.store.sessions.size, 0);
  });
}

test("truthy strings, durations and objects cannot opt in", async () => {
  const f = fixture();
  for (const rememberDevice of ["true", 30, null, {}, []]) {
    await assert.rejects(f.broker.challenge({ ...f.context, address: account.address, chainId: 1, rememberDevice }), { code: "AUTH_REMEMBER_DEVICE_INVALID", status: 400 });
  }
  assert.equal(f.store.challenges.size, 0);
});

test("verify payloads cannot promote an eight-hour challenge or tamper with signed consent", async () => {
  const f = fixture();
  const challenge = await f.broker.challenge({ ...f.context, address: account.address, chainId: 1 });
  const context = { ...f.context, cookieHeader: cookies(challenge), message: challenge.message, signature: await account.signMessage({ message: challenge.message }), rememberDevice: true };
  await assert.rejects(f.broker.verify({ ...context, message: challenge.message.replace("to view my Unetwork account.", "to view my Unetwork account. Remember this device for up to 30 days. Sessions expire after 7 days of inactivity.") }), { code: "SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID" });
  const verified = await f.broker.verify(context);
  assert.equal(Date.parse(verified.expiresAt), START + EIGHT_HOURS);
});

test("concurrent provider rotations keep the original remembered expiry and never renew the cookie", async () => {
  let refreshes = 0;
  const f = fixture({ intercept: path => { if (path.includes("grant_type=refresh_token")) return tokens(++refreshes); } });
  const { verified } = await f.login(true);
  for (const interval of [3550000, 27 * 24 * 3600000, 2 * 24 * 3600000]) {
    await advanceWithActivity(f, interval);
    const reads = await Promise.all([f.broker.requireSession(f.context), f.broker.requireSession(f.context), f.broker.requireSession(f.context)]);
    assert.ok(reads.every(value => value.expires === START + THIRTY_DAYS));
    assert.equal((await f.broker.session(f.context)).expiresAt, verified.expiresAt);
  }
  assert.ok(refreshes >= 5);
});

for (const remembered of [false, true]) {
  test(`expiry during an awaited ${remembered ? "remembered" : "default"} refresh revokes the rotation and cannot resurrect`, async () => {
    const started = deferred(), finish = deferred();
    let holdRefresh = false;
    const f = fixture({ intercept: async path => {
      if (path.includes("grant_type=refresh_token")) {
        if (holdRefresh) { started.resolve(); await finish.promise; return tokens(99); }
        return tokens(98);
      }
    } });
    await f.login(remembered);
    if (remembered) await advanceWithActivity(f, THIRTY_DAYS - 1);
    else f.advance(EIGHT_HOURS - 1);
    if (remembered) [...f.store.sessions.values()][0].accessExpires = f.time;
    holdRefresh = true;
    const read = f.broker.requireSession(f.context);
    await started.promise;
    f.advance(1);
    finish.resolve();
    await assert.rejects(read, { code: "SIGN_IN_REQUIRED", status: 401 });
    assert.equal((await f.broker.session(f.context)).authenticated, false);
    assert.equal(f.store.sessions.size, 0);
    assert.ok(f.calls.some(call => call.path.includes("logout") && call.options.accessToken === "synthetic-access-99"));
  });
}

test("remembered logout racing refresh clears both cookies and permanently revokes the handle", async () => {
  const started = deferred(), finish = deferred();
  const f = fixture({ intercept: async path => {
    if (path.includes("grant_type=refresh_token")) { started.resolve(); await finish.promise; return tokens(99); }
  } });
  await f.login(true);
  f.advance(3550000);
  const read = f.broker.requireSession(f.context);
  await started.promise;
  const logout = f.broker.logout(f.context);
  assert.equal(f.store.sessions.size, 0);
  finish.resolve();
  await assert.rejects(read, { code: "SIGN_IN_REQUIRED" });
  const result = await logout;
  assert.ok(result.setCookies.every(value => /Max-Age=0; Secure$/.test(value)));
  assert.equal((await f.broker.session(f.context)).authenticated, false);
  assert.equal(f.store.sessions.size, 0);
});

test("invalid upstream refresh immediately ends a remembered session", async () => {
  const f = fixture({ intercept: path => { if (path.includes("grant_type=refresh_token")) throw new ProviderError("PROVIDER_HTTP_401", 401); } });
  await f.login(true);
  f.advance(3550000);
  await assert.rejects(f.broker.requireSession(f.context), { code: "PROVIDER_HTTP_401", status: 401 });
  assert.equal((await f.broker.session(f.context)).authenticated, false);
  assert.equal(f.store.sessions.size, 0);
});

test("a remembered session loaded after its absolute expiry fails before provider access", async () => {
  const f = fixture();
  await f.login(true);
  const [id, value] = [...f.store.sessions][0];
  const sessions = new Map();
  const broker = createWalletSessions({ origins: [f.context.origin], now: () => START + THIRTY_DAYS, request: () => { throw new Error("Provider must not be called"); }, store: { sessions, challenges: new Map(), persist: () => {}, loadSession: async () => { sessions.set(id, value); } } });
  await assert.rejects(broker.requireSession(f.context), { code: "SIGN_IN_REQUIRED" });
  assert.equal(sessions.size, 0);
});

test("a pre-upgrade remembered file session without activity metadata fails closed", async () => {
  const f = fixture();
  await f.login(true);
  const [id, saved] = [...f.store.sessions][0];
  const legacy = { ...saved };
  delete legacy.lastActivityAt;
  const sessions = new Map();
  const broker = createWalletSessions({
    origins: [f.context.origin],
    now: () => START + 24 * 3600000,
    request: () => { throw new Error("Provider must not be called"); },
    store: { sessions, challenges: new Map(), persist: () => {}, loadSession: async () => { sessions.set(id, legacy); } },
  });
  await assert.rejects(broker.requireSession(f.context), { code: "SIGN_IN_REQUIRED" });
  assert.equal(sessions.size, 0);
});

test("remembered sessions refresh inactivity only on authenticated use and never slide the 30-day cap", async () => {
  const f = fixture();
  const { verified } = await f.login(true);
  const [id, session] = [...f.store.sessions][0];

  f.advance(SEVEN_DAYS - 1);
  await f.broker.requireSession(f.context);
  assert.equal(session.lastActivityAt, START + SEVEN_DAYS - 1);
  assert.equal(session.expires, START + THIRTY_DAYS);
  assert.equal(Date.parse(verified.expiresAt), START + THIRTY_DAYS);

  f.advance(SEVEN_DAYS);
  await assert.rejects(f.broker.requireSession(f.context), { code: "SIGN_IN_REQUIRED", status: 401 });
  assert.equal(f.store.sessions.has(id), false);
});

test("final publication guard rejects remembered expiry without queuing storage writes", async () => {
  const f = fixture();
  await f.login(true);
  const expected = await f.broker.requireSession(f.context);
  f.advance(THIRTY_DAYS);
  assert.throws(() => f.broker.assertCurrentSession(f.context, expected), { code: "SIGN_IN_REQUIRED" });
});

test("remembered expiry while loading a tenant fails before attempting refresh", async () => {
  const started = deferred(), finish = deferred();
  let blockLoad = false;
  const tenantDirectory = { ...createTenantDirectory(), loadTenant: async () => { if (blockLoad) { started.resolve(); await finish.promise; } } };
  const f = fixture({ tenantDirectory });
  await f.login(true);
  await advanceWithActivity(f, 24 * 24 * 3600000);
  f.advance(5 * 24 * 3600000);
  const refreshesBeforeExpiry = f.calls.filter(call => call.path.includes("grant_type=refresh_token")).length;
  blockLoad = true;
  const read = f.broker.requireSession(f.context);
  await started.promise; f.advance(24 * 3600000); finish.resolve();
  await assert.rejects(read, { code: "SIGN_IN_REQUIRED" });
  assert.equal(f.calls.filter(call => call.path.includes("grant_type=refresh_token")).length, refreshesBeforeExpiry);
  assert.equal(f.store.sessions.size, 0);
});

test("an invalid upstream identity after remembered rotation revokes tokens and signs out", async () => {
  let rejectIdentity = false;
  const f = fixture({ intercept: path => { if (rejectIdentity && path.endsWith("/user")) throw new ProviderError("PROVIDER_HTTP_401", 401); } });
  await f.login(true); rejectIdentity = true; f.advance(3550000);
  await assert.rejects(f.broker.requireSession(f.context), { code: "PROVIDER_HTTP_401" });
  assert.equal((await f.broker.session(f.context)).authenticated, false);
  assert.ok(f.calls.some(call => call.path.includes("logout")));
});

test("browser bootstrap removes an upstream-revoked bearer before its advertised access expiry", async () => {
  let revoked = false;
  const f = fixture({ intercept: path => { if (revoked && path.endsWith("/user")) throw new ProviderError("PROVIDER_HTTP_401", 401); } });
  await f.login(true); revoked = true;
  assert.equal((await f.broker.session(f.context)).authenticated, false);
  assert.equal(f.store.sessions.size, 0);
  revoked = false;
  assert.equal((await f.broker.session(f.context)).authenticated, false);
});
