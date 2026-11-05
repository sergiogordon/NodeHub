import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { WALLET_SESSION_CAPACITY, assertWalletIdentity, createWalletSessions } from "./wallet-session.mjs";
import { parseSiweMessage } from "viem/siwe";
import { createProviderHttp, ProviderError, assertProviderPath } from "./provider-http.mjs";
import { createBffServer } from "./bff.mjs";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { request as httpRequest } from "node:http";
import { createEncryptedFileWalletSessionStore } from "./wallet-session-store.mjs";
import { createEncryptedFileTenantDirectory } from "./tenant-directory.mjs";

const origin = "http://localhost:5173";
// The width of the opaque cookie handle every challenge is keyed by; a shorter or
// longer value is rejected as SESSION_COOKIE_INVALID before any test could pass.
const HANDLE_WIDTH = 43;
const account = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);
const subject = "test-wallet-subject";
const identity = () => ({ id: subject, identities: [{ id: `web3:ethereum:${account.address.toLowerCase()}`, provider: "web3", user_id: subject, identity_data: { sub: `web3:ethereum:${account.address.toLowerCase()}` } }] });
const tokens = () => ({ access_token: "test-upstream-access", refresh_token: "test-upstream-refresh", expires_in: 3600, token_type: "bearer", user: { id: subject } });
const cookieHeader = result => (result.setCookies ?? [result.setCookie]).map(c => c.split(";")[0]).join("; ");
async function signedChallenge(broker) {
  const c = await broker.challenge({ origin, address: account.address, chainId: 1 });
  return { origin, cookieHeader: cookieHeader(c), message: c.message, signature: await account.signMessage({ message: c.message }) };
}

test("the local wallet-login fallback applies one rolling window and resets it on expiry", async () => {
  let clock = Date.parse("2026-10-02T06:00:00Z");
  const broker = createWalletSessions({ origins: [origin], now: () => clock, request: async () => { throw Error("not called"); } });
  const issue = () => broker.challenge({ origin, address: account.address, chainId: 1, clientId: "synthetic-client" });
  for (let attempt = 0; attempt < 15; attempt += 1) await issue();
  await assert.rejects(issue(), { code: "AUTH_RATE_LIMITED", status: 429 });
  clock += 60_000;
  assert.ok((await issue()).message);
});

test("shared auth storage failures fail closed for challenge and session activity checks", async () => {
  const clock = Date.parse("2026-10-02T06:00:00Z");
  const store = { challenges: new Map(), sessions: new Map(), persist: () => {} };
  const broker = createWalletSessions({
    origins: [origin],
    now: () => clock,
    request: async () => { assert.fail("Provider access must not follow an auth-storage failure"); },
    store,
    authSecurityStore: {
      consumeLoginAttempt: async () => { throw new Error("synthetic D1 unavailable"); },
      touchSession: async () => { throw new Error("synthetic D1 unavailable"); },
    },
  });

  await assert.rejects(broker.challenge({ origin, address: account.address, chainId: 1 }), { code: "AUTH_RATE_LIMIT_UNAVAILABLE", status: 503 });
  assert.equal(store.challenges.size, 0);

  store.sessions.set("x".repeat(HANDLE_WIDTH), {
    origin,
    tenantId: `acct_${"a".repeat(32)}`,
    subjectId: subject,
    walletAddress: account.address,
    chainId: 1,
    accessToken: "must-not-be-used",
    refreshToken: "must-not-be-used",
    accessExpires: clock + 3600000,
    expires: clock + 3600000,
    lastActivityAt: clock,
    refreshing: null,
  });
  await assert.rejects(broker.requireTenantSession(`acct_${"a".repeat(32)}`), { code: "SESSION_STORAGE_UNAVAILABLE", status: 503 });
});

test("publication guard is synchronous, rejects expired/revoked/replaced sessions and queues no writes", async () => {
  let clock = Date.parse("2026-10-02T06:00:00Z"), writes = 0;
  const store = { challenges: new Map(), sessions: new Map(), persist: () => { writes++; } };
  const broker = createWalletSessions({ origins: [origin], now: () => clock, store, request: async path => path.startsWith("/auth/v1/token") ? tokens() : identity() });
  const login = await broker.verify(await signedChallenge(broker));
  const context = { origin, cookieHeader: cookieHeader(login) };
  const current = await broker.requireSession(context);
  const handle = context.cookieHeader.split(";")[0].split("=")[1];
  const baseline = writes;
  assert.equal(broker.assertCurrentSession(context, current), current);
  clock += 3600000;
  assert.throws(() => broker.assertCurrentSession(context, current), { code: "SIGN_IN_REQUIRED" });
  clock -= 3600000;
  current.expires = clock;
  assert.throws(() => broker.assertCurrentSession(context, current), { code: "SIGN_IN_REQUIRED" });
  current.expires = clock + 3600000;
  store.sessions.set(handle, { ...current });
  assert.throws(() => broker.assertCurrentSession(context, current), { code: "SIGN_IN_REQUIRED" });
  store.sessions.delete(handle);
  assert.throws(() => broker.assertCurrentSession(context, current), { code: "SIGN_IN_REQUIRED" });
  assert.equal(writes, baseline);
});

test("provider-audience SIWE retains the explicit NodeHub origin, nonce and bounded lifetime", async () => {
  const broker = createWalletSessions({ origins: [origin], request: async () => { throw Error("not called"); } });
  const first = await broker.challenge({ origin, address: account.address, chainId: 1 });
  const second = await broker.challenge({ origin, address: account.address, chainId: 1 });
  const message = parseSiweMessage(first.message);
  assert.equal(message.domain, "unitynodes.io");
  assert.equal(message.uri, "https://unitynodes.io");
  assert.equal(message.statement, `Sign in to NodeHub at ${origin} to view my Unetwork account.`);
  assert.deepEqual(message.resources, [`${origin}/`]);
  assert.match(message.nonce, /^[a-f0-9]{32}$/);
  assert.notEqual(message.nonce, parseSiweMessage(second.message).nonce);
  assert.equal(+message.expirationTime - +message.issuedAt, 300000);
  assert.equal(message.chainId, 1);
  assert.ok(first.message.includes(`\n${account.address.toLowerCase()}\n`));
});

