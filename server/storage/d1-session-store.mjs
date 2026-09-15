/**
 * D1-backed wallet session store.
 *
 * Contract: see `./contract.mjs`. The application layer keeps its synchronous
 * `challenges`/`sessions` Maps; this adapter owns the round trip to D1:
 *
 *   hydrate()  read every challenge and session once per isolate
 *   persist()  compute the delta against D1 and queue it (no I/O)
 *   flush()    encrypt, write, and only then accept the delta as durable
 *   load*()    read one record back when a lookup misses the working set
 *
 * Two properties are load-bearing and are why `persist()` and `flush()` are
 * separate:
 *
 *   1. A response is never returned before the write it depends on landed. The
 *      request boundary awaits `flush()` after the handler, so a recycled
 *      isolate cannot answer with a session the database does not have.
 *   2. A failed write is never reported as success. The accepted baseline only
 *      advances after `db.batch()` resolves, so a failure leaves every affected
 *      record dirty and a later flush retries it.
 *
 * The working set is loaded once per isolate, which is what makes lookups
 * synchronous, and which also means a record written by another isolate stays
 * invisible here for this isolate's whole lifetime. `loadChallenge` and
 * `loadSession` close that gap at the one point it is observable: a miss. They
 * read that one row back, so a caller that missed re-reads the map afterwards
 * and answers from the record instead of from a stale negative.
 *
 * Provider tokens are encrypted with the Worker Secret before they reach D1,
 * and the ciphertext is bound to its own row and column, so a value copied from
 * another session (or the other token column) fails to decrypt instead of
 * silently becoming that session's token.
 */
import { deriveStorageKey, openString, parseStorageKey, sealString } from "./cloudflare-crypto.mjs";

const MAX_SESSIONS = 256;
const MAX_CHALLENGES = 256;
const MAX_MESSAGE_BYTES = 64 * 1024;
const MAX_TOKEN_BYTES = 16 * 1024;
const STATEMENTS_PER_BATCH = 100;
const HANDLE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const WALLET_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const TENANT_PATTERN = /^acct_[A-Za-z0-9_-]{32,64}$/;
const ORGANIZATION_PATTERN = /^org_[A-Za-z0-9_-]{32,64}$/;
const ACCESS_LABEL = "session-access-token";
const REFRESH_LABEL = "session-refresh-token";
const MESSAGE_LABEL = "session-siwe-message";

const CHALLENGE_UPSERT = `INSERT INTO auth_challenges (id, origin, wallet_address, chain_id, message, expires_at, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET origin = excluded.origin, wallet_address = excluded.wallet_address, chain_id = excluded.chain_id, message = excluded.message, expires_at = excluded.expires_at`;
const CHALLENGE_DELETE = "DELETE FROM auth_challenges WHERE id = ?";
const SESSION_UPSERT = `INSERT INTO sessions (id, account_id, organization_id, unetwork_subject, wallet_address, chain_id, origin, key_version, encrypted_access_token, encrypted_refresh_token, access_expires_at, expires_at, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET account_id = excluded.account_id, organization_id = excluded.organization_id, unetwork_subject = excluded.unetwork_subject, wallet_address = excluded.wallet_address, chain_id = excluded.chain_id, origin = excluded.origin, key_version = excluded.key_version, encrypted_access_token = excluded.encrypted_access_token, encrypted_refresh_token = excluded.encrypted_refresh_token, access_expires_at = excluded.access_expires_at, expires_at = excluded.expires_at, updated_at = excluded.updated_at`;
const SESSION_DELETE = "DELETE FROM sessions WHERE id = ?";
// Expired rows are filtered before the cap is applied, and one row past the cap
// is read so an overflowing live set is detected instead of silently truncated.
// The session broker enforces these limits when it creates records, so
// exceeding one means foreign or corrupted rows, not normal operation.
const CHALLENGE_SELECT = `SELECT id, origin, wallet_address, chain_id, message, expires_at FROM auth_challenges WHERE expires_at > ? ORDER BY expires_at LIMIT ${MAX_CHALLENGES + 1}`;
const SESSION_SELECT = `SELECT id, account_id, organization_id, unetwork_subject, wallet_address, chain_id, origin, key_version, encrypted_access_token, encrypted_refresh_token, access_expires_at, expires_at FROM sessions WHERE expires_at > ? ORDER BY expires_at LIMIT ${MAX_SESSIONS + 1}`;
const CHALLENGE_PURGE = "DELETE FROM auth_challenges WHERE expires_at <= ?";
const SESSION_PURGE = "DELETE FROM sessions WHERE expires_at <= ?";
// The read-through counterparts of the two wide selects above. They apply the
// same expiry filter, so a row the full hydrate would have excluded from the
// working set cannot be surfaced by a load instead: an expired session stays
// signed out, and an expired challenge stays unusable.
const CHALLENGE_SELECT_ONE = "SELECT id, origin, wallet_address, chain_id, message, expires_at FROM auth_challenges WHERE id = ? AND expires_at > ? LIMIT 1";
const SESSION_SELECT_ONE = "SELECT id, account_id, organization_id, unetwork_subject, wallet_address, chain_id, origin, key_version, encrypted_access_token, encrypted_refresh_token, access_expires_at, expires_at FROM sessions WHERE id = ? AND expires_at > ? LIMIT 1";

