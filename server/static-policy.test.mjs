import assert from "node:assert/strict";
import { test } from "node:test";
import { contentSecurityPolicy, WEB_ANALYTICS_CONNECT_SOURCE, WEB_ANALYTICS_SCRIPT_SOURCES } from "./static-policy.mjs";

const WITHOUT_HASHES = "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com/beacon.min.js https://static.cloudflareinsights.com/beacon.min.js/; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://cloudflareinsights.com/cdn-cgi/rum; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; upgrade-insecure-requests";

test("the document policy is exactly these directives", () => {
  assert.equal(contentSecurityPolicy(), WITHOUT_HASHES);
  assert.equal(contentSecurityPolicy([]), WITHOUT_HASHES);
  assert.equal(
    contentSecurityPolicy(["'sha256-abc'", "'sha256-def'"]),
    WITHOUT_HASHES.replace("script-src 'self' ", "script-src 'self' 'sha256-abc' 'sha256-def' "),
  );
});

test("no source is trusted beyond the app's own and the beacon's exact paths", () => {
  const policy = contentSecurityPolicy(["'sha256-abc'"]);
  const remote = [...policy.matchAll(/https?:\/\/[^\s;'"]+/g)].map(match => match[0]);
  assert.deepEqual(remote, [...WEB_ANALYTICS_SCRIPT_SOURCES, WEB_ANALYTICS_CONNECT_SOURCE]);
  // A bare origin would authorise every script on that CDN, which is the thing
  // this policy is written to avoid.
  for (const source of WEB_ANALYTICS_SCRIPT_SOURCES) {
    assert.match(source, /^https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\/?$/);
  }
  assert.equal(policy.includes("*"), false);
  assert.equal(policy.includes("'unsafe-eval'"), false);
  assert.equal(policy.includes("http://"), false);
  assert.match(policy, /object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; upgrade-insecure-requests$/);
});
