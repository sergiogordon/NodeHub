import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";

const PERSISTED_VERSION = 1;
const MAX_PERSISTED_BYTES = 4 * 1024 * 1024;
const MAX_SESSIONS = 256;
const MAX_CHALLENGES = 256;
const HANDLE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const WALLET_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const TENANT_PATTERN = /^acct_[A-Za-z0-9_-]{32,64}$/;
const ORGANIZATION_PATTERN = /^org_[A-Za-z0-9_-]{32,64}$/;

function assertString(value, code, max = 8192) {
  if (typeof value !== "string" || value.length === 0 || value.length > max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) throw new Error(code);
  return value;
}

function assertFiniteExpiry(value, code) {
  if (!Number.isFinite(value) || value <= 0) throw new Error(code);
  return value;
}

function assertOrigin(value, code) {
  assertString(value, code, 256);
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error(code); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== value || parsed.username || parsed.password) throw new Error(code);
  return value;
}

function persistedChallenge(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("WALLET_SESSION_STORAGE_INVALID");
  if (!HANDLE_PATTERN.test(value.handle)) throw new Error("WALLET_SESSION_STORAGE_INVALID");
  if (!WALLET_PATTERN.test(value.walletAddress)) throw new Error("WALLET_SESSION_STORAGE_INVALID");
  if (!Number.isSafeInteger(value.chainId) || value.chainId <= 0) throw new Error("WALLET_SESSION_STORAGE_INVALID");
  assertOrigin(value.origin, "WALLET_SESSION_STORAGE_INVALID");
  assertString(value.message, "WALLET_SESSION_STORAGE_INVALID", 64 * 1024);
  assertFiniteExpiry(value.expires, "WALLET_SESSION_STORAGE_INVALID");
  return {
    origin: value.origin,
    walletAddress: value.walletAddress,
    chainId: value.chainId,
    message: value.message,
    expires: value.expires,
  };
}

function persistedSession(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("WALLET_SESSION_STORAGE_INVALID");
  if (!WALLET_PATTERN.test(value.walletAddress)) throw new Error("WALLET_SESSION_STORAGE_INVALID");
  if (!Number.isSafeInteger(value.chainId) || value.chainId <= 0) throw new Error("WALLET_SESSION_STORAGE_INVALID");
  assertOrigin(value.origin, "WALLET_SESSION_STORAGE_INVALID");
  assertString(value.subjectId, "WALLET_SESSION_STORAGE_INVALID", 320);
  assertString(value.accessToken, "WALLET_SESSION_STORAGE_INVALID", 16 * 1024);
  assertString(value.refreshToken, "WALLET_SESSION_STORAGE_INVALID", 16 * 1024);
  assertFiniteExpiry(value.accessExpires, "WALLET_SESSION_STORAGE_INVALID");
  assertFiniteExpiry(value.expires, "WALLET_SESSION_STORAGE_INVALID");
  if (value.lastActivityAt !== undefined) assertFiniteExpiry(value.lastActivityAt, "WALLET_SESSION_STORAGE_INVALID");
  if (value.tenantId !== undefined && value.tenantId !== null && !TENANT_PATTERN.test(value.tenantId)) throw new Error("WALLET_SESSION_STORAGE_INVALID");
  if (value.organizationId !== undefined && value.organizationId !== null && !ORGANIZATION_PATTERN.test(value.organizationId)) throw new Error("WALLET_SESSION_STORAGE_INVALID");
  return {
    accessToken: value.accessToken,
    refreshToken: value.refreshToken,
    accessExpires: value.accessExpires,
    origin: value.origin,
    subjectId: value.subjectId,
    walletAddress: value.walletAddress,
    chainId: value.chainId,
    tenantId: value.tenantId ?? null,
    organizationId: value.organizationId ?? null,
    expires: value.expires,
    ...(Number.isFinite(value.lastActivityAt) ? { lastActivityAt: value.lastActivityAt } : {}),
    refreshing: null,
  };
}

