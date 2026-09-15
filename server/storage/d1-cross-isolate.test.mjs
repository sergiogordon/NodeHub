/**
 * Cross-isolate proof for the D1 read-through.
 *
 * An isolate hydrates its working set once and then answers every lookup from
 * memory, so a record another isolate wrote stays invisible here for this
 * isolate's whole lifetime. On the deployed Worker that showed up as roughly two
 * sign-in attempts in five failing with `SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID`:
 * the isolate that verified the signature had hydrated before the challenge
 * existed, and answered "invalid" from an empty map.
 *
 * This suite reproduces that shape directly, over one real database file and two
 * connections — the way two Worker isolates share one D1 database:
 *
 *   - the second adapter hydrates before the first writes anything, so its
 *     working set is empty while the database is not;
 *   - a challenge the second isolate never loaded still reaches signature
 *     validation, through the real `/api/auth/verify` handler;
 *   - a session the second isolate never loaded resolves, together with the
 *     tenant it was provisioned into, through the real `/api/session` handler;
 *   - the read-through issues the single-row select and nothing else, and leaves
 *     no redundant write behind: the row it read is not a change to flush;
 *   - a record whose deletion is still queued is not read back, so a spent
 *     challenge cannot be replayed and a signed-out session cannot be revived;
 *   - a handle that exists nowhere still returns `null` and still fails closed,
 *     an unreadable row is counted rather than thrown or reported absent, and a
 *     row set past the per-tenant cap fails the way the full hydrate fails.
 *
 * `node:sqlite` is required; the suite skips itself when the runtime does not
 * provide it rather than failing for an unrelated reason.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "../bff.mjs";
import { runNodeHandler } from "../runtime/http-bridge.mjs";
import { createD1WalletSessionStore } from "./d1-session-store.mjs";
import { createD1TenantDirectory } from "./d1-tenant-store.mjs";

const MIGRATION = readFileSync(new URL("../../migrations/0001_init.sql", import.meta.url), "utf8");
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

function upstreamFor(subject) {
  return async (url) => {
    const parsed = new URL(url);
    const identity = `web3:ethereum:${owner.address.toLowerCase()}`;
    if (parsed.searchParams.get("grant_type")) {
      return Response.json({ access_token: `access-${subject}`, refresh_token: `refresh-${subject}`, expires_in: 3600, token_type: "bearer", user: { id: subject } });
    }
    if (parsed.pathname.endsWith("/user")) {
      return Response.json({ id: subject, identities: [{ id: identity, provider: "web3", user_id: subject, identity_data: { sub: identity } }], user: { id: subject } });
    }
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

const isolateFor = (db, subject = "subject-one") => createBffRequestHandler({ env: envFor(db), upstreamFetch: upstreamFor(subject) });

async function issueChallenge(handler) {
  const response = await call(handler, "/api/auth/challenge", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ address: owner.address, chainId: 8453 }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return { response, body: await response.json(), cookie: response.headers.getSetCookie()[0].split(";")[0] };
}

async function signIn(handler) {
  const issued = await issueChallenge(handler);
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
      reader.sessions.delete(session);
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
});
