import { createHash, randomBytes } from "node:crypto";
import { recoverMessageAddress } from "viem";

/**
 * A deliberately isolated local-only wallet sign-in broker.
 *
 * This is not the Unetwork authentication adapter. It exists so the local
 * dashboard can exercise wallet-provider signing, SIWE message validation,
 * one-time nonces, signature recovery, and opaque sessions without sending a
 * localhost message to the production Unetwork origin.
 */

export const LOCAL_AUTH_COOKIE_NAME = "uno_local_session";
export const LOCAL_AUTH_SESSION_MAX_AGE_SECONDS = 60 * 60;
export const LOCAL_AUTH_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const LOCAL_AUTH_CLOCK_SKEW_MS = 60 * 1000;

const ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;
const NONCE_PATTERN = /^[A-Za-z0-9]{32}$/;
const SIGNATURE_PATTERN = /^0x[a-fA-F0-9]{128,132}$/;
const SESSION_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const MAX_CHALLENGES = 256;
const MAX_SESSIONS = 256;
const LOCAL_STATEMENT = "Sign in to the local NodeHub dashboard test environment.";

export class LocalAuthError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.name = "LocalAuthError";
    this.code = code;
    this.status = status;
  }
}

function assertObject(value, code) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new LocalAuthError(code);
  }
  return value;
}

export function normalizeLocalWalletAddress(address) {
  if (typeof address !== "string" || !ADDRESS_PATTERN.test(address)) {
    throw new LocalAuthError("LOCAL_AUTH_ADDRESS_INVALID");
  }
  return address.toLowerCase();
}

function normalizeChainId(chainId) {
  if (!Number.isSafeInteger(chainId) || chainId < 1) {
    throw new LocalAuthError("LOCAL_AUTH_CHAIN_ID_INVALID");
  }
  return chainId;
}

function normalizeAllowedOrigins(origins) {
  if (!Array.isArray(origins) || origins.length === 0) {
    throw new LocalAuthError("LOCAL_AUTH_ORIGIN_ALLOWLIST_INVALID", 500);
  }
  return Object.freeze([...new Set(origins)]);
}

function assertAllowedOrigin(origin, allowedOrigins) {
  if (typeof origin !== "string" || !allowedOrigins.includes(origin)) {
    throw new LocalAuthError("LOCAL_AUTH_ORIGIN_NOT_ALLOWED", 403);
  }

  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    throw new LocalAuthError("LOCAL_AUTH_ORIGIN_INVALID", 400);
  }

  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new LocalAuthError("LOCAL_AUTH_ORIGIN_INVALID", 400);
  }

  return parsed;
}

function assertText(value, code, maxLength, { allowNewlines = false } = {}) {
  const controlCharacters = allowNewlines ? /[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F]/ : /[\u0000-\u001F\u007F]/;
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength || controlCharacters.test(value)) {
    throw new LocalAuthError(code);
  }
  return value;
}

function makeNonce(randomBytesImpl) {
  const nonce = randomBytesImpl(16).toString("hex");
  if (!NONCE_PATTERN.test(nonce)) throw new LocalAuthError("LOCAL_AUTH_NONCE_GENERATION_FAILED", 500);
  return nonce;
}

function makeSessionHandle(randomBytesImpl) {
  const handle = randomBytesImpl(32).toString("base64url");
  if (!SESSION_PATTERN.test(handle)) throw new LocalAuthError("LOCAL_AUTH_SESSION_GENERATION_FAILED", 500);
  return handle;
}

function subjectIdForAddress(address) {
  return createHash("sha256").update(address).digest("hex");
}

function timestampFor(value) {
  return new Date(value).toISOString();
}

export function buildLocalSiweMessage({ origin, address, chainId, nonce, issuedAt, expirationTime }) {
  const parsedOrigin = new URL(origin);
  return [
    `${parsedOrigin.host} wants you to sign in with your Ethereum account:`,
    address,
    "",
    LOCAL_STATEMENT,
    "",
    `URI: ${parsedOrigin.origin}`,
    "Version: 1",
    `Chain ID: ${chainId}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt}`,
    `Expiration Time: ${expirationTime}`,
  ].join("\n");
}

