import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { MAX_BODY_BYTES, StripeSignatureError, createStripeSignatureVerifier, verifyStripeSignature } from "./stripe-signature.mjs";
import { BILLING_MAX_BODY_BYTES, BILLING_MAX_SIGNATURE_CANDIDATES } from "./billing-limits.mjs";

const SECRET = "whsec_test_0123456789abcdef";
const NOW = 1_800_000_000_000;
const BODY = JSON.stringify({ id: "evt_1", type: "customer.subscription.updated", data: { object: {} } });

function sign(body, secret = SECRET, timestamp = Math.floor(NOW / 1000)) {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex");
  return { header: `t=${timestamp},v1=${digest}`, digest };
}

test("a correctly signed body is accepted and parsed", () => {
  const { header } = sign(BODY);
  const event = verifyStripeSignature(BODY, header, SECRET, { now: () => NOW });
  assert.equal(event.id, "evt_1");
});

test("a tampered body is rejected even though the header is well formed", () => {
  const { header } = sign(BODY);
  const tampered = BODY.replace("evt_1", "evt_2");
  assert.throws(() => verifyStripeSignature(tampered, header, SECRET, { now: () => NOW }), StripeSignatureError);
});

test("the wrong secret is rejected", () => {
  const { header } = sign(BODY, "whsec_other");
  assert.throws(() => verifyStripeSignature(BODY, header, SECRET, { now: () => NOW }), StripeSignatureError);
});

test("a stale timestamp is rejected so a captured request cannot be replayed", () => {
  const stale = Math.floor(NOW / 1000) - 3600;
  const { header } = sign(BODY, SECRET, stale);
  assert.throws(() => verifyStripeSignature(BODY, header, SECRET, { now: () => NOW }), StripeSignatureError);
});

test("a future timestamp beyond tolerance is also rejected", () => {
  const future = Math.floor(NOW / 1000) + 3600;
  const { header } = sign(BODY, SECRET, future);
  assert.throws(() => verifyStripeSignature(BODY, header, SECRET, { now: () => NOW }), StripeSignatureError);
});

test("rotation is supported: any v1 value may match", () => {
  const timestamp = Math.floor(NOW / 1000);
  const { digest } = sign(BODY, SECRET, timestamp);
  const header = `t=${timestamp},v1=${"0".repeat(64)},v1=${digest}`;
  assert.equal(verifyStripeSignature(BODY, header, SECRET, { now: () => NOW }).id, "evt_1");
});

test("unknown scheme keys are ignored rather than fatal", () => {
  const timestamp = Math.floor(NOW / 1000);
  const { digest } = sign(BODY, SECRET, timestamp);
  const header = `t=${timestamp},v0=deadbeef,v1=${digest}`;
  assert.equal(verifyStripeSignature(BODY, header, SECRET, { now: () => NOW }).id, "evt_1");
});

test("a non-canonical timestamp is verified against the bytes that were signed", () => {
  // The MAC covers the header's own text, so `01780000000` must be hashed as
  // written rather than normalized to `1780000000`.
  const raw = `0${Math.floor(NOW / 1000)}`;
  const digest = createHmac("sha256", SECRET).update(`${raw}.${BODY}`, "utf8").digest("hex");
  assert.equal(verifyStripeSignature(BODY, `t=${raw},v1=${digest}`, SECRET, { now: () => NOW }).id, "evt_1");
  // ...and the normalized spelling is not accepted for the same signature.
  assert.throws(() => verifyStripeSignature(BODY, `t=${Math.floor(NOW / 1000)},v1=${digest}`, SECRET, { now: () => NOW }), StripeSignatureError);
});

test("malformed headers are rejected", () => {
  for (const header of ["", "v1=abc", "t=123", "t=abc,v1=" + "0".repeat(64), "t=123,v1=nothex", "t=123,t=456,v1=" + "0".repeat(64), "nonsense"]) {
    assert.throws(() => verifyStripeSignature(BODY, header, SECRET, { now: () => NOW }), StripeSignatureError, `header: ${header}`);
  }
});

