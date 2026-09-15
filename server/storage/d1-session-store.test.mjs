import test from "node:test";
import assert from "node:assert/strict";
import { createD1WalletSessionStore } from "./d1-session-store.mjs";

const STORAGE_KEY = "7f".repeat(32);
const WALLET = `0x${"ab".repeat(20)}`;
const HANDLE = "a".repeat(43);
const SECOND_HANDLE = "b".repeat(43);
const TENANT = `acct_${"1".repeat(32)}`;
const ORGANIZATION = `org_${"2".repeat(32)}`;
const ORIGIN = "http://localhost:5173";

function normalize(sql) {
  return String(sql).replace(/\s+/g, " ").trim();
}

class FakeStatement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new FakeStatement(this.db, this.sql, params);
  }

  async all() {
    if (this.db.failReads > 0) {
      this.db.failReads -= 1;
      throw new Error("D1_READ_ERROR");
    }
    this.db.statements.push(this.sql);
    return this.db.select(this.sql, this.params);
  }

  async first() {
    const result = await this.all();
    return result.results[0] ?? null;
  }

  async run() {
    this.db.statements.push(this.sql);
    return this.db.execute(this.sql, this.params);
  }
}

class FakeD1 {
  constructor() {
    this.tables = { auth_challenges: new Map(), sessions: new Map() };
    this.statements = [];
    this.failWrites = 0;
    this.failReads = 0;
    this.failAfter = null;
    this.batchCalls = 0;
  }

  prepare(sql) {
    return new FakeStatement(this, normalize(sql));
  }

  select(sql, params = []) {
    const live = (rows) => (sql.includes("expires_at > ?")
      ? [...rows.values()].filter(row => Number(row.expires_at) > Number(params[0]))
      : [...rows.values()]).map(row => ({ ...row }));
    if (sql.startsWith("SELECT") && sql.includes("auth_challenges")) return { results: live(this.tables.auth_challenges) };
    if (sql.startsWith("SELECT") && sql.includes("sessions")) return { results: live(this.tables.sessions) };
    throw new Error(`UNEXPECTED_SELECT: ${sql}`);
  }

  execute(sql, params) {
    if (sql.startsWith("INSERT INTO auth_challenges")) {
      const [id, origin, walletAddress, chainId, message, expiresAt, createdAt] = params;
      const previous = this.tables.auth_challenges.get(id);
      this.tables.auth_challenges.set(id, { id, origin, wallet_address: walletAddress, chain_id: chainId, message, expires_at: expiresAt, created_at: previous?.created_at ?? createdAt });
      return { success: true };
    }
    if (sql.startsWith("INSERT INTO sessions")) {
      const [id, accountId, organizationId, subject, walletAddress, chainId, origin, keyVersion, access, refresh, accessExpires, expires, createdAt, updatedAt] = params;
      const previous = this.tables.sessions.get(id);
      this.tables.sessions.set(id, {
        id,
        account_id: accountId,
        organization_id: organizationId,
        unetwork_subject: subject,
        wallet_address: walletAddress,
        chain_id: chainId,
        origin,
        key_version: keyVersion,
        encrypted_access_token: access,
        encrypted_refresh_token: refresh,
        access_expires_at: accessExpires,
        expires_at: expires,
        created_at: previous?.created_at ?? createdAt,
        updated_at: updatedAt,
      });
      return { success: true };
    }
    if (sql.startsWith("DELETE FROM auth_challenges")) {
      if (sql.includes("WHERE expires_at <= ?")) {
        for (const [id, row] of this.tables.auth_challenges) if (Number(row.expires_at) <= Number(params[0])) this.tables.auth_challenges.delete(id);
      } else {
        this.tables.auth_challenges.delete(params[0]);
      }
      return { success: true };
    }
    if (sql.startsWith("DELETE FROM sessions")) {
      if (sql.includes("WHERE expires_at <= ?")) {
        for (const [id, row] of this.tables.sessions) if (Number(row.expires_at) <= Number(params[0])) this.tables.sessions.delete(id);
      } else {
        this.tables.sessions.delete(params[0]);
      }
      return { success: true };
    }
    throw new Error(`UNEXPECTED_WRITE: ${sql}`);
  }

