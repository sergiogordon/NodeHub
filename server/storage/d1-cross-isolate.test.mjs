/**
 * Cross-isolate proof for the D1 read-through.
 *
 * An isolate answers a lookup from memory and reads one row back when it misses,
 * so a record another isolate wrote is reachable immediately — but only through
 * that read. Reading every live row instead is what this suite also holds the
 * store away from: a wide hydrate made the deployment's size decide whether any
 * given isolate could serve a request at all.
 *
 * This suite reproduces that shape directly, over one real database file and two
 * connections — the way two Worker isolates share one D1 database:
 *
 *   - the second adapter hydrates before the first writes anything, and its
 *     working set stays empty while the database is not;
 *   - a challenge the second isolate never loaded still reaches signature
 *     validation, through the real `/api/auth/verify` handler;
 *   - a session the second isolate never loaded resolves, together with the
 *     tenant it was provisioned into, through the real `/api/session` handler;
 *   - a session the second isolate never held is rotated, rewritten and deleted
 *     with the rows verified in the database after every step;
 *   - the read-through issues the single-row select and nothing else, and leaves
 *     no redundant write behind: the row it read is not a change to flush;
 *   - more than 256 live sessions and challenges across several isolates do not
 *     stop a brand-new isolate from hydrating, serving any of them, or serving a
 *     fresh sign-in while holding only its own bounded working set;
 *   - a record whose deletion is still queued is not read back, so a spent
 *     challenge cannot be replayed and a signed-out session cannot be revived;
 *   - a handle that exists nowhere still returns `null` and still fails closed,
 *     and an unreadable row is counted rather than thrown or reported absent.
 *
 * `node:sqlite` is required; the suite skips itself when the runtime does not
 * provide it rather than failing for an unrelated reason.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "../bff.mjs";
import { runNodeHandler } from "../runtime/http-bridge.mjs";
import { createD1WalletSessionStore } from "./d1-session-store.mjs";
import { createD1AuthSecurityStore } from "./d1-auth-security-store.mjs";
import { createD1TenantDirectory } from "./d1-tenant-store.mjs";
import { readMigrationSql } from "./migration-fixtures.mjs";

// Every committed migration, in order. The request boundary builds the entire
// durable store set, and the fleet-scan job store hydrates from
// `fleet_scan_jobs`, which only `0002_fleet_scan_jobs.sql` creates.
const MIGRATION = readMigrationSql();
const ORIGIN = "http://localhost:5173";
const STORAGE_KEY = "5a".repeat(32);
const GARBAGE_ENVELOPE = "v1.AAAA.BBBB";

let createSqliteD1 = null;
let sqliteUnavailable = false;
try {
  ({ createSqliteD1 } = await import("./d1-sqlite-shim.mjs"));
} catch (error) {
  // Only a genuinely missing `node:sqlite` builtin may skip this suite: a syntax
  // error or a broken specifier inside the shim has to fail loudly rather than
  // turn the whole file into a silent no-op.
  const missingSqlite = error?.code === "ERR_UNKNOWN_BUILTIN_MODULE" && /node:sqlite\b/.test(String(error?.message));
  if (!missingSqlite) throw error;
  sqliteUnavailable = true;
}

const owner = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);

const handle = () => randomBytes(32).toString("base64url");
const walletFor = (index) => `0x${index.toString(16).padStart(40, "0")}`;

function upstreamFor(subject, { expiresIn = 3600, tokenSuffix = "" } = {}) {
  const suffix = tokenSuffix ? `-${tokenSuffix}` : "";
  return async (url) => {
    const parsed = new URL(url);
    const identity = `web3:ethereum:${owner.address.toLowerCase()}`;
    if (parsed.searchParams.get("grant_type")) {
      return Response.json({ access_token: `access-${subject}${suffix}`, refresh_token: `refresh-${subject}${suffix}`, expires_in: expiresIn, token_type: "bearer", user: { id: subject } });
    }
    if (parsed.pathname.endsWith("/user")) {
      return Response.json({ id: subject, identities: [{ id: identity, provider: "web3", user_id: subject, identity_data: { sub: identity } }], user: { id: subject } });
    }
    // Revocation, which the upstream answers without a body.
    if (parsed.pathname.endsWith("/logout")) return Response.json({});
    throw new Error(`unexpected upstream call: ${url}`);
  };
}

async function call(handler, pathname, { method = "GET", headers = {}, body } = {}) {
  return runNodeHandler(handler, new Request(`${ORIGIN}${pathname}`, { method, headers, body }));
}

/**
 * One database file, one connection per isolate. Separate connections are what
 * make this a cross-isolate test rather than two objects sharing state: nothing
 * the first adapter writes is visible to the second's working set, and the second
 * can still find it by reading the database again.
 */
function openIsolates(name) {
  const filePath = join(directory, `${name}.sqlite`);
  const first = createSqliteD1({ filePath });
  first.exec(MIGRATION);
  const second = createSqliteD1({ filePath });
  return {
    first,
    second,
    close() {
      first.close();
      second.close();
    },
  };
}

/**
 * `count` independent connections over one database file, all schema-ready — the
 * shape of a deployment whose live set is spread across several isolates, so no
 * single isolate ever holds more than a slice of it.
 */
function openIsolateSet(name, count) {
  const filePath = join(directory, `${name}.sqlite`);
  const connections = [];
  for (let index = 0; index < count; index += 1) {
    const connection = createSqliteD1({ filePath });
    if (index === 0) connection.exec(MIGRATION);
    connections.push(connection);
  }
  return {
    connections,
    close() {
      for (const connection of connections) connection.close();
    },
  };
}

