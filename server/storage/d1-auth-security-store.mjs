import { deriveHmacKey, isStorageKeyring, parseStorageKey } from "./cloudflare-crypto.mjs";

const CLIENT_KEY_LABEL = "wallet-login-rate-limit-client-v1";
const CLIENT_ID_PATTERN = /^[\s\S]{1,256}$/;
const SESSION_HANDLE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 15;
const STORED_ATTEMPTS_CAP = MAX_ATTEMPTS + 1;
const DELETE_EXPIRED_ATTEMPTS = "DELETE FROM auth_login_attempts WHERE expires_at <= ?";
const INCREMENT_LOGIN_ATTEMPT = `INSERT INTO auth_login_attempts (client_hash, window_started_at, attempt_count, expires_at)
VALUES (?, ?, 1, ?)
ON CONFLICT(client_hash) DO UPDATE SET
  window_started_at = CASE WHEN auth_login_attempts.expires_at <= ? THEN excluded.window_started_at ELSE auth_login_attempts.window_started_at END,
  attempt_count = CASE WHEN auth_login_attempts.expires_at <= ? THEN 1 ELSE MIN(auth_login_attempts.attempt_count + 1, ${STORED_ATTEMPTS_CAP}) END,
  expires_at = CASE WHEN auth_login_attempts.expires_at <= ? THEN excluded.expires_at ELSE auth_login_attempts.expires_at END
RETURNING attempt_count`;
const TOUCH_SESSION = `INSERT INTO auth_session_activity (session_id, last_activity_at)
SELECT session.id, ?
FROM sessions AS session
WHERE session.id = ?
  AND session.expires_at > ?
  AND COALESCE(
    (SELECT activity.last_activity_at FROM auth_session_activity AS activity WHERE activity.session_id = session.id),
    CAST(strftime('%s', session.updated_at) AS INTEGER) * 1000
      + CASE WHEN substr(session.updated_at, 20, 1) = '.' THEN CAST(substr(session.updated_at, 21, 3) AS INTEGER) ELSE 0 END
  ) > ?
ON CONFLICT(session_id) DO UPDATE SET last_activity_at = excluded.last_activity_at
RETURNING session_id`;

function asHex(bytes) {
  let result = "";
  for (const byte of bytes) result += byte.toString(16).padStart(2, "0");
  return result;
}

function assertTimestamp(value) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("AUTH_SECURITY_TIMESTAMP_INVALID");
  return value;
}

/**
 * D1-backed wallet-auth controls shared by Worker isolates. Client addresses
 * are keyed with an HMAC before storage; raw network identifiers never enter
 * the database. Session activity is separate from the immutable absolute
 * session expiry and is checked atomically with the durable session row.
 */
export function createD1AuthSecurityStore({ db, storageKey } = {}) {
  if (!db || typeof db !== "object" || typeof db.prepare !== "function") throw new Error("AUTH_SECURITY_STORAGE_CONFIG_INVALID");
  if (storageKey === undefined || storageKey === null) throw new Error("AUTH_SECURITY_STORAGE_CONFIG_INVALID");
  const rawKey = typeof storageKey === "string" ? parseStorageKey(storageKey) : storageKey;
  if (!isStorageKeyring(rawKey) && (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== 32)) throw new Error("AUTH_SECURITY_STORAGE_CONFIG_INVALID");

  let clientKey;
  function hmacKey() {
    if (!clientKey) clientKey = deriveHmacKey(rawKey, CLIENT_KEY_LABEL);
    return clientKey;
  }

  async function hashClientId(clientId) {
    const normalized = typeof clientId === "string" && CLIENT_ID_PATTERN.test(clientId) ? clientId : "unknown";
    const key = await hmacKey();
    const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`nodehub:wallet-login:${normalized}`));
    return asHex(new Uint8Array(signature));
  }

  async function consumeLoginAttempt(clientId, timestamp) {
    const now = assertTimestamp(timestamp);
    const clientHash = await hashClientId(clientId);
    try {
      await db.prepare(DELETE_EXPIRED_ATTEMPTS).bind(now).run();
      const result = await db.prepare(INCREMENT_LOGIN_ATTEMPT)
        .bind(clientHash, now, now + WINDOW_MS, now, now, now)
        .all();
      const count = result?.results?.[0]?.attempt_count;
      if (!Number.isSafeInteger(count) || count < 1 || count > STORED_ATTEMPTS_CAP) throw new Error("AUTH_RATE_LIMIT_RESULT_INVALID");
      return count;
    } catch {
      throw new Error("AUTH_RATE_LIMIT_STORAGE_UNAVAILABLE");
    }
  }

  async function touchSession(sessionId, timestamp, idleTtlMs) {
    if (typeof sessionId !== "string" || !SESSION_HANDLE_PATTERN.test(sessionId)
      || !Number.isSafeInteger(idleTtlMs) || idleTtlMs <= 0) throw new Error("AUTH_SESSION_ACTIVITY_INVALID");
    const now = assertTimestamp(timestamp);
    try {
      const result = await db.prepare(TOUCH_SESSION)
        .bind(now, sessionId, now, now - idleTtlMs)
        .all();
      if (!result || !Array.isArray(result.results)) throw new Error("AUTH_SESSION_ACTIVITY_RESULT_INVALID");
      return result.results.some(row => row?.session_id === sessionId);
    } catch {
      throw new Error("AUTH_SESSION_ACTIVITY_UNAVAILABLE");
    }
  }

  return Object.freeze({ consumeLoginAttempt, touchSession });
}

export { MAX_ATTEMPTS as WALLET_LOGIN_MAX_ATTEMPTS, WINDOW_MS as WALLET_LOGIN_WINDOW_MS };
