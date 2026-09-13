import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const DAY_MS = 86_400_000;
const DEFAULT_MAX_SNAPSHOTS = 366;
const MAX_SNAPSHOT_AGE_DAYS = 366;
const MAX_PERSISTED_BYTES = 16 * 1024 * 1024;
const PERSISTED_VERSION = 1;

function sessionKey(session) {
  if (!session || typeof session.subjectId !== "string" || session.subjectId.length === 0 || typeof session.walletAddress !== "string" || session.walletAddress.length === 0) {
    throw new Error("EARNING_SNAPSHOT_SUBJECT_INVALID");
  }
  return session.subjectId + ":" + session.walletAddress.toLowerCase();
}

function dateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toISOString().slice(0, 10);
}

function count(value, field) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("EARNING_SNAPSHOT_" + field.toUpperCase() + "_INVALID");
  return value;
}

function snapshotFrom(data) {
  if (!data || data.coverage !== "complete") throw new Error("EARNING_SNAPSHOT_INCOMPLETE");
  const observedAt = typeof data.fetchedAt === "string" && Number.isFinite(Date.parse(data.fetchedAt))
    ? new Date(data.fetchedAt).toISOString()
    : null;
  if (!observedAt) throw new Error("EARNING_SNAPSHOT_TIMESTAMP_INVALID");
  const date = dateOnly(observedAt);
  if (!date) throw new Error("EARNING_SNAPSHOT_TIMESTAMP_INVALID");
  return Object.freeze({
    date,
    observedAt,
    totalLicenses: count(data.totalLicenses, "total_licenses"),
    last24h: count(data.last24h, "last24h"),
    last7Days: count(data.last7Days, "last7_days"),
    last30Days: count(data.last30Days, "last30_days"),
  });
}

function clone(rows) {
  return rows.map(row => ({ ...row }));
}

function validateMaxSnapshots(maxSnapshots) {
  if (!Number.isSafeInteger(maxSnapshots) || maxSnapshots < 1 || maxSnapshots > DEFAULT_MAX_SNAPSHOTS) throw new Error("EARNING_SNAPSHOT_LIMIT_INVALID");
}

function persistedSnapshot(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("EARNING_SNAPSHOT_STORAGE_INVALID");
  const observedAt = typeof value.observedAt === "string" && Number.isFinite(Date.parse(value.observedAt)) ? new Date(value.observedAt).toISOString() : null;
  if (!observedAt || value.date !== dateOnly(observedAt)) throw new Error("EARNING_SNAPSHOT_STORAGE_INVALID");
  return Object.freeze({
    date: value.date,
    observedAt,
    totalLicenses: count(value.totalLicenses, "total_licenses"),
    last24h: count(value.last24h, "last24h"),
    last7Days: count(value.last7Days, "last7_days"),
    last30Days: count(value.last30Days, "last30_days"),
  });
}

function loadPersistedEntries(filePath, encryptionKey) {
  if (!existsSync(filePath)) return new Map();
  const stat = statSync(filePath);
  if (!stat.isFile() || stat.size > MAX_PERSISTED_BYTES) throw new Error("EARNING_SNAPSHOT_STORAGE_INVALID");
  let envelope;
  try { envelope = JSON.parse(readFileSync(filePath, "utf8")); } catch { throw new Error("EARNING_SNAPSHOT_STORAGE_INVALID"); }
  if (!envelope || envelope.version !== PERSISTED_VERSION || typeof envelope.iv !== "string" || typeof envelope.authTag !== "string" || typeof envelope.ciphertext !== "string") throw new Error("EARNING_SNAPSHOT_STORAGE_INVALID");
  let plaintext;
  try {
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey, Buffer.from(envelope.iv, "base64"));
    decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
    plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]).toString("utf8");
  } catch { throw new Error("EARNING_SNAPSHOT_STORAGE_INVALID"); }
  let entries;
  try { entries = JSON.parse(plaintext); } catch { throw new Error("EARNING_SNAPSHOT_STORAGE_INVALID"); }
  if (!Array.isArray(entries)) throw new Error("EARNING_SNAPSHOT_STORAGE_INVALID");
  const bySubject = new Map();
  for (const entry of entries) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string" || entry[0].length < 3 || entry[0].length > 320 || !Array.isArray(entry[1])) throw new Error("EARNING_SNAPSHOT_STORAGE_INVALID");
    const rows = entry[1].map(persistedSnapshot);
    if (rows.length > DEFAULT_MAX_SNAPSHOTS) throw new Error("EARNING_SNAPSHOT_STORAGE_INVALID");
    bySubject.set(entry[0], rows);
  }
  return bySubject;
}

