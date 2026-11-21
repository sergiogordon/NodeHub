/**
 * D1-backed wallet session store.
 *
 * Contract: see `./contract.mjs`. The application layer keeps its synchronous
 * `challenges`/`sessions` working sets; this adapter owns the round trip to D1:
 *
 *   hydrate()  prove the storage key against a bounded sample, once per isolate
 *   persist()  compute the delta against D1 and queue it (no I/O)
 *   flush()    encrypt, write, and only then accept the delta as durable
 *   load*()    read one record by primary key when a lookup misses
 *
 * Nothing here reads the deployment's whole live set. `hydrate()` used to, with a
 * 256-record ceiling: the 257th live session (or live challenge) anywhere in the
 * deployment made every fresh isolate fail its hydrate, and so fail every request
 * that isolate would have served. Reads are per handle now, so the live set has
 * no bearing on whether an isolate can serve a request, and the working set an
 * isolate does keep is bounded independently of the deployment (see
 * `WORKING_SET_CAP`).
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
 * A record written by another isolate is invisible to this one until it is asked
 * for. `loadChallenge` and `loadSession` close that gap at the one point it is
 * observable: a miss. They read that one row back, so a caller that missed
 * re-reads the map afterwards and answers from the record instead of from a
 * stale negative.
 *
 * A delta is computed from the working set against the last baseline this
 * isolate saw land. New records use an upsert; changes to a loaded session use
 * a guarded UPDATE so revocation cannot be undone by a stale rotation. Cached
 * browser handles are checked against the durable row on authentication.
 * Two things can become a `DELETE`: a record the application
 * itself removed (see `WorkingSet`), and a challenge handle the application
 * revoked outright (`revokeChallenge`), which is how a row written by another
 * isolate is deleted without this one reading it back. Both are the application
 * saying a particular record is gone, which is why evicting a loaded row for
 * memory pressure cannot revoke a session that is still in use.
 *
 * Provider tokens are encrypted with the Worker Secret before they reach D1,
 * and the ciphertext is bound to its own row and column, so a value copied from
 * another session (or the other token column) fails to decrypt instead of
 * silently becoming that session's token.
 */
import { deriveStorageKey, isStorageKeyring, openString, parseStorageKey, sealString } from "./cloudflare-crypto.mjs";
import { createRekeyTarget, rekeyMethods } from "./d1-rekey.mjs";
import { ProviderError } from "../provider-http.mjs";

/**
 * The most records one isolate keeps in memory, per working set.
 *
 * Lookups are served from these maps and a miss reads one row back, so this is a
 * cache bound, not a correctness bound. It is deliberately below the 256-record
 * creation cap in `server/wallet-session.mjs`: that guard refuses to create a
 * record once an isolate holds 256 of them, and a full cache must never be
 * mistaken for a reason to refuse a sign-in.
 *
 * The set of revoked handles whose deletion has not landed yet is bounded by the
 * same number (`revokeChallenge`): it is per-isolate memory of the same kind, and
 * an entry that falls off that bound costs a row nothing beyond the TTL it would
 * have had before the revocation existed.
 */
const WORKING_SET_CAP = 128;
/**
 * How many live rows `hydrate()` decrypts to answer "is this the right storage
 * key?". A wrong key makes every row fail to open, so a handful of rows is as
 * much proof as the whole table, at a fixed cost per isolate instead of a cost
 * that grows with the deployment.
 */
const KEY_PROBE_ROWS = 3;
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
// Refresh an existing row only. An upsert here could recreate a session after
// another isolate signed it out. Compare the stored refresh ciphertext too so
// a stale rotation cannot overwrite a newer rotation from another isolate.
const SESSION_UPDATE = `UPDATE sessions SET account_id = ?, organization_id = ?, unetwork_subject = ?, wallet_address = ?, chain_id = ?, origin = ?, key_version = ?, encrypted_access_token = ?, encrypted_refresh_token = ?, access_expires_at = ?, updated_at = ?
WHERE id = ? AND expires_at = ? AND expires_at > ? AND encrypted_refresh_token = ? RETURNING id`;
// The key probe. Ordered by primary key, so the sample is spread across the table
// rather than pinned to whichever rows happen to expire first, and bounded, so a
// fresh isolate pays the same fixed cost whether the database holds ten rows or
// ten million.
const CHALLENGE_PROBE_SELECT = `SELECT id, origin, wallet_address, chain_id, message, expires_at FROM auth_challenges WHERE expires_at > ? ORDER BY id LIMIT ${KEY_PROBE_ROWS}`;