test("a header at the v1 candidate cap still verifies", () => {
  const timestamp = Math.floor(NOW / 1000);
  const { digest } = sign(BODY, SECRET, timestamp);
  const decoys = Array.from({ length: BILLING_MAX_SIGNATURE_CANDIDATES - 1 }, () => `v1=${"a".repeat(64)}`);
  const header = `t=${timestamp},${decoys.join(",")},v1=${digest}`;
  assert.equal(verifyStripeSignature(BODY, header, SECRET, { now: () => NOW }).id, "evt_1");
});

test("a header past the v1 candidate cap is rejected as malformed", () => {
  const timestamp = Math.floor(NOW / 1000);
  const { digest } = sign(BODY, SECRET, timestamp);
  const decoys = Array.from({ length: BILLING_MAX_SIGNATURE_CANDIDATES }, () => `v1=${"a".repeat(64)}`);

  // The matching signature is last, so a cap that quietly ignored the surplus
  // would still accept this header. It must not.
  assert.throws(
    () => verifyStripeSignature(BODY, `t=${timestamp},${decoys.join(",")},v1=${digest}`, SECRET, { now: () => NOW }),
    StripeSignatureError,
  );

  // ...and the surplus is fatal wherever it appears, not just when it precedes
  // a valid candidate. Nothing about the signature changed between these two
  // calls; only the attacker-controlled header length did.
  assert.throws(
    () => verifyStripeSignature(BODY, `t=${timestamp},v1=${digest},${decoys.join(",")}`, SECRET, { now: () => NOW }),
    StripeSignatureError,
  );
});

test("signed but invalid JSON is rejected instead of surfacing a parse error", () => {
  const body = "{not json";
  const { header } = sign(body);
  assert.throws(() => verifyStripeSignature(body, header, SECRET, { now: () => NOW }), StripeSignatureError);
});

test("an unconfigured secret is reported as configuration, not as a bad signature", () => {
  assert.throws(() => verifyStripeSignature(BODY, "t=1,v1=x", "", { now: () => NOW }), { code: "BILLING_SIGNATURE_VERIFIER_NOT_CONFIGURED" });
  assert.throws(() => createStripeSignatureVerifier({ secret: "" }), { code: "BILLING_SIGNATURE_VERIFIER_NOT_CONFIGURED" });
});

test("the boundary-facing verifier is async and returns the parsed event", async () => {
  const { header } = sign(BODY);
  const verify = createStripeSignatureVerifier({ secret: SECRET, now: () => NOW });
  assert.equal((await verify(BODY, header)).id, "evt_1");
  await assert.rejects(() => verify(BODY, `t=${Math.floor(NOW / 1000)},v1=${"0".repeat(64)}`), StripeSignatureError);
});

/**
 * A signed body of exactly `bytes`, padded with a field the event shape
 * tolerates, so acceptance depends only on the byte cap and not on the payload
 * failing some later check.
 */
function paddedEvent(bytes) {
  const skeleton = '{"id":"evt_1","pad":""}';
  return `{"id":"evt_1","pad":"${"x".repeat(bytes - Buffer.byteLength(skeleton))}"}`;
}

test("the body cap is the one shared billing limit, enforced on both sides of the byte", () => {
  // The published name must keep resolving to the shared constant: if these
  // diverged, the route's read cap and the verifier's cap would disagree.
  assert.equal(MAX_BODY_BYTES, BILLING_MAX_BODY_BYTES);

  const atCap = paddedEvent(BILLING_MAX_BODY_BYTES);
  assert.equal(Buffer.byteLength(atCap, "utf8"), BILLING_MAX_BODY_BYTES);
  const { header } = sign(atCap);
  assert.equal(verifyStripeSignature(atCap, header, SECRET, { now: () => NOW }).id, "evt_1");

  const overCap = paddedEvent(BILLING_MAX_BODY_BYTES + 1);
  const overHeader = sign(overCap).header;
  assert.throws(() => verifyStripeSignature(overCap, overHeader, SECRET, { now: () => NOW }), StripeSignatureError);
});