  async batch(statements) {
    if (this.failWrites > 0) {
      this.failWrites -= 1;
      throw new Error("D1_ERROR");
    }
    this.batchCalls += 1;
    for (const [index, statement] of statements.entries()) {
      await statement.run();
      if (this.failAfter !== null && index + 1 >= this.failAfter) {
        this.failAfter = null;
        // A chunked batch can apply a prefix and then fail, which is the case a
        // retry has to reconcile rather than assume the whole batch rolled back.
        throw new Error("D1_PARTIAL_FAILURE");
      }
    }
  }
}

function challenge(overrides = {}) {
  return { origin: ORIGIN, walletAddress: WALLET, chainId: 8453, message: "unitynodes.io wants you to sign in with your Ethereum account", expires: 1_800_000_000_000, ...overrides };
}

function session(overrides = {}) {
  return {
    accessToken: "access-token-value",
    refreshToken: "refresh-token-value",
    accessExpires: 1_800_000_000_000,
    origin: ORIGIN,
    subjectId: "unity-subject-1",
    walletAddress: WALLET,
    chainId: 8453,
    tenantId: TENANT,
    organizationId: ORGANIZATION,
    expires: 1_800_000_600_000,
    refreshing: null,
    ...overrides,
  };
}

function storeOn(db, options = {}) {
  return createD1WalletSessionStore({ db, storageKey: STORAGE_KEY, now: () => 1_700_000_000_000, ...options });
}

test("hydrate reads the database once per isolate", async () => {
  const db = new FakeD1();
  const store = storeOn(db);

  await Promise.all([store.hydrate(), store.hydrate()]);
  await store.hydrate();

  assert.equal(db.statements.filter(sql => sql.startsWith("SELECT")).length, 2);
});

test("a session written by one isolate is readable by a fresh isolate", async () => {
  const db = new FakeD1();
  const writer = storeOn(db);
  await writer.hydrate();
  writer.challenges.set(HANDLE, challenge());
  writer.sessions.set(HANDLE, session());
  writer.persist();
  await writer.flush();

  // A new store object is what a Worker isolate recycle looks like.
  const reader = storeOn(db);
  await reader.hydrate();
  assert.equal(reader.sessions.size, 1);
  assert.equal(reader.challenges.size, 1);
  assert.deepEqual(reader.sessions.get(HANDLE), session());
  assert.equal(reader.challenges.get(HANDLE).message, challenge().message);
});

test("provider tokens are not recoverable from the stored row", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.sessions.set(HANDLE, session());
  store.persist();
  await store.flush();

  const row = db.tables.sessions.get(HANDLE);
  const serialized = JSON.stringify(row);
  assert.equal(serialized.includes("access-token-value"), false);
  assert.equal(serialized.includes("refresh-token-value"), false);
  assert.match(row.encrypted_access_token, /^v1\./);
  assert.match(row.encrypted_refresh_token, /^v1\./);

  const challengeRow = db.tables.auth_challenges.get(HANDLE);
  assert.equal(challengeRow, undefined);
});

test("a ciphertext moved to another row is scoped to that row instead of taking down the isolate", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.sessions.set(HANDLE, session());
  store.sessions.set(SECOND_HANDLE, session({ accessToken: "second-access", refreshToken: "second-refresh" }));
  store.persist();
  await store.flush();

  const victim = db.tables.sessions.get(SECOND_HANDLE);
  const donor = db.tables.sessions.get(HANDLE);

  // The attacker has database write access but not the Worker Secret, so the
  // value they copy cannot be opened as the victim's token.
  db.tables.sessions.set(SECOND_HANDLE, { ...victim, encrypted_access_token: donor.encrypted_access_token });
  const afterMove = storeOn(db);
  await afterMove.hydrate();
  assert.deepEqual([...afterMove.sessions.keys()], [HANDLE]);
  assert.deepEqual(afterMove.unreadable(), { challenges: 0, sessions: 1, staleKeyVersion: 0 });
  // Left in place for investigation rather than deleted.
  assert.equal(db.tables.sessions.size, 2);

  // Swapping the two token columns inside one row is the same failure.
  db.tables.sessions.set(SECOND_HANDLE, { ...victim, encrypted_access_token: victim.encrypted_refresh_token });
  const afterSwap = storeOn(db);
  await afterSwap.hydrate();
  assert.deepEqual([...afterSwap.sessions.keys()], [HANDLE]);
  assert.deepEqual(afterSwap.unreadable(), { challenges: 0, sessions: 1, staleKeyVersion: 0 });
});