test("a new challenge replaces the previous handle for the same browser", async () => {
  const revoked = [];
  const challenges = new Map();
  const store = { challenges, sessions: new Map(), persist: () => {}, revokeChallenge: id => { revoked.push(id); challenges.delete(id); } };
  const broker = createWalletSessions({ origins: [origin], request: async () => null, store });

  const first = await broker.challenge({ origin, address: account.address, chainId: 1 });
  const firstHandle = cookieHeader(first).split("=")[1];
  const second = await broker.challenge({ origin, address: account.address, chainId: 1, cookieHeader: cookieHeader(first) });
  const secondHandle = cookieHeader(second).split("=")[1];

  assert.notEqual(secondHandle, firstHandle);
  assert.equal(challenges.has(firstHandle), false);
  assert.equal(challenges.has(secondHandle), true);
  // The store that can say a handle is gone is told exactly once, about exactly
  // the handle being replaced.
  assert.deepEqual(revoked, [firstHandle]);
  await assert.rejects(
    broker.verify({ origin, cookieHeader: cookieHeader(first), message: first.message, signature: "0x" }),
    { code: "SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID" },
  );
});

test("a store with no revokeChallenge still replaces the previous handle locally", async () => {
  const challenges = new Map();
  const store = { challenges, sessions: new Map(), persist: () => {} };
  const broker = createWalletSessions({ origins: [origin], request: async () => null, store });

  const first = await broker.challenge({ origin, address: account.address, chainId: 1 });
  const firstHandle = cookieHeader(first).split("=")[1];
  const second = await broker.challenge({ origin, address: account.address, chainId: 1, cookieHeader: cookieHeader(first) });
  const secondHandle = cookieHeader(second).split("=")[1];

  assert.notEqual(secondHandle, firstHandle);
  assert.equal(challenges.has(firstHandle), false);
  assert.equal(challenges.has(secondHandle), true);
  await assert.rejects(
    broker.verify({ origin, cookieHeader: cookieHeader(first), message: first.message, signature: "0x" }),
    { code: "SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID" },
  );
});

test("a store may omit revokeChallenge, but anything else under that name is a wiring error", () => {
  const shape = extra => ({ challenges: new Map(), sessions: new Map(), persist: () => {}, ...extra });
  assert.doesNotThrow(() => createWalletSessions({ origins: [origin], request: async () => null, store: shape({}) }));
  for (const value of [{}, null, "revoke", 1]) {
    assert.throws(
      () => createWalletSessions({ origins: [origin], request: async () => null, store: shape({ revokeChallenge: value }) }),
      /WALLET_SESSION_STORE_INVALID/,
      `revokeChallenge: ${JSON.stringify(value)}`,
    );
  }
});

test("a store that refuses the revocation leaves the working set as it found it and fails the sign-in", async () => {
  const challenges = new Map();
  const live = "d".repeat(HANDLE_WIDTH);
  const held = { origin, walletAddress: account.address, chainId: 1, message: "challenge this browser already holds", expires: Date.now() + 300000 };
  challenges.set(live, held);
  let persists = 0;
  const store = {
    challenges,
    sessions: new Map(),
    persist: () => { persists += 1; },
    // The D1 adapter validates the handle before it records anything, so a refusal
    // is a throw with the handle still untouched.
    revokeChallenge: () => { throw new Error("WALLET_SESSION_STORAGE_INVALID"); },
  };
  const broker = createWalletSessions({ origins: [origin], request: async () => null, store });

  await assert.rejects(
    broker.challenge({ origin, address: account.address, chainId: 1, cookieHeader: `nodehub_challenge=${live}` }),
    /WALLET_SESSION_STORAGE_INVALID/,
  );
  assert.equal(challenges.size, 1, "no challenge was issued");
  assert.equal(challenges.get(live), held, "the presented handle is still the live one");
  assert.equal(persists, 0, "nothing was persisted");
});

const capacityTime = 1_700_000_000_000;
const heldHandle = "c".repeat(HANDLE_WIDTH);
const heldChallenge = { origin, walletAddress: account.address, chainId: 1, message: "challenge this browser already holds", expires: capacityTime + 300000 };

/**
 * A working set of `size` live challenges, optionally including the handle this
 * request presents. `revoked` is the same shape the in-memory store implements:
 * the handle is dropped locally and the caller persists.
 */
function capacityStore(size = WALLET_SESSION_CAPACITY, { withHeld = false, revoked = null } = {}) {
  const challenges = new Map();
  if (withHeld) challenges.set(heldHandle, heldChallenge);
  for (let index = 0; challenges.size < size; index += 1) {
    challenges.set(String(index).padStart(HANDLE_WIDTH, "0"), { origin, walletAddress: account.address, chainId: 1, message: `challenge ${index}`, expires: capacityTime + 300000 });
  }
  let persists = 0;
  const store = {
    challenges,
    sessions: new Map(),
    persist: () => { persists += 1; },
    ...(revoked ? { revokeChallenge: id => { revoked.push(id); challenges.delete(id); } } : {}),
  };
  const broker = createWalletSessions({ origins: [origin], now: () => capacityTime, request: async () => null, store });
  return { challenges, broker, persists: () => persists };
}

test("a full working set still admits a replacement, because it frees the handle it replaces", async () => {
  const revoked = [];
  const { challenges, broker } = capacityStore(WALLET_SESSION_CAPACITY, { withHeld: true, revoked });

  const replaced = await broker.challenge({ origin, address: account.address, chainId: 1, cookieHeader: `nodehub_challenge=${heldHandle}` });
  const replacement = cookieHeader(replaced).split("=")[1];
  assert.notEqual(replacement, heldHandle);
  assert.equal(challenges.has(heldHandle), false, "the replacement frees the handle it replaced");
  assert.equal(challenges.has(replacement), true);
  assert.equal(challenges.size, WALLET_SESSION_CAPACITY, "one handle out, one handle in");
  assert.deepEqual(revoked, [heldHandle], "the store that can revoke is told about the replaced handle");
});

