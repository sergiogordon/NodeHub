import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";

const MAX_SKEW_MS = 300_000;
export const GROK_TIMESTAMP_HEADER = "x-grok-timestamp";
export const GROK_SIGNATURE_HEADER = "x-grok-signature";
const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;

export function parseGrokBotSecret(envValue) {
  if (typeof envValue !== "string" || envValue.length < 32) return null;
  return envValue;
}

export function grokBotSignaturePayload({ timestamp, method, path, rawBody }) {
  return `${timestamp}.${method.toUpperCase()}.${path}.${rawBody}`;
}

export function signGrokBotRequest({ secret, timestamp, method, path, rawBody }) {
  return createHmac("sha256", secret).update(grokBotSignaturePayload({ timestamp, method, path, rawBody })).digest("hex");
}

export function verifyGrokBotRequest({ secret, timestampHeader, signatureHeader, method, path, rawBody, now = Date.now }) {
  if (!secret) throw new ProviderError("ULO_REPLY_GROK_AUTH_DISABLED", 503);
  const timestamp = Number(timestampHeader);
  // Equality is expired. A signature exactly one window old would otherwise
  // verify and then fail the replay claim closed, because its expiry is `now`.
  if (!Number.isSafeInteger(timestamp) || Math.abs(now() - timestamp) >= MAX_SKEW_MS) throw new ProviderError("ULO_REPLY_GROK_AUTH_EXPIRED", 401);
  const provided = typeof signatureHeader === "string" ? signatureHeader.trim() : "";
  if (!/^[a-f0-9]{64}$/i.test(provided)) throw new ProviderError("ULO_REPLY_GROK_AUTH_INVALID", 401);
  const expected = signGrokBotRequest({ secret, timestamp, method, path, rawBody });
  const left = Buffer.from(expected, "hex");
  const right = Buffer.from(provided, "hex");
  if (left.length !== right.length || !timingSafeEqual(left, right)) throw new ProviderError("ULO_REPLY_GROK_AUTH_INVALID", 401);
  return Object.freeze({
    signatureHash: createHash("sha256").update(expected, "utf8").digest("hex"),
    expiresAt: timestamp + MAX_SKEW_MS,
  });
}

export function assertGrokTenantId(value) {
  if (typeof value !== "string" || !ACCOUNT_ID.test(value)) throw new ProviderError("ULO_REPLY_TENANT_INVALID", 400);
  return value;
}
