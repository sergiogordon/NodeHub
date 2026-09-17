/**
 * Stripe webhook signature verification.
 *
 * This is the `verifySignature` the billing boundary expects
 * (`server/billing-boundary.mjs`). It exists as its own module because
 * signature verification is a security boundary, not a routing detail:
 *
 *   1. The signed payload is `${t}.${rawBody}` exactly as Stripe sent it. The
 *      raw bytes matter, so the route must hand over the unparsed body; a
 *      re-serialized JSON object would produce a different MAC.
 *   2. The MAC is HMAC-SHA256 over that string with the endpoint secret as the
 *      key, and `v1` is the hex digest. A header may carry several `v1` values
 *      during secret rotation, so any match is accepted — but only up to a cap
 *      this server chose, so an unauthenticated caller cannot decide how much
 *      comparing work a request costs.
 *   3. The timestamp is checked against a tolerance window so a captured
 *      request cannot be replayed later even though its MAC stays valid.
 *
 * Every failure mode collapses to one error code. Telling a caller whether the
 * timestamp or the digest failed would help an attacker shape the next attempt
 * and tells a legitimate caller nothing they can act on.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { BILLING_MAX_BODY_BYTES, BILLING_MAX_SIGNATURE_CANDIDATES } from "./billing-limits.mjs";

const DEFAULT_TOLERANCE_SECONDS = 300;
const HEX_DIGEST = /^[0-9a-f]{64}$/;

export class StripeSignatureError extends Error {
  constructor(code = "BILLING_SIGNATURE_INVALID") {
    super(code);
    this.name = "StripeSignatureError";
    this.code = code;
  }
}

function invalid() {
  return new StripeSignatureError();
}

/**
 * Split `t=...,v1=...,v1=...` into its timestamp and every v1 signature.
 * Unknown keys (Stripe's `v0` test pairs, future versions) are ignored rather
 * than rejected, which is what keeps this working across API changes.
 */
function parseHeader(header) {
  if (typeof header !== "string" || header.length === 0 || header.length > 4096) throw invalid();
  let timestamp = null;
  const signatures = [];
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator < 0) throw invalid();
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === "t") {
      // A second timestamp is ambiguous: which one the sender meant is
      // unknowable, so the request is rejected instead of guessed at.
      if (timestamp !== null) throw invalid();
      timestamp = value;
    } else if (key === "v1") {
      // Rejecting past the cap rather than ignoring the surplus: silently
      // dropping entries would accept a header this server does not fully
      // honor, and the ambiguity of "which eight did you mean" is the same
      // reason a second `t=` is fatal. The work is discarded before the extra
      // value is even decoded.
      if (signatures.length === BILLING_MAX_SIGNATURE_CANDIDATES) throw invalid();
      signatures.push(value);
    }
  }
  if (timestamp === null || signatures.length === 0) throw invalid();
  if (!/^\d{1,12}$/.test(timestamp)) throw invalid();
  // Both forms are returned: the number for the tolerance comparison and the
  // exact string for the MAC, because the signature covers the bytes the sender
  // wrote and a non-canonical timestamp would otherwise be re-serialized and
  // fail to verify.
  return { timestamp: Number(timestamp), timestampText: timestamp, signatures };
}

function expectedSignature(secret, timestampText, rawBody) {
  return createHmac("sha256", secret).update(`${timestampText}.${rawBody}`, "utf8").digest("hex");
}

function digestMatches(expectedHex, candidate) {
  if (!HEX_DIGEST.test(candidate)) return false;
  const expected = Buffer.from(expectedHex, "hex");
  const provided = Buffer.from(candidate, "hex");
  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}

/**
 * Verify a Stripe signature header and return the parsed event.
 *
 * The body is parsed only after the MAC matches, so malformed JSON from an
 * unsigned caller is never an error path this module has to reason about.
 */
export function verifyStripeSignature(rawBody, signatureHeader, secret, { now = Date.now, toleranceSeconds = DEFAULT_TOLERANCE_SECONDS } = {}) {
  if (typeof secret !== "string" || secret.length === 0) throw new StripeSignatureError("BILLING_SIGNATURE_VERIFIER_NOT_CONFIGURED");
  if (typeof rawBody !== "string" || rawBody.length === 0) throw invalid();
  if (Buffer.byteLength(rawBody, "utf8") > BILLING_MAX_BODY_BYTES) throw invalid();
  if (!Number.isFinite(toleranceSeconds) || toleranceSeconds <= 0) throw new Error("BILLING_SIGNATURE_TOLERANCE_INVALID");
  const { timestamp, timestampText, signatures } = parseHeader(signatureHeader);

  const currentSeconds = Math.floor(now() / 1000);
  if (!Number.isFinite(currentSeconds)) throw invalid();
  if (Math.abs(currentSeconds - timestamp) > toleranceSeconds) throw invalid();

  const expected = expectedSignature(secret, timestampText, rawBody);
  // Every candidate is compared, with no early exit, so the work does not
  // depend on which position matched.
  let matched = false;
  for (const candidate of signatures) if (digestMatches(expected, candidate)) matched = true;
  if (!matched) throw invalid();

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    throw invalid();
  }
  if (!event || typeof event !== "object" || Array.isArray(event)) throw invalid();
  return event;
}

/**
 * The shape the billing boundary consumes: `(rawBody, signatureHeader)`.
 */
export function createStripeSignatureVerifier({ secret, now = Date.now, toleranceSeconds = DEFAULT_TOLERANCE_SECONDS } = {}) {
  // Same typed error as `verifyStripeSignature`, so a caller can branch on one
  // code whether the secret was missing at wiring time or at request time.
  if (typeof secret !== "string" || secret.length === 0) throw new StripeSignatureError("BILLING_SIGNATURE_VERIFIER_NOT_CONFIGURED");
  return async function verify(rawBody, signatureHeader) {
    return verifyStripeSignature(rawBody, signatureHeader, secret, { now, toleranceSeconds });
  };
}

// `MAX_BODY_BYTES` keeps its published name for existing importers; the value
// now comes from the shared billing limit so the route, the boundary, and this
// verifier cannot drift apart.
export { DEFAULT_TOLERANCE_SECONDS, BILLING_MAX_BODY_BYTES as MAX_BODY_BYTES };