function parseLocalSiweMessage(message) {
  assertText(message, "LOCAL_AUTH_MESSAGE_INVALID", 4096, { allowNewlines: true });
  const lines = message.split("\n");
  if (lines.length !== 11 || lines[2] !== "" || lines[4] !== "" || lines[3] !== LOCAL_STATEMENT) {
    throw new LocalAuthError("LOCAL_AUTH_MESSAGE_INVALID");
  }

  const domainSuffix = " wants you to sign in with your Ethereum account:";
  if (!lines[0].endsWith(domainSuffix)) throw new LocalAuthError("LOCAL_AUTH_MESSAGE_INVALID");
  const domain = lines[0].slice(0, -domainSuffix.length);
  if (domain.length === 0 || domain.includes(" ")) throw new LocalAuthError("LOCAL_AUTH_MESSAGE_INVALID");

  if (!lines[5].startsWith("URI: ") || !lines[6].startsWith("Version: ") || !lines[7].startsWith("Chain ID: ") || !lines[8].startsWith("Nonce: ") || !lines[9].startsWith("Issued At: ") || !lines[10].startsWith("Expiration Time: ")) {
    throw new LocalAuthError("LOCAL_AUTH_MESSAGE_INVALID");
  }

  const address = normalizeLocalWalletAddress(lines[1]);
  const version = lines[6].slice("Version: ".length);
  const chainIdText = lines[7].slice("Chain ID: ".length);
  const nonce = lines[8].slice("Nonce: ".length);
  const issuedAt = lines[9].slice("Issued At: ".length);
  const expirationTime = lines[10].slice("Expiration Time: ".length);
  const chainId = Number(chainIdText);

  if (version !== "1" || !NONCE_PATTERN.test(nonce) || !Number.isSafeInteger(chainId) || chainId < 1) {
    throw new LocalAuthError("LOCAL_AUTH_MESSAGE_INVALID");
  }

  const issuedAtMs = Date.parse(issuedAt);
  const expirationTimeMs = Date.parse(expirationTime);
  if (!Number.isFinite(issuedAtMs) || !Number.isFinite(expirationTimeMs) || expirationTimeMs <= issuedAtMs) {
    throw new LocalAuthError("LOCAL_AUTH_MESSAGE_INVALID");
  }

  return {
    domain,
    uri: lines[5].slice("URI: ".length),
    version,
    address,
    chainId,
    nonce,
    issuedAt: timestampFor(issuedAtMs),
    expirationTime: timestampFor(expirationTimeMs),
    issuedAtMs,
    expirationTimeMs,
  };
}

function parseLocalSessionCookie(cookieHeader) {
  if (cookieHeader === undefined || cookieHeader === null || cookieHeader === "") return null;
  if (typeof cookieHeader !== "string") throw new LocalAuthError("LOCAL_AUTH_COOKIE_INVALID", 401);

  let found;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    if (name !== LOCAL_AUTH_COOKIE_NAME) continue;
    if (found !== undefined) throw new LocalAuthError("LOCAL_AUTH_COOKIE_DUPLICATE", 401);

    let value;
    try {
      value = decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      throw new LocalAuthError("LOCAL_AUTH_COOKIE_INVALID", 401);
    }
    if (!SESSION_PATTERN.test(value)) throw new LocalAuthError("LOCAL_AUTH_COOKIE_INVALID", 401);
    found = value;
  }

  return found ?? null;
}