function invalid() {
  return new Error("WALLET_SESSION_STORAGE_INVALID");
}

function assertString(value, max) {
  if (typeof value !== "string" || value.length === 0 || value.length > max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) throw invalid();
  return value;
}

function assertByteLength(value, maxBytes) {
  if (typeof value !== "string" || value.length === 0) throw invalid();
  if (new TextEncoder().encode(value).byteLength > maxBytes) throw invalid();
  return value;
}

function assertExpiry(value) {
  if (!Number.isFinite(value) || value <= 0) throw invalid();
  return value;
}

function assertOrigin(value) {
  assertString(value, 256);
  let parsed;
  try { parsed = new URL(value); } catch { throw invalid(); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== value || parsed.username || parsed.password) throw invalid();
  return value;
}

/**
 * A logical row: what the record means, not how it is stored. The accepted
 * baseline compares these strings, so rotating a token is a change even though
 * the ciphertext would differ on every write anyway.
 */
function challengeRecord(id, value) {
  if (!HANDLE_PATTERN.test(id)) throw invalid();
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  assertOrigin(value.origin);
  if (!WALLET_PATTERN.test(value.walletAddress)) throw invalid();
  if (!Number.isSafeInteger(value.chainId) || value.chainId <= 0) throw invalid();
  assertByteLength(value.message, MAX_MESSAGE_BYTES);
  assertExpiry(value.expires);
  return { id, origin: value.origin, walletAddress: value.walletAddress, chainId: value.chainId, message: value.message, expires: value.expires };
}

function sessionRecord(id, value) {
  if (!HANDLE_PATTERN.test(id)) throw invalid();
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  if (!WALLET_PATTERN.test(value.walletAddress)) throw invalid();
  if (!Number.isSafeInteger(value.chainId) || value.chainId <= 0) throw invalid();
  assertOrigin(value.origin);
  assertString(value.subjectId, 320);
  assertByteLength(value.accessToken, MAX_TOKEN_BYTES);
  assertByteLength(value.refreshToken, MAX_TOKEN_BYTES);
  assertExpiry(value.accessExpires);
  assertExpiry(value.expires);
  if (value.tenantId !== undefined && value.tenantId !== null && !TENANT_PATTERN.test(value.tenantId)) throw invalid();
  if (value.organizationId !== undefined && value.organizationId !== null && !ORGANIZATION_PATTERN.test(value.organizationId)) throw invalid();
  return {
    id,
    origin: value.origin,
    subjectId: value.subjectId,
    walletAddress: value.walletAddress,
    chainId: value.chainId,
    tenantId: value.tenantId ?? null,
    organizationId: value.organizationId ?? null,
    accessToken: value.accessToken,
    refreshToken: value.refreshToken,
    accessExpires: value.accessExpires,
    expires: value.expires,
  };
}

