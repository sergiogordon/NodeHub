// Partial Prerendering keeps the front door's CSP strict only if every inline
// script in a prerendered static shell is one of the constants proxy.ts allows
// by hash. Everything else Next.js emits at request time carries the nonce.
// This reads the shells of the last `next build` (npm run verify builds first).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { documentResponse, STATIC_SHELL_SCRIPT_HASHES } from "../proxy.ts";

const root = new URL("..", import.meta.url).pathname;
const appDir = join(root, ".next", "server", "app");
const built = existsSync(appDir);
const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
const shells = built ? walk(appDir).filter((f) => f.endsWith(".html") && !f.endsWith("_global-error.html")) : [];
const hash = (source) => `'sha256-${createHash("sha256").update(source, "utf8").digest("base64")}'`;

test("next.config.ts enables Partial Prerendering", () => {
  assert.match(readFileSync(join(root, "next.config.ts"), "utf8"), /cacheComponents: true/);
});

test("every page has a prerendered shell", { skip: !built && ".next not built; run npm run build:next" }, () => {
  const names = new Set(shells.map((f) => f.slice(appDir.length + 1)));
  for (const page of ["index.html", "privacy.html", "terms.html", "_not-found.html", "overview.html", "licenses.html", "settings.html"]) assert.ok(names.has(page), page);
});

test("static shells carry no inline script the CSP does not allow by hash", { skip: !built && ".next not built; run npm run build:next" }, () => {
  const allowed = new Set(STATIC_SHELL_SCRIPT_HASHES);
  for (const file of shells) {
    const html = readFileSync(file, "utf8");
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (/\bsrc=/.test(m[1])) continue;
      assert.doesNotMatch(m[1], /\bnonce=/, `${file}: a prerendered shell cannot hold a per-request nonce`);
      assert.ok(allowed.has(hash(m[2])), `${file}: inline script not allowed by hash: ${m[2].slice(0, 100)}`);
    }
  }
});

test("the document CSP allows the shell constants by hash and never 'unsafe-inline' for scripts", () => {
  const csp = documentResponse(new Request("https://manage.example.test/"), { NODE_ENV: "production" }, "AbCdEfGhIjKlMnOpQrStUvWx").headers.get("content-security-policy");
  const scriptSrc = csp.split("; ").find((d) => d.startsWith("script-src "));
  assert.equal(STATIC_SHELL_SCRIPT_HASHES.length, 2);
  for (const source of STATIC_SHELL_SCRIPT_HASHES) assert.ok(scriptSrc.includes(source), source);
  assert.ok(scriptSrc.includes("'nonce-AbCdEfGhIjKlMnOpQrStUvWx'"));
  assert.doesNotMatch(scriptSrc, /unsafe-inline/);
});

test("server-rendered content is in the shells", { skip: !built && ".next not built; run npm run build:next" }, () => {
  assert.match(readFileSync(join(appDir, "index.html"), "utf8"), /Every node, license, and reward in one console\./);
  assert.match(readFileSync(join(appDir, "privacy.html"), "utf8"), /NodeHub privacy notice/);
  assert.match(readFileSync(join(appDir, "overview.html"), "utf8"), /<h1 class="page-heading">Overview<\/h1>/);
});