function persistEntries(filePath, encryptionKey, bySubject) {
  const plaintext = JSON.stringify([...bySubject.entries()].map(([key, rows]) => [key, rows]));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const envelope = JSON.stringify({ version: PERSISTED_VERSION, iv: iv.toString("base64"), authTag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") });
  if (Buffer.byteLength(envelope, "utf8") > MAX_PERSISTED_BYTES) throw new Error("EARNING_SNAPSHOT_STORAGE_TOO_LARGE");
  const temporaryPath = `${filePath}.tmp-${process.pid}-${randomBytes(8).toString("hex")}`;
  try {
    writeFileSync(temporaryPath, envelope, { encoding: "utf8", mode: 0o600 });
    chmodSync(temporaryPath, 0o600);
    renameSync(temporaryPath, filePath);
    chmodSync(filePath, 0o600);
  } catch (error) {
    try { unlinkSync(temporaryPath); } catch { /* best-effort cleanup without hiding the write failure */ }
    throw error;
  }
}

function createSnapshotStore({ now = Date.now, maxSnapshots = DEFAULT_MAX_SNAPSHOTS, bySubject = new Map(), persist = () => {} } = {}) {
  validateMaxSnapshots(maxSnapshots);

  function prune(key) {
    const cutoff = now() - MAX_SNAPSHOT_AGE_DAYS * DAY_MS;
    const retained = (bySubject.get(key) ?? []).filter(row => Date.parse(row.observedAt) >= cutoff);
    if (retained.length) bySubject.set(key, retained);
    else bySubject.delete(key);
    return retained;
  }

  return Object.freeze({
    record(session, data) {
      const key = sessionKey(session);
      const snapshot = snapshotFrom(data);
      const rows = prune(key).filter(row => row.date !== snapshot.date);
      rows.push(snapshot);
      rows.sort((a, b) => a.observedAt.localeCompare(b.observedAt));
      const previous = bySubject.get(key);
      bySubject.set(key, rows.slice(-maxSnapshots));
      try { persist(bySubject); } catch (error) {
        if (previous) bySubject.set(key, previous);
        else bySubject.delete(key);
        throw error;
      }
      return { ...snapshot };
    },
    read(session, days = 30) {
      if (!Number.isSafeInteger(days) || days < 1 || days > 365) throw new Error("EARNING_SNAPSHOT_RANGE_INVALID");
      const key = sessionKey(session);
      const rows = prune(key);
      const current = new Date(now());
      const today = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate());
      const cutoff = today - (days - 1) * DAY_MS;
      return clone(rows.filter(row => {
        const timestamp = Date.parse(row.date + "T00:00:00.000Z");
        return timestamp >= cutoff && timestamp <= today;
      }));
    },
  });
}

/**
 * Keeps only complete, server-observed fleet scans. The default store is
 * ephemeral and safe for local development. It never turns provider reward
 * rows into inferred license counts and never exposes the subject key.
 */
export function createEarningLicenseSnapshotStore({ now = Date.now, maxSnapshots = DEFAULT_MAX_SNAPSHOTS } = {}) {
  return createSnapshotStore({ now, maxSnapshots });
}

/**
 * Optional single-process deployment adapter. The file contents are an
 * AES-256-GCM envelope and therefore do not expose wallet, provider-subject,
 * or snapshot values at rest. A multi-instance deployment should replace this
 * adapter with an encrypted transactional database implementation.
 */
export function createEncryptedFileEarningLicenseSnapshotStore({ filePath, encryptionKey, now = Date.now, maxSnapshots = DEFAULT_MAX_SNAPSHOTS } = {}) {
  if (typeof filePath !== "string" || filePath.length === 0 || !filePath.startsWith("/") || filePath.endsWith("/")) throw new Error("EARNING_SNAPSHOT_STORAGE_PATH_INVALID");
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== 32) throw new Error("EARNING_SNAPSHOT_STORAGE_KEY_INVALID");
  try { if (!statSync(dirname(filePath)).isDirectory()) throw new Error("EARNING_SNAPSHOT_STORAGE_PATH_INVALID"); } catch (error) {
    if (error?.message === "EARNING_SNAPSHOT_STORAGE_PATH_INVALID") throw error;
    throw new Error("EARNING_SNAPSHOT_STORAGE_PATH_INVALID");
  }
  validateMaxSnapshots(maxSnapshots);
  const bySubject = loadPersistedEntries(filePath, encryptionKey);
  return createSnapshotStore({ now, maxSnapshots, bySubject, persist: entries => persistEntries(filePath, encryptionKey, entries) });
}

export { sessionKey as earningSnapshotSessionKey };
