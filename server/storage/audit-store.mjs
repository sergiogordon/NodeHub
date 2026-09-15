/**
 * The in-memory and encrypted-file audit trail.
 *
 * Contract: see `./contract.mjs`. Unlike the session and tenant stores these two
 * adapters implement neither `hydrate()` nor `flush()`, for the same reason the
 * existing file stores do not: an append that completes synchronously inside
 * `record()` is already durable when it returns, so the request boundary has
 * nothing to await. The D1 adapter (`./d1-audit-store.mjs`) is the one that
 * queues and implements the lifecycle.
 *
 * The trail is append-only. Nothing reads it on the request path — it exists so
 * an operator can answer "who signed in, who was refused, what did billing do"
 * from the database or from the encrypted file. That is why there is no lookup
 * here, and why the only mutation on the surface is `record()`.
 *
 * Two bounds, both of which fail loudly rather than silently truncating:
 *
 *   - `MAX_EVENTS` caps the in-memory working set. At the cap, `record()` throws
 *     and nothing is written. It must not evict the oldest row to make room: a
 *     trail that quietly forgets its first events is worse than one that says it
 *     is full.
 *   - `MAX_PERSISTED_BYTES` caps the file the adapter is willing to read or
 *     write, so a corrupted or foreign file is rejected as a whole instead of
 *     being partially believed.
 *
 * The audit boundary (`../audit-log.mjs`) is what turns either failure into a
 * counter and a log line: an observability write is never allowed to fail the
 * request it describes. The adapter still raises, so the failure is attributable
 * rather than invisible.
 */
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { normalizeAuditEvent } from "../audit-log.mjs";

const PERSISTED_VERSION = 1;
const MAX_PERSISTED_BYTES = 8 * 1024 * 1024;
const MAX_EVENTS = 4096;
const EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CREATED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function invalid() {
  return new Error("AUDIT_STORE_INVALID");
}

/**
 * A logical row: what the event means, not how it is stored.
 *
 * `requireExact` separates the two callers. A record that arrives to be written
 * is normalized — the metadata rules live in the audit boundary and this adapter
 * applies them again rather than trusting its caller, which is how a value passed
 * straight to the store still cannot reach a row. A record read back from the file
 * is checked exactly: a stored row with a field the rules would drop is a
 * foreign or hand-edited record, and repairing it silently would hide that.
 */
function storedEvent(value, { requireExact = false } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  if (typeof value.id !== "string" || !EVENT_ID.test(value.id)) throw invalid();
  if (typeof value.createdAt !== "string" || !CREATED_AT.test(value.createdAt)) throw invalid();
  let normalized;
  try {
    normalized = normalizeAuditEvent({ eventType: value.eventType, accountId: value.accountId, metadata: value.metadata });
  } catch { throw invalid(); }
  if (requireExact && normalized.droppedFields > 0) throw invalid();
  return {
    id: value.id,
    accountId: normalized.accountId,
    eventType: normalized.eventType,
    metadata: normalized.metadata,
    createdAt: value.createdAt,
  };
}

function createStore({ events = [], persistState = () => {}, now = Date.now } = {}) {
  function timestamp() {
    const value = now();
    if (!Number.isFinite(value)) throw new Error("AUDIT_STORE_TIME_INVALID");
    return new Date(value).toISOString();
  }

  function record(candidate) {
    if (events.length >= MAX_EVENTS) throw new Error("AUDIT_STORE_CAPACITY_EXCEEDED");
    const stored = storedEvent({ ...candidate, id: randomUUID(), createdAt: timestamp() });
    const before = events.length;
    events.push(stored);
    try {
      persistState(events);
    } catch (error) {
      // The caller's event is not in the trail unless the write landed: leaving it
      // in memory would mean the next read of `events` describes an event the file
      // does not hold, and the boundary has already counted the loss.
      events.length = before;
      throw error;
    }
    return stored;
  }

  return Object.freeze({
    events,
    record,
    persist: () => persistState(events),
  });
}

function load(filePath, encryptionKey) {
  if (!existsSync(filePath)) return { events: [] };
  try {
    const stat = statSync(filePath);
    if (!stat.isFile() || stat.size > MAX_PERSISTED_BYTES) throw new Error();
    const envelope = JSON.parse(readFileSync(filePath, "utf8"));
    if (!envelope || envelope.version !== PERSISTED_VERSION || typeof envelope.iv !== "string" || typeof envelope.authTag !== "string" || typeof envelope.ciphertext !== "string") throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey, Buffer.from(envelope.iv, "base64"));
    decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]).toString("utf8");
    const data = JSON.parse(plaintext);
    if (!data || !Array.isArray(data.events) || data.events.length > MAX_EVENTS) throw new Error();
    return { events: data.events.map(entry => storedEvent(entry, { requireExact: true })) };
  } catch {
    throw invalid();
  }
}

function persist(filePath, encryptionKey, events) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ version: PERSISTED_VERSION, events }), "utf8"), cipher.final()]);
  const envelope = JSON.stringify({
    version: PERSISTED_VERSION,
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  });
  if (Buffer.byteLength(envelope, "utf8") > MAX_PERSISTED_BYTES) throw new Error("AUDIT_STORE_TOO_LARGE");
  const temporaryPath = `${filePath}.tmp-${process.pid}-${randomBytes(8).toString("hex")}`;
  try {
    writeFileSync(temporaryPath, envelope, { encoding: "utf8", mode: 0o600 });
    chmodSync(temporaryPath, 0o600);
    renameSync(temporaryPath, filePath);
    chmodSync(filePath, 0o600);
  } catch (error) {
    try { unlinkSync(temporaryPath); } catch { /* best-effort cleanup */ }
    throw error;
  }
}

function validatePath(filePath) {
  if (typeof filePath !== "string" || filePath.length === 0 || !filePath.startsWith("/") || filePath.endsWith("/")) throw new Error("AUDIT_STORE_PATH_INVALID");
  try { if (!statSync(dirname(filePath)).isDirectory()) throw new Error(); } catch { throw new Error("AUDIT_STORE_PATH_INVALID"); }
}

function validateKey(encryptionKey) {
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== 32) throw new Error("AUDIT_STORE_KEY_INVALID");
}

/** Default development store. Restarting the process forgets the trail. */
export function createAuditStore(options = {}) {
  return createStore(options);
}

/**
 * Optional single-process adapter for a hosted BFF. The file is one AES-256-GCM
 * envelope with atomic replacement, and the whole file is rewritten per event:
 * at the `MAX_EVENTS` cap that is a bounded, few-hundred-kilobyte write, which is
 * the point of the cap. A multi-instance deployment needs the D1 adapter.
 */
export function createEncryptedFileAuditStore({ filePath, encryptionKey, now = Date.now } = {}) {
  validatePath(filePath);
  validateKey(encryptionKey);
  const loaded = load(filePath, encryptionKey);
  return createStore({
    ...loaded,
    now,
    persistState: events => persist(filePath, encryptionKey, events),
  });
}

export { MAX_EVENTS, MAX_PERSISTED_BYTES };
