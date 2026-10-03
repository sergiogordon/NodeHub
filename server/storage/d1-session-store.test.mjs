import test from "node:test";
import assert from "node:assert/strict";
import { WORKING_SET_CAP, createD1WalletSessionStore } from "./d1-session-store.mjs";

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
    // Both filters D1 applies are applied here. A single-row select that returned
    // the whole table would let the read path answer with somebody else's row and
    // still pass, which is the one thing these tests exist to catch.
    const byId = sql.includes("WHERE id = ?");
    const id = byId ? params[0] : null;
    const cutoff = Number(params[byId ? 1 : 0]);
    const live = (rows) => [...rows.values()]
      .filter(row => (sql.includes("expires_at > ?") ? Number(row.expires_at) > cutoff : true))
      .filter(row => (byId ? row.id === id : true))
      .map(row => ({ ...row }));
    if (sql.startsWith("SELECT") && sql.includes("auth_challenges")) return { results: live(this.tables.auth_challenges) };
    if (sql.startsWith("SELECT") && sql.includes("sessions")) return { results: live(this.tables.sessions) };
    throw new Error(`UNEXPECTED_SELECT: ${sql}`);
  }

  execute(sql, params) {
    if (sql.startsWith("UPDATE sessions")) {
      const [accountId, organizationId, subject, walletAddress, chainId, origin, keyVersion, access, refresh, accessExpires, updatedAt, id, expires, cutoff, expectedRefresh] = params;
      const previous = this.tables.sessions.get(id);
      if (!previous || previous.expires_at !== expires || previous.expires_at <= cutoff || previous.encrypted_refresh_token !== expectedRefresh) return { success: true, results: [] };
      this.tables.sessions.set(id, { ...previous, account_id: accountId, organization_id: organizationId, unetwork_subject: subject, wallet_address: walletAddress, chain_id: chainId, origin, key_version: keyVersion, encrypted_access_token: access, encrypted_refresh_token: refresh, access_expires_at: accessExpires, updated_at: updatedAt });
      return { success: true, results: [{ id }] };
    }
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
    const results = [];
    for (const [index, statement] of statements.entries()) {
      results.push(await statement.run());
      if (this.failAfter !== null && index + 1 >= this.failAfter) {
        this.failAfter = null;
        // A chunked batch can apply a prefix and then fail, which is the case a
        // retry has to reconcile rather than assume the whole batch rolled back.
        throw new Error("D1_PARTIAL_FAILURE");
      }
    }
    return results;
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

test("hydrate reads one bounded key probe per isolate", async () => {
  const db = new FakeD1();
  const store = storeOn(db);

  await Promise.all([store.hydrate(), store.hydrate()]);
  await store.hydrate();

  const reads = db.statements.filter(sql => sql.startsWith("SELECT"));
  assert.equal(reads.length, 2, "one probe per table, memoized for the isolate");
  // A bounded sample is the whole point: the deployment's live set must not
  // decide whether a fresh isolate can serve a request.
  assert.ok(reads.every(sql => /LIMIT 3$/.test(sql)), `every hydrate read is capped: ${reads.join(" | ")}`);
});

test("a session written by one isolate is readable by a fresh isolate", async () => {
  const db = new FakeD1();
  const writer = storeOn(db);
  await writer.hydrate();
  writer.challenges.set(HANDLE, challenge());
  writer.sessions.set(HANDLE, session());
  writer.persist();
  await writer.flush();

  // A new store object is what a Worker isolate recycle looks like. Its working
  // set starts empty — hydrate no longer holds the live set — and the rows are
  // still reachable one at a time, by the handle the cookie carries.
  const reader = storeOn(db);
  await reader.hydrate();
  assert.equal(reader.sessions.size, 0);
  assert.equal(reader.challenges.size, 0);
  assert.deepEqual(await reader.loadSession(HANDLE), session());
  assert.equal((await reader.loadChallenge(HANDLE)).message, challenge().message);
  assert.equal(reader.sessions.size, 1);
  assert.equal(reader.challenges.size, 1);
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
  // The bad row is scoped to itself: the isolate still hydrates, the readable
  // session still loads, and the unreadable one is counted rather than thrown.
  assert.equal(await afterMove.loadSession(SECOND_HANDLE), null);
  assert.ok(await afterMove.loadSession(HANDLE), "the readable session still loads");
  assert.deepEqual(afterMove.unreadable(), { challenges: 0, sessions: 1, staleKeyVersion: 0 });
  // Left in place for investigation rather than deleted.
  assert.equal(db.tables.sessions.size, 2);

  // Swapping the two token columns inside one row is the same failure.
  db.tables.sessions.set(SECOND_HANDLE, { ...victim, encrypted_access_token: victim.encrypted_refresh_token });
  const afterSwap = storeOn(db);
  await afterSwap.hydrate();
  assert.equal(await afterSwap.loadSession(SECOND_HANDLE), null);
  assert.ok(await afterSwap.loadSession(HANDLE));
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

function deleteStatements(db) {
  return db.statements.filter(sql => sql === "DELETE FROM auth_challenges WHERE id = ?");
}

test("replacing a challenge deletes the row an isolate never loaded", async () => {
  const db = new FakeD1();
  const writer = storeOn(db);
  await writer.hydrate();
  writer.challenges.set(HANDLE, challenge());
  writer.persist();
  await writer.flush();
  assert.equal(db.tables.auth_challenges.has(HANDLE), true);

  // The replacement is normally answered by a different isolate than the one
  // that issued the handle, so the row is nowhere in this working set.
  const replacer = storeOn(db);
  await replacer.hydrate();
  assert.equal(replacer.challenges.has(HANDLE), false);
  replacer.challenges.delete(HANDLE);
  replacer.revokeChallenge(HANDLE);
  replacer.challenges.set(SECOND_HANDLE, challenge({ message: "replacement" }));
  replacer.persist();
  await replacer.flush();

  assert.equal(db.tables.auth_challenges.has(HANDLE), false, "the replaced row is not left for its TTL");
  assert.equal(db.tables.auth_challenges.has(SECOND_HANDLE), true);
  assert.equal(await replacer.loadChallenge(HANDLE), null);

  const fresh = storeOn(db);
  await fresh.hydrate();
  assert.equal(await fresh.loadChallenge(HANDLE), null);
});

test("revoking a handle that has no row is a no-op", async () => {
  const db = new FakeD1();
  const writer = storeOn(db);
  await writer.hydrate();
  writer.challenges.set(HANDLE, challenge());
  writer.persist();
  await writer.flush();
  const before = [...db.tables.auth_challenges.keys()].sort();

  const store = storeOn(db);
  await store.hydrate();
  store.revokeChallenge(SECOND_HANDLE);
  store.persist();
  await store.flush();

  assert.deepEqual([...db.tables.auth_challenges.keys()].sort(), before);
  const reader = storeOn(db);
  await reader.hydrate();
  assert.equal((await reader.loadChallenge(HANDLE)).message, challenge().message);
  // The statement reaches D1 either way: the no-op is the SQL matching no row,
  // not a deletion this adapter failed to queue.
  assert.equal(deleteStatements(db).length, 1);
});

test("a revocation a failed flush did not write is retried, and applied exactly once", async () => {
  const db = new FakeD1();
  const writer = storeOn(db);
  await writer.hydrate();
  writer.challenges.set(HANDLE, challenge());
  writer.persist();
  await writer.flush();
  assert.equal(deleteStatements(db).length, 0);

  const replacer = storeOn(db);
  await replacer.hydrate();
  replacer.revokeChallenge(HANDLE);
  replacer.persist();
  db.failWrites = 1;
  await assert.rejects(replacer.flush(), /SESSION_STORAGE_UNAVAILABLE/);

  // The write did not land, so the row is still there and no delete was sent.
  assert.equal(db.tables.auth_challenges.has(HANDLE), true);
  assert.equal(deleteStatements(db).length, 0);
  // A read-through must not put the row back while the revocation is queued: the
  // working set would then hold the record the delete is still meant to remove.
  assert.equal(await replacer.loadChallenge(HANDLE), null);

  await replacer.flush();
  assert.equal(db.tables.auth_challenges.has(HANDLE), false);
  assert.equal(deleteStatements(db).length, 1);

  // The revocation is dropped once its batch lands, so the next persist re-sends
  // nothing.
  replacer.persist();
  await replacer.flush();
  assert.equal(deleteStatements(db).length, 1);
});

test("a revoked handle the working set puts back is not deleted", async () => {
  const db = new FakeD1();
  const writer = storeOn(db);
  await writer.hydrate();
  writer.challenges.set(HANDLE, challenge());
  writer.persist();
  await writer.flush();

  const broker = storeOn(db);
  await broker.hydrate();
  const previous = await broker.loadChallenge(HANDLE);
  assert.ok(previous);
  // The rollback `challenge()` runs when the persist fails: the replacement is
  // dropped and the handle it replaced is put back.
  broker.challenges.delete(HANDLE);
  broker.revokeChallenge(HANDLE);
  broker.challenges.set(HANDLE, previous);
  broker.persist();
  await broker.flush();

  assert.equal(db.tables.auth_challenges.has(HANDLE), true, "a record the application put back is live");
  assert.equal(deleteStatements(db).length, 0);
  assert.deepEqual(await broker.loadChallenge(HANDLE), previous);

  const fresh = storeOn(db);
  await fresh.hydrate();
  assert.equal((await fresh.loadChallenge(HANDLE)).message, challenge().message);

  // And the revocation cannot come back to life later. The restored record is a
  // cache entry that memory pressure may drop, and dropping it must leave the row
  // exactly where it is rather than applying the delete a request later.
  broker.challenges.evict(HANDLE);
  broker.persist();
  await broker.flush();
  assert.equal(db.tables.auth_challenges.has(HANDLE), true, "eviction is not a revocation");
  assert.equal(deleteStatements(db).length, 0);
  assert.equal((await broker.loadChallenge(HANDLE)).message, challenge().message);
});

test("the revoked-handle set is bounded, and falling off it costs only the row's own TTL", async () => {
  const db = new FakeD1();
  const ids = [];
  for (let index = 0; index < WORKING_SET_CAP + 8; index += 1) ids.push(String(index).padStart(43, "0"));

  const writer = storeOn(db);
  await writer.hydrate();
  for (const [index, id] of ids.entries()) writer.challenges.set(id, challenge({ message: `challenge ${index}` }));
  writer.persist();
  await writer.flush();
  assert.equal(db.tables.auth_challenges.size, ids.length);

  // A sustained failing flush is the one way the revoked set can grow: every
  // replacement adds a handle and nothing clears one until a batch lands.
  const replacer = storeOn(db);
  await replacer.hydrate();
  for (const id of ids) {
    replacer.revokeChallenge(id);
    replacer.persist();
    db.failWrites = 1;
    await assert.rejects(replacer.flush(), /SESSION_STORAGE_UNAVAILABLE/);
  }

  // The queue is the last `WORKING_SET_CAP` handles, not every handle ever
  // revoked: the oldest entries were dropped rather than accumulated. The oldest
  // row is left to its own TTL and the newest revocation still lands.
  await replacer.flush();
  assert.equal(deleteStatements(db).length, WORKING_SET_CAP, "the queue is capped at the working-set bound");
  assert.equal(db.tables.auth_challenges.has(ids[0]), true, "a dropped handle keeps its own five-minute TTL");
  assert.equal(db.tables.auth_challenges.has(ids.at(-1)), false, "the newest revocation still reaches D1");
  assert.equal(db.tables.auth_challenges.size, ids.length - WORKING_SET_CAP);

  // And the bound is never a reason to refuse a sign-in: a challenge issued at it
  // still lands, and nothing about the dropped handles is re-sent.
  const issued = "9".repeat(43);
  replacer.challenges.set(issued, challenge({ message: "issued at the bound" }));
  replacer.persist();
  await replacer.flush();
  assert.equal(db.tables.auth_challenges.has(issued), true);
  assert.equal(deleteStatements(db).length, WORKING_SET_CAP, "a landed revocation is not re-sent");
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

test("a live set past the old cap no longer fails, and is not loaded", async () => {
  const db = new FakeD1();
  const writer = storeOn(db);
  await writer.hydrate();
  const ids = [];
  for (let index = 0; index <= 256; index += 1) {
    const id = String(index).padStart(43, "0");
    ids.push(id);
    writer.challenges.set(id, challenge({ message: `challenge ${index}` }));
    writer.sessions.set(id, session({ accessToken: `access-${index}`, refreshToken: `refresh-${index}` }));
  }
  writer.persist();
  // A delta that has not been written is not evictable, so the write path still
  // holds — and writes — every record it created, well past the working-set cap.
  assert.equal(writer.challenges.size, ids.length);
  assert.equal(writer.sessions.size, ids.length);
  await writer.flush();

  // The old ceiling: a fresh isolate wide-selected the live set, and 257 live rows
  // made its hydrate — and so every request it served — fail. A per-record read
  // has no such ceiling, and pays nothing for rows nobody asked about.
  const reader = storeOn(db);
  await reader.hydrate();
  assert.equal(reader.challenges.size, 0);
  assert.equal(reader.sessions.size, 0);
  assert.ok(await reader.loadChallenge(ids[0]));
  assert.ok(await reader.loadSession(ids[ids.length - 1]));
});

test("the working set stays bounded, and never evicts an unflushed write", async () => {
  const db = new FakeD1();
  const ids = [];
  for (let index = 0; index < WORKING_SET_CAP + 8; index += 1) ids.push(String(index).padStart(43, "0"));

  const writer = storeOn(db);
  await writer.hydrate();
  for (const [index, id] of ids.entries()) writer.sessions.set(id, session({ accessToken: `access-${index}`, refreshToken: `refresh-${index}` }));
  writer.persist();
  await writer.flush();

  // Reading every live handle back cannot make one isolate hold them all: a load
  // is a cache entry, and the oldest clean entries go first.
  const reader = storeOn(db);
  await reader.hydrate();
  for (const id of ids) assert.ok(await reader.loadSession(id));
  assert.equal(reader.sessions.size, WORKING_SET_CAP, "the working set is capped");
  assert.equal(reader.sessions.has(ids[0]), false, "the oldest load is the first to go");
  assert.equal(reader.sessions.has(ids[ids.length - 1]), true);
  // Eviction is this adapter's own bookkeeping: no row is deleted, and no
  // statement is queued for one, so a row nobody asked about stays in the account.
  assert.equal(db.tables.sessions.size, ids.length, "eviction never deletes a row");
  const batchesBefore = db.batchCalls;
  reader.persist();
  await reader.flush();
  assert.equal(db.batchCalls, batchesBefore, "eviction is not a write");

  // An entry whose write has not landed is not a candidate: evicting it would
  // discard the rotation it is carrying.
  const rotating = storeOn(db);
  await rotating.hydrate();
  assert.ok(await rotating.loadSession(ids[0]));
  rotating.sessions.get(ids[0]).accessToken = "rotated-token";
  for (const id of ids.slice(1)) await rotating.loadSession(id);
  assert.equal(rotating.sessions.size, WORKING_SET_CAP);
  assert.equal(rotating.sessions.has(ids[0]), true, "a dirty entry is never evicted");
  rotating.persist();
  await rotating.flush();

  const landed = storeOn(db);
  await landed.hydrate();
  assert.equal((await landed.loadSession(ids[0])).accessToken, "rotated-token");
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
  assert.equal(await later.loadChallenge(HANDLE), null, "an expired challenge cannot be read back");
  assert.ok(await later.loadSession(HANDLE), "the live session still loads");
  assert.equal(later.challenges.size, 0);
  assert.equal(later.sessions.size, 1);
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
  assert.equal(await rotated.loadSession(SECOND_HANDLE), null, "a stale row is not this deployment's session");
  assert.ok(await rotated.loadSession(HANDLE));
  assert.deepEqual(rotated.unreadable(), { challenges: 0, sessions: 0, staleKeyVersion: 1 });

  // A deployment whose key version matches nothing is an operator error, not an
  // account without sessions.
  for (const row of db.tables.sessions.values()) row.key_version = 2;
  await assert.rejects(storeOn(db).hydrate(), /WALLET_SESSION_STORAGE_KEY_VERSION_STALE/);
});

test("a failed key probe loads nothing, and does not poison the isolate", async () => {
  const db = new FakeD1();
  const store = storeOn(db);
  await store.hydrate();
  store.sessions.set(HANDLE, session());
  store.challenges.set(HANDLE, challenge());
  store.persist();
  await store.flush();

  // Every live challenge row is unreadable, which is the only sample there is, so
  // the probe must fail rather than let the isolate serve requests it cannot read
  // for. Nothing may be published on the way to that decision.
  db.tables.auth_challenges.set(HANDLE, { ...db.tables.auth_challenges.get(HANDLE), message: "v1.not-a-real-envelope" });
  const retrying = storeOn(db);
  await assert.rejects(retrying.hydrate(), /WALLET_SESSION_STORAGE_INVALID/);
  assert.equal(retrying.sessions.size, 0, "a failed hydrate must not publish a partial working set");
  assert.equal(retrying.challenges.size, 0);

  // The memo was cleared, so the *same* store can retry once the data is
  // readable again: a failed hydrate must not poison the instance.
  db.tables.auth_challenges.clear();
  await retrying.hydrate();
  assert.equal(retrying.challenges.size, 0);
  assert.ok(await retrying.loadSession(HANDLE));
  assert.equal(retrying.sessions.size, 1);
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
  assert.equal((await reader.loadSession(HANDLE)).accessToken, "access-token-value");
  assert.equal((await reader.loadSession(SECOND_HANDLE)).accessToken, "second-access");
});
