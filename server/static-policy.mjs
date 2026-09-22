/**
 * The document policy both runtime profiles send.
 *
 * It lives in one module because the Node profile and the Worker profile must
 * agree on it, and two copies of a security header is how they stop agreeing.
 *
 * The two Cloudflare Insights origins are deliberate. The `unetworknodes.io`
 * zone has Web Analytics on, and its automatic setup injects the beacon script
 * into every HTML document at the edge — after this Worker has already
 * answered. A `script-src` that did not name that script would leave the
 * browser to refuse it on every page load, so the zone would keep injecting a
 * script the app would never run. Naming the one script and the one endpoint it
 * posts to is the narrow form of that allowance: every other injected script is
 * still refused, which is the property the hashes and `'self'` exist to keep.
 */

export const WEB_ANALYTICS_SCRIPT_SOURCES = Object.freeze([
  // The unversioned path the beacon documents, and the versioned path the edge
  // actually injects (`/beacon.min.js/v31edd6d…`). CSP matches a path exactly
  // unless it ends in `/`, in which case it is a prefix, so the pair covers
  // both spellings without authorising the rest of the CDN origin.
  "https://static.cloudflareinsights.com/beacon.min.js",
  "https://static.cloudflareinsights.com/beacon.min.js/",
]);
export const WEB_ANALYTICS_CONNECT_SOURCE = "https://cloudflareinsights.com/cdn-cgi/rum";

export function contentSecurityPolicy(scriptHashes = []) {
  const scripts = ["'self'", ...scriptHashes, ...WEB_ANALYTICS_SCRIPT_SOURCES].join(" ");
  return [
    "default-src 'self'",
    `script-src ${scripts}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    `connect-src 'self' ${WEB_ANALYTICS_CONNECT_SOURCE}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "upgrade-insecure-requests",
  ].join("; ");
}
