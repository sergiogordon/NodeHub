const SIGNATURE_HASH = /^[a-f0-9]{64}$/;
const MAX_REPLAYS_PER_ISOLATE = 50_000;

const DELETE_EXPIRED = "DELETE FROM automation_hmac_replays WHERE expires_at <= ?";
const INSERT = "INSERT INTO automation_hmac_replays (signature_hash, expires_at) VALUES (?, ?) ON CONFLICT(signature_hash) DO NOTHING";

function validate({ signatureHash, expiresAt, now } = {}) {
  if (typeof signatureHash !== "string" || !SIGNATURE_HASH.test(signatureHash)
    || !Number.isSafeInteger(expiresAt) || expiresAt <= 0
    || !Number.isSafeInteger(now) || now <= 0
    || expiresAt <= now || expiresAt > now + 10 * 60_000) {
    throw new Error("GROK_HMAC_REPLAY_CLAIM_INVALID");
  }
}

/** One-time D1 claim shared across Worker isolates; only the signature hash is retained. */
export function createD1GrokHmacReplayStore({ db } = {}) {
  if (!db || typeof db.prepare !== "function") throw new Error("GROK_HMAC_REPLAY_STORAGE_INVALID");

  async function claim(input = {}) {
    validate(input);
    const { signatureHash, expiresAt, now } = input;
    await db.prepare(DELETE_EXPIRED).bind(now).run();
    const result = await db.prepare(INSERT).bind(signatureHash, expiresAt).run();
    return result?.meta?.changes === 1;
  }

  return Object.freeze({ claim });
}

/** Isolate-local replay guard for development and synthetic tests. */
export function createMemoryGrokHmacReplayStore({ maxEntries = MAX_REPLAYS_PER_ISOLATE } = {}) {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > MAX_REPLAYS_PER_ISOLATE) throw new Error("GROK_HMAC_REPLAY_CAP_INVALID");
  const entries = new Map();

  async function claim(input = {}) {
    validate(input);
    const { signatureHash, expiresAt, now } = input;
    for (const [key, expiry] of entries) if (expiry <= now) entries.delete(key);
    if (entries.has(signatureHash)) return false;
    if (entries.size >= maxEntries) throw new Error("GROK_HMAC_REPLAY_CAPACITY");
    entries.set(signatureHash, expiresAt);
    return true;
  }

  return Object.freeze({ claim });
}
