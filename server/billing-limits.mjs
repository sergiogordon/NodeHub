/**
 * The billing webhook lane's shared limits.
 *
 * These live in their own module because more than one layer has to enforce
 * the same number, and two independent literals would drift:
 *
 *   - `BILLING_MAX_BODY_BYTES` is read by the route that buffers the request
 *     (`server/bff.mjs`), by the boundary that guards before verification
 *     (`server/billing-boundary.mjs`), and by the verifier that hashes the body
 *     (`server/stripe-signature.mjs`). One limit, one constant: if the reader
 *     accepted a body the verifier then refused, the endpoint would 400 a
 *     request it had already buffered, and the reverse would let an oversized
 *     body reach HMAC work before anything rejected it.
 *
 *   - `BILLING_MAX_SIGNATURE_CANDIDATES` bounds the per-request work the
 *     verifier does on an unauthenticated endpoint. A caller controls how many
 *     `v1=` entries the signature header carries, and each one costs a hex
 *     decode plus a constant-time compare. Eight is far above the handful a
 *     secret rotation needs, so the cap only ever rejects headers that are
 *     malformed rather than merely unusual.
 */
const BILLING_MAX_BODY_BYTES = 256 * 1024;
const BILLING_MAX_SIGNATURE_CANDIDATES = 8;

export { BILLING_MAX_BODY_BYTES, BILLING_MAX_SIGNATURE_CANDIDATES };
