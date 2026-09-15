import assert from "node:assert/strict";
import { test } from "node:test";
import { contentSecurityPolicy, WEB_ANALYTICS_CONNECT_ORIGIN, WEB_ANALYTICS_SCRIPT_ORIGIN } from "./static-policy.mjs";

const WITHOUT_HASHES = "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://cloudflareinsights.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

test("the document policy is exactly these directives", () => {
  assert.equal(contentSecurityPolicy(), WITHOUT_HASHES);
  assert.equal(contentSecurityPolicy([]), WITHOUT_HASHES);
  assert.equal(
    contentSecurityPolicy(["'sha256-abc'", "'sha256-def'"]),
    WITHOUT_HASHES.replace("script-src 'self' ", "script-src 'self' 'sha256-abc' 'sha256-def' "),
  );
});

test("no origin is trusted beyond the app's own and the two Web Analytics ones", () => {
  const policy = contentSecurityPolicy(["'sha256-abc'"]);
  const remote = [...policy.matchAll(/https?:\/\/[^\s;'"]+/g)].map(match => match[0]);
  assert.deepEqual(remote, [WEB_ANALYTICS_SCRIPT_ORIGIN, WEB_ANALYTICS_CONNECT_ORIGIN]);
  assert.equal(policy.includes("*"), false);
  assert.equal(policy.includes("'unsafe-eval'"), false);
  assert.equal(policy.includes("http://"), false);
  assert.match(policy, /object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'$/);
});