const REFRESH_CONTROL_SELECT = "SELECT session_id, lease_owner, lease_expires_at, needs_reconnect, reconnect_reason, last_refresh_at, last_refresh_outcome, updated_at FROM session_refresh_control WHERE session_id = ? LIMIT 1";
const REFRESH_CONTROL_ACQUIRE = `INSERT INTO session_refresh_control (
  session_id, lease_owner, lease_expires_at, needs_reconnect, reconnect_reason, last_refresh_at, last_refresh_outcome, updated_at
) VALUES (?, ?, ?, 0, NULL, NULL, NULL, ?)
ON CONFLICT(session_id) DO UPDATE SET
  lease_owner = excluded.lease_owner,
  lease_expires_at = excluded.lease_expires_at,
  updated_at = excluded.updated_at
WHERE session_refresh_control.needs_reconnect = 0
  AND (
    session_refresh_control.lease_owner IS NULL
    OR session_refresh_control.lease_expires_at IS NULL
    OR session_refresh_control.lease_expires_at <= excluded.updated_at
    OR session_refresh_control.lease_owner = excluded.lease_owner
  )
RETURNING session_id, needs_reconnect`;
const REFRESH_CONTROL_RELEASE = `UPDATE session_refresh_control
SET lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
WHERE session_id = ? AND lease_owner = ?`;
const REFRESH_CONTROL_MARK_RECONNECT = `INSERT INTO session_refresh_control (
  session_id, lease_owner, lease_expires_at, needs_reconnect, reconnect_reason, last_refresh_at, last_refresh_outcome, updated_at
) VALUES (?, NULL, NULL, 1, ?, ?, 'failed_reconnect', ?)
ON CONFLICT(session_id) DO UPDATE SET
  lease_owner = NULL,
  lease_expires_at = NULL,
  needs_reconnect = 1,
  reconnect_reason = excluded.reconnect_reason,
  last_refresh_at = excluded.last_refresh_at,
  last_refresh_outcome = 'failed_reconnect',
  updated_at = excluded.updated_at`;
const REFRESH_CONTROL_CLEAR_RECONNECT = `UPDATE session_refresh_control
SET needs_reconnect = 0, reconnect_reason = NULL, last_refresh_at = ?, last_refresh_outcome = ?, updated_at = ?
WHERE session_id = ?`;
const REFRESH_CONTROL_RECORD_OUTCOME = `INSERT INTO session_refresh_control (
  session_id, lease_owner, lease_expires_at, needs_reconnect, reconnect_reason, last_refresh_at, last_refresh_outcome, updated_at
) VALUES (?, NULL, NULL, 0, NULL, ?, ?, ?)
ON CONFLICT(session_id) DO UPDATE SET
  last_refresh_at = excluded.last_refresh_at,
  last_refresh_outcome = excluded.last_refresh_outcome,
  updated_at = excluded.updated_at,
  needs_reconnect = CASE WHEN excluded.last_refresh_outcome = 'failed_reconnect' THEN 1 ELSE session_refresh_control.needs_reconnect END`;
const SESSION_SELECT_PROACTIVE = `SELECT s.id, s.account_id, s.access_expires_at, s.expires_at
FROM sessions s
LEFT JOIN session_refresh_control c ON c.session_id = s.id
WHERE s.expires_at > ?
  AND s.access_expires_at > ?
  AND s.access_expires_at <= ?
  AND IFNULL(c.needs_reconnect, 0) = 0
ORDER BY s.access_expires_at ASC
LIMIT ?`;

const SESSION_PROBE_SELECT = `SELECT id, account_id, organization_id, unetwork_subject, wallet_address, chain_id, origin, key_version, encrypted_access_token, encrypted_refresh_token, access_expires_at, expires_at FROM sessions WHERE expires_at > ? ORDER BY id LIMIT ${KEY_PROBE_ROWS}`;
const CHALLENGE_PURGE = "DELETE FROM auth_challenges WHERE expires_at <= ?";
const SESSION_PURGE = "DELETE FROM sessions WHERE expires_at <= ?";
// The read path. One row, by primary key, with the expiry filter applied in the
// statement: an expired session stays signed out and an expired challenge stays
// unusable no matter who asks for them.
const CHALLENGE_SELECT_ONE = "SELECT id, origin, wallet_address, chain_id, message, expires_at FROM auth_challenges WHERE id = ? AND expires_at > ? LIMIT 1";
const SESSION_SELECT_ONE = "SELECT id, account_id, organization_id, unetwork_subject, wallet_address, chain_id, origin, key_version, encrypted_access_token, encrypted_refresh_token, access_expires_at, expires_at FROM sessions WHERE id = ? AND expires_at > ? LIMIT 1";
// Public dispenser requests have no browser session cookie, but the provider
// call still needs the tenant's server-held access token. Resolve a small,
// account-scoped set of live provider sessions; filtering access expiry in SQL
// avoids selecting a newer-but-useless bearer token while an older one is still
// valid. The rows remain encrypted at rest and this lookup is never an HTTP
// route or a tenant-directory read.
const SESSION_SELECT_BY_ACCOUNT = `SELECT id, account_id, organization_id, unetwork_subject, wallet_address, chain_id, origin, key_version, encrypted_access_token, encrypted_refresh_token, access_expires_at, expires_at
FROM sessions
WHERE account_id = ? AND expires_at > ?
ORDER BY access_expires_at DESC, expires_at DESC, id DESC
LIMIT ${KEY_PROBE_ROWS}`;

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