function tokenAad(id, field) {
  return `nodehub.v1|session|${id}|${field}`;
}

function challengeAad(id) {
  return `nodehub.v1|challenge|${id}|message`;
}

/** The working-set view of a challenge: the record without its row id. */
function workingChallenge(record) {
  return { origin: record.origin, walletAddress: record.walletAddress, chainId: record.chainId, message: record.message, expires: record.expires };
}

/**
 * The working-set view of a session. `refreshing` is runtime-only state for an
 * in-flight rotation, so a decoded row never carries one: a promise must not be
 * compared against the accepted baseline or inherited across requests.
 */
function workingSession(record) {
  return {
    accessToken: record.accessToken,
    refreshToken: record.refreshToken,
    accessExpires: record.accessExpires,
    origin: record.origin,
    subjectId: record.subjectId,
    walletAddress: record.walletAddress,
    chainId: record.chainId,
    tenantId: record.tenantId,
    organizationId: record.organizationId,
    expires: record.expires,
    refreshing: null,
  };
}

/**
 * A stored ciphertext that will not open is a storage-integrity failure, the
 * same as a malformed envelope on the file adapter. Collapsing a wrong key, a
 * truncated value, and a ciphertext copied from another row into one error also
 * keeps those cases indistinguishable to whoever has database write access but
 * not the Worker Secret.
 */
async function decode(key, envelope, aad) {
  try {
    return await openString(key, envelope, aad);
  } catch {
    throw invalid();
  }
}

function nowIso(now) {
  const timestamp = now();
  if (!Number.isFinite(timestamp)) throw invalid();
  return new Date(timestamp).toISOString();
}

function rowsOf(result) {
  if (!result || !Array.isArray(result.results)) throw invalid();
  return result.results;
}

function chunk(statements, size) {
  const chunks = [];
  for (let index = 0; index < statements.length; index += size) chunks.push(statements.slice(index, index + size));
  return chunks;
}