test("a capacity refusal never destroys the handle the caller presented", async () => {
  const revoked = [];
  const { challenges, broker, persists } = capacityStore(WALLET_SESSION_CAPACITY + 1, { withHeld: true, revoked });

  await assert.rejects(
    broker.challenge({ origin, address: account.address, chainId: 1, cookieHeader: `nodehub_challenge=${heldHandle}` }),
    { code: "AUTH_CAPACITY", status: 429 },
  );
  assert.equal(challenges.size, WALLET_SESSION_CAPACITY + 1, "the refused request left the working set exactly as it found it");
  assert.equal(challenges.get(heldHandle), heldChallenge, "the presented handle is still there, unchanged");
  assert.deepEqual(revoked, [], "a refusal revokes nothing");
  assert.equal(persists(), 0, "a refusal writes nothing");
});

test("a full working set refuses a new challenge before storing anything", async () => {
  const revoked = [];
  const { challenges, broker, persists } = capacityStore(WALLET_SESSION_CAPACITY, { revoked });

  await assert.rejects(
    broker.challenge({ origin, address: account.address, chainId: 1, cookieHeader: `nodehub_challenge=${heldHandle}` }),
    { code: "AUTH_CAPACITY", status: 429 },
  );
  assert.equal(challenges.size, WALLET_SESSION_CAPACITY);
  assert.equal(challenges.has(heldHandle), false);
  assert.deepEqual(revoked, []);
  assert.equal(persists(), 0);
});