/**
 * The live working set.
 *
 * `delete()` is the application saying "this record is gone" — a logout, a
 * consumed challenge, an entry past its TTL — and it is the only thing that may
 * become a `DELETE` against D1. That is why it is recorded here instead of being
 * inferred from "the baseline has an id the working set does not": with eviction
 * in the picture, an absent id no longer means gone. A write that never lands
 * leaves its record in `removed` (the batch that carries it is retried), and the
 * record is dropped only once that `DELETE` has been written.
 *
 * Records leave the working set one at a time (`delete`, then `evict` for
 * pressure); nothing in the application layer clears a whole set, and a `clear()`
 * would not be a removal to write, since it is not a statement about any
 * particular row.
 */
class WorkingSet extends Map {
  constructor() {
    super();
    this.removed = new Set();
  }

  delete(id) {
    this.removed.add(id);
    return super.delete(id);
  }

  /**
   * Drop a cached row for memory pressure. This is the adapter's own bookkeeping
   * and deliberately records nothing: the row is still in D1, and the account
   * still needs it.
   */
  evict(id) {
    return super.delete(id);
  }
}

export function createD1WalletSessionStore({ db, storageKey, now = Date.now, keyVersion = 1 } = {}) {
  if (!db || typeof db !== "object" || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("WALLET_SESSION_STORAGE_CONFIG_INVALID");
  if (storageKey === undefined || storageKey === null) throw new Error("WALLET_SESSION_STORAGE_CONFIG_INVALID");
  const rawKey = typeof storageKey === "string" ? parseStorageKey(storageKey) : storageKey;
  if (!isStorageKeyring(rawKey) && (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== 32)) throw new Error("WALLET_SESSION_STORAGE_CONFIG_INVALID");
  if (!Number.isSafeInteger(keyVersion) || keyVersion <= 0) throw new Error("WALLET_SESSION_STORAGE_KEY_VERSION_INVALID");

  const challenges = new WorkingSet();
  const sessions = new WorkingSet();
  // What the adapter believes D1 currently holds. Only a completed write
  // advances it, so a failed write leaves the record dirty for the next flush.
  let acceptedChallenges = new Map();
  let acceptedSessions = new Map();
  let pending = null;
  let pendingError = null;
  const updateGuards = new WeakMap();
  let hydration = null;
  // Handles the application explicitly revoked, whether or not this isolate
  // ever loaded the row: `challenges.delete()` only records a removal, and a
  // removal of a row this isolate never saw is not in its delta. An entry here
  // is a statement about the database, not about the working set, so it is
  // carried until the batch that deletes it has landed.
  const revokedChallenges = new Set();
  // Rows a read could not decrypt since the last hydrate. They are deliberately
  // left in the database rather than deleted, so corruption stays investigable.
  let unreadable = { challenges: 0, sessions: 0, staleKeyVersion: 0 };
  const keys = new Map();

  function derivedKey(label) {
    let key = keys.get(label);
    if (!key) { key = deriveStorageKey(rawKey, label); keys.set(label, key); }
    return key;
  }

  /**
   * Decode and validate one stored challenge row, or `null` when it cannot mean
   * what it says. Sharing this between the hydrate's key probe and the single-row
   * read-through is what keeps the two on exactly the same AAD binding and the
   * same validation; a second parsing path is how a ciphertext would end up
   * accepted in one place and rejected in the other.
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
   * row that will not open at all — the same distinction the key probe makes.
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
   * Count a row the read-through could not read, and report it. A load that
   * returns `null` for a row that is demonstrably present must not look like a row
   * that is absent — that is exactly the shape a wrong storage key takes.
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
   * that is already stored, and a later `delete` of that record would emit no
   * statement at all (`removals` only deletes a row the baseline knows about),
   * leaving the row in D1 after the browser had forgotten it.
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
   * Two records are the authority on what is already gone: the deletion riding a
   * queued flush, and the one the working set recorded for the next one.
   */
  function queuedForDeletion(kind, id) {
    const working = kind === "challenge" ? challenges : sessions;
    const deletes = kind === "challenge" ? pending?.deletedChallenges : pending?.deletedSessions;
    return working.removed.has(id) || (kind === "challenge" && revokedChallenges.has(id)) || (Array.isArray(deletes) && deletes.includes(id));
  }

  /**
   * The rows the application says are gone and that this isolate still believes
   * are in D1. There are two sources: a removal the application recorded for a
   * record this isolate had, and a revocation the application stated outright for
   * one it never loaded.
   *
   * Reading it off `removed` rather than comparing the baseline against the live
   * map is what makes the delta independent of eviction: an evicted row is absent
   * from the working set but was never removed by the application, so it is not a
   * deletion and its row stays exactly where it is. A recorded deletion is kept
   * until the batch carrying it is written, so a persist that rebuilds the delta
   * after a failed flush still carries it instead of quietly dropping the
   * revocation.
   *
   * A revoked handle the working set currently holds is not a deletion: the
   * application put that record back (the rollback after a failed persist), and a
   * live record must not be deleted.
   */
  function removals(working, accepted, revoked = []) {
    const deleted = [];
    for (const id of working.removed) if (!working.has(id) && accepted.has(id)) deleted.push(id);
    for (const id of revoked) if (!working.has(id) && !deleted.includes(id)) deleted.push(id);
    return deleted;
  }

  /**
   * Record that the application has revoked this challenge handle outright.
   *
   * `challenges.delete()` is enough when this isolate had the row: the removal is
   * a delta against the accepted baseline. A handle issued by another isolate was
   * never loaded here, so there is no baseline entry for it and the removal would
   * emit no `DELETE` — the row would outlive the browser's cookie until its own
   * TTL. This records the statement about the database separately, so the delete
   * is computed even though the working set never held the row.
   *
   * The set is bounded at `WORKING_SET_CAP`, oldest first, because a sustained
   * failing flush is the one way it can grow: nothing clears an entry until the
   * batch carrying it lands, or until the working set holds the handle again.
   * Dropping the oldest is not a correctness loss. The row it named keeps its own
   * five-minute TTL, the browser holding that cookie revokes the handle again on
   * its next replacement, and a flush that lands clears the set long before the
   * bound is reachable — clearing on landing is still the normal path. The bound
   * is never a reason to refuse a sign-in: it is this adapter's own memory.
   */
  function revokeChallenge(id) {
    if (typeof id !== "string" || !HANDLE_PATTERN.test(id)) throw invalid();
    challenges.delete(id);
    revokedChallenges.add(id);
    // A Set iterates in insertion order, so the first entry is the oldest.
    while (revokedChallenges.size > WORKING_SET_CAP) revokedChallenges.delete(revokedChallenges.values().next().value);
  }

  /**
   * Keep the working set inside `WORKING_SET_CAP`, oldest load first.
   *
   * Only a clean entry can go: an entry whose accepted baseline differs from its
   * live value has a delta that has not been written yet, and dropping it would
   * discard that write. Eviction also drops the entry from the baseline and from
   * any queued batch, because a baseline that still lists a row this isolate is
   * no longer holding would keep a reference to a record nobody is caching.
   * Nothing here records a removal, so evicting can never delete a D1 row.
   *
   * Insertion order is the eviction order, and a row that is written is never
   * evicted before that write lands: the write itself promotes nothing, but a
   * row created by the broker is dirty until its flush lands.
   */
  function evictExcess(working, accepted, queuedAccepted) {
    const overflow = working.size - WORKING_SET_CAP;
    if (overflow <= 0) return;
    const encode = working === challenges ? challengeRecord : sessionRecord;
    let evicted = 0;
    for (const id of [...working.keys()]) {
      if (evicted >= overflow) break;
      let logical;
      try {
        logical = JSON.stringify(encode(id, working.get(id)));
      } catch {
        // Not encodable, so it cannot be shown to be clean. Treat it as dirty.
        continue;
      }
      if (accepted.get(id) !== logical) continue;
      working.evict(id);
      accepted.delete(id);
      queuedAccepted?.delete(id);
      evicted += 1;
    }
  }

  /**
   * Withdraw the removals and revocations recorded for handles the working set
   * holds again.
   *
   * A handle back in the working set is a handle that is not gone: the application
   * put the record back (the rollback `challenge()` runs when its persist fails
   * does exactly that), so a removal or a revocation recorded for it is withdrawn
   * before the next delta is computed. Left in place, either one would delete a
   * live row the moment memory pressure evicted that record.
   *
   * This is the adapter's own bookkeeping, not a statement about D1, so it runs
   * ahead of every delta and never becomes a statement of its own. It is the one
   * mutation outside `flush()`, which is what lets `buildPending()` stay a read.
   */
  function withdrawRestoredHandles() {
    for (const id of challenges.removed) if (challenges.has(id)) challenges.removed.delete(id);
    for (const id of revokedChallenges) if (challenges.has(id)) revokedChallenges.delete(id);
    for (const id of sessions.removed) if (sessions.has(id)) sessions.removed.delete(id);
  }

  /**
   * The delta the working set currently implies: what has to be upserted, what has
   * to be deleted, and the baseline this isolate would hold once that write lands.
   * A pure read of the working set and the accepted baseline, so the same state
   * always encodes to the same batch.
   */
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
      if (acceptedSessions.get(id) !== logical) upsertSessions.push({ ...record, previous: acceptedSessions.get(id) ?? null });
    }
    const deletedChallenges = removals(challenges, acceptedChallenges, revokedChallenges);
    const deletedSessions = removals(sessions, acceptedSessions);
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
      // The one step that mutates bookkeeping outside `flush()`, run ahead of the
      // delta so `buildPending()` stays a pure read of the working set.
      withdrawRestoredHandles();
      pending = buildPending();
      pendingError = null;
      // The working set is bounded here rather than at the load site alone,
      // because the broker creates records too: a burst of sign-ins in one
      // isolate would otherwise grow the map until its writes landed.
      evictExcess(challenges, acceptedChallenges, pending.accepted.challenges);
      evictExcess(sessions, acceptedSessions, pending.accepted.sessions);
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
        if (record.previous) {
          const rows = rowsOf(await db.prepare(SESSION_SELECT_ONE).bind(record.id, now()).all());
          const row = rows[0];
          const previous = JSON.parse(record.previous);
          if (record.expires !== previous.expires) throw invalid();
          // An idempotent retry can observe this exact write already landed.
          const storedRefresh = row ? await decode(refreshKey, row.encrypted_refresh_token, tokenAad(record.id, "refresh_token")) : null;
          if (!row || row.expires_at !== previous.expires || (storedRefresh !== previous.refreshToken && storedRefresh !== record.refreshToken)) {
            sessions.evict(record.id);
            acceptedSessions.delete(record.id);
            pending = buildPending();
            throw new ProviderError("SIGN_IN_REQUIRED", 401);
          }
          const statement = db.prepare(SESSION_UPDATE).bind(record.tenantId, record.organizationId, record.subjectId, record.walletAddress, record.chainId, record.origin, keyVersion, accessToken, refreshToken, record.accessExpires, timestamp, record.id, previous.expires, now(), row.encrypted_refresh_token);
          updateGuards.set(statement, record.id);
          statements.push(statement);
          continue;
        }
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
        // A handled rotation conflict evicted the stale row and rebuilt pending.
        // Report it to this request without poisoning the next read's flush.
        const handledConflict = error instanceof ProviderError && error.code === "SIGN_IN_REQUIRED" && pending !== batch;
        if (pending === batch) pending = null;
        if (!handledConflict) pendingError = error;
        throw error;
      }
      if (statements.length) {
        try {
          // Chunked rather than one unbounded batch: each session is an
          // independent record, and a retry re-sends upserts that are
          // already idempotent.
          for (const group of chunk(statements, STATEMENTS_PER_BATCH)) {
            const results = await db.batch(group);
            for (const [index, statement] of group.entries()) {
              const id = updateGuards.get(statement);
              if (id && rowsOf(results?.[index]).length !== 1) {
                sessions.evict(id);
                acceptedSessions.delete(id);
                pending = buildPending();
                throw new ProviderError("SIGN_IN_REQUIRED", 401);
              }
            }
          }
        } catch (error) {
          // Leave the delta queued. A later flush retries it, and a delta that
          // arrived meanwhile stays queued too because it is not this object.
          // The cause is preserved so an operator can tell a constraint failure
          // from a transient outage.
          if (error instanceof ProviderError) throw error;
          throw new Error("SESSION_STORAGE_UNAVAILABLE", { cause: error });
        }
      }
      if (pending === batch) pending = null;
      acceptedChallenges = batch.accepted.challenges;
      acceptedSessions = batch.accepted.sessions;
      // These deletions are in the database now, so the working set no longer has
      // to remember that the records are gone. A deletion recorded while this
      // flush was in flight is not in this batch, so it stays recorded for the
      // next one: a failed or slow write can never drop a revocation. An explicit
      // revocation is cleared the same way, so a handle whose delete has landed is
      // not re-sent by the next persist.
      for (const id of batch.deletedChallenges) { challenges.removed.delete(id); revokedChallenges.delete(id); }
      for (const id of batch.deletedSessions) sessions.removed.delete(id);
    }
  }

  /**
   * Prove this isolate can read this database, once per isolate.
   *
   * The evidence is a bounded sample of live rows, decoded by exactly the
   * decoder a `load*` uses, so "hydrate thinks it can read" and "a request can
   * read" cannot drift apart. Nothing is published to the working set: a hydrate
   * that had to hold the live set is what capped the whole deployment at 256
   * records.
   */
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
      // Expired rows are excluded in the statement, the same way the per-record
      // reads exclude them, so a row that expires while no request touches it
      // cannot be probed as if it were live.
      db.prepare(CHALLENGE_PROBE_SELECT).bind(cutoff).all(),
      db.prepare(SESSION_PROBE_SELECT).bind(cutoff).all(),
    ]);
    const challengeProbe = rowsOf(challengeResult).slice(0, KEY_PROBE_ROWS);
    const sessionProbe = rowsOf(sessionResult).slice(0, KEY_PROBE_ROWS);

    let unreadableChallenges = 0;
    for (const row of challengeProbe) if (!(await challengeFromRow(row, messageKey))) unreadableChallenges += 1;
    let unreadableSessions = 0;
    let staleKeyVersion = 0;
    for (const row of sessionProbe) {
      const { record, stale } = await sessionFromRow(row, accessKey, refreshKey);
      if (stale) staleKeyVersion += 1;
      else if (!record) unreadableSessions += 1;
    }

    // Fail closed when nothing in the sample opens. A wrong storage key makes
    // every row unreadable, so every sample of a non-empty table is unreadable
    // too: the same proof the whole-table read gave, at a fixed cost. Without it,
    // a wrong key would look exactly like "this account has no sessions".
    if (challengeProbe.length > 0 && unreadableChallenges === challengeProbe.length) throw invalid();
    if (sessionProbe.length > 0 && unreadableSessions === sessionProbe.length) throw invalid();
    // The same shape from a key-version misconfiguration: every session in the
    // sample is on a version this deployment cannot read. That is an operator
    // error, not an empty account, so it fails with its own code.
    if (sessionProbe.length > 0 && staleKeyVersion === sessionProbe.length) throw new Error("WALLET_SESSION_STORAGE_KEY_VERSION_STALE");

    // A partially unreadable sample is a scoped failure, not an outage: the row is
    // left where it is and the read-through counts it when a request touches it.
    // Reported here so an operator sees a poisoned row before a user does.
    if (unreadableChallenges > 0 || unreadableSessions > 0 || staleKeyVersion > 0) {
      console.error(JSON.stringify({
        event: "session_storage_key_probe",
        sampled: { challenges: challengeProbe.length, sessions: sessionProbe.length },
        unreadable: { challenges: unreadableChallenges, sessions: unreadableSessions, staleKeyVersion },
      }));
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
   * presented to whichever isolate answers the verify, and those are usually not
   * the same isolate. Answering a miss from the map alone turned a valid
   * challenge into `SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID`.
   *
   * Returns the working-set record, or `null` when D1 holds no live row for the
   * handle. A record already in the working set is returned untouched: it is
   * newer than the stored row by definition, and overwriting it would discard
   * state this isolate is already mutating. A loaded row is a cache entry, so it
   * is taken into the working set and the oldest clean entries are evicted to keep
   * that set inside its own bound.
   */
  async function loadChallenge(id) {
    if (typeof id !== "string" || !HANDLE_PATTERN.test(id)) return null;
    const current = challenges.get(id);
    if (current) return current;
    // A deletion this isolate has recorded or queued is final: the row is still
    // in D1 until the flush lands, and reading it back would make a spent
    // challenge replayable.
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
    evictExcess(challenges, acceptedChallenges, pending?.accepted?.challenges);
    return value;
  }

  /**
   * The session counterpart of `loadChallenge`.
   *
   * A miss here is not only a signed-out browser: `logout` has to see the row
   * before it can delete it, because the deletion it queues is computed against
   * the accepted baseline, and a session this isolate never loaded is not in that
   * baseline — so the upstream session would have survived the sign-out. The same
   * applies to a refresh: the rotated token is a delta on a row this isolate may
   * never have held.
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
    evictExcess(sessions, acceptedSessions, pending?.accepted?.sessions);
    return value;
  }

  // A cached handle is not proof of a live durable session. Check revocation
  // on each authenticated read without replacing an in-flight local rotation.
  async function isSessionActive(id) {
    if (!sessions.has(id) || queuedForDeletion("session", id)) return false;
    if (!acceptedSessions.has(id)) return true; // newly issued, not flushed yet
    const rows = rowsOf(await db.prepare(SESSION_SELECT_ONE).bind(id, now()).all());
    return rows.length === 1;
  }

  async function loadSessionByTenant(tenantId) {
    if (typeof tenantId !== "string" || !TENANT_PATTERN.test(tenantId)) return null;
    const cutoff = now();
    if (!Number.isFinite(cutoff) || cutoff <= 0) throw invalid();
    const rows = rowsOf(await db.prepare(SESSION_SELECT_BY_ACCOUNT).bind(tenantId, cutoff).all());
    const [accessKey, refreshKey] = await Promise.all([derivedKey(ACCESS_LABEL), derivedKey(REFRESH_LABEL)]);
    for (const row of rows) {
      const { record, stale } = await sessionFromRow(row, accessKey, refreshKey);
      if (stale) {
        countUnreadable({ staleKeyVersion: unreadable.staleKeyVersion + 1 });
        continue;
      }
      if (!record) {
        countUnreadable({ sessions: unreadable.sessions + 1 });
        continue;
      }
      const id = String(row.id);
      const settled = sessions.get(id);
      if (queuedForDeletion("session", id)) return settled ?? null;
      const value = settled ?? workingSession(record);
      if (!settled) {
        sessions.set(id, value);
        acceptLoaded("session", id, value);
        evictExcess(sessions, acceptedSessions, pending?.accepted?.sessions);
      }
      return { id, session: value };
    }
    return null;
  }


  function refreshControlHealth(row) {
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
      needsReconnect: Number(row.needs_reconnect) === 1,
      reconnectReason: typeof row.reconnect_reason === "string" ? row.reconnect_reason : null,
      lastRefreshAt: Number.isFinite(Number(row.last_refresh_at)) ? Number(row.last_refresh_at) : null,
      lastRefreshOutcome: typeof row.last_refresh_outcome === "string" ? row.last_refresh_outcome : null,
      leaseOwner: typeof row.lease_owner === "string" ? row.lease_owner : null,
      leaseExpiresAt: Number.isFinite(Number(row.lease_expires_at)) ? Number(row.lease_expires_at) : null,
    };
  }

  async function readSessionProviderHealth(id) {
    if (typeof id !== "string" || !HANDLE_PATTERN.test(id)) return null;
    const sessionRows = rowsOf(await db.prepare(SESSION_SELECT_ONE).bind(id, now()).all());
    const sessionRow = sessionRows[0];
    if (!sessionRow) return null;
    let control = null;
    try {
      control = rowsOf(await db.prepare(REFRESH_CONTROL_SELECT).bind(id).all())[0] ?? null;
    } catch (error) {
      // Migration 0054 may not be applied yet; health degrades to access expiry only.
      if (!/no such table/i.test(String(error?.message ?? error))) throw error;
    }
    const health = refreshControlHealth(control);
    return {
      sessionId: id,
      accessExpiresAt: Number(sessionRow.access_expires_at),
      sessionExpiresAt: Number(sessionRow.expires_at),
      needsReconnect: health.needsReconnect,
      reconnectReason: health.reconnectReason,
      lastRefreshAt: health.lastRefreshAt,
      lastRefreshOutcome: health.lastRefreshOutcome,
    };
  }

  async function tryAcquireRefreshLease(id, owner, ttlMs = 15_000) {
    if (typeof id !== "string" || !HANDLE_PATTERN.test(id)) return { acquired: false, needsReconnect: false };
    if (typeof owner !== "string" || !/^[0-9a-f]{16,64}$/.test(owner)) throw invalid();
    if (!Number.isFinite(ttlMs) || ttlMs < 1_000 || ttlMs > 120_000) throw invalid();
    const stamp = now();
    if (!Number.isFinite(stamp) || stamp <= 0) throw invalid();
    try {
      const existing = rowsOf(await db.prepare(REFRESH_CONTROL_SELECT).bind(id).all())[0] ?? null;
      if (existing && Number(existing.needs_reconnect) === 1) return { acquired: false, needsReconnect: true };
      const rows = rowsOf(await db.prepare(REFRESH_CONTROL_ACQUIRE).bind(id, owner, stamp + ttlMs, stamp).all());
      if (!rows.length) {
        const again = rowsOf(await db.prepare(REFRESH_CONTROL_SELECT).bind(id).all())[0] ?? null;
        return { acquired: false, needsReconnect: Number(again?.needs_reconnect) === 1 };
      }
      return { acquired: true, needsReconnect: Number(rows[0].needs_reconnect) === 1 };
    } catch (error) {
      if (/no such table/i.test(String(error?.message ?? error))) return { acquired: true, needsReconnect: false };
      throw error;
    }
  }

  async function releaseRefreshLease(id, owner) {
    if (typeof id !== "string" || !HANDLE_PATTERN.test(id)) return;
    if (typeof owner !== "string" || !/^[0-9a-f]{16,64}$/.test(owner)) return;
    const stamp = now();
    try {
      await db.prepare(REFRESH_CONTROL_RELEASE).bind(stamp, id, owner).run();
    } catch (error) {
      if (/no such table/i.test(String(error?.message ?? error))) return;
      throw error;
    }
  }

  async function markSessionNeedsReconnect(id, reason) {
    if (typeof id !== "string" || !HANDLE_PATTERN.test(id)) return;
    if (typeof reason !== "string" || !/^[A-Z0-9_]{1,64}$/.test(reason)) reason = "PROVIDER_REFRESH_REJECTED";
    const stamp = now();
    try {
      await db.prepare(REFRESH_CONTROL_MARK_RECONNECT).bind(id, reason, stamp, stamp).run();
    } catch (error) {
      if (/no such table/i.test(String(error?.message ?? error))) return;
      throw error;
    }
  }

  async function recordSessionRefreshOutcome(id, outcome) {
    if (typeof id !== "string" || !HANDLE_PATTERN.test(id)) return;
    if (!["refreshed", "skipped_changed_token", "failed_reconnect", "failed_transient"].includes(outcome)) throw invalid();
    const stamp = now();
    try {
      if (outcome === "failed_reconnect") {
        await db.prepare(REFRESH_CONTROL_MARK_RECONNECT).bind(id, "PROVIDER_REFRESH_REJECTED", stamp, stamp).run();
        return;
      }
      await db.prepare(REFRESH_CONTROL_CLEAR_RECONNECT).bind(stamp, outcome, stamp, id).run();
      // CLEAR only updates; ensure a row exists for first successful refresh.
      const rows = rowsOf(await db.prepare(REFRESH_CONTROL_SELECT).bind(id).all());
      if (!rows.length) {
        await db.prepare(REFRESH_CONTROL_RECORD_OUTCOME).bind(id, stamp, outcome, stamp).run();
      }
    } catch (error) {
      if (/no such table/i.test(String(error?.message ?? error))) return;
      throw error;
    }
  }

  /**
   * Re-read provider tokens from D1 into the working set. Used by refresh
   * losers after the lease holder rotates, and by the winner immediately
   * before calling upstream so a stale in-memory refresh token is never sent.
   * Tokens stay in memory only; nothing here is logged.
   */
  async function reloadSessionTokens(id) {
    if (typeof id !== "string" || !HANDLE_PATTERN.test(id)) return null;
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
    const value = workingSession(record);
    const current = sessions.get(id);
    if (current) {
      current.accessToken = value.accessToken;
      current.refreshToken = value.refreshToken;
      current.accessExpires = value.accessExpires;
      current.origin = value.origin;
      current.subjectId = value.subjectId;
      current.walletAddress = value.walletAddress;
      current.chainId = value.chainId;
      current.tenantId = value.tenantId;
      current.organizationId = value.organizationId;
      current.expires = value.expires;
      acceptLoaded("session", id, {
        accessToken: current.accessToken,
        refreshToken: current.refreshToken,
        accessExpires: current.accessExpires,
        origin: current.origin,
        subjectId: current.subjectId,
        walletAddress: current.walletAddress,
        chainId: current.chainId,
        tenantId: current.tenantId,
        organizationId: current.organizationId,
        expires: current.expires,
      });
      return current;
    }
    sessions.set(id, value);
    acceptLoaded("session", id, value);
    evictExcess(sessions, acceptedSessions, pending?.accepted?.sessions);
    return value;
  }

  async function listSessionsForProactiveRefresh({ leadMs = 15 * 60_000, minRemainingMs = 30_000, limit = 20 } = {}) {
    if (!Number.isFinite(leadMs) || leadMs < 60_000 || leadMs > 3_600_000) throw invalid();
    if (!Number.isFinite(minRemainingMs) || minRemainingMs < 0 || minRemainingMs > leadMs) throw invalid();
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw invalid();
    const stamp = now();
    try {
      const rows = rowsOf(await db.prepare(SESSION_SELECT_PROACTIVE).bind(stamp, stamp + minRemainingMs, stamp + leadMs, limit).all());
      return rows.map((row) => ({
        id: String(row.id),
        tenantId: typeof row.account_id === "string" ? row.account_id : null,
        accessExpiresAt: Number(row.access_expires_at),
      })).filter((row) => HANDLE_PATTERN.test(row.id));
    } catch (error) {
      if (/no such table/i.test(String(error?.message ?? error))) return [];
      throw error;
    }
  }

  // The two token columns are sealed under different purpose keys, so each
  // column names its own. A rotation that lands between a guarded refresh's
  // read and its `encrypted_refresh_token = ?` update makes that one update
  // miss, which the flush already reports as SIGN_IN_REQUIRED.
  const rekeying = rekeyMethods(db, [
    createRekeyTarget({ db, name: "auth_challenges", table: "auth_challenges",
      columns: [{ name: "message", key: () => derivedKey(MESSAGE_LABEL), aad: row => challengeAad(row.id) }] }),
    createRekeyTarget({ db, name: "sessions", table: "sessions", columns: [
      { name: "encrypted_access_token", key: () => derivedKey(ACCESS_LABEL), aad: row => tokenAad(row.id, "access_token") },
      { name: "encrypted_refresh_token", key: () => derivedKey(REFRESH_LABEL), aad: row => tokenAad(row.id, "refresh_token") },
    ] }),
  ]);

  return Object.freeze({
    ...rekeying,
    challenges,
    sessions,
    persist,
    hydrate,
    flush,
    loadChallenge,
    loadSession,
    isSessionActive,
    loadSessionByTenant,
    revokeChallenge,
    readSessionProviderHealth,
    tryAcquireRefreshLease,
    releaseRefreshLease,
    markSessionNeedsReconnect,
    recordSessionRefreshOutcome,
    reloadSessionTokens,
    listSessionsForProactiveRefresh,
    unreadable: () => ({ ...unreadable }),
  });
}

export { WORKING_SET_CAP };