test("a wrong storage key is a decrypt failure, never a silent empty session", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.sessions.set(HANDLE, session());
  store.persist();
  await store.flush();

  await assert.rejects(storeOn(db, { storageKey: "11".repeat(32) }).hydrate(), /WALLET_SESSION_STORAGE_INVALID/);
});

test("removing a session deletes the row", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.sessions.set(HANDLE, session());
  store.persist();
  await store.flush();
  assert.equal(db.tables.sessions.size, 1);

  store.sessions.delete(HANDLE);
  store.persist();
  await store.flush();
  assert.equal(db.tables.sessions.size, 0);

  const reader = storeOn(db);
  await reader.hydrate();
  assert.equal(reader.sessions.size, 0);
});

test("a read-only request performs no write", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();

  const before = db.batchCalls;
  store.persist();
  await store.flush();
  assert.equal(db.batchCalls, before);
});

test("a failed write is not reported as durable, and a later flush retries it", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.sessions.set(HANDLE, session());
  store.persist();

  db.failWrites = 1;
  await assert.rejects(store.flush(), /SESSION_STORAGE_UNAVAILABLE/);
  assert.equal(db.tables.sessions.size, 0);

  // The record stayed dirty, so the next request retries it.
  store.persist();
  await store.flush();
  assert.equal(db.tables.sessions.size, 1);
});

test("a retry after a failed flush does not need another mutation", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.sessions.set(HANDLE, session());
  store.persist();

  db.failWrites = 1;
  await assert.rejects(store.flush(), /SESSION_STORAGE_UNAVAILABLE/);
  await store.flush();
  assert.equal(db.tables.sessions.size, 1);
});

test("an unencodable record fails the request instead of writing a partial change", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.challenges.set(HANDLE, challenge({ message: "x".repeat(64 * 1024 + 1) }));

  store.persist();
  await assert.rejects(store.flush(), /WALLET_SESSION_STORAGE_INVALID/);
  assert.equal(db.tables.auth_challenges.size, 0);
});

test("the runtime-only refreshing promise is never stored or compared", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  const live = session({ refreshing: Promise.resolve() });
  store.sessions.set(HANDLE, live);
  store.persist();
  await store.flush();

  const refresh = live.refreshing;
  live.refreshing = null;
  const before = db.batchCalls;
  store.persist();
  await store.flush();
  assert.equal(db.batchCalls, before, "clearing a runtime-only field must not rewrite the row");
  assert.equal(db.tables.sessions.size, 1);
  await refresh;
});

test("the adapter rejects an unusable configuration", () => {
  assert.throws(() => createD1WalletSessionStore({ storageKey: STORAGE_KEY }), /CONFIG_INVALID/);
  assert.throws(() => createD1WalletSessionStore({ db: {}, storageKey: STORAGE_KEY }), /CONFIG_INVALID/);
  assert.throws(() => createD1WalletSessionStore({ db: new FakeD1() }), /CONFIG_INVALID/);
  assert.throws(() => createD1WalletSessionStore({ db: new FakeD1(), storageKey: "not-hex" }), /STORAGE_KEY_INVALID/);
  assert.throws(() => createD1WalletSessionStore({ db: new FakeD1(), storageKey: new Uint8Array(31) }), /CONFIG_INVALID/);
  assert.throws(() => createD1WalletSessionStore({ db: new FakeD1(), storageKey: STORAGE_KEY, keyVersion: 0 }), /KEY_VERSION_INVALID/);
});

test("a transient read failure is retryable instead of poisoning the isolate", async () => {
  const db = new FakeD1();
  const store = storeOn(db);

  db.failReads = 1;
  await assert.rejects(store.hydrate(), /D1_READ_ERROR/);

  // The rejected memo must not be cached for the isolate's lifetime.
  await store.hydrate();
  assert.equal(store.sessions.size, 0);
});

test("a capacity overflow fails loudly instead of silently truncating the working set", async () => {
  const db = new FakeD1();
  for (let index = 0; index <= 256; index += 1) {
    const id = String(index).padStart(43, "0");
    db.tables.auth_challenges.set(id, { id, expires_at: 1_800_000_000_000 });
  }
  const store = storeOn(db);

  await assert.rejects(store.hydrate(), /WALLET_SESSION_STORAGE_CAPACITY_EXCEEDED/);
  await assert.rejects(store.hydrate(), /WALLET_SESSION_STORAGE_CAPACITY_EXCEEDED/);
});