test("optional encrypted session storage survives restart without exposing tokens", async () => {
  const directory = mkdtempSync(join(tmpdir(), "nodehub-wallet-session-"));
  const filePath = join(directory, "sessions.enc");
  const tenantFilePath = join(directory, "tenants.enc");
  const encryptionKey = Buffer.alloc(32, 7);
  const tenantEncryptionKey = Buffer.alloc(32, 8);
  const tenantOptions = { filePath: tenantFilePath, encryptionKey: tenantEncryptionKey };
  const request = async path => path.includes("grant_type") ? tokens() : identity();
  try {
    const first = createWalletSessions({ origins: [origin], request, store: createEncryptedFileWalletSessionStore({ filePath, encryptionKey }), tenantDirectory: createEncryptedFileTenantDirectory(tenantOptions) });
    const signed = await signedChallenge(first);
    const second = createWalletSessions({ origins: [origin], request, store: createEncryptedFileWalletSessionStore({ filePath, encryptionKey }), tenantDirectory: createEncryptedFileTenantDirectory(tenantOptions) });
    const verified = await second.verify(signed);
    const persisted = readFileSync(filePath, "utf8");
    assert.equal(persisted.includes("test-upstream"), false);
    assert.equal(persisted.includes(signed.message), false);
    if (process.platform !== "win32") assert.equal(statSync(filePath).mode & 0o777, 0o600);

    const afterRestart = createWalletSessions({ origins: [origin], request, store: createEncryptedFileWalletSessionStore({ filePath, encryptionKey }), tenantDirectory: createEncryptedFileTenantDirectory(tenantOptions) });
    assert.equal((await afterRestart.session({ origin, cookieHeader: cookieHeader(verified) })).authenticated, true);
    await afterRestart.logout({ origin, cookieHeader: cookieHeader(verified) });
    const afterLogout = createWalletSessions({ origins: [origin], request, store: createEncryptedFileWalletSessionStore({ filePath, encryptionKey }), tenantDirectory: createEncryptedFileTenantDirectory(tenantOptions) });
    assert.equal((await afterLogout.session({ origin, cookieHeader: cookieHeader(verified) })).authenticated, false);
    assert.throws(() => createEncryptedFileWalletSessionStore({ filePath, encryptionKey: Buffer.alloc(32, 8) }), /WALLET_SESSION_STORAGE_INVALID/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("captured provider identity requires matching Web3 id, subject, and owning user", () => {
  assert.equal(assertWalletIdentity(identity(), account.address, subject), subject);
  for (const mutate of [
    i => { i.id = "web3:ethereum:0x0000000000000000000000000000000000000001"; },
    i => { i.identity_data.sub = i.identity_data.sub.replace("ethereum", "solana"); },
    i => { i.user_id = "another-user"; },
    i => { i.provider = "email"; },
    i => { i.id = `web3:ethereum:${account.address.toUpperCase()}`; },
    i => { i.identity_data = { address: account.address, chain: "ethereum" }; },
  ]) {
    const user = identity(); mutate(user.identities[0]);
    assert.throws(() => assertWalletIdentity(user, account.address, subject), { code: "UPSTREAM_WALLET_BINDING_UNVERIFIED" });
  }
});

test("real auth consumes a browser-bound challenge and rejects replay before another exchange", async () => {
  let exchanges = 0;
  const broker = createWalletSessions({ origins: [origin], request: async path => { if (path.includes("grant_type=web3")) { exchanges++; return tokens(); } return identity(); } });
  const signed = await signedChallenge(broker);
  await assert.rejects(broker.verify({ ...signed, cookieHeader: "" }), { code: "SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID" });
  const verified = await broker.verify(signed);
  assert.equal(verified.authenticated, true);
  assert.match(verified.setCookies[0], /HttpOnly; SameSite=Strict/);
  assert.equal(JSON.stringify(verified).includes("test-upstream"), false);
  assert.equal((await broker.session({ origin, cookieHeader: cookieHeader(verified) })).authenticated, true);
  await assert.rejects(broker.verify(signed), { code: "SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID" });
  assert.equal(exchanges, 1);
});

test("wrong signer, modified message and expired nonce cannot establish upstream authentication", async () => {
  let time = Date.now(), calls = 0;
  const broker = createWalletSessions({ origins: [origin], now: () => time, request: async () => { calls++; return tokens(); } });
  const signed = await signedChallenge(broker);
  await assert.rejects(broker.verify({ ...signed, message: signed.message.replace("localhost:5173", "elsewhere.example") }), { code: "SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID" });
  const other = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);
  await assert.rejects(broker.verify({ ...signed, signature: await other.signMessage({ message: signed.message }) }), { code: "WALLET_SIGNATURE_MISMATCH" });
  const expired = await signedChallenge(broker); time += 300001;
  await assert.rejects(broker.verify(expired), { code: "SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID" });
  assert.equal(calls, 0);
});

test("user-editable metadata cannot substitute for an upstream wallet identity", async () => {
  let revoked = false;
  const broker = createWalletSessions({ origins: [origin], request: async path => {
    if (path.includes("grant_type")) return tokens();
    if (path.includes("logout")) { revoked = true; return null; }
    return { id: subject, identities: [], user_metadata: { address: account.address, chain: "ethereum" } };
  } });
  await assert.rejects(broker.verify(await signedChallenge(broker)), { code: "UPSTREAM_WALLET_BINDING_UNVERIFIED" });
  assert.equal(revoked, true);
});

test("concurrent reads rotate refresh tokens once and reject a changed subject", async () => {
  let time = Date.now(), refreshes = 0, wrongSubject = false;
  const broker = createWalletSessions({ origins: [origin], now: () => time, request: async (path, options) => {
    if (path.includes("refresh_token")) { refreshes++; assert.equal(options.body.refresh_token, refreshes === 1 ? "test-upstream-refresh" : "rotated-refresh"); return { ...tokens(), refresh_token: "rotated-refresh" }; }
    if (path.includes("grant_type=web3")) return tokens();
    return wrongSubject ? { ...identity(), id: "another-subject" } : identity();
  } });
  const verified = await broker.verify(await signedChallenge(broker));
  const context = { origin, cookieHeader: cookieHeader(verified) };
  time += 3550000;
  await Promise.all([broker.requireSession(context), broker.requireSession(context), broker.requireSession(context)]);
  assert.equal(refreshes, 1);
  time += 3550000; wrongSubject = true;
  await assert.rejects(broker.requireSession(context), { code: "UPSTREAM_SUBJECT_MISMATCH" });
  assert.equal((await broker.session(context)).authenticated, false);
});

test("logout revokes the local BFF handle even if the provider is unavailable", async () => {
  const broker = createWalletSessions({ origins: [origin], request: async path => {
    if (path.includes("logout")) throw new ProviderError("PROVIDER_TIMEOUT");
    return path.includes("grant_type") ? tokens() : identity();
  } });
  const verified = await broker.verify(await signedChallenge(broker));
  const context = { origin, cookieHeader: cookieHeader(verified) };
  const result = await broker.logout(context);
  assert.equal(result.upstreamRevoked, false);
  assert.match(result.setCookies[0], /Max-Age=0/);
  assert.equal((await broker.session(context)).authenticated, false);
});

test("sign-out returns the account the removed session belonged to, and null when it has none", async () => {
  const store = { challenges: new Map(), sessions: new Map(), persist: () => {} };
  const broker = createWalletSessions({ origins: [origin], request: async () => null, store });
  const tenantId = `acct_${"1".repeat(32)}`;
  const session = extra => ({ origin, accessToken: "test-access", refreshToken: "test-refresh", expires: Date.now() + 60000, refreshing: null, subjectId: subject, walletAddress: account.address, chainId: 1, ...extra });
  const bound = "b".repeat(HANDLE_WIDTH);
  const unbound = "c".repeat(HANDLE_WIDTH);
  store.sessions.set(bound, session({ tenantId }));
  store.sessions.set(unbound, session({}));

  // The account is read off the row the sign-out removed, not off the request:
  // the same tenant the exchange wrote and the refresh path audits.
  const claimed = await broker.logout({ origin, cookieHeader: `nodehub_session=${bound}` });
  assert.equal(claimed.accountId, tenantId);
  assert.equal(claimed.authenticated, false);

  // A session with no tenant to name is still removed; the audit scope being
  // absent is not a reason to fail the sign-out, and it is not an exception.
  const anonymous = await broker.logout({ origin, cookieHeader: `nodehub_session=${unbound}` });
  assert.equal(anonymous.accountId, null);
  assert.equal(anonymous.upstreamRevoked, true);
});

test("provider origin denial is surfaced without minting a NodeHub session", async () => {
  const request = createProviderHttp({ fetchImpl: async () => Response.json({ error: "invalid_grant", error_description: "Signed Ethereum message is using URI which is not allowed on this server, message was signed for another app" }, { status: 400 }) });
  const broker = createWalletSessions({ origins: [origin], request });
  const signed = await signedChallenge(broker);
  await assert.rejects(broker.verify(signed), { code: "UNETWORK_ORIGIN_NOT_ALLOWED", status: 403 });
  assert.equal((await broker.session({ origin, cookieHeader: signed.cookieHeader })).authenticated, false);
});

test("provider transport does not follow redirects or forward tokens to the bridge", async () => {
  const calls = [];
  const request = createProviderHttp({ fetchImpl: async (url, options) => { calls.push({ url, options }); return Response.json([]); } });
  await request("/bridge/requests?owner=test", { bridge: true });
  // `redirect: "error"` was the original expression of this rule, but workerd
  // refuses the value outright, which made every upstream call from the
  // Cloudflare Worker fail. The rule is enforced on the response instead.
  assert.equal(calls[0].options.redirect, "manual");
  assert.notEqual(calls[0].options.redirect, "error");
  assert.equal(calls[0].options.headers.authorization, undefined);
  assert.equal(calls[0].options.headers.apikey, undefined);
  await assert.rejects(request("/bridge/requests", { bridge: true, accessToken: "test" }), { code: "BRIDGE_CREDENTIAL_FORWARDING_FORBIDDEN" });
});

test("a provider redirect is refused rather than followed", async () => {
  const calls = [];
  const request = createProviderHttp({
    fetchImpl: async (url) => {
      calls.push(url);
      if (calls.length > 1) throw new Error("PROVIDER_REDIRECT_WAS_FOLLOWED");
      return new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } });
    },
  });
  await assert.rejects(request("/auth/v1/token?grant_type=web3"), { code: "PROVIDER_REDIRECT_BLOCKED" });
  assert.equal(calls.length, 1);
});