export function createD1WalletSessionStore({ db, storageKey, now = Date.now, keyVersion = 1 } = {}) {
  if (!db || typeof db !== "object" || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("WALLET_SESSION_STORAGE_CONFIG_INVALID");
  if (storageKey === undefined || storageKey === null) throw new Error("WALLET_SESSION_STORAGE_CONFIG_INVALID");
  const rawKey = typeof storageKey === "string" ? parseStorageKey(storageKey) : storageKey;
  if (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== 32) throw new Error("WALLET_SESSION_STORAGE_CONFIG_INVALID");
  if (!Number.isSafeInteger(keyVersion) || keyVersion <= 0) throw new Error("WALLET_SESSION_STORAGE_KEY_VERSION_INVALID");

  const challenges = new Map();
  const sessions = new Map();
  // What the adapter believes D1 currently holds. Only a completed write
  // advances it, so a failed write leaves the record dirty for the next flush.
  let acceptedChallenges = new Map();
  let acceptedSessions = new Map();
  let pending = null;
  let pendingError = null;
  let hydration = null;
  // Rows the last successful hydrate could not read. They are deliberately left
  // in the database rather than deleted, so corruption stays investigable.
  let unreadable = { challenges: 0, sessions: 0, staleKeyVersion: 0 };
  const keys = new Map();

  function derivedKey(label) {
    let key = keys.get(label);
    if (!key) { key = deriveStorageKey(rawKey, label); keys.set(label, key); }
    return key;
  }

  /**
   * Decode and validate one stored challenge row, or `null` when it cannot mean
   * what it says. Sharing this between the full hydrate and the single-row
   * read-through is what keeps a loaded record on exactly the same AAD binding
   * and the same validation as a hydrated one; a second parsing path is how a
   * ciphertext would end up accepted in one place and rejected in the other.
   */
  async function challengeFromRow(row, messageKey) {
    if (!HANDLE_PATTERN.test(String(row?.id ?? ""))) return null;
    try {
      const message = await decode(messageKey, row.message, challengeAad(row.id));
      return challengeRecord(row.id, {
        origin: row.origin,
        walletAddress: row.wallet_address,
        chainId: row.chain_id,
        message,
        expires: row.expires_at,
      });
    } catch { return null; }
  }

  /**
   * The session counterpart of `challengeFromRow`. A rotation in progress is not
   * corruption, so a row written by another key version is reported apart from a
   * row that will not open at all — the same distinction hydrate makes.
   */
  async function sessionFromRow(row, accessKey, refreshKey) {
    if (!HANDLE_PATTERN.test(String(row?.id ?? ""))) return { record: null, stale: false };
    if (row.key_version !== keyVersion) return { record: null, stale: true };
    try {
      const [accessToken, refreshToken] = await Promise.all([
        decode(accessKey, row.encrypted_access_token, tokenAad(row.id, "access_token")),
        decode(refreshKey, row.encrypted_refresh_token, tokenAad(row.id, "refresh_token")),
      ]);
      return {
        record: sessionRecord(row.id, {
          origin: row.origin,
          subjectId: row.unetwork_subject,
          walletAddress: row.wallet_address,
          chainId: row.chain_id,
          tenantId: row.account_id,
          organizationId: row.organization_id,
          accessToken,
          refreshToken,
          accessExpires: row.access_expires_at,
          expires: row.expires_at,
        }),
        stale: false,
      };
    } catch { return { record: null, stale: false }; }
  }

  /**
   * Count a row the read-through could not read, exactly the way hydrate counts
   * one, and report it with the same event shape. A load that returns `null` for
   * a row that is demonstrably present must not look like a row that is absent.
   */
  function countUnreadable(fields) {
    unreadable = { ...unreadable, ...fields };
    console.error(JSON.stringify({ event: "session_storage_rows_unreadable", ...unreadable }));
  }

  /**
   * Take a loaded record into the accepted baseline.
   *
   * The row genuinely exists in D1, so it is not a change this isolate still has
   * to write. Without this, the next `persist()` would queue an upsert for a row
   * that is already stored, and — because the baseline is what deletion is
   * computed against — a later `delete` of that record would emit no statement at
   * all, leaving the row in D1 after the browser had forgotten it.
   *
   * A batch already queued needs the same entry: when it lands, its `accepted`
   * maps replace the live baseline, so an entry added only to the latter would be
   * overwritten and the record would look dirty again.
   *
   * The baseline value is `buildPending`'s own encoding of the record, so a
   * loaded row compares equal to itself on the next persist instead of looking
   * like a change.
   */
  function acceptLoaded(kind, id, value) {
    const logical = JSON.stringify(kind === "challenge" ? challengeRecord(id, value) : sessionRecord(id, value));
    if (kind === "challenge") {
      acceptedChallenges.set(id, logical);
      pending?.accepted.challenges?.set(id, logical);
    } else {
      acceptedSessions.set(id, logical);
      pending?.accepted.sessions?.set(id, logical);
    }
  }

  /**
   * Whether this isolate has already consumed the record, but not yet written the
   * deletion.
   *
   * The row is still in D1 until the flush lands, so a read-through would find it
   * and put it back in the working set — undoing the consumption. That is a spent
   * challenge made replayable and a signed-out session that keeps working, in both
   * cases for a duplicate or concurrent request in the isolate that consumed it.
   * The queued delta is the authority on what is already gone.
   */
  function queuedForDeletion(kind, id) {
    const deletes = kind === "challenge" ? pending?.deletedChallenges : pending?.deletedSessions;
    return Array.isArray(deletes) && deletes.includes(id);
  }

  function buildPending() {
    const nextChallenges = new Map();
    const nextSessions = new Map();
    const upsertChallenges = [];
    const upsertSessions = [];
    for (const [id, value] of challenges) {
      const record = challengeRecord(id, value);
      const logical = JSON.stringify(record);
      nextChallenges.set(id, logical);
      if (acceptedChallenges.get(id) !== logical) upsertChallenges.push(record);
    }
    for (const [id, value] of sessions) {
      const record = sessionRecord(id, value);
      const logical = JSON.stringify(record);
      nextSessions.set(id, logical);
      if (acceptedSessions.get(id) !== logical) upsertSessions.push(record);
    }
    const deletedChallenges = [];
    for (const id of acceptedChallenges.keys()) if (!challenges.has(id)) deletedChallenges.push(id);
    const deletedSessions = [];
    for (const id of acceptedSessions.keys()) if (!sessions.has(id)) deletedSessions.push(id);
    return {
      upsertChallenges,
      upsertSessions,
      deletedChallenges,
      deletedSessions,
      accepted: { challenges: nextChallenges, sessions: nextSessions },
    };
  }

  function persist() {
    try {
      pending = buildPending();
      pendingError = null;
    } catch (error) {
      // Never throw at the mutation site: the caller has already changed the
      // working set, and the request boundary reports the failure. Keeping the
      // error here means `flush()` fails the request instead of confirming a
      // change that could not even be encoded.
      pending = null;
      pendingError = error;
    }
  }

  async function statementsFor(batch) {
    const statements = [];
    for (const id of batch.deletedChallenges) statements.push(db.prepare(CHALLENGE_DELETE).bind(id));
    for (const id of batch.deletedSessions) statements.push(db.prepare(SESSION_DELETE).bind(id));
    if (batch.upsertChallenges.length) {
      const messageKey = await derivedKey(MESSAGE_LABEL);
      const createdAt = nowIso(now);
      for (const record of batch.upsertChallenges) {
        const message = await sealString(messageKey, record.message, challengeAad(record.id));
        statements.push(db.prepare(CHALLENGE_UPSERT).bind(record.id, record.origin, record.walletAddress, record.chainId, message, record.expires, createdAt));
      }
    }
    if (batch.upsertSessions.length) {
      const [accessKey, refreshKey] = await Promise.all([derivedKey(ACCESS_LABEL), derivedKey(REFRESH_LABEL)]);
      const timestamp = nowIso(now);
      for (const record of batch.upsertSessions) {
        const accessToken = await sealString(accessKey, record.accessToken, tokenAad(record.id, "access_token"));
        const refreshToken = await sealString(refreshKey, record.refreshToken, tokenAad(record.id, "refresh_token"));
        statements.push(db.prepare(SESSION_UPSERT).bind(
          record.id,
          record.tenantId,
          record.organizationId,
          record.subjectId,
          record.walletAddress,
          record.chainId,
          record.origin,
          keyVersion,
          accessToken,
          refreshToken,
          record.accessExpires,
          record.expires,
          timestamp,
          timestamp,
        ));
      }
    }
    return statements;
  }

  /**
   * Drain every delta that exists, including one that a concurrent request
   * queues while this flush is suspended on I/O. `pending` is deliberately
   * cleared only after its own write lands, so a failure never discards a newer
   * request's delta and a success never leaves a queued delta behind.
   */
  async function flush() {
    if (pendingError) {
      const error = pendingError;
      pendingError = null;
      throw error;
    }
    while (pending) {
      const batch = pending;
      let statements;
      try {
        statements = await statementsFor(batch);
      } catch (error) {
        if (pending === batch) pending = null;
        pendingError = error;
        throw error;
      }
      if (statements.length) {
        try {
          // Chunked rather than one unbounded batch: each session is an
          // independent record, and a retry re-sends upserts that are
          // already idempotent.
          for (const group of chunk(statements, STATEMENTS_PER_BATCH)) await db.batch(group);
        } catch (error) {
          // Leave the delta queued. A later flush retries it, and a delta that
          // arrived meanwhile stays queued too because it is not this object.
          // The cause is preserved so an operator can tell a constraint failure
          // from a transient outage.
          throw new Error("SESSION_STORAGE_UNAVAILABLE", { cause: error });
        }
      }
      if (pending === batch) pending = null;
      acceptedChallenges = batch.accepted.challenges;
      acceptedSessions = batch.accepted.sessions;
    }
  }

  async function runHydrate() {
    unreadable = { challenges: 0, sessions: 0, staleKeyVersion: 0 };
    const [accessKey, refreshKey, messageKey] = await Promise.all([
      derivedKey(ACCESS_LABEL),
      derivedKey(REFRESH_LABEL),
      derivedKey(MESSAGE_LABEL),
    ]);
    const cutoff = now();
    if (!Number.isFinite(cutoff) || cutoff <= 0) throw invalid();
    const [challengeResult, sessionResult] = await Promise.all([
      // Expired rows are excluded before the cap is applied: without the
      // filter, rows that expire while no write-path request touches an isolate
      // would accumulate and eventually fail the cap on live traffic alone.
      db.prepare(CHALLENGE_SELECT).bind(cutoff).all(),
      db.prepare(SESSION_SELECT).bind(cutoff).all(),
    ]);
    const challengeRows = rowsOf(challengeResult);
    const sessionRows = rowsOf(sessionResult);
    if (challengeRows.length > MAX_CHALLENGES || sessionRows.length > MAX_SESSIONS) throw new Error("WALLET_SESSION_STORAGE_CAPACITY_EXCEEDED");

    // Built into separate maps and published only after every check passes, so
    // a hydrate that ends up failing leaves no partially loaded working set
    // behind for the retry to build on.
    const loadedChallenges = new Map();
    const loadedSessions = new Map();
    const nextChallenges = new Map();
    for (const row of challengeRows) {
      const record = await challengeFromRow(row, messageKey);
      if (!record) { unreadable.challenges += 1; continue; }
      loadedChallenges.set(row.id, workingChallenge(record));
      nextChallenges.set(row.id, JSON.stringify(record));
    }

    const nextSessions = new Map();
    for (const row of sessionRows) {
      const { record, stale } = await sessionFromRow(row, accessKey, refreshKey);
      if (stale) { unreadable.staleKeyVersion += 1; continue; }
      if (!record) { unreadable.sessions += 1; continue; }
      loadedSessions.set(row.id, workingSession(record));
      nextSessions.set(row.id, JSON.stringify(record));
    }

    // A wrong storage key makes every row unreadable. That must fail loudly
    // instead of looking exactly like "this account has no sessions".
    if (challengeRows.length > 0 && unreadable.challenges === challengeRows.length) throw invalid();
    if (sessionRows.length > 0 && unreadable.sessions === sessionRows.length) throw invalid();
    // The same shape from a key-version misconfiguration: every session is on
    // a version this deployment cannot read. That is an operator error, not an
    // empty account, so it fails with its own code.
    if (sessionRows.length > 0 && unreadable.staleKeyVersion === sessionRows.length) throw new Error("WALLET_SESSION_STORAGE_KEY_VERSION_STALE");

    challenges.clear();
    sessions.clear();
    for (const [id, value] of loadedChallenges) challenges.set(id, value);
    for (const [id, value] of loadedSessions) sessions.set(id, value);

    if (unreadable.challenges > 0 || unreadable.sessions > 0 || unreadable.staleKeyVersion > 0) {
      // A scoped failure, not an isolate-wide outage: the unreadable rows are
      // left in the database for investigation and simply excluded here, so one
      // poisoned record cannot take down every other account's requests.
      console.error(JSON.stringify({ event: "session_storage_rows_unreadable", ...unreadable }));
    }

    // Best-effort cleanup of rows that are already past their TTL. A failure
    // here is not a durability problem: the reads above are filtered, so an
    // expired backlog cannot crowd out live records.
    try {
      await db.batch([
        db.prepare(CHALLENGE_PURGE).bind(cutoff),
        db.prepare(SESSION_PURGE).bind(cutoff),
      ]);
    } catch { /* cleanup is opportunistic */ }

    acceptedChallenges = nextChallenges;
    acceptedSessions = nextSessions;
  }

  async function hydrate() {
    if (!hydration) {
      const attempt = runHydrate();
      // A rejected memo must not poison the isolate: the next request retries
      // instead of re-throwing a stale transient D1 error forever.
      hydration = attempt.catch((error) => {
        hydration = null;
        throw error;
      });
    }
    return hydration;
  }

  /**
   * Read one challenge back by primary key.
   *
   * This is the miss path, and it is the path that decides whether a sign-in
   * succeeds: the challenge is issued by whichever isolate answers the POST and
   * presented to whichever isolate answers the verify, and a working set is only
   * ever filled once per isolate. Answering a miss from the map alone turned a
   * valid challenge into `SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID`.
   *
   * Returns the working-set record, or `null` when D1 holds no live row for the
   * handle. A record already in the working set is returned untouched: it is
   * newer than the stored row by definition, and overwriting it would discard
   * state this isolate is already mutating.
   */
  async function loadChallenge(id) {
    if (typeof id !== "string" || !HANDLE_PATTERN.test(id)) return null;
    const current = challenges.get(id);
    if (current) return current;
    if (queuedForDeletion("challenge", id)) return null;
    const cutoff = now();
    if (!Number.isFinite(cutoff) || cutoff <= 0) throw invalid();
    const rows = rowsOf(await db.prepare(CHALLENGE_SELECT_ONE).bind(id, cutoff).all());
    const row = rows[0];
    if (!row) return null;
    const record = await challengeFromRow(row, await derivedKey(MESSAGE_LABEL));
    if (!record) {
      countUnreadable({ challenges: unreadable.challenges + 1 });
      return null;
    }
    // Re-read after the suspension: a concurrent request in this isolate may have
    // consumed or replaced the same handle while this read was in flight, and both
    // make this read's answer stale.
    const settled = challenges.get(id);
    if (settled || queuedForDeletion("challenge", id)) return settled ?? null;
    const value = workingChallenge(record);
    challenges.set(id, value);
    acceptLoaded("challenge", id, value);
    return value;
  }

  /**
   * The session counterpart of `loadChallenge`.
   *
   * A miss here is not only a signed-out browser: `logout` has to see the row
   * before it can delete it, because the deletion it queues is computed against
   * the accepted baseline, and a session this isolate never loaded is not in that
   * baseline — so the upstream session would have survived the sign-out.
   */
  async function loadSession(id) {
    if (typeof id !== "string" || !HANDLE_PATTERN.test(id)) return null;
    const current = sessions.get(id);
    if (current) return current;
    if (queuedForDeletion("session", id)) return null;
    const cutoff = now();
    if (!Number.isFinite(cutoff) || cutoff <= 0) throw invalid();
    const rows = rowsOf(await db.prepare(SESSION_SELECT_ONE).bind(id, cutoff).all());
    const row = rows[0];
    if (!row) return null;
    const [accessKey, refreshKey] = await Promise.all([derivedKey(ACCESS_LABEL), derivedKey(REFRESH_LABEL)]);
    const { record, stale } = await sessionFromRow(row, accessKey, refreshKey);
    if (stale) {
      countUnreadable({ staleKeyVersion: unreadable.staleKeyVersion + 1 });
      return null;
    }
    if (!record) {
      countUnreadable({ sessions: unreadable.sessions + 1 });
      return null;
    }
    const settled = sessions.get(id);
    if (settled || queuedForDeletion("session", id)) return settled ?? null;
    const value = workingSession(record);
    sessions.set(id, value);
    acceptLoaded("session", id, value);
    return value;
  }

  return Object.freeze({ challenges, sessions, persist, hydrate, flush, loadChallenge, loadSession, unreadable: () => ({ ...unreadable }) });
}

export { MAX_CHALLENGES, MAX_SESSIONS };
