/**
 * The Next.js front door's document policy (used by proxy.ts only, never by
 * the Worker or Node profiles): the Worker's `contentSecurityPolicy` with the
 * request's nonce, plus the hashes of the few constant inline scripts that sit
 * in a prerendered static shell (where no nonce can exist). Next.js stamps the
 * nonce on every inline script it emits at request time; same-origin chunks
 * still load through `'self'`. `'unsafe-eval'` is added only for `next dev`
 * (React Refresh needs it). There is never an `'unsafe-inline'`.
 */
import { contentSecurityPolicy } from "./static-policy.mjs";

const NONCE_PATTERN = /^[A-Za-z0-9+/_-]{16,128}={0,2}$/;
const HASH_PATTERN = /^'sha256-[A-Za-z0-9+/]{43}='$/;

export function contentSecurityPolicyWithNonce(nonce, { development = false, scriptHashes = [] } = {}) {
  if (typeof nonce !== "string" || !NONCE_PATTERN.test(nonce)) throw new Error("CSP_NONCE_INVALID");
  for (const hash of scriptHashes) if (typeof hash !== "string" || !HASH_PATTERN.test(hash)) throw new Error("CSP_HASH_INVALID");
  return contentSecurityPolicy([`'nonce-${nonce}'`, ...scriptHashes, ...(development ? ["'unsafe-eval'"] : [])]);
}