test("provider paths reject traversal, fragments, and encoded separators", async () => {
  assert.doesNotThrow(() => assertProviderPath("/auth/v1/token?grant_type=web3"));
  assert.doesNotThrow(() => assertProviderPath("/rest/v1/rpc/rewards_get_balance"));
  for (const path of ["//evil", "/v1/%2e%2e/internal", "/v1/../secret", "/v1/foo#frag", "/v1/foo?a=1&b=%2f", "/v1/foo?a=1?b=2", "/v1/foo bar"]) {
    assert.throws(() => assertProviderPath(path), { code: "PROVIDER_PATH_INVALID" }, path);
  }
});

test("provider extra headers reject smuggled names and CR/LF values", async () => {
  const calls = [];
  const request = createProviderHttp({ fetchImpl: async (url, options) => { calls.push(options.headers); return Response.json([]); } });
  await assert.rejects(
    request("/rest/v1/rpc/rewards_get_balance", { headers: { "X-Trace": "ok", " Authorization": "smuggle", "content-length ": "9", "X-Bad": "line\r\ninject" } }),
    { code: "PROVIDER_HEADER_INVALID" },
  );
  await request("/rest/v1/rpc/rewards_get_balance", { headers: { "X-Trace": "ok", " Authorization": "smuggle", "content-length ": "9" } });
  const headers = calls.at(-1);
  assert.equal(headers["x-trace"], "ok");
  assert.equal(headers.authorization, undefined);
  assert.equal(headers["content-length"], undefined);
});

test("provider extra headers reject non-string values that would bypass the CR/LF check", async () => {
  const request = createProviderHttp({ fetchImpl: async () => Response.json([]) });
  for (const value of [["line\r\ninject"], { toString: () => "line\r\ninject" }, 42, true]) {
    await assert.rejects(
      request("/rest/v1/rpc/rewards_get_balance", { headers: { "X-Bad": value } }),
      { code: "PROVIDER_HEADER_INVALID" },
    );
  }
  // An omitted header is skipped instead of being rejected or stringified.
  const calls = [];
  const tracked = createProviderHttp({ fetchImpl: async (url, options) => { calls.push(options.headers); return Response.json([]); } });
  await tracked("/rest/v1/rpc/rewards_get_balance", { headers: { "X-Skip": undefined, "X-Keep": "value" } });
  assert.equal(calls.at(-1)["x-skip"], undefined);
  assert.equal(calls.at(-1)["x-keep"], "value");
});

test("live mode is restricted to loopback integration until deployment review", () => {
  assert.throws(() => createBffServer({ env: { NODE_ENV: "production" }, config: { mode: "live", allowedOrigins: [origin] } }), /LIVE_MODE_LOCAL_ONLY/);
  assert.throws(() => createBffServer({ env: {}, config: { mode: "live", allowedOrigins: ["https://nodehub.example"] } }), /LIVE_MODE_LOCAL_ONLY/);
});

test("logout racing token rotation does not resurrect a BFF session", async () => {
  let time = Date.now(), finishRotation, startRotation;
  const rotating = new Promise(resolve => { startRotation = resolve; });
  const deferred = new Promise(resolve => { finishRotation = resolve; });
  const revoked = [];
  const broker = createWalletSessions({ origins: [origin], now: () => time, request: async (path, options) => {
    if (path.includes("refresh_token")) { startRotation(); await deferred; return { ...tokens(), access_token: "rotated-access" }; }
    if (path.includes("logout")) { revoked.push(options.accessToken); return null; }
    return path.includes("grant_type=web3") ? tokens() : identity();
  } });
  const verified = await broker.verify(await signedChallenge(broker));
  const context = { origin, cookieHeader: cookieHeader(verified) };
  time += 3550000;
  const refresh = assert.rejects(broker.requireSession(context), { code: "SIGN_IN_REQUIRED" });
  await rotating;
  const logout = broker.logout(context);
  finishRotation();
  await Promise.all([refresh, logout]);
  assert.ok(revoked.includes("rotated-access"));
  assert.equal(revoked.includes("test-upstream-access"), false);
  assert.equal((await broker.session(context)).authenticated, false);
});

test("tenant session resolution rechecks a handle revoked during tenant loading", async () => {
  const tenantId = `acct_${"r".repeat(32)}`;
  const handle = "e".repeat(HANDLE_WIDTH);
  const session = {
    origin,
    tenantId,
    accessToken: "tenant-access",
    refreshToken: "tenant-refresh",
    subjectId: subject,
    walletAddress: account.address,
    chainId: 1,
    expires: Date.now() + 3600000,
    accessExpires: Date.now() + 3600000,
    lastActivityAt: Date.now(),
    refreshing: null,
  };
  const store = { challenges: new Map(), sessions: new Map([[handle, session]]), persist: () => {} };
  let releaseTenantLoad;
  const tenantLoading = new Promise(resolve => { releaseTenantLoad = resolve; });
  const tenantDirectory = {
    ensureSession: value => ({ changed: false, tenantId: value.tenantId, organizationId: null }),
    provisionForIdentity: () => { throw new Error("not called"); },
    resolveSession: value => value,
    publicSession: () => ({}),
    authorize: () => true,
    loadTenant: async () => tenantLoading,
  };
  const broker = createWalletSessions({ origins: [origin], request: async () => null, store, tenantDirectory });
  broker.assertCurrentTenantSession(tenantId,session);
  assert.throws(()=>broker.assertCurrentTenantSession('acct_foreign',session),{code:'PROVIDER_SESSION_UNAVAILABLE'});
  const pending = broker.requireTenantSession(tenantId);
  await new Promise(resolve => setImmediate(resolve));
  await broker.logout({ origin, cookieHeader: `nodehub_session=${handle}` });
  assert.throws(()=>broker.assertCurrentTenantSession(tenantId,session),{code:'PROVIDER_SESSION_UNAVAILABLE'});
  releaseTenantLoad();
  await assert.rejects(pending, { code: "PROVIDER_SESSION_UNAVAILABLE", status: 503 });
});

