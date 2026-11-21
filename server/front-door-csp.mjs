/**
 * The Next.js front door's document policy (used by proxy.ts only, never by
 * the Worker or Node profiles): the Worker's `contentSecurityPolicy` with the
 * request's nonce in place of hashes. Next.js stamps that nonce on its inline
 * bootstrap scripts; same-origin chunks still load through `'self'`.
 * `'unsafe-eval'` is added only for `next dev` (React Refresh needs it).
 */
import { contentSecurityPolicy } from "./static-policy.mjs";

const NONCE_PATTERN = /^[A-Za-z0-9+/_-]{16,128}={0,2}$/;

export function contentSecurityPolicyWithNonce(nonce, { development = false } = {}) {
  if (typeof nonce !== "string" || !NONCE_PATTERN.test(nonce)) throw new Error("CSP_NONCE_INVALID");
  return contentSecurityPolicy([`'nonce-${nonce}'`, ...(development ? ["'unsafe-eval'"] : [])]);
}