function serializeLocalSessionCookie(handle, { secure, maxAgeSeconds = LOCAL_AUTH_SESSION_MAX_AGE_SECONDS } = {}) {
  if (!SESSION_PATTERN.test(handle)) throw new LocalAuthError("LOCAL_AUTH_SESSION_INVALID", 500);
  if (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 1) throw new LocalAuthError("LOCAL_AUTH_MAX_AGE_INVALID", 500);
  return [
    `${LOCAL_AUTH_COOKIE_NAME}=${encodeURIComponent(handle)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

function clearLocalSessionCookie({ secure } = {}) {
  return [
    `${LOCAL_AUTH_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

function publicSession(session) {
  return {
    authenticated: Boolean(session),
    chainId: session?.chainId ?? null,
    expiresAt: session?.expiresAt ?? null,
    subjectBound: Boolean(session),
  };
}

export function createLocalAuthBroker({ allowedOrigins, now = () => Date.now(), randomBytesImpl = randomBytes } = {}) {
  const origins = normalizeAllowedOrigins(allowedOrigins);
  const challenges = new Map();
  const sessions = new Map();

  function purgeExpired(currentTime) {
    for (const [nonce, challenge] of challenges) {
      if (challenge.expirationTimeMs + LOCAL_AUTH_CLOCK_SKEW_MS < currentTime) challenges.delete(nonce);
    }
    for (const [handle, session] of sessions) {
      if (session.expiresAtMs <= currentTime) sessions.delete(handle);
    }
  }

  function originContext(origin) {
    return assertAllowedOrigin(origin, origins);
  }

  function challenge({ origin, address, chainId }) {
    const parsedOrigin = originContext(origin);
    const normalizedAddress = normalizeLocalWalletAddress(address);
    const normalizedChainId = normalizeChainId(chainId);
    const currentTime = now();
    purgeExpired(currentTime);
    if (challenges.size >= MAX_CHALLENGES) throw new LocalAuthError("LOCAL_AUTH_CHALLENGE_CAPACITY", 429);

    const nonce = makeNonce(randomBytesImpl);
    const issuedAt = new Date(currentTime).toISOString();
    const expirationTime = new Date(currentTime + LOCAL_AUTH_CHALLENGE_TTL_MS).toISOString();
    const message = buildLocalSiweMessage({
      origin: parsedOrigin.origin,
      address: normalizedAddress,
      chainId: normalizedChainId,
      nonce,
      issuedAt,
      expirationTime,
    });
    challenges.set(nonce, {
      address: normalizedAddress,
      chainId: normalizedChainId,
      message,
      issuedAt,
      expirationTime,
      issuedAtMs: currentTime,
      expirationTimeMs: currentTime + LOCAL_AUTH_CHALLENGE_TTL_MS,
      used: false,
    });

    return { version: 1, domain: parsedOrigin.host, uri: parsedOrigin.origin, chainId: normalizedChainId, nonce, issuedAt, expirationTime, message };
  }

  async function verify({ origin, message, signature }) {
    const parsedOrigin = originContext(origin);
    assertText(message, "LOCAL_AUTH_MESSAGE_INVALID", 4096, { allowNewlines: true });
    if (typeof signature !== "string" || !SIGNATURE_PATTERN.test(signature)) {
      throw new LocalAuthError("LOCAL_AUTH_SIGNATURE_INVALID");
    }

    const parsedMessage = parseLocalSiweMessage(message);
    if (parsedMessage.domain !== parsedOrigin.host || parsedMessage.uri !== parsedOrigin.origin) {
      throw new LocalAuthError("LOCAL_AUTH_DOMAIN_URI_MISMATCH");
    }

    const currentTime = now();
    purgeExpired(currentTime);
    const challengeRecord = challenges.get(parsedMessage.nonce);
    if (!challengeRecord) throw new LocalAuthError("LOCAL_AUTH_NONCE_INVALID");
    if (challengeRecord.used) throw new LocalAuthError("LOCAL_AUTH_NONCE_USED");
    if (challengeRecord.message !== message || challengeRecord.address !== parsedMessage.address || challengeRecord.chainId !== parsedMessage.chainId) {
      throw new LocalAuthError("LOCAL_AUTH_CHALLENGE_MISMATCH");
    }
    if (parsedMessage.issuedAt !== challengeRecord.issuedAt || parsedMessage.expirationTime !== challengeRecord.expirationTime) {
      throw new LocalAuthError("LOCAL_AUTH_TIMESTAMP_MISMATCH");
    }
    if (parsedMessage.issuedAtMs > currentTime + LOCAL_AUTH_CLOCK_SKEW_MS || parsedMessage.expirationTimeMs <= currentTime) {
      challengeRecord.used = true;
      throw new LocalAuthError("LOCAL_AUTH_MESSAGE_EXPIRED");
    }

    // Claim the nonce before the asynchronous recovery step so concurrent
    // verification requests cannot consume the same challenge twice.
    challengeRecord.used = true;
    let recoveredAddress;
    try {
      recoveredAddress = await recoverMessageAddress({ message, signature });
    } catch {
      throw new LocalAuthError("LOCAL_AUTH_SIGNATURE_INVALID");
    }
    if (normalizeLocalWalletAddress(recoveredAddress) !== challengeRecord.address) {
      throw new LocalAuthError("LOCAL_AUTH_SUBJECT_MISMATCH");
    }

    if (sessions.size >= MAX_SESSIONS) {
      purgeExpired(currentTime);
      if (sessions.size >= MAX_SESSIONS) throw new LocalAuthError("LOCAL_AUTH_SESSION_CAPACITY", 429);
    }
    const handle = makeSessionHandle(randomBytesImpl);
    const expiresAtMs = currentTime + LOCAL_AUTH_SESSION_MAX_AGE_SECONDS * 1000;
    const session = {
      subjectId: subjectIdForAddress(challengeRecord.address),
      address: challengeRecord.address,
      chainId: challengeRecord.chainId,
      createdAt: new Date(currentTime).toISOString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresAtMs,
    };
    sessions.set(handle, session);

    return {
      ...publicSession(session),
      setCookie: serializeLocalSessionCookie(handle, { secure: parsedOrigin.protocol === "https:" }),
    };
  }

  function session({ origin, cookieHeader }) {
    if (origin !== undefined) originContext(origin);
    const currentTime = now();
    purgeExpired(currentTime);
    const handle = parseLocalSessionCookie(cookieHeader);
    if (!handle) return publicSession(null);
    const stored = sessions.get(handle);
    if (!stored) throw new LocalAuthError("LOCAL_AUTH_SESSION_NOT_FOUND", 401);
    return publicSession(stored);
  }

  function logout({ origin, cookieHeader }) {
    const parsedOrigin = originContext(origin);
    const handle = parseLocalSessionCookie(cookieHeader);
    if (handle) sessions.delete(handle);
    return { loggedOut: true, clearCookie: clearLocalSessionCookie({ secure: parsedOrigin.protocol === "https:" }) };
  }

  return Object.freeze({ challenge, verify, session, logout });
}