/**
 * Record every SQL statement an adapter prepares, and every batch it runs, so a
 * read-through can be held to "the single-row select and nothing else". A load
 * that quietly re-ran the wide hydrate query, or that queued a redundant write,
 * would pass a value-only assertion and fail this one.
 */
function recording(db) {
  const statements = [];
  const batches = [];
  return {
    db: {
      prepare: (sql) => {
        statements.push(sql);
        return db.prepare(sql);
      },
      batch: (list) => {
        batches.push(list.length);
        return db.batch(list);
      },
    },
    statements,
    batches,
    reset() {
      statements.length = 0;
      batches.length = 0;
    },
  };
}

const envFor = (db) => ({
  NODE_ENV: "development",
  BFF_MODE: "live",
  UNETWORK_ALLOWED_ORIGINS: ORIGIN,
  NODEHUB_STORAGE_KEY: STORAGE_KEY,
  DB: db,
});

const isolateFor = (db, subject = "subject-one", upstreamOptions) => createBffRequestHandler({ env: envFor(db), upstreamFetch: upstreamFor(subject, upstreamOptions) });

async function issueChallenge(handler, rememberDevice = false) {
  const response = await call(handler, "/api/auth/challenge", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ address: owner.address, chainId: 8453, rememberDevice }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return { response, body: await response.json(), cookie: response.headers.getSetCookie()[0].split(";")[0] };
}

async function signIn(handler, rememberDevice = false) {
  const issued = await issueChallenge(handler, rememberDevice);
  const verified = await call(handler, "/api/auth/verify", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", cookie: issued.cookie },
    body: JSON.stringify({ message: issued.body.message, signature: await owner.signMessage({ message: issued.body.message }) }),
  });
  return { issued, verified };
}