function load(filePath, encryptionKey) {
  if (!existsSync(filePath)) return { challenges: new Map(), sessions: new Map() };
  try {
    const stat = statSync(filePath);
    if (!stat.isFile() || stat.size > MAX_PERSISTED_BYTES) throw new Error();
    const envelope = JSON.parse(readFileSync(filePath, "utf8"));
    if (!envelope || envelope.version !== PERSISTED_VERSION || typeof envelope.iv !== "string" || typeof envelope.authTag !== "string" || typeof envelope.ciphertext !== "string") throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey, Buffer.from(envelope.iv, "base64"));
    decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]).toString("utf8");
    const data = JSON.parse(plaintext);
    if (!data || !Array.isArray(data.challenges) || !Array.isArray(data.sessions) || data.challenges.length > MAX_CHALLENGES || data.sessions.length > MAX_SESSIONS) throw new Error();
    const challenges = new Map();
    for (const entry of data.challenges) {
      if (!Array.isArray(entry) || !HANDLE_PATTERN.test(entry[0])) throw new Error();
      challenges.set(entry[0], persistedChallenge(entry[1]));
    }
    const sessions = new Map();
    for (const entry of data.sessions) {
      if (!Array.isArray(entry) || !HANDLE_PATTERN.test(entry[0])) throw new Error();
      sessions.set(entry[0], persistedSession(entry[1]));
    }
    return { challenges, sessions };
  } catch {
    throw new Error("WALLET_SESSION_STORAGE_INVALID");
  }
}

function persist(filePath, encryptionKey, challenges, sessions) {
  const data = {
    challenges: [...challenges.entries()].map(([handle, value]) => [handle, {
      handle,
      origin: value.origin,
      walletAddress: value.walletAddress,
      chainId: value.chainId,
      message: value.message,
      expires: value.expires,
    }]),
    sessions: [...sessions.entries()].map(([handle, value]) => [handle, {
      accessToken: value.accessToken,
      refreshToken: value.refreshToken,
      accessExpires: value.accessExpires,
      origin: value.origin,
      subjectId: value.subjectId,
      walletAddress: value.walletAddress,
      chainId: value.chainId,
      tenantId: value.tenantId ?? null,
      organizationId: value.organizationId ?? null,
      expires: value.expires,
      ...(Number.isFinite(value.lastActivityAt) ? { lastActivityAt: value.lastActivityAt } : {}),
    }]),
  };
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()]);
  const envelope = JSON.stringify({
    version: PERSISTED_VERSION,
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  });
  if (Buffer.byteLength(envelope, "utf8") > MAX_PERSISTED_BYTES) throw new Error("WALLET_SESSION_STORAGE_TOO_LARGE");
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
  if (typeof filePath !== "string" || !isAbsolute(filePath) || /[\\/]$/.test(filePath)) throw new Error("WALLET_SESSION_STORAGE_PATH_INVALID");
  try { if (!statSync(dirname(filePath)).isDirectory()) throw new Error(); } catch { throw new Error("WALLET_SESSION_STORAGE_PATH_INVALID"); }
}

function validateKey(encryptionKey) {
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== 32) throw new Error("WALLET_SESSION_STORAGE_KEY_INVALID");
}

function createStore({ challenges = new Map(), sessions = new Map(), persistState = () => {} } = {}) {
  return Object.freeze({
    challenges,
    sessions,
    persist: () => persistState(challenges, sessions),
    // `persist()` writes the whole state, so dropping the handle here is already
    // exact: the removed challenge is simply absent from the next write. The
    // caller persists, as it does for every other mutation.
    revokeChallenge: (handle) => { challenges.delete(handle); },
  });
}

/** Default development store. Restarting the process invalidates all sessions. */
export function createWalletSessionStore() {
  return createStore();
}

/**
 * Optional single-process adapter for a hosted BFF. The file is an encrypted
 * AES-256-GCM envelope with atomic replacement. A multi-instance deployment
 * still needs an encrypted transactional database or shared session service.
 */
export function createEncryptedFileWalletSessionStore({ filePath, encryptionKey } = {}) {
  validatePath(filePath);
  validateKey(encryptionKey);
  const loaded = load(filePath, encryptionKey);
  return createStore({
    ...loaded,
    persistState: (challenges, sessions) => persist(filePath, encryptionKey, challenges, sessions),
  });
}

export { MAX_CHALLENGES, MAX_SESSIONS };