test("tenant confirmation keys bind to the active durable session handle", () => {
  const tenantId = `acct_${"q".repeat(32)}`;
  const sessionFor = () => ({
    origin,
    tenantId,
    accessToken: "tenant-access",
    refreshToken: "tenant-refresh",
    subjectId: subject,
    walletAddress: account.address,
    chainId: 1,
    expires: Date.now() + 3600000,
    accessExpires: Date.now() + 3600000,
    lastActivityAt: Date.now(),
    refreshing: null,
  });
  const directory = {
    ensureSession: value => ({ changed: false, tenantId: value.tenantId, organizationId: null }),
    provisionForIdentity: () => { throw new Error("not called"); },
    resolveSession: value => value,
    publicSession: () => ({}),
    authorize: () => true,
  };
  const brokerFor = (handle, session) => createWalletSessions({
    origins: [origin], request: async () => null,
    store: { challenges: new Map(), sessions: new Map([[handle, session]]), persist: () => {} },
    tenantDirectory: directory,
  });
  const firstSession = sessionFor();
  const first = brokerFor("f".repeat(HANDLE_WIDTH), firstSession);
  const firstKey = first.tenantConfirmationSessionKey(tenantId, firstSession);
  assert.match(firstKey, /^[a-f0-9]{64}$/);
  assert.equal(first.tenantConfirmationSessionKey(tenantId, firstSession), firstKey);
  const secondSession = sessionFor();
  const second = brokerFor("g".repeat(HANDLE_WIDTH), secondSession);
  assert.notEqual(second.tenantConfirmationSessionKey(tenantId, secondSession), firstKey);
  assert.throws(() => first.tenantConfirmationSessionKey("acct_foreign", firstSession), { code: "PROVIDER_SESSION_UNAVAILABLE" });
});

test("requireTenantSession awaits durable session flush after a tenant refresh", async () => {
  const tenantId = `acct_${"j".repeat(32)}`;
  const handle = "j".repeat(HANDLE_WIDTH);
  let time = Date.now();
  let flushed = 0;
  const session = {
    origin,
    tenantId,
    accessToken: "stale-access",
    refreshToken: "tenant-refresh",
    subjectId: subject,
    walletAddress: account.address,
    chainId: 1,
    expires: time + 3600000,
    accessExpires: time - 1000,
    lastActivityAt: time,
    refreshing: null,
  };
  const store = {
    challenges: new Map(),
    sessions: new Map([[handle, session]]),
    persist: () => {},
    flush: async () => { flushed += 1; },
  };
  const tenantDirectory = {
    ensureSession: value => ({ changed: false, tenantId: value.tenantId, organizationId: null }),
    provisionForIdentity: () => { throw new Error("not called"); },
    resolveSession: value => value,
    publicSession: () => ({}),
    authorize: () => true,
    loadTenant: async () => {},
  };
  const broker = createWalletSessions({
    origins: [origin],
    now: () => time,
    store,
    authSecurityStore: { consumeLoginAttempt: async () => 1, touchSession: async () => true },
    tenantDirectory,
    request: async path => {
      if (path.includes("refresh_token")) return { access_token: "rotated-access", refresh_token: "rotated-refresh", expires_in: 3600, token_type: "bearer" };
      if (path.includes("/user")) return identity();
      throw new Error(`unexpected request ${path}`);
    },
  });
  await broker.requireTenantSession(tenantId);
  assert.equal(flushed, 1);
});

test("requireTenantSession leaves cached credentials unchanged when rotated identity mismatches", async () => {
  const tenantId = `acct_${"m".repeat(32)}`;
  const handle = "m".repeat(HANDLE_WIDTH);
  const time = Date.now();
  const session = {
    origin,
    tenantId,
    accessToken: "stale-access",
    refreshToken: "tenant-refresh",
    accessExpires: time - 1000,
    subjectId: subject,
    walletAddress: account.address,
    chainId: 1,
    expires: time + 3600000,
    refreshing: null,
  };
  const before = {
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    accessExpires: session.accessExpires,
  };
  let persistCalls = 0;
  let flushCalls = 0;
  const store = {
    challenges: new Map(),
    sessions: new Map([[handle, session]]),
    persist: () => { persistCalls += 1; },
    flush: async () => { flushCalls += 1; },
  };
  const tenantDirectory = {
    ensureSession: value => ({ changed: false, tenantId: value.tenantId, organizationId: null }),
    provisionForIdentity: () => { throw new Error("not called"); },
    resolveSession: value => value,
    publicSession: () => ({}),
    authorize: () => true,
    loadTenant: async () => {},
  };
  const broker = createWalletSessions({
    origins: [origin],
    now: () => time,
    store,
    authSecurityStore: { consumeLoginAttempt: async () => 1, touchSession: async () => true },
    tenantDirectory,
    request: async path => {
      if (path.includes("refresh_token")) return {
        access_token: "rotated-access",
        refresh_token: "rotated-refresh",
        expires_in: 3600,
        token_type: "bearer",
      };
      if (path.includes("/user")) return { ...identity(), id: "different-subject" };
      throw new Error(`unexpected request ${path}`);
    },
  });

  await assert.rejects(broker.requireTenantSession(tenantId), { code: "PROVIDER_SESSION_RECONNECT_REQUIRED", status: 503 });
  assert.equal(store.sessions.get(handle), session);
  assert.deepEqual({
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    accessExpires: session.accessExpires,
  }, before);
  assert.equal(persistCalls, 0);
  assert.equal(flushCalls, 0);
});