/** One live challenge row, written by the isolate that answered the POST. */
async function writeChallenge(db, id) {
  await db.prepare("INSERT INTO auth_challenges (id, origin, wallet_address, chain_id, message, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, ORIGIN, owner.address, 8453, "v1.AAAA.BBBB", Date.now() + 300000, new Date().toISOString())
    .run();
}

/** One session row, written by the isolate that completed the sign-in. */
async function writeSession(db, id, accountId, organizationId) {
  const now = Date.now();
  await db.prepare(`INSERT INTO sessions (id, account_id, organization_id, unetwork_subject, wallet_address, chain_id, origin, key_version, encrypted_access_token, encrypted_refresh_token, access_expires_at, expires_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, accountId, organizationId, "subject-one", owner.address.toLowerCase(), 8453, ORIGIN, 1, GARBAGE_ENVELOPE, GARBAGE_ENVELOPE, now + 3600000, now + 28800000, new Date(now).toISOString(), new Date(now).toISOString())
    .run();
}

async function writeRememberedSession(db, id, { now, accountId, organizationId }) {
  const timestamp = new Date(now).toISOString();
  await db.prepare("INSERT INTO accounts (id, unetwork_subject, wallet_address, status, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'active', 'pilot', ?, ?)")
    .bind(accountId, "auth-security-subject", owner.address.toLowerCase(), timestamp, timestamp).run();
  await db.prepare("INSERT INTO organizations (id, account_id, name, created_at) VALUES (?, ?, 'Test org', ?)")
    .bind(organizationId, accountId, timestamp).run();
  await db.prepare(`INSERT INTO sessions (id, account_id, organization_id, unetwork_subject, wallet_address, chain_id, origin, key_version, encrypted_access_token, encrypted_refresh_token, access_expires_at, expires_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, accountId, organizationId, "auth-security-subject", owner.address.toLowerCase(), 8453, ORIGIN, 1, GARBAGE_ENVELOPE, GARBAGE_ENVELOPE, now + 3600000, now + 30 * 24 * 3600000, timestamp, timestamp).run();
}

/**
 * The account row a hand-written session points at. `0003_account_foreign_keys.sql`
 * makes `sessions.account_id` a real reference, so a fixture that writes a
 * session directly writes the account first — the order the request boundary
 * already uses when it flushes the tenant directory ahead of the sessions.
 */
async function writeAccount(db, id) {
  const now = new Date().toISOString();
  await db.prepare("INSERT INTO accounts (id, unetwork_subject, wallet_address, status, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'active', 'pilot', ?, ?)")
    .bind(id, "subject-one", owner.address.toLowerCase(), now, now)
    .run();
}

/** One live challenge record, in the shape the broker stores. */
function liveChallenge(overrides = {}) {
  return {
    origin: ORIGIN,
    walletAddress: owner.address,
    chainId: 8453,
    message: `unitynodes.io wants you to sign in with your Ethereum account: ${handle()}`,
    expires: Date.now() + 300000,
    ...overrides,
  };
}

/** One live session record, in the shape the broker stores. */
function liveSession(overrides = {}) {
  return {
    accessToken: `access-${handle()}`,
    refreshToken: `refresh-${handle()}`,
    accessExpires: Date.now() + 3600000,
    origin: ORIGIN,
    subjectId: "subject-one",
    walletAddress: owner.address,
    chainId: 8453,
    tenantId: null,
    organizationId: null,
    expires: Date.now() + 28800000,
    refreshing: null,
    ...overrides,
  };
}

let directory = null;

describe("D1 read-through across isolates", { skip: sqliteUnavailable ? "node:sqlite unavailable" : false }, () => {
  before(() => {
    if (sqliteUnavailable) return;
    directory = mkdtempSync(join(tmpdir(), "nodehub-cross-isolate-"));
  });

  after(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it("verifies a challenge that a different isolate issued", async () => {
    const isolates = openIsolates("challenge");
    try {
      const verifier = isolateFor(isolates.second);
      const issuer = isolateFor(isolates.first);

      // The verifier serves a request before the challenge exists, which is what
      // memoizes an empty working set for its whole lifetime.
      const warm = await call(verifier, "/api/session", { headers: { origin: ORIGIN } });
      assert.equal(warm.status, 200);
      assert.equal((await warm.json()).data.authenticated, false);

      // Only the challenge is issued here. The exchange is left to the other
      // isolate, because consuming the challenge is what removes the row.
      const issued = await issueChallenge(issuer);

      // The row is in the database and not in the verifier's working set: this is
      // the exact state that produced SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID.
      const stored = await isolates.second.prepare("SELECT count(*) AS n FROM auth_challenges").first();
      assert.equal(stored.n, 1);
      assert.equal((await isolates.second.prepare("SELECT count(*) AS n FROM accounts").first()).n, 0);

      const verified = await call(verifier, "/api/auth/verify", {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json", cookie: issued.cookie },
        body: JSON.stringify({ message: issued.body.message, signature: await owner.signMessage({ message: issued.body.message }) }),
      });
      assert.equal(verified.status, 200, await verified.clone().text());
      // The signed-in shape is returned at the top level by this route.
      assert.equal((await verified.json()).authenticated, true);

      // The account the verifier provisioned is durable, so the next isolate
      // converges on it instead of provisioning a second one.
      const account = await isolates.first.prepare("SELECT id, unetwork_subject FROM accounts").first();
      assert.equal(account.unetwork_subject, "subject-one");
      assert.equal((await isolates.first.prepare("SELECT count(*) AS n FROM accounts").first()).n, 1);
    } finally {
      isolates.close();
    }
  });

  it("shares an HMAC-pseudonymized login throttle and idle session expiry across D1 isolates", async () => {
    const isolates = openIsolates("auth-security");
    try {
      const securityA = createD1AuthSecurityStore({ db: isolates.first, storageKey: STORAGE_KEY });
      const securityB = createD1AuthSecurityStore({ db: isolates.second, storageKey: STORAGE_KEY });
      const start = 1_800_000_000_000;
      const networkId = "203.0.113.41";

      for (let attempt = 1; attempt <= 15; attempt += 1) {
        const store = attempt % 2 ? securityA : securityB;
        assert.equal(await store.consumeLoginAttempt(networkId, start + attempt), attempt);
      }
      assert.equal(await securityB.consumeLoginAttempt(networkId, start + 16), 16);
      const rateRow = await isolates.first.prepare("SELECT client_hash, attempt_count, expires_at FROM auth_login_attempts").first();
      assert.equal(rateRow.attempt_count, 16);
      assert.equal(rateRow.client_hash.length, 64);
      assert.equal(rateRow.client_hash.includes(networkId), false);
      assert.equal(await securityA.consumeLoginAttempt(networkId, start + 60_001), 1);

      const sessionId = handle();
      const accountId = `acct_${"a".repeat(32)}`;
      const organizationId = `org_${"b".repeat(32)}`;
      await writeRememberedSession(isolates.first, sessionId, { now: start, accountId, organizationId });
      assert.equal(await securityA.touchSession(sessionId, start + 1, 7 * 24 * 3600000), true);
      assert.equal(await securityB.touchSession(sessionId, start + 6 * 24 * 3600000, 7 * 24 * 3600000), true);
      const beforeIdleExpiry = await isolates.first.prepare("SELECT expires_at FROM sessions WHERE id = ?").bind(sessionId).first();
      assert.equal(await securityA.touchSession(sessionId, start + 13 * 24 * 3600000, 7 * 24 * 3600000), false);
      const afterIdleExpiry = await isolates.first.prepare("SELECT expires_at FROM sessions WHERE id = ?").bind(sessionId).first();
      assert.equal(afterIdleExpiry.expires_at, beforeIdleExpiry.expires_at);
      assert.equal((await isolates.first.prepare("SELECT last_activity_at FROM auth_session_activity WHERE session_id = ?").bind(sessionId).first()).last_activity_at, start + 6 * 24 * 3600000);
    } finally {
      isolates.close();
    }
  });

  it("resolves a session and its tenant that a different isolate created", async () => {
    const isolates = openIsolates("session");
    try {
      const reader = isolateFor(isolates.second);
      const signer = isolateFor(isolates.first);

      // Hydrate the reader while the database is still empty.
      const warm = await call(reader, "/api/session", { headers: { origin: ORIGIN } });
      assert.equal(warm.status, 200);

      const { verified } = await signIn(signer);
      assert.equal(verified.status, 200, await verified.clone().text());
      const sessionCookie = verified.headers.getSetCookie()[0].split(";")[0];
      const account = await isolates.first.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind("subject-one").first();

      // The reader has never seen either row. Both are reachable only through the
      // read-through: the session by handle, the tenant by the account the session
      // was provisioned into.
      const session = await call(reader, "/api/session", { headers: { origin: ORIGIN, cookie: sessionCookie } });
      assert.equal(session.status, 200, await session.clone().text());
      const data = (await session.json()).data;
      assert.equal(data.authenticated, true);
      assert.equal(data.source, "unetwork");
      assert.equal(data.accountId, account.id);
      assert.equal(data.walletAddress, owner.address);
      assert.equal(data.planId, "pilot");
    } finally {
      isolates.close();
    }
  });

  it("rotates, rewrites and deletes a session the second isolate never hydrated", async () => {
    const isolates = openIsolates("never-hydrated");
    try {
      // Isolate A signs in with an access token that is already nearly expired,
      // which is what makes the next request rotate it.
      const signer = isolateFor(isolates.first, "subject-one", { expiresIn: 1, tokenSuffix: "initial" });
      const { verified } = await signIn(signer);
      assert.equal(verified.status, 200, await verified.clone().text());
      const cookie = verified.headers.getSetCookie()[0].split(";")[0];
      const id = cookie.split("=")[1];

      const stored = () => isolates.first
        .prepare("SELECT encrypted_access_token AS access, access_expires_at AS accessExpires FROM sessions WHERE id = ?")
        .bind(id)
        .first();
      const before = await stored();
      assert.ok(before, "the sign-in wrote a durable session row");

      // Isolate B never held that row. It reads it through, and the refresh it
      // performs is a delta against a row that was never in its baseline, so the
      // write has to be an upsert on the primary key.
      const reader = isolateFor(isolates.second, "subject-one", { tokenSuffix: "rotated" });
      const served = await call(reader, "/api/session", { headers: { origin: ORIGIN, cookie } });
      assert.equal(served.status, 200, await served.clone().text());
      assert.equal((await served.json()).data.authenticated, true);

      const after = await stored();
      assert.notEqual(after.access, before.access, "the rotation rewrote the row");
      assert.ok(after.accessExpires > before.accessExpires, "and it replaced the stale access token");

      // The row now decrypts to the rotated token, read back by an isolate that
      // never saw either isolate's working set.
      const replayed = createD1WalletSessionStore({ db: isolates.first, storageKey: STORAGE_KEY });
      await replayed.hydrate();
      assert.equal((await replayed.loadSession(id)).accessToken, "access-subject-one-rotated");

      // A blind write: a store that never read this row at all still updates it,
      // because the delta is an upsert and needs no prior read.
      const blind = createD1WalletSessionStore({ db: isolates.second, storageKey: STORAGE_KEY });
      await blind.hydrate();
      assert.equal(blind.sessions.size, 0);
      blind.sessions.set(id, { ...(await replayed.loadSession(id)), accessToken: "blind-write", refreshToken: "blind-write" });
      blind.persist();
      await blind.flush();
      const reloaded = createD1WalletSessionStore({ db: isolates.first, storageKey: STORAGE_KEY });
      await reloaded.hydrate();
      assert.equal((await reloaded.loadSession(id)).accessToken, "blind-write");

      // Sign-out from an isolate that never hydrated the row: the deletion has to
      // reach D1 even though the row was never part of its baseline.
      const revoker = isolateFor(isolates.second, "subject-one", { tokenSuffix: "revoked" });
      const signedOut = await call(revoker, "/api/auth/logout", {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json", cookie },
        body: JSON.stringify({}),
      });
      assert.equal(signedOut.status, 200, await signedOut.clone().text());
      const remaining = await isolates.first.prepare("SELECT count(*) AS n FROM sessions WHERE id = ?").bind(id).first();
      assert.equal(remaining.n, 0, "the row is deleted, not only forgotten");
    } finally {
      isolates.close();
    }
  });

  it("removes a stored session when the sign-out lands on a stale isolate", async () => {
    const isolates = openIsolates("logout");
    try {
      const stale = isolateFor(isolates.second);

      // The isolate that answers the sign-out has served a request before the
      // sign-in, so its working set holds no session at all.
      const warm = await call(stale, "/api/session", { headers: { origin: ORIGIN } });
      assert.equal(warm.status, 200);

      const signer = isolateFor(isolates.first);
      const { verified } = await signIn(signer);
      assert.equal(verified.status, 200, await verified.clone().text());
      const sessionCookie = verified.headers.getSetCookie()[0].split(";")[0];
      assert.equal((await isolates.first.prepare("SELECT count(*) AS n FROM sessions").first()).n, 1);

      // Sign-out has to remove the stored session, not only the cookie: a session
      // this isolate never loaded is not in its accepted baseline, so without the
      // load the delete would emit no statement at all.
      const signedOut = await call(stale, "/api/auth/logout", {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json", cookie: sessionCookie },
        body: JSON.stringify({}),
      });
      assert.equal(signedOut.status, 200, await signedOut.clone().text());
      const remaining = await isolates.first.prepare("SELECT count(*) AS n FROM sessions").first();
      assert.equal(remaining.n, 0);
    } finally {
      isolates.close();
    }
  });

  it("reads one record back without re-hydrating or queueing a redundant write", async () => {
    const isolates = openIsolates("read-through");
    try {
      const writer = createD1WalletSessionStore({ db: isolates.first, storageKey: STORAGE_KEY });
      const recorder = recording(isolates.second);
      const reader = createD1WalletSessionStore({ db: recorder.db, storageKey: STORAGE_KEY });
      await reader.hydrate();
      recorder.reset();

      const challenge = handle();
      const session = handle();
      writer.challenges.set(challenge, { origin: ORIGIN, walletAddress: owner.address, chainId: 8453, message: "cross-isolate message", expires: Date.now() + 300000 });
      writer.sessions.set(session, {
        accessToken: "access-token",
        refreshToken: "refresh-token",
        accessExpires: Date.now() + 3600000,
        origin: ORIGIN,
        subjectId: "subject-one",
        walletAddress: owner.address,
        chainId: 8453,
        tenantId: null,
        organizationId: null,
        expires: Date.now() + 28800000,
        refreshing: null,
      });
      writer.persist();
      await writer.flush();

      // The reader's working set is empty; the rows are not. That is the state a
      // stale isolate is in.
      assert.equal(reader.challenges.size, 0);
      assert.equal(reader.sessions.size, 0);

      const loadedChallenge = await reader.loadChallenge(challenge);
      assert.equal(loadedChallenge.message, "cross-isolate message");
      const loadedSession = await reader.loadSession(session);
      assert.equal(loadedSession.subjectId, "subject-one");
      assert.equal(loadedSession.refreshing, null);

      // Exactly one select per record, by primary key. A load that re-ran the wide
      // hydrate query would show up here even though its return value looked right.
      const challengeReads = recorder.statements.filter((sql) => sql.includes("FROM auth_challenges"));
      const sessionReads = recorder.statements.filter((sql) => sql.includes("FROM sessions"));
      assert.equal(challengeReads.length, 1);
      assert.equal(sessionReads.length, 1);
      assert.match(challengeReads[0], /WHERE id = \? AND expires_at > \? LIMIT 1$/);
      assert.match(sessionReads[0], /WHERE id = \? AND expires_at > \? LIMIT 1$/);

      // A loaded row is already durable, so it is not a delta. Queuing an upsert
      // for it would be a redundant write of a row the database already has.
      reader.persist();
      recorder.reset();
      await reader.flush();
      assert.deepEqual(recorder.statements, []);
      assert.deepEqual(recorder.batches, []);
    } finally {
      isolates.close();
    }
  });

  it("does not resurrect a record whose deletion is already queued", async () => {
    const isolates = openIsolates("consumed");
    try {
      const writer = createD1WalletSessionStore({ db: isolates.first, storageKey: STORAGE_KEY });
      const challenge = handle();
      const session = handle();
      const expires = Date.now() + 28800000;
      writer.challenges.set(challenge, { origin: ORIGIN, walletAddress: owner.address, chainId: 8453, message: "to be consumed", expires: Date.now() + 300000 });
      writer.sessions.set(session, {
        accessToken: "access-token",
        refreshToken: "refresh-token",
        accessExpires: Date.now() + 3600000,
        origin: ORIGIN,
        subjectId: "subject-one",
        walletAddress: owner.address,
        chainId: 8453,
        tenantId: null,
        organizationId: null,
        expires,
        refreshing: null,
      });
      writer.persist();
      await writer.flush();

      const reader = createD1WalletSessionStore({ db: isolates.second, storageKey: STORAGE_KEY });
      await reader.hydrate();
      assert.ok(await reader.loadChallenge(challenge));
      assert.ok(await reader.loadSession(session));

      // Consume both the way the broker does: remove from the working set and
      // queue the delta. The rows are still in D1, because nothing has flushed.
      reader.challenges.delete(challenge);
      // The removal is final the moment it is recorded, before any persist: a
      // duplicate request in this isolate must not read the row back.
      assert.equal(await reader.loadChallenge(challenge), null);
      reader.sessions.delete(session);
      assert.equal(await reader.loadSession(session), null);
      reader.persist();
      assert.equal((await isolates.first.prepare("SELECT count(*) AS n FROM auth_challenges").first()).n, 1);

      // A duplicate request arriving before the flush must not read the row back
      // and undo the consumption: that would be a spent challenge made replayable
      // and a signed-out session that keeps working.
      assert.equal(await reader.loadChallenge(challenge), null);
      assert.equal(await reader.loadSession(session), null);
      assert.equal(reader.challenges.has(challenge), false);
      assert.equal(reader.sessions.has(session), false);

      await reader.flush();
      assert.equal((await isolates.first.prepare("SELECT count(*) AS n FROM auth_challenges").first()).n, 0);
      assert.equal((await isolates.first.prepare("SELECT count(*) AS n FROM sessions").first()).n, 0);
    } finally {
      isolates.close();
    }
  });

  it("loads one account's whole row set into a stale tenant directory", async () => {
    const isolates = openIsolates("tenant");
    try {
      const recorder = recording(isolates.second);
      const reader = createD1TenantDirectory({ db: recorder.db, storageKey: STORAGE_KEY });
      await reader.hydrate();
      recorder.reset();
      assert.equal(reader.size(), 0);

      const signer = isolateFor(isolates.first);
      const { verified } = await signIn(signer);
      assert.equal(verified.status, 200, await verified.clone().text());
      const account = await isolates.first.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind("subject-one").first();
      const organization = await isolates.first.prepare("SELECT id FROM organizations WHERE account_id = ?").bind(account.id).first();
      const held = { tenantId: account.id, organizationId: organization.id, subjectId: "subject-one", walletAddress: owner.address };

      // The failure mode the load closes: the session resolves to a tenant this
      // isolate has never seen, and the directory fails closed on it.
      assert.throws(() => reader.resolveSession(held), { code: "TENANT_NOT_FOUND" });
      assert.equal(typeof reader.loadTenant, "function");

      const tenant = await reader.loadTenant(account.id);
      assert.ok(tenant, "the account row exists in the database and must be loadable");
      assert.equal(tenant.accountId, account.id);
      assert.equal(tenant.owner.subjectId, "subject-one");
      assert.equal(tenant.owner.walletAddress, owner.address.toLowerCase());
      assert.equal(reader.resolveSession(held).accountId, account.id);

      const reads = recorder.statements.filter((sql) => sql.includes("FROM accounts"));
      assert.equal(reads.length, 1);
      assert.match(reads[0], /WHERE id = \? LIMIT 1$/);

      // The loaded row set is the accepted baseline, not a delta: re-inserting the
      // account row would be refused by the unique subject index and reported as a
      // lost provisioning race.
      reader.persist();
      recorder.reset();
      await reader.flush();
      assert.deepEqual(recorder.statements, []);
      assert.deepEqual(recorder.batches, []);

      // A loaded tenant is still a live record: metered usage consumes and flushes
      // on top of it without a conflict.
      reader.consume(held, "monthlyMessageAssist", 1);
      await reader.flush();
      const usage = await isolates.first.prepare("SELECT usage_count FROM usage_counters WHERE account_id = ?").bind(account.id).first();
      assert.equal(usage.usage_count, 1);
    } finally {
      isolates.close();
    }
  });

  it("fails closed for a handle that exists in neither place", async () => {
    const isolates = openIsolates("absent");
    try {
      const signer = isolateFor(isolates.first);
      const { verified } = await signIn(signer);
      assert.equal(verified.status, 200, await verified.clone().text());

      const sessions = createD1WalletSessionStore({ db: isolates.second, storageKey: STORAGE_KEY });
      const tenants = createD1TenantDirectory({ db: isolates.second, storageKey: STORAGE_KEY });
      await sessions.hydrate();
      await tenants.hydrate();

      // Absent, not an error: the caller decides, and every caller here fails
      // closed on the `null`.
      assert.equal(await sessions.loadChallenge(handle()), null);
      assert.equal(await sessions.loadSession(handle()), null);
      assert.equal(await tenants.loadTenant(`acct_${"f".repeat(32)}`), null);
      assert.equal(await tenants.loadTenant("not-an-account-id"), null);
      assert.equal(await sessions.loadChallenge("short"), null);
      assert.equal(await sessions.loadSession("short"), null);
      assert.deepEqual(sessions.unreadable(), { challenges: 0, sessions: 0, staleKeyVersion: 0 });

      // A well-formed cookie for a handle the database does not have is still a
      // 401, with nothing created by the attempt.
      const session = await call(isolateFor(isolates.second), "/api/session", {
        headers: { origin: ORIGIN, cookie: `nodehub_session=${handle()}` },
      });
      assert.equal(session.status, 200);
      assert.equal((await session.json()).data.authenticated, false);
      const stored = await isolates.first.prepare("SELECT count(*) AS n FROM sessions").first();
      assert.equal(stored.n, 1);
    } finally {
      isolates.close();
    }
  });

  it("counts a row it cannot read instead of throwing or reporting it absent", async () => {
    const isolates = openIsolates("unreadable");
    try {
      const sessions = createD1WalletSessionStore({ db: isolates.second, storageKey: STORAGE_KEY });
      await sessions.hydrate();
      await writeChallenge(isolates.first, handle());
      const challenge = await isolates.first.prepare("SELECT id FROM auth_challenges").first();

      // The row is present and its handle is well formed; only its ciphertext is
      // unusable. That has to be visible as an unreadable row, not as an absent
      // one, or a wrong storage key would look exactly like an empty account.
      assert.equal(await sessions.loadChallenge(challenge.id), null);
      assert.equal(sessions.unreadable().challenges, 1);

      const account = `acct_${"a".repeat(32)}`;
      const organization = `org_${"b".repeat(32)}`;
      await writeAccount(isolates.first, account);
      await writeSession(isolates.first, handle(), account, organization);
      const session = await isolates.first.prepare("SELECT id FROM sessions").first();
      assert.equal(await sessions.loadSession(session.id), null);
      assert.deepEqual(sessions.unreadable(), { challenges: 1, sessions: 1, staleKeyVersion: 0 });

      // Nothing was published for either failed read, so nothing can be written
      // from them either.
      assert.equal(sessions.challenges.size, 0);
      assert.equal(sessions.sessions.size, 0);
    } finally {
      isolates.close();
    }
  });

  it("hydrates and serves a live set past the old 256-record ceiling", async () => {
    // The ceiling this change removes: a fresh isolate used to wide-select the
    // deployment's whole live set, so the 257th live session (or challenge) made
    // hydrate throw for every isolate that had not seen it — an availability
    // ceiling, and the next thing to bite a growing user base.
    const OLD_CEILING = 256;
    const WRITERS = 3;
    const PER_WRITER = 100;
    const isolates = openIsolateSet("ceiling", WRITERS + 2); // + a fresh store, + a fresh BFF isolate
    try {
      const challenges = [];
      const sessions = [];
      for (let writer = 0; writer < WRITERS; writer += 1) {
        const store = createD1WalletSessionStore({ db: isolates.connections[writer], storageKey: STORAGE_KEY });
        await store.hydrate();
        for (let index = 0; index < PER_WRITER; index += 1) {
          const challenge = handle();
          const session = handle();
          challenges.push(challenge);
          sessions.push(session);
          store.challenges.set(challenge, liveChallenge());
          store.sessions.set(session, liveSession());
        }
        store.persist();
        await store.flush();
      }
      assert.equal(challenges.length, WRITERS * PER_WRITER);
      assert.ok(challenges.length > OLD_CEILING, "the premise: past the ceiling this change removes");

      const live = (table) => isolates.connections[0]
        .prepare(`SELECT count(*) AS n FROM ${table} WHERE expires_at > ?`)
        .bind(Date.now())
        .first();
      assert.equal((await live("auth_challenges")).n, challenges.length, "every challenge row is durable");
      assert.equal((await live("sessions")).n, sessions.length, "every session row is durable");

      // A brand-new isolate: a connection that has never written, and a store
      // object that has never loaded a row. Its hydrate must succeed, and it must
      // not have to hold the live set to do it.
      const fresh = createD1WalletSessionStore({ db: isolates.connections[WRITERS], storageKey: STORAGE_KEY });
      await fresh.hydrate();
      assert.equal(fresh.challenges.size, 0, "hydrate is not a wide read any more");
      assert.equal(fresh.sessions.size, 0);

      // Ask it about every live handle. It has to answer for all of them, and it
      // must not retain all of them: the working set stays at its own bound while
      // the number of records it was asked about keeps growing.
      for (const id of challenges) assert.ok(await fresh.loadChallenge(id), `challenge ${id} must load`);
      for (const id of sessions) assert.ok(await fresh.loadSession(id), `session ${id} must load`);
      assert.ok(fresh.challenges.size <= OLD_CEILING, `retained ${fresh.challenges.size} challenges`);
      assert.ok(fresh.sessions.size <= OLD_CEILING, `retained ${fresh.sessions.size} sessions`);
      assert.ok(fresh.sessions.size < sessions.length, `retained ${fresh.sessions.size} of ${sessions.length} sessions`);
      assert.ok(fresh.challenges.size < challenges.length, `retained ${fresh.challenges.size} of ${challenges.length} challenges`);

      // And the end-to-end case the ceiling broke: an isolate that has never seen
      // the session still serves it, against a database that is already past the
      // ceiling when it hydrates.
      const { verified } = await signIn(isolateFor(isolates.connections[0]));
      assert.equal(verified.status, 200, await verified.clone().text());
      const cookie = verified.headers.getSetCookie()[0].split(";")[0];
      assert.equal((await live("sessions")).n, sessions.length + 1);

      const serving = isolateFor(isolates.connections[WRITERS + 1]);
      const session = await call(serving, "/api/session", { headers: { origin: ORIGIN, cookie } });
      assert.equal(session.status, 200, await session.clone().text());
      const data = (await session.json()).data;
      assert.equal(data.authenticated, true, "a session this isolate never loaded still authenticates");
      assert.equal(data.walletAddress, owner.address);
    } finally {
      isolates.close();
    }
  });

  it("refuses an account row set that outgrows the per-tenant cap", async () => {
    const isolates = openIsolates("cap");
    try {
      const reader = createD1TenantDirectory({ db: isolates.second, storageKey: STORAGE_KEY });
      await reader.hydrate();

      const signer = isolateFor(isolates.first);
      const { verified } = await signIn(signer);
      assert.equal(verified.status, 200, await verified.clone().text());
      const account = await isolates.first.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind("subject-one").first();
      const organization = await isolates.first.prepare("SELECT id FROM organizations WHERE account_id = ?").bind(account.id).first();

      // One member past the application's own limit, written by something that is
      // not this adapter.
      const insert = isolates.first.prepare("INSERT INTO organization_members (organization_id, account_id, subject_id, wallet_address, role, created_at) VALUES (?, ?, ?, ?, 'admin', ?)");
      for (let index = 1; index <= 101; index += 1) {
        await insert.bind(organization.id, account.id, `overflow-${index}`, walletFor(index), new Date().toISOString()).run();
      }

      // The same failure the full hydrate produces, rather than a silently
      // truncated account.
      await assert.rejects(async () => { await reader.loadTenant(account.id); }, /TENANT_DIRECTORY_STORAGE_CAPACITY_EXCEEDED/);
      assert.equal(reader.size(), 0);
    } finally {
      isolates.close();
    }
  });

  it("a cached 30-day session is revoked across isolates and a stale refresh cannot recreate its row", async () => {
    const isolates = openIsolates("remembered-revocation");
    try {
      const writer = createD1WalletSessionStore({ db: isolates.first, storageKey: STORAGE_KEY });
      const reader = createD1WalletSessionStore({ db: isolates.second, storageKey: STORAGE_KEY });
      await writer.hydrate(); await reader.hydrate();
      const id = handle();
      const original = liveSession({ expires: Date.now() + 30 * 24 * 3600000 });
      writer.sessions.set(id, original); writer.persist(); await writer.flush();
      const cached = await reader.loadSession(id);
      assert.equal(cached.expires, original.expires);
      assert.equal(await reader.isSessionActive(id), true);
      writer.sessions.delete(id); writer.persist(); await writer.flush();
      assert.equal(await reader.isSessionActive(id), false);
      cached.accessToken = "stale-rotated-access"; cached.refreshToken = "stale-rotated-refresh";
      reader.persist();
      await assert.rejects(reader.flush(), { code: "SIGN_IN_REQUIRED", status: 401 });
      assert.equal(await isolates.first.prepare("SELECT id FROM sessions WHERE id = ?").bind(id).first(), null);
      assert.equal(reader.sessions.has(id), false);
    } finally { isolates.close(); }
  });

  it("a remembered challenge keeps its signed preference through a different D1 verifier and browser restart", async () => {
    const isolates = openIsolates("remembered-signin");
    try {
      const issued = await issueChallenge(isolateFor(isolates.first), true);
      const before = Date.now();
      const verified = await call(isolateFor(isolates.second), "/api/auth/verify", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", cookie: issued.cookie }, body: JSON.stringify({ message: issued.body.message, signature: await owner.signMessage({ message: issued.body.message }) }) });
      assert.equal(verified.status, 200, await verified.clone().text());
      assert.match(verified.headers.getSetCookie()[0], /Max-Age=2592000/);
      const cookie = verified.headers.getSetCookie()[0].split(";")[0];
      const session = await call(isolateFor(isolates.first), "/api/session", { headers: { origin: ORIGIN, cookie } });
      const view = (await session.json()).data;
      assert.equal(view.authenticated, true);
      const expiry = Date.parse(view.expiresAt), ttl = 30 * 24 * 3600000;
      assert.ok(expiry >= before + ttl && expiry <= Date.now() + ttl);
      const row = await isolates.first.prepare("SELECT expires_at FROM sessions WHERE id = ?").bind(cookie.split("=")[1]).first();
      assert.equal(row.expires_at, expiry);
    } finally { isolates.close(); }
  });

  it("a racing DELETE between refresh preparation and D1 UPDATE prevents resurrection", async () => {
    const isolates = openIsolates("remembered-delete-race");
    try {
      const writer = createD1WalletSessionStore({ db: isolates.first, storageKey: STORAGE_KEY });
      await writer.hydrate();
      const id = handle();
      writer.sessions.set(id, liveSession()); writer.persist(); await writer.flush();
      let raced = false;
      const racingDb = {
        prepare: sql => isolates.second.prepare(sql),
        batch: async statements => {
          if (statements.some(statement => statement.__sql.startsWith("UPDATE sessions"))) {
            raced = true;
            await isolates.first.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
          }
          return isolates.second.batch(statements);
        },
      };
      const reader = createD1WalletSessionStore({ db: racingDb, storageKey: STORAGE_KEY });
      await reader.hydrate();
      const cached = await reader.loadSession(id);
      cached.accessToken = "racing-access"; cached.refreshToken = "racing-refresh";
      reader.persist();
      await assert.rejects(reader.flush(), { code: "SIGN_IN_REQUIRED" });
      assert.equal(raced, true);
      assert.equal(await isolates.first.prepare("SELECT id FROM sessions WHERE id = ?").bind(id).first(), null);
    } finally { isolates.close(); }
  });

  it("a stale isolate cannot overwrite newer provider tokens or extend the absolute expiry", async () => {
    const isolates = openIsolates("remembered-rotation-conflict");
    try {
      const writer = createD1WalletSessionStore({ db: isolates.first, storageKey: STORAGE_KEY });
      const reader = createD1WalletSessionStore({ db: isolates.second, storageKey: STORAGE_KEY });
      await writer.hydrate(); await reader.hydrate();
      const id = handle(), original = liveSession({ expires: Date.now() + 30 * 24 * 3600000 });
      writer.sessions.set(id, original); writer.persist(); await writer.flush();
      const stale = await reader.loadSession(id);
      original.accessToken = "winner-access"; original.refreshToken = "winner-refresh";
      writer.persist(); await writer.flush();
      stale.accessToken = "loser-access"; stale.refreshToken = "loser-refresh";
      reader.persist();
      await assert.rejects(reader.flush(), { code: "SIGN_IN_REQUIRED" });
      assert.equal((await reader.loadSession(id)).refreshToken, "winner-refresh");
      original.expires += 1;
      writer.persist();
      await assert.rejects(writer.flush(), /WALLET_SESSION_STORAGE_INVALID/);
      const row = await isolates.first.prepare("SELECT expires_at FROM sessions WHERE id = ?").bind(id).first();
      assert.equal(row.expires_at, stale.expires);
    } finally { isolates.close(); }
  });

  for (const resolution of ["deleted", "rotated"]) {
    it(`a handled rotation conflict is not replayed after the session was ${resolution}`, async () => {
      const isolates = openIsolates(`remembered-conflict-recovery-${resolution}`);
      try {
        const writer = createD1WalletSessionStore({ db: isolates.first, storageKey: STORAGE_KEY });
        const reader = createD1WalletSessionStore({ db: isolates.second, storageKey: STORAGE_KEY });
        await writer.hydrate(); await reader.hydrate();
        const id = handle(), challengeId = handle(), original = liveSession();
        writer.sessions.set(id, original); writer.persist(); await writer.flush();
        const stale = await reader.loadSession(id);
        if (resolution === "deleted") writer.sessions.delete(id);
        else { original.accessToken = "winner-access"; original.refreshToken = "winner-refresh"; }
        writer.persist(); await writer.flush();
        stale.accessToken = "loser-access"; stale.refreshToken = "loser-refresh";
        reader.challenges.set(challengeId, liveChallenge());
        reader.persist();
        await assert.rejects(reader.flush(), { code: "SIGN_IN_REQUIRED", status: 401 });
        assert.equal(reader.sessions.has(id), false);
        if (resolution === "rotated") assert.equal((await reader.loadSession(id)).refreshToken, "winner-refresh");
        // The next read request flushes without persist(). It must process the
        // rebuilt delta, without repeating the previous request's handled 401.
        await reader.flush();
        assert.ok(await isolates.first.prepare("SELECT id FROM auth_challenges WHERE id = ?").bind(challengeId).first());
        const row = await isolates.first.prepare("SELECT id FROM sessions WHERE id = ?").bind(id).first();
        assert.equal(Boolean(row), resolution === "rotated");
        assert.equal(await reader.isSessionActive(id), resolution === "rotated");
        await reader.flush();
      } finally { isolates.close(); }
    });
  }

  it("publishes no authenticated session when its 30-day cap passes during the final durable refresh flush", async () => {
    const isolates = openIsolates("remembered-final-flush-expiry");
    const realNow = Date.now;
    let time = realNow(), expireDuringFlush = false;
    Date.now = () => time;
    try {
      const db = {
        prepare: sql => isolates.first.prepare(sql),
        batch: async statements => {
          const result = await isolates.first.batch(statements);
          if (expireDuringFlush && statements.some(statement => statement.__sql.startsWith("UPDATE sessions"))) time += 1;
          return result;
        },
      };
      const handler = isolateFor(db);
      const { verified } = await signIn(handler, true);
      assert.equal(verified.status, 200, await verified.clone().text());
      const cookie = verified.headers.getSetCookie()[0].split(";")[0];
      time += 30 * 24 * 3600000 - 1;
      await isolates.first.prepare("INSERT INTO auth_session_activity (session_id, last_activity_at) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET last_activity_at = excluded.last_activity_at").bind(cookie.split("=")[1], time - 1000).run();
      expireDuringFlush = true;
      const expired = await call(handler, "/api/session", { headers: { origin: ORIGIN, cookie } });
      assert.equal(expired.status, 401, await expired.clone().text());
      const body = await expired.json();
      assert.equal(body.error.code, "SIGN_IN_REQUIRED");
      assert.equal(body.data, undefined);
      assert.equal(JSON.stringify(body).includes(owner.address), false);
      const replay = await call(isolateFor(isolates.second), "/api/session", { headers: { origin: ORIGIN, cookie } });
      assert.equal((await replay.json()).data.authenticated, false);
    } finally { Date.now = realNow; isolates.close(); }
  });
});
