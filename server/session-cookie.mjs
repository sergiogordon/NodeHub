/**
 * Future server-side session-cookie policy.
 *
 * This module deliberately stores only an opaque session handle. It is not
 * wired into the BFF until the upstream Web3 exchange, refresh, logout, and
 * subject-binding contracts are verified and the cookie design is approved.
 */

export const SESSION_COOKIE_NAME = "__Host-unetwork_session";
export const SESSION_COOKIE_MAX_AGE_SECONDS = 8 * 60 * 60;

const CONTROL_OR_SEPARATOR = /[\u0000-\u001F\u007F;]/;

export class SessionCookieError extends Error {
  constructor(code) {
    super(code);
    this.name = "SessionCookieError";
    this.code = code;
  }
}

function assertOpaqueHandle(value) {
  if (typeof value !== "string" || value.length === 0 || CONTROL_OR_SEPARATOR.test(value)) {
    throw new SessionCookieError("SESSION_COOKIE_VALUE_INVALID");
  }
}

function assertMaxAge(value) {
  if (!Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new SessionCookieError("SESSION_COOKIE_MAX_AGE_INVALID");
  }
}

/**
 * __Host- cookies must be Secure, host-only, and scoped to Path=/.
 * The function intentionally has no Domain option and cannot disable Secure
 * or HttpOnly, preventing a caller from weakening the default policy.
 */
export function serializeSessionCookie(sessionHandle, { maxAgeSeconds = SESSION_COOKIE_MAX_AGE_SECONDS } = {}) {
  assertOpaqueHandle(sessionHandle);
  assertMaxAge(maxAgeSeconds);
  return [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionHandle)}`,
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ].join("; ");
}

export function clearSessionCookie() {
  return [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  ].join("; ");
}

/**
 * Parse only the exact session cookie. Duplicate names or malformed encoded
 * values fail closed instead of allowing ambiguous cookie selection.
 */
export function parseSessionCookie(cookieHeader) {
  if (cookieHeader === undefined || cookieHeader === null || cookieHeader === "") return null;
  if (typeof cookieHeader !== "string") throw new SessionCookieError("SESSION_COOKIE_HEADER_INVALID");

  let found;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    if (found !== undefined) throw new SessionCookieError("SESSION_COOKIE_DUPLICATE");

    const encoded = part.slice(separator + 1).trim();
    let decoded;
    try {
      decoded = decodeURIComponent(encoded);
    } catch {
      throw new SessionCookieError("SESSION_COOKIE_VALUE_INVALID");
    }
    assertOpaqueHandle(decoded);
    found = decoded;
  }

  return found ?? null;
}
