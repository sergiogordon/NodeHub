import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acceptanceBaseUrl, LOCAL_ACCEPTANCE_BASE_URL } from "./local-acceptance-target.mjs";

const PRODUCTION = "https://manage.unetworknodes.io";
const STAGING = "https://staging.unetworknodes.io";
const SCRIPT = fileURLToPath(new URL("./cloudflare-acceptance.mjs", import.meta.url));
const SOURCE = readFileSync(new URL("./cloudflare-acceptance.mjs", import.meta.url), "utf8");

function printedTarget(argv = [], env = {}) {
  const childEnv = { ...process.env, ACCEPT_PRINT_TARGET: "1", ...env };
  if (env.ACCEPT_BASE_URL === undefined) delete childEnv.ACCEPT_BASE_URL;
  return spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: "utf8", env: childEnv });
}

test("the legacy command now defaults to an explicit logical loopback origin", () => {
  assert.equal(acceptanceBaseUrl(undefined, undefined), LOCAL_ACCEPTANCE_BASE_URL);
  const child = printedTarget();
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /^=== http:\/\/127\.0\.0\.1:8787 ===$/m);
});

test("environment and positional loopback targets are validated and environment wins", () => {
  assert.equal(acceptanceBaseUrl(undefined, "http://localhost:8790"), "http://localhost:8790");
  assert.equal(acceptanceBaseUrl("http://127.0.0.2:8788", "http://localhost:8790"), "http://127.0.0.2:8788");
  const child = printedTarget(["http://localhost:8790"], { ACCEPT_BASE_URL: "http://127.0.0.2:8788" });
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /^=== http:\/\/127\.0\.0\.2:8788 ===$/m);
});

test("production, staging, and every non-loopback origin are rejected before workerd starts", () => {
  for (const target of [PRODUCTION, STAGING, "https://example.invalid", "http://localhost.evil.example:8787"]) {
    assert.throws(() => acceptanceBaseUrl(target, undefined), { message: "ACCEPT_LOCAL_LOOPBACK_ONLY" });
    const child = printedTarget([], { ACCEPT_BASE_URL: target });
    assert.notEqual(child.status, 0, `${target} unexpectedly resolved`);
    assert.match(child.stderr, /ACCEPT_LOCAL_LOOPBACK_ONLY/);
    assert.doesNotMatch(child.stdout, /=== https:\/\//);
  }
});

test("invalid loopback URL features are refused", () => {
  for (const target of [
    "http://127.0.0.1/path",
    "http://127.0.0.1",
    "http://user@127.0.0.1:8787",
    "http://127.0.0.1:8787/?target=other",
    "http://127.0.0.1:8787/#fragment",
    "https://127.0.0.1:8787",
  ]) assert.throws(() => acceptanceBaseUrl(target, undefined), { message: "ACCEPT_LOCAL_LOOPBACK_ONLY" });
});

test("the compatibility command delegates only to the local acceptance harness", () => {
  assert.match(SOURCE, /acceptanceBaseUrl\(process\.env\.ACCEPT_BASE_URL, process\.argv\.slice\(2\)\[0\]\)/);
  assert.match(SOURCE, /import\("\.\/cloudflare-local-acceptance\.mjs"\)/);
  assert.doesNotMatch(SOURCE, /https:\/\/(?:manage|staging)\.unetworknodes\.io/);
});