test("expired rows are excluded from the working set and cleaned up", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.sessions.set(HANDLE, session());
  store.challenges.set(HANDLE, challenge({ expires: 1_600_000_000_000 }));
  store.persist();
  await store.flush();
  assert.equal(db.tables.auth_challenges.size, 1);

  // A later isolate's clock is past the challenge TTL.
  const later = createD1WalletSessionStore({ db, storageKey: STORAGE_KEY, now: () => 1_700_000_000_000 });
  await later.hydrate();
  assert.equal(later.challenges.size, 0);
  assert.equal(later.sessions.size, 1, "the live session is still loaded");
  assert.equal(db.tables.auth_challenges.size, 0, "the expired challenge was purged");
});

test("a rotation in progress is reported apart from unreadable rows", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.sessions.set(HANDLE, session());
  store.sessions.set(SECOND_HANDLE, session({ accessToken: "second-access", refreshToken: "second-refresh" }));
  store.persist();
  await store.flush();

  // One row is still on the previous key version while the other has rotated.
  db.tables.sessions.get(SECOND_HANDLE).key_version = 2;
  const rotated = storeOn(db);
  await rotated.hydrate();
  assert.deepEqual([...rotated.sessions.keys()], [HANDLE]);
  assert.deepEqual(rotated.unreadable(), { challenges: 0, sessions: 0, staleKeyVersion: 1 });

  // A deployment whose key version matches nothing is an operator error, not an
  // account without sessions.
  for (const row of db.tables.sessions.values()) row.key_version = 2;
  await assert.rejects(storeOn(db).hydrate(), /WALLET_SESSION_STORAGE_KEY_VERSION_STALE/);
});

test("a hydrate that fails leaves no partially loaded working set", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.sessions.set(HANDLE, session());
  store.challenges.set(HANDLE, challenge());
  store.persist();
  await store.flush();

  // The challenge rows are all unreadable, so hydration must fail. The session
  // row is readable, so a hydrate that published as it went would leave that
  // session behind for a retry to trust.
  db.tables.auth_challenges.set(HANDLE, { ...db.tables.auth_challenges.get(HANDLE), message: "v1.not-a-real-envelope" });
  const retrying = storeOn(db);
  await assert.rejects(retrying.hydrate(), /WALLET_SESSION_STORAGE_INVALID/);
  assert.equal(retrying.sessions.size, 0, "a failed hydrate must not publish a partial working set");
  assert.equal(retrying.challenges.size, 0);

  // The memo was cleared, so the *same* store can retry once the data is
  // readable again: a failed hydrate must not poison the instance.
  db.tables.auth_challenges.clear();
  await retrying.hydrate();
  assert.equal(retrying.sessions.size, 1);
  assert.equal(retrying.challenges.size, 0);
});

test("a delta queued while a flush is in flight is not dropped", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.sessions.set(HANDLE, session());
  store.persist();

  // The first flush suspends on I/O; a second request queues its own delta in
  // the same isolate before that write resolves.
  const first = store.flush();
  store.sessions.set(SECOND_HANDLE, session({ accessToken: "second-access", refreshToken: "second-refresh" }));
  store.persist();
  await first;

  assert.equal(db.tables.sessions.size, 2);
});

test("a failed flush keeps a concurrently queued delta for the next attempt", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.sessions.set(HANDLE, session());
  store.persist();

  db.failWrites = 1;
  const first = store.flush();
  store.sessions.set(SECOND_HANDLE, session({ accessToken: "second-access", refreshToken: "second-refresh" }));
  store.persist();
  await assert.rejects(first, /SESSION_STORAGE_UNAVAILABLE/);

  await store.flush();
  assert.deepEqual([...db.tables.sessions.keys()].sort(), [HANDLE, SECOND_HANDLE].sort());
});

test("a partially applied batch is reconciled by the retry", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.sessions.set(HANDLE, session());
  store.sessions.set(SECOND_HANDLE, session({ accessToken: "second-access", refreshToken: "second-refresh" }));
  store.persist();

  // Apply the first statement, then fail: the retry re-sends both upserts.
  db.failAfter = 1;
  await assert.rejects(store.flush(), /SESSION_STORAGE_UNAVAILABLE/);
  await store.flush();

  assert.equal(db.tables.sessions.size, 2);
  const reader = storeOn(db);
  await reader.hydrate();
  assert.deepEqual([...reader.sessions.keys()].sort(), [HANDLE, SECOND_HANDLE].sort());
  assert.equal(reader.sessions.get(SECOND_HANDLE).accessToken, "second-access");
});