test("requireTenantSession refreshes an expired access token when the NodeHub session is still live", async () => {
  const tenantId = `acct_${"f".repeat(32)}`;
  const handle = "f".repeat(HANDLE_WIDTH);
  let time = Date.now();
  let refreshes = 0;
  const session = {
    origin,
    tenantId,
    accessToken: "stale-access",
    refreshToken: "tenant-refresh",
    subjectId: subject,
    walletAddress: account.address,
    chainId: 1,
    expires: time + 30 * 24 * 3600000,
    accessExpires: time - 1000,
    lastActivityAt: time,
    refreshing: null,
  };
  const store = { challenges: new Map(), sessions: new Map([[handle, session]]), persist: () => {} };
  const tenantDirectory = {
    ensureSession: value => ({ changed: false, tenantId: value.tenantId, organizationId: null }),
    provisionForIdentity: () => { throw new Error("not called"); },
    resolveSession: value => value,
    publicSession: () => ({}),
    authorize: () => true,
    loadTenant: async () => {},
  };
  const broker = createWalletSessions({
    origins: [origin],
    now: () => time,
    store,
    tenantDirectory,
    request: async (path, options) => {
      if (path.includes("refresh_token")) {
        refreshes += 1;
        assert.equal(options.body.refresh_token, "tenant-refresh");
        return { access_token: "rotated-access", refresh_token: "rotated-refresh", expires_in: 3600, token_type: "bearer" };
      }
      if (path.includes("/user")) return identity();
      throw new Error(`unexpected request ${path}`);
    },
  });
  const resolved = await broker.requireTenantSession(tenantId);
  assert.equal(resolved.accessToken, "rotated-access");
  assert.equal(resolved.refreshToken, "rotated-refresh");
  assert.equal(refreshes, 1);
  assert.ok(resolved.accessExpires > time + 3_500_000);
});

