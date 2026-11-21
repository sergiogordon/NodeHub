import assert from "node:assert/strict";
import test from "node:test";
import { signGrokBotRequest, verifyGrokBotRequest } from "./ulo-reply-hmac.mjs";

const PRIMARY = "p".repeat(40);
const NEXT = "n".repeat(40);
const OTHER = "o".repeat(40);
const NOW = 1_800_000_000_000;
const request = { method: "POST", path: "/api/automation/grok-licenses/revoke/dry-run", rawBody: "{\"a\":1}" };

function signed(secret, overrides = {}) {
  const timestamp = overrides.timestamp ?? NOW;
  return {
    ...request,
    timestampHeader: String(timestamp),
    signatureHeader: signGrokBotRequest({ secret, timestamp, ...request }),
    now: () => NOW,
  };
}

function code(fn) {
  try { fn(); } catch (error) { return error.code; }
  return "OK";
}

test("a primary-signed request verifies with or without a next secret", () => {
  assert.equal(code(() => verifyGrokBotRequest({ secret: PRIMARY, ...signed(PRIMARY) })), "OK");
  assert.equal(code(() => verifyGrokBotRequest({ secret: PRIMARY, nextSecret: NEXT, ...signed(PRIMARY) })), "OK");
});

test("a next-signed request verifies only while the next secret is configured", () => {
  assert.equal(code(() => verifyGrokBotRequest({ secret: PRIMARY, nextSecret: NEXT, ...signed(NEXT) })), "OK");
  assert.equal(code(() => verifyGrokBotRequest({ secret: PRIMARY, ...signed(NEXT) })), "ULO_REPLY_GROK_AUTH_INVALID");
});

test("a signature from any other secret is refused during the overlap", () => {
  assert.equal(code(() => verifyGrokBotRequest({ secret: PRIMARY, nextSecret: NEXT, ...signed(OTHER) })), "ULO_REPLY_GROK_AUTH_INVALID");
});

test("the next secret alone never enables verification", () => {
  assert.equal(code(() => verifyGrokBotRequest({ secret: null, nextSecret: NEXT, ...signed(NEXT) })), "ULO_REPLY_GROK_AUTH_DISABLED");
});

test("expiry still applies to next-signed requests", () => {
  const stale = signed(NEXT, { timestamp: NOW - 300_000 });
  assert.equal(code(() => verifyGrokBotRequest({ secret: PRIMARY, nextSecret: NEXT, ...stale })), "ULO_REPLY_GROK_AUTH_EXPIRED");
});

test("the replay hash identifies the signature that matched, so one request cannot be claimed twice under two secrets", () => {
  const viaPrimary = verifyGrokBotRequest({ secret: PRIMARY, nextSecret: NEXT, ...signed(PRIMARY) });
  const viaNext = verifyGrokBotRequest({ secret: PRIMARY, nextSecret: NEXT, ...signed(NEXT) });
  const primaryOnly = verifyGrokBotRequest({ secret: PRIMARY, ...signed(PRIMARY) });
  assert.equal(viaPrimary.signatureHash, primaryOnly.signatureHash);
  assert.notEqual(viaPrimary.signatureHash, viaNext.signatureHash);
});

test("a next secret equal to the primary behaves like no overlap", () => {
  assert.equal(code(() => verifyGrokBotRequest({ secret: PRIMARY, nextSecret: PRIMARY, ...signed(PRIMARY) })), "OK");
  assert.equal(code(() => verifyGrokBotRequest({ secret: PRIMARY, nextSecret: PRIMARY, ...signed(NEXT) })), "ULO_REPLY_GROK_AUTH_INVALID");
});