test("concurrent requireTenantSession calls share one provider refresh", async () => {
  const tenantId = `acct_${"g".repeat(32)}`;
  const handle = "g".repeat(HANDLE_WIDTH);
  let time = Date.now();
  let refreshes = 0;
  let releaseRefresh;
  const refreshGate = new Promise(resolve => { releaseRefresh = resolve; });
  const session = {
    origin,
    tenantId,
    accessToken: "stale-access",
    refreshToken: "tenant-refresh",
    subjectId: subject,
    walletAddress: account.address,
    chainId: 1,
    expires: time + 3600000,
    accessExpires: time - 1000,
    lastActivityAt: time,
    refreshing: null,
  };
  const store = { challenges: new Map(), sessions: new Map([[handle, session]]), persist: () => {} };
  const tenantDirectory = {
    ensureSession: value => ({ changed: false, tenantId: value.tenantId, organizationId: null }),
    provisionForIdentity: () => { throw new Error("not called"); },
    resolveSession: value => value,
    publicSession: () => ({}),
    authorize: () => true,
    loadTenant: async () => {},
  };
  const broker = createWalletSessions({
    origins: [origin],
    now: () => time,
    store,
    tenantDirectory,
    request: async path => {
      if (path.includes("refresh_token")) {
        refreshes += 1;
        await refreshGate;
        return { access_token: "rotated-access", refresh_token: "rotated-refresh", expires_in: 3600, token_type: "bearer" };
      }
      if (path.includes("/user")) return identity();
      throw new Error(`unexpected request ${path}`);
    },
  });
  const pending = Promise.all([
    broker.requireTenantSession(tenantId),
    broker.requireTenantSession(tenantId),
    broker.requireTenantSession(tenantId),
  ]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(refreshes, 1);
  releaseRefresh();
  const results = await pending;
  assert.equal(results.every(row => row.accessToken === "rotated-access"), true);
  assert.equal(refreshes, 1);
});

test("requireTenantSession fails closed when refresh is rejected", async () => {
  const tenantId = `acct_${"h".repeat(32)}`;
  const handle = "h".repeat(HANDLE_WIDTH);
  const session = {
    origin,
    tenantId,
    accessToken: "stale-access",
    refreshToken: "tenant-refresh",
    subjectId: subject,
    walletAddress: account.address,
    chainId: 1,
    expires: Date.now() + 3600000,
    accessExpires: Date.now() - 1000,
    lastActivityAt: Date.now(),
    refreshing: null,
  };
  const store = { challenges: new Map(), sessions: new Map([[handle, session]]), persist: () => {} };
  const tenantDirectory = {
    ensureSession: value => ({ changed: false, tenantId: value.tenantId, organizationId: null }),
    provisionForIdentity: () => { throw new Error("not called"); },
    resolveSession: value => value,
    publicSession: () => ({}),
    authorize: () => true,
    loadTenant: async () => {},
  };
  const broker = createWalletSessions({
    origins: [origin],
    store,
    tenantDirectory,
    request: async path => {
      if (path.includes("refresh_token")) throw new ProviderError("UPSTREAM_SESSION_INVALID");
      throw new Error(`unexpected request ${path}`);
    },
  });
  await assert.rejects(broker.requireTenantSession(tenantId), { code: "PROVIDER_SESSION_RECONNECT_REQUIRED", status: 503 });
  assert.equal(store.sessions.has(handle), true, "tenant refresh failure leaves the browser session for requireSession to revoke");
});

const fixture = JSON.parse(readFileSync(new URL("./fixtures/authenticated-reads.redacted.json", import.meta.url)));
const bridgeConfig = JSON.parse(readFileSync(new URL("./fixtures/bridge-config.redacted.json", import.meta.url)));
const fixtureMap = {
  rewards_get_balance: 0, rewards_get_allocations: [], rewards_get_allocations_summary: fixture.rewards.allocationsSummary,
  rewards_get_withdrawals: [], statistics_incentives_daily: [{ date: "2026-09-12", bucket: "one", sumMicros: 1000000, allocationCount: 1 }, { date: "2026-09-12", bucket: "two", sumMicros: 2000000, allocationCount: 1 }],
  license_groups_get_all: [], licenses_get_licenses: [], licenses_get_all_ids: fixture.licenses.ids, licenses_get_activation_credits_balance: 0, licenses_get_uno_licenses_summary: fixture.licenses.summary,
  statistics_incentives_by_hour: [], statistics_withdrawals_summary: fixture.statistics.withdrawalsSummary, statistics_fleet_summary: fixture.statistics.fleetSummary, statistics_license_performance: [],
  kyc_get_status: [], wallet_settings_get: [{ walletAddress: account.address }], messaging_conversations_list: [], messaging_opt_in_get: false, bridge_in_transit_assets: [],
};

test("live BFF authenticates, protects all account reads, aggregates real responses, and retains partial results", async t => {
  // Use the HTTP client to preserve the reverse proxy's Host header. Node's
  // fetch may replace a caller-supplied Host with the target URL's authority.
  const fetch = (url, init = {}) => new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: init.method ?? "GET", headers: init.headers }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => {
        const headers = new Headers();
        for (const [key, value] of Object.entries(res.headers)) for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined) headers.append(key, item);
        resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers }));
      });
    });
    req.on("error", reject); req.end(init.body);
  });
  const calls = [];
  let failBalance = false;
  const server = createBffServer({ config: { mode: "live", allowedOrigins: [origin] }, upstreamFetch: async (url, options) => {
    const u = new URL(url); calls.push({ url, options });
    if (u.searchParams.get("grant_type")) return Response.json(tokens());
    if (u.pathname.endsWith("/user")) return Response.json(identity());
    if (u.pathname.endsWith("/config")) return Response.json(bridgeConfig);
    if (u.pathname.endsWith("/requests")) { assert.equal(u.searchParams.get("owner"), account.address); assert.equal(options.headers.authorization, undefined); return Response.json([]); }
    const name = u.pathname.split("/").at(-1);
    assert.equal(options.headers.authorization, "Bearer test-upstream-access");
    if (name === "statistics_license_daily") {
      const body = JSON.parse(options.body);
      assert.equal(body.licenseId, fixture.licenses.ids[0].id);
      return Response.json([{ date: body.endDate, uptime: 0.9, sumMicros: 12345, allocationCount: 1, buckets: [] }]);
    }
    if (name === "rewards_get_balance" && failBalance) return Response.json({ error: "unavailable" }, { status: 503 });
    assert.ok(Object.hasOwn(fixtureMap, name), name);
    return Response.json(fixtureMap[name]);
  } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { host: "localhost:5173", origin, "content-type": "application/json" };
  const routes = ["/api/dashboard/summary", "/api/statistics", "/api/licenses", "/api/bridge", "/api/account/status", "/api/rewards/withdrawals", "/api/rewards/allocations", "/api/licenses/history?licenseId=" + fixture.licenses.ids[0].id + "&days=30"];
  for (const route of routes) assert.equal((await fetch(base + route, { headers })).status, 401);
  assert.equal(calls.length, 0);
  const challengeResponse = await fetch(base + "/api/auth/challenge", { method: "POST", headers, body: JSON.stringify({ address: account.address, chainId: 1 }) });
  const c = await challengeResponse.json();
  const verifiedResponse = await fetch(base + "/api/auth/verify", { method: "POST", headers: { ...headers, cookie: challengeResponse.headers.get("set-cookie").split(";")[0] }, body: JSON.stringify({ message: c.message, signature: await account.signMessage({ message: c.message }) }) });
  assert.equal(verifiedResponse.status, 200);
  const authenticatedHeaders = { ...headers, cookie: verifiedResponse.headers.getSetCookie()[0].split(";")[0] };
  for (const route of routes) {
    const response = await fetch(base + route, { headers: authenticatedHeaders });
    const envelope = await response.json();
    assert.equal(response.status, 200, route);
    assert.equal(envelope.state, "ok", route + JSON.stringify(envelope.sources));
    assert.equal(envelope.data.source, "upstream");
    assert.equal(JSON.stringify(envelope).includes("test-upstream"), false);
    if (route.startsWith("/api/licenses/history?")) {
      assert.equal(envelope.data.licenseId, fixture.licenses.ids[0].id);
      assert.equal(envelope.data.daily[0].amountMicros, "12345");
    }
    if (route === "/api/dashboard/summary") {
      assert.equal(envelope.data.balanceMicros, "0");
      assert.deepEqual(envelope.data.daily, [{ date: "2026-09-12", amountMicros: "3000000", allocationCount: 2 }]);
      const expected = fixture.rewards.allocationsSummary[0];
      assert.deepEqual(envelope.data.rewardWindows, { todayMicros: String(expected.todayAmountMicros), thisWeekMicros: String(expected.thisWeekAmountMicros), last7DaysMicros: String(expected.last7DaysAmountMicros) });
    }
  }
  failBalance = true;
  const partial = await (await fetch(base + "/api/dashboard/summary", { headers: authenticatedHeaders })).json();
  assert.equal(partial.state, "partial"); assert.equal(partial.data.balanceMicros, null); assert.equal(partial.data.daily.length, 1);
  for (const [route, upstream, expected] of [
    ["/api/licenses?page=2", "licenses_get_licenses", { role: "uno", page: 2, pageSize: 20, enabled: true, skip: 20, take: 20 }],
    ["/api/statistics?page=2", "statistics_license_performance", { sort: "ups_all", dir: "desc", ungrouped: false, pageLimit: 25, pageOffset: 25 }],
    ["/api/rewards/withdrawals?page=2", "rewards_get_withdrawals", { skip: 20, take: 20 }],
    ["/api/rewards/allocations?page=2", "rewards_get_allocations", { skip: 20, take: 20 }],
  ]) {
    const start = calls.length;
    const response = await fetch(base + route, { headers: authenticatedHeaders });
    const result = await response.json();
    assert.equal(response.status, 200, route);
    assert.equal(result.data.pagination.page, 2);
    assert.equal(result.data.pagination.returnedCount, 0);
    const call = calls.slice(start).find(c => new URL(c.url).pathname.endsWith(upstream));
    assert.deepEqual(JSON.parse(call.options.body), expected);
  }
  const before = calls.length;
  assert.equal((await fetch(base + "/api/licenses?owner=another", { headers: authenticatedHeaders })).status, 400);
  assert.equal(calls.length, before);
  for (const query of ["page=2&page=3", "page=-1", "page=2&filter=other", "page=999999"]) assert.equal((await fetch(base + "/api/licenses?" + query, { headers: authenticatedHeaders })).status, 400);
  assert.equal(calls.length, before);
  assert.equal((await fetch(base + "/api/auth/challenge", { method: "POST", headers: { ...headers, origin: "https://evil.example" }, body: "{}" })).status, 403);
  assert.equal((await fetch(base + "/api/dashboard/summary", { headers: { ...authenticatedHeaders, host: "evil.example" } })).status, 403);
});
